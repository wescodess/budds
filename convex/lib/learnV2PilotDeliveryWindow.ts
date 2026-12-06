import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { learnAssessmentBoundSurface } from '../../shared/learn-v2-measurement'
import { localDateAt } from '../../shared/learn-v2-mastery'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { readCanvasCheckPointerForOwner } from '../learnAdaptiveCanvas'
import { isTodayCheckDiscovered, pilotTodayRouteCoverage } from '../learnV2Today'
import { hasLearnV2Access } from './learnV2Access'
import { measurementCanvasReason, measurementScopeReason } from './learnV2Measurement'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { pilotHadDeliveryAccess } from './learnV2PilotAccess'
import { hasObservedPilotCanvasChecks, hasStoredPilotScope, observePilotAuthority, potentiallyDeliverablePilot } from './learnV2PilotBoundary'
import { recordPilotDeliveryInterruption, type PilotCheckFact } from './learnV2PilotCheckDisposition'
import { hasUnresolvedPilotDeliveryLoss } from './learnV2CheckActionability'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { pilotCanvasManifestCoverage } from './learnV2PilotCanvasManifest'
import { readTodayOffSample, TODAY_COVERAGE_INTERVAL_MS } from './learnV2TodayWindow'

type Opportunity = Doc<'learnAssessmentOpportunities'>
type DeliverySurface = NonNullable<Opportunity['pilotDeliveryWitness']>['surface']

export function hasPilotDeliveryWitness(row: Opportunity, surface: DeliverySurface) {
  const witness = row.pilotDeliveryWitness
  return witness?.surface === surface && witness.openAt === row.openAt && witness.closeAt === row.closeAt
    && witness.effectiveAt >= row.openAt && witness.effectiveAt < row.closeAt
}

export async function recordPilotDeliveryWitness(ctx: MutationCtx, row: Opportunity,
  verifiedGrant?: { surface: DeliverySurface, effectiveAt: number }) {
  const { userId, contextPins: pins, openAt, closeAt } = row
  const now = Date.now()
  if (!hasStoredPilotScope(row) || row.assessmentPins.kind !== 'measurement') return true
  const witnessedSurface = verifiedGrant?.surface ?? row.pilotDeliveryWitness?.surface
  if (witnessedSurface && hasPilotDeliveryWitness(row, witnessedSurface)) return true
  if (now >= closeAt || row.pilotLearnerCancelledAt !== undefined || row.submissionId
    || row.operationalEligibility !== 'eligible' || !['ready', 'test_open'].includes(row.phase) || pins.kind === 'calibration'
    || hasUnresolvedPilotDeliveryLoss(row, now)
    || !LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return false
  const availability = await ctx.db.query('learnMeasurementTodayAvailability').order('desc').first()
  if (availability?.endedAt !== undefined) return false
  ctx = measurementReadContext(ctx, userId)
  const record = async (surface: DeliverySurface, effectiveAt: number, discovered: boolean) => {
    if (effectiveAt >= closeAt) return false
    await ctx.db.patch(row._id, { pilotDeliveryWitness: { effectiveAt, openAt, closeAt, surface,
      ...(discovered && effectiveAt === openAt ? { discoveredAtOpening: true } : {}) } })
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
    if (!hasObservedPilotCanvasChecks(ctx, userId)) {
      const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!owner?.hasPilotAuthority || owner.hasRetiringPilot) return false
      if (!owner.hasPilotCanvasChecks) await ctx.db.patch(owner._id, { hasPilotCanvasChecks: true })
      observePilotAuthority(ctx, { ...owner, hasPilotCanvasChecks: true })
    }
    return await record(surface, effectiveAt, true)
  }
  if (!verifiedGrant && (!await hasLearnV2Access(ctx, userId) || await measurementScopeReason(ctx, userId, row))) return false
  const sessionId = pins.kind === 'session' ? pins.studySessionId : row.pilotDeliverySessionId
  const session = sessionId ? await ctx.db.get(sessionId) : null
  if (!session || session.userId !== userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId
    || session.primaryObjectiveId !== row.objectiveId
    || session.assessmentOpportunityId !== undefined && session.assessmentOpportunityId !== row._id) return false
  const discoverable = async () => {
    try { return await isTodayCheckDiscovered(ctx, row) }
    catch (error) {
      if (error instanceof PrivacyReadBudgetExceeded) return false
      throw error
    }
  }
  if (verifiedGrant) return await record(surface, effectiveAt, effectiveAt === openAt && await discoverable())
  if (!['ready', 'in_progress'].includes(session.status) || session.scheduledEndAt !== undefined && session.scheduledEndAt < closeAt - 1) return false
  const timezone = session.timezone ?? assignment.enrollmentTimezone
  if (session.scheduledStartAt > openAt && localDateAt(session.scheduledStartAt, timezone) !== localDateAt(openAt, timezone)) return false
  const content = pins.kind === 'session' ? await ctx.db.get(pins.sessionContentId)
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.userId !== userId || content.studySessionId !== session._id || content.studyPlanRevisionId !== pins.studyPlanRevisionId
    || content.objectiveId !== row.objectiveId || content.blueprintRevisionId !== row.blueprintRevisionId
    || content.status !== 'published' || pins.kind === 'session' && (session.revision !== pins.sessionRevision || content.revision !== pins.contentRevision
      || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion)) return false
  if (!await discoverable()) return false
  return await record(surface, Math.max(now, content.publishedAt ?? content.createdAt), true)
}

async function pilotHadDeliveryCapability(ctx: MutationCtx, openAt: number, closeAt: number) {
  const endedInWindow = await ctx.db.query('learnMeasurementTodayAvailability')
    .withIndex('by_endedAt', q => q.gte('endedAt', openAt).lt('endedAt', closeAt)).first()
  if (endedInWindow) return false
  const endedBefore = await ctx.db.query('learnMeasurementTodayAvailability')
    .withIndex('by_endedAt', q => q.gte('endedAt', 0).lt('endedAt', openAt)).order('desc').first()
  if (endedBefore) {
    const covering = await ctx.db.query('learnMeasurementTodayAvailability')
      .withIndex('by_endedAt', q => q.gte('endedAt', closeAt)).order('asc').first()
      ?? await ctx.db.query('learnMeasurementTodayAvailability')
        .withIndex('by_endedAt', q => q.eq('endedAt', undefined)).first()
    if (!covering || covering.startedAt > openAt) return false
  }
  if (await readTodayOffSample(ctx, openAt, closeAt, undefined)) return false
  const sample = await ctx.db.query('learnMeasurementTodayCoverage')
    .withIndex('by_surface_and_canvasSubject_and_endsAt', q =>
      q.eq('surface', undefined).eq('canvasSubject', undefined).lt('endsAt', closeAt))
    .order('desc').first()
  if (sample && (!sample.allGatesOn || sample.startedAt > openAt || sample.endsAt < closeAt - TODAY_COVERAGE_INTERVAL_MS))
    return false
  return true
}

export async function observePilotTodayRouteLoss(ctx: MutationCtx, userId: string) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return
  const marker = await potentiallyDeliverablePilot(ctx, userId)
  if (!marker) return
  const now = Date.now()
  const checks: Opportunity[] = []
  for (const phase of ['ready', 'test_open'] as const) {
    const rows = await ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_owner_pilot_phase_closeAt', q =>
        q.eq('userId', userId).eq('pilotScoped', true).eq('phase', phase))
      .order('desc')
      .take(8)
    checks.push(...rows)
  }
  for (const row of checks) {
    if (row.submissionId || row.pilotLearnerCancelledAt !== undefined || row.openAt > now
      || row.pilotDeliveryWitness?.surface !== 'today'
      || row.pilotDeliveryInterruptedAt !== undefined && row.pilotDeliveryInterruptedAt >= row.openAt && row.pilotDeliveryInterruptedAt < row.closeAt) continue
    const cutoff = Math.min(now + 1, row.closeAt)
    const route = await pilotTodayRouteCoverage(ctx, row, cutoff, now < row.closeAt)
    if (route === 'lost' || route === 'incomplete') {
      await recordPilotDeliveryInterruption(ctx, row, Math.min(now, row.closeAt - 1), marker.learningVoidId === row.learningVoidId)
    }
  }
}

export async function recordPilotSessionCapabilityDenial(ctx: MutationCtx, userId: string, studySessionId: Id<'studySessions'>) {
  const now = Date.now()
  const [bound, cold] = await Promise.all([
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', studySessionId)).take(9),
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_pilotDeliverySessionId', q =>
      q.eq('userId', userId).eq('pilotDeliverySessionId', studySessionId)).take(9),
  ])
  const seen = new Set<string>()
  let recorded = false
  for (const row of [...bound, ...cold]) {
    if (seen.has(String(row._id))) continue
    seen.add(String(row._id))
    if (await recordPilotDeliveryInterruption(ctx, row, now)) recorded = true
  }
  return recorded
}

export async function pilotDeliveryWindowLoss(ctx: MutationCtx, row: Opportunity, mode: 'miss' | 'cancellation' = 'miss'): Promise<PilotCheckFact | null> {
  const { openAt, closeAt, pilotDeliveryWitness: witness, pilotSurfaceLostAt, pilotDeliveryDeniedAt, pilotDeliveryInterruptedAt } = row
  if ([pilotSurfaceLostAt, pilotDeliveryDeniedAt, pilotDeliveryInterruptedAt]
    .some(time => time !== undefined && time >= openAt && time < closeAt)) return 'evidence_lost'
  if (mode === 'miss' && (!witness?.discoveredAtOpening || witness.effectiveAt !== openAt || !hasPilotDeliveryWitness(row, witness.surface))) return 'evidence_lost'
  const surface = witness?.surface ?? (row.contextPins.kind !== 'calibration' ? row.contextPins.checkSurface?.surface : undefined)
    ?? (row.contextPins.kind === 'session' && row.contextPins.canvas ? 'canvas' : 'today')
  if (!await pilotHadDeliveryAccess(ctx, row, surface, openAt, closeAt)) return 'evidence_lost'
  if (!await pilotHadDeliveryCapability(ctx, openAt, closeAt)) return 'evidence_lost'
  if (surface === 'canvas') {
    const coverage = await pilotCanvasManifestCoverage(ctx, row, mode === 'miss')
    return coverage === 'incomplete' ? 'verification_pending' : coverage === 'lost' ? 'evidence_lost' : null
  }
  if (mode === 'miss') {
    const route = await pilotTodayRouteCoverage(ctx, row)
    return route === 'incomplete' ? 'verification_pending' : route === 'lost' ? 'evidence_lost' : null
  }
  return null
}
