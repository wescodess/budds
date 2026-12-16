/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'
import {
  M5_CAPSTONE_BOUNDED_LIMITS,
  computeBridgeLocalReceiptSignature,
  drainLearnM5CapstonesForAccountDeletion,
} from './learnM5Capstones'
import { LEARN_M5_CAPSTONE_OWNER_COLLECTIONS } from './lib/learnV2PersonalExportCollections'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import {
  CAPSTONE_STANDARD_20_FORBIDDEN_KEYS,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  buildCompetenceVerificationUrl,
  type CapstoneLocalLabSummary,
} from '../shared/learn-m5-capstones'
import { FLAGSHIP_STARTER_TRACKS } from '../shared/learn-m3-starter-tracks'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const m5Flags = vi.hoisted(() => ({
  appliedCapstones: false,
  bridgeLocalVerification: false,
  verifiableCompetenceLinks: false,
  actualHasCapabilities: true,
  actualApplied: true,
  actualBridge: true,
  actualLinks: true,
}))

const phaseGFlags = vi.hoisted(() => ({ enabled: false }))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() { return phaseGFlags.enabled },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.freeze({ ...actual.LEARN_PHASE_G_CAPABILITIES, sharedPublicSourceCache: phaseGFlags.enabled })
    },
  }
})

vi.mock('../shared/learn-m5-capstones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m5-capstones')>()
  m5Flags.actualHasCapabilities = actual.HAS_M5_CAPSTONE_CAPABILITIES
  m5Flags.actualApplied = actual.LEARN_M5_CAPSTONE_CAPABILITIES.appliedCapstones
  m5Flags.actualBridge = actual.LEARN_M5_CAPSTONE_CAPABILITIES.bridgeLocalVerification
  m5Flags.actualLinks = actual.LEARN_M5_CAPSTONE_CAPABILITIES.verifiableCompetenceLinks
  return {
    ...actual,
    get HAS_M5_CAPSTONE_CAPABILITIES() { return m5Flags.appliedCapstones || m5Flags.bridgeLocalVerification || m5Flags.verifiableCompetenceLinks },
    get LEARN_M5_CAPSTONE_CAPABILITIES() {
      return Object.freeze({
        appliedCapstones: m5Flags.appliedCapstones,
        bridgeLocalVerification: m5Flags.bridgeLocalVerification,
        verifiableCompetenceLinks: m5Flags.verifiableCompetenceLinks,
      })
    },
    isAppliedCapstonesEnabled: () => m5Flags.appliedCapstones,
    isBridgeLocalVerificationEnabled: () => m5Flags.appliedCapstones && m5Flags.bridgeLocalVerification,
    isVerifiableCompetenceLinksEnabled: () => m5Flags.appliedCapstones && m5Flags.verifiableCompetenceLinks,
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 16, 0, 0)
const COMMIT_SHA = '9f4c2a8e1b0d7c3f4a19e2d8b6c5a4f3e2d1c0b9'
const DELIVERABLE_SHA256 = '7d3a91c4e802f6b19a03d7e4c5128a6b0f9e4d3c2b1a0987654321fedcbab51f'
const MANIFEST_SHA256 = '1b84e2c9a701d5f3e8c2b4a6901d3e5f7a9c1b3d5e7f9a1c3b5d7e9f1a3c2d8e'
const STDOUT_SHA256 = '2c95f3d0b812e6a4f9d3c5b7012e4f6a8b0d2c4e6f8a0b2d4c6e8f0a2b4d3e9f'
const SOURCE_URL_A = 'https://raft.github.io/raft.pdf'
const SOURCE_URL_B = 'https://dataintensive.net/chapters/consensus'
const MASTER_KEY = 'm5-test-competence-ed25519-master-key-00000001'
const BRIDGE_SECRET = 'm5-test-budds-bridge-hmac-secret-key-00000002'

const USER_A = { tokenIdentifier: 'https://m5-capstones.example|owner_a', name: 'Alice Learner', email: 'alice.private@example.com' }
const USER_B = { tokenIdentifier: 'https://m5-capstones.example|owner_b', name: 'Bob Learner', email: 'bob.private@example.com' }
const USER_UNENTITLED = { tokenIdentifier: 'https://m5-capstones.example|no_v2', name: 'No V2', email: 'nov2@example.com' }
const USER_NO_ROW = { tokenIdentifier: 'https://m5-capstones.example|missing_row', name: 'Missing Row', email: 'missing@example.com' }

async function seedPublicSource(
  t: TestConvex<typeof schema>,
  canonicalUrl: string,
  expectedRightsRevision = 0,
  contentHash = 'a'.repeat(64),
) {
  phaseGFlags.enabled = true
  try {
    const res = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl,
      publicLocator: canonicalUrl,
      title: 'Consensus Protocol Paper',
      attribution: 'Open Systems Archive',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      rightsProvenance: 'html_license',
      contentHash,
      contentType: 'text/html',
      verifiedExcerpt: 'Replicated state machines preserve log matching across partitions.',
      expectedRightsRevision,
    })
    expect(res).toMatchObject({ rightsRevision: expectedRightsRevision })
  }
  finally {
    phaseGFlags.enabled = false
  }
}

async function seedCapstoneOwner(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: { readonly learnV2Enabled?: boolean, readonly pilotScoped?: boolean } = {},
) {
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    const userDocId = await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: identity.name,
      email: identity.email,
      ...(options.learnV2Enabled !== false ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      ...(options.pilotScoped ? { hasPilotAuthority: true as const } : {}),
    })
    const m = await seedMeasurementStorage(ctx, userId)
    await ctx.db.patch(m.learningVoidId, {
      title: 'Distributed Storage Systems',
      activeBlueprintRevisionId: m.scope.blueprintRevisionId,
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
    })
    if (options.pilotScoped) {
      await ctx.db.patch(m.folderId, { pilotSpaceId: m.learningVoidId })
      await ctx.db.insert('learnPilotFolderTombstones', {
        userId,
        folderId: m.folderId,
        learningVoidId: m.learningVoidId,
        objectiveId: m.scope.objectiveId,
        creationKey: `pilot-m5-${userId}`,
      })
    }
    const milestoneId = await ctx.db.insert('learnMilestones', {
      userId,
      blueprintRevisionId: m.scope.blueprintRevisionId,
      stableKey: 'ms-consensus',
      order: 0,
      title: 'Milestone 3 Consensus and Crash Recovery',
    })
    await ctx.db.patch(m.scope.objectiveId, {
      milestoneId,
      stableKey: 'obj-raft-wal',
      title: 'Raft Consensus and WAL Durability',
      capability: 'Applied Distributed Storage Raft Consensus and WAL Durability',
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
    })
    const approvedLabelId = await ctx.db.insert('learnM5CompetenceApprovedLabels', {
      labelKey: 'ms-consensus::obj-raft-wal',
      milestoneStableKey: 'ms-consensus',
      objectiveStableKey: 'obj-raft-wal',
      capabilityLabel: 'Applied Distributed Storage Raft Consensus and WAL Durability',
      milestoneTitle: 'Milestone 3 Consensus and Crash Recovery',
      catalogSource: 'server_approved_catalog',
      status: 'approved',
      approvedAtMs: BASE_TIME - 10_000,
      createdAt: BASE_TIME - 10_000,
      updatedAt: BASE_TIME - 10_000,
    })
    const prereqObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: m.scope.blueprintRevisionId,
      milestoneId,
      stableKey: 'obj-prereq-1',
      order: 1,
      title: 'Log Replication Safety Invariants',
      capability: 'Log Replication Safety Invariants',
    })
    await ctx.db.insert('learnObjectivePrerequisites', {
      userId,
      blueprintRevisionId: m.scope.blueprintRevisionId,
      objectiveId: m.scope.objectiveId,
      prerequisiteObjectiveId: prereqObjectiveId,
    })
    // Configure public source identity + snapshot linked to evidence
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId: m.learningVoidId,
      origin: 'open_database',
      externalKey: 'ext-raft-paper',
      canonicalUrl: SOURCE_URL_A,
      publicLocator: SOURCE_URL_A,
      title: 'Raft Consensus Paper',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId: m.learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      conflictStatus: 'clear',
      rightsStatus: 'permitted',
      contentHash: 'a'.repeat(64),
      publicLocator: SOURCE_URL_A,
      privateLocator: SOURCE_URL_A,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    return {
      userDocId,
      learningVoidId: m.learningVoidId,
      blueprintRevisionId: m.scope.blueprintRevisionId,
      milestoneId,
      objectiveId: m.scope.objectiveId,
      approvedLabelId,
      prereqObjectiveId,
      sourceIdentityId,
      sourceSnapshotId,
      measurementFixture: m,
    }
  })
}

async function seedFreshDefenseOpportunity(
  t: TestConvex<typeof schema>,
  seeded: Awaited<ReturnType<typeof seedCapstoneOwner>>,
  _suffix?: string,
): Promise<Id<'learnAssessmentOpportunities'>> {
  return await t.run(async (ctx) => {
    const templateOpp = (await ctx.db.get(seeded.measurementFixture.rows.learnAssessmentOpportunities))!
    const { _id: _oId, _creationTime: _oCt, submissionId: _s, deliveryGrantId: _g, authoritativeAttemptId: _a, ...rest } = templateOpp
    return await ctx.db.insert('learnAssessmentOpportunities', {
      ...rest,
      phase: 'ready',
      createdAt: BASE_TIME,
    })
  })
}

async function seedAuthoritativeDefenseAndRetainedLadders(
  t: TestConvex<typeof schema>,
  seeded: Awaited<ReturnType<typeof seedCapstoneOwner>>,
  options: {
    readonly defenseOpportunityId?: Id<'learnAssessmentOpportunities'>
    readonly scorePercent?: number
    readonly allEssentialCriteriaMet?: boolean
    readonly assistanceState?: 'unassisted' | 'assisted'
    readonly acceptedAtMs?: number
    readonly prereqRung?: 'retained' | 'independent' | 'needs_review'
    readonly pinnedSnapshotIdsJson?: Id<'learnSourceSnapshots'>[]
    readonly extraEvidenceLinkCount?: number
  } = {},
) {
  return await t.run(async (ctx) => {
    const userId = USER_A.tokenIdentifier
    const m = seeded.measurementFixture
    const acceptedAt = options.acceptedAtMs ?? (BASE_TIME + 5_000)
    const templateResp = (await ctx.db.get(m.rows.learnResponses))!
    const { _id: _rId, _creationTime: _rCt, ...respRest } = templateResp
    if (!('assessmentOpportunityId' in respRest)) throw new Error('expected v2 assessment response')
    const assessmentOpportunityId = options.defenseOpportunityId ?? respRest.assessmentOpportunityId
    const defenseSubmissionId = await ctx.db.insert('learnResponses', {
      ...respRest,
      assessmentOpportunityId,
      acceptedAt,
      evidenceStatus: 'available',
      currentEligibility: 'eligible',
      assistanceSnapshot: { ...respRest.assistanceSnapshot, state: options.assistanceState ?? 'unassisted' },
      validitySnapshot: { ...respRest.validitySnapshot, status: 'valid', masteryEligible: true },
    })
    const defenseAttemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      kind: 'independent_application',
      attemptedAt: acceptedAt + 100,
      idempotencyKey: `def-attempt-${acceptedAt}-${Math.random().toString(36).slice(2, 8)}`,
      serverScorePercent: options.scorePercent ?? 92,
      allEssentialCriteriaMet: options.allEssentialCriteriaMet ?? true,
      submissionId: defenseSubmissionId,
      assessmentOpportunityId,
      sourceSnapshotIdsJson: JSON.stringify(options.pinnedSnapshotIdsJson ?? [seeded.sourceSnapshotId]),
    })
    const templateExec = (await ctx.db.get(m.rows.learnScoringExecutions))!
    const { _id: _eId, _creationTime: _eCt, ...execRest } = templateExec
    await ctx.db.insert('learnScoringExecutions', {
      ...execRest,
      assessmentOpportunityId,
      submissionId: defenseSubmissionId,
      authoritativeAttemptId: defenseAttemptId,
      outcome: 'validated',
      evidenceStatus: 'available',
      allEssentialCriteriaMet: options.allEssentialCriteriaMet ?? true,
      verdict: { criterionResults: [{ key: 'core', awarded: true }], misconceptionTags: [], scorePercent: options.scorePercent ?? 92, verdictDigest: 'verdict-digest', responseDigest: 'answer-hash' },
      committedAt: acceptedAt + 200,
    })
    await ctx.db.patch(assessmentOpportunityId, {
      phase: (options.scorePercent ?? 92) >= 80 && (options.allEssentialCriteriaMet ?? true) ? 'scored_pass' : 'scored_fail',
      submissionId: defenseSubmissionId,
      authoritativeAttemptId: defenseAttemptId,
    })
    const evidenceLinkId = await ctx.db.insert('learnResponseEvidenceLinks', {
      storageVersion: 'learn-v2.measurement-storage.v1',
      userId,
      learningVoidId: seeded.learningVoidId,
      submissionId: defenseSubmissionId,
      aggregate: { learningVoidId: seeded.learningVoidId },
      evidenceStatus: 'available',
      dependency: { kind: 'snapshot', sourceSnapshotId: seeded.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: 'm5-support-digest' },
      createdAt: acceptedAt,
    })
    for (let i = 0; i < (options.extraEvidenceLinkCount ?? 0); i++) {
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId,
        learningVoidId: seeded.learningVoidId,
        submissionId: defenseSubmissionId,
        aggregate: { learningVoidId: seeded.learningVoidId },
        evidenceStatus: 'available',
        dependency: { kind: 'snapshot', sourceSnapshotId: seeded.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: `overflow-${i}` },
        createdAt: acceptedAt + i,
      })
    }

    const insertLadder = async (objectiveId: Id<'learnObjectives'>, rung: 'retained' | 'independent' | 'needs_review') => {
      const existing = await ctx.db.query('learnMasteryLadderRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', userId).eq('blueprintRevisionId', seeded.blueprintRevisionId).eq('objectiveId', objectiveId))
        .first()
      if (existing) {
        await ctx.db.patch(existing._id, { rung, liveReadiness: true, evidenceAvailability: 'available', updatedAt: acceptedAt })
        return existing._id
      }
      return await ctx.db.insert('learnMasteryLadderRecords', {
        userId,
        scopeKey: `scope:${objectiveId}`,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung,
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 1,
        independentBasis: [],
        retainedBasis: [],
        createdAt: BASE_TIME,
        updatedAt: acceptedAt,
      })
    }
    const targetLadderId = await insertLadder(seeded.objectiveId, 'retained')
    const prereqLadderId = await insertLadder(seeded.prereqObjectiveId, options.prereqRung ?? 'retained')
    return { defenseSubmissionId, defenseAttemptId, evidenceLinkId, targetLadderId, prereqLadderId }
  })
}

async function buildSignedBridgeSummary(
  ownerKey: string,
  objectiveId: Id<'learnObjectives'>,
  overrides: Partial<Omit<CapstoneLocalLabSummary, 'signature'>> = {},
  secret = BRIDGE_SECRET,
): Promise<CapstoneLocalLabSummary> {
  const unsigned: Omit<CapstoneLocalLabSummary, 'signature'> = {
    contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    lane: 'budds_bridge',
    ownerKey,
    capstoneId: 'cap-raft-wal',
    objectiveId: String(objectiveId).replace(/;/gu, ':'),
    artifactRevision: COMMIT_SHA,
    approvedTestManifestDigest: MANIFEST_SHA256,
    assessmentRevision: 1,
    idempotencyKey: 'bridge_run_001',
    runner: 'typescript',
    passedCount: 14,
    failedCount: 0,
    stdoutSha256: STDOUT_SHA256,
    diffStats: { filesChanged: 8, insertions: 310, deletions: 44 },
    executedAtMs: BASE_TIME - 60_000,
    signedAtMs: BASE_TIME - 30_000,
    expiresAtMs: BASE_TIME + 600_000,
    ...overrides,
  }
  const signature = await computeBridgeLocalReceiptSignature(unsigned, secret)
  return { ...unsigned, signature }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY', MASTER_KEY)
  vi.stubEnv('LEARN_M5_BRIDGE_RECEIPT_SIGNING_SECRET', BRIDGE_SECRET)
  m5Flags.appliedCapstones = false
  m5Flags.bridgeLocalVerification = false
  m5Flags.verifiableCompetenceLinks = false
  phaseGFlags.enabled = false
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('convex/learnM5Capstones (M5-01B registered backend E2E)', () => {
  test('ships literal false capabilities and short-circuits ALL 11 endpoints with 0 DB writes before auth when off', async () => {
    expect(m5Flags.actualHasCapabilities).toBe(false)
    expect(m5Flags.actualApplied).toBe(false)
    expect(m5Flags.actualBridge).toBe(false)
    expect(m5Flags.actualLinks).toBe(false)

    const t = convexTest(schema, modules)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const fakeArtifactId = await t.run(async (ctx) => {
      // Create a dummy ID shape via insert + delete so Convex arg validator accepts it while table stays empty
      const id = await ctx.db.insert('learnM5CapstoneArtifacts', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId,
        milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId, storageVersion: 'learn-v2.m5-capstones-storage.v1',
        contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, capstoneId: 'tmp', ownerKey: 'usr_tmp', mode: 'apply',
        lifecycleState: 'artifact_attached', kind: 'github_repo', title: 'Tmp', summary: 'Tmp summary text.',
        revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
        attachedAtMs: BASE_TIME, assessmentRevision: 1, rightsDependent: false, sourceCanonicalUrls: [], revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      await ctx.db.delete(id)
      return id
    })
    const fakeAttemptId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('masteryAttempts', { userId: USER_A.tokenIdentifier, objectiveId: seeded.objectiveId, attemptedAt: BASE_TIME, idempotencyKey: 'tmp' })
      await ctx.db.delete(id)
      return id
    })

    // Unauthenticated calls MUST short-circuit cleanly BEFORE requireLearnV2*Access!
    expect(await t.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })).toBeNull()
    expect(await t.query(api.learnM5Capstones.listOwnerCompetenceLinks, {})).toBeNull()
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: 'cred_aaaaaaaaaaaaaaaaaaaa' })).toBeNull()
    expect(await t.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-1', kind: 'github_repo', title: 'Test', summary: 'Test summary text.',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
    })).toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_applied_capstones_disabled' })
    expect(await t.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: fakeArtifactId, localLabSummaryJson: '{}',
    })).toEqual({ ok: false, enabled: false, awardsMastery: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_bridge_local_verification_disabled' })
    expect(await t.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: fakeArtifactId,
      defenseOpportunityId: seeded.measurementFixture.rows.learnAssessmentOpportunities,
    })).toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_applied_capstones_disabled' })
    expect(await t.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: fakeArtifactId, defenseSubmissionId: seeded.measurementFixture.rows.learnResponses, defenseAttemptId: fakeAttemptId,
    })).toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_applied_capstones_disabled' })
    expect(await t.mutation(api.learnM5Capstones.issueCompetenceLink, { capstoneArtifactId: fakeArtifactId, learnerConsentGranted: true }))
      .toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_verifiable_competence_links_disabled' })
    expect(await t.mutation(api.learnM5Capstones.revokeCompetenceLink, { credentialRef: 'cred_aaaaaaaaaaaaaaaaaaaa' }))
      .toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_verifiable_competence_links_disabled' })
    expect(await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-off-v1' }))
      .toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_verifiable_competence_links_disabled' })
    expect(await t.mutation(internal.learnM5Capstones.revokeCompetenceSigningKey, { keyId: 'budds-ed25519-off-v1' }))
      .toEqual({ ok: false, enabled: false, policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, reason: 'm5_verifiable_competence_links_disabled' })

    const state = await t.run(async (ctx) => ({
      artifacts: (await ctx.db.query('learnM5CapstoneArtifacts').take(5)).length,
      receipts: (await ctx.db.query('learnM5CapstoneLocalReceipts').take(5)).length,
      awards: (await ctx.db.query('learnM5CapstoneAwards').take(5)).length,
      keys: (await ctx.db.query('learnM5CompetenceSigningKeys').take(5)).length,
      links: (await ctx.db.query('learnM5CompetenceLinks').take(5)).length,
      userFlag: (await ctx.db.get(seeded.userDocId))?.hasM5CapstoneRecords,
    }))
    expect(state).toEqual({ artifacts: 0, receipts: 0, awards: 0, keys: 0, links: 0, userFlag: undefined })
  })

  test('enforces requireLearnV2*Access, fail-closed absent users row, cross-user isolation, and atomic hasM5CapstoneRecords stamping', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    const seededA = await seedCapstoneOwner(t, USER_A)
    await seedCapstoneOwner(t, USER_B)
    await seedCapstoneOwner(t, USER_UNENTITLED, { learnV2Enabled: false })

    // Unauthenticated & unentitled
    await expect(t.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied/i)
    const asUnentitled = t.withIdentity(USER_UNENTITLED)
    await expect(asUnentitled.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId, objectiveId: seededA.objectiveId,
      capstoneId: 'cap-1', kind: 'github_repo', title: 'Test', summary: 'Clean architectural summary.',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
    })).rejects.toThrow(/Learn V2 access denied/i)

    // Absent users row fails closed (no DB writes!)
    const asNoRow = t.withIdentity(USER_NO_ROW)
    await expect(asNoRow.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied|Owner user record/i)

    // Owner A attaches cleanly -> atomically stamps hasM5CapstoneRecords = true
    const asA = t.withIdentity(USER_A)
    const attached = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId, objectiveId: seededA.objectiveId,
      capstoneId: 'cap-raft-wal', kind: 'github_repo', title: 'Raft WAL Engine',
      summary: 'Implements leader append pipeline and CRC32 WAL segments.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
    })
    expect(attached).toMatchObject({ ok: true, awardsMastery: false, lifecycleState: 'artifact_attached' })
    if (!attached.ok) throw new Error('expected attach ok')
    expect((await t.run(ctx => ctx.db.get(seededA.userDocId)))?.hasM5CapstoneRecords).toBe(true)

    // Foreign owner B cannot read or mutate Owner A's capstone
    const asB = t.withIdentity(USER_B)
    expect(await asB.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seededA.learningVoidId })).toBeNull()
    await expect(asB.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseOpportunityId: seededA.measurementFixture.rows.learnAssessmentOpportunities,
    })).rejects.toThrow(/access denied/i)
    await expect(asB.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId, objectiveId: seededA.objectiveId,
      capstoneId: 'cap-foreign', kind: 'github_repo', title: 'Foreign', summary: 'Foreign attempt.',
      artifactUrl: 'https://github.com/learner-lab/foreign-repo',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
    })).rejects.toThrow(/access denied/i)
  })

  test('Pillar 1: enforces #20 rejection, budds-bridge HMAC + idempotency + strict awardsMastery: false, and sealed defense -> Phase E -> capstone award lifecycle', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Standard #20 rejection on writeupMeta & title
    await expect(asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-bad', kind: 'essay_writeup', title: 'Clean Title', summary: 'Clean architectural summary.',
      revisionPinKind: 'content_sha256', artifactRevision: DELIVERABLE_SHA256, deliverableSha256: DELIVERABLE_SHA256,
      writeupMeta: { filename: 'memo.md', wordCountLabel: '900 words', updatedAtLabel: 'Dec 15', excerpt: 'Contains leaked answer key and grading rubric.' },
    })).rejects.toThrow(/Standard #20|disclosure/i)

    // Attach valid deliverable
    const attached = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-raft-wal', kind: 'github_repo', title: 'Fault-Tolerant Raft WAL Engine',
      summary: 'Implements leader append pipeline and CRC32 WAL segments across simulated partitions.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256, sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!attached.ok) throw new Error('expected attached ok')

    // Reject extra rawFiles/envVars/rawStdout on budds-bridge receipt!
    const validSummary = await buildSignedBridgeSummary(attached.ownerKey, seeded.objectiveId)
    await expect(asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify({ ...validSummary, rawStdout: 'secret stdout dump', envVars: { SECRET: '1' } }),
    })).rejects.toThrow()

    // Reject forged HMAC signature
    const forgedSummary = { ...validSummary, signature: `sig_${'f'.repeat(43)}` }
    const forgedRes = await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(forgedSummary),
    })
    expect(forgedRes).toMatchObject({ ok: false, awardsMastery: false, reason: 'bridge_signature_unverified' })

    // Valid HMAC-signed budds-bridge receipt: records receipt with `awardsMastery: false`, ZERO awards or masteryRecords!
    const receiptRes = await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(validSummary),
      workstationLabel: 'Workstation-M4',
      bridgeVersion: 'budds-bridge v0.9.4',
    })
    expect(receiptRes).toMatchObject({ ok: true, idempotentReplay: false, awardsMastery: false, lifecycleState: 'local_outcome_recorded', allLocalTestsPassed: true })
    expect(await t.run(async ctx => ({
      awards: (await ctx.db.query('learnM5CapstoneAwards').take(5)).length,
      mastery: (await ctx.db.query('masteryRecords').take(5)).length,
    }))).toEqual({ awards: 0, mastery: 0 })

    // Idempotent replay succeeds cleanly; conflicting payload for same idempotencyKey rejects
    const replayRes = await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(validSummary),
    })
    expect(replayRes).toMatchObject({ ok: true, idempotentReplay: true, awardsMastery: false })
    const conflictingSummary = await buildSignedBridgeSummary(attached.ownerKey, seeded.objectiveId, { passedCount: 99 })
    await expect(asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(conflictingSummary),
    })).rejects.toThrow(/Conflicting budds-bridge receipt/i)

    // Cannot skip `defense_pending`!
    const preSkipOpp = await seedFreshDefenseOpportunity(t, seeded, 'p1-skip')
    const preSkipDef = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: preSkipOpp, acceptedAtMs: BASE_TIME + 5_000, scorePercent: 92, prereqRung: 'independent' })
    const skipRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: preSkipDef.defenseSubmissionId,
      defenseAttemptId: preSkipDef.defenseAttemptId,
    })
    expect(skipRes).toMatchObject({ ok: false, awarded: false, reason: 'defense_gate_skip_not_allowed' })

    // Open sealed defense handoff (`local_outcome_recorded -> defense_pending`) bound to a fresh Phase C opportunity
    const defenseOppId = await seedFreshDefenseOpportunity(t, seeded, 'p1-main')
    const handoff = await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseOpportunityId: defenseOppId,
    })
    expect(handoff).toMatchObject({ ok: true, awardsMastery: false, lifecycleState: 'defense_pending', defenseOpportunityId: defenseOppId })

    // Deliverable is now locked once defense_pending starts
    expect(await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-raft-wal', kind: 'github_repo', title: 'Mutated Title', summary: 'Should be blocked.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
    })).toMatchObject({ ok: false, reason: 'capstone_locked_for_defense_or_award' })

    // Pre-existing defense submission predating deliverable MUST fail closed!
    const staleDef = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: defenseOppId, acceptedAtMs: BASE_TIME - 10_000, prereqRung: 'independent' })
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: staleDef.defenseSubmissionId,
      defenseAttemptId: staleDef.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_predates_deliverable' })

    // Real passing defense accepted AFTER handoff on the bound defenseOpportunityId
    const passingDef = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: defenseOppId, acceptedAtMs: BASE_TIME + 5_000, scorePercent: 92, prereqRung: 'independent' })

    // Prerequisite still 'independent' (not 'retained') -> transitions `defense_pending -> defense_scored` WITHOUT awarding!
    const blockedAward = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: passingDef.defenseSubmissionId,
      defenseAttemptId: passingDef.defenseAttemptId,
    })
    expect(blockedAward).toMatchObject({ ok: false, awarded: false, lifecycleState: 'defense_scored' })

    // Promote prerequisite to Phase E 'retained' -> authoritative award succeeds!
    await t.run(async ctx => { await ctx.db.patch(passingDef.prereqLadderId, { rung: 'retained' }) })
    vi.setSystemTime(BASE_TIME + 10_000)
    const awarded = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: passingDef.defenseSubmissionId,
      defenseAttemptId: passingDef.defenseAttemptId,
    })
    expect(awarded).toMatchObject({ ok: true, awarded: true, idempotentReplay: false, lifecycleState: 'capstone_awarded' })
    const ws = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
    expect(ws).toMatchObject({ enabled: true, lifecycleState: 'capstone_awarded', awardsMastery: true, withdrawnSourceDetected: false })
  }, 30_000)

  test('Pillar 2: verifies real Ed25519 issuance, rotation, key revocation, owner non-resurrection, expiry, tombstone immediate invalidation, live withdrawal + N+1 overflow, and strict allowlist', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Master key domain isolation check against ACTUAL deployed BYOK env var!
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', MASTER_KEY)
    await expect(t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-2026-q4-v1' }))
      .rejects.toThrow(/unconfigured or collides/i)
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', 'distinct-byok-secret-0000000000000000000')

    // Provision active Ed25519 key v1
    const keyV1 = await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-2026-q4-v1', nowMs: BASE_TIME })
    expect(keyV1).toMatchObject({ ok: true, keyId: 'budds-ed25519-2026-q4-v1', status: 'active' })

    // Complete full capstone lifecycle through award
    const attached = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-ed25519', kind: 'github_repo', title: 'Raft WAL Engine',
      summary: 'Implements leader append pipeline and CRC32 WAL segments.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!attached.ok) throw new Error('expected attach ok')
    const p2Opp = await seedFreshDefenseOpportunity(t, seeded, 'p2')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: attached.capstoneArtifactId, defenseOpportunityId: p2Opp })
    const defense = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: p2Opp, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    const awarded = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: defense.defenseSubmissionId,
      defenseAttemptId: defense.defenseAttemptId,
    })
    expect(awarded).toMatchObject({ ok: true, awarded: true })

    // Explicit consent required
    expect(await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: attached.capstoneArtifactId, learnerConsentGranted: false,
    })).toEqual({ ok: false, enabled: true, reason: 'learner_consent_required' })

    // Issue real Ed25519-signed competence link #1 with key v1
    vi.setSystemTime(BASE_TIME + 15_000)
    const link1 = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: attached.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    expect(link1).toMatchObject({ ok: true, keyId: 'budds-ed25519-2026-q4-v1' })
    if (!link1.ok) throw new Error('expected link1 ok')
    expect(link1.opaqueUrl).toBe(buildCompetenceVerificationUrl(link1.credentialRef))
    const listed1 = await asA.query(api.learnM5Capstones.listOwnerCompetenceLinks, { learningVoidId: seeded.learningVoidId })
    expect(listed1?.links[0]?.opaqueUrl).toBe(buildCompetenceVerificationUrl(link1.credentialRef))

    // Public verification succeeds with STRICT PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS and ZERO PII!
    const verified1 = await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link1.credentialRef })
    expect(verified1).toMatchObject({ status: 'verified', verified: true, reason: 'verified', keyId: 'budds-ed25519-2026-q4-v1', credentialRef: link1.credentialRef })
    expect(Object.keys(verified1!).every(k => (PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS as readonly string[]).includes(k))).toBe(true)
    const serialized = JSON.stringify(verified1)
    expect(serialized).not.toContain(USER_A.email)
    expect(serialized).not.toContain(USER_A.name)
    expect(serialized).not.toContain(USER_A.tokenIdentifier)
    expect(serialized).not.toContain(SOURCE_URL_A)

    // Key rotation to v2: retired v1 clears wrapped private key AND historical link1 STILL verifies!
    vi.setSystemTime(BASE_TIME + 20_000)
    const keyV2 = await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-2026-q4-v2', nowMs: BASE_TIME + 20_000 })
    expect(keyV2).toMatchObject({ ok: true, retiredKeyIds: ['budds-ed25519-2026-q4-v1'] })
    const retiredRow = await t.run(ctx => ctx.db.query('learnM5CompetenceSigningKeys').withIndex('by_keyId', q => q.eq('keyId', 'budds-ed25519-2026-q4-v1')).unique())
    expect(retiredRow?.status).toBe('retired')
    expect(retiredRow?.wrappedPrivateKeyPkcs8Base64Url).toBeUndefined()
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link1.credentialRef })).toMatchObject({ verified: true, status: 'verified' })

    // Issue link #2 under new active key v2
    vi.setSystemTime(BASE_TIME + 25_000)
    const link2 = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: attached.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!link2.ok) throw new Error('expected link2 ok')
    expect(link2.keyId).toBe('budds-ed25519-2026-q4-v2')

    // Revoking key v1 immediately fails closed link1 (`key_revoked`) while link2 (key v2) remains verified!
    await t.mutation(internal.learnM5Capstones.revokeCompetenceSigningKey, { keyId: 'budds-ed25519-2026-q4-v1' })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link1.credentialRef })).toMatchObject({ verified: false, status: 'revoked', reason: 'key_revoked' })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: true, status: 'verified' })

    // Owner revocation + permanent non-resurrection (`previouslyRevokedOrWithdrawn: true`, `reissuanceRequired: true`)
    const link3 = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: attached.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!link3.ok) throw new Error('expected link3 ok')
    const revRes = await asA.mutation(api.learnM5Capstones.revokeCompetenceLink, { credentialRef: link3.credentialRef })
    expect(revRes).toMatchObject({ ok: true, revocationState: 'revoked', previouslyRevokedOrWithdrawn: true, reissuanceRequired: true })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link3.credentialRef })).toMatchObject({ verified: false, status: 'revoked', reason: 'revoked', reissuanceRequired: true })
    // Even if revocationState were tampered back to active, previouslyRevokedOrWithdrawn prevents resurrection!
    await t.run(ctx => ctx.db.patch(link3.competenceLinkId, { revocationState: 'active' }))
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link3.credentialRef })).toMatchObject({ verified: false, status: 'revoked', reason: 'prior_revocation_requires_reissuance', reissuanceRequired: true })

    // Expiry fails closed
    vi.setSystemTime(link2.expiresAtMs + 1_000)
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: false, status: 'expired', reason: 'credential_expired' })
    vi.setSystemTime(BASE_TIME + 30_000)

    // Phase E regression fails closed immediately
    await t.run(ctx => ctx.db.patch(defense.prereqLadderId, { rung: 'needs_review' }))
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: false, status: 'unavailable', reason: 'phase_e_ladder_not_ready' })
    await t.run(ctx => ctx.db.patch(defense.prereqLadderId, { rung: 'retained' }))
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: true, status: 'verified' })

    // Durable account-deletion tombstone invalidates link2 IMMEDIATELY BEFORE async cleanup!
    const tombId = await t.run(ctx => ctx.db.insert('accountDeletionJobs', {
      userId: USER_A.tokenIdentifier, status: 'active', phase: 'documents', startedAt: BASE_TIME + 31_000, updatedAt: BASE_TIME + 31_000,
    }))
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: false, status: 'unavailable', reason: 'owner_deleted' })
    await t.run(ctx => ctx.db.delete(tombId))
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: true, status: 'verified' })

    // Live canonical withdrawal via sourceSnapshotIdsJson + non-resurrection after re-permit at rev 2!
    const snap2Id = await t.run(async (ctx) => {
      const id2 = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-pinned-json-only', canonicalUrl: SOURCE_URL_B, publicLocator: SOURCE_URL_B, title: 'Pinned Json Source',
      })
      return await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: id2,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', conflictStatus: 'clear', rightsStatus: 'permitted',
        contentHash: 'b'.repeat(64), publicLocator: SOURCE_URL_B, privateLocator: SOURCE_URL_B, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
    })
    await seedPublicSource(t, SOURCE_URL_B, 0, 'b'.repeat(64))
    await t.run(ctx => ctx.db.patch(defense.defenseAttemptId, { sourceSnapshotIdsJson: JSON.stringify([seeded.sourceSnapshotId, snap2Id]) }))
    await t.run(async (ctx) => { await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_URL_B], reason: 'noarchive', now: BASE_TIME + 32_000 }) })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: false, status: 'revoked', reason: 'backing_source_withdrawn', reissuanceRequired: true })
    // Restore attempt pin to only SOURCE_URL_A, then withdraw SOURCE_URL_A and re-permit at rev 2 -> link2 STILL fails closed via pinned rev 1!
    await t.run(ctx => ctx.db.patch(defense.defenseAttemptId, { sourceSnapshotIdsJson: JSON.stringify([seeded.sourceSnapshotId]) }))
    await t.run(async (ctx) => { await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_URL_A], reason: 'robots_denied', now: BASE_TIME + 33_000 }) })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: false, status: 'revoked', reason: 'backing_source_withdrawn' })
    await seedPublicSource(t, SOURCE_URL_A, 1)
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link2.credentialRef })).toMatchObject({ verified: false, status: 'revoked', reason: 'backing_source_withdrawn', reissuanceRequired: true })
  }, 30_000)

  test('fails closed on learnResponseEvidenceLinks .take(N + 1) overflow sentinel and supports off-mode rollback export, live withdrawal suppression, signing-key exclusion, and bounded account deletion', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-2026-q4-v1', nowMs: BASE_TIME })

    const attached = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-overflow', kind: 'github_repo', title: 'Overflow Test Capstone',
      summary: 'Validates bounded evidence scan overflow sentinel and rollback export.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256, sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!attached.ok) throw new Error('expected attach ok')
    const signedSummary = await buildSignedBridgeSummary(attached.ownerKey, seeded.objectiveId, { capstoneId: 'cap-overflow' })
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId, localLabSummaryJson: JSON.stringify(signedSummary),
    })).toMatchObject({ ok: true, awardsMastery: false })
    const ovfOpp = await seedFreshDefenseOpportunity(t, seeded, 'ovf')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: attached.capstoneArtifactId, defenseOpportunityId: ovfOpp })
    const defense = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: ovfOpp, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: defense.defenseSubmissionId,
      defenseAttemptId: defense.defenseAttemptId,
    })
    const link = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: attached.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!link.ok) throw new Error('expected link ok')

    // Inject N + 1 evidence links on the defense submission -> `.take(N + 1)` overflow MUST fail closed!
    await t.run(async (ctx) => {
      for (let i = 0; i < M5_CAPSTONE_BOUNDED_LIMITS.maxEvidenceLinksPerSubmission; i++) {
        await ctx.db.insert('learnResponseEvidenceLinks', {
          storageVersion: 'learn-v2.measurement-storage.v1',
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, submissionId: defense.defenseSubmissionId,
          aggregate: { learningVoidId: seeded.learningVoidId }, evidenceStatus: 'available',
          dependency: { kind: 'snapshot', sourceSnapshotId: seeded.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: `ov-${i}` },
          createdAt: BASE_TIME + 6_000 + i,
        })
      }
    })
    const overflowVerify = await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link.credentialRef })
    expect(overflowVerify).toMatchObject({ verified: false, status: 'unavailable', reason: 'withdrawal_authority_unavailable' })

    // Turn M5 flags back OFF (rollback scenario) -> owner export STILL exports M5 collections & suppresses withdrawn rows, NEVER exports signing keys!
    m5Flags.appliedCapstones = false
    m5Flags.bridgeLocalVerification = false
    m5Flags.verifiableCompetenceLinks = false
    await t.run(async (ctx) => { await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_URL_A], reason: 'noarchive', now: BASE_TIME + 15_000 }) })

    const meta = await asA.query(api.dataExport.getExportMetadata, {})
    expect(new Set(meta.m5CapstoneCollections)).toEqual(new Set(LEARN_M5_CAPSTONE_OWNER_COLLECTIONS))
    expect(meta.m5CapstoneCollections).not.toContain('learnM5CompetenceSigningKeys')

    const authorizationId = await authorizeExport(asA)
    for (const collection of LEARN_M5_CAPSTONE_OWNER_COLLECTIONS) {
      const page: { page: Array<Record<string, unknown>> } = await asA.query(api.dataExport.getUserDataPage, {
        collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page.length, collection).toBeGreaterThanOrEqual(1)
      expect(page.page[0]?.availability, collection).toBe('source_withdrawn_suppressed')
      // Ensure zero private key / signature / envelope material leaks in export
      expect(page.page[0]).not.toHaveProperty('signedEnvelopeJson')
      expect(page.page[0]).not.toHaveProperty('bridgeSignature')
      expect(page.page[0]).not.toHaveProperty('wrappedPrivateKeyPkcs8Base64Url')
      if (collection === 'learnM5CapstoneArtifacts') expect(page.page[0]?.title).toBeNull()
      if (collection === 'learnM5CapstoneAwards' || collection === 'learnM5CompetenceLinks') {
        expect(page.page[0]?.capabilityLabel).toBeNull()
        expect(page.page[0]?.milestoneTitle).toBeNull()
      }
    }

    // Bounded account deletion drains all 4 owner M5 tables while keeping server signing key registry intact
    let totalDeleted = 0
    while (true) {
      const n = await t.run(ctx => drainLearnM5CapstonesForAccountDeletion(ctx, USER_A.tokenIdentifier, 2))
      if (n === 0) break
      totalDeleted += n
    }
    expect(totalDeleted).toBe(4)
    const remaining = await t.run(async (ctx) => ({
      artifacts: (await ctx.db.query('learnM5CapstoneArtifacts').take(5)).length,
      receipts: (await ctx.db.query('learnM5CapstoneLocalReceipts').take(5)).length,
      awards: (await ctx.db.query('learnM5CapstoneAwards').take(5)).length,
      links: (await ctx.db.query('learnM5CompetenceLinks').take(5)).length,
      keys: (await ctx.db.query('learnM5CompetenceSigningKeys').take(5)).length,
    }))
    expect(remaining).toEqual({ artifacts: 0, receipts: 0, awards: 0, links: 0, keys: 1 })
  }, 30_000)

  test('Stage 0 regression: case-preserving URL deduplication & authority-map keying never masks withdrawn lowercase sibling across award eligibility, live verification, and owner export', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    const MIXED_CASE_URL = 'https://docs.example.org/Guide/Intro'
    const LOWER_CASE_URL = 'https://docs.example.org/guide/intro'

    await seedPublicSource(t, SOURCE_URL_A, 0)
    await seedPublicSource(t, MIXED_CASE_URL, 0, 'c'.repeat(64))
    await seedPublicSource(t, LOWER_CASE_URL, 0, 'd'.repeat(64))
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-case-v1', nowMs: BASE_TIME })

    // Capstone #1: attach with BOTH mixed-case and lowercase siblings permitted, award & issue competence link
    const cap1 = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-case-verify', kind: 'github_repo', title: 'Case Preserving Verification',
      summary: 'Pins both mixed-case and lowercase canonical documentation paths independently.',
      artifactUrl: 'https://github.com/learner-lab/case-verify',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [MIXED_CASE_URL, LOWER_CASE_URL],
    })
    if (!cap1.ok) throw new Error('expected cap1 attach ok')
    const caseOpp1 = await seedFreshDefenseOpportunity(t, seeded, 'case1')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: cap1.capstoneArtifactId, defenseOpportunityId: caseOpp1 })
    const def1 = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: caseOpp1, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    const award1 = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap1.capstoneArtifactId, defenseSubmissionId: def1.defenseSubmissionId, defenseAttemptId: def1.defenseAttemptId,
    })
    expect(award1).toMatchObject({ ok: true, awarded: true })
    const link1 = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: cap1.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!link1.ok) throw new Error('expected link1 ok')
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link1.credentialRef })).toMatchObject({ verified: true, status: 'verified' })

    // Capstone #2: attach while both are permitted, open handoff, then withdraw ONLY the lowercase sibling!
    const cap2 = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-case-award-block', kind: 'github_repo', title: 'Case Preserving Award Gate',
      summary: 'Ensures withdrawn lowercase sibling blocks award eligibility even when mixed-case sibling stays permitted.',
      artifactUrl: 'https://github.com/learner-lab/case-award',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [MIXED_CASE_URL, LOWER_CASE_URL],
    })
    if (!cap2.ok) throw new Error('expected cap2 attach ok')
    const caseOpp2 = await seedFreshDefenseOpportunity(t, seeded, 'case2')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: cap2.capstoneArtifactId, defenseOpportunityId: caseOpp2 })
    const def2 = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: caseOpp2, acceptedAtMs: BASE_TIME + 15_000 })

    // Withdraw ONLY lowercase `/guide/intro`; `/Guide/Intro` remains `permitted`!
    await t.run(async (ctx) => { await withdrawObservedPublicAccess(ctx, { urls: [LOWER_CASE_URL], reason: 'robots_denied', now: BASE_TIME + 20_000 }) })

    // 1. Award eligibility MUST fail closed (NOT masked by permitted mixed-case sibling!)
    vi.setSystemTime(BASE_TIME + 25_000)
    const blockedAward = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap2.capstoneArtifactId, defenseSubmissionId: def2.defenseSubmissionId, defenseAttemptId: def2.defenseAttemptId,
    })
    expect(blockedAward).toMatchObject({ ok: false, awarded: false, reason: 'source_withdrawn_suppressed' })

    // 2. Live competence verification MUST fail closed immediately
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: link1.credentialRef })).toMatchObject({
      verified: false, status: 'revoked', reason: 'backing_source_withdrawn', reissuanceRequired: true,
    })

    // 3. Owner export MUST suppress artifacts, awards, and competence links
    const authorizationId = await authorizeExport(asA)
    for (const collection of ['learnM5CapstoneArtifacts', 'learnM5CapstoneAwards', 'learnM5CompetenceLinks'] as const) {
      const page: { page: Array<Record<string, unknown>> } = await asA.query(api.dataExport.getUserDataPage, {
        collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page.length, collection).toBeGreaterThanOrEqual(1)
      for (const row of page.page) {
        expect(row.availability, collection).toBe('source_withdrawn_suppressed')
      }
    }
  }, 30_000)

  test('Stage 0 regression: enforces unconditional Learn #20 write/read symmetry, diffStats idempotency replay check, and primary-scoped workspace receipt queries', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    const t = convexTest(schema, modules)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // 1. attachCapstoneDeliverable WITHOUT writeupMeta rejects cross-field Learn #20 concatenation (`title` + `summary`)
    await expect(asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-s20-concat', kind: 'github_repo', title: 'Consensus answ', summary: 'er key architecture walkthrough.',
      artifactUrl: 'https://github.com/learner-lab/consensus-lab',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
    })).rejects.toThrow(/Standard #20|disclosure/i)

    // Attach two valid capstones on the same void/revision
    const capA = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-alpha', kind: 'github_repo', title: 'Alpha Raft Engine', summary: 'Clean architectural summary.',
      artifactUrl: 'https://github.com/learner-lab/alpha',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
    })
    const capB = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-beta', kind: 'github_repo', title: 'Beta Raft Engine', summary: 'Clean architectural summary.',
      artifactUrl: 'https://github.com/learner-lab/beta',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
    })
    if (!capA.ok || !capB.ok) throw new Error('expected attach ok')

    // 2. recordBridgeLocalReceipt rejects cross-field Learn #20 concatenation across workstationLabel + bridgeVersion
    const validSummaryA = await buildSignedBridgeSummary(capA.ownerKey, seeded.objectiveId, { capstoneId: 'cap-alpha', idempotencyKey: 'bridge_sym_001' })
    await expect(asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: capA.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(validSummaryA),
      workstationLabel: 'Workstation rub',
      bridgeVersion: 'ric-runner-v1',
    })).rejects.toThrow(/Standard #20|disclosure/i)

    // 3. diffStats conflict on same idempotencyKey rejects cleanly
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: capA.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(validSummaryA),
    })).toMatchObject({ ok: true, idempotentReplay: false })
    const diffConflictSummary = await buildSignedBridgeSummary(capA.ownerKey, seeded.objectiveId, {
      capstoneId: 'cap-alpha',
      idempotencyKey: 'bridge_sym_001',
      diffStats: { filesChanged: 9, insertions: 310, deletions: 44 },
    })
    await expect(asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: capA.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(diffConflictSummary),
    })).rejects.toThrow(/Conflicting budds-bridge receipt/i)

    // 4. Void-wide receipt count > 32 across two capstones (via re-attach -> receipt cycles) does NOT break getCapstoneWorkspaceState for primary!
    for (let i = 0; i < 20; i++) {
      expect(await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
        learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
        capstoneId: 'cap-alpha', kind: 'github_repo', title: 'Alpha Raft Engine', summary: 'Clean architectural summary.',
        artifactUrl: 'https://github.com/learner-lab/alpha',
        revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
        approvedTestManifestDigest: MANIFEST_SHA256,
      })).toMatchObject({ ok: true })
      const sA = await buildSignedBridgeSummary(capA.ownerKey, seeded.objectiveId, { capstoneId: 'cap-alpha', idempotencyKey: `bridge_a_${String(i).padStart(3, '0')}` })
      expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
        capstoneArtifactId: capA.capstoneArtifactId, localLabSummaryJson: JSON.stringify(sA),
      })).toMatchObject({ ok: true })

      expect(await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
        learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
        capstoneId: 'cap-beta', kind: 'github_repo', title: 'Beta Raft Engine', summary: 'Clean architectural summary.',
        artifactUrl: 'https://github.com/learner-lab/beta',
        revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
        approvedTestManifestDigest: MANIFEST_SHA256,
      })).toMatchObject({ ok: true })
      const sB = await buildSignedBridgeSummary(capB.ownerKey, seeded.objectiveId, { capstoneId: 'cap-beta', idempotencyKey: `bridge_b_${String(i).padStart(3, '0')}` })
      expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
        capstoneArtifactId: capB.capstoneArtifactId, localLabSummaryJson: JSON.stringify(sB),
      })).toMatchObject({ ok: true })
    }
    const wsAlpha = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-alpha' })
    expect(wsAlpha).toMatchObject({ enabled: true, capstoneArtifactId: capA.capstoneArtifactId })
    expect(wsAlpha?.localLabSummary?.capstoneId).toBe('cap-alpha')
  }, 30_000)

  test('Stage 0 regression: fails closed on >32 source dependencies in awardCapstoneFromSealedDefense and verifyCompetenceLink without silent truncation or ZodError', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    // Seed 33 distinct permitted URLs before creating owner snapshots so Phase G backfill does not touch unkeyed test snapshots
    const extraUrls: string[] = []
    for (let i = 0; i < 33; i++) {
      const url = `https://sources.example.org/paper-${String(i).padStart(2, '0')}`
      extraUrls.push(url)
      await seedPublicSource(t, url, 0, `${String(i).padStart(2, '0')}${'e'.repeat(62)}`)
    }
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-ovf-v1', nowMs: BASE_TIME })
    const extraSnapIds = await t.run(async (ctx) => {
      const ids: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 33; i++) {
        const url = extraUrls[i]!
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
          externalKey: `ext-ovf-${i}`, canonicalUrl: url, publicLocator: url, title: `Source ${i}`,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: identityId,
          revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', conflictStatus: 'clear', rightsStatus: 'permitted',
          contentHash: `${String(i).padStart(2, '0')}${'e'.repeat(62)}`, publicLocator: url, privateLocator: url,
          createdAt: BASE_TIME, updatedAt: BASE_TIME,
        })
        ids.push(snapId)
      }
      return ids
    })

    // 1. awardCapstoneFromSealedDefense: 32 URLs on artifact + 1 distinct URL on defense = 33 unique URLs -> MUST fail closed (NO award, NO silent slice!)
    const capOverflow = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-dep-overflow', kind: 'github_repo', title: 'Dependency Overflow Gate',
      summary: 'Tests fail-closed rejection when combined source dependencies exceed 32.',
      artifactUrl: 'https://github.com/learner-lab/dep-overflow',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: extraUrls.slice(0, 32),
    })
    if (!capOverflow.ok) throw new Error('expected capOverflow attach ok')
    const depOpp1 = await seedFreshDefenseOpportunity(t, seeded, 'dep1')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: capOverflow.capstoneArtifactId, defenseOpportunityId: depOpp1 })
    const defOverflow = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: depOpp1, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    const awardRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capOverflow.capstoneArtifactId,
      defenseSubmissionId: defOverflow.defenseSubmissionId,
      defenseAttemptId: defOverflow.defenseAttemptId,
    })
    expect(awardRes).toMatchObject({ ok: false, awarded: false, reason: 'source_dependency_cap_exceeded' })
    expect(await t.run(async ctx => (await ctx.db.query('learnM5CapstoneAwards').take(5)).length)).toBe(0)

    // 2. verifyCompetenceLink: union of link + award + ladder backingSourceUrls > 32 -> fails closed cleanly (`withdrawal_authority_unavailable`), NEVER throws ZodError!
    const capLink = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-link-overflow', kind: 'github_repo', title: 'Link Lineage Overflow Gate',
      summary: 'Tests fail-closed verification when unioned backingSourceUrls exceeds 32.',
      artifactUrl: 'https://github.com/learner-lab/link-overflow',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: extraUrls.slice(0, 16),
    })
    if (!capLink.ok) throw new Error('expected capLink attach ok')
    const depOpp2 = await seedFreshDefenseOpportunity(t, seeded, 'dep2')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: capLink.capstoneArtifactId, defenseOpportunityId: depOpp2 })
    const defLink = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: depOpp2, acceptedAtMs: BASE_TIME + 15_000 })
    vi.setSystemTime(BASE_TIME + 20_000)
    const awardedLinkCap = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capLink.capstoneArtifactId,
      defenseSubmissionId: defLink.defenseSubmissionId,
      defenseAttemptId: defLink.defenseAttemptId,
    })
    expect(awardedLinkCap).toMatchObject({ ok: true, awarded: true })
    if (!awardedLinkCap.ok) throw new Error('expected award ok')
    const issued = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: capLink.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!issued.ok) throw new Error('expected issue ok')

    // Patch award row with 17 distinct additional URLs (union with link's 16 + SOURCE_URL_A = 34 > 32)
    await t.run(async (ctx) => {
      await ctx.db.patch(awardedLinkCap.capstoneAwardId, {
        sourceCanonicalUrls: extraUrls.slice(16, 33),
        sourceSnapshotIds: extraSnapIds.slice(0, 16),
      })
    })
    const verifiedOverflow = await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issued.credentialRef })
    expect(verifiedOverflow).toMatchObject({
      verified: false,
      status: 'unavailable',
      reason: 'withdrawal_authority_unavailable',
      reissuanceRequired: false,
    })
  }, 30_000)

  test('Fix #1 regression: enforces authoritative Phase C defense opportunity binding, rejects pre-handoff submissions, blocks single-use submission/opportunity reuse across distinct capstones, and rejects post-handoff revision drift', async () => {
    m5Flags.appliedCapstones = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const capA = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-bind-a', kind: 'github_repo', title: 'Capstone A', summary: 'First distinct capstone artifact.',
      artifactUrl: 'https://github.com/learner-lab/cap-a',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    const capB = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-bind-b', kind: 'github_repo', title: 'Capstone B', summary: 'Second distinct capstone artifact.',
      artifactUrl: 'https://github.com/learner-lab/cap-b',
      revisionPinKind: 'git_commit_sha', artifactRevision: '1'.repeat(40), deliverableSha256: '2'.repeat(64),
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capA.ok || !capB.ok) throw new Error('expected capA and capB attach ok')

    // Advance clock before opening handoff so we can distinguish post-attach vs pre-handoff timestamps
    vi.setSystemTime(BASE_TIME + 10_000)
    const oppA = await seedFreshDefenseOpportunity(t, seeded, 'bind-a')
    const oppOther = await seedFreshDefenseOpportunity(t, seeded, 'bind-other')
    const oppB = await seedFreshDefenseOpportunity(t, seeded, 'bind-b')

    const handoffA = await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capA.capstoneArtifactId,
      defenseOpportunityId: oppA,
    })
    expect(handoffA).toMatchObject({ ok: true, defenseOpportunityId: oppA, defenseHandoffOpenedAtMs: BASE_TIME + 10_000 })

    const assertCapAPendingRejected = async (label: string) => {
      const ws = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, {
        learningVoidId: seeded.learningVoidId,
        capstoneId: 'cap-bind-a',
      })
      expect(ws, `${label} workspace`).toMatchObject({
        enabled: true,
        withdrawnSourceDetected: true,
        defenseOpportunityId: null,
        deliverable: null,
        writeup: null,
        sealedDefense: null,
        awardsMastery: false,
      })
      expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
        capstoneArtifactId: capA.capstoneArtifactId,
        defenseOpportunityId: oppA,
      }), `${label} handoff replay`).toMatchObject({ ok: false, reason: 'defense_opportunity_unavailable' })
      m5Flags.appliedCapstones = false
      const authId = await authorizeExport(asA)
      const exportPage: { page: Array<Record<string, unknown>> } = await asA.query(api.dataExport.getUserDataPage, {
        collection: 'learnM5CapstoneArtifacts',
        authorizationId: authId,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      const capARow = exportPage.page.find(r => r.capstoneId === 'cap-bind-a')
      expect(capARow, `${label} off-mode export`).toMatchObject({
        availability: 'source_withdrawn_suppressed',
        title: null,
        artifactRevision: null,
      })
      m5Flags.appliedCapstones = true
    }

    // 1. Pre-handoff submission (accepted at BASE_TIME + 5_000, AFTER attach BASE_TIME but BEFORE handoff BASE_TIME + 10_000) MUST fail closed across award, workspace, handoff replay, and off-mode rollback export!
    const preHandoffDef = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppA,
      acceptedAtMs: BASE_TIME + 5_000,
    })
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capA.capstoneArtifactId,
      defenseSubmissionId: preHandoffDef.defenseSubmissionId,
      defenseAttemptId: preHandoffDef.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_predates_handoff' })
    await assertCapAPendingRejected('pre-handoff linked submission')

    // 2. Submission from an UNBOUND opportunity (`oppOther`) MUST fail closed across award, AND when linked onto `oppA`, across workspace, handoff replay, and off-mode rollback export!
    const otherOppDef = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppOther,
      acceptedAtMs: BASE_TIME + 15_000,
    })
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capA.capstoneArtifactId,
      defenseSubmissionId: otherOppDef.defenseSubmissionId,
      defenseAttemptId: otherOppDef.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_opportunity_mismatch' })
    await t.run(async (ctx) => {
      await ctx.db.patch(oppA, {
        submissionId: otherOppDef.defenseSubmissionId,
        authoritativeAttemptId: otherOppDef.defenseAttemptId,
      })
    })
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capA.capstoneArtifactId,
      defenseSubmissionId: otherOppDef.defenseSubmissionId,
      defenseAttemptId: otherOppDef.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_opportunity_mismatch' })
    await assertCapAPendingRejected('wrong-opportunity linked submission')

    // 3. Valid post-handoff defense on bound `oppA`: mismatched attempt-to-submission binding MUST also fail closed across all four surfaces, then valid binding awards capA cleanly
    const validDefA = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppA,
      acceptedAtMs: BASE_TIME + 15_000,
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(oppA, { authoritativeAttemptId: otherOppDef.defenseAttemptId })
    })
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capA.capstoneArtifactId,
      defenseSubmissionId: validDefA.defenseSubmissionId,
      defenseAttemptId: otherOppDef.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_attempt_mismatch' })
    await assertCapAPendingRejected('mismatched linked authoritativeAttemptId')
    await t.run(async (ctx) => {
      await ctx.db.patch(oppA, { authoritativeAttemptId: validDefA.defenseAttemptId })
    })
    vi.setSystemTime(BASE_TIME + 20_000)
    const awardA = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capA.capstoneArtifactId,
      defenseSubmissionId: validDefA.defenseSubmissionId,
      defenseAttemptId: validDefA.defenseAttemptId,
    })
    expect(awardA).toMatchObject({ ok: true, awarded: true, lifecycleState: 'capstone_awarded' })

    // 4. Distinct capstone B CANNOT bind the same `oppA` (already submitted/closed) OR an already-bound open opportunity!
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capB.capstoneArtifactId,
      defenseOpportunityId: oppA,
    })).toMatchObject({ ok: false, reason: 'defense_opportunity_already_submitted_or_closed' })

    // 5. Even with its own `oppB`, capB CANNOT reuse capA's scored defenseSubmissionId AND no third capstone can bind capB's open `oppB`!
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capB.capstoneArtifactId,
      defenseOpportunityId: oppB,
    })).toMatchObject({ ok: true, lifecycleState: 'defense_pending' })
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capB.capstoneArtifactId,
      defenseSubmissionId: validDefA.defenseSubmissionId,
      defenseAttemptId: validDefA.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_submission_already_used' })

    // 6. Post-handoff artifact digest/revision tampering diverges from persisted `defenseHandoffBinding` -> fails closed (verdict is NOT synthesized from candidate artifact!)
    const capC = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-bind-c', kind: 'github_repo', title: 'Capstone C', summary: 'Tests immutable binding.',
      artifactUrl: 'https://github.com/learner-lab/cap-c',
      revisionPinKind: 'git_commit_sha', artifactRevision: '3'.repeat(40), deliverableSha256: '4'.repeat(64),
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capC.ok) throw new Error('expected capC ok')
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capC.capstoneArtifactId,
      defenseOpportunityId: oppB,
    })).toMatchObject({ ok: false, reason: 'defense_opportunity_already_bound' })
    const oppC = await seedFreshDefenseOpportunity(t, seeded, 'bind-c')
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capC.capstoneArtifactId,
      defenseOpportunityId: oppC,
    })).toMatchObject({ ok: true })
    const defC = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppC,
      acceptedAtMs: BASE_TIME + 25_000,
    })
    // Simulate tampered deliverableSha256 deviating from persisted handoff binding -> fails closed on bound digest!
    await t.run(async (ctx) => { await ctx.db.patch(capC.capstoneArtifactId, { deliverableSha256: '5'.repeat(64) }) })
    vi.setSystemTime(BASE_TIME + 30_000)
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capC.capstoneArtifactId,
      defenseSubmissionId: defC.defenseSubmissionId,
      defenseAttemptId: defC.defenseAttemptId,
    })).toMatchObject({ ok: false, awarded: false, reason: 'defense_deliverable_digest_mismatch' })
  }, 30_000)

  test('Fix #2 & Fix #3 regression: strips prohibited #20 scoring metadata from learner workspace, enforces stored rubric/CJK held-out isolation, and suppresses workspace server-side on canonical withdrawal', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-s20-v1', nowMs: BASE_TIME })

    const STORED_RUBRIC_PHRASE = 'Verify Raft term monotonicity across log compaction and leader step-down'
    const STORED_CJK_HELDOUT = '隐藏评测题：推导分布式共识中任期号严格单调递增的日志安全性'
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.objectiveId, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'bounded_rubric',
          responseFormat: 'structured',
          instructions: 'Evaluate Raft protocol invariants without external aids.',
          passingScorePercent: 80,
          criteria: [{ key: 'raft-monotonicity', description: STORED_RUBRIC_PHRASE, weightPercent: 100, essential: true }],
        },
      })
      await ctx.db.patch(seeded.measurementFixture.rows.learnMeasurementItems, {
        prompt: STORED_CJK_HELDOUT,
      })
    })

    // 1. Write-side stored rubric & CJK held-out prompt echo rejection
    await expect(asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-echo-rubric', kind: 'github_repo', title: 'Echo Rubric',
      summary: `Implementation notes: ${STORED_RUBRIC_PHRASE}.`,
      artifactUrl: 'https://github.com/learner-lab/echo-rubric',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
    })).rejects.toThrow(/Standard #20|rubric|disclosure/i)

    await expect(asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-echo-cjk', kind: 'essay_writeup', title: 'CJK Echo Check',
      summary: 'Clean architecture walkthrough.',
      revisionPinKind: 'content_sha256', artifactRevision: DELIVERABLE_SHA256, deliverableSha256: DELIVERABLE_SHA256,
      writeupMeta: { filename: 'design.md', wordCountLabel: '650 words', updatedAtLabel: 'Dec 15', excerpt: `笔记摘录：${STORED_CJK_HELDOUT}` },
    })).rejects.toThrow(/Standard #20|held-out|disclosure/i)

    // 2. Clean capstone lifecycle -> inspect RAW getCapstoneWorkspaceState for zero #20 scoring keys
    const attached = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-clean-ws', kind: 'github_repo', title: 'Fault-Tolerant Raft WAL Engine',
      summary: 'Implements segmented WAL compaction and deterministic partition recovery.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
      writeupMeta: { filename: 'wal-design-memo.md', wordCountLabel: '1,120 words', updatedAtLabel: 'Dec 15', excerpt: 'Segmented write-ahead log flush batching tradeoffs.' },
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!attached.ok) throw new Error('expected clean attach ok')
    const signedSummary = await buildSignedBridgeSummary(attached.ownerKey, seeded.objectiveId, { capstoneId: 'cap-clean-ws', idempotencyKey: 'bridge_s20_01' })
    await expect(asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(signedSummary),
      workstationLabel: STORED_CJK_HELDOUT,
    })).rejects.toThrow(/Standard #20|held-out|disclosure/i)
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: attached.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(signedSummary),
      workstationLabel: 'Workstation-M4',
      bridgeVersion: 'budds-bridge v1.0.0',
      commandLabel: 'budds-bridge run wal-chaos',
    })).toMatchObject({ ok: true })

    const opp = await seedFreshDefenseOpportunity(t, seeded, 's20-ws')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: attached.capstoneArtifactId, defenseOpportunityId: opp })
    const def = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: opp, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: attached.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })).toMatchObject({ ok: true, awarded: true })

    const ws = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
    expect(ws).not.toBeNull()
    expect(ws?.sealedDefense).not.toBeNull()
    const defenseKeys = Object.keys(ws!.sealedDefense!).sort()
    expect(defenseKeys).toEqual([
      'artifactRevisionId', 'assistanceState', 'authoritative', 'capstoneId',
      'deliverableSha256', 'objectiveId', 'passed', 'provenanceTier',
      'scoredAtMs', 'scoringStatus', 'sealedAt', 't0EvidenceChainValid',
    ])
    for (const forbidden of ['allEssentialCriteriaMet', 'scorePercent', 'rubricCommitHash', ...CAPSTONE_STANDARD_20_FORBIDDEN_KEYS]) {
      expect(ws!.sealedDefense!).not.toHaveProperty(forbidden)
    }

    // 3. Read-side stored assessment echo guard catches newly added held-out text colliding with existing workspace text
    const originalPrompt = STORED_CJK_HELDOUT
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.measurementFixture.rows.learnMeasurementItems, {
        prompt: 'Segmented write-ahead log flush batching tradeoffs.',
      })
    })
    await expect(asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId }))
      .rejects.toThrow(/Standard #20|held-out|disclosure/i)
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.measurementFixture.rows.learnMeasurementItems, { prompt: originalPrompt })
    })

    // 4. Fix #3: Canonical source withdrawal returns a minimal SERVER-SIDE suppressed workspace with ZERO deliverable/writeup/bridge/URL leaks!
    await t.run(async (ctx) => { await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_URL_A], reason: 'robots_denied', now: BASE_TIME + 15_000 }) })
    const suppressedWs = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
    expect(suppressedWs).toMatchObject({
      enabled: true,
      deliverable: null,
      writeup: null,
      localLabSummary: null,
      localBridgeMeta: null,
      sealedDefense: null,
      prerequisites: [],
      backingSourceUrls: [],
      activeCredentialRef: null,
      awardsMastery: false,
      withdrawnSourceDetected: true,
    })
    const serializedSuppressed = JSON.stringify(suppressedWs)
    expect(serializedSuppressed).not.toContain('Fault-Tolerant Raft WAL Engine')
    expect(serializedSuppressed).not.toContain('wal-design-memo.md')
    expect(serializedSuppressed).not.toContain('Segmented write-ahead log')
    expect(serializedSuppressed).not.toContain('Workstation-M4')
    expect(serializedSuppressed).not.toContain('budds-bridge run wal-chaos')
    expect(serializedSuppressed).not.toContain(SOURCE_URL_A)
    expect(serializedSuppressed).not.toContain('raft-wal-engine')
  }, 30_000)

  test('Fix #4 regression: enforces authoritative T0 snapshot qualification, revision pinning, and unified prerequisite ladder/excerpt withdrawal across award, verification, and off-mode rollback export', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    await seedPublicSource(t, SOURCE_URL_B, 0, 'b'.repeat(64))
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-t0-v1', nowMs: BASE_TIME })

    const cap = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-t0-auth', kind: 'github_repo', title: 'Authoritative T0 Capstone',
      summary: 'Verifies live T0 source qualification and prerequisite excerpt dependencies.',
      artifactUrl: 'https://github.com/learner-lab/t0-capstone',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!cap.ok) throw new Error('expected cap ok')
    const opp = await seedFreshDefenseOpportunity(t, seeded, 't0')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: opp })
    const def = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: opp, acceptedAtMs: BASE_TIME + 5_000 })

    // 1. Unaccepted source snapshot (`status: 'fetched'`) MUST NOT be marked T0 -> fails closed at award!
    await t.run(async ctx => { await ctx.db.patch(seeded.sourceSnapshotId, { status: 'fetched', effectiveStatus: 'fetched' }) })
    vi.setSystemTime(BASE_TIME + 10_000)
    const unacceptedRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    expect(unacceptedRes).toMatchObject({ ok: false, awarded: false })
    expect(['defense_t0_evidence_chain_invalid', 'source_withdrawn_suppressed']).toContain('reason' in unacceptedRes ? unacceptedRes.reason : '')

    // 2. Unresolved conflict (`conflictStatus: 'unresolved'`) -> fails closed!
    await t.run(async ctx => { await ctx.db.patch(seeded.sourceSnapshotId, { status: 'user_accepted', effectiveStatus: 'user_accepted', conflictStatus: 'unresolved' }) })
    const conflictRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    expect(conflictRes).toMatchObject({ ok: false, awarded: false })
    expect(['defense_t0_evidence_chain_invalid', 'source_withdrawn_suppressed']).toContain('reason' in conflictRes ? conflictRes.reason : '')

    // 3. Snapshot revision drift away from pinned `learnResponseEvidenceLinks` revision -> fails closed!
    await t.run(async ctx => { await ctx.db.patch(seeded.sourceSnapshotId, { conflictStatus: 'clear', revision: 2 }) })
    const driftRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    expect(driftRes).toMatchObject({ ok: false, awarded: false })
    expect(['defense_t0_evidence_chain_invalid', 'source_withdrawn_suppressed']).toContain('reason' in driftRes ? driftRes.reason : '')

    // Restore clean T0 snapshot AND attach a prerequisite ladder excerpt dependency backed by SOURCE_URL_B
    const prereqExcerptId = await t.run(async (ctx) => {
      await ctx.db.patch(seeded.sourceSnapshotId, { revision: 1, recordRevision: 1, conflictStatus: 'clear' })
      const srcIdB = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-prereq-b', canonicalUrl: SOURCE_URL_B, publicLocator: SOURCE_URL_B, title: 'Prereq Source B',
      })
      const snapIdB = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: srcIdB,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', conflictStatus: 'clear',
        rightsStatus: 'permitted', contentHash: 'b'.repeat(64), publicLocator: SOURCE_URL_B, privateLocator: SOURCE_URL_B,
        createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier, sourceSnapshotId: snapIdB,
        locator: 'p.42', excerpt: 'Log matching invariant across leader elections.',
        rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId,
        ladderRecordId: def.prereqLadderId, dependencyKind: 'source_excerpt',
        sourceSnapshotId: snapIdB, sourceExcerptId: excerptId, pinnedRevision: 1, createdAt: BASE_TIME,
      })
      return excerptId
    })

    // Award + issue link succeed when all T0 + prerequisite excerpt dependencies are clean
    const awarded = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    expect(awarded).toMatchObject({ ok: true, awarded: true })
    const issued = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: cap.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!issued.ok) throw new Error('expected issued ok')
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issued.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified' })

    // 4. Withdraw/purge the prerequisite excerpt (`evidencePurgedAt` + `rightsStatus: 'prohibited'`) while SOURCE_URL_A stays permitted!
    // BOTH live verifyCompetenceLink AND off-mode rollback personal export MUST fail closed!
    await t.run(async (ctx) => {
      await ctx.db.patch(prereqExcerptId, { evidencePurgedAt: BASE_TIME + 15_000, rightsStatus: 'prohibited' })
    })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issued.credentialRef }))
      .toMatchObject({ verified: false, status: 'revoked', reason: 'backing_source_withdrawn', reissuanceRequired: true })

    // Off-mode rollback export also closes via unified prerequisite ladder/excerpt evaluator
    m5Flags.appliedCapstones = false
    m5Flags.verifiableCompetenceLinks = false
    const authorizationId = await authorizeExport(asA)
    for (const collection of ['learnM5CapstoneArtifacts', 'learnM5CapstoneAwards', 'learnM5CompetenceLinks'] as const) {
      const page: { page: Array<Record<string, unknown>> } = await asA.query(api.dataExport.getUserDataPage, {
        collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page.length, collection).toBeGreaterThanOrEqual(1)
      expect(page.page[0]?.availability, collection).toBe('source_withdrawn_suppressed')
    }
  }, 30_000)

  test('Fix #6, #7, #9, #10b regression: server-approved public label catalog, deployed secret env isolation, owner revocation fresh reissuance, and deliverable replace metadata/receipt clearing', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Fix #7: Assert signing-domain secret collision against ACTUAL deployed env vars (BYOK keyring JSON, OAuth, Billing, Auth, Calendar, Cross-M5)
    for (const envVar of [
      'BYOK_KEY_ENCRYPTION_KEY',
      'BUDDS_M3_BYOK_BRIDGE_SECRET',
      'M3_OAUTH_TOKEN_HMAC_KEY',
      'BUDDS_M3_BILLING_BRIDGE_SECRET',
      'BETTER_AUTH_SECRET',
      'CALENDAR_TOKEN_ENCRYPTION_KEY',
    ]) {
      vi.stubEnv(envVar, MASTER_KEY)
      await expect(t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: `key-col-${envVar.toLowerCase().replace(/_/gu, '-')}` }), envVar)
        .rejects.toThrow(/unconfigured or collides/i)
      vi.stubEnv(envVar, `distinct-secret-for-${envVar}-00000000`)
    }
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEYS_JSON', JSON.stringify({ k1: MASTER_KEY }))
    await expect(t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'key-col-keyring' }))
      .rejects.toThrow(/unconfigured or collides/i)
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEYS_JSON', '{not-valid-json')
    await expect(t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'key-col-keyring-bad' }))
      .rejects.toThrow(/unconfigured or collides/i)
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEYS_JSON', JSON.stringify({ k1: 'distinct-keyring-secret-00000000' }))

    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-fix-v1', nowMs: BASE_TIME })

    // Fix #10b: Replacing deliverable clears omitted optional metadata (artifactUrl, writeupMeta, approvedTestManifestDigest) and excludes prior-revision bridge receipts
    const v1 = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-replace', kind: 'github_repo', title: 'Replace Metadata Capstone',
      summary: 'Initial commit with URL, writeup, and manifest.',
      artifactUrl: 'https://github.com/learner-lab/old-repo',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
      writeupMeta: { filename: 'old-memo.md', wordCountLabel: '500 words', updatedAtLabel: 'Dec 15', excerpt: 'Initial draft.' },
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!v1.ok) throw new Error('expected v1 ok')
    const v1Summary = await buildSignedBridgeSummary(v1.ownerKey, seeded.objectiveId, { capstoneId: 'cap-replace', idempotencyKey: 'bridge_rep_v1' })
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: v1.capstoneArtifactId, localLabSummaryJson: JSON.stringify(v1Summary),
    })).toMatchObject({ ok: true })
    const wsV1 = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-replace' })
    expect(wsV1?.deliverable?.artifactUrl).toBe('https://github.com/learner-lab/old-repo')
    expect(wsV1?.writeup?.filename).toBe('old-memo.md')
    expect(wsV1?.localLabSummary?.artifactRevision).toBe(COMMIT_SHA)

    // Replace omitting artifactUrl, writeupMeta, approvedTestManifestDigest & switching to a new commit revision
    const COMMIT_SHA_2 = 'b'.repeat(40)
    const v2 = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-replace', kind: 'essay_writeup', title: 'Replace Metadata Capstone v2',
      summary: 'Replaced without URL, writeupMeta, or manifest.',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA_2, deliverableSha256: 'c'.repeat(64),
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    expect(v2).toMatchObject({ ok: true, lifecycleState: 'artifact_attached' })
    const rowV2 = await t.run(ctx => ctx.db.get(v1.capstoneArtifactId))
    expect(rowV2?.artifactUrl).toBeUndefined()
    expect(rowV2?.writeupMeta).toBeUndefined()
    expect(rowV2?.approvedTestManifestDigest).toBeUndefined()
    const wsV2 = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-replace' })
    expect(wsV2?.deliverable?.artifactUrl).toBeUndefined()
    expect(wsV2?.writeup).toBeNull()
    expect(wsV2?.localLabSummary).toBeNull()

    // Award capstone so we can test Fix #6 and Fix #9
    const opp = await seedFreshDefenseOpportunity(t, seeded, 'fix69')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: v1.capstoneArtifactId, defenseOpportunityId: opp })
    const def = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: opp, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: v1.capstoneArtifactId, defenseSubmissionId: def.defenseSubmissionId, defenseAttemptId: def.defenseAttemptId,
    })).toMatchObject({ ok: true, awarded: true })

    // Fix #6: Learner-edited blueprint text with personal name / private-source title is REJECTED fail-closed!
    await t.run(ctx => ctx.db.patch(seeded.objectiveId, { capability: 'Alice Smith Personal Raft Thesis and Acme Internal Doc' }))
    expect(await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: v1.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })).toMatchObject({ ok: false, reason: 'approved_labels_mismatch' })

    // Restore server-approved label wording, issue cred_1, then verify Fix #9 revoke -> old ref stays dead -> fresh cred_2 succeeds!
    await t.run(ctx => ctx.db.patch(seeded.objectiveId, { capability: 'Applied Distributed Storage Raft Consensus and WAL Durability' }))
    const cred1 = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: v1.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!cred1.ok) throw new Error('expected cred1 ok')
    expect(cred1.opaqueUrl).toBe(buildCompetenceVerificationUrl(cred1.credentialRef))

    const revoked1 = await asA.mutation(api.learnM5Capstones.revokeCompetenceLink, { credentialRef: cred1.credentialRef })
    expect(revoked1).toMatchObject({ ok: true, revocationState: 'revoked', previouslyRevokedOrWithdrawn: true })
    const wsRevoked = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-replace' })
    expect(wsRevoked).toMatchObject({
      revocationState: 'revoked',
      previouslyRevokedOrWithdrawn: true,
      activeCredentialRef: null,
      publicVerification: { status: 'revoked', verified: false, reason: 'revoked', reissuanceRequired: true },
    })

    // Fresh reissuance issues brand-new cred_2 while cred_1 stays permanently revoked!
    vi.setSystemTime(BASE_TIME + 12_000)
    const cred2 = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: v1.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!cred2.ok) throw new Error('expected cred2 ok')
    expect(cred2.credentialRef).not.toBe(cred1.credentialRef)
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: cred1.credentialRef }))
      .toMatchObject({ verified: false, status: 'revoked', reason: 'revoked', reissuanceRequired: true })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: cred2.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified', credentialRef: cred2.credentialRef })
    const wsReissued = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-replace' })
    expect(wsReissued).toMatchObject({
      revocationState: 'active',
      activeCredentialRef: cred2.credentialRef,
      publicVerification: { status: 'verified', verified: true, credentialRef: cred2.credentialRef },
    })

    // Fix #6 (live catalog revocation): revoking the server-approved catalog row immediately invalidates cred_2!
    await t.run(ctx => ctx.db.patch(seeded.approvedLabelId, { status: 'revoked', revokedAtMs: BASE_TIME + 14_000 }))
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: cred2.credentialRef }))
      .toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation' })

    // Fix #6 (static flagship starter track catalog): an unmodified flagship track milestone + objective passes without manual catalog seeding!
    const flagshipTrack = FLAGSHIP_STARTER_TRACKS[0]!
    const flagshipObjective = flagshipTrack.objectives.find(o => o.capability.trim().length <= 120) ?? flagshipTrack.objectives[0]!
    const flagshipMilestone = flagshipTrack.milestones.find(m => m.key === flagshipObjective.milestoneKey)!
    const expectedCapabilityLabel = flagshipObjective.capability.trim().length <= 120 ? flagshipObjective.capability.trim() : flagshipObjective.title.trim()
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.milestoneId, { stableKey: flagshipMilestone.key, title: flagshipMilestone.title })
      await ctx.db.patch(seeded.objectiveId, { stableKey: flagshipObjective.key, title: flagshipObjective.title, capability: expectedCapabilityLabel })
    })
    const capStarter = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-starter-catalog', kind: 'github_repo', title: 'Starter Track Capstone',
      summary: 'Validates immutable flagship starter track public competence label catalog.',
      artifactUrl: 'https://github.com/learner-lab/starter-capstone',
      revisionPinKind: 'git_commit_sha', artifactRevision: 'd'.repeat(40), deliverableSha256: 'e'.repeat(64),
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capStarter.ok) throw new Error('expected capStarter ok')
    const oppStarter = await seedFreshDefenseOpportunity(t, seeded, 'starter')
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capStarter.capstoneArtifactId, defenseOpportunityId: oppStarter,
    })).toMatchObject({ ok: true })
    const defStarter = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppStarter, acceptedAtMs: BASE_TIME + 16_000,
    })
    vi.setSystemTime(BASE_TIME + 18_000)
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capStarter.capstoneArtifactId,
      defenseSubmissionId: defStarter.defenseSubmissionId,
      defenseAttemptId: defStarter.defenseAttemptId,
    })).toMatchObject({ ok: true, awarded: true })
    const credStarter = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: capStarter.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    expect(credStarter).toMatchObject({ ok: true })
    if (credStarter.ok) {
      expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: credStarter.credentialRef }))
        .toMatchObject({ verified: true, status: 'verified', capabilityLabel: expectedCapabilityLabel, milestoneTitle: flagshipMilestone.title })
    }
  }, 30_000)

  test('Fix #8 regression: authenticated default-off calls execute literally 0 DB reads and 0 DB writes across ALL endpoints, while pilot spaces stay blocked when enabled', async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    const seeded = await seedCapstoneOwner(t, USER_A)
    const pilotSeeded = await seedCapstoneOwner(t, USER_B, { pilotScoped: true })
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    const fakeArtifactId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('learnM5CapstoneArtifacts', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId,
        milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId, storageVersion: 'learn-v2.m5-capstones-storage.v1',
        contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION, capstoneId: 'tmp-zero', ownerKey: 'usr_zero', mode: 'apply',
        lifecycleState: 'artifact_attached', kind: 'github_repo', title: 'Tmp', summary: 'Tmp summary.',
        revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
        attachedAtMs: BASE_TIME, assessmentRevision: 1, rightsDependent: false, sourceCanonicalUrls: [], revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      await ctx.db.delete(id)
      return id
    })
    const oppId = seeded.measurementFixture.rows.learnAssessmentOpportunities
    const respId = seeded.measurementFixture.rows.learnResponses
    const attId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('masteryAttempts', { userId: USER_A.tokenIdentifier, objectiveId: seeded.objectiveId, attemptedAt: BASE_TIME, idempotencyKey: 'tmp-zero-attempt' })
      await ctx.db.delete(id)
      return id
    })

    // Authenticated off-mode checks across ALL 11 endpoints: ZERO documentsRead, ZERO databaseQueries, ZERO bytesRead, ZERO documentsWritten!
    const checks = [
      {
        name: 'getCapstoneWorkspaceState',
        run: () => asA.run(async ctx => ({
          result: await ctx.runQuery(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'listOwnerCompetenceLinks',
        run: () => asA.run(async ctx => ({
          result: await ctx.runQuery(api.learnM5Capstones.listOwnerCompetenceLinks, { learningVoidId: seeded.learningVoidId }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'verifyCompetenceLink',
        run: () => asA.run(async ctx => ({
          result: await ctx.runQuery(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: 'cred_aaaaaaaaaaaaaaaaaaaa' }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'attachCapstoneDeliverable',
        run: () => asA.run(async ctx => ({
          result: await ctx.runMutation(api.learnM5Capstones.attachCapstoneDeliverable, {
            learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
            capstoneId: 'cap-zero', kind: 'github_repo', title: 'Zero', summary: 'Zero DB reads.',
            revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'recordBridgeLocalReceipt',
        run: () => asA.run(async ctx => ({
          result: await ctx.runMutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
            capstoneArtifactId: fakeArtifactId, localLabSummaryJson: '{}',
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'openSealedDefenseHandoff',
        run: () => asA.run(async ctx => ({
          result: await ctx.runMutation(api.learnM5Capstones.openSealedDefenseHandoff, {
            capstoneArtifactId: fakeArtifactId, defenseOpportunityId: oppId,
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'awardCapstoneFromSealedDefense',
        run: () => asA.run(async ctx => ({
          result: await ctx.runMutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
            capstoneArtifactId: fakeArtifactId, defenseSubmissionId: respId, defenseAttemptId: attId,
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'issueCompetenceLink',
        run: () => asA.run(async ctx => ({
          result: await ctx.runMutation(api.learnM5Capstones.issueCompetenceLink, {
            capstoneArtifactId: fakeArtifactId, learnerConsentGranted: true,
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'revokeCompetenceLink',
        run: () => asA.run(async ctx => ({
          result: await ctx.runMutation(api.learnM5Capstones.revokeCompetenceLink, {
            credentialRef: 'cred_aaaaaaaaaaaaaaaaaaaa',
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'rotateCompetenceSigningKey',
        run: () => t.run(async ctx => ({
          result: await ctx.runMutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'key-zero-1' }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
      {
        name: 'revokeCompetenceSigningKey',
        run: () => t.run(async ctx => ({
          result: await ctx.runMutation(internal.learnM5Capstones.revokeCompetenceSigningKey, { keyId: 'key-zero-1' }),
          metrics: await ctx.meta.getTransactionMetrics(),
        })),
      },
    ]

    for (const check of checks) {
      const { metrics } = await check.run()
      expect(metrics.documentsRead.used, `${check.name} documentsRead`).toBe(0)
      expect(metrics.databaseQueries.used, `${check.name} databaseQueries`).toBe(0)
      expect(metrics.bytesRead.used, `${check.name} bytesRead`).toBe(0)
      expect(metrics.documentsWritten.used, `${check.name} documentsWritten`).toBe(0)
    }

    // When enabled, pilot-scoped learningVoids are still strictly blocked by ordinary-space boundary!
    m5Flags.appliedCapstones = true
    await expect(asB.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: pilotSeeded.learningVoidId }))
      .rejects.toThrow(/pilot|ordinary|not allowed/i)
  }, 30_000)

  test('Stage 0 Delta Finding #1 regression: strips #20 scoring failure split in awardCapstoneFromSealedDefense, enforces stored rubric/CJK held-out echo at award, and includes award.defenseOpportunityId sessionContent.assessmentRubricSnapshot in issueCompetenceLink & verifyCompetenceLink', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-delta1-v1', nowMs: BASE_TIME })

    // 1. Failing defense with `scorePercent: 85, allEssentialCriteriaMet: false` MUST return ONLY `'defense_not_passed'`
    //    (NEVER `'defense_essential_criteria_unmet'` or `'defense_score_below_threshold'`) in reason, blockingReasons, AND eligibility!
    const capEssentialFail = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-s20-essential-fail', kind: 'github_repo', title: 'Distributed Storage Probe A',
      summary: 'Verifies failing defense hides private evaluation breakdown fields.',
      artifactUrl: 'https://github.com/learner-lab/essential-fail',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capEssentialFail.ok) throw new Error('expected capEssentialFail ok')
    const oppEssential = await seedFreshDefenseOpportunity(t, seeded, 'delta1-ess')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capEssentialFail.capstoneArtifactId, defenseOpportunityId: oppEssential,
    })
    const defEssentialFail = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppEssential, scorePercent: 85, allEssentialCriteriaMet: false, acceptedAtMs: BASE_TIME + 5_000,
    })
    vi.setSystemTime(BASE_TIME + 10_000)
    const essentialFailRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capEssentialFail.capstoneArtifactId,
      defenseSubmissionId: defEssentialFail.defenseSubmissionId,
      defenseAttemptId: defEssentialFail.defenseAttemptId,
    })
    expect(essentialFailRes).toMatchObject({
      ok: false,
      awarded: false,
      reason: 'defense_not_passed',
      blockingReasons: ['defense_not_passed'],
      lifecycleState: 'defense_scored',
    })
    const essentialSerialized = JSON.stringify(essentialFailRes)
    expect(essentialSerialized).not.toContain('defense_essential_criteria_unmet')
    expect(essentialSerialized).not.toContain('defense_score_below_threshold')
    if (!essentialFailRes.ok && 'eligibility' in essentialFailRes && essentialFailRes.eligibility) {
      expect(essentialFailRes.eligibility.blockingReasons).toEqual(['defense_not_passed'])
    }

    // 1b. Failing defense with `scorePercent: 72, allEssentialCriteriaMet: true` ALSO returns ONLY `'defense_not_passed'`!
    const capScoreFail = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-s20-score-fail', kind: 'github_repo', title: 'Distributed Storage Probe B',
      summary: 'Verifies failing defense collapses solely to defense_not_passed.',
      artifactUrl: 'https://github.com/learner-lab/score-fail',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capScoreFail.ok) throw new Error('expected capScoreFail ok')
    const oppScore = await seedFreshDefenseOpportunity(t, seeded, 'delta1-score')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capScoreFail.capstoneArtifactId, defenseOpportunityId: oppScore,
    })
    const defScoreFail = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppScore, scorePercent: 72, allEssentialCriteriaMet: true, acceptedAtMs: BASE_TIME + 15_000,
    })
    vi.setSystemTime(BASE_TIME + 20_000)
    const scoreFailRes = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capScoreFail.capstoneArtifactId,
      defenseSubmissionId: defScoreFail.defenseSubmissionId,
      defenseAttemptId: defScoreFail.defenseAttemptId,
    })
    expect(scoreFailRes).toMatchObject({
      ok: false,
      awarded: false,
      reason: 'defense_not_passed',
      blockingReasons: ['defense_not_passed'],
    })
    expect(JSON.stringify(scoreFailRes)).not.toContain('defense_score_below_threshold')
    expect(JSON.stringify(scoreFailRes)).not.toContain('defense_essential_criteria_unmet')

    // 2. Stored rubric / CJK held-out echo in `awardCapstoneFromSealedDefense` is rejected fail-closed!
    const CJK_AWARD_HELDOUT = '隐藏防线：日志截断期间必须保证任期号单调递增且不回滚'
    const capEchoAward = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-s20-award-echo', kind: 'essay_writeup', title: 'Post-Attach Held-Out Collision',
      summary: 'Clean architecture writeup before hidden held-out text is introduced.',
      revisionPinKind: 'content_sha256', artifactRevision: DELIVERABLE_SHA256, deliverableSha256: DELIVERABLE_SHA256,
      writeupMeta: { filename: 'wal-notes.md', wordCountLabel: '800 words', updatedAtLabel: 'Dec 15', excerpt: `架构笔记：${CJK_AWARD_HELDOUT}` },
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capEchoAward.ok) throw new Error('expected capEchoAward ok')
    const oppEcho = await seedFreshDefenseOpportunity(t, seeded, 'delta1-echo')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capEchoAward.capstoneArtifactId, defenseOpportunityId: oppEcho,
    })
    const defEcho = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppEcho, acceptedAtMs: BASE_TIME + 25_000,
    })
    // Now introduce CJK held-out text on the measurement item AFTER attach, BEFORE award -> award MUST reject fail-closed!
    const origItemPrompt = await t.run(async (ctx) => {
      const item = (await ctx.db.get(seeded.measurementFixture.rows.learnMeasurementItems))!
      await ctx.db.patch(item._id, { prompt: CJK_AWARD_HELDOUT })
      return item.prompt
    })
    vi.setSystemTime(BASE_TIME + 30_000)
    await expect(asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capEchoAward.capstoneArtifactId,
      defenseSubmissionId: defEcho.defenseSubmissionId,
      defenseAttemptId: defEcho.defenseAttemptId,
    })).rejects.toThrow(/Standard #20|held-out|rubric|disclosure/i)
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.measurementFixture.rows.learnMeasurementItems, { prompt: origItemPrompt })
    })

    // 3. `sessionContent.assessmentRubricSnapshot` bound to `award.defenseOpportunityId` MUST block BOTH `issueCompetenceLink` and `verifyCompetenceLink`!
    const capSnapGuard = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-s20-opp-snapshot', kind: 'github_repo', title: 'Opportunity Snapshot Guard',
      summary: 'Implements Raft snapshot compaction and deterministic leader failover.',
      artifactUrl: 'https://github.com/learner-lab/opp-snapshot',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!capSnapGuard.ok) throw new Error('expected capSnapGuard ok')
    const oppSnap = await seedFreshDefenseOpportunity(t, seeded, 'delta1-snap')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: capSnapGuard.capstoneArtifactId, defenseOpportunityId: oppSnap,
    })
    const defSnap = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: oppSnap, acceptedAtMs: BASE_TIME + 35_000,
    })
    vi.setSystemTime(BASE_TIME + 40_000)
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: capSnapGuard.capstoneArtifactId,
      defenseSubmissionId: defSnap.defenseSubmissionId,
      defenseAttemptId: defSnap.defenseAttemptId,
    })).toMatchObject({ ok: true, awarded: true })

    // Seed a sessionContent row bound to `oppSnap` whose `assessmentRubricSnapshot` echoes the approved capabilityLabel
    const collidingRubricSnapshot = JSON.stringify({
      version: 'learn-v2.assessment.v1',
      kind: 'bounded_rubric',
      responseFormat: 'structured',
      instructions: 'Applied Distributed Storage Raft Consensus and WAL Durability',
      passingScorePercent: 80,
      criteria: [{ key: 'raft-wal-core', description: 'Applied Distributed Storage Raft Consensus and WAL Durability', weightPercent: 100, essential: true }],
    })
    const oppContentId = await t.run(async (ctx) => {
      const existingSession = (await ctx.db.query('studySessions').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).first())!
      return await ctx.db.insert('sessionContent', {
        userId: USER_A.tokenIdentifier,
        studySessionId: existingSession._id,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        assessmentOpportunityId: oppSnap,
        revision: 2,
        status: 'published',
        assessmentRubricSnapshot: collidingRubricSnapshot,
        createdAt: BASE_TIME + 35_000,
      })
    })
    // 3a. `issueCompetenceLink` MUST reject fail-closed due to `award.defenseOpportunityId` rubric snapshot collision!
    expect(await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: capSnapGuard.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })).toMatchObject({ ok: false, reason: 'approved_labels_mismatch' })

    // 3b. Remove colliding snapshot -> issue succeeds and verifies -> re-introduce colliding snapshot -> `verifyCompetenceLink` MUST fail closed immediately!
    await t.run(async (ctx) => {
      await ctx.db.patch(oppContentId, { assessmentRubricSnapshot: undefined })
    })
    const issuedClean = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: capSnapGuard.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!issuedClean.ok) throw new Error('expected issuedClean ok')
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issuedClean.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified' })

    await t.run(async (ctx) => {
      await ctx.db.patch(oppContentId, { assessmentRubricSnapshot: collidingRubricSnapshot })
    })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issuedClean.credentialRef }))
      .toMatchObject({ verified: false, status: 'invalid', reason: 'policy_violation' })
  }, 30_000)

  test('Stage 0 Delta Finding #2 + Cycle 2 P1 #1/#2 regression: invalidating persisted defense submission, opportunity, scoring execution, OR award snapshot blocks workspace, award replay, issuance, verification, owner list, AND off-mode rollback export', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    await seedPublicSource(t, SOURCE_URL_B, 0, 'b'.repeat(64))
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-delta2-v1', nowMs: BASE_TIME })

    const cap = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-ws-suppress-delta2', kind: 'github_repo', title: 'Workspace Suppression Target',
      summary: 'Unique deliverable prose that must vanish on persisted defense invalidation or award snapshot purge.',
      artifactUrl: 'https://github.com/learner-lab/ws-suppress-delta2',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      writeupMeta: { filename: 'delta2-memo.md', wordCountLabel: '900 words', updatedAtLabel: 'Dec 15', excerpt: 'Sensitive delta2 writeup excerpt.' },
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!cap.ok) throw new Error('expected cap ok')
    const opp = await seedFreshDefenseOpportunity(t, seeded, 'delta2')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: opp })
    const def = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: opp, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    const awarded = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    if (!awarded.ok) throw new Error('expected awarded ok')

    // Clean idempotent replay works without inserting a duplicate award
    const cleanReplay = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    expect(cleanReplay).toMatchObject({
      ok: true,
      awarded: true,
      idempotentReplay: true,
      capstoneAwardId: awarded.capstoneAwardId,
      capabilityLabel: awarded.capabilityLabel,
      milestoneTitle: awarded.milestoneTitle,
    })
    expect(await t.run(async ctx => (await ctx.db.query('learnM5CapstoneAwards').take(5)).length)).toBe(1)

    // Issue a live competence link while clean and confirm baseline verification & owner list
    const issuedLink = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: cap.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!issuedLink.ok) throw new Error('expected issuedLink ok')
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issuedLink.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified', credentialRef: issuedLink.credentialRef })
    const cleanList = await asA.query(api.learnM5Capstones.listOwnerCompetenceLinks, { learningVoidId: seeded.learningVoidId })
    expect(cleanList?.links[0]).toMatchObject({
      credentialRef: issuedLink.credentialRef,
      opaqueUrl: buildCompetenceVerificationUrl(issuedLink.credentialRef),
      verification: { verified: true, status: 'verified' },
    })

    // Baseline: workspace is clean and hydrated
    const cleanWs = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
    expect(cleanWs).toMatchObject({
      enabled: true,
      awardsMastery: true,
      withdrawnSourceDetected: false,
      deliverable: { title: 'Workspace Suppression Target' },
    })

    const assertAllSurfacesBlocked = async (
      label: string,
      expectedVerifyStatus: 'unavailable' | 'revoked',
      expectedVerifyReason: 'withdrawal_authority_unavailable' | 'backing_source_withdrawn',
    ) => {
      // 1. Workspace suppressed server-side
      const ws = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
      expect(ws, `${label} workspace`).toMatchObject({
        enabled: true,
        deliverable: null,
        writeup: null,
        localLabSummary: null,
        localBridgeMeta: null,
        sealedDefense: null,
        prerequisites: [],
        backingSourceUrls: [],
        activeCredentialRef: null,
        awardsMastery: false,
        withdrawnSourceDetected: true,
      })
      const rawWs = JSON.stringify(ws)
      expect(rawWs, `${label} ws`).not.toContain('Workspace Suppression Target')
      expect(rawWs, `${label} ws`).not.toContain('delta2-memo.md')
      expect(rawWs, `${label} ws`).not.toContain('Sensitive delta2 writeup excerpt')
      expect(rawWs, `${label} ws`).not.toContain(SOURCE_URL_A)

      // 2. Award replay fails closed without returning suppressed labels and without inserting a duplicate award
      const replay = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
        capstoneArtifactId: cap.capstoneArtifactId,
        defenseSubmissionId: def.defenseSubmissionId,
        defenseAttemptId: def.defenseAttemptId,
      })
      expect(replay, `${label} award replay`).toMatchObject({ ok: false, enabled: true, awarded: false })
      const rawReplay = JSON.stringify(replay)
      expect(rawReplay, `${label} replay no capabilityLabel`).not.toContain(awarded.capabilityLabel)
      expect(rawReplay, `${label} replay no milestoneTitle`).not.toContain(awarded.milestoneTitle)
      expect(await t.run(async ctx => (await ctx.db.query('learnM5CapstoneAwards').take(5)).length), `${label} no dup award`).toBe(1)

      // 3. New competence link issuance is rejected fail-closed
      const reIssue = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
        capstoneArtifactId: cap.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
      })
      expect(reIssue, `${label} issueCompetenceLink`).toMatchObject({ ok: false, enabled: true })

      // 4. Public verifyCompetenceLink fails closed with allowlisted keys and zero labels
      const verify = await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issuedLink.credentialRef })
      expect(verify, `${label} verifyCompetenceLink`).toMatchObject({
        verified: false,
        status: expectedVerifyStatus,
        reason: expectedVerifyReason,
      })
      expect(Object.keys(verify!).every(k => (PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS as readonly string[]).includes(k)), `${label} allowlist`).toBe(true)
      const rawVerify = JSON.stringify(verify)
      expect(rawVerify, `${label} verify no capabilityLabel`).not.toContain(awarded.capabilityLabel)
      expect(rawVerify, `${label} verify no milestoneTitle`).not.toContain(awarded.milestoneTitle)

      // 5. Owner competence link list suppresses shareable URL and labels
      const ownerList = await asA.query(api.learnM5Capstones.listOwnerCompetenceLinks, { learningVoidId: seeded.learningVoidId })
      expect(ownerList?.links[0], `${label} listOwnerCompetenceLinks`).toMatchObject({
        credentialRef: issuedLink.credentialRef,
        opaqueUrl: null,
        verification: { verified: false, status: expectedVerifyStatus, reason: expectedVerifyReason },
      })
      const rawList = JSON.stringify(ownerList)
      expect(rawList, `${label} list no capabilityLabel`).not.toContain(awarded.capabilityLabel)
      expect(rawList, `${label} list no milestoneTitle`).not.toContain(awarded.milestoneTitle)

      // 6. Off-mode rollback dataExport redacts/suppresses artifact, award, AND competence link rows
      m5Flags.appliedCapstones = false
      m5Flags.verifiableCompetenceLinks = false
      try {
        const authorizationId = await authorizeExport(asA)
        for (const collection of ['learnM5CapstoneArtifacts', 'learnM5CapstoneAwards', 'learnM5CompetenceLinks'] as const) {
          const page: { page: Array<Record<string, unknown>> } = await asA.query(api.dataExport.getUserDataPage, {
            collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 },
          })
          expect(page.page.length, `${label} export ${collection}`).toBeGreaterThanOrEqual(1)
          expect(page.page[0]?.availability, `${label} export ${collection}`).toBe('source_withdrawn_suppressed')
          if (collection === 'learnM5CapstoneArtifacts') expect(page.page[0]?.title, `${label} export title`).toBeNull()
          if (collection === 'learnM5CapstoneAwards' || collection === 'learnM5CompetenceLinks') {
            expect(page.page[0]?.capabilityLabel, `${label} export capabilityLabel`).toBeNull()
            expect(page.page[0]?.milestoneTitle, `${label} export milestoneTitle`).toBeNull()
          }
        }
      }
      finally {
        m5Flags.appliedCapstones = true
        m5Flags.verifiableCompetenceLinks = true
      }
    }

    // (a1) Invalidated persisted defense submission -> ALL 6 surfaces blocked!
    await t.run(async (ctx) => {
      await ctx.db.patch(def.defenseSubmissionId, { invalidatedAt: BASE_TIME + 12_000, evidenceStatus: 'evidence_unavailable' })
    })
    await assertAllSurfacesBlocked('invalidated defense submission', 'unavailable', 'withdrawal_authority_unavailable')
    await t.run(async (ctx) => {
      await ctx.db.patch(def.defenseSubmissionId, { invalidatedAt: undefined, evidenceStatus: 'available' })
    })

    // (a2) Invalidated persisted defense opportunity -> ALL 6 surfaces blocked!
    await t.run(async (ctx) => {
      await ctx.db.patch(opp, { invalidatedAt: BASE_TIME + 13_000, phase: 'invalid' })
    })
    await assertAllSurfacesBlocked('invalidated defense opportunity', 'unavailable', 'withdrawal_authority_unavailable')
    await t.run(async (ctx) => {
      await ctx.db.patch(opp, { invalidatedAt: undefined, phase: 'scored_pass' })
    })

    // (a3) Invalidated persisted scoring execution -> ALL 6 surfaces blocked!
    const execId = await t.run(async (ctx) => {
      const execs = await ctx.db.query('learnScoringExecutions')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', USER_A.tokenIdentifier).eq('submissionId', def.defenseSubmissionId))
        .take(4)
      const first = execs[0]!
      await ctx.db.patch(first._id, { invalidatedAt: BASE_TIME + 14_000 })
      return first._id
    })
    await assertAllSurfacesBlocked('invalidated scoring execution', 'unavailable', 'withdrawal_authority_unavailable')
    await t.run(async (ctx) => {
      await ctx.db.patch(execId, { invalidatedAt: undefined })
    })

    // After restoring clean persisted defense, idempotent award replay and verification succeed cleanly again
    expect(await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })).toMatchObject({ ok: true, awarded: true, idempotentReplay: true, capstoneAwardId: awarded.capstoneAwardId })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issuedLink.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified' })

    // (b) Award `sourceSnapshotIds` / excerpt withdrawn/purged while SOURCE_URL_A stays permitted -> ALL 6 surfaces blocked!
    const extraAwardExcerptId = await t.run(async (ctx) => {
      const srcIdB = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-award-snap-b', canonicalUrl: SOURCE_URL_B, publicLocator: SOURCE_URL_B, title: 'Award Backing B',
      })
      const snapIdB = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: srcIdB,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', conflictStatus: 'clear',
        rightsStatus: 'permitted', contentHash: 'b'.repeat(64), publicLocator: SOURCE_URL_B, privateLocator: SOURCE_URL_B,
        createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier, sourceSnapshotId: snapIdB,
        locator: 'sec.3', excerpt: 'Award snapshot excerpt backing consensus durability.',
        rightsStatus: 'permitted',
      })
      const existingAward = (await ctx.db.get(awarded.capstoneAwardId))!
      await ctx.db.patch(awarded.capstoneAwardId, {
        sourceSnapshotIds: [...existingAward.sourceSnapshotIds, snapIdB],
      })
      return excerptId
    })
    // Before purge: workspace is still clean
    expect(await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId }))
      .toMatchObject({ enabled: true, awardsMastery: true, withdrawnSourceDetected: false })

    // Purge excerpt on `matchingAward.sourceSnapshotIds` -> ALL 6 surfaces immediately fail closed!
    await t.run(async (ctx) => {
      await ctx.db.patch(extraAwardExcerptId, { evidencePurgedAt: BASE_TIME + 15_000, rightsStatus: 'prohibited' })
    })
    await assertAllSurfacesBlocked('purged award sourceSnapshotIds excerpt', 'revoked', 'backing_source_withdrawn')
  }, 30_000)

  test('Cycle 2 P1 #3 + sibling replay regression: pending defense invalidation, tampered/partial defenseHandoffBinding, and withdrawn source suppress workspace, export, and handoff/bridge replays', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const cap = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-pending-defense-guard', kind: 'github_repo', title: 'Pending Defense Guard Title',
      summary: 'Pending defense deliverable summary that must suppress when handoff is invalidated or tampered.',
      artifactUrl: 'https://github.com/learner-lab/pending-defense-guard',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
      writeupMeta: { filename: 'pending-memo.md', wordCountLabel: '640 words', updatedAtLabel: 'Dec 16', excerpt: 'Pending defense writeup excerpt.' },
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!cap.ok) throw new Error('expected cap ok')
    const signedBridge = await buildSignedBridgeSummary(cap.ownerKey, seeded.objectiveId, {
      capstoneId: 'cap-pending-defense-guard', idempotencyKey: 'bridge_pending_guard_1',
    })
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: cap.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(signedBridge),
      workstationLabel: 'Pending-Workstation-M4',
      bridgeVersion: 'budds-bridge v1.0.0',
      commandLabel: 'budds-bridge run pending-check',
    })).toMatchObject({ ok: true, idempotentReplay: false })

    // Open pending defense handoff WITHOUT any submission, attempt, or award yet
    const pendingOpp = await seedFreshDefenseOpportunity(t, seeded, 'pending-guard')
    const handoff = await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: pendingOpp,
    })
    expect(handoff).toMatchObject({ ok: true, lifecycleState: 'defense_pending', defenseOpportunityId: pendingOpp })

    // Baseline: workspace shows pending handoff cleanly and idempotent replay succeeds
    const cleanPendingWs = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
    expect(cleanPendingWs).toMatchObject({
      enabled: true,
      lifecycleState: 'defense_pending',
      defenseOpportunityId: pendingOpp,
      deliverable: { title: 'Pending Defense Guard Title' },
      writeup: { filename: 'pending-memo.md' },
      localBridgeMeta: { workstationLabel: 'Pending-Workstation-M4' },
      withdrawnSourceDetected: false,
    })
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: pendingOpp,
    })).toMatchObject({ ok: true, idempotentReplay: true, defenseOpportunityId: pendingOpp })

    const assertPendingSuppressed = async (label: string) => {
      const ws = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId })
      expect(ws, label).toMatchObject({
        enabled: true,
        defenseOpportunityId: null,
        deliverable: null,
        writeup: null,
        localLabSummary: null,
        localBridgeMeta: null,
        sealedDefense: null,
        prerequisites: [],
        backingSourceUrls: [],
        awardsMastery: false,
        withdrawnSourceDetected: true,
      })
      const raw = JSON.stringify(ws)
      expect(raw, label).not.toContain('Pending Defense Guard Title')
      expect(raw, label).not.toContain('pending-memo.md')
      expect(raw, label).not.toContain('Pending defense writeup excerpt')
      expect(raw, label).not.toContain('Pending-Workstation-M4')
      expect(raw, label).not.toContain(SOURCE_URL_A)
    }

    const origArtifact = (await t.run(ctx => ctx.db.get(cap.capstoneArtifactId)))!

    // (a) Invalidated pending defenseOpportunityId (with NO submission/attempt/award) -> full workspace suppression + replay blocked + off-mode export suppressed!
    await t.run(async (ctx) => {
      await ctx.db.patch(pendingOpp, { invalidatedAt: BASE_TIME + 2_000, phase: 'cancelled', evidenceStatus: 'evidence_unavailable' })
    })
    await assertPendingSuppressed('invalidated pending defenseOpportunityId')
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: pendingOpp,
    })).toMatchObject({ ok: false, reason: 'defense_opportunity_unavailable' })
    m5Flags.appliedCapstones = false
    const authIdPending = await authorizeExport(asA)
    for (const collection of ['learnM5CapstoneArtifacts', 'learnM5CapstoneLocalReceipts'] as const) {
      const page: { page: Array<Record<string, unknown>> } = await asA.query(api.dataExport.getUserDataPage, {
        collection, authorizationId: authIdPending, paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page[0]?.availability, `pending invalidated export ${collection}`).toBe('source_withdrawn_suppressed')
    }
    m5Flags.appliedCapstones = true
    await t.run(async (ctx) => {
      await ctx.db.patch(pendingOpp, { invalidatedAt: undefined, phase: 'ready', evidenceStatus: 'available' })
    })

    // (b) Tampered/mismatched defenseHandoffBinding -> full workspace suppression + replay blocked!
    await t.run(async (ctx) => {
      await ctx.db.patch(cap.capstoneArtifactId, {
        defenseHandoffBinding: { ...origArtifact.defenseHandoffBinding!, deliverableSha256: '9'.repeat(64) },
      })
    })
    await assertPendingSuppressed('tampered defenseHandoffBinding')
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: pendingOpp,
    })).toMatchObject({ ok: false, reason: 'defense_opportunity_unavailable' })

    // (c1) Partial pending handoff: defenseOpportunityId WITHOUT defenseHandoffBinding -> full workspace suppression!
    await t.run(async (ctx) => {
      await ctx.db.patch(cap.capstoneArtifactId, {
        defenseOpportunityId: pendingOpp,
        defenseHandoffBinding: undefined,
      })
    })
    await assertPendingSuppressed('partial handoff: opportunity without binding')

    // (c2) Partial pending handoff: defenseHandoffBinding WITHOUT defenseOpportunityId -> full workspace suppression!
    await t.run(async (ctx) => {
      await ctx.db.patch(cap.capstoneArtifactId, {
        defenseOpportunityId: undefined,
        defenseHandoffBinding: origArtifact.defenseHandoffBinding,
      })
    })
    await assertPendingSuppressed('partial handoff: binding without opportunity')

    // Restore valid pending handoff before testing linked submission invalidation
    await t.run(async (ctx) => {
      await ctx.db.patch(cap.capstoneArtifactId, {
        defenseOpportunityId: pendingOpp,
        defenseHandoffBinding: origArtifact.defenseHandoffBinding,
        defenseHandoffOpenedAtMs: origArtifact.defenseHandoffOpenedAtMs,
      })
    })
    // (c3) Pending opportunity bound to an invalidated submission (before artifact records submissionId) -> full workspace suppression!
    const linkedPendingDef = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, {
      defenseOpportunityId: pendingOpp, acceptedAtMs: BASE_TIME + 3_000,
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(linkedPendingDef.defenseSubmissionId, { invalidatedAt: BASE_TIME + 4_000, evidenceStatus: 'evidence_unavailable' })
    })
    await assertPendingSuppressed('pending opportunity linked to invalidated submission')
    await t.run(async (ctx) => {
      await ctx.db.patch(pendingOpp, { phase: 'ready', submissionId: undefined, authoritativeAttemptId: undefined })
    })

    // Verify workspace returns clean once pending opportunity is restored
    expect(await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId }))
      .toMatchObject({ enabled: true, withdrawnSourceDetected: false, deliverable: { title: 'Pending Defense Guard Title' } })

    // (d) Sibling replay audit: withdrawing SOURCE_URL_A blocks BOTH openSealedDefenseHandoff replay AND recordBridgeLocalReceipt replay!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_URL_A], reason: 'robots_denied', now: BASE_TIME + 5_000 })
    })
    expect(await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: pendingOpp,
    })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: cap.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(signedBridge),
    })).toMatchObject({ ok: false, enabled: true, awardsMastery: false, reason: 'source_withdrawn_suppressed' })
  }, 30_000)

  test('Cycle 2 P1 #4 + P1 #1 overflow regression: post-award prerequisite rubric or held-out collision blocks workspace, award replay, issueCompetenceLink, verifyCompetenceLink, AND listOwnerCompetenceLinks', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, { keyId: 'budds-ed25519-prereq-s20-v1', nowMs: BASE_TIME })

    const cap = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-prereq-s20', kind: 'github_repo', title: 'Prereq Standard 20 Capstone',
      summary: 'Implements log replication recovery invariants cleanly.',
      artifactUrl: 'https://github.com/learner-lab/prereq-s20',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!cap.ok) throw new Error('expected cap ok')
    const opp = await seedFreshDefenseOpportunity(t, seeded, 'prereq-s20')
    await asA.mutation(api.learnM5Capstones.openSealedDefenseHandoff, { capstoneArtifactId: cap.capstoneArtifactId, defenseOpportunityId: opp })
    const def = await seedAuthoritativeDefenseAndRetainedLadders(t, seeded, { defenseOpportunityId: opp, acceptedAtMs: BASE_TIME + 5_000 })
    vi.setSystemTime(BASE_TIME + 10_000)
    const awarded = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    if (!awarded.ok) throw new Error('expected awarded ok')
    const issued = await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: cap.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
    })
    if (!issued.ok) throw new Error('expected issued ok')

    // Baseline clean across all surfaces
    expect(await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId }))
      .toMatchObject({ enabled: true, awardsMastery: true, withdrawnSourceDetected: false })
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issued.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified' })

    const assertAllStandard20Blocked = async (label: string) => {
      // 1. Workspace rejects fail-closed
      await expect(
        asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId }),
        `${label} workspace`,
      ).rejects.toThrow(/Standard #20|rubric|held-out|disclosure/i)

      // 2. Award replay fails closed without leaking suppressed labels and without inserting a duplicate award
      const replay = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
        capstoneArtifactId: cap.capstoneArtifactId,
        defenseSubmissionId: def.defenseSubmissionId,
        defenseAttemptId: def.defenseAttemptId,
      })
      expect(replay, `${label} award replay`).toMatchObject({
        ok: false, enabled: true, awarded: false, reason: 'standard_20_violation',
      })
      expect(JSON.stringify(replay), `${label} replay no capabilityLabel`).not.toContain(awarded.capabilityLabel)
      expect(JSON.stringify(replay), `${label} replay no milestoneTitle`).not.toContain(awarded.milestoneTitle)
      expect(await t.run(async ctx => (await ctx.db.query('learnM5CapstoneAwards').take(5)).length), `${label} no dup`).toBe(1)

      // 3. issueCompetenceLink rejects fail-closed
      expect(await asA.mutation(api.learnM5Capstones.issueCompetenceLink, {
        capstoneArtifactId: cap.capstoneArtifactId, learnerConsentGranted: true, ttlDays: 90,
      }), `${label} issueCompetenceLink`).toMatchObject({ ok: false, enabled: true, reason: 'approved_labels_mismatch' })

      // 4. verifyCompetenceLink fails closed (`policy_violation`, zero labels)
      const verify = await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issued.credentialRef })
      expect(verify, `${label} verifyCompetenceLink`).toMatchObject({
        verified: false, status: 'invalid', reason: 'policy_violation',
      })
      expect(JSON.stringify(verify), `${label} verify no labels`).not.toContain(awarded.capabilityLabel)
      expect(JSON.stringify(verify), `${label} verify no milestoneTitle`).not.toContain(awarded.milestoneTitle)

      // 5. listOwnerCompetenceLinks suppresses shareable URL and labels
      const ownerList = await asA.query(api.learnM5Capstones.listOwnerCompetenceLinks, { learningVoidId: seeded.learningVoidId })
      expect(ownerList?.links[0], `${label} listOwnerCompetenceLinks`).toMatchObject({
        credentialRef: issued.credentialRef,
        opaqueUrl: null,
        verification: { verified: false, status: 'invalid', reason: 'policy_violation' },
      })
      expect(JSON.stringify(ownerList), `${label} list no labels`).not.toContain(awarded.capabilityLabel)
    }

    // (a) Post-award newly stored PREREQUISITE objective rubric matching approved capabilityLabel
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.prereqObjectiveId, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'bounded_rubric',
          responseFormat: 'structured',
          instructions: 'Evaluate prerequisite durability guarantees.',
          passingScorePercent: 80,
          criteria: [{ key: 'prereq-c1', description: awarded.capabilityLabel, weightPercent: 100, essential: true }],
        },
      })
    })
    await assertAllStandard20Blocked('prerequisite rubric matching capabilityLabel')
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.prereqObjectiveId, { assessmentContract: undefined })
    })

    // Confirm clean again after clearing prerequisite rubric
    expect(await t.query(api.learnM5Capstones.verifyCompetenceLink, { credentialRef: issued.credentialRef }))
      .toMatchObject({ verified: true, status: 'verified' })

    // (b) Post-award newly stored PREREQUISITE learnMeasurementItems held-out prompt matching approved milestoneTitle
    const prereqItemId = await t.run(async (ctx) => {
      const templateItem = (await ctx.db.get(seeded.measurementFixture.rows.learnMeasurementItems))!
      const { _id: _iId, _creationTime: _iCt, ...itemRest } = templateItem
      return await ctx.db.insert('learnMeasurementItems', {
        ...itemRest,
        objectiveId: seeded.prereqObjectiveId,
        itemKey: 'prereq-heldout-item',
        prompt: awarded.milestoneTitle,
      })
    })
    await assertAllStandard20Blocked('prerequisite measurement item matching milestoneTitle')
    await t.run(async (ctx) => {
      await ctx.db.delete(prereqItemId)
    })

    // (c) Evidence scan overflow on award replay fails closed with zero labels & zero duplicate awards
    await t.run(async (ctx) => {
      for (let i = 0; i < M5_CAPSTONE_BOUNDED_LIMITS.maxEvidenceLinksPerSubmission; i++) {
        await ctx.db.insert('learnResponseEvidenceLinks', {
          storageVersion: 'learn-v2.measurement-storage.v1',
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, submissionId: def.defenseSubmissionId,
          aggregate: { learningVoidId: seeded.learningVoidId }, evidenceStatus: 'available',
          dependency: { kind: 'snapshot', sourceSnapshotId: seeded.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: `replay-ov-${i}` },
          createdAt: BASE_TIME + 12_000 + i,
        })
      }
    })
    const overflowReplay = await asA.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: cap.capstoneArtifactId,
      defenseSubmissionId: def.defenseSubmissionId,
      defenseAttemptId: def.defenseAttemptId,
    })
    expect(overflowReplay).toMatchObject({
      ok: false, enabled: true, awarded: false, reason: 'withdrawal_authority_unavailable',
    })
    expect(JSON.stringify(overflowReplay)).not.toContain(awarded.capabilityLabel)
    expect(JSON.stringify(overflowReplay)).not.toContain(awarded.milestoneTitle)
    expect(await t.run(async ctx => (await ctx.db.query('learnM5CapstoneAwards').take(5)).length)).toBe(1)
  }, 30_000)

  test('Cycle 2 P2-low regression: same-revision workspace receipt selection requires matching approvedTestManifestDigest (cleared and changed)', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.bridgeLocalVerification = true
    const t = convexTest(schema, modules)
    await seedPublicSource(t, SOURCE_URL_A, 0)
    const seeded = await seedCapstoneOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const MANIFEST_SHA256_2 = '2'.repeat(64)

    // 1. Attach with COMMIT_SHA + MANIFEST_SHA256 and record valid bridge receipt
    const v1 = await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-manifest-digest', kind: 'github_repo', title: 'Manifest Digest Pin Capstone',
      summary: 'Tests same-revision manifest digest matching for local bridge receipts.',
      artifactUrl: 'https://github.com/learner-lab/manifest-digest',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })
    if (!v1.ok) throw new Error('expected v1 ok')
    const r1Summary = await buildSignedBridgeSummary(v1.ownerKey, seeded.objectiveId, {
      capstoneId: 'cap-manifest-digest',
      artifactRevision: COMMIT_SHA,
      approvedTestManifestDigest: MANIFEST_SHA256,
      idempotencyKey: 'bridge_manifest_1',
    })
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: v1.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(r1Summary),
      workstationLabel: 'Workstation-M1',
    })).toMatchObject({ ok: true })
    const ws1 = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-manifest-digest' })
    expect(ws1?.localLabSummary?.approvedTestManifestDigest).toBe(MANIFEST_SHA256)
    expect(ws1?.localBridgeMeta?.workstationLabel).toBe('Workstation-M1')

    // 2. Replace keeping EXACT SAME artifactRevision & assessmentRevision, but CLEARING approvedTestManifestDigest -> stale receipt MUST NOT be selected!
    expect(await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-manifest-digest', kind: 'github_repo', title: 'Manifest Digest Cleared',
      summary: 'Same commit revision with cleared approved test manifest digest.',
      artifactUrl: 'https://github.com/learner-lab/manifest-digest',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })).toMatchObject({ ok: true })
    const wsCleared = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-manifest-digest' })
    expect(wsCleared?.localLabSummary).toBeNull()
    expect(wsCleared?.localBridgeMeta).toBeNull()

    // 3. Replace keeping EXACT SAME artifactRevision & assessmentRevision, with CHANGED approvedTestManifestDigest -> stale receipt STILL NOT selected!
    expect(await asA.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, objectiveId: seeded.objectiveId,
      capstoneId: 'cap-manifest-digest', kind: 'github_repo', title: 'Manifest Digest Changed',
      summary: 'Same commit revision with updated approved test manifest digest.',
      artifactUrl: 'https://github.com/learner-lab/manifest-digest',
      revisionPinKind: 'git_commit_sha', artifactRevision: COMMIT_SHA, deliverableSha256: DELIVERABLE_SHA256,
      approvedTestManifestDigest: MANIFEST_SHA256_2,
      sourceCanonicalUrls: [SOURCE_URL_A],
    })).toMatchObject({ ok: true })
    const wsChanged = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-manifest-digest' })
    expect(wsChanged?.localLabSummary).toBeNull()
    expect(wsChanged?.localBridgeMeta).toBeNull()

    // 4. Record new receipt matching MANIFEST_SHA256_2 -> workspace now selects the matching receipt!
    vi.setSystemTime(BASE_TIME + 5_000)
    const r2Summary = await buildSignedBridgeSummary(v1.ownerKey, seeded.objectiveId, {
      capstoneId: 'cap-manifest-digest',
      artifactRevision: COMMIT_SHA,
      approvedTestManifestDigest: MANIFEST_SHA256_2,
      idempotencyKey: 'bridge_manifest_2',
    })
    expect(await asA.mutation(api.learnM5Capstones.recordBridgeLocalReceipt, {
      capstoneArtifactId: v1.capstoneArtifactId,
      localLabSummaryJson: JSON.stringify(r2Summary),
      workstationLabel: 'Workstation-M2',
    })).toMatchObject({ ok: true })
    const ws2 = await asA.query(api.learnM5Capstones.getCapstoneWorkspaceState, { learningVoidId: seeded.learningVoidId, capstoneId: 'cap-manifest-digest' })
    expect(ws2?.localLabSummary?.approvedTestManifestDigest).toBe(MANIFEST_SHA256_2)
    expect(ws2?.localBridgeMeta?.workstationLabel).toBe('Workstation-M2')
  }, 30_000)
})
