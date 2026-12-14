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
  syncMasteryLadderAuditSlotAfterRecompute,
} from './lib/learnV2MasteryLadderAudit'
import { evaluateMasteryLadderV1 } from '../shared/learn-v2-mastery-ladder'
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
  const existingUser = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!existingUser) {
    await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: `Learner ${userId}`,
      email: `${userId.split('|').at(-1)}@example.com`,
    })
  }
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
    canonicalUrl: 'https://physics.example.invalid/mechanics',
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
      privateLocator: 'https://physics.example.invalid/mechanics',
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
    // Sub-buckets each have < 5 distinct learners (2, 2, 1), so sub-breakdown counts are nulled
    // and per-subtype reason codes are replaced by the aggregate missing/invalid + insufficient_learners markers.
    expect(report.overall.missingInventoryCount).toBeNull()
    expect(report.overall.expiredUncheckedCount).toBeNull()
    expect(report.overall.invalidatedCount).toBeNull()
    expect(report.overall.observedRate).toBeCloseTo(2 / 5, 10)
    expect(report.overall.coverage).toBeCloseTo(5 / 10, 10)
    expect(report.overall.manskiBounds).toEqual({
      lower: 2 / 10,
      upper: (2 + 5) / 10,
    })
    expect(report.overall.reasonCodes).toEqual([
      'insufficient_coverage',
      LEARN_REPORT_INSUFFICIENT_LEARNERS,
      'missing_or_invalid_outcomes_present',
    ])

    // When every non-empty sub-bucket has >= 5 distinct learners, exact sub-bucket counts and reason codes publish.
    const largeSlots: MasteryLadderAuditSlotInput[] = [
      ...[1, 2].map(i => makePureAuditSlot(i, { outcomeStatus: 'failed' })),
      ...[3, 4, 5].map(i => makePureAuditSlot(i, { outcomeStatus: 'passed' })),
      ...[6, 7, 8, 9, 10].map(i => makePureAuditSlot(i, { outcomeStatus: 'missing_inventory', familyValidity: 'missing_inventory' })),
      ...[11, 12, 13, 14, 15].map(i => makePureAuditSlot(i, { outcomeStatus: i === 15 ? 'pending' : 'unchecked_expired' })),
      ...[16, 17, 18, 19, 20].map(i => makePureAuditSlot(i, { outcomeStatus: 'invalidated' })),
    ]
    const largeReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: largeSlots,
    })
    expect(largeReport.overall.suppressed).toBe(false)
    expect(largeReport.overall.eligibleCount).toBe(20)
    expect(largeReport.overall.checkedCount).toBe(5)
    expect(largeReport.overall.uncheckedCount).toBe(15)
    expect(largeReport.overall.missingOrInvalidCount).toBe(15)
    expect(largeReport.overall.missingInventoryCount).toBe(5)
    expect(largeReport.overall.expiredUncheckedCount).toBe(5)
    expect(largeReport.overall.invalidatedCount).toBe(5)
    expect(largeReport.overall.reasonCodes).toEqual([
      'expired_unchecked_present',
      'insufficient_coverage',
      'invalidated_outcomes_present',
      'missing_inventory_present',
    ])
  })

  test('enforces small-cell suppression (< 5 distinct learners) and complementary partition suppression across strata', async () => {
    const cutoffUtcMs = BASE_NOW + 30 * DAY_MS

    // 4 learners -> overall suppressed AND all stratification partitions emit [] (no key-presence leak)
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
    expect(smallCohortReport.stratifications.byPolicyVersion).toEqual([])
    expect(smallCohortReport.stratifications.byFlow).toEqual([])
    expect(smallCohortReport.stratifications.byAssessmentDemand).toEqual([])
    expect(smallCohortReport.stratifications.byResponseKind).toEqual([])
    expect(smallCohortReport.stratifications.byScorerKind).toEqual([])
    expect(smallCohortReport.stratifications.byFamilyValidity).toEqual([])

    // 7 learners total: 5 on 'today', 2 on 'canvas' -> overall publishes (7 >= 5),
    // but 'byFlow' partition has an unsafe stratum ('canvas' has 2 < 5), so 'byFlow'
    // emits [] to prevent both differencing and key-presence leaks!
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
    expect(complementaryReport.stratifications.byFlow).toEqual([])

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
      // Still open strictly before closeAt (half-open [openAt, closeAt))
      const early = await expireMasteryLadderAuditSlotIfPastWindow(ctx, {
        userId: expiredUser,
        auditSlotId: slot._id,
        now: slot.plannedWindowCloseAtUtcMs - 1,
      })
      expect(early.updated).toBe(false)
      // At exact closeAt -> transitions to unchecked_expired
      const expired = await expireMasteryLadderAuditSlotIfPastWindow(ctx, {
        userId: expiredUser,
        auditSlotId: slot._id,
        now: slot.plannedWindowCloseAtUtcMs,
      })
      expect(expired).toEqual({ status: 'updated', updated: true, outcomeStatus: 'unchecked_expired' })
      // Once terminal, cannot be overwritten to passed!
      const overwriteAttempt = await recordMasteryLadderAuditSlotOutcome(ctx, {
        userId: expiredUser,
        auditSlotId: slot._id,
        outcomeStatus: 'passed',
        outcomeSubmissionId: firstInd.p3.responseId,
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
  test('verifies M1 Closed-Beta flags are enabled and capability-off rollback returns disabled with 0 DB reads', async () => {
    // Verify real module exports reflect M1 Closed-Beta cutover (#817).
    expect(flags.actualHasPhaseE).toBe(true)
    expect(Object.values(flags.actualPhaseECapabilities).every(value => value === true)).toBe(true)
    expect(flags.actualPhaseEAdmission).toBe(true)
    expect(Object.values(flags.actualMeasurementCapabilities).every(value => value === true)).toBe(true)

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

describe('Phase E8 Round 1 hardening regressions (Findings 1-7)', () => {
  test('Finding 4 & 5: suppresses cross-section progression when overall is suppressed and suppresses reattainments on small sub-buckets', async () => {
    const cutoffUtcMs = BASE_NOW + 45 * DAY_MS

    // Cross-section progression leak test:
    // 2 matured first-claim learners (overall suppressed) + 5 unmatured first-claim learners + 5 attrition learners.
    // Without cross-section suppression, attainedIndependentCount (7) - notYetMaturedFirstClaimCount (5) would reveal 2!
    const crossSectionReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [
        ...[1, 2].map(i => makePureAuditSlot(i, { outcomeStatus: 'passed' })),
        ...[3, 4, 5, 6, 7].map(i => makePureAuditSlot(i, {
          outcomeStatus: 'pending',
          plannedWindowOpenAtUtcMs: cutoffUtcMs + DAY_MS,
          plannedWindowCloseAtUtcMs: cutoffUtcMs + 8 * DAY_MS,
        })),
      ],
      progressionRecords: [
        ...[1, 2, 3, 4, 5, 6, 7].map(i => ({
          learnerKey: `learner-${i}`,
          capabilityKey: `cap-${i}`,
          epochId: PHASE_E_EPOCH.ref.epochId,
          startedAtUtcMs: BASE_NOW,
          firstIndependentAttainedAtUtcMs: BASE_NOW + i * DAY_MS,
          attemptsToAward: 3,
          attainedIndependent: true,
          inventoryExhausted: false,
          revocationCount: 0,
          reattainmentCount: 0,
        })),
        ...[8, 9, 10, 11, 12].map(i => ({
          learnerKey: `learner-${i}`,
          capabilityKey: `cap-${i}`,
          epochId: PHASE_E_EPOCH.ref.epochId,
          startedAtUtcMs: BASE_NOW,
          firstIndependentAttainedAtUtcMs: null,
          attemptsToAward: null,
          attainedIndependent: false,
          inventoryExhausted: false,
          revocationCount: 0,
          reattainmentCount: 0,
        })),
      ],
    })
    expect(crossSectionReport.overall.suppressed).toBe(true)
    expect(crossSectionReport.progression.suppressed).toBe(true)
    expect(crossSectionReport.progression.attainedIndependentCount).toBeNull()
    expect(crossSectionReport.progression.notYetMaturedFirstClaimCount).toBeNull()
    expect(crossSectionReport.progression.reasonCodes).toEqual([LEARN_REPORT_INSUFFICIENT_LEARNERS])

    // Reattainment sub-bucket suppression:
    // 5 learners revoked, but only 2 reattained (< 5) -> reattainments section must suppress!
    const smallReattainReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [1, 2, 3, 4, 5].map(i => makePureAuditSlot(i, { outcomeStatus: 'failed' })),
      progressionRecords: [1, 2, 3, 4, 5].map(i => ({
        learnerKey: `learner-${i}`,
        capabilityKey: `cap-${i}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: BASE_NOW + DAY_MS,
        attemptsToAward: 3,
        attainedIndependent: true,
        inventoryExhausted: false,
        revocationCount: 1,
        reattainmentCount: i <= 2 ? 1 : 0,
      })),
    })
    expect(smallReattainReport.reattainments.suppressed).toBe(true)
    expect(smallReattainReport.reattainments.revocationCount).toBeNull()
    expect(smallReattainReport.reattainments.reattainmentCount).toBeNull()
    expect(smallReattainReport.reattainments.reasonCodes).toEqual([LEARN_REPORT_INSUFFICIENT_LEARNERS])

    // Reattainment sub-bucket suppression:
    // 5 learners revoked & reattained, 5 matured reattainment slots, plus 2 unmatured reattainment slots (< 5) -> suppress!
    const smallUnmaturedReattainReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [
        ...[1, 2, 3, 4, 5].map(i => makePureAuditSlot(i, { outcomeStatus: 'failed' })),
        ...[1, 2, 3, 4, 5].map(i => makePureAuditSlot(i + 100, {
          learnerKey: `learner-${i}`,
          capabilityKey: `cap-${i}`,
          claimKind: 'reattainment',
          isFirstIndependentClaim: false,
          proofSequenceEpoch: 1,
          outcomeStatus: 'passed',
        })),
        ...[6, 7].map(i => makePureAuditSlot(i + 200, {
          learnerKey: `learner-${i}`,
          capabilityKey: `cap-${i}`,
          claimKind: 'reattainment',
          isFirstIndependentClaim: false,
          proofSequenceEpoch: 1,
          outcomeStatus: 'pending',
          plannedWindowOpenAtUtcMs: cutoffUtcMs + DAY_MS,
          plannedWindowCloseAtUtcMs: cutoffUtcMs + 8 * DAY_MS,
        })),
      ],
      progressionRecords: [1, 2, 3, 4, 5].map(i => ({
        learnerKey: `learner-${i}`,
        capabilityKey: `cap-${i}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: BASE_NOW + DAY_MS,
        attemptsToAward: 3,
        attainedIndependent: true,
        inventoryExhausted: false,
        revocationCount: 1,
        reattainmentCount: 1,
      })),
    })
    expect(smallUnmaturedReattainReport.reattainments.suppressed).toBe(true)
    expect(smallUnmaturedReattainReport.reattainments.reasonCodes).toEqual([LEARN_REPORT_INSUFFICIENT_LEARNERS])
  })

  test('Finding 1: blocks already-seen cases from scoring pinned audit slots and rejects exposed/unvalidated cases during inventory pinning', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 1a. Delayed check reusing a basis case must invalidate the pinned audit slot (delayed_check_seen_case)
    const userSeen = 'https://learner.example|e8-finding1-seen'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userSeen)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userSeen))
        .unique())!

      const checkGrant = firstInd.attainedAt + 8 * DAY_MS
      const checkAccept = checkGrant + 10_000
      const reused = await seedScoredAssessment(ctx, scope, {
        label: 'delayed-reused-case',
        sourceIndex: 3,
        grantedAtUtcMs: checkGrant,
        acceptedAtUtcMs: checkAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      // Link slot directly to this opportunity and point the opportunity/response/attempt at p1's already-seen caseId!
      const reusedPins = {
        kind: 'session_application' as const,
        caseId: firstInd.p1.caseId,
        promptDigest: DIGEST_64,
        rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        rubricDigest: DIGEST_64,
        supportManifestDigest: DIGEST_64,
      }
      await ctx.db.patch(reused.opportunityId, { assessmentPins: reusedPins })
      await ctx.db.patch(reused.responseId, { assessmentPins: reusedPins })
      await ctx.db.patch(reused.attemptId, { assessmentPins: reusedPins })
      await ctx.db.patch(slot._id, { firstCheckOpportunityId: reused.opportunityId })

      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userSeen,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: reused.responseId,
        attemptId: reused.attemptId,
        assessmentOpportunityId: reused.opportunityId,
        caseId: firstInd.p1.caseId,
        acceptedAtUtcMs: checkAccept,
        scoreCommittedAtUtcMs: reused.scoreCommittedAt,
        passed: true,
        now: reused.scoreCommittedAt,
      })

      const updatedSlot = await ctx.db.get(slot._id)
      expect(updatedSlot?.status).toBe('invalidated')
      expect(updatedSlot?.outcomeReasonCode).toBe('delayed_check_seen_case')
    })

    // 1b. inspectPostIndependentInventory rejects explicit/candidate opportunity whose case was already exposed
    //     or whose caseRow lacks identity validation.
    const userInv = 'https://learner.example|e8-finding1-inv'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userInv)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      // Remove the auto-pinned slot so we can invoke pinFirstIndependentAuditSlot directly with crafted opportunities
      const autoSlot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userInv))
        .unique())!
      await ctx.db.delete(autoSlot._id)

      const unvalidatedCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: userInv,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: `case:${userInv}:unvalidated`,
        scenarioFingerprint: 'fp:unval:s',
        solutionFingerprint: 'fp:unval:sol',
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
        createdAt: firstInd.attainedAt,
      })
      const exposedCaseId = await insertValidatedCase(ctx, scope, 'prior-exposed-case', firstInd.attainedAt)
      // Record a prior granted exposure on a different opportunity for exposedCaseId
      await ctx.db.insert('learnAssessmentExposures', {
        userId: userInv,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        assessmentOpportunityId: firstInd.p1.opportunityId,
        caseId: exposedCaseId,
        projectionDigest: DIGEST_64,
        purpose: 'practice',
        status: 'granted',
        serverTime: firstInd.attainedAt - HOUR_MS,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
        teachingExecutionRef: scope.ref,
        createdAt: firstInd.attainedAt - HOUR_MS,
      })

      const plannedOpen = firstInd.attainedAt + 8 * DAY_MS
      const plannedClose = plannedOpen + 7 * DAY_MS
      const { _id: _omitP3Id, _creationTime: _omitP3Created, ...p3OppFields } = (await ctx.db.get(firstInd.p3.opportunityId))!

      const unvalidatedOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...p3OppFields,
        delayedCheckId: `dc:${userInv}:unvalidated`,
        phase: 'ready',
        openAt: plannedOpen,
        closeAt: plannedClose,
        submissionId: undefined,
        deliveryGrantId: undefined,
        authoritativeAttemptId: undefined,
        assessmentPins: {
          kind: 'session_application',
          caseId: unvalidatedCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...p3OppFields,
        delayedCheckId: `dc:${userInv}:exposed-candidate`,
        phase: 'ready',
        openAt: plannedOpen,
        closeAt: plannedClose,
        submissionId: undefined,
        deliveryGrantId: undefined,
        authoritativeAttemptId: undefined,
        assessmentPins: {
          kind: 'session_application',
          caseId: exposedCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })

      const pinned = await pinFirstIndependentAuditSlot(ctx, {
        userId: userInv,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        firstCheckOpportunityId: unvalidatedOppId,
        now: firstInd.attainedAt + 1_000,
      })
      expect(pinned.status).toBe('pinned')
      if (pinned.status !== 'pinned') throw new Error('Expected pinned')
      const pinnedSlot = (await ctx.db.get(pinned.auditSlotId))!
      // Neither the unvalidated explicit opp nor the previously exposed candidate opp was linked!
      expect(pinnedSlot.firstCheckOpportunityId).toBeUndefined()
      expect(pinnedSlot.plannedWindowOpenAtUtcMs).toBe(firstInd.attainedAt + MASTERY_LADDER_AUDIT_WINDOW_OPEN_DELAY_MS)
    })
  })

  test('Finding 2: enforces window bounds & delayed-only purpose even when matched via firstCheckOpportunityId and checks family validity', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 2a. Out-of-window attempt matched via firstCheckOpportunityId -> invalidated (delayed_check_outside_window)
    const userWindow = 'https://learner.example|e8-finding2-window'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userWindow)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userWindow))
        .unique())!

      // Attempt accepted BEFORE plannedWindowOpenAtUtcMs (+2d instead of >= +7d)
      const earlyGrant = firstInd.attainedAt + 2 * DAY_MS
      const earlyAccept = earlyGrant + 10_000
      const earlyCheck = await seedScoredAssessment(ctx, scope, {
        label: 'early-out-of-window',
        sourceIndex: 3,
        grantedAtUtcMs: earlyGrant,
        acceptedAtUtcMs: earlyAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      await ctx.db.patch(slot._id, { firstCheckOpportunityId: earlyCheck.opportunityId })

      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userWindow,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: earlyCheck.responseId,
        attemptId: earlyCheck.attemptId,
        assessmentOpportunityId: earlyCheck.opportunityId,
        caseId: earlyCheck.caseId,
        acceptedAtUtcMs: earlyAccept,
        scoreCommittedAtUtcMs: earlyCheck.scoreCommittedAt,
        passed: true,
        now: earlyCheck.scoreCommittedAt,
      })

      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('delayed_check_outside_window')
    })

    // 2b. Non-delayed / non-test-only attempt matched via firstCheckOpportunityId -> invalidated (delayed_check_not_test_only)
    const userNonDelayed = 'https://learner.example|e8-finding2-nondelayed'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userNonDelayed)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userNonDelayed))
        .unique())!

      const inWindowGrant = firstInd.attainedAt + 8 * DAY_MS
      const inWindowAccept = inWindowGrant + 10_000
      const nonDelayed = await seedScoredAssessment(ctx, scope, {
        label: 'non-delayed-check',
        sourceIndex: 3,
        grantedAtUtcMs: inWindowGrant,
        acceptedAtUtcMs: inWindowAccept,
        testOnly: false,
      })
      await ctx.db.patch(slot._id, { firstCheckOpportunityId: nonDelayed.opportunityId })

      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userNonDelayed,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: nonDelayed.responseId,
        attemptId: nonDelayed.attemptId,
        assessmentOpportunityId: nonDelayed.opportunityId,
        caseId: nonDelayed.caseId,
        acceptedAtUtcMs: inWindowAccept,
        scoreCommittedAtUtcMs: nonDelayed.scoreCommittedAt,
        passed: true,
        now: nonDelayed.scoreCommittedAt,
      })

      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('delayed_check_not_test_only')
    })

    // 2c. inspectPostIndependentInventory rejects non-delayed / early / cancelled explicit opportunities
    //     and resolves quarantined measurement family validity as 'invalid' in branch 2.
    const userInv2 = 'https://learner.example|e8-finding2-inv'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userInv2)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const autoSlot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userInv2))
        .unique())!
      await ctx.db.delete(autoSlot._id)

      // Seed a quarantined measurement family + candidate planned measurement opportunity
      const familyId = await seedEmptyMeasurementFamily(ctx, scope, 'fam-quarantined')
      await ctx.db.patch(familyId, { status: 'quarantined' })
      const validCaseId = await insertValidatedCase(ctx, scope, 'branch2-quarantined-case', firstInd.attainedAt)
      const { _id: _omitP3Id2, _creationTime: _omitP3Created2, ...p3OppFields2 } = (await ctx.db.get(firstInd.p3.opportunityId))!
      const badExplicitCaseId = await insertValidatedCase(ctx, scope, 'bad-explicit-case', firstInd.attainedAt)

      const genJobId = await ctx.db.insert('learnJobs', {
        userId: userInv2,
        learningVoidId: scope.learningVoidId,
        type: 'generate_blueprint',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: `job:${userInv2}:item`,
        attempts: 1,
        createdAt: firstInd.attainedAt,
        updatedAt: firstInd.attainedAt,
      })
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        userId: userInv2,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: firstInd.attainedAt,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        evidenceStatus: 'available',
        familyId,
        familyRevision: 1,
        itemKey: `item:${userInv2}:q1`,
        revision: 1,
        caseId: validCaseId,
        formLabel: 'A',
        reserve: false,
        promptDigest: DIGEST_64,
        responseSpec: { kind: 'bounded_rubric', version: 'v1', maxCodeUnits: 12000 },
        scoringSpecRevision: 1,
        scoringSpecDigest: DIGEST_64,
        generatorVersion: 'gen.v1',
        generationJobId: genJobId,
        inputDigest: DIGEST_64,
        catalogRevision: 1,
        supportManifestDigest: DIGEST_64,
        status: 'candidate',
      })
      const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
        userId: userInv2,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: firstInd.attainedAt,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        evidenceStatus: 'evidence_unavailable',
        itemId,
        revision: 1,
        digest: DIGEST_64,
        scoringBinding: p3OppFields2.scoringBinding,
      })

      // Explicit opp with non-delayed purpose ('independent_application') + too-early openAt
      const badExplicitOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...p3OppFields2,
        delayedCheckId: `dc:${userInv2}:bad-explicit`,
        purpose: { kind: 'independent_application' },
        phase: 'ready',
        openAt: firstInd.attainedAt + DAY_MS,
        closeAt: firstInd.attainedAt + 2 * DAY_MS,
        submissionId: undefined,
        deliveryGrantId: undefined,
        authoritativeAttemptId: undefined,
        assessmentPins: {
          kind: 'session_application',
          caseId: badExplicitCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })

      const familyDoc = (await ctx.db.get(familyId))!
      // Branch 2 candidate opp pointing to quarantined family
      const quarantinedOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...p3OppFields2,
        delayedCheckId: `dc:${userInv2}:quarantined-candidate`,
        phase: 'ready',
        openAt: firstInd.attainedAt + 8 * DAY_MS,
        closeAt: firstInd.attainedAt + 15 * DAY_MS,
        submissionId: undefined,
        deliveryGrantId: undefined,
        authoritativeAttemptId: undefined,
        assessmentPins: {
          kind: 'measurement',
          itemPins: {
            familyId,
            familyRevision: 1,
            itemId,
            itemRevision: 1,
            caseId: validCaseId,
            formLabel: 'A',
            equivalenceVersion: 'equiv.v1',
            noveltyPolicyVersion: 'novelty.v1',
            scoringSpecId,
            scoringSpecRevision: 1,
            scoringSpecDigest: DIGEST_64,
            promptDigest: DIGEST_64,
            supportManifestDigest: DIGEST_64,
            publicationValidationId: familyDoc.validationId!,
          },
        },
      })

      const pinned = await pinFirstIndependentAuditSlot(ctx, {
        userId: userInv2,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        firstCheckOpportunityId: badExplicitOppId,
        now: firstInd.attainedAt + 1_000,
      })
      expect(pinned.status).toBe('pinned')
      if (pinned.status !== 'pinned') throw new Error('Expected pinned')
      const slot = (await ctx.db.get(pinned.auditSlotId))!
      // Rejected bad explicit opp, linked branch 2 candidate opp, and marked familyValidityStatus = 'invalid'!
      expect(slot.firstCheckOpportunityId).toBe(quarantinedOppId)
      expect(slot.familyValidityStatus).toBe('invalid')
    })
  })

  test('Finding 3: fails closed on missing basis/outcome replay events and invalidates existing slots on fail-closed recomputes', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 3a. Missing basis attempt from replay fails closed to invalidated
    const userMissingBasis = 'https://learner.example|e8-finding3-basis'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userMissingBasis)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userMissingBasis))
        .unique())!
      const record = (await ctx.db.query('learnMasteryLadderRecords')
        .withIndex('by_userId', q => q.eq('userId', userMissingBasis))
        .unique())!
      const objective = (await ctx.db.get(scope.objectiveId))!

      const res = await syncMasteryLadderAuditSlotAfterRecompute(ctx, {
        userId: userMissingBasis,
        scopeKey: slot.scopeKey,
        ladderRecordId: record._id,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        objective,
        contractV2: CONTRACT_V2,
        epochRef: scope.ref,
        evaluation: evaluateMasteryLadderV1({ assessmentContract: CONTRACT_V2, events: [] }),
        replayEvents: [],
        invalidatedSubmissionIds: [],
        invalidatedAttemptIds: [],
        now: firstInd.attainedAt + HOUR_MS,
      })
      expect(res).toMatchObject({ status: 'updated', outcomeStatus: 'invalidated' })
      expect((await ctx.db.get(slot._id))?.outcomeReasonCode).toBe('independent_basis_invalidated')
    })

    // 3b. Scored slot whose outcome submission was purged/invalidated outside replay fails closed via ctx.db.get
    const userOutcomePurged = 'https://learner.example|e8-finding3-outcome'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userOutcomePurged)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const checkGrant = firstInd.attainedAt + 8 * DAY_MS
      const checkAccept = checkGrant + 10_000
      const check = await seedScoredAssessment(ctx, scope, {
        label: 'delayed-pass-then-purged',
        sourceIndex: 3,
        grantedAtUtcMs: checkGrant,
        acceptedAtUtcMs: checkAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userOutcomePurged,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: check.responseId,
        attemptId: check.attemptId,
        assessmentOpportunityId: check.opportunityId,
        caseId: check.caseId,
        acceptedAtUtcMs: checkAccept,
        scoreCommittedAtUtcMs: check.scoreCommittedAt,
        passed: true,
        now: check.scoreCommittedAt,
      })
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userOutcomePurged))
        .unique())!
      expect(slot.status).toBe('checked_pass')

      // Purge the outcome submission in DB and run sync where basis events are present but outcome event is absent!
      await ctx.db.patch(check.responseId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: checkAccept + HOUR_MS })
      const record = (await ctx.db.query('learnMasteryLadderRecords')
        .withIndex('by_userId', q => q.eq('userId', userOutcomePurged))
        .unique())!
      const objective = (await ctx.db.get(scope.objectiveId))!
      const basisEvents = [firstInd.p1, firstInd.p2, firstInd.p3].map((p, idx) => ({
        kind: 'assessment_result' as const,
        eventId: `ev:${idx}`,
        sequence: idx + 1,
        occurredAtUtcMs: p.scoreCommittedAt,
        submissionId: String(p.responseId),
        attemptId: String(p.attemptId),
        assessmentOpportunityId: String(p.opportunityId),
        caseId: String(p.caseId),
        assessmentKind: idx === 2 ? 'retained_transfer' as const : 'independent_application' as const,
        separatelyDeliveredTestOnly: idx === 2,
        scoringStatus: 'scored' as const,
        assistance: 'unassisted' as const,
        caseNovelty: 'unseen' as const,
        t0Backed: true,
        verdictValid: true,
        acceptedAtUtcMs: p.scoreCommittedAt - 1_000,
        scoreCommittedAtUtcMs: p.scoreCommittedAt,
        scorePercent: 100,
        criterionResults: JSON.parse(PASSING_VERDICT_JSON),
      }))
      const res = await syncMasteryLadderAuditSlotAfterRecompute(ctx, {
        userId: userOutcomePurged,
        scopeKey: slot.scopeKey,
        ladderRecordId: record._id,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        objective,
        contractV2: CONTRACT_V2,
        epochRef: scope.ref,
        evaluation: evaluateMasteryLadderV1({ assessmentContract: CONTRACT_V2, events: basisEvents }),
        replayEvents: basisEvents,
        invalidatedSubmissionIds: [],
        invalidatedAttemptIds: [],
        now: checkAccept + 2 * HOUR_MS,
      })
      expect(res).toMatchObject({ status: 'updated', outcomeStatus: 'invalidated' })
      expect((await ctx.db.get(slot._id))?.outcomeReasonCode).toBe('outcome_evidence_invalidated')
    })

    // 3c. Fail-closed recompute (!replay.contractCheck.ok) invalidates an existing pinned audit slot
    const userFailClosed = 'https://learner.example|e8-finding3-failclosed'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userFailClosed)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userFailClosed))
        .unique())!
      expect(slot.status).toBe('planned')

      // Corrupt objective's assessmentContract so recompute hits !replay.contractCheck.ok
      await ctx.db.patch(scope.objectiveId, { assessmentContract: undefined })
      const nextEv = await seedScoredAssessment(ctx, scope, {
        label: 'post-corrupt-event',
        sourceIndex: 3,
        grantedAtUtcMs: firstInd.attainedAt + HOUR_MS,
        acceptedAtUtcMs: firstInd.attainedAt + HOUR_MS + 10_000,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userFailClosed,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: nextEv.responseId,
        attemptId: nextEv.attemptId,
        assessmentOpportunityId: nextEv.opportunityId,
        caseId: nextEv.caseId,
        acceptedAtUtcMs: firstInd.attainedAt + HOUR_MS + 10_000,
        scoreCommittedAtUtcMs: nextEv.scoreCommittedAt,
        passed: true,
        now: nextEv.scoreCommittedAt,
      })

      const updatedSlot = await ctx.db.get(slot._id)
      expect(updatedSlot?.status).toBe('invalidated')
      expect(updatedSlot?.outcomeReasonCode).toBeTruthy()
    })
  })

  test('Finding 6: pins epoch-0 first-Independent slot even when a single replay advances straight to needs_review or retained', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 6a. Single replay with 3 Independent passes + 1 delayed failure (advancing directly to needs_review at epoch 1)
    const userRevoke = 'https://learner.example|e8-finding6-revoke'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userRevoke)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      // Simulate no pre-existing audit slot before a single replay that includes all 3 passes + delayed failure!
      const initialSlot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userRevoke))
        .unique())!
      await ctx.db.delete(initialSlot._id)

      const failGrant = firstInd.attainedAt + 8 * DAY_MS
      const failAccept = failGrant + 10_000
      const delayedFail = await seedScoredAssessment(ctx, scope, {
        label: 's-delayed-fail',
        sourceIndex: 3,
        grantedAtUtcMs: failGrant,
        acceptedAtUtcMs: failAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
        scorePercent: 90,
        criterionResultsJson: FAIL_MISSED_ESSENTIAL_90_JSON,
      })

      // Single recordMasteryLadderEvent replays p1, p2, p3, and delayedFail together -> rung becomes needs_review (epoch 1),
      // yet Case B still pins the epoch-0 first-Independent slot AND records the delayed failure outcome!
      const res = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userRevoke,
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
      expect(res.status === 'recorded' && res.evaluation.rung).toBe('needs_review')
      expect(res.status === 'recorded' && res.evaluation.proofSequenceEpoch).toBe(1)

      const slots = await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userRevoke))
        .collect()
      expect(slots).toHaveLength(1)
      expect(slots[0]!.independentBasisAttemptIds).toEqual([
        firstInd.p1.attemptId,
        firstInd.p2.attemptId,
        firstInd.p3.attemptId,
      ])
      expect(slots[0]!.firstIndependentAttainedAtUtcMs).toBe(firstInd.attainedAt)
      expect(slots[0]!.status).toBe('checked_fail')
      expect(slots[0]!.outcomeAttemptId).toBe(delayedFail.attemptId)
      expect(slots[0]!.outcomeReasonCode).toBe('failed_essential_criterion')
    })

    // 6b. Single replay advancing from epoch-0 independent through delayed pass (retained progress at epoch 0)
    const userPass = 'https://learner.example|e8-finding6-pass'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userPass)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const initialSlot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userPass))
        .unique())!
      await ctx.db.delete(initialSlot._id)

      const passGrant = firstInd.attainedAt + 8 * DAY_MS
      const passAccept = passGrant + 10_000
      const delayedPass = await seedScoredAssessment(ctx, scope, {
        label: 's-delayed-pass',
        sourceIndex: 3,
        grantedAtUtcMs: passGrant,
        acceptedAtUtcMs: passAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userPass,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: delayedPass.responseId,
        attemptId: delayedPass.attemptId,
        assessmentOpportunityId: delayedPass.opportunityId,
        caseId: delayedPass.caseId,
        acceptedAtUtcMs: passAccept,
        scoreCommittedAtUtcMs: delayedPass.scoreCommittedAt,
        passed: true,
        now: delayedPass.scoreCommittedAt,
      })
      const slots = await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userPass))
        .collect()
      expect(slots).toHaveLength(1)
      expect(slots[0]!.status).toBe('checked_pass')
      expect(slots[0]!.outcomeAttemptId).toBe(delayedPass.attemptId)
    })
  })

  test('Finding 7: historical cutoffUtcMs replays identically after later activity and global cross-owner read caps fail closed', async () => {
    vi.useFakeTimers()
    const t1Cutoff = BASE_NOW + 20 * DAY_MS
    const t2Later = BASE_NOW + 30 * DAY_MS
    vi.setSystemTime(t1Cutoff + HOUR_MS)
    enablePhaseEMasteryLadder()

    const t = convexTest(schema, modules)
    const ownerIds = Array.from({ length: 10 }, (_, i) => `https://learner.example|e8-finding7-${i + 1}`)
    const scopes: SeededScope[] = []

    // Before T1:
    // - Learners 1..5 attain Independent at BASE_NOW and finish delayed check at BASE_NOW + 9d (matured by T1!)
    // - Learners 6..10 attain Independent at BASE_NOW + 12d (window closes at BASE_NOW + 26d > T1, so unmatured at T1!)
    const unmaturedFirstInds: Array<{ scope: SeededScope, attainedAt: number, p3AttemptId: Id<'masteryAttempts'> }> = []
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i++) {
        const scope = await seedLearnerScope(ctx, ownerIds[i]!)
        scopes.push(scope)
        const firstInd = await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW })
        const checkGrant = firstInd.attainedAt + 8 * DAY_MS
        const checkAccept = checkGrant + 10_000
        const check = await seedScoredAssessment(ctx, scope, {
          label: `t1-delayed-${i}`,
          sourceIndex: 3,
          grantedAtUtcMs: checkGrant,
          acceptedAtUtcMs: checkAccept,
          testOnly: true,
          basisAttemptId: firstInd.p3.attemptId,
          scorePercent: i === 0 ? 90 : 100,
          criterionResultsJson: i === 0 ? FAIL_MISSED_ESSENTIAL_90_JSON : PASSING_VERDICT_JSON,
        })
        await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: ownerIds[i]!,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: check.responseId,
          attemptId: check.attemptId,
          assessmentOpportunityId: check.opportunityId,
          caseId: check.caseId,
          acceptedAtUtcMs: checkAccept,
          scoreCommittedAtUtcMs: check.scoreCommittedAt,
          passed: i !== 0,
          now: check.scoreCommittedAt,
        })
      }
      for (let i = 5; i < 10; i++) {
        const scope = await seedLearnerScope(ctx, ownerIds[i]!)
        scopes.push(scope)
        const firstInd = await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW + 12 * DAY_MS })
        unmaturedFirstInds.push({ scope, attainedAt: firstInd.attainedAt, p3AttemptId: firstInd.p3.attemptId })
      }
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.f7.v1',
      grantVersion: 'grant.e8.f7.v1',
      cohortVersion: 'cohort.e8.f7.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.f7.v1',
      baselineSha: 'c'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: ownerIds,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const grantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.f7.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.f7.v1',
        grantVersion: 'grant.e8.f7.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: t2Later + 30 * DAY_MS,
      }),
    )

    const reportAtT1Before = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(reportAtT1Before.status).toBe('available')

    // Now advance clock to T2 > T1 and add post-T1 delayed check outcomes on Learners 6..10
    // plus a post-T1 revocation on Learner 2!
    vi.setSystemTime(t2Later + HOUR_MS)
    await t.run(async (ctx) => {
      for (let idx = 0; idx < unmaturedFirstInds.length; idx++) {
        const { scope, attainedAt, p3AttemptId } = unmaturedFirstInds[idx]!
        const checkGrant = attainedAt + 8 * DAY_MS // ~ BASE_NOW + 21d > T1
        const checkAccept = checkGrant + 10_000
        const check = await seedScoredAssessment(ctx, scope, {
          label: `t2-delayed-${idx}`,
          sourceIndex: 3,
          grantedAtUtcMs: checkGrant,
          acceptedAtUtcMs: checkAccept,
          testOnly: true,
          basisAttemptId: p3AttemptId,
        })
        await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: scope.userId,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: check.responseId,
          attemptId: check.attemptId,
          assessmentOpportunityId: check.opportunityId,
          caseId: check.caseId,
          acceptedAtUtcMs: checkAccept,
          scoreCommittedAtUtcMs: check.scoreCommittedAt,
          passed: true,
          now: check.scoreCommittedAt,
        })
      }
    })

    // Re-querying historical cutoff T1 must produce the EXACT same report & digests!
    const reportAtT1After = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(reportAtT1After).toEqual(reportAtT1Before)

    // 7b. Global cross-owner cap overflow (MAX_TOTAL_LADDER_RECORDS = 512, per-owner <= 64) fails closed cleanly.
    const capOwners = Array.from({ length: 9 }, (_, i) => `https://learner.example|e8-cap-owner-${i + 1}`)
    await t.run(async (ctx) => {
      for (const owner of capOwners) {
        const scope = await seedLearnerScope(ctx, owner)
        // 58 records per owner * 9 owners = 522 > 512 (while 58 <= MAX_LADDER_RECORDS_PER_OWNER = 64)
        for (let r = 0; r < 58; r++) {
          await ctx.db.insert('learnMasteryLadderRecords', {
            userId: owner,
            scopeKey: `cap-scope:${owner}:${r}`,
            learningVoidId: scope.learningVoidId,
            blueprintRevisionId: scope.blueprintRevisionId,
            objectiveId: scope.objectiveId,
            assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
            thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
            transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
            rung: 'practising',
            liveReadiness: false,
            proofSequenceEpoch: 0,
            recordRevision: 1,
            lastDecisionSequence: 0,
            independentBasis: [],
            retainedBasis: [],
            evidenceAvailability: 'available',
            teachingEpochPin: scope.ref,
            createdAt: BASE_NOW,
            updatedAt: BASE_NOW,
          })
        }
      }
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.cap.v1',
      grantVersion: 'grant.e8.cap.v1',
      cohortVersion: 'cohort.e8.cap.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.cap.v1',
      baselineSha: 'd'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: capOwners,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const capGrantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.cap.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.cap.v1',
        grantVersion: 'grant.e8.cap.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: t2Later + 30 * DAY_MS,
      }),
    )

    const overflowRes = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: capGrantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(overflowRes).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'unavailable',
      reasonCodes: ['ladder_record_inventory_overflow'],
    })

    // Global cross-owner cap overflow for decisions (MAX_TOTAL_DECISIONS = 1024, per-record <= 64) fails closed cleanly.
    const decOwners = Array.from({ length: 18 }, (_, i) => `https://learner.example|e8-dec-owner-${i + 1}`)
    await t.run(async (ctx) => {
      for (const owner of decOwners) {
        const scope = await seedLearnerScope(ctx, owner)
        const recordId = await ctx.db.insert('learnMasteryLadderRecords', {
          userId: owner,
          scopeKey: `dec-scope:${owner}`,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
          rung: 'practising',
          liveReadiness: false,
          proofSequenceEpoch: 0,
          recordRevision: 1,
          lastDecisionSequence: 60,
          independentBasis: [],
          retainedBasis: [],
          evidenceAvailability: 'available',
          teachingEpochPin: scope.ref,
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW,
        })
        // 60 decisions per owner * 18 owners = 1080 > 1024 (each record 60 <= MAX_DECISIONS_PER_RECORD = 64)
        for (let d = 0; d < 60; d++) {
          await ctx.db.insert('learnMasteryLadderDecisions', {
            userId: owner,
            ladderRecordId: recordId,
            scopeKey: `dec-scope:${owner}`,
            learningVoidId: scope.learningVoidId,
            blueprintRevisionId: scope.blueprintRevisionId,
            objectiveId: scope.objectiveId,
            sequence: d + 1,
            proofSequenceEpoch: 0,
            decisionKind: 'non_qualifying_preserved',
            rungBefore: 'practising',
            rungAfter: 'practising',
            liveReadinessAfter: false,
            reasonCode: 'test_signal',
            thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
            transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
            teachingEpochPin: scope.ref,
            createdAt: BASE_NOW + d * 1_000,
          })
        }
      }
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.dec.v1',
      grantVersion: 'grant.e8.dec.v1',
      cohortVersion: 'cohort.e8.dec.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.dec.v1',
      baselineSha: 'e'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: decOwners,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const decGrantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.dec.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.dec.v1',
        grantVersion: 'grant.e8.dec.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: t2Later + 30 * DAY_MS,
      }),
    )

    const decOverflowRes = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: decGrantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(decOverflowRes).toEqual({
      version: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
      status: 'unavailable',
      reasonCodes: ['decision_inventory_overflow'],
    })
  })
})

describe('Phase E8 Round 2 hardening regressions (Findings 1-4)', () => {
  test('R2 Finding 1: acceptance-excluded measurement_delayed response invalidates audit slot in both Step 4 and Step 2', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // Step 4: planned slot receiving an acceptance-excluded measurement_delayed response must invalidate (never checked_pass/checked_fail)
    const userStep4 = 'https://learner.example|e8-r2-f1-step4'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userStep4)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userStep4))
        .unique())!
      const record = (await ctx.db.query('learnMasteryLadderRecords')
        .withIndex('by_userId', q => q.eq('userId', userStep4))
        .unique())!
      const objective = (await ctx.db.get(scope.objectiveId))!

      const checkGrant = firstInd.attainedAt + 8 * DAY_MS
      const checkAccept = checkGrant + 10_000
      const excludedCheck = await seedScoredAssessment(ctx, scope, {
        label: 'r2-excluded-delayed',
        sourceIndex: 3,
        grantedAtUtcMs: checkGrant,
        acceptedAtUtcMs: checkAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      // Mark stored response as acceptance-excluded (currentEligibility: 'excluded' + validitySnapshot.status: 'excluded')
      await ctx.db.patch(excludedCheck.responseId, {
        currentEligibility: 'excluded',
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'excluded',
          measurementEligible: false,
          masteryEligible: false,
          exclusionReasons: ['prior_exposure'],
        },
      })

      const replayEvents = [
        ...[firstInd.p1, firstInd.p2, firstInd.p3].map((p, idx) => ({
          kind: 'assessment_result' as const,
          eventId: `r2-basis:${idx}`,
          sequence: idx + 1,
          occurredAtUtcMs: p.scoreCommittedAt,
          submissionId: String(p.responseId),
          attemptId: String(p.attemptId),
          assessmentOpportunityId: String(p.opportunityId),
          caseId: String(p.caseId),
          assessmentKind: idx === 2 ? 'retained_transfer' as const : 'independent_application' as const,
          separatelyDeliveredTestOnly: idx === 2,
          scoringStatus: 'scored' as const,
          assistance: 'unassisted' as const,
          caseNovelty: 'unseen' as const,
          t0Backed: true,
          verdictValid: true,
          acceptedAtUtcMs: p.scoreCommittedAt - 1_000,
          scoreCommittedAtUtcMs: p.scoreCommittedAt,
          scorePercent: 100,
          criterionResults: JSON.parse(PASSING_VERDICT_JSON),
        })),
        {
          kind: 'assessment_result' as const,
          eventId: 'r2-delayed-excluded',
          sequence: 4,
          occurredAtUtcMs: excludedCheck.scoreCommittedAt,
          submissionId: String(excludedCheck.responseId),
          attemptId: String(excludedCheck.attemptId),
          assessmentOpportunityId: String(excludedCheck.opportunityId),
          caseId: String(excludedCheck.caseId),
          assessmentKind: 'measurement_delayed' as const,
          separatelyDeliveredTestOnly: true,
          scoringStatus: 'scored' as const,
          assistance: 'unassisted' as const,
          caseNovelty: 'unseen' as const,
          t0Backed: true,
          verdictValid: true,
          acceptedAtUtcMs: checkAccept,
          scoreCommittedAtUtcMs: excludedCheck.scoreCommittedAt,
          scorePercent: 100,
          criterionResults: JSON.parse(PASSING_VERDICT_JSON),
        },
      ]

      const res = await syncMasteryLadderAuditSlotAfterRecompute(ctx, {
        userId: userStep4,
        scopeKey: slot.scopeKey,
        ladderRecordId: record._id,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        objective,
        contractV2: CONTRACT_V2,
        epochRef: scope.ref,
        evaluation: evaluateMasteryLadderV1({ assessmentContract: CONTRACT_V2, events: replayEvents }),
        replayEvents,
        invalidatedSubmissionIds: [],
        invalidatedAttemptIds: [],
        now: excludedCheck.scoreCommittedAt,
      })
      expect(res).toMatchObject({ status: 'updated', outcomeStatus: 'invalidated' })
      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('delayed_check_invalidated')
    })

    // Step 2: already-scored checked_pass slot whose stored response becomes excluded even while replay event is present
    const userStep2 = 'https://learner.example|e8-r2-f1-step2'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userStep2)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const checkGrant = firstInd.attainedAt + 8 * DAY_MS
      const checkAccept = checkGrant + 10_000
      const passedCheck = await seedScoredAssessment(ctx, scope, {
        label: 'r2-pass-then-excluded',
        sourceIndex: 3,
        grantedAtUtcMs: checkGrant,
        acceptedAtUtcMs: checkAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userStep2,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: passedCheck.responseId,
        attemptId: passedCheck.attemptId,
        assessmentOpportunityId: passedCheck.opportunityId,
        caseId: passedCheck.caseId,
        acceptedAtUtcMs: checkAccept,
        scoreCommittedAtUtcMs: passedCheck.scoreCommittedAt,
        passed: true,
        now: passedCheck.scoreCommittedAt,
      })
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userStep2))
        .unique())!
      expect(slot.status).toBe('checked_pass')

      // Retroactively exclude stored submission while event stays present in replay
      await ctx.db.patch(passedCheck.responseId, {
        currentEligibility: 'excluded',
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'excluded',
          measurementEligible: false,
          masteryEligible: false,
          exclusionReasons: ['prior_exposure'],
        },
      })
      const record = (await ctx.db.query('learnMasteryLadderRecords')
        .withIndex('by_userId', q => q.eq('userId', userStep2))
        .unique())!
      const objective = (await ctx.db.get(scope.objectiveId))!
      const replayEvents = [firstInd.p1, firstInd.p2, firstInd.p3, passedCheck].map((p, idx) => ({
        kind: 'assessment_result' as const,
        eventId: `r2-s2:${idx}`,
        sequence: idx + 1,
        occurredAtUtcMs: p.scoreCommittedAt,
        submissionId: String(p.responseId),
        attemptId: String(p.attemptId),
        assessmentOpportunityId: String(p.opportunityId),
        caseId: String(p.caseId),
        assessmentKind: idx >= 2 ? 'measurement_delayed' as const : 'independent_application' as const,
        separatelyDeliveredTestOnly: idx >= 2,
        scoringStatus: 'scored' as const,
        assistance: 'unassisted' as const,
        caseNovelty: 'unseen' as const,
        t0Backed: true,
        verdictValid: true,
        acceptedAtUtcMs: p.scoreCommittedAt - 1_000,
        scoreCommittedAtUtcMs: p.scoreCommittedAt,
        scorePercent: 100,
        criterionResults: JSON.parse(PASSING_VERDICT_JSON),
      }))
      const res = await syncMasteryLadderAuditSlotAfterRecompute(ctx, {
        userId: userStep2,
        scopeKey: slot.scopeKey,
        ladderRecordId: record._id,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        objective,
        contractV2: CONTRACT_V2,
        epochRef: scope.ref,
        evaluation: evaluateMasteryLadderV1({ assessmentContract: CONTRACT_V2, events: replayEvents }),
        replayEvents,
        invalidatedSubmissionIds: [],
        invalidatedAttemptIds: [],
        now: passedCheck.scoreCommittedAt + HOUR_MS,
      })
      expect(res).toMatchObject({ status: 'updated', outcomeStatus: 'invalidated' })
      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('outcome_evidence_invalidated')
    })
  })

  test('R2 Finding 2: suppresses sub-buckets across ALL strata in a partition when any sibling stratum has suppressed sub-buckets', async () => {
    const cutoffUtcMs = BASE_NOW + 30 * DAY_MS
    // 16 learners:
    // - today (10 learners): 5 missing_inventory, 5 unchecked_expired (individually safe!)
    // - canvas (6 learners): 1 missing_inventory (< 5 -> suppressed sub-buckets!), 5 unchecked_expired
    // Without complementary sub-bucket suppression, overall.missingInventoryCount (6) - today.missingInventoryCount (5) would leak canvas's 1!
    const slots: MasteryLadderAuditSlotInput[] = [
      ...[1, 2, 3, 4, 5].map(i => makePureAuditSlot(i, { flow: 'today', outcomeStatus: 'missing_inventory', familyValidity: 'missing_inventory' })),
      ...[6, 7, 8, 9, 10].map(i => makePureAuditSlot(i, { flow: 'today', outcomeStatus: 'unchecked_expired' })),
      makePureAuditSlot(11, { flow: 'canvas', outcomeStatus: 'missing_inventory', familyValidity: 'missing_inventory' }),
      ...[12, 13, 14, 15, 16].map(i => makePureAuditSlot(i, { flow: 'canvas', outcomeStatus: 'unchecked_expired' })),
    ]

    const report = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: slots,
    })

    // Overall has 6 missing_inventory (>= 5) and 10 unchecked_expired (>= 5) -> overall sub-buckets publish.
    expect(report.overall.suppressed).toBe(false)
    expect(report.overall.missingInventoryCount).toBe(6)
    expect(report.overall.expiredUncheckedCount).toBe(10)
    expect(report.overall.invalidatedCount).toBe(0)

    // Both strata in byFlow publish parent totals, but ALL strata in byFlow suppress sub-buckets and subtype reason codes!
    expect(report.stratifications.byFlow).toHaveLength(2)
    for (const entry of report.stratifications.byFlow) {
      expect(entry.cell.suppressed).toBe(false)
      expect(entry.cell.missingInventoryCount).toBeNull()
      expect(entry.cell.expiredUncheckedCount).toBeNull()
      expect(entry.cell.invalidatedCount).toBeNull()
      expect(entry.cell.reasonCodes).toContain('missing_or_invalid_outcomes_present')
      expect(entry.cell.reasonCodes).toContain(LEARN_REPORT_INSUFFICIENT_LEARNERS)
      expect(entry.cell.reasonCodes).not.toContain('missing_inventory_present')
      expect(entry.cell.reasonCodes).not.toContain('expired_unchecked_present')
      expect(entry.cell.reasonCodes).not.toContain('invalidated_outcomes_present')
    }
  })

  test('R2 Finding 3 & 4: historical cutoffUtcMs is byte-identical across lazy expiry, post-cutoff backfilled opportunity, and record.updatedAt mutation', async () => {
    vi.useFakeTimers()
    const t1Cutoff = BASE_NOW + 20 * DAY_MS
    const t2Later = BASE_NOW + 30 * DAY_MS
    vi.setSystemTime(t1Cutoff + HOUR_MS)
    enablePhaseEMasteryLadder()

    const t = convexTest(schema, modules)

    // 3a. Lazy expiry determinism: 5 matured slots still status:'planned' vs mutated to status:'expired_unchecked'
    const expiryOwners = Array.from({ length: 5 }, (_, i) => `https://learner.example|e8-r2-f3a-${i + 1}`)
    const expirySlotIds: Id<'learnMasteryLadderAuditSlots'>[] = []
    await t.run(async (ctx) => {
      for (const owner of expiryOwners) {
        const scope = await seedLearnerScope(ctx, owner)
        await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW })
        const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
          .withIndex('by_userId', q => q.eq('userId', owner))
          .unique())!
        expect(slot.status).toBe('planned')
        expirySlotIds.push(slot._id)
      }
    })
    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.r2f3a.v1',
      grantVersion: 'grant.e8.r2f3a.v1',
      cohortVersion: 'cohort.e8.r2f3a.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.r2f3a.v1',
      baselineSha: 'f'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: expiryOwners,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const f3aGrantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.r2f3a.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.r2f3a.v1',
        grantVersion: 'grant.e8.r2f3a.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: t2Later + 30 * DAY_MS,
      }),
    )

    const beforeLazyExpiry = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: f3aGrantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(beforeLazyExpiry.status).toBe('available')

    // Now lazily expire all 5 slots in DB
    await t.run(async (ctx) => {
      for (let i = 0; i < expirySlotIds.length; i++) {
        await expireMasteryLadderAuditSlotIfPastWindow(ctx, {
          userId: expiryOwners[i]!,
          auditSlotId: expirySlotIds[i]!,
          now: t1Cutoff + HOUR_MS,
        })
      }
    })

    const afterLazyExpiry = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: f3aGrantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(afterLazyExpiry).toEqual(beforeLazyExpiry)

    // 3b & 4. Post-cutoff backfilled firstCheckOpportunityId (created after slot.createdAt, before cutoff)
    //         AND mutable record.updatedAt / evidenceAvailability mutation after cutoff
    const comboOwners = Array.from({ length: 10 }, (_, i) => `https://learner.example|e8-r2-f3b4-${i + 1}`)
    const unmaturedTargets: Array<{
      scope: SeededScope
      slotId: Id<'learnMasteryLadderAuditSlots'>
      p3OppId: Id<'learnAssessmentOpportunities'>
      attainedAt: number
    }> = []
    const exhaustedRecordIds: Id<'learnMasteryLadderRecords'>[] = []

    await t.run(async (ctx) => {
      // Learners 1..5: unmatured first-claim slots at T1 (startAt BASE_NOW + 12d -> closeAt BASE_NOW + 27d > T1)
      // plus matured first-claim slots on learners 6..10? No, keep 5 matured on 1..5? Better:
      // Learners 1..5: matured at T1 (startAt BASE_NOW) AND we also test post-cutoff backfilled opportunity on learners 6..10 (unmatured at T1)
      // AND inventoryExhausted on learners 6..10 via immutable decisionsAtCutoff!
      for (let i = 0; i < 5; i++) {
        const owner = comboOwners[i]!
        const scope = await seedLearnerScope(ctx, owner)
        await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW })
        const rec = (await ctx.db.query('learnMasteryLadderRecords')
          .withIndex('by_userId', q => q.eq('userId', owner))
          .unique())!
        // Add an immutable inventory_unavailable decision BEFORE T1
        await ctx.db.patch(rec._id, {
          evidenceAvailability: 'inventory_unavailable',
          updatedAt: BASE_NOW + 2 * DAY_MS,
        })
        await ctx.db.insert('learnMasteryLadderDecisions', {
          userId: owner,
          ladderRecordId: rec._id,
          scopeKey: rec.scopeKey,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          sequence: rec.lastDecisionSequence + 1,
          proofSequenceEpoch: 0,
          decisionKind: 'evidence_recomputed',
          rungBefore: 'independent',
          rungAfter: 'independent',
          liveReadinessAfter: true,
          reasonCode: 'inventory_unavailable',
          thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
          teachingEpochPin: scope.ref,
          createdAt: BASE_NOW + 3 * DAY_MS,
        })
        exhaustedRecordIds.push(rec._id)
      }

      for (let i = 5; i < 10; i++) {
        const owner = comboOwners[i]!
        const scope = await seedLearnerScope(ctx, owner)
        const firstInd = await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW + 12 * DAY_MS })
        const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
          .withIndex('by_userId', q => q.eq('userId', owner))
          .unique())!
        expect(slot.firstCheckOpportunityId).toBeUndefined()
        unmaturedTargets.push({
          scope,
          slotId: slot._id,
          p3OppId: firstInd.p3.opportunityId,
          attainedAt: firstInd.attainedAt,
        })
      }
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.r2f3b4.v1',
      grantVersion: 'grant.e8.r2f3b4.v1',
      cohortVersion: 'cohort.e8.r2f3b4.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.r2f3b4.v1',
      baselineSha: '0'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: comboOwners,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const f3b4GrantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.r2f3b4.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.r2f3b4.v1',
        grantVersion: 'grant.e8.r2f3b4.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: t2Later + 30 * DAY_MS,
      }),
    )

    const beforeCombo = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: f3b4GrantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(beforeCombo.status).toBe('available')
    if (beforeCombo.status !== 'available') throw new Error('Expected available')
    expect(beforeCombo.report.progression.inventoryExhaustionCount).toBe(5)

    // Advance time to T2 > T1 and perform BOTH post-cutoff mutations:
    // (a) Update exhausted records' updatedAt to T2 and flip evidenceAvailability back to 'available' (Finding 4)
    // (b) Create a measurement opportunity (responseSpec.kind: 'keyed') with createdAt AFTER slot.createdAt
    //     but BEFORE T1, then link it to the slot via a post-cutoff (T2) delayed outcome (Finding 3b)!
    vi.setSystemTime(t2Later + HOUR_MS)
    await t.run(async (ctx) => {
      for (const recId of exhaustedRecordIds) {
        await ctx.db.patch(recId, {
          evidenceAvailability: 'available',
          updatedAt: t2Later,
        })
      }

      for (let i = 0; i < unmaturedTargets.length; i++) {
        const target = unmaturedTargets[i]!
        const slot = (await ctx.db.get(target.slotId))!
        const { _id: _omitId, _creationTime: _omitTime, ...p3OppFields } = (await ctx.db.get(target.p3OppId))!
        const familyId = await seedEmptyMeasurementFamily(ctx, target.scope, `fam-backfill-${i}`)
        const familyDoc = (await ctx.db.get(familyId))!
        const caseId = await insertValidatedCase(ctx, target.scope, `backfill-case-${i}`, t1Cutoff - DAY_MS)
        const genJobId = await ctx.db.insert('learnJobs', {
          userId: target.scope.userId,
          learningVoidId: target.scope.learningVoidId,
          type: 'generate_blueprint',
          status: 'succeeded',
          revision: 1,
          idempotencyKey: `job:backfill:${i}`,
          attempts: 1,
          createdAt: t1Cutoff - DAY_MS,
          updatedAt: t1Cutoff - DAY_MS,
        })
        const itemId = await ctx.db.insert('learnMeasurementItems', {
          userId: target.scope.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: t1Cutoff - DAY_MS,
          learningVoidId: target.scope.learningVoidId,
          blueprintRevisionId: target.scope.blueprintRevisionId,
          objectiveId: target.scope.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          assessmentContractDigest: DIGEST_64,
          depth: 'working',
          evidenceStatus: 'available',
          familyId,
          familyRevision: 1,
          itemKey: `item:backfill:${i}`,
          revision: 1,
          caseId,
          formLabel: 'A',
          reserve: false,
          promptDigest: DIGEST_64,
          responseSpec: { kind: 'keyed', version: 'v1', maxSelections: 1 },
          scoringSpecRevision: 1,
          scoringSpecDigest: DIGEST_64,
          generatorVersion: 'gen.v1',
          generationJobId: genJobId,
          inputDigest: DIGEST_64,
          catalogRevision: 1,
          supportManifestDigest: DIGEST_64,
          status: 'candidate',
        })
        const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
          userId: target.scope.userId,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: t1Cutoff - DAY_MS,
          learningVoidId: target.scope.learningVoidId,
          blueprintRevisionId: target.scope.blueprintRevisionId,
          objectiveId: target.scope.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          assessmentContractDigest: DIGEST_64,
          depth: 'working',
          evidenceStatus: 'evidence_unavailable',
          itemId,
          revision: 1,
          digest: DIGEST_64,
          scoringBinding: p3OppFields.scoringBinding,
        })
        // Opportunity created AFTER slot.createdAt (~BASE_NOW + 13d), BEFORE T1 (BASE_NOW + 20d)
        const oppCreatedAt = Math.max(slot.createdAt + HOUR_MS, t1Cutoff - DAY_MS)
        const backfilledOppId = await ctx.db.insert('learnAssessmentOpportunities', {
          ...p3OppFields,
          delayedCheckId: `dc:backfill:${i}`,
          phase: 'scored_pass',
          openAt: target.attainedAt + 8 * DAY_MS,
          closeAt: target.attainedAt + 15 * DAY_MS,
          submissionId: undefined,
          deliveryGrantId: undefined,
          authoritativeAttemptId: undefined,
          createdAt: oppCreatedAt,
          assessmentPins: {
            kind: 'measurement',
            itemPins: {
              familyId,
              familyRevision: 1,
              itemId,
              itemRevision: 1,
              caseId,
              formLabel: 'A',
              equivalenceVersion: 'equiv.v1',
              noveltyPolicyVersion: 'novelty.v1',
              scoringSpecId,
              scoringSpecRevision: 1,
              scoringSpecDigest: DIGEST_64,
              promptDigest: DIGEST_64,
              supportManifestDigest: DIGEST_64,
              publicationValidationId: familyDoc.validationId!,
            },
          },
        })
        const lateOutcome = await seedScoredAssessment(ctx, target.scope, {
          label: `late-backfill-outcome-${i}`,
          sourceIndex: 4,
          grantedAtUtcMs: t2Later - HOUR_MS,
          acceptedAtUtcMs: t2Later,
          testOnly: true,
        })
        await ctx.db.patch(slot._id, {
          status: 'checked_pass',
          firstCheckOpportunityId: backfilledOppId,
          outcomeSubmissionId: lateOutcome.responseId,
          outcomeAttemptId: lateOutcome.attemptId,
          outcomeReasonCode: 'passed_assessment_v2',
          updatedAt: t2Later,
        })
      }
    })

    const afterCombo = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: f3b4GrantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(afterCombo).toEqual(beforeCombo)
  })
})

describe('Phase E8 Stage B hardening regressions (Findings 1-6)', () => {
  test('Stage B Finding 1 [P0]: pre-Independent failure still pins first-Independent audit slot and reports attemptsToAward=4, revocations=0, reattainments=0', async () => {
    vi.useFakeTimers()
    const cutoffUtcMs = BASE_NOW + 35 * DAY_MS
    vi.setSystemTime(cutoffUtcMs + HOUR_MS)
    enablePhaseEMasteryLadder()

    const t = convexTest(schema, modules)
    const ownerIds = Array.from({ length: 5 }, (_, i) => `https://learner.example|e8-stageb-p0-${i + 1}`)

    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i++) {
        const owner = ownerIds[i]!
        const scope = await seedLearnerScope(ctx, owner)

        // Attempt 1: PRE-Independent mastery failure -> increments proofSequenceEpoch from 0 to 1!
        const preFail = await seedScoredAssessment(ctx, scope, {
          label: `pre-fail-${i}`,
          sourceIndex: 0,
          grantedAtUtcMs: BASE_NOW,
          acceptedAtUtcMs: BASE_NOW + 10_000,
          scorePercent: 90,
          criterionResultsJson: FAIL_MISSED_ESSENTIAL_90_JSON,
        })
        const failRes = await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: owner,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: preFail.responseId,
          attemptId: preFail.attemptId,
          assessmentOpportunityId: preFail.opportunityId,
          caseId: preFail.caseId,
          acceptedAtUtcMs: BASE_NOW + 10_000,
          scoreCommittedAtUtcMs: preFail.scoreCommittedAt,
          passed: false,
          now: preFail.scoreCommittedAt,
        })
        expect(failRes.status === 'recorded' && failRes.evaluation.proofSequenceEpoch).toBe(1)

        // Now learner passes 3 unseen cases and attains Independent FOR THE FIRST TIME at proofSequenceEpoch === 1!
        const p1At = BASE_NOW + DAY_MS
        const p1 = await seedScoredAssessment(ctx, scope, {
          label: `p1-${i}`,
          sourceIndex: 1,
          grantedAtUtcMs: p1At,
          acceptedAtUtcMs: p1At + 10_000,
        })
        await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: owner,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: p1.responseId,
          attemptId: p1.attemptId,
          assessmentOpportunityId: p1.opportunityId,
          caseId: p1.caseId,
          acceptedAtUtcMs: p1At + 10_000,
          scoreCommittedAtUtcMs: p1.scoreCommittedAt,
          passed: true,
          now: p1.scoreCommittedAt,
        })

        const p2At = p1At + 2 * HOUR_MS
        const p2 = await seedScoredAssessment(ctx, scope, {
          label: `p2-${i}`,
          sourceIndex: 2,
          grantedAtUtcMs: p2At,
          acceptedAtUtcMs: p2At + 10_000,
        })
        await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: owner,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: p2.responseId,
          attemptId: p2.attemptId,
          assessmentOpportunityId: p2.opportunityId,
          caseId: p2.caseId,
          acceptedAtUtcMs: p2At + 10_000,
          scoreCommittedAtUtcMs: p2.scoreCommittedAt,
          passed: true,
          now: p2.scoreCommittedAt,
        })

        const p3Grant = p2At + 10_000 + DAY_MS + HOUR_MS
        const p3Accept = p3Grant + 10_000
        const p3 = await seedScoredAssessment(ctx, scope, {
          label: `p3-${i}`,
          sourceIndex: 3,
          grantedAtUtcMs: p3Grant,
          acceptedAtUtcMs: p3Accept,
          testOnly: true,
          basisAttemptId: p2.attemptId,
        })
        const attainedRes = await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: owner,
          learningVoidId: scope.learningVoidId,
          blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.objectiveId,
          submissionId: p3.responseId,
          attemptId: p3.attemptId,
          assessmentOpportunityId: p3.opportunityId,
          caseId: p3.caseId,
          acceptedAtUtcMs: p3Accept,
          scoreCommittedAtUtcMs: p3.scoreCommittedAt,
          passed: true,
          now: p3.scoreCommittedAt,
        })
        expect(attainedRes.status === 'recorded' && attainedRes.evaluation.rung).toBe('independent')
        expect(attainedRes.status === 'recorded' && attainedRes.evaluation.proofSequenceEpoch).toBe(1)

        // Verify audit slot was pinned for this epoch-1 first Independent claim!
        const slots = await ctx.db.query('learnMasteryLadderAuditSlots')
          .withIndex('by_userId', q => q.eq('userId', owner))
          .collect()
        expect(slots).toHaveLength(1)
        expect(slots[0]!.independentBasisAttemptIds).toEqual([p1.attemptId, p2.attemptId, p3.attemptId])

        // Also verify pinFirstIndependentAuditSlot succeeds when slot is removed on an epoch-1 first attainment
        if (i === 0) {
          await ctx.db.delete(slots[0]!._id)
          const manualPin = await pinFirstIndependentAuditSlot(ctx, {
            userId: owner,
            learningVoidId: scope.learningVoidId,
            blueprintRevisionId: scope.blueprintRevisionId,
            objectiveId: scope.objectiveId,
            now: p3.scoreCommittedAt + 1_000,
          })
          expect(manualPin.status).toBe('pinned')
        }

        // Complete the post-Independent delayed check inside [openAt, closeAt)
        const checkGrant = p3Accept + 8 * DAY_MS
        const checkAccept = checkGrant + 10_000
        const willFail = i === 0
        const check = await seedScoredAssessment(ctx, scope, {
          label: `delayed-${i}`,
          sourceIndex: 4,
          grantedAtUtcMs: checkGrant,
          acceptedAtUtcMs: checkAccept,
          testOnly: true,
          basisAttemptId: p3.attemptId,
          scorePercent: willFail ? 90 : 100,
          criterionResultsJson: willFail ? FAIL_MISSED_ESSENTIAL_90_JSON : PASSING_VERDICT_JSON,
        })
        await recordMasteryLadderEvent(ctx, {
          kind: 'mastery_attempt_committed',
          userId: owner,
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
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.stageb.p0.v1',
      grantVersion: 'grant.e8.stageb.p0.v1',
      cohortVersion: 'cohort.e8.stageb.p0.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.stageb.p0.v1',
      baselineSha: '1'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners: ownerIds,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const grantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.stageb.p0.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.stageb.p0.v1',
        grantVersion: 'grant.e8.stageb.p0.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: cutoffUtcMs + 30 * DAY_MS,
      }),
    )

    const res = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs,
    })
    expect(res.status).toBe('available')
    if (res.status !== 'available') throw new Error('Expected available')

    // All 5 learners' epoch-1 first-Independent slots are included in overall (1/5 failed)!
    expect(res.report.overall.suppressed).toBe(false)
    expect(res.report.overall.eligibleCount).toBe(5)
    expect(res.report.overall.checkedCount).toBe(5)
    expect(res.report.overall.observedFailures).toBe(1)
    expect(res.report.overall.observedRate).toBeCloseTo(0.2, 10)

    // Progression shows all 5 attained (0 attrition), attemptsToAward = 4 (1 pre-fail + 3 passes)!
    expect(res.report.progression.suppressed).toBe(false)
    expect(res.report.progression.attainedIndependentCount).toBe(5)
    expect(res.report.progression.attritionToAwardCount).toBe(0)
    expect(res.report.progression.attemptsToAward).toEqual({ count: 5, mean: 4, median: 4, p90: 4 })

    // Reattainments: only learner 0 had a post-Independent revocation (from the delayed fail), so reattainments has 1 learner (< 5 -> suppressed),
    // and NONE of the 4 passing learners' pre-Independent failures counted as revocations or reattainments!
    // Verify via a pure buildMasteryLadderReportV1 check with proofSequenceEpoch: 1 first_independent slots too:
    const pureEpoch1Report = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [1, 2, 3, 4, 5].map(i => makePureAuditSlot(i, {
        claimKind: 'first_independent',
        isFirstIndependentClaim: true,
        proofSequenceEpoch: 1,
        outcomeStatus: i === 1 ? 'failed' : 'passed',
      })),
    })
    expect(pureEpoch1Report.overall.eligibleCount).toBe(5)
    expect(pureEpoch1Report.overall.observedFailures).toBe(1)
    expect(pureEpoch1Report.reattainments.distinctLearners).toBe(0)
    expect(pureEpoch1Report.reattainments.revocationCount).toBe(0)
    expect(pureEpoch1Report.reattainments.reattainmentCount).toBe(0)
  })

  test('Stage B Finding 2 [P1]: enforces strict half-open [openAt, closeAt) boundary at exact t === plannedWindowCloseAtUtcMs', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // Linked delayed check accepted at exact plannedWindowCloseAtUtcMs MUST invalidate (delayed_check_outside_window)
    const userBoundary = 'https://learner.example|e8-stageb-f2-boundary'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userBoundary)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userBoundary))
        .unique())!

      const boundaryAccept = slot.plannedWindowCloseAtUtcMs
      const boundaryCheck = await seedScoredAssessment(ctx, scope, {
        label: 'exact-closeAt-check',
        sourceIndex: 3,
        grantedAtUtcMs: boundaryAccept - HOUR_MS,
        acceptedAtUtcMs: boundaryAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      await ctx.db.patch(slot._id, { firstCheckOpportunityId: boundaryCheck.opportunityId })

      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userBoundary,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: boundaryCheck.responseId,
        attemptId: boundaryCheck.attemptId,
        assessmentOpportunityId: boundaryCheck.opportunityId,
        caseId: boundaryCheck.caseId,
        acceptedAtUtcMs: boundaryAccept,
        scoreCommittedAtUtcMs: boundaryCheck.scoreCommittedAt,
        passed: true,
        now: boundaryCheck.scoreCommittedAt,
      })
      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('delayed_check_outside_window')
    })
  })

  test('Stage B Finding 3 [P1]: blocks cross-void case exposures and unvalidated branch-3 measurement items', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 3a. Cross-void case exposure blocks delayed check scoring in reconcileExistingAuditSlot
    const userCrossVoid = 'https://learner.example|e8-stageb-f3-crossvoid'
    await t.run(async (ctx) => {
      const scopeA = await seedLearnerScope(ctx, userCrossVoid)
      const scopeB = await seedLearnerScope(ctx, userCrossVoid)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scopeA)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userCrossVoid))
        .unique())!

      const checkGrant = firstInd.attainedAt + 8 * DAY_MS
      const checkAccept = checkGrant + 10_000
      const delayed = await seedScoredAssessment(ctx, scopeA, {
        label: 'cross-void-delayed',
        sourceIndex: 3,
        grantedAtUtcMs: checkGrant,
        acceptedAtUtcMs: checkAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      // Record a prior exposure for delayed.caseId in a DIFFERENT learningVoid (scopeB)!
      await ctx.db.insert('learnAssessmentExposures', {
        userId: userCrossVoid,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scopeB.learningVoidId,
        blueprintRevisionId: scopeB.blueprintRevisionId,
        objectiveId: scopeB.objectiveId,
        caseId: delayed.caseId,
        projectionDigest: DIGEST_64,
        purpose: 'practice',
        status: 'granted',
        serverTime: firstInd.attainedAt - HOUR_MS,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
        teachingExecutionRef: scopeB.ref,
        createdAt: firstInd.attainedAt - HOUR_MS,
      })

      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userCrossVoid,
        learningVoidId: scopeA.learningVoidId,
        blueprintRevisionId: scopeA.blueprintRevisionId,
        objectiveId: scopeA.objectiveId,
        submissionId: delayed.responseId,
        attemptId: delayed.attemptId,
        assessmentOpportunityId: delayed.opportunityId,
        caseId: delayed.caseId,
        acceptedAtUtcMs: checkAccept,
        scoreCommittedAtUtcMs: delayed.scoreCommittedAt,
        passed: true,
        now: delayed.scoreCommittedAt,
      })
      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('delayed_check_seen_case')
    })

    // 3b. Unvalidated branch-3 published measurement item is rejected -> missing_inventory!
    const userUnvalItem = 'https://learner.example|e8-stageb-f3-branch3'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userUnvalItem)
      const familyId = await seedEmptyMeasurementFamily(ctx, scope, 'fam-unval-item')
      const familyDoc = (await ctx.db.get(familyId))!
      // Insert an UNVALIDATED case (usageClass: 'unknown', no identityValidationId / artifactIdentityValidationId)
      const unvalidatedCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: userUnvalItem,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        caseKey: `case:${userUnvalItem}:unval-b3`,
        scenarioFingerprint: 'fp:b3:s',
        solutionFingerprint: 'fp:b3:sol',
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
        createdAt: BASE_NOW,
      })
      const genJobId = await ctx.db.insert('learnJobs', {
        userId: userUnvalItem,
        learningVoidId: scope.learningVoidId,
        type: 'generate_blueprint',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: `job:b3:${userUnvalItem}`,
        attempts: 1,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        userId: userUnvalItem,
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
        familyId,
        familyRevision: 1,
        itemKey: `item:b3:${userUnvalItem}`,
        revision: 1,
        caseId: unvalidatedCaseId,
        formLabel: 'A',
        reserve: false,
        prompt: 'Explain momentum',
        promptDigest: DIGEST_64,
        responseSpec: { kind: 'bounded_rubric', version: 'v1', maxCodeUnits: 12000 },
        scoringSpecRevision: 1,
        scoringSpecDigest: DIGEST_64,
        generatorVersion: 'gen.v1',
        generationJobId: genJobId,
        inputDigest: DIGEST_64,
        catalogRevision: 1,
        supportManifestDigest: DIGEST_64,
        publicationValidationId: familyDoc.validationId!,
        status: 'candidate',
      })
      const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
        userId: userUnvalItem,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        evidenceStatus: 'evidence_unavailable',
        itemId,
        revision: 1,
        digest: DIGEST_64,
        scoringBinding: {
          kind: 'model',
          configurationId: 'cfg.v1',
          configurationVersion: '1',
          configurationDigest: DIGEST_64,
          requestedModel: 'model.v1',
          routingMode: 'strict',
          endpoint: null,
          scorerVersion: 'scorer.v1',
          promptVersion: 'prompt.v1',
          responseSchemaVersion: 'schema.v1',
          parserVersion: 'parser.v1',
          guardVersion: 'guard.v1',
          thresholdVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1',
        },
      })
      await ctx.db.patch(itemId, { status: 'published', scoringSpecId })

      await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userUnvalItem))
        .unique())!
      // Only published item in family has an unvalidated case -> missing_inventory!
      expect(slot.status).toBe('missing_inventory')
      expect(slot.outcomeReasonCode).toBe('missing_inventory')
    })
  })

  test('Stage B Finding 4 [P1]: recordMasteryLadderAuditSlotOutcome requires eligible submission for passed/failed and post-cutoff unlinked transitions mask deterministically', async () => {
    vi.useFakeTimers()
    const t1Cutoff = BASE_NOW + 20 * DAY_MS
    const t2Later = BASE_NOW + 25 * DAY_MS
    vi.setSystemTime(t1Cutoff + HOUR_MS)
    enablePhaseEMasteryLadder()

    const t = convexTest(schema, modules)

    // 4a. Calling recordMasteryLadderAuditSlotOutcome('passed') without outcomeSubmissionId throws!
    const userDirect = 'https://learner.example|e8-stageb-f4-direct'
    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userDirect)
      await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userDirect))
        .unique())!
      await expect(
        recordMasteryLadderAuditSlotOutcome(ctx, {
          userId: userDirect,
          auditSlotId: slot._id,
          outcomeStatus: 'passed',
        }),
      ).rejects.toThrow('outcomeSubmissionId')
    })

    // 4b. Post-cutoff missing_inventory transition (updatedAt > cutoff && updatedAt > createdAt) masks back to pending
    //     so historical cutoffUtcMs report (including inventoryExhausted & digests) is byte-identical!
    const owners = Array.from({ length: 10 }, (_, i) => `https://learner.example|e8-stageb-f4-${i + 1}`)
    const unmaturedSlotIds: Id<'learnMasteryLadderAuditSlots'>[] = []
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i++) {
        const scope = await seedLearnerScope(ctx, owners[i]!)
        await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW })
      }
      for (let i = 5; i < 10; i++) {
        const scope = await seedLearnerScope(ctx, owners[i]!)
        await driveLearnerToFirstIndependent(ctx, scope, { startAt: BASE_NOW + 12 * DAY_MS })
        const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
          .withIndex('by_userId', q => q.eq('userId', owners[i]!))
          .unique())!
        unmaturedSlotIds.push(slot._id)
      }
    })

    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: VIEWER.tokenIdentifier,
      principalBindingVersion: 'binding.e8.stageb.f4.v1',
      grantVersion: 'grant.e8.stageb.f4.v1',
      cohortVersion: 'cohort.e8.stageb.f4.v1',
      epoch: PHASE_E_EPOCH.ref.epochId,
      protocolVersion: 'protocol.e8.stageb.f4.v1',
      baselineSha: '2'.repeat(40),
      frozenAt: BASE_NOW - DAY_MS,
      owners,
      replacementPolicy: { kind: 'secondary_only' },
    })
    const grantId = await t.run(ctx =>
      ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: VIEWER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW,
        cohortVersion: 'cohort.e8.stageb.f4.v1',
        epoch: PHASE_E_EPOCH.ref.epochId,
        principalBindingVersion: 'binding.e8.stageb.f4.v1',
        grantVersion: 'grant.e8.stageb.f4.v1',
        status: 'active',
        grantedAt: BASE_NOW - 1_000,
        expiresAt: t2Later + 30 * DAY_MS,
      }),
    )

    const beforePostCutoffMissing = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(beforePostCutoffMissing.status).toBe('available')

    // Transition the 5 unmatured slots to missing_inventory AFTER T1 (at T2 > T1, updatedAt > createdAt)
    vi.setSystemTime(t2Later + HOUR_MS)
    await t.run(async (ctx) => {
      for (let i = 0; i < unmaturedSlotIds.length; i++) {
        await recordMasteryLadderAuditSlotOutcome(ctx, {
          userId: owners[5 + i]!,
          auditSlotId: unmaturedSlotIds[i]!,
          outcomeStatus: 'missing_inventory',
          outcomeReasonCode: 'missing_inventory',
          now: t2Later,
        })
      }
    })

    const afterPostCutoffMissing = await t.withIdentity(VIEWER).query(api.learnV2MasteryLadderReports.getMasteryLadderReport, {
      viewerGrantId: grantId,
      cutoffUtcMs: t1Cutoff,
    })
    expect(afterPostCutoffMissing).toEqual(beforePostCutoffMissing)
  })

  test('Stage B Finding 5 [P2]: enforces complementary small-cell checks in progression.attemptsToAward and reattainments', async () => {
    const cutoffUtcMs = BASE_NOW + 45 * DAY_MS

    // 5a. progression.attemptsToAward: 5 attained learners WITH attemptsToAward + 2 attained learners with attemptsToAward === null (< 5) -> suppress attemptsToAward!
    const missingAttemptsReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [1, 2, 3, 4, 5, 6, 7].map(i => makePureAuditSlot(i, { outcomeStatus: 'passed' })),
      progressionRecords: [1, 2, 3, 4, 5, 6, 7].map(i => ({
        learnerKey: `learner-${i}`,
        capabilityKey: `cap-${i}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: BASE_NOW + DAY_MS,
        attemptsToAward: i <= 5 ? 3 : null,
        attainedIndependent: true,
        inventoryExhausted: false,
        revocationCount: 0,
        reattainmentCount: 0,
      })),
    })
    expect(missingAttemptsReport.progression.suppressed).toBe(false)
    expect(missingAttemptsReport.progression.attemptsToAward).toBeNull()
    expect(missingAttemptsReport.progression.reasonCodes).toContain(LEARN_REPORT_INSUFFICIENT_LEARNERS)

    // 5b. reattainments complementary set: 7 learners revoked (5 reattained, 2 revokedNotReattained < 5) -> suppress reattainments!
    const revokedNotReattainedReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [1, 2, 3, 4, 5, 6, 7].map(i => makePureAuditSlot(i, { outcomeStatus: 'failed' })),
      progressionRecords: [1, 2, 3, 4, 5, 6, 7].map(i => ({
        learnerKey: `learner-${i}`,
        capabilityKey: `cap-${i}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: BASE_NOW + DAY_MS,
        attemptsToAward: 3,
        attainedIndependent: true,
        inventoryExhausted: false,
        revocationCount: 1,
        reattainmentCount: i <= 5 ? 1 : 0,
      })),
    })
    expect(revokedNotReattainedReport.reattainments.suppressed).toBe(true)
    expect(revokedNotReattainedReport.reattainments.reasonCodes).toEqual([LEARN_REPORT_INSUFFICIENT_LEARNERS])

    // 5c. reattainments complementary set: 5 learners revoked & reattained + 2 unaffected learners (< 5) -> suppress reattainments!
    const smallUnaffectedReport = await buildMasteryLadderReportV1({
      epochId: PHASE_E_EPOCH.ref.epochId,
      cutoffUtcMs,
      auditSlots: [1, 2, 3, 4, 5, 6, 7].map(i => makePureAuditSlot(i, { outcomeStatus: i <= 5 ? 'failed' : 'passed' })),
      progressionRecords: [1, 2, 3, 4, 5, 6, 7].map(i => ({
        learnerKey: `learner-${i}`,
        capabilityKey: `cap-${i}`,
        epochId: PHASE_E_EPOCH.ref.epochId,
        startedAtUtcMs: BASE_NOW,
        firstIndependentAttainedAtUtcMs: BASE_NOW + DAY_MS,
        attemptsToAward: 3,
        attainedIndependent: true,
        inventoryExhausted: false,
        revocationCount: i <= 5 ? 1 : 0,
        reattainmentCount: i <= 5 ? 1 : 0,
      })),
    })
    expect(smallUnaffectedReport.reattainments.suppressed).toBe(true)
    expect(smallUnaffectedReport.reattainments.reasonCodes).toEqual([LEARN_REPORT_INSUFFICIENT_LEARNERS])
  })

  test('Stage B Finding 6 [P2]: invalidates delayed audit check with teaching_gap_not_met when 24h post-teaching/help gap is violated', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)
    const userGap = 'https://learner.example|e8-stageb-f6-gap'

    await t.run(async (ctx) => {
      const scope = await seedLearnerScope(ctx, userGap)
      const firstInd = await driveLearnerToFirstIndependent(ctx, scope)
      const slot = (await ctx.db.query('learnMasteryLadderAuditSlots')
        .withIndex('by_userId', q => q.eq('userId', userGap))
        .unique())!

      const checkGrant = firstInd.attainedAt + 8 * DAY_MS
      const checkAccept = checkGrant + 10_000
      // Insert substantive teaching exposure 2 hours before the delayed check (< 24h teaching gap!)
      await ctx.db.insert('learnAssessmentExposures', {
        userId: userGap,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        projectionDigest: DIGEST_64,
        purpose: 'teaching',
        status: 'granted',
        serverTime: checkGrant - 2 * HOUR_MS,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
        teachingExecutionRef: scope.ref,
        createdAt: checkGrant - 2 * HOUR_MS,
      })

      const delayed = await seedScoredAssessment(ctx, scope, {
        label: 'delayed-violated-teaching-gap',
        sourceIndex: 3,
        grantedAtUtcMs: checkGrant,
        acceptedAtUtcMs: checkAccept,
        testOnly: true,
        basisAttemptId: firstInd.p3.attemptId,
      })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: userGap,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        submissionId: delayed.responseId,
        attemptId: delayed.attemptId,
        assessmentOpportunityId: delayed.opportunityId,
        caseId: delayed.caseId,
        acceptedAtUtcMs: checkAccept,
        scoreCommittedAtUtcMs: delayed.scoreCommittedAt,
        passed: true,
        now: delayed.scoreCommittedAt,
      })

      const updated = await ctx.db.get(slot._id)
      expect(updated?.status).toBe('invalidated')
      expect(updated?.outcomeReasonCode).toBe('teaching_gap_not_met')
    })
  })
})
