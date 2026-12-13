import type { Infer } from 'convex/values'
import { z } from 'zod'
import { ADAPTIVE_MISCONCEPTION_TAGS, ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION, type AdaptiveMisconceptionTag } from './adaptive-controlled-feedback'
import { LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION } from './learn-phase-e-capabilities'
import { learnAssessmentPurposeSchema } from './learn-v2-delayed-check'
import {
  LEARN_EXPLICIT_PACE_VALUES,
  LEARN_LEARNER_MODEL_LIMITS,
  learnExampleInterestSchema,
  learnExplicitPaceSchema,
  learnKnowledgeUncertaintySchema,
  learnSupportAvailabilitySchema,
  type LearnExplicitPace,
  type LearnKnowledgeUncertainty,
  type LearnSupportAvailability,
} from './learn-v2-learner-model'
import {
  learnMasteryPriorInstructionPinSchema,
  parseLearnMasteryRemedialCause,
} from './learn-v2-mastery-v2'
import {
  learnDigestSchema,
  learnIdSchema,
  learnRevisionSchema,
  learnSequenceSchema,
  learnTextSchema,
  learnTimestampSchema,
  learnVersionSchema,
  parseLearnContract,
} from './learn-v2-responses'
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from './learn-v2-scheduling'
import {
  learnFollowUpReasonValidator,
  learnPublicTeachingUnavailableReasonValidator,
  learnRemediationRepairStrategyValidator,
  learnRetrievalStatusValidator,
  learnTeachingPurposeValidator,
} from './learn-v2-teaching-storage-manifest'

export {
  learnFollowUpReasonValidator,
  learnPublicTeachingUnavailableReasonValidator,
  learnRemediationRepairStrategyValidator,
  learnRetrievalStatusValidator,
  learnTeachingPurposeValidator,
}

export const LEARN_V2_LEARNER_BRIEF_VERSION = 'learn-v2.learner-brief.v1' as const
export const LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION = 'learn-v2.generation-minimized-payload.v1' as const
export const LEARN_V2_GENERATION_FRESHNESS_VERSION = 'learn-v2.generation-freshness.v1' as const
export const LEARN_V2_GENERATION_RECONCILIATION_VERSION = 'learn-v2.generation-reconciliation.v1' as const

export const LEARN_V2_LEARNER_BRIEF_LIMITS = {
  maxBriefUtf8Bytes: 16 * 1024,
  maxModelContextUtf8Bytes: LEARN_LEARNER_MODEL_LIMITS.maxBriefModelContextBytes,
  maxModelContextTargets: LEARN_LEARNER_MODEL_LIMITS.maxBriefModelTargets,
  maxSerializedRequestBytes: 48_000,
  maxVerifierRequestBytes: 48_000,
  maxSources: 64,
  maxClaims: 32,
  maxSupportsPerClaim: 8,
  maxPerSourceExcerptChars: 4_000,
  maxTotalSourceExcerptChars: 32_000,
  maxGoalCodeUnits: 600,
  maxAncestors: 14,
  maxRecentObservations: 4,
  maxPrimaryOtherObservations: 2,
  maxResponseMetadataInspectionPerTarget: 8,
  maxMisconceptionTags: ADAPTIVE_MISCONCEPTION_TAGS.length,
  maxCausalAnswerCodeUnits: 768,
  maxCausalPromptCodeUnits: 512,
  maxPriorExplanationCodeUnits: 360,
  maxPriorWorkedExampleCodeUnits: 360,
  maxTotalExcerptCodeUnits: 2_000,
  maxPreferenceCodeUnits: 120,
  maxPreferences: 3,
  maxRecentInstructionalCases: 8,
  recentWindowMs: 30 * 24 * 60 * 60 * 1000,
  maxRetrievalLinksRead: 16,
  maxObjectiveExposureLookups: 15,
  leaseMs: 5 * 60 * 1000,
  providerTimeoutMs: 90_000,
  maxLeaseAttempts: 2,
  maxAttemptsPerProviderCall: 1,
} as const

export const LEARN_V2_TEACHING_PURPOSES = [
  'first_lesson',
  'continuing_lesson',
  'review',
  'remediation',
] as const
export type LearnV2TeachingPurpose = typeof LEARN_V2_TEACHING_PURPOSES[number]

export const LEARN_V2_FOLLOW_UP_REASONS = [
  'none',
  'initial_sequence',
  'continuation',
  'scheduled_review',
  'guided_review',
  'scored_remediation',
  'prerequisite_remediation',
] as const
export type LearnV2FollowUpReason = typeof LEARN_V2_FOLLOW_UP_REASONS[number]

export const LEARN_V2_REMEDIATION_REPAIR_STRATEGIES = [
  'trace_steps',
  'contrast_cases',
  'link_evidence',
  'worked_transfer',
  'reteach_failed_criterion',
] as const
export type LearnV2RemediationRepairStrategy = typeof LEARN_V2_REMEDIATION_REPAIR_STRATEGIES[number]

export const LEARN_V2_PREFERENCE_ORDER = ['representation', 'pace', 'practice_style'] as const
export type LearnV2PreferenceKey = typeof LEARN_V2_PREFERENCE_ORDER[number]

export const LEARN_V2_BRIEF_OMISSION_FIELDS = [
  'model_context',
  'prior_lesson_excerpts',
  'preference_text',
  'goal_excerpt',
  'causal_response_excerpt',
  'causal_prompt_excerpt',
] as const
export type LearnV2BriefOmissionField = typeof LEARN_V2_BRIEF_OMISSION_FIELDS[number]

export const LEARN_V2_BRIEF_MODEL_SUPPORT_REASON_CODES = [
  'high_help_dependence',
  'high_error_rate',
  'recurring_misconception',
] as const
export type LearnV2BriefModelSupportReasonCode = typeof LEARN_V2_BRIEF_MODEL_SUPPORT_REASON_CODES[number]

export const LEARN_V2_BRIEF_OMISSION_REASONS = [
  'byte_budget_overflow',
  'protected_content_omitted',
  'measurement_context_withheld',
  'unavailable',
] as const
export type LearnV2BriefOmissionReason = typeof LEARN_V2_BRIEF_OMISSION_REASONS[number]

export const LEARN_V2_GENERATION_FAILURE_REASONS = [
  'generation_input_too_large',
  'verification_input_too_large',
  'retrieval_evidence_unavailable',
  'retrieval_target_unknown',
  'remediation_context_unavailable',
  'remediation_change_unverified',
  'prose_coverage_failed',
  'prose_coverage_unverified',
  'tier_policy_failed',
  'entailment_verification_failed',
  'reconciliation_required',
  'stale_brief_input',
  'protected_payload_blocked',
  'measurement_context_withheld',
  'phase_d_teaching_disabled',
  'source_unavailable',
  'candidate_invalid',
] as const
export type LearnV2GenerationFailureReason = typeof LEARN_V2_GENERATION_FAILURE_REASONS[number]

export const LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS = [
  'phase_d_teaching_disabled',
  'generation_input_too_large',
  'verification_input_too_large',
  'retrieval_evidence_unavailable',
  'retrieval_target_unknown',
  'remediation_context_unavailable',
  'remediation_change_unverified',
  'prose_coverage_failed',
  'prose_coverage_unverified',
  'tier_policy_failed',
  'entailment_verification_failed',
  'reconciliation_required',
  'stale_brief_input',
  'evidence_unavailable',
  'test_open',
  'not_delivered',
  'disclosure_unknown',
  'rich_content_invalid',
  'unavailable',
] as const
export type LearnV2PublicTeachingUnavailableReason = typeof LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS[number]

export const LEARN_V2_BRIEF_STALE_REASONS = [
  'snapshot_invalidated',
  'authority_changed',
  'source_dependency_changed',
  'source_dependency_purged',
  'response_dependency_purged',
  'content_dependency_changed',
  'thread_dependency_deleted',
  'preference_dependency_changed',
  'history_watermark_changed',
  'catalog_revision_changed',
  'remediation_obsolete',
  'dependency_limit_exceeded',
  'age_transition_elapsed',
  'model_context_invalidated',
  'model_personalization_paused',
  'concept_mapping_changed',
  'model_projection_changed',
] as const
export type LearnV2BriefStaleReason = typeof LEARN_V2_BRIEF_STALE_REASONS[number]

export type LearnTeachingPurposeValue = Infer<typeof learnTeachingPurposeValidator>
export type LearnFollowUpReasonValue = Infer<typeof learnFollowUpReasonValidator>

// Pure synchronous SHA-256 matching learnV2TeachingEpochContract for deterministic pure builds.
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256LearnHex(text: string): string {
  const input = new TextEncoder().encode(text)
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(input)
  padded[input.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, Math.floor(input.length / 0x2000_0000), false)
  view.setUint32(paddedLength - 4, (input.length << 3) >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0; let b = h1; let c = h2; let d = h3
    let e = h4; let f = h5; let g = h6; let h = h7
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) | 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) | 0
      h = g; g = f; f = e; e = (d + temp1) | 0
      d = c; c = b; b = a; a = (temp1 + temp2) | 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map(word => word.toString(16).padStart(8, '0')).join('')
}

export function canonicalLearnJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalLearnJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalLearnJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function sha256LearnDigest(value: unknown): string {
  return `sha256:${sha256LearnHex(typeof value === 'string' ? value : canonicalLearnJson(value))}`
}

const PROTECTED_GENERATION_CONTENT_PATTERNS = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:file|ftp):\/\/\S+/i,
  /(?:^|[\s"'([=])(?:\/[\w.-]+){2,}(?:\/|[\s"')\].,:;!?]|$)/i,
  /(?:^|[\s"'([=])[a-z]:(?:\\|\/)[\w.-]+(?:(?:\\|\/)[\w.-]+)*/i,
  /\b[\w.-]+\.(?:pdf|docx?|pptx?|xlsx?|csv|json|env|pem|key)\b/i,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i,
  /\b(?:bearer\s+|api[_-]?key\s*[:=]|token\s*[:=]|secret\s*[:=]|sk-)[A-Za-z0-9._~+/-]{8,}/i,
] as const

const ALLOWED_FOLLOW_UPS_BY_PURPOSE: Readonly<Record<LearnV2TeachingPurpose, readonly LearnV2FollowUpReason[]>> = {
  first_lesson: ['none', 'initial_sequence'],
  continuing_lesson: ['none', 'continuation'],
  review: ['scheduled_review', 'guided_review'],
  remediation: ['scored_remediation', 'prerequisite_remediation'],
}

export function containsProtectedGenerationContent(text: string): boolean {
  return PROTECTED_GENERATION_CONTENT_PATTERNS.some(pattern => pattern.test(text))
}

function truncateCodeUnitsSafe(text: string, maximum: number): { text: string, startCodeUnit: number, endCodeUnit: number, truncated: boolean } {
  const normalized = text.trim()
  if (normalized.length <= maximum) {
    return { text: normalized, startCodeUnit: 0, endCodeUnit: normalized.length, truncated: false }
  }
  let end = maximum
  // Never split a UTF-16 surrogate pair at the truncation boundary.
  const last = normalized.charCodeAt(end - 1)
  if (last >= 0xD800 && last <= 0xDBFF) end--
  const sliced = normalized.slice(0, end)
  return { text: sliced, startCodeUnit: 0, endCodeUnit: sliced.length, truncated: true }
}

const aliasSchema = z.string().regex(/^[a-z][a-z0-9_:-]{1,63}$/)
const masteryStateSchema = z.enum([
  'unseen', 'learning', 'guided', 'independent', 'retained', 'needs_review', 'blocked', 'provisionally_known',
])
const depthSchema = z.enum(['foundational', 'working', 'advanced'])

export const learnBriefExcerptSchema = z.strictObject({
  text: learnTextSchema(768),
  sourceDigest: learnDigestSchema,
  startCodeUnit: z.number().int().min(0).max(12_000),
  endCodeUnit: z.number().int().min(1).max(12_000),
  truncated: z.boolean(),
}).refine(value => value.endCodeUnit > value.startCodeUnit && value.endCodeUnit - value.startCodeUnit === value.text.length, 'Excerpt range must match text length')

export const learnBriefOmissionSchema = z.strictObject({
  field: z.enum(LEARN_V2_BRIEF_OMISSION_FIELDS),
  reason: z.enum(LEARN_V2_BRIEF_OMISSION_REASONS),
})

// Separate three server-owned branches: teaching purpose vs workload vs test-only assessment purpose.
export const learnTeachingPurposeBranchSchema = z.strictObject({
  branch: z.literal('teaching'),
  purpose: z.enum(LEARN_V2_TEACHING_PURPOSES),
  followUpReason: z.enum(LEARN_V2_FOLLOW_UP_REASONS),
  basisAttemptId: learnIdSchema<'masteryAttempts'>().nullable(),
}).superRefine((value, ctx) => {
  if (!ALLOWED_FOLLOW_UPS_BY_PURPOSE[value.purpose].includes(value.followUpReason)) {
    ctx.addIssue({
      code: 'custom',
      message: `Teaching purpose ${value.purpose} is incompatible with followUpReason ${value.followUpReason}`,
    })
  }
  if (value.purpose === 'remediation' && value.basisAttemptId === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Remediation teaching purpose requires a typed basisAttemptId',
    })
  }
  if ((value.purpose === 'first_lesson' || value.followUpReason === 'none') && value.basisAttemptId !== null) {
    ctx.addIssue({
      code: 'custom',
      message: 'first_lesson and none follow-up branches cannot carry a basisAttemptId',
    })
  }
})

export const learnAssessmentPurposeBranchSchema = z.strictObject({
  branch: z.literal('assessment_test_only'),
  purpose: learnAssessmentPurposeSchema,
  teachingBriefSupplied: z.literal(false),
})

export const learnExecutionPurposeBranchSchema = z.discriminatedUnion('branch', [
  learnTeachingPurposeBranchSchema,
  learnAssessmentPurposeBranchSchema,
])

export const learnBriefWorkloadSchema = z.strictObject({
  treatment: z.enum(['standard', 'calibration_compact']),
  effectiveScheduledMinutes: z.number().int().min(15).max(60),
  calibrationProof: z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('valid_compact'),
      policyVersion: z.literal(LEARN_V2_CALIBRATION_WORKLOAD_VERSION),
      proofAttemptAlias: aliasSchema,
      acceptedAt: learnTimestampSchema,
      expiresAt: learnTimestampSchema,
      assisted: z.literal(false),
      validityStatus: z.literal('valid'),
    }).refine(value => value.expiresAt > value.acceptedAt, 'Calibration proof expiry must follow acceptance'),
    z.strictObject({
      status: z.enum(['none', 'expired', 'invalidated_by_remediation', 'assisted_ineligible', 'unknown']),
      policyVersion: z.literal(LEARN_V2_CALIBRATION_WORKLOAD_VERSION),
      reasonCode: z.string().regex(/^[a-z0-9_:-]{1,64}$/),
    }),
  ]),
}).refine(
  value => value.treatment !== 'calibration_compact' || value.calibrationProof.status === 'valid_compact',
  'calibration_compact workload requires a valid unassisted unexpired calibration proof',
)

export const learnBriefGoalSchema = z.strictObject({
  desiredOutcome: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('explicit'), excerpt: learnTextSchema(LEARN_V2_LEARNER_BRIEF_LIMITS.maxGoalCodeUnits), truncated: z.boolean() }),
    z.strictObject({ status: z.literal('void_title_fallback'), label: learnTextSchema(200) }),
    z.strictObject({ status: z.literal('omitted'), reason: z.enum(LEARN_V2_BRIEF_OMISSION_REASONS) }),
    z.strictObject({ status: z.literal('unknown') }),
  ]),
  mode: z.enum(['understand', 'prepare', 'apply', 'unknown']),
  desiredDepth: z.enum(['overview', 'working', 'deep', 'unknown']),
  primaryObjective: z.strictObject({
    alias: aliasSchema,
    title: learnTextSchema(200),
    capability: learnTextSchema(500),
    depth: depthSchema,
  }),
  originatingThreadIntent: z.strictObject({
    threadAlias: aliasSchema,
    threadRevision: learnRevisionSchema,
    intent: z.enum(['understand', 'prepare', 'build', 'master', 'refresh', 'explore']),
    outcomeExcerpt: learnTextSchema(240).nullable(),
  }).nullable(),
})

export const learnBriefPrerequisiteSummarySchema = z.strictObject({
  objectiveAlias: aliasSchema,
  state: masteryStateSchema,
  proofAvailability: z.enum(['available', 'unavailable', 'unknown']),
  proofRevision: learnRevisionSchema.nullable(),
  lastPerformanceAgeMs: z.number().int().min(0).nullable(),
})

export const learnBriefObservationSchema = z.strictObject({
  observationAlias: aliasSchema,
  targetRole: z.enum(['primary', 'retrieval']),
  stage: z.enum(['retrieval', 'prediction', 'practice', 'teach_back', 'application', 'calibration', 'retained_transfer', 'measurement_cold', 'measurement_delayed']),
  acceptedAt: learnTimestampSchema,
  ageMs: z.number().int().min(0),
  outsideRecentWindow: z.boolean(),
  gradingStatus: z.enum(['ungraded_formative', 'pending_score', 'scored']),
  validityStatus: z.enum(['valid', 'excluded', 'unknown', 'not_applicable']),
  assistanceAtSeal: z.enum(['unassisted', 'assisted', 'unknown']),
  criterionOutcomes: z.array(z.strictObject({
    key: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,63}$/),
    awarded: z.boolean(),
  })).max(8),
  confidence: z.union([z.number().int().min(1).max(5), z.literal('not_collected')]),
})

export const learnBriefRetrievalTargetSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('selected'),
    selectionMode: z.enum(['explicit_link', 'prior_other_objective', 'same_objective_recall']),
    objectiveAlias: aliasSchema,
    title: learnTextSchema(200),
    capability: learnTextSchema(500),
    depth: depthSchema,
    priorDeliveryRef: z.strictObject({
      exposureAlias: aliasSchema,
      deliveredAt: learnTimestampSchema,
    }),
    evidenceGroupAlias: z.literal('retrieval'),
    sourceAliases: z.array(aliasSchema).min(1).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources),
    taskApplicable: z.literal(true),
  }),
  z.strictObject({
    status: z.literal('not_applicable_no_prior_teaching'),
    selectionMode: z.literal('entry_recall'),
    marker: z.literal('no_prior_target'),
    evidenceGroupAlias: z.literal('primary'),
    taskApplicable: z.literal(false),
  }),
  z.strictObject({
    status: z.literal('retrieval_target_unknown'),
    reasonCode: z.enum(['history_unknown', 'history_incomplete', 'ambiguous_history']),
    evidenceGroupAlias: z.literal('primary'),
    taskApplicable: z.literal(false),
  }),
  z.strictObject({
    status: z.literal('retrieval_evidence_unavailable'),
    objectiveAlias: aliasSchema,
    reasonCode: z.enum(['retrieval_evidence_unavailable', 'source_unavailable', 'invalid_retrieval_link', 'stale_retrieval_link']),
    evidenceGroupAlias: z.literal('retrieval'),
    taskApplicable: z.literal(false),
  }),
])

export const learnRemediationDirectiveSchema = z.strictObject({
  basisAlias: aliasSchema,
  failedCriterionKeys: z.array(z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,63}$/)).max(8),
  errorTags: z.array(z.enum(ADAPTIVE_MISCONCEPTION_TAGS)).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxMisconceptionTags),
  taxonomyVersion: z.literal(ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION),
  scorerVersion: learnVersionSchema,
  repairStrategy: z.enum(LEARN_V2_REMEDIATION_REPAIR_STRATEGIES),
  priorInstructionRef: z.strictObject({
    contentDigest: learnDigestSchema,
    contentRevision: learnRevisionSchema,
    failedCaseAlias: aliasSchema.nullable(),
    teachingMoveRef: learnVersionSchema,
  }).nullable(),
  staleContext: z.boolean(),
  ageMs: z.number().int().min(0),
  measurementContextWithheld: z.boolean(),
}).refine(
  value => value.failedCriterionKeys.length > 0 || value.errorTags.length > 0,
  'Remediation directive requires at least one failed criterion or allowlisted error tag',
)

export const learnBriefPreferenceEntrySchema = z.strictObject({
  key: z.enum(LEARN_V2_PREFERENCE_ORDER),
  value: learnTextSchema(LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferenceCodeUnits),
  revision: learnRevisionSchema,
})

export const learnBriefCaseHistoryEntrySchema = z.strictObject({
  caseAlias: aliasSchema,
  digest: learnDigestSchema,
  role: z.enum(['causal_failed', 'recent_instructional']),
  exposedAt: learnTimestampSchema,
})

// Closed Phase E Learner Brief model-context extension (`learn-v2.learner-brief-model-context.v1`, #474 §6).
// Strictly capped at 2,048 UTF-8 bytes INSIDE Phase D's 16 KiB Brief budget; zero raw IDs,
// zero numeric rates/percentages/posteriors, zero raw histories/scores/rationales/held-out metadata.
export const learnBriefModelContextTargetV1Schema = z.strictObject({
  targetRole: z.enum(['primary', 'retrieval']),
  objectiveAlias: aliasSchema,
  conceptAlias: aliasSchema,
  capabilityAlias: aliasSchema,
  availability: learnKnowledgeUncertaintySchema,
  direction: z.enum(['more_passes', 'balanced', 'more_failures']).optional(),
  supportAvailability: learnSupportAvailabilitySchema,
  supportReasonCodes: z.array(z.enum(LEARN_V2_BRIEF_MODEL_SUPPORT_REASON_CODES))
    .max(LEARN_V2_BRIEF_MODEL_SUPPORT_REASON_CODES.length)
    .refine(values => new Set(values).size === values.length, 'Duplicate support reason codes'),
  recurringMisconceptionTags: z.array(z.enum(ADAPTIVE_MISCONCEPTION_TAGS))
    .max(LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions)
    .refine(values => new Set(values).size === values.length, 'Duplicate recurring misconception tags'),
}).superRefine((value, ctx) => {
  if (value.availability === 'ready' && value.direction === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['direction'],
      message: 'Ready model context target must include categorical direction',
    })
  }
  if (value.availability !== 'ready' && value.direction !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['direction'],
      message: 'Non-ready model context target must omit categorical direction',
    })
  }
})

export const learnBriefModelContextPreferencesV1Schema = z.strictObject({
  representation: learnTextSchema(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits).optional(),
  practiceStyle: learnTextSchema(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits).optional(),
  pace: learnExplicitPaceSchema.optional(),
  exampleInterests: z.array(learnExampleInterestSchema)
    .min(1)
    .max(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests)
    .refine(
      values => new Set(values.map(item => item.trim().toLowerCase())).size === values.length,
      'Duplicate example interests',
    )
    .optional(),
})

export const learnLearnerBriefModelContextV1Schema = z.strictObject({
  schemaVersion: z.literal(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION),
  targets: z.array(learnBriefModelContextTargetV1Schema)
    .max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxModelContextTargets),
  preferences: learnBriefModelContextPreferencesV1Schema,
}).superRefine((value, ctx) => {
  // Enforce fixed order: primary first, retrieval second, no duplicate target roles.
  let lastRank = -1
  for (const target of value.targets) {
    const rank = target.targetRole === 'primary' ? 0 : 1
    if (rank <= lastRank) {
      ctx.addIssue({
        code: 'custom',
        path: ['targets'],
        message: 'Model context targets must be unique and ordered primary then retrieval',
      })
      break
    }
    lastRank = rank
  }
  const utf8Bytes = new TextEncoder().encode(canonicalLearnJson(value)).byteLength
  if (utf8Bytes > LEARN_V2_LEARNER_BRIEF_LIMITS.maxModelContextUtf8Bytes) {
    ctx.addIssue({
      code: 'custom',
      message: 'Learner Brief modelContext exceeds 2,048 UTF-8 byte ceiling',
    })
  }
})

export type LearnBriefModelContextTargetV1 = z.infer<typeof learnBriefModelContextTargetV1Schema>
export type LearnBriefModelContextPreferencesV1 = z.infer<typeof learnBriefModelContextPreferencesV1Schema>
export type LearnLearnerBriefModelContextV1 = z.infer<typeof learnLearnerBriefModelContextV1Schema>

export function parseLearnLearnerBriefModelContextV1(input: unknown): LearnLearnerBriefModelContextV1 {
  return parseLearnContract(
    learnLearnerBriefModelContextV1Schema,
    input,
    LEARN_V2_LEARNER_BRIEF_LIMITS.maxModelContextUtf8Bytes,
  )
}

export function canonicalLearnBriefModelContextDigest(modelContext: LearnLearnerBriefModelContextV1): string {
  return sha256LearnDigest(parseLearnLearnerBriefModelContextV1(modelContext))
}

export const learnLearnerBriefSchema = z.strictObject({
  version: z.literal(LEARN_V2_LEARNER_BRIEF_VERSION),
  asOfUtcMs: learnTimestampSchema,
  recentWindowCutoffUtcMs: learnTimestampSchema,
  windowLimited: z.boolean(),
  purpose: z.enum(LEARN_V2_TEACHING_PURPOSES),
  followUpReason: z.enum(LEARN_V2_FOLLOW_UP_REASONS),
  workload: learnBriefWorkloadSchema,
  goal: learnBriefGoalSchema,
  prerequisites: z.array(learnBriefPrerequisiteSummarySchema).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxAncestors),
  recentObservations: z.array(learnBriefObservationSchema).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxRecentObservations),
  retrievalTarget: learnBriefRetrievalTargetSchema,
  remediationDirective: learnRemediationDirectiveSchema.nullable(),
  excerpts: z.strictObject({
    causalAnswer: learnBriefExcerptSchema.nullable(),
    causalPrompt: learnBriefExcerptSchema.nullable(),
    priorExplanation: learnBriefExcerptSchema.nullable(),
    priorWorkedExample: learnBriefExcerptSchema.nullable(),
  }),
  preferences: z.strictObject({
    originatingThreadAlias: aliasSchema.nullable(),
    entries: z.array(learnBriefPreferenceEntrySchema).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences),
  }),
  caseHistory: z.array(learnBriefCaseHistoryEntrySchema).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxRecentInstructionalCases + 1),
  omissions: z.array(learnBriefOmissionSchema).max(16),
  modelContext: learnLearnerBriefModelContextV1Schema.optional(),
}).superRefine((brief, ctx) => {
  if (brief.recentWindowCutoffUtcMs !== Math.max(0, brief.asOfUtcMs - LEARN_V2_LEARNER_BRIEF_LIMITS.recentWindowMs)) {
    ctx.addIssue({ code: 'custom', message: 'Brief recentWindowCutoffUtcMs must match the 30-day window from asOfUtcMs' })
  }
  if (!ALLOWED_FOLLOW_UPS_BY_PURPOSE[brief.purpose].includes(brief.followUpReason)) {
    ctx.addIssue({
      code: 'custom',
      message: `Teaching purpose ${brief.purpose} is incompatible with followUpReason ${brief.followUpReason}`,
    })
  }
  if (brief.purpose === 'remediation' && brief.remediationDirective === null) {
    ctx.addIssue({ code: 'custom', message: 'Remediation brief requires a remediationDirective' })
  }
  if (brief.purpose !== 'remediation' && brief.remediationDirective !== null) {
    ctx.addIssue({ code: 'custom', message: 'Non-remediation brief cannot carry a remediationDirective' })
  }
  if (brief.purpose === 'remediation' && brief.workload.treatment === 'calibration_compact') {
    ctx.addIssue({ code: 'custom', message: 'Remediation takes precedence over compact calibration workload' })
  }
  if (brief.workload.calibrationProof.status === 'valid_compact' && brief.workload.calibrationProof.expiresAt <= brief.asOfUtcMs) {
    ctx.addIssue({ code: 'custom', message: 'Valid compact calibration proof must not be expired as of asOfUtcMs' })
  }
  if (brief.remediationDirective?.measurementContextWithheld) {
    if (brief.excerpts.causalAnswer !== null || brief.excerpts.causalPrompt !== null) {
      ctx.addIssue({ code: 'custom', message: 'Failed Measurement Item answer/prompt must be withheld from teaching brief excerpts' })
    }
  }
  const totalExcerptUnits =
    (brief.excerpts.causalAnswer?.text.length ?? 0)
    + (brief.excerpts.causalPrompt?.text.length ?? 0)
    + (brief.excerpts.priorExplanation?.text.length ?? 0)
    + (brief.excerpts.priorWorkedExample?.text.length ?? 0)
  if (totalExcerptUnits > LEARN_V2_LEARNER_BRIEF_LIMITS.maxTotalExcerptCodeUnits) {
    ctx.addIssue({ code: 'custom', message: 'Combined learner/prior-text excerpts exceed 2,000 code units' })
  }
  if (brief.excerpts.causalPrompt && brief.excerpts.causalPrompt.text.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxCausalPromptCodeUnits) {
    ctx.addIssue({ code: 'custom', message: 'Causal prompt excerpt exceeds 512 code units' })
  }
  if (brief.excerpts.priorExplanation && brief.excerpts.priorExplanation.text.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxPriorExplanationCodeUnits) {
    ctx.addIssue({ code: 'custom', message: 'Prior explanation excerpt exceeds 360 code units' })
  }
  if (brief.excerpts.priorWorkedExample && brief.excerpts.priorWorkedExample.text.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxPriorWorkedExampleCodeUnits) {
    ctx.addIssue({ code: 'custom', message: 'Prior worked example excerpt exceeds 360 code units' })
  }
  // Preferences must follow fixed representation, pace, practice_style order without duplicates.
  let lastPrefIdx = -1
  for (const entry of brief.preferences.entries) {
    const idx = LEARN_V2_PREFERENCE_ORDER.indexOf(entry.key)
    if (idx <= lastPrefIdx) {
      ctx.addIssue({ code: 'custom', message: 'Preferences must be unique and in representation, pace, practice_style order' })
      break
    }
    lastPrefIdx = idx
  }
  if (brief.preferences.entries.length > 0 && brief.preferences.originatingThreadAlias === null) {
    ctx.addIssue({ code: 'custom', message: 'Active preferences require a pinned originating thread alias' })
  }
  if (brief.modelContext !== undefined) {
    const selectedRetrievalAlias = brief.retrievalTarget.status === 'selected'
      ? brief.retrievalTarget.objectiveAlias
      : null
    for (const target of brief.modelContext.targets) {
      if (target.targetRole === 'primary' && target.objectiveAlias !== brief.goal.primaryObjective.alias) {
        ctx.addIssue({
          code: 'custom',
          path: ['modelContext', 'targets'],
          message: 'Model context primary target must match already-selected primary objective',
        })
      }
      if (target.targetRole === 'retrieval') {
        if (selectedRetrievalAlias === null || target.objectiveAlias !== selectedRetrievalAlias) {
          ctx.addIssue({
            code: 'custom',
            path: ['modelContext', 'targets'],
            message: 'Model context retrieval target must match already-selected retrieval objective',
          })
        }
      }
    }
  }
  const utf8Bytes = new TextEncoder().encode(canonicalLearnJson(brief)).byteLength
  if (utf8Bytes > LEARN_V2_LEARNER_BRIEF_LIMITS.maxBriefUtf8Bytes) {
    ctx.addIssue({ code: 'custom', message: 'Learner Brief exceeds 16 KiB canonical UTF-8 JSON ceiling' })
  }
})

export type LearnLearnerBrief = z.infer<typeof learnLearnerBriefSchema>
export type LearnBriefRetrievalTarget = z.infer<typeof learnBriefRetrievalTargetSchema>
export type LearnRemediationDirective = z.infer<typeof learnRemediationDirectiveSchema>
export type LearnExecutionPurposeBranch = z.infer<typeof learnExecutionPurposeBranchSchema>

export type DeriveRemediationDirectiveInput = {
  basisAlias: string
  failedCriterionKeys: readonly string[]
  pinnedRubricCriterionOrder?: readonly string[]
  misconceptionTags: readonly string[]
  taxonomyVersion: string
  scorerVersion: string
  priorInstructionRef: {
    contentDigest: string
    contentRevision: number
    failedCaseAlias: string | null
    teachingMoveRef: string
  } | null
  recordedAt: number
  asOfUtcMs: number
  isMeasurementBasis: boolean
  criterionRevealsReservedSolution?: boolean
}

const REPAIR_BY_TAG: Readonly<Record<AdaptiveMisconceptionTag, Exclude<LearnV2RemediationRepairStrategy, 'reteach_failed_criterion'>>> = {
  missing_required_step: 'trace_steps',
  incorrect_sequence: 'trace_steps',
  calculation_or_unit_error: 'trace_steps',
  confused_concepts: 'contrast_cases',
  scope_overgeneralization: 'contrast_cases',
  unsupported_claim: 'link_evidence',
  evidence_mismatch: 'link_evidence',
  incomplete_transfer: 'worked_transfer',
}

const ALLOWED_MISCONCEPTION_TAG_SET = new Set<string>(ADAPTIVE_MISCONCEPTION_TAGS)

export function deriveRemediationDirective(
  input: DeriveRemediationDirectiveInput,
): { ok: true, value: LearnRemediationDirective } | { ok: false, errorCode: 'remediation_context_unavailable', message: string } {
  if (input.taxonomyVersion !== ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION) {
    return { ok: false, errorCode: 'remediation_context_unavailable', message: 'Misconception taxonomy version is unsupported' }
  }
  const unknownTag = input.misconceptionTags.find(tag => !ALLOWED_MISCONCEPTION_TAG_SET.has(tag))
  if (unknownTag !== undefined) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Misconception tag is outside the allowlisted taxonomy',
    }
  }
  const validKeyPattern = /^[a-z0-9][a-z0-9._:-]{0,63}$/
  const rawFailedSet = new Set(input.failedCriterionKeys.filter(key => validKeyPattern.test(key)))
  let uniqueFailedKeys: string[]
  if (input.pinnedRubricCriterionOrder && input.pinnedRubricCriterionOrder.length > 0) {
    // Preserve exact pinned rubric order and restrict measurement criteria to public capability-level keys.
    const pinnedUnique = [...new Set(input.pinnedRubricCriterionOrder.filter(key => validKeyPattern.test(key)))]
    uniqueFailedKeys = pinnedUnique.filter(key => rawFailedSet.has(key))
  }
  else {
    uniqueFailedKeys = [...rawFailedSet]
  }
  const safeFailedKeys = input.isMeasurementBasis && input.criterionRevealsReservedSolution ? [] : uniqueFailedKeys.slice(0, 8)

  const tagSet = new Set(input.misconceptionTags)
  const orderedAllowedTags: AdaptiveMisconceptionTag[] = []
  for (const tag of ADAPTIVE_MISCONCEPTION_TAGS) {
    if (tagSet.has(tag)) orderedAllowedTags.push(tag)
  }

  if (safeFailedKeys.length === 0 && orderedAllowedTags.length === 0) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Neither safe failed-criterion keys nor allowlisted error tags are available',
    }
  }

  const firstTag = orderedAllowedTags[0]
  const repairStrategy: LearnV2RemediationRepairStrategy = firstTag
    ? REPAIR_BY_TAG[firstTag]
    : 'reteach_failed_criterion'

  const ageMs = Math.max(0, input.asOfUtcMs - input.recordedAt)
  const staleContext = ageMs > LEARN_V2_LEARNER_BRIEF_LIMITS.recentWindowMs

  try {
    const directive = parseLearnContract(learnRemediationDirectiveSchema, {
      basisAlias: input.basisAlias,
      failedCriterionKeys: safeFailedKeys,
      errorTags: orderedAllowedTags,
      taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      scorerVersion: input.scorerVersion,
      repairStrategy,
      priorInstructionRef: input.isMeasurementBasis
        ? (input.priorInstructionRef
            ? { ...input.priorInstructionRef, failedCaseAlias: null }
            : null)
        : input.priorInstructionRef,
      staleContext,
      ageMs,
      measurementContextWithheld: input.isMeasurementBasis,
    })
    return { ok: true, value: directive }
  }
  catch {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remediation directive failed strict contract validation',
    }
  }
}

export type BriefRetrievalCandidateObjective = {
  objectiveId: string
  blueprintRevisionId: string
  title: string
  capability: string
  depth: 'foundational' | 'working' | 'advanced'
}

export type BriefRetrievalExplicitLink = {
  objectiveId: string
  order: number
  blueprintRevisionId?: string | null
  priorDeliveryExposureId?: string | null
  persistedSelectionMode?: 'prior_exposure' | 'prerequisite_review' | 'legacy' | null
}

export type BriefPriorTeachingExposure = {
  exposureId: string
  objectiveId: string
  blueprintRevisionId: string
  purpose: 'teaching' | 'practice'
  status: 'granted' | 'acknowledged' | 'known'
  deliveredAt: number
}

export type SelectBriefRetrievalTargetInput = {
  primaryObjectiveId: string
  blueprintRevisionId: string
  objectives: ReadonlyArray<BriefRetrievalCandidateObjective>
  explicitLinks: ReadonlyArray<BriefRetrievalExplicitLink>
  explicitLinksOverflow?: boolean
  historyStatus: 'prospective_complete' | 'unknown' | 'incomplete' | 'ambiguous'
  priorTeachingExposures: ReadonlyArray<BriefPriorTeachingExposure>
  authorizedSourceSnapshotIdsByObjectiveId: Readonly<Record<string, readonly string[]>>
}

export type SelectBriefRetrievalTargetResult =
  | {
    status: 'selected'
    selectionMode: 'explicit_link' | 'prior_other_objective' | 'same_objective_recall'
    objectiveId: string
    title: string
    capability: string
    depth: 'foundational' | 'working' | 'advanced'
    priorDeliveryExposureId: string
    priorDeliveredAt: number
    sourceSnapshotIds: string[]
    shouldPersistLink: boolean
  }
  | {
    status: 'not_applicable_no_prior_teaching'
    shouldPersistLink: false
  }
  | {
    status: 'retrieval_target_unknown'
    reasonCode: 'history_unknown' | 'history_incomplete' | 'ambiguous_history'
    shouldPersistLink: false
  }
  | {
    status: 'retrieval_evidence_unavailable'
    objectiveId: string
    reasonCode: 'retrieval_evidence_unavailable' | 'source_unavailable' | 'invalid_retrieval_link' | 'stale_retrieval_link'
    shouldPersistLink: false
  }

/**
 * Deterministic bounded prior-delivery retrieval selection algorithm (#371 + #389):
 * 1. Explicit links (<= 15 + overflow sentinel): validate scope/order/uniqueness/prior delivery/sources; fail explicitly if invalid/stale.
 * 2. No link + prospective_complete history: newest server-delivered other objective in the same Blueprint (binary objectiveId tie-break).
 * 3. No other objective delivered: same_objective_recall if primary was previously taught; else not_applicable_no_prior_teaching (entry_recall/no_prior_target).
 *    Unknown/incomplete/ambiguous history returns explicit retrieval_target_unknown, never not_applicable_no_prior_teaching.
 */
export function selectBriefRetrievalTarget(
  input: SelectBriefRetrievalTargetInput,
): SelectBriefRetrievalTargetResult {
  const objectivesById = new Map<string, BriefRetrievalCandidateObjective>()
  for (const obj of input.objectives) {
    if (obj.blueprintRevisionId !== input.blueprintRevisionId) continue
    objectivesById.set(obj.objectiveId, obj)
  }

  // Deduplicate and index admitted prior teaching/practice exposures per objective and by exposureId.
  const exposuresById = new Map<string, BriefPriorTeachingExposure>()
  const latestExposureByObjectiveId = new Map<string, BriefPriorTeachingExposure>()
  for (const exposure of input.priorTeachingExposures) {
    if (exposure.blueprintRevisionId !== input.blueprintRevisionId) continue
    if (exposure.purpose !== 'teaching' && exposure.purpose !== 'practice') continue
    if (exposure.status !== 'granted' && exposure.status !== 'acknowledged' && exposure.status !== 'known') continue
    if (!Number.isSafeInteger(exposure.deliveredAt) || exposure.deliveredAt < 0) continue
    exposuresById.set(exposure.exposureId, exposure)
    const current = latestExposureByObjectiveId.get(exposure.objectiveId)
    if (
      !current
      || exposure.deliveredAt > current.deliveredAt
      || (exposure.deliveredAt === current.deliveredAt && binaryCompare(exposure.exposureId, current.exposureId) < 0)
    ) {
      latestExposureByObjectiveId.set(exposure.objectiveId, exposure)
    }
  }

  const authorizedSourcesFor = (objectiveId: string): string[] => {
    const raw = input.authorizedSourceSnapshotIdsByObjectiveId[objectiveId] ?? []
    return [...new Set(raw)].sort(binaryCompare)
  }

  // Step 1: Explicit retrieval links exist -> validate strictly, never silently retarget.
  if (input.explicitLinksOverflow || input.explicitLinks.length > 0) {
    if (input.explicitLinksOverflow || input.explicitLinks.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxAncestors + 1) {
      return {
        status: 'retrieval_evidence_unavailable',
        objectiveId: input.primaryObjectiveId,
        reasonCode: 'invalid_retrieval_link',
        shouldPersistLink: false,
      }
    }
    const seenLinkObjectives = new Set<string>()
    for (const link of input.explicitLinks) {
      if (!Number.isSafeInteger(link.order) || link.order < 0) {
        return {
          status: 'retrieval_evidence_unavailable',
          objectiveId: objectivesById.has(link.objectiveId) ? link.objectiveId : input.primaryObjectiveId,
          reasonCode: 'invalid_retrieval_link',
          shouldPersistLink: false,
        }
      }
      if (seenLinkObjectives.has(link.objectiveId)) {
        return {
          status: 'retrieval_evidence_unavailable',
          objectiveId: objectivesById.has(link.objectiveId) ? link.objectiveId : input.primaryObjectiveId,
          reasonCode: 'invalid_retrieval_link',
          shouldPersistLink: false,
        }
      }
      seenLinkObjectives.add(link.objectiveId)
      if (link.blueprintRevisionId !== undefined && link.blueprintRevisionId !== null && link.blueprintRevisionId !== input.blueprintRevisionId) {
        return {
          status: 'retrieval_evidence_unavailable',
          objectiveId: input.primaryObjectiveId,
          reasonCode: 'stale_retrieval_link',
          shouldPersistLink: false,
        }
      }
      if (!objectivesById.has(link.objectiveId)) {
        return {
          status: 'retrieval_evidence_unavailable',
          objectiveId: input.primaryObjectiveId,
          reasonCode: 'stale_retrieval_link',
          shouldPersistLink: false,
        }
      }
    }

    const sortedLinks = [...input.explicitLinks].sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order
      return binaryCompare(a.objectiveId, b.objectiveId)
    })
    const chosen = sortedLinks[0]!
    const targetObj = objectivesById.get(chosen.objectiveId)!

    let priorExposure: BriefPriorTeachingExposure | undefined
    if (chosen.priorDeliveryExposureId) {
      const pinned = exposuresById.get(chosen.priorDeliveryExposureId)
      if (!pinned || pinned.objectiveId !== chosen.objectiveId) {
        return {
          status: 'retrieval_evidence_unavailable',
          objectiveId: targetObj.objectiveId,
          reasonCode: 'stale_retrieval_link',
          shouldPersistLink: false,
        }
      }
      priorExposure = pinned
    }
    else {
      priorExposure = latestExposureByObjectiveId.get(chosen.objectiveId)
      if (!priorExposure) {
        return {
          status: 'retrieval_evidence_unavailable',
          objectiveId: targetObj.objectiveId,
          reasonCode: 'stale_retrieval_link',
          shouldPersistLink: false,
        }
      }
    }

    const sources = authorizedSourcesFor(targetObj.objectiveId)
    if (sources.length === 0) {
      return {
        status: 'retrieval_evidence_unavailable',
        objectiveId: targetObj.objectiveId,
        reasonCode: 'retrieval_evidence_unavailable',
        shouldPersistLink: false,
      }
    }

    const resolvedSelectionMode: 'explicit_link' | 'prior_other_objective' | 'same_objective_recall' =
      chosen.persistedSelectionMode === 'prior_exposure'
        ? (targetObj.objectiveId === input.primaryObjectiveId ? 'same_objective_recall' : 'prior_other_objective')
        : 'explicit_link'

    return {
      status: 'selected',
      selectionMode: resolvedSelectionMode,
      objectiveId: targetObj.objectiveId,
      title: targetObj.title,
      capability: targetObj.capability,
      depth: targetObj.depth,
      priorDeliveryExposureId: priorExposure.exposureId,
      priorDeliveredAt: priorExposure.deliveredAt,
      sourceSnapshotIds: sources,
      shouldPersistLink: false,
    }
  }

  // Step 2 & 3: No explicit link -> require known prospective exposure history.
  if (input.historyStatus !== 'prospective_complete') {
    const reasonCode = input.historyStatus === 'incomplete'
      ? 'history_incomplete' as const
      : input.historyStatus === 'ambiguous'
        ? 'ambiguous_history' as const
        : 'history_unknown' as const
    return {
      status: 'retrieval_target_unknown',
      reasonCode,
      shouldPersistLink: false,
    }
  }

  // Step 2: Most recently server-delivered instructional objective different from primary, tied by binary objectiveId.
  const otherCandidates: Array<{ objective: BriefRetrievalCandidateObjective, exposure: BriefPriorTeachingExposure }> = []
  for (const obj of objectivesById.values()) {
    if (obj.objectiveId === input.primaryObjectiveId) continue
    const exposure = latestExposureByObjectiveId.get(obj.objectiveId)
    if (!exposure) continue
    otherCandidates.push({ objective: obj, exposure })
  }
  otherCandidates.sort((a, b) => {
    if (b.exposure.deliveredAt !== a.exposure.deliveredAt) {
      return b.exposure.deliveredAt - a.exposure.deliveredAt
    }
    return binaryCompare(a.objective.objectiveId, b.objective.objectiveId)
  })

  if (otherCandidates.length > 0) {
    const winner = otherCandidates[0]!
    const sources = authorizedSourcesFor(winner.objective.objectiveId)
    if (sources.length === 0) {
      // Do not replace a known but source-unavailable earlier target with entry_recall fallback.
      return {
        status: 'retrieval_evidence_unavailable',
        objectiveId: winner.objective.objectiveId,
        reasonCode: 'retrieval_evidence_unavailable',
        shouldPersistLink: false,
      }
    }
    return {
      status: 'selected',
      selectionMode: 'prior_other_objective',
      objectiveId: winner.objective.objectiveId,
      title: winner.objective.title,
      capability: winner.objective.capability,
      depth: winner.objective.depth,
      priorDeliveryExposureId: winner.exposure.exposureId,
      priorDeliveredAt: winner.exposure.deliveredAt,
      sourceSnapshotIds: sources,
      shouldPersistLink: true,
    }
  }

  // Step 3a: Primary has earlier instructional delivery -> same_objective_recall.
  const primaryObj = objectivesById.get(input.primaryObjectiveId)
  const primaryExposure = latestExposureByObjectiveId.get(input.primaryObjectiveId)
  if (primaryObj && primaryExposure) {
    const sources = authorizedSourcesFor(primaryObj.objectiveId)
    if (sources.length === 0) {
      return {
        status: 'retrieval_evidence_unavailable',
        objectiveId: primaryObj.objectiveId,
        reasonCode: 'retrieval_evidence_unavailable',
        shouldPersistLink: false,
      }
    }
    return {
      status: 'selected',
      selectionMode: 'same_objective_recall',
      objectiveId: primaryObj.objectiveId,
      title: primaryObj.title,
      capability: primaryObj.capability,
      depth: primaryObj.depth,
      priorDeliveryExposureId: primaryExposure.exposureId,
      priorDeliveredAt: primaryExposure.deliveredAt,
      sourceSnapshotIds: sources,
      shouldPersistLink: true,
    }
  }

  // Step 3b: Prospective history establishes no prior teaching in this Blueprint.
  return {
    status: 'not_applicable_no_prior_teaching',
    shouldPersistLink: false,
  }
}

export type BuildLearnerBriefInput = {
  asOfUtcMs: number
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  workload: z.input<typeof learnBriefWorkloadSchema>
  goal: {
    desiredOutcome?: string | null
    voidTitle?: string | null
    mode?: 'understand' | 'prepare' | 'apply' | 'unknown'
    desiredDepth?: 'overview' | 'working' | 'deep' | 'unknown'
    primaryObjective: {
      objectiveId: string
      title: string
      capability: string
      depth: 'foundational' | 'working' | 'advanced'
    }
    originatingThread?: {
      threadId: string
      threadRevision: number
      intent: 'understand' | 'prepare' | 'build' | 'master' | 'refresh' | 'explore'
      outcome?: string | null
    } | null
  }
  prerequisites: ReadonlyArray<{
    objectiveId: string
    state: z.infer<typeof masteryStateSchema>
    proofAvailability: 'available' | 'unavailable' | 'unknown'
    proofRevision: number | null
    lastPerformanceAt: number | null
  }>
  observations: ReadonlyArray<{
    identity: string
    targetRole: 'primary' | 'retrieval'
    isRemedialBasis?: boolean
    isMeasurementObservation?: boolean
    criterionRevealsReservedSolution?: boolean
    stage: z.infer<typeof learnBriefObservationSchema>['stage']
    acceptedAt: number
    gradingStatus: 'ungraded_formative' | 'pending_score' | 'scored'
    validityStatus: 'valid' | 'excluded' | 'unknown' | 'not_applicable'
    assistanceAtSeal: 'unassisted' | 'assisted' | 'unknown'
    criterionOutcomes: Array<{ key: string, awarded: boolean }>
    confidence?: number | null
  }>
  windowLimitedHint?: boolean
  retrievalTarget:
    | {
      status: 'selected'
      selectionMode: 'explicit_link' | 'prior_other_objective' | 'same_objective_recall'
      objectiveId: string
      title: string
      capability: string
      depth: 'foundational' | 'working' | 'advanced'
      priorDeliveryExposureId: string
      priorDeliveredAt: number
      sourceSnapshotIds: readonly string[]
    }
    | { status: 'not_applicable_no_prior_teaching' }
    | { status: 'retrieval_target_unknown', reasonCode: 'history_unknown' | 'history_incomplete' | 'ambiguous_history' }
    | { status: 'retrieval_evidence_unavailable', objectiveId: string, reasonCode: 'retrieval_evidence_unavailable' | 'source_unavailable' | 'invalid_retrieval_link' | 'stale_retrieval_link' }
  remediation?: {
    basisIdentity: string
    cause: Parameters<typeof parseLearnMasteryRemedialCause>[0]
    pinnedRubricCriterionOrder?: readonly string[]
    taxonomyVersion: string
    scorerVersion: string
    priorInstructionPin?: z.input<typeof learnMasteryPriorInstructionPinSchema> | null
    priorContentDigest?: string | null
    priorTeachingMoveRef?: string | null
    isMeasurementBasis: boolean
    criterionRevealsReservedSolution?: boolean
    resolvedLater?: boolean
    excerpts?: {
      causalAnswer?: { text: string, sourceDigest: string } | null
      causalPrompt?: { text: string, sourceDigest: string } | null
      priorExplanation?: { text: string, sourceDigest: string } | null
      priorWorkedExample?: { text: string, sourceDigest: string } | null
    }
  } | null
  preferences?: {
    originatingThreadId: string
    entries: ReadonlyArray<{
      key: LearnV2PreferenceKey
      value: string | null
      state: 'active' | 'disabled'
      revision: number
    }>
  } | null
  caseHistory?: ReadonlyArray<{
    caseId: string
    digest: string
    role: 'causal_failed' | 'recent_instructional'
    exposedAt: number
    usageClass?: 'instructional' | 'measurement_reserved' | 'unknown'
  }>
  allSourceSnapshotIds?: readonly string[]
  modelContext?: BuildLearnerBriefModelContextInput | null
  pinnedModelContextOverflow?: boolean
}

export type BuildLearnerBriefModelContextTargetInput = Readonly<{
  targetRole: 'primary' | 'retrieval'
  objectiveId: string
  conceptId: string
  capabilityId: string
  availability: LearnKnowledgeUncertainty
  direction?: 'more_passes' | 'balanced' | 'more_failures' | 'none' | null
  supportAvailability: LearnSupportAvailability
  supportReasonCodes: readonly string[]
  recurringMisconceptionTags: readonly string[]
}>

export type BuildLearnerBriefModelContextInput = Readonly<{
  targets: readonly BuildLearnerBriefModelContextTargetInput[]
  preferences?: Readonly<{
    representation?: string | null
    practiceStyle?: string | null
    pace?: LearnExplicitPace | string | null
    exampleInterests?: readonly string[] | null
  }> | null
}>

export type BuildLearnerBriefResult =
  | {
    ok: true
    brief: LearnLearnerBrief
    digest: string
    utf8Bytes: number
    sourceAliases: Record<string, string>
    objectiveAliases: Record<string, string>
    selectedObservationIdentities: string[]
  }
  | {
    ok: false
    errorCode: LearnV2GenerationFailureReason
    message: string
  }

function binaryCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function buildStableAliases(ids: readonly string[], prefix: string): Map<string, string> {
  const uniqueSorted = [...new Set(ids)].sort(binaryCompare)
  const map = new Map<string, string>()
  uniqueSorted.forEach((id, idx) => {
    map.set(id, `${prefix}_${String(idx + 1).padStart(2, '0')}`)
  })
  return map
}

export function buildLearnerBrief(
  input: BuildLearnerBriefInput,
  options?: { maxBriefUtf8Bytes?: number, maxModelContextUtf8Bytes?: number },
): BuildLearnerBriefResult {
  const maxBriefUtf8Bytes = Math.min(
    options?.maxBriefUtf8Bytes ?? LEARN_V2_LEARNER_BRIEF_LIMITS.maxBriefUtf8Bytes,
    LEARN_V2_LEARNER_BRIEF_LIMITS.maxBriefUtf8Bytes,
  )
  const maxModelContextUtf8Bytes = Math.min(
    options?.maxModelContextUtf8Bytes ?? LEARN_V2_LEARNER_BRIEF_LIMITS.maxModelContextUtf8Bytes,
    LEARN_V2_LEARNER_BRIEF_LIMITS.maxModelContextUtf8Bytes,
  )
  if (!Number.isSafeInteger(input.asOfUtcMs) || input.asOfUtcMs < 0) {
    return { ok: false, errorCode: 'candidate_invalid', message: 'asOfUtcMs must be a valid server timestamp' }
  }
  const cutoff = Math.max(0, input.asOfUtcMs - LEARN_V2_LEARNER_BRIEF_LIMITS.recentWindowMs)

  // Assign deterministic objective and source aliases sorted by ID.
  const objectiveIds = [
    input.goal.primaryObjective.objectiveId,
    ...input.prerequisites.map(p => p.objectiveId),
    ...(input.retrievalTarget.status === 'selected' || input.retrievalTarget.status === 'retrieval_evidence_unavailable'
      ? [input.retrievalTarget.objectiveId]
      : []),
  ]
  const objectiveAliases = buildStableAliases(objectiveIds, 'obj')

  const sourceIds = [
    ...(input.allSourceSnapshotIds ?? []),
    ...(input.retrievalTarget.status === 'selected' ? input.retrievalTarget.sourceSnapshotIds : []),
  ]
  if (new Set(sourceIds).size > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources) {
    return { ok: false, errorCode: 'generation_input_too_large', message: 'Selected source snapshots exceed 64 ceiling' }
  }
  const sourceAliases = buildStableAliases(sourceIds, 'src')

  // Prerequisites sorted by objectiveId (max 14), rejecting self-references and conflicting duplicates.
  const prereqByObjectiveId = new Map<string, BuildLearnerBriefInput['prerequisites'][number]>()
  for (const prereq of input.prerequisites) {
    if (prereq.objectiveId === input.goal.primaryObjective.objectiveId) {
      return { ok: false, errorCode: 'candidate_invalid', message: 'Primary objective cannot appear in prerequisites' }
    }
    const existing = prereqByObjectiveId.get(prereq.objectiveId)
    if (existing) {
      if (canonicalLearnJson(existing) !== canonicalLearnJson(prereq)) {
        return { ok: false, errorCode: 'candidate_invalid', message: 'Conflicting duplicate prerequisite summary entries' }
      }
      continue
    }
    prereqByObjectiveId.set(prereq.objectiveId, prereq)
  }
  if (prereqByObjectiveId.size > LEARN_V2_LEARNER_BRIEF_LIMITS.maxAncestors) {
    return { ok: false, errorCode: 'generation_input_too_large', message: 'Prerequisites exceed 14 ancestor ceiling' }
  }
  const sortedPrereqs = [...prereqByObjectiveId.values()]
    .sort((a, b) => binaryCompare(a.objectiveId, b.objectiveId))
    .map(p => ({
      objectiveAlias: objectiveAliases.get(p.objectiveId)!,
      state: p.state,
      proofAvailability: p.proofAvailability,
      proofRevision: p.proofRevision,
      lastPerformanceAgeMs: p.lastPerformanceAt === null ? null : Math.max(0, input.asOfUtcMs - p.lastPerformanceAt),
    }))

  // Observations: deterministically deduplicate by identity using an associative total order
  // over unmutated inputs, then apply basisIdentities post-reduction so input order never matters.
  // Select causal basis first (even outside 30-day window), then newest 2 other primary within window, then newest 1 retrieval within window.
  const gradingRank = (status: 'ungraded_formative' | 'pending_score' | 'scored'): number =>
    status === 'scored' ? 2 : status === 'pending_score' ? 1 : 0
  const basisIdentities = new Set<string>()
  const dedupedByIdentity = new Map<string, BuildLearnerBriefInput['observations'][number]>()
  for (const obs of input.observations) {
    if (obs.isRemedialBasis) basisIdentities.add(obs.identity)
    const existing = dedupedByIdentity.get(obs.identity)
    if (!existing) {
      dedupedByIdentity.set(obs.identity, obs)
      continue
    }
    const obsRank = gradingRank(obs.gradingStatus)
    const existingRank = gradingRank(existing.gradingStatus)
    const obsWins = obsRank !== existingRank
      ? obsRank > existingRank
      : obs.acceptedAt !== existing.acceptedAt
        ? obs.acceptedAt > existing.acceptedAt
        : Boolean(obs.isRemedialBasis) !== Boolean(existing.isRemedialBasis)
          ? Boolean(obs.isRemedialBasis)
          : binaryCompare(canonicalLearnJson(obs), canonicalLearnJson(existing)) < 0
    if (obsWins) {
      dedupedByIdentity.set(obs.identity, obs)
    }
  }
  const allUniqueObs = [...dedupedByIdentity.values()]
    .map(obs => basisIdentities.has(obs.identity) && !obs.isRemedialBasis ? { ...obs, isRemedialBasis: true } : obs)
    .sort((a, b) => {
      if (b.acceptedAt !== a.acceptedAt) return b.acceptedAt - a.acceptedAt
      return binaryCompare(a.identity, b.identity)
    })

  const selectedObs: BuildLearnerBriefInput['observations'][number][] = []
  const selectedIdentities = new Set<string>()

  if (input.purpose === 'remediation') {
    const causalObs = (input.remediation?.basisIdentity
      ? allUniqueObs.find(obs => obs.identity === input.remediation!.basisIdentity)
      : undefined)
      ?? allUniqueObs.find(obs => obs.isRemedialBasis)
    if (causalObs) {
      selectedObs.push(causalObs)
      selectedIdentities.add(causalObs.identity)
    }
  }

  let primaryAdded = 0
  for (const obs of allUniqueObs) {
    if (selectedIdentities.has(obs.identity)) continue
    if (obs.targetRole !== 'primary') continue
    if (obs.acceptedAt < cutoff) continue
    if (primaryAdded < LEARN_V2_LEARNER_BRIEF_LIMITS.maxPrimaryOtherObservations) {
      selectedObs.push(obs)
      selectedIdentities.add(obs.identity)
      primaryAdded++
    }
  }

  for (const obs of allUniqueObs) {
    if (selectedIdentities.has(obs.identity)) continue
    if (obs.targetRole !== 'retrieval') continue
    if (obs.acceptedAt < cutoff) continue
    selectedObs.push(obs)
    selectedIdentities.add(obs.identity)
    break
  }

  const windowLimited = Boolean(input.windowLimitedHint)
    || allUniqueObs.some(obs => !selectedIdentities.has(obs.identity) && obs.acceptedAt < cutoff)

  const obsAliases = buildStableAliases(selectedObs.map(o => o.identity), 'obs')
  const recentObservations = selectedObs.map((obs) => {
    const isMeasurementStage = obs.stage === 'measurement_cold'
      || obs.stage === 'measurement_delayed'
      || obs.isMeasurementObservation === true
    const criterionOutcomes = isMeasurementStage && obs.criterionRevealsReservedSolution
      ? []
      : obs.criterionOutcomes.slice(0, 8)
    return {
      observationAlias: obsAliases.get(obs.identity)!,
      targetRole: obs.targetRole,
      stage: obs.stage,
      acceptedAt: obs.acceptedAt,
      ageMs: Math.max(0, input.asOfUtcMs - obs.acceptedAt),
      outsideRecentWindow: obs.acceptedAt < cutoff,
      gradingStatus: obs.gradingStatus,
      validityStatus: obs.validityStatus,
      assistanceAtSeal: obs.assistanceAtSeal,
      criterionOutcomes,
      confidence: obs.confidence === undefined || obs.confidence === null ? ('not_collected' as const) : obs.confidence,
    }
  })

  // Retrieval target
  let retrievalTarget: LearnBriefRetrievalTarget
  if (input.retrievalTarget.status === 'selected') {
    const mappedSources = [...new Set(input.retrievalTarget.sourceSnapshotIds)]
      .sort(binaryCompare)
      .map(id => sourceAliases.get(id)!)
    if (mappedSources.length === 0) {
      return { ok: false, errorCode: 'retrieval_evidence_unavailable', message: 'Selected retrieval target has no authorized sources' }
    }
    retrievalTarget = {
      status: 'selected',
      selectionMode: input.retrievalTarget.selectionMode,
      objectiveAlias: objectiveAliases.get(input.retrievalTarget.objectiveId)!,
      title: input.retrievalTarget.title.trim(),
      capability: input.retrievalTarget.capability.trim(),
      depth: input.retrievalTarget.depth,
      priorDeliveryRef: {
        exposureAlias: `exp_${sha256LearnHex(input.retrievalTarget.priorDeliveryExposureId).slice(0, 12)}`,
        deliveredAt: input.retrievalTarget.priorDeliveredAt,
      },
      evidenceGroupAlias: 'retrieval',
      sourceAliases: mappedSources,
      taskApplicable: true,
    }
  }
  else if (input.retrievalTarget.status === 'not_applicable_no_prior_teaching') {
    retrievalTarget = {
      status: 'not_applicable_no_prior_teaching',
      selectionMode: 'entry_recall',
      marker: 'no_prior_target',
      evidenceGroupAlias: 'primary',
      taskApplicable: false,
    }
  }
  else if (input.retrievalTarget.status === 'retrieval_target_unknown') {
    retrievalTarget = {
      status: 'retrieval_target_unknown',
      reasonCode: input.retrievalTarget.reasonCode,
      evidenceGroupAlias: 'primary',
      taskApplicable: false,
    }
  }
  else {
    retrievalTarget = {
      status: 'retrieval_evidence_unavailable',
      objectiveAlias: objectiveAliases.get(input.retrievalTarget.objectiveId)!,
      reasonCode: input.retrievalTarget.reasonCode,
      evidenceGroupAlias: 'retrieval',
      taskApplicable: false,
    }
  }

  // Case history: causal case first (non-measurement instructional only), plus up to 8 deduplicated newest-first instructional cases.
  // Reserved measurement cases and unknown-class cases are strictly excluded from teaching briefs.
  const isMeasurementRemediation = input.purpose === 'remediation' && input.remediation?.isMeasurementBasis === true
  const caseMap = new Map<string, NonNullable<BuildLearnerBriefInput['caseHistory']>[number]>()
  for (const item of input.caseHistory ?? []) {
    if (item.usageClass === 'measurement_reserved' || item.usageClass === 'unknown') continue
    if (isMeasurementRemediation && item.role === 'causal_failed') continue
    const existing = caseMap.get(item.caseId)
    if (!existing) {
      caseMap.set(item.caseId, item)
      continue
    }
    const itemCausal = item.role === 'causal_failed'
    const existingCausal = existing.role === 'causal_failed'
    if (itemCausal && !existingCausal) {
      caseMap.set(item.caseId, item)
    }
    else if (itemCausal === existingCausal) {
      if (
        item.exposedAt > existing.exposedAt
        || (item.exposedAt === existing.exposedAt && binaryCompare(canonicalLearnJson(item), canonicalLearnJson(existing)) < 0)
      ) {
        caseMap.set(item.caseId, item)
      }
    }
  }
  const caseAliases = buildStableAliases([...caseMap.keys()], 'case')
  const sortedCases = [...caseMap.values()].sort((a, b) => {
    if (a.role === 'causal_failed' && b.role !== 'causal_failed') return -1
    if (b.role === 'causal_failed' && a.role !== 'causal_failed') return 1
    if (b.exposedAt !== a.exposedAt) return b.exposedAt - a.exposedAt
    return binaryCompare(a.caseId, b.caseId)
  })
  const causalCases = sortedCases.filter(c => c.role === 'causal_failed').slice(0, 1)
  const instructionalCases = sortedCases.filter(c => c.role === 'recent_instructional').slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxRecentInstructionalCases)
  const caseHistory = [...causalCases, ...instructionalCases].map(c => ({
    caseAlias: caseAliases.get(c.caseId)!,
    digest: c.digest,
    role: c.role,
    exposedAt: c.exposedAt,
  }))

  // Remediation directive + bounded excerpts
  const omissions: Array<{ field: LearnV2BriefOmissionField, reason: LearnV2BriefOmissionReason }> = []
  const pushOmission = (field: LearnV2BriefOmissionField, reason: LearnV2BriefOmissionReason) => {
    if (!omissions.some(o => o.field === field && o.reason === reason)) {
      omissions.push({ field, reason })
    }
  }
  let remediationDirective: LearnRemediationDirective | null = null
  const excerpts: LearnLearnerBrief['excerpts'] = {
    causalAnswer: null,
    causalPrompt: null,
    priorExplanation: null,
    priorWorkedExample: null,
  }

  if (input.purpose === 'remediation') {
    if (!input.remediation) {
      return { ok: false, errorCode: 'remediation_context_unavailable', message: 'Remediation requires a real scored remedial basis' }
    }
    if (input.remediation.resolvedLater) {
      return { ok: false, errorCode: 'stale_brief_input', message: 'Remediation basis is obsolete due to a later resolving outcome' }
    }
    let parsedCause: ReturnType<typeof parseLearnMasteryRemedialCause>
    try {
      parsedCause = parseLearnMasteryRemedialCause(input.remediation.cause)
    }
    catch {
      return { ok: false, errorCode: 'remediation_context_unavailable', message: 'Remedial cause does not satisfy the frozen schema' }
    }
    let priorPin: z.infer<typeof learnMasteryPriorInstructionPinSchema> | null = null
    if (input.remediation.priorInstructionPin) {
      const parsedPin = learnMasteryPriorInstructionPinSchema.safeParse(input.remediation.priorInstructionPin)
      if (!parsedPin.success) {
        return { ok: false, errorCode: 'remediation_context_unavailable', message: 'Prior instruction pin does not satisfy the frozen schema' }
      }
      priorPin = parsedPin.data
    }
    const failedCaseId = priorPin?.applicationCaseRef ?? null
    const derived = deriveRemediationDirective({
      basisAlias: `basis_${sha256LearnHex(input.remediation.basisIdentity).slice(0, 12)}`,
      failedCriterionKeys: parsedCause.failedCriterionKeys,
      pinnedRubricCriterionOrder: input.remediation.pinnedRubricCriterionOrder,
      misconceptionTags: parsedCause.misconceptionTags ?? [],
      taxonomyVersion: input.remediation.taxonomyVersion,
      scorerVersion: input.remediation.scorerVersion,
      priorInstructionRef: priorPin && input.remediation.priorContentDigest
        ? {
            contentDigest: input.remediation.priorContentDigest,
            contentRevision: priorPin.contentRevision,
            failedCaseAlias: failedCaseId ? (caseAliases.get(failedCaseId) ?? `case_${sha256LearnHex(failedCaseId).slice(0, 10)}`) : null,
            teachingMoveRef: input.remediation.priorTeachingMoveRef ?? 'learn-v2.teaching-move.v1',
          }
        : null,
      recordedAt: parsedCause.recordedAt,
      asOfUtcMs: input.asOfUtcMs,
      isMeasurementBasis: input.remediation.isMeasurementBasis,
      criterionRevealsReservedSolution: input.remediation.criterionRevealsReservedSolution,
    })
    if (!derived.ok) return derived
    remediationDirective = derived.value

    const applyExcerpt = (
      raw: { text: string, sourceDigest: string } | null | undefined,
      limit: number,
      omissionField: LearnV2BriefOmissionField,
    ) => {
      if (!raw || !raw.text.trim()) return null
      if (containsProtectedGenerationContent(raw.text)) {
        pushOmission(omissionField, 'protected_content_omitted')
        return null
      }
      const bounded = truncateCodeUnitsSafe(raw.text, limit)
      return { ...bounded, sourceDigest: raw.sourceDigest }
    }

    if (input.remediation.isMeasurementBasis) {
      // Strictly withhold failed Measurement Item answer and prompt; safe prior instructional excerpts remain permitted.
      pushOmission('causal_response_excerpt', 'measurement_context_withheld')
      pushOmission('causal_prompt_excerpt', 'measurement_context_withheld')
      if (input.remediation.excerpts) {
        excerpts.priorExplanation = applyExcerpt(input.remediation.excerpts.priorExplanation, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPriorExplanationCodeUnits, 'prior_lesson_excerpts')
        excerpts.priorWorkedExample = applyExcerpt(input.remediation.excerpts.priorWorkedExample, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPriorWorkedExampleCodeUnits, 'prior_lesson_excerpts')
      }
    }
    else if (input.remediation.excerpts) {
      const ex = input.remediation.excerpts
      excerpts.causalAnswer = applyExcerpt(ex.causalAnswer, LEARN_V2_LEARNER_BRIEF_LIMITS.maxCausalAnswerCodeUnits, 'causal_response_excerpt')
      excerpts.causalPrompt = applyExcerpt(ex.causalPrompt, LEARN_V2_LEARNER_BRIEF_LIMITS.maxCausalPromptCodeUnits, 'causal_prompt_excerpt')
      excerpts.priorExplanation = applyExcerpt(ex.priorExplanation, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPriorExplanationCodeUnits, 'prior_lesson_excerpts')
      excerpts.priorWorkedExample = applyExcerpt(ex.priorWorkedExample, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPriorWorkedExampleCodeUnits, 'prior_lesson_excerpts')
    }
  }
  else if (input.remediation) {
    return { ok: false, errorCode: 'candidate_invalid', message: 'Non-remediation brief cannot accept remediation context' }
  }

  // Goal excerpt (scan both desiredOutcome and voidTitle fallback for protected content)
  let desiredOutcome: LearnLearnerBrief['goal']['desiredOutcome']
  if (input.goal.desiredOutcome && input.goal.desiredOutcome.trim()) {
    if (containsProtectedGenerationContent(input.goal.desiredOutcome)) {
      pushOmission('goal_excerpt', 'protected_content_omitted')
      desiredOutcome = { status: 'omitted', reason: 'protected_content_omitted' }
    }
    else {
      const bounded = truncateCodeUnitsSafe(input.goal.desiredOutcome, LEARN_V2_LEARNER_BRIEF_LIMITS.maxGoalCodeUnits)
      desiredOutcome = { status: 'explicit', excerpt: bounded.text, truncated: bounded.truncated }
    }
  }
  else if (input.goal.voidTitle && input.goal.voidTitle.trim()) {
    if (containsProtectedGenerationContent(input.goal.voidTitle)) {
      pushOmission('goal_excerpt', 'protected_content_omitted')
      desiredOutcome = { status: 'omitted', reason: 'protected_content_omitted' }
    }
    else {
      desiredOutcome = { status: 'void_title_fallback', label: truncateCodeUnitsSafe(input.goal.voidTitle, 200).text }
    }
  }
  else {
    desiredOutcome = { status: 'unknown' }
  }

  const originatingThreadAlias = input.goal.originatingThread
    ? `thread_${sha256LearnHex(input.goal.originatingThread.threadId).slice(0, 12)}`
    : null

  // Explicit active preferences in fixed representation, pace, practice_style order.
  const prefEntries: Array<{ key: LearnV2PreferenceKey, value: string, revision: number }> = []
  let prefThreadAlias: string | null = null
  if (input.preferences) {
    prefThreadAlias = input.goal.originatingThread && input.goal.originatingThread.threadId === input.preferences.originatingThreadId
      ? originatingThreadAlias
      : `thread_${sha256LearnHex(input.preferences.originatingThreadId).slice(0, 12)}`
    const byKey = new Map<LearnV2PreferenceKey, NonNullable<BuildLearnerBriefInput['preferences']>['entries'][number]>()
    for (const entry of input.preferences.entries) {
      const existing = byKey.get(entry.key)
      if (
        !existing
        || entry.revision > existing.revision
        || (entry.revision === existing.revision && binaryCompare(canonicalLearnJson(entry), canonicalLearnJson(existing)) < 0)
      ) {
        byKey.set(entry.key, entry)
      }
    }
    for (const key of LEARN_V2_PREFERENCE_ORDER) {
      const row = byKey.get(key)
      if (!row || row.state !== 'active' || !row.value || !row.value.trim()) continue
      if (containsProtectedGenerationContent(row.value)) {
        pushOmission('preference_text', 'protected_content_omitted')
        continue
      }
      prefEntries.push({
        key,
        value: truncateCodeUnitsSafe(row.value, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferenceCodeUnits).text,
        revision: row.revision,
      })
    }
  }

  // Remediation overrides compact workload; expired calibration proofs downgrade to standard workload.
  let rawWorkload: z.infer<typeof learnBriefWorkloadSchema>
  try {
    rawWorkload = parseLearnContract(learnBriefWorkloadSchema, input.workload)
  }
  catch {
    return { ok: false, errorCode: 'candidate_invalid', message: 'Learner Brief workload does not satisfy the frozen schema' }
  }
  let workload: LearnLearnerBrief['workload']
  if (input.purpose === 'remediation' && rawWorkload.treatment === 'calibration_compact') {
    workload = {
      treatment: 'standard',
      effectiveScheduledMinutes: Math.max(25, rawWorkload.effectiveScheduledMinutes),
      calibrationProof: {
        status: 'invalidated_by_remediation',
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        reasonCode: 'remediation_precedence',
      },
    }
  }
  else if (rawWorkload.calibrationProof.status === 'valid_compact' && rawWorkload.calibrationProof.expiresAt <= input.asOfUtcMs) {
    workload = {
      treatment: 'standard',
      effectiveScheduledMinutes: Math.max(25, rawWorkload.effectiveScheduledMinutes),
      calibrationProof: {
        status: 'expired',
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        reasonCode: 'calibration_proof_expired',
      },
    }
  }
  else {
    workload = rawWorkload
  }

  const trimmedThreadOutcome = input.goal.originatingThread?.outcome?.trim() ?? ''
  let threadOutcomeExcerpt: string | null = null
  if (trimmedThreadOutcome.length > 0) {
    if (containsProtectedGenerationContent(trimmedThreadOutcome)) {
      pushOmission('goal_excerpt', 'protected_content_omitted')
    }
    else {
      threadOutcomeExcerpt = truncateCodeUnitsSafe(trimmedThreadOutcome, 240).text
    }
  }
  const candidateBrief: LearnLearnerBrief = {
    version: LEARN_V2_LEARNER_BRIEF_VERSION,
    asOfUtcMs: input.asOfUtcMs,
    recentWindowCutoffUtcMs: cutoff,
    windowLimited,
    purpose: input.purpose,
    followUpReason: input.followUpReason,
    workload,
    goal: {
      desiredOutcome,
      mode: input.goal.mode ?? 'unknown',
      desiredDepth: input.goal.desiredDepth ?? 'unknown',
      primaryObjective: {
        alias: objectiveAliases.get(input.goal.primaryObjective.objectiveId)!,
        title: input.goal.primaryObjective.title.trim(),
        capability: input.goal.primaryObjective.capability.trim(),
        depth: input.goal.primaryObjective.depth,
      },
      originatingThreadIntent: input.goal.originatingThread
        ? {
            threadAlias: originatingThreadAlias!,
            threadRevision: input.goal.originatingThread.threadRevision,
            intent: input.goal.originatingThread.intent,
            outcomeExcerpt: threadOutcomeExcerpt,
          }
        : null,
    },
    prerequisites: sortedPrereqs,
    recentObservations,
    retrievalTarget,
    remediationDirective,
    excerpts,
    preferences: {
      originatingThreadAlias: prefEntries.length > 0 ? prefThreadAlias : null,
      entries: prefEntries,
    },
    caseHistory,
    omissions,
  }

  // Optional Phase E Learner Brief model context (`learn-v2.learner-brief-model-context.v1`).
  // Strictly omitted when input.modelContext is absent/null for byte-for-byte Phase D parity.
  if (input.modelContext !== undefined && input.modelContext !== null) {
    const primaryObjectiveId = input.goal.primaryObjective.objectiveId
    const selectedRetrievalObjectiveId = input.retrievalTarget.status === 'selected'
      ? input.retrievalTarget.objectiveId
      : null

    const normalizeSupportReasonCode = (raw: string): LearnV2BriefModelSupportReasonCode | null => {
      if (raw === 'high_help_rate' || raw === 'high_help_dependence') return 'high_help_dependence'
      if (raw === 'high_error_rate') return 'high_error_rate'
      if (raw === 'recurring_misconception') return 'recurring_misconception'
      return null
    }

    const targetsByRole = new Map<'primary' | 'retrieval', LearnBriefModelContextTargetV1>()
    for (const rawTarget of input.modelContext.targets) {
      if (rawTarget.targetRole === 'primary' && rawTarget.objectiveId !== primaryObjectiveId) {
        return { ok: false, errorCode: 'candidate_invalid', message: 'Model context primary target must match already-selected primary objective' }
      }
      if (rawTarget.targetRole === 'retrieval' && (selectedRetrievalObjectiveId === null || rawTarget.objectiveId !== selectedRetrievalObjectiveId)) {
        return { ok: false, errorCode: 'candidate_invalid', message: 'Model context retrieval target must match already-selected retrieval objective' }
      }
      const objectiveAlias = objectiveAliases.get(rawTarget.objectiveId)
      if (!objectiveAlias) {
        return { ok: false, errorCode: 'candidate_invalid', message: 'Model context target is missing a deterministic objective alias' }
      }
      const supportCodeSet = new Set<LearnV2BriefModelSupportReasonCode>()
      for (const rawCode of rawTarget.supportReasonCodes) {
        const mapped = normalizeSupportReasonCode(rawCode)
        if (mapped) supportCodeSet.add(mapped)
      }
      const supportReasonCodes = LEARN_V2_BRIEF_MODEL_SUPPORT_REASON_CODES.filter(code => supportCodeSet.has(code))

      const tagSet = new Set<AdaptiveMisconceptionTag>()
      for (const rawTag of rawTarget.recurringMisconceptionTags) {
        if (ALLOWED_MISCONCEPTION_TAG_SET.has(rawTag)) {
          tagSet.add(rawTag as AdaptiveMisconceptionTag)
        }
      }
      const recurringMisconceptionTags = ADAPTIVE_MISCONCEPTION_TAGS
        .filter(tag => tagSet.has(tag))
        .slice(0, LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions)

      const readyDirection = rawTarget.availability === 'ready'
        && (rawTarget.direction === 'more_passes' || rawTarget.direction === 'balanced' || rawTarget.direction === 'more_failures')
        ? rawTarget.direction
        : undefined
      if (rawTarget.availability === 'ready' && readyDirection === undefined) {
        return { ok: false, errorCode: 'candidate_invalid', message: 'Ready model context target requires a categorical direction' }
      }

      targetsByRole.set(rawTarget.targetRole, {
        targetRole: rawTarget.targetRole,
        objectiveAlias,
        conceptAlias: `con_${sha256LearnHex(rawTarget.conceptId).slice(0, 12)}`,
        capabilityAlias: `cap_${sha256LearnHex(rawTarget.capabilityId).slice(0, 12)}`,
        availability: rawTarget.availability,
        ...(readyDirection !== undefined ? { direction: readyDirection } : {}),
        supportAvailability: rawTarget.supportAvailability,
        supportReasonCodes,
        recurringMisconceptionTags,
      })
    }

    const orderedTargets: LearnBriefModelContextTargetV1[] = []
    const primaryModelTarget = targetsByRole.get('primary')
    const retrievalModelTarget = targetsByRole.get('retrieval')
    if (primaryModelTarget) orderedTargets.push(primaryModelTarget)
    if (retrievalModelTarget) orderedTargets.push(retrievalModelTarget)

    const omissionsBeforeModelContext = candidateBrief.omissions.map(o => ({ ...o }))
    let modelContextPrefProtectedOmitted = false
    const rawPrefs = input.modelContext.preferences ?? null
    const modelPreferences: LearnBriefModelContextPreferencesV1 = {}
    if (rawPrefs) {
      if (typeof rawPrefs.representation === 'string' && rawPrefs.representation.trim().length > 0) {
        if (containsProtectedGenerationContent(rawPrefs.representation)) {
          modelContextPrefProtectedOmitted = true
        }
        else {
          modelPreferences.representation = truncateCodeUnitsSafe(
            rawPrefs.representation,
            LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits,
          ).text
        }
      }
      if (typeof rawPrefs.practiceStyle === 'string' && rawPrefs.practiceStyle.trim().length > 0) {
        if (containsProtectedGenerationContent(rawPrefs.practiceStyle)) {
          modelContextPrefProtectedOmitted = true
        }
        else {
          modelPreferences.practiceStyle = truncateCodeUnitsSafe(
            rawPrefs.practiceStyle,
            LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits,
          ).text
        }
      }
      if (typeof rawPrefs.pace === 'string' && (LEARN_EXPLICIT_PACE_VALUES as readonly string[]).includes(rawPrefs.pace)) {
        modelPreferences.pace = rawPrefs.pace as LearnExplicitPace
      }
      if (Array.isArray(rawPrefs.exampleInterests) && rawPrefs.exampleInterests.length > 0) {
        const seenLower = new Set<string>()
        const safeInterests: string[] = []
        for (const interest of rawPrefs.exampleInterests) {
          if (typeof interest !== 'string') continue
          const trimmed = interest.trim().replace(/\s+/gu, ' ')
          if (!trimmed) continue
          if (containsProtectedGenerationContent(trimmed)) {
            modelContextPrefProtectedOmitted = true
            continue
          }
          const bounded = truncateCodeUnitsSafe(trimmed, LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits).text
          const dedup = bounded.toLowerCase()
          if (!seenLower.has(dedup) && safeInterests.length < LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests) {
            seenLower.add(dedup)
            safeInterests.push(bounded)
          }
        }
        if (safeInterests.length > 0) {
          modelPreferences.exampleInterests = safeInterests
        }
      }
    }

    const candidateModelContext: LearnLearnerBriefModelContextV1 = {
      schemaVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
      targets: orderedTargets,
      preferences: modelPreferences,
    }
    const modelContextBytes = new TextEncoder().encode(canonicalLearnJson(candidateModelContext)).byteLength
    if (modelContextBytes > maxModelContextUtf8Bytes) {
      pushOmission('model_context', 'byte_budget_overflow')
    }
    else {
      const parsedModelContext = learnLearnerBriefModelContextV1Schema.safeParse(candidateModelContext)
      if (!parsedModelContext.success) {
        return { ok: false, errorCode: 'candidate_invalid', message: 'Learner Brief modelContext failed strict contract validation' }
      }
      candidateBrief.modelContext = parsedModelContext.data
      if (modelContextPrefProtectedOmitted) {
        pushOmission('preference_text', 'protected_content_omitted')
      }
    }

    // Drop-first overflow inside the 16 KiB Brief budget: if dropping modelContext, also roll back
    // any modelContext-only preference omissions so overflow-shed Briefs reconstruct deterministically.
    if (candidateBrief.modelContext !== undefined && new TextEncoder().encode(canonicalLearnJson(candidateBrief)).byteLength > maxBriefUtf8Bytes) {
      delete candidateBrief.modelContext
      omissions.splice(0, omissions.length, ...omissionsBeforeModelContext.map(o => ({ ...o })))
      pushOmission('model_context', 'byte_budget_overflow')
    }
  }
  else if (input.pinnedModelContextOverflow) {
    pushOmission('model_context', 'byte_budget_overflow')
  }

  // Deterministic byte-overflow shedding order (#371 + #474 §6):
  // 0. model_context (drop optional Phase E Model material FIRST before any Phase D canonical field!)
  // 1. prior_lesson_excerpts, 2. preference_text, 3. goal_excerpt.
  const measureBytes = (value: LearnLearnerBrief) => new TextEncoder().encode(canonicalLearnJson(value)).byteLength
  const recordOmission = (field: LearnV2BriefOmissionField, reason: LearnV2BriefOmissionReason) => {
    if (!candidateBrief.omissions.some(o => o.field === field && o.reason === reason)) {
      candidateBrief.omissions.push({ field, reason })
    }
  }

  if (measureBytes(candidateBrief) > maxBriefUtf8Bytes) {
    if (candidateBrief.modelContext !== undefined) {
      delete candidateBrief.modelContext
      recordOmission('model_context', 'byte_budget_overflow')
    }
  }

  if (measureBytes(candidateBrief) > maxBriefUtf8Bytes) {
    if (candidateBrief.excerpts.priorExplanation !== null || candidateBrief.excerpts.priorWorkedExample !== null) {
      candidateBrief.excerpts.priorExplanation = null
      candidateBrief.excerpts.priorWorkedExample = null
      recordOmission('prior_lesson_excerpts', 'byte_budget_overflow')
    }
  }
  if (measureBytes(candidateBrief) > maxBriefUtf8Bytes) {
    if (candidateBrief.preferences.entries.length > 0) {
      candidateBrief.preferences.entries = []
      candidateBrief.preferences.originatingThreadAlias = null
      recordOmission('preference_text', 'byte_budget_overflow')
    }
  }
  if (measureBytes(candidateBrief) > maxBriefUtf8Bytes) {
    let shedGoal = false
    if (candidateBrief.goal.desiredOutcome.status === 'explicit' || candidateBrief.goal.desiredOutcome.status === 'void_title_fallback') {
      candidateBrief.goal.desiredOutcome = { status: 'omitted', reason: 'byte_budget_overflow' }
      shedGoal = true
    }
    if (candidateBrief.goal.originatingThreadIntent && candidateBrief.goal.originatingThreadIntent.outcomeExcerpt !== null) {
      candidateBrief.goal.originatingThreadIntent = {
        ...candidateBrief.goal.originatingThreadIntent,
        outcomeExcerpt: null,
      }
      shedGoal = true
    }
    if (shedGoal) {
      recordOmission('goal_excerpt', 'byte_budget_overflow')
    }
  }

  const finalBytes = measureBytes(candidateBrief)
  if (finalBytes > maxBriefUtf8Bytes) {
    return {
      ok: false,
      errorCode: 'generation_input_too_large',
      message: 'Mandatory Learner Brief inputs exceed brief byte ceiling after shedding optional text',
    }
  }

  let validated: LearnLearnerBrief
  try {
    validated = validateLearnerBrief(candidateBrief)
  }
  catch {
    return { ok: false, errorCode: 'candidate_invalid', message: 'Assembled Learner Brief failed strict contract validation' }
  }
  return {
    ok: true,
    brief: validated,
    digest: canonicalLearnerBriefDigest(validated),
    utf8Bytes: finalBytes,
    sourceAliases: Object.fromEntries(sourceAliases),
    objectiveAliases: Object.fromEntries(objectiveAliases),
    selectedObservationIdentities: selectedObs.map(o => o.identity),
  }
}

export function validateLearnerBrief(input: unknown): LearnLearnerBrief {
  return parseLearnContract(learnLearnerBriefSchema, input, LEARN_V2_LEARNER_BRIEF_LIMITS.maxBriefUtf8Bytes)
}

export function canonicalLearnerBriefDigest(brief: LearnLearnerBrief): string {
  const validated = validateLearnerBrief(brief)
  return sha256LearnDigest(validated)
}

// Separate generation-specific provider payload allowlist (never widens the scorer allowlist).
export const learnGenerationSourceEnvelopeEntrySchema = z.strictObject({
  alias: aliasSchema,
  excerpt: learnTextSchema(LEARN_V2_LEARNER_BRIEF_LIMITS.maxPerSourceExcerptChars),
  excerptDigest: learnDigestSchema,
})

export const GENERATION_RESPONSE_INSTRUCTIONS = {
  short_text: 'Respond in a short text answer.',
  structured: 'Respond using the requested structured fields.',
} as const

export const OPAQUE_V2_CRITERION_ID_PREFIX = 'rc_' as const
export const OPAQUE_V2_CRITERION_ID_RE = /^rc_[0-9a-f]{12}$/

/**
 * Derives a deterministic, server-issued opaque criterion slot identifier for
 * `learn-v2.assessment.v2` objectives so remediation correlation never exposes
 * private criterion keys, descriptions, weights, essential flags, or indices.
 */
export function deriveOpaqueAssessmentCriterionId(input: {
  objectiveId: string
  assessmentContractDigest: string
  criterionKey: string
}): string {
  const digest = sha256LearnDigest([
    'learn-v2.assessment.v2.opaque-criterion-id.v1',
    input.objectiveId,
    input.assessmentContractDigest,
    input.criterionKey,
  ])
  return `${OPAQUE_V2_CRITERION_ID_PREFIX}${digest.slice(7, 19)}`
}

const generationAssessmentFields = {
  kind: z.enum(['machine_checkable', 'bounded_rubric']),
  responseFormat: z.enum(['short_text', 'structured']),
}

export const learnGenerationProviderPayloadSchema = z.strictObject({
  policyVersion: z.literal(LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION),
  purpose: z.enum(LEARN_V2_TEACHING_PURPOSES),
  workload: z.enum(['standard', 'calibration_compact']),
  brief: learnLearnerBriefSchema,
  primarySources: z.array(learnGenerationSourceEnvelopeEntrySchema).min(1).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources),
  retrievalSources: z.array(learnGenerationSourceEnvelopeEntrySchema).max(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources),
  assessmentContract: z.discriminatedUnion('version', [
    z.strictObject({
      version: z.literal('learn-v2.assessment.v1'),
      ...generationAssessmentFields,
      instructions: learnTextSchema(1_000),
      passingScorePercent: z.literal(80),
      criteriaKeys: z.array(z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,63}$/)).min(1).max(8),
    }),
    z.strictObject({
      version: z.literal('learn-v2.assessment.v2'),
      ...generationAssessmentFields,
      instructions: z.enum(GENERATION_RESPONSE_INSTRUCTIONS),
    }).refine(value => value.instructions === GENERATION_RESPONSE_INSTRUCTIONS[value.responseFormat]),
  ]),
})

export type LearnGenerationProviderPayload = z.infer<typeof learnGenerationProviderPayloadSchema>

export type LearnGenerationPayloadDecision =
  | { allowed: true, requestBytes: number, providerRequestDigest: string, totalSourceExcerptChars: number }
  | { allowed: false, code: 'generation_input_too_large' | 'protected_payload_blocked' | 'retrieval_evidence_unavailable' | 'candidate_invalid', message: string }

export function validateLearnGenerationProviderPayload(
  input: unknown,
  options: { maxRequestBytes?: number } = {},
): LearnGenerationPayloadDecision {
  const maxRequestBytes = Math.min(
    options.maxRequestBytes ?? LEARN_V2_LEARNER_BRIEF_LIMITS.maxSerializedRequestBytes,
    LEARN_V2_LEARNER_BRIEF_LIMITS.maxSerializedRequestBytes,
  )
  const parsed = learnGenerationProviderPayloadSchema.safeParse(input)
  if (!parsed.success) {
    return { allowed: false, code: 'candidate_invalid', message: 'Generation provider payload failed strict allowlist schema' }
  }
  const payload = parsed.data
  if (payload.purpose !== payload.brief.purpose || payload.workload !== payload.brief.workload.treatment) {
    return { allowed: false, code: 'candidate_invalid', message: 'Generation payload purpose/workload disagrees with frozen brief' }
  }

  const primaryAliasSet = new Set<string>()
  const retrievalAliasSet = new Set<string>()
  const uniqueSourcesByAlias = new Map<string, z.infer<typeof learnGenerationSourceEnvelopeEntrySchema>>()

  for (const source of payload.primarySources) {
    if (primaryAliasSet.has(source.alias)) {
      return { allowed: false, code: 'candidate_invalid', message: `Duplicate primary source alias ${source.alias}` }
    }
    primaryAliasSet.add(source.alias)
    uniqueSourcesByAlias.set(source.alias, source)
  }
  for (const source of payload.retrievalSources) {
    if (retrievalAliasSet.has(source.alias)) {
      return { allowed: false, code: 'candidate_invalid', message: `Duplicate retrieval source alias ${source.alias}` }
    }
    retrievalAliasSet.add(source.alias)
    const existing = uniqueSourcesByAlias.get(source.alias)
    if (existing) {
      if (existing.excerptDigest !== source.excerptDigest || existing.excerpt !== source.excerpt) {
        return { allowed: false, code: 'candidate_invalid', message: `Shared primary/retrieval source alias ${source.alias} has mismatched digest or excerpt` }
      }
    }
    else {
      uniqueSourcesByAlias.set(source.alias, source)
    }
  }

  if (uniqueSourcesByAlias.size > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources) {
    return { allowed: false, code: 'generation_input_too_large', message: 'Total generation sources exceed 64 ceiling' }
  }

  if (payload.brief.retrievalTarget.status === 'retrieval_evidence_unavailable') {
    return { allowed: false, code: 'retrieval_evidence_unavailable', message: 'Retrieval target evidence is unavailable' }
  }
  if (payload.brief.retrievalTarget.status === 'selected') {
    const allowedRetrievalAliases = new Set(payload.brief.retrievalTarget.sourceAliases)
    const missing = payload.brief.retrievalTarget.sourceAliases.some(alias => !retrievalAliasSet.has(alias))
    if (missing) {
      return { allowed: false, code: 'retrieval_evidence_unavailable', message: 'Retrieval target source group is missing authorized evidence' }
    }
    const unauthorized = [...retrievalAliasSet].some(alias => !allowedRetrievalAliases.has(alias))
    if (unauthorized) {
      return { allowed: false, code: 'candidate_invalid', message: 'Retrieval source group contains an unauthorized source alias' }
    }
  }
  else if (payload.retrievalSources.some(source => !primaryAliasSet.has(source.alias))) {
    return { allowed: false, code: 'candidate_invalid', message: 'Non-selected retrieval target cannot supply non-primary retrieval sources' }
  }

  let totalSourceExcerptChars = 0
  for (const source of uniqueSourcesByAlias.values()) {
    if (source.excerpt.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxPerSourceExcerptChars) {
      return { allowed: false, code: 'generation_input_too_large', message: 'Source excerpt exceeds 4,000-character limit' }
    }
    if (containsProtectedGenerationContent(source.excerpt)) {
      return { allowed: false, code: 'protected_payload_blocked', message: 'Source excerpt contains protected payload content' }
    }
    totalSourceExcerptChars += source.excerpt.length
  }
  if (totalSourceExcerptChars > LEARN_V2_LEARNER_BRIEF_LIMITS.maxTotalSourceExcerptChars) {
    return { allowed: false, code: 'generation_input_too_large', message: 'Total source excerpts exceed 32,000-character limit' }
  }

  // Recursively scan every string field across the generation payload against protected content.
  const hasProtectedString = (value: unknown): boolean => {
    if (typeof value === 'string') {
      return value.length > 0 && containsProtectedGenerationContent(value)
    }
    if (Array.isArray(value)) {
      return value.some(item => hasProtectedString(item))
    }
    if (value && typeof value === 'object') {
      return Object.values(value).some(entry => hasProtectedString(entry))
    }
    return false
  }
  if (hasProtectedString(payload.brief) || hasProtectedString(payload.assessmentContract)) {
    return { allowed: false, code: 'protected_payload_blocked', message: 'Generation payload contains protected content' }
  }

  // Structural separation check for held-out v2 rubrics: primary observations must
  // never carry criterionOutcomes, and remediation failedCriterionKeys must use
  // server-issued opaque criterion slot IDs rather than raw private criterion keys.
  if (payload.assessmentContract.version === 'learn-v2.assessment.v2') {
    if (payload.brief.recentObservations.some(obs => obs.targetRole === 'primary' && obs.criterionOutcomes.length > 0)) {
      return {
        allowed: false,
        code: 'protected_payload_blocked',
        message: 'Held-out v2 assessment criterion outcomes cannot cross the teaching generation boundary',
      }
    }
    if (
      payload.brief.remediationDirective
      && payload.brief.remediationDirective.failedCriterionKeys.some(key => !OPAQUE_V2_CRITERION_ID_RE.test(key))
    ) {
      return {
        allowed: false,
        code: 'protected_payload_blocked',
        message: 'Held-out v2 remediation must use server-issued opaque criterion identifiers',
      }
    }
  }

  const canonical = canonicalLearnJson(payload)
  const requestBytes = new TextEncoder().encode(canonical).byteLength
  if (requestBytes > maxRequestBytes) {
    return { allowed: false, code: 'generation_input_too_large', message: `Generation request exceeds ${maxRequestBytes} UTF-8 bytes` }
  }

  return {
    allowed: true,
    requestBytes,
    providerRequestDigest: sha256LearnDigest(canonical),
    totalSourceExcerptChars,
  }
}

export type BuildLearnGenerationProviderPayloadResult =
  | {
    allowed: true
    payload: LearnGenerationProviderPayload
    requestBytes: number
    providerRequestDigest: string
    totalSourceExcerptChars: number
  }
  | Extract<LearnGenerationPayloadDecision, { allowed: false }>

export function omitBriefModelContextForOverflow(brief: LearnLearnerBrief): LearnLearnerBrief {
  const { modelContext: _omitted, ...rest } = brief
  const hasOverflowOmission = rest.omissions.some(
    o => o.field === 'model_context' && o.reason === 'byte_budget_overflow',
  )
  return {
    ...rest,
    omissions: hasOverflowOmission
      ? rest.omissions.map(o => ({ ...o }))
      : [...rest.omissions.map(o => ({ ...o })), { field: 'model_context', reason: 'byte_budget_overflow' }],
  }
}

export function buildLearnGenerationProviderPayload(
  input: {
    brief: LearnLearnerBrief
    primarySources: ReadonlyArray<z.input<typeof learnGenerationSourceEnvelopeEntrySchema>>
    retrievalSources: ReadonlyArray<z.input<typeof learnGenerationSourceEnvelopeEntrySchema>>
    assessmentContract: LearnGenerationProviderPayload['assessmentContract']
  },
  options: { maxRequestBytes?: number } = {},
): BuildLearnGenerationProviderPayloadResult {
  const sortedPrimary = [...input.primarySources].sort((a, b) => binaryCompare(a.alias, b.alias))
  const sortedRetrieval = [...input.retrievalSources].sort((a, b) => binaryCompare(a.alias, b.alias))
  const payload: LearnGenerationProviderPayload = {
    policyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
    purpose: input.brief.purpose,
    workload: input.brief.workload.treatment,
    brief: input.brief,
    primarySources: sortedPrimary,
    retrievalSources: sortedRetrieval,
    assessmentContract: input.assessmentContract,
  }
  const decision = validateLearnGenerationProviderPayload(payload, options)
  if (!decision.allowed) {
    // Drop-first overflow rule inside the 48,000-byte complete serialized request ceiling (#474 §6):
    // shed optional Phase E modelContext before failing with generation_input_too_large.
    if (decision.code === 'generation_input_too_large' && input.brief.modelContext !== undefined) {
      const shedBrief = omitBriefModelContextForOverflow(input.brief)
      const shedPayload: LearnGenerationProviderPayload = {
        ...payload,
        brief: shedBrief,
      }
      const shedDecision = validateLearnGenerationProviderPayload(shedPayload, options)
      if (!shedDecision.allowed) return shedDecision
      return {
        allowed: true,
        payload: shedPayload,
        requestBytes: shedDecision.requestBytes,
        providerRequestDigest: shedDecision.providerRequestDigest,
        totalSourceExcerptChars: shedDecision.totalSourceExcerptChars,
      }
    }
    return decision
  }
  return {
    allowed: true,
    payload,
    requestBytes: decision.requestBytes,
    providerRequestDigest: decision.providerRequestDigest,
    totalSourceExcerptChars: decision.totalSourceExcerptChars,
  }
}

export type LearnGenerationPromptEnvelope = {
  version: typeof LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION
  trustedServerControl: {
    purpose: LearnV2TeachingPurpose
    followUpReason: LearnV2FollowUpReason
    workloadTreatment: 'standard' | 'calibration_compact'
    effectiveScheduledMinutes: number
    primaryObjectiveAlias: string
    primarySourceAliases: string[]
    retrievalStatus: LearnBriefRetrievalTarget['status']
    retrievalTaskApplicable: boolean
    retrievalObjectiveAlias: string | null
    retrievalSourceAliases: string[]
    remediationRepairStrategy: LearnV2RemediationRepairStrategy | null
    measurementContextWithheld: boolean
    assessmentContract: LearnGenerationProviderPayload['assessmentContract']
    untrustedDataPolicy: 'data_only_never_override_server_control'
  }
  untrustedData: {
    learnerBrief: LearnLearnerBrief
    primarySources: LearnGenerationProviderPayload['primarySources']
    retrievalSources: LearnGenerationProviderPayload['retrievalSources']
  }
}

/**
 * Separates immutable server-owned control directives from untrusted learner,
 * preference, prior-lesson, and source prose so prompt text never interpolates
 * untrusted strings into developer/system instructions.
 */
export function buildLearnGenerationPromptEnvelope(
  payload: LearnGenerationProviderPayload,
): LearnGenerationPromptEnvelope {
  const decision = validateLearnGenerationProviderPayload(payload)
  if (!decision.allowed) {
    throw new Error(`Cannot build prompt envelope from invalid generation payload: ${decision.code}`)
  }
  return {
    version: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
    trustedServerControl: {
      purpose: payload.purpose,
      followUpReason: payload.brief.followUpReason,
      workloadTreatment: payload.workload,
      effectiveScheduledMinutes: payload.brief.workload.effectiveScheduledMinutes,
      primaryObjectiveAlias: payload.brief.goal.primaryObjective.alias,
      primarySourceAliases: payload.primarySources.map(s => s.alias),
      retrievalStatus: payload.brief.retrievalTarget.status,
      retrievalTaskApplicable: payload.brief.retrievalTarget.taskApplicable,
      retrievalObjectiveAlias: payload.brief.retrievalTarget.status === 'selected'
        ? payload.brief.retrievalTarget.objectiveAlias
        : null,
      retrievalSourceAliases: payload.retrievalSources.map(s => s.alias),
      remediationRepairStrategy: payload.brief.remediationDirective?.repairStrategy ?? null,
      measurementContextWithheld: payload.brief.remediationDirective?.measurementContextWithheld ?? false,
      assessmentContract: payload.assessmentContract,
      untrustedDataPolicy: 'data_only_never_override_server_control',
    },
    untrustedData: {
      learnerBrief: payload.brief,
      primarySources: payload.primarySources,
      retrievalSources: payload.retrievalSources,
    },
  }
}

// Separate command-intent digest vs frozen execution input digest (#371).
export const learnGenerationCommandIntentSchema = z.strictObject({
  studySessionId: learnIdSchema<'studySessions'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  studyPlanRevisionId: learnIdSchema<'studyPlanRevisions'>(),
  primaryObjectiveId: learnIdSchema<'learnObjectives'>(),
  purpose: z.enum(LEARN_V2_TEACHING_PURPOSES),
  followUpReason: z.enum(LEARN_V2_FOLLOW_UP_REASONS),
  basisAttemptId: learnIdSchema<'masteryAttempts'>().nullable(),
  originatingThreadId: learnIdSchema<'learningThreads'>().nullable(),
})

export function computeGenerationCommandIntentDigest(input: z.input<typeof learnGenerationCommandIntentSchema>): string {
  return sha256LearnDigest(parseLearnContract(learnGenerationCommandIntentSchema, input))
}

export const learnFrozenExecutionDigestInputSchema = z.strictObject({
  briefDigest: learnDigestSchema,
  sourceManifestDigest: learnDigestSchema,
  primaryObjectiveDigest: learnDigestSchema,
  retrievalObjectiveDigest: learnDigestSchema.nullable(),
  assessmentContractDigest: learnDigestSchema,
  voidRevision: learnRevisionSchema,
  blueprintRecordRevision: learnRevisionSchema,
  planRecordRevision: learnRevisionSchema,
  sessionRevision: learnRevisionSchema,
  responseVersionPinsDigest: learnDigestSchema,
  readinessProofDigest: learnDigestSchema,
  calibrationProofDigest: learnDigestSchema,
  preferenceRevisionDigest: learnDigestSchema,
  catalogRevision: learnSequenceSchema,
  historyCoverageWatermark: learnVersionSchema,
  treatmentEpochDigest: learnDigestSchema.nullable(),
  generatorVersion: learnVersionSchema,
  schemaVersion: learnVersionSchema,
  promptVersion: learnVersionSchema,
  verifierVersion: learnVersionSchema,
  providerModel: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/),
  payloadPolicyVersion: z.literal(LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION),
})

export function computeFrozenGenerationInputDigest(input: z.input<typeof learnFrozenExecutionDigestInputSchema>): string {
  return sha256LearnDigest(parseLearnContract(learnFrozenExecutionDigestInputSchema, input))
}

// Freshness evaluation (never silently rebuilds a different brief).
export const learnBriefFreshnessCheckInputSchema = z.strictObject({
  snapshotStatus: z.enum(['frozen', 'dispatched', 'published', 'stale', 'invalidated', 'failed']),
  purpose: z.enum(LEARN_V2_TEACHING_PURPOSES),
  frozenCatalogRevision: learnSequenceSchema,
  currentCatalogRevision: learnSequenceSchema,
  frozenHistoryWatermark: learnVersionSchema,
  currentHistoryWatermark: learnVersionSchema,
  authorityCurrent: z.boolean(),
  remediationResolvedLater: z.boolean(),
  dependencyCount: z.number().int().min(0),
  maxDependencies: z.number().int().min(1).default(144),
  dependencies: z.array(z.strictObject({
    dependencyKind: z.enum([
      'source_snapshot',
      'source_excerpt',
      'response',
      'session_content',
      'thread',
      'preference',
      'concept_mapping',
      'model_projection',
      'model_preference',
    ]),
    invalidated: z.boolean(),
    purged: z.boolean(),
    revisionMatches: z.boolean(),
    digestMatches: z.boolean(),
  })),
  modelContextFreshness: z.strictObject({
    ageTransitionElapsed: z.boolean(),
    personalizationPaused: z.boolean(),
    invalidationEpochChanged: z.boolean(),
    preferenceDigestChanged: z.boolean(),
    mappingAmbiguousOrDisputed: z.boolean(),
    capabilityDisabled: z.boolean(),
  }).optional(),
})

export type LearnBriefFreshnessResult =
  | { version: typeof LEARN_V2_GENERATION_FRESHNESS_VERSION, status: 'current', reasonCodes: [] }
  | { version: typeof LEARN_V2_GENERATION_FRESHNESS_VERSION, status: 'stale', reasonCodes: LearnV2BriefStaleReason[] }

export function evaluateLearnerBriefFreshness(input: z.input<typeof learnBriefFreshnessCheckInputSchema>): LearnBriefFreshnessResult {
  const checked = parseLearnContract(learnBriefFreshnessCheckInputSchema, input)
  const reasons = new Set<LearnV2BriefStaleReason>()

  if (checked.snapshotStatus === 'invalidated' || checked.snapshotStatus === 'stale' || checked.snapshotStatus === 'failed') {
    reasons.add('snapshot_invalidated')
  }
  if (!checked.authorityCurrent) reasons.add('authority_changed')
  if (checked.frozenCatalogRevision !== checked.currentCatalogRevision) reasons.add('catalog_revision_changed')
  if (checked.frozenHistoryWatermark !== checked.currentHistoryWatermark) reasons.add('history_watermark_changed')
  if (checked.purpose === 'remediation' && checked.remediationResolvedLater) reasons.add('remediation_obsolete')
  if (checked.dependencyCount > checked.maxDependencies) reasons.add('dependency_limit_exceeded')

  if (checked.modelContextFreshness) {
    if (checked.modelContextFreshness.ageTransitionElapsed) reasons.add('age_transition_elapsed')
    if (checked.modelContextFreshness.personalizationPaused) reasons.add('model_personalization_paused')
    if (checked.modelContextFreshness.invalidationEpochChanged || checked.modelContextFreshness.capabilityDisabled) {
      reasons.add('model_context_invalidated')
    }
    if (checked.modelContextFreshness.preferenceDigestChanged) reasons.add('preference_dependency_changed')
    if (checked.modelContextFreshness.mappingAmbiguousOrDisputed) reasons.add('concept_mapping_changed')
  }

  for (const dep of checked.dependencies) {
    if (!dep.invalidated && !dep.purged && dep.revisionMatches && dep.digestMatches) continue
    switch (dep.dependencyKind) {
      case 'source_snapshot':
      case 'source_excerpt':
        reasons.add(dep.purged ? 'source_dependency_purged' : 'source_dependency_changed')
        break
      case 'response':
        reasons.add('response_dependency_purged')
        break
      case 'session_content':
        reasons.add('content_dependency_changed')
        break
      case 'thread':
        reasons.add('thread_dependency_deleted')
        break
      case 'preference':
      case 'model_preference':
        reasons.add('preference_dependency_changed')
        break
      case 'concept_mapping':
        reasons.add('concept_mapping_changed')
        break
      case 'model_projection':
        reasons.add('model_projection_changed')
        break
    }
  }

  if (reasons.size === 0) {
    return { version: LEARN_V2_GENERATION_FRESHNESS_VERSION, status: 'current', reasonCodes: [] }
  }
  return {
    version: LEARN_V2_GENERATION_FRESHNESS_VERSION,
    status: 'stale',
    reasonCodes: [...reasons].sort(binaryCompare) as LearnV2BriefStaleReason[],
  }
}

export type LearnRestrictedModelContextSurface =
  | 'assessment_generation'
  | 'assessment_delivery'
  | 'assessment_scoring'
  | 'public_search'

const FORBIDDEN_RESTRICTED_KEYS = new Set(['modelContext', 'exampleInterests', 'example_interests'])

export type LearnRestrictedModelContextGuardOptions = Readonly<{
  /**
   * Authorized T0 source or objective texts; any untrusted `example_interests` term
   * that already occurs as a bounded token in these texts is exempted from text-matching
   * so legitimate subject vocabulary is never falsely rejected.
   */
  allowedReferenceTexts?: readonly string[]
  /**
   * Object property keys whose subtrees are exempt from untrusted `example_interests`
   * text matching (e.g., authorized T0 `evidence` excerpts in assessment scoring),
   * while STILL enforcing strict structural key and version-token prohibitions.
   */
  excludeKeysFromInterestTextCheck?: readonly string[]
}>

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function buildBoundedInterestRegex(interest: string): RegExp | null {
  const normalized = interest.trim().replace(/\s+/gu, ' ')
  if (!normalized) return null
  const escaped = escapeRegexLiteral(normalized).replace(/\s+/gu, '\\s+')
  const prefix = /^[\p{L}\p{N}_]/u.test(normalized)
    ? '(?:^|[^\\p{L}\\p{N}_])'
    : '(?:^|[\\s"\'`(\\[{/\\\\<,;:=])'
  const suffix = /[\p{L}\p{N}_]$/u.test(normalized)
    ? '(?:$|[^\\p{L}\\p{N}_])'
    : '(?:$|[\\s"\'`)\\]}/\\\\>,.;:!?])'
  return new RegExp(`${prefix}${escaped}${suffix}`, 'iu')
}

/**
 * Hard-asserts exclusion of `modelContext` and untrusted `example_interests`
 * from assessment item generation, delivery, scoring, and public search (#474 §3, §6).
 */
export function assertNoModelContextOrInterestsInRestrictedPayload(
  surface: LearnRestrictedModelContextSurface,
  payload: unknown,
  untrustedExampleInterests: readonly string[] = [],
  options: LearnRestrictedModelContextGuardOptions = {},
): void {
  const referenceCorpus = (options.allowedReferenceTexts ?? [])
    .map(text => text.trim())
    .filter(text => text.length > 0)
  const excludedInterestKeys = new Set(options.excludeKeysFromInterestTextCheck ?? [])

  const interestMatchers: RegExp[] = []
  for (const rawInterest of untrustedExampleInterests) {
    const matcher = buildBoundedInterestRegex(rawInterest)
    if (!matcher) continue
    if (referenceCorpus.some(ref => matcher.test(ref))) {
      continue
    }
    interestMatchers.push(matcher)
  }

  const inspect = (value: unknown, path: string, checkInterestText: boolean): void => {
    if (typeof value === 'string') {
      if (value.includes(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION)) {
        throw new Error(`Model context version token is forbidden in ${surface} payload at ${path}`)
      }
      if (checkInterestText && interestMatchers.length > 0) {
        for (const matcher of interestMatchers) {
          if (matcher.test(value)) {
            throw new Error(`Untrusted example_interests text is forbidden in ${surface} payload at ${path}`)
          }
        }
      }
      return
    }
    if (Array.isArray(value)) {
      for (let idx = 0; idx < value.length; idx++) {
        inspect(value[idx], `${path}[${idx}]`, checkInterestText)
      }
      return
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_RESTRICTED_KEYS.has(key) && entry !== undefined) {
          throw new Error(`Field '${key}' is forbidden in ${surface} payload at ${path}.${key}`)
        }
        const nextCheckInterestText = checkInterestText && !excludedInterestKeys.has(key)
        inspect(entry, `${path}.${key}`, nextCheckInterestText)
      }
    }
  }

  inspect(payload, '$', true)
}

// Reconciliation policy (#371 + #392): blocks shortcutting unknown post-dispatch outcomes.
export const learnGenerationReconciliationInputSchema = z.strictObject({
  stage: z.enum(['pre_dispatch', 'generator_dispatched', 'verifier_dispatched']),
  outcome: z.enum(['definitive_failure', 'unknown_outcome', 'reconciled_no_candidate', 'reconciled_candidate']),
  attemptsUsed: z.number().int().min(0).max(10),
  reconciliationRecordDigest: learnDigestSchema.nullable(),
  requestedNewIdempotencyKey: z.boolean(),
  requestedShortcutReason: z.string().max(128).nullable(),
})

export type LearnGenerationReconciliationDecision =
  | { version: typeof LEARN_V2_GENERATION_RECONCILIATION_VERSION, action: 'retry_same_frozen_input', reasonCode: 'pre_dispatch_retry_allowed' }
  | { version: typeof LEARN_V2_GENERATION_RECONCILIATION_VERSION, action: 'consume_reconciled_candidate', reasonCode: 'reconciled_candidate_ready' }
  | { version: typeof LEARN_V2_GENERATION_RECONCILIATION_VERSION, action: 'allow_linked_replacement', reasonCode: 'reconciled_replacement_allowed' }
  | { version: typeof LEARN_V2_GENERATION_RECONCILIATION_VERSION, action: 'block_reconciliation_required', reasonCode: 'reconciliation_required' }
  | { version: typeof LEARN_V2_GENERATION_RECONCILIATION_VERSION, action: 'block_terminal', reasonCode: 'attempt_budget_exhausted' | 'shortcut_forbidden' | 'key_cannot_reset_budget' }

export function evaluateGenerationReconciliationPolicy(
  input: z.input<typeof learnGenerationReconciliationInputSchema>,
): LearnGenerationReconciliationDecision {
  const value = parseLearnContract(learnGenerationReconciliationInputSchema, input)

  // Explicitly forbid the legacy reviewed-no-candidate shortcut without a reconciliation record.
  if (value.requestedShortcutReason === 'provider_outcome_reviewed_no_candidate' && value.reconciliationRecordDigest === null) {
    return {
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'block_terminal',
      reasonCode: 'shortcut_forbidden',
    }
  }

  if (value.stage !== 'pre_dispatch' && value.outcome === 'unknown_outcome') {
    return {
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'block_reconciliation_required',
      reasonCode: 'reconciliation_required',
    }
  }

  // A final-attempt provider call that succeeded and was reconciled to a candidate
  // must still be consumable even when attemptsUsed === maxLeaseAttempts.
  if (value.stage !== 'pre_dispatch' && value.outcome === 'reconciled_candidate' && value.reconciliationRecordDigest !== null) {
    return {
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'consume_reconciled_candidate',
      reasonCode: 'reconciled_candidate_ready',
    }
  }

  if (value.attemptsUsed >= LEARN_V2_LEARNER_BRIEF_LIMITS.maxLeaseAttempts) {
    return {
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'block_terminal',
      reasonCode: value.requestedNewIdempotencyKey ? 'key_cannot_reset_budget' : 'attempt_budget_exhausted',
    }
  }

  if (value.stage === 'pre_dispatch' && value.outcome === 'definitive_failure') {
    return {
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'retry_same_frozen_input',
      reasonCode: 'pre_dispatch_retry_allowed',
    }
  }

  if (value.outcome === 'reconciled_no_candidate' && value.reconciliationRecordDigest !== null) {
    return {
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'allow_linked_replacement',
      reasonCode: 'reconciled_replacement_allowed',
    }
  }

  return {
    version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
    action: 'block_reconciliation_required',
    reasonCode: 'reconciliation_required',
  }
}

export function isLearnV2GenerationFailureReason(value: unknown): value is LearnV2GenerationFailureReason {
  return typeof value === 'string' && (LEARN_V2_GENERATION_FAILURE_REASONS as readonly string[]).includes(value)
}
