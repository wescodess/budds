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

export async function pilotStimulusWasExposed(ctx: Pick<QueryCtx, 'db'>, userId: string, fingerprint: string) {
  return !!(await stimulusExposure(ctx, userId, fingerprint)).existing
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
