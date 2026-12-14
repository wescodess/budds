import { getLearnSession } from './learnV2SessionStates'
import { getLiveFolder } from './folderAncestry'
import { z } from 'zod'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import { LEARN_MEASUREMENT_ITEM_LIMITS as itemLimits } from '../../shared/learn-v2-measurement-item-limits'
import { responsePrivacyReadContext, privacyRead } from './learnV2PrivacyReadContext'
import { v, type PropertyValidators, type ObjectType } from 'convex/values'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { hasLearnCarriedSessionAuthority, hasLearnReflowPlanAuthority } from './learnV2FixedChecks'
import { matchesEndedSealedCanvasThread, readLearnAssessmentPlanPin } from './learnV2PlanPins'
import { matchesLearnCanvasThreadRevision } from './learnV2CanvasBinding'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx, MutationCtx } from '../_generated/server'
import { requireAuth } from './auth'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_LIMITS as storageLimits } from '../../shared/learn-v2-measurement-storage-manifest'
import { canonicalPrivacyJson, legacyResponseAvailable, retainedResponsePayload } from './learnV2ResponsePrivacy'
import {
  LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, learnAssessmentDisclosureContextSchema,
  projectAttemptHistory, projectDeliveredAssessment, projectObjectiveSummary, type LearnAssessmentDisclosureContext,
} from '../../shared/learn-v2-assessment-disclosure'
import { LEARN_V2_DELAYED_CHECK_VERSION, learnAssessmentPurposeSchema } from '../../shared/learn-v2-delayed-check'
import { learnAssessmentPinsSchema, learnV2ScopeSchema } from '../../shared/learn-v2-measurement'
import { masteryStateValidator } from '../../shared/learn-v2-mastery'
import { responseStateValidator } from './learnV2PublicContract'
import { adaptiveActivityFallbackForReason } from '../../shared/learn-adaptive-activity-registry'
import { adaptiveFixedNextPlanValidator, adaptiveOverrideOptionValidator } from '../../shared/learn-adaptive-controls'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../../shared/adaptive-v2-pilot-policy'
import { EQUAL_GROUPS_RENDERER, isEqualGroupsRenderer } from './learnV2EqualGroupsPack'
import { hasStoredPilotScope, pilotMarkerForOwner, readPilotSpace } from './learnV2PilotBoundary'
import { projectSchedulingSnapshot } from './learnV2SchedulingProjection'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { requireTreatmentTeachingRef, sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { hasStoredPublicSourceProvenance } from './learnPhaseGSourceAuthority'
import {
  isContentPublicSourceAuthorityRequired,
  isDownstreamPublicSourceWithdrawn,
  verifySessionContentPublicSourcesLive,
} from './learnPhaseGDownstreamAuthority'

type ReadCtx = QueryCtx | MutationCtx
export const disclosureLiterals = <const T extends string>(values: readonly T[]) => v.union(...values.map(value => v.literal(value)))
const nullableString = v.union(v.string(), v.null())
export const pageFields = { isDone: v.boolean(), continueCursor: v.string(), splitCursor: v.optional(v.union(v.string(), v.null())), pageStatus: v.optional(v.union(disclosureLiterals(['SplitRecommended', 'SplitRequired']), v.null())) }

// The validator is also the field allowlist; adding a storage field cannot
// enlarge a public document projection.
export function projectFields<T extends PropertyValidators>(fields: T, row: ObjectType<T>): ObjectType<T> {
  return Object.fromEntries(Object.keys(fields).flatMap(key => {
    const value = row[key as keyof typeof row]
    return value === undefined ? [] : [[key, value]]
  })) as ObjectType<T>
}

const voidStatus = disclosureLiterals(['draft', 'sourcing', 'source_review', 'map_review', 'calibration', 'plan_review', 'scheduled', 'active', 'completed', 'paused', 'needs_attention', 'failed', 'archived'])
export const voidSummary = v.object({
  _id: v.id('learningVoids'), folderId: v.id('folders'), title: v.string(), status: voidStatus,
  revision: v.number(), activeBlueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  createdAt: v.number(), updatedAt: v.number(),
})
export const blueprintSummary = v.object({
  _id: v.id('learnBlueprintRevisions'), blueprintId: v.id('learnBlueprints'), learningVoidId: v.id('learningVoids'),
  revision: v.number(), recordRevision: v.number(),
  status: disclosureLiterals(['draft', 'source_review', 'map_review', 'accepted', 'active', 'superseded']),
  intentVersion: v.optional(v.literal('learn-v2.blueprint-intent.v1')), desiredOutcome: v.optional(v.string()),
  mode: v.optional(disclosureLiterals(['understand', 'prepare', 'apply'])),
  desiredDepth: v.optional(disclosureLiterals(['overview', 'working', 'deep'])),
  sourcePolicy: v.optional(disclosureLiterals(['folder_only', 'folder_plus_web', 'web_only'])),
  targetLocalDate: v.optional(v.string()), sessionMinutes: v.optional(v.number()),
  generatedAt: v.optional(v.number()), acceptedAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.number(),
})
export const milestoneSummary = v.object({
  _id: v.id('learnMilestones'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
  stableKey: v.optional(v.string()), order: v.number(), title: v.string(), description: v.optional(v.string()),
})
export const sourceLinkSummary = v.object({
  _id: v.id('learnObjectiveSources'), objectiveId: v.id('learnObjectives'), sourceSnapshotId: v.id('learnSourceSnapshots'),
  coverage: disclosureLiterals(['strong', 'partial', 'gap']),
  evidenceStatus: v.optional(disclosureLiterals(['evidence_available', 'evidence_unavailable'])),
})
export const objectiveSummary = v.object({
  _id: v.id('learnObjectives'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
  stableKey: v.optional(v.string()), milestoneId: v.optional(v.id('learnMilestones')), order: v.number(),
  title: v.string(), capability: v.string(), estimatedMinutes: v.optional(v.number()),
  depth: disclosureLiterals(['foundational', 'working', 'advanced']),
  coverage: v.optional(disclosureLiterals(['strong', 'partial', 'gap'])),
  storedCoverage: v.optional(disclosureLiterals(['strong', 'partial', 'gap'])), gapReason: v.optional(v.string()),
  sourceLinks: v.array(sourceLinkSummary), prerequisiteObjectiveIds: v.array(v.id('learnObjectives')),
})
export function projectObjective(row: Doc<'learnObjectives'>, revision: number) {
  const safe = projectObjectiveSummary({ objectiveId: row._id, title: row.title,
    capability: row.capability ?? row.title, depth: row.depth ?? 'working', revision })
  return { _id: row._id, blueprintRevisionId: row.blueprintRevisionId, stableKey: row.stableKey,
    milestoneId: row.milestoneId, order: row.order, title: safe.title, capability: safe.capability,
    depth: safe.depth, estimatedMinutes: row.estimatedMinutes, coverage: row.coverage, gapReason: row.gapReason }
}
export const mapSummary = v.object({ blueprint: blueprintSummary, milestones: v.array(milestoneSummary), objectives: v.array(objectiveSummary) })
export const planRootSummary = v.object({
  _id: v.id('studyPlans'), learningVoidId: v.id('learningVoids'), revision: v.number(),
  activeRevisionId: v.optional(v.id('studyPlanRevisions')), createdAt: v.number(), updatedAt: v.optional(v.number()),
})
export const planSummary = v.object({
  _id: v.id('studyPlanRevisions'), studyPlanId: v.id('studyPlans'), learningVoidId: v.id('learningVoids'),
  revision: v.number(), recordRevision: v.optional(v.number()), status: disclosureLiterals(['draft', 'accepted', 'active', 'superseded']),
  parentRevisionId: v.optional(v.id('studyPlanRevisions')),
  changeReason: v.optional(disclosureLiterals(['availability_changed', 'deadline_changed', 'session_length_changed', 'future_incomplete_reflow'])),
  blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), blueprintRecordRevision: v.optional(v.number()),
  schedulerVersion: v.optional(v.string()), timezone: v.optional(v.string()),
  inputSnapshot: v.optional(v.string()), resultSnapshot: v.optional(v.string()), feasibility: v.optional(disclosureLiterals(['feasible', 'infeasible'])),
  createdAt: v.number(), acceptedAt: v.optional(v.number()), updatedAt: v.optional(v.number()),
})
export function projectPlan(row: Doc<'studyPlanRevisions'>, summary = false) {
  const safe = projectFields(planSummary.fields, row)
  delete safe.inputSnapshot
  delete safe.resultSnapshot
  const input = projectSchedulingSnapshot(row.inputSnapshot, 'input', summary)
  const result = projectSchedulingSnapshot(row.resultSnapshot, 'result', summary)
  if (input !== undefined) safe.inputSnapshot = input
  if (result !== undefined) safe.resultSnapshot = result
  return safe
}
export const sessionSummary = v.object({
  _id: v.id('studySessions'), studyPlanRevisionId: v.id('studyPlanRevisions'), primaryObjectiveId: v.id('learnObjectives'),
  placementId: v.optional(v.string()), status: disclosureLiterals(['planned', 'ready', 'in_progress', 'completed', 'missed', 'cancelled', 'blocked', 'generation_failed', 'needs_reschedule']),
  revision: v.number(), scheduledStartAt: v.number(), scheduledEndAt: v.optional(v.number()), timezone: v.optional(v.string()),
  offsetMinutes: v.optional(v.number()), placementKind: v.optional(disclosureLiterals(['learning', 'review', 'retained_review'])),
  schedulerVersion: v.optional(v.string()), startedSessionContentId: v.optional(v.id('sessionContent')),
  startedSessionContentRevision: v.optional(v.number()), missedAt: v.optional(v.number()),
})
export const masterySummary = v.object({
  _id: v.id('masteryRecords'), objectiveId: v.id('learnObjectives'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  state: masteryStateValidator, recordRevision: v.optional(v.number()), firstIndependentPassAt: v.optional(v.number()),
  firstIndependentLocalDate: v.optional(v.string()), firstIndependentTimezone: v.optional(v.string()),
  lastAttemptAt: v.optional(v.number()), lastAttemptId: v.optional(v.id('masteryAttempts')),
  nextReviewAt: v.optional(v.number()), updatedAt: v.optional(v.number()),
})
export const attemptSummary = v.object({
  _id: v.id('masteryAttempts'), objectiveId: v.id('learnObjectives'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  studySessionId: v.optional(v.id('studySessions')), sessionContentId: v.optional(v.id('sessionContent')),
  kind: v.optional(disclosureLiterals(['calibration', 'independent_application', 'retained_transfer', 'measurement_cold', 'measurement_delayed'])),
  attemptedAt: v.number(), serverScorePercent: v.optional(v.number()), usedHint: v.optional(v.boolean()), usedReveal: v.optional(v.boolean()),
  confidence: v.optional(v.number()), response: v.optional(v.string()),
  submissionId: v.optional(v.id('learnResponses')), rubricVersion: v.optional(v.string()), scorerVersion: v.optional(v.string()),
  bodyAvailability: v.optional(disclosureLiterals(['available', 'unavailable'])),
  bodyUnavailableReason: v.optional(v.literal('evidence_unavailable')),
  work: v.optional(responseStateValidator.members[1].fields.work),
  masteryStateBefore: v.optional(masteryStateValidator), masteryStateAfter: v.optional(masteryStateValidator),
})

export async function canReadSourceEvidence(
  ctx: ReadCtx,
  source: Doc<'learnSourceSnapshots'>,
  options?: { publicAccessPreverified?: boolean },
) {
  return await sourceEvidenceAvailableToOwner(ctx, await requireAuth(ctx), source, options)
}

export async function sourceEvidenceAvailableToOwner(
  ctx: ReadCtx,
  userId: string,
  source: Doc<'learnSourceSnapshots'>,
  options?: { publicAccessPreverified?: boolean },
) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    if (source.userId !== userId) return false
    if (options?.publicAccessPreverified) return true
    if (!HAS_PHASE_G_CAPABILITIES && !hasStoredPublicSourceProvenance(source)) return true
    return !(await isDownstreamPublicSourceWithdrawn(ctx, source))
  }
  if (source.userId !== userId || source.evidencePurgedAt !== undefined || (source.effectiveStatus ?? source.status) === 'unavailable') return false
  const voidRow = await ctx.db.get(source.learningVoidId)
  if (!voidRow || voidRow.userId !== userId || !(await getLiveFolder(ctx, userId, voidRow.folderId))) return false
  const identity = await ctx.db.get(source.sourceIdentityId)
  if (!identity || identity.userId !== userId || identity.learningVoidId !== source.learningVoidId || identity.tombstonedAt !== undefined) return false
  if (identity.folderDocumentId) {
    const document = await ctx.db.get(identity.folderDocumentId)
    if (!document || document.userId !== userId || !(await getLiveFolder(ctx, userId, document.folderId))
      || source.contentHash !== document.contentHash || source.sourceRevision !== document.sourceRevision) return false
  }
  if (!options?.publicAccessPreverified && await isDownstreamPublicSourceWithdrawn(ctx, source, identity, { learningVoid: voidRow })) return false
  return true
}

export async function readSourceReviewTitle(ctx: ReadCtx, userId: string, source: Doc<'learnSourceSnapshots'>, identity: Doc<'learnSourceIdentities'> | null, teachingAllowed: boolean): Promise<string | null> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return source.userId === userId && identity?.userId === userId ? identity.title ?? null : null
  if (!teachingAllowed || source.userId !== userId || !identity || identity._id !== source.sourceIdentityId
    || identity.userId !== userId || identity.learningVoidId !== source.learningVoidId || identity.tombstonedAt !== undefined) return null
  return await privacyRead(ctx, userId, ['source-review-title', source._id], null, async scoped => {
    let title = identity.title
    if (identity.origin === 'folder_document') {
      const document = identity.folderDocumentId ? await scoped.db.get(identity.folderDocumentId) : null
      if (!document || document.userId !== userId || !(await getLiveFolder(scoped, userId, document.folderId))) return null
      title = document.filename
    }
    return title?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || null
  })
}

async function sourceAvailable(ctx: ReadCtx, userId: string, id: Id<'learnSourceSnapshots'>, voidId: Id<'learningVoids'>) {
  const source = await ctx.db.get(id)
  return Boolean(source && source.userId === userId && source.learningVoidId === voidId
    && (source.effectiveStatus ?? source.status) === 'user_accepted' && source.rightsStatus === 'permitted'
    && source.conflictStatus === 'clear' && await sourceEvidenceAvailableToOwner(ctx, userId, source))
}

function matchesTeachingCohort(
  rowRef: StoredLearnTeachingExecutionRef | undefined,
  otherRefs: readonly (StoredLearnTeachingExecutionRef | undefined)[],
  teachingGuard?: AnyTeachingTxGuard,
  pilotAllows = true,
  surface: 'canvas' | 'other' = 'other',
): boolean {
  if (!teachingGuard) {
    return isLegacyTeachingAllowed([rowRef, ...otherRefs], surface === 'canvas' ? { surface: 'canvas' } : undefined)
  }
  if (!otherRefs.every(ref => sameStoredTeachingRef(rowRef, ref))) return false
  try {
    requireTreatmentTeachingRef(teachingGuard, { rawRefs: [rowRef, ...otherRefs], pilotAllows, surface })
    return true
  }
  catch {
    return false
  }
}

async function postSealSessionRevisionMatches(ctx: ReadCtx, row: Doc<'learnAssessmentOpportunities'>,
  session: Doc<'studySessions'>, submission: Doc<'learnResponses'> | null,
  teachingGuard?: AnyTeachingTxGuard) {
  const pins = row.contextPins
  if (pins.kind !== 'session') return false
  const surface = pins.canvas ? 'canvas' as const : 'other' as const
  if (!matchesTeachingCohort(
    row.teachingExecutionRef,
    [session.teachingExecutionRef, ...(submission ? [submission.teachingExecutionRef] : [])],
    teachingGuard,
    !hasStoredPilotScope(row) && !hasStoredPilotScope(session) && (!submission || !hasStoredPilotScope(submission)),
    surface,
  )) return false
  if (!submission) return session.revision === pins.sessionRevision
  if (submission.userId !== row.userId || submission.scopeKind !== 'v2' || !('assessmentOpportunityId' in submission)
    || submission.assessmentOpportunityId !== row._id || submission.contextPins.kind !== 'session') return false
  const accepted = submission.contextPins
  if (canonicalPrivacyJson({ ...pins, sessionRevision: accepted.sessionRevision }) !== canonicalPrivacyJson(accepted)) return false
  if (session.revision === accepted.sessionRevision && pins.sessionRevision === accepted.sessionRevision) return true
  if (session.revision !== accepted.sessionRevision + 1 || session.status !== 'completed'
    || !['independent_application', 'retained_transfer'].includes(row.purpose.kind) || row.assessmentPins.kind !== 'session_application'
    || session.assessmentOpportunityId !== row._id || session.assessmentPurpose !== row.purpose.kind
    || session.startedSessionContentId !== accepted.sessionContentId || session.startedSessionContentRevision !== accepted.contentRevision
    || pins.sessionRevision !== accepted.sessionRevision && !(accepted.canvas && pins.sessionRevision === session.revision)
    || (session.assistanceRevision ?? 0) !== submission.assistanceSnapshot.assistanceRevision
    || (session.substantiveHintUsedAt ?? null) !== submission.assistanceSnapshot.substantiveHintUsedAt
    || (session.answerRevealedAt ?? null) !== submission.assistanceSnapshot.answerRevealedAt
    || !row.authoritativeAttemptId || !row.scoringJobId) return false
  const attempt = await ctx.db.get(row.authoritativeAttemptId)
  if (!attempt || attempt.userId !== row.userId || attempt.submissionId !== submission._id || attempt.assessmentOpportunityId !== row._id
    || !matchesTeachingCohort(row.teachingExecutionRef, [attempt.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(attempt), surface)
    || attempt.kind !== row.purpose.kind || attempt.studySessionId !== accepted.studySessionId || attempt.sessionContentId !== accepted.sessionContentId
    || attempt.studyPlanRevisionId !== accepted.studyPlanRevisionId || !attempt.scoringExecutionId
    || attempt.masteryTransitionVersion !== 'learn-v2.mastery-transition.v1' || !attempt.masteryTransitionReason
    || attempt.acceptedAt !== submission.acceptedAt || attempt.scoreCommittedAt === undefined
    || attempt.scoreCommittedAt < submission.acceptedAt || attempt.scoreCommittedAt > Date.now()) return false
  const [execution, job] = await Promise.all([ctx.db.get(attempt.scoringExecutionId), ctx.db.get(row.scoringJobId)])
  return Boolean(execution && job && execution.userId === row.userId && job.userId === row.userId
    && matchesTeachingCohort(row.teachingExecutionRef, [execution.teachingExecutionRef, job.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(execution) && !hasStoredPilotScope(job), surface)
    && execution.assessmentOpportunityId === row._id && execution.submissionId === submission._id
    && execution.authoritativeAttemptId === attempt._id && execution.committedAt === attempt.scoreCommittedAt
    && execution.jobId === job._id && execution.responseDigest === submission.payloadDigest
    && job.type === 'sealed_response_scoring' && job.status === 'succeeded'
    && job.assessmentOpportunityId === row._id && job.submissionId === submission._id && job.requestFingerprint === submission.payloadDigest
    && canonicalPrivacyJson(attempt.assistanceSnapshot ?? null) === canonicalPrivacyJson(submission.assistanceSnapshot)
    && canonicalPrivacyJson(attempt.validitySnapshot ?? null) === canonicalPrivacyJson(submission.validitySnapshot))
}

export async function resolveAssessmentDisclosureContext(ctx: ReadCtx, assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, postSeal = false): Promise<LearnAssessmentDisclosureContext | null> {
  return await resolveAssessmentDisclosureContextForOwner(ctx, await requireAuth(ctx), assessmentOpportunityId, postSeal)
}

export async function resolveAssessmentDisclosureContextForOwner(ctx: ReadCtx, userId: string,
  assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, postSeal = false,
  teachingGuard?: AnyTeachingTxGuard): Promise<LearnAssessmentDisclosureContext | null> {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) ctx = responsePrivacyReadContext(ctx, userId)
  const row = await ctx.db.get(assessmentOpportunityId)
  if (!row || row.userId !== userId) return null
  const purpose = learnAssessmentPurposeSchema.safeParse(row.purpose)
  const scope = learnV2ScopeSchema.safeParse({ scopeKind: row.scopeKind, learningVoidId: row.learningVoidId,
    blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, blueprintRecordRevision: row.blueprintRecordRevision,
    assessmentContractVersion: row.assessmentContractVersion, assessmentContractDigest: row.assessmentContractDigest,
    depth: row.depth, contextPins: row.contextPins })
  const pins = learnAssessmentPinsSchema.safeParse(row.assessmentPins)
  if (!purpose.success || !scope.success || !pins.success) return null
  const [voidRow, blueprint, objective, exposure, submission] = await Promise.all([
    ctx.db.get(row.learningVoidId), ctx.db.get(row.blueprintRevisionId), ctx.db.get(row.objectiveId),
    row.deliveryGrantId ? ctx.db.get(row.deliveryGrantId) : null, row.submissionId ? ctx.db.get(row.submissionId) : null,
  ])
  const owned = voidRow?.userId === userId && blueprint?.userId === userId && objective?.userId === userId
    && blueprint.learningVoidId === voidRow._id && objective.blueprintRevisionId === blueprint._id
  const sealedCancellation = postSeal && row.phase === 'cancelled' && submission?.userId === userId && submission.scopeKind === 'v2'
    && 'assessmentOpportunityId' in submission && submission.assessmentOpportunityId === row._id
    && row.deliveryGrantId !== undefined && submission.deliveryGrantId === row.deliveryGrantId
  const folder = owned ? await getLiveFolder(ctx, userId, voidRow!.folderId) : null
  const inPilot = hasStoredPilotScope(row) || hasStoredPilotScope(voidRow) || hasStoredPilotScope(folder)
  const marker = inPilot ? await pilotMarkerForOwner(ctx, userId, { learningVoidId: row.learningVoidId }) : null
  let accessAvailable = Boolean(owned && folder && (!inPilot || marker && !marker.retirement))
  let pinsMatch = Boolean(owned && blueprint!.recordRevision === row.blueprintRecordRevision
    && objective!.depth === row.depth && (row.phase !== 'cancelled' || sealedCancellation)
    && (row.phase !== 'invalid' || postSeal && row.submissionId !== undefined) && row.invalidatedAt === undefined)
  let evidenceAvailable = row.evidenceStatus === 'available' && row.invalidatedAt === undefined
  const contextPins = row.contextPins
  const surface = contextPins.kind === 'session' && contextPins.canvas ? 'canvas' as const : 'other' as const
  if (!matchesTeachingCohort(
    row.teachingExecutionRef,
    [voidRow?.teachingExecutionRef, blueprint?.teachingExecutionRef],
    teachingGuard,
    !hasStoredPilotScope(row) && !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(folder),
    surface,
  )) {
    accessAvailable = false
    pinsMatch = false
  }
  if (contextPins.kind !== 'calibration') {
    const [root, plan] = await Promise.all([ctx.db.get(contextPins.studyPlanId), ctx.db.get(contextPins.studyPlanRevisionId)])
    const carriedSession = !row.workPlanPinId && contextPins.kind === 'session' && (row.purpose.kind === 'independent_application' || row.purpose.kind === 'retained_transfer')
      ? await getLearnSession(ctx, contextPins.studySessionId) : null
    const frozenPlan = plan && (row.workPlanPinId ? await readLearnAssessmentPlanPin(ctx, row, plan, postSeal || row.submissionId !== undefined)
      : (row.purpose.kind === 'measurement_cold' || row.purpose.kind === 'measurement_delayed')
      && await hasLearnReflowPlanAuthority(ctx, userId, plan, contextPins.planRecordRevision)
      || carriedSession && await hasLearnCarriedSessionAuthority(ctx, userId, carriedSession, plan, contextPins.planRecordRevision))
    pinsMatch &&= Boolean(root?.userId === userId && plan?.userId === userId && plan.studyPlanId === root._id
      && matchesTeachingCohort(row.teachingExecutionRef, [root.teachingExecutionRef, plan.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(root) && !hasStoredPilotScope(plan), surface)
      && root.learningVoidId === row.learningVoidId && plan.learningVoidId === row.learningVoidId
      && plan.blueprintRevisionId === row.blueprintRevisionId && plan.revision === contextPins.planRevision
      && (frozenPlan || !row.workPlanPinId && plan.recordRevision === contextPins.planRecordRevision) && plan.blueprintRecordRevision === row.blueprintRecordRevision)
    if (contextPins.kind === 'session') {
      const [session, content] = await Promise.all([getLearnSession(ctx, contextPins.studySessionId), ctx.db.get(contextPins.sessionContentId)])
      pinsMatch &&= Boolean(session?.userId === userId && content?.userId === userId
        && matchesTeachingCohort(row.teachingExecutionRef, [session.teachingExecutionRef, content.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(session) && !hasStoredPilotScope(content), surface)
        && session.studyPlanRevisionId === contextPins.studyPlanRevisionId && session.primaryObjectiveId === row.objectiveId
        && content.studySessionId === session._id && content.studyPlanRevisionId === contextPins.studyPlanRevisionId
        && content.blueprintRevisionId === row.blueprintRevisionId && content.objectiveId === row.objectiveId
        && content.revision === contextPins.contentRevision && content.inputDigest === contextPins.contentInputDigest
        && content.generatorVersion === contextPins.generatorVersion
        && (postSeal ? await postSealSessionRevisionMatches(ctx, row, session, submission, teachingGuard) : session.revision === contextPins.sessionRevision))
      if (content && isContentPublicSourceAuthorityRequired(content, blueprint, voidRow)) {
        evidenceAvailable &&= (await verifySessionContentPublicSourcesLive(ctx, userId, content, row.learningVoidId, {
          blueprint,
          learningVoid: voidRow,
        })).ok
      }
      if (contextPins.canvas) {
        const canvas = contextPins.canvas
        const [thread, activity] = await Promise.all([ctx.db.get(canvas.threadId), ctx.db.get(canvas.activityId)])
        const canvasCohortOk = matchesTeachingCohort(row.teachingExecutionRef, [thread?.teachingExecutionRef, activity?.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity), 'canvas')
        accessAvailable &&= Boolean(canvasCohortOk && thread?.userId === userId && thread.authorityKind === 'v2_mission'
          && thread.learningVoidId === row.learningVoidId && thread.deletionStartedAt === undefined
          && activity?.userId === userId && activity.threadId === thread._id && await hasAdaptiveExperienceAccess(ctx, userId))
        const endedAfterSeal = postSeal && matchesEndedSealedCanvasThread(row, thread, submission ?? null)
        pinsMatch &&= Boolean(canvasCohortOk && (thread && matchesLearnCanvasThreadRevision(thread, canvas) || endedAfterSeal) && activity?.planRevision === canvas.activityRevision
          && activity.sessionContentId === contextPins.sessionContentId && activity.objectiveId === row.objectiveId
          && activity.blueprintRevisionId === row.blueprintRevisionId && activity.planVersion === canvas.planVersion
          && activity.replayVersion === canvas.replayVersion && activity.rendererVersion === canvas.rendererVersion
          && activity.evaluationContract.version === canvas.evaluationVersion && canvas.pilotConfigurationVersion === ADAPTIVE_V2_PILOT_MANIFEST.version)
      }
    }
  }
  let identity: Record<string, unknown>
  if (row.assessmentPins.kind === 'measurement') {
    const p = row.assessmentPins.itemPins
    const item = await ctx.db.get(p.itemId)
    pinsMatch &&= Boolean(item?.userId === userId && item.learningVoidId === row.learningVoidId
      && item.blueprintRevisionId === row.blueprintRevisionId && item.objectiveId === row.objectiveId
      && item.revision === p.itemRevision && item.promptDigest === p.promptDigest && item.caseId === p.caseId
      && item.familyId === p.familyId && item.familyRevision === p.familyRevision && item.formLabel === p.formLabel
      && item.scoringSpecId === p.scoringSpecId && item.scoringSpecRevision === p.scoringSpecRevision
      && item.scoringSpecDigest === p.scoringSpecDigest && item.supportManifestDigest === p.supportManifestDigest
      && item.publicationValidationId === p.publicationValidationId && ['published', 'retired'].includes(item.status))
    evidenceAvailable &&= item?.evidenceStatus === 'available' && item.invalidatedAt === undefined
    const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
    if (inPilot || assignment?.pilotSpaceId !== undefined || item && isEqualGroupsRenderer(item.generatorVersion)) {
      const pilot = await readPilotSpace(ctx, userId, row.learningVoidId)
      const reservedCase = await ctx.db.get(p.caseId)
      pinsMatch &&= Boolean(pilot && pilot.objectiveId === row.objectiveId && assignment?.pilotSpaceId === pilot.space._id
        && reservedCase?.userId === userId && reservedCase.pilotSpaceId === pilot.space._id
        && reservedCase.usageClass === 'measurement_reserved' && reservedCase.reservedAt !== undefined && item && isEqualGroupsRenderer(item.generatorVersion))
    }
    const measurementPurpose = row.purpose.kind === 'measurement_cold' || row.purpose.kind === 'measurement_delayed' ? row.purpose : null
    pinsMatch &&= Boolean(measurementPurpose && measurementPurpose.assignmentId === row.assignmentId
      && assignment?.userId === userId && assignment.status === 'admitted' && assignment.learningVoidId === row.learningVoidId
      && assignment.blueprintRevisionId === row.blueprintRevisionId && assignment.objectiveId === row.objectiveId
      && assignment.familyId === p.familyId && assignment.familyRevision === p.familyRevision)
    if (assignment?.status === 'admitted' && measurementPurpose) {
      const allocation = assignment.allocation
      const assigned = measurementPurpose.kind === 'measurement_cold' ? allocation.cold
        : allocation.kind === 'three_case' ? measurementPurpose.horizonDays === 7 ? allocation.day7 : allocation.day30
          : allocation.horizonDays === measurementPurpose.horizonDays ? allocation.delayed : null
      pinsMatch &&= LEARN_MEASUREMENT_CAPABILITIES.responses ? await measurementAllocationMatches(ctx, userId, row, assignment)
        : Boolean(assigned && JSON.stringify(assigned) === JSON.stringify(p))
      evidenceAvailable &&= assignment.evidenceStatus === 'available' && assignment.invalidatedAt === undefined
    }
    const supportLimit = LEARN_MEASUREMENT_CAPABILITIES.responses
      ? row.submissionId ? storageLimits.maxClaims * storageLimits.maxSupportsPerClaim : itemLimits.evidenceRows : 64
    const supports = await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_itemId', q => q.eq('userId', userId).eq('itemId', p.itemId)).take(supportLimit + 1)
    evidenceAvailable &&= supports.length > 0 && supports.length <= supportLimit
    for (const support of supports) {
      const source = await ctx.db.get(support.sourceSnapshotId)
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      evidenceAvailable &&= support.evidenceStatus === 'available' && support.invalidatedAt === undefined
        && await sourceAvailable(ctx, userId, support.sourceSnapshotId, row.learningVoidId)
        && source?.revision === support.sourceSnapshotRevision && source.recordRevision === support.sourceRecordRevision
        && source.contentHash === support.sourceContentHash && source.sourceRevision === support.sourceRevision
        && excerpt?.userId === userId && excerpt.sourceSnapshotId === support.sourceSnapshotId
        && excerpt.rightsStatus === 'permitted' && excerpt.evidencePurgedAt === undefined && Boolean(excerpt.excerpt)
    }
    identity = { kind: 'measurement', itemId: p.itemId, itemRevision: p.itemRevision, promptDigest: p.promptDigest }
  }
  else {
    if (inPilot) {
      const pilot = await readPilotSpace(ctx, userId, row.learningVoidId)
      const appContent = contextPins.kind === 'session' ? await ctx.db.get(contextPins.sessionContentId) : null
      const appCase = row.assessmentPins.kind === 'session_application' ? await ctx.db.get(row.assessmentPins.caseId) : null
      pinsMatch &&= Boolean(pilot && pilot.objectiveId === row.objectiveId
        && row.purpose.kind === 'independent_application' && row.assessmentPins.kind === 'session_application'
        && appContent?.userId === userId && appContent.pilotSpaceId === pilot.space._id
        && appContent.generatorVersion === EQUAL_GROUPS_RENDERER
        && appCase?.userId === userId && appCase.pilotSpaceId === pilot.space._id
        && appCase.usageClass === 'instructional' && appCase.reservedAt === undefined)
    }
    const expectedKind = row.purpose.kind === 'calibration' ? 'calibration' : 'session_application'
    pinsMatch &&= row.assessmentPins.kind === expectedKind
    const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', row.objectiveId)).take(65)
    const supporting = links.filter(link => link.coverage !== 'gap')
    evidenceAvailable &&= supporting.length > 0 && links.length <= 64
    for (const link of supporting) evidenceAvailable &&= await sourceAvailable(ctx, userId, link.sourceSnapshotId, row.learningVoidId)
    identity = row.assessmentPins.kind === 'calibration'
      ? { kind: 'calibration', objectiveId: row.objectiveId, blueprintRevisionId: row.blueprintRevisionId, promptDigest: row.assessmentPins.promptDigest }
      : contextPins.kind === 'session'
        ? { kind: 'session_application', sessionContentId: contextPins.sessionContentId, contentRevision: contextPins.contentRevision, promptDigest: row.assessmentPins.promptDigest }
        : {}
  }
  const exposurePurpose = { calibration: 'calibration', independent_application: 'practice', retained_transfer: 'retained_check', measurement_cold: 'cold_measurement', measurement_delayed: 'delayed_measurement' }[row.purpose.kind]
  const grantValid = exposure?.userId === userId && exposure.assessmentOpportunityId === row._id
    && matchesTeachingCohort(row.teachingExecutionRef, [exposure.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(exposure), surface)
    && exposure.policyVersion === LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION && exposure.purpose === exposurePurpose
    && ['granted', 'acknowledged'].includes(exposure.status) && exposure.learningVoidId === row.learningVoidId
    && exposure.blueprintRevisionId === row.blueprintRevisionId && exposure.objectiveId === row.objectiveId
    && (contextPins.kind !== 'session' || exposure.studySessionId === contextPins.studySessionId)
    && (row.assessmentPins.kind === 'measurement' || exposure.caseId === row.assessmentPins.caseId && exposure.itemId === undefined)
    && (row.assessmentPins.kind !== 'measurement' || exposure.itemId === row.assessmentPins.itemPins.itemId
      && exposure.itemRevision === row.assessmentPins.itemPins.itemRevision && exposure.caseId === row.assessmentPins.itemPins.caseId)
  if (row.deliveryGrantId && !grantValid) pinsMatch = false
  if (row.submissionId && (!submission || submission.userId !== userId || !('assessmentOpportunityId' in submission)
    || !matchesTeachingCohort(row.teachingExecutionRef, [submission.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(submission), surface)
    || submission.assessmentOpportunityId !== row._id || submission.deliveryGrantId !== row.deliveryGrantId)) pinsMatch = false
  const parsed = learnAssessmentDisclosureContextSchema.safeParse({
    version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, owned, accessAvailable, evidenceAvailable, pinsMatch,
    lifecycle: { version: LEARN_V2_DELAYED_CHECK_VERSION, assessmentOpportunityId: row._id, revision: row.revision,
      purpose: purpose.data, phase: sealedCancellation ? 'invalid' : row.phase, deliveryGrantId: row.deliveryGrantId ?? null,
      submissionId: row.submissionId ?? null, authoritativeAttemptId: row.authoritativeAttemptId ?? null,
      acceptedAt: submission?.acceptedAt ?? null, checkSequence: row.checkSequence },
    grant: grantValid ? { policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, deliveryGrantId: exposure._id,
      assessmentOpportunityId: row._id, identity, projectionDigest: exposure.projectionDigest,
      grantedAt: exposure.serverTime, status: exposure.status } : null,
  })
  return parsed.success ? parsed.data : null
}

// Contextual teaching reads examine the entire bounded Void, including old
// wrappers. Overflow and unknown authority cannot imply that no check is open.
export async function canReadAssessmentTeaching(ctx: ReadCtx, learningVoidId: Id<'learningVoids'>, teachingGuard?: AnyTeachingTxGuard): Promise<boolean> {
  const userId = await requireAuth(ctx)
  const voidRow = await ctx.db.get(learningVoidId)
  if (!voidRow || voidRow.userId !== userId) return false
  if (!teachingGuard && !isLegacyTeachingAllowed([voidRow.teachingExecutionRef])) return false
  if (teachingGuard && !matchesTeachingCohort(voidRow.teachingExecutionRef, [], teachingGuard, !hasStoredPilotScope(voidRow))) return false
  const folder = await getLiveFolder(ctx, userId, voidRow.folderId)
  if (!folder || (teachingGuard && hasStoredPilotScope(folder))) return false
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return true
  const rows = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(9)
  if (rows.length > 8) return false
  for (const row of rows) {
    if (!matchesTeachingCohort(voidRow.teachingExecutionRef, [row.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(row))) return false
    const context = teachingGuard
      ? await resolveAssessmentDisclosureContextForOwner(ctx, userId, row._id, false, teachingGuard)
      : await resolveAssessmentDisclosureContext(ctx, row._id)
    if (!context || !context.pinsMatch || !context.accessAvailable || !context.evidenceAvailable) return false
    if (['retained_transfer', 'measurement_cold', 'measurement_delayed'].includes(context.lifecycle.purpose.kind)
      && !context.lifecycle.submissionId && !['cancelled', 'abandoned'].includes(context.lifecycle.phase)) return false
  }
  return true
}

export function projectUnavailableAttempt(row: Doc<'masteryAttempts'>) {
  const safe = projectFields(attemptSummary.fields, row)
  delete safe.response
  delete safe.work
  if (row.assessmentOpportunityId) {
    delete safe.serverScorePercent
    delete safe.masteryStateAfter
  }
  if (row.response || row.submissionId) {
    safe.bodyAvailability = 'unavailable'
    safe.bodyUnavailableReason = 'evidence_unavailable'
  }
  return safe
}

export async function projectAttempt(ctx: ReadCtx, row: Doc<'masteryAttempts'>, discloseBody = true, teachingGuard?: AnyTeachingTxGuard) {
  const userId = await requireAuth(ctx)
  if (row.userId !== userId || !matchesTeachingCohort(row.teachingExecutionRef, [], teachingGuard, !hasStoredPilotScope(row))) throw new Error('Assessment history is unavailable')
  const disclosureContext = (id: Id<'learnAssessmentOpportunities'>) => teachingGuard
    ? resolveAssessmentDisclosureContextForOwner(ctx, userId, id, false, teachingGuard)
    : resolveAssessmentDisclosureContext(ctx, id)
  const safe = projectFields(attemptSummary.fields, row)
  delete safe.response
  delete safe.work
  if (row.assessmentOpportunityId) {
    const context = await disclosureContext(row.assessmentOpportunityId)
    if (!context || context.lifecycle.authoritativeAttemptId !== row._id || !['scored_pass', 'scored_fail'].includes(context.lifecycle.phase)) {
      delete safe.serverScorePercent
      delete safe.masteryStateAfter
    }
  }
  if (!discloseBody) return { ...safe, bodyAvailability: 'unavailable' as const, bodyUnavailableReason: 'evidence_unavailable' as const }
  if (row.submissionId) {
    const submission = await ctx.db.get(row.submissionId)
    if (submission && !matchesTeachingCohort(row.teachingExecutionRef, [submission.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(submission))) return { ...safe, bodyAvailability: 'unavailable' as const, bodyUnavailableReason: 'evidence_unavailable' as const }
    const context = row.assessmentOpportunityId ? await disclosureContext(row.assessmentOpportunityId) : null
    if (!row.assessmentOpportunityId && submission?.userId === userId && submission.scopeKind === 'v2'
      && submission.objectiveId === row.objectiveId && submission.blueprintRevisionId === row.blueprintRevisionId) {
      const payload = await retainedResponsePayload(ctx, userId, submission)
      if (payload?.kind === 'text') safe.response = payload.text
      safe.bodyAvailability = payload ? 'available' : 'unavailable'
      if (!payload) safe.bodyUnavailableReason = 'evidence_unavailable'
    }
    if (submission?.userId === userId && submission.scopeKind === 'v2' && 'assessmentOpportunityId' in submission
      && submission.assessmentOpportunityId === row.assessmentOpportunityId && submission.objectiveId === row.objectiveId
      && submission.blueprintRevisionId === row.blueprintRevisionId) {
      const payload = await retainedResponsePayload(ctx, userId, submission)
      try {
        safe.work = projectAttemptHistory({ submissionId: submission._id, acceptedAt: submission.acceptedAt, confidence: submission.confidence,
          assistanceSnapshot: submission.assistanceSnapshot, validitySnapshot: submission.validitySnapshot, currentEligibility: submission.currentEligibility,
          body: submission.bodyAvailability === 'purged'
            ? { bodyAvailability: 'purged', reasonCode: 'evidence_unavailable', purgedAt: submission.bodyPurgedAt }
            : payload ? { bodyAvailability: 'available', payload } : { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' }, result: null },
        { owned: true, bodyDisclosureAllowed: !LEARN_MEASUREMENT_CAPABILITIES.responses || Boolean(context?.accessAvailable && context.evidenceAvailable && context.pinsMatch
          && context.lifecycle.submissionId === submission._id && submission.evidenceStatus === 'available' && submission.invalidatedAt === undefined), resultDisclosureAllowed: false })
      }
      catch (error) {
        if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnInputValidationError || error instanceof z.ZodError)) throw error
        /* Invalid legacy snapshots do not authorize body disclosure. */
      }
    }
  }
  // Legacy work is already learner authored; its evidence dependencies still
  // have to be intact before returning retained text.
  if (!row.submissionId && row.response) {
    const available = await legacyResponseAvailable(ctx, userId, row)
    safe.bodyAvailability = available ? 'available' : 'unavailable'
    if (available) safe.response = row.response
    else safe.bodyUnavailableReason = 'evidence_unavailable'
  }
  return safe
}

export async function projectCalibrationDelivery(ctx: ReadCtx, objective: Doc<'learnObjectives'>, learningVoidId: Id<'learningVoids'>, teachingGuard?: AnyTeachingTxGuard) {
  const userId = await requireAuth(ctx)
  const voidRow = teachingGuard ? await ctx.db.get(learningVoidId) : null
  if (teachingGuard && (!voidRow || voidRow.userId !== userId || hasStoredPilotScope(voidRow))) return null
  const rows = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(9)
  if (rows.length > 8) return null
  const candidates = rows.filter(row => row.objectiveId === objective._id && row.blueprintRevisionId === objective.blueprintRevisionId && row.purpose.kind === 'calibration' && row.deliveryGrantId
    && (teachingGuard
      ? matchesTeachingCohort(voidRow!.teachingExecutionRef, [row.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(row))
      : matchesTeachingCohort(row.teachingExecutionRef, [], undefined)))
  if (candidates.length !== 1) return null
  const context = teachingGuard
    ? await resolveAssessmentDisclosureContextForOwner(ctx, userId, candidates[0]!._id, false, teachingGuard)
    : await resolveAssessmentDisclosureContext(ctx, candidates[0]!._id)
  const contract = objective.assessmentContract
  if (!context || !context.grant || !contract || typeof contract !== 'object') return null
  const digest = await disclosureDigest(contract)
  if (digest !== candidates[0]!.assessmentContractDigest || context.grant.identity.promptDigest !== await disclosureDigest(contract.instructions)) return null
  const input = { identity: context.grant.identity, prompt: contract.instructions, declaredStimulus: null,
    instructions: contract.instructions, responseSpec: { kind: 'bounded_rubric', version: contract.version, maxCodeUnits: 12000 } }
  const projectionDigest = await disclosureDigest(input)
  const result = projectDeliveredAssessment({ ...input, projectionDigest }, context)
  return result.status === 'delivered' ? result : null
}

export async function disclosureDigest(value: unknown) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export const adaptiveSourceScope = v.union(v.object({ kind: v.literal('none') }),
  v.object({ kind: v.literal('folder'), sourceId: v.string() }), v.object({ kind: v.literal('document'), sourceId: v.string() }),
  v.object({ kind: v.literal('url'), urlHash: v.string() }), v.object({ kind: v.literal('pasted'), contentDigest: v.string(), byteCount: v.number() }))
export function projectSourceScope(scope: Doc<'learningThreads'>['sourceScope']) {
  if (scope.kind === 'none') return { kind: scope.kind }
  if (scope.kind === 'folder' || scope.kind === 'document') return { kind: scope.kind, sourceId: scope.sourceId }
  if (scope.kind === 'url') return { kind: scope.kind, urlHash: scope.urlHash }
  return { kind: scope.kind, contentDigest: scope.contentDigest, byteCount: scope.byteCount }
}
export const adaptiveLifecycle = disclosureLiterals(['draft', 'preparing', 'ready', 'active', 'paused', 'ended', 'blocked', 'rollback'])
export const adaptiveActivityStatus = disclosureLiterals(['eligible', 'started', 'submitted', 'scoring', 'feedback', 'blocked', 'reconciling', 'ended', 'replaced'])
export const adaptiveIntent = disclosureLiterals(['understand', 'prepare', 'build', 'master', 'refresh', 'explore'])
export const adaptiveDraftSummary = v.object({ id: v.id('learningThreads'), originalNeed: v.string(), outcome: v.string(), intent: adaptiveIntent,
  availableTime: disclosureLiterals(['15', '25', '45', '60', 'no_limit']), authorityKind: disclosureLiterals(['standalone', 'v2_mission']),
  sourceScope: adaptiveSourceScope, evidenceState: v.string(), lifecycle: adaptiveLifecycle, revision: v.number(), createdAt: v.number(), updatedAt: v.number() })
export const adaptiveFallback = v.object({ version: v.literal('learn-adaptive.text-card-fallback.v1'), kind: v.literal('text_card'),
  title: v.string(), body: v.string(), primaryAction: v.object({ type: v.literal('continue_safe'), label: v.string() }), testId: v.literal('learn-activity-fallback') })
const primitiveBase = { contractVersion: v.literal('learn-adaptive.activity-contract.v1'), rendererVersion: v.literal('learn-adaptive.renderer.v1') }
export const nonFactualPrimitive = v.union(
  v.object({ ...primitiveBase, type: v.literal('diagnostic_prompt'), action: v.literal('submit_response'), testId: v.literal('learn-primitive-diagnostic-prompt'),
    props: v.object({ prompt: v.string(), responseFormat: disclosureLiterals(['short_text', 'long_text']), assistance: disclosureLiterals(['none', 'hint_available']) }) }),
  v.object({ ...primitiveBase, type: v.literal('artifact_workspace'), action: disclosureLiterals(['save_artifact', 'apply_artifact', 'share_artifact']), testId: v.literal('learn-primitive-artifact-workspace'),
    props: v.object({ prompt: v.string(), artifactKind: disclosureLiterals(['note', 'plan', 'draft', 'answer', 'other']), starterText: v.string() }) }),
  v.object({ ...primitiveBase, type: v.literal('reflection_next_move'), action: disclosureLiterals(['accept_next_move', 'override_next_move', 'end_thread']), testId: v.literal('learn-primitive-reflection-next-move'),
    props: v.object({ feedback: v.string(), nextMove: v.string(), allowedDecisions: v.array(disclosureLiterals(['accept', 'override', 'end'])) }) }),
)
export function projectNonFactualPayload(activity: Doc<'learningThreadActivities'>, allowed: boolean, teachingAllowed = true) {
  const p = allowed && activity.primitivePlan.length === 1 ? activity.primitivePlan[0] : null
  const primitive = !p ? null : p.type === 'diagnostic_prompt'
    ? { contractVersion: p.contractVersion, rendererVersion: p.rendererVersion, type: p.type, action: p.action, testId: p.testId,
        props: { prompt: p.props.prompt, responseFormat: p.props.responseFormat, assistance: p.props.assistance } }
    : p.type === 'artifact_workspace'
      ? { contractVersion: p.contractVersion, rendererVersion: p.rendererVersion, type: p.type, action: p.action, testId: p.testId,
          props: { prompt: p.props.prompt, artifactKind: p.props.artifactKind, starterText: p.props.starterText } }
      : p.type === 'reflection_next_move'
        ? { contractVersion: p.contractVersion, rendererVersion: p.rendererVersion, type: p.type, action: p.action, testId: p.testId,
            props: { feedback: p.props.feedback, nextMove: p.props.nextMove, allowedDecisions: [...p.props.allowedDecisions] } } : null
  const f = primitive || !LEARN_MEASUREMENT_CAPABILITIES.responses && teachingAllowed ? activity.fallback : adaptiveActivityFallbackForReason('invalid_props')
  return { primitive, fallback: { version: f.version, kind: f.kind, title: f.title, body: f.body,
    primaryAction: { type: f.primaryAction.type, label: f.primaryAction.label }, testId: f.testId } }
}

export async function canReadActivityTeaching(ctx: ReadCtx, thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'>, teachingGuard?: AnyTeachingTxGuard) {
  const userId = await requireAuth(ctx)
  if (thread.userId !== userId || activity.userId !== userId || activity.threadId !== thread._id
    || !matchesTeachingCohort(thread.teachingExecutionRef, [activity.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity), 'canvas')
    || LEARN_MEASUREMENT_CAPABILITIES.responses && thread.deletionStartedAt !== undefined) return false
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const content = activity.sessionContentId ? await ctx.db.get(activity.sessionContentId) : null
    if (content?.userId === userId && (!matchesTeachingCohort(thread.teachingExecutionRef, [content.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(content), 'canvas') || content.assessmentPurpose && content.assessmentPurpose !== 'independent_application')) return false
    const opportunity = content?.assessmentOpportunityId ? await ctx.db.get(content.assessmentOpportunityId) : null
    return !opportunity || opportunity.userId === userId && matchesTeachingCohort(thread.teachingExecutionRef, [opportunity.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(opportunity), 'canvas') && opportunity.purpose.kind === 'independent_application'
  }
  if (activity.learningVoidId && activity.learningVoidId !== thread.learningVoidId) return false
  if (activity.sessionContentId) {
    const content = await ctx.db.get(activity.sessionContentId)
    if (!content || content.userId !== userId || content.blueprintRevisionId !== activity.blueprintRevisionId
      || content.objectiveId !== activity.objectiveId || content.revision !== activity.generationInputs.sessionContentRevision
      || !matchesTeachingCohort(thread.teachingExecutionRef, [content.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(content), 'canvas')) return false
    if (content.assessmentPurpose && !['independent_application'].includes(content.assessmentPurpose)) return false
    if (content.assessmentOpportunityId) {
      const context = teachingGuard
        ? await resolveAssessmentDisclosureContextForOwner(ctx, userId, content.assessmentOpportunityId, false, teachingGuard)
        : await resolveAssessmentDisclosureContext(ctx, content.assessmentOpportunityId)
      if (!context || !context.pinsMatch || !context.evidenceAvailable || !context.accessAvailable
        || context.lifecycle.purpose.kind !== 'independent_application') return false
    }
    const opportunities = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q => q.eq('userId', userId).eq('contextPins.studySessionId', content.studySessionId)).take(9)
    if (opportunities.length > 8 || opportunities.some(row => !matchesTeachingCohort(thread.teachingExecutionRef, [row.teachingExecutionRef], teachingGuard, !hasStoredPilotScope(row), 'canvas')
      || (row.contextPins.kind === 'session' && row.contextPins.sessionContentId === content._id && row.purpose.kind !== 'independent_application'))) return false
  }
  if (thread.authorityKind === 'v2_mission' && !thread.learningVoidId) return false
  return thread.learningVoidId ? await canReadAssessmentTeaching(ctx, thread.learningVoidId, teachingGuard) : activity.learningVoidId === null
}

export const adaptiveAttribution = v.object({ contributionId: v.string(), sourceFeature: disclosureLiterals(['chat', 'quiz', 'flashcards', 'podcast', 'documents']),
  classification: disclosureLiterals(['accepted_evidence', 'synthesis', 'inference', 'unknown', 'non_factual']),
  provenanceVersion: v.literal('learn-adaptive.contribution.v1'), sourceStatus: disclosureLiterals(['available', 'source_revision_changed', 'source_unavailable']) })
export const adaptiveActivitySummary = v.object({ id: v.string(), status: adaptiveActivityStatus, activityClass: disclosureLiterals(['factual', 'non_factual']),
  purpose: v.string(), reasonCode: v.string(), boundaryOrdinal: v.number(), attribution: v.union(adaptiveAttribution, v.null()),
  planRevision: v.number(), replacesActivityId: nullableString })
export const adaptiveCompletion = v.object({ version: v.literal('learn-adaptive.representative-completion.v1'), status: disclosureLiterals(['passed', 'needs_practice']),
  basis: v.literal('server_scored_representative_task'), activityId: v.string(), recordedAt: v.number() })
export const adaptiveNextAction = v.object({ kind: v.string(), label: v.string(), reasonCode: v.string(), activityId: nullableString })
export const adaptiveOverrideOptions = v.array(v.object({ key: adaptiveOverrideOptionValidator, label: v.string(), available: v.boolean(),
  unavailableReason: v.union(disclosureLiterals(['state', 'evidence', 'mastery', 'policy']), v.null()) }))
export const adaptiveControls = v.object({ reasonText: v.object({ version: v.literal('learn-adaptive.reason-text.v1'), purpose: v.string(), text: v.string() }),
  selected: v.union(adaptiveOverrideOptionValidator, v.null()), fixedNextPlan: v.union(adaptiveFixedNextPlanValidator, v.null()), options: adaptiveOverrideOptions })
export const adaptiveThreadSummary = v.object({
  ownerId: v.id('users'), thread: v.object({ id: v.id('learningThreads'), goal: v.string(), outcome: v.string(), intent: adaptiveIntent,
    sourceScope: adaptiveSourceScope, evidenceState: v.string(), lifecycle: adaptiveLifecycle, revision: v.number(), lifecycleChangedAt: v.union(v.number(), v.null()),
    authorityKind: disclosureLiterals(['standalone', 'v2_mission']), learningVoidId: v.union(v.id('learningVoids'), v.null()) }),
  currentActivity: v.union(adaptiveActivitySummary, v.null()),
  attemptContext: v.union(v.object({ priorOutcome: nullableString, assistance: v.string() }), v.null()),
  artifact: v.union(v.object({ id: v.id('learningThreadArtifacts'), title: v.string(), status: disclosureLiterals(['draft', 'saved']), activityId: nullableString, historical: v.boolean() }), v.null()),
  unresolvedPoint: nullableString, completion: v.union(adaptiveCompletion, v.null()),
  history: v.array(v.object({ ...adaptiveActivitySummary.fields, updatedAt: v.number() })), nextAction: adaptiveNextAction,
})

export const ASSESSMENT_DISCLOSURE_READS = [
  ['learnV2Journey.listHub', 'hub summary', 'listHub.returns'],
  ['learnV2Journey.getMission', 'journey', 'journeyValidator'],
  ['learnV2Journey.getCurrentMission', 'journey', 'journeyValidator'],
  ['learnV2Journey.getSessionCandidate', 'session selection', 'getSessionCandidate.returns'],
  ['learnV2Blueprints.getBlueprintMap', 'map summary', 'mapSummary'],
  ['learnV2Blueprints.getBlueprintGenerationJob', 'job status', 'getBlueprintGenerationJob.returns'],
  ['learnV2Lifecycle.getLearningVoid', 'Void summary', 'voidSummary'],
  ['learnV2Lifecycle.listLearningVoids', 'Void summary page', 'voidSummary'],
  ['learnV2Lifecycle.getBlueprintRevision', 'Blueprint summary', 'blueprintSummary'],
  ['learnV2Plans.getPlanPreview', 'schedule summary', 'planSummary'],
  ['learnV2Sources.getSource', 'source summary', 'sourceSummary'],
  ['learnV2Sources.listSources', 'source summary page', 'sourceSummary'],
  ['learnV2Sources.listSourceReview', 'contextual source review', 'listSourceReview.returns'],
  ['learnAdaptive.getThread', 'thread summary', 'adaptiveThreadSummary'],
  ['learnAdaptive.getMemory', 'owner memory', 'getMemory.returns'],
  ['learnAdaptive.listThreadHistory', 'thread summary page', 'listThreadHistory.returns'],
  ['learnAdaptive.listResumeCandidates', 'resume summaries', 'listResumeCandidates.returns'],
  ['learnAdaptive.listPromotionProposals', 'proposal summaries', 'proposalSummary'],
  ['learnAdaptive.listThreadArtifacts', 'learner artifacts', 'artifactSummary'],
  ['learnAdaptive.listThreadContributions', 'contribution attribution page', 'contributionSummary'],
  ['learnAdaptive.inspectContributionSource', 'source revision status', 'inspectContributionSource.returns'],
  ['learnAdaptive.getArtifactCanvas', 'validated artifact primitive', 'getArtifactCanvas.returns'],
  ['learnAdaptive.getReflectionCanvas', 'validated reflection primitive', 'getReflectionCanvas.returns'],
  ['learnAdaptiveEvidence.getThreadActivityEvidence', 'contextual evidence', 'evidenceFields'],
  ['learnAdaptiveEvidence.getActivityEvidence', 'contextual evidence, internal alias', 'evidenceFields'],
  ['learnAdaptiveRecovery.getDiagnosticCanvas', 'validated diagnostic primitive and own work', 'getDiagnosticCanvas.returns'],
  ['learnAdaptiveDrafts.getThreadDraft', 'learner draft', 'adaptiveDraftSummary'],
  ['learnAdaptiveClarifications.getInitialDecision', 'fixed clarification template', 'getInitialDecision.returns'],
  ['learnAdaptiveRouting.decideNextActivity', 'verified routing decision receipt', 'commandReturn'],
  ['learnAdaptiveRouting.replayDecision', 'verified routing decision replay', 'decisionValueValidator'],
] as const

export const ASSESSMENT_DISCLOSURE_OTHER_OWNERS = {
  'C5.4 #435': ['learnV2Today.getToday', 'learnV2SessionContent.getSessionContent', 'learnV2SessionContent.startStudySession', 'learnV2SessionContent.retrySessionContentGeneration'],
  'C5.5 #436': ['learnAdaptiveCanvas.attachReadySession', 'learnAdaptiveCanvas.getCanvas', 'learnAdaptiveCanvas.submitCanvasResponse', 'learnAdaptiveCanvas.loadReadyCanvas'],
  'C5.3 #434': ['learnV2Mastery.recordAssistanceUse', 'learnV2Mastery.submitMasteryAttempt', 'learnV2Mastery.submitMasteryAttemptForOwner', 'learnV2Mastery.feedback'],
  'C2.1 #424': ['learnV2Responses.getResponseState', 'learnV2MapCalibration.submitCalibrationAttempt', 'learnV2MapCalibration.replaceDraftMap', 'learnV2MapCalibration.acceptBlueprintMap', 'learnV2MapCalibration.completeCalibration'],
  'C5.1 #432 / C5.4 #435': ['learnV2Assessments.getAssessment', 'learnV2Assessments.getAssessmentDelivery', 'learnV2Assessments.getAssessmentState',
    'learnV2Assessments.getAssessmentStateDelivery', 'learnV2Assessments.grantAssessmentDelivery'],
  'C2.2 #425': ['dataExport.getUserDataPage', 'dataExport.getResponseReceiptPage', 'dataExport.getExportMetadata', 'dataExport.getAttemptAnswersPage', 'dataExport.getCourseSourceDocsPage', 'dataExport.getDocumentDownloadUrl', 'server/api/export/me.get.ts'],
  'C4.2 #430': ['learnV2SearchActions.searchPublicWeb', 'learnV2SourceActions.fetchSource', 'learnV2SourceActions.fetchAndPrepareSourceForReview',
    'messages.listByConversation', 'conversations.getConversation', 'conversations.listRecentForUser', 'conversations.getMostRecentForFolder',
    'server/api/chat/general.post.ts', 'server/api/rag/chat.post.ts', 'server/api/rag/search.post.ts'],
  'C4.3 #431': ['quizzes.getWithQuestions', 'quizzes.startAttempt', 'quizzes.submitAnswer', 'quizzes.submitAllAnswers', 'quizzes.submitAttempt', 'quizzes.getAttemptResults', 'quizzes.getQuizHistory', 'quizzes.listAttempts', 'quizzes.listByFolder',
    'quizAnswerAssessments.listPendingForAttempt', 'quizAnswerAssessments.listPendingForShadowAttempt', 'server/api/quiz/assess-attempt.post.ts',
    'courseSections.get', 'courseSections.listByCourse', 'courseSections.getNextSection', 'courseSections.getOfflineCachePayload', 'courseSections.checkPreFetchStatus',
    'courses.get', 'courses.listByUser', 'courses.listByFolder', 'server/api/learn/section-cache-payload.get.ts', 'reviewItems.listDueForUser', 'reviewItems.listDueWithContext', 'reviewItems.listBySection',
    'flashcardRooms.getRoom', 'flashcardRooms.getRoomVersion', 'flashcardRooms.listRoomVersions', 'flashcardRooms.listRoomsByFolder',
    'server/api/course/generate-outline.post.ts', 'server/api/course/generate-section.post.ts', 'server/api/quiz/generate.post.ts', 'server/api/quiz/topics.post.ts', 'server/api/flashcards/generate.post.ts',
    'documents.listDocumentsByFolder', 'folders.resolveScope', 'folders.searchScopeItems', 'courseSourceDocs.listByCourse',
    'audioOverviews.getCourseScopedOverview', 'audioOverviews.listByFolder', 'audioOverviews.listByRoom', 'audioOverviews.getWithTurns', 'audioOverviews.getTurnUrls', 'audioOverviews.getByShareToken', 'audioOverviews.getTurnUrlsByShareToken',
    'audioOverviewV2.getPlaybackForOwner', 'audioOverviewV2.getPlaybackByShareToken', 'audioOverviewV2.resolveMediaForOwner', 'audioOverviewV2.resolveMediaByShareToken', 'audioOverviewV2.listAlignmentSegments',
    'audioOverviewInterjections.listByOverview', 'audioOverviewInterjections.getTurnUrls', 'audioOverviewInterjectionsV2.getForOwner', 'audioOverviewInterjectionsV2.resolveMediaForOwner', 'audioOverviewRooms.listByFolder', 'audioOverviewRooms.getForConversation',
    'server/api/audio-overview/generate.post.ts', 'server/api/audio-overview/interject.post.ts', 'server/api/audio-overview/jobs/step.post.ts', 'server/api/audio-overview/media/[artifactId].get.ts', 'server/api/audio-overview/public/[token]/media.get.ts', 'server/api/audio-overview/interjections/[interjectionId]/media.get.ts'],
  status_only: ['learnV2Calendar.getStatus', 'learnV2Calendar.listProjections', 'learnV2Calendar.projectSession', 'learnV2CalendarReconciliation.listProposals', 'tasks.get', 'tasks.listByFolder', 'http.ts'],
  internal_only: ['learnV2SessionContent.inputs', 'learnV2SessionContent.getSessionContentGenerationInput', 'learnV2Mastery.getMasteryScoringInput', 'learnV2MapCalibration.getCalibrationScoringInput',
    'learnAdaptiveActivities.replayActivityPlan', 'audioOverviewV2.getForWorkflow', 'audioOverviewJobs.getStepContext', 'audioOverviewJobs.getAlignmentContext'],
} as const

// ============================================================================
// Phase E12 Proof of Learning & "How you're learning" Disclosure Guards (#373)
// ============================================================================

export const PROOF_OF_LEARNING_DISCLOSURE_READS = Object.freeze([
  ['learnV2HowYoureLearning.getHowYoureLearningIndex', 'qualitative concept index', 'howYoureLearningIndexResponsePayloadSchema'],
  ['learnV2HowYoureLearning.getConceptProofDetail', 'post-seal proof of learning detail', 'conceptProofDetailPayloadSchema'],
  ['learnV2HowYoureLearning.getSupportObservationsView', 'qualitative support observations', 'supportObservationsViewPayloadSchema'],
  ['learnV2HowYoureLearning.getPreferencesAndControlsView', 'learner preferences and controls', 'preferencesAndControlsViewPayloadSchema'],
  ['learnV2HowYoureLearning.requestFreshConceptCheck', 'fresh concept check eligibility handoff', 'freshConceptCheckResultPayloadSchema'],
] as const)

export const PROOF_OF_LEARNING_ALLOWED_FIELDS = Object.freeze({
  indexItem: Object.freeze([
    'targetKey',
    'conceptId',
    'title',
    'capabilityId',
    'capabilityTitle',
    'ladderRung',
    'knowledgeUncertainty',
    'lastEvidenceAtUtcMs',
    'lastEvidenceUtcDate',
    'badges',
    'voidContext',
  ] as const),
  conceptProofDetail: Object.freeze([
    'version',
    'status',
    'targetKey',
    'concept',
    'capability',
    'mapping',
    'sourceLineage',
    'masteryLadder',
    'knowledgeEstimate',
    'openCheck',
    'proofComparison',
    'openDisputes',
    'modelStateRevision',
    'asOfUtcMs',
  ] as const),
  proofWorkExcerpt: Object.freeze([
    'role',
    'submissionId',
    'acceptedAtUtcMs',
    'utcDate',
    'checkKind',
    'assistanceLabel',
    'verdict',
    'bodyStatus',
    'promptSummary',
    'responseExcerpt',
    'sealed',
    'deliveryGrantVerified',
  ] as const),
  supportObservationsView: Object.freeze([
    'version',
    'status',
    'modelEnabled',
    'availability',
    'unavailableReason',
    'supportResetEpoch',
    'stateRevision',
    'observationWindowDays',
    'maxObservationsPerConcept',
    'items',
    'hasMoreItems',
    'openDisputes',
    'hasMoreOpenDisputes',
    'asOfUtcMs',
  ] as const),
  preferencesAndControlsView: Object.freeze([
    'version',
    'status',
    'modelControlState',
    'scope',
    'preferences',
    'openDisputes',
    'conceptMappings',
    'asOfUtcMs',
  ] as const),
  freshConceptCheckResult: Object.freeze([
    'version',
    'status',
    'conceptId',
    'capabilityId',
    'handoff',
    'reasonCode',
    'earliestEligibleAtUtcMs',
    'earliestEligibleUtcDate',
    'openCheck',
    'asOfUtcMs',
  ] as const),
})

export const PROOF_OF_LEARNING_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  // Held-out keys, private rubrics, solutions, sibling forms, undelivered prompts
  'referenceSolution',
  'derivation',
  'scoringSpec',
  'scoringSpecId',
  'scoringSpecDigest',
  'criteria',
  'criterionResults',
  'criterionResultsJson',
  'weightPercent',
  'passingScorePercent',
  'assessmentRubricSnapshot',
  'acceptedSets',
  'rubricDigest',
  'criteriaDigest',
  'formLabel',
  'itemKey',
  'itemId',
  'familyId',
  'caseId',
  'caseKey',
  'scenarioFingerprint',
  'solutionFingerprint',
  'declaredStimulus',
  'randomizationSeed',
  'modelSuggestion',
  'confidence',
  // Numeric mastery percentages, posterior stats, gain scores, numeric rates/errors
  'scorePercent',
  'serverScorePercent',
  'posteriorMean',
  'posteriorDispersion',
  'knowledgePosteriorMean',
  'knowledgePosteriorDispersion',
  'positiveWeightUnits',
  'negativeWeightUnits',
  'freshWeightUnits',
  'knowledgePositiveWeightUnits',
  'knowledgeNegativeWeightUnits',
  'knowledgeFreshWeightUnits',
  'helpRate',
  'supportHelpRate',
  'errorRate',
  'supportErrorRate',
  'confidenceMeanError',
  'supportConfidenceMeanError',
  'confidenceMeanSquaredError',
  'supportConfidenceMeanSquaredError',
  'gainScore',
  'masteryPercent',
  'percent',
  // Learning-style labels
  'learningStyle',
  'learningStyles',
  'vark',
  'modalityLabel',
  // Owner identifiers and internal cryptographic/replay digests
  'userId',
  'ownerId',
  'tokenIdentifier',
  'inputDigest',
  'valueDigest',
  'definitionDigest',
  'demandDigest',
  'scoringDemandDigest',
  'subjectDigest',
  'payloadDigest',
  'promptDigest',
  'projectionDigest',
  'deliveryReceiptHash',
  'idempotencyKeyHash',
  'requestDigest',
  'teachingEpochPin',
  'epochId',
  'epochDigest',
  'assessmentDemandDigest',
  'preferenceRevisionsDigest',
  'supportManifestDigest',
])

const FORBIDDEN_KEY_SUFFIX_RE = /(?:Digest|Hash|Fingerprint|Percent|Rate|MeanError|MeanSquaredError|PosteriorMean|PosteriorDispersion|WeightUnits)$/u
const INTERNAL_SHA256_RE = /\bsha256:[0-9a-f]{64}\b/iu
const PLATFORM_PERCENTAGE_RE = /\b\d+(?:\.\d+)?%/u
const LEARNING_STYLE_LABEL_RE = /\b(?:visual|auditory|kinesthetic|reading\/writing|reading_writing)\s+learner\b|\blearning[\s_-]*style\b|\bvark\b/iu
const GAIN_SCORE_RE = /\bgain[\s_-]*score\b/iu
const RUNG_FIELD_NAMES = new Set(['rung', 'ladderRung', 'rungBefore', 'rungAfter'])
const LEARNER_AUTHORED_TEXT_FIELDS = new Set([
  'responseExcerpt',
  'promptSummary',
  'exampleInterests',
  'title',
  'canonicalDefinition',
  'voidTitle',
  'objectiveTitle',
  'conceptTitle',
  'capabilityTitle',
  'coverageSummary',
  'threadOverrideValue',
])

export function sanitizeProofOfLearningText(raw: string, maxCodeUnits: number): string | null {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (cleaned.length === 0) return null
  if (cleaned.length <= maxCodeUnits) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxCodeUnits - 1)).trimEnd()}…`
}

function assertProofPayloadNodeSafe(
  node: unknown,
  path: readonly string[],
  forbiddenOwnerIds: readonly string[],
): void {
  if (node === null || node === undefined) return
  if (typeof node === 'string') {
    const fieldName = path.at(-1) ?? ''
    if (INTERNAL_SHA256_RE.test(node)) {
      throw new LearnInputValidationError(`Proof of Learning disclosure blocked internal digest at ${path.join('.')}`)
    }
    for (const ownerId of forbiddenOwnerIds) {
      if (ownerId.length > 0 && node.includes(ownerId)) {
        throw new LearnInputValidationError(`Proof of Learning disclosure blocked owner identifier at ${path.join('.')}`)
      }
    }
    if (RUNG_FIELD_NAMES.has(fieldName) && node.toLowerCase() === 'mastered') {
      throw new LearnInputValidationError(`Proof of Learning disclosure blocked objective-level mastered label at ${path.join('.')}`)
    }
    const isLearnerAuthored = LEARNER_AUTHORED_TEXT_FIELDS.has(fieldName)
      || (path.length >= 2 && path.at(-2) === 'exampleInterests')
    if (!isLearnerAuthored) {
      if (PLATFORM_PERCENTAGE_RE.test(node)) {
        throw new LearnInputValidationError(`Proof of Learning disclosure blocked numeric percentage at ${path.join('.')}`)
      }
      if (LEARNING_STYLE_LABEL_RE.test(node)) {
        throw new LearnInputValidationError(`Proof of Learning disclosure blocked learning-style label at ${path.join('.')}`)
      }
      if (GAIN_SCORE_RE.test(node)) {
        throw new LearnInputValidationError(`Proof of Learning disclosure blocked gain-score label at ${path.join('.')}`)
      }
    }
    return
  }
  if (typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (let idx = 0; idx < node.length; idx++) {
      assertProofPayloadNodeSafe(node[idx], [...path, String(idx)], forbiddenOwnerIds)
    }
    return
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (PROOF_OF_LEARNING_FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEY_SUFFIX_RE.test(key)) {
      throw new LearnInputValidationError(`Proof of Learning disclosure blocked forbidden field "${key}" at ${[...path, key].join('.')}`)
    }
    assertProofPayloadNodeSafe(value, [...path, key], forbiddenOwnerIds)
  }
}

/**
 * Closed-allowlist runtime disclosure guard for Phase E12 Proof of Learning
 * and "How you're learning" projections (#373). Validates strictly against the
 * closed Zod schema and fails closed if any forbidden field, internal digest,
 * owner ID, numeric mastery percentage/rate, learning-style label, or
 * objective-level `'mastered'` string is present.
 */
export function assertProofOfLearningDisclosureSafe<T>(
  payload: unknown,
  schema: z.ZodType<T>,
  options: { readonly forbiddenOwnerIds?: readonly string[] } = {},
): T {
  const parsed = schema.parse(payload)
  assertProofPayloadNodeSafe(parsed, [], options.forbiddenOwnerIds ?? [])
  return parsed
}
