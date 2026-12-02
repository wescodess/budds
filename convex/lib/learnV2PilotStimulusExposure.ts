import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { setPilotExportFlag } from './learnV2PersonalExportCollections'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'

export const PILOT_STIMULUS_VERIFICATION_GRACE_MS = 15 * 60 * 1000

export function stimulusExposureHash(userId: string, fingerprint: string) {
  return privacyDigest(['learn-v2.pilot-stimulus.v1', userId, fingerprint])
}

async function retainedStimulusExposure(ctx: Pick<QueryCtx, 'db'>, userId: string, stimulusHash: string) {
  return await ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId_and_stimulusHash', q =>
    q.eq('userId', userId).eq('stimulusHash', stimulusHash)).first()
}

type ReadCtx = Pick<QueryCtx, 'db' | 'meta'>
type ExposureStatus = 'exposed' | 'unseen' | 'incomplete'

async function canVerifyLegacyExposure(ctx: ReadCtx) {
  const metrics = await ctx.meta.getTransactionMetrics()
  return metrics.bytesRead.remaining >= 4 * 1024 * 1024
    && metrics.databaseQueries.remaining >= 5 && metrics.documentsRead.remaining >= 5
}

async function legacyStimulusExposure(ctx: ReadCtx, userId: string, fingerprint: string): Promise<ExposureStatus> {
  if (!await canVerifyLegacyExposure(ctx)) return 'incomplete'
  let scanned = 0
  let unresolved = false
  const legacy = ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_stimulusHash_and_caseId', q =>
    q.eq('userId', userId).eq('stimulusHash', undefined).gt('caseId', undefined))
  for await (const exposure of legacy) {
    if (++scanned > 32) break
    if (!await canVerifyLegacyExposure(ctx)) return 'incomplete'
    if (exposure.status === 'requested_denied') continue
    const studyCase = exposure.caseId && await ctx.db.get(exposure.caseId)
    if (studyCase?.userId !== userId) unresolved = true
    else if (studyCase.scenarioFingerprint === fingerprint) return 'exposed'
  }
  if (scanned <= 32) return unresolved ? 'incomplete' : 'unseen'

  const cases = ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_scenarioFingerprint', q =>
    q.eq('userId', userId).eq('scenarioFingerprint', fingerprint))
  let checked = 0
  for await (const studyCase of cases) {
    if (++checked > 64 || !await canVerifyLegacyExposure(ctx)) return 'incomplete'
    const exposures = ctx.db.query('learnAssessmentExposures')
    if (await exposures.withIndex('by_userId_and_caseId_and_status', q =>
      q.eq('userId', userId).eq('caseId', studyCase._id).lt('status', 'requested_denied')).first()
      || await exposures.withIndex('by_userId_and_caseId_and_status', q =>
        q.eq('userId', userId).eq('caseId', studyCase._id).gt('status', 'requested_denied')).first()) return 'exposed'
  }
  return unresolved ? 'incomplete' : 'unseen'
}

export async function pilotStimulusExposureStatus(ctx: ReadCtx, userId: string, fingerprint: string): Promise<ExposureStatus> {
  try {
    if (!await canVerifyLegacyExposure(ctx)) return 'incomplete'
    const stimulusHash = await stimulusExposureHash(userId, fingerprint)
    if (await retainedStimulusExposure(ctx, userId, stimulusHash)
      || await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_stimulusHash_and_caseId', q =>
        q.eq('userId', userId).eq('stimulusHash', stimulusHash)).first()) return 'exposed'
    return await legacyStimulusExposure(ctx, userId, fingerprint)
  } catch (error) {
    if (error instanceof PrivacyReadBudgetExceeded) return 'incomplete'
    throw error
  }
}

export async function pilotGrantStimulusReason(ctx: ReadCtx, row: Doc<'learnAssessmentOpportunities'>, verifiedCase?: Doc<'learnAssessmentCases'> | null) {
  if (!hasStoredPilotScope(row) || row.deliveryGrantId || row.assessmentPins.kind !== 'measurement') return null
  try {
    const studyCase = verifiedCase ?? await ctx.db.get(row.assessmentPins.itemPins.caseId)
    if (!studyCase || studyCase.userId !== row.userId) return 'evidence_unavailable'
    const exposure = await pilotStimulusExposureStatus(ctx, row.userId, studyCase.scenarioFingerprint)
    if (exposure === 'incomplete') return SEPARATION_VERIFICATION_INCOMPLETE
    return exposure === 'exposed' ? 'novel_item_unavailable' : null
  } catch (error) {
    if (error instanceof PrivacyReadBudgetExceeded) return SEPARATION_VERIFICATION_INCOMPLETE
    throw error
  }
}

export async function retainPilotStimulusExposure(ctx: Pick<MutationCtx, 'db'>, userId: string, caseId: Id<'learnAssessmentCases'>, stimulusHash?: string) {
  if (!stimulusHash) {
    const studyCase = await ctx.db.get(caseId)
    if (!studyCase || studyCase.userId !== userId) return
    stimulusHash = await stimulusExposureHash(userId, studyCase.scenarioFingerprint)
  }
  if (await retainedStimulusExposure(ctx, userId, stimulusHash)) return
  await ctx.db.insert('learnPilotStimulusExposures', { userId, stimulusHash })
  await setPilotExportFlag(ctx, userId, 'learnPilotStimulusExposures', true)
}
