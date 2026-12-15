import { syncBuiltinESMExports } from 'node:module'
import { convexTest } from 'convex-test'
import { vi } from 'vitest'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../../shared/learn-v2-measurement-storage-manifest'
import schema from '../../../convex/schema'
import { configureHttpParity, invokeHttp, prepareConvexHttp, prepareHttpRequest, snapshotBetterAuth } from './registration-parity-http'
import { invokeRegistration, measuredModules, observeParityCase, type Owner } from './registration-parity'
import { now, prepareRegistrationArgs, seedRegistration, userId, type Validator } from './registration-parity-inputs'
import { convexModules, type getRegistrations } from './registration-parity-scope'

const nitroHandlers = import.meta.glob([
  '../../../server/{api,routes}/**/*.{ts,js,mjs,mts,cts,cjs,tsx,jsx}',
  '../../../server/routes/.well-known/*.{ts,js,mjs,mts,cts,cjs,tsx,jsx}',
  '!../../../server/**/*.test.*',
])
type Registration = Awaited<ReturnType<typeof getRegistrations>>['registrations'][number]
const tables = Object.keys(schema.tables) as (keyof typeof schema.tables)[]
const moduleTraces = measuredModules(convexModules)

export function configureRegistrationDiscovery() {
  vi.stubEnv('SITE_URL', 'http://localhost:3002')
  vi.stubEnv('CONVEX_SITE_URL', 'http://localhost:3211')
  vi.stubEnv('BETTER_AUTH_SECRET', 'registration-parity-fixture-only-0000')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'registration-parity-fixture-only-0000')
  vi.stubEnv('GOOGLE_CLIENT_ID', 'ordinary-fixture-client')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'ordinary-fixture-secret')
}

function configureCase() {
  configureRegistrationDiscovery()
  configureHttpParity()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(now)
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001')
  let seed = 42874
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(view => {
    if (view === null) throw new Error('Fixture randomness requires an array')
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    for (let i = 0; i < bytes.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      bytes[i] = seed >>> 24
    }
    return view
  })
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  for (const flag of ['ADAPTIVE_ROUTING_EXPERIMENT_ENABLED', 'BUDDS_E2E_MODE', 'LEARN_V2_BLUEPRINT_PROVIDER_ENABLED',
    'LEARN_V2_CALENDAR_ENABLED', 'LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'LEARN_V2_TAVILY_SEARCH_ENABLED'])
    vi.stubEnv(flag, 'false')
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', undefined)
  vi.stubGlobal('fetch', async () => { throw new Error('Fixture provider is offline') })
}

export async function runRegistrationCase(registration: Registration, bindHttpOwner: (owner: Owner) => void) {
  if (Object.values(LEARN_MEASUREMENT_CAPABILITIES).some(Boolean)) throw new Error('The parity fixture requires capabilities off')
  try {
    configureCase()
    const t = convexTest({ schema, modules: moduleTraces, transactionLimits: true })
    if (registration.kind === 'convex_http') {
      const run = await prepareConvexHttp(t, registration.name)
      return await observeParityCase(t, tables, false, run, () => snapshotBetterAuth(t))
    }
    const owner = t.withIdentity({ tokenIdentifier: userId })
    const f = await seedRegistration(t, owner)
    if (registration.kind === 'nitro') {
      bindHttpOwner(owner)
      const handler = nitroHandlers[`../../../${registration.source}`]
      if (!handler) throw new Error(`Missing HTTP registration ${registration.name}`)
      const input = await prepareHttpRequest(t, registration.name, f)
      return await observeParityCase(t, tables, false, () => invokeHttp(registration.name, handler, input),
        registration.name === 'POST /api/e2e/session' ? () => snapshotBetterAuth(t) : undefined)
    }
    const { name, kind, exportArgs } = registration
    if (!exportArgs) throw new Error(`Missing argument validator for ${name}`)
    const args = await prepareRegistrationArgs(t, owner, name, JSON.parse(exportArgs()) as Validator, f)
    return await observeParityCase(t, tables, kind === 'query', () => invokeRegistration(owner, kind, name, args))
  }
  finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    syncBuiltinESMExports()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
}
