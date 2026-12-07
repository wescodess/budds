import { ConvexError } from 'convex/values'
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { LEARN_TEACHING_UNAVAILABLE } from '../../shared/learn-v2-teaching-route-error'
import { LEARN_HELP_LIMITS, type LearnHelpReference } from './learnV2HelpContract'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'

type StampedRouteTargetTable =
  | 'learningVoids'
  | 'learnBlueprintRevisions'
  | 'learnLifecycleReceipts'
  | 'learningThreads'
  | 'learningThreadActivities'
  | 'learnActivityCommandReceipts'
  | 'studyPlans'
  | 'studyPlanRevisions'
  | 'studySessions'
  | 'sessionContent'
  | 'learnPlanCommandReceipts'
  | 'learnJobs'
  | 'learnSessionStates'
  | 'masteryAttempts'
  | 'learnPlanWorkPins'
  | 'learnAssessmentOpportunities'
  | 'learnResponseSlots'
  | 'learnResponses'
  | 'learnResponseCommandReceipts'
  | 'learnAssessmentExposures'
  | 'learnScoringExecutions'
  | 'learnMeasurementDueWork'
  | 'learnPostSealTeachingSources'
  | 'learnPostSealPracticeBindings'
  | 'learnPostSealHelpReceipts'

const STAMPED_ROUTE_TARGET_TABLES = new Set<string>([
  'learningVoids',
  'learnBlueprintRevisions',
  'learnLifecycleReceipts',
  'learningThreads',
  'learningThreadActivities',
  'learnActivityCommandReceipts',
  'studyPlans',
  'studyPlanRevisions',
  'studySessions',
  'sessionContent',
  'learnPlanCommandReceipts',
  'learnJobs',
  'learnSessionStates',
  'masteryAttempts',
  'learnPlanWorkPins',
  'learnAssessmentOpportunities',
  'learnResponseSlots',
  'learnResponses',
  'learnResponseCommandReceipts',
  'learnAssessmentExposures',
  'learnScoringExecutions',
  'learnMeasurementDueWork',
  'learnPostSealTeachingSources',
  'learnPostSealPracticeBindings',
  'learnPostSealHelpReceipts',
])

function isStampedRouteTargetTable(table: string): table is StampedRouteTargetTable {
  return STAMPED_ROUTE_TARGET_TABLES.has(table)
}

async function assertOwnedThreadAllowed(ctx: QueryCtx, userId: string, threadId: Id<'learningThreads'>) {
  const thread = await ctx.db.get(threadId)
  if (!thread || thread.userId !== userId) return
  const parentVoid = (thread.authorityKind === 'v2_mission' || thread.learningVoidId !== undefined) && thread.learningVoidId
    ? await ctx.db.get(thread.learningVoidId)
    : null
  const rawRefs = parentVoid && parentVoid.userId === userId
    ? [thread.teachingExecutionRef, parentVoid.teachingExecutionRef]
    : [thread.teachingExecutionRef]
  if (!isLegacyTeachingAllowed(rawRefs, { surface: 'canvas' })) {
    throw new ConvexError({ code: LEARN_TEACHING_UNAVAILABLE })
  }
}

async function assertOwnedSourceSnapshotAllowed(ctx: QueryCtx, userId: string, snapshotId: Id<'learnSourceSnapshots'>) {
  const snapshot = await ctx.db.get(snapshotId)
  if (!snapshot || snapshot.userId !== userId) return
  const voidRow = await ctx.db.get(snapshot.learningVoidId)
  if (voidRow && voidRow.userId === userId && !isLegacyTeachingAllowed([voidRow.teachingExecutionRef])) {
    throw new ConvexError({ code: LEARN_TEACHING_UNAVAILABLE })
  }
}

export async function assertLegacyRouteTeachingTargetsAllowed(
  ctx: QueryCtx,
  userId: string,
  references: readonly LearnHelpReference[],
  targets: readonly { readonly table: string, readonly id: string }[],
): Promise<void> {
  const seen = new Set<string>()
  const markChecked = (key: string): boolean => {
    if (seen.has(key)) return false
    if (seen.size >= LEARN_HELP_LIMITS.references) {
      throw new ConvexError({ code: LEARN_TEACHING_UNAVAILABLE })
    }
    seen.add(key)
    return true
  }

  for (const reference of references) {
    if (reference.kind === 'learning_void') {
      if (!markChecked(`learningVoids:${reference.id}`)) continue
      const row = await ctx.db.get(reference.id)
      if (row && row.userId === userId && !isLegacyTeachingAllowed([row.teachingExecutionRef])) {
        throw new ConvexError({ code: LEARN_TEACHING_UNAVAILABLE })
      }
    } else if (reference.kind === 'source_snapshot') {
      if (!markChecked(`learnSourceSnapshots:${reference.id}`)) continue
      await assertOwnedSourceSnapshotAllowed(ctx, userId, reference.id)
    } else if (reference.kind === 'thread') {
      if (!markChecked(`learningThreads:${reference.id}`)) continue
      await assertOwnedThreadAllowed(ctx, userId, reference.id)
    }
  }

  for (const target of targets) {
    if (target.table === 'learnSourceSnapshots') {
      const snapshotId = ctx.db.normalizeId('learnSourceSnapshots', target.id)
      if (!snapshotId || !markChecked(`learnSourceSnapshots:${snapshotId}`)) continue
      await assertOwnedSourceSnapshotAllowed(ctx, userId, snapshotId)
    } else if (target.table === 'learningThreads') {
      const threadId = ctx.db.normalizeId('learningThreads', target.id)
      if (!threadId || !markChecked(`learningThreads:${threadId}`)) continue
      await assertOwnedThreadAllowed(ctx, userId, threadId)
    } else if (isStampedRouteTargetTable(target.table)) {
      const id = ctx.db.normalizeId(target.table, target.id)
      if (!id || !markChecked(`${target.table}:${id}`)) continue
      const row = await ctx.db.get(id)
      if (row && 'userId' in row && row.userId === userId && 'teachingExecutionRef' in row
        && !isLegacyTeachingAllowed([row.teachingExecutionRef])) {
        throw new ConvexError({ code: LEARN_TEACHING_UNAVAILABLE })
      }
    }
  }
}
