import { readLearnSessionFromOriginal } from './lib/learnV2SessionStates'
import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { isLearnMeasurementCollection } from '../shared/learn-v2-measurement-storage-manifest'
import { exportMeasurementPage, exportResponseReceiptPage } from './lib/learnV2MeasurementExport'
import { mutation, query, type QueryCtx } from './_generated/server'
import { authorizePersonalExportPage, requirePersonalExportAuthorization, PERSONAL_METADATA, exportPersonalResponse, exportPersonalResponseBody, exportLegacyAttempt, exportActivity, exportThread, exportDecision } from './lib/learnV2PersonalExport'
import { personalExportResponseContext, privateFields } from './lib/learnV2ResponsePrivacy'
import { requireAuth } from './lib/auth'
import { createLiveFolderChecker, filterLiveFolders, getLiveFolder } from './lib/folderAncestry'
import { createResponsePrivacyReadContext } from './lib/learnV2PrivacyReadContext'
import { PERSONAL_EXPORT_COLLECTIONS } from './lib/learnV2PersonalExportCollections'
import { personalResponsePage } from './lib/learnV2PersonalExportPage'
import { exportTeachingCopy } from './lib/learnV2TeachingExport'
import { exportRetainedMessage } from './lib/learnV2ReplayAccess'

// A single Convex document can approach 1 MiB. Keep pages comfortably below
// the 16 MiB transaction and return-value ceilings even at the per-row limit.
const MAX_EXPORT_PAGE_SIZE = 8

const exportCollectionValidator = v.union(...PERSONAL_EXPORT_COLLECTIONS.map(table => v.literal(table)))

function boundedPaginationOpts(paginationOpts: { numItems: number, cursor: string | null }) {
  return {
    cursor: paginationOpts.cursor,
    numItems: Math.min(MAX_EXPORT_PAGE_SIZE, Math.max(1, Math.floor(paginationOpts.numItems))),
  }
}

function exportPublicLocator(value: string | undefined) {
  if (!value) return undefined
  try {
    return `${new URL(value).origin}/`
  }
  catch {
    return undefined
  }
}

async function hasActiveFolderDeletion(ctx: QueryCtx, userId: string): Promise<boolean> {
  const job = await ctx.db
    .query('folderDeletionJobs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  return job !== null
}

export const getExportMetadata = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx)
    const userRow = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()

    return {
      userId,
      user: userRow
        ? {
            name: userRow.name,
            email: userRow.email,
          }
        : null,
    }
  },
})

export const authorizePersonalExport = mutation({
  args: { authorizationId: v.optional(v.id('learnAssessmentExposures')), cursor: v.optional(v.string()), documentId: v.optional(v.id('documents')) },
  returns: v.object({ authorizationId: v.id('learnAssessmentExposures'), cursor: v.union(v.string(), v.null()), done: v.boolean() }),
  handler: async (ctx, args) => await authorizePersonalExportPage(ctx, await requireAuth(ctx), args),
})

export const getResponseReceiptPage = mutation({
  args: {
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const readCtx = createResponsePrivacyReadContext(personalExportResponseContext(ctx, userId), userId).ctx
    await requirePersonalExportAuthorization(readCtx, userId, args.authorizationId)
    return await exportResponseReceiptPage(readCtx, userId, boundedPaginationOpts(args.paginationOpts), Date.now())
  },
})

export const getUserDataPage = query({
  args: {
    collection: exportCollectionValidator,
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    ctx = createResponsePrivacyReadContext(personalExportResponseContext(ctx, userId), userId).ctx
    const paginationOpts = boundedPaginationOpts(args.paginationOpts)
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId)

    if (args.collection === 'masteryAttempts') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportLegacyAttempt(ctx, userId, row))
    if (args.collection === 'learningThreadActivities') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportActivity(ctx, userId, row))
    if (args.collection === 'learnResponses') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportPersonalResponse(ctx, userId, row))
    if (args.collection === 'learnResponseBodies') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportPersonalResponseBody(ctx, userId, row))
    // Keep older ZIP handlers working during rollout without caching expiring rejections.
    if (args.collection === 'learnResponseCommandReceipts') return await exportResponseReceiptPage(ctx, userId, paginationOpts)
    if (isLearnMeasurementCollection(args.collection)) {
      const result = await exportMeasurementPage(ctx, userId, args.collection, paginationOpts)
      if (args.collection === 'learnAssessmentExposures') result.page = result.page.filter(row => row.assessmentOpportunityId !== undefined || row.policyVersion !== 'learn-v2.personal-export.v1')
      return result
    }
    if (args.collection === 'learningThreads') {
      const result = await ctx.db.query('learningThreads').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      return { ...result, page: result.page.map(exportThread) }
    }
    if (args.collection === 'learnActivityDecisions') {
      const result = await ctx.db.query('learnActivityDecisions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      return { ...result, page: result.page.map(exportDecision) }
    }
    if (args.collection === 'studySessions') {
      const result = await ctx.db.query('studySessions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      const rows = await Promise.all(result.page.map(row => readLearnSessionFromOriginal(ctx, row)))
      return { ...result, page: rows.flatMap(row => row?.userId === userId ? [privateFields(row, PERSONAL_METADATA.studySessions)] : []) }
    }
    if (args.collection in PERSONAL_METADATA) {
      const collection = args.collection as keyof typeof PERSONAL_METADATA
      const result = await ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      let rows = result.page
      if (collection === 'learningVoids' && await hasActiveFolderDeletion(ctx, userId)) {
        const liveFolders = createLiveFolderChecker(ctx, userId)
        const liveRows = []
        for (const row of rows) {
          if ('folderId' in row && row.folderId && await liveFolders.isFolderIdLive(row.folderId)) liveRows.push(row)
        }
        rows = liveRows
      }
      return { ...result, page: rows.map(row => ({ ...privateFields(row, PERSONAL_METADATA[collection]),
        ...(collection === 'learningThreadArtifacts' && 'status' in row && row.status === 'deleted' ? { title: '[deleted]', summary: '' } : {}) })) }
    }

    const result = await (async () => {
    switch (args.collection) {
      case 'folders': {
        const page = await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...page, page: await filterLiveFolders(ctx, userId, page.page) }
      }
      case 'documents': {
        const page = await ctx.db.query('documents').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        const sanitized = page.page.map(({ hasTodayAuthorities: _authority, indexingStartedAt: _indexing, ...document }) => document)
        if (!(await hasActiveFolderDeletion(ctx, userId))) {
          return { ...page, page: sanitized }
        }
        const liveFolders = createLiveFolderChecker(ctx, userId)
        const liveDocs = []
        for (const document of sanitized) {
          if (await liveFolders.isFolderIdLive(document.folderId)) liveDocs.push(document)
        }
        return { ...page, page: liveDocs }
      }
      case 'conversations':
        return await ctx.db.query('conversations').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'messages': {
        const result = await ctx.db.query('messages').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: await Promise.all(result.page.map(row => exportRetainedMessage(ctx, userId, row))) }
      }
      case 'quizzes':
        return await ctx.db.query('quizzes').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'quizQuestions':
        return await ctx.db.query('quizQuestions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'quizAttempts':
        return await ctx.db.query('quizAttempts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'quizAnswerAssessments':
        return await ctx.db.query('quizAnswerAssessments').withIndex('by_userId_and_attemptId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcardSets':
        return await ctx.db.query('flashcardSets').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcards':
        return await ctx.db.query('flashcards').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcardRooms':
        return await ctx.db.query('flashcardRooms').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcardRoomCards':
        return await ctx.db.query('flashcardRoomCards').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcardRoomVersions':
        return await ctx.db.query('flashcardRoomVersions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcardVersionCards':
        return await ctx.db.query('flashcardVersionCards').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'courses':
        return await ctx.db.query('courses').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'courseSections':
        return await ctx.db.query('courseSections').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnProfile':
        return await ctx.db.query('learnProfile').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'tasks':
        return await ctx.db.query('tasks').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'reviewItems':
        return await ctx.db.query('reviewItems').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'reviewSessions':
        return await ctx.db.query('reviewSessions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'calendarConnections': {
        const result = await ctx.db.query('calendarConnections').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return {
          ...result,
          page: result.page.map(connection => ({ _id: connection._id, _creationTime: connection._creationTime, userId: connection.userId, provider: connection.provider, timezone: connection.timezone, status: connection.status, connectedAt: connection.connectedAt, preferences: connection.preferences, learnV2ConsentVersion: connection.learnV2ConsentVersion, ...(connection.learnV2AttentionReason ? { calendarAttention: connection.learnV2AttentionReason } : {}) })),
        }
      }
      case 'calendarEvents':
        return await ctx.db.query('calendarEvents').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewJobs':
        return await ctx.db.query('audioOverviewJobs').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewSourceManifests':
        return await ctx.db.query('audioOverviewSourceManifests').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewSourceManifestEntries':
        return await ctx.db.query('audioOverviewSourceManifestEntries').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewOutlines':
        return await ctx.db.query('audioOverviewOutlines').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewLearningObjectives':
        return await ctx.db.query('audioOverviewLearningObjectives').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewOutlineSources':
        return await ctx.db.query('audioOverviewOutlineSources').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewClaimLedgers':
        return await ctx.db.query('audioOverviewClaimLedgers').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewClaims':
        return await ctx.db.query('audioOverviewClaims').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewClaimSources':
        return await ctx.db.query('audioOverviewClaimSources').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewEpisodes':
        return await ctx.db.query('audioOverviewEpisodes').withIndex('by_userId_and_status', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewScenes':
        return await ctx.db.query('audioOverviewScenes').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewUtterances':
        return await ctx.db.query('audioOverviewUtterances').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewUtteranceSources':
        return await ctx.db.query('audioOverviewUtteranceSources').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewUtteranceClaims':
        return await ctx.db.query('audioOverviewUtteranceClaims').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewAudioArtifacts':
        return await ctx.db.query('audioOverviewAudioArtifacts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewSceneQualityGates':
        return await ctx.db.query('audioOverviewSceneQualityGates').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewAlignments':
        return await ctx.db.query('audioOverviewAlignments').withIndex('by_userId_and_status', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewAlignmentSegments':
        return await ctx.db.query('audioOverviewAlignmentSegments').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewJobTurns':
        return await ctx.db.query('audioOverviewJobTurns').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviews': {
        const result = await ctx.db.query('audioOverviews').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        const sanitized = result.page.map(({ shareToken: _shareToken, ...overview }) => overview)
        if (!(await hasActiveFolderDeletion(ctx, userId))) {
          return { ...result, page: sanitized }
        }
        const liveFolders = createLiveFolderChecker(ctx, userId)
        const liveOverviews = []
        for (const overview of sanitized) {
          if (await liveFolders.isFolderIdLive(overview.folderId)) liveOverviews.push(overview)
        }
        return {
          ...result,
          page: liveOverviews,
        }
      }
      case 'audioOverviewInterjections':
        return await ctx.db.query('audioOverviewInterjections').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewInterjectionsV2':
        return await ctx.db.query('audioOverviewInterjectionsV2').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewInterjectionUtterances':
        return await ctx.db.query('audioOverviewInterjectionUtterances').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewInterjectionSources':
        return await ctx.db.query('audioOverviewInterjectionSources').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learningThreadArtifacts': {
        const result = await ctx.db.query('learningThreadArtifacts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ r2ObjectKey: _r2ObjectKey, ...artifact }) => artifact.status === 'deleted'
          ? { ...artifact, title: '[deleted]', summary: '' }
          : artifact) }
      }
      case 'learningThreadContributions': {
        const result = await ctx.db.query('learningThreadContributions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ provenanceKey: _key, evidenceSnapshotId: _snapshot, idempotencyKeyHash: _idempotency, requestFingerprint: _fingerprint, ...row }) => row) }
      }
      case 'learnActivityEvidenceLinks': {
        const result = await ctx.db.query('learnActivityEvidenceLinks').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ sourceSnapshotId: _sourceSnapshotId, ...link }) => link) }
      }
      case 'learnActivityOverrides': {
        const result = await ctx.db.query('learnActivityOverrides').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ consumedDecisionId: _decisionId, ...row }) => row) }
      }
      case 'learningThreadPreferences':
        return await ctx.db.query('learningThreadPreferences').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learningThreadPromotionProposals':
        return await ctx.db.query('learningThreadPromotionProposals').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnActivityEvents': {
        const result = await ctx.db.query('learnActivityEvents').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ dedupeKeyHash: _dedupeKeyHash, ...event }) => event) }
      }
      case 'learnAdaptiveExperimentAssignments': {
        const result = await ctx.db.query('learnAdaptiveExperimentAssignments').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ planId: _planId, ...assignment }) => assignment) }
      }
      case 'learnActivityCommandReceipts': {
        const result = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return {
          ...result,
          page: result.page.map(({ idempotencyKeyHash: _keyHash, requestFingerprint: _fingerprint, resultReference: _result, errorReference: _error, ...row }) => row),
        }
      }
      case 'learnAdaptiveThreadDeletionJobs':
        return await ctx.db.query('learnAdaptiveThreadDeletionJobs').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      // Retention-class redaction deliberately keeps protected evidence,
      // provider identifiers, quota details, and job internals out of export.
      case 'learningVoids': {
        const result = await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        const sanitized = result.page.map(({ hasWorkPlanPins: _pinned, ...row }) => row)
        if (!(await hasActiveFolderDeletion(ctx, userId))) {
          return { ...result, page: sanitized }
        }
        const liveFolders = createLiveFolderChecker(ctx, userId)
        const liveVoids = []
        for (const row of sanitized) {
          if (await liveFolders.isFolderIdLive(row.folderId)) liveVoids.push(row)
        }
        return { ...result, page: liveVoids }
      }
      case 'learnBlueprints': return await ctx.db.query('learnBlueprints').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnBlueprintRevisions': { const result = await ctx.db.query('learnBlueprintRevisions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ generationInputDigest: _generationInputDigest, generationRequestId: _generationRequestId, ...row }) => row) } }
      case 'learnMilestones': return await ctx.db.query('learnMilestones').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnObjectives': return await ctx.db.query('learnObjectives').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnObjectivePrerequisites': return await ctx.db.query('learnObjectivePrerequisites').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnSourceIdentities': { const result = await ctx.db.query('learnSourceIdentities').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ externalKey: _externalKey, canonicalUrl: _canonicalUrl, privateLocator: _privateLocator, publicLocator, folderDocumentId: _folderDocumentId, title, ...row }) => ({ ...row, ...(row.origin === 'folder_document' ? {} : { title }), ...(exportPublicLocator(publicLocator) ? { publicLocator: exportPublicLocator(publicLocator) } : {}) })) } }
      case 'learnSourceSnapshots': { const result = await ctx.db.query('learnSourceSnapshots').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ sourceIdentityId: _sourceIdentityId, folderManifestId: _folderManifestId, objectKey: _objectKey, folderId: _folderId, filename: _filename, privateLocator: _privateLocator, publicLocator, ...row }) => ({ ...row, ...(exportPublicLocator(publicLocator) ? { publicLocator: exportPublicLocator(publicLocator) } : {}) })) } }
      case 'learnSourceFetchLeases': { const result = await ctx.db.query('learnSourceFetchLeases').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ leaseToken: _leaseToken, requestFingerprint: _fingerprint, idempotencyKeyHash: _keyHash, ...row }) => row) } }
      case 'learnSourceFetchRateEvents': return await ctx.db.query('learnSourceFetchRateEvents').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnMasteryScoringRateEvents': return await ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnSourceCommandReceipts': { const result = await ctx.db.query('learnSourceCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ idempotencyKeyHash: _keyHash, requestFingerprint: _fingerprint, response: _response, ...row }) => row) } }
      case 'learnFolderSourceManifests': { const result = await ctx.db.query('learnFolderSourceManifests').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, explicitDocumentIds: _explicitDocumentIds, rootFolderId: _rootFolderId, ...row }) => row) } }
      case 'learnFolderSourceManifestFolders': { const result = await ctx.db.query('learnFolderSourceManifestFolders').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ folderId: _folderId, parentFolderId: _parentFolderId, name: _name, childCursor: _childCursor, documentCursor: _documentCursor, ...row }) => row) } }
      case 'learnFolderSourceManifestEntries': { const result = await ctx.db.query('learnFolderSourceManifestEntries').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ documentId: _documentId, folderId: _folderId, sourceIdentityId: _sourceIdentityId, sourceSnapshotId: _sourceSnapshotId, ...row }) => row) } }
      case 'learnSourceExcerpts': { const result = await ctx.db.query('learnSourceExcerpts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ sourceSnapshotId: _sourceSnapshotId, locator: _locator, privateLocator: _privateLocator, excerpt: _excerpt, ...row }) => row) } }
      case 'learnObjectiveSources': return await ctx.db.query('learnObjectiveSources').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'learnClaimSupports': { const result = await ctx.db.query('learnClaimSupports').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ sessionContentClaimId: _claimId, sourceExcerptId: _excerptId, ...row }) => row) } }
      case 'masteryRecords': return await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'studyPlans': {
        const result = await ctx.db.query('studyPlans').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ hasCarriedApplications: _carried, hasWorkPlanPins: _pinned,
          legacyCarriesConverted: _converted, legacyCarryConversion: _conversion, ...plan }) => plan) }
      }
      case 'studyPlanRevisions': return await ctx.db.query('studyPlanRevisions').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'studySessionRetrievalObjectives': return await ctx.db.query('studySessionRetrievalObjectives').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'sessionContent': return await ctx.db.query('sessionContent').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'sessionContentBlocks': return await ctx.db.query('sessionContentBlocks').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'sessionContentClaims': return await ctx.db.query('sessionContentClaims').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'calendarProjections': {
        const result = await ctx.db.query('calendarProjections').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return {
          ...result,
          page: result.page.map(({
            provider: _provider,
            externalEventId: _event,
            privateMetadata: _metadata,
            providerEtag: _etag,
            providerVersion: _version,
            calendarConnectionId: _connectionId,
            providerCreateLeaseToken: _createLease,
            providerCreateLeaseExpiresAt: _createLeaseExpiry,
            ...row
          }) => row),
        }
      }
      case 'calendarReconciliationProposals': {
        const result = await ctx.db.query('calendarReconciliationProposals').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(({ calendarConnectionId: _connection, projectionId: _projection, providerUpdatedAt: _providerUpdated, ...row }) => row) }
      }
      case 'calendarWebhookReceipts': {
        const result = await ctx.db.query('calendarWebhookReceipts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(row => ({ _id: row._id, _creationTime: row._creationTime, userId: row.userId, receivedAt: row.receivedAt })) }
      }
      case 'calendarWatchChannels': {
        const result = await ctx.db.query('calendarWatchChannels').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return { ...result, page: result.page.map(row => ({ _id: row._id, _creationTime: row._creationTime, userId: row.userId, status: row.status, expiresAt: row.expiresAt, createdAt: row.createdAt, updatedAt: row.updatedAt })) }
      }
      case 'reminderPolicies': return await ctx.db.query('reminderPolicies').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'searchQuotaBuckets': {
        const result = await ctx.db.query('searchQuotaBuckets').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return {
          ...result,
          page: result.page.map(row => ({
            _id: row._id,
            _creationTime: row._creationTime,
            userId: row.userId,
            learningVoidId: row.learningVoidId,
            scopeKind: row.scopeKind,
            periodKey: row.periodKey,
            limit: row.limit,
            reservedCredits: row.reservedCredits,
            consumedCredits: row.consumedCredits,
            reconciliationStatus: row.reconciliationStatus,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            lastReconciledAt: row.lastReconciledAt,
          })),
        }
      }
      case 'searchReservations': {
        const result = await ctx.db.query('searchReservations').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
        return {
          ...result,
          page: result.page.map(row => ({
            _id: row._id,
            _creationTime: row._creationTime,
            userId: row.userId,
            learningVoidId: row.learningVoidId,
            blueprintRevisionId: row.blueprintRevisionId,
            searchClass: row.searchClass,
            status: row.status,
            dispatchState: row.dispatchState,
            reconciliationRequired: row.reconciliationRequired,
            revision: row.revision,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            expiresAt: row.expiresAt,
            dispatchedAt: row.dispatchedAt,
            settledAt: row.settledAt,
            outcomeCode: row.outcomeCode,
          })),
        }
      }
      case 'learnJobs': { const result = await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ scoringBinding: _scoringBinding, idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, inputDigest: _inputDigest, candidateDigest: _candidateDigest, providerRequestDigest: _providerRequestDigest, expectedVoidRevision: _expectedVoidRevision, expectedBlueprintRecordRevision: _expectedBlueprintRecordRevision, providerResponseId: _providerResponseId, providerAdmissionCountedAttempt: _providerAdmissionCountedAttempt, providerBudgetDeniedAttempt: _providerBudgetDeniedAttempt, adaptiveThreadId: _adaptiveThreadId, adaptiveActivityId: _adaptiveActivityId, leaseToken: _leaseToken, leaseExpiresAt: _leaseExpiresAt, checkpoint: _checkpoint, terminalReason: _terminalReason, ...row }) => row) } }
      case 'learnLifecycleReceipts': { const result = await ctx.db.query('learnLifecycleReceipts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, ...row }) => row) } }
      case 'learnPlanCommandReceipts': { const result = await ctx.db.query('learnPlanCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, response: _response, ...row }) => row) } }
      case 'learnPlanAuditEvents': return await ctx.db.query('learnPlanAuditEvents').withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
    }
    })()
    if (!result) throw new Error('Export unavailable')
    const page = []
    for (const row of result.page) page.push(await exportTeachingCopy(ctx, userId, args.collection, row))
    return { ...result, page }
  },
})

export const getAttemptAnswersPage = query({
  args: {
    attemptId: v.id('quizAttempts'),
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const attempt = await ctx.db.get('quizAttempts', args.attemptId)
    if (!attempt || attempt.userId !== userId) return null
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId)

    return await ctx.db
      .query('attemptAnswers')
      .withIndex('by_attemptId', q => q.eq('attemptId', args.attemptId))
      .paginate(boundedPaginationOpts(args.paginationOpts))
  },
})

export const getCourseSourceDocsPage = query({
  args: {
    courseId: v.id('courses'),
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const course = await ctx.db.get('courses', args.courseId)
    if (!course || course.userId !== userId) return null
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId)

    return await ctx.db
      .query('courseSourceDocs')
      .withIndex('by_courseId', q => q.eq('courseId', args.courseId))
      .paginate(boundedPaginationOpts(args.paginationOpts))
  },
})

export const getDocumentDownloadUrl = query({
  args: { documentId: v.id('documents'), authorizationId: v.optional(v.id('learnAssessmentExposures')) },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const doc = await ctx.db.get('documents', args.documentId)
    if (!doc || doc.userId !== userId) return null
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId, doc._id)
    const folder = await getLiveFolder(ctx, userId, doc.folderId)
    if (doc.status !== 'success' || !folder) return null

    const url = doc.fileId ? await ctx.storage.getUrl(doc.fileId) : null
    return { url, filename: doc.filename }
  },
})
