/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LEARNER_MODEL_MS_PER_UTC_DAY } from '../shared/learn-v2-learner-model-math'
import {
  LEARN_V2_RESPONSE_CONTEXT_VERSION,
  LEARN_V2_RETAINED_PROMOTION_INELIGIBLE,
} from '../shared/learn-v2-responses'
import {
  approveConceptMappingInTx,
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
  ensureCapabilityContractInTx,
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import {
  captureLearnerModelEpochsAtAcceptanceInTx,
  enqueueLearnerModelRebuildInTx,
  ensureLearnerModelStateInTx,
  KNOWLEDGE_EXCLUDED_SIGNAL_KINDS,
  recordKnowledgeObservationInTx,
  recordSupportObservationInTx,
} from './lib/learnV2LearnerModelIngestion'
import {
  beginAuthorityFenceInTx,
  completeAuthorityFenceInTx,
  computeOfflineEvaluationEstimateInTx,
  drainLearnerModelRebuildBatchInTx,
  readFencedLearnerModelProjectionInTx,
  rebuildLearnerModelProjectionInTx,
} from './lib/learnV2LearnerModelReplay'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const DAY = LEARNER_MODEL_MS_PER_UTC_DAY
const NOW = 1_800_000_000_000
const OWNER = { tokenIdentifier: 'https://learner-model.example|owner-1', name: 'Model Owner' }
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`
const DIGEST_C = `sha256:${'c'.repeat(64)}`

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const testFlags = vi.hoisted(() => ({
  learnerModel: false,
  conceptIdentity: false,
  phaseEAdmission: false,
  approvedEpochs: new Map<string, LearnTeachingEpoch>(),
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return testFlags.learnerModel || testFlags.conceptIdentity
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get learnerModel() {
        return testFlags.learnerModel
      },
      get conceptIdentity() {
        return testFlags.conceptIdentity
      },
    }),
  }
})

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) => {
      const epoch = testFlags.approvedEpochs.get(`${epochId}::${digest}`)
      return epoch ?? actual.getFrozenLearnTeachingEpoch(epochId, digest)
    },
    LEARN_TEACHING_ADMISSION_CONTROLS: Object.freeze({
      get phaseDAdmission() {
        return actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission
      },
      get phaseEAdmission() {
        return testFlags.phaseEAdmission
      },
    }),
  }
})

function buildPhaseEEpoch(overrides: {
  epochId?: string
  arm?: 'treatment' | 'baseline'
  includePhaseEPolicies?: boolean
} = {}): LearnTeachingEpoch {
  const includePhaseE = overrides.includePhaseEPolicies ?? true
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId ?? 'phase-e-learner-model.epoch.1',
    arm: overrides.arm ?? 'treatment',
    supportedContracts: (overrides.arm ?? 'treatment') === 'treatment' ? ['learn-v2.teaching.v1'] : [],
    convexAdapterVersion: 'learn-v2.teaching-adapter.v1',
    policies: {
      prerequisite: 'prerequisite.v1',
      calibration: 'calibration.v1',
      learnerBrief: 'learner-brief.v1',
      practiceExposure: 'practice-exposure.v1',
      candidateCoverage: 'candidate-coverage.v1',
      generator: 'generator.v1',
      verifier: 'verifier.v1',
      content: 'content.v1',
      sourceLineage: 'source-lineage.v1',
      help: 'help.v1',
      scheduling: 'scheduling.v1',
      reflow: 'reflow.v1',
      replacement: 'replacement.v1',
      transition: 'transition.v1',
      scorer: 'scorer.v1',
      renderer: 'renderer.v1',
    },
    ...(includePhaseE
      ? {
          phaseEPolicies: {
            conceptMapping: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
            reviewClock: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
            assessment: LEARN_V2_ASSESSMENT_V2_VERSION,
            masteryLadderThreshold: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
            masteryLadderTransition: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
            learnerModel: LEARN_V2_LEARNER_MODEL_VERSION,
            knowledgeEstimate: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
            supportEstimate: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
            explicitPreferences: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
            learnerBriefModelContext: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
          },
        }
      : {}),
    measurementProtocol: null,
  }
  const digest = computeLearnTeachingEpochDigest(snapshot)
  return learnTeachingEpochSchema.parse({ ...snapshot, digest })
}

type MeasurementFixture = Awaited<ReturnType<typeof seedMeasurementStorage>>

type FixtureContext = {
  t: ReturnType<typeof convexTest>
  userId: string
  userDocId: Id<'users'>
  measurement: MeasurementFixture
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  opportunityId: Id<'learnAssessmentOpportunities'>
  deliveryGrantId: Id<'learnAssessmentExposures'>
  receiptId: Id<'learnResponseCommandReceipts'>
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  mappingId: Id<'learnConceptMappings'>
  targetKey: string
}

async function seedFixture(options: {
  bindEpoch?: LearnTeachingEpoch | null
  enableFlags?: boolean
} = {}): Promise<FixtureContext> {
  const enableFlags = options.enableFlags ?? true
  const epoch = options.bindEpoch === undefined ? buildPhaseEEpoch() : options.bindEpoch
  if (epoch) {
    testFlags.approvedEpochs.set(`${epoch.epochId}::${epoch.digest}`, epoch)
  }
  testFlags.learnerModel = enableFlags
  testFlags.conceptIdentity = enableFlags
  testFlags.phaseEAdmission = enableFlags

  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: OWNER.tokenIdentifier,
    enabled: true,
  })

  const seeded = await t.run(async (ctx) => {
    const user = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
      .unique()
    if (!user) throw new Error('User not found')

    if (epoch) {
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: epoch.arm,
          epochId: epoch.epochId,
          digest: epoch.digest,
          boundAt: NOW - 10_000,
        },
      })
    }

    const measurement = await seedMeasurementStorage(ctx as MutationCtx, OWNER.tokenIdentifier)
    const { learningVoidId, blueprintRevisionId, objectiveId } = measurement.scope

    const concept = await createOrUpdateConceptInTx(ctx as MutationCtx, OWNER.tokenIdentifier, {
      mode: 'create',
      label: 'Conservation of Momentum',
      canonicalDefinition: 'Total linear momentum of an isolated system remains constant.',
      learningVoidId,
      now: NOW,
    })

    const capability = await ensureCapabilityContractInTx(ctx as MutationCtx, OWNER.tokenIdentifier, {
      conceptId: concept.conceptId,
      contract: {
        operation: 'Compute final velocity in isolated collision',
        depth: 'working',
        transferDemand: 'near',
        permittedSupport: 'unassisted',
        criterionKeys: ['c1', 'c2'],
      },
      learningVoidId,
      now: NOW,
    })

    const proposed = await proposeConceptMappingInTx(ctx as MutationCtx, OWNER.tokenIdentifier, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_A,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      conceptId: concept.conceptId,
      capabilityId: capability.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['c1', 'c2'],
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_A,
        definitionDigest: concept.definitionDigest,
        demandDigest: capability.demandDigest,
        confidence: 0.94,
      },
      idempotencyKey: 'propose-main-mapping',
      now: NOW,
    })

    await approveConceptMappingInTx(ctx as MutationCtx, OWNER.tokenIdentifier, {
      mode: 'existing',
      mappingId: proposed.mappingId,
      expectedMappingRevision: proposed.mappingRevision,
      equivalenceBasis: 'Verified exact match on isolated collision momentum capability.',
      idempotencyKey: 'approve-main-mapping',
      now: NOW,
    })

    return {
      userDocId: user._id,
      measurement,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      opportunityId: measurement.rows.learnAssessmentOpportunities,
      deliveryGrantId: measurement.rows.learnAssessmentExposures,
      receiptId: measurement.rows.learnResponseCommandReceipts,
      conceptId: concept.conceptId,
      capabilityId: capability.capabilityId,
      mappingId: proposed.mappingId,
      targetKey: buildConceptTargetKey(concept.conceptId, capability.capabilityId),
    }
  })

  return {
    t,
    userId: OWNER.tokenIdentifier,
    ...seeded,
  }
}

async function createAssessmentSubmissionInTx(
  ctx: MutationCtx,
  fixture: FixtureContext,
  options: {
    caseId?: Id<'learnAssessmentCases'>
    caseSeed?: string
    acceptedAt: number
    assisted?: boolean
    assistanceState?: 'unassisted' | 'assisted' | 'unknown'
    priorExposure?: 'prospectively_unexposed' | 'known' | 'unknown'
    confidence?: number
    scoringOutcome?: 'validated' | 'reconciliation_required'
    masteryEligible?: boolean
    measurementEligible?: boolean
    exclusionReasons?: string[]
    verdictMisconceptionTags?: readonly string[]
    omitVerdict?: boolean
  },
): Promise<{
  caseId: Id<'learnAssessmentCases'>
  submissionId: Id<'learnResponses'>
  scoringExecutionId: Id<'learnScoringExecutions'>
}> {
  const m = fixture.measurement
  const seed = options.caseSeed ?? String(options.acceptedAt)
  const caseId = options.caseId ?? await ctx.db.insert('learnAssessmentCases', {
    ...m.base,
    caseKey: `case-${seed}-${options.acceptedAt}`,
    scenarioFingerprint: `scenario-${seed}-${options.acceptedAt}`,
    solutionFingerprint: `solution-${seed}-${options.acceptedAt}`,
    identityPolicyVersion: 'identity.v1',
    identityValidationId: m.rows.learnMeasurementValidations,
    usageClass: 'measurement_reserved',
    reservedAt: options.acceptedAt,
  })

  const assistanceState = options.assistanceState ?? (options.assisted === true ? 'assisted' : 'unassisted')
  const assisted = assistanceState === 'assisted'
  const assessmentPins = {
    kind: 'measurement' as const,
    itemPins: {
      ...m.itemPins,
      caseId,
    },
  }
  const submissionId = await ctx.db.insert('learnResponses', {
    ...m.base,
    ...m.scope,
    evidenceStatus: 'available',
    assessmentOpportunityId: fixture.opportunityId,
    deliveryGrantId: fixture.deliveryGrantId,
    receiptId: fixture.receiptId,
    responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
    flow: 'today',
    contextPins: { kind: 'calibration', origin: 'today' },
    measurementContext: { status: 'not_enrolled' },
    assessmentPins,
    scoringBinding: m.scoringBinding,
    acceptedAt: options.acceptedAt,
    payloadDigest: DIGEST_C,
    ...(options.confidence !== undefined ? { confidence: options.confidence } : {}),
    assistanceSnapshot: {
      ...m.assistanceSnapshot,
      state: assistanceState,
      substantiveHintUsedAt: assisted ? options.acceptedAt - 500 : null,
      answerRevealedAt: null,
      outsideHelp: assistanceState === 'unknown' ? 'unknown' : 'not_reported',
      priorExposure: options.priorExposure ?? 'prospectively_unexposed',
    },
    validitySnapshot: {
      ...m.validitySnapshot,
      status: 'valid',
      measurementEligible: options.measurementEligible ?? true,
      masteryEligible: options.masteryEligible ?? (assistanceState === 'unassisted'),
      exclusionReasons: options.exclusionReasons ?? (assisted ? ['assisted'] : []),
    },
    currentEligibility: assisted ? 'excluded' : 'eligible',
    bodyAvailability: 'available',
    responseContractVersion: 'learn-v2.response.v1',
    disclosurePolicyVersion: 'disclosure.v1',
  })

  const jobId = await ctx.db.insert('learnJobs', {
    userId: fixture.userId,
    learningVoidId: fixture.learningVoidId,
    type: 'calibration_score',
    status: options.scoringOutcome === 'reconciliation_required' ? 'failed' : 'succeeded',
    revision: 1,
    idempotencyKey: `job-${seed}-${options.acceptedAt}`,
  })

  const outcome = options.scoringOutcome ?? 'validated'
  const scoringExecutionId = await ctx.db.insert('learnScoringExecutions', {
    ...m.base,
    learningVoidId: fixture.learningVoidId,
    blueprintRevisionId: fixture.blueprintRevisionId,
    objectiveId: fixture.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: 'assessment.v1',
    assessmentContractDigest: 'assessment-digest',
    depth: 'working',
    evidenceStatus: 'available',
    assessmentOpportunityId: fixture.opportunityId,
    submissionId,
    jobId,
    dispatchOrdinal: 1,
    leaseIdentityHash: `lease-${seed}`,
    dispatchedAt: options.acceptedAt,
    responseDigest: DIGEST_B,
    assessmentPins,
    scoringBinding: m.scoringBinding,
    frozenConfiguration: { digest: 'config-digest', snapshot: 'scorer-config' },
    requestDigest: 'request-hash',
    requestBytes: 128,
    transportSettingsDigest: 'transport-hash',
    observedIdentity: {
      status: 'verified',
      requestedScorerModel: 'fixture-model',
      returnedScorerModel: 'fixture-model',
      generationId: null,
      servingProvider: null,
      upstreamRequestId: null,
      endpoint: null,
      revision: null,
      fingerprint: null,
      observationSource: 'fixture',
      observationVersion: 'observation.v1',
      observedAt: options.acceptedAt + 100,
    },
    outcome,
    ...(outcome === 'validated' && !options.omitVerdict
      ? {
          verdict: {
            criterionResults: [{ key: 'c1', awarded: true }],
            misconceptionTags: [...(options.verdictMisconceptionTags ?? [])],
            scorePercent: 100,
            verdictDigest: DIGEST_A,
            responseDigest: DIGEST_B,
          },
        }
      : {}),
    usage: null,
    integrityResult: 'verified',
  })

  return { caseId, submissionId, scoringExecutionId }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  testFlags.learnerModel = false
  testFlags.conceptIdentity = false
  testFlags.phaseEAdmission = false
  testFlags.approvedEpochs.clear()
})

afterEach(() => {
  testFlags.learnerModel = false
  testFlags.conceptIdentity = false
  testFlags.phaseEAdmission = false
  testFlags.approvedEpochs.clear()
  vi.useRealTimers()
})

describe('Learner Model Engine & Replay (Phase E Ticket E9)', () => {
  test('1. enforces strict #642 capability-off zero-read/write parity and Phase E epoch admission gates', async () => {
    const throwingDb = new Proxy({}, {
      get() {
        throw new Error('Unexpected ctx.db access while Phase E learnerModel is off')
      },
    })
    const throwingScheduler = new Proxy({}, {
      get() {
        throw new Error('Unexpected ctx.scheduler access while Phase E learnerModel is off')
      },
    })
    const throwingCtx = {
      db: throwingDb,
      scheduler: throwingScheduler,
      auth: { getUserIdentity: async () => null },
    } as unknown as MutationCtx

    const fakeConceptId = 'concept_fake' as Id<'learnConcepts'>
    const fakeCapId = 'cap_fake' as Id<'learnConceptCapabilities'>
    const fakeMappingId = 'map_fake' as Id<'learnConceptMappings'>
    const fakeSubId = 'sub_fake' as Id<'learnResponses'>
    const fakeTargetKey = buildConceptTargetKey(fakeConceptId, fakeCapId)

    expect((await ensureLearnerModelStateInTx(throwingCtx, OWNER.tokenIdentifier)).status).toBe('disabled')
    expect(await captureLearnerModelEpochsAtAcceptanceInTx(throwingCtx, OWNER.tokenIdentifier)).toBeNull()
    expect((await enqueueLearnerModelRebuildInTx(throwingCtx, OWNER.tokenIdentifier, {
      targetKey: fakeTargetKey,
      conceptId: fakeConceptId,
      capabilityId: fakeCapId,
    })).status).toBe('disabled')
    expect((await recordKnowledgeObservationInTx(throwingCtx, OWNER.tokenIdentifier, {
      signalKind: 'canonical_scored_assessment',
      mappingId: fakeMappingId,
      submissionId: fakeSubId,
      componentKey: 'c1',
      componentRosterSize: 1,
      passed: true,
      t0Backed: true,
      assessedCapability: true,
      completePins: true,
      heldOutMeasurement: false,
    })).status).toBe('disabled')
    expect((await recordSupportObservationInTx(throwingCtx, OWNER.tokenIdentifier, {
      mappingId: fakeMappingId,
      submissionId: fakeSubId,
      componentKey: 'c1',
      heldOutMeasurement: false,
    })).status).toBe('disabled')
    expect((await beginAuthorityFenceInTx(throwingCtx, OWNER.tokenIdentifier, { reasonCode: 'test' })).status).toBe('disabled')
    expect((await completeAuthorityFenceInTx(throwingCtx, OWNER.tokenIdentifier, { expectedInvalidationEpoch: 1 })).status).toBe('disabled')
    expect((await rebuildLearnerModelProjectionInTx(throwingCtx, OWNER.tokenIdentifier, {
      conceptId: fakeConceptId,
      capabilityId: fakeCapId,
    })).status).toBe('disabled')
    expect((await readFencedLearnerModelProjectionInTx(throwingCtx, OWNER.tokenIdentifier, {
      targetKey: fakeTargetKey,
    })).status).toBe('disabled')
    expect((await drainLearnerModelRebuildBatchInTx(throwingCtx, OWNER.tokenIdentifier)).status).toBe('disabled')
    expect((await computeOfflineEvaluationEstimateInTx(throwingCtx, OWNER.tokenIdentifier, {
      conceptId: fakeConceptId,
      capabilityId: fakeCapId,
      asOfUtcMs: NOW,
    })).status).toBe('disabled')

    // Phase D-only epoch (no phaseEPolicies) or disabled phaseEAdmission refuses state creation with zero writes.
    const phaseDOnlyEpoch = buildPhaseEEpoch({
      epochId: 'phase-d-only.epoch.1',
      includePhaseEPolicies: false,
    })
    const fixture = await seedFixture({ bindEpoch: phaseDOnlyEpoch, enableFlags: true })

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const denied = await ensureLearnerModelStateInTx(mctx, fixture.userId)
      expect(denied.status).toBe('not_admitted')
      if (denied.status === 'not_admitted') {
        expect(denied.reasonCode).toBe('phase_e_policy_not_admitted')
      }

      const stateRows = await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .take(4)
      expect(stateRows).toHaveLength(0)

      testFlags.phaseEAdmission = false
      const admissionOff = await ensureLearnerModelStateInTx(mctx, fixture.userId)
      expect(admissionOff.status).toBe('not_admitted')
      if (admissionOff.status === 'not_admitted') {
        expect(admissionOff.reasonCode).toBe('phase_e_admission_disabled')
      }
    })
  })

  test('2. replays sparse -> mixed -> retracted -> ready -> aged [30,60) -> >90d stale (never unknown) and stamps presence flags', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 2 * DAY, caseSeed: 'a' })
      const rec1 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(rec1.status).toBe('admitted')
      expect(rec1.rebuildQueued).toBe(true)

      // Presence & Phase E dependency flags stamped atomically.
      const user = await ctx.db.get(fixture.userDocId)
      const storedSub1 = await ctx.db.get(sub1.submissionId)
      expect(user?.hasLearnerModelRecords).toBe(true)
      expect(storedSub1?.hasPhaseEDependencies).toBe(true)

      // Rebuild #1: 1 fresh pass -> sparse, p=2/3 (0.666667), direction='none'
      const pub1 = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pub1.status).toBe('published')
      if (pub1.status !== 'published') return
      expect(pub1.knowledge.uncertainty).toBe('sparse')
      expect(pub1.knowledge.direction).toBe('none')
      expect(pub1.knowledge.posteriorMean).toBe(0.666667)

      // Add fresh failure on distinct case 2 -> mixed, a=2, b=2, p=0.5
      const sub2 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 1 * DAY, caseSeed: 'b' })
      const rec2 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub2.submissionId,
        scoringExecutionId: sub2.scoringExecutionId,
        caseId: sub2.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: false,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(rec2.status).toBe('admitted')

      const pub2 = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pub2.status).toBe('published')
      if (pub2.status !== 'published') return
      expect(pub2.knowledge.uncertainty).toBe('mixed')
      expect(pub2.knowledge.direction).toBe('none')
      expect(pub2.knowledge.posteriorMean).toBe(0.5)

      // Retract failing link -> weight removed without adding failure; returns to sparse (p=0.666667)
      if (rec2.status === 'admitted') {
        await ctx.db.patch(rec2.observationLinkId, {
          status: 'withdrawn',
          invalidatedAt: NOW,
          invalidationReason: 'retracted_test',
        })
      }
      const pubRetracted = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pubRetracted.status).toBe('published')
      if (pubRetracted.status !== 'published') return
      expect(pubRetracted.knowledge.uncertainty).toBe('sparse')
      expect(pubRetracted.knowledge.negativeWeightUnits).toBe(0)
      expect(pubRetracted.knowledge.posteriorMean).toBe(0.666667)

      // Add fresh pass on distinct case 3 -> ready, more_passes, p=0.75, var=0.0375
      const sub3 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 12 * 3600_000, caseSeed: 'c' })
      await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub3.submissionId,
        scoringExecutionId: sub3.scoringExecutionId,
        caseId: sub3.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      const pubReady = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pubReady.status).toBe('published')
      if (pubReady.status !== 'published') return
      expect(pubReady.knowledge.uncertainty).toBe('ready')
      expect(pubReady.knowledge.direction).toBe('more_passes')
      expect(pubReady.knowledge.posteriorMean).toBe(0.75)
      expect(pubReady.knowledge.posteriorDispersion).toBe(0.0375)

      // Reading after nextAgeTransitionAtUtcMs elapses fences stale cached ready projection.
      const elapsedRead = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: fixture.targetKey,
        now: pubReady.knowledge.nextAgeTransitionAtUtcMs!,
      })
      expect(elapsedRead.status).toBe('unavailable')
      expect(elapsedRead.reasonCode).toBe('age_transition_elapsed')

      // Replay at +45d -> aged weight (0.5 each -> 3360 total), 0 failures, uncertainty='stale'
      const pubAged45 = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 45 * DAY,
        now: NOW + 45 * DAY,
      })
      expect(pubAged45.status).toBe('published')
      if (pubAged45.status !== 'published') return
      expect(pubAged45.knowledge.uncertainty).toBe('stale')
      expect(pubAged45.knowledge.direction).toBe('none')
      expect(pubAged45.knowledge.positiveWeightUnits).toBe(3360)
      expect(pubAged45.knowledge.negativeWeightUnits).toBe(0)

      // Replay at +120d (> 90d window) -> single indexed historical lookup reports 'stale', NEVER 'unknown'!
      const pubAged120 = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 120 * DAY,
        now: NOW + 120 * DAY,
      })
      expect(pubAged120.status).toBe('published')
      if (pubAged120.status !== 'published') return
      expect(pubAged120.knowledge.uncertainty).toBe('stale')
      expect(pubAged120.knowledge.direction).toBe('none')
      expect(pubAged120.knowledge.groupCount).toBe(0)
      expect(pubAged120.knowledge.latestAcceptedAtUtcMs).toBe(NOW - 12 * 3600_000)
    })
  })

  test('3. enforces 1 group per (targetKey, caseId) and frozen 1/m multi-component non-reallocation', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 2 * DAY, caseSeed: 'd' })

      // Component 1 of m=2
      const c1 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(c1.status).toBe('admitted')

      // Component 2 of m=2 on the SAME submission
      const c2 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c2',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(c2.status).toBe('admitted')

      // Duplicate submission on the SAME caseId is excluded -> prevents double-counting.
      const dupSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        caseId: sub1.caseId,
        acceptedAt: NOW - 1 * DAY,
      })
      const dupResult = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: dupSub.submissionId,
        scoringExecutionId: dupSub.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(dupResult.status).toBe('excluded')
      expect(dupResult.reasonCode).toBe('duplicate_case_observation_group')

      // Full m=2 roster contributes exactly 1 evidence unit (3360).
      const pubFull = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pubFull.status).toBe('published')
      if (pubFull.status !== 'published') return
      expect(pubFull.knowledge.positiveWeightUnits).toBe(3360)
      expect(pubFull.knowledge.distinctCaseCount).toBe(1)

      // Retract component 2 -> component 1 retains exact 1/2 share (1680), NEVER reallocated to 3360!
      if (c2.status === 'admitted') {
        await ctx.db.patch(c2.observationLinkId, {
          status: 'withdrawn',
          invalidatedAt: NOW,
          invalidationReason: 'component_retracted',
        })
      }
      const pubHalf = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pubHalf.status).toBe('published')
      if (pubHalf.status !== 'published') return
      expect(pubHalf.knowledge.positiveWeightUnits).toBe(1680)
      expect(pubHalf.knowledge.negativeWeightUnits).toBe(0)
    })
  })

  test('4. pins acceptance epochs so late scores never cross reset or pause boundaries (no catch-up)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const ensured = await ensureLearnerModelStateInTx(mctx, fixture.userId, { now: NOW - 10_000 })
      expect(ensured.status).toBe('ready')
      if (ensured.status !== 'ready') return

      // Submission accepted at NOW - 5_000 BEFORE knowledge_reset at NOW - 2_000.
      const preResetPin = await captureLearnerModelEpochsAtAcceptanceInTx(mctx, fixture.userId)
      expect(preResetPin?.knowledgeResetEpoch).toBe(0)

      const preResetSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 5_000,
        caseSeed: 'e',
      })

      // Owner resets Knowledge at NOW - 2_000 (advancing knowledgeResetEpoch 0 -> 1).
      await ctx.db.patch(ensured.state._id, {
        knowledgeResetEpoch: 1,
        stateRevision: ensured.state.stateRevision + 1,
        lastEventSequence: ensured.state.lastEventSequence + 1,
        updatedAt: NOW - 2_000,
      })
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: ensured.state.lastEventSequence + 1,
        eventKind: 'knowledge_reset',
        actor: 'owner',
        reasonCode: 'owner_reset_knowledge',
        createdAt: NOW - 2_000,
      })

      // Late score arrives at NOW -> pinned to knowledgeResetEpoch = 0, does NOT leak into epoch 1!
      const lateResult = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: preResetSub.submissionId,
        scoringExecutionId: preResetSub.scoringExecutionId,
        caseId: preResetSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        pinnedEpochsAtAcceptance: preResetPin ?? undefined,
        now: NOW,
      })
      expect(lateResult.status).toBe('admitted_pre_reset_epoch')
      if (lateResult.status === 'admitted_pre_reset_epoch') {
        expect(lateResult.pinnedKnowledgeResetEpoch).toBe(0)
        expect(lateResult.currentKnowledgeResetEpoch).toBe(1)
        expect(lateResult.rebuildQueued).toBe(false)
      }

      // Replay at epoch 1 sees zero evidence ('unknown'), confirming no catch-up across reset.
      const postResetProj = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(postResetProj.status).toBe('published')
      if (postResetProj.status !== 'published') return
      expect(postResetProj.knowledge.uncertainty).toBe('unknown')
      expect(postResetProj.knowledge.groupCount).toBe(0)

      // Now simulate pause at NOW + 1_000, submission accepted during pause at NOW + 2_000, re-enable at NOW + 3_000.
      const stateBeforePause = (await ctx.db.get(ensured.state._id))!
      await ctx.db.patch(stateBeforePause._id, {
        enabled: false,
        disabledAtUtcMs: NOW + 1_000,
        stateRevision: stateBeforePause.stateRevision + 1,
        lastEventSequence: stateBeforePause.lastEventSequence + 1,
        updatedAt: NOW + 1_000,
      })
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: stateBeforePause.lastEventSequence + 1,
        eventKind: 'model_disabled',
        actor: 'owner',
        reasonCode: 'owner_paused',
        createdAt: NOW + 1_000,
      })

      const duringPauseSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW + 2_000,
        caseSeed: 'f',
      })

      const stateBeforeResume = (await ctx.db.get(ensured.state._id))!
      await ctx.db.patch(stateBeforeResume._id, {
        enabled: true,
        useEpoch: stateBeforeResume.useEpoch + 1,
        reenabledAtUtcMs: NOW + 3_000,
        stateRevision: stateBeforeResume.stateRevision + 1,
        lastEventSequence: stateBeforeResume.lastEventSequence + 1,
        updatedAt: NOW + 3_000,
      })
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: stateBeforeResume.lastEventSequence + 1,
        eventKind: 'model_reenabled',
        actor: 'owner',
        reasonCode: 'owner_resumed',
        createdAt: NOW + 3_000,
      })

      // Late score for submission accepted DURING pause cannot catch up after re-enable!
      const latePaused = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: duringPauseSub.submissionId,
        scoringExecutionId: duringPauseSub.scoringExecutionId,
        caseId: duringPauseSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW + 4_000,
      })
      expect(latePaused.status).toBe('excluded')
      expect(latePaused.reasonCode).toBe('accepted_while_personalization_paused')
    })
  })

  test('5. authority fencing blocks reads while bounded batch-8 withdrawal replay is in flight and rejects epoch races', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      await ensureLearnerModelStateInTx(mctx, fixture.userId, { now: NOW })

      // Seed 10 distinct capability projections (> batch size 8) to exercise multi-batch drain.
      const targets: Array<{
        conceptId: Id<'learnConcepts'>
        capabilityId: Id<'learnConceptCapabilities'>
        targetKey: string
      }> = []

      for (let idx = 0; idx < 10; idx++) {
        const cap = await ensureCapabilityContractInTx(mctx, fixture.userId, {
          conceptId: fixture.conceptId,
          contract: {
            operation: `Bounded replay capability ${idx}`,
            depth: 'working',
            transferDemand: 'near',
            permittedSupport: 'unassisted',
          },
          learningVoidId: fixture.learningVoidId,
          now: NOW,
        })
        const targetKey = buildConceptTargetKey(fixture.conceptId, cap.capabilityId)
        await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
          conceptId: fixture.conceptId,
          capabilityId: cap.capabilityId,
          asOfUtcMs: NOW,
          now: NOW,
        })
        targets.push({ conceptId: fixture.conceptId, capabilityId: cap.capabilityId, targetKey })
      }

      // Baseline read succeeds when fence is inactive.
      const baselineRead = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: targets[0]!.targetKey,
        now: NOW,
      })
      expect(baselineRead.status).toBe('available')

      // Begin authority fence -> invalidationEpoch becomes 1 while appliedInvalidationEpoch remains 0.
      const fence1 = await beginAuthorityFenceInTx(mctx, fixture.userId, {
        reasonCode: 'source_withdrawal_fanout',
        targetKeys: [targets[0]!.targetKey],
        now: NOW + 1_000,
      })
      expect(fence1.status).toBe('fenced')
      if (fence1.status !== 'fenced') return
      expect(fence1.invalidationEpoch).toBe(1)
      expect(fence1.appliedInvalidationEpoch).toBe(0)

      // Every target read returns 'unavailable' immediately while fence is active (even targets not explicitly patched).
      const midFenceRead0 = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: targets[0]!.targetKey,
        now: NOW + 1_000,
      })
      const midFenceRead9 = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: targets[9]!.targetKey,
        now: NOW + 1_000,
      })
      expect(midFenceRead0.status).toBe('unavailable')
      expect(midFenceRead0.reasonCode).toBe('authority_fence_active')
      expect(midFenceRead9.status).toBe('unavailable')

      // Premature fence completion is refused while projections still lag.
      const prematureComplete = await completeAuthorityFenceInTx(mctx, fixture.userId, {
        expectedInvalidationEpoch: 1,
        now: NOW + 1_100,
      })
      expect(prematureComplete.status).toBe('projections_pending')
      expect(prematureComplete.completed).toBe(false)

      // Batch 1 drains strictly 8 of 10 projections; fence stays active!
      const batch1 = await drainLearnerModelRebuildBatchInTx(mctx, fixture.userId, {
        batchSize: 8,
        completeFenceWhenDone: true,
        asOfUtcMs: NOW + 1_200,
        now: NOW + 1_200,
      })
      expect(batch1.status).toBe('drained')
      expect(batch1.rebuiltCount).toBe(8)
      expect(batch1.hasMore).toBe(true)
      expect(batch1.fenceCompleted).toBe(false)

      // Already-rebuilt projection is STILL fenced until all targets finish and fence completes!
      const stillFenced = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: batch1.rebuiltTargetKeys[0]!,
        now: NOW + 1_200,
      })
      expect(stillFenced.status).toBe('unavailable')

      // Concurrent invalidation race advances invalidationEpoch -> 2.
      const fence2 = await beginAuthorityFenceInTx(mctx, fixture.userId, {
        reasonCode: 'concurrent_body_purge',
        now: NOW + 1_300,
      })
      expect(fence2.status).toBe('fenced')
      if (fence2.status !== 'fenced') return
      expect(fence2.invalidationEpoch).toBe(2)

      // Stale epoch-1 publication and completion are atomically rejected!
      const stalePublish = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: targets[0]!.conceptId,
        capabilityId: targets[0]!.capabilityId,
        expectedInvalidationEpoch: 1,
        asOfUtcMs: NOW + 1_400,
        now: NOW + 1_400,
      })
      expect(stalePublish.status).toBe('epoch_mismatch')

      const staleComplete = await completeAuthorityFenceInTx(mctx, fixture.userId, {
        expectedInvalidationEpoch: 1,
        now: NOW + 1_400,
      })
      expect(staleComplete.status).toBe('epoch_mismatch')

      // Drain all 10 projections at epoch 2 across two bounded batches (8 + 2).
      const epoch2Batch1 = await drainLearnerModelRebuildBatchInTx(mctx, fixture.userId, {
        batchSize: 8,
        completeFenceWhenDone: true,
        asOfUtcMs: NOW + 1_500,
        now: NOW + 1_500,
      })
      expect(epoch2Batch1.rebuiltCount).toBe(8)
      expect(epoch2Batch1.hasMore).toBe(true)
      expect(epoch2Batch1.fenceCompleted).toBe(false)

      const epoch2Batch2 = await drainLearnerModelRebuildBatchInTx(mctx, fixture.userId, {
        batchSize: 8,
        completeFenceWhenDone: true,
        asOfUtcMs: NOW + 1_600,
        now: NOW + 1_600,
      })
      expect(epoch2Batch2.rebuiltCount).toBe(2)
      expect(epoch2Batch2.hasMore).toBe(false)
      expect(epoch2Batch2.fenceCompleted).toBe(true)

      // Fence lifted atomically -> reads return available epoch-2 projections!
      const postFenceRead = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: targets[0]!.targetKey,
        now: NOW + 1_600,
      })
      expect(postFenceRead.status).toBe('available')
      if (postFenceRead.status === 'available') {
        expect(postFenceRead.projection.appliedInvalidationEpoch).toBe(2)
      }
    })
  })

  test('6. withholds disputed targets without strengthening remaining passing evidence', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 3 * DAY, caseSeed: 'g' })
      const sub2 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 2 * DAY, caseSeed: 'h' })
      const sub3 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 1 * DAY, caseSeed: 'i' })

      for (const [sub, passed] of [[sub1, true], [sub2, true], [sub3, false]] as const) {
        const res = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
          signalKind: 'canonical_scored_assessment',
          mappingId: fixture.mappingId,
          submissionId: sub.submissionId,
          scoringExecutionId: sub.scoringExecutionId,
          caseId: sub.caseId,
          componentKey: 'c1',
          componentRosterSize: 1,
          passed,
          t0Backed: true,
          assessedCapability: true,
          completePins: true,
          heldOutMeasurement: false,
          now: NOW,
        })
        expect(res.status).toBe('admitted')
      }

      // Open a dispute on the failing observation link via learnLearnerModelEvents.
      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first())!
      const failingLinks = await mctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_submissionId_and_componentKey', q =>
          q.eq('userId', fixture.userId).eq('submissionId', sub3.submissionId).eq('componentKey', 'c1'),
        )
        .take(1)
      const failingLink = failingLinks[0]!

      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 1,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'owner_disputed_score',
        targetKey: fixture.targetKey,
        disputeLayer: 'knowledge',
        disputeStatus: 'open',
        disputedSubmissionId: sub3.submissionId,
        disputedObservationLinkId: failingLink._id,
        createdAt: NOW,
      })

      // Replay MUST withhold the target ('unavailable'), NEVER dropping the failure to produce 'ready'!
      const disputedRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(disputedRebuild.status).toBe('published')
      if (disputedRebuild.status !== 'published') return
      expect(disputedRebuild.knowledge.uncertainty).toBe('unavailable')
      expect(disputedRebuild.knowledge.direction).toBe('none')
      expect(disputedRebuild.openDisputeCount).toBeGreaterThanOrEqual(1)
    })
  })

  test('7. excludes held-out outcomes from live teaching while admitting them in offline_eval after availableAt, and excludes all non-qualifying signals', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const baseSub = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 2 * DAY, caseSeed: 'j' })

      // All 8 non-qualifying signal kinds supply ZERO Knowledge observations.
      for (const excludedKind of KNOWLEDGE_EXCLUDED_SIGNAL_KINDS) {
        const excluded = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
          signalKind: excludedKind,
          mappingId: fixture.mappingId,
          submissionId: baseSub.submissionId,
          scoringExecutionId: baseSub.scoringExecutionId,
          caseId: baseSub.caseId,
          componentKey: 'c1',
          componentRosterSize: 1,
          passed: true,
          t0Backed: true,
          assessedCapability: true,
          completePins: true,
          heldOutMeasurement: false,
          now: NOW,
        })
        expect(excluded.status, excludedKind).toBe('excluded')
        expect(excluded.observationLinkId).toBeNull()
      }

      // Assisted submission and failed/pending scoring execution also supply ZERO Knowledge observations.
      const assistedSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        assisted: true,
        caseSeed: 'k',
      })
      expect((await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: assistedSub.submissionId,
        scoringExecutionId: assistedSub.scoringExecutionId,
        caseId: assistedSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })).status).toBe('excluded')

      const failedScoreSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        scoringOutcome: 'reconciliation_required',
        caseSeed: 'l',
      })
      expect((await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: failedScoreSub.submissionId,
        scoringExecutionId: failedScoreSub.scoringExecutionId,
        caseId: failedScoreSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })).status).toBe('excluded')

      // Admit a held-out measurement available at NOW + 10_000.
      const heldOutAdmitted = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: baseSub.submissionId,
        scoringExecutionId: baseSub.scoringExecutionId,
        caseId: baseSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: true,
        availableAtUtcMs: NOW + 10_000,
        now: NOW,
      })
      expect(heldOutAdmitted.status).toBe('admitted')
      expect(heldOutAdmitted.rebuildQueued).toBe(false)

      // Live teaching projection strictly excludes held-out evidence even after availableAt!
      const liveRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 20_000,
        now: NOW + 20_000,
      })
      expect(liveRebuild.status).toBe('published')
      if (liveRebuild.status !== 'published') return
      expect(liveRebuild.knowledge.uncertainty).toBe('unknown')
      expect(liveRebuild.knowledge.groupCount).toBe(0)

      // Offline evaluation view excludes before availableAt and admits at/after availableAt.
      const offlineBefore = await computeOfflineEvaluationEstimateInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 5_000,
      })
      expect(offlineBefore.status).toBe('computed')
      if (offlineBefore.status === 'computed') {
        expect(offlineBefore.knowledge.estimate.groupCount).toBe(0)
      }

      const offlineAfter = await computeOfflineEvaluationEstimateInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 10_000,
      })
      expect(offlineAfter.status).toBe('computed')
      if (offlineAfter.status === 'computed') {
        expect(offlineAfter.knowledge.estimate.groupCount).toBe(1)
        expect(offlineAfter.knowledge.estimate.uncertainty).toBe('sparse')
      }
    })
  })

  test('8. ingests and replays Support observations (Laplace rates, unassisted confidence calibration, catalogue-ordered misconceptions, 30d expiry) with zero learning styles', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const supportCases = [
        { acceptedAt: NOW - 5 * DAY, assisted: true, passed: false, confidence: 5, tags: ['calculation_or_unit_error', 'unsupported_claim'] },
        { acceptedAt: NOW - 4 * DAY, assisted: true, passed: false, confidence: 5, tags: ['calculation_or_unit_error', 'missing_required_step'] },
        { acceptedAt: NOW - 3 * DAY, assisted: false, passed: false, confidence: 5, tags: ['unsupported_claim', 'missing_required_step'] },
        { acceptedAt: NOW - 2 * DAY, assisted: false, passed: false, confidence: 5, tags: [] },
        { acceptedAt: NOW - 1 * DAY, assisted: false, passed: true, confidence: 4, tags: [] },
      ] as const

      for (let i = 0; i < supportCases.length; i++) {
        const entry = supportCases[i]!
        const sub = await createAssessmentSubmissionInTx(mctx, fixture, {
          acceptedAt: entry.acceptedAt,
          assisted: entry.assisted,
          confidence: entry.confidence,
          verdictMisconceptionTags: entry.tags,
          caseSeed: `s${i}`,
        })
        const rec = await recordSupportObservationInTx(mctx, fixture.userId, {
          mappingId: fixture.mappingId,
          submissionId: sub.submissionId,
          scoringExecutionId: sub.scoringExecutionId,
          caseId: sub.caseId,
          componentKey: 'c1',
          usedSubstantiveHelp: entry.assisted,
          passed: entry.passed,
          confidenceRating: entry.confidence,
          misconceptionTags: entry.tags,
          heldOutMeasurement: false,
          now: NOW,
        })
        expect(rec.status).toBe('admitted')
      }

      const pub = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(pub.status).toBe('published')
      if (pub.status !== 'published') return

      // Knowledge remains unknown (support-only observations never leak into Knowledge!).
      expect(pub.knowledge.uncertainty).toBe('unknown')

      // Support reflects exact Laplace rates (error: (1+4)/(2+5)=5/7=0.714286 actionable),
      // unassisted-only confidence calibration (3 unassisted pairs only, excluding the 2 assisted responses!),
      // and ADAPTIVE_MISCONCEPTION_TAGS catalogue ordering (missing_required_step [0], unsupported_claim [1]
      // beat calculation_or_unit_error [6] despite alphabetical order!).
      expect(pub.support.availability).toBe('ready')
      expect(pub.support.observationCount).toBe(5)
      expect(pub.support.helpObservationCount).toBe(5)
      expect(pub.support.helpUsedCount).toBe(2)
      expect(pub.support.errorObservationCount).toBe(5)
      expect(pub.support.errorCount).toBe(4)
      expect(pub.support.errorSignalActionable).toBe(true)
      expect(pub.support.confidencePairCount).toBe(3)
      expect(pub.support.confidenceMeanError).toBe(0.583333)
      expect(pub.support.recurringMisconceptionTags).toEqual(['missing_required_step', 'unsupported_claim'])
      expect(pub.support.actionableReasonCodes).toEqual(['high_error_rate', 'recurring_misconception'])

      // Regression (#7): Support-only projection persists 30-day expiry in nextAgeTransitionAtUtcMs
      // and fences reads once the earliest selected Support observation expires.
      const storedProj = await ctx.db.get(pub.projectionId)
      const expectedSupportExpiry = (NOW - 5 * DAY) + 30 * DAY
      expect(storedProj?.nextAgeTransitionAtUtcMs).toBe(expectedSupportExpiry)

      const expiredSupportRead = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: fixture.targetKey,
        now: expectedSupportExpiry,
      })
      expect(expiredSupportRead.status).toBe('unavailable')
      expect(expiredSupportRead.reasonCode).toBe('age_transition_elapsed')
    })
  })

  test('9. enforces state.reenabledAtUtcMs floor across Knowledge, >90d historical lookup, Support, and pre-pause disputes (Regression #1)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      // Pre-pause Knowledge pass (>90d before final replay), pre-pause Support observation, and pre-pause dispute.
      const prePauseOld = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 100 * DAY,
        caseSeed: 'pre-old',
      })
      const prePauseRecent = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 5 * DAY,
        caseSeed: 'pre-recent',
      })
      const r1 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: prePauseOld.submissionId,
        scoringExecutionId: prePauseOld.scoringExecutionId,
        caseId: prePauseOld.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 100 * DAY,
      })
      expect(r1.status).toBe('admitted')
      const r2 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: prePauseRecent.submissionId,
        scoringExecutionId: prePauseRecent.scoringExecutionId,
        caseId: prePauseRecent.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: false,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW - 5 * DAY,
      })
      expect(r2.status).toBe('admitted')

      // Open a dispute on the pre-pause link before disable -> re-enable.
      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first())!
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 1,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'pre_pause_dispute',
        targetKey: fixture.targetKey,
        disputeLayer: 'both',
        disputeStatus: 'open',
        disputedSubmissionId: prePauseRecent.submissionId,
        disputedObservationLinkId: r2.status === 'admitted' ? r2.observationLinkId : undefined,
        createdAt: NOW - 4 * DAY,
      })

      // Disable at NOW - 3*DAY, re-enable at NOW - 2*DAY.
      await ctx.db.patch(state._id, {
        enabled: true,
        useEpoch: state.useEpoch + 1,
        disabledAtUtcMs: NOW - 3 * DAY,
        reenabledAtUtcMs: NOW - 2 * DAY,
        stateRevision: state.stateRevision + 1,
        lastEventSequence: state.lastEventSequence + 3,
        updatedAt: NOW - 2 * DAY,
      })

      // Replaying at NOW MUST ignore pre-pause Knowledge, >90d historical Knowledge, Support, and pre-pause disputes!
      const cleanEpochRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(cleanEpochRebuild.status).toBe('published')
      if (cleanEpochRebuild.status !== 'published') return
      expect(cleanEpochRebuild.knowledge.uncertainty).toBe('unknown')
      expect(cleanEpochRebuild.knowledge.groupCount).toBe(0)
      expect(cleanEpochRebuild.knowledge.latestAcceptedAtUtcMs).toBeNull()
      expect(cleanEpochRebuild.support.availability).toBe('unknown')
      expect(cleanEpochRebuild.support.observationCount).toBe(0)
      expect(cleanEpochRebuild.openDisputeCount).toBe(0)
    })
  })

  test('10. fences computeOfflineEvaluationEstimateInTx, blocks unfenced rebuild without expectedInvalidationEpoch, and fails closed on replay scan overflow (Regressions #2, #3, #4, #12)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        caseSeed: 'fence-offline',
      })
      await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        availableAtUtcMs: NOW + 5_000, // Future-available!
        now: NOW,
      })

      // Regression (#4): live_teaching replay at NOW < availableAtUtcMs strictly excludes future-available observation.
      const beforeAvailable = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(beforeAvailable.status).toBe('published')
      if (beforeAvailable.status === 'published') {
        expect(beforeAvailable.knowledge.uncertainty).toBe('unknown')
        expect(beforeAvailable.knowledge.groupCount).toBe(0)
      }

      // Activate authority fence.
      const fenced = await beginAuthorityFenceInTx(mctx, fixture.userId, {
        reasonCode: 'withdrawal_in_flight',
        now: NOW + 6_000,
      })
      expect(fenced.status).toBe('fenced')

      // Regression (#2a): computeOfflineEvaluationEstimateInTx returns unavailable while fenced.
      const fencedOffline = await computeOfflineEvaluationEstimateInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 10_000,
      })
      expect(fencedOffline.status).toBe('computed')
      if (fencedOffline.status === 'computed') {
        expect(fencedOffline.knowledge.estimate.uncertainty).toBe('unavailable')
        expect(fencedOffline.knowledge.estimate.reasonCode).toBe('authority_fence_active')
        expect(fencedOffline.support.estimate.availability).toBe('unavailable')
      }

      // Regression (#2b): rebuildLearnerModelProjectionInTx without expectedInvalidationEpoch refuses while fenced.
      const omittedEpochRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 10_000,
        now: NOW + 10_000,
      })
      expect(omittedEpochRebuild.status).toBe('epoch_mismatch')

      // Regression (#12): drainLearnerModelRebuildBatchInTx handles NaN/Infinity batchSize defensively.
      const drainedNan = await drainLearnerModelRebuildBatchInTx(mctx, fixture.userId, {
        batchSize: Number.NaN,
        completeFenceWhenDone: true,
        asOfUtcMs: NOW + 10_000,
        now: NOW + 10_000,
      })
      expect(drainedNan.status).toBe('drained')
      expect(drainedNan.fenceCompleted).toBe(true)

      // Regression (#3): > 16 open dispute events fail closed with 'replay_scan_cap_exceeded'.
      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first())!
      for (let i = 0; i < 17; i++) {
        await ctx.db.insert('learnLearnerModelEvents', {
          userId: fixture.userId,
          policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
          sequence: state.lastEventSequence + 1 + i,
          eventKind: 'evidence_disputed',
          actor: 'owner',
          reasonCode: `overflow_dispute_${i}`,
          targetKey: fixture.targetKey,
          disputeLayer: 'knowledge',
          disputeStatus: 'open',
          createdAt: NOW + 11_000 + i,
        })
      }
      const overflowRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW + 12_000,
        now: NOW + 12_000,
      })
      expect(overflowRebuild.status).toBe('published')
      if (overflowRebuild.status === 'published') {
        expect(overflowRebuild.knowledge.uncertainty).toBe('unavailable')
        expect(overflowRebuild.knowledge.reasonCode).toBe('replay_scan_cap_exceeded')
        expect(overflowRebuild.support.availability).toBe('unavailable')
      }
    })
  })

  test('11. enforces non-null scoringExecution, admits valid held-out delayed outcomes with retained_promotion_ineligible, omits multi-component confidence fallback, and validates Support scores (Regressions #5, #6, #10)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx

      // Regression (#6a): missing scoringExecution (deleted / null) is rejected with 'pending_score_excluded'.
      const unscored = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 3 * DAY,
        caseSeed: 'unscored',
      })
      await ctx.db.delete(unscored.scoringExecutionId)

      const missingExecResult = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: unscored.submissionId,
        caseId: unscored.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(missingExecResult.status).toBe('excluded')
      expect(missingExecResult.reasonCode).toBe('pending_score_excluded')

      // Regression (#11a): excluded inputs above MUST NOT have created phantom learnLearnerModelState or stamped hasLearnerModelRecords!
      const stateAfterExcluded = await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first()
      const userAfterExcluded = await ctx.db.get(fixture.userDocId)
      expect(stateAfterExcluded).toBeNull()
      expect(userAfterExcluded?.hasLearnerModelRecords).toBeUndefined()

      // Regression (#10): recordSupportObservationInTx strips unverified score-derived fields when scoringExecution is missing.
      const unverifiedSupport = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        submissionId: unscored.submissionId,
        caseId: unscored.caseId,
        componentKey: 'c1',
        usedSubstantiveHelp: true,
        passed: false,
        misconceptionTags: ['sign-error'],
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(unverifiedSupport.status).toBe('admitted')
      if (unverifiedSupport.status === 'admitted') {
        const storedLink = await ctx.db.get(unverifiedSupport.observationLinkId)
        expect(storedLink?.usedSubstantiveHelp).toBe(true)
        expect(storedLink?.passed).toBeUndefined()
        expect(storedLink?.misconceptionTags).toBeUndefined()
      }

      // When no non-score signal remains (canonical assistance unknown, no confidence) and score is unverified, Support excludes completely.
      const unscoredOnlyScore = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        caseSeed: 'unscored-sup-only',
        assistanceState: 'unknown',
      })
      await ctx.db.delete(unscoredOnlyScore.scoringExecutionId)
      const excludedSupport = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        submissionId: unscoredOnlyScore.submissionId,
        caseId: unscoredOnlyScore.caseId,
        componentKey: 'c1',
        usedSubstantiveHelp: 'unknown',
        passed: false,
        misconceptionTags: ['sign-error'],
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(excludedSupport.status).toBe('excluded')
      expect(excludedSupport.reasonCode).toBe('unverified_support_score_excluded')

      // Regression (#6b): valid held-out delayed outcome with measurementEligible=true and retained_promotion_ineligible IS admitted.
      const delayedHeldOut = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        caseSeed: 'delayed-held-out',
        masteryEligible: false,
        measurementEligible: true,
        exclusionReasons: [LEARN_V2_RETAINED_PROMOTION_INELIGIBLE],
      })
      const admittedHeldOut = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: delayedHeldOut.submissionId,
        scoringExecutionId: delayedHeldOut.scoringExecutionId,
        caseId: delayedHeldOut.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: true,
        availableAtUtcMs: NOW,
        now: NOW,
      })
      expect(admittedHeldOut.status).toBe('admitted')

      // Regression (#5): multi-component (m > 1) observation omits submission-level submission.confidence fallback.
      const multiSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 1 * DAY,
        caseSeed: 'multi-conf',
        confidence: 5,
      })
      const multiLink = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: multiSub.submissionId,
        scoringExecutionId: multiSub.scoringExecutionId,
        caseId: multiSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(multiLink.status).toBe('admitted')
      if (multiLink.status === 'admitted') {
        const storedMulti = await ctx.db.get(multiLink.observationLinkId)
        expect(storedMulti?.confidenceRating).toBeUndefined()
      }
    })
  })

  test('12. breaks same-ms disable/re-enable ties by sequence and prevents refilling withdrawn 1/m roster slots (Regressions #8, #11)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const ensured = await ensureLearnerModelStateInTx(mctx, fixture.userId, { now: NOW - 10_000 })
      expect(ensured.status).toBe('ready')
      if (ensured.status !== 'ready') return

      // Regression (#8): same-ms model_disabled (seq 1) followed by model_reenabled (seq 2) at exact same timestamp.
      const sameMs = NOW - 5_000
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: 1,
        eventKind: 'model_disabled',
        actor: 'owner',
        reasonCode: 'pause_same_ms',
        createdAt: sameMs,
      })
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: 2,
        eventKind: 'model_reenabled',
        actor: 'owner',
        reasonCode: 'resume_same_ms',
        createdAt: sameMs,
      })
      await ctx.db.patch(ensured.state._id, {
        enabled: true,
        useEpoch: 2,
        disabledAtUtcMs: sameMs,
        reenabledAtUtcMs: sameMs,
        lastEventSequence: 2,
        updatedAt: sameMs,
      })

      const subAtSameMs = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: sameMs,
        caseSeed: 'same-ms-resume',
      })
      const admittedAtSameMs = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: subAtSameMs.submissionId,
        scoringExecutionId: subAtSameMs.scoringExecutionId,
        caseId: subAtSameMs.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(admittedAtSameMs.status).toBe('admitted')

      // Regression (#11b): add c2 of m=2, withdraw c2, then verify neither c2 nor a new c3 can refill the withdrawn 1/2 slot!
      const c2 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: subAtSameMs.submissionId,
        scoringExecutionId: subAtSameMs.scoringExecutionId,
        caseId: subAtSameMs.caseId,
        componentKey: 'c2',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(c2.status).toBe('admitted')
      if (c2.status === 'admitted') {
        await ctx.db.patch(c2.observationLinkId, {
          status: 'withdrawn',
          invalidatedAt: NOW,
          invalidationReason: 'withdrawn_slot_test',
        })
      }

      const refillSameKey = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: subAtSameMs.submissionId,
        scoringExecutionId: subAtSameMs.scoringExecutionId,
        caseId: subAtSameMs.caseId,
        componentKey: 'c2',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(refillSameKey.status).toBe('excluded')
      expect(refillSameKey.reasonCode).toBe('component_slot_withdrawn')

      const refillNewKey = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: subAtSameMs.submissionId,
        scoringExecutionId: subAtSameMs.scoringExecutionId,
        caseId: subAtSameMs.caseId,
        componentKey: 'c3',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(refillNewKey.status).toBe('excluded')
      expect(refillNewKey.reasonCode).toBe('component_roster_exhausted')
    })
  })

  test('13. does not materialize state or hasLearnerModelRecords when linkConceptObservationForOwnerInTx excludes (mapping_revision_changed / inactive concept), and clears unverified scoringExecutionId on non-score Support links (Round 2 Regressions)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        caseSeed: 'r2-rev-mismatch',
      })

      // Round 2 #1a: Knowledge observation rejected by linkConceptObservationForOwnerInTx (mapping_revision_changed)
      // MUST NOT create learnLearnerModelState or set users.hasLearnerModelRecords.
      const knowledgeRevMismatch = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        expectedMappingRevision: 999,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(knowledgeRevMismatch.status).toBe('excluded')
      expect(knowledgeRevMismatch.reasonCode).toBe('mapping_revision_changed')

      // Round 2 #1b: Support observation rejected by linkConceptObservationForOwnerInTx (mapping_revision_changed)
      // MUST NOT create learnLearnerModelState or set users.hasLearnerModelRecords.
      const supportRevMismatch = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        expectedMappingRevision: 999,
        submissionId: sub1.submissionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        usedSubstantiveHelp: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(supportRevMismatch.status).toBe('excluded')
      expect(supportRevMismatch.reasonCode).toBe('mapping_revision_changed')

      // Round 2 #1c: Inactive concept exclusion ALSO leaves state null & hasLearnerModelRecords unset.
      await ctx.db.patch(fixture.conceptId, { status: 'archived', updatedAt: NOW })
      const inactiveConcept = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(inactiveConcept.status).toBe('excluded')
      expect(inactiveConcept.reasonCode).toBe('concept_not_active')

      const stateAfterExclusions = await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first()
      const userAfterExclusions = await ctx.db.get(fixture.userDocId)
      expect(stateAfterExclusions).toBeNull()
      expect(userAfterExclusions?.hasLearnerModelRecords).toBeUndefined()

      // Restore concept to active for Round 2 #2 check.
      await ctx.db.patch(fixture.conceptId, { status: 'active', updatedAt: NOW })

      // Round 2 #2: Support observation passed with an unverified scoringExecutionId and NO score-derived fields
      // (help/confidence only) MUST clear scoringExecutionId before persisting the observation link.
      const unverifiedExecSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 1 * DAY,
        caseSeed: 'r2-unverified-exec',
        scoringOutcome: 'reconciliation_required',
        confidence: 4,
      })
      const supportHelpOnly = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        submissionId: unverifiedExecSub.submissionId,
        scoringExecutionId: unverifiedExecSub.scoringExecutionId,
        caseId: unverifiedExecSub.caseId,
        componentKey: 'c1',
        usedSubstantiveHelp: true,
        confidenceRating: 4,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(supportHelpOnly.status).toBe('admitted')
      if (supportHelpOnly.status === 'admitted') {
        const storedLink = await ctx.db.get(supportHelpOnly.observationLinkId)
        expect(storedLink?.usedSubstantiveHelp).toBe(true)
        expect(storedLink?.confidenceRating).toBe(4)
        expect(storedLink?.scoringExecutionId).toBeUndefined()
      }
    })
  })

  test('14. enforces cross-target component exclusivity and canonical assessment 1/m roster budget across targets (Stage B #1)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx

      // Create a second approved exact target (`targetB`) on a second capability.
      const capB = await ensureCapabilityContractInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        contract: {
          operation: 'Compute impulse vector during collision',
          depth: 'working',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          criterionKeys: ['c1', 'c2'],
        },
        learningVoidId: fixture.learningVoidId,
        now: NOW,
      })
      const propB = await proposeConceptMappingInTx(mctx, fixture.userId, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${fixture.objectiveId}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_A,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId: fixture.objectiveId,
        conceptId: fixture.conceptId,
        capabilityId: capB.capabilityId,
        relation: 'exact',
        coveredCriterionKeys: ['c1', 'c2'],
        modelSuggestion: {
          modelVersion: 'model.v1',
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          inputDigest: DIGEST_A,
          definitionDigest: (await ctx.db.get(fixture.conceptId))!.definitionDigest,
          demandDigest: capB.demandDigest,
          confidence: 0.91,
        },
        idempotencyKey: 'propose-target-b',
        now: NOW,
      })
      await approveConceptMappingInTx(mctx, fixture.userId, {
        mode: 'existing',
        mappingId: propB.mappingId,
        expectedMappingRevision: propB.mappingRevision,
        equivalenceBasis: 'Verified second target capability.',
        idempotencyKey: 'approve-target-b',
        now: NOW,
      })

      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        caseSeed: 'cross-target-1',
      })

      // (a) Link `(sub1, c1)` to targetA (`roster=2`).
      const linkA = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(linkA.status).toBe('admitted')

      // Mapping the SAME `(sub1, c1)` to targetB MUST be excluded!
      const duplicateComponentOtherTarget = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: propB.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(duplicateComponentOtherTarget.status).toBe('excluded')
      expect(duplicateComponentOtherTarget.reasonCode).toBe('component_mapped_to_other_target')

      // (b) Linking `c2` to targetB with a mismatched roster (`roster=1` instead of frozen `roster=2`) MUST be excluded!
      const mismatchedRosterOtherTarget = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: propB.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c2',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(mismatchedRosterOtherTarget.status).toBe('excluded')
      expect(mismatchedRosterOtherTarget.reasonCode).toBe('component_roster_mismatch')

      // Linking `c2` to targetB with matching frozen `roster=2` succeeds (total across targets = 2/2 = 1 evidence unit).
      const validCrossTargetC2 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: propB.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c2',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(validCrossTargetC2.status).toBe('admitted')

      // Adding a 3rd component `c3` on targetB exceeds frozen `roster=2` across targets -> excluded!
      const exhaustedCrossTarget = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: propB.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c3',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(exhaustedCrossTarget.status).toBe('excluded')
      expect(exhaustedCrossTarget.reasonCode).toBe('component_roster_exhausted')

      // (c) Stage B Delta (#2): Withdrawn `1/m` slot on targetA CANNOT be refilled on targetB,
      // while `invalidated` (mapping revocation) remains distinct and CAN be remapped to targetB.
      const subWithdrawn = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 1 * DAY,
        caseSeed: 'cross-target-withdrawn',
      })
      const admittedOnA = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: subWithdrawn.submissionId,
        scoringExecutionId: subWithdrawn.scoringExecutionId,
        caseId: subWithdrawn.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(admittedOnA.status).toBe('admitted')
      if (admittedOnA.status === 'admitted') {
        await ctx.db.patch(admittedOnA.observationLinkId, {
          status: 'withdrawn',
          invalidatedAt: NOW,
          invalidationReason: 'withdrawn_slot_cross_target',
        })
      }
      const refillWithdrawnOnB = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: propB.mappingId,
        submissionId: subWithdrawn.submissionId,
        scoringExecutionId: subWithdrawn.scoringExecutionId,
        caseId: subWithdrawn.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(refillWithdrawnOnB.status).toBe('excluded')
      expect(refillWithdrawnOnB.reasonCode).toBe('component_slot_withdrawn')

      const subInvalidated = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 1 * DAY,
        caseSeed: 'cross-target-invalidated',
      })
      const admittedInvalidatedOnA = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: subInvalidated.submissionId,
        scoringExecutionId: subInvalidated.scoringExecutionId,
        caseId: subInvalidated.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(admittedInvalidatedOnA.status).toBe('admitted')
      if (admittedInvalidatedOnA.status === 'admitted') {
        await ctx.db.patch(admittedInvalidatedOnA.observationLinkId, {
          status: 'invalidated',
          invalidatedAt: NOW,
          invalidationReason: 'mapping_revoked_remap',
        })
      }
      const remappedInvalidatedOnB = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: propB.mappingId,
        submissionId: subInvalidated.submissionId,
        scoringExecutionId: subInvalidated.scoringExecutionId,
        caseId: subInvalidated.caseId,
        componentKey: 'c1',
        componentRosterSize: 2,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(remappedInvalidatedOnB.status).toBe('admitted')
    })
  })

  test('15. keeps healthy >64-link Support and >256-link Knowledge replays ready while failing closed on boundary ties or crowded-out scans (Stage B #2)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      await ensureLearnerModelStateInTx(mctx, fixture.userId, { now: NOW })
      const concept = (await ctx.db.get(fixture.conceptId))!
      const capability = (await ctx.db.get(fixture.capabilityId))!
      const mapping = (await ctx.db.get(fixture.mappingId))!

      // (a) Seed 33 normal 8-component assessments in [0, 30)d (264 > 256 Knowledge links & > 64 Support links)
      // with distinct timestamps so top 32 Knowledge groups (256 rows) & top 8 Support submissions (64 rows)
      // are strictly newer than their respective overflow sentinels.
      for (let g = 0; g < 33; g++) {
        const acceptedAt = NOW - (g + 1) * 3_600_000 // 1h apart, all within 33h (< 30d)
        const sub = await createAssessmentSubmissionInTx(mctx, fixture, {
          acceptedAt,
          caseSeed: `dense-${g}`,
        })
        for (let c = 0; c < 8; c++) {
          await ctx.db.insert('learnConceptObservationLinks', {
            userId: fixture.userId,
            policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
            targetKey: fixture.targetKey,
            conceptId: concept._id,
            conceptRevision: concept.currentRevision,
            capabilityId: capability._id,
            capabilityDemandDigest: capability.demandDigest,
            mappingId: mapping._id,
            mappingRevision: mapping.mappingRevision,
            mappingEpoch: mapping.mappingEpoch,
            useKind: 'knowledge',
            status: 'admitted',
            learningVoidId: fixture.learningVoidId,
            blueprintRevisionId: fixture.blueprintRevisionId,
            objectiveId: fixture.objectiveId,
            submissionId: sub.submissionId,
            scoringExecutionId: sub.scoringExecutionId,
            caseId: sub.caseId,
            componentKey: `c${c + 1}`,
            componentRosterSize: 8,
            passed: true,
            usedSubstantiveHelp: false,
            heldOutMeasurement: false,
            knowledgeResetEpoch: 0,
            supportResetEpoch: 0,
            acceptedAt,
            availableAt: acceptedAt,
            createdAt: acceptedAt,
          })
        }
      }

      const healthyRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(healthyRebuild.status).toBe('published')
      if (healthyRebuild.status !== 'published') return
      expect(healthyRebuild.knowledge.uncertainty).toBe('ready')
      expect(healthyRebuild.knowledge.groupCount).toBe(32)
      expect(healthyRebuild.support.availability).toBe('ready')
      expect(healthyRebuild.support.observationCount).toBe(8)

      // (b) Now add a held-out link at NOW - 1_000 (crowding the newest rows so assessment #32 splits across row 256/257
      // AND assessment #8 splits across row 64/65 -> boundary timestamp equals sentinel!).
      const crowdSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 1_000,
        caseSeed: 'crowd-held-out',
      })
      await ctx.db.insert('learnConceptObservationLinks', {
        userId: fixture.userId,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        targetKey: fixture.targetKey,
        conceptId: concept._id,
        conceptRevision: concept.currentRevision,
        capabilityId: capability._id,
        capabilityDemandDigest: capability.demandDigest,
        mappingId: mapping._id,
        mappingRevision: mapping.mappingRevision,
        mappingEpoch: mapping.mappingEpoch,
        useKind: 'knowledge',
        status: 'admitted',
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId: fixture.objectiveId,
        submissionId: crowdSub.submissionId,
        scoringExecutionId: crowdSub.scoringExecutionId,
        caseId: crowdSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        usedSubstantiveHelp: false,
        heldOutMeasurement: true,
        knowledgeResetEpoch: 0,
        supportResetEpoch: 0,
        acceptedAt: NOW - 1_000,
        availableAt: NOW - 1_000,
        createdAt: NOW - 1_000,
      })

      const crowdedRebuild = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(crowdedRebuild.status).toBe('published')
      if (crowdedRebuild.status !== 'published') return
      expect(crowdedRebuild.knowledge.uncertainty).toBe('unavailable')
      expect(crowdedRebuild.knowledge.reasonCode).toBe('replay_scan_cap_exceeded')
      expect(crowdedRebuild.support.availability).toBe('unavailable')
    })
  })

  test('16. handles Void-deleted disputed links, excludes pre-reset/held-out submission disputes, catches submission-keyed disputes without targetKey, and sets dispute expiry transition (Stage B #3 & #7)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const sub1 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 3 * DAY, caseSeed: 'd1' })
      const sub2 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 2 * DAY, caseSeed: 'd2' })
      const sub3 = await createAssessmentSubmissionInTx(mctx, fixture, { acceptedAt: NOW - 1 * DAY, caseSeed: 'd3' })

      const r1 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub1.submissionId,
        scoringExecutionId: sub1.scoringExecutionId,
        caseId: sub1.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      const r2 = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub2.submissionId,
        scoringExecutionId: sub2.scoringExecutionId,
        caseId: sub2.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      const r3HeldOut = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: sub3.submissionId,
        scoringExecutionId: sub3.scoringExecutionId,
        caseId: sub3.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: false,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: true,
        availableAtUtcMs: NOW,
        now: NOW,
      })
      expect(r1.status).toBe('admitted')
      expect(r2.status).toBe('admitted')
      expect(r3HeldOut.status).toBe('admitted')

      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first())!

      // (a) Void-deleted disputed link MUST NOT permanently brick the target!
      const deletedLinkSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 4 * DAY,
        caseSeed: 'd-void-del',
      })
      const deletedLinkRes = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: deletedLinkSub.submissionId,
        scoringExecutionId: deletedLinkSub.scoringExecutionId,
        caseId: deletedLinkSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: false,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(deletedLinkRes.status).toBe('admitted')
      const deletedLinkId = deletedLinkRes.status === 'admitted' ? deletedLinkRes.observationLinkId : null
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 1,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'void_deleted_link_dispute',
        targetKey: fixture.targetKey,
        disputeLayer: 'both',
        disputeStatus: 'open',
        disputedSubmissionId: deletedLinkSub.submissionId,
        disputedObservationLinkId: deletedLinkId!,
        createdAt: NOW,
      })
      // Simulate Void deletion removing the observation link.
      await ctx.db.delete(deletedLinkId!)

      // (b) Submission-only open dispute on a held-out submission MUST NOT leak into live_teaching!
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 2,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'held_out_submission_dispute',
        targetKey: fixture.targetKey,
        disputeLayer: 'both',
        disputeStatus: 'open',
        disputedSubmissionId: sub3.submissionId,
        createdAt: NOW,
      })

      // Neither the Void-deleted link nor the held-out submission dispute withholds live_teaching -> still 'ready'!
      const unbricked = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(unbricked.status).toBe('published')
      if (unbricked.status !== 'published') return
      expect(unbricked.knowledge.uncertainty).toBe('ready')
      expect(unbricked.openDisputeCount).toBe(0)

      // (c) Open dispute filed against `disputedSubmissionId` WITHOUT `targetKey` MUST withhold this target
      // AND persist dispute expiry (`acceptedAt + 30d` for Support / `+ 90d` for Knowledge) in `nextAgeTransitionAtUtcMs`!
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixture.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 3,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'submission_keyed_dispute_no_target',
        disputeLayer: 'knowledge',
        disputeStatus: 'open',
        disputedSubmissionId: sub2.submissionId,
        createdAt: NOW,
      })

      const withheld = await rebuildLearnerModelProjectionInTx(mctx, fixture.userId, {
        conceptId: fixture.conceptId,
        capabilityId: fixture.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(withheld.status).toBe('published')
      if (withheld.status !== 'published') return
      expect(withheld.knowledge.uncertainty).toBe('unavailable')
      expect(withheld.knowledge.reasonCode).toBe('open_dispute')
      expect(withheld.knowledge.nextAgeTransitionAtUtcMs).toBe((NOW - 2 * DAY) + 90 * DAY)
      expect(withheld.openDisputeCount).toBe(1)

      // Once the disputed observation ages past 90d, `readFencedLearnerModelProjectionInTx` flags `age_transition_elapsed`!
      const afterDisputeExpiry = await readFencedLearnerModelProjectionInTx(mctx, fixture.userId, {
        targetKey: fixture.targetKey,
        now: (NOW - 2 * DAY) + 90 * DAY,
      })
      expect(afterDisputeExpiry.status).toBe('unavailable')
      expect(afterDisputeExpiry.reasonCode).toBe('age_transition_elapsed')
    })
  })

  test('17. requires canonical verdict & ADAPTIVE_MISCONCEPTION_TAGS, locks authoritative usedSubstantiveHelp, and fails closed on reset scan overflow (Stage B #4, #5, #6)', async () => {
    const fixture = await seedFixture()

    await fixture.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx

      // Stage B #4a: Missing `verdict` on validated scoringExecution is rejected by Knowledge ingestion.
      const noVerdictSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 4 * DAY,
        caseSeed: 'no-verdict',
        omitVerdict: true,
      })
      const rejectedNoVerdict = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: noVerdictSub.submissionId,
        scoringExecutionId: noVerdictSub.scoringExecutionId,
        caseId: noVerdictSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(rejectedNoVerdict.status).toBe('excluded')
      expect(rejectedNoVerdict.reasonCode).toBe('pending_score_excluded')

      // Stage B #4b: Arbitrary or unverified caller misconceptionTags are stripped; ONLY tags present in
      // BOTH `ADAPTIVE_MISCONCEPTION_TAGS` AND `scoringExecution.verdict.misconceptionTags` are persisted!
      const verifiedTagSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 3 * DAY,
        caseSeed: 'verified-tags',
        verdictMisconceptionTags: ['missing_required_step'],
      })
      const admittedWithStrippedTags = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        submissionId: verifiedTagSub.submissionId,
        scoringExecutionId: verifiedTagSub.scoringExecutionId,
        caseId: verifiedTagSub.caseId,
        componentKey: 'c1',
        passed: false,
        misconceptionTags: ['missing_required_step', 'unsupported_claim', 'arbitrary-fake-tag'],
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(admittedWithStrippedTags.status).toBe('admitted')
      if (admittedWithStrippedTags.status === 'admitted') {
        const stored = await ctx.db.get(admittedWithStrippedTags.observationLinkId)
        expect(stored?.misconceptionTags).toEqual(['missing_required_step'])
      }

      // Stage B #5: Caller `usedSubstantiveHelp: false` CANNOT override canonical `'assisted'` or `'unknown'`!
      const assistedSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 2 * DAY,
        caseSeed: 'auth-help-assisted',
        assistanceState: 'assisted',
      })
      const assistedRec = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        submissionId: assistedSub.submissionId,
        caseId: assistedSub.caseId,
        componentKey: 'c1',
        usedSubstantiveHelp: false,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(assistedRec.status).toBe('admitted')
      if (assistedRec.status === 'admitted') {
        const stored = await ctx.db.get(assistedRec.observationLinkId)
        expect(stored?.usedSubstantiveHelp).toBe(true)
      }

      const unknownHelpSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW - 1 * DAY,
        caseSeed: 'auth-help-unknown',
        assistanceState: 'unknown',
      })
      const unknownHelpRec = await recordSupportObservationInTx(mctx, fixture.userId, {
        mappingId: fixture.mappingId,
        submissionId: unknownHelpSub.submissionId,
        caseId: unknownHelpSub.caseId,
        componentKey: 'c1',
        usedSubstantiveHelp: false,
        heldOutMeasurement: false,
        now: NOW,
      })
      expect(unknownHelpRec.status).toBe('admitted')
      if (unknownHelpRec.status === 'admitted') {
        const stored = await ctx.db.get(unknownHelpRec.observationLinkId)
        expect(stored?.usedSubstantiveHelp).toBe('unknown')
      }

      // Stage B #6: > 64 reset events after `acceptedAt` without `explicitPin` fails closed (`reset_epoch_scan_cap_exceeded`).
      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixture.userId))
        .first())!
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('learnLearnerModelEvents', {
          userId: fixture.userId,
          policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
          sequence: state.lastEventSequence + 1 + i,
          eventKind: 'knowledge_reset',
          actor: 'owner',
          reasonCode: `reset_${i}`,
          createdAt: NOW + 1_000 + i,
        })
      }
      await ctx.db.patch(state._id, {
        knowledgeResetEpoch: 65,
        lastEventSequence: state.lastEventSequence + 65,
        updatedAt: NOW + 2_000,
      })

      const oldSub = await createAssessmentSubmissionInTx(mctx, fixture, {
        acceptedAt: NOW,
        caseSeed: 'reset-overflow',
      })
      const resetOverflowResult = await recordKnowledgeObservationInTx(mctx, fixture.userId, {
        signalKind: 'canonical_scored_assessment',
        mappingId: fixture.mappingId,
        submissionId: oldSub.submissionId,
        scoringExecutionId: oldSub.scoringExecutionId,
        caseId: oldSub.caseId,
        componentKey: 'c1',
        componentRosterSize: 1,
        passed: true,
        t0Backed: true,
        assessedCapability: true,
        completePins: true,
        heldOutMeasurement: false,
        now: NOW + 3_000,
      })
      expect(resetOverflowResult.status).toBe('excluded')
      expect(resetOverflowResult.reasonCode).toBe('reset_epoch_scan_cap_exceeded')
    })
  })

  test('18. isolates cross-layer disputedSubmissionId expiry transitions between Knowledge and Support (Stage B Delta #1)', async () => {
    // Case A: older Support-only dispute + newer Knowledge-only dispute -> Knowledge expiry NOT polluted by older Support dispute.
    const fixtureA = await seedFixture()
    await fixtureA.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const olderAcceptedAt = NOW - 5 * DAY
      const newerAcceptedAt = NOW - 1 * DAY
      const subOlder = await createAssessmentSubmissionInTx(mctx, fixtureA, { acceptedAt: olderAcceptedAt, caseSeed: 'cl-a-old' })
      const subNewer = await createAssessmentSubmissionInTx(mctx, fixtureA, { acceptedAt: newerAcceptedAt, caseSeed: 'cl-a-new' })

      for (const sub of [subOlder, subNewer]) {
        const res = await recordKnowledgeObservationInTx(mctx, fixtureA.userId, {
          signalKind: 'canonical_scored_assessment',
          mappingId: fixtureA.mappingId,
          submissionId: sub.submissionId,
          scoringExecutionId: sub.scoringExecutionId,
          caseId: sub.caseId,
          componentKey: 'c1',
          componentRosterSize: 1,
          passed: true,
          t0Backed: true,
          assessedCapability: true,
          completePins: true,
          heldOutMeasurement: false,
          now: NOW,
        })
        expect(res.status).toBe('admitted')
      }

      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixtureA.userId))
        .first())!
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixtureA.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 1,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'older_support_only',
        targetKey: fixtureA.targetKey,
        disputeLayer: 'support',
        disputeStatus: 'open',
        disputedSubmissionId: subOlder.submissionId,
        createdAt: NOW,
      })
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixtureA.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 2,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'newer_knowledge_only',
        targetKey: fixtureA.targetKey,
        disputeLayer: 'knowledge',
        disputeStatus: 'open',
        disputedSubmissionId: subNewer.submissionId,
        createdAt: NOW,
      })

      const rebuilt = await rebuildLearnerModelProjectionInTx(mctx, fixtureA.userId, {
        conceptId: fixtureA.conceptId,
        capabilityId: fixtureA.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(rebuilt.status).toBe('published')
      if (rebuilt.status !== 'published') return
      expect(rebuilt.knowledge.uncertainty).toBe('unavailable')
      expect(rebuilt.support.availability).toBe('unavailable')
      // Knowledge expiry MUST match newerAcceptedAt + 90d (NOT olderAcceptedAt + 90d!).
      expect(rebuilt.knowledge.nextAgeTransitionAtUtcMs).toBe(newerAcceptedAt + 90 * DAY)
      const projA = await ctx.db.get(rebuilt.projectionId)
      expect(projA?.nextAgeTransitionAtUtcMs).toBe(olderAcceptedAt + 30 * DAY)
    })

    // Case B: older Knowledge-only dispute + newer Support-only dispute -> Support expiry NOT polluted by older Knowledge dispute.
    const fixtureB = await seedFixture()
    await fixtureB.t.run(async (ctx) => {
      const mctx = ctx as MutationCtx
      const olderAcceptedAt = NOW - 5 * DAY
      const newerAcceptedAt = NOW - 1 * DAY
      const subOlder = await createAssessmentSubmissionInTx(mctx, fixtureB, { acceptedAt: olderAcceptedAt, caseSeed: 'cl-b-old' })
      const subNewer = await createAssessmentSubmissionInTx(mctx, fixtureB, { acceptedAt: newerAcceptedAt, caseSeed: 'cl-b-new' })

      for (const sub of [subOlder, subNewer]) {
        const res = await recordKnowledgeObservationInTx(mctx, fixtureB.userId, {
          signalKind: 'canonical_scored_assessment',
          mappingId: fixtureB.mappingId,
          submissionId: sub.submissionId,
          scoringExecutionId: sub.scoringExecutionId,
          caseId: sub.caseId,
          componentKey: 'c1',
          componentRosterSize: 1,
          passed: true,
          t0Backed: true,
          assessedCapability: true,
          completePins: true,
          heldOutMeasurement: false,
          now: NOW,
        })
        expect(res.status).toBe('admitted')
      }

      const state = (await mctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', fixtureB.userId))
        .first())!
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixtureB.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 1,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'older_knowledge_only',
        targetKey: fixtureB.targetKey,
        disputeLayer: 'knowledge',
        disputeStatus: 'open',
        disputedSubmissionId: subOlder.submissionId,
        createdAt: NOW,
      })
      await ctx.db.insert('learnLearnerModelEvents', {
        userId: fixtureB.userId,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: state.lastEventSequence + 2,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        reasonCode: 'newer_support_only',
        targetKey: fixtureB.targetKey,
        disputeLayer: 'support',
        disputeStatus: 'open',
        disputedSubmissionId: subNewer.submissionId,
        createdAt: NOW,
      })

      const rebuilt = await rebuildLearnerModelProjectionInTx(mctx, fixtureB.userId, {
        conceptId: fixtureB.conceptId,
        capabilityId: fixtureB.capabilityId,
        asOfUtcMs: NOW,
        now: NOW,
      })
      expect(rebuilt.status).toBe('published')
      if (rebuilt.status !== 'published') return
      expect(rebuilt.knowledge.uncertainty).toBe('unavailable')
      expect(rebuilt.support.availability).toBe('unavailable')
      expect(rebuilt.knowledge.nextAgeTransitionAtUtcMs).toBe(olderAcceptedAt + 90 * DAY)
      // Support expiry MUST match newerAcceptedAt + 30d (NOT olderAcceptedAt + 30d!), so projection transition is newerAcceptedAt + 30d.
      const projB = await ctx.db.get(rebuilt.projectionId)
      expect(projB?.nextAgeTransitionAtUtcMs).toBe(newerAcceptedAt + 30 * DAY)
    })
  })
})
