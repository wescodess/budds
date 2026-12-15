import {
  M3_BILLING_POLICY_VERSION,
  m3BillingPortalRequestSchema,
} from '../../../../../shared/learn-m3-billing'
import {
  isLearnM3BillingEnabled,
  isLearnM3StripeCheckoutEnabled,
} from '../../../../../shared/learn-m3-billing-capabilities'
import { M3_BILLING_DEFAULT_PORTAL_RETURN_PATH } from '../../../../../shared/learn-m3-billing-vault'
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
  const rawBody = await readBoundedBillingJsonBody(event, { allowEmptyObject: true })
  const parsed = m3BillingPortalRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Invalid billing portal request payload',
    })
  }

  // 3. Derive ownerUserId EXCLUSIVELY from verified Convex JWT.
  const { ownerUserId } = await resolveAuthenticatedBillingOwner(event)

  // 4. Fail closed 503 if Stripe secrets/price IDs are unset, then validate returnUrl.
  const { adapter, config } = createConfiguredStripeBillingAdapter(event)
  const primaryOrigin = config.allowedRedirectOrigins[0]!
  const candidateReturnUrl = parsed.data.returnUrl ?? `${primaryOrigin}${M3_BILLING_DEFAULT_PORTAL_RETURN_PATH}`

  const validatedReturn = validateBillingRedirectUrl(candidateReturnUrl, config.allowedRedirectOrigins)
  if (!validatedReturn.ok) {
    throw createError({
      statusCode: 400,
      message: validatedReturn.reason,
    })
  }

  // 5. Look up owner's Stripe customer ID via HMAC-signed Convex billing bridge.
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

  if (!bridgeResult.data.providerCustomerId) {
    throw createError({
      statusCode: 409,
      statusMessage: 'No active billing profile found',
      message: 'No active billing profile found',
    })
  }

  // 6. Create Stripe Billing Portal session for owner's authoritative customer ID.
  const portalResult = await adapter.createCustomerPortalSession({
    customerRef: bridgeResult.data.providerCustomerId,
    returnUrl: validatedReturn.url,
  })

  if (!portalResult.ok) {
    throw createError({
      statusCode: mapStripeErrorCodeToHttpStatus(portalResult.code),
      message: sanitizeStripeDiagnosticText(portalResult.message, [config.secretKey, config.webhookSecret]),
    })
  }

  setResponseStatus(event, 200)
  return {
    enabled: true as const,
    policyVersion: M3_BILLING_POLICY_VERSION,
    provider: portalResult.provider,
    sessionId: portalResult.sessionId,
    url: portalResult.portalUrl,
    portalUrl: portalResult.portalUrl,
  }
})
