import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { setPilotExportFlag } from './learnV2PersonalExportCollections'
import { privacyDigest } from './learnV2ResponsePrivacy'

async function stimulusExposure(ctx: Pick<QueryCtx, 'db'>, userId: string, fingerprint: string) {
  const stimulusHash = await privacyDigest(['learn-v2.pilot-stimulus.v1', userId, fingerprint])
  const existing = await ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId_and_stimulusHash', q =>
    q.eq('userId', userId).eq('stimulusHash', stimulusHash)).first()
  return { stimulusHash, existing }
}

export async function pilotStimulusExposureStatus(ctx: Pick<QueryCtx, 'db' | 'meta'>, userId: string, fingerprint: string) {
  if ((await stimulusExposure(ctx, userId, fingerprint)).existing) return 'exposed' as const
  const limit = 8
  if ((await ctx.meta.getTransactionMetrics()).bytesRead.remaining < 10 * 1024 * 1024) return 'incomplete' as const
  const ordinaryCases = await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_scenarioFingerprint', q =>
    q.eq('userId', userId).eq('pilotSpaceId', undefined).eq('scenarioFingerprint', fingerprint)).take(limit + 1)
  for (const studyCase of ordinaryCases.slice(0, limit)) {
    if ((await ctx.meta.getTransactionMetrics()).bytesRead.remaining < 3 * 1024 * 1024) return 'incomplete' as const
    const exposures = ctx.db.query('learnAssessmentExposures')
    const [observed, unknown] = await Promise.all([
      exposures.withIndex('by_userId_and_caseId_and_status', q => q.eq('userId', userId).eq('caseId', studyCase._id).lt('status', 'requested_denied')).first(),
      exposures.withIndex('by_userId_and_caseId_and_status', q => q.eq('userId', userId).eq('caseId', studyCase._id).gt('status', 'requested_denied')).first(),
    ])
    if (observed || unknown) return 'exposed' as const
  }
  return ordinaryCases.length > limit ? 'incomplete' as const : 'unseen' as const
}

export async function retainPilotStimulusExposure(ctx: Pick<MutationCtx, 'db'>, userId: string, caseId: Id<'learnAssessmentCases'>, requireCase = true) {
  const studyCase = await ctx.db.get(caseId)
  if (!studyCase || studyCase.userId !== userId) {
    if (requireCase) throw new Error('Pilot stimulus identity unavailable')
    return
  }
  const { stimulusHash, existing } = await stimulusExposure(ctx, userId, studyCase.scenarioFingerprint)
  if (existing) return
  await ctx.db.insert('learnPilotStimulusExposures', { userId, stimulusHash })
  await setPilotExportFlag(ctx, userId, 'learnPilotStimulusExposures', true)
}
