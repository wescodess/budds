import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { setPilotExportFlag } from './learnV2PersonalExportCollections'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { pilotCheckDisposition } from './learnV2PilotCheckDisposition'

export const PILOT_STIMULUS_VERIFICATION_GRACE_MS = 15 * 60 * 1000

export function stimulusExposureHash(userId: string, fingerprint: string) {
  return privacyDigest(['learn-v2.pilot-stimulus.v1', userId, fingerprint])
}

async function retainedStimulusExposure(ctx: Pick<QueryCtx, 'db'>, userId: string, stimulusHash: string, before?: number) {
  return await ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId_and_stimulusHash', q =>
    before === undefined ? q.eq('userId', userId).eq('stimulusHash', stimulusHash)
      : q.eq('userId', userId).eq('stimulusHash', stimulusHash).lt('_creationTime', before)).first()
}

type ReadCtx = Pick<QueryCtx, 'db' | 'meta'>
type ExposureStatus = 'exposed' | 'unseen' | 'incomplete'

async function canVerifyLegacyExposure(ctx: ReadCtx) {
  const metrics = await ctx.meta.getTransactionMetrics()
  return metrics.bytesRead.remaining >= 4 * 1024 * 1024
    && metrics.databaseQueries.remaining >= 5 && metrics.documentsRead.remaining >= 5
}

async function legacyStimulusExposure(ctx: ReadCtx, userId: string, fingerprint: string, before?: number): Promise<ExposureStatus> {
  if (!await canVerifyLegacyExposure(ctx)) return 'incomplete'
  let scanned = 0
  let unresolved = false
  const legacy = ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_stimulusHash_and_caseId', q =>
    q.eq('userId', userId).eq('stimulusHash', undefined).gt('caseId', undefined))
  for await (const exposure of legacy) {
    if (++scanned > 32) break
    if (!await canVerifyLegacyExposure(ctx)) return 'incomplete'
    if (exposure.status === 'requested_denied' || before !== undefined && exposure.serverTime >= before) continue
    const studyCase = exposure.caseId && await ctx.db.get(exposure.caseId)
    if (studyCase?.userId !== userId) unresolved = true
    else if (studyCase.scenarioFingerprint === fingerprint) return 'exposed'
  }
  if (scanned <= 32) return unresolved ? 'incomplete' : 'unseen'

  const cases = ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_scenarioFingerprint', q =>
    q.eq('userId', userId).eq('scenarioFingerprint', fingerprint))
  let checked = 0
  let exposureReads = 0
  for await (const studyCase of cases) {
    if (++checked > 64 || !await canVerifyLegacyExposure(ctx)) return 'incomplete'
    const exposures = ctx.db.query('learnAssessmentExposures')
    if (before !== undefined) {
      for await (const exposure of exposures.withIndex('by_userId_and_caseId_and_serverTime', q =>
        q.eq('userId', userId).eq('caseId', studyCase._id).lt('serverTime', before))) {
        if (++exposureReads > 64 || !await canVerifyLegacyExposure(ctx)) return 'incomplete'
        if (exposure.status !== 'requested_denied') return 'exposed'
      }
    } else if (await exposures.withIndex('by_userId_and_caseId_and_status', q =>
      q.eq('userId', userId).eq('caseId', studyCase._id).lt('status', 'requested_denied')).first()
      || await exposures.withIndex('by_userId_and_caseId_and_status', q =>
        q.eq('userId', userId).eq('caseId', studyCase._id).gt('status', 'requested_denied')).first()) return 'exposed'
  }
  return unresolved ? 'incomplete' : 'unseen'
}

export async function pilotStimulusExposureStatus(ctx: ReadCtx, userId: string, fingerprint: string, before?: number): Promise<ExposureStatus> {
  try {
    if (!await canVerifyLegacyExposure(ctx)) return 'incomplete'
    const stimulusHash = await stimulusExposureHash(userId, fingerprint)
    if (await retainedStimulusExposure(ctx, userId, stimulusHash, before)
      || await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_stimulusHash_and_serverTime', q =>
        before === undefined ? q.eq('userId', userId).eq('stimulusHash', stimulusHash)
          : q.eq('userId', userId).eq('stimulusHash', stimulusHash).lt('serverTime', before)).first()) return 'exposed'
    return await legacyStimulusExposure(ctx, userId, fingerprint, before)
  } catch (error) {
    if (error instanceof PrivacyReadBudgetExceeded) return 'incomplete'
    throw error
  }
}

export async function readPilotCheckDisposition(ctx: ReadCtx, row: Doc<'learnAssessmentOpportunities'>, verifiedCase?: Doc<'learnAssessmentCases'> | null) {
  if (!hasStoredPilotScope(row) || row.assessmentPins.kind !== 'measurement') return null
  const disposition = (reason: string | null) => pilotCheckDisposition(reason, row.purpose.kind)
  if (row.reasonCode === 'novel_item_unavailable' || row.reasonCode === 'evidence_unavailable') return disposition(row.reasonCode)
  if (row.deliveryGrantId) return null
  try {
    const studyCase = verifiedCase ?? await ctx.db.get(row.assessmentPins.itemPins.caseId)
    if (!studyCase || studyCase.userId !== row.userId) return disposition('evidence_unavailable')
    const exposure = await pilotStimulusExposureStatus(ctx, row.userId, studyCase.scenarioFingerprint, Date.now() >= row.closeAt ? row.closeAt : undefined)
    return disposition(exposure === 'incomplete' ? SEPARATION_VERIFICATION_INCOMPLETE : exposure === 'exposed' ? 'novel_item_unavailable' : null)
  } catch (error) {
    if (error instanceof PrivacyReadBudgetExceeded) return disposition(SEPARATION_VERIFICATION_INCOMPLETE)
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
