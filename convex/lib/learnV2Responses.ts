import { hasStoredPilotScope, withPilotMembership, withStoredPilotMembership } from './learnV2PilotBoundary'
import { pilotCheckSeparationStatus } from './learnV2ArtifactLineage'
import { closePilotCheckForSeparation, finalizeExpiredTodayAdmission, settlePilotCheck } from './learnV2MeasurementDueWork'
import { patchOrdinaryLearnCheckClosure, recordPilotDeliveryInterruption } from './learnV2PilotCheckDisposition'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { readLearnAssessmentPlanPin, readLearnSessionPlanPin } from './learnV2PlanPins'
import { getLiveFolder } from './folderAncestry'
import { matchesLearnCanvasThreadRevision } from './learnV2CanvasBinding'
import { getLearnSession, patchLearnSession } from './learnV2SessionStates'
import { isLearnReadIncomplete, learnReadContext, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { LearnAccessError, LearnInputValidationError, LearnScoringInputError } from '../../shared/learn-v2-errors'
import { measurementLearnerResponse } from './learnV2MeasurementItemContract'
import { readLearnAssessmentScoringInput } from './learnV2AssessmentScoringInput'
import { LEARN_MEASUREMENT_ITEM_LIMITS as itemLimits, MeasurementItemBoundsError } from '../../shared/learn-v2-measurement-item-limits'
import { hasMeasurementReadContext, measurementReadContext } from './learnV2MeasurementReadContext'
import { postSealPracticeAcceptanceAuthority, postSealPracticeResponseDependencies, POST_SEAL_HELP_HISTORY_LIMIT } from './learnV2PostSealTeaching'
import { createResponsePrivacyReadContext, privacyRead } from './learnV2PrivacyReadContext'
import { z } from 'zod'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { requireOwnedResponseTarget, requireResponseTargetForOwner } from './learnV2PublicAccess'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef, sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'
import { getScopedMasteryRecord } from './learnV2MasteryScope'
import { liveResponseAggregate, responseActivityWithinBound, sourceBodyAvailable, threadSourceAvailable } from './learnV2ResponsePrivacy'
import { documentHasCurrentRevision, documentMatchesSnapshot } from './learnV2BackingSource'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import {
  acceptResponseCommandSchema, disabledResponseReceipt, disabledLearnV2Result, LEARN_V2_PUBLIC_API_VERSION,
  validateLearnMasterySubmission, parsePublicLearnRequest, terminalizeResponseSchema, authorizeAssistanceSchema,
  type LearnV2AcceptResponseCommand, type LearnV2ResponseState, type LearnV2Terminalization, type LearnV2AssistanceAuthorization,
} from './learnV2PublicContract'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_RESPONSE_TERMINALIZATION_VERSION,
  LEARN_V2_ASSISTANCE_POLICY_VERSION, LEARN_V2_VALIDITY_POLICY_VERSION, LEARN_V2_RESPONSE_LIMITS,
  learnSerializedBytes, parseLearnContract, learnAssistanceSnapshotSchema, learnValiditySnapshotSchema,
  learnResponseSlotPinsSchema, learnResponseDependencySchema, learnResponseReceiptSchema, learnResponseTerminalizedResultSchema,
  learnPracticeSlotAssistanceStorageSchema,
  isExpiredLearnRejectionReceipt, resolveLearnInstrumentation, validateLearnAcceptResponseRequest, validateLearnFinalResponseBundle,
  learnIdSchema, learnTimestampSchema, learnCodeSchema, learnVersionSchema,
  type LearnResponseTarget, type LearnResponseReceipt, type LearnAssistanceSnapshot,
  type learnAcceptResponseEntrySchema, type LEARN_V2_RESPONSE_REJECTION_CODES,
} from '../../shared/learn-v2-responses'
import {
  learnResponseScopeSchema, deriveLearnAssessmentResponseContext, learnAssessmentPinsSchema, learnAssessmentBoundSurface,
  learnScorerBindingSchema, learnMeasurementAllocationSchema, type LearnResponseScope,
} from '../../shared/learn-v2-measurement'
import {
  learnAssessmentPurposeSchema, doesLearnAssessmentPurposeMatchPins, evaluateLearnAssessmentEligibility, isLearnAssessmentTestOnly,
} from '../../shared/learn-v2-delayed-check'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, learnAttemptHistorySchema } from '../../shared/learn-v2-assessment-disclosure'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_LIMITS, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { isLearnM2TutorEnabled } from '../../shared/learn-m2-tutor'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import {
  dispatchPhaseEAssessmentAcceptancePostCommit,
  dispatchPhaseEPracticeActivityPostCommit,
} from './learnPhaseEPostCommit'
import {
  evaluatePhaseEMasteryLadderDeliveryGate,
  isPhaseEMasteryLadderEpochRef,
} from './learnV2MasteryLadder'
import { finalizeLearnDelayedCheckSession } from './learnV2DelayedDelivery'
import { hasTodayReadRoom, queueTodayDeliveryInterruption, readTodayAdmission, readTodayGateInterruptions, readTodayPreparationRows,
  recordTodayGateInterruptions, recordTodayResponseRefusal, todayDeliveryAccessDenied, usesTodayAdmission, wakeTodayAdmission } from './learnV2TodayAdmission'
import { todayMeasurementCaseExposed } from './learnV2Measurement'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { hasLearnCarriedSessionAuthority, hasLearnReflowPlanAuthority, hasLearnSessionReflowAuthority } from './learnV2FixedChecks'
import {
  appendLearnMeasurementFact, nextLearnMeasurementSourceSequence, readLearnFirstCheckFact, writeLearnMeasurementEnrollmentFact, writeLearnResponseAcceptanceFact,
} from './learnV2MeasurementFacts'

type ReadCtx = QueryCtx | MutationCtx
type Target = Doc<'learnResponseSlots'> | Doc<'learnAssessmentOpportunities'>
type Entry = z.infer<typeof learnAcceptResponseEntrySchema>
type Dependency = z.infer<typeof learnResponseDependencySchema>
type Rejection = typeof LEARN_V2_RESPONSE_REJECTION_CODES[number]
const REJECTION_RETENTION_MS = LEARN_V2_RESPONSE_LIMITS.rejectionRetentionDays * 86_400_000

class ResponseRejection extends Error {
  constructor(readonly code: Rejection) { super(code) }
}
function reject(code: Rejection): never { throw new ResponseRejection(code) }
function rejected(reasonCode: Rejection): LearnResponseReceipt {
  return { kind: 'rejected', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode }
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
async function digest(value: unknown) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}
function scope(row: Target | Doc<'learnResponses'>): LearnResponseScope {
  return parseLearnContract(learnResponseScopeSchema, row.scopeKind === 'standalone'
    ? { scopeKind: row.scopeKind, threadId: row.threadId, activityId: row.activityId, threadRevision: row.threadRevision,
        activityRevision: row.activityRevision, activityContractVersion: row.activityContractVersion }
    : { scopeKind: row.scopeKind, learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId,
        objectiveId: row.objectiveId, blueprintRecordRevision: row.blueprintRecordRevision, assessmentContractVersion: row.assessmentContractVersion,
        assessmentContractDigest: row.assessmentContractDigest, depth: row.depth, contextPins: row.contextPins })
}
function anchors(row: Target | Doc<'learnResponses'>) {
  if (row.scopeKind === 'standalone') return { threadId: row.threadId }
  return { learningVoidId: row.learningVoidId,
    ...(row.contextPins.kind === 'session' && row.contextPins.canvas ? { threadId: row.contextPins.canvas.threadId } : {}) }
}
function aggregate(row: Target | Doc<'learnResponses'>) {
  return row.scopeKind === 'v2' ? { learningVoidId: row.learningVoidId } : { threadId: row.threadId }
}
function targetReference(row: Target): LearnResponseTarget {
  return 'stage' in row ? { responseSlotId: row._id } : { assessmentOpportunityId: row._id }
}
function requireAvailable(row: { evidenceStatus: string, invalidatedAt?: number }) {
  if (row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined) reject('evidence_unavailable')
}

async function currentScope(ctx: ReadCtx, userId: string, row: Target, teachingGuard?: AnyTeachingTxGuard) {
  const pins = scope(row)
  requireAvailable(row)
  if (!await liveResponseAggregate(ctx, userId, row)) reject('unavailable')
  if ('stage' in row && row.scopeKind === 'v2' && row.stage === 'practice' && row.slotKey.startsWith('post-seal:')) {
    if (!await postSealPracticeAcceptanceAuthority(ctx, userId, row, teachingGuard)) reject('unavailable')
    return { pins, session: null, content: null }
  }
  if (pins.scopeKind === 'standalone') {
    const [thread, activity] = await Promise.all([ctx.db.get(pins.threadId), ctx.db.get(pins.activityId)])
    if (!thread || !activity || thread.deletionStartedAt !== undefined || ['ended', 'rollback'].includes(thread.lifecycle)) reject('unavailable')
    if (thread.revision !== pins.threadRevision || activity.planRevision !== pins.activityRevision
      || activity.contractVersion !== pins.activityContractVersion || thread.currentActivityId !== activity._id
      || activity.status !== 'started' || activity.activityClass !== 'non_factual'
      || activity.primitivePlan.length !== 1 || activity.primitivePlan[0]?.type !== 'diagnostic_prompt') reject('pins_mismatch')
    return { pins, session: null, content: null }
  }
  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(pins.learningVoidId), ctx.db.get(pins.blueprintRevisionId), ctx.db.get(pins.objectiveId),
  ])
  const folder = learningVoid && await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!learningVoid || !folder || !blueprint || !objective) reject('unavailable')
  if (learningVoid.activeBlueprintRevisionId !== blueprint._id || blueprint.status !== 'accepted'
    || blueprint.recordRevision !== pins.blueprintRecordRevision || (objective.depth ?? 'working') !== pins.depth
    || typeof objective.assessmentContract !== 'object' || objective.assessmentContract.version !== pins.assessmentContractVersion
    || await digest(objective.assessmentContract) !== pins.assessmentContractDigest) reject('pins_mismatch')
  const context = pins.contextPins
  if (context.kind === 'calibration') return { pins, session: null, content: null }
  const [plan, revision] = await Promise.all([ctx.db.get(context.studyPlanId), ctx.db.get(context.studyPlanRevisionId)])
  const carriedSession = context.kind === 'session' ? await getLearnSession(ctx, context.studySessionId) : null
  const hasWorkPin = 'purpose' in row && row.workPlanPinId !== undefined
  const frozenPlan = revision && ('purpose' in row && row.workPlanPinId
    ? await readLearnAssessmentPlanPin(ctx, row, revision)
    : 'purpose' in row && (row.purpose.kind === 'measurement_cold' || row.purpose.kind === 'measurement_delayed')
      && await hasLearnReflowPlanAuthority(ctx, userId, revision, context.planRecordRevision)
      || carriedSession && (await readLearnSessionPlanPin(ctx, carriedSession, revision)
        || await hasLearnCarriedSessionAuthority(ctx, userId, carriedSession, revision, context.planRecordRevision)))
  if (!plan || !revision || !frozenPlan && (hasWorkPin || plan.activeRevisionId !== revision._id || revision.status !== 'accepted'
      || revision.recordRevision !== context.planRecordRevision)
    || revision.blueprintRevisionId !== blueprint._id || revision.blueprintRecordRevision !== blueprint.recordRevision
    || revision.revision !== context.planRevision) reject('pins_mismatch')
  if (hasWorkPin && 'purpose' in row && row.purpose.kind === 'independent_application' && plan.activeRevisionId !== revision._id
    && (!carriedSession || !await hasLearnSessionReflowAuthority(ctx, userId, carriedSession, revision, context.planRecordRevision))) reject('pins_mismatch')
  if (context.kind === 'planned_measurement') return { pins, session: null, content: null }
  const [session, content] = await Promise.all([getLearnSession(ctx, context.studySessionId), ctx.db.get(context.sessionContentId)])
  if (!session || !content || session.status !== 'in_progress' || session.revision !== context.sessionRevision
    || content.status !== 'published' || content.revision !== context.contentRevision || content.inputDigest !== context.contentInputDigest
    || content.generatorVersion !== context.generatorVersion || content.studyPlanRevisionId !== revision._id
    || session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision) reject('pins_mismatch')
  if (context.canvas) {
    const [thread, activity] = await Promise.all([ctx.db.get(context.canvas.threadId), ctx.db.get(context.canvas.activityId)])
    if (!thread || !activity || thread.deletionStartedAt !== undefined || !matchesLearnCanvasThreadRevision(thread, context.canvas)
      || thread.currentActivityId !== activity._id || activity.planRevision !== context.canvas.activityRevision
      || activity.planVersion !== context.canvas.planVersion || activity.replayVersion !== context.canvas.replayVersion
      || activity.rendererVersion !== context.canvas.rendererVersion || activity.evaluationContract.version !== context.canvas.evaluationVersion
      || ['ended', 'replaced', 'blocked'].includes(activity.status)) reject('pins_mismatch')
    if (thread.lifecycle === 'paused') reject('stale_revision')
    if (!await threadSourceAvailable(ctx, userId, thread)) reject('evidence_unavailable')
  }
  return { pins, session, content }
}

async function snapshotDependency(ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>, id: Id<'learnSourceSnapshots'>, manifest: string) {
  if (!await sourceBodyAvailable(ctx, userId, id)) reject('evidence_unavailable')
  const source = await ctx.db.get(id)
  if (!source || source.userId !== userId || source.learningVoidId !== learningVoidId
    || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted' || source.conflictStatus !== 'clear'
    || source.evidencePurgedAt !== undefined || source.rightsStatus === 'prohibited') reject('evidence_unavailable')
  const identity = await ctx.db.get(source.sourceIdentityId)
  if (!identity || identity.userId !== userId || identity.learningVoidId !== learningVoidId || identity.tombstonedAt !== undefined) reject('evidence_unavailable')
  if (identity.folderDocumentId) {
    const document = await ctx.db.get(identity.folderDocumentId)
    const folder = document && await getLiveFolder(ctx, userId, document.folderId)
    if (!document || document.userId !== userId || document.status !== 'success' || !folder
      || !documentMatchesSnapshot(document, source)) reject('evidence_unavailable')
  }
  return parseLearnContract(learnResponseDependencySchema, { kind: 'snapshot', sourceSnapshotId: source._id,
    sourceSnapshotRevision: source.revision, sourceRecordRevision: source.recordRevision ?? 1, supportManifestDigest: manifest })
}

async function threadDependencies(ctx: ReadCtx, userId: string, thread: Doc<'learningThreads'>, threadRevision: number): Promise<Dependency[]> {
  if (thread.sourceScope.kind === 'none') return []
  if (thread.sourceScope.kind === 'document') {
    const id = ctx.db.normalizeId('documents', thread.sourceScope.sourceId)
    const document = id && await ctx.db.get(id)
    const folder = document && await getLiveFolder(ctx, userId, document.folderId)
    if (!document || document.userId !== userId || document.status !== 'success' || !folder
      || !document.sourceRevision || !documentHasCurrentRevision(document)) reject('evidence_unavailable')
    return [parseLearnContract(learnResponseDependencySchema, { kind: 'document', documentId: document._id, sourceRevision: document.sourceRevision.trim() })]
  }
  if (thread.sourceScope.kind !== 'folder') return []
  const id = ctx.db.normalizeId('folders', thread.sourceScope.sourceId)
  const folder = id && await ctx.db.get(id)
  if (!folder || folder.userId !== userId) reject('evidence_unavailable')
  return [parseLearnContract(learnResponseDependencySchema, { kind: 'folder', folderId: folder._id, scopeRevision: `thread:${threadRevision}` })]
}

async function responseDependencies(ctx: ReadCtx, userId: string, authority: Awaited<ReturnType<typeof currentScope>>, row: Target, teachingGuard?: AnyTeachingTxGuard): Promise<Dependency[]> {
  const { pins, content } = authority
  if ('stage' in row && row.scopeKind === 'v2' && row.stage === 'practice' && row.slotKey.startsWith('post-seal:')) {
    return await postSealPracticeResponseDependencies(ctx, userId, row, teachingGuard)
  }
  if (pins.scopeKind === 'standalone') return await threadDependencies(ctx, userId, (await ctx.db.get(pins.threadId))!, pins.threadRevision)
  const sources = new Set<Id<'learnSourceSnapshots'>>()
  const supportPins: unknown[] = []
  const item = 'assessmentPins' in row && row.assessmentPins.kind === 'measurement' ? row.assessmentPins.itemPins : null
  const today = 'assessmentPins' in row && row.todayAdmission === 'open'
  if (item) {
    const claimQuery = ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item.itemId))
    const claims = today ? await readTodayPreparationRows(ctx, claimQuery, itemLimits.claims + 1) : await claimQuery.take(itemLimits.claims + 1)
    if (!claims) throwLearnReadBudgetExceeded()
    if (!claims.length || claims.length > itemLimits.claims) reject('evidence_unavailable')
    let evidenceRows = 0
    for (const claim of claims) {
      requireAvailable(claim)
      if (claim.scoringSpecId !== item.scoringSpecId) reject('pins_mismatch')
      const supportQuery = ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_claimId', q => q.eq('userId', userId).eq('claimId', claim._id))
      const supports = today ? await readTodayPreparationRows(ctx, supportQuery, itemLimits.supportsPerClaim + 1) : await supportQuery.take(itemLimits.supportsPerClaim + 1)
      if (!supports) throwLearnReadBudgetExceeded()
      evidenceRows += supports.length
      if (evidenceRows > itemLimits.evidenceRows) reject('item_evidence_limit')
      if (!supports.length || supports.length > itemLimits.supportsPerClaim) reject('evidence_unavailable')
      for (const support of supports) {
        requireAvailable(support)
        const excerpt = await ctx.db.get(support.sourceExcerptId)
        const source = await ctx.db.get(support.sourceSnapshotId)
        if (support.entailment !== 'entailed' || !excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined
          || excerpt.sourceSnapshotId !== support.sourceSnapshotId || !source || source.revision !== support.sourceSnapshotRevision
          || (source.recordRevision ?? 1) !== support.sourceRecordRevision || source.contentHash !== support.sourceContentHash
          || source.sourceRevision !== support.sourceRevision) reject('evidence_unavailable')
        sources.add(support.sourceSnapshotId)
      }
    }
  }
  if (content && !item) {
    const claims = await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(33)
    if (!claims.length || claims.length > 32) reject('evidence_unavailable')
    for (const claim of claims) {
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9)
      if (!supports.length || supports.length > 8) reject('evidence_unavailable')
      for (const support of supports) {
        const excerpt = await ctx.db.get(support.sourceExcerptId)
        const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
        if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined || !sourceId || excerpt.sourceSnapshotId !== sourceId
          || support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available'
          || !support.verifierVersion || (support.confidence ?? 0) < 0.8) reject('evidence_unavailable')
        sources.add(sourceId)
        supportPins.push([support._id, sourceId, support.verifierVersion])
      }
    }
  } else if (!item) {
    const links = await ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', pins.objectiveId)).take(65)
    if (links.length > 64) reject('source_scope_too_large')
    for (const link of links) if (link.coverage !== 'gap') sources.add(link.sourceSnapshotId)
  }
  if (!sources.size) reject('evidence_unavailable')
  if (sources.size > 64) reject('source_scope_too_large')
  const manifest = item?.supportManifestDigest ?? ('assessmentPins' in row && row.assessmentPins.kind !== 'measurement'
    ? row.assessmentPins.supportManifestDigest : await digest(supportPins))
  const result: Dependency[] = []
  for (const id of [...sources].sort()) {
    if (today && !await hasTodayReadRoom(ctx, 8)) throwLearnReadBudgetExceeded()
    result.push(await snapshotDependency(ctx, userId, pins.learningVoidId, id, manifest))
  }
  if (pins.contextPins.kind === 'session' && pins.contextPins.canvas) {
    const thread = await ctx.db.get(pins.contextPins.canvas.threadId)
    if (!thread || !await threadSourceAvailable(ctx, userId, thread)) reject('evidence_unavailable')
    result.push(...await threadDependencies(ctx, userId, thread, pins.contextPins.canvas.threadRevision))
  }
  if (result.length > 64) reject('source_scope_too_large')
  return result
}

async function requireDelivery(ctx: ReadCtx, userId: string, row: Target, now: number, teachingGuard?: AnyTeachingTxGuard) {
  const id = 'stage' in row ? row.deliveryExposureId : row.deliveryGrantId
  const grant = id && await ctx.db.get(id)
  if (!grant || grant.userId !== userId || !['granted', 'acknowledged', 'known'].includes(grant.status)
    || grant.serverTime > now || grant.purpose === 'assistance_requested_denied') reject('not_delivered')
  if (!teachingGuard) {
    if (!isLegacyTeachingAllowed([grant.teachingExecutionRef])) reject('unavailable')
  } else if (!sameStoredTeachingRef(row.teachingExecutionRef, grant.teachingExecutionRef)) {
    throw new LearnTeachingUnavailableError()
  }
  if (row.scopeKind === 'standalone') {
    if (grant.threadId !== row.threadId || grant.activityId !== row.activityId) reject('not_delivered')
  } else if (grant.learningVoidId !== row.learningVoidId || grant.objectiveId !== row.objectiveId || grant.blueprintRevisionId !== row.blueprintRevisionId) reject('not_delivered')
  if ('stage' in row) {
    parseLearnContract(learnResponseSlotPinsSchema, { stage: row.stage, slotKey: row.slotKey, blockId: row.blockId,
      promptDigest: row.promptDigest, promptRevision: row.promptRevision, responseFormatVersion: row.responseFormatVersion,
      deliveryExposureId: row.deliveryExposureId, revision: row.revision,
      ...(row.confidenceRequested === undefined ? {} : { confidenceRequested: row.confidenceRequested }) })
    if (grant.projectionDigest !== row.promptDigest || grant.assessmentOpportunityId !== undefined) reject('pins_mismatch')
  } else {
    const pins = parseLearnContract(learnAssessmentPinsSchema, row.assessmentPins)
    const identity = pins.kind === 'measurement' ? pins.itemPins : pins
    if (grant.assessmentOpportunityId !== row._id || grant.caseId !== identity.caseId || grant.projectionDigest !== identity.promptDigest
      || (pins.kind === 'measurement' && (grant.itemId !== pins.itemPins.itemId || grant.itemRevision !== pins.itemPins.itemRevision
        || grant.familyId !== pins.itemPins.familyId || grant.formLabel !== pins.itemPins.formLabel))) reject('pins_mismatch')
  }
  return grant
}

async function matchingAssignment(ctx: ReadCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>) {
  const purpose = parseLearnContract(learnAssessmentPurposeSchema, row.purpose)
  const purposeId = 'assignmentId' in purpose ? purpose.assignmentId : undefined
  if (purposeId && row.assignmentId !== purposeId) reject('pins_mismatch')
  if (!row.assignmentId) return null
  const assignment = await ctx.db.get(row.assignmentId)
  if (!assignment || assignment.userId !== userId || assignment.learningVoidId !== row.learningVoidId
    || assignment.blueprintRevisionId !== row.blueprintRevisionId || assignment.objectiveId !== row.objectiveId
    || assignment.blueprintRecordRevision !== row.blueprintRecordRevision || assignment.depth !== row.depth
    || assignment.assessmentContractDigest !== row.assessmentContractDigest || assignment.assessmentContractVersion !== row.assessmentContractVersion) reject('pins_mismatch')
  requireAvailable(assignment)
  if (assignment.status === 'admitted') {
    const allocation = parseLearnContract(learnMeasurementAllocationSchema, assignment.allocation)
    if (row.assessmentPins.kind === 'measurement') {
      const assigned = purpose.kind === 'measurement_cold' ? allocation.cold
        : purpose.kind === 'measurement_delayed'
          ? allocation.kind === 'three_case' ? (purpose.horizonDays === 7 ? allocation.day7 : allocation.day30)
            : allocation.horizonDays === purpose.horizonDays ? allocation.delayed : null
          : null
      if (!assigned || !await measurementAllocationMatches(ctx, userId, row, assignment)) reject('pins_mismatch')
    }
  }
  return assignment
}

async function assessmentValidity(ctx: ReadCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  authority: Awaited<ReturnType<typeof currentScope>>, assistance: LearnAssistanceSnapshot, now: number,
  assignment: Awaited<ReturnType<typeof matchingAssignment>>, historyKnown: boolean,
  teachingGuard?: AnyTeachingTxGuard) {
  const purpose = parseLearnContract(learnAssessmentPurposeSchema, row.purpose)
  parseLearnContract(learnScorerBindingSchema, row.scoringBinding)
  if (now < row.openAt || now >= row.closeAt) reject('outside_window')
  if (row.operationalEligibility !== 'eligible') reject('unavailable')
  const pins = parseLearnContract(learnAssessmentPinsSchema, row.assessmentPins)
  const measurement = pins.kind === 'measurement'
  if (!doesLearnAssessmentPurposeMatchPins(purpose, pins)) reject('pins_mismatch')
  const caseId = measurement ? pins.itemPins.caseId : pins.caseId
  const caseRow = await ctx.db.get(caseId)
  if (!caseRow || caseRow.userId !== userId) reject('pins_mismatch')
  const today = row.todayAdmission === 'open'
  let previous: boolean
  if (today) previous = await todayMeasurementCaseExposed(ctx, userId, caseId, row._id)
  else {
    const exposures = await responseExposureHistory(ctx, userId, { caseId })
    if (exposures.length > 64) reject('unavailable')
    previous = exposures.some(exposure => exposure.status !== 'requested_denied' && exposure.serverTime <= now && exposure.assessmentOpportunityId !== row._id)
  }
  const novel = previous ? 'no' : historyKnown && caseRow.identityValidationId ? 'yes' as const : 'unknown' as const
  assistance.priorExposure = previous ? 'known' : historyKnown ? 'prospectively_unexposed' : 'unknown'
  if (measurement) {
    const itemPins = pins.itemPins
    const [item, family, spec, validation] = await Promise.all([
      ctx.db.get(itemPins.itemId), ctx.db.get(itemPins.familyId), ctx.db.get(itemPins.scoringSpecId), ctx.db.get(itemPins.publicationValidationId),
    ])
    if (!item || !family || !spec || !validation || [item, family, spec, validation].some(value => value.userId !== userId
      || value.learningVoidId !== row.learningVoidId || value.blueprintRevisionId !== row.blueprintRevisionId
      || value.objectiveId !== row.objectiveId || value.blueprintRecordRevision !== row.blueprintRecordRevision
      || value.assessmentContractVersion !== row.assessmentContractVersion
      || value.assessmentContractDigest !== row.assessmentContractDigest
      || value.depth !== row.depth)) reject('pins_mismatch')
    for (const value of [item, family, spec, validation]) requireAvailable(value)
    if (item.status !== 'published' || !item.prompt || family.status === 'quarantined' || family.status === 'retired'
      || validation.decision !== 'pass' || validation.subject.kind !== 'item' || validation.subject.itemId !== item._id
      || validation.subjectRevision !== item.revision || validation.check !== 'publication'
      || item.revision !== itemPins.itemRevision || item.promptDigest !== itemPins.promptDigest || item.caseId !== caseId
      || item.familyId !== family._id || item.familyRevision !== itemPins.familyRevision || family.revision !== itemPins.familyRevision
      || item.formLabel !== itemPins.formLabel || family.equivalenceVersion !== itemPins.equivalenceVersion
      || item.scoringSpecId !== spec._id || spec.itemId !== item._id || spec.revision !== itemPins.scoringSpecRevision
      || spec.digest !== itemPins.scoringSpecDigest || item.supportManifestDigest !== itemPins.supportManifestDigest
      || canonical(spec.scoringBinding) !== canonical(row.scoringBinding) || caseRow.usageClass !== 'measurement_reserved') reject('pins_mismatch')
  } else if (pins.kind === 'session_application') {
    if (!authority.content || !authority.content.assessmentRubricSnapshot) reject('pins_mismatch')
    const rubric: unknown = JSON.parse(authority.content.assessmentRubricSnapshot)
    const blocks = await ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', authority.content!._id)).take(16)
    const prompts = blocks.filter(block => (block.kind === 'independent_application' || block.kind === 'transfer_challenge') && block.content)
    if (prompts.length !== 1 || await digest(prompts[0]!.content) !== pins.promptDigest || await digest(rubric) !== pins.rubricDigest) reject('pins_mismatch')
  } else if (pins.assessmentContractDigest !== row.assessmentContractDigest || pins.assessmentContractVersion !== row.assessmentContractVersion) reject('pins_mismatch')
  const { record } = await getScopedMasteryRecord(ctx, userId, row.blueprintRevisionId, row.objectiveId)
  if (purpose.kind === 'retained_transfer') {
    const basis = await ctx.db.get(purpose.basisAttemptId)
    if (!basis || basis.userId !== userId || basis.objectiveId !== row.objectiveId || basis.blueprintRevisionId !== row.blueprintRevisionId) reject('pins_mismatch')
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([basis.teachingExecutionRef])) reject('pins_mismatch')
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [row.teachingExecutionRef, basis.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(basis),
        surface: row.contextPins.kind === 'session' && row.contextPins.canvas ? 'canvas' : 'other',
      })
    }
  }
  const teachings = today ? [] : await responseExposureHistory(ctx, userId, { learningVoidId: row.learningVoidId })
  const coldBeforeTeaching = teachings.length <= 64 && !teachings.some(exposure => exposure.objectiveId === row.objectiveId
    && exposure.serverTime <= now && exposure.status !== 'requested_denied' && ['teaching', 'practice', 'feedback'].includes(exposure.purpose))
  const eligibility = evaluateLearnAssessmentEligibility({ purpose, acceptedAt: now, acceptedT0: true, evidenceAvailable: true,
    pinsMatch: true, deliveryGranted: true, historyKnown, novelCase: novel, inAssignedWindow: true,
    assignmentAdmitted: assignment?.status === 'admitted', coldBeforeTeaching, assistance,
    previousState: record?.state ?? 'unseen', firstIndependentLocalDate: record?.firstIndependentLocalDate ?? null,
    firstIndependentTimezone: record?.firstIndependentTimezone ?? null })
  const phaseEUtcRetainedEligible = HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.masteryLadder
    && purpose.kind === 'retained_transfer'
    && isPhaseEMasteryLadderEpochRef(row.teachingExecutionRef)
    && eligibility.reasonCodes.length === 1
    && eligibility.reasonCodes[0] === 'retained_promotion_ineligible'
  const effectiveMasteryEligible = phaseEUtcRetainedEligible ? true : eligibility.masteryEligible
  const effectiveExclusionReasons = phaseEUtcRetainedEligible ? [] : eligibility.reasonCodes
  const validity = parseLearnContract(learnValiditySnapshotSchema, { policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
    status: eligibility.measurementEligible || effectiveMasteryEligible ? 'valid' : 'excluded',
    measurementEligible: eligibility.measurementEligible, masteryEligible: effectiveMasteryEligible,
    exclusionReasons: effectiveExclusionReasons.length ? effectiveExclusionReasons : [] })
  return { validity, stateAtAcceptance: record?.state ?? 'unknown' as const }
}

async function practiceHelpTimestamps(ctx: ReadCtx, userId: string, row: Doc<'learnResponseSlots'>, now: number) {
  const assistance = row.stage === 'practice' ? row.practiceAssistance : undefined
  if (!assistance) return null
  parseLearnContract(learnPracticeSlotAssistanceStorageSchema, assistance)
  const history = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_practiceHelp_responseSlotId', q =>
    q.eq('userId', userId).eq('practiceHelp.responseSlotId', row._id)).take(POST_SEAL_HELP_HISTORY_LIMIT + 1)
  if (history.length > POST_SEAL_HELP_HISTORY_LIMIT || history.length !== assistance.deliveryCount) reject('pins_mismatch')
  history.sort((a, b) => a.practiceHelp!.assistanceSequence - b.practiceHelp!.assistanceSequence)
  let hint: number | null = null
  let reveal: number | null = null
  let hintCount = 0
  let workedExampleCount = 0
  for (const [index, exposure] of history.entries()) {
    if (exposure.userId !== userId || exposure.status !== 'granted' || exposure.purpose !== 'practice'
      || !sameStoredTeachingRef(exposure.teachingExecutionRef, row.teachingExecutionRef)
      || exposure.assessmentOpportunityId !== undefined || exposure.practiceHelp?.responseSlotId !== row._id
      || exposure.practiceHelp.assistanceSequence !== index + 1
      || exposure.practiceHelp.practiceBindingId !== history[0]!.practiceHelp!.practiceBindingId
      || !Number.isFinite(exposure.serverTime) || exposure.serverTime < row.createdAt || exposure.serverTime > now) reject('pins_mismatch')
    if (exposure.practiceHelp.kind === 'hint') { hint ??= exposure.serverTime; hintCount++ }
    else { reveal ??= exposure.serverTime; workedExampleCount++ }
  }
  const last = history.at(-1)
  if (hintCount !== assistance.hintCount || workedExampleCount !== assistance.workedExampleCount
    || last?._id !== assistance.lastAuthorizationId || last.serverTime !== assistance.lastDeliveredAt) reject('pins_mismatch')
  return { hint, reveal }
}

async function responseExposureHistory(ctx: ReadCtx, userId: string, scope: { opportunity: Doc<'learnAssessmentOpportunities'> }
  | { learningVoidId: Id<'learningVoids'> } | { caseId: Id<'learnAssessmentCases'> }) {
  const lower = 'opportunity' in scope ? ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
    q.eq('userId', userId).eq('assessmentOpportunityId', scope.opportunity._id).lt('status', 'requested_denied'))
    : 'learningVoidId' in scope ? ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_learningVoidId_and_status', q =>
      q.eq('userId', userId).eq('learningVoidId', scope.learningVoidId).lt('status', 'requested_denied'))
      : ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_status_and_assessmentOpportunityId', q =>
        q.eq('userId', userId).eq('caseId', scope.caseId).lt('status', 'requested_denied'))
  const before = await readTodayPreparationRows(ctx, lower, 65)
  if (!before) throwLearnReadBudgetExceeded()
  if (before.length === 65) return before
  const upper = 'opportunity' in scope ? ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
    q.eq('userId', userId).eq('assessmentOpportunityId', scope.opportunity._id).eq('status', 'unknown'))
    : 'learningVoidId' in scope ? ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_learningVoidId_and_status', q =>
      q.eq('userId', userId).eq('learningVoidId', scope.learningVoidId).eq('status', 'unknown'))
      : ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_status_and_assessmentOpportunityId', q =>
        q.eq('userId', userId).eq('caseId', scope.caseId).eq('status', 'unknown'))
  const after = await readTodayPreparationRows(ctx, upper, 65 - before.length)
  if (!after) throwLearnReadBudgetExceeded()
  return [...before, ...after]
}

const MAX_TUTOR_ASSISTANCE_TURNS_SCAN = 64

async function inspectActiveTutorHintsForOpportunity(
  ctx: ReadCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  openAt: number,
  acceptedAt: number,
): Promise<{
  overflow: boolean
  earliestHintAt: number | null
  earliestRevealAt: number | null
}> {
  if (!isLearnM2TutorEnabled()) {
    return { overflow: false, earliestHintAt: null, earliestRevealAt: null }
  }
  const turns = await ctx.db
    .query('learnSessionTutorTurns')
    .withIndex('by_userId_and_studySessionId_and_turnSequence', q =>
      q.eq('userId', userId).eq('studySessionId', studySessionId))
    .order('desc')
    .take(MAX_TUTOR_ASSISTANCE_TURNS_SCAN + 1)
  if (turns.length > MAX_TUTOR_ASSISTANCE_TURNS_SCAN) {
    return { overflow: true, earliestHintAt: null, earliestRevealAt: null }
  }
  let earliestHintAt: number | null = null
  let earliestRevealAt: number | null = null
  for (const turn of turns) {
    if (turn.createdAt > acceptedAt) continue
    if (turn.action === 'fresh_independent_problem' && turn.createdAt <= openAt) {
      break
    }
    if (turn.createdAt < openAt) continue
    if (turn.action === 'progressive_hint') {
      if (turn.hintTierDisclosed === 4) {
        earliestRevealAt = earliestRevealAt === null ? turn.createdAt : Math.min(earliestRevealAt, turn.createdAt)
      }
      else {
        earliestHintAt = earliestHintAt === null ? turn.createdAt : Math.min(earliestHintAt, turn.createdAt)
      }
    }
  }
  return { overflow: false, earliestHintAt, earliestRevealAt }
}

async function prepareResponse(ctx: MutationCtx, userId: string, entry: Entry, row: Target, now: number, teachingGuard?: AnyTeachingTxGuard) {
  if (row.submissionId) reject('already_accepted')
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && 'assessmentPins' in row) {
    const separation = await pilotCheckSeparationStatus(ctx, userId, row)
    if (separation === 'incomplete') reject(SEPARATION_VERIFICATION_INCOMPLETE)
    if (separation === 'unavailable') {
      const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
      if (assignment?.userId === userId && assignment.status === 'admitted' && assignment.learningVoidId === row.learningVoidId) {
        await closePilotCheckForSeparation(ctx, assignment, row)
      }
      reject('evidence_unavailable')
    }
  }
  if (entry.expectedRevision !== row.revision) reject('stale_revision')
  if ('stage' in row ? row.status !== 'open' : row.phase !== 'test_open' || row.pilotLearnerCancelledAt !== undefined) reject('unavailable')
  if (HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.masteryLadder && 'assessmentPins' in row) {
    const phaseEGate = await evaluatePhaseEMasteryLadderDeliveryGate(ctx, userId, row, now, 'acceptance')
    if (phaseEGate.active && !phaseEGate.allowed) {
      if (
        phaseEGate.reasonCode === 'teaching_gap_not_met'
        || phaseEGate.reasonCode === 'independent_delay_not_met'
        || phaseEGate.reasonCode === 'retained_spacing_not_met'
        || phaseEGate.reasonCode === 'retained_promotion_ineligible'
      ) {
        reject('outside_window')
      }
      if (
        phaseEGate.reasonCode === 'evidence_unavailable'
        || phaseEGate.reasonCode === 'inventory_unavailable'
        || phaseEGate.reasonCode === 'unknown_history'
      ) {
        reject('evidence_unavailable')
      }
      reject('unavailable')
    }
  }
  if ('assessmentPins' in row && await usesTodayAdmission(ctx, row)) {
    const admission = await readTodayAdmission(ctx, userId, row)
    if (!admission.entry) reject(admission.reason === 'pins_mismatch' ? 'pins_mismatch' : 'unavailable')
  }
  const authority = await currentScope(ctx, userId, row, teachingGuard)
  await requireDelivery(ctx, userId, row, now, teachingGuard)
  const dependencies = await responseDependencies(ctx, userId, authority, row, teachingGuard)
  const observation = resolveLearnInstrumentation(entry.instrumentation)
  const exposures = 'assessmentPins' in row ? await responseExposureHistory(ctx, userId, { opportunity: row }) : []
  if (exposures.length > 64) reject('unavailable')
  const priorExposures = exposures.filter(value => value._id !== ('deliveryGrantId' in row ? row.deliveryGrantId : undefined)
    && value.serverTime <= now && value.status !== 'requested_denied' && value.purpose !== 'assistance_requested_denied')
  const helpExposures = priorExposures.filter(value => ['granted', 'acknowledged', 'known'].includes(value.status)
    && ['teaching', 'practice', 'feedback'].includes(value.purpose))
  let actualHelp = helpExposures.length > 0
  let unresolvedExposure = priorExposures.some(value => value.status === 'possible' || value.status === 'unknown')
  let exposureHintAt: number | null = null
  let exposureRevealAt: number | null = null
  for (const value of helpExposures) {
    if (value.provenanceVersion.includes('reveal')) {
      exposureRevealAt = exposureRevealAt === null ? value.serverTime : Math.min(exposureRevealAt, value.serverTime)
    }
    else {
      exposureHintAt = exposureHintAt === null ? value.serverTime : Math.min(exposureHintAt, value.serverTime)
    }
  }
  if ('assessmentPins' in row && row.purpose.kind === 'independent_application' && row.contextPins.kind === 'session') {
    const tutorHints = await inspectActiveTutorHintsForOpportunity(
      ctx,
      userId,
      row.contextPins.studySessionId,
      row.openAt,
      now,
    )
    if (tutorHints.overflow) {
      unresolvedExposure = true
    }
    if (tutorHints.earliestHintAt !== null) {
      actualHelp = true
      exposureHintAt = exposureHintAt === null ? tutorHints.earliestHintAt : Math.min(exposureHintAt, tutorHints.earliestHintAt)
    }
    if (tutorHints.earliestRevealAt !== null) {
      actualHelp = true
      exposureRevealAt = exposureRevealAt === null ? tutorHints.earliestRevealAt : Math.min(exposureRevealAt, tutorHints.earliestRevealAt)
    }
  }
  const session = authority.session
  const catalog = 'assessmentPins' in row ? await ctx.db.query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId)).unique() : null
  const historyKnown = catalog?.historyCompleteness === 'prospective_complete' && !!catalog.historyCoverageWatermark
  // Planned measurement and calibration have no session revision. Catalogue
  // coverage supplies history, but never resolves a pending exposure.
  const practiceAssistance = 'stage' in row && row.stage === 'practice' ? row.practiceAssistance : undefined
  const practiceHistory = 'stage' in row ? await practiceHelpTimestamps(ctx, userId, row, now) : null
  const assistanceHistoryKnown = practiceAssistance !== undefined || (session ? session.assistanceRevision !== undefined : historyKnown)
  const minTimestamp = (a: number | null, b: number | null) =>
    a === null ? b : b === null ? a : Math.min(a, b)
  const hint = practiceHistory ? practiceHistory.hint : minTimestamp(session?.substantiveHintUsedAt ?? null, exposureHintAt)
  const reveal = practiceHistory ? practiceHistory.reveal : minTimestamp(session?.answerRevealedAt ?? null, exposureRevealAt)
  const assistance = parseLearnContract(learnAssistanceSnapshotSchema, {
    policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION, state: practiceAssistance !== undefined || actualHelp || hint !== null || reveal !== null ? 'assisted'
      : unresolvedExposure || !assistanceHistoryKnown ? 'unknown' : 'unassisted',
    assistanceRevision: practiceAssistance?.revision ?? session?.assistanceRevision ?? 0, substantiveHintUsedAt: hint, answerRevealedAt: reveal,
    priorExposure: 'unknown', outsideHelp: 'unknown', pasteObserved: observation.pasteObserved, focusLossObserved: observation.focusLossObserved,
    instrumentationVersion: observation.version, instrumentationProvenance: entry.instrumentation ? 'client_observation.v1' : 'missing_instrumentation.v1',
  })
  const assignment = 'assessmentPins' in row ? await matchingAssignment(ctx, userId, row) : null
  if ('assessmentPins' in row && (assignment?.checkSurface || row.contextPins.kind !== 'calibration' && row.contextPins.checkSurface)
    && !learnAssessmentBoundSurface(assignment?.status === 'admitted' ? assignment : null, row.contextPins)) reject('pins_mismatch')
  const context = 'assessmentPins' in row ? deriveLearnAssessmentResponseContext({ contextPins: row.contextPins,
    assignment: assignment?.status === 'admitted' ? { status: 'admitted', assignmentId: assignment._id, epoch: assignment.epoch,
      flow: assignment.flow, ...(assignment.checkSurface ? { checkSurface: assignment.checkSurface } : {}) }
      : assignment ? { status: assignment.status } : null }) : null
  const assessment = 'assessmentPins' in row ? await assessmentValidity(ctx, userId, row, authority, assistance, now, assignment, historyKnown, teachingGuard) : null
  const validity = assessment?.validity ?? parseLearnContract(learnValiditySnapshotSchema, { policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
        status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['formative'] })
  if (entry.payload.kind !== 'text' && 'stage' in row) reject('invalid_payload')
  if ('assessmentPins' in row && (LEARN_MEASUREMENT_CAPABILITIES.responses || row.assessmentPins.kind === 'measurement')) {
    try {
      await readLearnAssessmentScoringInput(ctx, userId, row, 'acceptance', measurementLearnerResponse(entry.payload), teachingGuard)
    } catch (error) {
      if (error instanceof LearnScoringInputError) reject('evidence_unavailable')
      if (!(error instanceof MeasurementItemBoundsError)) throw error
      reject(error.code === 'response_payload_limit' ? 'payload_too_large' : error.code)
    }
  }
  if ('assessmentPins' in row && row.assessmentPins.kind === 'measurement') {
    const item = (await ctx.db.get(row.assessmentPins.itemPins.itemId))!
    const spec = item.responseSpec
    const payload = entry.payload
    if (spec.kind === 'bounded_rubric' ? payload.kind !== 'text'
      : spec.kind === 'numeric' ? payload.kind !== 'numeric' || payload.unit !== spec.unit
        : spec.kind === 'keyed' ? payload.kind !== 'keyed' || payload.keys.length > spec.maxSelections
          : payload.kind !== 'ordered' || payload.entries.length > spec.maxEntries) reject('invalid_payload')
    if (spec.kind === 'keyed' && payload.kind === 'keyed' && item.deliveredOptions !== undefined) {
      const allowedOptionIds = new Set(item.deliveredOptions.map(option => option.optionId))
      if (payload.keys.some(key => !allowedOptionIds.has(key))) reject('invalid_payload')
    }
  } else if ('assessmentPins' in row && !['text', 'source_comparison'].includes(entry.payload.kind)) reject('invalid_payload')
  if (entry.payload.kind === 'source_comparison') {
    if (row.scopeKind !== 'v2' || row.contextPins.kind !== 'session' || !row.contextPins.canvas) reject('invalid_payload')
    const activity = await ctx.db.get(row.contextPins.canvas.activityId)
    const sourceRef = entry.payload.sourceRef
    if (!activity || !activity.evidenceReferences.some(value => String(value.sourceSnapshotId) === sourceRef)) reject('invalid_payload')
  }
  return { entry, row, pins: authority.pins, dependencies, assistance, validity, assignment, context, stateAtAcceptance: assessment?.stateAtAcceptance ?? 'unknown' as const,
    payloadDigest: await digest(entry.payload), payloadBytes: learnSerializedBytes(entry.payload, LEARN_V2_RESPONSE_LIMITS.maxResponseBytes) }
}

async function findLiveCommandReceipt(
  ctx: MutationCtx,
  userId: string,
  key: string,
  scope?: {
    teachingGuard?: AnyTeachingTxGuard
    teachingRef?: StoredLearnTeachingExecutionRef
    surface?: 'canvas' | 'other'
  },
) {
  const idempotencyKeyHash = await digest(key)
  const receipt = await ctx.db.query('learnResponseCommandReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', idempotencyKeyHash)).unique()
  if (receipt) {
    if (!scope?.teachingGuard) {
      if (!isLegacyTeachingAllowed([receipt.teachingExecutionRef])) {
        return { idempotencyKeyHash, receipt: null, foreignCohort: true as const }
      }
    } else {
      requireTreatmentTeachingRef(scope.teachingGuard, {
        rawRefs: [scope.teachingRef, receipt.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(receipt),
        surface: scope.surface,
      })
    }
    if (isExpiredLearnRejectionReceipt(receipt, Date.now())) {
      await ctx.db.delete(receipt._id)
      return { idempotencyKeyHash, receipt: null, foreignCohort: false as const }
    }
  }
  return { idempotencyKeyHash, receipt, foreignCohort: false as const }
}

async function saveRejection(
  ctx: MutationCtx,
  userId: string,
  row: Target,
  key: string,
  requestDigest: string,
  expectedRevision: number,
  reason: Rejection,
  teachingRef?: StoredLearnTeachingExecutionRef,
  teachingGuard?: AnyTeachingTxGuard,
  surface?: 'canvas' | 'other',
) {
  if (!teachingGuard && 'assessmentPins' in row) await recordTodayResponseRefusal(ctx, userId, row, expectedRevision, reason)
  const { idempotencyKeyHash, receipt, foreignCohort } = await findLiveCommandReceipt(ctx, userId, key, { teachingGuard, teachingRef, surface })
  if (foreignCohort) return rejected('unavailable')
  if (!receipt) {
    const learningVoidId = row.scopeKind === 'v2' ? row.learningVoidId : undefined
    const pilotScoped = learningVoidId && hasStoredPilotScope(await ctx.db.get(learningVoidId)) ? true : undefined
    const now = Date.now()
    const recent = await ctx.db.query('learnResponseCommandReceipts')
      .withIndex('by_userId_and_pilotScoped', q => q.eq('userId', userId).eq('pilotScoped', pilotScoped).gte('_creationTime', now - 60_000)).take(8)
    if (recent.length < 8) {
      if (learningVoidId && pilotScoped) ctx = await withPilotMembership(ctx, userId, learningVoidId)
      await ctx.db.insert('learnResponseCommandReceipts', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
        ...anchors(row), idempotencyKeyHash, requestDigest, commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION, target: targetReference(row),
        result: { kind: 'rejected', reasonCode: reason }, expiresAt: now + REJECTION_RETENTION_MS,
        ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) })
    }
  }
  return rejected(reason)
}

export async function acceptLearnResponseForOwner(
  ctx: MutationCtx,
  userId: string,
  input: LearnV2AcceptResponseCommand,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnResponseReceipt> {
  ctx = measurementReadContext(ctx, userId)
  const request = parsePublicLearnRequest(acceptResponseCommandSchema, input)
  const entries = 'response' in request ? [request.response] : [request.teachBack, request.application]
  const rows: Target[] = []
  for (const entry of entries) {
    let row: Target
    let storedAdmission: Doc<'learnAssessmentOpportunities'> | undefined
    let storedPilot: Doc<'learnAssessmentOpportunities'> | undefined
    try {
      row = await requireOwnedResponseTarget(ctx, userId, entry.target, teachingGuard ? undefined : target => {
        if ('todayAdmission' in target && target.todayAdmission === 'open') storedAdmission = target
        if ('assessmentPins' in target && hasStoredPilotScope(target)) storedPilot = target
      }, teachingGuard)
    } catch (error) {
      if (error instanceof LearnTeachingUnavailableError) throw error
      if (!teachingGuard && error instanceof LearnAccessError && 'response' in request && storedPilot
        && await recordPilotDeliveryInterruption(ctx, storedPilot)) return rejected('unavailable')
      if (teachingGuard || !(error instanceof LearnAccessError) || !('response' in request) || !storedAdmission
        || !await recordTodayResponseRefusal(ctx, userId, storedAdmission, entry.expectedRevision, 'unavailable')) throw error
      return rejected('unavailable')
    }
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !await liveResponseAggregate(ctx, userId, row)) {
      if (!teachingGuard && 'assessmentPins' in row) await recordTodayResponseRefusal(ctx, userId, row, entry.expectedRevision, 'unavailable')
      return rejected('unavailable')
    }
    if ('stage' in row && row.stage === 'diagnostic') {
      try { learnSerializedBytes(entry.payload, LEARN_V2_RESPONSE_LIMITS.maxDiagnosticBytes) }
      catch (error) {
        if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnInputValidationError)) throw error
        const diagnosticSurface = row.scopeKind === 'standalone' || (row.contextPins.kind === 'session' && row.contextPins.canvas) ? 'canvas' as const : 'other' as const
        const diagnosticRef = teachingGuard
          ? requireTreatmentTeachingRef(teachingGuard, {
              rawRefs: [row.teachingExecutionRef],
              pilotAllows: !hasStoredPilotScope(row),
              surface: diagnosticSurface,
            })
          : undefined
        if (LEARN_MEASUREMENT_CAPABILITIES.responses) return await saveRejection(ctx, userId, row, request.idempotencyKey, await digest(request), entry.expectedRevision, 'payload_too_large', diagnosticRef, teachingGuard, diagnosticSurface)
        throw new Error('Invalid Learn request', { cause: error })
      }
    }
    rows.push(row)
  }
  const main = rows[rows.length - 1]!
  const targetSurface: 'canvas' | 'other' = rows.some(row => row.scopeKind === 'standalone' || (row.contextPins.kind === 'session' && row.contextPins.canvas))
    ? 'canvas' : 'other'
  const teachingRef: StoredLearnTeachingExecutionRef | undefined = teachingGuard
    ? requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: rows.map(row => row.teachingExecutionRef),
        pilotAllows: rows.every(row => !hasStoredPilotScope(row)),
        surface: targetSurface,
      })
    : undefined
  const expectedRevision = entries[entries.length - 1]!.expectedRevision
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !main.submissionId) {
    if (!teachingGuard && 'response' in request && 'assessmentPins' in main) {
      await recordTodayResponseRefusal(ctx, userId, main, expectedRevision, 'disabled')
      await recordPilotDeliveryInterruption(ctx, main)
    }
    return disabledResponseReceipt()
  }
  const requestDigest = await digest(request)
  const { receipt, idempotencyKeyHash, foreignCohort } = await findLiveCommandReceipt(ctx, userId, request.idempotencyKey, {
    teachingGuard,
    teachingRef,
    surface: targetSurface,
  })
  if (foreignCohort) return rejected('unavailable')
  if (receipt) {
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([receipt.teachingExecutionRef])) return rejected('unavailable')
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, main.teachingExecutionRef, receipt.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(main) && !hasStoredPilotScope(receipt),
        surface: targetSurface,
      })
    }
    if (receipt.commandVersion !== LEARN_V2_RESPONSE_CONTRACT_VERSION || receipt.requestDigest !== requestDigest) return rejected('idempotency_conflict')
    if (receipt.result.kind === 'rejected') return learnResponseReceiptSchema.parse({ kind: 'rejected', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: receipt.result.reasonCode })
    if (receipt.result.kind !== 'accepted' || canonical(receipt.target) !== canonical(targetReference(main))) return rejected('idempotency_conflict')
    if (!main.submissionId || main.submissionId !== receipt.result.submissionId) return rejected('idempotency_conflict')
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!
      const entry = entries[index]!
      if (!row.submissionId) return rejected('idempotency_conflict')
      const submission = await ctx.db.get(row.submissionId)
      if (!submission || submission.userId !== userId || submission.receiptId !== receipt._id) return rejected('idempotency_conflict')
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([submission.teachingExecutionRef])) return rejected('unavailable')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, row.teachingExecutionRef, submission.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(submission),
          surface: targetSurface,
        })
      }
      const targetBound = 'stage' in row
        ? ('responseSlotId' in submission && submission.responseSlotId === row._id)
        : ('assessmentOpportunityId' in submission && submission.assessmentOpportunityId === row._id)
      const scopeBound = row.scopeKind === 'v2'
        ? (submission.scopeKind === 'v2'
          && submission.learningVoidId === row.learningVoidId
          && submission.blueprintRevisionId === row.blueprintRevisionId
          && submission.objectiveId === row.objectiveId)
        : (submission.scopeKind === 'standalone'
          && submission.threadId === row.threadId
          && submission.activityId === row.activityId)
      if (!targetBound || !scopeBound || submission.acceptedAt !== receipt.result.acceptedAt
        || submission.payloadDigest !== await digest(entry.payload)) return rejected('idempotency_conflict')
      const body = await ctx.db.query('learnResponseBodies')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submission._id)).unique()
      if (body && (body.payloadDigest !== submission.payloadDigest || await digest(body.payload) !== submission.payloadDigest)) {
        return rejected('idempotency_conflict')
      }
    }
    return learnResponseReceiptSchema.parse({ kind: 'accepted', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, target: targetReference(main),
      submissionId: receipt.result.submissionId, acceptedAt: receipt.result.acceptedAt,
      revision: entries[entries.length - 1]!.expectedRevision + 1, phase: 'stage' in main ? 'accepted' : 'submitted_sealed', bodyAvailability: 'available' })
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return disabledResponseReceipt()
  const now = Date.now()
  let prepared: Awaited<ReturnType<typeof prepareResponse>>[]
  try {
    if ('response' in request && 'stage' in main) validateLearnAcceptResponseRequest(request, { confidenceRequested: main.confidenceRequested, diagnostic: main.stage === 'diagnostic' })
    else {
      const application = 'deliveryPins' in main ? { deliveryPins: main.deliveryPins } : {}
      const teachBack = 'stage' in rows[0]! ? { confidenceRequested: rows[0].confidenceRequested } : {}
      const pins = { teachBack, application }
      if ('teachBack' in request) {
        if (!('stage' in rows[0]!) || rows[0].stage !== 'teach_back' || main.scopeKind !== 'v2' || rows[0].scopeKind !== 'v2'
          || main.contextPins.kind !== 'session' || rows[0].contextPins.kind !== 'session'
          || main.contextPins.studySessionId !== rows[0].contextPins.studySessionId || main.objectiveId !== rows[0].objectiveId) reject('pins_mismatch')
        validateLearnFinalResponseBundle(request, pins)
      } else validateLearnAcceptResponseRequest(request, { ...application, diagnostic: false })
      validateLearnMasterySubmission({ submission: request }, pins)
    }
    prepared = []
    for (let index = 0; index < entries.length; index++) prepared.push(await prepareResponse(ctx, userId, entries[index]!, rows[index]!, now, teachingGuard))
  } catch (error) {
    if (error instanceof LearnTeachingUnavailableError) throw error
    const payloadError = error instanceof LearnInputValidationError
    if (error instanceof ResponseRejection && error.code === SEPARATION_VERIFICATION_INCOMPLETE) return rejected(error.code)
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof ResponseRejection) && !(error instanceof z.ZodError) && !payloadError) throw error
    return await saveRejection(ctx, userId, main, request.idempotencyKey, requestDigest, expectedRevision, error instanceof ResponseRejection ? error.code : 'invalid_payload', teachingRef, teachingGuard, targetSurface)
  }
  ctx = await withStoredPilotMembership(ctx, main)
  const teachingPatch = teachingRef ? { teachingExecutionRef: teachingRef } : {}
  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now, ...anchors(main), idempotencyKeyHash, requestDigest, commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    target: targetReference(main), result: { kind: 'rejected', reasonCode: 'unavailable' }, expiresAt: now + REJECTION_RETENTION_MS, ...teachingPatch })
  let submissionId: Id<'learnResponses'> | null = null
  for (const value of prepared) {
    const base = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now, evidenceStatus: 'available' as const,
      acceptedAt: now, payloadDigest: value.payloadDigest, ...(value.entry.confidence === undefined ? {} : { confidence: value.entry.confidence }),
      assistanceSnapshot: value.assistance, validitySnapshot: value.validity, bodyAvailability: 'available' as const,
      currentEligibility: value.validity.status === 'valid' ? 'eligible' as const : value.validity.status === 'excluded' ? 'excluded' as const : 'unknown' as const,
      responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION, disclosurePolicyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, receiptId, ...teachingPatch }
    if ('stage' in value.row) submissionId = await ctx.db.insert('learnResponses', { ...base, ...value.pins, responseSlotId: value.row._id })
    else {
      if (value.pins.scopeKind !== 'v2' || !value.context) throw new Error('Learn assessment scope unavailable')
      const fields = { ...base, ...value.pins, assessmentOpportunityId: value.row._id, assessmentPins: value.row.assessmentPins,
        scoringBinding: value.row.scoringBinding, deliveryGrantId: value.row.deliveryGrantId!, ...value.context }
      if (value.pins.contextPins.kind === 'planned_measurement') {
        if (value.context.measurementContext.status !== 'admitted') throw new Error('Learn measurement context unavailable')
        submissionId = await ctx.db.insert('learnResponses', { ...fields, contextPins: value.pins.contextPins, measurementContext: value.context.measurementContext })
      } else {
        const contextPins = value.pins.contextPins.kind === 'calibration' ? { ...value.pins.contextPins, origin: value.context.flow } : value.pins.contextPins
        submissionId = await ctx.db.insert('learnResponses', { ...fields, contextPins })
      }
      const jobId = await ctx.db.insert('learnJobs', { userId, learningVoidId: value.row.learningVoidId, blueprintRevisionId: value.row.blueprintRevisionId,
        assessmentOpportunityId: value.row._id, assessmentPurpose: value.row.purpose.kind, submissionId,
        scoringBinding: value.row.scoringBinding, type: 'sealed_response_scoring', status: 'queued', revision: 1,
        idempotencyKey: `submission:${submissionId}`, requestFingerprint: value.payloadDigest, providerEnabled: false, attempts: 0,
        ...(HAS_PHASE_G_CAPABILITIES ? { publicSourceAuditStatus: 'not_web' as const } : {}),
        createdAt: now, updatedAt: now, ...teachingPatch })
      await ctx.db.patch(value.row._id, { phase: 'submitted_sealed', submissionId, scoringJobId: jobId, revision: value.row.revision + 1 })
      if (value.row.purpose.kind === 'measurement_delayed' || value.row.purpose.kind === 'measurement_cold')
        await finalizeLearnDelayedCheckSession(ctx, userId, (await ctx.db.get(value.row._id))!)
      if (value.row.todayAdmission === undefined) await wakeTodayAdmission(ctx, userId, false)
    }
    await ctx.db.insert('learnResponseBodies', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
      ...aggregate(value.row), submissionId, payload: value.entry.payload, payloadBytes: value.payloadBytes, payloadDigest: value.payloadDigest })
    for (const dependency of value.dependencies) await ctx.db.insert('learnResponseEvidenceLinks', {
      userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now, evidenceStatus: 'available', submissionId,
      aggregate: aggregate(value.row), ...aggregate(value.row), dependency,
    })
    if ('stage' in value.row) await ctx.db.patch(value.row._id, { status: 'accepted', submissionId, revision: value.row.revision + 1 })
    const firstCheck = 'assessmentPins' in value.row ? await readLearnFirstCheckFact(ctx, userId, value.row) : null
    if (value.assignment && firstCheck && value.assignment.epoch !== firstCheck.epoch) throw new Error('Learn first-check epoch mismatch')
    if (value.assignment) await writeLearnMeasurementEnrollmentFact(ctx, userId, value.assignment)
    const epoch = firstCheck?.epoch ?? value.assignment?.epoch
    if (epoch) await writeLearnResponseAcceptanceFact(ctx, userId, (await ctx.db.get(submissionId))!, epoch, value.stateAtAcceptance)
    if (HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
      if ('stage' in value.row && value.pins.scopeKind === 'v2') {
        await dispatchPhaseEPracticeActivityPostCommit(ctx, {
          userId,
          learningVoidId: value.pins.learningVoidId,
          blueprintRevisionId: value.pins.blueprintRevisionId,
          objectiveId: value.pins.objectiveId,
          submissionId,
          acceptedAtUtcMs: now,
        })
      }
      else if ('assessmentPins' in value.row) {
        await dispatchPhaseEAssessmentAcceptancePostCommit(ctx, {
          userId,
          learningVoidId: value.row.learningVoidId,
          blueprintRevisionId: value.row.blueprintRevisionId,
          objectiveId: value.row.objectiveId,
          submissionId,
          assessmentOpportunityId: value.row._id,
          acceptedAtUtcMs: now,
        })
      }
    }
  }
  if (!submissionId) throw new Error('Learn submission unavailable')
  await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId, acceptedAt: now }, expiresAt: undefined })
  return learnResponseReceiptSchema.parse({ kind: 'accepted', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, target: targetReference(main),
    submissionId, acceptedAt: now, revision: main.revision + 1, phase: 'stage' in main ? 'accepted' : 'submitted_sealed', bodyAvailability: 'available' })
}

async function expectedResponseSnapshotBinding(
  ctx: ReadCtx,
  userId: string,
  response: Doc<'learnResponses'>,
): Promise<
  | { kind: 'none' }
  | { kind: 'unavailable' }
  | { kind: 'bound', expectedManifestDigest: string, expectedSourceIds: Set<Id<'learnSourceSnapshots'>> | null }
> {
  if (response.scopeKind !== 'v2') return { kind: 'none' }
  const expectedSourceIds = new Set<Id<'learnSourceSnapshots'>>()
  if ('assessmentPins' in response) {
    const expectedManifestDigest = response.assessmentPins.kind === 'measurement'
      ? response.assessmentPins.itemPins.supportManifestDigest
      : response.assessmentPins.supportManifestDigest
    if (!/^(?:sha256:)?[a-f0-9]{64}$/u.test(expectedManifestDigest)) return { kind: 'unavailable' }
    if (response.assessmentPins.kind === 'measurement') {
      const itemPins = response.assessmentPins.itemPins
      const claims = await ctx.db.query('learnMeasurementClaims')
        .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', itemPins.itemId))
        .take(LEARN_MEASUREMENT_STORAGE_LIMITS.maxClaims + 1)
      if (!claims.length || claims.length > LEARN_MEASUREMENT_STORAGE_LIMITS.maxClaims) return { kind: 'unavailable' }
      for (const claim of claims) {
        if (claim.evidenceStatus !== 'available' || claim.invalidatedAt !== undefined || claim.scoringSpecId !== itemPins.scoringSpecId) {
          return { kind: 'unavailable' }
        }
        const supports = await ctx.db.query('learnMeasurementSupports')
          .withIndex('by_userId_and_claimId', q => q.eq('userId', userId).eq('claimId', claim._id))
          .take(LEARN_MEASUREMENT_STORAGE_LIMITS.maxSupportsPerClaim + 1)
        if (!supports.length || supports.length > LEARN_MEASUREMENT_STORAGE_LIMITS.maxSupportsPerClaim) return { kind: 'unavailable' }
        for (const support of supports) {
          if (support.evidenceStatus !== 'available' || support.invalidatedAt !== undefined
            || support.itemId !== itemPins.itemId || support.scoringSpecId !== itemPins.scoringSpecId
            || support.entailment !== 'entailed') return { kind: 'unavailable' }
          expectedSourceIds.add(support.sourceSnapshotId)
          if (expectedSourceIds.size > 64) return { kind: 'unavailable' }
        }
      }
    } else if (response.assessmentPins.kind === 'session_application') {
      if (response.contextPins.kind !== 'session') return { kind: 'unavailable' }
      const { sessionContentId } = response.contextPins
      const claims = await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', sessionContentId))
        .take(33)
      if (!claims.length || claims.length > 32) return { kind: 'unavailable' }
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
          .take(9)
        if (!supports.length || supports.length > 8) return { kind: 'unavailable' }
        for (const support of supports) {
          const excerpt = await ctx.db.get(support.sourceExcerptId)
          const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
          if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined || !sourceId || excerpt.sourceSnapshotId !== sourceId
            || support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available'
            || !support.verifierVersion || (support.confidence ?? 0) < 0.8) return { kind: 'unavailable' }
          expectedSourceIds.add(sourceId)
          if (expectedSourceIds.size > 64) return { kind: 'unavailable' }
        }
      }
    } else {
      const objLinks = await ctx.db.query('learnObjectiveSources')
        .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', response.objectiveId))
        .take(65)
      if (objLinks.length > 64) return { kind: 'unavailable' }
      for (const objLink of objLinks) {
        if (objLink.coverage !== 'gap') expectedSourceIds.add(objLink.sourceSnapshotId)
      }
    }
    if (!expectedSourceIds.size || expectedSourceIds.size > 64) return { kind: 'unavailable' }
    return { kind: 'bound', expectedManifestDigest, expectedSourceIds }
  }
  const slot = await ctx.db.get(response.responseSlotId)
  if (!slot || slot.userId !== userId) return { kind: 'unavailable' }
  if (slot.stage === 'practice' && slot.slotKey.startsWith('post-seal:')) {
    const bindings = await ctx.db.query('learnPostSealPracticeBindings')
      .withIndex('by_userId_and_responseSlotId', q => q.eq('userId', userId).eq('responseSlotId', slot._id))
      .take(2)
    if (bindings.length !== 1 || bindings[0]!.content.status !== 'available'
      || !bindings[0]!.content.publication.sourceManifestDigest.trim()) return { kind: 'unavailable' }
    return { kind: 'bound', expectedManifestDigest: bindings[0]!.content.publication.sourceManifestDigest, expectedSourceIds: null }
  }
  const supportPins: unknown[] = []
  if (response.contextPins.kind === 'session') {
    const { sessionContentId } = response.contextPins
    const claims = await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', sessionContentId))
      .take(33)
    if (!claims.length || claims.length > 32) return { kind: 'unavailable' }
    for (const claim of claims) {
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
        .take(9)
      if (!supports.length || supports.length > 8) return { kind: 'unavailable' }
      for (const support of supports) {
        const excerpt = await ctx.db.get(support.sourceExcerptId)
        const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
        if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined || !sourceId || excerpt.sourceSnapshotId !== sourceId
          || support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available'
          || !support.verifierVersion || (support.confidence ?? 0) < 0.8) return { kind: 'unavailable' }
        expectedSourceIds.add(sourceId)
        supportPins.push([support._id, sourceId, support.verifierVersion])
        if (expectedSourceIds.size > 64) return { kind: 'unavailable' }
      }
    }
  } else {
    const objLinks = await ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', response.objectiveId))
      .take(65)
    if (objLinks.length > 64) return { kind: 'unavailable' }
    for (const objLink of objLinks) {
      if (objLink.coverage !== 'gap') expectedSourceIds.add(objLink.sourceSnapshotId)
    }
  }
  if (!expectedSourceIds.size || expectedSourceIds.size > 64) return { kind: 'unavailable' }
  return { kind: 'bound', expectedManifestDigest: await digest(supportPins), expectedSourceIds }
}

async function retainedBody(ctx: ReadCtx, userId: string, response: Doc<'learnResponses'>) {
  return await privacyRead(ctx, userId, ['response-state-body', response._id], { bodyAvailability: 'unavailable' as const, reasonCode: 'evidence_unavailable' as const }, async ctx => {
    if (response.bodyAvailability === 'purged') return { bodyAvailability: 'purged' as const, reasonCode: 'evidence_unavailable' as const, purgedAt: response.bodyPurgedAt ?? response.invalidatedAt ?? response.acceptedAt }
    const unavailable = { bodyAvailability: 'unavailable' as const, reasonCode: 'evidence_unavailable' as const }
    if (response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined) return unavailable
    if (!await responseActivityWithinBound(ctx, userId, response)) return unavailable
    if (!await liveResponseAggregate(ctx, userId, response)) return unavailable
    if (response.scopeKind === 'v2' && response.contextPins.kind === 'session' && response.contextPins.canvas) {
      const thread = await ctx.db.get(response.contextPins.canvas.threadId)
      if (thread && !await threadSourceAvailable(ctx, userId, thread)) return unavailable
    }
    const expectedBinding = await expectedResponseSnapshotBinding(ctx, userId, response)
    if (expectedBinding.kind === 'unavailable') return unavailable
    const links = await ctx.db.query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id)).take(65)
    if (links.length > 64 || (response.scopeKind === 'v2' && !links.length)) return unavailable
    const seenSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
    for (const link of links) {
      if (link.invalidatedAt !== undefined || link.evidenceStatus !== 'available') return unavailable
      const dependency = link.dependency
      if (dependency.kind === 'snapshot') {
        if (expectedBinding.kind !== 'bound' || seenSnapshotIds.has(dependency.sourceSnapshotId)) return unavailable
        if (expectedBinding.expectedSourceIds !== null && !expectedBinding.expectedSourceIds.has(dependency.sourceSnapshotId)) return unavailable
        try {
          const current = await snapshotDependency(ctx, userId, response.scopeKind === 'v2' ? response.learningVoidId : link.learningVoidId!, dependency.sourceSnapshotId, expectedBinding.expectedManifestDigest)
          if (canonical(current) !== canonical(dependency)) return unavailable
        } catch (error) {
          if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof ResponseRejection)) throw error
          return unavailable
        }
        seenSnapshotIds.add(dependency.sourceSnapshotId)
      } else if (dependency.kind === 'document') {
        const document = await ctx.db.get(dependency.documentId)
        const folder = document && await getLiveFolder(ctx, userId, document.folderId)
        if (!document || document.userId !== userId || document.status !== 'success' || !folder
          || !documentHasCurrentRevision(document, dependency.sourceRevision)) return unavailable
      } else {
        const folder = await getLiveFolder(ctx, userId, dependency.folderId)
        if (!folder) return unavailable
      }
    }
    if (expectedBinding.kind === 'bound') {
      if (expectedBinding.expectedSourceIds !== null) {
        if (seenSnapshotIds.size !== expectedBinding.expectedSourceIds.size) return unavailable
        for (const id of expectedBinding.expectedSourceIds) {
          if (!seenSnapshotIds.has(id)) return unavailable
        }
      } else if (seenSnapshotIds.size === 0) return unavailable
    }
    const body = await ctx.db.query('learnResponseBodies')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id)).unique()
    if (!body || body.payloadDigest !== response.payloadDigest || await digest(body.payload) !== response.payloadDigest
      || learnSerializedBytes(body.payload, LEARN_V2_RESPONSE_LIMITS.maxResponseBytes) !== body.payloadBytes) return unavailable
    return { bodyAvailability: 'available' as const, payload: body.payload }
  })
}

export async function getLearnResponseStateForOwner(
  ctx: ReadCtx,
  userId: string,
  target: LearnResponseTarget,
  storedSubmissionId?: Id<'learnResponses'>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnV2ResponseState> {
  ctx = hasMeasurementReadContext(ctx, userId) ? ctx : createResponsePrivacyReadContext(ctx, userId).ctx
  const row = teachingGuard && !('resolveContinue' in teachingGuard)
    ? await requireResponseTargetForOwner(ctx, userId, target, undefined, teachingGuard)
    : await requireOwnedResponseTarget(ctx, userId, target, undefined, teachingGuard)
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && (!storedSubmissionId || storedSubmissionId !== row.submissionId)) return disabledLearnV2Result()
  let work = null
  if (row.submissionId) {
    const response = await ctx.db.get(row.submissionId)
    if (!response || response.userId !== userId || canonical('assessmentOpportunityId' in response
      ? { assessmentOpportunityId: response.assessmentOpportunityId } : { responseSlotId: response.responseSlotId }) !== canonical(target)) throw new Error('Learn response unavailable')
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([response.teachingExecutionRef])) throw new LearnAccessError('Learn access denied')
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [row.teachingExecutionRef, response.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(response),
        surface: row.scopeKind === 'standalone' || (row.contextPins.kind === 'session' && row.contextPins.canvas) ? 'canvas' : 'other',
      })
    }
    work = parseLearnContract(learnAttemptHistorySchema, { version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
      submissionId: response._id, acceptedAt: response.acceptedAt, ...(response.confidence === undefined ? {} : { confidence: response.confidence }),
      assistanceSnapshot: response.assistanceSnapshot, validitySnapshot: response.validitySnapshot, currentEligibility: response.currentEligibility,
      body: await retainedBody(ctx, userId, response), result: null })
  }
  return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'available', target, revision: row.revision,
    state: row.submissionId ? 'accepted' : 'stage' in row ? row.status
      : row.pilotLearnerCancelledAt !== undefined || ['invalid', 'cancelled', 'abandoned'].includes(row.phase) ? 'terminal' : 'open', work }
}

export async function terminalizeLearnResponseForOwner(
  ctx: MutationCtx,
  userId: string,
  input: z.infer<typeof terminalizeResponseSchema>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnV2Terminalization> {
  const request = parsePublicLearnRequest(terminalizeResponseSchema, input)
  let storedAdmission: Doc<'learnAssessmentOpportunities'> | undefined
  let storedPilot: Doc<'learnAssessmentOpportunities'> | undefined
  const observe = (error?: unknown) => storedAdmission && queueTodayDeliveryInterruption(ctx, {
    surface: storedAdmission.contextPins.kind === 'session' && storedAdmission.contextPins.canvas ? 'canvas' : 'today',
    opportunityId: storedAdmission._id, opportunityRevision: request.expectedRevision, idempotencyKey: request.idempotencyKey,
  }, error, true)
  let owned: Awaited<ReturnType<typeof requireOwnedResponseTarget>>
  try {
    owned = await requireOwnedResponseTarget(ctx, userId, request.target, teachingGuard ? undefined : target => {
      if ('todayAdmission' in target && target.todayAdmission === 'open') storedAdmission = target
      if ('assessmentPins' in target && hasStoredPilotScope(target)) storedPilot = target
    }, teachingGuard)
  } catch (error) {
    if (error instanceof LearnTeachingUnavailableError) throw error
    if (!teachingGuard && error instanceof LearnAccessError && storedPilot
      && await recordPilotDeliveryInterruption(ctx, storedPilot)) return disabledLearnV2Result()
    if (!teachingGuard && await observe(error)) return disabledLearnV2Result()
    throw error
  }
  if (!teachingGuard && await observe()) return disabledLearnV2Result()
  const row = owned
  const targetSurface: 'canvas' | 'other' = row.scopeKind === 'standalone' || (row.contextPins.kind === 'session' && row.contextPins.canvas) ? 'canvas' : 'other'
  const teachingRef: StoredLearnTeachingExecutionRef | undefined = teachingGuard
    ? requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [row.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row),
        surface: targetSurface,
      })
    : undefined
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    if (!teachingGuard && 'assessmentPins' in row) await recordPilotDeliveryInterruption(ctx, row)
    return disabledLearnV2Result()
  }
  const unavailable = (reason: string): LearnV2Terminalization => ({ version: LEARN_V2_PUBLIC_API_VERSION, status: 'unavailable', reasonCodes: [reason] })
  if (!await liveResponseAggregate(ctx, userId, row)) return unavailable('unavailable')
  if ('assessmentPins' in row && Date.now() < row.closeAt) {
    const separation = await pilotCheckSeparationStatus(ctx, userId, row)
    if (separation === 'incomplete') return unavailable(SEPARATION_VERIFICATION_INCOMPLETE)
    if (separation === 'unavailable') {
      const assignment = await matchingAssignment(ctx, userId, row)
      if (assignment?.status === 'admitted') await closePilotCheckForSeparation(ctx, assignment, row)
      return unavailable('evidence_unavailable')
    }
  }
  const { receipt, idempotencyKeyHash, foreignCohort } = await findLiveCommandReceipt(ctx, userId, request.idempotencyKey, {
    teachingGuard,
    teachingRef,
    surface: targetSurface,
  })
  if (foreignCohort) return unavailable('unavailable')
  if (receipt) {
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([receipt.teachingExecutionRef])) return unavailable('unavailable')
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, row.teachingExecutionRef, receipt.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(receipt),
        surface: targetSurface,
      })
    }
    if (receipt.commandVersion !== LEARN_V2_RESPONSE_TERMINALIZATION_VERSION || receipt.result.kind !== 'terminalized'
      || canonical(receipt.target) !== canonical(request.target) || canonical(receipt.result.target) !== canonical(request.target)) return unavailable('idempotency_conflict')
    const result = parseLearnContract(learnResponseTerminalizedResultSchema, receipt.result)
    return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'terminal', target: result.target, revision: result.revision, reason: result.reasonCode, terminalizedAt: result.terminalizedAt }
  }
  if (row.submissionId) return unavailable('already_accepted')
  const pilot = 'assessmentPins' in row && hasStoredPilotScope(row)
  const afterTodayDeadline = !pilot && !('stage' in row) && row.todayAdmission !== undefined && Date.now() >= row.closeAt
  let result: z.infer<typeof learnResponseTerminalizedResultSchema>
  if (afterTodayDeadline) {
    if (request.expectedRevision !== row.revision
      && !(row.todayWindowOutcome && row.phase === 'abandoned' && request.expectedRevision === row.revision - 1)) return unavailable('stale_revision')
    if (!row.todayWindowOutcome) await finalizeExpiredTodayAdmission(ctx, userId, row)
    const closed = await ctx.db.get(row._id)
    if (!closed?.todayWindowOutcome || closed.phase !== 'abandoned') return unavailable('unavailable')
    result = { kind: 'terminalized', target: request.target, revision: closed.revision, reasonCode: 'abandoned', terminalizedAt: closed.todayWindowOutcome.closedAt }
  } else {
    if (request.expectedRevision !== row.revision) return unavailable('stale_revision')
    if ('stage' in row ? row.status !== 'open' : !['preparing', 'ready', 'test_open'].includes(row.phase)) return unavailable('unavailable')
    let reason = request.reason
    let revision = row.revision + 1
    if (pilot) {
      const assignment = await matchingAssignment(ctx, userId, row)
      if (assignment?.status !== 'admitted') return unavailable('unavailable')
      const now = Date.now()
      if (now < row.closeAt) {
        if (now < row.openAt || row.pilotLearnerCancelledAt !== undefined) return unavailable('unavailable')
        await ctx.db.patch(row._id, { pilotLearnerCancelledAt: now, revision })
        reason = 'cancelled'
      } else {
        const settled = await settlePilotCheck(ctx, assignment, row, { kind: 'terminalization_request' })
        if (settled?.kind === 'retry') return unavailable(settled.reasonCode)
        if (!settled) return unavailable('unavailable')
        reason = settled.phase === 'abandoned' ? 'abandoned' : 'cancelled'
        revision = settled.row.revision
      }
    }
    result = parseLearnContract(learnResponseTerminalizedResultSchema, { kind: 'terminalized', target: request.target,
      revision, reasonCode: reason, terminalizedAt: Date.now() })
    ctx = await withStoredPilotMembership(ctx, row)
  }
  await ctx.db.insert('learnResponseCommandReceipts', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: result.terminalizedAt, ...anchors(row), idempotencyKeyHash, requestDigest: await digest(request),
    commandVersion: LEARN_V2_RESPONSE_TERMINALIZATION_VERSION, target: result.target, result,
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) })
  const terminal = { version: LEARN_V2_PUBLIC_API_VERSION, status: 'terminal' as const, target: result.target,
    revision: result.revision, reason: result.reasonCode, terminalizedAt: result.terminalizedAt }
  if (afterTodayDeadline) return terminal
  if ('stage' in row) await ctx.db.patch(row._id, { status: 'terminal', terminalReason: result.reasonCode, revision: result.revision })
  else if (!pilot) {
    await patchOrdinaryLearnCheckClosure(ctx, row, { phase: result.reasonCode, reasonCode: result.reasonCode, revision: result.revision })
    await finalizeLearnDelayedCheckSession(ctx, userId, { ...row, phase: result.reasonCode, reasonCode: result.reasonCode, revision: result.revision })
    const assignment = await matchingAssignment(ctx, userId, row)
    const firstCheck = await readLearnFirstCheckFact(ctx, userId, row)
    if (assignment && firstCheck && assignment.epoch !== firstCheck.epoch) throw new Error('Learn first-check epoch mismatch')
    const epoch = firstCheck?.epoch ?? assignment?.epoch
    const previous = epoch ? await ctx.db.query('learnMeasurementReportFacts')
      .withIndex('by_userId_and_fact_assessmentOpportunityId', q => q.eq('userId', userId).eq('fact.assessmentOpportunityId', row._id)).order('desc').first() : null
    if (epoch) await appendLearnMeasurementFact(ctx, userId, { epoch, learningVoidId: row.learningVoidId,
      occurredAt: result.terminalizedAt, fact: { kind: 'opportunity', assessmentOpportunityId: row._id, recordRevision: result.revision,
        status: result.reasonCode, dueAt: row.dueAt ?? null, closeAt: row.closeAt, clock: 'clock' in row.purpose ? row.purpose.clock : null, originalSlot: row.originalSlot,
        ...(row.todayAdmission === undefined ? {} : { reasonCode: result.reasonCode }),
        stateAtEligibility: previous?.fact.kind === 'opportunity' ? previous.fact.stateAtEligibility ?? 'unknown' : 'unknown' } })
  }
  return terminal
}

export async function prepareLearnResponseAssistanceForOwner(ctx: MutationCtx, userId: string, input: z.infer<typeof authorizeAssistanceSchema>,
  onOpenAdmission?: () => void, teachingGuard?: AnyTeachingTxGuard) {
  const request = parsePublicLearnRequest(authorizeAssistanceSchema, input)
  const deny = (reasonCode: 'disabled' | 'unavailable' | 'test_open' | 'disclosure_unknown'): LearnV2AssistanceAuthorization => ({ version: LEARN_V2_PUBLIC_API_VERSION, status: 'denied', reasonCode })
  const row = request.assessmentOpportunityId ? await requireOwnedResponseTarget(ctx, userId, { assessmentOpportunityId: request.assessmentOpportunityId }, teachingGuard ? undefined : target => {
    if ('todayAdmission' in target && target.todayAdmission === 'open') onOpenAdmission?.()
  }, teachingGuard) : null
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return deny('disabled')
  if (!row || 'stage' in row) return deny('disclosure_unknown')
  const targetSurface: 'canvas' | 'other' = row.contextPins.kind === 'session' && row.contextPins.canvas ? 'canvas' : 'other'
  const teachingRef: StoredLearnTeachingExecutionRef | undefined = teachingGuard
    ? requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [row.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row),
        surface: targetSurface,
      })
    : undefined
  if (row.pilotLearnerCancelledAt !== undefined) return deny('unavailable')
  try {
    requireAvailable(row)
    if (!row.submissionId) {
      const authority = await currentScope(ctx, userId, row, teachingGuard)
      await responseDependencies(ctx, userId, authority, row, teachingGuard)
    } else {
      const response = await ctx.db.get(row.submissionId)
      if (!response) return deny('unavailable')
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([response.teachingExecutionRef])) return deny('unavailable')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, response.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(response),
          surface: targetSurface,
        })
      }
      if ((await retainedBody(ctx, userId, response)).bodyAvailability !== 'available') return deny('unavailable')
    }
  } catch (error) {
    if (error instanceof LearnTeachingUnavailableError) throw error
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnInputValidationError || error instanceof LearnAccessError || error instanceof ResponseRejection || error instanceof z.ZodError)) throw error
    return deny('unavailable')
  }
  const denied = !row.submissionId && isLearnAssessmentTestOnly(parseLearnContract(learnAssessmentPurposeSchema, row.purpose))
  if (!row.submissionId && row.phase !== 'test_open') return deny('unavailable')
  const commit = async (): Promise<LearnV2AssistanceAuthorization> => {
    const receiptHash = await digest(['assistance', row._id, request.idempotencyKey, request.kind, row.submissionId ? 'sealed' : 'open'])
    const existing = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', receiptHash)).unique()
    if (existing) {
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([existing.teachingExecutionRef])) return deny('unavailable')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, existing.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(existing),
          surface: targetSurface,
        })
      }
      return denied ? deny('test_open') : { version: LEARN_V2_PUBLIC_API_VERSION, status: 'authorized', authorizationId: existing._id, assessmentOpportunityId: row._id }
    }
    const now = Date.now()
    ctx = await withStoredPilotMembership(ctx, row)
    const id = await ctx.db.insert('learnAssessmentExposures', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
      ...anchors(row), blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, assessmentOpportunityId: row._id,
      ...(row.contextPins.kind === 'session' ? { studySessionId: row.contextPins.studySessionId } : {}),
      purpose: denied ? 'assistance_requested_denied' : 'teaching', status: denied ? 'requested_denied' : 'granted',
      projectionDigest: await digest({ kind: request.kind, opportunity: row._id }), deliveryReceiptHash: receiptHash, serverTime: now,
      policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION, provenanceVersion: 'learn-v2.assistance-authorization.v1',
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) })
    if (!denied && !row.submissionId && row.contextPins.kind === 'session') {
      const session = (await getLearnSession(ctx, row.contextPins.studySessionId))!
      if (teachingGuard) {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, session.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(session),
          surface: targetSurface,
        })
      }
      await patchLearnSession(ctx, session._id, { assistanceRevision: (session.assistanceRevision ?? 0) + 1,
        ...(request.kind === 'reveal' ? { answerRevealedAt: session.answerRevealedAt ?? now } : { substantiveHintUsedAt: session.substantiveHintUsedAt ?? now }) })
    }
    return denied ? deny('test_open') : { version: LEARN_V2_PUBLIC_API_VERSION, status: 'authorized', authorizationId: id, assessmentOpportunityId: row._id }
  }
  return { row, request, denied, commit }
}

export async function authorizeLearnResponseAssistanceForOwner(
  ctx: MutationCtx,
  userId: string,
  input: z.infer<typeof authorizeAssistanceSchema>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnV2AssistanceAuthorization> {
  if (teachingGuard) {
    const prepared = await prepareLearnResponseAssistanceForOwner(ctx, userId, input, undefined, teachingGuard)
    return 'status' in prepared ? prepared : await prepared.commit()
  }
  const interrupt = async (): Promise<LearnV2AssistanceAuthorization | null> => {
    if (!input.assessmentOpportunityId) return null
    const bounded = learnReadContext(ctx)
    try {
      const candidates = await readTodayGateInterruptions(bounded, userId, input.assessmentOpportunityId)
      if (candidates.length) {
        await recordTodayGateInterruptions(bounded, candidates)
        return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'denied', reasonCode: LEARN_MEASUREMENT_CAPABILITIES.responses ? 'unavailable' : 'disabled' }
      }
    } catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'denied', reasonCode: 'disclosure_unknown' }
    }
    return null
  }
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const unavailable = await interrupt()
    if (unavailable) return unavailable
  }
  let observedAdmission = false
  const observe = () => { observedAdmission = true }
  try {
    const prepared = await prepareLearnResponseAssistanceForOwner(ctx, userId, input, observe)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses && observedAdmission) {
      const unavailable = await interrupt()
      if (unavailable) return unavailable
    }
    return 'status' in prepared ? prepared : await prepared.commit()
  } catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses || !observedAdmission || !todayDeliveryAccessDenied(error)) throw error
    const unavailable = await interrupt()
    if (unavailable) return unavailable
    throw error
  }
}

const integrityInputSchema = z.strictObject({ submissionId: learnIdSchema<'learnResponses'>(),
  kind: z.enum(['evidence_unavailable', 'pre_seal_contamination', 'body_purged']),
  reasonCode: learnCodeSchema, effectiveAt: learnTimestampSchema, policyVersion: learnVersionSchema })

export async function recordLearnResponseIntegrityForOwner(ctx: MutationCtx, userId: string, input: z.infer<typeof integrityInputSchema>) {
  const value = parseLearnContract(integrityInputSchema, input)
  const response = await ctx.db.get(value.submissionId)
  if (!response || response.userId !== userId || !isLegacyTeachingAllowed([response.teachingExecutionRef])) throw new Error('Learn access denied')
  await requireOwnedResponseTarget(ctx, userId, 'assessmentOpportunityId' in response
    ? { assessmentOpportunityId: response.assessmentOpportunityId } : { responseSlotId: response.responseSlotId })
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  if (!await liveResponseAggregate(ctx, userId, response)) throw new Error('Learn access denied')
  const previous = await ctx.db.query('learnResponseIntegrityEvents')
    .withIndex('by_userId_and_submissionId_and_sequence', q => q.eq('userId', userId).eq('submissionId', response._id)).order('desc').first()
  if (previous?.kind === value.kind && previous.effectiveAt === value.effectiveAt && previous.reasonCode === value.reasonCode) return previous._id
  const opportunity = 'assessmentOpportunityId' in response ? await ctx.db.get(response.assessmentOpportunityId) : null
  const firstCheck = opportunity ? await readLearnFirstCheckFact(ctx, userId, opportunity) : null
  const measurementEpoch = 'measurementContext' in response && response.measurementContext.status === 'admitted' ? response.measurementContext.baselineEpoch : null
  if (firstCheck && measurementEpoch && firstCheck.epoch !== measurementEpoch) throw new Error('Learn first-check epoch mismatch')
  const epoch = firstCheck?.epoch ?? measurementEpoch
  const sourceSequence = epoch ? await nextLearnMeasurementSourceSequence(ctx, userId) : undefined
  const sourceFactSequence = sourceSequence?.sequence ?? 0
  const sequence = (previous?.sequence ?? 0) + 1
  if (!Number.isSafeInteger(sequence) || value.effectiveAt > Date.now()
    || (value.kind === 'pre_seal_contamination' && value.effectiveAt > response.acceptedAt)) throw new Error('Invalid Learn integrity fact')
  ctx = await withStoredPilotMembership(ctx, response)
  const id = await ctx.db.insert('learnResponseIntegrityEvents', { ...value, userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: Date.now(), ...anchors(response), sequence, sourceFactSequence })
  const patch = { currentEligibility: 'excluded' as const,
    ...(value.kind !== 'pre_seal_contamination' ? { evidenceStatus: 'evidence_unavailable' as const, invalidatedAt: Date.now() } : {}),
    ...(value.kind === 'body_purged' ? { bodyAvailability: 'purged' as const, bodyUnavailableReason: 'evidence_unavailable' as const, bodyPurgedAt: Date.now() } : {}) }
  await ctx.db.patch(response._id, patch)
  if (value.kind === 'body_purged') {
    const bodies = await ctx.db.query('learnResponseBodies').withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id)).take(2)
    for (const body of bodies) await ctx.db.delete(body._id)
  }
  if (epoch) await appendLearnMeasurementFact(ctx, userId, { epoch, learningVoidId: response.scopeKind === 'v2' ? response.learningVoidId : undefined,
    occurredAt: Date.now(), expectedSequence: sourceFactSequence, fact: { kind: 'integrity', submissionId: response._id, integrityEventId: id,
      currentEligibility: 'excluded', evidenceAvailable: value.kind === 'pre_seal_contamination' && response.evidenceStatus === 'available',
      bodyAvailability: value.kind === 'body_purged' ? 'purged' : response.bodyAvailability } }, sourceSequence)
  return id
}
