import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { setPilotExportFlag } from './learnV2PersonalExportCollections'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { PrivacyReadBudgetExceeded } from './learnV2PrivacyReadContext'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'

function stimulusExposureHash(userId: string, fingerprint: string) {
  return privacyDigest(['learn-v2.pilot-stimulus.v1', userId, fingerprint])
}

async function stimulusExposure(ctx: Pick<QueryCtx, 'db'>, userId: string, stimulusHash: string) {
  return await ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId_and_stimulusHash', q =>
    q.eq('userId', userId).eq('stimulusHash', stimulusHash)).first()
}

export async function pilotStimulusExposureStatus(ctx: Pick<QueryCtx, 'db' | 'meta'>, userId: string, fingerprint: string) {
  if (await stimulusExposure(ctx, userId, await stimulusExposureHash(userId, fingerprint))) return 'exposed' as const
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

export async function pilotGrantStimulusReason(ctx: Pick<QueryCtx, 'db' | 'meta'>, row: Doc<'learnAssessmentOpportunities'>) {
  if (!hasStoredPilotScope(row) || row.deliveryGrantId || row.assessmentPins.kind !== 'measurement') return null
  try {
    const studyCase = await ctx.db.get(row.assessmentPins.itemPins.caseId)
    if (!studyCase || studyCase.userId !== row.userId) return 'evidence_unavailable'
    const exposure = await pilotStimulusExposureStatus(ctx, row.userId, studyCase.scenarioFingerprint)
    if (exposure === 'incomplete') return SEPARATION_VERIFICATION_INCOMPLETE
    return exposure === 'exposed' ? 'novel_item_unavailable' : null
  } catch (error) {
    if (error instanceof PrivacyReadBudgetExceeded) return SEPARATION_VERIFICATION_INCOMPLETE
    throw error
  }
}

export async function retainPilotStimulusExposure(ctx: Pick<MutationCtx, 'db'>, userId: string, caseId: Id<'learnAssessmentCases'>,
  options: { allowMissingCase?: boolean, scenarioFingerprint?: string, owner?: Pick<Doc<'users'>, '_id' | 'tokenIdentifier' | 'hasPilotStimulusHistory'> } = {}) {
  let fingerprint = options.scenarioFingerprint
  if (fingerprint === undefined) {
    const studyCase = await ctx.db.get(caseId)
    if (!studyCase || studyCase.userId !== userId) {
      if (!options.allowMissingCase) throw new Error('Pilot stimulus identity unavailable')
      return
    }
    fingerprint = studyCase.scenarioFingerprint
  }
  const stimulusHash = await stimulusExposureHash(userId, fingerprint)
  const owner = options.owner?.tokenIdentifier === userId ? options.owner : undefined
  if ((!owner || owner.hasPilotStimulusHistory) && await stimulusExposure(ctx, userId, stimulusHash)) return
  await ctx.db.insert('learnPilotStimulusExposures', { userId, stimulusHash })
  if (!owner) await setPilotExportFlag(ctx, userId, 'learnPilotStimulusExposures', true)
  else if (!owner.hasPilotStimulusHistory) await ctx.db.patch(owner._id, { hasPilotStimulusHistory: true })
}
