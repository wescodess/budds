import type { ActionCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { isLearnM3RemoteMcpEnabled } from '../../shared/learn-m3-capabilities'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
  detectForbiddenCallerIdentityKeys,
  validateHarnessMcpToolInput,
  validateHarnessMcpToolOutput,
  type BuddsHarnessMcpError,
  type BuddsHarnessMcpToolInputMap,
  type BuddsHarnessMcpToolName,
  type M3HarnessErrorCode,
} from '../../shared/learn-m3-harness-mcp'
import {
  buildMcpInitializeResult,
  buildMcpToolsList,
  buildWwwAuthenticateHeader,
  hasValidInternalBridgeHeaders,
  M3_OAUTH_BRIDGE_PATH,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_LIMITS,
  m3InternalBridgePayloadSchema,
  measureJsonNestingDepth,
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

function mapHarnessErrorCodeToJsonRpcCode(code: M3HarnessErrorCode): number {
  switch (code) {
    case 'invalid_input':
    case 'forbidden_identity_field':
    case 'confirmation_token_required':
      return -32602
    case 'invalid_output':
    case 'learn_standard_20_violation':
    case 't2_mastery_forbidden':
      return -32603
    default:
      return -32010
  }
}

type M3McpToolDispatchResult =
  | { readonly ok: true, readonly data: unknown }
  | { readonly ok: false, readonly error: BuddsHarnessMcpError }

/**
 * Authoritative dispatch from the authenticated MCP HTTP bridge to the 8 frozen
 * `budds.harness-mcp.v1` Convex domain tool adapters (`convex/learnM3McpTools.ts`).
 * Owner identity (`ownerUserId`), `grantId`, and `lane` are derived EXCLUSIVELY
 * from `verified` (never from tool input).
 */
async function dispatchM3McpToolAdapter<T extends BuddsHarnessMcpToolName>(
  ctx: ActionCtx,
  verified: VerifiedM3McpGrantContext,
  toolName: T,
  validatedInput: BuddsHarnessMcpToolInputMap[T],
): Promise<M3McpToolDispatchResult> {
  const baseArgs = {
    ownerUserId: verified.ownerUserId,
    grantId: verified.grantId,
    lane: verified.lane,
  }

  switch (toolName) {
    case 'budds_start_day':
      return await ctx.runQuery(internal.learnM3McpTools.internalStartDay, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_start_day'],
      })
    case 'budds_get_session_context':
      return await ctx.runMutation(internal.learnM3McpTools.internalGetSessionContext, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_get_session_context'],
      })
    case 'budds_record_hint':
      return await ctx.runMutation(internal.learnM3McpTools.internalRecordHint, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_record_hint'],
      })
    case 'budds_submit_attempt':
      return await ctx.runMutation(internal.learnM3McpTools.internalSubmitAttempt, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_submit_attempt'],
      })
    case 'budds_log_misconception':
      return await ctx.runMutation(internal.learnM3McpTools.internalLogMisconception, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_log_misconception'],
      })
    case 'budds_save_session_draft':
      return await ctx.runMutation(internal.learnM3McpTools.internalSaveSessionDraft, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_save_session_draft'],
      })
    case 'budds_manage_subject':
      return await ctx.runMutation(internal.learnM3McpTools.internalManageSubject, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_manage_subject'],
      })
    case 'budds_reflow_week':
      return await ctx.runMutation(internal.learnM3McpTools.internalReflowWeek, {
        ...baseArgs,
        input: validatedInput as BuddsHarnessMcpToolInputMap['budds_reflow_week'],
      })
  }
}

async function readBoundedWebRequestBytes(
  request: Request,
  maxBytes: number,
): Promise<{ readonly ok: true, readonly bytes: Uint8Array } | { readonly ok: false }> {
  if (!request.body) {
    const buffer = await request.arrayBuffer()
    if (buffer.byteLength > maxBytes) {
      return { ok: false }
    }
    return { ok: true, bytes: new Uint8Array(buffer) }
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return { ok: false }
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }

  const combined = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: combined }
}

export async function handleM3McpBridgeHttpRequest(
  ctx: ActionCtx,
  request: Request,
): Promise<Response> {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes while off).
  if (!isLearnM3RemoteMcpEnabled()) {
    return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
  }

  // 2. Pre-body internal bridge header validation BEFORE reading any request body bytes.
  const bridgeSecret = process.env.M3_MCP_INTERNAL_BRIDGE_SECRET
  const timestamp = request.headers.get(M3_OAUTH_BRIDGE_TIMESTAMP_HEADER)
  const signature = request.headers.get(M3_OAUTH_BRIDGE_SIGNATURE_HEADER)
  const now = Date.now()
  if (!hasValidInternalBridgeHeaders(bridgeSecret, { timestamp, signature, now })) {
    return noStoreJsonResponse(401, {
      error: 'unauthorized_bridge',
      error_description: 'Internal bridge authentication failed',
    })
  }

  // 3. Reject declared Content-Length exceeding bridge byte cap BEFORE reading any body bytes.
  const maxBridgeBytes = M3_OAUTH_LIMITS.maxBridgeRequestBytes
  const contentLengthRaw = request.headers.get('content-length')
  if (contentLengthRaw !== null) {
    const trimmedLength = contentLengthRaw.trim()
    if (trimmedLength.length > 0) {
      const parsedLength = Number(trimmedLength)
      if (Number.isFinite(parsedLength) && parsedLength > maxBridgeBytes) {
        return noStoreJsonResponse(413, {
          error: 'payload_too_large',
          error_description: `Request exceeds maximum size of ${maxBridgeBytes} bytes`,
        })
      }
    }
  }

  // 4. Streaming incremental body read capped at maxBridgeRequestBytes (cancels immediately on overflow).
  const streamed = await readBoundedWebRequestBytes(request, maxBridgeBytes)
  if (!streamed.ok) {
    return noStoreJsonResponse(413, {
      error: 'payload_too_large',
      error_description: `Request exceeds maximum size of ${maxBridgeBytes} bytes`,
    })
  }
  const rawBody = new TextDecoder().decode(streamed.bytes)

  // 5. Dedicated internal bridge HMAC verification over canonical method/path/timestamp/body.
  const verifiedBridge = await verifyInternalBridgeRequest(bridgeSecret, {
    method: request.method,
    path: M3_OAUTH_BRIDGE_PATH,
    timestamp,
    signature,
    rawBody,
    now,
  })
  if (!verifiedBridge) {
    return noStoreJsonResponse(401, {
      error: 'unauthorized_bridge',
      error_description: 'Internal bridge authentication failed',
    })
  }

  // 6. Bounded JSON parse & nesting-depth verification (includes modest bridge envelope headroom).
  const parsedJson = parseBoundedJsonBody(
    rawBody,
    maxBridgeBytes,
    M3_OAUTH_LIMITS.maxBridgeJsonNestingDepth,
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

    // Operation: `mcp_rpc` — enforce inner RPC nesting depth and live, zero-cache bearer verification on EVERY request.
    const rpc = envelope.rpc
    const innerDepthCheck = measureJsonNestingDepth(rpc, M3_OAUTH_LIMITS.maxJsonNestingDepth)
    if (!innerDepthCheck.ok) {
      return noStoreJsonResponse(400, {
        error: 'max_nesting_depth_exceeded',
        error_description: `JSON nesting depth exceeds maximum allowed depth of ${M3_OAUTH_LIMITS.maxJsonNestingDepth}`,
      })
    }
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

    // Learn Standard #12: scan the full `rpc.params` wrapper (including nested `arguments`) for forbidden caller-identity keys.
    if (rpc.params !== undefined) {
      const paramsIdentityViolations = detectForbiddenCallerIdentityKeys(rpc.params)
      if (paramsIdentityViolations.length > 0) {
        return noStoreJsonResponse(200, {
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: -32602,
            message: `Caller-supplied identity field rejected at ${paramsIdentityViolations[0]!.path} (Learn Standard #12)`,
            data: { code: 'forbidden_identity_field' },
          },
        })
      }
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

    // `tools/call`: strict tool manifest check -> Zod schema check -> scope check -> PR 3 dispatch hook.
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

    const dispatchResult = await dispatchM3McpToolAdapter(ctx, verified, rawToolName, validatedInput.data)
    if (!dispatchResult.ok) {
      if (dispatchResult.error.code === 'capability_disabled') {
        return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
      }
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: mapHarnessErrorCodeToJsonRpcCode(dispatchResult.error.code),
          message: sanitizeOAuthLogOrError(dispatchResult.error.message),
          data: {
            code: dispatchResult.error.code,
            retryable: dispatchResult.error.retryable,
            tool: rawToolName,
            lane: verified.lane,
            contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          },
        },
      })
    }

    // Fail-closed output gate BEFORE serialization: enforces strict `.strict()` schemas
    // and recursive Learn Standard #20 isolation across primary, nested, escaped, and
    // concatenated fields. Never leaks raw unvalidated adapter output.
    const validatedOutput = validateHarnessMcpToolOutput(rawToolName, dispatchResult.data)
    if (!validatedOutput.ok) {
      return noStoreJsonResponse(200, {
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32603,
          message: 'Internal MCP output contract validation failed',
          data: {
            code: validatedOutput.error.code,
            retryable: false,
            tool: rawToolName,
            lane: verified.lane,
            contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          },
        },
      })
    }

    return noStoreJsonResponse(200, {
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        content: [{ type: 'text', text: JSON.stringify(validatedOutput.data) }],
        structuredContent: validatedOutput.data,
        isError: false,
      },
    })
  }
  catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Internal MCP bridge error'
    const errorName = error instanceof Error ? error.name : ''
    const errorCode = (
      typeof error === 'object'
      && error !== null
      && 'code' in error
      && typeof (error as { code?: unknown }).code === 'string'
    )
      ? (error as { code: string }).code
      : null

    if (errorCode === 'bounded_query_overflow' || rawMessage.includes('bounded_query_overflow')) {
      return noStoreJsonResponse(503, {
        error: 'bounded_query_overflow',
        error_description: 'Bounded query limit exceeded',
      })
    }
    if (
      errorCode === 'account_tombstoned'
      || errorCode === 'owner_not_found'
      || errorCode === 'anonymous_caller'
      || rawMessage.includes('account_tombstoned')
      || rawMessage.includes('owner_not_found')
      || rawMessage.includes('Account deletion is active or completed')
      || rawMessage.includes('Owner user record is required')
      || rawMessage.includes('Owner user record not found')
      || rawMessage.includes('Authentication is required')
    ) {
      return noStoreJsonResponse(401, {
        error: 'invalid_token',
        error_description: 'Account is unavailable',
      })
    }
    if (
      errorCode === 'resource_access_denied'
      || errorName === 'LearnAccessError'
      || rawMessage.includes('LearnAccessError')
      || rawMessage.includes('Learn V2 access denied')
      || rawMessage.includes('Resource not found or access denied')
      || rawMessage.includes('Harness resource access denied')
    ) {
      return noStoreJsonResponse(403, {
        error: 'access_denied',
        error_description: 'Access denied',
      })
    }
    return noStoreJsonResponse(500, {
      error: 'server_error',
      error_description: sanitizeOAuthLogOrError(rawMessage),
    })
  }
}
