import { isLearnM3ByokVaultEnabled, LEARN_M3_HARNESS_POLICY_VERSION } from '../../../../../../shared/learn-m3-capabilities'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  BYOK_ENVELOPE_VERSION,
  BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
  computeByokAadDigest,
  computeSha256Hex,
  decryptByokSecret,
  encryptByokSecret,
  formatByokKeyVersion,
  parseByokKeyVersion,
  projectSafeByokCredentialSummary,
} from '../../../../../../shared/learn-m3-byok-crypto'
import {
  generateByokKeyId,
  M3_BYOK_OPENROUTER_COOKIE_PATH,
  M3_BYOK_OPENROUTER_SESSION_COOKIE,
  m3ByokOpenRouterCallbackRequestSchema,
} from '../../../../../../shared/learn-m3-byok-vault'
import {
  applyByokNoStoreHeaders,
  computeOpenRouterPkceSessionBindingDigest,
  enforceByokFirstPartyPostGuards,
  invokeConvexByokBridge,
  isByokSecureCookieContext,
  readBoundedByokJsonBody,
  resolveAuthenticatedByokOwner,
  resolveByokMasterKeyringFromEnv,
  resolveValidatedCallbackUrlForEvent,
  type ByokConsumePkceTxBridgeResponse,
  type ByokStoreCredentialBridgeResponse,
} from '../../../../../utils/learn-m3-byok-bridge-client'
import {
  ByokTransportError,
  exchangeOpenRouterPkceCode,
  sanitizeByokDiagnosticText,
} from '../../../../../utils/learn-m3-byok-transport'
import { definePilotRoute } from '../../../../../utils/pilot-space-route'

const INVALID_PKCE_CALLBACK_MESSAGE = 'OpenRouter authorization state is invalid or expired'
const SESSION_BINDING_COOKIE_RE = /^[A-Za-z0-9_-]{32,128}$/u

export default definePilotRoute(async (event) => {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off).
  if (!isLearnM3ByokVaultEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyByokNoStoreHeaders(event)
  enforceByokFirstPartyPostGuards(event)

  // 2. Bounded JSON read + strict pre-DB schema validation.
  const rawBody = await readBoundedByokJsonBody(event)
  const parsed = m3ByokOpenRouterCallbackRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Invalid OpenRouter PKCE callback payload',
    })
  }
  const { code, state, callbackUrl, activateLane, strictZeroDataRetention, fallbackToOpenWeight } = parsed.data
  const validatedCallbackUrl = resolveValidatedCallbackUrlForEvent(event, callbackUrl)

  // 3. Derive ownerUserId EXCLUSIVELY from verified Convex JWT.
  const { ownerUserId } = await resolveAuthenticatedByokOwner(event)

  // 4. Require & immediately clear the HttpOnly session-binding cookie.
  const sessionBindingNonce = getCookie(event, M3_BYOK_OPENROUTER_SESSION_COOKIE)
  deleteCookie(event, M3_BYOK_OPENROUTER_SESSION_COOKIE, {
    httpOnly: true,
    secure: isByokSecureCookieContext(event),
    sameSite: 'lax',
    path: M3_BYOK_OPENROUTER_COOKIE_PATH,
  })
  if (!sessionBindingNonce || !SESSION_BINDING_COOKIE_RE.test(sessionBindingNonce)) {
    throw createError({
      statusCode: 400,
      message: INVALID_PKCE_CALLBACK_MESSAGE,
    })
  }

  // 5. Load keyring + compute stateDigest and keyed sessionBindingDigest.
  const keyring = resolveByokMasterKeyringFromEnv()
  const stateDigest = await computeSha256Hex(state)
  const sessionBindingDigest = await computeOpenRouterPkceSessionBindingDigest({
    ownerUserId,
    stateDigest,
    sessionBindingNonce,
  })

  // 6. Atomically consume single-use PKCE transaction in Convex via signed bridge.
  const consumeResult = await invokeConvexByokBridge<ByokConsumePkceTxBridgeResponse>(
    event,
    {
      operation: 'consume_pkce_tx',
      userId: String(ownerUserId),
      stateDigest,
      sessionBindingDigest,
      redirectUri: validatedCallbackUrl,
    },
    { secretsToScrub: [code, state, sessionBindingNonce] },
  )

  if (!consumeResult.ok) {
    throw createError({
      statusCode: consumeResult.status,
      message: sanitizeByokDiagnosticText(consumeResult.errorDescription, [code, state, sessionBindingNonce]),
    })
  }

  const consumed = consumeResult.data
  if (
    !consumed.ok
    || !consumed.encryptedVerifier
    || !consumed.verifierNonce
    || !consumed.verifierKeyVersion
  ) {
    throw createError({
      statusCode: consumed.error === 'access_denied' ? 403 : 400,
      message: consumed.error === 'access_denied'
        ? 'BYOK vault access denied'
        : INVALID_PKCE_CALLBACK_MESSAGE,
    })
  }

  // 7. Decrypt PKCE code_verifier in memory with strict 6-attribute AAD verification.
  let codeVerifier: string
  try {
    const verifierKeyVersionNum = parseByokKeyVersion(consumed.verifierKeyVersion)
    const verifierContext = {
      purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
      canonicalOwner: String(ownerUserId),
      provider: 'openrouter' as const,
      keyId: stateDigest,
    }
    const expectedAadDigest = await computeByokAadDigest({
      ...verifierContext,
      envelopeVersion: BYOK_ENVELOPE_VERSION,
      keyVersion: verifierKeyVersionNum,
    })
    codeVerifier = await decryptByokSecret(
      {
        envelopeVersion: BYOK_ENVELOPE_VERSION,
        purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
        keyVersion: verifierKeyVersionNum,
        nonce: consumed.verifierNonce,
        ciphertext: consumed.encryptedVerifier,
        aadDigest: expectedAadDigest,
      },
      verifierContext,
      keyring,
    )
  }
  catch {
    throw createError({
      statusCode: 400,
      message: INVALID_PKCE_CALLBACK_MESSAGE,
    })
  }

  // 8. Exchange authorization code for OpenRouter API key (single attempt, no redirects).
  let exchanged
  try {
    exchanged = await exchangeOpenRouterPkceCode({
      code,
      codeVerifier,
      codeChallengeMethod: 'S256',
    })
  }
  catch (error) {
    if (error instanceof ByokTransportError) {
      const status = error.code === 'TIMEOUT'
        ? 504
        : error.statusCode >= 400 && error.statusCode < 500
          ? 400
          : 502
      throw createError({
        statusCode: status,
        message: sanitizeByokDiagnosticText(error.message, [code, codeVerifier, state, sessionBindingNonce]),
      })
    }
    throw createError({
      statusCode: 502,
      message: 'OpenRouter authorization exchange failed',
    })
  }

  // 9. Encrypt exchanged OpenRouter API key in memory and store via signed Convex bridge
  //    (auto-rotating any prior OpenRouter credential).
  const keyId = generateByokKeyId('openrouter_pkce')
  let credentialEnvelope
  try {
    credentialEnvelope = await encryptByokSecret(
      exchanged.apiKey,
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(ownerUserId),
        provider: 'openrouter',
        keyId,
      },
      keyring,
    )
  }
  catch {
    throw createError({
      statusCode: 500,
      message: 'Failed to encrypt OpenRouter credential',
    })
  }

  const storeResult = await invokeConvexByokBridge<ByokStoreCredentialBridgeResponse>(
    event,
    {
      operation: 'store_credential',
      userId: String(ownerUserId),
      keyId,
      provider: 'openrouter',
      connectionSource: 'openrouter_pkce',
      envelopeVersion: credentialEnvelope.envelopeVersion,
      keyVersion: formatByokKeyVersion(credentialEnvelope.keyVersion),
      ciphertext: credentialEnvelope.ciphertext,
      nonce: credentialEnvelope.nonce,
      aadDigest: credentialEnvelope.aadDigest,
      maskedSuffix: exchanged.maskedSuffix,
      activateLane: activateLane ?? true,
      ...(strictZeroDataRetention !== undefined ? { strictZeroDataRetention } : {}),
      ...(fallbackToOpenWeight !== undefined ? { fallbackToOpenWeight } : {}),
    },
    {
      secretsToScrub: [
        exchanged.apiKey,
        code,
        codeVerifier,
        state,
        sessionBindingNonce,
        credentialEnvelope.ciphertext,
      ],
    },
  )

  if (!storeResult.ok) {
    throw createError({
      statusCode: storeResult.status,
      message: sanitizeByokDiagnosticText(
        storeResult.errorDescription,
        [exchanged.apiKey, code, codeVerifier, state, sessionBindingNonce, credentialEnvelope.ciphertext],
      ),
    })
  }

  const stored = storeResult.data.credential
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
    rotatedCount: storeResult.data.rotatedCount,
    preferences: storeResult.data.preferences,
  }
})
