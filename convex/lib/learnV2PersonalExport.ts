import type { Doc, Id } from '../_generated/dataModel'
import { getLiveFolder } from './folderAncestry'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { ConvexError } from 'convex/values'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, projectAttemptHistory } from '../../shared/learn-v2-assessment-disclosure'
import { learnAssistanceSnapshotSchema, learnValiditySnapshotSchema } from '../../shared/learn-v2-responses'
import { activityResponseAvailable, legacyResponseAvailable, privacyDigest, privateFields, retainedResponsePayload } from './learnV2ResponsePrivacy'
import { PERSONAL_EXPORT_COLLECTION_POLICY, PERSONAL_EXPORT_CONTENT_COLLECTIONS, type PersonalExportContentCollection } from './learnV2PersonalExportCollections'
import { assertStoredOrdinaryScope, hasStoredPilotScope, ownerPilotMarker, type PersonalArchiveAuthority } from './learnV2PilotBoundary'
import { isInvalidPaginationCursor } from './ownerCursor'
import { ordinaryExportRange } from './learnV2PersonalExportPage'

export const PERSONAL_EXPORT_POLICY = 'learn-v2.personal-export.v1'
const COMPLETE_RECEIPT_KEY = 'personal-export-complete'
const PENDING = 'learn-v2.personal-export-pending.v1'
const AUTHORIZATION_CURSOR_PREFIX = 'learn-export:'
const AUTHORIZATION_CURSOR_VERSION = `${AUTHORIZATION_CURSOR_PREFIX}v1:`
type Authorization = Pick<Doc<'learnAssessmentExposures'>, 'userId' | 'policyVersion' | 'provenanceVersion' | 'status'
  | 'projectionDigest' | 'deliveryReceiptHash' | 'archiveExcludedFolderDigest' | 'archivePilotPartition'>

function archiveUsesPilotPartition(authorization: Authorization) {
  return authorization.archiveExcludedFolderDigest === undefined ? authorization.archivePilotPartition : true
}

function archiveFolderDigest(folderId: string) {
  return privacyDigest([PERSONAL_EXPORT_POLICY, 'excluded-folder', folderId])
}

function restartExportAuthorization(): never {
  throw new ConvexError({ code: 'personal_export_cursor_restart', message: 'Export authorization cursor must restart' })
}

async function latestInventoryRow(ctx: QueryCtx | MutationCtx, userId: string, table: Exclude<PersonalExportContentCollection, 'folders'> | 'learnAssessmentOpportunities') {
  if (table === 'learnAssessmentOpportunities') return await ctx.db.query(table).withIndex('by_userId_and_pilotScoped', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined)).order('desc').first()
  const ordinary = ordinaryExportRange(ctx, userId, table)
  if (ordinary) return await ordinary.order('desc').first()
  if (table === 'quizAnswerAssessments') return await ctx.db.query(table).withIndex('by_userId_and_attemptId', q => q.eq('userId', userId)).order('desc').first()
  if (table === 'audioOverviewEpisodes' || table === 'audioOverviewAlignments') return await ctx.db.query(table).withIndex('by_userId_and_status', q => q.eq('userId', userId)).order('desc').first()
  return await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).order('desc').first()
}

async function inventoryDigest(ctx: QueryCtx | MutationCtx, userId: string, documentId?: Id<'documents'>, checkMultipleCourses = false) {
  const tables = ['learnAssessmentOpportunities', ...PERSONAL_EXPORT_CONTENT_COLLECTIONS] as const
  const folder = ctx.db.query('folders')
    .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', userId).eq('pilotSpaceId', undefined)).order('desc').first()
  let hasMultipleCourses = false
  const latest = await Promise.all(tables.map(async table => {
    if (table === 'folders') return await folder
    if (table === 'courses' && checkMultipleCourses) {
      const courses = await ctx.db.query('courses').withIndex('by_userId', q => q.eq('userId', userId)).order('desc').take(2)
      hasMultipleCourses = courses.length > 1
      return courses[0] ?? null
    }
    return await latestInventoryRow(ctx, userId, table)
  }))
  const course = latest[tables.indexOf('courses')]
  const latestCourse = course && 'outlineSections' in course ? course : null
  const hasCourseSections = latest[tables.indexOf('courseSections')] !== null
  return { digest: await privacyDigest([tables.map((table, index) => [table,
    table === 'learnAssessmentOpportunities' ? 'authority' : PERSONAL_EXPORT_COLLECTION_POLICY[table], latest[index]?._id ?? null]), documentId ?? null]),
  mayHelp: PERSONAL_EXPORT_CONTENT_COLLECTIONS.some((table, index) => PERSONAL_EXPORT_COLLECTION_POLICY[table] === 'content' && latest[index + 1] !== null),
  hasFolderContent: !!(course || latest[tables.indexOf('documents')]), hasCourseSections, latestCourse, hasMultipleCourses }
}

async function hasUnverifiedCourseScope(
  ctx: MutationCtx,
  userId: string,
  pilot: Doc<'learnPilotFolderTombstones'>,
  latestCourse: Doc<'courses'> | null,
  hasMultipleCourses: boolean,
) {
  if (pilot.retirement || hasMultipleCourses) return true
  if (latestCourse && (hasStoredPilotScope(latestCourse) || latestCourse.folderId === pilot.folderId)) return true
  if (pilot.provisionedOnly) return false
  return !!await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_table_and_rowId', q =>
    q.eq('markerId', pilot._id).gte('table', 'courseSections').lte('table', 'courses')).first()
}

export async function invalidatePilotExportCourseScope(ctx: Pick<MutationCtx, 'db'>, userId: string) {
  const completeReceiptHash = await privacyDigest(COMPLETE_RECEIPT_KEY)
  const receipts = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', completeReceiptHash))
    .order('desc')
    .take(8)
  for (const row of receipts) {
    if (row.policyVersion === PERSONAL_EXPORT_POLICY && row.provenanceVersion === PERSONAL_EXPORT_POLICY
      && row.status === 'granted' && row.archiveExcludedFolderDigest !== undefined && row.archivePilotPartition === true) {
      await ctx.db.patch(row._id, { archivePilotPartition: undefined })
    }
  }
}

export async function authorizePersonalExportPage(ctx: MutationCtx, userId: string, args: {
  authorizationId?: Id<'learnAssessmentExposures'>, cursor?: string, documentId?: Id<'documents'>,
}) {
  if (args.documentId) {
    const document = await ctx.db.get(args.documentId)
    const folder = document && await getLiveFolder(ctx, userId, document.folderId)
    if (!document || document.userId !== userId || document.status !== 'success' || !folder) throw new Error('Export authorization unavailable')
    assertStoredOrdinaryScope(document)
    assertStoredOrdinaryScope(folder)
  }
  let authorizationId = args.authorizationId
  if (!authorizationId && args.cursor !== undefined) throw new Error('Export authorization unavailable')
  const pilot = !authorizationId ? await ownerPilotMarker(ctx, userId) : null
  const inventory = await inventoryDigest(ctx, userId, args.documentId, !!pilot && !args.documentId)
  const completeReceiptHash = await privacyDigest(COMPLETE_RECEIPT_KEY)
  let authorization: Authorization | null
  if (!authorizationId) {
    const archiveExcludedFolderDigest = pilot && !args.documentId && (inventory.hasFolderContent || inventory.hasCourseSections)
      ? await archiveFolderDigest(pilot.folderId) : undefined
    const unverifiedCourseScope = pilot && !args.documentId && inventory.hasCourseSections
      ? await hasUnverifiedCourseScope(ctx, userId, pilot, inventory.latestCourse, inventory.hasMultipleCourses) : false
    const archivePilotPartition = pilot && !unverifiedCourseScope ? true as const : undefined
    const previous = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', completeReceiptHash)).order('desc').take(8)
    const reusable = previous.find(row => row.policyVersion === PERSONAL_EXPORT_POLICY && row.provenanceVersion === PERSONAL_EXPORT_POLICY
      && row.status === 'granted' && row.projectionDigest === inventory.digest
      && row.archiveExcludedFolderDigest === archiveExcludedFolderDigest && row.archivePilotPartition === archivePilotPartition)
    if (reusable) return { authorizationId: reusable._id, cursor: null, done: true }
    const receipt = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: Date.now(), purpose: 'imported', status: 'possible', projectionDigest: inventory.digest,
      deliveryReceiptHash: await privacyDigest(null), serverTime: Date.now(), policyVersion: PERSONAL_EXPORT_POLICY, provenanceVersion: PENDING,
      archiveExcludedFolderDigest, archivePilotPartition } as const
    authorizationId = await ctx.db.insert('learnAssessmentExposures', receipt)
    authorization = pilot ? receipt : await ctx.db.get(authorizationId)
  }
  else {
    authorization = await ctx.db.get(authorizationId)
  }
  if (!authorization || authorization.userId !== userId || authorization.policyVersion !== PERSONAL_EXPORT_POLICY
    || authorization.provenanceVersion !== PENDING || authorization.status !== 'possible' || authorization.projectionDigest !== inventory.digest
    || authorization.deliveryReceiptHash !== await privacyDigest(args.cursor ?? null)) throw new Error('Export authorization unavailable')
  const partitioned = args.cursor === undefined ? archiveUsesPilotPartition(authorization) : args.cursor.startsWith(AUTHORIZATION_CURSOR_VERSION)
  if (!partitioned && args.cursor?.startsWith(AUTHORIZATION_CURSOR_PREFIX)) restartExportAuthorization()
  const cursor = partitioned ? args.cursor?.slice(AUTHORIZATION_CURSOR_VERSION.length) ?? null : args.cursor ?? null
  const opportunities = ctx.db.query('learnAssessmentOpportunities')
  const page = await (partitioned ? opportunities.withIndex('by_userId_and_pilotScoped', q => q.eq('userId', userId).eq('pilotScoped', undefined))
    : opportunities.withIndex('by_userId', q => q.eq('userId', userId))).paginate({ cursor, numItems: 8 }).catch((error: unknown) => {
    if (cursor !== null && isInvalidPaginationCursor(error)) restartExportAuthorization()
    throw error
  })
  // An export of only the current own response has no help exposure. A full
  // archive that also releases prior records or original material is unknown
  // support unless a later purpose-specific authority establishes relevance.
  const bodies = await ctx.db.query('learnResponseBodies').withIndex('by_userId', q => q.eq('userId', userId)).take(2)
  const responses = await Promise.all(bodies.map(body => ctx.db.get(body.submissionId)))
  const legacy = await ctx.db.query('masteryAttempts').withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined)).take(2)
  for (const opportunity of page.page) {
    if (opportunity.pilotScoped || opportunity.submissionId || ['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'cancelled', 'abandoned', 'invalid'].includes(opportunity.phase)) continue
    const mayHelp = !!args.documentId || inventory.mayHelp
      || responses.some(row => !row || row.userId !== userId || !('assessmentOpportunityId' in row) || row.assessmentOpportunityId !== opportunity._id)
      || legacy.some(row => row.assessmentOpportunityId !== opportunity._id)
    if (!mayHelp) continue
    const receiptHash = await privacyDigest(['personal-export', opportunity._id])
    const previous = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', receiptHash)).first()
    if (!previous) await ctx.db.insert('learnAssessmentExposures', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: Date.now(), learningVoidId: opportunity.learningVoidId, blueprintRevisionId: opportunity.blueprintRevisionId,
      objectiveId: opportunity.objectiveId, assessmentOpportunityId: opportunity._id, purpose: 'imported', status: 'unknown',
      projectionDigest: receiptHash, deliveryReceiptHash: receiptHash, serverTime: Date.now(),
      policyVersion: PERSONAL_EXPORT_POLICY, provenanceVersion: PERSONAL_EXPORT_POLICY,
      ...(opportunity.teachingExecutionRef ? { teachingExecutionRef: opportunity.teachingExecutionRef } : {}) })
    // The opportunity read above conflicts with a concurrent seal; the
    // exposure range read during acceptance conflicts with this insert.
  }
  const next = page.isDone ? null : partitioned ? `${AUTHORIZATION_CURSOR_VERSION}${page.continueCursor}` : page.continueCursor
  await ctx.db.patch(authorizationId, { deliveryReceiptHash: next === null ? completeReceiptHash : await privacyDigest(next),
    ...(page.isDone ? { status: 'granted' as const, provenanceVersion: PERSONAL_EXPORT_POLICY } : {}) })
  return { authorizationId, cursor: next, done: page.isDone }
}

export async function requirePersonalExportAuthorization(ctx: QueryCtx, userId: string, authorizationId: Id<'learnAssessmentExposures'> | undefined,
  options?: { documentId?: Id<'documents'> }): Promise<PersonalArchiveAuthority> {
  const documentId = options?.documentId
  const authorization = authorizationId && await ctx.db.get(authorizationId)
  if (!authorization || authorization.userId !== userId || authorization.policyVersion !== PERSONAL_EXPORT_POLICY
    || authorization.provenanceVersion !== PERSONAL_EXPORT_POLICY || authorization.status !== 'granted') throw new Error('Export authorization unavailable')
  const full = await inventoryDigest(ctx, userId)
  const documentScoped = authorization.projectionDigest !== full.digest
  if (documentScoped && (!documentId || authorization.projectionDigest !== (await inventoryDigest(ctx, userId, documentId)).digest)) {
    throw new ConvexError({ code: 'personal_export_inventory_changed', message: 'Export authorization unavailable' })
  }
  const { archiveExcludedFolderDigest, archivePilotPartition } = authorization
  const excludesFolder = archiveExcludedFolderDigest === undefined ? undefined
    : async (folderId: string) => await archiveFolderDigest(folderId) === archiveExcludedFolderDigest
  const latestCoursePilot = !documentScoped && full.hasCourseSections && !!full.latestCourse && (
    hasStoredPilotScope(full.latestCourse)
    || archivePilotPartition === true && excludesFolder !== undefined && await excludesFolder(full.latestCourse.folderId)
  )
  if (latestCoursePilot && (archiveExcludedFolderDigest === undefined || archivePilotPartition === true)) {
    throw new ConvexError({ code: 'personal_export_inventory_changed', message: 'Export authorization unavailable' })
  }
  return {
    pilotPartition: archiveUsesPilotPartition(authorization),
    folderScopeVerified: true,
    courseScopeVerified: !documentScoped && !latestCoursePilot && (archiveExcludedFolderDigest === undefined || archivePilotPartition === true)
      ? true : undefined,
    excludesFolder,
  }
}

export const PERSONAL_METADATA = {
  learnResponses: ['createdAt', 'learningVoidId', 'threadId', 'assessmentOpportunityId', 'responseSlotId', 'acceptedAt', 'confidence', 'responseContractVersion', 'responseContextVersion', 'flow', 'baselineEpoch', 'measurementContext', 'disclosurePolicyVersion', 'bodyAvailability', 'bodyUnavailableReason', 'bodyPurgedAt', 'currentEligibility', 'evidenceStatus'],
  learningVoids: ['folderId', 'title', 'goal', 'status', 'revision', 'createdAt', 'updatedAt'],
  learnBlueprints: ['learningVoidId', 'revision', 'createdAt'],
  learnBlueprintRevisions: ['learningVoidId', 'blueprintId', 'revision', 'recordRevision', 'status', 'createdAt', 'updatedAt'],
  learnMilestones: ['blueprintRevisionId', 'order', 'title'],
  learnObjectives: ['blueprintRevisionId', 'order', 'title', 'capability', 'depth'],
  learnObjectivePrerequisites: ['blueprintRevisionId', 'objectiveId', 'prerequisiteObjectiveId'],
  learnSourceIdentities: ['origin', 'tombstonedAt'],
  learnSourceSnapshots: ['learningVoidId', 'blueprintRevisionId', 'revision', 'recordRevision', 'status', 'effectiveStatus', 'unavailableReason', 'rightsStatus', 'conflictStatus', 'evidencePurgedAt', 'createdAt'],
  learnSourceExcerpts: ['rightsStatus', 'evidencePurgedAt'],
  learnClaimSupports: ['entailment', 'conflictStatus', 'evidenceStatus'],
  learnSourceCommandReceipts: ['learningVoidId', 'command', 'createdAt'],
  learnSourceFetchLeases: ['learningVoidId', 'expiresAt', 'createdAt'],
  learnFolderSourceManifests: ['learningVoidId', 'status', 'coverage', 'recordRevision', 'createdAt'],
  learnFolderSourceManifestFolders: ['manifestId', 'order', 'evidencePurgedAt'],
  learnFolderSourceManifestEntries: ['manifestId', 'order', 'availability', 'unavailableReason', 'evidencePurgedAt'],
  learnJobs: ['userId', 'learningVoidId', 'blueprintRevisionId', 'type', 'status', 'revision', 'attempts', 'createdAt', 'updatedAt',
    'providerProductPolicyVersion', 'providerRollbackPolicyVersion', 'providerReservationAttempt', 'providerReservedMicroUsd', 'providerReservationStatus', 'providerAdmissionDenialCode', 'providerAdmissionDeniedAt'],
  studyPlans: ['learningVoidId', 'revision', 'activeRevisionId', 'createdAt'],
  studyPlanRevisions: ['learningVoidId', 'studyPlanId', 'blueprintRevisionId', 'revision', 'recordRevision', 'status', 'timezone', 'feasibility', 'createdAt', 'acceptedAt'],
  studySessions: ['studyPlanRevisionId', 'primaryObjectiveId', 'assessmentOpportunityId', 'assessmentPurpose', 'status', 'revision', 'scheduledStartAt', 'scheduledEndAt', 'timezone', 'effectiveDurationMinutes', 'originalEstimatedMinutes', 'workloadTreatment', 'teachingPurpose', 'followUpReason', 'substantiveHintUsedAt', 'answerRevealedAt', 'assistanceRevision'],
  studySessionRetrievalObjectives: ['studySessionId', 'objectiveId', 'order', 'selectionMode'],
  sessionContent: ['studySessionId', 'studyPlanRevisionId', 'blueprintRevisionId', 'objectiveId', 'revision', 'status', 'contentVersion', 'teachingAvailability', 'assessmentEligibility', 'retrievalApplicability', 'createdAt', 'publishedAt'],
  sessionContentBlocks: ['sessionContentId', 'order', 'kind', 'surfaceRole', 'provenanceTier', 'feedbackMode', 'evaluationStatus'],
  sessionContentClaims: ['sessionContentId', 'order', 'provenanceTier', 'evidenceGroup'],
  learnLifecycleReceipts: ['learningVoidId', 'command', 'revision', 'status', 'blueprintRevisionId', 'createdAt'],
  learnPlanAuditEvents: ['learningVoidId', 'studyPlanRevisionId', 'studySessionId', 'reasonCode', 'createdAt'],
  learningThreads: ['learningVoidId', 'authorityKind', 'originalNeed', 'outcome', 'outcomeProvenance', 'intent', 'availableTime', 'evidenceState', 'lifecycle', 'revision', 'createdAt', 'updatedAt'],
  learningThreadArtifacts: ['threadId', 'activityId', 'artifactKind', 'status', 'title', 'summary', 'createdAt', 'updatedAt'],
  learningThreadContributions: ['threadId', 'sourceFeature', 'sourceIdentity', 'sourceRevision', 'contributionKind', 'sourceStatus', 'createdAt'],
  learnActivityDecisions: ['threadId', 'activityId', 'status', 'createdAt'],
  learnActivityEvidenceLinks: ['threadId', 'activityId', 'invalidatedAt', 'createdAt'],
  learnVoidReplacementGuards: ['learningVoidId', 'guardRevision', 'trackingMode', 'lastEventKind', 'createdAt', 'updatedAt'],
  learnProtectedWorkLinks: ['learningVoidId', 'blueprintRevisionId', 'studyPlanId', 'studyPlanRevisionId', 'workKind', 'status', 'terminalDisposition', 'studySessionId', 'assessmentOpportunityId', 'submissionId', 'scoringJobId', 'guardRevision', 'createdAt', 'updatedAt', 'terminalizedAt'],
  learnEarnedObligations: ['learningVoidId', 'blueprintRevisionId', 'objectiveId', 'studyPlanId', 'obligationKind', 'status', 'terminalDisposition', 'basisAttemptId', 'assignmentId', 'assessmentOpportunityId', 'studySessionId', 'firstIndependentLocalDate', 'timezone', 'horizonDays', 'openAt', 'closeAt', 'guardRevision', 'createdAt', 'updatedAt', 'terminalizedAt'],
  learnReadinessSnapshots: ['learningVoidId', 'blueprintRevisionId', 'blueprintRecordRevision', 'studyPlanRevisionId', 'studySessionId', 'primaryObjectiveId', 'sessionContentId', 'contentRevision', 'version', 'predicateVersion', 'evidenceStatus', 'invalidatedAt', 'admittedAt', 'createdAt'],
  learnReadinessSnapshotSources: ['learningVoidId', 'snapshotId', 'invalidatedAt', 'createdAt'],
  learnRevisionHandoffReceipts: ['learningVoidId', 'command', 'policyVersion', 'expectedGuardRevision', 'committedGuardRevision', 'previousBlueprintRevisionId', 'nextBlueprintRevisionId', 'previousPlanRevisionId', 'nextPlanRevisionId', 'createdAt'],
  learnLearnerBriefSnapshots: ['learningVoidId', 'blueprintRevisionId', 'blueprintRecordRevision', 'studyPlanRevisionId', 'studySessionId', 'primaryObjectiveId', 'generationJobId', 'sessionContentId', 'version', 'asOfUtcMs', 'recentWindowCutoffUtcMs', 'purpose', 'followUpReason', 'workload', 'effectiveScheduledMinutes', 'retrievalStatus', 'retrievalMarker', 'staleContext', 'measurementContextWithheld', 'catalogRevision', 'status', 'invalidationReason', 'invalidatedAt', 'createdAt', 'updatedAt'],
  learnLearnerBriefDependencies: ['learningVoidId', 'briefSnapshotId', 'studySessionId', 'dependencyKind', 'pinnedRevision', 'invalidatedAt', 'invalidationReason', 'createdAt'],
} as const

export function exportPersonalSourceSnapshot(row: Doc<'learnSourceSnapshots'>, withdrawn = false) {
  const projected = privateFields(row, PERSONAL_METADATA.learnSourceSnapshots)
  if (!withdrawn) return projected
  return {
    ...projected,
    rightsStatus: 'prohibited' as const,
    effectiveStatus: 'unavailable' as const,
  }
}

export function exportPersonalSourceExcerpt(row: Doc<'learnSourceExcerpts'>, withdrawn = false) {
  const projected = privateFields(row, PERSONAL_METADATA.learnSourceExcerpts)
  if (!withdrawn) return projected
  return {
    ...projected,
    rightsStatus: 'prohibited' as const,
  }
}

export function exportThread(row: Doc<'learningThreads'>) {
  const decision = row.initialDecision
  return { ...privateFields(row, PERSONAL_METADATA.learningThreads),
    ...(decision ? { initialDecision: {
      decisionVersion: decision.decisionVersion, templateVersion: decision.templateVersion,
      status: decision.status, reasonCode: decision.reasonCode, continuationKind: decision.continuationKind,
      questionKey: decision.questionKey, answer: decision.answer, preparedAt: decision.preparedAt, resolvedAt: decision.resolvedAt,
    } } : {}) }
}

export function exportDecision(row: Doc<'learnActivityDecisions'>) {
  const override = row.overrideApplication
  return { ...privateFields(row, PERSONAL_METADATA.learnActivityDecisions),
    reasonCode: row.reasonCode,
    selectedActivity: row.selectedActivity ? { primitive: row.selectedActivity.primitive, activityClass: row.selectedActivity.activityClass } : null,
    ...(override ? { overrideApplication: {
      version: override.version, option: override.option, outcome: override.outcome,
      applicationReason: override.applicationReason, effectiveAvailableTime: override.effectiveAvailableTime,
    } } : {}) }
}

export async function exportPersonalResponse(ctx: QueryCtx, userId: string, response: Doc<'learnResponses'>) {
  const payload = await retainedResponsePayload(ctx, userId, response)
  const work = projectAttemptHistory({ submissionId: response._id, acceptedAt: response.acceptedAt, confidence: response.confidence,
    assistanceSnapshot: response.assistanceSnapshot, validitySnapshot: response.validitySnapshot, currentEligibility: response.currentEligibility,
    body: payload ? { bodyAvailability: 'available', payload } : response.bodyAvailability === 'purged'
      ? { bodyAvailability: 'purged', reasonCode: 'evidence_unavailable', purgedAt: response.bodyPurgedAt ?? response.acceptedAt }
      : { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' }, result: null },
  { owned: response.userId === userId, bodyDisclosureAllowed: payload !== null, resultDisclosureAllowed: false })
  return { ...privateFields(response, PERSONAL_METADATA.learnResponses), version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, assistance: work.assistanceSnapshot, validity: work.validitySnapshot,
    currentEligibility: payload ? response.currentEligibility : 'excluded',
    evidenceStatus: payload ? 'available' : 'evidence_unavailable',
    bodyAvailability: work.body.bodyAvailability, ...(payload ? {} : { bodyUnavailableReason: 'evidence_unavailable' }) }
}

export async function exportPersonalResponseBody(ctx: QueryCtx, userId: string, body: Doc<'learnResponseBodies'>) {
  const response = await ctx.db.get(body.submissionId)
  const payload = response?.userId === userId ? await retainedResponsePayload(ctx, userId, response) : null
  return { _id: body._id, _creationTime: body._creationTime, createdAt: body.createdAt, submissionId: body.submissionId,
    ...(payload ? { bodyAvailability: 'available', payload: payload.kind === 'source_comparison' ? { kind: payload.kind, comparison: payload.comparison } : payload }
      : { bodyAvailability: 'unavailable', bodyUnavailableReason: 'evidence_unavailable' }) }
}

export async function exportLegacyAttempt(ctx: QueryCtx, userId: string, attempt: Doc<'masteryAttempts'>) {
  const assistance = learnAssistanceSnapshotSchema.safeParse(attempt.assistanceSnapshot)
  const validity = learnValiditySnapshotSchema.safeParse(attempt.validitySnapshot)
  return { ...privateFields(attempt, ['objectiveId', 'blueprintRevisionId', 'studySessionId', 'sessionContentId', 'studyPlanRevisionId', 'submissionId', 'assessmentOpportunityId',
    'kind', 'activityContractVersion', 'attemptedAt', 'attemptLocalDate', 'attemptTimezone', 'acceptedAt', 'scoreCommittedAt', 'serverScorePercent', 'confidence', 'usedHint', 'usedReveal',
    'masteryStateBefore', 'masteryStateAfter', 'masteryTransitionReason', 'masteryTransitionVersion', 'result']),
  ...(assistance.success ? { assistance: assistance.data } : {}),
  ...(validity.success ? { validity: validity.data } : {}),
  ...(await legacyResponseAvailable(ctx, userId, attempt)
    ? { bodyAvailability: 'available', ...(attempt.submissionId ? {} : { response: attempt.response }) }
    : { bodyAvailability: 'unavailable', bodyUnavailableReason: 'evidence_unavailable' }) }
}

export async function exportActivity(ctx: QueryCtx, userId: string, activity: Doc<'learningThreadActivities'>) {
  const result = privateFields(activity, ['threadId', 'activityId', 'learningVoidId', 'blueprintRevisionId', 'objectiveId', 'sessionContentId', 'boundaryOrdinal', 'planRevision',
    'activityClass', 'status', 'submittedAt', 'submittedConfidence', 'masteryAttemptId', 'createdAt', 'updatedAt'])
  const available = await activityResponseAvailable(ctx, userId, activity)
  if (activity.reflectionDecision) {
    const { idempotencyKeyHash: _key, ...decision } = activity.reflectionDecision
    result.reflectionDecision = decision
  }
  if (available && activity.submittedResponse) {
    result.submittedResponse = activity.submittedResponse
    if (activity.activityClass === 'non_factual' && activity.decisionInputs.routerVersion === 'learn-adaptive.preparing-diagnostic.v1') result.diagnosticResponse = activity.submittedResponse
  }
  else if (!available) Object.assign(result, { bodyAvailability: 'unavailable', bodyUnavailableReason: 'evidence_unavailable' })
  return result
}
