import { z } from 'zod'
import { LEARN_V2_MASTERY_THRESHOLD } from '../../shared/learn-v2-mastery'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import { evaluateLearnV2AssessmentV2Pass, validateLearnV2AssessmentContractV2 } from '../../shared/learn-v2-blueprint'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import {
  LEARN_V2_ADMISSION_AUTHORITY_BLOCK_REASONS,
  LEARN_V2_COMPACT_WORKLOAD_BLOCK_REASONS,
  LEARN_V2_PREREQUISITE_LIMITS,
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
  LEARN_V2_READINESS_SNAPSHOT_VERSION,
  LEARN_V2_STALE_BRIEF_BLOCK_REASONS,
  evaluatePrerequisiteReadiness,
  learnAdmissionAuthorityBlockedSchema,
  learnCompactWorkloadBlockedSchema,
  learnStaleBriefBlockedSchema,
  type LearnAdmissionAuthorityBlockReason,
  type LearnCompactWorkloadBlockReason,
  type LearnPrerequisiteReadinessInput,
  type LearnPrerequisiteReadinessResult,
  type LearnReadinessAncestorProof,
  type LearnSessionAdmissionBlock,
  type LearnStaleBriefBlockReason,
} from '../../shared/learn-v2-prerequisites'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { registerSessionAdmittedProtectedWork } from './learnV2ApplicationAuthority'
import { documentHasCurrentRevision, documentMatchesSnapshot } from './learnV2BackingSource'
import { requireActiveBlueprint } from './learnV2BlueprintAuthority'
import { readLearnV2ContentEvidenceSources } from './learnV2ContentEvidenceReady'
import { readLearnSessionPlanAuthority } from './learnV2FixedChecks'
import {
  assertLearnerBriefCurrent,
  computeScopedHistoryWatermarkForOwner,
  readAuthorizedObjectiveSourcesForOwner,
  readBriefCalibrationWorkloadForOwner,
} from './learnV2LearnerBrief'
import {
  getScopedMasteryRecord,
  readScopedCalibrationRevocationState,
  readScopedMasteryReadinessRecord,
} from './learnV2MasteryScope'
import {
  getMasteryLadderStateForScope,
  isPhaseEMasteryLadderEpochRef,
} from './learnV2MasteryLadder'
import { hasStoredPilotScope, isRetiringPilot, withStoredPilotMembership } from './learnV2PilotBoundary'
import { canonicalPrivacyJson, privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { getLearnMeasurementScorer, receiptFields } from './learnV2MeasurementScoring'
import { isLearnScoringReceiptCommittable } from '../../shared/learn-v2-measurement'
import { LearnInputValidationError, LearnScoringProtocolError } from '../../shared/learn-v2-errors'
import {
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
  sealOpenWeightR5ScorerConfigurationForPair,
} from '../../server/utils/learn-open-weight-scorer'
import { recordReadinessAdmissionSnapshot } from './learnV2RevisionReplacement'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'

type DatabaseCtx = MutationCtx | QueryCtx

type EvidenceAvailability =
  | 'available'
  | 'unavailable'
  | 'purged'
  | 'tombstoned'
  | 'conflicting'
  | 'access_lost'

const COMPACT_WORKLOAD_REASON_SET = new Set<string>(LEARN_V2_COMPACT_WORKLOAD_BLOCK_REASONS)
const STALE_BRIEF_REASON_SET = new Set<string>(LEARN_V2_STALE_BRIEF_BLOCK_REASONS)
const AUTHORITY_REASON_SET = new Set<string>(LEARN_V2_ADMISSION_AUTHORITY_BLOCK_REASONS)

const contentRevisionPinSchema = z.strictObject({
  claimId: z.string().min(1),
  supportId: z.string().min(1),
  sourceExcerptId: z.string().min(1),
  sourceSnapshotId: z.string().min(1),
  sourceRevisionNumber: z.number().int().min(1),
  sourceRecordRevision: z.number().int().min(1),
  sourceRevision: z.string().nullable(),
  excerptLocator: z.string(),
  verifierVersion: z.string().min(1),
})

const MAX_CONTENT_REVISION_PINS = LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof
  * LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim

function binaryCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function sameOptionalTeachingRef(
  left: LearnTeachingExecutionRef | undefined,
  right: LearnTeachingExecutionRef | undefined,
): boolean {
  if (!left && !right) return true
  if (!left || !right) return false
  return left.version === right.version
    && left.kind === right.kind
    && left.epochId === right.epochId
    && left.digest === right.digest
}

export function isMeasurementOnlyPurpose(purpose: string | undefined): boolean {
  return purpose === 'measurement_cold'
    || purpose === 'measurement_delayed'
    || purpose === 'calibration'
}

export function isMeasurementOnlySession(
  session: Pick<Doc<'studySessions'>, 'assessmentPurpose'>,
): boolean {
  return isMeasurementOnlyPurpose(session.assessmentPurpose)
}

function parseRubricObject(value: unknown, allowAssessmentV2 = false): { version: string, passingScorePercent: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (allowAssessmentV2 && record.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
    try {
      const validated = validateLearnV2AssessmentContractV2(value, 'readiness')
      return {
        version: validated.version,
        passingScorePercent: validated.passingScorePercent,
      }
    }
    catch {
      return null
    }
  }
  if (record.version !== 'learn-v2.assessment.v1') return null
  if (
    typeof record.passingScorePercent !== 'number'
    || !Number.isSafeInteger(record.passingScorePercent)
    || record.passingScorePercent < 1
    || record.passingScorePercent > 100
  ) {
    return null
  }
  return {
    version: record.version,
    passingScorePercent: record.passingScorePercent,
  }
}

function parseRubricSnapshotJson(raw: string | undefined, allowAssessmentV2 = false): {
  parsed: unknown
  version: string
  passingScorePercent: number
} | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const validated = parseRubricObject(parsed, allowAssessmentV2)
    if (!validated) return null
    return { parsed, ...validated }
  }
  catch {
    return null
  }
}

// Sealed session attempts carry pins, not a copy of the rubric. Verify the committed
// receipt against its original binding, independently of today's routing switches.
async function verifiedV2ApplicationPass(
  ctx: DatabaseCtx,
  objective: Doc<'learnObjectives'> | undefined,
  attempt: Doc<'masteryAttempts'>,
  response: Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }> | null,
): Promise<boolean> {
  const contract = objective?.assessmentContract
  if (!contract || typeof contract === 'string' || contract.version !== LEARN_V2_ASSESSMENT_V2_VERSION
    || !response || !('assessmentOpportunityId' in response) || response.contextPins.kind !== 'session'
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
  const [content, opportunity, execution] = await Promise.all([
    ctx.db.get(pins.sessionContentId), ctx.db.get(response.assessmentOpportunityId), ctx.db.get(attempt.scoringExecutionId),
  ])
  if (!content || !opportunity || !execution || content.contentVersion !== 'learn-v2.session-content.v2'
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
      || !sameOptionalTeachingRef(row.teachingExecutionRef, attempt.teachingExecutionRef)) return false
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

function buildAuthorityBlock(
  studySessionId: Id<'studySessions'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  reasons: readonly LearnAdmissionAuthorityBlockReason[],
): LearnSessionAdmissionBlock {
  const deduped = [...new Set(reasons.filter(code => AUTHORITY_REASON_SET.has(code)))].sort(binaryCompare) as LearnAdmissionAuthorityBlockReason[]
  return learnAdmissionAuthorityBlockedSchema.parse({
    status: 'blocked',
    code: 'admission_authority_invalid',
    predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    studySessionId,
    blueprintRevisionId,
    blockingPrerequisites: [],
    authorityReasonCodes: deduped.length > 0 ? deduped.slice(0, 16) : ['content_unpinned'],
    canRetryGeneration: false,
  })
}

function buildCompactWorkloadBlock(
  studySessionId: Id<'studySessions'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  reasons: readonly string[],
): LearnSessionAdmissionBlock {
  const mapped = [...new Set(reasons.filter(code => COMPACT_WORKLOAD_REASON_SET.has(code)))]
    .sort(binaryCompare) as LearnCompactWorkloadBlockReason[]
  return learnCompactWorkloadBlockedSchema.parse({
    status: 'blocked',
    code: 'compact_workload_invalid',
    predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    studySessionId,
    blueprintRevisionId,
    blockingPrerequisites: [],
    reasonCodes: mapped.length > 0 ? mapped.slice(0, 16) : ['compact_workload_not_qualified'],
    canRetryGeneration: false,
  })
}

function buildStaleBriefBlock(
  studySessionId: Id<'studySessions'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  reasons: readonly string[],
): LearnSessionAdmissionBlock {
  const mapped = [...new Set(reasons.filter(code => STALE_BRIEF_REASON_SET.has(code)))]
    .sort(binaryCompare) as LearnStaleBriefBlockReason[]
  return learnStaleBriefBlockedSchema.parse({
    status: 'blocked',
    code: 'stale_brief_input',
    predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    studySessionId,
    blueprintRevisionId,
    blockingPrerequisites: [],
    staleReasonCodes: mapped.length > 0 ? mapped.slice(0, 16) : ['authority_changed'],
    canRetryGeneration: false,
  })
}

function worstAvailability(current: EvidenceAvailability, next: EvidenceAvailability): EvidenceAvailability {
  if (current === 'available') return next
  if (next === 'available') return current
  const priority: Record<EvidenceAvailability, number> = {
    available: 0,
    purged: 5,
    tombstoned: 4,
    conflicting: 3,
    access_lost: 2,
    unavailable: 1,
  }
  return priority[next] > priority[current] ? next : current
}

type ReadMemo = {
  sources: Map<Id<'learnSourceSnapshots'>, Doc<'learnSourceSnapshots'> | null>
  identities: Map<Id<'learnSourceIdentities'>, Doc<'learnSourceIdentities'> | null>
  excerpts: Map<Id<'learnSourceExcerpts'>, Doc<'learnSourceExcerpts'> | null>
  documents: Map<Id<'documents'>, Doc<'documents'> | null>
  liveFolders: Map<Id<'folders'>, boolean>
  sourceBodies: Map<Id<'learnSourceSnapshots'>, boolean>
  sourceAvailability: Map<Id<'learnSourceSnapshots'>, EvidenceAvailability>
}

function createReadMemo(): ReadMemo {
  return {
    sources: new Map(),
    identities: new Map(),
    excerpts: new Map(),
    documents: new Map(),
    liveFolders: new Map(),
    sourceBodies: new Map(),
    sourceAvailability: new Map(),
  }
}

async function getCachedSource(ctx: DatabaseCtx, memo: ReadMemo, id: Id<'learnSourceSnapshots'>) {
  if (!memo.sources.has(id)) {
    memo.sources.set(id, await ctx.db.get(id))
  }
  return memo.sources.get(id) ?? null
}

async function getCachedIdentity(ctx: DatabaseCtx, memo: ReadMemo, id: Id<'learnSourceIdentities'>) {
  if (!memo.identities.has(id)) {
    memo.identities.set(id, await ctx.db.get(id))
  }
  return memo.identities.get(id) ?? null
}

async function getCachedExcerpt(ctx: DatabaseCtx, memo: ReadMemo, id: Id<'learnSourceExcerpts'>) {
  if (!memo.excerpts.has(id)) {
    memo.excerpts.set(id, await ctx.db.get(id))
  }
  return memo.excerpts.get(id) ?? null
}

async function getCachedDocument(ctx: DatabaseCtx, memo: ReadMemo, id: Id<'documents'>) {
  if (!memo.documents.has(id)) {
    memo.documents.set(id, await ctx.db.get(id))
  }
  return memo.documents.get(id) ?? null
}

async function isCachedFolderLive(ctx: DatabaseCtx, memo: ReadMemo, userId: string, folderId: Id<'folders'>) {
  if (!memo.liveFolders.has(folderId)) {
    memo.liveFolders.set(folderId, Boolean(await getLiveFolder(ctx, userId, folderId)))
  }
  return memo.liveFolders.get(folderId) === true
}

async function isCachedSourceBodyAvailable(
  ctx: DatabaseCtx,
  memo: ReadMemo,
  userId: string,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
) {
  if (!memo.sourceBodies.has(sourceSnapshotId)) {
    memo.sourceBodies.set(sourceSnapshotId, await sourceBodyAvailable(ctx, userId, sourceSnapshotId))
  }
  return memo.sourceBodies.get(sourceSnapshotId) === true
}

async function inspectLiveSourceSnapshot(
  ctx: DatabaseCtx,
  memo: ReadMemo,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
): Promise<{ availability: EvidenceAvailability, source: Doc<'learnSourceSnapshots'> | null, identity: Doc<'learnSourceIdentities'> | null }> {
  const source = await getCachedSource(ctx, memo, sourceSnapshotId)
  if (!source || source.userId !== userId || source.learningVoidId !== learningVoidId) {
    memo.sourceAvailability.set(sourceSnapshotId, 'unavailable')
    return { availability: 'unavailable', source: null, identity: null }
  }
  const cached = memo.sourceAvailability.get(sourceSnapshotId)
  if (cached !== undefined) {
    const identity = await getCachedIdentity(ctx, memo, source.sourceIdentityId)
    return { availability: cached, source, identity }
  }
  if (source.evidencePurgedAt !== undefined) {
    memo.sourceAvailability.set(sourceSnapshotId, 'purged')
    return { availability: 'purged', source, identity: null }
  }
  if (source.conflictStatus !== 'clear') {
    memo.sourceAvailability.set(sourceSnapshotId, 'conflicting')
    return { availability: 'conflicting', source, identity: null }
  }
  const effectiveStatus = source.effectiveStatus ?? source.status
  if (source.status !== 'user_accepted' || effectiveStatus !== 'user_accepted' || source.rightsStatus === 'prohibited') {
    memo.sourceAvailability.set(sourceSnapshotId, 'unavailable')
    return { availability: 'unavailable', source, identity: null }
  }
  const identity = await getCachedIdentity(ctx, memo, source.sourceIdentityId)
  if (!identity || identity.userId !== userId || identity.learningVoidId !== learningVoidId) {
    memo.sourceAvailability.set(sourceSnapshotId, 'unavailable')
    return { availability: 'unavailable', source, identity: null }
  }
  if (identity.tombstonedAt !== undefined) {
    memo.sourceAvailability.set(sourceSnapshotId, 'tombstoned')
    return { availability: 'tombstoned', source, identity }
  }
  if (identity.origin === 'folder_document') {
    if (!identity.folderDocumentId) {
      memo.sourceAvailability.set(sourceSnapshotId, 'access_lost')
      return { availability: 'access_lost', source, identity }
    }
    const document = await getCachedDocument(ctx, memo, identity.folderDocumentId)
    const folderLive = document ? await isCachedFolderLive(ctx, memo, userId, document.folderId) : false
    if (
      !document
      || document.userId !== userId
      || document.status !== 'success'
      || !documentMatchesSnapshot(document, source)
      || !folderLive
    ) {
      memo.sourceAvailability.set(sourceSnapshotId, 'access_lost')
      return { availability: 'access_lost', source, identity }
    }
  }
  else if (identity.folderDocumentId) {
    const document = await getCachedDocument(ctx, memo, identity.folderDocumentId)
    const folderLive = document ? await isCachedFolderLive(ctx, memo, userId, document.folderId) : false
    if (
      !document
      || document.userId !== userId
      || document.status !== 'success'
      || !documentMatchesSnapshot(document, source)
      || !folderLive
    ) {
      memo.sourceAvailability.set(sourceSnapshotId, 'access_lost')
      return { availability: 'access_lost', source, identity }
    }
  }
  const bodyLive = await isCachedSourceBodyAvailable(ctx, memo, userId, sourceSnapshotId)
  if (!bodyLive) {
    memo.sourceAvailability.set(sourceSnapshotId, 'access_lost')
    return { availability: 'access_lost', source, identity }
  }
  memo.sourceAvailability.set(sourceSnapshotId, 'available')
  return { availability: 'available', source, identity }
}

function isExcerptLiveForSource(
  excerpt: Doc<'learnSourceExcerpts'>,
  source: Doc<'learnSourceSnapshots'>,
  identity: Doc<'learnSourceIdentities'>,
): boolean {
  if (excerpt.evidencePurgedAt !== undefined || excerpt.rightsStatus === 'prohibited') {
    return false
  }
  const storedEvidence = source.rightsStatus === 'permitted'
    && excerpt.rightsStatus === 'permitted'
    && Boolean(excerpt.excerpt?.trim())
  const folderLocator = identity.origin === 'folder_document'
    && Boolean(identity.folderDocumentId)
    && typeof source.contentHash === 'string' && source.contentHash.trim().length > 0
    && typeof source.sourceRevision === 'string' && source.sourceRevision.trim().length > 0
  return storedEvidence || folderLocator
}

type ProofEvidenceInspection = {
  acceptedT0: boolean
  contentEvidenceReady: boolean
  evidenceAvailability: EvidenceAvailability
  claimCount: number
  maxSupportsPerClaim: number
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}

function parseSourceSnapshotIdsArray(
  ctx: DatabaseCtx,
  rawJson: string,
): { status: 'ok', ids: Id<'learnSourceSnapshots'>[] } | { status: 'overflow', sampleIds: Id<'learnSourceSnapshots'>[] } | { status: 'invalid' } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  }
  catch {
    return { status: 'invalid' }
  }
  if (!Array.isArray(parsed)) return { status: 'invalid' }
  const normalized: Id<'learnSourceSnapshots'>[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'string') return { status: 'invalid' }
    const id = ctx.db.normalizeId('learnSourceSnapshots', entry)
    if (!id) return { status: 'invalid' }
    normalized.push(id)
    if (normalized.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
      return { status: 'overflow', sampleIds: normalized }
    }
  }
  return { status: 'ok', ids: normalized }
}

async function inspectPinnedSessionContentEvidence(
  ctx: DatabaseCtx,
  memo: ReadMemo,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  sessionContentId: Id<'sessionContent'>,
  expectedContentRevision: number | undefined,
): Promise<{
  ok: boolean
  overflow: boolean
  availability: EvidenceAvailability
  claimCount: number
  maxSupportsPerClaim: number
  sourceSnapshotIds: Set<Id<'learnSourceSnapshots'>>
}> {
  const content = await ctx.db.get(sessionContentId)
  if (
    !content
    || content.userId !== userId
    || content.status !== 'published'
    || (content.blueprintRevisionId !== undefined && content.blueprintRevisionId !== blueprintRevisionId)
    || (content.objectiveId !== undefined && content.objectiveId !== objectiveId)
    || (expectedContentRevision !== undefined && content.revision !== expectedContentRevision)
  ) {
    return {
      ok: false,
      overflow: false,
      availability: 'unavailable',
      claimCount: 0,
      maxSupportsPerClaim: 0,
      sourceSnapshotIds: new Set(),
    }
  }

  const claims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof + 1)

  if (claims.length > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof) {
    return {
      ok: false,
      overflow: true,
      availability: 'unavailable',
      claimCount: claims.length,
      maxSupportsPerClaim: 0,
      sourceSnapshotIds: new Set(),
    }
  }
  if (claims.length === 0) {
    return {
      ok: false,
      overflow: false,
      availability: 'unavailable',
      claimCount: 0,
      maxSupportsPerClaim: 0,
      sourceSnapshotIds: new Set(),
    }
  }

  let maxSupportsPerClaim = 0
  let availability: EvidenceAvailability = 'available'
  const sourceSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()

  for (const claim of claims) {
    if (claim.userId !== userId || claim.sessionContentId !== content._id) {
      availability = worstAvailability(availability, 'unavailable')
      continue
    }
    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim + 1)

    if (supports.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim) {
      return {
        ok: false,
        overflow: true,
        availability: 'unavailable',
        claimCount: claims.length,
        maxSupportsPerClaim: supports.length,
        sourceSnapshotIds,
      }
    }
    if (supports.length === 0) {
      availability = worstAvailability(availability, 'unavailable')
      continue
    }
    if (supports.length > maxSupportsPerClaim) {
      maxSupportsPerClaim = supports.length
    }

    for (const support of supports) {
      if (
        support.userId !== userId
        || support.sessionContentClaimId !== claim._id
        || support.entailment !== 'entailed'
        || support.conflictStatus !== 'clear'
        || support.evidenceStatus !== 'evidence_available'
        || !support.verifierVersion?.trim()
        || (support.confidence ?? 0) < 0.8
      ) {
        availability = worstAvailability(
          availability,
          support.conflictStatus !== 'clear' ? 'conflicting' : 'unavailable',
        )
        continue
      }
      const excerpt = await getCachedExcerpt(ctx, memo, support.sourceExcerptId)
      const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
      if (
        !excerpt
        || excerpt.userId !== userId
        || !sourceId
        || excerpt.sourceSnapshotId !== sourceId
        || (support.sourceSnapshotId !== undefined && support.sourceSnapshotId !== sourceId)
      ) {
        availability = worstAvailability(availability, 'unavailable')
        continue
      }
      if (excerpt.evidencePurgedAt !== undefined) {
        availability = worstAvailability(availability, 'purged')
        continue
      }
      sourceSnapshotIds.add(sourceId)
      if (sourceSnapshotIds.size > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
        return {
          ok: false,
          overflow: true,
          availability: 'unavailable',
          claimCount: claims.length,
          maxSupportsPerClaim,
          sourceSnapshotIds,
        }
      }
      const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, sourceId)
      if (live.availability !== 'available' || !live.source || !live.identity) {
        availability = worstAvailability(availability, live.availability)
        continue
      }
      if (!isExcerptLiveForSource(excerpt, live.source, live.identity)) {
        availability = worstAvailability(availability, 'unavailable')
      }
    }
  }

  return {
    ok: availability === 'available' && sourceSnapshotIds.size > 0,
    overflow: false,
    availability: sourceSnapshotIds.size > 0 ? availability : 'unavailable',
    claimCount: claims.length,
    maxSupportsPerClaim,
    sourceSnapshotIds,
  }
}

type PinnedMeasurementItemRef = {
  itemId: Id<'learnMeasurementItems'>
  itemRevision: number
  scoringSpecId: Id<'learnMeasurementScoringSpecs'>
  scoringSpecRevision: number
  promptDigest: string
  scoringSpecDigest: string
  supportManifestDigest: string
}

function sameMeasurementItemPins(
  left: PinnedMeasurementItemRef,
  right: PinnedMeasurementItemRef,
): boolean {
  return left.itemId === right.itemId
    && left.itemRevision === right.itemRevision
    && left.scoringSpecId === right.scoringSpecId
    && left.scoringSpecRevision === right.scoringSpecRevision
    && left.promptDigest === right.promptDigest
    && left.scoringSpecDigest === right.scoringSpecDigest
    && left.supportManifestDigest === right.supportManifestDigest
}

async function inspectPinnedMeasurementItemEvidence(
  ctx: DatabaseCtx,
  memo: ReadMemo,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  itemPins: PinnedMeasurementItemRef,
): Promise<{
  ok: boolean
  overflow: boolean
  availability: EvidenceAvailability
  claimCount: number
  maxSupportsPerClaim: number
  sourceSnapshotIds: Set<Id<'learnSourceSnapshots'>>
}> {
  const [item, spec] = await Promise.all([
    ctx.db.get(itemPins.itemId),
    ctx.db.get(itemPins.scoringSpecId),
  ])
  if (
    !item
    || item.userId !== userId
    || item.learningVoidId !== learningVoidId
    || item.blueprintRevisionId !== blueprintRevisionId
    || item.objectiveId !== objectiveId
    || item.revision !== itemPins.itemRevision
    || item.scoringSpecId !== itemPins.scoringSpecId
    || item.scoringSpecRevision !== itemPins.scoringSpecRevision
    || item.promptDigest !== itemPins.promptDigest
    || item.scoringSpecDigest !== itemPins.scoringSpecDigest
    || item.supportManifestDigest !== itemPins.supportManifestDigest
    || item.evidenceStatus !== 'available'
    || item.invalidatedAt !== undefined
    || !spec
    || spec.userId !== userId
    || spec.learningVoidId !== learningVoidId
    || spec.blueprintRevisionId !== blueprintRevisionId
    || spec.objectiveId !== objectiveId
    || spec.itemId !== item._id
    || spec.revision !== itemPins.scoringSpecRevision
    || spec.digest !== itemPins.scoringSpecDigest
    || spec.evidenceStatus !== 'available'
    || spec.invalidatedAt !== undefined
  ) {
    return {
      ok: false,
      overflow: false,
      availability: 'unavailable',
      claimCount: 0,
      maxSupportsPerClaim: 0,
      sourceSnapshotIds: new Set(),
    }
  }

  const claims = await ctx.db.query('learnMeasurementClaims')
    .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id))
    .take(LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof + 1)

  if (claims.length > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof) {
    return {
      ok: false,
      overflow: true,
      availability: 'unavailable',
      claimCount: claims.length,
      maxSupportsPerClaim: 0,
      sourceSnapshotIds: new Set(),
    }
  }
  if (claims.length === 0) {
    return {
      ok: false,
      overflow: false,
      availability: 'unavailable',
      claimCount: 0,
      maxSupportsPerClaim: 0,
      sourceSnapshotIds: new Set(),
    }
  }

  let maxSupportsPerClaim = 0
  let availability: EvidenceAvailability = 'available'
  const sourceSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()

  for (const claim of claims) {
    if (
      claim.userId !== userId
      || claim.itemId !== item._id
      || claim.scoringSpecId !== spec._id
      || claim.learningVoidId !== learningVoidId
      || claim.blueprintRevisionId !== blueprintRevisionId
      || claim.objectiveId !== objectiveId
      || claim.evidenceStatus !== 'available'
      || claim.invalidatedAt !== undefined
    ) {
      availability = worstAvailability(availability, 'unavailable')
      continue
    }

    const supports = await ctx.db.query('learnMeasurementSupports')
      .withIndex('by_userId_and_claimId', q => q.eq('userId', userId).eq('claimId', claim._id))
      .take(LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim + 1)

    if (supports.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim) {
      return {
        ok: false,
        overflow: true,
        availability: 'unavailable',
        claimCount: claims.length,
        maxSupportsPerClaim: supports.length,
        sourceSnapshotIds,
      }
    }
    if (supports.length === 0) {
      availability = worstAvailability(availability, 'unavailable')
      continue
    }
    if (supports.length > maxSupportsPerClaim) {
      maxSupportsPerClaim = supports.length
    }

    for (const support of supports) {
      if (
        support.userId !== userId
        || support.claimId !== claim._id
        || support.itemId !== item._id
        || support.scoringSpecId !== spec._id
        || support.learningVoidId !== learningVoidId
        || support.blueprintRevisionId !== blueprintRevisionId
        || support.objectiveId !== objectiveId
        || support.evidenceStatus !== 'available'
        || support.invalidatedAt !== undefined
        || support.entailment !== 'entailed'
        || support.conflictStatus !== 'none'
        || support.rightsStatus !== 'permitted'
        || support.accessStatus !== 'available'
        || !support.verifierVersion.trim()
      ) {
        availability = worstAvailability(availability, 'unavailable')
        continue
      }

      const excerpt = await getCachedExcerpt(ctx, memo, support.sourceExcerptId)
      if (!excerpt || excerpt.userId !== userId || excerpt.sourceSnapshotId !== support.sourceSnapshotId) {
        availability = worstAvailability(availability, 'unavailable')
        continue
      }
      if (excerpt.evidencePurgedAt !== undefined) {
        availability = worstAvailability(availability, 'purged')
        continue
      }

      sourceSnapshotIds.add(support.sourceSnapshotId)
      if (sourceSnapshotIds.size > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
        return {
          ok: false,
          overflow: true,
          availability: 'unavailable',
          claimCount: claims.length,
          maxSupportsPerClaim,
          sourceSnapshotIds,
        }
      }

      const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, support.sourceSnapshotId)
      if (live.availability !== 'available' || !live.source || !live.identity) {
        availability = worstAvailability(availability, live.availability)
        continue
      }
      if (
        live.source.revision !== support.sourceSnapshotRevision
        || (live.source.recordRevision ?? 1) !== support.sourceRecordRevision
        || live.source.contentHash !== support.sourceContentHash
        || live.source.sourceRevision !== support.sourceRevision
        || !isExcerptLiveForSource(excerpt, live.source, live.identity)
      ) {
        availability = worstAvailability(availability, 'unavailable')
      }
    }
  }

  return {
    ok: availability === 'available' && sourceSnapshotIds.size > 0,
    overflow: false,
    availability: sourceSnapshotIds.size > 0 ? availability : 'unavailable',
    claimCount: claims.length,
    maxSupportsPerClaim,
    sourceSnapshotIds,
  }
}

async function inspectProofEvidence(
  ctx: DatabaseCtx,
  memo: ReadMemo,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  attempt: Doc<'masteryAttempts'>,
  response: Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }> | null,
): Promise<ProofEvidenceInspection> {
  let availability: EvidenceAvailability = 'available'
  let claimCount = 0
  let maxSupportsPerClaim = 0
  const combinedSourceIds = new Set<Id<'learnSourceSnapshots'>>()
  let hasAnyEvidencePin = false

  // 1. Validate exact contentRevisionPinsJson when present (legacy & scored session-content pins).
  const pinSourceIds = new Set<Id<'learnSourceSnapshots'>>()
  if (attempt.contentRevisionPinsJson !== undefined) {
    hasAnyEvidencePin = true
    let rawPins: unknown
    try {
      rawPins = JSON.parse(attempt.contentRevisionPinsJson)
    }
    catch {
      return {
        acceptedT0: false,
        contentEvidenceReady: false,
        evidenceAvailability: 'unavailable',
        claimCount: 0,
        maxSupportsPerClaim: 0,
        sourceSnapshotIds: [],
      }
    }
    if (!Array.isArray(rawPins) || rawPins.length === 0) {
      return {
        acceptedT0: false,
        contentEvidenceReady: false,
        evidenceAvailability: 'unavailable',
        claimCount: 0,
        maxSupportsPerClaim: 0,
        sourceSnapshotIds: [],
      }
    }
    if (rawPins.length > MAX_CONTENT_REVISION_PINS) {
      return {
        acceptedT0: false,
        contentEvidenceReady: false,
        evidenceAvailability: 'unavailable',
        claimCount: LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof + 1,
        maxSupportsPerClaim: LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim + 1,
        sourceSnapshotIds: [],
      }
    }

    const parsedPins: Array<z.infer<typeof contentRevisionPinSchema>> = []
    const supportsByClaim = new Map<string, Set<string>>()
    const rawUniqueSources: Id<'learnSourceSnapshots'>[] = []
    const seenRawSources = new Set<string>()
    for (const rawPin of rawPins) {
      const checked = contentRevisionPinSchema.safeParse(rawPin)
      if (!checked.success) {
        return {
          acceptedT0: false,
          contentEvidenceReady: false,
          evidenceAvailability: 'unavailable',
          claimCount: 0,
          maxSupportsPerClaim: 0,
          sourceSnapshotIds: [],
        }
      }
      parsedPins.push(checked.data)
      const supports = supportsByClaim.get(checked.data.claimId) ?? new Set<string>()
      supports.add(checked.data.supportId)
      supportsByClaim.set(checked.data.claimId, supports)
      const normalizedSourceId = ctx.db.normalizeId('learnSourceSnapshots', checked.data.sourceSnapshotId)
      if (normalizedSourceId && !seenRawSources.has(checked.data.sourceSnapshotId)) {
        seenRawSources.add(checked.data.sourceSnapshotId)
        if (rawUniqueSources.length <= LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
          rawUniqueSources.push(normalizedSourceId)
        }
      }
    }

    claimCount = Math.min(1_000, supportsByClaim.size)
    for (const set of supportsByClaim.values()) {
      if (set.size > maxSupportsPerClaim) {
        maxSupportsPerClaim = Math.min(1_000, set.size)
      }
    }

    if (
      claimCount > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof
      || maxSupportsPerClaim > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim
      || rawUniqueSources.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof
    ) {
      return {
        acceptedT0: false,
        contentEvidenceReady: false,
        evidenceAvailability: 'unavailable',
        claimCount,
        maxSupportsPerClaim,
        sourceSnapshotIds: rawUniqueSources,
      }
    }

    // Verify exact pinned sessionContent if linked on the attempt.
    let pinnedContent: Doc<'sessionContent'> | null = null
    if (attempt.sessionContentId !== undefined) {
      pinnedContent = await ctx.db.get(attempt.sessionContentId)
      if (
        !pinnedContent
        || pinnedContent.userId !== userId
        || pinnedContent.status !== 'published'
        || (pinnedContent.blueprintRevisionId !== undefined && pinnedContent.blueprintRevisionId !== blueprintRevisionId)
        || (pinnedContent.objectiveId !== undefined && pinnedContent.objectiveId !== objectiveId)
        || (attempt.contentRevision !== undefined && pinnedContent.revision !== attempt.contentRevision)
      ) {
        availability = worstAvailability(availability, 'unavailable')
      }
    }

    const claimCache = new Map<Id<'sessionContentClaims'>, Doc<'sessionContentClaims'> | null>()
    for (const pin of parsedPins) {
      const claimId = ctx.db.normalizeId('sessionContentClaims', pin.claimId)
      const supportId = ctx.db.normalizeId('learnClaimSupports', pin.supportId)
      const excerptId = ctx.db.normalizeId('learnSourceExcerpts', pin.sourceExcerptId)
      const sourceId = ctx.db.normalizeId('learnSourceSnapshots', pin.sourceSnapshotId)
      if (!claimId || !supportId || !excerptId || !sourceId) {
        availability = worstAvailability(availability, 'unavailable')
        continue
      }
      pinSourceIds.add(sourceId)
      combinedSourceIds.add(sourceId)

      let claim = claimCache.get(claimId)
      if (claim === undefined) {
        claim = await ctx.db.get(claimId)
        claimCache.set(claimId, claim)
      }
      const support = await ctx.db.get(supportId)
      const excerpt = await getCachedExcerpt(ctx, memo, excerptId)
      if (
        !claim
        || claim.userId !== userId
        || (pinnedContent && claim.sessionContentId !== pinnedContent._id)
        || !support
        || support.userId !== userId
        || support.sessionContentClaimId !== claim._id
        || support.sourceExcerptId !== excerptId
        || (support.sourceSnapshotId !== undefined && support.sourceSnapshotId !== sourceId)
        || support.entailment !== 'entailed'
        || support.conflictStatus !== 'clear'
        || support.evidenceStatus !== 'evidence_available'
        || support.verifierVersion !== pin.verifierVersion
        || (support.confidence ?? 0) < 0.8
        || !excerpt
        || excerpt.userId !== userId
        || excerpt.sourceSnapshotId !== sourceId
        || excerpt.locator !== pin.excerptLocator
      ) {
        availability = worstAvailability(
          availability,
          support?.conflictStatus && support.conflictStatus !== 'clear'
            ? 'conflicting'
            : excerpt?.evidencePurgedAt !== undefined
              ? 'purged'
              : 'unavailable',
        )
        continue
      }
      if (excerpt.evidencePurgedAt !== undefined) {
        availability = worstAvailability(availability, 'purged')
        continue
      }

      const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, sourceId)
      if (live.availability !== 'available' || !live.source || !live.identity) {
        availability = worstAvailability(availability, live.availability)
        continue
      }
      if (
        live.source.revision !== pin.sourceRevisionNumber
        || (live.source.recordRevision ?? 1) !== pin.sourceRecordRevision
        || (live.source.sourceRevision ?? null) !== pin.sourceRevision
        || !isExcerptLiveForSource(excerpt, live.source, live.identity)
      ) {
        availability = worstAvailability(availability, 'unavailable')
      }
    }
  }

  // 2. Validate Phase C/D canonical submission evidence links (+ pinned measurement item or sessionContent).
  if (
    attempt.submissionId === undefined
    && (
      attempt.kind === 'measurement_delayed'
      || attempt.kind === 'measurement_cold'
      || attempt.measurementStorage !== undefined
    )
  ) {
    hasAnyEvidencePin = true
    availability = worstAvailability(availability, 'unavailable')
  }

  if (attempt.submissionId !== undefined) {
    hasAnyEvidencePin = true
    if (!response || response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined) {
      availability = worstAvailability(availability, 'unavailable')
    }
    else {
      const linkSnapshotIds = new Set<Id<'learnSourceSnapshots'>>()
      const links = await ctx.db.query('learnResponseEvidenceLinks')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id))
        .take(LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1)

      if (links.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
        const overflowIds: Id<'learnSourceSnapshots'>[] = []
        for (const link of links) {
          if (link.dependency.kind === 'snapshot') {
            overflowIds.push(link.dependency.sourceSnapshotId)
          }
        }
        return {
          acceptedT0: false,
          contentEvidenceReady: false,
          evidenceAvailability: 'unavailable',
          claimCount: Math.max(claimCount, LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof + 1),
          maxSupportsPerClaim,
          sourceSnapshotIds: overflowIds.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1),
        }
      }
      if (links.length === 0) {
        availability = worstAvailability(availability, 'unavailable')
      }
      for (const link of links) {
        if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) {
          availability = worstAvailability(availability, 'unavailable')
          continue
        }
        const dep = link.dependency
        if (dep.kind === 'snapshot') {
          linkSnapshotIds.add(dep.sourceSnapshotId)
          combinedSourceIds.add(dep.sourceSnapshotId)
          const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, dep.sourceSnapshotId)
          if (live.availability !== 'available' || !live.source) {
            availability = worstAvailability(availability, live.availability)
            continue
          }
          if (
            live.source.revision !== dep.sourceSnapshotRevision
            || (live.source.recordRevision ?? 1) !== dep.sourceRecordRevision
          ) {
            availability = worstAvailability(availability, 'unavailable')
          }
        }
        else if (dep.kind === 'document') {
          const doc = await getCachedDocument(ctx, memo, dep.documentId)
          const folderLive = doc ? await isCachedFolderLive(ctx, memo, userId, doc.folderId) : false
          if (
            !doc
            || doc.userId !== userId
            || doc.status !== 'success'
            || !documentHasCurrentRevision(doc, dep.sourceRevision)
            || !folderLive
          ) {
            availability = worstAvailability(availability, 'access_lost')
          }
        }
        else {
          const folderLive = await isCachedFolderLive(ctx, memo, userId, dep.folderId)
          if (!folderLive) {
            availability = worstAvailability(availability, 'access_lost')
          }
        }
      }

      const responseAssessmentPins = 'assessmentPins' in response ? response.assessmentPins : null
      const isMeasurementProof = attempt.kind === 'measurement_delayed'
        || attempt.kind === 'measurement_cold'
        || responseAssessmentPins?.kind === 'measurement'
        || attempt.measurementStorage !== undefined

      if (isMeasurementProof) {
        const responseItemPins = responseAssessmentPins?.kind === 'measurement'
          ? responseAssessmentPins.itemPins
          : null
        const storageItemPins = attempt.measurementStorage?.itemPins ?? null
        const attemptAssessmentItemPins = attempt.assessmentPins?.kind === 'measurement'
          ? attempt.assessmentPins.itemPins
          : null

        if (
          !responseItemPins
          || (storageItemPins !== null && !sameMeasurementItemPins(storageItemPins, responseItemPins))
          || (attempt.assessmentPins !== undefined && (!attemptAssessmentItemPins || !sameMeasurementItemPins(attemptAssessmentItemPins, responseItemPins)))
        ) {
          availability = worstAvailability(availability, 'unavailable')
        }
        else {
          if (attempt.sessionContentId !== undefined) {
            const expectedContentRevision = attempt.contentRevision
              ?? (response.contextPins.kind === 'session' ? response.contextPins.contentRevision : undefined)
            const content = await ctx.db.get(attempt.sessionContentId)
            if (
              !content
              || content.userId !== userId
              || content.status !== 'published'
              || (content.blueprintRevisionId !== undefined && content.blueprintRevisionId !== blueprintRevisionId)
              || (content.objectiveId !== undefined && content.objectiveId !== objectiveId)
              || (expectedContentRevision !== undefined && content.revision !== expectedContentRevision)
            ) {
              availability = worstAvailability(availability, 'unavailable')
            }
          }

          const itemEvidence = await inspectPinnedMeasurementItemEvidence(
            ctx,
            memo,
            userId,
            learningVoidId,
            blueprintRevisionId,
            objectiveId,
            responseItemPins,
          )
          claimCount = Math.max(claimCount, itemEvidence.claimCount)
          maxSupportsPerClaim = Math.max(maxSupportsPerClaim, itemEvidence.maxSupportsPerClaim)
          for (const sourceId of itemEvidence.sourceSnapshotIds) {
            combinedSourceIds.add(sourceId)
          }
          if (itemEvidence.overflow) {
            return {
              acceptedT0: false,
              contentEvidenceReady: false,
              evidenceAvailability: 'unavailable',
              claimCount,
              maxSupportsPerClaim,
              sourceSnapshotIds: [...combinedSourceIds].slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1),
            }
          }
          if (!itemEvidence.ok) {
            availability = worstAvailability(availability, itemEvidence.availability)
          }
          if (
            itemEvidence.sourceSnapshotIds.size === 0
            || itemEvidence.sourceSnapshotIds.size !== linkSnapshotIds.size
            || [...itemEvidence.sourceSnapshotIds].some(id => !linkSnapshotIds.has(id))
          ) {
            availability = worstAvailability(availability, 'unavailable')
          }
        }
      }
      else if (attempt.contentRevisionPinsJson === undefined && attempt.sessionContentId !== undefined) {
        const expectedContentRevision = attempt.contentRevision
          ?? (response.contextPins.kind === 'session' ? response.contextPins.contentRevision : undefined)
        const contentEvidence = await inspectPinnedSessionContentEvidence(
          ctx,
          memo,
          userId,
          learningVoidId,
          blueprintRevisionId,
          objectiveId,
          attempt.sessionContentId,
          expectedContentRevision,
        )
        claimCount = Math.max(claimCount, contentEvidence.claimCount)
        maxSupportsPerClaim = Math.max(maxSupportsPerClaim, contentEvidence.maxSupportsPerClaim)
        for (const sourceId of contentEvidence.sourceSnapshotIds) {
          combinedSourceIds.add(sourceId)
        }
        if (contentEvidence.overflow) {
          return {
            acceptedT0: false,
            contentEvidenceReady: false,
            evidenceAvailability: 'unavailable',
            claimCount,
            maxSupportsPerClaim,
            sourceSnapshotIds: [...combinedSourceIds].slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1),
          }
        }
        if (!contentEvidence.ok) {
          availability = worstAvailability(availability, contentEvidence.availability)
        }
      }
    }
  }

  // 3. Validate sourceSnapshotIdsJson when present.
  if (attempt.sourceSnapshotIdsJson !== undefined) {
    hasAnyEvidencePin = true
    const parsedIds = parseSourceSnapshotIdsArray(ctx, attempt.sourceSnapshotIdsJson)
    if (parsedIds.status === 'overflow') {
      return {
        acceptedT0: false,
        contentEvidenceReady: false,
        evidenceAvailability: 'unavailable',
        claimCount,
        maxSupportsPerClaim,
        sourceSnapshotIds: parsedIds.sampleIds,
      }
    }
    if (parsedIds.status === 'invalid' || parsedIds.ids.length === 0) {
      availability = worstAvailability(availability, 'unavailable')
    }
    else {
      const jsonSet = new Set(parsedIds.ids)
      if (attempt.contentRevisionPinsJson !== undefined) {
        if (
          jsonSet.size !== pinSourceIds.size
          || [...jsonSet].some(id => !pinSourceIds.has(id))
        ) {
          availability = worstAvailability(availability, 'unavailable')
        }
      }
      for (const sourceId of jsonSet) {
        combinedSourceIds.add(sourceId)
        const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, sourceId)
        if (live.availability !== 'available') {
          availability = worstAvailability(availability, live.availability)
        }
      }
      if (
        attempt.contentRevisionPinsJson === undefined
        && attempt.submissionId === undefined
        && attempt.sessionContentId !== undefined
      ) {
        const contentEvidence = await inspectPinnedSessionContentEvidence(
          ctx,
          memo,
          userId,
          learningVoidId,
          blueprintRevisionId,
          objectiveId,
          attempt.sessionContentId,
          attempt.contentRevision,
        )
        claimCount = Math.max(claimCount, contentEvidence.claimCount)
        maxSupportsPerClaim = Math.max(maxSupportsPerClaim, contentEvidence.maxSupportsPerClaim)
        for (const sourceId of contentEvidence.sourceSnapshotIds) {
          combinedSourceIds.add(sourceId)
        }
        if (contentEvidence.overflow) {
          return {
            acceptedT0: false,
            contentEvidenceReady: false,
            evidenceAvailability: 'unavailable',
            claimCount,
            maxSupportsPerClaim,
            sourceSnapshotIds: [...combinedSourceIds].slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1),
          }
        }
        if (!contentEvidence.ok) {
          availability = worstAvailability(availability, contentEvidence.availability)
        }
      }
    }
  }

  if (!hasAnyEvidencePin || combinedSourceIds.size === 0) {
    return {
      acceptedT0: false,
      contentEvidenceReady: false,
      evidenceAvailability: availability === 'available' ? 'unavailable' : availability,
      claimCount,
      maxSupportsPerClaim,
      sourceSnapshotIds: [],
    }
  }

  const sortedSourceIds = [...combinedSourceIds].sort((left, right) => binaryCompare(String(left), String(right)))
  if (sortedSourceIds.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
    return {
      acceptedT0: false,
      contentEvidenceReady: false,
      evidenceAvailability: 'unavailable',
      claimCount,
      maxSupportsPerClaim,
      sourceSnapshotIds: sortedSourceIds.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1),
    }
  }

  const ready = availability === 'available'
  return {
    acceptedT0: ready,
    contentEvidenceReady: ready,
    evidenceAvailability: availability,
    claimCount,
    maxSupportsPerClaim,
    sourceSnapshotIds: sortedSourceIds,
  }
}

function collectTransitiveAncestors(
  primaryObjectiveId: Id<'learnObjectives'>,
  edges: ReadonlyArray<{ objectiveId: Id<'learnObjectives'>, prerequisiteObjectiveId: Id<'learnObjectives'> }>,
): Id<'learnObjectives'>[] {
  const prereqsByObjective = new Map<Id<'learnObjectives'>, Id<'learnObjectives'>[]>()
  for (const edge of edges) {
    const list = prereqsByObjective.get(edge.objectiveId) ?? []
    list.push(edge.prerequisiteObjectiveId)
    prereqsByObjective.set(edge.objectiveId, list)
  }
  const ancestors = new Set<Id<'learnObjectives'>>()
  const queue = [...(prereqsByObjective.get(primaryObjectiveId) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (current === primaryObjectiveId || ancestors.has(current)) continue
    ancestors.add(current)
    for (const parent of prereqsByObjective.get(current) ?? []) {
      if (!ancestors.has(parent)) queue.push(parent)
    }
  }
  return [...ancestors].sort((left, right) => binaryCompare(String(left), String(right)))
}

function computeBlueprintGraphDigest(
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectives: ReadonlyArray<{ objectiveId: Id<'learnObjectives'> }>,
  edges: ReadonlyArray<{ objectiveId: Id<'learnObjectives'>, prerequisiteObjectiveId: Id<'learnObjectives'> }>,
): string {
  return sha256LearnDigest({
    version: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    blueprintRevisionId: String(blueprintRevisionId),
    objectives: objectives.map(entry => String(entry.objectiveId)).sort(binaryCompare),
    edges: edges.map(entry => `${String(entry.objectiveId)}->${String(entry.prerequisiteObjectiveId)}`).sort(binaryCompare),
  })
}

export async function readSessionPrerequisiteReadiness(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    studySessionId: Id<'studySessions'>
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    primaryObjectiveId: Id<'learnObjectives'>
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
    now?: number
  },
): Promise<{
  readiness: LearnPrerequisiteReadinessResult
  graphDigest: string
  observedAncestors: LearnReadinessAncestorProof[]
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
}> {
  const now = args.now ?? Date.now()
  const [rawObjectives, rawEdges] = await Promise.all([
    ctx.db.query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', args.blueprintRevisionId))
      .take(LEARN_V2_PREREQUISITE_LIMITS.objectiveReadTakeLimit),
    ctx.db.query('learnObjectivePrerequisites')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', args.blueprintRevisionId))
      .take(LEARN_V2_PREREQUISITE_LIMITS.edgeReadTakeLimit),
  ])

  const objectivesOverflowed = rawObjectives.length > LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives
  const edgesOverflowed = rawEdges.length > LEARN_V2_PREREQUISITE_LIMITS.maximumPrerequisiteEdges
  const boundedObjectives = rawObjectives.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives)
  const boundedEdges = rawEdges.slice(0, LEARN_V2_PREREQUISITE_LIMITS.maximumPrerequisiteEdges)

  const objectiveIdsInBlueprint = new Set(boundedObjectives.map(row => row._id))
  const objectiveNodes: LearnPrerequisiteReadinessInput['objectives'] = boundedObjectives.map(row => ({
    objectiveId: row._id,
    blueprintRevisionId: row.blueprintRevisionId,
  }))

  const foreignObjectiveCache = new Map<Id<'learnObjectives'>, Doc<'learnObjectives'> | null>()
  const getForeignObjective = async (id: Id<'learnObjectives'>) => {
    if (!foreignObjectiveCache.has(id)) {
      foreignObjectiveCache.set(id, await ctx.db.get(id))
    }
    return foreignObjectiveCache.get(id) ?? null
  }

  let hasForeignOwnerEdge = false
  const edgeInputs: LearnPrerequisiteReadinessInput['edges'] = []
  for (const edge of boundedEdges) {
    let edgeBlueprintRevisionId = edge.blueprintRevisionId
    if (edge.userId !== userId) {
      hasForeignOwnerEdge = true
    }
    if (!objectiveIdsInBlueprint.has(edge.objectiveId)) {
      const target = await getForeignObjective(edge.objectiveId)
      if (target && (target.userId !== userId || target.blueprintRevisionId !== args.blueprintRevisionId)) {
        if (target.blueprintRevisionId !== args.blueprintRevisionId) {
          edgeBlueprintRevisionId = target.blueprintRevisionId
        }
        else {
          hasForeignOwnerEdge = true
        }
      }
    }
    if (!objectiveIdsInBlueprint.has(edge.prerequisiteObjectiveId)) {
      const prereq = await getForeignObjective(edge.prerequisiteObjectiveId)
      if (prereq && (prereq.userId !== userId || prereq.blueprintRevisionId !== args.blueprintRevisionId)) {
        if (prereq.blueprintRevisionId !== args.blueprintRevisionId) {
          edgeBlueprintRevisionId = prereq.blueprintRevisionId
        }
        else {
          hasForeignOwnerEdge = true
        }
      }
    }
    edgeInputs.push({
      objectiveId: edge.objectiveId,
      prerequisiteObjectiveId: edge.prerequisiteObjectiveId,
      blueprintRevisionId: edgeBlueprintRevisionId,
    })
  }

  const graphDigest = computeBlueprintGraphDigest(args.blueprintRevisionId, objectiveNodes, edgeInputs)

  if (hasForeignOwnerEdge) {
    return {
      readiness: {
        status: 'blocked',
        code: 'prerequisite_graph_invalid',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: args.studySessionId,
        blueprintRevisionId: args.blueprintRevisionId,
        blockingPrerequisites: [],
        graphReasonCodes: ['foreign_edge_scope'],
        canRetryGeneration: false,
      },
      graphDigest,
      observedAncestors: [],
      sourceSnapshotIds: [],
    }
  }

  // Validate graph topology & bounds BEFORE reading any ancestor mastery records.
  const precheck = evaluatePrerequisiteReadiness({
    studySessionId: args.studySessionId,
    learningVoidId: args.learningVoidId,
    blueprintRevisionId: args.blueprintRevisionId,
    primaryObjectiveId: args.primaryObjectiveId,
    objectivesOverflowed,
    edgesOverflowed,
    objectives: objectiveNodes,
    edges: edgeInputs,
    records: [],
  })

  if (precheck.status === 'blocked' && precheck.code === 'prerequisite_graph_invalid') {
    return {
      readiness: precheck,
      graphDigest,
      observedAncestors: [],
      sourceSnapshotIds: [],
    }
  }

  // Root objective (no ancestors): immediately ready with empty ancestor/source sets.
  if (precheck.status === 'ready') {
    return {
      readiness: precheck,
      graphDigest,
      observedAncestors: [],
      sourceSnapshotIds: [],
    }
  }

  const ancestorIds = collectTransitiveAncestors(args.primaryObjectiveId, edgeInputs)
  const memo = createReadMemo()
  const records: LearnPrerequisiteReadinessInput['records'] = []

  const phaseELadderActive = HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.masteryLadder
    && isPhaseEMasteryLadderEpochRef(args.expectedTeachingExecutionRef)

  if (phaseELadderActive) {
    for (const ancestorId of ancestorIds) {
      const scopeState = await getMasteryLadderStateForScope(
        ctx,
        userId,
        args.blueprintRevisionId,
        ancestorId,
      )
      const ladderRecord = scopeState.record
      if (!ladderRecord || ladderRecord.blueprintRevisionId !== args.blueprintRevisionId) continue

      const mappedState = ladderRecord.rung === 'practising'
        ? 'learning' as const
        : ladderRecord.rung

      if (
        !ladderRecord.liveReadiness
        || (ladderRecord.rung !== 'independent' && ladderRecord.rung !== 'retained')
        || !sameOptionalTeachingRef(ladderRecord.teachingEpochPin, args.expectedTeachingExecutionRef)
        || ladderRecord.independentBasis.length < 3
      ) {
        records.push({
          objectiveId: ancestorId,
          blueprintRevisionId: args.blueprintRevisionId,
          recordRevision: ladderRecord.recordRevision,
          state: mappedState,
          readinessAttemptId: null,
          lastAttemptId: null,
          reviewDue: false,
          proof: null,
        })
        continue
      }

      const verifiedSourceSnapshotIds = new Set<string>()
      const verifiedSourceExcerptIds = new Set<string>()

      const isSubmissionInvalidated = async (submissionId: Id<'learnResponses'>): Promise<boolean> => {
        const rows = await ctx.db.query('learnMasteryLadderDependencies')
          .withIndex('by_userId_and_submissionId_and_invalidatedAt', q =>
            q.eq('userId', userId).eq('submissionId', submissionId).gt('invalidatedAt', 0))
          .take(1)
        return rows.length > 0
      }

      const isCaseInvalidated = async (caseId: Id<'learnAssessmentCases'>): Promise<boolean> => {
        const rows = await ctx.db.query('learnMasteryLadderDependencies')
          .withIndex('by_userId_and_caseId_and_invalidatedAt', q =>
            q.eq('userId', userId).eq('caseId', caseId).gt('invalidatedAt', 0))
          .take(1)
        return rows.length > 0
      }

      const isSourceSnapshotInvalidated = async (sourceSnapshotId: Id<'learnSourceSnapshots'>): Promise<boolean> => {
        const key = String(sourceSnapshotId)
        if (verifiedSourceSnapshotIds.has(key)) return false
        const rows = await ctx.db.query('learnMasteryLadderDependencies')
          .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q =>
            q.eq('userId', userId).eq('sourceSnapshotId', sourceSnapshotId).gt('invalidatedAt', 0))
          .take(1)
        if (rows.length > 0) return true
        verifiedSourceSnapshotIds.add(key)
        return false
      }

      const isSourceExcerptInvalidated = async (sourceExcerptId: Id<'learnSourceExcerpts'>): Promise<boolean> => {
        const key = String(sourceExcerptId)
        if (verifiedSourceExcerptIds.has(key)) return false
        const rows = await ctx.db.query('learnMasteryLadderDependencies')
          .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
            q.eq('userId', userId).eq('sourceExcerptId', sourceExcerptId).gt('invalidatedAt', 0))
          .take(1)
        if (rows.length > 0) return true
        verifiedSourceExcerptIds.add(key)
        return false
      }

      const hasInvalidatedSessionExcerpts = async (
        attempt: Doc<'masteryAttempts'>,
        rawResponse: Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }>,
      ): Promise<boolean> => {
        const excerptIds = new Set<Id<'learnSourceExcerpts'>>()
        if (attempt.contentRevisionPinsJson !== undefined) {
          try {
            const parsed: unknown = JSON.parse(attempt.contentRevisionPinsJson)
            if (Array.isArray(parsed)) {
              for (const rawPin of parsed) {
                if (rawPin && typeof rawPin === 'object' && 'sourceExcerptId' in rawPin && typeof rawPin.sourceExcerptId === 'string') {
                  const normalized = ctx.db.normalizeId('learnSourceExcerpts', rawPin.sourceExcerptId)
                  if (normalized) excerptIds.add(normalized)
                }
              }
            }
          }
          catch {
            return true
          }
        }
        else if (rawResponse.contextPins.kind === 'session') {
          const { sessionContentId } = rawResponse.contextPins
          const claims = await ctx.db.query('sessionContentClaims')
            .withIndex('by_userId_and_sessionContentId_and_order', q =>
              q.eq('userId', userId).eq('sessionContentId', sessionContentId))
            .take(LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof + 1)
          if (claims.length > LEARN_V2_PREREQUISITE_LIMITS.maximumClaimsPerProof) return true
          for (const claim of claims) {
            const supports = await ctx.db.query('learnClaimSupports')
              .withIndex('by_userId_and_sessionContentClaimId', q =>
                q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
              .take(LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim + 1)
            if (supports.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSupportsPerClaim) return true
            for (const support of supports) {
              excerptIds.add(support.sourceExcerptId)
            }
          }
        }
        for (const excerptId of excerptIds) {
          if (await isSourceExcerptInvalidated(excerptId)) return true
        }
        return false
      }

      const verifyBasis = async (basis: Doc<'learnMasteryLadderRecords'>['independentBasis']) => {
        if (basis.length < 3 || basis.length > 6) return null
        const seenCases = new Set<string>()
        const combinedSources = new Set<Id<'learnSourceSnapshots'>>()
        let maxClaims = 0
        let maxSupports = 0
        let lastAttempt: Doc<'masteryAttempts'> | null = null
        let lastResponse: Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }> | null = null

        for (const entry of basis) {
          if (seenCases.has(String(entry.caseId))) {
            return null
          }
          seenCases.add(String(entry.caseId))

          const [submissionInvalidated, caseInvalidated, attempt, rawResponse] = await Promise.all([
            isSubmissionInvalidated(entry.submissionId),
            isCaseInvalidated(entry.caseId),
            ctx.db.get(entry.attemptId),
            ctx.db.get(entry.submissionId),
          ])
          if (submissionInvalidated || caseInvalidated) {
            return null
          }
          if (
            !attempt
            || attempt.userId !== userId
            || attempt.blueprintRevisionId !== args.blueprintRevisionId
            || attempt.objectiveId !== ancestorId
            || attempt.submissionId !== entry.submissionId
            || !sameOptionalTeachingRef(attempt.teachingExecutionRef, args.expectedTeachingExecutionRef)
          ) {
            return null
          }
          if (
            !rawResponse
            || rawResponse.userId !== userId
            || rawResponse.scopeKind !== 'v2'
            || rawResponse.learningVoidId !== args.learningVoidId
            || rawResponse.blueprintRevisionId !== args.blueprintRevisionId
            || rawResponse.objectiveId !== ancestorId
            || rawResponse.evidenceStatus !== 'available'
            || rawResponse.invalidatedAt !== undefined
            || rawResponse.currentEligibility !== 'eligible'
            || rawResponse.assistanceSnapshot.state !== 'unassisted'
            || attempt.usedHint === true
            || attempt.usedReveal === true
          ) {
            return null
          }

          const evidence = await inspectProofEvidence(
            ctx,
            memo,
            userId,
            args.learningVoidId,
            args.blueprintRevisionId,
            ancestorId,
            attempt,
            rawResponse,
          )
          if (
            !evidence.acceptedT0
            || !evidence.contentEvidenceReady
            || evidence.evidenceAvailability !== 'available'
            || evidence.sourceSnapshotIds.length === 0
          ) {
            return null
          }
          for (const sourceId of evidence.sourceSnapshotIds) {
            if (await isSourceSnapshotInvalidated(sourceId)) return null
          }
          if (await hasInvalidatedSessionExcerpts(attempt, rawResponse)) {
            return null
          }
          maxClaims = Math.max(maxClaims, evidence.claimCount)
          maxSupports = Math.max(maxSupports, evidence.maxSupportsPerClaim)
          for (const sourceId of evidence.sourceSnapshotIds) combinedSources.add(sourceId)
          lastAttempt = attempt
          lastResponse = rawResponse
        }

        if (!lastAttempt || !lastResponse) return null
        return {
          attempt: lastAttempt,
          response: lastResponse,
          sourceSnapshotIds: [...combinedSources].sort((left, right) => binaryCompare(String(left), String(right))),
          claimCount: maxClaims,
          maxSupportsPerClaim: maxSupports,
        }
      }

      const verifiedIndependent = await verifyBasis(ladderRecord.independentBasis)
      if (!verifiedIndependent) {
        records.push({
          objectiveId: ancestorId,
          blueprintRevisionId: args.blueprintRevisionId,
          recordRevision: Math.max(1, ladderRecord.recordRevision),
          state: ladderRecord.rung,
          readinessAttemptId: ladderRecord.independentBasis[ladderRecord.independentBasis.length - 1]!.attemptId,
          lastAttemptId: ladderRecord.independentBasis[ladderRecord.independentBasis.length - 1]!.attemptId,
          reviewDue: false,
          proof: null,
        })
        continue
      }

      const verifiedRetained = ladderRecord.rung === 'retained'
        ? await verifyBasis(ladderRecord.retainedBasis)
        : null
      const effectiveState: 'independent' | 'retained' = verifiedRetained ? 'retained' : 'independent'
      const chosen = verifiedRetained ?? verifiedIndependent
      const proofAttempt = chosen.attempt
      const scopedResponse = chosen.response

      const serverScored = typeof proofAttempt.serverScorePercent === 'number'
        && Number.isFinite(proofAttempt.serverScorePercent)
      const scorePercent = serverScored
        ? Math.max(0, Math.min(100, Math.floor(proofAttempt.serverScorePercent!)))
        : 0
      const scorerPinned = typeof proofAttempt.scorerVersion === 'string' && proofAttempt.scorerVersion.trim().length > 0

      let rubricPinned = false
      let passingScorePercent: number = LEARN_V2_MASTERY_THRESHOLD
      if (proofAttempt.rubricSnapshot !== undefined) {
        const parsedRubric = parseRubricSnapshotJson(proofAttempt.rubricSnapshot, true)
        if (
          parsedRubric
          && (proofAttempt.rubricVersion === undefined || proofAttempt.rubricVersion === parsedRubric.version)
        ) {
          rubricPinned = true
          passingScorePercent = parsedRubric.passingScorePercent
        }
      }
      else if (
        (scopedResponse.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
          || scopedResponse.assessmentContractVersion === 'learn-v2.assessment.v1')
        && typeof scopedResponse.assessmentContractDigest === 'string'
        && scopedResponse.assessmentContractDigest.trim().length > 0
        && proofAttempt.assessmentPins !== undefined
      ) {
        rubricPinned = true
        passingScorePercent = LEARN_V2_MASTERY_THRESHOLD
      }

      const attemptKind = proofAttempt.kind === 'retained_transfer'
        ? 'retained_transfer' as const
        : 'independent_application' as const

      records.push({
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: Math.max(1, ladderRecord.recordRevision),
        state: effectiveState,
        readinessAttemptId: proofAttempt._id,
        lastAttemptId: proofAttempt._id,
        reviewDue: false,
        proof: {
          attemptId: proofAttempt._id,
          blueprintRevisionId: proofAttempt.blueprintRevisionId ?? args.blueprintRevisionId,
          objectiveId: proofAttempt.objectiveId,
          kind: attemptKind,
          scorePercent,
          passingScorePercent,
          assisted: false,
          serverScored,
          rubricPinned,
          scorerPinned,
          acceptedT0: true,
          contentEvidenceReady: true,
          evidenceAvailability: 'available',
          claimCount: chosen.claimCount,
          maxSupportsPerClaim: chosen.maxSupportsPerClaim,
          sourceSnapshotIds: chosen.sourceSnapshotIds,
          proofSource: 'readiness_pointer',
          proofRevision: Math.max(1, ladderRecord.recordRevision),
          masteryAwarding: true,
        },
      })
    }
  }
  else {
    for (const ancestorId of ancestorIds) {
    const { record, proofAttempt, proofSource } = await readScopedMasteryReadinessRecord(
      ctx,
      userId,
      args.blueprintRevisionId,
      ancestorId,
    )
    if (!record || record.blueprintRevisionId !== args.blueprintRevisionId) continue

    const reviewDue = record.nextReviewAt !== undefined && record.nextReviewAt <= now
    if (record.state !== 'independent' && record.state !== 'retained') {
      records.push({
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: record.recordRevision ?? 0,
        state: record.state,
        readinessAttemptId: record.readinessAttemptId ?? null,
        lastAttemptId: record.lastAttemptId ?? null,
        reviewDue,
        proof: null,
      })
      continue
    }

    if (!proofAttempt || !proofSource) {
      records.push({
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: record.recordRevision ?? 0,
        state: record.state,
        readinessAttemptId: record.readinessAttemptId ?? null,
        lastAttemptId: record.lastAttemptId ?? null,
        reviewDue,
        proof: null,
      })
      continue
    }

    // Enforce symmetric treatment-epoch pin between the session/void and the ancestor proof attempt.
    if (!sameOptionalTeachingRef(proofAttempt.teachingExecutionRef, args.expectedTeachingExecutionRef)) {
      records.push({
        objectiveId: ancestorId,
        blueprintRevisionId: args.blueprintRevisionId,
        recordRevision: record.recordRevision ?? 0,
        state: record.state,
        readinessAttemptId: record.readinessAttemptId ?? null,
        lastAttemptId: record.lastAttemptId ?? null,
        reviewDue,
        proof: null,
      })
      continue
    }

    let scopedResponse: Extract<Doc<'learnResponses'>, { scopeKind: 'v2' }> | null = null
    if (proofAttempt.submissionId !== undefined) {
      const rawResponse = await ctx.db.get(proofAttempt.submissionId)
      if (
        rawResponse
        && rawResponse.userId === userId
        && rawResponse.scopeKind === 'v2'
        && rawResponse.learningVoidId === args.learningVoidId
        && rawResponse.blueprintRevisionId === args.blueprintRevisionId
        && rawResponse.objectiveId === ancestorId
      ) {
        scopedResponse = rawResponse
      }
    }
    const missingPinnedResponse = proofAttempt.submissionId !== undefined && scopedResponse === null

    let assisted: boolean | 'unknown'
    if (missingPinnedResponse) {
      assisted = 'unknown'
    }
    else if (
      proofAttempt.usedHint === true
      || proofAttempt.usedReveal === true
      || proofAttempt.assistanceSnapshot?.state === 'assisted'
      || scopedResponse?.assistanceSnapshot.state === 'assisted'
    ) {
      assisted = true
    }
    else if (
      proofAttempt.usedHint === undefined
      || proofAttempt.usedReveal === undefined
      || proofAttempt.assistanceSnapshot?.state === 'unknown'
      || (scopedResponse !== null && scopedResponse.assistanceSnapshot.state !== 'unassisted')
    ) {
      assisted = 'unknown'
    }
    else {
      assisted = false
    }

    const serverScored = typeof proofAttempt.serverScorePercent === 'number'
      && Number.isFinite(proofAttempt.serverScorePercent)
    const scorePercent = serverScored
      ? Math.max(0, Math.min(100, Math.floor(proofAttempt.serverScorePercent!)))
      : 0

    const scorerPinned = typeof proofAttempt.scorerVersion === 'string' && proofAttempt.scorerVersion.trim().length > 0

    let rubricPinned = false
    let passingScorePercent: number = LEARN_V2_MASTERY_THRESHOLD
    const objective = boundedObjectives.find(row => row._id === ancestorId)
    const objectiveContract = objective?.assessmentContract
    const v2Application = (proofAttempt.kind === 'independent_application' || proofAttempt.kind === 'retained_transfer')
      && ((typeof objectiveContract === 'object' && objectiveContract.version === LEARN_V2_ASSESSMENT_V2_VERSION)
        || scopedResponse?.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        || (proofAttempt.assessmentPins?.kind === 'session_application'
          && proofAttempt.assessmentPins.rubricVersion === LEARN_V2_ASSESSMENT_V2_VERSION))
    if (v2Application) {
      rubricPinned = await verifiedV2ApplicationPass(ctx, objective, proofAttempt, scopedResponse)
    }
    else if (proofAttempt.rubricSnapshot !== undefined) {
      const parsedRubric = parseRubricSnapshotJson(proofAttempt.rubricSnapshot)
      if (
        parsedRubric
        && (proofAttempt.rubricVersion === undefined || proofAttempt.rubricVersion === parsedRubric.version)
      ) {
        rubricPinned = true
        passingScorePercent = parsedRubric.passingScorePercent
      }
    }
    else if (
      scopedResponse !== null
      && scopedResponse.assessmentContractVersion === 'learn-v2.assessment.v1'
      && typeof scopedResponse.assessmentContractDigest === 'string'
      && scopedResponse.assessmentContractDigest.trim().length > 0
      && proofAttempt.assessmentPins !== undefined
      && (proofAttempt.rubricVersion === undefined || proofAttempt.rubricVersion === 'learn-v2.assessment.v1')
    ) {
      rubricPinned = true
      passingScorePercent = LEARN_V2_MASTERY_THRESHOLD
    }

    const attemptValidityOk = proofAttempt.validitySnapshot === undefined
      || (proofAttempt.validitySnapshot.status === 'valid' && proofAttempt.validitySnapshot.masteryEligible === true)
    const responseValidityOk = proofAttempt.submissionId === undefined
      || (scopedResponse !== null
        && scopedResponse.currentEligibility === 'eligible'
        && scopedResponse.validitySnapshot.status === 'valid'
        && scopedResponse.validitySnapshot.masteryEligible === true)

    const attemptKind = proofAttempt.kind === 'calibration'
      || proofAttempt.kind === 'independent_application'
      || proofAttempt.kind === 'retained_transfer'
      || proofAttempt.kind === 'measurement_cold'
      || proofAttempt.kind === 'measurement_delayed'
      ? proofAttempt.kind
      : 'guided_application'

    let masteryAwarding = false
    if (attemptKind === 'independent_application' || attemptKind === 'retained_transfer') {
      masteryAwarding = attemptValidityOk && responseValidityOk && proofAttempt.allEssentialCriteriaMet !== false
    }
    else if (attemptKind === 'measurement_delayed') {
      const establishedRetained = proofAttempt.masteryStateAfter === 'retained'
        && (proofAttempt.masteryTransitionV2?.readinessAttemptAction === 'establish'
          || proofAttempt.masteryTransitionReason === 'eligible_delayed_pass_retained')
      masteryAwarding = establishedRetained
        && proofAttempt.validitySnapshot?.status === 'valid'
        && proofAttempt.validitySnapshot?.masteryEligible === true
        && responseValidityOk
    }

    const evidence = await inspectProofEvidence(
      ctx,
      memo,
      userId,
      args.learningVoidId,
      args.blueprintRevisionId,
      ancestorId,
      proofAttempt,
      scopedResponse,
    )

    records.push({
      objectiveId: ancestorId,
      blueprintRevisionId: args.blueprintRevisionId,
      recordRevision: record.recordRevision ?? 0,
      state: record.state,
      readinessAttemptId: record.readinessAttemptId ?? null,
      lastAttemptId: record.lastAttemptId ?? null,
      reviewDue,
      proof: {
        attemptId: proofAttempt._id,
        blueprintRevisionId: proofAttempt.blueprintRevisionId ?? args.blueprintRevisionId,
        objectiveId: proofAttempt.objectiveId,
        kind: attemptKind,
        scorePercent,
        passingScorePercent,
        assisted,
        serverScored,
        rubricPinned,
        scorerPinned,
        acceptedT0: evidence.acceptedT0,
        contentEvidenceReady: evidence.contentEvidenceReady,
        evidenceAvailability: evidence.evidenceAvailability,
        claimCount: evidence.claimCount,
        maxSupportsPerClaim: evidence.maxSupportsPerClaim,
        sourceSnapshotIds: evidence.sourceSnapshotIds,
        proofSource,
        proofRevision: Math.max(1, proofAttempt.masteryRecordRevision ?? record.recordRevision ?? 1),
        masteryAwarding,
      },
    })
    }
  }

  const readiness = evaluatePrerequisiteReadiness({
    studySessionId: args.studySessionId,
    learningVoidId: args.learningVoidId,
    blueprintRevisionId: args.blueprintRevisionId,
    primaryObjectiveId: args.primaryObjectiveId,
    objectivesOverflowed,
    edgesOverflowed,
    objectives: objectiveNodes,
    edges: edgeInputs,
    records,
  })

  if (readiness.status !== 'ready') {
    return {
      readiness,
      graphDigest,
      observedAncestors: [],
      sourceSnapshotIds: [],
    }
  }

  return {
    readiness,
    graphDigest,
    observedAncestors: readiness.observedAncestors,
    sourceSnapshotIds: readiness.sourceSnapshotIds,
  }
}

export function resolveEffectiveSessionDurationMinutes(
  session: Pick<Doc<'studySessions'>, 'effectiveDurationMinutes' | 'scheduledStartAt' | 'scheduledEndAt' | 'assessmentPurpose'>,
  objective: Pick<Doc<'learnObjectives'>, 'estimatedMinutes'>,
): number | null {
  if (
    typeof session.effectiveDurationMinutes === 'number'
    && Number.isSafeInteger(session.effectiveDurationMinutes)
    && session.effectiveDurationMinutes >= 15
    && session.effectiveDurationMinutes <= 480
  ) {
    return session.effectiveDurationMinutes
  }
  if (
    session.assessmentPurpose !== 'measurement_cold'
    && session.assessmentPurpose !== 'measurement_delayed'
    && typeof session.scheduledEndAt === 'number'
    && session.scheduledEndAt > session.scheduledStartAt
  ) {
    const scheduledMinutes = Math.round((session.scheduledEndAt - session.scheduledStartAt) / 60_000)
    if (scheduledMinutes >= 15 && scheduledMinutes <= 480) {
      return scheduledMinutes
    }
  }
  return objective.estimatedMinutes ?? null
}

async function verifyCalibrationProofEvidenceCurrent(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  attemptId: Id<'masteryAttempts'>,
): Promise<boolean> {
  const attempt = await ctx.db.get(attemptId)
  if (!attempt || attempt.userId !== userId) return false
  const memo = createReadMemo()
  let verifiedLiveEvidence = false

  if (attempt.submissionId !== undefined) {
    const response = await ctx.db.get(attempt.submissionId)
    if (
      !response
      || response.userId !== userId
      || response.scopeKind !== 'v2'
      || response.learningVoidId !== learningVoidId
      || response.evidenceStatus !== 'available'
      || response.invalidatedAt !== undefined
      || response.currentEligibility !== 'eligible'
    ) {
      return false
    }
    const links = await ctx.db.query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', attempt.submissionId!))
      .take(LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1)
    if (links.length === 0 || links.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) return false
    for (const link of links) {
      if (link.userId !== userId || link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return false
      const dep = link.dependency
      if (dep.kind === 'snapshot') {
        const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, dep.sourceSnapshotId)
        if (
          live.availability !== 'available'
          || !live.source
          || live.source.revision !== dep.sourceSnapshotRevision
          || (live.source.recordRevision ?? 1) !== dep.sourceRecordRevision
        ) {
          return false
        }
        verifiedLiveEvidence = true
      }
      else if (dep.kind === 'document') {
        const doc = await getCachedDocument(ctx, memo, dep.documentId)
        const folderLive = doc ? await isCachedFolderLive(ctx, memo, userId, doc.folderId) : false
        if (!doc || doc.userId !== userId || doc.status !== 'success' || !documentHasCurrentRevision(doc, dep.sourceRevision) || !folderLive) {
          return false
        }
        verifiedLiveEvidence = true
      }
      else {
        if (!await isCachedFolderLive(ctx, memo, userId, dep.folderId)) return false
        verifiedLiveEvidence = true
      }
    }
  }

  if (attempt.sourceSnapshotIdsJson !== undefined) {
    const parsedIds = parseSourceSnapshotIdsArray(ctx, attempt.sourceSnapshotIdsJson)
    if (parsedIds.status !== 'ok' || parsedIds.ids.length === 0) return false
    for (const sourceId of parsedIds.ids) {
      const live = await inspectLiveSourceSnapshot(ctx, memo, userId, learningVoidId, sourceId)
      if (live.availability !== 'available') return false
      verifiedLiveEvidence = true
    }
  }

  return verifiedLiveEvidence
}

export type SessionAdmissionEvaluation =
  | {
    status: 'ready'
    readiness: Extract<LearnPrerequisiteReadinessResult, { status: 'ready' }>
    graphDigest: string
    observedAncestors: LearnReadinessAncestorProof[]
    sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
    effectiveDurationMinutes: number | null
  }
  | {
    status: 'blocked'
    block: LearnSessionAdmissionBlock
  }

export async function evaluateSessionAdmissionForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    flow?: 'today' | 'canvas'
    learningVoid: Doc<'learningVoids'>
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlan: Doc<'studyPlans'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
    primaryObjective: Doc<'learnObjectives'>
    sessionContent: Doc<'sessionContent'>
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
    requireRubricSnapshot?: boolean
    now?: number
  },
): Promise<SessionAdmissionEvaluation> {
  const now = args.now ?? Date.now()
  const {
    learningVoid,
    blueprintRevision,
    studyPlan,
    studyPlanRevision,
    studySession,
    primaryObjective,
    sessionContent,
  } = args

  // 1. Active owned authority checks (Void, live folder, Blueprint, Plan, Objective, Content, Epoch, Rubric).
  const authorityReasons: LearnAdmissionAuthorityBlockReason[] = []
  if (learningVoid.userId !== userId || learningVoid.status === 'archived' || learningVoid.status === 'failed') {
    authorityReasons.push('void_inactive')
  }
  if (hasStoredPilotScope(learningVoid) && await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId)) {
    authorityReasons.push('void_inactive')
  }
  const liveFolder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!liveFolder || liveFolder.userId !== userId) {
    authorityReasons.push('folder_unavailable')
  }

  let activeBlueprintValid = blueprintRevision.userId === userId
    && blueprintRevision.learningVoidId === learningVoid._id
    && blueprintRevision.status === 'accepted'
    && studyPlanRevision.blueprintRecordRevision === blueprintRevision.recordRevision
    && primaryObjective.userId === userId
    && primaryObjective.blueprintRevisionId === blueprintRevision._id
  if (activeBlueprintValid) {
    try {
      await requireActiveBlueprint(ctx, userId, learningVoid, blueprintRevision._id)
    }
    catch {
      activeBlueprintValid = false
    }
  }
  if (!activeBlueprintValid) {
    authorityReasons.push('blueprint_inactive')
  }

  const planAuthority = studyPlan.userId === userId
    && studyPlan.learningVoidId === learningVoid._id
    && studyPlanRevision.userId === userId
    && studyPlanRevision.learningVoidId === learningVoid._id
    && studyPlanRevision.studyPlanId === studyPlan._id
    && studySession.userId === userId
    && studySession.studyPlanRevisionId === studyPlanRevision._id
    && studySession.primaryObjectiveId === primaryObjective._id
    ? await readLearnSessionPlanAuthority(ctx, userId, studySession, studyPlanRevision, studyPlan)
    : null
  if (!planAuthority) {
    authorityReasons.push('plan_inactive')
  }

  const expectedEpochRef = args.expectedTeachingExecutionRef ?? studySession.teachingExecutionRef
  if (
    !sameOptionalTeachingRef(learningVoid.teachingExecutionRef, expectedEpochRef)
    || !sameOptionalTeachingRef(blueprintRevision.teachingExecutionRef, expectedEpochRef)
    || !sameOptionalTeachingRef(studyPlan.teachingExecutionRef, expectedEpochRef)
    || !sameOptionalTeachingRef(studyPlanRevision.teachingExecutionRef, expectedEpochRef)
    || !sameOptionalTeachingRef(studySession.teachingExecutionRef, expectedEpochRef)
    || !sameOptionalTeachingRef(sessionContent.teachingExecutionRef, expectedEpochRef)
  ) {
    authorityReasons.push('teaching_epoch_mismatch')
  }

  if (
    sessionContent.userId !== userId
    || sessionContent.status !== 'published'
    || sessionContent.studySessionId !== studySession._id
    || sessionContent.studyPlanRevisionId !== studyPlanRevision._id
    || sessionContent.blueprintRevisionId !== blueprintRevision._id
    || sessionContent.objectiveId !== primaryObjective._id
  ) {
    authorityReasons.push('content_unpinned')
  }

  const allowAssessmentV2 = sessionContent.contentVersion === 'learn-v2.session-content.v2'
    || (HAS_PHASE_E_CAPABILITIES
      && LEARN_PHASE_E_CAPABILITIES.masteryLadder
      && isPhaseEMasteryLadderEpochRef(expectedEpochRef))
  const objectiveRubric = parseRubricObject(primaryObjective.assessmentContract, allowAssessmentV2)
  if (!objectiveRubric || objectiveRubric.passingScorePercent !== LEARN_V2_MASTERY_THRESHOLD) {
    authorityReasons.push('rubric_invalid')
  }
  else {
    const mustVerifyContentRubric = args.requireRubricSnapshot === true
      || sessionContent.assessmentRubricSnapshot !== undefined
      || sessionContent.contentVersion === 'learn-v2.session-content.v2'
    if (mustVerifyContentRubric) {
      const contentRubric = parseRubricSnapshotJson(sessionContent.assessmentRubricSnapshot, allowAssessmentV2)
      if (
        !contentRubric
        || contentRubric.passingScorePercent !== LEARN_V2_MASTERY_THRESHOLD
        || sha256LearnDigest(contentRubric.parsed) !== sha256LearnDigest(primaryObjective.assessmentContract)
      ) {
        authorityReasons.push('rubric_invalid')
      }
    }
  }

  if (authorityReasons.length > 0) {
    return {
      status: 'blocked',
      block: buildAuthorityBlock(studySession._id, blueprintRevision._id, authorityReasons),
    }
  }

  const ownContentSources = await readLearnV2ContentEvidenceSources(
    ctx,
    userId,
    sessionContent,
    learningVoid._id,
    undefined,
    true,
  )
  if (!ownContentSources || ownContentSources.size === 0) {
    return {
      status: 'blocked',
      block: buildAuthorityBlock(studySession._id, blueprintRevision._id, ['own_evidence_unavailable']),
    }
  }

  // 2. Live prerequisite graph + ancestor mastery proof + live exact T0 evidence check.
  const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
    studySessionId: studySession._id,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    primaryObjectiveId: primaryObjective._id,
    expectedTeachingExecutionRef: expectedEpochRef,
    now,
  })
  if (prereq.readiness.status !== 'ready') {
    return {
      status: 'blocked',
      block: prereq.readiness,
    }
  }

  // 3. Learner Brief snapshot check (required for new-format v2 content and any pinned Brief).
  const sessionBriefId = studySession.activeBriefSnapshotId
  const contentBriefId = sessionContent.briefSnapshotId
  const isNewFormatV2 = sessionContent.contentVersion === 'learn-v2.session-content.v2'
  let loadedBriefSnapshot: Doc<'learnLearnerBriefSnapshots'> | null = null

  if (sessionBriefId !== undefined && contentBriefId !== undefined && sessionBriefId !== contentBriefId) {
    return {
      status: 'blocked',
      block: buildStaleBriefBlock(studySession._id, blueprintRevision._id, ['brief_snapshot_mismatch']),
    }
  }

  const pinnedBriefId = sessionBriefId ?? contentBriefId
  if (isNewFormatV2 && pinnedBriefId === undefined) {
    return {
      status: 'blocked',
      block: buildStaleBriefBlock(studySession._id, blueprintRevision._id, ['brief_snapshot_missing']),
    }
  }

  if (pinnedBriefId !== undefined) {
    const briefSnapshot = await ctx.db.get(pinnedBriefId)
    if (
      !briefSnapshot
      || briefSnapshot.userId !== userId
      || briefSnapshot.learningVoidId !== learningVoid._id
      || briefSnapshot.blueprintRevisionId !== blueprintRevision._id
      || briefSnapshot.studyPlanRevisionId !== studyPlanRevision._id
      || briefSnapshot.studySessionId !== studySession._id
      || briefSnapshot.primaryObjectiveId !== primaryObjective._id
      || (briefSnapshot.sessionContentId !== undefined && briefSnapshot.sessionContentId !== sessionContent._id)
    ) {
      return {
        status: 'blocked',
        block: buildStaleBriefBlock(studySession._id, blueprintRevision._id, ['brief_snapshot_mismatch']),
      }
    }
    if (!sameOptionalTeachingRef(briefSnapshot.teachingEpochPin, expectedEpochRef)) {
      return {
        status: 'blocked',
        block: buildStaleBriefBlock(studySession._id, blueprintRevision._id, ['authority_changed']),
      }
    }
    loadedBriefSnapshot = briefSnapshot

    const watermark = await computeScopedHistoryWatermarkForOwner(ctx, userId, {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprintRevision._id,
      studyPlanRevisionId: studyPlanRevision._id,
      studySessionId: studySession._id,
      primaryObjectiveId: primaryObjective._id,
      retrievalObjectiveId: briefSnapshot.retrievalObjectiveId,
      originatingThreadId: briefSnapshot.originatingThreadId,
    })
    const freshness = await assertLearnerBriefCurrent(ctx, userId, briefSnapshot._id, {
      catalogRevision: watermark.catalogRevision,
      historyCoverageWatermark: watermark.historyCoverageWatermark,
      nowUtcMs: now,
    })
    if (freshness.status !== 'current') {
      return {
        status: 'blocked',
        block: buildStaleBriefBlock(studySession._id, blueprintRevision._id, freshness.reasonCodes),
      }
    }
  }

  // 4. Compact calibration workload revalidation seam (D4 revocation + D8 workload + strict 30d expiry).
  const requiresCompactWorkloadCheck = studySession.workloadTreatment === 'calibration_compact'
    || studySession.workloadProofAttemptId !== undefined
    || studySession.workloadExpiresAt !== undefined
    || loadedBriefSnapshot?.workload === 'calibration_compact'

  if (requiresCompactWorkloadCheck) {
    const revocation = await readScopedCalibrationRevocationState(
      ctx,
      userId,
      blueprintRevision._id,
      primaryObjective._id,
    )
    if (revocation.revoked) {
      return {
        status: 'blocked',
        block: buildCompactWorkloadBlock(studySession._id, blueprintRevision._id, ['calibration_credit_revoked_restored']),
      }
    }

    const compactReasons: string[] = []
    if (studySession.workloadExpiresAt !== undefined && now >= studySession.workloadExpiresAt) {
      compactReasons.push('calibration_credit_expired')
    }

    const objectiveSources = await readAuthorizedObjectiveSourcesForOwner(ctx, userId, {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprintRevision._id,
      objectiveId: primaryObjective._id,
    })
    let primarySourcesAvailable = !objectiveSources.overflow && objectiveSources.sources.length > 0
    if (primarySourcesAvailable) {
      for (const entry of objectiveSources.sources) {
        if (!await sourceBodyAvailable(ctx, userId, entry.snapshot._id)) {
          primarySourcesAvailable = false
          break
        }
      }
    }

    const primaryMasteryRecord = (await getScopedMasteryRecord(
      ctx,
      userId,
      blueprintRevision._id,
      primaryObjective._id,
    )).record

    const briefWorkload = await readBriefCalibrationWorkloadForOwner(ctx, userId, {
      blueprintRevision,
      studyPlanRevision,
      studySession,
      primaryObjective,
      primaryMasteryRecord,
      primarySourcesAvailable,
      asOfUtcMs: now,
      purpose: studySession.teachingPurpose ?? 'first_lesson',
    })

    if (briefWorkload.workloadResult.treatment !== 'calibration_compact') {
      compactReasons.push(...briefWorkload.workloadResult.reasonCodes)
    }
    const resolvedDuration = resolveEffectiveSessionDurationMinutes(studySession, primaryObjective)
    if (
      studySession.workloadTreatment !== 'calibration_compact'
      || resolvedDuration !== briefWorkload.workloadResult.effectiveMinutes
      || (
        loadedBriefSnapshot !== null
        && (
          loadedBriefSnapshot.workload !== 'calibration_compact'
          || loadedBriefSnapshot.effectiveScheduledMinutes !== briefWorkload.workloadResult.effectiveMinutes
        )
      )
    ) {
      compactReasons.push('compact_workload_not_qualified')
    }
    if (briefWorkload.workloadResult.expiresAtUtcMs === null || now >= briefWorkload.workloadResult.expiresAtUtcMs) {
      compactReasons.push('calibration_credit_expired')
    }
    if (briefWorkload.calibrationProofAttemptId === undefined) {
      compactReasons.push('calibration_proof_missing')
    }
    else {
      if (
        studySession.workloadProofAttemptId !== undefined
        && briefWorkload.calibrationProofAttemptId !== studySession.workloadProofAttemptId
      ) {
        compactReasons.push('calibration_proof_mismatch')
      }
      if (!await verifyCalibrationProofEvidenceCurrent(ctx, userId, learningVoid._id, briefWorkload.calibrationProofAttemptId)) {
        compactReasons.push('calibration_evidence_or_rubric_changed')
      }
    }

    if (compactReasons.length > 0) {
      return {
        status: 'blocked',
        block: buildCompactWorkloadBlock(studySession._id, blueprintRevision._id, compactReasons),
      }
    }
  }

  return {
    status: 'ready',
    readiness: prereq.readiness,
    graphDigest: prereq.graphDigest,
    observedAncestors: prereq.observedAncestors,
    sourceSnapshotIds: prereq.sourceSnapshotIds,
    effectiveDurationMinutes: resolveEffectiveSessionDurationMinutes(studySession, primaryObjective),
  }
}

/**
 * Verifies whether an already-admitted (`in_progress`) session may continue or replay its exact
 * start command. Intentionally does NOT re-check prerequisite readiness so later prerequisite
 * regression alone permits continuation; still strictly enforces ownership, live folder/void,
 * active blueprint/plan authority, exact content pin, and own content evidence availability.
 */
export async function isAdmittedSessionContinuationValid(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlan: Doc<'studyPlans'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
    sessionContent: Doc<'sessionContent'>
    expectedContentId?: Id<'sessionContent'>
    expectedContentRevision?: number
  },
): Promise<boolean> {
  const {
    learningVoid,
    blueprintRevision,
    studyPlan,
    studyPlanRevision,
    studySession,
    sessionContent,
  } = args

  if (studySession.status !== 'in_progress') return false
  if (learningVoid.userId !== userId || learningVoid.status === 'archived' || learningVoid.status === 'failed') return false
  if (hasStoredPilotScope(learningVoid) && await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId)) return false
  if (!await getLiveFolder(ctx, userId, learningVoid.folderId)) return false
  if (
    blueprintRevision.userId !== userId
    || blueprintRevision.learningVoidId !== learningVoid._id
    || blueprintRevision.status !== 'accepted'
    || studyPlanRevision.blueprintRecordRevision !== blueprintRevision.recordRevision
  ) {
    return false
  }
  try {
    await requireActiveBlueprint(ctx, userId, learningVoid, blueprintRevision._id)
  }
  catch {
    return false
  }
  const planAuthority = await readLearnSessionPlanAuthority(ctx, userId, studySession, studyPlanRevision, studyPlan)
  if (!planAuthority) return false

  if (
    sessionContent.userId !== userId
    || sessionContent.status !== 'published'
    || sessionContent.studySessionId !== studySession._id
    || sessionContent.studyPlanRevisionId !== studyPlanRevision._id
    || sessionContent.blueprintRevisionId !== blueprintRevision._id
    || sessionContent.objectiveId !== studySession.primaryObjectiveId
    || studySession.startedSessionContentId !== sessionContent._id
    || studySession.startedSessionContentRevision !== sessionContent.revision
  ) {
    return false
  }
  if (args.expectedContentId !== undefined && sessionContent._id !== args.expectedContentId) return false
  if (args.expectedContentRevision !== undefined && sessionContent.revision !== args.expectedContentRevision) return false

  const ownSources = await readLearnV2ContentEvidenceSources(
    ctx,
    userId,
    sessionContent,
    learningVoid._id,
    undefined,
    true,
  )
  return Boolean(ownSources && ownSources.size > 0)
}

export async function persistAdmittedSessionFacts(
  ctx: MutationCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlanId: Id<'studyPlans'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
    sessionContent: Doc<'sessionContent'>
    graphDigest: string
    observedAncestors: LearnReadinessAncestorProof[]
    sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
    teachingEpochPin?: LearnTeachingExecutionRef
    now: number
  },
): Promise<{
  snapshotId: Id<'learnReadinessSnapshots'>
  protectedWorkLinkId: Id<'learnProtectedWorkLinks'>
  guardRevision: number
}> {
  const scopedCtx = await withStoredPilotMembership(ctx, {
    ...args.learningVoid,
    learningVoidId: args.learningVoid._id,
  })
  const snapshotResult = await recordReadinessAdmissionSnapshot(scopedCtx, {
    userId,
    snapshot: {
      version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      learningVoidId: args.learningVoid._id,
      blueprintRevisionId: args.blueprintRevision._id,
      blueprintRecordRevision: args.blueprintRevision.recordRevision,
      studyPlanRevisionId: args.studyPlanRevisionId,
      studySessionId: args.studySession._id,
      primaryObjectiveId: args.studySession.primaryObjectiveId,
      sessionContentId: args.sessionContent._id,
      contentRevision: args.sessionContent.revision,
      graphDigest: args.graphDigest,
      observedAncestors: args.observedAncestors,
      sourceSnapshotIds: args.sourceSnapshotIds,
      evidenceStatus: 'available',
      admittedAt: args.now,
    },
    ...(args.teachingEpochPin ? { teachingEpochPin: args.teachingEpochPin } : {}),
    now: args.now,
  })
  const protectedWork = await registerSessionAdmittedProtectedWork(scopedCtx, {
    userId,
    learningVoidId: args.learningVoid._id,
    blueprintRevisionId: args.blueprintRevision._id,
    studyPlanId: args.studyPlanId,
    studyPlanRevisionId: args.studyPlanRevisionId,
    studySessionId: args.studySession._id,
    ...(args.teachingEpochPin ? { teachingEpochPin: args.teachingEpochPin } : {}),
    now: args.now,
  })
  return {
    snapshotId: snapshotResult.snapshotId,
    protectedWorkLinkId: protectedWork.linkId,
    guardRevision: protectedWork.guardRevision,
  }
}
