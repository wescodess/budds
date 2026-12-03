import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { checkpointLearnPlanLineage, isStoredDedicatedLearnCheck, readLearnPlanLineage, readLearnStartedSessionBinding } from './learnV2FixedChecks'
import { acceptedPlanRecordRevision, hasPublishedLearnAssessmentFeedback, isLiveLearnPlanWork, retainLearnAssessmentPlanPin } from './learnV2PlanPins'
import { getLearnSession, legacyLearnSessionReads } from './learnV2SessionStates'
import { isLearnReadIncomplete, learnReadContext, readLearnAuthorityDocument, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { createResponsePrivacyReadContext } from './learnV2PrivacyReadContext'
import { readPreservedReflowSessionIds } from './learnV2SchedulingProjection'

type Plan = Doc<'studyPlanRevisions'>
type Root = Doc<'studyPlans'>
type Assessment = Doc<'learnAssessmentOpportunities'>
type Session = Doc<'studySessions'>
type Lineage = NonNullable<Awaited<ReturnType<typeof readLearnPlanLineage>>>
const CONVERSION_PAGE_SIZE = 4
const CONVERSION_PAGE_BYTES = CONVERSION_PAGE_SIZE * 1024 * 1024

export function shouldConvertLegacyCarries(root: Root, plan: Plan, hasCanvasHistory: boolean) {
  return !root.legacyCarriesConverted && (root.legacyCarryConversion?.headRevisionId === plan._id
    || hasCanvasHistory || root.hasCarriedApplications === true || root.hasCanvasContinuations === true)
}

export function hasLegacyApplicationReferences(plan: Plan, sessions: readonly Session[]) {
  return sessions.some(session => session.assessmentOpportunityId && !session.workPlanPinId && !isStoredDedicatedLearnCheck(session)
    && session.assessmentPurpose !== 'calibration' && ['ready', 'in_progress', 'completed'].includes(session.status))
    || plan.changeReason === 'future_incomplete_reflow' && sessions.some(session => session.status === 'in_progress'
      && session.auditReasonCode === 'preserved_during_reflow' && !session.startedSessionContentId)
      && !!readPreservedReflowSessionIds(plan.resultSnapshot)?.length
}

async function readLegacyApplicationSession(ctx: MutationCtx, root: Root, plan: Plan, row: Assessment, now: number) {
  const pins = row.contextPins
  if (row.userId !== root.userId || row.learningVoidId !== root.learningVoidId || row.workPlanPinId
    || row.assessmentPins.kind !== 'session_application' || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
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
  return session
}

const FIRST_LIVE_PHASE = 'ready'
const LAST_LIVE_PHASE = 'test_open'

async function pinLegacyApplication(ctx: MutationCtx, root: Root, plan: Plan, lineage: Lineage, row: Assessment, session: Doc<'studySessions'>) {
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
  const binding = await readLearnStartedSessionBinding(ctx, root.userId, session, lineage, source, legacy, undefined, row)
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  if (!binding) return false
  await requireLearnAuthorityReadRoom(ctx, 7)
  const id = await retainLearnAssessmentPlanPin(ctx, row, { plan: source, sourceSnapshotIds: binding.sourceSnapshotIds,
    legacyCarry: binding.coldPlan ? { coldPlan: binding.coldPlan } : {} })
  if (!id) throwLearnReadBudgetExceeded()
  return true
}

export async function convertLegacyCarries(ctx: MutationCtx, root: Root, plan: Plan, now: number) {
  const scoped = createResponsePrivacyReadContext(learnReadContext(ctx), root.userId, undefined, { throwOnBudgetExhaustion: true })
  const reads = scoped.ctx
  const saved = root.legacyCarryConversion
  const progress = saved?.headRevisionId === plan._id && saved.applicationIndex === true ? saved : undefined
  let cursor = progress?.cursor ?? null
  let awaitingPage = !progress || progress.awaitingPage === true
  const pending = [...(progress?.pending ?? [])]
  let page: Assessment[] = []
  let lineage: Lineage | null | undefined
  let pinned = false
  try {
    if (!pending.length && (awaitingPage || cursor !== null)) {
      const result = await reads.db.query('learnAssessmentOpportunities').withIndex('userIdLearningVoidIdStudyPlanIdWorkPlanPinIdAssessmentKindPhase', q =>
        q.eq('userId', root.userId).eq('learningVoidId', root.learningVoidId).eq('contextPins.studyPlanId', root._id)
          .eq('workPlanPinId', undefined).eq('assessmentPins.kind', 'session_application').gte('phase', FIRST_LIVE_PHASE).lte('phase', LAST_LIVE_PHASE))
        .paginate({ cursor, numItems: CONVERSION_PAGE_SIZE, maximumRowsRead: CONVERSION_PAGE_SIZE, maximumBytesRead: CONVERSION_PAGE_BYTES })
      page = result.page
      pending.push(...page.map(row => row._id))
      cursor = result.isDone ? null : result.continueCursor
      awaitingPage = false
    }
    while (pending.length) {
      const row = page.find(candidate => candidate._id === pending[0]) ?? await readLearnAuthorityDocument(reads, pending[0]!)
      const session = row && await readLegacyApplicationSession(reads, root, plan, row, now)
      if (row && session) {
        lineage ??= await readLearnPlanLineage(reads, root, plan)
        if (lineage?.legacyParentRevisionId) throwLearnReadBudgetExceeded()
        if (lineage && await pinLegacyApplication(reads, root, plan, lineage, row, session)) {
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
  if (pending.length || cursor !== null || awaitingPage) {
    await ctx.db.patch(root._id, { legacyCarryConversion: { headRevisionId: plan._id, applicationIndex: true, cursor, pending,
      ...(awaitingPage ? { awaitingPage: true } : {}) } })
    return 'incomplete'
  }
  return pinned ? 'pinned' : 'complete'
}
