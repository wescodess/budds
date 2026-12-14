import { getLearnSession } from './learnV2SessionStates'
import type { Doc } from '../_generated/dataModel'
import { ConvexError } from 'convex/values'
import type { QueryCtx, MutationCtx } from '../_generated/server'
import type { BaselineMasteryScoringInput } from '../../server/utils/learn-v2-mastery-scorer'
import { assertMeasurementScoringContract, assertMeasurementScoringTransportContract } from '../../server/utils/learn-v2-measurement-item-contract'
import { LEARN_MEASUREMENT_RUBRIC_SCORER_VERSION } from '../../server/utils/learn-v2-measurement-rubric-scorer'
import { OPEN_WEIGHT_R5_SCORER_VERSION } from '../../server/utils/learn-open-weight-scorer'
import { LEARN_MEASUREMENT_STORAGE_LIMITS as storage } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_ASSESSMENT_V2_VERSION, validateLearnV2AssessmentContractV2 } from '../../shared/learn-v2-blueprint'
import { LearnInputValidationError, LearnScoringInputError } from '../../shared/learn-v2-errors'
import { learnMeasurementItemPinsSchema, type learnPrivateScoringPayloadSchema } from '../../shared/learn-v2-measurement'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../../shared/learn-v2-session-content'
import { calibrationEvidence } from '../learnV2MapCalibration'
import { readLearnV2ContentEvidence } from './learnV2ContentEvidenceReady'
import { learnCalibrationScoringProtocol } from './learnV2MeasurementCalibrationScorer'
import { measurementItemReason, measurementPromptMatches, measurementScopeReason } from './learnV2Measurement'
import { readMeasurementScoringInput } from './learnV2MeasurementItemContract'
import { pilotCheckSeparationStatus } from './learnV2ArtifactLineage'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { privacyDigest } from './learnV2ResponsePrivacy'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import {
  areContentManifestPublicSourcesLive,
  isContentPublicSourceAuthorityRequired,
  isDownstreamPublicSourceWithdrawn,
  isVoidDownstreamAuditPending,
} from './learnPhaseGDownstreamAuthority'

export async function readLearnAssessmentScoringInput(ctx: QueryCtx | MutationCtx, userId: string,
  opportunity: Doc<'learnAssessmentOpportunities'>, mode: 'publication' | 'acceptance' | 'recovery', learnerResponse: string,
  teachingGuard?: AnyTeachingTxGuard) {
  if (opportunity.userId !== userId) throw new LearnScoringInputError('Learn scoring access denied')
  const objective = await ctx.db.get(opportunity.objectiveId)
  if (!objective || objective.userId !== userId || objective.blueprintRevisionId !== opportunity.blueprintRevisionId
    || !objective.assessmentContract || typeof objective.assessmentContract === 'string'
    || objective.assessmentContract.version !== opportunity.assessmentContractVersion
    || await privacyDigest(objective.assessmentContract) !== opportunity.assessmentContractDigest) throw new LearnScoringInputError('Learn scoring rubric unavailable')
  const contract = objective.assessmentContract
  if (contract.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
    try {
      validateLearnV2AssessmentContractV2(contract, 'scoring')
    }
    catch (error) {
      if (error instanceof LearnInputValidationError) throw new LearnScoringInputError('Learn scoring rubric unavailable')
      throw error
    }
  }
  let scoringInput: BaselineMasteryScoringInput
  let scoringSpec: ReturnType<typeof learnPrivateScoringPayloadSchema.parse> | null = null
  let rubricSnapshot: string | null = null
  if (opportunity.assessmentPins.kind === 'measurement') {
    const pins = opportunity.assessmentPins.itemPins
    if (mode === 'acceptance' || mode === 'recovery') {
      const parsedPins = learnMeasurementItemPinsSchema.parse(pins)
      const scopeReason = mode === 'recovery'
        ? await measurementScopeReason(ctx, userId, opportunity, undefined, false, teachingGuard)
        : null
      if (scopeReason) throw new LearnScoringInputError('Learn scoring evidence unavailable')
      const itemReason = await measurementItemReason(ctx, userId, parsedPins, opportunity, opportunity.scoringBinding, {
        checkContents: true,
        checkDeliverySettings: mode === 'recovery',
      })
      if (itemReason) {
        if (mode === 'recovery' && itemReason === 'pins_mismatch') {
          const item = await ctx.db.get(parsedPins.itemId)
          if (item && item.userId === userId && item.responseSpec.kind === 'bounded_rubric'
            && !await measurementPromptMatches(item, parsedPins.promptDigest)) {
            throw new LearnScoringInputError('Learn scoring stimulus pins mismatch')
          }
        }
        throw new LearnScoringInputError('Learn scoring evidence unavailable')
      }
      if (mode === 'recovery') {
        const separation = await pilotCheckSeparationStatus(ctx, userId, opportunity)
        if (separation === 'incomplete') throw new ConvexError(SEPARATION_VERIFICATION_INCOMPLETE)
        if (separation === 'unavailable') throw new LearnScoringInputError('Learn scoring evidence unavailable')
      }
    }
    const measuredRubric = contract.version === LEARN_V2_ASSESSMENT_V2_VERSION
      ? { version: contract.version, criteria: contract.criteria, essentialCriterionKeys: contract.essentialCriterionKeys }
      : { version: contract.version, criteria: contract.criteria }
    const measured = await readMeasurementScoringInput(ctx, userId, pins.itemId,
      measuredRubric, learnerResponse, mode)
    if (
      [measured.item, measured.spec].some(row =>
        row.learningVoidId !== opportunity.learningVoidId
        || row.blueprintRevisionId !== opportunity.blueprintRevisionId
        || row.objectiveId !== opportunity.objectiveId
        || row.blueprintRecordRevision !== opportunity.blueprintRecordRevision
        || row.assessmentContractVersion !== opportunity.assessmentContractVersion
        || row.assessmentContractDigest !== opportunity.assessmentContractDigest
        || row.depth !== opportunity.depth)
    ) {
      throw new LearnScoringInputError('Learn scoring evidence unavailable')
    }
    scoringSpec = measured.payload
    scoringInput = measured.input
    if (mode === 'recovery' && scoringSpec.kind === 'bounded_rubric') {
      if (await privacyDigest({ prompt: measured.item.prompt, declaredStimulus: measured.item.declaredStimulus ?? null,
        responseSpec: measured.item.responseSpec }) !== pins.promptDigest) throw new LearnScoringInputError('Learn scoring stimulus pins mismatch')
      if (opportunity.scoringBinding.kind !== 'model'
        || (opportunity.scoringBinding.scorerVersion !== LEARN_MEASUREMENT_RUBRIC_SCORER_VERSION
          && opportunity.scoringBinding.scorerVersion !== OPEN_WEIGHT_R5_SCORER_VERSION)) {
        throw new LearnScoringInputError('Learn declared stimulus scorer configuration required')
      }
    }
  } else {
    const blueprint = await ctx.db.get(opportunity.blueprintRevisionId)
    const learningVoid = await ctx.db.get(opportunity.learningVoidId)
    if (!blueprint || blueprint.userId !== userId || blueprint.recordRevision !== opportunity.blueprintRecordRevision
      || learningVoid?.activeBlueprintRevisionId !== blueprint._id) throw new LearnScoringInputError('Learn scoring pins mismatch')
    const evidence: BaselineMasteryScoringInput['evidence'] = []
    let rubric: BaselineMasteryScoringInput['rubric'] & { essentialCriterionKeys?: string[] } = {
      version: contract.version,
      criteria: contract.criteria,
      ...(contract.version === LEARN_V2_ASSESSMENT_V2_VERSION
        ? { essentialCriterionKeys: contract.essentialCriterionKeys }
        : {}),
    }
    let challenge = contract.instructions
    if (opportunity.contextPins.kind === 'session') {
      const pins = opportunity.contextPins
      const content = await ctx.db.get(pins.sessionContentId)
      const session = await getLearnSession(ctx, pins.studySessionId)
      if (!content || content.userId !== userId || content.revision !== pins.contentRevision || content.status !== 'published'
        || content.studySessionId !== pins.studySessionId || content.studyPlanRevisionId !== pins.studyPlanRevisionId
        || content.blueprintRevisionId !== opportunity.blueprintRevisionId || content.objectiveId !== opportunity.objectiveId
        || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion
        || !session || session.userId !== userId || session.studyPlanRevisionId !== pins.studyPlanRevisionId
        || session.primaryObjectiveId !== opportunity.objectiveId
        || (mode !== 'publication' && session.startedSessionContentId !== content._id)) throw new LearnScoringInputError('Learn scoring pins mismatch')
      if (
        !await areContentManifestPublicSourcesLive(ctx, userId, content, opportunity.learningVoidId, {
          blueprint,
          learningVoid,
        })
      ) {
        throw new LearnScoringInputError('Learn scoring evidence unavailable')
      }
      rubricSnapshot = content.assessmentRubricSnapshot ?? null
      let parsedRubric: unknown
      try {
        parsedRubric = JSON.parse(rubricSnapshot ?? 'null')
      }
      catch (error) {
        if (error instanceof SyntaxError) throw new LearnScoringInputError('Learn scoring rubric unavailable')
        throw error
      }
      if (
        !parsedRubric || typeof parsedRubric !== 'object' || Array.isArray(parsedRubric)
        || opportunity.assessmentPins.kind !== 'session_application'
        || !('version' in parsedRubric) || parsedRubric.version !== opportunity.assessmentPins.rubricVersion
        || await privacyDigest(parsedRubric) !== opportunity.assessmentPins.rubricDigest
      ) {
        throw new LearnScoringInputError('Learn scoring rubric unavailable')
      }
      const isV2Contract = contract.version === LEARN_V2_ASSESSMENT_V2_VERSION
      if (isV2Contract) {
        if (
          opportunity.assessmentPins.rubricVersion !== contract.version
          || opportunity.assessmentPins.rubricDigest !== opportunity.assessmentContractDigest
        ) {
          throw new LearnScoringInputError('Learn scoring rubric unavailable')
        }
        try {
          validateLearnV2AssessmentContractV2(parsedRubric, 'scoring')
        }
        catch (error) {
          if (error instanceof LearnInputValidationError) throw new LearnScoringInputError('Learn scoring rubric unavailable')
          throw error
        }
      }
      rubric = parsedRubric as typeof rubric
      const isV2Content = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      const hasVerificationPins = content.verificationReceipt !== undefined
        || content.surfaceManifestDigest !== undefined
        || content.verifierRequestDigest !== undefined
      if (hasVerificationPins || isV2Contract) {
        const enforceSupportDigest = hasVerificationPins || isV2Content || mode !== 'publication'
        const verifiedEvidence = await readLearnV2ContentEvidence(
          ctx,
          userId,
          content,
          opportunity.learningVoidId,
          enforceSupportDigest ? opportunity.assessmentPins.supportManifestDigest : undefined,
          true,
          opportunity.assessmentPins.promptDigest,
          isV2Contract && isV2Content,
          blueprint,
          learningVoid,
        )
        if (!verifiedEvidence) throw new LearnScoringInputError('Learn scoring evidence unavailable')
      }
      const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
      const prompts = blocks.filter(row => (row.kind === 'independent_application' || row.kind === 'transfer_challenge') && row.content)
      if (blocks.length > 16 || prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== opportunity.assessmentPins.promptDigest) throw new LearnScoringInputError('Learn scoring prompt unavailable')
      challenge = prompts[0]!.content!
      const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(storage.maxClaims + 1)
      if (!claims.length || claims.length > storage.maxClaims) throw new LearnScoringInputError('Learn scoring evidence unavailable')
      const checkSessionSupportSources = isContentPublicSourceAuthorityRequired(content, blueprint, learningVoid)
      for (const claim of claims) {
        const supports = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(storage.maxSupportsPerClaim + 1)
        if (!supports.length || supports.length > storage.maxSupportsPerClaim) throw new LearnScoringInputError('Learn scoring evidence unavailable')
        for (const support of supports) {
          const excerpt = await ctx.db.get(support.sourceExcerptId)
          if (support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available'
            || !excerpt?.excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined) throw new LearnScoringInputError('Learn scoring evidence unavailable')
          if (checkSessionSupportSources || excerpt.publicRightsTracked === true) {
            const source = await ctx.db.get(support.sourceSnapshotId ?? excerpt.sourceSnapshotId)
            if (!source || await isDownstreamPublicSourceWithdrawn(ctx, source, undefined, { learningVoid })) {
              throw new LearnScoringInputError('Learn scoring evidence unavailable')
            }
          }
          evidence.push({ alias: `S${evidence.length + 1}`, claim: claim.claim, excerpt: excerpt.excerpt })
        }
      }
    } else {
      const checkCalibrationWebSources = (HAS_PHASE_G_CAPABILITIES || isVoidDownstreamAuditPending(learningVoid))
        && blueprint.sourcePolicy !== 'folder_only'
      const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objective._id)).take(9)
      if (!links.length || links.length > 8) throw new LearnScoringInputError('Learn scoring evidence unavailable')
      for (const link of links) {
        const excerpts = await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('sourceSnapshotId', link.sourceSnapshotId)).take(1)
        if (!excerpts[0]?.excerpt) throw new LearnScoringInputError('Learn scoring evidence unavailable')
        if (checkCalibrationWebSources || excerpts[0].publicRightsTracked === true) {
          const source = await ctx.db.get(link.sourceSnapshotId)
          if (!source || await isDownstreamPublicSourceWithdrawn(ctx, source, undefined, { learningVoid })) {
            throw new LearnScoringInputError('Learn scoring evidence unavailable')
          }
        }
        evidence.push({ alias: `S${evidence.length + 1}`, claim: objective.title, excerpt: excerpts[0].excerpt })
      }
    }
    scoringInput = { rubric, challenge, evidence, learnerResponse }
  }
  const calibration = opportunity.purpose.kind === 'calibration' ? { objective: { title: objective.title, capability: objective.capability,
    assessmentContract: objective.assessmentContract }, evidence: (await calibrationEvidence(ctx, userId, objective._id)).evidence } : null
  const request = calibration ? learnCalibrationScoringProtocol(calibration.objective, calibration.evidence).request : undefined
  if (mode === 'recovery') assertMeasurementScoringTransportContract(scoringInput, opportunity.scoringBinding, request)
  else assertMeasurementScoringContract(scoringInput, opportunity.scoringBinding, mode === 'acceptance', request)
  return { scoringInput, scoringSpec, rubricSnapshot: rubricSnapshot ?? JSON.stringify(scoringInput.rubric),
    calibrationSnapshot: calibration ? JSON.stringify(calibration) : null }
}
