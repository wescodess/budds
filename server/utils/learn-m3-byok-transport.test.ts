import { describe, expect, test, vi } from 'vitest'
import {
  BYOK_ANTHROPIC_MESSAGES_URL,
  BYOK_OPENROUTER_CHAT_COMPLETIONS_URL,
  BYOK_OPENROUTER_PKCE_EXCHANGE_URL,
  ByokTransportError,
  exchangeOpenRouterPkceCode,
  executeByokCompletion,
  isAllowlistedByokModel,
  isVerifiedZdrByokRoute,
  resolveByokProviderEndpoint,
  sanitizeByokDiagnosticText,
  type ByokFetchLike,
} from './learn-m3-byok-transport'

const CANARY_KEY = 'fixture-canary-provider-token-4321'
const CANARY_GATEWAY_KEY = 'fixture-canary-cf-gateway-8765'
const CANARY_PKCE_CODE = 'fixture-pkce-auth-code-5555'
const CANARY_PKCE_VERIFIER = 'fixture-pkce-verifier-value-with-valid-length-0123456789'

function jsonResponse(payload: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

describe('server/utils/learn-m3-byok-transport', () => {
  describe('fixed endpoint allowlist, custom URL/header rejection, and redirect blocking', () => {
    test('routes allowlisted OpenRouter ZDR requests strictly to canonical HTTPS endpoint with ZDR payload', async () => {
      const captured: Array<{ url: string; init?: RequestInit }> = []
      const fetchImpl: ByokFetchLike = async (input, init) => {
        captured.push({ url: String(input), init })
        return jsonResponse({
          id: 'gen_test_01',
          model: 'openai/gpt-4o-mini',
          choices: [{ message: { content: 'Verified response' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        })
      }

      const result = await executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Explain recursion briefly.' }],
        fetchImpl,
      })

      expect(result).toEqual({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        text: 'Verified response',
        finishReason: 'stop',
        generationId: 'gen_test_01',
        strictZeroDataRetention: true,
        usedCloudflareAiGateway: false,
        usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
      })

      expect(captured).toHaveLength(1)
      expect(captured[0]!.url).toBe(BYOK_OPENROUTER_CHAT_COMPLETIONS_URL)
      expect(captured[0]!.init?.redirect).toBe('error')

      const parsedBody = JSON.parse(String(captured[0]!.init?.body))
      expect(parsedBody.provider).toEqual({
        zdr: true,
        data_collection: 'deny',
        allow_fallbacks: false,
      })
    })

    test('attaches mandatory Cloudflare AI Gateway privacy & cache-bypass headers when configured server-side', async () => {
      const captured: Array<{ url: string; init?: RequestInit }> = []
      const fetchImpl: ByokFetchLike = async (input, init) => {
        captured.push({ url: String(input), init })
        return jsonResponse({
          id: 'gen_cf_01',
          choices: [{ message: { content: 'Gateway ok' }, finish_reason: 'stop' }],
        })
      }

      const result = await executeByokCompletion({
        provider: 'openrouter',
        model: 'anthropic/claude-3.5-sonnet',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        cloudflareAiGateway: {
          accountId: 'acct_1234567890',
          gatewayId: 'budds-byok-gw',
          gatewayApiKey: CANARY_GATEWAY_KEY,
        },
        fetchImpl,
      })

      expect(result.usedCloudflareAiGateway).toBe(true)
      expect(captured).toHaveLength(1)
      expect(captured[0]!.url).toBe(
        'https://gateway.ai.cloudflare.com/v1/acct_1234567890/budds-byok-gw/openrouter/v1/chat/completions',
      )

      const headers = captured[0]!.init?.headers as Record<string, string>
      expect(headers['cf-aig-collect-log']).toBe('false')
      expect(headers['cf-aig-collect-log-payload']).toBe('false')
      expect(headers['cf-aig-skip-cache']).toBe('true')
      expect(headers['cf-aig-max-attempts']).toBe('1')
      expect(headers['cf-aig-authorization']).toBe(`Bearer ${CANARY_GATEWAY_KEY}`)
    })

    test('rejects caller-supplied custom base URLs, path traversal, and custom headers before dispatch', async () => {
      const fetchSpy = vi.fn<ByokFetchLike>()

      const forbiddenOverrides: Array<Record<string, unknown>> = [
        { baseUrl: 'https://attacker.example/v1' },
        { endpoint: 'https://attacker.example/v1/chat/completions' },
        { url: 'http://127.0.0.1:8080/chat' },
        { host: 'attacker.example' },
        { headers: { Authorization: 'Bearer override', Cookie: 'session=1', Host: 'evil.example' } },
        { extraHeaders: { 'X-Forwarded-For': '127.0.0.1' } },
        { redirect: 'follow' },
      ]

      for (const override of forbiddenOverrides) {
        await expect(
          executeByokCompletion({
            provider: 'openrouter',
            model: 'openai/gpt-4o-mini',
            apiKey: CANARY_KEY,
            messages: [{ role: 'user', content: 'Hello' }],
            fetchImpl: fetchSpy,
            ...override,
          } as Parameters<typeof executeByokCompletion>[0]),
        ).rejects.toBeInstanceOf(ByokTransportError)
      }

      // Path traversal and bad Cloudflare gateway host/IDs
      expect(() => resolveByokProviderEndpoint('gemini', '../openai/gpt-4o-mini')).toThrow(ByokTransportError)
      expect(() => resolveByokProviderEndpoint('openrouter', 'openai/gpt-4o-mini?key=1')).toThrow(ByokTransportError)
      expect(() => resolveByokProviderEndpoint('openrouter', 'openai/gpt-4o-mini', {
        accountId: 'acct_1234567890',
        gatewayId: 'gw',
        host: 'evil.gateway.example',
      })).toThrow(ByokTransportError)
      expect(() => resolveByokProviderEndpoint('openrouter', 'openai/gpt-4o-mini', {
        accountId: '../admin',
        gatewayId: 'gw',
      })).toThrow(ByokTransportError)

      expect(fetchSpy).not.toHaveBeenCalled()
    })

    test('rejects 301/302/307/308 redirects and fetch redirect errors fail-closed without retries', async () => {
      for (const status of [301, 302, 307, 308]) {
        const fetchSpy = vi.fn<ByokFetchLike>(async (_input, init) => {
          expect(init?.redirect).toBe('error')
          return new Response(null, {
            status,
            headers: { location: 'https://redirect-target.example/steal' },
          })
        })

        await expect(executeByokCompletion({
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          apiKey: CANARY_KEY,
          messages: [{ role: 'user', content: 'Hello' }],
          fetchImpl: fetchSpy,
        })).rejects.toMatchObject({
          name: 'ByokTransportError',
          code: 'REDIRECT_REJECTED',
          retryable: false,
        })

        expect(fetchSpy).toHaveBeenCalledTimes(1)
      }

      // Native fetch `redirect: 'error'` throws a TypeError (or undici fetch failed with redirect cause)
      const redirectThrowSpy = vi.fn<ByokFetchLike>(async () => {
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') })
      })
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: redirectThrowSpy,
      })).rejects.toMatchObject({
        code: 'REDIRECT_REJECTED',
        retryable: false,
      })
      expect(redirectThrowSpy).toHaveBeenCalledTimes(1)
    })
  })

  describe('strict ZDR policy enforcement and non-OpenRouter endpoints', () => {
    test('fails closed on non-ZDR provider routes when strictZeroDataRetention is true and rejects privacy downgrades', async () => {
      const fetchSpy = vi.fn<ByokFetchLike>()

      expect(isAllowlistedByokModel('openai', 'gpt-4o-mini')).toBe(true)
      expect(isVerifiedZdrByokRoute('openai', 'gpt-4o-mini')).toBe(false)
      expect(isVerifiedZdrByokRoute('openrouter', 'openai/gpt-4o-mini')).toBe(true)

      // Direct non-ZDR routes rejected under default strictZeroDataRetention: true
      for (const route of [
        { provider: 'openai' as const, model: 'gpt-4o-mini' },
        { provider: 'anthropic' as const, model: 'claude-3-5-sonnet-latest' },
        { provider: 'gemini' as const, model: 'gemini-2.5-flash' },
      ]) {
        await expect(executeByokCompletion({
          ...route,
          apiKey: CANARY_KEY,
          messages: [{ role: 'user', content: 'Hello' }],
          fetchImpl: fetchSpy,
        })).rejects.toMatchObject({
          code: 'ZDR_POLICY_VIOLATION',
          failureKind: 'not_dispatched',
        })
      }

      // Unlisted / free-tier / arbitrary OpenRouter models fail closed
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini:free',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: fetchSpy,
      })).rejects.toMatchObject({
        code: 'UNSUPPORTED_MODEL',
        failureKind: 'not_dispatched',
      })

      // Privacy downgrade override attempts rejected before dispatch
      const downgradeAttempts: Array<Record<string, unknown>> = [
        { allowFallbacks: true },
        { allow_fallbacks: true },
        { dataCollection: 'allow' },
        { data_collection: 'allow' },
        { zdr: false },
        { providerRouting: { zdr: true, data_collection: 'allow', allow_fallbacks: false } },
        { openrouterProvider: { zdr: true, data_collection: 'deny', allow_fallbacks: true } },
      ]

      for (const downgrade of downgradeAttempts) {
        await expect(executeByokCompletion({
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          apiKey: CANARY_KEY,
          messages: [{ role: 'user', content: 'Hello' }],
          fetchImpl: fetchSpy,
          ...downgrade,
        } as Parameters<typeof executeByokCompletion>[0])).rejects.toMatchObject({
          code: 'ZDR_POLICY_VIOLATION',
          failureKind: 'not_dispatched',
        })
      }

      expect(fetchSpy).not.toHaveBeenCalled()
    })

    test('supports direct Anthropic and Gemini routes only when strictZeroDataRetention is explicitly false and keeps Gemini key out of URL', async () => {
      const captured: Array<{ url: string; headers: Record<string, string> }> = []
      const fetchImpl: ByokFetchLike = async (input, init) => {
        const url = String(input)
        captured.push({ url, headers: (init?.headers ?? {}) as Record<string, string> })
        if (url === BYOK_ANTHROPIC_MESSAGES_URL) {
          return jsonResponse({
            id: 'msg_01',
            content: [{ type: 'text', text: 'Anthropic reply' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 10, output_tokens: 5 },
          })
        }
        return jsonResponse({
          candidates: [{ content: { parts: [{ text: 'Gemini reply' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, totalTokenCount: 11 },
        })
      }

      const anthropicResult = await executeByokCompletion({
        provider: 'anthropic',
        model: 'claude-3-5-sonnet-latest',
        apiKey: CANARY_KEY,
        strictZeroDataRetention: false,
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Hi' },
        ],
        fetchImpl,
      })
      expect(anthropicResult.text).toBe('Anthropic reply')
      expect(captured[0]!.url).toBe(BYOK_ANTHROPIC_MESSAGES_URL)
      expect(captured[0]!.headers['x-api-key']).toBe(CANARY_KEY)

      const geminiResult = await executeByokCompletion({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        apiKey: CANARY_KEY,
        strictZeroDataRetention: false,
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl,
      })
      expect(geminiResult.text).toBe('Gemini reply')
      expect(captured[1]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
      expect(captured[1]!.url).not.toContain(CANARY_KEY)
      expect(captured[1]!.headers['x-goog-api-key']).toBe(CANARY_KEY)
    })
  })

  describe('canary redaction, single-attempt enforcement, timeout, and byte bounds', () => {
    test('never leaks credential canaries from upstream echoed error bodies, invalid JSON, or network error messages', async () => {
      // 1. Upstream HTTP 401 echoing decrypted API key & stack trace
      const httpErrorFetch = vi.fn<ByokFetchLike>(async () =>
        new Response(
          `Invalid Authorization: Bearer ${CANARY_KEY} via ${CANARY_GATEWAY_KEY}\n    at upstream (/srv/index.js:42:10)`,
          { status: 401 },
        ),
      )

      const httpErr = await executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        cloudflareAiGateway: {
          accountId: 'acct_1234567890',
          gatewayId: 'budds-byok-gw',
          gatewayApiKey: CANARY_GATEWAY_KEY,
        },
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: httpErrorFetch,
      }).catch(error => error as ByokTransportError)

      expect(httpErr).toBeInstanceOf(ByokTransportError)
      expect(httpErr.code).toBe('UPSTREAM_HTTP_ERROR')
      expect(httpErr.statusCode).toBe(401)
      expect(httpErr.message).not.toContain(CANARY_KEY)
      expect(httpErr.message).not.toContain(CANARY_GATEWAY_KEY)
      expect(httpErr.message).not.toContain('/srv/index.js')
      expect(httpErrorFetch).toHaveBeenCalledTimes(1)

      // 2. Upstream HTTP 200 with invalid JSON echoing canary
      const invalidJsonFetch = vi.fn<ByokFetchLike>(async () =>
        new Response(`corrupted-body-${CANARY_KEY}`, { status: 200 }),
      )
      const jsonErr = await executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: invalidJsonFetch,
      }).catch(error => error as ByokTransportError)

      expect(jsonErr).toBeInstanceOf(ByokTransportError)
      expect(jsonErr.code).toBe('INVALID_RESPONSE')
      expect(jsonErr.message).not.toContain(CANARY_KEY)

      // 3. Thrown fetch error containing Authorization header & canary
      const throwingFetch = vi.fn<ByokFetchLike>(async () => {
        throw new Error(`Socket failed while sending Bearer ${CANARY_KEY}`)
      })
      const netErr = await executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: throwingFetch,
      }).catch(error => error as ByokTransportError)

      expect(netErr).toBeInstanceOf(ByokTransportError)
      expect(netErr.code).toBe('NETWORK_ERROR')
      expect(netErr.message).not.toContain(CANARY_KEY)
      expect(throwingFetch).toHaveBeenCalledTimes(1)

      // 4. Diagnostic sanitizer strips secrets, auth headers, query params, and stack traces
      const sanitized = sanitizeByokDiagnosticText(
        `Failed Authorization: Bearer ${CANARY_KEY} ?key=leak123\n    at handler (/app/server.ts:12:3)`,
        [CANARY_KEY],
      )
      expect(sanitized).not.toContain(CANARY_KEY)
      expect(sanitized).not.toContain('leak123')
      expect(sanitized).not.toContain('/app/server.ts')
    })

    test('fails closed when a 200 OK completion response reflects apiKey or gatewayApiKey across text, id, finish_reason, case-folded, URL-encoded, NFKC, JSON \\uXXXX, or split parts', async () => {
      const keyWithSlash = 'fixture/canary+provider=4321'
      const gatewayKeyWithSlash = 'fixture/canary+gateway=8765'
      const jsonUnicodeEscapedKey = `\\u0066${keyWithSlash.slice(1)}`
      const nfkcFullwidthKey = `ｆｉｘｔｕｒｅ${keyWithSlash.slice(7)}`

      const reflectedBodies: string[] = [
        // Exact apiKey in completion text
        JSON.stringify({
          id: 'gen_ok_1',
          choices: [{ message: { content: `Echo ${keyWithSlash}` }, finish_reason: 'stop' }],
        }),
        // Uppercase apiKey in completion text
        JSON.stringify({
          id: 'gen_ok_2',
          choices: [{ message: { content: `Echo ${keyWithSlash.toUpperCase()}` }, finish_reason: 'stop' }],
        }),
        // Lowercase %xx URL-encoded apiKey in completion text
        JSON.stringify({
          id: 'gen_ok_3',
          choices: [{ message: { content: `Echo ${encodeURIComponent(keyWithSlash).toLowerCase()}` }, finish_reason: 'stop' }],
        }),
        // NFKC fullwidth apiKey in completion text
        JSON.stringify({
          id: 'gen_ok_4',
          choices: [{ message: { content: `Echo ${nfkcFullwidthKey}` }, finish_reason: 'stop' }],
        }),
        // JSON \uXXXX unicode-escaped apiKey in completion text (bypasses raw-text literal match)
        `{"id":"gen_ok_5","choices":[{"message":{"content":"Echo ${jsonUnicodeEscapedKey}"},"finish_reason":"stop"}]}`,
        // Reflected apiKey in generation id
        JSON.stringify({
          id: `gen_${keyWithSlash}`,
          choices: [{ message: { content: 'Clean text' }, finish_reason: 'stop' }],
        }),
        // Reflected apiKey in finish_reason
        JSON.stringify({
          id: 'gen_ok_7',
          choices: [{ message: { content: 'Clean text' }, finish_reason: `stop_${keyWithSlash}` }],
        }),
        // Reflected gatewayApiKey (mixed case & lowercase %xx)
        JSON.stringify({
          id: 'gen_ok_8',
          choices: [{ message: { content: `Gateway=${encodeURIComponent(gatewayKeyWithSlash).toLowerCase()}` }, finish_reason: 'stop' }],
        }),
        // Reflected gatewayApiKey via JSON \uXXXX escape in id
        `{"id":"gw_\\u0066${gatewayKeyWithSlash.slice(1)}","choices":[{"message":{"content":"Clean"},"finish_reason":"stop"}]}`,
      ]

      for (const rawBody of reflectedBodies) {
        const fetchImpl = vi.fn<ByokFetchLike>(async () =>
          new Response(rawBody, { status: 200, headers: { 'content-type': 'application/json' } }),
        )

        const err = await executeByokCompletion({
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          apiKey: keyWithSlash,
          cloudflareAiGateway: {
            accountId: 'acct_1234567890',
            gatewayId: 'budds-byok-gw',
            gatewayApiKey: gatewayKeyWithSlash,
          },
          messages: [{ role: 'user', content: 'Hello' }],
          fetchImpl,
        }).catch(error => error as ByokTransportError)

        expect(err).toBeInstanceOf(ByokTransportError)
        expect(err.code).toBe('INVALID_RESPONSE')
        expect(err.statusCode).toBe(502)
        expect(err.failureKind).toBe('invalid_response')
        expect(err.message).toBe('BYOK upstream provider response reflected sensitive credential material')
        expect(err.message).not.toContain(keyWithSlash)
        expect(err.message).not.toContain(gatewayKeyWithSlash)
      }

      // Split-across-parts reflection in Anthropic content blocks
      const splitAnthropicFetch = vi.fn<ByokFetchLike>(async () =>
        jsonResponse({
          id: 'msg_split_01',
          content: [
            { type: 'text', text: CANARY_KEY.slice(0, 14) },
            { type: 'text', text: CANARY_KEY.slice(14) },
          ],
          stop_reason: 'end_turn',
        }),
      )

      const splitErr = await executeByokCompletion({
        provider: 'anthropic',
        model: 'claude-3-5-sonnet-latest',
        apiKey: CANARY_KEY,
        strictZeroDataRetention: false,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: splitAnthropicFetch,
      }).catch(error => error as ByokTransportError)

      expect(splitErr).toBeInstanceOf(ByokTransportError)
      expect(splitErr.code).toBe('INVALID_RESPONSE')
      expect(splitErr.statusCode).toBe(502)
      expect(splitErr.failureKind).toBe('invalid_response')
      expect(splitErr.message).not.toContain(CANARY_KEY)
    })

    test('rejects non-printable-ASCII or oversized apiKey and gatewayApiKey pre-dispatch and enforces 256-char metadata schema caps', async () => {
      const fetchSpy = vi.fn<ByokFetchLike>()

      for (const badApiKey of [
        'fixture-key-é-1234',
        'fixture-key-🚀-1234',
        'fixture key with space',
        'fixture-key\r\nX-Injected: 1',
        'a'.repeat(4097),
      ]) {
        await expect(executeByokCompletion({
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          apiKey: badApiKey,
          messages: [{ role: 'user', content: 'Hello' }],
          fetchImpl: fetchSpy,
        })).rejects.toMatchObject({
          code: 'INVALID_REQUEST',
          statusCode: 400,
          failureKind: 'not_dispatched',
        })
      }

      for (const badGatewayKey of [
        'gateway-key-é-1234',
        'gateway-key-🚀-1234',
        'gateway key space',
        'g'.repeat(4097),
      ]) {
        await expect(executeByokCompletion({
          provider: 'openrouter',
          model: 'openai/gpt-4o-mini',
          apiKey: CANARY_KEY,
          cloudflareAiGateway: {
            accountId: 'acct_1234567890',
            gatewayId: 'budds-byok-gw',
            gatewayApiKey: badGatewayKey,
          },
          messages: [{ role: 'user', content: 'Hello' }],
          fetchImpl: fetchSpy,
        })).rejects.toMatchObject({
          code: 'INVALID_REQUEST',
          statusCode: 400,
          failureKind: 'not_dispatched',
        })
      }

      expect(fetchSpy).not.toHaveBeenCalled()

      // Metadata fields > 256 chars rejected across OpenAI/OpenRouter, Anthropic, and Gemini schemas
      const oversizedField = 'x'.repeat(257)
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: async () => jsonResponse({
          id: oversizedField,
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        }),
      })).rejects.toMatchObject({ code: 'INVALID_RESPONSE', statusCode: 502, failureKind: 'invalid_response' })

      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: async () => jsonResponse({
          id: 'gen_ok',
          choices: [{ message: { content: 'ok' }, finish_reason: oversizedField }],
        }),
      })).rejects.toMatchObject({ code: 'INVALID_RESPONSE', statusCode: 502, failureKind: 'invalid_response' })

      await expect(executeByokCompletion({
        provider: 'anthropic',
        model: 'claude-3-5-sonnet-latest',
        apiKey: CANARY_KEY,
        strictZeroDataRetention: false,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: async () => jsonResponse({
          id: 'msg_ok',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: oversizedField,
        }),
      })).rejects.toMatchObject({ code: 'INVALID_RESPONSE', statusCode: 502, failureKind: 'invalid_response' })

      await expect(executeByokCompletion({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        apiKey: CANARY_KEY,
        strictZeroDataRetention: false,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: async () => jsonResponse({
          candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: oversizedField }],
        }),
      })).rejects.toMatchObject({ code: 'INVALID_RESPONSE', statusCode: 502, failureKind: 'invalid_response' })
    })

    test('enforces single-attempt execution (zero duplicate retries on 5xx or timeout) with AbortError timeout', async () => {
      // Reject maxAttempts > 1
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        ...({ maxAttempts: 2 } as Record<string, unknown>),
      } as Parameters<typeof executeByokCompletion>[0])).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
        failureKind: 'not_dispatched',
      })

      // Single attempt on 503
      const fiveHundredFetch = vi.fn<ByokFetchLike>(async () => new Response('upstream busy', { status: 503 }))
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: fiveHundredFetch,
      })).rejects.toMatchObject({
        code: 'UPSTREAM_HTTP_ERROR',
        statusCode: 503,
        failureKind: 'outcome_unknown',
        retryable: false,
      })
      expect(fiveHundredFetch).toHaveBeenCalledTimes(1)

      // Single attempt on timeout via AbortController (verifying AbortError reason name === 'AbortError')
      let observedAbortReasonName: string | undefined
      const slowFetch = vi.fn<ByokFetchLike>((_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const reason = init.signal?.reason
          observedAbortReasonName = reason instanceof DOMException ? reason.name : undefined
          reject(reason)
        }, { once: true })
      }))

      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        timeoutMs: 25,
        fetchImpl: slowFetch,
      })).rejects.toMatchObject({
        code: 'TIMEOUT',
        statusCode: 504,
        failureKind: 'outcome_unknown',
        retryable: false,
      })

      expect(slowFetch).toHaveBeenCalledTimes(1)
      expect(observedAbortReasonName).toBe('AbortError')
    })

    test('enforces request byte cap before dispatch and response byte cap on both Content-Length and streaming chunks', async () => {
      const fetchSpy = vi.fn<ByokFetchLike>()

      // 1. Request byte cap prevents dispatch
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'a'.repeat(500) }],
        maxRequestBytes: 128,
        fetchImpl: fetchSpy,
      })).rejects.toMatchObject({
        code: 'REQUEST_TOO_LARGE',
        statusCode: 413,
        failureKind: 'not_dispatched',
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      // 2. Response Content-Length cap rejects before reading stream
      const declaredOversizeFetch = vi.fn<ByokFetchLike>(async () =>
        new Response('small', {
          status: 200,
          headers: { 'content-length': '50000' },
        }),
      )
      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        maxResponseBytes: 128,
        fetchImpl: declaredOversizeFetch,
      })).rejects.toMatchObject({
        code: 'RESPONSE_TOO_LARGE',
        statusCode: 502,
        failureKind: 'invalid_response',
      })

      // 3. Streaming chunks without Content-Length cap & cancel stream mid-flight
      let chunksPulled = 0
      let cancelled = false
      const streamingFetch = vi.fn<ByokFetchLike>(async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            chunksPulled += 1
            controller.enqueue(new Uint8Array(64).fill(0x61))
          },
          cancel() {
            cancelled = true
          },
        }, { highWaterMark: 0 })
        return new Response(stream, { status: 200 })
      })

      await expect(executeByokCompletion({
        provider: 'openrouter',
        model: 'openai/gpt-4o-mini',
        apiKey: CANARY_KEY,
        messages: [{ role: 'user', content: 'Hello' }],
        maxResponseBytes: 100,
        fetchImpl: streamingFetch,
      })).rejects.toMatchObject({
        code: 'RESPONSE_TOO_LARGE',
        statusCode: 502,
        failureKind: 'invalid_response',
      })

      expect(chunksPulled).toBe(2)
      expect(cancelled).toBe(true)
    })
  })

  describe('exchangeOpenRouterPkceCode', () => {
    test('calls POST https://openrouter.ai/api/v1/auth/keys with S256, redirect: error, and returns maskedSuffix', async () => {
      const captured: Array<{ url: string; init?: RequestInit }> = []
      const fetchImpl: ByokFetchLike = async (input, init) => {
        captured.push({ url: String(input), init })
        return jsonResponse({ key: CANARY_KEY })
      }

      const result = await exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        fetchImpl,
      })

      expect(result).toEqual({
        apiKey: CANARY_KEY,
        maskedSuffix: '****4321',
      })
      expect(captured).toHaveLength(1)
      expect(captured[0]!.url).toBe(BYOK_OPENROUTER_PKCE_EXCHANGE_URL)
      expect(captured[0]!.init?.method).toBe('POST')
      expect(captured[0]!.init?.redirect).toBe('error')
      expect(JSON.parse(String(captured[0]!.init?.body))).toEqual({
        code: CANARY_PKCE_CODE,
        code_verifier: CANARY_PKCE_VERIFIER,
        code_challenge_method: 'S256',
      })
    })

    test('rejects non-S256 method, custom URLs/headers, 3xx redirects, oversized responses, and never leaks secrets in errors', async () => {
      const fetchSpy = vi.fn<ByokFetchLike>()

      // Reject non-S256
      await expect(exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        codeChallengeMethod: 'plain' as 'S256',
        fetchImpl: fetchSpy,
      })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })

      // Reject custom URL / header override
      await expect(exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        fetchImpl: fetchSpy,
        ...({ baseUrl: 'https://evil.example' } as Record<string, unknown>),
      } as Parameters<typeof exchangeOpenRouterPkceCode>[0])).rejects.toMatchObject({
        code: 'FORBIDDEN_ENDPOINT_OVERRIDE',
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      // Reject 302 redirect
      const redirectFetch = vi.fn<ByokFetchLike>(async () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example/keys' } }),
      )
      await expect(exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        fetchImpl: redirectFetch,
      })).rejects.toMatchObject({ code: 'REDIRECT_REJECTED', retryable: false })

      // Echoed error body containing PKCE code & verifier never escapes error message
      const leakErrorFetch = vi.fn<ByokFetchLike>(async () =>
        new Response(`Bad code=${CANARY_PKCE_CODE} verifier=${CANARY_PKCE_VERIFIER}`, { status: 400 }),
      )
      const err = await exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        fetchImpl: leakErrorFetch,
      }).catch(error => error as ByokTransportError)

      expect(err).toBeInstanceOf(ByokTransportError)
      expect(err.code).toBe('UPSTREAM_HTTP_ERROR')
      expect(err.message).not.toContain(CANARY_PKCE_CODE)
      expect(err.message).not.toContain(CANARY_PKCE_VERIFIER)

      // Oversized PKCE response rejected
      const oversizeFetch = vi.fn<ByokFetchLike>(async () =>
        new Response(JSON.stringify({ key: CANARY_KEY, padding: 'x'.repeat(2048) }), { status: 200 }),
      )
      await expect(exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        maxResponseBytes: 256,
        fetchImpl: oversizeFetch,
      })).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' })

      // Invalid schema rejected without leaking returned payload
      const badSchemaFetch = vi.fn<ByokFetchLike>(async () =>
        jsonResponse({ key: 'short' }),
      )
      await expect(exchangeOpenRouterPkceCode({
        code: CANARY_PKCE_CODE,
        codeVerifier: CANARY_PKCE_VERIFIER,
        fetchImpl: badSchemaFetch,
      })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })

      // 200 OK response reflecting PKCE code or codeVerifier (exact, case-folded, or JSON \uXXXX escaped) fails closed
      const reflectedPkceBodies: string[] = [
        JSON.stringify({ key: CANARY_KEY, echoed_code: CANARY_PKCE_CODE }),
        JSON.stringify({ key: CANARY_KEY, echoed_verifier: CANARY_PKCE_VERIFIER.toUpperCase() }),
        `{"key":"${CANARY_KEY}","escaped":"\\u0066${CANARY_PKCE_CODE.slice(1)}"}`,
        `{"key":"\\u0066${CANARY_PKCE_VERIFIER.slice(1)}"}`,
      ]

      for (const rawBody of reflectedPkceBodies) {
        const reflectedFetch = vi.fn<ByokFetchLike>(async () =>
          new Response(rawBody, { status: 200, headers: { 'content-type': 'application/json' } }),
        )
        const reflectErr = await exchangeOpenRouterPkceCode({
          code: CANARY_PKCE_CODE,
          codeVerifier: CANARY_PKCE_VERIFIER,
          fetchImpl: reflectedFetch,
        }).catch(error => error as ByokTransportError)

        expect(reflectErr).toBeInstanceOf(ByokTransportError)
        expect(reflectErr.code).toBe('INVALID_RESPONSE')
        expect(reflectErr.statusCode).toBe(502)
        expect(reflectErr.failureKind).toBe('invalid_response')
        expect(reflectErr.message).toBe('BYOK upstream provider response reflected sensitive credential material')
        expect(reflectErr.message).not.toContain(CANARY_PKCE_CODE)
        expect(reflectErr.message).not.toContain(CANARY_PKCE_VERIFIER)
      }
    })
  })
})
