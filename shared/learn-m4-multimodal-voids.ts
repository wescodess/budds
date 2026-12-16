import { z } from 'zod'
import {
  M3_BILLING_PLAN_CATALOG,
  M3_BILLING_PLAN_TIERS,
  M3_BILLING_SUBSCRIPTION_STATUSES,
  evaluateStudioCapabilityAccess,
  isM3BillingPlanTier,
  isM3BillingSubscriptionStatus,
  m3BillingEntitlementSnapshotSchema,
  type M3BillingEffectiveReason,
  type M3BillingEntitlementSnapshot,
  type M3BillingPlanTier,
  type M3BillingSubscriptionStatus,
} from './learn-m3-billing'
import {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  LEARN_M4_MICROLAB_ENGINES,
  LEARN_M4_MICROLAB_PROVENANCE_TIERS,
  MICROLAB_AVAILABILITIES,
  MICROLAB_PROVENANCE_LABELS,
  MICROLAB_STANDARD_20_FORBIDDEN_KEYS,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_T2_PROVENANCE_LABEL,
  detectMicroLabForbiddenDisclosureKeys,
  isSafeMicroLabText,
  isValidMicroLabHttpsUrl,
  microLabSourceDependencySchema,
  microLabTemplateEnvelopeSchema,
  normalizeMicroLabCanonicalUrl,
  projectPublicMicroLabTemplate,
  validateMicroLabTemplateEnvelope,
  type MicroLabAvailability,
  type MicroLabDisclosureViolation,
  type MicroLabEngineKind,
  type MicroLabProvenanceTier,
  type MicroLabSourceDependency,
  type MicroLabTemplateEnvelope,
  type PublicMicroLabTemplate,
} from './learn-m4-microlabs'
import { LearnInputValidationError } from './learn-v2-errors'

/**
 * Milestone M4-05A — Pure Shared Multimodal Studio Void Unification &
 * Concept-Linked Micro-Lab Cache Contracts (`learn-v2.m4-multimodal.v1`).
 *
 * 100% pure, module-load-pure TypeScript + Zod v4 module with ZERO Convex
 * (`convex/values`), Nitro, Vue, DOM, Node-only, or `Math.random()` usage.
 *
 * Governing invariants:
 * - Strict `.strict()` Zod schemas across all 5 unified multimodal studio void
 *   surfaces (`audio_milestone_lecture`, `oral_teach_back`, `maintenance_drill`,
 *   `active_viewing_video`, `concept_lab_cache`).
 * - Learn Standard `#20` structural isolation (`G-03`): recursive key, embedded
 *   JSON, prose, and combined-text disclosure scanner (`detectMultimodalForbiddenDisclosureKeys`)
 *   blocking answer keys, rubrics, grading/scoring criteria, expected answers, and
 *   model solutions across every learner-facing input and projection.
 * - ADR-0006 & ADR-0009 provenance discipline: every multimodal practice surface
 *   enforces `awardsMastery: false` (authoritative mastery remains strictly inside
 *   the Phase E/F assessment pipeline), `T2` always projects `'not source-checked'`,
 *   and `T0`/`T1` require declared `rightsDependent: true` source dependencies.
 * - Canonical rights-withdrawal fail-closed (`G-01`): `normalizeCanonicalSourceUrl`
 *   matches `shared/learn-m3-starter-tracks.ts` and `shared/learn-m4-microlabs.ts`.
 *   Whenever ANY `sourceDependencies` entry (or `videoUrl`) matches a withdrawn
 *   canonical URL (across mixed case, default `:443`, trailing slash, query order,
 *   queryless tombstones, or hash fragments), projection immediately fails closed to
 *   `availability: 'source_withdrawn_suppressed'`, stripping all source-derived
 *   transcripts, summaries, prompts, media URLs, captions, and fallbacks.
 * - Phase E Mastery Ladder eligibility gate: Maintenance Drills ONLY admit concepts
 *   on canonical Phase E rungs `'independent'` or `'retained'` (never `'unseen'`,
 *   `'practising'`, `'needs_review'`, legacy/unknown strings, or withdrawn/suppressed
 *   concepts).
 */

export const LEARN_M4_MULTIMODAL_CONTRACT_VERSION = 'learn-v2.m4-multimodal.v1' as const

export const LEARN_M4_MULTIMODAL_MODES = Object.freeze([
  'audio_milestone_lecture',
  'oral_teach_back',
  'maintenance_drill',
  'active_viewing_video',
  'concept_lab_cache',
] as const)
export type MultimodalVoidMode = typeof LEARN_M4_MULTIMODAL_MODES[number]

export const MULTIMODAL_PROVENANCE_TIERS = LEARN_M4_MICROLAB_PROVENANCE_TIERS
export type MultimodalProvenanceTier = MicroLabProvenanceTier

export const MULTIMODAL_PROVENANCE_LABELS = MICROLAB_PROVENANCE_LABELS
export const MULTIMODAL_T0_PROVENANCE_LABEL = MICROLAB_T0_PROVENANCE_LABEL
export const MULTIMODAL_T1_PROVENANCE_LABEL = MICROLAB_T1_PROVENANCE_LABEL
export const MULTIMODAL_T2_PROVENANCE_LABEL = MICROLAB_T2_PROVENANCE_LABEL

export const MULTIMODAL_AVAILABILITIES = MICROLAB_AVAILABILITIES
export type MultimodalAvailability = MicroLabAvailability

/**
 * Pure literal mirror of `LEARN_MASTERY_LADDER_RUNGS` from
 * `shared/learn-v2-mastery-ladder.ts` (mirrored without importing `convex/values`;
 * exact tuple parity is verified by unit tests).
 */
export const MULTIMODAL_PHASE_E_MASTERY_LADDER_RUNGS = Object.freeze([
  'unseen',
  'practising',
  'independent',
  'retained',
  'needs_review',
] as const)
export type MultimodalMasteryLadderRung = typeof MULTIMODAL_PHASE_E_MASTERY_LADDER_RUNGS[number]

export const MAINTENANCE_DRILL_ELIGIBLE_RUNGS = Object.freeze([
  'independent',
  'retained',
] as const)
export type MaintenanceDrillEligibleRung = typeof MAINTENANCE_DRILL_ELIGIBLE_RUNGS[number]

export const MULTIMODAL_BILLING_TIERS = M3_BILLING_PLAN_TIERS
export type MultimodalBillingTier = M3BillingPlanTier

export const MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES = Object.freeze({
  audio_milestone_lecture: 'One or more sources backing this milestone lecture have been withdrawn pending rights review. Audio playback, summaries, and transcripts are temporarily unavailable.',
  oral_teach_back: 'One or more sources backing this oral teach-back activity have been withdrawn pending rights review. Prompts and feedback excerpts are temporarily unavailable.',
  maintenance_drill: 'One or more sources backing this maintenance drill card have been withdrawn pending rights review. This card has been temporarily suppressed from review.',
  active_viewing_video: 'One or more sources backing this active-viewing video lesson have been withdrawn pending rights review. Video playback, captions, transcripts, and prompts are temporarily unavailable.',
  concept_lab_cache: 'One or more sources backing this cached concept micro-lab have been withdrawn pending rights review. The cached lab has been invalidated and suppressed.',
} as const)

export const MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES = Object.freeze({
  audio_milestone_lecture: 'Milestone lecture unavailable',
  oral_teach_back: 'Oral teach-back unavailable',
  active_viewing_video: 'Active-viewing lesson unavailable',
} as const)

export const AUDIO_MILESTONE_HOST_FORMATS = Object.freeze([
  'two_host_grounded',
] as const)
export type AudioMilestoneHostFormat = typeof AUDIO_MILESTONE_HOST_FORMATS[number]

export const AUDIO_MILESTONE_SPEAKER_ROLES = Object.freeze([
  'host_a',
  'host_b',
] as const)
export type AudioMilestoneSpeakerRole = typeof AUDIO_MILESTONE_SPEAKER_ROLES[number]

export const AUDIO_MILESTONE_QUOTA_REASONS = Object.freeze([
  'allowed_studio_included',
  'allowed_media_pack_credits',
  'studio_or_media_pack_required',
  'insufficient_media_minutes',
  'duration_out_of_bounds',
  'invalid_quota_input',
] as const)
export type AudioMilestoneQuotaReason = typeof AUDIO_MILESTONE_QUOTA_REASONS[number]

/**
 * Canonical, exhaustive list of terminal Multimodal Studio refusal reasons
 * (capability disablement, canonical rights withdrawal, Learn Standard #20
 * isolation suppression, access/entitlement revocation, and account deletion).
 *
 * Shared by `convex/learnM4MultimodalStudio.ts` and
 * `app/composables/useLearnM4MultimodalStudioLive.ts` so every terminal server
 * refusal immediately wipes hydrated Studio/drill state and disables retry.
 */
export const M4_STUDIO_DEFINITIVE_REFUSAL_REASONS = Object.freeze([
  'multimodal_studio_disabled',
  'source_withdrawn_suppressed',
  'standard20_isolation_suppressed',
  'access_denied',
  'access_pending_or_denied',
  'unauthorized',
  'unauthenticated',
  'forbidden',
  'entitlement_denied',
  'pilot_access_revoked',
  'account_deleted',
  'account_deletion_active',
] as const)
export type M4StudioDefinitiveRefusalReason = typeof M4_STUDIO_DEFINITIVE_REFUSAL_REASONS[number]

export const M4_STUDIO_MUTATION_FAILURE_REASONS = Object.freeze([
  ...M4_STUDIO_DEFINITIVE_REFUSAL_REASONS,
  'ineligible_mastery_rung',
  'drill_card_not_found',
  'prompt_not_found',
  'void_drill_cap_exceeded',
  'void_artifact_cap_exceeded',
  'void_cache_cap_exceeded',
] as const)
export type M4StudioMutationFailureReason =
  | typeof M4_STUDIO_MUTATION_FAILURE_REASONS[number]
  | AudioMilestoneQuotaReason

const M4_STUDIO_DEFINITIVE_REFUSAL_REASON_SET: ReadonlySet<string> = new Set(M4_STUDIO_DEFINITIVE_REFUSAL_REASONS)

export function isM4StudioDefinitiveRefusalReason(reason: unknown): reason is M4StudioDefinitiveRefusalReason {
  return typeof reason === 'string' && M4_STUDIO_DEFINITIVE_REFUSAL_REASON_SET.has(reason)
}

export const AUDIO_MILESTONE_FUNDING_SOURCES = Object.freeze([
  'studio_included',
  'media_pack_credits',
  'none',
] as const)
export type AudioMilestoneFundingSource = typeof AUDIO_MILESTONE_FUNDING_SOURCES[number]

export const AUDIO_MILESTONE_LECTURE_LIMITS = Object.freeze({
  minConceptIds: 1,
  maxConceptIds: 12,
  minDurationMinutes: 2,
  maxDurationMinutes: 20,
  minTranscriptSegments: 1,
  maxTranscriptSegments: 120,
  studioMonthlyIncludedMinutes: 120,
  maxMediaPackBalanceMinutes: 10_000,
  maxSourceDependencies: 16,
} as const)

export const ORAL_TEACH_BACK_PROTOCOL_CODE = 'SPEAK' as const

export const ORAL_TEACH_BACK_INTELLIGIBILITY_BANDS = Object.freeze([
  'clear',
  'mostly_clear',
  'needs_clarity',
] as const)
export type OralTeachBackIntelligibilityBand = typeof ORAL_TEACH_BACK_INTELLIGIBILITY_BANDS[number]

export const ORAL_TEACH_BACK_ORGANIZATION_BANDS = Object.freeze([
  'well_structured',
  'partially_structured',
  'needs_structure',
] as const)
export type OralTeachBackOrganizationBand = typeof ORAL_TEACH_BACK_ORGANIZATION_BANDS[number]

export const ORAL_TEACH_BACK_LIMITS = Object.freeze({
  minDurationSeconds: 15,
  maxDurationSeconds: 180,
  maxCoverageNotes: 8,
  maxSourceDependencies: 16,
} as const)

export const MAINTENANCE_DRILL_LIMITS = Object.freeze({
  defaultMaxDurationSeconds: 300,
  hardMaxDurationSeconds: 300,
  minCardEstimatedSeconds: 10,
  maxCardEstimatedSeconds: 180,
  defaultMaxCards: 12,
  maxAllowedCards: 30,
  minSm2Quality: 0,
  maxSm2Quality: 5,
  minEaseFactor: 1.3,
  maxEaseFactor: 5.0,
  maxRepetitions: 10_000,
  maxIntervalDays: 3_650,
  maxSourceDependencies: 16,
} as const)

export const MAINTENANCE_DRILL_EXCLUSION_REASONS = Object.freeze([
  'ineligible_mastery_rung',
  'source_withdrawn_suppressed',
  'evidence_unavailable',
  'not_yet_due',
  'duration_cap_exceeded',
  'card_cap_exceeded',
] as const)
export type MaintenanceDrillExclusionReason = typeof MAINTENANCE_DRILL_EXCLUSION_REASONS[number]

export const ACTIVE_VIEWING_STAGES = Object.freeze([
  'pre_watch_prediction',
  'watching_or_reading',
  'takeaways_and_uncertainty',
  'fresh_transfer',
  'completed',
] as const)
export type ActiveViewingStage = typeof ACTIVE_VIEWING_STAGES[number]

export const ACTIVE_VIEWING_TEXT_FALLBACK_ACTION = 'text_fallback' as const
export type ActiveViewingTransitionTarget = ActiveViewingStage | typeof ACTIVE_VIEWING_TEXT_FALLBACK_ACTION

export const ACTIVE_VIEWING_TRANSITION_REASONS = Object.freeze([
  'stage_advanced',
  'text_fallback_toggled',
  'invalid_from_stage',
  'invalid_to_stage',
  'already_completed',
  'stage_skip_not_allowed',
  'backward_transition_not_allowed',
  'self_transition_not_allowed',
] as const)
export type ActiveViewingTransitionReason = typeof ACTIVE_VIEWING_TRANSITION_REASONS[number]

export const ACTIVE_VIEWING_LIMITS = Object.freeze({
  minConceptIds: 1,
  maxConceptIds: 12,
  minDurationSeconds: 10,
  maxDurationSeconds: 7_200,
  minCaptionCues: 1,
  maxCaptionCues: 500,
  maxSourceDependencies: 16,
} as const)

export const CONCEPT_MICROLAB_CACHE_KEY_PREFIX = 'm4-lab-cache:v1' as const
export const CONCEPT_MICROLAB_CACHE_T2_UNGROUNDED_DIGEST = '0000000000000000000000000000000000000000000000000000000000000000' as const

/**
 * Mirrors commercial open OER licenses permitted for public Verified Tracks
 * (`shared/learn-m3-starter-tracks.ts` `STARTER_TRACK_ALLOWED_LICENSE_IDS`).
 */
export const CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES = Object.freeze([
  'CC-BY-4.0',
  'CC0-1.0',
  'Public-Domain',
] as const)
export type ConceptMicroLabCacheAllowedOpenLicense = typeof CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES[number]

export const MULTIMODAL_ENVELOPE_LIMITS = Object.freeze({
  maxSourceDependencies: 16,
  maxObjectScanDepth: 24,
} as const)

export {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  LEARN_M4_MICROLAB_ENGINES,
  M3_BILLING_PLAN_TIERS,
  M3_BILLING_SUBSCRIPTION_STATUSES,
  isSafeMicroLabText,
  isValidMicroLabHttpsUrl,
  microLabSourceDependencySchema,
}
export type {
  M3BillingEntitlementSnapshot,
  M3BillingPlanTier,
  MicroLabEngineKind,
  MicroLabSourceDependency,
  MicroLabTemplateEnvelope,
  PublicMicroLabTemplate,
}

// ============================================================================
// Pure Internal Utilities & Shared Validators
// ============================================================================

const MS_PER_DAY = 86_400_000
const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const CONCEPT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const BCP47_LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u
const SHA256_HEX_RE = /^[a-f0-9]{64}$/u
const ZERO_SHA256_HEX_RE = /^0{64}$/u

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function compareStringsBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function safeTextSchema(min: number, max: number) {
  return z
    .string()
    .refine(isSafeMicroLabText, 'Text contains prohibited control, format, HTML, unsafe URI, or executable JavaScript constructs')
    .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
    .refine(value => value.length >= min, `Text must contain at least ${min} characters`)
    .refine(value => value.length <= max, `Text must not exceed ${max} characters`)
}

function finiteNumberSchema(min?: number, max?: number) {
  let schema = z.number().refine(Number.isFinite, 'Number must be finite')
  if (min !== undefined) {
    schema = schema.refine(value => value >= min, `Number must be >= ${min}`)
  }
  if (max !== undefined) {
    schema = schema.refine(value => value <= max, `Number must be <= ${max}`)
  }
  return schema
}

function safeNonNegativeIntSchema(max?: number) {
  let schema = z.number().refine(Number.isSafeInteger, 'Value must be a finite safe integer').refine(v => v >= 0, 'Value must be >= 0')
  if (max !== undefined) {
    schema = schema.refine(v => v <= max, `Value must be <= ${max}`)
  }
  return schema
}

const stableIdSchema = z
  .string()
  .regex(STABLE_ID_RE, 'Identifier must match lowercase stable ID format')
  .refine(isSafeMicroLabText, 'Identifier contains prohibited content')

const conceptSlugSchema = z
  .string()
  .min(2)
  .max(96)
  .regex(CONCEPT_SLUG_RE, 'Concept slug must be lowercase kebab-case (2..96 chars)')
  .refine(isSafeMicroLabText, 'Concept slug contains prohibited content')

const sha256HexSchema = z
  .string()
  .regex(SHA256_HEX_RE, 'Digest must be a 64-character lowercase SHA-256 hex string')

const httpsUrlSchema = z
  .string()
  .refine(isValidMicroLabHttpsUrl, 'URL must be a valid public HTTPS URL without credentials, fragments, or loopback/private hosts')

const allowedOpenLicenseSet: ReadonlySet<string> = new Set(CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES)

// ============================================================================
// Canonical URL Normalization & Rights-Withdrawal Fail-Closed Engine (`G-01`)
// ============================================================================

/**
 * Normalizes a canonical source URL using the exact rules shared by
 * `shared/learn-m3-starter-tracks.ts` and `shared/learn-m4-microlabs.ts`:
 * lowercases scheme + host, drops default ports (`:443` / `:80`) and `#hash`,
 * strips trailing path slashes (preserving root `/`), and preserves query.
 */
export function normalizeCanonicalSourceUrl(rawUrl: string): string {
  return normalizeMicroLabCanonicalUrl(rawUrl)
}

interface ParsedUrlMatchForms {
  readonly exactNormalized: string
  readonly sortedQuery: string
  readonly querylessPath: string | null
  readonly hasQuery: boolean
  readonly rawTrimmed: string
}

function parseUrlMatchForms(rawUrl: string): ParsedUrlMatchForms {
  const trimmed = rawUrl.trim()
  const exactNormalized = normalizeCanonicalSourceUrl(trimmed)
  try {
    const parsed = new URL(trimmed)
    const normalizedPath = parsed.pathname.replace(/\/+$/u, '') || '/'
    const querylessPath = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${normalizedPath}`
    if (!parsed.search) {
      return {
        exactNormalized,
        sortedQuery: querylessPath,
        querylessPath,
        hasQuery: false,
        rawTrimmed: trimmed,
      }
    }
    const sortedParams = new URLSearchParams(parsed.searchParams)
    sortedParams.sort()
    const serializedQuery = sortedParams.toString()
    const sortedQuery = serializedQuery ? `${querylessPath}?${serializedQuery}` : querylessPath
    return {
      exactNormalized,
      sortedQuery,
      querylessPath,
      hasQuery: serializedQuery.length > 0,
      rawTrimmed: trimmed,
    }
  }
  catch {
    return {
      exactNormalized,
      sortedQuery: trimmed,
      querylessPath: null,
      hasQuery: false,
      rawTrimmed: trimmed,
    }
  }
}

export interface NormalizedWithdrawnUrlIndex {
  readonly exactMatches: ReadonlySet<string>
  readonly querylessPathMatches: ReadonlySet<string>
}

export function buildWithdrawnCanonicalUrlIndex(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): NormalizedWithdrawnUrlIndex {
  const exactMatches = new Set<string>()
  const querylessPathMatches = new Set<string>()

  if (withdrawnCanonicalUrls) {
    for (const rawUrl of withdrawnCanonicalUrls) {
      if (typeof rawUrl !== 'string') continue
      const trimmed = rawUrl.trim()
      if (!trimmed) continue
      const forms = parseUrlMatchForms(trimmed)
      exactMatches.add(forms.exactNormalized)
      exactMatches.add(forms.sortedQuery)
      exactMatches.add(forms.rawTrimmed)
      if (!forms.hasQuery && forms.querylessPath !== null) {
        querylessPathMatches.add(forms.querylessPath)
      }
    }
  }

  return Object.freeze({
    exactMatches,
    querylessPathMatches,
  })
}

export function isCanonicalSourceUrlWithdrawn(
  candidateUrl: string,
  withdrawnIndexOrUrls?: NormalizedWithdrawnUrlIndex | ReadonlySet<string> | ReadonlyArray<string>,
): boolean {
  if (!withdrawnIndexOrUrls) return false
  const index = (
    'exactMatches' in withdrawnIndexOrUrls
    && 'querylessPathMatches' in withdrawnIndexOrUrls
  )
    ? withdrawnIndexOrUrls
    : buildWithdrawnCanonicalUrlIndex(withdrawnIndexOrUrls)

  if (index.exactMatches.size === 0 && index.querylessPathMatches.size === 0) return false

  const forms = parseUrlMatchForms(candidateUrl)
  return index.exactMatches.has(forms.exactNormalized)
    || index.exactMatches.has(forms.sortedQuery)
    || index.exactMatches.has(forms.rawTrimmed)
    || (forms.querylessPath !== null && index.querylessPathMatches.has(forms.querylessPath))
}

export function countWithdrawnSourceDependencies(
  sourceDependencies: readonly MicroLabSourceDependency[],
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
  extraCandidateUrls?: readonly string[],
): number {
  const index = buildWithdrawnCanonicalUrlIndex(withdrawnCanonicalUrls)
  if (index.exactMatches.size === 0 && index.querylessPathMatches.size === 0) return 0

  const matchedNormalizedUrls = new Set<string>()
  for (const dep of sourceDependencies) {
    if (isCanonicalSourceUrlWithdrawn(dep.canonicalUrl, index)) {
      matchedNormalizedUrls.add(normalizeCanonicalSourceUrl(dep.canonicalUrl))
    }
  }
  if (extraCandidateUrls) {
    for (const candidate of extraCandidateUrls) {
      if (isCanonicalSourceUrlWithdrawn(candidate, index)) {
        matchedNormalizedUrls.add(normalizeCanonicalSourceUrl(candidate))
      }
    }
  }
  return matchedNormalizedUrls.size
}

function validateProvenanceAndSourceDependencies(
  envelope: {
    readonly provenanceTier: MultimodalProvenanceTier
    readonly provenanceLabel?: string
    readonly rightsDependent: boolean
    readonly sourceDependencies: readonly MicroLabSourceDependency[]
  },
  ctx: z.RefinementCtx,
): void {
  const expectedLabel = MULTIMODAL_PROVENANCE_LABELS[envelope.provenanceTier]
  if (envelope.provenanceLabel !== undefined && envelope.provenanceLabel !== expectedLabel) {
    ctx.addIssue({
      code: 'custom',
      path: ['provenanceLabel'],
      message: `provenanceLabel for ${envelope.provenanceTier} must be "${expectedLabel}"`,
    })
  }
  if ((envelope.provenanceTier === 'T0' || envelope.provenanceTier === 'T1') && !envelope.rightsDependent) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: `${envelope.provenanceTier} multimodal surfaces must declare rightsDependent: true`,
    })
  }
  if (envelope.rightsDependent && envelope.sourceDependencies.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['sourceDependencies'],
      message: 'rightsDependent multimodal surfaces must declare at least one sourceDependency',
    })
  }
  if (!envelope.rightsDependent && envelope.sourceDependencies.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: 'Surfaces with sourceDependencies must declare rightsDependent: true',
    })
  }

  const seenNormalizedUrls = new Set<string>()
  for (let i = 0; i < envelope.sourceDependencies.length; i++) {
    const dep = envelope.sourceDependencies[i]!
    const normalized = normalizeCanonicalSourceUrl(dep.canonicalUrl)
    if (seenNormalizedUrls.has(normalized)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceDependencies', i, 'canonicalUrl'],
        message: `Duplicate sourceDependency canonicalUrl "${dep.canonicalUrl}"`,
      })
    }
    seenNormalizedUrls.add(normalized)
  }
}

function validateUniqueStringIds(
  ids: readonly string[],
  fieldName: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>()
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!
    if (seen.has(id)) {
      ctx.addIssue({
        code: 'custom',
        path: [fieldName, i],
        message: `Duplicate ${fieldName} entry "${id}"`,
      })
    }
    seen.add(id)
  }
}

// ============================================================================
// Learn Standard #20 Structural Isolation Guard (`G-03`)
// ============================================================================

function normalizeDisclosureKey(key: string): string {
  return key.replace(/\p{Cf}/gu, '').replace(/[_\-.:\s]/gu, '').toLowerCase()
}

export const MULTIMODAL_EXTRA_STANDARD_20_FORBIDDEN_KEYS = Object.freeze([
  'expectedResponse',
  'expected_response',
  'expectedExplanation',
  'expected_explanation',
  'referenceAnswer',
  'reference_answer',
  'modelSolution',
  'model_solution',
  'gradingRubric',
  'grading_rubric',
  'scoringRubric',
  'scoring_rubric',
  'oralRubric',
  'oral_rubric',
  'gradingKey',
  'grading_key',
  'gradingKeys',
  'grading_keys',
  'scoringKey',
  'scoring_key',
  'scoringKeys',
  'scoring_keys',
  'criterion',
  'gradingCriterion',
  'grading_criterion',
  'scoringCriterion',
  'scoring_criterion',
  'rubricCriterion',
  'rubric_criterion',
  'criterionResult',
  'criterion_result',
  'criterionWeight',
  'criterion_weight',
  'criterionKey',
  'criterion_key',
  'masteryThreshold',
  'mastery_threshold',
  'keyPointsRequired',
  'requiredKeywords',
] as const)

export const MULTIMODAL_STANDARD_20_FORBIDDEN_KEYS = Object.freeze([
  ...MICROLAB_STANDARD_20_FORBIDDEN_KEYS,
  ...MULTIMODAL_EXTRA_STANDARD_20_FORBIDDEN_KEYS,
] as const)

const MULTIMODAL_FORBIDDEN_KEY_SET: ReadonlySet<string> = new Set(
  MULTIMODAL_STANDARD_20_FORBIDDEN_KEYS.map(normalizeDisclosureKey),
)

const PROSE_AMBIGUOUS_COLON_KEYS: ReadonlySet<string> = new Set([
  'weights',
  'tolerances',
])

const SERIALIZATION_METADATA_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'mode',
  'protocolCode',
  'lectureId',
  'subjectId',
  'milestoneId',
  'promptId',
  'feedbackId',
  'cardId',
  'lessonId',
  'conceptId',
  'conceptIds',
  'labId',
  'objectiveKey',
  'cacheKey',
  'conceptSlug',
  'engineKind',
  'schemaVersion',
  'sourceDigest',
  'verifiedTrackSlug',
  'provenanceTier',
  'provenanceLabel',
  'availability',
  'hostFormat',
  'speaker',
  'language',
  'masteryRung',
  'evidenceAvailability',
  'intelligibilityBand',
  'organizationBand',
  'audioUrl',
  'videoUrl',
  'canonicalUrl',
  'citedSourceUrls',
  'license',
  'attribution',
])

const EMBEDDED_KEY_TOKEN_RE = /(?:\\*(["'])([A-Za-z_][A-Za-z0-9_-]{2,64})\\*\1|\b([A-Za-z_][A-Za-z0-9_-]{2,64}))\s*([:=])/gu

const MULTIMODAL_FORBIDDEN_PROSE_RE = /(?:\b(?:answer[\s_.:-]?keys?|expected[\s_.:-]?(?:answers?|responses?|explanations?)|reference[\s_.:-]?answers?|model[\s_.:-]?(?:answers?|solutions?)|solution[\s_.:-]?keys?|(?:the\s+)?correct\s+(?:answers?|choices?|options?|responses?)\s+(?:is|are)|rubrics?|(?:grading|scoring|oral)[\s_.:-]?rubrics?|rubric[\s_.:-]?(?:criteri(?:a|on)|snapshot)|assessment[\s_.:-]?(?:rubric(?:[\s_.:-]?snapshot)?|contract|items?)|(?:grading|scoring)[\s_.:-]?(?:criteri(?:a|on)|guides?|weights?|thresholds?|tolerances?|specs?|prompts?|bindings?|keys?)|answer[\s_.:-]?tolerances?|passing[\s_.:-]?score[\s_.:-]?percent|mastery[\s_.:-]?(?:formula|threshold)|criteri(?:on|a)[\s_.:-]?(?:results?|weights?|keys?)|essential[\s_.:-]?criteri(?:on|a)(?:[\s_.:-]?keys?)?|scorer[\s_.:-]?notes|held[\s_.:-]?out[\s_.:-]?(?:items?|prompts?|questions?|assessments?)|h4[\s_.:-]?worked[\s_.:-]?solution|weight[\s_.:-]?percent|all[\s_.:-]?essential[\s_.:-]?criteri(?:a|on)[\s_.:-]?met)\b|\b(?:the\s+)?correct\s+(?:answers?|choices?|options?|responses?)\s*[:=])/iu

export type MultimodalDisclosureViolation = MicroLabDisclosureViolation

function extractEmbeddedJsonCandidates(text: string): unknown[] {
  const results: unknown[] = []
  const trimmed = text.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      results.push(JSON.parse(trimmed))
      return results
    }
    catch {
      // Fall through to substring extraction
    }
  }
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      results.push(JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)))
    }
    catch {
      // Malformed snippet is still scanned by token regexes
    }
  }
  return results
}

/**
 * Recursively inspects any multimodal payload, prompt, transcript, feedback,
 * drill card, video lesson, or cached micro-lab for Learn Standard `#20`
 * forbidden disclosure keys, serialized tokens, disclosure prose, split-field
 * concatenations, circular references, or excessive nesting depth.
 */
export function detectMultimodalForbiddenDisclosureKeys(
  payload: unknown,
  options: { readonly maxDepth?: number } = {},
): readonly MultimodalDisclosureViolation[] {
  const maxDepth = options.maxDepth === undefined
    ? MULTIMODAL_ENVELOPE_LIMITS.maxObjectScanDepth
    : options.maxDepth
  const violations: MultimodalDisclosureViolation[] = []
  const dedupeSignatures = new Set<string>()
  const collectedStrings: string[] = []
  const collectedNarrativeStrings: string[] = []
  const activeAncestors = new WeakSet<object>()

  function recordViolation(violation: MultimodalDisclosureViolation): void {
    const signature = `${violation.path}|${violation.kind}|${violation.key ?? ''}`
    if (dedupeSignatures.has(signature)) return
    dedupeSignatures.add(signature)
    violations.push(violation)
  }

  // First include every finding from the base micro-lab Standard #20 scanner.
  for (const baseViolation of detectMicroLabForbiddenDisclosureKeys(payload, { maxDepth })) {
    recordViolation(baseViolation)
  }

  function scanSanitizedText(sanitized: string, path: string, locationLabel: string): void {
    EMBEDDED_KEY_TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    while (match !== null) {
      const quotedKey = match[2]
      const bareKey = match[3]
      const separator = match[4]
      const candidateKey = quotedKey ?? bareKey
      if (candidateKey) {
        const normalized = normalizeDisclosureKey(candidateKey)
        const isAllowedBareProseColon = quotedKey === undefined
          && separator === ':'
          && PROSE_AMBIGUOUS_COLON_KEYS.has(normalized)
        if (!isAllowedBareProseColon && MULTIMODAL_FORBIDDEN_KEY_SET.has(normalized)) {
          recordViolation({
            path,
            kind: 'forbidden_embedded_key',
            key: candidateKey,
            detail: `Forbidden Learn #20 key "${candidateKey}" detected ${locationLabel}`,
          })
        }
      }
      match = EMBEDDED_KEY_TOKEN_RE.exec(sanitized)
    }

    const proseMatch = MULTIMODAL_FORBIDDEN_PROSE_RE.exec(sanitized)
    if (proseMatch) {
      recordViolation({
        path,
        kind: 'forbidden_disclosure_prose',
        key: proseMatch[0],
        detail: `Forbidden Learn #20 disclosure phrase "${proseMatch[0]}" detected ${locationLabel}`,
      })
    }
  }

  function scanString(text: string, path: string, depth: number, inMetadata: boolean): void {
    if (text.length === 0) return
    const sanitized = text.replace(/\p{Cf}/gu, '')
    if (sanitized.length === 0) return
    collectedStrings.push(sanitized)
    if (!inMetadata) {
      collectedNarrativeStrings.push(sanitized)
    }

    scanSanitizedText(sanitized, path, 'in text')

    if (sanitized.includes('{') || sanitized.includes('[')) {
      for (const parsed of extractEmbeddedJsonCandidates(sanitized)) {
        if (parsed !== null && typeof parsed === 'object') {
          walk(parsed, `${path}<json>`, depth + 1, inMetadata)
        }
      }
    }
  }

  function walk(value: unknown, path: string, depth: number, inMetadata: boolean): void {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      scanString(value, path, depth, inMetadata)
      return
    }
    if (typeof value !== 'object') return

    if (depth > maxDepth) {
      recordViolation({
        path,
        kind: 'max_depth_exceeded',
        key: null,
        detail: `Payload nesting exceeded max scan depth (${maxDepth})`,
      })
      return
    }

    if (activeAncestors.has(value)) {
      recordViolation({
        path,
        kind: 'circular_reference',
        key: null,
        detail: 'Circular object reference rejected fail-closed during Learn #20 scan',
      })
      return
    }

    activeAncestors.add(value)
    try {
      if (Array.isArray(value)) {
        const orderedStrings: string[] = []
        const orderedFieldStreams = new Map<string, string[]>()

        for (let i = 0; i < value.length; i++) {
          const item = value[i]
          walk(item, `${path}[${i}]`, depth + 1, inMetadata)
          if (typeof item === 'string') {
            const sanitized = item.replace(/\p{Cf}/gu, '')
            if (sanitized.length > 0) {
              orderedStrings.push(sanitized)
            }
          }
          else if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
            for (const [fieldKey, fieldVal] of Object.entries(item as Record<string, unknown>)) {
              if (typeof fieldVal !== 'string') continue
              const sanitized = fieldVal.replace(/\p{Cf}/gu, '')
              if (sanitized.length === 0) continue
              let stream = orderedFieldStreams.get(fieldKey)
              if (!stream) {
                stream = []
                orderedFieldStreams.set(fieldKey, stream)
              }
              stream.push(sanitized)
            }
          }
        }

        // Scan ordered narrative arrays (e.g., conceptCoverageNotes) directly without intervening metadata.
        if (orderedStrings.length > 1) {
          scanSanitizedText(
            orderedStrings.join(' '),
            `${path}[*]<joined>`,
            'across ordered text entries',
          )
        }
        // Scan ordered per-field narrative streams (e.g., transcriptSegments[*].text, captionTrack.cues[*].text)
        // independently of speaker identifiers, timing stamps, indices, or citations.
        for (const [fieldKey, stream] of orderedFieldStreams.entries()) {
          if (stream.length > 1) {
            scanSanitizedText(
              stream.join(' '),
              `${path}[*].${fieldKey}<joined>`,
              `across ordered "${fieldKey}" narrative segments`,
            )
          }
        }
        return
      }

      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        const nextPath = `${path}.${key}`
        if (MULTIMODAL_FORBIDDEN_KEY_SET.has(normalizeDisclosureKey(key))) {
          recordViolation({
            path: nextPath,
            kind: 'forbidden_key',
            key,
            detail: `Forbidden Learn #20 key "${key}" detected`,
          })
        }
        if (
          (key === 'key' || key === 'id')
          && typeof entry === 'string'
          && MULTIMODAL_FORBIDDEN_KEY_SET.has(normalizeDisclosureKey(entry))
        ) {
          recordViolation({
            path: nextPath,
            kind: 'forbidden_key',
            key: entry,
            detail: `Forbidden Learn #20 identifier "${entry}" detected in "${key}" field`,
          })
        }
        walk(entry, nextPath, depth + 1, inMetadata || SERIALIZATION_METADATA_KEYS.has(key))
      }
    }
    finally {
      activeAncestors.delete(value)
    }
  }

  walk(payload, '$', 0, false)

  // Secondary cross-field narrative concatenation check (independent of serialization metadata).
  if (collectedNarrativeStrings.length > 1) {
    scanSanitizedText(
      collectedNarrativeStrings.join(' '),
      '$<narrative>',
      'across concatenated narrative fields',
    )
  }

  // Fallback cross-field concatenation check across all collected strings.
  if (violations.length === 0 && collectedStrings.length > 1) {
    scanSanitizedText(
      collectedStrings.join(' '),
      '$<combined>',
      'across concatenated text fields',
    )
  }

  return Object.freeze(violations)
}

export function assertMultimodalStandard20Clean(
  payload: unknown,
  label = 'Multimodal payload',
): void {
  const violations = detectMultimodalForbiddenDisclosureKeys(payload)
  if (violations.length > 0) {
    const first = violations[0]!
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 structural isolation at ${first.path}: ${first.detail}`,
    )
  }
}

// ============================================================================
// Capability Envelope (`learn-v2.m4-multimodal.v1`)
// ============================================================================

export const multimodalCapabilityEnvelopeSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  modes: z
    .array(z.enum(LEARN_M4_MULTIMODAL_MODES))
    .length(LEARN_M4_MULTIMODAL_MODES.length)
    .refine(arr => new Set(arr).size === arr.length, 'modes must contain every canonical multimodal mode without duplicates'),
  provenanceTiers: z
    .array(z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS))
    .length(LEARN_M4_MICROLAB_PROVENANCE_TIERS.length)
    .refine(arr => new Set(arr).size === arr.length, 'provenanceTiers must contain every canonical provenance tier without duplicates'),
  maintenanceEligibleRungs: z
    .array(z.enum(MAINTENANCE_DRILL_ELIGIBLE_RUNGS))
    .length(MAINTENANCE_DRILL_ELIGIBLE_RUNGS.length)
    .refine(arr => new Set(arr).size === arr.length, 'maintenanceEligibleRungs must contain every eligible mastery rung without duplicates'),
  awardsMastery: z.literal(false),
  rightsWithdrawalFailClosed: z.literal(true),
  standard20Isolated: z.literal(true),
}).strict()

export type MultimodalCapabilityEnvelope = z.infer<typeof multimodalCapabilityEnvelopeSchema>

export function getMultimodalVoidCapabilityEnvelope(): MultimodalCapabilityEnvelope {
  return Object.freeze({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    modes: [...LEARN_M4_MULTIMODAL_MODES],
    provenanceTiers: [...LEARN_M4_MICROLAB_PROVENANCE_TIERS],
    maintenanceEligibleRungs: [...MAINTENANCE_DRILL_ELIGIBLE_RUNGS],
    awardsMastery: false,
    rightsWithdrawalFailClosed: true,
    standard20Isolated: true,
  })
}

// ============================================================================
// Modality 1 — Grounded Milestone Lectures (`audio_milestone_lecture`)
// ============================================================================

export const audioLectureTranscriptSegmentSchema = z.object({
  segmentIndex: z.number().int().min(0).max(AUDIO_MILESTONE_LECTURE_LIMITS.maxTranscriptSegments - 1),
  speaker: z.enum(AUDIO_MILESTONE_SPEAKER_ROLES),
  startSeconds: z.number().int().min(0).max(AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes * 60),
  endSeconds: z.number().int().min(1).max(AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes * 60),
  text: safeTextSchema(1, 1_000),
  citedSourceUrls: z.array(httpsUrlSchema).max(4).optional(),
}).strict().superRefine((segment, ctx) => {
  if (!(segment.endSeconds > segment.startSeconds)) {
    ctx.addIssue({
      code: 'custom',
      path: ['endSeconds'],
      message: 'Transcript segment endSeconds must be strictly greater than startSeconds',
    })
  }
})
export type AudioLectureTranscriptSegment = z.infer<typeof audioLectureTranscriptSegmentSchema>

export const audioMilestoneLectureSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  mode: z.literal('audio_milestone_lecture'),
  lectureId: stableIdSchema,
  subjectId: stableIdSchema,
  milestoneId: stableIdSchema,
  title: safeTextSchema(3, 160),
  summary: safeTextSchema(8, 500),
  conceptIds: z
    .array(stableIdSchema)
    .min(AUDIO_MILESTONE_LECTURE_LIMITS.minConceptIds)
    .max(AUDIO_MILESTONE_LECTURE_LIMITS.maxConceptIds),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  rightsDependent: z.boolean(),
  sourceDependencies: z
    .array(microLabSourceDependencySchema)
    .max(AUDIO_MILESTONE_LECTURE_LIMITS.maxSourceDependencies),
  targetDurationMinutes: z
    .number()
    .int()
    .min(AUDIO_MILESTONE_LECTURE_LIMITS.minDurationMinutes)
    .max(AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes),
  hostFormat: z.literal('two_host_grounded'),
  awardsMastery: z.literal(false),
  audioUrl: httpsUrlSchema.nullable().optional(),
  transcriptSegments: z
    .array(audioLectureTranscriptSegmentSchema)
    .min(AUDIO_MILESTONE_LECTURE_LIMITS.minTranscriptSegments)
    .max(AUDIO_MILESTONE_LECTURE_LIMITS.maxTranscriptSegments),
}).strict().superRefine((lecture, ctx) => {
  validateUniqueStringIds(lecture.conceptIds, 'conceptIds', ctx)
  validateProvenanceAndSourceDependencies(lecture, ctx)

  const maxSeconds = lecture.targetDurationMinutes * 60
  const declaredSourceUrls = new Set(
    lecture.sourceDependencies.map(dep => normalizeCanonicalSourceUrl(dep.canonicalUrl)),
  )

  for (let i = 0; i < lecture.transcriptSegments.length; i++) {
    const segment = lecture.transcriptSegments[i]!
    if (segment.segmentIndex !== i) {
      ctx.addIssue({
        code: 'custom',
        path: ['transcriptSegments', i, 'segmentIndex'],
        message: `Transcript segmentIndex must be sequential (${i}), got ${segment.segmentIndex}`,
      })
    }
    if (segment.endSeconds > maxSeconds) {
      ctx.addIssue({
        code: 'custom',
        path: ['transcriptSegments', i, 'endSeconds'],
        message: `Transcript segment endSeconds (${segment.endSeconds}) exceeds targetDurationMinutes * 60 (${maxSeconds})`,
      })
    }
    if (i > 0 && segment.startSeconds < lecture.transcriptSegments[i - 1]!.startSeconds) {
      ctx.addIssue({
        code: 'custom',
        path: ['transcriptSegments', i, 'startSeconds'],
        message: 'Transcript segments must be ordered by non-decreasing startSeconds',
      })
    }
    if (segment.citedSourceUrls) {
      for (let j = 0; j < segment.citedSourceUrls.length; j++) {
        const cited = normalizeCanonicalSourceUrl(segment.citedSourceUrls[j]!)
        if (!declaredSourceUrls.has(cited)) {
          ctx.addIssue({
            code: 'custom',
            path: ['transcriptSegments', i, 'citedSourceUrls', j],
            message: 'Cited transcript source URL must be declared in sourceDependencies',
          })
        }
      }
    }
  }
})
export type AudioMilestoneLecture = z.infer<typeof audioMilestoneLectureSchema>

export interface PublicMilestoneLecture {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'audio_milestone_lecture'
  readonly lectureId: string
  readonly subjectId: string
  readonly milestoneId: string
  readonly title: string
  readonly summary: string | null
  readonly conceptIds: readonly string[]
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly rightsDependent: boolean
  readonly targetDurationMinutes: number
  readonly hostFormat: AudioMilestoneHostFormat
  readonly awardsMastery: false
  readonly availability: MultimodalAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly audioUrl: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
  readonly transcriptSegments: readonly AudioLectureTranscriptSegment[]
  readonly accessibleTranscriptText: string | null
}

export function validateAudioMilestoneLecture(input: unknown): AudioMilestoneLecture {
  assertMultimodalStandard20Clean(input, 'Audio milestone lecture')
  const parsed = audioMilestoneLectureSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid audio_milestone_lecture brief: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertMultimodalStandard20Clean(parsed.data, 'Validated audio milestone lecture')
  return parsed.data
}

export function projectPublicMilestoneLecture(
  lectureInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicMilestoneLecture {
  const lecture = validateAudioMilestoneLecture(lectureInput)
  const extraUrls = lecture.audioUrl ? [lecture.audioUrl] : undefined
  const withdrawnSourceCount = countWithdrawnSourceDependencies(
    lecture.sourceDependencies,
    withdrawnCanonicalUrls,
    extraUrls,
  )
  const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[lecture.provenanceTier]

  if (withdrawnSourceCount > 0) {
    const suppressed: PublicMilestoneLecture = {
      contractVersion: lecture.contractVersion,
      mode: 'audio_milestone_lecture',
      lectureId: lecture.lectureId,
      subjectId: lecture.subjectId,
      milestoneId: lecture.milestoneId,
      title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture,
      summary: null,
      conceptIds: [...lecture.conceptIds],
      provenanceTier: lecture.provenanceTier,
      provenanceLabel,
      rightsDependent: lecture.rightsDependent,
      targetDurationMinutes: lecture.targetDurationMinutes,
      hostFormat: lecture.hostFormat,
      awardsMastery: false,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount,
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture,
      audioUrl: null,
      sourceDependencies: [],
      transcriptSegments: [],
      accessibleTranscriptText: null,
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed public milestone lecture')
    return suppressed
  }

  const transcriptSegments = lecture.transcriptSegments.map(seg => ({
    segmentIndex: seg.segmentIndex,
    speaker: seg.speaker,
    startSeconds: seg.startSeconds,
    endSeconds: seg.endSeconds,
    text: seg.text,
    ...(seg.citedSourceUrls ? { citedSourceUrls: [...seg.citedSourceUrls] } : {}),
  }))

  const accessibleTranscriptText = transcriptSegments
    .map(seg => `[${seg.startSeconds}s-${seg.endSeconds}s] ${seg.speaker}: ${seg.text}`)
    .join('\n')

  const projected: PublicMilestoneLecture = {
    contractVersion: lecture.contractVersion,
    mode: 'audio_milestone_lecture',
    lectureId: lecture.lectureId,
    subjectId: lecture.subjectId,
    milestoneId: lecture.milestoneId,
    title: lecture.title,
    summary: lecture.summary,
    conceptIds: [...lecture.conceptIds],
    provenanceTier: lecture.provenanceTier,
    provenanceLabel,
    rightsDependent: lecture.rightsDependent,
    targetDurationMinutes: lecture.targetDurationMinutes,
    hostFormat: lecture.hostFormat,
    awardsMastery: false,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    audioUrl: lecture.audioUrl ?? null,
    sourceDependencies: lecture.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
    transcriptSegments,
    accessibleTranscriptText,
  }

  assertMultimodalStandard20Clean(projected, 'Public milestone lecture projection')
  return projected
}

export interface AudioMilestoneQuotaInput {
  readonly entitlement?: M3BillingEntitlementSnapshot | null
  readonly requestedDurationMinutes: number
  readonly studioIncludedMinutesLimit?: number
  readonly studioMinutesUsedThisPeriod?: number
  readonly mediaPackRemainingMinutes?: number
}

export interface AudioMilestoneQuotaResult {
  readonly allowed: boolean
  readonly reason: AudioMilestoneQuotaReason
  readonly effectiveTier: M3BillingPlanTier
  readonly fundingSource: AudioMilestoneFundingSource
  readonly requestedDurationMinutes: number
  readonly remainingStudioMinutes: number
  readonly remainingMediaPackMinutes: number
  readonly remainingStudioMinutesAfter: number
  readonly remainingMediaPackMinutesAfter: number
  readonly upgradeRequired: boolean
}

function isValidQuotaNonNegativeInt(value: unknown, ceiling: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= ceiling
}

const PAID_ACTIVE_SUBSCRIPTION_STATUSES: ReadonlySet<M3BillingSubscriptionStatus> = new Set([
  'active',
  'trialing',
  'canceled_at_period_end',
])

const PAID_ACTIVE_EFFECTIVE_REASONS: ReadonlySet<M3BillingEffectiveReason> = new Set([
  'paid_active',
  'paid_trialing',
  'canceled_at_period_end_grace',
])

function isConsistentBillingEntitlementSnapshot(entitlement: M3BillingEntitlementSnapshot): boolean {
  const parsed = m3BillingEntitlementSnapshotSchema.safeParse(entitlement)
  if (!parsed.success) return false

  const snapshot = parsed.data
  if (!isM3BillingPlanTier(snapshot.effectiveTier) || !isM3BillingSubscriptionStatus(snapshot.subscriptionStatus)) {
    return false
  }

  const canonicalPlan = M3_BILLING_PLAN_CATALOG[snapshot.effectiveTier]
  if (
    snapshot.audioOverviewsAllowed !== canonicalPlan.audioOverviewsAllowed
    || snapshot.managedFrontierReasoningAllowed !== canonicalPlan.managedFrontierReasoningAllowed
    || snapshot.oralDefensePacksAllowed !== canonicalPlan.oralDefensePacksAllowed
  ) {
    return false
  }

  if (snapshot.effectiveTier === 'free') {
    if (snapshot.isPaidActive || snapshot.audioOverviewsAllowed) {
      return false
    }
    if (PAID_ACTIVE_EFFECTIVE_REASONS.has(snapshot.reason)) {
      return false
    }
    return true
  }

  // Paid tiers (`harness_pro` | `studio`) MUST carry an active/grace subscriptionStatus and matching flags/reason.
  if (!snapshot.isPaidActive || !PAID_ACTIVE_SUBSCRIPTION_STATUSES.has(snapshot.subscriptionStatus)) {
    return false
  }
  if (snapshot.subscriptionStatus === 'active') {
    if (snapshot.reason !== 'paid_active' || snapshot.cancelAtPeriodEnd) return false
  }
  else if (snapshot.subscriptionStatus === 'trialing') {
    if (snapshot.reason !== 'paid_trialing' || snapshot.cancelAtPeriodEnd) return false
  }
  else {
    // `canceled_at_period_end`
    if (snapshot.reason !== 'canceled_at_period_end_grace' || !snapshot.cancelAtPeriodEnd || snapshot.currentPeriodEndAt === null) {
      return false
    }
  }

  if (snapshot.currentPeriodEndAt !== null && snapshot.evaluatedAt >= snapshot.currentPeriodEndAt) {
    return false
  }

  return true
}

/**
 * Deterministic fail-closed quota evaluator for Grounded Milestone Lectures,
 * integrated with `shared/learn-m3-billing.ts` tiers (`free`, `harness_pro`, `studio`)
 * and explicit metered media pack credit balances.
 */
export function evaluateAudioMilestoneQuota(
  input?: AudioMilestoneQuotaInput | null,
): AudioMilestoneQuotaResult {
  const invalidResult = (
    effectiveTier: M3BillingPlanTier = 'free',
    reason: AudioMilestoneQuotaReason = 'invalid_quota_input',
    requestedDurationMinutes = 0,
  ): AudioMilestoneQuotaResult => Object.freeze({
    allowed: false,
    reason,
    effectiveTier,
    fundingSource: 'none',
    requestedDurationMinutes,
    remainingStudioMinutes: 0,
    remainingMediaPackMinutes: 0,
    remainingStudioMinutesAfter: 0,
    remainingMediaPackMinutesAfter: 0,
    upgradeRequired: false,
  })

  if (!input || typeof input !== 'object') {
    return invalidResult()
  }

  const entitlement = input.entitlement
  if (
    !entitlement
    || typeof entitlement !== 'object'
    || Array.isArray(entitlement)
    || !isM3BillingPlanTier(entitlement.effectiveTier)
  ) {
    return invalidResult('free', 'invalid_quota_input')
  }

  const effectiveTier = entitlement.effectiveTier
  if (!isConsistentBillingEntitlementSnapshot(entitlement)) {
    return invalidResult(effectiveTier, 'invalid_quota_input')
  }

  const canonicalPlan = M3_BILLING_PLAN_CATALOG[effectiveTier]

  const requested = input.requestedDurationMinutes
  if (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested <= 0) {
    return invalidResult(effectiveTier, 'invalid_quota_input')
  }

  if (
    requested < AUDIO_MILESTONE_LECTURE_LIMITS.minDurationMinutes
    || requested > AUDIO_MILESTONE_LECTURE_LIMITS.maxDurationMinutes
  ) {
    return invalidResult(effectiveTier, 'duration_out_of_bounds', requested)
  }

  const studioIncludedLimit = input.studioIncludedMinutesLimit === undefined
    ? AUDIO_MILESTONE_LECTURE_LIMITS.studioMonthlyIncludedMinutes
    : input.studioIncludedMinutesLimit
  const studioMinutesUsed = input.studioMinutesUsedThisPeriod === undefined
    ? 0
    : input.studioMinutesUsedThisPeriod
  const mediaPackRemaining = input.mediaPackRemainingMinutes === undefined
    ? 0
    : input.mediaPackRemainingMinutes

  if (
    !isValidQuotaNonNegativeInt(studioIncludedLimit, AUDIO_MILESTONE_LECTURE_LIMITS.maxMediaPackBalanceMinutes)
    || !isValidQuotaNonNegativeInt(studioMinutesUsed, AUDIO_MILESTONE_LECTURE_LIMITS.maxMediaPackBalanceMinutes)
    || !isValidQuotaNonNegativeInt(mediaPackRemaining, AUDIO_MILESTONE_LECTURE_LIMITS.maxMediaPackBalanceMinutes)
  ) {
    return invalidResult(effectiveTier, 'invalid_quota_input', requested)
  }

  const studioCapability = evaluateStudioCapabilityAccess({
    entitlement,
    capability: 'audio_overviews',
  })
  const hasActiveStudioAudioAccess = studioCapability.allowed
    && canonicalPlan.audioOverviewsAllowed
    && entitlement.isPaidActive
    && entitlement.audioOverviewsAllowed

  const remainingStudioMinutes = hasActiveStudioAudioAccess
    ? Math.max(0, studioIncludedLimit - studioMinutesUsed)
    : 0

  if (hasActiveStudioAudioAccess && requested <= remainingStudioMinutes) {
    return Object.freeze({
      allowed: true,
      reason: 'allowed_studio_included',
      effectiveTier,
      fundingSource: 'studio_included',
      requestedDurationMinutes: requested,
      remainingStudioMinutes,
      remainingMediaPackMinutes: mediaPackRemaining,
      remainingStudioMinutesAfter: remainingStudioMinutes - requested,
      remainingMediaPackMinutesAfter: mediaPackRemaining,
      upgradeRequired: false,
    })
  }

  if (mediaPackRemaining >= requested) {
    return Object.freeze({
      allowed: true,
      reason: 'allowed_media_pack_credits',
      effectiveTier,
      fundingSource: 'media_pack_credits',
      requestedDurationMinutes: requested,
      remainingStudioMinutes,
      remainingMediaPackMinutes: mediaPackRemaining,
      remainingStudioMinutesAfter: remainingStudioMinutes,
      remainingMediaPackMinutesAfter: mediaPackRemaining - requested,
      upgradeRequired: false,
    })
  }

  if (!hasActiveStudioAudioAccess && mediaPackRemaining === 0) {
    return Object.freeze({
      allowed: false,
      reason: 'studio_or_media_pack_required',
      effectiveTier,
      fundingSource: 'none',
      requestedDurationMinutes: requested,
      remainingStudioMinutes: 0,
      remainingMediaPackMinutes: 0,
      remainingStudioMinutesAfter: 0,
      remainingMediaPackMinutesAfter: 0,
      upgradeRequired: true,
    })
  }

  return Object.freeze({
    allowed: false,
    reason: 'insufficient_media_minutes',
    effectiveTier,
    fundingSource: 'none',
    requestedDurationMinutes: requested,
    remainingStudioMinutes,
    remainingMediaPackMinutes: mediaPackRemaining,
    remainingStudioMinutesAfter: remainingStudioMinutes,
    remainingMediaPackMinutesAfter: mediaPackRemaining,
    upgradeRequired: !hasActiveStudioAudioAccess,
  })
}

// ============================================================================
// Modality 2 — Oral Teach-Back & Speaking Protocol (`oral_teach_back` / `SPEAK`)
// ============================================================================

export const oralTeachBackPromptSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  mode: z.literal('oral_teach_back'),
  protocolCode: z.literal(ORAL_TEACH_BACK_PROTOCOL_CODE),
  promptId: stableIdSchema,
  conceptId: stableIdSchema,
  title: safeTextSchema(3, 160),
  prompt: safeTextSchema(12, 800),
  targetDurationSeconds: z
    .number()
    .int()
    .min(ORAL_TEACH_BACK_LIMITS.minDurationSeconds)
    .max(ORAL_TEACH_BACK_LIMITS.maxDurationSeconds),
  supportsTranscriptFallback: z.literal(true),
  awardsMastery: z.literal(false),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  rightsDependent: z.boolean(),
  sourceDependencies: z
    .array(microLabSourceDependencySchema)
    .max(ORAL_TEACH_BACK_LIMITS.maxSourceDependencies),
}).strict().superRefine((prompt, ctx) => {
  validateProvenanceAndSourceDependencies(prompt, ctx)
})
export type OralTeachBackPrompt = z.infer<typeof oralTeachBackPromptSchema>

export const oralTeachBackFeedbackSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  mode: z.literal('oral_teach_back'),
  protocolCode: z.literal(ORAL_TEACH_BACK_PROTOCOL_CODE),
  feedbackId: stableIdSchema,
  promptId: stableIdSchema,
  conceptId: stableIdSchema,
  intelligibilityBand: z.enum(ORAL_TEACH_BACK_INTELLIGIBILITY_BANDS),
  organizationBand: z.enum(ORAL_TEACH_BACK_ORGANIZATION_BANDS),
  conceptCoverageNotes: z
    .array(safeTextSchema(4, 300))
    .min(1)
    .max(ORAL_TEACH_BACK_LIMITS.maxCoverageNotes),
  followUpPrompt: safeTextSchema(8, 400),
  transcriptExcerpt: safeTextSchema(1, 1_200),
  awardsMastery: z.literal(false),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  rightsDependent: z.boolean(),
  sourceDependencies: z
    .array(microLabSourceDependencySchema)
    .max(ORAL_TEACH_BACK_LIMITS.maxSourceDependencies),
}).strict().superRefine((feedback, ctx) => {
  validateProvenanceAndSourceDependencies(feedback, ctx)
})
export type OralTeachBackFeedback = z.infer<typeof oralTeachBackFeedbackSchema>

export interface PublicOralTeachBackPrompt {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'oral_teach_back'
  readonly protocolCode: typeof ORAL_TEACH_BACK_PROTOCOL_CODE
  readonly promptId: string
  readonly conceptId: string
  readonly title: string
  readonly prompt: string | null
  readonly targetDurationSeconds: number
  readonly supportsTranscriptFallback: true
  readonly awardsMastery: false
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly rightsDependent: boolean
  readonly availability: MultimodalAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
}

export interface PublicOralTeachBackFeedback {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'oral_teach_back'
  readonly protocolCode: typeof ORAL_TEACH_BACK_PROTOCOL_CODE
  readonly feedbackId: string
  readonly promptId: string
  readonly conceptId: string
  readonly intelligibilityBand: OralTeachBackIntelligibilityBand | null
  readonly organizationBand: OralTeachBackOrganizationBand | null
  readonly conceptCoverageNotes: readonly string[]
  readonly followUpPrompt: string | null
  readonly transcriptExcerpt: string | null
  readonly awardsMastery: false
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly rightsDependent: boolean
  readonly availability: MultimodalAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
}

export function validateOralTeachBackPrompt(input: unknown): OralTeachBackPrompt {
  assertMultimodalStandard20Clean(input, 'Oral teach-back prompt')
  const parsed = oralTeachBackPromptSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid oral_teach_back prompt: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertMultimodalStandard20Clean(parsed.data, 'Validated oral teach-back prompt')
  return parsed.data
}

export function validateOralTeachBackFeedback(input: unknown): OralTeachBackFeedback {
  assertMultimodalStandard20Clean(input, 'Oral teach-back feedback')
  const parsed = oralTeachBackFeedbackSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid oral_teach_back feedback: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertMultimodalStandard20Clean(parsed.data, 'Validated oral teach-back feedback')
  return parsed.data
}

export function projectPublicOralTeachBackPrompt(
  promptInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicOralTeachBackPrompt {
  const prompt = validateOralTeachBackPrompt(promptInput)
  const withdrawnSourceCount = countWithdrawnSourceDependencies(
    prompt.sourceDependencies,
    withdrawnCanonicalUrls,
  )
  const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[prompt.provenanceTier]

  if (withdrawnSourceCount > 0) {
    const suppressed: PublicOralTeachBackPrompt = {
      contractVersion: prompt.contractVersion,
      mode: 'oral_teach_back',
      protocolCode: ORAL_TEACH_BACK_PROTOCOL_CODE,
      promptId: prompt.promptId,
      conceptId: prompt.conceptId,
      title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back,
      prompt: null,
      targetDurationSeconds: prompt.targetDurationSeconds,
      supportsTranscriptFallback: true,
      awardsMastery: false,
      provenanceTier: prompt.provenanceTier,
      provenanceLabel,
      rightsDependent: prompt.rightsDependent,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount,
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
      sourceDependencies: [],
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed oral teach-back prompt')
    return suppressed
  }

  const projected: PublicOralTeachBackPrompt = {
    contractVersion: prompt.contractVersion,
    mode: 'oral_teach_back',
    protocolCode: ORAL_TEACH_BACK_PROTOCOL_CODE,
    promptId: prompt.promptId,
    conceptId: prompt.conceptId,
    title: prompt.title,
    prompt: prompt.prompt,
    targetDurationSeconds: prompt.targetDurationSeconds,
    supportsTranscriptFallback: true,
    awardsMastery: false,
    provenanceTier: prompt.provenanceTier,
    provenanceLabel,
    rightsDependent: prompt.rightsDependent,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: prompt.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
  }

  assertMultimodalStandard20Clean(projected, 'Public oral teach-back prompt')
  return projected
}

export function projectPublicOralTeachBackFeedback(
  feedbackInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicOralTeachBackFeedback {
  const feedback = validateOralTeachBackFeedback(feedbackInput)
  const withdrawnSourceCount = countWithdrawnSourceDependencies(
    feedback.sourceDependencies,
    withdrawnCanonicalUrls,
  )
  const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[feedback.provenanceTier]

  if (withdrawnSourceCount > 0) {
    const suppressed: PublicOralTeachBackFeedback = {
      contractVersion: feedback.contractVersion,
      mode: 'oral_teach_back',
      protocolCode: ORAL_TEACH_BACK_PROTOCOL_CODE,
      feedbackId: feedback.feedbackId,
      promptId: feedback.promptId,
      conceptId: feedback.conceptId,
      intelligibilityBand: null,
      organizationBand: null,
      conceptCoverageNotes: [],
      followUpPrompt: null,
      transcriptExcerpt: null,
      awardsMastery: false,
      provenanceTier: feedback.provenanceTier,
      provenanceLabel,
      rightsDependent: feedback.rightsDependent,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount,
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back,
      sourceDependencies: [],
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed oral teach-back feedback')
    return suppressed
  }

  const projected: PublicOralTeachBackFeedback = {
    contractVersion: feedback.contractVersion,
    mode: 'oral_teach_back',
    protocolCode: ORAL_TEACH_BACK_PROTOCOL_CODE,
    feedbackId: feedback.feedbackId,
    promptId: feedback.promptId,
    conceptId: feedback.conceptId,
    intelligibilityBand: feedback.intelligibilityBand,
    organizationBand: feedback.organizationBand,
    conceptCoverageNotes: [...feedback.conceptCoverageNotes],
    followUpPrompt: feedback.followUpPrompt,
    transcriptExcerpt: feedback.transcriptExcerpt,
    awardsMastery: false,
    provenanceTier: feedback.provenanceTier,
    provenanceLabel,
    rightsDependent: feedback.rightsDependent,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: feedback.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
  }

  assertMultimodalStandard20Clean(projected, 'Public oral teach-back feedback')
  return projected
}

// ============================================================================
// Modality 3 — Maintenance Drills (`maintenance_drill`)
// ============================================================================

const ELIGIBLE_MASTERY_RUNG_SET: ReadonlySet<string> = new Set(MAINTENANCE_DRILL_ELIGIBLE_RUNGS)

export interface MaintenanceDrillEligibilityInput {
  readonly masteryRung: string | null | undefined
  readonly evidenceAvailability?: string | null
  readonly isWithdrawn?: boolean
  readonly isSuppressed?: boolean
  readonly sourceDependencies?: readonly MicroLabSourceDependency[]
}

export function isMasteryRungEligibleForMaintenanceDrill(
  rung: unknown,
): rung is MaintenanceDrillEligibleRung {
  return typeof rung === 'string' && ELIGIBLE_MASTERY_RUNG_SET.has(rung)
}

/**
 * Strict Phase E Mastery Ladder eligibility gate:
 * ONLY concepts on canonical Phase E rung `'independent'` or `'retained'`
 * with `'available'` evidence and zero withdrawn/suppressed dependencies are
 * eligible for SM-2 Maintenance Drills.
 */
export function isConceptEligibleForMaintenanceDrill(
  input: MaintenanceDrillEligibilityInput | string | null | undefined,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): boolean {
  if (typeof input === 'string') {
    return isMasteryRungEligibleForMaintenanceDrill(input)
  }
  if (!input || typeof input !== 'object') return false
  if (!isMasteryRungEligibleForMaintenanceDrill(input.masteryRung)) return false
  if (input.isWithdrawn === true || input.isSuppressed === true) return false
  if (input.evidenceAvailability !== 'available') {
    return false
  }
  if (input.sourceDependencies) {
    for (const dep of input.sourceDependencies) {
      if (!dep || typeof dep.canonicalUrl !== 'string' || !isValidMicroLabHttpsUrl(dep.canonicalUrl)) {
        return false
      }
    }
    if (countWithdrawnSourceDependencies(input.sourceDependencies, withdrawnCanonicalUrls) > 0) {
      return false
    }
  }
  return true
}

export const maintenanceDrillCandidateSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  mode: z.literal('maintenance_drill'),
  cardId: stableIdSchema,
  conceptId: stableIdSchema,
  masteryRung: z.string().min(1).max(64).refine(isSafeMicroLabText, 'masteryRung contains prohibited content'),
  evidenceAvailability: z.enum([
    'available',
    'stale',
    'evidence_unavailable',
    'inventory_unavailable',
    'reconciliation_pending',
    'source_withdrawn_suppressed',
  ]),
  prompt: safeTextSchema(4, 600),
  estimatedSeconds: z
    .number()
    .int()
    .min(MAINTENANCE_DRILL_LIMITS.minCardEstimatedSeconds)
    .max(MAINTENANCE_DRILL_LIMITS.maxCardEstimatedSeconds),
  dueAtMs: safeNonNegativeIntSchema(),
  stabilityDays: finiteNumberSchema(0, MAINTENANCE_DRILL_LIMITS.maxIntervalDays),
  easeFactor: finiteNumberSchema(
    MAINTENANCE_DRILL_LIMITS.minEaseFactor,
    MAINTENANCE_DRILL_LIMITS.maxEaseFactor,
  ),
  repetitions: safeNonNegativeIntSchema(MAINTENANCE_DRILL_LIMITS.maxRepetitions),
  intervalDays: safeNonNegativeIntSchema(MAINTENANCE_DRILL_LIMITS.maxIntervalDays),
  isWithdrawn: z.boolean().optional(),
  isSuppressed: z.boolean().optional(),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  rightsDependent: z.boolean(),
  sourceDependencies: z
    .array(microLabSourceDependencySchema)
    .max(MAINTENANCE_DRILL_LIMITS.maxSourceDependencies),
  awardsMastery: z.literal(false),
}).strict().superRefine((card, ctx) => {
  validateProvenanceAndSourceDependencies(card, ctx)
})
export type MaintenanceDrillCandidate = z.infer<typeof maintenanceDrillCandidateSchema>

export interface PublicMaintenanceDrillCard {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'maintenance_drill'
  readonly cardId: string
  readonly conceptId: string
  readonly masteryRung: MaintenanceDrillEligibleRung
  readonly prompt: string | null
  readonly estimatedSeconds: number
  readonly dueAtMs: number
  readonly isOverdue: boolean
  readonly stabilityDays: number
  readonly easeFactor: number
  readonly repetitions: number
  readonly intervalDays: number
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly rightsDependent: boolean
  readonly awardsMastery: false
  readonly availability: MultimodalAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
}

export interface MaintenanceDrillExclusion {
  readonly cardId: string
  readonly conceptId: string
  readonly reason: MaintenanceDrillExclusionReason
}

export interface SelectMaintenanceDrillQueueOptions {
  readonly nowMs: number
  readonly maxDurationSeconds?: number
  readonly maxCards?: number
  readonly onlyDue?: boolean
  readonly withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>
}

export interface MaintenanceDrillQueueResult {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'maintenance_drill'
  readonly awardsMastery: false
  readonly evaluatedAtMs: number
  readonly maxDurationSeconds: number
  readonly maxCards: number
  readonly totalEstimatedSeconds: number
  readonly selectedCards: readonly PublicMaintenanceDrillCard[]
  readonly excludedCount: number
  readonly excludedReasons: readonly MaintenanceDrillExclusion[]
}

export function validateMaintenanceDrillCandidate(input: unknown): MaintenanceDrillCandidate {
  assertMultimodalStandard20Clean(input, 'Maintenance drill candidate')
  const parsed = maintenanceDrillCandidateSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid maintenance_drill candidate: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertMultimodalStandard20Clean(parsed.data, 'Validated maintenance drill candidate')
  return parsed.data
}

/**
 * Projects a single maintenance drill card fail-closed.
 * Throws `LearnInputValidationError` if the card's mastery rung is ineligible
 * (not `'independent'` or `'retained'`), and suppresses prompt/source data
 * whenever any backing source URL is withdrawn.
 */
export function projectPublicMaintenanceDrillCard(
  cardInput: unknown,
  options: {
    readonly nowMs?: number
    readonly withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>
  } = {},
): PublicMaintenanceDrillCard {
  const card = validateMaintenanceDrillCandidate(cardInput)
  if (!isMasteryRungEligibleForMaintenanceDrill(card.masteryRung)) {
    throw new LearnInputValidationError(
      `Concept "${card.conceptId}" on mastery rung "${card.masteryRung}" is not eligible for maintenance drills`,
    )
  }

  const nowMs = options.nowMs === undefined ? 0 : options.nowMs
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new LearnInputValidationError('nowMs must be a non-negative finite safe integer')
  }

  const withdrawnSourceCount = countWithdrawnSourceDependencies(
    card.sourceDependencies,
    options.withdrawnCanonicalUrls,
  )
  const isEvidenceWithdrawn = card.evidenceAvailability === 'source_withdrawn_suppressed'
  const isSuppressed = withdrawnSourceCount > 0
    || card.isWithdrawn === true
    || card.isSuppressed === true
    || isEvidenceWithdrawn
  const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[card.provenanceTier]

  if (isSuppressed) {
    const suppressed: PublicMaintenanceDrillCard = {
      contractVersion: card.contractVersion,
      mode: 'maintenance_drill',
      cardId: card.cardId,
      conceptId: card.conceptId,
      masteryRung: card.masteryRung,
      prompt: null,
      estimatedSeconds: card.estimatedSeconds,
      dueAtMs: card.dueAtMs,
      isOverdue: card.dueAtMs <= nowMs,
      stabilityDays: card.stabilityDays,
      easeFactor: card.easeFactor,
      repetitions: card.repetitions,
      intervalDays: card.intervalDays,
      provenanceTier: card.provenanceTier,
      provenanceLabel,
      rightsDependent: card.rightsDependent,
      awardsMastery: false,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount: Math.max(
        withdrawnSourceCount,
        card.isWithdrawn || card.isSuppressed || isEvidenceWithdrawn ? 1 : 0,
      ),
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.maintenance_drill,
      sourceDependencies: [],
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed maintenance drill card')
    return suppressed
  }

  if (card.evidenceAvailability !== 'available') {
    throw new LearnInputValidationError(
      `Maintenance drill card "${card.cardId}" cannot be projected while evidenceAvailability is "${card.evidenceAvailability}"`,
    )
  }

  const projected: PublicMaintenanceDrillCard = {
    contractVersion: card.contractVersion,
    mode: 'maintenance_drill',
    cardId: card.cardId,
    conceptId: card.conceptId,
    masteryRung: card.masteryRung,
    prompt: card.prompt,
    estimatedSeconds: card.estimatedSeconds,
    dueAtMs: card.dueAtMs,
    isOverdue: card.dueAtMs <= nowMs,
    stabilityDays: card.stabilityDays,
    easeFactor: card.easeFactor,
    repetitions: card.repetitions,
    intervalDays: card.intervalDays,
    provenanceTier: card.provenanceTier,
    provenanceLabel,
    rightsDependent: card.rightsDependent,
    awardsMastery: false,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: card.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
  }

  assertMultimodalStandard20Clean(projected, 'Public maintenance drill card')
  return projected
}

/**
 * Pure deterministic 5-minute maintenance drill queue selector:
 * 1. Validates every candidate against strict Zod + Learn Standard `#20`.
 * 2. Excludes ineligible rungs, withdrawn/suppressed concepts, unavailable
 *    evidence, and (when `onlyDue: true`) not-yet-due cards.
 * 3. Orders deterministically by:
 *    - `dueAtMs` ascending (most overdue first)
 *    - `stabilityDays` ascending (lower stability first)
 *    - `easeFactor` ascending (lower ease first)
 *    - `conceptId` binary lexical ascending
 *    - `cardId` binary lexical ascending
 * 4. Caps total duration cleanly (`<= maxDurationSeconds <= 300s`) and card
 *    count (`<= maxCards`), guaranteeing zero unmastered concepts leak.
 */
export function selectMaintenanceDrillQueue(
  candidatesInput: readonly unknown[],
  options: SelectMaintenanceDrillQueueOptions,
): MaintenanceDrillQueueResult {
  if (!Array.isArray(candidatesInput)) {
    throw new LearnInputValidationError('candidatesInput must be an array')
  }
  if (!options || typeof options !== 'object') {
    throw new LearnInputValidationError('selectMaintenanceDrillQueue options are required')
  }
  if (typeof options.nowMs !== 'number' || !Number.isSafeInteger(options.nowMs) || options.nowMs < 0) {
    throw new LearnInputValidationError('options.nowMs must be a non-negative finite safe integer')
  }

  const maxDurationSeconds = options.maxDurationSeconds === undefined
    ? MAINTENANCE_DRILL_LIMITS.defaultMaxDurationSeconds
    : options.maxDurationSeconds
  if (
    typeof maxDurationSeconds !== 'number'
    || !Number.isSafeInteger(maxDurationSeconds)
    || maxDurationSeconds < MAINTENANCE_DRILL_LIMITS.minCardEstimatedSeconds
    || maxDurationSeconds > MAINTENANCE_DRILL_LIMITS.hardMaxDurationSeconds
  ) {
    throw new LearnInputValidationError(
      `options.maxDurationSeconds must be a finite integer between ${MAINTENANCE_DRILL_LIMITS.minCardEstimatedSeconds} and ${MAINTENANCE_DRILL_LIMITS.hardMaxDurationSeconds}`,
    )
  }

  const maxCards = options.maxCards === undefined
    ? MAINTENANCE_DRILL_LIMITS.defaultMaxCards
    : options.maxCards
  if (
    typeof maxCards !== 'number'
    || !Number.isSafeInteger(maxCards)
    || maxCards < 1
    || maxCards > MAINTENANCE_DRILL_LIMITS.maxAllowedCards
  ) {
    throw new LearnInputValidationError(
      `options.maxCards must be a finite integer between 1 and ${MAINTENANCE_DRILL_LIMITS.maxAllowedCards}`,
    )
  }

  const onlyDue = options.onlyDue === true
  const withdrawnIndex = buildWithdrawnCanonicalUrlIndex(options.withdrawnCanonicalUrls)

  const seenCardIds = new Set<string>()
  const eligible: MaintenanceDrillCandidate[] = []
  const excludedReasons: MaintenanceDrillExclusion[] = []

  for (const rawCandidate of candidatesInput) {
    const candidate = validateMaintenanceDrillCandidate(rawCandidate)
    if (seenCardIds.has(candidate.cardId)) {
      throw new LearnInputValidationError(`Duplicate maintenance drill cardId "${candidate.cardId}"`)
    }
    seenCardIds.add(candidate.cardId)

    if (!isMasteryRungEligibleForMaintenanceDrill(candidate.masteryRung)) {
      excludedReasons.push({
        cardId: candidate.cardId,
        conceptId: candidate.conceptId,
        reason: 'ineligible_mastery_rung',
      })
      continue
    }

    const hasWithdrawnSource = candidate.sourceDependencies.some(dep =>
      isCanonicalSourceUrlWithdrawn(dep.canonicalUrl, withdrawnIndex),
    )
    if (
      candidate.isWithdrawn === true
      || candidate.isSuppressed === true
      || candidate.evidenceAvailability === 'source_withdrawn_suppressed'
      || hasWithdrawnSource
    ) {
      excludedReasons.push({
        cardId: candidate.cardId,
        conceptId: candidate.conceptId,
        reason: 'source_withdrawn_suppressed',
      })
      continue
    }

    if (candidate.evidenceAvailability !== 'available') {
      excludedReasons.push({
        cardId: candidate.cardId,
        conceptId: candidate.conceptId,
        reason: 'evidence_unavailable',
      })
      continue
    }

    if (onlyDue && candidate.dueAtMs > options.nowMs) {
      excludedReasons.push({
        cardId: candidate.cardId,
        conceptId: candidate.conceptId,
        reason: 'not_yet_due',
      })
      continue
    }

    eligible.push(candidate)
  }

  eligible.sort((left, right) => {
    const dueDelta = left.dueAtMs - right.dueAtMs
    if (dueDelta !== 0) return dueDelta
    const stabilityDelta = left.stabilityDays - right.stabilityDays
    if (stabilityDelta !== 0) return stabilityDelta
    const easeDelta = left.easeFactor - right.easeFactor
    if (easeDelta !== 0) return easeDelta
    const conceptDelta = compareStringsBinary(left.conceptId, right.conceptId)
    if (conceptDelta !== 0) return conceptDelta
    return compareStringsBinary(left.cardId, right.cardId)
  })

  const selectedCards: PublicMaintenanceDrillCard[] = []
  let totalEstimatedSeconds = 0

  for (const candidate of eligible) {
    if (selectedCards.length >= maxCards) {
      excludedReasons.push({
        cardId: candidate.cardId,
        conceptId: candidate.conceptId,
        reason: 'card_cap_exceeded',
      })
      continue
    }
    if (totalEstimatedSeconds + candidate.estimatedSeconds > maxDurationSeconds) {
      excludedReasons.push({
        cardId: candidate.cardId,
        conceptId: candidate.conceptId,
        reason: 'duration_cap_exceeded',
      })
      continue
    }
    const projected = projectPublicMaintenanceDrillCard(candidate, {
      nowMs: options.nowMs,
      withdrawnCanonicalUrls: options.withdrawnCanonicalUrls,
    })
    selectedCards.push(projected)
    totalEstimatedSeconds += candidate.estimatedSeconds
  }

  const result: MaintenanceDrillQueueResult = Object.freeze({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'maintenance_drill',
    awardsMastery: false,
    evaluatedAtMs: options.nowMs,
    maxDurationSeconds,
    maxCards,
    totalEstimatedSeconds,
    selectedCards: Object.freeze(selectedCards),
    excludedCount: excludedReasons.length,
    excludedReasons: Object.freeze(excludedReasons),
  })

  assertMultimodalStandard20Clean(result, 'Maintenance drill queue')
  return result
}

export interface MaintenanceDrillSm2Input {
  readonly quality: number
  readonly repetitions: number
  readonly intervalDays: number
  readonly easeFactor: number
  readonly reviewedAtMs: number
  readonly masteryRung?: string
}

export interface MaintenanceDrillSm2Result {
  readonly quality: 0 | 1 | 2 | 3 | 4 | 5
  readonly repetitions: number
  readonly intervalDays: number
  readonly easeFactor: number
  readonly stabilityDays: number
  readonly nextDueAtMs: number
  readonly lapsed: boolean
  readonly awardsMastery: false
}

/**
 * Pure bounded SM-2 scheduling helper for Maintenance Drills.
 * Rejects `NaN`, `Infinity`, `-Infinity`, negative or fractional intervals,
 * out-of-range quality/ease values, and ineligible mastery rungs fail-closed.
 */
export function computeMaintenanceDrillNextReview(
  input: MaintenanceDrillSm2Input,
): MaintenanceDrillSm2Result {
  if (!isPlainObject(input)) {
    throw new LearnInputValidationError('SM-2 review input must be a plain object')
  }

  if (input.masteryRung !== undefined && !isMasteryRungEligibleForMaintenanceDrill(input.masteryRung)) {
    throw new LearnInputValidationError(
      `SM-2 maintenance scheduling rejected ineligible mastery rung "${String(input.masteryRung)}"`,
    )
  }

  const { quality, repetitions, intervalDays, easeFactor, reviewedAtMs } = input

  if (
    typeof quality !== 'number'
    || !Number.isSafeInteger(quality)
    || quality < MAINTENANCE_DRILL_LIMITS.minSm2Quality
    || quality > MAINTENANCE_DRILL_LIMITS.maxSm2Quality
  ) {
    throw new LearnInputValidationError('SM-2 quality must be a finite integer between 0 and 5')
  }

  if (
    typeof repetitions !== 'number'
    || !Number.isSafeInteger(repetitions)
    || repetitions < 0
    || repetitions > MAINTENANCE_DRILL_LIMITS.maxRepetitions
  ) {
    throw new LearnInputValidationError(
      `SM-2 repetitions must be a finite integer between 0 and ${MAINTENANCE_DRILL_LIMITS.maxRepetitions}`,
    )
  }

  if (
    typeof intervalDays !== 'number'
    || !Number.isSafeInteger(intervalDays)
    || intervalDays < 0
    || intervalDays > MAINTENANCE_DRILL_LIMITS.maxIntervalDays
  ) {
    throw new LearnInputValidationError(
      `SM-2 intervalDays must be a finite integer between 0 and ${MAINTENANCE_DRILL_LIMITS.maxIntervalDays}`,
    )
  }

  if (
    typeof easeFactor !== 'number'
    || !Number.isFinite(easeFactor)
    || easeFactor < MAINTENANCE_DRILL_LIMITS.minEaseFactor
    || easeFactor > MAINTENANCE_DRILL_LIMITS.maxEaseFactor
  ) {
    throw new LearnInputValidationError(
      `SM-2 easeFactor must be a finite number between ${MAINTENANCE_DRILL_LIMITS.minEaseFactor} and ${MAINTENANCE_DRILL_LIMITS.maxEaseFactor}`,
    )
  }

  if (typeof reviewedAtMs !== 'number' || !Number.isSafeInteger(reviewedAtMs) || reviewedAtMs < 0) {
    throw new LearnInputValidationError('SM-2 reviewedAtMs must be a non-negative finite safe integer')
  }

  const qualityDelta = 5 - quality
  const rawEase = easeFactor + (0.1 - qualityDelta * (0.08 + qualityDelta * 0.02))
  const clampedEase = Math.min(
    MAINTENANCE_DRILL_LIMITS.maxEaseFactor,
    Math.max(MAINTENANCE_DRILL_LIMITS.minEaseFactor, rawEase),
  )
  const nextEaseFactor = Math.round(clampedEase * 1_000) / 1_000

  let nextRepetitions: number
  let nextIntervalDays: number
  let lapsed: boolean

  if (quality < 3) {
    nextRepetitions = 0
    nextIntervalDays = 1
    lapsed = true
  }
  else {
    nextRepetitions = Math.min(MAINTENANCE_DRILL_LIMITS.maxRepetitions, repetitions + 1)
    if (repetitions === 0) {
      nextIntervalDays = 1
    }
    else if (repetitions === 1) {
      nextIntervalDays = 6
    }
    else {
      const scaled = Math.round(Math.max(1, intervalDays) * nextEaseFactor)
      nextIntervalDays = Math.min(MAINTENANCE_DRILL_LIMITS.maxIntervalDays, Math.max(1, scaled))
    }
    lapsed = false
  }

  const nextDueAtMs = reviewedAtMs + nextIntervalDays * MS_PER_DAY
  if (!Number.isSafeInteger(nextDueAtMs)) {
    throw new LearnInputValidationError('Computed nextDueAtMs exceeded safe integer bounds')
  }

  return Object.freeze({
    quality: quality as 0 | 1 | 2 | 3 | 4 | 5,
    repetitions: nextRepetitions,
    intervalDays: nextIntervalDays,
    easeFactor: nextEaseFactor,
    stabilityDays: nextIntervalDays,
    nextDueAtMs,
    lapsed,
    awardsMastery: false,
  })
}

// ============================================================================
// Modality 4 — Active-Viewing Video Protocol (`active_viewing_video`)
// ============================================================================

export const videoCaptionCueSchema = z.object({
  startSeconds: z.number().int().min(0).max(ACTIVE_VIEWING_LIMITS.maxDurationSeconds),
  endSeconds: z.number().int().min(1).max(ACTIVE_VIEWING_LIMITS.maxDurationSeconds),
  text: safeTextSchema(1, 500),
}).strict().superRefine((cue, ctx) => {
  if (!(cue.endSeconds > cue.startSeconds)) {
    ctx.addIssue({
      code: 'custom',
      path: ['endSeconds'],
      message: 'Caption cue endSeconds must be strictly greater than startSeconds',
    })
  }
})
export type VideoCaptionCue = z.infer<typeof videoCaptionCueSchema>

export const videoCaptionTrackSchema = z.object({
  language: z.string().regex(BCP47_LANGUAGE_RE, 'Caption track language must be a valid BCP-47 tag'),
  cues: z
    .array(videoCaptionCueSchema)
    .min(ACTIVE_VIEWING_LIMITS.minCaptionCues)
    .max(ACTIVE_VIEWING_LIMITS.maxCaptionCues),
}).strict().superRefine((track, ctx) => {
  for (let i = 1; i < track.cues.length; i++) {
    if (track.cues[i]!.startSeconds < track.cues[i - 1]!.startSeconds) {
      ctx.addIssue({
        code: 'custom',
        path: ['cues', i, 'startSeconds'],
        message: 'Caption cues must be ordered by non-decreasing startSeconds',
      })
    }
  }
})
export type VideoCaptionTrack = z.infer<typeof videoCaptionTrackSchema>

export const activeViewingVideoLessonSchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  mode: z.literal('active_viewing_video'),
  lessonId: stableIdSchema,
  title: safeTextSchema(3, 160),
  conceptIds: z
    .array(stableIdSchema)
    .min(ACTIVE_VIEWING_LIMITS.minConceptIds)
    .max(ACTIVE_VIEWING_LIMITS.maxConceptIds),
  videoUrl: httpsUrlSchema,
  durationSeconds: z
    .number()
    .int()
    .min(ACTIVE_VIEWING_LIMITS.minDurationSeconds)
    .max(ACTIVE_VIEWING_LIMITS.maxDurationSeconds),
  captionTrack: videoCaptionTrackSchema,
  accessibleTranscript: safeTextSchema(16, 20_000),
  preWatchPredictionPrompt: safeTextSchema(8, 500),
  takeawaysPrompt: safeTextSchema(8, 500),
  uncertaintyPrompt: safeTextSchema(8, 500),
  freshTransferPrompt: safeTextSchema(8, 500),
  textOnlyFallbackSummary: safeTextSchema(16, 4_000),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  rightsDependent: z.boolean(),
  sourceDependencies: z
    .array(microLabSourceDependencySchema)
    .max(ACTIVE_VIEWING_LIMITS.maxSourceDependencies),
  awardsMastery: z.literal(false),
}).strict().superRefine((lesson, ctx) => {
  validateUniqueStringIds(lesson.conceptIds, 'conceptIds', ctx)
  validateProvenanceAndSourceDependencies(lesson, ctx)

  for (let i = 0; i < lesson.captionTrack.cues.length; i++) {
    const cue = lesson.captionTrack.cues[i]!
    if (cue.endSeconds > lesson.durationSeconds) {
      ctx.addIssue({
        code: 'custom',
        path: ['captionTrack', 'cues', i, 'endSeconds'],
        message: `Caption cue endSeconds (${cue.endSeconds}) exceeds video durationSeconds (${lesson.durationSeconds})`,
      })
    }
  }
})
export type ActiveViewingVideoLesson = z.infer<typeof activeViewingVideoLessonSchema>

export interface PublicActiveViewingLesson {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'active_viewing_video'
  readonly lessonId: string
  readonly title: string
  readonly conceptIds: readonly string[]
  readonly durationSeconds: number
  readonly videoUrl: string | null
  readonly captionTrack: VideoCaptionTrack | null
  readonly accessibleTranscript: string | null
  readonly preWatchPredictionPrompt: string | null
  readonly takeawaysPrompt: string | null
  readonly uncertaintyPrompt: string | null
  readonly freshTransferPrompt: string | null
  readonly textOnlyFallbackSummary: string | null
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly rightsDependent: boolean
  readonly awardsMastery: false
  readonly availability: MultimodalAvailability
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
}

export function validateActiveViewingVideoLesson(input: unknown): ActiveViewingVideoLesson {
  assertMultimodalStandard20Clean(input, 'Active-viewing video lesson')
  const parsed = activeViewingVideoLessonSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid active_viewing_video lesson: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertMultimodalStandard20Clean(parsed.data, 'Validated active-viewing video lesson')
  return parsed.data
}

const ACTIVE_VIEWING_STAGE_INDEX: ReadonlyMap<string, number> = new Map(
  ACTIVE_VIEWING_STAGES.map((stage, index) => [stage, index]),
)

export interface ActiveViewingTransitionOptions {
  readonly textFallbackEnabled?: boolean
}

export interface ActiveViewingTransitionResult {
  readonly valid: boolean
  readonly reason: ActiveViewingTransitionReason
  readonly fromStage: ActiveViewingStage | null
  readonly toStage: ActiveViewingTransitionTarget | null
  readonly nextStage: ActiveViewingStage | null
  readonly textFallbackEnabled: boolean
  readonly progressPreserved: boolean
}

/**
 * Pure deterministic Active-Viewing state machine validator.
 * Enforces strict single-step progression:
 *   `pre_watch_prediction` -> `watching_or_reading` -> `takeaways_and_uncertainty` -> `fresh_transfer` -> `completed`
 * plus deterministic `'text_fallback'` toggle at any active (non-completed) stage
 * without losing stage progress.
 */
export function validateActiveViewingTransition(
  fromStage: string,
  toStage: string,
  options: ActiveViewingTransitionOptions = {},
): ActiveViewingTransitionResult {
  const currentFallback = options?.textFallbackEnabled === true
  const fromIdx = ACTIVE_VIEWING_STAGE_INDEX.get(fromStage)

  if (fromIdx === undefined) {
    return Object.freeze({
      valid: false,
      reason: 'invalid_from_stage',
      fromStage: null,
      toStage: null,
      nextStage: null,
      textFallbackEnabled: currentFallback,
      progressPreserved: false,
    })
  }

  const typedFromStage = ACTIVE_VIEWING_STAGES[fromIdx]!

  if (toStage === ACTIVE_VIEWING_TEXT_FALLBACK_ACTION) {
    if (typedFromStage === 'completed') {
      return Object.freeze({
        valid: false,
        reason: 'already_completed',
        fromStage: typedFromStage,
        toStage: ACTIVE_VIEWING_TEXT_FALLBACK_ACTION,
        nextStage: typedFromStage,
        textFallbackEnabled: currentFallback,
        progressPreserved: true,
      })
    }
    return Object.freeze({
      valid: true,
      reason: 'text_fallback_toggled',
      fromStage: typedFromStage,
      toStage: ACTIVE_VIEWING_TEXT_FALLBACK_ACTION,
      nextStage: typedFromStage,
      textFallbackEnabled: !currentFallback,
      progressPreserved: true,
    })
  }

  const toIdx = ACTIVE_VIEWING_STAGE_INDEX.get(toStage)
  if (toIdx === undefined) {
    return Object.freeze({
      valid: false,
      reason: 'invalid_to_stage',
      fromStage: typedFromStage,
      toStage: null,
      nextStage: typedFromStage,
      textFallbackEnabled: currentFallback,
      progressPreserved: true,
    })
  }

  const typedToStage = ACTIVE_VIEWING_STAGES[toIdx]!

  if (typedFromStage === 'completed') {
    return Object.freeze({
      valid: false,
      reason: 'already_completed',
      fromStage: typedFromStage,
      toStage: typedToStage,
      nextStage: typedFromStage,
      textFallbackEnabled: currentFallback,
      progressPreserved: true,
    })
  }

  if (toIdx === fromIdx) {
    return Object.freeze({
      valid: false,
      reason: 'self_transition_not_allowed',
      fromStage: typedFromStage,
      toStage: typedToStage,
      nextStage: typedFromStage,
      textFallbackEnabled: currentFallback,
      progressPreserved: true,
    })
  }

  if (toIdx < fromIdx) {
    return Object.freeze({
      valid: false,
      reason: 'backward_transition_not_allowed',
      fromStage: typedFromStage,
      toStage: typedToStage,
      nextStage: typedFromStage,
      textFallbackEnabled: currentFallback,
      progressPreserved: true,
    })
  }

  if (toIdx !== fromIdx + 1) {
    return Object.freeze({
      valid: false,
      reason: 'stage_skip_not_allowed',
      fromStage: typedFromStage,
      toStage: typedToStage,
      nextStage: typedFromStage,
      textFallbackEnabled: currentFallback,
      progressPreserved: true,
    })
  }

  return Object.freeze({
    valid: true,
    reason: 'stage_advanced',
    fromStage: typedFromStage,
    toStage: typedToStage,
    nextStage: typedToStage,
    textFallbackEnabled: currentFallback,
    progressPreserved: true,
  })
}

export function projectPublicActiveViewingLesson(
  lessonInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicActiveViewingLesson {
  const lesson = validateActiveViewingVideoLesson(lessonInput)
  const withdrawnSourceCount = countWithdrawnSourceDependencies(
    lesson.sourceDependencies,
    withdrawnCanonicalUrls,
    [lesson.videoUrl],
  )
  const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[lesson.provenanceTier]

  if (withdrawnSourceCount > 0) {
    const suppressed: PublicActiveViewingLesson = {
      contractVersion: lesson.contractVersion,
      mode: 'active_viewing_video',
      lessonId: lesson.lessonId,
      title: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
      conceptIds: [...lesson.conceptIds],
      durationSeconds: lesson.durationSeconds,
      videoUrl: null,
      captionTrack: null,
      accessibleTranscript: null,
      preWatchPredictionPrompt: null,
      takeawaysPrompt: null,
      uncertaintyPrompt: null,
      freshTransferPrompt: null,
      textOnlyFallbackSummary: null,
      provenanceTier: lesson.provenanceTier,
      provenanceLabel,
      rightsDependent: lesson.rightsDependent,
      awardsMastery: false,
      availability: 'source_withdrawn_suppressed',
      withdrawnSourceCount,
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
      sourceDependencies: [],
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed active-viewing video lesson')
    return suppressed
  }

  const projected: PublicActiveViewingLesson = {
    contractVersion: lesson.contractVersion,
    mode: 'active_viewing_video',
    lessonId: lesson.lessonId,
    title: lesson.title,
    conceptIds: [...lesson.conceptIds],
    durationSeconds: lesson.durationSeconds,
    videoUrl: lesson.videoUrl,
    captionTrack: {
      language: lesson.captionTrack.language,
      cues: lesson.captionTrack.cues.map(cue => ({
        startSeconds: cue.startSeconds,
        endSeconds: cue.endSeconds,
        text: cue.text,
      })),
    },
    accessibleTranscript: lesson.accessibleTranscript,
    preWatchPredictionPrompt: lesson.preWatchPredictionPrompt,
    takeawaysPrompt: lesson.takeawaysPrompt,
    uncertaintyPrompt: lesson.uncertaintyPrompt,
    freshTransferPrompt: lesson.freshTransferPrompt,
    textOnlyFallbackSummary: lesson.textOnlyFallbackSummary,
    provenanceTier: lesson.provenanceTier,
    provenanceLabel,
    rightsDependent: lesson.rightsDependent,
    awardsMastery: false,
    availability: 'available',
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: lesson.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
  }

  assertMultimodalStandard20Clean(projected, 'Public active-viewing video lesson')
  return projected
}

// ============================================================================
// Surface 5 — Concept-Level Tier 2 Micro-Lab Cache Contract (`concept_lab_cache`)
// ============================================================================

export interface ConceptMicroLabCacheKeyInput {
  readonly conceptSlug: string
  readonly engineKind: MicroLabEngineKind | string
  readonly schemaVersion?: string
  readonly sourceDigest: string
}

const VALID_MICROLAB_ENGINE_SET: ReadonlySet<string> = new Set(LEARN_M4_MICROLAB_ENGINES)

/**
 * Builds a collision-free, deterministic cache key linking a verified public
 * Tier 2 micro-lab template to normalized `(conceptSlug, engineKind, schemaVersion, sourceDigest)`
 * for `$0` repeat generation cost on public Verified Tracks.
 */
export function buildConceptMicroLabCacheKey(input: ConceptMicroLabCacheKeyInput): string {
  if (!isPlainObject(input)) {
    throw new LearnInputValidationError('Cache key input must be a plain object')
  }

  if (typeof input.conceptSlug !== 'string') {
    throw new LearnInputValidationError('conceptSlug must be a string')
  }
  const normalizedSlug = input.conceptSlug.trim().toLowerCase()
  if (normalizedSlug.length < 2 || normalizedSlug.length > 96 || !CONCEPT_SLUG_RE.test(normalizedSlug)) {
    throw new LearnInputValidationError(
      'conceptSlug must be lowercase kebab-case (2..96 chars) with zero path separators or special characters',
    )
  }

  if (typeof input.engineKind !== 'string' || !VALID_MICROLAB_ENGINE_SET.has(input.engineKind)) {
    throw new LearnInputValidationError(
      `engineKind must be one of: ${LEARN_M4_MICROLAB_ENGINES.join(', ')}`,
    )
  }

  const schemaVersion = input.schemaVersion === undefined
    ? LEARN_M4_MICROLAB_CONTRACT_VERSION
    : input.schemaVersion
  if (schemaVersion !== LEARN_M4_MICROLAB_CONTRACT_VERSION) {
    throw new LearnInputValidationError(
      `schemaVersion must equal "${LEARN_M4_MICROLAB_CONTRACT_VERSION}"`,
    )
  }

  if (typeof input.sourceDigest !== 'string') {
    throw new LearnInputValidationError('sourceDigest must be a 64-character SHA-256 hex string')
  }
  const normalizedDigest = input.sourceDigest.trim().toLowerCase()
  if (!SHA256_HEX_RE.test(normalizedDigest)) {
    throw new LearnInputValidationError('sourceDigest must be a valid 64-character SHA-256 hex string')
  }

  return `${CONCEPT_MICROLAB_CACHE_KEY_PREFIX}:${normalizedSlug}:${input.engineKind}:${schemaVersion}:${normalizedDigest}`
}

export const conceptMicroLabCacheEntrySchema = z.object({
  contractVersion: z.literal(LEARN_M4_MULTIMODAL_CONTRACT_VERSION),
  mode: z.literal('concept_lab_cache'),
  cacheKey: z.string().min(1).max(320).refine(isSafeMicroLabText, 'cacheKey contains prohibited content'),
  conceptSlug: conceptSlugSchema,
  engineKind: z.enum(LEARN_M4_MICROLAB_ENGINES),
  schemaVersion: z.literal(LEARN_M4_MICROLAB_CONTRACT_VERSION),
  sourceDigest: sha256HexSchema,
  verifiedTrackSlug: conceptSlugSchema.optional(),
  cachedAtMs: safeNonNegativeIntSchema(),
  awardsMastery: z.literal(false),
  template: microLabTemplateEnvelopeSchema,
}).strict().superRefine((entry, ctx) => {
  if (entry.template.spec.engine !== entry.engineKind) {
    ctx.addIssue({
      code: 'custom',
      path: ['engineKind'],
      message: `engineKind ("${entry.engineKind}") must match template.spec.engine ("${entry.template.spec.engine}")`,
    })
  }

  if (entry.template.contractVersion !== entry.schemaVersion) {
    ctx.addIssue({
      code: 'custom',
      path: ['schemaVersion'],
      message: `schemaVersion ("${entry.schemaVersion}") must match template.contractVersion`,
    })
  }

  const expectedKey = buildConceptMicroLabCacheKey({
    conceptSlug: entry.conceptSlug,
    engineKind: entry.engineKind,
    schemaVersion: entry.schemaVersion,
    sourceDigest: entry.sourceDigest,
  })
  if (entry.cacheKey !== expectedKey) {
    ctx.addIssue({
      code: 'custom',
      path: ['cacheKey'],
      message: `cacheKey does not match canonical key "${expectedKey}"`,
    })
  }

  if (entry.template.provenanceTier === 'T0' || entry.template.provenanceTier === 'T1') {
    if (ZERO_SHA256_HEX_RE.test(entry.sourceDigest)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceDigest'],
        message: `${entry.template.provenanceTier} cached micro-labs require a non-zero SHA-256 sourceDigest`,
      })
    }
    for (let i = 0; i < entry.template.sourceDependencies.length; i++) {
      const dep = entry.template.sourceDependencies[i]!
      if (!allowedOpenLicenseSet.has(dep.license)) {
        ctx.addIssue({
          code: 'custom',
          path: ['template', 'sourceDependencies', i, 'license'],
          message: `Cached public ${entry.template.provenanceTier} micro-lab source license "${dep.license}" is not a permitted open commercial license (${CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES.join(', ')})`,
        })
      }
    }
  }
  else {
    // T2 cached templates MUST carry explicit `'not source-checked'` label.
    if (entry.template.provenanceLabel !== MULTIMODAL_T2_PROVENANCE_LABEL) {
      ctx.addIssue({
        code: 'custom',
        path: ['template', 'provenanceLabel'],
        message: `T2 cached micro-lab must explicitly carry provenanceLabel "${MULTIMODAL_T2_PROVENANCE_LABEL}"`,
      })
    }
    if (entry.template.rightsDependent) {
      if (ZERO_SHA256_HEX_RE.test(entry.sourceDigest)) {
        ctx.addIssue({
          code: 'custom',
          path: ['sourceDigest'],
          message: 'Rights-dependent cached micro-labs require a non-zero SHA-256 sourceDigest',
        })
      }
      for (let i = 0; i < entry.template.sourceDependencies.length; i++) {
        const dep = entry.template.sourceDependencies[i]!
        if (!allowedOpenLicenseSet.has(dep.license)) {
          ctx.addIssue({
            code: 'custom',
            path: ['template', 'sourceDependencies', i, 'license'],
            message: `Cached public micro-lab source license "${dep.license}" is not a permitted open commercial license (${CONCEPT_MICROLAB_CACHE_ALLOWED_OPEN_LICENSES.join(', ')})`,
          })
        }
      }
    }
  }
})
export type ConceptMicroLabCacheEntry = z.infer<typeof conceptMicroLabCacheEntrySchema>

export interface PublicCachedConceptMicroLab {
  readonly contractVersion: typeof LEARN_M4_MULTIMODAL_CONTRACT_VERSION
  readonly mode: 'concept_lab_cache'
  readonly cacheKey: string
  readonly conceptSlug: string
  readonly engineKind: MicroLabEngineKind
  readonly schemaVersion: typeof LEARN_M4_MICROLAB_CONTRACT_VERSION
  readonly sourceDigest: string
  readonly verifiedTrackSlug: string | null
  readonly cachedAtMs: number
  readonly provenanceTier: MultimodalProvenanceTier
  readonly provenanceLabel: string
  readonly awardsMastery: false
  readonly repeatGenerationCostUsd: 0
  readonly availability: MultimodalAvailability
  readonly cacheHitValid: boolean
  readonly invalidatedByRightsWithdrawal: boolean
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly template: PublicMicroLabTemplate | null
}

export function validateConceptMicroLabCacheEntry(input: unknown): ConceptMicroLabCacheEntry {
  assertMultimodalStandard20Clean(input, 'Concept micro-lab cache entry')
  const parsed = conceptMicroLabCacheEntrySchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid concept_lab_cache entry: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  validateMicroLabTemplateEnvelope(parsed.data.template)
  assertMultimodalStandard20Clean(parsed.data, 'Validated concept micro-lab cache entry')
  return parsed.data
}

/**
 * Projects a cached concept-linked Tier 2 micro-lab entry on read.
 * Enforces canonical rights-withdrawal fail-closed invalidation: if ANY backing
 * source URL matches a withdrawn canonical URL (across mixed case, `:443`,
 * trailing slash, query, or hash variants), the cached entry is immediately
 * suppressed (`availability: 'source_withdrawn_suppressed'`, `cacheHitValid: false`,
 * `invalidatedByRightsWithdrawal: true`, `template: null`).
 */
export function projectCachedConceptMicroLab(
  entryInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): PublicCachedConceptMicroLab {
  const entry = validateConceptMicroLabCacheEntry(entryInput)
  const provenanceLabel = MULTIMODAL_PROVENANCE_LABELS[entry.template.provenanceTier]
  const withdrawnSourceCount = countWithdrawnSourceDependencies(
    entry.template.sourceDependencies,
    withdrawnCanonicalUrls,
  )

  if (withdrawnSourceCount > 0) {
    const suppressed: PublicCachedConceptMicroLab = {
      contractVersion: entry.contractVersion,
      mode: 'concept_lab_cache',
      cacheKey: entry.cacheKey,
      conceptSlug: entry.conceptSlug,
      engineKind: entry.engineKind,
      schemaVersion: entry.schemaVersion,
      sourceDigest: entry.sourceDigest,
      verifiedTrackSlug: entry.verifiedTrackSlug ?? null,
      cachedAtMs: entry.cachedAtMs,
      provenanceTier: entry.template.provenanceTier,
      provenanceLabel,
      awardsMastery: false,
      repeatGenerationCostUsd: 0,
      availability: 'source_withdrawn_suppressed',
      cacheHitValid: false,
      invalidatedByRightsWithdrawal: true,
      withdrawnSourceCount,
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.concept_lab_cache,
      template: null,
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed cached concept micro-lab')
    return suppressed
  }

  const projectedTemplate = projectPublicMicroLabTemplate(entry.template, withdrawnCanonicalUrls)
  if (projectedTemplate.availability === 'source_withdrawn_suppressed') {
    const suppressed: PublicCachedConceptMicroLab = {
      contractVersion: entry.contractVersion,
      mode: 'concept_lab_cache',
      cacheKey: entry.cacheKey,
      conceptSlug: entry.conceptSlug,
      engineKind: entry.engineKind,
      schemaVersion: entry.schemaVersion,
      sourceDigest: entry.sourceDigest,
      verifiedTrackSlug: entry.verifiedTrackSlug ?? null,
      cachedAtMs: entry.cachedAtMs,
      provenanceTier: entry.template.provenanceTier,
      provenanceLabel,
      awardsMastery: false,
      repeatGenerationCostUsd: 0,
      availability: 'source_withdrawn_suppressed',
      cacheHitValid: false,
      invalidatedByRightsWithdrawal: true,
      withdrawnSourceCount: Math.max(1, projectedTemplate.withdrawnSourceCount),
      suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.concept_lab_cache,
      template: null,
    }
    assertMultimodalStandard20Clean(suppressed, 'Suppressed cached concept micro-lab')
    return suppressed
  }

  const projected: PublicCachedConceptMicroLab = {
    contractVersion: entry.contractVersion,
    mode: 'concept_lab_cache',
    cacheKey: entry.cacheKey,
    conceptSlug: entry.conceptSlug,
    engineKind: entry.engineKind,
    schemaVersion: entry.schemaVersion,
    sourceDigest: entry.sourceDigest,
    verifiedTrackSlug: entry.verifiedTrackSlug ?? null,
    cachedAtMs: entry.cachedAtMs,
    provenanceTier: entry.template.provenanceTier,
    provenanceLabel,
    awardsMastery: false,
    repeatGenerationCostUsd: 0,
    availability: 'available',
    cacheHitValid: true,
    invalidatedByRightsWithdrawal: false,
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    template: projectedTemplate,
  }

  assertMultimodalStandard20Clean(projected, 'Public cached concept micro-lab')
  return projected
}
