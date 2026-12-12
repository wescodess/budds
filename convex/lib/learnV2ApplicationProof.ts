import { z } from 'zod'
import { LEARN_V2_ASSESSMENT_V2_VERSION, evaluateLearnV2AssessmentV2Pass, validateLearnV2AssessmentContractV2 } from '../../shared/learn-v2-blueprint'
import { LEARN_V2_MASTERY_THRESHOLD } from '../../shared/learn-v2-mastery'
import { LEARN_V2_PREREQUISITE_LIMITS, type LearnPrerequisiteReadinessInput } from '../../shared/learn-v2-prerequisites'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { documentHasCurrentRevision } from './learnV2BackingSource'
import { readLearnV2ContentEvidence } from './learnV2ContentEvidenceReady'
import { isQualifyingReadinessAttempt } from './learnV2MasteryScope'
import { canonicalPrivacyJson, privacyDigest } from './learnV2ResponsePrivacy'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import { getLearnMeasurementScorer, receiptFields } from './learnV2MeasurementScoring'
import { isLearnScoringReceiptCommittable } from '../../shared/learn-v2-measurement'
import { LearnInputValidationError, LearnScoringProtocolError } from '../../shared/learn-v2-errors'
import {
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
  sealOpenWeightR5ScorerConfigurationForPair,
} from '../../server/utils/learn-open-weight-scorer'

type DatabaseCtx = QueryCtx | MutationCtx
type ScopedResponse = Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }>
type Proof = NonNullable<LearnPrerequisiteReadinessInput['records'][number]['proof']>

export function isV2ApplicationProof(objective: Doc<'learnObjectives'> | undefined, attempt: Doc<'masteryAttempts'>, response: ScopedResponse | null) {
  const contract = objective?.assessmentContract
  return (attempt.kind === 'independent_application' || attempt.kind === 'retained_transfer')
    && ((typeof contract === 'object' && contract.version === LEARN_V2_ASSESSMENT_V2_VERSION)
      || response?.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
      || attempt.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION
      || (attempt.assessmentPins?.kind === 'session_application' && attempt.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION))
}

// Admission, brief projection and freshness consume the same scoped proof or no proof.
export async function readBoundV2ApplicationProof(
  ctx: DatabaseCtx,
  scope: { learningVoidId: Id<'learningVoids'>, expectedTeachingExecutionRef?: LearnTeachingExecutionRef },
  objective: Doc<'learnObjectives'> | undefined,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse | null,
  proofSource: Proof['proofSource'],
): Promise<Proof | null> {
  if (!objective || !response || !('assessmentOpportunityId' in response) || response.contextPins.kind !== 'session'
    || response.assessmentPins.kind !== 'session_application' || response.learningVoidId !== scope.learningVoidId
    || response.objectiveId !== objective._id || attempt.objectiveId !== objective._id || attempt.submissionId !== response._id
    || response.blueprintRevisionId !== objective.blueprintRevisionId || objective.userId !== attempt.userId
    || !sameStoredTeachingRef(attempt.teachingExecutionRef, scope.expectedTeachingExecutionRef)
    || response.currentEligibility !== 'eligible' || response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined
    || response.assistanceSnapshot.state !== 'unassisted' || !isQualifyingReadinessAttempt(attempt)
    || (attempt.kind !== 'independent_application' && attempt.kind !== 'retained_transfer')
    || !attempt.masteryRecordRevision || attempt.contentRevisionPinsJson !== undefined || attempt.sourceSnapshotIdsJson !== undefined) return null
  const content = await ctx.db.get(response.contextPins.sessionContentId)
  if (!content || !await verifiedV2ApplicationPass(ctx, objective, attempt, response, content)) return null

  const { userId, learningVoidId, assessmentPins } = response
  const evidence = await readLearnV2ContentEvidence(ctx, userId, content, learningVoidId, assessmentPins.supportManifestDigest, true, assessmentPins.promptDigest)
  if (!evidence) return null
  const limit = LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id)).take(limit + 1)
  if (!links.length || links.length > limit) return null
  const remaining = new Set(evidence.sourceIds)
  for (const link of links) {
    if (link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return null
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      if (!remaining.delete(dep.sourceSnapshotId) || dep.supportManifestDigest !== assessmentPins.supportManifestDigest) return null
      const source = await ctx.db.get(dep.sourceSnapshotId)
      if (!source || source.revision !== dep.sourceSnapshotRevision || (source.recordRevision ?? 1) !== dep.sourceRecordRevision) return null
    }
    else if (dep.kind === 'document') {
      const doc = await ctx.db.get(dep.documentId)
      if (!doc || doc.userId !== userId || doc.status !== 'success' || !documentHasCurrentRevision(doc, dep.sourceRevision)
        || !await getLiveFolder(ctx, userId, doc.folderId)) return null
    }
    else if (!await getLiveFolder(ctx, userId, dep.folderId)) return null
  }
  if (remaining.size) return null
  return {
    attemptId: attempt._id, objectiveId: objective._id, blueprintRevisionId: objective.blueprintRevisionId,
    kind: attempt.kind, masteryAwarding: true, assisted: false, serverScored: true,
    scorePercent: attempt.serverScorePercent!, passingScorePercent: LEARN_V2_MASTERY_THRESHOLD,
    rubricPinned: true, scorerPinned: true, acceptedT0: true, contentEvidenceReady: true, evidenceAvailability: 'available',
    claimCount: evidence.claimCount, maxSupportsPerClaim: evidence.maxSupportsPerClaim,
    sourceSnapshotIds: [...evidence.sourceIds].sort(), proofSource, proofRevision: attempt.masteryRecordRevision,
  }
}

// Sealed session attempts carry pins, not a copy of the rubric. Verify the committed
// receipt against its original binding, independently of today's routing switches.
async function verifiedV2ApplicationPass(
  ctx: DatabaseCtx,
  objective: Doc<'learnObjectives'> | undefined,
  attempt: Doc<'masteryAttempts'>,
  response: ScopedResponse,
  content: Doc<'sessionContent'>,
): Promise<boolean> {
  const contract = objective?.assessmentContract
  if (!contract || typeof contract === 'string' || contract.version !== LEARN_V2_ASSESSMENT_V2_VERSION
    || !('assessmentOpportunityId' in response) || response.contextPins.kind !== 'session'
    || response.assessmentPins.kind !== 'session_application' || response.scoringBinding.kind !== 'model'
    || response.assessmentPins.rubricVersion !== contract.version || response.assessmentContractVersion !== contract.version
    || response.assessmentPins.rubricDigest !== response.assessmentContractDigest
    || response.assessmentContractDigest !== await privacyDigest(contract)
    || !attempt.scoringExecutionId || attempt.assessmentOpportunityId !== response.assessmentOpportunityId
    || attempt.allEssentialCriteriaMet !== true || attempt.scorerVersion !== response.scoringBinding.scorerVersion
    || attempt.acceptedAt !== response.acceptedAt || attempt.requestFingerprint !== response.payloadDigest
    || attempt.rubricSnapshot !== undefined || (attempt.rubricVersion !== undefined && attempt.rubricVersion !== contract.version)
    || canonicalPrivacyJson(attempt.assistanceSnapshot) !== canonicalPrivacyJson(response.assistanceSnapshot)
    || canonicalPrivacyJson(attempt.validitySnapshot) !== canonicalPrivacyJson(response.validitySnapshot)) return false

  const pins = response.contextPins
  const [opportunity, execution] = await Promise.all([
    ctx.db.get(response.assessmentOpportunityId), ctx.db.get(attempt.scoringExecutionId),
  ])
  if (!opportunity || !execution || content.contentVersion !== 'learn-v2.session-content.v2'
    || content.studySessionId !== pins.studySessionId || content.studyPlanRevisionId !== pins.studyPlanRevisionId
    || content._id !== attempt.sessionContentId || content.studySessionId !== attempt.studySessionId
    || content.studyPlanRevisionId !== attempt.studyPlanRevisionId || content.revision !== pins.contentRevision
    || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion
    || content.status !== 'published' || !content.assessmentRubricSnapshot || opportunity.phase !== 'scored_pass' || opportunity.purpose.kind !== attempt.kind
    || opportunity.scoringJobId !== execution.jobId || execution.committedAt !== attempt.scoreCommittedAt
    || execution.committedAt === undefined || execution.responseDigest !== response.payloadDigest
    || execution.assessmentOpportunityId !== opportunity._id || execution.verdict?.scorePercent !== attempt.serverScorePercent
    || canonicalPrivacyJson(opportunity.contextPins) !== canonicalPrivacyJson(pins)) return false

  const job = await ctx.db.get(execution.jobId)
  if (!job || job.status !== 'succeeded' || job.type !== 'sealed_response_scoring'
    || job.assessmentOpportunityId !== opportunity._id || job.submissionId !== response._id
    || job.learningVoidId !== response.learningVoidId || job.requestFingerprint !== response.payloadDigest) return false
  for (const row of [content, opportunity, response, execution, job]) {
    if (row.userId !== attempt.userId || row.blueprintRevisionId !== attempt.blueprintRevisionId
      || !sameStoredTeachingRef(row.teachingExecutionRef, attempt.teachingExecutionRef)) return false
  }
  if (content.objectiveId !== attempt.objectiveId) return false
  for (const row of [opportunity, execution]) {
    if (row.authoritativeAttemptId !== attempt._id || row.submissionId !== response._id
      || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
      || row.objectiveId !== attempt.objectiveId || row.learningVoidId !== response.learningVoidId
      || row.blueprintRecordRevision !== response.blueprintRecordRevision || row.depth !== response.depth
      || row.assessmentContractVersion !== contract.version || row.assessmentContractDigest !== response.assessmentContractDigest) return false
  }
  const binding = response.scoringBinding
  if ([attempt, opportunity, execution].some(row => canonicalPrivacyJson(row.assessmentPins) !== canonicalPrivacyJson(response.assessmentPins))
    || [attempt, opportunity, execution, job].some(row => canonicalPrivacyJson(row.scoringBinding) !== canonicalPrivacyJson(binding))) return false

  try {
    const rubric = validateLearnV2AssessmentContractV2(JSON.parse(content.assessmentRubricSnapshot), 'readiness')
    if (canonicalPrivacyJson(rubric) !== canonicalPrivacyJson(contract)) return false
    const { authoritativeAttemptId: _attempt, committedAt: _committed, ...receipt } = receiptFields(execution)
    if (!receipt.verdict || !attempt.criterionResultsJson || receipt.observedIdentity.status !== 'verified'
      || attempt.requestedScorerModel !== binding.requestedModel || attempt.returnedScorerModel !== receipt.observedIdentity.returnedScorerModel
      || receipt.verdict.verdictDigest !== await privacyDigest({
        criterionResults: receipt.verdict.criterionResults, misconceptionTags: receipt.verdict.misconceptionTags,
      })
      || canonicalPrivacyJson(JSON.parse(attempt.criterionResultsJson)) !== canonicalPrivacyJson(receipt.verdict.criterionResults)
      || !evaluateLearnV2AssessmentV2Pass({
        contract: rubric, scorePercent: receipt.verdict.scorePercent, criterionResults: receipt.verdict.criterionResults,
      }).passed) return false

    if (binding.scorerVersion === OPEN_WEIGHT_R5_SCORER_VERSION) {
      if (job.scorerEpoch !== OPEN_WEIGHT_R5_SCORER_EPOCH || job.scorerVersion !== binding.scorerVersion
        || !job.providerModel || !job.providerGuardModel || execution.scorerEpoch !== job.scorerEpoch
        || execution.scorerPrimaryModel !== job.providerModel || execution.scorerGuardModel !== job.providerGuardModel
        || attempt.scorerEpoch !== job.scorerEpoch || attempt.scorerModel !== job.providerModel
        || attempt.scorerGuardModel !== job.providerGuardModel || execution.allEssentialCriteriaMet !== true
        || !execution.guardResponseId?.trim() || attempt.guardResponseId !== execution.guardResponseId
        || job.guardResponseId !== execution.guardResponseId || job.providerResponseId !== receipt.observedIdentity.generationId
        || execution.guardResponseId === receipt.observedIdentity.generationId
        || attempt.scorerTieBreakerModel !== execution.scorerTieBreakerModel
        || attempt.tieBreakerResponseId !== execution.tieBreakerResponseId || job.tieBreakerResponseId !== execution.tieBreakerResponseId) return false
      if ((execution.scorerTieBreakerModel !== undefined || execution.tieBreakerResponseId !== undefined)
        && (!execution.tieBreakerResponseId?.trim() || !execution.scorerTieBreakerModel
          || execution.scorerTieBreakerModel !== job.providerTieBreakerModel
          || execution.tieBreakerResponseId === execution.guardResponseId
          || execution.tieBreakerResponseId === receipt.observedIdentity.generationId)) return false
      const sealed = await sealOpenWeightR5ScorerConfigurationForPair({
        epoch: job.scorerEpoch, scorerVersion: binding.scorerVersion, primaryModel: job.providerModel,
        guardModel: job.providerGuardModel, tieBreakerModel: job.providerTieBreakerModel ?? null,
      })
      return !!sealed && canonicalPrivacyJson(sealed.binding) === canonicalPrivacyJson(binding)
        && canonicalPrivacyJson(sealed.frozenConfiguration) === canonicalPrivacyJson(receipt.frozenConfiguration)
        && isLearnScoringReceiptCommittable(receipt, sealed.identityPolicy)
    }
    const { registry } = await getLearnMeasurementScorer(binding)
    await registry.verifySaved({ binding, frozenConfiguration: receipt.frozenConfiguration })
    return isLearnScoringReceiptCommittable(receipt, registry.identityPolicy)
  }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError
      || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError) return false
    throw error
  }
}
