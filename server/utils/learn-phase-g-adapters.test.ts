import { describe, expect, test, vi } from 'vitest'
import { PublicQueryAdmissionError } from './learn-v2-public-query'
import {
  EXA_LITE_MAX_CHARGE_MICRO_USD,
  EXA_QUALIFIED_WORST_CASE_MICRO_USD,
  parseRetryAfterMs,
  PhaseGAdapterError,
  readExaLiteConfig,
  searchCrossrefOpenDatabase,
  searchExaLite,
  searchFreeWebTier,
  searchWikimediaOpenDatabase,
  type FetchLike,
} from './learn-phase-g-adapters'

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('Phase G discovery adapters — query privacy screen before egress', () => {
  test('denies private/email/secret queries before any outbound fetch across all adapters', async () => {
    const fetcher = vi.fn<FetchLike>()
    const syntheticToken = ['sk', 'live', '1234567890abcdef'].join('_')
    const privateQueries = [
      'notes from alice@example.com about linear algebra',
      `my api_key ${syntheticToken}`,
      'see https://internal.corp/secret-doc',
      'read /Users/alice/notes.pdf',
    ]

    for (const badQuery of privateQueries) {
      await expect(searchWikimediaOpenDatabase(badQuery, { fetcher })).rejects.toThrow(PublicQueryAdmissionError)
      await expect(searchCrossrefOpenDatabase(badQuery, { fetcher })).rejects.toThrow(PublicQueryAdmissionError)
      await expect(searchExaLite(badQuery, {
        fetcher,
        config: { apiKey: 'exa-test-key-1234567890' },
      })).rejects.toThrow(PublicQueryAdmissionError)
    }

    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('Keyless Wikimedia REST search adapter ($0)', () => {
  test('returns bounded T1 locator candidates without provider excerpts, keeps rights unknown until safe-fetch, and blocks path traversal', async () => {
    const fetcher = vi.fn<FetchLike>(async (input, init) => {
      const url = new URL(String(input))
      expect(url.hostname).toBe('en.wikipedia.org')
      expect(url.searchParams.get('q')).toBe('eigenvalues and eigenvectors')
      expect(url.searchParams.get('limit')).toBe('3')
      expect((init?.headers as Record<string, string>)['User-Agent']).toContain('BuddsLearnDiscovery/1.0')
      return makeJsonResponse({
        pages: [
          {
            id: 42,
            key: 'Eigenvalues_and_eigenvectors',
            title: 'Eigenvalues and eigenvectors',
            excerpt: 'In <span class="searchmatch">linear algebra</span>, an eigenvector &amp; eigenvalue...',
          },
          {
            id: 99,
            key: '../w/index.php',
            title: 'Path traversal attempt',
            description: 'Must be dropped',
          },
          {
            id: 43,
            key: 'Singular_value_decomposition',
            title: 'Singular value decomposition',
            description: 'Factorization of a real or complex matrix',
          },
        ],
      })
    })

    const result = await searchWikimediaOpenDatabase('eigenvalues and eigenvectors', {
      limit: 3,
      fetcher,
    })

    expect(result.costMicroUsd).toBe(0)
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0]).toMatchObject({
      id: 'wikimedia:42',
      title: 'Eigenvalues and eigenvectors',
      url: 'https://en.wikipedia.org/wiki/Eigenvalues_and_eigenvectors',
      snippet: 'Eigenvalues and eigenvectors',
      lane: 'open_database_wikimedia',
      provenanceTier: 'T1',
      rightsStatus: 'unknown',
      costMicroUsd: 0,
    })
    expect(result.candidates.some(c => c.url.includes('/w/index.php'))).toBe(false)
  })

  test('enforces byte limits, timeouts, and malformed reply classification', async () => {
    const oversizedFetcher: FetchLike = async () => new Response('x'.repeat(256), {
      status: 200,
      headers: { 'content-length': '256' },
    })
    await expect(searchWikimediaOpenDatabase('linear algebra', {
      maxBytes: 64,
      fetcher: oversizedFetcher,
    })).rejects.toMatchObject({
      name: 'PhaseGAdapterError',
      outcomeKind: 'malformed_reply',
      code: 'provider_response_oversized',
    })

    const hangingFetcher: FetchLike = async (_input, init) => await new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
    await expect(searchWikimediaOpenDatabase('linear algebra', {
      timeoutMs: 15,
      fetcher: hangingFetcher,
    })).rejects.toMatchObject({
      name: 'PhaseGAdapterError',
      outcomeKind: 'ambiguous_timeout',
      code: 'provider_timeout',
    })
  })
})

describe('Keyless Crossref Works API adapter ($0, polite mailto)', () => {
  test('sends polite mailto User-Agent, omits abstracts, rejects spoofed license hosts, and keeps rights unknown until safe-fetch', async () => {
    const fetcher = vi.fn<FetchLike>(async (input, init) => {
      const url = new URL(String(input))
      expect(url.hostname).toBe('api.crossref.org')
      expect(url.searchParams.get('query')).toBe('spaced repetition memory retention')
      expect(url.searchParams.get('rows')).toBe('3')
      expect(url.searchParams.get('select')).not.toContain('abstract')
      expect((init?.headers as Record<string, string>)['User-Agent']).toContain('mailto:ops@budds.app')
      return makeJsonResponse({
        message: {
          items: [
            {
              DOI: '10.1037/0033-2909.132.3.354',
              title: ['Distributed practice in verbal recall tasks'],
              abstract: '<jats:p>Third-party publisher abstract that must be discarded.</jats:p>',
              URL: 'http://dx.doi.org/10.1037/0033-2909.132.3.354',
              author: [{ given: 'Nicholas', family: 'Cepeda' }, { given: 'Harold', family: 'Pashler' }],
              published: { 'date-parts': [[2006]] },
              publisher: 'American Psychological Association',
              license: [{ URL: 'https://creativecommons.org/licenses/by/4.0/' }],
            },
            {
              DOI: '10.1111/j.1467-9280.2006.01693.x',
              title: ['Test-enhanced learning'],
              author: [{ given: 'Henry', family: 'Roediger' }],
              published: { 'date-parts': [[2006]] },
              license: [{ URL: 'https://evil.example/creativecommons.org/licenses/by/' }],
            },
          ],
        },
      })
    })

    const result = await searchCrossrefOpenDatabase('spaced repetition memory retention', {
      limit: 3,
      mailto: 'ops@budds.app',
      fetcher,
    })

    expect(result.costMicroUsd).toBe(0)
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0]).toMatchObject({
      lane: 'open_database_crossref',
      provenanceTier: 'T1',
      url: 'https://dx.doi.org/10.1037/0033-2909.132.3.354',
      doi: '10.1037/0033-2909.132.3.354',
      rightsStatus: 'unknown',
      license: 'CC-BY',
      attribution: 'Nicholas Cepeda et al. (2006) DOI: 10.1037/0033-2909.132.3.354',
      costMicroUsd: 0,
    })
    expect(result.candidates[0]?.snippet).not.toContain('Third-party publisher abstract')
    expect(result.candidates[1]).toMatchObject({
      url: 'https://doi.org/10.1111/j.1467-9280.2006.01693.x',
      rightsStatus: 'unknown',
    })
    expect(result.candidates[1]?.license).toBeUndefined()
    // Never disclose discovery provider ("Crossref") as publisher when upstream publisher metadata is omitted.
    expect(result.candidates[1]?.publisher).toBeUndefined()
  })
})

describe('Exa Lite paid overflow adapter (4,000 micro-USD cap & typed error classification)', () => {
  test('fails closed with definitive_no_charge when EXA_API_KEY is unconfigured or invalid', async () => {
    expect(() => readExaLiteConfig({})).toThrow(PhaseGAdapterError)
    try {
      readExaLiteConfig({ EXA_API_KEY: 'short' })
    }
    catch (error) {
      expect(error).toMatchObject({
        provider: 'web_exa_lite',
        outcomeKind: 'definitive_no_charge',
        code: 'config_invalid',
        dispatched: false,
      })
    }

    const fetcher = vi.fn<FetchLike>()
    await expect(searchExaLite('postgresql mvcc isolation levels', {
      env: {},
      fetcher,
    })).rejects.toMatchObject({
      outcomeKind: 'definitive_no_charge',
      code: 'config_invalid',
      dispatched: false,
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  test('pins Exa lite + moderation, conservatively holds 4,000 micro-USD against costDollars estimate, discards snippets, and never caches', async () => {
    let callCount = 0
    const fetcher = vi.fn<FetchLike>(async (input, init) => {
      callCount++
      expect(String(input)).toBe('https://api.exa.ai/search')
      expect((init?.headers as Record<string, string>)['x-api-key']).toBe('exa-valid-key-123456')
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      expect(body).toEqual({
        query: 'postgresql mvcc isolation levels',
        type: 'lite',
        numResults: 4,
        contents: false,
        moderation: true,
      })
      return makeJsonResponse({
        requestId: `exa-req-${callCount}`,
        costDollars: { total: 0.0035 },
        results: [
          {
            title: 'PostgreSQL MVCC Documentation',
            url: 'https://www.postgresql.org/docs/current/mvcc.html',
            summary: 'Provider summary text that must not persist.',
            score: 0.94,
          },
        ],
      })
    })

    const first = await searchExaLite('postgresql mvcc isolation levels', {
      env: { EXA_API_KEY: 'exa-valid-key-123456' },
      limit: 4,
      fetcher,
    })
    const second = await searchExaLite('postgresql mvcc isolation levels', {
      env: { EXA_API_KEY: 'exa-valid-key-123456' },
      limit: 4,
      fetcher,
    })

    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(first.requestId).toBe('exa-req-1')
    expect(second.requestId).toBe('exa-req-2')
    expect(first.maxChargeMicroUsd).toBe(EXA_LITE_MAX_CHARGE_MICRO_USD)
    expect(first.actualChargeMicroUsd).toBe(EXA_LITE_MAX_CHARGE_MICRO_USD)
    expect(first.estimatedChargeMicroUsd).toBe(3_500)
    expect(first.candidates[0]).toMatchObject({
      lane: 'web_exa_lite',
      provenanceTier: 'T1',
      url: 'https://www.postgresql.org/docs/current/mvcc.html',
      snippet: 'PostgreSQL MVCC Documentation (www.postgresql.org)',
      costMicroUsd: EXA_LITE_MAX_CHARGE_MICRO_USD,
    })
  })

  test('classifies definitive_no_charge vs ambiguous_timeout (including 429) vs malformed_reply accurately', async () => {
    const config = { apiKey: 'exa-valid-key-123456' }

    // #482 Item 3 & #830 Req 2: 429 on paid provider stays ambiguous_timeout AND extracts Retry-After cooldown!
    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => new Response('{"error":"rate limited"}', {
        status: 429,
        headers: { 'Retry-After': '45' },
      }),
    })).rejects.toMatchObject({
      outcomeKind: 'ambiguous_timeout',
      code: 'provider_rate_limited',
      httpStatus: 429,
      retryAfterMs: 45_000,
    })

    // #830 Req 2: Post-dispatch bare HTTP 400/401/402/403 errors stay ambiguous_timeout
    // UNLESS the active approved provider profile defines a verified no-charge contract.
    for (const status of [400, 401, 402, 403]) {
      await expect(searchExaLite('distributed consensus raft', {
        config,
        fetcher: async () => new Response('{"error":"rejected"}', { status }),
      }), `bare HTTP ${status}`).rejects.toMatchObject({
        outcomeKind: 'ambiguous_timeout',
        code: 'provider_rejected_ambiguous',
        httpStatus: status,
      })
    }

    // With an approved provider profile verified no-charge contract for 401, 401 becomes definitive_no_charge
    // while 403 (not in the contract) remains ambiguous_timeout.
    await expect(searchExaLite('distributed consensus raft', {
      config,
      verifiedNoChargeHttpStatuses: [401],
      fetcher: async () => new Response('{"error":"unauthorized"}', { status: 401 }),
    })).rejects.toMatchObject({
      outcomeKind: 'definitive_no_charge',
      code: 'provider_rejected_unbilled',
      httpStatus: 401,
    })

    await expect(searchExaLite('distributed consensus raft', {
      config,
      verifiedNoChargeHttpStatuses: [401],
      fetcher: async () => new Response('{"error":"forbidden"}', { status: 403 }),
    })).rejects.toMatchObject({
      outcomeKind: 'ambiguous_timeout',
      code: 'provider_rejected_ambiguous',
      httpStatus: 403,
    })

    // 503 / timeout / network error -> ambiguous_timeout (retains full 4,000 micro-USD hold!)
    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => new Response('service unavailable', { status: 503 }),
    })).rejects.toMatchObject({
      outcomeKind: 'ambiguous_timeout',
      code: 'provider_server_error',
      dispatched: true,
    })

    await expect(searchExaLite('distributed consensus raft', {
      config,
      timeoutMs: 15,
      fetcher: async (_input, init) => await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    })).rejects.toMatchObject({
      outcomeKind: 'ambiguous_timeout',
      code: 'provider_timeout',
      dispatched: true,
    })

    // Empty body, invalid JSON, missing requestId, non-https URL, charge > 4,000 micro-USD -> malformed_reply
    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => new Response('', { status: 200 }),
    })).rejects.toMatchObject({
      outcomeKind: 'malformed_reply',
      code: 'provider_response_empty',
      dispatched: true,
    })

    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => new Response('{not json', { status: 200 }),
    })).rejects.toMatchObject({
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })

    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => makeJsonResponse({
        requestId: 'exa-overcharge',
        costDollars: { total: 0.01 },
        results: [],
      }),
    })).rejects.toMatchObject({
      outcomeKind: 'malformed_reply',
      code: 'provider_charge_exceeded',
      dispatched: true,
    })

    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => makeJsonResponse({
        requestId: 'exa-bad-url',
        results: [{ title: 'Bad', url: 'http://insecure.example/page' }],
      }),
    })).rejects.toMatchObject({
      outcomeKind: 'malformed_reply',
      code: 'provider_response_invalid',
      dispatched: true,
    })
  })

  test('parses Retry-After headers (seconds & HTTP-date) and runs free_web_search adapter at $0 (#830)', async () => {
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    expect(parseRetryAfterMs('30', now)).toBe(30_000)
    expect(parseRetryAfterMs(new Date(now + 120_000).toUTCString(), now)).toBe(120_000)
    // A1: preserves full Retry-After duration above 1h without silently truncating to 3,600,000ms
    expect(parseRetryAfterMs('7200', now)).toBe(7_200_000)
    expect(parseRetryAfterMs('invalid', now)).toBeUndefined()

    // M5: adapter rejects underfunded paid profile below EXA_QUALIFIED_WORST_CASE_MICRO_USD before egress
    expect(EXA_QUALIFIED_WORST_CASE_MICRO_USD).toBe(4_000)
    const underfundedFetcher = vi.fn<FetchLike>()
    await expect(searchExaLite('postgresql mvcc isolation levels', {
      config: { apiKey: 'exa-valid-key-123456' },
      maxChargeMicroUsd: 2_500,
      fetcher: underfundedFetcher,
    })).rejects.toMatchObject({
      outcomeKind: 'definitive_no_charge',
      code: 'config_invalid',
      dispatched: false,
    })
    expect(underfundedFetcher).not.toHaveBeenCalled()

    const freeFetcher = vi.fn<FetchLike>(async (input) => {
      const url = new URL(String(input))
      expect(url.searchParams.get('q')).toBe('linear algebra eigenvalues')
      return makeJsonResponse({
        results: [
          { title: 'Eigenvalues Overview', url: 'https://math.libretexts.org/eigenvalues' },
          { title: 'Blocked Private Host', url: 'https://127.0.0.1/secret' },
        ],
      })
    })
    const res = await searchFreeWebTier('linear algebra eigenvalues', {
      config: { endpoint: 'https://search.example.org/api/v1/search' },
      fetcher: freeFetcher,
    })
    expect(res.provider).toBe('free_web_search')
    expect(res.costMicroUsd).toBe(0)
    expect(res.candidates).toHaveLength(1)
    expect(res.candidates[0]).toMatchObject({
      lane: 'free_web_search',
      provenanceTier: 'T1',
      rightsStatus: 'unknown',
      url: 'https://math.libretexts.org/eigenvalues',
      costMicroUsd: 0,
    })
  })
})
