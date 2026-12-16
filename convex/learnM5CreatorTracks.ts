import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, mutation, query } from './lib/pilotSpaceFunctions'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { LEARN_M5_CREATOR_TRACK_STORAGE_VERSION } from './lib/learnV2PersonalExportCollections'
import {
  LearnAccessError,
  M5_CREATOR_TRACK_BOUNDED_LIMITS,
  assertPublicProjectionClean,
  assertValidIdempotencyKey,
  assertValidSlug,
  assertValidStableId,
  buildCapabilitiesSnapshot,
  buildDraftFromRow,
  buildRevisionFromRow,
  buildSourceAuthorityPinsFromLive,
  cmpUpdatedDesc,
  collectTrackHeldOutTextsInTx,
  computeAssessmentRubricCommitHash,
  computeCreatorSettlementSplit,
  creatorTracksCommerceDisabled,
  creatorTracksDisabled,
  deriveCreatorIdentityFromUserRow,
  drainLearnM5CreatorTracksForAccountDeletion,
  ensureOwnerRowMarkedHasM5CreatorTrackRecords,
  evaluateCanonicalUrlsLiveInTx,
  evaluateDraftLiveInTx,
  evaluateRevisionRowsLiveInTx,
  extractAllForkLineageUrls,
  extractAllManifestUrls,
  isCreatorTrackRowSourceWithdrawnForExportInTx,
  isEntitlementExpired,
  isEntitlementTransitionAllowed,
  markOwnerHasM5CreatorTrackRecords,
  matchesCatalogSearchQuery,
  normalizeUniqueCanonicalUrls,
  parseHeldOutAssessmentItems,
  projectLearnM5CreatorTrackRowForOwnerExport,
  resolveActiveCreatorUserRowInTx,
  resolveAuthoritativeTrackForkLineageInTx,
  resolveCreatorOwnerRowInTx,
  resolveEffectiveTrackEntitlement,
  singleOrThrow,
  toEntitlementDto,
  validateExistingForkLineagePreserved,
  verifyManifestLiveT0Admission,
  type ConfigureCreatorTrackProductResult,
  type ConfirmCreatorTrackPurchaseEntitlementInternalResult,
  type CreatorTrackSourceAuthorityPin,
  type CreatorTrackStudioStateResult,
  type EnrollInPublishedTrackResult,
  type ForkPublishedCreatorTrackResult,
  type GetOwnerTrackAssessmentPackageResult,
  type GetPublishedCreatorTrackResult,
  type ListPublishedCreatorTracksResult,
  type OwnerEnrollmentSummaryDto,
  type PublishCreatorTrackDraftResult,
  type RecordCreatorTrackPurchaseEntitlementResult,
  type SaveCreatorTrackDraftResult,
  type SuppressedTrackNoticeDto,
  type TransitionCreatorTrackEntitlementResult,
  type UpsertPrivateTrackAssessmentPackageResult,
} from './lib/learnM5CreatorTracksHelpers'
import { isSafeMicroLabText } from '../shared/learn-m4-microlabs'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_LIMITS,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
  canonicalizeCreatorTrackJson,
  creatorTrackManifestSchema,
  deriveForkedTrackDraft,
  detectCreatorTrackStandard20Violation,
  evaluateCreatorTrackEnrollment,
  isLearnM5OpenTrackSchemaEnabled,
  isLearnM5PaidCreatorCommerceEnabled,
  isLearnM5TrackForkAndPublishEnabled,
  projectPublicCreatorTrack,
  publishCreatorTrackDraft as buildPublishedCreatorTrackRevision,
  sha256CreatorTrackHex,
  type CanonicalWithdrawalAuthority,
  type CreatorTrackDraft,
  type CreatorTrackPurchaseEntitlement,
  type PublicCreatorTrackProjection,
  type PublishedCreatorTrackRevision,
} from '../shared/learn-m5-creator-tracks'
import { LearnInputValidationError } from '../shared/learn-v2-errors'

export {
  M5_CREATOR_TRACK_BOUNDED_LIMITS,
  drainLearnM5CreatorTracksForAccountDeletion,
  isCreatorTrackRowSourceWithdrawnForExportInTx,
  markOwnerHasM5CreatorTrackRecords,
  projectLearnM5CreatorTrackRowForOwnerExport,
  type CreatorTrackSourceAuthorityPin,
}

const creatorTrackDisciplineValidator = v.union(
  v.literal('computer_science'),
  v.literal('software_engineering'),
  v.literal('data_and_math'),
  v.literal('economics'),
  v.literal('communication_and_reasoning'),
  v.literal('natural_sciences'),
  v.literal('humanities_and_design'),
)

const creatorTrackAssessmentStatusValidator = v.union(
  v.literal('draft'),
  v.literal('authorized'),
  v.literal('revoked'),
)

const creatorTrackProductStatusValidator = v.union(
  v.literal('active'),
  v.literal('paused'),
  v.literal('archived'),
)

const creatorTrackEntitlementStatusValidator = v.union(
  v.literal('active'),
  v.literal('pending'),
  v.literal('refunded'),
  v.literal('revoked'),
  v.literal('disputed'),
  v.literal('cancelled'),
)

// ============================================================================
// Queries — Open Track Directory, Studio State, Preview/Export & Owner #20 Pkg
// ============================================================================

export const getCreatorTrackStudioState = query({
  args: {
    discipline: v.optional(creatorTrackDisciplineValidator),
    searchQuery: v.optional(v.string()),
    selectedTrackId: v.optional(v.string()),
    draftId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<CreatorTrackStudioStateResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    if (args.selectedTrackId !== undefined) assertValidStableId(args.selectedTrackId, 'selectedTrackId')
    if (args.draftId !== undefined) assertValidStableId(args.draftId, 'draftId')
    if (args.searchQuery !== undefined && (args.searchQuery.length > 120 || !isSafeMicroLabText(args.searchQuery))) {
      throw new LearnInputValidationError('searchQuery is invalid')
    }

    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<CreatorTrackStudioStateResult> => {
      const ownerRow = await resolveCreatorOwnerRowInTx(budgetCtx, userId)
      const creatorIdentity = await deriveCreatorIdentityFromUserRow(ownerRow)
      const nowMs = Date.now()
      const caps = buildCapabilitiesSnapshot()

      const [latestRevisionsRaw, ownerDraftsRaw, ownerEnrollmentsRaw, ownerEntitlementsRaw] = await Promise.all([
        args.discipline !== undefined
          ? budgetCtx.db
              .query('learnM5CreatorTrackRevisions')
              .withIndex('by_isLatest_and_discipline_and_publishedAtMs', q =>
                q.eq('isLatest', true).eq('discipline', args.discipline!))
              .order('desc')
              .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan + 1)
          : budgetCtx.db
              .query('learnM5CreatorTrackRevisions')
              .withIndex('by_isLatest_and_publishedAtMs', q => q.eq('isLatest', true))
              .order('desc')
              .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan + 1),
        budgetCtx.db
          .query('learnM5CreatorTrackDrafts')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner + 1),
        budgetCtx.db
          .query('learnM5CreatorTrackEnrollments')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEnrollmentsPerOwner + 1),
        budgetCtx.db
          .query('learnM5CreatorTrackEntitlements')
          .withIndex('by_userId', q => q.eq('userId', userId))
          .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner + 1),
      ])

      const overflowedCollection =
        latestRevisionsRaw.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan
          ? 'catalog_revisions_overflow'
          : ownerDraftsRaw.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner
            ? 'owner_drafts_overflow'
            : ownerEnrollmentsRaw.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEnrollmentsPerOwner
              ? 'owner_enrollments_overflow'
              : ownerEntitlementsRaw.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner
                ? 'owner_entitlements_overflow'
                : null

      if (overflowedCollection !== null) {
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          capabilities: caps,
          creatorIdentity,
          withdrawalAuthority: { status: 'incomplete_overflow', reason: overflowedCollection },
          publishedRevisions: [],
          catalogProjections: [],
          suppressedSelectedTrack: null,
          activeDraft: null,
          activeDraftRights: null,
          activeDraftWithdrawal: null,
          enrolledTrackIds: [],
          enrollments: [],
          purchaseEntitlements: {},
          billingServiceAvailable: caps.paidCreatorCommerce,
          evaluatedAtMs: nowMs,
        }
      }

      // Include explicitly selectedTrackId if not already in the latest catalog slice.
      const rowsToEvaluate: Doc<'learnM5CreatorTrackRevisions'>[] = [...latestRevisionsRaw]
      let selectedTrackRow: Doc<'learnM5CreatorTrackRevisions'> | null = args.selectedTrackId
        ? (latestRevisionsRaw.find(r => r.trackId === args.selectedTrackId) ?? null)
        : null
      if (args.selectedTrackId && !selectedTrackRow) {
        const selectedRows = await budgetCtx.db
          .query('learnM5CreatorTrackRevisions')
          .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.selectedTrackId!))
          .order('desc')
          .take(1)
        if (selectedRows[0]) {
          selectedTrackRow = selectedRows[0]
          rowsToEvaluate.push(selectedRows[0])
        }
      }
      // Include every enrolled revision doc independently so older enrolled revisions are NEVER masked by a newer revision.
      for (const enr of ownerEnrollmentsRaw) {
        if (rowsToEvaluate.some(r => r._id === enr.revisionDocId)) continue
        const revDoc = await budgetCtx.db.get(enr.revisionDocId)
        if (revDoc) rowsToEvaluate.push(revDoc)
      }

      const evalCatalog = await evaluateRevisionRowsLiveInTx(budgetCtx, rowsToEvaluate)
      if (evalCatalog.overflow) {
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          capabilities: caps,
          creatorIdentity,
          withdrawalAuthority: { status: 'incomplete_overflow', reason: evalCatalog.overflowReason ?? 'authority_scan_overflow' },
          publishedRevisions: [],
          catalogProjections: [],
          suppressedSelectedTrack: null,
          activeDraft: null,
          activeDraftRights: null,
          activeDraftWithdrawal: null,
          enrolledTrackIds: [],
          enrollments: [],
          purchaseEntitlements: {},
          billingServiceAvailable: caps.paidCreatorCommerce,
          evaluatedAtMs: nowMs,
        }
      }

      // Never serialize withdrawn/suppressed track manifests or URLs over the wire (G-04 / Invariant #2).
      const publishedRevisions: PublishedCreatorTrackRevision[] = []
      const catalogProjections: PublicCreatorTrackProjection[] = []
      for (const row of latestRevisionsRaw) {
        const ev = evalCatalog.evaluatedByRevisionId.get(row.revisionId)
        if (!ev || !ev.available || !ev.revision || !ev.projection) continue
        if (!matchesCatalogSearchQuery(ev.projection, args.searchQuery)) continue
        publishedRevisions.push(ev.revision)
        catalogProjections.push(ev.projection)
      }

      let suppressedSelectedTrack: SuppressedTrackNoticeDto | null = null
      if (args.selectedTrackId && selectedTrackRow) {
        const selectedEval = evalCatalog.evaluatedByRevisionId.get(selectedTrackRow.revisionId)
        if (selectedEval && selectedEval.suppressed) {
          suppressedSelectedTrack = {
            suppressed: true,
            trackId: args.selectedTrackId,
            withdrawnSourceCount: Math.max(1, selectedEval.withdrawnCount),
            inheritedWithdrawalTriggered: selectedEval.inheritedWithdrawalTriggered,
            suppressionTitle: CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
            suppressionNotice: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
          }
        }
      }

      const sortedDrafts = [...ownerDraftsRaw].sort((a, b) => cmpUpdatedDesc(a, b, a.draftId, b.draftId))
      const selectedDraftRow = args.draftId
        ? (sortedDrafts.find(d => d.draftId === args.draftId) ?? null)
        : (sortedDrafts[0] ?? null)

      let activeDraft: CreatorTrackDraft | null = null
      let activeDraftRights = null
      let activeDraftWithdrawal = null
      let authorityStatus: CanonicalWithdrawalAuthority = { status: 'complete', withdrawnCanonicalUrls: [] }

      if (selectedDraftRow) {
        const draftEval = await evaluateDraftLiveInTx(budgetCtx, selectedDraftRow)
        if (draftEval.overflow) {
          authorityStatus = { status: 'incomplete_overflow', reason: draftEval.overflowReason ?? 'draft_authority_overflow' }
        }
        else {
          activeDraftWithdrawal = draftEval.withdrawal
          activeDraftRights = draftEval.rights
          // Never send withdrawn draft manifests/URLs over the wire; expose only scrubbed withdrawal state.
          activeDraft = draftEval.withdrawal.withdrawn ? null : draftEval.draft
        }
      }

      const entitlementsByTrackId = new Map<string, Doc<'learnM5CreatorTrackEntitlements'>[]>()
      for (const ent of ownerEntitlementsRaw) {
        let bucket = entitlementsByTrackId.get(ent.trackId)
        if (!bucket) {
          bucket = []
          entitlementsByTrackId.set(ent.trackId, bucket)
        }
        bucket.push(ent)
      }

      const purchaseEntitlements: Record<string, CreatorTrackPurchaseEntitlement> = {}
      const effectiveEntitlementByTrackId = new Map<string, ReturnType<typeof resolveEffectiveTrackEntitlement>>()
      for (const [trackId, list] of entitlementsByTrackId.entries()) {
        const resolved = resolveEffectiveTrackEntitlement(list, nowMs)
        effectiveEntitlementByTrackId.set(trackId, resolved)
        if (resolved.bestEntitlement) {
          purchaseEntitlements[trackId] = toEntitlementDto(resolved.bestEntitlement)
        }
      }

      const enrollments: OwnerEnrollmentSummaryDto[] = []
      const enrolledTrackIds: string[] = []
      for (const enr of [...ownerEnrollmentsRaw].sort((a, b) => cmpUpdatedDesc(a, b, a.enrollmentId, b.enrollmentId))) {
        const ev = evalCatalog.evaluatedByRevisionId.get(enr.revisionId)
        const availability = !ev || ev.suppressed || !ev.available
          ? ('source_withdrawn_suppressed' as const)
          : ('available' as const)
        const isPaidEnrollment = enr.pricingModel === 'paid' || enr.entitlementId !== null || ev?.row.pricingModel === 'paid'
        let effectiveStatus: OwnerEnrollmentSummaryDto['status'] = enr.status
        if (availability !== 'available' && enr.status === 'active') {
          effectiveStatus = 'paused_withdrawn'
        }
        else if (enr.status === 'active' && isPaidEnrollment) {
          const trackEntitlements = entitlementsByTrackId.get(enr.trackId) ?? []
          const resolved = effectiveEntitlementByTrackId.get(enr.trackId) ?? resolveEffectiveTrackEntitlement(trackEntitlements, nowMs)
          if (resolved.activeEntitlement === null) {
            const boundEnt = enr.entitlementId !== null
              ? (trackEntitlements.find(e => e.entitlementId === enr.entitlementId) ?? null)
              : null
            effectiveStatus = (boundEnt !== null && isEntitlementExpired(boundEnt, nowMs)) || resolved.effectiveStatus === 'expired'
              ? 'expired'
              : 'revoked'
          }
        }
        enrollments.push({
          enrollmentId: enr.enrollmentId,
          trackId: enr.trackId,
          revisionId: availability === 'available' ? enr.revisionId : 'redacted-withdrawn',
          revisionNumber: enr.revisionNumber,
          pricingModel: enr.pricingModel,
          status: effectiveStatus,
          availability,
          enrolledAtMs: enr.enrolledAtMs,
        })
        if (effectiveStatus === 'active' && availability === 'available') {
          enrolledTrackIds.push(enr.trackId)
        }
      }

      return {
        enabled: true,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
        capabilities: caps,
        creatorIdentity,
        withdrawalAuthority: authorityStatus,
        publishedRevisions: authorityStatus.status === 'complete' ? publishedRevisions : [],
        catalogProjections: authorityStatus.status === 'complete' ? catalogProjections : [],
        suppressedSelectedTrack: authorityStatus.status === 'complete' ? suppressedSelectedTrack : null,
        activeDraft: authorityStatus.status === 'complete' ? activeDraft : null,
        activeDraftRights: authorityStatus.status === 'complete' ? activeDraftRights : null,
        activeDraftWithdrawal: authorityStatus.status === 'complete' ? activeDraftWithdrawal : null,
        enrolledTrackIds: authorityStatus.status === 'complete' ? enrolledTrackIds : [],
        enrollments: authorityStatus.status === 'complete' ? enrollments : [],
        purchaseEntitlements: authorityStatus.status === 'complete' ? purchaseEntitlements : {},
        billingServiceAvailable: caps.paidCreatorCommerce,
        evaluatedAtMs: nowMs,
      }
    }, null)
  },
})

export const listPublishedCreatorTracks = query({
  args: {
    discipline: v.optional(creatorTrackDisciplineValidator),
    searchQuery: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ListPublishedCreatorTracksResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    if (args.searchQuery !== undefined && (args.searchQuery.length > 120 || !isSafeMicroLabText(args.searchQuery))) {
      throw new LearnInputValidationError('searchQuery is invalid')
    }
    const maxItems = args.limit === undefined
      ? 24
      : Math.max(1, Math.min(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan, Math.floor(args.limit)))

    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<ListPublishedCreatorTracksResult> => {
      await resolveCreatorOwnerRowInTx(budgetCtx, userId)
      const nowMs = Date.now()
      const rows = args.discipline !== undefined
        ? await budgetCtx.db
            .query('learnM5CreatorTrackRevisions')
            .withIndex('by_isLatest_and_discipline_and_publishedAtMs', q =>
              q.eq('isLatest', true).eq('discipline', args.discipline!))
            .order('desc')
            .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan + 1)
        : await budgetCtx.db
            .query('learnM5CreatorTrackRevisions')
            .withIndex('by_isLatest_and_publishedAtMs', q => q.eq('isLatest', true))
            .order('desc')
            .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan + 1)

      if (rows.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxCatalogRevisionsScan) {
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          withdrawalAuthorityStatus: 'incomplete_overflow',
          tracks: [],
          evaluatedAtMs: nowMs,
        }
      }

      const evalRes = await evaluateRevisionRowsLiveInTx(budgetCtx, rows)
      if (evalRes.overflow) {
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          withdrawalAuthorityStatus: 'incomplete_overflow',
          tracks: [],
          evaluatedAtMs: nowMs,
        }
      }

      // Only available, non-withdrawn tracks are returned in directory & search results (zero existence oracle / zero leak).
      const tracks: PublicCreatorTrackProjection[] = []
      for (const row of rows) {
        const item = evalRes.evaluatedByRevisionId.get(row.revisionId)
        if (!item || !item.available || !item.projection) continue
        if (!matchesCatalogSearchQuery(item.projection, args.searchQuery)) continue
        tracks.push(assertPublicProjectionClean(item.projection))
        if (tracks.length >= maxItems) break
      }

      return {
        enabled: true,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
        withdrawalAuthorityStatus: 'complete',
        tracks,
        evaluatedAtMs: nowMs,
      }
    }, null)
  },
})

export const getPublishedCreatorTrack = query({
  args: {
    trackId: v.string(),
    revisionNumber: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<GetPublishedCreatorTrackResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    assertValidStableId(args.trackId, 'trackId')
    if (args.revisionNumber !== undefined && (!Number.isSafeInteger(args.revisionNumber) || args.revisionNumber < 1 || args.revisionNumber > 10_000)) {
      throw new LearnInputValidationError('revisionNumber must be an integer in 1..10000')
    }

    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<GetPublishedCreatorTrackResult> => {
      await resolveCreatorOwnerRowInTx(budgetCtx, userId)
      const nowMs = Date.now()
      const revRows = args.revisionNumber !== undefined
        ? await budgetCtx.db
            .query('learnM5CreatorTrackRevisions')
            .withIndex('by_trackId_and_revisionNumber', q =>
              q.eq('trackId', args.trackId).eq('revisionNumber', args.revisionNumber!))
            .take(2)
        : await budgetCtx.db
            .query('learnM5CreatorTrackRevisions')
            .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.trackId))
            .order('desc')
            .take(1)

      const revRow = args.revisionNumber !== undefined ? singleOrThrow(revRows, 'published track revision') : (revRows[0] ?? null)
      if (!revRow) {
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          found: false,
          projection: null,
          exportJson: null,
          evaluatedAtMs: nowMs,
        }
      }

      const evalRes = await evaluateRevisionRowsLiveInTx(budgetCtx, [revRow])
      if (evalRes.overflow) {
        let revForUnavailable: PublishedCreatorTrackRevision | null
        try { revForUnavailable = buildRevisionFromRow(revRow) }
        catch { revForUnavailable = null }
        const unavailableProjection = revForUnavailable
          ? projectPublicCreatorTrack(revForUnavailable, {
              withdrawalAuthority: { status: 'incomplete_overflow', reason: evalRes.overflowReason ?? 'overflow' },
            })
          : null
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          found: true,
          projection: unavailableProjection,
          exportJson: null,
          evaluatedAtMs: nowMs,
        }
      }

      const item = evalRes.evaluatedByRevisionId.get(revRow.revisionId)
      if (!item || !item.projection) {
        return {
          enabled: true,
          policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
          schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
          found: true,
          projection: null,
          exportJson: null,
          evaluatedAtMs: nowMs,
        }
      }

      const cleanProjection = assertPublicProjectionClean(item.projection)
      const exportJson = item.available && item.revision ? canonicalizeCreatorTrackJson(item.revision) : null
      return {
        enabled: true,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
        found: true,
        projection: cleanProjection,
        exportJson,
        evaluatedAtMs: nowMs,
      }
    }, null)
  },
})

export const getOwnerTrackAssessmentPackage = query({
  args: {
    assessmentPackageId: v.string(),
  },
  handler: async (ctx, args): Promise<GetOwnerTrackAssessmentPackageResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    assertValidStableId(args.assessmentPackageId, 'assessmentPackageId')

    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<GetOwnerTrackAssessmentPackageResult> => {
      await resolveCreatorOwnerRowInTx(budgetCtx, userId)
      const row = singleOrThrow(
        await budgetCtx.db
          .query('learnM5CreatorTrackAssessments')
          .withIndex('by_userId_and_assessmentPackageId', q =>
            q.eq('userId', userId).eq('assessmentPackageId', args.assessmentPackageId))
          .take(2),
        'owner assessment package',
      )
      if (!row || row.userId !== userId) return null
      const items = parseHeldOutAssessmentItems(row.heldOutPromptsJson)
      return {
        enabled: true,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        assessmentPackageId: row.assessmentPackageId,
        trackId: row.trackId,
        revisionNumber: row.revisionNumber,
        status: row.status,
        heldOutItemCount: row.heldOutItemCount,
        items,
        rubricCommitHash: row.rubricCommitHash,
        authorizedAtMs: row.authorizedAtMs,
        updatedAt: row.updatedAt,
      }
    }, null)
  },
})

// ============================================================================
// Mutations — Draft Authoring, Bounded Forking & Immutable `budds.track.v1` Publish
// ============================================================================

export const saveCreatorTrackDraft = mutation({
  args: {
    draftId: v.string(),
    trackId: v.string(),
    manifestJson: v.string(),
    privateAuthorNotes: v.optional(v.union(v.string(), v.null())),
    basePublishedRevisionNumber: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args): Promise<SaveCreatorTrackDraftResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled() || !isLearnM5TrackForkAndPublishEnabled()) {
      return creatorTracksDisabled()
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.draftId, 'draftId')
    assertValidStableId(args.trackId, 'trackId')
    if (args.privateAuthorNotes !== undefined && args.privateAuthorNotes !== null) {
      const notes = args.privateAuthorNotes.trim()
      if (notes.length < 1 || notes.length > 1_000 || !isSafeMicroLabText(notes)) {
        throw new LearnInputValidationError('privateAuthorNotes must be 1..1000 safe characters or null')
      }
    }
    if (args.basePublishedRevisionNumber !== undefined && args.basePublishedRevisionNumber !== null) {
      if (!Number.isSafeInteger(args.basePublishedRevisionNumber) || args.basePublishedRevisionNumber < 1 || args.basePublishedRevisionNumber > 10_000) {
        throw new LearnInputValidationError('basePublishedRevisionNumber must be an integer in 1..10000 or null')
      }
    }

    let rawManifest: unknown
    try {
      rawManifest = JSON.parse(args.manifestJson)
    }
    catch {
      throw new LearnInputValidationError('manifestJson must be valid JSON')
    }
    const parsedManifest = creatorTrackManifestSchema.safeParse(rawManifest)
    if (!parsedManifest.success) {
      throw new LearnInputValidationError(`Invalid track manifest: ${parsedManifest.error.issues[0]?.path.join('.') ?? ''}: ${parsedManifest.error.issues[0]?.message ?? 'invalid'}`)
    }
    const manifest = parsedManifest.data
    if (manifest.trackId !== args.trackId) {
      throw new LearnInputValidationError('manifest.trackId must match args.trackId')
    }

    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const identity = await deriveCreatorIdentityFromUserRow(ownerRow)
    const nowMs = Date.now()

    const existingDraft = singleOrThrow(
      await ctx.db
        .query('learnM5CreatorTrackDrafts')
        .withIndex('by_userId_and_draftId', q => q.eq('userId', userId).eq('draftId', args.draftId))
        .take(2),
      'creator track draft',
    )

    // Bind authoritative track-level ownership, immutable fork lineage & inherited source dependencies across ALL draftIds on `trackId`.
    const trackLineage = await resolveAuthoritativeTrackForkLineageInTx(ctx, userId, args.trackId, existingDraft)
    if (!trackLineage.ok) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: trackLineage.reason }
    }

    if (!existingDraft) {
      const ownerDrafts = await ctx.db
        .query('learnM5CreatorTrackDrafts')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner + 1)
      if (ownerDrafts.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner) {
        return { ok: false, enabled: true, reason: 'draft_cap_exceeded', detail: 'Maximum private drafts per creator exceeded.' }
      }
    }
    else if (existingDraft.trackId !== args.trackId) {
      throw new LearnInputValidationError('Cannot change trackId on an existing draft')
    }

    // Preserve immutable fork lineage & inherited upstream source dependencies through subsequent edits & brand-new draftIds!
    let inheritedSourceCanonicalUrls: string[] = [...trackLineage.inheritedSourceCanonicalUrls]
    let parentHeldOutTexts: readonly string[] = []
    if (trackLineage.lineage !== null && trackLineage.lineageJson !== null) {
      const preserved = validateExistingForkLineagePreserved(trackLineage.lineageJson, manifest)
      if (!preserved.ok) {
        throw new LearnInputValidationError(preserved.detail)
      }
      inheritedSourceCanonicalUrls = normalizeUniqueCanonicalUrls([
        ...inheritedSourceCanonicalUrls,
        ...extractAllForkLineageUrls(preserved.lineage),
      ])
      const parentDoc = trackLineage.parentRevisionDocId
        ? await ctx.db.get(trackLineage.parentRevisionDocId)
        : singleOrThrow(
            await ctx.db
              .query('learnM5CreatorTrackRevisions')
              .withIndex('by_revisionId', q => q.eq('revisionId', preserved.lineage.parentRevisionId))
              .take(2),
            'parent track revision',
          )
      if (!parentDoc || parentDoc.revisionId !== preserved.lineage.parentRevisionId || parentDoc.trackId !== preserved.lineage.parentTrackId) {
        return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
      }
      const parentEvalRes = await evaluateRevisionRowsLiveInTx(ctx, [parentDoc])
      if (parentEvalRes.overflow) {
        return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: parentEvalRes.overflowReason ?? 'Canonical withdrawal authority unavailable.' }
      }
      const parentEval = parentEvalRes.evaluatedByRevisionId.get(parentDoc.revisionId)
      if (!parentEval || parentEval.suppressed || !parentEval.available) {
        return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
      }
      parentHeldOutTexts = parentEval.scopedHeldOutTexts
    }

    // Enforce Learn Standard #20 isolation scoped strictly to (ownerUserId, trackId) + ancestor authors!
    const heldOut = await collectTrackHeldOutTextsInTx(ctx, [{ ownerUserId: userId, trackId: args.trackId }])
    if (heldOut.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: 'Held-out assessment scan exceeded bounded limit.' }
    }
    const combinedHeldOutTexts = [...heldOut.heldOutTexts, ...parentHeldOutTexts]
    const s20Violations = detectCreatorTrackStandard20Violation(
      manifest,
      combinedHeldOutTexts.length > 0 ? { heldOutTexts: combinedHeldOutTexts } : undefined,
    )
    if (s20Violations.length > 0) {
      return {
        ok: false,
        enabled: true,
        reason: 'standard_20_violation',
        detail: `Draft failed Learn Standard #20 isolation at ${s20Violations[0]!.path}: ${s20Violations[0]!.detail}`,
      }
    }

    const directSourceCanonicalUrls = extractAllManifestUrls(manifest)
    const liveUrls = await evaluateCanonicalUrlsLiveInTx(ctx, [...directSourceCanonicalUrls, ...inheritedSourceCanonicalUrls])
    if (liveUrls.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: liveUrls.overflowReason ?? 'Canonical withdrawal authority unavailable.' }
    }
    if (liveUrls.withdrawnUrls.size > 0) {
      return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
    }

    const rightsVerification = verifyManifestLiveT0Admission(manifest, liveUrls.authorityByUrl, liveUrls.withdrawnUrls)
    const pinnedUrls = [...directSourceCanonicalUrls, ...inheritedSourceCanonicalUrls].filter((url) => {
      const live = liveUrls.authorityByUrl.get(url)
      return Boolean(live && !live.denied && (live.hasLivePermittedOerAdmission || live.pathRightsRevision > 0 || live.representationRightsRevision > 0))
    })
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(pinnedUrls, liveUrls.authorityByUrl)
    const canonicalManifestJson = canonicalizeCreatorTrackJson(manifest)
    const notes = args.privateAuthorNotes === undefined
      ? (existingDraft?.privateAuthorNotes ?? null)
      : (args.privateAuthorNotes === null ? null : args.privateAuthorNotes.trim())
    const baseRevNum = trackLineage.priorRevs[0]?.revisionNumber ?? null

    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)

    let draftDocId: Id<'learnM5CreatorTrackDrafts'>
    let nextRevision: number
    if (existingDraft) {
      nextRevision = existingDraft.revision + 1
      await ctx.db.patch(existingDraft._id, {
        privateAuthorNotes: notes,
        basePublishedRevisionNumber: baseRevNum,
        manifestJson: canonicalManifestJson,
        forkLineageJson: trackLineage.lineageJson,
        ...(trackLineage.parentRevisionDocId !== undefined ? { parentRevisionDocId: trackLineage.parentRevisionDocId } : {}),
        directSourceCanonicalUrls,
        inheritedSourceCanonicalUrls,
        ancestorTrackIds: trackLineage.ancestorTrackIds,
        sourceAuthorityPins,
        revision: nextRevision,
        updatedAt: nowMs,
      })
      draftDocId = existingDraft._id
    }
    else {
      nextRevision = 1
      draftDocId = await ctx.db.insert('learnM5CreatorTrackDrafts', {
        userId,
        storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        draftId: args.draftId,
        trackId: args.trackId,
        ownerWorkspaceRef: identity.workspaceRef,
        privateAuthorNotes: notes,
        basePublishedRevisionNumber: baseRevNum,
        manifestJson: canonicalManifestJson,
        forkLineageJson: trackLineage.lineageJson,
        ...(trackLineage.parentRevisionDocId !== undefined ? { parentRevisionDocId: trackLineage.parentRevisionDocId } : {}),
        directSourceCanonicalUrls,
        inheritedSourceCanonicalUrls,
        ancestorTrackIds: trackLineage.ancestorTrackIds,
        sourceAuthorityPins,
        revision: 1,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
    }

    const savedRow = await ctx.db.get(draftDocId)
    if (!savedRow) throw new LearnAccessError('Saved draft could not be loaded')
    return {
      ok: true,
      enabled: true,
      draftDocId,
      draft: buildDraftFromRow(savedRow),
      rightsVerification,
      revision: nextRevision,
    }
  },
})

export const forkPublishedCreatorTrack = mutation({
  args: {
    parentTrackId: v.string(),
    parentRevisionNumber: v.optional(v.number()),
    newDraftId: v.string(),
    newTrackId: v.string(),
    newSlug: v.string(),
    newTitle: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ForkPublishedCreatorTrackResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled() || !isLearnM5TrackForkAndPublishEnabled()) {
      return creatorTracksDisabled()
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.parentTrackId, 'parentTrackId')
    assertValidStableId(args.newDraftId, 'newDraftId')
    assertValidStableId(args.newTrackId, 'newTrackId')
    assertValidSlug(args.newSlug, 'newSlug')
    if (args.newTitle !== undefined) {
      const trimmed = args.newTitle.trim()
      if (trimmed.length < 3 || trimmed.length > 120 || !isSafeMicroLabText(trimmed)) {
        throw new LearnInputValidationError('newTitle must be 3..120 safe characters')
      }
    }
    if (args.parentRevisionNumber !== undefined && (!Number.isSafeInteger(args.parentRevisionNumber) || args.parentRevisionNumber < 1 || args.parentRevisionNumber > 10_000)) {
      throw new LearnInputValidationError('parentRevisionNumber must be an integer in 1..10000')
    }

    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const identity = await deriveCreatorIdentityFromUserRow(ownerRow)
    const nowMs = Date.now()

    const [ownerDrafts, existingTrackRevs, existingDraftForId] = await Promise.all([
      ctx.db.query('learnM5CreatorTrackDrafts').withIndex('by_userId', q => q.eq('userId', userId)).take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner + 1),
      ctx.db.query('learnM5CreatorTrackRevisions').withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.newTrackId)).take(1),
      ctx.db.query('learnM5CreatorTrackDrafts').withIndex('by_userId_and_draftId', q => q.eq('userId', userId).eq('draftId', args.newDraftId)).take(1),
    ])
    if (ownerDrafts.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxDraftsPerOwner) {
      return { ok: false, enabled: true, reason: 'draft_cap_exceeded', detail: 'Maximum private drafts per creator exceeded.' }
    }
    if (
      existingTrackRevs.length > 0
      || existingDraftForId.length > 0
      || ownerDrafts.some(d => d.trackId === args.newTrackId)
      || args.newTrackId === args.parentTrackId
    ) {
      return { ok: false, enabled: true, reason: 'track_id_conflict', detail: 'Fork newTrackId or newDraftId is already in use.' }
    }

    const parentRows = args.parentRevisionNumber !== undefined
      ? await ctx.db
          .query('learnM5CreatorTrackRevisions')
          .withIndex('by_trackId_and_revisionNumber', q =>
            q.eq('trackId', args.parentTrackId).eq('revisionNumber', args.parentRevisionNumber!))
          .take(2)
      : await ctx.db
          .query('learnM5CreatorTrackRevisions')
          .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.parentTrackId))
          .order('desc')
          .take(1)
    const parentRow = args.parentRevisionNumber !== undefined ? singleOrThrow(parentRows, 'parent track revision') : (parentRows[0] ?? null)
    if (!parentRow) {
      return { ok: false, enabled: true, reason: 'parent_not_found', detail: 'Parent published revision was not found.' }
    }

    if (parentRow.forkDepth + 1 > CREATOR_TRACK_LIMITS.maxForkDepth) {
      return { ok: false, enabled: true, reason: 'fork_depth_exceeded', detail: `Fork depth exceeds maximum (${CREATOR_TRACK_LIMITS.maxForkDepth}).` }
    }

    const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [parentRow])
    if (evalRes.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: evalRes.overflowReason ?? 'Canonical withdrawal authority unavailable.' }
    }
    const parentEval = evalRes.evaluatedByRevisionId.get(parentRow.revisionId)
    if (!parentEval || parentEval.suppressed) {
      return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
    }
    if (!parentEval.available || !parentEval.revision) {
      return { ok: false, enabled: true, reason: 'rights_unverified_hold', detail: 'Parent track revision is not eligible for T0 forking.' }
    }

    const ownHeldOut = await collectTrackHeldOutTextsInTx(ctx, [{ ownerUserId: userId, trackId: args.newTrackId }])
    if (ownHeldOut.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: 'Held-out assessment scan exceeded bounded limit.' }
    }
    const combinedHeldOutTexts = [...ownHeldOut.heldOutTexts, ...parentEval.scopedHeldOutTexts]

    // Derive forked private draft strictly from public `budds.track.v1` revision — NEVER copying `#20` assessments!
    const forkedDraft = deriveForkedTrackDraft(parentEval.revision, {
      newDraftId: args.newDraftId,
      newTrackId: args.newTrackId,
      newSlug: args.newSlug,
      ...(args.newTitle !== undefined ? { newTitle: args.newTitle.trim() } : {}),
      newCreatorDisplayName: identity.displayName,
      newCreatorHandle: identity.handle,
      ownerWorkspaceRef: identity.workspaceRef,
      updatedAtMs: nowMs,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      ...(combinedHeldOutTexts.length > 0 ? { scanOptions: { heldOutTexts: combinedHeldOutTexts } } : {}),
    })

    const directUrls = extractAllManifestUrls(forkedDraft.manifest)
    const inheritedUrls = extractAllForkLineageUrls(forkedDraft.forkLineage)
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(
      normalizeUniqueCanonicalUrls([...directUrls, ...inheritedUrls]),
      evalRes.authorityByUrl,
    )

    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
    const draftDocId = await ctx.db.insert('learnM5CreatorTrackDrafts', {
      userId,
      storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
      policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
      draftId: forkedDraft.draftId,
      trackId: forkedDraft.trackId,
      ownerWorkspaceRef: forkedDraft.ownerWorkspaceRef,
      privateAuthorNotes: null,
      basePublishedRevisionNumber: null,
      manifestJson: canonicalizeCreatorTrackJson(forkedDraft.manifest),
      forkLineageJson: forkedDraft.forkLineage ? canonicalizeCreatorTrackJson(forkedDraft.forkLineage) : null,
      parentRevisionDocId: parentRow._id,
      directSourceCanonicalUrls: directUrls,
      inheritedSourceCanonicalUrls: inheritedUrls,
      ancestorTrackIds: forkedDraft.forkLineage ? [...forkedDraft.forkLineage.ancestorTrackIds] : [],
      sourceAuthorityPins,
      revision: 1,
      createdAt: nowMs,
      updatedAt: nowMs,
    })

    return {
      ok: true,
      enabled: true,
      draftDocId,
      parentTrackId: parentRow.trackId,
      parentRevisionId: parentRow.revisionId,
      draft: forkedDraft,
    }
  },
})

export const publishCreatorTrackDraft = mutation({
  args: {
    draftId: v.string(),
  },
  handler: async (ctx, args): Promise<PublishCreatorTrackDraftResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled() || !isLearnM5TrackForkAndPublishEnabled()) {
      return creatorTracksDisabled()
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.draftId, 'draftId')
    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const nowMs = Date.now()

    const draftRow = singleOrThrow(
      await ctx.db
        .query('learnM5CreatorTrackDrafts')
        .withIndex('by_userId_and_draftId', q => q.eq('userId', userId).eq('draftId', args.draftId))
        .take(2),
      'creator track draft',
    )
    if (!draftRow || draftRow.userId !== userId) {
      return { ok: false, enabled: true, reason: 'draft_not_found', detail: 'Private track draft not found or access denied.' }
    }

    // Reconcile authoritative track-level ownership, fork lineage & inherited dependencies across ALL prior revisions & drafts!
    const trackLineage = await resolveAuthoritativeTrackForkLineageInTx(ctx, userId, draftRow.trackId, draftRow)
    if (!trackLineage.ok) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: trackLineage.reason }
    }
    const priorRevs = trackLineage.priorRevs
    if (priorRevs.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxTrackRevisionsPerTrack) {
      return { ok: false, enabled: true, reason: 'revision_cap_exceeded', detail: 'Maximum published revisions per track exceeded.' }
    }

    const effectiveInheritedUrls = normalizeUniqueCanonicalUrls([
      ...draftRow.inheritedSourceCanonicalUrls,
      ...trackLineage.inheritedSourceCanonicalUrls,
    ])
    const effectiveDraftRow: Doc<'learnM5CreatorTrackDrafts'> = {
      ...draftRow,
      forkLineageJson: trackLineage.lineageJson,
      ...(trackLineage.parentRevisionDocId !== undefined ? { parentRevisionDocId: trackLineage.parentRevisionDocId } : {}),
      inheritedSourceCanonicalUrls: effectiveInheritedUrls,
      ancestorTrackIds: trackLineage.ancestorTrackIds,
    }

    const draftEval = await evaluateDraftLiveInTx(ctx, effectiveDraftRow)
    if (draftEval.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: draftEval.overflowReason ?? 'Canonical withdrawal authority unavailable.' }
    }
    if (draftEval.withdrawal.withdrawn || !draftEval.draft) {
      return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
    }
    const draft = draftEval.draft

    if (trackLineage.lineageJson !== null) {
      const preserved = validateExistingForkLineagePreserved(trackLineage.lineageJson, draft.manifest)
      if (!preserved.ok) {
        throw new LearnInputValidationError(preserved.detail)
      }
    }

    // Enforce live T0 OER admission / expressly authorized original work gate before publishing!
    if (!draftEval.rights || !draftEval.rights.t0Eligible) {
      return {
        ok: false,
        enabled: true,
        reason: 'rights_unverified_hold',
        detail: draftEval.rights?.reasons.join('; ') || 'One or more sources failed live T0 OER rights verification.',
        heldOutSourceAliases: draftEval.rights?.heldOutSourceAliases ?? [],
      }
    }

    // Resolve authoritative parent published revision for forks (fail-closed if missing or withdrawn).
    let parentRevision: PublishedCreatorTrackRevision | undefined
    let parentHeldOutTexts: readonly string[] = []
    if (draft.forkLineage) {
      const parentRow = effectiveDraftRow.parentRevisionDocId
        ? await ctx.db.get(effectiveDraftRow.parentRevisionDocId)
        : singleOrThrow(
            await ctx.db
              .query('learnM5CreatorTrackRevisions')
              .withIndex('by_revisionId', q => q.eq('revisionId', draft.forkLineage!.parentRevisionId))
              .take(2),
            'parent track revision',
          )
      if (!parentRow || parentRow.revisionId !== draft.forkLineage.parentRevisionId || parentRow.trackId !== draft.forkLineage.parentTrackId) {
        return { ok: false, enabled: true, reason: 'parent_revision_missing', detail: 'Authoritative parent published revision could not be found.' }
      }
      const parentEvalRes = await evaluateRevisionRowsLiveInTx(ctx, [parentRow])
      if (parentEvalRes.overflow) {
        return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: parentEvalRes.overflowReason ?? 'Parent withdrawal authority unavailable.' }
      }
      const parentEval = parentEvalRes.evaluatedByRevisionId.get(parentRow.revisionId)
      if (!parentEval || parentEval.suppressed || !parentEval.available || !parentEval.revision) {
        return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
      }
      parentRevision = parentEval.revision
      parentHeldOutTexts = parentEval.scopedHeldOutTexts
    }

    // Enforce Learn Standard #20 structural isolation scoped strictly to (ownerUserId, trackId) + ancestor authors!
    const heldOut = await collectTrackHeldOutTextsInTx(ctx, [{ ownerUserId: userId, trackId: draft.trackId }])
    if (heldOut.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: 'Held-out assessment scan exceeded bounded limit.' }
    }
    const combinedHeldOutTexts = [...heldOut.heldOutTexts, ...parentHeldOutTexts]
    const scanOptions = combinedHeldOutTexts.length > 0 ? { heldOutTexts: combinedHeldOutTexts } : undefined
    const s20Manifest = detectCreatorTrackStandard20Violation(draft.manifest, scanOptions)
    const s20Lineage = draft.forkLineage ? detectCreatorTrackStandard20Violation(draft.forkLineage, scanOptions) : []
    if (s20Manifest.length > 0 || s20Lineage.length > 0) {
      const first = s20Manifest[0] ?? s20Lineage[0]!
      return {
        ok: false,
        enabled: true,
        reason: 'standard_20_violation',
        detail: `Publication blocked by Learn Standard #20 at ${first.path}: ${first.detail}`,
      }
    }

    const nextRevisionNumber = (priorRevs[0]?.revisionNumber ?? 0) + 1
    const revisionId = `rev-${draft.trackId}-v${nextRevisionNumber}`
    const published = buildPublishedCreatorTrackRevision(draft, {
      revisionId,
      revisionNumber: nextRevisionNumber,
      publishedAtMs: nowMs,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [...draftEval.withdrawnUrls] },
      ...(parentRevision ? { parentPublishedRevision: parentRevision } : {}),
      ...(scanOptions ? { scanOptions } : {}),
    })

    const allDependencyUrls = normalizeUniqueCanonicalUrls([
      ...published.sourceDependencies.map(d => d.canonicalUrl),
      ...extractAllManifestUrls(published.manifest),
      ...extractAllForkLineageUrls(published.forkLineage),
      ...effectiveInheritedUrls,
    ])
    const finalLiveUrls = await evaluateCanonicalUrlsLiveInTx(ctx, allDependencyUrls)
    if (finalLiveUrls.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: finalLiveUrls.overflowReason ?? 'Withdrawal authority unavailable.' }
    }
    if (finalLiveUrls.withdrawnUrls.size > 0) {
      return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
    }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(allDependencyUrls, finalLiveUrls.authorityByUrl)

    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)

    // Flip prior latest revision to isLatest: false so catalog index stays clean.
    for (const prev of priorRevs) {
      if (prev.isLatest) await ctx.db.patch(prev._id, { isLatest: false, updatedAt: nowMs })
    }

    const revisionDocId = await ctx.db.insert('learnM5CreatorTrackRevisions', {
      authorUserId: userId,
      storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
      schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
      policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
      revisionId: published.revisionId,
      trackId: published.trackId,
      slug: published.manifest.slug,
      revisionNumber: published.revisionNumber,
      isLatest: true,
      discipline: published.manifest.discipline,
      pricingModel: published.manifest.pricing.model,
      status: 'published',
      suppressedReason: null,
      canonicalDigest: published.canonicalDigest,
      revisionJson: canonicalizeCreatorTrackJson(published),
      parentTrackId: published.forkLineage?.parentTrackId ?? null,
      parentRevisionId: published.forkLineage?.parentRevisionId ?? null,
      rootTrackId: published.forkLineage?.rootTrackId ?? published.trackId,
      ancestorTrackIds: published.forkLineage ? [...published.forkLineage.ancestorTrackIds] : [],
      forkDepth: published.forkLineage?.depth ?? 0,
      dependencyCanonicalUrls: allDependencyUrls,
      sourceAuthorityPins,
      publishedAtMs: nowMs,
      createdAt: nowMs,
      updatedAt: nowMs,
    })

    await ctx.db.patch(draftRow._id, {
      basePublishedRevisionNumber: nextRevisionNumber,
      forkLineageJson: trackLineage.lineageJson,
      ...(trackLineage.parentRevisionDocId !== undefined ? { parentRevisionDocId: trackLineage.parentRevisionDocId } : {}),
      inheritedSourceCanonicalUrls: effectiveInheritedUrls,
      ancestorTrackIds: trackLineage.ancestorTrackIds,
      revision: draftRow.revision + 1,
      updatedAt: nowMs,
    })

    const projection = assertPublicProjectionClean(
      projectPublicCreatorTrack(published, {
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
        ...(scanOptions ? { scanOptions } : {}),
      }),
      combinedHeldOutTexts,
    )

    return {
      ok: true,
      enabled: true,
      revisionDocId,
      revision: published,
      projection,
    }
  },
})

// ============================================================================
// Mutations — Independently Authorized Learn Standard #20 Assessment Packages
// ============================================================================

export const upsertPrivateTrackAssessmentPackage = mutation({
  args: {
    assessmentPackageId: v.string(),
    trackId: v.string(),
    revisionNumber: v.number(),
    status: creatorTrackAssessmentStatusValidator,
    heldOutItemsJson: v.string(),
  },
  handler: async (ctx, args): Promise<UpsertPrivateTrackAssessmentPackageResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled() || !isLearnM5TrackForkAndPublishEnabled()) {
      return creatorTracksDisabled()
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.assessmentPackageId, 'assessmentPackageId')
    assertValidStableId(args.trackId, 'trackId')
    if (!Number.isSafeInteger(args.revisionNumber) || args.revisionNumber < 1 || args.revisionNumber > 10_000) {
      throw new LearnInputValidationError('revisionNumber must be an integer in 1..10000')
    }
    const items = parseHeldOutAssessmentItems(args.heldOutItemsJson)
    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const nowMs = Date.now()

    // Published track author is authoritative; only unpublished tracks fall back to draft ownership.
    const [ownedDrafts, publishedRevs] = await Promise.all([
      ctx.db.query('learnM5CreatorTrackDrafts').withIndex('by_userId_and_trackId', q => q.eq('userId', userId).eq('trackId', args.trackId)).take(1),
      ctx.db.query('learnM5CreatorTrackRevisions').withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.trackId)).order('desc').take(1),
    ])
    const ownsTrack = publishedRevs[0] !== undefined
      ? publishedRevs[0].authorUserId === userId
      : ownedDrafts.length > 0
    if (!ownsTrack) {
      return { ok: false, enabled: true, reason: 'track_not_owned', detail: 'Only the track owner can attach private #20 assessment packages.' }
    }

    const existing = singleOrThrow(
      await ctx.db
        .query('learnM5CreatorTrackAssessments')
        .withIndex('by_userId_and_assessmentPackageId', q =>
          q.eq('userId', userId).eq('assessmentPackageId', args.assessmentPackageId))
        .take(2),
      'assessment package',
    )
    if (!existing) {
      const existingForTrack = await ctx.db
        .query('learnM5CreatorTrackAssessments')
        .withIndex('by_userId_and_trackId', q => q.eq('userId', userId).eq('trackId', args.trackId))
        .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAssessmentsPerTrack + 1)
      if (existingForTrack.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxAssessmentsPerTrack) {
        return { ok: false, enabled: true, reason: 'assessment_cap_exceeded', detail: 'Maximum private assessment packages per track exceeded.' }
      }
    }
    else if (existing.trackId !== args.trackId) {
      throw new LearnInputValidationError('Cannot reassign assessmentPackageId to a different trackId')
    }

    const rubricCommitHash = computeAssessmentRubricCommitHash(args.assessmentPackageId, args.trackId, args.revisionNumber, items)
    const canonicalItemsJson = canonicalizeCreatorTrackJson(items)
    const authorizedAtMs = args.status === 'authorized' ? (existing?.authorizedAtMs ?? nowMs) : null

    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
    let assessmentDocId: Id<'learnM5CreatorTrackAssessments'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        revisionNumber: args.revisionNumber,
        status: args.status,
        heldOutItemCount: items.length,
        heldOutPromptsJson: canonicalItemsJson,
        rubricCommitHash,
        authorizedAtMs,
        updatedAt: nowMs,
      })
      assessmentDocId = existing._id
    }
    else {
      assessmentDocId = await ctx.db.insert('learnM5CreatorTrackAssessments', {
        userId,
        storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        assessmentPackageId: args.assessmentPackageId,
        trackId: args.trackId,
        revisionNumber: args.revisionNumber,
        status: args.status,
        heldOutItemCount: items.length,
        heldOutPromptsJson: canonicalItemsJson,
        rubricCommitHash,
        authorizedAtMs,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
    }

    return {
      ok: true,
      enabled: true,
      assessmentDocId,
      assessmentPackageId: args.assessmentPackageId,
      trackId: args.trackId,
      revisionNumber: args.revisionNumber,
      status: args.status,
      heldOutItemCount: items.length,
      rubricCommitHash,
      authorizedAtMs,
    }
  },
})

// ============================================================================
// Mutations — Free Public Enrollment (Billing-Independent) & Paid Enrollment
// ============================================================================

export const enrollInPublishedTrack = mutation({
  args: {
    trackId: v.string(),
    revisionNumber: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<EnrollInPublishedTrackResult> => {
    if (!isLearnM5OpenTrackSchemaEnabled()) return creatorTracksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.trackId, 'trackId')
    if (args.revisionNumber !== undefined && (!Number.isSafeInteger(args.revisionNumber) || args.revisionNumber < 1 || args.revisionNumber > 10_000)) {
      throw new LearnInputValidationError('revisionNumber must be an integer in 1..10000')
    }
    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const nowMs = Date.now()

    const revRows = args.revisionNumber !== undefined
      ? await ctx.db
          .query('learnM5CreatorTrackRevisions')
          .withIndex('by_trackId_and_revisionNumber', q =>
            q.eq('trackId', args.trackId).eq('revisionNumber', args.revisionNumber!))
          .take(2)
      : await ctx.db
          .query('learnM5CreatorTrackRevisions')
          .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.trackId))
          .order('desc')
          .take(1)
    const revRow = args.revisionNumber !== undefined ? singleOrThrow(revRows, 'published track revision') : (revRows[0] ?? null)
    if (!revRow) {
      return { ok: false, enabled: true, reason: 'track_not_found', enrollment: null }
    }

    const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [revRow])
    if (evalRes.overflow) {
      return {
        ok: false,
        enabled: true,
        reason: 'withdrawal_authority_unavailable',
        enrollment: {
          eligible: false,
          reason: 'withdrawal_authority_unavailable',
          pricingModel: revRow.pricingModel,
          availability: 'withdrawal_authority_unavailable',
          billingRequired: revRow.pricingModel === 'paid',
          entitlementId: null,
        },
      }
    }
    const item = evalRes.evaluatedByRevisionId.get(revRow.revisionId)
    if (!item || item.suppressed || !item.available || !item.revision) {
      return {
        ok: false,
        enabled: true,
        reason: 'source_withdrawn_suppressed',
        enrollment: {
          eligible: false,
          reason: 'source_withdrawn_suppressed',
          pricingModel: revRow.pricingModel,
          availability: 'source_withdrawn_suppressed',
          billingRequired: revRow.pricingModel === 'paid',
          entitlementId: null,
        },
      }
    }

    // Free public tracks NEVER query billing or entitlements — 100% independent of paid commerce availability!
    let purchaseEntitlement: CreatorTrackPurchaseEntitlement | undefined
    const paidCommerceEnabled = isLearnM5PaidCreatorCommerceEnabled()
    if (item.revision.manifest.pricing.model === 'paid') {
      const ownerEntitlements = await ctx.db
        .query('learnM5CreatorTrackEntitlements')
        .withIndex('by_userId_and_trackId', q => q.eq('userId', userId).eq('trackId', args.trackId))
        .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner + 1)
      if (ownerEntitlements.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner) {
        return { ok: false, enabled: true, reason: 'billing_unavailable', enrollment: null }
      }
      const resolved = resolveEffectiveTrackEntitlement(ownerEntitlements, nowMs)
      if (resolved.bestEntitlement) purchaseEntitlement = toEntitlementDto(resolved.bestEntitlement)
    }

    const enrollmentResult = evaluateCreatorTrackEnrollment({
      revision: item.revision,
      nowMs,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      openTrackSchemaEnabled: true,
      paidCreatorCommerceEnabled: paidCommerceEnabled,
      billingServiceAvailable: paidCommerceEnabled,
      purchaseEntitlement,
    })

    if (!enrollmentResult.eligible) {
      return {
        ok: false,
        enabled: true,
        reason: enrollmentResult.reason,
        enrollment: enrollmentResult,
      }
    }

    const existing = singleOrThrow(
      await ctx.db
        .query('learnM5CreatorTrackEnrollments')
        .withIndex('by_userId_and_trackId', q => q.eq('userId', userId).eq('trackId', args.trackId))
        .take(2),
      'track enrollment',
    )

    if (existing) {
      if (
        existing.revisionId === revRow.revisionId
        && existing.status === 'active'
        && existing.pricingModel === revRow.pricingModel
        && existing.entitlementId === enrollmentResult.entitlementId
      ) {
        return {
          ok: true,
          enabled: true,
          enrollmentDocId: existing._id,
          enrollmentId: existing.enrollmentId,
          trackId: existing.trackId,
          revisionId: existing.revisionId,
          revisionNumber: existing.revisionNumber,
          enrollment: enrollmentResult,
          idempotentReplay: true,
        }
      }
      await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
      await ctx.db.patch(existing._id, {
        revisionId: revRow.revisionId,
        revisionDocId: revRow._id,
        revisionNumber: revRow.revisionNumber,
        pricingModel: revRow.pricingModel,
        entitlementId: enrollmentResult.entitlementId,
        status: 'active',
        updatedAt: nowMs,
      })
      return {
        ok: true,
        enabled: true,
        enrollmentDocId: existing._id,
        enrollmentId: existing.enrollmentId,
        trackId: existing.trackId,
        revisionId: revRow.revisionId,
        revisionNumber: revRow.revisionNumber,
        enrollment: enrollmentResult,
        idempotentReplay: false,
      }
    }

    const allOwnerEnrollments = await ctx.db
      .query('learnM5CreatorTrackEnrollments')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEnrollmentsPerOwner + 1)
    if (allOwnerEnrollments.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEnrollmentsPerOwner) {
      return { ok: false, enabled: true, reason: 'enrollment_cap_exceeded', enrollment: null }
    }

    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
    const enrollmentId = `enr-${sha256CreatorTrackHex(`${userId}:${revRow.trackId}:${revRow.revisionId}`).slice(0, 20)}`
    const enrollmentDocId = await ctx.db.insert('learnM5CreatorTrackEnrollments', {
      userId,
      storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
      policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
      enrollmentId,
      trackId: revRow.trackId,
      revisionId: revRow.revisionId,
      revisionDocId: revRow._id,
      revisionNumber: revRow.revisionNumber,
      pricingModel: revRow.pricingModel,
      entitlementId: enrollmentResult.entitlementId,
      status: 'active',
      enrolledAtMs: nowMs,
      createdAt: nowMs,
      updatedAt: nowMs,
    })

    return {
      ok: true,
      enabled: true,
      enrollmentDocId,
      enrollmentId,
      trackId: revRow.trackId,
      revisionId: revRow.revisionId,
      revisionNumber: revRow.revisionNumber,
      enrollment: enrollmentResult,
      idempotentReplay: false,
    }
  },
})

// ============================================================================
// Mutations — Separate Creator Commerce, Entitlements & Settlement State Machine
// ============================================================================

export const configureCreatorTrackProduct = mutation({
  args: {
    productId: v.string(),
    trackId: v.string(),
    priceCents: v.number(),
    status: creatorTrackProductStatusValidator,
  },
  handler: async (ctx, args): Promise<ConfigureCreatorTrackProductResult> => {
    if (!isLearnM5PaidCreatorCommerceEnabled()) return creatorTracksCommerceDisabled()
    if (!isLearnM5OpenTrackSchemaEnabled()) return creatorTracksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.productId, 'productId')
    assertValidStableId(args.trackId, 'trackId')
    if (!Number.isSafeInteger(args.priceCents) || args.priceCents < CREATOR_TRACK_LIMITS.minPaidPriceCents || args.priceCents > CREATOR_TRACK_LIMITS.maxPaidPriceCents) {
      throw new LearnInputValidationError(`priceCents must be an integer in ${CREATOR_TRACK_LIMITS.minPaidPriceCents}..${CREATOR_TRACK_LIMITS.maxPaidPriceCents}`)
    }
    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const nowMs = Date.now()

    const [ownedDrafts, latestRevs] = await Promise.all([
      ctx.db.query('learnM5CreatorTrackDrafts').withIndex('by_userId_and_trackId', q => q.eq('userId', userId).eq('trackId', args.trackId)).take(1),
      ctx.db.query('learnM5CreatorTrackRevisions').withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', args.trackId)).order('desc').take(1),
    ])
    const ownsTrack = latestRevs[0] !== undefined
      ? latestRevs[0].authorUserId === userId
      : ownedDrafts.length > 0
    if (!ownsTrack) {
      return { ok: false, enabled: true, reason: 'track_not_owned', detail: 'Only the track creator can configure a paid commerce product.' }
    }
    if (latestRevs[0]) {
      const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [latestRevs[0]])
      if (evalRes.overflow) {
        return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: evalRes.overflowReason ?? 'Withdrawal authority unavailable.' }
      }
      const item = evalRes.evaluatedByRevisionId.get(latestRevs[0].revisionId)
      if (!item || item.suppressed || !item.available) {
        return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
      }
    }

    const existing = singleOrThrow(
      await ctx.db.query('learnM5CreatorTrackProducts').withIndex('by_productId', q => q.eq('productId', args.productId)).take(2),
      'creator track product',
    )
    if (existing && existing.userId !== userId) {
      throw new LearnAccessError('Creator track product belongs to another creator')
    }
    if (existing && existing.trackId !== args.trackId) {
      throw new LearnInputValidationError('Cannot reassign productId to a different trackId')
    }

    if (!existing) {
      const ownerProducts = await ctx.db
        .query('learnM5CreatorTrackProducts')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxProductsPerOwner + 1)
      if (ownerProducts.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxProductsPerOwner) {
        return { ok: false, enabled: true, reason: 'product_cap_exceeded', detail: 'Maximum commerce products per creator exceeded.' }
      }
      await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
      const productDocId = await ctx.db.insert('learnM5CreatorTrackProducts', {
        userId,
        storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        productId: args.productId,
        trackId: args.trackId,
        currency: 'USD',
        priceCents: args.priceCents,
        status: args.status,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
      return { ok: true, enabled: true, productDocId, productId: args.productId, trackId: args.trackId, currency: 'USD', priceCents: args.priceCents, status: args.status }
    }

    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)
    await ctx.db.patch(existing._id, {
      priceCents: args.priceCents,
      status: args.status,
      updatedAt: nowMs,
    })
    return { ok: true, enabled: true, productDocId: existing._id, productId: existing.productId, trackId: existing.trackId, currency: 'USD', priceCents: args.priceCents, status: args.status }
  },
})

export const recordCreatorTrackPurchaseEntitlement = mutation({
  args: {
    productId: v.string(),
    idempotencyKey: v.string(),
    expiresAtMs: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args): Promise<RecordCreatorTrackPurchaseEntitlementResult> => {
    if (!isLearnM5PaidCreatorCommerceEnabled()) return creatorTracksCommerceDisabled()
    if (!isLearnM5OpenTrackSchemaEnabled()) return creatorTracksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.productId, 'productId')
    assertValidIdempotencyKey(args.idempotencyKey, 'idempotencyKey')
    if (args.expiresAtMs !== undefined && args.expiresAtMs !== null && (!Number.isSafeInteger(args.expiresAtMs) || args.expiresAtMs < 0)) {
      throw new LearnInputValidationError('expiresAtMs must be a non-negative safe integer or null')
    }
    await resolveCreatorOwnerRowInTx(ctx, userId)

    const product = singleOrThrow(
      await ctx.db.query('learnM5CreatorTrackProducts').withIndex('by_productId', q => q.eq('productId', args.productId)).take(2),
      'creator track product',
    )
    if (!product) {
      return { ok: false, enabled: true, reason: 'product_not_found', detail: 'Creator track product not found.' }
    }
    if (product.status !== 'active') {
      return { ok: false, enabled: true, reason: 'product_inactive', detail: 'Creator track product is not active.' }
    }

    const latestRevs = await ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', product.trackId))
      .order('desc')
      .take(1)
    const latestRev = latestRevs[0]
    if (!latestRev || latestRev.pricingModel !== 'paid') {
      return { ok: false, enabled: true, reason: 'track_not_paid', detail: 'Target published track is not configured for paid creator commerce.' }
    }
    if (product.userId !== latestRev.authorUserId) {
      return { ok: false, enabled: true, reason: 'product_creator_mismatch', detail: 'Creator track product owner does not match the published track author.' }
    }

    const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [latestRev])
    if (evalRes.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: evalRes.overflowReason ?? 'Withdrawal authority unavailable.' }
    }
    const item = evalRes.evaluatedByRevisionId.get(latestRev.revisionId)
    if (!item || item.suppressed || !item.available) {
      return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
    }

    // Fail closed: public buyer mutations NEVER self-mint server-confirmed entitlements or creator settlements.
    // Authoritative activation requires independent payment processor confirmation via `confirmCreatorTrackPurchaseEntitlementInternal`.
    return {
      ok: false,
      enabled: true,
      reason: 'paid_commerce_confirmation_required',
      detail: 'Paid track purchases require independent server-verified payment processor confirmation before entitlement activation.',
    }
  },
})

export const confirmCreatorTrackPurchaseEntitlementInternal = internalMutation({
  args: {
    buyerUserId: v.string(),
    productId: v.string(),
    idempotencyKey: v.string(),
    paymentProvider: v.union(v.literal('stripe'), v.literal('polar')),
    paymentConfirmationId: v.string(),
    confirmedAmountCents: v.number(),
    confirmedCurrency: v.string(),
    expiresAtMs: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args): Promise<ConfirmCreatorTrackPurchaseEntitlementInternalResult> => {
    if (!isLearnM5PaidCreatorCommerceEnabled()) return creatorTracksCommerceDisabled()
    if (!isLearnM5OpenTrackSchemaEnabled()) return creatorTracksDisabled()
    const buyerUserId = args.buyerUserId.trim()
    if (buyerUserId.length < 3 || buyerUserId.length > 256 || !isSafeMicroLabText(buyerUserId)) {
      throw new LearnInputValidationError('buyerUserId must be a valid user tokenIdentifier')
    }
    assertValidStableId(args.productId, 'productId')
    assertValidIdempotencyKey(args.idempotencyKey, 'idempotencyKey')
    assertValidIdempotencyKey(args.paymentConfirmationId, 'paymentConfirmationId')
    if (!Number.isSafeInteger(args.confirmedAmountCents) || args.confirmedAmountCents < 0) {
      throw new LearnInputValidationError('confirmedAmountCents must be a non-negative safe integer')
    }
    if (!/^[A-Z]{3}$/u.test(args.confirmedCurrency)) {
      throw new LearnInputValidationError('confirmedCurrency must be a 3-letter ISO currency code')
    }
    if (args.expiresAtMs !== undefined && args.expiresAtMs !== null && (!Number.isSafeInteger(args.expiresAtMs) || args.expiresAtMs < 0)) {
      throw new LearnInputValidationError('expiresAtMs must be a non-negative safe integer or null')
    }
    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, buyerUserId)
    const nowMs = Date.now()

    // Deterministic idempotency & payment-confirmation deduplication (blocks double-grant,
    // cross-buyer/cross-product replay, and re-minting settlements from one confirmation ID).
    const confirmationEntitlementId = `ent-${sha256CreatorTrackHex(`payment:${args.paymentProvider}:${args.paymentConfirmationId}`).slice(0, 20)}`
    const [existingByKeyRows, existingByConfirmationRows] = await Promise.all([
      ctx.db.query('learnM5CreatorTrackEntitlements').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', args.idempotencyKey)).take(2),
      ctx.db.query('learnM5CreatorTrackEntitlements').withIndex('by_entitlementId', q => q.eq('entitlementId', confirmationEntitlementId)).take(2),
    ])
    const existingByKey = singleOrThrow(existingByKeyRows, 'purchase entitlement idempotency key')
    const existingByConfirmation = singleOrThrow(existingByConfirmationRows, 'purchase entitlement payment confirmation')
    if (existingByKey) {
      if (
        existingByKey.userId !== buyerUserId
        || existingByKey.productId !== args.productId
        || existingByKey.entitlementId !== confirmationEntitlementId
        || existingByKey.priceCents !== args.confirmedAmountCents
        || existingByKey.currency !== args.confirmedCurrency
      ) {
        throw new LearnAccessError('Entitlement idempotency key belongs to a different buyer, product, or confirmed payment')
      }
      const existingSale = singleOrThrow(
        await ctx.db.query('learnM5CreatorTrackSettlements').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `sale:${existingByKey.entitlementId}`)).take(2),
        'sale settlement',
      )
      return {
        ok: true,
        enabled: true,
        entitlementDocId: existingByKey._id,
        entitlement: toEntitlementDto(existingByKey),
        settlementId: existingSale?.settlementId ?? null,
        idempotentReplay: true,
      }
    }
    if (existingByConfirmation) {
      if (
        existingByConfirmation.userId !== buyerUserId
        || existingByConfirmation.productId !== args.productId
        || existingByConfirmation.priceCents !== args.confirmedAmountCents
        || existingByConfirmation.currency !== args.confirmedCurrency
      ) {
        throw new LearnAccessError('Payment confirmation ID is already bound to a different purchase entitlement')
      }
      const existingSale = singleOrThrow(
        await ctx.db.query('learnM5CreatorTrackSettlements').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `sale:${existingByConfirmation.entitlementId}`)).take(2),
        'sale settlement',
      )
      return {
        ok: true,
        enabled: true,
        entitlementDocId: existingByConfirmation._id,
        entitlement: toEntitlementDto(existingByConfirmation),
        settlementId: existingSale?.settlementId ?? null,
        idempotentReplay: true,
      }
    }

    const product = singleOrThrow(
      await ctx.db.query('learnM5CreatorTrackProducts').withIndex('by_productId', q => q.eq('productId', args.productId)).take(2),
      'creator track product',
    )
    if (!product) {
      return { ok: false, enabled: true, reason: 'product_not_found', detail: 'Creator track product not found.' }
    }
    if (product.status !== 'active') {
      return { ok: false, enabled: true, reason: 'product_inactive', detail: 'Creator track product is not active.' }
    }
    if (args.confirmedAmountCents !== product.priceCents || args.confirmedCurrency !== product.currency) {
      return {
        ok: false,
        enabled: true,
        reason: 'amount_currency_mismatch',
        detail: 'Server-confirmed payment amount or currency does not match the active creator product.',
      }
    }

    const latestRevs = await ctx.db
      .query('learnM5CreatorTrackRevisions')
      .withIndex('by_trackId_and_revisionNumber', q => q.eq('trackId', product.trackId))
      .order('desc')
      .take(1)
    const latestRev = latestRevs[0]
    if (!latestRev || latestRev.pricingModel !== 'paid') {
      return { ok: false, enabled: true, reason: 'track_not_paid', detail: 'Target published track is not configured for paid creator commerce.' }
    }
    if (product.userId !== latestRev.authorUserId) {
      return { ok: false, enabled: true, reason: 'product_creator_mismatch', detail: 'Creator track product owner does not match the published track author.' }
    }

    const evalRes = await evaluateRevisionRowsLiveInTx(ctx, [latestRev])
    if (evalRes.overflow) {
      return { ok: false, enabled: true, reason: 'withdrawal_authority_unavailable', detail: evalRes.overflowReason ?? 'Withdrawal authority unavailable.' }
    }
    const item = evalRes.evaluatedByRevisionId.get(latestRev.revisionId)
    if (!item || item.suppressed || !item.available) {
      return { ok: false, enabled: true, reason: 'source_withdrawn_suppressed', detail: CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE }
    }

    // Never double-grant an already active entitlement for the same (buyer, trackId).
    const existingForTrack = await ctx.db
      .query('learnM5CreatorTrackEntitlements')
      .withIndex('by_userId_and_trackId', q => q.eq('userId', buyerUserId).eq('trackId', product.trackId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner + 1)
    if (existingForTrack.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner) {
      return { ok: false, enabled: true, reason: 'entitlement_cap_exceeded', detail: 'Maximum entitlements per buyer exceeded.' }
    }
    const activeExisting = resolveEffectiveTrackEntitlement(existingForTrack, nowMs).activeEntitlement
    if (activeExisting) {
      const existingSale = singleOrThrow(
        await ctx.db.query('learnM5CreatorTrackSettlements').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `sale:${activeExisting.entitlementId}`)).take(2),
        'sale settlement',
      )
      return {
        ok: true,
        enabled: true,
        entitlementDocId: activeExisting._id,
        entitlement: toEntitlementDto(activeExisting),
        settlementId: existingSale?.settlementId ?? null,
        idempotentReplay: true,
      }
    }

    const ownerEntitlements = await ctx.db
      .query('learnM5CreatorTrackEntitlements')
      .withIndex('by_userId', q => q.eq('userId', buyerUserId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner + 1)
    if (ownerEntitlements.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner) {
      return { ok: false, enabled: true, reason: 'entitlement_cap_exceeded', detail: 'Maximum entitlements per buyer exceeded.' }
    }

    const activeCreatorRow = await resolveActiveCreatorUserRowInTx(ctx, product.userId)
    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)

    const entitlementId = confirmationEntitlementId
    const entitlementDocId = await ctx.db.insert('learnM5CreatorTrackEntitlements', {
      userId: buyerUserId,
      creatorUserId: product.userId,
      storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
      policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
      entitlementId,
      productId: product.productId,
      trackId: product.trackId,
      idempotencyKey: args.idempotencyKey,
      serverConfirmed: true,
      status: 'active',
      priceCents: product.priceCents,
      currency: product.currency,
      confirmedAtMs: nowMs,
      refundedAtMs: null,
      expiresAtMs: args.expiresAtMs ?? null,
      revision: 1,
      createdAt: nowMs,
      updatedAt: nowMs,
    })

    let settlementId: string | null = null
    if (activeCreatorRow) {
      const split = computeCreatorSettlementSplit(product.priceCents)
      settlementId = `stl-${sha256CreatorTrackHex(`sale:${entitlementId}`).slice(0, 20)}`
      await ctx.db.insert('learnM5CreatorTrackSettlements', {
        userId: product.userId,
        storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        settlementId,
        entitlementId,
        productId: product.productId,
        trackId: product.trackId,
        idempotencyKey: `sale:${entitlementId}`,
        entryKind: 'sale_credit',
        grossCents: split.grossCents,
        platformFeeCents: split.platformFeeCents,
        creatorNetCents: split.creatorNetCents,
        currency: product.currency,
        status: 'settled',
        recordedAtMs: nowMs,
        createdAt: nowMs,
        updatedAt: nowMs,
      })

      // Ensure creator's user row also has hasM5CreatorTrackRecords stamped for dataExport/accountDeletion parity.
      if (activeCreatorRow._id !== ownerRow._id && activeCreatorRow.hasM5CreatorTrackRecords !== true) {
        await ctx.db.patch(activeCreatorRow._id, { hasM5CreatorTrackRecords: true })
      }
    }

    const inserted = await ctx.db.get(entitlementDocId)
    if (!inserted) throw new LearnAccessError('Recorded entitlement could not be loaded')
    return {
      ok: true,
      enabled: true,
      entitlementDocId,
      entitlement: toEntitlementDto(inserted),
      settlementId,
      idempotentReplay: false,
    }
  },
})

export const transitionCreatorTrackEntitlement = mutation({
  args: {
    entitlementId: v.string(),
    nextStatus: creatorTrackEntitlementStatusValidator,
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args): Promise<TransitionCreatorTrackEntitlementResult> => {
    if (!isLearnM5PaidCreatorCommerceEnabled()) return creatorTracksCommerceDisabled()
    if (!isLearnM5OpenTrackSchemaEnabled()) return creatorTracksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    assertValidStableId(args.entitlementId, 'entitlementId')
    assertValidIdempotencyKey(args.idempotencyKey, 'idempotencyKey')
    const ownerRow = await resolveCreatorOwnerRowInTx(ctx, userId)
    const nowMs = Date.now()

    const entitlement = singleOrThrow(
      await ctx.db.query('learnM5CreatorTrackEntitlements').withIndex('by_entitlementId', q => q.eq('entitlementId', args.entitlementId)).take(2),
      'purchase entitlement',
    )
    if (!entitlement) {
      return { ok: false, enabled: true, reason: 'entitlement_not_found', detail: 'Purchase entitlement not found.' }
    }
    const isBuyer = entitlement.userId === userId
    const isCreator = entitlement.creatorUserId === userId
    if (!isBuyer && !isCreator) {
      throw new LearnAccessError('Entitlement access denied')
    }
    // Buyers cannot self-activate or revoke paid entitlements (creator/admin-only transitions).
    if (isBuyer && !isCreator && (args.nextStatus === 'active' || args.nextStatus === 'revoked')) {
      throw new LearnAccessError(
        args.nextStatus === 'active'
          ? 'Buyers cannot self-activate paid entitlements'
          : 'Buyers cannot revoke paid entitlements',
      )
    }

    const isRefundOrRevoke = args.nextStatus === 'refunded' || args.nextStatus === 'revoked'
    const expectedEntryKind = args.nextStatus === 'refunded'
      ? ('refund_debit' as const)
      : args.nextStatus === 'revoked'
        ? ('revocation_debit' as const)
        : null
    const settlementKey = `transition:${args.idempotencyKey}`

    // Deterministic idempotency check using args.idempotencyKey BEFORE any DB writes!
    const existingByKey = singleOrThrow(
      await ctx.db.query('learnM5CreatorTrackSettlements').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', settlementKey)).take(2),
      'entitlement transition settlement',
    )
    if (existingByKey) {
      if (existingByKey.entitlementId !== entitlement.entitlementId) {
        throw new LearnAccessError('Transition idempotency key belongs to a different entitlement')
      }
      if (expectedEntryKind === null || existingByKey.entryKind !== expectedEntryKind || entitlement.status !== args.nextStatus) {
        return {
          ok: false,
          enabled: true,
          reason: 'idempotency_key_conflict',
          detail: 'Transition idempotency key was already used for a different entitlement status.',
        }
      }
      return {
        ok: true,
        enabled: true,
        entitlement: toEntitlementDto(entitlement),
        settlementId: existingByKey.settlementId,
        idempotentReplay: true,
      }
    }

    const existingEntries = await ctx.db
      .query('learnM5CreatorTrackSettlements')
      .withIndex('by_entitlementId', q => q.eq('entitlementId', entitlement.entitlementId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxSettlementsPerEntitlement + 1)

    // Idempotent replay when already in target status (rejecting mismatched keys if a reversal settlement already exists).
    if (entitlement.status === args.nextStatus) {
      if (expectedEntryKind !== null) {
        const existingReversal = existingEntries.find(e => e.entryKind === expectedEntryKind)
        if (existingReversal) {
          return {
            ok: false,
            enabled: true,
            reason: 'idempotency_key_conflict',
            detail: 'Entitlement transition already settled under a different idempotency key.',
          }
        }
      }
      return {
        ok: true,
        enabled: true,
        entitlement: toEntitlementDto(entitlement),
        settlementId: null,
        idempotentReplay: true,
      }
    }

    if (!isEntitlementTransitionAllowed(entitlement.status, args.nextStatus) || (args.nextStatus === 'active' && entitlement.serverConfirmed !== true)) {
      return {
        ok: false,
        enabled: true,
        reason: 'invalid_state_transition',
        detail: `Transition "${entitlement.status}" -> "${args.nextStatus}" is prohibited.`,
      }
    }

    // Load buyer's track entitlements atomically BEFORE any DB write to enforce single active grant & safe enrollment rebinding!
    const buyerTrackEntitlements = await ctx.db
      .query('learnM5CreatorTrackEntitlements')
      .withIndex('by_userId_and_trackId', q => q.eq('userId', entitlement.userId).eq('trackId', entitlement.trackId))
      .take(M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner + 1)
    if (buyerTrackEntitlements.length > M5_CREATOR_TRACK_BOUNDED_LIMITS.maxEntitlementsPerOwner) {
      return {
        ok: false,
        enabled: true,
        reason: 'entitlement_cap_exceeded',
        detail: 'Maximum entitlements per buyer exceeded.',
      }
    }
    const otherActiveEntitlement = resolveEffectiveTrackEntitlement(
      buyerTrackEntitlements.filter(e => e._id !== entitlement._id),
      nowMs,
    ).activeEntitlement

    if (args.nextStatus === 'active' && otherActiveEntitlement !== null) {
      return {
        ok: false,
        enabled: true,
        reason: 'active_entitlement_conflict',
        detail: 'Buyer already holds another valid active entitlement for this track.',
      }
    }

    // Enforce settlement cap & deleted-creator guard atomically BEFORE any ctx.db.patch or ctx.db.insert!
    let existingReversalId: string | null = null
    let shouldInsertReversalSettlement = false
    let activeCreatorRow: Doc<'users'> | null = null
    if (isRefundOrRevoke) {
      const existingReversal = existingEntries.find(e => e.entryKind === 'refund_debit' || e.entryKind === 'revocation_debit')
      if (existingReversal) {
        existingReversalId = existingReversal.settlementId
      }
      else {
        if (existingEntries.length >= M5_CREATOR_TRACK_BOUNDED_LIMITS.maxSettlementsPerEntitlement) {
          return {
            ok: false,
            enabled: true,
            reason: 'settlement_cap_exceeded',
            detail: 'Maximum settlement ledger entries per entitlement exceeded.',
          }
        }
        activeCreatorRow = await resolveActiveCreatorUserRowInTx(ctx, entitlement.creatorUserId)
        if (activeCreatorRow) {
          shouldInsertReversalSettlement = true
        }
      }
    }

    const refundedAtMs = isRefundOrRevoke ? (entitlement.refundedAtMs ?? nowMs) : entitlement.refundedAtMs
    await ensureOwnerRowMarkedHasM5CreatorTrackRecords(ctx, ownerRow)

    await ctx.db.patch(entitlement._id, {
      status: args.nextStatus,
      refundedAtMs,
      revision: entitlement.revision + 1,
      updatedAt: nowMs,
    })

    // Reconcile paid track enrollment on refund/revocation/cancellation:
    // ONLY unenroll if bound to this entitlement AND no other valid active entitlement exists (otherwise rebind!).
    if (args.nextStatus === 'refunded' || args.nextStatus === 'revoked' || args.nextStatus === 'cancelled') {
      const buyerEnrollment = singleOrThrow(
        await ctx.db
          .query('learnM5CreatorTrackEnrollments')
          .withIndex('by_userId_and_trackId', q => q.eq('userId', entitlement.userId).eq('trackId', entitlement.trackId))
          .take(2),
        'buyer track enrollment',
      )
      if (buyerEnrollment && (buyerEnrollment.pricingModel === 'paid' || buyerEnrollment.entitlementId !== null)) {
        if (buyerEnrollment.entitlementId === entitlement.entitlementId || buyerEnrollment.entitlementId === null) {
          if (otherActiveEntitlement !== null) {
            await ctx.db.patch(buyerEnrollment._id, {
              entitlementId: otherActiveEntitlement.entitlementId,
              updatedAt: nowMs,
            })
          }
          else if (buyerEnrollment.status === 'active') {
            await ctx.db.patch(buyerEnrollment._id, { status: 'unenrolled', updatedAt: nowMs })
          }
        }
      }
    }

    let settlementId: string | null = existingReversalId
    if (shouldInsertReversalSettlement && expectedEntryKind !== null) {
      const split = computeCreatorSettlementSplit(entitlement.priceCents)
      settlementId = `stl-${sha256CreatorTrackHex(`${entitlement.entitlementId}:${settlementKey}`).slice(0, 20)}`
      await ctx.db.insert('learnM5CreatorTrackSettlements', {
        userId: entitlement.creatorUserId,
        storageVersion: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
        policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
        settlementId,
        entitlementId: entitlement.entitlementId,
        productId: entitlement.productId,
        trackId: entitlement.trackId,
        idempotencyKey: settlementKey,
        entryKind: expectedEntryKind,
        grossCents: -split.grossCents,
        platformFeeCents: -split.platformFeeCents,
        creatorNetCents: -split.creatorNetCents,
        currency: entitlement.currency,
        status: 'reversed',
        recordedAtMs: nowMs,
        createdAt: nowMs,
        updatedAt: nowMs,
      })
      if (activeCreatorRow && activeCreatorRow._id !== ownerRow._id && activeCreatorRow.hasM5CreatorTrackRecords !== true) {
        await ctx.db.patch(activeCreatorRow._id, { hasM5CreatorTrackRecords: true })
      }
    }

    const updated = await ctx.db.get(entitlement._id)
    if (!updated) throw new LearnAccessError('Updated entitlement could not be loaded')
    return {
      ok: true,
      enabled: true,
      entitlement: toEntitlementDto(updated),
      settlementId,
      idempotentReplay: false,
    }
  },
})
