/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_LIBRARY_PIN,
} from '../shared/learn-review-clock'
import { LEARN_V2_RESPONSE_CONTEXT_VERSION } from '../shared/learn-v2-responses'
import { withOrdinaryTeachingSources } from '../tests/fixtures/ordinary-teaching-source'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import {
  FSRS7_DEFAULT_WEIGHTS,
  FSRS7_DEFAULT_WEIGHTS_DIGEST,
  FSRS7_MS_PER_DAY,
} from './lib/fsrs'
import {
  approveConceptMappingInTx,
  createOrUpdateConceptInTx,
} from './lib/learnConceptIdentity'
import {
  dispatchPhaseEMasteryAttemptPostCommit,
  dispatchPhaseEReviewItemPostCommit,
} from './lib/learnPhaseEPostCommit'
import { projectPhaseERow } from './lib/learnPhaseEExport'
import { invalidatePhaseEResponseBatch } from './lib/learnPhaseERetention'
import {
  LearnReviewClockError,
  applyReviewClockEvidenceInTx,
  buildSelfRatedRecallEvidenceKey,
  computeClockRetrievabilityAt,
  ensureReviewClockPolicyInTx,
  listDueReviewClocksForUserInTx,
  replayClockFromLedgerInTx,
  retractReviewClockEventInTx,
} from './lib/learnReviewClock'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { readTodayAdvisoryConceptReviewLane } from './learnV2Today'

const phaseEFlags = vi.hoisted(() => ({
  enabled: false,
  fsrsReviewClock: false,
  conceptIdentity: false,
  measurementResponses: false,
}))

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...original,
    LEARN_MEASUREMENT_CAPABILITIES: Object.freeze({
      ...original.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() {
        return phaseEFlags.measurementResponses
      },
    }),
  }
})

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...original,
    get HAS_PHASE_E_CAPABILITIES() {
      return phaseEFlags.enabled
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...original.LEARN_PHASE_E_CAPABILITIES,
      get conceptIdentity() {
        return phaseEFlags.conceptIdentity
      },
      get fsrsReviewClock() {
        return phaseEFlags.fsrsReviewClock
      },
    }),
  }
})

const modules = import.meta.glob('./**/*.ts')

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|user_e6_a',
  name: 'Alice E6',
  email: 'alice.e6@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|user_e6_b',
  name: 'Bob E6',
  email: 'bob.e6@example.com',
}

const BASE_UTC_MS = Date.UTC(2026, 5, 1, 10, 0, 0) // 2026-06-01T10:00:00.000Z
const SUBJECT_DIGEST = `sha256:${'a'.repeat(64)}`
const VALIDITY_DIGEST = `sha256:${'b'.repeat(64)}`

function enableFsrsClockFlags(enabled: boolean): void {
  phaseEFlags.enabled = enabled
  phaseEFlags.fsrsReviewClock = enabled
  phaseEFlags.conceptIdentity = enabled
}

afterEach(() => {
  enableFsrsClockFlags(false)
  phaseEFlags.measurementResponses = false
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function seedUser(ctx: MutationCtx, user = USER_A) {
  const existing = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', user.tokenIdentifier))
    .unique()
  if (existing) return existing._id
  return await ctx.db.insert('users', {
    tokenIdentifier: user.tokenIdentifier,
    name: user.name,
    email: user.email,
    learnV2Entitlement: { enabled: true, updatedAt: BASE_UTC_MS },
  })
}

async function seedCourseSectionWithCards(
  t: ReturnType<typeof convexTest>,
  cardSpecs: Array<{ term: string, definition: string }> = [
    { term: 'Momentum', definition: 'Mass times velocity' },
    { term: 'Impulse', definition: 'Change in momentum' },
  ],
) {
  const asUser = t.withIdentity(USER_A)
  await t.run(async (ctx) => {
    await seedUser(ctx, USER_A)
  })
  const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Physics E6' })
  await t.run(async (ctx) => {
    await ctx.db.insert('documents', {
      userId: USER_A.tokenIdentifier,
      folderId,
      filename: 'physics.pdf',
      status: 'success',
      fileSize: 2048,
    })
  })
  const { courseId } = await asUser.mutation(api.courses.create, {
    title: 'Mechanics',
    sourceType: 'folder',
    folderId,
  })
  await asUser.mutation(api.courses.finalizeOutline, {
    courseId,
    outlineSections: [
      { title: 'Conservation', description: 'Momentum', knowledgeType: 'conceptual', order: 0 },
    ],
    sourceConfidence: { docCount: 1, webPercent: 0 },
    totalSectionCount: 1,
  })
  const sections = await asUser.query(api.courseSections.listByCourse, { courseId })
  const sectionId = sections[0]!._id
  const roomId = await t.run(async (ctx) => {
    return await ctx.db.insert('flashcardRooms', {
      userId: USER_A.tokenIdentifier,
      folderId,
      title: 'Mechanics Cards',
      updatedAt: BASE_UTC_MS,
      courseScoped: true,
    })
  })
  const cardIds = await t.run(async (ctx) => {
    const ids: Id<'flashcardRoomCards'>[] = []
    for (let i = 0; i < cardSpecs.length; i++) {
      ids.push(await ctx.db.insert('flashcardRoomCards', {
        roomId,
        userId: USER_A.tokenIdentifier,
        displayOrder: i,
        term: cardSpecs[i]!.term,
        definition: cardSpecs[i]!.definition,
      }))
    }
    await ctx.db.patch(sectionId, {
      status: 'ready',
      contentBlocks: [
        { type: 'text' as const, content: 'Intro', order: 0 },
        { type: 'flashcard' as const, entityId: roomId, entityType: 'flashcard' as const, order: 1 },
      ],
    })
    return ids
  })
  return { asUser, folderId, courseId, sectionId, roomId, cardIds }
}

async function seedConceptAssessmentFixture(
  ctx: MutationCtx,
  userId = USER_A.tokenIdentifier,
  options: {
    approveExactMapping?: boolean
    conceptLabel?: string
    capabilityOperation?: string
    t0Purged?: boolean
    skipEvidenceLinks?: boolean
    assistanceState?: 'unassisted' | 'assisted' | 'unknown'
    opportunityPurpose?: 'independent_application' | 'retained_transfer' | 'calibration'
    acceptedAtUtcMs?: number
    validityStatus?: 'valid' | 'excluded'
    masteryNextReviewAt?: number
    masteryState?: 'unseen' | 'learning' | 'guided' | 'independent' | 'retained' | 'needs_review'
    keepPhaseCAssignment?: boolean
  } = {},
) {
  await seedUser(ctx, { tokenIdentifier: userId, name: 'Learner', email: 'learner@example.com' })
  const seeded = await seedMeasurementStorage(ctx, userId)
  const acceptedAt = options.acceptedAtUtcMs ?? BASE_UTC_MS
  const objective = (await ctx.db.get(seeded.scope.objectiveId))!

  if (!options.keepPhaseCAssignment) {
    await ctx.db.delete(seeded.rows.learnMeasurementAssignments)
  }

  await ctx.db.patch(objective._id, {
    stableKey: 'momentum-conservation',
    depth: 'foundational',
    assessmentContract: {
      version: 'learn-v2.assessment.v2',
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Apply conservation of momentum to a novel collision.',
      passingScorePercent: 80,
      criteria: [
        { key: 'boundary', description: 'Identifies isolated system boundary', weightPercent: 40 },
        { key: 'equation', description: 'Sets up momentum conservation equation', weightPercent: 60 },
      ],
      essentialCriterionKeys: ['boundary', 'equation'],
    },
  })

  if (options.t0Purged) {
    await ctx.db.patch(seeded.sourceSnapshotId, { evidencePurgedAt: acceptedAt - 1_000 })
  }

  const conceptResult = await createOrUpdateConceptInTx(ctx, userId, {
    mode: 'create',
    label: options.conceptLabel ?? 'Conservation of Momentum',
    canonicalDefinition: 'Total linear momentum remains constant in an isolated system with zero net external force.',
    disambiguators: ['Closed system linear momentum conservation'],
    inclusions: ['Elastic and inelastic collisions in isolated systems'],
    exclusions: ['Open systems with external impulse'],
    initialCapability: {
      operation: options.capabilityOperation ?? 'Apply momentum conservation in isolated collisions',
      coverageSummary: 'Identifies isolated boundary and solves momentum conservation.',
      depth: 'foundational',
      assumptionsContext: 'Isolated 1D collision without external impulse',
      transferDemand: 'near',
      permittedSupport: 'unassisted',
      responseRequirement: 'short_text',
      assessmentContractVersion: 'learn-v2.assessment.v2',
      criterionKeys: ['boundary', 'equation'],
    },
    now: acceptedAt - 10_000,
  })
  const concept = (await ctx.db.get(conceptResult.conceptId))!
  const capability = (await ctx.db.get(conceptResult.capabilityId!))!

  if (options.approveExactMapping !== false) {
    await approveConceptMappingInTx(ctx, userId, {
      mode: 'direct',
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${objective._id}`,
      subjectRevision: 1,
      subjectDigest: SUBJECT_DIGEST,
      learningVoidId: seeded.scope.learningVoidId,
      blueprintRevisionId: seeded.scope.blueprintRevisionId,
      objectiveId: objective._id,
      conceptId: concept._id,
      capabilityId: capability._id,
      relation: 'exact',
      coveredCriterionKeys: ['boundary', 'equation'],
      equivalenceBasis: 'exact_rubric_match',
      idempotencyKey: `approve-${objective._id}-${concept._id}`,
      now: acceptedAt - 8_000,
    })
  }

  const scopeKey = await masteryScopeKey(userId, seeded.scope.blueprintRevisionId, objective._id)
  const masteryRecordId = await ctx.db.insert('masteryRecords', {
    userId,
    scopeKey,
    blueprintRevisionId: seeded.scope.blueprintRevisionId,
    objectiveId: objective._id,
    state: options.masteryState ?? 'independent',
    recordRevision: 1,
    schedulingPriority: 'standard',
    ...(options.masteryNextReviewAt !== undefined ? { nextReviewAt: options.masteryNextReviewAt } : {}),
    updatedAt: acceptedAt - 5_000,
  })

  const createSealedSubmission = async (subOpts: {
    acceptedAt: number
    passed: boolean
    assistanceState?: 'unassisted' | 'assisted' | 'unknown'
    purposeKind?: 'independent_application' | 'retained_transfer' | 'calibration'
    validityStatus?: 'valid' | 'excluded'
    skipEvidenceLinks?: boolean
    suffix: string
  }) => {
    const purposeKind = subOpts.purposeKind ?? options.opportunityPurpose ?? 'independent_application'
    const assistanceState = subOpts.assistanceState ?? options.assistanceState ?? 'unassisted'
    const validityStatus = subOpts.validityStatus ?? options.validityStatus ?? 'valid'

    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: seeded.scope.blueprintRevisionId,
      objectiveId: objective._id,
      kind: purposeKind,
      attemptedAt: subOpts.acceptedAt,
      acceptedAt: subOpts.acceptedAt,
      scoreCommittedAt: subOpts.acceptedAt + 2_000,
      attemptLocalDate: '2026-06-01',
      attemptTimezone: 'UTC',
      idempotencyKey: `e6-attempt-${subOpts.suffix}`,
      requestFingerprint: `sha256:${'1'.repeat(64)}`,
      serverScorePercent: subOpts.passed ? 100 : 40,
      usedHint: assistanceState === 'assisted',
      usedReveal: false,
      confidence: 4,
      result: subOpts.passed ? 'independent' : 'needs_review',
    })

    const purpose = purposeKind === 'calibration'
      ? { kind: 'calibration' as const }
      : purposeKind === 'retained_transfer'
        ? {
            kind: 'retained_transfer' as const,
            basisAttemptId: attemptId,
            clock: {
              horizonDays: 7 as const,
              protocolVersion: 'protocol.fixture',
              schedulingPolicyVersion: 'schedule.fixture',
              anchorKind: 'first_independent_pass',
              anchorEventId: String(attemptId),
              anchorAt: subOpts.acceptedAt - 7 * FSRS7_MS_PER_DAY,
              timezone: 'UTC',
              dueLocalDate: '2026-05-27',
              dueAt: subOpts.acceptedAt - 86_400_000,
              openAt: subOpts.acceptedAt - 86_400_000,
              closeAt: subOpts.acceptedAt + 86_400_000,
            },
          }
        : { kind: 'independent_application' as const }

    const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
      ...seeded.base,
      ...seeded.scope,
      evidenceStatus: 'available',
      delayedCheckId: `chk-${subOpts.suffix}`,
      purpose,
      assessmentPins: {
        kind: 'measurement',
        itemPins: seeded.itemPins,
      },
      scoringBinding: seeded.scoringBinding,
      phase: subOpts.passed ? 'scored_pass' : 'scored_fail',
      revision: 1,
      eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
      operationalEligibility: 'eligible',
      openAt: subOpts.acceptedAt - 10_000,
      closeAt: subOpts.acceptedAt + 86_400_000,
      checkSequence: 0,
      originalSlot: true,
    })

    const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
      ...seeded.base,
      learningVoidId: seeded.scope.learningVoidId,
      idempotencyKeyHash: `sha256:${subOpts.suffix.padEnd(64, '0').slice(0, 64)}`,
      requestDigest: `sha256:${'6'.repeat(64)}`,
      commandVersion: 'accept.v1',
      result: { kind: 'rejected', reasonCode: 'fixture_prep' },
      expiresAt: subOpts.acceptedAt + 90 * FSRS7_MS_PER_DAY,
    })

    const submissionId = await ctx.db.insert('learnResponses', {
      ...seeded.base,
      ...seeded.scope,
      evidenceStatus: 'available',
      assessmentOpportunityId: opportunityId,
      flow: 'v2_today',
      responseContractVersion: 'learn-v2.response.v1',
      disclosurePolicyVersion: 'disclosure.v1',
      receiptId,
      deliveryGrantId: seeded.rows.learnAssessmentExposures,
      baselineEpoch: 'fixture-epoch',
      payloadDigest: `sha256:${'7'.repeat(64)}`,
      confidence: 4,
      acceptedAt: subOpts.acceptedAt,
      assessmentPins: {
        kind: 'measurement',
        itemPins: seeded.itemPins,
      },
      scoringBinding: seeded.scoringBinding,
      masteryAtAcceptance: {
        state: 'learning',
        recordRevision: 1,
        firstIndependentLocalDate: null,
        firstIndependentTimezone: null,
        performanceTimezone: 'UTC',
        opportunityRevision: 1,
      },
      assistanceSnapshot: {
        ...seeded.assistanceSnapshot,
        state: assistanceState,
        substantiveHintUsedAt: assistanceState === 'assisted' ? subOpts.acceptedAt - 500 : null,
      },
      validitySnapshot: {
        ...seeded.validitySnapshot,
        status: validityStatus,
        measurementEligible: validityStatus === 'valid',
        masteryEligible: validityStatus === 'valid',
        exclusionReasons: validityStatus === 'valid' ? [] : ['integrity_excluded'],
      },
      bodyAvailability: 'available',
      currentEligibility: validityStatus === 'valid' ? 'eligible' : 'excluded',
    })

    if (!(subOpts.skipEvidenceLinks ?? options.skipEvidenceLinks)) {
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...seeded.base,
        evidenceStatus: 'available',
        learningVoidId: seeded.scope.learningVoidId,
        submissionId,
        aggregate: { learningVoidId: seeded.scope.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: seeded.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash',
        },
      })
    }

    return { submissionId, opportunityId, attemptId }
  }

  return {
    seeded,
    objective,
    concept,
    capability,
    masteryRecordId,
    createSealedSubmission,
  }
}

describe('Phase E6: FSRS-7 review clock ledger, dual-stream admission & coexistence (#475)', () => {
  test('pins frozen FSRS-7 policy idempotently with zero personal fitting and flags users.hasReviewClockRecords', async () => {
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const userId = await seedUser(ctx, USER_A)
      const first = await ensureReviewClockPolicyInTx(ctx, USER_A.tokenIdentifier, BASE_UTC_MS)
      const second = await ensureReviewClockPolicyInTx(ctx, USER_A.tokenIdentifier, BASE_UTC_MS + 1000)

      expect(first._id).toBe(second._id)
      expect(first.policyVersion).toBe(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION)
      expect(first.libraryPin).toBe(LEARN_REVIEW_CLOCK_LIBRARY_PIN)
      expect(first.weights).toEqual([...FSRS7_DEFAULT_WEIGHTS])
      expect(first.weightsDigest).toBe(FSRS7_DEFAULT_WEIGHTS_DIGEST)
      expect(first.desiredRetention).toBe(0.9)
      expect(first.enableFuzz).toBe(false)
      expect(first.fractionalDays).toBe(true)
      expect(first.enableShortTerm).toBe(false)
      expect(first.learningSteps).toEqual([])
      expect(first.relearningSteps).toEqual([])

      const userRow = await ctx.db.get(userId)
      expect(userRow?.hasReviewClockRecords).toBe(true)
    })
  })

  test('enforces permanent stream separation between self_rated_recall and concept_assessment', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const { courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Velocity', definition: 'Rate of change of displacement' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })

    await t.run(async (ctx) => {
      const items = await ctx.db
        .query('reviewItems')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .collect()
      const fsrsItem = items[0]!
      expect(fsrsItem.reviewEngine).toBe('fsrs7')
      expect(fsrsItem.reviewClockId).toBeDefined()

      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier)
      const sealed = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        suffix: 'sep-1',
      })

      // Apply valid self_rated_recall evidence to review_item clock
      const selfRated = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: fsrsItem._id },
        existingClockId: fsrsItem.reviewClockId,
        originalQuality: 4,
        timeBasis: 'server_received_self_rating',
        performedAtUtcMs: BASE_UTC_MS,
        canonicalEvidenceKey: `self_rated:${fsrsItem._id}:1`,
      })
      expect(selfRated.clock.evidenceKind).toBe('self_rated_recall')
      expect(selfRated.event.mappedGrade).toBe(3)
      expect(selfRated.clock.stability).not.toBeNull()
      expect(selfRated.clock.stabilityFast).not.toBeNull()
      expect(selfRated.clock.difficulty).not.toBeNull()
      expect(selfRated.clock).not.toHaveProperty('retrievability')

      // On-demand retrievability computed cleanly without persisting it
      const retrievabilityAtReview = computeClockRetrievabilityAt(selfRated.clock, BASE_UTC_MS)
      expect(retrievabilityAtReview).not.toBeNull()
      expect(retrievabilityAtReview!).toBeGreaterThan(0.999)
      expect(retrievabilityAtReview!).toBeLessThanOrEqual(1)
      const retrievabilityLater = computeClockRetrievabilityAt(selfRated.clock, BASE_UTC_MS + FSRS7_MS_PER_DAY)
      expect(retrievabilityLater).not.toBeNull()
      expect(retrievabilityLater!).toBeGreaterThan(0)
      expect(retrievabilityLater!).toBeLessThan(retrievabilityAtReview!)

      // Apply valid concept_assessment evidence to concept_capability clock
      const conceptApplied = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        timeBasis: 'sealed_server_accepted_at',
        performedAtUtcMs: BASE_UTC_MS,
        committedAtUtcMs: BASE_UTC_MS + 1_000,
        canonicalEvidenceKey: `concept:${sealed.submissionId}:1`,
        submissionId: sealed.submissionId,
        attemptId: sealed.attemptId,
      })
      expect(conceptApplied.clock.evidenceKind).toBe('concept_assessment')
      expect(conceptApplied.clock._id).not.toBe(selfRated.clock._id)

      // Reject cross-stream contamination: self_rated_recall targeting concept clock
      await expect(applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: fsrsItem._id },
        existingClockId: conceptApplied.clock._id,
        originalQuality: 5,
        timeBasis: 'server_received_self_rating',
        performedAtUtcMs: BASE_UTC_MS + 5_000,
        canonicalEvidenceKey: 'cross:1',
      })).rejects.toMatchObject({ code: 'STREAM_CONTAMINATION' })

      // Reject cross-stream contamination: concept_assessment targeting review_item clock
      await expect(applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        existingClockId: selfRated.clock._id,
        grade: 3,
        timeBasis: 'sealed_server_accepted_at',
        performedAtUtcMs: BASE_UTC_MS + 5_000,
        committedAtUtcMs: BASE_UTC_MS + 5_000,
        canonicalEvidenceKey: 'cross:2',
        submissionId: sealed.submissionId,
      })).rejects.toMatchObject({ code: 'STREAM_CONTAMINATION' })

      // Reject mismatched target kind on self_rated_recall
      await expect(applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        } as unknown as { targetKind: 'review_item', reviewItemId: Id<'reviewItems'> },
        originalQuality: 4,
        performedAtUtcMs: BASE_UTC_MS + 5_000,
        canonicalEvidenceKey: 'cross:3',
      })).rejects.toBeInstanceOf(LearnReviewClockError)

      // Reject mismatched timeBasis on concept_assessment
      await expect(applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        timeBasis: 'server_received_self_rating',
        performedAtUtcMs: BASE_UTC_MS + 5_000,
        committedAtUtcMs: BASE_UTC_MS + 5_000,
        canonicalEvidenceKey: 'cross:4',
        submissionId: sealed.submissionId,
      })).rejects.toMatchObject({ code: 'TIME_BASIS_MISMATCH' })
    })
  })

  test('preserves legacy SM-2 review items untouched while advancing prospective FSRS-7 items independently', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    // Extract legacy SM-2 items while fsrsReviewClock is OFF
    enableFsrsClockFlags(false)
    const { asUser, courseId, sectionId, roomId } = await seedCourseSectionWithCards(t, [
      { term: 'Legacy Card', definition: 'SM-2 preserved card' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })

    // Add a second card and enable fsrsReviewClock prospectively
    await t.run(async (ctx) => {
      await ctx.db.insert('flashcardRoomCards', {
        roomId,
        userId: USER_A.tokenIdentifier,
        displayOrder: 1,
        term: 'Prospective FSRS Card',
        definition: 'FSRS-7 card',
      })
    })

    enableFsrsClockFlags(true)
    const extractedProspective = await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })
    expect(extractedProspective).toBe(1)

    const allItems = await asUser.query(api.reviewItems.listBySection, { sectionId })
    const legacyItem = allItems.find(item => item.prompt === 'Legacy Card')!
    const fsrsItem = allItems.find(item => item.prompt === 'Prospective FSRS Card')!

    expect(legacyItem.reviewEngine).toBeUndefined()
    expect(legacyItem.reviewClockId).toBeUndefined()
    expect(fsrsItem.reviewEngine).toBe('fsrs7')
    expect(fsrsItem.reviewClockId).toBeDefined()
    expect(fsrsItem.dueAtUtcMs).toBe(BASE_UTC_MS + FSRS7_MS_PER_DAY)

    // Advance clock to tomorrow and review BOTH items
    vi.setSystemTime(BASE_UTC_MS + FSRS7_MS_PER_DAY)

    // Legacy SM-2 review: exact computeSM2 behavior, zero FSRS clocks created for it
    const legacyRes = await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: legacyItem._id,
      quality: 4,
      idempotencyKey: 'legacy-rev-1',
    })
    expect(legacyRes).toEqual({
      easeFactor: 2.5,
      interval: 3, // Math.round(1 * 2.5) = 3
      repetitions: 1,
      nextReviewDate: '2026-06-05',
    })

    // Prospective FSRS-7 review: maps 5 -> Easy(4), advances FSRS-7 ledger, preserves easeFactor untouched
    const fsrsRes = await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: fsrsItem._id,
      quality: 5,
      idempotencyKey: 'fsrs-rev-1',
    })
    expect(fsrsRes.easeFactor).toBe(2.5)
    expect(fsrsRes.repetitions).toBe(1)

    await t.run(async (ctx) => {
      const updatedLegacy = (await ctx.db.get(legacyItem._id))!
      expect(updatedLegacy.reviewEngine).toBeUndefined()
      expect(updatedLegacy.reviewClockId).toBeUndefined()
      expect(updatedLegacy.nextReviewDate).toBe('2026-06-05')

      const updatedFsrs = (await ctx.db.get(fsrsItem._id))!
      expect(updatedFsrs.reviewEngine).toBe('fsrs7')
      expect(updatedFsrs.dueAtUtcMs).toBeGreaterThan(BASE_UTC_MS + FSRS7_MS_PER_DAY)

      const clocks = await ctx.db
        .query('learnReviewClocks')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .collect()
      expect(clocks).toHaveLength(1)
      expect(clocks[0]!.reviewItemId).toBe(fsrsItem._id)
      expect(clocks[0]!.reps).toBe(1)

      const events = await ctx.db
        .query('learnReviewClockEvents')
        .withIndex('by_userId_and_clockId_and_sequence', q =>
          q.eq('userId', USER_A.tokenIdentifier).eq('clockId', clocks[0]!._id),
        )
        .collect()
      expect(events).toHaveLength(1)
      expect(events[0]!.originalQuality).toBe(5)
      expect(events[0]!.mappedGrade).toBe(4)
      expect(events[0]!.timeBasis).toBe('server_received_self_rating')
    })
  })

  test('mixed due lists enforce sub-day UTC instants across timezone and DST boundaries and apply daily cap once', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    enableFsrsClockFlags(true)
    vi.useFakeTimers()

    // Spring-forward DST day in America/New_York: 2026-03-08 (clocks jump 02:00 EST -> 03:00 EDT at 07:00Z).
    const beforeDueInstant = Date.UTC(2026, 2, 8, 11, 29, 59, 999) // 07:29:59.999 EDT, local date 2026-03-08
    const exactDueInstant = Date.UTC(2026, 2, 8, 11, 30, 0, 0) // 07:30:00.000 EDT, local date 2026-03-08
    vi.setSystemTime(beforeDueInstant)

    const { asUser, courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Seed', definition: 'Seed' },
    ])

    await t.run(async (ctx) => {
      const existingProfile = await ctx.db
        .query('learnProfile')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .unique()
      if (existingProfile) {
        await ctx.db.patch(existingProfile._id, {
          dailyReviewCap: 2,
          timezone: 'America/New_York',
        })
      } else {
        await ctx.db.insert('learnProfile', {
          userId: USER_A.tokenIdentifier,
          streakCurrent: 0,
          streakFreezeAvailable: false,
          dailyReviewCap: 2,
          timezone: 'America/New_York',
        })
      }

      // 2 legacy SM-2 items due on 2026-03-08
      await ctx.db.insert('reviewItems', {
        userId: USER_A.tokenIdentifier,
        courseId,
        sectionId,
        prompt: 'Legacy Due 1',
        answer: 'A1',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-03-07',
        flagged: false,
        createdAt: beforeDueInstant - 20_000,
      })
      await ctx.db.insert('reviewItems', {
        userId: USER_A.tokenIdentifier,
        courseId,
        sectionId,
        prompt: 'Legacy Due 2',
        answer: 'A2',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-03-08',
        flagged: false,
        createdAt: beforeDueInstant - 10_000,
      })

      // FSRS item whose projected local calendar date is ALREADY '2026-03-08' (and UTC date '2026-03-08'),
      // yet dueAtUtcMs is 1ms in the future! Must NOT be due early.
      await ctx.db.insert('reviewItems', {
        userId: USER_A.tokenIdentifier,
        courseId,
        sectionId,
        prompt: 'FSRS Sub-Day DST Card',
        answer: 'F1',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-03-08',
        reviewEngine: 'fsrs7',
        dueAtUtcMs: exactDueInstant,
        flagged: false,
        createdAt: beforeDueInstant - 5_000,
      })

      // FSRS item in extreme UTC+14 timezone projected to an EARLIER calendar date,
      // still due in the future by UTC instant -> must NOT be due early!
      await ctx.db.insert('reviewItems', {
        userId: USER_A.tokenIdentifier,
        courseId,
        sectionId,
        prompt: 'FSRS Early Calendar Trap',
        answer: 'F2',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-03-07',
        reviewEngine: 'fsrs7',
        dueAtUtcMs: exactDueInstant + 3_600_000,
        flagged: false,
        createdAt: beforeDueInstant - 4_000,
      })
    })

    // At 11:29:59.999Z: ONLY the 2 legacy SM-2 items are due. Neither FSRS item is due early!
    const dueBefore = await asUser.query(api.reviewItems.listDueForUser, {})
    expect(dueBefore.map(item => item.prompt)).toEqual(['Legacy Due 1', 'Legacy Due 2'])

    const backlogBefore = await asUser.query(api.reviewItems.getReviewBacklogCount, {})
    expect(backlogBefore).toEqual({ dueCount: 2, dailyCap: 2 })

    // Advance 1ms to exactDueInstant (11:30:00.000Z): FSRS Sub-Day DST Card becomes due!
    vi.setSystemTime(exactDueInstant)
    const dueAtExact = await asUser.query(api.reviewItems.listDueForUser, {})
    expect(dueAtExact.map(item => item.prompt)).toEqual([
      'Legacy Due 1',
      'Legacy Due 2',
      'FSRS Sub-Day DST Card',
    ])

    // Backlog shows all 3 due across both lanes; listDueWithContext applies dailyCap=2 ONCE across the merged list!
    const backlogAtExact = await asUser.query(api.reviewItems.getReviewBacklogCount, {})
    expect(backlogAtExact).toEqual({ dueCount: 3, dailyCap: 2 })

    const cappedWithContext = await asUser.query(api.reviewItems.listDueWithContext, { mode: 'full' })
    expect(cappedWithContext).toHaveLength(2)
    expect(cappedWithContext.map(item => item.prompt)).toEqual(['Legacy Due 1', 'Legacy Due 2'])
  })

  test('handles offline server_received_self_rating safely and excludes it from historical elapsed-time reconstruction', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const { courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Offline Card', definition: 'Synced later' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })

    await t.run(async (ctx) => {
      const item = (await ctx.db
        .query('reviewItems')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .first())!

      // First offline self-rating received at BASE_UTC_MS + 1 day
      const r1 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: item._id },
        existingClockId: item.reviewClockId,
        originalQuality: 4,
        timeBasis: 'server_received_self_rating',
        performedAtUtcMs: BASE_UTC_MS + FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'offline:1',
      })
      expect(r1.event.timeBasis).toBe('server_received_self_rating')

      // Second offline self-rating arriving with an earlier timestamp is clamped safely (zero negative elapsed time)
      const r2 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: item._id },
        existingClockId: r1.clock._id,
        originalQuality: 3,
        timeBasis: 'server_received_self_rating',
        performedAtUtcMs: BASE_UTC_MS + FSRS7_MS_PER_DAY - 60_000,
        committedAtUtcMs: BASE_UTC_MS + FSRS7_MS_PER_DAY + 1_000,
        canonicalEvidenceKey: 'offline:2',
      })
      expect(r2.replayed).toBe(false)
      expect(r2.event.elapsedDays).toBe(0)
      expect(r2.clock.reps).toBe(2)

      // Historical elapsed-time replay strictly excludes server_received_self_rating events
      const replayCheck = await replayClockFromLedgerInTx(ctx, USER_A.tokenIdentifier, {
        clockId: r2.clock._id,
        now: BASE_UTC_MS + FSRS7_MS_PER_DAY + 2_000,
      })
      expect(replayCheck.status).toBe('excluded_unsealed_only')
      expect(replayCheck.appliedCount).toBe(0)
      expect(replayCheck.excludedUnsealedCount).toBe(2)

      // Retracting one self-rating transitions cleanly to a reset_boundary (no fabricated historical replay)
      const retracted = await retractReviewClockEventInTx(ctx, USER_A.tokenIdentifier, {
        eventId: r2.event._id,
        reason: 'offline_integrity_retraction',
        now: BASE_UTC_MS + FSRS7_MS_PER_DAY + 3_000,
      })
      expect(retracted.replay.status).toBe('reset_boundary')
      expect(retracted.clock.resetEpoch).toBe(1)
      expect(retracted.clock.initializationProvenance).toBe('reset_boundary')
      expect(retracted.clock.scheduleStatus).toBe('new')
      expect(retracted.clock.reps).toBe(0)
      expect(retracted.clock.stability).toBeNull()

      const updatedItem = (await ctx.db.get(item._id))!
      expect(updatedItem.dueAtUtcMs).toBeUndefined()
    })
  })

  test('supports canonical deduplication, out-of-order sealed arrival replay, and integrity retraction replay', async () => {
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const fixtureA = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'In-Order Concept',
        capabilityOperation: 'Apply in-order concept',
      })
      const fixtureB = await seedConceptAssessmentFixture(ctx, USER_B.tokenIdentifier, {
        conceptLabel: 'Out-Of-Order Concept',
        capabilityOperation: 'Apply out-of-order concept',
      })

      const t1 = BASE_UTC_MS
      const t2 = BASE_UTC_MS + 3 * FSRS7_MS_PER_DAY
      const t3 = BASE_UTC_MS + 10 * FSRS7_MS_PER_DAY

      const a1 = await fixtureA.createSealedSubmission({ acceptedAt: t1, passed: true, suffix: 'ord-a1' })
      const a2 = await fixtureA.createSealedSubmission({ acceptedAt: t2, passed: false, suffix: 'ord-a2' })
      const a3 = await fixtureA.createSealedSubmission({ acceptedAt: t3, passed: true, suffix: 'ord-a3' })

      const b1 = await fixtureB.createSealedSubmission({ acceptedAt: t1, passed: true, suffix: 'ooo-b1' })
      const b2 = await fixtureB.createSealedSubmission({ acceptedAt: t2, passed: false, suffix: 'ooo-b2' })
      const b3 = await fixtureB.createSealedSubmission({ acceptedAt: t3, passed: true, suffix: 'ooo-b3' })

      // Apply (t1: pass, t2: fail, t3: pass) in chronological order on clock A
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureA.concept._id, capabilityId: fixtureA.capability._id },
        grade: 3,
        performedAtUtcMs: t1,
        committedAtUtcMs: t1 + 500,
        canonicalEvidenceKey: 'ord:1',
        submissionId: a1.submissionId,
        attemptId: a1.attemptId,
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureA.concept._id, capabilityId: fixtureA.capability._id },
        grade: 1,
        performedAtUtcMs: t2,
        committedAtUtcMs: t2 + 500,
        canonicalEvidenceKey: 'ord:2',
        submissionId: a2.submissionId,
        attemptId: a2.attemptId,
      })
      const inOrderFinal = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureA.concept._id, capabilityId: fixtureA.capability._id },
        grade: 3,
        performedAtUtcMs: t3,
        committedAtUtcMs: t3 + 500,
        canonicalEvidenceKey: 'ord:3',
        submissionId: a3.submissionId,
        attemptId: a3.attemptId,
      })

      // Duplicate canonical evidence key is idempotent (no double-apply)
      const deduped = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureA.concept._id, capabilityId: fixtureA.capability._id },
        grade: 3,
        performedAtUtcMs: t3,
        committedAtUtcMs: t3 + 900,
        canonicalEvidenceKey: 'ord:3',
        submissionId: a3.submissionId,
        attemptId: a3.attemptId,
      })
      expect(deduped.status).toBe('deduplicated')
      expect(deduped.created).toBe(false)
      expect(deduped.clock.reps).toBe(inOrderFinal.clock.reps)
      expect(deduped.clock.clockRevision).toBe(inOrderFinal.clock.clockRevision)

      // Apply (t1: pass, t3: pass, THEN t2: fail out-of-order!) on clock B
      const resB1 = await applyReviewClockEvidenceInTx(ctx, USER_B.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureB.concept._id, capabilityId: fixtureB.capability._id },
        grade: 3,
        performedAtUtcMs: t1,
        committedAtUtcMs: t1 + 500,
        canonicalEvidenceKey: 'ooo:1',
        submissionId: b1.submissionId,
        attemptId: b1.attemptId,
      })
      const resB3 = await applyReviewClockEvidenceInTx(ctx, USER_B.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureB.concept._id, capabilityId: fixtureB.capability._id },
        grade: 3,
        performedAtUtcMs: t3,
        committedAtUtcMs: t3 + 500,
        canonicalEvidenceKey: 'ooo:3',
        submissionId: b3.submissionId,
        attemptId: b3.attemptId,
      })
      const resB2 = await applyReviewClockEvidenceInTx(ctx, USER_B.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: { targetKind: 'concept_capability', conceptId: fixtureB.concept._id, capabilityId: fixtureB.capability._id },
        grade: 1,
        performedAtUtcMs: t2,
        committedAtUtcMs: t3 + 1_000,
        canonicalEvidenceKey: 'ooo:2',
        submissionId: b2.submissionId,
        attemptId: b2.attemptId,
      })

      expect(resB2.replayed).toBe(true)
      expect(resB2.clock.stability).toBe(inOrderFinal.clock.stability)
      expect(resB2.clock.stabilityFast).toBe(inOrderFinal.clock.stabilityFast)
      expect(resB2.clock.difficulty).toBe(inOrderFinal.clock.difficulty)
      expect(resB2.clock.dueAtUtcMs).toBe(inOrderFinal.clock.dueAtUtcMs)
      expect(resB2.clock.reps).toBe(inOrderFinal.clock.reps)
      expect(resB2.clock.lapses).toBe(inOrderFinal.clock.lapses)
      expect(resB2.clock.scheduledDays).toBe(inOrderFinal.clock.scheduledDays)
      // Out-of-order replay aligns lastCanonicalEvidenceKey with the chronologically latest event (ooo:3),
      // matching replayClockFromLedgerInTx verbatim.
      expect(resB2.clock.lastCanonicalEvidenceKey).toBe('ooo:3')

      const replayedB = await replayClockFromLedgerInTx(ctx, USER_B.tokenIdentifier, {
        clockId: resB2.clock._id,
        now: t3 + 1_500,
      })
      expect(replayedB.clock.lastCanonicalEvidenceKey).toBe(resB2.clock.lastCanonicalEvidenceKey)

      // Retract middle event b2 (t2: fail) -> clock B deterministically matches (t1, t3) snapshot resB3!
      const afterRetractMiddle = await retractReviewClockEventInTx(ctx, USER_B.tokenIdentifier, {
        eventId: resB2.event._id,
        reason: 'integrity_violation',
        now: t3 + 2_000,
      })
      expect(afterRetractMiddle.replay.status).toBe('replayed')
      expect(afterRetractMiddle.replay.appliedCount).toBe(2)
      expect(afterRetractMiddle.clock.stability).toBe(resB3.clock.stability)
      expect(afterRetractMiddle.clock.stabilityFast).toBe(resB3.clock.stabilityFast)
      expect(afterRetractMiddle.clock.difficulty).toBe(resB3.clock.difficulty)
      expect(afterRetractMiddle.clock.dueAtUtcMs).toBe(resB3.clock.dueAtUtcMs)
      expect(afterRetractMiddle.clock.lapses).toBe(0)

      // Retract remaining events -> clock transitions to scheduleStatus 'retracted' and disappears from due list
      await retractReviewClockEventInTx(ctx, USER_B.tokenIdentifier, {
        eventId: resB1.event._id,
        reason: 'integrity_violation',
        now: t3 + 3_000,
      })
      const afterRetractAll = await retractReviewClockEventInTx(ctx, USER_B.tokenIdentifier, {
        eventId: resB3.event._id,
        reason: 'integrity_violation',
        now: t3 + 4_000,
      })
      expect(afterRetractAll.replay.status).toBe('retracted')
      expect(afterRetractAll.clock.scheduleStatus).toBe('retracted')
      expect(afterRetractAll.clock.stability).toBeNull()
      expect(afterRetractAll.clock.dueAtUtcMs).toBeNull()

      const dueAfterRetract = await listDueReviewClocksForUserInTx(ctx, USER_B.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        serverNowUtcMs: t3 + 365 * FSRS7_MS_PER_DAY,
      })
      expect(dueAfterRetract).toHaveLength(0)
    })
  })

  test('post-commit concept_assessment hook admits valid T0 unassisted exact-mapped attempts and excludes invalid/unmapped/assisted/non-T0 attempts without altering masteryRecords.nextReviewAt', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)

    await t.run(async (ctx) => {
      const preservedNextReviewAt = BASE_UTC_MS + 7 * FSRS7_MS_PER_DAY
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        approveExactMapping: true,
        masteryNextReviewAt: preservedNextReviewAt,
      })

      // 1. Valid T0-backed unassisted pass -> Good(3)
      const validPass = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        suffix: 'hook-pass',
      })
      const passResult = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: validPass.submissionId,
        attemptId: validPass.attemptId,
        assessmentOpportunityId: validPass.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 1_000,
        passed: true,
        validityDigest: VALIDITY_DIGEST,
        timezone: 'UTC',
      })
      expect(passResult.status).toBe('dispatched')
      if (passResult.status === 'dispatched') {
        expect(passResult.reviewClock).toMatchObject({
          status: 'applied',
          mappedGrade: 3,
        })
      }

      // Verify masteryRecords.nextReviewAt is completely untouched!
      const masteryAfterPass = (await ctx.db.get(fixture.masteryRecordId))!
      expect(masteryAfterPass.nextReviewAt).toBe(preservedNextReviewAt)
      expect(masteryAfterPass.state).toBe('independent')

      // Verify learnResponses.hasPhaseEDependencies = true and users.hasReviewClockRecords = true
      const responseRow = (await ctx.db.get(validPass.submissionId))!
      expect(responseRow.hasPhaseEDependencies).toBe(true)

      // 2. Valid T0-backed unassisted fail -> Again(1)
      const validFail = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY,
        passed: false,
        suffix: 'hook-fail',
      })
      const failResult = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: validFail.submissionId,
        attemptId: validFail.attemptId,
        assessmentOpportunityId: validFail.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY + 1_000,
        passed: false,
      })
      expect(failResult.status).toBe('dispatched')
      if (failResult.status === 'dispatched') {
        expect(failResult.reviewClock).toMatchObject({
          status: 'applied',
          mappedGrade: 1,
        })
      }

      // 3. Assisted attempt -> excluded
      const assistedSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 3 * FSRS7_MS_PER_DAY,
        passed: true,
        assistanceState: 'assisted',
        suffix: 'hook-assisted',
      })
      const assistedResult = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: assistedSub.submissionId,
        attemptId: assistedSub.attemptId,
        assessmentOpportunityId: assistedSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 3 * FSRS7_MS_PER_DAY,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 3 * FSRS7_MS_PER_DAY + 1_000,
        passed: true,
      })
      expect(assistedResult).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'assisted_excluded' },
      })

      // 4. Calibration attempt -> excluded
      const calSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY,
        passed: true,
        purposeKind: 'calibration',
        suffix: 'hook-cal',
      })
      const calResult = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: calSub.submissionId,
        attemptId: calSub.attemptId,
        assessmentOpportunityId: calSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY + 1_000,
        passed: true,
      })
      expect(calResult).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'excluded_assessment_kind_calibration' },
      })

      // 5. Missing T0 evidence link -> excluded
      const noT0Sub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 5 * FSRS7_MS_PER_DAY,
        passed: true,
        skipEvidenceLinks: true,
        suffix: 'hook-not0',
      })
      const noT0Result = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: noT0Sub.submissionId,
        attemptId: noT0Sub.attemptId,
        assessmentOpportunityId: noT0Sub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 5 * FSRS7_MS_PER_DAY,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 5 * FSRS7_MS_PER_DAY + 1_000,
        passed: true,
      })
      expect(noT0Result).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'missing_t0_support' },
      })

      // 6. Unmapped objective -> excluded
      const unmappedFixture = await seedConceptAssessmentFixture(ctx, USER_B.tokenIdentifier, {
        approveExactMapping: false,
      })
      const unmappedSub = await unmappedFixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        suffix: 'hook-unmapped',
      })
      const unmappedResult = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_B.tokenIdentifier,
        learningVoidId: unmappedFixture.seeded.scope.learningVoidId,
        blueprintRevisionId: unmappedFixture.seeded.scope.blueprintRevisionId,
        objectiveId: unmappedFixture.objective._id,
        submissionId: unmappedSub.submissionId,
        attemptId: unmappedSub.attemptId,
        assessmentOpportunityId: unmappedSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 1_000,
        passed: true,
      })
      expect(unmappedResult).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'unapproved_concept_mapping' },
      })

      const clocksB = await ctx.db
        .query('learnReviewClocks')
        .withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier))
        .collect()
      expect(clocksB).toHaveLength(0)
    })
  })

  test('Today advisory FSRS lane subordinates strictly to Phase C checks, enrolled Phase C assignments, and retained obligations', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    // Also seed a due self_rated_recall flashcard clock to prove it never leaks into Today concept_assessment advisory lane
    const { asUser, courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Flashcard Self-Rated', definition: 'Must stay out of concept lane' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })

    await t.run(async (ctx) => {
      const cardItem = (await ctx.db
        .query('reviewItems')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .first())!
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: cardItem._id },
        existingClockId: cardItem.reviewClockId,
        originalQuality: 0,
        performedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'today:flashcard:1',
      })
      const fixtureEnrolled = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Enrolled Phase C Concept',
        capabilityOperation: 'Enrolled capability',
        keepPhaseCAssignment: true,
      })
      const fixtureFree = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Advisory Free Concept',
        capabilityOperation: 'Advisory free capability',
        keepPhaseCAssignment: false,
      })

      const subEnrolled = await fixtureEnrolled.createSealedSubmission({
        acceptedAt: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        passed: false,
        suffix: 'today-enrolled',
      })
      const subFree = await fixtureFree.createSealedSubmission({
        acceptedAt: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        passed: false,
        suffix: 'today-free',
      })

      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixtureEnrolled.concept._id,
          capabilityId: fixtureEnrolled.capability._id,
        },
        grade: 1,
        performedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'today:enrolled:1',
        submissionId: subEnrolled.submissionId,
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixtureFree.concept._id,
          capabilityId: fixtureFree.capability._id,
        },
        grade: 1,
        performedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'today:free:1',
        submissionId: subFree.submissionId,
      })

      // 1. When Today has an admitted Phase C check -> entire advisory lane is subordinated
      const subByAdmitted = await readTodayAdvisoryConceptReviewLane(ctx, USER_A.tokenIdentifier, {
        serverNowUtcMs: BASE_UTC_MS,
        hasAdmittedChecks: true,
      })
      expect(subByAdmitted).toEqual({
        status: 'subordinated',
        subordinatedTo: 'phase_c_admitted_check',
        suppressedPhaseCAssignmentCount: 0,
        items: [],
      })

      // 2. When Today has a retained obligation -> entire advisory lane is subordinated
      const subByRetained = await readTodayAdvisoryConceptReviewLane(ctx, USER_A.tokenIdentifier, {
        serverNowUtcMs: BASE_UTC_MS,
        primaryToday: {
          status: 'ready',
          sessionId: fixtureFree.seeded.studySessionId,
          sessionRevision: 1,
          scheduledStartAt: BASE_UTC_MS,
          scheduledEndAt: null,
          timezone: 'UTC',
          placementKind: 'retained_review',
          objective: { id: fixtureFree.objective._id, title: 'Obj', capability: null, estimatedMinutes: 15 },
          mastery: { state: 'independent', nextReviewAt: BASE_UTC_MS - 1_000 },
          content: { id: fixtureFree.seeded.scope.contextPins.sessionContentId, revision: 1, assessmentRubricVersion: null },
          plan: {
            revisionId: fixtureFree.seeded.studyPlanRevisionId,
            recordRevision: 1,
            blueprintRevisionId: fixtureFree.seeded.scope.blueprintRevisionId,
            blueprintRecordRevision: 1,
          },
          nextScheduledAt: BASE_UTC_MS + FSRS7_MS_PER_DAY,
        },
      })
      expect(subByRetained).toEqual({
        status: 'subordinated',
        subordinatedTo: 'retained_obligation',
        suppressedPhaseCAssignmentCount: 0,
        items: [],
      })

      // 3. When no primary Phase C check or retained obligation blocks Today:
      //    enrolled Phase C concept is STILL suppressed, while non-enrolled due concept surfaces as advisoryOnly!
      const advisory = await readTodayAdvisoryConceptReviewLane(ctx, USER_A.tokenIdentifier, {
        serverNowUtcMs: BASE_UTC_MS,
      })
      expect(advisory.status).toBe('advisory')
      expect(advisory.subordinatedTo).toBeNull()
      expect(advisory.suppressedPhaseCAssignmentCount).toBe(1)
      expect(advisory.items).toHaveLength(1)
      expect(advisory.items[0]).toMatchObject({
        conceptId: fixtureFree.concept._id,
        capabilityId: fixtureFree.capability._id,
        conceptLabel: 'Advisory Free Concept',
        advisoryOnly: true,
        grantsMasteryCredit: false,
      })
      expect(advisory.items[0]!.retrievabilityAtNow).toBeGreaterThan(0)
      expect(advisory.items[0]!.retrievabilityAtNow).toBeLessThan(1)
    })

    // End-to-end getToday surfaces advisoryConceptReviews with only the non-enrolled concept clock
    const todayWhenEnabled = await asUser.query(api.learnV2Today.getToday, {})
    expect(todayWhenEnabled).toHaveProperty('advisoryConceptReviews')
    expect(todayWhenEnabled.advisoryConceptReviews).toMatchObject({
      status: 'advisory',
      subordinatedTo: null,
      suppressedPhaseCAssignmentCount: 1,
    })
    expect(todayWhenEnabled.advisoryConceptReviews?.items).toHaveLength(1)
    expect(todayWhenEnabled.advisoryConceptReviews?.items[0]?.conceptLabel).toBe('Advisory Free Concept')
  })

  test('compatible with post-rollback retention retraction and metadata-only personal export withholding digests', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)

    await t.run(async (ctx) => {
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier)
      const sealed = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        suffix: 'ret-export-1',
      })

      const applied = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: BASE_UTC_MS,
        committedAtUtcMs: BASE_UTC_MS + 1_000,
        canonicalEvidenceKey: 'ret-export:secret-key',
        submissionId: sealed.submissionId,
        attemptId: sealed.attemptId,
        validityDigest: VALIDITY_DIGEST,
      })

      // Export projection withholds internal digests/canonical keys
      const policy = (await ctx.db.get(applied.clock.policyId))!
      const exportedPolicy = projectPhaseERow('learnReviewClockPolicies', policy)
      expect(exportedPolicy).not.toHaveProperty('weightsDigest')
      expect(exportedPolicy.policyVersion).toBe(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION)

      const exportedClock = projectPhaseERow('learnReviewClocks', applied.clock)
      expect(exportedClock).not.toHaveProperty('lastCanonicalEvidenceKey')
      expect(exportedClock.stability).toBe(applied.clock.stability)
      expect(exportedClock.stabilityFast).toBe(applied.clock.stabilityFast)
      expect(exportedClock.difficulty).toBe(applied.clock.difficulty)

      const exportedEvent = projectPhaseERow('learnReviewClockEvents', applied.event)
      expect(exportedEvent).not.toHaveProperty('canonicalEvidenceKey')
      expect(exportedEvent).not.toHaveProperty('validityDigest')
      expect(exportedEvent.mappedGrade).toBe(3)

      // Simulate Phase E rollback (all flags OFF): response retention still retracts clock event
      // via users.hasReviewClockRecords + learnResponses.hasPhaseEDependencies!
      enableFsrsClockFlags(false)
      const responseDoc = (await ctx.db.get(sealed.submissionId))!
      expect(responseDoc.hasPhaseEDependencies).toBe(true)

      const didWork = await invalidatePhaseEResponseBatch(
        ctx,
        USER_A.tokenIdentifier,
        sealed.submissionId,
        fixture.seeded.scope.learningVoidId,
        'response_retention_purged',
        BASE_UTC_MS + 5_000,
      )
      expect(didWork).toBe(true)

      const retractedEvent = (await ctx.db.get(applied.event._id))!
      expect(retractedEvent.status).toBe('retracted')
      expect(retractedEvent.retractionReason).toBe('response_retention_purged')

      // Deterministic ledger replay reconciles the clock cleanly after external retention retraction
      const reconciled = await replayClockFromLedgerInTx(ctx, USER_A.tokenIdentifier, {
        clockId: applied.clock._id,
        now: BASE_UTC_MS + 6_000,
      })
      expect(reconciled.status).toBe('retracted')
      expect(reconciled.clock.scheduleStatus).toBe('retracted')
      expect(reconciled.clock.stability).toBeNull()
    })
  })

  test('enforces strict #642 capability-off parity with 0 extra reads and 0 extra writes when fsrsReviewClock is false', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    enableFsrsClockFlags(false)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const { asUser, courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Parity Card', definition: 'Zero Phase E overhead' },
    ])

    // 1. extractFromSection with capability OFF creates zero review-clock docs and omits reviewEngine/dueAtUtcMs
    const extracted = await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })
    expect(extracted).toBe(1)

    // 2. Post-commit dispatchers and Today advisory lane perform ZERO DB reads/writes when capability OFF
    const throwingDb = new Proxy({}, {
      get() {
        throw new Error('Capability-off parity violated: unexpected ctx.db access!')
      },
    })
    const throwingCtx = { db: throwingDb, scheduler: throwingDb } as unknown as MutationCtx

    const postCommitMastery = await dispatchPhaseEMasteryAttemptPostCommit(throwingCtx, {
      userId: USER_A.tokenIdentifier,
      learningVoidId: 'void-id' as Id<'learningVoids'>,
      blueprintRevisionId: 'bp-id' as Id<'learnBlueprintRevisions'>,
      objectiveId: 'obj-id' as Id<'learnObjectives'>,
      attemptId: 'att-id' as Id<'masteryAttempts'>,
      acceptedAtUtcMs: BASE_UTC_MS,
      scoreCommittedAtUtcMs: BASE_UTC_MS,
      passed: true,
    })
    expect(postCommitMastery).toEqual({ status: 'disabled', dispatched: false })

    const postCommitReview = await dispatchPhaseEReviewItemPostCommit(throwingCtx, {
      userId: USER_A.tokenIdentifier,
      reviewItemId: 'ri-id' as Id<'reviewItems'>,
      quality: 4,
      reviewedAtUtcMs: BASE_UTC_MS,
    })
    expect(postCommitReview).toEqual({ status: 'disabled', dispatched: false })

    const advisoryOff = await readTodayAdvisoryConceptReviewLane(throwingCtx, USER_A.tokenIdentifier, {
      serverNowUtcMs: BASE_UTC_MS,
    })
    expect(advisoryOff).toEqual({
      status: 'empty',
      subordinatedTo: null,
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    })

    // 3. getToday omits advisoryConceptReviews when capability OFF
    const today = await asUser.query(api.learnV2Today.getToday, {})
    expect(today).not.toHaveProperty('advisoryConceptReviews')

    // 4. reviewItems due queries & submitReview leave all review-clock tables completely empty
    vi.setSystemTime(BASE_UTC_MS + FSRS7_MS_PER_DAY)
    const due = await asUser.query(api.reviewItems.listDueForUser, {})
    expect(due).toHaveLength(1)
    await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: due[0]!._id,
      quality: 4,
    })

    await t.run(async (ctx) => {
      const [policies, clocks, events] = await Promise.all([
        ctx.db.query('learnReviewClockPolicies').collect(),
        ctx.db.query('learnReviewClocks').collect(),
        ctx.db.query('learnReviewClockEvents').collect(),
      ])
      expect(policies).toHaveLength(0)
      expect(clocks).toHaveLength(0)
      expect(events).toHaveLength(0)

      const user = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .unique()
      expect(user?.hasReviewClockRecords).toBeUndefined()
    })
  })

  test('regression: many same-day/overdue FSRS-7 items cannot crowd out due legacy SM-2 items in mixed due lists', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const { asUser, courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Seed', definition: 'Seed' },
    ])

    await t.run(async (ctx) => {
      // Insert 210 FSRS-7 items with nextReviewDate BEFORE today, whose dueAtUtcMs is in the future (not due yet)
      // plus 210 pilot-scoped FSRS-7 items whose dueAtUtcMs IS in the past (must be excluded before .take(limit))
      for (let i = 0; i < 210; i++) {
        await ctx.db.insert('reviewItems', {
          userId: USER_A.tokenIdentifier,
          courseId,
          sectionId,
          prompt: `Not-Yet-Due FSRS ${i}`,
          answer: 'F',
          easeFactor: 2.5,
          interval: 1,
          repetitions: 1,
          nextReviewDate: '2026-05-01',
          reviewEngine: 'fsrs7',
          dueAtUtcMs: BASE_UTC_MS + 3_600_000 + i,
          flagged: false,
          createdAt: BASE_UTC_MS - 100_000 + i,
        })
        await ctx.db.insert('reviewItems', {
          userId: USER_A.tokenIdentifier,
          pilotScoped: true,
          courseId,
          sectionId,
          prompt: `Pilot FSRS ${i}`,
          answer: 'P',
          easeFactor: 2.5,
          interval: 1,
          repetitions: 1,
          nextReviewDate: '2026-05-01',
          reviewEngine: 'fsrs7',
          dueAtUtcMs: BASE_UTC_MS - 10_000 - i,
          flagged: false,
          createdAt: BASE_UTC_MS - 100_000 + i,
        })
      }

      // Insert 1 ordinary due legacy SM-2 item (nextReviewDate === today) and 1 ordinary due FSRS-7 item
      await ctx.db.insert('reviewItems', {
        userId: USER_A.tokenIdentifier,
        courseId,
        sectionId,
        prompt: 'Surviving Legacy SM-2 Item',
        answer: 'L',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-06-01',
        flagged: false,
        createdAt: BASE_UTC_MS - 500,
      })
      await ctx.db.insert('reviewItems', {
        userId: USER_A.tokenIdentifier,
        courseId,
        sectionId,
        prompt: 'Surviving Ordinary FSRS Item',
        answer: 'O',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-06-02',
        reviewEngine: 'fsrs7',
        dueAtUtcMs: BASE_UTC_MS - 100,
        flagged: false,
        createdAt: BASE_UTC_MS - 400,
      })
    })

    const due = await asUser.query(api.reviewItems.listDueForUser, {})
    expect(due.map(item => item.prompt)).toEqual([
      'Surviving Legacy SM-2 Item',
      'Surviving Ordinary FSRS Item',
    ])
  })

  test('regression: submitReview handles stale duplicate idempotencyKey after newer review and after retraction/reset without overwriting or crashing', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const { asUser, courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Dedup Card', definition: 'Stale retry card' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })

    const [item] = await asUser.query(api.reviewItems.listBySection, { sectionId })
    expect(item).toBeDefined()

    // Submit review 1 with key-1
    vi.setSystemTime(BASE_UTC_MS + FSRS7_MS_PER_DAY)
    await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: item!._id,
      quality: 4,
      idempotencyKey: 'key-1',
    })

    // Submit review 2 with key-2 (overwrites item.lastReviewIdempotencyKey)
    vi.setSystemTime(BASE_UTC_MS + 3 * FSRS7_MS_PER_DAY)
    const rev2 = await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: item!._id,
      quality: 5,
      idempotencyKey: 'key-2',
    })
    const afterRev2 = await t.run(async ctx => (await ctx.db.get(item!._id))!)

    // Replay stale key-1 after key-2: must return current item state without overwriting or re-running streak
    vi.setSystemTime(BASE_UTC_MS + 5 * FSRS7_MS_PER_DAY)
    const staleAfterRev2 = await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: item!._id,
      quality: 0,
      idempotencyKey: 'key-1',
    })
    expect(staleAfterRev2).toEqual(rev2)
    const afterStale1 = await t.run(async ctx => (await ctx.db.get(item!._id))!)
    expect(afterStale1.dueAtUtcMs).toBe(afterRev2.dueAtUtcMs)
    expect(afterStale1.lastReviewIdempotencyKey).toBe('key-2')
    expect(afterStale1.lastReviewQuality).toBe(5)

    // Retract event 2 so the self_rated_recall clock resets to reset_boundary (dueAtUtcMs === null)
    await t.run(async (ctx) => {
      const events = await ctx.db
        .query('learnReviewClockEvents')
        .withIndex('by_userId_and_clockId_and_sequence', q =>
          q.eq('userId', USER_A.tokenIdentifier).eq('clockId', afterRev2.reviewClockId!),
        )
        .collect()
      const lastEvent = events[events.length - 1]!
      await retractReviewClockEventInTx(ctx, USER_A.tokenIdentifier, {
        eventId: lastEvent._id,
        reason: 'reset_test',
        now: BASE_UTC_MS + 6 * FSRS7_MS_PER_DAY,
      })
    })

    // Replay stale key-1 when clock.dueAtUtcMs === null: must NOT crash and must return safely
    const staleAfterReset = await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: item!._id,
      quality: 4,
      idempotencyKey: 'key-1',
    })
    expect(staleAfterReset).toEqual({
      easeFactor: afterRev2.easeFactor,
      interval: afterRev2.interval,
      repetitions: afterRev2.repetitions,
      nextReviewDate: afterRev2.nextReviewDate,
    })
  })

  test('regression: post-commit concept_assessment hook isolates CLOCK_SUSPENDED and enforces strict T0 link/snapshot and response availability checks', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)

    await t.run(async (ctx) => {
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier)

      // 1. Invalidated response / unavailable response evidence -> excluded
      const invalidatedResp = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        suffix: 't0-inv-resp',
      })
      await ctx.db.patch(invalidatedResp.submissionId, { invalidatedAt: BASE_UTC_MS + 10 })
      const invRespRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: invalidatedResp.submissionId,
        attemptId: invalidatedResp.attemptId,
        assessmentOpportunityId: invalidatedResp.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 100,
        passed: true,
      })
      expect(invRespRes).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'case_not_clean' },
      })

      // 2. Submission with one valid snapshot link AND one invalidated/prohibited link -> excluded (ALL links must be valid)
      const mixedLinkSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 1_000,
        passed: true,
        suffix: 't0-mixed-link',
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...fixture.seeded.base,
        evidenceStatus: 'evidence_unavailable',
        learningVoidId: fixture.seeded.scope.learningVoidId,
        submissionId: mixedLinkSub.submissionId,
        aggregate: { learningVoidId: fixture.seeded.scope.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: fixture.seeded.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash',
        },
      })
      const mixedLinkRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: mixedLinkSub.submissionId,
        attemptId: mixedLinkSub.attemptId,
        assessmentOpportunityId: mixedLinkSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 1_000,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 1_500,
        passed: true,
      })
      expect(mixedLinkRes).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'missing_t0_support' },
      })

      // 3. Snapshot revision drift -> excluded
      const revDriftSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 2_000,
        passed: true,
        suffix: 't0-rev-drift',
      })
      await ctx.db.patch(fixture.seeded.sourceSnapshotId, { recordRevision: 2 })
      const revDriftRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: revDriftSub.submissionId,
        attemptId: revDriftSub.attemptId,
        assessmentOpportunityId: revDriftSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 2_000,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 2_500,
        passed: true,
      })
      expect(revDriftRes).toMatchObject({
        status: 'dispatched',
        reviewClock: { status: 'excluded', reasonCode: 'missing_t0_support' },
      })
      await ctx.db.patch(fixture.seeded.sourceSnapshotId, { recordRevision: 1 })

      // 4. Create valid clock, suspend it, then dispatch another valid mastery attempt:
      //    must return { status: 'excluded', reasonCode: 'clock_suspended' } instead of throwing!
      const okSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 3_000,
        passed: true,
        suffix: 'susp-ok',
      })
      const okRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: okSub.submissionId,
        attemptId: okSub.attemptId,
        assessmentOpportunityId: okSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 3_000,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 3_500,
        passed: true,
      })
      expect(okRes.status).toBe('dispatched')
      if (okRes.status !== 'dispatched' || !okRes.reviewClock || okRes.reviewClock.status === 'excluded') {
        throw new Error('Expected initial clock event to apply')
      }
      await ctx.db.patch(okRes.reviewClock.clockId, { scheduleStatus: 'suspended' })

      const subWhileSuspended = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + FSRS7_MS_PER_DAY,
        passed: true,
        suffix: 'susp-next',
      })
      const suspendedRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: subWhileSuspended.submissionId,
        attemptId: subWhileSuspended.attemptId,
        assessmentOpportunityId: subWhileSuspended.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + FSRS7_MS_PER_DAY,
        scoreCommittedAtUtcMs: BASE_UTC_MS + FSRS7_MS_PER_DAY + 500,
        passed: true,
      })
      expect(suspendedRes).toEqual({
        status: 'dispatched',
        dispatched: true,
        reviewClock: { status: 'excluded', reasonCode: 'clock_suspended' },
      })
    })
  })

  test('regression: Today advisory lane fails closed on mapping/assignment truncation, reports retained_obligation subordination, and scans bounded candidate window', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)

    await t.run(async (ctx) => {
      // 1. All due clocks suppressed solely by retained obligations -> subordinatedTo: 'retained_obligation'
      const retainedFixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Retained Obligation Concept',
        capabilityOperation: 'Retained op',
        masteryState: 'needs_review',
      })
      const retSub = await retainedFixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        passed: false,
        suffix: 'ret-only-1',
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: retainedFixture.concept._id,
          capabilityId: retainedFixture.capability._id,
        },
        grade: 1,
        performedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'ret-only:1',
        submissionId: retSub.submissionId,
      })

      const retainedOnlyLane = await readTodayAdvisoryConceptReviewLane(ctx, USER_A.tokenIdentifier, {
        serverNowUtcMs: BASE_UTC_MS,
      })
      expect(retainedOnlyLane).toEqual({
        status: 'subordinated',
        subordinatedTo: 'retained_obligation',
        suppressedPhaseCAssignmentCount: 0,
        items: [],
      })

      // 2. Add a second due eligible concept with limit=1: bounded candidate window still surfaces the eligible concept
      //    even though the earlier due clock was suppressed!
      const eligibleFixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Eligible Later Concept',
        capabilityOperation: 'Eligible op',
        masteryState: 'independent',
      })
      const eligSub = await eligibleFixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS - 5 * FSRS7_MS_PER_DAY,
        passed: false,
        suffix: 'elig-window-1',
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: eligibleFixture.concept._id,
          capabilityId: eligibleFixture.capability._id,
        },
        grade: 1,
        performedAtUtcMs: BASE_UTC_MS - 5 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS - 5 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'elig-window:1',
        submissionId: eligSub.submissionId,
      })

      const windowedLane = await readTodayAdvisoryConceptReviewLane(ctx, USER_A.tokenIdentifier, {
        serverNowUtcMs: BASE_UTC_MS,
        limit: 1,
      })
      expect(windowedLane.status).toBe('advisory')
      expect(windowedLane.items).toHaveLength(1)
      expect(windowedLane.items[0]!.conceptLabel).toBe('Eligible Later Concept')

      // 3. Fail closed when mappings for a concept exceed ADVISORY_MAPPINGS_PER_CLOCK_LIMIT (16)
      const existingMapping = (await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
          q
            .eq('userId', USER_A.tokenIdentifier)
            .eq('conceptId', eligibleFixture.concept._id)
            .eq('capabilityId', eligibleFixture.capability._id)
            .eq('state', 'approved'),
        )
        .first())!
      for (let i = 0; i < 16; i++) {
        await ctx.db.insert('learnConceptMappings', {
          userId: USER_A.tokenIdentifier,
          policyVersion: 'learn.concept-mapping.v1',
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:extra-${i}`,
          subjectRevision: 1,
          subjectDigest: SUBJECT_DIGEST,
          learningVoidId: eligibleFixture.seeded.scope.learningVoidId,
          blueprintRevisionId: eligibleFixture.seeded.scope.blueprintRevisionId,
          objectiveId: eligibleFixture.objective._id,
          conceptId: eligibleFixture.concept._id,
          conceptRevision: 1,
          capabilityId: eligibleFixture.capability._id,
          capabilityDemandDigest: eligibleFixture.capability.demandDigest,
          relation: 'exact',
          state: 'approved',
          authority: existingMapping.authority,
          mappingRevision: 1,
          mappingEpoch: 1,
          coveredCriterionKeys: ['boundary'],
          lastEventSequence: 1,
          createdAt: BASE_UTC_MS,
          updatedAt: BASE_UTC_MS,
        })
      }

      const truncatedLane = await readTodayAdvisoryConceptReviewLane(ctx, USER_A.tokenIdentifier, {
        serverNowUtcMs: BASE_UTC_MS,
      })
      expect(truncatedLane.status).toBe('subordinated')
      expect(truncatedLane.subordinatedTo).toBe('phase_c_check')
      expect(truncatedLane.suppressedPhaseCAssignmentCount).toBe(1)
      expect(truncatedLane.items).toHaveLength(0)
    })
  })

  test('regression: existing clock policyId drift throws POLICY_MISMATCH and replay/retraction preserves suspended status', async () => {
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier)
      const s1 = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        suffix: 'pol-1',
      })
      const s2 = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY,
        passed: true,
        suffix: 'pol-2',
      })

      const applied1 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: BASE_UTC_MS,
        committedAtUtcMs: BASE_UTC_MS,
        canonicalEvidenceKey: 'pol:1',
        submissionId: s1.submissionId,
      })
      const applied2 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'pol:2',
        submissionId: s2.submissionId,
      })

      // Suspend clock, then retract event 2 -> replay must preserve scheduleStatus: 'suspended'!
      await ctx.db.patch(applied2.clock._id, { scheduleStatus: 'suspended' })
      const retractedWhileSuspended = await retractReviewClockEventInTx(ctx, USER_A.tokenIdentifier, {
        eventId: applied2.event._id,
        reason: 'integrity_check',
        now: BASE_UTC_MS + 3 * FSRS7_MS_PER_DAY,
      })
      expect(retractedWhileSuspended.clock.scheduleStatus).toBe('suspended')
      expect(retractedWhileSuspended.clock.reps).toBe(1)

      // Unsuspend and point clock.policyId at a different policy doc -> apply must throw POLICY_MISMATCH!
      const foreignPolicyId = await ctx.db.insert('learnReviewClockPolicies', {
        userId: USER_A.tokenIdentifier,
        policyKey: 'fsrs7:drifted',
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        libraryPin: LEARN_REVIEW_CLOCK_LIBRARY_PIN,
        algorithm: 'FSRS-7',
        weightsVersion: 'fsrs7.drifted.v1',
        weights: [...FSRS7_DEFAULT_WEIGHTS],
        weightsDigest: `sha256:${'f'.repeat(64)}`,
        ratingAdapterVersion: 'fsrs7.rating.v1',
        timePolicyVersion: 'fsrs7.time.v1',
        desiredRetention: 0.9,
        maximumInterval: 36500,
        enableFuzz: false,
        fractionalDays: true,
        enableShortTerm: false,
        learningSteps: [],
        relearningSteps: [],
        graduatingInterval: 1,
        allowModelOverride: true,
        createdAt: BASE_UTC_MS,
      })
      await ctx.db.patch(applied1.clock._id, {
        scheduleStatus: 'scheduled',
        policyId: foreignPolicyId,
      })

      const s3 = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY,
        passed: true,
        suffix: 'pol-3',
      })
      await expect(applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'pol:3',
        submissionId: s3.submissionId,
      })).rejects.toMatchObject({ code: 'POLICY_MISMATCH' })
    })
  })

  test('regression: independent_application derives case novelty and repeated-case exclusion from assistanceSnapshot.priorExposure', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)

    await t.run(async (ctx) => {
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier)

      // 1. priorExposure: 'known' -> repeated_case_excluded
      const knownSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS,
        passed: true,
        purposeKind: 'independent_application',
        suffix: 'prior-known',
      })
      const knownResp = (await ctx.db.get(knownSub.submissionId))!
      if (!('assistanceSnapshot' in knownResp)) throw new Error('Expected assessment response')
      await ctx.db.patch(knownSub.submissionId, {
        assistanceSnapshot: { ...knownResp.assistanceSnapshot, priorExposure: 'known' },
      })
      const knownRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: knownSub.submissionId,
        attemptId: knownSub.attemptId,
        assessmentOpportunityId: knownSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 500,
        passed: true,
      })
      expect(knownRes).toEqual({
        status: 'dispatched',
        dispatched: true,
        reviewClock: { status: 'excluded', reasonCode: 'repeated_case_excluded' },
      })

      // 2. priorExposure: 'unknown' -> case_novelty_unknown
      const unknownSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 1_000,
        passed: true,
        purposeKind: 'independent_application',
        suffix: 'prior-unknown',
      })
      const unknownResp = (await ctx.db.get(unknownSub.submissionId))!
      if (!('assistanceSnapshot' in unknownResp)) throw new Error('Expected assessment response')
      await ctx.db.patch(unknownSub.submissionId, {
        assistanceSnapshot: { ...unknownResp.assistanceSnapshot, priorExposure: 'unknown' },
      })
      const unknownRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: unknownSub.submissionId,
        attemptId: unknownSub.attemptId,
        assessmentOpportunityId: unknownSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 1_000,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 1_500,
        passed: true,
      })
      expect(unknownRes).toEqual({
        status: 'dispatched',
        dispatched: true,
        reviewClock: { status: 'excluded', reasonCode: 'case_novelty_unknown' },
      })

      // 3. priorExposure: 'prospectively_unexposed' -> admitted cleanly
      const cleanSub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS + 2_000,
        passed: true,
        purposeKind: 'independent_application',
        suffix: 'prior-clean',
      })
      const cleanRes = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: fixture.objective._id,
        submissionId: cleanSub.submissionId,
        attemptId: cleanSub.attemptId,
        assessmentOpportunityId: cleanSub.opportunityId,
        acceptedAtUtcMs: BASE_UTC_MS + 2_000,
        scoreCommittedAtUtcMs: BASE_UTC_MS + 2_500,
        passed: true,
      })
      expect(cleanRes).toMatchObject({
        status: 'dispatched',
        dispatched: true,
        reviewClock: { status: 'applied', mappedGrade: 3 },
      })
    })
  })

  test('regression: review_item_submitted shares canonical evidence key and isolates CLOCK_SUSPENDED', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const { asUser, courseId, sectionId } = await seedCourseSectionWithCards(t, [
      { term: 'Shared Key Card', definition: 'Post-commit dedup and suspend check' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId,
      sectionId,
    })

    const [item] = await asUser.query(api.reviewItems.listBySection, { sectionId })
    vi.setSystemTime(BASE_UTC_MS + FSRS7_MS_PER_DAY)
    await asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: item!._id,
      quality: 4,
      idempotencyKey: 'shared-idem-1',
    })

    await t.run(async (ctx) => {
      const updated = (await ctx.db.get(item!._id))!
      // Dispatching review_item_submitted with the same idempotencyKey deduplicates cleanly (no second event)
      const dedupRes = await dispatchPhaseEReviewItemPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        reviewItemId: item!._id,
        quality: 4,
        reviewedAtUtcMs: BASE_UTC_MS + FSRS7_MS_PER_DAY,
        idempotencyKey: 'shared-idem-1',
      })
      expect(dedupRes).toEqual({ status: 'dispatched', dispatched: true })

      const eventsAfterDedup = await ctx.db
        .query('learnReviewClockEvents')
        .withIndex('by_userId_and_clockId_and_sequence', q =>
          q.eq('userId', USER_A.tokenIdentifier).eq('clockId', updated.reviewClockId!),
        )
        .collect()
      expect(eventsAfterDedup).toHaveLength(1)

      // Suspend clock: review_item_submitted must isolate CLOCK_SUSPENDED cleanly instead of throwing
      await ctx.db.patch(updated.reviewClockId!, { scheduleStatus: 'suspended' })
      const suspendedRes = await dispatchPhaseEReviewItemPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        reviewItemId: item!._id,
        quality: 5,
        reviewedAtUtcMs: BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY,
        idempotencyKey: 'shared-idem-2',
      })
      expect(suspendedRes).toEqual({
        status: 'dispatched',
        dispatched: true,
        reviewClock: { status: 'excluded', reasonCode: 'clock_suspended' },
      })
    })
  })

  test('regression: forward applyReviewClockEvidenceInTx detects external retention retraction and replays without retracted event', async () => {
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const fixtureA = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Externally Retracted Clock',
        capabilityOperation: 'External retraction op',
      })
      const fixtureRef = await seedConceptAssessmentFixture(ctx, USER_B.tokenIdentifier, {
        conceptLabel: 'Clean Reference Clock',
        capabilityOperation: 'Clean reference op',
      })

      const t1 = BASE_UTC_MS
      const t2 = BASE_UTC_MS + 4 * FSRS7_MS_PER_DAY

      const a1 = await fixtureA.createSealedSubmission({ acceptedAt: t1, passed: false, suffix: 'ext-a1' })
      const a2 = await fixtureA.createSealedSubmission({ acceptedAt: t2, passed: true, suffix: 'ext-a2' })
      const b2 = await fixtureRef.createSealedSubmission({ acceptedAt: t2, passed: true, suffix: 'ext-b2' })

      // Apply event 1 (fail at t1) on clock A
      const appliedA1 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixtureA.concept._id,
          capabilityId: fixtureA.capability._id,
        },
        grade: 1,
        performedAtUtcMs: t1,
        committedAtUtcMs: t1 + 500,
        canonicalEvidenceKey: 'ext:1',
        submissionId: a1.submissionId,
      })

      // Simulate external retention retraction (like learnPhaseERetention.ts): patches ONLY the event doc,
      // leaving learnReviewClocks projection stale!
      await ctx.db.patch(appliedA1.event._id, {
        status: 'retracted',
        retractedAtUtcMs: t1 + 1_000,
        retractionReason: 'external_response_purge',
      })

      // Now a subsequent in-order event arrives at t2 > t1 on clock A -> MUST detect the external retraction,
      // replay deterministically without a1, and match a fresh single-event clock B with ONLY (t2: pass)!
      const appliedA2 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixtureA.concept._id,
          capabilityId: fixtureA.capability._id,
        },
        grade: 3,
        performedAtUtcMs: t2,
        committedAtUtcMs: t2 + 500,
        canonicalEvidenceKey: 'ext:2',
        submissionId: a2.submissionId,
      })

      const refB2 = await applyReviewClockEvidenceInTx(ctx, USER_B.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixtureRef.concept._id,
          capabilityId: fixtureRef.capability._id,
        },
        grade: 3,
        performedAtUtcMs: t2,
        committedAtUtcMs: t2 + 500,
        canonicalEvidenceKey: 'ref:2',
        submissionId: b2.submissionId,
      })

      expect(appliedA2.replayed).toBe(true)
      expect(appliedA2.clock.reps).toBe(1)
      expect(appliedA2.clock.lapses).toBe(0)
      expect(appliedA2.clock.stability).toBe(refB2.clock.stability)
      expect(appliedA2.clock.stabilityFast).toBe(refB2.clock.stabilityFast)
      expect(appliedA2.clock.difficulty).toBe(refB2.clock.difficulty)
      expect(appliedA2.clock.dueAtUtcMs).toBe(refB2.clock.dueAtUtcMs)
    })
  })

  test('regression: getToday runs checkPointers before advisory lane and subordinates advisory reviews when checkPointers is non-empty or incomplete', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    await t.run(async (ctx) => {
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Subordinated By CheckPointers Concept',
        capabilityOperation: 'CheckPointers subordination op',
        keepPhaseCAssignment: true,
      })
      // Keep the study session completed so primaryToday has no ready session.
      await ctx.db.patch(fixture.seeded.studySessionId, { status: 'completed' })

      // Create an un-enrolled second objective & concept so subordination must come from checkPointers,
      // not from enrolled Phase C assignment suppression.
      const separateObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        order: 1,
        title: 'Separate concept objective without assignment',
      })
      const createdSeparate = await createOrUpdateConceptInTx(ctx, USER_A.tokenIdentifier, {
        mode: 'create',
        label: 'CheckPointers Unenrolled Concept',
        canonicalDefinition: 'Concept due for review with no enrolled Phase C assignment.',
        disambiguators: ['Unenrolled checkPointers test concept'],
        inclusions: ['Direct subordination checks'],
        exclusions: ['Enrolled assignment suppression'],
        initialCapability: {
          operation: 'Unenrolled op',
          coverageSummary: 'Exercises checkPointers subordination.',
          depth: 'foundational',
          assumptionsContext: 'No enrolled Phase C assignment on this objective',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          responseRequirement: 'short_text',
          assessmentContractVersion: 'learn-v2.assessment.v2',
          criterionKeys: ['boundary', 'equation'],
        },
        now: BASE_UTC_MS - 12 * FSRS7_MS_PER_DAY,
      })
      await approveConceptMappingInTx(ctx, USER_A.tokenIdentifier, {
        mode: 'direct',
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${separateObjectiveId}`,
        subjectRevision: 1,
        subjectDigest: SUBJECT_DIGEST,
        learningVoidId: fixture.seeded.scope.learningVoidId,
        blueprintRevisionId: fixture.seeded.scope.blueprintRevisionId,
        objectiveId: separateObjectiveId,
        conceptId: createdSeparate.conceptId,
        capabilityId: createdSeparate.capabilityId!,
        relation: 'exact',
        coveredCriterionKeys: ['boundary', 'equation'],
        equivalenceBasis: 'exact_rubric_match',
        idempotencyKey: `approve-separate-${separateObjectiveId}`,
        now: BASE_UTC_MS - 11 * FSRS7_MS_PER_DAY,
      })

      const sub = await fixture.createSealedSubmission({
        acceptedAt: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        passed: false,
        suffix: 'chk-ptr-sub',
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: createdSeparate.conceptId,
          capabilityId: createdSeparate.capabilityId!,
        },
        grade: 1,
        performedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        committedAtUtcMs: BASE_UTC_MS - 10 * FSRS7_MS_PER_DAY,
        canonicalEvidenceKey: 'chk-ptr:1',
        submissionId: sub.submissionId,
      })

      // Enable saved check pointer surface on the owner and attach a saved canvas check pointer
      const user = (await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .unique())!
      await ctx.db.patch(user._id, {
        learnTodayCheckSurfaceVersion: 'learn-v2.today-check-surface.v1',
      })
      await ctx.db.patch(fixture.seeded.rows.learnMeasurementAssignments, {
        flow: 'v2_canvas',
        entryPoint: 'today',
      })

      const canvasContextPins = {
        ...fixture.seeded.scope.contextPins,
        canvas: {
          threadId: fixture.seeded.threadId,
          threadRevision: 1,
          activityId: fixture.seeded.activityId,
          activityRevision: 1,
          planVersion: 'learn-adaptive.activity-plan.v1',
          replayVersion: 'learn-adaptive.replay.v1',
          rendererVersion: 'learn-adaptive.renderer.v1',
          evaluationVersion: 'learn-adaptive.evaluation.v1',
          pilotConfigurationVersion: 'pilot.v1',
        },
      }
      const existingResponse = (await ctx.db.get(fixture.seeded.rows.learnResponses))!
      if (!('assessmentOpportunityId' in existingResponse)) {
        throw new Error('Expected assessment response in fixture')
      }
      const {
        _id: _respId,
        _creationTime: _respCreationTime,
        baselineEpoch: _legacyBaselineEpoch,
        ...restResponse
      } = existingResponse as typeof existingResponse & { baselineEpoch?: string }
      await ctx.db.replace(fixture.seeded.rows.learnResponses, {
        ...restResponse,
        responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
        measurementContext: {
          status: 'admitted',
          assignmentId: fixture.seeded.rows.learnMeasurementAssignments,
          baselineEpoch: 'fixture-epoch',
        },
        flow: 'canvas',
        acceptedAt: BASE_UTC_MS - 1_000,
        contextPins: canvasContextPins,
      })
      const savedOpp = (await ctx.db.get(fixture.seeded.rows.learnAssessmentOpportunities))!
      await ctx.db.patch(savedOpp._id, {
        phase: 'scored_pass',
        contextPins: canvasContextPins,
      })
      await ctx.db.patch(fixture.seeded.threadId, {
        authorityKind: 'v2_mission',
        learningVoidId: fixture.seeded.scope.learningVoidId,
      })
    })

    const asUser = t.withIdentity(USER_A)
    // 1. Saved check pointers branch (LEARN_MEASUREMENT_CAPABILITIES.responses === false)
    const savedBranchToday = await asUser.query(api.learnV2Today.getToday, {})
    expect(savedBranchToday).toHaveProperty('checkPointers')
    const savedCheckPointers = 'checkPointers' in savedBranchToday ? savedBranchToday.checkPointers : undefined
    expect(savedCheckPointers).toBeDefined()
    expect(savedCheckPointers!.checks.length > 0 || !savedCheckPointers!.isDone).toBe(true)
    expect(savedBranchToday.advisoryConceptReviews).toEqual({
      status: 'subordinated',
      subordinatedTo: 'phase_c_admitted_check',
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    })

    // 2. Active measurement responses branch (LEARN_MEASUREMENT_CAPABILITIES.responses === true):
    // checkPointers runs BEFORE readTodayAdvisoryConceptReviewLane so advisory reads never starve checkPointers.
    phaseEFlags.measurementResponses = true
    const activeBranchToday = await asUser.query(api.learnV2Today.getToday, {})
    expect(activeBranchToday).toHaveProperty('checkPointers')
    const activeCheckPointers = 'checkPointers' in activeBranchToday ? activeBranchToday.checkPointers : undefined
    expect(activeCheckPointers).toBeDefined()
    expect(activeCheckPointers!.checks.length > 0 || !activeCheckPointers!.isDone).toBe(true)
    expect(activeBranchToday.advisoryConceptReviews).toEqual({
      status: 'subordinated',
      subordinatedTo: 'phase_c_admitted_check',
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    })
  })

  test('regression: monotonic lastReplayedAtUtcMs watermark preserves same-ms post-retraction self_rated_recall reviews and avoids spurious concept_assessment replay', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    // Part A: self_rated_recall external retraction at T followed by a same-ms review at T
    // and a later review at T_next must preserve the post-retraction review (reps === 2).
    const env = await seedCourseSectionWithCards(t, [
      { term: 'Watermark Card', definition: 'Same-ms retraction preservation' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId: env.courseId,
      sectionId: env.sectionId,
    })

    await t.run(async (ctx) => {
      const reviewItems = await ctx.db
        .query('reviewItems')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .collect()
      const item = reviewItems[0]!
      const t0 = BASE_UTC_MS
      const t1 = BASE_UTC_MS + 1 * FSRS7_MS_PER_DAY
      const tRetract = BASE_UTC_MS + 2 * FSRS7_MS_PER_DAY
      const tNext = BASE_UTC_MS + 5 * FSRS7_MS_PER_DAY

      const ev1 = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: item._id },
        originalQuality: 4,
        performedAtUtcMs: t0,
        committedAtUtcMs: t0,
        canonicalEvidenceKey: 'wm-recall:1',
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: item._id },
        originalQuality: 4,
        performedAtUtcMs: t1,
        committedAtUtcMs: t1,
        canonicalEvidenceKey: 'wm-recall:2',
      })

      // Simulate external retraction at tRetract (without directly calling replayClockFromLedgerInTx).
      await ctx.db.patch(ev1.event._id, {
        status: 'retracted',
        retractedAtUtcMs: tRetract,
        retractionReason: 'external_retention_purge',
      })

      // Same-ms post-retraction review at tRetract reconciles the retraction once (reset_boundary,
      // setting lastReplayedAtUtcMs = tRetract) and then records the new review (reps === 1).
      const afterSameMs = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: item._id },
        originalQuality: 4,
        performedAtUtcMs: tRetract,
        committedAtUtcMs: tRetract,
        canonicalEvidenceKey: 'wm-recall:3',
      })
      expect(afterSameMs.status).toBe('applied')
      expect(afterSameMs.clock.reps).toBe(1)
      expect(afterSameMs.clock.resetEpoch).toBe(1)
      expect(afterSameMs.clock.lastReplayedAtUtcMs).toBe(tRetract)

      // Subsequent review at tNext must NOT re-trigger reset_boundary: valid review #3 is preserved!
      const afterNext = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'self_rated_recall',
        target: { targetKind: 'review_item', reviewItemId: item._id },
        originalQuality: 4,
        performedAtUtcMs: tNext,
        committedAtUtcMs: tNext,
        canonicalEvidenceKey: 'wm-recall:4',
      })
      expect(afterNext.status).toBe('applied')
      expect(afterNext.replayed).toBe(false)
      expect(afterNext.clock.reps).toBe(2)
      expect(afterNext.clock.resetEpoch).toBe(1)
      expect(afterNext.clock.lastReplayedAtUtcMs).toBe(tRetract)
    })

    // Part B: normal retractReviewClockEventInTx followed by a forward concept_assessment
    // must advance forward without spurious replay (replayed === false).
    await t.run(async (ctx) => {
      const fixture = await seedConceptAssessmentFixture(ctx, USER_A.tokenIdentifier, {
        conceptLabel: 'Watermark Concept',
        capabilityOperation: 'Watermark non-spurious replay',
      })
      const t1 = BASE_UTC_MS + 10 * FSRS7_MS_PER_DAY
      const t2 = BASE_UTC_MS + 12 * FSRS7_MS_PER_DAY
      const tRetract = BASE_UTC_MS + 13 * FSRS7_MS_PER_DAY
      const t3 = BASE_UTC_MS + 16 * FSRS7_MS_PER_DAY

      const sub1 = await fixture.createSealedSubmission({ acceptedAt: t1, passed: true, suffix: 'wm-c1' })
      const sub2 = await fixture.createSealedSubmission({ acceptedAt: t2, passed: true, suffix: 'wm-c2' })
      const sub3 = await fixture.createSealedSubmission({ acceptedAt: t3, passed: true, suffix: 'wm-c3' })

      const first = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: t1,
        committedAtUtcMs: t1,
        canonicalEvidenceKey: 'wm-concept:1',
        submissionId: sub1.submissionId,
      })
      await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: t2,
        committedAtUtcMs: t2,
        canonicalEvidenceKey: 'wm-concept:2',
        submissionId: sub2.submissionId,
      })

      const retracted = await retractReviewClockEventInTx(ctx, USER_A.tokenIdentifier, {
        eventId: first.event._id,
        reason: 'integrity_retraction',
        now: tRetract,
      })
      expect(retracted.clock.reps).toBe(1)
      expect(retracted.clock.lastReplayedAtUtcMs).toBe(tRetract)

      const forward = await applyReviewClockEvidenceInTx(ctx, USER_A.tokenIdentifier, {
        evidenceKind: 'concept_assessment',
        target: {
          targetKind: 'concept_capability',
          conceptId: fixture.concept._id,
          capabilityId: fixture.capability._id,
        },
        grade: 3,
        performedAtUtcMs: t3,
        committedAtUtcMs: t3,
        canonicalEvidenceKey: 'wm-concept:3',
        submissionId: sub3.submissionId,
      })
      expect(forward.status).toBe('applied')
      expect(forward.replayed).toBe(false)
      expect(forward.clock.reps).toBe(2)
      expect(forward.clock.lastReplayedAtUtcMs).toBe(tRetract)
    })
  })

  test('regression: review_item_submitted deduplicates without idempotencyKey via priorRepetitions/priorLastReviewedAt or canonicalEvidenceKey', async () => {
    const t = convexTest(schema, modules)
    enableFsrsClockFlags(true)
    vi.useFakeTimers()
    vi.setSystemTime(BASE_UTC_MS)

    const env = await seedCourseSectionWithCards(t, [
      { term: 'No Idem Key Card', definition: 'Pre-commit key deduplication' },
    ])
    await t.mutation(internal.reviewItems.extractFromSection, {
      userId: USER_A.tokenIdentifier,
      courseId: env.courseId,
      sectionId: env.sectionId,
    })

    const itemBefore = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('reviewItems')
        .withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier))
        .collect()
      return rows[0]!
    })
    expect(itemBefore.repetitions).toBe(0)
    expect(itemBefore.lastReviewedAt).toBeUndefined()

    // Submit review WITHOUT idempotencyKey: submitReview computes canonicalEvidenceKey
    // from pre-commit repetitions=0 and lastReviewedAt=undefined, then patches item.repetitions=1.
    await env.asUser.mutation(api.reviewItems.submitReview, {
      reviewItemId: itemBefore._id,
      quality: 4,
    })

    await t.run(async (ctx) => {
      const itemAfter = (await ctx.db.get(itemBefore._id))!
      expect(itemAfter.repetitions).toBe(1)
      expect(itemAfter.lastReviewedAt).toBe(BASE_UTC_MS)

      // 1. Post-commit dispatch WITHOUT idempotencyKey passing pre-commit priorRepetitions/priorLastReviewedAt
      const resByPrior = await dispatchPhaseEReviewItemPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        reviewItemId: itemBefore._id,
        quality: 4,
        reviewedAtUtcMs: BASE_UTC_MS,
        priorRepetitions: itemBefore.repetitions,
        priorLastReviewedAt: itemBefore.lastReviewedAt,
      })
      expect(resByPrior.status).toBe('dispatched')

      // 1b. Also supports explicit priorLastReviewedAt: null for first review
      const resByPriorNull = await dispatchPhaseEReviewItemPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        reviewItemId: itemBefore._id,
        quality: 4,
        reviewedAtUtcMs: BASE_UTC_MS,
        priorRepetitions: 0,
        priorLastReviewedAt: null,
      })
      expect(resByPriorNull.status).toBe('dispatched')

      // 2. Post-commit dispatch WITHOUT idempotencyKey passing explicit canonicalEvidenceKey
      const preCommitKey = buildSelfRatedRecallEvidenceKey({
        reviewItemId: itemBefore._id,
        performedAtUtcMs: BASE_UTC_MS,
        repetitions: itemBefore.repetitions,
        lastReviewedAt: itemBefore.lastReviewedAt,
      })
      const resByKey = await dispatchPhaseEReviewItemPostCommit(ctx, {
        userId: USER_A.tokenIdentifier,
        reviewItemId: itemBefore._id,
        quality: 4,
        reviewedAtUtcMs: BASE_UTC_MS,
        canonicalEvidenceKey: preCommitKey,
      })
      expect(resByKey.status).toBe('dispatched')

      const events = await ctx.db
        .query('learnReviewClockEvents')
        .withIndex('by_userId_and_reviewItemId', q =>
          q.eq('userId', USER_A.tokenIdentifier).eq('reviewItemId', itemBefore._id),
        )
        .collect()
      expect(events).toHaveLength(1)
      expect(events[0]!.canonicalEvidenceKey).toBe(preCommitKey)

      const clock = (await ctx.db.get(itemAfter.reviewClockId!))!
      expect(clock.reps).toBe(1)
    })
  })
})
