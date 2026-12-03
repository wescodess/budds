import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../../shared/adaptive-v2-pilot-policy'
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

export function hasPilotDeliveryWitness(row: Opportunity, surface: DeliverySurface) {
  const witness = row.pilotDeliveryWitness
  return witness?.surface === surface && witness.openAt === row.openAt && witness.closeAt === row.closeAt
    && witness.effectiveAt >= row.openAt && witness.effectiveAt < row.closeAt
}

export async function recordPilotDeliveryWitness(ctx: MutationCtx, row: Opportunity,
  verifiedGrant?: { surface: DeliverySurface, effectiveAt: number }) {
  const { userId, contextPins: pins, openAt, closeAt } = row
  const now = Date.now()
  if (!hasStoredPilotScope(row)) return true
  const witnessedSurface = verifiedGrant?.surface ?? row.pilotDeliveryWitness?.surface
  if (witnessedSurface && hasPilotDeliveryWitness(row, witnessedSurface)) return true
  if (now >= closeAt || row.pilotLearnerCancelledAt !== undefined || row.submissionId
    || row.operationalEligibility !== 'eligible' || !['ready', 'test_open'].includes(row.phase) || pins.kind === 'calibration'
    || hasUnresolvedPilotDeliveryLoss(row, now) || !LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery) return false
  ctx = measurementReadContext(ctx, userId)
  const record = async (surface: DeliverySurface, effectiveAt: number, surfaceEndsAt?: number) => {
    if (effectiveAt >= closeAt) return false
    await ctx.db.patch(row._id, { pilotDeliveryWitness: { effectiveAt, openAt, closeAt, surface,
      ...(surfaceEndsAt !== undefined && surfaceEndsAt < closeAt ? { surfaceEndsAt } : {}) } })
    return true
  }
  const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  if (assignment?.status !== 'admitted' || assignment.userId !== userId || assignment.learningVoidId !== row.learningVoidId
    || assignment.evidenceStatus !== 'available' || assignment.invalidatedAt !== undefined) return false
  const surface = learnAssessmentBoundSurface(assignment, pins)
  const effectiveAt = verifiedGrant?.effectiveAt ?? now
  if (!surface || effectiveAt < openAt || effectiveAt >= closeAt || verifiedGrant && verifiedGrant.surface !== surface) return false
  if (surface === 'canvas') {
    if (await measurementCanvasReason(ctx, userId, row, true)
      || (await readCanvasCheckPointerForOwner(ctx, userId, row))?.state !== 'ready') return false
    const surfaceEndsAt = Date.parse(ADAPTIVE_V2_PILOT_MANIFEST.endsAt)
    if (!hasObservedPilotCanvasChecks(ctx, userId)) {
      const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!owner?.hasPilotAuthority || owner.hasRetiringPilot) return false
      if (!owner.hasPilotCanvasChecks) await ctx.db.patch(owner._id, { hasPilotCanvasChecks: true })
      observePilotAuthority(ctx, { ...owner, hasPilotCanvasChecks: true })
    }
    return await record(surface, effectiveAt, surfaceEndsAt)
  }
  if (!verifiedGrant && (!await hasLearnV2Access(ctx, userId) || await measurementScopeReason(ctx, userId, row))) return false
  const sessionId = pins.kind === 'session' ? pins.studySessionId : row.pilotDeliverySessionId
  const session = sessionId ? await ctx.db.get(sessionId) : null
  if (!session || session.userId !== userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId
    || session.primaryObjectiveId !== row.objectiveId
    || session.assessmentOpportunityId !== undefined && session.assessmentOpportunityId !== row._id) return false
  if (verifiedGrant) return await record(surface, effectiveAt)
  if (!['ready', 'in_progress'].includes(session.status) || session.scheduledEndAt !== undefined && session.scheduledEndAt < closeAt - 1) return false
  const timezone = session.timezone ?? assignment.enrollmentTimezone
  if (session.scheduledStartAt > openAt && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(openAt, timezone)) return false
  const content = pins.kind === 'session' ? await ctx.db.get(pins.sessionContentId)
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.userId !== userId || content.studySessionId !== session._id || content.studyPlanRevisionId !== pins.studyPlanRevisionId
    || content.objectiveId !== row.objectiveId || content.blueprintRevisionId !== row.blueprintRevisionId
    || content.status !== 'published' || pins.kind === 'session' && (session.revision !== pins.sessionRevision || content.revision !== pins.contentRevision
      || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion)) return false
  return await record(surface, Math.max(now, content.publishedAt ?? content.createdAt))
}

export async function pilotDeliveryWindowLoss(ctx: MutationCtx, row: Opportunity, mode: 'miss' | 'cancellation' = 'miss'): Promise<PilotCheckFact | null> {
  const { openAt, closeAt, pilotDeliveryWitness: witness, pilotSurfaceLostAt, pilotDeliveryDeniedAt } = row
  if (witness?.surfaceEndsAt !== undefined && witness.surfaceEndsAt >= openAt && witness.surfaceEndsAt < closeAt) return 'evidence_lost'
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
