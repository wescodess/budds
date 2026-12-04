import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { resolveStoredMeasurementWork } from './learnV2StoredWork'
import { learnAssessmentBoundSurface, learnMeasurementItemPinsSchema } from '../../shared/learn-v2-measurement'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { readVerifiedCanvasAssessmentReference } from './learnAdaptiveActivityPlan'
import { checkpointLearnPlanLineage, readLearnPlanLineage, readLearnStartedSessionBinding, readLearnStartedSessionScope } from './learnV2FixedChecks'
import { acceptedPlanRecordRevision, hasPublishedLearnAssessmentFeedback, isLiveLearnPlanWork, matchesLearnPlanReference, retainLearnAssessmentPlanPin } from './learnV2PlanPins'
import { measurementAllocationMatches } from './learnV2MeasurementAllocation'
import { measurementItemReason } from './learnV2MeasurementChecks'
import { getLearnSession, legacyLearnSessionReads } from './learnV2SessionStates'
import { isLearnReadIncomplete, learnReadContext, readLearnAuthorityDocument, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { createResponsePrivacyReadContext } from './learnV2PrivacyReadContext'
import { readPreservedReflowSessionIds } from './learnV2SchedulingProjection'
import { isTodayDelayedAssignment } from './learnV2TodayAdmission'
import { retainTodayCloseWork } from './learnV2DueWorkQueue'

type Plan = Doc<'studyPlanRevisions'>
type Root = Doc<'studyPlans'>
type Assessment = Doc<'learnAssessmentOpportunities'>
type Session = Doc<'studySessions'>
type Lineage = NonNullable<Awaited<ReturnType<typeof readLearnPlanLineage>>>
type LegacyWorkBinding = { sourceSnapshotIds: Id<'learnSourceSnapshots'>[], todayAssignmentId?: Id<'learnMeasurementAssignments'>,
  coldPlan?: NonNullable<Doc<'learnPlanWorkPins'>['legacyCarry']>['coldPlan'] }
const CONVERSION_PAGE_SIZE = 4
const CONVERSION_PAGE_BYTES = CONVERSION_PAGE_SIZE * 1024 * 1024

export function shouldConvertLegacyCarries(root: Root, plan: Plan, hasCanvasHistory: boolean) {
  return !root.legacyCarriesConverted && (root.legacyCarryConversion?.headRevisionId === plan._id
    || hasCanvasHistory || root.hasCarriedApplications === true || root.hasCanvasContinuations === true)
}

export function mayHaveLegacyWork(plan: Plan, sessions: readonly Session[]) {
  return sessions.some(session => session.assessmentOpportunityId && !session.workPlanPinId
    && session.assessmentPurpose !== 'calibration' && ['ready', 'in_progress', 'completed'].includes(session.status))
    || plan.changeReason === 'future_incomplete_reflow' && sessions.some(session => session.status === 'in_progress'
      && session.auditReasonCode === 'preserved_during_reflow' && !session.startedSessionContentId)
      && !!readPreservedReflowSessionIds(plan.resultSnapshot)?.length
}

async function readLegacyWorkSession(ctx: MutationCtx, root: Root, plan: Plan, row: Assessment, now: number) {
  const pins = row.contextPins
  if (row.userId !== root.userId || row.learningVoidId !== root.learningVoidId || row.workPlanPinId
    || row.assessmentPins.kind === 'calibration' || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
    || pins.kind !== 'session'
    || pins.studyPlanId !== root._id || pins.planRevision > plan.revision
    || !isLiveLearnPlanWork(row) || !row.submissionId && (now >= row.closeAt || now < row.openAt)) return null
  if (await hasPublishedLearnAssessmentFeedback(ctx, row)) return null
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  await requireLearnAuthorityReadRoom(ctx)
  const session = await getLearnSession(ctx, pins.studySessionId, legacy)
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  if (session?.userId !== root.userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId || session.assessmentOpportunityId !== row._id
    || (row.submissionId ? session.status !== 'in_progress' && session.status !== 'completed' : session.revision !== pins.sessionRevision
      || session.status !== 'in_progress' && session.status !== 'ready')) return null
  return await resolveStoredMeasurementWork(ctx, { userId: root.userId, assessment: row, session }) ? session : null
}

const FIRST_LIVE_PHASE = 'ready'
const LAST_LIVE_PHASE = 'test_open'

async function readLegacyFixedCheckBinding(ctx: MutationCtx, row: Assessment, session: Session, lineage: Lineage, source: Plan) {
  if (row.assessmentPins.kind !== 'measurement' || (row.purpose.kind !== 'measurement_cold' && row.purpose.kind !== 'measurement_delayed')
    || !row.assignmentId || row.purpose.assignmentId !== row.assignmentId || !row.submissionId && row.operationalEligibility !== 'eligible') return null
  const { userId } = row
  if (row.purpose.kind === 'measurement_delayed' && (row.horizonDays !== row.purpose.horizonDays || row.openAt !== row.purpose.clock.openAt
    || row.closeAt !== row.purpose.clock.closeAt || row.dueAt !== row.purpose.clock.dueAt)) return null
  const scope = await readLearnStartedSessionScope(ctx, userId, session, row, lineage, source)
  if (!scope || !matchesLearnPlanReference(source, userId, scope.pins)
    || source.studyPlanId !== lineage.studyPlanId || source.learningVoidId !== lineage.learningVoidId
    || source.blueprintRevisionId !== lineage.blueprintRevisionId || source.blueprintRecordRevision !== lineage.blueprintRecordRevision) return null
  const assignment = await readLearnAuthorityDocument(ctx, row.assignmentId)
  const folder = await readLearnAuthorityDocument(ctx, scope.learningVoid.folderId)
  if (folder?.userId !== userId || assignment?.userId !== userId || assignment.status !== 'admitted'
    || assignment.learningVoidId !== row.learningVoidId || assignment.blueprintRevisionId !== row.blueprintRevisionId
    || assignment.objectiveId !== row.objectiveId || assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined
    || row.purpose.kind === 'measurement_cold' && row.purpose.protocolVersion !== assignment.protocolVersion
    || !await measurementAllocationMatches(ctx, userId, row, assignment, true)) return null
  const flow = learnAssessmentBoundSurface(assignment, row.contextPins)
  const grant = scope.grant
  const item = learnMeasurementItemPinsSchema.safeParse(row.assessmentPins.itemPins)
  if (!flow || !item.success || (flow === 'canvas') !== !!scope.activity) return null
  if (!grant ? !scope.preparedCanvas : grant.assignmentId !== assignment._id
    || grant.policyVersion !== LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION
    || grant.purpose !== (row.purpose.kind === 'measurement_cold' ? 'cold_measurement' : 'delayed_measurement')
    || grant.learningVoidId !== row.learningVoidId || grant.blueprintRevisionId !== row.blueprintRevisionId || grant.objectiveId !== row.objectiveId
    || grant.serverTime < row.openAt || grant.serverTime >= row.closeAt
    || grant.provenanceVersion !== `learn-v2.assessment-delivery.${flow}.v1`
    || grant.itemId !== item.data.itemId || grant.itemRevision !== item.data.itemRevision
    || grant.familyId !== item.data.familyId || grant.formLabel !== item.data.formLabel) return null
  const canvasReference = scope.activity ? await readVerifiedCanvasAssessmentReference(scope.activity, grant?._id ?? null) : undefined
  if (scope.activity && (!canvasReference || canvasReference.assessmentOpportunityId !== row._id
    || canvasReference.item.itemId !== item.data.itemId || canvasReference.item.itemRevision !== item.data.itemRevision
    || canvasReference.item.promptDigest !== item.data.promptDigest)) return null
  const sourceSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
  if (await measurementItemReason(ctx, userId, item.data, row, row.scoringBinding, {
    checkContents: true, checkDeliverySettings: false, canvasReference: canvasReference ?? undefined, sourceSnapshotIds,
  })) return null
  return { coldPlan: undefined, sourceSnapshotIds: [...sourceSnapshotIds], todayAssignmentId: isTodayDelayedAssignment(assignment, row) ? assignment._id : undefined }
}

async function pinLegacyWork(ctx: MutationCtx, root: Root, plan: Plan, lineage: Lineage, row: Assessment, session: Session) {
  const origin = lineage.revisions.get(session.studyPlanRevisionId)
  if (!origin) return false
  if (session.carriedPlanRevisionId) {
    const destination = lineage.revisions.get(session.carriedPlanRevisionId)
    if (!destination || destination.revision <= origin.revision) return false
    const target = destination.id === plan._id ? plan : await readLearnAuthorityDocument(ctx, destination.id)
    if (!target || target.userId !== root.userId || target.learningVoidId !== root.learningVoidId || target.studyPlanId !== root._id
      || target.revision !== destination.revision || acceptedPlanRecordRevision(target) !== destination.acceptedRecordRevision
      || !readPreservedReflowSessionIds(target.resultSnapshot)?.includes(session._id)) return false
  }
  const source = origin.id === plan._id ? plan : await readLearnAuthorityDocument(ctx, origin.id)
  if (!source) return false
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  const binding: LegacyWorkBinding | null = row.assessmentPins.kind === 'measurement'
    ? await readLegacyFixedCheckBinding(ctx, row, session, lineage, source)
    : await readLearnStartedSessionBinding(ctx, root.userId, session, lineage, source, legacy, undefined, row)
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  if (!binding) return false
  const { todayAssignmentId } = binding
  await requireLearnAuthorityReadRoom(ctx, todayAssignmentId ? 8 : 7)
  const id = await retainLearnAssessmentPlanPin(ctx, row, { plan: source, sourceSnapshotIds: binding.sourceSnapshotIds,
    legacyCarry: { coldPlan: binding.coldPlan, ...(todayAssignmentId ? { todayClose: true } : {}) } })
  if (!id) throwLearnReadBudgetExceeded()
  if (todayAssignmentId && !row.submissionId) await retainTodayCloseWork(ctx, row, todayAssignmentId)
  return true
}

export async function convertLegacyCarries(ctx: MutationCtx, root: Root, plan: Plan, now: number) {
  const scoped = createResponsePrivacyReadContext(learnReadContext(ctx), root.userId, undefined, { throwOnBudgetExhaustion: true })
  const reads = scoped.ctx
  const saved = root.legacyCarryConversion
  const progress = saved?.headRevisionId === plan._id && saved.sessionWorkIndex === true ? saved : undefined
  let cursor = progress?.cursor ?? null
  let awaitingPage = !progress || progress.awaitingPage === true
  const pending = [...(progress?.pending ?? [])]
  let page: Assessment[] = []
  let lineage: Lineage | null | undefined
  let pinned = false
  try {
    if (!pending.length && (awaitingPage || cursor !== null)) {
      const result = await reads.db.query('learnAssessmentOpportunities').withIndex('userIdLearningVoidIdStudyPlanIdWorkPlanPinIdContextKindPhase', q =>
        q.eq('userId', root.userId).eq('learningVoidId', root.learningVoidId).eq('contextPins.studyPlanId', root._id)
          .eq('workPlanPinId', undefined).eq('contextPins.kind', 'session').gte('phase', FIRST_LIVE_PHASE).lte('phase', LAST_LIVE_PHASE))
        .paginate({ cursor, numItems: CONVERSION_PAGE_SIZE, maximumRowsRead: CONVERSION_PAGE_SIZE, maximumBytesRead: CONVERSION_PAGE_BYTES })
      page = result.page
      pending.push(...page.map(row => row._id))
      cursor = result.isDone ? null : result.continueCursor
      awaitingPage = false
    }
    while (pending.length) {
      const row = page.find(candidate => candidate._id === pending[0]) ?? await readLearnAuthorityDocument(reads, pending[0]!)
      const session = row && await readLegacyWorkSession(reads, root, plan, row, now)
      if (row && session) {
        lineage ??= await readLearnPlanLineage(reads, root, plan)
        if (lineage?.legacyParentRevisionId) throwLearnReadBudgetExceeded()
        if (lineage && await pinLegacyWork(reads, root, plan, lineage, row, session)) {
          pinned = true
          scoped.afterWrite()
        }
      }
      pending.shift()
    }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
  }
  if (lineage && lineage.revisions.size > (root.reflowAuthority?.ancestors.length ?? 0) + 1)
    await checkpointLearnPlanLineage(ctx, root, lineage)
  const verified = pinned || progress?.verified === true
  if (pending.length || cursor !== null || awaitingPage) {
    await ctx.db.patch(root._id, { legacyCarryConversion: { headRevisionId: plan._id, sessionWorkIndex: true, cursor, pending,
      ...(awaitingPage ? { awaitingPage: true } : {}), ...(verified ? { verified: true } : {}) } })
    return 'incomplete'
  }
  return { pinned, verified }
}
