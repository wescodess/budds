import type { TestConvex } from 'convex-test'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type schema from '../../convex/schema'
import {
  commitVerifiedPublicAccess,
  withdrawObservedPublicAccess,
} from '../../convex/lib/learnPhaseGSourceAuthority'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import { seedMeasurementStorage } from './learn-v2-measurement-storage'

export type PublicWebSnapshotProvenanceMode = 'unmarked_legacy' | 'committed_phase_g'

export interface CanonicalWithdrawalOwner {
  tokenIdentifier: string
  name?: string
  email?: string
}

export interface CanonicalWithdrawalSeedOptions {
  owner: CanonicalWithdrawalOwner
  now?: number
  title?: string
  webSourceMode: PublicWebSnapshotProvenanceMode
  liveWebUrl?: string
  targetWebUrl?: string
  attachTargetToObjectiveSources?: boolean
  attachTargetToClaimSupports?: boolean
  attachTargetToSubmissionEvidenceLink?: boolean
  seedVerifiedMasteryForTranscript?: 'ladder' | 'v1_mastery' | 'none'
  phaseGDownstreamAuditPending?: boolean
}

export interface CanonicalWithdrawalFixture {
  now: number
  userId: string
  title: string
  folderId: Id<'folders'>
  documentId: Id<'documents'>
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  sessionContentId: Id<'sessionContent'>
  folderSnapshotId: Id<'learnSourceSnapshots'>
  folderExcerptId: Id<'learnSourceExcerpts'>
  liveWebUrl: string
  liveWebSnapshotId: Id<'learnSourceSnapshots'>
  liveWebExcerptId: Id<'learnSourceExcerpts'>
  targetWebUrl: string
  targetWebSnapshotId: Id<'learnSourceSnapshots'>
  targetWebExcerptId: Id<'learnSourceExcerpts'>
  targetClaimId: Id<'sessionContentClaims'> | null
  targetClaimSupportId: Id<'learnClaimSupports'> | null
  submissionId: Id<'learnResponses'> | null
  submissionEvidenceLinkId: Id<'learnResponseEvidenceLinks'> | null
  safeHighlightText: string
  liveWebExcerptText: string
  targetWebExcerptText: string
}

const DEFAULT_BASE_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)
const HASH_FOLDER = 'a'.repeat(64)
const HASH_LIVE_WEB = 'b'.repeat(64)
const HASH_TARGET_WEB = 'c'.repeat(64)

/**
 * Seeds a paired **live vs withdrawable** Learn graph for a single owner across:
 *  - local folder T0 source snapshot + excerpt,
 *  - a control live public web source snapshot + excerpt,
 *  - a target public web source snapshot (`unmarked_legacy` OR `committed_phase_g`)
 *    + `learnSourceExcerpts` + `learnClaimSupports` + `learnResponseEvidenceLinks`,
 *  - optional verified Mastery Ladder or v1 Mastery Record + Attempt for transcript exports.
 *
 * Call `canonicallyWithdrawTargetSource` afterwards to revoke the target public web
 * source through Budds' real canonical authority engine (`withdrawObservedPublicAccess`)
 * while leaving cached snapshot `rightsStatus === 'permitted'` untouched.
 */
export async function seedCanonicalWithdrawalGraph(
  t: TestConvex<typeof schema>,
  options: CanonicalWithdrawalSeedOptions,
): Promise<CanonicalWithdrawalFixture> {
  const now = options.now ?? DEFAULT_BASE_TIME
  const userId = options.owner.tokenIdentifier
  const title = options.title ?? 'Thermodynamics Equilibrium'
  const liveWebUrl = options.liveWebUrl ?? 'https://openstax.example.org/physics/thermo-live-control'
  const targetWebUrl = options.targetWebUrl ?? 'https://oer.example.org/physics/thermo-withdrawable-target'
  const attachObjective = options.attachTargetToObjectiveSources ?? true
  const attachClaimSupports = options.attachTargetToClaimSupports ?? true
  const attachSubmissionLink = options.attachTargetToSubmissionEvidenceLink ?? true
  const transcriptMode = options.seedVerifiedMasteryForTranscript ?? 'ladder'

  const safeHighlightText = 'First-law energy conservation balances heat added and work done by the system.'
  const liveWebExcerptText = 'LIVE_CONTROL_WEB_EXCERPT: Internal energy is a state function independent of path.'
  const targetWebExcerptText = 'TARGET_WITHDRAWABLE_WEB_EXCERPT: Reversible isothermal expansion follows PV = nRT.'

  return await t.run(async (ctx) => {
    const existingUser = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    if (!existingUser) {
      await ctx.db.insert('users', {
        tokenIdentifier: userId,
        name: options.owner.name ?? 'Canonical Guard Owner',
        email: options.owner.email ?? 'canonical-guard@example.com',
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
    }
    else if (existingUser.learnV2Entitlement?.enabled !== true) {
      await ctx.db.patch(existingUser._id, {
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
    }

    const folderId = await ctx.db.insert('folders', {
      userId,
      name: `${title} Folder`,
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'thermo-notes.txt',
      status: 'success',
      fileSize: 256,
      sourceType: 'file',
      contentHash: HASH_FOLDER,
      sourceRevision: 'doc.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title,
      status: 'active',
      revision: 1,
      ...(options.phaseGDownstreamAuditPending ? { phaseGDownstreamAuditPending: true as const } : {}),
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      sourcePolicy: 'folder_plus_web',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      stableKey: 'thermo-first-law',
      title: 'First Law of Thermodynamics',
      capability: 'Apply energy conservation to closed thermodynamic processes',
      depth: 'working',
    })

    // 1. Clean local folder T0 snapshot + excerpt.
    const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: 'Local Thermodynamics Notes',
    })
    const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId: folderIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: HASH_FOLDER,
      sourceRevision: 'doc.r1',
      folderId,
      filename: 'thermo-notes.txt',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: now,
      updatedAt: now,
    })
    const folderExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: folderSnapshotId,
      locator: 'p.1',
      excerpt: 'Delta U equals heat added minus work done by the gas.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: folderSnapshotId,
      coverage: 'strong',
    })

    // Helper to seed a public web source in either unmarked legacy or committed Phase G mode.
    const seedPublicWebSource = async (
      url: string,
      hash: string,
      sourceTitle: string,
      excerptText: string,
      locator: string,
    ) => {
      const origin = new URL(url).origin
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId,
        origin: 'open_database',
        externalKey: url,
        canonicalUrl: url,
        publicLocator: origin,
        privateLocator: url,
        title: sourceTitle,
      })
      let phaseGFields: {
        publicAccess?: Doc<'learnSourceSnapshots'>['publicAccess']
        publicRightsKey?: string
        publicRightsRevision?: number
      } = {}
      if (options.webSourceMode === 'committed_phase_g') {
        const committed = await commitVerifiedPublicAccess(ctx, {
          submitted: url,
          fetched: url,
          hash,
          rightsProvenance: 'link_license',
          license: 'CC-BY-4.0',
          now,
          mode: 'admit',
        })
        if (committed.kind !== 'ok') {
          throw new Error(`Failed to admit public web source ${url}: ${committed.kind}`)
        }
        phaseGFields = {
          publicAccess: committed.publicAccess,
          publicRightsKey: committed.primaryRightsKey,
          publicRightsRevision: committed.primaryRightsRevision,
        }
      }
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        sourceIdentityId: identityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        contentHash: hash,
        publicLocator: origin,
        privateLocator: url,
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        trustClassification: 'untrusted_source_data',
        ...phaseGFields,
        createdAt: now,
        updatedAt: now,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId: snapshotId,
        locator,
        privateLocator: url,
        excerpt: excerptText,
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })
      return { identityId, snapshotId, excerptId }
    }

    // 2. Live control public web source (stays permitted and unwithdrawn).
    const liveWeb = await seedPublicWebSource(
      liveWebUrl,
      HASH_LIVE_WEB,
      'OpenStax Thermodynamics Control',
      liveWebExcerptText,
      'sec.1.1',
    )
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: liveWeb.snapshotId,
      coverage: 'strong',
    })

    // 3. Target public web source (starts LIVE, later canonically withdrawn).
    const targetWeb = await seedPublicWebSource(
      targetWebUrl,
      HASH_TARGET_WEB,
      'OER Thermodynamics Withdrawable Source',
      targetWebExcerptText,
      'sec.2.4',
    )
    if (attachObjective) {
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId,
        sourceSnapshotId: targetWeb.snapshotId,
        coverage: 'strong',
      })
    }

    // 4. Study plan, session, and sessionContent + claims/supports.
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: now + 3_600_000,
      scheduledEndAt: now + 5_400_000,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: 'learning',
      effectiveDurationMinutes: 30,
    })

    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      inputDigest: 'sha256:guard-b-input',
      candidateDigest: 'sha256:guard-b-candidate',
      publicSourceAuditStatus: 'web_tracked',
      publicSourceSnapshotIds: attachClaimSupports
        ? [liveWeb.snapshotId, targetWeb.snapshotId]
        : [liveWeb.snapshotId],
      createdAt: now,
      publishedAt: now,
    })

    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 0,
      kind: 'concept_explanation',
      content: safeHighlightText,
      releaseBoundary: 'immediate',
    })

    let targetClaimId: Id<'sessionContentClaims'> | null = null
    let targetClaimSupportId: Id<'learnClaimSupports'> | null = null
    if (attachClaimSupports) {
      targetClaimId = await ctx.db.insert('sessionContentClaims', {
        userId,
        sessionContentId,
        order: 0,
        claim: safeHighlightText,
        verifierVersion: 'verifier.v1',
        confidence: 0.96,
      })
      targetClaimSupportId = await ctx.db.insert('learnClaimSupports', {
        userId,
        sessionContentClaimId: targetClaimId,
        sourceExcerptId: targetWeb.excerptId,
        sourceSnapshotId: targetWeb.snapshotId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
        verifierVersion: 'verifier.v1',
        confidence: 0.96,
      })
    }

    // 5. Submission (`learnResponses`) + `learnResponseEvidenceLinks` pointing to target web snapshot.
    let submissionId: Id<'learnResponses'> | null = null
    let submissionCaseId: Id<'learnAssessmentCases'> | null = null
    let submissionEvidenceLinkId: Id<'learnResponseEvidenceLinks'> | null = null
    if (attachSubmissionLink) {
      const m = await seedMeasurementStorage(ctx, userId)
      submissionCaseId = m.rows.learnAssessmentCases
      const baseResp = (await ctx.db.get(m.rows.learnResponses))!
      const { _id: _ignoreId, _creationTime: _ignoreTime, ...rest } = baseResp
      if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped learnResponses template row')
      }
      submissionId = await ctx.db.insert('learnResponses', {
        ...rest,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        contextPins: {
          ...rest.contextPins,
          studyPlanId,
          studyPlanRevisionId,
          studySessionId,
          sessionContentId,
        },
      })
      submissionEvidenceLinkId = await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId,
        submissionId,
        learningVoidId,
        aggregate: { learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: targetWeb.snapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: `sha256:${HASH_TARGET_WEB}`,
        },
        evidenceStatus: 'available',
        createdAt: now,
      })
    }

    // 6. Optional verified mastery record for `learnM2Exports.exportVerifiedAcademicTranscript`.
    if (transcriptMode !== 'none') {
      const passAt = now - 60_000
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId,
        blueprintRevisionId,
        objectiveId,
        studySessionId,
        sessionContentId,
        kind: 'independent_application',
        attemptedAt: passAt,
        acceptedAt: passAt,
        idempotencyKey: `guard-b-pass-${String(objectiveId)}`,
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        ...(submissionId ? { submissionId } : {}),
        masteryStateBefore: 'guided',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })
      if (transcriptMode === 'ladder') {
        const ladderId = await ctx.db.insert('learnMasteryLadderRecords', {
          userId,
          scopeKey: `scope:${String(objectiveId)}`,
          learningVoidId,
          blueprintRevisionId,
          objectiveId,
          assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
          rung: 'independent',
          liveReadiness: true,
          evidenceAvailability: 'available',
          proofSequenceEpoch: 1,
          recordRevision: 1,
          lastDecisionSequence: 2,
          independentBasis: submissionId && submissionCaseId
            ? [{
                submissionId,
                attemptId,
                caseId: submissionCaseId,
                acceptedAtUtcMs: passAt,
                scoreCommittedAtUtcMs: passAt,
                sequence: 1,
              }]
            : [],
          independentAttainedAtUtcMs: passAt,
          retainedBasis: [],
          lastVerifiedResultAtUtcMs: passAt,
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.insert('learnMasteryLadderDependencies', {
          userId,
          ladderRecordId: ladderId,
          learningVoidId,
          dependencyKind: 'source_snapshot',
          sourceSnapshotId: targetWeb.snapshotId,
          pinnedRevision: 1,
          createdAt: now,
        })
      }
      else {
        await ctx.db.insert('masteryRecords', {
          userId,
          blueprintRevisionId,
          objectiveId,
          state: 'independent',
          firstIndependentPassAt: passAt,
          lastAttemptAt: passAt,
          updatedAt: passAt,
        })
      }
    }

    return {
      now,
      userId,
      title,
      folderId,
      documentId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      folderSnapshotId,
      folderExcerptId,
      liveWebUrl,
      liveWebSnapshotId: liveWeb.snapshotId,
      liveWebExcerptId: liveWeb.excerptId,
      targetWebUrl,
      targetWebSnapshotId: targetWeb.snapshotId,
      targetWebExcerptId: targetWeb.excerptId,
      targetClaimId,
      targetClaimSupportId,
      submissionId,
      submissionEvidenceLinkId,
      safeHighlightText,
      liveWebExcerptText,
      targetWebExcerptText,
    }
  })
}

/**
 * Canonically withdraws `fixture.targetWebUrl` via Budds' unified authority
 * engine (`withdrawObservedPublicAccess`) while deliberately leaving the cached
 * `learnSourceSnapshots.rightsStatus` set to `'permitted'` so consumers must
 * consult live canonical authority rather than cached snapshot flags (`G-01`).
 */
export async function canonicallyWithdrawTargetSource(
  t: TestConvex<typeof schema>,
  fixture: Pick<CanonicalWithdrawalFixture, 'targetWebUrl' | 'targetWebSnapshotId' | 'now'>,
  options: {
    reason?: 'robots_denied' | 'noarchive' | 'rights_unknown'
    at?: number
  } = {},
): Promise<void> {
  await t.run(async (ctx) => {
    await withdrawObservedPublicAccess(ctx, {
      urls: [fixture.targetWebUrl],
      reason: options.reason ?? 'robots_denied',
      now: options.at ?? (fixture.now + 5_000),
    })
    const cachedSnapshot = await ctx.db.get(fixture.targetWebSnapshotId)
    if (!cachedSnapshot || cachedSnapshot.rightsStatus !== 'permitted') {
      throw new Error('Expected cached snapshot rightsStatus to remain "permitted" to prove live canonical enforcement')
    }
  })
}
