import type { ActionCtx } from '../_generated/server'
import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import {
  isLearnM3BillingEnabled,
  isLearnM3StripeWebhooksEnabled,
} from '../../shared/learn-m3-billing-capabilities'
import {
  M3_BILLING_BRIDGE_MAX_NESTING_DEPTH,
  M3_BILLING_BRIDGE_MAX_REQUEST_BYTES,
  M3_BILLING_BRIDGE_PATH,
  m3BillingBridgePayloadSchema,
} from '../../shared/learn-m3-billing-vault'
import {
  hasValidInternalBridgeHeaders,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_LIMITS,
  parseBoundedJsonBody,
  verifyInternalBridgeRequest,
} from '../../shared/learn-m3-oauth-mcp'

// Structural error guard ONLY — NEVER import `convex/learnM3Billing.ts`,
// `convex/learnM3HarnessFoundation.ts`, or `convex/lib/pilotSpaceFunctions.ts`
// from HTTP router modules (`sentinels.test.ts` off-parity isolation).
type M3BillingAuthorityErrorLike = Error & {
  readonly code:
    | 'anonymous_caller'
    | 'owner_not_found'
    | 'resource_access_denied'
    | 'account_tombstoned'
    | 'duplicate_authority_record'
    | 'cross_user_conflict'
    | 'bounded_query_overflow'
    | 'invalid_input'
}

function isM3BillingAuthorityError(error: unknown): error is M3BillingAuthorityErrorLike {
  if (!(error instanceof Error) || error.name !== 'M3BillingAuthorityError') {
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

function resolveBillingBridgeSecret(): string | null {
  const dedicated = process.env.BUDDS_M3_BILLING_BRIDGE_SECRET?.trim()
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

function mapBillingAuthorityErrorToResponse(error: unknown): Response {
  if (isM3BillingAuthorityError(error)) {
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
      case 'cross_user_conflict':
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
  if (/Learn V2 access denied|Account deletion|Billing resource access denied|Owner user record/i.test(rawMessage)) {
    return noStoreJsonResponse(403, {
      error: 'access_denied',
      error_description: 'Billing vault access denied',
    })
  }
  if (/conflicts|already bound|Duplicate|bounded_query_overflow|different accounts|another billing provider/i.test(rawMessage)) {
    return noStoreJsonResponse(409, {
      error: 'conflict',
      error_description: 'Billing vault state conflict',
    })
  }
  if (/Invalid |ArgumentValidationError|Validator|failed validation/i.test(rawMessage)) {
    return noStoreJsonResponse(400, {
      error: 'invalid_request',
      error_description: 'Invalid billing vault request',
    })
  }

  return noStoreJsonResponse(500, {
    error: 'server_error',
    error_description: 'Billing internal bridge request failed',
  })
}

export async function handleM3BillingBridgeHttpRequest(
  ctx: ActionCtx,
  request: Request,
): Promise<Response> {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes while off).
  if (!isLearnM3BillingEnabled()) {
    return noStoreJsonResponse(404, {
      error: 'not_found',
      error_description: 'Not found',
    })
  }

  // 2. Bridge secret MUST be configured (fail closed 503 if unset).
  const bridgeSecret = resolveBillingBridgeSecret()
  if (!bridgeSecret) {
    return noStoreJsonResponse(503, {
      error: 'bridge_unavailable',
      error_description: 'Internal billing bridge secret is not configured',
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
      if (Number.isFinite(parsedLength) && parsedLength > M3_BILLING_BRIDGE_MAX_REQUEST_BYTES) {
        return noStoreJsonResponse(413, {
          error: 'payload_too_large',
          error_description: `Request exceeds maximum size of ${M3_BILLING_BRIDGE_MAX_REQUEST_BYTES} bytes`,
        })
      }
    }
  }

  // 5. Incremental bounded body read.
  const streamed = await readBoundedWebRequestBytes(request, M3_BILLING_BRIDGE_MAX_REQUEST_BYTES)
  if (!streamed.ok) {
    return noStoreJsonResponse(413, {
      error: 'payload_too_large',
      error_description: `Request exceeds maximum size of ${M3_BILLING_BRIDGE_MAX_REQUEST_BYTES} bytes`,
    })
  }
  const rawBody = new TextDecoder().decode(streamed.bytes)

  // 6. Verify HMAC-SHA256 signature over canonical method/path/timestamp/body.
  const verified = await verifyInternalBridgeRequest(bridgeSecret, {
    method: request.method,
    path: M3_BILLING_BRIDGE_PATH,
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
    M3_BILLING_BRIDGE_MAX_REQUEST_BYTES,
    M3_BILLING_BRIDGE_MAX_NESTING_DEPTH,
  )
  if (!parsedJson.ok) {
    return noStoreJsonResponse(parsedJson.code === 'payload_too_large' ? 413 : 400, {
      error: parsedJson.code,
      error_description: parsedJson.message,
    })
  }

  // 8. Strict discriminated-union validation of allowlisted internal billing operations ONLY.
  const parsedEnvelope = m3BillingBridgePayloadSchema.safeParse(parsedJson.data)
  if (!parsedEnvelope.success) {
    return noStoreJsonResponse(400, {
      error: 'invalid_request',
      error_description: 'Malformed internal billing bridge envelope',
    })
  }

  const envelope = parsedEnvelope.data

  try {
    switch (envelope.operation) {
      case 'get_customer_for_checkout': {
        const result = await ctx.runQuery(internal.learnM3Billing.internalGetBillingCustomerForCheckout, {
          userId: envelope.userId as Id<'users'>,
          provider: envelope.provider,
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
      case 'record_customer': {
        const result = await ctx.runMutation(internal.learnM3Billing.internalRecordBillingCustomer, {
          userId: envelope.userId as Id<'users'>,
          provider: envelope.provider,
          providerCustomerId: envelope.providerCustomerId,
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
      case 'apply_webhook_event': {
        if (envelope.event.provider === 'stripe' && !isLearnM3StripeWebhooksEnabled()) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        const result = await ctx.runMutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
          payloadDigest: envelope.payloadDigest,
          event: envelope.event,
        })
        if (!result || result.enabled !== true) {
          return noStoreJsonResponse(404, { error: 'not_found', error_description: 'Not found' })
        }
        return noStoreJsonResponse(200, result)
      }
    }
  }
  catch (error) {
    return mapBillingAuthorityErrorToResponse(error)
  }
}
