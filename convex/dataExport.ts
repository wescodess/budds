import { readLearnSessionFromOriginal } from './lib/learnV2SessionStates'
import { paginationOptsValidator, type PaginationResult } from 'convex/server'
import { v } from 'convex/values'
import { isLearnMeasurementCollection, LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { isLearnPhaseECollection } from '../shared/learn-phase-e-capabilities'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import { isLearnM3HarnessCollection } from '../shared/learn-m3-capabilities'
import { isLearnM3BillingCollection } from '../shared/learn-m3-billing-capabilities'
import { exportMeasurementPage, exportResponseReceiptPage } from './lib/learnV2MeasurementExport'
import { exportPhaseEPage } from './lib/learnPhaseEExport'
import { hasOpenAssessmentTest, isFolderlessSourceWithdrawn, projectPhaseGReservationForOwnerExport } from './learnPhaseGSearch'
import { isSnapshotWithdrawnForExport } from './lib/learnPhaseGSourceAuthority'
import { projectFolderlessSourceForOwnerExport, projectFolderlessVoidForOwnerExport } from './learnPhaseGEmptyKb'
import {
  projectMisconceptionResolutionForOwnerExport,
  projectSessionWorkingStateForOwnerExport,
  projectSubjectPortfolioProfileForOwnerExport,
  projectWeeklyAvailabilityProfileForOwnerExport,
} from './learnM2DailyLoop'
import {
  isTutorTurnSourceWithdrawnInTx,
  projectSessionTutorTurnForOwnerExport,
} from './learnM2Tutor'
import { isMultimodalRowSourceWithdrawnForExportInTx, projectLearnM4MultimodalRowForOwnerExport } from './learnM4MultimodalStudio'
import { isPhaseFRowSourceWithdrawnForExportInTx, projectLearnM4PhaseFRowForOwnerExport } from './learnM4PhaseFPlanner'
import { isCapstoneRowSourceWithdrawnForExportInTx, projectLearnM5CapstoneRowForOwnerExport } from './learnM5Capstones'
import { isCreatorTrackRowSourceWithdrawnForExportInTx, projectLearnM5CreatorTrackRowForOwnerExport } from './learnM5CreatorTracks'
import { pilotMutation, pilotQuery } from './lib/pilotSpaceFunctions'
import { authorizePersonalExportPage, requirePersonalExportAuthorization, PERSONAL_METADATA, exportPersonalResponse, exportPersonalResponseBody, exportPersonalSourceExcerpt, exportPersonalSourceSnapshot, exportLegacyAttempt, exportActivity, exportThread, exportDecision } from './lib/learnV2PersonalExport'
import { personalExportResponseContext, privateFields } from './lib/learnV2ResponsePrivacy'
import { requireAuth } from './lib/auth'
import { createLiveFolderChecker, filterLiveFolders, getLiveFolder } from './lib/folderAncestry'
import { createResponsePrivacyReadContext } from './lib/learnV2PrivacyReadContext'
import { M2_DAILY_LOOP_EXPORT_FLAGS, M4_MULTIMODAL_EXPORT_FLAGS, M4_PHASE_F_EXPORT_FLAGS, M5_CAPSTONE_EXPORT_FLAGS, M5_CREATOR_TRACK_EXPORT_FLAGS, PERSONAL_EXPORT_COLLECTIONS, PHASE_E_EXPORT_FLAGS, PHASE_G_EXPORT_FLAGS, PHASE_G_FOLDERLESS_EXPORT_FLAGS, PILOT_EXPORT_FLAGS, PROGRESSION_EXPORT_FLAGS, TEACHING_BRIEF_EXPORT_FLAGS, type PersonalExportCollection } from './lib/learnV2PersonalExportCollections'
import { personalOwnerPage, personalResponsePage, usesOrdinaryExportPartition } from './lib/learnV2PersonalExportPage'
import { exportTeachingCopy } from './lib/learnV2TeachingExport'
import { publicTask } from './lib/publicTask'
import { exportRetainedMessage } from './lib/learnV2ReplayAccess'
import { assertStoredOrdinaryScope, personalArchiveRows, type PersonalArchiveAuthority } from './lib/learnV2PilotBoundary'
import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'

// A single Convex document can approach 1 MiB. Keep pages comfortably below
// the 16 MiB transaction and return-value ceilings even at the per-row limit.
const MAX_EXPORT_PAGE_SIZE = 8

// M3 credential, OAuth token, PKCE verifier/transaction, approval, receipt,
// OAuth client, harness preference, and billing tables are strictly excluded
// from learner data exports (zero secret/ciphertext/token/digest/provider-ID
// material may ever be exported).
const exportCollectionValidator = v.union(
  ...PERSONAL_EXPORT_COLLECTIONS
    .filter(table => !isLearnM3HarnessCollection(table)
      && !isLearnM3BillingCollection(table)
      && (HAS_PHASE_G_CAPABILITIES || !Object.hasOwn(PHASE_G_EXPORT_FLAGS, table)))
    .map(table => v.literal(table)),
)

function boundedPaginationOpts(paginationOpts: { numItems: number, cursor: string | null }) {
  return {
    cursor: paginationOpts.cursor,
    numItems: Math.min(MAX_EXPORT_PAGE_SIZE, Math.max(1, Math.floor(paginationOpts.numItems))),
  }
}

async function exportOwnedPage<T extends PaginationResult<{ _id: string, userId?: unknown }>>(ctx: QueryCtx, userId: string,
  collection: PersonalExportCollection, result: T, ordinaryPartition = false, authority?: PersonalArchiveAuthority): Promise<T> {
  return { ...result, page: await personalArchiveRows(ctx, userId, collection, result.page, ordinaryPartition, authority) }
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

async function isSourceExcerptWithdrawnForExport(
  ctx: QueryCtx,
  userId: string,
  excerpt: Doc<'learnSourceExcerpts'>,
): Promise<boolean> {
  if (excerpt.rightsStatus !== 'permitted') return false
  if (!HAS_PHASE_G_CAPABILITIES && excerpt.publicRightsTracked !== true) return false
  const hasWebLocator = Boolean(excerpt.privateLocator?.startsWith('https:'))
    || (excerpt.locator.startsWith('https:') && excerpt.trustClassification === 'untrusted_source_data')
  if (!hasWebLocator) return false
  const snapshot = await ctx.db.get(excerpt.sourceSnapshotId)
  if (!snapshot || snapshot.userId !== userId) return false
  return await isSnapshotWithdrawnForExport(ctx, snapshot)
}

async function hasActiveFolderDeletion(ctx: QueryCtx, userId: string): Promise<boolean> {
  const job = await ctx.db
    .query('folderDeletionJobs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  return job !== null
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
    const progressionCollections = (Object.keys(PROGRESSION_EXPORT_FLAGS) as (keyof typeof PROGRESSION_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[PROGRESSION_EXPORT_FLAGS[collection]] === true)
    const teachingBriefCollections = (Object.keys(TEACHING_BRIEF_EXPORT_FLAGS) as (keyof typeof TEACHING_BRIEF_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[TEACHING_BRIEF_EXPORT_FLAGS[collection]] === true)
    const phaseECollections = (Object.keys(PHASE_E_EXPORT_FLAGS) as (keyof typeof PHASE_E_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[PHASE_E_EXPORT_FLAGS[collection]] === true)
    const phaseGCollections = [
      ...(HAS_PHASE_G_CAPABILITIES
        ? (Object.keys(PHASE_G_EXPORT_FLAGS) as (keyof typeof PHASE_G_EXPORT_FLAGS)[])
            .filter(collection => userRow?.[PHASE_G_EXPORT_FLAGS[collection]] === true)
        : []),
      ...(Object.keys(PHASE_G_FOLDERLESS_EXPORT_FLAGS) as (keyof typeof PHASE_G_FOLDERLESS_EXPORT_FLAGS)[])
        .filter(collection => userRow?.[PHASE_G_FOLDERLESS_EXPORT_FLAGS[collection]] === true),
    ]
    const m2DailyLoopCollections = (Object.keys(M2_DAILY_LOOP_EXPORT_FLAGS) as (keyof typeof M2_DAILY_LOOP_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[M2_DAILY_LOOP_EXPORT_FLAGS[collection]] === true)
    const m4MultimodalCollections = (Object.keys(M4_MULTIMODAL_EXPORT_FLAGS) as (keyof typeof M4_MULTIMODAL_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[M4_MULTIMODAL_EXPORT_FLAGS[collection]] === true)
    const m4PhaseFCollections = (Object.keys(M4_PHASE_F_EXPORT_FLAGS) as (keyof typeof M4_PHASE_F_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[M4_PHASE_F_EXPORT_FLAGS[collection]] === true)
    const m5CapstoneCollections = (Object.keys(M5_CAPSTONE_EXPORT_FLAGS) as (keyof typeof M5_CAPSTONE_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[M5_CAPSTONE_EXPORT_FLAGS[collection]] === true)
    const m5CreatorTrackCollections = (Object.keys(M5_CREATOR_TRACK_EXPORT_FLAGS) as (keyof typeof M5_CREATOR_TRACK_EXPORT_FLAGS)[])
      .filter(collection => userRow?.[M5_CREATOR_TRACK_EXPORT_FLAGS[collection]] === true)

    return {
      userId,
      ...(pilotCollections.length ? { pilotCollections } : {}),
      ...(progressionCollections.length ? { progressionCollections } : {}),
      ...(teachingBriefCollections.length ? { teachingBriefCollections } : {}),
      ...(phaseECollections.length ? { phaseECollections } : {}),
      ...(phaseGCollections.length ? { phaseGCollections } : {}),
      ...(m2DailyLoopCollections.length ? { m2DailyLoopCollections } : {}),
      ...(m4MultimodalCollections.length ? { m4MultimodalCollections } : {}),
      ...(m4PhaseFCollections.length ? { m4PhaseFCollections } : {}),
      ...(m5CapstoneCollections.length ? { m5CapstoneCollections } : {}),
      ...(m5CreatorTrackCollections.length ? { m5CreatorTrackCollections } : {}),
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
    await requirePersonalExportAuthorization(readCtx, userId, args.authorizationId)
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
    ctx = createResponsePrivacyReadContext(personalExportResponseContext(ctx, userId), userId).ctx
    const paginationOpts = boundedPaginationOpts(args.paginationOpts)
    const authority = await requirePersonalExportAuthorization(ctx, userId, args.authorizationId)
    const partitioned = usesOrdinaryExportPartition(args.collection, paginationOpts.cursor, authority.pilotPartition)
    const ordinaryPage = async <Collection extends Parameters<typeof personalOwnerPage>[2]>(collection: Collection) =>
      await exportOwnedPage(ctx, userId, collection, await personalOwnerPage(ctx, userId, collection, paginationOpts, authority.pilotPartition), partitioned, authority)

    if (args.collection === 'masteryAttempts') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportLegacyAttempt(ctx, userId, row), authority.pilotPartition, args.authorizationId)
    if (args.collection === 'learningThreadActivities') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportActivity(ctx, userId, row), authority.pilotPartition, args.authorizationId)
    if (args.collection === 'learnResponses') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportPersonalResponse(ctx, userId, row), authority.pilotPartition, args.authorizationId)
    if (args.collection === 'learnResponseBodies') return await personalResponsePage(ctx, userId, args.collection, paginationOpts, row => exportPersonalResponseBody(ctx, userId, row), authority.pilotPartition, args.authorizationId)
    // Keep older ZIP handlers working during rollout without caching expiring rejections.
    if (args.collection === 'learnResponseCommandReceipts') return await exportResponseReceiptPage(ctx, userId, paginationOpts)
    if (isLearnMeasurementCollection(args.collection)) {
      const result = await exportMeasurementPage(ctx, userId, args.collection, paginationOpts, authority.pilotPartition)
      if (args.collection === 'learnAssessmentExposures') result.page = result.page.filter(row => row.assessmentOpportunityId !== undefined || row.policyVersion !== 'learn-v2.personal-export.v1')
      return result
    }
    if (isLearnPhaseECollection(args.collection)) {
      return await exportPhaseEPage(ctx, userId, args.collection, paginationOpts, authority)
    }
    if (args.collection === 'phaseGSearchReservations') {
      if (!HAS_PHASE_G_CAPABILITIES) {
        return { page: [], isDone: true, continueCursor: '' }
      }
      const userRow = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
        .unique()
      if (userRow?.hasPhaseGSearchRecords !== true) {
        return { page: [], isDone: true, continueCursor: '' }
      }
      const page = await ordinaryPage('phaseGSearchReservations')
      return { ...page, page: page.page.map(projectPhaseGReservationForOwnerExport) }
    }
    if (args.collection === 'phaseGFolderlessVoids') {
      const page = await ordinaryPage('phaseGFolderlessVoids')
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return { ...page, page: page.page.map(row => projectFolderlessVoidForOwnerExport(row, { openAssessmentActive })) }
    }
    if (args.collection === 'phaseGFolderlessSources') {
      const page = await ordinaryPage('phaseGFolderlessSources')
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return {
        ...page,
        page: await Promise.all(page.page.map(async row => projectFolderlessSourceForOwnerExport(row, {
          openAssessmentActive,
          canonicallyWithdrawn: await isFolderlessSourceWithdrawn(ctx, row),
        }))),
      }
    }
    if (args.collection === 'learnSessionTutorTurns') {
      const page = await ordinaryPage('learnSessionTutorTurns')
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      const withdrawnCache = new Map<string, boolean>()
      return {
        ...page,
        page: await Promise.all(page.page.map(async row => projectSessionTutorTurnForOwnerExport(row, {
          openAssessmentActive,
          sourceWithdrawn: await isTutorTurnSourceWithdrawnInTx(ctx, userId, row, withdrawnCache),
        }))),
      }
    }
    if (args.collection === 'learnSessionWorkingState') {
      const page = await ordinaryPage('learnSessionWorkingState')
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return { ...page, page: page.page.map(row => projectSessionWorkingStateForOwnerExport(row, { openAssessmentActive })) }
    }
    if (args.collection === 'learnSubjectPortfolioProfiles') {
      const page = await ordinaryPage('learnSubjectPortfolioProfiles')
      return { ...page, page: page.page.map(projectSubjectPortfolioProfileForOwnerExport) }
    }
    if (args.collection === 'learnWeeklyAvailabilityProfiles') {
      const page = await ordinaryPage('learnWeeklyAvailabilityProfiles')
      return { ...page, page: page.page.map(projectWeeklyAvailabilityProfileForOwnerExport) }
    }
    if (args.collection === 'learnMisconceptionResolutions') {
      const page = await ordinaryPage('learnMisconceptionResolutions')
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return { ...page, page: page.page.map(row => projectMisconceptionResolutionForOwnerExport(row, { openAssessmentActive })) }
    }
    if (args.collection === 'learnM4MultimodalArtifacts' || args.collection === 'learnM4MaintenanceDrillStates' || args.collection === 'learnM4ConceptLabCache') {
      const collection = args.collection
      const page = await ordinaryPage(collection)
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return {
        ...page,
        page: await Promise.all(page.page.map(async row => projectLearnM4MultimodalRowForOwnerExport(collection, row, {
          openAssessmentActive,
          sourceWithdrawn: await isMultimodalRowSourceWithdrawnForExportInTx(
            ctx,
            userId,
            collection,
            row,
          ),
        }))),
      }
    }
    if (args.collection === 'learnM4PhaseFNextMoveDecisions' || args.collection === 'learnM4PhaseFMilestoneAssignments' || args.collection === 'learnM4PhaseFDeliveredExposures') {
      const collection = args.collection
      const page = await ordinaryPage(collection)
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return {
        ...page,
        page: await Promise.all(page.page.map(async row => projectLearnM4PhaseFRowForOwnerExport(collection, row, {
          openAssessmentActive,
          sourceWithdrawn: await isPhaseFRowSourceWithdrawnForExportInTx(ctx, userId, collection, row),
        }))),
      }
    }
    if (args.collection === 'learnM5CapstoneArtifacts' || args.collection === 'learnM5CapstoneLocalReceipts' || args.collection === 'learnM5CapstoneAwards' || args.collection === 'learnM5CompetenceLinks') {
      const collection = args.collection
      const page = await ordinaryPage(collection)
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return {
        ...page,
        page: await Promise.all(page.page.map(async row => projectLearnM5CapstoneRowForOwnerExport(collection, row, {
          openAssessmentActive,
          sourceWithdrawn: await isCapstoneRowSourceWithdrawnForExportInTx(ctx, userId, collection, row),
        }))),
      }
    }
    if (
      args.collection === 'learnM5CreatorTrackDrafts'
      || args.collection === 'learnM5CreatorTrackEnrollments'
      || args.collection === 'learnM5CreatorTrackProducts'
      || args.collection === 'learnM5CreatorTrackEntitlements'
      || args.collection === 'learnM5CreatorTrackSettlements'
    ) {
      const collection = args.collection
      const userRow = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
        .unique()
      if (userRow?.hasM5CreatorTrackRecords !== true) {
        return { page: [], isDone: true, continueCursor: '' }
      }
      const page = await ordinaryPage(collection)
      if (page.page.length === 0) return { ...page, page: [] }
      const openAssessmentActive = await hasOpenAssessmentTest(ctx, userId, Date.now())
      return {
        ...page,
        page: await Promise.all(page.page.map(async row => projectLearnM5CreatorTrackRowForOwnerExport(collection, row, {
          openAssessmentActive,
          sourceWithdrawn: await isCreatorTrackRowSourceWithdrawnForExportInTx(ctx, userId, collection, row),
        }))),
      }
    }
    if (args.collection === 'messages') {
      const page = await ordinaryPage('messages')
      return { ...page, page: await Promise.all(page.page.map(row => exportRetainedMessage(ctx, userId, row))) }
    }
    if (args.collection === 'tasks') {
      const result = await ordinaryPage('tasks')
      return LEARN_MEASUREMENT_CAPABILITIES.responses
        ? { ...result, page: result.page.map(row => ({ ...publicTask(ctx, row), evidenceStatus: 'evidence_unavailable' as const })) }
        : result
    }
    if (args.collection === 'learningThreads') {
      const result = await ordinaryPage('learningThreads')
      return { ...result, page: result.page.map(exportThread) }
    }
    if (args.collection === 'learnActivityDecisions') {
      const result = await ordinaryPage('learnActivityDecisions')
      return { ...result, page: result.page.map(exportDecision) }
    }
    if (args.collection === 'studySessions') {
      const result = await ordinaryPage('studySessions')
      const rows = await Promise.all(result.page.map(row => readLearnSessionFromOriginal(ctx, row)))
      return { ...result, page: rows.flatMap(row => row?.userId === userId ? [privateFields(row, PERSONAL_METADATA.studySessions)] : []) }
    }
    if (args.collection in PERSONAL_METADATA) {
      const collection = args.collection as keyof typeof PERSONAL_METADATA
      const result = await ordinaryPage(collection)
      let rows = result.page
      if (collection === 'learningVoids' && await hasActiveFolderDeletion(ctx, userId)) {
        const liveFolders = createLiveFolderChecker(ctx, userId)
        const liveRows = []
        for (const row of rows) {
          if ('folderId' in row && row.folderId && await liveFolders.isFolderIdLive(row.folderId)) liveRows.push(row)
        }
        rows = liveRows
      }
      if (collection === 'learnSourceSnapshots') {
        return {
          ...result,
          page: await Promise.all(rows.map(async (row) => {
            const snapshot = row as Doc<'learnSourceSnapshots'>
            const withdrawn = await isSnapshotWithdrawnForExport(ctx, snapshot)
            return exportPersonalSourceSnapshot(snapshot, withdrawn)
          })),
        }
      }
      if (collection === 'learnSourceExcerpts') {
        return {
          ...result,
          page: await Promise.all(rows.map(async (row) => {
            const excerpt = row as Doc<'learnSourceExcerpts'>
            const withdrawn = await isSourceExcerptWithdrawnForExport(ctx, userId, excerpt)
            return exportPersonalSourceExcerpt(excerpt, withdrawn)
          })),
        }
      }
      return { ...result, page: rows.map(row => ({ ...privateFields(row, PERSONAL_METADATA[collection]),
        ...(collection === 'learningThreadArtifacts' && 'status' in row && row.status === 'deleted' ? { title: '[deleted]', summary: '' } : {}) })) }
    }

    const result = await (async () => {
    switch (args.collection) {
      case 'folders': {
        const page = await ordinaryPage('folders')
        return { ...page, page: await filterLiveFolders(ctx, userId, page.page) }
      }
      case 'documents': {
        const page = await ordinaryPage('documents')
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
        return await ordinaryPage('conversations')
      case 'quizzes':
        return await ordinaryPage('quizzes')
      case 'quizQuestions':
        return await ordinaryPage('quizQuestions')
      case 'quizAttempts':
        return await ordinaryPage('quizAttempts')
      case 'quizAnswerAssessments':
        return await exportOwnedPage(ctx, userId, 'quizAnswerAssessments', await ctx.db.query('quizAnswerAssessments').withIndex('by_userId_and_attemptId', q => q.eq('userId', userId)).paginate(paginationOpts))
      case 'flashcardSets':
        return await ordinaryPage('flashcardSets')
      case 'flashcards':
        return await ordinaryPage('flashcards')
      case 'flashcardRooms':
        return await ordinaryPage('flashcardRooms')
      case 'flashcardRoomCards':
        return await ordinaryPage('flashcardRoomCards')
      case 'flashcardRoomVersions':
        return await ordinaryPage('flashcardRoomVersions')
      case 'flashcardVersionCards':
        return await ordinaryPage('flashcardVersionCards')
      case 'courses':
        return await ordinaryPage('courses')
      case 'courseSections':
        return await ordinaryPage('courseSections')
      case 'learnProfile':
        return await ordinaryPage('learnProfile')
      case 'reviewItems':
        return await ordinaryPage('reviewItems')
      case 'reviewSessions':
        return await ordinaryPage('reviewSessions')
      case 'calendarConnections': {
        const result = await ordinaryPage('calendarConnections')
        return {
          ...result,
          page: result.page.map(connection => ({ _id: connection._id, _creationTime: connection._creationTime, userId: connection.userId, provider: connection.provider, timezone: connection.timezone, status: connection.status, connectedAt: connection.connectedAt, preferences: connection.preferences, learnV2ConsentVersion: connection.learnV2ConsentVersion, ...(connection.learnV2AttentionReason ? { calendarAttention: connection.learnV2AttentionReason } : {}) })),
        }
      }
      case 'calendarEvents':
        return await ordinaryPage('calendarEvents')
      case 'audioOverviewJobs':
        return await ordinaryPage('audioOverviewJobs')
      case 'audioOverviewSourceManifests':
        return await ordinaryPage('audioOverviewSourceManifests')
      case 'audioOverviewSourceManifestEntries':
        return await ordinaryPage('audioOverviewSourceManifestEntries')
      case 'audioOverviewOutlines':
        return await ordinaryPage('audioOverviewOutlines')
      case 'audioOverviewLearningObjectives':
        return await ordinaryPage('audioOverviewLearningObjectives')
      case 'audioOverviewOutlineSources':
        return await ordinaryPage('audioOverviewOutlineSources')
      case 'audioOverviewClaimLedgers':
        return await ordinaryPage('audioOverviewClaimLedgers')
      case 'audioOverviewClaims':
        return await ordinaryPage('audioOverviewClaims')
      case 'audioOverviewClaimSources':
        return await ordinaryPage('audioOverviewClaimSources')
      case 'audioOverviewEpisodes':
        return await exportOwnedPage(ctx, userId, 'audioOverviewEpisodes', await ctx.db.query('audioOverviewEpisodes').withIndex('by_userId_and_status', q => q.eq('userId', userId)).paginate(paginationOpts))
      case 'audioOverviewScenes':
        return await ordinaryPage('audioOverviewScenes')
      case 'audioOverviewUtterances':
        return await ordinaryPage('audioOverviewUtterances')
      case 'audioOverviewUtteranceSources':
        return await ordinaryPage('audioOverviewUtteranceSources')
      case 'audioOverviewUtteranceClaims':
        return await ordinaryPage('audioOverviewUtteranceClaims')
      case 'audioOverviewAudioArtifacts':
        return await ordinaryPage('audioOverviewAudioArtifacts')
      case 'audioOverviewSceneQualityGates':
        return await ordinaryPage('audioOverviewSceneQualityGates')
      case 'audioOverviewAlignments':
        return await exportOwnedPage(ctx, userId, 'audioOverviewAlignments', await ctx.db.query('audioOverviewAlignments').withIndex('by_userId_and_status', q => q.eq('userId', userId)).paginate(paginationOpts))
      case 'audioOverviewAlignmentSegments':
        return await ordinaryPage('audioOverviewAlignmentSegments')
      case 'audioOverviewJobTurns':
        return await ordinaryPage('audioOverviewJobTurns')
      case 'audioOverviews': {
        const result = await ordinaryPage('audioOverviews')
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
        return await ordinaryPage('audioOverviewInterjections')
      case 'audioOverviewInterjectionsV2':
        return await ordinaryPage('audioOverviewInterjectionsV2')
      case 'audioOverviewInterjectionUtterances':
        return await ordinaryPage('audioOverviewInterjectionUtterances')
      case 'audioOverviewInterjectionSources':
        return await ordinaryPage('audioOverviewInterjectionSources')
      case 'learningThreadArtifacts': {
        const result = await ordinaryPage('learningThreadArtifacts')
        return { ...result, page: result.page.map(({ r2ObjectKey: _r2ObjectKey, ...artifact }) => artifact.status === 'deleted'
          ? { ...artifact, title: '[deleted]', summary: '' }
          : artifact) }
      }
      case 'learningThreadContributions': {
        const result = await ordinaryPage('learningThreadContributions')
        return { ...result, page: result.page.map(({ provenanceKey: _key, evidenceSnapshotId: _snapshot, idempotencyKeyHash: _idempotency, requestFingerprint: _fingerprint, ...row }) => row) }
      }
      case 'learnActivityEvidenceLinks': {
        const result = await ordinaryPage('learnActivityEvidenceLinks')
        return { ...result, page: result.page.map(({ sourceSnapshotId: _sourceSnapshotId, ...link }) => link) }
      }
      case 'learnActivityOverrides': {
        const result = await ordinaryPage('learnActivityOverrides')
        return { ...result, page: result.page.map(({ consumedDecisionId: _decisionId, ...row }) => row) }
      }
      case 'learningThreadPreferences': {
        const result = await ordinaryPage('learningThreadPreferences')
        return { ...result, page: result.page.map(({ hasLearnerBriefDependencies: _briefDeps, ...row }) => row) }
      }
      case 'learningThreadPromotionProposals':
        return await ordinaryPage('learningThreadPromotionProposals')
      case 'learnActivityEvents': {
        const result = await ordinaryPage('learnActivityEvents')
        return { ...result, page: result.page.map(({ dedupeKeyHash: _dedupeKeyHash, ...event }) => event) }
      }
      case 'learnAdaptiveExperimentAssignments': {
        const result = await ordinaryPage('learnAdaptiveExperimentAssignments')
        return { ...result, page: result.page.map(({ planId: _planId, ...assignment }) => assignment) }
      }
      case 'learnActivityCommandReceipts': {
        const result = await ordinaryPage('learnActivityCommandReceipts')
        return {
          ...result,
          page: result.page.map(({ idempotencyKeyHash: _keyHash, requestFingerprint: _fingerprint, resultReference: _result, errorReference: _error, teachingExecutionRef: _teachingExecutionRef, ...row }) => row),
        }
      }
      case 'learnAdaptiveThreadDeletionJobs':
        return await ordinaryPage('learnAdaptiveThreadDeletionJobs')
      // Retention-class redaction deliberately keeps protected evidence,
      // provider identifiers, quota details, and job internals out of export.
      case 'learningVoids': {
        const result = await ordinaryPage('learningVoids')
        const sanitized = result.page.map(({ hasWorkPlanPins: _pinned, phaseGDownstreamAuditPending: _phaseGDownstreamAuditPending, ...row }) => row)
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
      case 'learnBlueprints': return await ordinaryPage('learnBlueprints')
      case 'learnBlueprintRevisions': { const result = await ordinaryPage('learnBlueprintRevisions'); return { ...result, page: result.page.map(({ generationInputDigest: _generationInputDigest, generationRequestId: _generationRequestId, ...row }) => row) } }
      case 'learnMilestones': return await ordinaryPage('learnMilestones')
      case 'learnObjectives': return await ordinaryPage('learnObjectives')
      case 'learnObjectivePrerequisites': return await ordinaryPage('learnObjectivePrerequisites')
      case 'learnSourceIdentities': { const result = await ordinaryPage('learnSourceIdentities'); return { ...result, page: result.page.map(({ externalKey: _externalKey, canonicalUrl: _canonicalUrl, privateLocator: _privateLocator, publicLocator, folderDocumentId: _folderDocumentId, title, ...row }) => ({ ...row, ...(row.origin === 'folder_document' ? {} : { title }), ...(exportPublicLocator(publicLocator) ? { publicLocator: exportPublicLocator(publicLocator) } : {}) })) } }
      case 'learnSourceFetchLeases': { const result = await ordinaryPage('learnSourceFetchLeases'); return { ...result, page: result.page.map(({ leaseToken: _leaseToken, requestFingerprint: _fingerprint, idempotencyKeyHash: _keyHash, observationVersion: _observationVersion, withdrawalRecordedAt: _withdrawalRecordedAt, permitBridge: _permitBridge, ...row }) => row) } }
      case 'learnSourceFetchRateEvents': return await ordinaryPage('learnSourceFetchRateEvents')
      case 'learnMasteryScoringRateEvents': return await ordinaryPage('learnMasteryScoringRateEvents')
      case 'learnSourceCommandReceipts': { const result = await ordinaryPage('learnSourceCommandReceipts'); return { ...result, page: result.page.map(({ idempotencyKeyHash: _keyHash, requestFingerprint: _fingerprint, response: _response, ...row }) => row) } }
      case 'learnFolderSourceManifests': { const result = await ordinaryPage('learnFolderSourceManifests'); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, explicitDocumentIds: _explicitDocumentIds, rootFolderId: _rootFolderId, ...row }) => row) } }
      case 'learnFolderSourceManifestFolders': { const result = await ordinaryPage('learnFolderSourceManifestFolders'); return { ...result, page: result.page.map(({ folderId: _folderId, parentFolderId: _parentFolderId, name: _name, childCursor: _childCursor, documentCursor: _documentCursor, ...row }) => row) } }
      case 'learnFolderSourceManifestEntries': { const result = await ordinaryPage('learnFolderSourceManifestEntries'); return { ...result, page: result.page.map(({ documentId: _documentId, folderId: _folderId, sourceIdentityId: _sourceIdentityId, sourceSnapshotId: _sourceSnapshotId, ...row }) => row) } }
      case 'learnObjectiveSources': return await ordinaryPage('learnObjectiveSources')
      case 'learnClaimSupports': { const result = await ordinaryPage('learnClaimSupports'); return { ...result, page: result.page.map(({ sessionContentClaimId: _claimId, sourceExcerptId: _excerptId, ...row }) => row) } }
      case 'masteryRecords': {
        const result = await ordinaryPage('masteryRecords')
        return {
          ...result,
          page: result.page.map(({
            remedialCause: _remedialCause,
            priorInstructionPin: _priorInstructionPin,
            readinessAttemptId: _readinessAttemptId,
            ...row
          }) => row),
        }
      }
      case 'studyPlans': {
        const result = await ordinaryPage('studyPlans')
        return { ...result, page: result.page.map(({ hasCarriedApplications: _carried, hasWorkPlanPins: _pinned,
          legacyCarriesConverted: _converted, legacyCarryConversion: _conversion, teachingExecutionRef: _teachingExecutionRef, ...plan }) => plan) }
      }
      case 'studyPlanRevisions': {
        const result = await ordinaryPage('studyPlanRevisions')
        return { ...result, page: result.page.map(({ teachingExecutionRef: _teachingExecutionRef, ...row }) => row) }
      }
      case 'studySessionRetrievalObjectives': return await ordinaryPage('studySessionRetrievalObjectives')
      case 'sessionContent': {
        const result = await ordinaryPage('sessionContent')
        return { ...result, page: result.page.map(({ teachingExecutionRef: _teachingExecutionRef, remediationManifestJson: _remediationManifestJson, publicSourceSnapshotIds: _publicSourceSnapshotIds, publicSourceAuditStatus: _publicSourceAuditStatus, ...row }) => row) }
      }
      case 'sessionContentBlocks': return await ordinaryPage('sessionContentBlocks')
      case 'sessionContentClaims': return await ordinaryPage('sessionContentClaims')
      case 'calendarProjections': {
        const result = await ordinaryPage('calendarProjections')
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
        const result = await ordinaryPage('calendarReconciliationProposals')
        return { ...result, page: result.page.map(({ calendarConnectionId: _connection, projectionId: _projection, providerUpdatedAt: _providerUpdated, ...row }) => row) }
      }
      case 'calendarWebhookReceipts': {
        const result = await ordinaryPage('calendarWebhookReceipts')
        return { ...result, page: result.page.map(row => ({ _id: row._id, _creationTime: row._creationTime, userId: row.userId, receivedAt: row.receivedAt })) }
      }
      case 'calendarWatchChannels': {
        const result = await ordinaryPage('calendarWatchChannels')
        return { ...result, page: result.page.map(row => ({ _id: row._id, _creationTime: row._creationTime, userId: row.userId, status: row.status, expiresAt: row.expiresAt, createdAt: row.createdAt, updatedAt: row.updatedAt })) }
      }
      case 'reminderPolicies': return await ordinaryPage('reminderPolicies')
      case 'searchQuotaBuckets': {
        const result = await ordinaryPage('searchQuotaBuckets')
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
        const result = await ordinaryPage('searchReservations')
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
      case 'learnJobs': { const result = await ordinaryPage('learnJobs'); return { ...result, page: result.page.map(({ scoringBinding: _scoringBinding, idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, inputDigest: _inputDigest, candidateDigest: _candidateDigest, providerRequestDigest: _providerRequestDigest, heldOutApplicationRequestDigest: _heldOutApplicationRequestDigest, heldOutApplicationResponseId: _heldOutApplicationResponseId, heldOutApplicationResponseModel: _heldOutApplicationResponseModel, reconciliationRequestDigest: _reconciliationRequestDigest, expectedVoidRevision: _expectedVoidRevision, expectedBlueprintRecordRevision: _expectedBlueprintRecordRevision, providerResponseId: _providerResponseId, providerAdmissionCountedAttempt: _providerAdmissionCountedAttempt, providerBudgetDeniedAttempt: _providerBudgetDeniedAttempt, adaptiveThreadId: _adaptiveThreadId, adaptiveActivityId: _adaptiveActivityId, followUpJobId: _followUpJobId, fallbackScheduledId: _fallbackScheduledId, leaseToken: _leaseToken, leaseExpiresAt: _leaseExpiresAt, checkpoint: _checkpoint, terminalReason: _terminalReason, publicSourceAuditStatus: _publicSourceAuditStatus, teachingExecutionRef: _teachingExecutionRef, ...row }) => row) } }
      case 'learnLifecycleReceipts': { const result = await ordinaryPage('learnLifecycleReceipts'); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, teachingExecutionRef: _teachingExecutionRef, ...row }) => row) } }
      case 'learnPlanCommandReceipts': { const result = await ordinaryPage('learnPlanCommandReceipts'); return { ...result, page: result.page.map(({ idempotencyKey: _idempotencyKey, requestFingerprint: _requestFingerprint, response: _response, publicSourceAuditStatus: _publicSourceAuditStatus, teachingExecutionRef: _teachingExecutionRef, ...row }) => row) } }
      case 'learnPlanAuditEvents': return await ordinaryPage('learnPlanAuditEvents')
    }
    })()
    if (!result) throw new Error('Export unavailable')
    const page = []
    for (const row of result.page) page.push(await exportTeachingCopy(ctx, userId, args.collection, row))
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
    await requirePersonalExportAuthorization(ctx, userId, args.authorizationId)
    assertStoredOrdinaryScope(attempt)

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
    const folder = await getLiveFolder(ctx, userId, doc.folderId)
    if (doc.status !== 'success' || !folder) return null
    assertStoredOrdinaryScope(folder)

    const url = doc.fileId ? await ctx.storage.getUrl(doc.fileId) : null
    return { url, filename: doc.filename }
  },
})
