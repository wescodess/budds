import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { checkpointLearnPlanLineage, readLearnPlanLineage, readLearnStartedSessionBinding } from './learnV2FixedChecks'
import { acceptedPlanRecordRevision, hasPublishedLearnAssessmentFeedback, retainLearnAssessmentPlanPin } from './learnV2PlanPins'
import { getLearnSession, legacyLearnSessionReads } from './learnV2SessionStates'
import { isLearnReadIncomplete, learnReadContext, readLearnAuthorityDocument, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { createResponsePrivacyReadContext } from './learnV2PrivacyReadContext'
import { readPreservedReflowSessionIds } from './learnV2SchedulingProjection'

type Plan = Doc<'studyPlanRevisions'>
type Root = Doc<'studyPlans'>
type Assessment = Doc<'learnAssessmentOpportunities'>
type Lineage = NonNullable<Awaited<ReturnType<typeof readLearnPlanLineage>>>
const CONVERSION_PAGE_SIZE = 4
const CONVERSION_PAGE_BYTES = CONVERSION_PAGE_SIZE * 1024 * 1024

export function shouldConvertLegacyCarries(root: Root, plan: Plan, hasCanvasHistory: boolean) {
  return !root.legacyCarriesConverted && (root.legacyCarryConversion?.headRevisionId === plan._id
    || plan.changeReason === 'future_incomplete_reflow' && plan.parentRevisionId !== undefined
      && (hasCanvasHistory || root.hasCarriedApplications === true || root.hasCanvasContinuations === true))
}

async function readLegacyCarrySession(ctx: MutationCtx, root: Root, plan: Plan, row: Assessment, now: number) {
  const pins = row.contextPins
  if (row.userId !== root.userId || row.learningVoidId !== root.learningVoidId || row.workPlanPinId
    || row.purpose.kind !== 'independent_application' || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
    || pins.kind !== 'session' || pins.studyPlanId !== root._id || pins.planRevision >= plan.revision
    || ['invalid', 'cancelled', 'abandoned', 'preparing'].includes(row.phase) || !row.submissionId && now >= row.closeAt) return null
  if (await hasPublishedLearnAssessmentFeedback(ctx, row)) return null
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  await requireLearnAuthorityReadRoom(ctx)
  const session = await getLearnSession(ctx, pins.studySessionId, legacy)
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  if (session?.userId !== root.userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId || session.assessmentOpportunityId !== row._id
    || !session.carriedPlanRevisionId || session.carriedPlanRevisionId === session.studyPlanRevisionId
    || session.status !== 'in_progress' && !(row.submissionId && session.status === 'completed')) return null
  return session
}

async function pinLegacyCarry(ctx: MutationCtx, root: Root, plan: Plan, lineage: Lineage, row: Assessment, session: Doc<'studySessions'>) {
  const origin = lineage.revisions.get(session.studyPlanRevisionId)
  const destination = lineage.revisions.get(session.carriedPlanRevisionId!)
  if (!origin || !destination || destination.revision <= origin.revision) return false
  const target = destination.id === plan._id ? plan : await readLearnAuthorityDocument(ctx, destination.id)
  if (!target || target.userId !== root.userId || target.learningVoidId !== root.learningVoidId || target.studyPlanId !== root._id
    || target.revision !== destination.revision || acceptedPlanRecordRevision(target) !== destination.acceptedRecordRevision
    || !readPreservedReflowSessionIds(target.resultSnapshot)?.includes(session._id)) return false
  const source = await readLearnAuthorityDocument(ctx, session.studyPlanRevisionId)
  if (!source) return false
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  const binding = await readLearnStartedSessionBinding(ctx, root.userId, session, lineage, source, legacy)
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  if (!binding) return false
  await requireLearnAuthorityReadRoom(ctx, 3)
  const id = await retainLearnAssessmentPlanPin(ctx, row, { plan: source, sourceSnapshotIds: binding.sourceSnapshotIds,
    legacyCarry: binding.coldPlan ? { coldPlan: binding.coldPlan } : {} })
  if (!id) throwLearnReadBudgetExceeded()
  return true
}

export async function convertLegacyCarries(ctx: MutationCtx, root: Root, plan: Plan, now: number) {
  const scoped = createResponsePrivacyReadContext(learnReadContext(ctx), root.userId, undefined, { throwOnBudgetExhaustion: true })
  const reads = scoped.ctx
  const progress = root.legacyCarryConversion?.headRevisionId === plan._id ? root.legacyCarryConversion : undefined
  let cursor = progress?.cursor ?? null
  const pending = [...(progress?.pending ?? [])]
  let page: Assessment[] = []
  let lineage: Lineage | null | undefined
  let pinned = false
  try {
    if (!pending.length && (!progress || cursor !== null)) {
      const result = await reads.db.query('learnAssessmentOpportunities').withIndex('byUserIdLearningVoidIdStudyPlanIdKindWorkPlanPinIdPlanRevision', q =>
        q.eq('userId', root.userId).eq('learningVoidId', root.learningVoidId).eq('contextPins.studyPlanId', root._id)
          .eq('purpose.kind', 'independent_application').eq('workPlanPinId', undefined).lt('contextPins.planRevision', plan.revision))
        .paginate({ cursor, numItems: CONVERSION_PAGE_SIZE, maximumRowsRead: CONVERSION_PAGE_SIZE, maximumBytesRead: CONVERSION_PAGE_BYTES })
      page = result.page
      pending.push(...page.map(row => row._id))
      cursor = result.isDone ? null : result.continueCursor
    }
    while (pending.length) {
      const row = page.find(candidate => candidate._id === pending[0]) ?? await readLearnAuthorityDocument(reads, pending[0]!)
      const session = row && await readLegacyCarrySession(reads, root, plan, row, now)
      if (row && session) {
        lineage ??= await readLearnPlanLineage(reads, root, plan)
        if (lineage?.legacyParentRevisionId) throwLearnReadBudgetExceeded()
        if (lineage && await pinLegacyCarry(reads, root, plan, lineage, row, session)) {
          pinned = true
          scoped.afterWrite()
        }
      }
      pending.shift()
    }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    if (!pending.length && cursor === null) return 'incomplete'
  }
  if (lineage && lineage.revisions.size > (root.reflowAuthority?.ancestors.length ?? 0) + 1)
    await checkpointLearnPlanLineage(ctx, root, lineage)
  if (pending.length || cursor !== null) {
    await ctx.db.patch(root._id, { legacyCarryConversion: { headRevisionId: plan._id, cursor, pending } })
    return 'incomplete'
  }
  return pinned ? 'pinned' : 'complete'
}
