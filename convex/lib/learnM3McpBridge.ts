import type { ActionCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { isLearnM3RemoteMcpEnabled } from '../../shared/learn-m3-capabilities'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
  detectForbiddenCallerIdentityKeys,
  validateHarnessMcpToolInput,
  type BuddsHarnessMcpToolInputMap,
  type BuddsHarnessMcpToolName,
} from '../../shared/learn-m3-harness-mcp'
import {
  buildMcpInitializeResult,
  buildMcpToolsList,
  buildWwwAuthenticateHeader,
  M3_OAUTH_BRIDGE_PATH,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_LIMITS,
  m3InternalBridgePayloadSchema,
  parseBoundedJsonBody,
  requiredScopeForMcpTool,
  sanitizeOAuthLogOrError,
  verifyInternalBridgeRequest,
} from '../../shared/learn-m3-oauth-mcp'

export interface VerifiedM3McpGrantContext {
  readonly ownerUserId: Id<'users'>
  readonly grantId: string
  readonly clientId: string
  readonly lane: 'remote_mcp' | 'budds_bridge'
  readonly audience: string
  readonly scopes: readonly string[]
  readonly generation: number
}

const TOOL_NAME_SET: ReadonlySet<string> = new Set(BUDDS_HARNESS_MCP_TOOLS)

function isBuddsMcpToolName(value: unknown): value is BuddsHarnessMcpToolName {
  return typeof value === 'string' && TOOL_NAME_SET.has(value)
}

function noStoreJsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  })
}

function mapOAuthErrorToHttpStatus(error: string): number {
  switch (error) {
    case 'm3_remote_mcp_disabled':
      return 404
    case 'registration_quota_exceeded':
      return 429
    case 'access_denied':
      return 403
    case 'server_error':
      return 503
    default:
      return 400
  }
}

/**
 * Narrow transport dispatch seam for the 8 frozen `budds.harness-mcp.v1` domain
 * adapters. PR 2 wires authenticated verification, scope checks, and Learn #12
 * validation end-to-end and fails closed with `not_implemented_in_pr2`; PR 3
 * replaces this dispatch switch with the 8 authoritative Convex domain adapters.
 */
function dispatchM3McpToolAdapter<T extends BuddsHarnessMcpToolName>(
  verified: VerifiedM3McpGrantContext,
  toolName: T,
  _validatedInput: BuddsHarnessMcpToolInputMap[T],
) {
  return {
    ok: false as const,
    code: 'not_implemented_in_pr2' as const,
    message: `Tool "${toolName}" domain adapter is not yet enabled (wired in M3 PR 3)`,
    tool: toolName,
    lane: verified.lane,
    contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  }
}

export async function handleM3McpBridgeHttpRequest(
  ctx: ActionCtx,
  request: Request,
): Promise<Response> {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes while off).
  if (!isLearnM3RemoteMcpEnabled()) {
    return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
  }

  // 2. Bounded body read before signature check & JSON parsing.
  const rawBytes = new Uint8Array(await request.arrayBuffer())
  if (rawBytes.byteLength > M3_OAUTH_LIMITS.maxRequestBytes) {
    return noStoreJsonResponse(413, {
      error: 'payload_too_large',
      error_description: `Request exceeds maximum size of ${M3_OAUTH_LIMITS.maxRequestBytes} bytes`,
    })
  }
  const rawBody = new TextDecoder().decode(rawBytes)

  // 3. Dedicated internal bridge HMAC verification (prevents direct external calls).
  const bridgeSecret = process.env.M3_MCP_INTERNAL_BRIDGE_SECRET
  const timestamp = request.headers.get(M3_OAUTH_BRIDGE_TIMESTAMP_HEADER)
  const signature = request.headers.get(M3_OAUTH_BRIDGE_SIGNATURE_HEADER)
  const verifiedBridge = await verifyInternalBridgeRequest(bridgeSecret, {
    method: request.method,
    path: M3_OAUTH_BRIDGE_PATH,
    timestamp,
    signature,
    rawBody,
    now: Date.now(),
  })
  if (!verifiedBridge) {
    return noStoreJsonResponse(401, {
      error: 'unauthorized_bridge',
      error_description: 'Internal bridge authentication failed',
    })
  }

  // 4. Bounded JSON parse & nesting-depth verification.
  const parsedJson = parseBoundedJsonBody(
    rawBody,
    M3_OAUTH_LIMITS.maxRequestBytes,
    M3_OAUTH_LIMITS.maxJsonNestingDepth,
  )
  if (!parsedJson.ok) {
    return noStoreJsonResponse(parsedJson.code === 'payload_too_large' ? 413 : 400, {
      error: parsedJson.code,
      error_description: parsedJson.message,
    })
  }

  // 5. Strict internal envelope validation (NEVER accepts caller-supplied userId/lane/entitlement).
  const parsedEnvelope = m3InternalBridgePayloadSchema.safeParse(parsedJson.data)
  if (!parsedEnvelope.success) {
    return noStoreJsonResponse(400, {
      error: 'invalid_request',
      error_description: 'Malformed internal bridge envelope',
    })
  }
  const envelope = parsedEnvelope.data

  try {
    if (envelope.operation === 'oauth_register') {
      const registered = await ctx.runMutation(internal.learnM3OAuth.internalRegisterOAuthClient, {
        profile: envelope.profile,
        displayName: envelope.displayName,
        redirectUris: envelope.redirectUris,
        allowedScopes: envelope.allowedScopes,
      })
      if (!registered.ok) {
        return noStoreJsonResponse(mapOAuthErrorToHttpStatus(registered.error), {
          error: registered.error,
          error_description: sanitizeOAuthLogOrError(registered.errorDescription),
        })
      }
      return noStoreJsonResponse(201, {
        client_id: registered.clientId,
        client_name: registered.displayName,
        profile: registered.profile,
        redirect_uris: registered.redirectUris,
        scope: registered.allowedScopes.join(' '),
        token_endpoint_auth_method: registered.tokenEndpointAuthMethod,
        grant_types: registered.grantTypes,
        response_types: registered.responseTypes,
        client_id_issued_at: Math.floor(registered.createdAt / 1000),
      })
    }

    if (envelope.operation === 'oauth_token_exchange') {
      const exchanged = await ctx.runMutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
        codeDigest: envelope.codeDigest,
        codeVerifier: envelope.codeVerifier,
        clientId: envelope.clientId,
        redirectUri: envelope.redirectUri,
        resource: envelope.resource,
        ...(envelope.issuer !== undefined ? { issuer: envelope.issuer } : {}),
        ...(envelope.requestedScopes !== undefined ? { requestedScopes: envelope.requestedScopes } : {}),
        ...(envelope.deviceLabel !== undefined ? { deviceLabel: envelope.deviceLabel } : {}),
      })
      if (!exchanged.ok) {
        return noStoreJsonResponse(mapOAuthErrorToHttpStatus(exchanged.error), {
          error: exchanged.error,
          error_description: sanitizeOAuthLogOrError(exchanged.errorDescription),
        })
      }
      return noStoreJsonResponse(200, {
        access_token: exchanged.accessToken,
        refresh_token: exchanged.refreshToken,
        token_type: exchanged.tokenType,
        expires_in: exchanged.expiresIn,
        scope: exchanged.scope,
        resource: exchanged.resource,
        issuer: exchanged.issuer,
      })
    }

    if (envelope.operation === 'oauth_token_refresh') {
      const rotated = await ctx.runMutation(internal.learnM3OAuth.internalRotateRefreshToken, {
        refreshTokenDigest: envelope.refreshTokenDigest,
        clientId: envelope.clientId,
        resource: envelope.resource,
        ...(envelope.issuer !== undefined ? { issuer: envelope.issuer } : {}),
        ...(envelope.requestedScopes !== undefined ? { requestedScopes: envelope.requestedScopes } : {}),
      })
      if (!rotated.ok) {
        return noStoreJsonResponse(mapOAuthErrorToHttpStatus(rotated.error), {
          error: rotated.error,
          error_description: sanitizeOAuthLogOrError(rotated.errorDescription),
        })
      }
      return noStoreJsonResponse(200, {
        access_token: rotated.accessToken,
        refresh_token: rotated.refreshToken,
        token_type: rotated.tokenType,
        expires_in: rotated.expiresIn,
        scope: rotated.scope,
        resource: rotated.resource,
        issuer: rotated.issuer,
      })
    }

    if (envelope.operation === 'oauth_revoke_token') {
      const revoked = await ctx.runMutation(internal.learnM3OAuth.internalRevokeByTokenDigest, {
        tokenDigests: envelope.tokenDigests,
        clientId: envelope.clientId,
      })
      if (!revoked.ok) {
        return noStoreJsonResponse(mapOAuthErrorToHttpStatus(revoked.error), {
          error: revoked.error,
          error_description: 'Token revocation unavailable',
        })
      }
      return noStoreJsonResponse(200, { revoked: revoked.revoked })
    }

    // Operation: `mcp_rpc` — live, zero-cache bearer token verification on EVERY request.
    const rpc = envelope.rpc
    const rpcId = rpc.id ?? null
    const rawToolName = rpc.method === 'tools/call' ? rpc.params?.name : undefined
    const rawToolArgs = rpc.method === 'tools/call' ? (rpc.params?.arguments ?? {}) : undefined

    const requiredScopes: string[] | undefined = rpc.method === 'tools/list'
      ? ['budds.learn.read']
      : rpc.method === 'tools/call' && isBuddsMcpToolName(rawToolName)
        ? [requiredScopeForMcpTool(rawToolName, rawToolArgs)]
        : undefined

    const verified = await ctx.runQuery(internal.learnM3OAuth.internalVerifyBearerAccessToken, {
      tokenDigest: envelope.tokenDigest,
      resource: envelope.resource,
      ...(requiredScopes !== undefined ? { requiredScopes } : {}),
    })

    if (!verified.ok) {
      const wwwAuth: Record<string, string> = verified.httpStatus === 401
        ? {
            'www-authenticate': buildWwwAuthenticateHeader({
              error: 'invalid_token',
              errorDescription: verified.error,
            }),
          }
        : verified.code === 'insufficient_scope'
          ? {
              'www-authenticate': buildWwwAuthenticateHeader({
                error: 'insufficient_scope',
                errorDescription: verified.error,
                scope: requiredScopes?.join(' '),
              }),
            }
          : {}
      return noStoreJsonResponse(
        verified.httpStatus,
        {
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: verified.httpStatus === 401 ? -32001 : -32003,
            message: sanitizeOAuthLogOrError(verified.error),
            data: { code: verified.code },
          },
        },
        wwwAuth,
      )
    }

    if (rpc.method === 'initialize') {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        result: buildMcpInitializeResult(),
      })
    }

    if (rpc.method === 'ping') {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {},
      })
    }

    if (rpc.method === 'tools/list') {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          tools: buildMcpToolsList(),
        },
      })
    }

    // `tools/call`: strict tool manifest check -> Learn #12 identity rejection -> Zod schema check -> scope check -> PR 3 dispatch hook.
    if (!isBuddsMcpToolName(rawToolName)) {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32602,
          message: 'Unknown MCP tool name',
          data: { code: 'invalid_tool' },
        },
      })
    }

    const identityViolations = detectForbiddenCallerIdentityKeys(rawToolArgs)
    if (identityViolations.length > 0) {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32602,
          message: `Caller-supplied identity field rejected at ${identityViolations[0]!.path} (Learn Standard #12)`,
          data: { code: 'forbidden_identity_field' },
        },
      })
    }

    const validatedInput = validateHarnessMcpToolInput(rawToolName, rawToolArgs)
    if (!validatedInput.ok) {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32602,
          message: sanitizeOAuthLogOrError(validatedInput.error.message),
          data: { code: validatedInput.error.code },
        },
      })
    }

    // Defense-in-depth scope verification against validated input (e.g. budds_reflow_week mode).
    const exactRequiredScope = requiredScopeForMcpTool(rawToolName, validatedInput.data)
    if (!verified.scopes.includes(exactRequiredScope)) {
      return noStoreJsonResponse(
        403,
        {
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: -32003,
            message: 'Insufficient OAuth scope for requested MCP tool',
            data: { code: 'insufficient_scope', requiredScope: exactRequiredScope },
          },
        },
        {
          'www-authenticate': buildWwwAuthenticateHeader({
            error: 'insufficient_scope',
            scope: exactRequiredScope,
          }),
        },
      )
    }

    const dispatchResult = dispatchM3McpToolAdapter(verified, rawToolName, validatedInput.data)
    return noStoreJsonResponse(200, {
      jsonrpc: '2.0',
      id: rpcId,
      error: {
        code: -32601,
        message: sanitizeOAuthLogOrError(dispatchResult.message),
        data: {
          code: dispatchResult.code,
          tool: dispatchResult.tool,
          lane: dispatchResult.lane,
          contractVersion: dispatchResult.contractVersion,
        },
      },
    })
  }
  catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Internal MCP bridge error'
    return noStoreJsonResponse(500, {
      error: 'server_error',
      error_description: sanitizeOAuthLogOrError(rawMessage),
    })
  }
}
