/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import type { FunctionArgs } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import schema from './schema'
import { LEARN_V2_REVISION_REPLACEMENT_VERSION } from '../shared/learn-v2-progression-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_RESPONSE_CONTEXT_VERSION } from '../shared/learn-v2-responses'
import { legacyScoringModules } from '../tests/fixtures/learn-v2-legacy-scoring'
import type { MutationCtx } from './_generated/server'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from './lib/learnV2TeachingExecution'
import {
  bumpVoidReplacementGuardRevision,
  evaluateRevisionReplacementGuard,
  isPhaseDProgressionEnabled,
  isRevisionReplacementGuardActive,
  readCompletedHistoryProjection,
  registerEarnedObligation,
  registerProtectedWorkLink,
} from './lib/learnV2RevisionReplacement'
import {
  registerSessionAdmittedProtectedWork,
  routeScoredFollowUpObligation,
  settleOpportunityProtectedWorkAndObligations,
} from './learnV2Mastery'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

function buildTreatmentEpoch(epochId = 'd6-treatment-epoch-v1') {
  const [CONTRACT] = LEARN_TEACHING_CONTRACTS
  const snapshot = {
    epochId,
    arm: 'treatment' as const,
    supportedContracts: [CONTRACT],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'prerequisite.fixture.v1',
      calibration: 'calibration.fixture.v1',
      learnerBrief: 'learner-brief.fixture.v1',
      practiceExposure: 'practice-exposure.fixture.v1',
      candidateCoverage: 'candidate-coverage.fixture.v1',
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
    measurementProtocol: null,
  }
  const treatmentEpoch = learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
  const expectedRef = {
    version: 'learn-v2.teaching-execution.v1' as const,
    kind: 'treatment' as const,
    epochId: treatmentEpoch.epochId,
    digest: treatmentEpoch.digest,
  }
  return { CONTRACT, treatmentEpoch, expectedRef }
}

const flags = vi.hoisted(() => ({
  hasEpochs: false,
  approvedEpochs: [] as LearnTeachingEpoch[],
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  responses: false,
  scoring: false,
  delivery: false,
  scorer: null as {
    registry: Awaited<ReturnType<typeof createLearnScorerRegistry>>
    saved: Awaited<ReturnType<typeof sealLearnScorerConfiguration>> | null
  } | null,
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return flags.hasEpochs
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  const lookup = (epochId: string, digest: string) =>
    actual.buildLearnTeachingEpochRegistry(flags.approvedEpochs).lookup(epochId, digest)
  return {
    ...actual,
    get APPROVED_LEARN_TEACHING_EPOCHS() {
      return flags.approvedEpochs
    },
    FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: {
      get size() {
        return flags.approvedEpochs.length
      },
      lookup,
    },
    getFrozenLearnTeachingEpoch: lookup,
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return flags.phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return flags.phaseDCanvasAdmission
      },
    },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      enrollment: false,
      reports: false,
      todayCanvasChecks: false,
      get responses() {
        return flags.responses
      },
      get scoring() {
        return flags.scoring
      },
      get delivery() {
        return flags.delivery
      },
    },
  }
})
vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    HAS_PHASE_E_CAPABILITIES: false,
    LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(actual.LEARN_PHASE_E_CAPABILITIES).map(k => [k, false])),
  }
})
vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    HAS_PHASE_G_CAPABILITIES: false,
    LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(k => [k, false])),
  }
})

vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async () => {
    if (!flags.scorer) {
      const def = {
        configurationId: 'd6.test.scorer.v1',
        configurationVersion: 'd6.test.scorer.v1',
        kind: 'legacy_baseline' as const,
        requestedModel: 'openai/gpt-4o-mini',
        endpoint: null,
        identity: {
          mappingVersion: 'd6.identity.v1',
          canonicalModel: 'openai/gpt-4o-mini',
          family: 'gpt-4o',
          snapshotAssurance: 'documented_snapshot' as const,
          verifiedReturnedModels: ['openai/gpt-4o-mini'],
        },
      }
      const sealed = await sealLearnScorerConfiguration(def)
      const registry = await createLearnScorerRegistry({
        epoch: 'd6.test.epoch.v1',
        configurations: [{ definition: def, expectedDigest: sealed.binding.configurationDigest }],
        legacyAllowlist: [def.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved: sealed }
    }
    return flags.scorer
  },
}))

const modules = { ...import.meta.glob('./**/*.ts'), ...legacyScoringModules }
const OWNER = { tokenIdentifier: 'https://auth.example.com|d6-owner', name: 'D6 Owner' }
const FOREIGN = { tokenIdentifier: 'https://auth.example.com|d6-foreign', name: 'D6 Foreign' }
const BASE_NOW = Date.UTC(2030, 8, 15, 12, 0, 0)
const TIMEZONE = 'America/Toronto'

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Answer directly from the accepted source evidence.',
  passingScorePercent: 80 as const,
  criteria: [{ key: 'correct', description: 'Matches pinned evidence.', weightPercent: 100 }],
}

function schedulingInput(overrides: Partial<FunctionArgs<typeof api.learnV2Plans.createPlanPreview>['schedulingInput']> = {}) {
  return {
    version: 'learn-v2.schedule-input.v1' as const,
    timezone: TIMEZONE,
    startLocalDate: '2030-09-16',
    targetLocalDate: '2030-10-15',
    sessionMinutes: 30,
    minRestMinutes: 0,
    availability: [
      { weekday: 1, start: '09:00', end: '13:00' },
      { weekday: 2, start: '09:00', end: '13:00' },
      { weekday: 3, start: '09:00', end: '13:00' },
      { weekday: 4, start: '09:00', end: '13:00' },
      { weekday: 5, start: '09:00', end: '13:00' },
    ],
    blackoutDates: [] as string[],
    reviewIntervalsDays: [1],
    ...overrides,
  }
}

function editedCandidate(
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
  label = 'Replaced',
): FunctionArgs<typeof api.learnV2MapCalibration.replaceDraftMap>['candidate'] {
  return {
    version: 'learn-v2.blueprint-candidate.v1' as const,
    generatorVersion: 'human-map-editor.v1',
    milestones: Array.from({ length: 3 }, (_, index) => ({
      key: `milestone-${index + 1}`,
      order: index,
      title: `${label} milestone ${index + 1}`,
    })),
    objectives: Array.from({ length: 6 }, (_, index) => ({
      key: `objective-${index + 1}`,
      milestoneKey: `milestone-${Math.floor(index / 2) + 1}`,
      order: index,
      title: `${label} objective ${index + 1}`,
      capability: `${label} capability ${index + 1}`,
      estimatedMinutes: 25,
      depth: 'working' as const,
      coverage: 'strong' as const,
      sourceSnapshotIds: [sourceSnapshotId],
      gapSourceSnapshotIds: [],
      prerequisiteObjectiveKeys: index === 0 ? [] : [`objective-${index}`],
    })),
  }
}

function extractConvexErrorData(error: unknown): Record<string, unknown> | null {
  if (error instanceof ConvexError && error.data && typeof error.data === 'object') {
    return error.data as Record<string, unknown>
  }
  if (error && typeof error === 'object' && 'data' in error && error.data && typeof error.data === 'object') {
    return error.data as Record<string, unknown>
  }
  return null
}

async function expectDeferred(
  promise: Promise<unknown>,
  expectedReasonCodes?: string[],
): Promise<Record<string, unknown>> {
  let caught: unknown
  try {
    await promise
  }
  catch (error) {
    caught = error
  }
  expect(caught).toBeDefined()
  const data = extractConvexErrorData(caught)
  expect(data).toMatchObject({
    status: 'blocked',
    code: 'revision_replacement_deferred',
    policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
  })
  if (expectedReasonCodes) {
    expect(data?.reasonCodes).toEqual(expect.arrayContaining(expectedReasonCodes))
  }
  return data!
}

function enablePhaseD(opts: { responses?: boolean, scoring?: boolean, delivery?: boolean, canvas?: boolean } = {}) {
  flags.hasEpochs = true
  flags.phaseDAdmission = true
  flags.phaseDCanvasAdmission = opts.canvas ?? false
  flags.responses = opts.responses ?? false
  flags.scoring = opts.scoring ?? false
  flags.delivery = opts.delivery ?? false
}

function resetFlags() {
  flags.hasEpochs = false
  flags.approvedEpochs = []
  flags.phaseDAdmission = false
  flags.phaseDCanvasAdmission = false
  flags.responses = false
  flags.scoring = false
  flags.delivery = false
}

const BASE_MEASUREMENT = {
  userId: OWNER.tokenIdentifier,
  storageVersion: 'learn-v2.measurement-storage.v1' as const,
  createdAt: BASE_NOW,
}

const TEST_SCORING_BINDING = {
  kind: 'model' as const,
  configurationId: 'd6.test.scorer.v1',
  configurationVersion: 'd6.test.scorer.v1',
  configurationDigest: 'a'.repeat(64),
  requestedModel: 'openai/gpt-4o-mini',
  routingMode: 'legacy_auto' as const,
  endpoint: null,
  scorerVersion: 'learn-v2.mastery-scorer.v1',
  promptVersion: 'prompt.v1',
  responseSchemaVersion: 'verdict.v1',
  parserVersion: 'parser.v1',
  guardVersion: 'guard.v1',
  thresholdVersion: 'threshold.v1',
  thresholdPercent: 80 as const,
  transitionVersion: 'learn-v2.mastery-transition.v1' as const,
}

function makeTestClock(
  horizonDays: 7 | 30,
  openAt: number,
  closeAt: number,
  overrides: { anchorAt?: number, dueLocalDate?: string } = {},
) {
  return {
    protocolVersion: 'protocol.v1',
    schedulingPolicyVersion: 'sched.v1',
    anchorKind: 'sealed_cold',
    anchorEventId: 'anchor-1',
    anchorAt: overrides.anchorAt ?? BASE_NOW,
    horizonDays,
    timezone: TIMEZONE,
    dueLocalDate: overrides.dueLocalDate ?? (horizonDays === 7 ? '2030-09-23' : '2030-10-16'),
    dueAt: openAt,
    openAt,
    closeAt,
  }
}

async function seedFrozenAssignment(
  ctx: Pick<MutationCtx, 'db'>,
  params: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    blueprintRecordRevision: number
    objectiveId: Id<'learnObjectives'>
    assignmentKey: string
    admitted: boolean
  },
) {
  const capability = {
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    blueprintRecordRevision: params.blueprintRecordRevision,
    assessmentContractVersion: ASSESSMENT_CONTRACT.version,
    assessmentContractDigest: 'd'.repeat(64),
    depth: 'working' as const,
  }
  if (!params.admitted) {
    const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
      ...BASE_MEASUREMENT,
      ...capability,
      evidenceStatus: 'available',
      assignmentKey: params.assignmentKey,
      epoch: 'd6-epoch',
      baselineSha: 'b'.repeat(40),
      flow: 'v2_today',
      entryPoint: 'today',
      cohortVersion: 'v1',
      historyStatus: 'prospectively_unexposed',
      historyBasisVersion: 'history.v1',
      instrumentationEpoch: 'd6-epoch',
      exclusionReasons: ['contingent_capacity_only'],
      status: 'not_admitted',
      protocolStatus: 'protocol_not_frozen',
      reasonCode: 'contingent_capacity',
    })
    return { assignmentId, itemPins: undefined }
  }
  const jobId = await ctx.db.insert('learnJobs', {
    userId: OWNER.tokenIdentifier,
    learningVoidId: params.learningVoidId,
    type: 'measurement_fixture',
    status: 'succeeded',
    revision: 1,
    idempotencyKey: `job-${params.assignmentKey}`,
  })
  const familyId = await ctx.db.insert('learnMeasurementFamilies', {
    ...BASE_MEASUREMENT,
    ...capability,
    evidenceStatus: 'available',
    familyKey: `fam-${params.assignmentKey}`,
    revision: 1,
    recordRevision: 1,
    equivalenceVersion: 'eq.v1',
    equivalenceDescriptor: {
      operation: 'apply',
      contentCoverage: 'one rule',
      transferDemand: 'new case',
      responseModality: 'text',
      scoreScale: 'percent_0_100',
      criteriaDigest: 'c'.repeat(64),
      thresholdVersion: 'threshold.v1',
      rationale: 'Fixture family',
      difficultyPrior: 'unknown',
    },
    coreFormCount: 3,
    totalFormCount: 3,
    validationArtifactDigest: 'v'.repeat(64),
    status: 'quarantined',
    reasonCode: 'fixture',
  })
  const caseId = await ctx.db.insert('learnAssessmentCases', {
    ...BASE_MEASUREMENT,
    caseKey: `case-${params.assignmentKey}`,
    scenarioFingerprint: 's'.repeat(64),
    solutionFingerprint: 'p'.repeat(64),
    identityPolicyVersion: 'id.v1',
    usageClass: 'unknown',
  })
  const itemId = await ctx.db.insert('learnMeasurementItems', {
    ...BASE_MEASUREMENT,
    ...capability,
    evidenceStatus: 'available',
    familyId,
    familyRevision: 1,
    itemKey: `item-${params.assignmentKey}`,
    revision: 1,
    caseId,
    formLabel: 'A',
    reserve: false,
    prompt: 'Measurement prompt A',
    promptDigest: 'm'.repeat(64),
    responseSpec: { kind: 'bounded_rubric', version: 'resp.v1', maxCodeUnits: 12000 },
    scoringSpecRevision: 1,
    scoringSpecDigest: 'k'.repeat(64),
    generatorVersion: 'gen.v1',
    generationJobId: jobId,
    inputDigest: 'i'.repeat(64),
    catalogRevision: 1,
    supportManifestDigest: 'u'.repeat(64),
    status: 'candidate',
  })
  const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
    ...BASE_MEASUREMENT,
    ...capability,
    evidenceStatus: 'available',
    itemId,
    revision: 1,
    digest: 'k'.repeat(64),
    payload: { kind: 'bounded_rubric', keyInsufficientReason: 'Reasoning', criteria: [{ key: 'correct', description: 'Correct', weightPercent: 100 }] },
    referenceSolution: 'Reference solution',
    scoringBinding: TEST_SCORING_BINDING,
  })
  const validationId = await ctx.db.insert('learnMeasurementValidations', {
    ...BASE_MEASUREMENT,
    ...capability,
    evidenceStatus: 'available',
    subject: { kind: 'item', itemId },
    subjectRevision: 1,
    subjectDigest: 'd'.repeat(64),
    check: 'publication',
    decision: 'pass',
    reasonCode: 'fixture',
    validatorVersion: 'val.v1',
    validatorModel: null,
    promptVersion: 'pv.v1',
    harnessArtifactDigest: 'h'.repeat(64),
    comparedCatalogRevision: 1,
    corpusDigest: 'r'.repeat(64),
    coverageWatermark: 'w1',
  })
  await ctx.db.patch(familyId, { status: 'provisional_equivalent', validationId })
  await ctx.db.patch(itemId, { status: 'published', scoringSpecId, publicationValidationId: validationId })
  const itemPins = {
    itemId,
    itemRevision: 1,
    promptDigest: 'm'.repeat(64),
    caseId,
    familyId,
    familyRevision: 1,
    formLabel: 'A',
    equivalenceVersion: 'eq.v1',
    noveltyPolicyVersion: 'nov.v1',
    scoringSpecId,
    scoringSpecRevision: 1,
    scoringSpecDigest: 'k'.repeat(64),
    supportManifestDigest: 'u'.repeat(64),
    publicationValidationId: validationId,
  }
  const assignmentId = await ctx.db.insert('learnMeasurementAssignments', {
    ...BASE_MEASUREMENT,
    ...capability,
    evidenceStatus: 'available',
    assignmentKey: params.assignmentKey,
    epoch: 'd6-epoch',
    baselineSha: 'b'.repeat(40),
    flow: 'v2_today',
    entryPoint: 'today',
    cohortVersion: 'v1',
    historyStatus: 'prospectively_unexposed',
    historyBasisVersion: 'history.v1',
    instrumentationEpoch: 'd6-epoch',
    exclusionReasons: [],
    status: 'admitted',
    protocolStatus: 'frozen',
    responseKind: 'bounded_rubric',
    familyId,
    familyRevision: 1,
    allocation: { kind: 'three_case', order: 'ABC', cold: itemPins, day7: itemPins, day30: itemPins },
    randomizationSeed: 'seed-1',
    allocationVersion: 'alloc.v1',
    sequenceIndex: 0,
    protocolVersion: 'protocol.v1',
    schedulingPolicyVersion: 'sched.v1',
    enrollmentAt: BASE_NOW,
    enrollmentTimezone: TIMEZONE,
    anchorKind: 'sealed_cold',
    anchorEventId: null,
    anchorAt: null,
    windowPolicyDigest: 'win.v1',
    scoringBinding: TEST_SCORING_BINDING,
  })
  return { assignmentId, itemPins }
}

async function seedSessionOpportunity(
  ctx: Pick<MutationCtx, 'db'>,
  params: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    blueprintRecordRevision: number
    objectiveId: Id<'learnObjectives'>
    studyPlanId: Id<'studyPlans'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySessionId: Id<'studySessions'>
    sessionContentId: Id<'sessionContent'>
    delayedCheckId: string
    phase: 'ready' | 'test_open' | 'submitted_sealed' | 'scoring_pending' | 'scored_pass' | 'scored_fail' | 'retryable_failure' | 'reconciliation_required' | 'abandoned'
    purpose:
      | { kind: 'independent_application' }
      | { kind: 'measurement_cold', assignmentId: Id<'learnMeasurementAssignments'>, protocolVersion: string }
      | { kind: 'measurement_delayed', assignmentId: Id<'learnMeasurementAssignments'>, horizonDays: 7 | 30, clock: ReturnType<typeof makeTestClock> }
    assignmentId?: Id<'learnMeasurementAssignments'>
    horizonDays?: 7 | 30
    openAt?: number
    closeAt?: number
    authoritativeAttemptId?: Id<'masteryAttempts'>
  },
) {
  const openAt = params.openAt ?? BASE_NOW
  const closeAt = params.closeAt ?? (BASE_NOW + 3_600_000)
  const caseId = await ctx.db.insert('learnAssessmentCases', {
    ...BASE_MEASUREMENT,
    caseKey: `case-opp-${params.delayedCheckId}`,
    scenarioFingerprint: 's'.repeat(64),
    solutionFingerprint: 'p'.repeat(64),
    identityPolicyVersion: 'id.v1',
    usageClass: 'unknown',
  })
  return await ctx.db.insert('learnAssessmentOpportunities', {
    ...BASE_MEASUREMENT,
    scopeKind: 'v2',
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    blueprintRecordRevision: params.blueprintRecordRevision,
    assessmentContractVersion: ASSESSMENT_CONTRACT.version,
    assessmentContractDigest: 'd'.repeat(64),
    depth: 'working',
    contextPins: {
      kind: 'session',
      studyPlanId: params.studyPlanId,
      studyPlanRevisionId: params.studyPlanRevisionId,
      planRevision: 1,
      planRecordRevision: 2,
      studySessionId: params.studySessionId,
      sessionRevision: 2,
      sessionContentId: params.sessionContentId,
      contentRevision: 1,
      contentInputDigest: 'content-digest',
      generatorVersion: 'd6-test.v1',
    },
    evidenceStatus: 'available',
    delayedCheckId: params.delayedCheckId,
    purpose: params.purpose,
    assessmentPins: {
      kind: 'session_application',
      caseId,
      promptDigest: 'p'.repeat(64),
      rubricVersion: ASSESSMENT_CONTRACT.version,
      rubricDigest: 'r'.repeat(64),
      supportManifestDigest: 'u'.repeat(64),
    },
    scoringBinding: TEST_SCORING_BINDING,
    ...(params.assignmentId ? { assignmentId: params.assignmentId } : {}),
    ...(params.horizonDays !== undefined ? { horizonDays: params.horizonDays } : {}),
    ...(params.authoritativeAttemptId ? { authoritativeAttemptId: params.authoritativeAttemptId } : {}),
    phase: params.phase,
    revision: 1,
    eligibilityPolicyVersion: 'elig.v1',
    operationalEligibility: 'eligible',
    openAt,
    closeAt,
    checkSequence: 0,
    originalSlot: true,
  })
}

async function seedSealedResponse(
  ctx: Pick<MutationCtx, 'db'>,
  params: {
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    blueprintRecordRevision: number
    objectiveId: Id<'learnObjectives'>
    studyPlanId: Id<'studyPlans'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    studySessionId: Id<'studySessions'>
    sessionContentId: Id<'sessionContent'>
    assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
    keyHash: string
  },
) {
  const exposureId = await ctx.db.insert('learnAssessmentExposures', {
    ...BASE_MEASUREMENT,
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    studySessionId: params.studySessionId,
    assessmentOpportunityId: params.assessmentOpportunityId,
    purpose: 'practice',
    status: 'granted',
    projectionDigest: 'p'.repeat(64),
    deliveryReceiptHash: 'g'.repeat(64),
    serverTime: BASE_NOW,
    policyVersion: 'disclosure.v1',
    provenanceVersion: 'grant.v1',
  })
  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
    ...BASE_MEASUREMENT,
    learningVoidId: params.learningVoidId,
    idempotencyKeyHash: params.keyHash,
    requestDigest: 'f'.repeat(64),
    commandVersion: 'accept.v1',
    result: { kind: 'rejected', reasonCode: 'fixture' },
    expiresAt: BASE_NOW + 60_000,
  })
  const oppDoc = (await ctx.db.get(params.assessmentOpportunityId))!
  const respId = await ctx.db.insert('learnResponses', {
    ...BASE_MEASUREMENT,
    scopeKind: 'v2',
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    blueprintRecordRevision: params.blueprintRecordRevision,
    assessmentContractVersion: ASSESSMENT_CONTRACT.version,
    assessmentContractDigest: 'd'.repeat(64),
    depth: 'working',
    contextPins: {
      kind: 'session',
      studyPlanId: params.studyPlanId,
      studyPlanRevisionId: params.studyPlanRevisionId,
      planRevision: 1,
      planRecordRevision: 2,
      studySessionId: params.studySessionId,
      sessionRevision: 2,
      sessionContentId: params.sessionContentId,
      contentRevision: 1,
      contentInputDigest: 'content-digest',
      generatorVersion: 'd6-test.v1',
    },
    evidenceStatus: 'available',
    acceptedAt: BASE_NOW + 1000,
    payloadDigest: 'e'.repeat(64),
    assistanceSnapshot: {
      policyVersion: 'legacy-session-assistance.v1',
      state: 'unassisted',
      assistanceRevision: 0,
      substantiveHintUsedAt: null,
      answerRevealedAt: null,
      priorExposure: 'prospectively_unexposed',
      outsideHelp: 'unknown',
      pasteObserved: 'unknown',
      focusLossObserved: 'unknown',
      instrumentationVersion: 'inst.v1',
      instrumentationProvenance: 'fixture',
    },
    validitySnapshot: {
      policyVersion: 'val.v1',
      status: 'valid',
      measurementEligible: true,
      masteryEligible: true,
      exclusionReasons: [],
    },
    bodyAvailability: 'available',
    currentEligibility: 'eligible',
    responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    disclosurePolicyVersion: 'disclosure.v1',
    receiptId,
    assessmentOpportunityId: params.assessmentOpportunityId,
    assessmentPins: oppDoc.assessmentPins,
    scoringBinding: TEST_SCORING_BINDING,
    deliveryGrantId: exposureId,
    responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
    flow: 'today',
    measurementContext: { status: 'not_enrolled' },
  })
  return { submissionId: respId, deliveryGrantId: exposureId }
}

type GuardedVoidBaseFixture = {
  t: TestConvex<typeof schema>
  owner: ReturnType<TestConvex<typeof schema>['withIdentity']>
  folderId: Id<'folders'>
  learningVoidId: Id<'learningVoids'>
  blueprintId: Id<'learnBlueprintRevisions'>
  blueprintRecordRevision: number
  voidRevision: number
  sourceIdentityId: Id<'learnSourceIdentities'>
  sourceSnapshotId: Id<'learnSourceSnapshots'>
  sourceExcerptId: Id<'learnSourceExcerpts'>
  objectiveIds: Id<'learnObjectives'>[]
}

type GuardedScheduledVoidFixture = GuardedVoidBaseFixture & {
  studyPlanId: Id<'studyPlans'>
  planRevisionId: Id<'studyPlanRevisions'>
  planRecordRevision: number
  sessions: Doc<'studySessions'>[]
  firstSessionContentId: Id<'sessionContent'> | undefined
}

async function setupGuardedVoid(opts: {
  withAcceptedPlan: true
  withReadyFirstSession?: boolean
  enableMeasurementFlags?: boolean
}): Promise<GuardedScheduledVoidFixture>
async function setupGuardedVoid(opts?: {
  withAcceptedPlan?: false
  withReadyFirstSession?: boolean
  enableMeasurementFlags?: boolean
}): Promise<GuardedVoidBaseFixture>
async function setupGuardedVoid(opts: {
  withAcceptedPlan?: boolean
  withReadyFirstSession?: boolean
  enableMeasurementFlags?: boolean
} = {}): Promise<GuardedVoidBaseFixture | GuardedScheduledVoidFixture> {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  process.env.LEARN_V2_ENABLED = 'true'
  process.env.LEARN_V2_CALIBRATION_MODEL = 'mock-calibration-model'
  enablePhaseD({
    responses: opts.enableMeasurementFlags ?? false,
    scoring: opts.enableMeasurementFlags ?? false,
    delivery: opts.enableMeasurementFlags ?? false,
  })

  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'D6 Folder' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId,
    title: 'D6 Revision Replacement Void',
    idempotencyKey: 'd6-create-void',
  })
  const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: learningVoid!._id,
    expectedVoidRevision: 1,
    idempotencyKey: 'd6-create-bp1',
  })

  const seededMap = await t.run(async (ctx) => {
    await ctx.db.patch(learningVoid!._id, { status: 'map_review' })
    await ctx.db.patch(blueprint!._id, { status: 'map_review' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: learningVoid!._id,
      origin: 'user_url',
      externalKey: 'https://example.com/d6-source',
      canonicalUrl: 'https://example.com/d6-source',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: learningVoid!._id,
      blueprintRevisionId: blueprint!._id,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      privateLocator: 'https://example.com/d6-source',
      contentHash: 'a'.repeat(64),
      createdAt: BASE_NOW,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'paragraph:1',
      excerpt: 'Authoritative source evidence for D6 testing.',
      rightsStatus: 'permitted',
    })
    const milestoneIds: Id<'learnMilestones'>[] = []
    for (let i = 0; i < 3; i++) {
      milestoneIds.push(await ctx.db.insert('learnMilestones', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: blueprint!._id,
        order: i,
        title: `Milestone ${i + 1}`,
      }))
    }
    const objectiveIds: Id<'learnObjectives'>[] = []
    for (let i = 0; i < 6; i++) {
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: blueprint!._id,
        milestoneId: milestoneIds[Math.floor(i / 2)]!,
        order: i,
        title: `Objective ${i + 1}`,
        capability: `Capability ${i + 1}`,
        estimatedMinutes: 20,
        coverage: 'strong',
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      objectiveIds.push(objectiveId)
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId,
        sourceSnapshotId,
        coverage: 'strong',
      })
    }
    return { sourceIdentityId, sourceSnapshotId, sourceExcerptId, objectiveIds }
  })

  const acceptedBp1 = await owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
    blueprintRevisionId: blueprint!._id,
    expectedRecordRevision: 1,
    expectedVoidRevision: 2,
    idempotencyKey: 'd6-accept-bp1',
  })

  if (!opts.withAcceptedPlan) {
    return {
      t,
      owner,
      folderId,
      learningVoidId: learningVoid!._id,
      blueprintId: blueprint!._id,
      blueprintRecordRevision: acceptedBp1.recordRevision,
      voidRevision: 3,
      ...seededMap,
    }
  }

  // Record 3 calibration attempts and complete calibration -> plan_review -> create/accept plan preview.
  await t.run(async (ctx) => {
    for (let i = 0; i < 3; i++) {
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: blueprint!._id,
        objectiveId: seededMap.objectiveIds[i]!,
        kind: 'calibration',
        attemptedAt: BASE_NOW,
        idempotencyKey: `d6-cal-seed-${i}`,
        serverScorePercent: 50,
        usedHint: false,
        usedReveal: false,
        confidence: 3,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: acceptedBp1.recordRevision,
        masteryStateAfter: 'learning',
        result: 'learning',
      })
    }
  })

  await owner.mutation(api.learnV2MapCalibration.completeCalibration, {
    blueprintRevisionId: blueprint!._id,
    expectedBlueprintRecordRevision: acceptedBp1.recordRevision,
    expectedVoidRevision: 3,
    idempotencyKey: 'd6-complete-cal-bp1',
  })

  const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, {
    learningVoidId: learningVoid!._id,
    blueprintRevisionId: blueprint!._id,
    expectedVoidRevision: 4,
    expectedBlueprintRecordRevision: acceptedBp1.recordRevision,
    idempotencyKey: 'd6-preview-plan1',
    schedulingInput: schedulingInput(),
  })

  const acceptedPlan = await owner.mutation(api.learnV2Plans.acceptPlanPreview, {
    studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
    expectedVoidRevision: 4,
    expectedPlanRecordRevision: 1,
    idempotencyKey: 'd6-accept-plan1',
  })

  const planRevisionId = preview._id as Id<'studyPlanRevisions'>
  const planState = await t.run(async (ctx) => {
    const planRev = (await ctx.db.get(planRevisionId))!
    const sessions = await ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planRevisionId))
      .take(20)
    let firstSessionContentId: Id<'sessionContent'> | undefined
    if (opts.withReadyFirstSession && sessions[0]) {
      const contentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier,
        studySessionId: sessions[0]._id,
        studyPlanRevisionId: planRevisionId,
        blueprintRevisionId: blueprint!._id,
        objectiveId: sessions[0].primaryObjectiveId,
        revision: 1,
        status: 'published',
        generatorVersion: 'd6-test.v1',
        assessmentRubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        createdAt: BASE_NOW,
        publishedAt: BASE_NOW,
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: 0,
        claim: 'Supported instructional claim.',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: OWNER.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceExcerptId: seededMap.sourceExcerptId,
        sourceSnapshotId: seededMap.sourceSnapshotId,
        entailment: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: 0,
        kind: 'explanation',
        content: 'Grounded explanation for objective 1.',
      })
      await ctx.db.patch(sessions[0]._id, { status: 'ready', revision: 2 })
      firstSessionContentId = contentId
    }
    return {
      studyPlanId: planRev.studyPlanId,
      sessions,
      firstSessionContentId,
    }
  })

  return {
    t,
    owner,
    folderId,
    learningVoidId: learningVoid!._id,
    blueprintId: blueprint!._id,
    blueprintRecordRevision: acceptedBp1.recordRevision,
    voidRevision: 5,
    studyPlanId: planState.studyPlanId,
    planRevisionId,
    planRecordRevision: acceptedPlan.recordRevision!,
    sessions: planState.sessions,
    firstSessionContentId: planState.firstSessionContentId,
    ...seededMap,
  }
}

async function prepareCandidateBlueprint(
  setup: {
    t: TestConvex<typeof schema>
    owner: ReturnType<TestConvex<typeof schema>['withIdentity']>
    learningVoidId: Id<'learningVoids'>
    blueprintId: Id<'learnBlueprintRevisions'>
  },
  label: string,
  keyPrefix: string,
) {
  const before = await setup.t.run(async (ctx) => {
    const voidRow = (await ctx.db.get(setup.learningVoidId))!
    const bpRow = (await ctx.db.get(setup.blueprintId))!
    return { voidRow, bpRow }
  })

  const forked = await setup.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
    blueprintRevisionId: setup.blueprintId,
    expectedRecordRevision: before.bpRow.recordRevision,
    expectedVoidRevision: before.voidRow.revision,
    idempotencyKey: `${keyPrefix}-fork`,
  })

  const afterFork = await setup.t.run(async (ctx) => {
    const voidRow = (await ctx.db.get(setup.learningVoidId))!
    const clonedSource = await ctx.db.query('learnSourceSnapshots')
      .withIndex('by_userId_and_blueprintRevisionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id))
      .first()
    return { voidRow, clonedSource: clonedSource! }
  })

  const edited = await setup.owner.mutation(api.learnV2MapCalibration.replaceDraftMap, {
    blueprintRevisionId: forked._id,
    expectedRecordRevision: forked.recordRevision,
    expectedVoidRevision: afterFork.voidRow.revision,
    idempotencyKey: `${keyPrefix}-replace`,
    candidate: editedCandidate(afterFork.clonedSource._id, label),
  })

  const finalVoid = await setup.t.run(ctx => ctx.db.get(setup.learningVoidId))
  return {
    candidateBlueprintId: forked._id,
    candidateRecordRevision: edited.recordRevision,
    voidRevision: finalVoid!.revision,
    clonedSourceId: afterFork.clonedSource._id,
  }
}

afterEach(() => {
  resetFlags()
  vi.useRealTimers()
  delete process.env.LEARN_V2_ENABLED
  delete process.env.LEARN_V2_CALIBRATION_MODEL
})

describe('Phase D6 (#455): Revision replacement deferral & transactional handoff', () => {
  test('1. Both swap/start orderings + expired in-progress session beyond calendar end defers replacement with zero side effects and stays resumable', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })

    // Verify initial guard was initialized to indexed_v1 on initial blueprint acceptance.
    const initialGuard = await setup.t.run(ctx =>
      ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .unique())
    expect(initialGuard).toMatchObject({ trackingMode: 'indexed_v1', guardRevision: 1, lastEventKind: 'initialized' })

    // Order A: Start session first on its scheduled day (real pinned start + protected work link).
    const firstSession = setup.sessions[0]!
    vi.setSystemTime(firstSession.scheduledStartAt)
    const started = await setup.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: firstSession._id,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'd6-start-s1',
    })
    expect(started).toMatchObject({ status: 'in_progress', sessionContentId: setup.firstSessionContentId })

    await setup.t.run(async (ctx) => {
      await registerSessionAdmittedProtectedWork(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        now: BASE_NOW,
      })
    })

    // Preparing candidate blueprint while Void is active must NOT disturb live Void status/revision or pointers!
    const voidBeforeCandidate = (await setup.t.run(ctx => ctx.db.get(setup.learningVoidId)))!
    const candidate = await prepareCandidateBlueprint(setup, 'DeferredCandidate', 'd6-defer-1')
    const voidAfterCandidate = (await setup.t.run(ctx => ctx.db.get(setup.learningVoidId)))!
    expect(voidAfterCandidate.status).toBe(voidBeforeCandidate.status)
    expect(voidAfterCandidate.revision).toBe(voidBeforeCandidate.revision)
    expect(voidAfterCandidate.activeBlueprintRevisionId).toBe(setup.blueprintId)

    // Advance clock PAST session 1's calendar end!
    const expiredAt = (firstSession.scheduledEndAt ?? firstSession.scheduledStartAt) + 3_600_000
    vi.setSystemTime(expiredAt)

    // Bulk expiry must NOT implicitly cancel or mark an in-progress session missed!
    const bulkExpiry = await setup.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
      learningVoidId: setup.learningVoidId,
      idempotencyKey: 'd6-expire-after-s1',
    })
    expect(bulkExpiry.missedSessionIds).not.toContain(firstSession._id)
    expect((await setup.t.run(ctx => ctx.db.get(firstSession._id)))?.status).toBe('in_progress')

    // Snapshot pre-deferral state to verify ZERO side effects on deferral.
    const snapshotBefore = await setup.t.run(async (ctx) => ({
      learningVoid: await ctx.db.get(setup.learningVoidId),
      bp1: await ctx.db.get(setup.blueprintId),
      bp2: await ctx.db.get(candidate.candidateBlueprintId),
      planRoot: await ctx.db.get(setup.studyPlanId!),
      planRev: await ctx.db.get(setup.planRevisionId!),
      session1: await ctx.db.get(firstSession._id),
      handoffReceipts: await ctx.db.query('learnRevisionHandoffReceipts')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(10),
    }))

    // Both blueprint replacement AND same-blueprint reflow must defer!
    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-while-expired-inprogress',
      }),
      ['active_admitted_session', 'active_in_progress_session'],
    )

    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: setup.planRevisionId!,
        expectedPlanRecordRevision: setup.planRecordRevision!,
        idempotencyKey: 'd6-reflow-while-expired-inprogress',
      }),
      ['active_admitted_session', 'active_in_progress_session'],
    )

    // Verify ZERO state mutation after deferrals (candidate stays map_review, no receipts written).
    const snapshotAfter = await setup.t.run(async (ctx) => ({
      learningVoid: await ctx.db.get(setup.learningVoidId),
      bp1: await ctx.db.get(setup.blueprintId),
      bp2: await ctx.db.get(candidate.candidateBlueprintId),
      planRoot: await ctx.db.get(setup.studyPlanId!),
      planRev: await ctx.db.get(setup.planRevisionId!),
      session1: await ctx.db.get(firstSession._id),
      handoffReceipts: await ctx.db.query('learnRevisionHandoffReceipts')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(10),
    }))
    expect(snapshotAfter).toEqual(snapshotBefore)
    expect(snapshotAfter.bp2?.status).toBe('map_review')
    expect(snapshotAfter.handoffReceipts).toHaveLength(0)

    // Original started session remains resumable on its exact original pins!
    const resumed = await setup.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: firstSession._id,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'd6-start-s1',
    })
    expect(resumed).toMatchObject({ status: 'in_progress', sessionContentId: setup.firstSessionContentId })
  })

  test('1b. Order B: When replacement commits first, starting an old retired session shell conflicts', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const firstSession = setup.sessions[0]!
    const candidate = await prepareCandidateBlueprint(setup, 'CommittedFirst', 'd6-commit-first')

    // Quiescent swap commits first.
    const swapped = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedRecordRevision: candidate.candidateRecordRevision,
      expectedVoidRevision: candidate.voidRevision,
      idempotencyKey: 'd6-swap-first',
    })
    expect(swapped.status).toBe('accepted')

    // Old unstarted shell was retired to cancelled and starting it must fail!
    expect((await setup.t.run(ctx => ctx.db.get(firstSession._id)))?.status).toBe('cancelled')
    await expect(
      setup.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: firstSession._id,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'd6-late-start-after-swap',
      }),
    ).rejects.toThrow(/not current|not ready|conflict|not found/i)
  })

  test('2. Open check, sealed submission on completed shell, scoring_pending, and swap/score atomic obligation handoff', async () => {
    const setup = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })
    const firstSession = setup.sessions[0]!
    const candidate = await prepareCandidateBlueprint(setup, 'ScoreOrder', 'd6-score-order')

    // Seed an opened check (test_open) on a ready session shell -> defers both reflow & swap!
    const openOppId = await setup.t.run(async (ctx) => {
      const oppId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: firstSession.primaryObjectiveId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-open-opp-1',
        phase: 'test_open',
        purpose: { kind: 'independent_application' },
      })
      await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        workKind: 'opened_assessment',
        studySessionId: firstSession._id,
        assessmentOpportunityId: oppId,
        now: BASE_NOW,
      })
      return oppId
    })

    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: setup.planRevisionId!,
        expectedPlanRecordRevision: setup.planRecordRevision!,
        idempotencyKey: 'd6-reflow-while-open-check',
      }),
      ['active_assessment_open'],
    )

    // Seal submission & mark session shell completed -> sealing releases separate teaching, NOT replacement blocker!
    const { submissionId, scoringJobId } = await setup.t.run(async (ctx) => {
      await ctx.db.patch(firstSession._id, { status: 'completed', revision: 3 })
      const { submissionId: respId, deliveryGrantId } = await seedSealedResponse(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: firstSession.primaryObjectiveId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        sessionContentId: setup.firstSessionContentId!,
        assessmentOpportunityId: openOppId,
        keyHash: 'sha256:' + 'a'.repeat(64),
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        assessmentOpportunityId: openOppId,
        submissionId: respId,
        type: 'mastery_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey: 'd6-score-job-1',
        createdAt: BASE_NOW + 1000,
        updatedAt: BASE_NOW + 1000,
      })
      await ctx.db.patch(openOppId, {
        phase: 'submitted_sealed',
        deliveryGrantId,
        submissionId: respId,
        scoringJobId: jobId,
        revision: 2,
      })
      return { submissionId: respId, scoringJobId: jobId }
    })

    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-while-sealed',
      }),
      ['active_sealed_submission', 'active_mastery_scoring'],
    )

    // Score commits first: settles submission/job AND creates earned retained-check obligation atomically!
    await setup.t.run(async (ctx) => {
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: firstSession.primaryObjectiveId,
        kind: 'independent_application',
        attemptedAt: BASE_NOW + 2000,
        idempotencyKey: 'd6-attempt-1',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        masteryStateAfter: 'independent',
        result: 'independent',
        assessmentOpportunityId: openOppId,
        submissionId,
      })
      await ctx.db.patch(scoringJobId, { status: 'succeeded', revision: 2, updatedAt: BASE_NOW + 2000 })
      await ctx.db.patch(openOppId, {
        phase: 'scored_pass',
        authoritativeAttemptId: attemptId,
        revision: 3,
      })
      const settledOpp = (await ctx.db.get(openOppId))!
      await settleOpportunityProtectedWorkAndObligations(ctx, {
        userId: OWNER.tokenIdentifier,
        opportunity: settledOpp,
        submissionId,
        terminalDisposition: 'scored_pass',
        now: BASE_NOW + 2000,
      })
      const planDoc = (await ctx.db.get(setup.planRevisionId!))!
      const objDoc = (await ctx.db.get(firstSession.primaryObjectiveId))!
      const bpDoc = (await ctx.db.get(setup.blueprintId))!
      const voidDoc = (await ctx.db.get(setup.learningVoidId))!
      await routeScoredFollowUpObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        plan: planDoc,
        objective: objDoc,
        blueprint: bpDoc,
        voidRow: voidDoc,
        attemptId,
        outcome: { state: 'independent', remediation: false, setFirstIndependent: true },
        calibrationRevocation: {
          invalidated: false,
          reasonCode: 'none',
          restoreMinutes: 0,
          originalEstimatedMinutes: 20,
          completedCompactMinutes: 0,
        },
        now: BASE_NOW + 2000,
        timezone: TIMEZONE,
        firstIndependentLocalDate: '2030-09-15',
      })
    })

    // Reevaluation after score commit:
    // Cross-blueprint swap MUST STILL DEFER because the earned retained-check obligation belongs to the old blueprint!
    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-after-score-earned-obligation',
      }),
      ['outstanding_retained_check'],
    )

    // Also verify an unmaterialized earned retained-check obligation (e.g., when follow-up placement was infeasible)
    // blocks cross-blueprint swap with unmaterialized_retained_check!
    await setup.t.run(async (ctx) => {
      await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: setup.objectiveIds[1]!,
        studyPlanId: setup.studyPlanId!,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        firstIndependentLocalDate: '2030-09-15',
        timezone: TIMEZONE,
        now: BASE_NOW + 2500,
      })
    })
    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-after-unmaterialized-obligation',
      }),
      ['outstanding_retained_check', 'unmaterialized_retained_check'],
    )

    // Same-blueprint reflow IS now allowed (no active protected work, retained-check anchors preserved)!
    const reflowResult = await setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: setup.planRevisionId!,
      expectedPlanRecordRevision: setup.planRecordRevision!,
      idempotencyKey: 'd6-reflow-after-score-settled',
    })
    expect(reflowResult.successorPlanRevisionId).toBeDefined()
  })

  test('2b. Pre-dispatch retryable_failure, ambiguous reconciliation_required, unfenced job fail-closed, and explicit terminalization unblocks without D17 UI', async () => {
    const setup = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })
    const firstSession = setup.sessions[0]!
    const candidate = await prepareCandidateBlueprint(setup, 'RecoveryPath', 'd6-recovery')

    // Seed pre-dispatch retryable_failure -> defers replacement.
    const { oppId, jobId } = await setup.t.run(async (ctx) => {
      const opportunityId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: firstSession.primaryObjectiveId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-retryable-opp-1',
        phase: 'retryable_failure',
        purpose: { kind: 'independent_application' },
      })
      const { submissionId: respId, deliveryGrantId } = await seedSealedResponse(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: firstSession.primaryObjectiveId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        sessionContentId: setup.firstSessionContentId!,
        assessmentOpportunityId: opportunityId,
        keyHash: 'sha256:' + 'c'.repeat(64),
      })
      const scoringJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: firstSession._id,
        assessmentOpportunityId: opportunityId,
        submissionId: respId,
        type: 'mastery_scoring',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'd6-retryable-job',
        createdAt: BASE_NOW + 500,
        updatedAt: BASE_NOW + 500,
      })
      await ctx.db.patch(opportunityId, { deliveryGrantId, submissionId: respId, scoringJobId })
      await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        workKind: 'sealed_submission',
        studySessionId: firstSession._id,
        assessmentOpportunityId: opportunityId,
        submissionId: respId,
        scoringJobId,
        now: BASE_NOW + 500,
      })
      return { oppId: opportunityId, jobId: scoringJobId }
    })

    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-retryable',
      }),
      ['active_retryable_scoring_failure', 'active_mastery_scoring'],
    )

    // Escalate to post-dispatch ambiguous outcome (reconciliation_required + blocked job + ambiguous reservation).
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(oppId, { phase: 'reconciliation_required', revision: 2 })
      await ctx.db.patch(jobId, {
        status: 'blocked',
        providerReservationStatus: 'ambiguous',
        terminalReason: 'provider_outcome_requires_reconciliation',
        revision: 2,
        updatedAt: BASE_NOW + 1000,
      })
    })

    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-ambiguous',
      }),
      ['active_ambiguous_scoring_outcome'],
    )

    // Explicit terminalization fences job, preserves ambiguous provider reservation audit, settles link -> unblocks swap!
    const terminalized = await setup.owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: oppId,
      expectedRevision: 2,
      disposition: 'abandoned',
      reasonCode: 'learner_abandoned_ambiguous',
      idempotencyKey: 'd6-terminalize-ambiguous',
      flow: 'today',
    })
    expect(terminalized).toMatchObject({ status: 'terminalized', disposition: 'abandoned' })

    const jobAfterTerminalize = await setup.t.run(ctx => ctx.db.get(jobId))
    expect(jobAfterTerminalize?.status).toBe('cancelled')
    expect(jobAfterTerminalize?.providerReservationStatus).toBe('ambiguous')

    // Verify unfenced live scoring job on a terminal opportunity still fails closed!
    await setup.t.run(ctx => ctx.db.patch(jobId, { status: 'running', revision: 9 }))
    const unfencedCheck = await setup.t.run(ctx =>
      evaluateRevisionReplacementGuard(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: setup.blueprintId,
      }))
    expect(unfencedCheck).toMatchObject({
      status: 'blocked',
      code: 'revision_replacement_deferred',
      reasonCodes: expect.arrayContaining(['unfenced_scoring_job']),
    })

    // Restore fenced cancelled state and verify swap now commits cleanly!
    await setup.t.run(ctx => ctx.db.patch(jobId, { status: 'cancelled', terminalReason: 'terminalized_abandoned', revision: 10 }))
    const swapped = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedRecordRevision: candidate.candidateRecordRevision,
      expectedVoidRevision: candidate.voidRevision,
      idempotencyKey: 'd6-swap-after-terminalize',
    })
    expect(swapped.status).toBe('accepted')
  })

  test('3. Calibration scoring in-flight, retryable queued, and ambiguous blocked defer fork & swap; commit settles link and unblocks', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: false })

    // Reserve calibration scoring on objective 0 -> registers active calibration_scoring protected work link.
    const reserved = await setup.t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.blueprintId,
      objectiveId: setup.objectiveIds[0]!,
      expectedBlueprintRecordRevision: setup.blueprintRecordRevision,
      expectedVoidRevision: setup.voidRevision,
      response: 'My calibration answer.',
      confidence: 4,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'd6-cal-job-1',
    })
    expect(reserved.kind).toBe('acquired')
    if (reserved.kind !== 'acquired') throw new Error('Expected acquired calibration lease')

    // While calibration scoring is leased, forkBlueprintDraft (calibration -> map_review) MUST defer!
    await expectDeferred(
      setup.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: setup.blueprintId,
        expectedRecordRevision: setup.blueprintRecordRevision,
        expectedVoidRevision: setup.voidRevision,
        idempotencyKey: 'd6-fork-while-cal-leased',
      }),
      ['active_calibration_scoring'],
    )

    // Pre-dispatch failure -> queued -> MUST STILL defer!
    await setup.t.mutation(internal.learnV2MapCalibration.finishCalibrationScoringFailure, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: reserved.jobId,
      leaseToken: reserved.leaseToken,
      outcome: 'not_dispatched',
    })
    await expectDeferred(
      setup.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: setup.blueprintId,
        expectedRecordRevision: setup.blueprintRecordRevision,
        expectedVoidRevision: setup.voidRevision,
        idempotencyKey: 'd6-fork-while-cal-queued',
      }),
      ['active_calibration_scoring'],
    )

    // Re-lease, mark dispatched, then finish with ambiguous -> blocked -> MUST STILL defer!
    const reLeased = await setup.t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.blueprintId,
      objectiveId: setup.objectiveIds[0]!,
      expectedBlueprintRecordRevision: setup.blueprintRecordRevision,
      expectedVoidRevision: setup.voidRevision,
      response: 'My calibration answer.',
      confidence: 4,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'd6-cal-job-1',
    })
    if (reLeased.kind !== 'acquired') throw new Error('Expected re-acquired lease')
    await setup.t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: reLeased.jobId,
      leaseToken: reLeased.leaseToken,
      expectedRevision: reLeased.revision,
    })
    await setup.t.mutation(internal.learnV2MapCalibration.finishCalibrationScoringFailure, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: reLeased.jobId,
      leaseToken: reLeased.leaseToken,
      outcome: 'ambiguous',
    })
    await expectDeferred(
      setup.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: setup.blueprintId,
        expectedRecordRevision: setup.blueprintRecordRevision,
        expectedVoidRevision: setup.voidRevision,
        idempotencyKey: 'd6-fork-while-cal-ambiguous',
      }),
      ['active_ambiguous_calibration_scoring'],
    )

    // Now test a clean calibration job committing and settling its protected work link on a fresh Void.
    const clean = await setupGuardedVoid({ withAcceptedPlan: false })
    const cleanRes = await clean.t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: clean.blueprintId,
      objectiveId: clean.objectiveIds[0]!,
      expectedBlueprintRecordRevision: clean.blueprintRecordRevision,
      expectedVoidRevision: clean.voidRevision,
      response: 'Clean calibration answer.',
      confidence: 5,
      usedHint: false,
      usedReveal: false,
      idempotencyKey: 'd6-cal-clean-1',
    })
    if (cleanRes.kind !== 'acquired') throw new Error('Expected clean lease')
    await clean.t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: cleanRes.jobId,
      leaseToken: cleanRes.leaseToken,
      expectedRevision: cleanRes.revision,
    })
    const pins = await clean.t.query(internal.learnV2MapCalibration.getCalibrationScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: cleanRes.jobId,
      leaseToken: cleanRes.leaseToken,
      blueprintRevisionId: clean.blueprintId,
      objectiveId: clean.objectiveIds[0]!,
      response: 'Clean calibration answer.',
    })
    await clean.t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: clean.blueprintId,
      objectiveId: clean.objectiveIds[0]!,
      expectedBlueprintRecordRevision: clean.blueprintRecordRevision,
      expectedVoidRevision: clean.voidRevision,
      idempotencyKey: 'd6-cal-clean-1',
      serverScorePercent: 100,
      usedHint: false,
      usedReveal: false,
      confidence: 5,
      rubricVersion: ASSESSMENT_CONTRACT.version,
      response: 'Clean calibration answer.',
      scorerVersion: 'learn-v2.calibration-scorer.v1',
      scorerModel: pins.model,
      scoringJobId: cleanRes.jobId,
      scoringLeaseToken: cleanRes.leaseToken,
      scoredSourceSnapshotIds: pins.sourceSnapshotIds,
      scoredContentRevisionPins: pins.contentRevisionPins,
      scoredVerifierVersions: pins.verifierVersions,
    })

    // Protected link settled -> forkBlueprintDraft now succeeds!
    const forked = await clean.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: clean.blueprintId,
      expectedRecordRevision: clean.blueprintRecordRevision,
      expectedVoidRevision: clean.voidRevision,
      idempotencyKey: 'd6-fork-after-cal-settled',
    })
    expect(forked.status).toBe('draft')
  })

  test('4a. Same-blueprint reflow preserves single check/assignment identity, windows, first-independent anchor, and exposure without cloning completed or copying in_progress shells', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const [completedSession, missedSession, reviewShell] = setup.sessions
    expect(completedSession && missedSession && reviewShell).toBeTruthy()

    const { assignmentId, delayedOppId, obligationId, oldGenJobId, openAt, closeAt, delayedOpenAt, delayedCloseAt } = await setup.t.run(async (ctx) => {
      await ctx.db.patch(completedSession!._id, { status: 'completed', revision: 3 })
      await ctx.db.patch(missedSession!._id, { status: 'missed', revision: 2, missedAt: BASE_NOW })

      const { assignmentId: aId } = await seedFrozenAssignment(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: completedSession!.primaryObjectiveId,
        assignmentKey: 'd6-reflow-assignment-1',
        admitted: true,
      })

      const windowOpen = BASE_NOW + 7 * 86_400_000
      const windowClose = windowOpen + 48 * 3_600_000
      const dOppId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: completedSession!.primaryObjectiveId,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: completedSession!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-reflow-delayed-1',
        phase: 'ready',
        purpose: { kind: 'measurement_delayed', assignmentId: aId, horizonDays: 7, clock: makeTestClock(7, windowOpen, windowClose) },
        assignmentId: aId,
        horizonDays: 7,
        openAt: windowOpen,
        closeAt: windowClose,
      })

      // Register a materialized retained-check obligation attached to an unstarted shell with pinned firstIndependentLocalDate
      // and a valid [openAt, closeAt] window covering the preserved shell.
      const obligationOpenAt = reviewShell!.scheduledStartAt - 3_600_000
      const obligationCloseAt = (reviewShell!.scheduledEndAt ?? reviewShell!.scheduledStartAt) + 48 * 3_600_000
      const { obligationId: obId } = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: reviewShell!.primaryObjectiveId,
        studyPlanId: setup.studyPlanId!,
        obligationKind: 'retained_check',
        status: 'materialized',
        studySessionId: reviewShell!._id,
        firstIndependentLocalDate: '2030-09-10',
        timezone: TIMEZONE,
        openAt: obligationOpenAt,
        closeAt: obligationCloseAt,
        now: BASE_NOW,
      })

      // Seed a running generation job on the old plan with dispatch accounting to verify fencing preserves accounting.
      const genJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: reviewShell!._id,
        type: 'session_content_generation',
        status: 'running',
        revision: 2,
        idempotencyKey: 'd6-old-plan-gen-job',
        attempts: 2,
        providerReservedMicroUsd: 1200,
        providerReservationStatus: 'settled',
        leaseToken: 'stale-reflow-lease',
        leaseExpiresAt: BASE_NOW + 60_000,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })

      return { assignmentId: aId, delayedOppId: dOppId, obligationId: obId, oldGenJobId: genJobId, openAt: obligationOpenAt, closeAt: obligationCloseAt, delayedOpenAt: windowOpen, delayedCloseAt: windowClose }
    })

    const reflow = await setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: setup.planRevisionId!,
      expectedPlanRecordRevision: setup.planRecordRevision!,
      idempotencyKey: 'd6-reflow-preserve-checks',
    })
    expect(reflow.successorPlanRevisionId).toBeDefined()
    const successorPlanId = reflow.successorPlanRevisionId!

    const after = await setup.t.run(async (ctx) => ({
      oldPlan: await ctx.db.get(setup.planRevisionId!),
      successorPlan: await ctx.db.get(successorPlanId),
      oldCompleted: await ctx.db.get(completedSession!._id),
      successorSessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', successorPlanId))
        .take(50),
      opportunities: await ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(20),
      assignments: await ctx.db.query('learnMeasurementAssignments')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(20),
      obligation: await ctx.db.get(obligationId),
      fencedJob: await ctx.db.get(oldGenJobId),
      handoffReceipts: await ctx.db.query('learnRevisionHandoffReceipts')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(10),
    }))

    expect(after.oldPlan?.status).toBe('superseded')
    expect(after.successorPlan?.status).toBe('accepted')
    expect(after.successorPlan?.replacementGuardRevision).toBeGreaterThan(1)
    // Completed session stays immutably completed on old plan and is NOT cloned onto successor!
    expect(after.oldCompleted?.status).toBe('completed')
    expect(after.successorSessions.some(s => s.status === 'completed')).toBe(false)
    expect(after.successorSessions.some(s => s.status === 'in_progress')).toBe(false)

    // Single check/assignment identity and exact windows preserved!
    expect(after.opportunities).toHaveLength(1)
    expect(after.opportunities[0]?._id).toBe(delayedOppId)
    expect(after.opportunities[0]?.openAt).toBe(delayedOpenAt)
    expect(after.opportunities[0]?.closeAt).toBe(delayedCloseAt)
    expect(after.assignments).toHaveLength(1)
    expect(after.assignments[0]?._id).toBe(assignmentId)

    // Retained-check obligation keeps its single identity, firstIndependentLocalDate, timezone, and windows,
    // and rebinds studySessionId to the successor shell!
    expect(after.obligation?._id).toBe(obligationId)
    expect(after.obligation?.firstIndependentLocalDate).toBe('2030-09-10')
    expect(after.obligation?.timezone).toBe(TIMEZONE)
    expect(after.obligation?.openAt).toBe(openAt)
    expect(after.obligation?.closeAt).toBe(closeAt)
    expect(after.obligation?.studySessionId).not.toBe(reviewShell!._id)
    expect(after.successorSessions.some(s => s._id === after.obligation?.studySessionId)).toBe(true)

    // Old generation job fenced while preserving dispatch accounting!
    expect(after.fencedJob).toMatchObject({
      status: 'cancelled',
      terminalReason: 'plan_superseded',
      attempts: 2,
      providerReservedMicroUsd: 1200,
      providerReservationStatus: 'settled',
    })
    expect(after.fencedJob?.leaseToken).toBeUndefined()

    // Handoff receipt recorded cleanly.
    expect(after.handoffReceipts).toHaveLength(1)
    expect(after.handoffReceipts[0]).toMatchObject({
      command: 'plan_reflow',
      previousPlanRevisionId: setup.planRevisionId,
      nextPlanRevisionId: successorPlanId,
    })
  })

  test('4b. Cross-blueprint swap defers for frozen measurement obligations (day-7 failure does NOT waive day-30) while contingent unadmitted capacity alone does NOT block', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const candidate = await prepareCandidateBlueprint(setup, 'MeasurementObligations', 'd6-meas')

    const { assignmentId, day30OppSeedTarget } = await setup.t.run(async (ctx) => {
      // Frozen admitted three_case assignment (cold + day7 + day30).
      const { assignmentId: aId } = await seedFrozenAssignment(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        assignmentKey: 'd6-frozen-3case',
        admitted: true,
      })

      // Contingent / unadmitted assignment on objective 1 -> MUST NOT block blueprint swap!
      await seedFrozenAssignment(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[1]!,
        assignmentKey: 'd6-contingent-unadmitted',
        admitted: false,
      })

      const coldAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: setup.objectiveIds[0]!,
        kind: 'independent_application',
        attemptedAt: BASE_NOW,
        idempotencyKey: 'd6-cold-attempt',
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        masteryStateAfter: 'independent',
        result: 'independent',
      })
      const day7AttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: setup.objectiveIds[0]!,
        kind: 'independent_application',
        attemptedAt: BASE_NOW + 7 * 86_400_000,
        idempotencyKey: 'd6-day7-fail-attempt',
        serverScorePercent: 40,
        usedHint: false,
        usedReveal: false,
        confidence: 2,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        masteryStateAfter: 'learning',
        result: 'learning',
      })

      // Cold passed, Day 7 FAILED — Day 30 is NOT materialized yet!
      await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-cold-opp-1',
        phase: 'scored_pass',
        purpose: { kind: 'measurement_cold', assignmentId: aId, protocolVersion: 'protocol.v1' },
        assignmentId: aId,
        authoritativeAttemptId: coldAttemptId,
      })
      await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-day7-opp-1',
        phase: 'scored_fail',
        purpose: { kind: 'measurement_delayed', assignmentId: aId, horizonDays: 7, clock: makeTestClock(7, BASE_NOW + 7 * 86_400_000, BASE_NOW + 8 * 86_400_000) },
        assignmentId: aId,
        horizonDays: 7,
        authoritativeAttemptId: day7AttemptId,
        openAt: BASE_NOW + 7 * 86_400_000,
        closeAt: BASE_NOW + 8 * 86_400_000,
      })
      return { assignmentId: aId, day30OppSeedTarget: setup.sessions[0]!._id }
    })

    // Day-7 failure does NOT waive Day-30! Unmaterialized Day-30 must defer cross-blueprint swap!
    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-blocked-by-unmaterialized-day30',
      }),
      ['unmaterialized_measurement_day30'],
    )

    // Materialize Day-30 as ready (non-terminal) -> still defers!
    const day30OppId = await setup.t.run(ctx =>
      seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId!,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: day30OppSeedTarget,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-day30-opp-1',
        phase: 'ready',
        purpose: { kind: 'measurement_delayed', assignmentId, horizonDays: 30, clock: makeTestClock(30, BASE_NOW + 30 * 86_400_000, BASE_NOW + 32 * 86_400_000) },
        assignmentId,
        horizonDays: 30,
        openAt: BASE_NOW + 30 * 86_400_000,
        closeAt: BASE_NOW + 32 * 86_400_000,
      }))

    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: candidate.candidateBlueprintId,
        expectedRecordRevision: candidate.candidateRecordRevision,
        expectedVoidRevision: candidate.voidRevision,
        idempotencyKey: 'd6-swap-blocked-by-ready-day30',
      }),
      ['outstanding_measurement_day30'],
    )

    // Once Day-30 reaches terminal phase, swap succeeds EVEN THOUGH the contingent unadmitted assignment remains!
    await setup.t.run(ctx => ctx.db.patch(day30OppId, { phase: 'abandoned', revision: 2 }))
    const swapped = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedRecordRevision: candidate.candidateRecordRevision,
      expectedVoidRevision: candidate.voidRevision,
      idempotencyKey: 'd6-swap-after-day30-terminal',
    })
    expect(swapped.status).toBe('accepted')
  })

  test('5. Direct generic supersession blocked; post-quiescence handoff fences late generation, preserves read-only completed history, clears active plan pointer, and reuses stable studyPlans root with blueprint_replacement lineage', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const [session1, session2] = setup.sessions

    // Direct generic supersession via transitionBlueprintRevision MUST NOT bypass the guard!
    await expectDeferred(
      setup.owner.mutation(api.learnV2Lifecycle.transitionBlueprintRevision, {
        blueprintRevisionId: setup.blueprintId,
        status: 'superseded',
        expectedRecordRevision: setup.blueprintRecordRevision,
        idempotencyKey: 'd6-direct-supersede-bypass',
      }),
      ['direct_supersession_forbidden'],
    )
    expect((await setup.t.run(ctx => ctx.db.get(setup.blueprintId)))?.status).toBe('accepted')

    // Mark session 1 completed, keep session 2 unstarted with a running generation job carrying provider accounting.
    const runningGenJobId = await setup.t.run(async (ctx) => {
      await ctx.db.patch(session1!._id, { status: 'completed', revision: 3, startedSessionContentId: setup.firstSessionContentId, startedSessionContentRevision: 1 })
      return await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        studyPlanRevisionId: setup.planRevisionId!,
        studySessionId: session2!._id,
        type: 'session_content_generation',
        status: 'running',
        revision: 2,
        idempotencyKey: 'd6-bp-swap-running-gen',
        attempts: 1,
        providerReservedMicroUsd: 750,
        providerReservationStatus: 'settled',
        leaseToken: 'live-gen-lease',
        leaseExpiresAt: BASE_NOW + 60_000,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
    })

    const candidate = await prepareCandidateBlueprint(setup, 'NewBlueprint', 'd6-bp2')
    const swapped = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedRecordRevision: candidate.candidateRecordRevision,
      expectedVoidRevision: candidate.voidRevision,
      idempotencyKey: 'd6-accept-bp2-clean',
    })
    expect(swapped).toMatchObject({ _id: candidate.candidateBlueprintId, status: 'accepted' })

    const postSwap = await setup.t.run(async (ctx) => ({
      learningVoid: await ctx.db.get(setup.learningVoidId),
      bp1: await ctx.db.get(setup.blueprintId),
      bp2: await ctx.db.get(candidate.candidateBlueprintId),
      planRoot: await ctx.db.get(setup.studyPlanId!),
      plan1: await ctx.db.get(setup.planRevisionId!),
      session1: await ctx.db.get(session1!._id),
      session2: await ctx.db.get(session2!._id),
      genJob: await ctx.db.get(runningGenJobId),
      history: await readCompletedHistoryProjection(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
      }),
    }))

    expect(postSwap.learningVoid).toMatchObject({ status: 'calibration', activeBlueprintRevisionId: candidate.candidateBlueprintId })
    expect(postSwap.bp1?.status).toBe('superseded')
    expect(postSwap.bp2?.status).toBe('accepted')
    expect(postSwap.plan1?.status).toBe('superseded')
    // Active plan pointer cleared into calibration!
    expect(postSwap.planRoot?.activeRevisionId).toBeUndefined()
    // Completed session untouched; unstarted shell retired!
    expect(postSwap.session1?.status).toBe('completed')
    expect(postSwap.session2?.status).toBe('cancelled')
    // Generation job fenced with dispatch accounting preserved!
    expect(postSwap.genJob).toMatchObject({
      status: 'cancelled',
      terminalReason: 'blueprint_replaced',
      attempts: 1,
      providerReservedMicroUsd: 750,
      providerReservationStatus: 'settled',
    })
    expect(postSwap.genJob?.leaseToken).toBeUndefined()

    // Late generation callback MUST be rejected by fenced lease/revision!
    await expect(
      setup.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: runningGenJobId,
        leaseToken: 'live-gen-lease',
        expectedRevision: 2,
        candidateJson: '{}',
        verifierDecisionsJson: '[]',
      }),
    ).rejects.toThrow(/lease unavailable/i)

    // Read-only completed history projection preserves superseded blueprint, plan, completed session, and attempts without execution authority!
    expect(postSwap.history).toMatchObject({
      executionAuthority: 'read_only_history',
      activeBlueprintRevisionId: candidate.candidateBlueprintId,
      activeStudyPlanRevisionId: null,
    })
    expect(postSwap.history?.completedSessions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        studySessionId: session1!._id,
        studyPlanRevisionId: setup.planRevisionId,
        blueprintRevisionId: setup.blueprintId,
        isActivePlanRevision: false,
        executionAuthority: 'read_only_history',
      }),
    ]))
    expect(postSwap.history?.attempts.length).toBeGreaterThanOrEqual(3)

    // Complete calibration on bp2, then createPlanPreview -> acceptPlanPreview:
    // MUST reuse the SAME stable studyPlans root with new monotonic revision and progressionChangeReason: 'blueprint_replacement'!
    const bp2Objectives = await setup.t.run(async (ctx) => {
      const objs = await ctx.db.query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', candidate.candidateBlueprintId))
        .take(10)
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId: candidate.candidateBlueprintId,
          objectiveId: objs[i]!._id,
          kind: 'calibration',
          attemptedAt: BASE_NOW + 10_000,
          idempotencyKey: `d6-bp2-cal-${i}`,
          serverScorePercent: 60,
          usedHint: false,
          usedReveal: false,
          confidence: 3,
          rubricVersion: ASSESSMENT_CONTRACT.version,
          blueprintRecordRevision: swapped.recordRevision,
          masteryStateAfter: 'learning',
          result: 'learning',
        })
      }
      return objs
    })

    await setup.owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedBlueprintRecordRevision: swapped.recordRevision,
      expectedVoidRevision: postSwap.learningVoid!.revision,
      idempotencyKey: 'd6-complete-cal-bp2',
    })

    const bp2VoidRev = (await setup.t.run(ctx => ctx.db.get(setup.learningVoidId)))!.revision
    const bp2Preview = await setup.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: setup.learningVoidId,
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedVoidRevision: bp2VoidRev,
      expectedBlueprintRecordRevision: swapped.recordRevision,
      idempotencyKey: 'd6-create-plan2',
      schedulingInput: schedulingInput(),
    })

    const bp2PlanAccepted = await setup.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: bp2Preview._id as Id<'studyPlanRevisions'>,
      expectedVoidRevision: bp2VoidRev,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd6-accept-plan2',
    })
    expect(bp2PlanAccepted.status).toBe('accepted')

    const plan2Check = await setup.t.run(async (ctx) => ({
      planRoots: await ctx.db.query('studyPlans')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(5),
      plan2Rev: await ctx.db.get(bp2Preview._id as Id<'studyPlanRevisions'>),
      plan2Sessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', bp2Preview._id as Id<'studyPlanRevisions'>))
        .take(30),
    }))

    expect(plan2Check.planRoots).toHaveLength(1)
    expect(plan2Check.planRoots[0]?._id).toBe(setup.studyPlanId)
    expect(plan2Check.planRoots[0]?.activeRevisionId).toBe(bp2Preview._id)
    expect(plan2Check.plan2Rev).toMatchObject({
      studyPlanId: setup.studyPlanId,
      revision: 2,
      parentRevisionId: setup.planRevisionId,
      progressionChangeReason: 'blueprint_replacement',
      blueprintRevisionId: candidate.candidateBlueprintId,
      status: 'accepted',
    })
    const bp2ObjectiveIdSet = new Set(bp2Objectives.map(o => String(o._id)))
    expect(plan2Check.plan2Sessions.length).toBeGreaterThan(0)
    expect(plan2Check.plan2Sessions.every(s => bp2ObjectiveIdSet.has(String(s.primaryObjectiveId)))).toBe(true)
  })

  test('6. Idempotency replay (including after a later replacement), changed payload conflict, competing keys, infeasibility, overflow, and unverified guard fail-closed', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const firstSession = setup.sessions[0]!
    const candidate2 = await prepareCandidateBlueprint(setup, 'SwapTwo', 'd6-idemp-bp2')

    // Deferral must NOT write an idempotency receipt: block -> defer -> settle -> retry same key succeeds!
    const linkId = await setup.t.run(async (ctx) => {
      const reg = await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        workKind: 'admitted_session',
        studySessionId: firstSession._id,
        now: BASE_NOW,
      })
      return reg.linkId
    })

    const swapBp2Args = {
      blueprintRevisionId: candidate2.candidateBlueprintId,
      expectedRecordRevision: candidate2.candidateRecordRevision,
      expectedVoidRevision: candidate2.voidRevision,
      idempotencyKey: 'd6-swap-bp2-reused-after-deferral',
    }
    await expectDeferred(setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, swapBp2Args))

    // Settle link and retry exact same key -> succeeds!
    await setup.t.run(ctx => ctx.db.patch(linkId, { status: 'terminal', terminalDisposition: 'cancelled', terminalizedAt: BASE_NOW + 100 }))
    const bp2Accepted = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, swapBp2Args)
    expect(bp2Accepted._id).toBe(candidate2.candidateBlueprintId)

    // Same-key replay recovers the single handoff without another swap.
    expect(await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, swapBp2Args)).toEqual(bp2Accepted)

    // Changed payload with same key MUST conflict!
    await expect(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        ...swapBp2Args,
        expectedRecordRevision: swapBp2Args.expectedRecordRevision + 1,
      }),
    ).rejects.toThrow(/different request/i)

    // Competing different key against old expectedVoidRevision MUST conflict!
    await expect(
      setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        ...swapBp2Args,
        idempotencyKey: 'd6-competing-swap-key',
      }),
    ).rejects.toThrow(/conflict|not ready/i)

    // Perform a LATER swap to bp3, then replay bp2's original key -> MUST NOT reactivate bp2!
    const candidate3 = await prepareCandidateBlueprint(
      { ...setup, blueprintId: candidate2.candidateBlueprintId },
      'SwapThree',
      'd6-idemp-bp3',
    )
    const bp3Accepted = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidate3.candidateBlueprintId,
      expectedRecordRevision: candidate3.candidateRecordRevision,
      expectedVoidRevision: candidate3.voidRevision,
      idempotencyKey: 'd6-swap-bp3',
    })
    expect(bp3Accepted._id).toBe(candidate3.candidateBlueprintId)

    // Replaying bp2's earlier acceptance returns bp2's original receipt while active pointer STAYS bp3!
    expect(await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, swapBp2Args)).toEqual(bp2Accepted)
    expect((await setup.t.run(ctx => ctx.db.get(setup.learningVoidId)))?.activeBlueprintRevisionId).toBe(candidate3.candidateBlueprintId)
    expect((await setup.t.run(ctx => ctx.db.get(candidate2.candidateBlueprintId)))?.status).toBe('superseded')

    // Infeasible reflow leaves old authority active with zero writes!
    const infeasibleSetup = await setupGuardedVoid({ withAcceptedPlan: true })
    await infeasibleSetup.t.run(async (ctx) => {
      // Tighten stored snapshot targetLocalDate & availability so no collision-free slot exists, and mark first session missed.
      const planRev = (await ctx.db.get(infeasibleSetup.planRevisionId!))!
      const parsed = JSON.parse(planRev.inputSnapshot!)
      parsed.targetLocalDate = '2030-09-16'
      parsed.availability = [{ weekday: 1, start: '09:00', end: '09:30' }]
      await ctx.db.patch(planRev._id, { inputSnapshot: JSON.stringify(parsed) })
      await ctx.db.patch(infeasibleSetup.sessions[0]!._id, { status: 'missed', revision: 2, missedAt: BASE_NOW })
    })
    await expect(
      infeasibleSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: infeasibleSetup.planRevisionId!,
        expectedPlanRecordRevision: infeasibleSetup.planRecordRevision!,
        idempotencyKey: 'd6-infeasible-reflow',
      }),
    ).rejects.toThrow(/No collision-free replacement/i)
    expect((await infeasibleSetup.t.run(ctx => ctx.db.get(infeasibleSetup.studyPlanId!)))?.activeRevisionId).toBe(infeasibleSetup.planRevisionId)
    expect((await infeasibleSetup.t.run(ctx => ctx.db.get(infeasibleSetup.planRevisionId!)))?.status).toBe('accepted')

    // Overflow (>64 protected links) fails closed!
    const overflowSetup = await setupGuardedVoid({ withAcceptedPlan: true })
    await overflowSetup.t.run(async (ctx) => {
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('learnProtectedWorkLinks', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: overflowSetup.learningVoidId,
          blueprintRevisionId: overflowSetup.blueprintId,
          workKind: 'admitted_session',
          status: 'active',
          guardRevision: 1,
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW,
        })
      }
    })
    await expectDeferred(
      overflowSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: overflowSetup.planRevisionId!,
        expectedPlanRecordRevision: overflowSetup.planRecordRevision!,
        idempotencyKey: 'd6-overflow-reflow',
      }),
      ['protected_work_tracking_overflow'],
    )

    // 65 earned obligations overflow fails closed on cross-blueprint swap!
    const obligationOverflowSetup = await setupGuardedVoid({ withAcceptedPlan: true })
    const overflowCandidate = await prepareCandidateBlueprint(obligationOverflowSetup, 'ObligationOverflow', 'd6-ob-overflow')
    await obligationOverflowSetup.t.run(async (ctx) => {
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('learnEarnedObligations', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: obligationOverflowSetup.learningVoidId,
          blueprintRevisionId: obligationOverflowSetup.blueprintId,
          objectiveId: obligationOverflowSetup.objectiveIds[0]!,
          obligationKind: 'retained_check',
          status: 'earned_unmaterialized',
          guardRevision: 1,
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW,
        })
      }
    })
    await expectDeferred(
      obligationOverflowSetup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
        blueprintRevisionId: overflowCandidate.candidateBlueprintId,
        expectedRecordRevision: overflowCandidate.candidateRecordRevision,
        expectedVoidRevision: overflowCandidate.voidRevision,
        idempotencyKey: 'd6-obligation-overflow-swap',
      }),
      ['earned_obligation_tracking_overflow'],
    )

    // Same-blueprint reflow idempotency: deferral writes NO receipt so retry succeeds; replay after a LATER reflow
    // recovers the first handoff without swapping again; changed payload and competing expected revision conflict!
    const reflowIdempSetup = await setupGuardedVoid({ withAcceptedPlan: true })
    const blockerLinkId = await reflowIdempSetup.t.run(async (ctx) => {
      const reg = await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: reflowIdempSetup.learningVoidId,
        blueprintRevisionId: reflowIdempSetup.blueprintId,
        workKind: 'admitted_session',
        studySessionId: reflowIdempSetup.sessions[0]!._id,
        now: BASE_NOW,
      })
      return reg.linkId
    })
    const reflow1Args = {
      studyPlanRevisionId: reflowIdempSetup.planRevisionId!,
      expectedPlanRecordRevision: reflowIdempSetup.planRecordRevision!,
      idempotencyKey: 'd6-reflow-idemp-1',
    }
    await expectDeferred(reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, reflow1Args))
    await reflowIdempSetup.t.run(ctx => ctx.db.patch(blockerLinkId, { status: 'terminal', terminalDisposition: 'cancelled', terminalizedAt: BASE_NOW + 100 }))
    const reflow1 = await reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, reflow1Args)
    expect(reflow1.successorPlanRevisionId).toBeDefined()
    expect(await reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, reflow1Args)).toEqual(reflow1)
    await expect(
      reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        ...reflow1Args,
        expectedPlanRecordRevision: reflow1Args.expectedPlanRecordRevision + 1,
      }),
    ).rejects.toThrow(/different request/i)
    await expect(
      reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        ...reflow1Args,
        idempotencyKey: 'd6-reflow-competing-key',
      }),
    ).rejects.toThrow(/conflict|not current/i)
    // Perform a second reflow from reflow1's successor, then replay reflow1Args -> active plan stays on reflow2!
    const reflow2 = await reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: reflow1.successorPlanRevisionId!,
      expectedPlanRecordRevision: reflow1.recordRevision!,
      idempotencyKey: 'd6-reflow-idemp-2',
    })
    expect(reflow2.successorPlanRevisionId).toBeDefined()
    expect(await reflowIdempSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, reflow1Args)).toEqual(reflow1)
    expect((await reflowIdempSetup.t.run(ctx => ctx.db.get(reflowIdempSetup.studyPlanId!)))?.activeRevisionId).toBe(reflow2.successorPlanRevisionId)

    // Unverifiable tracking (legacy_unverified & diverged guardRevision) fails closed!
    const unverifiedSetup = await setupGuardedVoid({ withAcceptedPlan: true })
    await unverifiedSetup.t.run(async (ctx) => {
      const guard = (await ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', unverifiedSetup.learningVoidId))
        .unique())!
      await ctx.db.patch(guard._id, { trackingMode: 'legacy_unverified' })
    })
    await expectDeferred(
      unverifiedSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: unverifiedSetup.planRevisionId!,
        expectedPlanRecordRevision: unverifiedSetup.planRecordRevision!,
        idempotencyKey: 'd6-legacy-unverified-reflow',
      }),
      ['unverified_guard_tracking'],
    )

    // Diverged replacementGuardRevision fails closed with guard_revision_mismatch!
    await unverifiedSetup.t.run(async (ctx) => {
      const guard = (await ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', unverifiedSetup.learningVoidId))
        .unique())!
      await ctx.db.patch(guard._id, { trackingMode: 'indexed_v1', guardRevision: 99 })
    })
    await expectDeferred(
      unverifiedSetup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: unverifiedSetup.planRevisionId!,
        expectedPlanRecordRevision: unverifiedSetup.planRecordRevision!,
        idempotencyKey: 'd6-diverged-guard-reflow',
      }),
      ['guard_revision_mismatch'],
    )
  })

  test('7. Default-off master kill-switch, rollback sticky guard preservation, and bounded batch folder deletion preserving foreign owners', async () => {
    // Verify unmocked M1 Closed-Beta production defaults are enabled with the frozen initial epoch.
    const actualFlag = await vi.importActual<typeof import('./lib/learnV2TeachingEpochFlag')>('./lib/learnV2TeachingEpochFlag')
    const actualRegistry = await vi.importActual<typeof import('./lib/learnV2TeachingEpochRegistry')>('./lib/learnV2TeachingEpochRegistry')
    expect(actualFlag.HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(true)
    expect(actualRegistry.APPROVED_LEARN_TEACHING_EPOCHS).toHaveLength(1)
    expect(actualRegistry.LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      phaseEAdmission: true,
    })

    // Master phaseDAdmission gates both Today and Canvas even when phaseDCanvasAdmission is true.
    flags.hasEpochs = true
    flags.phaseDAdmission = false
    flags.phaseDCanvasAdmission = true
    expect(isPhaseDProgressionEnabled('today')).toBe(false)
    expect(isPhaseDProgressionEnabled('canvas')).toBe(false)

    // Rollback sticky guard: a Void with stored progression records stays guarded even after phaseDAdmission turns off!
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    await setup.t.run(async (ctx) => {
      await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        workKind: 'admitted_session',
        studySessionId: setup.sessions[0]!._id,
        now: BASE_NOW,
      })
    })
    // Turn Phase D admission OFF (simulating rollback).
    flags.phaseDAdmission = false
    flags.phaseDCanvasAdmission = false
    const voidAfterRollback = (await setup.t.run(ctx => ctx.db.get(setup.learningVoidId)))!
    expect(isRevisionReplacementGuardActive(voidAfterRollback)).toBe(true)
    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: setup.planRevisionId!,
        expectedPlanRecordRevision: setup.planRecordRevision!,
        idempotencyKey: 'd6-rollback-still-guarded',
      }),
      ['active_admitted_session'],
    )

    // Re-enable to seed foreign owner progression records (>8 owner rows to test multi-batch bounded deletion).
    enablePhaseD()
    const foreign = setup.t.withIdentity(FOREIGN)
    await foreign.mutation(api.users.upsertUser, {})
    await setup.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: FOREIGN.tokenIdentifier, enabled: true })
    const foreignFolderId = await foreign.mutation(api.folders.createFolder, { name: 'Foreign Folder' })
    const foreignVoid = await foreign.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: foreignFolderId,
      title: 'Foreign Void',
      idempotencyKey: 'd6-foreign-void',
    })

    await setup.t.run(async (ctx) => {
      // Seed 10 protected links on owner Void (>8 batch size).
      for (let i = 0; i < 10; i++) {
        await ctx.db.insert('learnProtectedWorkLinks', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: setup.learningVoidId,
          blueprintRevisionId: setup.blueprintId,
          workKind: 'admitted_session',
          status: 'terminal',
          terminalDisposition: 'cancelled',
          guardRevision: 1,
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW,
          terminalizedAt: BASE_NOW,
        })
      }
      // Seed guard on foreign Void.
      await bumpVoidReplacementGuardRevision(ctx, {
        userId: FOREIGN.tokenIdentifier,
        learningVoidId: foreignVoid!._id,
        eventKind: 'initialized',
        trackingMode: 'indexed_v1',
        now: BASE_NOW,
      })
    })

    // Delete owner folder and drain scheduled bounded cleanup batches.
    await setup.owner.mutation(api.folders.deleteFolder, { id: setup.folderId })
    await setup.t.finishAllScheduledFunctions(vi.runAllTimers)

    const cleanupResult = await setup.t.run(async (ctx) => ({
      ownerGuards: await ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .take(20),
      ownerLinks: await ctx.db.query('learnProtectedWorkLinks')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .take(20),
      ownerHistory: await readCompletedHistoryProjection(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
      }),
      foreignGuards: await ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId', q => q.eq('userId', FOREIGN.tokenIdentifier))
        .take(20),
    }))

    expect(cleanupResult.ownerGuards).toHaveLength(0)
    expect(cleanupResult.ownerLinks).toHaveLength(0)
    expect(cleanupResult.ownerHistory).toBeNull()
    expect(cleanupResult.foreignGuards).toHaveLength(1)
  })

  test('8. Versioned treatment-epoch (*InTx) path enforces D6 deferral, symmetric teachingEpochPin on handoff receipts, stable plan root reuse, and epoch-scoped history projection', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW)
    process.env.LEARN_V2_ENABLED = 'true'
    const [CONTRACT] = LEARN_TEACHING_CONTRACTS
    const snapshot = {
      epochId: 'd6-treatment-epoch-v1',
      arm: 'treatment' as const,
      supportedContracts: [CONTRACT],
      convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
      policies: {
        prerequisite: 'prerequisite.fixture.v1',
        calibration: 'calibration.fixture.v1',
        learnerBrief: 'learner-brief.fixture.v1',
        practiceExposure: 'practice-exposure.fixture.v1',
        candidateCoverage: 'candidate-coverage.fixture.v1',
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
      measurementProtocol: null,
    }
    const treatmentEpoch = learnTeachingEpochSchema.parse({
      ...snapshot,
      digest: computeLearnTeachingEpochDigest(snapshot),
    })
    const expectedRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: treatmentEpoch.epochId,
      digest: treatmentEpoch.digest,
    }
    flags.hasEpochs = true
    flags.approvedEpochs = [treatmentEpoch]
    flags.phaseDAdmission = true
    flags.phaseDCanvasAdmission = false

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: treatmentEpoch.arm,
          epochId: treatmentEpoch.epochId,
          digest: treatmentEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
    })

    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Treatment D6 Folder' })
    const createdVoid = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId,
      title: 'Treatment D6 Void',
      idempotencyKey: 'treat-d6-void',
    })
    expect(createdVoid.status).toBe('ok')
    if (createdVoid.status !== 'ok') throw new Error('Expected treatment void')
    const learningVoidId = createdVoid.learningVoid._id

    const createdBp = await owner.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT,
      learningVoidId,
      expectedVoidRevision: 1,
      idempotencyKey: 'treat-d6-bp1',
    })
    expect(createdBp.status).toBe('ok')
    if (createdBp.status !== 'ok') throw new Error('Expected treatment bp1')
    const bp1Id = createdBp.blueprintRevision._id

    const seeded = await t.run(async (ctx) => {
      await ctx.db.patch(learningVoidId, { status: 'map_review' })
      await ctx.db.patch(bp1Id, { status: 'map_review' })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'https://example.com/treat-d6',
      })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier, sourceIdentityId, learningVoidId, blueprintRevisionId: bp1Id,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: BASE_NOW,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier, sourceSnapshotId, locator: 'p:1', excerpt: 'Treatment evidence.', rightsStatus: 'permitted',
      })
      const milestones: Id<'learnMilestones'>[] = []
      for (let i = 0; i < 3; i++) {
        milestones.push(await ctx.db.insert('learnMilestones', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bp1Id, order: i, title: `TM ${i + 1}`,
        }))
      }
      const objectives: Id<'learnObjectives'>[] = []
      for (let i = 0; i < 6; i++) {
        const objId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bp1Id, milestoneId: milestones[Math.floor(i / 2)]!,
          order: i, title: `TO ${i + 1}`, capability: `TC ${i + 1}`, estimatedMinutes: 20, coverage: 'strong',
          assessmentContract: ASSESSMENT_CONTRACT,
        })
        objectives.push(objId)
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: objId, sourceSnapshotId, coverage: 'strong' })
      }
      return { objectives }
    })

    const accBp1 = await owner.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: CONTRACT, blueprintRevisionId: bp1Id, expectedRecordRevision: 1, expectedVoidRevision: 2, idempotencyKey: 'treat-acc-bp1',
    })
    expect(accBp1.status).toBe('ok')
    if (accBp1.status !== 'ok') throw new Error('Expected accepted bp1')

    await t.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bp1Id, objectiveId: seeded.objectives[i]!,
          kind: 'calibration', attemptedAt: BASE_NOW, idempotencyKey: `treat-cal-${i}`, serverScorePercent: 55,
          usedHint: false, usedReveal: false, confidence: 3, rubricVersion: ASSESSMENT_CONTRACT.version,
          blueprintRecordRevision: accBp1.blueprintRevision.recordRevision, masteryStateAfter: 'learning', result: 'learning',
          teachingExecutionRef: expectedRef,
        })
      }
    })
    const compCal = await owner.mutation(api.learnV2Teaching.completeCalibration, {
      contract: CONTRACT, blueprintRevisionId: bp1Id, expectedBlueprintRecordRevision: accBp1.blueprintRevision.recordRevision,
      expectedVoidRevision: 3, idempotencyKey: 'treat-comp-cal1',
    })
    expect(compCal.status).toBe('ok')

    const prev1 = await owner.mutation(api.learnV2Teaching.createPlanPreview, {
      contract: CONTRACT, learningVoidId, blueprintRevisionId: bp1Id, expectedVoidRevision: 4,
      expectedBlueprintRecordRevision: accBp1.blueprintRevision.recordRevision, idempotencyKey: 'treat-prev1',
      schedulingInput: schedulingInput(),
    })
    expect(prev1.status).toBe('ok')
    if (prev1.status !== 'ok') throw new Error('Expected preview1')
    const plan1Id = prev1.receipt._id as Id<'studyPlanRevisions'>

    const accPlan1 = await owner.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: CONTRACT, studyPlanRevisionId: plan1Id, expectedVoidRevision: 4, expectedPlanRecordRevision: 1, idempotencyKey: 'treat-acc-plan1',
    })
    expect(accPlan1.status).toBe('ok')

    const plan1Sessions = await t.run(ctx =>
      ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id)).take(10))
    const s1 = plan1Sessions[0]!
    const s2 = plan1Sessions[1]!

    // In-progress session defers versioned reflowFutureIncomplete!
    await t.run(ctx => ctx.db.patch(s1._id, { status: 'in_progress', revision: 2 }))
    await expectDeferred(
      owner.mutation(api.learnV2Teaching.reflowFutureIncomplete, {
        contract: CONTRACT, studyPlanRevisionId: plan1Id, expectedPlanRecordRevision: 2, idempotencyKey: 'treat-reflow-blocked',
      }),
      ['active_in_progress_session'],
    )

    // Complete session 1 and stamp Phase D progression fields on s2 -> versioned reflow preserves non-workload progression fields
    // and enforces authoritative D7 workload derivation (replacing unverified compact pins with standard) while pinning teachingEpochPin!
    const treatBasisAttemptId = await t.run(async (ctx) => {
      const attId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId: bp1Id, objectiveId: s2.primaryObjectiveId, kind: 'independent_application',
        attemptedAt: BASE_NOW, idempotencyKey: 'treat-p1-2-basis', serverScorePercent: 60, usedHint: false, usedReveal: false,
        confidence: 3, rubricVersion: ASSESSMENT_CONTRACT.version, blueprintRecordRevision: accBp1.blueprintRevision.recordRevision,
        masteryStateAfter: 'learning', result: 'learning', teachingExecutionRef: expectedRef,
      })
      await ctx.db.patch(s1._id, { status: 'completed', revision: 3 })
      await ctx.db.patch(s2._id, {
        basisAttemptId: attId,
        teachingPurpose: 'remediation',
        followUpReason: 'scored_remediation',
        effectiveDurationMinutes: 20,
        originalEstimatedMinutes: 30,
        workloadTreatment: 'calibration_compact',
        workloadProofAttemptId: attId,
        workloadExpiresAt: BASE_NOW + 7 * 86_400_000,
      })
      return attId
    })
    const reflow1 = await owner.mutation(api.learnV2Teaching.reflowFutureIncomplete, {
      contract: CONTRACT, studyPlanRevisionId: plan1Id, expectedPlanRecordRevision: 2, idempotencyKey: 'treat-reflow-ok',
    })
    expect(reflow1.status).toBe('ok')
    if (reflow1.status !== 'ok') throw new Error('Expected treatment reflow')
    const plan2Id = reflow1.receipt.successorPlanRevisionId!
    const treatPlan2Sessions = await t.run(ctx =>
      ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id)).take(10))
    const treatS2Successor = treatPlan2Sessions.find(s => s.placementId === s2.placementId)
    expect(treatS2Successor).toMatchObject({
      basisAttemptId: treatBasisAttemptId,
      teachingPurpose: 'remediation',
      followUpReason: 'scored_remediation',
      effectiveDurationMinutes: 20,
      originalEstimatedMinutes: 20,
      workloadTreatment: 'standard',
    })
    expect(treatS2Successor?.workloadProofAttemptId).toBeUndefined()
    expect(treatS2Successor?.workloadExpiresAt).toBeUndefined()

    // Prepare candidate bp2 via versioned forkBlueprintDraft -> replaceDraftMap -> acceptBlueprintMap!
    const fork2 = await owner.mutation(api.learnV2Teaching.forkBlueprintDraft, {
      contract: CONTRACT, blueprintRevisionId: bp1Id, expectedRecordRevision: accBp1.blueprintRevision.recordRevision,
      expectedVoidRevision: 5, idempotencyKey: 'treat-fork-bp2',
    })
    expect(fork2.status).toBe('ok')
    if (fork2.status !== 'ok') throw new Error('Expected treatment fork')
    const bp2Id = fork2.blueprintRevision._id
    const clonedSrc = (await t.run(ctx =>
      ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_blueprintRevisionId', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', bp2Id)).first()))!
    const edit2 = await owner.mutation(api.learnV2Teaching.replaceDraftMap, {
      contract: CONTRACT, blueprintRevisionId: bp2Id, expectedRecordRevision: 1, expectedVoidRevision: 5,
      idempotencyKey: 'treat-edit-bp2', candidate: editedCandidate(clonedSrc._id, 'TreatmentBp2'),
    })
    expect(edit2.status).toBe('ok')
    const swap2 = await owner.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: CONTRACT, blueprintRevisionId: bp2Id, expectedRecordRevision: 2, expectedVoidRevision: 5,
      idempotencyKey: 'treat-swap-bp2',
    })
    expect(swap2.status).toBe('ok')

    const verified = await t.run(async (ctx) => ({
      receipts: await ctx.db.query('learnRevisionHandoffReceipts')
        .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', learningVoidId))
        .take(10),
      historyWithRef: await readCompletedHistoryProjection(ctx, {
        userId: OWNER.tokenIdentifier, learningVoidId, expectedTeachingExecutionRef: expectedRef,
      }),
      historyWithoutRef: await readCompletedHistoryProjection(ctx, {
        userId: OWNER.tokenIdentifier, learningVoidId,
      }),
      plan2: await ctx.db.get(plan2Id),
    }))
    expect(verified.receipts).toHaveLength(2)
    expect(verified.receipts.every(r => r.teachingEpochPin?.epochId === treatmentEpoch.epochId)).toBe(true)
    expect(verified.plan2?.status).toBe('superseded')
    expect(verified.historyWithoutRef).toBeNull()
    expect(verified.historyWithRef?.completedSessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ studySessionId: s1._id, executionAuthority: 'read_only_history' }),
    ]))
  })

  test('12. Stage A P1-1: guard catches carried in_progress sessions on activePlan._id (unprojected & compact), dedicated fixed compact checks, and ancestors > 8 / legacyParentRevisionId overflow', async () => {
    const setup = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })

    // Seed a superseded parent plan revision so carried sessions can point to activePlan._id.
    const { parentPlanId, unprojectedCarriedId, compactOrdinarySessionId, compactFixedSessionId, dedicatedCheckSessionId } = await setup.t.run(async (ctx) => {
      const parentId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: setup.studyPlanId,
        learningVoidId: setup.learningVoidId,
        revision: 0,
        recordRevision: 1,
        status: 'superseded',
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        timezone: TIMEZONE,
        createdAt: BASE_NOW - 86_400_000,
        acceptedAt: BASE_NOW - 86_400_000,
        updatedAt: BASE_NOW - 86_400_000,
      })
      const unprojId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: parentId,
        carriedPlanRevisionId: setup.planRevisionId,
        primaryObjectiveId: setup.objectiveIds[0]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 3_600_000,
        scheduledEndAt: BASE_NOW - 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'learning',
        schedulerVersion: 'learn-v2.scheduler.v1',
      })
      const compOrdId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: parentId,
        carriedPlanRevisionId: setup.planRevisionId,
        hasCompactState: true,
        primaryObjectiveId: setup.objectiveIds[1]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW - 3_600_000,
        scheduledEndAt: BASE_NOW - 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'learning',
        schedulerVersion: 'learn-v2.scheduler.v1',
      })
      const compFixedId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: parentId,
        carriedPlanRevisionId: setup.planRevisionId,
        hasCompactState: true,
        primaryObjectiveId: setup.objectiveIds[2]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW - 3_600_000,
        scheduledEndAt: BASE_NOW - 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      const dedCheckId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: setup.planRevisionId,
        hasCompactState: true,
        primaryObjectiveId: setup.objectiveIds[3]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW - 1_800_000,
        scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      return {
        parentPlanId: parentId,
        unprojectedCarriedId: unprojId,
        compactOrdinarySessionId: compOrdId,
        compactFixedSessionId: compFixedId,
        dedicatedCheckSessionId: dedCheckId,
      }
    })

    // 1. Unprojected carried in_progress session pointing to activePlan._id blocks even without hasCarriedApplications/reflowAuthority!
    const dUnproj = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dUnproj.status).toBe('blocked')
    expect(dUnproj.reasonCodes).toContain('active_in_progress_session')
    expect(dUnproj.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: unprojectedCarriedId, studyPlanRevisionId: parentPlanId }),
    ]))

    // Clear unprojected carried session and seed compact ordinary carried in_progress state (fixed: false).
    const compactOrdStateId = await setup.t.run(async (ctx) => {
      await ctx.db.patch(unprojectedCarriedId, { status: 'completed' })
      return await ctx.db.insert('learnSessionStates', {
        userId: OWNER.tokenIdentifier,
        sessionId: compactOrdinarySessionId,
        sessionCreatedAt: BASE_NOW - 3_600_000,
        fixed: false,
        studyPlanRevisionId: parentPlanId,
        carriedPlanRevisionId: setup.planRevisionId,
        primaryObjectiveId: setup.objectiveIds[1]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 3_600_000,
        scheduledEndAt: BASE_NOW - 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'learning',
        schedulerVersion: 'learn-v2.scheduler.v1',
      })
    })
    const dCompOrd = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dCompOrd.status).toBe('blocked')
    expect(dCompOrd.reasonCodes).toContain('active_in_progress_session')
    expect(dCompOrd.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: compactOrdinarySessionId }),
    ]))

    // Clear compact ordinary carried state and seed compact fixed carried in_progress state (fixed: true).
    const compactFixedStateId = await setup.t.run(async (ctx) => {
      await ctx.db.patch(compactOrdStateId, { status: 'completed' })
      return await ctx.db.insert('learnSessionStates', {
        userId: OWNER.tokenIdentifier,
        sessionId: compactFixedSessionId,
        sessionCreatedAt: BASE_NOW - 3_600_000,
        fixed: true,
        studyPlanRevisionId: parentPlanId,
        carriedPlanRevisionId: setup.planRevisionId,
        primaryObjectiveId: setup.objectiveIds[2]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 3_600_000,
        scheduledEndAt: BASE_NOW - 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
    })
    const dCompFixed = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dCompFixed.status).toBe('blocked')
    expect(dCompFixed.reasonCodes).toContain('active_in_progress_session')
    expect(dCompFixed.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: compactFixedSessionId }),
    ]))

    // Clear compact fixed carried state and seed dedicated fixed in_progress check on activePlan._id (with responses: true).
    const dedicatedStateId = await setup.t.run(async (ctx) => {
      await ctx.db.patch(compactFixedStateId, { status: 'completed' })
      return await ctx.db.insert('learnSessionStates', {
        userId: OWNER.tokenIdentifier,
        sessionId: dedicatedCheckSessionId,
        sessionCreatedAt: BASE_NOW - 1_800_000,
        fixed: true,
        studyPlanRevisionId: setup.planRevisionId,
        primaryObjectiveId: setup.objectiveIds[3]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 1_800_000,
        scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
    })
    const dDed = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dDed.status).toBe('blocked')
    expect(dDed.reasonCodes).toContain('active_in_progress_session')
    expect(dDed.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: dedicatedCheckSessionId }),
    ]))

    // Clear dedicated check and verify ancestors.length > 8 fails closed with carried_session_tracking_overflow!
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(dedicatedStateId, { status: 'completed' })
      const ancestors = Array.from({ length: 9 }, (_, index) => ({
        id: parentPlanId,
        revision: index + 1,
        acceptedRecordRevision: 1,
      }))
      await ctx.db.patch(setup.studyPlanId, {
        reflowAuthority: {
          headRevisionId: setup.planRevisionId,
          blueprintRevisionId: setup.blueprintId,
          blueprintRecordRevision: setup.blueprintRecordRevision,
          ancestors,
        },
      })
    })
    const dOverflowAncestors = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dOverflowAncestors.status).toBe('blocked')
    expect(dOverflowAncestors.reasonCodes).toContain('carried_session_tracking_overflow')

    // Verify legacyParentRevisionId also fails closed with carried_session_tracking_overflow!
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(setup.studyPlanId, {
        reflowAuthority: {
          headRevisionId: setup.planRevisionId,
          blueprintRevisionId: setup.blueprintId,
          blueprintRecordRevision: setup.blueprintRecordRevision,
          ancestors: [{ id: parentPlanId, revision: 1, acceptedRecordRevision: 1 }],
          legacyParentRevisionId: parentPlanId,
        },
      })
    })
    const dLegacyOverflow = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dLegacyOverflow.status).toBe('blocked')
    expect(dLegacyOverflow.reasonCodes).toContain('carried_session_tracking_overflow')
  })

  test('13. Stage A P1-2: same-blueprint reflow preserves all 8 Phase D progression fields, enforces [openAt, closeAt] on remapped obligations, and keeps unopened check shells reachable via reflowAuthority', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const [missedShell, preservedShell, checkShell] = setup.sessions
    expect(missedShell && preservedShell && checkShell).toBeTruthy()

    // Seed Phase D follow-up + workload fields on BOTH a replaced (missed) shell and a preserved future shell,
    // plus an unopened check shell on the superseded plan while responses=false.
    const { basisAttemptId, unopenedOppId } = await setup.t.run(async (ctx) => {
      const basisId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: missedShell!.primaryObjectiveId,
        kind: 'independent_application',
        attemptedAt: BASE_NOW - 10_000,
        idempotencyKey: 'd6-p1-2-basis-attempt',
        serverScorePercent: 55,
        usedHint: false,
        usedReveal: false,
        confidence: 2,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        masteryStateAfter: 'learning',
        result: 'learning',
      })
      const proofId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: preservedShell!.primaryObjectiveId,
        kind: 'calibration',
        attemptedAt: BASE_NOW - 20_000,
        idempotencyKey: 'd6-p1-2-proof-attempt',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        masteryStateAfter: 'provisionally_known',
        result: 'provisionally_known',
      })
      await ctx.db.patch(missedShell!._id, {
        status: 'missed',
        revision: 3,
        missedAt: BASE_NOW,
        basisAttemptId: basisId,
        teachingPurpose: 'remediation',
        followUpReason: 'scored_remediation',
        effectiveDurationMinutes: 25,
        originalEstimatedMinutes: 30,
        workloadTreatment: 'standard',
        workloadProofAttemptId: proofId,
        workloadExpiresAt: BASE_NOW + 14 * 86_400_000,
      })
      await ctx.db.patch(preservedShell!._id, {
        basisAttemptId: basisId,
        teachingPurpose: 'review',
        followUpReason: 'scheduled_review',
        effectiveDurationMinutes: 15,
        originalEstimatedMinutes: 30,
        workloadTreatment: 'calibration_compact',
        workloadProofAttemptId: proofId,
        workloadExpiresAt: BASE_NOW + 14 * 86_400_000,
      })
      const oppId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: checkShell!.primaryObjectiveId,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: checkShell!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-p1-2-unopened-check',
        phase: 'ready',
        purpose: { kind: 'independent_application' },
      })
      await ctx.db.patch(checkShell!._id, {
        assessmentOpportunityId: oppId,
        assessmentPurpose: 'independent_application',
      })
      // Register a materialized obligation whose [openAt, closeAt] window EXCLUDES preservedShell's time -> must defer!
      const badObligation = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: preservedShell!.primaryObjectiveId,
        studyPlanId: setup.studyPlanId,
        obligationKind: 'retained_check',
        status: 'materialized',
        studySessionId: preservedShell!._id,
        firstIndependentLocalDate: '2030-09-10',
        timezone: TIMEZONE,
        openAt: preservedShell!.scheduledEndAt! + 86_400_000,
        closeAt: preservedShell!.scheduledEndAt! + 2 * 86_400_000,
        now: BASE_NOW,
      })
      return { basisAttemptId: basisId, workloadProofAttemptId: proofId, unopenedOppId: oppId, badObligationId: badObligation.obligationId }
    })

    // 1. Out-of-window materialized obligation must defer with obligation_window_violation and keep old plan active!
    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: setup.planRevisionId,
        expectedPlanRecordRevision: setup.planRecordRevision,
        idempotencyKey: 'd6-p1-2-window-violation',
      }),
      ['obligation_window_violation'],
    )
    const afterViolation = await setup.t.run(ctx => ctx.db.get(setup.studyPlanId))
    expect(afterViolation?.activeRevisionId).toBe(setup.planRevisionId)

    // Fix the obligation's [openAt, closeAt] window to cover preservedShell, then verify reflow succeeds!
    await setup.t.run(async (ctx) => {
      const obligations = await ctx.db.query('learnEarnedObligations')
        .withIndex('by_userId_and_learningVoidId_and_status', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId).eq('status', 'materialized'))
        .take(5)
      for (const ob of obligations) {
        await ctx.db.patch(ob._id, {
          openAt: preservedShell!.scheduledStartAt - 3_600_000,
          closeAt: preservedShell!.scheduledEndAt! + 3_600_000,
        })
      }
    })

    const reflowOk = await setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: setup.planRevisionId,
      expectedPlanRecordRevision: setup.planRecordRevision,
      idempotencyKey: 'd6-p1-2-reflow-ok',
    })
    expect(reflowOk.successorPlanRevisionId).toBeDefined()
    const successorPlanId = reflowOk.successorPlanRevisionId!

    const afterOk = await setup.t.run(async (ctx) => ({
      planRoot: await ctx.db.get(setup.studyPlanId),
      successorSessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', successorPlanId))
        .take(20),
      unopenedCheck: await ctx.db.get(checkShell!._id),
    }))

    // Verify compatible non-workload Phase D progression fields survived onto BOTH the replaced successor shell
    // AND the carried preserved shell, while workload fields reflect authoritative D7 live derivation (no unverified compact pins)!
    const replacedSuccessor = afterOk.successorSessions.find(s => s.placementId === missedShell!.placementId)
    expect(replacedSuccessor).toMatchObject({
      basisAttemptId,
      teachingPurpose: 'remediation',
      followUpReason: 'scored_remediation',
      effectiveDurationMinutes: 20,
      originalEstimatedMinutes: 20,
      workloadTreatment: 'standard',
    })
    expect(replacedSuccessor?.workloadProofAttemptId).toBeUndefined()
    expect(replacedSuccessor?.workloadExpiresAt).toBeUndefined()
    const preservedSuccessor = afterOk.successorSessions.find(s => s.placementId === preservedShell!.placementId)
    expect(preservedSuccessor).toMatchObject({
      basisAttemptId,
      teachingPurpose: 'review',
      followUpReason: 'scheduled_review',
      effectiveDurationMinutes: 20,
      originalEstimatedMinutes: 20,
      workloadTreatment: 'standard',
    })
    expect(preservedSuccessor?.workloadProofAttemptId).toBeUndefined()
    expect(preservedSuccessor?.workloadExpiresAt).toBeUndefined()

    // Verify unopened check shell stayed on superseded plan AND planRoot.reflowAuthority recorded lineage even with responses=false!
    expect(afterOk.unopenedCheck?.assessmentOpportunityId).toBe(unopenedOppId)
    expect(afterOk.planRoot?.reflowAuthority).toMatchObject({
      headRevisionId: successorPlanId,
      blueprintRevisionId: setup.blueprintId,
      blueprintRecordRevision: setup.blueprintRecordRevision,
      ancestors: [expect.objectContaining({ id: setup.planRevisionId })],
    })

    // Verify unopened check shell defers with unopened_check_reflow_authority_unavailable when lineage cannot be recorded (e.g. missing acceptedAt on active plan)!
    await setup.t.run(async (ctx) => {
      const nextShell = afterOk.successorSessions[0]!
      await ctx.db.patch(nextShell._id, {
        assessmentOpportunityId: unopenedOppId,
        assessmentPurpose: 'independent_application',
      })
      await ctx.db.patch(successorPlanId, { acceptedAt: undefined })
    })
    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: successorPlanId,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'd6-p1-2-unopened-authority-unavailable',
      }),
      ['unopened_check_reflow_authority_unavailable'],
    )
  })

  test('14. Stage A P1-3: markStudySessionMissed refuses without mutating session or opportunity state on guarded expired carried in_progress sessions', async () => {
    const setup = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })

    const { carriedSessionId, oppId } = await setup.t.run(async (ctx) => {
      const parentPlanId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: setup.studyPlanId,
        learningVoidId: setup.learningVoidId,
        revision: 1,
        recordRevision: 3,
        status: 'superseded',
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        timezone: TIMEZONE,
        createdAt: BASE_NOW - 86_400_000,
        acceptedAt: BASE_NOW - 86_400_000,
        updatedAt: BASE_NOW - 86_400_000,
      })
      await ctx.db.patch(setup.planRevisionId, {
        revision: 2,
        changeReason: 'future_incomplete_reflow',
        parentRevisionId: parentPlanId,
      })
      await ctx.db.patch(setup.studyPlanId, {
        hasCarriedApplications: true,
        reflowAuthority: {
          headRevisionId: setup.planRevisionId,
          blueprintRevisionId: setup.blueprintId,
          blueprintRecordRevision: setup.blueprintRecordRevision,
          ancestors: [{ id: parentPlanId, revision: 1, acceptedRecordRevision: 2 }],
        },
      })
      const sessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: parentPlanId,
        carriedPlanRevisionId: setup.planRevisionId,
        primaryObjectiveId: setup.objectiveIds[0]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 7_200_000,
        scheduledEndAt: BASE_NOW - 3_600_000,
        timezone: TIMEZONE,
        placementKind: 'learning',
        schedulerVersion: 'learn-v2.scheduler.v1',
        assessmentPurpose: 'independent_application',
      })
      const contentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier,
        studySessionId: sessionId,
        studyPlanRevisionId: parentPlanId,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: setup.objectiveIds[0]!,
        revision: 1,
        status: 'published',
        inputDigest: 'content-digest',
        assessmentRubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        generatorVersion: 'd6-test.v1',
        createdAt: BASE_NOW - 7_200_000,
        publishedAt: BASE_NOW - 7_200_000,
      })
      const promptText = 'Explain the core principle from the accepted evidence.'
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: 0,
        kind: 'independent_application',
        content: promptText,
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: 0,
        claim: 'Supported evidence claim for carried session.',
      })
      const supportId = await ctx.db.insert('learnClaimSupports', {
        userId: OWNER.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceExcerptId: setup.sourceExcerptId,
        sourceSnapshotId: setup.sourceSnapshotId,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
        verifierVersion: 'verifier.v1',
        confidence: 0.95,
      })
      const supportDoc = (await ctx.db.get(supportId))!
      const [contractDigest, rubricDigest, promptDigest, supportManifestDigest] = await Promise.all([
        privacyDigest(ASSESSMENT_CONTRACT),
        privacyDigest(ASSESSMENT_CONTRACT),
        privacyDigest(promptText),
        privacyDigest([supportDoc]),
      ])
      const opportunityId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: parentPlanId,
        studySessionId: sessionId,
        sessionContentId: contentId,
        delayedCheckId: 'd6-p1-3-carried-opp',
        phase: 'test_open',
        purpose: { kind: 'independent_application' },
      })
      const existingOpp = (await ctx.db.get(opportunityId))!
      if (existingOpp.assessmentPins.kind !== 'session_application') throw new Error('Expected session_application pins')
      await ctx.db.patch(opportunityId, {
        assessmentContractDigest: contractDigest,
        assessmentPins: {
          ...existingOpp.assessmentPins,
          promptDigest,
          rubricDigest,
          supportManifestDigest,
        },
      })
      await ctx.db.patch(sessionId, {
        startedSessionContentId: contentId,
        startedSessionContentRevision: 1,
        assessmentOpportunityId: opportunityId,
      })
      return { carriedSessionId: sessionId, oppId: opportunityId }
    })

    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.markStudySessionMissed, {
        studySessionId: carriedSessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'd6-p1-3-mark-missed-carried',
      }),
      ['active_in_progress_session'],
    )

    const after = await setup.t.run(async (ctx) => ({
      session: await ctx.db.get(carriedSessionId),
      opportunity: await ctx.db.get(oppId),
      receipt: await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'd6-p1-3-mark-missed-carried'))
        .unique(),
    }))
    expect(after.session?.status).toBe('in_progress')
    expect(after.session?.revision).toBe(2)
    expect(after.opportunity?.phase).toBe('test_open')
    expect(after.receipt).toBeNull()
  })

  test('15. Stage A P2-1: completeCalibration and completeTreatmentCalibrationInTx defer while calibration scoring is active and succeed once settled', async () => {
    // Part A: legacy/ordinary guarded completeCalibration
    const setup = await setupGuardedVoid({ withAcceptedPlan: false })
    const jobId = await setup.t.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId: setup.blueprintId,
          objectiveId: setup.objectiveIds[i]!,
          kind: 'calibration',
          attemptedAt: BASE_NOW,
          idempotencyKey: `d6-p2-1-cal-${i}`,
          serverScorePercent: 60,
          usedHint: false,
          usedReveal: false,
          confidence: 3,
          rubricVersion: ASSESSMENT_CONTRACT.version,
          blueprintRecordRevision: setup.blueprintRecordRevision,
          masteryStateAfter: 'learning',
          result: 'learning',
        })
      }
      return await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        type: 'calibration_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey: 'd6-p2-1-active-cal-job',
        leaseToken: 'cal-lease-1',
        leaseExpiresAt: BASE_NOW + 60_000,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
    })

    await expectDeferred(
      setup.owner.mutation(api.learnV2MapCalibration.completeCalibration, {
        blueprintRevisionId: setup.blueprintId,
        expectedBlueprintRecordRevision: setup.blueprintRecordRevision,
        expectedVoidRevision: setup.voidRevision,
        idempotencyKey: 'd6-p2-1-complete-blocked',
      }),
      ['active_calibration_scoring'],
    )
    const voidWhileBlocked = await setup.t.run(ctx => ctx.db.get(setup.learningVoidId))
    expect(voidWhileBlocked?.status).toBe('calibration')

    await setup.t.run(ctx => ctx.db.patch(jobId, { status: 'succeeded', leaseToken: undefined, leaseExpiresAt: undefined, revision: 2 }))
    const completed = await setup.owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: setup.blueprintId,
      expectedBlueprintRecordRevision: setup.blueprintRecordRevision,
      expectedVoidRevision: setup.voidRevision,
      idempotencyKey: 'd6-p2-1-complete-ok',
    })
    expect(completed.status).toBe('plan_review')

    // Part B: versioned treatment completeCalibration (completeTreatmentCalibrationInTx)
    const { CONTRACT, treatmentEpoch, expectedRef } = buildTreatmentEpoch('d6-p2-1-treatment-epoch')
    flags.hasEpochs = true
    flags.approvedEpochs = [treatmentEpoch]
    flags.phaseDAdmission = true
    const t2 = convexTest(schema, modules)
    const owner2 = t2.withIdentity(OWNER)
    await owner2.mutation(api.users.upsertUser, {})
    await t2.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
    await t2.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      await ctx.db.patch(user!._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpoch.epochId,
          digest: treatmentEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
    })
    const folderId = await owner2.mutation(api.folders.createFolder, { name: 'P2-1 Treatment' })
    const createdVoid = await owner2.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'P2-1 Treatment Void', idempotencyKey: 'p2-1-treat-void',
    })
    if (createdVoid.status !== 'ok') throw new Error('Expected treatment void')
    const createdBp = await owner2.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT, learningVoidId: createdVoid.learningVoid._id, expectedVoidRevision: 1, idempotencyKey: 'p2-1-treat-bp',
    })
    if (createdBp.status !== 'ok') throw new Error('Expected treatment bp')
    const bpId = createdBp.blueprintRevision._id
    const treatObjectives = await t2.run(async (ctx) => {
      await ctx.db.patch(createdVoid.learningVoid._id, { status: 'map_review' })
      await ctx.db.patch(bpId, { status: 'map_review' })
      const srcId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier, learningVoidId: createdVoid.learningVoid._id, origin: 'user_url', externalKey: 'https://example.com/p2-1',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier, sourceIdentityId: srcId, learningVoidId: createdVoid.learningVoid._id, blueprintRevisionId: bpId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: BASE_NOW,
      })
      await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId: snapId, locator: 'p:1', excerpt: 'Evidence.', rightsStatus: 'permitted' })
      const milestones: Id<'learnMilestones'>[] = []
      for (let i = 0; i < 3; i++) {
        milestones.push(await ctx.db.insert('learnMilestones', { userId: OWNER.tokenIdentifier, blueprintRevisionId: bpId, order: i, title: `M${i + 1}` }))
      }
      const objs: Id<'learnObjectives'>[] = []
      for (let i = 0; i < 6; i++) {
        const oid = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bpId, milestoneId: milestones[Math.floor(i / 2)]!, order: i,
          title: `O${i + 1}`, capability: `C${i + 1}`, estimatedMinutes: 20, coverage: 'strong', assessmentContract: ASSESSMENT_CONTRACT,
        })
        objs.push(oid)
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: oid, sourceSnapshotId: snapId, coverage: 'strong' })
      }
      return objs
    })
    const accBp = await owner2.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: CONTRACT, blueprintRevisionId: bpId, expectedRecordRevision: 1, expectedVoidRevision: 2, idempotencyKey: 'p2-1-treat-acc',
    })
    if (accBp.status !== 'ok') throw new Error('Expected accepted treatment bp')

    const treatJobId = await t2.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bpId, objectiveId: treatObjectives[i]!, kind: 'calibration',
          attemptedAt: BASE_NOW, idempotencyKey: `p2-1-treat-cal-${i}`, serverScorePercent: 60, usedHint: false, usedReveal: false,
          confidence: 3, rubricVersion: ASSESSMENT_CONTRACT.version, blueprintRecordRevision: accBp.blueprintRevision.recordRevision,
          masteryStateAfter: 'learning', result: 'learning', teachingExecutionRef: expectedRef,
        })
      }
      return await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier, learningVoidId: createdVoid.learningVoid._id, blueprintRevisionId: bpId,
        type: 'calibration_scoring', status: 'leased', revision: 1, idempotencyKey: 'p2-1-treat-active-job',
        leaseToken: 'treat-cal-lease', leaseExpiresAt: BASE_NOW + 60_000, teachingExecutionRef: expectedRef,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
    })
    await expectDeferred(
      owner2.mutation(api.learnV2Teaching.completeCalibration, {
        contract: CONTRACT, blueprintRevisionId: bpId, expectedBlueprintRecordRevision: accBp.blueprintRevision.recordRevision,
        expectedVoidRevision: 3, idempotencyKey: 'p2-1-treat-complete-blocked',
      }),
      ['active_calibration_scoring'],
    )
    await t2.run(ctx => ctx.db.patch(treatJobId, { status: 'succeeded', leaseToken: undefined, leaseExpiresAt: undefined, revision: 2 }))
    const treatCompleted = await owner2.mutation(api.learnV2Teaching.completeCalibration, {
      contract: CONTRACT, blueprintRevisionId: bpId, expectedBlueprintRecordRevision: accBp.blueprintRevision.recordRevision,
      expectedVoidRevision: 3, idempotencyKey: 'p2-1-treat-complete-ok',
    })
    expect(treatCompleted.status).toBe('ok')
  })

  test('16. Stage A P2-2: guard blocks delivered-but-still-ready opportunities (deliveryGrantId !== undefined) and uses purpose.horizonDays fallback for measurement_delayed', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })

    // 1. Seed a delivered-but-still-ready opportunity (deliveryGrantId set, submissionId omitted, phase === 'ready').
    const { deliveredOppId, assignmentId, day30OppId, day30AttemptId } = await setup.t.run(async (ctx) => {
      const oppId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-p2-2-delivered-ready',
        phase: 'ready',
        purpose: { kind: 'independent_application' },
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        ...BASE_MEASUREMENT,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: setup.objectiveIds[0]!,
        studySessionId: setup.sessions[0]!._id,
        assessmentOpportunityId: oppId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: 'p'.repeat(64),
        deliveryReceiptHash: 'g'.repeat(64),
        serverTime: BASE_NOW,
        policyVersion: 'disclosure.v1',
        provenanceVersion: 'grant.v1',
      })
      await ctx.db.patch(oppId, { deliveryGrantId: grantId })

      const { assignmentId: aId } = await seedFrozenAssignment(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[1]!,
        assignmentKey: 'd6-p2-2-fallback-assignment',
        admitted: true,
      })
      const makeTerminalAttempt = async (key: string) => await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.blueprintId,
        objectiveId: setup.objectiveIds[1]!,
        kind: 'retained_transfer',
        attemptedAt: BASE_NOW,
        idempotencyKey: key,
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        masteryStateAfter: 'retained',
        result: 'retained',
      })
      const coldAtt = await makeTerminalAttempt('d6-p2-2-cold-att')
      const day7Att = await makeTerminalAttempt('d6-p2-2-day7-att')
      const day30Att = await makeTerminalAttempt('d6-p2-2-day30-att')
      await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[1]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-p2-2-cold',
        phase: 'scored_pass',
        purpose: { kind: 'measurement_cold', assignmentId: aId, protocolVersion: 'protocol.v1' },
        assignmentId: aId,
        authoritativeAttemptId: coldAtt,
      })
      await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[1]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-p2-2-day7',
        phase: 'scored_pass',
        purpose: { kind: 'measurement_delayed', assignmentId: aId, horizonDays: 7, clock: makeTestClock(7, BASE_NOW + 7 * 86_400_000, BASE_NOW + 8 * 86_400_000) },
        assignmentId: aId,
        horizonDays: 7,
        authoritativeAttemptId: day7Att,
      })
      // Omit top-level horizonDays on Day-30 opportunity so matching MUST use purpose.horizonDays!
      const d30Id = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[1]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-p2-2-day30-fallback',
        phase: 'ready',
        purpose: { kind: 'measurement_delayed', assignmentId: aId, horizonDays: 30, clock: makeTestClock(30, BASE_NOW + 30 * 86_400_000, BASE_NOW + 32 * 86_400_000) },
        assignmentId: aId,
      })
      return { deliveredOppId: oppId, assignmentId: aId, day30OppId: d30Id, day30AttemptId: day30Att }
    })

    // Delivered-but-still-ready opportunity blocks even plan_reflow with active_assessment_delivered!
    const dDelivered = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dDelivered.status).toBe('blocked')
    expect(dDelivered.reasonCodes).toContain('active_assessment_delivered')
    expect(dDelivered.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'assessment_opportunity', assessmentOpportunityId: deliveredOppId }),
    ]))

    // Blueprint replacement sees Day-30 via purpose.horizonDays fallback as outstanding_measurement_day30 (NOT unmaterialized_measurement_day30)!
    await setup.t.run(ctx => ctx.db.patch(deliveredOppId, { phase: 'cancelled' }))
    const dFallbackOutstanding = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'blueprint_replacement',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dFallbackOutstanding.status).toBe('blocked')
    expect(dFallbackOutstanding.reasonCodes).toContain('outstanding_measurement_day30')
    expect(dFallbackOutstanding.reasonCodes).not.toContain('unmaterialized_measurement_day30')
    expect(dFallbackOutstanding.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'measurement_assignment', assignmentId, horizon: 'day30' }),
    ]))

    // Once Day-30 opportunity (still with top-level horizonDays omitted!) reaches scored_pass with authoritativeAttemptId, guard allows replacement!
    await setup.t.run(ctx => ctx.db.patch(day30OppId, { phase: 'scored_pass', authoritativeAttemptId: day30AttemptId }))
    const dAllowed = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'blueprint_replacement',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dAllowed.status).toBe('allowed')
  })

  test('17. Stage A P2-3: acceptPlanPreview and acceptPlanPreviewInTx displacing an active plan bump guardRevision, write learnRevisionHandoffReceipts, and stamp committedGuardRevision', async () => {
    // Part A: ordinary acceptPlanPreview displacing an existing studyPlan.activeRevisionId
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const { beforeGuardRevision, beforeVoidRevision, plan2Id } = await setup.t.run(async (ctx) => {
      const voidRow = (await ctx.db.get(setup.learningVoidId))!
      const plan1 = (await ctx.db.get(setup.planRevisionId))!
      // Re-enter plan_review with activeRevisionId still pointing to plan1 and a feasible draft rev 2 ready to accept.
      await ctx.db.patch(setup.learningVoidId, { status: 'plan_review' })
      const draftPlan2Id = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: setup.studyPlanId,
        learningVoidId: setup.learningVoidId,
        revision: plan1.revision + 1,
        recordRevision: 1,
        status: 'draft',
        parentRevisionId: plan1._id,
        changeReason: 'session_length_changed',
        blueprintRevisionId: plan1.blueprintRevisionId,
        blueprintRecordRevision: plan1.blueprintRecordRevision,
        schedulerVersion: plan1.schedulerVersion,
        timezone: plan1.timezone,
        inputSnapshot: plan1.inputSnapshot,
        resultSnapshot: plan1.resultSnapshot,
        feasibility: 'feasible',
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return {
        beforeGuardRevision: voidRow.replacementGuardRevision ?? 0,
        beforeVoidRevision: voidRow.revision,
        plan2Id: draftPlan2Id,
      }
    })

    const accepted2 = await setup.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan2Id,
      expectedVoidRevision: beforeVoidRevision,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd6-p2-3-accept-2',
    })
    expect(accepted2.status).toBe('accepted')

    const afterA = await setup.t.run(async (ctx) => ({
      voidRow: await ctx.db.get(setup.learningVoidId),
      plan1: await ctx.db.get(setup.planRevisionId),
      plan2: await ctx.db.get(plan2Id),
      receipts: await ctx.db.query('learnRevisionHandoffReceipts')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', setup.learningVoidId))
        .take(10),
    }))
    expect(afterA.plan1?.status).toBe('superseded')
    expect(afterA.voidRow?.replacementGuardRevision).toBe(beforeGuardRevision + 1)
    expect(afterA.plan2?.replacementGuardRevision).toBe(beforeGuardRevision + 1)
    expect(afterA.receipts).toHaveLength(1)
    expect(afterA.receipts[0]).toMatchObject({
      command: 'plan_reflow',
      previousPlanRevisionId: setup.planRevisionId,
      nextPlanRevisionId: plan2Id,
      expectedGuardRevision: beforeGuardRevision,
      committedGuardRevision: beforeGuardRevision + 1,
    })

    // Part B: treatment acceptPlanPreviewInTx displacing an existing studyPlan.activeRevisionId
    const { CONTRACT, treatmentEpoch, expectedRef } = buildTreatmentEpoch('d6-p2-3-treatment-epoch')
    flags.hasEpochs = true
    flags.approvedEpochs = [treatmentEpoch]
    flags.phaseDAdmission = true
    const t2 = convexTest(schema, modules)
    const owner2 = t2.withIdentity(OWNER)
    await owner2.mutation(api.users.upsertUser, {})
    await t2.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
    await t2.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
      await ctx.db.patch(user!._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpoch.epochId,
          digest: treatmentEpoch.digest,
          boundAt: BASE_NOW,
        },
      })
    })
    const folderId = await owner2.mutation(api.folders.createFolder, { name: 'P2-3 Treatment' })
    const createdVoid = await owner2.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT, folderId, title: 'P2-3 Treatment Void', idempotencyKey: 'p2-3-treat-void',
    })
    if (createdVoid.status !== 'ok') throw new Error('Expected treatment void')
    const void2Id = createdVoid.learningVoid._id
    const createdBp = await owner2.mutation(api.learnV2Teaching.createBlueprintDraft, {
      contract: CONTRACT, learningVoidId: void2Id, expectedVoidRevision: 1, idempotencyKey: 'p2-3-treat-bp',
    })
    if (createdBp.status !== 'ok') throw new Error('Expected treatment bp')
    const bp2Id = createdBp.blueprintRevision._id
    const objs2 = await t2.run(async (ctx) => {
      await ctx.db.patch(void2Id, { status: 'map_review' })
      await ctx.db.patch(bp2Id, { status: 'map_review' })
      const srcId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier, learningVoidId: void2Id, origin: 'user_url', externalKey: 'https://example.com/p2-3',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier, sourceIdentityId: srcId, learningVoidId: void2Id, blueprintRevisionId: bp2Id,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: BASE_NOW,
      })
      await ctx.db.insert('learnSourceExcerpts', { userId: OWNER.tokenIdentifier, sourceSnapshotId: snapId, locator: 'p:1', excerpt: 'Evidence.', rightsStatus: 'permitted' })
      const milestones: Id<'learnMilestones'>[] = []
      for (let i = 0; i < 3; i++) {
        milestones.push(await ctx.db.insert('learnMilestones', { userId: OWNER.tokenIdentifier, blueprintRevisionId: bp2Id, order: i, title: `M${i + 1}` }))
      }
      const oids: Id<'learnObjectives'>[] = []
      for (let i = 0; i < 6; i++) {
        const oid = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bp2Id, milestoneId: milestones[Math.floor(i / 2)]!, order: i,
          title: `O${i + 1}`, capability: `C${i + 1}`, estimatedMinutes: 20, coverage: 'strong', assessmentContract: ASSESSMENT_CONTRACT,
        })
        oids.push(oid)
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId: oid, sourceSnapshotId: snapId, coverage: 'strong' })
      }
      return oids
    })
    const accBp = await owner2.mutation(api.learnV2Teaching.acceptBlueprintMap, {
      contract: CONTRACT, blueprintRevisionId: bp2Id, expectedRecordRevision: 1, expectedVoidRevision: 2, idempotencyKey: 'p2-3-treat-acc',
    })
    if (accBp.status !== 'ok') throw new Error('Expected accepted bp')
    await t2.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER.tokenIdentifier, blueprintRevisionId: bp2Id, objectiveId: objs2[i]!, kind: 'calibration',
          attemptedAt: BASE_NOW, idempotencyKey: `p2-3-treat-cal-${i}`, serverScorePercent: 55, usedHint: false, usedReveal: false,
          confidence: 3, rubricVersion: ASSESSMENT_CONTRACT.version, blueprintRecordRevision: accBp.blueprintRevision.recordRevision,
          masteryStateAfter: 'learning', result: 'learning', teachingExecutionRef: expectedRef,
        })
      }
    })
    await owner2.mutation(api.learnV2Teaching.completeCalibration, {
      contract: CONTRACT, blueprintRevisionId: bp2Id, expectedBlueprintRecordRevision: accBp.blueprintRevision.recordRevision,
      expectedVoidRevision: 3, idempotencyKey: 'p2-3-treat-comp',
    })
    const treatPrev1 = await owner2.mutation(api.learnV2Teaching.createPlanPreview, {
      contract: CONTRACT, learningVoidId: void2Id, blueprintRevisionId: bp2Id, expectedVoidRevision: 4,
      expectedBlueprintRecordRevision: accBp.blueprintRevision.recordRevision, idempotencyKey: 'p2-3-treat-prev1',
      schedulingInput: schedulingInput(),
    })
    if (treatPrev1.status !== 'ok') throw new Error('Expected preview1')
    const treatPlan1Id = treatPrev1.receipt._id as Id<'studyPlanRevisions'>
    await owner2.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: CONTRACT, studyPlanRevisionId: treatPlan1Id, expectedVoidRevision: 4, expectedPlanRecordRevision: 1, idempotencyKey: 'p2-3-treat-acc1',
    })
    const beforeB = await t2.run(async (ctx) => {
      const voidRow = (await ctx.db.get(void2Id))!
      const treatPlan1 = (await ctx.db.get(treatPlan1Id))!
      await ctx.db.patch(void2Id, { status: 'plan_review' })
      const draftTreatPlan2Id = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: treatPlan1.studyPlanId,
        learningVoidId: void2Id,
        revision: treatPlan1.revision + 1,
        recordRevision: 1,
        status: 'draft',
        parentRevisionId: treatPlan1._id,
        changeReason: 'session_length_changed',
        blueprintRevisionId: treatPlan1.blueprintRevisionId,
        blueprintRecordRevision: treatPlan1.blueprintRecordRevision,
        schedulerVersion: treatPlan1.schedulerVersion,
        timezone: treatPlan1.timezone,
        inputSnapshot: treatPlan1.inputSnapshot,
        resultSnapshot: treatPlan1.resultSnapshot,
        feasibility: 'feasible',
        teachingExecutionRef: expectedRef,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return {
        guardRevision: voidRow.replacementGuardRevision ?? 0,
        voidRevision: voidRow.revision,
        treatPlan2Id: draftTreatPlan2Id,
      }
    })
    const treatPlan2Id = beforeB.treatPlan2Id
    const treatAcc2 = await owner2.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: CONTRACT, studyPlanRevisionId: treatPlan2Id, expectedVoidRevision: beforeB.voidRevision, expectedPlanRecordRevision: 1, idempotencyKey: 'p2-3-treat-acc2',
    })
    expect(treatAcc2.status).toBe('ok')
    const afterB = await t2.run(async (ctx) => ({
      voidRow: await ctx.db.get(void2Id),
      plan1: await ctx.db.get(treatPlan1Id),
      plan2: await ctx.db.get(treatPlan2Id),
      receipts: await ctx.db.query('learnRevisionHandoffReceipts')
        .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', void2Id))
        .take(10),
    }))
    expect(afterB.plan1?.status).toBe('superseded')
    expect(afterB.voidRow?.replacementGuardRevision).toBe(beforeB.guardRevision + 1)
    expect(afterB.plan2?.replacementGuardRevision).toBe(beforeB.guardRevision + 1)
    expect(afterB.receipts).toHaveLength(1)
    expect(afterB.receipts[0]).toMatchObject({
      command: 'plan_reflow',
      previousPlanRevisionId: treatPlan1Id,
      nextPlanRevisionId: treatPlan2Id,
      committedGuardRevision: beforeB.guardRevision + 1,
      teachingEpochPin: expectedRef,
    })
  })

  test('18. Stage A P3-1: readCompletedHistoryProjection isolates pilot-scoped and retiring-pilot Voids', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    await setup.t.run(ctx => ctx.db.patch(setup.sessions[0]!._id, { status: 'completed', revision: 3 }))

    // Baseline ordinary Void is readable.
    const ordinary = await setup.t.run(ctx => readCompletedHistoryProjection(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
    }))
    expect(ordinary?.completedSessions).toHaveLength(1)

    // Pilot-scoped Void is withheld by default, readable only when allowPilotInternal: true.
    await setup.t.run(ctx => ctx.db.patch(setup.learningVoidId, { pilotScoped: true }))
    const pilotDefault = await setup.t.run(ctx => readCompletedHistoryProjection(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
    }))
    expect(pilotDefault).toBeNull()
    const pilotInternal = await setup.t.run(ctx => readCompletedHistoryProjection(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      allowPilotInternal: true,
    }))
    expect(pilotInternal?.completedSessions).toHaveLength(1)

    // Pilot-scoped folder also withholds by default.
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(setup.learningVoidId, { pilotScoped: undefined })
      await ctx.db.patch(setup.folderId, { pilotSpaceId: setup.learningVoidId })
    })
    const pilotFolderDefault = await setup.t.run(ctx => readCompletedHistoryProjection(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
    }))
    expect(pilotFolderDefault).toBeNull()

    // Retiring pilot marker ALWAYS returns null even when allowPilotInternal: true!
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(setup.folderId, { pilotSpaceId: undefined })
      await ctx.db.insert('learnPilotFolderTombstones', {
        folderId: setup.folderId,
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        retirement: {
          phase: 'delete',
          table: 0,
          cursor: null,
          found: true,
        },
        retirementUpdatedAt: BASE_NOW,
      })
    })
    const retiringDefault = await setup.t.run(ctx => readCompletedHistoryProjection(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
    }))
    const retiringInternal = await setup.t.run(ctx => readCompletedHistoryProjection(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      allowPilotInternal: true,
    }))
    expect(retiringDefault).toBeNull()
    expect(retiringInternal).toBeNull()
  })

  test('19. Stage A R2 P1-1: guarded reflow with 8 ancestors and no unopened check shells defers with carried_session_tracking_overflow without mutating reflowAuthority and leaves acceptBlueprintMap unblocked', async () => {
    const setup = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })

    // Seed 8 superseded ancestor revisions and attach matching 8-ancestor reflowAuthority to studyPlans
    // while keeping zero unopened check shells on the active plan (hasUnopenedCheckShells === false).
    const ancestors = await setup.t.run(async (ctx) => {
      const created: Array<{ id: Id<'studyPlanRevisions'>, revision: number, acceptedRecordRevision: number }> = []
      for (let rev = 1; rev <= 8; rev++) {
        const ancestorId = await ctx.db.insert('studyPlanRevisions', {
          userId: OWNER.tokenIdentifier,
          studyPlanId: setup.studyPlanId,
          learningVoidId: setup.learningVoidId,
          revision: rev,
          recordRevision: 2,
          status: 'superseded',
          blueprintRevisionId: setup.blueprintId,
          blueprintRecordRevision: setup.blueprintRecordRevision,
          timezone: TIMEZONE,
          createdAt: BASE_NOW - (9 - rev) * 86_400_000,
          acceptedAt: BASE_NOW - (9 - rev) * 86_400_000,
          updatedAt: BASE_NOW - (9 - rev) * 86_400_000,
        })
        created.push({ id: ancestorId, revision: rev, acceptedRecordRevision: 1 })
      }
      await ctx.db.patch(setup.planRevisionId, {
        revision: 9,
        changeReason: 'future_incomplete_reflow',
        parentRevisionId: created[7]!.id,
      })
      await ctx.db.patch(setup.studyPlanId, {
        reflowAuthority: {
          headRevisionId: setup.planRevisionId,
          blueprintRevisionId: setup.blueprintId,
          blueprintRecordRevision: setup.blueprintRecordRevision,
          ancestors: created,
        },
      })
      return created
    })

    // 9th reflow (with hasUnopenedCheckShells === false) must fail closed BEFORE writing 9 ancestors!
    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: setup.planRevisionId,
        expectedPlanRecordRevision: setup.planRecordRevision,
        idempotencyKey: 'd6-r2-p1-1-ninth-reflow-overflow',
      }),
      ['carried_session_tracking_overflow'],
    )

    const afterDeferredReflow = await setup.t.run(async (ctx) => ({
      planRoot: await ctx.db.get(setup.studyPlanId),
      activePlan: await ctx.db.get(setup.planRevisionId),
      allPlanRevs: await ctx.db.query('studyPlanRevisions')
        .withIndex('by_userId_and_studyPlanId_and_revision', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanId', setup.studyPlanId))
        .take(20),
    }))
    expect(afterDeferredReflow.planRoot?.activeRevisionId).toBe(setup.planRevisionId)
    expect(afterDeferredReflow.planRoot?.reflowAuthority?.ancestors).toHaveLength(8)
    expect(afterDeferredReflow.planRoot?.reflowAuthority?.ancestors).toEqual(ancestors)
    expect(afterDeferredReflow.activePlan?.status).toBe('accepted')
    expect(afterDeferredReflow.allPlanRevs).toHaveLength(9)

    // Because reflowAuthority stayed bounded at 8 ancestors, cross-blueprint acceptBlueprintMap remains unblocked!
    const candidate = await prepareCandidateBlueprint(setup, 'R2UnblockedSwap', 'd6-r2-p1-1-swap')
    const swapped = await setup.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidate.candidateBlueprintId,
      expectedRecordRevision: candidate.candidateRecordRevision,
      expectedVoidRevision: candidate.voidRevision,
      idempotencyKey: 'd6-r2-p1-1-accept-bp2',
    })
    expect(swapped.status).toBe('accepted')

    const afterSwap = await setup.t.run(async (ctx) => ({
      learningVoid: await ctx.db.get(setup.learningVoidId),
      planRoot: await ctx.db.get(setup.studyPlanId),
    }))
    expect(afterSwap.learningVoid?.activeBlueprintRevisionId).toBe(candidate.candidateBlueprintId)
    expect(afterSwap.planRoot?.activeRevisionId).toBeUndefined()
  })

  test('20. Stage B P1-1: guard blocks active, blocked, failed, unresolved-provider-reservation, and unfenced sealed_response_scoring jobs', async () => {
    const setup = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const { oppId, sealedJobId } = await setup.t.run(async (ctx) => {
      const opportunityId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-b-p1-1-sealed-opp',
        phase: 'scoring_pending',
        purpose: { kind: 'independent_application' },
      })
      const { submissionId, deliveryGrantId } = await seedSealedResponse(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: setup.objectiveIds[0]!,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: setup.sessions[0]!._id,
        sessionContentId: setup.firstSessionContentId!,
        assessmentOpportunityId: opportunityId,
        keyHash: 'd6-b-p1-1-sealed-resp',
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        assessmentOpportunityId: opportunityId,
        assessmentPurpose: 'independent_application',
        submissionId,
        type: 'sealed_response_scoring',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'd6-b-p1-1-sealed-job',
        providerEnabled: false,
        attempts: 0,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      await ctx.db.patch(opportunityId, {
        submissionId,
        deliveryGrantId,
        scoringJobId: jobId,
      })
      return { oppId: opportunityId, sealedJobId: jobId }
    })

    // 1. Queued/active sealed_response_scoring job defers with active_sealed_response_scoring!
    const dQueued = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dQueued.status).toBe('blocked')
    expect(dQueued.reasonCodes).toContain('active_sealed_response_scoring')
    expect(dQueued.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'scoring_job', scoringJobId: sealedJobId, jobType: 'sealed_response_scoring' }),
    ]))

    // 2. Blocked/ambiguous sealed_response_scoring job defers with active_ambiguous_scoring_outcome!
    await setup.t.run(ctx => ctx.db.patch(sealedJobId, { status: 'blocked', revision: 2 }))
    const dBlocked = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dBlocked.status).toBe('blocked')
    expect(dBlocked.reasonCodes).toContain('active_ambiguous_scoring_outcome')

    // 3. Failed unsettled sealed_response_scoring job defers with active_failed_unsettled_scoring_job!
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(oppId, { phase: 'ready', submissionId: undefined, deliveryGrantId: undefined })
      await ctx.db.patch(sealedJobId, { status: 'failed', revision: 3 })
    })
    const dFailed = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dFailed.status).toBe('blocked')
    expect(dFailed.reasonCodes).toContain('active_failed_unsettled_scoring_job')

    // 4. Unresolved provider reservation on a cancelled (non-terminalized) sealed_response_scoring job defers!
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(oppId, { phase: 'abandoned' })
      await ctx.db.patch(sealedJobId, { status: 'cancelled', providerReservationStatus: 'outstanding', terminalReason: 'aborted', revision: 4 })
    })
    const dProvider = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dProvider.status).toBe('blocked')
    expect(dProvider.reasonCodes).toContain('active_unresolved_provider_reservation')

    // 5. Unfenced running sealed_response_scoring job on a terminalized opportunity defers with unfenced_scoring_job!
    await setup.t.run(ctx => ctx.db.patch(sealedJobId, { status: 'running', providerReservationStatus: undefined, revision: 5 }))
    const dUnfenced = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dUnfenced.status).toBe('blocked')
    expect(dUnfenced.reasonCodes).toContain('unfenced_scoring_job')

    // 6. Once terminalized-cancelled, replacement is allowed!
    await setup.t.run(ctx => ctx.db.patch(sealedJobId, { status: 'cancelled', terminalReason: 'terminalized_abandoned', revision: 6 }))
    const dClean = await setup.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setup.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setup.blueprintId,
      now: BASE_NOW,
    }))
    expect(dClean.status).toBe('allowed')
  })

  test('21. Stage B P1-2: markExpiredSessionsMissed skips and markStudySessionMissed defers non-fixed pinned in_progress sessions and open independent_application opportunities while keeping fixed measurement expiry intact', async () => {
    const setup = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })

    const { nonFixedSessionId, nonFixedOppId, nonFixedPinId, fixedSessionId, fixedOppId, fixedPinId } = await setup.t.run(async (ctx) => {
      const [s0, s1] = setup.sessions
      const expiredOpenAt = BASE_NOW - 7_200_000
      const expiredCloseAt = BASE_NOW - 3_600_000

      // A. Non-fixed pin on an expired in_progress session with an open independent_application opportunity.
      const nfOppId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: s0!.primaryObjectiveId,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: s0!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-b-p1-2-nonfixed-opp',
        phase: 'test_open',
        purpose: { kind: 'independent_application' },
        openAt: expiredOpenAt,
        closeAt: expiredCloseAt,
      })
      const nfPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        planRevision: 1,
        planRecordRevision: 2,
        assessmentOpportunityId: nfOppId,
        studySessionId: s0!._id,
      })
      await ctx.db.patch(nfOppId, { workPlanPinId: nfPinId })
      await ctx.db.patch(s0!._id, {
        status: 'in_progress',
        revision: 3,
        scheduledStartAt: expiredOpenAt,
        scheduledEndAt: expiredCloseAt,
        assessmentOpportunityId: nfOppId,
        assessmentPurpose: 'independent_application',
        workPlanPinId: nfPinId,
      })

      // B. Fixed measurement protocol pin (measurement_delayed) whose window expired -> expiry remains intact!
      const { assignmentId } = await seedFrozenAssignment(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: s1!.primaryObjectiveId,
        assignmentKey: 'd6-b-p1-2-fixed-measurement',
        admitted: true,
      })
      const fOppId = await seedSessionOpportunity(ctx, {
        learningVoidId: setup.learningVoidId,
        blueprintRevisionId: setup.blueprintId,
        blueprintRecordRevision: setup.blueprintRecordRevision,
        objectiveId: s1!.primaryObjectiveId,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        studySessionId: s1!._id,
        sessionContentId: setup.firstSessionContentId!,
        delayedCheckId: 'd6-b-p1-2-fixed-opp',
        phase: 'ready',
        purpose: {
          kind: 'measurement_delayed',
          assignmentId,
          horizonDays: 7,
          clock: makeTestClock(7, expiredOpenAt, expiredCloseAt, {
            anchorAt: expiredOpenAt - 7 * 86_400_000,
            dueLocalDate: '2030-09-15',
          }),
        },
        assignmentId,
        horizonDays: 7,
        openAt: expiredOpenAt,
        closeAt: expiredCloseAt,
      })
      const fPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.learningVoidId,
        studyPlanId: setup.studyPlanId,
        studyPlanRevisionId: setup.planRevisionId,
        planRevision: 1,
        planRecordRevision: 2,
        assessmentOpportunityId: fOppId,
        studySessionId: s1!._id,
        fixed: true,
      })
      await ctx.db.patch(fOppId, { workPlanPinId: fPinId })
      await ctx.db.patch(s1!._id, {
        status: 'planned',
        revision: 2,
        scheduledStartAt: expiredOpenAt,
        scheduledEndAt: expiredCloseAt,
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
        assessmentOpportunityId: fOppId,
        assessmentPurpose: 'measurement_delayed',
        workPlanPinId: fPinId,
      })

      await ctx.db.patch(setup.learningVoidId, { hasWorkPlanPins: true })
      await ctx.db.patch(setup.studyPlanId, { hasWorkPlanPins: true })
      return {
        nonFixedSessionId: s0!._id,
        nonFixedOppId: nfOppId,
        nonFixedPinId: nfPinId,
        fixedSessionId: s1!._id,
        fixedOppId: fOppId,
        fixedPinId: fPinId,
      }
    })

    // 1. markExpiredSessionsMissed must SKIP the non-fixed pinned in_progress session & open independent_application opportunity!
    const sweepResult = await setup.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
      learningVoidId: setup.learningVoidId,
      idempotencyKey: 'd6-b-p1-2-sweep',
    })
    expect(sweepResult.missedSessionIds).not.toContain(nonFixedSessionId)

    const afterSweep = await setup.t.run(async (ctx) => ({
      nfSession: await ctx.db.get(nonFixedSessionId),
      nfOpp: await ctx.db.get(nonFixedOppId),
      nfPin: await ctx.db.get(nonFixedPinId),
      fSession: await ctx.db.get(fixedSessionId),
      fOpp: await ctx.db.get(fixedOppId),
      fPin: await ctx.db.get(fixedPinId),
    }))
    expect(afterSweep.nfSession?.status).toBe('in_progress')
    expect(afterSweep.nfOpp?.phase).toBe('test_open')
    expect(afterSweep.nfPin?.releasedAt).toBeUndefined()
    // Fixed measurement protocol pin was NOT skipped by the non-fixed guard: its opportunity closed as abandoned and its pin was released!
    expect(afterSweep.fOpp?.phase).toBe('abandoned')
    expect(afterSweep.fPin?.releasedAt).toBeDefined()

    // 2. markStudySessionMissed on the non-fixed pinned in_progress session must defer with zero writes/receipts!
    await expectDeferred(
      setup.owner.mutation(api.learnV2Plans.markStudySessionMissed, {
        studySessionId: nonFixedSessionId,
        expectedSessionRevision: 3,
        idempotencyKey: 'd6-b-p1-2-single-pinned-missed',
      }),
      ['active_in_progress_session', 'active_assessment_open'],
    )
    const afterSingle = await setup.t.run(async (ctx) => ({
      nfSession: await ctx.db.get(nonFixedSessionId),
      nfOpp: await ctx.db.get(nonFixedOppId),
      nfPin: await ctx.db.get(nonFixedPinId),
      receipt: await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'd6-b-p1-2-single-pinned-missed'))
        .unique(),
    }))
    expect(afterSingle.nfSession?.status).toBe('in_progress')
    expect(afterSingle.nfSession?.revision).toBe(3)
    expect(afterSingle.nfOpp?.phase).toBe('test_open')
    expect(afterSingle.nfPin?.releasedAt).toBeUndefined()
    expect(afterSingle.receipt).toBeNull()
  })

  test('22. Stage B P1-3: guard detects in_progress dedicated fixed checks and unopened check shells left on reflowAuthority ancestors (both responses=true and responses=false)', async () => {
    // Part A: responses = true -> dedicated compact (fixed: true) AND unprojected dedicated check on ancestor plan defer replacement!
    const setupA = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })

    const { ancestorPlanA, compactStateAId, compactSessionAId, unprojectedCheckAId } = await setupA.t.run(async (ctx) => {
      const ancId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: setupA.studyPlanId,
        learningVoidId: setupA.learningVoidId,
        revision: 1,
        recordRevision: 2,
        status: 'superseded',
        blueprintRevisionId: setupA.blueprintId,
        blueprintRecordRevision: setupA.blueprintRecordRevision,
        timezone: TIMEZONE,
        createdAt: BASE_NOW - 86_400_000,
        acceptedAt: BASE_NOW - 86_400_000,
        updatedAt: BASE_NOW - 86_400_000,
      })
      await ctx.db.patch(setupA.planRevisionId, {
        revision: 2,
        changeReason: 'future_incomplete_reflow',
        parentRevisionId: ancId,
      })
      await ctx.db.patch(setupA.studyPlanId, {
        reflowAuthority: {
          headRevisionId: setupA.planRevisionId,
          blueprintRevisionId: setupA.blueprintId,
          blueprintRecordRevision: setupA.blueprintRecordRevision,
          ancestors: [{ id: ancId, revision: 1, acceptedRecordRevision: 1 }],
        },
      })
      const cSessId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ancId,
        hasCompactState: true,
        primaryObjectiveId: setupA.objectiveIds[0]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW - 1_800_000,
        scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      const cStateId = await ctx.db.insert('learnSessionStates', {
        userId: OWNER.tokenIdentifier,
        sessionId: cSessId,
        sessionCreatedAt: BASE_NOW - 1_800_000,
        fixed: true,
        studyPlanRevisionId: ancId,
        primaryObjectiveId: setupA.objectiveIds[0]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 1_800_000,
        scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      const uCheckId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ancId,
        primaryObjectiveId: setupA.objectiveIds[1]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW - 1_800_000,
        scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      return { ancestorPlanA: ancId, compactStateAId: cStateId, compactSessionAId: cSessId, unprojectedCheckAId: uCheckId }
    })

    const dAncCompact = await setupA.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setupA.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setupA.blueprintId,
      now: BASE_NOW,
    }))
    expect(dAncCompact.status).toBe('blocked')
    expect(dAncCompact.reasonCodes).toContain('active_in_progress_session')
    expect(dAncCompact.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: compactSessionAId, studyPlanRevisionId: ancestorPlanA }),
    ]))

    // Clear compact state and make unprojected dedicated check on ancestor in_progress!
    await setupA.t.run(async (ctx) => {
      await ctx.db.patch(compactStateAId, { status: 'completed' })
      await ctx.db.patch(unprojectedCheckAId, { status: 'in_progress', revision: 2 })
    })
    const dAncUnproj = await setupA.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setupA.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setupA.blueprintId,
      now: BASE_NOW,
    }))
    expect(dAncUnproj.status).toBe('blocked')
    expect(dAncUnproj.reasonCodes).toContain('active_in_progress_session')
    expect(dAncUnproj.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: unprojectedCheckAId, studyPlanRevisionId: ancestorPlanA }),
    ]))

    // Part B: responses = false -> in_progress shell on ancestor plan in reflowAuthority defers replacement!
    const setupB = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: false,
    })
    const { ancestorPlanB, ancestorSessionB } = await setupB.t.run(async (ctx) => {
      const ancId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: setupB.studyPlanId,
        learningVoidId: setupB.learningVoidId,
        revision: 1,
        recordRevision: 2,
        status: 'superseded',
        blueprintRevisionId: setupB.blueprintId,
        blueprintRecordRevision: setupB.blueprintRecordRevision,
        timezone: TIMEZONE,
        createdAt: BASE_NOW - 86_400_000,
        acceptedAt: BASE_NOW - 86_400_000,
        updatedAt: BASE_NOW - 86_400_000,
      })
      await ctx.db.patch(setupB.planRevisionId, {
        revision: 2,
        changeReason: 'future_incomplete_reflow',
        parentRevisionId: ancId,
      })
      await ctx.db.patch(setupB.studyPlanId, {
        reflowAuthority: {
          headRevisionId: setupB.planRevisionId,
          blueprintRevisionId: setupB.blueprintId,
          blueprintRecordRevision: setupB.blueprintRecordRevision,
          ancestors: [{ id: ancId, revision: 1, acceptedRecordRevision: 1 }],
        },
      })
      const ancSessId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ancId,
        primaryObjectiveId: setupB.objectiveIds[0]!,
        status: 'in_progress',
        revision: 2,
        scheduledStartAt: BASE_NOW - 1_800_000,
        scheduledEndAt: BASE_NOW + 1_800_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.scheduler.v1',
      })
      return { ancestorPlanB: ancId, ancestorSessionB: ancSessId }
    })
    const dAncOff = await setupB.t.run(ctx => evaluateRevisionReplacementGuard(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: setupB.learningVoidId,
      replacementKind: 'plan_reflow',
      activeBlueprintRevisionId: setupB.blueprintId,
      now: BASE_NOW,
    }))
    expect(dAncOff.status).toBe('blocked')
    expect(dAncOff.reasonCodes).toContain('active_in_progress_session')
    expect(dAncOff.blockingReferences).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'live_session', studySessionId: ancestorSessionB, studyPlanRevisionId: ancestorPlanB }),
    ]))
  })

  test('23. Stage B P2-1 & P2-2: reflow fails closed on unremapped materialized obligation and retires expired unstarted shells; blueprint swap retires dedicated fixed checks and ancestor unstarted shells', async () => {
    // Part A (P2-1): Expired unstarted shell (scheduledEndAt <= now, status='planned') with materialized obligation fails closed;
    // once obligation is cleared, reflow retires the expired unstarted shell and fences its generation job!
    const setupA = await setupGuardedVoid({ withAcceptedPlan: true, withReadyFirstSession: true })
    const expiredShell = setupA.sessions.find(s => s.placementKind === 'review')!
    expect(expiredShell).toBeDefined()
    const { obligationId, expiredGenJobId } = await setupA.t.run(async (ctx) => {
      await ctx.db.patch(expiredShell._id, {
        status: 'planned',
        revision: 3,
        scheduledStartAt: BASE_NOW - 7_200_000,
        scheduledEndAt: BASE_NOW - 3_600_000,
      })
      const ob = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setupA.learningVoidId,
        blueprintRevisionId: setupA.blueprintId,
        objectiveId: expiredShell.primaryObjectiveId,
        studyPlanId: setupA.studyPlanId,
        obligationKind: 'retained_check',
        status: 'materialized',
        studySessionId: expiredShell._id,
        firstIndependentLocalDate: '2030-09-10',
        timezone: TIMEZONE,
        openAt: BASE_NOW - 10_800_000,
        closeAt: BASE_NOW + 86_400_000,
        now: BASE_NOW,
      })
      const genJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setupA.learningVoidId,
        blueprintRevisionId: setupA.blueprintId,
        studyPlanRevisionId: setupA.planRevisionId,
        studySessionId: expiredShell._id,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'd6-b-p2-1-expired-shell-gen',
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return { obligationId: ob.obligationId, expiredGenJobId: genJobId }
    })

    // Expired unstarted shell is dropped by rescheduleStudySessions -> materialized obligation would be stranded -> MUST fail closed!
    await expectDeferred(
      setupA.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: setupA.planRevisionId,
        expectedPlanRecordRevision: setupA.planRecordRevision,
        idempotencyKey: 'd6-b-p2-1-unremapped-obligation',
      }),
      ['obligation_remapping_unavailable'],
    )
    const afterBlockedReflow = await setupA.t.run(ctx => ctx.db.get(setupA.studyPlanId))
    expect(afterBlockedReflow?.activeRevisionId).toBe(setupA.planRevisionId)

    // Terminalize that obligation -> reflow now succeeds and retires the expired unstarted shell + fences its job!
    await setupA.t.run(ctx => ctx.db.patch(obligationId, { status: 'terminal', terminalDisposition: 'cancelled', updatedAt: BASE_NOW }))
    const reflowDone = await setupA.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: setupA.planRevisionId,
      expectedPlanRecordRevision: setupA.planRecordRevision,
      idempotencyKey: 'd6-b-p2-1-retire-expired-shell',
    })
    expect(reflowDone.successorPlanRevisionId).toBeDefined()
    const afterReflowA = await setupA.t.run(async (ctx) => ({
      expiredShell: await ctx.db.get(expiredShell._id),
      genJob: await ctx.db.get(expiredGenJobId),
    }))
    expect(afterReflowA.expiredShell?.status).toBe('cancelled')
    expect(afterReflowA.expiredShell?.auditReasonCode).toBe('plan_superseded')
    expect(afterReflowA.genJob?.status).toBe('cancelled')
    expect(afterReflowA.genJob?.terminalReason).toBe('plan_superseded')

    // Part B (P2-2): Blueprint swap retires unstarted dedicated fixed checks (fixed: true) on active plan
    // AND unstarted shells (dedicated + ordinary) on reflowAuthority ancestors while preserving completed shells!
    const setupB = await setupGuardedVoid({
      withAcceptedPlan: true,
      withReadyFirstSession: true,
      enableMeasurementFlags: true,
    })
    const {
      activeDedicatedSessionId,
      activeDedicatedStateId,
      ancestorDedicatedId,
      ancestorReadyShellId,
      ancestorCompletedId,
    } = await setupB.t.run(async (ctx) => {
      const ancId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: setupB.studyPlanId,
        learningVoidId: setupB.learningVoidId,
        revision: 1,
        recordRevision: 2,
        status: 'superseded',
        blueprintRevisionId: setupB.blueprintId,
        blueprintRecordRevision: setupB.blueprintRecordRevision,
        timezone: TIMEZONE,
        createdAt: BASE_NOW - 86_400_000,
        acceptedAt: BASE_NOW - 86_400_000,
        updatedAt: BASE_NOW - 86_400_000,
      })
      await ctx.db.patch(setupB.planRevisionId, {
        revision: 2,
        changeReason: 'future_incomplete_reflow',
        parentRevisionId: ancId,
      })
      await ctx.db.patch(setupB.studyPlanId, {
        reflowAuthority: {
          headRevisionId: setupB.planRevisionId,
          blueprintRevisionId: setupB.blueprintId,
          blueprintRecordRevision: setupB.blueprintRecordRevision,
          ancestors: [{ id: ancId, revision: 1, acceptedRecordRevision: 1 }],
        },
      })
      // Unstarted compact dedicated fixed check on activePlan
      const actDedSessId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: setupB.planRevisionId,
        hasCompactState: true,
        primaryObjectiveId: setupB.objectiveIds[0]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW + 86_400_000,
        scheduledEndAt: BASE_NOW + 88_200_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      const actDedStateId = await ctx.db.insert('learnSessionStates', {
        userId: OWNER.tokenIdentifier,
        sessionId: actDedSessId,
        sessionCreatedAt: BASE_NOW,
        fixed: true,
        studyPlanRevisionId: setupB.planRevisionId,
        primaryObjectiveId: setupB.objectiveIds[0]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW + 86_400_000,
        scheduledEndAt: BASE_NOW + 88_200_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      // Unstarted unprojected dedicated check on ancestor plan
      const ancDedId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ancId,
        primaryObjectiveId: setupB.objectiveIds[1]!,
        status: 'planned',
        revision: 1,
        scheduledStartAt: BASE_NOW + 86_400_000,
        scheduledEndAt: BASE_NOW + 88_200_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.delayed-delivery.v1',
      })
      // Unstarted ready check shell on ancestor plan
      const ancReadyId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ancId,
        primaryObjectiveId: setupB.objectiveIds[2]!,
        status: 'ready',
        revision: 2,
        scheduledStartAt: BASE_NOW + 86_400_000,
        scheduledEndAt: BASE_NOW + 88_200_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        schedulerVersion: 'learn-v2.scheduler.v1',
      })
      // Completed session on ancestor plan -> MUST remain completed!
      const ancCompId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: ancId,
        primaryObjectiveId: setupB.objectiveIds[3]!,
        status: 'completed',
        revision: 3,
        scheduledStartAt: BASE_NOW - 86_400_000,
        scheduledEndAt: BASE_NOW - 84_600_000,
        timezone: TIMEZONE,
        placementKind: 'learning',
        schedulerVersion: 'learn-v2.scheduler.v1',
      })
      return {
        activeDedicatedSessionId: actDedSessId,
        activeDedicatedStateId: actDedStateId,
        ancestorDedicatedId: ancDedId,
        ancestorReadyShellId: ancReadyId,
        ancestorCompletedId: ancCompId,
      }
    })

    const candidateB = await prepareCandidateBlueprint(setupB, 'P2-2SwapRetireAll', 'd6-b-p2-2-swap')
    const swappedB = await setupB.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: candidateB.candidateBlueprintId,
      expectedRecordRevision: candidateB.candidateRecordRevision,
      expectedVoidRevision: candidateB.voidRevision,
      idempotencyKey: 'd6-b-p2-2-accept-bp2',
    })
    expect(swappedB.status).toBe('accepted')

    const afterSwapB = await setupB.t.run(async (ctx) => ({
      planRoot: await ctx.db.get(setupB.studyPlanId),
      activeDedicatedSession: await ctx.db.get(activeDedicatedSessionId),
      activeDedicatedState: await ctx.db.get(activeDedicatedStateId),
      ancestorDedicated: await ctx.db.get(ancestorDedicatedId),
      ancestorReady: await ctx.db.get(ancestorReadyShellId),
      ancestorCompleted: await ctx.db.get(ancestorCompletedId),
    }))
    expect(afterSwapB.planRoot?.reflowAuthority).toBeUndefined()
    expect(afterSwapB.activeDedicatedSession?.status).toBe('cancelled')
    expect(afterSwapB.activeDedicatedState?.status).toBe('cancelled')
    expect(afterSwapB.activeDedicatedState?.auditReasonCode).toBe('blueprint_replaced')
    expect(afterSwapB.ancestorDedicated?.status).toBe('cancelled')
    expect(afterSwapB.ancestorDedicated?.auditReasonCode).toBe('blueprint_replaced')
    expect(afterSwapB.ancestorReady?.status).toBe('cancelled')
    expect(afterSwapB.ancestorReady?.auditReasonCode).toBe('blueprint_replaced')
    expect(afterSwapB.ancestorCompleted?.status).toBe('completed')
  })
})
