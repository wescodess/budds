import { Buffer } from 'node:buffer'
import { isDeepStrictEqual } from 'node:util'
import { type FunctionReference, makeFunctionReference } from 'convex/server'
import { ConvexError, convexToJson, jsonToConvex, type JSONValue, type Value } from 'convex/values'
import { vi } from 'vitest'
import { backendState, currentTrace, observe, type Backend, type Snapshot } from './convex-test-adapter'
import { canonicalJson, effects } from './compare'
import { CLOCK, CONVEX, matchOutboundResponse, serializeOutboundRequest, SITE, validateOutboundResponders, withPinnedEnvironment } from './environment'
import type { Case, FunctionKind, Input, Observation, Outcome, RegisteredFunction, Registration } from './model'
import { createSyntheticCloudflarePlatform } from './nitro-runtime'
import type { discover } from './registry'

type Registry = Awaited<ReturnType<typeof discover>>
const transportHeaders = new Set(['connection', 'keep-alive', 'transfer-encoding'])

function reference<Kind extends FunctionKind>(registration: RegisteredFunction) {
  if (!registration.component) return makeFunctionReference<Kind>(registration.path)
  return `function://${registration.component};${registration.path}` as unknown as FunctionReference<Kind>
}

async function httpOutcome(response: Response): Promise<Outcome> {
  const headers = [...response.headers.entries()].filter(([key]) => key !== 'set-cookie' && !transportHeaders.has(key))
  headers.push(...response.headers.getSetCookie().map(value => ['set-cookie', value] as [string, string]))
  headers.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  return { kind: 'http', status: response.status, headers, body: Buffer.from(await response.arrayBuffer()).toString('base64') }
}

export function errorOutcome(error: unknown): Outcome {
  if (error instanceof ReferenceError || error instanceof SyntaxError || (error instanceof Error && /convexTest.*does not support/u.test(error.message))) throw error
  if (error instanceof ConvexError) return { kind: 'error', name: error.name, value: convexToJson(error.data) }
  if (error instanceof Error) return { kind: 'error', name: error.name, value: error.message }
  throw new Error('Non-Error thrown by a registered handler', { cause: error })
}

async function invokeFunction(t: Backend, registration: RegisteredFunction, args: Record<string, JSONValue>, identity?: Input['identity']) {
  const owner = identity ? t.withIdentity(identity) : t
  const decoded = jsonToConvex(args) as Record<string, Value>
  switch (registration.functionKind) {
    case 'query': return await owner.query(reference<'query'>(registration), decoded)
    case 'mutation': return await owner.mutation(reference<'mutation'>(registration), decoded)
    case 'action': return await owner.action(reference<'action'>(registration), decoded)
  }
}

function functionEntry(entry: Registration | undefined): RegisteredFunction {
  if (!entry || (entry.kind !== 'convex' && entry.kind !== 'component')) throw new Error('Expected a live Convex function registration')
  return entry
}

function convexHttpEntry(registry: Registry, pathname: string, method: string) {
  const found = registry.http.lookup(pathname, method as Parameters<typeof registry.http.lookup>[1])
  return found && `convex-http:${found[1]} ${found[2]}`
}

export function installFetch(registry: Pick<Registry, 'entries' | 'http'>, t: Backend, input: Input) {
  validateOutboundResponders(input.outbound)
  const consumed = new Set<number>()
  vi.stubGlobal('fetch', async (incoming: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(incoming, init)
    const uri = new URL(request.url)
    if (uri.origin !== CONVEX) {
      if (input.outbound?.length) {
        const serialized = await serializeOutboundRequest(request)
        const bodyText = Buffer.from(serialized.body, 'base64').toString('utf8')
        const matched = matchOutboundResponse(request, input.outbound, { bodyText, consumed })
        if (matched) {
          currentTrace()?.outbound.push(serialized)
          return matched
        }
      }
      currentTrace()?.unsupported.push(`unconfigured outbound request to ${uri.origin}`)
      throw new Error('Parity gates use synthetic transports')
    }
    const rpc = /^\/api\/(query|mutation|action)$/u.exec(uri.pathname)?.[1]
    if (rpc && request.method === 'POST') {
      const body = await request.json() as { path: string, format: string, args: Record<string, JSONValue>[] }
      const entry = functionEntry(registry.entries.get(`convex:${body.path}`))
      if (entry.functionKind !== rpc || entry.visibility !== 'public'
        || body.format !== 'convex_encoded_json' || body.args.length !== 1) throw new Error('Unsupported Convex RPC envelope')
      const auth = request.headers.get('authorization')
      if (auth && !input.identity) throw new Error('The case must declare the authenticated RPC identity')
      try {
        const result = await invokeFunction(t, entry, body.args[0]!, auth ? input.identity : undefined)
        return Response.json({ status: 'success', value: convexToJson(result) })
      } catch (error) {
        const outcome = errorOutcome(error)
        if (outcome.kind !== 'error') throw error
        return Response.json({ status: 'error', errorMessage: typeof outcome.value === 'string' ? outcome.value : 'ConvexError',
          ...(error instanceof ConvexError ? { errorData: outcome.value } : {}) }, { status: 560 })
      }
    }
    return t.fetch(uri.pathname + uri.search, {
      method: request.method, headers: request.headers, body: request.body ? await request.arrayBuffer() : undefined,
    })
  })
}

export function createNitroFetchContext(pending: Promise<unknown>[]) {
  return {
    waitUntil: (work: Promise<unknown>) => pending.push(work),
    _platform: createSyntheticCloudflarePlatform(),
  }
}

async function execute(registry: Registry, t: Backend, entry: Registration, input: Input) {
  if (entry.kind === 'nitro-plugin' || entry.kind === 'nitro-module' || entry.kind === 'nitro-error-handler') {
    throw new Error(`Cannot execute ${entry.kind} directly: ${entry.id}`)
  }
  if (entry.kind === 'convex-http' || entry.kind === 'nitro' || entry.kind === 'middleware') {
    const request = input.request
    if (!request || !request.path.startsWith('/') || request.path.startsWith('//')) throw new Error(`Missing local HTTP request for ${entry.id}`)
    const uri = new URL(request.path, SITE)
    const method = request.method ?? 'GET'
    const init = { method, headers: request.headers, body: request.body, redirect: 'manual' as const }
    if (entry.kind === 'convex-http') {
      if (convexHttpEntry(registry, uri.pathname, method) !== entry.id) throw new Error(`Convex HTTP request does not route to ${entry.id}`)
      return await httpOutcome(await t.fetch(request.path, init))
    }
    const { nitroApp } = await import('#parity-nitro-app')
    const pending: Promise<unknown>[] = []
    const response = await nitroApp.localFetch(request.path, {
      ...init,
      headers: { host: new URL(SITE).host, ...request.headers },
      context: createNitroFetchContext(pending),
    })
    await Promise.all(pending)
    return await httpOutcome(response)
  }

  const linked = entry.kind === 'cron' || entry.kind === 'scheduled'
  if (linked && input.identity) throw new Error(`Scheduled work runs without a learner identity: ${entry.id}`)
  const target = functionEntry(linked ? registry.entries.get(entry.target) : entry)
  try {
    const args = entry.kind === 'cron' ? entry.args[0] as Record<string, JSONValue> : input.args ?? {}
    if (entry.kind === 'cron' && input.args) throw new Error(`Cron scenarios use its registered arguments: ${entry.id}`)
    return { kind: 'return', value: convexToJson(await invokeFunction(t, target, args, input.identity)) } satisfies Outcome
  } catch (error) {
    return errorOutcome(error)
  }
}

export async function withCaseClock<T>(run: () => Promise<T>) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(CLOCK)
  let seed = 95173
  function byte() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed >>> 24
  }
  vi.spyOn(Math, 'random').mockImplementation(() => byte() / 256)
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((values) => {
    if (!values) throw new Error('Parity random values require a view')
    const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength)
    for (let i = 0; i < bytes.length; i++) bytes[i] = byte()
    return values
  })
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('713ae309-2f7a-44ab-8036-f86728f11d28')
  try {
    return await withPinnedEnvironment(run)
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
}

export async function executeFromSnapshot(registry: Registry, definition: Case, initial: Snapshot, input: Input): Promise<Observation> {
  return withCaseClock(async () => {
    const entry = registry.entries.get(definition.entry)
    if (!entry) throw new Error(`Case targets an unregistered entry: ${definition.entry}`)
    const t = registry.backend()
    const state = backendState(t)
    state.restore(initial)
    const before = await state.snapshot()
    // Additive components appear as empty partitions. Their presence is
    // governed by the component registrations and schema checks.
    const saved = { ...before, components: { ...before.components, ...initial.components } }
    if (!isDeepStrictEqual(before, saved)) throw new Error(`Case ${definition.id} did not restore its pinned base state`)
    installFetch(registry, t, input)
    const { result: outcome, trace } = await observe(() => execute(registry, t, entry, input))
    const reached = entry.kind === 'cron' || entry.kind === 'scheduled' ? entry.target : entry.id
    if (!trace.entered.has(reached)) throw new Error(`Case ${definition.id} did not enter ${reached}`)
    const after = await state.snapshot()
    for (const [key, target] of Object.entries(after.scheduledTargets)) {
      const id = target.componentPath ? `component:${target.componentPath}/${target.udfPath}` : `convex:${target.udfPath}`
      if (!registry.entries.has(`scheduled:${id.includes(':', id.indexOf(':') + 1) ? id : id + ':default'}`)) {
        throw new Error(`Unregistered scheduled target ${key}: ${id}`)
      }
    }
    const reads = trace.reads.sort((a, b) => {
      const left = canonicalJson(a), right = canonicalJson(b)
      return left < right ? -1 : left > right ? 1 : 0
    })
    return { outcome, reads, outbound: trace.outbound, writes: trace.writes, scheduled: trace.scheduled, ...effects(before, after) }
  })
}
