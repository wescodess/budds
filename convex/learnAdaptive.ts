import { assertPilotGenerationAllowed, hasObservedPilotAuthority, hasStoredPilotScope, observedPilotVoidId, pilotPartitionPage, takeWithoutLegacyPilotRows } from './lib/learnV2PilotBoundary'
import { contributionSourceTables } from './lib/learnV2PilotReferences'
import { readLearnSessionAssessment, releaseLearnPlanPin } from './lib/learnV2PlanPins'
import { getLiveFolder } from './lib/folderAncestry'
import { resolveStoredMeasurementWork } from './lib/learnV2StoredWork'
import { matchesLearnCanvasActivity } from './lib/learnV2CanvasBinding'
import { readLearnActiveWorkPlan, readLearnSessionPlanAuthority } from './lib/learnV2FixedChecks'
import { getLearnSession } from './lib/learnV2SessionStates'
import { isLearnReadIncomplete, learnReadContext } from './lib/learnV2AuthorityReads'
import { recordTodayDeliveryInterruption } from './lib/learnV2TodayAdmission'
import { LearnInputValidationError, LearnScoringInputError, LearnAccessError, LearnScoringProtocolError } from '../shared/learn-v2-errors'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../shared/learn-phase-e-capabilities'
import {
  buildContributionConceptProvenance,
  linkCanonicalAssessedResultForContributionInTx,
  syncConvertedContributionConceptLineageInTx,
  syncRecordedContributionConceptLineageInTx,
} from './lib/learnConceptLineage'
import { defineTeachingRead } from './lib/learnV2TeachingReads'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import type { VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice4Guards'
import { isDownstreamPublicSourceWithdrawn } from './lib/learnPhaseGDownstreamAuthority'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { v, type Infer } from 'convex/values'
import { paginationOptsValidator } from 'convex/server'
import { api, internal } from './_generated/api'
import { mutation, pilotMutation as retentionMutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { action as pilotAction } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { AdaptiveCommandRejection, executeAdaptiveThreadCommand, initiateAdaptiveThreadDeletion } from './learnAdaptiveCommands'
import { requireAdaptiveMutationAccess, requireAdaptiveQueryAccess, CURRENT_V2_FALLBACK_ROUTE, CLASSIC_LEARN_FALLBACK_ROUTE, type AdaptiveLearnFallbackRoute, type AdaptiveLearnPublicStatus } from './lib/adaptiveLearnAccess'
import { isOperableDiagnosticActivity, liveEvidenceState, storedPlan } from './learnAdaptiveRecovery'
import { composeAdaptiveActivityPlan, replayAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import { loadReadyCanvas, loadTreatmentReadyCanvasInTx } from './learnAdaptiveCanvas'
import { requireAuth } from './lib/auth'
import { masteryAttemptArgs, masteryAttemptReturnValidator, scoreMasterySubmissionForOwner, submitMasteryAttemptForOwner, type MasteryAttemptActionResult } from './learnV2Mastery'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { assertAudioTeaching, assertQuizTeaching, assertTeachingInputs } from './lib/learnV2AssessmentLineage'
import { messageReplayAccess } from './lib/learnV2ReplayAccess'
import { needFirstDraftArgsValidator } from '../shared/learn-adaptive-draft'
import { ADAPTIVE_OVERRIDE_VERSION, adaptiveOverrideOptionValidator, fixedNextPlanForOverride, projectAdaptiveControls, reasonTextForActivity } from '../shared/learn-adaptive-controls'
import { ADAPTIVE_REPRESENTATIVE_COMPLETION_VERSION, presentNextAction, representativeNextAction } from '../shared/learn-adaptive-completion'
import { LEARN_V2_MASTERY_THRESHOLD, masteryStateValidator } from '../shared/learn-v2-mastery'
import { learnActivityEventDedupeHash, writeLearnActivityEvent } from './lib/learnAdaptiveEvents'
import { adaptiveArtifactKindValidator, adaptiveArtifactStatusValidator, boundedArtifactText } from '../shared/learn-adaptive-artifact'
import { queueAdaptiveArtifactDeletion } from './lib/learnAdaptiveArtifacts'
import { prepareAdaptiveCommand } from '../shared/adaptive-command-authority'
import { createResponsePrivacyReadContext, privacyRead } from './lib/learnV2PrivacyReadContext'
import { adaptiveActivityStatus, adaptiveActivitySummary, adaptiveFallback, adaptiveIntent, adaptiveLifecycle,
  adaptiveThreadSummary, canReadActivityTeaching, disclosureLiterals, nonFactualPrimitive, pageFields, projectFields,
  projectNonFactualPayload, projectSourceScope, resolveAssessmentDisclosureContext } from './lib/learnV2AssessmentDisclosure'
import {
  evaluateSessionAdmissionForOwner,
  isAdmittedSessionContinuationValid,
  isMeasurementOnlyPurpose,
  isMeasurementOnlySession,
  readSessionPrerequisiteReadiness,
} from './lib/learnV2PrerequisiteReadiness'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import { isProspectivePhaseDSession } from './lib/learnV2ApplicationAuthority'
import {
  isPhaseDTeachingRuntimeActive,
  resolveCallerPhaseDEligibility,
  shouldFailClosedOnPhaseDRecord,
} from './lib/learnV2PhaseDCanvasProjection'
import { observeRootTeachingAccount } from './lib/learnV2TeachingExecution'

const memoryPreferenceKeyValidator = v.union(v.literal('representation'), v.literal('pace'), v.literal('practice_style'))
const memoryPreferenceOperationValidator = v.union(v.literal('set'), v.literal('disable'), v.literal('clear'))
const MEMORY_HISTORY_LIMIT = 8
const PROMOTION_HISTORY_LIMIT = 20

const contributionSourceIdValidator = v.union(
  v.object({ feature: v.literal('chat'), id: v.id('messages') }),
  v.object({ feature: v.literal('quiz'), id: v.id('quizzes') }),
  v.object({ feature: v.literal('flashcards'), id: v.id('flashcardRoomVersions') }),
  v.object({ feature: v.literal('podcast'), id: v.id('audioOverviews') }),
  v.object({ feature: v.literal('documents'), id: v.id('documents') }),
)
export type ContributionSource = Infer<typeof contributionSourceIdValidator>
const contributionSubmissionSourceValidator = v.object({ feature: v.string(), id: v.string(), revision: v.string() })
const CONTRIBUTION_VERSION = 'learn-adaptive.contribution.v1' as const
const contributionSummary = v.object({ _id: v.id('learningThreadContributions'), _creationTime: v.number(), threadId: v.id('learningThreads'),
  sourceFeature: disclosureLiterals(['chat', 'quiz', 'flashcards', 'podcast', 'documents']), sourceIdentity: v.string(), sourceRevision: v.string(),
  contributionKind: disclosureLiterals(['context', 'question', 'result', 'artifact', 'source']), provenanceVersion: v.literal(CONTRIBUTION_VERSION),
  classification: disclosureLiterals(['accepted_evidence', 'synthesis', 'inference', 'unknown', 'non_factual']),
  metadata: v.object({ role: v.optional(disclosureLiterals(['background', 'practice', 'review'])) }),
  sourceStatus: disclosureLiterals(['available', 'source_unavailable']), createdAt: v.number(),
  evidenceIntegrity: disclosureLiterals(['not_required', 'accepted', 'conflict', 'unavailable']) })
const proposalSummary = v.object({ _id: v.id('learningThreadPromotionProposals'), threadId: v.id('learningThreads'), kind: disclosureLiterals(['review', 'mastery']),
  basis: disclosureLiterals(['useful_artifact', 'representative_performance']), proposalVersion: v.string(), threadRevision: v.number(),
  activityId: v.id('learningThreadActivities'), activityPlanRevision: v.number(), artifactId: v.optional(v.id('learningThreadArtifacts')),
  artifactRevision: v.optional(v.number()), attemptId: v.optional(v.id('masteryAttempts')), representativeOutcome: v.optional(disclosureLiterals(['passed', 'needs_practice'])),
  learningVoidId: v.optional(v.id('learningVoids')), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.optional(v.id('learnObjectives')),
  sessionContentId: v.optional(v.id('sessionContent')), createdAt: v.number() })
const artifactSummary = v.object({ id: v.id('learningThreadArtifacts'), activityId: v.id('learningThreadActivities'), artifactKind: adaptiveArtifactKindValidator,
  revision: v.number(), title: v.string(), summary: v.string(), status: adaptiveArtifactStatusValidator, createdAt: v.number(), updatedAt: v.number(),
  historical: v.boolean(), readOnly: v.boolean(), evidenceLabel: v.union(v.literal('evidence_unavailable'), v.null()) })
const conversionSummary = v.object({ activityDocumentId: v.id('learningThreadActivities'), activityId: v.string(), activityClass: v.literal('non_factual'),
  boundaryOrdinal: v.number(), planRevision: v.number(), replacesActivityId: v.union(v.string(), v.null()) })

async function canReadActivitySummary(ctx: QueryCtx | MutationCtx, thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'>, teachingGuard?: VersionedTeachingTxGuard) {
  if (!await canReadActivityTeaching(ctx, thread, activity, teachingGuard)) return false
  return !LEARN_MEASUREMENT_CAPABILITIES.responses || (await replayAdaptiveActivityPlan(storedPlan(activity))).ok
}

function normalizeContributionSource(ctx: QueryCtx | MutationCtx, feature: string, sourceId: string): ContributionSource | null {
  if (feature === 'chat') { const id = ctx.db.normalizeId('messages', sourceId); return id ? { feature, id } : null }
  if (feature === 'quiz') { const id = ctx.db.normalizeId('quizzes', sourceId); return id ? { feature, id } : null }
  if (feature === 'flashcards') { const id = ctx.db.normalizeId('flashcardRoomVersions', sourceId); return id ? { feature, id } : null }
  if (feature === 'podcast') { const id = ctx.db.normalizeId('audioOverviews', sourceId); return id ? { feature, id } : null }
  if (feature === 'documents') { const id = ctx.db.normalizeId('documents', sourceId); return id ? { feature, id } : null }
  return null
}

async function contributionDigest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export async function loadContributionSource(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  source: ContributionSource,
  options: { skipTeachingLineage?: boolean } = {},
) {
  const withConceptProvenance = (revision: string) => (
    HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity
      ? { revision, conceptProvenance: buildContributionConceptProvenance(source.feature, String(source.id)) }
      : { revision }
  )
  if (source.feature === 'chat') {
    const row = await ctx.db.get(source.id)
    if (!row || row.userId !== userId) return null
    const conversation = await ctx.db.get(row.conversationId)
    if (!conversation || conversation.userId !== userId || !(await getLiveFolder(ctx, userId, conversation.folderId))) return null
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const access = await messageReplayAccess(ctx, userId, row)
      if (!access.ownText || row.role !== 'user') return null
    }
    return withConceptProvenance(await contributionDigest(JSON.stringify(row)))
  }
  if (source.feature === 'flashcards') {
    const row = await ctx.db.get(source.id)
    if (!row || row.userId !== userId) return null
    const room = await ctx.db.get(row.roomId)
    if (!room || room.userId !== userId || !(await getLiveFolder(ctx, userId, room.folderId))) return null
    if (!options.skipTeachingLineage) {
      await assertTeachingInputs(ctx, userId, [{ kind: 'flashcard_version', id: row._id }])
    }
    return withConceptProvenance(await contributionDigest(JSON.stringify(row)))
  }
  if (source.feature === 'quiz') {
    const row = await ctx.db.get(source.id)
    if (!row || row.userId !== userId || row.status !== 'ready' || row.deletedAt !== undefined
      || !(await getLiveFolder(ctx, userId, row.folderId))) return null
    const questions = await ctx.db.query('quizQuestions')
      .withIndex('by_quizId', q => q.eq('quizId', row._id)).take(201)
    if (questions.length > 200 || questions.some(question => question.userId !== userId)) return null
    if (!options.skipTeachingLineage) {
      await assertQuizTeaching(ctx, userId, row._id)
    }
    const sourceRecord = JSON.stringify([row, questions])
    if (new TextEncoder().encode(sourceRecord).length > 500_000) return null
    return withConceptProvenance(await contributionDigest(sourceRecord))
  }
  if (source.feature === 'podcast') {
    const row = await ctx.db.get(source.id)
    if (!row || row.userId !== userId || row.status !== 'ready' || !(await getLiveFolder(ctx, userId, row.folderId))) return null
    if (!options.skipTeachingLineage) {
      await assertAudioTeaching(ctx, row)
    }
    return withConceptProvenance(await contributionDigest(JSON.stringify(row)))
  }
  const row = await ctx.db.get(source.id)
  if (!row || row.userId !== userId || !(await getLiveFolder(ctx, userId, row.folderId))) return null
  if (row.status !== 'success') return null
  if (!options.skipTeachingLineage) {
    await assertTeachingInputs(ctx, userId, [{ kind: 'document', id: row._id }])
  }
  return withConceptProvenance(await contributionDigest(JSON.stringify(row)))
}

export const inspectContributionSource = query({
  args: { source: contributionSourceIdValidator },
  returns: v.object({ status: disclosureLiterals(['available', 'unavailable']), revision: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const source = await loadContributionSource(ctx, userId, args.source)
    return source ? { status: 'available' as const, revision: source.revision }
      : { status: 'unavailable' as const, revision: null }
  },
})

export const listThreadContributions = query({
  args: { threadId: v.id('learningThreads'), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(contributionSummary), ...pageFields }),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return { page: [], isDone: true, continueCursor: '' }
    const result = await ctx.db.query('learningThreadContributions')
      .withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', args.threadId))
      .order('desc').paginate({ cursor: args.paginationOpts.cursor, numItems: Math.min(50, Math.max(1, Math.floor(args.paginationOpts.numItems))) })
    return { isDone: result.isDone, continueCursor: result.continueCursor, splitCursor: result.splitCursor, pageStatus: result.pageStatus, page: await Promise.all(result.page.map(async contribution => {
      const evidenceIntegrity = await contributionEvidenceIntegrity(ctx, userId, thread, contribution)
      return { ...projectFields(contributionSummary.fields, { ...contribution, evidenceIntegrity }), metadata: { role: contribution.metadata.role }, evidenceIntegrity }
    })) }
  },
})

async function contributionEvidenceIntegrity(
  ctx: QueryCtx | MutationCtx, userId: string, thread: Doc<'learningThreads'>,
  contribution: Doc<'learningThreadContributions'>,
): Promise<'not_required' | 'accepted' | 'conflict' | 'unavailable'> {
  if (!contribution.evidenceSnapshotId) return contribution.classification === 'accepted_evidence' ? 'unavailable' : 'not_required'
  const snapshot = await ctx.db.get(contribution.evidenceSnapshotId)
  if (!snapshot || snapshot.userId !== userId || snapshot.status !== 'user_accepted'
    || snapshot.effectiveStatus !== 'user_accepted' || snapshot.evidencePurgedAt !== undefined
    || snapshot.rightsStatus !== 'permitted'
    || (thread.learningVoidId && snapshot.learningVoidId !== thread.learningVoidId)) return 'unavailable'
  if (snapshot.conflictStatus !== 'clear') return 'conflict'
  const excerpt = await ctx.db.query('learnSourceExcerpts')
    .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q
      .eq('userId', userId).eq('sourceSnapshotId', snapshot._id).eq('evidencePurgedAt', undefined)).first()
  if (!excerpt || excerpt.rightsStatus !== 'permitted' || !excerpt.excerpt?.trim()) return 'unavailable'
  if (contribution.sourceFeature !== 'documents') return 'unavailable'
  const documentId = ctx.db.normalizeId('documents', contribution.sourceIdentity)
  const document = documentId && await ctx.db.get(documentId)
  const identity = await ctx.db.get(snapshot.sourceIdentityId)
  if (!document || document.userId !== userId || !identity || identity.userId !== userId
    || identity.folderDocumentId !== document._id || identity.tombstonedAt !== undefined
    || (!document.sourceRevision && !document.contentHash)
    || (document.sourceRevision && snapshot.sourceRevision !== document.sourceRevision)
    || (document.contentHash && snapshot.contentHash !== document.contentHash)
    || await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity)) return 'unavailable'
  return 'accepted'
}

export const recordContribution = mutation({
  args: {
    threadId: v.id('learningThreads'), source: contributionSubmissionSourceValidator,
    contributionKind: v.string(), classification: v.string(),
    evidenceSnapshotId: v.optional(v.id('learnSourceSnapshots')),
    metadata: v.object({ role: v.optional(v.string()) }), expectedRevision: v.number(), idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveMutationAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' }) || ['ended', 'rollback'].includes(thread.lifecycle))
      return { kind: 'rejected' as const, code: 'thread_unavailable' as const, recovery: 'select_thread' as const }
    const reject = async (code: 'invalid_key' | 'source_unavailable' | 'source_revision_changed' | 'evidence_unavailable' | 'invalid_provenance' | 'duplicate_key' | 'unsupported_source' | 'oversized_payload') => {
      const semanticKey = `contribution:rejection:${await contributionDigest(JSON.stringify([args.idempotencyKey.slice(0, 128), code]))}`
      await writeLearnActivityEvent(ctx, { userId, threadId: thread._id, eventType: 'contribution_rejected', eventVersion: 'contribution_rejected.v1',
        sourceVersion: CONTRIBUTION_VERSION, contractVersion: CONTRIBUTION_VERSION, semanticKey,
        occurredAt: Date.now(), reasonCode: code, outcomeCode: 'rejected', metadata: {} })
      return { kind: 'rejected' as const, code, recovery: code === 'source_revision_changed' ? 'refresh_source' as const : 'review_contribution' as const }
    }
    if (JSON.stringify(args).length > 4096 || args.source.id.length > 128 || args.source.revision.length > 80
      || args.contributionKind.length > 32 || args.classification.length > 32 || (args.metadata.role?.length ?? 0) > 32)
      return await reject('oversized_payload')
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(args.idempotencyKey)) return await reject('invalid_key')
    if (!['accepted_evidence', 'synthesis', 'inference', 'unknown', 'non_factual'].includes(args.classification)
      || (args.metadata.role !== undefined && !['background', 'practice', 'review'].includes(args.metadata.role))) return await reject('invalid_provenance')
    const source = normalizeContributionSource(ctx, args.source.feature, args.source.id)
    if (!source) return await reject('unsupported_source')
    await assertPilotGenerationAllowed(ctx, [{ table: contributionSourceTables[source.feature], id: source.id }], userId)
    if (!/^sha256:[a-f0-9]{64}$/.test(args.source.revision)) return await reject('source_revision_changed')
    if (args.classification === 'accepted_evidence' !== Boolean(args.evidenceSnapshotId)) return await reject('invalid_provenance')
    const allowedKinds = source.feature === 'chat' || source.feature === 'quiz' || source.feature === 'flashcards'
      ? ['context', 'question']
      : args.source.feature === 'podcast' ? ['context'] : ['source', 'context']
    if (!allowedKinds.includes(args.contributionKind)) return await reject('invalid_provenance')
    const keyHash = await contributionDigest(JSON.stringify([userId, args.idempotencyKey]))
    const requestFingerprint = await contributionDigest(JSON.stringify([args.threadId, args.source, args.contributionKind, args.classification, args.evidenceSnapshotId ?? null, args.metadata]))
    // The normalized contribution is the durable receipt for a successful append;
    // its owner-scoped key and fingerprint preserve replay/conflict identity.
    const priorKey = await ctx.db.query('learningThreadContributions')
      .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', keyHash)).unique()
    if (priorKey && (priorKey.requestFingerprint !== requestFingerprint || priorKey.threadId !== thread._id))
      return await reject('duplicate_key')
    const authoritativeSource = await loadContributionSource(ctx, userId, source)
    if (!authoritativeSource) return await reject('source_unavailable')
    if (authoritativeSource.revision !== args.source.revision) return await reject('source_revision_changed')
    if (args.evidenceSnapshotId) {
      const evidence = await ctx.db.get(args.evidenceSnapshotId)
      if (!evidence || evidence.userId !== userId || evidence.status !== 'user_accepted'
        || evidence.effectiveStatus !== 'user_accepted' || evidence.evidencePurgedAt !== undefined
        || evidence.rightsStatus !== 'permitted' || evidence.conflictStatus !== 'clear'
        || (thread.learningVoidId && evidence.learningVoidId !== thread.learningVoidId)) return await reject('evidence_unavailable')
      const excerpt = await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q
          .eq('userId', userId).eq('sourceSnapshotId', evidence._id).eq('evidencePurgedAt', undefined))
        .first()
      if (!excerpt || excerpt.rightsStatus !== 'permitted' || !excerpt.excerpt?.trim()) return await reject('evidence_unavailable')
      if (source.feature !== 'documents') return await reject('invalid_provenance')
      const document = await ctx.db.get(source.id)
      const identity = await ctx.db.get(evidence.sourceIdentityId)
      if (!document || document.userId !== userId || !identity || identity.userId !== userId
        || identity.folderDocumentId !== document._id || identity.tombstonedAt !== undefined
        || (!document.sourceRevision && !document.contentHash)
        || (document.sourceRevision && evidence.sourceRevision !== document.sourceRevision)
        || (document.contentHash && evidence.contentHash !== document.contentHash)
        || await isDownstreamPublicSourceWithdrawn(ctx, evidence, identity)) return await reject('evidence_unavailable')
    }
    if (priorKey) return priorKey.sourceStatus === 'available'
      ? { kind: 'recorded' as const, contributionId: priorKey._id, replayed: true, revision: thread.revision }
      : await reject('source_unavailable')
    const provenanceKey = await contributionDigest(JSON.stringify(['learn-thread-contribution.v1', userId, String(thread._id), source.feature, String(source.id), args.source.revision, args.contributionKind]))
    const priorOrigin = await ctx.db.query('learningThreadContributions')
      .withIndex('by_userId_and_provenanceKey', q => q.eq('userId', userId).eq('provenanceKey', provenanceKey)).unique()
    if (priorOrigin) return priorOrigin.threadId === thread._id && priorOrigin.requestFingerprint === requestFingerprint
      ? priorOrigin.sourceStatus === 'available'
        ? { kind: 'recorded' as const, contributionId: priorOrigin._id, replayed: true, revision: thread.revision }
        : await reject('source_unavailable')
      : await reject('duplicate_key')
    if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision !== thread.revision)
      return { kind: 'conflict' as const, code: 'stale_revision' as const, actualRevision: thread.revision, recovery: 'refresh_thread' as const }
    const now = Date.now()
    const contributionId = await ctx.db.insert('learningThreadContributions', {
      userId, threadId: thread._id, sourceFeature: source.feature, sourceIdentity: String(source.id),
      sourceRevision: args.source.revision, contributionKind: args.contributionKind as 'context' | 'question' | 'result' | 'artifact' | 'source',
      provenanceVersion: CONTRIBUTION_VERSION, provenanceKey, classification: args.classification as 'accepted_evidence' | 'synthesis' | 'inference' | 'unknown' | 'non_factual',
      ...(args.evidenceSnapshotId ? { evidenceSnapshotId: args.evidenceSnapshotId } : {}),
      metadata: args.metadata as { role?: 'background' | 'practice' | 'review' }, sourceStatus: 'available', idempotencyKeyHash: keyHash, requestFingerprint, createdAt: now,
    })
    await writeLearnActivityEvent(ctx, { userId, threadId: thread._id, eventType: 'contribution_recorded', eventVersion: 'contribution_recorded.v1',
      sourceVersion: CONTRIBUTION_VERSION, contractVersion: CONTRIBUTION_VERSION, semanticKey: `contribution:${String(contributionId)}`,
      occurredAt: now, reasonCode: 'source_verified', outcomeCode: 'recorded', metadata: {} })
    if (HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      await syncRecordedContributionConceptLineageInTx(ctx, userId, {
        contributionId,
        threadId: thread._id,
        learningVoidId: thread.learningVoidId,
        evidenceSnapshotId: args.evidenceSnapshotId,
        now,
      })
    }
    return { kind: 'recorded' as const, contributionId, replayed: false, revision: thread.revision }
  },
})

export const convertContributionToActivity = mutation({
  args: { threadId: v.id('learningThreads'), contributionId: v.id('learningThreadContributions'),
    expectedRevision: v.number(), idempotencyKey: v.string() },
  returns: v.union(v.object({ kind: v.literal('ok'), value: conversionSummary, revision: v.number(), receiptId: v.string() }),
    v.object({ kind: v.literal('conflict'), code: disclosureLiterals(['stale_revision', 'duplicate_key', 'activity_boundary_changed']), expectedRevision: v.number(), actualRevision: v.number(), authority: v.literal('convex') }),
    v.object({ kind: disclosureLiterals(['denied', 'blocked', 'invalid']), code: v.string(), message: v.string(), retryable: v.boolean() })),
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
    commandName: 'convertContributionToActivity', payload: { contributionId: String(args.contributionId) },
    returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      const contribution = await commandCtx.db.get(args.contributionId)
      if (!contribution || contribution.userId !== userId || contribution.threadId !== thread._id)
        throw new AdaptiveCommandRejection('blocked', 'contribution_unavailable', 'Contribution is unavailable')
      const blocked = async (code: string) => {
        if (code === 'source_unavailable' || code === 'source_revision_changed'
          || code === 'evidence_unavailable' || code === 'evidence_conflict') {
          await writeLearnActivityEvent(commandCtx, { userId, threadId: thread._id,
            eventType: 'cross_feature_activity_invalidated', eventVersion: 'cross_feature_activity_invalidated.v1',
            sourceVersion: CONTRIBUTION_VERSION, contractVersion: CONTRIBUTION_VERSION,
            semanticKey: `contribution:${String(contribution._id)}:invalidated:${code}`,
            occurredAt: Date.now(), reasonCode: code, outcomeCode: 'invalidated', metadata: {} })
        }
        await writeLearnActivityEvent(commandCtx, { userId, threadId: thread._id,
          eventType: 'cross_feature_activity_blocked', eventVersion: 'cross_feature_activity_blocked.v1',
          sourceVersion: CONTRIBUTION_VERSION, contractVersion: CONTRIBUTION_VERSION,
          semanticKey: `contribution:${String(contribution._id)}:conversion:${code}`,
          occurredAt: Date.now(), reasonCode: code, outcomeCode: 'blocked', metadata: {} })
        throw new AdaptiveCommandRejection('blocked', code, 'Contribution cannot be converted at this boundary')
      }
      if (thread.lifecycle === 'draft' || thread.lifecycle === 'rollback') return await blocked('thread_not_ready')
      if (thread.initialDecision?.status === 'pending') return await blocked('clarification_pending')
      if (contribution.sourceStatus !== 'available') return await blocked('source_unavailable')
      const source = normalizeContributionSource(commandCtx, contribution.sourceFeature, contribution.sourceIdentity)
      if (!source) return await blocked('source_unavailable')
      const currentSource = await loadContributionSource(commandCtx, userId, source)
      if (!currentSource) return await blocked('source_unavailable')
      if (currentSource.revision !== contribution.sourceRevision) return await blocked('source_revision_changed')
      const evidenceIntegrity = await contributionEvidenceIntegrity(commandCtx, userId, thread, contribution)
      if (evidenceIntegrity === 'conflict') return await blocked('evidence_conflict')
      if (evidenceIntegrity === 'unavailable') return await blocked('evidence_unavailable')
      // A snapshot marked accepted_evidence only proves that one source snapshot
      // was accepted. Factual conversion requires independent V2 claim and
      // session pins, which the contribution contract does not supply.
      if (contribution.classification === 'accepted_evidence') return await blocked('factual_authority_unavailable')
      const latest = await commandCtx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_threadId_and_boundaryOrdinal', q => q.eq('userId', userId).eq('threadId', thread._id))
        .order('desc').first()
      if (latest && (thread.currentActivityId !== latest._id || ['started', 'submitted', 'scoring', 'feedback', 'reconciling'].includes(latest.status)))
        return await blocked('activity_boundary_unavailable')
      if (!latest && thread.currentActivityId) return await blocked('activity_boundary_unavailable')
      const priorConversion = await commandCtx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_attribution_contributionId', q => q
          .eq('userId', userId).eq('attribution.contributionId', String(contribution._id))).first()
      if (priorConversion) return await blocked('contribution_already_converted')
      const boundaryOrdinal = (latest?.boundaryOrdinal ?? 0) + 1
      const planRevision = (latest?.planRevision ?? 0) + 1
      const activityId = `contribution:${String(contribution._id)}:${boundaryOrdinal}`
      const composed = await composeAdaptiveActivityPlan({
        activityId, threadId: String(thread._id), boundaryOrdinal, planRevision,
        attribution: { contributionId: String(contribution._id), sourceFeature: contribution.sourceFeature,
          classification: contribution.classification, provenanceVersion: contribution.provenanceVersion },
        activityClass: 'non_factual', intent: thread.intent, objectiveId: null,
        purpose: 'Plan a useful next learning move with an attributed reference.',
        reasonCode: 'cross_feature_contribution',
        primitiveSequence: [{ type: 'artifact_workspace', action: 'save_artifact', props: {
          prompt: 'Write a next step or practice plan. Your selected contribution is attributed as a reference; its contents are not shown in this activity.',
          artifactKind: 'plan', starterText: 'My next learning step is to…',
        } }],
        requiredAction: { kind: 'save_artifact', label: 'Save artifact' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'learner_response', responseFormat: 'long_text', passingScorePercent: null },
        accessibilityMetadata: { heading: 'Plan your next move', instructions: 'Use the attributed contribution as a reference to write a plan. Its contents are not shown here, and this is not scored.', focusTargetTestId: 'learn-primitive-artifact-workspace', liveRegionMode: 'polite' },
        pins: { learningVoidId: null, blueprintRevisionId: null, objectiveId: null, sessionContentId: null },
        evidenceReferences: [], generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: thread.revision, routerVersion: 'learn-adaptive.contribution-conversion.v1',
          availableTime: thread.availableTime, sourceState: await liveEvidenceState(commandCtx, thread), sourceInputs: [],
          priorActivityId: latest?.activityId ?? null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
        replacesActivityId: latest?.activityId,
      })
      const now = Date.now()
      const activityDocumentId = await commandCtx.db.insert('learningThreadActivities', {
        userId, threadId: thread._id, attribution: { contributionId: String(contribution._id),
          sourceFeature: contribution.sourceFeature, classification: contribution.classification,
          provenanceVersion: contribution.provenanceVersion },
        activityId, boundaryOrdinal, planRevision, activityClass: 'non_factual', status: 'eligible',
        planVersion: composed.planVersion, replayVersion: composed.replayVersion, contractVersion: composed.contractVersion,
        rendererVersion: composed.rendererVersion, validationVersion: composed.validationVersion,
        sequenceValidationVersion: composed.sequenceValidationVersion, fallbackVersion: composed.fallbackVersion,
        intent: composed.intent, objectiveId: null, purpose: composed.purpose, reasonCode: composed.reasonCode,
        reasonText: reasonTextForActivity({ activityClass: 'non_factual', purpose: composed.purpose,
          reasonCode: composed.reasonCode, sourceState: composed.decisionInputs.sourceState }),
        primitivePlan: composed.primitivePlan, requiredAction: composed.requiredAction,
        evaluationContract: composed.evaluationContract, fallback: composed.fallback,
        accessibilityMetadata: composed.accessibilityMetadata, learningVoidId: null, blueprintRevisionId: null,
        sessionContentId: null, evidenceReferences: [], generationInputs: composed.generationInputs,
        decisionInputs: composed.decisionInputs, replacesActivityId: composed.replacesActivityId,
        canonicalInputSnapshot: composed.canonicalInputSnapshot, inputDigest: composed.inputDigest,
        createdAt: now, updatedAt: now,
      })
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, { currentActivityId: activityDocumentId, lifecycle: 'active',
        nextAction: { kind: 'save_artifact', label: 'Save artifact', reasonCode: composed.reasonCode, activityId },
        revision, updatedAt: now })
      await writeLearnActivityEvent(commandCtx, { userId, threadId: thread._id, activityId: activityDocumentId,
        eventType: 'activity_eligible', eventVersion: 'activity_eligible.v1',
        sourceVersion: composed.planVersion, contractVersion: composed.contractVersion,
        semanticKey: `activity:${activityId}:eligible`, occurredAt: now, reasonCode: composed.reasonCode,
        outcomeCode: 'eligible', metadata: { activityClass: 'non_factual', boundaryOrdinal, planRevision } })
      await writeLearnActivityEvent(commandCtx, { userId, threadId: thread._id, activityId: activityDocumentId,
        eventType: 'cross_feature_activity_created', eventVersion: 'cross_feature_activity_created.v1',
        sourceVersion: CONTRIBUTION_VERSION, contractVersion: composed.contractVersion,
        semanticKey: `contribution:${String(contribution._id)}:activity:${activityId}`, occurredAt: now,
        reasonCode: 'contribution_converted', outcomeCode: 'created', metadata: { activityClass: 'non_factual', boundaryOrdinal, planRevision } })
      if (HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
        await syncConvertedContributionConceptLineageInTx(commandCtx, userId, {
          contribution,
          thread,
          now,
        })
      }
      return { value: { activityDocumentId, activityId, activityClass: 'non_factual' as const,
        boundaryOrdinal, planRevision, replacesActivityId: latest?.activityId ?? null }, revision }
    },
  }),
})

export const listPromotionProposals = query({
  args: { threadId: v.id('learningThreads') },
  returns: v.array(proposalSummary),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return []
    const rows = await ctx.db.query('learningThreadPromotionProposals')
      .withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', thread._id))
      .order('desc').take(PROMOTION_HISTORY_LIMIT)
    return rows.map(row => projectFields(proposalSummary.fields, row))
  },
})

export const requestPromotion = mutation({
  args: {
    threadId: v.id('learningThreads'), kind: v.union(v.literal('review'), v.literal('mastery')),
    artifactId: v.optional(v.id('learningThreadArtifacts')),
    activityId: v.optional(v.id('learningThreadActivities')),
    expectedRevision: v.number(), idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
    commandName: 'requestPromotion',
    payload: { kind: args.kind, artifactId: args.artifactId ?? null, activityId: args.activityId ?? null },
    returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      if (thread.lifecycle === 'ended' || thread.lifecycle === 'rollback')
        throw new AdaptiveCommandRejection('blocked', 'thread_not_editable', 'This thread cannot accept a promotion proposal')
      if (Boolean(args.artifactId) === Boolean(args.activityId))
        throw new AdaptiveCommandRejection('invalid', 'promotion_basis_required', 'Choose one saved artifact or representative performance')

      const artifact = args.artifactId ? await commandCtx.db.get(args.artifactId) : null
      if (args.artifactId && (!artifact || artifact.userId !== userId || artifact.threadId !== thread._id
        || artifact.status !== 'saved' || !artifact.title.trim() || !artifact.summary.trim()))
        throw new AdaptiveCommandRejection('blocked', 'artifact_unavailable', 'The saved artifact is unavailable')

      const activityId = artifact?.activityId ?? args.activityId!
      const activity = await commandCtx.db.get(activityId)
      if (!activity || activity.userId !== userId || activity.threadId !== thread._id
        || activity.status === 'replaced' || activity.status === 'blocked')
        throw new AdaptiveCommandRejection('blocked', 'activity_unavailable', 'The activity is unavailable')
      if (thread.authorityKind === 'v2_mission') {
        const learningVoid = thread.learningVoidId ? await commandCtx.db.get(thread.learningVoidId) : null
        if (!learningVoid || learningVoid.userId !== userId || activity.learningVoidId !== learningVoid._id)
          throw new AdaptiveCommandRejection('blocked', 'authority_changed', 'The learning mission has changed')
      }
      if (activity.activityClass === 'factual' && await artifactEvidenceUnavailable(commandCtx, thread, activity))
        throw new AdaptiveCommandRejection('blocked', 'evidence_unavailable', 'Review the source before requesting promotion')

      const completion = artifact ? null : await representativeCompletion(commandCtx, userId, activity)
      if (!artifact && (!completion || !activity.masteryAttemptId))
        throw new AdaptiveCommandRejection('blocked', 'representative_unavailable', 'A representative outcome is unavailable')
      if (!artifact && args.kind === 'mastery' && completion?.status !== 'passed')
        throw new AdaptiveCommandRejection('blocked', 'representative_not_passed', 'A passing representative outcome is required')

      const now = Date.now()
      const proposalId = await commandCtx.db.insert('learningThreadPromotionProposals', {
        userId, threadId: thread._id, kind: args.kind,
        basis: artifact ? 'useful_artifact' as const : 'representative_performance' as const,
        proposalVersion: 'learn-adaptive.promotion-proposal.v1',
        threadRevision: thread.revision, activityId: activity._id, activityPlanRevision: activity.planRevision,
        ...(artifact ? { artifactId: artifact._id, artifactRevision: artifact.revision } : {}),
        ...(!artifact && activity.masteryAttemptId ? { attemptId: activity.masteryAttemptId, representativeOutcome: completion!.status } : {}),
        ...(thread.learningVoidId ? { learningVoidId: thread.learningVoidId } : {}),
        ...(activity.blueprintRevisionId ? { blueprintRevisionId: activity.blueprintRevisionId } : {}),
        ...(activity.objectiveId ? { objectiveId: activity.objectiveId } : {}),
        ...(activity.sessionContentId ? { sessionContentId: activity.sessionContentId } : {}),
        createdAt: now,
      })
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, { revision, updatedAt: now })
      return { value: { proposalId, kind: args.kind,
        basis: artifact ? 'useful_artifact' as const : 'representative_performance' as const }, revision }
    },
  }),
})
type MemoryProjection = {
  ownerId: Id<'users'>
  threadId: Id<'learningThreads'>
  threadRevision: number
  lifecycle: Doc<'learningThreads'>['lifecycle']
  unresolvedPoint: string | null
  nextAction: { label: string } | null
  evidenceState: string
  preferences: { key: Doc<'learningThreadPreferences'>['key'], value: string | null, state: 'active' | 'disabled', revision: number }[]
  artifacts: { id: Id<'learningThreadArtifacts'>, kind: Doc<'learningThreadArtifacts'>['artifactKind'], title: string,
    summary: string, status: 'draft' | 'saved', revision: number, updatedAt: number,
    historical: boolean, readOnly: boolean, evidenceLabel: 'evidence_unavailable' | null }[]
  history: { activityId: string, purpose: string, status: Doc<'learningThreadActivities'>['status'],
    activityClass: Doc<'learningThreadActivities'>['activityClass'], updatedAt: number, readOnly: true,
    evidenceStatus: 'ready' | 'unavailable' | 'not_required',
    attempt: { id: Id<'masteryAttempts'>, scorePercent: number, masteryStateAfter: Doc<'masteryRecords'>['state'] | null } | null }[]
  promotionCandidates: { basis: 'useful_artifact' | 'representative_performance', sourceId: string,
    label: string, allowedKinds: ('review' | 'mastery')[] }[]
  promotionProposals: { id: Id<'learningThreadPromotionProposals'>, kind: 'review' | 'mastery',
    basis: 'useful_artifact' | 'representative_performance', sourceLabel: string }[]
}

export const getMemory = query({
  args: { threadId: v.id('learningThreads') },
  returns: v.union(v.object({ ownerId: v.id('users'), threadId: v.id('learningThreads'), threadRevision: v.number(), lifecycle: adaptiveLifecycle,
    unresolvedPoint: v.union(v.string(), v.null()), nextAction: v.union(v.object({ label: v.string(), kind: v.optional(v.string()), reasonCode: v.optional(v.string()), activityId: v.optional(v.union(v.string(), v.null())) }), v.null()), evidenceState: v.string(),
    preferences: v.array(v.object({ key: memoryPreferenceKeyValidator, value: v.union(v.string(), v.null()), state: disclosureLiterals(['active', 'disabled']), revision: v.number() })),
    artifacts: v.array(v.object({ id: v.id('learningThreadArtifacts'), kind: adaptiveArtifactKindValidator, title: v.string(), summary: v.string(), status: adaptiveArtifactStatusValidator,
      revision: v.number(), updatedAt: v.number(), historical: v.boolean(), readOnly: v.boolean(), evidenceLabel: v.union(v.literal('evidence_unavailable'), v.null()) })),
    history: v.array(v.object({ activityId: v.string(), purpose: v.string(), status: adaptiveActivityStatus, activityClass: disclosureLiterals(['factual', 'non_factual']), updatedAt: v.number(), readOnly: v.literal(true),
      evidenceStatus: disclosureLiterals(['ready', 'unavailable', 'not_required']), attempt: v.union(v.object({ id: v.id('masteryAttempts'), scorePercent: v.number(), masteryStateAfter: v.union(masteryStateValidator, v.null()) }), v.null()) })),
    promotionCandidates: v.array(v.object({ basis: disclosureLiterals(['useful_artifact', 'representative_performance']), sourceId: v.string(), label: v.string(), allowedKinds: v.array(disclosureLiterals(['review', 'mastery'])) })),
    promotionProposals: v.array(v.object({ id: v.id('learningThreadPromotionProposals'), kind: disclosureLiterals(['review', 'mastery']), basis: disclosureLiterals(['useful_artifact', 'representative_performance']), sourceLabel: v.string() })),
  }), v.null()),
  handler: async (ctx, args): Promise<MemoryProjection | null> => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return null
    const [owner, preferences, artifacts, recent, proposalRows] = await Promise.all([
      ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique(),
      ctx.db.query('learningThreadPreferences')
        .withIndex('by_userId_and_threadId_and_key', q => q.eq('userId', userId).eq('threadId', thread._id)).take(3),
      ctx.runQuery(api.learnAdaptive.listThreadArtifacts, { threadId: thread._id }),
      ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_threadId_and_boundaryOrdinal', q => q.eq('userId', userId).eq('threadId', thread._id))
        .order('desc').take(MEMORY_HISTORY_LIMIT),
      ctx.db.query('learningThreadPromotionProposals')
        .withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', thread._id))
        .order('desc').take(MEMORY_HISTORY_LIMIT),
    ])
    if (!owner) return null
    if (recent.some(row => !isLegacyTeachingAllowed([thread.teachingExecutionRef, row.teachingExecutionRef], { surface: 'canvas' }))) return null
    const history = await Promise.all(recent.filter(row => row._id !== thread.currentActivityId).map(async row => {
      const evidenceStatus = row.activityClass === 'non_factual' ? 'not_required' as const
        : row.evidenceReferences.length === 0 || await artifactEvidenceUnavailable(ctx, thread, row)
            ? 'unavailable' as const : 'ready' as const
      const completion = await representativeCompletion(ctx, userId, row)
      const storedAttempt = completion && row.masteryAttemptId ? await ctx.db.get(row.masteryAttemptId) : null
      const attempt = storedAttempt && storedAttempt.userId === userId && storedAttempt.objectiveId === row.objectiveId
        && isLegacyTeachingAllowed([thread.teachingExecutionRef, storedAttempt.teachingExecutionRef], { surface: 'canvas' })
        && typeof storedAttempt.serverScorePercent === 'number' && Number.isFinite(storedAttempt.serverScorePercent)
        ? { id: storedAttempt._id, scorePercent: storedAttempt.serverScorePercent,
            masteryStateAfter: storedAttempt.masteryStateAfter ?? null } : null
      return { activityId: row.activityId, sourceActivityId: row._id, purpose: await canReadActivitySummary(ctx, thread, row) ? row.purpose : '', status: row.status,
        activityClass: row.activityClass, updatedAt: row.updatedAt, readOnly: true as const,
        evidenceStatus, attempt, completionStatus: completion?.status ?? null }
    }))
    const continuation: { nextAction: { label: string } | null } | null = await ctx.runQuery(api.learnAdaptive.getThread, { threadId: thread._id })
    const current = thread.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
    if (current && !isLegacyTeachingAllowed([thread.teachingExecutionRef, current.teachingExecutionRef], { surface: 'canvas' })) return null
    const currentCompletion = current && current.userId === userId && current.threadId === thread._id
      && !await artifactEvidenceUnavailable(ctx, thread, current)
      ? await representativeCompletion(ctx, userId, current) : null
    const promotionCandidates: MemoryProjection['promotionCandidates'] = [
      ...artifacts.filter(row => row.status === 'saved' && !row.historical && row.title.trim() && row.summary.trim())
        .map(row => ({ basis: 'useful_artifact' as const, sourceId: String(row.id), label: row.title,
          allowedKinds: ['review', 'mastery'] as Array<'review' | 'mastery'> })),
      ...(current && currentCompletion ? [{ basis: 'representative_performance' as const,
        sourceId: String(current._id), label: current.purpose,
        allowedKinds: currentCompletion.status === 'passed' ? ['review', 'mastery'] as Array<'review' | 'mastery'> : ['review'] as Array<'review' | 'mastery'> }] : []),
      ...history.filter(row => row.completionStatus && row.evidenceStatus === 'ready')
        .map(row => ({ basis: 'representative_performance' as const, sourceId: String(row.sourceActivityId),
          label: row.purpose,
          allowedKinds: row.completionStatus === 'passed' ? ['review', 'mastery'] as Array<'review' | 'mastery'> : ['review'] as Array<'review' | 'mastery'> })),
    ]
    const artifactLabels = new Map(artifacts.map(row => [String(row.id), row]))
    const activityLabels = new Map([...(current ? [[String(current._id), current.purpose] as const] : []),
      ...history.map(row => [String(row.sourceActivityId), row.purpose] as const)])
    return {
      ownerId: owner._id,
      threadId: thread._id,
      threadRevision: thread.revision,
      lifecycle: thread.lifecycle,
      unresolvedPoint: thread.unresolvedPoint?.slice(0, 240) ?? null,
      nextAction: !LEARN_MEASUREMENT_CAPABILITIES.responses ? continuation?.nextAction ?? null : continuation?.nextAction ? { label: continuation.nextAction.label } : null,
      evidenceState: await liveEvidenceState(ctx, thread),
      preferences: preferences.map(row => ({ key: row.key, value: row.value, state: row.state, revision: row.revision })),
      artifacts: artifacts.map(row => ({ id: row.id, kind: row.artifactKind, title: row.title, summary: row.summary,
        status: row.status, revision: row.revision, updatedAt: row.updatedAt,
        historical: row.historical, readOnly: row.readOnly, evidenceLabel: row.evidenceLabel })),
      history: history.map(row => ({ activityId: row.activityId, purpose: row.purpose, status: row.status, activityClass: row.activityClass,
        updatedAt: row.updatedAt, readOnly: row.readOnly, evidenceStatus: row.evidenceStatus, attempt: row.attempt })),
      promotionCandidates,
      promotionProposals: proposalRows.map(row => ({ id: row._id, kind: row.kind, basis: row.basis,
        sourceLabel: row.artifactId ? artifactLabels.get(String(row.artifactId))?.revision === row.artifactRevision
          ? artifactLabels.get(String(row.artifactId))!.title : 'Earlier saved artifact'
          : activityLabels.get(String(row.activityId)) ?? 'Representative task' })),
    }
  },
})

export const setMemoryPreference = mutation({
  args: { threadId: v.id('learningThreads'), key: memoryPreferenceKeyValidator,
    operation: memoryPreferenceOperationValidator, value: v.optional(v.string()),
    expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
    commandName: 'setMemoryPreference', payload: { key: args.key, operation: args.operation, value: args.value ?? null },
    returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      if (thread.lifecycle === 'ended' || thread.lifecycle === 'rollback') {
        throw new AdaptiveCommandRejection('blocked', 'thread_not_editable', 'This thread is read-only')
      }
      const value = args.value?.trim() ?? ''
      if (args.operation === 'set' ? value.length < 1 || value.length > 120 : args.value !== undefined) {
        throw new AdaptiveCommandRejection('invalid', 'preference_value_invalid', 'Preference value is invalid')
      }
      const existing = await commandCtx.db.query('learningThreadPreferences')
        .withIndex('by_userId_and_threadId_and_key', q => q.eq('userId', userId).eq('threadId', thread._id).eq('key', args.key)).unique()
      if (args.operation === 'clear' && !existing) {
        throw new AdaptiveCommandRejection('blocked', 'preference_unavailable', 'Preference is unavailable')
      }
      const now = Date.now()
      if (args.operation === 'clear') await commandCtx.db.delete(existing!._id)
      else if (existing) await commandCtx.db.patch(existing._id, {
        value: args.operation === 'set' ? value : null,
        state: args.operation === 'set' ? 'active' : 'disabled', revision: existing.revision + 1, updatedAt: now,
      })
      else await commandCtx.db.insert('learningThreadPreferences', {
        userId, threadId: thread._id, key: args.key, value: args.operation === 'set' ? value : null,
        state: args.operation === 'set' ? 'active' : 'disabled', revision: 1, createdAt: now, updatedAt: now,
      })
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, { revision, updatedAt: now })
      return { value: { key: args.key, state: args.operation === 'clear' ? 'cleared' as const : args.operation === 'set' ? 'active' as const : 'disabled' as const }, revision }
    },
  }),
})

async function artifactEvidenceUnavailable(ctx: QueryCtx | MutationCtx, thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'>) {
  if (activity.activityClass !== 'factual') return false
  if (activity.status === 'blocked' || await liveEvidenceState(ctx, thread) !== 'ready') return true
  const invalidated = await ctx.db.query('learnActivityEvidenceLinks')
    .withIndex('by_userId_and_activityId_and_invalidatedAt', q => q.eq('userId', thread.userId).eq('activityId', activity._id).gt('invalidatedAt', 0))
    .first()
  return invalidated !== null
}

async function latestLiveThreadArtifact(ctx: QueryCtx | MutationCtx, thread: Doc<'learningThreads'>) {
  const [draft, saved] = await Promise.all([
    ctx.db.query('learningThreadArtifacts')
      .withIndex('by_userId_and_threadId_and_status_and_updatedAt', q => q.eq('userId', thread.userId).eq('threadId', thread._id).eq('status', 'draft'))
      .order('desc').first(),
    ctx.db.query('learningThreadArtifacts')
      .withIndex('by_userId_and_threadId_and_status_and_updatedAt', q => q.eq('userId', thread.userId).eq('threadId', thread._id).eq('status', 'saved'))
      .order('desc').first(),
  ])
  if (!draft) return saved
  if (!saved) return draft
  return draft.updatedAt > saved.updatedAt || draft.updatedAt === saved.updatedAt && String(draft._id) > String(saved._id) ? draft : saved
}

export const saveArtifact = mutation({
  args: { threadId: v.id('learningThreads'), activityId: v.string(), artifactId: v.optional(v.id('learningThreadArtifacts')),
    artifactKind: adaptiveArtifactKindValidator, title: v.string(), summary: v.string(), status: adaptiveArtifactStatusValidator,
    expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
    commandName: 'saveArtifact', payload: { activityId: args.activityId, artifactId: args.artifactId ? String(args.artifactId) : null,
      artifactKind: args.artifactKind, title: args.title, summary: args.summary, status: args.status },
    returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      if (thread.lifecycle === 'ended' || thread.lifecycle === 'rollback') throw new AdaptiveCommandRejection('blocked', 'thread_not_editable', 'Thread is unavailable for artifact editing')
      let text: ReturnType<typeof boundedArtifactText>
      try { text = boundedArtifactText(args.title, args.summary, args.status) }
      catch (error) {
        if (!(error instanceof LearnInputValidationError)) throw error
        throw new AdaptiveCommandRejection('invalid', 'artifact_text_invalid', 'Artifact title or summary is invalid')
      }
      const activity = await commandCtx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', args.activityId)).unique()
      if (!activity || activity.threadId !== thread._id) throw new AdaptiveCommandRejection('blocked', 'activity_unavailable', 'Activity is unavailable')
      if (await artifactEvidenceUnavailable(commandCtx, thread, activity)) throw new AdaptiveCommandRejection('blocked', 'artifact_evidence_unavailable', 'This activity evidence is unavailable; the artifact is read-only')
      const now = Date.now()
      let artifactId = args.artifactId
      let artifactRevision = 1
      if (artifactId) {
        const existing = await commandCtx.db.get(artifactId)
        if (!existing || existing.userId !== userId || existing.threadId !== thread._id || existing.activityId !== activity._id || existing.status === 'deleted') throw new AdaptiveCommandRejection('blocked', 'artifact_unavailable', 'Artifact is unavailable')
        artifactRevision = existing.revision + 1
        await commandCtx.db.patch(artifactId, { artifactKind: args.artifactKind, ...text, status: args.status, revision: artifactRevision, updatedAt: now })
      }
      else {
        if (thread.currentActivityId !== activity._id) throw new AdaptiveCommandRejection('blocked', 'activity_not_current', 'Current activity is unavailable')
        artifactId = await commandCtx.db.insert('learningThreadArtifacts', { userId, threadId: thread._id, activityId: activity._id,
          artifactKind: args.artifactKind, ...text, status: args.status, revision: artifactRevision, createdAt: now, updatedAt: now })
      }
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, { unresolvedPoint: (thread.unresolvedPoint ?? thread.originalNeed).slice(0, 240),
        nextAction: { kind: args.status === 'saved' ? 'review_artifact' : 'continue_artifact',
          label: args.status === 'saved' ? 'Review your saved artifact' : 'Continue your artifact',
          reasonCode: args.status === 'saved' ? 'artifact_saved' : 'artifact_draft', activityId: activity.activityId },
        revision, updatedAt: now })
      return { value: { artifactId, status: args.status, revision: artifactRevision }, revision }
    },
  }),
})

export const deleteArtifact = mutation({
  args: { threadId: v.id('learningThreads'), artifactId: v.id('learningThreadArtifacts'), expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
    commandName: 'deleteArtifact', payload: { artifactId: String(args.artifactId) },
    returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      if (thread.lifecycle === 'rollback') throw new AdaptiveCommandRejection('blocked', 'thread_not_editable', 'This thread is read-only')
      const artifact = await commandCtx.db.get(args.artifactId)
      if (!artifact || artifact.userId !== userId || artifact.threadId !== thread._id || artifact.status === 'deleted') throw new AdaptiveCommandRejection('blocked', 'artifact_unavailable', 'Artifact is unavailable')
      const removed = await queueAdaptiveArtifactDeletion(commandCtx, artifact)
      const revision = thread.revision + 1
      const now = Date.now()
      const latest = await latestLiveThreadArtifact(commandCtx, thread)
      const latestActivity = latest && await commandCtx.db.get(latest.activityId)
      const current = thread.currentActivityId && await commandCtx.db.get(thread.currentActivityId)
      const nextAction = latest && latestActivity?.userId === userId && latestActivity.threadId === thread._id
        ? { kind: latest.status === 'saved' ? 'review_artifact' : 'continue_artifact',
            label: latest.status === 'saved' ? 'Review your saved artifact' : 'Continue your artifact',
            reasonCode: latest.status === 'saved' ? 'artifact_saved' : 'artifact_draft',
            activityId: latestActivity.activityId }
        : current ? { kind: current.requiredAction.kind, label: current.requiredAction.label,
            reasonCode: current.reasonCode, activityId: current.activityId }
          : undefined
      await commandCtx.db.patch(thread._id, { nextAction, revision, updatedAt: now })
      return { value: { artifactId: artifact._id, status: 'deleted' as const, cleanupPending: !removed }, revision }
    },
  }),
})

export const listThreadArtifacts = query({
  args: { threadId: v.id('learningThreads') },
  returns: v.array(artifactSummary),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) throw new Error('Thread not found')
    const [drafts, saved] = await Promise.all([
      ctx.db.query('learningThreadArtifacts')
        .withIndex('by_userId_and_threadId_and_status_and_updatedAt', q => q.eq('userId', userId).eq('threadId', thread._id).eq('status', 'draft'))
        .order('desc').take(16),
      ctx.db.query('learningThreadArtifacts')
        .withIndex('by_userId_and_threadId_and_status_and_updatedAt', q => q.eq('userId', userId).eq('threadId', thread._id).eq('status', 'saved'))
        .order('desc').take(16),
    ])
    const rows = [...drafts, ...saved].sort((a, b) => b.updatedAt - a.updatedAt || String(b._id).localeCompare(String(a._id))).slice(0, 16)
    return await Promise.all(rows.map(async row => {
      const activity = await ctx.db.get(row.activityId)
      const evidenceUnavailable = !activity || !await canReadActivityTeaching(ctx, thread, activity) || await artifactEvidenceUnavailable(ctx, thread, activity)
      return {
        id: row._id, activityId: row.activityId, artifactKind: row.artifactKind, revision: row.revision,
        title: row.title, summary: row.summary, status: row.status as 'draft' | 'saved', createdAt: row.createdAt, updatedAt: row.updatedAt,
        historical: evidenceUnavailable, readOnly: evidenceUnavailable || thread.lifecycle === 'ended' || thread.lifecycle === 'rollback',
        evidenceLabel: evidenceUnavailable ? 'evidence_unavailable' as const : null,
      }
    }))
  },
})

const getArtifactCanvasRead = defineTeachingRead({
  name: 'learnAdaptive.getArtifactCanvas',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx, userId, [{ kind: 'thread', id: args.threadId }]),

  args: { threadId: v.id('learningThreads') },
  returns: v.union(v.object({ ownerId: v.id('users'), thread: v.object({ id: v.id('learningThreads'), revision: v.number(), outcome: v.string() }),
    activity: v.object({ id: v.string(), planRevision: v.number(), status: adaptiveActivityStatus, primitive: v.union(nonFactualPrimitive, v.null()), fallback: adaptiveFallback }), status: adaptiveActivityStatus }), v.null()),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !thread.currentActivityId || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return null
    const activity = await ctx.db.get(thread.currentActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== thread._id
      || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })
      || activity.activityClass !== 'non_factual' || activity.primitivePlan.length !== 1
      || activity.primitivePlan[0]?.type !== 'artifact_workspace') return null
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner) return null
    const replay = await replayAdaptiveActivityPlan(storedPlan(activity))
    const teachingAllowed = await canReadActivityTeaching(ctx, thread, activity)
    const operable = replay.ok && teachingAllowed && activity.requiredAction.kind === 'save_artifact'
      && activity.requiredAction.label === 'Save artifact'
      && activity.primitivePlan[0].action === 'save_artifact'
      && activity.evaluationContract.kind !== 'server_scored'
      && ['eligible', 'started', 'submitted', 'feedback'].includes(activity.status)
      && !['ended', 'rollback'].includes(thread.lifecycle)
    return {
      ownerId: owner._id,
      thread: { id: thread._id, revision: thread.revision, outcome: thread.outcome ?? thread.originalNeed },
      activity: { id: activity.activityId, planRevision: activity.planRevision, status: activity.status,
        ...projectNonFactualPayload(activity, operable, teachingAllowed) },
      status: operable ? activity.status : 'blocked' as const,
    }
  },

}, { hasContent: value => Boolean(value?.activity.primitive) })
export const getArtifactCanvas = query(getArtifactCanvasRead.query)
export const getArtifactCanvasDelivery = mutation(getArtifactCanvasRead.delivery)

const reflectionDecisionValidator = v.union(v.literal('accept'), v.literal('override'), v.literal('end'))
const REFLECTION_DECISION_VERSION = 'learn-adaptive.reflection-decision.v1' as const

function reflectionDecisionInput(outcome: 'accepted' | 'overridden' | 'ended') {
  return outcome === 'accepted' ? 'accept' as const : outcome === 'overridden' ? 'override' as const : 'end' as const
}

async function reflectionReceiptMatches(thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'>,
  receipt: Doc<'learnActivityCommandReceipts'>, outcome: 'accepted' | 'overridden' | 'ended') {
  const expected = await prepareAdaptiveCommand({
    userId: activity.userId, commandName: 'decideReflectionNextMove', targetId: String(thread._id),
    expectedRevision: receipt.targetRevision, idempotencyKey: 'reflection-integrity-check',
    payload: { activityId: activity.activityId, decision: reflectionDecisionInput(outcome) },
  })
  return receipt.requestFingerprint === expected.requestFingerprint
}

async function validReflectionActivity(activity: Doc<'learningThreadActivities'>) {
  if (activity.activityClass !== 'non_factual' || activity.primitivePlan.length !== 1
    || activity.primitivePlan[0]?.type !== 'reflection_next_move'
    || activity.requiredAction.kind !== activity.primitivePlan[0].action
    || activity.evaluationContract.kind !== 'acknowledgement'
    || activity.evaluationContract.responseFormat !== 'none'
    || activity.evaluationContract.passingScorePercent !== null
    || activity.evidenceReferences.length !== 0
    || activity.learningVoidId !== null || activity.blueprintRevisionId !== null
    || activity.objectiveId !== null || activity.sessionContentId !== null) return null
  const expectedReason = reasonTextForActivity({ activityClass: activity.activityClass, purpose: activity.purpose,
    reasonCode: activity.reasonCode, sourceState: activity.decisionInputs.sourceState })
  if (!activity.reasonText || activity.reasonText.version !== expectedReason.version
    || activity.reasonText.purpose !== expectedReason.purpose || activity.reasonText.text !== expectedReason.text) return null
  const replay = await replayAdaptiveActivityPlan(storedPlan(activity))
  if (!replay.ok) return null
  const primitive = activity.primitivePlan[0]
  const primaryDecision = primitive.action === 'accept_next_move' ? 'accept'
    : primitive.action === 'override_next_move' ? 'override' : 'end'
  return primitive.props.allowedDecisions.includes(primaryDecision) ? primitive : null
}

async function validPersistedReflectionDecision(ctx: QueryCtx | MutationCtx, thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'>,
  primitive: NonNullable<Awaited<ReturnType<typeof validReflectionActivity>>>) {
  const decision = activity.reflectionDecision
  if (!decision) return false
  if (activity.status !== 'ended' || decision.version !== REFLECTION_DECISION_VERSION
    || decision.nextMove !== primitive.props.nextMove
    || !Number.isSafeInteger(decision.decisionRevision) || decision.decisionRevision < 2
    || decision.decisionRevision > thread.revision
    || !/^sha256:[a-f0-9]{64}$/.test(decision.idempotencyKeyHash)
    || (decision.outcome === 'ended') !== (thread.lifecycle === 'ended')) return false
  const receipt = await ctx.db.query('learnActivityCommandReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', activity.userId).eq('idempotencyKeyHash', decision.idempotencyKeyHash))
    .unique()
  return Boolean(receipt && receipt.threadId === thread._id && receipt.commandName === 'decideReflectionNextMove'
    && receipt.targetRevision + 1 === decision.decisionRevision && receipt.resultKind === 'ok'
    && await reflectionReceiptMatches(thread, activity, receipt, decision.outcome))
}

const getReflectionCanvasRead = defineTeachingRead({
  name: 'learnAdaptive.getReflectionCanvas',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx, userId, [{ kind: 'thread', id: args.threadId }]),

  args: { threadId: v.id('learningThreads') },
  returns: v.union(v.object({ ownerId: v.id('users'), thread: v.object({ id: v.id('learningThreads'), revision: v.number(), outcome: v.string(), lifecycle: adaptiveLifecycle }),
    activity: v.object({ id: v.string(), planRevision: v.number(), status: adaptiveActivityStatus, purpose: v.string(), reason: v.string(), primitive: v.union(nonFactualPrimitive, v.null()), fallback: adaptiveFallback }),
    status: v.string(), decision: v.union(v.object({ outcome: disclosureLiterals(['accepted', 'overridden', 'ended']), nextMove: v.string(), decidedAt: v.number() }), v.null()) }), v.null()),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !thread.currentActivityId || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return null
    const activity = await ctx.db.get(thread.currentActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== thread._id
      || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })) return null
    if (activity.primitivePlan.length !== 1 || activity.primitivePlan[0]?.type !== 'reflection_next_move') return null
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner) return null
    const teachingAllowed = await canReadActivityTeaching(ctx, thread, activity)
    const primitive = teachingAllowed ? await validReflectionActivity(activity) : null
    const decision = activity.reflectionDecision
    const decisionValid = !decision || primitive && await validPersistedReflectionDecision(ctx, thread, activity, primitive)
    const ready = primitive && !decision && ['eligible', 'started'].includes(activity.status)
      && ['ready', 'active'].includes(thread.lifecycle)
    const completed = primitive && decision && decisionValid
    return {
      ownerId: owner._id,
      thread: { id: thread._id, revision: thread.revision, outcome: thread.outcome ?? thread.originalNeed, lifecycle: thread.lifecycle },
      activity: {
        id: activity.activityId, planRevision: activity.planRevision, status: activity.status,
        purpose: primitive || !LEARN_MEASUREMENT_CAPABILITIES.responses && teachingAllowed ? activity.purpose : '', reason: !LEARN_MEASUREMENT_CAPABILITIES.responses && teachingAllowed ? activity.reasonText?.text ?? activity.purpose : primitive ? reasonTextForActivity({ activityClass: activity.activityClass,
          purpose: activity.purpose, reasonCode: activity.reasonCode, sourceState: activity.decisionInputs.sourceState }).text : '',
        ...projectNonFactualPayload(activity, Boolean(ready || completed), teachingAllowed),
      },
      status: completed ? 'completed' as const : ready ? activity.status : 'blocked' as const,
      decision: completed ? { outcome: decision.outcome, nextMove: decision.nextMove, decidedAt: decision.decidedAt } : null,
    }
  },

}, { hasContent: value => Boolean(value?.activity.primitive) })
export const getReflectionCanvas = query(getReflectionCanvasRead.query)
export const getReflectionCanvasDelivery = mutation(getReflectionCanvasRead.delivery)

export const decideReflectionNextMove = mutation({
  args: { threadId: v.id('learningThreads'), activityId: v.string(), decision: reflectionDecisionValidator,
    expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId, expectedRevision: args.expectedRevision, idempotencyKey: args.idempotencyKey,
    commandName: 'decideReflectionNextMove', payload: { activityId: args.activityId, decision: args.decision },
    returnBlockedWhenDeleting: true,
    replayExpiredResult: async (commandCtx, receipt, userId) => {
      const thread = await commandCtx.db.get(receipt.threadId)
      const activity = thread?.currentActivityId && await commandCtx.db.get(thread.currentActivityId)
      const durable = activity?.reflectionDecision
      if (!thread || thread.userId !== userId || !activity || activity.userId !== userId || activity.activityId !== args.activityId
        || !durable || durable.idempotencyKeyHash !== receipt.idempotencyKeyHash
        || durable.outcome !== (args.decision === 'accept' ? 'accepted' : args.decision === 'override' ? 'overridden' : 'ended')
        || durable.decisionRevision !== receipt.targetRevision + 1 || durable.decisionRevision > thread.revision) return null
      const primitive = await validReflectionActivity(activity)
      if (!primitive || !(await validPersistedReflectionDecision(commandCtx, thread, activity, primitive))) return null
      return { kind: 'ok' as const, value: { outcome: durable.outcome, nextMove: durable.nextMove }, revision: durable.decisionRevision, receiptId: String(receipt._id) }
    },
    apply: async (commandCtx, thread, userId, command) => {
      const activity = thread.currentActivityId && await commandCtx.db.get(thread.currentActivityId)
      if (!activity || activity.userId !== userId || activity.threadId !== thread._id || activity.activityId !== args.activityId) {
        throw new AdaptiveCommandRejection('blocked', 'activity_unavailable', 'Reflection activity is unavailable')
      }
      const primitive = await validReflectionActivity(activity)
      if (!primitive || activity.reflectionDecision || !['eligible', 'started'].includes(activity.status)
        || !['ready', 'active'].includes(thread.lifecycle)) {
        throw new AdaptiveCommandRejection('blocked', 'activity_unavailable', 'Reflection activity is unavailable')
      }
      if (!primitive.props.allowedDecisions.includes(args.decision)) {
        throw new AdaptiveCommandRejection('blocked', 'decision_unavailable', 'That reflection choice is unavailable')
      }
      const outcome = args.decision === 'accept' ? 'accepted' as const : args.decision === 'override' ? 'overridden' as const : 'ended' as const
      const revision = thread.revision + 1
      const now = Date.now()
      await commandCtx.db.patch(activity._id, { status: 'ended', reflectionDecision: {
        version: REFLECTION_DECISION_VERSION, outcome, nextMove: primitive.props.nextMove,
        decisionRevision: revision, idempotencyKeyHash: command.idempotencyKeyHash, decidedAt: now,
      }, updatedAt: now })
      const nextAction = args.decision === 'accept'
        ? { kind: 'continue', label: primitive.props.nextMove, reasonCode: 'reflection_next_move_accepted', activityId: activity.activityId }
        : args.decision === 'override'
          ? { kind: 'override', label: 'Choose a different next move', reasonCode: 'reflection_next_move_overridden', activityId: activity.activityId }
          : { kind: 'return_to_learn', label: 'Back to Learn', reasonCode: 'reflection_thread_ended', activityId: activity.activityId }
      await commandCtx.db.patch(thread._id, { lifecycle: args.decision === 'end' ? 'ended' : thread.lifecycle,
        ...(args.decision === 'end' ? { lifecycleChangedAt: now } : {}),
        unresolvedPoint: (thread.unresolvedPoint ?? (args.decision === 'accept'
          ? primitive.props.nextMove : thread.originalNeed)).slice(0, 240),
        nextAction, revision, updatedAt: now })
      await writeLearnActivityEvent(commandCtx, { userId, threadId: thread._id, activityId: activity._id,
        eventType: 'activity_completed', eventVersion: 'activity_completed.v1', sourceVersion: activity.planVersion,
        contractVersion: activity.contractVersion, semanticKey: `activity:${activity.activityId}:reflection:${outcome}`,
        occurredAt: now, reasonCode: `reflection_${outcome}`, outcomeCode: outcome,
        metadata: { activityClass: 'non_factual', boundaryOrdinal: activity.boundaryOrdinal, planRevision: activity.planRevision } })
      if (args.decision === 'end') await writeLearnActivityEvent(commandCtx, {
        userId, threadId: thread._id, activityId: activity._id,
        eventType: 'explicit_end', eventVersion: 'explicit_end.v1',
        sourceVersion: 'learn-adaptive.lifecycle.v1', contractVersion: activity.contractVersion,
        semanticKey: `thread:${String(thread._id)}:explicit_end`, occurredAt: now,
        reasonCode: 'learner_ended_thread', outcomeCode: 'ended', metadata: {},
      })
      return { value: { outcome, nextMove: primitive.props.nextMove }, revision }
    },
  }),
})

export async function setIntentInTx(
  ctx: MutationCtx,
  args: { threadId: Id<'learningThreads'>, intent: Infer<typeof needFirstDraftArgsValidator.intent>, expectedRevision: number, idempotencyKey: string },
  teachingGuard?: VersionedTeachingTxGuard,
) {
  return await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId,
    expectedRevision: args.expectedRevision,
    idempotencyKey: args.idempotencyKey,
    ...(teachingGuard ? { teachingGuard } : {}),
    commandName: 'setIntent',
    payload: { intent: args.intent },
    allowNoop: true,
    apply: async (commandCtx, thread) => {
      if (thread.lifecycle === 'paused' || thread.lifecycle === 'ended' || thread.lifecycle === 'rollback') throw new Error('Thread intent cannot be changed in its current lifecycle')
      if (thread.intent === args.intent) return { value: { intent: thread.intent }, revision: thread.revision }
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, { intent: args.intent, revision, updatedAt: Date.now() })
      return { value: { intent: args.intent }, revision }
    },
  })
}

export const setIntent = mutation({
  args: { threadId: v.id('learningThreads'), intent: needFirstDraftArgsValidator.intent, expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => await setIntentInTx(ctx, args),
})

export async function applyOverrideInTx(
  ctx: MutationCtx,
  args: { threadId: Id<'learningThreads'>, activityId: string, option: Infer<typeof adaptiveOverrideOptionValidator>, expectedRevision: number, idempotencyKey: string },
  teachingGuard?: VersionedTeachingTxGuard,
) {
  return await executeAdaptiveThreadCommand(ctx, {
    threadId: args.threadId,
    expectedRevision: args.expectedRevision,
    idempotencyKey: args.idempotencyKey,
    ...(teachingGuard ? { teachingGuard } : {}),
    commandName: 'applyOverride',
    payload: { activityId: args.activityId, option: args.option },
    apply: async (commandCtx, thread, userId) => {
      const activity = thread.currentActivityId && await commandCtx.db.get(thread.currentActivityId)
      if (teachingGuard && activity && !teachingGuard.resolveContinue({
        rawRefs: [thread.teachingExecutionRef, activity.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity),
        surface: 'canvas',
      }).allowed) {
        throw new AdaptiveCommandRejection('blocked', 'unavailable', 'Current activity is unavailable')
      }
      if (!teachingGuard && activity && !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })) {
        throw new AdaptiveCommandRejection('blocked', 'unavailable', 'Current activity is unavailable')
      }
      if (!activity || activity.userId !== userId || activity.threadId !== thread._id || activity.activityId !== args.activityId) throw new Error('Current activity is unavailable')
      const factualCanvas = activity.activityClass === 'factual'
        ? teachingGuard
          ? await loadTreatmentReadyCanvasInTx(commandCtx, userId, thread._id, teachingGuard, { includeSavedResponse: false })
          : await loadReadyCanvas(commandCtx, userId, thread._id, { includeSavedResponse: false })
        : null
      const diagnosticOperable = activity.activityClass === 'non_factual' ? await isOperableDiagnosticActivity(activity) : false
      const evidenceState = await liveEvidenceState(commandCtx, thread, teachingGuard)
      const controls = projectAdaptiveControls({ activityClass: activity.activityClass,
        activityStatus: activity.activityClass === 'factual' && (!factualCanvas || factualCanvas.status === 'blocked')
          || activity.activityClass === 'non_factual' && !diagnosticOperable ? 'blocked' : activity.status,
        lifecycle: thread.lifecycle, evidenceReady: activity.activityClass === 'factual' && !!factualCanvas && factualCanvas.status !== 'blocked' && evidenceState === 'ready',
        sourceCount: new Set(activity.evidenceReferences.map(reference => String(reference.sourceSnapshotId))).size,
        currentTime: thread.availableTime })
      const option = controls.options.find(candidate => candidate.key === args.option)
      if (!option?.available) throw new Error(`Override unavailable: ${option?.unavailableReason ?? 'policy'}`)
      const now = Date.now()
      const fixedNextPlan = fixedNextPlanForOverride(args.option, thread.availableTime)
      await commandCtx.db.insert('learnActivityOverrides', { userId, threadId: thread._id, activityId: activity._id,
        option: args.option, source: 'learner', version: ADAPTIVE_OVERRIDE_VERSION,
        fixedNextPlan, selectionAvailableTime: thread.availableTime,
        boundaryOrdinal: activity.boundaryOrdinal, selectedRevision: thread.revision + 1, createdAt: now })
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, { revision, updatedAt: now })
      return { value: { option: args.option, source: 'learner' as const, fixedNextPlan }, revision }
    },
  })
}

// A closed learner preference for the next boundary. The current activity and
// response stay authoritative; Slice 2 owns replayable route consumption.
export const applyOverride = mutation({
  args: { threadId: v.id('learningThreads'), activityId: v.string(), option: adaptiveOverrideOptionValidator,
    expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => await applyOverrideInTx(ctx, args),
})

const HISTORY_LIMIT = 8

const lifecycleArgs = { threadId: v.id('learningThreads'), expectedRevision: v.number(), idempotencyKey: v.string() }

const KNOWN_LEGACY_V1_GENERATOR_VERSIONS = new Set([
  'learn-v2.session-content.v1',
  'learn-v2.canvas-preparation.v1',
  'learn-v2.delayed-delivery.v1',
  'learn-v2.validated-item.v1',
  'synthetic.teaching.v1',
  'fixture.generation.v1',
])

async function requireLifecycleAnchorWithVoid(ctx: MutationCtx, thread: Doc<'learningThreads'>, userId: string) {
  if (thread.authorityKind !== 'v2_mission') return { learningVoid: undefined, activity: undefined }
  const learningVoid = thread.learningVoidId && await ctx.db.get(thread.learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) throw new Error('Thread mission anchor is unavailable')
  if (!thread.currentActivityId) return { learningVoid, activity: undefined }
  const activity = await ctx.db.get(thread.currentActivityId)
  if (!activity || activity.userId !== userId || activity.threadId !== thread._id
    || activity.activityClass === 'factual' && activity.learningVoidId !== learningVoid._id) {
    throw new Error('Thread mission anchor is unavailable')
  }
  return { learningVoid, activity }
}

async function requireLifecycleAnchor(ctx: MutationCtx, thread: Doc<'learningThreads'>, userId: string) {
  return (await requireLifecycleAnchorWithVoid(ctx, thread, userId)).activity
}

class CanvasLifecycleVerificationIncomplete extends Error {}

async function canvasLifecycleBinding(ctx: MutationCtx, thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'> | undefined,
  revision: number, resume: boolean) {
  const responses = LEARN_MEASUREMENT_CAPABILITIES.responses
  if (activity?.activityClass !== 'factual' || !activity.sessionContentId
    || !responses && !thread.workPlanPinId && !thread.hasTodayAuthorities && activity.reasonCode !== 'assessment_check') return undefined
  ctx = learnReadContext(ctx)
  try {
    const content = await ctx.db.get(activity.sessionContentId)
    const session = content?.userId === thread.userId ? await getLearnSession(ctx, content.studySessionId) : null
    const owned = session?.userId === thread.userId ? session : null
    if (resume && !isPhaseDTeachingRuntimeActive() && content && owned && isProspectivePhaseDSession(owned, content)) {
      throw new AdaptiveCommandRejection('blocked', 'phase_d_teaching_disabled', 'Thread is not available to resume')
    }
    const opportunity = owned && await readLearnSessionAssessment(ctx, owned)
    const pins = opportunity?.contextPins
    const bound = opportunity && pins?.canvas && matchesLearnCanvasActivity(opportunity, thread.userId, pins, thread, activity)
      ? opportunity : null
    const work = bound && await resolveStoredMeasurementWork(ctx, { userId: thread.userId, assessment: bound, session: owned, canvas: { thread, activity } })
    const stored = resume && (thread.workPlanPinId !== undefined || !!work)
    if (resume && (responses || stored)) {
      const plan = owned && await ctx.db.get(owned.studyPlanRevisionId)
      if (!owned || !plan || content?.studyPlanRevisionId !== plan._id || plan.learningVoidId !== thread.learningVoidId
        || stored && !bound && (!thread.workPlanPinId || owned.workPlanPinId !== thread.workPlanPinId)
        || !await readLearnActiveWorkPlan(ctx, thread.userId, plan, bound ?? owned, !!work)) {
        throw new AdaptiveCommandRejection('blocked', 'lifecycle_unavailable', 'Thread is not available to resume')
      }
    }
    if (bound?.contextPins.canvas) {
      return { activityId: activity._id, revision, boundRevision: bound.contextPins.canvas.threadRevision }
    }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    throw new CanvasLifecycleVerificationIncomplete()
  }
}

async function withCanvasLifecycleVerification<T>(run: () => Promise<T>) {
  try { return await run() }
  catch (error) {
    if (!(error instanceof CanvasLifecycleVerificationIncomplete)) throw error
    return { kind: 'blocked' as const, code: 'verification_incomplete', message: 'Thread mission anchor is unavailable', retryable: true }
  }
}

export const leaveThread = mutation({
  args: lifecycleArgs,
  handler: async (ctx, args) => await withCanvasLifecycleVerification(() => executeAdaptiveThreadCommand(ctx, {
    ...args, commandName: 'leaveThread', payload: {}, returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      const activity = await requireLifecycleAnchor(commandCtx, thread, userId)
      if (thread.lifecycle === 'paused' || thread.lifecycle === 'ended' || thread.lifecycle === 'rollback') {
        throw new AdaptiveCommandRejection('blocked', 'lifecycle_unavailable', 'Thread cannot be left in its current lifecycle')
      }
      const previousLifecycle = thread.lifecycle
      const changedAt = Date.now()
      const revision = thread.revision + 1
      const binding = await canvasLifecycleBinding(commandCtx, thread, activity, revision, false)
      if (binding && thread.hasTodayAuthorities && activity) {
        await recordTodayDeliveryInterruption(commandCtx, {
          surface: 'canvas', threadId: thread._id,
          activity: { id: activity._id, revision: activity.planRevision, threadRevision: thread.revision, boundRevision: binding.boundRevision },
        })
      }
      await commandCtx.db.patch(thread._id, {
        lifecycle: 'paused', lifecycleBeforePause: previousLifecycle, lifecycleChangedAt: changedAt,
        revision, updatedAt: changedAt,
        ...(binding ? { canvasLifecycleBinding: binding } : {}),
      })
      return { value: { lifecycle: 'paused' as const, previousLifecycle, changedAt }, revision }
    },
  })),
})

export const resumeThread = mutation({
  args: lifecycleArgs,
  handler: async (ctx, args) => await withCanvasLifecycleVerification(() => executeAdaptiveThreadCommand(ctx, {
    ...args, commandName: 'resumeThread', payload: {}, returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      const { learningVoid, activity } = await requireLifecycleAnchorWithVoid(commandCtx, thread, userId)
      if (thread.lifecycle !== 'paused' || !thread.lifecycleBeforePause) {
        throw new AdaptiveCommandRejection('blocked', 'lifecycle_unavailable', 'Thread is not available to resume')
      }
      if (!isPhaseDTeachingRuntimeActive() && activity?.activityClass === 'factual') {
        if (
          activity.teachingExecutionRef !== undefined
          || thread.teachingExecutionRef !== undefined
          || learningVoid?.teachingExecutionRef !== undefined
        ) {
          throw new AdaptiveCommandRejection('blocked', 'phase_d_teaching_disabled', 'Thread is not available to resume')
        }
        const shouldInspectProspectivePhaseD = Boolean(
          activity.sessionContentId
          && (
            learningVoid?.hasProgressionRecords === true
            || learningVoid?.replacementGuardRevision !== undefined
            || activity.evidenceReferences.length === 0
            || !KNOWN_LEGACY_V1_GENERATOR_VERSIONS.has(activity.generationInputs.generatorVersion ?? '')
          ),
        )
        if (shouldInspectProspectivePhaseD && activity.sessionContentId) {
          const content = await commandCtx.db.get(activity.sessionContentId)
          const session = content && content.userId === userId
            ? await getLearnSession(commandCtx, content.studySessionId)
            : null
          if (content && session && session.userId === userId && isProspectivePhaseDSession(session, content)) {
            throw new AdaptiveCommandRejection('blocked', 'phase_d_teaching_disabled', 'Thread is not available to resume')
          }
        }
      }
      const lifecycle = thread.lifecycleBeforePause
      const changedAt = Date.now()
      const revision = thread.revision + 1
      const binding = await canvasLifecycleBinding(commandCtx, thread, activity, revision, true)
      await commandCtx.db.patch(thread._id, {
        lifecycle, lifecycleBeforePause: undefined, lifecycleChangedAt: changedAt,
        revision, updatedAt: changedAt,
        ...(binding ? { canvasLifecycleBinding: binding } : {}),
      })
      return { value: { lifecycle, changedAt }, revision }
    },
  }, async (userId) => {
    if (!isPhaseDTeachingRuntimeActive()) return null
    const owner = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    if (!owner || observeRootTeachingAccount(owner) === 'invalid') {
      return {
        kind: 'blocked' as const,
        code: 'unavailable',
        message: 'Thread is not available to resume',
        retryable: false,
      }
    }
    const callerPhaseD = resolveCallerPhaseDEligibility(owner, 'canvas')
    const thread = await ctx.db.get(args.threadId)
    if (
      !thread
      || thread.userId !== userId
      || thread.authorityKind !== 'v2_mission'
      || thread.deletionStartedAt !== undefined
      || thread.lifecycle !== 'paused'
      || !thread.lifecycleBeforePause
      || thread.revision !== args.expectedRevision
    ) {
      return null
    }
    const prepared = await prepareAdaptiveCommand({
      userId,
      commandName: 'resumeThread',
      targetId: String(args.threadId),
      expectedRevision: args.expectedRevision,
      idempotencyKey: args.idempotencyKey,
      payload: {},
    })
    const prior = await ctx.db.query('learnActivityCommandReceipts')
      .withIndex('by_userId_and_idempotencyKeyHash', q =>
        q.eq('userId', userId).eq('idempotencyKeyHash', prepared.idempotencyKeyHash))
      .unique()
    if (prior) return null

    const activity = thread.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
    if (
      !activity
      || activity.userId !== userId
      || activity.threadId !== thread._id
      || activity.activityClass !== 'factual'
      || !activity.sessionContentId
    ) {
      return null
    }
    const content = await ctx.db.get(activity.sessionContentId)
    const session = content ? await getLearnSession(ctx, content.studySessionId) : null
    if (content && session && content.userId === userId && session.userId === userId
      && isProspectivePhaseDSession(session, content)
      && shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) {
      return {
        kind: 'blocked' as const,
        code: 'phase_d_teaching_disabled',
        message: 'Thread is not available to resume',
        retryable: false,
      }
    }
    if (!callerPhaseD.phaseDEnabled) return null
    if (!content || !session || content.userId !== userId || session.userId !== userId) {
      return {
        kind: 'blocked' as const,
        code: 'evidence_unavailable',
        message: 'Thread is not available to resume',
        retryable: false,
      }
    }
    if (isMeasurementOnlySession(session)) return null
    if (session.assessmentOpportunityId) {
      const opportunity = await ctx.db.get(session.assessmentOpportunityId)
      if (
        opportunity
        && opportunity.userId === userId
        && isMeasurementOnlyPurpose(opportunity.purpose.kind)
      ) {
        return null
      }
    }
    const plan = await ctx.db.get(session.studyPlanRevisionId)
    const stablePlan = plan ? await ctx.db.get(plan.studyPlanId) : null
    const learningVoid = plan ? await ctx.db.get(plan.learningVoidId) : null
    const blueprint = plan?.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
    const objective = await ctx.db.get(session.primaryObjectiveId)
    if (
      !plan || !stablePlan || !learningVoid || !blueprint || !objective
      || plan.userId !== userId || stablePlan.userId !== userId
      || learningVoid.userId !== userId || blueprint.userId !== userId || objective.userId !== userId
    ) {
      return {
        kind: 'blocked' as const,
        code: 'evidence_unavailable',
        message: 'Thread is not available to resume',
        retryable: false,
      }
    }
    const isTeachingOnlyPhaseD = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      && content.teachingAvailability === 'teaching_only_t1_t2'
    if (isTeachingOnlyPhaseD) {
      const planAuthority = await readLearnSessionPlanAuthority(ctx, userId, session, plan, stablePlan)
      if (
        !planAuthority
        || learningVoid.status === 'archived'
        || learningVoid.status === 'failed'
        || !await getLiveFolder(ctx, userId, learningVoid.folderId)
        || blueprint.status !== 'accepted'
        || plan.blueprintRecordRevision !== blueprint.recordRevision
        || learningVoid.activeBlueprintRevisionId !== blueprint._id
        || content.status !== 'published'
        || content.studyPlanRevisionId !== plan._id
        || content.blueprintRevisionId !== blueprint._id
        || content.objectiveId !== objective._id
      ) {
        return {
          kind: 'blocked' as const,
          code: 'evidence_unavailable',
          message: 'Thread is not available to resume',
          retryable: false,
        }
      }
      if (session.status === 'ready') {
        const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
          studySessionId: session._id,
          learningVoidId: learningVoid._id,
          blueprintRevisionId: blueprint._id,
          primaryObjectiveId: objective._id,
          expectedTeachingExecutionRef: session.teachingExecutionRef,
        })
        if (prereq.readiness.status !== 'ready') {
          return {
            kind: 'blocked' as const,
            message: 'Session admission is blocked',
            retryable: false as const,
            ...prereq.readiness,
          }
        }
        return null
      }
      if (
        session.status === 'in_progress'
        && session.startedSessionContentId === content._id
        && session.startedSessionContentRevision === content.revision
      ) {
        return null
      }
      return {
        kind: 'blocked' as const,
        code: 'evidence_unavailable',
        message: 'Thread is not available to resume',
        retryable: false,
      }
    }
    if (session.status === 'ready') {
      const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
        flow: 'canvas',
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: plan,
        studySession: session,
        primaryObjective: objective,
        sessionContent: content,
        expectedTeachingExecutionRef: session.teachingExecutionRef,
        requireRubricSnapshot: false,
      })
      if (admission.status === 'blocked') {
        return {
          kind: 'blocked' as const,
          message: 'Session admission is blocked',
          retryable: false as const,
          ...admission.block,
        }
      }
      return null
    }
    if (session.status === 'in_progress') {
      if (!await isAdmittedSessionContinuationValid(ctx, userId, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlan: stablePlan,
        studyPlanRevision: plan,
        studySession: session,
        sessionContent: content,
      })) {
        return {
          kind: 'blocked' as const,
          code: 'evidence_unavailable',
          message: 'Thread is not available to resume',
          retryable: false,
        }
      }
      return null
    }
    return {
      kind: 'blocked' as const,
      code: 'session_unavailable',
      message: 'Thread is not available to resume',
      retryable: false,
    }
  })),
})

export const endThread = mutation({
  args: lifecycleArgs,
  handler: async (ctx, args) => await executeAdaptiveThreadCommand(ctx, {
    ...args, commandName: 'endThread', payload: {}, returnBlockedWhenDeleting: true,
    apply: async (commandCtx, thread, userId) => {
      await requireLifecycleAnchor(commandCtx, thread, userId)
      if (thread.lifecycle === 'ended' || thread.lifecycle === 'rollback') {
        throw new AdaptiveCommandRejection('blocked', 'lifecycle_unavailable', 'Thread cannot be ended in its current lifecycle')
      }
      const changedAt = Date.now()
      const revision = thread.revision + 1
      await commandCtx.db.patch(thread._id, {
        lifecycle: 'ended', lifecycleBeforePause: undefined, lifecycleChangedAt: changedAt,
        unresolvedPoint: (thread.unresolvedPoint ?? thread.originalNeed).slice(0, 240),
        nextAction: { kind: 'return_to_learn', label: 'Back to Learn', reasonCode: 'thread_ended',
          activityId: thread.currentActivityId ? (await commandCtx.db.get(thread.currentActivityId))?.activityId ?? '' : '' },
        revision, updatedAt: changedAt,
      })
      await writeLearnActivityEvent(commandCtx, {
        userId, threadId: thread._id, eventType: 'explicit_end', eventVersion: 'explicit_end.v1',
        sourceVersion: 'learn-adaptive.lifecycle.v1', contractVersion: 'learn-adaptive.thread.v1',
        semanticKey: `thread:${String(thread._id)}:explicit_end`, occurredAt: changedAt,
        reasonCode: 'learner_ended_thread', outcomeCode: 'ended', metadata: {},
      })
      await releaseLearnPlanPin(commandCtx, thread.workPlanPinId, userId, { threadId: thread._id, sessionOnly: true, teachingExecutionRef: thread.teachingExecutionRef })
      return { value: { lifecycle: 'ended' as const, changedAt }, revision }
    },
  }),
})

export async function representativeCompletion(ctx: QueryCtx | MutationCtx, userId: string, activity: Doc<'learningThreadActivities'> | null) {
  if (!activity || activity.activityClass !== 'factual' || activity.status !== 'feedback'
    || activity.evaluationContract.kind !== 'server_scored' || !activity.masteryAttemptId || !activity.scoringJobId) return null
  const [attempt, job, passedEvent, failedEvent] = await Promise.all([
    ctx.db.get(activity.masteryAttemptId),
    ctx.db.get(activity.scoringJobId),
    ctx.db.query('learnActivityEvents').withIndex('by_userId_and_activityId_and_eventType_and_occurredAt', q => q.eq('userId', userId).eq('activityId', activity._id).eq('eventType', 'representative_pass')).first(),
    ctx.db.query('learnActivityEvents').withIndex('by_userId_and_activityId_and_eventType_and_occurredAt', q => q.eq('userId', userId).eq('activityId', activity._id).eq('eventType', 'representative_fail')).first(),
  ])
  if (!attempt || !job || attempt.userId !== userId || attempt.blueprintRevisionId !== activity.blueprintRevisionId
    || attempt.objectiveId !== activity.objectiveId || attempt.sessionContentId !== activity.sessionContentId
    || attempt.contentRevision !== activity.generationInputs.sessionContentRevision
    || !attempt.studySessionId || !attempt.studyPlanRevisionId
    || job.userId !== userId || job.type !== 'mastery_scoring' || job.status !== 'succeeded'
    || job.adaptiveThreadId !== activity.threadId || job.adaptiveActivityId !== activity._id
    || job.studySessionId !== attempt.studySessionId || job.studyPlanRevisionId !== attempt.studyPlanRevisionId
    || job.learningVoidId !== activity.learningVoidId || job.blueprintRevisionId !== activity.blueprintRevisionId
    || job.checkpoint !== `attempt:${String(attempt._id)}`
    || !Number.isFinite(attempt.serverScorePercent) || Boolean(passedEvent) === Boolean(failedEvent)) return null
  if (attempt.assessmentOpportunityId) {
    const context = await resolveAssessmentDisclosureContext(ctx, attempt.assessmentOpportunityId)
    if (!context || !context.pinsMatch || !context.evidenceAvailable || !context.accessAvailable
      || context.lifecycle.authoritativeAttemptId !== attempt._id || !['scored_pass', 'scored_fail'].includes(context.lifecycle.phase)) return null
  }
  const event = passedEvent ?? failedEvent!
  if (event.taxonomyVersion === 'learn-v2.measurement-events.v1') return null
  const passed = attempt.serverScorePercent! >= LEARN_V2_MASTERY_THRESHOLD && attempt.allEssentialCriteriaMet !== false
  if (activity.evaluationContract.passingScorePercent !== LEARN_V2_MASTERY_THRESHOLD
    || event.threadId !== activity.threadId || event.activityId !== activity._id
    || event.outcomeCode !== (passed ? 'pass' : 'fail') || Boolean(passedEvent) !== passed
    || event.sourceVersion !== attempt.scorerVersion || event.contractVersion !== activity.contractVersion
    || event.metadata.boundaryOrdinal !== activity.boundaryOrdinal || event.metadata.planRevision !== activity.planRevision
    || event.dedupeKeyHash !== await learnActivityEventDedupeHash({ userId, threadId: activity.threadId,
      eventVersion: passed ? 'representative_pass.v1' : 'representative_fail.v1', semanticKey: `attempt:${String(attempt._id)}:representative`,
      taxonomyVersion: event.taxonomyVersion })) return null
  return { version: ADAPTIVE_REPRESENTATIVE_COMPLETION_VERSION,
    status: passedEvent ? 'passed' as const : 'needs_practice' as const,
    basis: 'server_scored_representative_task' as const, activityId: activity.activityId, recordedAt: event.occurredAt }
}

async function validArtifactNextAction(ctx: QueryCtx, thread: Doc<'learningThreads'>) {
  const action = thread.nextAction
  if (!action || !['artifact_saved', 'artifact_draft'].includes(action.reasonCode)) return false
  const latest = await latestLiveThreadArtifact(ctx, thread)
  if (!latest) return false
  const sourceActivity = await ctx.db.get(latest.activityId)
  if (!sourceActivity || sourceActivity.userId !== thread.userId || sourceActivity.threadId !== thread._id
    || sourceActivity.activityId !== action.activityId) return false
  const saved = latest.status === 'saved'
  return action.kind === (saved ? 'review_artifact' : 'continue_artifact')
    && action.label === (saved ? 'Review your saved artifact' : 'Continue your artifact')
    && action.reasonCode === (saved ? 'artifact_saved' : 'artifact_draft')
}

function nextThreadAction(thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'> | null, factualCanvas: Awaited<ReturnType<typeof loadReadyCanvas>>, sourceEvidenceState: Awaited<ReturnType<typeof liveEvidenceState>>, completion: Awaited<ReturnType<typeof representativeCompletion>>, reflectionDecisionValid = false, artifactActionValid = false) {
  if (thread.lifecycle === 'rollback') return {
    kind: 'return_to_learn', label: 'Back to Learn', reasonCode: 'thread_unavailable', activityId: null,
  }
  if (thread.lifecycle === 'blocked' || thread.lifecycle === 'paused') return {
    kind: 'recover', label: 'Back to Learn', reasonCode: `thread_${thread.lifecycle}`, activityId: activity?.activityId ?? null,
  }
  if (activity?.reflectionDecision && reflectionDecisionValid && thread.nextAction) {
    const decision = activity.reflectionDecision
    const expected = decision.outcome === 'accepted'
      ? { kind: 'continue', label: decision.nextMove, reasonCode: 'reflection_next_move_accepted' }
      : decision.outcome === 'overridden'
        ? { kind: 'override', label: 'Choose a different next move', reasonCode: 'reflection_next_move_overridden' }
        : { kind: 'return_to_learn', label: 'Back to Learn', reasonCode: 'reflection_thread_ended' }
    if (thread.nextAction.kind === expected.kind && thread.nextAction.label === expected.label
      && thread.nextAction.reasonCode === expected.reasonCode && thread.nextAction.activityId === activity.activityId) return thread.nextAction
    return { kind: 'recover', label: 'Back to Learn', reasonCode: 'reflection_decision_invalid', activityId: activity.activityId }
  }
  if (thread.lifecycle === 'ended') return {
    kind: 'return_to_learn', label: 'Back to Learn', reasonCode: 'thread_unavailable', activityId: null,
  }
  if (activity?.activityClass === 'factual' && sourceEvidenceState !== 'ready') return {
    kind: 'recover', label: 'Review your Void', reasonCode: `source_${sourceEvidenceState}`, activityId: activity.activityId,
  }
  if (activity?.activityClass === 'factual' && (!factualCanvas || factualCanvas.status === 'blocked')) return {
    kind: 'recover', label: 'Review your Void', reasonCode: factualCanvas ? 'canvas_blocked' : 'canvas_unavailable', activityId: activity.activityId,
  }
  if (artifactActionValid && thread.nextAction) return thread.nextAction
  if (activity && completion) {
    const expected = representativeNextAction(completion.status === 'passed', activity.activityId)
    return thread.nextAction?.kind === expected.kind && thread.nextAction.activityId === expected.activityId
      && thread.nextAction.reasonCode === expected.reasonCode ? thread.nextAction : expected
  }
  if (activity) {
    if (activity.status === 'eligible' || activity.status === 'started') return {
      kind: activity.requiredAction.kind, label: activity.requiredAction.label,
      reasonCode: activity.reasonCode, activityId: activity.activityId,
    }
    if (activity.activityClass === 'non_factual' && activity.status === 'submitted') return {
      kind: 'review_saved_response', label: 'Your response is saved', reasonCode: 'diagnostic_response_saved', activityId: activity.activityId,
    }
    if (activity.status === 'submitted' || activity.status === 'scoring' || activity.status === 'reconciling') return {
      kind: 'wait', label: 'Your response is being checked', reasonCode: `activity_${activity.status}`, activityId: activity.activityId,
    }
    if (activity.status === 'feedback') return {
      kind: 'review_feedback', label: 'Review your feedback', reasonCode: 'activity_feedback', activityId: activity.activityId,
    }
    return { kind: 'recover', label: 'Back to Learn', reasonCode: `activity_${activity.status}`, activityId: activity.activityId }
  }
  if (!thread.initialDecision || thread.initialDecision.status === 'pending') return {
    kind: 'clarify', label: 'Continue on Learn', reasonCode: 'clarification_pending', activityId: null,
  }
  if (thread.authorityKind === 'standalone') return {
    kind: 'continue', label: 'Start diagnostic', reasonCode: 'diagnostic_ready', activityId: null,
  }
  return { kind: 'continue', label: 'Start learning', reasonCode: 'thread_ready_for_first_move', activityId: null }
}

async function projectActivityAttribution(ctx: QueryCtx, userId: string, activity: Doc<'learningThreadActivities'>) {
  if (!activity.attribution) return null
  const contributionId = ctx.db.normalizeId('learningThreadContributions', activity.attribution.contributionId)
  const contribution = contributionId && await ctx.db.get(contributionId)
  let sourceStatus: 'available' | 'source_revision_changed' | 'source_unavailable' = 'source_unavailable'
  if (contribution?.userId === userId && contribution.threadId === activity.threadId && contribution.sourceStatus === 'available') {
    const source = normalizeContributionSource(ctx, contribution.sourceFeature, contribution.sourceIdentity)
    const live = source && await loadContributionSource(ctx, userId, source)
    sourceStatus = !live ? 'source_unavailable'
      : live.revision === contribution.sourceRevision ? 'available' : 'source_revision_changed'
  }
  return { contributionId: activity.attribution.contributionId, sourceFeature: activity.attribution.sourceFeature,
    classification: activity.attribution.classification, provenanceVersion: activity.attribution.provenanceVersion, sourceStatus }
}

function unavailableThreadProjection(thread: Doc<'learningThreads'>, ownerId: Id<'users'>) {
  return {
    ownerId,
    thread: { id: thread._id, goal: thread.originalNeed, outcome: thread.outcome ?? thread.originalNeed, intent: thread.intent,
      sourceScope: projectSourceScope(thread.sourceScope), evidenceState: 'unavailable' as const, lifecycle: thread.lifecycle, revision: thread.revision,
      lifecycleChangedAt: thread.lifecycleChangedAt ?? null, authorityKind: thread.authorityKind, learningVoidId: thread.learningVoidId ?? null },
    currentActivity: null, attemptContext: null, artifact: null, completion: null, history: [], unresolvedPoint: thread.unresolvedPoint?.slice(0, 240) ?? null,
    nextAction: presentNextAction({ kind: 'recover' as const, label: 'Back to Learn', reasonCode: 'source_unavailable', activityId: null }),
  }
}

async function projectThread(ctx: QueryCtx, userId: string, thread: Doc<'learningThreads'>, teachingGuard?: VersionedTeachingTxGuard) {
  const allowsCanvas = (rawRefs: readonly unknown[], pilotAllows: boolean) => teachingGuard
    ? teachingGuard.resolveContinue({ rawRefs, pilotAllows, surface: 'canvas' }).allowed
    : isLegacyTeachingAllowed(rawRefs, { surface: 'canvas' })
  const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
  const activity = thread.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
  if (activity && (activity.userId !== userId || activity.threadId !== thread._id
    || !allowsCanvas([thread.teachingExecutionRef, activity.teachingExecutionRef], !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity)))) return null
  if (
    activity?.activityClass === 'factual'
    && activity.sessionContentId
    && (
      isPhaseDTeachingRuntimeActive()
      || activity.teachingExecutionRef !== undefined
      || activity.generationInputs.generatorVersion === 'learn-v2.session-content-generator.v2'
    )
  ) {
    const content = await ctx.db.get(activity.sessionContentId)
    const session = content && content.userId === userId ? await getLearnSession(ctx, content.studySessionId) : null
    if (content && session && session.userId === userId && shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) {
      return null
    }
  }
  if (thread.authorityKind === 'v2_mission') {
    const learningVoid = thread.learningVoidId && await ctx.db.get(thread.learningVoidId)
    const folder = learningVoid && teachingGuard ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
    if (!learningVoid || learningVoid.userId !== userId
      || (teachingGuard && (!folder || hasStoredPilotScope(folder)))
      || !allowsCanvas([thread.teachingExecutionRef, learningVoid.teachingExecutionRef], !hasStoredPilotScope(learningVoid))
      || activity?.activityClass === 'factual' && activity.learningVoidId !== learningVoid._id) return null
  }
  const sourceEvidenceState = await liveEvidenceState(ctx, thread, teachingGuard)
  const teachingAllowed = !activity || await canReadActivityTeaching(ctx, thread, activity, teachingGuard)
  const planValid = !LEARN_MEASUREMENT_CAPABILITIES.responses || !activity || (await replayAdaptiveActivityPlan(storedPlan(activity))).ok
  let phaseDFailClosed = false
  const factualCanvas = teachingAllowed && activity?.activityClass === 'factual'
    ? teachingGuard
      ? await loadTreatmentReadyCanvasInTx(ctx, userId, thread._id, teachingGuard, {
          includeSavedResponse: false,
          onPhaseDFailClosed: () => { phaseDFailClosed = true },
        })
      : await loadReadyCanvas(ctx, userId, thread._id, {
          includeSavedResponse: false,
          onPhaseDFailClosed: () => { phaseDFailClosed = true },
        })
    : null
  if (phaseDFailClosed) return null
  if (!teachingAllowed && activity?.activityClass === 'factual' && activity.sessionContentId) {
    const content = await ctx.db.get(activity.sessionContentId)
    const session = content && content.userId === userId ? await getLearnSession(ctx, content.studySessionId) : null
    if (content && session && session.userId === userId && shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content)) {
      return null
    }
  }
  const completion = await representativeCompletion(ctx, userId, activity)
  const reflectionPrimitive = activity ? await validReflectionActivity(activity) : null
  const reflectionDecisionValid = Boolean(activity && reflectionPrimitive
    && await validPersistedReflectionDecision(ctx, thread, activity, reflectionPrimitive))
  const artifactActionValid = await validArtifactNextAction(ctx, thread)
  const liveArtifact = await latestLiveThreadArtifact(ctx, thread)
  const artifactActivity = liveArtifact ? await ctx.db.get(liveArtifact.activityId) : null
  const artifactHistorical = !artifactActivity || artifactActivity.userId !== userId || artifactActivity.threadId !== thread._id
    || await artifactEvidenceUnavailable(ctx, thread, artifactActivity)
  const evidenceState = activity?.activityClass === 'factual'
    ? sourceEvidenceState !== 'ready' ? sourceEvidenceState
      : factualCanvas?.status === 'blocked' ? factualCanvas.recoveryState ?? 'blocked'
        : factualCanvas ? 'ready' : 'unavailable'
    : sourceEvidenceState
  const recent = await ctx.db.query('learningThreadActivities')
    .withIndex('by_userId_and_threadId_and_boundaryOrdinal', q => q.eq('userId', userId).eq('threadId', thread._id))
    .order('desc').take(HISTORY_LIMIT + 1)
  if (recent.some(row => !allowsCanvas([thread.teachingExecutionRef, row.teachingExecutionRef], !hasStoredPilotScope(row)))) return null
  const currentAttribution = activity ? await projectActivityAttribution(ctx, userId, activity) : null
  const history = await Promise.all(recent.filter(row => row._id !== thread.currentActivityId).slice(0, HISTORY_LIMIT).map(async row => ({
    id: row.activityId, status: row.status, activityClass: row.activityClass,
    purpose: await canReadActivitySummary(ctx, thread, row, teachingGuard) ? row.purpose : '', reasonCode: row.reasonCode, boundaryOrdinal: row.boundaryOrdinal,
    attribution: await projectActivityAttribution(ctx, userId, row),
    planRevision: row.planRevision, replacesActivityId: row.replacesActivityId,
    updatedAt: row.updatedAt,
  })))
  return {
    ownerId: owner._id,
    thread: {
      id: thread._id, goal: thread.originalNeed, outcome: thread.outcome ?? thread.originalNeed, intent: thread.intent,
      sourceScope: projectSourceScope(thread.sourceScope), evidenceState, lifecycle: thread.lifecycle, revision: thread.revision,
      lifecycleChangedAt: thread.lifecycleChangedAt ?? null,
      authorityKind: thread.authorityKind, learningVoidId: thread.learningVoidId ?? null,
    },
    currentActivity: activity ? {
      id: activity.activityId, status: activity.status, activityClass: activity.activityClass,
      purpose: teachingAllowed && planValid ? activity.purpose : '', reasonCode: activity.reasonCode, boundaryOrdinal: activity.boundaryOrdinal,
      attribution: currentAttribution,
      planRevision: activity.planRevision, replacesActivityId: activity.replacesActivityId,
    } : null,
    attemptContext: activity ? {
      priorOutcome: activity.decisionInputs.priorOutcome,
      assistance: activity.decisionInputs.assistance,
    } : null,
    artifact: liveArtifact ? { id: liveArtifact._id, title: liveArtifact.title, status: liveArtifact.status as 'draft' | 'saved',
      activityId: artifactActivity?.activityId ?? null, historical: artifactHistorical } : null,
    unresolvedPoint: thread.unresolvedPoint?.slice(0, 240) ?? null,
    completion,
    history,
    nextAction: projectFields(adaptiveThreadSummary.fields.nextAction.fields, presentNextAction(nextThreadAction(planValid && (teachingAllowed || sourceEvidenceState !== 'ready') ? thread : { ...thread, lifecycle: 'blocked' }, activity, factualCanvas, sourceEvidenceState, completion, reflectionDecisionValid, artifactActionValid))),
  }
}

export async function getTreatmentThreadInTx(
  ctx: QueryCtx,
  rawThreadId: Id<'learningThreads'> | string,
  userId: string,
  teachingGuard: VersionedTeachingTxGuard,
) {
  ctx = createResponsePrivacyReadContext(ctx, userId).ctx
  const threadId = ctx.db.normalizeId('learningThreads', rawThreadId)
  if (!threadId) return null
  const thread = await ctx.db.get(threadId)
  if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined) return null
  if (!teachingGuard.resolveContinue({ rawRefs: [thread.teachingExecutionRef], pilotAllows: !hasStoredPilotScope(thread), surface: 'canvas' }).allowed) {
    return null
  }
  const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
  return await privacyRead<Awaited<ReturnType<typeof projectThread>>>(
    ctx,
    userId,
    ['treatment-thread-projection', thread._id],
    unavailableThreadProjection(thread, owner._id),
    async scoped => await projectThread(scoped, userId, thread, teachingGuard),
  )
}

export const getThread = query({
  args: { threadId: v.union(v.id('learningThreads'), v.string()) },
  returns: v.union(adaptiveThreadSummary, v.null()),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    ctx = createResponsePrivacyReadContext(ctx, userId).ctx
    const threadId = ctx.db.normalizeId('learningThreads', args.threadId)
    if (!threadId) return null
    const thread = await ctx.db.get(threadId)
    if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) return null
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
    return await privacyRead<Awaited<ReturnType<typeof projectThread>>>(ctx, userId, ['thread-projection', thread._id], unavailableThreadProjection(thread, owner._id), async ctx => await projectThread(ctx, userId, thread))
  },
})

// A bounded window of recent owner-owned threads is ranked by durable value.
// Priority is lexicographic; timestamps only settle ties within a priority.
const RESUME_CANDIDATE_LIMIT = 16
const RESUME_SIGNAL_LIMIT = 8
export const listResumeCandidates = query({
  args: {},
  returns: v.array(v.object({ ownerId: v.id('users'), threadId: v.id('learningThreads'), outcome: v.string(), intent: adaptiveIntent, lifecycle: adaptiveLifecycle,
    evidenceState: v.string(), unresolvedPoint: v.union(v.string(), v.null()), currentActivity: v.union(adaptiveActivitySummary, v.null()),
    nextAction: adaptiveThreadSummary.fields.nextAction, reason: disclosureLiterals(['unfinished_activity', 'needs_review', 'source_recovery', 'recent_thread']),
    reviewCapability: v.union(v.string(), v.null()), updatedAt: v.number() })),
  handler: async (ctx) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    ctx = createResponsePrivacyReadContext(ctx, userId).ctx
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner || observeRootTeachingAccount(owner) === 'invalid') return []
    const pilotVoid = owner.pilotLearningVoidId
    const recent = ctx.db.query('learningThreads')
    const recentThreads = pilotVoid ? await takeWithoutLegacyPilotRows(recent.withIndex('by_owner_pilot_updatedAt', q =>
      q.eq('userId', userId).eq('pilotScoped', undefined)).order('desc'), RESUME_CANDIDATE_LIMIT, row => row.learningVoidId === pilotVoid)
      : await recent.withIndex('by_userId_and_updatedAt', q => q.eq('userId', userId)).order('desc').take(RESUME_CANDIDATE_LIMIT)
    const threads = new Map(recentThreads.map(thread => [String(thread._id), thread]))
    for (const status of ['eligible', 'started', 'feedback'] as const) {
      const activityQuery = ctx.db.query('learningThreadActivities')
      const activities = pilotVoid ? await takeWithoutLegacyPilotRows(activityQuery.withIndex('by_owner_pilot_status_updatedAt', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('status', status)).order('desc'), RESUME_SIGNAL_LIMIT, row => row.learningVoidId === pilotVoid)
        : await activityQuery.withIndex('by_userId_and_status_and_updatedAt', q => q.eq('userId', userId).eq('status', status)).order('desc').take(RESUME_SIGNAL_LIMIT)
      for (const activity of activities) {
        const thread = await ctx.db.get(activity.threadId)
        if (thread?.userId === userId && thread.currentActivityId === activity._id) threads.set(String(thread._id), thread)
      }
    }
    for (const evidenceState of ['stale', 'invalidated', 'unavailable'] as const) {
      const changed = ctx.db.query('learningThreads')
      const changedThreads = pilotVoid ? await takeWithoutLegacyPilotRows(changed.withIndex('by_owner_pilot_evidenceState_updatedAt', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('evidenceState', evidenceState)).order('desc'), RESUME_SIGNAL_LIMIT, row => row.learningVoidId === pilotVoid)
        : await changed.withIndex('by_userId_and_evidenceState_and_updatedAt', q => q.eq('userId', userId).eq('evidenceState', evidenceState)).order('desc').take(RESUME_SIGNAL_LIMIT)
      for (const thread of changedThreads) threads.set(String(thread._id), thread)
    }
    const vulnerable = ctx.db.query('masteryRecords')
    const vulnerableRecords = owner.hasPilotAuthority ? await vulnerable.withIndex('by_owner_pilot_state_updatedAt', q =>
      q.eq('userId', userId).eq('pilotScoped', undefined).eq('state', 'needs_review')).order('desc').take(RESUME_SIGNAL_LIMIT)
      : await vulnerable.withIndex('by_userId_and_state_and_updatedAt', q => q.eq('userId', userId).eq('state', 'needs_review')).order('desc').take(RESUME_SIGNAL_LIMIT)
    for (const record of vulnerableRecords) {
      const activityQuery = ctx.db.query('learningThreadActivities')
      const activities = pilotVoid ? await takeWithoutLegacyPilotRows(activityQuery.withIndex('by_owner_pilot_objective_updatedAt', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('objectiveId', record.objectiveId)).order('desc'), RESUME_SIGNAL_LIMIT, row => row.learningVoidId === pilotVoid)
        : await activityQuery.withIndex('by_userId_and_objectiveId_and_updatedAt', q => q.eq('userId', userId).eq('objectiveId', record.objectiveId)).order('desc').take(RESUME_SIGNAL_LIMIT)
      for (const activity of activities) {
        if (activity.blueprintRevisionId !== record.blueprintRevisionId) continue
        const thread = await ctx.db.get(activity.threadId)
        if (thread?.userId === userId && thread.currentActivityId === activity._id) threads.set(String(thread._id), thread)
      }
    }
    const candidates = []
    for (const thread of threads.values()) {
      if (thread.pilotScoped || pilotVoid && thread.learningVoidId === pilotVoid || !isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) continue
      if (thread.deletionStartedAt !== undefined || ['ended', 'rollback'].includes(thread.lifecycle)) continue
      const projectionFallback = unavailableThreadProjection(thread, owner._id)
      const fallback = { ownerId: owner._id, threadId: thread._id, outcome: projectionFallback.thread.outcome, intent: thread.intent,
        lifecycle: thread.lifecycle, evidenceState: 'unavailable' as const, unresolvedPoint: projectionFallback.unresolvedPoint,
        currentActivity: null, nextAction: projectionFallback.nextAction, reason: 'source_recovery' as const,
        reviewCapability: null, updatedAt: thread.updatedAt, priority: 0 }
      const candidate = await privacyRead(ctx, userId, ['resume-projection', thread._id], fallback, async ctx => {
        const projection = await projectThread(ctx, userId, thread)
        if (!projection) return null
        const activity = thread.currentActivityId ? await ctx.db.get(thread.currentActivityId) : null
        const action = projection.nextAction
        const safeAction = !['recover', 'return_to_learn', 'wait'].includes(action.kind)
          && (activity?.activityClass !== 'factual' || projection.thread.evidenceState === 'ready')
        const planValid = activity && (await replayAdaptiveActivityPlan(storedPlan(activity))).ok
        const unfinished = Boolean(activity && planValid && ['eligible', 'started', 'feedback'].includes(activity.status) && safeAction)
        const mastery = activity?.objectiveId && activity.blueprintRevisionId
          ? await ctx.db.query('masteryRecords').withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', userId)
            .eq('blueprintRevisionId', activity.blueprintRevisionId!).eq('objectiveId', activity.objectiveId!)).first()
          : null
        const objective = mastery?.state === 'needs_review' ? await ctx.db.get(mastery.objectiveId) : null
        const reviewCapability = objective?.userId === userId && objective.blueprintRevisionId === activity?.blueprintRevisionId
          ? objective.capability ?? objective.title : null
        const vulnerable = mastery?.state === 'needs_review' && reviewCapability !== null
        const changedSource = activity?.activityClass === 'factual'
          && ['stale', 'invalidated', 'unavailable'].includes(await liveEvidenceState(ctx, thread))
        const priority = unfinished ? 3 : vulnerable ? 2 : changedSource ? 1 : 0
        const reason = unfinished ? 'unfinished_activity' as const : vulnerable ? 'needs_review' as const
          : changedSource ? 'source_recovery' as const : 'recent_thread' as const
        return { ownerId: projection.ownerId, threadId: thread._id, outcome: projection.thread.outcome, intent: projection.thread.intent,
          lifecycle: projection.thread.lifecycle, evidenceState: projection.thread.evidenceState,
          unresolvedPoint: projection.unresolvedPoint, currentActivity: projection.currentActivity,
          nextAction: action, reason, reviewCapability, updatedAt: thread.updatedAt, priority }
      })
      if (candidate) candidates.push(candidate)
    }
    return candidates.sort((a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt
      || String(a.threadId).localeCompare(String(b.threadId)))
      .map(({ priority: _priority, ...candidate }) => candidate)
  },
})

// Home history is a cursor-paged list of thread summaries. Activity history
// within a thread remains part of getThread's separate bounded projection.
const THREAD_HISTORY_PAGE_SIZE = 8
export const listThreadHistory = query({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ page: v.array(v.object({ threadId: v.id('learningThreads'), outcome: v.string(), lifecycle: adaptiveLifecycle, updatedAt: v.number() })), ...pageFields }),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    if (isPhaseDTeachingRuntimeActive()) {
      const owner = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
        .unique()
      if (!owner || observeRootTeachingAccount(owner) === 'invalid') {
        return { page: [], continueCursor: '', isDone: true }
      }
    }
    const paging = pilotPartitionPage(args.cursor, hasObservedPilotAuthority(ctx, userId))
    const pilotVoid = observedPilotVoidId(ctx, userId)
    const history = ctx.db.query('learningThreads')
    const result = await (paging.partitioned ? history.withIndex('by_owner_pilot_updatedAt', q => q.eq('userId', userId).eq('pilotScoped', undefined))
      : history.withIndex('by_userId_and_updatedAt', q => q.eq('userId', userId))).order('desc')
      .paginate({ cursor: paging.cursor, numItems: THREAD_HISTORY_PAGE_SIZE })
    return {
      page: result.page.filter(thread =>
        thread.deletionStartedAt === undefined && !thread.pilotScoped && (!pilotVoid || thread.learningVoidId !== pilotVoid)
        && isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })).map(thread => ({
        threadId: thread._id,
        outcome: thread.outcome ?? thread.originalNeed,
        lifecycle: thread.lifecycle,
        updatedAt: thread.updatedAt,
      })),
      continueCursor: paging.continuation(result.continueCursor),
      isDone: result.isDone,
    }
  },
})

// Data-lifecycle exception: this ownership-scoped maintenance request uses
// base authentication and remains available when Adaptive Learn is disabled.
// It is not an adaptive domain command: expectedRevision, idempotencyKey, and
// AdaptiveResult do not apply. The durable owner+thread job is the idempotency
// authority for initiation; its internal worker owns bounded continuation.
export const requestThreadDeletion = retentionMutation({
  args: { threadId: v.id('learningThreads') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    return await initiateAdaptiveThreadDeletion(ctx, userId, args.threadId)
  },
})

export function toAdaptiveSubmissionAdmission(result: MasteryAttemptActionResult) {
  if (result.status === 'completed') return {
    kind: 'accepted' as const,
    status: 'completed' as const,
    attemptReference: String(result.attemptId),
    replayed: result.replayed,
  }
  if (result.status === 'in_progress') return { kind: 'accepted' as const, status: 'in_progress' as const, replayed: false as const }
  return { kind: result.status, code: result.code, message: result.message, retryable: result.retryable, ...(result.admission ? { admission: result.admission } : {}) }
}

// The adaptive public boundary is intentionally only a thin authority wrapper.
// All job, quota, provider, attempt, feedback, and mastery work remains owned by
// the exact V2 submitMasteryAttempt orchestration helper. Story 1.7 owns the
// adaptive command receipt/revision and feedback projection; Slice 1.6 returns
// only bounded admission status and an opaque completed-attempt reference.
export const submitResponse = pilotAction({
  args: {
    threadId: v.id('learningThreads'), activityId: v.string(), submissionId: v.optional(v.id('learnResponses')),
    assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
    studySessionId: v.optional(masteryAttemptArgs.studySessionId), expectedSessionRevision: v.optional(masteryAttemptArgs.expectedSessionRevision),
    expectedContentRevision: v.optional(masteryAttemptArgs.expectedContentRevision), expectedPlanRecordRevision: v.optional(masteryAttemptArgs.expectedPlanRecordRevision),
    expectedBlueprintRecordRevision: v.optional(masteryAttemptArgs.expectedBlueprintRecordRevision), response: v.optional(masteryAttemptArgs.response),
    confidence: v.optional(masteryAttemptArgs.confidence), idempotencyKey: masteryAttemptArgs.idempotencyKey,
  },
  returns: v.union(v.object({ kind: v.literal('accepted'), status: v.literal('completed'), attemptReference: v.string(), replayed: v.boolean() }),
    v.object({ kind: v.literal('accepted'), status: v.literal('in_progress'), replayed: v.literal(false) }),
    v.object({ kind: disclosureLiterals(['denied', 'blocked', 'invalid']), code: v.string(), message: v.string(), retryable: v.boolean(),
      admission: masteryAttemptReturnValidator.members[2].fields.admission, fallbackRoute: v.optional(v.object({ name: disclosureLiterals(['app-learn', 'index']), href: v.string(), label: v.string() })) })),
  handler: async (ctx, args): Promise<ReturnType<typeof toAdaptiveSubmissionAdmission> | {
    kind: 'denied', code: string, message: string, retryable: boolean, fallbackRoute: AdaptiveLearnFallbackRoute
  }> => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { kind: 'denied' as const, code: 'adaptive_gate_unavailable', message: 'Adaptive Learn is unavailable.', retryable: false, fallbackRoute: CLASSIC_LEARN_FALLBACK_ROUTE }
    if (args.submissionId !== undefined) {
      if ([args.assessmentOpportunityId, args.studySessionId, args.expectedSessionRevision, args.expectedContentRevision, args.expectedPlanRecordRevision,
        args.expectedBlueprintRecordRevision, args.response, args.confidence].some(value => value !== undefined)) {
        throw new Error('Saved Canvas scoring accepts only a submission reference')
      }
      if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { kind: 'blocked', code: 'disabled', message: 'Canvas submissions are unavailable.', retryable: false }
      const { threadId, activityId, submissionId } = args
      try {
        const authority = await ctx.runQuery(internal.learnAdaptiveCanvas.getCanvasSubmissionAuthority, { threadId, activityId, submissionId })
        const score = await scoreMasterySubmissionForOwner(ctx, identity.tokenIdentifier, {
          version: LEARN_V2_PUBLIC_API_VERSION, submissionId, idempotencyKey: args.idempotencyKey,
        })
        await ctx.runMutation(internal.learnAdaptiveCanvas.recordCanvasSubmissionOutcome, { threadId, activityId, submissionId })
        if (score.status === 'scored') return { kind: 'accepted', status: 'completed', attemptReference: String(score.result.attemptId), replayed: authority.replayed }
        if (score.status === 'scoring_pending') return { kind: 'accepted', status: 'in_progress', replayed: false }
        return { kind: 'blocked', code: score.status, message: 'The saved response is awaiting a scoring result.', retryable: score.status === 'retryable_failure' }
      } catch (error) {
        if (!(error instanceof LearnScoringInputError || error instanceof LearnAccessError || error instanceof LearnInputValidationError || error instanceof LearnScoringProtocolError)) throw error
        return { kind: 'denied', code: 'adaptive_submission_unavailable', message: 'Canvas scoring is unavailable.', retryable: false }
      }
    }
    if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const status: AdaptiveLearnPublicStatus = await ctx.runQuery(api.learnAdaptiveAccess.adaptiveStatus, {})
      if (status.kind === 'denied') {
        return { kind: 'denied' as const, code: 'adaptive_gate_unavailable', message: 'Adaptive Learn is unavailable.', retryable: false, fallbackRoute: status.fallbackRoute }
      }
      if (args.assessmentOpportunityId !== undefined
        || args.studySessionId === undefined || args.expectedSessionRevision === undefined || args.expectedContentRevision === undefined
        || args.expectedPlanRecordRevision === undefined || args.expectedBlueprintRecordRevision === undefined
        || args.response === undefined || args.confidence === undefined) {
        return { kind: 'invalid', code: 'saved_submission_required', message: 'A saved Canvas submission is required.', retryable: false }
      }
    }
    const { threadId, activityId, studySessionId, expectedSessionRevision, expectedContentRevision, expectedPlanRecordRevision, expectedBlueprintRecordRevision, response, confidence, idempotencyKey } = args
    if (studySessionId === undefined || expectedSessionRevision === undefined || expectedContentRevision === undefined
      || expectedPlanRecordRevision === undefined || expectedBlueprintRecordRevision === undefined || response === undefined || confidence === undefined) throw new Error('Canvas scoring request is incomplete')
    let result: Awaited<ReturnType<typeof submitMasteryAttemptForOwner>>
    try {
      result = await submitMasteryAttemptForOwner(ctx, identity.tokenIdentifier, {
        studySessionId, expectedSessionRevision, expectedContentRevision, expectedPlanRecordRevision, expectedBlueprintRecordRevision, response, confidence, idempotencyKey,
      }, { assessmentOpportunityId: args.assessmentOpportunityId,
        adaptiveAdmission: { threadId, activityId, manifestVersion: process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST?.trim() ?? '' } })
    }
    catch (error) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && error instanceof Error
        && error.message.includes('Saved submission and verified execution receipt required')) {
        return { kind: 'invalid', code: 'saved_submission_required', message: 'A saved Canvas submission is required.', retryable: false }
      }
      throw error
    }
    const admission = toAdaptiveSubmissionAdmission(result)
    if (admission.kind === 'denied' && admission.code === 'adaptive_gate_unavailable') {
      const status: AdaptiveLearnPublicStatus = await ctx.runQuery(api.learnAdaptiveAccess.adaptiveStatus, {})
      return { ...admission, fallbackRoute: status.kind === 'denied' ? status.fallbackRoute : CURRENT_V2_FALLBACK_ROUTE }
    }
    return admission
  },
})

export { linkCanonicalAssessedResultForContributionInTx }
