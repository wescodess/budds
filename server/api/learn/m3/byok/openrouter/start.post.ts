import { isLearnM3ByokVaultEnabled, LEARN_M3_HARNESS_POLICY_VERSION } from '../../../../../../shared/learn-m3-capabilities'
import {
  BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
  encryptByokSecret,
  formatByokKeyVersion,
} from '../../../../../../shared/learn-m3-byok-crypto'
import {
  buildOpenRouterPkceAuthorizationUrl,
  generateByokSessionBindingNonce,
  generateOpenRouterPkcePair,
  M3_BYOK_OPENROUTER_COOKIE_PATH,
  M3_BYOK_OPENROUTER_SESSION_COOKIE,
  M3_BYOK_PKCE_MAX_TTL_MS,
  m3ByokOpenRouterStartRequestSchema,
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
  type ByokCreatePkceTxBridgeResponse,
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

  // 2. Bounded JSON read + strict callbackUrl validation (never open redirect).
  const rawBody = await readBoundedByokJsonBody(event, { allowEmptyObject: true })
  const parsed = m3ByokOpenRouterStartRequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message || 'Invalid OpenRouter PKCE start request',
    })
  }
  const validatedCallbackUrl = resolveValidatedCallbackUrlForEvent(event, parsed.data.callbackUrl)

  // 3. Derive ownerUserId EXCLUSIVELY from verified Convex JWT.
  const { ownerUserId } = await resolveAuthenticatedByokOwner(event)

  // 4. Generate 256-bit PKCE S256 verifier/challenge, random state, and session binding nonce.
  const keyring = resolveByokMasterKeyringFromEnv()
  const pkce = await generateOpenRouterPkcePair()
  const sessionBindingNonce = generateByokSessionBindingNonce()
  const sessionBindingDigest = await computeOpenRouterPkceSessionBindingDigest({
    ownerUserId,
    stateDigest: pkce.stateDigest,
    sessionBindingNonce,
  })

  // 5. Encrypt code_verifier in memory with purpose BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE
  //    bound cryptographically via AAD to (ownerUserId, 'openrouter', keyId = stateDigest).
  let verifierEnvelope
  try {
    verifierEnvelope = await encryptByokSecret(
      pkce.codeVerifier,
      {
        purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
        canonicalOwner: String(ownerUserId),
        provider: 'openrouter',
        keyId: pkce.stateDigest,
      },
      keyring,
    )
  }
  catch (error) {
    throw createError({
      statusCode: 500,
      message: sanitizeByokDiagnosticText(
        error instanceof Error ? error.message : 'Failed to encrypt OpenRouter PKCE verifier',
        [pkce.codeVerifier, pkce.state, sessionBindingNonce],
      ) || 'Failed to encrypt OpenRouter PKCE verifier',
    })
  }

  // 6. Persist bounded short-lived (<= 10m) PKCE transaction in Convex via signed bridge.
  const bridgeResult = await invokeConvexByokBridge<ByokCreatePkceTxBridgeResponse>(
    event,
    {
      operation: 'create_pkce_tx',
      userId: String(ownerUserId),
      stateDigest: pkce.stateDigest,
      redirectUri: validatedCallbackUrl,
      codeChallenge: pkce.codeChallenge,
      encryptedVerifier: verifierEnvelope.ciphertext,
      verifierNonce: verifierEnvelope.nonce,
      verifierKeyVersion: formatByokKeyVersion(verifierEnvelope.keyVersion),
      sessionBindingDigest,
      ttlMs: M3_BYOK_PKCE_MAX_TTL_MS,
    },
    { secretsToScrub: [pkce.codeVerifier, pkce.state, sessionBindingNonce, verifierEnvelope.ciphertext] },
  )

  if (!bridgeResult.ok) {
    throw createError({
      statusCode: bridgeResult.status,
      message: sanitizeByokDiagnosticText(
        bridgeResult.errorDescription,
        [pkce.codeVerifier, pkce.state, sessionBindingNonce, verifierEnvelope.ciphertext],
      ),
    })
  }

  // 7. Bind random sessionBindingNonce into HttpOnly; SameSite=Lax cookie scoped to callback path.
  setCookie(event, M3_BYOK_OPENROUTER_SESSION_COOKIE, sessionBindingNonce, {
    httpOnly: true,
    secure: isByokSecureCookieContext(event),
    sameSite: 'lax',
    path: M3_BYOK_OPENROUTER_COOKIE_PATH,
    maxAge: Math.floor(M3_BYOK_PKCE_MAX_TTL_MS / 1000),
  })

  const authorizationUrl = buildOpenRouterPkceAuthorizationUrl({
    callbackUrl: validatedCallbackUrl,
    codeChallenge: pkce.codeChallenge,
    state: pkce.state,
  })

  setResponseStatus(event, 200)
  return {
    enabled: true as const,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    authorizationUrl,
    expiresAt: bridgeResult.data.expiresAt,
  }
})
