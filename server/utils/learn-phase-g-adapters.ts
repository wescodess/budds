import {
  EXA_QUALIFIED_WORST_CASE_MICRO_USD,
  LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
} from '../../shared/learn-phase-g-capabilities'
import {
  canonicalizeDiscoveryUrl,
  type DiscoveryCandidate,
  type DiscoveryRightsStatus,
} from '../../shared/learn-phase-g-discovery'
import { admitLearnV2PublicQuery } from './learn-v2-public-query'

export const WIKIMEDIA_SEARCH_ENDPOINT = 'https://en.wikipedia.org/w/rest.php/v1/search/page'
export const CROSSREF_WORKS_ENDPOINT = 'https://api.crossref.org/works'
export const EXA_LITE_SEARCH_ENDPOINT = 'https://api.exa.ai/search'

export const WIKIMEDIA_TIMEOUT_MS = 6_000
export const CROSSREF_TIMEOUT_MS = 8_000
export const FREE_WEB_SEARCH_TIMEOUT_MS = 8_000
export const EXA_LITE_TIMEOUT_MS = 10_000

export const WIKIMEDIA_MAX_BODY_BYTES = 128 * 1024
export const CROSSREF_MAX_BODY_BYTES = 192 * 1024
export const FREE_WEB_SEARCH_MAX_BODY_BYTES = 128 * 1024
export const EXA_LITE_MAX_BODY_BYTES = 128 * 1024

export const PHASE_G_ADAPTER_MAX_RESULTS = 8
export const EXA_LITE_MAX_CHARGE_MICRO_USD = LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD
export { EXA_QUALIFIED_WORST_CASE_MICRO_USD }

const DEFAULT_POLITE_MAILTO = 'discovery@budds.app'
const MAX_TITLE_CHARS = 300
const MAX_SNIPPET_CHARS = 1_000
const MAX_URL_CHARS = 2_048

export type PhaseGAdapterProvider =
  | 'open_database_wikimedia'
  | 'open_database_crossref'
  | 'free_web_search'
  | 'web_exa_lite'

export type PhaseGAdapterErrorKind =
  | 'definitive_no_charge'
  | 'ambiguous_timeout'
  | 'malformed_reply'

export type PhaseGAdapterErrorCode =
  | 'config_invalid'
  | 'provider_rejected_unbilled'
  | 'provider_rejected_ambiguous'
  | 'provider_rate_limited'
  | 'provider_timeout'
  | 'provider_network_error'
  | 'provider_server_error'
  | 'provider_response_empty'
  | 'provider_response_oversized'
  | 'provider_response_invalid'
  | 'provider_charge_exceeded'

export class PhaseGAdapterError extends Error {
  readonly provider: PhaseGAdapterProvider
  readonly outcomeKind: PhaseGAdapterErrorKind
  readonly code: PhaseGAdapterErrorCode
  readonly dispatched: boolean
  readonly httpStatus?: number
  readonly retryAfterMs?: number

  constructor(options: {
    provider: PhaseGAdapterProvider
    outcomeKind: PhaseGAdapterErrorKind
    code: PhaseGAdapterErrorCode
    dispatched: boolean
    httpStatus?: number
    retryAfterMs?: number
    message?: string
  }) {
    super(options.message ?? `Discovery adapter failed (${options.code})`)
    this.name = 'PhaseGAdapterError'
    this.provider = options.provider
    this.outcomeKind = options.outcomeKind
    this.code = options.code
    this.dispatched = options.dispatched
    this.httpStatus = options.httpStatus
    this.retryAfterMs = options.retryAfterMs
  }
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type ExaLiteConfig = {
  apiKey: string
  endpointOrigin?: string
  credentialRef?: string
}

export type ExaLiteSearchResult = {
  provider: 'web_exa_lite'
  requestId: string
  maxChargeMicroUsd: number
  actualChargeMicroUsd: number
  estimatedChargeMicroUsd: number
  candidates: DiscoveryCandidate[]
}

export type OpenDatabaseSearchResult = {
  provider: 'open_database_wikimedia' | 'open_database_crossref' | 'free_web_search'
  costMicroUsd: 0
  candidates: DiscoveryCandidate[]
}

const MIN_RETRY_AFTER_MS = 1_000
// A1: Preserve full provider Retry-After durations (never silently truncate 2h to 1h);
// only guard against multi-month timestamp overflow so the ledger can pause for review.
const MAX_RETRY_AFTER_PARSE_MS = 30 * 24 * 60 * 60 * 1_000

export function parseRetryAfterMs(headerValue: string | null, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (!trimmed) return undefined
  if (/^\d+$/u.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined
    return Math.min(MAX_RETRY_AFTER_PARSE_MS, Math.max(MIN_RETRY_AFTER_MS, seconds * 1_000))
  }
  const parsedDate = Date.parse(trimmed)
  if (!Number.isFinite(parsedDate)) return undefined
  const delta = parsedDate - nowMs
  if (delta <= 0) return undefined
  return Math.min(MAX_RETRY_AFTER_PARSE_MS, Math.max(MIN_RETRY_AFTER_MS, delta))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clampLimit(limit: number | undefined, fallback = 5): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return fallback
  return Math.max(1, Math.min(PHASE_G_ADAPTER_MAX_RESULTS, Math.floor(limit)))
}

function clampText(value: string, maxChars: number): string {
  const cleaned = value.replace(/\s+/gu, ' ').trim()
  if (cleaned.length <= maxChars) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

function stripMarkup(value: string): string {
  return value
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;|&apos;/gu, '\'')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/\s+/gu, ' ')
    .trim()
}

function validateCandidateUrl(rawUrl: string): string | null {
  if (rawUrl.length === 0 || rawUrl.length > MAX_URL_CHARS) return null
  return canonicalizeDiscoveryUrl(rawUrl)
}

function buildPoliteUserAgent(mailto?: string): string {
  const contact = mailto?.trim()
  const safeContact = contact && /^[^\s<>()]+@[^\s<>()]+$/u.test(contact) ? contact : DEFAULT_POLITE_MAILTO
  return `BuddsLearnDiscovery/1.0 (https://budds.app; mailto:${safeContact})`
}

function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {})
  }
  catch {
    // Best effort cancellation after sanitized error.
  }
}

function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try {
    void reader.cancel().catch(() => {})
  }
  catch {
    // Best effort cancellation after sanitized error.
  }
}

async function readChunkWithSignal(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
  return await new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    reader.read().then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

async function readBoundedJson(options: {
  response: Response
  maxBytes: number
  signal: AbortSignal
  provider: PhaseGAdapterProvider
  dispatched: boolean
}): Promise<unknown> {
  const { response, maxBytes, signal, provider, dispatched } = options
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null) {
    if (!/^\d+$/u.test(contentLength.trim())) {
      cancelResponseBody(response)
      throw new PhaseGAdapterError({
        provider,
        outcomeKind: 'malformed_reply',
        code: 'provider_response_invalid',
        dispatched,
        httpStatus: response.status,
      })
    }
    const declaredLength = Number(contentLength.trim())
    if (!Number.isSafeInteger(declaredLength) || declaredLength > maxBytes) {
      cancelResponseBody(response)
      throw new PhaseGAdapterError({
        provider,
        outcomeKind: 'malformed_reply',
        code: 'provider_response_oversized',
        dispatched,
        httpStatus: response.status,
      })
    }
  }

  if (!response.body) {
    throw new PhaseGAdapterError({
      provider,
      outcomeKind: 'malformed_reply',
      code: 'provider_response_empty',
      dispatched,
      httpStatus: response.status,
    })
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await readChunkWithSignal(reader, signal)
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        cancelReader(reader)
        throw new PhaseGAdapterError({
          provider,
          outcomeKind: 'malformed_reply',
          code: 'provider_response_oversized',
          dispatched,
          httpStatus: response.status,
        })
      }
      chunks.push(value)
    }
  }
  catch (error) {
    cancelReader(reader)
    if (error instanceof PhaseGAdapterError) throw error
    throw new PhaseGAdapterError({
      provider,
      outcomeKind: 'ambiguous_timeout',
      code: signal.aborted ? 'provider_timeout' : 'provider_network_error',
      dispatched,
      httpStatus: response.status,
    })
  }
  finally {
    try {
      reader.releaseLock()
    }
    catch {
      // Ignore lock release failures on aborted streams.
    }
  }

  if (size === 0) {
    throw new PhaseGAdapterError({
      provider,
      outcomeKind: 'malformed_reply',
      code: 'provider_response_empty',
      dispatched,
      httpStatus: response.status,
    })
  }

  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).trim()
  if (!text) {
    throw new PhaseGAdapterError({
      provider,
      outcomeKind: 'malformed_reply',
      code: 'provider_response_empty',
      dispatched,
      httpStatus: response.status,
    })
  }

  try {
    return JSON.parse(text) as unknown
  }
  catch {
    throw new PhaseGAdapterError({
      provider,
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched,
      httpStatus: response.status,
    })
  }
}

function classifyHttpFailure(
  provider: PhaseGAdapterProvider,
  status: number,
  paidProvider: boolean,
  verifiedNoChargeHttpStatuses?: readonly number[],
  retryAfterMs?: number,
): PhaseGAdapterError {
  if (!paidProvider) {
    return new PhaseGAdapterError({
      provider,
      outcomeKind: status === 408 || status === 504 ? 'ambiguous_timeout' : 'definitive_no_charge',
      code: status === 429 ? 'provider_rate_limited' : status >= 500 ? 'provider_server_error' : 'provider_rejected_unbilled',
      dispatched: true,
      httpStatus: status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
  }

  // #830 / #482 Item 3: Post-dispatch bare HTTP 400/401/402/403 errors on a paid
  // provider MUST stay ambiguous holds unless the active owner-approved provider
  // profile explicitly defines a verified no-charge contract for that status.
  const allowedNoChargeStatus = (status === 400 || status === 401 || status === 402 || status === 403)
    && Array.isArray(verifiedNoChargeHttpStatuses)
    && verifiedNoChargeHttpStatuses.includes(status)

  if (allowedNoChargeStatus) {
    return new PhaseGAdapterError({
      provider,
      outcomeKind: 'definitive_no_charge',
      code: 'provider_rejected_unbilled',
      dispatched: true,
      httpStatus: status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
  }

  if (status === 400 || status === 401 || status === 402 || status === 403) {
    return new PhaseGAdapterError({
      provider,
      outcomeKind: 'ambiguous_timeout',
      code: 'provider_rejected_ambiguous',
      dispatched: true,
      httpStatus: status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
  }

  return new PhaseGAdapterError({
    provider,
    outcomeKind: 'ambiguous_timeout',
    code: status === 429 ? 'provider_rate_limited' : status === 408 || status === 504 ? 'provider_timeout' : 'provider_server_error',
    dispatched: true,
    httpStatus: status,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  })
}

async function boundedJsonFetch(options: {
  fetcher: FetchLike
  endpoint: string
  init: RequestInit
  timeoutMs: number
  maxBytes: number
  provider: PhaseGAdapterProvider
  paidProvider: boolean
  verifiedNoChargeHttpStatuses?: readonly number[]
  nowMs?: number
}): Promise<unknown> {
  const { fetcher, endpoint, init, timeoutMs, maxBytes, provider, paidProvider, verifiedNoChargeHttpStatuses, nowMs } = options
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, Math.max(1, timeoutMs))

  try {
    const response = await fetcher(endpoint, {
      ...init,
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) {
      const retryAfterMs = (response.status === 429 || response.status === 503)
        ? parseRetryAfterMs(response.headers.get('retry-after'), nowMs)
        : undefined
      controller.abort()
      cancelResponseBody(response)
      throw classifyHttpFailure(provider, response.status, paidProvider, verifiedNoChargeHttpStatuses, retryAfterMs)
    }
    return await readBoundedJson({
      response,
      maxBytes,
      signal: controller.signal,
      provider,
      dispatched: true,
    })
  }
  catch (error) {
    controller.abort()
    if (error instanceof PhaseGAdapterError) throw error
    throw new PhaseGAdapterError({
      provider,
      outcomeKind: paidProvider ? 'ambiguous_timeout' : (timedOut ? 'ambiguous_timeout' : 'definitive_no_charge'),
      code: timedOut ? 'provider_timeout' : 'provider_network_error',
      dispatched: true,
    })
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Keyless Wikimedia REST search adapter ($0 cost, CC-BY-SA-4.0 attribution).
 * Screens every query with `admitLearnV2PublicQuery` before any network call
 * and caches zero raw provider payloads or learner queries.
 */
export async function searchWikimediaOpenDatabase(
  rawQuery: string,
  options: {
    limit?: number
    timeoutMs?: number
    maxBytes?: number
    mailto?: string
    nowMs?: number
    fetcher?: FetchLike
  } = {},
): Promise<OpenDatabaseSearchResult> {
  const query = admitLearnV2PublicQuery(rawQuery)
  const limit = clampLimit(options.limit, 5)
  const url = new URL(WIKIMEDIA_SEARCH_ENDPOINT)
  url.searchParams.set('q', query)
  url.searchParams.set('limit', String(limit))

  const payload = await boundedJsonFetch({
    fetcher: options.fetcher ?? fetch,
    endpoint: url.toString(),
    init: {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': buildPoliteUserAgent(options.mailto),
      },
    },
    timeoutMs: options.timeoutMs ?? WIKIMEDIA_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? WIKIMEDIA_MAX_BODY_BYTES,
    provider: 'open_database_wikimedia',
    paidProvider: false,
    nowMs: options.nowMs,
  })

  if (!isRecord(payload) || !Array.isArray(payload.pages)) {
    throw new PhaseGAdapterError({
      provider: 'open_database_wikimedia',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  }

  const candidates: DiscoveryCandidate[] = []
  for (const page of payload.pages.slice(0, limit)) {
    if (!isRecord(page) || typeof page.key !== 'string' || typeof page.title !== 'string') continue
    const segments = page.key.split('/')
    if (segments.length === 0 || segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
      continue
    }
    const encodedKey = segments.map(segment => encodeURIComponent(segment)).join('/')
    const candidateUrl = validateCandidateUrl(`https://en.wikipedia.org/wiki/${encodedKey}`)
    if (!candidateUrl || !new URL(candidateUrl).pathname.startsWith('/wiki/')) continue
    const title = clampText(page.title, MAX_TITLE_CHARS)
    if (!title) continue
    // #482 Result contract: discard provider snippets/excerpts; keep only locator & title metadata
    // until Budds' safe-fetch verifies the publisher revision and license.
    const snippet = clampText(title, MAX_SNIPPET_CHARS)
    const idSuffix = typeof page.id === 'number' && Number.isSafeInteger(page.id)
      ? String(page.id)
      : encodedKey.slice(0, 64)

    candidates.push({
      id: `wikimedia:${idSuffix}`,
      title,
      url: candidateUrl,
      snippet,
      lane: 'open_database_wikimedia',
      provenanceTier: 'T1',
      rightsStatus: 'unknown',
      attribution: 'Wikipedia contributors (pending publisher revision verification)',
      publisher: 'Wikipedia',
      costMicroUsd: 0,
    })
  }

  return {
    provider: 'open_database_wikimedia',
    costMicroUsd: 0,
    candidates,
  }
}

function classifyCrossrefLicense(licenses: unknown): {
  rightsStatus: DiscoveryRightsStatus
  license?: string
  licenseUrl?: string
} {
  if (!Array.isArray(licenses)) return { rightsStatus: 'unknown' }
  for (const item of licenses) {
    if (!isRecord(item) || typeof item.URL !== 'string') continue
    const canonical = validateCandidateUrl(item.URL.replace(/^http:\/\//iu, 'https://'))
    if (!canonical) continue
    const parsed = new URL(canonical)
    if (parsed.hostname.toLowerCase() !== 'creativecommons.org') continue
    const pathname = parsed.pathname.toLowerCase()
    if (pathname.startsWith('/publicdomain/zero/')) {
      return { rightsStatus: 'unknown', license: 'CC0-1.0', licenseUrl: canonical }
    }
    if (pathname.startsWith('/licenses/by-sa/')) {
      return { rightsStatus: 'unknown', license: 'CC-BY-SA', licenseUrl: canonical }
    }
    if (pathname.startsWith('/licenses/by/')) {
      return { rightsStatus: 'unknown', license: 'CC-BY', licenseUrl: canonical }
    }
  }
  return { rightsStatus: 'unknown' }
}

function formatCrossrefAttribution(item: Record<string, unknown>, doi: string): string {
  const parts: string[] = []
  if (Array.isArray(item.author) && item.author.length > 0) {
    const first = item.author[0]
    if (isRecord(first)) {
      const name = [first.given, first.family].filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join(' ')
      if (name) {
        parts.push(item.author.length > 1 ? `${name} et al.` : name)
      }
    }
  }
  if (isRecord(item.published) && Array.isArray(item.published['date-parts'])) {
    const firstDate = item.published['date-parts'][0]
    if (Array.isArray(firstDate) && typeof firstDate[0] === 'number' && Number.isSafeInteger(firstDate[0])) {
      parts.push(`(${firstDate[0]})`)
    }
  }
  parts.push(`DOI: ${doi}`)
  return clampText(parts.join(' '), 240)
}

/**
 * Keyless Crossref Works API adapter ($0 cost, polite User-Agent with mailto).
 * Screens every query with `admitLearnV2PublicQuery` before any network call
 * and caches zero raw provider payloads or learner queries.
 */
export async function searchCrossrefOpenDatabase(
  rawQuery: string,
  options: {
    limit?: number
    timeoutMs?: number
    maxBytes?: number
    mailto?: string
    nowMs?: number
    env?: Record<string, string | undefined>
    fetcher?: FetchLike
  } = {},
): Promise<OpenDatabaseSearchResult> {
  const query = admitLearnV2PublicQuery(rawQuery)
  const limit = clampLimit(options.limit, 5)
  const mailto = options.mailto ?? (options.env ?? process.env).CROSSREF_POLITE_MAILTO ?? DEFAULT_POLITE_MAILTO
  const url = new URL(CROSSREF_WORKS_ENDPOINT)
  url.searchParams.set('query', query)
  url.searchParams.set('rows', String(limit))
  // #482 Crossref contract: request limited bibliographic fields only and omit/discard abstracts.
  url.searchParams.set('select', 'DOI,title,URL,author,published,license,publisher')

  const payload = await boundedJsonFetch({
    fetcher: options.fetcher ?? fetch,
    endpoint: url.toString(),
    init: {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': buildPoliteUserAgent(mailto),
      },
    },
    timeoutMs: options.timeoutMs ?? CROSSREF_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? CROSSREF_MAX_BODY_BYTES,
    provider: 'open_database_crossref',
    paidProvider: false,
    nowMs: options.nowMs,
  })

  if (!isRecord(payload) || !isRecord(payload.message) || !Array.isArray(payload.message.items)) {
    throw new PhaseGAdapterError({
      provider: 'open_database_crossref',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  }

  const candidates: DiscoveryCandidate[] = []
  for (const item of payload.message.items.slice(0, limit)) {
    if (!isRecord(item) || typeof item.DOI !== 'string' || !item.DOI.trim()) continue
    const doi = item.DOI.trim()
    const rawUrl = typeof item.URL === 'string' && item.URL.trim()
      ? item.URL.trim().replace(/^http:\/\//iu, 'https://')
      : `https://doi.org/${encodeURI(doi)}`
    const candidateUrl = validateCandidateUrl(rawUrl)
    if (!candidateUrl) continue

    const rawTitle = Array.isArray(item.title) && typeof item.title[0] === 'string'
      ? item.title[0]
      : typeof item.title === 'string'
        ? item.title
        : ''
    const title = clampText(stripMarkup(rawTitle), MAX_TITLE_CHARS)
    if (!title) continue

    const attribution = formatCrossrefAttribution(item, doi)
    // #482 Result contract: discard third-party abstracts; emit bibliographic locator metadata only.
    const snippet = clampText(`${title} — ${attribution}`, MAX_SNIPPET_CHARS)
    const licenseInfo = classifyCrossrefLicense(item.license)
    const publisher = typeof item.publisher === 'string' && item.publisher.trim()
      ? clampText(item.publisher, 160)
      : undefined

    candidates.push({
      id: `crossref:${doi.slice(0, 128)}`,
      title,
      url: candidateUrl,
      snippet,
      lane: 'open_database_crossref',
      provenanceTier: 'T1',
      rightsStatus: licenseInfo.rightsStatus,
      ...(licenseInfo.license ? { license: licenseInfo.license } : {}),
      ...(licenseInfo.licenseUrl ? { licenseUrl: licenseInfo.licenseUrl } : {}),
      attribution,
      ...(publisher ? { publisher } : {}),
      doi,
      costMicroUsd: 0,
    })
  }

  return {
    provider: 'open_database_crossref',
    costMicroUsd: 0,
    candidates,
  }
}

/**
 * Reads `EXA_API_KEY` from env and fails closed with `definitive_no_charge`
 * when unconfigured or malformed.
 */
export function readExaLiteConfig(
  env: Record<string, string | undefined> = process.env,
): ExaLiteConfig {
  const apiKey = env.EXA_API_KEY?.trim()
  if (!apiKey || apiKey.length < 8 || apiKey.length > 512 || /\s/u.test(apiKey)) {
    throw new PhaseGAdapterError({
      provider: 'web_exa_lite',
      outcomeKind: 'definitive_no_charge',
      code: 'config_invalid',
      dispatched: false,
      message: 'Exa Lite API key is unconfigured or invalid',
    })
  }
  return {
    apiKey,
    endpointOrigin: new URL(EXA_LITE_SEARCH_ENDPOINT).origin,
    credentialRef: 'env:EXA_API_KEY',
  }
}

function parseExaChargeMicroUsd(
  payload: Record<string, unknown>,
  profileMaxChargeMicroUsd: number,
): number {
  if (payload.costDollars === undefined) {
    return profileMaxChargeMicroUsd
  }
  if (!isRecord(payload.costDollars) || typeof payload.costDollars.total !== 'number' || !Number.isFinite(payload.costDollars.total)) {
    throw new PhaseGAdapterError({
      provider: 'web_exa_lite',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  }
  const microUsd = Math.round(payload.costDollars.total * 1_000_000)
  if (!Number.isSafeInteger(microUsd) || microUsd < 0) {
    throw new PhaseGAdapterError({
      provider: 'web_exa_lite',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  }
  if (microUsd > profileMaxChargeMicroUsd) {
    throw new PhaseGAdapterError({
      provider: 'web_exa_lite',
      outcomeKind: 'malformed_reply',
      code: 'provider_charge_exceeded',
      dispatched: true,
      message: `Exa Lite reported charge exceeds ${profileMaxChargeMicroUsd} micro-USD profile ceiling`,
    })
  }
  return microUsd
}

/**
 * Paid overflow Exa Lite web discovery adapter ($0.004 / 4,000 micro-USD qualified
 * worst-case charge per call, or higher versioned approved profile ceiling).
 * - Screens every query with `admitLearnV2PublicQuery` before config/network.
 * - Fails closed when `EXA_API_KEY` is unconfigured (`definitive_no_charge`) or when
 *   `maxChargeMicroUsd` is below `EXA_QUALIFIED_WORST_CASE_MICRO_USD`.
 * - Classifies every failure into `definitive_no_charge`, `ambiguous_timeout`,
 *   or `malformed_reply` so the reservation ledger holds or settles safely.
 * - Caches zero raw provider payloads or private queries.
 */
export async function searchExaLite(
  rawQuery: string,
  options: {
    config?: ExaLiteConfig
    env?: Record<string, string | undefined>
    limit?: number
    timeoutMs?: number
    maxBytes?: number
    maxChargeMicroUsd?: number
    verifiedNoChargeHttpStatuses?: readonly number[]
    nowMs?: number
    fetcher?: FetchLike
  } = {},
): Promise<ExaLiteSearchResult> {
  const query = admitLearnV2PublicQuery(rawQuery)
  const profileMaxChargeMicroUsd = options.maxChargeMicroUsd ?? EXA_QUALIFIED_WORST_CASE_MICRO_USD
  if (!Number.isSafeInteger(profileMaxChargeMicroUsd) || profileMaxChargeMicroUsd < EXA_QUALIFIED_WORST_CASE_MICRO_USD) {
    throw new PhaseGAdapterError({
      provider: 'web_exa_lite',
      outcomeKind: 'definitive_no_charge',
      code: 'config_invalid',
      dispatched: false,
      message: `Paid Exa profile maxChargeMicroUsd (${profileMaxChargeMicroUsd}) is below qualified worst-case (${EXA_QUALIFIED_WORST_CASE_MICRO_USD})`,
    })
  }
  const config = options.config ?? readExaLiteConfig(options.env)
  const limit = clampLimit(options.limit, 5)

  const payload = await boundedJsonFetch({
    fetcher: options.fetcher ?? fetch,
    endpoint: EXA_LITE_SEARCH_ENDPOINT,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-api-key': config.apiKey,
      },
      body: JSON.stringify({
        query,
        type: 'lite',
        numResults: limit,
        contents: false,
        moderation: true,
      }),
    },
    timeoutMs: options.timeoutMs ?? EXA_LITE_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? EXA_LITE_MAX_BODY_BYTES,
    provider: 'web_exa_lite',
    paidProvider: true,
    verifiedNoChargeHttpStatuses: options.verifiedNoChargeHttpStatuses,
    nowMs: options.nowMs,
  })

  if (
    !isRecord(payload)
    || typeof payload.requestId !== 'string'
    || payload.requestId.trim().length === 0
    || payload.requestId.length > 256
    || !Array.isArray(payload.results)
    || payload.results.length > PHASE_G_ADAPTER_MAX_RESULTS
  ) {
    throw new PhaseGAdapterError({
      provider: 'web_exa_lite',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  }

  // #482 Item 3 & M5: Exa costDollars is an estimate only. Validate it against the
  // exact versioned profile ceiling, expose it as estimatedChargeMicroUsd, and keep
  // conservative worst-case actualChargeMicroUsd at profileMaxChargeMicroUsd until reconciled.
  const estimatedChargeMicroUsd = parseExaChargeMicroUsd(payload, profileMaxChargeMicroUsd)
  const actualChargeMicroUsd = profileMaxChargeMicroUsd
  const candidates: DiscoveryCandidate[] = []

  for (let index = 0; index < payload.results.length; index++) {
    const item = payload.results[index]
    if (!isRecord(item) || typeof item.url !== 'string' || typeof item.title !== 'string') {
      throw new PhaseGAdapterError({
        provider: 'web_exa_lite',
        outcomeKind: 'malformed_reply',
        code: 'provider_response_invalid',
        dispatched: true,
      })
    }
    const candidateUrl = validateCandidateUrl(item.url)
    const title = clampText(item.title, MAX_TITLE_CHARS)
    if (!candidateUrl || !title) {
      throw new PhaseGAdapterError({
        provider: 'web_exa_lite',
        outcomeKind: 'malformed_reply',
        code: 'provider_response_invalid',
        dispatched: true,
      })
    }
    if (item.score !== undefined && (typeof item.score !== 'number' || !Number.isFinite(item.score))) {
      throw new PhaseGAdapterError({
        provider: 'web_exa_lite',
        outcomeKind: 'malformed_reply',
        code: 'provider_response_invalid',
        dispatched: true,
      })
    }

    const originHost = new URL(candidateUrl).hostname
    // #482 Result contract: discard provider summaries/text; emit locator + title metadata only.
    const snippet = clampText(`${title} (${originHost})`, MAX_SNIPPET_CHARS)

    const candidateHashBytes = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${candidateUrl}#${index}`)),
    )
    const candidateHash = [...candidateHashBytes.slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join('')

    candidates.push({
      id: `web:${candidateHash}:${index}`,
      title,
      url: candidateUrl,
      snippet,
      lane: 'web_exa_lite',
      provenanceTier: 'T1',
      rightsStatus: 'unknown',
      attribution: originHost,
      publisher: originHost,
      ...(typeof item.score === 'number' ? { score: item.score } : {}),
      costMicroUsd: index === 0 ? actualChargeMicroUsd : 0,
    })
  }

  return {
    provider: 'web_exa_lite',
    requestId: payload.requestId.trim(),
    maxChargeMicroUsd: profileMaxChargeMicroUsd,
    actualChargeMicroUsd,
    estimatedChargeMicroUsd,
    candidates,
  }
}

export type FreeWebSearchConfig = {
  endpoint: string
  endpointOrigin?: string
  apiKey?: string
  credentialRef?: string
}

/**
 * Reads free-tier web search configuration (`PHASE_G_FREE_WEB_SEARCH_ENDPOINT`
 * and optional `PHASE_G_FREE_WEB_SEARCH_API_KEY`) and fails closed when
 * unconfigured or non-HTTPS/private.
 */
export function readFreeWebSearchConfig(
  env: Record<string, string | undefined> = process.env,
): FreeWebSearchConfig {
  const rawEndpoint = env.PHASE_G_FREE_WEB_SEARCH_ENDPOINT?.trim()
  const canonical = rawEndpoint ? canonicalizeDiscoveryUrl(rawEndpoint) : null
  if (!canonical) {
    throw new PhaseGAdapterError({
      provider: 'free_web_search',
      outcomeKind: 'definitive_no_charge',
      code: 'config_invalid',
      dispatched: false,
      message: 'Free web search endpoint is unconfigured or invalid',
    })
  }
  const apiKey = env.PHASE_G_FREE_WEB_SEARCH_API_KEY?.trim()
  if (apiKey !== undefined && apiKey.length > 0 && (apiKey.length < 8 || apiKey.length > 512 || /\s/u.test(apiKey))) {
    throw new PhaseGAdapterError({
      provider: 'free_web_search',
      outcomeKind: 'definitive_no_charge',
      code: 'config_invalid',
      dispatched: false,
      message: 'Free web search API key is invalid',
    })
  }
  return {
    endpoint: canonical,
    endpointOrigin: new URL(canonical).origin,
    ...(apiKey ? { apiKey, credentialRef: 'env:PHASE_G_FREE_WEB_SEARCH_API_KEY' } : { credentialRef: 'keyless' }),
  }
}

/**
 * ADR-0011 free-tier web search adapter ($0 cost, single-account free tier ahead
 * of paid Exa Lite overflow). Emits locator + title metadata only; publisher
 * safe-fetch verifies the live page before coverage counts.
 */
export async function searchFreeWebTier(
  rawQuery: string,
  options: {
    config?: FreeWebSearchConfig
    env?: Record<string, string | undefined>
    limit?: number
    timeoutMs?: number
    maxBytes?: number
    mailto?: string
    nowMs?: number
    fetcher?: FetchLike
  } = {},
): Promise<OpenDatabaseSearchResult> {
  const query = admitLearnV2PublicQuery(rawQuery)
  const config = options.config ?? readFreeWebSearchConfig(options.env)
  const limit = clampLimit(options.limit, 5)
  const url = new URL(config.endpoint)
  url.searchParams.set('q', query)
  url.searchParams.set('limit', String(limit))

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': buildPoliteUserAgent(options.mailto),
  }
  if (config.apiKey) {
    headers['X-Subscription-Token'] = config.apiKey
  }

  const payload = await boundedJsonFetch({
    fetcher: options.fetcher ?? fetch,
    endpoint: url.toString(),
    init: {
      method: 'GET',
      headers,
    },
    timeoutMs: options.timeoutMs ?? FREE_WEB_SEARCH_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? FREE_WEB_SEARCH_MAX_BODY_BYTES,
    provider: 'free_web_search',
    paidProvider: false,
    nowMs: options.nowMs,
  })

  const rawItems = isRecord(payload) && Array.isArray(payload.results)
    ? payload.results
    : isRecord(payload) && isRecord(payload.web) && Array.isArray(payload.web.results)
      ? payload.web.results
      : null
  if (!rawItems) {
    throw new PhaseGAdapterError({
      provider: 'free_web_search',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  }

  const candidates: DiscoveryCandidate[] = []
  for (let index = 0; index < Math.min(rawItems.length, limit); index++) {
    const item = rawItems[index]
    if (!isRecord(item) || typeof item.url !== 'string' || typeof item.title !== 'string') continue
    const candidateUrl = validateCandidateUrl(item.url)
    const title = clampText(stripMarkup(item.title), MAX_TITLE_CHARS)
    if (!candidateUrl || !title) continue
    const originHost = new URL(candidateUrl).hostname
    const snippet = clampText(`${title} (${originHost})`, MAX_SNIPPET_CHARS)
    const hashBytes = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`free:${candidateUrl}#${index}`)),
    )
    const idHash = [...hashBytes.slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join('')
    candidates.push({
      id: `freeweb:${idHash}:${index}`,
      title,
      url: candidateUrl,
      snippet,
      lane: 'free_web_search',
      provenanceTier: 'T1',
      rightsStatus: 'unknown',
      attribution: originHost,
      publisher: originHost,
      costMicroUsd: 0,
    })
  }

  return {
    provider: 'free_web_search',
    costMicroUsd: 0,
    candidates,
  }
}
