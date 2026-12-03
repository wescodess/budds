import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { isLearnMeasurementCollection, LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { exportMeasurementPage, exportResponseReceiptPage, withholdsMeasurementExport } from './lib/learnV2MeasurementExport'
import { pilotMutation, pilotQuery } from './lib/pilotSpaceFunctions'
import { authorizePersonalExportPage, requirePersonalExportAuthorization, PERSONAL_METADATA, exportPersonalResponse, exportPersonalResponseBody, exportLegacyAttempt, exportActivity, exportThread, exportDecision } from './lib/learnV2PersonalExport'
import { personalExportResponseContext, privateFields } from './lib/learnV2ResponsePrivacy'
import { requireAuth } from './lib/auth'
import { createResponsePrivacyReadContext } from './lib/learnV2PrivacyReadContext'
import { PERSONAL_EXPORT_COLLECTIONS, PILOT_EXPORT_FLAGS } from './lib/learnV2PersonalExportCollections'
import { personalOwnerPage, personalResponsePage, usesOrdinaryExportPartition } from './lib/learnV2PersonalExportPage'
import { exportTeachingCopy } from './lib/learnV2TeachingExport'
import { publicTask } from './lib/publicTask'
import { exportRetainedMessage } from './lib/learnV2ReplayAccess'
import { assertPilotGenerationAllowed, assertStoredOrdinaryScope, isPilotScopedTable, outsidePilotSpace, ownerPilotMarkerForObservedScope } from './lib/learnV2PilotBoundary'
import type { QueryCtx } from './_generated/server'
import type { TableNames } from './_generated/dataModel'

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

async function exportOutsidePilot<T extends { page: { _id: string }[] }>(ctx: QueryCtx | null, collection: TableNames, result: T, retiringOnly = false): Promise<T> {
  return ctx ? { ...result, page: await outsidePilotSpace(ctx, collection, result.page, retiringOnly) } : result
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

export const getExportMetadata = pilotQuery({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx)
    const userRow = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    const pilotCollections = (Object.keys(PILOT_EXPORT_FLAGS) as (keyof typeof PILOT_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[PILOT_EXPORT_FLAGS[collection]] === true
        && (collection !== 'learnSeparationProofs' || LEARN_MEASUREMENT_CAPABILITIES.responses))

    return {
      userId,
      ...(pilotCollections.length ? { pilotCollections } : {}),
      user: userRow
        ? {
            name: userRow.name,
            email: userRow.email,
          }
        : null,
    }
  },
})

export const authorizePersonalExport = pilotMutation({
  args: { authorizationId: v.optional(v.id('learnAssessmentExposures')), cursor: v.optional(v.string()), documentId: v.optional(v.id('documents')) },
  returns: v.object({ authorizationId: v.id('learnAssessmentExposures'), cursor: v.union(v.string(), v.null()), done: v.boolean() }),
  handler: async (ctx, args) => await authorizePersonalExportPage(ctx, await requireAuth(ctx), args),
})

export const getResponseReceiptPage = pilotMutation({
  args: {
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const readCtx = createResponsePrivacyReadContext(personalExportResponseContext(ctx, userId), userId).ctx
    await requirePersonalExportAuthorization(readCtx, userId, args.authorizationId, { includeScope: true })
    return await exportResponseReceiptPage(readCtx, userId, boundedPaginationOpts(args.paginationOpts), Date.now())
  },
})

export const getUserDataPage = pilotQuery({
  args: {
    collection: exportCollectionValidator,
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const partitioned = usesOrdinaryExportPartition(args.collection, args.paginationOpts.cursor)
    const boundary = partitioned ? null : ctx
    ctx = createResponsePrivacyReadContext(personalExportResponseContext(ctx, userId), userId).ctx
    const paginationOpts = boundedPaginationOpts(args.paginationOpts)
    const ordinaryFolderId = await requirePersonalExportAuthorization(ctx, userId, args.authorizationId, { includeScope: !partitioned
      && !withholdsMeasurementExport(args.collection) && isPilotScopedTable(args.collection)
      && !['folders', 'documents', 'learningVoids', 'messages', 'tasks'].includes(args.collection) })

    if (args.collection === 'documents') {
      const result = await personalOwnerPage(ctx, userId, 'documents', paginationOpts)
      const rows = result.page.filter(row => !row.pilotScoped)
      const marker = rows.some(row => row.folderId !== ordinaryFolderId) ? await ownerPilotMarkerForObservedScope(ctx, userId) : null
      return { ...result, page: rows.filter(row => row.folderId !== marker?.folderId) }
    }
    if (args.collection === 'masteryAttempts') return await exportOutsidePilot(boundary, args.collection, await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportLegacyAttempt(ctx, userId, row)))
    if (args.collection === 'learningThreadActivities') return await exportOutsidePilot(boundary, args.collection, await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportActivity(ctx, userId, row)))
    if (args.collection === 'learnResponses') return await exportOutsidePilot(boundary, args.collection, await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportPersonalResponse(ctx, userId, row)), true)
    if (args.collection === 'learnResponseBodies') return await exportOutsidePilot(boundary, args.collection, await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportPersonalResponseBody(ctx, userId, row)), true)
    // Keep older ZIP handlers working during rollout without caching expiring rejections.
    if (args.collection === 'learnResponseCommandReceipts') return await exportResponseReceiptPage(ctx, userId, paginationOpts)
    if (isLearnMeasurementCollection(args.collection)) {
      const result = await exportMeasurementPage(ctx, userId, args.collection, paginationOpts)
      if (args.collection === 'learnAssessmentExposures') result.page = result.page.filter(row => row.assessmentOpportunityId !== undefined || row.policyVersion !== 'learn-v2.personal-export.v1')
      return result
    }
    if (args.collection === 'messages') {
      const page = await personalOwnerPage(ctx, userId, 'messages', paginationOpts)
      return { ...page, page: await Promise.all(page.page.map(row => exportRetainedMessage(ctx, userId, row))) }
    }
    if (args.collection === 'tasks') {
      const result = await exportOutsidePilot(boundary, 'tasks', await personalOwnerPage(ctx, userId, 'tasks', paginationOpts))
      return LEARN_MEASUREMENT_CAPABILITIES.responses
        ? { ...result, page: result.page.map(row => ({ ...publicTask(ctx, row), evidenceStatus: 'evidence_unavailable' as const })) }
        : result
    }
    if (args.collection === 'learningThreads') {
      const result = await exportOutsidePilot(boundary, args.collection, await personalOwnerPage(ctx, userId, 'learningThreads', paginationOpts))
      return { ...result, page: result.page.map(exportThread) }
    }
    if (args.collection === 'learnActivityDecisions') {
      const result = await exportOutsidePilot(boundary, args.collection, await personalOwnerPage(ctx, userId, 'learnActivityDecisions', paginationOpts))
      return { ...result, page: result.page.map(exportDecision) }
    }
    if (args.collection in PERSONAL_METADATA) {
      const collection = args.collection as keyof typeof PERSONAL_METADATA
      const result = await exportOutsidePilot(boundary, collection, await personalOwnerPage(ctx, userId, collection, paginationOpts))
      return { ...result, page: result.page.map(row => ({ ...privateFields(row, PERSONAL_METADATA[collection]),
        ...(collection === 'learningThreadArtifacts' && 'status' in row && row.status === 'deleted' ? { title: '[deleted]', summary: '' } : {}) })) }
    }

    const result = await (async () => {
    switch (args.collection) {
      case 'folders':
        return await personalOwnerPage(ctx, userId, 'folders', paginationOpts)
      case 'conversations':
        return await personalOwnerPage(ctx, userId, 'conversations', paginationOpts)
      case 'quizzes':
        return await personalOwnerPage(ctx, userId, 'quizzes', paginationOpts)
      case 'quizQuestions':
        return await personalOwnerPage(ctx, userId, 'quizQuestions', paginationOpts)
      case 'quizAttempts':
        return await personalOwnerPage(ctx, userId, 'quizAttempts', paginationOpts)
      case 'quizAnswerAssessments':
        return await ctx.db.query('quizAnswerAssessments').withIndex('by_userId_and_attemptId', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'flashcardSets':
        return await personalOwnerPage(ctx, userId, 'flashcardSets', paginationOpts)
      case 'flashcards':
        return await personalOwnerPage(ctx, userId, 'flashcards', paginationOpts)
      case 'flashcardRooms':
        return await personalOwnerPage(ctx, userId, 'flashcardRooms', paginationOpts)
      case 'flashcardRoomCards':
        return await personalOwnerPage(ctx, userId, 'flashcardRoomCards', paginationOpts)
      case 'flashcardRoomVersions':
        return await personalOwnerPage(ctx, userId, 'flashcardRoomVersions', paginationOpts)
      case 'flashcardVersionCards':
        return await personalOwnerPage(ctx, userId, 'flashcardVersionCards', paginationOpts)
      case 'courses':
        return await personalOwnerPage(ctx, userId, 'courses', paginationOpts)
      case 'courseSections':
        return await personalOwnerPage(ctx, userId, 'courseSections', paginationOpts)
      case 'learnProfile':
        return await personalOwnerPage(ctx, userId, 'learnProfile', paginationOpts)
      case 'reviewItems':
        return await personalOwnerPage(ctx, userId, 'reviewItems', paginationOpts)
      case 'reviewSessions':
        return await personalOwnerPage(ctx, userId, 'reviewSessions', paginationOpts)
      case 'calendarConnections': {
        const result = await personalOwnerPage(ctx, userId, 'calendarConnections', paginationOpts)
        return {
          ...result,
          page: result.page.map(connection => ({ _id: connection._id, _creationTime: connection._creationTime, userId: connection.userId, provider: connection.provider, timezone: connection.timezone, status: connection.status, connectedAt: connection.connectedAt, preferences: connection.preferences, learnV2ConsentVersion: connection.learnV2ConsentVersion, ...(connection.learnV2AttentionReason ? { calendarAttention: connection.learnV2AttentionReason } : {}) })),
        }
      }
      case 'calendarEvents':
        return await personalOwnerPage(ctx, userId, 'calendarEvents', paginationOpts)
      case 'audioOverviewJobs':
        return await personalOwnerPage(ctx, userId, 'audioOverviewJobs', paginationOpts)
      case 'audioOverviewSourceManifests':
        return await personalOwnerPage(ctx, userId, 'audioOverviewSourceManifests', paginationOpts)
      case 'audioOverviewSourceManifestEntries':
        return await personalOwnerPage(ctx, userId, 'audioOverviewSourceManifestEntries', paginationOpts)
      case 'audioOverviewOutlines':
        return await personalOwnerPage(ctx, userId, 'audioOverviewOutlines', paginationOpts)
      case 'audioOverviewLearningObjectives':
        return await personalOwnerPage(ctx, userId, 'audioOverviewLearningObjectives', paginationOpts)
      case 'audioOverviewOutlineSources':
        return await personalOwnerPage(ctx, userId, 'audioOverviewOutlineSources', paginationOpts)
      case 'audioOverviewClaimLedgers':
        return await personalOwnerPage(ctx, userId, 'audioOverviewClaimLedgers', paginationOpts)
      case 'audioOverviewClaims':
        return await personalOwnerPage(ctx, userId, 'audioOverviewClaims', paginationOpts)
      case 'audioOverviewClaimSources':
        return await personalOwnerPage(ctx, userId, 'audioOverviewClaimSources', paginationOpts)
      case 'audioOverviewEpisodes':
        return await ctx.db.query('audioOverviewEpisodes').withIndex('by_userId_and_status', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewScenes':
        return await personalOwnerPage(ctx, userId, 'audioOverviewScenes', paginationOpts)
      case 'audioOverviewUtterances':
        return await personalOwnerPage(ctx, userId, 'audioOverviewUtterances', paginationOpts)
      case 'audioOverviewUtteranceSources':
        return await personalOwnerPage(ctx, userId, 'audioOverviewUtteranceSources', paginationOpts)
      case 'audioOverviewUtteranceClaims':
        return await personalOwnerPage(ctx, userId, 'audioOverviewUtteranceClaims', paginationOpts)
      case 'audioOverviewAudioArtifacts':
        return await personalOwnerPage(ctx, userId, 'audioOverviewAudioArtifacts', paginationOpts)
      case 'audioOverviewSceneQualityGates':
        return await personalOwnerPage(ctx, userId, 'audioOverviewSceneQualityGates', paginationOpts)
      case 'audioOverviewAlignments':
        return await ctx.db.query('audioOverviewAlignments').withIndex('by_userId_and_status', q => q.eq('userId', userId)).paginate(paginationOpts)
      case 'audioOverviewAlignmentSegments':
        return await personalOwnerPage(ctx, userId, 'audioOverviewAlignmentSegments', paginationOpts)
      case 'audioOverviewJobTurns':
        return await personalOwnerPage(ctx, userId, 'audioOverviewJobTurns', paginationOpts)
      case 'audioOverviews': {
        const result = await personalOwnerPage(ctx, userId, 'audioOverviews', paginationOpts)
        return {
          ...result,
          page: result.page.map(({ shareToken: _shareToken, ...overview }) => overview),
        }
      }
      case 'audioOverviewInterjections':
        return await personalOwnerPage(ctx, userId, 'audioOverviewInterjections', paginationOpts)
      case 'audioOverviewInterjectionsV2':
        return await personalOwnerPage(ctx, userId, 'audioOverviewInterjectionsV2', paginationOpts)
      case 'audioOverviewInterjectionUtterances':
        return await personalOwnerPage(ctx, userId, 'audioOverviewInterjectionUtterances', paginationOpts)
      case 'audioOverviewInterjectionSources':
        return await personalOwnerPage(ctx, userId, 'audioOverviewInterjectionSources', paginationOpts)
      case 'learningThreadArtifacts': {
        const result = await personalOwnerPage(ctx, userId, 'learningThreadArtifacts', paginationOpts)
        return { ...result, page: result.page.map(({ r2ObjectKey: _r2ObjectKey, ...artifact }) => artifact.status === 'deleted'
          ? { ...artifact, title: '[deleted]', summary: '' }
          : artifact) }
      }
      case 'learningThreadContributions': {
        const result = await personalOwnerPage(ctx, userId, 'learningThreadContributions', paginationOpts)
        return { ...result, page: result.page.map(({ provenanceKey: _key, evidenceSnapshotId: _snapshot, idempotencyKeyHash: _idempotency, requestFingerprint: _fingerprint, ...row }) => row) }
      }
      case 'learnActivityEvidenceLinks': {
        const result = await personalOwnerPage(ctx, userId, 'learnActivityEvidenceLinks', paginationOpts)
        return { ...result, page: result.page.map(({ sourceSnapshotId: _sourceSnapshotId, ...link }) => link) }
      }
      case 'learnActivityOverrides': {
        const result = await personalOwnerPage(ctx, userId, 'learnActivityOverrides', paginationOpts)
        return { ...result, page: result.page.map(({ consumedDecisionId: _decisionId, ...row }) => row) }
      }
      case 'learningThreadPreferences':
        return await personalOwnerPage(ctx, userId, 'learningThreadPreferences', paginationOpts)
      case 'learningThreadPromotionProposals':
        return await personalOwnerPage(ctx, userId, 'learningThreadPromotionProposals', paginationOpts)
      case 'learnActivityEvents': {
        const result = await personalOwnerPage(ctx, userId, 'learnActivityEvents', paginationOpts)
        return { ...result, page: result.page.map(({ dedupeKeyHash: _dedupeKeyHash, ...event }) => event) }
      }
      case 'learnAdaptiveExperimentAssignments': {
        const result = await personalOwnerPage(ctx, userId, 'learnAdaptiveExperimentAssignments', paginationOpts)
        return { ...result, page: result.page.map(({ planId: _planId, ...assignment }) => assignment) }
      }
      case 'learnActivityCommandReceipts': {
        const result = await personalOwnerPage(ctx, userId, 'learnActivityCommandReceipts', paginationOpts)
        return {
          ...result,
          page: result.page.map(({ idempotencyKeyHash: _keyHash, requestFingerprint: _fingerprint, resultReference: _result, errorReference: _error, ...row }) => row),
        }
      }
      case 'learnAdaptiveThreadDeletionJobs':
        return await personalOwnerPage(ctx, userId, 'learnAdaptiveThreadDeletionJobs', paginationOpts)
      // Retention-class redaction deliberately keeps protected evidence,
      // provider identifiers, quota details, and job internals out of export.
      case 'learningVoids': return await personalOwnerPage(ctx, userId, 'learningVoids', paginationOpts)
      case 'learnBlueprints': return await personalOwnerPage(ctx, userId, 'learnBlueprints', paginationOpts)
      case 'learnBlueprintRevisions': { const result = await personalOwnerPage(ctx, userId, 'learnBlueprintRevisions', paginationOpts); return { ...result, page: result.page.map(({ generationInputDigest: _generationInputDigest, generationRequestId: _generationRequestId, ...row }) => row) } }
      case 'learnMilestones': return await personalOwnerPage(ctx, userId, 'learnMilestones', paginationOpts)
      case 'learnObjectives': return await personalOwnerPage(ctx, userId, 'learnObjectives', paginationOpts)
      case 'learnObjectivePrerequisites': return await personalOwnerPage(ctx, userId, 'learnObjectivePrerequisites', paginationOpts)
      case 'learnSourceIdentities': { const result = await personalOwnerPage(ctx, userId, 'learnSourceIdentities', paginationOpts); return { ...result, page: result.page.map(({ externalKey: _externalKey, canonicalUrl: _canonicalUrl, privateLocator: _privateLocator, publicLocator, folderDocumentId: _folderDocumentId, title, ...row }) => ({ ...row, ...(row.origin === 'folder_document' ? {} : { title }), ...(exportPublicLocator(publicLocator) ? { publicLocator: exportPublicLocator(publicLocator) } : {}) })) } }
      case 'learnSourceSnapshots': { const result = await personalOwnerPage(ctx, userId, 'learnSourceSnapshots', paginationOpts); return { ...result, page: result.page.map(({ sourceIdentityId: _sourceIdentityId, folderManifestId: _folderManifestId, objectKey: _objectKey, folderId: _folderId, filename: _filename, privateLocator: _privateLocator, publicLocator, ...row }) => ({ ...row, ...(exportPublicLocator(publicLocator) ? { publicLocator: exportPublicLocator(publicLocator) } : {}) })) } }
      case 'learnSourceFetchLeases': { const result = await personalOwnerPage(ctx, userId, 'learnSourceFetchLeases', paginationOpts); return { ...result, page: result.page.map(({ leaseToken: _leaseToken, requestFingerprint: _fingerprint, idempotencyKeyHash: _keyHash, ...row }) => row) } }
      case 'learnSourceFetchRateEvents': return await personalOwnerPage(ctx, userId, 'learnSourceFetchRateEvents', paginationOpts)
      case 'learnMasteryScoringRateEvents': return await personalOwnerPage(ctx, userId, 'learnMasteryScoringRateEvents', paginationOpts)
      case 'learnSourceCommandReceipts': { const result = await personalOwnerPage(ctx, userId, 'learnSourceCommandReceipts', paginationOpts); return { ...result, page: result.page.map(({ idempotencyKeyHash: _keyHash, requestFingerprint: _fingerprint, response: _response, ...row }) => row) } }
      case 'learnFolderSourceManifests': { const result = await personalOwnerPage(ctx, userId, 'learnFolderSourceManifests', paginationOpts); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, explicitDocumentIds: _explicitDocumentIds, rootFolderId: _rootFolderId, ...row }) => row) } }
      case 'learnFolderSourceManifestFolders': { const result = await personalOwnerPage(ctx, userId, 'learnFolderSourceManifestFolders', paginationOpts); return { ...result, page: result.page.map(({ folderId: _folderId, parentFolderId: _parentFolderId, name: _name, childCursor: _childCursor, documentCursor: _documentCursor, ...row }) => row) } }
      case 'learnFolderSourceManifestEntries': { const result = await personalOwnerPage(ctx, userId, 'learnFolderSourceManifestEntries', paginationOpts); return { ...result, page: result.page.map(({ documentId: _documentId, folderId: _folderId, sourceIdentityId: _sourceIdentityId, sourceSnapshotId: _sourceSnapshotId, ...row }) => row) } }
      case 'learnSourceExcerpts': { const result = await personalOwnerPage(ctx, userId, 'learnSourceExcerpts', paginationOpts); return { ...result, page: result.page.map(({ sourceSnapshotId: _sourceSnapshotId, locator: _locator, privateLocator: _privateLocator, excerpt: _excerpt, ...row }) => row) } }
      case 'learnObjectiveSources': return await personalOwnerPage(ctx, userId, 'learnObjectiveSources', paginationOpts)
      case 'learnClaimSupports': { const result = await personalOwnerPage(ctx, userId, 'learnClaimSupports', paginationOpts); return { ...result, page: result.page.map(({ sessionContentClaimId: _claimId, sourceExcerptId: _excerptId, ...row }) => row) } }
      case 'masteryRecords': return await personalOwnerPage(ctx, userId, 'masteryRecords', paginationOpts)
      case 'studyPlans': return await personalOwnerPage(ctx, userId, 'studyPlans', paginationOpts)
      case 'studyPlanRevisions': return await personalOwnerPage(ctx, userId, 'studyPlanRevisions', paginationOpts)
      case 'studySessions': return await personalOwnerPage(ctx, userId, 'studySessions', paginationOpts)
      case 'studySessionRetrievalObjectives': return await personalOwnerPage(ctx, userId, 'studySessionRetrievalObjectives', paginationOpts)
      case 'sessionContent': return await personalOwnerPage(ctx, userId, 'sessionContent', paginationOpts)
      case 'sessionContentBlocks': return await personalOwnerPage(ctx, userId, 'sessionContentBlocks', paginationOpts)
      case 'sessionContentClaims': return await personalOwnerPage(ctx, userId, 'sessionContentClaims', paginationOpts)
      case 'calendarProjections': {
        const result = await personalOwnerPage(ctx, userId, 'calendarProjections', paginationOpts)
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
        const result = await personalOwnerPage(ctx, userId, 'calendarReconciliationProposals', paginationOpts)
        return { ...result, page: result.page.map(({ calendarConnectionId: _connection, projectionId: _projection, providerUpdatedAt: _providerUpdated, ...row }) => row) }
      }
      case 'calendarWebhookReceipts': {
        const result = await personalOwnerPage(ctx, userId, 'calendarWebhookReceipts', paginationOpts)
        return { ...result, page: result.page.map(row => ({ _id: row._id, _creationTime: row._creationTime, userId: row.userId, receivedAt: row.receivedAt })) }
      }
      case 'calendarWatchChannels': {
        const result = await personalOwnerPage(ctx, userId, 'calendarWatchChannels', paginationOpts)
        return { ...result, page: result.page.map(row => ({ _id: row._id, _creationTime: row._creationTime, userId: row.userId, status: row.status, expiresAt: row.expiresAt, createdAt: row.createdAt, updatedAt: row.updatedAt })) }
      }
      case 'reminderPolicies': return await personalOwnerPage(ctx, userId, 'reminderPolicies', paginationOpts)
      case 'searchQuotaBuckets': {
        const result = await personalOwnerPage(ctx, userId, 'searchQuotaBuckets', paginationOpts)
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
        const result = await personalOwnerPage(ctx, userId, 'searchReservations', paginationOpts)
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
      case 'learnJobs': { const result = await personalOwnerPage(ctx, userId, 'learnJobs', paginationOpts); return { ...result, page: result.page.map(({ scoringBinding: _scoringBinding, idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, inputDigest: _inputDigest, candidateDigest: _candidateDigest, providerRequestDigest: _providerRequestDigest, expectedVoidRevision: _expectedVoidRevision, expectedBlueprintRecordRevision: _expectedBlueprintRecordRevision, providerResponseId: _providerResponseId, providerAdmissionCountedAttempt: _providerAdmissionCountedAttempt, providerBudgetDeniedAttempt: _providerBudgetDeniedAttempt, adaptiveThreadId: _adaptiveThreadId, adaptiveActivityId: _adaptiveActivityId, leaseToken: _leaseToken, leaseExpiresAt: _leaseExpiresAt, checkpoint: _checkpoint, terminalReason: _terminalReason, ...row }) => row) } }
      case 'learnLifecycleReceipts': { const result = await personalOwnerPage(ctx, userId, 'learnLifecycleReceipts', paginationOpts); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, ...row }) => row) } }
      case 'learnPlanCommandReceipts': { const result = await personalOwnerPage(ctx, userId, 'learnPlanCommandReceipts', paginationOpts); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, response: _response, ...row }) => row) } }
      case 'learnPlanAuditEvents': return await personalOwnerPage(ctx, userId, 'learnPlanAuditEvents', paginationOpts)
    }
    })()
    if (!result) throw new Error('Export unavailable')
    const page = []
    const returnedRows: (typeof result.page)[number][] = result.page
    const rows = boundary ? await outsidePilotSpace(boundary, args.collection, returnedRows, false, userId) : returnedRows
    for (const row of rows) page.push(await exportTeachingCopy(ctx, userId, args.collection, row))
    return { ...result, page }
  },
})

export const getAttemptAnswersPage = pilotQuery({
  args: {
    attemptId: v.id('quizAttempts'),
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const attempt = await ctx.db.get('quizAttempts', args.attemptId)
    if (!attempt || attempt.userId !== userId) return null
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId, { includeScope: true })
    await assertPilotGenerationAllowed(ctx, [{ table: 'quizzes', id: attempt.quizId }], userId)

    return await ctx.db
      .query('attemptAnswers')
      .withIndex('by_attemptId', q => q.eq('attemptId', args.attemptId))
      .paginate(boundedPaginationOpts(args.paginationOpts))
  },
})

export const getCourseSourceDocsPage = pilotQuery({
  args: {
    courseId: v.id('courses'),
    paginationOpts: paginationOptsValidator,
    authorizationId: v.optional(v.id('learnAssessmentExposures')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const course = await ctx.db.get('courses', args.courseId)
    if (!course || course.userId !== userId) return null
    assertStoredOrdinaryScope(course)
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId)

    return await ctx.db
      .query('courseSourceDocs')
      .withIndex('by_courseId', q => q.eq('courseId', args.courseId))
      .paginate(boundedPaginationOpts(args.paginationOpts))
  },
})

export const getDocumentDownloadUrl = pilotQuery({
  args: { documentId: v.id('documents'), authorizationId: v.optional(v.id('learnAssessmentExposures')) },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const doc = await ctx.db.get('documents', args.documentId)
    if (!doc || doc.userId !== userId) return null
    assertStoredOrdinaryScope(doc)
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId, { documentId: doc._id })
    const folder = await ctx.db.get(doc.folderId)
    if (doc.status !== 'success' || !folder || folder.userId !== userId) return null
    assertStoredOrdinaryScope(folder)

    const url = doc.fileId ? await ctx.storage.getUrl(doc.fileId) : null
    return { url, filename: doc.filename }
  },
})
