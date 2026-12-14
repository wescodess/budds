import type { Infer, ObjectType } from 'convex/values'
import { z } from 'zod'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  LEARN_RICH_CONTENT_VERSION,
  canonicalLearnRichContentText,
  learnRichContentToPlainText,
  validateLearnRichContent,
  type LearnRichContentBody,
} from '../../shared/learn-rich-content'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { learnCasePromptsMatch, normalizeLearnCasePrompt } from '../../shared/learn-v2-case-prompt'
import { isLearnAssessmentTestOnly } from '../../shared/learn-v2-delayed-check'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  LEARN_V2_FORMATIVE_STAGE_SURFACES,
  LEARN_V2_FORMATIVE_STAGES,
  canReleaseSurfaceAtStage,
  expandCompactFormativeStageStatus,
  learnFormativeFeedbackGrantReceiptSchema,
  learnFormativeSlotTargetPinsSchema,
  learnSessionStageDeliveryStateSchema,
  type LearnFormativeFeedbackGrantReceipt,
  type LearnFormativeStageDeliveryEntry,
  type LearnSessionStageDeliveryState,
  type LearnTeachingSurfaceRole,
  type LearnV2FormativeStage,
} from '../../shared/learn-v2-formative'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import {
  detectPrivateRubricEcho,
  type LearnRubricEchoTextEntry,
} from '../../shared/learn-v2-rubric-echo-guard'
import {
  LEARN_MEASUREMENT_CAPABILITIES,
  LEARN_MEASUREMENT_STORAGE_VERSION,
} from '../../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  LEARN_V2_RESPONSE_LIMITS,
  isExpiredLearnRejectionReceipt,
  learnResponseIdempotencyKeySchema,
  learnResponseReceiptSchema,
  learnRevisionSchema,
  learnSerializedBytes,
  parseLearnContract,
  type LEARN_V2_RESPONSE_REJECTION_CODES,
  type LearnResponseReceipt,
} from '../../shared/learn-v2-responses'
import {
  LEARN_V2_CONTENT_V2_LIMITS,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  hasExactServerIssuedLearnV2SurfaceIds,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../../shared/learn-v2-session-content'
import {
  learnPublicComparisonGuideSchema,
  learnPublicFadedPracticeGuideSchema,
  learnPublicFadedPracticePromptSchema,
} from '../../shared/learn-v2-teaching-api'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { getLiveFolder } from './folderAncestry'
import { findCurrentAdaptiveActivityForSessionContent } from './learnAdaptiveEvents'
import { hasLearnV2Access } from './learnV2Access'
import {
  computeFormativePromptScenarioReceiptHash,
  deliverOpportunityAssistanceForOwner,
  isProspectivePhaseDSession,
} from './learnV2ApplicationAuthority'
import {
  assessmentCasesForPair,
  normalizedInstructionalCaseFingerprints,
} from './learnV2ArtifactLineage'
import { equalGroupsTeachingSolution } from './learnV2EqualGroupsPack'
import { documentMatchesSnapshot } from './learnV2BackingSource'
import { requireActiveBlueprint } from './learnV2BlueprintAuthority'
import { matchesLearnCanvasThreadRevision } from './learnV2CanvasBinding'
import { readLearnSessionPlanAuthority } from './learnV2FixedChecks'
import { hasStoredPilotScope, isRetiringPilot, withPilotMembership, withStoredPilotMembership } from './learnV2PilotBoundary'
import {
  disabledResponseReceipt,
  type LearnV2AcceptResponseCommand,
} from './learnV2PublicContract'
import {
  liveResponseAggregate,
  privacyDigest,
  retainedResponsePayload,
  sourceBodyAvailable,
  threadSourceAvailable,
} from './learnV2ResponsePrivacy'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { isAnyPhaseDProgressionEnabled, isPhaseDProgressionEnabled } from './learnV2RevisionReplacement'
import { getLearnSession, patchLearnSession } from './learnV2SessionStates'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef, sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'
import {
  isContentPublicSourceAuthorityRequired,
  isDownstreamPublicSourceWithdrawn,
  verifySessionContentPublicSourcesLive,
} from './learnPhaseGDownstreamAuthority'
import {
  deliverFormativeFeedbackArgs,
  deliverFormativeFeedbackResultValidator,
  getFormativeFeedbackArgs,
  getFormativeFeedbackResultValidator,
  getFormativeStageStateArgs,
  getFormativeStageStateResultValidator,
  type DeliverFormativeFeedbackResult,
  type GetFormativeFeedbackResult,
  type GetFormativeStageStateResult,
  type fadedPracticePromptValidator,
  type projectedFormativeSlotSummaryValidator,
  type retainedWorkValidator,
  type safeGuideClaimValidator,
} from './learnV2FormativeRegistrationValidators'

type ReadCtx = QueryCtx | MutationCtx
type Flow = 'today' | 'canvas'
type ResponseRejectionCode = typeof LEARN_V2_RESPONSE_REJECTION_CODES[number]
type CompactStageState = NonNullable<Doc<'studySessions'>['formativeStageState']>

const DELIVER_FEEDBACK_COMMAND = 'deliverFormativeFeedback'
const REJECTION_RETENTION_MS = LEARN_V2_RESPONSE_LIMITS.rejectionRetentionDays * 86_400_000
const MAX_FORMATIVE_SLOTS_READ = 16
const MAX_SESSION_BLOCKS_READ = 16
const MAX_SESSION_CLAIMS_READ = 32
const MAX_SUPPORTS_PER_CLAIM = 8
const MAX_RETRIEVAL_LINKS_READ = 8
const MAX_OBJECTIVE_SOURCES_READ = 64
const MAX_SESSION_OPPORTUNITIES_READ = 8
const MAX_OPEN_TEST_ONLY_READ = 32
const MAX_OPPORTUNITY_EXPOSURES_READ = 32

const FORMATIVE_STAGE_SET = new Set<string>(LEARN_V2_FORMATIVE_STAGES)

export {
  deliverFormativeFeedbackArgs,
  deliverFormativeFeedbackResultValidator,
  getFormativeFeedbackArgs,
  getFormativeFeedbackResultValidator,
  getFormativeStageStateArgs,
  getFormativeStageStateResultValidator,
  type DeliverFormativeFeedbackResult,
  type GetFormativeFeedbackResult,
  type GetFormativeStageStateResult,
}

const deliverFormativeFeedbackRequestSchema = z.strictObject({
  version: z.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
  idempotencyKey: learnResponseIdempotencyKeySchema,
  responseSlotId: z.string().min(1).max(200),
  expectedSlotRevision: learnRevisionSchema,
  flow: z.enum(['today', 'canvas']),
})

function rejectedReceipt(reasonCode: ResponseRejectionCode): LearnResponseReceipt {
  return {
    kind: 'rejected',
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    reasonCode,
  }
}

function isFormativeStage(stage: string): stage is LearnV2FormativeStage {
  return FORMATIVE_STAGE_SET.has(stage)
}

function parseJsonSafe(raw: string | undefined): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  }
  catch {
    return null
  }
}

function parseBlockClaimOrders(block: Doc<'sessionContentBlocks'>): number[] | null {
  if (!block.claimOrdersJson) return []
  const parsed = parseJsonSafe(block.claimOrdersJson)
  if (!Array.isArray(parsed) || parsed.length > LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSurface) return null
  const result: number[] = []
  const seen = new Set<number>()
  for (const item of parsed) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0 || item >= LEARN_V2_CONTENT_V2_LIMITS.maxClaimsPerSession) {
      return null
    }
    if (seen.has(item)) return null
    seen.add(item)
    result.push(item)
  }
  return result
}

function parseBlockRichBody(block: Doc<'sessionContentBlocks'>): LearnRichContentBody | null {
  const parsed = parseJsonSafe(block.richBodyJson)
  if (!parsed) return null
  const validated = validateLearnRichContent(parsed)
  if (!validated.ok) return null
  return validated.value
}

function parseBlockComparisonGuide(block: Doc<'sessionContentBlocks'>): LearnV2ComparisonGuideMetadata | null {
  if (block.feedbackMode !== 'reference_comparison' || block.evaluationStatus !== 'not_evaluated') {
    return null
  }
  const manifest = parseJsonSafe(block.bindingManifestJson)
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null
  const record = manifest as Record<string, unknown>
  const candidate = record.comparisonGuide && typeof record.comparisonGuide === 'object' && !Array.isArray(record.comparisonGuide)
    ? record.comparisonGuide
    : Array.isArray(record.essentialPoints)
      ? {
          feedbackMode: block.feedbackMode,
          evaluationStatus: block.evaluationStatus,
          essentialPoints: record.essentialPoints,
        }
      : null
  if (!candidate) return null
  const parsed = learnPublicComparisonGuideSchema.safeParse(candidate)
  if (!parsed.success) return null
  return parsed.data
}

function parseBlockFadedPractice(block: Doc<'sessionContentBlocks'>): LearnV2FadedPracticeMetadata | null {
  const raw = parseJsonSafe(block.fadedPracticeJson)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const parsed = learnPublicFadedPracticeGuideSchema.safeParse(raw)
  if (!parsed.success) return null
  return parsed.data
}

function promptLeaksFinalStep(
  promptBody: LearnRichContentBody,
  promptContent: string | undefined,
  finalStepSummary: string,
): boolean {
  const normalizedFinal = normalizeLearnCasePrompt(finalStepSummary)
  if (!normalizedFinal) return true
  const canonicalText = normalizeLearnCasePrompt(canonicalLearnRichContentText(promptBody))
  if (canonicalText.includes(normalizedFinal)) return true
  if (promptContent && normalizeLearnCasePrompt(promptContent).includes(normalizedFinal)) return true
  if (learnCasePromptsMatch(canonicalLearnRichContentText(promptBody), finalStepSummary)) return true
  return false
}

function provenanceLabelForTier(
  tier: 'T0_accepted_evidence' | 'T1_fetched_attributed' | 'T2_illustrative_synthesis',
): 'source_checked' | 'fetched_attributed' | 'not_source_checked' {
  if (tier === 'T0_accepted_evidence') return 'source_checked'
  if (tier === 'T1_fetched_attributed') return 'fetched_attributed'
  return 'not_source_checked'
}

async function resolveLinkedLiveCanvasActivity(
  ctx: ReadCtx,
  userId: string,
  contentId: Id<'sessionContent'>,
  learningVoidId: Id<'learningVoids'>,
) {
  const linked = await findCurrentAdaptiveActivityForSessionContent(ctx, userId, contentId)
  if (!linked) return null
  if (
    linked.thread.userId !== userId
    || linked.thread.deletionStartedAt !== undefined
    || linked.thread.lifecycle === 'ended'
    || linked.thread.lifecycle === 'rollback'
    || linked.thread.learningVoidId !== learningVoidId
  ) {
    return { status: 'invalid' as const, linked }
  }
  return { status: 'live' as const, linked }
}

async function hasOpenTestOnlyCheck(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studySessionId: Id<'studySessions'>,
  pilotScoped: true | undefined,
): Promise<{ blocked: false } | { blocked: true, opportunity: Doc<'learnAssessmentOpportunities'> | null, reasonCode: string }> {
  const sessionOpportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', studySessionId))
    .take(MAX_SESSION_OPPORTUNITIES_READ + 1)
  if (sessionOpportunities.length > MAX_SESSION_OPPORTUNITIES_READ) {
    return { blocked: true, opportunity: null, reasonCode: 'open_check_scan_overflow' }
  }
  for (const row of sessionOpportunities) {
    if (
      !row.submissionId
      && row.phase === 'test_open'
      && row.pilotLearnerCancelledAt === undefined
      && row.pilotScoped === pilotScoped
      && isLearnAssessmentTestOnly(row.purpose)
    ) {
      return { blocked: true, opportunity: row, reasonCode: 'open_test_only_check' }
    }
  }
  const openOpportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_pilotScoped_phase_pilotLearnerCancelledAt_closeAt', q =>
      q.eq('userId', userId)
        .eq('pilotScoped', pilotScoped)
        .eq('phase', 'test_open')
        .eq('pilotLearnerCancelledAt', undefined))
    .take(MAX_OPEN_TEST_ONLY_READ + 1)
  if (openOpportunities.length > MAX_OPEN_TEST_ONLY_READ) {
    return { blocked: true, opportunity: null, reasonCode: 'open_check_scan_overflow' }
  }
  for (const row of openOpportunities) {
    if (
      row.learningVoidId === learningVoidId
      && !row.submissionId
      && row.pilotLearnerCancelledAt === undefined
      && isLearnAssessmentTestOnly(row.purpose)
    ) {
      return { blocked: true, opportunity: row, reasonCode: 'open_test_only_check' }
    }
  }
  return { blocked: false }
}

async function inspectSessionApplications(
  ctx: ReadCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  pilotScoped: true | undefined,
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
): Promise<{
  overflow: boolean
  openOrdinary: Doc<'learnAssessmentOpportunities'> | null
  sealedOrdinary: Doc<'learnAssessmentOpportunities'> | null
}> {
  const rows = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', studySessionId))
    .take(MAX_SESSION_OPPORTUNITIES_READ + 1)
  if (rows.length > MAX_SESSION_OPPORTUNITIES_READ) {
    return { overflow: true, openOrdinary: null, sealedOrdinary: null }
  }
  let openOrdinary: Doc<'learnAssessmentOpportunities'> | null = null
  let sealedOrdinary: Doc<'learnAssessmentOpportunities'> | null = null
  for (const row of rows) {
    if (row.purpose.kind !== 'independent_application') continue
    if (row.pilotScoped !== pilotScoped) continue
    if (!sameStoredTeachingRef(teachingRef, row.teachingExecutionRef)) continue
    if (row.submissionId !== undefined) {
      sealedOrdinary ??= row
    }
    else if (row.phase === 'test_open' && row.pilotLearnerCancelledAt === undefined) {
      openOrdinary ??= row
    }
  }
  return { overflow: false, openOrdinary, sealedOrdinary }
}

async function hasGrantedOpportunityAssistance(
  ctx: ReadCtx,
  userId: string,
  opportunity: Doc<'learnAssessmentOpportunities'>,
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
): Promise<boolean> {
  const exposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
      q.eq('userId', userId).eq('assessmentOpportunityId', opportunity._id).eq('status', 'granted'))
    .take(MAX_OPPORTUNITY_EXPOSURES_READ + 1)
  if (exposures.length > MAX_OPPORTUNITY_EXPOSURES_READ) return false
  const oppPilotScoped = hasStoredPilotScope(opportunity)
  return exposures.some(exposure =>
    exposure._id !== opportunity.deliveryGrantId
    && exposure.purpose !== 'assistance_requested_denied'
    && ['teaching', 'practice', 'feedback'].includes(exposure.purpose)
    && hasStoredPilotScope(exposure) === oppPilotScoped
    && sameStoredTeachingRef(teachingRef, exposure.teachingExecutionRef),
  )
}

async function verifyLiveT0SourceForClaims(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  contentId: Id<'sessionContent'>,
  claimOrders: readonly number[],
  options: {
    expectedEvidenceGroup?: 'primary' | 'retrieval'
    expectedTargetObjectiveId?: Id<'learnObjectives'>
    requireObjectiveSourceLink?: boolean
  } = {},
): Promise<{
  ok: true
  claims: Array<{
    order: number
    claim: string
    provenanceTier: 'T0_accepted_evidence'
    evidenceGroup: 'primary' | 'retrieval'
    targetObjectiveId: Id<'learnObjectives'>
    sourceCount: number
  }>
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
} | { ok: false, reasonCode: 'evidence_unavailable' | 'retrieval_evidence_unavailable' | 'guide_pins_mismatch' }> {
  const failEvidence = options.expectedEvidenceGroup === 'retrieval'
    ? 'retrieval_evidence_unavailable' as const
    : 'evidence_unavailable' as const

  const allClaims = await ctx.db.query('sessionContentClaims')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', contentId))
    .take(MAX_SESSION_CLAIMS_READ + 1)
  if (!allClaims.length || allClaims.length > MAX_SESSION_CLAIMS_READ) {
    return { ok: false, reasonCode: failEvidence }
  }
  const byOrder = new Map<number, Doc<'sessionContentClaims'>>()
  for (const row of allClaims) {
    if (row.userId !== userId || row.sessionContentId !== contentId) {
      return { ok: false, reasonCode: failEvidence }
    }
    byOrder.set(row.order, row)
  }

  let authorizedObjectiveSources: Set<Id<'learnSourceSnapshots'>> | null = null
  if (options.requireObjectiveSourceLink && options.expectedTargetObjectiveId) {
    const links = await ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
        q.eq('userId', userId).eq('objectiveId', options.expectedTargetObjectiveId!))
      .take(MAX_OBJECTIVE_SOURCES_READ + 1)
    if (!links.length || links.length > MAX_OBJECTIVE_SOURCES_READ) {
      return { ok: false, reasonCode: failEvidence }
    }
    authorizedObjectiveSources = new Set<Id<'learnSourceSnapshots'>>()
    for (const link of links) {
      if (link.coverage !== 'gap') {
        authorizedObjectiveSources.add(link.sourceSnapshotId)
      }
    }
    if (!authorizedObjectiveSources.size) {
      return { ok: false, reasonCode: failEvidence }
    }
  }

  const verifiedClaims: Array<{
    order: number
    claim: string
    provenanceTier: 'T0_accepted_evidence'
    evidenceGroup: 'primary' | 'retrieval'
    targetObjectiveId: Id<'learnObjectives'>
    sourceCount: number
  }> = []
  const verifiedSourceIds = new Set<Id<'learnSourceSnapshots'>>()

  for (const claimOrder of claimOrders) {
    const claim = byOrder.get(claimOrder)
    if (!claim) {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }
    if (claim.provenanceTier && claim.provenanceTier !== 'T0_accepted_evidence') {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }
    const evidenceGroup = claim.evidenceGroup ?? (options.expectedEvidenceGroup ?? 'primary')
    if (options.expectedEvidenceGroup && evidenceGroup !== options.expectedEvidenceGroup) {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }
    const targetObjectiveId = claim.targetObjectiveId ?? options.expectedTargetObjectiveId
    if (!targetObjectiveId || (options.expectedTargetObjectiveId && targetObjectiveId !== options.expectedTargetObjectiveId)) {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }

    const supports = await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
      .take(MAX_SUPPORTS_PER_CLAIM + 1)
    if (!supports.length || supports.length > MAX_SUPPORTS_PER_CLAIM) {
      return { ok: false, reasonCode: failEvidence }
    }
    const claimSources = new Set<Id<'learnSourceSnapshots'>>()
    for (const support of supports) {
      const excerpt = await ctx.db.get(support.sourceExcerptId)
      const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
      const source = sourceId ? await ctx.db.get(sourceId) : null
      if (
        !excerpt
        || excerpt.userId !== userId
        || excerpt.evidencePurgedAt !== undefined
        || !source
        || source.userId !== userId
        || source.learningVoidId !== learningVoidId
        || excerpt.sourceSnapshotId !== source._id
        || (support.sourceSnapshotId !== undefined && support.sourceSnapshotId !== source._id)
        || source.status !== 'user_accepted'
        || source.effectiveStatus !== 'user_accepted'
        || source.conflictStatus !== 'clear'
        || source.evidencePurgedAt !== undefined
        || source.rightsStatus === 'prohibited'
        || support.userId !== userId
        || support.sessionContentClaimId !== claim._id
        || support.entailment !== 'entailed'
        || support.conflictStatus !== 'clear'
        || support.evidenceStatus !== 'evidence_available'
        || !support.verifierVersion?.trim()
        || (support.confidence ?? 0) < 0.8
      ) {
        return { ok: false, reasonCode: failEvidence }
      }
      const identity = await ctx.db.get(source.sourceIdentityId)
      if (!identity || identity.userId !== userId || identity.learningVoidId !== learningVoidId || identity.tombstonedAt !== undefined) {
        return { ok: false, reasonCode: failEvidence }
      }
      if (identity.folderDocumentId) {
        const document = await ctx.db.get(identity.folderDocumentId)
        const folder = document && await getLiveFolder(ctx, userId, document.folderId)
        if (!document || document.userId !== userId || document.status !== 'success' || !folder || !documentMatchesSnapshot(document, source)) {
          return { ok: false, reasonCode: failEvidence }
        }
      }
      if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity)) {
        return { ok: false, reasonCode: failEvidence }
      }
      if (!await sourceBodyAvailable(ctx, userId, source._id)) {
        return { ok: false, reasonCode: failEvidence }
      }
      if (authorizedObjectiveSources && !authorizedObjectiveSources.has(source._id)) {
        return { ok: false, reasonCode: failEvidence }
      }
      claimSources.add(source._id)
      verifiedSourceIds.add(source._id)
    }

    verifiedClaims.push({
      order: claim.order,
      claim: claim.claim,
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup,
      targetObjectiveId,
      sourceCount: claimSources.size,
    })
  }

  if (claimOrders.length > 0 && verifiedSourceIds.size === 0) {
    return { ok: false, reasonCode: failEvidence }
  }

  return {
    ok: true,
    claims: verifiedClaims,
    sourceSnapshotIds: [...verifiedSourceIds],
  }
}

async function verifySessionAuthority(
  ctx: ReadCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  flow: Flow,
  teachingGuard?: AnyTeachingTxGuard,
) {
  const session = await getLearnSession(ctx, studySessionId)
  if (!session || session.userId !== userId) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  const root = plan && await ctx.db.get(plan.studyPlanId)
  const blueprint = plan?.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
  const objective = await ctx.db.get(session.primaryObjectiveId)
  const voidRow = plan ? await ctx.db.get(plan.learningVoidId) : null
  const folder = voidRow ? await getLiveFolder(ctx, userId, voidRow.folderId) : null
  const content = session.startedSessionContentId ? await ctx.db.get(session.startedSessionContentId) : null
  if (
    !plan || !root || !blueprint || !objective || !voidRow || !folder || !content
    || plan.userId !== userId || root.userId !== userId || blueprint.userId !== userId
    || objective.userId !== userId || voidRow.userId !== userId || folder.userId !== userId || content.userId !== userId
    || voidRow.status === 'archived'
  ) {
    return null
  }
  if (hasStoredPilotScope(voidRow) && await isRetiringPilot(ctx, { learningVoidId: voidRow._id }, userId)) {
    return null
  }

  const rawRefs = [
    session.teachingExecutionRef,
    plan.teachingExecutionRef,
    root.teachingExecutionRef,
    content.teachingExecutionRef,
    blueprint.teachingExecutionRef,
    voidRow.teachingExecutionRef,
  ]
  let teachingRef: StoredLearnTeachingExecutionRef | undefined
  if (teachingGuard) {
    teachingRef = requireTreatmentTeachingRef(teachingGuard, {
      rawRefs,
      pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan) && !hasStoredPilotScope(root)
        && !hasStoredPilotScope(content) && !hasStoredPilotScope(blueprint)
        && !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
      surface: flow === 'canvas' ? 'canvas' : 'other',
    })
  }
  else if (!isLegacyTeachingAllowed(rawRefs, { surface: flow === 'canvas' ? 'canvas' : 'other' })) {
    return null
  }

  try {
    await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id)
  }
  catch {
    return null
  }
  const authority = await readLearnSessionPlanAuthority(ctx, userId, session, plan, root)
  if (
    !authority
    || typeof authority.recordRevision !== 'number'
    || !['accepted', 'active'].includes(blueprint.status)
    || (plan.blueprintRecordRevision !== undefined && plan.blueprintRecordRevision !== blueprint.recordRevision)
    || objective.blueprintRevisionId !== blueprint._id
    || content.status !== 'published'
    || content.studySessionId !== session._id
    || content.blueprintRevisionId !== blueprint._id
    || content.objectiveId !== objective._id
    || content.studyPlanRevisionId !== plan._id
    || session.startedSessionContentRevision !== content.revision
  ) {
    return null
  }

  return {
    session,
    plan,
    root,
    blueprint,
    objective,
    voidRow,
    folder,
    content,
    teachingRef,
  }
}

type SessionSlotCanvasPins = Extract<
  Extract<Doc<'learnResponseSlots'>, { scopeKind: 'v2' }>['contextPins'],
  { kind: 'session' }
>['canvas']

async function verifyCanvasAccessIfRequired(
  ctx: ReadCtx,
  userId: string,
  contentId: Id<'sessionContent'>,
  learningVoidId: Id<'learningVoids'>,
  flow: Flow,
  slotCanvas: SessionSlotCanvasPins,
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<{
  ok: true
  canvasPins: { threadId: Id<'learningThreads'>, activityId: Id<'learningThreadActivities'> } | null
} | { ok: false, reasonCode: 'unauthorized' | 'evidence_unavailable' | 'phase_d_teaching_disabled' }> {
  if (flow === 'canvas') {
    if (!isPhaseDProgressionEnabled('canvas')) {
      return { ok: false, reasonCode: 'phase_d_teaching_disabled' }
    }
    if (!await hasAdaptiveExperienceAccess(ctx, userId)) {
      return { ok: false, reasonCode: 'unauthorized' }
    }
    const lookup = await resolveLinkedLiveCanvasActivity(ctx, userId, contentId, learningVoidId)
    if (!lookup || lookup.status !== 'live') {
      return { ok: false, reasonCode: 'evidence_unavailable' }
    }
    const { thread, activity } = lookup.linked
    if (teachingGuard) {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, thread.teachingExecutionRef, activity.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity),
        surface: 'canvas',
      })
    }
    else if (!isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })) {
      return { ok: false, reasonCode: 'unauthorized' }
    }
    if (thread.lifecycle === 'paused' || ['ended', 'replaced', 'blocked'].includes(activity.status)) {
      return { ok: false, reasonCode: 'evidence_unavailable' }
    }
    if (!await threadSourceAvailable(ctx, userId, thread)) {
      return { ok: false, reasonCode: 'evidence_unavailable' }
    }
    if (slotCanvas) {
      if (
        slotCanvas.threadId !== thread._id
        || slotCanvas.activityId !== activity._id
        || !matchesLearnCanvasThreadRevision(thread, slotCanvas)
        || activity.planRevision !== slotCanvas.activityRevision
      ) {
        return { ok: false, reasonCode: 'evidence_unavailable' }
      }
    }
    return { ok: true, canvasPins: { threadId: thread._id, activityId: activity._id } }
  }

  if (slotCanvas) {
    const thread = await ctx.db.get(slotCanvas.threadId)
    if (thread && !await threadSourceAvailable(ctx, userId, thread)) {
      return { ok: false, reasonCode: 'evidence_unavailable' }
    }
  }
  return { ok: true, canvasPins: null }
}

async function verifyRetrievalTargetAuthority(
  ctx: ReadCtx,
  userId: string,
  input: {
    session: Doc<'studySessions'>
    blueprint: Doc<'learnBlueprintRevisions'>
    voidRow: Doc<'learningVoids'>
    content: Doc<'sessionContent'>
    slot: Doc<'learnResponseSlots'>
    teachingRef: StoredLearnTeachingExecutionRef | undefined
  },
): Promise<{ ok: true } | { ok: false, reasonCode: 'retrieval_not_applicable' | 'retrieval_target_unknown' | 'retrieval_evidence_unavailable' | 'guide_pins_mismatch' }> {
  const applicability = input.content.retrievalApplicability
  if (applicability === 'not_applicable_no_prior_teaching') {
    return { ok: false, reasonCode: 'retrieval_not_applicable' }
  }
  if (applicability === 'retrieval_target_unknown') {
    return { ok: false, reasonCode: 'retrieval_target_unknown' }
  }
  if (applicability === 'retrieval_evidence_unavailable') {
    return { ok: false, reasonCode: 'retrieval_evidence_unavailable' }
  }
  if (applicability !== 'selected') {
    return { ok: false, reasonCode: 'retrieval_target_unknown' }
  }
  if (input.slot.scopeKind !== 'v2' || !input.slot.targetObjectiveId || input.slot.objectiveId !== input.slot.targetObjectiveId) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  const retrievalLinks = await ctx.db.query('studySessionRetrievalObjectives')
    .withIndex('by_userId_and_studySessionId_and_order', q =>
      q.eq('userId', userId).eq('studySessionId', input.session._id))
    .take(MAX_RETRIEVAL_LINKS_READ + 1)
  if (!retrievalLinks.length || retrievalLinks.length > MAX_RETRIEVAL_LINKS_READ) {
    return { ok: false, reasonCode: 'retrieval_target_unknown' }
  }

  // Consume the first eligible link in its pinned order (#389).
  let selectedLink: Doc<'studySessionRetrievalObjectives'> | null = null
  for (const link of retrievalLinks) {
    if (link.userId !== userId) continue
    if (link.blueprintRevisionId !== undefined && link.blueprintRevisionId !== input.blueprint._id) continue
    const targetObj = await ctx.db.get(link.objectiveId)
    if (!targetObj || targetObj.userId !== userId || targetObj.blueprintRevisionId !== input.blueprint._id) continue
    if (!link.priorDeliveryExposureId) continue
    const priorExposure = await ctx.db.get(link.priorDeliveryExposureId)
    if (
      !priorExposure
      || priorExposure.userId !== userId
      || priorExposure.learningVoidId !== input.voidRow._id
      || priorExposure.objectiveId !== link.objectiveId
      || priorExposure.studySessionId === input.session._id
      || priorExposure._id === input.slot.deliveryExposureId
      || (priorExposure.blueprintRevisionId !== undefined && priorExposure.blueprintRevisionId !== input.blueprint._id)
      || !['granted', 'acknowledged', 'known'].includes(priorExposure.status)
      || !['teaching', 'practice', 'feedback'].includes(priorExposure.purpose)
      || priorExposure.serverTime >= input.slot.createdAt
      || !sameStoredTeachingRef(input.teachingRef, priorExposure.teachingExecutionRef)
    ) {
      continue
    }
    selectedLink = link
    break
  }

  if (!selectedLink || selectedLink.objectiveId !== input.slot.targetObjectiveId) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }
  return { ok: true }
}

async function resolveInstructionalCaseId(
  ctx: ReadCtx,
  userId: string,
  content: Doc<'sessionContent'>,
  caseAlias: string | undefined,
): Promise<{ ok: true, caseId: Id<'learnAssessmentCases'> | undefined } | { ok: false }> {
  if (!caseAlias) return { ok: true, caseId: undefined }
  const caseRow = await ctx.db.query('learnAssessmentCases')
    .withIndex('by_userId_and_caseKey', q => q.eq('userId', userId).eq('caseKey', caseAlias))
    .unique()
  if (!caseRow) return { ok: true, caseId: undefined }
  if (
    caseRow.userId !== userId
    || caseRow.pilotSpaceId !== content.pilotSpaceId
    || caseRow.usageClass === 'measurement_reserved'
    || caseRow.reservedAt !== undefined
    || caseRow.usageClass !== 'instructional'
  ) {
    return { ok: false }
  }
  return { ok: true, caseId: caseRow._id }
}

async function loadSessionFormativeSlots(
  ctx: ReadCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
): Promise<Doc<'learnResponseSlots'>[] | null> {
  const slots = await ctx.db.query('learnResponseSlots')
    .withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', studySessionId))
    .take(MAX_FORMATIVE_SLOTS_READ + 1)
  if (slots.length > MAX_FORMATIVE_SLOTS_READ) return null
  return slots.filter(slot => isFormativeStage(slot.stage) && !slot.slotKey.startsWith('post-seal:'))
}

function findBlockByRole(
  blocks: readonly Doc<'sessionContentBlocks'>[],
  role: LearnTeachingSurfaceRole,
): Doc<'sessionContentBlocks'> | null {
  const matches = blocks.filter(block => block.surfaceRole === role)
  return matches.length === 1 ? matches[0]! : null
}

function stageAppliesInSession(
  stage: LearnV2FormativeStage,
  content: Doc<'sessionContent'>,
  blocks: readonly Doc<'sessionContentBlocks'>[],
  slotsByStage: ReadonlyMap<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>,
): boolean {
  if (stage === 'retrieval') {
    return content.retrievalApplicability === 'selected'
  }
  const promptRole = LEARN_V2_FORMATIVE_STAGE_SURFACES[stage].prompt
  if (blocks.some(block => block.surfaceRole === promptRole)) return true
  return (slotsByStage.get(stage)?.length ?? 0) > 0
}

export async function evaluatePreApplicationFormativeReadiness(
  ctx: ReadCtx,
  userId: string,
  session: Doc<'studySessions'>,
  content: Doc<'sessionContent'>,
  blocks: readonly Doc<'sessionContentBlocks'>[],
): Promise<{
  ready: boolean
  blockingReasons: string[]
  slotsByStage: Map<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>
}> {
  const slots = await loadSessionFormativeSlots(ctx, userId, session._id)
  const slotsByStage = new Map<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>()
  if (!slots) {
    return { ready: false, blockingReasons: ['formative_slot_limit_exceeded'], slotsByStage }
  }
  for (const slot of slots) {
    if (!isFormativeStage(slot.stage)) continue
    const list = slotsByStage.get(slot.stage) ?? []
    list.push(slot)
    slotsByStage.set(slot.stage, list)
  }

  const reasons: string[] = []
  const applicability = content.retrievalApplicability ?? 'retrieval_target_unknown'
  if (applicability === 'retrieval_target_unknown' || applicability === 'retrieval_evidence_unavailable') {
    reasons.push(applicability)
  }
  if (applicability === 'selected') {
    const retrievalSlots = slotsByStage.get('retrieval') ?? []
    if (!retrievalSlots.length) {
      reasons.push('formative_stage_uncommitted_retrieval')
    }
  }

  for (const stage of ['retrieval', 'prediction', 'practice'] as const) {
    const stageSlots = slotsByStage.get(stage) ?? []
    for (const slot of stageSlots) {
      if (slot.status !== 'accepted' || !slot.submissionId) {
        reasons.push(`formative_slot_uncommitted_${stage}`)
      }
      else if (slot.evidenceStatus !== 'available' || slot.invalidatedAt !== undefined) {
        reasons.push(`formative_submission_unavailable_${stage}`)
      }
      else {
        const committed = await ctx.db.get(slot.submissionId)
        if (!committed || committed.userId !== userId || committed.evidenceStatus !== 'available' || committed.invalidatedAt !== undefined) {
          reasons.push(`formative_submission_unavailable_${stage}`)
        }
      }
    }
    const promptRole = LEARN_V2_FORMATIVE_STAGE_SURFACES[stage].prompt
    const hasPromptBlock = blocks.some(block => block.surfaceRole === promptRole)
    if (hasPromptBlock && stageSlots.length === 0) {
      reasons.push(`formative_stage_uncommitted_${stage}`)
    }
  }

  return {
    ready: reasons.length === 0,
    blockingReasons: [...new Set(reasons)],
    slotsByStage,
  }
}

async function collectLiveAcceptedFormativeSlotIds(
  ctx: ReadCtx,
  userId: string,
  slotsByStage: ReadonlyMap<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>,
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
): Promise<Set<Id<'learnResponseSlots'>>> {
  const liveIds = new Set<Id<'learnResponseSlots'>>()
  for (const stageSlots of slotsByStage.values()) {
    for (const slot of stageSlots) {
      if (
        slot.status !== 'accepted'
        || !slot.submissionId
        || slot.evidenceStatus !== 'available'
        || slot.invalidatedAt !== undefined
        || !sameStoredTeachingRef(teachingRef, slot.teachingExecutionRef)
      ) {
        continue
      }
      const response = await ctx.db.get(slot.submissionId)
      if (
        !response
        || response.userId !== userId
        || !('responseSlotId' in response)
        || response.responseSlotId !== slot._id
        || response.evidenceStatus !== 'available'
        || response.invalidatedAt !== undefined
        || !sameStoredTeachingRef(teachingRef, response.teachingExecutionRef)
      ) {
        continue
      }
      liveIds.add(slot._id)
    }
  }
  return liveIds
}

async function verifyPriorStagesCommittedForStage(
  ctx: ReadCtx,
  userId: string,
  stage: LearnV2FormativeStage,
  session: Doc<'studySessions'>,
  content: Doc<'sessionContent'>,
  blocks: readonly Doc<'sessionContentBlocks'>[],
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
): Promise<{ ok: true } | { ok: false, reasonCode: 'stale_stage_state' | 'retrieval_target_unknown' }> {
  if (stage === 'retrieval') return { ok: true }
  const slots = await loadSessionFormativeSlots(ctx, userId, session._id)
  if (!slots) return { ok: false, reasonCode: 'stale_stage_state' }
  const slotsByStage = new Map<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>()
  for (const slot of slots) {
    if (!isFormativeStage(slot.stage)) continue
    const list = slotsByStage.get(slot.stage) ?? []
    list.push(slot)
    slotsByStage.set(slot.stage, list)
  }

  const requiredPriorStages: LearnV2FormativeStage[] =
    stage === 'prediction' ? ['retrieval']
      : stage === 'practice' ? ['retrieval', 'prediction']
        : ['retrieval', 'prediction', 'practice']

  for (const prior of requiredPriorStages) {
    if (!stageAppliesInSession(prior, content, blocks, slotsByStage)) {
      continue
    }
    const priorSlots = slotsByStage.get(prior) ?? []
    if (!priorSlots.length) {
      return { ok: false, reasonCode: 'stale_stage_state' }
    }
    for (const priorSlot of priorSlots) {
      if (
        priorSlot.status !== 'accepted'
        || !priorSlot.submissionId
        || priorSlot.evidenceStatus !== 'available'
        || priorSlot.invalidatedAt !== undefined
        || !sameStoredTeachingRef(teachingRef, priorSlot.teachingExecutionRef)
      ) {
        return { ok: false, reasonCode: 'stale_stage_state' }
      }
      const response = await ctx.db.get(priorSlot.submissionId)
      if (
        !response
        || response.userId !== userId
        || !('responseSlotId' in response)
        || response.responseSlotId !== priorSlot._id
        || response.evidenceStatus !== 'available'
        || response.invalidatedAt !== undefined
        || !sameStoredTeachingRef(teachingRef, response.teachingExecutionRef)
      ) {
        return { ok: false, reasonCode: 'stale_stage_state' }
      }
    }
  }

  return { ok: true }
}

function buildCompactStageStateForSession(
  session: Doc<'studySessions'>,
  content: Doc<'sessionContent'>,
  blocks: readonly Doc<'sessionContentBlocks'>[],
  slotsByStage: ReadonlyMap<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>,
  liveAcceptedSlotIds: ReadonlySet<Id<'learnResponseSlots'>>,
  sealed: boolean,
  activeTestOpen: boolean,
): CompactStageState {
  const statusFor = (stage: LearnV2FormativeStage): CompactStageState['retrieval'] => {
    if (stage === 'retrieval') {
      const applicability = content.retrievalApplicability ?? 'retrieval_target_unknown'
      if (applicability === 'not_applicable_no_prior_teaching') return 'na'
      if (applicability === 'retrieval_target_unknown' || applicability === 'retrieval_evidence_unavailable') return 'blocked'
    }
    if (activeTestOpen) return 'withheld'
    const stageSlots = slotsByStage.get(stage) ?? []
    const applies = stageAppliesInSession(stage, content, blocks, slotsByStage)
    if (!applies) return 'na'
    if (!stageSlots.length) return 'pending'
    const allAcceptedAndLive = stageSlots.every(slot => liveAcceptedSlotIds.has(slot._id))
    if (allAcceptedAndLive) {
      if (stage === 'teach_back' && !sealed) return 'seal_wait'
      return 'released'
    }
    return 'open'
  }

  const retrieval = statusFor('retrieval')
  const prediction = statusFor('prediction')
  const practice = statusFor('practice')
  const teachBack = statusFor('teach_back')

  let stage: CompactStageState['stage']
  if (retrieval === 'open' || retrieval === 'pending') stage = 'retrieval'
  else if (prediction === 'open' || prediction === 'pending') stage = 'prediction'
  else if (practice === 'open' || practice === 'pending') stage = 'practice'
  else if (!sealed) stage = 'independent_application'
  else if (teachBack === 'open' || teachBack === 'pending' || teachBack === 'seal_wait') stage = 'teach_back'
  else stage = 'completed'

  return {
    stage: session.formativeStageState?.stage === 'explanation' && prediction === 'released' && practice === 'open'
      ? 'explanation'
      : stage,
    sealed,
    retrieval,
    prediction,
    practice,
    teachBack,
  }
}

function buildDeliveryStateForProjection(
  compact: CompactStageState,
  content: Doc<'sessionContent'>,
  slotsByStage: ReadonlyMap<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>,
  sealedOpportunity: Doc<'learnAssessmentOpportunities'> | null,
  activeTestOpen: boolean,
): LearnSessionStageDeliveryState {
  const entryFor = (stage: LearnV2FormativeStage, compactStatus: CompactStageState['retrieval']): LearnFormativeStageDeliveryEntry => {
    const status = expandCompactFormativeStageStatus(compactStatus)
    if (status === 'not_applicable' || status === 'blocked_unknown_target') {
      return { status }
    }
    const slot = (slotsByStage.get(stage) ?? [])[0]
    if (status === 'response_accepted_guide_released' && slot?.submissionId) {
      return {
        status: 'response_accepted_guide_released',
        responseSlotId: slot._id,
        submissionId: slot.submissionId,
        guideReleasedAt: slot.feedbackEligibleAt ?? slot.createdAt,
        ...(slot.feedbackDeliveryExposureId ? { guideDeliveryExposureId: slot.feedbackDeliveryExposureId } : {}),
      }
    }
    return {
      status,
      ...(slot ? { responseSlotId: slot._id } : {}),
      ...(slot?.submissionId ? { submissionId: slot.submissionId } : {}),
    }
  }

  const retrievalApplicability = content.retrievalApplicability ?? 'retrieval_target_unknown'
  return parseLearnContract(learnSessionStageDeliveryStateSchema, {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: compact.stage,
    retrievalApplicability,
    activeTestOpen,
    applicationSealed: compact.sealed && sealedOpportunity?.submissionId !== undefined,
    ...(compact.sealed && sealedOpportunity?.submissionId ? { applicationSubmissionId: sealedOpportunity.submissionId } : {}),
    stages: {
      retrieval: entryFor('retrieval', compact.retrieval),
      prediction: entryFor('prediction', compact.prediction),
      practice: entryFor('practice', compact.practice),
      teach_back: entryFor('teach_back', compact.teachBack),
    },
  })
}

async function buildRetainedWorkProjection(
  ctx: ReadCtx,
  userId: string,
  response: Doc<'learnResponses'>,
): Promise<Infer<typeof retainedWorkValidator>> {
  if (response.bodyAvailability === 'purged') {
    return {
      submissionId: response._id,
      acceptedAt: response.acceptedAt,
      bodyAvailability: 'purged',
    }
  }
  const payload = await retainedResponsePayload(ctx, userId, response)
  if (!payload || payload.kind !== 'text') {
    return {
      submissionId: response._id,
      acceptedAt: response.acceptedAt,
      bodyAvailability: 'unavailable',
    }
  }
  return {
    submissionId: response._id,
    acceptedAt: response.acceptedAt,
    bodyAvailability: 'available',
    submittedText: payload.text,
  }
}

async function validateFormativeSlotAndBlocks(
  ctx: ReadCtx,
  userId: string,
  input: {
    slot: Doc<'learnResponseSlots'>
    session: Doc<'studySessions'>
    blueprint: Doc<'learnBlueprintRevisions'>
    voidRow: Doc<'learningVoids'>
    content: Doc<'sessionContent'>
    blocks: readonly Doc<'sessionContentBlocks'>[]
    teachingRef: StoredLearnTeachingExecutionRef | undefined
  },
): Promise<{
  ok: true
  stage: LearnV2FormativeStage
  promptBlock: Doc<'sessionContentBlocks'>
  guideBlock: Doc<'sessionContentBlocks'>
  guideBody: LearnRichContentBody
  guideComparison: LearnV2ComparisonGuideMetadata
  guideFadedPractice: LearnV2FadedPracticeMetadata | null
  guideClaimOrders: number[]
  guideClaims: Array<{
    order: number
    claim: string
    provenanceTier: 'T0_accepted_evidence'
    evidenceGroup: 'primary' | 'retrieval'
    targetObjectiveId: Id<'learnObjectives'>
    sourceCount: number
  }>
  caseId: Id<'learnAssessmentCases'> | undefined
} | {
  ok: false
  reasonCode:
    | 'guide_pins_mismatch'
    | 'evidence_unavailable'
    | 'retrieval_not_applicable'
    | 'retrieval_target_unknown'
    | 'retrieval_evidence_unavailable'
}> {
  const { slot, session, blueprint, voidRow, content, blocks, teachingRef } = input
  if (!isFormativeStage(slot.stage)) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }
  if (
    slot.scopeKind !== 'v2'
    || slot.contextPins.kind !== 'session'
    || slot.learningVoidId !== voidRow._id
    || slot.blueprintRevisionId !== blueprint._id
    || slot.blueprintRecordRevision !== blueprint.recordRevision
    || slot.contextPins.studySessionId !== session._id
    || slot.contextPins.studyPlanRevisionId !== session.studyPlanRevisionId
    || slot.contextPins.sessionContentId !== content._id
    || slot.contextPins.contentRevision !== content.revision
  ) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }
  const stage = slot.stage

  if (
    slot.formativePolicyVersion !== LEARN_V2_FORMATIVE_PRACTICE_VERSION
    || slot.feedbackMode !== 'reference_comparison'
    || slot.evaluationStatus !== 'not_evaluated'
    || slot.confidenceRequested === true
    || !slot.targetObjectiveId
    || !slot.targetRole
    || !slot.promptSurfaceRole
    || !slot.guideSurfaceRole
    || !slot.guideDigest
    || slot.guideRevision === undefined
  ) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  const pinsParsed = learnFormativeSlotTargetPinsSchema.safeParse({
    version: slot.formativePolicyVersion,
    stage,
    slotKey: slot.slotKey,
    blockId: slot.blockId,
    targetObjectiveId: slot.targetObjectiveId,
    targetRole: slot.targetRole,
    promptSurfaceRole: slot.promptSurfaceRole,
    guideSurfaceRole: slot.guideSurfaceRole,
    promptDigest: slot.promptDigest,
    promptRevision: slot.promptRevision,
    guideDigest: slot.guideDigest,
    guideRevision: slot.guideRevision,
    responseFormatVersion: slot.responseFormatVersion,
    deliveryExposureId: slot.deliveryExposureId,
    revision: slot.revision,
    feedbackMode: slot.feedbackMode,
    evaluationStatus: slot.evaluationStatus,
    confidenceRequested: false,
    requiresApplicationSealedBeforeGuide: stage === 'teach_back',
  })
  if (!pinsParsed.success) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  if (stage === 'retrieval') {
    const retrievalCheck = await verifyRetrievalTargetAuthority(ctx, userId, {
      session,
      blueprint,
      voidRow,
      content,
      slot,
      teachingRef,
    })
    if (!retrievalCheck.ok) return retrievalCheck
  }
  else if (slot.targetObjectiveId !== session.primaryObjectiveId || (slot.scopeKind === 'v2' && slot.objectiveId !== session.primaryObjectiveId)) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  const expectedSurfaces = LEARN_V2_FORMATIVE_STAGE_SURFACES[stage]
  const promptBlock = findBlockByRole(blocks, expectedSurfaces.prompt)
  const guideBlock = findBlockByRole(blocks, expectedSurfaces.guide)
  if (!promptBlock || !guideBlock) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  if (
    promptBlock.surfaceId !== slot.blockId
    || promptBlock.targetObjectiveId !== slot.targetObjectiveId
    || promptBlock.canonicalTextDigest !== slot.promptDigest
  ) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }
  const promptBody = parseBlockRichBody(promptBlock)
  if (!promptBody) {
    return { ok: false, reasonCode: 'evidence_unavailable' }
  }
  const computedPromptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(promptBody, null))
  if (computedPromptDigest !== slot.promptDigest) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  if (
    guideBlock.targetObjectiveId !== slot.targetObjectiveId
    || guideBlock.provenanceTier !== 'T0_accepted_evidence'
    || guideBlock.canonicalTextDigest !== slot.guideDigest
    || guideBlock.feedbackMode !== 'reference_comparison'
    || guideBlock.evaluationStatus !== 'not_evaluated'
  ) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }
  const guideBody = parseBlockRichBody(guideBlock)
  const guideComparison = parseBlockComparisonGuide(guideBlock)
  if (!guideBody || !guideComparison) {
    return { ok: false, reasonCode: 'evidence_unavailable' }
  }
  const computedGuideDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(guideBody, guideComparison))
  if (computedGuideDigest !== slot.guideDigest) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  if (content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) {
    const practicePromptDigest = stage === 'practice' ? computedPromptDigest : null
    if (
      !hasExactServerIssuedLearnV2SurfaceIds({
        role: expectedSurfaces.prompt,
        surfaceId: promptBlock.surfaceId,
        caseAlias: promptBlock.caseAlias,
        canonicalTextDigest: computedPromptDigest,
        practicePromptCanonicalTextDigest: practicePromptDigest,
      })
      || !hasExactServerIssuedLearnV2SurfaceIds({
        role: expectedSurfaces.guide,
        surfaceId: guideBlock.surfaceId,
        caseAlias: guideBlock.caseAlias,
        canonicalTextDigest: computedGuideDigest,
        practicePromptCanonicalTextDigest: practicePromptDigest,
      })
    ) {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }
  }

  let guideFadedPractice: LearnV2FadedPracticeMetadata | null = null
  if (stage === 'practice') {
    const promptFaded = parseBlockFadedPractice(promptBlock)
    const guideFaded = parseBlockFadedPractice(guideBlock)
    if (
      !promptFaded
      || !guideFaded
      || promptBlock.caseRole !== 'faded_practice_p'
      || guideBlock.caseRole !== 'faded_practice_p'
      || promptFaded.totalSteps !== guideFaded.totalSteps
      || promptFaded.suppliedStepCount !== guideFaded.suppliedStepCount
      || promptFaded.omittedStepIndexes.join(',') !== guideFaded.omittedStepIndexes.join(',')
      || promptFaded.finalStepSummary !== guideFaded.finalStepSummary
    ) {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }
    if (promptLeaksFinalStep(promptBody, promptBlock.content, promptFaded.finalStepSummary)) {
      return { ok: false, reasonCode: 'guide_pins_mismatch' }
    }
    guideFadedPractice = guideFaded
  }

  const promptClaimOrders = parseBlockClaimOrders(promptBlock)
  const guideClaimOrders = parseBlockClaimOrders(guideBlock)
  if (!promptClaimOrders || !guideClaimOrders || !guideClaimOrders.length) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }
  const guideSegmentClaims = new Set(guideBody.segments.flatMap(segment => segment.claimOrders))
  if (
    guideSegmentClaims.size !== guideClaimOrders.length
    || guideClaimOrders.some(order => !guideSegmentClaims.has(order))
  ) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  if (
    isContentPublicSourceAuthorityRequired(content, blueprint, voidRow)
    && !(await verifySessionContentPublicSourcesLive(ctx, userId, content, voidRow._id, {
      blueprint,
      learningVoid: voidRow,
    })).ok
  ) {
    return { ok: false, reasonCode: stage === 'retrieval' ? 'retrieval_evidence_unavailable' : 'evidence_unavailable' }
  }

  const evidenceGroup = stage === 'retrieval' ? 'retrieval' as const : 'primary' as const
  if (stage === 'retrieval') {
    if (!promptClaimOrders.length) {
      return { ok: false, reasonCode: 'retrieval_evidence_unavailable' }
    }
    const promptEvidence = await verifyLiveT0SourceForClaims(ctx, userId, voidRow._id, content._id, promptClaimOrders, {
      expectedEvidenceGroup: 'retrieval',
      expectedTargetObjectiveId: slot.targetObjectiveId,
      requireObjectiveSourceLink: true,
    })
    if (!promptEvidence.ok) return promptEvidence
  }

  const guideEvidence = await verifyLiveT0SourceForClaims(ctx, userId, voidRow._id, content._id, guideClaimOrders, {
    expectedEvidenceGroup: evidenceGroup,
    expectedTargetObjectiveId: slot.targetObjectiveId,
    requireObjectiveSourceLink: stage === 'retrieval',
  })
  if (!guideEvidence.ok) return guideEvidence

  const caseLookup = await resolveInstructionalCaseId(ctx, userId, content, guideBlock.caseAlias ?? promptBlock.caseAlias)
  if (!caseLookup.ok) {
    return { ok: false, reasonCode: 'guide_pins_mismatch' }
  }

  return {
    ok: true,
    stage,
    promptBlock,
    guideBlock,
    guideBody,
    guideComparison,
    guideFadedPractice,
    guideClaimOrders,
    guideClaims: guideEvidence.claims,
    caseId: caseLookup.caseId,
  }
}

/**
 * Atomically provisions real server-pinned formative `learnResponseSlots` and
 * prompt-delivery `learnAssessmentExposures` for a published Phase D v2 lesson.
 *
 * Idempotently skips any formative stage that already has a live slot bound to
 * the same `(sessionContentId, contentRevision, teachingExecutionRef)`.
 * Strictly enforces server-issued `srv_surface_*` / `srv_case_*` IDs, exact
 * canonical prompt/guide digests, and T0 reference-comparison pins.
 */
export async function provisionPhaseDFormativeSlotsForSession(
  ctx: MutationCtx,
  userId: string,
  params: {
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    plan: Doc<'studyPlanRevisions'>
    session: Doc<'studySessions'>
    sessionRevision: number
    content: Doc<'sessionContent'>
    blocks: readonly Doc<'sessionContentBlocks'>[]
    teachingExecutionRef?: StoredLearnTeachingExecutionRef
    now: number
  },
): Promise<{ provisionedStageSlots: Partial<Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>> }> {
  const provisionedStageSlots: Partial<Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>> = {}
  const { learningVoid, blueprint, plan, session, sessionRevision, content, blocks, teachingExecutionRef, now } = params
  if (content.contentVersion !== LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) {
    return { provisionedStageSlots }
  }
  if (hasStoredPilotScope(learningVoid) || hasStoredPilotScope(session) || hasStoredPilotScope(content)) {
    return { provisionedStageSlots }
  }
  const contentInputDigest = content.inputDigest?.trim()
  const generatorVersion = content.generatorVersion?.trim()
  if (!contentInputDigest || !generatorVersion) {
    return { provisionedStageSlots }
  }

  const existingSlots = await loadSessionFormativeSlots(ctx, userId, session._id)
  if (!existingSlots) {
    return { provisionedStageSlots }
  }
  const existingStageSet = new Set<LearnV2FormativeStage>()
  for (const slot of existingSlots) {
    if (
      slot.scopeKind === 'v2'
      && isFormativeStage(slot.stage)
      && slot.contextPins.kind === 'session'
      && slot.contextPins.sessionContentId === content._id
      && slot.contextPins.contentRevision === content.revision
      && sameStoredTeachingRef(teachingExecutionRef, slot.teachingExecutionRef)
    ) {
      existingStageSet.add(slot.stage)
    }
  }

  const practicePromptBlock = findBlockByRole(blocks, 'practice_prompt')
  const practicePromptBody = practicePromptBlock ? parseBlockRichBody(practicePromptBlock) : null
  const practicePromptDigest = practicePromptBody
    ? sha256LearnDigest(canonicalLearnV2SurfaceText(practicePromptBody, null))
    : null

  for (const stage of LEARN_V2_FORMATIVE_STAGES) {
    if (existingStageSet.has(stage)) continue
    if (stage === 'retrieval' && content.retrievalApplicability !== 'selected') continue

    const expectedSurfaces = LEARN_V2_FORMATIVE_STAGE_SURFACES[stage]
    const promptBlock = findBlockByRole(blocks, expectedSurfaces.prompt)
    const guideBlock = findBlockByRole(blocks, expectedSurfaces.guide)
    if (!promptBlock || !guideBlock) continue

    const promptBody = parseBlockRichBody(promptBlock)
    const guideBody = parseBlockRichBody(guideBlock)
    const guideComparison = parseBlockComparisonGuide(guideBlock)
    if (!promptBody || !guideBody || !guideComparison) continue

    const promptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(promptBody, null))
    const guideDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(guideBody, guideComparison))
    if (
      promptBlock.canonicalTextDigest !== promptDigest
      || guideBlock.canonicalTextDigest !== guideDigest
      || !promptBlock.surfaceId
      || !guideBlock.surfaceId
      || guideBlock.provenanceTier !== 'T0_accepted_evidence'
      || guideBlock.feedbackMode !== 'reference_comparison'
      || guideBlock.evaluationStatus !== 'not_evaluated'
    ) {
      continue
    }

    const stagePracticeDigest = stage === 'practice' ? promptDigest : practicePromptDigest
    if (
      !hasExactServerIssuedLearnV2SurfaceIds({
        role: expectedSurfaces.prompt,
        surfaceId: promptBlock.surfaceId,
        caseAlias: promptBlock.caseAlias,
        canonicalTextDigest: promptDigest,
        practicePromptCanonicalTextDigest: stagePracticeDigest,
      })
      || !hasExactServerIssuedLearnV2SurfaceIds({
        role: expectedSurfaces.guide,
        surfaceId: guideBlock.surfaceId,
        caseAlias: guideBlock.caseAlias,
        canonicalTextDigest: guideDigest,
        practicePromptCanonicalTextDigest: stagePracticeDigest,
      })
    ) {
      continue
    }

    const targetObjectiveId = promptBlock.targetObjectiveId
    if (!targetObjectiveId || guideBlock.targetObjectiveId !== targetObjectiveId) continue
    if (stage !== 'retrieval' && targetObjectiveId !== session.primaryObjectiveId) continue

    const targetObjective = await ctx.db.get(targetObjectiveId)
    if (
      !targetObjective
      || targetObjective.userId !== userId
      || targetObjective.blueprintRevisionId !== blueprint._id
      || typeof targetObjective.assessmentContract !== 'object'
      || targetObjective.assessmentContract === null
    ) {
      continue
    }
    const targetDepth = targetObjective.depth ?? 'working'

    const assessmentContractDigest = await privacyDigest(targetObjective.assessmentContract)
    const targetRole = stage === 'retrieval'
      ? (targetObjective._id === session.primaryObjectiveId ? 'primary_objective' as const : 'prior_objective' as const)
      : 'primary_objective' as const
    const slotKey = `formative:${stage}:r${content.revision}`
    const promptCanonicalText = canonicalLearnV2SurfaceText(promptBody, null)
    const promptFingerprints = await normalizedInstructionalCaseFingerprints(
      promptCanonicalText,
      equalGroupsTeachingSolution(generatorVersion, promptCanonicalText),
    )
    let matchedCase: Doc<'learnAssessmentCases'> | null = null
    if (promptBlock.caseAlias) {
      const byKey = await ctx.db
        .query('learnAssessmentCases')
        .withIndex('by_userId_and_caseKey', q => q.eq('userId', userId).eq('caseKey', promptBlock.caseAlias!))
        .unique()
      if (
        byKey
        && byKey.pilotSpaceId === content.pilotSpaceId
        && byKey.usageClass !== 'measurement_reserved'
        && byKey.reservedAt === undefined
        && byKey.scenarioFingerprint === promptFingerprints.scenarioFingerprint
        && byKey.solutionFingerprint === promptFingerprints.solutionFingerprint
      ) {
        matchedCase = byKey
      }
    }
    if (!matchedCase) {
      const byPair = await assessmentCasesForPair(ctx, userId, promptFingerprints, content.pilotSpaceId)
      const eligible = byPair.filter(row => row.usageClass !== 'measurement_reserved' && row.reservedAt === undefined)
      if (eligible.length === 1) {
        matchedCase = eligible[0]!
      }
    }
    const deliveryReceiptHash = await computeFormativePromptScenarioReceiptHash(promptFingerprints.scenarioFingerprint)

    const promptDeliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      serverTime: now,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      objectiveId: targetObjective._id,
      studySessionId: session._id,
      ...(matchedCase ? { caseId: matchedCase._id } : {}),
      purpose: stage === 'practice' ? 'practice' : 'teaching',
      status: 'granted',
      projectionDigest: promptDigest,
      deliveryReceiptHash,
      policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
      provenanceVersion: 'learn-v2.slot-prompt-delivery.v1',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    })

    learnFormativeSlotTargetPinsSchema.parse({
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      stage,
      slotKey,
      blockId: promptBlock.surfaceId,
      targetObjectiveId: targetObjective._id,
      targetRole,
      promptSurfaceRole: expectedSurfaces.prompt,
      guideSurfaceRole: expectedSurfaces.guide,
      promptDigest,
      promptRevision: content.revision,
      guideDigest,
      guideRevision: content.revision,
      responseFormatVersion: 'learn-v2.short-text.v1',
      deliveryExposureId: promptDeliveryExposureId,
      revision: 1,
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      confidenceRequested: false,
      requiresApplicationSealedBeforeGuide: stage === 'teach_back',
    })

    const slotId = await ctx.db.insert('learnResponseSlots', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      evidenceStatus: 'available',
      scopeKind: 'v2',
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      objectiveId: targetObjective._id,
      blueprintRecordRevision: blueprint.recordRevision,
      assessmentContractVersion: targetObjective.assessmentContract.version,
      assessmentContractDigest,
      depth: targetDepth,
      contextPins: {
        kind: 'session',
        studyPlanId: plan.studyPlanId,
        studyPlanRevisionId: plan._id,
        planRevision: plan.revision,
        planRecordRevision: plan.recordRevision ?? 1,
        studySessionId: session._id,
        sessionRevision,
        sessionContentId: content._id,
        contentRevision: content.revision,
        contentInputDigest,
        generatorVersion,
      },
      stage,
      slotKey,
      blockId: promptBlock.surfaceId,
      promptDigest,
      promptRevision: content.revision,
      responseFormatVersion: 'learn-v2.short-text.v1',
      deliveryExposureId: promptDeliveryExposureId,
      revision: 1,
      status: 'open',
      confidenceRequested: false,
      targetObjectiveId: targetObjective._id,
      targetRole,
      promptSurfaceRole: expectedSurfaces.prompt,
      guideSurfaceRole: expectedSurfaces.guide,
      guideDigest,
      guideRevision: content.revision,
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      formativePolicyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    })
    provisionedStageSlots[stage] = slotId
  }

  return { provisionedStageSlots }
}

async function isPhaseDFormativeSlotRow(
  ctx: ReadCtx,
  slot: Doc<'learnResponseSlots'> | null,
): Promise<boolean> {
  if (!slot) return false
  if (slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') return false
  if (!isFormativeStage(slot.stage) || slot.slotKey.startsWith('post-seal:')) return false
  if (slot.formativePolicyVersion === LEARN_V2_FORMATIVE_PRACTICE_VERSION) return true
  const [session, content] = await Promise.all([
    getLearnSession(ctx, slot.contextPins.studySessionId),
    ctx.db.get(slot.contextPins.sessionContentId),
  ])
  if (!session) return false
  return isProspectivePhaseDSession(session, content)
}

async function findLiveFormativeResponseReceipt(
  ctx: MutationCtx,
  userId: string,
  idempotencyKey: string,
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
): Promise<
  | { status: 'none' }
  | { status: 'foreign_cohort' }
  | { status: 'live', receipt: Doc<'learnResponseCommandReceipts'> }
> {
  const keyHash = await privacyDigest(idempotencyKey)
  const receipt = await ctx.db.query('learnResponseCommandReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', keyHash))
    .unique()
  if (!receipt) return { status: 'none' }
  if (!sameStoredTeachingRef(teachingRef, receipt.teachingExecutionRef)) {
    return { status: 'foreign_cohort' }
  }
  if (isExpiredLearnRejectionReceipt(receipt, Date.now())) {
    return { status: 'none' }
  }
  return { status: 'live', receipt }
}

async function saveFormativeRejectionReceipt(
  ctx: MutationCtx,
  userId: string,
  slot: Doc<'learnResponseSlots'>,
  idempotencyKey: string,
  requestDigest: string,
  reasonCode: ResponseRejectionCode,
  teachingRef: StoredLearnTeachingExecutionRef | undefined,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnResponseReceipt> {
  if (
    !LEARN_MEASUREMENT_CAPABILITIES.responses
    || slot.scopeKind !== 'v2'
    || !learnResponseIdempotencyKeySchema.safeParse(idempotencyKey).success
  ) {
    return rejectedReceipt(reasonCode)
  }
  const idempotencyKeyHash = await privacyDigest(idempotencyKey)
  const existing = await ctx.db.query('learnResponseCommandReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', idempotencyKeyHash))
    .unique()
  const now = Date.now()
  if (existing) {
    if (!sameStoredTeachingRef(teachingRef, existing.teachingExecutionRef)) {
      if (teachingGuard) throw new LearnTeachingUnavailableError()
      return rejectedReceipt('unavailable')
    }
    if (!isExpiredLearnRejectionReceipt(existing, now)) {
      return rejectedReceipt(reasonCode)
    }
    const learningVoid = await ctx.db.get(slot.learningVoidId)
    const pilotScoped = learningVoid && hasStoredPilotScope(learningVoid) ? true : undefined
    const deleteCtx = pilotScoped ? await withPilotMembership(ctx, userId, slot.learningVoidId) : ctx
    await deleteCtx.db.delete(existing._id)
  }
  const learningVoid = await ctx.db.get(slot.learningVoidId)
  const pilotScoped = learningVoid && hasStoredPilotScope(learningVoid) ? true : undefined
  const recent = await ctx.db.query('learnResponseCommandReceipts')
    .withIndex('by_userId_and_pilotScoped', q =>
      q.eq('userId', userId).eq('pilotScoped', pilotScoped).gte('_creationTime', now - 60_000))
    .take(8)
  if (recent.length < 8) {
    if (pilotScoped) ctx = await withPilotMembership(ctx, userId, slot.learningVoidId)
    await ctx.db.insert('learnResponseCommandReceipts', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      learningVoidId: slot.learningVoidId,
      ...(slot.contextPins.kind === 'session' && slot.contextPins.canvas ? { threadId: slot.contextPins.canvas.threadId } : {}),
      idempotencyKeyHash,
      requestDigest,
      commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: slot._id },
      result: { kind: 'rejected', reasonCode },
      expiresAt: now + REJECTION_RETENTION_MS,
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
    })
  }
  return rejectedReceipt(reasonCode)
}

function mapFormativeReasonToResponseRejection(
  reasonCode:
    | 'guide_pins_mismatch'
    | 'evidence_unavailable'
    | 'retrieval_not_applicable'
    | 'retrieval_target_unknown'
    | 'retrieval_evidence_unavailable'
    | 'stale_stage_state'
    | 'unauthorized'
    | 'phase_d_teaching_disabled',
): ResponseRejectionCode {
  switch (reasonCode) {
    case 'phase_d_teaching_disabled':
      return 'disabled'
    case 'unauthorized':
      return 'unauthorized'
    case 'evidence_unavailable':
    case 'retrieval_evidence_unavailable':
      return 'evidence_unavailable'
    case 'stale_stage_state':
      return 'stale_revision'
    case 'retrieval_not_applicable':
    case 'retrieval_target_unknown':
      return 'unavailable'
    case 'guide_pins_mismatch':
      return 'pins_mismatch'
  }
}

function validateFormativeTextEntry(entry: {
  payload: { kind: string, text?: string }
  confidence?: number
}): ResponseRejectionCode | null {
  if (entry.confidence !== undefined) return 'confidence_not_requested'
  if (entry.payload.kind !== 'text') return 'invalid_payload'
  const text = entry.payload.text
  if (typeof text !== 'string' || text.trim().length === 0) return 'empty_response'
  if (text.length > 12_000) return 'payload_too_large'
  try {
    learnSerializedBytes(entry.payload, LEARN_V2_RESPONSE_LIMITS.maxResponseBytes)
  }
  catch (error) {
    if (error instanceof LearnInputValidationError) return 'payload_too_large'
    throw error
  }
  return null
}

/**
 * Wraps Phase C's canonical `acceptLearnResponseForOwner` with Phase D10 formative
 * slot validation, transactional prerequisite verification, feedback eligibility marking,
 * and compact `studySessions.formativeStageState` progression.
 *
 * When both Phase C responses and Phase D progression are off, executes ZERO extra
 * DB reads or writes and delegates directly to the base Phase C handler.
 */
export async function acceptPhaseDFormativeResponseForOwner(
  ctx: MutationCtx,
  tokenIdentifier: string,
  input: LearnV2AcceptResponseCommand,
  baseAccept: (
    ctx: MutationCtx,
    tokenIdentifier: string,
    input: LearnV2AcceptResponseCommand,
    teachingGuard?: AnyTeachingTxGuard,
  ) => Promise<LearnResponseReceipt>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnResponseReceipt> {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !isAnyPhaseDProgressionEnabled()) {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }

  const isBundle = 'teachBack' in input && 'application' in input
  const isSingleSlot = 'response' in input && 'responseSlotId' in input.response.target

  // Case A: Single assessment opportunity on a Phase D session -> if it seals the application
  // and a teach_back slot was already accepted earlier, unlock teach_back feedback eligibility atomically.
  if ('response' in input && 'assessmentOpportunityId' in input.response.target) {
    const targetId = input.response.target.assessmentOpportunityId
    const opportunityBefore = await ctx.db.get(targetId)
    const existedBefore = opportunityBefore?.submissionId !== undefined
    const receipt = await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
    if (
      receipt.kind === 'accepted'
      && !existedBefore
      && opportunityBefore
      && opportunityBefore.userId === tokenIdentifier
      && opportunityBefore.purpose.kind === 'independent_application'
      && opportunityBefore.contextPins.kind === 'session'
    ) {
      const flow: Flow = opportunityBefore.contextPins.canvas ? 'canvas' : 'today'
      if (isPhaseDProgressionEnabled(flow)) {
        const session = await getLearnSession(ctx, opportunityBefore.contextPins.studySessionId)
        const content = await ctx.db.get(opportunityBefore.contextPins.sessionContentId)
        if (
          session
          && content
          && isProspectivePhaseDSession(session, content)
          && hasStoredPilotScope(opportunityBefore) === hasStoredPilotScope(session)
          && sameStoredTeachingRef(opportunityBefore.teachingExecutionRef, session.teachingExecutionRef)
          && sameStoredTeachingRef(opportunityBefore.teachingExecutionRef, content.teachingExecutionRef)
        ) {
          const slots = await loadSessionFormativeSlots(ctx, tokenIdentifier, session._id)
          const acceptedTeachBack = slots?.find(
            slot =>
              slot.stage === 'teach_back'
              && slot.status === 'accepted'
              && slot.submissionId !== undefined
              && slot.evidenceStatus === 'available'
              && slot.invalidatedAt === undefined
              && sameStoredTeachingRef(opportunityBefore.teachingExecutionRef, slot.teachingExecutionRef),
          )
          if (acceptedTeachBack && acceptedTeachBack.submissionId && acceptedTeachBack.feedbackEligibleAt === undefined) {
            const tbResponse = await ctx.db.get(acceptedTeachBack.submissionId)
            if (
              tbResponse
              && tbResponse.userId === tokenIdentifier
              && 'responseSlotId' in tbResponse
              && tbResponse.responseSlotId === acceptedTeachBack._id
              && tbResponse.evidenceStatus === 'available'
              && tbResponse.invalidatedAt === undefined
              && sameStoredTeachingRef(opportunityBefore.teachingExecutionRef, tbResponse.teachingExecutionRef)
            ) {
              const pilotCtx = await withStoredPilotMembership(ctx, { ...opportunityBefore, learningVoidId: opportunityBefore.learningVoidId })
              await pilotCtx.db.patch(acceptedTeachBack._id, { feedbackEligibleAt: receipt.acceptedAt })
              if (session.formativeStageState) {
                await patchLearnSession(pilotCtx, session, {
                  formativeStageState: {
                    ...session.formativeStageState,
                    sealed: true,
                    teachBack: 'released',
                    stage: 'teach_back',
                  },
                })
              }
            }
          }
        }
      }
    }
    return receipt
  }

  if (!isBundle && !isSingleSlot) {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }

  const slotEntry = isBundle ? input.teachBack : input.response
  const slotId = (slotEntry.target as { responseSlotId: Id<'learnResponseSlots'> }).responseSlotId
  const slot = await ctx.db.get(slotId)
  if (!slot || slot.userId !== tokenIdentifier) {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }
  if (!await isPhaseDFormativeSlotRow(ctx, slot)) {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }
  if (slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }

  const flow: Flow = slot.contextPins.canvas ? 'canvas' : 'today'
  if (!isPhaseDProgressionEnabled(flow)) {
    return disabledResponseReceipt()
  }

  // Enforce access, session authority, and cohort BEFORE any text validation or receipt persistence.
  if (!await hasLearnV2Access(ctx, tokenIdentifier)) {
    return rejectedReceipt('unauthorized')
  }

  let scope: Awaited<ReturnType<typeof verifySessionAuthority>>
  try {
    scope = await verifySessionAuthority(ctx, tokenIdentifier, slot.contextPins.studySessionId, flow, teachingGuard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) throw error
    throw error
  }
  if (!scope) {
    return rejectedReceipt('unavailable')
  }
  const { session, blueprint, voidRow, content, teachingRef } = scope

  if (!sameStoredTeachingRef(teachingRef, slot.teachingExecutionRef)) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    return rejectedReceipt('unauthorized')
  }

  const canvasCheck = await verifyCanvasAccessIfRequired(
    ctx,
    tokenIdentifier,
    content._id,
    voidRow._id,
    flow,
    slot.contextPins.canvas,
    teachingRef,
    teachingGuard,
  )
  if (!canvasCheck.ok) {
    return rejectedReceipt(mapFormativeReasonToResponseRejection(canvasCheck.reasonCode))
  }

  const idempotencyKeyValid = typeof input.idempotencyKey === 'string'
    && learnResponseIdempotencyKeySchema.safeParse(input.idempotencyKey).success

  const request = input
  try {
    learnSerializedBytes(request, LEARN_V2_RESPONSE_LIMITS.maxEnvelopeBytes)
  }
  catch (error) {
    if (error instanceof LearnInputValidationError) return rejectedReceipt('payload_too_large')
    throw error
  }
  const requestDigest = await privacyDigest(input)
  const textError = validateFormativeTextEntry(slotEntry)

  // Replay live idempotency receipts (including blank/oversized rejections without crashing baseAccept's Zod schema)
  // and delegate accepted replays / already-accepted valid slots to Phase C's canonical ledger.
  if (idempotencyKeyValid) {
    const liveReceiptLookup = await findLiveFormativeResponseReceipt(ctx, tokenIdentifier, input.idempotencyKey, teachingRef)
    if (liveReceiptLookup.status === 'foreign_cohort') {
      if (teachingGuard) throw new LearnTeachingUnavailableError()
      return rejectedReceipt('unavailable')
    }
    if (liveReceiptLookup.status === 'live') {
      const liveReceipt = liveReceiptLookup.receipt
      if (liveReceipt.result.kind === 'rejected') {
        if (liveReceipt.requestDigest === requestDigest) {
          const parsed = learnResponseReceiptSchema.safeParse({
            kind: 'rejected',
            version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
            reasonCode: liveReceipt.result.reasonCode,
          })
          return parsed.success ? parsed.data : rejectedReceipt('unavailable')
        }
        return rejectedReceipt('idempotency_conflict')
      }
      if (textError) {
        return rejectedReceipt('idempotency_conflict')
      }
      if (
        liveReceipt.commandVersion !== LEARN_V2_RESPONSE_CONTRACT_VERSION
        || liveReceipt.requestDigest !== requestDigest
      ) {
        return rejectedReceipt('idempotency_conflict')
      }
      if (slot.evidenceStatus !== 'available' || slot.invalidatedAt !== undefined) {
        return rejectedReceipt('evidence_unavailable')
      }
      const replayDeliveryExposure = await ctx.db.get(slot.deliveryExposureId)
      if (
        !replayDeliveryExposure
        || replayDeliveryExposure.userId !== tokenIdentifier
        || !['granted', 'acknowledged', 'known'].includes(replayDeliveryExposure.status)
        || replayDeliveryExposure.purpose === 'assistance_requested_denied'
        || replayDeliveryExposure.learningVoidId !== voidRow._id
        || replayDeliveryExposure.blueprintRevisionId !== blueprint._id
        || replayDeliveryExposure.objectiveId !== slot.objectiveId
        || replayDeliveryExposure.projectionDigest !== slot.promptDigest
        || replayDeliveryExposure.assessmentOpportunityId !== undefined
        || !sameStoredTeachingRef(teachingRef, replayDeliveryExposure.teachingExecutionRef)
      ) {
        return rejectedReceipt('evidence_unavailable')
      }
      if (slot.submissionId !== undefined) {
        const replayResponse = await ctx.db.get(slot.submissionId)
        if (
          !replayResponse
          || replayResponse.userId !== tokenIdentifier
          || replayResponse.evidenceStatus !== 'available'
          || replayResponse.invalidatedAt !== undefined
          || replayResponse.bodyAvailability !== 'available'
          || !sameStoredTeachingRef(teachingRef, replayResponse.teachingExecutionRef)
        ) {
          return rejectedReceipt('evidence_unavailable')
        }
      }
      const replayBlocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', tokenIdentifier).eq('sessionContentId', content._id))
        .take(MAX_SESSION_BLOCKS_READ + 1)
      if (!replayBlocks.length || replayBlocks.length > MAX_SESSION_BLOCKS_READ) {
        return rejectedReceipt('evidence_unavailable')
      }
      const replayValidated = await validateFormativeSlotAndBlocks(ctx, tokenIdentifier, {
        slot,
        session,
        blueprint,
        voidRow,
        content,
        blocks: replayBlocks,
        teachingRef,
      })
      if (!replayValidated.ok) {
        return rejectedReceipt(mapFormativeReasonToResponseRejection(replayValidated.reasonCode))
      }
      return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
    }
  }
  if (slot.submissionId !== undefined || slot.status !== 'open') {
    if (textError) {
      return rejectedReceipt(textError)
    }
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }

  if (textError) {
    if (idempotencyKeyValid) {
      return await saveFormativeRejectionReceipt(ctx, tokenIdentifier, slot, input.idempotencyKey, requestDigest, textError, teachingRef, teachingGuard)
    }
    return rejectedReceipt(textError)
  }

  if (slotEntry.expectedRevision !== slot.revision) {
    return await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  }

  const voidPilotScoped = hasStoredPilotScope(voidRow) ? true : undefined

  // Deny formative acceptance while a test-only check is open.
  const activeTestOnly = await hasOpenTestOnlyCheck(
    ctx,
    tokenIdentifier,
    voidRow._id,
    session._id,
    voidPilotScoped,
  )
  if (activeTestOnly.blocked) {
    return await saveFormativeRejectionReceipt(ctx, tokenIdentifier, slot, input.idempotencyKey, requestDigest, 'unavailable', teachingRef, teachingGuard)
  }

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', tokenIdentifier).eq('sessionContentId', content._id))
    .take(MAX_SESSION_BLOCKS_READ + 1)
  if (!blocks.length || blocks.length > MAX_SESSION_BLOCKS_READ) {
    return await saveFormativeRejectionReceipt(ctx, tokenIdentifier, slot, input.idempotencyKey, requestDigest, 'evidence_unavailable', teachingRef, teachingGuard)
  }

  const validated = await validateFormativeSlotAndBlocks(ctx, tokenIdentifier, {
    slot,
    session,
    blueprint,
    voidRow,
    content,
    blocks,
    teachingRef,
  })
  if (!validated.ok) {
    return await saveFormativeRejectionReceipt(
      ctx,
      tokenIdentifier,
      slot,
      input.idempotencyKey,
      requestDigest,
      mapFormativeReasonToResponseRejection(validated.reasonCode),
      teachingRef,
      teachingGuard,
    )
  }

  if (isBundle) {
    if (validated.stage !== 'teach_back') {
      return await saveFormativeRejectionReceipt(ctx, tokenIdentifier, slot, input.idempotencyKey, requestDigest, 'pins_mismatch', teachingRef, teachingGuard)
    }
    const appId = (input.application.target as { assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }).assessmentOpportunityId
    const appRow = await ctx.db.get(appId)
    if (
      !appRow
      || appRow.userId !== tokenIdentifier
      || appRow.purpose.kind !== 'independent_application'
      || appRow.contextPins.kind !== 'session'
      || appRow.contextPins.studySessionId !== session._id
      || appRow.pilotScoped !== voidPilotScoped
      || !sameStoredTeachingRef(teachingRef, appRow.teachingExecutionRef)
      || appRow.phase !== 'test_open'
      || appRow.submissionId !== undefined
    ) {
      return await saveFormativeRejectionReceipt(ctx, tokenIdentifier, slot, input.idempotencyKey, requestDigest, 'pins_mismatch', teachingRef, teachingGuard)
    }
  }

  const prereqCheck = await verifyPriorStagesCommittedForStage(ctx, tokenIdentifier, validated.stage, session, content, blocks, teachingRef)
  if (!prereqCheck.ok) {
    return await saveFormativeRejectionReceipt(
      ctx,
      tokenIdentifier,
      slot,
      input.idempotencyKey,
      requestDigest,
      mapFormativeReasonToResponseRejection(prereqCheck.reasonCode),
      teachingRef,
      teachingGuard,
    )
  }

  // Delegate canonical immutable write to Phase C's acceptLearnResponseForOwner.
  const receipt = await baseAccept(ctx, tokenIdentifier, input, teachingGuard)
  if (receipt.kind !== 'accepted') {
    return receipt
  }

  // Same-transaction post-acceptance progression: enable guide eligibility and update compact stage state.
  const pilotCtx = await withStoredPilotMembership(ctx, { ...voidRow, learningVoidId: voidRow._id })
  const apps = await inspectSessionApplications(pilotCtx, tokenIdentifier, session._id, voidPilotScoped, teachingRef)
  const applicationSealed = isBundle || apps.sealedOrdinary !== null

  if (validated.stage !== 'teach_back' || applicationSealed) {
    await pilotCtx.db.patch(slot._id, { feedbackEligibleAt: receipt.acceptedAt })
  }

  const updatedSlots = await loadSessionFormativeSlots(pilotCtx, tokenIdentifier, session._id)
  if (updatedSlots) {
    const slotsByStage = new Map<LearnV2FormativeStage, Doc<'learnResponseSlots'>[]>()
    for (const s of updatedSlots) {
      if (!isFormativeStage(s.stage)) continue
      const list = slotsByStage.get(s.stage) ?? []
      list.push(s)
      slotsByStage.set(s.stage, list)
    }
    const liveAcceptedSlotIds = await collectLiveAcceptedFormativeSlotIds(pilotCtx, tokenIdentifier, slotsByStage, teachingRef)
    const nextCompact = buildCompactStageStateForSession(
      session,
      content,
      blocks,
      slotsByStage,
      liveAcceptedSlotIds,
      applicationSealed,
      false,
    )
    if (isBundle) {
      nextCompact.sealed = true
      nextCompact.teachBack = 'released'
      nextCompact.stage = 'teach_back'
    }
    await patchLearnSession(pilotCtx, session, { formativeStageState: nextCompact })
  }

  return receipt
}

/**
 * Authorizes and records case/content/submission-linked formative comparison-guide delivery
 * in the existing `learnAssessmentExposures` ledger before any guide bytes may leave.
 *
 * - Rechecks live T0 evidence and open-check phase on both first delivery and replay.
 * - Denies test-only help without penalty and withholds guides while any test-only check is open.
 * - Delegates extra support during an open ordinary application B to D4 (`deliverOpportunityAssistanceForOwner`).
 * - Same-submission / same-key refresh returns the exact same permitted guide revision and exposure.
 * - Zero formative grading, mastery, scheduling, or provider dispatch side effects.
 */
export async function grantFormativeFeedbackForOwner(
  ctx: MutationCtx,
  userId: string,
  input: ObjectType<typeof deliverFormativeFeedbackArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<DeliverFormativeFeedbackResult> {
  if (!isPhaseDProgressionEnabled(input.flow)) {
    return {
      status: 'unavailable',
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: input.responseSlotId,
      reasonCode: 'phase_d_teaching_disabled',
    }
  }

  const request = parseLearnContract(deliverFormativeFeedbackRequestSchema, input)
  const deny = (
    reasonCode: Extract<DeliverFormativeFeedbackResult, { status: 'denied' }>['reasonCode'],
  ): DeliverFormativeFeedbackResult => ({
    status: 'denied',
    version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    responseSlotId: input.responseSlotId,
    reasonCode,
  })
  const unavailable = (
    reasonCode: Extract<DeliverFormativeFeedbackResult, { status: 'unavailable' }>['reasonCode'],
  ): DeliverFormativeFeedbackResult => ({
    status: 'unavailable',
    version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    responseSlotId: input.responseSlotId,
    reasonCode,
  })

  if (!await hasLearnV2Access(ctx, userId)) {
    return deny('unauthorized')
  }

  const slot = await ctx.db.get(input.responseSlotId)
  if (!slot || slot.userId !== userId || slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') {
    return deny('unauthorized')
  }
  if (!isFormativeStage(slot.stage) || slot.slotKey.startsWith('post-seal:')) {
    return deny('guide_pins_mismatch')
  }

  let scope: Awaited<ReturnType<typeof verifySessionAuthority>>
  try {
    scope = await verifySessionAuthority(ctx, userId, slot.contextPins.studySessionId, request.flow, teachingGuard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) {
      return deny('unauthorized')
    }
    throw error
  }
  if (!scope) {
    return unavailable('evidence_unavailable')
  }
  const { session, blueprint, voidRow, content, teachingRef } = scope

  if (!isProspectivePhaseDSession(session, content)) {
    return unavailable('legacy_session_frozen')
  }
  if (!sameStoredTeachingRef(teachingRef, slot.teachingExecutionRef)) {
    return deny('unauthorized')
  }

  let canvasCheck: Awaited<ReturnType<typeof verifyCanvasAccessIfRequired>>
  try {
    canvasCheck = await verifyCanvasAccessIfRequired(
      ctx,
      userId,
      content._id,
      voidRow._id,
      request.flow,
      slot.contextPins.canvas,
      teachingRef,
      teachingGuard,
    )
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return deny('unauthorized')
    throw error
  }
  if (!canvasCheck.ok) {
    if (canvasCheck.reasonCode === 'phase_d_teaching_disabled') return unavailable('phase_d_teaching_disabled')
    if (canvasCheck.reasonCode === 'unauthorized') return deny('unauthorized')
    return unavailable('evidence_unavailable')
  }

  const voidPilotScoped = hasStoredPilotScope(voidRow) ? true : undefined

  // Check idempotency key conflict before mutating anything.
  const receiptKey = `deliver-formative-feedback:${await privacyDigest(request.idempotencyKey)}`
  const requestFingerprint = await privacyDigest({
    command: DELIVER_FEEDBACK_COMMAND,
    responseSlotId: slot._id,
    flow: request.flow,
  })
  const priorReceipt = await ctx.db.query('learnPlanCommandReceipts')
    .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', receiptKey))
    .unique()
  if (priorReceipt) {
    if (
      priorReceipt.command !== DELIVER_FEEDBACK_COMMAND
      || priorReceipt.requestFingerprint !== requestFingerprint
      || !sameStoredTeachingRef(teachingRef, priorReceipt.teachingExecutionRef)
    ) {
      return deny('idempotency_conflict')
    }
  }

  // ALWAYS recheck open test-only checks on both initial delivery AND replay!
  const activeTestOnly = await hasOpenTestOnlyCheck(
    ctx,
    userId,
    voidRow._id,
    session._id,
    voidPilotScoped,
  )
  if (activeTestOnly.blocked) {
    if (activeTestOnly.opportunity) {
      const denialCtx = await withStoredPilotMembership(ctx, { ...voidRow, learningVoidId: voidRow._id })
      const denialHash = await privacyDigest([
        'formative-feedback-test-only-denied.v1',
        activeTestOnly.opportunity._id,
        slot._id,
        request.idempotencyKey,
      ])
      const existingDenial = await denialCtx.db.query('learnAssessmentExposures')
        .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', denialHash))
        .unique()
      if (!existingDenial) {
        const now = Date.now()
        await denialCtx.db.insert('learnAssessmentExposures', {
          userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: now,
          serverTime: now,
          learningVoidId: voidRow._id,
          blueprintRevisionId: activeTestOnly.opportunity.blueprintRevisionId,
          objectiveId: activeTestOnly.opportunity.objectiveId,
          studySessionId: session._id,
          assessmentOpportunityId: activeTestOnly.opportunity._id,
          purpose: 'assistance_requested_denied',
          status: 'requested_denied',
          projectionDigest: await privacyDigest({ stage: slot.stage, responseSlotId: slot._id, reasonCode: 'guide_withheld_test_open' }),
          deliveryReceiptHash: denialHash,
          policyVersion: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
          provenanceVersion: 'learn-v2.formative-feedback-denied.v1',
          ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
        })
      }
    }
    return deny('guide_withheld_test_open')
  }

  // Require accepted response on this slot before guide delivery.
  if (slot.status !== 'accepted' || !slot.submissionId) {
    return deny('response_required_before_guide')
  }
  if (!priorReceipt && request.expectedSlotRevision !== slot.revision) {
    return deny('stale_stage_state')
  }

  const response = await ctx.db.get(slot.submissionId)
  if (!response || response.userId !== userId || !('responseSlotId' in response) || response.responseSlotId !== slot._id) {
    return unavailable('feedback_unavailable')
  }
  if (!sameStoredTeachingRef(teachingRef, response.teachingExecutionRef)) {
    return deny('unauthorized')
  }

  // Inspect session application opportunities for sealing / open ordinary application B serialization.
  const apps = await inspectSessionApplications(ctx, userId, session._id, voidPilotScoped, teachingRef)
  if (apps.overflow) {
    return unavailable('feedback_unavailable')
  }
  if (slot.stage === 'teach_back' && !apps.sealedOrdinary) {
    return deny('application_not_sealed')
  }

  // Recheck live evidence, aggregate, blocks, and pins on BOTH delivery AND replay!
  if (slot.evidenceStatus !== 'available' || slot.invalidatedAt !== undefined || response.evidenceStatus !== 'available' || response.invalidatedAt !== undefined) {
    return unavailable(slot.stage === 'retrieval' ? 'retrieval_evidence_unavailable' : 'feedback_unavailable')
  }
  if (!await liveResponseAggregate(ctx, userId, response)) {
    return unavailable('feedback_unavailable')
  }

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(MAX_SESSION_BLOCKS_READ + 1)
  if (!blocks.length || blocks.length > MAX_SESSION_BLOCKS_READ) {
    return unavailable('feedback_unavailable')
  }

  const validated = await validateFormativeSlotAndBlocks(ctx, userId, {
    slot,
    session,
    blueprint,
    voidRow,
    content,
    blocks,
    teachingRef,
  })
  if (!validated.ok) {
    if (validated.reasonCode === 'evidence_unavailable') return unavailable('feedback_unavailable')
    if (validated.reasonCode === 'retrieval_evidence_unavailable') return unavailable('retrieval_evidence_unavailable')
    return deny(validated.reasonCode)
  }

  const guideSurfaceRole = slot.guideSurfaceRole as LearnFormativeFeedbackGrantReceipt['guideSurfaceRole']

  // Validate existing feedback exposure (or delivery-hash match) BEFORE invoking D4 assistance
  // so a guide_pins_mismatch denial NEVER contaminates an open ordinary application B!
  let prevalidatedExistingExposure: Doc<'learnAssessmentExposures'> | null = null
  let precomputedDeliveryReceiptHash: string | null = null
  let prevalidatedExistingByHash: Doc<'learnAssessmentExposures'> | null = null

  if (slot.feedbackDeliveryExposureId) {
    const existingExposure = await ctx.db.get(slot.feedbackDeliveryExposureId)
    if (
      !existingExposure
      || existingExposure.userId !== userId
      || existingExposure.purpose !== 'feedback'
      || existingExposure.status !== 'granted'
      || existingExposure.projectionDigest !== slot.guideDigest
      || existingExposure.learningVoidId !== voidRow._id
      || existingExposure.studySessionId !== session._id
      || existingExposure.objectiveId !== slot.targetObjectiveId
      || !sameStoredTeachingRef(teachingRef, existingExposure.teachingExecutionRef)
    ) {
      return deny('guide_pins_mismatch')
    }
    prevalidatedExistingExposure = existingExposure
  }
  else {
    precomputedDeliveryReceiptHash = await privacyDigest([
      'formative-feedback-delivery.v1',
      slot._id,
      response._id,
      content._id,
      content.revision,
      guideSurfaceRole,
      slot.guideDigest,
      slot.guideRevision,
      validated.caseId ?? null,
    ])
    const existingByHash = await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', precomputedDeliveryReceiptHash!))
      .unique()
    if (existingByHash) {
      if (
        existingByHash.userId !== userId
        || existingByHash.purpose !== 'feedback'
        || existingByHash.status !== 'granted'
        || existingByHash.projectionDigest !== slot.guideDigest
        || existingByHash.learningVoidId !== voidRow._id
        || existingByHash.studySessionId !== session._id
        || existingByHash.objectiveId !== slot.targetObjectiveId
        || !sameStoredTeachingRef(teachingRef, existingByHash.teachingExecutionRef)
      ) {
        return deny('guide_pins_mismatch')
      }
      prevalidatedExistingByHash = existingByHash
    }
  }

  // Serialize against an open ordinary independent application B: delivering or redisplaying
  // substantive comparison feedback while B is open records assistance on B through D4!
  let assistedOpportunityId: Id<'learnAssessmentOpportunities'> | null = null
  let assistanceDeliveryExposureId: Id<'learnAssessmentExposures'> | null = null
  let usedD4SupportKind: 'corrective_feedback' | 'redisplayed_teaching' | undefined
  if (apps.openOrdinary && slot.stage !== 'teach_back') {
    const linkedCanvas = await resolveLinkedLiveCanvasActivity(ctx, userId, content._id, voidRow._id)
    const d4Flow: Flow = (apps.openOrdinary.contextPins.kind === 'session' && apps.openOrdinary.contextPins.canvas)
      || linkedCanvas !== null
      ? 'canvas'
      : 'today'
    const d4KeyHash = await privacyDigest(['formative-guide-d4-assist.v1', slot._id, apps.openOrdinary._id, request.idempotencyKey])
    const d4Key = `fg-assist-${d4KeyHash.slice('sha256:'.length, 'sha256:'.length + 48)}`
    let priorSupportKind: 'corrective_feedback' | 'redisplayed_teaching' | undefined
    if (priorReceipt) {
      try {
        const parsedPrior = JSON.parse(priorReceipt.response) as { d4SupportKind?: unknown }
        if (parsedPrior.d4SupportKind === 'corrective_feedback' || parsedPrior.d4SupportKind === 'redisplayed_teaching') {
          priorSupportKind = parsedPrior.d4SupportKind
        }
      }
      catch {
        priorSupportKind = undefined
      }
    }
    const supportKind: 'corrective_feedback' | 'redisplayed_teaching' = priorSupportKind
      ?? (slot.feedbackDeliveryExposureId ? 'redisplayed_teaching' : 'corrective_feedback')
    usedD4SupportKind = supportKind
    const d4Result = await deliverOpportunityAssistanceForOwner(
      ctx,
      userId,
      {
        version: 'learn-v2.assistance-delivery.v1',
        idempotencyKey: d4Key,
        studySessionId: session._id,
        expectedSessionRevision: session.revision,
        assessmentOpportunityId: apps.openOrdinary._id,
        supportKind,
        ...(validated.guideBlock.caseAlias ? { caseRef: validated.guideBlock.caseAlias } : {}),
        flow: d4Flow,
      },
      teachingGuard,
    )
    if (d4Result.status === 'delivered') {
      assistedOpportunityId = d4Result.assessmentOpportunityId
      assistanceDeliveryExposureId = d4Result.deliveryExposureId
    }
    else if (d4Result.status === 'denied') {
      if (d4Result.reasonCode === 'test_only_check') return deny('guide_withheld_test_open')
      if (d4Result.reasonCode === 'evidence_unavailable') return unavailable('feedback_unavailable')
      if (d4Result.reasonCode === 'phase_d_progression_disabled') return unavailable('phase_d_teaching_disabled')
      return deny('stale_stage_state')
    }
    else if (d4Result.status === 'unavailable') {
      return unavailable(d4Result.reasonCode === 'phase_d_progression_disabled' ? 'phase_d_teaching_disabled' : 'feedback_unavailable')
    }
  }

  const pilotCtx = await withStoredPilotMembership(ctx, { ...voidRow, learningVoidId: voidRow._id })
  const now = Date.now()

  // Same-submission / same-key replay: recover the exact same exposure and guide revision!
  if (prevalidatedExistingExposure) {
    const receipt = parseLearnContract(learnFormativeFeedbackGrantReceiptSchema, {
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      stage: validated.stage,
      responseSlotId: slot._id,
      submissionId: response._id,
      guideSurfaceRole,
      guideDigest: slot.guideDigest!,
      guideRevision: slot.guideRevision!,
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      deliveryExposureId: prevalidatedExistingExposure._id,
      releasedAt: prevalidatedExistingExposure.serverTime,
    })
    if (!priorReceipt) {
      await pilotCtx.db.insert('learnPlanCommandReceipts', {
        userId,
        learningVoidId: voidRow._id,
        idempotencyKey: receiptKey,
        command: DELIVER_FEEDBACK_COMMAND,
        requestFingerprint,
        response: JSON.stringify(usedD4SupportKind ? { ...receipt, d4SupportKind: usedD4SupportKind } : receipt),
        ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
        createdAt: now,
      })
    }
    return {
      status: 'granted',
      receipt,
      assistedOpportunityId,
      assistanceDeliveryExposureId,
      replayed: true,
    }
  }

  // First grant: atomically write case/content/submission-linked delivery in learnAssessmentExposures!
  let deliveryExposureId: Id<'learnAssessmentExposures'>
  let releasedAt: number
  if (prevalidatedExistingByHash) {
    deliveryExposureId = prevalidatedExistingByHash._id
    releasedAt = prevalidatedExistingByHash.serverTime
  }
  else {
    deliveryExposureId = await pilotCtx.db.insert('learnAssessmentExposures', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      serverTime: now,
      learningVoidId: voidRow._id,
      blueprintRevisionId: blueprint._id,
      objectiveId: slot.targetObjectiveId!,
      studySessionId: session._id,
      ...(canvasCheck.canvasPins ? { threadId: canvasCheck.canvasPins.threadId, activityId: canvasCheck.canvasPins.activityId } : {}),
      ...(validated.caseId ? { caseId: validated.caseId } : {}),
      purpose: 'feedback',
      status: 'granted',
      projectionDigest: slot.guideDigest!,
      deliveryReceiptHash: precomputedDeliveryReceiptHash!,
      policyVersion: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      provenanceVersion: `learn-v2.formative-feedback.${validated.stage}.${request.flow}.v1`,
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
    })
    releasedAt = now
  }

  await pilotCtx.db.patch(slot._id, {
    feedbackDeliveryExposureId: deliveryExposureId,
    ...(slot.feedbackEligibleAt === undefined ? { feedbackEligibleAt: releasedAt } : {}),
  })

  const receipt = parseLearnContract(learnFormativeFeedbackGrantReceiptSchema, {
    version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    stage: validated.stage,
    responseSlotId: slot._id,
    submissionId: response._id,
    guideSurfaceRole,
    guideDigest: slot.guideDigest!,
    guideRevision: slot.guideRevision!,
    feedbackMode: 'reference_comparison',
    evaluationStatus: 'not_evaluated',
    deliveryExposureId,
    releasedAt,
  })

  if (!priorReceipt) {
    await pilotCtx.db.insert('learnPlanCommandReceipts', {
      userId,
      learningVoidId: voidRow._id,
      idempotencyKey: receiptKey,
      command: DELIVER_FEEDBACK_COMMAND,
      requestFingerprint,
      response: JSON.stringify(usedD4SupportKind ? { ...receipt, d4SupportKind: usedD4SupportKind } : receipt),
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
      createdAt: now,
    })
  }

  return {
    status: 'granted',
    receipt,
    assistedOpportunityId,
    assistanceDeliveryExposureId,
    replayed: prevalidatedExistingByHash !== null,
  }
}

async function resolveSessionRetrievalObjectiveIds(
  ctx: ReadCtx,
  userId: string,
  input: {
    session: Doc<'studySessions'>
    blueprint: Doc<'learnBlueprintRevisions'>
    content: Doc<'sessionContent'>
    blocks: ReadonlyArray<Doc<'sessionContentBlocks'>>
    extraCandidateObjectiveIds?: ReadonlyArray<Id<'learnObjectives'> | null | undefined>
  },
): Promise<Id<'learnObjectives'>[]> {
  const distinctIds: Id<'learnObjectives'>[] = []
  const seen = new Set<string>([String(input.session.primaryObjectiveId)])
  const push = (id: Id<'learnObjectives'> | null | undefined) => {
    if (!id || distinctIds.length >= 3) return
    const key = String(id)
    if (seen.has(key)) return
    seen.add(key)
    distinctIds.push(id)
  }

  for (const id of input.extraCandidateObjectiveIds ?? []) {
    push(id)
  }
  for (const block of input.blocks) {
    push(block.targetObjectiveId)
  }

  if (
    input.content.briefSnapshotId
    && (distinctIds.length === 0 || input.content.retrievalApplicability === 'selected')
  ) {
    const briefSnapshot = await ctx.db.get(input.content.briefSnapshotId)
    if (briefSnapshot && briefSnapshot.userId === userId) {
      push(briefSnapshot.retrievalObjectiveId)
    }
  }

  if (distinctIds.length === 0 && input.content.retrievalApplicability === 'selected') {
    const retrievalLinks = await ctx.db.query('studySessionRetrievalObjectives')
      .withIndex('by_userId_and_studySessionId_and_order', q =>
        q.eq('userId', userId).eq('studySessionId', input.session._id))
      .take(MAX_RETRIEVAL_LINKS_READ)
    for (const link of retrievalLinks) {
      if (link.userId !== userId) continue
      if (link.blueprintRevisionId !== undefined && link.blueprintRevisionId !== input.blueprint._id) continue
      push(link.objectiveId)
    }
  }

  return distinctIds
}

async function loadDistinctRetrievalObjectiveRubrics(
  ctx: ReadCtx,
  userId: string,
  primaryObjectiveId: Id<'learnObjectives'>,
  candidateObjectiveIds: ReadonlyArray<Id<'learnObjectives'> | null | undefined>,
): Promise<unknown[]> {
  const distinctIds: Id<'learnObjectives'>[] = []
  const seen = new Set<string>([String(primaryObjectiveId)])
  for (const id of candidateObjectiveIds) {
    if (!id) continue
    const key = String(id)
    if (seen.has(key)) continue
    seen.add(key)
    distinctIds.push(id)
    if (distinctIds.length >= 3) break
  }
  if (distinctIds.length === 0) return []
  const rubrics: unknown[] = []
  for (const id of distinctIds) {
    const obj = await ctx.db.get(id)
    if (obj && obj.userId === userId && obj.assessmentContract !== undefined) {
      rubrics.push(obj.assessmentContract)
    }
  }
  return rubrics
}

/**
 * Default-deny read query for an explicitly granted formative comparison guide.
 * Never mints grants; rechecks present evidence, cohort, and open-check phase on every read;
 * returns ONLY the granted guide surface, its own safe claims, and retained own-work state.
 */
export async function readFormativeFeedbackForOwner(
  ctx: QueryCtx,
  userId: string,
  input: ObjectType<typeof getFormativeFeedbackArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<GetFormativeFeedbackResult> {
  if (!isPhaseDProgressionEnabled(input.flow)) {
    return {
      status: 'unavailable',
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: input.responseSlotId,
      reasonCode: 'phase_d_teaching_disabled',
      retainedWork: null,
    }
  }

  const withheld = (
    reasonCode: Extract<GetFormativeFeedbackResult, { status: 'withheld' }>['reasonCode'],
    retainedWork: Infer<typeof retainedWorkValidator> | null = null,
  ): GetFormativeFeedbackResult => ({
    status: 'withheld',
    version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    responseSlotId: input.responseSlotId,
    reasonCode,
    retainedWork,
  })
  const unavailable = (
    reasonCode: Extract<GetFormativeFeedbackResult, { status: 'unavailable' }>['reasonCode'],
    retainedWork: Infer<typeof retainedWorkValidator> | null = null,
  ): GetFormativeFeedbackResult => ({
    status: 'unavailable',
    version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    responseSlotId: input.responseSlotId,
    reasonCode,
    retainedWork,
  })

  if (!await hasLearnV2Access(ctx, userId)) {
    return withheld('unauthorized')
  }

  const slot = await ctx.db.get(input.responseSlotId)
  if (!slot || slot.userId !== userId || slot.scopeKind !== 'v2' || slot.contextPins.kind !== 'session') {
    return withheld('unauthorized')
  }
  if (!isFormativeStage(slot.stage) || slot.slotKey.startsWith('post-seal:')) {
    return withheld('guide_pins_mismatch')
  }

  let scope: Awaited<ReturnType<typeof verifySessionAuthority>>
  try {
    scope = await verifySessionAuthority(ctx, userId, slot.contextPins.studySessionId, input.flow, teachingGuard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return withheld('unauthorized')
    throw error
  }
  if (!scope) {
    return unavailable('evidence_unavailable')
  }
  const { session, blueprint, objective, voidRow, content, teachingRef } = scope

  if (!isProspectivePhaseDSession(session, content)) {
    return unavailable('legacy_session_frozen')
  }
  if (!sameStoredTeachingRef(teachingRef, slot.teachingExecutionRef)) {
    return withheld('unauthorized')
  }

  let canvasCheck: Awaited<ReturnType<typeof verifyCanvasAccessIfRequired>>
  try {
    canvasCheck = await verifyCanvasAccessIfRequired(
      ctx,
      userId,
      content._id,
      voidRow._id,
      input.flow,
      slot.contextPins.canvas,
      teachingRef,
      teachingGuard,
    )
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return withheld('unauthorized')
    throw error
  }
  if (!canvasCheck.ok) {
    if (canvasCheck.reasonCode === 'phase_d_teaching_disabled') return unavailable('phase_d_teaching_disabled')
    if (canvasCheck.reasonCode === 'unauthorized') return withheld('unauthorized')
    return unavailable('evidence_unavailable')
  }

  const voidPilotScoped = hasStoredPilotScope(voidRow) ? true : undefined

  const response = slot.submissionId ? await ctx.db.get(slot.submissionId) : null
  const scopedResponse = response
    && response.userId === userId
    && 'responseSlotId' in response
    && response.responseSlotId === slot._id
    && sameStoredTeachingRef(teachingRef, response.teachingExecutionRef)
    ? response
    : null
  const retainedWork = scopedResponse ? await buildRetainedWorkProjection(ctx, userId, scopedResponse) : null

  // Recheck open test-only check FIRST (even if guide was granted earlier).
  const activeTestOnly = await hasOpenTestOnlyCheck(
    ctx,
    userId,
    voidRow._id,
    session._id,
    voidPilotScoped,
  )
  if (activeTestOnly.blocked) {
    return withheld('guide_withheld_test_open', retainedWork)
  }

  if (slot.status !== 'accepted' || !scopedResponse) {
    return withheld('response_required_before_guide', retainedWork)
  }

  const apps = await inspectSessionApplications(ctx, userId, session._id, voidPilotScoped, teachingRef)
  if (apps.overflow) {
    return unavailable('feedback_unavailable', retainedWork)
  }
  if (slot.stage === 'teach_back' && !apps.sealedOrdinary) {
    return withheld('application_not_sealed', retainedWork)
  }

  // While an ordinary application B is open, never silently redisplay substantive feedback
  // unless D4 assistance has already been recorded on B.
  if (apps.openOrdinary && slot.stage !== 'teach_back') {
    const assisted = await hasGrantedOpportunityAssistance(ctx, userId, apps.openOrdinary, teachingRef)
    if (!assisted) {
      return withheld('guide_withheld_test_open', retainedWork)
    }
  }

  // Require an explicit persisted delivery grant in learnAssessmentExposures before guide bytes leave.
  if (!slot.feedbackDeliveryExposureId) {
    return withheld('stage_not_delivered', retainedWork)
  }
  const exposure = await ctx.db.get(slot.feedbackDeliveryExposureId)
  if (
    !exposure
    || exposure.userId !== userId
    || exposure.purpose !== 'feedback'
    || exposure.status !== 'granted'
    || exposure.projectionDigest !== slot.guideDigest
    || exposure.learningVoidId !== voidRow._id
    || exposure.studySessionId !== session._id
    || exposure.objectiveId !== slot.targetObjectiveId
    || !sameStoredTeachingRef(teachingRef, exposure.teachingExecutionRef)
  ) {
    return withheld('guide_pins_mismatch', retainedWork)
  }

  // Source loss / purge retains permitted learner work and returns feedback unavailable.
  if (slot.evidenceStatus !== 'available' || slot.invalidatedAt !== undefined || scopedResponse.evidenceStatus !== 'available' || scopedResponse.invalidatedAt !== undefined) {
    return unavailable(slot.stage === 'retrieval' ? 'retrieval_evidence_unavailable' : 'feedback_unavailable', retainedWork)
  }

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(MAX_SESSION_BLOCKS_READ + 1)
  if (!blocks.length || blocks.length > MAX_SESSION_BLOCKS_READ) {
    return unavailable('feedback_unavailable', retainedWork)
  }

  const validated = await validateFormativeSlotAndBlocks(ctx, userId, {
    slot,
    session,
    blueprint,
    voidRow,
    content,
    blocks,
    teachingRef,
  })
  if (!validated.ok) {
    if (validated.reasonCode === 'evidence_unavailable') return unavailable('feedback_unavailable', retainedWork)
    if (validated.reasonCode === 'retrieval_evidence_unavailable') return unavailable('retrieval_evidence_unavailable', retainedWork)
    return withheld(validated.reasonCode, retainedWork)
  }

  const guideSurfaceRole = slot.guideSurfaceRole as Extract<GetFormativeFeedbackResult, { status: 'available' }>['guide']['role']
  const guidePlainText = learnRichContentToPlainText(validated.guideBody)
  const feedbackEchoTexts: LearnRubricEchoTextEntry[] = [
    { label: `guide:${guideSurfaceRole}:plain`, text: guidePlainText },
    ...(validated.guideComparison?.essentialPoints ?? []).map((point, index) => ({
      label: `guide:${guideSurfaceRole}:guidePoint:${index}`,
      text: point,
    })),
    ...(validated.guideFadedPractice?.finalStepSummary
      ? [{ label: `guide:${guideSurfaceRole}:finalStepSummary`, text: validated.guideFadedPractice.finalStepSummary }]
      : []),
    ...validated.guideClaims.map(claim => ({
      label: `claim:${claim.order}`,
      text: claim.claim,
    })),
  ]
  if (feedbackEchoTexts.length > 0) {
    const retrievalObjectiveIds = await resolveSessionRetrievalObjectiveIds(ctx, userId, {
      session,
      blueprint,
      content,
      blocks,
      extraCandidateObjectiveIds: [
        slot.targetObjectiveId,
        ...validated.guideClaims.map(claim => claim.targetObjectiveId),
      ],
    })
    const retrievalRubrics = await loadDistinctRetrievalObjectiveRubrics(
      ctx,
      userId,
      session.primaryObjectiveId,
      retrievalObjectiveIds,
    )
    const feedbackRubrics: unknown[] = [
      ...(content.assessmentRubricSnapshot !== undefined ? [content.assessmentRubricSnapshot] : []),
      ...(objective.assessmentContract !== undefined ? [objective.assessmentContract] : []),
      ...retrievalRubrics,
    ]
    if (detectPrivateRubricEcho({ rubrics: feedbackRubrics, texts: feedbackEchoTexts }).leaked) {
      return unavailable(slot.stage === 'retrieval' ? 'retrieval_evidence_unavailable' : 'feedback_unavailable', retainedWork)
    }
  }
  return {
    status: 'available',
    version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
    stage: validated.stage,
    responseSlotId: slot._id,
    submissionId: scopedResponse._id,
    deliveryExposureId: exposure._id,
    releasedAt: exposure.serverTime,
    feedbackMode: 'reference_comparison',
    evaluationStatus: 'not_evaluated',
    guide: {
      surfaceId: validated.guideBlock.surfaceId!,
      role: guideSurfaceRole,
      targetObjectiveId: slot.targetObjectiveId!,
      caseRole: validated.guideBlock.caseRole ?? 'none',
      provenanceTier: 'T0_accepted_evidence',
      provenanceLabel: 'source_checked',
      guideDigest: slot.guideDigest!,
      guideRevision: slot.guideRevision!,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      body: validated.guideBody,
      plainText: guidePlainText,
      comparisonGuide: validated.guideComparison,
      fadedPracticeGuide: validated.guideFadedPractice,
      claimOrders: validated.guideClaimOrders,
    },
    claims: validated.guideClaims,
    retainedWork: retainedWork!,
  }
}

/**
 * Phase-aware, default-deny formative stage-state & surface projection.
 * Withholds guides until recorded in `learnAssessmentExposures`, withholds `fadedPractice.finalStepSummary`
 * on `practice_prompt`, never discloses `independent_application_prompt` (owned by D4),
 * and emits ONLY safe claims referenced by actually released surfaces.
 */
export async function readFormativeStageStateForOwner(
  ctx: QueryCtx,
  userId: string,
  input: ObjectType<typeof getFormativeStageStateArgs>,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<GetFormativeStageStateResult> {
  if (!isPhaseDProgressionEnabled(input.flow)) {
    return {
      status: 'unavailable',
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      studySessionId: input.studySessionId,
      reasonCode: 'phase_d_teaching_disabled',
    }
  }
  const unavailable = (
    reasonCode: Extract<GetFormativeStageStateResult, { status: 'unavailable' }>['reasonCode'],
  ): GetFormativeStageStateResult => ({
    status: 'unavailable',
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: input.studySessionId,
    reasonCode,
  })

  if (!await hasLearnV2Access(ctx, userId)) {
    return unavailable('session_unavailable')
  }

  let scope: Awaited<ReturnType<typeof verifySessionAuthority>>
  try {
    scope = await verifySessionAuthority(ctx, userId, input.studySessionId, input.flow, teachingGuard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return unavailable('session_unavailable')
    throw error
  }
  if (!scope) {
    return unavailable('session_unavailable')
  }
  const { session, blueprint, objective, voidRow, content, teachingRef } = scope

  if (!isProspectivePhaseDSession(session, content)) {
    return unavailable('legacy_session_frozen')
  }

  let canvasCheck: Awaited<ReturnType<typeof verifyCanvasAccessIfRequired>>
  try {
    canvasCheck = await verifyCanvasAccessIfRequired(
      ctx,
      userId,
      content._id,
      voidRow._id,
      input.flow,
      undefined,
      teachingRef,
      teachingGuard,
    )
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return unavailable('session_unavailable')
    throw error
  }
  if (!canvasCheck.ok) {
    if (canvasCheck.reasonCode === 'phase_d_teaching_disabled') return unavailable('phase_d_teaching_disabled')
    return unavailable('session_unavailable')
  }

  if (
    isContentPublicSourceAuthorityRequired(content, blueprint, voidRow)
    && !(await verifySessionContentPublicSourcesLive(ctx, userId, content, voidRow._id, {
      blueprint,
      learningVoid: voidRow,
    })).ok
  ) {
    return unavailable('evidence_unavailable')
  }

  const voidPilotScoped = hasStoredPilotScope(voidRow) ? true : undefined

  const blocks = await ctx.db.query('sessionContentBlocks')
    .withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id))
    .take(MAX_SESSION_BLOCKS_READ + 1)
  if (!blocks.length || blocks.length > MAX_SESSION_BLOCKS_READ) {
    return unavailable('evidence_unavailable')
  }
  if (content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION) {
    const practicePromptBlock = blocks.find(block => block.surfaceRole === 'practice_prompt')
    const practicePromptDigest = practicePromptBlock?.canonicalTextDigest?.trim()
      || (practicePromptBlock?.content ? sha256LearnDigest(practicePromptBlock.content) : null)
    const roleCounts = new Map<LearnTeachingSurfaceRole, number>()
    for (const block of blocks) {
      if (block.surfaceRole && Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, block.surfaceRole)) {
        roleCounts.set(block.surfaceRole, (roleCounts.get(block.surfaceRole) ?? 0) + 1)
      }
    }
    for (const block of blocks) {
      const role = block.surfaceRole
      if (!role || !Object.hasOwn(LEARN_V2_SURFACE_REGISTRY, role) || roleCounts.get(role) !== 1) continue
      const descriptor = LEARN_V2_SURFACE_REGISTRY[role]
      const tier = block.provenanceTier ?? 'T0_accepted_evidence'
      if (!(descriptor.allowedTiers as readonly string[]).includes(tier)) continue
      const blockDigest = block.canonicalTextDigest?.trim()
        || (block.content ? sha256LearnDigest(block.content) : null)
      if (!hasExactServerIssuedLearnV2SurfaceIds({
        role,
        surfaceId: block.surfaceId,
        caseAlias: block.caseAlias,
        canonicalTextDigest: blockDigest,
        practicePromptCanonicalTextDigest: practicePromptDigest,
      })) {
        return unavailable('evidence_unavailable')
      }
    }
  }

  const readiness = await evaluatePreApplicationFormativeReadiness(ctx, userId, session, content, blocks)
  const apps = await inspectSessionApplications(ctx, userId, session._id, voidPilotScoped, teachingRef)
  if (apps.overflow) {
    return unavailable('evidence_unavailable')
  }
  const activeTestOnly = await hasOpenTestOnlyCheck(
    ctx,
    userId,
    voidRow._id,
    session._id,
    voidPilotScoped,
  )
  const applicationSealed = apps.sealedOrdinary !== null
  const openOrdinaryAssisted = apps.openOrdinary
    ? await hasGrantedOpportunityAssistance(ctx, userId, apps.openOrdinary, teachingRef)
    : true

  const preApplicationAssistanceGatedSurfaces = new Set<LearnTeachingSurfaceRole>([
    'retrieval_prompt',
    'retrieval_guide',
    'prediction_prompt',
    'prediction_guide',
    'explanation_body',
    'worked_example_body',
    'practice_prompt',
    'practice_guide',
  ])

  const liveAcceptedSlotIds = await collectLiveAcceptedFormativeSlotIds(ctx, userId, readiness.slotsByStage, teachingRef)
  const compact = buildCompactStageStateForSession(
    session,
    content,
    blocks,
    readiness.slotsByStage,
    liveAcceptedSlotIds,
    applicationSealed,
    activeTestOnly.blocked,
  )
  const deliveryState = buildDeliveryStateForProjection(
    compact,
    content,
    readiness.slotsByStage,
    apps.sealedOrdinary,
    activeTestOnly.blocked,
  )

  const roleCounts = new Map<LearnTeachingSurfaceRole, number>()
  for (const b of blocks) {
    if (!b.surfaceRole) continue
    roleCounts.set(b.surfaceRole, (roleCounts.get(b.surfaceRole) ?? 0) + 1)
  }

  const surfaces: Extract<GetFormativeStageStateResult, { status: 'available' }>['surfaces'] = []
  const withheldSurfaces: Extract<GetFormativeStageStateResult, { status: 'available' }>['withheldSurfaces'] = []
  const releasedClaimOrders = new Set<number>()

  for (const block of blocks) {
    const role = block.surfaceRole
    if (!role) continue
    const descriptor = LEARN_V2_SURFACE_REGISTRY[role]

    // Independent application prompt is strictly owned by D4's getIndependentApplicationPrompt.
    if (role === 'independent_application_prompt') {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: activeTestOnly.blocked ? 'test_open' : 'not_delivered',
      })
      continue
    }

    // While an unassisted ordinary application B is open, withhold ALL pre-application teaching
    // and formative surfaces before projecting bodies or adding claim orders.
    if (apps.openOrdinary && !openOrdinaryAssisted && preApplicationAssistanceGatedSurfaces.has(role)) {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: 'test_open',
      })
      continue
    }

    // Withhold duplicate surfaceRole blocks instead of emitting ambiguous copies.
    if ((roleCounts.get(role) ?? 0) > 1) {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: 'unavailable',
      })
      continue
    }

    const decision = canReleaseSurfaceAtStage(role, deliveryState)
    if (!decision.allowed) {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: decision.reasonCode,
      })
      continue
    }

    // Guide surfaces additionally require a recorded delivery exposure in learnAssessmentExposures,
    // matching cohort/void/session/objective scope, live slot + response evidence, AND full
    // validateFormativeSlotAndBlocks pin/digest/faded-practice/case/claim parity.
    if (descriptor.isGuide) {
      const stageForGuide: LearnV2FormativeStage =
        role === 'retrieval_guide' ? 'retrieval'
          : role === 'prediction_guide' ? 'prediction'
            : role === 'practice_guide' ? 'practice'
              : 'teach_back'
      const stageSlot = (readiness.slotsByStage.get(stageForGuide) ?? [])[0]
      if (
        !stageSlot
        || !sameStoredTeachingRef(teachingRef, stageSlot.teachingExecutionRef)
        || !stageSlot.feedbackDeliveryExposureId
        || !stageSlot.submissionId
      ) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'not_delivered',
        })
        continue
      }
      if (stageSlot.evidenceStatus !== 'available' || stageSlot.invalidatedAt !== undefined) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: stageForGuide === 'retrieval' ? 'retrieval_evidence_unavailable' : 'unavailable',
        })
        continue
      }
      const stageResponse = await ctx.db.get(stageSlot.submissionId)
      if (
        !stageResponse
        || stageResponse.userId !== userId
        || !('responseSlotId' in stageResponse)
        || stageResponse.responseSlotId !== stageSlot._id
        || !sameStoredTeachingRef(teachingRef, stageResponse.teachingExecutionRef)
        || stageResponse.evidenceStatus !== 'available'
        || stageResponse.invalidatedAt !== undefined
      ) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: stageForGuide === 'retrieval' ? 'retrieval_evidence_unavailable' : 'unavailable',
        })
        continue
      }
      const exposure = await ctx.db.get(stageSlot.feedbackDeliveryExposureId)
      if (
        !exposure
        || exposure.userId !== userId
        || exposure.purpose !== 'feedback'
        || exposure.status !== 'granted'
        || exposure.projectionDigest !== stageSlot.guideDigest
        || exposure.learningVoidId !== voidRow._id
        || exposure.studySessionId !== session._id
        || exposure.objectiveId !== stageSlot.targetObjectiveId
        || !sameStoredTeachingRef(teachingRef, exposure.teachingExecutionRef)
      ) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'not_delivered',
        })
        continue
      }
      const validated = await validateFormativeSlotAndBlocks(ctx, userId, {
        slot: stageSlot,
        session,
        blueprint,
        voidRow,
        content,
        blocks,
        teachingRef,
      })
      if (!validated.ok) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: validated.reasonCode === 'retrieval_evidence_unavailable'
            ? 'retrieval_evidence_unavailable'
            : 'unavailable',
        })
        continue
      }
    }

    // Verify retrieval target authority for retrieval_prompt.
    if (role === 'retrieval_prompt') {
      const retrievalSlot = (readiness.slotsByStage.get('retrieval') ?? [])[0]
      if (
        !retrievalSlot
        || !sameStoredTeachingRef(teachingRef, retrievalSlot.teachingExecutionRef)
        || block.targetObjectiveId !== retrievalSlot.targetObjectiveId
      ) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'retrieval_evidence_unavailable',
        })
        continue
      }
      const retrievalCheck = await verifyRetrievalTargetAuthority(ctx, userId, {
        session,
        blueprint,
        voidRow,
        content,
        slot: retrievalSlot,
        teachingRef,
      })
      if (!retrievalCheck.ok) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: retrievalCheck.reasonCode === 'retrieval_evidence_unavailable'
            ? 'retrieval_evidence_unavailable'
            : retrievalCheck.reasonCode === 'retrieval_target_unknown'
              ? 'retrieval_target_unknown'
              : 'unavailable',
        })
        continue
      }
    }

    // Verify instructional case authority whenever caseAlias is present (blocks measurement_reserved or cross-pilot cases).
    if (block.caseAlias) {
      const caseLookup = await resolveInstructionalCaseId(ctx, userId, content, block.caseAlias)
      if (!caseLookup.ok) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'unavailable',
        })
        continue
      }
    }

    const richBody = parseBlockRichBody(block)
    const blockClaimOrders = parseBlockClaimOrders(block)
    const tier = block.provenanceTier ?? 'T0_accepted_evidence'
    if (!richBody || !blockClaimOrders || !block.surfaceId || !block.targetObjectiveId) {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: 'unavailable',
      })
      continue
    }

    // Enforce richBody.segments claim-order union equality with blockClaimOrders.
    const segmentClaimOrders = new Set(richBody.segments.flatMap(segment => segment.claimOrders))
    if (
      segmentClaimOrders.size !== blockClaimOrders.length
      || blockClaimOrders.some(order => !segmentClaimOrders.has(order))
    ) {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: descriptor.evidenceGroup === 'retrieval' ? 'retrieval_evidence_unavailable' : 'unavailable',
      })
      continue
    }

    // Enforce surface-registry allowed provenance tiers (e.g. retrieval_prompt requires T0_accepted_evidence).
    if (!(descriptor.allowedTiers as readonly string[]).includes(tier)) {
      withheldSurfaces.push({
        role,
        releaseBoundary: descriptor.releaseBoundary,
        reasonCode: descriptor.evidenceGroup === 'retrieval' ? 'retrieval_evidence_unavailable' : 'unavailable',
      })
      continue
    }

    // Require non-empty, live verified T0 claims for EVERY T0 surface (including non-guide T0 surfaces).
    if (tier === 'T0_accepted_evidence') {
      if (blockClaimOrders.length === 0) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: descriptor.evidenceGroup === 'retrieval' ? 'retrieval_evidence_unavailable' : 'unavailable',
        })
        continue
      }
      const evidenceCheck = await verifyLiveT0SourceForClaims(ctx, userId, voidRow._id, content._id, blockClaimOrders, {
        expectedEvidenceGroup: descriptor.evidenceGroup,
        expectedTargetObjectiveId: block.targetObjectiveId,
        requireObjectiveSourceLink: descriptor.evidenceGroup === 'retrieval',
      })
      if (!evidenceCheck.ok) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: descriptor.evidenceGroup === 'retrieval' ? 'retrieval_evidence_unavailable' : 'unavailable',
        })
        continue
      }
    }

    let comparisonGuide: LearnV2ComparisonGuideMetadata | null = null
    if (descriptor.isGuide) {
      comparisonGuide = parseBlockComparisonGuide(block)
      if (!comparisonGuide) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'unavailable',
        })
        continue
      }
    }

    let fadedPracticePrompt: Infer<typeof fadedPracticePromptValidator> | null = null
    let fadedPracticeGuide: LearnV2FadedPracticeMetadata | null = null
    if (role === 'practice_prompt') {
      const parsedFaded = parseBlockFadedPractice(block)
      if (!parsedFaded || promptLeaksFinalStep(richBody, block.content, parsedFaded.finalStepSummary)) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'unavailable',
        })
        continue
      }
      // Strictly strip finalStepSummary before acceptance!
      fadedPracticePrompt = learnPublicFadedPracticePromptSchema.parse({
        totalSteps: parsedFaded.totalSteps,
        suppliedStepCount: parsedFaded.suppliedStepCount,
        omittedStepIndexes: [...parsedFaded.omittedStepIndexes],
      })
    }
    else if (role === 'practice_guide') {
      fadedPracticeGuide = parseBlockFadedPractice(block)
      if (!fadedPracticeGuide) {
        withheldSurfaces.push({
          role,
          releaseBoundary: descriptor.releaseBoundary,
          reasonCode: 'unavailable',
        })
        continue
      }
    }

    for (const order of blockClaimOrders) releasedClaimOrders.add(order)
    surfaces.push({
      surfaceId: block.surfaceId,
      role,
      targetObjectiveId: block.targetObjectiveId,
      caseRole: block.caseRole ?? 'none',
      releaseBoundary: descriptor.releaseBoundary,
      provenanceTier: tier,
      provenanceLabel: provenanceLabelForTier(tier),
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      body: richBody,
      plainText: learnRichContentToPlainText(richBody),
      claimOrders: blockClaimOrders,
      comparisonGuide,
      fadedPracticePrompt,
      fadedPracticeGuide,
    })
  }

  // Emit ONLY safe claims referenced by actually released surfaces (zero hidden-guide claim leaks!).
  const safeClaims: Infer<typeof safeGuideClaimValidator>[] = []
  if (releasedClaimOrders.size > 0) {
    const allClaims = await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', userId).eq('sessionContentId', content._id))
      .take(MAX_SESSION_CLAIMS_READ + 1)
    if (allClaims.length > MAX_SESSION_CLAIMS_READ) {
      return unavailable('evidence_unavailable')
    }
    for (const claim of allClaims) {
      if (!releasedClaimOrders.has(claim.order)) continue
      const supports = await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', userId).eq('sessionContentClaimId', claim._id))
        .take(MAX_SUPPORTS_PER_CLAIM + 1)
      if (supports.length > MAX_SUPPORTS_PER_CLAIM) {
        return unavailable('evidence_unavailable')
      }
      safeClaims.push({
        order: claim.order,
        claim: claim.claim,
        provenanceTier: claim.provenanceTier ?? 'T0_accepted_evidence',
        evidenceGroup: claim.evidenceGroup ?? 'primary',
        targetObjectiveId: claim.targetObjectiveId ?? session.primaryObjectiveId,
        sourceCount: new Set(supports.map(s => s.sourceSnapshotId)).size,
      })
    }
  }

  const formativeEchoTexts: LearnRubricEchoTextEntry[] = []
  for (const surface of surfaces) {
    formativeEchoTexts.push({ label: `surface:${surface.role}:plain`, text: surface.plainText })
    if (surface.comparisonGuide?.essentialPoints) {
      for (let i = 0; i < surface.comparisonGuide.essentialPoints.length; i++) {
        formativeEchoTexts.push({ label: `surface:${surface.role}:guidePoint:${i}`, text: surface.comparisonGuide.essentialPoints[i]! })
      }
    }
    if (surface.fadedPracticeGuide?.finalStepSummary) {
      formativeEchoTexts.push({ label: `surface:${surface.role}:finalStepSummary`, text: surface.fadedPracticeGuide.finalStepSummary })
    }
  }
  for (const claim of safeClaims) {
    formativeEchoTexts.push({ label: `claim:${claim.order}`, text: claim.claim })
  }
  if (formativeEchoTexts.length > 0) {
    const retrievalObjectiveIds = await resolveSessionRetrievalObjectiveIds(ctx, userId, {
      session,
      blueprint,
      content,
      blocks,
      extraCandidateObjectiveIds: [
        ...surfaces.map(surface => surface.targetObjectiveId),
        ...safeClaims.map(claim => claim.targetObjectiveId),
      ],
    })
    const retrievalRubrics = await loadDistinctRetrievalObjectiveRubrics(
      ctx,
      userId,
      session.primaryObjectiveId,
      retrievalObjectiveIds,
    )
    const rubricsToCheck: unknown[] = [
      ...(content.assessmentRubricSnapshot !== undefined ? [content.assessmentRubricSnapshot] : []),
      ...(objective.assessmentContract !== undefined ? [objective.assessmentContract] : []),
      ...retrievalRubrics,
    ]
    if (detectPrivateRubricEcho({ rubrics: rubricsToCheck, texts: formativeEchoTexts }).leaked) {
      return unavailable('evidence_unavailable')
    }
  }

  const formativeSlots: Infer<typeof projectedFormativeSlotSummaryValidator>[] = []
  for (const stage of LEARN_V2_FORMATIVE_STAGES) {
    if (stage === 'retrieval' && content.retrievalApplicability !== 'selected') continue
    for (const slot of readiness.slotsByStage.get(stage) ?? []) {
      if (
        slot.scopeKind !== 'v2'
        || slot.evidenceStatus !== 'available'
        || slot.invalidatedAt !== undefined
        || slot.contextPins.kind !== 'session'
        || slot.contextPins.sessionContentId !== content._id
        || slot.contextPins.contentRevision !== content.revision
        || !sameStoredTeachingRef(teachingRef, slot.teachingExecutionRef)
      ) {
        continue
      }
      formativeSlots.push({
        stage,
        responseSlotId: slot._id,
        revision: slot.revision,
        status: slot.status,
      })
    }
  }

  return {
    status: 'available',
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    studySessionId: session._id,
    sessionContentId: content._id,
    contentRevision: content.revision,
    retrievalApplicability: content.retrievalApplicability ?? 'retrieval_target_unknown',
    applicationReady: readiness.ready && !activeTestOnly.blocked && !applicationSealed,
    applicationBlockingReasons: activeTestOnly.blocked
      ? [...new Set([...readiness.blockingReasons, activeTestOnly.reasonCode])]
      : readiness.blockingReasons,
    applicationSealed,
    activeTestOpen: activeTestOnly.blocked,
    compactStageState: compact,
    formativeSlots,
    surfaces,
    withheldSurfaces,
    claims: safeClaims,
  }
}
