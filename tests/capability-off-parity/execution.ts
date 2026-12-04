import { Buffer } from 'node:buffer'
import nodeCrypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable, Writable } from 'node:stream'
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
type SyntheticFetch = (incoming: RequestInfo | URL, init?: RequestInit) => Promise<Response>
const transportHeaders = new Set(['connection', 'keep-alive', 'transfer-encoding'])

// Bind a delegator before @smithy/uuid caches `node:crypto.randomUUID.bind(crypto)`
// so AWS SDK invocation IDs stay deterministic inside `withCaseClock`.
const PARITY_RANDOM_UUID_STATE = Symbol.for('budds.parity.nodeRandomUUIDState')
const PARITY_RANDOM_UUID_WRAPPED = Symbol.for('budds.parity.nodeRandomUUIDWrapped')
type ParityRandomUUIDState = {
  active: (() => `${string}-${string}-${string}-${string}-${string}`) | null
}
const globalRegistry = globalThis as Record<PropertyKey, unknown>
const randomUUIDState = (globalRegistry[PARITY_RANDOM_UUID_STATE] as ParityRandomUUIDState | undefined)
  ?? (globalRegistry[PARITY_RANDOM_UUID_STATE] = { active: null } satisfies ParityRandomUUIDState)
if (!(PARITY_RANDOM_UUID_WRAPPED in nodeCrypto.randomUUID)) {
  const originalNodeRandomUUID = nodeCrypto.randomUUID
  const delegatedNodeRandomUUID: typeof nodeCrypto.randomUUID = Object.assign(
    function randomUUID(options?: nodeCrypto.RandomUUIDOptions) {
      if (randomUUIDState.active) return randomUUIDState.active()
      return originalNodeRandomUUID(options)
    },
    { [PARITY_RANDOM_UUID_WRAPPED]: true },
  )
  nodeCrypto.randomUUID = delegatedNodeRandomUUID
  syncBuiltinESMExports()
}

const originalHttpRequest = http.request
const originalHttpGet = http.get
const originalHttpsRequest = https.request
const originalHttpsGet = https.get

type ActiveNodeHttp = {
  fetch: SyntheticFetch
  previousFetch: typeof globalThis.fetch
}
let activeNodeHttp: ActiveNodeHttp | null = null

const originalRestoreHook = () => {}
const restoreAnchor = { hook: originalRestoreHook }
let restoringNodeHttp = false
let restoreSpy: ReturnType<typeof vi.spyOn> | null = null

function restoreNodeHttp() {
  if (restoringNodeHttp) return
  restoringNodeHttp = true
  try {
    activeNodeHttp = null
    const spy = restoreSpy
    restoreSpy = null
    if (spy) spy.mockRestore()
    http.request = originalHttpRequest
    http.get = originalHttpGet
    https.request = originalHttpsRequest
    https.get = originalHttpsGet
    syncBuiltinESMExports()
  } finally {
    restoringNodeHttp = false
  }
}

const restoreProxy = new Proxy(restoreAnchor, {
  defineProperty(target, prop, descriptor) {
    const ok = Reflect.defineProperty(target, prop, descriptor)
    if (prop === 'hook' && descriptor.value === originalRestoreHook) {
      restoreNodeHttp()
    }
    return ok
  },
  set(target, prop, value, receiver) {
    const ok = Reflect.set(target, prop, value, receiver)
    if (prop === 'hook' && value === originalRestoreHook) {
      restoreNodeHttp()
    }
    return ok
  },
  deleteProperty(target, prop) {
    const ok = Reflect.deleteProperty(target, prop)
    if (prop === 'hook') {
      target.hook = originalRestoreHook
      restoreNodeHttp()
    }
    return ok
  },
})

function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  const error = new Error(signal.reason !== undefined ? String(signal.reason) : 'The operation was aborted')
  error.name = 'AbortError'
  return error
}

function splitHostAndPort(host: string): { hostname: string, port?: string } {
  if (host.startsWith('[')) {
    const close = host.indexOf(']')
    if (close !== -1) {
      const hostname = host.slice(1, close)
      const rest = host.slice(close + 1)
      return rest.startsWith(':') ? { hostname, port: rest.slice(1) } : { hostname }
    }
  }
  const firstColon = host.indexOf(':')
  if (firstColon !== -1 && firstColon === host.lastIndexOf(':')) {
    return { hostname: host.slice(0, firstColon), port: host.slice(firstColon + 1) }
  }
  return { hostname: host }
}

function parseNodeRequestArgs(defaultProtocol: 'http:' | 'https:', args: unknown[]): {
  url: URL
  options: http.RequestOptions
  callback?: (res: http.IncomingMessage) => void
} {
  let index = 0
  let baseUrl: URL | undefined
  const first = args[0]
  if (typeof first === 'string') {
    baseUrl = new URL(first)
    index = 1
  } else if (first instanceof URL) {
    baseUrl = new URL(first.href)
    index = 1
  }
  let userOptions: http.RequestOptions = {}
  let callback: ((res: http.IncomingMessage) => void) | undefined
  const next = args[index]
  if (typeof next === 'function') {
    callback = next as (res: http.IncomingMessage) => void
  } else {
    if (next && typeof next === 'object') userOptions = next as http.RequestOptions
    if (typeof args[index + 1] === 'function') callback = args[index + 1] as (res: http.IncomingMessage) => void
  }

  const hasExplicitHost = userOptions.host !== undefined && userOptions.hostname === undefined
  const explicitHostPort = hasExplicitHost && typeof userOptions.host === 'string'
    ? splitHostAndPort(userOptions.host).port
    : undefined
  const merged: http.RequestOptions = baseUrl
    ? {
        protocol: baseUrl.protocol,
        ...(!hasExplicitHost
          ? {
              hostname: baseUrl.hostname.startsWith('[') && baseUrl.hostname.endsWith(']')
                ? baseUrl.hostname.slice(1, -1)
                : baseUrl.hostname,
            }
          : {}),
        ...(!explicitHostPort && baseUrl.port ? { port: Number(baseUrl.port) } : {}),
        path: `${baseUrl.pathname}${baseUrl.search}`,
        ...(baseUrl.username || baseUrl.password
          ? { auth: `${decodeURIComponent(baseUrl.username)}:${decodeURIComponent(baseUrl.password)}` }
          : {}),
        ...userOptions,
      }
    : { ...userOptions }

  const rawProtocol = merged.protocol ?? defaultProtocol
  const protocol = rawProtocol.endsWith(':') ? rawProtocol : `${rawProtocol}:`

  let hostname = 'localhost'
  let port: string | number | null | undefined = merged.port ?? merged.defaultPort
  if (typeof merged.hostname === 'string' && merged.hostname.length > 0) {
    hostname = merged.hostname.startsWith('[') && merged.hostname.endsWith(']')
      ? merged.hostname.slice(1, -1)
      : merged.hostname
  } else if (typeof merged.host === 'string' && merged.host.length > 0) {
    const parsedHost = splitHostAndPort(merged.host)
    hostname = parsedHost.hostname || 'localhost'
    if (merged.port === undefined && parsedHost.port !== undefined) port = parsedHost.port
  }

  const formattedHost = hostname.includes(':') ? `[${hostname}]` : hostname
  const portSuffix = port !== undefined && port !== null && String(port) !== '' ? `:${port}` : ''
  const rawPath = merged.path ?? '/'
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  const url = new URL(`${protocol}//${formattedHost}${portSuffix}${path}`)
  return { url, options: merged, callback }
}

class SyntheticIncomingMessage extends Readable {
  readonly statusCode: number
  readonly statusMessage: string
  readonly httpVersion = '1.1'
  readonly httpVersionMajor = 1
  readonly httpVersionMinor = 1
  readonly headers: http.IncomingHttpHeaders
  readonly rawHeaders: string[]
  readonly trailers: Record<string, string> = {}
  readonly rawTrailers: string[] = []
  complete = false
  aborted = false
  socket = null
  private body: Buffer | null

  constructor(response: Response, body: Buffer) {
    super()
    this.statusCode = response.status
    this.statusMessage = response.statusText || http.STATUS_CODES[response.status] || ''
    const headers: http.IncomingHttpHeaders = {}
    const rawHeaders: string[] = []
    for (const [key, value] of response.headers.entries()) {
      const lower = key.toLowerCase()
      if (lower === 'set-cookie') continue
      headers[lower] = value
      rawHeaders.push(key, value)
    }
    const cookies = response.headers.getSetCookie()
    if (cookies.length) {
      headers['set-cookie'] = cookies
      for (const cookie of cookies) rawHeaders.push('set-cookie', cookie)
    }
    this.headers = headers
    this.rawHeaders = rawHeaders
    this.body = body.byteLength > 0 ? body : null
    this.once('end', () => {
      this.complete = true
    })
  }

  setTimeout(_msecs: number, _callback?: () => void) {
    return this
  }

  override _read() {
    if (this.body) {
      const chunk = this.body
      this.body = null
      this.push(chunk)
    }
    this.push(null)
  }
}

class SyntheticClientRequest extends Writable {
  readonly method: string
  readonly path: string
  readonly host: string
  readonly protocol: string
  socket = null
  aborted = false
  reusedSocket = false
  maxHeadersCount: number | null = null
  private readonly url: URL
  private readonly socketPath?: string
  private readonly signal?: AbortSignal
  private readonly syntheticFetch: SyntheticFetch
  private readonly headerStore = new Map<string, { name: string, value: string | string[] }>()
  private readonly chunks: Buffer[] = []
  private response: SyntheticIncomingMessage | null = null

  constructor(url: URL, options: http.RequestOptions, syntheticFetch: SyntheticFetch) {
    super({ autoDestroy: false })
    this.url = url
    this.method = (options.method ?? 'GET').toUpperCase()
    this.path = `${url.pathname}${url.search}`
    this.host = url.host
    this.protocol = url.protocol
    this.socketPath = options.socketPath
    this.signal = options.signal
    this.syntheticFetch = syntheticFetch

    if (Array.isArray(options.headers)) {
      for (let i = 0; i + 1 < options.headers.length; i += 2) {
        this.appendHeader(String(options.headers[i]), String(options.headers[i + 1]))
      }
    } else if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        if (value === undefined) continue
        this.setHeader(key, Array.isArray(value) ? value.map(String) : String(value))
      }
    }
    if (options.auth && !this.hasHeader('authorization')) {
      this.setHeader('authorization', `Basic ${Buffer.from(options.auth).toString('base64')}`)
    }

    if (this.signal) {
      const signal = this.signal
      if (signal.aborted) {
        queueMicrotask(() => {
          if (!this.destroyed) this.destroy(abortReason(signal))
        })
      } else {
        const onAbort = () => {
          if (!this.destroyed) this.destroy(abortReason(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        this.once('close', () => signal.removeEventListener('abort', onAbort))
      }
    }

    const expectHeader = this.getHeader('expect')
    if (typeof expectHeader === 'string' && expectHeader.toLowerCase() === '100-continue') {
      queueMicrotask(() => {
        if (!this.destroyed && !this.writableFinished) this.emit('continue')
      })
    }
  }

  setHeader(name: string, value: number | string | readonly string[]) {
    const normalized = Array.isArray(value) ? value.map(String) : String(value)
    this.headerStore.set(name.toLowerCase(), { name, value: normalized })
    return this
  }

  appendHeader(name: string, value: number | string | readonly string[]) {
    const lower = name.toLowerCase()
    const incoming = Array.isArray(value) ? value.map(String) : [String(value)]
    const existing = this.headerStore.get(lower)
    if (!existing) {
      this.headerStore.set(lower, { name, value: incoming.length === 1 ? incoming[0]! : incoming })
    } else {
      const prior = Array.isArray(existing.value) ? existing.value : [existing.value]
      this.headerStore.set(lower, { name: existing.name, value: [...prior, ...incoming] })
    }
    return this
  }

  getHeader(name: string) {
    return this.headerStore.get(name.toLowerCase())?.value
  }

  getHeaderNames() {
    return [...this.headerStore.keys()]
  }

  getHeaders() {
    const record: http.OutgoingHttpHeaders = {}
    for (const [key, entry] of this.headerStore) record[key] = entry.value
    return record
  }

  hasHeader(name: string) {
    return this.headerStore.has(name.toLowerCase())
  }

  removeHeader(name: string) {
    this.headerStore.delete(name.toLowerCase())
  }

  setTimeout(_msecs: number, _callback?: () => void) {
    return this
  }

  setNoDelay(_noDelay?: boolean) {
    return this
  }

  setSocketKeepAlive(_enable?: boolean, _initialDelay?: number) {
    return this
  }

  flushHeaders() {}

  abort() {
    this.aborted = true
    this.destroy()
  }

  override _write(chunk: Buffer | string | Uint8Array, encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    const buffer = typeof chunk === 'string'
      ? Buffer.from(chunk, encoding === ('buffer' as BufferEncoding) ? 'utf8' : encoding)
      : Buffer.from(chunk)
    this.chunks.push(buffer)
    callback()
  }

  override _final(callback: (error?: Error | null) => void) {
    callback()
    if (this.destroyed || this.signal?.aborted) return
    void this.dispatch()
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void) {
    if (this.response && !this.response.complete && !this.response.destroyed) {
      const response = this.response
      response.aborted = true
      response.emit('aborted')
      if (!response.destroyed) {
        response.destroy(error ?? Object.assign(new Error('aborted'), { code: 'ECONNRESET' }))
      }
    }
    callback(error)
  }

  private buildHeaders() {
    const headers = new Headers()
    for (const [key, entry] of this.headerStore) {
      if (Array.isArray(entry.value)) {
        for (const item of entry.value) headers.append(key, item)
      } else {
        headers.set(key, entry.value)
      }
    }
    return headers
  }

  private async dispatch() {
    await Promise.resolve()
    if (this.destroyed || this.signal?.aborted) return
    let incoming: SyntheticIncomingMessage
    try {
      if (this.socketPath) {
        currentTrace()?.unsupported.push(`unconfigured outbound unix socket request to ${this.socketPath}`)
        throw new Error('Parity gates use synthetic transports')
      }
      const body = this.chunks.length ? Buffer.concat(this.chunks) : undefined
      const init: RequestInit = {
        method: this.method,
        headers: this.buildHeaders(),
        ...(body && body.byteLength > 0 && this.method !== 'GET' && this.method !== 'HEAD' ? { body } : {}),
      }
      const request = new Request(this.url, init)
      const response = await this.syntheticFetch(request)
      if (this.destroyed || this.signal?.aborted) return
      const responseBody = Buffer.from(await response.arrayBuffer())
      if (this.destroyed || this.signal?.aborted) return
      incoming = new SyntheticIncomingMessage(response, responseBody)
      this.response = incoming
      incoming.once('close', () => {
        if (!this.destroyed) this.destroy()
      })
    } catch (error) {
      if (this.destroyed) return
      const failure = error instanceof Error ? error : new Error(String(error))
      this.destroy(failure)
      return
    }
    this.emit('response', incoming)
  }
}

function createSyntheticNodeRequest(
  defaultProtocol: 'http:' | 'https:',
  autoEnd: boolean,
  syntheticFetch: SyntheticFetch,
  args: unknown[],
): http.ClientRequest {
  const parsed = parseNodeRequestArgs(defaultProtocol, args)
  const request = new SyntheticClientRequest(parsed.url, parsed.options, syntheticFetch)
  if (parsed.callback) request.once('response', parsed.callback)
  if (autoEnd) request.end()
  return request as unknown as http.ClientRequest
}

const interceptedHttpRequest: typeof http.request = function request(this: unknown, ...args: unknown[]) {
  if (activeNodeHttp) {
    return createSyntheticNodeRequest('http:', false, activeNodeHttp.fetch, args)
  }
  return Reflect.apply(originalHttpRequest, this, args)
}

const interceptedHttpGet: typeof http.get = function get(this: unknown, ...args: unknown[]) {
  if (activeNodeHttp) {
    return createSyntheticNodeRequest('http:', true, activeNodeHttp.fetch, args)
  }
  return Reflect.apply(originalHttpGet, this, args)
}

const interceptedHttpsRequest: typeof https.request = function request(this: unknown, ...args: unknown[]) {
  if (activeNodeHttp) {
    return createSyntheticNodeRequest('https:', false, activeNodeHttp.fetch, args)
  }
  return Reflect.apply(originalHttpsRequest, this, args)
}

const interceptedHttpsGet: typeof https.get = function get(this: unknown, ...args: unknown[]) {
  if (activeNodeHttp) {
    return createSyntheticNodeRequest('https:', true, activeNodeHttp.fetch, args)
  }
  return Reflect.apply(originalHttpsGet, this, args)
}

function installNodeHttpInterception(syntheticFetch: SyntheticFetch, previousFetch: typeof globalThis.fetch) {
  activeNodeHttp = { fetch: syntheticFetch, previousFetch }
  if (!restoreSpy || restoreAnchor.hook === originalRestoreHook) {
    restoreSpy = vi.spyOn(restoreProxy, 'hook')
  }
  http.request = interceptedHttpRequest
  http.get = interceptedHttpGet
  https.request = interceptedHttpsRequest
  https.get = interceptedHttpsGet
  syncBuiltinESMExports()
}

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
  const previousFetch = activeNodeHttp && globalThis.fetch === activeNodeHttp.fetch
    ? activeNodeHttp.previousFetch
    : globalThis.fetch
  const syntheticFetch: SyntheticFetch = async (incoming: RequestInfo | URL, init?: RequestInit) => {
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
  }
  vi.stubGlobal('fetch', syntheticFetch)
  installNodeHttpInterception(syntheticFetch, previousFetch)
  return () => {
    if (activeNodeHttp?.fetch !== syntheticFetch) return
    const restoreFetch = activeNodeHttp.previousFetch
    restoreNodeHttp()
    if (globalThis.fetch === syntheticFetch) {
      globalThis.fetch = restoreFetch
    }
  }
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
  const fixedUuid = '713ae309-2f7a-44ab-8036-f86728f11d28' as const
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(fixedUuid)
  const previousRandomUUID = randomUUIDState.active
  randomUUIDState.active = () => fixedUuid
  try {
    return await withPinnedEnvironment(run)
  } finally {
    randomUUIDState.active = previousRandomUUID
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
