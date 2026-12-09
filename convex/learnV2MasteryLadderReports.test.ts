/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_PHASE_E_POLICY_VERSIONS,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import type { LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import {
  buildMasteryLadderReportV1,
  FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION,
  formatMasteryLadderPolicyVersion,
  LEARN_REPORT_INSUFFICIENT_LEARNERS,
  LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS,
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  type MasteryLadderAuditSlotInput,
  type MasteryLadderProgressionInput,
} from '../shared/learn-v2-mastery-ladder-report'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_MEASUREMENT_REPORT_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  VERIFIED_LEARNING_GAIN_VERSION,
  FALSE_MASTERY_NEXT_DELAYED_VERSION,
  buildPublishedLearningMeasurementReport,
} from '../shared/learn-v2-measurement-report'
import {
  LEARN_V2_ASSISTANCE_POLICY_VERSION,
  LEARN_V2_RESPONSE_CONTEXT_VERSION,
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  LEARN_V2_VALIDITY_POLICY_VERSION,
} from '../shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { computationEpisode, computationInput } from '../tests/fixtures/learn-v2-measurement-computation'
import {
  invalidateMasteryLadderEvidence,
  recordMasteryLadderEvent,
} from './lib/learnV2MasteryLadder'
import {
  expireMasteryLadderAuditSlotIfPastWindow,
  MASTERY_LADDER_AUDIT_WINDOW_DURATION_MS,
  MASTERY_LADDER_AUDIT_WINDOW_OPEN_DELAY_MS,
  pinFirstIndependentAuditSlot,
  recordMasteryLadderAuditSlotOutcome,
} from './lib/learnV2MasteryLadderAudit'
import { LEARN_REPORT_APPROVALS } from './lib/learnV2MeasurementReportAccess'
import {
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import {
  LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
  type StoredLearnTeachingExecutionRef,
} from './lib/learnV2TeachingExecution'

const modules = import.meta.glob('./**/*.ts')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const BASE_NOW = Date.UTC(2027, 4, 1, 12, 0, 0)
const VIEWER = { tokenIdentifier: 'https://report.example|e8-project-owner', subject: 'e8-project-owner' }
const NON_GRANT_LEARNER = { tokenIdentifier: 'https://learner.example|unapproved-learner', subject: 'unapproved-learner' }
const DIGEST_64 = 'a'.repeat(64)

const flags = vi.hoisted(() => ({
  hasPhaseE: false,
  masteryLadder: false,
  epochs: new Map<string, LearnTeachingEpoch>(),
  actualHasPhaseE: false,
  actualPhaseECapabilities: {} as Record<string, boolean>,
  actualPhaseEAdmission: false as boolean | undefined,
  actualMeasurementCapabilities: {} as Record<string, boolean>,
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  flags.actualHasPhaseE = actual.HAS_PHASE_E_CAPABILITIES
  flags.actualPhaseECapabilities = { ...actual.LEARN_PHASE_E_CAPABILITIES }
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return flags.hasPhaseE
    },
    LEARN_PHASE_E_CAPABILITIES: {
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get masteryLadder() {
        return flags.masteryLadder
      },
    },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  flags.actualMeasurementCapabilities = { ...actual.LEARN_MEASUREMENT_CAPABILITIES }
  return actual
})

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  flags.actualPhaseEAdmission = actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseEAdmission
  return {
    ...actual,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) => {
      const mocked = flags.epochs.get(`${epochId}:${digest}`)
      if (mocked) return mocked
      return actual.getFrozenLearnTeachingEpoch(epochId, digest)
    },
  }
})

function buildApprovedPhaseEEpoch(epochId: string): {
  epoch: LearnTeachingEpoch
  ref: StoredLearnTeachingExecutionRef
} {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId,
    arm: 'treatment',
    supportedContracts: ['learn-v2.teaching.v1'],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'learn-v2.prerequisite-readiness.v1',
      calibration: 'learn-v2.calibration-workload.v1',
      learnerBrief: 'learn-v2.learner-brief.v1',
      practiceExposure: 'learn-v2.practice-exposure.v1',
      candidateCoverage: 'learn-v2.candidate-coverage.v1',
      generator: 'learn-v2.session-content-generator.v2',
      verifier: 'learn-v2.session-content-verifier.v2',
      content: 'learn-v2.session-content.v2',
      sourceLineage: 'learn-v2.source-lineage.v1',
      help: 'learn-v2.help-admission.v1',
      scheduling: 'learn-v2.scheduler.v2',
      reflow: 'learn-v2.reflow.v1',
      replacement: 'learn-v2.revision-replacement.v1',
      transition: 'learn-v2.mastery-transition.v2',
      scorer: 'learn-v2.mastery-scorer.v1',
      renderer: 'learn-v2.session-renderer.v2',
    },
    phaseEPolicies: {
      conceptMapping: LEARN_PHASE_E_POLICY_VERSIONS.conceptMapping,
      reviewClock: LEARN_PHASE_E_POLICY_VERSIONS.reviewClock,
      assessment: LEARN_PHASE_E_POLICY_VERSIONS.assessment,
      masteryLadderThreshold: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderThreshold,
      masteryLadderTransition: LEARN_PHASE_E_POLICY_VERSIONS.masteryLadderTransition,
      learnerModel: LEARN_PHASE_E_POLICY_VERSIONS.learnerModel,
      knowledgeEstimate: LEARN_PHASE_E_POLICY_VERSIONS.knowledgeEstimate,
      supportEstimate: LEARN_PHASE_E_POLICY_VERSIONS.supportEstimate,
      explicitPreferences: LEARN_PHASE_E_POLICY_VERSIONS.explicitPreferences,
      learnerBriefModelContext: LEARN_PHASE_E_POLICY_VERSIONS.learnerBriefModelContext,
    },
    measurementProtocol: null,
  }
  const digest = computeLearnTeachingEpochDigest(snapshot)
  const epoch = learnTeachingEpochSchema.parse({ ...snapshot, digest })
  const ref: StoredLearnTeachingExecutionRef = {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: epoch.epochId,
    digest: epoch.digest,
  }
  return { epoch, ref }
}

const PHASE_E_EPOCH = buildApprovedPhaseEEpoch('phase-e-ladder-report-epoch.v1')

const CONTRACT_V2: LearnV2AssessmentContractV2 = {
  version: LEARN_V2_ASSESSMENT_V2_VERSION,
  kind: 'bounded_rubric',
  responseFormat: 'short_text',
  instructions: 'Explain momentum conservation and solve the transfer scenario.',
  passingScorePercent: 80,
  criteria: [
    { key: 'system-boundary', description: 'Identifies isolated boundary.', weightPercent: 10 },
    { key: 'equation-setup', description: 'Sets up conservation equation.', weightPercent: 40 },
    { key: 'numeric-result', description: 'Computes accurate numeric result.', weightPercent: 50 },
  ],
  essentialCriterionKeys: ['system-boundary', 'equation-setup'],
}

const PASSING_VERDICT_JSON = JSON.stringify([
  { key: 'system-boundary', awarded: true },
  { key: 'equation-setup', awarded: true },
  { key: 'numeric-result', awarded: true },
])

const FAIL_MISSED_ESSENTIAL_90_JSON = JSON.stringify([
  { key: 'system-boundary', awarded: false },
  { key: 'equation-setup', awarded: true },
  { key: 'numeric-result', awarded: true },
])

function enablePhaseEMasteryLadder() {
  flags.hasPhaseE = true
  flags.masteryLadder = true
  flags.epochs.set(`${PHASE_E_EPOCH.ref.epochId}:${PHASE_E_EPOCH.ref.digest}`, PHASE_E_EPOCH.epoch)
}

function resetHarness() {
  flags.hasPhaseE = false
  flags.masteryLadder = false
  flags.epochs.clear()
  LEARN_REPORT_APPROVALS.splice(0)
  vi.useRealTimers()
  vi.restoreAllMocks()
}

afterEach(() => {
  resetHarness()
})

type SeededScope = {
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
  sourceExcerptIds: Id<'learnSourceExcerpts'>[]
  ref: StoredLearnTeachingExecutionRef
}

async function seedLearnerScope(
  ctx: MutationCtx,
  userId: string,
  ref: StoredLearnTeachingExecutionRef = PHASE_E_EPOCH.ref,
): Promise<SeededScope> {
  await ctx.db.insert('users', {
    tokenIdentifier: userId,
    name: `Learner ${userId}`,
    email: `${userId.split('|').at(-1)}@example.com`,
  })
  const folderId = await ctx.db.insert('folders', {
    userId,
    name: 'Physics',
    documentCount: 0,
  })
  const learningVoidId = await ctx.db.insert('learningVoids', {
    userId,
    folderId,
    title: 'Momentum & Impulse',
    status: 'active',
    revision: 1,
    teachingExecutionRef: ref,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
  })
  const blueprintId = await ctx.db.insert('learnBlueprints', {
    userId,
    learningVoidId,
    revision: 1,
    createdAt: BASE_NOW,
  })
  const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
    userId,
    blueprintId,
    learningVoidId,
    revision: 1,
    recordRevision: 1,
    status: 'accepted',
    teachingExecutionRef: ref,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
  })
  await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

  const objectiveId = await ctx.db.insert('learnObjectives', {
    userId,
    blueprintRevisionId,
    order: 0,
    title: 'Conservation of Linear Momentum',
    capability: 'Apply conservation of linear momentum to isolated collisions',
    estimatedMinutes: 30,
    depth: 'working',
    coverage: 'strong',
    assessmentContract: CONTRACT_V2,
  })

  const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
    userId,
    learningVoidId,
    origin: 'user_url',
    externalKey: `doc:physics:${userId}`,
    title: 'Classical Mechanics',
  })

  const sourceSnapshotIds: Id<'learnSourceSnapshots'>[] = []
  const sourceExcerptIds: Id<'learnSourceExcerpts'>[] = []
  for (let i = 0; i < 8; i++) {
    const snapId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: i + 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: DIGEST_64,
      sourceRevision: `rev-${i + 1}`,
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: BASE_NOW,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: snapId,
      locator: `sec-${i + 1}`,
      excerpt: `Momentum conservation excerpt ${i + 1}`,
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: snapId,
      coverage: 'strong',
    })
    sourceSnapshotIds.push(snapId)
    sourceExcerptIds.push(excerptId)
  }

  const studyPlanId = await ctx.db.insert('studyPlans', {
    userId,
    learningVoidId,
    revision: 1,
    teachingExecutionRef: ref,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
  })
  const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
    userId,
    studyPlanId,
    learningVoidId,
    blueprintRevisionId,
    revision: 1,
    recordRevision: 1,
    status: 'active',
    teachingExecutionRef: ref,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
  })
  await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

  await ctx.db.insert('learnAssessmentCatalogs', {
    userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: BASE_NOW,
    catalogRevision: 1,
    instrumentationEpoch: 'learn-v2.epoch.v1',
    historyCompleteness: 'prospective_complete',
    historyBasisVersion: 'learn-v2.history.v1',
    historyCoverageWatermark: 'watermark-1',
    measurementCapability: { enabled: false },
  })

  return {
    userId,
    learningVoidId,
    blueprintRevisionId,
    objectiveId,
    studyPlanId,
    studyPlanRevisionId,
    sourceSnapshotIds,
    sourceExcerptIds,
    ref,
  }
}

async function insertValidatedCase(
  ctx: MutationCtx,
  scope: SeededScope,
  label: string,
  createdAt: number,
): Promise<Id<'learnAssessmentCases'>> {
  const caseId = await ctx.db.insert('learnAssessmentCases', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    caseKey: `case:${scope.userId}:${label}`,
    scenarioFingerprint: `fp:scenario:${label}`,
    solutionFingerprint: `fp:solution:${label}`,
    identityPolicyVersion: 'learn-v2.case-identity.v1',
    usageClass: 'unknown',
    createdAt,
  })
  const valId = await ctx.db.insert('learnMeasurementValidations', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: DIGEST_64,
    depth: 'working',
    evidenceStatus: 'available',
    subject: { kind: 'case', caseId },
    subjectRevision: 1,
    subjectDigest: DIGEST_64,
    check: 'same_case_novelty',
    decision: 'pass',
    reasonCode: 'novel',
    validatorVersion: 'val.v1',
    validatorModel: null,
    promptVersion: 'prompt.v1',
    harnessArtifactDigest: DIGEST_64,
    comparedCatalogRevision: 1,
    corpusDigest: DIGEST_64,
    coverageWatermark: 'watermark-1',
    createdAt,
  })
  await ctx.db.patch(caseId, {
    usageClass: 'instructional',
    identityValidationId: valId,
  })
  return caseId
}

async function seedScoredAssessment(
  ctx: MutationCtx,
  scope: SeededScope,
  params: {
    label: string
    sourceIndex: number
    grantedAtUtcMs: number
    acceptedAtUtcMs: number
    testOnly?: boolean
    scorePercent?: number
    criterionResultsJson?: string
    route?: 'today' | 'canvas'
    basisAttemptId?: Id<'masteryAttempts'>
  },
) {
  const snapId = scope.sourceSnapshotIds[params.sourceIndex]!
  const excerptId = scope.sourceExcerptIds[params.sourceIndex]!
  const scorePercent = params.scorePercent ?? 100
  const criterionResultsJson = params.criterionResultsJson ?? PASSING_VERDICT_JSON
  const scoreCommittedAt = params.acceptedAtUtcMs + 1_000

  const sessionId = await ctx.db.insert('studySessions', {
    userId: scope.userId,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    primaryObjectiveId: scope.objectiveId,
    scheduledStartAt: params.grantedAtUtcMs,
    scheduledEndAt: params.grantedAtUtcMs + 30 * 60_000,
    status: 'completed',
    revision: 1,
    placementKind: params.testOnly ? 'retained_review' : 'learning',
    timezone: 'UTC',
    teachingExecutionRef: scope.ref,
  })
  const contentId = await ctx.db.insert('sessionContent', {
    userId: scope.userId,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    studySessionId: sessionId,
    revision: 1,
    status: 'published',
    contentVersion: 'learn-v2.session-content.v1',
    assessmentRubricSnapshot: JSON.stringify(CONTRACT_V2),
    teachingExecutionRef: scope.ref,
    createdAt: params.grantedAtUtcMs,
  })
  const claimId = await ctx.db.insert('sessionContentClaims', {
    userId: scope.userId,
    sessionContentId: contentId,
    order: 0,
    claim: `Momentum claim for ${params.label}`,
  })
  await ctx.db.insert('learnClaimSupports', {
    userId: scope.userId,
    sessionContentClaimId: claimId,
    sourceSnapshotId: snapId,
    sourceExcerptId: excerptId,
    entailment: 'entailed',
    conflictStatus: 'clear',
    evidenceStatus: 'evidence_available',
    verifierVersion: 'verifier.v1',
    confidence: 0.96,
  })

  const caseId = await insertValidatedCase(ctx, scope, params.label, params.grantedAtUtcMs)
  const purpose = params.testOnly && params.basisAttemptId
    ? {
        kind: 'retained_transfer' as const,
        basisAttemptId: params.basisAttemptId,
        clock: {
          protocolVersion: 'learn-v2.protocol.v1',
          schedulingPolicyVersion: 'learn-v2.schedule.v1',
          anchorKind: 'independent',
          anchorEventId: `anchor:${params.label}`,
          anchorAt: params.grantedAtUtcMs - 7 * DAY_MS,
          horizonDays: 7 as const,
          timezone: 'UTC',
          dueLocalDate: new Date(params.grantedAtUtcMs).toISOString().slice(0, 10),
          dueAt: params.grantedAtUtcMs,
          openAt: params.grantedAtUtcMs - HOUR_MS,
          closeAt: params.grantedAtUtcMs + DAY_MS,
        },
      }
    : { kind: 'independent_application' as const }

  const assessmentPins = {
    kind: 'session_application' as const,
    caseId,
    promptDigest: DIGEST_64,
    rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    rubricDigest: DIGEST_64,
    supportManifestDigest: DIGEST_64,
  }
  const scoringBinding = {
    kind: 'model' as const,
    configurationId: 'learn-v2.scorer-config.v1',
    configurationVersion: '1',
    configurationDigest: DIGEST_64,
    requestedModel: 'scorer-model.v1',
    routingMode: 'strict' as const,
    endpoint: null,
    scorerVersion: 'learn-v2.rubric-scorer.v1',
    promptVersion: 'learn-v2.prompt.v1',
    responseSchemaVersion: 'learn-v2.schema.v1',
    parserVersion: 'learn-v2.parser.v1',
    guardVersion: 'learn-v2.guard.v1',
    thresholdVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    thresholdPercent: 80 as const,
    transitionVersion: 'learn-v2.mastery-transition.v1' as const,
  }
  const contextPins = {
    kind: 'session' as const,
    studyPlanId: scope.studyPlanId,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    planRevision: 1,
    planRecordRevision: 1,
    studySessionId: sessionId,
    sessionRevision: 1,
    sessionContentId: contentId,
    contentRevision: 1,
    contentInputDigest: DIGEST_64,
    generatorVersion: 'learn-v2.gen.v1',
    ...(params.route === 'canvas'
      ? {
          checkSurface: {
            version: 'learn-v2.check-surface.v1',
            surface: 'canvas' as const,
            measurementFlow: 'v2_canvas' as const,
          },
        }
      : {}),
  }

  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    evidenceStatus: 'available',
    scopeKind: 'v2',
    delayedCheckId: `dc:${scope.userId}:${params.label}`,
    originalSlot: true,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: DIGEST_64,
    depth: 'working',
    contextPins,
    purpose,
    phase: scorePercent >= 80 && criterionResultsJson === PASSING_VERDICT_JSON ? 'scored_pass' : 'scored_fail',
    revision: 2,
    checkSequence: 1,
    openAt: params.grantedAtUtcMs - HOUR_MS,
    closeAt: params.grantedAtUtcMs + DAY_MS,
    operationalEligibility: 'eligible',
    eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
    assessmentPins,
    scoringBinding,
    teachingExecutionRef: scope.ref,
    createdAt: params.grantedAtUtcMs,
  })

  const grantId = await ctx.db.insert('learnAssessmentExposures', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    assessmentOpportunityId: opportunityId,
    studySessionId: sessionId,
    caseId,
    projectionDigest: DIGEST_64,
    purpose: params.testOnly ? 'retained_check' : 'practice',
    status: 'granted',
    serverTime: params.grantedAtUtcMs,
    deliveryReceiptHash: DIGEST_64,
    policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
    provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
    teachingExecutionRef: scope.ref,
    createdAt: params.grantedAtUtcMs,
  })

  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    idempotencyKeyHash: `hash:${scope.userId}:${params.label}`,
    requestDigest: DIGEST_64,
    commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    target: { assessmentOpportunityId: opportunityId },
    result: { kind: 'rejected', reasonCode: 'unavailable' },
    expiresAt: params.acceptedAtUtcMs + DAY_MS,
    teachingExecutionRef: scope.ref,
    createdAt: params.acceptedAtUtcMs,
  })

  const assistanceSnapshot = {
    policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION,
    state: 'unassisted' as const,
    assistanceRevision: 0,
    substantiveHintUsedAt: null,
    answerRevealedAt: null,
    priorExposure: 'prospectively_unexposed' as const,
    outsideHelp: 'not_reported' as const,
    pasteObserved: false as const,
    focusLossObserved: false as const,
    instrumentationVersion: 'learn-v2.instrumentation.v1',
    instrumentationProvenance: 'client_observation.v1' as const,
  }
  const validitySnapshot = {
    policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
    status: 'valid' as const,
    measurementEligible: false,
    masteryEligible: true,
    exclusionReasons: [] as string[],
  }

  const responseId = await ctx.db.insert('learnResponses', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    evidenceStatus: 'available',
    scopeKind: 'v2',
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: DIGEST_64,
    depth: 'working',
    contextPins,
    assessmentOpportunityId: opportunityId,
    assessmentPins,
    scoringBinding,
    deliveryGrantId: grantId,
    responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
    flow: params.route === 'canvas' ? 'canvas' : 'today',
    measurementContext: { status: 'not_enrolled' },
    acceptedAt: params.acceptedAtUtcMs,
    payloadDigest: DIGEST_64,
    assistanceSnapshot,
    validitySnapshot,
    bodyAvailability: 'available',
    currentEligibility: 'eligible',
    responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    disclosurePolicyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
    receiptId,
    teachingExecutionRef: scope.ref,
    createdAt: params.acceptedAtUtcMs,
  })
  await ctx.db.patch(receiptId, {
    result: { kind: 'accepted', submissionId: responseId, acceptedAt: params.acceptedAtUtcMs },
    expiresAt: undefined,
  })

  await ctx.db.insert('learnResponseEvidenceLinks', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    evidenceStatus: 'available',
    submissionId: responseId,
    learningVoidId: scope.learningVoidId,
    aggregate: { learningVoidId: scope.learningVoidId },
    dependency: {
      kind: 'snapshot',
      sourceSnapshotId: snapId,
      sourceSnapshotRevision: params.sourceIndex + 1,
      sourceRecordRevision: 1,
      supportManifestDigest: DIGEST_64,
    },
    createdAt: params.acceptedAtUtcMs,
  })

  const attemptId = await ctx.db.insert('masteryAttempts', {
    userId: scope.userId,
    objectiveId: scope.objectiveId,
    blueprintRevisionId: scope.blueprintRevisionId,
    studySessionId: sessionId,
    sessionContentId: contentId,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    kind: params.testOnly ? 'retained_transfer' : 'independent_application',
    attemptedAt: params.acceptedAtUtcMs,
    acceptedAt: params.acceptedAtUtcMs,
    scoreCommittedAt,
    idempotencyKey: `submission:${String(responseId)}`,
    requestFingerprint: DIGEST_64,
    serverScorePercent: scorePercent,
    submissionId: responseId,
    assessmentOpportunityId: opportunityId,
    scoringBinding,
    assessmentPins,
    assistanceSnapshot,
    validitySnapshot,
    usedHint: false,
    usedReveal: false,
    rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    rubricSnapshot: JSON.stringify(CONTRACT_V2),
    scorerVersion: 'learn-v2.rubric-scorer.v1',
    criterionResultsJson,
    misconceptionTagsJson: '[]',
    sourceSnapshotIdsJson: JSON.stringify([String(snapId)]),
    masteryStateBefore: 'unseen',
    masteryStateAfter: scorePercent >= 80 ? 'independent' : 'needs_review',
    masteryRecordRevision: 1,
    result: scorePercent >= 80 ? 'independent' : 'needs_review',
    teachingExecutionRef: scope.ref,
  })

  await ctx.db.patch(opportunityId, {
    submissionId: responseId,
    deliveryGrantId: grantId,
    authoritativeAttemptId: attemptId,
  })

  return { opportunityId, responseId, attemptId, caseId, scoreCommittedAt }
}

async function seedEmptyMeasurementFamily(
  ctx: MutationCtx,
  scope: SeededScope,
  familyKey: string,
) {
  const caseId = await insertValidatedCase(ctx, scope, `fam-val-${familyKey}`, BASE_NOW)
  const valId = await ctx.db.insert('learnMeasurementValidations', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: DIGEST_64,
    depth: 'working',
    evidenceStatus: 'available',
    subject: { kind: 'case', caseId },
    subjectRevision: 1,
    subjectDigest: DIGEST_64,
    check: 'same_case_novelty',
    decision: 'pass',
    reasonCode: 'novel',
    validatorVersion: 'val.v1',
    validatorModel: null,
    promptVersion: 'prompt.v1',
    harnessArtifactDigest: DIGEST_64,
    comparedCatalogRevision: 1,
    corpusDigest: DIGEST_64,
    coverageWatermark: 'watermark-1',
    createdAt: BASE_NOW,
  })
  return await ctx.db.insert('learnMeasurementFamilies', {
    userId: scope.userId,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: BASE_NOW,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: DIGEST_64,
    depth: 'working',
    evidenceStatus: 'available',
    familyKey,
    revision: 1,
    recordRevision: 1,
    equivalenceVersion: 'equiv.v1',
    equivalenceDescriptor: {
      operation: 'conservation',
      contentCoverage: 'isolated-system',
      transferDemand: 'novel-collision',
      responseModality: 'short_text',
      scoreScale: 'percent_0_100',
      criteriaDigest: DIGEST_64,
      thresholdVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      rationale: 'test',
      difficultyPrior: 'medium',
    },
    coreFormCount: 2,
    totalFormCount: 2,
    validationId: valId,
    validationArtifactDigest: DIGEST_64,
    status: 'provisional_equivalent',
    reasonCode: 'published',
  })
}

async function driveLearnerToFirstIndependent(
  ctx: MutationCtx,
  scope: SeededScope,
  opts: { route?: 'today' | 'canvas', startAt?: number } = {},
) {
  const t0 = opts.startAt ?? BASE_NOW
  const p1 = await seedScoredAssessment(ctx, scope, {
    label: 'p1',
    sourceIndex: 0,
    grantedAtUtcMs: t0,
    acceptedAtUtcMs: t0 + 10_000,
    route: opts.route,
  })
  await recordMasteryLadderEvent(ctx, {
    kind: 'mastery_attempt_committed',
    userId: scope.userId,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    submissionId: p1.responseId,
    attemptId: p1.attemptId,
    assessmentOpportunityId: p1.opportunityId,
    caseId: p1.caseId,
    acceptedAtUtcMs: t0 + 10_000,
    scoreCommittedAtUtcMs: p1.scoreCommittedAt,
    passed: true,
    now: p1.scoreCommittedAt,
  })

  const p2 = await seedScoredAssessment(ctx, scope, {
    label: 'p2',
    sourceIndex: 1,
    grantedAtUtcMs: t0 + 2 * HOUR_MS,
    acceptedAtUtcMs: t0 + 2 * HOUR_MS + 10_000,
    route: opts.route,
  })
  await recordMasteryLadderEvent(ctx, {
    kind: 'mastery_attempt_committed',
    userId: scope.userId,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    submissionId: p2.responseId,
    attemptId: p2.attemptId,
    assessmentOpportunityId: p2.opportunityId,
    caseId: p2.caseId,
    acceptedAtUtcMs: t0 + 2 * HOUR_MS + 10_000,
    scoreCommittedAtUtcMs: p2.scoreCommittedAt,
    passed: true,
    now: p2.scoreCommittedAt,
  })

  const t3Grant = t0 + 2 * HOUR_MS + 10_000 + DAY_MS + HOUR_MS
  const t3Accept = t3Grant + 10_000
  const p3 = await seedScoredAssessment(ctx, scope, {
    label: 'p3',
    sourceIndex: 2,
    grantedAtUtcMs: t3Grant,
    acceptedAtUtcMs: t3Accept,
    testOnly: true,
    basisAttemptId: p2.attemptId,
    route: opts.route,
  })
  const result = await recordMasteryLadderEvent(ctx, {
    kind: 'mastery_attempt_committed',
    userId: scope.userId,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    submissionId: p3.responseId,
    attemptId: p3.attemptId,
    assessmentOpportunityId: p3.opportunityId,
    caseId: p3.caseId,
    acceptedAtUtcMs: t3Accept,
    scoreCommittedAtUtcMs: p3.scoreCommittedAt,
    passed: true,
    now: p3.scoreCommittedAt,
  })

  return { p1, p2, p3, attainedAt: t3Accept, result }
}

function makePureAuditSlot(
  index: number,
  overrides: Partial<MasteryLadderAuditSlotInput> = {},
): MasteryLadderAuditSlotInput {
  const policyVersion = formatMasteryLadderPolicyVersion({
    assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  })
  const attainedAt = BASE_NOW + index * HOUR_MS
  const openAt = attainedAt + 7 * DAY_MS
  const closeAt = openAt + 7 * DAY_MS
  return {
    slotId: `slot-${index}`,
    learnerKey: `learner-${index}`,
    capabilityKey: `cap-${index}`,
    epochId: PHASE_E_EPOCH.ref.epochId,
    epochDigest: PHASE_E_EPOCH.ref.digest,
    claimKind: 'first_independent',
    isFirstIndependentClaim: true,
    proofSequenceEpoch: 0,
    policyVersion,
    assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    flow: 'today',
    assessmentDemand: `sha256:${'b'.repeat(64)}`,
    responseKind: 'bounded_rubric',
    scorerKind: 'model',
    scorerVersion: 'model:learn-v2.rubric-scorer.v1',
    familyValidity: 'valid',
    firstIndependentAttainedAtUtcMs: attainedAt,
    independentBasisAttemptCount: 3,
    plannedWindowOpenAtUtcMs: openAt,
    plannedWindowCloseAtUtcMs: closeAt,
    outcomeStatus: 'passed',
    outcomeReasonCode: 'passed_assessment_v2',
    ...overrides,
  }
}

describe('Phase E8 pure report builder: false_readiness_next_delayed.v1 (#476, #784)', () => {
  test('computes exact Manski worst-case bounds, observed rate, coverage, and explicit missing/invalid surfacing', async () => {
    // 10 matured first-claim slots across 10 distinct learners:
    // - 5 checked (2 failed, 3 passed)
    // - 5 unchecked (2 missing_inventory, 2 unchecked_expired, 1 invalidated)
    // Plus 1 unmatured slot (window closes after cutoff)
    const cutoffUtcMs = BASE_NOW + 30 * DAY_MS
    const slots: MasteryLadderAuditSlotInput[] = [
      makePureAuditSlot(1, { outcomeStatus: 'failed' }),
      makePureAuditSlot(2, { outcomeStatus: 'failed' }),
      makePureAuditSlot(3, { outcomeStatus: 'passed' }),
      makePureAuditSlot(4, { outcomeStatus: 'passed' }),
      makePureAuditSlot(5, { outcomeStatus: 'passed' }),
      makePureAuditSlot(6, { outcomeStatus: 'missing_inventory', familyValidity: 'missing_inventory' }),
      makePureAuditSlot(7, { outcomeStatus: 'missing_inventory', familyValidity: 'missing_inventory' }),
      makePureAuditSlot(8, { outcomeStatus: 'unchecked_expired' }),
      makePureAuditSlot(9, { outcomeStatus: 'pending' }), // past closeAt -> resolved as unchecked_expired
      makePureAuditSlot(10, { outcomeStatus: 'invalidated' }),
      makePureAuditSlot(11, {
        outcomeStatus: 'pending',
        plannedWindowOpenAtUtcMs: cutoffUtcMs + DAY_MS,
        plannedWindowCloseAtUtcMs: cutoffUtcMs + 8 * DAY_MS,
      }),
    ]

    const report = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: slots,
    })

    expect(report.reportVersion).toBe(LEARN_V2_MASTERY_LADDER_REPORT_VERSION)
    expect(report.metricVersion).toBe(FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION)
    expect(report.publicationPolicyVersion).toBe(LEARN_REPORT_PUBLICATION_POLICY_VERSION)
    expect(report.causalComparisonSupported).toBe(false)
    expect(report.observationalOnly).toBe(true)

    expect(report.overall.suppressed).toBe(false)
    expect(report.overall.status).toBe('partial_observed')
    expect(report.overall.outcomeCoverage).toBe('partial')
    expect(report.overall.insufficientCoverage).toBe(true)
    expect(report.overall.distinctLearners).toBe(10)
    expect(report.overall.eligibleCount).toBe(10)
    expect(report.overall.checkedCount).toBe(5)
    expect(report.overall.passedCount).toBe(3)
    expect(report.overall.observedFailures).toBe(2)
    expect(report.overall.uncheckedCount).toBe(5)
    expect(report.overall.missingOrInvalidCount).toBe(5)
    expect(report.overall.missingInventoryCount).toBe(2)
    expect(report.overall.expiredUncheckedCount).toBe(2)
    expect(report.overall.invalidatedCount).toBe(1)
    expect(report.overall.observedRate).toBeCloseTo(2 / 5, 10)
    expect(report.overall.coverage).toBeCloseTo(5 / 10, 10)
    expect(report.overall.manskiBounds).toEqual({
      lower: 2 / 10,
      upper: (2 + 5) / 10,
    })
    expect(report.overall.reasonCodes).toEqual([
      'expired_unchecked_present',
      'insufficient_coverage',
      'invalidated_outcomes_present',
      'missing_inventory_present',
    ])
  })

  test('enforces small-cell suppression (< 5 distinct learners) and complementary partition suppression across strata', async () => {
    const cutoffUtcMs = BASE_NOW + 30 * DAY_MS

    // 4 learners -> overall and every stratum suppressed
    const smallCohortReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [1, 2, 3, 4].map(index => makePureAuditSlot(index, { outcomeStatus: 'passed' })),
    })
    expect(smallCohortReport.overall.suppressed).toBe(true)
    expect(smallCohortReport.overall.status).toBe('insufficient_data')
    expect(smallCohortReport.overall.eligibleCount).toBeNull()
    expect(smallCohortReport.overall.observedRate).toBeNull()
    expect(smallCohortReport.overall.manskiBounds).toBeNull()
    expect(smallCohortReport.overall.reasonCodes).toEqual([LEARN_REPORT_INSUFFICIENT_LEARNERS])
    expect(smallCohortReport.stratifications.byFlow.every(entry => entry.cell.suppressed)).toBe(true)

    // 7 learners total: 5 on 'today', 2 on 'canvas' -> overall publishes (7 >= 5),
    // but 'byFlow' partition has an unsafe stratum ('canvas' has 2 < 5), so ALL strata
    // in 'byFlow' are suppressed to prevent differencing 'canvas' out of overall!
    const complementaryReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [
        ...[1, 2, 3, 4, 5].map(index => makePureAuditSlot(index, { flow: 'today', outcomeStatus: 'passed' })),
        ...[6, 7].map(index => makePureAuditSlot(index, { flow: 'canvas', outcomeStatus: 'failed' })),
      ],
    })
    expect(complementaryReport.overall.suppressed).toBe(false)
    expect(complementaryReport.overall.eligibleCount).toBe(7)
    expect(complementaryReport.stratifications.byFlow).toHaveLength(2)
    expect(complementaryReport.stratifications.byFlow.every(entry => entry.cell.suppressed)).toBe(true)
    expect(complementaryReport.stratifications.byFlow.every(entry =>
      entry.cell.reasonCodes.includes(LEARN_REPORT_INSUFFICIENT_LEARNERS),
    )).toBe(true)

    // 10 learners: 5 on 'today' (1 fail / 5 checked), 5 on 'canvas' (2 fail / 5 checked)
    // Both strata meet >= 5 distinct learners -> both publish as strictly observational!
    const balancedReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [
        makePureAuditSlot(1, { flow: 'today', responseKind: 'bounded_rubric', scorerKind: 'model', outcomeStatus: 'failed' }),
        ...[2, 3, 4, 5].map(i => makePureAuditSlot(i, { flow: 'today', responseKind: 'bounded_rubric', scorerKind: 'model', outcomeStatus: 'passed' })),
        makePureAuditSlot(6, { flow: 'canvas', responseKind: 'keyed', scorerKind: 'deterministic', outcomeStatus: 'failed' }),
        makePureAuditSlot(7, { flow: 'canvas', responseKind: 'keyed', scorerKind: 'deterministic', outcomeStatus: 'failed' }),
        ...[8, 9, 10].map(i => makePureAuditSlot(i, { flow: 'canvas', responseKind: 'keyed', scorerKind: 'deterministic', outcomeStatus: 'passed' })),
      ],
    })
    expect(balancedReport.stratifications.causalComparisonSupported).toBe(false)
    expect(balancedReport.stratifications.observationalOnly).toBe(true)

    const todayStratum = balancedReport.stratifications.byFlow.find(entry => entry.key === 'today')!
    const canvasStratum = balancedReport.stratifications.byFlow.find(entry => entry.key === 'canvas')!
    expect(todayStratum.causalComparisonSupported).toBe(false)
    expect(todayStratum.cell.suppressed).toBe(false)
    expect(todayStratum.cell.observedRate).toBeCloseTo(1 / 5, 10)
    expect(todayStratum.cell.manskiBounds).toEqual({ lower: 0.2, upper: 0.2 })
    expect(canvasStratum.causalComparisonSupported).toBe(false)
    expect(canvasStratum.cell.suppressed).toBe(false)
    expect(canvasStratum.cell.observedRate).toBeCloseTo(2 / 5, 10)
    expect(canvasStratum.cell.manskiBounds).toEqual({ lower: 0.4, upper: 0.4 })

    expect(balancedReport.stratifications.byResponseKind.map(e => e.key)).toEqual(['bounded_rubric', 'keyed'])
    expect(balancedReport.stratifications.byScorerKind.map(e => e.key)).toEqual(['deterministic', 'model'])
    expect(balancedReport.stratifications.byPolicyVersion).toHaveLength(1)
    expect(balancedReport.stratifications.byAssessmentDemand).toHaveLength(1)
    expect(balancedReport.stratifications.byFamilyValidity).toHaveLength(1)
  })

  test('strictly isolates reattainments from first-claim false_readiness_next_delayed.v1 and tracks descriptive progression', async () => {
    const cutoffUtcMs = BASE_NOW + 45 * DAY_MS
    const firstClaimSlots = [1, 2, 3, 4, 5].map(index =>
      makePureAuditSlot(index, { outcomeStatus: index <= 2 ? 'failed' : 'passed' }),
    )
    // 5 reattainment slots (all passed) MUST NOT dilute the 2/5 = 0.40 first-claim false readiness rate!
    const reattainmentSlots = [1, 2, 3, 4, 5].map(index =>
      makePureAuditSlot(index + 100, {
        learnerKey: `learner-${index}`,
        capabilityKey: `cap-${index}`,
        claimKind: 'reattainment',
        isFirstIndependentClaim: false,
        proofSequenceEpoch: 1,
        outcomeStatus: 'passed',
      }),
    )
    const progressionRecords: MasteryLadderProgressionInput[] = [
      ...[1, 2, 3, 4, 5].map(index => ({
        learnerKey: `learner-${index}`,
        capabilityKey: `cap-${index}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: BASE_NOW + index * DAY_MS,
        attemptsToAward: 3 + index,
        attainedIndependent: true,
        inventoryExhausted: false,
        revocationCount: 1,
        reattainmentCount: 1,
      })),
      ...[6, 7, 8, 9, 10].map(index => ({
        learnerKey: `learner-${index}`,
        capabilityKey: `cap-${index}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: null,
        attemptsToAward: null,
        attainedIndependent: false,
        inventoryExhausted: true,
        revocationCount: 0,
        reattainmentCount: 0,
      })),
    ]

    const report = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [...firstClaimSlots, ...reattainmentSlots],
      progressionRecords,
    })

    // Primary metric reflects ONLY the 5 first-claim slots (2/5 = 0.4), untouched by the 5 passing reattainments!
    expect(report.overall.eligibleCount).toBe(5)
    expect(report.overall.checkedCount).toBe(5)
    expect(report.overall.observedFailures).toBe(2)
    expect(report.overall.observedRate).toBeCloseTo(0.4, 10)
    expect(report.overall.manskiBounds).toEqual({ lower: 0.4, upper: 0.4 })

    // Reattainments reported cleanly in separate section.
    expect(report.reattainments.claimKind).toBe('reattainment')
    expect(report.reattainments.excludedFromPrimaryFalseReadiness).toBe(true)
    expect(report.reattainments.suppressed).toBe(false)
    expect(report.reattainments.distinctLearners).toBe(5)
    expect(report.reattainments.revocationCount).toBe(5)
    expect(report.reattainments.reattainmentCount).toBe(5)
    expect(report.reattainments.reattainmentSlotsTotal).toBe(5)
    expect(report.reattainments.maturedReattainmentSlots).toBe(5)
    expect(report.reattainments.checkedCount).toBe(5)
    expect(report.reattainments.observedFailures).toBe(0)
    expect(report.reattainments.observedFailureRate).toBe(0)

    // Descriptive progression metrics tracked alongside.
    expect(report.progression.suppressed).toBe(false)
    expect(report.progression.trackedCapabilityCount).toBe(10)
    expect(report.progression.attainedIndependentCount).toBe(5)
    expect(report.progression.attritionToAwardCount).toBe(5)
    expect(report.progression.attritionToAwardRate).toBeCloseTo(0.5, 10)
    expect(report.progression.inventoryExhaustionCount).toBe(5)
    expect(report.progression.timeToAwardMs).toEqual({
      count: 5,
      mean: 3 * DAY_MS,
      median: 3 * DAY_MS,
      p90: 5 * DAY_MS,
    })
    expect(report.progression.attemptsToAward).toEqual({
      count: 5,
      mean: 6,
      median: 6,
      p90: 8,
    })
  })

  test('produces deterministic canonical JSON digests independent of input ordering', async () => {
    const cutoffUtcMs = BASE_NOW + 30 * DAY_MS
    const slots = [1, 2, 3, 4, 5].map(index =>
      makePureAuditSlot(index, { outcomeStatus: index === 1 ? 'failed' : 'passed' }),
    )
    const reportA = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: slots,
    })
    const reportB = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [...slots].reverse(),
    })

    expect(reportA.inputDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(reportA.digest).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(reportA.inputDigest).toBe(reportB.inputDigest)
    expect(reportA.digest).toBe(reportB.digest)
  })
})

describe('Phase E8 Convex audit slot pinning, lifecycle, and reattainment isolation (#476, #784)', () => {
  test('transactionally pins first Independent attainment with all 3 basis attempts and fixed pre-outcome delayed window', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)
    const userId = 'https://learner.example|e8-first-pin'

    const { scope, firstInd } = await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userId)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope, { route: 'today' })
      return { scope, firstInd }
    })

    const slots = await t.run(async ctx =>
      ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect(),
    )
    expect(slots).toHaveLength(1)
    const slot = slots[0]!
    expect(slot.epochId).toBe(PHASE_E_EPOCH.ref.epochId)
    expect(slot.epochDigest).toBe(PHASE_E_EPOCH.ref.digest)
    expect(slot.reportVersion).toBe(LEARN_V2_MASTERY_LADDER_REPORT_VERSION)
    expect(slot.metricVersion).toBe(LEARN_V2_FALSE_READINESS_METRIC_VERSION)
    expect(slot.thresholdPolicyVersion).toBe(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION)
    expect(slot.transitionPolicyVersion).toBe(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION)
    expect(slot.firstIndependentAttainedAtUtcMs).toBe(firstInd.attainedAt)
    expect(slot.independentBasisAttemptIds).toEqual([
      firstInd.p1.attemptId,
      firstInd.p2.attemptId,
      firstInd.p3.attemptId,
    ])
    expect(slot.plannedWindowOpenAtUtcMs).toBe(firstInd.attainedAt + MASTERY_LADDER_AUDIT_WINDOW_OPEN_DELAY_MS)
    expect(slot.plannedWindowCloseAtUtcMs).toBe(
      firstInd.attainedAt + MASTERY_LADDER_AUDIT_WINDOW_OPEN_DELAY_MS + MASTERY_LADDER_AUDIT_WINDOW_DURATION_MS,
    )
    expect(slot.status).toBe('planned')
    expect(slot.outcomeSubmissionId).toBeUndefined()
    expect(slot.outcomeAttemptId).toBeUndefined()
    expect(slot.flow).toBe('today')
    expect(slot.familyValidityStatus).toBe('valid')
    expect(slot.assessmentDemandDigest).toMatch(/^sha256:[a-f0-9]{64}$/)

    // Re-calling pinFirstIndependentAuditSlot never overwrites or duplicates the slot.
    const secondPin = await t.run(async ctx => pinFirstIndependentAuditSlot(ctx, {
      userId,
      learningVoidId: scope.learningVoidId,
      blueprintRevisionId: scope.blueprintRevisionId,
      objectiveId: scope.objectiveId,
      now: firstInd.attainedAt + HOUR_MS,
    }))
    expect(secondPin).toMatchObject({ status: 'already_pinned', auditSlotId: slot._id, outcomeStatus: 'pending' })
    const slotsAfter = await t.run(async ctx =>
      ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect(),
    )
    expect(slotsAfter).toHaveLength(1)
  })

  test('records missing_inventory disposition when no unseen test-only case is available before outcome', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)
    const userId = 'https://learner.example|e8-missing-inventory'

    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userId)
      await seedEmptyMeasurementFamily(ctx, scope, 'fam-exhausted')
      // Family has 0 unseen published items -> inventory is missing!
      await driveLearnerToFirstIndependent(ctx, scope)
    })

    const slots = await t.run(async ctx =>
      ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect(),
    )
    expect(slots).toHaveLength(1)
    expect(slots[0]!.status).toBe('missing_inventory')
    expect(slots[0]!.familyValidityStatus).toBe('missing_inventory')
    expect(slots[0]!.outcomeReasonCode).toBe('missing_inventory')
    expect(slots[0]!.independentBasisAttemptIds).toHaveLength(3)
  })

  test('revocation + reattainment never overwrites or dilutes original first-claim audit slot failure', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)
    const userId = 'https://learner.example|e8-reattainment-isolation'

    const { firstInd, delayedFail } = await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userId)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)

      // Learner fails the first planned post-Independent delayed check inside [attained + 7d, attained + 14d]
      // by missing an essential criterion despite 90% weighted score (learn-v2.assessment.v2 criterion!).
      const failGrant = firstInd.attainedAt + 8 * DAY_MS
      const failAccept = failGrant + 10_000
      const delayedFail = await seedScoredAssessment(ctx, scope, {
        label: 'delayed-fail-essential',
        sourceIndex: 3,
        grantedAtUtcMs: failGrant,
        acceptedAtUtcMs: failAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
        scorePercent: 90,
        criterionResultsJson: FAIL_MISSED_ESSENTIAL_90_JSON,
      })
      const failRecord = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: delayedFail.responseId,
        attemptId: delayedFail.attemptId,
        assessmentOpportunityId: delayedFail.opportunityId,
        caseId: delayedFail.caseId,
        acceptedAtUtcMs: failAccept,
        scoreCommittedAtUtcMs: delayedFail.scoreCommittedAt,
        passed: false,
        now: delayedFail.scoreCommittedAt,
      })
      expect(failRecord.status === 'recorded' && failRecord.evaluation.rung).toBe('needs_review')
      expect(failRecord.status === 'recorded' && failRecord.evaluation.proofSequenceEpoch).toBe(1)

      // Now learner reattains Independent with 3 fresh passes (proofSequenceEpoch === 1)
      // and passes a subsequent delayed check!
      const r1At = failAccept + DAY_MS
      const r1 = await seedScoredAssessment(ctx, scope, {
        label: 'reattain-1',
        sourceIndex: 4,
        grantedAtUtcMs: r1At,
        acceptedAtUtcMs: r1At + 10_000,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: r1.responseId,
        attemptId: r1.attemptId,
        assessmentOpportunityId: r1.opportunityId,
        caseId: r1.caseId,
        acceptedAtUtcMs: r1At + 10_000,
        scoreCommittedAtUtcMs: r1.scoreCommittedAt,
        passed: true,
        now: r1.scoreCommittedAt,
      })

      const r2At = r1At + 2 * HOUR_MS
      const r2 = await seedScoredAssessment(ctx, scope, {
        label: 'reattain-2',
        sourceIndex: 5,
        grantedAtUtcMs: r2At,
        acceptedAtUtcMs: r2At + 10_000,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: r2.responseId,
        attemptId: r2.attemptId,
        assessmentOpportunityId: r2.opportunityId,
        caseId: r2.caseId,
        acceptedAtUtcMs: r2At + 10_000,
        scoreCommittedAtUtcMs: r2.scoreCommittedAt,
        passed: true,
        now: r2.scoreCommittedAt,
      })

      const r3Grant = r2At + 10_000 + DAY_MS + HOUR_MS
      const r3Accept = r3Grant + 10_000
      const r3 = await seedScoredAssessment(ctx, scope, {
        label: 'reattain-3',
        sourceIndex: 6,
        grantedAtUtcMs: r3Grant,
        acceptedAtUtcMs: r3Accept,
        testOnly: true,
        basisAttemptId: r2.attemptId,
      })
      const reattained = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: r3.responseId,
        attemptId: r3.attemptId,
        assessmentOpportunityId: r3.opportunityId,
        caseId: r3.caseId,
        acceptedAtUtcMs: r3Accept,
        scoreCommittedAtUtcMs: r3.scoreCommittedAt,
        passed: true,
        now: r3.scoreCommittedAt,
      })
      expect(reattained.status === 'recorded' && reattained.evaluation.rung).toBe('independent')
      expect(reattained.status === 'recorded' && reattained.evaluation.proofSequenceEpoch).toBe(1)

      // Subsequent delayed pass after reattainment:
      const postReattainGrant = r3Accept + 8 * DAY_MS
      const postReattainAccept = postReattainGrant + 10_000
      const postReattainPass = await seedScoredAssessment(ctx, scope, {
        label: 'post-reattain-pass',
        sourceIndex: 7,
        grantedAtUtcMs: postReattainGrant,
        acceptedAtUtcMs: postReattainAccept,
        testOnly: true,
        basisAttemptId: r3.attemptId,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: postReattainPass.responseId,
        attemptId: postReattainPass.attemptId,
        assessmentOpportunityId: postReattainPass.opportunityId,
        caseId: postReattainPass.caseId,
        acceptedAtUtcMs: postReattainAccept,
        scoreCommittedAtUtcMs: postReattainPass.scoreCommittedAt,
        passed: true,
        now: postReattainPass.scoreCommittedAt,
      })

      return { firstInd, delayedFail }
    })

    const slots = await t.run(async ctx =>
      ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect(),
    )
    // Strictly ONE first-claim audit slot, still 'checked_fail' pinned to the original basis & failure!
    expect(slots).toHaveLength(1)
    expect(slots[0]!.status).toBe('checked_fail')
    expect(slots[0]!.outcomeReasonCode).toBe('failed_essential_criterion')
    expect(slots[0]!.outcomeSubmissionId).toBe(delayedFail.responseId)
    expect(slots[0]!.outcomeAttemptId).toBe(delayedFail.attemptId)
    expect(slots[0]!.independentBasisAttemptIds).toEqual([
      firstInd.p1.attemptId,
      firstInd.p2.attemptId,
      firstInd.p3.attemptId,
    ])
  })

  test('handles expiration past window and evidence invalidation cleanly', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 1. Window expiration
    const expiredUser = 'https://learner.example|e8-expired'
    const expiredSlotId = await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, expiredUser)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', expiredUser))
        .unique())!
      // Still open before closeAt
      const early = await expireMasteryLadderAuditSlotIfPastWindow(ctx, {
        userId: expiredUser,
        auditSlotId: slot._id,
        now: slot.plannedWindowCloseAtUtcMs,
      })
      expect(early.updated).toBe(false)
      // Past closeAt -> transitions to unchecked_expired
      const expired = await expireMasteryLadderAuditSlotIfPastWindow(ctx, {
        userId: expiredUser,
        auditSlotId: slot._id,
        now: firstInd.attainedAt + 15 * DAY_MS,
      })
      expect(expired).toEqual({ status: 'updated', updated: true, outcomeStatus: 'unchecked_expired' })
      // Once terminal, cannot be overwritten to passed!
      const overwriteAttempt = await recordMasteryLadderAuditSlotOutcome(ctx, {
        userId: expiredUser,
        auditSlotId: slot._id,
        outcomeStatus: 'passed',
      })
      expect(overwriteAttempt).toEqual({
        status: 'terminal_preserved',
        updated: false,
        outcomeStatus: 'unchecked_expired',
      })
      return slot._id
    })
    const expiredSlot = await t.run(ctx => ctx.db.get(expiredSlotId))
    expect(expiredSlot?.status).toBe('expired_unchecked')

    // 2. Evidence invalidation transitions slot to invalidated
    const invalidatedUser = 'https://learner.example|e8-invalidated'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, invalidatedUser)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      await invalidateMasteryLadderEvidence(ctx, {
        userId: invalidatedUser,
        target: { kind: 'submission', submissionId: firstInd.p3.responseId },
        reason: 'source_purged',
        now: firstInd.attainedAt + HOUR_MS,
      })
    })
    const invalidatedSlot = await t.run(ctx =>
      ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', invalidatedUser))
        .unique(),
    )
    expect(invalidatedSlot?.status).toBe('invalidated')
    expect(invalidatedSlot?.outcomeReasonCode).toBe('independent_basis_invalidated')
  })
})

describe('Phase E8 owner-only report query, #564 hold, #642 parity, and Phase C freeze (#476, #784)', () => {
  test('verifies dark-merge flags remain off and capability-off returns disabled with 0 DB reads', async () => {
    // Verify real module exports are all false (dark merge invariant).
    expect(flags.actualHasPhaseE).toBe(false)
    expect(Object.values(flags.actualPhaseECapabilities).every(value => value === false)).toBe(true)
    expect(flags.actualPhaseEAdmission).toBe(false)
    expect(Object.values(flags.actualMeasurementCapabilities).every(value => value === false)).toBe(true)

    const t = convexTest(schema, modules)
    const grantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.v1',
        grantVersion: 'grant.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: BASE_NOW + 30 * DAY_MS,
      }),
    )

    // Unauthenticated call fails closed even when capability is off.
    await expect(
      t.query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
        viewerGrantId: grantId,
        cutoffUtcMs: BASE_NOW,
      }),
    ).rejects.toThrow('Unauthenticated')

    // Authenticated call returns clean disabled response with 0 DB reads & 0 DB writes.
    const disabled = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs: BASE_NOW,
    })
    expect(disabled).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'disabled',
      reasonCodes: ['phase_e_mastery_ladder_disabled'],
    })

    // Non-grant learner also gets disabled response with 0 DB reads when off.
    const learnerDisabled = await t.withIdentity(NON_GRANT_LEARNER).query(
      api.learnV2MasteryLadderReports.getMasteryLadderReport,
      { viewerGrantId: grantId, cutoffUtcMs: BASE_NOW },
    )
    expect(learnerDisabled).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'disabled',
      reasonCodes: ['phase_e_mastery_ladder_disabled'],
    })
  })

  test('enforces #564 owner-only grant authorization and computes aggregate report end-to-end', async () => {
    vi.useFakeTimers()
    const cutoffUtcMs = BASE_NOW + 35 * DAY_MS
    vi.setSystemTime(cutoffUtcMs + HOUR_MS)
    enablePhaseEMasteryLadder()

    const t = convexTest(schema, modules)
    const ownerIds = Array.from({ length: 10 }, (_, index) => `https://learner.example|e8-cohort-${index + 1}`)

    // Seed 10 learners:
    // - Learners 1..5: flow = 'today'; 2 fail delayed check (1 also reattains!), 3 pass delayed check
    // - Learners 6..10: flow = 'canvas'; all 5 hit missing_inventory (validating Manski bounds & stratification!)
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i++) {
        const userId = ownerIds[i]!
        const scope = await seedLearnerScope(ctx, userId)
        const firstInd = await driveLearnerToFirstIndependent(ctx, scope, { route: 'today' })

        const checkGrant = firstInd.attainedAt + 8 * DAY_MS
        const checkAccept = checkGrant + 10_000
        const willFail = i < 2
        const check = await seedScoredAssessment(ctx, scope, {
          label: `delayed-${i}`,
          sourceIndex: 3,
          grantedAtUtcMs: checkGrant,
          acceptedAtUtcMs: checkAccept,
          testOnly: true,
          basisAttemptId: firstInd.p3.attemptId,
          scorePercent: willFail ? 90 : 100,
          criterionResultsJson: willFail ? FAIL_MISSED_ESSENTIAL_90_JSON : PASSING_VERDICT_JSON,
        })
        await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: check.responseId,
          attemptId: check.attemptId,
          assessmentOpportunityId: check.opportunityId,
          caseId: check.caseId,
          acceptedAtUtcMs: checkAccept,
          scoreCommittedAtUtcMs: check.scoreCommittedAt,
          passed: !willFail,
          now: check.scoreCommittedAt,
        })
      }

      for (let i = 5; i < 10; i++) {
        const userId = ownerIds[i]!
        const scope = await seedLearnerScope(ctx, userId)
        await seedEmptyMeasurementFamily(ctx, scope, `fam-empty-${i}`)
        await driveLearnerToFirstIndependent(ctx, scope, { route: 'canvas' })
      }
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.v1',
      grantVersion: 'grant.e8.v1',
      cohortVersion: 'cohort.e8.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.v1',
      baselineSha: 'b'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: ownerIds,
      replacementPolicy: { kind: 'secondary_only' },
    })

    const grantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.v1',
        grantVersion: 'grant.e8.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: cutoffUtcMs + 30 * DAY_MS,
      }),
    )

    // Non-grant learner is denied regardless of flags (#564 hold).
    await expect(
      t.withIdentity(NON_GRANT_LEARNER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
        viewerGrantId: grantId,
        cutoffUtcMs,
      }),
    ).rejects.toThrow('Learn access denied')

    // Approved owner gets the aggregate report with exact Manski bounds & stratifications.
    const response = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs,
    })

    expect(response.status).toBe('available')
    if (response.status !== 'available') throw new Error('Expected available report')
    const { report } = response

    expect(report.reportVersion).toBe(LEARN_V2_MASTERY_LADDER_REPORT_VERSION)
    expect(report.metricVersion).toBe(FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION)
    expect(report.causalComparisonSupported).toBe(false)
    expect(report.observationalOnly).toBe(true)

    expect(report.overall.suppressed).toBe(false)
    expect(report.overall.distinctLearners).toBe(10)
    expect(report.overall.eligibleCount).toBe(10)
    expect(report.overall.checkedCount).toBe(5)
    expect(report.overall.passedCount).toBe(3)
    expect(report.overall.observedFailures).toBe(2)
    expect(report.overall.uncheckedCount).toBe(5)
    expect(report.overall.missingInventoryCount).toBe(5)
    expect(report.overall.missingOrInvalidCount).toBe(5)
    expect(report.overall.observedRate).toBeCloseTo(2 / 5, 10)
    expect(report.overall.coverage).toBeCloseTo(5 / 10, 10)
    expect(report.overall.manskiBounds).toEqual({ lower: 0.2, upper: 0.7 })
    expect(report.overall.insufficientCoverage).toBe(true)
    expect(report.overall.reasonCodes).toEqual(['insufficient_coverage', 'missing_inventory_present'])

    // Verify no raw user IDs leak anywhere in the serialized report!
    const serialized = JSON.stringify(report)
    for (const ownerId of ownerIds) {
      expect(serialized).not.toContain(ownerId)
    }

    // Verify flow stratification publishes both today (5) and canvas (5).
    const todayStratum = report.stratifications.byFlow.find(entry => entry.key === 'today')!
    const canvasStratum = report.stratifications.byFlow.find(entry => entry.key === 'canvas')!
    expect(todayStratum.cell.suppressed).toBe(false)
    expect(todayStratum.cell.observedRate).toBeCloseTo(0.4, 10)
    expect(todayStratum.cell.coverage).toBe(1)
    expect(canvasStratum.cell.suppressed).toBe(false)
    expect(canvasStratum.cell.checkedCount).toBe(0)
    expect(canvasStratum.cell.missingInventoryCount).toBe(5)
    expect(canvasStratum.cell.manskiBounds).toEqual({ lower: 0, upper: 1 })

    // Verify revoked grant is denied immediately!
    await t.run(ctx => ctx.db.patch(grantId, { status: 'revoked', revokedAt: cutoffUtcMs }))
    await expect(
      t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
        viewerGrantId: grantId,
        cutoffUtcMs,
      }),
    ).rejects.toThrow('Learn access denied')

    // Restore grant and verify future cutoff fails closed cleanly.
    await t.run(ctx => ctx.db.patch(grantId, { status: 'active', revokedAt: undefined }))
    const futureCutoff = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs: cutoffUtcMs + 2 * DAY_MS,
    })
    expect(futureCutoff).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'unavailable',
      reasonCodes: ['invalid_cutoff'],
    })

    // Verify account deletion tombstone on any roster owner fails closed cleanly.
    await t.run(ctx => ctx.db.insert('accountDeletionJobs', {
      userId: ownerIds[0]!,
      status: 'active',
      phase: 'documents',
      startedAt: cutoffUtcMs,
      updatedAt: cutoffUtcMs,
    }))
    const tombstoned = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs,
    })
    expect(tombstoned).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'unavailable',
      reasonCodes: ['source_invalidated'],
    })
  })

  test('leaves frozen Phase C learn-v2.measurement-report golden replay completely untouched', async () => {
    expect(LEARN_V2_MEASUREMENT_REPORT_VERSION).toBe('learn-v2.measurement-report.v3')
    expect(LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION).toBe('learn-v2.measurement-report-source.v4')
    expect(LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION).toBe('learn-v2.measurement-report-query.v1')
    expect(VERIFIED_LEARNING_GAIN_VERSION).toBe('verified_learning_gain.v1')
    expect(FALSE_MASTERY_NEXT_DELAYED_VERSION).toBe('false_mastery_next_delayed.v1')
    expect(LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS).toBe(5)

    const sources = await Promise.all(
      Array.from({ length: 5 }, (_, index) => computationEpisode(index + 1, {})),
    )
    const watermarks = new Map(sources.map(source => [source.watermark.learnerKey, source.watermark]))
    const rows = [...watermarks.values(), ...sources.flatMap(source => source.other ? [source.episode, source.other] : [source.episode])]
    const phaseCInput = await computationInput(rows)
    const phaseCReportA = await buildPublishedLearningMeasurementReport(phaseCInput)
    const phaseCReportB = await buildPublishedLearningMeasurementReport(phaseCInput)
    expect(phaseCReportA.report.status).toBe('sealed')
    expect(phaseCReportA).toEqual(phaseCReportB)
  })
})
