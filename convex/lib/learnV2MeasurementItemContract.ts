import { readMeasurementClaims, readMeasurementSupports } from './learnV2MeasurementEvidenceReads'
import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_ITEM_LIMITS as limits, MeasurementItemBoundsError } from '../../shared/learn-v2-measurement-item-limits'
import { LEARN_MEASUREMENT_STORAGE_LIMITS as storageLimits } from '../../shared/learn-v2-measurement-storage-manifest'
import { LearnScoringInputError } from '../../shared/learn-v2-errors'
import { learnPrivateScoringPayloadSchema } from '../../shared/learn-v2-measurement'
import type { LearnResponsePayload } from '../../shared/learn-v2-responses'
import { assertMeasurementScoringContract, assertMeasurementScoringTransportContract } from '../../server/utils/learn-v2-measurement-item-contract'
import { scorerCanonicalJson, type BaselineMasteryScoringInput } from '../../server/utils/learn-v2-mastery-scorer'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { isDownstreamPublicSourceWithdrawn, type DownstreamAuthorityMemo } from './learnPhaseGDownstreamAuthority'

export function measurementLearnerResponse(payload: LearnResponsePayload) {
  return payload.kind === 'text' ? payload.text : payload.kind === 'source_comparison' ? payload.comparison : scorerCanonicalJson(payload)
}

export async function readMeasurementScoringInput(ctx: Pick<QueryCtx, 'db'>, userId: string, itemId: Id<'learnMeasurementItems'>,
  rubric: BaselineMasteryScoringInput['rubric'], learnerResponse: string, mode: 'publication' | 'acceptance' | 'recovery') {
  const item = await ctx.db.get(itemId)
  const spec = item?.scoringSpecId ? await ctx.db.get(item.scoringSpecId) : null
  if (!item || !spec || item.userId !== userId || spec.userId !== userId || spec.itemId !== item._id || !item.prompt) throw new LearnScoringInputError('Learn scoring item unavailable')
  const payload = learnPrivateScoringPayloadSchema.parse(spec.payload)
  const evidence: BaselineMasteryScoringInput['evidence'] = []
  const authorityMemo: DownstreamAuthorityMemo = {}
  const blueprintSourcePolicy = !HAS_PHASE_G_CAPABILITIES && item.blueprintRevisionId
    ? (await ctx.db.get(item.blueprintRevisionId))?.sourcePolicy
    : undefined
  const mayHaveUnmarkedWebSources = HAS_PHASE_G_CAPABILITIES
    || blueprintSourcePolicy === 'folder_plus_web'
    || blueprintSourcePolicy === 'web_only'
  const claimLimit = mode === 'recovery' ? storageLimits.maxClaims : limits.claims
  const supportLimit = mode === 'recovery' ? storageLimits.maxSupportsPerClaim : limits.supportsPerClaim
  const claims = await readMeasurementClaims(ctx, userId, itemId, claimLimit)
  if (!claims.length || claims.length > claimLimit) throw new MeasurementItemBoundsError('item_evidence_limit')
  for (const claim of claims) {
    const supports = await readMeasurementSupports(ctx, userId, claim._id, supportLimit)
    if (!supports.length || supports.length > supportLimit || mode !== 'recovery' && evidence.length + supports.length > limits.evidenceRows) throw new MeasurementItemBoundsError('item_evidence_limit')
    for (const support of supports) {
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      if (!excerpt?.excerpt || excerpt.userId !== userId) throw new LearnScoringInputError('Learn scoring evidence unavailable')
      if (
        mayHaveUnmarkedWebSources
        || excerpt.trustClassification === 'untrusted_source_data'
        || excerpt.privateLocator?.startsWith('https:')
      ) {
        const source = await ctx.db.get(support.sourceSnapshotId)
        if (!source || await isDownstreamPublicSourceWithdrawn(ctx, source, undefined, { memo: authorityMemo })) {
          throw new LearnScoringInputError('Learn scoring evidence unavailable')
        }
      }
      evidence.push({ alias: `S${evidence.length + 1}`, claim: claim.claim ?? '', excerpt: excerpt.excerpt })
    }
  }
  const input: BaselineMasteryScoringInput = { rubric: payload.kind === 'bounded_rubric' ? { version: rubric.version, criteria: payload.criteria } : rubric,
    challenge: item.prompt, evidence, ...(payload.kind === 'bounded_rubric' ? { declaredStimulus: item.declaredStimulus ?? null } : {}), learnerResponse }
  if (mode === 'recovery') assertMeasurementScoringTransportContract(input, spec.scoringBinding)
  else assertMeasurementScoringContract(input, spec.scoringBinding, mode === 'acceptance')
  return { item, spec, payload, input }
}
