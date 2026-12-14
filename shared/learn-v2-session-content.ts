import { LearnInputValidationError } from './learn-v2-errors'
import type { LearnV2AssessmentContract } from './learn-v2-blueprint'
import { z } from 'zod'
import {
  learnDigestSchema,
  learnIdSchema,
  learnRevisionSchema,
  learnTimestampSchema,
  learnVersionSchema,
  parseLearnContract,
} from './learn-v2-responses'
import type { LearnTeachingSurfaceRole } from './learn-v2-formative'
import { learnAssessmentPurposeSchema } from './learn-v2-delayed-check'
import { learnMeasurementItemPinsSchema } from './learn-v2-measurement'
import {
  LEARN_RICH_CONTENT_LIMITS,
  LEARN_RICH_CONTENT_VERSION,
  canonicalLearnRichContentText,
  hasProhibitedRichTextChars,
  hasUnpairedUtf16Surrogate,
  normalizeLineEndings,
  validateLearnLink,
  validateLearnRichContent,
  type LearnLinkValidationOptions,
  type LearnRichContentBody,
} from './learn-rich-content'
import {
  LEARN_V2_LEARNER_BRIEF_LIMITS,
  LEARN_V2_TEACHING_PURPOSES,
  sha256LearnDigest,
  sha256LearnHex,
  type LearnV2TeachingPurpose,
} from './learn-v2-learner-brief'
import type { LearnWorkloadTreatment } from './learn-v2-scheduling'

const LEARN_V2_WORKLOAD_TREATMENTS = ['standard', 'calibration_compact'] as const

export const LEARN_V2_SESSION_CONTENT_VERSION = 'learn-v2.session-content.v1' as const
export const LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION = 'learn-v2.session-content.v2' as const
export const learnAssessmentContentCandidateSchema = z.strictObject({
  version: z.literal(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION), purpose: learnAssessmentPurposeSchema,
  assessmentOpportunityId: learnIdSchema<'learnAssessmentOpportunities'>(), generatorVersion: learnVersionSchema,
  itemPins: learnMeasurementItemPinsSchema, inputDigest: learnDigestSchema,
}).refine(value => ['retained_transfer', 'measurement_cold', 'measurement_delayed'].includes(value.purpose.kind), 'Check content requires a held-out purpose')
export type LearnAssessmentContentCandidate = z.infer<typeof learnAssessmentContentCandidateSchema>
export const LEARN_V2_ENTAILMENT_VERIFIER_VERSION = 'learn-v2.entailment.v2' as const
export const LEARN_V2_SESSION_CONTENT_MIN_CONFIDENCE = 0.8
export const LEARN_V2_MASTERY_LOOP_BLOCKS = [
  'retrieval', 'objective', 'cold_attempt', 'explanation', 'worked_example',
  'faded_example', 'independent_application', 'confidence_teach_back',
  'misconception_feedback', 'next_review',
] as const

type BlockKind = typeof LEARN_V2_MASTERY_LOOP_BLOCKS[number]
type RecordValue = Record<string, unknown>

export type LearnV2SessionContentCandidate = {
  version: typeof LEARN_V2_SESSION_CONTENT_VERSION
  generatorVersion: string
  assessmentRubric: LearnV2AssessmentContract
  blocks: Array<{ order: number, kind: BlockKind, content: string, claimOrders: number[] }>
  claims: Array<{ order: number, claim: string, supportSourceSnapshotIds: string[] }>
}

export type LearnV2EntailmentDecision = {
  claimOrder: number
  sourceSnapshotId: string
  sourceExcerptId: string
  decision: 'entailed' | 'not_entailed'
  verifierVersion: typeof LEARN_V2_ENTAILMENT_VERIFIER_VERSION
  confidence: number
}

export function learnV2SessionCandidateFailureReason(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (/complete mastery loop in order/.test(message)) return 'provider_output_invalid_block_order'
  if (/complete mastery loop/.test(message)) return 'provider_output_invalid_mastery_loop'
  if (/requires supported claims|claim links must be unique/.test(message)) return 'provider_output_invalid_block_claims'
  if (/Every factual claim requires/.test(message)) return 'provider_output_invalid_claim_support'
  if (/Every claim must be referenced/.test(message)) return 'provider_output_invalid_claim_references'
  if (/Assessment rubric|Assessment criterion|Assessment instructions/.test(message)) return 'provider_output_invalid_assessment'
  if (/invalid shape/.test(message)) return 'provider_output_invalid_shape'
  if (/bounded nonblank text/.test(message)) return 'provider_output_invalid_text'
  return 'provider_output_invalid'
}

export function learnV2TeachingCandidateFailureReason(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (/obsolete generated kind/i.test(message)) return 'obsolete_generated_kind_forbidden'
  if (/verification_input_too_large|verifier request exceeds/i.test(message)) return 'verification_input_too_large'
  if (/prose_coverage_unverified|coverage verdict is unknown/i.test(message)) return 'prose_coverage_unverified'
  if (/prose_coverage_failed|coverage verdict/i.test(message)) return 'prose_coverage_failed'
  if (/remediation_change_unverified|remediation change verdict/i.test(message)) return 'remediation_change_unverified'
  if (/retrieval_evidence_unavailable|retrieval target/i.test(message)) return 'retrieval_evidence_unavailable'
  if (/tier_policy_failed|provenance tier|mixed-tier|T0-only|not_source_checked/i.test(message)) return 'tier_policy_failed'
  if (/protected_payload_blocked/i.test(message)) return 'protected_payload_blocked'
  if (/entailment_verification_failed|Entailment verification/i.test(message)) return 'entailment_verification_failed'
  if (/rich content|Mermaid|markdown|unsafe_link|forbidden_link_origin|malformed_link|link URL/i.test(message)) return 'rich_content_invalid'
  return learnV2SessionCandidateFailureReason(error)
}

/**
 * Canonicalize representation-only provider variance before strict validation.
 * This never invents claims, evidence links, block content, or assessment rules.
 */
export function normalizeLearnV2SessionContentProviderOutput(
  input: unknown,
  sourceAliases: ReadonlyMap<string, string>,
  assessmentRubric: LearnV2AssessmentContract,
) {
  const candidate = object(input, 'Session content candidate')
  candidate.assessmentRubric = assessmentRubric
  if (!Array.isArray(candidate.blocks) || !Array.isArray(candidate.claims)) return candidate

  const blocks = candidate.blocks.map((value) => object(value, 'Session content block'))
  const blocksByKind = new Map(blocks.map(block => [block.kind, block]))
  const orderedBlocks = blocksByKind.size === LEARN_V2_MASTERY_LOOP_BLOCKS.length
    && LEARN_V2_MASTERY_LOOP_BLOCKS.every(kind => blocksByKind.has(kind))
    ? LEARN_V2_MASTERY_LOOP_BLOCKS.map(kind => blocksByKind.get(kind)!)
    : blocks
  const claims = candidate.claims.map((value) => object(value, 'Session content claim'))
  const claimKeys = claims.map((claim, index) => Number.isSafeInteger(claim.order) && (claim.order as number) >= 0 ? claim.order as number : index)
  if (new Set(claimKeys).size !== claimKeys.length) return candidate
  const claimsByKey = new Map(claimKeys.map((key, index) => [key, claims[index]!]))
  const resolveClaimKey = (value: unknown) => {
    if (!Number.isSafeInteger(value) || (value as number) < 0) return undefined
    if (claimsByKey.has(value as number)) return value as number
    return claimKeys[value as number]
  }
  const remappedOrder = new Map(claimKeys.map((priorOrder, nextOrder) => [priorOrder, nextOrder]))

  candidate.blocks = orderedBlocks.map((block, order) => ({
    ...block,
    order,
    claimOrders: Array.isArray(block.claimOrders)
      ? block.claimOrders.map(value => {
          const resolved = resolveClaimKey(value)
          return resolved === undefined ? value : remappedOrder.get(resolved)!
        })
      : block.claimOrders,
  }))
  candidate.claims = claimKeys.map((priorOrder, order) => {
    const claim = claimsByKey.get(priorOrder)!
    return {
      ...claim,
      order,
      supportSourceSnapshotIds: Array.isArray(claim.supportSourceSnapshotIds)
        ? claim.supportSourceSnapshotIds.map(value => typeof value === 'string' ? sourceAliases.get(value) ?? value : value)
        : claim.supportSourceSnapshotIds,
    }
  })
  return candidate
}

function object(value: unknown, label: string): RecordValue { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LearnInputValidationError(`${label} must be an object`); return value as RecordValue }
function string(value: unknown, label: string, maximum = 4_000) { if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) throw new LearnInputValidationError(`${label} must be bounded nonblank text`); return value.trim() }
function order(value: unknown, label: string, maximum: number) { if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > maximum) throw new LearnInputValidationError(`${label} must be a bounded order`); return value as number }
function exact(value: RecordValue, keys: string[], label: string) { if (Object.keys(value).length !== keys.length || keys.some(key => !(key in value))) throw new LearnInputValidationError(`${label} has an invalid shape`) }
function assessment(value: unknown): LearnV2AssessmentContract {
  const input = object(value, 'Assessment rubric'); exact(input, ['version', 'kind', 'responseFormat', 'instructions', 'passingScorePercent', 'criteria'], 'Assessment rubric')
  if (input.version !== 'learn-v2.assessment.v1' || (input.kind !== 'machine_checkable' && input.kind !== 'bounded_rubric') || (input.responseFormat !== 'short_text' && input.responseFormat !== 'structured') || input.passingScorePercent !== 80 || !Array.isArray(input.criteria) || input.criteria.length < 1 || input.criteria.length > 8) throw new LearnInputValidationError('Assessment rubric is invalid')
  const criteria = input.criteria.map((item, index) => { const criterion = object(item, `Assessment criterion ${index}`); exact(criterion, ['key', 'description', 'weightPercent'], `Assessment criterion ${index}`); const weightPercent = criterion.weightPercent; if (!Number.isSafeInteger(weightPercent) || typeof weightPercent !== 'number' || weightPercent < 1 || weightPercent > 100) throw new LearnInputValidationError('Assessment rubric weights are invalid'); return { key: string(criterion.key, 'Assessment criterion key', 64), description: string(criterion.description, 'Assessment criterion description', 300), weightPercent } })
  if (new Set(criteria.map(item => item.key)).size !== criteria.length || criteria.reduce((sum, item) => sum + item.weightPercent, 0) !== 100) throw new LearnInputValidationError('Assessment rubric weights must total 100')
  return { version: 'learn-v2.assessment.v1', kind: input.kind, responseFormat: input.responseFormat, instructions: string(input.instructions, 'Assessment instructions', 1_000), passingScorePercent: 80, criteria }
}

export function validateLearnV2SessionContentCandidate(input: unknown, acceptedSourceSnapshotIds: readonly string[], purpose: 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'): LearnAssessmentContentCandidate
export function validateLearnV2SessionContentCandidate(input: unknown, acceptedSourceSnapshotIds: readonly string[]): LearnV2SessionContentCandidate
export function validateLearnV2SessionContentCandidate(input: unknown, acceptedSourceSnapshotIds: readonly string[], purpose?: 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'): LearnV2SessionContentCandidate | LearnAssessmentContentCandidate {
  if (!acceptedSourceSnapshotIds.length || acceptedSourceSnapshotIds.length > 64 || new Set(acceptedSourceSnapshotIds).size !== acceptedSourceSnapshotIds.length) throw new LearnInputValidationError('Session content requires bounded accepted sources')
  if (purpose !== undefined) {
    const candidate = parseLearnContract(learnAssessmentContentCandidateSchema, input)
    if (candidate.purpose.kind !== purpose) throw new LearnInputValidationError('Session content purpose does not match the opportunity')
    return candidate
  }
  const candidate = object(input, 'Session content candidate'); exact(candidate, ['version', 'generatorVersion', 'assessmentRubric', 'blocks', 'claims'], 'Session content candidate')
  if (candidate.version !== LEARN_V2_SESSION_CONTENT_VERSION) throw new LearnInputValidationError('Session content candidate has an unsupported version')
  if (!Array.isArray(candidate.blocks) || candidate.blocks.length !== LEARN_V2_MASTERY_LOOP_BLOCKS.length) throw new LearnInputValidationError('Session content must contain the complete mastery loop')
  const blocks = candidate.blocks.map((raw, index) => { const block = object(raw, `Block ${index}`); exact(block, ['order', 'kind', 'content', 'claimOrders'], `Block ${index}`); const kind = block.kind; if (!LEARN_V2_MASTERY_LOOP_BLOCKS.includes(kind as BlockKind) || !Array.isArray(block.claimOrders) || block.claimOrders.length < 1 || block.claimOrders.length > 8) throw new LearnInputValidationError('Every mastery-loop block requires supported claims'); const claimOrders = block.claimOrders.map((value, claimIndex) => order(value, `Block ${index} claim ${claimIndex}`, 31)); if (new Set(claimOrders).size !== claimOrders.length) throw new LearnInputValidationError('Block claim links must be unique'); return { order: order(block.order, `Block ${index}`, 9), kind: kind as BlockKind, content: string(block.content, `Block ${index} content`), claimOrders } })
  if (blocks.some((block, index) => block.order !== index || block.kind !== LEARN_V2_MASTERY_LOOP_BLOCKS[index])) throw new LearnInputValidationError('Session content must contain the complete mastery loop in order')
  if (!Array.isArray(candidate.claims) || candidate.claims.length < 1 || candidate.claims.length > 32) throw new LearnInputValidationError('Session content claims exceed the bounded contract')
  const accepted = new Set(acceptedSourceSnapshotIds)
  const claims = candidate.claims.map((raw, index) => { const claim = object(raw, `Claim ${index}`); exact(claim, ['order', 'claim', 'supportSourceSnapshotIds'], `Claim ${index}`); if (!Array.isArray(claim.supportSourceSnapshotIds) || !claim.supportSourceSnapshotIds.length || claim.supportSourceSnapshotIds.length > 8) throw new LearnInputValidationError('Every factual claim requires accepted support'); const supportSourceSnapshotIds = claim.supportSourceSnapshotIds.map((id, supportIndex) => string(id, `Claim ${index} support ${supportIndex}`, 200)); if (new Set(supportSourceSnapshotIds).size !== supportSourceSnapshotIds.length || supportSourceSnapshotIds.some(id => !accepted.has(id))) throw new LearnInputValidationError('Every factual claim requires an accepted source'); return { order: order(claim.order, `Claim ${index}`, 31), claim: string(claim.claim, `Claim ${index}`, 1_000), supportSourceSnapshotIds } })
  const referencedClaimOrders = new Set(blocks.flatMap(block => block.claimOrders))
  if (claims.some((claim, index) => claim.order !== index) || blocks.some(block => block.claimOrders.some(claimOrder => !claims[claimOrder])) || referencedClaimOrders.size !== claims.length) throw new LearnInputValidationError('Every claim must be referenced by the mastery loop')
  return { version: LEARN_V2_SESSION_CONTENT_VERSION, generatorVersion: string(candidate.generatorVersion, 'Generator version', 200), assessmentRubric: assessment(candidate.assessmentRubric), blocks, claims }
}

/** Fail closed: each generated claim/source pair needs one exact-excerpt verifier decision. */
export function validateLearnV2EntailmentDecisions(
  input: unknown,
  candidate: Pick<LearnV2SessionContentCandidate, 'claims'>,
  evidence: ReadonlyMap<string, { sourceExcerptId: string }>,
): LearnV2EntailmentDecision[] {
  const envelope = object(input, 'Entailment verification')
  exact(envelope, ['version', 'decisions'], 'Entailment verification')
  if (envelope.version !== LEARN_V2_ENTAILMENT_VERIFIER_VERSION || !Array.isArray(envelope.decisions)) throw new LearnInputValidationError('Entailment verification has an invalid shape')
  const expected = new Map<string, { sourceExcerptId: string }>()
  for (const claim of candidate.claims) for (const sourceSnapshotId of claim.supportSourceSnapshotIds) {
    const source = evidence.get(sourceSnapshotId)
    if (!source) throw new LearnInputValidationError('Entailment verification evidence is unavailable')
    expected.set(`${claim.order}\u0000${sourceSnapshotId}`, source)
  }
  if (envelope.decisions.length !== expected.size) throw new LearnInputValidationError('Entailment verification is incomplete')
  const seen = new Set<string>()
  const decisions = envelope.decisions.map((raw, index) => {
    const value = object(raw, `Entailment decision ${index}`)
    exact(value, ['claimOrder', 'sourceSnapshotId', 'sourceExcerptId', 'decision', 'verifierVersion', 'confidence'], `Entailment decision ${index}`)
    const claimOrder = order(value.claimOrder, `Entailment decision ${index} claim order`, 31)
    const sourceSnapshotId = string(value.sourceSnapshotId, `Entailment decision ${index} source snapshot`, 200)
    const key = `${claimOrder}\u0000${sourceSnapshotId}`
    const pair = expected.get(key)
    if (!pair || seen.has(key)) throw new LearnInputValidationError('Entailment verification has an unknown or duplicate claim/source pair')
    seen.add(key)
    const sourceExcerptId = string(value.sourceExcerptId, `Entailment decision ${index} source excerpt`, 200)
    if (sourceExcerptId !== pair.sourceExcerptId) throw new LearnInputValidationError('Entailment verification must match the exact source excerpt identity')
    if (value.decision !== 'entailed') throw new LearnInputValidationError('Entailment verification is not entailed')
    if (value.verifierVersion !== LEARN_V2_ENTAILMENT_VERIFIER_VERSION) throw new LearnInputValidationError('Entailment verifier version is unsupported')
    if (typeof value.confidence !== 'number' || !Number.isFinite(value.confidence) || value.confidence < LEARN_V2_SESSION_CONTENT_MIN_CONFIDENCE || value.confidence > 1) throw new LearnInputValidationError('Entailment verification confidence is below the publication threshold')
    return { claimOrder, sourceSnapshotId, sourceExcerptId, decision: 'entailed' as const, verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION, confidence: value.confidence }
  })
  return decisions
}

// ============================================================================
// Phase D3: Composed v2 Teaching Candidate, Prose Coverage & Verification
// ============================================================================

export const LEARN_V2_PROSE_COVERAGE_VERSION = 'learn-v2.prose-coverage.v1' as const
export const LEARN_V2_GENERATOR_VERSION_V2 = 'learn-v2.session-content-generator.v2' as const

export const LEARN_V2_OBSOLETE_GENERATED_KINDS = [
  'objective',
  'misconception_feedback',
  'next_review',
] as const
export type LearnV2ObsoleteGeneratedKind = typeof LEARN_V2_OBSOLETE_GENERATED_KINDS[number]

export const LEARN_V2_CONTENT_V2_LIMITS = {
  maxSurfaces: 16,
  maxRangesPerSurface: 16,
  maxClaimsPerSurface: 8,
  maxClaimsPerRange: 8,
  maxClaimsPerSession: 32,
  maxSupportsPerClaim: 8,
  maxSourcesPerSession: 64,
  maxClaimSourcePairs: 256,
  maxSurfaceCodeUnits: 4_000,
  maxDiagramsPerSession: LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession,
  maxDiagramsPerSurface: LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerBody,
  minFadedPracticeSteps: 2,
  maxFadedPracticeSteps: 8,
  minGuideEssentialPoints: 1,
  maxGuideEssentialPoints: 4,
  maxVerifierRequestBytes: LEARN_V2_LEARNER_BRIEF_LIMITS.maxVerifierRequestBytes,
  minCoverageConfidence: LEARN_V2_SESSION_CONTENT_MIN_CONFIDENCE,
} as const

export type LearnV2ProvenanceTier =
  | 'T0_accepted_evidence'
  | 'T1_fetched_attributed'
  | 'T2_illustrative_synthesis'

export type LearnV2EvidenceGroup = 'primary' | 'retrieval'
export type LearnV2CaseRole = 'none' | 'worked_example_a' | 'faded_practice_p' | 'independent_application_b' | 'remediation_replacement'
export type LearnV2SurfaceReleaseBoundary =
  | 'immediate'
  | 'after_retrieval_response'
  | 'after_prediction_response'
  | 'after_practice_response'
  | 'after_application_sealed_and_teach_back_response'

export type LearnV2SurfaceDescriptor = {
  role: LearnTeachingSurfaceRole
  path: string
  blockKind: 'retrieval' | 'cold_attempt' | 'explanation' | 'worked_example' | 'faded_example' | 'independent_application' | 'confidence_teach_back'
  consumers: readonly ('today' | 'canvas')[]
  releaseBoundary: LearnV2SurfaceReleaseBoundary
  caseRole: LearnV2CaseRole
  evidenceGroup: LearnV2EvidenceGroup
  allowedTiers: readonly LearnV2ProvenanceTier[]
  requiresGuideMetadata: boolean
  isGuide: boolean
}

export const LEARN_V2_SURFACE_REGISTRY: Readonly<Record<LearnTeachingSurfaceRole, LearnV2SurfaceDescriptor>> = {
  retrieval_prompt: {
    role: 'retrieval_prompt',
    path: 'surfaces.retrieval_prompt',
    blockKind: 'retrieval',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'immediate',
    caseRole: 'none',
    evidenceGroup: 'retrieval',
    allowedTiers: ['T0_accepted_evidence'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  retrieval_guide: {
    role: 'retrieval_guide',
    path: 'surfaces.retrieval_guide',
    blockKind: 'retrieval',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_retrieval_response',
    caseRole: 'none',
    evidenceGroup: 'retrieval',
    allowedTiers: ['T0_accepted_evidence'],
    requiresGuideMetadata: true,
    isGuide: true,
  },
  prediction_prompt: {
    role: 'prediction_prompt',
    path: 'surfaces.prediction_prompt',
    blockKind: 'cold_attempt',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_retrieval_response',
    caseRole: 'none',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  prediction_guide: {
    role: 'prediction_guide',
    path: 'surfaces.prediction_guide',
    blockKind: 'cold_attempt',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_prediction_response',
    caseRole: 'none',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence'],
    requiresGuideMetadata: true,
    isGuide: true,
  },
  explanation_body: {
    role: 'explanation_body',
    path: 'surfaces.explanation_body',
    blockKind: 'explanation',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_prediction_response',
    caseRole: 'none',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  worked_example_body: {
    role: 'worked_example_body',
    path: 'surfaces.worked_example_body',
    blockKind: 'worked_example',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_prediction_response',
    caseRole: 'worked_example_a',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  practice_prompt: {
    role: 'practice_prompt',
    path: 'surfaces.practice_prompt',
    blockKind: 'faded_example',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_prediction_response',
    caseRole: 'faded_practice_p',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  practice_guide: {
    role: 'practice_guide',
    path: 'surfaces.practice_guide',
    blockKind: 'faded_example',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_practice_response',
    caseRole: 'faded_practice_p',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence'],
    requiresGuideMetadata: true,
    isGuide: true,
  },
  independent_application_prompt: {
    role: 'independent_application_prompt',
    path: 'surfaces.independent_application_prompt',
    blockKind: 'independent_application',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_practice_response',
    caseRole: 'independent_application_b',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  teach_back_prompt: {
    role: 'teach_back_prompt',
    path: 'surfaces.teach_back_prompt',
    blockKind: 'confidence_teach_back',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_practice_response',
    caseRole: 'none',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence', 'T1_fetched_attributed', 'T2_illustrative_synthesis'],
    requiresGuideMetadata: false,
    isGuide: false,
  },
  teach_back_guide: {
    role: 'teach_back_guide',
    path: 'surfaces.teach_back_guide',
    blockKind: 'confidence_teach_back',
    consumers: ['today', 'canvas'],
    releaseBoundary: 'after_application_sealed_and_teach_back_response',
    caseRole: 'none',
    evidenceGroup: 'primary',
    allowedTiers: ['T0_accepted_evidence'],
    requiresGuideMetadata: true,
    isGuide: true,
  },
}

export const LEARN_V2_SURFACE_ROLES = [
  'retrieval_prompt',
  'retrieval_guide',
  'prediction_prompt',
  'prediction_guide',
  'explanation_body',
  'worked_example_body',
  'practice_prompt',
  'practice_guide',
  'independent_application_prompt',
  'teach_back_prompt',
  'teach_back_guide',
] as const satisfies readonly LearnTeachingSurfaceRole[]

export const LEARN_V2_TEACHING_ONLY_SURFACE_ROLES = [
  'retrieval_prompt',
  'retrieval_guide',
  'prediction_prompt',
  'prediction_guide',
  'explanation_body',
  'worked_example_body',
  'practice_prompt',
  'practice_guide',
  'teach_back_prompt',
  'teach_back_guide',
] as const satisfies readonly LearnTeachingSurfaceRole[]

export const LEARN_V2_SAFE_SURFACE_ID_RE = /^[a-z][a-z0-9_:-]{1,63}$/
export const LEARN_V2_SAFE_CASE_ALIAS_RE = /^[a-z][a-z0-9_:-]{1,63}$/

export function issueServerLearnV2SurfaceId(role: LearnTeachingSurfaceRole): string {
  return `srv_surface_${role}`
}

export function issueServerLearnV2CaseAlias(
  role: LearnTeachingSurfaceRole,
  canonicalTextDigest: string,
  practicePromptCanonicalTextDigest?: string | null,
): string | null {
  const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
  if (descriptor.caseRole === 'none') return null
  if (role === 'worked_example_body') {
    return `srv_case_w_${sha256LearnHex(`worked_example_body:${canonicalTextDigest}`).slice(0, 12)}`
  }
  if (role === 'practice_prompt' || role === 'practice_guide') {
    const digest = practicePromptCanonicalTextDigest ?? canonicalTextDigest
    return `srv_case_p_${sha256LearnHex(`faded_practice_p:${digest}`).slice(0, 12)}`
  }
  return `srv_case_a_${sha256LearnHex(`independent_application_prompt:${canonicalTextDigest}`).slice(0, 12)}`
}

export function hasExactServerIssuedLearnV2SurfaceIds(input: {
  role: LearnTeachingSurfaceRole
  surfaceId: string | undefined | null
  caseAlias: string | undefined | null
  canonicalTextDigest: string | undefined | null
  practicePromptCanonicalTextDigest?: string | null
}): boolean {
  if (input.surfaceId !== issueServerLearnV2SurfaceId(input.role)) {
    return false
  }
  const descriptor = LEARN_V2_SURFACE_REGISTRY[input.role]
  if (descriptor.caseRole === 'none') {
    return input.caseAlias === undefined || input.caseAlias === null
  }
  if (!input.canonicalTextDigest?.trim()) {
    return false
  }
  const expectedCaseAlias = issueServerLearnV2CaseAlias(
    input.role,
    input.canonicalTextDigest,
    input.practicePromptCanonicalTextDigest ?? null,
  )
  return expectedCaseAlias !== null && input.caseAlias === expectedCaseAlias
}

export type LearnV2ProseRangeKind = 'assertion' | 'nonfactual_instruction' | 'hypothetical_given'

export type LearnV2ProseRange = {
  startCodeUnit: number
  endCodeUnit: number
  kind: LearnV2ProseRangeKind
  claimOrders: number[]
}

export type LearnV2T1Attribution = {
  fetchedSourceId: string
  fetchedRevision: number
  canonicalLocator: string
  contentDigest: string
  attributionLabel: string
}

export type LearnV2ComparisonGuideMetadata = {
  feedbackMode: 'reference_comparison'
  evaluationStatus: 'not_evaluated'
  essentialPoints: string[]
}

export type LearnV2FadedPracticeMetadata = {
  totalSteps: number
  suppliedStepCount: number
  omittedStepIndexes: number[]
  finalStepSummary: string
}

export type LearnV2TeachingSurfaceV2 = {
  surfaceId: string
  role: LearnTeachingSurfaceRole
  path: string
  targetObjectiveId: string
  evidenceGroup: LearnV2EvidenceGroup
  caseRole: LearnV2CaseRole
  caseAlias: string | null
  releaseBoundary: LearnV2SurfaceReleaseBoundary
  provenanceTier: LearnV2ProvenanceTier
  provenanceLabel: 'source_checked' | 'fetched_attributed' | 'not_source_checked'
  t1Attribution: LearnV2T1Attribution | null
  body: LearnRichContentBody
  canonicalText: string
  canonicalTextDigest: string
  ranges: LearnV2ProseRange[]
  claimOrders: number[]
  comparisonGuide: LearnV2ComparisonGuideMetadata | null
  fadedPractice: LearnV2FadedPracticeMetadata | null
}

export type LearnV2TeachingClaimV2 = {
  order: number
  claim: string
  provenanceTier: LearnV2ProvenanceTier
  evidenceGroup: LearnV2EvidenceGroup
  targetObjectiveId: string
  supportSourceSnapshotIds: string[]
  t1Attribution: LearnV2T1Attribution | null
}

export type LearnV2RemediationManifest = {
  basisAttemptId: string
  repairStrategy: 'trace_steps' | 'contrast_cases' | 'link_evidence' | 'worked_transfer' | 'reteach_failed_criterion'
  failedCaseAlias: string
  changedSurfaceRoles: LearnTeachingSurfaceRole[]
  changedClaimOrders: number[]
  changeSummary: string
}

export type LearnV2TeachingCandidateV2 = {
  version: typeof LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  proseCoverageVersion: typeof LEARN_V2_PROSE_COVERAGE_VERSION
  richContentVersion: typeof LEARN_RICH_CONTENT_VERSION
  generatorVersion: string
  purpose: LearnV2TeachingPurpose
  workload: LearnWorkloadTreatment
  primaryObjectiveId: string
  retrievalState:
    | { status: 'selected', targetObjectiveId: string, priorDeliveryExposureId: string }
    | { status: 'not_applicable_no_prior_teaching', briefMarker: 'no_prior_target' | 'entry_recall' }
    | { status: 'retrieval_target_unknown' }
  teachingAvailability: 't0_backed' | 'teaching_only_t1_t2'
  assessmentEligibility: 'eligible_t0' | 'ineligible_no_t0'
  assessmentRubric: LearnV2AssessmentContract | null
  surfaces: LearnV2TeachingSurfaceV2[]
  claims: LearnV2TeachingClaimV2[]
  remediationManifest: LearnV2RemediationManifest | null
  surfaceManifestDigest: string
}

export type LearnV2TeachingCandidateValidationContext = {
  primaryObjectiveId: string
  acceptedPrimarySourceSnapshotIds: readonly string[]
  acceptedRetrievalSourceSnapshotIds?: readonly string[]
  retrievalTargetObjectiveId?: string | null
  fetchedT1SourceIds?: readonly string[]
  allowTeachingOnlyLowerTiers?: boolean
  assessmentRubricSeparated?: boolean
  forbidApplicationSurface?: boolean
  requireServerIssuedIds?: boolean
  requireDisjointApplicationClaims?: boolean
  failedCaseAlias?: string | null
  forbiddenLinkOrigins?: readonly string[]
}

export type LearnV2HeldOutApplicationCandidate = {
  version: typeof LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
  proseCoverageVersion: typeof LEARN_V2_PROSE_COVERAGE_VERSION
  richContentVersion: typeof LEARN_RICH_CONTENT_VERSION
  generatorVersion: string
  purpose: LearnV2TeachingPurpose
  primaryObjectiveId: string
  surface: LearnV2TeachingSurfaceV2
  claims: LearnV2TeachingClaimV2[]
}

function isHighSurrogateCodeUnit(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogateCodeUnit(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function assertValidUtf16StringAndBoundary(text: string, index: number, label: string): void {
  if (index < 0 || index > text.length) {
    throw new LearnInputValidationError(`${label} boundary ${index} is out of bounds for length ${text.length}`)
  }
  if (index > 0 && index < text.length) {
    const prev = text.charCodeAt(index - 1)
    const curr = text.charCodeAt(index)
    if (isHighSurrogateCodeUnit(prev) && isLowSurrogateCodeUnit(curr)) {
      throw new LearnInputValidationError(`${label} splits a UTF-16 surrogate pair at code unit ${index}`)
    }
  }
}

export function validateLearnV2Utf16RangePartition(
  canonicalText: string,
  rawRanges: unknown,
  options: { maxClaimOrder: number, label?: string },
): LearnV2ProseRange[] {
  const label = options.label ?? 'Surface range partition'
  if (typeof canonicalText !== 'string' || canonicalText.length === 0) {
    throw new LearnInputValidationError(`${label} requires non-empty canonical text`)
  }
  if (canonicalText.length > LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits) {
    throw new LearnInputValidationError(`${label} exceeds ${LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits} UTF-16 code units`)
  }
  // Reject any lone surrogates anywhere in canonicalText.
  for (let i = 0; i < canonicalText.length; i++) {
    const code = canonicalText.charCodeAt(i)
    if (isHighSurrogateCodeUnit(code)) {
      if (i + 1 >= canonicalText.length || !isLowSurrogateCodeUnit(canonicalText.charCodeAt(i + 1))) {
        throw new LearnInputValidationError(`${label} contains an unpaired high UTF-16 surrogate`)
      }
      i++
    }
    else if (isLowSurrogateCodeUnit(code)) {
      throw new LearnInputValidationError(`${label} contains an unpaired low UTF-16 surrogate`)
    }
  }

  if (!Array.isArray(rawRanges) || rawRanges.length < 1 || rawRanges.length > LEARN_V2_CONTENT_V2_LIMITS.maxRangesPerSurface) {
    throw new LearnInputValidationError(`${label} must have 1 to ${LEARN_V2_CONTENT_V2_LIMITS.maxRangesPerSurface} ranges`)
  }

  const ranges: LearnV2ProseRange[] = []
  let cursor = 0
  for (let index = 0; index < rawRanges.length; index++) {
    const raw = object(rawRanges[index], `${label} range ${index}`)
    exact(raw, ['startCodeUnit', 'endCodeUnit', 'kind', 'claimOrders'], `${label} range ${index}`)
    const startCodeUnit = raw.startCodeUnit
    const endCodeUnit = raw.endCodeUnit
    if (
      typeof startCodeUnit !== 'number'
      || typeof endCodeUnit !== 'number'
      || !Number.isSafeInteger(startCodeUnit)
      || !Number.isSafeInteger(endCodeUnit)
    ) {
      throw new LearnInputValidationError(`${label} range ${index} offsets must be safe integers`)
    }
    if (startCodeUnit !== cursor) {
      throw new LearnInputValidationError(`${label} range ${index} has a gap or overlap (expected start ${cursor}, got ${startCodeUnit})`)
    }
    if (endCodeUnit <= startCodeUnit || endCodeUnit > canonicalText.length) {
      throw new LearnInputValidationError(`${label} range ${index} must be a non-empty half-open slice within canonicalText`)
    }
    assertValidUtf16StringAndBoundary(canonicalText, startCodeUnit, `${label} range ${index} start`)
    assertValidUtf16StringAndBoundary(canonicalText, endCodeUnit, `${label} range ${index} end`)

    const kind = raw.kind
    if (kind !== 'assertion' && kind !== 'nonfactual_instruction' && kind !== 'hypothetical_given') {
      throw new LearnInputValidationError(`${label} range ${index} has unsupported kind`)
    }
    if (!Array.isArray(raw.claimOrders)) {
      throw new LearnInputValidationError(`${label} range ${index} claimOrders must be an array`)
    }
    const claimOrders = raw.claimOrders.map((item, cIdx) => order(item, `${label} range ${index} claim ${cIdx}`, options.maxClaimOrder))
    if (new Set(claimOrders).size !== claimOrders.length) {
      throw new LearnInputValidationError(`${label} range ${index} claim links must be unique`)
    }
    if (kind === 'assertion') {
      if (claimOrders.length < 1 || claimOrders.length > LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerRange) {
        throw new LearnInputValidationError(`${label} assertion range ${index} requires 1 to ${LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerRange} claims`)
      }
    }
    else if (claimOrders.length !== 0) {
      throw new LearnInputValidationError(`${label} ${kind} range ${index} must declare zero claim references`)
    }
    ranges.push({ startCodeUnit, endCodeUnit, kind, claimOrders })
    cursor = endCodeUnit
  }

  if (cursor !== canonicalText.length) {
    throw new LearnInputValidationError(`${label} ranges do not partition canonicalText completely (ended at ${cursor} of ${canonicalText.length})`)
  }
  return ranges
}

function validateT1Attribution(
  value: unknown,
  allowedFetchedIds: ReadonlySet<string>,
  label: string,
  forbiddenLinkOrigins?: readonly string[],
): LearnV2T1Attribution {
  const attr = object(value, label)
  exact(attr, ['fetchedSourceId', 'fetchedRevision', 'canonicalLocator', 'contentDigest', 'attributionLabel'], label)
  const fetchedSourceId = string(attr.fetchedSourceId, `${label} fetchedSourceId`, 200)
  if (!allowedFetchedIds.has(fetchedSourceId)) {
    throw new LearnInputValidationError(`tier_policy_failed: ${label} references unpinned fetched T1 source ${fetchedSourceId}`)
  }
  const fetchedRevision = parseLearnContract(learnRevisionSchema, attr.fetchedRevision)
  const rawLocator = string(attr.canonicalLocator, `${label} canonicalLocator`, 512)
  const linkCheck = validateLearnLink(rawLocator, forbiddenLinkOrigins ? { forbiddenOrigins: forbiddenLinkOrigins } : {})
  if (!linkCheck.ok) {
    throw new LearnInputValidationError(`${linkCheck.code}: ${label} canonicalLocator is invalid (${linkCheck.message})`)
  }
  const contentDigest = parseLearnContract(learnDigestSchema, attr.contentDigest)
  const attributionLabel = string(attr.attributionLabel, `${label} attributionLabel`, 200)
  return { fetchedSourceId, fetchedRevision, canonicalLocator: linkCheck.url, contentDigest, attributionLabel }
}

/**
 * Deterministic canonical surface string covering every publishable character of
 * a surface — rich body (Markdown + Mermaid source/descriptions) AND guide
 * comparisonGuide.essentialPoints — for complete UTF-16 prose coverage & digesting.
 */
export function canonicalLearnV2SurfaceText(
  body: LearnRichContentBody,
  comparisonGuide: { essentialPoints: readonly string[] } | null = null,
  options?: LearnLinkValidationOptions,
): string {
  const bodyText = canonicalLearnRichContentText(body, options)
  if (!comparisonGuide || comparisonGuide.essentialPoints.length === 0) return bodyText
  return `${bodyText}\n\n${comparisonGuide.essentialPoints.map(normalizeLineEndings).join('\n')}`
}

export function computeSurfaceManifestDigest(
  surfaces: ReadonlyArray<Pick<LearnV2TeachingSurfaceV2, 'surfaceId' | 'role' | 'path' | 'targetObjectiveId' | 'caseRole' | 'caseAlias' | 'releaseBoundary' | 'provenanceTier' | 'canonicalTextDigest' | 'ranges' | 'claimOrders' | 'comparisonGuide' | 'fadedPractice'>>,
): string {
  return sha256LearnDigest({
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    surfaces: surfaces.map(surface => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      path: surface.path,
      targetObjectiveId: surface.targetObjectiveId,
      caseRole: surface.caseRole,
      caseAlias: surface.caseAlias,
      releaseBoundary: surface.releaseBoundary,
      provenanceTier: surface.provenanceTier,
      canonicalTextDigest: surface.canonicalTextDigest,
      ranges: surface.ranges,
      claimOrders: surface.claimOrders,
      comparisonGuide: surface.comparisonGuide
        ? {
            ...surface.comparisonGuide,
            essentialPoints: surface.comparisonGuide.essentialPoints.map(normalizeLineEndings),
          }
        : null,
      fadedPractice: surface.fadedPractice
        ? {
            ...surface.fadedPractice,
            finalStepSummary: normalizeLineEndings(surface.fadedPractice.finalStepSummary),
          }
        : null,
    })),
  })
}

const FORBIDDEN_SEPARATED_CANDIDATE_KEYS = new Set([
  'assessmentRubricSnapshot',
  'essentialCriterionKeys',
  'criteria',
  'criteriaKeys',
  'criterionResults',
  'allEssentialCriteriaMet',
  'answerKey',
  'rubric',
  'scoringSpec',
  'scoringBinding',
])

export function assertNoForbiddenSeparatedGradingKeys(value: unknown, depth = 0): void {
  if (depth > 12 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenSeparatedGradingKeys(item, depth + 1)
    return
  }
  for (const [key, entry] of Object.entries(value as RecordValue)) {
    if (key === 'assessmentRubric') {
      if (depth > 0 || (entry !== undefined && entry !== null)) {
        throw new LearnInputValidationError('protected_payload_blocked: Separated teaching candidate must not contain assessmentRubric')
      }
      continue
    }
    if (FORBIDDEN_SEPARATED_CANDIDATE_KEYS.has(key)) {
      throw new LearnInputValidationError(`protected_payload_blocked: Separated teaching candidate contains forbidden grading field '${key}'`)
    }
    assertNoForbiddenSeparatedGradingKeys(entry, depth + 1)
  }
}

function tryComputePreManifestDigest(rawSurfaces: readonly RecordValue[]): string | null {
  const entries: Parameters<typeof computeSurfaceManifestDigest>[0][number][] = []
  for (const s of rawSurfaces) {
    const role = s.role as LearnTeachingSurfaceRole
    if (typeof s.role !== 'string' || !Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, role)) return null
    const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
    if (
      typeof s.surfaceId !== 'string'
      || typeof s.targetObjectiveId !== 'string'
      || typeof s.canonicalTextDigest !== 'string'
      || !Array.isArray(s.ranges)
      || !Array.isArray(s.claimOrders)
    ) {
      return null
    }
    entries.push({
      surfaceId: s.surfaceId,
      role,
      path: typeof s.path === 'string' ? s.path : descriptor.path,
      targetObjectiveId: s.targetObjectiveId,
      caseRole: (typeof s.caseRole === 'string' ? s.caseRole : descriptor.caseRole) as LearnV2CaseRole,
      caseAlias: typeof s.caseAlias === 'string' ? s.caseAlias : null,
      releaseBoundary: (typeof s.releaseBoundary === 'string' ? s.releaseBoundary : descriptor.releaseBoundary) as LearnV2SurfaceReleaseBoundary,
      provenanceTier: (typeof s.provenanceTier === 'string' ? s.provenanceTier : 'T0_accepted_evidence') as LearnV2ProvenanceTier,
      canonicalTextDigest: s.canonicalTextDigest,
      ranges: s.ranges as LearnV2ProseRange[],
      claimOrders: s.claimOrders as number[],
      comparisonGuide: (s.comparisonGuide ?? null) as LearnV2ComparisonGuideMetadata | null,
      fadedPractice: (s.fadedPractice ?? null) as LearnV2FadedPracticeMetadata | null,
    })
  }
  return entries.length > 0 ? computeSurfaceManifestDigest(entries) : null
}

export function normalizeLearnV2SessionContentV2ProviderOutput(
  input: unknown,
  aliases: {
    sourceAliases?: ReadonlyMap<string, string>
    objectiveAliases?: ReadonlyMap<string, string>
    failedCaseAlias?: string | null
    forbidApplicationSurface?: boolean
    serverGeneratorVersion?: string
    preserveServerIssuedIds?: boolean
  },
  assessmentRubric: LearnV2AssessmentContract | null,
): RecordValue {
  const candidate = object(input, 'Session content v2 candidate')
  if (Array.isArray(candidate.blocks)) {
    for (const rawBlock of candidate.blocks) {
      if (rawBlock && typeof rawBlock === 'object' && !Array.isArray(rawBlock)) {
        const kind = (rawBlock as RecordValue).kind
        if (typeof kind === 'string' && (LEARN_V2_OBSOLETE_GENERATED_KINDS as readonly string[]).includes(kind)) {
          throw new LearnInputValidationError(`Obsolete generated kind '${kind}' is forbidden in session-content.v2`)
        }
      }
    }
  }
  if (assessmentRubric === null) {
    assertNoForbiddenSeparatedGradingKeys(candidate, 0)
  }
  const normalized: RecordValue = { ...candidate, assessmentRubric }
  if (aliases.serverGeneratorVersion !== undefined && !aliases.preserveServerIssuedIds) {
    if (
      (aliases.forbidApplicationSurface && 'generatorVersion' in candidate)
      || (candidate.generatorVersion !== undefined
        && candidate.generatorVersion !== aliases.serverGeneratorVersion)
    ) {
      throw new LearnInputValidationError('protected_payload_blocked: Provider must not supply untrusted generatorVersion')
    }
    normalized.generatorVersion = aliases.serverGeneratorVersion
  }
  const sourceAliases = aliases.sourceAliases ?? new Map<string, string>()
  const objectiveAliases = aliases.objectiveAliases ?? new Map<string, string>()

  if (typeof normalized.primaryObjectiveId === 'string') {
    normalized.primaryObjectiveId = objectiveAliases.get(normalized.primaryObjectiveId) ?? normalized.primaryObjectiveId
  }

  if (normalized.retrievalState && typeof normalized.retrievalState === 'object' && !Array.isArray(normalized.retrievalState)) {
    const rawRet = normalized.retrievalState as RecordValue
    if (rawRet.status === 'selected' && typeof rawRet.targetObjectiveId === 'string') {
      normalized.retrievalState = {
        ...rawRet,
        targetObjectiveId: objectiveAliases.get(rawRet.targetObjectiveId) ?? rawRet.targetObjectiveId,
      }
    }
  }

  if (Array.isArray(normalized.claims)) {
    normalized.claims = normalized.claims.map((raw) => {
      const claim = object(raw, 'Session content v2 claim')
      return {
        ...claim,
        claim: typeof claim.claim === 'string' ? claim.claim.replace(/\r\n?/g, '\n').trim() : claim.claim,
        targetObjectiveId: typeof claim.targetObjectiveId === 'string'
          ? (objectiveAliases.get(claim.targetObjectiveId) ?? claim.targetObjectiveId)
          : claim.targetObjectiveId,
        supportSourceSnapshotIds: Array.isArray(claim.supportSourceSnapshotIds)
          ? claim.supportSourceSnapshotIds.map(id => typeof id === 'string' ? (sourceAliases.get(id) ?? id) : id)
          : claim.supportSourceSnapshotIds,
      }
    })
  }

  if (Array.isArray(normalized.surfaces)) {
    const preNormalizedSurfaces: RecordValue[] = normalized.surfaces.map((raw) => {
      const surface = object(raw, 'Session content v2 surface')
      if (typeof surface.role === 'string' && (LEARN_V2_OBSOLETE_GENERATED_KINDS as readonly string[]).includes(surface.role)) {
        throw new LearnInputValidationError(`Obsolete generated kind '${surface.role}' is forbidden in session-content.v2`)
      }
      if (
        aliases.forbidApplicationSurface
        && (surface.role === 'independent_application_prompt' || surface.caseRole === 'independent_application_b')
      ) {
        throw new LearnInputValidationError('protected_payload_blocked: Separated teaching generation must not emit independent_application_prompt')
      }
      const resolvedTarget = typeof surface.targetObjectiveId === 'string'
        ? (objectiveAliases.get(surface.targetObjectiveId) ?? surface.targetObjectiveId)
        : surface.targetObjectiveId
      let body = surface.body
      let canonicalText = typeof surface.canonicalText === 'string'
        ? surface.canonicalText.replace(/\r\n?/g, '\n')
        : surface.canonicalText
      if (typeof canonicalText !== 'string' && body && typeof body === 'object' && !Array.isArray(body)) {
        const richRes = validateLearnRichContent(body, {
          maxCodeUnits: LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits,
        })
        if (richRes.ok) {
          body = richRes.value
          const rawGuide = surface.comparisonGuide && typeof surface.comparisonGuide === 'object' && !Array.isArray(surface.comparisonGuide)
            ? surface.comparisonGuide as LearnV2ComparisonGuideMetadata
            : null
          canonicalText = canonicalLearnV2SurfaceText(richRes.value, rawGuide)
        }
      }
      if (
        aliases.forbidApplicationSurface
        && !aliases.preserveServerIssuedIds
        && 'canonicalTextDigest' in surface
      ) {
        throw new LearnInputValidationError('protected_payload_blocked: Provider must not supply canonicalTextDigest')
      }
      const canonicalTextDigest = !aliases.preserveServerIssuedIds && typeof canonicalText === 'string' && surface.canonicalTextDigest === undefined
        ? sha256LearnDigest(canonicalText)
        : surface.canonicalTextDigest
      return {
        ...surface,
        body,
        targetObjectiveId: resolvedTarget,
        canonicalText,
        canonicalTextDigest,
      }
    })

    // Enforce raw provider caseAlias invariants BEFORE overwriting with deterministic server-issued IDs
    // so failed-case alias reuse or intra-session alias collisions still fail closed.
    let rawWorkedAlias: string | null = null
    let rawPracticePromptAlias: string | null = null
    let rawPracticeGuideAlias: string | null = null
    let rawAppAlias: string | null = null
    let practicePromptDigest: string | null = null

    for (const surface of preNormalizedSurfaces) {
      const role = surface.role as LearnTeachingSurfaceRole
      if (typeof surface.role !== 'string' || !Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, role)) continue
      const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
      if (role === 'practice_prompt' && typeof surface.canonicalTextDigest === 'string') {
        practicePromptDigest = surface.canonicalTextDigest
      }
      if (descriptor.caseRole === 'none') {
        if (surface.caseAlias !== null && surface.caseAlias !== undefined) {
          throw new LearnInputValidationError(`Surface '${role}' must have null caseAlias`)
        }
      }
      else if (typeof surface.caseAlias === 'string' && surface.caseAlias.trim().length > 0) {
        const trimmedAlias = surface.caseAlias.trim()
        if (aliases.failedCaseAlias && trimmedAlias === aliases.failedCaseAlias) {
          throw new LearnInputValidationError('Remediation must not reuse the failed case alias in worked example, practice, or application')
        }
        if (role === 'worked_example_body') rawWorkedAlias = trimmedAlias
        else if (role === 'practice_prompt') rawPracticePromptAlias = trimmedAlias
        else if (role === 'practice_guide') rawPracticeGuideAlias = trimmedAlias
        else if (role === 'independent_application_prompt') rawAppAlias = trimmedAlias
      }
    }
    if (rawPracticePromptAlias !== null && rawPracticeGuideAlias !== null && rawPracticePromptAlias !== rawPracticeGuideAlias) {
      throw new LearnInputValidationError('practice_prompt and practice_guide must share the same faded practice caseAlias')
    }
    const rawDistinctCaseAliases = [rawWorkedAlias, rawPracticePromptAlias, rawAppAlias].filter((value): value is string => value !== null)
    if (new Set(rawDistinctCaseAliases).size !== rawDistinctCaseAliases.length) {
      throw new LearnInputValidationError('Worked example, faded practice, and independent application must use distinct case aliases')
    }

    if (aliases.preserveServerIssuedIds) {
      normalized.surfaces = preNormalizedSurfaces
    }
    else {
      const rawManifestDigest = typeof normalized.surfaceManifestDigest === 'string'
        ? tryComputePreManifestDigest(preNormalizedSurfaces)
        : null
      const rawManifestMatched = rawManifestDigest !== null && normalized.surfaceManifestDigest === rawManifestDigest

      const serverIssuedSurfaces = preNormalizedSurfaces.map((surface) => {
        const role = surface.role as LearnTeachingSurfaceRole
        if (typeof surface.role !== 'string' || !Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, role)) {
          return surface
        }
        const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
        const nextSurfaceId = surface.surfaceId === undefined || (typeof surface.surfaceId === 'string' && surface.surfaceId.trim().length > 0)
          ? issueServerLearnV2SurfaceId(role)
          : surface.surfaceId
        let nextCaseAlias = surface.caseAlias
        if (descriptor.caseRole === 'none') {
          nextCaseAlias = null
        }
        else if (
          typeof surface.canonicalTextDigest === 'string'
          && (surface.caseAlias === undefined || (typeof surface.caseAlias === 'string' && surface.caseAlias.trim().length > 0))
        ) {
          nextCaseAlias = issueServerLearnV2CaseAlias(role, surface.canonicalTextDigest, practicePromptDigest)
        }
        return {
          ...surface,
          surfaceId: nextSurfaceId,
          caseAlias: nextCaseAlias,
        }
      })

      normalized.surfaces = serverIssuedSurfaces
      if (rawManifestMatched) {
        const recomputed = tryComputePreManifestDigest(serverIssuedSurfaces)
        if (recomputed) {
          normalized.surfaceManifestDigest = recomputed
        }
      }
    }
  }

  return normalized
}

export function normalizeAndValidateHeldOutApplicationOutput(
  input: unknown,
  context: {
    primaryObjectiveId: string
    sourceAliases?: ReadonlyMap<string, string>
    objectiveAliases?: ReadonlyMap<string, string>
    acceptedPrimarySourceSnapshotIds: readonly string[]
    expectedPurpose: LearnV2TeachingPurpose
    failedCaseAlias?: string | null
    forbiddenLinkOrigins?: readonly string[]
  },
): LearnV2HeldOutApplicationCandidate {
  const raw = object(input, 'Held-out application candidate')
  if ('blocks' in raw || 'surfaces' in raw) {
    throw new LearnInputValidationError('protected_payload_blocked: Held-out application call must emit only a single independent_application_prompt surface')
  }
  assertNoForbiddenSeparatedGradingKeys(raw, 0)
  if ('generatorVersion' in raw) {
    throw new LearnInputValidationError('protected_payload_blocked: Provider must not supply untrusted generatorVersion')
  }
  exact(raw, [
    'version',
    'proseCoverageVersion',
    'richContentVersion',
    'purpose',
    'primaryObjectiveId',
    'surface',
    'claims',
  ], 'Held-out application candidate')

  if (raw.version !== LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) {
    throw new LearnInputValidationError('Held-out application candidate has an unsupported version')
  }
  if (raw.proseCoverageVersion !== LEARN_V2_PROSE_COVERAGE_VERSION) {
    throw new LearnInputValidationError('Held-out application candidate has an unsupported prose coverage version')
  }
  if (raw.richContentVersion !== LEARN_RICH_CONTENT_VERSION) {
    throw new LearnInputValidationError('Held-out application candidate has an unsupported rich content version')
  }
  const generatorVersion = LEARN_V2_GENERATOR_VERSION_V2
  if (raw.purpose !== context.expectedPurpose) {
    throw new LearnInputValidationError('Held-out application candidate purpose does not match session purpose')
  }

  const sourceAliases = context.sourceAliases ?? new Map<string, string>()
  const objectiveAliases = context.objectiveAliases ?? new Map<string, string>()
  const rawObjId = string(raw.primaryObjectiveId, 'Held-out application primaryObjectiveId', 200)
  const primaryObjectiveId = objectiveAliases.get(rawObjId) ?? rawObjId
  if (primaryObjectiveId !== context.primaryObjectiveId) {
    throw new LearnInputValidationError('Held-out application primaryObjectiveId does not match session target')
  }

  const acceptedPrimary = new Set(context.acceptedPrimarySourceSnapshotIds)
  if (acceptedPrimary.size === 0 || acceptedPrimary.size > LEARN_V2_CONTENT_V2_LIMITS.maxSourcesPerSession) {
    throw new LearnInputValidationError('Held-out application requires bounded accepted primary sources')
  }

  if (!Array.isArray(raw.claims) || raw.claims.length < 1 || raw.claims.length > LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface) {
    throw new LearnInputValidationError(`Held-out application requires 1 to ${LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface} T0 primary claims`)
  }
  const claims: LearnV2TeachingClaimV2[] = raw.claims.map((rawClaim, index) => {
    const claim = object(rawClaim, `Held-out application claim ${index}`)
    exact(claim, [
      'order',
      'claim',
      'provenanceTier',
      'evidenceGroup',
      'targetObjectiveId',
      'supportSourceSnapshotIds',
      't1Attribution',
    ], `Held-out application claim ${index}`)
    const claimOrder = order(claim.order, `Held-out application claim ${index}`, LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface - 1)
    if (claimOrder !== index) {
      throw new LearnInputValidationError('Held-out application claims must be densely ordered from 0')
    }
    const claimText = string(typeof claim.claim === 'string' ? claim.claim.replace(/\r\n?/g, '\n') : claim.claim, `Held-out application claim ${index}`, 1_000)
    if (claim.provenanceTier !== 'T0_accepted_evidence') {
      throw new LearnInputValidationError(`tier_policy_failed: Held-out application claim ${index} must be T0_accepted_evidence`)
    }
    if (claim.evidenceGroup !== 'primary') {
      throw new LearnInputValidationError(`Held-out application claim ${index} must use primary evidenceGroup`)
    }
    const rawClaimTarget = string(claim.targetObjectiveId, `Held-out application claim ${index} targetObjectiveId`, 200)
    const targetObjectiveId = objectiveAliases.get(rawClaimTarget) ?? rawClaimTarget
    if (targetObjectiveId !== primaryObjectiveId) {
      throw new LearnInputValidationError(`Held-out application claim ${index} must target primaryObjectiveId`)
    }
    if (!Array.isArray(claim.supportSourceSnapshotIds) || claim.supportSourceSnapshotIds.length < 1 || claim.supportSourceSnapshotIds.length > LEARN_V2_CONTENT_V2_LIMITS.maxSupportsPerClaim) {
      throw new LearnInputValidationError(`Held-out application claim ${index} requires 1 to ${LEARN_V2_CONTENT_V2_LIMITS.maxSupportsPerClaim} accepted primary supports`)
    }
    const supportIds = claim.supportSourceSnapshotIds.map((id, sIdx) => {
      const rawId = string(id, `Held-out application claim ${index} support ${sIdx}`, 200)
      return sourceAliases.get(rawId) ?? rawId
    })
    if (new Set(supportIds).size !== supportIds.length || supportIds.some(id => !acceptedPrimary.has(id))) {
      throw new LearnInputValidationError(`Held-out application claim ${index} cites an unauthorized or duplicate primary source`)
    }
    if (claim.t1Attribution !== null) {
      throw new LearnInputValidationError(`tier_policy_failed: Held-out application T0 claim ${index} must have null t1Attribution`)
    }
    return {
      order: claimOrder,
      claim: claimText,
      provenanceTier: 'T0_accepted_evidence' as const,
      evidenceGroup: 'primary' as const,
      targetObjectiveId,
      supportSourceSnapshotIds: supportIds,
      t1Attribution: null,
    }
  })

  const rawSurface = object(raw.surface, 'Held-out application surface')
  if (rawSurface.role !== 'independent_application_prompt') {
    throw new LearnInputValidationError('protected_payload_blocked: Held-out application call must emit only independent_application_prompt')
  }
  if ('canonicalTextDigest' in rawSurface) {
    throw new LearnInputValidationError('protected_payload_blocked: Provider must not supply canonicalTextDigest')
  }
  exact(rawSurface, [
    'surfaceId',
    'role',
    'path',
    'targetObjectiveId',
    'evidenceGroup',
    'caseRole',
    'caseAlias',
    'releaseBoundary',
    'provenanceTier',
    'provenanceLabel',
    't1Attribution',
    'body',
    'canonicalText',
    'ranges',
    'claimOrders',
    'comparisonGuide',
    'fadedPractice',
  ], 'Held-out application surface')

  const descriptor = LEARN_V2_SURFACE_REGISTRY.independent_application_prompt
  if (rawSurface.path !== descriptor.path) {
    throw new LearnInputValidationError(`Held-out application surface path must be '${descriptor.path}'`)
  }
  if (rawSurface.releaseBoundary !== descriptor.releaseBoundary) {
    throw new LearnInputValidationError(`Held-out application surface releaseBoundary must be '${descriptor.releaseBoundary}'`)
  }
  if (rawSurface.evidenceGroup !== descriptor.evidenceGroup) {
    throw new LearnInputValidationError(`Held-out application surface evidenceGroup must be '${descriptor.evidenceGroup}'`)
  }
  const expectedCaseRoles: readonly LearnV2CaseRole[] = context.expectedPurpose === 'remediation'
    ? ['independent_application_b', 'remediation_replacement']
    : ['independent_application_b']
  if (typeof rawSurface.caseRole !== 'string' || !expectedCaseRoles.includes(rawSurface.caseRole as LearnV2CaseRole)) {
    throw new LearnInputValidationError(`Held-out application surface caseRole is invalid for purpose '${context.expectedPurpose}'`)
  }
  const rawCaseAlias = string(rawSurface.caseAlias, 'Held-out application surface caseAlias', 128)
  if (context.failedCaseAlias && rawCaseAlias === context.failedCaseAlias) {
    throw new LearnInputValidationError('Remediation must not reuse the failed case alias in worked example, practice, or application')
  }
  // Validate raw surfaceId presence before overwriting with deterministic server-issued ID.
  string(rawSurface.surfaceId, 'Held-out application surfaceId', 128)

  const rawSurfaceTarget = string(rawSurface.targetObjectiveId, 'Held-out application surface targetObjectiveId', 200)
  const surfaceTargetObjectiveId = objectiveAliases.get(rawSurfaceTarget) ?? rawSurfaceTarget
  if (surfaceTargetObjectiveId !== primaryObjectiveId) {
    throw new LearnInputValidationError('Held-out application surface must target primaryObjectiveId')
  }
  if (rawSurface.provenanceTier !== 'T0_accepted_evidence' || rawSurface.provenanceLabel !== 'source_checked') {
    throw new LearnInputValidationError('tier_policy_failed: Held-out application surface must be T0_accepted_evidence / source_checked')
  }
  if (rawSurface.t1Attribution !== null || rawSurface.comparisonGuide !== null || rawSurface.fadedPractice !== null) {
    throw new LearnInputValidationError('Held-out application surface must have null t1Attribution, comparisonGuide, and fadedPractice')
  }

  const richResult = validateLearnRichContent(rawSurface.body, {
    maxCodeUnits: LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits,
    allowedClaimOrders: claims.map(c => c.order),
    forbiddenOrigins: context.forbiddenLinkOrigins,
    existingSessionDiagramCount: 0,
  })
  if (!richResult.ok) {
    throw new LearnInputValidationError(`Held-out application surface rich content invalid (${richResult.code}): ${richResult.message}`)
  }
  const linkOpts: LearnLinkValidationOptions | undefined = context.forbiddenLinkOrigins
    ? { forbiddenOrigins: context.forbiddenLinkOrigins }
    : undefined
  const expectedCanonical = canonicalLearnV2SurfaceText(richResult.value, null, linkOpts)
  if (typeof rawSurface.canonicalText === 'string' && rawSurface.canonicalText.replace(/\r\n?/g, '\n') !== expectedCanonical) {
    throw new LearnInputValidationError('Held-out application surface canonicalText must exactly equal deterministic surface canonical text')
  }
  const expectedDigest = sha256LearnDigest(expectedCanonical)
  const ranges = validateLearnV2Utf16RangePartition(expectedCanonical, rawSurface.ranges, {
    maxClaimOrder: claims.length - 1,
    label: 'Surface \'independent_application_prompt\'',
  })
  if (!Array.isArray(rawSurface.claimOrders) || rawSurface.claimOrders.length < 1 || rawSurface.claimOrders.length > LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface) {
    throw new LearnInputValidationError('Held-out application surface requires 1 to 8 claim links')
  }
  const claimOrders = rawSurface.claimOrders.map((item, cIdx) => order(item, `Held-out application surface claim ${cIdx}`, claims.length - 1))
  if (new Set(claimOrders).size !== claimOrders.length) {
    throw new LearnInputValidationError('Held-out application surface claim links must be unique')
  }
  const rangeClaimSet = new Set(ranges.flatMap(r => r.claimOrders))
  const segmentClaimSet = new Set(richResult.stats.claimOrdersUnion)
  const surfaceClaimSet = new Set(claimOrders)
  if (rangeClaimSet.size !== surfaceClaimSet.size || [...rangeClaimSet].some(id => !surfaceClaimSet.has(id))) {
    throw new LearnInputValidationError('Held-out application surface range claim links must match surface claimOrders exactly')
  }
  if (segmentClaimSet.size !== surfaceClaimSet.size || [...segmentClaimSet].some(id => !surfaceClaimSet.has(id))) {
    throw new LearnInputValidationError('Held-out application surface rich-body segment claim links must match surface claimOrders exactly')
  }
  if (surfaceClaimSet.size !== claims.length) {
    throw new LearnInputValidationError('Every held-out application claim must be referenced by independent_application_prompt')
  }

  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion,
    purpose: context.expectedPurpose,
    primaryObjectiveId,
    surface: {
      surfaceId: issueServerLearnV2SurfaceId('independent_application_prompt'),
      role: 'independent_application_prompt',
      path: descriptor.path,
      targetObjectiveId: surfaceTargetObjectiveId,
      evidenceGroup: descriptor.evidenceGroup,
      caseRole: rawSurface.caseRole as LearnV2CaseRole,
      caseAlias: issueServerLearnV2CaseAlias('independent_application_prompt', expectedDigest),
      releaseBoundary: descriptor.releaseBoundary,
      provenanceTier: 'T0_accepted_evidence',
      provenanceLabel: 'source_checked',
      t1Attribution: null,
      body: richResult.value,
      canonicalText: expectedCanonical,
      canonicalTextDigest: expectedDigest,
      ranges,
      claimOrders,
      comparisonGuide: null,
      fadedPractice: null,
    },
    claims,
  }
}

export function validateLearnV2TeachingCandidateV2(
  input: unknown,
  context: LearnV2TeachingCandidateValidationContext,
): LearnV2TeachingCandidateV2 {
  const candidate = object(input, 'Session content v2 candidate')
  if ('blocks' in candidate) {
    throw new LearnInputValidationError('Session content v2 candidate must use registered surfaces, not legacy blocks')
  }
  exact(candidate, [
    'version',
    'proseCoverageVersion',
    'richContentVersion',
    'generatorVersion',
    'purpose',
    'workload',
    'primaryObjectiveId',
    'retrievalState',
    'teachingAvailability',
    'assessmentEligibility',
    'assessmentRubric',
    'surfaces',
    'claims',
    'remediationManifest',
    'surfaceManifestDigest',
  ], 'Session content v2 candidate')

  if (candidate.version !== LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) {
    throw new LearnInputValidationError('Session content v2 candidate has an unsupported version')
  }
  if (candidate.proseCoverageVersion !== LEARN_V2_PROSE_COVERAGE_VERSION) {
    throw new LearnInputValidationError('Session content v2 candidate has an unsupported prose coverage version')
  }
  if (candidate.richContentVersion !== LEARN_RICH_CONTENT_VERSION) {
    throw new LearnInputValidationError('Session content v2 candidate has an unsupported rich content version')
  }
  const generatorVersion = string(candidate.generatorVersion, 'Generator version', 200)
  const purpose = candidate.purpose as LearnV2TeachingPurpose
  if (typeof candidate.purpose !== 'string' || !(LEARN_V2_TEACHING_PURPOSES as readonly string[]).includes(candidate.purpose)) {
    throw new LearnInputValidationError('Session content v2 candidate purpose is invalid')
  }
  const workload = candidate.workload as LearnWorkloadTreatment
  if (typeof candidate.workload !== 'string' || !(LEARN_V2_WORKLOAD_TREATMENTS as readonly string[]).includes(candidate.workload)) {
    throw new LearnInputValidationError('Session content v2 candidate workload is invalid')
  }
  if (purpose === 'remediation' && workload === 'calibration_compact') {
    throw new LearnInputValidationError('Remediation takes precedence over calibration_compact workload')
  }
  const primaryObjectiveId = string(candidate.primaryObjectiveId, 'Primary objective id', 200)
  if (primaryObjectiveId !== context.primaryObjectiveId) {
    throw new LearnInputValidationError('Session content v2 candidate primaryObjectiveId does not match session target')
  }

  // Validate retrievalState against context.retrievalTargetObjectiveId
  const rawRetrieval = object(candidate.retrievalState, 'Retrieval state')
  let retrievalState: LearnV2TeachingCandidateV2['retrievalState']
  if (rawRetrieval.status === 'selected') {
    exact(rawRetrieval, ['status', 'targetObjectiveId', 'priorDeliveryExposureId'], 'Retrieval state')
    const targetObjectiveId = string(rawRetrieval.targetObjectiveId, 'Retrieval target objective id', 200)
    if (!context.retrievalTargetObjectiveId) {
      throw new LearnInputValidationError('retrieval_evidence_unavailable: retrievalState cannot be selected without a Brief retrieval target')
    }
    if (targetObjectiveId !== context.retrievalTargetObjectiveId) {
      throw new LearnInputValidationError('Retrieval target objective does not match Brief target')
    }
    retrievalState = {
      status: 'selected',
      targetObjectiveId,
      priorDeliveryExposureId: string(rawRetrieval.priorDeliveryExposureId, 'Retrieval prior exposure id', 200),
    }
  }
  else if (rawRetrieval.status === 'not_applicable_no_prior_teaching') {
    if (context.retrievalTargetObjectiveId) {
      throw new LearnInputValidationError('Retrieval state must be selected when Brief supplies a retrievalTargetObjectiveId')
    }
    exact(rawRetrieval, ['status', 'briefMarker'], 'Retrieval state')
    if (rawRetrieval.briefMarker !== 'no_prior_target' && rawRetrieval.briefMarker !== 'entry_recall') {
      throw new LearnInputValidationError('No-prior-teaching retrieval marker is invalid')
    }
    retrievalState = { status: 'not_applicable_no_prior_teaching', briefMarker: rawRetrieval.briefMarker }
  }
  else if (rawRetrieval.status === 'retrieval_target_unknown') {
    if (context.retrievalTargetObjectiveId) {
      throw new LearnInputValidationError('Retrieval state must be selected when Brief supplies a retrievalTargetObjectiveId')
    }
    exact(rawRetrieval, ['status'], 'Retrieval state')
    retrievalState = { status: 'retrieval_target_unknown' }
  }
  else {
    throw new LearnInputValidationError('Session content v2 retrievalState is invalid')
  }

  const teachingAvailability = candidate.teachingAvailability
  const assessmentEligibility = candidate.assessmentEligibility
  if (teachingAvailability !== 't0_backed' && teachingAvailability !== 'teaching_only_t1_t2') {
    throw new LearnInputValidationError('teachingAvailability is invalid')
  }
  if (assessmentEligibility !== 'eligible_t0' && assessmentEligibility !== 'ineligible_no_t0') {
    throw new LearnInputValidationError('assessmentEligibility is invalid')
  }
  if (teachingAvailability === 'teaching_only_t1_t2') {
    if (!context.allowTeachingOnlyLowerTiers) {
      throw new LearnInputValidationError('tier_policy_failed: teaching_only_t1_t2 lane is not admitted for this session')
    }
    if (assessmentEligibility !== 'ineligible_no_t0' || candidate.assessmentRubric !== null) {
      throw new LearnInputValidationError('tier_policy_failed: teaching_only_t1_t2 cannot be assessment-eligible or carry an assessment rubric')
    }
  }
  else if (assessmentEligibility !== 'eligible_t0') {
    throw new LearnInputValidationError('t0_backed teaching session requires eligible_t0 and a valid assessment rubric')
  }
  else if (context.assessmentRubricSeparated) {
    if (candidate.assessmentRubric !== null) {
      throw new LearnInputValidationError('protected_payload_blocked: Separated teaching candidate must not carry assessmentRubric')
    }
  }
  else if (candidate.assessmentRubric === null) {
    throw new LearnInputValidationError('t0_backed teaching session requires eligible_t0 and a valid assessment rubric')
  }

  const assessmentRubric = candidate.assessmentRubric === null
    ? null
    : assessment(candidate.assessmentRubric)

  // Validate source bounds
  const acceptedPrimary = new Set(context.acceptedPrimarySourceSnapshotIds)
  const acceptedRetrieval = new Set(context.acceptedRetrievalSourceSnapshotIds ?? [])
  const fetchedT1 = new Set(context.fetchedT1SourceIds ?? [])
  const combinedSourceCount = new Set([...acceptedPrimary, ...acceptedRetrieval, ...fetchedT1]).size
  if (combinedSourceCount > LEARN_V2_CONTENT_V2_LIMITS.maxSourcesPerSession) {
    throw new LearnInputValidationError('Session content v2 sources exceed the bounded ceiling of 64')
  }
  if (teachingAvailability === 't0_backed' && acceptedPrimary.size === 0) {
    throw new LearnInputValidationError('t0_backed session content requires accepted primary sources')
  }

  // Validate claims
  if (!Array.isArray(candidate.claims) || candidate.claims.length > LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSession) {
    throw new LearnInputValidationError('Session content v2 claims exceed the bounded contract (max 32)')
  }
  let totalT0Pairs = 0
  let t0ClaimCount = 0
  const claims: LearnV2TeachingClaimV2[] = candidate.claims.map((raw, index) => {
    const claim = object(raw, `Claim ${index}`)
    exact(claim, [
      'order',
      'claim',
      'provenanceTier',
      'evidenceGroup',
      'targetObjectiveId',
      'supportSourceSnapshotIds',
      't1Attribution',
    ], `Claim ${index}`)
    const claimOrder = order(claim.order, `Claim ${index}`, LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSession - 1)
    if (claimOrder !== index) {
      throw new LearnInputValidationError('Session content v2 claims must be densely ordered from 0')
    }
    const claimText = string(claim.claim, `Claim ${index}`, 1_000)
    const provenanceTier = claim.provenanceTier
    if (provenanceTier !== 'T0_accepted_evidence' && provenanceTier !== 'T1_fetched_attributed' && provenanceTier !== 'T2_illustrative_synthesis') {
      throw new LearnInputValidationError(`tier_policy_failed: Claim ${index} has invalid provenance tier`)
    }
    const evidenceGroup = claim.evidenceGroup
    if (evidenceGroup !== 'primary' && evidenceGroup !== 'retrieval') {
      throw new LearnInputValidationError(`Claim ${index} has invalid evidenceGroup`)
    }
    const targetObjectiveId = string(claim.targetObjectiveId, `Claim ${index} targetObjectiveId`, 200)
    if (evidenceGroup === 'primary' && targetObjectiveId !== primaryObjectiveId) {
      throw new LearnInputValidationError(`Primary claim ${index} must target primaryObjectiveId`)
    }
    if (evidenceGroup === 'retrieval') {
      if (retrievalState.status !== 'selected' || targetObjectiveId !== retrievalState.targetObjectiveId) {
        throw new LearnInputValidationError(`Retrieval claim ${index} does not match selected retrieval target`)
      }
      if (provenanceTier !== 'T0_accepted_evidence') {
        throw new LearnInputValidationError(`tier_policy_failed: Retrieval claim ${index} must be T0_accepted_evidence`)
      }
    }

    if (!Array.isArray(claim.supportSourceSnapshotIds)) {
      throw new LearnInputValidationError(`Claim ${index} supportSourceSnapshotIds must be an array`)
    }
    const supportIds = claim.supportSourceSnapshotIds.map((id, sIdx) => string(id, `Claim ${index} support ${sIdx}`, 200))
    if (new Set(supportIds).size !== supportIds.length) {
      throw new LearnInputValidationError(`Claim ${index} support source IDs must be unique`)
    }

    let t1Attribution: LearnV2T1Attribution | null = null
    if (provenanceTier === 'T0_accepted_evidence') {
      if (supportIds.length < 1 || supportIds.length > LEARN_V2_CONTENT_V2_LIMITS.maxSupportsPerClaim) {
        throw new LearnInputValidationError(`Every factual claim requires 1 to ${LEARN_V2_CONTENT_V2_LIMITS.maxSupportsPerClaim} accepted supports`)
      }
      const allowedGroupSources = evidenceGroup === 'retrieval' ? acceptedRetrieval : acceptedPrimary
      if (supportIds.some(id => !allowedGroupSources.has(id))) {
        throw new LearnInputValidationError(`Every factual claim requires an accepted source from its ${evidenceGroup} evidence group`)
      }
      if (claim.t1Attribution !== null) {
        throw new LearnInputValidationError(`tier_policy_failed: T0 claim ${index} must not include t1Attribution`)
      }
      totalT0Pairs += supportIds.length
      t0ClaimCount++
    }
    else if (provenanceTier === 'T1_fetched_attributed') {
      if (supportIds.length !== 0) {
        throw new LearnInputValidationError(`tier_policy_failed: T1 claim ${index} must not fabricate accepted supportSourceSnapshotIds`)
      }
      t1Attribution = validateT1Attribution(claim.t1Attribution, fetchedT1, `Claim ${index} t1Attribution`, context.forbiddenLinkOrigins)
    }
    else {
      // T2_illustrative_synthesis
      if (supportIds.length !== 0 || claim.t1Attribution !== null) {
        throw new LearnInputValidationError(`tier_policy_failed: T2 claim ${index} must not carry fake supportSourceSnapshotIds or t1Attribution`)
      }
    }

    return {
      order: claimOrder,
      claim: claimText,
      provenanceTier,
      evidenceGroup,
      targetObjectiveId,
      supportSourceSnapshotIds: supportIds,
      t1Attribution,
    }
  })

  if (totalT0Pairs > LEARN_V2_CONTENT_V2_LIMITS.maxClaimSourcePairs) {
    throw new LearnInputValidationError(`T0 claim/source pairs exceed the bounded ceiling of ${LEARN_V2_CONTENT_V2_LIMITS.maxClaimSourcePairs}`)
  }
  if (teachingAvailability === 't0_backed' && t0ClaimCount < 1) {
    throw new LearnInputValidationError('tier_policy_failed: t0_backed session content requires at least one T0_accepted_evidence claim')
  }
  if (teachingAvailability === 'teaching_only_t1_t2' && t0ClaimCount > 0) {
    throw new LearnInputValidationError('tier_policy_failed: teaching_only_t1_t2 must not mix T0 claims into a teaching-only session')
  }

  // Validate surfaces
  if (!Array.isArray(candidate.surfaces) || candidate.surfaces.length < 1 || candidate.surfaces.length > LEARN_V2_CONTENT_V2_LIMITS.maxSurfaces) {
    throw new LearnInputValidationError(`Session content v2 must contain 1 to ${LEARN_V2_CONTENT_V2_LIMITS.maxSurfaces} registered surfaces`)
  }

  const seenRoles = new Set<LearnTeachingSurfaceRole>()
  const seenSurfaceIds = new Set<string>()
  const referencedClaimOrders = new Set<number>()
  let totalDiagrams = 0
  const maxClaimOrder = claims.length - 1

  const surfaces: LearnV2TeachingSurfaceV2[] = candidate.surfaces.map((raw, index) => {
    const surface = object(raw, `Surface ${index}`)
    if (typeof surface.role === 'string' && (LEARN_V2_OBSOLETE_GENERATED_KINDS as readonly string[]).includes(surface.role)) {
      throw new LearnInputValidationError(`Obsolete generated kind '${surface.role}' is forbidden in session-content.v2`)
    }
    exact(surface, [
      'surfaceId',
      'role',
      'path',
      'targetObjectiveId',
      'evidenceGroup',
      'caseRole',
      'caseAlias',
      'releaseBoundary',
      'provenanceTier',
      'provenanceLabel',
      't1Attribution',
      'body',
      'canonicalText',
      'canonicalTextDigest',
      'ranges',
      'claimOrders',
      'comparisonGuide',
      'fadedPractice',
    ], `Surface ${index}`)

    const surfaceId = string(surface.surfaceId, `Surface ${index} surfaceId`, 128)
    if (!LEARN_V2_SAFE_SURFACE_ID_RE.test(surfaceId)) {
      throw new LearnInputValidationError(`protected_payload_blocked: Surface ${index} surfaceId must be a safe server-issued identifier`)
    }
    if (seenSurfaceIds.has(surfaceId)) {
      throw new LearnInputValidationError(`Duplicate surfaceId '${surfaceId}'`)
    }
    seenSurfaceIds.add(surfaceId)

    const role = surface.role as LearnTeachingSurfaceRole
    if (typeof surface.role !== 'string' || !Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, surface.role)) {
      throw new LearnInputValidationError(`Surface ${index} has unregistered role '${String(surface.role)}'`)
    }
    if (context.forbidApplicationSurface && (role === 'independent_application_prompt' || surface.caseRole === 'independent_application_b')) {
      throw new LearnInputValidationError('protected_payload_blocked: Separated teaching generation must not emit independent_application_prompt')
    }
    if (seenRoles.has(role)) {
      throw new LearnInputValidationError(`Duplicate surface role '${role}'`)
    }
    seenRoles.add(role)
    const descriptor = LEARN_V2_SURFACE_REGISTRY[role]

    if (surface.path !== descriptor.path) {
      throw new LearnInputValidationError(`Surface '${role}' path must be '${descriptor.path}'`)
    }
    if (surface.releaseBoundary !== descriptor.releaseBoundary) {
      throw new LearnInputValidationError(`Surface '${role}' releaseBoundary must be '${descriptor.releaseBoundary}'`)
    }
    if (surface.evidenceGroup !== descriptor.evidenceGroup) {
      throw new LearnInputValidationError(`Surface '${role}' evidenceGroup must be '${descriptor.evidenceGroup}'`)
    }
    const expectedCaseRoles = purpose === 'remediation' && descriptor.caseRole !== 'none'
      ? [descriptor.caseRole, 'remediation_replacement']
      : [descriptor.caseRole]
    if (typeof surface.caseRole !== 'string' || !expectedCaseRoles.includes(surface.caseRole as LearnV2CaseRole)) {
      throw new LearnInputValidationError(`Surface '${role}' caseRole is invalid for purpose '${purpose}'`)
    }
    const caseRole = surface.caseRole as LearnV2CaseRole
    const caseAlias = surface.caseAlias === null ? null : string(surface.caseAlias, `Surface '${role}' caseAlias`, 128)
    if (caseAlias !== null && !LEARN_V2_SAFE_CASE_ALIAS_RE.test(caseAlias)) {
      throw new LearnInputValidationError(`protected_payload_blocked: Surface '${role}' caseAlias must be a safe server-issued identifier`)
    }
    if (descriptor.caseRole !== 'none' && caseAlias === null) {
      throw new LearnInputValidationError(`Surface '${role}' requires a non-null caseAlias`)
    }
    if (descriptor.caseRole === 'none' && caseAlias !== null) {
      throw new LearnInputValidationError(`Surface '${role}' must have null caseAlias`)
    }

    const targetObjectiveId = string(surface.targetObjectiveId, `Surface '${role}' targetObjectiveId`, 200)
    if (descriptor.evidenceGroup === 'retrieval') {
      if (retrievalState.status !== 'selected' || targetObjectiveId !== retrievalState.targetObjectiveId) {
        throw new LearnInputValidationError(`Retrieval surface '${role}' does not match selected retrieval target`)
      }
    }
    else if (targetObjectiveId !== primaryObjectiveId) {
      throw new LearnInputValidationError(`Surface '${role}' must target primaryObjectiveId`)
    }

    const provenanceTier = surface.provenanceTier as LearnV2ProvenanceTier
    if (typeof surface.provenanceTier !== 'string' || !descriptor.allowedTiers.includes(provenanceTier)) {
      throw new LearnInputValidationError(`tier_policy_failed: Surface '${role}' does not allow provenance tier '${String(surface.provenanceTier)}'`)
    }
    const expectedProvenanceLabel = provenanceTier === 'T0_accepted_evidence'
      ? 'source_checked'
      : provenanceTier === 'T1_fetched_attributed'
        ? 'fetched_attributed'
        : 'not_source_checked'
    if (surface.provenanceLabel !== expectedProvenanceLabel) {
      throw new LearnInputValidationError(`tier_policy_failed: Surface '${role}' provenanceLabel must be '${expectedProvenanceLabel}'`)
    }
    const t1Attribution = provenanceTier === 'T1_fetched_attributed'
      ? validateT1Attribution(surface.t1Attribution, fetchedT1, `Surface '${role}' t1Attribution`, context.forbiddenLinkOrigins)
      : (() => {
          if (surface.t1Attribution !== null) {
            throw new LearnInputValidationError(`tier_policy_failed: Surface '${role}' of tier ${provenanceTier} must have null t1Attribution`)
          }
          return null
        })()

    // Validate comparisonGuide metadata BEFORE computing combined canonicalText & 4,000-unit ceiling
    let comparisonGuide: LearnV2ComparisonGuideMetadata | null = null
    if (descriptor.requiresGuideMetadata) {
      const guide = object(surface.comparisonGuide, `Surface '${role}' comparisonGuide`)
      exact(guide, ['feedbackMode', 'evaluationStatus', 'essentialPoints'], `Surface '${role}' comparisonGuide`)
      if (guide.feedbackMode !== 'reference_comparison' || guide.evaluationStatus !== 'not_evaluated') {
        throw new LearnInputValidationError(`Surface '${role}' comparisonGuide must be reference_comparison / not_evaluated`)
      }
      if (
        !Array.isArray(guide.essentialPoints)
        || guide.essentialPoints.length < LEARN_V2_CONTENT_V2_LIMITS.minGuideEssentialPoints
        || guide.essentialPoints.length > LEARN_V2_CONTENT_V2_LIMITS.maxGuideEssentialPoints
      ) {
        throw new LearnInputValidationError(`Surface '${role}' comparisonGuide requires 1 to 4 essential points`)
      }
      const essentialPoints = guide.essentialPoints.map((pt, pIdx) => {
        const rawPoint = string(pt, `Surface '${role}' essential point ${pIdx}`, 800)
        const normalizedPoint = normalizeLineEndings(rawPoint)
        if (hasUnpairedUtf16Surrogate(normalizedPoint) || hasProhibitedRichTextChars(normalizedPoint)) {
          throw new LearnInputValidationError(`Surface '${role}' essential point ${pIdx} contains prohibited control, format, or unpaired surrogate characters`)
        }
        return normalizedPoint
      })
      comparisonGuide = {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints,
      }
    }
    else if (surface.comparisonGuide !== null) {
      throw new LearnInputValidationError(`Non-guide surface '${role}' must have null comparisonGuide`)
    }

    // Validate rich body and deterministic combined canonical text (body + guide essentialPoints)
    const richResult = validateLearnRichContent(surface.body, {
      maxCodeUnits: LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits,
      allowedClaimOrders: claims.map(c => c.order),
      forbiddenOrigins: context.forbiddenLinkOrigins,
      existingSessionDiagramCount: totalDiagrams,
    })
    if (!richResult.ok) {
      throw new LearnInputValidationError(`Surface '${role}' rich content invalid (${richResult.code}): ${richResult.message}`)
    }
    totalDiagrams += richResult.stats.diagramCount
    if (totalDiagrams > LEARN_V2_CONTENT_V2_LIMITS.maxDiagramsPerSession) {
      throw new LearnInputValidationError(`Rich content exceeds session ceiling of ${LEARN_V2_CONTENT_V2_LIMITS.maxDiagramsPerSession} diagrams`)
    }

    const linkOpts: LearnLinkValidationOptions | undefined = context.forbiddenLinkOrigins
      ? { forbiddenOrigins: context.forbiddenLinkOrigins }
      : undefined
    const expectedCanonical = canonicalLearnV2SurfaceText(richResult.value, comparisonGuide, linkOpts)
    if (expectedCanonical.length > LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits) {
      throw new LearnInputValidationError(`Surface '${role}' combined body and essentialPoints exceed ${LEARN_V2_CONTENT_V2_LIMITS.maxSurfaceCodeUnits} UTF-16 code units`)
    }
    if (typeof surface.canonicalText !== 'string' || surface.canonicalText !== expectedCanonical) {
      throw new LearnInputValidationError(`Surface '${role}' canonicalText must exactly equal deterministic surface canonical text`)
    }
    const expectedDigest = sha256LearnDigest(expectedCanonical)
    if (surface.canonicalTextDigest !== expectedDigest) {
      throw new LearnInputValidationError(`Surface '${role}' canonicalTextDigest does not match canonicalText`)
    }

    // Validate UTF-16 complete range partition over full canonicalText (body + guide essentialPoints)
    const ranges = validateLearnV2Utf16RangePartition(expectedCanonical, surface.ranges, {
      maxClaimOrder,
      label: `Surface '${role}'`,
    })

    // Validate surface claimOrders match BOTH range assertions AND rich-body segment claim union
    if (!Array.isArray(surface.claimOrders) || surface.claimOrders.length > LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface) {
      throw new LearnInputValidationError(`Surface '${role}' claimOrders exceed the bounded ceiling of ${LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface}`)
    }
    const claimOrders = surface.claimOrders.map((item, cIdx) => order(item, `Surface '${role}' claim ${cIdx}`, maxClaimOrder))
    if (new Set(claimOrders).size !== claimOrders.length) {
      throw new LearnInputValidationError(`Surface '${role}' claim links must be unique`)
    }
    if (descriptor.isGuide && claimOrders.length < 1) {
      throw new LearnInputValidationError(`tier_policy_failed: Guide surface '${role}' requires at least one T0_accepted_evidence claim`)
    }

    const rangeClaimSet = new Set(ranges.flatMap(range => range.claimOrders))
    const segmentClaimSet = new Set(richResult.stats.claimOrdersUnion)
    const surfaceClaimSet = new Set(claimOrders)

    if (rangeClaimSet.size !== surfaceClaimSet.size || [...rangeClaimSet].some(id => !surfaceClaimSet.has(id))) {
      throw new LearnInputValidationError(`Surface '${role}' range claim links must match surface claimOrders exactly`)
    }
    if (segmentClaimSet.size !== surfaceClaimSet.size || [...segmentClaimSet].some(id => !surfaceClaimSet.has(id))) {
      throw new LearnInputValidationError(`Surface '${role}' rich-body segment claim links must match surface claimOrders exactly`)
    }

    // Check claim existence, tier isolation (no mixed-tier laundering!), and evidence group match
    for (const claimOrder of claimOrders) {
      const claim = claims[claimOrder]
      if (!claim) {
        throw new LearnInputValidationError(`Surface '${role}' references unknown claim order ${claimOrder}`)
      }
      if (claim.provenanceTier !== provenanceTier) {
        throw new LearnInputValidationError(`tier_policy_failed: Surface '${role}' (${provenanceTier}) cannot reference claim ${claimOrder} of tier ${claim.provenanceTier} (mixed-tier laundering forbidden)`)
      }
      if (claim.evidenceGroup !== descriptor.evidenceGroup) {
        throw new LearnInputValidationError(`Surface '${role}' cannot reference claim ${claimOrder} from ${claim.evidenceGroup} evidence group`)
      }
      referencedClaimOrders.add(claimOrder)
    }

    // Validate fadedPractice metadata on practice_prompt / practice_guide
    let fadedPractice: LearnV2FadedPracticeMetadata | null = null
    if (role === 'practice_prompt' || role === 'practice_guide') {
      const fp = object(surface.fadedPractice, `Surface '${role}' fadedPractice`)
      exact(fp, ['totalSteps', 'suppliedStepCount', 'omittedStepIndexes', 'finalStepSummary'], `Surface '${role}' fadedPractice`)
      const totalSteps = fp.totalSteps
      const suppliedStepCount = fp.suppliedStepCount
      if (
        typeof totalSteps !== 'number'
        || !Number.isSafeInteger(totalSteps)
        || totalSteps < LEARN_V2_CONTENT_V2_LIMITS.minFadedPracticeSteps
        || totalSteps > LEARN_V2_CONTENT_V2_LIMITS.maxFadedPracticeSteps
      ) {
        throw new LearnInputValidationError(`Surface '${role}' fadedPractice totalSteps must be between 2 and 8`)
      }
      if (
        typeof suppliedStepCount !== 'number'
        || !Number.isSafeInteger(suppliedStepCount)
        || suppliedStepCount < 1
        || suppliedStepCount >= totalSteps
      ) {
        throw new LearnInputValidationError(`Surface '${role}' fadedPractice suppliedStepCount must be 1..(totalSteps - 1)`)
      }
      if (!Array.isArray(fp.omittedStepIndexes) || fp.omittedStepIndexes.length < 1) {
        throw new LearnInputValidationError(`Surface '${role}' fadedPractice must omit at least the final step`)
      }
      const omittedStepIndexes = fp.omittedStepIndexes.map((idx, oIdx) => order(idx, `Omitted step ${oIdx}`, totalSteps - 1))
      const expectedOmittedSteps = Array.from({ length: totalSteps - suppliedStepCount }, (_, offset) => suppliedStepCount + offset)
      if (
        suppliedStepCount + omittedStepIndexes.length !== totalSteps
        || omittedStepIndexes.length !== expectedOmittedSteps.length
        || omittedStepIndexes.some((stepIdx, idx) => stepIdx !== expectedOmittedSteps[idx])
      ) {
        throw new LearnInputValidationError(`Surface '${role}' fadedPractice omittedStepIndexes must exactly equal ${suppliedStepCount}..${totalSteps - 1}`)
      }
      const rawFinalStepSummary = string(fp.finalStepSummary, `Surface '${role}' finalStepSummary`, 400)
      const finalStepSummary = normalizeLineEndings(rawFinalStepSummary)
      if (hasUnpairedUtf16Surrogate(finalStepSummary) || hasProhibitedRichTextChars(finalStepSummary)) {
        throw new LearnInputValidationError(`Surface '${role}' finalStepSummary contains prohibited control, format, or unpaired surrogate characters`)
      }
      const normalizeForLeakCheck = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim()
      const normalizedSurfaceText = normalizeForLeakCheck(expectedCanonical)
      const normalizedFinalStep = normalizeForLeakCheck(finalStepSummary)
      if (role === 'practice_prompt' && normalizedSurfaceText.includes(normalizedFinalStep)) {
        throw new LearnInputValidationError('practice_prompt must not reveal the omitted final step summary')
      }
      if (role === 'practice_guide' && !normalizedSurfaceText.includes(normalizedFinalStep)) {
        throw new LearnInputValidationError('practice_guide must supply the omitted final step summary')
      }
      fadedPractice = { totalSteps, suppliedStepCount, omittedStepIndexes, finalStepSummary }
    }
    else if (surface.fadedPractice !== null) {
      throw new LearnInputValidationError(`Surface '${role}' must have null fadedPractice`)
    }

    return {
      surfaceId,
      role,
      path: descriptor.path,
      targetObjectiveId,
      evidenceGroup: descriptor.evidenceGroup,
      caseRole,
      caseAlias,
      releaseBoundary: descriptor.releaseBoundary,
      provenanceTier,
      provenanceLabel: expectedProvenanceLabel,
      t1Attribution,
      body: richResult.value,
      canonicalText: expectedCanonical,
      canonicalTextDigest: expectedDigest,
      ranges,
      claimOrders,
      comparisonGuide,
      fadedPractice,
    }
  })

  // Every declared claim must be referenced by at least one surface (no unused claims!)
  if (referencedClaimOrders.size !== claims.length) {
    throw new LearnInputValidationError('Every claim must be referenced by at least one registered surface')
  }

  // Enforce retrieval surface presence vs absence
  if (retrievalState.status === 'selected') {
    if (!seenRoles.has('retrieval_prompt') || !seenRoles.has('retrieval_guide')) {
      throw new LearnInputValidationError('Selected retrieval target requires both retrieval_prompt and retrieval_guide surfaces')
    }
  }
  else if (seenRoles.has('retrieval_prompt') || seenRoles.has('retrieval_guide')) {
    throw new LearnInputValidationError('Sessions without a selected retrieval target must not create retrieval surfaces')
  }

  // Enforce required primary teaching surfaces for t0_backed sessions
  if (teachingAvailability === 't0_backed') {
    const requiredPrimaryRoles: LearnTeachingSurfaceRole[] = [
      'prediction_prompt',
      'prediction_guide',
      'explanation_body',
      'worked_example_body',
      'practice_prompt',
      'practice_guide',
      ...(context.forbidApplicationSurface ? [] : ['independent_application_prompt' as const]),
      'teach_back_prompt',
      'teach_back_guide',
    ]
    for (const requiredRole of requiredPrimaryRoles) {
      if (!seenRoles.has(requiredRole)) {
        throw new LearnInputValidationError(`t0_backed teaching session requires registered surface '${requiredRole}'`)
      }
    }
  }
  else {
    // teaching_only_t1_t2 requires at least explanation_body and forbids independent_application_prompt
    if (!seenRoles.has('explanation_body')) {
      throw new LearnInputValidationError('teaching_only_t1_t2 session requires explanation_body')
    }
    if (seenRoles.has('independent_application_prompt')) {
      throw new LearnInputValidationError('tier_policy_failed: teaching_only_t1_t2 cannot include independent_application_prompt')
    }
  }

  // Enforce distinct case aliases between worked example A, faded practice P, and independent application B
  const byRole = new Map(surfaces.map(surface => [surface.role, surface]))
  const practicePromptSurface = byRole.get('practice_prompt')
  const practiceGuideSurface = byRole.get('practice_guide')
  if (context.requireServerIssuedIds) {
    for (const surface of surfaces) {
      const expectedSurfaceId = issueServerLearnV2SurfaceId(surface.role)
      if (surface.surfaceId !== expectedSurfaceId) {
        throw new LearnInputValidationError(`protected_payload_blocked: Surface '${surface.role}' surfaceId must match server-issued identifier`)
      }
      const expectedCaseAlias = issueServerLearnV2CaseAlias(
        surface.role,
        surface.canonicalTextDigest,
        practicePromptSurface?.canonicalTextDigest ?? null,
      )
      if (surface.caseAlias !== expectedCaseAlias) {
        throw new LearnInputValidationError(`protected_payload_blocked: Surface '${surface.role}' caseAlias must match server-issued identifier`)
      }
    }
  }
  if (context.requireDisjointApplicationClaims) {
    const appSurface = byRole.get('independent_application_prompt')
    if (appSurface) {
      const appClaimSet = new Set(appSurface.claimOrders)
      for (const surface of surfaces) {
        if (surface.role === 'independent_application_prompt') continue
        if (surface.claimOrders.some(claimOrder => appClaimSet.has(claimOrder))) {
          throw new LearnInputValidationError('protected_payload_blocked: Held-out independent application claims must stay disjoint from pre-assessment teaching surfaces')
        }
      }
    }
  }
  const workedAlias = byRole.get('worked_example_body')?.caseAlias ?? null
  const practicePromptAlias = practicePromptSurface?.caseAlias ?? null
  const practiceGuideAlias = practiceGuideSurface?.caseAlias ?? null
  const appAlias = byRole.get('independent_application_prompt')?.caseAlias ?? null

  if (practicePromptAlias !== null && practiceGuideAlias !== null && practicePromptAlias !== practiceGuideAlias) {
    throw new LearnInputValidationError('practice_prompt and practice_guide must share the same faded practice caseAlias')
  }
  const distinctCaseAliases = [workedAlias, practicePromptAlias, appAlias].filter((value): value is string => value !== null)
  if (new Set(distinctCaseAliases).size !== distinctCaseAliases.length) {
    throw new LearnInputValidationError('Worked example, faded practice, and independent application must use distinct case aliases')
  }

  // Validate practice_prompt and practice_guide share identical fadedPractice metadata
  if (practicePromptSurface?.fadedPractice && practiceGuideSurface?.fadedPractice) {
    const a = practicePromptSurface.fadedPractice
    const b = practiceGuideSurface.fadedPractice
    if (
      a.totalSteps !== b.totalSteps
      || a.suppliedStepCount !== b.suppliedStepCount
      || a.finalStepSummary !== b.finalStepSummary
      || a.omittedStepIndexes.join(',') !== b.omittedStepIndexes.join(',')
    ) {
      throw new LearnInputValidationError('practice_prompt and practice_guide fadedPractice pins must match')
    }
  }

  // Validate remediationManifest
  let remediationManifest: LearnV2RemediationManifest | null = null
  if (purpose === 'remediation') {
    const rawRem = object(candidate.remediationManifest, 'Remediation manifest')
    exact(rawRem, ['basisAttemptId', 'repairStrategy', 'failedCaseAlias', 'changedSurfaceRoles', 'changedClaimOrders', 'changeSummary'], 'Remediation manifest')
    const basisAttemptId = string(rawRem.basisAttemptId, 'Remediation basisAttemptId', 200)
    const repairStrategy = rawRem.repairStrategy
    if (
      repairStrategy !== 'trace_steps'
      && repairStrategy !== 'contrast_cases'
      && repairStrategy !== 'link_evidence'
      && repairStrategy !== 'worked_transfer'
      && repairStrategy !== 'reteach_failed_criterion'
    ) {
      throw new LearnInputValidationError('Remediation manifest repairStrategy is invalid')
    }
    const failedCaseAlias = string(rawRem.failedCaseAlias, 'Remediation failedCaseAlias', 128)
    if (context.failedCaseAlias && failedCaseAlias !== context.failedCaseAlias) {
      throw new LearnInputValidationError('Remediation failedCaseAlias does not match prior attempt case alias')
    }
    if (distinctCaseAliases.includes(failedCaseAlias)) {
      throw new LearnInputValidationError('Remediation must not reuse the failed case alias in worked example, practice, or application')
    }
    if (!Array.isArray(rawRem.changedSurfaceRoles) || rawRem.changedSurfaceRoles.length < 1) {
      throw new LearnInputValidationError('Remediation manifest must identify at least one changed surface role')
    }
    const changedSurfaceRoles = rawRem.changedSurfaceRoles.map((item) => {
      if (typeof item !== 'string' || !seenRoles.has(item as LearnTeachingSurfaceRole)) {
        throw new LearnInputValidationError(`Remediation manifest references absent surface role '${String(item)}'`)
      }
      return item as LearnTeachingSurfaceRole
    })
    if (new Set(changedSurfaceRoles).size !== changedSurfaceRoles.length) {
      throw new LearnInputValidationError('Remediation changedSurfaceRoles must be unique')
    }
    const remediationTeachingRoles: readonly LearnTeachingSurfaceRole[] = [
      'explanation_body',
      'worked_example_body',
      'practice_prompt',
    ]
    if (!changedSurfaceRoles.some(role => remediationTeachingRoles.includes(role))) {
      throw new LearnInputValidationError('Remediation manifest must change at least one teaching surface (explanation_body, worked_example_body, or practice_prompt)')
    }
    if (!Array.isArray(rawRem.changedClaimOrders)) {
      throw new LearnInputValidationError('Remediation changedClaimOrders must be an array')
    }
    const changedClaimOrders = rawRem.changedClaimOrders.map((item, cIdx) => order(item, `Remediation changed claim ${cIdx}`, maxClaimOrder))
    if (new Set(changedClaimOrders).size !== changedClaimOrders.length) {
      throw new LearnInputValidationError('Remediation changedClaimOrders must be unique')
    }
    const changeSummary = string(rawRem.changeSummary, 'Remediation changeSummary', 600)
    remediationManifest = {
      basisAttemptId,
      repairStrategy,
      failedCaseAlias,
      changedSurfaceRoles,
      changedClaimOrders,
      changeSummary,
    }
  }
  else if (candidate.remediationManifest !== null) {
    throw new LearnInputValidationError('Non-remediation session content v2 candidate must have null remediationManifest')
  }

  const expectedManifestDigest = computeSurfaceManifestDigest(surfaces)
  if (candidate.surfaceManifestDigest !== expectedManifestDigest) {
    throw new LearnInputValidationError('Session content v2 surfaceManifestDigest does not match canonical surfaces')
  }

  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion,
    purpose,
    workload,
    primaryObjectiveId,
    retrievalState,
    teachingAvailability,
    assessmentEligibility,
    assessmentRubric,
    surfaces,
    claims,
    remediationManifest,
    surfaceManifestDigest: expectedManifestDigest,
  }
}

export type LearnV2SurfaceCoverageVerdict = {
  surfaceId: string
  role: LearnTeachingSurfaceRole
  canonicalTextDigest: string
  decision: 'pass' | 'reject' | 'unknown'
  tierPolicyCompliant: boolean
  verifierVersion: typeof LEARN_V2_PROSE_COVERAGE_VERSION
  confidence: number
  reasonCodes: string[]
}

export type LearnV2PublicationVerificationEnvelope = {
  version: typeof LEARN_V2_PROSE_COVERAGE_VERSION
  verifierModel: string
  verifierResponseId: string
  verifierRequestDigest: string
  verifiedAt: number
  surfaceManifestDigest: string
  entailmentDecisions: Array<LearnV2EntailmentDecision & { excerptDigest: string }>
  surfaceVerdicts: LearnV2SurfaceCoverageVerdict[]
  retrievalTargetVerdict: { decision: 'pass' | 'reject' | 'unknown', targetObjectiveId: string, confidence: number } | null
  remediationChangeVerdict: { decision: 'pass' | 'reject' | 'unknown', basisAttemptId: string, confidence: number } | null
}

export type LearnV2VerificationReceipt = {
  version: typeof LEARN_V2_PROSE_COVERAGE_VERSION
  verifierVersion: typeof LEARN_V2_PROSE_COVERAGE_VERSION
  verifierModel: string
  verifierRequestDigest: string
  verifierResponseId: string
  verifiedAt: number
  entailmentPairCount: number
  surfaceVerdictCount: number
  retrievalTargetVerified: boolean
  remediationChangeVerified: boolean
  receiptDigest: string
}

export function validateLearnV2PublicationVerification(
  input: unknown,
  candidate: LearnV2TeachingCandidateV2,
  context: {
    evidence: ReadonlyMap<string, { sourceExcerptId: string, excerptDigest: string }>
    expectedVerifierRequestDigest: string
    verifierRequestUtf8Bytes: number
  },
): LearnV2VerificationReceipt {
  if (context.verifierRequestUtf8Bytes > LEARN_V2_CONTENT_V2_LIMITS.maxVerifierRequestBytes) {
    throw new LearnInputValidationError(`verification_input_too_large: verifier request exceeds ${LEARN_V2_CONTENT_V2_LIMITS.maxVerifierRequestBytes} UTF-8 bytes`)
  }
  const envelope = object(input, 'Publication verification envelope')
  exact(envelope, [
    'version',
    'verifierModel',
    'verifierResponseId',
    'verifierRequestDigest',
    'verifiedAt',
    'surfaceManifestDigest',
    'entailmentDecisions',
    'surfaceVerdicts',
    'retrievalTargetVerdict',
    'remediationChangeVerdict',
  ], 'Publication verification envelope')

  if (envelope.version !== LEARN_V2_PROSE_COVERAGE_VERSION) {
    throw new LearnInputValidationError('Publication verification envelope has unsupported version')
  }
  const verifierModel = string(envelope.verifierModel, 'Verifier model', 128)
  const verifierResponseId = string(envelope.verifierResponseId, 'Verifier response id', 200)
  const verifierRequestDigest = parseLearnContract(learnDigestSchema, envelope.verifierRequestDigest)
  if (verifierRequestDigest !== context.expectedVerifierRequestDigest) {
    throw new LearnInputValidationError('Publication verification verifierRequestDigest does not match frozen request digest')
  }
  const verifiedAt = parseLearnContract(learnTimestampSchema, envelope.verifiedAt)
  if (envelope.surfaceManifestDigest !== candidate.surfaceManifestDigest) {
    throw new LearnInputValidationError('Publication verification surfaceManifestDigest does not match candidate manifest')
  }

  // 1. Validate exact 1-to-1 T0 entailment pairs
  if (!Array.isArray(envelope.entailmentDecisions)) {
    throw new LearnInputValidationError('entailment_verification_failed: entailmentDecisions must be an array')
  }
  const expectedPairs = new Map<string, { sourceExcerptId: string, excerptDigest: string }>()
  for (const claim of candidate.claims) {
    if (claim.provenanceTier !== 'T0_accepted_evidence') continue
    for (const sourceSnapshotId of claim.supportSourceSnapshotIds) {
      const ev = context.evidence.get(sourceSnapshotId)
      if (!ev) {
        throw new LearnInputValidationError('entailment_verification_failed: evidence excerpt is unavailable for T0 support')
      }
      expectedPairs.set(`${claim.order}\u0000${sourceSnapshotId}`, ev)
    }
  }
  if (envelope.entailmentDecisions.length !== expectedPairs.size) {
    throw new LearnInputValidationError('entailment_verification_failed: entailment decisions cardinality mismatch')
  }
  const seenPairs = new Set<string>()
  for (let i = 0; i < envelope.entailmentDecisions.length; i++) {
    const decision = object(envelope.entailmentDecisions[i], `Entailment decision ${i}`)
    exact(decision, [
      'claimOrder',
      'sourceSnapshotId',
      'sourceExcerptId',
      'excerptDigest',
      'decision',
      'verifierVersion',
      'confidence',
    ], `Entailment decision ${i}`)
    const claimOrder = order(decision.claimOrder, `Entailment decision ${i} claimOrder`, LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSession - 1)
    const sourceSnapshotId = string(decision.sourceSnapshotId, `Entailment decision ${i} sourceSnapshotId`, 200)
    const key = `${claimOrder}\u0000${sourceSnapshotId}`
    const expected = expectedPairs.get(key)
    if (!expected || seenPairs.has(key)) {
      throw new LearnInputValidationError('entailment_verification_failed: unknown or duplicate claim/source pair')
    }
    seenPairs.add(key)
    if (decision.sourceExcerptId !== expected.sourceExcerptId || decision.excerptDigest !== expected.excerptDigest) {
      throw new LearnInputValidationError('entailment_verification_failed: excerpt identity or digest mismatch')
    }
    if (decision.decision !== 'entailed') {
      throw new LearnInputValidationError('entailment_verification_failed: T0 pair is not entailed')
    }
    if (decision.verifierVersion !== LEARN_V2_ENTAILMENT_VERIFIER_VERSION) {
      throw new LearnInputValidationError('entailment_verification_failed: unsupported entailment verifier version')
    }
    if (typeof decision.confidence !== 'number' || !Number.isFinite(decision.confidence) || decision.confidence < LEARN_V2_SESSION_CONTENT_MIN_CONFIDENCE || decision.confidence > 1) {
      throw new LearnInputValidationError('entailment_verification_failed: confidence below publication threshold 0.8')
    }
  }

  // 2. Validate exact 1-to-1 per-surface coverage & tier verdicts
  if (!Array.isArray(envelope.surfaceVerdicts) || envelope.surfaceVerdicts.length !== candidate.surfaces.length) {
    throw new LearnInputValidationError('prose_coverage_failed: surface coverage verdict count mismatch')
  }
  const surfacesById = new Map(candidate.surfaces.map(surface => [surface.surfaceId, surface]))
  const seenSurfaceVerdicts = new Set<string>()
  for (let i = 0; i < envelope.surfaceVerdicts.length; i++) {
    const verdict = object(envelope.surfaceVerdicts[i], `Surface verdict ${i}`)
    exact(verdict, [
      'surfaceId',
      'role',
      'canonicalTextDigest',
      'decision',
      'tierPolicyCompliant',
      'verifierVersion',
      'confidence',
      'reasonCodes',
    ], `Surface verdict ${i}`)
    const surfaceId = string(verdict.surfaceId, `Surface verdict ${i} surfaceId`, 128)
    const surface = surfacesById.get(surfaceId)
    if (!surface || seenSurfaceVerdicts.has(surfaceId)) {
      throw new LearnInputValidationError('prose_coverage_failed: unknown or duplicate surface coverage verdict')
    }
    seenSurfaceVerdicts.add(surfaceId)
    if (verdict.role !== surface.role) {
      throw new LearnInputValidationError('prose_coverage_failed: surface verdict role mismatch')
    }
    if (verdict.canonicalTextDigest !== surface.canonicalTextDigest) {
      throw new LearnInputValidationError('prose_coverage_failed: surface verdict digest mismatch')
    }
    if (verdict.verifierVersion !== LEARN_V2_PROSE_COVERAGE_VERSION) {
      throw new LearnInputValidationError('prose_coverage_failed: unsupported coverage verifier version')
    }
    if (!Array.isArray(verdict.reasonCodes) || verdict.reasonCodes.length > 16 || verdict.reasonCodes.some(code => typeof code !== 'string' || !/^[a-z0-9_:-]{1,64}$/.test(code))) {
      throw new LearnInputValidationError('prose_coverage_failed: invalid surface verdict reasonCodes')
    }
    if (typeof verdict.tierPolicyCompliant !== 'boolean') {
      throw new LearnInputValidationError('tier_policy_failed: tierPolicyCompliant must be boolean')
    }
    if (!verdict.tierPolicyCompliant) {
      throw new LearnInputValidationError(`tier_policy_failed: surface '${surface.role}' failed tier policy compliance`)
    }
    if (verdict.decision === 'unknown') {
      throw new LearnInputValidationError(`prose_coverage_unverified: surface '${surface.role}' coverage verdict is unknown`)
    }
    if (verdict.decision !== 'pass') {
      throw new LearnInputValidationError(`prose_coverage_failed: surface '${surface.role}' coverage verdict rejected`)
    }
    if (typeof verdict.confidence !== 'number' || !Number.isFinite(verdict.confidence) || verdict.confidence < LEARN_V2_CONTENT_V2_LIMITS.minCoverageConfidence || verdict.confidence > 1) {
      throw new LearnInputValidationError(`prose_coverage_failed: surface '${surface.role}' confidence below publication threshold 0.8`)
    }
  }

  // 3. Validate retrieval target verdict when retrieval is selected
  let retrievalTargetVerified = false
  if (candidate.retrievalState.status === 'selected') {
    const rVerdict = object(envelope.retrievalTargetVerdict, 'Retrieval target verdict')
    exact(rVerdict, ['decision', 'targetObjectiveId', 'confidence'], 'Retrieval target verdict')
    if (rVerdict.targetObjectiveId !== candidate.retrievalState.targetObjectiveId) {
      throw new LearnInputValidationError('retrieval_evidence_unavailable: retrieval target verdict objective mismatch')
    }
    if (rVerdict.decision !== 'pass' || typeof rVerdict.confidence !== 'number' || !Number.isFinite(rVerdict.confidence) || rVerdict.confidence < LEARN_V2_CONTENT_V2_LIMITS.minCoverageConfidence || rVerdict.confidence > 1) {
      throw new LearnInputValidationError('retrieval_evidence_unavailable: retrieval target verdict did not pass threshold')
    }
    retrievalTargetVerified = true
  }
  else if (envelope.retrievalTargetVerdict !== null) {
    throw new LearnInputValidationError('Non-retrieval candidate must have null retrievalTargetVerdict')
  }

  // 4. Validate remediation change verdict when purpose === 'remediation'
  let remediationChangeVerified = false
  if (candidate.purpose === 'remediation' && candidate.remediationManifest !== null) {
    const remVerdict = object(envelope.remediationChangeVerdict, 'Remediation change verdict')
    exact(remVerdict, ['decision', 'basisAttemptId', 'confidence'], 'Remediation change verdict')
    if (remVerdict.basisAttemptId !== candidate.remediationManifest.basisAttemptId) {
      throw new LearnInputValidationError('remediation_change_unverified: remediation verdict basisAttemptId mismatch')
    }
    if (remVerdict.decision !== 'pass' || typeof remVerdict.confidence !== 'number' || !Number.isFinite(remVerdict.confidence) || remVerdict.confidence < LEARN_V2_CONTENT_V2_LIMITS.minCoverageConfidence || remVerdict.confidence > 1) {
      throw new LearnInputValidationError('remediation_change_unverified: remediation change verdict did not pass threshold')
    }
    remediationChangeVerified = true
  }
  else if (envelope.remediationChangeVerdict !== null) {
    throw new LearnInputValidationError('Non-remediation candidate must have null remediationChangeVerdict')
  }

  const receiptBody = {
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    verifierModel,
    verifierRequestDigest,
    verifierResponseId,
    verifiedAt,
    entailmentPairCount: expectedPairs.size,
    surfaceVerdictCount: candidate.surfaces.length,
    retrievalTargetVerified,
    remediationChangeVerified,
  }
  return {
    ...receiptBody,
    receiptDigest: sha256LearnDigest({
      ...receiptBody,
      surfaceManifestDigest: candidate.surfaceManifestDigest,
    }),
  }
}
