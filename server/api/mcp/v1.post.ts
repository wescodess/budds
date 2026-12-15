import { isLearnM3RemoteMcpEnabled } from '../../../shared/learn-m3-capabilities'
import {
  buildWwwAuthenticateHeader,
  isCanonicalOAuthResource,
  isValidOpaqueAccessTokenSyntax,
  M3_OAUTH_CANONICAL_RESOURCE,
  M3_OAUTH_DIGEST_PURPOSES,
  m3McpJsonRpcRequestSchema,
} from '../../../shared/learn-m3-oauth-mcp'
import {
  acquireM3ConcurrencySlot,
  applyM3NoStoreHeaders,
  computeM3TokenDigestFromEnv,
  enforceM3KeyRateLimit,
  enforceM3OriginPolicy,
  enforceM3RateLimit,
  extractBearerToken,
  getM3TransportLimits,
  invokeConvexM3Bridge,
  readBoundedJsonRequestBody,
} from '../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off).
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyM3NoStoreHeaders(event)

  // 2. Explicit Origin/CORS policy check BEFORE body read or Convex call.
  const originCheck = enforceM3OriginPolicy(event)
  if (!originCheck.ok) return originCheck.body

  // 3. Per-IP rate limit BEFORE body read or Convex call.
  const ipRateCheck = enforceM3RateLimit(event, 'mcp_rpc')
  if (!ipRateCheck.ok) return ipRateCheck.body

  // 4. Reject oversized Content-Length BEFORE auth/parse work.
  const maxBytes = getM3TransportLimits().maxRequestBytes
  const contentLengthRaw = getRequestHeader(event, 'content-length')
  if (contentLengthRaw !== undefined) {
    const parsedLength = Number(contentLengthRaw)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      setResponseStatus(event, 413)
      return {
        error: 'payload_too_large',
        error_description: `Request exceeds maximum size of ${maxBytes} bytes`,
      }
    }
  }

  // 5. Mandatory `Authorization: Bearer <m3a_...>` on EVERY request (zero cache; short-circuit non-access prefixes).
  const bearerToken = extractBearerToken(getRequestHeader(event, 'authorization'))
  if (!bearerToken || !isValidOpaqueAccessTokenSyntax(bearerToken)) {
    setResponseHeader(
      event,
      'WWW-Authenticate',
      buildWwwAuthenticateHeader({
        error: 'invalid_token',
        errorDescription: 'Valid Bearer access token is required',
      }),
    )
    setResponseStatus(event, 401)
    return {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message: 'Valid Bearer access token is required',
        data: { code: 'invalid_token' },
      },
    }
  }

  // 6. Explicit resource audience validation when declared by caller.
  const declaredResource = getRequestHeader(event, 'x-budds-mcp-resource')?.trim()
  const targetResource = declaredResource && declaredResource.length > 0
    ? declaredResource
    : M3_OAUTH_CANONICAL_RESOURCE
  if (!isCanonicalOAuthResource(targetResource)) {
    setResponseHeader(
      event,
      'WWW-Authenticate',
      buildWwwAuthenticateHeader({
        error: 'invalid_token',
        errorDescription: 'Resource audience mismatch',
      }),
    )
    setResponseStatus(event, 401)
    return {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message: 'Resource audience mismatch',
        data: { code: 'invalid_target' },
      },
    }
  }

  // 7. Bounded request byte-size (<= 256 KiB) and JSON nesting-depth (<= 20) BEFORE Convex.
  const bodyCheck = await readBoundedJsonRequestBody(event)
  if (!bodyCheck.ok) return bodyCheck.body

  const parsedRpc = m3McpJsonRpcRequestSchema.safeParse(bodyCheck.data)
  if (!parsedRpc.success) {
    setResponseStatus(event, 400)
    return {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32600,
        message: parsedRpc.error.issues[0]?.message ?? 'Invalid MCP JSON-RPC 2.0 request',
        data: { code: 'invalid_request' },
      },
    }
  }

  // 8. Compute purpose-separated HMAC digest of the bearer token (NEVER forward raw token).
  const digestResult = await computeM3TokenDigestFromEnv(M3_OAUTH_DIGEST_PURPOSES.accessToken, bearerToken)
  if (!digestResult.ok) {
    setResponseStatus(event, digestResult.status)
    return digestResult.body
  }

  // 9. Per-token-digest rate limit & concurrency cap BEFORE Convex call.
  const tokenRateCheck = enforceM3KeyRateLimit(event, 'mcp_rpc', digestResult.digest)
  if (!tokenRateCheck.ok) return tokenRateCheck.body

  const slot = acquireM3ConcurrencySlot(event, `tok:${digestResult.digest}`)
  if (!slot.ok) return slot.body

  try {
    // 10. Forward bearer token digest & RPC envelope to dedicated signed Convex HTTP bridge.
    //     Convex performs zero-cache live token/grant/owner/entitlement/scope verification
    //     and Learn Standard #12 caller-identity rejection authoritatively.
    const bridgeResult = await invokeConvexM3Bridge(event, {
      operation: 'mcp_rpc',
      tokenDigest: digestResult.digest,
      resource: targetResource,
      rpc: parsedRpc.data,
    })
    if (bridgeResult.status === 202 && bridgeResult.body === null) {
      return send(event, '')
    }
    return bridgeResult.body
  }
  finally {
    slot.release()
  }
})
