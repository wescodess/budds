import { isLearnM3ByokVaultEnabled, LEARN_M3_HARNESS_POLICY_VERSION } from '../../../../../../shared/learn-m3-capabilities'
import {
  parseByokKeyVersion,
  projectSafeByokCredentialSummary,
} from '../../../../../../shared/learn-m3-byok-crypto'
import { m3ByokRevokeCredentialRequestSchema } from '../../../../../../shared/learn-m3-byok-vault'
import {
  applyByokNoStoreHeaders,
  enforceByokFirstPartyPostGuards,
  invokeConvexByokBridge,
  readBoundedByokJsonBody,
  resolveAuthenticatedByokOwner,
  type ByokRevokeCredentialBridgeResponse,
} from '../../../../../utils/learn-m3-byok-bridge-client'
import { sanitizeByokDiagnosticText } from '../../../../../utils/learn-m3-byok-transport'
import { definePilotRoute } from '../../../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off).
  if (!isLearnM3ByokVaultEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyByokNoStoreHeaders(event)
  enforceByokFirstPartyPostGuards(event)

  // 2. Bounded JSON read + strict pre-DB schema validation.
  const rawBody = await readBoundedByokJsonBody(event)
  const parsed = m3ByokRevokeCredentialRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Invalid BYOK revocation payload',
    })
  }
  const { keyId, provider } = parsed.data

  // 3. Derive ownerUserId EXCLUSIVELY from verified Convex JWT.
  const { ownerUserId } = await resolveAuthenticatedByokOwner(event)

  // 4. Execute instant fail-closed revocation through HMAC-signed Convex BYOK bridge.
  const bridgeResult = await invokeConvexByokBridge<ByokRevokeCredentialBridgeResponse>(event, {
    operation: 'revoke_credential',
    userId: String(ownerUserId),
    ...(keyId !== undefined ? { keyId } : {}),
    ...(provider !== undefined ? { provider } : {}),
  })

  if (!bridgeResult.ok) {
    throw createError({
      statusCode: bridgeResult.status,
      message: sanitizeByokDiagnosticText(bridgeResult.errorDescription, []),
    })
  }

  const revokedCredentials = bridgeResult.data.revokedCredentials.map(item =>
    projectSafeByokCredentialSummary({
      keyId: item.keyId,
      provider: item.provider,
      keyVersion: parseByokKeyVersion(item.keyVersion),
      credentialGeneration: item.generation,
      status: item.status,
      connectionSource: item.connectionSource,
      maskedSuffix: item.maskedSuffix,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(item.revokedAt !== null ? { revokedAt: item.revokedAt } : {}),
    }),
  )

  setResponseStatus(event, 200)
  return {
    enabled: true as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    revokedCount: bridgeResult.data.revokedCount,
    revokedCredentials,
    preferences: bridgeResult.data.preferences,
    hasActiveByokCredential: bridgeResult.data.hasActiveByokCredential,
    activeProviders: bridgeResult.data.activeProviders,
    laneResetToOpenWeight: bridgeResult.data.laneResetToOpenWeight,
  }
})
