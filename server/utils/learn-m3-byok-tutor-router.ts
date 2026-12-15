import type { H3Event } from 'h3'
import { api } from '../../convex/_generated/api'
import { isLearnM3ByokVaultEnabled } from '../../shared/learn-m3-capabilities'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  BYOK_ENVELOPE_VERSION,
  decryptByokSecret,
  parseByokKeyVersion,
  type ByokProvider,
} from '../../shared/learn-m3-byok-crypto'
import { M3_BYOK_DEFAULT_TUTOR_MODEL_BY_PROVIDER } from '../../shared/learn-m3-byok-vault'
import {
  detectLearnStandard20Leak,
  m2TutorModelOutputSchema,
} from '../../shared/learn-m2-tutor'
import type { makeConvexClient } from './convex-client'
import {
  invokeConvexByokBridge,
  resolveByokMasterKeyringFromEnv,
  type ByokReadActiveEnvelopeBridgeResponse,
} from './learn-m3-byok-bridge-client'
import {
  ByokTransportError,
  executeByokCompletion,
  isAllowlistedByokModel,
  isZdrRoutingSupportedByokRoute,
  sanitizeByokDiagnosticText,
  type ByokChatMessage,
  type ByokCloudflareAiGatewayConfig,
  type ByokFetchLike,
} from './learn-m3-byok-transport'
import { readConfiguredRuntimeValue } from './runtime-config'

export type ByokTutorFallbackReason =
  | 'm3_byok_vault_disabled'
  | 'lane_not_byok'
  | 'credential_unavailable'
  | 'bridge_unavailable'
  | 'keyring_unavailable'
  | 'decryption_failed'
  | 'model_not_allowlisted'
  | 'zdr_policy_violation'
  | 'upstream_auth_error'
  | 'upstream_rate_limit'
  | 'upstream_timeout'
  | 'upstream_error'
  | 'invalid_model_output'

export type ByokTutorCompletionOutcome =
  | {
    readonly usedByok: true
    readonly rawContent: string
    readonly provider: ByokProvider
    readonly strictZeroDataRetention: boolean
  }
  | {
    readonly usedByok: false
    readonly fallbackReason: ByokTutorFallbackReason
  }

export interface TryExecuteByokTutorCompletionInput {
  readonly event: H3Event
  readonly client: Pick<NonNullable<ReturnType<typeof makeConvexClient>>, 'query'>
  readonly messages: readonly ByokChatMessage[]
  readonly temperature: number
  readonly maxTokens: number
  readonly timeoutMs?: number
  readonly maxRequestBytes?: number
  readonly maxResponseBytes?: number
  readonly requestedProvider?: ByokProvider
  readonly requestedModel?: string
  readonly strictZdrAccountVerified?: boolean
  readonly cloudflareAiGateway?: ByokCloudflareAiGatewayConfig
  readonly signal?: AbortSignal
  readonly fetchImpl?: ByokFetchLike
  readonly bridgeFetchImpl?: ByokFetchLike
}

function handleByokFailure(
  fallbackToOpenWeight: boolean,
  fallbackReason: ByokTutorFallbackReason,
  statusCode: number,
  message: string,
): ByokTutorCompletionOutcome {
  if (fallbackToOpenWeight) {
    return { usedByok: false, fallbackReason }
  }
  throw createError({ statusCode, message })
}

function resolveOptionalCloudflareAiGateway(
  explicit?: ByokCloudflareAiGatewayConfig,
): ByokCloudflareAiGatewayConfig | undefined {
  if (explicit) return explicit
  if (readConfiguredRuntimeValue(undefined, 'BYOK_CLOUDFLARE_AI_GATEWAY_ENABLED') !== 'true') {
    return undefined
  }
  const accountId = readConfiguredRuntimeValue(undefined, 'NUXT_CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID')
  const gatewayId = readConfiguredRuntimeValue(undefined, 'NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'CLOUDFLARE_AI_GATEWAY_ID')
  if (!accountId || !gatewayId) return undefined
  const gatewayApiKey = readConfiguredRuntimeValue(
    undefined,
    'NUXT_CLOUDFLARE_AI_GATEWAY_API_KEY',
    'CLOUDFLARE_AI_GATEWAY_API_KEY',
  )
  return {
    accountId,
    gatewayId,
    ...(gatewayApiKey ? { gatewayApiKey } : {}),
  }
}

function mapByokTransportError(
  error: ByokTransportError,
  secrets: readonly (string | null | undefined)[],
): {
  readonly fallbackReason: ByokTutorFallbackReason
  readonly statusCode: number
  readonly message: string
} {
  const sanitized = sanitizeByokDiagnosticText(error.message, secrets) || 'BYOK tutor generation failed'
  if (error.code === 'ZDR_POLICY_VIOLATION') {
    return {
      fallbackReason: 'zdr_policy_violation',
      statusCode: 403,
      message: sanitized,
    }
  }
  if (error.code === 'UNSUPPORTED_MODEL' || error.code === 'UNSUPPORTED_PROVIDER') {
    return {
      fallbackReason: 'model_not_allowlisted',
      statusCode: 400,
      message: sanitized,
    }
  }
  if (error.code === 'TIMEOUT' || error.code === 'ABORTED') {
    return {
      fallbackReason: 'upstream_timeout',
      statusCode: 504,
      message: 'BYOK tutor model request timed out',
    }
  }
  if (error.code === 'UPSTREAM_HTTP_ERROR') {
    if (error.statusCode === 401 || error.statusCode === 403) {
      return {
        fallbackReason: 'upstream_auth_error',
        statusCode: 502,
        message: 'BYOK provider rejected the stored API credential',
      }
    }
    if (error.statusCode === 429) {
      return {
        fallbackReason: 'upstream_rate_limit',
        statusCode: 429,
        message: 'BYOK provider rate limit reached',
      }
    }
  }
  return {
    fallbackReason: 'upstream_error',
    statusCode: 502,
    message: sanitized,
  }
}

/**
 * Routes conversational tutor/scaffolding completions (`POST /api/learn/tutor`)
 * through the learner's encrypted BYOK vault ONLY when:
 * 1. `isLearnM3ByokVaultEnabled()` is `true` (exact `+0` off-mode parity when off),
 * 2. Owner's live `activeLane === 'byok_openrouter'`, AND
 * 3. An active, AAD-verified encrypted BYOK credential exists and satisfies
 *    allowlist & Strict Zero Data Retention rules.
 *
 * HARD INVARIANT: BYOK routes ONLY conversational tutor/scaffolding turns;
 * NEVER mastery scoring (`executeOpenWeightMasteryScoringCascade` /
 * `R5_mastery_scorer`) or `T0` evidence/withdrawal authority.
 */
export async function tryExecuteByokTutorCompletion(
  input: TryExecuteByokTutorCompletionInput,
): Promise<ByokTutorCompletionOutcome> {
  // 1. Exact +0 off-mode parity: zero Convex reads, env lookups, crypto, or network when off.
  if (!isLearnM3ByokVaultEnabled()) {
    return { usedByok: false, fallbackReason: 'm3_byok_vault_disabled' }
  }

  // 2. Check safe vault summary via caller's verified Convex JWT first so learners on
  //    `web_open_weight` / `budds_bridge` / `remote_mcp` never invoke the decryption bridge.
  let summary: Awaited<ReturnType<typeof input.client.query<typeof api.learnM3Byok.getByokVaultSummary>>>
  try {
    summary = await input.client.query(api.learnM3Byok.getByokVaultSummary, {})
  }
  catch (error) {
    const rawMsg = error instanceof Error ? error.message : ''
    if (/Learn V2 access denied|Account deletion|account_tombstoned/i.test(rawMsg)) {
      throw createError({ statusCode: 403, message: 'Learn V2 access denied' })
    }
    return { usedByok: false, fallbackReason: 'credential_unavailable' }
  }

  if (!summary || summary.enabled !== true) {
    return { usedByok: false, fallbackReason: 'm3_byok_vault_disabled' }
  }

  if (summary.preferences.activeLane !== 'byok_openrouter') {
    return { usedByok: false, fallbackReason: 'lane_not_byok' }
  }

  if (!summary.hasActiveByokCredential) {
    return handleByokFailure(
      summary.preferences.fallbackToOpenWeight,
      'credential_unavailable',
      403,
      'No active BYOK credential is configured for byok_openrouter lane',
    )
  }

  // 3. Resolve authenticated ownerUserId exclusively from verified Convex JWT.
  let actor: Awaited<ReturnType<typeof input.client.query<typeof api.learnM3Byok.resolveAuthenticatedByokActor>>>
  try {
    actor = await input.client.query(api.learnM3Byok.resolveAuthenticatedByokActor, {})
  }
  catch {
    return handleByokFailure(
      summary.preferences.fallbackToOpenWeight,
      'credential_unavailable',
      403,
      'BYOK caller identity verification failed',
    )
  }

  if (!actor || actor.enabled !== true) {
    return { usedByok: false, fallbackReason: 'm3_byok_vault_disabled' }
  }

  // 4. Fetch live encrypted envelope + live preferences via HMAC-signed Convex bridge (G-01).
  const bridgeResult = await invokeConvexByokBridge<ByokReadActiveEnvelopeBridgeResponse>(
    input.event,
    {
      operation: 'read_active_envelope',
      userId: String(actor.userId),
      ...(input.requestedProvider !== undefined ? { provider: input.requestedProvider } : {}),
    },
    { fetchImpl: input.bridgeFetchImpl },
  )

  if (!bridgeResult.ok) {
    return handleByokFailure(
      summary.preferences.fallbackToOpenWeight,
      'bridge_unavailable',
      bridgeResult.status === 504 ? 504 : 503,
      'BYOK credential vault is temporarily unavailable',
    )
  }

  const livePrefs = bridgeResult.data.preferences ?? summary.preferences
  if (livePrefs.activeLane !== 'byok_openrouter') {
    return { usedByok: false, fallbackReason: 'lane_not_byok' }
  }

  if (!bridgeResult.data.eligible || !bridgeResult.data.envelope) {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'credential_unavailable',
      403,
      'Active BYOK credential has been revoked or is unavailable',
    )
  }

  const envelope = bridgeResult.data.envelope
  const provider = envelope.provider
  const model = input.requestedModel ?? M3_BYOK_DEFAULT_TUTOR_MODEL_BY_PROVIDER[provider]

  // 5. Enforce closed model allowlist and Strict ZDR policy BEFORE decryption or network.
  if (!isAllowlistedByokModel(provider, model)) {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'model_not_allowlisted',
      400,
      'Requested BYOK model is not in the closed provider allowlist',
    )
  }

  if (livePrefs.strictZeroDataRetention && !isZdrRoutingSupportedByokRoute(provider, model)) {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'zdr_policy_violation',
      403,
      'Strict Zero Data Retention is not supported by the active BYOK provider/model route',
    )
  }

  // 6. Resolve master keyring and decrypt credential in memory with strict AAD binding.
  let keyring
  try {
    keyring = resolveByokMasterKeyringFromEnv()
  }
  catch {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'keyring_unavailable',
      503,
      'BYOK encryption keyring is unavailable',
    )
  }

  let apiKey: string
  try {
    const keyVersionNum = parseByokKeyVersion(envelope.keyVersion)
    apiKey = await decryptByokSecret(
      {
        envelopeVersion: envelope.envelopeVersion === BYOK_ENVELOPE_VERSION
          ? BYOK_ENVELOPE_VERSION
          : envelope.envelopeVersion,
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        keyVersion: keyVersionNum,
        nonce: envelope.nonce,
        ciphertext: envelope.ciphertext,
        aadDigest: envelope.aadDigest,
      },
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(actor.userId),
        provider: envelope.provider,
        keyId: envelope.keyId,
      },
      keyring,
    )
  }
  catch {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'decryption_failed',
      500,
      'Stored BYOK credential failed integrity verification',
    )
  }

  // 7. Execute single-attempt strict-ZDR BYOK completion (bounded timeout/request/response bytes).
  const strictZdrAccountVerified = input.strictZdrAccountVerified
    ?? (readConfiguredRuntimeValue(undefined, 'BYOK_OPENROUTER_STRICT_ZDR_VERIFIED') === 'true')
  const cloudflareAiGateway = resolveOptionalCloudflareAiGateway(input.cloudflareAiGateway)

  let completion
  try {
    completion = await executeByokCompletion({
      provider,
      model,
      apiKey,
      messages: input.messages,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      strictZeroDataRetention: livePrefs.strictZeroDataRetention,
      strictZdrAccountVerified,
      ...(cloudflareAiGateway ? { cloudflareAiGateway } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.maxRequestBytes !== undefined ? { maxRequestBytes: input.maxRequestBytes } : {}),
      ...(input.maxResponseBytes !== undefined ? { maxResponseBytes: input.maxResponseBytes } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    })
  }
  catch (error) {
    if (error instanceof ByokTransportError) {
      const mapped = mapByokTransportError(error, [apiKey, cloudflareAiGateway?.gatewayApiKey])
      return handleByokFailure(
        livePrefs.fallbackToOpenWeight,
        mapped.fallbackReason,
        mapped.statusCode,
        mapped.message,
      )
    }
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'upstream_error',
      502,
      'BYOK tutor generation failed',
    )
  }

  // 8. Validate BYOK model output through the EXACT same m2TutorModelOutputSchema
  //    and Learn Standard #20 leak detector as open-weight tutor.
  const rawContent = completion.text
  if (typeof rawContent !== 'string' || !rawContent.trim()) {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'invalid_model_output',
      502,
      'BYOK tutor model returned an empty response',
    )
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawContent)
  }
  catch {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'invalid_model_output',
      502,
      'BYOK tutor model returned invalid JSON',
    )
  }

  const parsedModelOutput = m2TutorModelOutputSchema.safeParse(parsedJson)
  if (!parsedModelOutput.success) {
    return handleByokFailure(
      livePrefs.fallbackToOpenWeight,
      'invalid_model_output',
      502,
      'BYOK tutor model output did not match contract schema',
    )
  }

  const output = parsedModelOutput.data
  const allFragments = [
    output.reply,
    ...(output.mermaidSource ? [output.mermaidSource] : []),
    ...(output.mermaidDescription ? [output.mermaidDescription] : []),
    ...(output.revisionCheckpoints ?? []),
  ]
  const leakCheck = detectLearnStandard20Leak({
    texts: [
      { label: 'byok_tutor:reply', text: output.reply },
      ...(output.mermaidSource ? [{ label: 'byok_tutor:mermaidSource', text: output.mermaidSource }] : []),
      ...(output.mermaidDescription ? [{ label: 'byok_tutor:mermaidDescription', text: output.mermaidDescription }] : []),
      ...(output.revisionCheckpoints ?? []).map((item, idx) => ({
        label: `byok_tutor:checkpoint_${idx}`,
        text: item,
      })),
      ...(output.revisionCheckpoints && output.revisionCheckpoints.length > 1
        ? [{ label: 'byok_tutor:checkpoints_combined', text: output.revisionCheckpoints.join(' ') }]
        : []),
      ...(allFragments.length > 1
        ? [{ label: 'byok_tutor:combined_payload', text: allFragments.join(' ') }]
        : []),
    ],
  })

  // Learn Standard #20 leak ALWAYS fails closed (never silently bypassed or retried).
  if (leakCheck.leaked) {
    throw createError({
      statusCode: 502,
      message: 'Tutor response blocked by Learn Standard #20 isolation policy',
    })
  }

  return {
    usedByok: true,
    rawContent,
    provider: completion.provider,
    strictZeroDataRetention: completion.strictZeroDataRetention,
  }
}
