import { isLearnM3ByokVaultEnabled, LEARN_M3_HARNESS_POLICY_VERSION } from '../../../../../shared/learn-m3-capabilities'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  encryptByokSecret,
  formatByokKeyVersion,
  formatMaskedCredentialSuffix,
  parseByokKeyVersion,
  projectSafeByokCredentialSummary,
} from '../../../../../shared/learn-m3-byok-crypto'
import {
  generateByokKeyId,
  m3ByokSaveCredentialRequestSchema,
} from '../../../../../shared/learn-m3-byok-vault'
import {
  applyByokNoStoreHeaders,
  enforceByokFirstPartyPostGuards,
  invokeConvexByokBridge,
  readBoundedByokJsonBody,
  resolveAuthenticatedByokOwner,
  resolveByokMasterKeyringFromEnv,
  type ByokStoreCredentialBridgeResponse,
} from '../../../../utils/learn-m3-byok-bridge-client'
import { sanitizeByokDiagnosticText } from '../../../../utils/learn-m3-byok-transport'
import { definePilotRoute } from '../../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off).
  if (!isLearnM3ByokVaultEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyByokNoStoreHeaders(event)
  enforceByokFirstPartyPostGuards(event)

  // 2. Bounded JSON read + strict pre-DB schema validation.
  const rawBody = await readBoundedByokJsonBody(event)
  const parsed = m3ByokSaveCredentialRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Invalid BYOK credential payload',
    })
  }
  const { provider, apiKey, activateLane, strictZeroDataRetention, fallbackToOpenWeight } = parsed.data

  // 3. Derive ownerUserId EXCLUSIVELY from verified Convex JWT (never request body).
  const { ownerUserId } = await resolveAuthenticatedByokOwner(event)

  // 4. Encrypt write-only secret in memory with AES-256-GCM + canonical 6-attribute AAD.
  const keyring = resolveByokMasterKeyringFromEnv()
  const keyId = generateByokKeyId('direct_api_key')
  const maskedSuffix = formatMaskedCredentialSuffix(apiKey)

  let envelope
  try {
    envelope = await encryptByokSecret(
      apiKey,
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(ownerUserId),
        provider,
        keyId,
      },
      keyring,
    )
  }
  catch (error) {
    throw createError({
      statusCode: 500,
      message: sanitizeByokDiagnosticText(
        error instanceof Error ? error.message : 'Failed to encrypt BYOK credential',
        [apiKey],
      ) || 'Failed to encrypt BYOK credential',
    })
  }

  // 5. Persist ciphertext envelope ONLY via HMAC-signed Convex BYOK bridge.
  const bridgeResult = await invokeConvexByokBridge<ByokStoreCredentialBridgeResponse>(
    event,
    {
      operation: 'store_credential',
      userId: String(ownerUserId),
      keyId,
      provider,
      connectionSource: 'direct_api_key',
      envelopeVersion: envelope.envelopeVersion,
      keyVersion: formatByokKeyVersion(envelope.keyVersion),
      ciphertext: envelope.ciphertext,
      nonce: envelope.nonce,
      aadDigest: envelope.aadDigest,
      maskedSuffix,
      ...(activateLane !== undefined ? { activateLane } : {}),
      ...(strictZeroDataRetention !== undefined ? { strictZeroDataRetention } : {}),
      ...(fallbackToOpenWeight !== undefined ? { fallbackToOpenWeight } : {}),
    },
    { secretsToScrub: [apiKey, envelope.ciphertext, envelope.nonce] },
  )

  if (!bridgeResult.ok) {
    throw createError({
      statusCode: bridgeResult.status,
      message: sanitizeByokDiagnosticText(bridgeResult.errorDescription, [apiKey, envelope.ciphertext]),
    })
  }

  const stored = bridgeResult.data.credential
  const safeSummary = projectSafeByokCredentialSummary({
    keyId: stored.keyId,
    provider: stored.provider,
    keyVersion: parseByokKeyVersion(stored.keyVersion),
    credentialGeneration: stored.generation,
    status: stored.status,
    connectionSource: stored.connectionSource,
    maskedSuffix: stored.maskedSuffix,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    ...(stored.revokedAt !== null ? { revokedAt: stored.revokedAt } : {}),
  })

  setResponseStatus(event, 200)
  return {
    enabled: true as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    credential: safeSummary,
    rotatedCount: bridgeResult.data.rotatedCount,
    preferences: bridgeResult.data.preferences,
  }
})
