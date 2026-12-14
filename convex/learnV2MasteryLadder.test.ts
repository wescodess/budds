/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_PHASE_E_POLICY_VERSIONS,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import type { LearnV2AssessmentContractV2 } from '../shared/learn-v2-blueprint'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_ASSISTANCE_POLICY_VERSION,
  LEARN_V2_RESPONSE_CONTEXT_VERSION,
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  LEARN_V2_VALIDITY_POLICY_VERSION,
} from '../shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import {
  dispatchPhaseEAssessmentAcceptancePostCommit,
  dispatchPhaseEMasteryAttemptPostCommit,
  dispatchPhaseEPostCommit,
  dispatchPhaseEPracticeActivityPostCommit,
} from './lib/learnPhaseEPostCommit'
import {
  evaluatePhaseEMasteryLadderDeliveryGate,
  getMasteryLadderStateForScope,
  invalidateMasteryLadderEvidence,
  recomputeMasteryLadderRecord,
  recordMasteryLadderEvent,
} from './lib/learnV2MasteryLadder'
import {
  evaluateSessionAdmissionForOwner,
  isAdmittedSessionContinuationValid,
  readSessionPrerequisiteReadiness,
} from './lib/learnV2PrerequisiteReadiness'
import { grantLearnAssessmentDeliveryForOwner } from './lib/learnV2AssessmentDelivery'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import {
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION, type StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'
import { createInternalTeachingContinuationGuard } from './lib/learnV2TeachingSlice4Guards'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

const modules = import.meta.glob('./**/*.ts')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const BASE_NOW = Date.UTC(2027, 4, 1, 12, 0, 0)
const USER_ID = 'https://auth.example.com|e7-ladder-owner'

const flags = vi.hoisted(() => ({
  hasPhaseE: false,
  masteryLadder: false,
  responses: false,
  epochs: new Map<string, LearnTeachingEpoch>(),
  actualHasPhaseE: false,
  actualMasteryLadder: false,
  actualPhaseEAdmission: false as boolean | undefined,
}))

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get enrollment() { return flags.responses },
      get delivery() { return flags.responses },
      get responses() { return flags.responses },
      get scoring() { return flags.responses },
      get reports() { return flags.responses },
      get todayCanvasChecks() { return flags.responses },
    },
  }
})

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  flags.actualHasPhaseE = actual.HAS_PHASE_E_CAPABILITIES
  flags.actualMasteryLadder = actual.LEARN_PHASE_E_CAPABILITIES.masteryLadder
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return flags.hasPhaseE
    },
    LEARN_PHASE_E_CAPABILITIES: {
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      conceptIdentity: false,
      fsrsReviewClock: false,
      get masteryLadder() { return flags.masteryLadder },
      learnerModel: false,
      learnerBriefModelContext: false,
      proofOfLearningUi: false,
    },
  }
})

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    HAS_PHASE_G_CAPABILITIES: false,
    LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(
      Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false]),
    ),
  }
})

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  flags.actualPhaseEAdmission = actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseEAdmission
  return {
    ...actual,
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      ...actual.LEARN_TEACHING_ADMISSION_CONTROLS,
      get phaseEAdmission() { return flags.hasPhaseE && flags.masteryLadder },
    },
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) => {
      const mocked = flags.epochs.get(`${epochId}:${digest}`)
      if (mocked) return mocked
      return actual.getFrozenLearnTeachingEpoch(epochId, digest)
    },
  }
})

function buildApprovedEpoch(epochId: string, withPhaseE: boolean): {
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
    ...(withPhaseE
      ? {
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
        }
      : {}),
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

const PHASE_E_EPOCH = buildApprovedEpoch('phase-e-ladder-epoch.v1', true)
const PHASE_D_EPOCH = buildApprovedEpoch('phase-d-only-epoch.v1', false)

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

const DIGEST_64 = 'a'.repeat(64)

function enablePhaseEMasteryLadder() {
  flags.hasPhaseE = true
  flags.masteryLadder = true
  flags.epochs.set(`${PHASE_E_EPOCH.ref.epochId}:${PHASE_E_EPOCH.ref.digest}`, PHASE_E_EPOCH.epoch)
  flags.epochs.set(`${PHASE_D_EPOCH.ref.epochId}:${PHASE_D_EPOCH.ref.digest}`, PHASE_D_EPOCH.epoch)
}

const previousLearnV2Enabled = process.env.LEARN_V2_ENABLED

function disablePhaseEMasteryLadder() {
  flags.hasPhaseE = false
  flags.masteryLadder = false
  flags.responses = false
  flags.epochs.clear()
  if (previousLearnV2Enabled === undefined) delete process.env.LEARN_V2_ENABLED
  else process.env.LEARN_V2_ENABLED = previousLearnV2Enabled
}

afterEach(() => {
  disablePhaseEMasteryLadder()
})

type SeededScope = {
  ownerDocId: Id<'users'>
  folderId: Id<'folders'>
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  prereqObjectiveId: Id<'learnObjectives'>
  dependentObjectiveId: Id<'learnObjectives'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  dependentSessionId: Id<'studySessions'>
  dependentContentId: Id<'sessionContent'>
  sourceIdentityId: Id<'learnSourceIdentities'>
  sourceSnapshotIds: Id<'learnSourceSnapshots'>[]
  sourceExcerptIds: Id<'learnSourceExcerpts'>[]
  ref?: StoredLearnTeachingExecutionRef
}

async function seedScope(
  ctx: MutationCtx,
  opts: { ref?: StoredLearnTeachingExecutionRef, sourceCount?: number } = {},
): Promise<SeededScope> {
  const refPatch = opts.ref ? { teachingExecutionRef: opts.ref } : {}
  const ownerDocId = await ctx.db.insert('users', {
    tokenIdentifier: USER_ID,
    name: 'E7 Learner',
    email: 'e7@example.com',
  })
  const folderId = await ctx.db.insert('folders', {
    userId: USER_ID,
    name: 'Physics',
    documentCount: 0,
  })
  const learningVoidId = await ctx.db.insert('learningVoids', {
    userId: USER_ID,
    folderId,
    title: 'Momentum & Impulse',
    status: 'active',
    revision: 1,
    ...refPatch,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
  })
  const blueprintId = await ctx.db.insert('learnBlueprints', {
    userId: USER_ID,
    learningVoidId,
    revision: 1,
    createdAt: BASE_NOW,
  })
  const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
    userId: USER_ID,
    blueprintId,
    learningVoidId,
    revision: 1,
    recordRevision: 1,
    status: 'accepted',
    ...refPatch,
    createdAt: BASE_NOW,
    updatedAt: BASE_NOW,
  })
  await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

  const prereqObjectiveId = await ctx.db.insert('learnObjectives', {
    userId: USER_ID,
    blueprintRevisionId,
    order: 0,
    title: 'Conservation of Linear Momentum',
    capability: 'Apply conservation of linear momentum to isolated collisions',
    estimatedMinutes: 30,
    depth: 'working',
    coverage: 'strong',
    assessmentContract: CONTRACT_V2,
  })
  const dependentObjectiveId = await ctx.db.insert('learnObjectives', {
    userId: USER_ID,
    blueprintRevisionId,
    order: 1,
    title: 'Elastic & Inelastic Collision Energy',
    capability: 'Distinguish kinetic energy conservation across collision types',
    estimatedMinutes: 30,
    depth: 'working',
    coverage: 'strong',
    assessmentContract: CONTRACT_V2,
  })
  await ctx.db.insert('learnObjectivePrerequisites', {
    userId: USER_ID,
    blueprintRevisionId,
    objectiveId: dependentObjectiveId,
    prerequisiteObjectiveId: prereqObjectiveId,
  })

  const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
    userId: USER_ID,
    learningVoidId,
    origin: 'user_url',
    externalKey: 'doc:physics-ch7',
    canonicalUrl: 'https://physics.example.invalid/ch7',
    title: 'Classical Mechanics Ch. 7',
  })

  const sourceCount = opts.sourceCount ?? 6
  const sourceSnapshotIds: Id<'learnSourceSnapshots'>[] = []
  const sourceExcerptIds: Id<'learnSourceExcerpts'>[] = []
  for (let i = 0; i < sourceCount; i++) {
    const snapId = await ctx.db.insert('learnSourceSnapshots', {
      userId: USER_ID,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: i + 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      privateLocator: 'https://physics.example.invalid/ch7',
      contentHash: DIGEST_64,
      sourceRevision: `rev-${i + 1}`,
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: BASE_NOW,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: USER_ID,
      sourceSnapshotId: snapId,
      locator: `sec-${i + 1}`,
      excerpt: `Momentum in an isolated system is conserved (excerpt ${i + 1}).`,
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: USER_ID,
      objectiveId: prereqObjectiveId,
      sourceSnapshotId: snapId,
      coverage: 'strong',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: USER_ID,
      objectiveId: dependentObjectiveId,
      sourceSnapshotId: snapId,
      coverage: 'strong',
    })
    sourceSnapshotIds.push(snapId)
    sourceExcerptIds.push(excerptId)
  }

  const studyPlanId = await ctx.db.insert('studyPlans', {
    userId: USER_ID,
    learningVoidId,
    revision: 1,
    ...refPatch,
    createdAt: BASE_NOW,
  })
  const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
    userId: USER_ID,
    learningVoidId,
    studyPlanId,
    blueprintRevisionId,
    blueprintRecordRevision: 1,
    revision: 1,
    recordRevision: 1,
    status: 'accepted',
    timezone: 'UTC',
    ...refPatch,
    createdAt: BASE_NOW,
  })
  await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

  const dependentSessionId = await ctx.db.insert('studySessions', {
    userId: USER_ID,
    studyPlanRevisionId,
    primaryObjectiveId: dependentObjectiveId,
    scheduledStartAt: BASE_NOW + 100 * DAY_MS,
    scheduledEndAt: BASE_NOW + 100 * DAY_MS + 30 * 60_000,
    status: 'planned',
    revision: 1,
    placementKind: 'learning',
    timezone: 'UTC',
    ...refPatch,
  })
  const dependentContentId = await ctx.db.insert('sessionContent', {
    userId: USER_ID,
    studyPlanRevisionId,
    blueprintRevisionId,
    objectiveId: dependentObjectiveId,
    studySessionId: dependentSessionId,
    revision: 1,
    status: 'published',
    contentVersion: 'learn-v2.session-content.v1',
    assessmentRubricSnapshot: JSON.stringify(CONTRACT_V2),
    ...refPatch,
    createdAt: BASE_NOW,
  })
  const depClaimId = await ctx.db.insert('sessionContentClaims', {
    userId: USER_ID,
    sessionContentId: dependentContentId,
    order: 0,
    claim: 'Elastic collisions conserve kinetic energy.',
  })
  await ctx.db.insert('learnClaimSupports', {
    userId: USER_ID,
    sessionContentClaimId: depClaimId,
    sourceSnapshotId: sourceSnapshotIds[0]!,
    sourceExcerptId: sourceExcerptIds[0]!,
    entailment: 'entailed',
    conflictStatus: 'clear',
    evidenceStatus: 'evidence_available',
    verifierVersion: 'verifier.v1',
    confidence: 0.95,
  })

  await ctx.db.insert('learnAssessmentCatalogs', {
    userId: USER_ID,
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
    ownerDocId,
    folderId,
    learningVoidId,
    blueprintRevisionId,
    prereqObjectiveId,
    dependentObjectiveId,
    studyPlanId,
    studyPlanRevisionId,
    dependentSessionId,
    dependentContentId,
    sourceIdentityId,
    sourceSnapshotIds,
    sourceExcerptIds,
    ref: opts.ref,
  }
}

async function insertValidatedCase(
  ctx: MutationCtx,
  scope: SeededScope,
  label: string,
  createdAt: number,
  validated = true,
): Promise<Id<'learnAssessmentCases'>> {
  const caseId = await ctx.db.insert('learnAssessmentCases', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    caseKey: `case:${label}`,
    scenarioFingerprint: `fp:scenario:${label}`,
    solutionFingerprint: `fp:solution:${label}`,
    identityPolicyVersion: 'learn-v2.case-identity.v1',
    usageClass: 'unknown',
    createdAt,
  })
  if (!validated) return caseId
  const valId = await ctx.db.insert('learnMeasurementValidations', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.prereqObjectiveId,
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
    scoreCommittedAtUtcMs?: number
    testOnly?: boolean
    scorePercent?: number
    criterionResultsJson?: string
    route?: 'today' | 'canvas'
    reuseCaseId?: Id<'learnAssessmentCases'>
    assistanceState?: 'unassisted' | 'assisted' | 'unknown'
    basisAttemptId?: Id<'masteryAttempts'>
  },
) {
  const refPatch = scope.ref ? { teachingExecutionRef: scope.ref } : {}
  const snapId = scope.sourceSnapshotIds[params.sourceIndex]!
  const excerptId = scope.sourceExcerptIds[params.sourceIndex]!
  const scorePercent = params.scorePercent ?? 100
  const criterionResultsJson = params.criterionResultsJson ?? PASSING_VERDICT_JSON
  const scoreCommittedAt = params.scoreCommittedAtUtcMs ?? params.acceptedAtUtcMs + 1_000
  const assistanceState = params.assistanceState ?? 'unassisted'

  const sessionId = await ctx.db.insert('studySessions', {
    userId: USER_ID,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    primaryObjectiveId: scope.prereqObjectiveId,
    scheduledStartAt: params.grantedAtUtcMs,
    scheduledEndAt: params.grantedAtUtcMs + 30 * 60_000,
    status: 'completed',
    revision: 1,
    placementKind: params.testOnly ? 'retained_review' : 'learning',
    timezone: 'UTC',
    ...refPatch,
  })
  const contentId = await ctx.db.insert('sessionContent', {
    userId: USER_ID,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.prereqObjectiveId,
    studySessionId: sessionId,
    revision: 1,
    status: 'published',
    contentVersion: 'learn-v2.session-content.v1',
    assessmentRubricSnapshot: JSON.stringify(CONTRACT_V2),
    ...refPatch,
    createdAt: params.grantedAtUtcMs,
  })
  const promptContent = `Independent application prompt for ${params.label}: compute final velocity and explain momentum conservation.`
  const promptDigest = await privacyDigest(promptContent)
  await ctx.db.insert('sessionContentBlocks', {
    userId: USER_ID,
    sessionContentId: contentId,
    order: 0,
    kind: params.testOnly ? 'transfer_challenge' : 'independent_application',
    content: promptContent,
  })
  const claimId = await ctx.db.insert('sessionContentClaims', {
    userId: USER_ID,
    sessionContentId: contentId,
    order: 0,
    claim: `Momentum claim for ${params.label}`,
  })
  const supportId = await ctx.db.insert('learnClaimSupports', {
    userId: USER_ID,
    sessionContentClaimId: claimId,
    sourceSnapshotId: snapId,
    sourceExcerptId: excerptId,
    entailment: 'entailed',
    conflictStatus: 'clear',
    evidenceStatus: 'evidence_available',
    verifierVersion: 'verifier.v1',
    confidence: 0.96,
  })
  const supportRow = (await ctx.db.get(supportId))!
  const supportManifestDigest = await privacyDigest([supportRow])
  const rubricDigest = await privacyDigest(CONTRACT_V2)

  const caseId = params.reuseCaseId ?? await insertValidatedCase(ctx, scope, params.label, params.grantedAtUtcMs, true)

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
    promptDigest,
    rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    rubricDigest,
    supportManifestDigest,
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
  }

  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    evidenceStatus: 'available',
    scopeKind: 'v2',
    delayedCheckId: `dc:${params.label}`,
    originalSlot: true,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.prereqObjectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: rubricDigest,
    depth: 'working',
    contextPins,
    purpose,
    phase: 'scored_pass',
    revision: 2,
    checkSequence: 1,
    openAt: params.grantedAtUtcMs - HOUR_MS,
    closeAt: params.grantedAtUtcMs + DAY_MS,
    operationalEligibility: 'eligible',
    eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
    assessmentPins,
    scoringBinding,
    ...refPatch,
    createdAt: params.grantedAtUtcMs,
  })

  const grantId = await ctx.db.insert('learnAssessmentExposures', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.prereqObjectiveId,
    assessmentOpportunityId: opportunityId,
    studySessionId: sessionId,
    caseId,
    projectionDigest: promptDigest,
    purpose: params.testOnly ? 'retained_check' : 'practice',
    status: 'granted',
    serverTime: params.grantedAtUtcMs,
    deliveryReceiptHash: DIGEST_64,
    policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
    provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
    ...refPatch,
    createdAt: params.grantedAtUtcMs,
  })

  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    learningVoidId: scope.learningVoidId,
    idempotencyKeyHash: `hash:${params.label}`,
    requestDigest: DIGEST_64,
    commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    target: { assessmentOpportunityId: opportunityId },
    result: { kind: 'rejected', reasonCode: 'unavailable' },
    expiresAt: params.acceptedAtUtcMs + DAY_MS,
    ...refPatch,
    createdAt: params.acceptedAtUtcMs,
  })

  const assistanceSnapshot = {
    policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION,
    state: assistanceState,
    assistanceRevision: 0,
    substantiveHintUsedAt: assistanceState === 'assisted' ? params.acceptedAtUtcMs - 1_000 : null,
    answerRevealedAt: null,
    priorExposure: 'unknown' as const,
    outsideHelp: 'unknown' as const,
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

  const submissionId = await ctx.db.insert('learnResponses', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    evidenceStatus: 'available',
    scopeKind: 'v2',
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.prereqObjectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    assessmentContractDigest: rubricDigest,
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
    ...refPatch,
    createdAt: params.acceptedAtUtcMs,
  })
  await ctx.db.patch(receiptId, {
    result: { kind: 'accepted', submissionId, acceptedAt: params.acceptedAtUtcMs },
    expiresAt: undefined,
  })
  await ctx.db.insert('learnResponseEvidenceLinks', {
    userId: USER_ID,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    evidenceStatus: 'available',
    submissionId,
    learningVoidId: scope.learningVoidId,
    aggregate: { learningVoidId: scope.learningVoidId },
    dependency: {
      kind: 'snapshot',
      sourceSnapshotId: snapId,
      sourceSnapshotRevision: params.sourceIndex + 1,
      sourceRecordRevision: 1,
      supportManifestDigest,
    },
    createdAt: params.acceptedAtUtcMs,
  })

  const attemptId = await ctx.db.insert('masteryAttempts', {
    userId: USER_ID,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.prereqObjectiveId,
    studySessionId: sessionId,
    sessionContentId: contentId,
    studyPlanRevisionId: scope.studyPlanRevisionId,
    kind: params.testOnly ? 'retained_transfer' : 'independent_application',
    attemptedAt: params.acceptedAtUtcMs,
    acceptedAt: params.acceptedAtUtcMs,
    scoreCommittedAt: scoreCommittedAt,
    idempotencyKey: `submission:${String(submissionId)}`,
    requestFingerprint: DIGEST_64,
    serverScorePercent: scorePercent,
    submissionId,
    assessmentOpportunityId: opportunityId,
    scoringBinding,
    assessmentPins,
    assistanceSnapshot,
    validitySnapshot,
    usedHint: assistanceState === 'assisted',
    usedReveal: false,
    rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    rubricSnapshot: JSON.stringify(CONTRACT_V2),
    scorerVersion: 'learn-v2.det-scorer.v1',
    criterionResultsJson,
    misconceptionTagsJson: '[]',
    sourceSnapshotIdsJson: JSON.stringify([String(snapId)]),
    masteryStateBefore: 'unseen',
    masteryStateAfter: scorePercent >= 80 ? 'independent' : 'needs_review',
    masteryRecordRevision: 1,
    result: scorePercent >= 80 ? 'independent' : 'needs_review',
    ...refPatch,
  })
  await ctx.db.patch(opportunityId, {
    deliveryGrantId: grantId,
    submissionId,
    authoritativeAttemptId: attemptId,
  })

  return {
    sessionId,
    contentId,
    caseId,
    opportunityId,
    grantId,
    submissionId,
    attemptId,
    sourceSnapshotId: snapId,
    sourceExcerptId: excerptId,
  }
}

describe('Convex Mastery Ladder transactional engine & gates (#476, #782)', () => {
  test('enforces #642 flag-off rollback parity with zero DB reads and zero DB writes when Phase E flags are off (while shipped M1 defaults are ON)', async () => {
    expect(flags.actualHasPhaseE).toBe(true)
    expect(flags.actualMasteryLadder).toBe(true)
    expect(flags.actualPhaseEAdmission).toBe(true)

    const throwingDb = new Proxy({}, {
      get(_target, prop) {
        throw new Error(`Flag-off parity violation: touched ctx.db.${String(prop)}`)
      },
    }) as unknown as MutationCtx['db']
    const throwingScheduler = new Proxy({}, {
      get(_target, prop) {
        throw new Error(`Flag-off parity violation: touched ctx.scheduler.${String(prop)}`)
      },
    }) as unknown as MutationCtx['scheduler']

    const ctx = { db: throwingDb, scheduler: throwingScheduler }

    expect(await getMasteryLadderStateForScope(
      ctx,
      USER_ID,
      'bp_1' as Id<'learnBlueprintRevisions'>,
      'obj_1' as Id<'learnObjectives'>,
    )).toEqual({ status: 'disabled', record: null, scopeKey: null })

    expect(await recordMasteryLadderEvent(ctx, {
      kind: 'mastery_attempt_committed',
      userId: USER_ID,
      learningVoidId: 'void_1' as Id<'learningVoids'>,
      blueprintRevisionId: 'bp_1' as Id<'learnBlueprintRevisions'>,
      objectiveId: 'obj_1' as Id<'learnObjectives'>,
      attemptId: 'att_1' as Id<'masteryAttempts'>,
      acceptedAtUtcMs: BASE_NOW,
      scoreCommittedAtUtcMs: BASE_NOW,
      passed: true,
    })).toEqual({ status: 'disabled', updated: false })

    expect(await recomputeMasteryLadderRecord(ctx, {
      userId: USER_ID,
      learningVoidId: 'void_1' as Id<'learningVoids'>,
      blueprintRevisionId: 'bp_1' as Id<'learnBlueprintRevisions'>,
      objectiveId: 'obj_1' as Id<'learnObjectives'>,
    })).toEqual({ status: 'disabled', updated: false })

    expect(await invalidateMasteryLadderEvidence(ctx, {
      userId: USER_ID,
      target: { kind: 'source_snapshot', sourceSnapshotId: 'snap_1' as Id<'learnSourceSnapshots'> },
      reason: 'source_purged',
    })).toEqual({ status: 'disabled', invalidatedDependencyCount: 0, recomputedRecordIds: [], hasMore: false })

    expect(await dispatchPhaseEPostCommit(ctx, {
      kind: 'mastery_attempt_committed',
      userId: USER_ID,
      learningVoidId: 'void_1' as Id<'learningVoids'>,
      blueprintRevisionId: 'bp_1' as Id<'learnBlueprintRevisions'>,
      objectiveId: 'obj_1' as Id<'learnObjectives'>,
      attemptId: 'att_1' as Id<'masteryAttempts'>,
      acceptedAtUtcMs: BASE_NOW,
      scoreCommittedAtUtcMs: BASE_NOW,
      passed: true,
    })).toEqual({ status: 'disabled', dispatched: false })
  })

  test('isolates Phase C and Phase D epochs while admitting approved Phase E treatment epochs and setting hasMasteryLadderRecords flags', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    // 1. Phase C (unstamped) scope -> inactive_epoch, 0 ladder writes, flags remain unset
    await t.run(async (ctx) => {
      const phaseC = await seedScope(ctx, { sourceCount: 1 })
      const attempt = await seedScoredAssessment(ctx, phaseC, {
        label: 'phase-c-1',
        sourceIndex: 0,
        grantedAtUtcMs: BASE_NOW,
        acceptedAtUtcMs: BASE_NOW,
      })
      const res = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: phaseC.learningVoidId,
        blueprintRevisionId: phaseC.blueprintRevisionId,
        objectiveId: phaseC.prereqObjectiveId,
        submissionId: attempt.submissionId,
        attemptId: attempt.attemptId,
        assessmentOpportunityId: attempt.opportunityId,
        caseId: attempt.caseId,
        acceptedAtUtcMs: BASE_NOW,
        scoreCommittedAtUtcMs: BASE_NOW + 1_000,
        passed: true,
      })
      expect(res).toEqual({ status: 'inactive_epoch', updated: false })
      const voidRow = await ctx.db.get(phaseC.learningVoidId)
      const ownerRow = await ctx.db.get(phaseC.ownerDocId)
      const snapRow = await ctx.db.get(attempt.sourceSnapshotId)
      const excerptRow = await ctx.db.get(attempt.sourceExcerptId)
      const responseRow = await ctx.db.get(attempt.submissionId)
      expect(voidRow?.hasMasteryLadderRecords).toBeUndefined()
      expect(ownerRow?.hasMasteryLadderRecords).toBeUndefined()
      expect(snapRow?.hasPhaseEDependencies).toBeUndefined()
      expect(excerptRow?.hasPhaseEDependencies).toBeUndefined()
      expect(responseRow?.hasPhaseEDependencies).toBeUndefined()
      expect(await ctx.db.query('learnMasteryLadderRecords').collect()).toHaveLength(0)
    })

    // 2. Phase D treatment epoch (no phaseEPolicies) -> inactive_epoch, 0 ladder writes
    const t2 = convexTest(schema, modules)
    await t2.run(async (ctx) => {
      const phaseD = await seedScope(ctx, { ref: PHASE_D_EPOCH.ref, sourceCount: 1 })
      const attempt = await seedScoredAssessment(ctx, phaseD, {
        label: 'phase-d-1',
        sourceIndex: 0,
        grantedAtUtcMs: BASE_NOW,
        acceptedAtUtcMs: BASE_NOW,
      })
      const res = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: phaseD.learningVoidId,
        blueprintRevisionId: phaseD.blueprintRevisionId,
        objectiveId: phaseD.prereqObjectiveId,
        submissionId: attempt.submissionId,
        attemptId: attempt.attemptId,
        assessmentOpportunityId: attempt.opportunityId,
        caseId: attempt.caseId,
        acceptedAtUtcMs: BASE_NOW,
        scoreCommittedAtUtcMs: BASE_NOW + 1_000,
        passed: true,
      })
      expect(res).toEqual({ status: 'inactive_epoch', updated: false })
      expect(await ctx.db.query('learnMasteryLadderRecords').collect()).toHaveLength(0)
    })

    // 3. Approved Phase E treatment epoch -> records ladder state & sets both hasMasteryLadderRecords flags
    const t3 = convexTest(schema, modules)
    await t3.run(async (ctx) => {
      const phaseE = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 1 })
      const attempt = await seedScoredAssessment(ctx, phaseE, {
        label: 'phase-e-1',
        sourceIndex: 0,
        grantedAtUtcMs: BASE_NOW,
        acceptedAtUtcMs: BASE_NOW,
      })
      const dispatched = await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_ID,
        learningVoidId: phaseE.learningVoidId,
        blueprintRevisionId: phaseE.blueprintRevisionId,
        objectiveId: phaseE.prereqObjectiveId,
        submissionId: attempt.submissionId,
        attemptId: attempt.attemptId,
        assessmentOpportunityId: attempt.opportunityId,
        caseId: attempt.caseId,
        acceptedAtUtcMs: BASE_NOW,
        scoreCommittedAtUtcMs: BASE_NOW + 1_000,
        passed: true,
      })
      expect(dispatched).toEqual({ status: 'dispatched', dispatched: true })

      const state = await getMasteryLadderStateForScope(ctx, USER_ID, phaseE.blueprintRevisionId, phaseE.prereqObjectiveId)
      expect(state.status).toBe('ok')
      expect(state.record?.rung).toBe('practising')
      expect(state.record?.liveReadiness).toBe(false)
      expect(state.record?.independentBasis).toHaveLength(1)
      expect(state.record?.thresholdPolicyVersion).toBe(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION)
      expect(state.record?.transitionPolicyVersion).toBe(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION)

      const voidRow = await ctx.db.get(phaseE.learningVoidId)
      const ownerRow = await ctx.db.get(phaseE.ownerDocId)
      const snapRow = await ctx.db.get(attempt.sourceSnapshotId)
      const excerptRow = await ctx.db.get(attempt.sourceExcerptId)
      const responseRow = await ctx.db.get(attempt.submissionId)
      expect(voidRow?.hasMasteryLadderRecords).toBe(true)
      expect(ownerRow?.hasMasteryLadderRecords).toBe(true)
      expect(snapRow?.hasPhaseEDependencies).toBe(true)
      expect(excerptRow?.hasPhaseEDependencies).toBe(true)
      expect(responseRow?.hasPhaseEDependencies).toBe(true)
    })
  })

  test('progresses full ladder to Retained, preserves raw-body purge, and atomically recomputes on reverse dependency invalidation', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const scope = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 6 })
      const tP1 = BASE_NOW
      const tP2 = BASE_NOW + HOUR_MS
      const tP3 = tP2 + 24 * HOUR_MS
      const tR1 = tP3 + 7 * DAY_MS
      const tR2 = tR1 + 7 * DAY_MS
      const tR3 = tR1 + 30 * DAY_MS

      // Record out-of-order score commits: Pass 2 commits before Pass 1!
      const p1 = await seedScoredAssessment(ctx, scope, {
        label: 'ind-1', sourceIndex: 0, grantedAtUtcMs: tP1, acceptedAtUtcMs: tP1, scoreCommittedAtUtcMs: tP2 + 5_000,
      })
      const p2 = await seedScoredAssessment(ctx, scope, {
        label: 'ind-2', sourceIndex: 1, grantedAtUtcMs: tP2, acceptedAtUtcMs: tP2, scoreCommittedAtUtcMs: tP2 + 1_000,
      })

      await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId, submissionId: p2.submissionId, attemptId: p2.attemptId,
        assessmentOpportunityId: p2.opportunityId, caseId: p2.caseId,
        acceptedAtUtcMs: tP2, scoreCommittedAtUtcMs: tP2 + 1_000, passed: true,
      })
      await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId, submissionId: p1.submissionId, attemptId: p1.attemptId,
        assessmentOpportunityId: p1.opportunityId, caseId: p1.caseId,
        acceptedAtUtcMs: tP1, scoreCommittedAtUtcMs: tP2 + 5_000, passed: true,
      })

      const p3 = await seedScoredAssessment(ctx, scope, {
        label: 'ind-3', sourceIndex: 2, grantedAtUtcMs: tP3, acceptedAtUtcMs: tP3, testOnly: true, basisAttemptId: p2.attemptId,
      })
      await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId, submissionId: p3.submissionId, attemptId: p3.attemptId,
        assessmentOpportunityId: p3.opportunityId, caseId: p3.caseId,
        acceptedAtUtcMs: tP3, scoreCommittedAtUtcMs: tP3 + 1_000, passed: true,
      })

      let state = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(state.record?.rung).toBe('independent')
      expect(state.record?.liveReadiness).toBe(true)
      expect(state.record?.independentBasis.map(row => row.submissionId)).toEqual([
        p1.submissionId, p2.submissionId, p3.submissionId,
      ])

      // 3 spaced Retained passes (days 7, 14, 37)
      const r1 = await seedScoredAssessment(ctx, scope, {
        label: 'ret-1', sourceIndex: 3, grantedAtUtcMs: tR1, acceptedAtUtcMs: tR1, testOnly: true, basisAttemptId: p3.attemptId,
      })
      const r2 = await seedScoredAssessment(ctx, scope, {
        label: 'ret-2', sourceIndex: 4, grantedAtUtcMs: tR2, acceptedAtUtcMs: tR2, testOnly: true, basisAttemptId: p3.attemptId,
      })
      const r3 = await seedScoredAssessment(ctx, scope, {
        label: 'ret-3', sourceIndex: 5, grantedAtUtcMs: tR3, acceptedAtUtcMs: tR3, testOnly: true, basisAttemptId: p3.attemptId,
      })
      for (const r of [r1, r2, r3]) {
        await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
          userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.prereqObjectiveId, submissionId: r.submissionId, attemptId: r.attemptId,
          assessmentOpportunityId: r.opportunityId, caseId: r.caseId,
          acceptedAtUtcMs: (await ctx.db.get(r.submissionId))!.acceptedAt,
          scoreCommittedAtUtcMs: (await ctx.db.get(r.submissionId))!.acceptedAt + 1_000,
          passed: true,
        })
      }

      state = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(state.record?.rung).toBe('retained')
      expect(state.record?.liveReadiness).toBe(true)
      expect(state.record?.retainedBasis).toHaveLength(3)

      // Raw body purge alone leaves verifiable Retained proof intact!
      await ctx.db.patch(r3.submissionId, { bodyAvailability: 'purged', bodyPurgedAt: tR3 + 5_000 })
      await recomputeMasteryLadderRecord(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        now: tR3 + 6_000,
      })
      state = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(state.record?.rung).toBe('retained')
      expect(state.record?.liveReadiness).toBe(true)

      // Reverse dependency invalidation on a Retained-only source drops Retained -> Independent, leaving Independent LIVE!
      await ctx.db.patch(r2.sourceSnapshotId, { evidencePurgedAt: tR3 + 10_000 })
      const retInvalidation = await invalidateMasteryLadderEvidence(ctx, {
        userId: USER_ID,
        target: { kind: 'source_snapshot', sourceSnapshotId: r2.sourceSnapshotId },
        reason: 'source_rights_lost',
        now: tR3 + 10_000,
      })
      expect(retInvalidation.status).toBe('ok')
      expect(retInvalidation.invalidatedDependencyCount).toBeGreaterThanOrEqual(1)
      expect(retInvalidation.recomputedRecordIds).toHaveLength(1)

      state = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(state.record?.rung).toBe('independent')
      expect(state.record?.liveReadiness).toBe(true)
      expect(state.record?.independentBasis).toHaveLength(3)
      expect(state.record?.retainedBasis).toHaveLength(2)

      // Reverse dependency invalidation on an Independent source drops below Independent & clears liveReadiness!
      await ctx.db.patch(p1.sourceSnapshotId, { evidencePurgedAt: tR3 + 20_000 })
      await invalidateMasteryLadderEvidence(ctx, {
        userId: USER_ID,
        target: { kind: 'source_snapshot', sourceSnapshotId: p1.sourceSnapshotId },
        reason: 'source_purged',
        now: tR3 + 20_000,
      })
      state = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(state.record?.independentBasis.some(row => row.submissionId === p1.submissionId)).toBe(false)
      // Invalidate p2 and p3 too to drop fully below 3 passes:
      await ctx.db.patch(p2.sourceSnapshotId, { evidencePurgedAt: tR3 + 21_000 })
      await ctx.db.patch(p3.sourceSnapshotId, { evidencePurgedAt: tR3 + 21_000 })
      await invalidateMasteryLadderEvidence(ctx, {
        userId: USER_ID,
        target: { kind: 'source_snapshot', sourceSnapshotId: p2.sourceSnapshotId },
        reason: 'source_purged',
        now: tR3 + 21_000,
      })
      await invalidateMasteryLadderEvidence(ctx, {
        userId: USER_ID,
        target: { kind: 'source_snapshot', sourceSnapshotId: p3.sourceSnapshotId },
        reason: 'source_purged',
        now: tR3 + 21_000,
      })
      state = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(state.record?.rung).toBe('practising')
      expect(state.record?.liveReadiness).toBe(false)
      expect(state.record?.evidenceAvailability).toBe('evidence_unavailable')
    })
  })

  test('enforces delivery grant and sealed acceptance Phase E gates with explicit typed unavailable reasons', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const scope = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 4 })
      const p1 = await seedScoredAssessment(ctx, scope, {
        label: 'g-1', sourceIndex: 0, grantedAtUtcMs: BASE_NOW, acceptedAtUtcMs: BASE_NOW,
      })
      const p2 = await seedScoredAssessment(ctx, scope, {
        label: 'g-2', sourceIndex: 1, grantedAtUtcMs: BASE_NOW + HOUR_MS, acceptedAtUtcMs: BASE_NOW + HOUR_MS,
      })
      for (const p of [p1, p2]) {
        await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
          userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.prereqObjectiveId, submissionId: p.submissionId, attemptId: p.attemptId,
          assessmentOpportunityId: p.opportunityId, caseId: p.caseId,
          acceptedAtUtcMs: (await ctx.db.get(p.submissionId))!.acceptedAt,
          scoreCommittedAtUtcMs: (await ctx.db.get(p.submissionId))!.acceptedAt + 1_000,
          passed: true,
        })
      }

      // Create an unvalidated case -> missing inventory returns typed 'inventory_unavailable'
      const unvalidatedCaseId = await insertValidatedCase(ctx, scope, 'missing-val', BASE_NOW + 2 * HOUR_MS, false)

      const testOnlyOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        delayedCheckId: 'dc:gate-test',
        originalSlot: true,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: scope.studyPlanId,
          studyPlanRevisionId: scope.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: scope.dependentSessionId,
          sessionRevision: 1,
          sessionContentId: scope.dependentContentId,
          contentRevision: 1,
          contentInputDigest: DIGEST_64,
          generatorVersion: 'learn-v2.gen.v1',
        },
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId: p2.attemptId,
          clock: {
            protocolVersion: 'learn-v2.protocol.v1',
            schedulingPolicyVersion: 'learn-v2.schedule.v1',
            anchorKind: 'independent',
            anchorEventId: 'anchor-3',
            anchorAt: BASE_NOW + HOUR_MS,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate: '2027-05-02',
            dueAt: BASE_NOW + 25 * HOUR_MS,
            openAt: BASE_NOW + 24 * HOUR_MS,
            closeAt: BASE_NOW + 48 * HOUR_MS,
          },
        },
        phase: 'ready',
        revision: 1,
        checkSequence: 3,
        openAt: BASE_NOW + 24 * HOUR_MS,
        closeAt: BASE_NOW + 48 * HOUR_MS,
        operationalEligibility: 'eligible',
        eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
        assessmentPins: {
          kind: 'session_application',
          caseId: unvalidatedCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
        scoringBinding: {
          kind: 'deterministic',
          engineVersion: 'learn-v2.det-scorer.v1',
          thresholdVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1',
        },
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: BASE_NOW + 2 * HOUR_MS,
      })

      // 1. Missing inventory -> 'inventory_unavailable'
      const missingInv = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(testOnlyOppId))!,
        BASE_NOW + 30 * HOUR_MS,
        'grant',
      )
      expect(missingInv).toMatchObject({ active: true, allowed: false, reasonCode: 'inventory_unavailable' })

      // 2. Reused case across routes -> 'novel_item_unavailable'
      await ctx.db.patch(testOnlyOppId, {
        assessmentPins: {
          kind: 'session_application',
          caseId: p1.caseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })
      const reusedCase = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(testOnlyOppId))!,
        BASE_NOW + 30 * HOUR_MS,
        'grant',
      )
      expect(reusedCase).toMatchObject({ active: true, allowed: false, reasonCode: 'novel_item_unavailable' })

      // 3. Fresh unseen case, < 24h after 2nd pass -> 'independent_delay_not_met'
      const freshCaseId = await insertValidatedCase(ctx, scope, 'fresh-3', BASE_NOW + 2 * HOUR_MS, true)
      await ctx.db.patch(testOnlyOppId, {
        assessmentPins: {
          kind: 'session_application',
          caseId: freshCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })
      const earlyCheck = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(testOnlyOppId))!,
        BASE_NOW + 24 * HOUR_MS, // only 23h after p2 (at BASE_NOW + 1h)
        'grant',
      )
      expect(earlyCheck).toMatchObject({ active: true, allowed: false, reasonCode: 'independent_delay_not_met' })

      // 4. >= 24h after 2nd pass -> ALLOWED at grant!
      const grantTime = BASE_NOW + 25 * HOUR_MS
      const allowedGrant = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(testOnlyOppId))!,
        grantTime,
        'grant',
      )
      expect(allowedGrant).toMatchObject({ active: true, allowed: true })

      // 5. Simulate grant, then substantive teaching/help occurs AFTER grant and BEFORE sealed acceptance -> blocked at acceptance!
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        assessmentOpportunityId: testOnlyOppId,
        caseId: freshCaseId,
        projectionDigest: DIGEST_64,
        purpose: 'retained_check',
        status: 'granted',
        serverTime: grantTime,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: grantTime,
      })
      await ctx.db.patch(testOnlyOppId, { deliveryGrantId: grantId, phase: 'test_open' })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        projectionDigest: DIGEST_64,
        purpose: 'feedback',
        status: 'granted',
        serverTime: grantTime + 10_000,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.post-seal.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: grantTime + 10_000,
      })

      const blockedAtAcceptance = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(testOnlyOppId))!,
        grantTime + 30_000,
        'acceptance',
      )
      expect(blockedAtAcceptance).toMatchObject({ active: true, allowed: false, reasonCode: 'teaching_gap_not_met' })
    })
  })

  test('enforces Phase E prerequisite readiness gate, start-vs-revocation race, and preserves started session continuation', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const scope = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 5 })
      const t1 = BASE_NOW
      const t2 = BASE_NOW + HOUR_MS
      const t3 = t2 + 24 * HOUR_MS

      // Seed a Phase C masteryRecords row saying 'independent' — must NEVER satisfy Phase E prerequisites!
      const p1 = await seedScoredAssessment(ctx, scope, {
        label: 'pr-1', sourceIndex: 0, grantedAtUtcMs: t1, acceptedAtUtcMs: t1,
      })
      const pScopeKey = await masteryScopeKey(USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      await ctx.db.insert('masteryRecords', {
        userId: USER_ID,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        scopeKey: pScopeKey,
        state: 'independent',
        recordRevision: 1,
        readinessAttemptId: p1.attemptId,
        lastAttemptId: p1.attemptId,
        updatedAt: t1,
      })

      // Without Phase E ladder Independent proof -> BLOCKED!
      const blockedBeforeLadder = await readSessionPrerequisiteReadiness(ctx, USER_ID, {
        studySessionId: scope.dependentSessionId,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        primaryObjectiveId: scope.dependentObjectiveId,
        expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        now: t3,
      })
      expect(blockedBeforeLadder.readiness.status).toBe('blocked')
      if (blockedBeforeLadder.readiness.status === 'blocked') {
        expect(blockedBeforeLadder.readiness.code).toBe('prerequisites_not_ready')
      }

      // Earn 3 distinct unseen T0-backed Phase E passes -> Independent!
      const p2 = await seedScoredAssessment(ctx, scope, {
        label: 'pr-2', sourceIndex: 1, grantedAtUtcMs: t2, acceptedAtUtcMs: t2,
      })
      const p3 = await seedScoredAssessment(ctx, scope, {
        label: 'pr-3', sourceIndex: 2, grantedAtUtcMs: t3, acceptedAtUtcMs: t3, testOnly: true, basisAttemptId: p2.attemptId,
      })
      for (const p of [p1, p2, p3]) {
        await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
          userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
          objectiveId: scope.prereqObjectiveId, submissionId: p.submissionId, attemptId: p.attemptId,
          assessmentOpportunityId: p.opportunityId, caseId: p.caseId,
          acceptedAtUtcMs: (await ctx.db.get(p.submissionId))!.acceptedAt,
          scoreCommittedAtUtcMs: (await ctx.db.get(p.submissionId))!.acceptedAt + 1_000,
          passed: true,
        })
      }

      // Now Today/Canvas admission succeeds!
      const [voidRow, bpRow, planRoot, planRev, depSession, depObj, depContent] = await Promise.all([
        ctx.db.get(scope.learningVoidId),
        ctx.db.get(scope.blueprintRevisionId),
        ctx.db.get(scope.studyPlanId),
        ctx.db.get(scope.studyPlanRevisionId),
        ctx.db.get(scope.dependentSessionId),
        ctx.db.get(scope.dependentObjectiveId),
        ctx.db.get(scope.dependentContentId),
      ])

      const readyAdmission = await evaluateSessionAdmissionForOwner(ctx, USER_ID, {
        flow: 'today',
        learningVoid: voidRow!,
        blueprintRevision: bpRow!,
        studyPlan: planRoot!,
        studyPlanRevision: planRev!,
        studySession: depSession!,
        primaryObjective: depObj!,
        sessionContent: depContent!,
        expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        now: t3 + 1_000,
      })
      expect(readyAdmission.status).toBe('ready')

      // Create a second dependent session that IS ALREADY STARTED (`in_progress`) before revocation!
      const startedSessionId = await ctx.db.insert('studySessions', {
        userId: USER_ID,
        studyPlanRevisionId: scope.studyPlanRevisionId,
        primaryObjectiveId: scope.dependentObjectiveId,
        scheduledStartAt: t3 + 2_000,
        scheduledEndAt: t3 + 2_000 + 30 * 60_000,
        status: 'in_progress',
        revision: 2,
        placementKind: 'learning',
        timezone: 'UTC',
        startedSessionContentId: scope.dependentContentId,
        startedSessionContentRevision: 1,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const startedContentId = await ctx.db.insert('sessionContent', {
        userId: USER_ID,
        studyPlanRevisionId: scope.studyPlanRevisionId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        studySessionId: startedSessionId,
        revision: 1,
        status: 'published',
        contentVersion: 'learn-v2.session-content.v1',
        assessmentRubricSnapshot: JSON.stringify(CONTRACT_V2),
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: t3 + 2_000,
      })
      await ctx.db.patch(startedSessionId, { startedSessionContentId: startedContentId })
      const scClaimId = await ctx.db.insert('sessionContentClaims', {
        userId: USER_ID,
        sessionContentId: startedContentId,
        order: 0,
        claim: 'Already-started session content remains backed.',
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: USER_ID,
        sessionContentClaimId: scClaimId,
        sourceSnapshotId: scope.sourceSnapshotIds[0]!,
        sourceExcerptId: scope.sourceExcerptIds[0]!,
        entailment: 'entailed',
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
        verifierVersion: 'verifier.v1',
        confidence: 0.95,
      })

      // Atomic revocation: ancestor fails an unassisted check (90% missing essential criterion) -> needs_review!
      const failAttempt = await seedScoredAssessment(ctx, scope, {
        label: 'pr-fail', sourceIndex: 3, grantedAtUtcMs: t3 + DAY_MS, acceptedAtUtcMs: t3 + DAY_MS,
        testOnly: true, basisAttemptId: p3.attemptId,
        scorePercent: 90,
        criterionResultsJson: FAIL_MISSED_ESSENTIAL_90_JSON,
      })
      await dispatchPhaseEMasteryAttemptPostCommit(ctx, {
        userId: USER_ID, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId, submissionId: failAttempt.submissionId, attemptId: failAttempt.attemptId,
        assessmentOpportunityId: failAttempt.opportunityId, caseId: failAttempt.caseId,
        acceptedAtUtcMs: t3 + DAY_MS, scoreCommittedAtUtcMs: t3 + DAY_MS + 1_000, passed: false,
      })

      const ladderAfterFail = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.prereqObjectiveId)
      expect(ladderAfterFail.record?.rung).toBe('needs_review')
      expect(ladderAfterFail.record?.liveReadiness).toBe(false)

      // 1. Unstarted dependent session is IMMEDIATELY blocked by atomic revocation!
      const blockedAfterRevocation = await evaluateSessionAdmissionForOwner(ctx, USER_ID, {
        flow: 'canvas',
        learningVoid: (await ctx.db.get(scope.learningVoidId))!,
        blueprintRevision: bpRow!,
        studyPlan: planRoot!,
        studyPlanRevision: planRev!,
        studySession: (await ctx.db.get(scope.dependentSessionId))!,
        primaryObjective: depObj!,
        sessionContent: depContent!,
        expectedTeachingExecutionRef: PHASE_E_EPOCH.ref,
        now: t3 + DAY_MS + 5_000,
      })
      expect(blockedAfterRevocation.status).toBe('blocked')
      if (blockedAfterRevocation.status === 'blocked') {
        expect(blockedAfterRevocation.block.code).toBe('prerequisites_not_ready')
        expect(blockedAfterRevocation.block.blockingPrerequisites).toEqual([
          { objectiveId: scope.prereqObjectiveId, state: 'needs_review', reason: 'state_insufficient' },
        ])
      }

      // 2. Already-started (`in_progress`) session KEEPS its pinned continuation policy!
      const canContinue = await isAdmittedSessionContinuationValid(ctx, USER_ID, {
        learningVoid: (await ctx.db.get(scope.learningVoidId))!,
        blueprintRevision: bpRow!,
        studyPlan: planRoot!,
        studyPlanRevision: planRev!,
        studySession: (await ctx.db.get(startedSessionId))!,
        sessionContent: (await ctx.db.get(startedContentId))!,
      })
      expect(canContinue).toBe(true)

      // Also verify practice & assessment acceptance post-commit hooks record cleanly
      const pracExposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        studySessionId: scope.dependentSessionId,
        projectionDigest: DIGEST_64,
        purpose: 'practice',
        status: 'granted',
        serverTime: t3 + 2 * DAY_MS,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.practice.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: t3 + 2 * DAY_MS,
      })
      const slotId = await ctx.db.insert('learnResponseSlots', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: scope.studyPlanId,
          studyPlanRevisionId: scope.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: scope.dependentSessionId,
          sessionRevision: 1,
          sessionContentId: scope.dependentContentId,
          contentRevision: 1,
          contentInputDigest: DIGEST_64,
          generatorVersion: 'learn-v2.gen.v1',
        },
        stage: 'practice',
        slotKey: 'prac-1',
        blockId: 'block-1',
        promptDigest: DIGEST_64,
        promptRevision: 1,
        responseFormatVersion: 'learn-v2.text-response.v1',
        deliveryExposureId: pracExposureId,
        status: 'accepted',
        revision: 2,
        confidenceRequested: false,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: t3 + 2 * DAY_MS,
      })
      const pracReceiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        idempotencyKeyHash: 'hash:prac-1',
        requestDigest: DIGEST_64,
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: slotId },
        result: { kind: 'rejected', reasonCode: 'unavailable' },
        expiresAt: t3 + 3 * DAY_MS,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: t3 + 2 * DAY_MS,
      })
      const pracSubId = await ctx.db.insert('learnResponses', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: scope.studyPlanId,
          studyPlanRevisionId: scope.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: scope.dependentSessionId,
          sessionRevision: 1,
          sessionContentId: scope.dependentContentId,
          contentRevision: 1,
          contentInputDigest: DIGEST_64,
          generatorVersion: 'learn-v2.gen.v1',
        },
        responseSlotId: slotId,
        acceptedAt: t3 + 2 * DAY_MS,
        payloadDigest: DIGEST_64,
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION,
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'unknown',
          outsideHelp: 'unknown',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'learn-v2.instrumentation.v1',
          instrumentationProvenance: 'client_observation.v1',
        },
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'excluded',
          measurementEligible: false,
          masteryEligible: false,
          exclusionReasons: ['formative'],
        },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        disclosurePolicyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        receiptId: pracReceiptId,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: t3 + 2 * DAY_MS,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        evidenceStatus: 'available',
        submissionId: pracSubId,
        learningVoidId: scope.learningVoidId,
        aggregate: { learningVoidId: scope.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: scope.sourceSnapshotIds[0]!,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: DIGEST_64,
        },
        createdAt: t3 + 2 * DAY_MS,
      })

      const pracResult = await dispatchPhaseEPracticeActivityPostCommit(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        submissionId: pracSubId,
        acceptedAtUtcMs: t3 + 2 * DAY_MS,
      })
      expect(pracResult).toEqual({ status: 'dispatched', dispatched: true })
      const depLadder = await getMasteryLadderStateForScope(ctx, USER_ID, scope.blueprintRevisionId, scope.dependentObjectiveId)
      expect(depLadder.record?.rung).toBe('practising')
      expect(depLadder.record?.practisingEvidenceSubmissionId).toBe(pracSubId)

      const pendingDispatch = await dispatchPhaseEAssessmentAcceptancePostCommit(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        submissionId: failAttempt.submissionId,
        assessmentOpportunityId: failAttempt.opportunityId,
        acceptedAtUtcMs: t3 + DAY_MS,
      })
      expect(pendingDispatch).toEqual({ status: 'dispatched', dispatched: true })
    })
  })

  test('handles deterministic items, assisted acceptance exclusion, missing-grant & unknown exposures, measurement_delayed bypass, invalid contract fail-closed, and basisAttemptId validation', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const scope = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 3 })
      const now = BASE_NOW

      // 1. Finding #1: Deterministic scoringBinding on a Phase E assessment.v2 objective
      //    evaluates against its pinned score without returning criterion_results_invalid.
      const detAttempt = await seedScoredAssessment(ctx, scope, {
        label: 'det-pass',
        sourceIndex: 0,
        grantedAtUtcMs: now,
        acceptedAtUtcMs: now,
        scorePercent: 88,
      })
      const detBinding = {
        kind: 'deterministic' as const,
        engineVersion: 'learn-v2.det.v1',
        thresholdVersion: 'learn-v2.threshold.v1',
        thresholdPercent: 80 as const,
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
      }
      await ctx.db.patch(detAttempt.opportunityId, { scoringBinding: detBinding })
      await ctx.db.patch(detAttempt.submissionId, { scoringBinding: detBinding })
      await ctx.db.patch(detAttempt.attemptId, {
        scoringBinding: detBinding,
        criterionResultsJson: undefined,
      })
      const detRes = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        submissionId: detAttempt.submissionId,
        attemptId: detAttempt.attemptId,
        assessmentOpportunityId: detAttempt.opportunityId,
        caseId: detAttempt.caseId,
        acceptedAtUtcMs: now,
        scoreCommittedAtUtcMs: now + 1_000,
        passed: true,
        now,
      })
      expect(detRes.status).toBe('recorded')
      if (detRes.status === 'recorded') {
        expect(detRes.evaluation.independentBasis).toHaveLength(1)
        expect(detRes.evaluation.independentBasis[0]?.submissionId).toBe(String(detAttempt.submissionId))
      }

      // 2. Finding #6: Acceptance-time assisted exclusion (validitySnapshot.status === 'excluded' +
      //    currentEligibility === 'excluded') must NOT be treated as evidence_invalidated; it advances
      //    lastTeachingOrHelpAtUtcMs, marks caseId seen, and preserves evidenceAvailability === 'available'.
      const assistedAttempt = await seedScoredAssessment(ctx, scope, {
        label: 'assisted-excluded',
        sourceIndex: 1,
        grantedAtUtcMs: now + HOUR_MS,
        acceptedAtUtcMs: now + HOUR_MS,
        assistanceState: 'assisted',
      })
      await ctx.db.patch(assistedAttempt.submissionId, {
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'excluded',
          measurementEligible: false,
          masteryEligible: false,
          exclusionReasons: ['assisted'],
        },
        currentEligibility: 'excluded',
      })
      const assistedRes = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        submissionId: assistedAttempt.submissionId,
        attemptId: assistedAttempt.attemptId,
        assessmentOpportunityId: assistedAttempt.opportunityId,
        caseId: assistedAttempt.caseId,
        acceptedAtUtcMs: now + HOUR_MS,
        scoreCommittedAtUtcMs: now + HOUR_MS + 1_000,
        passed: true,
        now: now + HOUR_MS,
      })
      expect(assistedRes.status).toBe('recorded')
      if (assistedRes.status === 'recorded') {
        expect(assistedRes.evaluation.evidenceAvailability).toBe('available')
        expect(assistedRes.evaluation.lastTeachingOrHelpAtUtcMs).toBe(now + HOUR_MS)
        expect(assistedRes.evaluation.decisions.some(d => d.reasonCode === 'assisted_non_qualifying')).toBe(true)
      }

      // 3. Finding #8: measurement_delayed bypasses Phase E ladder gate
      const delayedCaseId = await insertValidatedCase(ctx, scope, 'delayed-bypass', now)
      const delayedClock = {
        protocolVersion: 'learn-v2.protocol.v1',
        schedulingPolicyVersion: 'learn-v2.schedule.v1',
        anchorKind: 'independent',
        anchorEventId: 'anchor:delayed-bypass',
        anchorAt: now - 7 * DAY_MS,
        horizonDays: 7 as const,
        timezone: 'UTC',
        dueLocalDate: new Date(now).toISOString().slice(0, 10),
        dueAt: now,
        openAt: now - HOUR_MS,
        closeAt: now + DAY_MS,
      }
      const delayedOppBase = (await ctx.db.get(detAttempt.opportunityId))!
      const delayedGate = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        {
          ...delayedOppBase,
          purpose: {
            kind: 'measurement_delayed',
            assignmentId: 'assignment_1' as Id<'learnMeasurementAssignments'>,
            horizonDays: 7,
            clock: delayedClock,
          },
          assessmentPins: {
            kind: 'session_application',
            caseId: delayedCaseId,
            promptDigest: DIGEST_64,
            rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
            rubricDigest: DIGEST_64,
            supportManifestDigest: DIGEST_64,
          },
        },
        now + 2 * HOUR_MS,
        'grant',
      )
      expect(delayedGate).toEqual({ active: true, allowed: true, ref: PHASE_E_EPOCH.ref })

      // 4. Finding #9: Missing deliveryGrantId at stage === 'acceptance' denies with unknown_history
      const noGrantCaseId = await insertValidatedCase(ctx, scope, 'no-grant-case', now)
      const noGrantOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: DIGEST_64,
        depth: 'working',
        delayedCheckId: 'no-grant-1',
        purpose: { kind: 'retained_transfer', basisAttemptId: detAttempt.attemptId, clock: delayedClock },
        assessmentPins: {
          kind: 'session_application',
          caseId: noGrantCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
        scoringBinding: detBinding,
        contextPins: {
          kind: 'session',
          studyPlanId: scope.studyPlanId,
          studyPlanRevisionId: scope.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: scope.dependentSessionId,
          sessionRevision: 1,
          sessionContentId: scope.dependentContentId,
          contentRevision: 1,
          contentInputDigest: DIGEST_64,
          generatorVersion: 'learn-v2.gen.v1',
        },
        openAt: now + 30 * HOUR_MS,
        closeAt: now + 60 * HOUR_MS,
        operationalEligibility: 'eligible',
        eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
        originalSlot: true,
        checkSequence: 1,
        phase: 'test_open',
        revision: 1,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now + 30 * HOUR_MS,
      })
      const noGrantOpp = (await ctx.db.get(noGrantOppId))!
      const noGrantAcceptance = await evaluatePhaseEMasteryLadderDeliveryGate(ctx, USER_ID, noGrantOpp, now + 40 * HOUR_MS, 'acceptance')
      expect(noGrantAcceptance).toEqual({
        active: true,
        allowed: false,
        reasonCode: 'unknown_history',
        ref: PHASE_E_EPOCH.ref,
      })

      // 5. Finding #2: `status === 'unknown'` exposure row fails closed on both case novelty
      //    and teaching/help exposure scans (never excluded by `.lt('status', 'requested_denied')`).
      const unknownCaseId = await insertValidatedCase(ctx, scope, 'unknown-status-case', now)
      await ctx.db.insert('learnAssessmentExposures', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        caseId: unknownCaseId,
        projectionDigest: DIGEST_64,
        purpose: 'teaching',
        status: 'unknown',
        serverTime: now + 2 * HOUR_MS,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now + 2 * HOUR_MS,
      })
      await ctx.db.patch(noGrantOppId, {
        assessmentPins: {
          kind: 'session_application',
          caseId: unknownCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })
      const unknownNoveltyGate = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(noGrantOppId))!,
        now + 40 * HOUR_MS,
        'grant',
      )
      expect(unknownNoveltyGate).toEqual({
        active: true,
        allowed: false,
        reasonCode: 'novel_item_unavailable',
        ref: PHASE_E_EPOCH.ref,
      })

      // Switch back to a fresh case: the `status === 'unknown'` exposure on this objective
      // must fail closed with `unknown_history` on grant AND on recompute!
      await ctx.db.patch(noGrantOppId, {
        assessmentPins: {
          kind: 'session_application',
          caseId: noGrantCaseId,
          promptDigest: DIGEST_64,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })
      const unknownHistoryGate = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        (await ctx.db.get(noGrantOppId))!,
        now + 40 * HOUR_MS,
        'grant',
      )
      expect(unknownHistoryGate).toEqual({
        active: true,
        allowed: false,
        reasonCode: 'unknown_history',
        ref: PHASE_E_EPOCH.ref,
      })

      const unknownHistoryRecompute = await recomputeMasteryLadderRecord(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        now: now + 40 * HOUR_MS,
      })
      expect(unknownHistoryRecompute.status).toBe('recomputed')
      if (unknownHistoryRecompute.status === 'recomputed') {
        expect(unknownHistoryRecompute.evaluation.liveReadiness).toBe(false)
        expect(unknownHistoryRecompute.evaluation.evidenceAvailability).toBe('evidence_unavailable')
        expect(unknownHistoryRecompute.evaluation.availabilityReasonCode).toBe('unknown_history')
      }

      // 6. Finding #8: Objective lacking valid learn-v2.assessment.v2 contract fails closed cleanly
      //    in recomputeMasteryLadderRecord without throwing uncaught.
      await ctx.db.patch(scope.dependentObjectiveId, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'bounded_rubric',
          responseFormat: 'short_text',
          instructions: 'Legacy v1 contract.',
          passingScorePercent: 80,
          criteria: [{ key: 'only', description: 'Only criterion.', weightPercent: 100 }],
        },
      })
      const missingV2Recompute = await recomputeMasteryLadderRecord(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        now: now + 41 * HOUR_MS,
      })
      expect(missingV2Recompute.status).toBe('recomputed')
      if (missingV2Recompute.status === 'recomputed') {
        expect(missingV2Recompute.evaluation.liveReadiness).toBe(false)
        expect(missingV2Recompute.evaluation.evidenceAvailability).toBe('evidence_unavailable')
        expect(missingV2Recompute.evaluation.availabilityReasonCode).toBe('assessment_contract_v2_missing')
      }
    })
  })

  test('enforces basisAttemptId ownership/scope on Phase E retained_transfer delivery grant, fail-closed overflow on >256 dependencies, and hasMore on >64 invalidations', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    await t.withIdentity({
      tokenIdentifier: USER_ID,
      subject: 'e7-ladder-owner',
      issuer: 'https://auth.example.com',
    }).run(async (ctx) => {
      const scope = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 4 })
      const tP1 = BASE_NOW
      const tP2 = BASE_NOW + HOUR_MS
      const tP3 = tP2 + 24 * HOUR_MS

      // Reach Independent (3 passes) so Phase E delivery gate allows a Retained check
      const p1 = await seedScoredAssessment(ctx, scope, { label: 'ov-p1', sourceIndex: 0, grantedAtUtcMs: tP1, acceptedAtUtcMs: tP1 })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed', userId: USER_ID, learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.prereqObjectiveId,
        submissionId: p1.submissionId, attemptId: p1.attemptId, assessmentOpportunityId: p1.opportunityId,
        caseId: p1.caseId, acceptedAtUtcMs: tP1, scoreCommittedAtUtcMs: tP1 + 1_000, passed: true, now: tP1,
      })
      const p2 = await seedScoredAssessment(ctx, scope, { label: 'ov-p2', sourceIndex: 1, grantedAtUtcMs: tP2, acceptedAtUtcMs: tP2 })
      await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed', userId: USER_ID, learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.prereqObjectiveId,
        submissionId: p2.submissionId, attemptId: p2.attemptId, assessmentOpportunityId: p2.opportunityId,
        caseId: p2.caseId, acceptedAtUtcMs: tP2, scoreCommittedAtUtcMs: tP2 + 1_000, passed: true, now: tP2,
      })
      const p3 = await seedScoredAssessment(ctx, scope, { label: 'ov-p3', sourceIndex: 2, grantedAtUtcMs: tP3, acceptedAtUtcMs: tP3, testOnly: true, basisAttemptId: p2.attemptId })
      const indRes = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed', userId: USER_ID, learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.prereqObjectiveId,
        submissionId: p3.submissionId, attemptId: p3.attemptId, assessmentOpportunityId: p3.opportunityId,
        caseId: p3.caseId, acceptedAtUtcMs: tP3, scoreCommittedAtUtcMs: tP3 + 1_000, passed: true, now: tP3,
      })
      expect(indRes.status).toBe('recorded')
      if (indRes.status !== 'recorded') return

      // Finding #4: Phase E retained_transfer delivery grant MUST still reject a wrong-objective basisAttemptId
      const wrongObjectiveAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: USER_ID,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.dependentObjectiveId,
        studySessionId: scope.dependentSessionId,
        sessionContentId: scope.dependentContentId,
        studyPlanRevisionId: scope.studyPlanRevisionId,
        kind: 'independent_application',
        attemptedAt: tP3,
        acceptedAt: tP3,
        scoreCommittedAt: tP3 + 1_000,
        idempotencyKey: 'wrong-obj-basis-attempt-1',
        requestFingerprint: DIGEST_64,
        serverScorePercent: 100,
        usedHint: false,
        usedReveal: false,
        rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        rubricSnapshot: JSON.stringify(CONTRACT_V2),
        scorerVersion: 'learn-v2.det-scorer.v1',
        criterionResultsJson: PASSING_VERDICT_JSON,
        misconceptionTagsJson: '[]',
        sourceSnapshotIdsJson: JSON.stringify([String(scope.sourceSnapshotIds[0]!)]),
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryRecordRevision: 1,
        result: 'independent',
        teachingExecutionRef: PHASE_E_EPOCH.ref,
      })
      const freshRetainedCaseId = await insertValidatedCase(ctx, scope, 'ret-wrong-basis', tP3 + 8 * DAY_MS)
      const nowGrant = Date.now()
      const contractDigest = await privacyDigest(CONTRACT_V2)
      await ctx.db.patch(scope.blueprintRevisionId, {
        status: 'accepted',
        acceptedAt: tP1,
        recordRevision: 1,
      })
      await ctx.db.patch(scope.studyPlanId, {
        activeRevisionId: scope.studyPlanRevisionId,
      })
      await ctx.db.patch(scope.studyPlanRevisionId, {
        status: 'accepted',
        acceptedAt: tP1,
        recordRevision: 1,
        blueprintRecordRevision: 1,
      })
      const contentInputDigest = `sha256:${DIGEST_64}`
      const promptText = 'Solve the retained transfer case using conservation of momentum.'
      const promptDigest = await privacyDigest(promptText)
      await ctx.db.patch(p3.contentId, {
        studyPlanRevisionId: scope.studyPlanRevisionId,
        inputDigest: contentInputDigest,
        generatorVersion: 'learn-v2.gen.v1',
      })
      const existingBlocks = await ctx.db.query('sessionContentBlocks')
        .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', USER_ID).eq('sessionContentId', p3.contentId))
        .collect()
      for (const block of existingBlocks) await ctx.db.delete(block._id)
      await ctx.db.insert('sessionContentBlocks', {
        userId: USER_ID,
        sessionContentId: p3.contentId,
        order: 0,
        kind: 'independent_application',
        content: promptText,
      })
      const badBasisOppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        delayedCheckId: 'ret-wrong-basis-1',
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId: wrongObjectiveAttemptId,
          clock: {
            protocolVersion: 'learn-v2.protocol.v1',
            schedulingPolicyVersion: 'learn-v2.schedule.v1',
            anchorKind: 'independent',
            anchorEventId: 'anchor-ret-wrong-basis',
            anchorAt: nowGrant - 8 * DAY_MS,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate: new Date(nowGrant).toISOString().slice(0, 10),
            dueAt: nowGrant,
            openAt: nowGrant - HOUR_MS,
            closeAt: nowGrant + DAY_MS,
          },
        },
        assessmentPins: {
          kind: 'session_application',
          caseId: freshRetainedCaseId,
          promptDigest,
          rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          rubricDigest: contractDigest,
          supportManifestDigest: `sha256:${DIGEST_64}`,
        },
        scoringBinding: {
          kind: 'deterministic',
          engineVersion: 'learn-v2.det.v1',
          thresholdVersion: 'learn-v2.threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1',
        },
        contextPins: {
          kind: 'session',
          studyPlanId: scope.studyPlanId,
          studyPlanRevisionId: scope.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: p3.sessionId,
          sessionRevision: 1,
          sessionContentId: p3.contentId,
          contentRevision: 1,
          contentInputDigest,
          generatorVersion: 'learn-v2.gen.v1',
        },
        openAt: nowGrant - HOUR_MS,
        closeAt: nowGrant + DAY_MS,
        operationalEligibility: 'eligible',
        eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
        originalSlot: true,
        checkSequence: 1,
        phase: 'ready',
        revision: 1,
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: nowGrant - HOUR_MS,
      })
      // Ensure independentAttainedAtUtcMs is > 7d before nowGrant so Phase E gate itself passes
      // and the basisAttemptId ownership/scope validation in learnV2AssessmentDelivery.ts is exercised.
      await ctx.db.patch(indRes.ladderRecordId, {
        independentAttainedAtUtcMs: nowGrant - 8 * DAY_MS,
      })
      const catalog = await ctx.db.query('learnAssessmentCatalogs')
        .withIndex('by_userId', q => q.eq('userId', USER_ID))
        .unique()
      if (catalog) {
        await ctx.db.patch(catalog._id, {
          measurementCapability: { enabled: true },
        })
      }
      await ctx.db.patch(scope.ownerDocId, {
        learnV2Entitlement: { enabled: true, updatedAt: nowGrant },
      })
      process.env.LEARN_V2_ENABLED = 'true'
      flags.responses = true
      const teachingGuard = createInternalTeachingContinuationGuard()
      const grantResult = await grantLearnAssessmentDeliveryForOwner(ctx, USER_ID, {
        assessmentOpportunityId: badBasisOppId,
        expectedRevision: 1,
        idempotencyKey: 'bad-basis-grant-1',
        flow: 'today',
      }, undefined, undefined, teachingGuard)
      expect(grantResult.status).toBe('unavailable')
      if (grantResult.status === 'unavailable') {
        expect(grantResult.reasonCodes).toContain('retained_promotion_ineligible')
      }

      // Finding #3: Seed > 256 dependencies on the ladder record (all pointing to sourceSnapshotIds[3])
      // -> recomputeMasteryLadderRecord fails closed with reconciliation_pending + liveReadiness: false
      //    and invalidateMasteryLadderEvidence returns hasMore: true when > 64 match.
      const extraSnapId = scope.sourceSnapshotIds[3]!
      for (let idx = 0; idx < 260; idx += 1) {
        await ctx.db.insert('learnMasteryLadderDependencies', {
          userId: USER_ID,
          ladderRecordId: indRes.ladderRecordId,
          learningVoidId: scope.learningVoidId,
          dependencyKind: 'source_snapshot',
          sourceSnapshotId: extraSnapId,
          pinnedRevision: 1,
          createdAt: tP3 + idx,
        })
      }
      const depCountBeforeOverflow = (await ctx.db.query('learnMasteryLadderDependencies').collect()).length
      const overflowRecompute = await recomputeMasteryLadderRecord(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        now: tP3 + DAY_MS,
      })
      expect(overflowRecompute.status).toBe('recomputed')
      if (overflowRecompute.status === 'recomputed') {
        expect(overflowRecompute.evaluation.liveReadiness).toBe(false)
        expect(overflowRecompute.evaluation.evidenceAvailability).toBe('reconciliation_pending')
        expect(overflowRecompute.evaluation.availabilityReasonCode).toBe('dependency_history_overflow')
      }
      // Must NOT have inserted duplicate dependencies during overflow fail-closed
      expect((await ctx.db.query('learnMasteryLadderDependencies').collect()).length).toBe(depCountBeforeOverflow)

      // Invalidate extraSnapId (> 64 matching rows) -> must report hasMore: true!
      const batchInvalidation = await invalidateMasteryLadderEvidence(ctx, {
        userId: USER_ID,
        target: { kind: 'source_snapshot', sourceSnapshotId: extraSnapId },
        reason: 'source_purged_batch',
        now: tP3 + DAY_MS + 1_000,
      })
      expect(batchInvalidation.status).toBe('ok')
      if (batchInvalidation.status === 'ok') {
        expect(batchInvalidation.invalidatedDependencyCount).toBe(64)
        expect(batchInvalidation.hasMore).toBe(true)
      }
    })
  })

  test('fails closed on unassisted acceptance exclusions, currentEligibility=unknown, exposure status=possible, and non-v2 model rubric responses', async () => {
    enablePhaseEMasteryLadder()
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      const scope = await seedScope(ctx, { ref: PHASE_E_EPOCH.ref, sourceCount: 4 })
      const now = BASE_NOW

      // 1. Unassisted outside_window excluded response must fail closed (0 basis credit)
      const outsideWindowAttempt = await seedScoredAssessment(ctx, scope, {
        label: 'unassisted-outside-window',
        sourceIndex: 0,
        grantedAtUtcMs: now,
        acceptedAtUtcMs: now,
        scorePercent: 100,
      })
      await ctx.db.patch(outsideWindowAttempt.submissionId, {
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'excluded',
          measurementEligible: false,
          masteryEligible: false,
          exclusionReasons: ['outside_window'],
        },
        currentEligibility: 'excluded',
      })
      const outsideRes = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        submissionId: outsideWindowAttempt.submissionId,
        attemptId: outsideWindowAttempt.attemptId,
        assessmentOpportunityId: outsideWindowAttempt.opportunityId,
        caseId: outsideWindowAttempt.caseId,
        acceptedAtUtcMs: now,
        scoreCommittedAtUtcMs: now + 1_000,
        passed: true,
        now,
      })
      expect(outsideRes.status).toBe('recorded')
      if (outsideRes.status === 'recorded') {
        expect(outsideRes.evaluation.independentBasis).toHaveLength(0)
        expect(outsideRes.evaluation.rung).toBe('unseen')
        expect(outsideRes.evaluation.excludedEventIds).toContain(`submission:${String(outsideWindowAttempt.submissionId)}`)
      }

      // 2. Unassisted currentEligibility: 'unknown' response must fail closed (0 basis credit)
      const unknownEligAttempt = await seedScoredAssessment(ctx, scope, {
        label: 'unassisted-unknown-elig',
        sourceIndex: 1,
        grantedAtUtcMs: now + HOUR_MS,
        acceptedAtUtcMs: now + HOUR_MS,
        scorePercent: 100,
      })
      await ctx.db.patch(unknownEligAttempt.submissionId, {
        currentEligibility: 'unknown',
      })
      const unknownEligRes = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        submissionId: unknownEligAttempt.submissionId,
        attemptId: unknownEligAttempt.attemptId,
        assessmentOpportunityId: unknownEligAttempt.opportunityId,
        caseId: unknownEligAttempt.caseId,
        acceptedAtUtcMs: now + HOUR_MS,
        scoreCommittedAtUtcMs: now + HOUR_MS + 1_000,
        passed: true,
        now: now + HOUR_MS,
      })
      expect(unknownEligRes.status).toBe('recorded')
      if (unknownEligRes.status === 'recorded') {
        expect(unknownEligRes.evaluation.independentBasis).toHaveLength(0)
        expect(unknownEligRes.evaluation.excludedEventIds).toContain(`submission:${String(unknownEligAttempt.submissionId)}`)
      }

      // 3. Model-scored session_application with non-v2 rubricVersion ('learn-v2.assessment.v1')
      //    must NOT downgrade to deterministic scoring or grant basis credit (even at scorePercent 90 missing essential)
      const nonV2ModelAttempt = await seedScoredAssessment(ctx, scope, {
        label: 'model-v1-rubric',
        sourceIndex: 2,
        grantedAtUtcMs: now + 2 * HOUR_MS,
        acceptedAtUtcMs: now + 2 * HOUR_MS,
        scorePercent: 90,
        criterionResultsJson: FAIL_MISSED_ESSENTIAL_90_JSON,
      })
      await ctx.db.patch(nonV2ModelAttempt.submissionId, {
        assessmentPins: {
          kind: 'session_application',
          caseId: nonV2ModelAttempt.caseId,
          promptDigest: DIGEST_64,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: DIGEST_64,
          supportManifestDigest: DIGEST_64,
        },
      })
      const nonV2ModelRes = await recordMasteryLadderEvent(ctx, {
        kind: 'mastery_attempt_committed',
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        submissionId: nonV2ModelAttempt.submissionId,
        attemptId: nonV2ModelAttempt.attemptId,
        assessmentOpportunityId: nonV2ModelAttempt.opportunityId,
        caseId: nonV2ModelAttempt.caseId,
        acceptedAtUtcMs: now + 2 * HOUR_MS,
        scoreCommittedAtUtcMs: now + 2 * HOUR_MS + 1_000,
        passed: true,
        now: now + 2 * HOUR_MS,
      })
      expect(nonV2ModelRes.status).toBe('recorded')
      if (nonV2ModelRes.status === 'recorded') {
        expect(nonV2ModelRes.evaluation.independentBasis).toHaveLength(0)
        expect(nonV2ModelRes.evaluation.excludedEventIds).toContain(`submission:${String(nonV2ModelAttempt.submissionId)}`)
      }

      // 4. exposure.status === 'possible' must fail closed with unknown_history on BOTH
      //    evaluatePhaseEMasteryLadderDeliveryGate and recomputeMasteryLadderRecord.
      const possibleCaseId = await insertValidatedCase(ctx, scope, 'possible-exposure-case', now + 3 * HOUR_MS)
      const freshCheckCaseId = await insertValidatedCase(ctx, scope, 'fresh-check-after-possible', now + 4 * HOUR_MS)
      await ctx.db.insert('learnAssessmentExposures', {
        userId: USER_ID,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        caseId: possibleCaseId,
        projectionDigest: DIGEST_64,
        purpose: 'teaching',
        status: 'possible',
        serverTime: now + 3 * HOUR_MS,
        deliveryReceiptHash: DIGEST_64,
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
        teachingExecutionRef: PHASE_E_EPOCH.ref,
        createdAt: now + 3 * HOUR_MS,
      })

      const checkOppBase = (await ctx.db.get(outsideWindowAttempt.opportunityId))!
      const possibleGate = await evaluatePhaseEMasteryLadderDeliveryGate(
        ctx,
        USER_ID,
        {
          ...checkOppBase,
          purpose: {
            kind: 'retained_transfer',
            basisAttemptId: outsideWindowAttempt.attemptId,
            clock: {
              protocolVersion: 'learn-v2.protocol.v1',
              schedulingPolicyVersion: 'learn-v2.schedule.v1',
              anchorKind: 'independent',
              anchorEventId: 'anchor-possible-check',
              anchorAt: now,
              horizonDays: 7,
              timezone: 'UTC',
              dueLocalDate: new Date(now + 40 * HOUR_MS).toISOString().slice(0, 10),
              dueAt: now + 40 * HOUR_MS,
              openAt: now + 39 * HOUR_MS,
              closeAt: now + 60 * HOUR_MS,
            },
          },
          assessmentPins: {
            kind: 'session_application',
            caseId: freshCheckCaseId,
            promptDigest: DIGEST_64,
            rubricVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
            rubricDigest: DIGEST_64,
            supportManifestDigest: DIGEST_64,
          },
        },
        now + 40 * HOUR_MS,
        'grant',
      )
      expect(possibleGate).toEqual({
        active: true,
        allowed: false,
        reasonCode: 'unknown_history',
        ref: PHASE_E_EPOCH.ref,
      })

      const possibleRecompute = await recomputeMasteryLadderRecord(ctx, {
        userId: USER_ID,
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.prereqObjectiveId,
        now: now + 40 * HOUR_MS,
      })
      expect(possibleRecompute.status).toBe('recomputed')
      if (possibleRecompute.status === 'recomputed') {
        expect(possibleRecompute.evaluation.liveReadiness).toBe(false)
        expect(possibleRecompute.evaluation.evidenceAvailability).toBe('evidence_unavailable')
        expect(possibleRecompute.evaluation.availabilityReasonCode).toBe('unknown_history')
      }
    })
  })
})
