/// <reference types="vite/client" />
import betterAuthTest from '@convex-dev/better-auth/test'
import { convexTest } from 'convex-test'
import { afterEach, expect, test, vi } from 'vitest'
import type { H3Event } from 'h3'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { createLearnV2CalendarOAuthState } from '../utils/learn-v2-calendar-oauth'
import { encryptCalendarToken } from '../../shared/calendar-token-encryption'
import { ORDINARY_PARITY_TEST, assertOrdinaryParityCost, type ParityCost } from '../../tests/support/ordinary-parity-contract'
import { instrumentOrdinaryTransactions, recordingOrdinaryParity, recordOrdinaryParityCase } from '../../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects } from '../../tests/support/ordinary-parity-effects'
import golden from '../../tests/fixtures/learn-v2-pilot-cost/dev-640baa23-mounted.json'

const modules = import.meta.glob('../../convex/**/*.ts')
const site = 'http://localhost:3002'
const convexSite = 'http://localhost:3211'
const token = 'mounted-parity-local-fixture-token'
const signingKey = Buffer.alloc(32, 7).toString('base64')
const now = 1_800_000_000_001
const identity = { tokenIdentifier: `${convexSite}|ordinary-calendar-owner` }
const client = vi.hoisted(() => ({ make: vi.fn() }))
vi.mock('../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { enrollment: false, delivery: false, responses: false, scoring: false, reports: false, todayCanvasChecks: false } }
})
vi.mock('../../shared/learn-phase-e-capabilities', async importOriginal => {
  try {
    const original = await importOriginal<typeof import('../../shared/learn-phase-e-capabilities')>()
    return { ...original, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: { conceptIdentity: false, fsrsReviewClock: false, masteryLadder: false, learnerModel: false, learnerBriefModelContext: false, proofOfLearningUi: false } }
  } catch { return {} }
})
vi.mock('../../shared/learn-phase-g-capabilities', async importOriginal => {
  try {
    const original = await importOriginal<typeof import('../../shared/learn-phase-g-capabilities')>()
    return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
  } catch { return {} }
})
vi.mock('../../convex/lib/learnV2TeachingEpochRegistry', async importOriginal => {
  try {
    const original = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochRegistry')>()
    return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: [], FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: original.buildLearnTeachingEpochRegistry([]), LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
  } catch { return {} }
})
vi.mock('../../convex/lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../utils/convex-client', () => ({ makeConvexClient: client.make }))
vi.mock('../utils/rate-limit', () => ({ requireRateLimit: async () => undefined }))
vi.mock('../../shared/calendar-token-encryption', async original => ({
  ...await original<typeof import('../../shared/calendar-token-encryption')>(),
  encryptCalendarToken: async (value: string) => Buffer.from(value).toString('base64'),
}))
vi.stubGlobal('defineEventHandler', (handler: (event: H3Event) => unknown) => handler)
vi.stubGlobal('createError', (details: { message: string, statusCode: number }) => Object.assign(new Error(details.message), details))

const routes = {
  'calendar.connect': (await import('./calendar/connect.get')).default,
  'calendar.callback': (await import('./calendar/callback.get')).default,
  'calendar.disconnect': (await import('./calendar/disconnect.post')).default,
  'calendar.sync': (await import('./calendar/sync.post')).default,
  'calendar.connectV2': (await import('./learn-v2/calendar/connect.get')).default,
  'calendar.callbackV2': (await import('./learn-v2/calendar/callback.get')).default,
  'calendar.disconnectV2': (await import('./learn-v2/calendar/disconnect.post')).default,
}
const authProxy = (await import('../middleware/auth-proxy')).default
const e2eSession = (await import('./e2e/session.post')).default
const optionalMountedRoutes = import.meta.glob<{ default: (event: H3Event) => Promise<unknown> }>([
  './learn/tutor.post.ts',
  './learn/m3/billing/checkout.post.ts',
  './learn/m3/billing/portal.post.ts',
  './learn/m3/billing/webhooks/stripe.post.ts',
  './learn/m3/byok/credentials.post.ts',
  './learn/m3/byok/credentials/revoke.post.ts',
  './learn/m3/byok/openrouter/callback.post.ts',
  './learn/m3/byok/openrouter/start.post.ts',
  './learn/v2/competence/verify.get.ts',
  './mcp/oauth/authorize.get.ts',
  './mcp/oauth/authorize.post.ts',
  './mcp/oauth/register.post.ts',
  './mcp/oauth/revoke.post.ts',
  './mcp/oauth/token.post.ts',
  './mcp/v1.post.ts',
  '../routes/.well-known/oauth-authorization-server.get.ts',
  '../routes/.well-known/oauth-protected-resource.get.ts',
])

function setup() {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('TEST', 'false')
  vi.stubEnv('SITE_URL', site)
  vi.stubEnv('CONVEX_SITE_URL', convexSite)
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://localhost:3210')
  vi.stubEnv('BETTER_AUTH_SECRET', 'mounted-parity-fixture-only-signing')
  vi.stubEnv('GOOGLE_CLIENT_ID', 'parity-calendar-client')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'parity-calendar-provider-fixture')
  vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', token)
  vi.stubEnv('BUDDS_E2E_MODE', 'true')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_CALENDAR_ENABLED', 'true')
  vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', signingKey)
  const cost = { ranges: 0, rows: 0, writes: 0 }
  const t = convexTest({ schema, modules: instrumentOrdinaryTransactions(modules, cost), transactionLimits: true })
  betterAuthTest.register(t)
  const owner = t.withIdentity(identity)
  client.make.mockReturnValue(owner)
  vi.stubGlobal('useRuntimeConfig', () => ({ authProxyTargetUrl: convexSite, siteUrl: site, public: { siteUrl: site }, calendarTokenEncryptionKey: signingKey }))
  vi.stubGlobal('getConvexTokenIdentifier', () => identity.tokenIdentifier)
  vi.stubGlobal('sendRedirect', (_event: H3Event, location: string) => {
    const url = new URL(location)
    if (url.searchParams.has('state')) url.searchParams.set('state', 'present')
    return url.href
  })
  vi.stubGlobal('deleteCookie', vi.fn())
  vi.stubGlobal('setCookie', vi.fn())
  vi.stubGlobal('appendResponseHeader', vi.fn())
  return { t, cost, owner }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

async function compare(id: string, { t, cost }: ReturnType<typeof setup>, command: () => Promise<unknown>, allowance: 0 | 1 = 0) {
  const before = await captureOrdinaryState(t)
  Object.assign(cost, { ranges: 0, rows: 0, writes: 0 })
  const result = await command()
  expectOrdinaryEffects(`mounted:${id}`, before, await captureOrdinaryState(t))
  const expected = (golden as Record<string, ({ result: unknown } & ParityCost) | null>)[id]
  if (recordingOrdinaryParity) recordOrdinaryParityCase(`mounted:${id}`, { ...cost, result })
  else if (expected === null) {
    expect(cost, id).toEqual({ ranges: 0, rows: 0, writes: 0 })
    recordOrdinaryParityCase(`mounted:${id}`)
  }
  else {
    expect(result, id).toEqual(expected?.result)
    assertOrdinaryParityCost(id, cost, expected!, allowance)
    recordOrdinaryParityCase(`mounted:${id}`)
  }
}

test.each(Object.entries(routes))(`${ORDINARY_PARITY_TEST} mounted %s reaches registered ordinary Calendar code`, async (id, handler) => {
  const fixture = setup()
  const { t, owner } = fixture
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  const signedState = createLearnV2CalendarOAuthState(now, signingKey)
  vi.stubGlobal('getQuery', () => ({ code: 'calendar-code', state: signedState.state }))
  vi.stubGlobal('getCookie', () => id.endsWith('V2') ? signedState.cookieValue : signedState.state)
  vi.stubGlobal('$fetch', async (url: string) => url.includes('/settings/')
    ? { value: 'UTC' }
    : { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.events.freebusy openid' })
  vi.stubGlobal('fetch', async () => Response.json({ items: [] }))
  const event = { context: { convexToken: 'fixture' } } as H3Event
  if (id.includes('disconnect') || id === 'calendar.sync') {
    await owner.mutation(api.calendarConnections.upsertConnection, { provider: 'google', expiresAt: now + 3600_000,
      accessToken: await encryptCalendarToken('fixture-access', signingKey),
      refreshToken: await encryptCalendarToken('fixture-refresh', signingKey), timezone: 'UTC' })
    if (id === 'calendar.sync')
      await owner.mutation(api.calendarConnections.updatePreferences, { morningStart: '09:00', eveningEnd: '17:00', sessionMinutes: 15, preferredDays: ['mon'] })
  }
  await compare(id, fixture, async () => await handler(event))
})

function authRequest(t: ReturnType<typeof setup>['t'], path: string, body?: unknown, cookie?: string) {
  return t.fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', origin: site, ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const credentials = { name: 'Ordinary auth user', email: 'ordinary@local.invalid', password: 'ordinary-parity-local-password' }

test(`${ORDINARY_PARITY_TEST} mounted auth deletion compares the Better Auth callback and all queued jobs`, async () => {
  const fixture = setup()
  const { t } = fixture
  const signedUp = await authRequest(t, '/api/auth/sign-up/email', credentials)
  expect(signedUp.status).toBe(200)
  const { user } = await signedUp.json()
  const userId = `${convexSite}|${user.id}`
  await t.withIdentity({ tokenIdentifier: userId }).mutation(api.users.upsertUser, {})
  const cookie = signedUp.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const requestUrl = new URL('/api/auth/delete-user', site)
  const status = vi.fn()
  vi.stubGlobal('getRequestHeader', () => undefined)
  vi.stubGlobal('getRequestHeaders', () => ({ cookie, 'content-type': 'application/json', origin: site }))
  vi.stubGlobal('getRequestURL', () => requestUrl)
  vi.stubGlobal('readRawBody', async () => new TextEncoder().encode(JSON.stringify({ password: credentials.password })))
  vi.stubGlobal('setResponseStatus', status)
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => await t.fetch(new URL(input).pathname, init))
  await compare('auth.delete-user', fixture, async () => {
    const reply = await authProxy({ path: requestUrl.pathname, method: 'POST' } as H3Event)
    expect(status).toHaveBeenCalledWith(expect.any(Object), 200, expect.any(String))
    const result = { status: status.mock.calls[0]![1], body: JSON.parse(String(reply)) }
    expect(result.body).toMatchObject({ success: true })
    return result
  }, 1)
  const session = await authRequest(t, '/api/auth/get-session', undefined, cookie)
  expect(await session.json()).toBeNull()
})

test(`${ORDINARY_PARITY_TEST} mounted auth GET routes preserve discovery and the ordinary session`, async () => {
  const fixture = setup()
  const { t } = fixture
  const signUp = await authRequest(t, '/api/auth/sign-up/email', credentials)
  expect(signUp.status).toBe(200)
  const cookie = signUp.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  await compare('auth.discovery', fixture, async () => {
    const reply = await authRequest(t, '/.well-known/openid-configuration')
    return { status: reply.status, location: reply.headers.get('location'), body: await reply.text() }
  })
  await compare('auth.session', fixture, async () => {
    const reply = await authRequest(t, '/api/auth/get-session', undefined, cookie)
    const data = await reply.json()
    return { status: reply.status, email: data.user.email, expiresAt: data.session.expiresAt }
  })
})

test(`${ORDINARY_PARITY_TEST} mounted test bootstrap delegates to the same local auth endpoint`, async () => {
  const fixture = setup()
  vi.stubGlobal('getRequestHeader', () => token)
  vi.stubGlobal('getRequestURL', () => new URL(site))
  vi.stubGlobal('readBody', async () => credentials)
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => await fixture.t.fetch(new URL(input).pathname, init))
  await compare('auth.test-bootstrap', fixture, async () => await e2eSession({} as H3Event))
})

test(`${ORDINARY_PARITY_TEST} mounted Calendar webhook preserves its ordinary unknown-channel response`, async () => {
  const fixture = setup()
  await compare('calendar.webhook', fixture, async () => {
    const reply = await fixture.t.fetch('/learn-v2/calendar/webhook', { method: 'POST', headers: {
      'x-goog-channel-id': 'ordinary-channel', 'x-goog-resource-id': 'ordinary-resource',
      'x-goog-channel-token': 'fixture-watch-token', 'x-goog-message-number': '9', 'x-goog-resource-state': 'exists',
    } })
    expect(reply.status).toBe(204)
    return { status: reply.status, body: await reply.text() }
  })
})

test(`${ORDINARY_PARITY_TEST} mounted Learn M2 tutor route fails closed with zero reads and writes while off`, async () => {
  const loadLearnTutor = optionalMountedRoutes['./learn/tutor.post.ts']
  if (recordingOrdinaryParity && !loadLearnTutor) {
    recordOrdinaryParityCase('mounted:learn.tutor', null)
    recordOrdinaryParityCase('effects:mounted:learn.tutor', null)
    return
  }
  if (!loadLearnTutor) {
    throw new Error('Missing mounted route ./learn/tutor.post.ts')
  }
  const learnTutor = (await loadLearnTutor()).default
  const fixture = setup()
  await compare('learn.tutor', fixture, async () => {
    try {
      await learnTutor({ context: { convexToken: 'fixture' } } as H3Event)
      throw new Error('Expected disabled tutor route to fail closed with 404')
    }
    catch (error) {
      const err = error as { statusCode?: number, message?: string }
      const outcome = { statusCode: err.statusCode, message: err.message }
      expect(outcome).toEqual({ statusCode: 404, message: 'Not found' })
      return outcome
    }
  })
})

test.each([
  ['m3.oauthProtectedResourceMetadata', '../routes/.well-known/oauth-protected-resource.get.ts'],
  ['m3.oauthAuthorizationServerMetadata', '../routes/.well-known/oauth-authorization-server.get.ts'],
  ['m3.oauthRegister', './mcp/oauth/register.post.ts'],
  ['m3.oauthAuthorizeGet', './mcp/oauth/authorize.get.ts'],
  ['m3.oauthAuthorize', './mcp/oauth/authorize.post.ts'],
  ['m3.oauthToken', './mcp/oauth/token.post.ts'],
  ['m3.oauthRevoke', './mcp/oauth/revoke.post.ts'],
  ['m3.mcpV1', './mcp/v1.post.ts'],
] as const)(`${ORDINARY_PARITY_TEST} mounted %s fails closed with zero reads and writes while remoteMcp is off`, async (caseId, routeKey) => {
  const loader = optionalMountedRoutes[routeKey]
  if (recordingOrdinaryParity && !loader) {
    recordOrdinaryParityCase(`mounted:${caseId}`, null)
    recordOrdinaryParityCase(`effects:mounted:${caseId}`, null)
    return
  }
  if (!loader) {
    throw new Error(`Missing mounted route ${routeKey}`)
  }
  const handler = (await loader()).default
  const fixture = setup()
  await compare(caseId, fixture, async () => {
    try {
      await handler({ context: { convexToken: 'fixture' } } as H3Event)
      throw new Error(`Expected disabled M3 route ${caseId} to fail closed with 404`)
    }
    catch (error) {
      const err = error as { statusCode?: number, message?: string }
      const outcome = { statusCode: err.statusCode, message: err.message }
      expect(outcome).toEqual({ statusCode: 404, message: 'Not found' })
      return outcome
    }
  })
})

test(`${ORDINARY_PARITY_TEST} mounted M3 Convex MCP bridge fails closed with zero reads and writes while remoteMcp is off`, async () => {
  const hasM3ConvexBridge = '../../convex/lib/learnM3McpBridge.ts' in modules
  if (recordingOrdinaryParity && !hasM3ConvexBridge) {
    recordOrdinaryParityCase('mounted:m3.convexBridge', null)
    recordOrdinaryParityCase('effects:mounted:m3.convexBridge', null)
    return
  }
  if (!hasM3ConvexBridge) {
    throw new Error('Missing Convex HTTP bridge module ../../convex/lib/learnM3McpBridge.ts')
  }
  const fixture = setup()
  await compare('m3.convexBridge', fixture, async () => {
    const reply = await fixture.t.fetch('/learn-m3/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'mcp_rpc' }),
    })
    expect(reply.status).toBe(404)
    return { status: reply.status, body: await reply.json() }
  })
})

test.each([
  ['m3.byokCredentials', './learn/m3/byok/credentials.post.ts'],
  ['m3.byokCredentialsRevoke', './learn/m3/byok/credentials/revoke.post.ts'],
  ['m3.byokOpenRouterStart', './learn/m3/byok/openrouter/start.post.ts'],
  ['m3.byokOpenRouterCallback', './learn/m3/byok/openrouter/callback.post.ts'],
] as const)(`${ORDINARY_PARITY_TEST} mounted %s fails closed with zero reads and writes while byokVault is off`, async (caseId, routeKey) => {
  const loader = optionalMountedRoutes[routeKey]
  if (recordingOrdinaryParity && !loader) {
    recordOrdinaryParityCase(`mounted:${caseId}`, null)
    recordOrdinaryParityCase(`effects:mounted:${caseId}`, null)
    return
  }
  if (!loader) {
    throw new Error(`Missing mounted route ${routeKey}`)
  }
  const handler = (await loader()).default
  const fixture = setup()
  await compare(caseId, fixture, async () => {
    try {
      await handler({ context: { convexToken: 'fixture' } } as H3Event)
      throw new Error(`Expected disabled M3 BYOK route ${caseId} to fail closed with 404`)
    }
    catch (error) {
      const err = error as { statusCode?: number, message?: string }
      const outcome = { statusCode: err.statusCode, message: err.message }
      expect(outcome).toEqual({ statusCode: 404, message: 'Not found' })
      return outcome
    }
  })
})

test(`${ORDINARY_PARITY_TEST} mounted M3 Convex BYOK bridge fails closed with zero reads and writes while byokVault is off`, async () => {
  const hasM3ByokBridge = '../../convex/lib/learnM3ByokBridge.ts' in modules
  if (recordingOrdinaryParity && !hasM3ByokBridge) {
    recordOrdinaryParityCase('mounted:m3.byokConvexBridge', null)
    recordOrdinaryParityCase('effects:mounted:m3.byokConvexBridge', null)
    return
  }
  if (!hasM3ByokBridge) {
    throw new Error('Missing Convex HTTP bridge module ../../convex/lib/learnM3ByokBridge.ts')
  }
  const fixture = setup()
  await compare('m3.byokConvexBridge', fixture, async () => {
    const reply = await fixture.t.fetch('/learn-m3/byok/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'read_active_envelope' }),
    })
    expect(reply.status).toBe(404)
    return { status: reply.status, body: await reply.json() }
  })
})

test.each([
  ['m3.billingCheckout', './learn/m3/billing/checkout.post.ts'],
  ['m3.billingPortal', './learn/m3/billing/portal.post.ts'],
  ['m3.billingStripeWebhook', './learn/m3/billing/webhooks/stripe.post.ts'],
] as const)(`${ORDINARY_PARITY_TEST} mounted %s fails closed with zero reads and writes while M3 billing is off`, async (caseId, routeKey) => {
  const loader = optionalMountedRoutes[routeKey]
  if (recordingOrdinaryParity && !loader) {
    recordOrdinaryParityCase(`mounted:${caseId}`, null)
    recordOrdinaryParityCase(`effects:mounted:${caseId}`, null)
    return
  }
  if (!loader) {
    throw new Error(`Missing mounted route ${routeKey}`)
  }
  const handler = (await loader()).default
  const fixture = setup()
  await compare(caseId, fixture, async () => {
    try {
      await handler({ context: { convexToken: 'fixture' } } as H3Event)
      throw new Error(`Expected disabled M3 Billing route ${caseId} to fail closed with 404`)
    }
    catch (error) {
      const err = error as { statusCode?: number, message?: string }
      const outcome = { statusCode: err.statusCode, message: err.message }
      expect(outcome).toEqual({ statusCode: 404, message: 'Not found' })
      return outcome
    }
  })
})

test(`${ORDINARY_PARITY_TEST} mounted M3 Convex Billing bridge fails closed with zero reads and writes while billingVault is off`, async () => {
  const hasM3BillingBridge = '../../convex/lib/learnM3BillingBridge.ts' in modules
  if (recordingOrdinaryParity && !hasM3BillingBridge) {
    recordOrdinaryParityCase('mounted:m3.billingConvexBridge', null)
    recordOrdinaryParityCase('effects:mounted:m3.billingConvexBridge', null)
    return
  }
  if (!hasM3BillingBridge) {
    throw new Error('Missing Convex HTTP bridge module ../../convex/lib/learnM3BillingBridge.ts')
  }
  const fixture = setup()
  await compare('m3.billingConvexBridge', fixture, async () => {
    const reply = await fixture.t.fetch('/learn-m3/billing/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'get_customer_for_checkout' }),
    })
    expect(reply.status).toBe(404)
    return { status: reply.status, body: await reply.json() }
  })
})

test(`${ORDINARY_PARITY_TEST} mounted m5.competenceVerify fails closed with zero reads and writes while M5 capstones are off`, async () => {
  const loader = optionalMountedRoutes['./learn/v2/competence/verify.get.ts']
  if (recordingOrdinaryParity && !loader) {
    recordOrdinaryParityCase('mounted:m5.competenceVerify', null)
    recordOrdinaryParityCase('effects:mounted:m5.competenceVerify', null)
    return
  }
  if (!loader) throw new Error('Missing mounted route ./learn/v2/competence/verify.get.ts')
  const handler = (await loader()).default
  const fixture = setup()
  await compare('m5.competenceVerify', fixture, async () => {
    try {
      await handler({ context: {} } as H3Event)
      throw new Error('Expected disabled M5 competence verify route to fail closed with 404')
    }
    catch (error) {
      const err = error as { statusCode?: number, message?: string }
      const outcome = { statusCode: err.statusCode, message: err.message }
      expect(outcome).toEqual({ statusCode: 404, message: 'Not found' })
      return outcome
    }
  })
})
