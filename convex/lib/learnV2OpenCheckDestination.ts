import { isLearnAssessmentTestOnly } from '../../shared/learn-v2-delayed-check'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { learnTodayCheckRoute } from '../../shared/learn-v2-today-check'
import { normalizeOpenCheckDestination, sanitizeOpenCheckTopicLabel, type OpenCheckDestination } from '../../shared/learn-open-check-destination'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { isLearnReadIncomplete } from './learnV2AuthorityReads'
import { readLearnCheckActionability } from './learnV2CheckActionability'
import { uncancelledLearnCheckPhase } from './learnV2HelpAdmission'
import { LEARN_HELP_LIMITS } from './learnV2HelpContract'
import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'

type ReadCtx = QueryCtx | MutationCtx

type CanvasOpenCheckRow = Doc<'learnAssessmentOpportunities'> & {
  contextPins: Extract<Doc<'learnAssessmentOpportunities'>['contextPins'], { kind: 'session' }> & {
    canvas: NonNullable<Extract<Doc<'learnAssessmentOpportunities'>['contextPins'], { kind: 'session' }>['canvas']>
  }
}

function isOpenCanvasCheckCandidate(
  userId: string,
  row: Doc<'learnAssessmentOpportunities'>,
  now: number,
  pilotScoped?: true,
): row is CanvasOpenCheckRow {
  return row.userId === userId
    && row.submissionId === undefined
    && row.pilotLearnerCancelledAt === undefined
    && row.phase === 'test_open'
    && isLearnAssessmentTestOnly(row.purpose)
    && Number.isFinite(row.openAt)
    && Number.isFinite(row.closeAt)
    && now >= row.openAt
    && row.closeAt > now
    && row.invalidatedAt === undefined
    && row.evidenceStatus === 'available'
    && (pilotScoped === true || !hasStoredPilotScope(row))
    && typeof row.delayedCheckId === 'string'
    && row.delayedCheckId.trim().length > 0
    && row.contextPins.kind === 'session'
    && row.contextPins.canvas !== undefined
}

async function resolveLearnerSafeTopicLabel(
  ctx: ReadCtx,
  userId: string,
  opportunity: CanvasOpenCheckRow,
  learningVoid: Doc<'learningVoids'>,
  pilotScoped?: true,
): Promise<string | null> {
  try {
    const [objective, blueprint] = await Promise.all([
      ctx.db.get(opportunity.objectiveId),
      ctx.db.get(opportunity.blueprintRevisionId),
    ])
    const visible = Boolean(
      objective
      && blueprint
      && objective.userId === userId
      && blueprint.userId === userId
      && objective.blueprintRevisionId === blueprint._id
      && blueprint.learningVoidId === learningVoid._id
      && learningVoid.activeBlueprintRevisionId === blueprint._id
      && ['accepted', 'active'].includes(blueprint.status)
      && blueprint.acceptedAt !== undefined
      && blueprint.recordRevision === opportunity.blueprintRecordRevision
      && isLegacyTeachingAllowed([blueprint.teachingExecutionRef], { surface: 'other' })
      && (pilotScoped === true || (!hasStoredPilotScope(blueprint) && !hasStoredPilotScope(objective)))
      && objective.title.trim().length > 0,
    )
    return visible ? sanitizeOpenCheckTopicLabel(objective!.title) : null
  }
  catch (error) {
    if (isLearnReadIncomplete(error)) return null
    throw error
  }
}

export async function resolveOpenCheckDestinationForOwner(
  ctx: ReadCtx,
  userId: string,
  pilotScoped?: true,
): Promise<OpenCheckDestination | null> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !userId) return null
  const now = Date.now()
  try {
    const rows = await uncancelledLearnCheckPhase(ctx, userId, 'test_open', pilotScoped, now)
      .take(LEARN_HELP_LIMITS.openOpportunities)
    const candidates = rows
      .filter(row => isOpenCanvasCheckCandidate(userId, row, now, pilotScoped))
      .sort((left, right) => {
        if (left.closeAt !== right.closeAt) return left.closeAt - right.closeAt
        if (left._creationTime !== right._creationTime) return left._creationTime - right._creationTime
        return left._id < right._id ? -1 : left._id > right._id ? 1 : 0
      })
      .slice(0, LEARN_HELP_LIMITS.openOpportunities)

    for (const row of candidates) {
      if (pilotScoped === true && (await readLearnCheckActionability(ctx, row, now)) !== 'actionable') continue
      const [thread, learningVoid] = await Promise.all([
        ctx.db.get(row.contextPins.canvas.threadId),
        ctx.db.get(row.learningVoidId),
      ])
      if (
        !thread
        || thread.userId !== userId
        || thread.deletionStartedAt !== undefined
        || ['ended', 'rollback'].includes(thread.lifecycle)
        || thread.authorityKind !== 'v2_mission'
        || thread.learningVoidId !== row.learningVoidId
      ) {
        continue
      }
      if (!learningVoid || learningVoid.userId !== userId || learningVoid.status === 'archived') continue
      const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
      if (!folder || folder.userId !== userId) continue
      if (!isLegacyTeachingAllowed([row.teachingExecutionRef, thread.teachingExecutionRef, learningVoid.teachingExecutionRef], { surface: 'canvas' })) {
        continue
      }
      if (pilotScoped === true) {
        const [retiringVoid, retiringFolder] = await Promise.all([
          isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId),
          isRetiringPilot(ctx, { folderId: folder._id }, userId),
        ])
        if (retiringVoid || retiringFolder) continue
      }
      else if (
        hasStoredPilotScope(row)
        || hasStoredPilotScope(thread)
        || hasStoredPilotScope(learningVoid)
        || hasStoredPilotScope(folder)
      ) {
        continue
      }
      const href = learnTodayCheckRoute(thread._id, row.delayedCheckId)
      const topicLabel = await resolveLearnerSafeTopicLabel(ctx, userId, row, learningVoid, pilotScoped)
      const destination = normalizeOpenCheckDestination({ href, topicLabel })
      if (destination) return destination
    }
    return null
  }
  catch (error) {
    if (isLearnReadIncomplete(error)) return null
    throw error
  }
}
