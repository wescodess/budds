import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import { isLearnV2StructuredAssessmentContract } from '../../shared/learn-v2-blueprint'
import {
  GENERATION_RESPONSE_INSTRUCTIONS,
  LEARN_V2_GENERATION_FRESHNESS_VERSION,
  LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  LEARN_V2_GENERATION_RECONCILIATION_VERSION,
  LEARN_V2_LEARNER_BRIEF_LIMITS,
  LEARN_V2_LEARNER_BRIEF_VERSION,
  buildLearnGenerationPromptEnvelope,
  buildLearnGenerationProviderPayload,
  buildLearnerBrief,
  canonicalLearnBriefModelContextDigest,
  canonicalLearnJson,
  canonicalLearnerBriefDigest,
  computeFrozenGenerationInputDigest,
  computeGenerationCommandIntentDigest,
  deriveOpaqueAssessmentCriterionId,
  evaluateLearnerBriefFreshness,
  selectBriefRetrievalTarget,
  sha256LearnDigest,
  sha256LearnHex,
  type BriefPriorTeachingExposure,
  type BuildLearnerBriefInput,
  type BuildLearnerBriefModelContextInput,
  type BuildLearnerBriefModelContextTargetInput,
  type BuildLearnerBriefResult,
  type LearnGenerationPromptEnvelope,
  type LearnGenerationProviderPayload,
  type LearnLearnerBrief,
  type LearnV2FollowUpReason,
  type LearnV2GenerationFailureReason,
  type LearnV2PreferenceKey,
  type LearnV2TeachingPurpose,
  type SelectBriefRetrievalTargetResult,
} from '../../shared/learn-v2-learner-brief'
import { LearnAccessError } from '../../shared/learn-v2-errors'
import {
  LEARN_EXPLICIT_PACE_VALUES,
  type LearnBriefModelContextReasonCode,
  type LearnExplicitPace,
} from '../../shared/learn-v2-learner-model'
import { ADAPTIVE_MISCONCEPTION_TAGS, ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION } from '../../shared/adaptive-controlled-feedback'
import { LEARN_RICH_CONTENT_VERSION } from '../../shared/learn-rich-content'
import {
  LEARN_V2_MASTERY_THRESHOLD,
} from '../../shared/learn-v2-mastery'
import {
  LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
  LEARN_V2_REMEDIAL_CAUSE_VERSION,
  type MasteryPriorInstructionPin,
  type MasteryRemedialCause,
} from '../../shared/learn-v2-mastery-v2'
import {
  LEARN_V2_PREREQUISITE_LIMITS,
  evaluatePrerequisiteReadiness,
  type LearnPrerequisiteReadinessInput,
  type LearnPrerequisiteReadinessResult,
} from '../../shared/learn-v2-prerequisites'
import {
  LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  deriveObjectiveWorkload,
  type LearnObjectiveWorkloadResult,
  type LearnWorkloadTreatment,
} from '../../shared/learn-v2-scheduling'
import { LEARN_TEACHING_BRIEF_STORAGE_LIMITS } from '../../shared/learn-v2-teaching-storage-manifest'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { getLiveFolder } from './folderAncestry'
import { buildConceptTargetKey } from './learnConceptIdentity'
import { hasLearnV2Access } from './learnV2Access'
import { resolveEffectivePreferencesInTx } from './learnV2LearnerModelPreferences'
import { isAuthorityFenceActive } from './learnV2LearnerModelReplay'
import {
  isPhaseEMasteryLadderReadinessActive,
  isV2ApplicationProof,
  readBoundV2ApplicationProof,
  readPhaseEMasteryLadderAncestorProof,
} from './learnV2ApplicationProof'
import { getScopedMasteryRecord, readScopedMasteryReadinessRecord } from './learnV2MasteryScope'
import {
  legacySourceIds,
  retainedResponsePayload,
  retainedSourceExcerpt,
  sourceBodyAvailable,
} from './learnV2ResponsePrivacy'
import { getLearnSession, patchLearnSession, readLearnSessionFromOriginal } from './learnV2SessionStates'
import { observeLearnTeachingMembership, type LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { getFrozenLearnTeachingEpoch, LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'
import {
  invalidateLearnerBriefDependenciesBatch,
  type LearnerBriefInvalidationTarget,
} from './learnV2LearnerBriefInvalidation'

export {
  invalidateLearnerBriefDependenciesBatch,
  type LearnerBriefInvalidationTarget,
}

type DatabaseCtx = MutationCtx | QueryCtx

export type PhaseDTeachingUnavailable = {
  status: 'unavailable'
  policyVersion: typeof LEARN_V2_LEARNER_BRIEF_VERSION
  reasonCode: 'phase_d_teaching_disabled'
}

// Authoritative default-off gate for Phase D teaching / Learner Brief capabilities.
// Matches D1's master kill-switch: phaseDAdmission gates ALL surfaces, and
// Canvas additionally requires phaseDCanvasAdmission.
export function isPhaseDTeachingEnabled(flow: 'today' | 'canvas' = 'today'): boolean {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return false
  if (LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission !== true) return false
  return flow === 'canvas'
    ? LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission === true
    : true
}

export function isAnyPhaseDTeachingEnabled(): boolean {
  return isPhaseDTeachingEnabled('today') || isPhaseDTeachingEnabled('canvas')
}

const MAX_OBJECTIVE_MAPPINGS_SCAN = 16

/**
 * Module-load-pure gate for Phase E Learner Brief model context (`#474` §6).
 * Guarantees zero extra DB reads/writes while `learnerModel` or `learnerBriefModelContext` is off (`#642`).
 */
export function isLearnerBriefModelContextEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.learnerModel
    && LEARN_PHASE_E_CAPABILITIES.learnerBriefModelContext
}

export function computeLearnerBriefConceptMappingDigest(
  mapping: Pick<Doc<'learnConceptMappings'>, '_id' | 'conceptId' | 'capabilityId' | 'relation' | 'state' | 'mappingRevision' | 'mappingEpoch'>,
): string {
  return sha256LearnDigest({
    mappingId: mapping._id,
    conceptId: mapping.conceptId,
    capabilityId: mapping.capabilityId ?? null,
    relation: mapping.relation,
    state: mapping.state,
    mappingRevision: mapping.mappingRevision,
    mappingEpoch: mapping.mappingEpoch,
  })
}

export type ResolvedBriefModelContext =
  | { readonly active: false }
  | {
    readonly active: true
    readonly included: false
    readonly reasonCode: Exclude<LearnBriefModelContextReasonCode, 'included'>
  }
  | {
    readonly active: true
    readonly included: true
    readonly reasonCode: 'included'
    readonly briefModelContextInput: BuildLearnerBriefModelContextInput
    readonly modelContextExpiryAt?: number
    readonly modelContextPins: NonNullable<Doc<'learnLearnerBriefSnapshots'>['modelContextPins']>
  }

async function verifyOwnerBriefModelContextAdmissionInTx(
  ctx: DatabaseCtx,
  userId: string,
  teachingEpochPin?: LearnTeachingExecutionRef,
): Promise<boolean> {
  if (!isLearnerBriefModelContextEnabled()) return false
  if (LEARN_TEACHING_ADMISSION_CONTROLS.phaseEAdmission !== true) return false
  if (await hasAccountDeletionTombstone(ctx, userId)) return false
  if (!(await hasLearnV2Access(ctx, userId))) return false

  const owner = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!owner) return false

  const observed = observeLearnTeachingMembership(owner.learnTeachingMembership)
  if (observed.kind !== 'valid' || observed.membership.arm !== 'treatment') return false

  const approvedEpoch = getFrozenLearnTeachingEpoch(
    observed.membership.ref.epochId,
    observed.membership.ref.digest,
  )
  if (!approvedEpoch || approvedEpoch.arm !== 'treatment') return false

  const phaseE = approvedEpoch.phaseEPolicies
  if (
    !phaseE
    || phaseE.learnerModel !== LEARN_V2_LEARNER_MODEL_VERSION
    || phaseE.knowledgeEstimate !== LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION
    || phaseE.supportEstimate !== LEARN_V2_SUPPORT_ESTIMATE_VERSION
    || phaseE.explicitPreferences !== LEARN_V2_EXPLICIT_PREFERENCES_VERSION
    || phaseE.learnerBriefModelContext !== LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION
  ) {
    return false
  }

  if (
    teachingEpochPin !== undefined
    && (teachingEpochPin.epochId !== approvedEpoch.epochId || teachingEpochPin.digest !== approvedEpoch.digest)
  ) {
    return false
  }

  return true
}

type TargetModelContextResolution =
  | {
    readonly ok: true
    readonly targetInput: BuildLearnerBriefModelContextTargetInput
    readonly targetPin: NonNullable<Doc<'learnLearnerBriefSnapshots'>['modelContextPins']>['targetPins'][number]
    readonly nextAgeTransitionAtUtcMs?: number
  }
  | {
    readonly ok: false
    readonly reasonCode: Exclude<LearnBriefModelContextReasonCode, 'included'>
  }

async function resolveTargetModelContextInTx(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    role: 'primary' | 'retrieval'
    objectiveId: Id<'learnObjectives'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    state: Doc<'learnLearnerModelState'> | null
    asOfUtcMs: number
  },
): Promise<TargetModelContextResolution> {
  const mappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_objectiveId', q => q.eq('userId', userId).eq('objectiveId', args.objectiveId))
    .take(MAX_OBJECTIVE_MAPPINGS_SCAN + 1)
  if (mappings.length > MAX_OBJECTIVE_MAPPINGS_SCAN) {
    return { ok: false, reasonCode: 'ambiguous_mapping' }
  }

  const scopedMappings = mappings.filter(
    mapping => mapping.blueprintRevisionId === undefined || mapping.blueprintRevisionId === args.blueprintRevisionId,
  )
  if (scopedMappings.some(mapping => mapping.state === 'disputed')) {
    return { ok: false, reasonCode: 'dispute_open' }
  }

  const approvedExact = scopedMappings.filter(
    mapping => mapping.state === 'approved' && mapping.relation === 'exact' && mapping.capabilityId !== undefined,
  )
  if (approvedExact.length > 1) {
    return { ok: false, reasonCode: 'ambiguous_mapping' }
  }
  if (approvedExact.length === 0) {
    return { ok: false, reasonCode: 'unmapped_target' }
  }

  const mapping = approvedExact[0]!
  const capabilityId = mapping.capabilityId!
  const [concept, capability] = await Promise.all([
    ctx.db.get(mapping.conceptId),
    ctx.db.get(capabilityId),
  ])
  if (
    !concept
    || concept.userId !== userId
    || concept.status !== 'active'
    || !capability
    || capability.userId !== userId
    || capability.conceptId !== concept._id
  ) {
    return { ok: false, reasonCode: 'projection_unavailable' }
  }

  const targetKey = buildConceptTargetKey(mapping.conceptId, capabilityId)
  const projection = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', targetKey))
    .first()
  if (!projection) {
    return { ok: false, reasonCode: 'projection_unavailable' }
  }
  if (projection.openDisputeCount > 0) {
    return { ok: false, reasonCode: 'dispute_open' }
  }
  if (projection.stale) {
    return { ok: false, reasonCode: 'projection_stale' }
  }
  if (args.state) {
    if (
      projection.appliedInvalidationEpoch < args.state.invalidationEpoch
      || projection.appliedUseEpoch !== args.state.useEpoch
      || projection.appliedKnowledgeResetEpoch !== args.state.knowledgeResetEpoch
      || projection.appliedSupportResetEpoch !== args.state.supportResetEpoch
    ) {
      return { ok: false, reasonCode: 'projection_stale' }
    }
  }
  if (projection.nextAgeTransitionAtUtcMs !== undefined && projection.nextAgeTransitionAtUtcMs <= args.asOfUtcMs) {
    return { ok: false, reasonCode: 'projection_stale' }
  }
  if (projection.knowledgeUncertainty === 'unavailable') {
    return {
      ok: false,
      reasonCode: projection.knowledgeReasonCode === 'open_dispute' ? 'dispute_open' : 'projection_unavailable',
    }
  }

  return {
    ok: true,
    targetInput: {
      targetRole: args.role,
      objectiveId: String(args.objectiveId),
      conceptId: String(mapping.conceptId),
      capabilityId: String(capabilityId),
      availability: projection.knowledgeUncertainty,
      ...(projection.knowledgeUncertainty === 'ready' && projection.knowledgeDirection !== 'none'
        ? { direction: projection.knowledgeDirection }
        : {}),
      supportAvailability: projection.supportAvailability,
      supportReasonCodes: projection.supportActionableReasonCodes,
      recurringMisconceptionTags: projection.supportRecurringMisconceptionTags,
    },
    targetPin: {
      role: args.role,
      objectiveId: args.objectiveId,
      conceptId: mapping.conceptId,
      capabilityId,
      mappingId: mapping._id,
      mappingRevision: mapping.mappingRevision,
      mappingEpoch: mapping.mappingEpoch,
      projectionId: projection._id,
      inputRevision: projection.inputRevision,
      inputDigest: projection.inputDigest,
    },
    ...(projection.nextAgeTransitionAtUtcMs !== undefined
      ? { nextAgeTransitionAtUtcMs: projection.nextAgeTransitionAtUtcMs }
      : {}),
  }
}

/**
 * Resolves the optional Phase E Learner Brief model context (`learn-v2.learner-brief-model-context.v1`)
 * for the ALREADY-selected primary and optional retrieval targets.
 * Guarantees zero DB reads when `learnerBriefModelContext` is off (`#642`), and falls back
 * cleanly to Phase D Brief without Model advice + typed reason code whenever paused, fenced,
 * disputed, ambiguous, stale, or unmapped.
 */
export async function resolveBriefModelContextForOwnerInTx(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    primaryObjectiveId: Id<'learnObjectives'>
    retrievalObjectiveId?: Id<'learnObjectives'>
    originatingThreadId?: Id<'learningThreads'>
    asOfUtcMs: number
    teachingEpochPin?: LearnTeachingExecutionRef
  },
): Promise<ResolvedBriefModelContext> {
  if (!isLearnerBriefModelContextEnabled()) {
    return { active: false }
  }
  if (!(await verifyOwnerBriefModelContextAdmissionInTx(ctx, userId, args.teachingEpochPin))) {
    return { active: false }
  }

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (state && !state.enabled) {
    return { active: true, included: false, reasonCode: 'model_disabled' }
  }
  if (state && isAuthorityFenceActive(state)) {
    return { active: true, included: false, reasonCode: 'projection_stale' }
  }

  const primaryRes = await resolveTargetModelContextInTx(ctx, userId, {
    role: 'primary',
    objectiveId: args.primaryObjectiveId,
    blueprintRevisionId: args.blueprintRevisionId,
    state,
    asOfUtcMs: args.asOfUtcMs,
  })
  if (!primaryRes.ok) {
    return { active: true, included: false, reasonCode: primaryRes.reasonCode }
  }

  const targetInputs: BuildLearnerBriefModelContextTargetInput[] = [primaryRes.targetInput]
  const targetPins: NonNullable<Doc<'learnLearnerBriefSnapshots'>['modelContextPins']>['targetPins'] = [primaryRes.targetPin]
  let modelContextExpiryAt: number | undefined = primaryRes.nextAgeTransitionAtUtcMs

  if (args.retrievalObjectiveId !== undefined && args.retrievalObjectiveId !== args.primaryObjectiveId) {
    const retrievalRes = await resolveTargetModelContextInTx(ctx, userId, {
      role: 'retrieval',
      objectiveId: args.retrievalObjectiveId,
      blueprintRevisionId: args.blueprintRevisionId,
      state,
      asOfUtcMs: args.asOfUtcMs,
    })
    if (!retrievalRes.ok) {
      if (retrievalRes.reasonCode !== 'unmapped_target') {
        return { active: true, included: false, reasonCode: retrievalRes.reasonCode }
      }
    }
    else {
      targetInputs.push(retrievalRes.targetInput)
      targetPins.push(retrievalRes.targetPin)
      if (
        retrievalRes.nextAgeTransitionAtUtcMs !== undefined
        && (modelContextExpiryAt === undefined || retrievalRes.nextAgeTransitionAtUtcMs < modelContextExpiryAt)
      ) {
        modelContextExpiryAt = retrievalRes.nextAgeTransitionAtUtcMs
      }
    }
  }

  // Resolve explicit owner preferences with active Void/thread overrides via E10 resolver.
  const effectivePrefs = await resolveEffectivePreferencesInTx(ctx, userId, {
    learningVoidId: args.learningVoidId,
    ...(args.originatingThreadId ? { threadId: args.originatingThreadId } : {}),
  })

  const modelPreferences: {
    representation?: string
    practiceStyle?: string
    pace?: LearnExplicitPace
    exampleInterests?: readonly string[]
  } = {}
  const ownerPreferencePins: NonNullable<Doc<'learnLearnerBriefSnapshots'>['modelContextPins']>['ownerPreferencePins'] = []
  let preferenceRevisionsDigest = sha256LearnDigest({
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    entries: [],
  })

  if (effectivePrefs.status === 'ok') {
    preferenceRevisionsDigest = effectivePrefs.preferenceRevisionsDigest
    for (const entry of effectivePrefs.entries) {
      if (entry.source === 'disabled_by_thread' || entry.source === 'none') {
        continue
      }
      if (entry.source === 'thread_override') {
        if (entry.key === 'representation' && entry.threadValue) {
          modelPreferences.representation = entry.threadValue
        }
        else if (entry.key === 'practice_style' && entry.threadValue) {
          modelPreferences.practiceStyle = entry.threadValue
        }
        else if (
          entry.key === 'pace'
          && entry.threadValue
          && (LEARN_EXPLICIT_PACE_VALUES as readonly string[]).includes(entry.threadValue)
        ) {
          modelPreferences.pace = entry.threadValue as LearnExplicitPace
        }
        continue
      }
      if (entry.source === 'owner_profile') {
        if (entry.key === 'representation' && entry.cataloguePreferenceId) {
          modelPreferences.representation = entry.cataloguePreferenceId
        }
        else if (entry.key === 'practice_style' && entry.cataloguePreferenceId) {
          modelPreferences.practiceStyle = entry.cataloguePreferenceId
        }
        else if (entry.key === 'pace' && entry.paceValue) {
          modelPreferences.pace = entry.paceValue
        }
        else if (entry.key === 'example_interests' && entry.exampleInterests && entry.exampleInterests.length > 0) {
          modelPreferences.exampleInterests = [...entry.exampleInterests]
        }
        if (entry.ownerPreferenceId) {
          const prefRow = await ctx.db.get(entry.ownerPreferenceId)
          if (prefRow && prefRow.userId === userId && prefRow.state === 'active') {
            ownerPreferencePins.push({
              preferenceId: prefRow._id,
              key: prefRow.key,
              revision: prefRow.revision,
              valueDigest: prefRow.valueDigest,
            })
          }
        }
      }
    }
  }

  return {
    active: true,
    included: true,
    reasonCode: 'included',
    briefModelContextInput: {
      targets: targetInputs,
      preferences: modelPreferences,
    },
    ...(modelContextExpiryAt !== undefined ? { modelContextExpiryAt } : {}),
    modelContextPins: {
      useEpoch: state?.useEpoch ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 0,
      knowledgeResetEpoch: state?.knowledgeResetEpoch ?? 0,
      supportResetEpoch: state?.supportResetEpoch ?? 0,
      preferenceRevisionsDigest,
      targetPins,
      ownerPreferencePins,
    },
  }
}

export function resolvePhaseDTeachingGate(flow: 'today' | 'canvas' = 'today'):
  | { status: 'enabled' }
  | PhaseDTeachingUnavailable {
  if (isPhaseDTeachingEnabled(flow)) return { status: 'enabled' }
  return {
    status: 'unavailable',
    policyVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
    reasonCode: 'phase_d_teaching_disabled',
  }
}

export function assertTeachingBriefEpochPinMatchesParent(
  pin: LearnTeachingExecutionRef | undefined,
  parentRef: LearnTeachingExecutionRef | undefined,
  label: string,
) {
  if (!pin && !parentRef) return
  if (!pin || !parentRef) {
    throw new Error(`${label} requires symmetric teachingEpochPin and parent teachingExecutionRef`)
  }
  if (
    pin.version !== parentRef.version
    || pin.kind !== parentRef.kind
    || pin.epochId !== parentRef.epochId
    || pin.digest !== parentRef.digest
  ) {
    throw new Error(`${label} teachingEpochPin does not match parent teachingExecutionRef`)
  }
}

async function markOwnerHasTeachingBriefRecords(ctx: MutationCtx, userId: string) {
  const user = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (user && !user.hasTeachingBriefRecords) {
    await ctx.db.patch(user._id, { hasTeachingBriefRecords: true })
  }
}

async function requireOwnedVoid(ctx: DatabaseCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) {
    throw new Error('Learning Void is not owned by the authenticated user')
  }
  return learningVoid
}

export function computeLearnerBriefExcerptDigest(
  excerpt: Pick<Doc<'learnSourceExcerpts'>, '_id' | 'locator' | 'excerpt'>,
): string {
  return sha256LearnDigest({
    excerptId: excerpt._id,
    locator: excerpt.locator,
    excerpt: excerpt.excerpt ?? null,
  })
}

export function computeLearnerBriefContentDigest(
  content: Pick<Doc<'sessionContent'>, '_id' | 'revision' | 'candidateDigest'>,
): string {
  return content.candidateDigest ?? sha256LearnDigest({
    sessionContentId: content._id,
    revision: content.revision,
  })
}

export function computeLearnerBriefPreferenceDigest(
  pref: Pick<Doc<'learningThreadPreferences'>, '_id' | 'key' | 'value'>,
): string {
  return sha256LearnDigest({
    preferenceId: pref._id,
    key: pref.key,
    value: pref.value,
  })
}

async function requireScopedMasteryAttempt(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  attemptId: Id<'masteryAttempts'>,
  label: string,
) {
  const attempt = await ctx.db.get(attemptId)
  if (!attempt || attempt.userId !== userId) {
    throw new Error(`${label} mastery attempt is not owned by the authenticated user`)
  }
  if (attempt.blueprintRevisionId) {
    const bp = await ctx.db.get(attempt.blueprintRevisionId)
    if (!bp || bp.userId !== userId || bp.learningVoidId !== learningVoidId) {
      throw new Error(`${label} mastery attempt does not belong to the scoped Learning Void`)
    }
    return attempt
  }
  const objective = await ctx.db.get(attempt.objectiveId)
  if (!objective || objective.userId !== userId) {
    throw new Error(`${label} mastery attempt objective is not owned by the authenticated user`)
  }
  const bp = await ctx.db.get(objective.blueprintRevisionId)
  if (!bp || bp.userId !== userId || bp.learningVoidId !== learningVoidId) {
    throw new Error(`${label} mastery attempt does not belong to the scoped Learning Void`)
  }
  return attempt
}

async function requireScopedResponse(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  originatingThread: Doc<'learningThreads'> | null,
  submissionId: Id<'learnResponses'>,
  label: string,
) {
  const response = await ctx.db.get(submissionId)
  if (!response || response.userId !== userId) {
    throw new Error(`${label} response dependency is not owned by the authenticated user`)
  }
  if (response.scopeKind === 'v2') {
    if (response.learningVoidId !== learningVoidId) {
      throw new Error(`${label} response dependency does not belong to the scoped Learning Void`)
    }
  }
  else {
    if (!originatingThread || response.threadId !== originatingThread._id) {
      throw new Error(`${label} standalone response dependency does not belong to the scoped originating thread`)
    }
  }
  return response
}

async function requireScopedBlueprintRevision(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  label: string,
) {
  const revision = await ctx.db.get(blueprintRevisionId)
  if (!revision || revision.userId !== userId || revision.learningVoidId !== learningVoidId) {
    throw new Error(`${label} blueprint revision does not belong to the owned Learning Void`)
  }
  return revision
}

async function requireScopedStudyPlanRevision(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studyPlanRevisionId: Id<'studyPlanRevisions'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  label: string,
) {
  const planRevision = await ctx.db.get(studyPlanRevisionId)
  if (!planRevision || planRevision.userId !== userId || planRevision.learningVoidId !== learningVoidId) {
    throw new Error(`${label} study plan revision does not belong to the owned Learning Void`)
  }
  if (planRevision.blueprintRevisionId !== undefined && planRevision.blueprintRevisionId !== blueprintRevisionId) {
    throw new Error(`${label} study plan revision does not belong to the scoped blueprint revision`)
  }
  return planRevision
}

export type LearnerBriefOwnerReadArgs = {
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  originatingThreadId?: Id<'learningThreads'>
  originatingActivityId?: Id<'learningThreadActivities'>
}

export type LearnerBriefOwnerInputs = {
  learningVoid: Doc<'learningVoids'>
  blueprintRevision: Doc<'learnBlueprintRevisions'>
  studyPlanRevision: Doc<'studyPlanRevisions'>
  studySession: Doc<'studySessions'>
  primaryObjective: Doc<'learnObjectives'>
  retrievalLinks: Doc<'studySessionRetrievalObjectives'>[]
  retrievalLinksOverflow: boolean
  acceptedSources: Array<{
    snapshot: Doc<'learnSourceSnapshots'>
    excerpt: Doc<'learnSourceExcerpts'>
    excerptDigest: string
  }>
  sourcesOverflow: boolean
  originatingThread: Doc<'learningThreads'> | null
  originatingActivity: Doc<'learningThreadActivities'> | null
  activePreferences: Doc<'learningThreadPreferences'>[]
  priorContents: Array<{
    content: Doc<'sessionContent'>
    contentDigest: string
  }>
}

/**
 * Bounded indexed owner-scoped read of all inputs needed to assemble a Learner Brief.
 * Zero `.collect()` calls; every read uses an explicit index + overflow sentinel.
 */
export async function readLearnerBriefInputsForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: LearnerBriefOwnerReadArgs,
): Promise<LearnerBriefOwnerInputs> {
  const learningVoid = await requireOwnedVoid(ctx, userId, args.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    userId,
    learningVoid._id,
    args.blueprintRevisionId,
    'Learner Brief',
  )
  const studyPlanRevision = await requireScopedStudyPlanRevision(
    ctx,
    userId,
    learningVoid._id,
    args.studyPlanRevisionId,
    blueprintRevision._id,
    'Learner Brief',
  )
  const studySession = await getLearnSession(ctx, args.studySessionId)
  if (!studySession || studySession.userId !== userId || studySession.studyPlanRevisionId !== studyPlanRevision._id) {
    throw new Error('Learner Brief study session does not belong to the scoped study plan revision')
  }
  const primaryObjective = await ctx.db.get(studySession.primaryObjectiveId)
  if (
    !primaryObjective
    || primaryObjective.userId !== userId
    || primaryObjective.blueprintRevisionId !== blueprintRevision._id
  ) {
    throw new Error('Learner Brief primary objective does not belong to the scoped blueprint revision')
  }

  // Bounded retrieval links with overflow sentinel (limit 15 + 1 = 16)
  const maxRetrievalLinks = LEARN_V2_LEARNER_BRIEF_LIMITS.maxAncestors + 1
  const rawRetrievalLinks = await ctx.db.query('studySessionRetrievalObjectives')
    .withIndex('by_userId_and_studySessionId_and_order', q => q
      .eq('userId', userId)
      .eq('studySessionId', studySession._id))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxRetrievalLinksRead)
  const retrievalLinksOverflow = rawRetrievalLinks.length > maxRetrievalLinks
  const retrievalLinks = retrievalLinksOverflow
    ? rawRetrievalLinks.slice(0, maxRetrievalLinks)
    : rawRetrievalLinks

  // Bounded accepted source snapshots for the blueprint revision (64 + 1 overflow sentinel)
  const rawSnapshots = await ctx.db.query('learnSourceSnapshots')
    .withIndex('by_userId_and_blueprintRevisionId_and_effectiveStatus', q => q
      .eq('userId', userId)
      .eq('blueprintRevisionId', blueprintRevision._id)
      .eq('effectiveStatus', 'user_accepted'))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources + 1)
  const sourcesOverflow = rawSnapshots.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources
  const snapshots = sourcesOverflow ? rawSnapshots.slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources) : rawSnapshots

  const acceptedSources: LearnerBriefOwnerInputs['acceptedSources'] = []
  for (const snapshot of snapshots) {
    const excerpt = await retainedSourceExcerpt(ctx, userId, snapshot._id)
    if (!excerpt) continue
    const excerptDigest = computeLearnerBriefExcerptDigest(excerpt)
    acceptedSources.push({ snapshot, excerpt, excerptDigest })
  }

  // Single pinned originating Canvas thread & at most 3 preferences
  let originatingThread: Doc<'learningThreads'> | null = null
  let originatingActivity: Doc<'learningThreadActivities'> | null = null
  let activePreferences: Doc<'learningThreadPreferences'>[] = []
  if (args.originatingThreadId) {
    const thread = await ctx.db.get(args.originatingThreadId)
    if (!thread || thread.userId !== userId) {
      throw new Error('Learner Brief originating thread is not owned by the authenticated user')
    }
    if (thread.learningVoidId && thread.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief originating thread does not belong to the scoped Learning Void')
    }
    originatingThread = thread
    const prefs = await ctx.db.query('learningThreadPreferences')
      .withIndex('by_userId_and_threadId_and_key', q => q.eq('userId', userId).eq('threadId', thread._id))
      .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences + 1)
    activePreferences = prefs
      .filter(pref => pref.state === 'active' && pref.value !== null)
      .slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences)
  }
  if (args.originatingActivityId) {
    if (!originatingThread) {
      throw new Error('Learner Brief originatingActivityId requires a pinned originatingThreadId')
    }
    const activity = await ctx.db.get(args.originatingActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== originatingThread._id) {
      throw new Error('Learner Brief originating activity does not belong to the scoped originating thread')
    }
    originatingActivity = activity
  }

  // Bounded prior published session contents on the same session (up to 4)
  const priorContentRows = await ctx.db.query('sessionContent')
    .withIndex('by_userId_and_studySessionId_and_revision', q => q
      .eq('userId', userId)
      .eq('studySessionId', studySession._id))
    .order('desc')
    .take(4)
  const priorContents = priorContentRows
    .filter(row => row.status === 'published' || row.status === 'superseded')
    .map(content => ({
      content,
      contentDigest: computeLearnerBriefContentDigest(content),
    }))

  return {
    learningVoid,
    blueprintRevision,
    studyPlanRevision,
    studySession,
    primaryObjective,
    retrievalLinks,
    retrievalLinksOverflow,
    acceptedSources,
    sourcesOverflow,
    originatingThread,
    originatingActivity,
    activePreferences,
    priorContents,
  }
}

export type RecordLearnerBriefSnapshotInput = {
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  primaryObjectiveId: Id<'learnObjectives'>
  generationJobId?: Id<'learnJobs'>
  sessionContentId?: Id<'sessionContent'>
  asOfUtcMs: number
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  workload: LearnWorkloadTreatment
  effectiveScheduledMinutes: number
  calibrationProofAttemptId?: Id<'masteryAttempts'>
  calibrationPolicyVersion?: string
  retrievalStatus: 'selected' | 'not_applicable_no_prior_teaching' | 'retrieval_target_unknown' | 'retrieval_evidence_unavailable'
  retrievalObjectiveId?: Id<'learnObjectives'>
  retrievalPriorExposureId?: Id<'learnAssessmentExposures'>
  retrievalMarker?: 'no_prior_target' | 'entry_recall'
  basisAttemptId?: Id<'masteryAttempts'>
  basisSubmissionId?: Id<'learnResponses'>
  remediationRepairStrategy?: 'trace_steps' | 'contrast_cases' | 'link_evidence' | 'worked_transfer' | 'reteach_failed_criterion'
  staleContext: boolean
  measurementContextWithheld: boolean
  originatingThreadId?: Id<'learningThreads'>
  originatingThreadRevision?: number
  originatingActivityId?: Id<'learningThreadActivities'>
  catalogRevision: number
  historyCoverageWatermark: string
  selectedPins: Doc<'learnLearnerBriefSnapshots'>['selectedPins']
  commandIntentDigest: string
  briefDigest: string
  executionInputDigest: string
  providerRequestDigest?: string
  teachingEpochPin?: LearnTeachingExecutionRef
  modelContextVersion?: typeof LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION
  modelContextDigest?: string
  modelContextExpiryAt?: number
  modelContextReasonCode?: LearnBriefModelContextReasonCode
  modelContextPins?: Doc<'learnLearnerBriefSnapshots'>['modelContextPins']
  now: number
}

/**
 * Persist a non-prose Learner Brief snapshot and its normalized reverse-invalidation
 * dependencies, enforcing ownership, cross-entity scope, dependency ceiling,
 * symmetric treatment-epoch pins, and presence-flag updates.
 */
export async function recordLearnerBriefSnapshot(
  ctx: MutationCtx,
  input: RecordLearnerBriefSnapshotInput,
): Promise<{ briefSnapshotId: Id<'learnLearnerBriefSnapshots'>, dependencyCount: number }> {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    input.userId,
    learningVoid._id,
    input.blueprintRevisionId,
    'Learner Brief snapshot',
  )
  const studyPlanRevision = await requireScopedStudyPlanRevision(
    ctx,
    input.userId,
    learningVoid._id,
    input.studyPlanRevisionId,
    blueprintRevision._id,
    'Learner Brief snapshot',
  )
  const studySession = await getLearnSession(ctx, input.studySessionId)
  if (
    !studySession
    || studySession.userId !== input.userId
    || studySession.studyPlanRevisionId !== studyPlanRevision._id
    || studySession.primaryObjectiveId !== input.primaryObjectiveId
  ) {
    throw new Error('Learner Brief snapshot study session does not match scoped plan revision or primary objective')
  }

  // Enforce symmetric teachingEpochPin across all parent authorities
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, learningVoid.teachingExecutionRef, 'Learner Brief void')
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, blueprintRevision.teachingExecutionRef, 'Learner Brief blueprintRevision')
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, studyPlanRevision.teachingExecutionRef, 'Learner Brief studyPlanRevision')
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, studySession.teachingExecutionRef, 'Learner Brief studySession')

  let generationJob: Doc<'learnJobs'> | null = null
  if (input.generationJobId) {
    generationJob = await ctx.db.get(input.generationJobId)
    if (
      !generationJob
      || generationJob.userId !== input.userId
      || generationJob.learningVoidId !== learningVoid._id
      || generationJob.studySessionId !== studySession._id
      || (generationJob.blueprintRevisionId !== undefined && generationJob.blueprintRevisionId !== blueprintRevision._id)
    ) {
      throw new Error('Learner Brief generation job does not belong to the scoped study session and blueprint revision')
    }
    assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, generationJob.teachingExecutionRef, 'Learner Brief generationJob')
  }

  let originatingThread: Doc<'learningThreads'> | null = null
  if (input.originatingThreadId) {
    originatingThread = await ctx.db.get(input.originatingThreadId)
    if (!originatingThread || originatingThread.userId !== input.userId) {
      throw new Error('Learner Brief originating thread is not owned by the authenticated user')
    }
    if (originatingThread.learningVoidId && originatingThread.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief originating thread does not belong to the scoped Learning Void')
    }
    assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, originatingThread.teachingExecutionRef, 'Learner Brief originatingThread')
  }

  if (!originatingThread && input.selectedPins.preferencePins.length > 0) {
    throw new Error('Learner Brief preference pins require a pinned originatingThreadId')
  }
  if (input.originatingActivityId) {
    if (!originatingThread) {
      throw new Error('Learner Brief originatingActivityId requires a pinned originatingThreadId')
    }
    const activity = await ctx.db.get(input.originatingActivityId)
    if (!activity || activity.userId !== input.userId || activity.threadId !== originatingThread._id) {
      throw new Error('Learner Brief originating activity does not belong to the scoped originating thread')
    }
  }
  if (input.sessionContentId) {
    const content = await ctx.db.get(input.sessionContentId)
    if (!content || content.userId !== input.userId || content.studySessionId !== studySession._id || content.blueprintRevisionId !== blueprintRevision._id) {
      throw new Error('Learner Brief sessionContentId does not belong to the scoped study session')
    }
  }
  if (input.retrievalStatus === 'selected') {
    if (!input.retrievalObjectiveId || !input.retrievalPriorExposureId) {
      throw new Error('Learner Brief with selected retrievalStatus requires both retrievalObjectiveId and retrievalPriorExposureId')
    }
  }
  else {
    if (input.retrievalPriorExposureId !== undefined) {
      throw new Error('Learner Brief with non-selected retrievalStatus cannot pin retrievalPriorExposureId')
    }
    if (
      (input.retrievalStatus === 'not_applicable_no_prior_teaching' || input.retrievalStatus === 'retrieval_target_unknown')
      && input.retrievalObjectiveId !== undefined
    ) {
      throw new Error(`Learner Brief with retrievalStatus ${input.retrievalStatus} cannot pin retrievalObjectiveId`)
    }
  }
  if (input.retrievalObjectiveId) {
    const retrievalObjective = await ctx.db.get(input.retrievalObjectiveId)
    if (!retrievalObjective || retrievalObjective.userId !== input.userId || retrievalObjective.blueprintRevisionId !== blueprintRevision._id) {
      throw new Error('Learner Brief retrievalObjectiveId does not belong to the scoped blueprint revision')
    }
  }
  if (input.retrievalPriorExposureId) {
    const exposure = await ctx.db.get(input.retrievalPriorExposureId)
    if (!exposure || exposure.userId !== input.userId) {
      throw new Error('Learner Brief retrievalPriorExposureId is not owned by the authenticated user')
    }
    if (exposure.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief retrievalPriorExposureId does not belong to the scoped Learning Void')
    }
    if (input.retrievalObjectiveId === undefined || exposure.objectiveId !== input.retrievalObjectiveId) {
      throw new Error('Learner Brief retrievalPriorExposureId does not match retrievalObjectiveId')
    }
    if (exposure.policyVersion === 'learn-v2.personal-export.v1') {
      throw new Error('Learner Brief retrievalPriorExposureId cannot reference a personal export exposure record')
    }
    if (exposure.purpose !== 'teaching' && exposure.purpose !== 'practice') {
      throw new Error('Learner Brief retrievalPriorExposureId must reference a teaching or practice prior exposure')
    }
    if (exposure.status !== 'granted' && exposure.status !== 'acknowledged' && exposure.status !== 'known') {
      throw new Error('Learner Brief retrievalPriorExposureId must reference an admitted prior exposure')
    }
  }
  if (input.basisAttemptId) {
    await requireScopedMasteryAttempt(ctx, input.userId, learningVoid._id, input.basisAttemptId, 'Learner Brief basisAttemptId')
  }
  if (input.calibrationProofAttemptId) {
    await requireScopedMasteryAttempt(ctx, input.userId, learningVoid._id, input.calibrationProofAttemptId, 'Learner Brief calibrationProofAttemptId')
  }

  // Deduplicate dependencies before cardinality check and writes.
  const uniqueSourceSnapshots = new Map<Id<'learnSourceSnapshots'>, { pin: typeof input.selectedPins.sourceSnapshotPins[number], snapshot: Doc<'learnSourceSnapshots'> }>()
  const uniqueSourceExcerpts = new Map<Id<'learnSourceExcerpts'>, { pin: typeof input.selectedPins.sourceSnapshotPins[number], snapshot: Doc<'learnSourceSnapshots'>, excerpt: Doc<'learnSourceExcerpts'> }>()
  for (const pin of input.selectedPins.sourceSnapshotPins) {
    const [snapshot, excerpt] = await Promise.all([ctx.db.get(pin.sourceSnapshotId), ctx.db.get(pin.excerptId)])
    if (!snapshot || snapshot.userId !== input.userId || snapshot.learningVoidId !== learningVoid._id || snapshot.blueprintRevisionId !== blueprintRevision._id) {
      throw new Error('Learner Brief source snapshot dependency does not belong to the scoped Learning Void and blueprint revision')
    }
    if (!excerpt || excerpt.userId !== input.userId || excerpt.sourceSnapshotId !== snapshot._id) {
      throw new Error('Learner Brief source excerpt dependency does not match its source snapshot')
    }
    if (!uniqueSourceSnapshots.has(snapshot._id)) {
      uniqueSourceSnapshots.set(snapshot._id, { pin, snapshot })
    }
    if (!uniqueSourceExcerpts.has(excerpt._id)) {
      uniqueSourceExcerpts.set(excerpt._id, { pin, snapshot, excerpt })
    }
  }

  // Always track basisSubmissionId alongside observationSubmissionIds in reverse dependencies.
  const uniqueResponses = new Map<Id<'learnResponses'>, Doc<'learnResponses'>>()
  const allSubmissionIds: Id<'learnResponses'>[] = [
    ...input.selectedPins.observationSubmissionIds,
    ...(input.basisSubmissionId ? [input.basisSubmissionId] : []),
  ]
  for (const submissionId of allSubmissionIds) {
    if (uniqueResponses.has(submissionId)) continue
    const response = await requireScopedResponse(ctx, input.userId, learningVoid._id, originatingThread, submissionId, 'Learner Brief')
    uniqueResponses.set(response._id, response)
  }

  const uniqueContents = new Map<Id<'sessionContent'>, { pin: typeof input.selectedPins.priorContentPins[number], content: Doc<'sessionContent'> }>()
  for (const pin of input.selectedPins.priorContentPins) {
    if (uniqueContents.has(pin.sessionContentId)) continue
    const content = await ctx.db.get(pin.sessionContentId)
    if (!content || content.userId !== input.userId) {
      throw new Error('Learner Brief prior sessionContent dependency is not owned by the authenticated user')
    }
    const contentSession = await ctx.db.get(content.studySessionId)
    const contentPlanRev = contentSession ? await ctx.db.get(contentSession.studyPlanRevisionId) : null
    if (!contentSession || contentSession.userId !== input.userId || !contentPlanRev || contentPlanRev.userId !== input.userId || contentPlanRev.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief prior sessionContent dependency does not belong to the scoped Learning Void')
    }
    if (content.blueprintRevisionId) {
      const contentBlueprint = await ctx.db.get(content.blueprintRevisionId)
      if (!contentBlueprint || contentBlueprint.userId !== input.userId || contentBlueprint.learningVoidId !== learningVoid._id) {
        throw new Error('Learner Brief prior sessionContent dependency blueprint does not belong to the scoped Learning Void')
      }
    }
    uniqueContents.set(content._id, { pin, content })
  }

  const uniquePreferences = new Map<Id<'learningThreadPreferences'>, { pin: typeof input.selectedPins.preferencePins[number], pref: Doc<'learningThreadPreferences'> }>()
  for (const pin of input.selectedPins.preferencePins) {
    if (uniquePreferences.has(pin.preferenceId)) continue
    const pref = await ctx.db.get(pin.preferenceId)
    if (!pref || pref.userId !== input.userId || !originatingThread || pref.threadId !== originatingThread._id) {
      throw new Error('Learner Brief preference dependency does not belong to the scoped originating thread')
    }
    uniquePreferences.set(pref._id, { pin, pref })
  }

  // Optional Phase E Model context reverse dependencies (zero reads/writes when off or omitted).
  const uniqueConceptMappings = new Map<Id<'learnConceptMappings'>, { mapping: Doc<'learnConceptMappings'>, mappingRevision: number }>()
  const uniqueModelProjections = new Map<Id<'learnLearnerModelProjections'>, { projection: Doc<'learnLearnerModelProjections'>, inputRevision: number, inputDigest: string }>()
  const uniqueModelPreferences = new Map<Id<'learnLearnerModelPreferences'>, { pref: Doc<'learnLearnerModelPreferences'>, revision: number, valueDigest: string }>()
  if (input.modelContextPins) {
    for (const targetPin of input.modelContextPins.targetPins) {
      if (!uniqueConceptMappings.has(targetPin.mappingId)) {
        const mapping = await ctx.db.get(targetPin.mappingId)
        if (!mapping || mapping.userId !== input.userId) {
          throw new Error('Learner Brief concept mapping dependency is not owned by the authenticated user')
        }
        uniqueConceptMappings.set(mapping._id, { mapping, mappingRevision: targetPin.mappingRevision })
      }
      if (targetPin.projectionId && !uniqueModelProjections.has(targetPin.projectionId)) {
        const projection = await ctx.db.get(targetPin.projectionId)
        if (!projection || projection.userId !== input.userId) {
          throw new Error('Learner Brief model projection dependency is not owned by the authenticated user')
        }
        uniqueModelProjections.set(projection._id, {
          projection,
          inputRevision: targetPin.inputRevision,
          inputDigest: targetPin.inputDigest,
        })
      }
    }
    for (const prefPin of input.modelContextPins.ownerPreferencePins) {
      if (uniqueModelPreferences.has(prefPin.preferenceId)) continue
      const pref = await ctx.db.get(prefPin.preferenceId)
      if (!pref || pref.userId !== input.userId) {
        throw new Error('Learner Brief owner preference dependency is not owned by the authenticated user')
      }
      uniqueModelPreferences.set(pref._id, {
        pref,
        revision: prefPin.revision,
        valueDigest: prefPin.valueDigest,
      })
    }
  }

  // Verify deduplicated dependency cardinality fits ceiling before any writes.
  const totalDeps = uniqueSourceSnapshots.size
    + uniqueSourceExcerpts.size
    + uniqueResponses.size
    + uniqueContents.size
    + (originatingThread ? 1 : 0)
    + uniquePreferences.size
    + uniqueConceptMappings.size
    + uniqueModelProjections.size
    + uniqueModelPreferences.size
  if (totalDeps > LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief) {
    throw new Error(`Learner Brief exceeds max dependency ceiling of ${LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief}`)
  }

  const briefSnapshotId = await ctx.db.insert('learnLearnerBriefSnapshots', {
    userId: input.userId,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    blueprintRecordRevision: blueprintRevision.recordRevision,
    studyPlanRevisionId: studyPlanRevision._id,
    studySessionId: studySession._id,
    primaryObjectiveId: input.primaryObjectiveId,
    generationJobId: input.generationJobId,
    sessionContentId: input.sessionContentId,
    version: LEARN_V2_LEARNER_BRIEF_VERSION,
    asOfUtcMs: input.asOfUtcMs,
    recentWindowCutoffUtcMs: Math.max(0, input.asOfUtcMs - LEARN_V2_LEARNER_BRIEF_LIMITS.recentWindowMs),
    purpose: input.purpose,
    followUpReason: input.followUpReason,
    workload: input.workload,
    effectiveScheduledMinutes: input.effectiveScheduledMinutes,
    calibrationProofAttemptId: input.calibrationProofAttemptId,
    calibrationPolicyVersion: input.calibrationPolicyVersion,
    retrievalStatus: input.retrievalStatus,
    retrievalObjectiveId: input.retrievalObjectiveId,
    retrievalPriorExposureId: input.retrievalPriorExposureId,
    retrievalMarker: input.retrievalMarker,
    basisAttemptId: input.basisAttemptId,
    basisSubmissionId: input.basisSubmissionId,
    remediationRepairStrategy: input.remediationRepairStrategy,
    staleContext: input.staleContext,
    measurementContextWithheld: input.measurementContextWithheld,
    originatingThreadId: input.originatingThreadId,
    originatingThreadRevision: input.originatingThreadRevision,
    originatingActivityId: input.originatingActivityId,
    catalogRevision: input.catalogRevision,
    historyCoverageWatermark: input.historyCoverageWatermark,
    selectedPins: input.selectedPins,
    policyVersions: {
      briefVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
      generationPayloadVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      freshnessVersion: LEARN_V2_GENERATION_FRESHNESS_VERSION,
      reconciliationVersion: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      misconceptionTaxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
    },
    commandIntentDigest: input.commandIntentDigest,
    briefDigest: input.briefDigest,
    executionInputDigest: input.executionInputDigest,
    providerRequestDigest: input.providerRequestDigest,
    status: 'frozen',
    teachingEpochPin: input.teachingEpochPin,
    ...(input.modelContextVersion !== undefined ? { modelContextVersion: input.modelContextVersion } : {}),
    ...(input.modelContextDigest !== undefined ? { modelContextDigest: input.modelContextDigest } : {}),
    ...(input.modelContextExpiryAt !== undefined ? { modelContextExpiryAt: input.modelContextExpiryAt } : {}),
    ...(input.modelContextReasonCode !== undefined ? { modelContextReasonCode: input.modelContextReasonCode } : {}),
    ...(input.modelContextPins !== undefined ? { modelContextPins: input.modelContextPins } : {}),
    createdAt: input.now,
    updatedAt: input.now,
  })

  let dependencyCount = 0
  // Insert normalized deduplicated reverse dependencies and mark presence flags on parents
  for (const { pin, snapshot } of uniqueSourceSnapshots.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'source_snapshot',
      sourceSnapshotId: snapshot._id,
      pinnedRevision: pin.sourceRecordRevision,
      createdAt: input.now,
    })
    dependencyCount++
    if (!snapshot.hasLearnerBriefDependencies) {
      await ctx.db.patch(snapshot._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { pin, snapshot, excerpt } of uniqueSourceExcerpts.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'source_excerpt',
      sourceSnapshotId: snapshot._id,
      sourceExcerptId: excerpt._id,
      pinnedRevision: pin.sourceSnapshotRevision,
      pinnedDigest: pin.excerptDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!excerpt.hasLearnerBriefDependencies) {
      await ctx.db.patch(excerpt._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const response of uniqueResponses.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'response',
      submissionId: response._id,
      pinnedRevision: 1,
      pinnedDigest: response.payloadDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!response.hasLearnerBriefDependencies) {
      await ctx.db.patch(response._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { pin, content } of uniqueContents.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'session_content',
      sessionContentId: content._id,
      pinnedRevision: pin.contentRevision,
      pinnedDigest: pin.contentDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!content.hasLearnerBriefDependencies) {
      await ctx.db.patch(content._id, { hasLearnerBriefDependencies: true })
    }
  }

  if (originatingThread) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'thread',
      threadId: originatingThread._id,
      pinnedRevision: input.originatingThreadRevision ?? originatingThread.revision,
      createdAt: input.now,
    })
    dependencyCount++
    if (!originatingThread.hasLearnerBriefDependencies) {
      await ctx.db.patch(originatingThread._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { pin, pref } of uniquePreferences.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'preference',
      preferenceId: pref._id,
      pinnedRevision: pin.revision,
      pinnedDigest: pin.valueDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!pref.hasLearnerBriefDependencies) {
      await ctx.db.patch(pref._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { mapping, mappingRevision } of uniqueConceptMappings.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'concept_mapping',
      conceptMappingId: mapping._id,
      pinnedRevision: mappingRevision,
      pinnedDigest: computeLearnerBriefConceptMappingDigest(mapping),
      createdAt: input.now,
    })
    dependencyCount++
  }

  for (const { projection, inputRevision, inputDigest } of uniqueModelProjections.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'model_projection',
      modelProjectionId: projection._id,
      pinnedRevision: inputRevision,
      pinnedDigest: inputDigest,
      createdAt: input.now,
    })
    dependencyCount++
  }

  for (const { pref, revision, valueDigest } of uniqueModelPreferences.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'model_preference',
      modelPreferenceId: pref._id,
      pinnedRevision: revision,
      pinnedDigest: valueDigest,
      createdAt: input.now,
    })
    dependencyCount++
  }

  // Mark owner and Void presence flags for zero-cost baseline parity
  if (!learningVoid.hasTeachingBriefRecords) {
    await ctx.db.patch(learningVoid._id, { hasTeachingBriefRecords: true })
  }
  await markOwnerHasTeachingBriefRecords(ctx, input.userId)

  // Supersede any prior frozen Brief pinned on this session before switching activeBriefSnapshotId
  if (studySession.activeBriefSnapshotId && studySession.activeBriefSnapshotId !== briefSnapshotId) {
    const priorBrief = await ctx.db.get(studySession.activeBriefSnapshotId)
    if (priorBrief && priorBrief.userId === input.userId && priorBrief.status === 'frozen') {
      await ctx.db.patch(priorBrief._id, {
        status: 'superseded',
        updatedAt: input.now,
      })
    }
  }

  // Pin activeBriefSnapshotId on session and generation job
  await patchLearnSession(ctx, studySession._id, { activeBriefSnapshotId: briefSnapshotId })
  if (generationJob) {
    await ctx.db.patch(generationJob._id, {
      briefSnapshotId,
      commandIntentDigest: input.commandIntentDigest,
    })
  }

  return { briefSnapshotId, dependencyCount }
}

export function deriveFrozenBriefSnapshotInput(
  userId: string,
  built: Extract<BuildLearnerBriefResult, { ok: true }>,
  snapshot: Omit<RecordLearnerBriefSnapshotInput, 'userId' | 'briefDigest' | 'commandIntentDigest' | 'executionInputDigest'>,
  executionPins: Omit<Parameters<typeof computeFrozenGenerationInputDigest>[0], 'briefDigest' | 'payloadPolicyVersion'>,
): RecordLearnerBriefSnapshotInput {
  const derivedRetrievalMarker = built.brief.retrievalTarget.status === 'not_applicable_no_prior_teaching'
    ? built.brief.retrievalTarget.marker
    : undefined
  const derivedCalibrationProofAttemptId = built.brief.workload.calibrationProof.status === 'valid_compact'
    ? snapshot.calibrationProofAttemptId
    : undefined

  const commandIntentDigest = computeGenerationCommandIntentDigest({
    studySessionId: snapshot.studySessionId,
    blueprintRevisionId: snapshot.blueprintRevisionId,
    studyPlanRevisionId: snapshot.studyPlanRevisionId,
    primaryObjectiveId: snapshot.primaryObjectiveId,
    purpose: built.brief.purpose,
    followUpReason: built.brief.followUpReason,
    basisAttemptId: snapshot.basisAttemptId ?? null,
    originatingThreadId: snapshot.originatingThreadId ?? null,
  })
  const executionInputDigest = computeFrozenGenerationInputDigest({
    ...executionPins,
    briefDigest: built.digest,
    payloadPolicyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  })

  return {
    ...snapshot,
    userId,
    asOfUtcMs: built.brief.asOfUtcMs,
    purpose: built.brief.purpose,
    followUpReason: built.brief.followUpReason,
    workload: built.brief.workload.treatment,
    effectiveScheduledMinutes: built.brief.workload.effectiveScheduledMinutes,
    calibrationProofAttemptId: derivedCalibrationProofAttemptId,
    retrievalStatus: built.brief.retrievalTarget.status,
    retrievalMarker: derivedRetrievalMarker,
    remediationRepairStrategy: built.brief.remediationDirective?.repairStrategy,
    staleContext: built.brief.remediationDirective?.staleContext ?? false,
    measurementContextWithheld: built.brief.remediationDirective?.measurementContextWithheld ?? false,
    selectedPins: {
      ...snapshot.selectedPins,
      omissions: built.brief.omissions.slice(0, LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxOmissions),
    },
    commandIntentDigest,
    briefDigest: built.digest,
    executionInputDigest,
  }
}

/**
 * Default-off gated entrypoint for freezing a Learner Brief for a generation job.
 */
export async function freezeLearnerBriefForJob(
  ctx: MutationCtx,
  userId: string,
  args: {
    flow: 'today' | 'canvas'
    briefBuildInput: Parameters<typeof buildLearnerBrief>[0]
    snapshot: Omit<RecordLearnerBriefSnapshotInput, 'userId' | 'briefDigest' | 'commandIntentDigest' | 'executionInputDigest'>
    executionPins: Omit<Parameters<typeof computeFrozenGenerationInputDigest>[0], 'briefDigest' | 'payloadPolicyVersion'>
  },
): Promise<
  | PhaseDTeachingUnavailable
  | {
    status: 'failed'
    reasonCode: Extract<BuildLearnerBriefResult, { ok: false }>['errorCode']
    message: string
  }
  | {
    status: 'frozen'
    briefSnapshotId: Id<'learnLearnerBriefSnapshots'>
    dependencyCount: number
    built: Extract<BuildLearnerBriefResult, { ok: true }>
  }
> {
  const gate = resolvePhaseDTeachingGate(args.flow)
  if (gate.status !== 'enabled') return gate

  const built = buildLearnerBrief(args.briefBuildInput)
  if (!built.ok) {
    return {
      status: 'failed',
      reasonCode: built.errorCode,
      message: built.message,
    }
  }

  const recorded = await recordLearnerBriefSnapshot(
    ctx,
    deriveFrozenBriefSnapshotInput(userId, built, args.snapshot, args.executionPins),
  )
  return {
    status: 'frozen',
    briefSnapshotId: recorded.briefSnapshotId,
    dependencyCount: recorded.dependencyCount,
    built,
  }
}

/**
 * Verify that a previously frozen Learner Brief snapshot is still current at dispatch
 * or commit without rebuilding the Brief.
 */
export async function assertLearnerBriefCurrent(
  ctx: DatabaseCtx,
  userId: string,
  briefSnapshotId: Id<'learnLearnerBriefSnapshots'>,
  current: {
    catalogRevision: number
    historyCoverageWatermark: string
    remediationResolved?: boolean
    nowUtcMs?: number
  },
) {
  const snapshot = await ctx.db.get(briefSnapshotId)
  if (!snapshot || snapshot.userId !== userId) {
    throw new Error('Learner Brief snapshot is not owned by the authenticated user')
  }

  const [learningVoid, blueprintRevision, studyPlanRevision, studySession] = await Promise.all([
    ctx.db.get(snapshot.learningVoidId),
    ctx.db.get(snapshot.blueprintRevisionId),
    ctx.db.get(snapshot.studyPlanRevisionId),
    getLearnSession(ctx, snapshot.studySessionId),
  ])

  const [liveVoidFolder, studyPlan] = await Promise.all([
    learningVoid && learningVoid.userId === userId
      ? getLiveFolder(ctx, userId, learningVoid.folderId)
      : Promise.resolve(null),
    studyPlanRevision && studyPlanRevision.userId === userId
      ? ctx.db.get(studyPlanRevision.studyPlanId)
      : Promise.resolve(null),
  ])

  let calibrationCompactCurrent = true
  if (snapshot.workload === 'calibration_compact') {
    const nowUtcMs = current.nowUtcMs ?? Date.now()
    const calAttempt = snapshot.calibrationProofAttemptId
      ? await ctx.db.get(snapshot.calibrationProofAttemptId)
      : null
    const calResponse = calAttempt?.submissionId
      ? await ctx.db.get(calAttempt.submissionId)
      : null
    calibrationCompactCurrent = Boolean(
      calAttempt
      && calAttempt.userId === userId
      && calAttempt.objectiveId === snapshot.primaryObjectiveId
      && (calAttempt.blueprintRevisionId === undefined || calAttempt.blueprintRevisionId === snapshot.blueprintRevisionId)
      && calAttempt.kind === 'calibration'
      && typeof calAttempt.serverScorePercent === 'number'
      && calAttempt.serverScorePercent >= LEARN_V2_MASTERY_THRESHOLD
      && calAttempt.allEssentialCriteriaMet !== false
      && calResponse
      && calResponse.userId === userId
      && calResponse.scopeKind === 'v2'
      && calResponse.blueprintRevisionId === snapshot.blueprintRevisionId
      && calResponse.objectiveId === snapshot.primaryObjectiveId
      && calResponse.evidenceStatus === 'available'
      && calResponse.invalidatedAt === undefined
      && effectiveResponseValidityStatus(calResponse) === 'valid'
      && calResponse.assistanceSnapshot.state === 'unassisted'
      && nowUtcMs < calResponse.acceptedAt + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
    )
  }

  const authorityChanged = !learningVoid
    || learningVoid.userId !== userId
    || learningVoid.status === 'archived'
    || learningVoid.status === 'failed'
    || !liveVoidFolder
    || !blueprintRevision
    || blueprintRevision.userId !== userId
    || blueprintRevision.learningVoidId !== snapshot.learningVoidId
    || (blueprintRevision.status !== 'active' && blueprintRevision.status !== 'accepted')
    || (learningVoid.activeBlueprintRevisionId !== undefined && learningVoid.activeBlueprintRevisionId !== blueprintRevision._id)
    || blueprintRevision.recordRevision !== snapshot.blueprintRecordRevision
    || !studyPlanRevision
    || studyPlanRevision.userId !== userId
    || studyPlanRevision.learningVoidId !== snapshot.learningVoidId
    || (studyPlanRevision.status !== 'active' && studyPlanRevision.status !== 'accepted')
    || !studyPlan
    || studyPlan.userId !== userId
    || (studyPlan.activeRevisionId !== undefined && studyPlan.activeRevisionId !== studyPlanRevision._id)
    || !studySession
    || studySession.userId !== userId
    || studySession.studyPlanRevisionId !== snapshot.studyPlanRevisionId
    || studySession.primaryObjectiveId !== snapshot.primaryObjectiveId
    || (studySession.activeBriefSnapshotId !== undefined && studySession.activeBriefSnapshotId !== snapshot._id)
    || studySession.status === 'cancelled'
    || studySession.status === 'missed'
    || !calibrationCompactCurrent

  const deps = await ctx.db.query('learnLearnerBriefDependencies')
    .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', userId).eq('briefSnapshotId', snapshot._id))
    .take(LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief + 1)

  const dependencies: Array<{
    dependencyKind: Doc<'learnLearnerBriefDependencies'>['dependencyKind']
    invalidated: boolean
    purged: boolean
    revisionMatches: boolean
    digestMatches: boolean
  }> = []

  for (const dep of deps.slice(0, LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief)) {
    if (dep.invalidatedAt !== undefined) {
      const purged = dep.invalidationReason === 'source_dependency_purged'
        || dep.invalidationReason === 'response_dependency_purged'
        || dep.invalidationReason === 'thread_dependency_deleted'
      dependencies.push({
        dependencyKind: dep.dependencyKind,
        invalidated: true,
        purged,
        revisionMatches: false,
        digestMatches: false,
      })
      continue
    }

    let purged = false
    let revisionMatches = true
    let digestMatches = true
    switch (dep.dependencyKind) {
      case 'source_snapshot': {
        const row = dep.sourceSnapshotId ? await ctx.db.get(dep.sourceSnapshotId) : null
        const available = row && await sourceBodyAvailable(ctx, userId, row._id)
        const identity = row ? await ctx.db.get(row.sourceIdentityId) : null
        const isLiveFolderSource = Boolean(
          row
          && identity
          && identity.userId === userId
          && identity.learningVoidId === snapshot.learningVoidId
          && identity.origin === 'folder_document'
          && identity.folderDocumentId !== undefined
          && row.rightsStatus !== 'prohibited',
        )
        if (!row || !available || (!isLiveFolderSource && row.rightsStatus !== 'permitted')) {
          purged = true
        }
        else if ((row.recordRevision ?? 1) !== dep.pinnedRevision) {
          revisionMatches = false
        }
        break
      }
      case 'source_excerpt': {
        const row = dep.sourceExcerptId ? await ctx.db.get(dep.sourceExcerptId) : null
        const retained = row && row.userId === userId ? await retainedSourceExcerpt(ctx, userId, row.sourceSnapshotId) : null
        let validFolderExcerpt = false
        if (!retained && row && row.userId === userId && row.evidencePurgedAt === undefined && row.rightsStatus !== 'prohibited') {
          const src = await ctx.db.get(row.sourceSnapshotId)
          const identity = src ? await ctx.db.get(src.sourceIdentityId) : null
          if (
            src
            && identity
            && identity.userId === userId
            && identity.learningVoidId === snapshot.learningVoidId
            && identity.origin === 'folder_document'
            && identity.folderDocumentId !== undefined
            && await sourceBodyAvailable(ctx, userId, src._id)
          ) {
            validFolderExcerpt = true
          }
        }
        if (!row || (!retained && !validFolderExcerpt) || (retained && retained._id !== row._id)) {
          purged = true
        }
        else if (dep.pinnedDigest && computeLearnerBriefExcerptDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'response': {
        const row = dep.submissionId ? await ctx.db.get(dep.submissionId) : null
        const isBasisSubmission = snapshot.basisSubmissionId !== undefined
          && dep.submissionId === snapshot.basisSubmissionId
        const bodyPinned = snapshot.selectedPins.causalAnswerRange !== undefined
          && isBasisSubmission
        if (
          !row
          || row.userId !== userId
          || row.evidenceStatus !== 'available'
          || row.invalidatedAt !== undefined
          || (isBasisSubmission && effectiveResponseValidityStatus(row) !== 'valid')
          || (bodyPinned && row.bodyAvailability === 'purged')
        ) {
          purged = true
        }
        else if (dep.pinnedDigest && row.payloadDigest !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'session_content': {
        const row = dep.sessionContentId ? await ctx.db.get(dep.sessionContentId) : null
        if (!row || row.userId !== userId || (row.status !== 'published' && row.status !== 'superseded') || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && computeLearnerBriefContentDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'thread': {
        const row = dep.threadId ? await ctx.db.get(dep.threadId) : null
        if (!row || row.userId !== userId || row.deletionStartedAt !== undefined || row.lifecycle === 'ended' || row.lifecycle === 'rollback') {
          purged = true
        }
        else if (row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        break
      }
      case 'preference': {
        const row = dep.preferenceId ? await ctx.db.get(dep.preferenceId) : null
        if (!row || row.userId !== userId || row.state !== 'active' || row.value === null || !row.value.trim() || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && computeLearnerBriefPreferenceDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'concept_mapping': {
        const row = dep.conceptMappingId ? await ctx.db.get(dep.conceptMappingId) : null
        if (
          !row
          || row.userId !== userId
          || row.state !== 'approved'
          || row.relation !== 'exact'
          || row.capabilityId === undefined
          || row.mappingRevision !== dep.pinnedRevision
        ) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && computeLearnerBriefConceptMappingDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'model_projection': {
        const row = dep.modelProjectionId ? await ctx.db.get(dep.modelProjectionId) : null
        if (
          !row
          || row.userId !== userId
          || row.stale
          || row.openDisputeCount > 0
          || row.knowledgeUncertainty === 'unavailable'
          || row.inputRevision !== dep.pinnedRevision
        ) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && row.inputDigest !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'model_preference': {
        const row = dep.modelPreferenceId ? await ctx.db.get(dep.modelPreferenceId) : null
        if (!row || row.userId !== userId || row.state !== 'active' || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && row.valueDigest !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
    }
    dependencies.push({
      dependencyKind: dep.dependencyKind,
      invalidated: false,
      purged,
      revisionMatches,
      digestMatches,
    })
  }

  // Phase E Model context freshness recheck (zero extra DB reads when Brief carries no frozen modelContext).
  let modelContextFreshness: {
    ageTransitionElapsed: boolean
    personalizationPaused: boolean
    invalidationEpochChanged: boolean
    preferenceDigestChanged: boolean
    mappingAmbiguousOrDisputed: boolean
    capabilityDisabled: boolean
  } | undefined
  if (snapshot.modelContextDigest !== undefined || snapshot.modelContextPins !== undefined) {
    const nowUtcMs = current.nowUtcMs ?? Date.now()
    let capabilityDisabled = !isLearnerBriefModelContextEnabled()
    const ageTransitionElapsed = snapshot.modelContextExpiryAt !== undefined && nowUtcMs >= snapshot.modelContextExpiryAt
    let personalizationPaused = false
    let invalidationEpochChanged = false
    let preferenceDigestChanged = false
    let mappingAmbiguousOrDisputed = false

    const modelState = await ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first()
    if (modelState && !modelState.enabled) {
      personalizationPaused = true
    }
    if (snapshot.modelContextPins) {
      if (modelState) {
        if (
          modelState.useEpoch !== snapshot.modelContextPins.useEpoch
          || modelState.invalidationEpoch !== snapshot.modelContextPins.invalidationEpoch
          || isAuthorityFenceActive(modelState)
          || modelState.knowledgeResetEpoch !== snapshot.modelContextPins.knowledgeResetEpoch
          || modelState.supportResetEpoch !== snapshot.modelContextPins.supportResetEpoch
        ) {
          invalidationEpochChanged = true
        }
      }
      else if (
        snapshot.modelContextPins.invalidationEpoch > 0
        || snapshot.modelContextPins.useEpoch > 1
        || snapshot.modelContextPins.knowledgeResetEpoch > 0
        || snapshot.modelContextPins.supportResetEpoch > 0
      ) {
        invalidationEpochChanged = true
      }

      if (!capabilityDisabled) {
        let threadLiveForPrefs = true
        if (snapshot.originatingThreadId) {
          const threadDoc = await ctx.db.get(snapshot.originatingThreadId)
          if (
            !threadDoc
            || threadDoc.userId !== userId
            || threadDoc.deletionStartedAt !== undefined
            || threadDoc.lifecycle === 'ended'
            || threadDoc.lifecycle === 'rollback'
          ) {
            threadLiveForPrefs = false
            preferenceDigestChanged = true
          }
        }
        if (threadLiveForPrefs) {
          try {
            const effectivePrefs = await resolveEffectivePreferencesInTx(ctx, userId, {
              learningVoidId: snapshot.learningVoidId,
              ...(snapshot.originatingThreadId ? { threadId: snapshot.originatingThreadId } : {}),
            })
            if (effectivePrefs.status === 'ok') {
              if (effectivePrefs.preferenceRevisionsDigest !== snapshot.modelContextPins.preferenceRevisionsDigest) {
                preferenceDigestChanged = true
              }
            }
            else if (effectivePrefs.status === 'disabled') {
              capabilityDisabled = true
            }
            else {
              preferenceDigestChanged = true
            }
          }
          catch (error) {
            if (error instanceof LearnAccessError) {
              invalidationEpochChanged = true
              preferenceDigestChanged = true
            }
            else {
              throw error
            }
          }
        }
      }

      // Check each pinned target objective for newly introduced ambiguity, disputed mappings,
      // bounded scan overflow, or inactive/deleted concepts and capabilities.
      for (const targetPin of snapshot.modelContextPins.targetPins) {
        const mappings = await ctx.db
          .query('learnConceptMappings')
          .withIndex('by_userId_and_objectiveId', q => q.eq('userId', userId).eq('objectiveId', targetPin.objectiveId))
          .take(MAX_OBJECTIVE_MAPPINGS_SCAN + 1)
        if (mappings.length > MAX_OBJECTIVE_MAPPINGS_SCAN) {
          mappingAmbiguousOrDisputed = true
          break
        }
        const scoped = mappings.filter(
          m => m.blueprintRevisionId === undefined || m.blueprintRevisionId === snapshot.blueprintRevisionId,
        )
        const hasDisputed = scoped.some(m => m.state === 'disputed')
        const approvedExact = scoped.filter(m => m.state === 'approved' && m.relation === 'exact' && m.capabilityId !== undefined)
        if (
          hasDisputed
          || approvedExact.length !== 1
          || approvedExact[0]!._id !== targetPin.mappingId
          || approvedExact[0]!.mappingRevision !== targetPin.mappingRevision
          || approvedExact[0]!.mappingEpoch !== targetPin.mappingEpoch
        ) {
          mappingAmbiguousOrDisputed = true
          break
        }
        const pinnedMapping = approvedExact[0]!
        const [concept, capability] = await Promise.all([
          ctx.db.get(pinnedMapping.conceptId),
          ctx.db.get(pinnedMapping.capabilityId!),
        ])
        if (
          !concept
          || concept.userId !== userId
          || concept.status !== 'active'
          || !capability
          || capability.userId !== userId
          || capability.conceptId !== concept._id
        ) {
          mappingAmbiguousOrDisputed = true
          break
        }
      }
    }

    modelContextFreshness = {
      ageTransitionElapsed,
      personalizationPaused,
      invalidationEpochChanged,
      preferenceDigestChanged,
      mappingAmbiguousOrDisputed,
      capabilityDisabled,
    }
  }

  const mappedStatus = snapshot.status === 'consumed'
    ? 'published' as const
    : snapshot.status === 'superseded'
      ? 'stale' as const
      : snapshot.status

  const remediationResolvedLater = current.remediationResolved !== undefined
    ? current.remediationResolved
    : (snapshot.purpose === 'remediation' && snapshot.basisAttemptId !== undefined
        ? await hasLaterResolvingOutcomeForOwner(
            ctx,
            userId,
            snapshot.blueprintRevisionId,
            snapshot.primaryObjectiveId,
            snapshot.basisAttemptId,
          )
        : false)

  return evaluateLearnerBriefFreshness({
    snapshotStatus: mappedStatus,
    purpose: snapshot.purpose,
    frozenCatalogRevision: snapshot.catalogRevision,
    currentCatalogRevision: current.catalogRevision,
    frozenHistoryWatermark: snapshot.historyCoverageWatermark,
    currentHistoryWatermark: current.historyCoverageWatermark,
    authorityCurrent: !authorityChanged,
    remediationResolvedLater,
    dependencyCount: deps.length,
    maxDependencies: LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief,
    dependencies,
    ...(modelContextFreshness ? { modelContextFreshness } : {}),
  })
}

// ============================================================================
// Phase D8: Bounded Learner Brief Assembly, Retrieval Writer & Reconstruction
// ============================================================================

const MAX_EXPOSURES_PER_STATUS_SCAN = 64
const MAX_AMBIGUITY_EXPOSURES_SCAN = 16
const MAX_VOID_RESPONSES_SCAN = 32
const MAX_PLAN_SESSIONS_SCAN = 64
const ALLOWED_MISCONCEPTION_TAG_SET = new Set<string>(ADAPTIVE_MISCONCEPTION_TAGS)
const PREFERENCE_KEY_SET = new Set<string>(['representation', 'pace', 'practice_style'])
const CRITERION_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/
const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/
const REMEDIATION_TRANSITION_V2_REASONS = new Set<string>([
  'calibration_learning',
  'failed_check_needs_review',
  'eligible_delayed_failure_needs_review',
  'unassisted_failure_needs_review',
  'assisted_failure_needs_review',
])

function binaryIdCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function effectiveResponseValidityStatus(
  response: Pick<Doc<'learnResponses'>, 'currentEligibility' | 'validitySnapshot'>,
): 'valid' | 'excluded' | 'unknown' {
  if (response.currentEligibility === 'excluded') return 'excluded'
  if (response.currentEligibility === 'unknown') return 'unknown'
  return response.validitySnapshot.status
}

/**
 * Single authoritative detector for whether an attempt, submission, or assessment
 * opportunity touches a reserved Measurement Item or measurement-scoped workflow.
 */
async function isMeasurementBoundAttemptOrOpportunity(
  ctx: DatabaseCtx,
  userId: string,
  refs: {
    attempt?: Doc<'masteryAttempts'> | null
    submission?: Doc<'learnResponses'> | null
    opportunity?: Doc<'learnAssessmentOpportunities'> | null
  },
): Promise<{
  isMeasurement: boolean
  opportunity: Doc<'learnAssessmentOpportunities'> | null
  caseRow: Doc<'learnAssessmentCases'> | null
}> {
  const { attempt, submission } = refs
  let opportunity = refs.opportunity && refs.opportunity.userId === userId ? refs.opportunity : null
  if (!opportunity) {
    const oppId = (submission && 'assessmentOpportunityId' in submission ? submission.assessmentOpportunityId : undefined)
      ?? attempt?.assessmentOpportunityId
    if (oppId) {
      const loaded = await ctx.db.get(oppId)
      if (loaded && loaded.userId === userId) {
        opportunity = loaded
      }
    }
  }

  let caseRow: Doc<'learnAssessmentCases'> | null = null
  const caseId = opportunity
    ? (opportunity.assessmentPins.kind === 'measurement'
        ? opportunity.assessmentPins.itemPins.caseId
        : opportunity.assessmentPins.caseId)
    : (submission && 'assessmentOpportunityId' in submission
        ? (submission.assessmentPins.kind === 'measurement'
            ? submission.assessmentPins.itemPins.caseId
            : submission.assessmentPins.caseId)
        : (attempt?.assessmentPins
            ? (attempt.assessmentPins.kind === 'measurement'
                ? attempt.assessmentPins.itemPins.caseId
                : attempt.assessmentPins.caseId)
            : undefined))
  if (caseId) {
    const loadedCase = await ctx.db.get(caseId)
    if (loadedCase && loadedCase.userId === userId) {
      caseRow = loadedCase
    }
  }

  const isMeasurement = Boolean(
    attempt?.kind === 'measurement_cold'
    || attempt?.kind === 'measurement_delayed'
    || attempt?.measurementStorage !== undefined
    || attempt?.assessmentPins?.kind === 'measurement'
    || (submission && 'assessmentOpportunityId' in submission && submission.assessmentPins.kind === 'measurement')
    || opportunity?.assessmentPins.kind === 'measurement'
    || opportunity?.purpose.kind === 'measurement_cold'
    || opportunity?.purpose.kind === 'measurement_delayed'
    || caseRow?.usageClass === 'measurement_reserved'
    || caseRow?.reservedAt !== undefined,
  )

  return { isMeasurement, opportunity, caseRow }
}

async function isBriefAuthorityLiveForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
  },
): Promise<boolean> {
  const [liveVoidFolder, studyPlan] = await Promise.all([
    getLiveFolder(ctx, userId, args.learningVoid.folderId),
    ctx.db.get(args.studyPlanRevision.studyPlanId),
  ])
  return !(
    args.learningVoid.status === 'archived'
    || args.learningVoid.status === 'failed'
    || !liveVoidFolder
    || (args.blueprintRevision.status !== 'active' && args.blueprintRevision.status !== 'accepted')
    || (args.learningVoid.activeBlueprintRevisionId !== undefined && args.learningVoid.activeBlueprintRevisionId !== args.blueprintRevision._id)
    || (args.studyPlanRevision.status !== 'active' && args.studyPlanRevision.status !== 'accepted')
    || !studyPlan
    || studyPlan.userId !== userId
    || (studyPlan.activeRevisionId !== undefined && studyPlan.activeRevisionId !== args.studyPlanRevision._id)
    || args.studySession.status === 'cancelled'
    || args.studySession.status === 'missed'
  )
}

export type AuthorizedObjectiveSource = {
  snapshot: Doc<'learnSourceSnapshots'>
  excerpt: Doc<'learnSourceExcerpts'>
  excerptDigest: string
  storedExcerpt: string | null
  folderEvidence: {
    documentId: string
    contentHash: string
    sourceRevision: string
  } | null
}

/**
 * Target-specific source authorization via `learnObjectiveSources` (max 64 + 1 overflow sentinel).
 * Enforces owner, Void, current Blueprint revision, user_accepted, live rights/documents, and non-gap coverage.
 */
export async function readAuthorizedObjectiveSourcesForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
  },
): Promise<{ sources: AuthorizedObjectiveSource[], overflow: boolean }> {
  const rawLinks = await ctx.db.query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q
      .eq('userId', userId)
      .eq('objectiveId', args.objectiveId))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources + 1)

  const overflow = rawLinks.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources
  const links = overflow ? rawLinks.slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources) : rawLinks
  const sources: AuthorizedObjectiveSource[] = []
  const seenSnapshotIds = new Set<string>()

  for (const link of links) {
    if (link.coverage === 'gap') continue
    const snapshotKey = String(link.sourceSnapshotId)
    if (seenSnapshotIds.has(snapshotKey)) continue
    seenSnapshotIds.add(snapshotKey)

    const snapshot = await ctx.db.get(link.sourceSnapshotId)
    if (
      !snapshot
      || snapshot.userId !== userId
      || snapshot.learningVoidId !== args.learningVoidId
      || snapshot.blueprintRevisionId !== args.blueprintRevisionId
      || snapshot.status !== 'user_accepted'
      || (snapshot.effectiveStatus ?? snapshot.status) !== 'user_accepted'
      || snapshot.conflictStatus !== 'clear'
      || snapshot.evidencePurgedAt !== undefined
    ) {
      continue
    }
    if (!await sourceBodyAvailable(ctx, userId, snapshot._id)) continue

    const retained = await retainedSourceExcerpt(ctx, userId, snapshot._id)
    if (retained && retained.excerpt?.trim()) {
      sources.push({
        snapshot,
        excerpt: retained,
        excerptDigest: computeLearnerBriefExcerptDigest(retained),
        storedExcerpt: retained.excerpt,
        folderEvidence: null,
      })
      continue
    }

    const identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (
      identity
      && identity.userId === userId
      && identity.learningVoidId === args.learningVoidId
      && identity.origin === 'folder_document'
      && identity.folderDocumentId !== undefined
      && typeof snapshot.contentHash === 'string'
      && typeof snapshot.sourceRevision === 'string'
      && snapshot.rightsStatus !== 'prohibited'
    ) {
      const folderExcerpt = await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q
          .eq('userId', userId)
          .eq('sourceSnapshotId', snapshot._id)
          .eq('evidencePurgedAt', undefined))
        .first()
      if (folderExcerpt && folderExcerpt.rightsStatus !== 'prohibited') {
        sources.push({
          snapshot,
          excerpt: folderExcerpt,
          excerptDigest: computeLearnerBriefExcerptDigest(folderExcerpt),
          storedExcerpt: null,
          folderEvidence: {
            documentId: String(identity.folderDocumentId),
            contentHash: snapshot.contentHash,
            sourceRevision: snapshot.sourceRevision,
          },
        })
      }
    }
  }

  sources.sort((a, b) => binaryIdCompare(String(a.snapshot._id), String(b.snapshot._id)))
  return { sources, overflow }
}

/**
 * Checks whether a valid later unassisted qualifying outcome (independent_application or
 * retained_transfer pass >= 80%) has resolved the primary objective after `basisAttemptId`.
 */
export async function hasLaterResolvingOutcomeForOwner(
  ctx: DatabaseCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  basisAttemptId: Id<'masteryAttempts'>,
): Promise<boolean> {
  const basisAttempt = await ctx.db.get(basisAttemptId)
  if (
    !basisAttempt
    || basisAttempt.userId !== userId
    || basisAttempt.objectiveId !== objectiveId
    || (basisAttempt.blueprintRevisionId !== undefined && basisAttempt.blueprintRevisionId !== blueprintRevisionId)
  ) {
    return false
  }

  const isQualifyingPassAttempt = async (attempt: Doc<'masteryAttempts'>): Promise<boolean> => {
    if (attempt._id === basisAttempt._id || attempt.attemptedAt <= basisAttempt.attemptedAt) return false
    if (attempt.kind !== 'independent_application' && attempt.kind !== 'retained_transfer') return false
    if (typeof attempt.serverScorePercent !== 'number' || attempt.serverScorePercent < LEARN_V2_MASTERY_THRESHOLD || attempt.allEssentialCriteriaMet === false) return false
    if (attempt.usedHint === true || attempt.usedReveal === true) return false
    if (attempt.submissionId) {
      const response = await ctx.db.get(attempt.submissionId)
      if (
        !response
        || response.userId !== userId
        || response.evidenceStatus !== 'available'
        || response.invalidatedAt !== undefined
        || effectiveResponseValidityStatus(response) !== 'valid'
        || response.assistanceSnapshot.state !== 'unassisted'
      ) {
        return false
      }
      return response.acceptedAt > basisAttempt.attemptedAt || attempt.attemptedAt > basisAttempt.attemptedAt
    }
    return attempt.usedHint === false && attempt.usedReveal === false
  }

  const { record } = await getScopedMasteryRecord(ctx, userId, blueprintRevisionId, objectiveId)
  if (record?.readinessAttemptId) {
    const readinessAttempt = await ctx.db.get(record.readinessAttemptId)
    if (
      readinessAttempt
      && readinessAttempt.userId === userId
      && readinessAttempt.objectiveId === objectiveId
      && (readinessAttempt.blueprintRevisionId === undefined || readinessAttempt.blueprintRevisionId === blueprintRevisionId)
      && await isQualifyingPassAttempt(readinessAttempt)
    ) {
      return true
    }
  }

  const recentAttempts = await ctx.db.query('masteryAttempts')
    .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q
      .eq('userId', userId)
      .eq('blueprintRevisionId', blueprintRevisionId)
      .eq('objectiveId', objectiveId))
    .order('desc')
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxResponseMetadataInspectionPerTarget)

  for (const attempt of recentAttempts) {
    if (await isQualifyingPassAttempt(attempt)) return true
  }
  return false
}

async function readBlueprintObjectivesAndPrerequisites(
  ctx: DatabaseCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
) {
  const rawObjectives = await ctx.db.query('learnObjectives')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q
      .eq('userId', userId)
      .eq('blueprintRevisionId', blueprintRevisionId))
    .take(LEARN_V2_PREREQUISITE_LIMITS.objectiveReadTakeLimit)

  const objectivesOverflow = rawObjectives.length > LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives
  const objectives = objectivesOverflow
    ? rawObjectives.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives)
    : rawObjectives

  const edges: Doc<'learnObjectivePrerequisites'>[] = []
  let edgesOverflow = false
  for (const objective of objectives) {
    const objEdges = await ctx.db.query('learnObjectivePrerequisites')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q
        .eq('userId', userId)
        .eq('blueprintRevisionId', blueprintRevisionId)
        .eq('objectiveId', objective._id))
      .take(LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors + 1)
    if (objEdges.length > LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors) {
      edgesOverflow = true
    }
    for (const edge of objEdges) {
      if (edges.length >= LEARN_V2_PREREQUISITE_LIMITS.maximumPrerequisiteEdges) {
        edgesOverflow = true
        break
      }
      edges.push(edge)
    }
    if (edgesOverflow) break
  }

  return { objectives, objectivesOverflow, edges, edgesOverflow }
}

function collectTransitiveAncestorIds(
  primaryObjectiveId: Id<'learnObjectives'>,
  edges: ReadonlyArray<Doc<'learnObjectivePrerequisites'>>,
): Id<'learnObjectives'>[] {
  const parentsByObjective = new Map<string, Id<'learnObjectives'>[]>()
  for (const edge of edges) {
    const key = String(edge.objectiveId)
    const list = parentsByObjective.get(key) ?? []
    list.push(edge.prerequisiteObjectiveId)
    parentsByObjective.set(key, list)
  }
  const visited = new Set<string>()
  const ancestors: Id<'learnObjectives'>[] = []
  const queue: Id<'learnObjectives'>[] = [...(parentsByObjective.get(String(primaryObjectiveId)) ?? [])]
  while (queue.length > 0 && ancestors.length <= LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors) {
    const current = queue.shift()!
    const currentKey = String(current)
    if (currentKey === String(primaryObjectiveId) || visited.has(currentKey)) continue
    visited.add(currentKey)
    ancestors.push(current)
    for (const parent of parentsByObjective.get(currentKey) ?? []) {
      if (!visited.has(String(parent))) queue.push(parent)
    }
  }
  ancestors.sort((a, b) => binaryIdCompare(String(a), String(b)))
  return ancestors.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors)
}

export async function readBriefPrerequisiteSummaryForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studySessionId: Id<'studySessions'>
    primaryObjectiveId: Id<'learnObjectives'>
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
  },
): Promise<{
  objectives: Doc<'learnObjectives'>[]
  objectivesOverflow: boolean
  edgesOverflow: boolean
  readinessResult: LearnPrerequisiteReadinessResult
  prerequisites: BuildLearnerBriefInput['prerequisites']
  readinessProofDigest: string
}> {
  const { objectives, objectivesOverflow, edges, edgesOverflow } = await readBlueprintObjectivesAndPrerequisites(
    ctx,
    userId,
    args.blueprintRevisionId,
  )
  const ancestorIds = collectTransitiveAncestorIds(args.primaryObjectiveId, edges)
  const readinessRecords: LearnPrerequisiteReadinessInput['records'] = []
  const prerequisites: Array<BuildLearnerBriefInput['prerequisites'][number]> = []
  const phaseELadderActive = isPhaseEMasteryLadderReadinessActive(args.expectedTeachingExecutionRef)

  if (phaseELadderActive) {
    for (const ancestorId of ancestorIds) {
      const objective = objectives.find(row => row._id === ancestorId)
      const ladderResult = await readPhaseEMasteryLadderAncestorProof(
        ctx,
        userId,
        {
          learningVoidId: args.learningVoidId,
          blueprintRevisionId: args.blueprintRevisionId,
          expectedTeachingExecutionRef: args.expectedTeachingExecutionRef,
        },
        ancestorId,
        objective,
      )
      if (ladderResult.kind === 'missing') {
        prerequisites.push({
          objectiveId: ancestorId,
          state: 'unseen',
          proofAvailability: 'unavailable',
          proofRevision: null,
          lastPerformanceAt: null,
        })
        continue
      }
      readinessRecords.push(ladderResult.record)
      prerequisites.push({
        objectiveId: ancestorId,
        state: ladderResult.state,
        proofAvailability: ladderResult.proofAvailability,
        proofRevision: ladderResult.proofRevision,
        lastPerformanceAt: ladderResult.lastPerformanceAt,
      })
    }
  }
  else {
    for (const ancestorId of ancestorIds) {
    const { record, proofAttempt, proofSource } = await readScopedMasteryReadinessRecord(
      ctx,
      userId,
      args.blueprintRevisionId,
      ancestorId,
    )
    let proof: LearnPrerequisiteReadinessInput['records'][number]['proof'] = null
    let proofAvailability: 'available' | 'unavailable' | 'unknown' = 'unavailable'
    let proofRevision: number | null = null

    if (proofAttempt && proofSource) {
      const rawResponse = proofAttempt.submissionId ? await ctx.db.get(proofAttempt.submissionId) : null
      const response = rawResponse
        && rawResponse.userId === userId
        && rawResponse.scopeKind === 'v2'
        && rawResponse.blueprintRevisionId === args.blueprintRevisionId
        ? rawResponse
        : null
      const objective = objectives.find(row => row._id === ancestorId)
      if (record && isV2ApplicationProof(objective, proofAttempt, response)) {
        proof = record.state === 'independent' || record.state === 'retained'
          ? await readBoundV2ApplicationProof(ctx, args, objective, proofAttempt, response, proofSource)
          : null
        readinessRecords.push({
          objectiveId: ancestorId, blueprintRevisionId: args.blueprintRevisionId, recordRevision: record.recordRevision ?? 0,
          state: record.state, readinessAttemptId: record.readinessAttemptId ?? null, lastAttemptId: record.lastAttemptId ?? null, proof,
        })
        prerequisites.push({
          objectiveId: ancestorId, state: record.state, proofAvailability: proof ? 'available' : 'unavailable',
          proofRevision: proof?.proofRevision ?? null, lastPerformanceAt: record.lastAttemptAt ?? proofAttempt.attemptedAt,
        })
        continue
      }
      const missingPinnedResponse = proofAttempt.submissionId !== undefined && response === null
      const assisted: boolean | 'unknown' = missingPinnedResponse
        ? 'unknown'
        : response
          ? (response.assistanceSnapshot.state === 'unassisted'
              ? false
              : response.assistanceSnapshot.state === 'assisted'
                ? true
                : 'unknown')
          : (proofAttempt.usedHint === undefined || proofAttempt.usedReveal === undefined
              ? 'unknown'
              : Boolean(proofAttempt.usedHint || proofAttempt.usedReveal))

      const rawSourceIds = legacySourceIds(ctx, proofAttempt.sourceSnapshotIdsJson)
      let sourceIds: Id<'learnSourceSnapshots'>[] = []
      let allSourcesAvailable = false
      if (rawSourceIds !== null) {
        sourceIds = rawSourceIds
        if (sourceIds.length === 0) {
          const objSources = await readAuthorizedObjectiveSourcesForOwner(ctx, userId, {
            learningVoidId: args.learningVoidId,
            blueprintRevisionId: args.blueprintRevisionId,
            objectiveId: ancestorId,
          })
          sourceIds = objSources.sources.map(entry => entry.snapshot._id)
        }
        allSourcesAvailable = sourceIds.length > 0
        for (const sourceId of sourceIds) {
          if (!await sourceBodyAvailable(ctx, userId, sourceId)) {
            allSourcesAvailable = false
            break
          }
        }
      }
      const responseEvidenceAvailable = missingPinnedResponse
        ? false
        : response
          ? response.evidenceStatus === 'available'
            && response.invalidatedAt === undefined
            && effectiveResponseValidityStatus(response) === 'valid'
          : true
      const evidenceAvailability = allSourcesAvailable && responseEvidenceAvailable ? 'available' : 'unavailable'

      const attemptKind = proofAttempt.kind === 'calibration'
        || proofAttempt.kind === 'independent_application'
        || proofAttempt.kind === 'retained_transfer'
        || proofAttempt.kind === 'measurement_cold'
        || proofAttempt.kind === 'measurement_delayed'
        ? proofAttempt.kind
        : 'guided_application'

      const isQualifyingKind = attemptKind === 'independent_application' || attemptKind === 'retained_transfer'
      proof = {
        attemptId: proofAttempt._id,
        blueprintRevisionId: proofAttempt.blueprintRevisionId ?? args.blueprintRevisionId,
        objectiveId: proofAttempt.objectiveId,
        kind: attemptKind,
        masteryAwarding: isQualifyingKind && proofAttempt.allEssentialCriteriaMet !== false,
        scorePercent: typeof proofAttempt.serverScorePercent === 'number' ? proofAttempt.serverScorePercent : 0,
        passingScorePercent: LEARN_V2_MASTERY_THRESHOLD,
        assisted,
        serverScored: typeof proofAttempt.serverScorePercent === 'number',
        rubricPinned: Boolean(proofAttempt.rubricVersion || proofAttempt.rubricSnapshot),
        scorerPinned: Boolean(proofAttempt.scorerVersion),
        acceptedT0: allSourcesAvailable,
        contentEvidenceReady: evidenceAvailability === 'available',
        evidenceAvailability,
        claimCount: 0,
        maxSupportsPerClaim: 0,
        sourceSnapshotIds: sourceIds,
        proofSource,
        proofRevision: Math.max(1, proofAttempt.masteryRecordRevision ?? record?.recordRevision ?? 1),
      }
      if (isQualifyingKind && assisted === 'unknown') {
        proofAvailability = 'unknown'
      }
      else if (
        isQualifyingKind
        && assisted === false
        && proof.serverScored
        && proof.scorePercent >= LEARN_V2_MASTERY_THRESHOLD
        && proofAttempt.allEssentialCriteriaMet !== false
        && evidenceAvailability === 'available'
      ) {
        proofAvailability = 'available'
        proofRevision = proof.proofRevision
      }
      else {
        proofAvailability = 'unavailable'
      }
    }
    else if (record && (record.state === 'independent' || record.state === 'retained')) {
      proofAvailability = 'unknown'
    }

    if (record) {
      readinessRecords.push({
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: record.recordRevision ?? 0,
        state: record.state,
        readinessAttemptId: record.readinessAttemptId ?? null,
        lastAttemptId: record.lastAttemptId ?? null,
        proof,
      })
    }

    prerequisites.push({
      objectiveId: ancestorId,
      state: record?.state ?? 'unseen',
      proofAvailability,
      proofRevision,
      lastPerformanceAt: record?.lastAttemptAt ?? proofAttempt?.attemptedAt ?? null,
    })
  }
  }

  const readinessResult = evaluatePrerequisiteReadiness({
    studySessionId: args.studySessionId,
    learningVoidId: args.learningVoidId,
    blueprintRevisionId: args.blueprintRevisionId,
    primaryObjectiveId: args.primaryObjectiveId,
    objectivesOverflowed: objectivesOverflow,
    edgesOverflowed: edgesOverflow,
    objectives: objectives.map(obj => ({
      objectiveId: obj._id,
      blueprintRevisionId: obj.blueprintRevisionId,
    })),
    edges: edges.map(edge => ({
      objectiveId: edge.objectiveId,
      prerequisiteObjectiveId: edge.prerequisiteObjectiveId,
      blueprintRevisionId: edge.blueprintRevisionId,
    })),
    records: readinessRecords,
  })

  // Reflect authoritative readiness evaluation back onto proofAvailability for any blocked ancestor.
  if (readinessResult.status === 'blocked' && readinessResult.code === 'prerequisites_not_ready') {
    const blockerById = new Map(readinessResult.blockingPrerequisites.map(b => [String(b.objectiveId), b]))
    for (const prereq of prerequisites) {
      const blocker = blockerById.get(String(prereq.objectiveId))
      if (!blocker) continue
      if (blocker.reason === 'evidence_unavailable') {
        prereq.proofAvailability = 'unavailable'
        prereq.proofRevision = null
      }
      else if (blocker.reason === 'proof_unavailable') {
        if (prereq.proofAvailability === 'available') {
          prereq.proofAvailability = 'unavailable'
        }
        prereq.proofRevision = null
      }
    }
  }

  const readinessProofDigest = sha256LearnDigest({
    readinessResult,
    prerequisites,
  })

  return {
    objectives,
    objectivesOverflow,
    edgesOverflow,
    readinessResult,
    prerequisites,
    readinessProofDigest,
  }
}

export async function readBriefCalibrationWorkloadForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
    primaryObjective: Doc<'learnObjectives'>
    primaryMasteryRecord: Doc<'masteryRecords'> | null
    primarySourcesAvailable: boolean
    asOfUtcMs: number
    purpose: LearnV2TeachingPurpose
  },
): Promise<{
  workload: BuildLearnerBriefInput['workload']
  workloadResult: LearnObjectiveWorkloadResult
  calibrationProofAttemptId?: Id<'masteryAttempts'>
  calibrationProofDigest: string
}> {
  const calAttempts = await ctx.db.query('masteryAttempts')
    .withIndex('by_userId_and_blueprintRevisionId_and_kind', q => q
      .eq('userId', userId)
      .eq('blueprintRevisionId', args.blueprintRevision._id)
      .eq('kind', 'calibration'))
    .take(LEARN_V2_PREREQUISITE_LIMITS.objectiveReadTakeLimit)

  const distinctCalibratedObjectives = new Set(calAttempts.map(a => String(a.objectiveId)))
  const primaryCalAttempts = calAttempts
    .filter(a => a.objectiveId === args.primaryObjective._id)
    .sort((a, b) => b.attemptedAt - a.attemptedAt || binaryIdCompare(String(a._id), String(b._id)))
  const latestCalAttempt = primaryCalAttempts[0] ?? null

  // Scan completed & in_progress sessions across current and prior plan revisions of this blueprint,
  // projecting compact learnSessionStates rows before reading status/placement/duration.
  const [completedRaw, inProgressRaw] = await Promise.all([
    ctx.db.query('studySessions')
      .withIndex('by_userId_and_status_and_primaryObjectiveId', q => q
        .eq('userId', userId)
        .eq('status', 'completed')
        .eq('primaryObjectiveId', args.primaryObjective._id))
      .take(MAX_PLAN_SESSIONS_SCAN),
    ctx.db.query('studySessions')
      .withIndex('by_userId_and_status_and_primaryObjectiveId', q => q
        .eq('userId', userId)
        .eq('status', 'in_progress')
        .eq('primaryObjectiveId', args.primaryObjective._id))
      .take(MAX_PLAN_SESSIONS_SCAN),
  ])

  const planRevisionCache = new Map<Id<'studyPlanRevisions'>, Doc<'studyPlanRevisions'> | null>([
    [args.studyPlanRevision._id, args.studyPlanRevision],
  ])
  const seenSessionIds = new Set<string>()
  let completedLearningMinutes = 0
  let hasStartedOrdinaryLearning = false
  for (const raw of [...completedRaw, ...inProgressRaw]) {
    const sessKey = String(raw._id)
    if (seenSessionIds.has(sessKey)) continue
    seenSessionIds.add(sessKey)
    const sess = await readLearnSessionFromOriginal(ctx, raw)
    if (!sess || sess.userId !== userId || sess._id === args.studySession._id) continue
    if (sess.primaryObjectiveId !== args.primaryObjective._id) continue
    let sessPlanRev = planRevisionCache.get(sess.studyPlanRevisionId)
    if (sessPlanRev === undefined) {
      sessPlanRev = await ctx.db.get(sess.studyPlanRevisionId)
      planRevisionCache.set(sess.studyPlanRevisionId, sessPlanRev)
    }
    if (!sessPlanRev || sessPlanRev.userId !== userId || sessPlanRev.blueprintRevisionId !== args.blueprintRevision._id) {
      continue
    }
    const isLearning = sess.placementKind === undefined || sess.placementKind === 'learning'
    if (!isLearning) continue
    if (sess.status === 'in_progress' || sess.status === 'completed') {
      hasStartedOrdinaryLearning = true
    }
    if (sess.status === 'completed') {
      const duration = sess.effectiveDurationMinutes
        ?? (sess.scheduledEndAt !== undefined
          ? Math.max(15, Math.round((sess.scheduledEndAt - sess.scheduledStartAt) / 60_000))
          : 15)
      completedLearningMinutes += Math.max(0, duration)
    }
  }

  let calibrationProof: Parameters<typeof deriveObjectiveWorkload>[0]['calibrationProof'] = null
  let proofSubmissionAcceptedAt: number | null = null
  if (latestCalAttempt) {
    const response = latestCalAttempt.submissionId ? await ctx.db.get(latestCalAttempt.submissionId) : null
    // Legacy hardcoded usedHint: false without a canonical Phase C submission is NOT an authoritative calibration proof (#369).
    const hasAuthoritativeResponse = Boolean(
      response
      && response.userId === userId
      && response.scopeKind === 'v2'
      && response.blueprintRevisionId === args.blueprintRevision._id
      && response.objectiveId === args.primaryObjective._id
      && response.evidenceStatus === 'available'
      && response.invalidatedAt === undefined,
    )
    const assisted: boolean | 'unknown' = hasAuthoritativeResponse && response
      ? (response.assistanceSnapshot.state === 'unassisted'
          ? false
          : response.assistanceSnapshot.state === 'assisted'
            ? true
            : 'unknown')
      : 'unknown'
    const priorExposure: 'unexposed' | 'exposed' | 'unknown' = hasAuthoritativeResponse && response
      ? (response.assistanceSnapshot.priorExposure === 'prospectively_unexposed'
          ? 'unexposed'
          : response.assistanceSnapshot.priorExposure === 'known'
            ? 'exposed'
            : 'unknown')
      : 'unknown'
    const validityStatus: 'valid' | 'excluded' | 'unknown' = hasAuthoritativeResponse && response
      ? effectiveResponseValidityStatus(response)
      : 'unknown'

    let rubricMatchesCurrent = false
    if (latestCalAttempt.rubricSnapshot && args.primaryObjective.assessmentContract) {
      try {
        const parsedSnap = JSON.parse(latestCalAttempt.rubricSnapshot) as unknown
        rubricMatchesCurrent = sha256LearnDigest(parsedSnap) === sha256LearnDigest(args.primaryObjective.assessmentContract)
      }
      catch {
        rubricMatchesCurrent = false
      }
    }
    proofSubmissionAcceptedAt = hasAuthoritativeResponse && response ? response.acceptedAt : latestCalAttempt.attemptedAt
    calibrationProof = {
      attemptId: String(latestCalAttempt._id),
      blueprintRevisionId: String(args.blueprintRevision._id),
      objectiveId: String(args.primaryObjective._id),
      proofDigest: sha256LearnDigest({
        attemptId: latestCalAttempt._id,
        submissionId: latestCalAttempt.submissionId ?? null,
        scorePercent: latestCalAttempt.serverScorePercent ?? null,
        acceptedAt: proofSubmissionAcceptedAt,
      }),
      completedCalibrationItemCount: distinctCalibratedObjectives.size,
      scorePercent: typeof latestCalAttempt.serverScorePercent === 'number' ? latestCalAttempt.serverScorePercent : 0,
      serverScored: typeof latestCalAttempt.serverScorePercent === 'number',
      coversAssessmentContract: rubricMatchesCurrent,
      assisted,
      priorExposure,
      validityStatus,
      acceptedT0EvidenceCurrent: args.primarySourcesAvailable,
      rubricMatchesCurrent,
      acceptedAtUtcMs: proofSubmissionAcceptedAt,
    }
  }

  const preferredSessionMinutes = Math.min(60, Math.max(15, args.blueprintRevision.sessionMinutes ?? 30))
  const storedEstimateMinutes = args.primaryObjective.estimatedMinutes !== undefined
    ? Math.min(480, Math.max(15, Math.trunc(args.primaryObjective.estimatedMinutes)))
    : null
  const schedulingPriorityHint = args.primaryMasteryRecord?.schedulingPriority === 'deprioritized'
    ? 'deprioritized' as const
    : args.primaryMasteryRecord?.schedulingPriority === 'remediation'
      ? 'remediation' as const
      : 'normal' as const
  const hasProvenIndependentOrRetained = Boolean(
    args.primaryMasteryRecord
    && (args.primaryMasteryRecord.state === 'independent' || args.primaryMasteryRecord.state === 'retained')
    && args.primaryMasteryRecord.readinessAttemptId !== undefined,
  )
  const hasRevokingOutcome = args.purpose === 'remediation'
    || args.primaryMasteryRecord?.remediationAttemptId !== undefined
    || args.primaryMasteryRecord?.state === 'needs_review'

  const workloadResult = deriveObjectiveWorkload({
    objectiveId: String(args.primaryObjective._id),
    blueprintRevisionId: String(args.blueprintRevision._id),
    storedEstimateMinutes,
    preferredSessionMinutes,
    asOfUtcMs: args.asOfUtcMs,
    masteryState: args.primaryMasteryRecord?.state ?? 'unseen',
    schedulingPriorityHint,
    hasProvenIndependentOrRetained,
    hasStartedOrdinaryLearning,
    completedLearningMinutesInBlueprint: completedLearningMinutes,
    hasRevokingOutcome,
    calibrationProof,
  })

  const scheduledDuration = args.studySession.effectiveDurationMinutes
    ?? (args.studySession.scheduledEndAt !== undefined
      ? Math.round((args.studySession.scheduledEndAt - args.studySession.scheduledStartAt) / 60_000)
      : preferredSessionMinutes)
  const effectiveScheduledMinutes = workloadResult.treatment === 'calibration_compact'
    ? 15
    : Math.min(60, Math.max(15, scheduledDuration))

  let briefCalibrationProof: BuildLearnerBriefInput['workload']['calibrationProof']
  let calibrationProofAttemptId: Id<'masteryAttempts'> | undefined
  if (
    workloadResult.treatment === 'calibration_compact'
    && latestCalAttempt
    && proofSubmissionAcceptedAt !== null
    && workloadResult.expiresAtUtcMs !== null
  ) {
    calibrationProofAttemptId = latestCalAttempt._id
    briefCalibrationProof = {
      status: 'valid_compact',
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      proofAttemptAlias: `cal_${sha256LearnHex(String(latestCalAttempt._id)).slice(0, 12)}`,
      acceptedAt: proofSubmissionAcceptedAt,
      expiresAt: workloadResult.expiresAtUtcMs,
      assisted: false,
      validityStatus: 'valid',
    }
  }
  else {
    const reasons = new Set(workloadResult.reasonCodes)
    const status = args.purpose === 'remediation' || reasons.has('calibration_credit_revoked_restored')
      ? 'invalidated_by_remediation' as const
      : reasons.has('calibration_credit_expired')
        ? 'expired' as const
        : reasons.has('calibration_assisted_or_unknown')
          ? (calibrationProof?.assisted === true ? 'assisted_ineligible' as const : 'unknown' as const)
          : reasons.has('calibration_validity_not_valid')
            ? 'unknown' as const
            : 'none' as const
    briefCalibrationProof = {
      status,
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      reasonCode: workloadResult.reasonCodes[0] ?? 'standard_workload',
    }
  }

  return {
    workload: {
      treatment: workloadResult.treatment,
      effectiveScheduledMinutes,
      calibrationProof: briefCalibrationProof,
    },
    workloadResult,
    calibrationProofAttemptId,
    calibrationProofDigest: sha256LearnDigest(workloadResult),
  }
}

async function readExposureHistoryForBlueprint(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    excludeStudySessionId: Id<'studySessions'>
    explicitLinks: ReadonlyArray<Doc<'studySessionRetrievalObjectives'>>
  },
): Promise<{
  catalog: Doc<'learnAssessmentCatalogs'> | null
  historyStatus: 'prospective_complete' | 'unknown' | 'incomplete' | 'ambiguous'
  priorTeachingExposures: BriefPriorTeachingExposure[]
}> {
  const catalog = await ctx.db.query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()

  const catalogComplete = Boolean(
    catalog
    && catalog.historyCompleteness === 'prospective_complete'
    && catalog.historyBasisVersion.trim().length > 0
    && catalog.historyCoverageWatermark.trim().length > 0,
  )

  const [unknownRows, possibleRows, grantedRows, acknowledgedRows, knownRows] = await Promise.all([
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'unknown'))
      .order('desc')
      .take(MAX_AMBIGUITY_EXPOSURES_SCAN + 1),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'possible'))
      .order('desc')
      .take(MAX_AMBIGUITY_EXPOSURES_SCAN + 1),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'granted'))
      .order('desc')
      .take(MAX_EXPOSURES_PER_STATUS_SCAN + 1),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'acknowledged'))
      .order('desc')
      .take(MAX_EXPOSURES_PER_STATUS_SCAN + 1),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'known'))
      .order('desc')
      .take(MAX_EXPOSURES_PER_STATUS_SCAN + 1),
  ])

  const isBlueprintInstructionalExposure = (row: Doc<'learnAssessmentExposures'>): boolean =>
    row.userId === userId
    && row.learningVoidId === args.learningVoidId
    && row.blueprintRevisionId === args.blueprintRevisionId
    && row.objectiveId !== undefined
    && row.policyVersion !== 'learn-v2.personal-export.v1'
    && (row.purpose === 'teaching' || row.purpose === 'practice')
    && row.studySessionId !== args.excludeStudySessionId

  const unknownOverflow = unknownRows.length > MAX_AMBIGUITY_EXPOSURES_SCAN
  const possibleOverflow = possibleRows.length > MAX_AMBIGUITY_EXPOSURES_SCAN
  const hasUnknown = unknownOverflow || unknownRows.slice(0, MAX_AMBIGUITY_EXPOSURES_SCAN).some(row =>
    row.userId === userId
    && row.learningVoidId === args.learningVoidId
    && (row.blueprintRevisionId === undefined || row.blueprintRevisionId === args.blueprintRevisionId)
    && (row.purpose === 'teaching' || row.purpose === 'practice'),
  )
  const hasPossible = possibleOverflow || possibleRows.slice(0, MAX_AMBIGUITY_EXPOSURES_SCAN).some(row =>
    row.userId === userId
    && row.learningVoidId === args.learningVoidId
    && (row.blueprintRevisionId === undefined || row.blueprintRevisionId === args.blueprintRevisionId)
    && (row.purpose === 'teaching' || row.purpose === 'practice'),
  )
  const statusOverflow = grantedRows.length > MAX_EXPOSURES_PER_STATUS_SCAN
    || acknowledgedRows.length > MAX_EXPOSURES_PER_STATUS_SCAN
    || knownRows.length > MAX_EXPOSURES_PER_STATUS_SCAN

  let historyStatus: 'prospective_complete' | 'unknown' | 'incomplete' | 'ambiguous'
  if (!catalogComplete || hasUnknown) {
    historyStatus = 'unknown'
  }
  else if (hasPossible) {
    historyStatus = 'ambiguous'
  }
  else if (statusOverflow) {
    historyStatus = 'incomplete'
  }
  else {
    historyStatus = 'prospective_complete'
  }

  const exposuresById = new Map<string, BriefPriorTeachingExposure>()
  const addExposureIfValid = (row: Doc<'learnAssessmentExposures'>) => {
    if (!isBlueprintInstructionalExposure(row)) return
    if (row.status !== 'granted' && row.status !== 'acknowledged' && row.status !== 'known') return
    exposuresById.set(String(row._id), {
      exposureId: String(row._id),
      objectiveId: String(row.objectiveId!),
      blueprintRevisionId: String(row.blueprintRevisionId!),
      purpose: row.purpose as 'teaching' | 'practice',
      status: row.status,
      deliveredAt: row.serverTime,
    })
  }

  for (const row of grantedRows.slice(0, MAX_EXPOSURES_PER_STATUS_SCAN)) addExposureIfValid(row)
  for (const row of acknowledgedRows.slice(0, MAX_EXPOSURES_PER_STATUS_SCAN)) addExposureIfValid(row)
  for (const row of knownRows.slice(0, MAX_EXPOSURES_PER_STATUS_SCAN)) addExposureIfValid(row)

  // Always resolve explicitly pinned priorDeliveryExposureId via direct O(1) get.
  for (const link of args.explicitLinks) {
    if (!link.priorDeliveryExposureId) continue
    const pinned = await ctx.db.get(link.priorDeliveryExposureId)
    if (pinned) addExposureIfValid(pinned)
  }

  return {
    catalog,
    historyStatus,
    priorTeachingExposures: [...exposuresById.values()],
  }
}

export type ResolvedRetrievalTargetForOwner = {
  selection: SelectBriefRetrievalTargetResult
  historyStatus: 'prospective_complete' | 'unknown' | 'incomplete' | 'ambiguous'
  catalog: Doc<'learnAssessmentCatalogs'> | null
  primarySources: AuthorizedObjectiveSource[]
  primarySourcesOverflow: boolean
  retrievalSources: AuthorizedObjectiveSource[]
  retrievalSourcesOverflow: boolean
  persistedLinkId: Id<'studySessionRetrievalObjectives'> | null
}

/**
 * Bounded read-only resolution of the single retrieval target and target-specific
 * authorized sources (`learnObjectiveSources`) for a study session.
 */
export async function resolveRetrievalTargetForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySessionId: Id<'studySessions'>
  },
): Promise<ResolvedRetrievalTargetForOwner> {
  const learningVoid = await requireOwnedVoid(ctx, userId, args.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    userId,
    learningVoid._id,
    args.blueprintRevisionId,
    'Retrieval target',
  )
  const studyPlanRevision = await requireScopedStudyPlanRevision(
    ctx,
    userId,
    learningVoid._id,
    args.studyPlanRevisionId,
    blueprintRevision._id,
    'Retrieval target',
  )
  const studySession = await getLearnSession(ctx, args.studySessionId)
  if (!studySession || studySession.userId !== userId || studySession.studyPlanRevisionId !== studyPlanRevision._id) {
    throw new Error('Retrieval target study session does not belong to the scoped study plan revision')
  }

  const rawObjectives = await ctx.db.query('learnObjectives')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q
      .eq('userId', userId)
      .eq('blueprintRevisionId', blueprintRevision._id))
    .take(LEARN_V2_PREREQUISITE_LIMITS.objectiveReadTakeLimit)
  const objectives = rawObjectives.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives)

  const maxLinks = LEARN_V2_LEARNER_BRIEF_LIMITS.maxAncestors + 1
  const rawLinks = await ctx.db.query('studySessionRetrievalObjectives')
    .withIndex('by_userId_and_studySessionId_and_order', q => q
      .eq('userId', userId)
      .eq('studySessionId', studySession._id))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxRetrievalLinksRead)
  const explicitLinksOverflow = rawLinks.length > maxLinks
  const explicitLinks = explicitLinksOverflow
    ? rawLinks.slice(0, maxLinks)
    : rawLinks

  const { catalog, historyStatus, priorTeachingExposures } = await readExposureHistoryForBlueprint(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    excludeStudySessionId: studySession._id,
    explicitLinks,
  })

  // Load primary objective authorized sources.
  const primarySourceRes = await readAuthorizedObjectiveSourcesForOwner(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    objectiveId: studySession.primaryObjectiveId,
  })

  // Determine which single candidate retrieval objective needs target-specific source authorization.
  const objectiveIdSet = new Set(objectives.map(o => String(o._id)))
  const candidateObjectiveIds = new Set<Id<'learnObjectives'>>([studySession.primaryObjectiveId])
  if (explicitLinks.length > 0 && !explicitLinksOverflow) {
    const sortedLinks = [...explicitLinks].sort((a, b) => a.order - b.order || binaryIdCompare(String(a.objectiveId), String(b.objectiveId)))
    const firstObj = objectives.find(o => o._id === sortedLinks[0]!.objectiveId)
    if (firstObj) candidateObjectiveIds.add(firstObj._id)
  }
  else if (historyStatus === 'prospective_complete') {
    const otherExposures = priorTeachingExposures
      .filter(exp => exp.objectiveId !== String(studySession.primaryObjectiveId) && objectiveIdSet.has(exp.objectiveId))
      .sort((a, b) => b.deliveredAt - a.deliveredAt || binaryIdCompare(a.objectiveId, b.objectiveId))
    const winnerId = otherExposures[0]?.objectiveId
    if (winnerId) {
      const winnerObj = objectives.find(o => String(o._id) === winnerId)
      if (winnerObj) candidateObjectiveIds.add(winnerObj._id)
    }
  }

  const sourcesByObjectiveId = new Map<string, { sources: AuthorizedObjectiveSource[], overflow: boolean }>()
  sourcesByObjectiveId.set(String(studySession.primaryObjectiveId), primarySourceRes)
  for (const objectiveId of candidateObjectiveIds) {
    if (sourcesByObjectiveId.has(String(objectiveId))) continue
    sourcesByObjectiveId.set(
      String(objectiveId),
      await readAuthorizedObjectiveSourcesForOwner(ctx, userId, {
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprintRevision._id,
        objectiveId,
      }),
    )
  }

  const authorizedSourceSnapshotIdsByObjectiveId: Record<string, string[]> = {}
  for (const [objId, entry] of sourcesByObjectiveId) {
    authorizedSourceSnapshotIdsByObjectiveId[objId] = entry.sources.map(s => String(s.snapshot._id))
  }

  const selection = selectBriefRetrievalTarget({
    primaryObjectiveId: String(studySession.primaryObjectiveId),
    blueprintRevisionId: String(blueprintRevision._id),
    objectives: objectives.map(obj => ({
      objectiveId: String(obj._id),
      blueprintRevisionId: String(obj.blueprintRevisionId),
      title: obj.title,
      capability: obj.capability ?? obj.title,
      depth: obj.depth ?? 'working',
    })),
    explicitLinks: explicitLinks.map(link => ({
      objectiveId: String(link.objectiveId),
      order: link.order,
      blueprintRevisionId: link.blueprintRevisionId ? String(link.blueprintRevisionId) : null,
      priorDeliveryExposureId: link.priorDeliveryExposureId ? String(link.priorDeliveryExposureId) : null,
      persistedSelectionMode: link.selectionMode ?? null,
    })),
    explicitLinksOverflow,
    historyStatus,
    priorTeachingExposures,
    authorizedSourceSnapshotIdsByObjectiveId,
  })

  const retrievalEntry = selection.status === 'selected'
    ? sourcesByObjectiveId.get(selection.objectiveId)
    : undefined
  const existingLink = selection.status === 'selected' && !selection.shouldPersistLink
    ? explicitLinks.find(link => String(link.objectiveId) === selection.objectiveId) ?? null
    : null

  return {
    selection,
    historyStatus,
    catalog,
    primarySources: primarySourceRes.sources,
    primarySourcesOverflow: primarySourceRes.overflow,
    retrievalSources: retrievalEntry?.sources ?? [],
    retrievalSourcesOverflow: retrievalEntry?.overflow ?? false,
    persistedLinkId: existingLink?._id ?? null,
  }
}

/**
 * Production writer for `studySessionRetrievalObjectives` (#371 + #389):
 * Runs the bounded prior-delivery selection algorithm and persists the one normalized
 * retrieval link before freezing when a prior-delivered target is selected without an
 * existing link. Creates NO row for `not_applicable_no_prior_teaching`,
 * `retrieval_target_unknown`, or `retrieval_evidence_unavailable`.
 */
export async function selectAndPersistRetrievalTargetForOwner(
  ctx: MutationCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySessionId: Id<'studySessions'>
  },
): Promise<ResolvedRetrievalTargetForOwner> {
  const resolved = await resolveRetrievalTargetForOwner(ctx, userId, args)
  if (resolved.selection.status !== 'selected' || !resolved.selection.shouldPersistLink) {
    return resolved
  }

  const [learningVoid, blueprintRevision, studyPlanRevision, studySession] = await Promise.all([
    requireOwnedVoid(ctx, userId, args.learningVoidId),
    requireScopedBlueprintRevision(ctx, userId, args.learningVoidId, args.blueprintRevisionId, 'Retrieval target'),
    requireScopedStudyPlanRevision(ctx, userId, args.learningVoidId, args.studyPlanRevisionId, args.blueprintRevisionId, 'Retrieval target'),
    getLearnSession(ctx, args.studySessionId),
  ])
  if (
    !studySession
    || studySession.userId !== userId
    || studySession.studyPlanRevisionId !== studyPlanRevision._id
    || !await isBriefAuthorityLiveForOwner(ctx, userId, {
      learningVoid,
      blueprintRevision,
      studyPlanRevision,
      studySession,
    })
  ) {
    throw new Error('Cannot persist retrieval target on an inactive Learning Void, blueprint, study plan, or study session')
  }

  // Re-verify idempotency before writing so concurrent/repeated calls never create duplicate links.
  const existing = await ctx.db.query('studySessionRetrievalObjectives')
    .withIndex('by_userId_and_studySessionId_and_order', q => q
      .eq('userId', userId)
      .eq('studySessionId', args.studySessionId))
    .take(1)
  if (existing.length > 0) {
    return { ...resolved, persistedLinkId: existing[0]!._id }
  }

  const objectiveId = ctx.db.normalizeId('learnObjectives', resolved.selection.objectiveId)
  const priorDeliveryExposureId = ctx.db.normalizeId('learnAssessmentExposures', resolved.selection.priorDeliveryExposureId)
  if (!objectiveId || !priorDeliveryExposureId) {
    throw new Error('Selected retrieval target references an invalid owned identifier')
  }

  const persistedLinkId = await ctx.db.insert('studySessionRetrievalObjectives', {
    userId,
    studySessionId: args.studySessionId,
    objectiveId,
    order: 0,
    selectionMode: 'prior_exposure',
    priorDeliveryExposureId,
    blueprintRevisionId: args.blueprintRevisionId,
  })
  return { ...resolved, persistedLinkId }
}

/**
 * Computes a deterministic scoped history coverage watermark covering catalog revision,
 * active authority revisions, scoped mastery revisions, newest primary/retrieval attempts,
 * newest Void responses, admitted blueprint teaching exposures, and pinned thread preferences.
 */
export async function computeScopedHistoryWatermarkForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySessionId: Id<'studySessions'>
    primaryObjectiveId: Id<'learnObjectives'>
    retrievalObjectiveId?: Id<'learnObjectives'>
    originatingThreadId?: Id<'learningThreads'>
  },
): Promise<{
  catalogRevision: number
  historyCoverageWatermark: string
  catalogHistoryStatus: 'prospective_complete' | 'unknown'
}> {
  const [
    catalog,
    rawLearningVoid,
    rawBlueprintRevision,
    rawStudyPlanRevision,
    rawStudySession,
    primaryMastery,
    retrievalMastery,
    latestPrimaryAttempt,
    latestRetrievalAttempt,
    recentVoidResponses,
    latestGrantedExposures,
    latestAckExposures,
    latestKnownExposures,
    latestUnknownExposures,
    latestPossibleExposures,
    primaryObjectiveSourcesRaw,
    retrievalObjectiveSourcesRaw,
    blueprintGraph,
  ] = await Promise.all([
    ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).unique(),
    ctx.db.get(args.learningVoidId),
    ctx.db.get(args.blueprintRevisionId),
    ctx.db.get(args.studyPlanRevisionId),
    getLearnSession(ctx, args.studySessionId),
    getScopedMasteryRecord(ctx, userId, args.blueprintRevisionId, args.primaryObjectiveId),
    args.retrievalObjectiveId && args.retrievalObjectiveId !== args.primaryObjectiveId
      ? getScopedMasteryRecord(ctx, userId, args.blueprintRevisionId, args.retrievalObjectiveId)
      : Promise.resolve({ record: null, scopeKey: '' }),
    ctx.db.query('masteryAttempts')
      .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q
        .eq('userId', userId)
        .eq('blueprintRevisionId', args.blueprintRevisionId)
        .eq('objectiveId', args.primaryObjectiveId))
      .order('desc')
      .take(1),
    args.retrievalObjectiveId && args.retrievalObjectiveId !== args.primaryObjectiveId
      ? ctx.db.query('masteryAttempts')
          .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q
            .eq('userId', userId)
            .eq('blueprintRevisionId', args.blueprintRevisionId)
            .eq('objectiveId', args.retrievalObjectiveId!))
          .order('desc')
          .take(1)
      : Promise.resolve([]),
    ctx.db.query('learnResponses')
      .withIndex('by_userId_and_learningVoidId', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId))
      .order('desc')
      .take(MAX_VOID_RESPONSES_SCAN),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'granted'))
      .order('desc')
      .take(8),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'acknowledged'))
      .order('desc')
      .take(8),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'known'))
      .order('desc')
      .take(8),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'unknown'))
      .order('desc')
      .take(MAX_AMBIGUITY_EXPOSURES_SCAN + 1),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'possible'))
      .order('desc')
      .take(MAX_AMBIGUITY_EXPOSURES_SCAN + 1),
    ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q
        .eq('userId', userId)
        .eq('objectiveId', args.primaryObjectiveId))
      .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources + 1),
    args.retrievalObjectiveId && args.retrievalObjectiveId !== args.primaryObjectiveId
      ? ctx.db.query('learnObjectiveSources')
          .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q
            .eq('userId', userId)
            .eq('objectiveId', args.retrievalObjectiveId!))
          .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources + 1)
      : Promise.resolve([]),
    readBlueprintObjectivesAndPrerequisites(ctx, userId, args.blueprintRevisionId),
  ])

  const learningVoid = rawLearningVoid && rawLearningVoid.userId === userId ? rawLearningVoid : null
  const blueprintRevision = rawBlueprintRevision && rawBlueprintRevision.userId === userId ? rawBlueprintRevision : null
  const studyPlanRevision = rawStudyPlanRevision && rawStudyPlanRevision.userId === userId ? rawStudyPlanRevision : null
  const studySession = rawStudySession && rawStudySession.userId === userId ? rawStudySession : null
  const rawStudyPlan = studyPlanRevision ? await ctx.db.get(studyPlanRevision.studyPlanId) : null
  const studyPlan = rawStudyPlan && rawStudyPlan.userId === userId ? rawStudyPlan : null

  const ancestorIds = collectTransitiveAncestorIds(args.primaryObjectiveId, blueprintGraph.edges)
  const ancestorMasteryPins: Array<{
    id: Id<'learnObjectives'>
    state: string | null
    rev: number
    readinessAttemptId: Id<'masteryAttempts'> | null
    lastAttemptId: Id<'masteryAttempts'> | null
  }> = []
  for (const ancestorId of ancestorIds) {
    const { record } = await getScopedMasteryRecord(ctx, userId, args.blueprintRevisionId, ancestorId)
    ancestorMasteryPins.push({
      id: ancestorId,
      state: record?.state ?? null,
      rev: record?.recordRevision ?? 0,
      readinessAttemptId: record?.readinessAttemptId ?? null,
      lastAttemptId: record?.lastAttemptId ?? null,
    })
  }

  let threadPin: unknown = null
  if (args.originatingThreadId) {
    const [rawThread, prefs] = await Promise.all([
      ctx.db.get(args.originatingThreadId),
      ctx.db.query('learningThreadPreferences')
        .withIndex('by_userId_and_threadId_and_key', q => q
          .eq('userId', userId)
          .eq('threadId', args.originatingThreadId!))
        .take(4),
    ])
    const thread = rawThread && rawThread.userId === userId ? rawThread : null
    threadPin = {
      threadId: thread?._id ?? null,
      revision: thread?.revision ?? null,
      lifecycle: thread?.lifecycle ?? null,
      deletionStartedAt: thread?.deletionStartedAt ?? null,
      prefs: prefs
        .sort((a, b) => binaryIdCompare(a.key, b.key))
        .map(p => ({ id: p._id, key: p.key, state: p.state, revision: p.revision, digest: computeLearnerBriefPreferenceDigest(p) })),
    }
  }

  const scopedExposures = [...latestGrantedExposures, ...latestAckExposures, ...latestKnownExposures]
    .filter(e =>
      e.blueprintRevisionId === args.blueprintRevisionId
      && e.policyVersion !== 'learn-v2.personal-export.v1'
      && (e.purpose === 'teaching' || e.purpose === 'practice'),
    )
    .sort((a, b) => b.serverTime - a.serverTime || binaryIdCompare(String(a._id), String(b._id)))
    .slice(0, 8)
    .map(e => ({ id: e._id, objectiveId: e.objectiveId ?? null, serverTime: e.serverTime, status: e.status }))

  const ambiguityExposures = {
    unknownOverflow: latestUnknownExposures.length > MAX_AMBIGUITY_EXPOSURES_SCAN,
    possibleOverflow: latestPossibleExposures.length > MAX_AMBIGUITY_EXPOSURES_SCAN,
    items: [
      ...latestUnknownExposures.slice(0, MAX_AMBIGUITY_EXPOSURES_SCAN),
      ...latestPossibleExposures.slice(0, MAX_AMBIGUITY_EXPOSURES_SCAN),
    ]
      .filter(e =>
        (e.blueprintRevisionId === undefined || e.blueprintRevisionId === args.blueprintRevisionId)
        && (e.purpose === 'teaching' || e.purpose === 'practice'),
      )
      .sort((a, b) => b.serverTime - a.serverTime || binaryIdCompare(String(a._id), String(b._id)))
      .slice(0, MAX_AMBIGUITY_EXPOSURES_SCAN)
      .map(e => ({ id: e._id, status: e.status, serverTime: e.serverTime, objectiveId: e.objectiveId ?? null })),
  }

  const pinObjectiveSources = (rows: ReadonlyArray<Doc<'learnObjectiveSources'>>) => ({
    overflow: rows.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources,
    links: rows
      .slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources)
      .map(link => ({ id: link._id, sourceSnapshotId: link.sourceSnapshotId, coverage: link.coverage }))
      .sort((a, b) => binaryIdCompare(String(a.sourceSnapshotId), String(b.sourceSnapshotId)) || binaryIdCompare(String(a.id), String(b.id))),
  })

  const catalogRevision = catalog?.catalogRevision ?? 0
  const catalogHistoryStatus = catalog?.historyCompleteness === 'prospective_complete'
    && Boolean(catalog.historyBasisVersion)
    && Boolean(catalog.historyCoverageWatermark)
    ? 'prospective_complete' as const
    : 'unknown' as const

  const retrievalLinks = await ctx.db.query('studySessionRetrievalObjectives')
    .withIndex('by_userId_and_studySessionId_and_order', q => q
      .eq('userId', userId)
      .eq('studySessionId', args.studySessionId))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxRetrievalLinksRead)

  const watermark = sha256LearnDigest({
    v: 2,
    catalogRevision,
    catalogWatermark: catalog?.historyCoverageWatermark ?? 'unknown',
    catalogCompleteness: catalog?.historyCompleteness ?? 'unknown',
    voidRev: learningVoid?.revision ?? null,
    activeBlueprintRevisionId: learningVoid?.activeBlueprintRevisionId ?? null,
    bpRev: blueprintRevision?.recordRevision ?? null,
    bpStatus: blueprintRevision?.status ?? null,
    planRev: studyPlanRevision?.recordRevision ?? null,
    planStatus: studyPlanRevision?.status ?? null,
    activeStudyPlanRevisionId: studyPlan?.activeRevisionId ?? null,
    sessionRev: studySession?.revision ?? null,
    retrievalLinks: retrievalLinks.map(link => ({
      id: link._id,
      objectiveId: link.objectiveId,
      order: link.order,
      selectionMode: link.selectionMode ?? null,
      priorDeliveryExposureId: link.priorDeliveryExposureId ?? null,
    })),
    primarySources: pinObjectiveSources(primaryObjectiveSourcesRaw),
    retrievalSources: pinObjectiveSources(retrievalObjectiveSourcesRaw),
    ancestorMasteryPins,
    primaryMastery: primaryMastery.record
      ? {
          state: primaryMastery.record.state,
          rev: primaryMastery.record.recordRevision ?? 0,
          readinessAttemptId: primaryMastery.record.readinessAttemptId ?? null,
          remediationAttemptId: primaryMastery.record.remediationAttemptId ?? null,
        }
      : null,
    retrievalMastery: retrievalMastery.record
      ? {
          state: retrievalMastery.record.state,
          rev: retrievalMastery.record.recordRevision ?? 0,
        }
      : null,
    latestPrimaryAttemptId: latestPrimaryAttempt[0]?._id ?? null,
    latestPrimaryAttemptAt: latestPrimaryAttempt[0]?.attemptedAt ?? null,
    latestRetrievalAttemptId: latestRetrievalAttempt[0]?._id ?? null,
    latestRetrievalAttemptAt: latestRetrievalAttempt[0]?.attemptedAt ?? null,
    recentResponses: recentVoidResponses
      .filter(r => r.scopeKind === 'v2' && r.blueprintRevisionId === args.blueprintRevisionId)
      .map(r => ({
        id: r._id,
        acceptedAt: r.acceptedAt,
        bodyAvailability: r.bodyAvailability,
        evidenceStatus: r.evidenceStatus,
        currentEligibility: r.currentEligibility,
        invalidatedAt: r.invalidatedAt ?? null,
      })),
    scopedExposures,
    ambiguityExposures,
    threadPin,
  })

  return {
    catalogRevision,
    historyCoverageWatermark: watermark,
    catalogHistoryStatus,
  }
}

function extractCanonicalResponseText(payload: NonNullable<Awaited<ReturnType<typeof retainedResponsePayload>>>): string {
  switch (payload.kind) {
    case 'text':
      return payload.text
    case 'keyed':
      return payload.keys.join(', ')
    case 'numeric':
      return `${payload.value} ${payload.unit}`.trim()
    case 'ordered':
      return payload.entries.join(' -> ')
    case 'source_comparison':
      return payload.comparison
  }
}

function parseCriterionOutcomesFromJson(raw: string | undefined): Array<{ key: string, awarded: boolean }> {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: Array<{ key: string, awarded: boolean }> = []
    for (const item of parsed) {
      if (
        item
        && typeof item === 'object'
        && typeof (item as { key?: unknown }).key === 'string'
        && typeof (item as { awarded?: unknown }).awarded === 'boolean'
      ) {
        out.push({ key: (item as { key: string }).key, awarded: (item as { awarded: boolean }).awarded })
      }
    }
    return out
  }
  catch {
    return []
  }
}

function parseStringArrayJson(raw: string | undefined): string[] | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) return null
    return parsed as string[]
  }
  catch {
    return null
  }
}

function isV2AssessmentContract(objective: Doc<'learnObjectives'> | null): boolean {
  const rubric = objective?.assessmentContract
  return typeof rubric === 'object' && rubric !== null && rubric.version === LEARN_V2_ASSESSMENT_V2_VERSION
}

function hasPrivateCriteria(objective: Doc<'learnObjectives'> | null): boolean {
  const rubric = objective?.assessmentContract
  return typeof rubric === 'object' && rubric !== null && isLearnV2StructuredAssessmentContract(rubric)
}

function hasV2RowProvenance(
  attempt: Doc<'masteryAttempts'> | null | undefined,
  submission?: Doc<'learnResponses'> | null,
  opportunity?: Doc<'learnAssessmentOpportunities'> | null,
  execution?: Doc<'learnScoringExecutions'> | null,
): boolean {
  if (attempt) {
    if (attempt.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION) return true
    if (
      attempt.assessmentPins?.kind === 'session_application'
      && attempt.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
    ) {
      return true
    }
    if (attempt.measurementStorage?.scope.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) {
      return true
    }
    if (attempt.rubricSnapshot !== undefined) {
      try {
        const parsed: unknown = JSON.parse(attempt.rubricSnapshot)
        if (
          parsed
          && typeof parsed === 'object'
          && !Array.isArray(parsed)
          && (parsed as { version?: unknown }).version === LEARN_V2_ASSESSMENT_V2_VERSION
        ) {
          return true
        }
      }
      catch {
        // Malformed rubricSnapshot fails closed to private protection.
        return true
      }
    }
  }
  if (submission && submission.scopeKind === 'v2') {
    if (submission.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) return true
    if (
      'assessmentPins' in submission
      && submission.assessmentPins.kind === 'session_application'
      && submission.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
    ) {
      return true
    }
  }
  if (opportunity) {
    if (opportunity.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) return true
    if (
      opportunity.assessmentPins.kind === 'session_application'
      && opportunity.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
    ) {
      return true
    }
  }
  if (execution) {
    if (execution.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) return true
    if (
      execution.assessmentPins.kind === 'session_application'
      && execution.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
    ) {
      return true
    }
  }
  return false
}

async function resolveAssociatedValidatedScoringExecution(
  ctx: DatabaseCtx,
  userId: string,
  attempt: Doc<'masteryAttempts'> | null | undefined,
  submission?: Doc<'learnResponses'> | null,
): Promise<Doc<'learnScoringExecutions'> | null> {
  const pinnedExecutionId = attempt?.scoringExecutionId ?? attempt?.measurementStorage?.executionId
  if (pinnedExecutionId) {
    const exec = await ctx.db.get(pinnedExecutionId)
    if (
      exec
      && exec.userId === userId
      && exec.outcome === 'validated'
      && exec.verdict !== undefined
      && (!submission || exec.submissionId === submission._id)
      && (!attempt || exec.authoritativeAttemptId === undefined || exec.authoritativeAttemptId === attempt._id)
    ) {
      return exec
    }
  }
  if (submission) {
    const scoringExecutions = await ctx.db.query('learnScoringExecutions')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submission._id))
      .take(4)
    return scoringExecutions.find(e =>
      e.outcome === 'validated'
      && e.verdict !== undefined
      && (!attempt || e.authoritativeAttemptId === undefined || e.authoritativeAttemptId === attempt._id),
    ) ?? null
  }
  return null
}

function hasInconsistentRowContractProvenance(
  attempt: Doc<'masteryAttempts'> | null | undefined,
  submission?: Doc<'learnResponses'> | null,
  opportunity?: Doc<'learnAssessmentOpportunities'> | null,
  execution?: Doc<'learnScoringExecutions'> | null,
): boolean {
  const versions = new Set<string>()
  const digests = new Set<string>()
  const addVersion = (value: unknown): boolean => {
    if (typeof value !== 'string' || !value.trim()) return false
    versions.add(value)
    return true
  }
  const addDigest = (value: unknown): boolean => {
    if (typeof value !== 'string' || !value.trim()) return false
    digests.add(value)
    return true
  }
  const collectPins = (
    pins:
      | Doc<'masteryAttempts'>['assessmentPins']
      | Doc<'learnAssessmentOpportunities'>['assessmentPins']
      | undefined,
  ): boolean => {
    if (!pins) return true
    if (pins.kind === 'session_application') {
      return addVersion(pins.rubricVersion) && addDigest(pins.rubricDigest)
    }
    if (pins.kind === 'calibration') {
      return addVersion(pins.assessmentContractVersion) && addDigest(pins.assessmentContractDigest)
    }
    return true
  }

  if (attempt) {
    if (attempt.rubricVersion !== undefined && !addVersion(attempt.rubricVersion)) return true
    if (attempt.rubricSnapshot !== undefined) {
      try {
        const parsed: unknown = JSON.parse(attempt.rubricSnapshot)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true
        if (!addVersion((parsed as { version?: unknown }).version)) return true
        digests.add(sha256LearnDigest(parsed))
      }
      catch {
        return true
      }
    }
    if (!collectPins(attempt.assessmentPins)) return true
    if (attempt.measurementStorage?.scope) {
      if (
        !addVersion(attempt.measurementStorage.scope.assessmentContractVersion)
        || !addDigest(attempt.measurementStorage.scope.assessmentContractDigest)
      ) {
        return true
      }
    }
  }
  if (submission && submission.scopeKind === 'v2') {
    if (!addVersion(submission.assessmentContractVersion) || !addDigest(submission.assessmentContractDigest)) {
      return true
    }
    if ('assessmentPins' in submission && !collectPins(submission.assessmentPins)) {
      return true
    }
  }
  if (opportunity) {
    if (!addVersion(opportunity.assessmentContractVersion) || !addDigest(opportunity.assessmentContractDigest)) {
      return true
    }
    if (!collectPins(opportunity.assessmentPins)) {
      return true
    }
  }
  if (execution) {
    if (!addVersion(execution.assessmentContractVersion) || !addDigest(execution.assessmentContractDigest)) {
      return true
    }
    if (!collectPins(execution.assessmentPins)) {
      return true
    }
  }
  return versions.size > 1 || digests.size > 1
}

function getPublicObjectiveCriteriaOrder(objective: Doc<'learnObjectives'>): string[] {
  if (!objective.assessmentContract || typeof objective.assessmentContract === 'string') return []
  return objective.assessmentContract.criteria.map(c => c.key)
}

function filterAndOrderCriteria(
  outcomes: ReadonlyArray<{ key: string, awarded: boolean }>,
  pinnedOrder: readonly string[],
  restrictToPinned: boolean,
): Array<{ key: string, awarded: boolean }> {
  const byKey = new Map<string, boolean>()
  const validOutcomes: Array<{ key: string, awarded: boolean }> = []
  for (const item of outcomes) {
    if (!CRITERION_KEY_PATTERN.test(item.key)) continue
    if (!byKey.has(item.key)) {
      byKey.set(item.key, item.awarded)
      validOutcomes.push(item)
    }
  }
  if (pinnedOrder.length === 0) {
    return restrictToPinned ? [] : validOutcomes.slice(0, 8)
  }
  const ordered: Array<{ key: string, awarded: boolean }> = []
  const seen = new Set<string>()
  for (const key of pinnedOrder) {
    if (!byKey.has(key) || seen.has(key)) continue
    seen.add(key)
    ordered.push({ key, awarded: byKey.get(key)! })
  }
  if (!restrictToPinned) {
    for (const item of validOutcomes) {
      if (seen.has(item.key)) continue
      seen.add(item.key)
      ordered.push(item)
    }
  }
  return ordered.slice(0, 8)
}

function mapAttemptKindToObservationStage(
  kind: Doc<'masteryAttempts'>['kind'] | undefined,
): BuildLearnerBriefInput['observations'][number]['stage'] {
  switch (kind) {
    case 'calibration':
      return 'calibration'
    case 'retained_transfer':
      return 'retained_transfer'
    case 'measurement_cold':
      return 'measurement_cold'
    case 'measurement_delayed':
      return 'measurement_delayed'
    default:
      return 'application'
  }
}

function mapOpportunityPurposeToObservationStage(
  purposeKind: Doc<'learnAssessmentOpportunities'>['purpose']['kind'],
): BuildLearnerBriefInput['observations'][number]['stage'] {
  switch (purposeKind) {
    case 'calibration':
      return 'calibration'
    case 'retained_transfer':
      return 'retained_transfer'
    case 'measurement_cold':
      return 'measurement_cold'
    case 'measurement_delayed':
      return 'measurement_delayed'
    default:
      return 'application'
  }
}

async function readPriorInstructionalExcerpts(
  ctx: DatabaseCtx,
  userId: string,
  sessionContentId: Id<'sessionContent'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  includeCausalPrompt: boolean,
): Promise<{
  content: Doc<'sessionContent'> | null
  contentDigest: string | null
  causalPrompt: { text: string, sourceDigest: string } | null
  priorExplanation: { text: string, sourceDigest: string } | null
  priorWorkedExample: { text: string, sourceDigest: string } | null
  instructionalCaseIds: string[]
}> {
  const content = await ctx.db.get(sessionContentId)
  if (
    !content
    || content.userId !== userId
    || content.blueprintRevisionId !== blueprintRevisionId
    || content.objectiveId !== objectiveId
    || (content.status !== 'published' && content.status !== 'superseded')
    || content.assessmentPurpose !== undefined
  ) {
    return {
      content: null,
      contentDigest: null,
      causalPrompt: null,
      priorExplanation: null,
      priorWorkedExample: null,
      instructionalCaseIds: [],
    }
  }

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q
      .eq('userId', userId)
      .eq('sessionContentId', content._id))
    .take(16)

  let causalPrompt: { text: string, sourceDigest: string } | null = null
  let priorExplanation: { text: string, sourceDigest: string } | null = null
  let priorWorkedExample: { text: string, sourceDigest: string } | null = null
  const instructionalCaseIds: string[] = []

  for (const block of blocks) {
    if (block.caseAlias) instructionalCaseIds.push(block.caseAlias)
    const text = block.content?.trim()
    if (!text) continue
    if (
      includeCausalPrompt
      && !causalPrompt
      && (block.kind === 'independent_application' || block.kind === 'transfer_challenge' || block.surfaceRole === 'independent_application_prompt')
    ) {
      causalPrompt = { text, sourceDigest: sha256LearnDigest(text) }
    }
    if (!priorExplanation && (block.kind === 'explanation' || block.surfaceRole === 'explanation_body')) {
      priorExplanation = { text, sourceDigest: sha256LearnDigest(text) }
    }
    if (!priorWorkedExample && (block.kind === 'worked_example' || block.surfaceRole === 'worked_example_body')) {
      priorWorkedExample = { text, sourceDigest: sha256LearnDigest(text) }
    }
  }

  return {
    content,
    contentDigest: computeLearnerBriefContentDigest(content),
    causalPrompt,
    priorExplanation,
    priorWorkedExample,
    instructionalCaseIds,
  }
}

type ResolvedRemediationContext =
  | {
    ok: true
    basisAttempt: Doc<'masteryAttempts'>
    basisSubmission: Doc<'learnResponses'> | null
    priorContent: Doc<'sessionContent'> | null
    priorContentDigest: string | null
    isMeasurementBasis: boolean
    basisIsV2Provenance: boolean
    remediationInput: NonNullable<BuildLearnerBriefInput['remediation']>
    causalCase: { caseId: string, digest: string, exposedAt: number, usageClass: 'instructional' } | null
  }
  | {
    ok: false
    errorCode: 'remediation_context_unavailable' | 'stale_brief_input'
    message: string
  }

async function resolveRemediationContextForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studySession: Doc<'studySessions'>
    primaryObjective: Doc<'learnObjectives'>
    primaryMasteryRecord: Doc<'masteryRecords'> | null
    explicitBasisAttemptId?: Id<'masteryAttempts'>
  },
): Promise<ResolvedRemediationContext> {
  const basisAttemptId = args.explicitBasisAttemptId
    ?? args.studySession.basisAttemptId
    ?? args.primaryMasteryRecord?.remediationAttemptId
    ?? args.primaryMasteryRecord?.remedialCause?.attemptId

  if (!basisAttemptId) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'No authoritative scored remedial basis attempt is pinned',
    }
  }

  const basisAttempt = await ctx.db.get(basisAttemptId)
  if (
    !basisAttempt
    || basisAttempt.userId !== userId
    || basisAttempt.objectiveId !== args.primaryObjective._id
    || (basisAttempt.blueprintRevisionId !== undefined && basisAttempt.blueprintRevisionId !== args.blueprintRevisionId)
  ) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis attempt is missing or outside scoped objective',
    }
  }

  if (typeof basisAttempt.serverScorePercent !== 'number') {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis attempt is not server-scored',
    }
  }

  if (
    (basisAttempt.masteryTransitionV2 !== undefined
      && !REMEDIATION_TRANSITION_V2_REASONS.has(basisAttempt.masteryTransitionV2.reason))
    || (basisAttempt.masteryTransitionReason !== undefined
      && !REMEDIATION_TRANSITION_V2_REASONS.has(basisAttempt.masteryTransitionReason))
  ) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Basis attempt transition preserved mastery or did not request remediation',
    }
  }

  // Check if a later unassisted qualifying outcome already resolved this failure.
  if (await hasLaterResolvingOutcomeForOwner(ctx, userId, args.blueprintRevisionId, args.primaryObjective._id, basisAttempt._id)) {
    return {
      ok: false,
      errorCode: 'stale_brief_input',
      message: 'Unstarted remediation is obsolete because a later qualifying pass resolved this objective',
    }
  }

  const basisSubmission = basisAttempt.submissionId ? await ctx.db.get(basisAttempt.submissionId) : null
  if (basisSubmission) {
    if (
      basisSubmission.userId !== userId
      || basisSubmission.scopeKind !== 'v2'
      || basisSubmission.learningVoidId !== args.learningVoidId
      || basisSubmission.blueprintRevisionId !== args.blueprintRevisionId
      || basisSubmission.objectiveId !== args.primaryObjective._id
      || effectiveResponseValidityStatus(basisSubmission) !== 'valid'
      || basisSubmission.evidenceStatus !== 'available'
      || basisSubmission.invalidatedAt !== undefined
    ) {
      return {
        ok: false,
        errorCode: 'remediation_context_unavailable',
        message: 'Remedial basis submission is invalid, foreign, invalidated, or unavailable',
      }
    }
  }
  else if (basisAttempt.submissionId !== undefined) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis submission is missing',
    }
  }

  const basisOpportunityId = basisSubmission && 'assessmentOpportunityId' in basisSubmission
    ? basisSubmission.assessmentOpportunityId
    : basisAttempt.assessmentOpportunityId
  const basisOpportunity = basisOpportunityId ? await ctx.db.get(basisOpportunityId) : null
  if (basisOpportunityId) {
    if (
      !basisOpportunity
      || basisOpportunity.userId !== userId
      || basisOpportunity.learningVoidId !== args.learningVoidId
      || basisOpportunity.blueprintRevisionId !== args.blueprintRevisionId
      || basisOpportunity.objectiveId !== args.primaryObjective._id
    ) {
      return {
        ok: false,
        errorCode: 'remediation_context_unavailable',
        message: 'Remedial basis opportunity is missing, foreign, or outside scoped objective',
      }
    }
    if (basisOpportunity.phase !== 'scored_fail') {
      return {
        ok: false,
        errorCode: 'remediation_context_unavailable',
        message: 'Remedial basis opportunity does not have a valid scored failure outcome',
      }
    }
  }

  // Detect reserved Measurement Item origin through the single unified detector.
  const { isMeasurement: isMeasurementBasis, caseRow: basisCase } = await isMeasurementBoundAttemptOrOpportunity(
    ctx,
    userId,
    {
      attempt: basisAttempt,
      submission: basisSubmission,
      opportunity: basisOpportunity,
    },
  )

  // Resolve structured remedial cause (typed remedialCause preferred, falling back to scored execution/attempt fields).
  const validatedExecution = await resolveAssociatedValidatedScoringExecution(
    ctx,
    userId,
    basisAttempt,
    basisSubmission,
  )

  const publicCriteriaOrder = getPublicObjectiveCriteriaOrder(args.primaryObjective)
  const storedCause = basisAttempt.remedialCause
    ?? (args.primaryMasteryRecord?.remedialCause?.attemptId === basisAttempt._id
      ? args.primaryMasteryRecord.remedialCause
      : undefined)

  const requestsRemediation = Boolean(
    storedCause
    || basisAttempt.masteryStateAfter === 'needs_review'
    || basisAttempt.serverScorePercent < LEARN_V2_MASTERY_THRESHOLD
    || basisAttempt.allEssentialCriteriaMet === false,
  )
  if (!requestsRemediation) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Basis attempt did not request remediation under the pinned transition policy',
    }
  }

  const rawCriterionResults = validatedExecution?.verdict?.criterionResults
    ?? parseCriterionOutcomesFromJson(basisAttempt.criterionResultsJson)
  const rawFailedKeys = storedCause?.failedCriterionKeys
    ?? rawCriterionResults.filter(c => !c.awarded).map(c => c.key)

  let rawTags: string[]
  if (storedCause?.misconceptionTags !== undefined) {
    rawTags = storedCause.misconceptionTags
  }
  else if (validatedExecution?.verdict?.misconceptionTags !== undefined) {
    rawTags = validatedExecution.verdict.misconceptionTags
  }
  else if (basisAttempt.misconceptionTagsJson !== undefined) {
    const parsedTags = parseStringArrayJson(basisAttempt.misconceptionTagsJson)
    if (parsedTags === null) {
      return {
        ok: false,
        errorCode: 'remediation_context_unavailable',
        message: 'Remedial basis contains malformed misconceptionTagsJson',
      }
    }
    rawTags = parsedTags
  }
  else {
    rawTags = []
  }

  // Reject unknown taxonomy versions or tags outside the allowlist.
  const taxonomyVersion = basisAttempt.misconceptionTaxonomyVersion ?? ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION
  if (taxonomyVersion !== ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis uses an unsupported misconception taxonomy version',
    }
  }
  if (rawTags.some(tag => !ALLOWED_MISCONCEPTION_TAG_SET.has(tag))) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis contains an unrecognized misconception tag',
    }
  }

  // Reject inconsistent assessment contract provenance across attempt, submission, opportunity, and execution.
  if (hasInconsistentRowContractProvenance(basisAttempt, basisSubmission, basisOpportunity, validatedExecution)) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis has inconsistent assessment contract provenance',
    }
  }

  // For measurement bases or structured v1/v2 contracts (including historical v2 rows after v2->v1
  // contract drift), never expose private criterion keys.
  const isCurrentV2Contract = isV2AssessmentContract(args.primaryObjective)
  const objectiveHasPrivateCriteria = hasPrivateCriteria(args.primaryObjective)
  const basisIsV2Provenance = hasV2RowProvenance(basisAttempt, basisSubmission, basisOpportunity, validatedExecution)
  const publicCriteriaSet = new Set(publicCriteriaOrder)
  const safeFailedCriterionKeys = (basisIsV2Provenance && !isCurrentV2Contract)
    ? []
    : objectiveHasPrivateCriteria || isMeasurementBasis
      ? [...new Set(rawFailedKeys)].filter(key => publicCriteriaSet.has(key))
      : [...new Set(rawFailedKeys)].filter(key => CRITERION_KEY_PATTERN.test(key))
  const uniqueTags = [...new Set(rawTags)]

  if (safeFailedCriterionKeys.length === 0 && uniqueTags.length === 0) {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'No safe capability-level failed criterion or allowlisted error tag is available',
    }
  }

  if (!storedCause && basisSubmission && basisSubmission.assistanceSnapshot.state === 'unknown') {
    return {
      ok: false,
      errorCode: 'remediation_context_unavailable',
      message: 'Remedial basis Phase C submission has unknown assistance without an authoritative remedial cause',
    }
  }
  const assisted = storedCause
    ? storedCause.assisted
    : basisSubmission
      ? basisSubmission.assistanceSnapshot.state === 'assisted'
      : Boolean(basisAttempt.usedHint || basisAttempt.usedReveal)
  const inferredKind: MasteryRemedialCause['kind'] = storedCause?.kind ?? (
    basisAttempt.kind === 'calibration'
      ? 'calibration_nonqualifying'
      : basisAttempt.kind === 'retained_transfer' || basisAttempt.kind === 'measurement_delayed'
        ? (assisted ? 'assisted_application_failure' : 'eligible_delayed_failure')
        : (assisted ? 'assisted_application_failure' : 'unassisted_application_failure')
  )

  // Keep the remedial signal using deterministic server-issued opaque IDs without
  // exposing private v2 criterion keys, descriptions, weights, or positional indices.
  const privateV2Contract = hasPrivateCriteria(args.primaryObjective)
    ? args.primaryObjective.assessmentContract
    : null
  const privateV2ContractDigest = privateV2Contract ? sha256LearnDigest(privateV2Contract) : null
  const briefCriteria = privateV2ContractDigest
    ? publicCriteriaOrder.map(criterionKey => deriveOpaqueAssessmentCriterionId({
        objectiveId: String(args.primaryObjective._id),
        assessmentContractDigest: privateV2ContractDigest,
        criterionKey,
      }))
    : publicCriteriaOrder
  const remedialCause: MasteryRemedialCause = {
    version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
    kind: inferredKind,
    attemptId: basisAttempt._id,
    ...(basisOpportunity ? { assessmentOpportunityId: basisOpportunity._id } : {}),
    ...(basisSubmission ? { submissionId: basisSubmission._id } : {}),
    scorePercent: basisAttempt.serverScorePercent,
    assisted,
    failedCriterionKeys: safeFailedCriterionKeys.slice(0, 8).map(key =>
      briefCriteria[publicCriteriaOrder.indexOf(key)] ?? key),
    ...(uniqueTags.length > 0 ? { misconceptionTags: uniqueTags.slice(0, 8) } : {}),
    recordedAt: storedCause?.recordedAt ?? basisSubmission?.acceptedAt ?? basisAttempt.attemptedAt,
  }

  // Resolve prior instructional teaching pin & safe excerpts (NEVER from a Measurement Item).
  const storedPriorPin = basisAttempt.priorInstructionPin
    ?? args.primaryMasteryRecord?.priorInstructionPin
    ?? null
  const priorContentId = storedPriorPin?.sessionContentId
    ?? (!isMeasurementBasis ? basisAttempt.sessionContentId : undefined)

  let priorContent: Doc<'sessionContent'> | null = null
  let priorContentDigest: string | null = null
  let causalPrompt: { text: string, sourceDigest: string } | null = null
  let priorExplanation: { text: string, sourceDigest: string } | null = null
  let priorWorkedExample: { text: string, sourceDigest: string } | null = null

  if (priorContentId) {
    const prior = await readPriorInstructionalExcerpts(
      ctx,
      userId,
      priorContentId,
      args.blueprintRevisionId,
      args.primaryObjective._id,
      !isMeasurementBasis,
    )
    priorContent = prior.content
    priorContentDigest = prior.contentDigest
    causalPrompt = isMeasurementBasis ? null : prior.causalPrompt
    priorExplanation = prior.priorExplanation
    priorWorkedExample = prior.priorWorkedExample
  }

  // Canonical learner answer excerpt ONLY for authorized, unpurged, non-measurement instructional causes.
  let causalAnswer: { text: string, sourceDigest: string } | null = null
  if (!isMeasurementBasis && basisSubmission) {
    const canonicalBody = await retainedResponsePayload(ctx, userId, basisSubmission)
    if (canonicalBody) {
      const text = extractCanonicalResponseText(canonicalBody).trim()
      if (text) {
        causalAnswer = {
          text,
          sourceDigest: basisSubmission.payloadDigest,
        }
      }
    }
  }

  const effectivePriorPin: MasteryPriorInstructionPin | null = priorContent
    ? (storedPriorPin && storedPriorPin.sessionContentId === priorContent._id
        ? storedPriorPin
        : {
            version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
            studySessionId: priorContent.studySessionId,
            sessionContentId: priorContent._id,
            contentRevision: priorContent.revision,
            blueprintRevisionId: args.blueprintRevisionId,
            objectiveId: args.primaryObjective._id,
            ...(basisCase && !isMeasurementBasis && basisCase.usageClass === 'instructional'
              ? { applicationCaseRef: basisCase.caseKey }
              : {}),
            pinnedAt: priorContent.publishedAt ?? priorContent.createdAt,
          })
    : null

  const causalCase = !isMeasurementBasis && basisCase && basisCase.usageClass === 'instructional' && basisCase.reservedAt === undefined
    ? {
        caseId: basisCase.caseKey,
        digest: sha256LearnDigest({ caseKey: basisCase.caseKey, scenarioFingerprint: basisCase.scenarioFingerprint }),
        exposedAt: basisSubmission?.acceptedAt ?? basisAttempt.attemptedAt,
        usageClass: 'instructional' as const,
      }
    : null

  const scorerVersion = basisAttempt.scorerVersion
    ?? (validatedExecution?.scoringBinding.kind === 'model'
      ? validatedExecution.scoringBinding.scorerVersion
      : validatedExecution?.scoringBinding.engineVersion)
    ?? 'learn-v2.scorer.v1'

  return {
    ok: true,
    basisAttempt,
    basisSubmission,
    priorContent,
    priorContentDigest,
    isMeasurementBasis,
    basisIsV2Provenance,
    causalCase,
    remediationInput: {
      basisIdentity: basisSubmission ? String(basisSubmission._id) : String(basisAttempt._id),
      cause: remedialCause,
      pinnedRubricCriterionOrder: briefCriteria,
      taxonomyVersion,
      scorerVersion,
      priorInstructionPin: effectivePriorPin,
      priorContentDigest,
      priorTeachingMoveRef: priorContent?.generatorVersion ?? 'learn-v2.teaching-move.v1',
      isMeasurementBasis,
      criterionRevealsReservedSolution: false,
      excerpts: {
        causalAnswer,
        causalPrompt,
        priorExplanation,
        priorWorkedExample,
      },
    },
  }
}

async function readBriefObservationsForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    primaryObjective: Doc<'learnObjectives'>
    retrievalObjective: Doc<'learnObjectives'> | null
    basisAttempt: Doc<'masteryAttempts'> | null
    basisSubmission: Doc<'learnResponses'> | null
    basisIsMeasurement: boolean
  },
): Promise<{
  observations: BuildLearnerBriefInput['observations'][number][]
  observationSubmissionIds: Id<'learnResponses'>[]
  v2ProvenanceObservationIdentities: string[]
  windowLimitedHint: boolean
}> {
  const limitPerTarget = LEARN_V2_LEARNER_BRIEF_LIMITS.maxResponseMetadataInspectionPerTarget
  const primaryCriteriaOrder = getPublicObjectiveCriteriaOrder(args.primaryObjective)
  const retrievalCriteriaOrder = args.retrievalObjective ? getPublicObjectiveCriteriaOrder(args.retrievalObjective) : []

  const [primaryAttemptsRaw, retrievalAttemptsRaw, voidResponsesRaw] = await Promise.all([
    ctx.db.query('masteryAttempts')
      .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q
        .eq('userId', userId)
        .eq('blueprintRevisionId', args.blueprintRevisionId)
        .eq('objectiveId', args.primaryObjective._id))
      .order('desc')
      .take(limitPerTarget + 1),
    args.retrievalObjective && args.retrievalObjective._id !== args.primaryObjective._id
      ? ctx.db.query('masteryAttempts')
          .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q
            .eq('userId', userId)
            .eq('blueprintRevisionId', args.blueprintRevisionId)
            .eq('objectiveId', args.retrievalObjective!._id))
          .order('desc')
          .take(limitPerTarget + 1)
      : Promise.resolve([]),
    ctx.db.query('learnResponses')
      .withIndex('by_userId_and_learningVoidId', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId))
      .order('desc')
      .take(MAX_VOID_RESPONSES_SCAN + 1),
  ])

  const voidResponsesOverflow = voidResponsesRaw.length > MAX_VOID_RESPONSES_SCAN
  const voidResponses = voidResponsesOverflow ? voidResponsesRaw.slice(0, MAX_VOID_RESPONSES_SCAN) : voidResponsesRaw
  let windowLimitedHint = primaryAttemptsRaw.length > limitPerTarget
    || retrievalAttemptsRaw.length > limitPerTarget
    || voidResponsesOverflow
  const primaryAttempts = primaryAttemptsRaw.slice(0, limitPerTarget)
  const retrievalAttempts = retrievalAttemptsRaw.slice(0, limitPerTarget)

  const observations: BuildLearnerBriefInput['observations'][number][] = []
  const trackedSubmissionIds = new Set<Id<'learnResponses'>>()
  const v2ProvenanceObservationIds = new Set<string>()
  const basisIdentity = args.basisSubmission
    ? String(args.basisSubmission._id)
    : (args.basisAttempt ? String(args.basisAttempt._id) : null)

  const pushAttemptObservation = async (
    attempt: Doc<'masteryAttempts'>,
    targetRole: 'primary' | 'retrieval',
    criteriaOrder: readonly string[],
    isBasis: boolean,
    forceMeasurement = false,
    passedOpportunity?: Doc<'learnAssessmentOpportunities'> | null,
  ) => {
    const linkedResponse = attempt.submissionId ? await ctx.db.get(attempt.submissionId) : null
    const validLinked = linkedResponse
      && linkedResponse.userId === userId
      && linkedResponse.scopeKind === 'v2'
      && linkedResponse.blueprintRevisionId === args.blueprintRevisionId
      && linkedResponse.evidenceStatus === 'available'
      && linkedResponse.invalidatedAt === undefined
      ? linkedResponse
      : null
    if (attempt.submissionId !== undefined && !validLinked) {
      return
    }
    const linkedOpportunityId = validLinked && 'assessmentOpportunityId' in validLinked
      ? validLinked.assessmentOpportunityId
      : attempt.assessmentOpportunityId
    const linkedOpportunity = passedOpportunity !== undefined
      ? passedOpportunity
      : (linkedOpportunityId ? await ctx.db.get(linkedOpportunityId) : null)
    if (
      linkedOpportunityId !== undefined
      && (!linkedOpportunity
        || linkedOpportunity.userId !== userId
        || linkedOpportunity.learningVoidId !== args.learningVoidId
        || linkedOpportunity.blueprintRevisionId !== args.blueprintRevisionId)
    ) {
      return
    }
    const validatedExecution = await resolveAssociatedValidatedScoringExecution(ctx, userId, attempt, validLinked)
    if (hasInconsistentRowContractProvenance(attempt, validLinked, linkedOpportunity, validatedExecution)) {
      return
    }
    if (validLinked) trackedSubmissionIds.add(validLinked._id)

    const stage = mapAttemptKindToObservationStage(attempt.kind)
    const { isMeasurement: detectedMeasurement } = await isMeasurementBoundAttemptOrOpportunity(ctx, userId, {
      attempt,
      submission: validLinked,
      opportunity: linkedOpportunity,
    })
    const isMeasurement = Boolean(forceMeasurement) || detectedMeasurement
    const rawCriteria = parseCriterionOutcomesFromJson(attempt.criterionResultsJson)
    const targetObjective = targetRole === 'primary' ? args.primaryObjective : args.retrievalObjective
    const rowHasV2Provenance = hasV2RowProvenance(attempt, validLinked, linkedOpportunity, validatedExecution)
    const identity = validLinked ? String(validLinked._id) : String(attempt._id)
    if (rowHasV2Provenance) {
      v2ProvenanceObservationIds.add(identity)
    }
    const criterionOutcomes = hasPrivateCriteria(targetObjective) || rowHasV2Provenance
      ? []
      : filterAndOrderCriteria(rawCriteria, criteriaOrder, isMeasurement)
    const gradingStatus = typeof attempt.serverScorePercent === 'number' ? 'scored' as const : 'pending_score' as const
    const validityStatus = validLinked ? effectiveResponseValidityStatus(validLinked) : 'unknown' as const
    const assistanceAtSeal = validLinked
      ? validLinked.assistanceSnapshot.state
      : (attempt.usedHint === undefined || attempt.usedReveal === undefined
          ? 'unknown' as const
          : (attempt.usedHint || attempt.usedReveal ? 'assisted' as const : 'unassisted' as const))
    const confidence = validLinked?.confidence ?? attempt.confidence ?? null

    observations.push({
      identity,
      targetRole,
      isRemedialBasis: isBasis,
      isMeasurementObservation: isMeasurement,
      stage,
      acceptedAt: validLinked?.acceptedAt ?? attempt.attemptedAt,
      gradingStatus,
      validityStatus,
      assistanceAtSeal,
      criterionOutcomes,
      confidence,
    })
  }

  // Always include the explicit causal basis directly even if older than the newest 8 rows or 30-day window.
  if (args.basisAttempt) {
    await pushAttemptObservation(args.basisAttempt, 'primary', primaryCriteriaOrder, true, args.basisIsMeasurement)
  }
  for (const attempt of primaryAttempts) {
    const id = attempt.submissionId ? String(attempt.submissionId) : String(attempt._id)
    const isBasis = basisIdentity === id
    await pushAttemptObservation(attempt, 'primary', primaryCriteriaOrder, isBasis, isBasis && args.basisIsMeasurement)
  }
  for (const attempt of retrievalAttempts) {
    await pushAttemptObservation(attempt, 'retrieval', retrievalCriteriaOrder, false)
  }

  // Inspect at most 8 newest response metadata rows per target from canonical learnResponses
  // (capturing ungraded formative slots and pending_score assessment submissions).
  let primaryResponseCount = 0
  let retrievalResponseCount = 0
  for (const response of voidResponses) {
    if (
      response.scopeKind !== 'v2'
      || response.blueprintRevisionId !== args.blueprintRevisionId
      || response.evidenceStatus !== 'available'
      || response.invalidatedAt !== undefined
    ) {
      continue
    }

    if ('responseSlotId' in response) {
      const slot = await ctx.db.get(response.responseSlotId)
      if (!slot || slot.userId !== userId || slot.scopeKind !== 'v2' || slot.stage === 'diagnostic') continue
      const effectiveObjectiveId = slot.targetObjectiveId ?? response.objectiveId
      const isSameObjectiveRetrievalSlot = Boolean(
        args.retrievalObjective
        && args.retrievalObjective._id === args.primaryObjective._id
        && effectiveObjectiveId === args.primaryObjective._id
        && (slot.stage === 'retrieval' || slot.targetRole === 'prior_objective'),
      )

      let targetRole: 'primary' | 'retrieval'
      if (isSameObjectiveRetrievalSlot) {
        if (retrievalResponseCount >= limitPerTarget) {
          windowLimitedHint = true
          continue
        }
        retrievalResponseCount++
        targetRole = 'retrieval'
      }
      else if (args.retrievalObjective && args.retrievalObjective._id !== args.primaryObjective._id && effectiveObjectiveId === args.retrievalObjective._id) {
        if (retrievalResponseCount >= limitPerTarget) {
          windowLimitedHint = true
          continue
        }
        retrievalResponseCount++
        targetRole = 'retrieval'
      }
      else if (effectiveObjectiveId === args.primaryObjective._id) {
        if (primaryResponseCount >= limitPerTarget) {
          windowLimitedHint = true
          continue
        }
        primaryResponseCount++
        targetRole = 'primary'
      }
      else {
        continue
      }

      trackedSubmissionIds.add(response._id)
      observations.push({
        identity: String(response._id),
        targetRole,
        isRemedialBasis: false,
        stage: slot.stage,
        acceptedAt: response.acceptedAt,
        gradingStatus: 'ungraded_formative',
        validityStatus: effectiveResponseValidityStatus(response),
        assistanceAtSeal: response.assistanceSnapshot.state,
        criterionOutcomes: [],
        confidence: response.confidence ?? null,
      })
    }
    else {
      const opp = await ctx.db.get(response.assessmentOpportunityId)
      if (!opp || opp.userId !== userId) continue
      let targetRole: 'primary' | 'retrieval'
      let criteriaOrder: readonly string[]
      if (response.objectiveId === args.primaryObjective._id) {
        if (primaryResponseCount >= limitPerTarget) {
          windowLimitedHint = true
          continue
        }
        primaryResponseCount++
        targetRole = 'primary'
        criteriaOrder = primaryCriteriaOrder
      }
      else if (args.retrievalObjective && response.objectiveId === args.retrievalObjective._id) {
        if (retrievalResponseCount >= limitPerTarget) {
          windowLimitedHint = true
          continue
        }
        retrievalResponseCount++
        targetRole = 'retrieval'
        criteriaOrder = retrievalCriteriaOrder
      }
      else {
        continue
      }

      const attempt = opp.authoritativeAttemptId
        ? await ctx.db.get(opp.authoritativeAttemptId)
        : await ctx.db.query('masteryAttempts')
            .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id))
            .first()
      const ownedAttempt = attempt && attempt.userId === userId ? attempt : null
      const validatedExecution = await resolveAssociatedValidatedScoringExecution(ctx, userId, ownedAttempt, response)
      if (hasInconsistentRowContractProvenance(ownedAttempt, response, opp, validatedExecution)) {
        continue
      }
      trackedSubmissionIds.add(response._id)
      const stage = mapOpportunityPurposeToObservationStage(opp.purpose.kind)
      const { isMeasurement } = await isMeasurementBoundAttemptOrOpportunity(ctx, userId, {
        attempt: ownedAttempt,
        submission: response,
        opportunity: opp,
      })
      const isBasis = basisIdentity === String(response._id)
      if (ownedAttempt) {
        await pushAttemptObservation(ownedAttempt, targetRole, criteriaOrder, isBasis, isMeasurement || (isBasis && args.basisIsMeasurement), opp)
        continue
      }
      observations.push({
        identity: String(response._id),
        targetRole,
        isRemedialBasis: isBasis,
        isMeasurementObservation: isMeasurement || (isBasis && args.basisIsMeasurement),
        stage,
        acceptedAt: response.acceptedAt,
        gradingStatus: 'pending_score',
        validityStatus: effectiveResponseValidityStatus(response),
        assistanceAtSeal: response.assistanceSnapshot.state,
        criterionOutcomes: [],
        confidence: response.confidence ?? null,
      })
    }
  }

  return {
    observations,
    observationSubmissionIds: [...trackedSubmissionIds].sort((a, b) => binaryIdCompare(String(a), String(b))),
    v2ProvenanceObservationIdentities: [...v2ProvenanceObservationIds].sort(binaryIdCompare),
    windowLimitedHint,
  }
}

async function readInstructionalCaseHistoryForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    causalCase: { caseId: string, digest: string, exposedAt: number, usageClass: 'instructional' } | null
  },
): Promise<NonNullable<BuildLearnerBriefInput['caseHistory']>[number][]> {
  const history: NonNullable<BuildLearnerBriefInput['caseHistory']>[number][] = []
  if (args.causalCase) {
    history.push({
      caseId: args.causalCase.caseId,
      digest: args.causalCase.digest,
      role: 'causal_failed',
      exposedAt: args.causalCase.exposedAt,
      usageClass: 'instructional',
    })
  }

  // Read bounded admitted exposures (granted, acknowledged, known) in this Void and resolve
  // only deduplicated strictly instructional (non-reserved) cases sorted by serverTime desc, _id asc.
  const [grantedExposures, ackExposures, knownExposures] = await Promise.all([
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'granted'))
      .order('desc')
      .take(24),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'acknowledged'))
      .order('desc')
      .take(24),
    ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_learningVoidId_and_status', q => q
        .eq('userId', userId)
        .eq('learningVoidId', args.learningVoidId)
        .eq('status', 'known'))
      .order('desc')
      .take(24),
  ])

  const exposures = [...grantedExposures, ...ackExposures, ...knownExposures]
    .filter(exp =>
      exp.blueprintRevisionId === args.blueprintRevisionId
      && exp.policyVersion !== 'learn-v2.personal-export.v1'
      && (exp.purpose === 'teaching' || exp.purpose === 'practice')
      && exp.caseId !== undefined,
    )
    .sort((a, b) => b.serverTime - a.serverTime || binaryIdCompare(String(a._id), String(b._id)))

  const seenCaseKeys = new Set<string>(args.causalCase ? [args.causalCase.caseId] : [])
  let addedInstructional = 0
  for (const exp of exposures) {
    if (addedInstructional >= LEARN_V2_LEARNER_BRIEF_LIMITS.maxRecentInstructionalCases) break
    const caseRow = await ctx.db.get(exp.caseId!)
    if (
      !caseRow
      || caseRow.userId !== userId
      || caseRow.usageClass !== 'instructional'
      || caseRow.reservedAt !== undefined
      || seenCaseKeys.has(caseRow.caseKey)
    ) {
      continue
    }
    seenCaseKeys.add(caseRow.caseKey)
    history.push({
      caseId: caseRow.caseKey,
      digest: sha256LearnDigest({ caseKey: caseRow.caseKey, scenarioFingerprint: caseRow.scenarioFingerprint }),
      role: 'recent_instructional',
      exposedAt: exp.serverTime,
      usageClass: 'instructional',
    })
    addedInstructional++
  }

  return history
}

export type AssembleLearnerBriefArgs = {
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  generationJobId?: Id<'learnJobs'>
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  basisAttemptId?: Id<'masteryAttempts'>
  originatingThreadId?: Id<'learningThreads'>
  originatingActivityId?: Id<'learningThreadActivities'>
  asOfUtcMs: number
  generatorVersion: string
  schemaVersion: string
  promptVersion: string
  verifierVersion: string
  providerModel: string
  teachingEpochPin?: LearnTeachingExecutionRef
  maxBriefUtf8Bytes?: number
  maxModelContextUtf8Bytes?: number
  maxRequestBytes?: number
  skipModelContext?: boolean
  pinnedModelContextOverflow?: boolean
  now?: number
}

export type AssembleLearnerBriefResult =
  | {
    status: 'failed'
    reasonCode: LearnV2GenerationFailureReason
    message: string
  }
  | {
    status: 'assembled'
    built: Extract<BuildLearnerBriefResult, { ok: true }>
    snapshotInput: RecordLearnerBriefSnapshotInput
    primarySources: AuthorizedObjectiveSource[]
    retrievalSources: AuthorizedObjectiveSource[]
    assessmentContract: LearnGenerationProviderPayload['assessmentContract']
    retrievalResolution: ResolvedRetrievalTargetForOwner
    v2ProvenanceObservationIdentities: string[]
    hasHistoricalV2RemediationBasis: boolean
  }

function buildPublicAssessmentContract(
  objective: Doc<'learnObjectives'>,
): LearnGenerationProviderPayload['assessmentContract'] | null {
  const rubric = objective.assessmentContract
  if (!rubric || typeof rubric === 'string' || !isLearnV2StructuredAssessmentContract(rubric)) return null
  const { version, kind, responseFormat } = rubric
  if (version === LEARN_V2_ASSESSMENT_V2_VERSION) {
    return { version, kind, responseFormat, instructions: GENERATION_RESPONSE_INSTRUCTIONS[responseFormat] }
  }
  const criteriaKeys = rubric.criteria.map(c => c.key).slice(0, 8)
  if (criteriaKeys.length === 0) return null
  return { version, kind, responseFormat, instructions: GENERATION_RESPONSE_INSTRUCTIONS[responseFormat] }
}

/**
 * Full bounded owner-scoped assembly of a Learner Brief and its strictly non-prose
 * snapshot + dependency manifest from authoritative Convex tables.
 */
export async function assembleLearnerBriefForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: AssembleLearnerBriefArgs,
): Promise<AssembleLearnerBriefResult> {
  const now = args.now ?? args.asOfUtcMs
  const learningVoid = await requireOwnedVoid(ctx, userId, args.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    userId,
    learningVoid._id,
    args.blueprintRevisionId,
    'Learner Brief assembly',
  )
  const studyPlanRevision = await requireScopedStudyPlanRevision(
    ctx,
    userId,
    learningVoid._id,
    args.studyPlanRevisionId,
    blueprintRevision._id,
    'Learner Brief assembly',
  )
  const studySession = await getLearnSession(ctx, args.studySessionId)
  if (!studySession || studySession.userId !== userId || studySession.studyPlanRevisionId !== studyPlanRevision._id) {
    throw new Error('Learner Brief assembly study session does not belong to the scoped study plan revision')
  }
  const primaryObjective = await ctx.db.get(studySession.primaryObjectiveId)
  if (
    !primaryObjective
    || primaryObjective.userId !== userId
    || primaryObjective.blueprintRevisionId !== blueprintRevision._id
  ) {
    throw new Error('Learner Brief assembly primary objective does not belong to the scoped blueprint revision')
  }

  // Verify live authority state before assembly so freeze never persists an immediately-stale Brief or retrieval link.
  if (!await isBriefAuthorityLiveForOwner(ctx, userId, {
    learningVoid,
    blueprintRevision,
    studyPlanRevision,
    studySession,
  })) {
    return {
      status: 'failed',
      reasonCode: 'stale_brief_input',
      message: 'Scoped Learning Void, blueprint, study plan, or session authority is not active',
    }
  }

  const assessmentContract = buildPublicAssessmentContract(primaryObjective)
  if (!assessmentContract) {
    return {
      status: 'failed',
      reasonCode: 'candidate_invalid',
      message: 'Primary objective is missing a structured assessment contract',
    }
  }

  // Validate single pinned originating thread & optional activity (never pick latest thread sharing Void/folder).
  let originatingThread: Doc<'learningThreads'> | null = null
  let originatingActivity: Doc<'learningThreadActivities'> | null = null
  let activePreferences: Doc<'learningThreadPreferences'>[] = []
  if (args.originatingThreadId) {
    const thread = await ctx.db.get(args.originatingThreadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || thread.lifecycle === 'ended' || thread.lifecycle === 'rollback') {
      throw new Error('Learner Brief originating thread is not owned or not live')
    }
    if (thread.learningVoidId && thread.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief originating thread does not belong to the scoped Learning Void')
    }
    originatingThread = thread
    const rawPrefs = await ctx.db.query('learningThreadPreferences')
      .withIndex('by_userId_and_threadId_and_key', q => q.eq('userId', userId).eq('threadId', thread._id))
      .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences + 1)
    activePreferences = rawPrefs
      .filter(pref => pref.state === 'active' && pref.value !== null && pref.value.trim().length > 0 && PREFERENCE_KEY_SET.has(pref.key))
      .slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences)
  }
  if (args.originatingActivityId) {
    if (!originatingThread) {
      throw new Error('Learner Brief originatingActivityId requires a pinned originatingThreadId')
    }
    const activity = await ctx.db.get(args.originatingActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== originatingThread._id) {
      throw new Error('Learner Brief originating activity does not belong to the scoped originating thread')
    }
    originatingActivity = activity
  }

  // Resolve target-specific sources & retrieval target via bounded prior-delivery algorithm.
  const retrievalResolution = await resolveRetrievalTargetForOwner(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    studyPlanRevisionId: studyPlanRevision._id,
    studySessionId: studySession._id,
  })
  if (retrievalResolution.primarySourcesOverflow || retrievalResolution.retrievalSourcesOverflow) {
    return {
      status: 'failed',
      reasonCode: 'generation_input_too_large',
      message: 'Objective authorized sources exceed 64 ceiling',
    }
  }
  if (retrievalResolution.primarySources.length === 0) {
    return {
      status: 'failed',
      reasonCode: 'source_unavailable',
      message: 'Primary objective has no live authorized source support',
    }
  }
  if (retrievalResolution.selection.status === 'retrieval_evidence_unavailable') {
    return {
      status: 'failed',
      reasonCode: 'retrieval_evidence_unavailable',
      message: `Retrieval target evidence unavailable (${retrievalResolution.selection.reasonCode})`,
    }
  }

  const retrievalObjectiveId = retrievalResolution.selection.status === 'selected'
    ? ctx.db.normalizeId('learnObjectives', retrievalResolution.selection.objectiveId) ?? undefined
    : undefined
  const retrievalObjective = retrievalObjectiveId ? await ctx.db.get(retrievalObjectiveId) : null
  const retrievalPriorExposureId = retrievalResolution.selection.status === 'selected'
    ? ctx.db.normalizeId('learnAssessmentExposures', retrievalResolution.selection.priorDeliveryExposureId) ?? undefined
    : undefined

  // Prerequisites & readiness summary.
  const prereqSummary = await readBriefPrerequisiteSummaryForOwner(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    studySessionId: studySession._id,
    primaryObjectiveId: primaryObjective._id,
    expectedTeachingExecutionRef: studySession.teachingExecutionRef,
  })
  if (prereqSummary.objectivesOverflow || prereqSummary.edgesOverflow) {
    return {
      status: 'failed',
      reasonCode: 'generation_input_too_large',
      message: 'Blueprint prerequisite graph exceeds bounded objective/edge ceilings',
    }
  }

  // Primary mastery record & calibration workload proof.
  const primaryMasteryRecord = (await getScopedMasteryRecord(ctx, userId, blueprintRevision._id, primaryObjective._id)).record
  const workloadRes = await readBriefCalibrationWorkloadForOwner(ctx, userId, {
    blueprintRevision,
    studyPlanRevision,
    studySession,
    primaryObjective,
    primaryMasteryRecord,
    primarySourcesAvailable: retrievalResolution.primarySources.length > 0,
    asOfUtcMs: args.asOfUtcMs,
    purpose: args.purpose,
  })

  // Scored authoritative remedial cause (when purpose === 'remediation').
  let remediationRes: Extract<ResolvedRemediationContext, { ok: true }> | null = null
  if (args.purpose === 'remediation') {
    const resolved = await resolveRemediationContextForOwner(ctx, userId, {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprintRevision._id,
      studySession,
      primaryObjective,
      primaryMasteryRecord,
      explicitBasisAttemptId: args.basisAttemptId,
    })
    if (!resolved.ok) {
      return {
        status: 'failed',
        reasonCode: resolved.errorCode,
        message: resolved.message,
      }
    }
    remediationRes = resolved
  }

  // Bounded observations (max 8 inspected per target + direct causal basis outside window).
  const observationRes = await readBriefObservationsForOwner(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    primaryObjective,
    retrievalObjective,
    basisAttempt: remediationRes?.basisAttempt ?? null,
    basisSubmission: remediationRes?.basisSubmission ?? null,
    basisIsMeasurement: remediationRes?.isMeasurementBasis ?? false,
  })

  // Bounded instructional-only case history (reserved measurement cases strictly excluded).
  const caseHistory = await readInstructionalCaseHistoryForOwner(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    causalCase: remediationRes?.causalCase ?? null,
  })

  // Combine unique authorized source snapshot IDs across primary + retrieval targets.
  const combinedSourceMap = new Map<string, AuthorizedObjectiveSource>()
  for (const s of [...retrievalResolution.primarySources, ...retrievalResolution.retrievalSources]) {
    combinedSourceMap.set(String(s.snapshot._id), s)
  }
  if (combinedSourceMap.size > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources) {
    return {
      status: 'failed',
      reasonCode: 'generation_input_too_large',
      message: 'Combined primary and retrieval sources exceed 64 ceiling',
    }
  }
  const allSourceSnapshotIds = [...combinedSourceMap.keys()].sort(binaryIdCompare)

  const briefRetrievalTarget: BuildLearnerBriefInput['retrievalTarget'] = retrievalResolution.selection.status === 'selected'
    ? {
        status: 'selected',
        selectionMode: retrievalResolution.selection.selectionMode,
        objectiveId: retrievalResolution.selection.objectiveId,
        title: retrievalResolution.selection.title,
        capability: retrievalResolution.selection.capability,
        depth: retrievalResolution.selection.depth,
        priorDeliveryExposureId: retrievalResolution.selection.priorDeliveryExposureId,
        priorDeliveredAt: retrievalResolution.selection.priorDeliveredAt,
        sourceSnapshotIds: retrievalResolution.selection.sourceSnapshotIds,
      }
    : retrievalResolution.selection.status === 'not_applicable_no_prior_teaching'
      ? { status: 'not_applicable_no_prior_teaching' }
      : { status: 'retrieval_target_unknown', reasonCode: retrievalResolution.selection.reasonCode }

  // Optional Phase E Learner Brief model context (zero DB reads when capability is off).
  const resolvedModelContext: ResolvedBriefModelContext = args.skipModelContext
    ? { active: false }
    : await resolveBriefModelContextForOwnerInTx(ctx, userId, {
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprintRevision._id,
        primaryObjectiveId: primaryObjective._id,
        ...(retrievalObjectiveId !== undefined ? { retrievalObjectiveId } : {}),
        ...(originatingThread ? { originatingThreadId: originatingThread._id } : {}),
        asOfUtcMs: args.asOfUtcMs,
        ...(args.teachingEpochPin ? { teachingEpochPin: args.teachingEpochPin } : {}),
      })

  const briefInput: BuildLearnerBriefInput = {
    asOfUtcMs: args.asOfUtcMs,
    purpose: args.purpose,
    followUpReason: args.followUpReason,
    workload: workloadRes.workload,
    goal: {
      desiredOutcome: blueprintRevision.desiredOutcome ?? null,
      voidTitle: learningVoid.title,
      mode: blueprintRevision.mode ?? 'unknown',
      desiredDepth: blueprintRevision.desiredDepth ?? 'unknown',
      primaryObjective: {
        objectiveId: String(primaryObjective._id),
        title: primaryObjective.title,
        capability: primaryObjective.capability ?? primaryObjective.title,
        depth: primaryObjective.depth ?? 'working',
      },
      originatingThread: originatingThread
        ? {
            threadId: String(originatingThread._id),
            threadRevision: originatingThread.revision,
            intent: originatingThread.intent,
            outcome: originatingThread.outcome ?? null,
          }
        : null,
    },
    prerequisites: prereqSummary.prerequisites,
    observations: observationRes.observations,
    windowLimitedHint: observationRes.windowLimitedHint,
    retrievalTarget: briefRetrievalTarget,
    remediation: remediationRes?.remediationInput ?? null,
    preferences: originatingThread
      ? {
          originatingThreadId: String(originatingThread._id),
          entries: activePreferences.map(pref => ({
            key: pref.key as LearnV2PreferenceKey,
            value: pref.value,
            state: pref.state,
            revision: pref.revision,
          })),
        }
      : null,
    caseHistory,
    allSourceSnapshotIds,
    ...(resolvedModelContext.active && resolvedModelContext.included
      ? { modelContext: resolvedModelContext.briefModelContextInput }
      : {}),
    ...(args.pinnedModelContextOverflow ? { pinnedModelContextOverflow: true } : {}),
  }

  let built = buildLearnerBrief(briefInput, {
    maxBriefUtf8Bytes: args.maxBriefUtf8Bytes,
    maxModelContextUtf8Bytes: args.maxModelContextUtf8Bytes,
  })
  if (!built.ok) {
    return {
      status: 'failed',
      reasonCode: built.errorCode,
      message: built.message,
    }
  }

  // Drop-first overflow against the 48,000-byte complete serialized request ceiling (#474 §6):
  // if the assembled Brief + authorized sources + assessment contract would exceed maxRequestBytes,
  // shed optional modelContext BEFORE freezing so snapshot.briefDigest matches the dispatched payload.
  if (built.brief.modelContext !== undefined) {
    const maxRequestBytes = args.maxRequestBytes ?? LEARN_V2_LEARNER_BRIEF_LIMITS.maxSerializedRequestBytes
    const buildProspectiveEntries = (sources: ReadonlyArray<AuthorizedObjectiveSource>) =>
      sources
        .map(src => ({
          alias: built.ok ? (built.sourceAliases[String(src.snapshot._id)] ?? '') : '',
          excerpt: src.storedExcerpt?.trim() ?? '',
          excerptDigest: src.excerptDigest,
        }))
        .sort((a, b) => binaryIdCompare(a.alias, b.alias))
    const prospectivePayload = {
      policyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      purpose: built.brief.purpose,
      workload: built.brief.workload.treatment,
      brief: built.brief,
      primarySources: buildProspectiveEntries(retrievalResolution.primarySources),
      retrievalSources: buildProspectiveEntries(retrievalResolution.retrievalSources),
      assessmentContract,
    }
    const prospectiveBytes = new TextEncoder().encode(canonicalLearnJson(prospectivePayload)).byteLength
    if (prospectiveBytes > maxRequestBytes) {
      const rebuiltWithoutModel = buildLearnerBrief(
        {
          ...briefInput,
          modelContext: undefined,
          pinnedModelContextOverflow: true,
        },
        {
          maxBriefUtf8Bytes: args.maxBriefUtf8Bytes,
          maxModelContextUtf8Bytes: args.maxModelContextUtf8Bytes,
        },
      )
      if (!rebuiltWithoutModel.ok) {
        return {
          status: 'failed',
          reasonCode: rebuiltWithoutModel.errorCode,
          message: rebuiltWithoutModel.message,
        }
      }
      built = rebuiltWithoutModel
    }
  }

  // Derive snapshot Model context metadata pins (omitted completely when Phase E brief context is inactive).
  const modelContextSnapshotMeta: Pick<
    RecordLearnerBriefSnapshotInput,
    'modelContextVersion' | 'modelContextDigest' | 'modelContextExpiryAt' | 'modelContextReasonCode' | 'modelContextPins'
  > = !resolvedModelContext.active
    ? {}
    : built.brief.modelContext !== undefined && resolvedModelContext.included
      ? {
          modelContextVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
          modelContextDigest: canonicalLearnBriefModelContextDigest(built.brief.modelContext),
          ...(resolvedModelContext.modelContextExpiryAt !== undefined
            ? { modelContextExpiryAt: resolvedModelContext.modelContextExpiryAt }
            : {}),
          modelContextReasonCode: 'included',
          modelContextPins: resolvedModelContext.modelContextPins,
        }
      : {
          modelContextVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
          modelContextReasonCode: resolvedModelContext.included
            ? 'byte_budget_overflow'
            : resolvedModelContext.reasonCode,
        }

  // Compute scoped history watermark & execution digest pins.
  const watermarkRes = await computeScopedHistoryWatermarkForOwner(ctx, userId, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    studyPlanRevisionId: studyPlanRevision._id,
    studySessionId: studySession._id,
    primaryObjectiveId: primaryObjective._id,
    retrievalObjectiveId,
    originatingThreadId: originatingThread?._id,
  })

  // Keep only the preferences that actually survived into built.brief (omitted/protected preferences are excluded).
  const includedPrefKeys = new Set(built.brief.preferences.entries.map(e => e.key))
  const preferencePins = activePreferences
    .filter(pref => includedPrefKeys.has(pref.key as LearnV2PreferenceKey))
    .sort((a, b) => binaryIdCompare(a.key, b.key))
    .map(pref => ({
      preferenceId: pref._id,
      key: pref.key as LearnV2PreferenceKey,
      revision: pref.revision,
      valueDigest: computeLearnerBriefPreferenceDigest(pref),
    }))

  const sourceSnapshotPins = allSourceSnapshotIds.map((id) => {
    const entry = combinedSourceMap.get(id)!
    return {
      sourceSnapshotId: entry.snapshot._id,
      sourceSnapshotRevision: entry.snapshot.revision,
      sourceRecordRevision: entry.snapshot.recordRevision ?? 1,
      excerptId: entry.excerpt._id,
      excerptDigest: entry.excerptDigest,
    }
  })

  const priorContentPins = remediationRes?.priorContent && remediationRes.priorContentDigest
    ? [{
        sessionContentId: remediationRes.priorContent._id,
        contentRevision: remediationRes.priorContent.revision,
        contentDigest: remediationRes.priorContentDigest,
      }]
    : []

  const toRangePin = (excerpt: LearnLearnerBrief['excerpts'][keyof LearnLearnerBrief['excerpts']]) =>
    excerpt
      ? {
          startCodeUnit: excerpt.startCodeUnit,
          endCodeUnit: excerpt.endCodeUnit,
          sourceDigest: excerpt.sourceDigest,
          truncated: excerpt.truncated,
        }
      : undefined

  const goalRange = built.brief.goal.desiredOutcome.status === 'explicit' && blueprintRevision.desiredOutcome?.trim()
    ? {
        startCodeUnit: 0,
        endCodeUnit: built.brief.goal.desiredOutcome.excerpt.length,
        sourceDigest: sha256LearnDigest(blueprintRevision.desiredOutcome.trim()),
        truncated: built.brief.goal.desiredOutcome.truncated,
      }
    : undefined

  const selectedIdentitySet = new Set(built.selectedObservationIdentities)
  const selectedObservationSubmissionIds = observationRes.observationSubmissionIds
    .filter(id => selectedIdentitySet.has(String(id)))
    .slice(0, LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxObservations)

  const selectedPins: Doc<'learnLearnerBriefSnapshots'>['selectedPins'] = {
    sourceSnapshotPins,
    observationSubmissionIds: selectedObservationSubmissionIds,
    priorContentPins,
    preferencePins,
    ...(built.brief.excerpts.causalAnswer ? { causalAnswerRange: toRangePin(built.brief.excerpts.causalAnswer) } : {}),
    ...(built.brief.excerpts.causalPrompt ? { causalPromptRange: toRangePin(built.brief.excerpts.causalPrompt) } : {}),
    ...(built.brief.excerpts.priorExplanation ? { priorExplanationRange: toRangePin(built.brief.excerpts.priorExplanation) } : {}),
    ...(built.brief.excerpts.priorWorkedExample ? { priorWorkedExampleRange: toRangePin(built.brief.excerpts.priorWorkedExample) } : {}),
    ...(goalRange ? { goalRange } : {}),
    omissions: built.brief.omissions.slice(0, LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxOmissions),
  }

  const snapshotInput = deriveFrozenBriefSnapshotInput(
    userId,
    built,
    {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprintRevision._id,
      studyPlanRevisionId: studyPlanRevision._id,
      studySessionId: studySession._id,
      primaryObjectiveId: primaryObjective._id,
      generationJobId: args.generationJobId,
      asOfUtcMs: args.asOfUtcMs,
      purpose: built.brief.purpose,
      followUpReason: built.brief.followUpReason,
      workload: built.brief.workload.treatment,
      effectiveScheduledMinutes: built.brief.workload.effectiveScheduledMinutes,
      calibrationProofAttemptId: workloadRes.calibrationProofAttemptId,
      calibrationPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      retrievalStatus: built.brief.retrievalTarget.status,
      retrievalObjectiveId,
      retrievalPriorExposureId,
      retrievalMarker: built.brief.retrievalTarget.status === 'not_applicable_no_prior_teaching'
        ? built.brief.retrievalTarget.marker
        : undefined,
      basisAttemptId: remediationRes?.basisAttempt._id,
      basisSubmissionId: remediationRes?.basisSubmission?._id,
      remediationRepairStrategy: built.brief.remediationDirective?.repairStrategy,
      staleContext: built.brief.remediationDirective?.staleContext ?? false,
      measurementContextWithheld: built.brief.remediationDirective?.measurementContextWithheld ?? false,
      originatingThreadId: originatingThread?._id,
      originatingThreadRevision: originatingThread?.revision,
      originatingActivityId: originatingActivity?._id,
      catalogRevision: watermarkRes.catalogRevision,
      historyCoverageWatermark: watermarkRes.historyCoverageWatermark,
      selectedPins,
      teachingEpochPin: args.teachingEpochPin,
      ...modelContextSnapshotMeta,
      now,
    },
    {
      sourceManifestDigest: sha256LearnDigest({
        primary: retrievalResolution.primarySources.map(s => ({ id: s.snapshot._id, rev: s.snapshot.recordRevision ?? 1, digest: s.excerptDigest })),
        retrieval: retrievalResolution.retrievalSources.map(s => ({ id: s.snapshot._id, rev: s.snapshot.recordRevision ?? 1, digest: s.excerptDigest })),
      }),
      primaryObjectiveDigest: sha256LearnDigest({
        id: primaryObjective._id,
        title: primaryObjective.title,
        capability: primaryObjective.capability ?? null,
        depth: primaryObjective.depth ?? 'working',
      }),
      retrievalObjectiveDigest: retrievalObjective
        ? sha256LearnDigest({
            id: retrievalObjective._id,
            title: retrievalObjective.title,
            capability: retrievalObjective.capability ?? null,
            depth: retrievalObjective.depth ?? 'working',
          })
        : null,
      assessmentContractDigest: sha256LearnDigest(primaryObjective.assessmentContract),
      voidRevision: learningVoid.revision,
      blueprintRecordRevision: blueprintRevision.recordRevision,
      planRecordRevision: studyPlanRevision.recordRevision ?? 1,
      sessionRevision: studySession.revision,
      responseVersionPinsDigest: sha256LearnDigest({
        observations: built.brief.recentObservations,
        basisAttemptId: remediationRes?.basisAttempt._id ?? null,
        basisSubmissionId: remediationRes?.basisSubmission?._id ?? null,
      }),
      readinessProofDigest: prereqSummary.readinessProofDigest,
      calibrationProofDigest: workloadRes.calibrationProofDigest,
      preferenceRevisionDigest: sha256LearnDigest(preferencePins),
      catalogRevision: watermarkRes.catalogRevision,
      historyCoverageWatermark: watermarkRes.historyCoverageWatermark,
      treatmentEpochDigest: args.teachingEpochPin?.digest ?? null,
      generatorVersion: args.generatorVersion,
      schemaVersion: args.schemaVersion,
      promptVersion: args.promptVersion,
      verifierVersion: args.verifierVersion,
      providerModel: args.providerModel,
    },
  )

  return {
    status: 'assembled',
    built,
    snapshotInput,
    primarySources: retrievalResolution.primarySources,
    retrievalSources: retrievalResolution.retrievalSources,
    assessmentContract,
    retrievalResolution,
    v2ProvenanceObservationIdentities: observationRes.v2ProvenanceObservationIdentities,
    hasHistoricalV2RemediationBasis: remediationRes?.basisIsV2Provenance ?? false,
  }
}

export type FreezeAssembledBriefResult =
  | {
    status: 'failed'
    reasonCode: LearnV2GenerationFailureReason
    message: string
  }
  | {
    status: 'frozen'
    briefSnapshotId: Id<'learnLearnerBriefSnapshots'>
    dependencyCount: number
    persistedRetrievalLinkId: Id<'studySessionRetrievalObjectives'> | null
    built: Extract<BuildLearnerBriefResult, { ok: true }>
    snapshotInput: RecordLearnerBriefSnapshotInput
    primarySources: AuthorizedObjectiveSource[]
    retrievalSources: AuthorizedObjectiveSource[]
    assessmentContract: LearnGenerationProviderPayload['assessmentContract']
  }

/**
 * Transactional owner-scoped freeze: persists the selected retrieval link (if absent
 * and a prior target was selected), assembles the bounded Brief, and freezes non-prose
 * snapshot + normalized reverse-invalidation dependencies once.
 */
export async function freezeAssembledLearnerBriefForOwner(
  ctx: MutationCtx,
  userId: string,
  args: AssembleLearnerBriefArgs,
): Promise<FreezeAssembledBriefResult> {
  // Pure read-only assembly first so failed freezes write ZERO studySessionRetrievalObjectives rows.
  const precheck = await assembleLearnerBriefForOwner(ctx, userId, args)
  if (precheck.status !== 'assembled') return precheck

  let persistedRetrievalLinkId = precheck.retrievalResolution.persistedLinkId
  let assembled = precheck
  if (precheck.retrievalResolution.selection.status === 'selected' && precheck.retrievalResolution.selection.shouldPersistLink) {
    const persistedRetrieval = await selectAndPersistRetrievalTargetForOwner(ctx, userId, {
      learningVoidId: args.learningVoidId,
      blueprintRevisionId: args.blueprintRevisionId,
      studyPlanRevisionId: args.studyPlanRevisionId,
      studySessionId: args.studySessionId,
    })
    persistedRetrievalLinkId = persistedRetrieval.persistedLinkId
    // Re-assemble after persisting the link so watermark and executionInputDigest pin the exact stored link.
    const postPersist = await assembleLearnerBriefForOwner(ctx, userId, args)
    if (postPersist.status !== 'assembled') return postPersist
    assembled = postPersist
  }

  const recorded = await recordLearnerBriefSnapshot(ctx, assembled.snapshotInput)
  return {
    status: 'frozen',
    briefSnapshotId: recorded.briefSnapshotId,
    dependencyCount: recorded.dependencyCount,
    persistedRetrievalLinkId,
    built: assembled.built,
    snapshotInput: assembled.snapshotInput,
    primarySources: assembled.primarySources,
    retrievalSources: assembled.retrievalSources,
    assessmentContract: assembled.assessmentContract,
  }
}

/**
 * Default-off Phase D gated entrypoint for selecting/persisting the retrieval target
 * and freezing a complete bounded Learner Brief for a generation job.
 */
export async function freezeLearnerBriefForSessionJob(
  ctx: MutationCtx,
  userId: string,
  args: AssembleLearnerBriefArgs & { flow: 'today' | 'canvas' },
): Promise<PhaseDTeachingUnavailable | FreezeAssembledBriefResult> {
  const gate = resolvePhaseDTeachingGate(args.flow)
  if (gate.status !== 'enabled') return gate
  return await freezeAssembledLearnerBriefForOwner(ctx, userId, args)
}

export type ReconstructFrozenBriefResult =
  | {
    status: 'stale'
    reasonCodes: string[]
    message: string
  }
  | {
    status: 'blocked'
    reasonCode: 'generation_input_too_large' | 'protected_payload_blocked' | 'retrieval_evidence_unavailable' | 'source_unavailable' | 'candidate_invalid'
    message: string
  }
  | {
    status: 'ready'
    brief: LearnLearnerBrief
    briefDigest: string
    payload: LearnGenerationProviderPayload
    envelope: LearnGenerationPromptEnvelope
    requestBytes: number
    providerRequestDigest: string
    totalSourceExcerptChars: number
  }

/**
 * Reconstructs ONLY exact permitted canonical text for a previously frozen Learner Brief
 * snapshot without ever rebuilding the Brief from new history. Asserts live authority,
 * catalogRevision, historyCoverageWatermark, non-obsolete remediation, intact dependencies,
 * exact canonical briefDigest match, and generation-specific payload admission.
 */
export async function reconstructFrozenLearnerBriefPayloadForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    briefSnapshotId: Id<'learnLearnerBriefSnapshots'>
    generatorVersion: string
    schemaVersion: string
    promptVersion: string
    verifierVersion: string
    providerModel: string
    nowUtcMs?: number
    transientFolderExcerpts?: {
      primary?: ReadonlyMap<string, string>
      retrieval?: ReadonlyMap<string, string>
    }
    maxBriefUtf8Bytes?: number
    maxRequestBytes?: number
  },
): Promise<ReconstructFrozenBriefResult> {
  const snapshot = await ctx.db.get(args.briefSnapshotId)
  if (!snapshot || snapshot.userId !== userId) {
    throw new Error('Learner Brief snapshot is not owned by the authenticated user')
  }

  // Step 1: Assert live authority, catalog revision, scoped history watermark, obsolete remediation & dependencies.
  const watermarkRes = await computeScopedHistoryWatermarkForOwner(ctx, userId, {
    learningVoidId: snapshot.learningVoidId,
    blueprintRevisionId: snapshot.blueprintRevisionId,
    studyPlanRevisionId: snapshot.studyPlanRevisionId,
    studySessionId: snapshot.studySessionId,
    primaryObjectiveId: snapshot.primaryObjectiveId,
    retrievalObjectiveId: snapshot.retrievalObjectiveId,
    originatingThreadId: snapshot.originatingThreadId,
  })
  const freshness = await assertLearnerBriefCurrent(ctx, userId, snapshot._id, {
    catalogRevision: watermarkRes.catalogRevision,
    historyCoverageWatermark: watermarkRes.historyCoverageWatermark,
    nowUtcMs: args.nowUtcMs ?? Date.now(),
  })
  if (freshness.status !== 'current') {
    return {
      status: 'stale',
      reasonCodes: freshness.reasonCodes,
      message: `Frozen Learner Brief is stale: ${freshness.reasonCodes.join(', ')}`,
    }
  }

  // Step 2: Re-verify every frozen excerpt range against canonical tables (never read prose copies from snapshots/jobs).
  if (snapshot.measurementContextWithheld) {
    if (snapshot.selectedPins.causalAnswerRange || snapshot.selectedPins.causalPromptRange) {
      return {
        status: 'stale',
        reasonCodes: ['snapshot_invalidated'],
        message: 'Measurement-withheld Brief snapshot cannot carry causal answer or prompt ranges',
      }
    }
  }

  if (snapshot.selectedPins.causalAnswerRange) {
    if (!snapshot.basisSubmissionId) {
      return {
        status: 'stale',
        reasonCodes: ['response_dependency_purged'],
        message: 'Causal answer range is missing its canonical basis submission reference',
      }
    }
    const basisResponse = await ctx.db.get(snapshot.basisSubmissionId)
    const canonicalBody = basisResponse ? await retainedResponsePayload(ctx, userId, basisResponse) : null
    if (!basisResponse || !canonicalBody || basisResponse.payloadDigest !== snapshot.selectedPins.causalAnswerRange.sourceDigest) {
      return {
        status: 'stale',
        reasonCodes: ['response_dependency_purged'],
        message: 'Canonical causal response body is unavailable or no longer matches frozen digest',
      }
    }
    const text = extractCanonicalResponseText(canonicalBody).trim()
    const range = snapshot.selectedPins.causalAnswerRange
    if (range.endCodeUnit > text.length || range.startCodeUnit < 0 || range.endCodeUnit <= range.startCodeUnit) {
      return {
        status: 'stale',
        reasonCodes: ['response_dependency_purged'],
        message: 'Canonical causal response text no longer matches frozen excerpt range',
      }
    }
  }

  if (snapshot.selectedPins.goalRange) {
    const bp = await ctx.db.get(snapshot.blueprintRevisionId)
    const desired = bp?.desiredOutcome?.trim() ?? ''
    if (!desired || sha256LearnDigest(desired) !== snapshot.selectedPins.goalRange.sourceDigest) {
      return {
        status: 'stale',
        reasonCodes: ['authority_changed'],
        message: 'Canonical Blueprint desiredOutcome no longer matches frozen goal digest',
      }
    }
  }

  if (
    snapshot.selectedPins.causalPromptRange
    || snapshot.selectedPins.priorExplanationRange
    || snapshot.selectedPins.priorWorkedExampleRange
  ) {
    const priorPin = snapshot.selectedPins.priorContentPins[0]
    if (!priorPin) {
      return {
        status: 'stale',
        reasonCodes: ['content_dependency_changed'],
        message: 'Prior lesson excerpt range is missing its pinned prior sessionContent dependency',
      }
    }
    const prior = await readPriorInstructionalExcerpts(
      ctx,
      userId,
      priorPin.sessionContentId,
      snapshot.blueprintRevisionId,
      snapshot.primaryObjectiveId,
      !snapshot.measurementContextWithheld,
    )
    if (!prior.content || prior.content.revision !== priorPin.contentRevision || prior.contentDigest !== priorPin.contentDigest) {
      return {
        status: 'stale',
        reasonCodes: ['content_dependency_changed'],
        message: 'Pinned prior sessionContent no longer matches frozen revision or digest',
      }
    }
    const verifyBlockRange = (
      range: { startCodeUnit: number, endCodeUnit: number, sourceDigest: string } | undefined,
      block: { text: string, sourceDigest: string } | null,
    ) => !range || (
      block !== null
      && block.sourceDigest === range.sourceDigest
      && range.startCodeUnit >= 0
      && range.endCodeUnit > range.startCodeUnit
      && range.endCodeUnit <= block.text.length
    )
    if (
      !verifyBlockRange(snapshot.selectedPins.causalPromptRange, prior.causalPrompt)
      || !verifyBlockRange(snapshot.selectedPins.priorExplanationRange, prior.priorExplanation)
      || !verifyBlockRange(snapshot.selectedPins.priorWorkedExampleRange, prior.priorWorkedExample)
    ) {
      return {
        status: 'stale',
        reasonCodes: ['content_dependency_changed'],
        message: 'Canonical prior lesson block text no longer matches frozen excerpt range or digest',
      }
    }
  }

  // Step 3: Reconstruct the Brief deterministically at the frozen asOfUtcMs and verify exact briefDigest match.
  const reconstructed = await assembleLearnerBriefForOwner(ctx, userId, {
    learningVoidId: snapshot.learningVoidId,
    blueprintRevisionId: snapshot.blueprintRevisionId,
    studyPlanRevisionId: snapshot.studyPlanRevisionId,
    studySessionId: snapshot.studySessionId,
    generationJobId: snapshot.generationJobId,
    purpose: snapshot.purpose,
    followUpReason: snapshot.followUpReason,
    basisAttemptId: snapshot.basisAttemptId,
    originatingThreadId: snapshot.originatingThreadId,
    originatingActivityId: snapshot.originatingActivityId,
    asOfUtcMs: snapshot.asOfUtcMs,
    generatorVersion: args.generatorVersion,
    schemaVersion: args.schemaVersion,
    promptVersion: args.promptVersion,
    verifierVersion: args.verifierVersion,
    providerModel: args.providerModel,
    teachingEpochPin: snapshot.teachingEpochPin,
    maxBriefUtf8Bytes: args.maxBriefUtf8Bytes,
    maxRequestBytes: args.maxRequestBytes,
    skipModelContext: snapshot.modelContextDigest === undefined,
    pinnedModelContextOverflow: snapshot.modelContextDigest === undefined
      && snapshot.modelContextReasonCode === 'byte_budget_overflow',
    now: snapshot.createdAt,
  })
  if (reconstructed.status !== 'assembled') {
    return {
      status: 'stale',
      reasonCodes: ['snapshot_invalidated'],
      message: `Unable to reconstruct frozen Brief: ${reconstructed.message}`,
    }
  }

  if (reconstructed.snapshotInput.modelContextDigest !== snapshot.modelContextDigest) {
    return {
      status: 'stale',
      reasonCodes: ['model_context_invalidated'],
      message: 'Reconstructed modelContextDigest does not match frozen snapshot',
    }
  }

  const reconstructedDigest = canonicalLearnerBriefDigest(reconstructed.built.brief)
  if (reconstructedDigest !== snapshot.briefDigest) {
    return {
      status: 'stale',
      reasonCodes: ['snapshot_invalidated'],
      message: 'Reconstructed canonical Learner Brief digest does not match frozen briefDigest',
    }
  }
  if (reconstructed.snapshotInput.executionInputDigest !== snapshot.executionInputDigest) {
    return {
      status: 'stale',
      reasonCodes: ['snapshot_invalidated'],
      message: 'Reconstructed executionInputDigest does not match frozen executionInputDigest',
    }
  }

  // Verify every pinned source snapshot is still exactly accounted for.
  const pinnedSourceMap = new Map(snapshot.selectedPins.sourceSnapshotPins.map(pin => [String(pin.sourceSnapshotId), pin]))
  const buildSourceEnvelope = (
    sources: ReadonlyArray<AuthorizedObjectiveSource>,
    folderMap: ReadonlyMap<string, string> | undefined,
    isRetrieval: boolean,
  ): { ok: true, entries: LearnGenerationProviderPayload['primarySources'] } | { ok: false, code: 'retrieval_evidence_unavailable' | 'source_unavailable', message: string } => {
    const entries: LearnGenerationProviderPayload['primarySources'] = []
    for (const src of sources) {
      const id = String(src.snapshot._id)
      const pin = pinnedSourceMap.get(id)
      if (!pin || pin.excerptDigest !== src.excerptDigest || pin.sourceRecordRevision !== (src.snapshot.recordRevision ?? 1)) {
        return {
          ok: false,
          code: isRetrieval ? 'retrieval_evidence_unavailable' : 'source_unavailable',
          message: `Source snapshot ${id} no longer matches frozen digest or revision`,
        }
      }
      const alias = reconstructed.built.sourceAliases[id]
      if (!alias) {
        return {
          ok: false,
          code: isRetrieval ? 'retrieval_evidence_unavailable' : 'source_unavailable',
          message: `Source snapshot ${id} is missing a deterministic alias`,
        }
      }
      const excerptText = src.storedExcerpt?.trim() || folderMap?.get(alias)?.trim() || ''
      if (!excerptText) {
        return {
          ok: false,
          code: isRetrieval ? 'retrieval_evidence_unavailable' : 'source_unavailable',
          message: `Missing authorized excerpt text for ${alias}`,
        }
      }
      entries.push({
        alias,
        excerpt: excerptText,
        excerptDigest: src.storedExcerpt ? src.excerptDigest : sha256LearnDigest(excerptText),
      })
    }
    return { ok: true, entries }
  }

  const primaryEnvelope = buildSourceEnvelope(reconstructed.primarySources, args.transientFolderExcerpts?.primary, false)
  if (!primaryEnvelope.ok) {
    return { status: 'blocked', reasonCode: primaryEnvelope.code, message: primaryEnvelope.message }
  }
  const retrievalEnvelope = buildSourceEnvelope(reconstructed.retrievalSources, args.transientFolderExcerpts?.retrieval, true)
  if (!retrievalEnvelope.ok) {
    return { status: 'blocked', reasonCode: retrievalEnvelope.code, message: retrievalEnvelope.message }
  }

  // Step 4: Validate generation-specific provider payload & construct untrusted-data envelope.
  const payloadDecision = buildLearnGenerationProviderPayload({
    brief: reconstructed.built.brief,
    primarySources: primaryEnvelope.entries,
    retrievalSources: retrievalEnvelope.entries,
    assessmentContract: reconstructed.assessmentContract,
  }, { maxRequestBytes: args.maxRequestBytes })

  if (!payloadDecision.allowed) {
    return {
      status: 'blocked',
      reasonCode: payloadDecision.code,
      message: payloadDecision.message,
    }
  }

  if (snapshot.providerRequestDigest !== undefined && payloadDecision.providerRequestDigest !== snapshot.providerRequestDigest) {
    return {
      status: 'stale',
      reasonCodes: ['source_dependency_changed'],
      message: 'Reconstructed providerRequestDigest does not match previously pinned providerRequestDigest',
    }
  }

  return {
    status: 'ready',
    brief: payloadDecision.payload.brief,
    briefDigest: canonicalLearnerBriefDigest(payloadDecision.payload.brief),
    payload: payloadDecision.payload,
    envelope: buildLearnGenerationPromptEnvelope(payloadDecision.payload),
    requestBytes: payloadDecision.requestBytes,
    providerRequestDigest: payloadDecision.providerRequestDigest,
    totalSourceExcerptChars: payloadDecision.totalSourceExcerptChars,
  }
}

/**
 * Pins the final serialized `providerRequestDigest` on a current frozen Brief snapshot
 * (and its generation job, if present) immediately before provider dispatch, after
 * verifying the snapshot is still fresh.
 */
export async function pinBriefProviderRequestDigestForOwner(
  ctx: MutationCtx,
  userId: string,
  args: {
    briefSnapshotId: Id<'learnLearnerBriefSnapshots'>
    providerRequestDigest: string
    providerRequestBytes?: number
    now?: number
    nowUtcMs?: number
  },
): Promise<{ status: 'pinned', providerRequestDigest: string } | { status: 'stale', reasonCodes: string[] }> {
  if (!SHA256_DIGEST_PATTERN.test(args.providerRequestDigest)) {
    throw new Error('Invalid providerRequestDigest: expected sha256:<64 lowercase hex>')
  }
  if (
    args.providerRequestBytes !== undefined
    && (!Number.isInteger(args.providerRequestBytes)
      || args.providerRequestBytes <= 0
      || args.providerRequestBytes > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSerializedRequestBytes)
  ) {
    throw new Error('Invalid providerRequestBytes')
  }
  const snapshot = await ctx.db.get(args.briefSnapshotId)
  if (!snapshot || snapshot.userId !== userId) {
    throw new Error('Learner Brief snapshot is not owned by the authenticated user')
  }
  if (snapshot.status !== 'frozen') {
    return { status: 'stale', reasonCodes: ['snapshot_invalidated'] }
  }
  if (snapshot.providerRequestDigest !== undefined && snapshot.providerRequestDigest !== args.providerRequestDigest) {
    return { status: 'stale', reasonCodes: ['snapshot_invalidated'] }
  }
  const nowUtcMs = args.nowUtcMs ?? args.now ?? Date.now()
  const watermarkRes = await computeScopedHistoryWatermarkForOwner(ctx, userId, {
    learningVoidId: snapshot.learningVoidId,
    blueprintRevisionId: snapshot.blueprintRevisionId,
    studyPlanRevisionId: snapshot.studyPlanRevisionId,
    studySessionId: snapshot.studySessionId,
    primaryObjectiveId: snapshot.primaryObjectiveId,
    retrievalObjectiveId: snapshot.retrievalObjectiveId,
    originatingThreadId: snapshot.originatingThreadId,
  })
  const freshness = await assertLearnerBriefCurrent(ctx, userId, snapshot._id, {
    catalogRevision: watermarkRes.catalogRevision,
    historyCoverageWatermark: watermarkRes.historyCoverageWatermark,
    nowUtcMs,
  })
  if (freshness.status !== 'current') {
    return { status: 'stale', reasonCodes: freshness.reasonCodes }
  }
  // Idempotent no-op when already pinned with the exact same providerRequestDigest.
  if (snapshot.providerRequestDigest === args.providerRequestDigest) {
    return { status: 'pinned', providerRequestDigest: snapshot.providerRequestDigest }
  }
  const now = args.now ?? nowUtcMs
  await ctx.db.patch(snapshot._id, {
    providerRequestDigest: args.providerRequestDigest,
    updatedAt: now,
  })
  if (snapshot.generationJobId) {
    const job = await ctx.db.get(snapshot.generationJobId)
    if (job && job.userId === userId) {
      await ctx.db.patch(job._id, {
        providerRequestDigest: args.providerRequestDigest,
        ...(args.providerRequestBytes !== undefined ? { providerRequestBytes: args.providerRequestBytes } : {}),
        updatedAt: now,
      })
    }
  }
  return { status: 'pinned', providerRequestDigest: args.providerRequestDigest }
}
