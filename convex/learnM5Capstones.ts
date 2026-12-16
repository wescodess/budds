import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  mutation,
  pilotMutation,
  pilotQuery,
  query,
} from './lib/pilotSpaceFunctions'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { withLearnReadBudget } from './lib/learnV2AuthorityReads'
import { LEARN_M5_CAPSTONE_STORAGE_VERSION } from './lib/learnV2PersonalExportCollections'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import {
  CLOSED_OPPORTUNITY_PHASES,
  COMPETENCE_SIGNING_ENVELOPE_FORMAT,
  CREDENTIAL_REF_RE,
  KEY_ID_RE,
  LearnAccessError,
  M5_CAPSTONE_BOUNDED_LIMITS,
  SHA256_HEX_RE,
  STABLE_ID_RE,
  TERMINAL_OR_USED_OPPORTUNITY_PHASES,
  ZERO_SHA256_RE,
  appliedDisabled,
  assertM5TargetsOrdinaryInTx,
  assertPayloadCleanAgainstStoredAssessments,
  assertPublicProjectionAllowlist,
  bridgeDisabled,
  buildDeliverableFromRow,
  buildLocalSummaryFromRow,
  buildSourceAuthorityPinsFromLive,
  cmpUpdated,
  collectObjectiveStandard20GuardsInTx,
  collectVoidWithdrawalContextInTx,
  computeBridgeLocalReceiptSignature,
  deduplicateObjectives,
  deriveOpaqueOwnerKey,
  drainLearnM5CapstonesForAccountDeletion,
  evaluateAwardLineageLiveInTx,
  evaluateCompetenceLinkLiveInTx,
  evaluateRowWithdrawnUrls,
  isCapstoneRowSourceWithdrawnForExportInTx,
  linksDisabled,
  loadPublicKeyRegistryInTx,
  markOwnerHasM5CapstoneRecords,
  normalizeUniqueUrls,
  projectLearnM5CapstoneRowForOwnerExport,
  readIsolatedEnvSecret,
  resolveAuthoritativeSealedDefenseInTx,
  resolveObjectiveLadderLiveInTx,
  resolveOwnedScopeInTx,
  resolveOwnerUserRowInTx,
  resolvePrerequisiteObjectivesInTx,
  resolveServerApprovedPublicLabelsInTx,
  sanitizeEligibilityForLearner,
  singleOrThrow,
  toPrivateWorkspaceLabels,
  toSha256Hex,
  toStableId,
  unwrapEd25519PrivateKey,
  validateInputSourceUrls,
  validateOptionalSafeText,
  validatePersistedDefenseHandoffInTx,
  verifyBridgeLocalReceiptSignature,
  verifyLiveT0SourceSnapshotInTx,
  verifyOpportunityAssessmentPinsInTx,
  wrapEd25519PrivateKey,
  type AttachCapstoneDeliverableResult,
  type AwardCapstoneFromSealedDefenseResult,
  type CapstoneSourceAuthorityPin,
  type CapstoneWorkspacePrerequisiteDto,
  type CapstoneWorkspaceStateResult,
  type IssueCompetenceLinkResult,
  type ListOwnerCompetenceLinksResult,
  type OpenSealedDefenseHandoffResult,
  type RecordBridgeLocalReceiptResult,
  type RevokeCompetenceLinkResult,
  type RevokeCompetenceSigningKeyResult,
  type RotateCompetenceSigningKeyResult,
  type SnapCheck,
} from './lib/learnM5CapstonesHelpers'
import { encodeBase64Url, timingSafeEqualStrings } from '../shared/learn-m3-oauth-mcp'
import { isSafeMicroLabText } from '../shared/learn-m4-microlabs'
import {
  CAPSTONE_LIMITS,
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  LEARN_M5_CAPSTONE_MODE,
  assertCapstoneStandard20Clean,
  buildCompetenceVerificationUrl,
  capstoneDeliverableAttachmentSchema,
  capstoneLearnerDefenseSummarySchema,
  capstoneLocalLabSummarySchema,
  computeEvidenceCommitmentDigest,
  detectPublicLabelPrivacyViolation,
  evaluateCapstoneAwardEligibility,
  generateCompetenceSigningKeyPair,
  isAppliedCapstonesEnabled,
  isBridgeLocalVerificationEnabled,
  isVerifiableCompetenceLinksEnabled,
  projectLearnerSafeDefenseSummary,
  recordLocalCapstoneOutcome,
  signCompetenceCertificate,
  validateCapstoneStateTransition,
  type CapstoneLearnerDefenseSummary,
  type CapstonePrerequisiteRung,
  type CapstoneWithdrawalAuthority,
  type PublicCompetenceVerificationProjection,
} from '../shared/learn-m5-capstones'
import { LearnInputValidationError } from '../shared/learn-v2-errors'

export {
  M5_CAPSTONE_BOUNDED_LIMITS,
  computeBridgeLocalReceiptSignature,
  drainLearnM5CapstonesForAccountDeletion,
  isCapstoneRowSourceWithdrawnForExportInTx,
  markOwnerHasM5CapstoneRecords,
  projectLearnM5CapstoneRowForOwnerExport,
  type CapstoneSourceAuthorityPin,
}

// ============================================================================
// Pillar 1 — Applied Capstones, budds-bridge Local Receipts & Sealed Defense
// ============================================================================

export const getCapstoneWorkspaceState = pilotQuery({
  args: {
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    capstoneId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<CapstoneWorkspaceStateResult> => {
    if (!isAppliedCapstonesEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learningVoids', id: args.learningVoidId },
      ...(args.blueprintRevisionId !== undefined ? [{ table: 'learnBlueprintRevisions', id: args.blueprintRevisionId }] : []),
    ])
    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<CapstoneWorkspaceStateResult> => {
      await resolveOwnerUserRowInTx(budgetCtx, userId)
      const scope = await resolveOwnedScopeInTx(budgetCtx, userId, args.learningVoidId, args.blueprintRevisionId)
      if (!scope) return null

      const nowMs = Date.now()
      const [vid, revId] = [scope.learningVoid._id, scope.blueprintRevision._id]
      const [artifactsRaw, awardsRaw, linksRaw, milestonesRaw] = await Promise.all([
        budgetCtx.db
          .query('learnM5CapstoneArtifacts')
          .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid + 1),
        budgetCtx.db
          .query('learnM5CapstoneAwards')
          .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid + 1),
        budgetCtx.db
          .query('learnM5CompetenceLinks')
          .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('learningVoidId', vid).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner + 1),
        budgetCtx.db
          .query('learnMilestones')
          .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
            q.eq('userId', userId).eq('blueprintRevisionId', revId))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone + 1),
      ])
      if (
        artifactsRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid
        || awardsRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid
        || linksRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner
        || milestonesRaw.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone
      ) {
        return null
      }

      const sortedArtifacts = [...artifactsRaw].sort((a, b) => cmpUpdated(a, b, a.capstoneId, b.capstoneId))
      const primary = args.capstoneId
        ? (sortedArtifacts.find(a => a.capstoneId === args.capstoneId) ?? null)
        : (sortedArtifacts[0] ?? null)

      let latestReceipt: Doc<'learnM5CapstoneLocalReceipts'> | null = null
      if (primary) {
        const primaryReceipts = await budgetCtx.db
          .query('learnM5CapstoneLocalReceipts')
          .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', primary._id))
          .take(M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone + 1)
        if (primaryReceipts.length > M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone) return null
        // Restrict workspace receipt selection strictly to receipts matching the current artifact revision,
        // assessment revision, AND approvedTestManifestDigest (including cleared -> null).
        latestReceipt = [...primaryReceipts]
          .filter(r =>
            r.artifactRevision === primary.artifactRevision
            && r.assessmentRevision === primary.assessmentRevision
            && (r.approvedTestManifestDigest ?? null) === (primary.approvedTestManifestDigest ?? null))
          .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
      }

      const snapCache = new Map<string, SnapCheck>()
      const milestone = primary ? await budgetCtx.db.get(primary.milestoneId) : (milestonesRaw[0] ?? null)
      const objective = primary ? await budgetCtx.db.get(primary.objectiveId) : null

      let prerequisites: CapstoneWorkspacePrerequisiteDto[] = []
      let prereqObjectives: Doc<'learnObjectives'>[] = []
      let prereqOverflow = false
      let anyPrereqWithdrawn = false
      const candidateUrls: string[] = primary
        ? [...primary.sourceCanonicalUrls, ...(primary.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? [])]
        : []

      if (primary && milestone) {
        const prereqRes = await resolvePrerequisiteObjectivesInTx(budgetCtx, userId, revId, milestone._id, primary.objectiveId)
        prereqOverflow = prereqRes.overflow
        prereqObjectives = prereqRes.objectives
        if (!prereqOverflow) {
          prerequisites = await Promise.all(prereqRes.objectives.map(async (obj) => {
            const ladder = await resolveObjectiveLadderLiveInTx(budgetCtx, userId, scope.learningVoid, revId, obj._id, snapCache)
            if (ladder.overflow) prereqOverflow = true
            if (ladder.withdrawn) anyPrereqWithdrawn = true
            candidateUrls.push(...ladder.canonicalUrls)
            return {
              objectiveId: toStableId(String(obj._id)),
              rung: ladder.rung,
              liveReadiness: ladder.liveReadiness,
              evidenceAvailability: ladder.evidenceAvailability,
              label: obj.capability?.trim() || obj.title,
            }
          }))
          if (!prereqRes.objectives.some(o => o._id === primary.objectiveId)) {
            const targetLadder = await resolveObjectiveLadderLiveInTx(budgetCtx, userId, scope.learningVoid, revId, primary.objectiveId, snapCache)
            if (targetLadder.overflow) prereqOverflow = true
            if (targetLadder.withdrawn) anyPrereqWithdrawn = true
            candidateUrls.push(...targetLadder.canonicalUrls)
          }
        }
      }

      const matchingAward = primary?.capstoneAwardId ? (awardsRaw.find(a => a._id === primary.capstoneAwardId) ?? null) : null
      const awardPrereqObjectives: Doc<'learnObjectives'>[] = []
      let sealedDefenseSummary: CapstoneLearnerDefenseSummary | null = null
      let defenseOverflow = false
      let defenseWithdrawn = false

      if ((primary?.capstoneAwardId || primary?.lifecycleState === 'capstone_awarded') && !matchingAward) {
        defenseWithdrawn = true
      }
      if (matchingAward) {
        candidateUrls.push(...matchingAward.sourceCanonicalUrls, ...(matchingAward.sourceAuthorityPins?.map(p => p.canonicalUrl) ?? []))
        if (matchingAward.sourceSnapshotIds.length > CAPSTONE_LIMITS.maxSourceDependencies) {
          defenseOverflow = true
        }
        else {
          for (const snapId of matchingAward.sourceSnapshotIds) {
            const s = await verifyLiveT0SourceSnapshotInTx(budgetCtx, userId, scope.learningVoid, snapId, snapCache)
            if (s.overflow) defenseOverflow = true
            else if (!s.ok) defenseWithdrawn = true
            else if (s.canonicalUrl) candidateUrls.push(s.canonicalUrl)
          }
        }
        if (matchingAward.prerequisiteObjectiveIds.length > M5_CAPSTONE_BOUNDED_LIMITS.maxPrerequisitesPerMilestone) {
          prereqOverflow = true
        }
        else {
          const checkedPrereqIds = new Set(prereqObjectives.map(o => String(o._id)))
          for (const prereqObjId of matchingAward.prerequisiteObjectiveIds) {
            if (checkedPrereqIds.has(String(prereqObjId))) continue
            const storedObj = await budgetCtx.db.get(prereqObjId)
            if (storedObj && storedObj.userId === userId && storedObj.blueprintRevisionId === revId && !hasStoredPilotScope(storedObj)) {
              awardPrereqObjectives.push(storedObj)
            }
            const ladder = await resolveObjectiveLadderLiveInTx(budgetCtx, userId, scope.learningVoid, revId, prereqObjId, snapCache)
            if (ladder.overflow) prereqOverflow = true
            if (ladder.withdrawn) anyPrereqWithdrawn = true
            candidateUrls.push(...ladder.canonicalUrls)
          }
        }
      }

      const hasPersistedHandoffOrDefenseState = Boolean(
        primary
        && (
          primary.lifecycleState === 'defense_pending'
          || primary.lifecycleState === 'defense_scored'
          || primary.lifecycleState === 'capstone_awarded'
          || primary.defenseOpportunityId !== undefined
          || primary.defenseHandoffBinding !== undefined
          || primary.defenseHandoffOpenedAtMs !== undefined
          || primary.defenseSubmissionId !== undefined
          || primary.defenseAttemptId !== undefined
          || matchingAward !== null
        ),
      )

      if (primary && (primary.defenseSubmissionId !== undefined || primary.defenseAttemptId !== undefined)) {
        if (!primary.defenseSubmissionId || !primary.defenseAttemptId) {
          defenseWithdrawn = true
        }
        else if (
          matchingAward
          && (
            matchingAward.defenseSubmissionId !== primary.defenseSubmissionId
            || matchingAward.defenseAttemptId !== primary.defenseAttemptId
            || (matchingAward.defenseOpportunityId !== undefined && matchingAward.defenseOpportunityId !== primary.defenseOpportunityId)
          )
        ) {
          defenseWithdrawn = true
        }
        else {
          const def = await resolveAuthoritativeSealedDefenseInTx(
            budgetCtx,
            userId,
            scope.learningVoid,
            primary,
            primary.defenseSubmissionId,
            primary.defenseAttemptId,
            snapCache,
          )
          if (def.ok) {
            sealedDefenseSummary = projectLearnerSafeDefenseSummary(def.verdict)
            candidateUrls.push(...def.canonicalUrls)
            if (def.withdrawn) defenseWithdrawn = true
            if ((primary.lifecycleState === 'capstone_awarded' || matchingAward !== null) && !def.verdict.passed) {
              defenseWithdrawn = true
            }
          }
          else if (def.overflow) {
            defenseOverflow = true
          }
          else {
            defenseWithdrawn = true
          }
        }
      }
      else if (primary && matchingAward) {
        const def = await resolveAuthoritativeSealedDefenseInTx(
          budgetCtx,
          userId,
          scope.learningVoid,
          primary,
          matchingAward.defenseSubmissionId,
          matchingAward.defenseAttemptId,
          snapCache,
        )
        if (def.ok) {
          if (
            (matchingAward.defenseOpportunityId !== undefined && def.opportunityId !== matchingAward.defenseOpportunityId)
            || def.withdrawn
            || !def.verdict.passed
          ) {
            defenseWithdrawn = true
          }
          else {
            sealedDefenseSummary = projectLearnerSafeDefenseSummary(def.verdict)
            candidateUrls.push(...def.canonicalUrls)
          }
        }
        else if (def.overflow) {
          defenseOverflow = true
        }
        else {
          defenseWithdrawn = true
        }
      }
      else if (primary && hasPersistedHandoffOrDefenseState) {
        if (primary.lifecycleState === 'defense_scored' || primary.lifecycleState === 'capstone_awarded') {
          defenseWithdrawn = true
        }
        else {
          const handoff = await validatePersistedDefenseHandoffInTx(
            budgetCtx,
            userId,
            scope.learningVoid,
            primary,
            snapCache,
            { verifyLinkedOpportunityEvidence: true },
          )
          if (handoff.ok) {
            candidateUrls.push(...handoff.canonicalUrls)
            if (handoff.withdrawn) defenseWithdrawn = true
          }
          else if (handoff.overflow) {
            defenseOverflow = true
          }
          else {
            defenseWithdrawn = true
          }
        }
      }

      // Prefer an active competence link over previously revoked links so fresh reissuance immediately replaces revoked state.
      const latestLink = primary
        ? ([...linksRaw.filter(l => l.capstoneArtifactId === primary._id)].sort((a, b) => {
            const aActive = a.revocationState === 'active' ? 1 : 0
            const bActive = b.revocationState === 'active' ? 1 : 0
            if (aActive !== bActive) return bActive - aActive
            return cmpUpdated(a, b, a.credentialRef, b.credentialRef)
          })[0] ?? null)
        : null
      const publicVerification =
        latestLink && isVerifiableCompetenceLinksEnabled()
          ? await evaluateCompetenceLinkLiveInTx(budgetCtx, latestLink, nowMs)
          : null

      const backingSourceUrls = normalizeUniqueUrls(candidateUrls)
      const { liveAuthorityByUrl, voidWithdrawnUrls, overflow: voidOverflow } = await collectVoidWithdrawalContextInTx(
        budgetCtx,
        userId,
        scope.learningVoid,
        backingSourceUrls,
      )
      const primaryWithdrawn = primary
        ? evaluateRowWithdrawnUrls(primary.sourceCanonicalUrls, primary.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
        : new Set<string>()
      const awardWithdrawn = matchingAward
        ? evaluateRowWithdrawnUrls(matchingAward.sourceCanonicalUrls, matchingAward.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls)
        : new Set<string>()
      const mergedWithdrawn = new Set<string>([...voidWithdrawnUrls, ...primaryWithdrawn, ...awardWithdrawn])
      const authorityIncomplete = prereqOverflow || defenseOverflow || voidOverflow
      const withdrawalAuthority: CapstoneWithdrawalAuthority = authorityIncomplete
        ? { status: 'incomplete', reason: 'bounded_scan_overflow' }
        : { status: 'complete', withdrawnCanonicalUrls: [...mergedWithdrawn] }

      const withdrawnSourceDetected =
        authorityIncomplete
        || mergedWithdrawn.size > 0
        || anyPrereqWithdrawn
        || defenseWithdrawn
        || publicVerification?.reason === 'backing_source_withdrawn'
        || publicVerification?.reason === 'withdrawal_authority_unavailable'

      const capabilities = {
        appliedCapstones: isAppliedCapstonesEnabled(),
        bridgeLocalVerification: isBridgeLocalVerificationEnabled(),
        verifiableCompetenceLinks: isVerifiableCompetenceLinksEnabled(),
      }

      // Server-side workspace suppression: NEVER transmit source-dependent deliverable text, writeup excerpts,
      // labels, bridge metadata, defense details, or backing URLs when canonical withdrawal or incomplete authority fires.
      if (withdrawnSourceDetected || withdrawalAuthority.status !== 'complete') {
        const suppressedPublicVerification: PublicCompetenceVerificationProjection = Object.freeze({
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: null,
          status: authorityIncomplete ? ('unavailable' as const) : ('revoked' as const),
          verified: false as const,
          reason: authorityIncomplete ? ('withdrawal_authority_unavailable' as const) : ('backing_source_withdrawn' as const),
          reissuanceRequired: !authorityIncomplete,
          verifiedAt: nowMs,
        })
        return {
          enabled: true,
          contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
          capabilities,
          learningVoidId: vid,
          blueprintRevisionId: revId,
          milestoneId: primary?.milestoneId ?? milestone?._id ?? null,
          objectiveId: primary?.objectiveId ?? null,
          capstoneArtifactId: primary?._id ?? null,
          defenseOpportunityId: null,
          lifecycleState: primary?.lifecycleState ?? null,
          subjectTitle: 'Applied Capstones',
          milestoneTitle: 'Applied Milestone',
          capstoneTitle: 'Applied Capstone',
          capabilityLabel: 'Applied Milestone Competence',
          deliverable: null,
          writeup: null,
          localLabSummary: null,
          localBridgeMeta: null,
          prerequisites: [],
          sealedDefense: null,
          publicVerification: suppressedPublicVerification,
          withdrawalAuthority: authorityIncomplete
            ? withdrawalAuthority
            : { status: 'complete', withdrawnCanonicalUrls: [] },
          backingSourceUrls: [],
          revocationState: latestLink ? 'revoked' : null,
          previouslyRevokedOrWithdrawn: true,
          linkConsentEnabled: false,
          activeCredentialRef: null,
          awardsMastery: false,
          withdrawnSourceDetected: true,
          evaluatedAtMs: nowMs,
        }
      }

      const approvedCatalogLabels = milestone && objective ? await resolveServerApprovedPublicLabelsInTx(budgetCtx, milestone, objective) : null
      const privateLabels = milestone && objective ? toPrivateWorkspaceLabels(milestone, objective) : null
      const response: CapstoneWorkspaceStateResult = {
        enabled: true,
        contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        capabilities,
        learningVoidId: vid,
        blueprintRevisionId: revId,
        milestoneId: primary?.milestoneId ?? milestone?._id ?? null,
        objectiveId: primary?.objectiveId ?? null,
        capstoneArtifactId: primary?._id ?? null,
        defenseOpportunityId: primary?.defenseOpportunityId ?? null,
        lifecycleState: primary?.lifecycleState ?? null,
        subjectTitle: scope.learningVoid.title,
        milestoneTitle: approvedCatalogLabels?.milestoneTitle ?? matchingAward?.milestoneTitle ?? privateLabels?.milestoneTitle ?? milestone?.title ?? scope.learningVoid.title,
        capstoneTitle: primary?.title ?? milestone?.title ?? scope.learningVoid.title,
        capabilityLabel: approvedCatalogLabels?.capabilityLabel ?? matchingAward?.capabilityLabel ?? privateLabels?.capabilityLabel ?? objective?.title ?? 'Applied Milestone Competence',
        deliverable: primary ? buildDeliverableFromRow(primary) : null,
        writeup: primary?.writeupMeta ?? null,
        localLabSummary: latestReceipt && isBridgeLocalVerificationEnabled() ? buildLocalSummaryFromRow(latestReceipt) : null,
        localBridgeMeta:
          latestReceipt && isBridgeLocalVerificationEnabled()
            ? {
                ...(latestReceipt.workstationLabel ? { workstationLabel: latestReceipt.workstationLabel } : {}),
                ...(latestReceipt.bridgeVersion ? { bridgeVersion: latestReceipt.bridgeVersion } : {}),
                ...(latestReceipt.commandLabel ? { commandLabel: latestReceipt.commandLabel } : {}),
              }
            : null,
        prerequisites,
        sealedDefense: sealedDefenseSummary,
        publicVerification,
        withdrawalAuthority,
        backingSourceUrls,
        revocationState: latestLink?.revocationState ?? null,
        previouslyRevokedOrWithdrawn: latestLink?.previouslyRevokedOrWithdrawn ?? false,
        linkConsentEnabled: Boolean(latestLink && latestLink.revocationState === 'active' && publicVerification?.verified),
        activeCredentialRef: latestLink && latestLink.revocationState === 'active' ? latestLink.credentialRef : null,
        awardsMastery: primary?.lifecycleState === 'capstone_awarded',
        withdrawnSourceDetected: false,
        evaluatedAtMs: nowMs,
      }

      if (response.sealedDefense) capstoneLearnerDefenseSummarySchema.parse(response.sealedDefense)

      // Stored-content Learn Standard #20 check across the COMPLETE learner workspace projection (target + live & award prerequisites + defense opportunity rubric snapshots).
      const objectivesToGuard = deduplicateObjectives([objective, ...prereqObjectives, ...awardPrereqObjectives])
      const std20Guards = await collectObjectiveStandard20GuardsInTx(
        budgetCtx,
        userId,
        vid,
        revId,
        objectivesToGuard,
        matchingAward?.defenseOpportunityId ?? primary?.defenseOpportunityId,
      )
      assertPayloadCleanAgainstStoredAssessments(
        {
          subjectTitle: response.subjectTitle,
          milestoneTitle: response.milestoneTitle,
          capstoneTitle: response.capstoneTitle,
          capabilityLabel: response.capabilityLabel,
          deliverable: response.deliverable,
          writeup: response.writeup,
          localLabSummary: response.localLabSummary,
          localBridgeMeta: response.localBridgeMeta,
          prerequisites: response.prerequisites,
          sealedDefense: response.sealedDefense,
          publicVerification: response.publicVerification,
        },
        'Applied Capstone workspace response',
        std20Guards,
      )

      return response
    }, null)
  },
})

export const attachCapstoneDeliverable = pilotMutation({
  args: {
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    milestoneId: v.id('learnMilestones'),
    objectiveId: v.id('learnObjectives'),
    capstoneId: v.string(),
    kind: v.union(v.literal('github_repo'), v.literal('essay_writeup'), v.literal('case_study'), v.literal('incident_writeup'), v.literal('local_lab_run')),
    title: v.string(),
    summary: v.string(),
    artifactUrl: v.optional(v.string()),
    revisionPinKind: v.union(v.literal('git_commit_sha'), v.literal('content_sha256'), v.literal('snapshot_revision')),
    artifactRevision: v.string(),
    deliverableSha256: v.string(),
    approvedTestManifestDigest: v.optional(v.string()),
    sourceCanonicalUrls: v.optional(v.array(v.string())),
    writeupMeta: v.optional(v.object({ filename: v.string(), wordCountLabel: v.string(), updatedAtLabel: v.string(), excerpt: v.string() })),
  },
  handler: async (ctx, args): Promise<AttachCapstoneDeliverableResult> => {
    if (!isAppliedCapstonesEnabled()) return appliedDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learningVoids', id: args.learningVoidId },
      ...(args.blueprintRevisionId !== undefined ? [{ table: 'learnBlueprintRevisions', id: args.blueprintRevisionId }] : []),
      { table: 'learnMilestones', id: args.milestoneId },
      { table: 'learnObjectives', id: args.objectiveId },
    ])

    if (!STABLE_ID_RE.test(args.capstoneId) || !isSafeMicroLabText(args.capstoneId)) {
      throw new LearnInputValidationError('capstoneId must match bounded stable identifier format')
    }
    if (args.approvedTestManifestDigest !== undefined && (!SHA256_HEX_RE.test(args.approvedTestManifestDigest) || ZERO_SHA256_RE.test(args.approvedTestManifestDigest))) {
      throw new LearnInputValidationError('approvedTestManifestDigest must be a non-zero 64-char SHA-256 hex digest')
    }
    const sourceUrls = validateInputSourceUrls(args.sourceCanonicalUrls)
    const nowMs = Date.now()
    const ownerKey = await deriveOpaqueOwnerKey(userId)
    const deliverable = capstoneDeliverableAttachmentSchema.parse({
      mode: LEARN_M5_CAPSTONE_MODE,
      capstoneId: args.capstoneId,
      ownerKey,
      milestoneId: toStableId(String(args.milestoneId)),
      objectiveId: toStableId(String(args.objectiveId)),
      kind: args.kind,
      title: args.title,
      summary: args.summary,
      ...(args.artifactUrl !== undefined ? { artifactUrl: args.artifactUrl } : {}),
      revisionPinKind: args.revisionPinKind,
      artifactRevision: args.artifactRevision,
      deliverableSha256: args.deliverableSha256,
      attachedAtMs: nowMs,
    })
    const writeupMeta = args.writeupMeta !== undefined
      ? {
          filename: validateOptionalSafeText(args.writeupMeta.filename, 'writeupMeta.filename', 1, 160)!,
          wordCountLabel: validateOptionalSafeText(args.writeupMeta.wordCountLabel, 'writeupMeta.wordCountLabel', 1, 64)!,
          updatedAtLabel: validateOptionalSafeText(args.writeupMeta.updatedAtLabel, 'writeupMeta.updatedAtLabel', 1, 64)!,
          excerpt: validateOptionalSafeText(args.writeupMeta.excerpt, 'writeupMeta.excerpt', 1, CAPSTONE_LIMITS.maxSummaryLength)!,
        }
      : undefined
    assertCapstoneStandard20Clean(writeupMeta ? { deliverable, writeupMeta } : deliverable, 'Capstone deliverable and writeup')

    const scope = await resolveOwnedScopeInTx(ctx, userId, args.learningVoidId, args.blueprintRevisionId, args.milestoneId, args.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone resource access denied')

    const prereqRes = await resolvePrerequisiteObjectivesInTx(ctx, userId, scope.blueprintRevision._id, scope.milestone._id, scope.objective._id)
    if (prereqRes.overflow) throw new LearnAccessError('Applied Capstone prerequisite scan overflowed')
    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      deduplicateObjectives([scope.objective, ...prereqRes.objectives]),
    )
    assertPayloadCleanAgainstStoredAssessments(writeupMeta ? { deliverable, writeupMeta } : deliverable, 'Capstone deliverable and writeup', std20Guards)

    const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(ctx, userId, scope.learningVoid, sourceUrls)
    if (overflow || voidWithdrawnUrls.size > 0) {
      return { ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' }
    }
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(sourceUrls, liveAuthorityByUrl)

    const existing = singleOrThrow(
      await ctx.db
        .query('learnM5CapstoneArtifacts')
        .withIndex('by_userId_and_learningVoidId_and_capstoneId', q =>
          q.eq('userId', userId).eq('learningVoidId', scope.learningVoid._id).eq('capstoneId', deliverable.capstoneId))
        .take(2),
      'capstone artifact',
    )
    if (existing) {
      if (
        existing.blueprintRevisionId !== scope.blueprintRevision._id
        || existing.milestoneId !== scope.milestone._id
        || existing.objectiveId !== scope.objective._id
      ) {
        throw new LearnAccessError('capstoneId is already bound to a different blueprint scope')
      }
      if (existing.lifecycleState === 'defense_pending' || existing.lifecycleState === 'defense_scored' || existing.lifecycleState === 'capstone_awarded') {
        return {
          ok: false,
          enabled: true,
          awardsMastery: false,
          reason: 'capstone_locked_for_defense_or_award',
          lifecycleState: existing.lifecycleState,
        }
      }
    }
    else {
      const capCheck = await ctx.db
        .query('learnM5CapstoneArtifacts')
        .withIndex('by_userId_and_learningVoidId_and_blueprintRevisionId', q =>
          q.eq('userId', userId).eq('learningVoidId', scope.learningVoid._id))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid + 1)
      if (capCheck.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxCapstonesPerVoid) {
        return { ok: false, enabled: true, awardsMastery: false, reason: 'void_capstone_cap_exceeded' }
      }
    }

    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const nextRevision = (existing?.revision ?? 0) + 1
    const baseFields = {
      kind: deliverable.kind,
      title: deliverable.title,
      summary: deliverable.summary,
      revisionPinKind: deliverable.revisionPinKind,
      artifactRevision: deliverable.artifactRevision,
      deliverableSha256: deliverable.deliverableSha256,
      attachedAtMs: nowMs,
      lifecycleState: 'artifact_attached' as const,
      rightsDependent: sourceUrls.length > 0,
      sourceCanonicalUrls: sourceUrls,
      sourceAuthorityPins,
      revision: nextRevision,
      updatedAt: nowMs,
    }
    let capstoneArtifactId: Id<'learnM5CapstoneArtifacts'>
    if (existing) {
      // Explicitly pass `undefined` for omitted optional metadata so stale fields are cleared on replacement.
      await ctx.db.patch(existing._id, {
        ...baseFields,
        artifactUrl: deliverable.artifactUrl,
        writeupMeta,
        approvedTestManifestDigest: args.approvedTestManifestDigest,
      })
      capstoneArtifactId = existing._id
    }
    else {
      capstoneArtifactId = await ctx.db.insert('learnM5CapstoneArtifacts', {
        ...baseFields,
        ...(deliverable.artifactUrl !== undefined ? { artifactUrl: deliverable.artifactUrl } : {}),
        ...(writeupMeta !== undefined ? { writeupMeta } : {}),
        ...(args.approvedTestManifestDigest !== undefined ? { approvedTestManifestDigest: args.approvedTestManifestDigest } : {}),
        userId,
        learningVoidId: scope.learningVoid._id,
        blueprintRevisionId: scope.blueprintRevision._id,
        milestoneId: scope.milestone._id,
        objectiveId: scope.objective._id,
        storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
        contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        capstoneId: deliverable.capstoneId,
        ownerKey,
        mode: LEARN_M5_CAPSTONE_MODE,
        assessmentRevision: 1,
        createdAt: nowMs,
      })
    }

    return {
      ok: true,
      enabled: true,
      awardsMastery: false,
      capstoneArtifactId,
      capstoneId: deliverable.capstoneId,
      ownerKey,
      lifecycleState: 'artifact_attached',
      revision: nextRevision,
      deliverable,
    }
  },
})

export const recordBridgeLocalReceipt = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    localLabSummaryJson: v.string(),
    workstationLabel: v.optional(v.string()),
    bridgeVersion: v.optional(v.string()),
    commandLabel: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<RecordBridgeLocalReceiptResult> => {
    if (!isAppliedCapstonesEnabled() || !isBridgeLocalVerificationEnabled()) return bridgeDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [{ table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId }])

    if (typeof args.localLabSummaryJson !== 'string' || args.localLabSummaryJson.length === 0 || args.localLabSummaryJson.length > 8_192) {
      throw new LearnInputValidationError('localLabSummaryJson must be a bounded JSON payload')
    }
    let rawSummary: unknown
    try {
      rawSummary = JSON.parse(args.localLabSummaryJson)
    }
    catch {
      throw new LearnInputValidationError('localLabSummaryJson is malformed JSON')
    }
    assertCapstoneStandard20Clean(rawSummary, 'budds-bridge localLabSummary')
    const summary = capstoneLocalLabSummarySchema.parse(rawSummary)
    const workstationLabel = validateOptionalSafeText(args.workstationLabel, 'workstationLabel', 1, 120)
    const bridgeVersion = validateOptionalSafeText(args.bridgeVersion, 'bridgeVersion', 1, 80)
    const commandLabel = validateOptionalSafeText(args.commandLabel, 'commandLabel', 1, 200)
    assertCapstoneStandard20Clean({ summary, workstationLabel, bridgeVersion, commandLabel }, 'budds-bridge local receipt')

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone scope access denied')

    const prereqRes = await resolvePrerequisiteObjectivesInTx(ctx, userId, scope.blueprintRevision._id, scope.milestone._id, scope.objective._id)
    if (prereqRes.overflow) throw new LearnAccessError('Applied Capstone prerequisite scan overflowed')
    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      deduplicateObjectives([scope.objective, ...prereqRes.objectives]),
      artifact.defenseOpportunityId,
    )
    assertPayloadCleanAgainstStoredAssessments({ summary, workstationLabel, bridgeVersion, commandLabel }, 'budds-bridge local receipt', std20Guards)

    const existingReceipt = singleOrThrow(
      await ctx.db
        .query('learnM5CapstoneLocalReceipts')
        .withIndex('by_userId_and_capstoneArtifactId_and_idempotencyKey', q =>
          q.eq('userId', userId).eq('capstoneArtifactId', artifact._id).eq('idempotencyKey', summary.idempotencyKey))
        .take(2),
      'bridge local receipt',
    )
    if (existingReceipt) {
      const samePayload =
        existingReceipt.ownerKey === summary.ownerKey
        && existingReceipt.capstoneId === summary.capstoneId
        && toStableId(String(existingReceipt.objectiveId)) === summary.objectiveId
        && existingReceipt.artifactRevision === summary.artifactRevision
        && existingReceipt.approvedTestManifestDigest === summary.approvedTestManifestDigest
        && existingReceipt.assessmentRevision === summary.assessmentRevision
        && existingReceipt.runner === summary.runner
        && existingReceipt.passedCount === summary.passedCount
        && existingReceipt.failedCount === summary.failedCount
        && existingReceipt.stdoutSha256 === summary.stdoutSha256
        && existingReceipt.diffStats.filesChanged === summary.diffStats.filesChanged
        && existingReceipt.diffStats.insertions === summary.diffStats.insertions
        && existingReceipt.diffStats.deletions === summary.diffStats.deletions
        && existingReceipt.executedAtMs === summary.executedAtMs
        && existingReceipt.signedAtMs === summary.signedAtMs
        && existingReceipt.expiresAtMs === summary.expiresAtMs
        && timingSafeEqualStrings(existingReceipt.bridgeSignature, summary.signature)
      if (!samePayload) throw new LearnInputValidationError('Conflicting budds-bridge receipt payload for existing idempotencyKey')
      if (!(await verifyBridgeLocalReceiptSignature(summary))) {
        return { ok: false, enabled: true, awardsMastery: false, reason: 'bridge_signature_unverified' }
      }
      const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(
        ctx,
        userId,
        scope.learningVoid,
        artifact.sourceCanonicalUrls,
      )
      if (overflow || evaluateRowWithdrawnUrls(artifact.sourceCanonicalUrls, artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
        return { ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' }
      }
      return {
        ok: true,
        enabled: true,
        idempotentReplay: true,
        awardsMastery: false,
        receiptId: existingReceipt._id,
        lifecycleState: artifact.lifecycleState,
        allLocalTestsPassed: existingReceipt.allLocalTestsPassed,
        idempotencyKey: existingReceipt.idempotencyKey,
        nextRequiredAction: 'start_sealed_defense',
      }
    }

    if (!artifact.approvedTestManifestDigest) {
      return { ok: false, enabled: true, awardsMastery: false, reason: 'approved_test_manifest_not_pinned' }
    }
    const nowMs = Date.now()
    const outcome = recordLocalCapstoneOutcome({
      currentState: artifact.lifecycleState,
      expectedOwnerKey: artifact.ownerKey,
      expectedCapstoneId: artifact.capstoneId,
      expectedObjectiveId: toStableId(String(artifact.objectiveId)),
      expectedArtifactRevision: artifact.artifactRevision,
      expectedApprovedTestManifestDigest: artifact.approvedTestManifestDigest,
      expectedAssessmentRevision: artifact.assessmentRevision,
      nowMs,
      bridgeSignatureVerified: await verifyBridgeLocalReceiptSignature(summary),
      localLabSummary: summary,
    })
    if (!outcome.accepted) return { ok: false, enabled: true, awardsMastery: false, reason: outcome.reason, outcome }

    const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(
      ctx,
      userId,
      scope.learningVoid,
      artifact.sourceCanonicalUrls,
    )
    if (overflow || evaluateRowWithdrawnUrls(artifact.sourceCanonicalUrls, artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
      return { ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' }
    }
    const existingCount = await ctx.db
      .query('learnM5CapstoneLocalReceipts')
      .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', artifact._id))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone + 1)
    if (existingCount.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxLocalReceiptsPerCapstone) {
      return { ok: false, enabled: true, awardsMastery: false, reason: 'local_receipt_cap_exceeded' }
    }

    // Award separation: stamps `awardsMastery: false` and advances ONLY to `local_outcome_recorded`.
    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const receiptId = await ctx.db.insert('learnM5CapstoneLocalReceipts', {
      userId,
      learningVoidId: artifact.learningVoidId,
      blueprintRevisionId: artifact.blueprintRevisionId,
      capstoneArtifactId: artifact._id,
      objectiveId: artifact.objectiveId,
      storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
      contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      lane: 'budds_bridge',
      capstoneId: artifact.capstoneId,
      ownerKey: artifact.ownerKey,
      artifactRevision: summary.artifactRevision,
      approvedTestManifestDigest: summary.approvedTestManifestDigest,
      assessmentRevision: summary.assessmentRevision,
      idempotencyKey: summary.idempotencyKey,
      runner: summary.runner,
      passedCount: summary.passedCount,
      failedCount: summary.failedCount,
      allLocalTestsPassed: outcome.allLocalTestsPassed,
      stdoutSha256: summary.stdoutSha256,
      diffStats: summary.diffStats,
      executedAtMs: summary.executedAtMs,
      signedAtMs: summary.signedAtMs,
      expiresAtMs: summary.expiresAtMs,
      bridgeSignature: summary.signature,
      ...(workstationLabel !== undefined ? { workstationLabel } : {}),
      ...(bridgeVersion !== undefined ? { bridgeVersion } : {}),
      ...(commandLabel !== undefined ? { commandLabel } : {}),
      awardsMastery: false,
      createdAt: nowMs,
    })
    await ctx.db.patch(artifact._id, { lifecycleState: 'local_outcome_recorded', revision: artifact.revision + 1, updatedAt: nowMs })
    return {
      ok: true,
      enabled: true,
      idempotentReplay: false,
      awardsMastery: false,
      receiptId,
      lifecycleState: 'local_outcome_recorded',
      allLocalTestsPassed: outcome.allLocalTestsPassed,
      idempotencyKey: summary.idempotencyKey,
      nextRequiredAction: outcome.nextRequiredAction,
      outcome,
    }
  },
})

export const openSealedDefenseHandoff = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    defenseOpportunityId: v.id('learnAssessmentOpportunities'),
  },
  handler: async (ctx, args): Promise<OpenSealedDefenseHandoffResult> => {
    if (!isAppliedCapstonesEnabled()) return appliedDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId },
      { table: 'learnAssessmentOpportunities', id: args.defenseOpportunityId },
    ])

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope) throw new LearnAccessError('Applied Capstone scope access denied')

    // Validate the authoritative Phase C defense opportunity belongs to this owner/void/blueprint/objective.
    const opportunity = await ctx.db.get(args.defenseOpportunityId)
    if (
      !opportunity
      || opportunity.userId !== userId
      || hasStoredPilotScope(opportunity)
      || opportunity.scopeKind !== 'v2'
      || opportunity.learningVoidId !== artifact.learningVoidId
      || opportunity.blueprintRevisionId !== artifact.blueprintRevisionId
      || opportunity.objectiveId !== artifact.objectiveId
      || opportunity.evidenceStatus !== 'available'
      || opportunity.invalidatedAt !== undefined
      || opportunity.operationalEligibility === 'blocked'
      || opportunity.pilotDeliveryDeniedAt !== undefined
      || opportunity.pilotLearnerCancelledAt !== undefined
      || CLOSED_OPPORTUNITY_PHASES.has(opportunity.phase)
    ) {
      return {
        ok: false,
        enabled: true,
        awardsMastery: false,
        reason: 'defense_opportunity_unavailable',
        lifecycleState: artifact.lifecycleState,
      }
    }

    if (artifact.lifecycleState === 'defense_pending') {
      if (artifact.defenseOpportunityId !== opportunity._id) {
        return {
          ok: false,
          enabled: true,
          awardsMastery: false,
          reason: 'defense_opportunity_already_bound',
          lifecycleState: artifact.lifecycleState,
        }
      }
      const handoff = await validatePersistedDefenseHandoffInTx(
        ctx,
        userId,
        scope.learningVoid,
        artifact,
        new Map<string, SnapCheck>(),
        { verifyLinkedOpportunityEvidence: true },
      )
      if (!handoff.ok) {
        if (handoff.overflow) return { ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' }
        return {
          ok: false,
          enabled: true,
          awardsMastery: false,
          reason: 'defense_opportunity_unavailable',
          lifecycleState: artifact.lifecycleState,
        }
      }
      const replayUrls = normalizeUniqueUrls([...artifact.sourceCanonicalUrls, ...handoff.canonicalUrls])
      const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(
        ctx,
        userId,
        scope.learningVoid,
        replayUrls,
      )
      if (
        overflow
        || handoff.withdrawn
        || voidWithdrawnUrls.size > 0
        || evaluateRowWithdrawnUrls(artifact.sourceCanonicalUrls, artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0
      ) {
        return { ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' }
      }
      return {
        ok: true,
        enabled: true,
        idempotentReplay: true,
        awardsMastery: false,
        capstoneArtifactId: artifact._id,
        defenseOpportunityId: opportunity._id,
        defenseHandoffOpenedAtMs: artifact.defenseHandoffOpenedAtMs,
        lifecycleState: 'defense_pending',
        revision: artifact.revision,
      }
    }

    const oppPinCheck = await verifyOpportunityAssessmentPinsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      artifact.blueprintRevisionId,
      artifact.objectiveId,
      opportunity,
    )
    if (!oppPinCheck.ok) {
      return {
        ok: false,
        enabled: true,
        awardsMastery: false,
        reason: 'defense_opportunity_unavailable',
        lifecycleState: artifact.lifecycleState,
      }
    }

    if (opportunity.submissionId !== undefined || TERMINAL_OR_USED_OPPORTUNITY_PHASES.has(opportunity.phase)) {
      return {
        ok: false,
        enabled: true,
        awardsMastery: false,
        reason: 'defense_opportunity_already_submitted_or_closed',
        lifecycleState: artifact.lifecycleState,
      }
    }

    const transition = validateCapstoneStateTransition(artifact.lifecycleState, 'defense_pending')
    if (!transition.allowed) {
      return {
        ok: false,
        enabled: true,
        awardsMastery: false,
        reason: transition.reason,
        lifecycleState: artifact.lifecycleState,
      }
    }

    // Single-use opportunity binding check: no other artifact or award may bind the same defense opportunity.
    const [existingArtifacts, existingAwards] = await Promise.all([
      ctx.db
        .query('learnM5CapstoneArtifacts')
        .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', opportunity._id))
        .take(2),
      ctx.db
        .query('learnM5CapstoneAwards')
        .withIndex('by_userId_and_defenseOpportunityId', q => q.eq('userId', userId).eq('defenseOpportunityId', opportunity._id))
        .take(1),
    ])
    if (existingArtifacts.some(row => row._id !== artifact._id) || existingAwards.length > 0) {
      return {
        ok: false,
        enabled: true,
        awardsMastery: false,
        reason: 'defense_opportunity_already_bound',
        lifecycleState: artifact.lifecycleState,
      }
    }

    const { liveAuthorityByUrl, voidWithdrawnUrls, overflow } = await collectVoidWithdrawalContextInTx(
      ctx,
      userId,
      scope.learningVoid,
      artifact.sourceCanonicalUrls,
    )
    if (overflow || evaluateRowWithdrawnUrls(artifact.sourceCanonicalUrls, artifact.sourceAuthorityPins, liveAuthorityByUrl, voidWithdrawnUrls).size > 0) {
      return { ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' }
    }

    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const nowMs = Date.now()
    const nextRevision = artifact.revision + 1
    await ctx.db.patch(artifact._id, {
      lifecycleState: 'defense_pending',
      defenseOpportunityId: opportunity._id,
      defenseHandoffOpenedAtMs: nowMs,
      defenseHandoffBinding: {
        capstoneId: artifact.capstoneId,
        artifactRevision: artifact.artifactRevision,
        deliverableSha256: artifact.deliverableSha256,
        assessmentRevision: artifact.assessmentRevision,
        openedAtMs: nowMs,
      },
      revision: nextRevision,
      updatedAt: nowMs,
    })
    return {
      ok: true,
      enabled: true,
      idempotentReplay: false,
      awardsMastery: false,
      capstoneArtifactId: artifact._id,
      defenseOpportunityId: opportunity._id,
      defenseHandoffOpenedAtMs: nowMs,
      lifecycleState: 'defense_pending',
      revision: nextRevision,
    }
  },
})

export const awardCapstoneFromSealedDefense = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    defenseSubmissionId: v.id('learnResponses'),
    defenseAttemptId: v.id('masteryAttempts'),
  },
  handler: async (ctx, args): Promise<AwardCapstoneFromSealedDefenseResult> => {
    if (!isAppliedCapstonesEnabled()) return appliedDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      { table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId },
      { table: 'learnResponses', id: args.defenseSubmissionId },
      { table: 'masteryAttempts', id: args.defenseAttemptId },
    ])

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone scope access denied')

    if (artifact.lifecycleState === 'capstone_awarded') {
      const existingAward = artifact.capstoneAwardId ? await ctx.db.get(artifact.capstoneAwardId) : null
      if (
        !existingAward
        || existingAward.userId !== userId
        || existingAward.capstoneArtifactId !== artifact._id
        || existingAward.defenseSubmissionId !== args.defenseSubmissionId
        || existingAward.defenseAttemptId !== args.defenseAttemptId
        || (existingAward.defenseOpportunityId !== undefined && existingAward.defenseOpportunityId !== artifact.defenseOpportunityId)
      ) {
        return { ok: false, enabled: true, awarded: false, reason: 'terminal_state_locked', lifecycleState: artifact.lifecycleState }
      }

      // Live persisted-defense, unified lineage/withdrawal, and stored-assessment #20 checks MUST pass BEFORE replaying any award labels!
      const replaySnapCache = new Map<string, SnapCheck>()
      const replayDefenseRes = await resolveAuthoritativeSealedDefenseInTx(
        ctx,
        userId,
        scope.learningVoid,
        artifact,
        args.defenseSubmissionId,
        args.defenseAttemptId,
        replaySnapCache,
      )
      if (!replayDefenseRes.ok) {
        return {
          ok: false,
          enabled: true,
          awarded: false,
          reason: replayDefenseRes.overflow ? 'withdrawal_authority_unavailable' : replayDefenseRes.reason,
          lifecycleState: artifact.lifecycleState,
        }
      }
      if (existingAward.defenseOpportunityId !== undefined && existingAward.defenseOpportunityId !== replayDefenseRes.opportunityId) {
        return {
          ok: false,
          enabled: true,
          awarded: false,
          reason: 'defense_opportunity_mismatch',
          lifecycleState: artifact.lifecycleState,
        }
      }

      const replayLineage = await evaluateAwardLineageLiveInTx(ctx, userId, scope.learningVoid, {
        blueprintRevisionId: existingAward.blueprintRevisionId,
        milestoneId: existingAward.milestoneId,
        objectiveId: existingAward.objectiveId,
        artifact,
        defenseOpportunityId: existingAward.defenseOpportunityId ?? replayDefenseRes.opportunityId,
        defenseSubmissionId: args.defenseSubmissionId,
        defenseAttemptId: args.defenseAttemptId,
        requirePassedDefense: true,
        prevalidatedDefense: replayDefenseRes,
        prerequisiteObjectiveIds: existingAward.prerequisiteObjectiveIds,
        sourceSnapshotIds: existingAward.sourceSnapshotIds,
        sourceCanonicalUrls: existingAward.sourceCanonicalUrls,
        sourceAuthorityPins: existingAward.sourceAuthorityPins,
        extraSnapshotIds: replayDefenseRes.snapshotIds,
        snapCache: replaySnapCache,
      })
      if (replayLineage.livePrereqObjectives.length === 0) {
        return { ok: false, enabled: true, awarded: false, reason: 'prerequisites_unavailable', lifecycleState: artifact.lifecycleState }
      }
      if (replayLineage.overflow || replayLineage.anyEvidenceWithdrawn || replayLineage.withdrawnCount > 0 || replayDefenseRes.withdrawn) {
        return {
          ok: false,
          enabled: true,
          awarded: false,
          reason: replayLineage.overflow ? 'withdrawal_authority_unavailable' : 'source_withdrawn_suppressed',
          lifecycleState: artifact.lifecycleState,
        }
      }
      if (!replayLineage.defenseAuthoritative || !replayDefenseRes.verdict.passed) {
        return { ok: false, enabled: true, awarded: false, reason: 'defense_not_passed', lifecycleState: artifact.lifecycleState }
      }
      if (!replayLineage.phaseELadderReady || !replayLineage.allPrerequisitesRetained) {
        return { ok: false, enabled: true, awarded: false, reason: 'phase_e_ladder_not_ready', lifecycleState: artifact.lifecycleState }
      }
      if (existingAward.rightsDependent && replayLineage.backingSourceUrls.length === 0) {
        return { ok: false, enabled: true, awarded: false, reason: 'source_withdrawn_suppressed', lifecycleState: artifact.lifecycleState }
      }

      const replayObjectivesToGuard = deduplicateObjectives([scope.objective, ...replayLineage.allPrereqObjectives])
      const replayStd20Guards = await collectObjectiveStandard20GuardsInTx(
        ctx,
        userId,
        scope.learningVoid._id,
        scope.blueprintRevision._id,
        replayObjectivesToGuard,
        existingAward.defenseOpportunityId ?? replayDefenseRes.opportunityId,
      )
      if (replayStd20Guards.overflow) {
        return { ok: false, enabled: true, awarded: false, reason: 'standard_20_scan_overflow', lifecycleState: artifact.lifecycleState }
      }
      if (
        detectPublicLabelPrivacyViolation(existingAward.capabilityLabel) !== null
        || detectPublicLabelPrivacyViolation(existingAward.milestoneTitle) !== null
      ) {
        return { ok: false, enabled: true, awarded: false, reason: 'label_privacy_or_policy_violation', lifecycleState: artifact.lifecycleState }
      }
      try {
        assertPayloadCleanAgainstStoredAssessments(
          {
            deliverable: buildDeliverableFromRow(artifact),
            writeupMeta: artifact.writeupMeta ?? null,
            capabilityLabel: existingAward.capabilityLabel,
            milestoneTitle: existingAward.milestoneTitle,
          },
          'Applied Capstone award replay payload',
          replayStd20Guards,
        )
      }
      catch {
        return { ok: false, enabled: true, awarded: false, reason: 'standard_20_violation', lifecycleState: artifact.lifecycleState }
      }

      return {
        ok: true,
        enabled: true,
        awarded: true,
        idempotentReplay: true,
        capstoneAwardId: existingAward._id,
        lifecycleState: 'capstone_awarded',
        evidenceCommitmentDigest: existingAward.evidenceCommitmentDigest,
        awardedAtMs: existingAward.awardedAtMs,
        capabilityLabel: existingAward.capabilityLabel,
        milestoneTitle: existingAward.milestoneTitle,
      }
    }
    if (artifact.lifecycleState !== 'defense_pending' && artifact.lifecycleState !== 'defense_scored') {
      return {
        ok: false,
        enabled: true,
        awarded: false,
        reason: 'defense_gate_skip_not_allowed',
        lifecycleState: artifact.lifecycleState,
      }
    }
    if (
      artifact.lifecycleState === 'defense_scored'
      && ((artifact.defenseSubmissionId && artifact.defenseSubmissionId !== args.defenseSubmissionId)
        || (artifact.defenseAttemptId && artifact.defenseAttemptId !== args.defenseAttemptId))
    ) {
      return {
        ok: false,
        enabled: true,
        awarded: false,
        reason: 'defense_attempt_already_bound',
        lifecycleState: artifact.lifecycleState,
      }
    }

    const privateLabels = toPrivateWorkspaceLabels(scope.milestone, scope.objective)
    if (!privateLabels) {
      return {
        ok: false,
        enabled: true,
        awarded: false,
        reason: 'label_privacy_or_policy_violation',
        lifecycleState: artifact.lifecycleState,
      }
    }

    const snapCache = new Map<string, SnapCheck>()
    const defenseRes = await resolveAuthoritativeSealedDefenseInTx(
      ctx,
      userId,
      scope.learningVoid,
      artifact,
      args.defenseSubmissionId,
      args.defenseAttemptId,
      snapCache,
    )
    if (!defenseRes.ok) {
      return { ok: false, enabled: true, awarded: false, reason: defenseRes.reason, lifecycleState: artifact.lifecycleState }
    }

    // Unified bounded persisted-defense, T0, prerequisite ladder/excerpt, and canonical withdrawal evaluator.
    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, scope.learningVoid, {
      blueprintRevisionId: scope.blueprintRevision._id,
      milestoneId: scope.milestone._id,
      objectiveId: scope.objective._id,
      artifact,
      defenseOpportunityId: defenseRes.opportunityId,
      defenseSubmissionId: args.defenseSubmissionId,
      defenseAttemptId: args.defenseAttemptId,
      prevalidatedDefense: defenseRes,
      sourceSnapshotIds: defenseRes.snapshotIds,
      sourceCanonicalUrls: artifact.sourceCanonicalUrls,
      sourceAuthorityPins: artifact.sourceAuthorityPins,
      snapCache,
    })
    if (lineage.livePrereqObjectives.length === 0) {
      return { ok: false, enabled: true, awarded: false, reason: 'prerequisites_unavailable', lifecycleState: artifact.lifecycleState }
    }

    const allUrls = normalizeUniqueUrls([...artifact.sourceCanonicalUrls, ...defenseRes.canonicalUrls, ...lineage.backingSourceUrls])
    if (lineage.combinedSnapshotIds.length > CAPSTONE_LIMITS.maxSourceDependencies || allUrls.length > CAPSTONE_LIMITS.maxSourceDependencies) {
      return { ok: false, enabled: true, awarded: false, reason: 'source_dependency_cap_exceeded', lifecycleState: artifact.lifecycleState }
    }
    if (lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0 || defenseRes.withdrawn) {
      return {
        ok: false,
        enabled: true,
        awarded: false,
        reason: lineage.overflow ? 'withdrawal_authority_unavailable' : 'source_withdrawn_suppressed',
        lifecycleState: artifact.lifecycleState,
      }
    }

    // Stored-assessment Learn Standard #20 echo guard across target + prerequisite objectives and defense opportunity rubric snapshots.
    const objectivesToGuard = deduplicateObjectives([scope.objective, ...lineage.allPrereqObjectives])
    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      objectivesToGuard,
      defenseRes.opportunityId,
    )
    const deliverable = buildDeliverableFromRow(artifact)
    assertPayloadCleanAgainstStoredAssessments(
      {
        deliverable,
        writeupMeta: artifact.writeupMeta ?? null,
        capabilityLabel: privateLabels.capabilityLabel,
        milestoneTitle: privateLabels.milestoneTitle,
      },
      'Applied Capstone award payload',
      std20Guards,
    )

    const milestonePrerequisites: CapstonePrerequisiteRung[] = lineage.prereqLadders.map(l => ({
      objectiveId: toStableId(String(l.objectiveId)),
      rung: l.rung,
      liveReadiness: l.liveReadiness,
      evidenceAvailability: l.evidenceAvailability,
    }))
    const nowMs = Date.now()
    const rawEligibility = evaluateCapstoneAwardEligibility({
      currentState: 'defense_scored',
      evaluatedAt: nowMs,
      phaseEMasteryState: lineage.targetLadder.liveReadiness
        ? lineage.targetLadder.rung
        : (lineage.targetLadder.rung === 'retained' ? 'needs_review' : lineage.targetLadder.rung),
      deliverable,
      milestonePrerequisites,
      sealedDefense: defenseRes.verdict,
      capabilityLabel: privateLabels.capabilityLabel,
      milestoneTitle: privateLabels.milestoneTitle,
      withdrawalAuthority: lineage.withdrawalAuthority,
      ...(std20Guards.heldOutTexts.length > 0 ? { heldOutTexts: [...std20Guards.heldOutTexts] } : {}),
    })
    const eligibility = sanitizeEligibilityForLearner(rawEligibility)

    await markOwnerHasM5CapstoneRecords(ctx, userId)
    if (!eligibility.eligible) {
      if (artifact.lifecycleState === 'defense_pending') {
        await ctx.db.patch(artifact._id, {
          lifecycleState: 'defense_scored',
          defenseSubmissionId: args.defenseSubmissionId,
          defenseAttemptId: args.defenseAttemptId,
          defenseCaseId: defenseRes.caseId,
          revision: artifact.revision + 1,
          updatedAt: nowMs,
        })
      }
      return {
        ok: false,
        enabled: true,
        awarded: false,
        reason: eligibility.blockingReasons[0] ?? 'award_eligibility_failed',
        blockingReasons: eligibility.blockingReasons,
        lifecycleState: 'defense_scored',
        eligibility,
      }
    }

    const snapDigests =
      defenseRes.snapshotDigests.length > 0
        ? [...defenseRes.snapshotDigests]
        : [await toSha256Hex(undefined, ['defense-ev', String(args.defenseSubmissionId)])]
    if (snapDigests.length > CAPSTONE_LIMITS.maxSourceDependencies) {
      return { ok: false, enabled: true, awarded: false, reason: 'source_dependency_cap_exceeded', lifecycleState: artifact.lifecycleState }
    }
    const evidenceCommitmentDigest = computeEvidenceCommitmentDigest({
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: artifact.capstoneId,
      milestoneId: toStableId(String(artifact.milestoneId)),
      artifactRevision: artifact.artifactRevision,
      defenseSubmissionId: toStableId(String(args.defenseSubmissionId)),
      defenseAttemptId: toStableId(String(args.defenseAttemptId)),
      defenseCaseId: toStableId(String(defenseRes.caseId)),
      prerequisiteObjectiveIds: lineage.livePrereqObjectives.map(o => toStableId(String(o._id))),
      sourceSnapshotDigests: snapDigests,
    })
    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(allUrls, lineage.liveAuthorityByUrl)

    const capstoneAwardId = await ctx.db.insert('learnM5CapstoneAwards', {
      userId,
      learningVoidId: artifact.learningVoidId,
      blueprintRevisionId: artifact.blueprintRevisionId,
      milestoneId: artifact.milestoneId,
      objectiveId: artifact.objectiveId,
      capstoneArtifactId: artifact._id,
      storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
      contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: artifact.capstoneId,
      ownerKey: artifact.ownerKey,
      capabilityLabel: privateLabels.capabilityLabel,
      milestoneTitle: privateLabels.milestoneTitle,
      artifactRevision: artifact.artifactRevision,
      deliverableSha256: artifact.deliverableSha256,
      defenseOpportunityId: defenseRes.opportunityId,
      defenseSubmissionId: args.defenseSubmissionId,
      defenseAttemptId: args.defenseAttemptId,
      defenseCaseId: defenseRes.caseId,
      defenseSealedAtMs: defenseRes.verdict.sealedAt,
      defenseScoredAtMs: defenseRes.verdict.scoredAtMs,
      defenseScorePercent: defenseRes.verdict.scorePercent,
      rubricCommitHash: defenseRes.verdict.rubricCommitHash,
      prerequisiteObjectiveIds: lineage.livePrereqObjectives.map(o => o._id),
      sourceSnapshotIds: lineage.combinedSnapshotIds,
      sourceCanonicalUrls: allUrls,
      sourceAuthorityPins,
      evidenceCommitmentDigest,
      awardedAtMs: nowMs,
      rightsDependent: allUrls.length > 0,
      revision: 1,
      createdAt: nowMs,
      updatedAt: nowMs,
    })
    await ctx.db.patch(artifact._id, {
      lifecycleState: 'capstone_awarded',
      defenseSubmissionId: args.defenseSubmissionId,
      defenseAttemptId: args.defenseAttemptId,
      defenseCaseId: defenseRes.caseId,
      capstoneAwardId,
      rightsDependent: allUrls.length > 0,
      sourceCanonicalUrls: allUrls,
      sourceAuthorityPins,
      revision: artifact.revision + 1,
      updatedAt: nowMs,
    })
    return {
      ok: true,
      enabled: true,
      awarded: true,
      idempotentReplay: false,
      capstoneAwardId,
      lifecycleState: 'capstone_awarded',
      evidenceCommitmentDigest,
      awardedAtMs: nowMs,
      capabilityLabel: privateLabels.capabilityLabel,
      milestoneTitle: privateLabels.milestoneTitle,
    }
  },
})

// ============================================================================
// Pillar 2 — Ed25519 Key Registry & Verifiable Competence Links
// ============================================================================

export const rotateCompetenceSigningKey = internalMutation({
  args: { keyId: v.string(), nowMs: v.optional(v.number()) },
  handler: async (ctx, args): Promise<RotateCompetenceSigningKeyResult> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    if (!KEY_ID_RE.test(args.keyId)) throw new LearnInputValidationError('keyId must match versioned lowercase key identifier format')
    const masterSecret = readIsolatedEnvSecret('LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY', 'LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET')
    if (!masterSecret) throw new LearnAccessError('Competence signing master key is unconfigured or collides with another domain secret')

    if ((await ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_keyId', q => q.eq('keyId', args.keyId)).take(1)).length > 0) {
      throw new LearnInputValidationError('Signing keyId already exists')
    }
    if ((await ctx.db.query('learnM5CompetenceSigningKeys').take(M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys + 1)).length >= M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys) {
      throw new LearnAccessError('Competence signing key registry cap exceeded')
    }

    const nowMs = args.nowMs ?? Date.now()
    const generated = await generateCompetenceSigningKeyPair()
    const { wrappedBase64Url, nonceBase64Url } = await wrapEd25519PrivateKey(generated.privateKey, args.keyId, masterSecret)
    const activeKeys = await ctx.db
      .query('learnM5CompetenceSigningKeys')
      .withIndex('by_status', q => q.eq('status', 'active'))
      .take(M5_CAPSTONE_BOUNDED_LIMITS.maxSigningKeys + 1)
    const retiredKeyIds: string[] = []
    for (const active of activeKeys) {
      await ctx.db.patch(active._id, {
        status: 'retired',
        retiredAtMs: nowMs,
        wrappedPrivateKeyPkcs8Base64Url: undefined,
        wrappedPrivateKeyNonceBase64Url: undefined,
        keyWrapVersion: undefined,
        updatedAt: nowMs,
      })
      retiredKeyIds.push(active.keyId)
    }
    await ctx.db.insert('learnM5CompetenceSigningKeys', {
      keyId: args.keyId,
      algorithm: 'Ed25519',
      status: 'active',
      publicKeySpkiBase64Url: generated.publicKeySpkiBase64Url,
      publicKeyJwk: generated.publicKeyJwk,
      wrappedPrivateKeyPkcs8Base64Url: wrappedBase64Url,
      wrappedPrivateKeyNonceBase64Url: nonceBase64Url,
      keyWrapVersion: COMPETENCE_SIGNING_ENVELOPE_FORMAT,
      activatedAtMs: nowMs,
      createdAt: nowMs,
      updatedAt: nowMs,
    })
    return {
      ok: true,
      enabled: true,
      keyId: args.keyId,
      status: 'active',
      publicKeySpkiBase64Url: generated.publicKeySpkiBase64Url,
      publicKeyJwk: generated.publicKeyJwk,
      activatedAtMs: nowMs,
      retiredKeyIds,
    }
  },
})

export const revokeCompetenceSigningKey = internalMutation({
  args: { keyId: v.string(), nowMs: v.optional(v.number()) },
  handler: async (ctx, args): Promise<RevokeCompetenceSigningKeyResult> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    if (!KEY_ID_RE.test(args.keyId)) throw new LearnInputValidationError('keyId must match versioned lowercase key identifier format')
    const keyRow = singleOrThrow(
      await ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_keyId', q => q.eq('keyId', args.keyId)).take(2),
      'signing key',
    )
    if (!keyRow) throw new LearnAccessError('Competence signing key not found')
    const nowMs = args.nowMs ?? Date.now()
    const revokedAtMs = keyRow.revokedAtMs ?? nowMs
    await ctx.db.patch(keyRow._id, {
      status: 'revoked',
      revokedAtMs,
      wrappedPrivateKeyPkcs8Base64Url: undefined,
      wrappedPrivateKeyNonceBase64Url: undefined,
      keyWrapVersion: undefined,
      updatedAt: nowMs,
    })
    return { ok: true, enabled: true, keyId: keyRow.keyId, status: 'revoked', revokedAtMs }
  },
})

export const issueCompetenceLink = pilotMutation({
  args: {
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    learnerConsentGranted: v.boolean(),
    ttlDays: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<IssueCompetenceLinkResult> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [{ table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId }])

    if (args.learnerConsentGranted !== true) return { ok: false, enabled: true, reason: 'learner_consent_required' }
    const ttlDays = args.ttlDays ?? M5_CAPSTONE_BOUNDED_LIMITS.defaultCredentialTtlDays
    if (!Number.isSafeInteger(ttlDays) || ttlDays < 1 || ttlDays > 365 * 5) {
      throw new LearnInputValidationError('ttlDays must be an integer between 1 and 1825')
    }
    const ttlMs = ttlDays * 86_400_000
    if (ttlMs < CAPSTONE_LIMITS.minCredentialTtlMs || ttlMs > CAPSTONE_LIMITS.maxCredentialTtlMs) {
      throw new LearnInputValidationError('Credential TTL out of bounds')
    }

    const artifact = await ctx.db.get(args.capstoneArtifactId)
    if (!artifact || artifact.userId !== userId) throw new LearnAccessError('Applied Capstone artifact access denied')
    if (artifact.lifecycleState !== 'capstone_awarded' || !artifact.capstoneAwardId) {
      return { ok: false, enabled: true, reason: 'capstone_not_awarded' }
    }
    const award = await ctx.db.get(artifact.capstoneAwardId)
    if (!award || award.userId !== userId || award.capstoneArtifactId !== artifact._id) {
      throw new LearnAccessError('Applied Capstone award access denied')
    }
    const scope = await resolveOwnedScopeInTx(ctx, userId, artifact.learningVoidId, artifact.blueprintRevisionId, artifact.milestoneId, artifact.objectiveId)
    if (!scope || !scope.milestone || !scope.objective) throw new LearnAccessError('Applied Capstone scope access denied')

    // Strictly resolve immutable server-approved public catalog labels (never learner-editable blueprint drafts).
    const approvedLabels = await resolveServerApprovedPublicLabelsInTx(ctx, scope.milestone, scope.objective)
    if (!approvedLabels || approvedLabels.capabilityLabel !== award.capabilityLabel || approvedLabels.milestoneTitle !== award.milestoneTitle) {
      return { ok: false, enabled: true, reason: 'approved_labels_mismatch' }
    }

    const lineage = await evaluateAwardLineageLiveInTx(ctx, userId, scope.learningVoid, {
      blueprintRevisionId: award.blueprintRevisionId,
      milestoneId: award.milestoneId,
      objectiveId: award.objectiveId,
      artifact,
      defenseOpportunityId: award.defenseOpportunityId ?? artifact.defenseOpportunityId,
      defenseSubmissionId: award.defenseSubmissionId,
      defenseAttemptId: award.defenseAttemptId,
      requirePassedDefense: true,
      prerequisiteObjectiveIds: award.prerequisiteObjectiveIds,
      sourceSnapshotIds: award.sourceSnapshotIds,
      sourceCanonicalUrls: award.sourceCanonicalUrls,
      sourceAuthorityPins: award.sourceAuthorityPins,
    })
    if (lineage.overflow || lineage.anyEvidenceWithdrawn || lineage.withdrawnCount > 0) {
      return { ok: false, enabled: true, reason: 'backing_source_withdrawn' }
    }
    if (!lineage.defenseAuthoritative) {
      return { ok: false, enabled: true, reason: 'defense_evidence_unavailable' }
    }
    if (!lineage.phaseELadderReady || !lineage.allPrerequisitesRetained) {
      return { ok: false, enabled: true, reason: 'phase_e_ladder_not_ready' }
    }
    if (lineage.backingSourceUrls.length === 0) {
      return { ok: false, enabled: true, reason: 'missing_backing_sources' }
    }

    const objectivesToGuard = deduplicateObjectives([scope.objective, ...lineage.allPrereqObjectives])
    const std20Guards = await collectObjectiveStandard20GuardsInTx(
      ctx,
      userId,
      scope.learningVoid._id,
      scope.blueprintRevision._id,
      objectivesToGuard,
      award.defenseOpportunityId ?? artifact.defenseOpportunityId,
    )
    if (std20Guards.overflow) return { ok: false, enabled: true, reason: 'standard_20_scan_overflow' }
    try {
      assertPayloadCleanAgainstStoredAssessments(approvedLabels, 'Public competence labels', std20Guards)
    }
    catch {
      return { ok: false, enabled: true, reason: 'approved_labels_mismatch' }
    }

    const [capstoneLinks, ownerLinks] = await Promise.all([
      ctx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', artifact._id))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerCapstone + 1),
      ctx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .take(M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner + 1),
    ])
    if (
      capstoneLinks.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerCapstone
      || ownerLinks.length >= M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner
    ) {
      return { ok: false, enabled: true, reason: 'competence_link_cap_exceeded' }
    }

    const masterSecret = readIsolatedEnvSecret('LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY', 'LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET')
    if (!masterSecret) throw new LearnAccessError('Competence signing master key is unavailable')
    const activeKey = singleOrThrow(
      await ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_status', q => q.eq('status', 'active')).take(2),
      'active signing key',
    )
    if (!activeKey || !activeKey.wrappedPrivateKeyPkcs8Base64Url || !activeKey.wrappedPrivateKeyNonceBase64Url) {
      return { ok: false, enabled: true, reason: 'signing_key_unavailable' }
    }
    const privateKey = await unwrapEd25519PrivateKey(
      activeKey.wrappedPrivateKeyPkcs8Base64Url,
      activeKey.wrappedPrivateKeyNonceBase64Url,
      activeKey.keyId,
      masterSecret,
    )

    const randomBytes = new Uint8Array(24)
    globalThis.crypto.getRandomValues(randomBytes)
    const credentialRef = `cred_${encodeBase64Url(randomBytes)}`
    if ((await ctx.db.query('learnM5CompetenceLinks').withIndex('by_credentialRef', q => q.eq('credentialRef', credentialRef)).take(1)).length > 0) {
      throw new LearnAccessError('Credential reference collision; retry issuance')
    }

    const nowMs = Date.now()
    const issuedAt = Math.max(nowMs, award.awardedAtMs, activeKey.activatedAtMs)
    const expiresAt = issuedAt + ttlMs
    const envelope = await signCompetenceCertificate(
      {
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef,
        keyId: activeKey.keyId,
        capabilityLabel: approvedLabels.capabilityLabel,
        milestoneTitle: approvedLabels.milestoneTitle,
        awardedAt: award.awardedAtMs,
        issuedAt,
        expiresAt,
        policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        evidenceCommitmentDigest: award.evidenceCommitmentDigest,
      },
      {
        keyId: activeKey.keyId,
        privateKey,
        approvedLabels,
        ...(std20Guards.heldOutTexts.length > 0 ? { heldOutTexts: std20Guards.heldOutTexts } : {}),
      },
    )

    const sourceAuthorityPins = buildSourceAuthorityPinsFromLive(lineage.backingSourceUrls, lineage.liveAuthorityByUrl)
    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const competenceLinkId = await ctx.db.insert('learnM5CompetenceLinks', {
      userId,
      learningVoidId: artifact.learningVoidId,
      blueprintRevisionId: artifact.blueprintRevisionId,
      milestoneId: artifact.milestoneId,
      objectiveId: artifact.objectiveId,
      capstoneArtifactId: artifact._id,
      capstoneAwardId: award._id,
      storageVersion: LEARN_M5_CAPSTONE_STORAGE_VERSION,
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      credentialRef,
      keyId: activeKey.keyId,
      capabilityLabel: approvedLabels.capabilityLabel,
      milestoneTitle: approvedLabels.milestoneTitle,
      evidenceCommitmentDigest: award.evidenceCommitmentDigest,
      signedEnvelopeJson: JSON.stringify(envelope),
      learnerConsentRecordedAtMs: nowMs,
      awardedAtMs: award.awardedAtMs,
      issuedAtMs: issuedAt,
      expiresAtMs: expiresAt,
      revocationState: 'active',
      previouslyRevokedOrWithdrawn: false,
      defenseSubmissionId: award.defenseSubmissionId,
      defenseAttemptId: award.defenseAttemptId,
      prerequisiteObjectiveIds: award.prerequisiteObjectiveIds,
      sourceSnapshotIds: award.sourceSnapshotIds,
      sourceCanonicalUrls: lineage.backingSourceUrls,
      sourceAuthorityPins,
      rightsDependent: true,
      revision: 1,
      createdAt: nowMs,
      updatedAt: nowMs,
    })
    return {
      ok: true,
      enabled: true,
      competenceLinkId,
      credentialRef,
      keyId: activeKey.keyId,
      opaqueUrl: buildCompetenceVerificationUrl(credentialRef),
      issuedAtMs: issuedAt,
      expiresAtMs: expiresAt,
      evidenceCommitmentDigest: award.evidenceCommitmentDigest,
    }
  },
})

export const listOwnerCompetenceLinks = pilotQuery({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    capstoneArtifactId: v.optional(v.id('learnM5CapstoneArtifacts')),
  },
  handler: async (ctx, args): Promise<ListOwnerCompetenceLinksResult> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    await assertM5TargetsOrdinaryInTx(ctx, userId, [
      ...(args.learningVoidId !== undefined ? [{ table: 'learningVoids', id: args.learningVoidId }] : []),
      ...(args.capstoneArtifactId !== undefined ? [{ table: 'learnM5CapstoneArtifacts', id: args.capstoneArtifactId }] : []),
    ])
    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<ListOwnerCompetenceLinksResult> => {
      await resolveOwnerUserRowInTx(budgetCtx, userId)
      const nowMs = Date.now()
      const cap =
        args.capstoneArtifactId !== undefined
          ? M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerCapstone
          : M5_CAPSTONE_BOUNDED_LIMITS.maxCompetenceLinksPerOwner
      const rows =
        args.capstoneArtifactId !== undefined
          ? await budgetCtx.db
              .query('learnM5CompetenceLinks')
              .withIndex('by_userId_and_capstoneArtifactId', q => q.eq('userId', userId).eq('capstoneArtifactId', args.capstoneArtifactId!))
              .take(cap + 1)
          : await budgetCtx.db
              .query('learnM5CompetenceLinks')
              .withIndex('by_userId', q => q.eq('userId', userId))
              .take(cap + 1)
      if (rows.length > cap) return null
      const filtered = args.learningVoidId !== undefined ? rows.filter(r => r.learningVoidId === args.learningVoidId) : rows
      const keys = await loadPublicKeyRegistryInTx(budgetCtx)
      const links = await Promise.all(
        [...filtered]
          .sort((a, b) => cmpUpdated(a, b, a.credentialRef, b.credentialRef))
          .map(async (row) => {
            const verification = await evaluateCompetenceLinkLiveInTx(budgetCtx, row, nowMs, keys)
            return {
              competenceLinkId: row._id,
              capstoneArtifactId: row.capstoneArtifactId,
              credentialRef: row.credentialRef,
              keyId: row.keyId,
              opaqueUrl: verification.verified ? buildCompetenceVerificationUrl(row.credentialRef) : null,
              revocationState: verification.status === 'revoked' ? ('revoked' as const) : row.revocationState,
              previouslyRevokedOrWithdrawn: row.previouslyRevokedOrWithdrawn || verification.status === 'revoked',
              issuedAtMs: row.issuedAtMs,
              expiresAtMs: row.expiresAtMs,
              ...(row.revokedAtMs !== undefined ? { revokedAtMs: row.revokedAtMs } : {}),
              verification,
            }
          }),
      )
      return { enabled: true, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, links, evaluatedAtMs: nowMs }
    }, null)
  },
})

export const revokeCompetenceLink = mutation({
  args: { credentialRef: v.string(), reason: v.optional(v.string()) },
  handler: async (ctx, args): Promise<RevokeCompetenceLinkResult> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return linksDisabled()
    const userId = await requireLearnV2MutationAccess(ctx)
    if (!CREDENTIAL_REF_RE.test(args.credentialRef)) throw new LearnInputValidationError('credentialRef must be an opaque cred_* identifier')
    const reason = validateOptionalSafeText(args.reason, 'reason', 1, 160) ?? 'owner_revoked'
    const link = singleOrThrow(
      await ctx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_userId_and_credentialRef', q => q.eq('userId', userId).eq('credentialRef', args.credentialRef))
        .take(2),
      'competence link',
    )
    if (!link) throw new LearnAccessError('Competence link not found or access denied')
    await markOwnerHasM5CapstoneRecords(ctx, userId)
    const nowMs = Date.now()
    const revokedAtMs = link.revokedAtMs ?? nowMs
    // Permanent revocation latch (`previouslyRevokedOrWithdrawn: true`): this old cred_* never auto-resurrects.
    await ctx.db.patch(link._id, {
      revocationState: 'revoked',
      previouslyRevokedOrWithdrawn: true,
      revokedAtMs,
      revocationReason: reason,
      revision: link.revision + 1,
      updatedAt: nowMs,
    })
    return {
      ok: true,
      enabled: true,
      credentialRef: link.credentialRef,
      revocationState: 'revoked',
      previouslyRevokedOrWithdrawn: true,
      reissuanceRequired: true,
      revokedAtMs,
    }
  },
})

export const verifyCompetenceLink = query({
  args: { credentialRef: v.string() },
  handler: async (ctx, args): Promise<PublicCompetenceVerificationProjection | null> => {
    if (!isAppliedCapstonesEnabled() || !isVerifiableCompetenceLinksEnabled()) return null
    const nowMs = Date.now()
    if (typeof args.credentialRef !== 'string' || !CREDENTIAL_REF_RE.test(args.credentialRef)) {
      return assertPublicProjectionAllowlist({
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef: null,
        status: 'invalid',
        verified: false,
        reason: 'malformed_envelope',
        reissuanceRequired: true,
        verifiedAt: nowMs,
      })
    }
    const budgetFailClosed: PublicCompetenceVerificationProjection = Object.freeze({
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      issuer: COMPETENCE_LINK_ISSUER,
      credentialRef: null,
      status: 'unavailable',
      verified: false,
      reason: 'withdrawal_authority_unavailable',
      reissuanceRequired: false,
      verifiedAt: nowMs,
    })
    return await withLearnReadBudget(ctx, async (budgetCtx): Promise<PublicCompetenceVerificationProjection> => {
      const rows = await budgetCtx.db
        .query('learnM5CompetenceLinks')
        .withIndex('by_credentialRef', q => q.eq('credentialRef', args.credentialRef))
        .take(2)
      if (rows.length !== 1) {
        return assertPublicProjectionAllowlist({
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: null,
          status: 'unavailable',
          verified: false,
          reason: 'owner_deleted',
          reissuanceRequired: false,
          verifiedAt: nowMs,
        })
      }
      return await evaluateCompetenceLinkLiveInTx(budgetCtx, rows[0]!, nowMs)
    }, budgetFailClosed)
  },
})
