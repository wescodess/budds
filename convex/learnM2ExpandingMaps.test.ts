/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
} from '../shared/learn-m2-capabilities'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import {
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
} from '../shared/learn-review-clock'
import { LearnAccessError } from '../shared/learn-v2-errors'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { markOwnerHasM2DailyLoopRecordsOrFailInTx } from './learnM2ExpandingMaps'
import {
  approveConceptMappingInTx,
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { computeObjectiveSubjectDigest } from './lib/learnConceptLineage'
import {
  commitVerifiedPublicAccess,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import {
  ensureReviewClockPolicyInTx,
  FSRS7_POLICY_KEY,
} from './lib/learnReviewClock'
import { openEvidenceDisputeInTx } from './lib/learnV2LearnerModelControls'
import schema from './schema'

const m2ExpandingFlags = vi.hoisted(() => ({
  enabled: true,
  actualHasM2: false,
  actualHasExpanding: false,
  actualExpandingFlag: false,
  actualIsEnabled: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  m2ExpandingFlags.actualHasM2 = actual.HAS_M2_DAILY_LOOP_CAPABILITIES
  m2ExpandingFlags.actualHasExpanding = actual.HAS_M2_EXPANDING_MAPS_CAPABILITY
  m2ExpandingFlags.actualExpandingFlag = actual.LEARN_M2_CAPABILITIES.expandingMaps
  m2ExpandingFlags.actualIsEnabled = actual.isLearnM2ExpandingMapsEnabled()
  return {
    ...actual,
    get HAS_M2_EXPANDING_MAPS_CAPABILITY() {
      return m2ExpandingFlags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        dailyLoop: actual.LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop,
        expandingMaps: m2ExpandingFlags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: actual.LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop,
        expandingMaps: m2ExpandingFlags.enabled,
      }
    },
    isLearnM2ExpandingMapsEnabled() {
      return m2ExpandingFlags.enabled
    },
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER_A = {
  tokenIdentifier: 'https://m2-expanding.example|owner-a',
  name: 'Alice Expanding',
  email: 'alice.expanding@example.com',
}

const OWNER_B = {
  tokenIdentifier: 'https://m2-expanding.example|owner-b',
  name: 'Bob Expanding',
  email: 'bob.expanding@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`

const PRIVACY_CANARIES = {
  rubricInstructions: 'SECRET_RUBRIC_INSTRUCTIONS_CANARY_901',
  gradingCriterion: 'SECRET_GRADING_CRITERION_CANARY_902',
  rubricSnapshot: 'SECRET_RUBRIC_SNAPSHOT_CANARY_903',
  criterionResults: 'SECRET_ANSWER_KEY_CRITERION_CANARY_904',
  learnerDraft: 'SECRET_LEARNER_DRAFT_CANARY_905',
  rawExcerpt: 'SECRET_RAW_EXCERPT_CANARY_906',
  sourceUrl: 'https://private.example.internal/canary-907',
  generatorVersion: 'SECRET_GENERATOR_VERSION_CANARY_908',
  generationModel: 'SECRET_PROVIDER_MODEL_CANARY_909',
  generationRequestId: 'SECRET_PROVIDER_REQ_CANARY_910',
} as const

async function drainAccountDeletion(t: TestConvex<typeof schema>, userId: string) {
  for (let batch = 0; batch < 120; batch++) {
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
    if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') return
  }
  throw new Error('Account deletion did not finish bounded database phases')
}

async function seedEntitledOwner(
  t: TestConvex<typeof schema>,
  identity: typeof OWNER_A,
  options: { entitled?: boolean } = {},
) {
  const entitled = options.entitled ?? true
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    if (!existing) {
      await ctx.db.insert('users', {
        tokenIdentifier: identity.tokenIdentifier,
        name: identity.name,
        email: identity.email,
        ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      })
    } else if (entitled && existing.learnV2Entitlement?.enabled !== true) {
      await ctx.db.patch(existing._id, {
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
    }
  })
}

async function seedCompletedMissionFixture(
  t: TestConvex<typeof schema>,
  identity: typeof OWNER_A,
  options: {
    title?: string
    voidStatus?: 'active' | 'completed' | 'draft' | 'archived'
    depth?: 'foundational' | 'working' | 'advanced'
    blueprintDesiredDepth?: 'overview' | 'working' | 'deep'
    proofTier?: 'independent' | 'retained'
    mappingRelation?: 'exact' | 'related' | 'none'
    mappingState?: 'approved' | 'suggested'
    seedFsrsClock?: boolean
    clockScheduledDays?: number
    clockStabilityDays?: number
    clockDueOffsetDays?: number
    seedCanaries?: boolean
  } = {},
) {
  await seedEntitledOwner(t, identity)
  const ownerId = identity.tokenIdentifier
  const title = options.title ?? 'Linear Algebra'
  const depth = options.depth ?? 'foundational'
  const proofTier = options.proofTier ?? 'retained'
  const mappingRelation = options.mappingRelation ?? 'exact'
  const mappingState = options.mappingState ?? 'approved'

  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId: ownerId,
      name: `${title} Folder`,
      documentCount: 1,
    })

    const storageId = await ctx.storage.store(new Blob(['private source bytes']))
    const documentId = await ctx.db.insert('documents', {
      userId: ownerId,
      folderId,
      filename: 'notes.pdf',
      fileId: storageId,
      fileSize: 128,
      mimeType: 'application/pdf',
      status: 'success',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
    })

    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: ownerId,
      folderId,
      title,
      status: options.voidStatus ?? 'completed',
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: ownerId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
    })

    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: ownerId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      desiredDepth: options.blueprintDesiredDepth ?? 'overview',
      mode: 'understand',
      sourcePolicy: 'folder_only',
      sessionMinutes: 25,
      ...(options.seedCanaries
        ? {
            generatorVersion: PRIVACY_CANARIES.generatorVersion,
            generationModel: PRIVACY_CANARIES.generationModel,
            generationRequestId: PRIVACY_CANARIES.generationRequestId,
          }
        : {}),
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })

    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: ownerId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      canonicalUrl: options.seedCanaries ? PRIVACY_CANARIES.sourceUrl : undefined,
      title: 'Course Notes',
    })

    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: ownerId,
      learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - 14 * DAY_MS,
    })

    await ctx.db.insert('learnSourceExcerpts', {
      userId: ownerId,
      sourceSnapshotId,
      locator: 'p:1',
      excerpt: options.seedCanaries ? PRIVACY_CANARIES.rawExcerpt : 'Linear combinations span subspaces.',
      rightsStatus: 'permitted',
    })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: ownerId,
      blueprintRevisionId,
      stableKey: 'matrix-eigenvalues',
      order: 0,
      title: 'Compute eigenvalues of 2x2 matrices',
      capability: 'Find characteristic polynomials and solve for eigenvalues',
      depth,
      assessmentContract: {
        version: LEARN_V2_ASSESSMENT_V2_VERSION,
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: options.seedCanaries ? PRIVACY_CANARIES.rubricInstructions : 'Show characteristic equation steps.',
        passingScorePercent: 80,
        criteria: [
          {
            key: 'char-poly',
            description: options.seedCanaries ? PRIVACY_CANARIES.gradingCriterion : 'Correctly constructs det(A - lambda I) = 0',
            weightPercent: 100,
          },
        ],
        essentialCriterionKeys: ['char-poly'],
      },
    })

    await ctx.db.insert('learnObjectiveSources', {
      userId: ownerId,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })

    const indepAt = BASE_TIME - 10 * DAY_MS
    const retAt = BASE_TIME - 2 * DAY_MS

    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId: ownerId,
      blueprintRevisionId,
      objectiveId,
      kind: proofTier === 'retained' ? 'retained_transfer' : 'independent_application',
      attemptedAt: proofTier === 'retained' ? retAt : indepAt,
      idempotencyKey: `attempt-${String(objectiveId)}`,
      serverScorePercent: 95,
      response: options.seedCanaries ? PRIVACY_CANARIES.learnerDraft : 'det(A - lambda I) = 0',
      criterionResultsJson: options.seedCanaries
        ? JSON.stringify([{ key: 'char-poly', note: PRIVACY_CANARIES.criterionResults, awarded: true }])
        : undefined,
      rubricSnapshot: options.seedCanaries ? PRIVACY_CANARIES.rubricSnapshot : undefined,
      usedHint: false,
      usedReveal: false,
      allEssentialCriteriaMet: true,
      sourceSnapshotIdsJson: JSON.stringify([String(sourceSnapshotId)]),
      masteryStateBefore: 'learning',
      masteryStateAfter: proofTier,
      masteryTransitionReason: proofTier === 'retained' ? 'eligible_delayed_pass_retained' : 'unassisted_pass_independent',
    })

    if (proofTier === 'retained') {
      await ctx.db.insert('masteryAttempts', {
        userId: ownerId,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: indepAt,
        idempotencyKey: `attempt-indep-${String(objectiveId)}`,
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        sourceSnapshotIdsJson: JSON.stringify([String(sourceSnapshotId)]),
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })
    }

    const ladderRecordId = await ctx.db.insert('learnMasteryLadderRecords', {
      userId: ownerId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      scopeKey: `scope:${String(blueprintRevisionId)}:${String(objectiveId)}`,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      rung: proofTier,
      liveReadiness: true,
      evidenceAvailability: 'available',
      proofSequenceEpoch: 1,
      recordRevision: proofTier === 'retained' ? 2 : 1,
      independentAttainedAtUtcMs: indepAt,
      ...(proofTier === 'retained' ? { retainedAttainedAtUtcMs: retAt } : {}),
      independentBasis: [],
      retainedBasis: [],
      lastDecisionSequence: proofTier === 'retained' ? 2 : 1,
      lastVerifiedResultAtUtcMs: proofTier === 'retained' ? retAt : indepAt,
      createdAt: indepAt,
      updatedAt: proofTier === 'retained' ? retAt : indepAt,
    })

    let conceptId: Id<'learnConcepts'> | null = null
    let capabilityId: Id<'learnConceptCapabilities'> | null = null
    let mappingId: Id<'learnConceptMappings'> | null = null
    let targetKey: string | null = null

    if (mappingRelation !== 'none') {
      const concept = await createOrUpdateConceptInTx(ctx, ownerId, {
        mode: 'create',
        label: 'Eigenvalues of Linear Operators',
        canonicalDefinition: 'Scalars lambda satisfying Av = lambda v for nonzero vector v.',
        learningVoidId,
        initialCapability: {
          operation: 'Compute eigenvalues of a 2x2 matrix',
          depth,
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          criterionKeys: ['char-poly'],
        },
        now: indepAt,
      })
      conceptId = concept.conceptId
      capabilityId = concept.capabilityId!
      targetKey = buildConceptTargetKey(conceptId, capabilityId)

      const objDoc = (await ctx.db.get(objectiveId))!
      const subjectDigest = computeObjectiveSubjectDigest(objDoc)
      const proposed = await proposeConceptMappingInTx(ctx, ownerId, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${objectiveId}`,
        subjectRevision: 1,
        subjectDigest,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        conceptId,
        capabilityId,
        relation: mappingRelation,
        coveredCriterionKeys: ['char-poly'],
        modelSuggestion: {
          modelVersion: 'test-model.v1',
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          inputDigest: DIGEST_A,
          definitionDigest: concept.definitionDigest,
          demandDigest: concept.capabilityDemandDigest!,
          confidence: 0.96,
        },
        idempotencyKey: `prop-${String(objectiveId)}`,
        now: indepAt,
      })
      mappingId = proposed.mappingId

      if (mappingState === 'approved') {
        await approveConceptMappingInTx(ctx, ownerId, {
          mode: 'existing',
          mappingId,
          expectedMappingRevision: proposed.mappingRevision,
          equivalenceBasis: 'Matches exact capability demand and rubric criteria',
          idempotencyKey: `approve-${String(objectiveId)}`,
          now: indepAt + 100,
        })
      }

      if (options.seedFsrsClock !== false && targetKey) {
        const policy = await ensureReviewClockPolicyInTx(ctx, ownerId, indepAt)
        const scheduledDays = options.clockScheduledDays ?? 18
        const stabilityDays = options.clockStabilityDays ?? 20
        const dueOffsetDays = options.clockDueOffsetDays ?? 5
        await ctx.db.insert('learnReviewClocks', {
          userId: ownerId,
          policyId: policy._id,
          policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
          targetKind: 'concept_capability',
          targetKey,
          targetRevision: 1,
          evidenceKind: 'concept_assessment',
          conceptId,
          capabilityId,
          clockRevision: 1,
          resetEpoch: 1,
          initializationProvenance: 'prospective_new',
          pinnedTimezone: 'UTC',
          stability: stabilityDays,
          stabilityFast: stabilityDays * 0.6,
          difficulty: 4.5,
          state: 'review',
          scheduleStatus: 'scheduled',
          lastReviewAtUtcMs: retAt,
          dueAtUtcMs: BASE_TIME + dueOffsetDays * DAY_MS,
          reps: 2,
          lapses: 0,
          scheduledDays,
          step: 0,
          lastEventSequence: 2,
          lastCanonicalEvidenceKey: `ev:${FSRS7_POLICY_KEY}:${String(objectiveId)}`,
          createdAt: indepAt,
          updatedAt: retAt,
        })
      }
    }

    return {
      folderId,
      documentId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      sourceIdentityId,
      sourceSnapshotId,
      objectiveId,
      attemptId,
      ladderRecordId,
      conceptId,
      capabilityId,
      mappingId,
      targetKey,
    }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m2ExpandingFlags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'm2-expanding-maps-export-secret')
})

afterEach(() => {
  m2ExpandingFlags.enabled = true
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('1. Capability-off parity & Learn V2 access gates (G-01, G-04)', () => {
  test('ships default-off and all 3 registered endpoints return disabled envelope with zero reads/writes when disabled', async () => {
    expect(m2ExpandingFlags.actualHasM2).toBe(false)
    expect(m2ExpandingFlags.actualHasExpanding).toBe(false)
    expect(m2ExpandingFlags.actualExpandingFlag).toBe(false)
    expect(m2ExpandingFlags.actualIsEnabled).toBe(false)

    m2ExpandingFlags.enabled = false
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A)
    const expected = {
      enabled: false,
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      reason: 'm2_expanding_maps_disabled',
    }

    // Even unauthenticated caller gets disabled envelope before touching auth or DB.
    expect(await t.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
    })).toEqual(expected)
    expect(await t.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
    })).toEqual(expected)
    expect(await t.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'off-mode-key',
      parentLifecycleAfterAdvance: 'maintenance',
    })).toEqual(expected)

    const counts = await t.run(async ctx => ({
      voids: (await ctx.db.query('learningVoids').collect()).length,
      profiles: (await ctx.db.query('learnSubjectPortfolioProfiles').collect()).length,
    }))
    expect(counts).toEqual({ voids: 1, profiles: 0 })
  })

  test('enforces requireLearnV2QueryAccess/MutationAccess, cross-user isolation, and account deletion tombstone when enabled', async () => {
    const t = convexTest(schema, modules)
    const seededA = await seedCompletedMissionFixture(t, OWNER_A)
    await seedEntitledOwner(t, OWNER_B, { entitled: true })

    // Unauthenticated denied
    await expect(t.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/u)
    await expect(t.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/u)
    await expect(t.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seededA.learningVoidId,
      idempotencyKey: 'unauth-key',
      parentLifecycleAfterAdvance: 'maintenance',
    })).rejects.toThrow(/Learn V2 access denied/u)

    // Unentitled user denied
    const unentitled = { tokenIdentifier: 'https://m2-expanding.example|unentitled', name: 'No Entitlement', email: 'no@example.com' }
    await seedEntitledOwner(t, unentitled, { entitled: false })
    await expect(t.withIdentity(unentitled).query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/u)

    // LEARN_V2_ENABLED=false denied
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    await expect(t.withIdentity(OWNER_A).query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/u)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')

    // Cross-user isolation: OWNER_B cannot access OWNER_A's void
    const asB = t.withIdentity(OWNER_B)
    await expect(asB.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/not found for authenticated owner/u)
    await expect(asB.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/not found for authenticated owner/u)
    await expect(asB.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seededA.learningVoidId,
      idempotencyKey: 'bob-attack',
      parentLifecycleAfterAdvance: 'maintenance',
    })).rejects.toThrow(/not found for authenticated owner/u)

    // Account deletion tombstone blocks access immediately
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A.tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })
    await expect(t.withIdentity(OWNER_A).query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/u)
  })

  test('applies cheap pre-DB validation short-circuits on malformed inputs (G-02)', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A)
    const asA = t.withIdentity(OWNER_A)

    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
      maintenanceCadenceDays: 2,
    })).rejects.toThrow(/maintenanceCadenceDays/u)

    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
      maintenanceCadenceDays: 91,
    })).rejects.toThrow(/maintenanceCadenceDays/u)

    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
      targetWeeklyMinutes: 5,
    })).rejects.toThrow(/targetWeeklyMinutes/u)

    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: '   ',
      parentLifecycleAfterAdvance: 'maintenance',
    })).rejects.toThrow(/idempotencyKey/u)

    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'valid-key',
      parentLifecycleAfterAdvance: 'maintenance',
      nextTitle: 'Bad\u0000Title',
    })).rejects.toThrow(/control or format characters/u)

    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'valid-key',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: -1,
    })).rejects.toThrow(/expectedProfileRevision/u)
  })
})

describe('2. Progression proposal & Move to Maintenance (FSRS-7 cadence, non-destructive, Learn #20)', () => {
  test('computes live FSRS-7 proposal, transitions to maintenance with revision guard, preserves mastery/clocks, and leaks zero canaries', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Linear Algebra',
      depth: 'foundational',
      proofTier: 'retained',
      clockScheduledDays: 18,
      clockStabilityDays: 20,
      clockDueOffsetDays: 5,
      seedCanaries: true,
    })
    const asA = t.withIdentity(OWNER_A)

    const proposal = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
      nowUtcMs: BASE_TIME,
    })

    expect(proposal.enabled).toBe(true)
    if (!proposal.enabled) throw new Error('expected enabled')

    expect(proposal.readiness).toMatchObject({
      eligibleForProgression: true,
      canAdvanceToNextLevel: true,
      canMoveToMaintenance: true,
      recommendedAction: 'advance_level_n_plus_1',
      totalObjectiveCount: 1,
      verifiedCapabilityCount: 1,
      retainedCount: 1,
      carriedConceptCount: 1,
      excludedWithdrawnCount: 0,
      excludedDisputedCount: 0,
      excludedNonExactCount: 0,
    })
    expect(proposal.nextLevelProposal).toMatchObject({
      nextLevel: 2,
      levelTag: 'Level 2',
      proposedTitle: 'Linear Algebra — Level 2',
      currentDepth: 'foundational',
      targetDepth: 'working',
      blueprintDesiredDepth: 'working',
    })
    expect(proposal.maintenanceProposal).toMatchObject({
      scheduleSource: 'fsrs7_clocks',
      recommendedCadenceDays: 18,
      recommendedWeeklyMaintenanceMinutes: 15,
      dueRecallSummary: {
        totalTrackedCapabilities: 1,
        fsrsClockCount: 1,
        dueNowCount: 0,
        dueWithin7DaysCount: 1,
        dueWithin30DaysCount: 1,
        averageStabilityDays: 20,
      },
    })
    expect(proposal.maintenanceProposal.dueRecallSummary.lowestRetrievability).not.toBeNull()

    // Learn #20 / G-03: ZERO canary leakage across serialized proposal DTO.
    const serializedProposal = JSON.stringify(proposal)
    for (const canary of Object.values(PRIVACY_CANARIES)) {
      expect(serializedProposal).not.toContain(canary)
    }
    expect(serializedProposal).not.toContain(OWNER_A.tokenIdentifier)
    expect(serializedProposal).not.toMatch(/sha256:[0-9a-f]{64}/iu)

    // Optimistic revision mismatch fails closed (profile does not exist yet -> revision 0).
    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
      expectedProfileRevision: 1,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/revision conflict/u)

    // Move to maintenance succeeds, persists cadence & stamps users.hasM2DailyLoopRecords atomically.
    const moved = await asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
      maintenanceCadenceDays: 21,
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(moved.enabled).toBe(true)
    if (!moved.enabled) throw new Error('expected enabled')

    expect(moved.profile).toMatchObject({
      learningVoidId: String(seeded.learningVoidId),
      lifecycle: 'maintenance',
      progressionLevel: 1,
      progressionStatus: 'maintenance',
      maintenanceCadenceDays: 21,
      revision: 1,
    })
    expect(moved.maintenanceSchedule.recommendedCadenceDays).toBe(21)

    // Verify zero destructive mutation of parent void, ladder record, attempt, or FSRS-7 clock,
    // and verify atomic owner marker stamping (`G-05`).
    const state = await t.run(async ctx => ({
      user: await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A.tokenIdentifier)).unique(),
      voidRow: await ctx.db.get(seeded.learningVoidId),
      ladder: await ctx.db.get(seeded.ladderRecordId),
      attempt: await ctx.db.get(seeded.attemptId),
      clocks: await ctx.db.query('learnReviewClocks').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
    }))
    expect(state.user?.hasM2DailyLoopRecords).toBe(true)
    expect(state.voidRow?.status).toBe('completed')
    expect(state.ladder?.rung).toBe('retained')
    expect(state.attempt?.serverScorePercent).toBe(95)
    expect(state.clocks).toHaveLength(1)
  })

  test('rejects moveMissionToMaintenance and advanceMissionToNextLevel when mission is still incomplete', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A, {
      voidStatus: 'active',
      proofTier: 'independent',
    })
    // Add a second unverified objective on the active blueprint.
    await t.run(async (ctx) => {
      await ctx.db.insert('learnObjectives', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId: seeded.blueprintRevisionId,
        order: 1,
        title: 'Diagonalize symmetric matrices',
        depth: 'working',
      })
    })

    const asA = t.withIdentity(OWNER_A)
    const proposal = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(proposal.enabled).toBe(true)
    if (!proposal.enabled) throw new Error('expected enabled')
    expect(proposal.readiness.eligibleForProgression).toBe(false)
    expect(proposal.readiness.recommendedAction).toBe('in_progress')
    expect(proposal.readiness.blockingReason).toBe('incomplete_objectives')

    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
    })).rejects.toThrow(/not eligible to move to maintenance/u)

    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'incomplete-adv',
      parentLifecycleAfterAdvance: 'maintenance',
    })).rejects.toThrow(/not eligible to advance/u)
  })
})

describe('3. Advance to Level N+1, Concept Identity inheritance, idempotency & multi-level chain', () => {
  test('creates Level N+1 void cleanly, inherits exact Concept Identity mappings via inheritApprovedConceptMappingInTx, and blocks duplicate double-clicks', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Linear Algebra',
      depth: 'foundational',
      proofTier: 'retained',
      seedCanaries: true,
    })
    const asA = t.withIdentity(OWNER_A)

    const advanced = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-l2',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })

    expect(advanced.enabled).toBe(true)
    if (!advanced.enabled) throw new Error('expected enabled')

    expect(advanced.replayed).toBe(false)
    expect(advanced.parentLearningVoidId).toBe(seeded.learningVoidId)
    expect(advanced.childLearningVoidId).not.toBe(seeded.learningVoidId)
    expect(advanced.childBlueprintRevisionId).not.toBeNull()
    expect(advanced.parentProfile).toMatchObject({
      learningVoidId: String(seeded.learningVoidId),
      lifecycle: 'maintenance',
      progressionLevel: 1,
      progressionStatus: 'advanced',
      advancedToLearningVoidId: String(advanced.childLearningVoidId),
      revision: 1,
    })
    expect(advanced.childProfile).toMatchObject({
      learningVoidId: String(advanced.childLearningVoidId),
      lifecycle: 'active',
      progressionLevel: 2,
      progressionStatus: 'in_progress',
      parentLearningVoidId: String(seeded.learningVoidId),
      targetDepth: 'working',
      revision: 1,
    })
    expect(advanced.inheritedConceptMappings).toHaveLength(1)
    expect(advanced.childProfile.carriedConceptKeys).toEqual([
      advanced.inheritedConceptMappings[0]!.conceptKey,
    ])

    // Zero Learn #20 canary leakage in response or child draft objective.
    const serialized = JSON.stringify(advanced)
    for (const canary of Object.values(PRIVACY_CANARIES)) {
      expect(serialized).not.toContain(canary)
    }

    // Verify real persisted records in Convex DB: parent untouched, child void in same folder,
    // real inherited concept mapping with `authority: 'clone_inheritance'`, zero copied rubric!
    const persisted = await t.run(async (ctx) => {
      const parentVoid = await ctx.db.get(seeded.learningVoidId)
      const childVoid = await ctx.db.get(advanced.childLearningVoidId)
      const draftObjectives = advanced.childBlueprintRevisionId
        ? await ctx.db.query('learnObjectives')
            .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
              q.eq('userId', OWNER_A.tokenIdentifier).eq('blueprintRevisionId', advanced.childBlueprintRevisionId!),
            )
            .collect()
        : []
      const childBlueprintRevs = await ctx.db.query('learnBlueprintRevisions')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier).eq('learningVoidId', advanced.childLearningVoidId),
        )
        .collect()
      const lineageRev = childBlueprintRevs.find(rev => rev.status === 'superseded')
      const lineageObjectives = lineageRev
        ? await ctx.db.query('learnObjectives')
            .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
              q.eq('userId', OWNER_A.tokenIdentifier).eq('blueprintRevisionId', lineageRev._id),
            )
            .collect()
        : []
      const childMappings = await ctx.db.query('learnConceptMappings')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier).eq('learningVoidId', advanced.childLearningVoidId),
        )
        .collect()
      const owner = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A.tokenIdentifier))
        .unique()
      return { parentVoid, childVoid, draftObjectives, lineageObjectives, childMappings, owner }
    })

    expect(persisted.parentVoid?.status).toBe('completed')
    expect(persisted.childVoid).toMatchObject({
      userId: OWNER_A.tokenIdentifier,
      folderId: seeded.folderId,
      title: 'Linear Algebra — Level 2',
      status: 'draft',
      hasConceptRecords: true,
    })
    // Editable draft revision stays empty for blueprint generation; inherited prerequisite lineage lives on superseded revision 1.
    expect(persisted.draftObjectives).toHaveLength(0)
    expect(persisted.lineageObjectives).toHaveLength(1)
    expect(persisted.lineageObjectives[0]!.sourceClonedFromObjectiveId).toBe(seeded.objectiveId)
    expect(persisted.lineageObjectives[0]!.assessmentContract).toBeUndefined()
    expect(persisted.childMappings).toHaveLength(1)
    expect(persisted.childMappings[0]).toMatchObject({
      authority: 'clone_inheritance',
      relation: 'exact',
      state: 'approved',
      cloneSourceMappingId: seeded.mappingId,
      cloneSourceObjectiveId: seeded.objectiveId,
    })
    expect(persisted.owner?.hasM2DailyLoopRecords).toBe(true)
    expect(persisted.owner?.hasConceptRecords).toBe(true)

    // 1. Exact idempotent replay returns same child void and editable draft revision with zero duplicates.
    const exactReplay = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-l2',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(exactReplay.enabled).toBe(true)
    if (!exactReplay.enabled) throw new Error('expected enabled')
    expect(exactReplay.replayed).toBe(true)
    expect(exactReplay.childLearningVoidId).toBe(advanced.childLearningVoidId)
    expect(exactReplay.childBlueprintRevisionId).toBe(advanced.childBlueprintRevisionId)
    expect(exactReplay.inheritedConceptMappings).toHaveLength(1)

    // 1b. Registered Level N+1 continuation: configure -> source_review -> accept source -> startBlueprintGeneration succeeds with inherited concept proof!
    const configured = await asA.mutation(api.learnV2Blueprints.configureBlueprintIntent, {
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Reason about eigenvalues and eigenspaces from verified notes.',
      mode: 'apply',
      desiredDepth: 'working',
      sourcePolicy: 'folder_only',
      targetLocalDate: null,
      sessionMinutes: 30,
      idempotencyKey: 'advance-la-l2-configure',
    })
    expect(configured.recordRevision).toBe(2)

    await asA.mutation(api.learnV2Lifecycle.transitionLearningVoid, {
      learningVoidId: advanced.childLearningVoidId,
      status: 'sourcing',
      expectedRevision: 1,
      idempotencyKey: 'advance-la-l2-void-sourcing',
    })
    await asA.mutation(api.learnV2Lifecycle.transitionLearningVoid, {
      learningVoidId: advanced.childLearningVoidId,
      status: 'source_review',
      expectedRevision: 2,
      idempotencyKey: 'advance-la-l2-void-source-review',
    })
    await asA.mutation(api.learnV2Lifecycle.transitionBlueprintRevision, {
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      status: 'source_review',
      expectedRecordRevision: 2,
      idempotencyKey: 'advance-la-l2-bp-source-review',
    })
    await t.run(async (ctx) => {
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: advanced.childLearningVoidId,
        origin: 'folder_document',
        externalKey: 'l2-eigen-notes',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: advanced.childLearningVoidId,
        blueprintRevisionId: advanced.childBlueprintRevisionId!,
        sourceIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        rightsStatus: 'permitted',
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER_A.tokenIdentifier,
        sourceSnapshotId: snapshotId,
        locator: 'section:1',
        excerpt: 'An eigenvector satisfies Av = lambda v for a scalar eigenvalue lambda.',
        rightsStatus: 'permitted',
      })
    })
    const generationJob = await asA.mutation(api.learnV2Blueprints.startBlueprintGeneration, {
      learningVoidId: advanced.childLearningVoidId,
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 3,
      idempotencyKey: 'advance-la-l2-generate-map',
    })
    expect(generationJob).toMatchObject({
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      status: 'queued',
    })

    // Exact replay after child blueprint progression still preserves child identity and editable revision.
    const postGenReplay = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-l2',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(postGenReplay.enabled).toBe(true)
    if (!postGenReplay.enabled) throw new Error('expected enabled')
    expect(postGenReplay.replayed).toBe(true)
    expect(postGenReplay.childLearningVoidId).toBe(advanced.childLearningVoidId)
    expect(postGenReplay.childBlueprintRevisionId).toBe(advanced.childBlueprintRevisionId)
    expect(postGenReplay.inheritedConceptMappings).toHaveLength(1)

    // 2. Reusing same idempotencyKey with conflicting parameters rejects fail-closed.
    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-l2',
      parentLifecycleAfterAdvance: 'archived',
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/different advanceMissionToNextLevel parameters/u)

    // 3. Double-click with a brand new idempotencyKey NEVER creates a duplicate Level 2 void.
    const doubleClick = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-l2-double-click',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 500,
    })
    expect(doubleClick.enabled).toBe(true)
    if (!doubleClick.enabled) throw new Error('expected enabled')
    expect(doubleClick.replayed).toBe(true)
    expect(doubleClick.childLearningVoidId).toBe(advanced.childLearningVoidId)

    const totalVoids = await t.run(async ctx =>
      (await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect()).length,
    )
    expect(totalVoids).toBe(2)
  })

  test('advance replay resolves newest forked draft revision and supports downstream configureBlueprintIntent', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Linear Algebra',
      depth: 'working',
      proofTier: 'retained',
    })
    const asA = t.withIdentity(OWNER_A)

    const advanced = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-fork-replay',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(advanced.enabled).toBe(true)
    if (!advanced.enabled) throw new Error('expected enabled')
    expect(advanced.childBlueprintRevisionId).not.toBeNull()

    const forked = await asA.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      expectedRecordRevision: 1,
      expectedVoidRevision: 1,
      idempotencyKey: 'advance-la-fork-draft-rev3',
    })
    expect(forked._id).not.toBe(advanced.childBlueprintRevisionId)
    expect(forked.revision).toBe(3)

    const replayed = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-fork-replay',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(replayed.enabled).toBe(true)
    if (!replayed.enabled) throw new Error('expected enabled')
    expect(replayed.replayed).toBe(true)
    expect(replayed.childBlueprintRevisionId).toBe(forked._id)

    const doubleClick = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-la-fork-replay-new-key',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 500,
    })
    expect(doubleClick.enabled).toBe(true)
    if (!doubleClick.enabled) throw new Error('expected enabled')
    expect(doubleClick.replayed).toBe(true)
    expect(doubleClick.childBlueprintRevisionId).toBe(forked._id)

    // Configuring the obsolete Rev 2 fails with superseded, while configuring the replayed Rev 3 succeeds.
    await expect(asA.mutation(api.learnV2Blueprints.configureBlueprintIntent, {
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Stale revision should be rejected',
      mode: 'understand',
      desiredDepth: 'deep',
      sourcePolicy: 'folder_only',
      targetLocalDate: null,
      sessionMinutes: 30,
      idempotencyKey: 'advance-la-fork-configure-stale',
    })).rejects.toThrow(/Blueprint revision is superseded/u)

    const configured = await asA.mutation(api.learnV2Blueprints.configureBlueprintIntent, {
      blueprintRevisionId: replayed.childBlueprintRevisionId!,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Master eigenvalues and diagonalization on forked draft',
      mode: 'understand',
      desiredDepth: 'deep',
      sourcePolicy: 'folder_only',
      targetLocalDate: null,
      sessionMinutes: 30,
      idempotencyKey: 'advance-la-fork-configure-rev3',
    })
    expect(configured).toMatchObject({
      blueprintRevisionId: forked._id,
      recordRevision: 2,
    })
  })

  test('supports explicit archived parent lifecycle and multi-level progression chain (Level 1 -> Level 2 -> Level 3 -> Level 4)', async () => {
    const t = convexTest(schema, modules)
    const l1 = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Linear Algebra',
      depth: 'foundational',
      proofTier: 'retained',
    })
    const asA = t.withIdentity(OWNER_A)

    const toL2 = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: l1.learningVoidId,
      idempotencyKey: 'chain-l2',
      parentLifecycleAfterAdvance: 'archived',
      nowUtcMs: BASE_TIME,
    })
    expect(toL2.enabled).toBe(true)
    if (!toL2.enabled) throw new Error('expected enabled')
    expect(toL2.parentProfile.lifecycle).toBe('archived')
    expect(toL2.childProfile.progressionLevel).toBe(2)
    expect(toL2.childProfile.targetDepth).toBe('working')

    // Helper to mark a child void completed with a verified objective so it can advance again.
    const completeChildVoid = async (
      voidId: Id<'learningVoids'>,
      blueprintRevisionId: Id<'learnBlueprintRevisions'>,
      depth: 'working' | 'advanced',
      levelTag: string,
    ) => {
      await t.run(async (ctx) => {
        await ctx.db.patch(voidId, { status: 'completed', activeBlueprintRevisionId: blueprintRevisionId })
        await ctx.db.patch(blueprintRevisionId, { status: 'active' })
        const existingObjs = await ctx.db.query('learnObjectives')
          .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
            q.eq('userId', OWNER_A.tokenIdentifier).eq('blueprintRevisionId', blueprintRevisionId),
          )
          .collect()
        const objId = existingObjs[0]?._id ?? await ctx.db.insert('learnObjectives', {
          userId: OWNER_A.tokenIdentifier,
          blueprintRevisionId,
          order: 0,
          title: `Advanced Topic ${levelTag}`,
          depth,
        })
        await ctx.db.insert('masteryRecords', {
          userId: OWNER_A.tokenIdentifier,
          blueprintRevisionId,
          objectiveId: objId,
          state: 'independent',
          firstIndependentPassAt: BASE_TIME - DAY_MS,
          lastAttemptAt: BASE_TIME - DAY_MS,
          updatedAt: BASE_TIME - DAY_MS,
        })
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER_A.tokenIdentifier,
          blueprintRevisionId,
          objectiveId: objId,
          kind: 'independent_application',
          attemptedAt: BASE_TIME - DAY_MS,
          idempotencyKey: `pass-${levelTag}`,
          serverScorePercent: 90,
          usedHint: false,
          usedReveal: false,
          allEssentialCriteriaMet: true,
          masteryStateBefore: 'learning',
          masteryStateAfter: 'independent',
          masteryTransitionReason: 'unassisted_pass_independent',
        })
      })
    }

    await completeChildVoid(toL2.childLearningVoidId, toL2.childBlueprintRevisionId!, 'working', 'L2')
    const toL3 = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: toL2.childLearningVoidId,
      idempotencyKey: 'chain-l3',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + DAY_MS,
    })
    expect(toL3.enabled).toBe(true)
    if (!toL3.enabled) throw new Error('expected enabled')
    expect(toL3.nextLevelSpec.proposedTitle).toBe('Linear Algebra — Level 3')
    expect(toL3.childProfile.progressionLevel).toBe(3)
    expect(toL3.childProfile.targetDepth).toBe('advanced')

    await completeChildVoid(toL3.childLearningVoidId, toL3.childBlueprintRevisionId!, 'advanced', 'L3')
    const toL4 = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: toL3.childLearningVoidId,
      idempotencyKey: 'chain-l4',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 2 * DAY_MS,
    })
    expect(toL4.enabled).toBe(true)
    if (!toL4.enabled) throw new Error('expected enabled')
    expect(toL4.nextLevelSpec.proposedTitle).toBe('Linear Algebra — Level 4')
    expect(toL4.nextLevelSpec.targetDepth).toBe('mastery_level_n')
    expect(toL4.nextLevelSpec.targetDepthTag).toBe('mastery_level_4')
    expect(toL4.childProfile.progressionLevel).toBe(4)
    expect(toL4.childProfile.targetDepth).toBe('mastery_level_n')
  })
})

describe('4. Concept mapping exclusions, canonical public-source withdrawal & G-08 bounded-scan traps', () => {
  test('NEVER carries forward related, suggested, disputed, or clarified-definition concept mappings', async () => {
    const t = convexTest(schema, modules)

    // Case A: approved `related` mapping -> verified capability counts, but NEVER carried forward!
    const relatedSeed = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Related Mapping Subject',
      mappingRelation: 'related',
      mappingState: 'approved',
    })
    const asA = t.withIdentity(OWNER_A)
    const relatedProp = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: relatedSeed.learningVoidId,
    })
    expect(relatedProp.enabled).toBe(true)
    if (!relatedProp.enabled) throw new Error('expected enabled')
    expect(relatedProp.readiness.verifiedCapabilityCount).toBe(1)
    expect(relatedProp.readiness.carriedConceptCount).toBe(0)
    expect(relatedProp.readiness.excludedNonExactCount).toBe(1)
    expect(relatedProp.carriedPrerequisites).toEqual([])

    const relatedAdv = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: relatedSeed.learningVoidId,
      idempotencyKey: 'adv-related',
      parentLifecycleAfterAdvance: 'maintenance',
    })
    expect(relatedAdv.enabled).toBe(true)
    if (!relatedAdv.enabled) throw new Error('expected enabled')
    expect(relatedAdv.inheritedConceptMappings).toEqual([])
    expect(relatedAdv.skippedCapabilitiesCount.nonExactOrUnmapped).toBe(1)

    // Case B: open knowledge dispute excludes capability completely (fail-closed)
    const disputedSeed = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Disputed Subject',
      mappingRelation: 'exact',
      mappingState: 'approved',
    })
    await t.run(async (ctx) => {
      await openEvidenceDisputeInTx(ctx, OWNER_A.tokenIdentifier, {
        disputeKind: 'concept_target',
        conceptId: disputedSeed.conceptId!,
        capabilityId: disputedSeed.capabilityId!,
        disputeLayer: 'knowledge',
        expectedStateRevision: 0,
        reasonCode: 'stale_evidence',
        idempotencyKey: 'dispute-expand-1',
        now: BASE_TIME,
      })
    })
    const disputedProp = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: disputedSeed.learningVoidId,
    })
    expect(disputedProp.enabled).toBe(true)
    if (!disputedProp.enabled) throw new Error('expected enabled')
    expect(disputedProp.readiness.verifiedCapabilityCount).toBe(0)
    expect(disputedProp.readiness.excludedDisputedCount).toBe(1)
    expect(disputedProp.readiness.eligibleForProgression).toBe(false)

    // Case C: concept definition clarified after approval -> excluded from carry-forward
    const clarifiedSeed = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Clarified Concept Subject',
      mappingRelation: 'exact',
      mappingState: 'approved',
    })
    await t.run(async (ctx) => {
      await createOrUpdateConceptInTx(ctx, OWNER_A.tokenIdentifier, {
        mode: 'clarify',
        conceptId: clarifiedSeed.conceptId!,
        expectedRevision: 1,
        label: 'Eigenvalues of Linear Operators',
        canonicalDefinition: 'Updated semantic definition with extra scope constraints.',
        now: BASE_TIME,
      })
    })
    const clarifiedProp = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: clarifiedSeed.learningVoidId,
    })
    expect(clarifiedProp.enabled).toBe(true)
    if (!clarifiedProp.enabled) throw new Error('expected enabled')
    expect(clarifiedProp.readiness.verifiedCapabilityCount).toBe(1)
    expect(clarifiedProp.readiness.carriedConceptCount).toBe(0)
    expect(clarifiedProp.carriedPrerequisites).toEqual([])
  })

  test('G-01: canonical public-source withdrawal blocks proof across BOTH legacy sourceSnapshotIdsJson AND submission-linked learnResponseEvidenceLinks (with Phase G/E flags OFF)', async () => {
    const t = convexTest(schema, modules)
    await seedEntitledOwner(t, OWNER_A)
    const withdrawnUrlViaJson = 'https://oer.example.org/withdrawn-via-json'
    const withdrawnUrlViaLinks = 'https://oer.example.org/withdrawn-via-links'

    // Part A: public source pinned ONLY via `learnResponseEvidenceLinks` (NOT in sourceSnapshotIdsJson
    // and NOT in learnObjectiveSources), matching `commitSealedMasteryAttempt`.
    const seededLinks = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(m.learningVoidId, {
        status: 'completed',
        activeBlueprintRevisionId: m.scope.blueprintRevisionId,
      })
      const submissionId = m.rows.learnResponses as Id<'learnResponses'>
      const objectiveId = m.scope.objectiveId
      const blueprintRevisionId = m.scope.blueprintRevisionId

      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: withdrawnUrlViaLinks,
        fetched: withdrawnUrlViaLinks,
        hash: DIGEST_B,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: BASE_TIME,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') throw new Error(`admit failed: ${committed.kind}`)

      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        origin: 'open_database',
        externalKey: 'oer:links-only-source',
        canonicalUrl: withdrawnUrlViaLinks,
        publicLocator: new URL(withdrawnUrlViaLinks).origin,
        privateLocator: withdrawnUrlViaLinks,
        title: 'Links-Only Public Source',
      })
      const webSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        sourceIdentityId: webIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        contentHash: DIGEST_B,
        publicLocator: new URL(withdrawnUrlViaLinks).origin,
        privateLocator: withdrawnUrlViaLinks,
        publicAccess: committed.publicAccess,
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })

      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: OWNER_A.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_TIME,
        evidenceStatus: 'available',
        submissionId,
        aggregate: { learningVoidId: m.learningVoidId },
        learningVoidId: m.learningVoidId,
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: webSnapId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: DIGEST_B,
        },
      })

      const indepAt = BASE_TIME - 3 * DAY_MS
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        state: 'independent',
        firstIndependentPassAt: indepAt,
        lastAttemptAt: indepAt,
        updatedAt: indepAt,
      })
      // Qualifying attempt pins ONLY `submissionId` (NO `sourceSnapshotIdsJson`!).
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: indepAt,
        idempotencyKey: 'links-only-pass-1',
        serverScorePercent: 94,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        submissionId,
        masteryStateBefore: 'guided',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })

      return { learningVoidId: m.learningVoidId }
    })

    const asA = t.withIdentity(OWNER_A)
    const beforeLinksWithdraw = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededLinks.learningVoidId,
    })
    expect(beforeLinksWithdraw.enabled).toBe(true)
    if (!beforeLinksWithdraw.enabled) throw new Error('expected enabled')
    expect(beforeLinksWithdraw.readiness.eligibleForProgression).toBe(true)
    expect(beforeLinksWithdraw.readiness.verifiedCapabilityCount).toBe(1)

    // Canonically withdraw public source while snapshot row still caches `rightsStatus: 'permitted'`.
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [withdrawnUrlViaLinks],
        reason: 'robots_denied',
        now: BASE_TIME + 1_000,
      })
    })

    const afterLinksWithdraw = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededLinks.learningVoidId,
    })
    expect(afterLinksWithdraw.enabled).toBe(true)
    if (!afterLinksWithdraw.enabled) throw new Error('expected enabled')
    expect(afterLinksWithdraw.readiness.eligibleForProgression).toBe(false)
    expect(afterLinksWithdraw.readiness.verifiedCapabilityCount).toBe(0)
    expect(afterLinksWithdraw.readiness.excludedWithdrawnCount).toBe(1)

    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seededLinks.learningVoidId,
      idempotencyKey: 'adv-after-links-withdraw',
      parentLifecycleAfterAdvance: 'maintenance',
    })).rejects.toThrow(/not eligible to advance/u)

    // Part B: public source pinned via legacy `sourceSnapshotIdsJson` on a ladder basis attempt
    // -> canonical withdrawal also fails closed!
    const seededJson = await t.run(async (ctx) => {
      const m2 = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(m2.learningVoidId, {
        status: 'completed',
        activeBlueprintRevisionId: m2.scope.blueprintRevisionId,
      })
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: withdrawnUrlViaJson,
        fetched: withdrawnUrlViaJson,
        hash: DIGEST_A,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: BASE_TIME,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') throw new Error(`admit failed: ${committed.kind}`)

      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m2.learningVoidId,
        origin: 'open_database',
        externalKey: 'oer:json-pin-source',
        canonicalUrl: withdrawnUrlViaJson,
        publicLocator: new URL(withdrawnUrlViaJson).origin,
        privateLocator: withdrawnUrlViaJson,
        title: 'Json-Pinned Public Source',
      })
      const webSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m2.learningVoidId,
        sourceIdentityId: webIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        contentHash: DIGEST_A,
        publicLocator: new URL(withdrawnUrlViaJson).origin,
        privateLocator: withdrawnUrlViaJson,
        publicAccess: committed.publicAccess,
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      const indepAt = BASE_TIME - 4 * DAY_MS
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId: m2.scope.blueprintRevisionId,
        objectiveId: m2.scope.objectiveId,
        kind: 'independent_application',
        attemptedAt: indepAt,
        idempotencyKey: 'json-ladder-basis-1',
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        submissionId: m2.rows.learnResponses as Id<'learnResponses'>,
        sourceSnapshotIdsJson: JSON.stringify([String(m2.sourceSnapshotId), String(webSnapId)]),
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m2.learningVoidId,
        blueprintRevisionId: m2.scope.blueprintRevisionId,
        objectiveId: m2.scope.objectiveId,
        scopeKey: `scope:json:${String(m2.scope.objectiveId)}`,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        rung: 'independent',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        independentAttainedAtUtcMs: indepAt,
        independentBasis: [{
          submissionId: m2.rows.learnResponses as Id<'learnResponses'>,
          attemptId: basisAttemptId,
          caseId: m2.rows.learnAssessmentCases as Id<'learnAssessmentCases'>,
          acceptedAtUtcMs: indepAt,
          scoreCommittedAtUtcMs: indepAt + 1_000,
          sequence: 1,
        }],
        retainedBasis: [],
        lastDecisionSequence: 1,
        createdAt: indepAt,
        updatedAt: indepAt,
      })
      await withdrawObservedPublicAccess(ctx, {
        urls: [withdrawnUrlViaJson],
        reason: 'robots_denied',
        now: BASE_TIME + 2_000,
      })
      return { learningVoidId: m2.learningVoidId }
    })

    const afterJsonWithdraw = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seededJson.learningVoidId,
    })
    expect(afterJsonWithdraw.enabled).toBe(true)
    if (!afterJsonWithdraw.enabled) throw new Error('expected enabled')
    expect(afterJsonWithdraw.readiness.eligibleForProgression).toBe(false)
    expect(afterJsonWithdraw.readiness.verifiedCapabilityCount).toBe(0)
    expect(afterJsonWithdraw.readiness.excludedWithdrawnCount).toBe(1)
  })

  test('G-08: exact indexed ladder lookup blocks v1 fallback beyond scan caps, and >35 historical revoked concept mappings never truncate a live approved exact mapping', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Bounded Scan Guard Subject',
      mappingRelation: 'exact',
      mappingState: 'approved',
    })
    const asA = t.withIdentity(OWNER_A)

    // 1. Insert 36 historical `revoked` concept mappings on the same objective (`> MAX_MAPPINGS_PER_OBJECTIVE = 32`).
    //    Compound-indexed lookup on `(userId, subjectKey, state='approved')` MUST still resolve the live exact mapping!
    await t.run(async (ctx) => {
      const liveMapping = (await ctx.db.get(seeded.mappingId!))!
      for (let i = 0; i < 36; i++) {
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER_A.tokenIdentifier,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${seeded.objectiveId}`,
          subjectRevision: 1,
          subjectDigest: liveMapping.subjectDigest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          conceptId: seeded.conceptId!,
          conceptRevision: 1,
          capabilityId: seeded.capabilityId!,
          capabilityDemandDigest: liveMapping.capabilityDemandDigest,
          relation: 'exact',
          state: 'revoked',
          authority: 'learner_revocation',
          mappingRevision: 2,
          mappingEpoch: 1,
          coveredCriterionKeys: ['char-poly'],
          lastEventSequence: 2,
          createdAt: BASE_TIME - 100_000 - i,
          updatedAt: BASE_TIME - 50_000 - i,
        })
      }
    })

    const withHistoricalRevoked = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(withHistoricalRevoked.enabled).toBe(true)
    if (!withHistoricalRevoked.enabled) throw new Error('expected enabled')
    expect(withHistoricalRevoked.readiness.carriedConceptCount).toBe(1)

    // 2. Revoke the authoritative Phase E ladder record AND seed a stale v1 `masteryRecords`
    //    (`state: 'independent'`) + 135 historical ladder rows on superseded blueprints.
    //    Exact indexed lookup by `(userId, blueprintRevisionId, objectiveId)` MUST block v1 fallback!
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.ladderRecordId, {
        liveReadiness: false,
        revokedAtUtcMs: BASE_TIME - 1_000,
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        state: 'independent',
        firstIndependentPassAt: BASE_TIME - 10 * DAY_MS,
        lastAttemptAt: BASE_TIME - 10 * DAY_MS,
        updatedAt: BASE_TIME - 10 * DAY_MS,
      })
      const oldBpRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER_A.tokenIdentifier,
        blueprintId: seeded.blueprintId,
        learningVoidId: seeded.learningVoidId,
        revision: 0,
        recordRevision: 1,
        status: 'superseded',
        createdAt: BASE_TIME - 30 * DAY_MS,
        updatedAt: BASE_TIME - 30 * DAY_MS,
      })
      for (let i = 0; i < 135; i++) {
        await ctx.db.insert('learnMasteryLadderRecords', {
          userId: OWNER_A.tokenIdentifier,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: oldBpRevId,
          objectiveId: seeded.objectiveId,
          scopeKey: `hist:${i}:${String(oldBpRevId)}`,
          transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
          thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rung: 'practising',
          liveReadiness: false,
          evidenceAvailability: 'available',
          proofSequenceEpoch: 1,
          recordRevision: 1,
          independentBasis: [],
          retainedBasis: [],
          lastDecisionSequence: 1,
          createdAt: BASE_TIME - 30 * DAY_MS + i,
          updatedAt: BASE_TIME - 30 * DAY_MS + i,
        })
      }
    })

    const blockedByRevokedLadder = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(blockedByRevokedLadder.enabled).toBe(true)
    if (!blockedByRevokedLadder.enabled) throw new Error('expected enabled')
    expect(blockedByRevokedLadder.readiness.eligibleForProgression).toBe(false)
    expect(blockedByRevokedLadder.readiness.verifiedCapabilityCount).toBe(0)
    expect(blockedByRevokedLadder.carriedPrerequisites).toEqual([])
  })
})

describe('5. Pre-bootstrap fail-closed users check, rollback owner export & account deletion drain (G-05)', () => {
  test('fails closed with LearnAccessError when owner users row is absent and drains all Expanding Maps & inherited Concept records to 0 on rollback', { timeout: 25_000 }, async () => {
    const t = convexTest(schema, modules)

    // 1. Direct fail-closed proof when owner users row is absent.
    const missingUserId = 'https://m2-expanding.example|no-user-row'
    await expect(
      t.run(ctx => markOwnerHasM2DailyLoopRecordsOrFailInTx(ctx, missingUserId)),
    ).rejects.toBeInstanceOf(LearnAccessError)

    // 2. Seed User A & User B, advance User A to Level 2, move User B to maintenance.
    const seededA = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Topology',
      depth: 'foundational',
      proofTier: 'retained',
    })
    const seededB = await seedCompletedMissionFixture(t, OWNER_B, {
      title: 'Macroeconomics',
      depth: 'working',
      proofTier: 'retained',
    })

    const asA = t.withIdentity(OWNER_A)
    const asB = t.withIdentity(OWNER_B)

    const advancedA = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seededA.learningVoidId,
      idempotencyKey: 'rollback-adv-a',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME,
    })
    expect(advancedA.enabled).toBe(true)
    if (!advancedA.enabled) throw new Error('expected enabled')

    const movedB = await asB.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seededB.learningVoidId,
      nowUtcMs: BASE_TIME,
    })
    expect(movedB.enabled).toBe(true)

    // 3. Roll back BOTH expandingMaps capability flag AND LEARN_V2_ENABLED!
    //    Owner personal export & account deletion MUST remain accessible without Learn V2 entitlement gating.
    m2ExpandingFlags.enabled = false
    vi.stubEnv('LEARN_V2_ENABLED', 'false')

    const authIdA = await authorizeExport(asA)
    const profilesPage = await asA.query(api.dataExport.getUserDataPage, {
      authorizationId: authIdA,
      collection: 'learnSubjectPortfolioProfiles',
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(profilesPage.page).toHaveLength(2)
    const serializedProfiles = JSON.stringify(profilesPage.page)
    expect(serializedProfiles).toContain(String(advancedA.childLearningVoidId))
    expect(serializedProfiles).toContain('progressionLevel')
    expect(serializedProfiles).toContain('parentLearningVoidId')
    expect(serializedProfiles).toContain('advancedToLearningVoidId')
    // Internal idempotency keys & request digests MUST NOT leak in personal export (`G-03`).
    expect(serializedProfiles).not.toContain('advanceIdempotencyKey')
    expect(serializedProfiles).not.toContain('advanceRequestDigest')
    expect(serializedProfiles).not.toContain('rollback-adv-a')
    expect(serializedProfiles).not.toContain('Macroeconomics')

    // 4. Account deletion drains ALL of User A's M2 portfolio profiles, child/parent voids,
    //    blueprints, objectives, and inherited concept mappings to 0 while preserving User B!
    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: OWNER_A.tokenIdentifier })
    await drainAccountDeletion(t, OWNER_A.tokenIdentifier)

    const remaining = await t.run(async ctx => ({
      aProfiles: await ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      aVoids: await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      aBlueprints: await ctx.db.query('learnBlueprints').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      aObjectives: await ctx.db.query('learnObjectives').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      aMappings: await ctx.db.query('learnConceptMappings').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      aMappingEvents: await ctx.db.query('learnConceptMappingEvents').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      aConceptDeps: await ctx.db.query('learnConceptDependencies').withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier)).collect(),
      bProfiles: await ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', OWNER_B.tokenIdentifier)).collect(),
      bVoids: await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', OWNER_B.tokenIdentifier)).collect(),
    }))

    expect(remaining.aProfiles).toEqual([])
    expect(remaining.aVoids).toEqual([])
    expect(remaining.aBlueprints).toEqual([])
    expect(remaining.aObjectives).toEqual([])
    expect(remaining.aMappings).toEqual([])
    expect(remaining.aMappingEvents).toEqual([])
    expect(remaining.aConceptDeps).toEqual([])
    expect(remaining.bProfiles).toHaveLength(1)
    expect(remaining.bVoids).toHaveLength(1)
  })

  test('Stage A F1: unmarked legacy public web snapshot (lacking publicAccess & publicRightsKey, Phase G off) fails closed after canonical withdrawal', async () => {
    const t = convexTest(schema, modules)
    await seedEntitledOwner(t, OWNER_A)
    const legacyUrl = 'https://legacy-oer.example.org/unmarked-mechanics'

    const seeded = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(m.learningVoidId, {
        status: 'completed',
        activeBlueprintRevisionId: m.scope.blueprintRevisionId,
      })
      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        origin: 'user_url',
        externalKey: legacyUrl,
        canonicalUrl: legacyUrl,
        publicLocator: new URL(legacyUrl).origin,
        privateLocator: legacyUrl,
        title: 'Unmarked Legacy Web Source',
      })
      // Deliberately omit `publicAccess`, `publicRightsKey`, and `publicRightsRevision`
      const legacySnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        sourceIdentityId: webIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        contentHash: DIGEST_A,
        publicLocator: new URL(legacyUrl).origin,
        privateLocator: legacyUrl,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER_A.tokenIdentifier,
        objectiveId: m.scope.objectiveId,
        sourceSnapshotId: legacySnapId,
        coverage: 'strong',
      })
      const indepAt = BASE_TIME - 2 * DAY_MS
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        objectiveId: m.scope.objectiveId,
        state: 'independent',
        firstIndependentPassAt: indepAt,
        lastAttemptAt: indepAt,
        updatedAt: indepAt,
      })
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        objectiveId: m.scope.objectiveId,
        kind: 'independent_application',
        attemptedAt: indepAt,
        idempotencyKey: 'legacy-unmarked-pass',
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        sourceSnapshotIdsJson: JSON.stringify([legacySnapId]),
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })
      return { learningVoidId: m.learningVoidId }
    })

    const asA = t.withIdentity(OWNER_A)
    const before = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(before.enabled).toBe(true)
    if (!before.enabled) throw new Error('expected enabled')
    expect(before.readiness.eligibleForProgression).toBe(true)
    expect(before.readiness.verifiedCapabilityCount).toBe(1)

    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [legacyUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 1_000,
      })
    })

    const after = await asA.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(after.enabled).toBe(true)
    if (!after.enabled) throw new Error('expected enabled')
    expect(after.readiness.eligibleForProgression).toBe(false)
    expect(after.readiness.verifiedCapabilityCount).toBe(0)
    expect(after.readiness.excludedWithdrawnCount).toBe(1)

    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'adv-legacy-unmarked-after-withdraw',
      parentLifecycleAfterAdvance: 'maintenance',
    })).rejects.toThrow(/not eligible to advance/u)
  })

  test('Stage A F2: replay preserves child identity while filtering stale carried prerequisites after withdrawal, mapping revocation, or scoped-proof revocation (never inventing independent tier)', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedCompletedMissionFixture(t, OWNER_A, {
      title: 'Replay Authority Subject',
      depth: 'working',
      proofTier: 'retained',
      mappingRelation: 'exact',
      mappingState: 'approved',
    })
    const asA = t.withIdentity(OWNER_A)

    const initial = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'replay-f2-key',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME,
    })
    expect(initial.enabled).toBe(true)
    if (!initial.enabled) throw new Error('expected enabled')
    expect(initial.replayed).toBe(false)
    expect(initial.inheritedConceptMappings).toHaveLength(1)
    expect(initial.nextLevelSpec.carriedPrerequisites).toHaveLength(1)
    expect(initial.nextLevelSpec.carriedPrerequisites[0]?.proofTier).toBe('retained')

    // Case A: revoke authoritative scoped ladder proof -> replay keeps childLearningVoidId
    // but drops carried prerequisite and NEVER invents proofTier:'independent'.
    await t.run(async (ctx) => {
      const ladders = await ctx.db
        .query('learnMasteryLadderRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier)
            .eq('blueprintRevisionId', seeded.blueprintRevisionId)
            .eq('objectiveId', seeded.objectiveId),
        )
        .collect()
      for (const row of ladders) {
        await ctx.db.patch(row._id, {
          rung: 'practising',
          liveReadiness: false,
          updatedAt: BASE_TIME + 500,
        })
      }
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier)
            .eq('blueprintRevisionId', seeded.blueprintRevisionId)
            .eq('objectiveId', seeded.objectiveId),
        )
        .collect()
      for (const rec of records) {
        await ctx.db.patch(rec._id, { state: 'learning', updatedAt: BASE_TIME + 500 })
      }
    })

    const replayAfterProofRevoke = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'replay-f2-key',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 1_000,
    })
    expect(replayAfterProofRevoke.enabled).toBe(true)
    if (!replayAfterProofRevoke.enabled) throw new Error('expected enabled')
    expect(replayAfterProofRevoke.replayed).toBe(true)
    expect(replayAfterProofRevoke.childLearningVoidId).toBe(initial.childLearningVoidId)
    expect(replayAfterProofRevoke.inheritedConceptMappings).toEqual([])
    expect(replayAfterProofRevoke.nextLevelSpec.carriedPrerequisites).toEqual([])

    // Case B: restore proof, then dispute/revoke source concept mapping -> replay also filters it out.
    await t.run(async (ctx) => {
      const ladders = await ctx.db
        .query('learnMasteryLadderRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier)
            .eq('blueprintRevisionId', seeded.blueprintRevisionId)
            .eq('objectiveId', seeded.objectiveId),
        )
        .collect()
      for (const row of ladders) {
        await ctx.db.patch(row._id, {
          rung: 'retained',
          liveReadiness: true,
          updatedAt: BASE_TIME + 1_500,
        })
      }
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier)
            .eq('blueprintRevisionId', seeded.blueprintRevisionId)
            .eq('objectiveId', seeded.objectiveId),
        )
        .collect()
      for (const rec of records) {
        await ctx.db.patch(rec._id, { state: 'retained', updatedAt: BASE_TIME + 1_500 })
      }
      await ctx.db.patch(seeded.mappingId!, { state: 'disputed', updatedAt: BASE_TIME + 1_500 })
    })

    const replayAfterMappingDispute = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'replay-f2-key',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 2_000,
    })
    expect(replayAfterMappingDispute.enabled).toBe(true)
    if (!replayAfterMappingDispute.enabled) throw new Error('expected enabled')
    expect(replayAfterMappingDispute.replayed).toBe(true)
    expect(replayAfterMappingDispute.childLearningVoidId).toBe(initial.childLearningVoidId)
    expect(replayAfterMappingDispute.inheritedConceptMappings).toEqual([])
    expect(replayAfterMappingDispute.nextLevelSpec.carriedPrerequisites).toEqual([])
  })
})
