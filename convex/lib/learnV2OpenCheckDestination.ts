import type { OpenCheckDestination } from '../../shared/learn-open-check-destination'
import { normalizeOpenCheckDestination, sanitizeOpenCheckTopicLabel } from '../../shared/learn-open-check-destination'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'

type ReadCtx = QueryCtx | MutationCtx

function isTestOnlyPurpose(purpose: Doc<'learnAssessmentOpportunities'>['purpose']): boolean {
  return purpose.kind === 'retained_transfer'
    || purpose.kind === 'measurement_cold'
    || purpose.kind === 'measurement_delayed'
}

export function isOpenCheckReadIncomplete(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'LearnAuthorityReadLimit' || error.name === 'PrivacyReadBudgetExceeded') return true
  if ('data' in error && typeof error.data === 'object' && error.data !== null && 'code' in error.data) {
    return error.data.code === 'learn_transaction_read_budget'
  }
  return false
}

function openCheckCanvasHref(threadId: string, delayedCheckId: string): string {
  return `/app/learn/void/${encodeURIComponent(threadId)}?check=${encodeURIComponent(delayedCheckId)}`
}

async function resolveLearnerSafeTopicLabel(
  ctx: ReadCtx,
  userId: string,
  opportunity: Doc<'learnAssessmentOpportunities'>,
): Promise<string | null> {
  try {
    if (opportunity.todayAdmission === 'open') {
      const objective = await ctx.db.get(opportunity.objectiveId)
      const visible = Boolean(
        objective
        && objective.userId === userId
        && objective.blueprintRevisionId === opportunity.blueprintRevisionId
        && objective.title.trim().length > 0,
      )
      return visible ? sanitizeOpenCheckTopicLabel(objective!.title) : null
    }
    const [objective, blueprint, learningVoid] = await Promise.all([
      ctx.db.get(opportunity.objectiveId),
      ctx.db.get(opportunity.blueprintRevisionId),
      ctx.db.get(opportunity.learningVoidId),
    ])
    const folder = learningVoid ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
    const visible = Boolean(
      objective && blueprint && learningVoid && folder
      && [objective, blueprint, learningVoid, folder].every(row => row.userId === userId)
      && objective.blueprintRevisionId === blueprint._id
      && blueprint.learningVoidId === learningVoid._id
      && learningVoid.status !== 'archived'
      && learningVoid.activeBlueprintRevisionId === blueprint._id
      && ['accepted', 'active'].includes(blueprint.status)
      && blueprint.acceptedAt !== undefined
      && blueprint.recordRevision === opportunity.blueprintRecordRevision
      && objective.title.trim().length > 0,
    )
    return visible ? sanitizeOpenCheckTopicLabel(objective!.title) : null
  }
  catch (error) {
    if (isOpenCheckReadIncomplete(error)) return null
    throw error
  }
}

function isOpenCanvasCheckCandidate(userId: string, row: Doc<'learnAssessmentOpportunities'>): row is Doc<'learnAssessmentOpportunities'> & {
  contextPins: Extract<Doc<'learnAssessmentOpportunities'>['contextPins'], { kind: 'session' }> & {
    canvas: NonNullable<Extract<Doc<'learnAssessmentOpportunities'>['contextPins'], { kind: 'session' }>['canvas']>
  }
} {
  return row.userId === userId
    && row.submissionId === undefined
    && row.pilotLearnerCancelledAt === undefined
    && row.phase === 'test_open'
    && isTestOnlyPurpose(row.purpose)
    && typeof row.delayedCheckId === 'string'
    && row.delayedCheckId.trim().length > 0
    && row.contextPins.kind === 'session'
    && row.contextPins.canvas !== undefined
}

export async function resolveOpenCheckDestinationFromRows(
  ctx: ReadCtx,
  userId: string,
  rows: readonly Doc<'learnAssessmentOpportunities'>[],
  limit: number,
): Promise<OpenCheckDestination | null> {
  if (!userId || !rows.length) return null
  const candidates = rows
    .filter(row => isOpenCanvasCheckCandidate(userId, row))
    .sort((left, right) => {
      if (left.closeAt !== right.closeAt) return left.closeAt - right.closeAt
      if (left._creationTime !== right._creationTime) return left._creationTime - right._creationTime
      return left._id < right._id ? -1 : left._id > right._id ? 1 : 0
    })
    .slice(0, limit)

  for (const row of candidates) {
    let thread: Doc<'learningThreads'> | null
    try {
      thread = await ctx.db.get(row.contextPins.canvas.threadId)
    }
    catch (error) {
      if (isOpenCheckReadIncomplete(error)) return null
      throw error
    }
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined) continue
    const href = openCheckCanvasHref(thread._id, row.delayedCheckId)
    const topicLabel = await resolveLearnerSafeTopicLabel(ctx, userId, row)
    const destination = normalizeOpenCheckDestination({ href, topicLabel })
    if (destination) return destination
  }
  return null
}
