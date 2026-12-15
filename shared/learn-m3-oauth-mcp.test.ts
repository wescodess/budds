// @vitest-environment node
import { describe, expect, test } from 'vitest'
import {
  buildCanonicalRelativeOAuthAuthorizePath,
  buildOAuthErrorRedirectUrl,
  computePkceS256Challenge,
  decodeBase64Url,
  encodeBase64Url,
  M3_MCP_SUPPORTED_METHODS,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_CANONICAL_RESOURCE,
  m3McpJsonRpcRequestSchema,
  m3OAuthAuthorizeQuerySchema,
  m3OAuthAuthorizeRequestSchema,
} from './learn-m3-oauth-mcp'

describe('M3 OAuth 2.1 GET query contract & MCP JSON-RPC notification contract', () => {
  test('validates strict OAuth 2.1 GET query params and builds strictly first-party relative login redirect targets', async () => {
    const challenge = await computePkceS256Challenge('shared-unit-pkce-verifier-00000000000000000000')
    const validInput = {
      response_type: 'code' as const,
      client_id: 'm3cl_testclient00000000000000',
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      scope: 'budds.learn.write budds.learn.read',
      code_challenge: challenge,
      code_challenge_method: 'S256' as const,
      state: 'state_token_0001',
    }

    const parsed = m3OAuthAuthorizeQuerySchema.safeParse(validInput)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return

    const canonicalPath = buildCanonicalRelativeOAuthAuthorizePath(parsed.data)
    expect(canonicalPath.startsWith('/api/mcp/oauth/authorize?')).toBe(true)
    const reparsed = new URL(canonicalPath, M3_OAUTH_CANONICAL_ISSUER)
    expect(reparsed.pathname).toBe('/api/mcp/oauth/authorize')
    expect(reparsed.searchParams.get('response_type')).toBe('code')
    expect(reparsed.searchParams.get('client_id')).toBe(validInput.client_id)
    expect(reparsed.searchParams.get('redirect_uri')).toBe(validInput.redirect_uri)
    expect(reparsed.searchParams.get('scope')).toBe('budds.learn.read budds.learn.write')
    expect(reparsed.searchParams.get('code_challenge')).toBe(challenge)
    expect(reparsed.searchParams.get('code_challenge_method')).toBe('S256')
    expect(reparsed.searchParams.get('state')).toBe(validInput.state)
    expect(reparsed.searchParams.get('resource')).toBe(M3_OAUTH_CANONICAL_RESOURCE)

    const denyUrl = new URL(buildOAuthErrorRedirectUrl(validInput.redirect_uri, 'access_denied', validInput.state))
    expect(denyUrl.origin).toBe('https://claude.ai')
    expect(denyUrl.pathname).toBe('/api/mcp/auth_callback')
    expect(denyUrl.searchParams.get('error')).toBe('access_denied')
    expect(denyUrl.searchParams.get('state')).toBe(validInput.state)
    expect(denyUrl.searchParams.get('iss')).toBe(M3_OAUTH_CANONICAL_ISSUER)
  })

  test('rejects invalid OAuth 2.1 GET query params (plain PKCE, unapproved redirect, bad resource, extra keys)', async () => {
    const challenge = await computePkceS256Challenge('shared-unit-pkce-verifier-11111111111111111111')
    const base = {
      response_type: 'code',
      client_id: 'm3cl_testclient00000000000000',
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      scope: 'budds.learn.read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'state_token_0002',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
    }

    expect(m3OAuthAuthorizeQuerySchema.safeParse(base).success).toBe(true)
    expect(m3OAuthAuthorizeQuerySchema.safeParse({ ...base, code_challenge_method: 'plain' }).success).toBe(false)
    expect(m3OAuthAuthorizeQuerySchema.safeParse({ ...base, redirect_uri: 'https://evil.example/cb' }).success).toBe(false)
    expect(m3OAuthAuthorizeQuerySchema.safeParse({ ...base, resource: 'https://evil.example/v1' }).success).toBe(false)
    expect(m3OAuthAuthorizeQuerySchema.safeParse({ ...base, scope: 'budds.admin' }).success).toBe(false)
    expect(m3OAuthAuthorizeQuerySchema.safeParse({ ...base, response_type: 'token' }).success).toBe(false)
    expect(m3OAuthAuthorizeQuerySchema.safeParse({ ...base, unexpected: 'x' }).success).toBe(false)
  })

  test('requires a well-formed server-issued consent_token on POST authorize requests and round-trips base64url', async () => {
    const challenge = await computePkceS256Challenge('shared-unit-pkce-verifier-22222222222222222222')
    const validConsentToken = `m3ct_v1.${encodeBase64Url(new TextEncoder().encode('{"v":1,"ok":true}'))}.hmacv1_${'a'.repeat(64)}`
    const basePost = {
      response_type: 'code' as const,
      client_id: 'm3cl_testclient00000000000000',
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      code_challenge: challenge,
      code_challenge_method: 'S256' as const,
      state: 'state_token_0003',
      scope: 'budds.learn.read',
      consent_approved: true as const,
      consent_token: validConsentToken,
    }

    expect(m3OAuthAuthorizeRequestSchema.safeParse(basePost).success).toBe(true)
    const { consent_token: _missing, ...withoutToken } = basePost
    expect(m3OAuthAuthorizeRequestSchema.safeParse(withoutToken).success).toBe(false)
    expect(m3OAuthAuthorizeRequestSchema.safeParse({ ...basePost, consent_token: '' }).success).toBe(false)
    expect(m3OAuthAuthorizeRequestSchema.safeParse({ ...basePost, consent_token: 'invalid-token' }).success).toBe(false)

    const sampleBytes = new TextEncoder().encode('budds-oauth-consent-utf8-✓')
    const encoded = encodeBase64Url(sampleBytes)
    const decoded = decodeBase64Url(encoded)
    expect(decoded).not.toBeNull()
    expect(new TextDecoder().decode(decoded!)).toBe('budds-oauth-consent-utf8-✓')
    expect(decodeBase64Url('not!valid+base64url')).toBeNull()
  })

  test('permits omitted id ONLY for MCP notifications/initialized while requiring id for all request methods', () => {
    expect(M3_MCP_SUPPORTED_METHODS).toContain('notifications/initialized')

    expect(m3McpJsonRpcRequestSchema.safeParse({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }).success).toBe(true)

    expect(m3McpJsonRpcRequestSchema.safeParse({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      params: {},
    }).success).toBe(true)

    expect(m3McpJsonRpcRequestSchema.safeParse({
      jsonrpc: '2.0',
      id: 1,
      method: 'notifications/initialized',
    }).success).toBe(false)

    for (const method of ['initialize', 'ping', 'tools/list', 'tools/call'] as const) {
      expect(m3McpJsonRpcRequestSchema.safeParse({
        jsonrpc: '2.0',
        method,
      }).success, `${method} without id must fail`).toBe(false)

      expect(m3McpJsonRpcRequestSchema.safeParse({
        jsonrpc: '2.0',
        id: 1,
        method,
      }).success, `${method} with id must pass`).toBe(true)
    }
  })
})
