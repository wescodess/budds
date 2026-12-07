import { v, type Infer, type ObjectType } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  ADAPTIVE_MISCONCEPTION_TAGS,
} from '../../shared/adaptive-controlled-feedback'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
  LEARN_V2_SUBSTANTIVE_SUPPORT_KINDS,
  classifyOpportunityTerminality,
  deriveApplicationAssistance,
  learnOpenIndependentApplicationRequestSchema,
  learnOpenIndependentApplicationResultSchema,
  learnOpportunityAssistanceResultSchema,
  learnSubstantiveSupportKindValidator,
  learnTerminalDispositionValidator,
  type LearnAssistancePolicyVersion,
  type LearnOpenIndependentApplicationResult,
  type LearnOpportunityAssistanceResult,
  type LearnSubstantiveSupportKind,
  type LearnTerminalDisposition,
} from '../../shared/learn-v2-assistance'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { learnCasePromptsMatch } from '../../shared/learn-v2-case-prompt'
import { isLearnAssessmentTestOnly } from '../../shared/learn-v2-delayed-check'
import {
  LEARN_V2_MASTERY_THRESHOLD,
  addCalendarDays,
  localDateAt,
  type MasteryState,
} from '../../shared/learn-v2-mastery'
import {
  LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
  LEARN_V2_REMEDIAL_CAUSE_VERSION,
  deriveMasteryV2,
  parseLearnMasteryPriorInstructionPin,
  parseLearnMasteryRemedialCause,
  type MasteryPriorInstructionPin,
  type MasteryRemedialCause,
  type MasteryRemedialCauseKind,
} from '../../shared/learn-v2-mastery-v2'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION,
  LEARN_V2_VALIDITY_POLICY_VERSION,
  learnAssistanceSnapshotSchema,
  learnValiditySnapshotSchema,
  parseLearnContract,
  type LearnAssistanceSnapshot,
  type LearnValiditySnapshot,
} from '../../shared/learn-v2-responses'
import { z } from 'zod'
import {
  deriveCalibrationRestorationMinutes,
  deriveDelayedCheckBudgetMinutes,
  studyPlanSchedulingInputV2Schema,
} from '../../shared/learn-v2-scheduling'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../../shared/learn-v2-session-content'
import { baselineMasteryScoringArtifacts } from '../../server/utils/learn-v2-mastery-scorer'
import { getLiveFolder } from './folderAncestry'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { findCurrentAdaptiveActivityForSessionContent, writeLearnActivityEvent } from './learnAdaptiveEvents'
import { hasLearnV2Access } from './learnV2Access'
import {
  assessmentCasesForPair,
  normalizedInstructionalCaseFingerprints,
} from './learnV2ArtifactLineage'
import { requireActiveBlueprint } from './learnV2BlueprintAuthority'
import { readLearnV2ContentEvidenceSources } from './learnV2ContentEvidenceReady'
import { equalGroupsTeachingSolution } from './learnV2EqualGroupsPack'
import { readLearnDedicatedCheckCapacity, readLearnSessionPlanAuthority } from './learnV2FixedChecks'
import { invalidateLearnerBriefDependenciesBatch } from './learnV2LearnerBriefInvalidation'
import { readScopedMasteryReadinessRecord } from './learnV2MasteryScope'
import { getLearnMeasurementScorer } from './learnV2MeasurementScorerInventory'
import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import { patchOrdinaryLearnCheckClosure, writePilotCheckDisposition } from './learnV2PilotCheckDisposition'
import { privacyDigest } from './learnV2ResponsePrivacy'
import {
  isPhaseDProgressionEnabled,
  materializeEarnedObligation,
  registerEarnedObligation,
  registerProtectedWorkLink,
  resolvePhaseDCleanApplicationGate,
  settleEarnedObligation,
  settleProtectedWorkLink,
  type ProtectedWorkKind,
} from './learnV2RevisionReplacement'
import {
  advanceLearnSessionBinding,
  getLearnSession,
  patchLearnSession,
} from './learnV2SessionStates'
import {
  LearnTeachingUnavailableError,
  requireTreatmentTeachingRef,
  sameStoredTeachingRef,
} from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

const MIN_SESSION_MINUTES = 15
const legacyPlanSchedulingInputSnapshotSchema = z.object({
  timezone: z.string().min(1).max(100),
  targetLocalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().transform(value => value ?? null),
  minRestMinutes: z.number().int().min(0).max(24 * 60).optional().default(0),
  availability: z.array(z.object({
    weekday: z.number().int().min(1).max(7),
    start: z.string().regex(/^\d{2}:\d{2}$/),
    end: z.string().regex(/^\d{2}:\d{2}$/),
  })).min(1),
  blackoutDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional().default([]),
})

type ReadCtx = QueryCtx | MutationCtx
type Flow = 'today' | 'canvas'

const OPEN_APPLICATION_COMMAND = 'openIndependentApplication'
const MAX_FORMATIVE_SLOTS_READ = 16
const MAX_EXPOSURES_READ = 64
const MAX_PROTECTED_LINKS_SETTLE = 16
const MAX_OBLIGATIONS_SETTLE = 16
const MAX_SESSIONS_CAPACITY_READ = 200
const MAX_PREREQUISITES_READ = 15
const MAX_CASE_COLLISIONS_READ = 16
const KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,95}$/

export const openIndependentApplicationArgs = {
  version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
  idempotencyKey: v.string(),
  studySessionId: v.id('studySessions'),
  expectedSessionRevision: v.number(),
  expectedContentRevision: v.number(),
  teachingEpisodeId: v.string(),
  candidateCaseRef: v.string(),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const openIndependentApplicationResultValidator = v.union(
  v.object({
    status: v.literal('opened'),
    version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    policyVersion: v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    studySessionId: v.id('studySessions'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryGrantId: v.id('learnAssessmentExposures'),
    phase: v.literal('test_open'),
    openedAt: v.number(),
    revision: v.number(),
    priorTeachingExposureIds: v.array(v.id('learnAssessmentExposures')),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('blocked'),
    version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    studySessionId: v.id('studySessions'),
    code: v.union(
      v.literal('case_exposed'),
      v.literal('case_paraphrase_exposed'),
      v.literal('novelty_uncertain'),
      v.literal('prerequisites_not_ready'),
      v.literal('evidence_unavailable'),
      v.literal('teaching_not_closed'),
      v.literal('stale_revision'),
      v.literal('already_sealed'),
      v.literal('test_only_prohibited'),
    ),
    reasonCodes: v.array(v.string()),
    canRetryCleanApplication: v.boolean(),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_OPEN_APPLICATION_VERSION),
    studySessionId: v.id('studySessions'),
    code: v.union(
      v.literal('phase_d_progression_disabled'),
      v.literal('novel_case_unavailable'),
      v.literal('legacy_session_frozen'),
    ),
    reasonCodes: v.array(v.string()),
  }),
)

export const deliverOpportunityAssistanceArgs = {
  version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
  idempotencyKey: v.string(),
  studySessionId: v.id('studySessions'),
  expectedSessionRevision: v.number(),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  supportKind: learnSubstantiveSupportKindValidator,
  caseRef: v.optional(v.string()),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const deliverOpportunityAssistanceResultValidator = v.union(
  v.object({
    status: v.literal('delivered'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: v.union(
      v.literal(LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION),
      v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    ),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryExposureId: v.id('learnAssessmentExposures'),
    supportKind: learnSubstantiveSupportKindValidator,
    assistanceState: v.literal('assisted'),
    assistanceRevision: v.number(),
    deliveredAt: v.number(),
    contaminated: v.boolean(),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('denied'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: v.union(
      v.literal(LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION),
      v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    ),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    kind: v.literal('requested_denied'),
    reasonCode: v.union(
      v.literal('test_only_check'),
      v.literal('already_sealed'),
      v.literal('phase_not_open'),
      v.literal('evidence_unavailable'),
      v.literal('phase_d_progression_disabled'),
    ),
    assistancePenaltyApplied: v.literal(false),
    requestedAt: v.number(),
  }),
  v.object({
    status: v.literal('teaching_exposure_only'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    policyVersion: v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    studySessionId: v.id('studySessions'),
    teachingExposureId: v.id('learnAssessmentExposures'),
    caseRef: v.string(),
    deliveredAt: v.number(),
    affectsLaterDistinctApplication: v.literal(false),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_ASSISTANCE_DELIVERY_VERSION),
    reasonCode: v.union(
      v.literal('phase_d_progression_disabled'),
      v.literal('legacy_session_frozen'),
      v.literal('assistance_history_unknown'),
    ),
  }),
)

export const getIndependentApplicationPromptArgs = {
  studySessionId: v.id('studySessions'),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const getIndependentApplicationPromptResultValidator = v.union(
  v.object({
    status: v.literal('available'),
    studySessionId: v.id('studySessions'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryGrantId: v.id('learnAssessmentExposures'),
    policyVersion: v.literal(LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION),
    phase: v.string(),
    revision: v.number(),
    caseId: v.id('learnAssessmentCases'),
    prompt: v.string(),
    promptDigest: v.string(),
  }),
  v.object({
    status: v.literal('withheld'),
    studySessionId: v.id('studySessions'),
    reasonCode: v.union(
      v.literal('delivery_grant_required'),
      v.literal('evidence_unavailable'),
      v.literal('legacy_session_frozen'),
    ),
  }),
  v.object({
    status: v.literal('unavailable'),
    studySessionId: v.id('studySessions'),
    reasonCode: v.union(
      v.literal('phase_d_progression_disabled'),
      v.literal('session_unavailable'),
    ),
  }),
)

export const terminalizeOpportunityAuthorityArgs = {
  assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
  expectedRevision: v.number(),
  disposition: v.union(
    v.literal('final_unscored_excluded'),
    v.literal('invalid'),
    v.literal('cancelled'),
    v.literal('abandoned'),
  ),
  reasonCode: v.string(),
  idempotencyKey: v.string(),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const terminalizeOpportunityAuthorityResultValidator = v.union(
  v.object({
    status: v.literal('terminalized'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    disposition: learnTerminalDispositionValidator,
    phase: v.string(),
    revision: v.number(),
    callbacksFenced: v.boolean(),
    settledProtectedLinks: v.number(),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('rejected'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    reasonCode: v.union(
      v.literal('already_scored'),
      v.literal('stale_revision'),
      v.literal('idempotency_conflict'),
      v.literal('opportunity_unavailable'),
    ),
  }),
  v.object({
    status: v.literal('unavailable'),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    reasonCode: v.literal('phase_d_progression_disabled'),
  }),
)

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function canonicalDigest(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function normalizeContractKey(raw: string | undefined | null): string | null {
  if (!raw) return null
  const normalized = raw.trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 96)
  if (!normalized || !KEY_PATTERN.test(normalized)) return null
  return normalized
}

export function isProspectivePhaseDSession(
  session: Pick<Doc<'studySessions'>, 'formativeStageState' | 'teachingPurpose' | 'teachingExecutionRef'>,
  content?: Pick<Doc<'sessionContent'>, 'contentVersion' | 'teachingAvailability' | 'assessmentEligibility' | 'teachingExecutionRef'> | null,
): boolean {
  return content?.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
    || session.formativeStageState !== undefined
    || session.teachingPurpose !== undefined
    || session.teachingExecutionRef !== undefined
    || content?.teachingExecutionRef !== undefined
}

export function isProspectivePhaseDOpportunity(
  opportunity: Pick<Doc<'learnAssessmentOpportunities'>, 'eligibilityPolicyVersion' | 'teachingExecutionRef'>,
  response?: Pick<Doc<'learnResponses'>, 'assistanceSnapshot'> | null,
  session?: Pick<Doc<'studySessions'>, 'formativeStageState' | 'teachingPurpose' | 'teachingExecutionRef'> | null,
  learningVoid?: Pick<Doc<'learningVoids'>, 'hasProgressionRecords' | 'teachingExecutionRef'> | null,
): boolean {
  return opportunity.eligibilityPolicyVersion === LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION
    || response?.assistanceSnapshot.policyVersion === LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION
    || opportunity.teachingExecutionRef !== undefined
    || (session ? isProspectivePhaseDSession(session, null) : false)
    || learningVoid?.hasProgressionRecords === true
    || learningVoid?.teachingExecutionRef !== undefined
}

export function isScoringCallbackFenced(
  opportunity: Pick<Doc<'learnAssessmentOpportunities'>, 'phase' | 'reasonCode'>,
  job?: Pick<Doc<'learnJobs'>, 'status' | 'terminalReason'> | null,
): boolean {
  if (opportunity.phase === 'invalid' || opportunity.phase === 'cancelled' || opportunity.phase === 'abandoned') {
    return true
  }
  if (job?.status === 'cancelled') return true
  if (job?.terminalReason?.startsWith('terminalized_')) return true
  if (opportunity.reasonCode?.startsWith('fenced_')) return true
  return false
}

function resolveOpportunityFlow(
  opportunity: Pick<Doc<'learnAssessmentOpportunities'>, 'contextPins'>,
  fallback: Flow = 'today',
): Flow {
  if (opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas) return 'canvas'
  if (opportunity.contextPins.kind === 'calibration' && opportunity.contextPins.origin === 'canvas') return 'canvas'
  if (opportunity.contextPins.kind !== 'calibration' && opportunity.contextPins.checkSurface?.surface === 'canvas') return 'canvas'
  return fallback
}

async function verifySessionAuthorityChain(
  ctx: ReadCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  flow: Flow,
  teachingGuard?: AnyTeachingTxGuard,
) {
  const session = await getLearnSession(ctx, studySessionId)
  if (!session || session.userId !== userId) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  const root = plan && await ctx.db.get(plan.studyPlanId)
  const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId)
  const objective = await ctx.db.get(session.primaryObjectiveId)
  const voidRow = plan && await ctx.db.get(plan.learningVoidId)
  const folder = voidRow && await getLiveFolder(ctx, userId, voidRow.folderId)
  const content = session.startedSessionContentId ? await ctx.db.get(session.startedSessionContentId) : null
  if (
    !plan || !root || !blueprint || !objective || !voidRow || !folder || !content
    || plan.userId !== userId || root.userId !== userId || blueprint.userId !== userId
    || objective.userId !== userId || voidRow.userId !== userId || folder.userId !== userId || content.userId !== userId
    || voidRow.status === 'archived'
  ) {
    return null
  }
  if (hasStoredPilotScope(voidRow) && await isRetiringPilot(ctx, { learningVoidId: voidRow._id }, userId)) {
    return null
  }
  const rawRefs = [
    session.teachingExecutionRef,
    plan.teachingExecutionRef,
    root.teachingExecutionRef,
    content.teachingExecutionRef,
    blueprint.teachingExecutionRef,
    voidRow.teachingExecutionRef,
  ]
  let teachingRef: StoredLearnTeachingExecutionRef | undefined
  if (teachingGuard) {
    teachingRef = requireTreatmentTeachingRef(teachingGuard, {
      rawRefs,
      pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan) && !hasStoredPilotScope(root)
        && !hasStoredPilotScope(content) && !hasStoredPilotScope(blueprint)
        && !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
      surface: flow === 'canvas' ? 'canvas' : 'other',
    })
  }
  else {
    const firstRef = rawRefs.find(ref => ref !== undefined)
    if (firstRef !== undefined) {
      if (rawRefs.some(ref => !sameStoredTeachingRef(firstRef, ref))) return null
      teachingRef = firstRef
    }
    else if (!isLegacyTeachingAllowed(rawRefs, { surface: flow === 'canvas' ? 'canvas' : 'other' })) {
      return null
    }
  }
  await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id)
  const authority = await readLearnSessionPlanAuthority(ctx, userId, session, plan, root)
  if (
    !authority
    || typeof authority.recordRevision !== 'number'
    || !['accepted', 'active'].includes(blueprint.status)
    || (plan.blueprintRecordRevision !== undefined && plan.blueprintRecordRevision !== blueprint.recordRevision)
    || objective.blueprintRevisionId !== blueprint._id
    || content.status !== 'published'
    || content.studySessionId !== session._id
    || content.blueprintRevisionId !== blueprint._id
    || content.objectiveId !== objective._id
    || content.studyPlanRevisionId !== plan._id
    || session.startedSessionContentRevision !== content.revision
  ) {
    return null
  }
  return {
    session,
    plan,
    root,
    blueprint,
    objective,
    voidRow,
    folder,
    content,
    planRecordRevision: authority.recordRevision,
    teachingRef,
  }
}

async function hasOpenTestOnlyCheck(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studySessionId: Id<'studySessions'>,
): Promise<Doc<'learnAssessmentOpportunities'> | null> {
  const sessionOpportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', studySessionId))
    .take(8)
  for (const row of sessionOpportunities) {
    if (!row.submissionId && row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose)) {
      return row
    }
  }
  const voidOpenOpportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', learningVoidId))
    .take(32)
  for (const row of voidOpenOpportunities) {
    if (!row.submissionId && row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose)) {
      return row
    }
  }
  return null
}

async function checkPrerequisitesReady(
  ctx: ReadCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<{ ready: boolean, missingObjectiveIds: Id<'learnObjectives'>[] }> {
  const edges = await ctx.db.query('learnObjectivePrerequisites')
    .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
      q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId).eq('objectiveId', objectiveId))
    .take(MAX_PREREQUISITES_READ)
  const missingObjectiveIds: Id<'learnObjectives'>[] = []
  for (const edge of edges) {
    const readiness = await readScopedMasteryReadinessRecord(ctx, userId, blueprintRevisionId, edge.prerequisiteObjectiveId)
    const state = readiness.record?.state
    const proof = readiness.proofAttempt
    const qualifyingState = state === 'independent' || state === 'retained'
    const proofValid = proof !== null
      && (proof.kind === 'independent_application' || proof.kind === 'retained_transfer' || proof.kind === 'measurement_delayed')
      && proof.usedHint === false
      && proof.usedReveal === false
      && typeof proof.serverScorePercent === 'number'
      && proof.serverScorePercent >= LEARN_V2_MASTERY_THRESHOLD
      && (proof.assistanceSnapshot === undefined || proof.assistanceSnapshot.state === 'unassisted')
      && (proof.validitySnapshot === undefined || (proof.validitySnapshot.status === 'valid' && proof.validitySnapshot.masteryEligible))
    if (!qualifyingState || !proofValid) {
      missingObjectiveIds.push(edge.prerequisiteObjectiveId)
    }
  }
  return { ready: missingObjectiveIds.length === 0, missingObjectiveIds }
}

async function verifyPreApplicationFormativeTasks(
  ctx: ReadCtx,
  userId: string,
  session: Doc<'studySessions'>,
  content: Doc<'sessionContent'>,
  blocks: readonly Doc<'sessionContentBlocks'>[],
): Promise<{ ok: true } | { ok: false, reasonCodes: string[] }> {
  const stageState = session.formativeStageState
  if (stageState?.sealed) {
    return { ok: false, reasonCodes: ['application_already_sealed'] }
  }
  const slots = await ctx.db.query('learnResponseSlots')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .take(MAX_FORMATIVE_SLOTS_READ + 1)
  if (slots.length > MAX_FORMATIVE_SLOTS_READ) {
    return { ok: false, reasonCodes: ['formative_slot_limit_exceeded'] }
  }
  const slotsByStage = new Map<string, Doc<'learnResponseSlots'>[]>()
  for (const slot of slots) {
    const list = slotsByStage.get(slot.stage) ?? []
    list.push(slot)
    slotsByStage.set(slot.stage, list)
  }

  const preApplicationStages = ['retrieval', 'prediction', 'practice'] as const
  const reasonCodes: string[] = []

  if (
    (content.retrievalApplicability === 'retrieval_target_unknown'
      || content.retrievalApplicability === 'retrieval_evidence_unavailable')
    && stageState?.retrieval !== 'na'
  ) {
    reasonCodes.push(content.retrievalApplicability)
  }

  for (const stage of preApplicationStages) {
    const stageSlots = slotsByStage.get(stage) ?? []
    for (const slot of stageSlots) {
      if (slot.status !== 'accepted' || !slot.submissionId) {
        reasonCodes.push(`formative_slot_uncommitted_${stage}`)
      }
      else {
        const committed = await ctx.db.get(slot.submissionId)
        if (!committed || committed.userId !== userId || committed.evidenceStatus !== 'available') {
          reasonCodes.push(`formative_submission_unavailable_${stage}`)
        }
      }
    }
    if (stageState) {
      const compactStatus = stageState[stage]
      if (compactStatus === 'na') continue
      if (compactStatus !== 'released') {
        reasonCodes.push(`formative_stage_incomplete_${stage}`)
      }
    }
    else {
      const hasPromptBlock = blocks.some(block =>
        block.surfaceRole === `${stage}_prompt`
        || (stage === 'retrieval' && block.kind === 'retrieval')
        || (stage === 'prediction' && block.kind === 'cold_attempt')
        || (stage === 'practice' && block.kind === 'faded_example' && block.releaseBoundary !== 'immediate'),
      )
      if (hasPromptBlock && stageSlots.length === 0) {
        reasonCodes.push(`formative_stage_uncommitted_${stage}`)
      }
    }
  }

  if (reasonCodes.length > 0) {
    return { ok: false, reasonCodes: [...new Set(reasonCodes)] }
  }
  return { ok: true }
}

type CaseNoveltyAssessment =
  | { status: 'distinct_unexposed', caseRow: Doc<'learnAssessmentCases'> }
  | { status: 'same_case_exposed', reasonCodes: string[] }
  | { status: 'paraphrase_exposed', reasonCodes: string[] }
  | { status: 'unknown', reasonCodes: string[] }
  | { status: 'unavailable', reasonCodes: string[] }

async function checkCandidateCaseNovelty(
  ctx: ReadCtx,
  userId: string,
  input: {
    candidateCaseRef: string
    applicationBlock: Doc<'sessionContentBlocks'>
    teachingBlocks: readonly Doc<'sessionContentBlocks'>[]
    content: Doc<'sessionContent'>
    catalog: Doc<'learnAssessmentCatalogs'> | null
    excludeOpportunityId?: Id<'learnAssessmentOpportunities'>
  },
): Promise<CaseNoveltyAssessment> {
  if (
    !input.catalog
    || input.catalog.historyCompleteness !== 'prospective_complete'
    || !input.catalog.historyCoverageWatermark
  ) {
    return { status: 'unknown', reasonCodes: ['exposure_history_incomplete'] }
  }

  const promptText = input.applicationBlock.content?.trim() ?? ''
  if (!promptText) {
    return { status: 'unavailable', reasonCodes: ['application_prompt_missing'] }
  }

  // 1. Check direct alias collision and normalized prompt match (label & punctuation tolerant) against teaching blocks.
  const stripInstructionalLabel = (text: string) =>
    text
      .replace(/^(?:worked\s+example|faded\s+practice|guided\s+practice|independent\s+application|example|practice|case)\s*[a-z0-9._:-]*\s*:\s*/i, '')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const unlabeledPromptText = stripInstructionalLabel(promptText)
  for (const teaching of input.teachingBlocks) {
    if (teaching.caseAlias && teaching.caseAlias === input.candidateCaseRef) {
      return { status: 'same_case_exposed', reasonCodes: ['candidate_matches_teaching_case_alias'] }
    }
    const teachingText = teaching.content?.trim()
    if (
      teachingText
      && (learnCasePromptsMatch(teachingText, promptText)
        || learnCasePromptsMatch(stripInstructionalLabel(teachingText), unlabeledPromptText))
    ) {
      return { status: 'paraphrase_exposed', reasonCodes: ['candidate_matches_teaching_prompt'] }
    }
  }

  // 2. Resolve candidate learnAssessmentCases row.
  let candidateCase = await ctx.db.query('learnAssessmentCases')
    .withIndex('by_userId_and_caseKey', q => q.eq('userId', userId).eq('caseKey', input.candidateCaseRef))
    .unique()
  const promptFingerprints = await normalizedInstructionalCaseFingerprints(
    promptText,
    equalGroupsTeachingSolution(input.content.generatorVersion, promptText),
  )
  if (!candidateCase) {
    const matched = await assessmentCasesForPair(ctx, userId, promptFingerprints, input.content.pilotSpaceId)
    candidateCase = matched.length === 1 ? matched[0]! : null
  }
  if (!candidateCase || candidateCase.userId !== userId) {
    return { status: 'unavailable', reasonCodes: ['candidate_case_unregistered'] }
  }

  // 3. Check novelty validation record (fail-closed if missing, rejected, unknown, or stale).
  let validationPassed = false
  if (candidateCase.identityValidationId) {
    const validation = await ctx.db.get(candidateCase.identityValidationId)
    if (!validation || validation.userId !== userId || validation.evidenceStatus !== 'available' || validation.invalidatedAt !== undefined) {
      return { status: 'unknown', reasonCodes: ['case_novelty_validation_unavailable'] }
    }
    if (validation.subject.kind !== 'case' || validation.subject.caseId !== candidateCase._id || validation.check !== 'same_case_novelty') {
      return { status: 'unknown', reasonCodes: ['case_novelty_validation_mismatch'] }
    }
    if (validation.decision === 'reject') {
      return { status: 'paraphrase_exposed', reasonCodes: ['case_novelty_validation_rejected'] }
    }
    if (validation.decision !== 'pass' || !validation.coverageWatermark) {
      return { status: 'unknown', reasonCodes: ['case_novelty_validation_unknown'] }
    }
    validationPassed = true
  }
  else if (candidateCase.artifactIdentityValidationId) {
    const validation = await ctx.db.get(candidateCase.artifactIdentityValidationId)
    if (!validation || validation.userId !== userId || validation.evidenceStatus !== 'available' || validation.invalidatedAt !== undefined) {
      return { status: 'unknown', reasonCodes: ['artifact_novelty_validation_unavailable'] }
    }
    if (validation.decision === 'reject') {
      return { status: 'paraphrase_exposed', reasonCodes: ['artifact_novelty_validation_rejected'] }
    }
    if (validation.decision !== 'pass' || validation.coverage !== 'complete') {
      return { status: 'unknown', reasonCodes: ['artifact_novelty_validation_unknown'] }
    }
    validationPassed = true
  }
  if (!validationPassed) {
    return { status: 'unknown', reasonCodes: ['case_novelty_validation_missing'] }
  }

  // 4. Compare teaching block fingerprints against candidate case fingerprints.
  for (const teaching of input.teachingBlocks) {
    const teachingText = teaching.content?.trim()
    if (!teachingText) continue
    const teachingPins = await normalizedInstructionalCaseFingerprints(
      teachingText,
      equalGroupsTeachingSolution(input.content.generatorVersion, teachingText),
    )
    if (
      teachingPins.scenarioFingerprint === candidateCase.scenarioFingerprint
      || teachingPins.solutionFingerprint === candidateCase.solutionFingerprint
    ) {
      return { status: 'same_case_exposed', reasonCodes: ['teaching_case_fingerprint_collision'] }
    }
  }

  // 5. Inspect all cases sharing either scenarioFingerprint or solutionFingerprint across prior exposures.
  const [scenarioMatches, solutionMatches] = await Promise.all([
    ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId_and_scenarioFingerprint', q =>
        q.eq('userId', userId).eq('scenarioFingerprint', candidateCase.scenarioFingerprint))
      .take(MAX_CASE_COLLISIONS_READ + 1),
    ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId_and_solutionFingerprint', q =>
        q.eq('userId', userId).eq('solutionFingerprint', candidateCase.solutionFingerprint))
      .take(MAX_CASE_COLLISIONS_READ + 1),
  ])
  if (scenarioMatches.length > MAX_CASE_COLLISIONS_READ || solutionMatches.length > MAX_CASE_COLLISIONS_READ) {
    return { status: 'unknown', reasonCodes: ['case_collision_history_overflow'] }
  }
  const checkedCaseIds = new Map<string, Doc<'learnAssessmentCases'>>()
  checkedCaseIds.set(candidateCase._id, candidateCase)
  for (const row of [...scenarioMatches, ...solutionMatches]) {
    checkedCaseIds.set(row._id, row)
  }

  for (const relatedCase of checkedCaseIds.values()) {
    const exposures = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_caseId_and_serverTime', q =>
        q.eq('userId', userId).eq('caseId', relatedCase._id))
      .take(MAX_EXPOSURES_READ + 1)
    if (exposures.length > MAX_EXPOSURES_READ) {
      return { status: 'unknown', reasonCodes: ['case_exposure_history_overflow'] }
    }
    for (const exposure of exposures) {
      if (input.excludeOpportunityId && exposure.assessmentOpportunityId === input.excludeOpportunityId) continue
      if (exposure.status === 'requested_denied' || exposure.purpose === 'assistance_requested_denied') continue
      if (exposure.status === 'possible' || exposure.status === 'unknown') {
        return { status: 'unknown', reasonCodes: ['prior_case_exposure_uncertain'] }
      }
      if (relatedCase._id === candidateCase._id) {
        return { status: 'same_case_exposed', reasonCodes: ['candidate_case_previously_exposed'] }
      }
      return { status: 'paraphrase_exposed', reasonCodes: ['paraphrase_case_previously_exposed'] }
    }
  }

  return { status: 'distinct_unexposed', caseRow: candidateCase }
}

async function collectSessionPriorTeachingExposures(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studySessionId: Id<'studySessions'>,
  candidateCaseId: Id<'learnAssessmentCases'>,
): Promise<{ ok: true, exposureIds: Id<'learnAssessmentExposures'>[] } | { ok: false, reasonCodes: string[] }> {
  const exposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', learningVoidId))
    .take(MAX_EXPOSURES_READ + 1)
  if (exposures.length > MAX_EXPOSURES_READ) {
    return { ok: false, reasonCodes: ['session_exposure_history_overflow'] }
  }
  const teachingIds: Id<'learnAssessmentExposures'>[] = []
  for (const exposure of exposures) {
    if (exposure.studySessionId !== studySessionId) continue
    if (exposure.status === 'requested_denied' || exposure.purpose === 'assistance_requested_denied') continue
    if (exposure.status === 'possible' || exposure.status === 'unknown') {
      return { ok: false, reasonCodes: ['prior_teaching_exposure_uncertain'] }
    }
    if (exposure.assessmentOpportunityId !== undefined) continue
    if (exposure.caseId === candidateCaseId) {
      return { ok: false, reasonCodes: ['candidate_case_exposed_in_teaching'] }
    }
    if ((exposure.purpose === 'teaching' || exposure.purpose === 'practice') && teachingIds.length < 32) {
      teachingIds.push(exposure._id)
    }
  }
  return { ok: true, exposureIds: teachingIds }
}

export async function openIndependentApplicationForOwner(
  ctx: MutationCtx,
  userId: string,
  input: ObjectType<typeof openIndependentApplicationArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnOpenIndependentApplicationResult> {
  const request = parseLearnContract(learnOpenIndependentApplicationRequestSchema, input)
  const gate = resolvePhaseDCleanApplicationGate(request.studySessionId, request.flow)
  if (gate.status !== 'enabled') {
    return gate
  }

  const blocked = (
    code: Extract<LearnOpenIndependentApplicationResult, { status: 'blocked' }>['code'],
    reasonCodes: string[],
    canRetryCleanApplication: boolean,
  ): LearnOpenIndependentApplicationResult =>
    learnOpenIndependentApplicationResultSchema.parse({
      status: 'blocked',
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      studySessionId: request.studySessionId,
      code,
      reasonCodes,
      canRetryCleanApplication,
    })

  const unavailable = (
    code: Extract<LearnOpenIndependentApplicationResult, { status: 'unavailable' }>['code'],
    reasonCodes: string[],
  ): LearnOpenIndependentApplicationResult =>
    learnOpenIndependentApplicationResultSchema.parse({
      status: 'unavailable',
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      studySessionId: request.studySessionId,
      code,
      reasonCodes,
    })

  if (!await hasLearnV2Access(ctx, userId)) {
    return blocked('evidence_unavailable', ['learn_v2_access_denied'], false)
  }
  if (request.flow === 'canvas' && !await hasAdaptiveExperienceAccess(ctx, userId)) {
    return blocked('evidence_unavailable', ['canvas_access_denied'], false)
  }

  const receiptKey = `open-independent-application:${await privacyDigest(request.idempotencyKey)}`
  const requestFingerprint = await privacyDigest({ command: OPEN_APPLICATION_COMMAND, ...request })
  const priorReceipt = await ctx.db.query('learnPlanCommandReceipts')
    .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', receiptKey))
    .unique()
  if (priorReceipt) {
    if (priorReceipt.command !== OPEN_APPLICATION_COMMAND || priorReceipt.requestFingerprint !== requestFingerprint) {
      return blocked('stale_revision', ['idempotency_conflict'], false)
    }
    const saved = JSON.parse(priorReceipt.response) as {
      assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
      deliveryGrantId: Id<'learnAssessmentExposures'>
      openedAt: number
      revision: number
      priorTeachingExposureIds: Id<'learnAssessmentExposures'>[]
    }
    const existingOpportunity = await ctx.db.get(saved.assessmentOpportunityId)
    if (!existingOpportunity || existingOpportunity.userId !== userId) {
      return blocked('evidence_unavailable', ['replay_opportunity_unavailable'], false)
    }
    return learnOpenIndependentApplicationResultSchema.parse({
      status: 'opened',
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      studySessionId: request.studySessionId,
      assessmentOpportunityId: saved.assessmentOpportunityId,
      deliveryGrantId: saved.deliveryGrantId,
      phase: 'test_open',
      openedAt: saved.openedAt,
      revision: saved.revision,
      priorTeachingExposureIds: saved.priorTeachingExposureIds,
      replayed: true,
    })
  }

  let scope: Awaited<ReturnType<typeof verifySessionAuthorityChain>>
  try {
    scope = await verifySessionAuthorityChain(ctx, userId, request.studySessionId, request.flow, teachingGuard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) {
      return blocked('evidence_unavailable', ['teaching_cohort_unavailable'], false)
    }
    throw error
  }
  if (!scope) {
    return blocked('evidence_unavailable', ['session_scope_unavailable'], false)
  }
  const { session, plan, blueprint, objective, voidRow, content, planRecordRevision, teachingRef } = scope

  if (!isProspectivePhaseDSession(session, content)) {
    return unavailable('legacy_session_frozen', ['legacy_session_frozen'])
  }

  // Test-only checks take absolute precedence and prohibit opening ordinary applications while active.
  const activeTestOnly = await hasOpenTestOnlyCheck(ctx, userId, voidRow._id, session._id)
  if (activeTestOnly) {
    return blocked('test_only_prohibited', ['open_test_only_check'], false)
  }

  // Inspect existing opportunities bound to this session for sealing or concurrent-open races.
  const existingSessionOpportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', session._id))
    .take(8)
  if (existingSessionOpportunities.some(row =>
    row.purpose.kind === 'independent_application'
    && (row.submissionId !== undefined || row.phase === 'scored_pass' || row.phase === 'scored_fail'),
  )) {
    return blocked('already_sealed', ['application_already_sealed'], false)
  }
  if (existingSessionOpportunities.some(row =>
    row.purpose.kind === 'independent_application'
    && !row.submissionId
    && ['preparing', 'ready', 'test_open'].includes(row.phase),
  )) {
    return blocked('stale_revision', ['application_already_open'], false)
  }

  if (
    session.status !== 'in_progress'
    || session.revision !== request.expectedSessionRevision
    || content.revision !== request.expectedContentRevision
  ) {
    return blocked('stale_revision', ['expected_revision_mismatch'], true)
  }

  if (content.assessmentEligibility === 'ineligible_no_t0') {
    return blocked('evidence_unavailable', ['assessment_ineligible_no_t0'], false)
  }

  const prerequisiteCheck = await checkPrerequisitesReady(ctx, userId, blueprint._id, objective._id)
  if (!prerequisiteCheck.ready) {
    return blocked('prerequisites_not_ready', ['prerequisite_mastery_unverified'], false)
  }

  const evidenceSources = await readLearnV2ContentEvidenceSources(ctx, userId, content, voidRow._id)
  if (!evidenceSources || !content.assessmentRubricSnapshot) {
    return blocked('evidence_unavailable', ['t0_evidence_unavailable'], false)
  }
  let rubric: { version?: string } | null
  try {
    rubric = JSON.parse(content.assessmentRubricSnapshot) as { version?: string }
  }
  catch {
    rubric = null
  }
  if (
    !rubric
    || rubric.version !== 'learn-v2.assessment.v1'
    || !objective.assessmentContract
    || typeof objective.assessmentContract !== 'object'
    || canonicalJson(rubric) !== canonicalJson(objective.assessmentContract)
  ) {
    return blocked('evidence_unavailable', ['rubric_pin_mismatch'], false)
  }

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(17)
  if (!blocks.length || blocks.length > 16) {
    return blocked('evidence_unavailable', ['session_blocks_unavailable'], false)
  }

  const formativeCheck = await verifyPreApplicationFormativeTasks(ctx, userId, session, content, blocks)
  if (!formativeCheck.ok) {
    if (formativeCheck.reasonCodes.includes('application_already_sealed')) {
      return blocked('already_sealed', formativeCheck.reasonCodes, false)
    }
    return blocked('teaching_not_closed', formativeCheck.reasonCodes, true)
  }

  const applicationBlocks = blocks.filter(block =>
    (block.kind === 'independent_application' || block.kind === 'transfer_challenge' || block.surfaceRole === 'independent_application_prompt' || block.caseRole === 'independent_application_b')
    && Boolean(block.content?.trim()),
  )
  const applicationBlock = applicationBlocks.find(block =>
    block.caseAlias === request.candidateCaseRef || block.surfaceId === request.candidateCaseRef,
  ) ?? (applicationBlocks.length === 1 ? applicationBlocks[0] : undefined)
  if (!applicationBlock?.content?.trim()) {
    return unavailable('novel_case_unavailable', ['candidate_application_block_missing'])
  }

  const teachingBlocks = blocks.filter(block =>
    block._id !== applicationBlock._id
    && (
      block.caseRole === 'worked_example_a'
      || block.caseRole === 'faded_practice_p'
      || block.kind === 'worked_example'
      || block.kind === 'faded_example'
      || block.kind === 'explanation'
      || block.surfaceRole === 'worked_example_body'
      || block.surfaceRole === 'practice_prompt'
      || block.surfaceRole === 'practice_guide'
    ),
  )

  const catalog = await ctx.db.query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()

  const novelty = await checkCandidateCaseNovelty(ctx, userId, {
    candidateCaseRef: request.candidateCaseRef,
    applicationBlock,
    teachingBlocks,
    content,
    catalog,
  })
  if (novelty.status === 'unavailable') {
    return unavailable('novel_case_unavailable', novelty.reasonCodes)
  }
  if (novelty.status === 'same_case_exposed') {
    return blocked('case_exposed', novelty.reasonCodes, false)
  }
  if (novelty.status === 'paraphrase_exposed') {
    return blocked('case_paraphrase_exposed', novelty.reasonCodes, false)
  }
  if (novelty.status === 'unknown') {
    return blocked('novelty_uncertain', novelty.reasonCodes, false)
  }

  const priorTeaching = await collectSessionPriorTeachingExposures(
    ctx,
    userId,
    voidRow._id,
    session._id,
    novelty.caseRow._id,
  )
  if (!priorTeaching.ok) {
    if (priorTeaching.reasonCodes.includes('candidate_case_exposed_in_teaching')) {
      return blocked('case_exposed', priorTeaching.reasonCodes, false)
    }
    return blocked('novelty_uncertain', priorTeaching.reasonCodes, false)
  }

  // Resolve optional Canvas pins when opened from Canvas with a linked adaptive activity.
  let canvasPins: {
    threadId: Id<'learningThreads'>
    threadRevision: number
    activityId: Id<'learningThreadActivities'>
    activityRevision: number
    planVersion: string
    replayVersion: string
    rendererVersion: string
    evaluationVersion: string
    pilotConfigurationVersion: string
  } | undefined
  if (request.flow === 'canvas') {
    const linked = await findCurrentAdaptiveActivityForSessionContent(ctx, userId, content._id)
    if (linked) {
      if (
        linked.thread.userId !== userId
        || linked.thread.deletionStartedAt !== undefined
        || linked.thread.lifecycle === 'ended'
        || linked.thread.lifecycle === 'rollback'
        || linked.thread.learningVoidId !== voidRow._id
        || !sameStoredTeachingRef(teachingRef, linked.thread.teachingExecutionRef)
        || !sameStoredTeachingRef(teachingRef, linked.activity.teachingExecutionRef)
      ) {
        return blocked('evidence_unavailable', ['canvas_activity_unavailable'], false)
      }
      canvasPins = {
        threadId: linked.thread._id,
        threadRevision: linked.thread.revision,
        activityId: linked.activity._id,
        activityRevision: linked.activity.planRevision,
        planVersion: linked.activity.planVersion,
        replayVersion: linked.activity.replayVersion,
        rendererVersion: linked.activity.rendererVersion,
        evaluationVersion: linked.activity.evaluationContract.version,
        pilotConfigurationVersion: 'adaptive-v2-pilot.v1',
      }
    }
  }

  if (!content.inputDigest?.trim() || !content.generatorVersion?.trim()) {
    return blocked('evidence_unavailable', ['content_pins_unavailable'], false)
  }

  // Build pinned T0 scoring binding and verified support manifest.
  const claims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(33)
  if (!claims.length || claims.length > 32) {
    return blocked('evidence_unavailable', ['t0_claims_unavailable'], false)
  }
  const supportPins: Array<[Id<'learnClaimSupports'>, Id<'learnSourceSnapshots'>, string]> = []
  const verifiedSourceIds = new Set<Id<'learnSourceSnapshots'>>()
  for (const claim of claims) {
    const claimSupports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(9)
    if (!claimSupports.length || claimSupports.length > 8) {
      return blocked('evidence_unavailable', ['t0_supports_unavailable'], false)
    }
    for (const support of claimSupports) {
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
      if (
        !excerpt
        || excerpt.userId !== userId
        || excerpt.evidencePurgedAt !== undefined
        || !sourceId
        || excerpt.sourceSnapshotId !== sourceId
        || support.entailment !== 'entailed'
        || support.conflictStatus !== 'clear'
        || support.evidenceStatus !== 'evidence_available'
        || !support.verifierVersion?.trim()
        || (support.confidence ?? 0) < 0.8
      ) {
        return blocked('evidence_unavailable', ['t0_support_evidence_unavailable'], false)
      }
      verifiedSourceIds.add(sourceId)
      supportPins.push([support._id, sourceId, support.verifierVersion])
    }
  }
  if (!verifiedSourceIds.size || verifiedSourceIds.size > 64) {
    return blocked('evidence_unavailable', ['t0_source_scope_unavailable'], false)
  }
  for (const sourceId of verifiedSourceIds) {
    const source = await ctx.db.get(sourceId)
    if (
      !source
      || source.userId !== userId
      || source.learningVoidId !== voidRow._id
      || source.status !== 'user_accepted'
      || source.effectiveStatus !== 'user_accepted'
      || source.conflictStatus !== 'clear'
      || source.evidencePurgedAt !== undefined
      || source.rightsStatus === 'prohibited'
    ) {
      return blocked('evidence_unavailable', ['t0_source_snapshot_unavailable'], false)
    }
    const identity = await ctx.db.get(source.sourceIdentityId)
    if (!identity || identity.userId !== userId || identity.learningVoidId !== voidRow._id || identity.tombstonedAt !== undefined) {
      return blocked('evidence_unavailable', ['t0_source_identity_unavailable'], false)
    }
  }

  const { registry } = await getLearnMeasurementScorer()
  const providerModel = content.providerModel?.trim() || 'openai/gpt-4o-mini'
  const { binding } = registry.resolveNew({
    kind: 'legacy_published',
    publishedContent: {
      providerModel,
      requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
    },
  })

  const now = Date.now()
  const nextSessionRevision = session.revision + 1
  const promptDigest = await canonicalDigest(applicationBlock.content)
  const rubricDigest = await canonicalDigest(rubric)
  const supportManifestDigest = await canonicalDigest(supportPins)
  const assessmentContractDigest = await canonicalDigest(objective.assessmentContract)
  const depth = objective.depth ?? 'working'
  const contentInputDigest = content.inputDigest
  const generatorVersion = content.generatorVersion
  const closeAt = Math.min(
    session.scheduledEndAt !== undefined ? Math.max(session.scheduledEndAt + 1, now + 86_400_000) : 8_640_000_000_000_000,
    8_640_000_000_000_000,
  )

  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
    userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now,
    scopeKind: 'v2',
    learningVoidId: voidRow._id,
    blueprintRevisionId: blueprint._id,
    objectiveId: objective._id,
    blueprintRecordRevision: blueprint.recordRevision,
    assessmentContractVersion: objective.assessmentContract.version,
    assessmentContractDigest,
    depth,
    contextPins: {
      kind: 'session',
      studyPlanId: plan.studyPlanId,
      studyPlanRevisionId: plan._id,
      planRevision: plan.revision,
      planRecordRevision,
      studySessionId: session._id,
      sessionRevision: nextSessionRevision,
      sessionContentId: content._id,
      contentRevision: content.revision,
      contentInputDigest,
      generatorVersion,
      ...(canvasPins ? { canvas: canvasPins } : {}),
    },
    evidenceStatus: 'available',
    delayedCheckId: await privacyDigest([
      LEARN_V2_OPEN_APPLICATION_VERSION,
      session._id,
      content._id,
      request.teachingEpisodeId,
      novelty.caseRow._id,
    ]),
    purpose: { kind: 'independent_application' },
    assessmentPins: {
      kind: 'session_application',
      caseId: novelty.caseRow._id,
      promptDigest,
      rubricVersion: rubric.version,
      rubricDigest,
      supportManifestDigest,
    },
    scoringBinding: binding,
    phase: 'test_open',
    revision: 1,
    eligibilityPolicyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    operationalEligibility: 'eligible',
    openAt: now,
    closeAt,
    checkSequence: 0,
    originalSlot: true,
    deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
  })

  const deliveryGrantId = await ctx.db.insert('learnAssessmentExposures', {
    userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now,
    serverTime: now,
    learningVoidId: voidRow._id,
    blueprintRevisionId: blueprint._id,
    objectiveId: objective._id,
    studySessionId: session._id,
    assessmentOpportunityId: opportunityId,
    ...(canvasPins ? { threadId: canvasPins.threadId, activityId: canvasPins.activityId } : {}),
    caseId: novelty.caseRow._id,
    purpose: 'practice',
    status: 'granted',
    projectionDigest: promptDigest,
    deliveryReceiptHash: await privacyDigest([OPEN_APPLICATION_COMMAND, opportunityId, request.idempotencyKey]),
    policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
    provenanceVersion: `learn-v2.assessment-delivery.${request.flow}.v1`,
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
  })

  await ctx.db.patch(opportunityId, { deliveryGrantId })

  const nextFormativeStageState = session.formativeStageState
    ? {
        ...session.formativeStageState,
        stage: 'independent_application' as const,
        sealed: false,
      }
    : undefined

  await patchLearnSession(ctx, session, {
    revision: nextSessionRevision,
    assessmentPurpose: 'independent_application',
    assessmentOpportunityId: opportunityId,
    assistanceRevision: session.assistanceRevision ?? 0,
    ...(nextFormativeStageState ? { formativeStageState: nextFormativeStageState } : {}),
  })

  await registerProtectedWorkLink(ctx, {
    userId,
    learningVoidId: voidRow._id,
    blueprintRevisionId: blueprint._id,
    studyPlanId: plan.studyPlanId,
    studyPlanRevisionId: plan._id,
    workKind: 'opened_assessment',
    studySessionId: session._id,
    assessmentOpportunityId: opportunityId,
    ...(teachingRef ? { teachingEpochPin: teachingRef } : {}),
    now,
  })

  const receiptPayload = {
    assessmentOpportunityId: opportunityId,
    deliveryGrantId,
    openedAt: now,
    revision: 1,
    priorTeachingExposureIds: priorTeaching.exposureIds,
  }
  await ctx.db.insert('learnPlanCommandReceipts', {
    userId,
    learningVoidId: voidRow._id,
    idempotencyKey: receiptKey,
    command: OPEN_APPLICATION_COMMAND,
    requestFingerprint,
    response: JSON.stringify(receiptPayload),
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
    createdAt: now,
  })

  return learnOpenIndependentApplicationResultSchema.parse({
    status: 'opened',
    version: LEARN_V2_OPEN_APPLICATION_VERSION,
    policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    studySessionId: session._id,
    assessmentOpportunityId: opportunityId,
    deliveryGrantId,
    phase: 'test_open',
    openedAt: now,
    revision: 1,
    priorTeachingExposureIds: priorTeaching.exposureIds,
    replayed: false,
  })
}

export async function readIndependentApplicationPromptForOwner(
  ctx: QueryCtx,
  userId: string,
  args: ObjectType<typeof getIndependentApplicationPromptArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<Infer<typeof getIndependentApplicationPromptResultValidator>> {
  if (!isPhaseDProgressionEnabled(args.flow)) {
    return {
      status: 'unavailable',
      studySessionId: args.studySessionId,
      reasonCode: 'phase_d_progression_disabled',
    }
  }
  if (!await hasLearnV2Access(ctx, userId)) {
    return {
      status: 'unavailable',
      studySessionId: args.studySessionId,
      reasonCode: 'session_unavailable',
    }
  }
  let scope: Awaited<ReturnType<typeof verifySessionAuthorityChain>>
  try {
    scope = await verifySessionAuthorityChain(ctx, userId, args.studySessionId, args.flow, teachingGuard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) {
      return {
        status: 'unavailable',
        studySessionId: args.studySessionId,
        reasonCode: 'session_unavailable',
      }
    }
    throw error
  }
  if (!scope) {
    return {
      status: 'unavailable',
      studySessionId: args.studySessionId,
      reasonCode: 'session_unavailable',
    }
  }
  const { session, content, voidRow, teachingRef } = scope
  if (!isProspectivePhaseDSession(session, content)) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'legacy_session_frozen',
    }
  }

  const opportunityId = args.assessmentOpportunityId ?? session.assessmentOpportunityId
  if (!opportunityId) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'delivery_grant_required',
    }
  }
  const opportunity = await ctx.db.get(opportunityId)
  if (
    !opportunity
    || opportunity.userId !== userId
    || opportunity.contextPins.kind !== 'session'
    || opportunity.contextPins.studySessionId !== session._id
    || opportunity.assessmentPins.kind !== 'session_application'
    || !sameStoredTeachingRef(teachingRef, opportunity.teachingExecutionRef)
  ) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'delivery_grant_required',
    }
  }

  // Strictly enforce no prompt exposure before a durable delivery grant exists.
  if (
    !opportunity.deliveryGrantId
    || opportunity.phase === 'preparing'
    || opportunity.phase === 'ready'
  ) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'delivery_grant_required',
    }
  }

  const grant = await ctx.db.get(opportunity.deliveryGrantId)
  if (
    !grant
    || grant.userId !== userId
    || grant.assessmentOpportunityId !== opportunity._id
    || grant.caseId !== opportunity.assessmentPins.caseId
    || grant.projectionDigest !== opportunity.assessmentPins.promptDigest
    || !['granted', 'acknowledged', 'known'].includes(grant.status)
    || !sameStoredTeachingRef(teachingRef, grant.teachingExecutionRef)
  ) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'delivery_grant_required',
    }
  }

  const sources = await readLearnV2ContentEvidenceSources(ctx, userId, content, voidRow._id)
  if (!sources) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'evidence_unavailable',
    }
  }

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(17)
  let matchedPrompt: string | null = null
  for (const block of blocks) {
    if (!block.content?.trim()) continue
    if (await canonicalDigest(block.content) === opportunity.assessmentPins.promptDigest) {
      matchedPrompt = block.content
      break
    }
  }
  if (!matchedPrompt) {
    return {
      status: 'withheld',
      studySessionId: session._id,
      reasonCode: 'evidence_unavailable',
    }
  }

  return {
    status: 'available',
    studySessionId: session._id,
    assessmentOpportunityId: opportunity._id,
    deliveryGrantId: grant._id,
    policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    phase: opportunity.phase,
    revision: opportunity.revision,
    caseId: opportunity.assessmentPins.caseId,
    prompt: matchedPrompt,
    promptDigest: opportunity.assessmentPins.promptDigest,
  }
}

export async function deliverOpportunityAssistanceForOwner(
  ctx: MutationCtx,
  userId: string,
  args: ObjectType<typeof deliverOpportunityAssistanceArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnOpportunityAssistanceResult> {
  if (!isPhaseDProgressionEnabled(args.flow)) {
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'unavailable',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      reasonCode: 'phase_d_progression_disabled',
    })
  }
  if (!args.idempotencyKey.trim() || args.idempotencyKey.length > 128) {
    throw new Error('Assistance idempotency key is invalid')
  }
  if (!await hasLearnV2Access(ctx, userId)) {
    throw new Error('Learn V2 access denied')
  }

  const scope = await verifySessionAuthorityChain(ctx, userId, args.studySessionId, args.flow, teachingGuard)
  if (!scope) {
    throw new Error('Study session not found')
  }
  const { session, blueprint, objective, voidRow, content, teachingRef } = scope
  if (!isProspectivePhaseDSession(session, content)) {
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'unavailable',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      reasonCode: 'legacy_session_frozen',
    })
  }

  const now = Date.now()
  const activeTestOnly = await hasOpenTestOnlyCheck(ctx, userId, voidRow._id, session._id)
  let targetOpportunity = args.assessmentOpportunityId ? await ctx.db.get(args.assessmentOpportunityId) : null
  if (args.assessmentOpportunityId && (!targetOpportunity || targetOpportunity.userId !== userId || !sameStoredTeachingRef(teachingRef, targetOpportunity.teachingExecutionRef))) {
    throw new Error('Assessment opportunity not found')
  }
  if (!targetOpportunity && session.assessmentOpportunityId) {
    const bound = await ctx.db.get(session.assessmentOpportunityId)
    if (bound && bound.userId === userId && sameStoredTeachingRef(teachingRef, bound.teachingExecutionRef)) {
      targetOpportunity = bound
    }
  }

  // Test-only checks strictly deny assistance without disclosing content and apply zero penalty.
  const deniedTestOnly = (targetOpportunity && !targetOpportunity.submissionId && isLearnAssessmentTestOnly(targetOpportunity.purpose))
    ? targetOpportunity
    : activeTestOnly
  if (deniedTestOnly) {
    const receiptHash = await privacyDigest(['opportunity-assistance-denied.v1', deniedTestOnly._id, args.idempotencyKey])
    const existingDenial = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', receiptHash))
      .unique()
    const requestedAt = existingDenial?.serverTime ?? now
    if (!existingDenial) {
      await ctx.db.insert('learnAssessmentExposures', {
        userId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now,
        serverTime: now,
        learningVoidId: deniedTestOnly.learningVoidId,
        blueprintRevisionId: deniedTestOnly.blueprintRevisionId,
        objectiveId: deniedTestOnly.objectiveId,
        studySessionId: session._id,
        assessmentOpportunityId: deniedTestOnly._id,
        purpose: 'assistance_requested_denied',
        status: 'requested_denied',
        projectionDigest: await privacyDigest({ supportKind: args.supportKind, opportunityId: deniedTestOnly._id }),
        deliveryReceiptHash: receiptHash,
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        provenanceVersion: 'learn-v2.opportunity-assistance-denied.v1',
        ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
      })
    }
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'denied',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: deniedTestOnly._id,
      kind: 'requested_denied',
      reasonCode: 'test_only_check',
      assistancePenaltyApplied: false,
      requestedAt,
    })
  }

  // Teaching episode exposure ONLY (before independent application B has opened).
  // Studying worked example A or faded practice P alone never assists distinct application B.
  if (!targetOpportunity) {
    if (session.status !== 'in_progress') {
      throw new Error('Study session is not in progress')
    }
    const caseRef = (args.caseRef?.trim() || `teaching:${session._id}`).slice(0, 128)
    const caseRow = args.caseRef
      ? await ctx.db.query('learnAssessmentCases')
          .withIndex('by_userId_and_caseKey', q => q.eq('userId', userId).eq('caseKey', args.caseRef!))
          .unique()
      : null
    const receiptHash = await privacyDigest(['teaching-exposure.v1', session._id, args.idempotencyKey])
    const projectionDigest = await privacyDigest({ supportKind: args.supportKind, caseRef })
    const existingTeaching = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', receiptHash))
      .unique()
    if (existingTeaching) {
      if (existingTeaching.projectionDigest !== projectionDigest) {
        throw new Error('Idempotency key was already used for a different teaching exposure')
      }
      return learnOpportunityAssistanceResultSchema.parse({
        status: 'teaching_exposure_only',
        version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        studySessionId: session._id,
        teachingExposureId: existingTeaching._id,
        caseRef,
        deliveredAt: existingTeaching.serverTime,
        affectsLaterDistinctApplication: false,
      })
    }
    const teachingExposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      serverTime: now,
      learningVoidId: voidRow._id,
      blueprintRevisionId: blueprint._id,
      objectiveId: objective._id,
      studySessionId: session._id,
      ...(caseRow ? { caseId: caseRow._id } : {}),
      purpose: 'teaching',
      status: 'granted',
      projectionDigest,
      deliveryReceiptHash: receiptHash,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      provenanceVersion: `learn-v2.teaching-exposure.${args.supportKind}.v1`,
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
    })
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'teaching_exposure_only',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      studySessionId: session._id,
      teachingExposureId,
      caseRef,
      deliveredAt: now,
      affectsLaterDistinctApplication: false,
    })
  }

  // Bound to a specific opportunity. Once sealed, assistance is frozen and cannot be mutated.
  if (
    targetOpportunity.submissionId !== undefined
    || ['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'retryable_failure', 'reconciliation_required'].includes(targetOpportunity.phase)
  ) {
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'denied',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: targetOpportunity._id,
      kind: 'requested_denied',
      reasonCode: 'already_sealed',
      assistancePenaltyApplied: false,
      requestedAt: now,
    })
  }
  if (targetOpportunity.phase !== 'test_open') {
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'denied',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: targetOpportunity._id,
      kind: 'requested_denied',
      reasonCode: 'phase_not_open',
      assistancePenaltyApplied: false,
      requestedAt: now,
    })
  }

  // Idempotent replay bound to the same opportunity.
  const receiptHash = await privacyDigest(['opportunity-assistance.v1', targetOpportunity._id, args.idempotencyKey])
  const projectionDigest = await privacyDigest({
    supportKind: args.supportKind,
    caseRef: args.caseRef ?? null,
    opportunityId: targetOpportunity._id,
  })
  const existingDelivery = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', receiptHash))
    .unique()
  if (existingDelivery) {
    if (
      existingDelivery.assessmentOpportunityId !== targetOpportunity._id
      || existingDelivery.projectionDigest !== projectionDigest
    ) {
      throw new Error('Idempotency key was already used for a different assistance request')
    }
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'delivered',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: targetOpportunity._id,
      deliveryExposureId: existingDelivery._id,
      supportKind: args.supportKind,
      assistanceState: 'assisted',
      assistanceRevision: Math.max(1, session.assistanceRevision ?? 1),
      deliveredAt: existingDelivery.serverTime,
      contaminated: false,
      replayed: true,
    })
  }

  if (session.status !== 'in_progress' || session.revision !== args.expectedSessionRevision) {
    throw new Error('Study session revision conflict')
  }

  const evidenceSources = await readLearnV2ContentEvidenceSources(ctx, userId, content, voidRow._id)
  if (!evidenceSources) {
    return learnOpportunityAssistanceResultSchema.parse({
      status: 'denied',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: targetOpportunity._id,
      kind: 'requested_denied',
      reasonCode: 'evidence_unavailable',
      assistancePenaltyApplied: false,
      requestedAt: now,
    })
  }

  const opportunityCaseId = targetOpportunity.assessmentPins.kind === 'measurement'
    ? targetOpportunity.assessmentPins.itemPins.caseId
    : targetOpportunity.assessmentPins.caseId
  const canvasPins = targetOpportunity.contextPins.kind === 'session' ? targetOpportunity.contextPins.canvas : undefined

  const deliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
    userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now,
    serverTime: now,
    learningVoidId: targetOpportunity.learningVoidId,
    blueprintRevisionId: targetOpportunity.blueprintRevisionId,
    objectiveId: targetOpportunity.objectiveId,
    studySessionId: session._id,
    assessmentOpportunityId: targetOpportunity._id,
    ...(canvasPins ? { threadId: canvasPins.threadId, activityId: canvasPins.activityId } : {}),
    caseId: opportunityCaseId,
    purpose: 'teaching',
    status: 'granted',
    projectionDigest,
    deliveryReceiptHash: receiptHash,
    policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    provenanceVersion: `learn-v2.opportunity-assistance.${args.supportKind}.v1`,
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
  })

  const nextAssistanceRevision = (session.assistanceRevision ?? 0) + 1
  await advanceLearnSessionBinding(ctx, session, {
    assistanceRevision: nextAssistanceRevision,
  }, [targetOpportunity], true)

  if (canvasPins) {
    const [thread, activity] = await Promise.all([
      ctx.db.get(canvasPins.threadId),
      ctx.db.get(canvasPins.activityId),
    ])
    if (
      thread && activity && thread.userId === userId && activity.userId === userId
      && activity.threadId === thread._id
      && sameStoredTeachingRef(teachingRef, thread.teachingExecutionRef)
      && sameStoredTeachingRef(teachingRef, activity.teachingExecutionRef)
    ) {
      await writeLearnActivityEvent(ctx, {
        userId,
        threadId: thread._id,
        activityId: activity._id,
        eventType: 'assistance',
        eventVersion: 'assistance.v1',
        sourceVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        contractVersion: activity.contractVersion,
        semanticKey: `opportunity:${String(targetOpportunity._id)}:assistance:${args.idempotencyKey}`,
        occurredAt: now,
        reasonCode: args.supportKind,
        outcomeCode: 'recorded',
        metadata: {
          activityClass: activity.activityClass,
          boundaryOrdinal: activity.boundaryOrdinal,
          planRevision: activity.planRevision,
          assistanceLevel: args.supportKind === 'answer_reveal' ? 'reveal' : 'hint',
        },
      })
    }
  }

  return learnOpportunityAssistanceResultSchema.parse({
    status: 'delivered',
    version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
    policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    assessmentOpportunityId: targetOpportunity._id,
    deliveryExposureId,
    supportKind: args.supportKind,
    assistanceState: 'assisted',
    assistanceRevision: nextAssistanceRevision,
    deliveredAt: now,
    contaminated: false,
    replayed: false,
  })
}

function parseSupportKindFromProvenance(provenanceVersion: string): LearnSubstantiveSupportKind {
  const match = /^learn-v2\.opportunity-assistance\.([a-z_]+)\.v\d+$/.exec(provenanceVersion)
  if (match && (LEARN_V2_SUBSTANTIVE_SUPPORT_KINDS as readonly string[]).includes(match[1]!)) {
    return match[1] as LearnSubstantiveSupportKind
  }
  if (provenanceVersion.includes('reveal')) return 'answer_reveal'
  if (provenanceVersion.includes('worked')) return 'worked_example'
  if (provenanceVersion.includes('faded')) return 'faded_example'
  return 'progressive_hint'
}

function mapOpportunityPhaseForDerivation(
  phase: Doc<'learnAssessmentOpportunities'>['phase'],
): 'teaching' | 'ready' | 'test_open' | 'submitted_sealed' | 'scoring_pending' | 'scored_pass' | 'scored_fail' | 'abandoned' | 'cancelled' | 'invalid' {
  if (phase === 'preparing') return 'ready'
  if (phase === 'retryable_failure' || phase === 'reconciliation_required') return 'scoring_pending'
  return phase
}

export async function sealPhaseDSubmissionAuthority(
  ctx: MutationCtx,
  userId: string,
  input: {
    opportunity: Doc<'learnAssessmentOpportunities'>
    response: Doc<'learnResponses'>
    session: Doc<'studySessions'> | null
    now: number
  },
): Promise<{
  assistanceSnapshot: LearnAssistanceSnapshot
  validitySnapshot: LearnValiditySnapshot
  currentEligibility: 'eligible' | 'excluded' | 'unknown'
}> {
  const { opportunity, response, session, now } = input
  if (response.scopeKind !== 'v2' || !('assessmentOpportunityId' in response)) {
    throw new Error('Learn Phase D submission requires an assessment opportunity response')
  }

  const opportunityExposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('assessmentOpportunityId', opportunity._id))
    .take(MAX_EXPOSURES_READ + 1)

  const catalog = await ctx.db.query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()
  const catalogHistoryComplete = catalog?.historyCompleteness === 'prospective_complete'
    && Boolean(catalog.historyCoverageWatermark)

  let historyComplete = catalogHistoryComplete && opportunityExposures.length <= MAX_EXPOSURES_READ
  const events: Array<
    | {
      kind: 'substantive_support'
      supportKind: LearnSubstantiveSupportKind
      occurredAt: number
      targetScope: 'this_opportunity' | 'prior_teaching_distinct_case' | 'post_seal_separate_practice'
      deliveryRef: string
    }
    | {
      kind: 'help_requested_denied'
      occurredAt: number
      reasonCode: string
    }
  > = []

  let earliestHintAt: number | null = null
  let earliestRevealAt: number | null = null

  for (const exposure of opportunityExposures) {
    if (exposure._id === opportunity.deliveryGrantId) continue
    if (exposure.status === 'requested_denied' || exposure.purpose === 'assistance_requested_denied') {
      events.push({
        kind: 'help_requested_denied',
        occurredAt: exposure.serverTime,
        reasonCode: 'assistance_requested_denied',
      })
      continue
    }
    if (exposure.status === 'possible' || exposure.status === 'unknown') {
      historyComplete = false
      continue
    }
    if (
      ['granted', 'acknowledged', 'known'].includes(exposure.status)
      && ['teaching', 'practice', 'feedback'].includes(exposure.purpose)
    ) {
      const supportKind = parseSupportKindFromProvenance(exposure.provenanceVersion)
      const isPostSeal = exposure.serverTime > response.acceptedAt
      events.push({
        kind: 'substantive_support',
        supportKind,
        occurredAt: exposure.serverTime,
        targetScope: isPostSeal ? 'post_seal_separate_practice' : 'this_opportunity',
        deliveryRef: String(exposure._id),
      })
      if (!isPostSeal) {
        if (supportKind === 'answer_reveal') {
          earliestRevealAt = earliestRevealAt === null ? exposure.serverTime : Math.min(earliestRevealAt, exposure.serverTime)
        }
        else {
          earliestHintAt = earliestHintAt === null ? exposure.serverTime : Math.min(earliestHintAt, exposure.serverTime)
        }
      }
    }
  }

  // Check whether the case was exposed outside this opportunity before acceptance.
  const caseId = opportunity.assessmentPins.kind === 'measurement'
    ? opportunity.assessmentPins.itemPins.caseId
    : opportunity.assessmentPins.caseId
  const caseRow = await ctx.db.get(caseId)
  let caseNovelty: 'distinct_unexposed' | 'same_case_exposed' | 'paraphrase_exposed' | 'unknown' = 'distinct_unexposed'
  if (!caseRow || caseRow.userId !== userId || (!caseRow.identityValidationId && !caseRow.artifactIdentityValidationId)) {
    caseNovelty = 'unknown'
  }
  else {
    const caseExposures = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_caseId_and_serverTime', q =>
        q.eq('userId', userId).eq('caseId', caseId))
      .take(MAX_EXPOSURES_READ + 1)
    if (caseExposures.length > MAX_EXPOSURES_READ) {
      caseNovelty = 'unknown'
    }
    else {
      for (const exposure of caseExposures) {
        if (exposure.assessmentOpportunityId === opportunity._id) continue
        if (exposure.status === 'requested_denied' || exposure.purpose === 'assistance_requested_denied') continue
        if (exposure.serverTime > response.acceptedAt) continue
        if (exposure.status === 'possible' || exposure.status === 'unknown') {
          caseNovelty = 'unknown'
          break
        }
        caseNovelty = 'same_case_exposed'
        break
      }
    }
  }

  const purposeKind = opportunity.purpose.kind
  let derivedAssistanceState: 'unassisted' | 'assisted' | 'unknown'
  let derivedMasteryEligible = response.validitySnapshot.masteryEligible
  let derivedMeasurementEligible = response.validitySnapshot.measurementEligible
  let derivedReasons = [...response.validitySnapshot.exclusionReasons]

  if (purposeKind === 'calibration') {
    const hasPreSealSupport = events.some(e => e.kind === 'substantive_support' && e.targetScope === 'this_opportunity' && e.occurredAt <= response.acceptedAt)
    derivedAssistanceState = !historyComplete ? 'unknown' : hasPreSealSupport ? 'assisted' : 'unassisted'
    if (derivedAssistanceState !== 'unassisted' || caseNovelty !== 'distinct_unexposed') {
      derivedMasteryEligible = false
      derivedReasons.push('calibration_nonqualifying')
    }
  }
  else {
    const derived = deriveApplicationAssistance({
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      opportunityPurpose: purposeKind,
      phase: mapOpportunityPhaseForDerivation(opportunity.phase),
      caseNovelty,
      historyComplete,
      sealedAt: response.acceptedAt,
      events,
    })
    derivedAssistanceState = derived.assistanceState
    if (purposeKind === 'measurement_cold') {
      derivedMasteryEligible = false
      derivedMeasurementEligible = derived.measurementEligible && response.validitySnapshot.measurementEligible
      if (!derivedMeasurementEligible) derivedReasons.push(...derived.reasonCodes)
    }
    else if (purposeKind === 'measurement_delayed') {
      derivedMeasurementEligible = derived.measurementEligible && response.validitySnapshot.measurementEligible
      derivedMasteryEligible = derived.retainedPromotionEligible && response.validitySnapshot.masteryEligible && !derived.contaminated
      if (!derivedMasteryEligible || !derivedMeasurementEligible) derivedReasons.push(...derived.reasonCodes)
    }
    else if (purposeKind === 'retained_transfer') {
      derivedMeasurementEligible = false
      derivedMasteryEligible = derived.retainedPromotionEligible && response.validitySnapshot.masteryEligible && !derived.contaminated
      if (!derivedMasteryEligible) derivedReasons.push(...derived.reasonCodes)
    }
    else {
      // independent_application:
      derivedMeasurementEligible = false
      const eligibleForMastery = (derived.independentCreditEligible || derived.guidedCreditEligible)
        && caseNovelty === 'distinct_unexposed'
      derivedMasteryEligible = eligibleForMastery
        && !derived.contaminated
        && derived.assistanceState !== 'unknown'
        && !response.validitySnapshot.exclusionReasons.includes('outside_window')
      if (!derivedMasteryEligible) derivedReasons.push(...derived.reasonCodes)
    }
  }

  derivedReasons = [...new Set(derivedReasons)].slice(0, 16)
  const assistanceSnapshot = parseLearnContract(learnAssistanceSnapshotSchema, {
    ...response.assistanceSnapshot,
    policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
    state: derivedAssistanceState,
    assistanceRevision: session?.assistanceRevision ?? response.assistanceSnapshot.assistanceRevision,
    substantiveHintUsedAt: earliestHintAt,
    answerRevealedAt: earliestRevealAt,
    priorExposure: caseNovelty === 'same_case_exposed'
      ? 'known'
      : caseNovelty === 'distinct_unexposed' && historyComplete
        ? 'prospectively_unexposed'
        : 'unknown',
  })

  const validityStatus = derivedMeasurementEligible || derivedMasteryEligible ? 'valid' as const : 'excluded' as const
  const validitySnapshot = parseLearnContract(learnValiditySnapshotSchema, {
    policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
    status: validityStatus,
    measurementEligible: derivedMeasurementEligible,
    masteryEligible: derivedMasteryEligible,
    exclusionReasons: validityStatus === 'valid' ? [] : derivedReasons,
  })
  const currentEligibility = validityStatus === 'valid' ? 'eligible' as const : 'excluded' as const

  await ctx.db.patch(response._id, {
    assistanceSnapshot,
    validitySnapshot,
    currentEligibility,
  })

  if (session?.formativeStageState && !session.formativeStageState.sealed) {
    await patchLearnSession(ctx, session, {
      formativeStageState: {
        ...session.formativeStageState,
        sealed: true,
        ...(session.formativeStageState.teachBack === 'seal_wait' ? { teachBack: 'open' as const } : {}),
      },
    })
  }

  const workKind: ProtectedWorkKind = purposeKind === 'calibration' ? 'calibration_scoring' : 'sealed_submission'
  const planPins = opportunity.contextPins.kind === 'calibration'
    ? {}
    : {
        studyPlanId: opportunity.contextPins.studyPlanId,
        studyPlanRevisionId: opportunity.contextPins.studyPlanRevisionId,
        ...(opportunity.contextPins.kind === 'session' ? { studySessionId: opportunity.contextPins.studySessionId } : {}),
      }

  await registerProtectedWorkLink(ctx, {
    userId,
    learningVoidId: opportunity.learningVoidId,
    blueprintRevisionId: opportunity.blueprintRevisionId,
    ...planPins,
    workKind,
    assessmentOpportunityId: opportunity._id,
    submissionId: response._id,
    ...(opportunity.scoringJobId ? { scoringJobId: opportunity.scoringJobId } : {}),
    ...(opportunity.teachingExecutionRef ? { teachingEpochPin: opportunity.teachingExecutionRef } : {}),
    now,
  })

  return { assistanceSnapshot, validitySnapshot, currentEligibility }
}

export function buildTypedRemedialCause(input: {
  kind: MasteryRemedialCauseKind
  attemptId?: Id<'masteryAttempts'>
  assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  submissionId?: Id<'learnResponses'>
  scorePercent: number
  assisted: boolean
  criterionResults: ReadonlyArray<{ key: string, awarded: boolean }>
  misconceptionTags: readonly string[]
  recordedAt: number
}): MasteryRemedialCause {
  const failedCriterionKeys: string[] = []
  const seenCriteria = new Set<string>()
  for (const row of input.criterionResults) {
    if (row.awarded) continue
    const normalized = normalizeContractKey(row.key)
    if (!normalized || seenCriteria.has(normalized)) continue
    seenCriteria.add(normalized)
    failedCriterionKeys.push(normalized)
    if (failedCriterionKeys.length >= 8) break
  }

  const safeMisconceptions: string[] = []
  const seenTags = new Set<string>()
  for (const tag of input.misconceptionTags) {
    const normalized = normalizeContractKey(tag)
    if (!normalized || !(ADAPTIVE_MISCONCEPTION_TAGS as readonly string[]).includes(normalized) || seenTags.has(normalized)) continue
    seenTags.add(normalized)
    safeMisconceptions.push(normalized)
    if (safeMisconceptions.length >= 8) break
  }

  const candidate: MasteryRemedialCause = {
    version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
    kind: input.kind,
    ...(input.attemptId ? { attemptId: input.attemptId } : {}),
    ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
    ...(input.submissionId ? { submissionId: input.submissionId } : {}),
    scorePercent: input.scorePercent,
    assisted: input.assisted,
    failedCriterionKeys,
    ...(safeMisconceptions.length > 0 ? { misconceptionTags: safeMisconceptions } : {}),
    recordedAt: input.recordedAt,
  }
  parseLearnMasteryRemedialCause(candidate)
  return candidate
}

export async function buildPriorInstructionPin(
  ctx: ReadCtx,
  userId: string,
  input: {
    studySessionId: Id<'studySessions'>
    sessionContentId: Id<'sessionContent'>
    contentRevision: number
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    assessmentPins?: Doc<'learnAssessmentOpportunities'>['assessmentPins']
    pinnedAt: number
  },
): Promise<MasteryPriorInstructionPin> {
  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', input.sessionContentId))
    .take(17)

  const teachingCaseRefs: string[] = []
  const seenRefs = new Set<string>()
  let applicationCaseRef: string | undefined

  for (const block of blocks) {
    const rawRef = block.caseAlias ?? block.surfaceId
    const normalized = normalizeContractKey(rawRef)
    if (
      block.caseRole === 'independent_application_b'
      || block.kind === 'independent_application'
      || block.surfaceRole === 'independent_application_prompt'
    ) {
      if (normalized && !applicationCaseRef) applicationCaseRef = normalized
      continue
    }
    if (
      block.caseRole === 'worked_example_a'
      || block.caseRole === 'faded_practice_p'
      || block.kind === 'worked_example'
      || block.kind === 'faded_example'
    ) {
      if (normalized && !seenRefs.has(normalized) && teachingCaseRefs.length < 8) {
        seenRefs.add(normalized)
        teachingCaseRefs.push(normalized)
      }
    }
  }

  if (!applicationCaseRef && input.assessmentPins?.kind === 'session_application') {
    const caseRow = await ctx.db.get(input.assessmentPins.caseId)
    const normalized = normalizeContractKey(caseRow?.caseKey)
    if (normalized) applicationCaseRef = normalized
  }

  const pin: MasteryPriorInstructionPin = {
    version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
    studySessionId: input.studySessionId,
    sessionContentId: input.sessionContentId,
    contentRevision: input.contentRevision,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    ...(teachingCaseRefs.length > 0 ? { teachingCaseRefs } : {}),
    ...(applicationCaseRef ? { applicationCaseRef } : {}),
    pinnedAt: input.pinnedAt,
  }
  parseLearnMasteryPriorInstructionPin(pin)
  return pin
}

export type CalibrationCreditRevocationResult = {
  invalidated: boolean
  reasonCode: 'none' | 'failed_application' | 'assisted_compact_outcome' | 'eligible_delayed_failure'
  restoreMinutes: number
  originalEstimatedMinutes: number
  completedCompactMinutes: number
  workloadProofAttemptId?: Id<'masteryAttempts'>
}

export function evaluateCalibrationCreditRevocation(input: {
  attemptKind: 'calibration' | 'independent_application' | 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'
  previousState: MasteryState
  priorSchedulingPriority?: 'remediation' | 'standard' | 'deprioritized'
  assisted: boolean
  remediationTriggered: boolean
  session?: Pick<Doc<'studySessions'>, 'workloadTreatment' | 'originalEstimatedMinutes' | 'effectiveDurationMinutes' | 'workloadProofAttemptId'> | null
  objectiveEstimatedMinutes?: number
}): CalibrationCreditRevocationResult {
  const originalEstimatedMinutes = Math.max(
    MIN_SESSION_MINUTES,
    Math.min(480, Math.round(input.session?.originalEstimatedMinutes ?? input.objectiveEstimatedMinutes ?? 30)),
  )
  const wasCompact = input.session?.workloadTreatment === 'calibration_compact'
  const completedCompactMinutes = wasCompact
    ? Math.max(0, Math.round(input.session?.effectiveDurationMinutes ?? MIN_SESSION_MINUTES))
    : 0
  const hadCalibrationCredit = wasCompact
    || input.previousState === 'provisionally_known'
    || input.priorSchedulingPriority === 'deprioritized'

  if (!hadCalibrationCredit) {
    return {
      invalidated: false,
      reasonCode: 'none',
      restoreMinutes: originalEstimatedMinutes,
      originalEstimatedMinutes,
      completedCompactMinutes,
    }
  }

  if (input.attemptKind === 'retained_transfer' || input.attemptKind === 'measurement_delayed') {
    if (input.remediationTriggered) {
      return {
        invalidated: true,
        reasonCode: 'eligible_delayed_failure',
        restoreMinutes: deriveCalibrationRestorationMinutes(originalEstimatedMinutes, completedCompactMinutes),
        originalEstimatedMinutes,
        completedCompactMinutes,
        ...(input.session?.workloadProofAttemptId ? { workloadProofAttemptId: input.session.workloadProofAttemptId } : {}),
      }
    }
    return {
      invalidated: false,
      reasonCode: 'none',
      restoreMinutes: originalEstimatedMinutes,
      originalEstimatedMinutes,
      completedCompactMinutes,
    }
  }

  if (input.attemptKind === 'independent_application') {
    if (input.remediationTriggered) {
      return {
        invalidated: true,
        reasonCode: 'failed_application',
        restoreMinutes: deriveCalibrationRestorationMinutes(originalEstimatedMinutes, completedCompactMinutes),
        originalEstimatedMinutes,
        completedCompactMinutes,
        ...(input.session?.workloadProofAttemptId ? { workloadProofAttemptId: input.session.workloadProofAttemptId } : {}),
      }
    }
    if (input.assisted) {
      return {
        invalidated: true,
        reasonCode: 'assisted_compact_outcome',
        restoreMinutes: deriveCalibrationRestorationMinutes(originalEstimatedMinutes, completedCompactMinutes),
        originalEstimatedMinutes,
        completedCompactMinutes,
        ...(input.session?.workloadProofAttemptId ? { workloadProofAttemptId: input.session.workloadProofAttemptId } : {}),
      }
    }
  }

  return {
    invalidated: false,
    reasonCode: 'none',
    restoreMinutes: originalEstimatedMinutes,
    originalEstimatedMinutes,
    completedCompactMinutes,
  }
}

export type FollowUpPlacementCapacityRequest = {
  userId: string
  kind: 'review' | 'retained_review'
  followUpReason: 'remediation' | 'assisted_review' | 'calibration_restoration' | 'retained_check'
  plan: Doc<'studyPlanRevisions'>
  objective: Doc<'learnObjectives'>
  blueprint: Doc<'learnBlueprintRevisions'>
  voidRow: Doc<'learningVoids'>
  earliestStartAt: number
  earliestLocalDate: string
  timezone: string
  durationMinutes: number
  now: number
}

export type FollowUpPlacementCapacityDecision =
  | {
    feasible: true
    startUtcMs: number
    endUtcMs: number
    durationMinutes: number
    reasonCodes: string[]
  }
  | {
    feasible: false
    reasonCodes: string[]
  }

export type FollowUpWorkloadCapacityHook = (
  ctx: MutationCtx,
  request: FollowUpPlacementCapacityRequest,
) => Promise<FollowUpPlacementCapacityDecision>

function localPartsAt(utcMs: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(utcMs)
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? ''
  const weekdayMap: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }
  return {
    localDate: `${get('year')}-${get('month')}-${get('day')}`,
    weekday: weekdayMap[get('weekday')] ?? 1,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  }
}

function localTimeToUtcMs(localDate: string, timeHHMM: string, timezone: string): number {
  const [year, month, day] = localDate.split('-').map(Number)
  const [hour, minute] = timeHHMM.split(':').map(Number)
  const targetUtc = Date.UTC(year!, month! - 1, day!, hour!, minute!)
  const offset = (instant: number) => {
    const p = localPartsAt(instant, timezone)
    const [py, pm, pd] = p.localDate.split('-').map(Number)
    return Date.UTC(py!, pm! - 1, pd!, p.hour, p.minute) - instant
  }
  let instant = targetUtc
  for (let i = 0; i < 2; i++) instant = targetUtc - offset(instant)
  return instant
}

export async function defaultFollowUpWorkloadCapacityHook(
  ctx: MutationCtx,
  request: FollowUpPlacementCapacityRequest,
): Promise<FollowUpPlacementCapacityDecision> {
  if (request.plan.feasibility === 'infeasible') {
    return { feasible: false, reasonCodes: ['plan_infeasible'] }
  }
  if (request.kind === 'retained_review') {
    const dedicated = await readLearnDedicatedCheckCapacity(ctx, request.userId, request.plan, request.plan)
    if (dedicated !== 'available') {
      return { feasible: false, reasonCodes: ['retained_review_capacity_unmet'] }
    }
  }

  // If the plan revision pins an explicit scheduling input snapshot, find a real conflict-free slot.
  if (request.plan.inputSnapshot) {
    let parsedInput: {
      timezone: string
      targetLocalDate: string | null
      minRestMinutes: number
      availability: Array<{ weekday: number, start: string, end: string }>
      blackoutDates: string[]
    } | null = null
    try {
      const raw: unknown = JSON.parse(request.plan.inputSnapshot)
      const v2 = studyPlanSchedulingInputV2Schema.safeParse(raw)
      if (v2.success) {
        parsedInput = v2.data
      }
      else {
        const v1 = legacyPlanSchedulingInputSnapshotSchema.safeParse(raw)
        if (v1.success) parsedInput = v1.data
      }
    }
    catch {
      parsedInput = null
    }

    if (parsedInput) {
      const existingSessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', request.userId).eq('studyPlanRevisionId', request.plan._id))
        .take(MAX_SESSIONS_CAPACITY_READ)
      const occupied = existingSessions
        .filter(row => row.status === 'planned' || row.status === 'ready' || row.status === 'in_progress')
        .map(row => ({
          start: row.scheduledStartAt,
          end: row.scheduledEndAt ?? (row.scheduledStartAt + MIN_SESSION_MINUTES * 60_000),
        }))
        .sort((a, b) => a.start - b.start)

      const blackout = new Set(parsedInput.blackoutDates)
      const restMs = parsedInput.minRestMinutes * 60_000
      const durationMs = request.durationMinutes * 60_000
      const maxSearchDays = 30

      for (let dayOffset = 0; dayOffset <= maxSearchDays; dayOffset++) {
        const candidateDate = addCalendarDays(request.earliestLocalDate, dayOffset)
        if (parsedInput.targetLocalDate && candidateDate > parsedInput.targetLocalDate) {
          break
        }
        if (blackout.has(candidateDate)) continue
        const dayNoonUtc = localTimeToUtcMs(candidateDate, '12:00', parsedInput.timezone)
        const weekday = localPartsAt(dayNoonUtc, parsedInput.timezone).weekday
        const windows = parsedInput.availability
          .filter(window => window.weekday === weekday)
          .sort((a, b) => a.start.localeCompare(b.start))
        for (const window of windows) {
          const windowStart = localTimeToUtcMs(candidateDate, window.start, parsedInput.timezone)
          const windowEnd = localTimeToUtcMs(candidateDate, window.end, parsedInput.timezone)
          let startMs = Math.max(windowStart, request.earliestStartAt, request.now)
          for (const slot of occupied) {
            if (slot.end + restMs <= startMs) continue
            if (startMs + durationMs <= slot.start - restMs) break
            startMs = Math.max(startMs, slot.end + restMs)
          }
          const endMs = startMs + durationMs
          if (endMs <= windowEnd) {
            return {
              feasible: true,
              startUtcMs: startMs,
              endUtcMs: endMs,
              durationMinutes: request.durationMinutes,
              reasonCodes: ['capacity_available'],
            }
          }
        }
      }
      return {
        feasible: false,
        reasonCodes: [
          request.kind === 'retained_review' ? 'retained_review_capacity_unmet' : 'insufficient_capacity',
        ],
      }
    }
  }

  return {
    feasible: true,
    startUtcMs: request.earliestStartAt,
    endUtcMs: request.earliestStartAt + request.durationMinutes * 60_000,
    durationMinutes: request.durationMinutes,
    reasonCodes: ['capacity_available'],
  }
}

export type RoutedFollowUpResult =
  | {
    status: 'none'
    sessionId: null
    scheduledStartAt: null
    obligationId: null
    reasonCodes: []
  }
  | {
    status: 'placed'
    sessionId: Id<'studySessions'>
    scheduledStartAt: number
    obligationId: Id<'learnEarnedObligations'> | null
    reasonCodes: string[]
  }
  | {
    status: 'pending_obligation'
    sessionId: null
    scheduledStartAt: null
    obligationId: Id<'learnEarnedObligations'> | null
    reasonCodes: string[]
  }

export async function routeScoredFollowUpObligation(
  ctx: MutationCtx,
  input: {
    userId: string
    plan: Doc<'studyPlanRevisions'>
    objective: Doc<'learnObjectives'>
    blueprint: Doc<'learnBlueprintRevisions'>
    voidRow: Doc<'learningVoids'>
    attemptId: Id<'masteryAttempts'>
    outcome: {
      state: MasteryState
      remediation: boolean
      setFirstIndependent: boolean
    }
    calibrationRevocation: CalibrationCreditRevocationResult
    now: number
    timezone: string
    firstIndependentLocalDate?: string
    scheduleContentGeneration?: (sessionId: Id<'studySessions'>) => Promise<void>
    teachingRef?: StoredLearnTeachingExecutionRef
  },
  capacityHook: FollowUpWorkloadCapacityHook = defaultFollowUpWorkloadCapacityHook,
): Promise<RoutedFollowUpResult> {
  const needsRetainedCheck = input.outcome.setFirstIndependent
  const needsRemediationOrReview = input.outcome.remediation
    || input.calibrationRevocation.invalidated
    || input.outcome.state === 'guided'

  if (!needsRetainedCheck && !needsRemediationOrReview) {
    return { status: 'none', sessionId: null, scheduledStartAt: null, obligationId: null, reasonCodes: [] }
  }

  const teachingPatch = input.teachingRef ? { teachingExecutionRef: input.teachingRef } : {}

  // Case 1: Earned retained check -> ALWAYS register durable obligation first so it can never be lost.
  if (needsRetainedCheck) {
    const anchorDate = input.firstIndependentLocalDate ?? localDateAt(input.now, input.timezone)
    const dueLocalDate = addCalendarDays(anchorDate, 7)
    const openAt = Math.max(input.now, localTimeToUtcMs(dueLocalDate, '09:00', input.timezone))
    const closeAt = openAt + 14 * 86_400_000
    const durationMinutes = deriveDelayedCheckBudgetMinutes(input.objective.estimatedMinutes)

    const { obligationId } = await registerEarnedObligation(ctx, {
      userId: input.userId,
      learningVoidId: input.voidRow._id,
      blueprintRevisionId: input.blueprint._id,
      objectiveId: input.objective._id,
      studyPlanId: input.plan.studyPlanId,
      obligationKind: 'retained_check',
      status: 'earned_unmaterialized',
      basisAttemptId: input.attemptId,
      firstIndependentLocalDate: anchorDate,
      timezone: input.timezone,
      horizonDays: 7,
      openAt,
      closeAt,
      ...(input.teachingRef ? { teachingEpochPin: input.teachingRef } : {}),
      now: input.now,
    })

    const decision = await capacityHook(ctx, {
      userId: input.userId,
      kind: 'retained_review',
      followUpReason: 'retained_check',
      plan: input.plan,
      objective: input.objective,
      blueprint: input.blueprint,
      voidRow: input.voidRow,
      earliestStartAt: openAt,
      earliestLocalDate: dueLocalDate,
      timezone: input.timezone,
      durationMinutes,
      now: input.now,
    })

    if (!decision.feasible) {
      await ctx.db.insert('learnPlanAuditEvents', {
        userId: input.userId,
        learningVoidId: input.voidRow._id,
        studyPlanRevisionId: input.plan._id,
        reasonCode: 'followup_obligation_pending_capacity',
        details: JSON.stringify({
          obligationId,
          obligationKind: 'retained_check',
          attemptId: input.attemptId,
          objectiveId: input.objective._id,
          reasonCodes: decision.reasonCodes,
        }),
        createdAt: input.now,
      })
      return {
        status: 'pending_obligation',
        sessionId: null,
        scheduledStartAt: null,
        obligationId,
        reasonCodes: decision.reasonCodes,
      }
    }

    const sessionId = await ctx.db.insert('studySessions', {
      userId: input.userId,
      studyPlanRevisionId: input.plan._id,
      primaryObjectiveId: input.objective._id,
      status: 'planned',
      revision: 1,
      scheduledStartAt: decision.startUtcMs,
      scheduledEndAt: decision.endUtcMs,
      timezone: input.timezone,
      placementKind: 'retained_review',
      schedulingPriority: 'overdue_retained_review',
      schedulerVersion: 'learn-v2.mastery-followup.v2',
      effectiveDurationMinutes: decision.durationMinutes,
      originalEstimatedMinutes: input.objective.estimatedMinutes ?? 30,
      workloadTreatment: 'standard',
      teachingPurpose: 'review',
      followUpReason: 'scheduled_review',
      basisAttemptId: input.attemptId,
      placementId: `mastery-followup:${input.attemptId}`,
      auditReasonCode: `mastery_followup:${input.attemptId}`,
      ...teachingPatch,
    })

    await materializeEarnedObligation(ctx, {
      userId: input.userId,
      obligationId,
      studySessionId: sessionId,
      openAt: decision.startUtcMs,
      closeAt,
      now: input.now,
    })

    return {
      status: 'placed',
      sessionId,
      scheduledStartAt: decision.startUtcMs,
      obligationId,
      reasonCodes: decision.reasonCodes,
    }
  }

  // Case 2: Remediation, calibration restoration, or assisted review follow-up.
  const followUpReason = input.calibrationRevocation.invalidated
    ? 'calibration_restoration' as const
    : input.outcome.remediation
      ? 'remediation' as const
      : 'assisted_review' as const
  const teachingPurpose = input.outcome.remediation || input.calibrationRevocation.invalidated
    ? 'remediation' as const
    : 'review' as const
  const durationMinutes = input.calibrationRevocation.invalidated
    ? Math.max(MIN_SESSION_MINUTES, Math.min(60, input.calibrationRevocation.restoreMinutes))
    : Math.max(MIN_SESSION_MINUTES, Math.min(60, input.objective.estimatedMinutes ?? 30))
  const earliestLocalDate = localDateAt(input.now, input.timezone)

  const decision = await capacityHook(ctx, {
    userId: input.userId,
    kind: 'review',
    followUpReason,
    plan: input.plan,
    objective: input.objective,
    blueprint: input.blueprint,
    voidRow: input.voidRow,
    earliestStartAt: input.now,
    earliestLocalDate,
    timezone: input.timezone,
    durationMinutes,
    now: input.now,
  })

  if (!decision.feasible) {
    // Absence of feasible placement leaves an explicit pending obligation, NEVER an ad hoc shell!
    await ctx.db.insert('learnPlanAuditEvents', {
      userId: input.userId,
      learningVoidId: input.voidRow._id,
      studyPlanRevisionId: input.plan._id,
      reasonCode: 'followup_obligation_pending_capacity',
      details: JSON.stringify({
        followUpReason,
        teachingPurpose,
        attemptId: input.attemptId,
        objectiveId: input.objective._id,
        requiredMinutes: durationMinutes,
        calibrationCreditInvalidated: input.calibrationRevocation.invalidated,
        reasonCodes: decision.reasonCodes,
      }),
      createdAt: input.now,
    })
    return {
      status: 'pending_obligation',
      sessionId: null,
      scheduledStartAt: null,
      obligationId: null,
      reasonCodes: decision.reasonCodes,
    }
  }

  const sessionId = await ctx.db.insert('studySessions', {
    userId: input.userId,
    studyPlanRevisionId: input.plan._id,
    primaryObjectiveId: input.objective._id,
    status: 'planned',
    revision: 1,
    scheduledStartAt: decision.startUtcMs,
    scheduledEndAt: decision.endUtcMs,
    timezone: input.timezone,
    placementKind: 'review',
    schedulingPriority: (input.outcome.remediation || input.calibrationRevocation.invalidated)
      ? 'prerequisite_remediation'
      : 'due_review',
    schedulerVersion: 'learn-v2.mastery-followup.v2',
    effectiveDurationMinutes: decision.durationMinutes,
    originalEstimatedMinutes: input.objective.estimatedMinutes ?? 30,
    workloadTreatment: 'standard',
    teachingPurpose,
    followUpReason: followUpReason === 'assisted_review' ? 'guided_review' : 'scored_remediation',
    basisAttemptId: input.attemptId,
    placementId: `mastery-followup:${input.attemptId}`,
    auditReasonCode: `mastery_followup:${input.attemptId}`,
    ...teachingPatch,
  })

  if (input.scheduleContentGeneration) {
    await input.scheduleContentGeneration(sessionId)
  }

  return {
    status: 'placed',
    sessionId,
    scheduledStartAt: decision.startUtcMs,
    obligationId: null,
    reasonCodes: decision.reasonCodes,
  }
}

export async function settleOpportunityProtectedWork(
  ctx: MutationCtx,
  input: {
    userId: string
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
    studySessionId?: Id<'studySessions'>
    terminalDisposition: LearnTerminalDisposition
    now: number
  },
): Promise<{ settledCount: number }> {
  const linkIds = new Set<Id<'learnProtectedWorkLinks'>>()
  if (input.assessmentOpportunityId) {
    const byOpp = await ctx.db.query('learnProtectedWorkLinks')
      .withIndex('by_userId_and_assessmentOpportunityId', q =>
        q.eq('userId', input.userId).eq('assessmentOpportunityId', input.assessmentOpportunityId!))
      .take(MAX_PROTECTED_LINKS_SETTLE)
    for (const row of byOpp) if (row.status === 'active') linkIds.add(row._id)
  }
  if (input.submissionId) {
    const bySub = await ctx.db.query('learnProtectedWorkLinks')
      .withIndex('by_userId_and_submissionId', q =>
        q.eq('userId', input.userId).eq('submissionId', input.submissionId!))
      .take(MAX_PROTECTED_LINKS_SETTLE)
    for (const row of bySub) if (row.status === 'active') linkIds.add(row._id)
  }
  if (input.studySessionId) {
    const bySession = await ctx.db.query('learnProtectedWorkLinks')
      .withIndex('by_userId_and_studySessionId', q =>
        q.eq('userId', input.userId).eq('studySessionId', input.studySessionId!))
      .take(MAX_PROTECTED_LINKS_SETTLE)
    for (const row of bySession) {
      if (row.status === 'active' && (
        !input.assessmentOpportunityId
        || row.assessmentOpportunityId === input.assessmentOpportunityId
        || row.workKind === 'admitted_session'
      )) {
        linkIds.add(row._id)
      }
    }
  }
  let settledCount = 0
  for (const linkId of linkIds) {
    const result = await settleProtectedWorkLink(ctx, {
      userId: input.userId,
      linkId,
      terminalDisposition: input.terminalDisposition,
      now: input.now,
    })
    if (!result.alreadyTerminal) settledCount += 1
  }
  return { settledCount }
}

export async function settleOpportunityProtectedWorkAndObligations(
  ctx: MutationCtx,
  input: {
    userId: string
    opportunity: Doc<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
    sessionContentId?: Id<'sessionContent'>
    terminalDisposition: LearnTerminalDisposition
    now: number
  },
): Promise<{ settledProtectedLinks: number, settledObligations: number }> {
  const studySessionId = input.opportunity.contextPins.kind === 'session'
    ? input.opportunity.contextPins.studySessionId
    : undefined
  const { settledCount: settledProtectedLinks } = await settleOpportunityProtectedWork(ctx, {
    userId: input.userId,
    assessmentOpportunityId: input.opportunity._id,
    submissionId: input.submissionId ?? input.opportunity.submissionId,
    studySessionId,
    terminalDisposition: input.terminalDisposition,
    now: input.now,
  })

  // Settle any active earned obligations associated with delayed / retained checks.
  const obligationIds = new Set<Id<'learnEarnedObligations'>>()
  const byOpp = await ctx.db.query('learnEarnedObligations')
    .withIndex('by_userId_and_assessmentOpportunityId', q =>
      q.eq('userId', input.userId).eq('assessmentOpportunityId', input.opportunity._id))
    .take(MAX_OBLIGATIONS_SETTLE)
  for (const row of byOpp) if (row.status !== 'terminal') obligationIds.add(row._id)

  if (input.opportunity.assignmentId) {
    const byAssignment = await ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_assignmentId', q =>
        q.eq('userId', input.userId).eq('assignmentId', input.opportunity.assignmentId!))
      .take(MAX_OBLIGATIONS_SETTLE)
    for (const row of byAssignment) {
      if (row.status !== 'terminal' && row.horizonDays === input.opportunity.horizonDays) {
        obligationIds.add(row._id)
      }
    }
  }
  if (input.opportunity.purpose.kind === 'retained_transfer') {
    const byBlueprint = await ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', input.userId).eq('blueprintRevisionId', input.opportunity.blueprintRevisionId).eq('status', 'materialized'))
      .take(MAX_OBLIGATIONS_SETTLE)
    for (const row of byBlueprint) {
      if (
        row.objectiveId === input.opportunity.objectiveId
        && row.obligationKind === 'retained_check'
        && (row.basisAttemptId === input.opportunity.purpose.basisAttemptId || row.studySessionId === studySessionId)
      ) {
        obligationIds.add(row._id)
      }
    }
  }

  let settledObligations = 0
  for (const obligationId of obligationIds) {
    const settled = await settleEarnedObligation(ctx, {
      userId: input.userId,
      obligationId,
      terminalDisposition: input.terminalDisposition,
      now: input.now,
    })
    if (!settled.alreadyTerminal) settledObligations += 1
  }

  // Invalidate any Learner Brief snapshots dependent on the scored session content (bounded batch).
  if (input.sessionContentId) {
    const content = await ctx.db.get(input.sessionContentId)
    if (content?.hasLearnerBriefDependencies) {
      await invalidateLearnerBriefDependenciesBatch(
        ctx,
        input.userId,
        { kind: 'session_content', id: input.sessionContentId },
        'authority_changed',
        input.now,
      )
    }
  }

  return { settledProtectedLinks, settledObligations }
}

// Shared calibration & session protected-work hooks for downstream D5/D6/D7 callers.
export async function registerCalibrationScoringProtectedWork(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
    scoringJobId?: Id<'learnJobs'>
    teachingEpochPin?: StoredLearnTeachingExecutionRef
    now?: number
  },
) {
  return await registerProtectedWorkLink(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    workKind: 'calibration_scoring',
    ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
    ...(input.submissionId ? { submissionId: input.submissionId } : {}),
    ...(input.scoringJobId ? { scoringJobId: input.scoringJobId } : {}),
    ...(input.teachingEpochPin ? { teachingEpochPin: input.teachingEpochPin } : {}),
    now: input.now ?? Date.now(),
  })
}

export async function settleCalibrationScoringProtectedWork(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId?: Id<'learningVoids'>
    linkId?: Id<'learnProtectedWorkLinks'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
    scoringJobId?: Id<'learnJobs'>
    terminalDisposition: LearnTerminalDisposition
    now?: number
  },
) {
  const now = input.now ?? Date.now()
  if (input.linkId) {
    const settled = await settleProtectedWorkLink(ctx, {
      userId: input.userId,
      linkId: input.linkId,
      terminalDisposition: input.terminalDisposition,
      now,
    })
    return { settledCount: settled.alreadyTerminal ? 0 : 1 }
  }
  if (input.assessmentOpportunityId || input.submissionId) {
    return await settleOpportunityProtectedWork(ctx, {
      userId: input.userId,
      assessmentOpportunityId: input.assessmentOpportunityId,
      submissionId: input.submissionId,
      terminalDisposition: input.terminalDisposition,
      now,
    })
  }
  if (!input.learningVoidId) {
    return { settledCount: 0 }
  }
  const activeLinks = await ctx.db.query('learnProtectedWorkLinks')
    .withIndex('by_userId_and_learningVoidId_and_status', q =>
      q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId!).eq('status', 'active'))
    .take(MAX_PROTECTED_LINKS_SETTLE)
  let settledCount = 0
  for (const link of activeLinks) {
    if (link.workKind !== 'calibration_scoring') continue
    if (input.scoringJobId && link.scoringJobId !== input.scoringJobId) continue
    const settled = await settleProtectedWorkLink(ctx, {
      userId: input.userId,
      linkId: link._id,
      terminalDisposition: input.terminalDisposition,
      now,
    })
    if (!settled.alreadyTerminal) settledCount += 1
  }
  return { settledCount }
}

export async function registerSessionAdmittedProtectedWork(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studyPlanId: Id<'studyPlans'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySessionId: Id<'studySessions'>
    teachingEpochPin?: StoredLearnTeachingExecutionRef
    now?: number
  },
) {
  return await registerProtectedWorkLink(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    studyPlanId: input.studyPlanId,
    studyPlanRevisionId: input.studyPlanRevisionId,
    workKind: 'admitted_session',
    studySessionId: input.studySessionId,
    ...(input.teachingEpochPin ? { teachingEpochPin: input.teachingEpochPin } : {}),
    now: input.now ?? Date.now(),
  })
}

export async function terminalizeOpportunityForOwner(
  ctx: MutationCtx,
  userId: string,
  args: ObjectType<typeof terminalizeOpportunityAuthorityArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<Infer<typeof terminalizeOpportunityAuthorityResultValidator>> {
  if (!isPhaseDProgressionEnabled(args.flow)) {
    return {
      status: 'unavailable',
      assessmentOpportunityId: args.assessmentOpportunityId,
      reasonCode: 'phase_d_progression_disabled',
    }
  }
  if (!args.idempotencyKey.trim() || args.idempotencyKey.length > 128) {
    throw new Error('Terminalization idempotency key is invalid')
  }
  if (!args.reasonCode.trim() || args.reasonCode.length > 96) {
    throw new Error('Terminalization reason code is invalid')
  }
  if (!await hasLearnV2Access(ctx, userId)) {
    return {
      status: 'rejected',
      assessmentOpportunityId: args.assessmentOpportunityId,
      reasonCode: 'opportunity_unavailable',
    }
  }

  const receiptKey = `terminalize-opportunity:${await privacyDigest(args.idempotencyKey)}`
  const requestFingerprint = await privacyDigest({
    command: 'terminalizeOpportunityAuthority',
    assessmentOpportunityId: args.assessmentOpportunityId,
    expectedRevision: args.expectedRevision,
    disposition: args.disposition,
    reasonCode: args.reasonCode,
    flow: args.flow,
  })
  const prior = await ctx.db.query('learnPlanCommandReceipts')
    .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', receiptKey))
    .unique()
  if (prior) {
    if (prior.command !== 'terminalizeOpportunityAuthority' || prior.requestFingerprint !== requestFingerprint) {
      return {
        status: 'rejected',
        assessmentOpportunityId: args.assessmentOpportunityId,
        reasonCode: 'idempotency_conflict',
      }
    }
    const saved = JSON.parse(prior.response) as {
      disposition: LearnTerminalDisposition
      phase: string
      revision: number
      callbacksFenced: boolean
      settledProtectedLinks: number
    }
    return {
      status: 'terminalized',
      assessmentOpportunityId: args.assessmentOpportunityId,
      disposition: saved.disposition,
      phase: saved.phase,
      revision: saved.revision,
      callbacksFenced: saved.callbacksFenced,
      settledProtectedLinks: saved.settledProtectedLinks,
      replayed: true,
    }
  }

  const opportunity = await ctx.db.get(args.assessmentOpportunityId)
  if (!opportunity || opportunity.userId !== userId) {
    return {
      status: 'rejected',
      assessmentOpportunityId: args.assessmentOpportunityId,
      reasonCode: 'opportunity_unavailable',
    }
  }
  const teachingRef = teachingGuard
    ? requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [opportunity.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(opportunity),
        surface: resolveOpportunityFlow(opportunity, args.flow) === 'canvas' ? 'canvas' : 'other',
      })
    : opportunity.teachingExecutionRef

  if (opportunity.authoritativeAttemptId !== undefined || opportunity.phase === 'scored_pass' || opportunity.phase === 'scored_fail') {
    return {
      status: 'rejected',
      assessmentOpportunityId: opportunity._id,
      reasonCode: 'already_scored',
    }
  }
  if (opportunity.revision !== args.expectedRevision) {
    return {
      status: 'rejected',
      assessmentOpportunityId: opportunity._id,
      reasonCode: 'stale_revision',
    }
  }

  const now = Date.now()
  const nextPhase = args.disposition === 'final_unscored_excluded' ? 'invalid' as const : args.disposition
  const nextRevision = opportunity.revision + 1
  const hasSealed = opportunity.submissionId !== undefined

  if (hasSealed) {
    const response = await ctx.db.get(opportunity.submissionId!)
    if (response && response.userId === userId) {
      await ctx.db.patch(response._id, {
        currentEligibility: 'excluded',
        ...(args.disposition === 'invalid' ? { evidenceStatus: 'evidence_unavailable', invalidatedAt: now } : {}),
      })
    }
    if (opportunity.scoringJobId) {
      const job = await ctx.db.get(opportunity.scoringJobId)
      if (job && job.userId === userId && job.status !== 'succeeded') {
        await ctx.db.patch(job._id, {
          status: 'cancelled',
          leaseToken: undefined,
          leaseExpiresAt: undefined,
          terminalReason: `terminalized_${args.disposition}`,
          revision: job.revision + 1,
          updatedAt: now,
        })
      }
    }
  }

  // Verify the terminal classification confirms callbacks are fenced and revision replacement is unblocked.
  const terminality = classifyOpportunityTerminality({
    phase: nextPhase,
    scoringState: hasSealed ? args.disposition : 'not_submitted',
    hasSealedSubmission: hasSealed,
    callbacksFenced: true,
  })
  if (!terminality.isTerminal || terminality.blocksRevisionReplacement) {
    throw new Error('Opportunity terminalization failed terminality invariant')
  }

  if (hasStoredPilotScope(opportunity)) {
    const fact = args.disposition === 'abandoned'
      ? 'learner_ended' as const
      : args.disposition === 'cancelled'
        ? 'evidence_lost' as const
        : 'scoring_exhausted' as const
    await writePilotCheckDisposition(ctx, opportunity, fact, true)
  }
  else {
    await patchOrdinaryLearnCheckClosure(ctx, opportunity, {
      phase: nextPhase,
      reasonCode: `fenced_${args.disposition}`,
      revision: nextRevision,
    })
  }

  const { settledProtectedLinks } = await settleOpportunityProtectedWorkAndObligations(ctx, {
    userId,
    opportunity,
    submissionId: opportunity.submissionId,
    terminalDisposition: args.disposition,
    now,
  })

  await ctx.db.insert('learnPlanCommandReceipts', {
    userId,
    learningVoidId: opportunity.learningVoidId,
    idempotencyKey: receiptKey,
    command: 'terminalizeOpportunityAuthority',
    requestFingerprint,
    response: JSON.stringify({
      disposition: args.disposition,
      phase: nextPhase,
      revision: nextRevision,
      callbacksFenced: true,
      settledProtectedLinks,
    }),
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
    createdAt: now,
  })

  return {
    status: 'terminalized',
    assessmentOpportunityId: opportunity._id,
    disposition: args.disposition,
    phase: nextPhase,
    revision: nextRevision,
    callbacksFenced: true,
    settledProtectedLinks,
    replayed: false,
  }
}

export function derivePhaseDScoredMasteryOutcome(input: {
  kind: 'calibration' | 'independent_application' | 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'
  scorePercent: number
  previousState: MasteryState
  assistanceSnapshot: LearnAssistanceSnapshot
  validitySnapshot: LearnValiditySnapshot
  currentEligibility: 'eligible' | 'excluded' | 'unknown'
  retainedTimeEligible: boolean
  firstIndependentLocalDate?: string
  attemptLocalDate: string
}) {
  const clean = input.validitySnapshot.status === 'valid' && input.currentEligibility === 'eligible'
  if (input.kind === 'measurement_cold') {
    // Cold-only measurement checks NEVER award mastery.
    return null
  }
  if (!clean || !input.validitySnapshot.masteryEligible || input.assistanceSnapshot.state === 'unknown') {
    return null
  }
  if (input.kind === 'measurement_delayed') {
    if (!input.validitySnapshot.measurementEligible || !input.retainedTimeEligible || input.assistanceSnapshot.state !== 'unassisted') {
      return null
    }
    return deriveMasteryV2({
      kind: 'retained_transfer',
      scorePercent: input.scorePercent,
      assisted: false,
      previousState: input.previousState,
      firstIndependentLocalDate: input.firstIndependentLocalDate,
      attemptLocalDate: input.attemptLocalDate,
    })
  }
  if (input.kind === 'retained_transfer') {
    // Test-only retained checks contaminated by assistance or outside the 7-day rule award NO mastery.
    if (!input.retainedTimeEligible || input.assistanceSnapshot.state !== 'unassisted') {
      return null
    }
    return deriveMasteryV2({
      kind: 'retained_transfer',
      scorePercent: input.scorePercent,
      assisted: false,
      previousState: input.previousState,
      firstIndependentLocalDate: input.firstIndependentLocalDate,
      attemptLocalDate: input.attemptLocalDate,
    })
  }
  return deriveMasteryV2({
    kind: input.kind,
    scorePercent: input.scorePercent,
    assisted: input.assistanceSnapshot.state === 'assisted',
    previousState: input.previousState,
    firstIndependentLocalDate: input.firstIndependentLocalDate,
    attemptLocalDate: input.attemptLocalDate,
  })
}

export function resolveOpportunityAssistancePolicyVersion(
  snapshotPolicyVersion: string,
): LearnAssistancePolicyVersion {
  return snapshotPolicyVersion === LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION
    ? LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION
    : LEARN_V2_ASSISTANCE_LEGACY_POLICY_VERSION
}
