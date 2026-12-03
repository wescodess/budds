import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { learnAssessmentBoundSurface } from '../../shared/learn-v2-measurement'
import { localDateAt } from '../../shared/learn-v2-mastery'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { readCanvasCheckPointerForOwner } from '../learnAdaptiveCanvas'
import { hasLearnV2Access } from './learnV2Access'
import { measurementCanvasReason, measurementScopeReason } from './learnV2Measurement'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { pilotHadDeliveryAccess } from './learnV2PilotAccess'
import { hasObservedPilotCanvasChecks, hasStoredPilotScope, observePilotAuthority } from './learnV2PilotBoundary'
import type { PilotCheckFact } from './learnV2PilotCheckDisposition'
import { hasUnresolvedPilotDeliveryLoss } from './learnV2CheckActionability'

type Opportunity = Doc<'learnAssessmentOpportunities'>
type DeliverySurface = NonNullable<Opportunity['pilotDeliveryWitness']>['surface']
const MINIMUM_PILOT_PLAYABLE_MS = 60_000

export async function recordPilotDeliveryWitness(ctx: MutationCtx, row: Opportunity,
  verifiedGrant?: { surface: DeliverySurface, effectiveAt: number }) {
  const { userId, contextPins: pins, openAt, closeAt } = row
  const now = Date.now()
  if (!hasStoredPilotScope(row) || row.pilotDeliveryWitness || now >= closeAt || row.pilotLearnerCancelledAt !== undefined || row.submissionId
    || row.operationalEligibility !== 'eligible' || !['ready', 'test_open'].includes(row.phase) || pins.kind === 'calibration'
    || hasUnresolvedPilotDeliveryLoss(row, now) || !LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery) return
  ctx = measurementReadContext(ctx, userId)
  const record = (surface: DeliverySurface, effectiveAt: number) =>
    ctx.db.patch(row._id, { pilotDeliveryWitness: { effectiveAt, openAt, closeAt, surface } })
  const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  if (assignment?.status !== 'admitted' || assignment.userId !== userId || assignment.learningVoidId !== row.learningVoidId
    || assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined) return
  const surface = learnAssessmentBoundSurface(assignment, pins)
  const effectiveAt = verifiedGrant?.effectiveAt ?? now
  if (!surface || effectiveAt < openAt || effectiveAt >= closeAt || verifiedGrant && verifiedGrant.surface !== surface) return
  if (surface === 'canvas') {
    if (await measurementCanvasReason(ctx, userId, row, true, closeAt - 1)
      || (await readCanvasCheckPointerForOwner(ctx, userId, row))?.state !== 'ready') return
    if (!hasObservedPilotCanvasChecks(ctx, userId)) {
      const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!owner?.hasPilotAuthority || owner.hasRetiringPilot) return
      if (!owner.hasPilotCanvasChecks) await ctx.db.patch(owner._id, { hasPilotCanvasChecks: true })
      observePilotAuthority(ctx, { ...owner, hasPilotCanvasChecks: true })
    }
    return await record(surface, effectiveAt)
  }
  if (!verifiedGrant && (!await hasLearnV2Access(ctx, userId) || await measurementScopeReason(ctx, userId, row))) return
  const sessionId = pins.kind === 'session' ? pins.studySessionId : row.pilotDeliverySessionId
  const session = sessionId ? await ctx.db.get(sessionId) : null
  if (!session || session.userId !== userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId
    || session.primaryObjectiveId !== row.objectiveId
    || session.assessmentOpportunityId !== undefined && session.assessmentOpportunityId !== row._id) return
  if (verifiedGrant) return await record(surface, effectiveAt)
  if (!['ready', 'in_progress'].includes(session.status) || session.scheduledEndAt !== undefined && session.scheduledEndAt < closeAt - 1) return
  const timezone = session.timezone ?? assignment.enrollmentTimezone
  if (session.scheduledStartAt > openAt && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(openAt, timezone)) return
  const content = pins.kind === 'session' ? await ctx.db.get(pins.sessionContentId)
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.userId !== userId || content.studySessionId !== session._id || content.studyPlanRevisionId !== pins.studyPlanRevisionId
    || content.objectiveId !== row.objectiveId || content.blueprintRevisionId !== row.blueprintRevisionId
    || content.status !== 'published' || pins.kind === 'session' && (session.revision !== pins.sessionRevision || content.revision !== pins.contentRevision
      || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion)) return
  await record(surface, Math.max(now, content.publishedAt ?? content.createdAt))
}

export async function pilotDeliveryWindowLoss(ctx: MutationCtx, row: Opportunity, mode: 'miss' | 'cancellation' = 'miss'): Promise<PilotCheckFact | null> {
  const { openAt, closeAt, pilotDeliveryWitness: witness, pilotSurfaceLostAt, pilotDeliveryDeniedAt } = row
  if (pilotDeliveryDeniedAt !== undefined && pilotDeliveryDeniedAt >= openAt && pilotDeliveryDeniedAt < closeAt) return 'evidence_lost'
  const surface = witness?.surface ?? (row.contextPins.kind !== 'calibration' ? row.contextPins.checkSurface?.surface : undefined)
    ?? (row.contextPins.kind === 'session' && row.contextPins.canvas ? 'canvas' : 'today')
  if (!await pilotHadDeliveryAccess(ctx, row, surface, openAt, closeAt)) return 'evidence_lost'
  if (mode === 'cancellation') {
    return pilotSurfaceLostAt !== undefined && pilotSurfaceLostAt >= openAt && pilotSurfaceLostAt < closeAt ? 'evidence_lost' : null
  }
  if (!witness) return row.purpose.kind === 'measurement_delayed' && row.eligibleAt === undefined ? 'delivery_window_unavailable' : 'evidence_lost'
  if (witness.openAt !== openAt || witness.closeAt !== closeAt
    || pilotSurfaceLostAt !== undefined && pilotSurfaceLostAt >= witness.effectiveAt && pilotSurfaceLostAt < closeAt) return 'evidence_lost'
  const readyAt = Math.max(openAt, witness.effectiveAt)
  return closeAt - readyAt < MINIMUM_PILOT_PLAYABLE_MS ? 'delivery_window_unavailable' : null
}
