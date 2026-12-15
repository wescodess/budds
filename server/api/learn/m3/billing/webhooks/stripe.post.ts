import {
  isLearnM3BillingEnabled,
  isLearnM3StripeWebhooksEnabled,
} from '../../../../../../shared/learn-m3-billing-capabilities'
import {
  applyBillingNoStoreHeaders,
  computeBillingPayloadSha256Hex,
  createConfiguredStripeBillingAdapter,
  invokeConvexBillingBridge,
  mapStripeErrorCodeToHttpStatus,
  readBoundedRawWebhookBytes,
  type BillingApplyWebhookBridgeResponse,
} from '../../../../../utils/learn-m3-billing-bridge-client'
import { sanitizeStripeDiagnosticText } from '../../../../../utils/learn-m3-billing-stripe'
import { definePilotRoute } from '../../../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off).
  if (!isLearnM3BillingEnabled() || !isLearnM3StripeWebhooksEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyBillingNoStoreHeaders(event)

  // 2. Fail closed 503 if Stripe secrets/price IDs are unset BEFORE reading body or calling Convex.
  const { adapter, config } = createConfiguredStripeBillingAdapter(event)

  // 3. Reject missing Stripe-Signature header BEFORE reading body bytes or touching Convex.
  const signatureHeader = getRequestHeader(event, 'stripe-signature')
  if (!signatureHeader || signatureHeader.trim().length === 0) {
    throw createError({
      statusCode: 400,
      message: 'Stripe-Signature header is missing',
    })
  }

  // 4. Read exact bounded raw UTF-8/binary payload bytes BEFORE JSON parsing.
  const rawBytesResult = await readBoundedRawWebhookBytes(event, config.maxWebhookPayloadBytes)
  if (!rawBytesResult.ok) {
    throw createError({
      statusCode: rawBytesResult.status,
      message: rawBytesResult.message,
    })
  }

  // 5. Verify Stripe HMAC-SHA256 signature + replay tolerance + strict price-ID allowlist BEFORE Convex.
  const verified = await adapter.verifyAndNormalizeWebhook({
    rawBody: rawBytesResult.bytes,
    signatureHeader,
  })

  if (!verified.ok) {
    // Signature-verified unsupported Stripe event types acknowledge cleanly with zero Convex writes.
    if (verified.code === 'webhook_event_unsupported') {
      setResponseStatus(event, 200)
      return {
        received: true as const,
        duplicate: false as const,
        outcome: 'ignored_unsupported' as const,
      }
    }
    throw createError({
      statusCode: mapStripeErrorCodeToHttpStatus(verified.code),
      message: sanitizeStripeDiagnosticText(verified.message, [config.secretKey, config.webhookSecret]),
    })
  }

  // 6. Compute SHA-256 digest of verified raw payload and forward normalized event via signed Convex bridge.
  const payloadDigest = await computeBillingPayloadSha256Hex(rawBytesResult.bytes)
  const bridgeResult = await invokeConvexBillingBridge<BillingApplyWebhookBridgeResponse>(event, {
    operation: 'apply_webhook_event',
    payloadDigest,
    event: verified.event,
  }, {
    secretsToScrub: [config.secretKey, config.webhookSecret],
  })

  if (!bridgeResult.ok) {
    throw createError({
      statusCode: bridgeResult.status,
      message: sanitizeStripeDiagnosticText(bridgeResult.errorDescription, [config.secretKey, config.webhookSecret]),
    })
  }

  setResponseStatus(event, 200)
  return {
    received: true as const,
    duplicate: bridgeResult.data.duplicate,
    outcome: bridgeResult.data.outcome,
  }
})
