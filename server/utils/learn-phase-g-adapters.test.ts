import { describe, expect, test, vi } from 'vitest'
import { PublicQueryAdmissionError } from './learn-v2-public-query'
import {
  EXA_LITE_MAX_CHARGE_MICRO_USD,
  PhaseGAdapterError,
  readExaLiteConfig,
  searchCrossrefOpenDatabase,
  searchExaLite,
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
        config: { apiKey: 'exa-test-key-1234567890', endpoint: 'https://api.exa.ai/search' },
      })).rejects.toThrow(PublicQueryAdmissionError)
    }

    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('Keyless Wikimedia REST search adapter ($0, CC-BY-SA-4.0)', () => {
  test('returns bounded T1 candidates with CC-BY-SA-4.0 attribution and strips HTML tags', async () => {
    const fetcher = vi.fn<FetchLike>(async (input, init) => {
      const url = new URL(String(input))
      expect(url.hostname).toBe('en.wikipedia.org')
      expect(url.searchParams.get('q')).toBe('eigenvalues and eigenvectors')
      expect(url.searchParams.get('limit')).toBe('2')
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
            id: 43,
            key: 'Singular_value_decomposition',
            title: 'Singular value decomposition',
            description: 'Factorization of a real or complex matrix',
          },
          {
            id: 44,
            key: 'Matrix_(mathematics)',
            title: 'Should be truncated by limit',
            description: 'Extra item beyond requested limit',
          },
        ],
      })
    })

    const result = await searchWikimediaOpenDatabase('eigenvalues and eigenvectors', {
      limit: 2,
      fetcher,
    })

    expect(result.costMicroUsd).toBe(0)
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0]).toMatchObject({
      id: 'wikimedia:42',
      title: 'Eigenvalues and eigenvectors',
      url: 'https://en.wikipedia.org/wiki/Eigenvalues_and_eigenvectors',
      snippet: 'In linear algebra , an eigenvector & eigenvalue...',
      lane: 'open_database_wikimedia',
      provenanceTier: 'T1',
      rightsStatus: 'permitted',
      license: 'CC-BY-SA-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      attribution: 'Wikipedia contributors (CC BY-SA 4.0)',
      costMicroUsd: 0,
    })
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
  test('sends polite mailto User-Agent and parses bounded DOI/abstract/license metadata', async () => {
    const fetcher = vi.fn<FetchLike>(async (input, init) => {
      const url = new URL(String(input))
      expect(url.hostname).toBe('api.crossref.org')
      expect(url.searchParams.get('query')).toBe('spaced repetition memory retention')
      expect(url.searchParams.get('rows')).toBe('3')
      expect((init?.headers as Record<string, string>)['User-Agent']).toContain('mailto:ops@budds.app')
      return makeJsonResponse({
        message: {
          items: [
            {
              DOI: '10.1037/0033-2909.132.3.354',
              title: ['Distributed practice in verbal recall tasks'],
              abstract: '<jats:p>A quantitative review of <jats:italic>spacing effects</jats:italic>.</jats:p>',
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
      snippet: 'A quantitative review of spacing effects .',
      rightsStatus: 'permitted',
      license: 'CC-BY',
      attribution: 'Nicholas Cepeda et al. (2006) DOI: 10.1037/0033-2909.132.3.354',
      costMicroUsd: 0,
    })
    expect(result.candidates[1]).toMatchObject({
      url: 'https://doi.org/10.1111/j.1467-9280.2006.01693.x',
      rightsStatus: 'unknown',
    })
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

  test('returns bounded candidates, caps charge at 4,000 micro-USD, and does not cache payloads across calls', async () => {
    let callCount = 0
    const fetcher = vi.fn<FetchLike>(async (_input, init) => {
      callCount++
      expect((init?.headers as Record<string, string>)['x-api-key']).toBe('exa-valid-key-123456')
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      expect(body).toEqual({
        query: 'postgresql mvcc isolation levels',
        type: 'fast',
        numResults: 4,
        contents: false,
      })
      return makeJsonResponse({
        requestId: `exa-req-${callCount}`,
        costDollars: { total: 0.0035 },
        results: [
          {
            title: 'PostgreSQL MVCC Documentation',
            url: 'https://www.postgresql.org/docs/current/mvcc.html',
            summary: 'Multi-Version Concurrency Control overview.',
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
    expect(first.actualChargeMicroUsd).toBe(3_500)
    expect(first.candidates[0]).toMatchObject({
      lane: 'web_exa_lite',
      provenanceTier: 'T1',
      url: 'https://www.postgresql.org/docs/current/mvcc.html',
      costMicroUsd: 3_500,
    })
  })

  test('classifies definitive_no_charge vs ambiguous_timeout vs malformed_reply accurately', async () => {
    const config = { apiKey: 'exa-valid-key-123456', endpoint: 'https://api.exa.ai/search' }

    // 401 / 429 -> definitive_no_charge
    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => new Response('{"error":"rate limited"}', { status: 429 }),
    })).rejects.toMatchObject({
      outcomeKind: 'definitive_no_charge',
      code: 'provider_rate_limited',
      httpStatus: 429,
    })

    await expect(searchExaLite('distributed consensus raft', {
      config,
      fetcher: async () => new Response('{"error":"unauthorized"}', { status: 401 }),
    })).rejects.toMatchObject({
      outcomeKind: 'definitive_no_charge',
      code: 'provider_rejected_unbilled',
      httpStatus: 401,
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
})
