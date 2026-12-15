import {
  M3_BILLING_POLICY_VERSION,
  m3BillingCheckoutRequestSchema,
} from '../../../../../shared/learn-m3-billing'
import {
  isLearnM3BillingEnabled,
  isLearnM3StripeCheckoutEnabled,
} from '../../../../../shared/learn-m3-billing-capabilities'
import {
  M3_BILLING_DEFAULT_CANCEL_PATH,
  M3_BILLING_DEFAULT_SUCCESS_PATH,
} from '../../../../../shared/learn-m3-billing-vault'
import {
  applyBillingNoStoreHeaders,
  createConfiguredStripeBillingAdapter,
  enforceBillingFirstPartyPostGuards,
  invokeConvexBillingBridge,
  mapStripeErrorCodeToHttpStatus,
  readBoundedBillingJsonBody,
  resolveAuthenticatedBillingOwner,
  type BillingCustomerForCheckoutBridgeResponse,
} from '../../../../utils/learn-m3-billing-bridge-client'
import {
  sanitizeStripeDiagnosticText,
  validateBillingRedirectUrl,
} from '../../../../utils/learn-m3-billing-stripe'
import { definePilotRoute } from '../../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  applyBillingNoStoreHeaders(event)

  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off).
  if (!isLearnM3BillingEnabled() || !isLearnM3StripeCheckoutEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  enforceBillingFirstPartyPostGuards(event)

  // 2. Bounded JSON read + strict pre-DB schema validation (rejects caller-supplied userId/customerId).
  const rawBody = await readBoundedBillingJsonBody(event)
  const parsed = m3BillingCheckoutRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Invalid checkout request payload',
    })
  }
  const { planTier, billingInterval, successUrl: requestedSuccessUrl, cancelUrl: requestedCancelUrl } = parsed.data

  // 3. Derive ownerUserId EXCLUSIVELY from verified Convex JWT (never request body).
  const { ownerUserId } = await resolveAuthenticatedBillingOwner(event)

  // 4. Fail closed 503 if Stripe secrets/price IDs are unset or invalid, then validate redirects.
  const { adapter, config } = createConfiguredStripeBillingAdapter(event)
  const primaryOrigin = config.allowedRedirectOrigins[0]!
  const candidateSuccessUrl = requestedSuccessUrl ?? `${primaryOrigin}${M3_BILLING_DEFAULT_SUCCESS_PATH}`
  const candidateCancelUrl = requestedCancelUrl ?? `${primaryOrigin}${M3_BILLING_DEFAULT_CANCEL_PATH}`

  const validatedSuccess = validateBillingRedirectUrl(candidateSuccessUrl, config.allowedRedirectOrigins)
  if (!validatedSuccess.ok) {
    throw createError({
      statusCode: 400,
      message: validatedSuccess.reason,
    })
  }

  const validatedCancel = validateBillingRedirectUrl(candidateCancelUrl, config.allowedRedirectOrigins)
  if (!validatedCancel.ok) {
    throw createError({
      statusCode: 400,
      message: validatedCancel.reason,
    })
  }

  // 5. Look up owner's existing Stripe customer ID via HMAC-signed Convex billing bridge.
  const bridgeResult = await invokeConvexBillingBridge<BillingCustomerForCheckoutBridgeResponse>(event, {
    operation: 'get_customer_for_checkout',
    userId: String(ownerUserId),
    provider: 'stripe',
  })
  if (!bridgeResult.ok) {
    throw createError({
      statusCode: bridgeResult.status,
      message: sanitizeStripeDiagnosticText(bridgeResult.errorDescription, [config.secretKey, config.webhookSecret]),
    })
  }

  // Fail closed against duplicate subscription checkout when the learner already holds an active paid subscription.
  // Upgrades (e.g., Harness Pro -> Studio), downgrades, and cancellations must flow through the billing portal.
  const hasActivePaidSubscription = bridgeResult.data.isPaidActive
    || bridgeResult.data.subscriptionStatus === 'active'
    || bridgeResult.data.subscriptionStatus === 'trialing'
    || (
      bridgeResult.data.subscriptionStatus === 'canceled_at_period_end'
      && bridgeResult.data.effectiveTier !== 'free'
    )
  if (hasActivePaidSubscription) {
    throw createError({
      statusCode: 409,
      statusMessage: 'An active paid subscription already exists. Use the billing portal to upgrade, downgrade, or manage your plan.',
      message: 'An active paid subscription already exists. Use the billing portal to upgrade, downgrade, or manage your plan.',
    })
  }

  // 6. Create Stripe Checkout Session bound to verified ownerUserId + existing customer (if any).
  const checkoutResult = await adapter.createCheckoutSession({
    ownerUserRef: String(ownerUserId),
    planTier,
    billingInterval,
    successUrl: validatedSuccess.url,
    cancelUrl: validatedCancel.url,
    existingCustomerRef: bridgeResult.data.providerCustomerId,
  })

  if (!checkoutResult.ok) {
    throw createError({
      statusCode: mapStripeErrorCodeToHttpStatus(checkoutResult.code),
      message: sanitizeStripeDiagnosticText(checkoutResult.message, [config.secretKey, config.webhookSecret]),
    })
  }

  setResponseStatus(event, 200)
  return {
    enabled: true as const,
    policyVersion: M3_BILLING_POLICY_VERSION,
    provider: checkoutResult.provider,
    sessionId: checkoutResult.sessionId,
    url: checkoutResult.checkoutUrl,
    checkoutUrl: checkoutResult.checkoutUrl,
    planTier: checkoutResult.planTier,
    billingInterval: checkoutResult.billingInterval,
    expiresAt: checkoutResult.expiresAt,
  }
})
