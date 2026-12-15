import type { ActionCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import { isLearnM3ByokVaultEnabled } from '../../shared/learn-m3-capabilities'
import {
  M3_BYOK_BRIDGE_MAX_NESTING_DEPTH,
  M3_BYOK_BRIDGE_MAX_REQUEST_BYTES,
  M3_BYOK_BRIDGE_PATH,
  m3ByokBridgePayloadSchema,
} from '../../shared/learn-m3-byok-vault'
import {
  hasValidInternalBridgeHeaders,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_LIMITS,
  parseBoundedJsonBody,
  verifyInternalBridgeRequest,
} from '../../shared/learn-m3-oauth-mcp'

type M3HarnessAuthorityErrorLike = Error & {
  readonly code:
    | 'anonymous_caller'
    | 'owner_not_found'
    | 'resource_access_denied'
    | 'account_tombstoned'
    | 'duplicate_authority_record'
    | 'bounded_query_overflow'
    | 'invalid_input'
    | 'generation_conflict'
}

function isM3HarnessAuthorityError(error: unknown): error is M3HarnessAuthorityErrorLike {
  if (!(error instanceof Error) || error.name !== 'M3HarnessAuthorityError') {
    return false
  }
  const code = (error as { code?: unknown }).code
  return typeof code === 'string'
}

function noStoreJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
    },
  })
}

function resolveByokBridgeSecret(): string | null {
  const dedicated = process.env.BUDDS_M3_BYOK_BRIDGE_SECRET?.trim()
  if (dedicated && dedicated.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return dedicated
  }
  const shared = process.env.BUDDS_M3_INTERNAL_BRIDGE_SECRET?.trim()
  if (shared && shared.length >= M3_OAUTH_LIMITS.minSigningSecretChars) {
    return shared
  }
  return null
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

function mapByokAuthorityErrorToResponse(error: unknown): Response {
  if (isM3HarnessAuthorityError(error)) {
    switch (error.code) {
      case 'anonymous_caller':
        return noStoreJsonResponse(401, {
          error: error.code,
          error_description: 'Authentication is required',
        })
      case 'owner_not_found':
      case 'resource_access_denied':
      case 'account_tombstoned':
        return noStoreJsonResponse(403, {
          error: error.code,
          error_description: error.message,
        })
      case 'duplicate_authority_record':
      case 'generation_conflict':
      case 'bounded_query_overflow':
        return noStoreJsonResponse(409, {
          error: error.code,
          error_description: error.message,
        })
      case 'invalid_input':
        return noStoreJsonResponse(400, {
          error: error.code,
          error_description: error.message,
        })
    }
  }

  const rawMessage = error instanceof Error ? error.message : ''
  if (/Learn V2 access denied|Account deletion|Harness resource access denied/i.test(rawMessage)) {
    return noStoreJsonResponse(403, {
      error: 'access_denied',
      error_description: 'BYOK vault access denied',
    })
  }
  if (/bounded_query_overflow|Duplicate|already exists|generation mismatch/i.test(rawMessage)) {
    return noStoreJsonResponse(409, {
      error: 'conflict',
      error_description: 'BYOK vault state conflict',
    })
  }
  if (/Invalid |Unsupported |ArgumentValidationError|Validator/i.test(rawMessage)) {
    return noStoreJsonResponse(400, {
      error: 'invalid_request',
      error_description: 'Invalid BYOK vault request',
    })
  }

  return noStoreJsonResponse(500, {
    error: 'server_error',
    error_description: 'BYOK internal bridge request failed',
  })
}

export async function handleM3ByokBridgeHttpRequest(
  ctx: ActionCtx,
  request: Request,
): Promise<Response> {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes while off).
  if (!isLearnM3ByokVaultEnabled()) {
    return noStoreJsonResponse(404, {
      error: 'not_found',
      error_description: 'Not found',
    })
  }

  // 2. Bridge secret MUST be configured (fail closed 503 if unset).
  const bridgeSecret = resolveByokBridgeSecret()
  if (!bridgeSecret) {
    return noStoreJsonResponse(503, {
      error: 'bridge_unavailable',
      error_description: 'Internal BYOK bridge secret is not configured',
    })
  }

  // 3. Pre-body HMAC header & replay-window check BEFORE reading body bytes.
  const timestamp = request.headers.get(M3_OAUTH_BRIDGE_TIMESTAMP_HEADER)
  const signature = request.headers.get(M3_OAUTH_BRIDGE_SIGNATURE_HEADER)
  const now = Date.now()
  if (!hasValidInternalBridgeHeaders(bridgeSecret, { timestamp, signature, now })) {
    return noStoreJsonResponse(401, {
      error: 'unauthorized_bridge',
      error_description: 'Internal bridge authentication failed',
    })
  }

  // 4. Reject declared Content-Length exceeding byte cap BEFORE reading bytes.
  const contentLengthRaw = request.headers.get('content-length')
  if (contentLengthRaw !== null) {
    const trimmedLength = contentLengthRaw.trim()
    if (trimmedLength.length > 0) {
      const parsedLength = Number(trimmedLength)
      if (Number.isFinite(parsedLength) && parsedLength > M3_BYOK_BRIDGE_MAX_REQUEST_BYTES) {
        return noStoreJsonResponse(413, {
          error: 'payload_too_large',
          error_description: `Request exceeds maximum size of ${M3_BYOK_BRIDGE_MAX_REQUEST_BYTES} bytes`,
        })
      }
    }
  }

  // 5. Incremental bounded body read.
  const streamed = await readBoundedWebRequestBytes(request, M3_BYOK_BRIDGE_MAX_REQUEST_BYTES)
  if (!streamed.ok) {
    return noStoreJsonResponse(413, {
      error: 'payload_too_large',
      error_description: `Request exceeds maximum size of ${M3_BYOK_BRIDGE_MAX_REQUEST_BYTES} bytes`,
    })
  }
  const rawBody = new TextDecoder().decode(streamed.bytes)

  // 6. Verify HMAC-SHA256 signature over canonical method/path/timestamp/body.
  const verified = await verifyInternalBridgeRequest(bridgeSecret, {
    method: request.method,
    path: M3_BYOK_BRIDGE_PATH,
    timestamp,
    signature,
    rawBody,
    now,
  })
  if (!verified) {
    return noStoreJsonResponse(401, {
      error: 'unauthorized_bridge',
      error_description: 'Internal bridge authentication failed',
    })
  }

  // 7. Bounded JSON parse & nesting-depth check.
  const parsedJson = parseBoundedJsonBody(
    rawBody,
    M3_BYOK_BRIDGE_MAX_REQUEST_BYTES,
    M3_BYOK_BRIDGE_MAX_NESTING_DEPTH,
  )
  if (!parsedJson.ok) {
    return noStoreJsonResponse(parsedJson.code === 'payload_too_large' ? 413 : 400, {
      error: parsedJson.code,
      error_description: parsedJson.message,
    })
  }

  // 8. Strict discriminated-union validation of allowlisted internal BYOK operations ONLY.
  const parsedEnvelope = m3ByokBridgePayloadSchema.safeParse(parsedJson.data)
  if (!parsedEnvelope.success) {
    return noStoreJsonResponse(400, {
      error: 'invalid_request',
      error_description: 'Malformed internal BYOK bridge envelope',
    })
  }

  const envelope = parsedEnvelope.data
  const userId = envelope.userId as Id<'users'>

  try {
    switch (envelope.operation) {
      case 'store_credential': {
        const result = await ctx.runMutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
          userId,
          keyId: envelope.keyId,
          provider: envelope.provider,
          connectionSource: envelope.connectionSource,
          envelopeVersion: envelope.envelopeVersion,
          keyVersion: envelope.keyVersion,
          ciphertext: envelope.ciphertext,
          nonce: envelope.nonce,
          aadDigest: envelope.aadDigest,
          maskedSuffix: envelope.maskedSuffix,
          ...(envelope.activateLane !== undefined ? { activateLane: envelope.activateLane } : {}),
          ...(envelope.strictZeroDataRetention !== undefined ? { strictZeroDataRetention: envelope.strictZeroDataRetention } : {}),
          ...(envelope.fallbackToOpenWeight !== undefined ? { fallbackToOpenWeight: envelope.fallbackToOpenWeight } : {}),
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
      case 'read_active_envelope': {
        const result = await ctx.runQuery(internal.learnM3Byok.internalReadActiveByokEnvelope, {
          userId,
          ...(envelope.provider !== undefined ? { provider: envelope.provider } : {}),
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
      case 'create_pkce_tx': {
        const result = await ctx.runMutation(internal.learnM3Byok.internalCreateOpenRouterPkceTransaction, {
          userId,
          stateDigest: envelope.stateDigest,
          redirectUri: envelope.redirectUri,
          codeChallenge: envelope.codeChallenge,
          encryptedVerifier: envelope.encryptedVerifier,
          verifierNonce: envelope.verifierNonce,
          verifierKeyVersion: envelope.verifierKeyVersion,
          sessionBindingDigest: envelope.sessionBindingDigest,
          ...(envelope.ttlMs !== undefined ? { ttlMs: envelope.ttlMs } : {}),
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
      case 'consume_pkce_tx': {
        const result = await ctx.runMutation(internal.learnM3Byok.internalConsumeOpenRouterPkceTransaction, {
          userId,
          stateDigest: envelope.stateDigest,
          sessionBindingDigest: envelope.sessionBindingDigest,
          redirectUri: envelope.redirectUri,
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
      case 'revoke_credential': {
        const result = await ctx.runMutation(internal.learnM3Byok.internalRevokeByokCredential, {
          userId,
          ...(envelope.keyId !== undefined ? { keyId: envelope.keyId } : {}),
          ...(envelope.provider !== undefined ? { provider: envelope.provider } : {}),
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
    }
  }
  catch (error) {
    return mapByokAuthorityErrorToResponse(error)
  }
}
