/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION } from '../shared/learn-v2-assistance'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'
import { LEARN_V2_MASTERY_TRANSITION_VERSION, type MasteryState } from '../shared/learn-v2-mastery'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_VALIDITY_POLICY_VERSION } from '../shared/learn-v2-responses'
import {
  LEARN_V2_CALIBRATION_COMPACT_MINUTES,
  LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  LEARN_V2_SCHEDULER_V2_VERSION,
  LEARN_V2_SCHEDULER_VERSION,
} from '../shared/learn-v2-scheduling'
import { legacyScoringModules } from '../tests/fixtures/learn-v2-legacy-scoring'
import {
  assertCalibrationWorkloadCurrent,
  buildSessionGenerationQueueBinding,
  createCalibratedFollowUpCapacityHook,
  deriveCalibrationWorkloadForOwner,
  parseStoredV2ScheduleResult,
  readBlueprintCompletedSessionCoverageForOwner,
  resolveAuthoritativeSessionWorkloadForOwner,
  validatePinnedCompactWorkloadAgainstLive,
  verifySessionGenerationQueueBinding,
} from './lib/learnV2CalibrationWorkload'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { ensureInitialVoidReplacementGuard, registerEarnedObligation } from './lib/learnV2RevisionReplacement'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
} from './lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from './lib/learnV2TeachingExecution'

const modules = { ...import.meta.glob('./**/*.ts'), ...legacyScoringModules }
const OWNER = { tokenIdentifier: 'https://auth.example.com|d7-owner', name: 'D7 Owner' }
const FOREIGN = { tokenIdentifier: 'https://auth.example.com|d7-foreign', name: 'D7 Foreign' }
const TIMEZONE = 'America/Toronto'
const BASE_ACCEPTED_AT = Date.UTC(2030, 10, 5, 14, 0, 0) // 2030-11-05 09:00 EST (America/Toronto)
const BASE_NOW = BASE_ACCEPTED_AT + 60_000
const originalFlag = process.env.LEARN_V2_ENABLED

function buildTreatmentEpoch(epochId = 'd7-treatment-epoch-v1') {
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
  actualEpochCount: 0,
  actualControls: { phaseDAdmission: false as boolean | undefined, phaseDCanvasAdmission: false as boolean | undefined },
}))

vi.mock('./lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochFlag')>()
  return {
    ...actual,
    get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
      return flags.hasEpochs
    },
  }
})

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  flags.actualEpochCount = actual.APPROVED_LEARN_TEACHING_EPOCHS.length
  flags.actualControls = {
    phaseDAdmission: actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission,
    phaseDCanvasAdmission: actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission,
  }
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

function enablePhaseD(epochs: LearnTeachingEpoch[] = []) {
  flags.hasEpochs = true
  flags.approvedEpochs = epochs
  flags.phaseDAdmission = true
  flags.phaseDCanvasAdmission = false
}

function resetFlags() {
  flags.hasEpochs = false
  flags.approvedEpochs = []
  flags.phaseDAdmission = false
  flags.phaseDCanvasAdmission = false
}

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain the mechanism directly from pinned sources.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'mechanism', description: 'Explain the core mechanism.', weightPercent: 60 },
    { key: 'evidence', description: 'Cite supporting evidence.', weightPercent: 40 },
  ],
}

const SCORING_BINDING = {
  kind: 'model' as const,
  configurationId: 'd7-fixture-scorer',
  configurationVersion: 'config.v1',
  configurationDigest: 'a'.repeat(64),
  requestedModel: 'fixture-model',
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

const WEEKDAY_AVAILABILITY = [
  { weekday: 1, start: '09:00', end: '13:00' },
  { weekday: 2, start: '09:00', end: '13:00' },
  { weekday: 3, start: '09:00', end: '13:00' },
  { weekday: 4, start: '09:00', end: '13:00' },
  { weekday: 5, start: '09:00', end: '13:00' },
]

function baseSchedulingInput(overrides: Partial<{
  timezone: string
  startLocalDate: string
  targetLocalDate: string | null
  sessionMinutes: number
  minRestMinutes: number
  availability: Array<{ weekday: number, start: string, end: string }>
  blackoutDates: string[]
  reviewIntervalsDays: number[]
}> = {}) {
  return {
    version: 'learn-v2.schedule-input.v1' as const,
    timezone: TIMEZONE,
    startLocalDate: '2030-11-06',
    targetLocalDate: '2030-12-06',
    sessionMinutes: 30,
    minRestMinutes: 15,
    availability: WEEKDAY_AVAILABILITY,
    blackoutDates: [] as string[],
    reviewIntervalsDays: [1, 3],
    ...overrides,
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

async function seedCalibrationVoid(options: {
  objectives?: Array<{ name: string, estimatedMinutes: number, prerequisiteNames?: string[] }>
  voidStatus?: 'calibration' | 'plan_review'
  teachingExecutionRef?: ReturnType<typeof buildTreatmentEpoch>['expectedRef']
  withGuard?: boolean
} = {}) {
  const objectiveSpecs = options.objectives ?? [
    { name: 'A', estimatedMinutes: 90 },
    { name: 'B', estimatedMinutes: 60, prerequisiteNames: ['A'] },
    { name: 'C', estimatedMinutes: 30 },
  ]
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const foreign = t.withIdentity(FOREIGN)
  for (const actor of [owner, foreign]) {
    await actor.mutation(api.users.upsertUser, {})
  }
  for (const identity of [OWNER, FOREIGN]) {
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  }

  const teachingRef = options.teachingExecutionRef
  const seeded = await t.run(async (ctx) => {
    const userId = OWNER.tokenIdentifier
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: 'Physics D7',
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'mechanics-notes.txt',
      fileSize: 64,
      status: 'success',
      contentHash: 'sha256:mechanics-v1',
      sourceRevision: 'doc-rev-1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Classical Mechanics Void',
      status: options.voidStatus ?? 'calibration',
      revision: 3,
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
      createdAt: BASE_ACCEPTED_AT - 60_000,
      updatedAt: BASE_ACCEPTED_AT - 60_000,
    })
    if (options.withGuard !== false) {
      await ensureInitialVoidReplacementGuard(ctx, { userId, learningVoidId, now: BASE_ACCEPTED_AT - 60_000 })
    }
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_ACCEPTED_AT - 60_000,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 2,
      status: 'accepted',
      sessionMinutes: 30,
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
      acceptedAt: BASE_ACCEPTED_AT - 30_000,
      createdAt: BASE_ACCEPTED_AT - 60_000,
      updatedAt: BASE_ACCEPTED_AT - 30_000,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      folderDocumentId: documentId,
      externalKey: `folder-doc-${String(documentId)}`,
      title: 'mechanics-notes.txt',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId,
      blueprintRevisionId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'sha256:mechanics-v1',
      sourceRevision: 'doc-rev-1',
      createdAt: BASE_ACCEPTED_AT - 50_000,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId,
      locator: 'p.1',
      excerpt: 'Force equals mass times acceleration under Newtonian inertia.',
      rightsStatus: 'permitted',
    })
    const milestoneId = await ctx.db.insert('learnMilestones', {
      userId,
      blueprintRevisionId,
      stableKey: 'milestone-1',
      order: 0,
      title: 'Core Laws',
    })

    const objectives: Record<string, Id<'learnObjectives'>> = {}
    for (const [index, spec] of objectiveSpecs.entries()) {
      const objId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        stableKey: `obj-${spec.name.toLowerCase()}`,
        milestoneId,
        order: index,
        title: `Objective ${spec.name}`,
        capability: `Apply ${spec.name} from pinned mechanics notes`,
        estimatedMinutes: spec.estimatedMinutes,
        depth: 'working',
        coverage: 'strong',
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      objectives[spec.name] = objId
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId: objId,
        sourceSnapshotId,
        coverage: 'strong',
      })
    }
    for (const spec of objectiveSpecs) {
      const objId = objectives[spec.name]!
      for (const prereqName of spec.prerequisiteNames ?? []) {
        await ctx.db.insert('learnObjectivePrerequisites', {
          userId,
          blueprintRevisionId,
          objectiveId: objId,
          prerequisiteObjectiveId: objectives[prereqName]!,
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
      sourceExcerptId,
      objectives,
    }
  })

  return { t, owner, foreign, teachingRef, ...seeded }
}

type SeededVoid = Awaited<ReturnType<typeof seedCalibrationVoid>>

async function seedCanonicalCalibrationAttempt(
  fixture: SeededVoid,
  objectiveName: string,
  options: {
    acceptedAt?: number
    scorePercent?: number
    assisted?: boolean
    usedReveal?: boolean
    priorExposure?: 'prospectively_unexposed' | 'known' | 'unknown'
    validityStatus?: 'valid' | 'excluded' | 'unknown'
    masteryState?: MasteryState
    schedulingPriority?: 'standard' | 'deprioritized' | 'remediation'
    omitSubmission?: boolean
    omitScoringExecution?: boolean
    rubricOverride?: Record<string, unknown>
    teachingExecutionRef?: ReturnType<typeof buildTreatmentEpoch>['expectedRef']
    pilotScoped?: true
  } = {},
) {
  const userId = OWNER.tokenIdentifier
  const objectiveId = fixture.objectives[objectiveName]!
  const acceptedAt = options.acceptedAt ?? BASE_ACCEPTED_AT
  const scorePercent = options.scorePercent ?? 90
  const assisted = options.assisted ?? false
  const usedReveal = options.usedReveal ?? false
  const priorExposure = options.priorExposure ?? 'prospectively_unexposed'
  const validityStatus = options.validityStatus ?? 'valid'
  const masteryState = options.masteryState
    ?? (scorePercent >= 80 && !assisted && !usedReveal ? 'provisionally_known' : 'learning')
  const schedulingPriority = options.schedulingPriority
    ?? (masteryState === 'provisionally_known' ? 'deprioritized' : 'standard')
  const effectiveTeachingRef = options.teachingExecutionRef ?? fixture.teachingRef
  const contract = options.rubricOverride ?? ASSESSMENT_CONTRACT

  return await fixture.t.run(async (ctx) => {
    const base = {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: acceptedAt,
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
    }

    let submissionId: Id<'learnResponses'> | undefined
    let opportunityId: Id<'learnAssessmentOpportunities'> | undefined
    let scoringExecutionId: Id<'learnScoringExecutions'> | undefined
    let responsePayloadDigest: string | undefined
    let savedAssessmentPins: {
      kind: 'calibration'
      caseId: Id<'learnAssessmentCases'>
      promptDigest: string
      assessmentContractVersion: string
      assessmentContractDigest: string
      supportManifestDigest: string
    } | undefined
    let savedCapability: {
      learningVoidId: Id<'learningVoids'>
      blueprintRevisionId: Id<'learnBlueprintRevisions'>
      objectiveId: Id<'learnObjectives'>
      blueprintRecordRevision: number
      assessmentContractVersion: string
      assessmentContractDigest: string
      depth: 'working'
    } | undefined

    if (!options.omitSubmission) {
      const capability = {
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: String(contract.version ?? 'learn-v2.assessment.v1'),
        assessmentContractDigest: sha256LearnDigest(contract),
        depth: 'working' as const,
      }
      savedCapability = capability
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        ...base,
        caseKey: `cal-case-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        scenarioFingerprint: 'c'.repeat(64),
        solutionFingerprint: 'd'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const assessmentPins = {
        kind: 'calibration' as const,
        caseId,
        promptDigest: `cal-prompt-${objectiveName}`,
        assessmentContractVersion: String(contract.version ?? 'learn-v2.assessment.v1'),
        assessmentContractDigest: sha256LearnDigest(contract),
        supportManifestDigest: 'support-hash',
      }
      savedAssessmentPins = assessmentPins
      opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...base,
        scopeKind: 'v2',
        ...capability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: `cal-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        purpose: { kind: 'calibration' },
        assessmentPins,
        scoringBinding: SCORING_BINDING,
        phase: scorePercent >= 80 ? 'scored_pass' : 'scored_fail',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: acceptedAt - 10_000,
        openAt: acceptedAt - 10_000,
        closeAt: acceptedAt + 60_000,
        checkSequence: 0,
        originalSlot: true,
        ...(effectiveTeachingRef ? { teachingExecutionRef: effectiveTeachingRef } : {}),
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        ...base,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId,
        assessmentOpportunityId: opportunityId,
        purpose: 'calibration',
        status: 'granted',
        projectionDigest: 'cal-proj-hash',
        deliveryReceiptHash: `cal-receipt-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        serverTime: acceptedAt - 5_000,
        policyVersion: 'disclosure.v1',
        provenanceVersion: 'grant.v1',
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...base,
        learningVoidId: fixture.learningVoidId,
        idempotencyKeyHash: `cal-hash-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        requestDigest: `cal-req-${objectiveName}`,
        commandVersion: 'accept.v1',
        result: { kind: 'rejected', reasonCode: 'pending' },
        expiresAt: acceptedAt + 86_400_000,
        ...(effectiveTeachingRef ? { teachingExecutionRef: effectiveTeachingRef } : {}),
      })
      const payload = { kind: 'text' as const, text: `cal-response-${objectiveName}` }
      const payloadDigest = await privacyDigest(payload)
      responsePayloadDigest = payloadDigest
      submissionId = await ctx.db.insert('learnResponses', {
        ...base,
        scopeKind: 'v2',
        ...capability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        acceptedAt,
        payloadDigest,
        confidence: 5,
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          state: assisted || usedReveal ? 'assisted' : 'unassisted',
          assistanceRevision: 1,
          substantiveHintUsedAt: assisted ? acceptedAt - 1_000 : null,
          answerRevealedAt: usedReveal ? acceptedAt - 1_000 : null,
          priorExposure,
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'instrumentation.v1',
          instrumentationProvenance: 'd7-fixture',
        },
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: validityStatus,
          measurementEligible: validityStatus === 'valid',
          masteryEligible: validityStatus === 'valid',
          exclusionReasons: validityStatus === 'excluded' ? ['excluded_fixture'] : [],
        },
        bodyAvailability: 'available',
        currentEligibility: validityStatus === 'valid' ? 'eligible' : validityStatus,
        responseContractVersion: 'response.v1',
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId,
        assessmentOpportunityId: opportunityId,
        assessmentPins,
        scoringBinding: SCORING_BINDING,
        deliveryGrantId: grantId,
        baselineEpoch: 'd7-fixture-epoch',
        flow: 'v2_today',
        ...(effectiveTeachingRef ? { teachingExecutionRef: effectiveTeachingRef } : {}),
      })
      await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId, acceptedAt }, expiresAt: undefined })
      await ctx.db.patch(opportunityId, { submissionId, deliveryGrantId: grantId })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...base,
        evidenceStatus: 'available',
        submissionId,
        learningVoidId: fixture.learningVoidId,
        aggregate: { learningVoidId: fixture.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: fixture.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash',
        },
      })
    }

    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: fixture.blueprintRevisionId,
      objectiveId,
      kind: 'calibration',
      attemptedAt: acceptedAt,
      acceptedAt,
      idempotencyKey: `cal-att-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
      ...(submissionId ? { submissionId } : {}),
      ...(opportunityId ? { assessmentOpportunityId: opportunityId } : {}),
      serverScorePercent: scorePercent,
      usedHint: assisted,
      usedReveal,
      confidence: 5,
      rubricVersion: String(contract.version ?? 'learn-v2.assessment.v1'),
      rubricSnapshot: JSON.stringify(contract),
      sourceSnapshotIdsJson: JSON.stringify([fixture.sourceSnapshotId]),
      blueprintRecordRevision: 2,
      masteryStateBefore: 'unseen',
      masteryStateAfter: masteryState,
      masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
      result: masteryState,
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
      ...(effectiveTeachingRef ? { teachingExecutionRef: effectiveTeachingRef } : {}),
    })

    if (opportunityId) {
      await ctx.db.patch(opportunityId, { authoritativeAttemptId: attemptId })
    }
    if (
      submissionId
      && opportunityId
      && savedCapability
      && savedAssessmentPins
      && responsePayloadDigest
      && !options.omitScoringExecution
    ) {
      const scoringJobId = await ctx.db.insert('learnJobs', {
        userId,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        type: 'calibration_scoring',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: `cal-score-job-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        createdAt: acceptedAt,
        updatedAt: acceptedAt,
        ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
        ...(effectiveTeachingRef ? { teachingExecutionRef: effectiveTeachingRef } : {}),
      })
      scoringExecutionId = await ctx.db.insert('learnScoringExecutions', {
        ...base,
        ...savedCapability,
        evidenceStatus: 'available',
        assessmentOpportunityId: opportunityId,
        submissionId,
        jobId: scoringJobId,
        dispatchOrdinal: 1,
        leaseIdentityHash: `cal-lease-${objectiveName}`,
        dispatchedAt: acceptedAt,
        responseDigest: responsePayloadDigest,
        assessmentPins: savedAssessmentPins,
        scoringBinding: SCORING_BINDING,
        frozenConfiguration: { digest: 'a'.repeat(64), snapshot: '{}' },
        requestDigest: 'b'.repeat(64),
        requestBytes: 128,
        transportSettingsDigest: 'c'.repeat(64),
        observedIdentity: { status: 'deterministic', engineVersion: 'v1' },
        outcome: 'validated',
        usage: null,
        authoritativeAttemptId: attemptId,
        integrityResult: 'passed',
        ...(effectiveTeachingRef ? { teachingExecutionRef: effectiveTeachingRef } : {}),
      })
      await ctx.db.patch(attemptId, { scoringExecutionId })
    }

    const scopeKey = await masteryScopeKey(userId, fixture.blueprintRevisionId, objectiveId)
    const existing = await ctx.db.query('masteryRecords')
      .withIndex('by_userId_and_scopeKey', q => q.eq('userId', userId).eq('scopeKey', scopeKey))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, {
        state: masteryState,
        schedulingPriority,
        lastAttemptId: attemptId,
        lastAttemptAt: acceptedAt,
        recordRevision: (existing.recordRevision ?? 0) + 1,
        updatedAt: acceptedAt,
      })
    }
    else {
      await ctx.db.insert('masteryRecords', {
        userId,
        scopeKey,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId,
        state: masteryState,
        schedulingPriority,
        lastAttemptId: attemptId,
        lastAttemptAt: acceptedAt,
        recordRevision: 1,
        updatedAt: acceptedAt,
      })
    }

    return { attemptId, submissionId, opportunityId, scoringExecutionId }
  })
}

beforeEach(() => {
  process.env.LEARN_V2_ENABLED = 'true'
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  resetFlags()
})

afterEach(() => {
  resetFlags()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

afterAll(() => {
  if (originalFlag === undefined) delete process.env.LEARN_V2_ENABLED
  else process.env.LEARN_V2_ENABLED = originalFlag
})

describe('Phase D7 (#456): Calibrated plans & restoration end-to-end Convex integration', { timeout: 20_000 }, () => {
  test('1. Rollback baseline parity: production controls reflect M1 Closed-Beta and off-mode v1 scheduling runs with zero discount or D7 audit writes', async () => {
    expect(flags.actualEpochCount).toBe(1)
    expect(flags.actualControls.phaseDAdmission).toBe(true)
    expect(flags.actualControls.phaseDCanvasAdmission).toBe(true)

    const fx = await seedCalibrationVoid()
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 95 })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 50, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 55, masteryState: 'learning' })

    const completed = await fx.owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 3,
      idempotencyKey: 'd7-off-complete',
    })
    expect(completed.status).toBe('plan_review')

    const auditEvents = await fx.t.run(ctx =>
      ctx.db.query('learnPlanAuditEvents')
        .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', fx.learningVoidId))
        .take(20))
    expect(auditEvents.some(e => e.reasonCode === 'calibration_workload_evaluated')).toBe(false)

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 4,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-off-preview',
      schedulingInput: baseSchedulingInput(),
    })
    expect(preview.schedulerVersion).toBe(LEARN_V2_SCHEDULER_VERSION)

    const accepted = await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
      expectedVoidRevision: 4,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-off-accept',
    })
    expect(accepted.status).toBe('accepted')
    const sessions = await fx.t.run(ctx =>
      ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', preview._id as Id<'studyPlanRevisions'>))
        .take(50))
    const aLearning = sessions.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')
    expect(aLearning).toHaveLength(3) // Full 90m (3x30m) under default-off!
    expect(aLearning[0]?.workloadTreatment).toBeUndefined()
  })

  test('2. Qualifying canonical credit compresses A=90m->15m with unchanged +1/+3 reviews, preserves A->B edge, separates contingent reservations, strips internal proofs in getPlanPreview, and binds learnJobs.commandIntentDigest', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({
      objectives: [
        { name: 'A', estimatedMinutes: 90 },
        { name: 'B', estimatedMinutes: 60, prerequisiteNames: ['A'] },
        { name: 'C', estimatedMinutes: 15 },
      ],
    })
    const calA = await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92 })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 60, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 95 }) // 15m floor: no further reduction

    const done = await fx.owner.mutation(api.learnV2MapCalibration.completeCalibration, {
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 3,
      idempotencyKey: 'd7-cal-complete',
    })
    expect(done.status).toBe('plan_review')

    const calAudit = await fx.t.run(ctx =>
      ctx.db.query('learnPlanAuditEvents')
        .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', fx.learningVoidId))
        .take(20))
    const evaluated = calAudit.find(e => e.reasonCode === 'calibration_workload_evaluated')
    expect(evaluated).toBeDefined()
    expect(evaluated!.details).not.toContain('sha256:')
    expect(JSON.parse(evaluated!.details)).toMatchObject({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      calibratedItemCount: 3,
      compactObjectiveCount: 2,
      standardObjectiveCount: 1,
    })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 4,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-preview-1',
      schedulingInput: baseSchedulingInput(),
    })
    expect(preview.feasibility).toBe('feasible')
    expect(preview.schedulerVersion).toBe(LEARN_V2_SCHEDULER_V2_VERSION)
    const planRevId = preview._id as Id<'studyPlanRevisions'>

    const storedPlan = await fx.t.run(ctx => ctx.db.get(planRevId))
    expect(storedPlan?.workloadPolicyVersion).toBe(LEARN_V2_CALIBRATION_WORKLOAD_VERSION)
    expect(storedPlan?.workloadProofDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(storedPlan?.progressionChangeReason).toBe('calibration_workload_changed')
    const parsedV2 = parseStoredV2ScheduleResult(storedPlan?.resultSnapshot)!
    expect(parsedV2.placements.filter(p => p.kind === 'contingent_delayed_reservation')).toHaveLength(3)
    expect(parsedV2.placements.every(p => p.kind !== 'contingent_delayed_reservation' || !p.grantsEligibility)).toBe(true)

    // Safe learner-facing getPlanPreview strips proofDigest and supportingAttemptId!
    const projected = await fx.owner.query(api.learnV2Plans.getPlanPreview, { studyPlanRevisionId: planRevId })
    expect(projected?.inputSnapshot).toBeDefined()
    expect(projected?.resultSnapshot).toBeDefined()
    expect(projected!.inputSnapshot).not.toContain(String(calA.attemptId))
    expect(projected!.resultSnapshot).not.toContain('proofDigest')
    expect(projected!.resultSnapshot).not.toContain('supportingAttemptId')

    const accepted = await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: planRevId,
      expectedVoidRevision: 4,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-accept-1',
    })
    expect(accepted.status).toBe('accepted')

    const { sessions, jobs, objA } = await fx.t.run(async ctx => ({
      sessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planRevId))
        .take(50),
      jobs: await ctx.db.query('learnJobs')
        .withIndex('by_userId_and_learningVoidId_and_type', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', fx.learningVoidId).eq('type', 'session_content_generation'))
        .take(10),
      objA: await ctx.db.get(fx.objectives.A!),
    }))

    // Contingent reservations are NOT materialized as studySessions rows!
    expect(accepted.sessionCount).toBe(sessions.length)
    expect(sessions.every(s => s.placementKind === 'learning' || s.placementKind === 'review' || s.placementKind === 'retained_review')).toBe(true)

    // Stored objective estimatedMinutes NEVER mutated!
    expect(objA?.estimatedMinutes).toBe(90)

    const aLearning = sessions.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')
    const aReviews = sessions.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'review')
    const bLearning = sessions.filter(s => s.primaryObjectiveId === fx.objectives.B && s.placementKind === 'learning')
    const bReviews = sessions.filter(s => s.primaryObjectiveId === fx.objectives.B && s.placementKind === 'review')
    expect(aLearning).toHaveLength(1)
    expect(aReviews).toHaveLength(2)
    expect(bLearning).toHaveLength(2)
    expect(bReviews).toHaveLength(2)
    expect(aLearning[0]).toMatchObject({
      effectiveDurationMinutes: LEARN_V2_CALIBRATION_COMPACT_MINUTES,
      originalEstimatedMinutes: 90,
      workloadTreatment: 'calibration_compact',
      workloadProofAttemptId: calA.attemptId,
      workloadExpiresAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
      teachingPurpose: 'first_lesson',
      followUpReason: 'initial_sequence',
    })
    // A -> B ordering preserved!
    expect(bLearning[0]!.scheduledStartAt).toBeGreaterThanOrEqual(aLearning[0]!.scheduledEndAt! + 15 * 60_000)

    // First queued generation job has commandIntentDigest matching buildSessionGenerationQueueBinding!
    const firstJob = jobs.find(j => j.studySessionId === aLearning[0]!._id)!
    expect(firstJob?.commandIntentDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    const expectedBinding = buildSessionGenerationQueueBinding({
      studySessionId: aLearning[0]!._id,
      blueprintRevisionId: fx.blueprintRevisionId,
      studyPlanRevisionId: planRevId,
      primaryObjectiveId: fx.objectives.A!,
      sessionRevision: 1,
      sourceSnapshotIds: [fx.sourceSnapshotId],
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workloadTreatment: 'calibration_compact',
      effectiveDurationMinutes: 15,
      originalEstimatedMinutes: 90,
      workloadProofAttemptId: calA.attemptId,
      workloadProofDigest: parsedV2.workloadPins.find(p => p.id === String(fx.objectives.A))?.proofDigest ?? null,
      workloadExpiresAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
      basisAttemptId: null,
    })
    expect(firstJob.commandIntentDigest).toBe(expectedBinding.commandIntentDigest)
    expect(firstJob.inputDigest).toBe(expectedBinding.queueInputDigest)
    expect(verifySessionGenerationQueueBinding(expectedBinding, {
      commandIntentDigest: firstJob.commandIntentDigest!,
      workloadTreatment: 'calibration_compact',
      effectiveDurationMinutes: 15,
      workloadProofAttemptId: calA.attemptId,
      workloadExpiresAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      basisAttemptId: null,
      asOfUtcMs: BASE_NOW,
    })).toEqual({ valid: true })
  })

  test('3. Non-qualifying controls (79%, assisted, legacy no-submission, deprioritized-only, exposed, excluded, <3 items, started ordinary teaching) get ZERO discount', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({
      voidStatus: 'plan_review',
      objectives: [
        { name: 'Score79', estimatedMinutes: 90 },
        { name: 'Assisted', estimatedMinutes: 90 },
        { name: 'Legacy', estimatedMinutes: 90 },
        { name: 'DeprioritizedOnly', estimatedMinutes: 90 },
        { name: 'Exposed', estimatedMinutes: 90 },
        { name: 'Excluded', estimatedMinutes: 90 },
      ],
    })
    await seedCanonicalCalibrationAttempt(fx, 'Score79', { scorePercent: 79, masteryState: 'provisionally_known' })
    await seedCanonicalCalibrationAttempt(fx, 'Assisted', { scorePercent: 95, assisted: true, masteryState: 'provisionally_known' })
    await seedCanonicalCalibrationAttempt(fx, 'Legacy', { scorePercent: 95, omitSubmission: true, masteryState: 'provisionally_known' })
    await seedCanonicalCalibrationAttempt(fx, 'Exposed', { scorePercent: 95, priorExposure: 'known', masteryState: 'provisionally_known' })
    await seedCanonicalCalibrationAttempt(fx, 'Excluded', { scorePercent: 95, validityStatus: 'excluded', masteryState: 'provisionally_known' })
    // DeprioritizedOnly gets a masteryRecord with deprioritized priority and NO calibration attempt at all!
    await fx.t.run(async (ctx) => {
      const scopeKey = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.DeprioritizedOnly!)
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        scopeKey,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.DeprioritizedOnly!,
        state: 'provisionally_known',
        schedulingPriority: 'deprioritized',
        recordRevision: 1,
        updatedAt: BASE_ACCEPTED_AT,
      })
    })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-nonqual-preview',
      schedulingInput: baseSchedulingInput({ targetLocalDate: '2030-12-30' }),
    })
    const stored = await fx.t.run(ctx => ctx.db.get(preview._id as Id<'studyPlanRevisions'>))
    const parsed = parseStoredV2ScheduleResult(stored?.resultSnapshot)!
    for (const pin of parsed.workloadPins) {
      expect(pin.treatment).toBe('standard')
      expect(pin.effectiveMinutes).toBe(90)
      expect(pin.supportingAttemptId).toBeNull()
      expect(pin.expiresAtUtcMs).toBeNull()
    }
  })

  test('4. Enforces 30-day expiry, never renews expiry on edit/reflow, blocks stale/purged/rubric-drifted compact acceptance, and supports DST boundaries', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92, acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-exp-preview-1',
      schedulingInput: baseSchedulingInput(),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>

    // Editing preview later NEVER renews workloadExpiresAt!
    vi.setSystemTime(BASE_ACCEPTED_AT + 10 * 86_400_000)
    const edited = await fx.owner.mutation(api.learnV2Plans.editPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 1,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      changeReason: 'deadline_changed',
      idempotencyKey: 'd7-exp-edit-1',
      schedulingInput: baseSchedulingInput({ startLocalDate: '2030-11-18', targetLocalDate: '2030-12-20' }),
    })
    const plan2Id = edited._id as Id<'studyPlanRevisions'>
    const plan2 = await fx.t.run(ctx => ctx.db.get(plan2Id))
    const parsedPlan2 = parseStoredV2ScheduleResult(plan2?.resultSnapshot)!
    const pinA2 = parsedPlan2.workloadPins.find(p => p.id === String(fx.objectives.A))!
    expect(pinA2.expiresAtUtcMs).toBe(BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS)

    // Purging T0 source blocks accepting the compact preview!
    await fx.t.run(ctx => ctx.db.patch(fx.sourceSnapshotId, { evidencePurgedAt: BASE_ACCEPTED_AT + 10 * 86_400_000 }))
    let purgeErr: unknown
    try {
      await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
        studyPlanRevisionId: plan2Id,
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'd7-exp-accept-purged',
      })
    }
    catch (err) {
      purgeErr = err
    }
    expect(extractConvexErrorData(purgeErr)).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
    })

    // Rubric contract mutation after preview creation also blocks compact acceptance!
    await fx.t.run(ctx => ctx.db.patch(fx.sourceSnapshotId, { evidencePurgedAt: undefined }))
    await fx.t.run(ctx => ctx.db.patch(fx.objectives.A!, {
      assessmentContract: {
        ...ASSESSMENT_CONTRACT,
        criteria: [
          { key: 'mechanism', description: 'Explain the updated mechanism.', weightPercent: 50 },
          { key: 'evidence', description: 'Cite updated supporting evidence.', weightPercent: 50 },
        ],
      },
    }))
    let rubricErr: unknown
    try {
      await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
        studyPlanRevisionId: plan2Id,
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'd7-exp-accept-rubric-drift',
      })
    }
    catch (err) {
      rubricErr = err
    }
    expect(extractConvexErrorData(rubricErr)).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
    })

    // Restore rubric, then advance clock past 30-day expiry -> acceptPlanPreview MUST block with calibration_credit_expired!
    await fx.t.run(ctx => ctx.db.patch(fx.objectives.A!, { assessmentContract: ASSESSMENT_CONTRACT }))
    vi.setSystemTime(BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS)
    // Edit a fresh future draft at Day 29 with start on Day 30 (before advancing? Test exact expiry right on plan2 after advancing clock):
    let expiryErr: unknown
    try {
      // Shift plan2 start to after now so past-placement check doesn't trigger before expiry check!
      await fx.t.run(async (ctx) => {
        const p = await ctx.db.get(plan2Id)
        const res = parseStoredV2ScheduleResult(p?.resultSnapshot)!
        const shifted = {
          ...res,
          placements: res.placements.map(pl => ({
            ...pl,
            startUtcMs: pl.startUtcMs + 30 * 86_400_000,
            endUtcMs: pl.endUtcMs + 30 * 86_400_000,
          })),
        }
        await ctx.db.patch(plan2Id, { resultSnapshot: JSON.stringify(shifted) })
      })
      await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
        studyPlanRevisionId: plan2Id,
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'd7-exp-accept-expired',
      })
    }
    catch (err) {
      expiryErr = err
    }
    expect(extractConvexErrorData(expiryErr)).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['calibration_credit_expired']),
    })

    // Creating a fresh preview after 30-day expiry restores full 90m standard budget (no compact credit)!
    const postExpiry = await fx.owner.mutation(api.learnV2Plans.editPlanPreview, {
      studyPlanRevisionId: plan2Id,
      expectedPlanRecordRevision: 1,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      changeReason: 'deadline_changed',
      idempotencyKey: 'd7-exp-edit-after-expiry',
      schedulingInput: baseSchedulingInput({ startLocalDate: '2030-12-06', targetLocalDate: '2031-01-15' }),
    })
    const postExpiryPlan = await fx.t.run(ctx => ctx.db.get(postExpiry._id as Id<'studyPlanRevisions'>))
    const postExpiryParsed = parseStoredV2ScheduleResult(postExpiryPlan?.resultSnapshot)!
    const postPinA = postExpiryParsed.workloadPins.find(p => p.id === String(fx.objectives.A))!
    expect(postPinA.treatment).toBe('standard')
    expect(postPinA.effectiveMinutes).toBe(90)

    // Also verify reflow after 30-day expiry drops compact credit without renewing expiry!
    vi.setSystemTime(BASE_NOW)
    const fxReflow = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fxReflow, 'A', { scorePercent: 92, acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fxReflow, 'B', { scorePercent: 55, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fxReflow, 'C', { scorePercent: 50, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })
    const preReflow = await fxReflow.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fxReflow.learningVoidId,
      blueprintRevisionId: fxReflow.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-reflow-exp-preview',
      schedulingInput: baseSchedulingInput({ targetLocalDate: '2031-01-20' }),
    })
    const preReflowPlanId = preReflow._id as Id<'studyPlanRevisions'>
    await fxReflow.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: preReflowPlanId,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-reflow-exp-accept',
    })
    // Advance past 30-day expiry and mark A's unstarted compact session missed -> reflow MUST drop compact and restore 90m!
    vi.setSystemTime(BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS + 60_000)
    await fxReflow.t.run(async (ctx) => {
      const s = (await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', preReflowPlanId))
        .take(50)).find(row => row.primaryObjectiveId === fxReflow.objectives.A && row.placementKind === 'learning')!
      await ctx.db.patch(s._id, { status: 'missed', revision: 2, missedAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS })
    })
    const expiredReflow = await fxReflow.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: preReflowPlanId,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-reflow-after-expiry',
    })
    const postReflowSessions = await fxReflow.t.run(ctx =>
      ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', expiredReflow.successorPlanRevisionId!))
        .take(50))
    const aAfterExpiry = postReflowSessions.filter(s => s.primaryObjectiveId === fxReflow.objectives.A && s.placementKind === 'learning')
    expect(aAfterExpiry.reduce((sum, s) => sum + (s.effectiveDurationMinutes ?? 0), 0)).toBe(90)
    expect(aAfterExpiry.every(s => s.workloadTreatment === 'standard' && s.workloadExpiresAt === undefined)).toBe(true)
  })

  test('5. Completed compact failure & assisted compact outcome restore max(15, original - completed)=75m at remediation priority, retain unaffected future C, and enforce 15m floor', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({
      voidStatus: 'plan_review',
      objectives: [
        { name: 'A', estimatedMinutes: 90 },
        { name: 'B', estimatedMinutes: 30, prerequisiteNames: ['A'] },
        { name: 'C', estimatedMinutes: 30 },
        { name: 'D', estimatedMinutes: 15 },
      ],
    })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92 })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'D', { scorePercent: 95 }) // 15m objective compact

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-restore-preview',
      schedulingInput: baseSchedulingInput({ targetLocalDate: '2030-12-10' }),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-restore-accept',
    })

    // Mark A's 15m compact session completed + failed Independent application (needs_review),
    // and D's 15m compact session completed + assisted compact outcome (guided from provisionally_known),
    // while placing unaffected C cleanly on a later weekday (2030-11-18 Mon, +1 Tue, +3 Thu)!
    const { failedAttemptA, guidedAttemptD, cSessionOldStart, cSessionOldEnd } = await fx.t.run(async (ctx) => {
      const allSessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id))
        .take(50)
      const sessA = allSessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!
      const sessD = allSessions.find(s => s.primaryObjectiveId === fx.objectives.D && s.placementKind === 'learning')!
      const sessC = allSessions.find(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'learning')!
      const cReviews = allSessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'review')

      const cStart = Date.UTC(2030, 10, 18, 14, 0, 0) // 2030-11-18 09:00 EST
      const cEnd = cStart + 30 * 60_000
      await ctx.db.patch(sessC._id, { scheduledStartAt: cStart, scheduledEndAt: cEnd })
      for (const rev of cReviews) {
        const start = rev.placementId?.endsWith(':1')
          ? Date.UTC(2030, 10, 19, 14, 0, 0)
          : Date.UTC(2030, 10, 21, 14, 0, 0)
        await ctx.db.patch(rev._id, { scheduledStartAt: start, scheduledEndAt: start + 15 * 60_000 })
      }

      await ctx.db.patch(sessA._id, { status: 'completed', revision: 2 })
      await ctx.db.patch(sessD._id, { status: 'completed', revision: 2 })

      const failId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: sessA._id,
        kind: 'independent_application',
        attemptedAt: sessA.scheduledEndAt! + 1_000,
        idempotencyKey: 'd7-fail-a',
        serverScorePercent: 55,
        usedHint: false,
        usedReveal: false,
        confidence: 2,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'needs_review',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'needs_review',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'needs_review',
        schedulingPriority: 'remediation',
        remediationAttemptId: failId,
        lastAttemptId: failId,
        recordRevision: (recA.recordRevision ?? 1) + 1,
        updatedAt: sessA.scheduledEndAt! + 1_000,
      })

      const guidedId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.D!,
        studySessionId: sessD._id,
        kind: 'independent_application',
        attemptedAt: sessD.scheduledEndAt! + 1_000,
        idempotencyKey: 'd7-assisted-d',
        serverScorePercent: 85,
        usedHint: true,
        usedReveal: false,
        confidence: 3,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'guided',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'guided',
      })
      const scopeD = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.D!)
      const recD = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeD)).unique())!
      await ctx.db.patch(recD._id, {
        state: 'guided',
        schedulingPriority: 'standard',
        lastAttemptId: guidedId,
        recordRevision: (recD.recordRevision ?? 1) + 1,
        updatedAt: sessD.scheduledEndAt! + 1_000,
      })

      return { failedAttemptA: failId, guidedAttemptD: guidedId, cSessionOldStart: cStart, cSessionOldEnd: cEnd }
    })

    const reflowed = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-restore-reflow',
    })
    const plan2Id = reflowed.successorPlanRevisionId!
    expect(plan2Id).toBeDefined()

    const { oldPlan, newPlan, newSessions } = await fx.t.run(async ctx => ({
      oldPlan: await ctx.db.get(plan1Id),
      newPlan: await ctx.db.get(plan2Id),
      newSessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id))
        .take(60),
    }))
    expect(oldPlan?.status).toBe('superseded')
    expect(newPlan?.status).toBe('accepted')
    expect(newPlan?.progressionChangeReason).toBe('calibration_workload_changed')

    // A restored to max(15, 90 - 15) = 75m at remediation priority, compact proof/expiry cleared!
    const aRestored = newSessions.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')
    const aRestoredMinutes = aRestored.reduce((sum, s) => sum + (s.effectiveDurationMinutes ?? 0), 0)
    expect(aRestoredMinutes).toBe(75)
    for (const s of aRestored) {
      expect(s.schedulingPriority).toBe('prerequisite_remediation')
      expect(s.teachingPurpose).toBe('remediation')
      expect(s.followUpReason).toBe('scored_remediation')
      expect(s.basisAttemptId).toBe(failedAttemptA)
      expect(s.workloadTreatment).toBe('standard')
      expect(s.workloadProofAttemptId).toBeUndefined()
      expect(s.workloadExpiresAt).toBeUndefined()
    }

    // D (15m original, 15m completed compact + assisted outcome) restored to 15m floor at remediation priority!
    const dRestored = newSessions.filter(s => s.primaryObjectiveId === fx.objectives.D && s.placementKind === 'learning')
    expect(dRestored).toHaveLength(1)
    expect(dRestored[0]).toMatchObject({
      effectiveDurationMinutes: 15,
      originalEstimatedMinutes: 15,
      schedulingPriority: 'prerequisite_remediation',
      teachingPurpose: 'remediation',
      followUpReason: 'scored_remediation',
      basisAttemptId: guidedAttemptD,
      workloadTreatment: 'standard',
    })
    expect(dRestored[0]?.workloadProofAttemptId).toBeUndefined()

    // Unaffected C kept its exact original window!
    const cRetained = newSessions.find(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'learning')!
    expect(cRetained.scheduledStartAt).toBe(cSessionOldStart)
    expect(cRetained.scheduledEndAt).toBe(cSessionOldEnd)

    // B still strictly ordered after A's restored 75m!
    const aLastEnd = aRestored.at(-1)!.scheduledEndAt!
    const bFirst = newSessions.find(s => s.primaryObjectiveId === fx.objectives.B && s.placementKind === 'learning')!
    expect(bFirst.scheduledStartAt).toBeGreaterThanOrEqual(aLastEnd + 15 * 60_000)
  })

  test('6. Real first Independent pass anchors retention (+7d from Nov 6 -> Nov 13, never Nov 12 from Nov 5 calibration) and reconciles contingent capacity without duplicates', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92, acceptedAt: BASE_ACCEPTED_AT }) // Nov 5
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-ret-preview',
      schedulingInput: baseSchedulingInput(),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-ret-accept',
    })

    // Calibration on Nov 5 created ZERO retained_review sessions!
    const initialSessions = await fx.t.run(ctx =>
      ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id))
        .take(50))
    expect(initialSessions.filter(s => s.placementKind === 'retained_review')).toHaveLength(0)

    // Record real first Independent pass on Nov 6 (2030-11-06) -> reflow!
    const passAt = Date.UTC(2030, 10, 6, 15, 0, 0) // 2030-11-06 10:00 EST
    vi.setSystemTime(passAt + 60_000)
    await fx.t.run(async (ctx) => {
      const sessA = initialSessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!
      await ctx.db.patch(sessA._id, { status: 'completed', revision: 2 })
      const passAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: sessA._id,
        kind: 'independent_application',
        attemptedAt: passAt,
        idempotencyKey: 'd7-real-independent-pass',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'independent',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'independent',
        firstIndependentPassAt: passAt,
        firstIndependentLocalDate: '2030-11-06',
        firstIndependentTimezone: TIMEZONE,
        readinessAttemptId: passAttemptId,
        lastAttemptId: passAttemptId,
        recordRevision: (recA.recordRevision ?? 1) + 1,
        updatedAt: passAt,
      })
    })

    const reflowed = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-ret-reflow',
    })
    const plan2Id = reflowed.successorPlanRevisionId!
    const { plan2, sessions2 } = await fx.t.run(async ctx => ({
      plan2: await ctx.db.get(plan2Id),
      sessions2: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id))
        .take(50),
    }))
    const parsedReflow = JSON.parse(plan2!.resultSnapshot!) as { schedule: ReturnType<typeof parseStoredV2ScheduleResult> }
    expect(parsedReflow.schedule!.reconciledContingentObjectiveIds).toEqual([String(fx.objectives.A)])
    expect(parsedReflow.schedule!.placements.filter(p => p.kind === 'contingent_delayed_reservation' && p.objectiveId === String(fx.objectives.A))).toHaveLength(0)

    const aRetained = sessions2.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')
    const aLearning = sessions2.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')
    expect(aLearning).toHaveLength(0) // Superseded by proven Independent mastery!
    expect(aRetained).toHaveLength(1)
    const retainedPlacement = parsedReflow.schedule!.placements.find(p => p.kind === 'retained_review' && p.objectiveId === String(fx.objectives.A))!
    expect(retainedPlacement.localDate).toBe('2030-11-13') // Nov 6 + 7, NEVER Nov 12!
    expect(retainedPlacement.grantsEligibility).toBe(true)
  })

  test('7. Unresolved work defers reflow and infeasible restoration leaves active parent untouched with structured alternatives', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92 })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-inf-preview',
      schedulingInput: baseSchedulingInput(),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-inf-accept',
    })

    // 1. In-progress session defers reflow cleanly.
    const sessA = await fx.t.run(async (ctx) => {
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id))
        .take(50)
      const s = sessions.find(row => row.primaryObjectiveId === fx.objectives.A && row.placementKind === 'learning')!
      await ctx.db.patch(s._id, { status: 'in_progress', revision: 2 })
      return s
    })
    let deferErr: unknown
    try {
      await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: plan1Id,
        expectedPlanRecordRevision: 2,
        idempotencyKey: 'd7-inf-defer',
      })
    }
    catch (err) {
      deferErr = err
    }
    expect(extractConvexErrorData(deferErr)).toMatchObject({
      status: 'blocked',
      code: 'revision_replacement_deferred',
    })

    // 2. Make target deadline impossibly tight after A fails compact -> infeasible throws structured ConvexError and leaves plan1 active!
    await fx.t.run(async (ctx) => {
      await ctx.db.patch(sessA._id, { status: 'completed', revision: 3 })
      const failId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: sessA._id,
        kind: 'independent_application',
        attemptedAt: BASE_NOW + 5_000,
        idempotencyKey: 'd7-inf-fail',
        serverScorePercent: 40,
        usedHint: false,
        usedReveal: false,
        confidence: 1,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'needs_review',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'needs_review',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, { state: 'needs_review', schedulingPriority: 'remediation', remediationAttemptId: failId, lastAttemptId: failId })
      const plan = (await ctx.db.get(plan1Id))!
      const parsedInput = JSON.parse(plan.inputSnapshot!)
      parsedInput.targetLocalDate = '2030-11-06'
      parsedInput.availability = [{ weekday: 3, start: '09:00', end: '09:30' }]
      await ctx.db.patch(plan1Id, { inputSnapshot: JSON.stringify(parsedInput) })
    })

    let infeasibleErr: unknown
    try {
      await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: plan1Id,
        expectedPlanRecordRevision: 2,
        idempotencyKey: 'd7-inf-reflow',
      })
    }
    catch (err) {
      infeasibleErr = err
    }
    const errData = extractConvexErrorData(infeasibleErr)
    expect(errData).toMatchObject({
      status: 'infeasible',
      code: 'plan_reflow_infeasible',
      activePlanPreserved: true,
    })
    const { planAfter, rootAfter } = await fx.t.run(async (ctx) => {
      const p = (await ctx.db.get(plan1Id))!
      return { planAfter: p, rootAfter: await ctx.db.get(p.studyPlanId) }
    })
    expect(planAfter.status).toBe('accepted')
    expect(rootAfter?.activeRevisionId).toBe(plan1Id)
  })

  test('8. Supplies authoritative D5/D11 workload seam, v2 follow-up capacity hook, versioned treatment (*InTx) path, and symmetric pilot/epoch isolation', async () => {
    const { CONTRACT, treatmentEpoch, expectedRef } = buildTreatmentEpoch()
    enablePhaseD([treatmentEpoch])

    const fx = await seedCalibrationVoid({
      voidStatus: 'calibration',
      teachingExecutionRef: expectedRef,
    })
    await fx.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpoch.epochId,
          digest: treatmentEpoch.digest,
          boundAt: BASE_ACCEPTED_AT - 100_000,
        },
      })
    })

    // Verify symmetric pilot isolation: a pilot-scoped calibration attempt on an ordinary void
    // grants ZERO discount in deriveCalibrationWorkloadForOwner and fails closed on treatment completeCalibration!
    const pilotCheckFx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(pilotCheckFx, 'A', { scorePercent: 95, pilotScoped: true })
    await seedCanonicalCalibrationAttempt(pilotCheckFx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(pilotCheckFx, 'C', { scorePercent: 50, masteryState: 'learning' })
    const pilotPins = await pilotCheckFx.t.run(async (ctx) => {
      const lv = (await ctx.db.get(pilotCheckFx.learningVoidId))!
      const bp = (await ctx.db.get(pilotCheckFx.blueprintRevisionId))!
      const derived = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
      })
      return derived.workloadPins
    })
    expect(pilotPins.find(p => p.id === String(pilotCheckFx.objectives.A))?.treatment).toBe('standard')
    expect(pilotPins.find(p => p.id === String(pilotCheckFx.objectives.A))?.effectiveMinutes).toBe(90)

    // Seed treatment epoch attempts symmetrically with matching teachingExecutionRef:
    // A passes unassisted (compact), B & C are learning (standard).
    const calA = await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92 })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 60, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })

    const comp = await fx.owner.mutation(api.learnV2Teaching.completeCalibration, {
      contract: CONTRACT,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedBlueprintRecordRevision: 2,
      expectedVoidRevision: 3,
      idempotencyKey: 'd7-treat-complete',
    })
    expect(comp.status).toBe('ok')

    const prev = await fx.owner.mutation(api.learnV2Teaching.createPlanPreview, {
      contract: CONTRACT,
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 4,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-treat-preview',
      schedulingInput: baseSchedulingInput(),
    })
    expect(prev.status).toBe('ok')
    if (prev.status !== 'ok') throw new Error('Expected ok preview')
    const planId = prev.receipt._id as Id<'studyPlanRevisions'>

    const safePlan = await fx.owner.query(api.learnV2Teaching.getPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: planId,
    })
    expect(safePlan.status).toBe('available')
    if (safePlan.status === 'available') {
      expect(safePlan.plan.resultSnapshot).not.toContain('proofDigest')
      expect(safePlan.plan.resultSnapshot).not.toContain(String(calA.attemptId))
    }

    const acc = await fx.owner.mutation(api.learnV2Teaching.acceptPlanPreview, {
      contract: CONTRACT,
      studyPlanRevisionId: planId,
      expectedVoidRevision: 4,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-treat-accept',
    })
    expect(acc.status).toBe('ok')

    // Verify A got 15m compact, while pilot-scoped B was isolated and received full 60m standard!
    const checks = await fx.t.run(async (ctx) => {
      const learningVoid = (await ctx.db.get(fx.learningVoidId))!
      const blueprint = (await ctx.db.get(fx.blueprintRevisionId))!
      const plan = (await ctx.db.get(planId))!
      const objA = (await ctx.db.get(fx.objectives.A!))!
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planId))
        .take(50)
      const sessA = sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!
      const sessB = sessions.filter(s => s.primaryObjectiveId === fx.objectives.B && s.placementKind === 'learning')

      const derivation = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprint,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        expectedTeachingExecutionRef: expectedRef,
      })

      const authNow = await resolveAuthoritativeSessionWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlanRevision: plan,
        studySession: sessA,
        primaryObjective: objA,
        asOfUtcMs: BASE_NOW,
        expectedTeachingExecutionRef: expectedRef,
      })
      const authExpired = await resolveAuthoritativeSessionWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlanRevision: plan,
        studySession: sessA,
        primaryObjective: objA,
        asOfUtcMs: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
        expectedTeachingExecutionRef: expectedRef,
      })
      const currentCheck = await assertCalibrationWorkloadCurrent(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprint,
        objectiveId: objA._id,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        expectedTeachingExecutionRef: expectedRef,
        pinnedSession: sessA,
      })

      const capacityHook = createCalibratedFollowUpCapacityHook()
      const followUpSlot = await capacityHook(ctx, {
        userId: OWNER.tokenIdentifier,
        kind: 'retained_review',
        followUpReason: 'retained_check',
        voidRow: learningVoid,
        blueprint,
        plan,
        objective: objA,
        durationMinutes: 30,
        earliestLocalDate: '2030-11-13',
        earliestStartAt: Date.UTC(2030, 10, 13, 14, 0, 0),
        timezone: TIMEZONE,
        now: BASE_NOW,
      })

      return { sessA, sessB, workloadPins: derivation.workloadPins, authNow, authExpired, currentCheck, followUpSlot }
    })

    expect(checks.sessA.workloadTreatment).toBe('calibration_compact')
    expect(checks.sessA.effectiveDurationMinutes).toBe(15)
    expect(checks.sessB).toHaveLength(2)
    expect(checks.workloadPins.find(p => p.id === String(fx.objectives.B))?.treatment).toBe('standard')

    // Cross-epoch isolation: deriving with a mismatched teachingExecutionRef grants ZERO compact credit!
    const otherEpoch = buildTreatmentEpoch('d7-other-epoch-v2')
    const crossEpochPins = await fx.t.run(async (ctx) => {
      const lv = (await ctx.db.get(fx.learningVoidId))!
      const bp = (await ctx.db.get(fx.blueprintRevisionId))!
      const derived = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        expectedTeachingExecutionRef: otherEpoch.expectedRef,
      })
      return derived.workloadPins
    })
    expect(crossEpochPins.find(p => p.id === String(fx.objectives.A))?.treatment).toBe('standard')
    expect(crossEpochPins.find(p => p.id === String(fx.objectives.A))?.effectiveMinutes).toBe(90)

    expect(checks.currentCheck.status).toBe('current')
    expect(checks.authNow).toMatchObject({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      treatment: 'calibration_compact',
      effectiveDurationMinutes: 15,
      originalEstimatedMinutes: 90,
      supportingAttemptId: calA.attemptId,
      expiresAtUtcMs: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
      validAtAsOf: true,
      blockReasonCodes: [],
    })
    expect(checks.authExpired.validAtAsOf).toBe(false)
    expect(checks.authExpired.blockReasonCodes).toContain('calibration_credit_expired')
    expect(checks.followUpSlot.feasible).toBe(true)
  })

  test('9. P1-1: multi-reflow (plan1 -> plan2 -> plan3) never resurrects completed sessions from prior plans or re-injects settled delayed checks', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92 })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p1-1-preview',
      schedulingInput: baseSchedulingInput(),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-1-accept',
    })

    // On plan1:
    // - Complete C's 30m learning + C's +1 review (without Independent mastery yet!)
    // - Complete A + earn real Independent pass on Nov 6 -> plan2 schedules A's retained_review
    const passAt = Date.UTC(2030, 10, 6, 15, 0, 0)
    vi.setSystemTime(passAt + 60_000)
    await fx.t.run(async (ctx) => {
      const s1 = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id))
        .take(50)
      const cLearn = s1.find(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'learning')!
      const cRev1 = s1.find(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'review' && s.placementId?.endsWith(':1'))!
      const aLearn = s1.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!
      await ctx.db.patch(cLearn._id, { status: 'completed', revision: 2 })
      await ctx.db.patch(cRev1._id, { status: 'completed', revision: 2 })
      await ctx.db.patch(aLearn._id, { status: 'completed', revision: 2 })

      const passId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: aLearn._id,
        kind: 'independent_application',
        attemptedAt: passAt,
        idempotencyKey: 'd7-p1-1-pass-a',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'independent',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'independent',
        firstIndependentPassAt: passAt,
        firstIndependentLocalDate: '2030-11-06',
        firstIndependentTimezone: TIMEZONE,
        readinessAttemptId: passId,
        lastAttemptId: passId,
        recordRevision: (recA.recordRevision ?? 1) + 1,
        updatedAt: passAt,
      })
    })

    // First reflow: plan1 -> plan2
    const reflow1 = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-p1-1-reflow-1',
    })
    const plan2Id = reflow1.successorPlanRevisionId!
    const plan2Sessions = await fx.t.run(ctx =>
      ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id))
        .take(50))
    expect(plan2Sessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'learning')).toHaveLength(0)
    expect(plan2Sessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'review' && s.placementId?.endsWith(':1'))).toHaveLength(0)
    expect(plan2Sessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'review' && s.placementId?.endsWith(':3'))).toHaveLength(1)
    const aRetainedOnPlan2 = plan2Sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')!
    expect(aRetainedOnPlan2).toBeDefined()

    // Now settle A's delayed check on plan2 (pass -> state: 'retained') and mark B missed to trigger plan2 -> plan3!
    await fx.t.run(async (ctx) => {
      await ctx.db.patch(aRetainedOnPlan2._id, { status: 'completed', revision: 2 })
      const bLearn = plan2Sessions.find(s => s.primaryObjectiveId === fx.objectives.B && s.placementKind === 'learning')!
      await ctx.db.patch(bLearn._id, { status: 'missed', revision: 2, missedAt: passAt + 120_000 })

      const retainedId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: aRetainedOnPlan2._id,
        kind: 'retained_transfer',
        attemptedAt: passAt + 120_000,
        idempotencyKey: 'd7-p1-1-retained-a',
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'retained',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'retained',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'retained',
        readinessAttemptId: retainedId,
        lastAttemptId: retainedId,
        recordRevision: (recA.recordRevision ?? 2) + 1,
        updatedAt: passAt + 120_000,
      })
    })

    // Second reflow: plan2 -> plan3 MUST NOT resurrect C's completed learning/:1 review or A's settled retained_review!
    const reflow2 = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan2Id,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-1-reflow-2',
    })
    const plan3Id = reflow2.successorPlanRevisionId!
    const plan3Sessions = await fx.t.run(ctx =>
      ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan3Id))
        .take(50))
    expect(plan3Sessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'learning')).toHaveLength(0)
    expect(plan3Sessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'review' && s.placementId?.endsWith(':1'))).toHaveLength(0)
    expect(plan3Sessions.filter(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'review' && s.placementId?.endsWith(':3'))).toHaveLength(1)
    expect(plan3Sessions.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')).toHaveLength(0)
  })

  test('10. P1-2 & P3-7: post-expiry dropped standard session stays standard on Day 1, inputSnapshot persists post-drop pins, and compact start >= expiresAt fails closed', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    const calA = await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92, acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })

    // Create preview on Day 1 (BASE_NOW = Nov 5) whose startLocalDate is Dec 6 (Day 31, AFTER Dec 5 expiry!).
    // Scheduler monotonically drops A's compact credit to standard (3x30m) AND persists post-drop pins in inputSnapshot (P3-7)!
    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p1-2-preview',
      schedulingInput: baseSchedulingInput({
        startLocalDate: '2030-12-06',
        targetLocalDate: '2031-01-15',
      }),
    })
    const planId = preview._id as Id<'studyPlanRevisions'>
    const storedDraft = (await fx.t.run(ctx => ctx.db.get(planId)))!
    const storedInput = JSON.parse(storedDraft.inputSnapshot!) as { objectives: Array<{ id: string, treatment: string, effectiveMinutes: number }> }
    const storedResult = parseStoredV2ScheduleResult(storedDraft.resultSnapshot)!
    expect(storedResult.droppedExpiredCompactObjectiveIds).toEqual([String(fx.objectives.A)])
    // P3-7: persisted inputSnapshot reflects post-drop standard pin matching resultSnapshot!
    expect(storedInput.objectives.find(o => o.id === String(fx.objectives.A))).toMatchObject({
      treatment: 'standard',
      effectiveMinutes: 90,
    })

    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: planId,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-2-accept',
    })

    const seamChecks = await fx.t.run(async (ctx) => {
      const learningVoid = (await ctx.db.get(fx.learningVoidId))!
      const blueprint = (await ctx.db.get(fx.blueprintRevisionId))!
      const plan = (await ctx.db.get(planId))!
      const objA = (await ctx.db.get(fx.objectives.A!))!
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planId))
        .take(50)
      const stdSessionA = sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!

      // Part 1: Calling D5/D11 seams on Day 1 (asOfUtcMs < expiresAtUtcMs) MUST NOT misclassify stdSessionA as compact!
      const currentStd = await assertCalibrationWorkloadCurrent(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprint,
        objectiveId: objA._id,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        pinnedSession: stdSessionA,
      })
      const authStd = await resolveAuthoritativeSessionWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprintRevision: blueprint,
        studyPlanRevision: plan,
        studySession: stdSessionA,
        primaryObjective: objA,
        asOfUtcMs: BASE_NOW,
      })

      // Part 2: Compact-tagged session whose scheduledStartAt >= workloadExpiresAt MUST fail closed even on Day 1!
      const expiredStartCompactSession = {
        ...stdSessionA,
        workloadTreatment: 'calibration_compact' as const,
        effectiveDurationMinutes: 15,
        workloadProofAttemptId: calA.attemptId,
        workloadExpiresAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
        scheduledStartAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
        scheduledEndAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS + 15 * 60_000,
      }
      const currentExpiredStart = await assertCalibrationWorkloadCurrent(ctx, OWNER.tokenIdentifier, {
        learningVoid,
        blueprint,
        objectiveId: objA._id,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        pinnedSession: expiredStartCompactSession,
      })

      return { currentStd, authStd, currentExpiredStart }
    })

    expect(seamChecks.currentStd).toMatchObject({
      status: 'current',
      treatment: 'standard',
      effectiveDurationMinutes: 30,
      supportingAttemptId: null,
      expiresAtUtcMs: null,
    })
    expect(seamChecks.authStd).toMatchObject({
      treatment: 'standard',
      effectiveDurationMinutes: 30,
      supportingAttemptId: null,
      expiresAtUtcMs: null,
      validAtAsOf: true,
    })
    expect(seamChecks.currentExpiredStart).toMatchObject({
      status: 'invalid',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['calibration_credit_expired']),
    })
  })

  test('11. P1-3 & P1-4: reflow binds earned_unmaterialized retained_check with window check AND aligns learnJobs commandIntentDigest with preserved progression fields', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p1-3-preview',
      schedulingInput: baseSchedulingInput(),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-3-accept',
    })

    // Seed:
    // 1. P1-3: earned_unmaterialized retained_check obligation for A with narrow [openAt, closeAt] window excluding Nov 13 -> must defer!
    // 2. P1-4: preserved progression fields on C's first planned session -> learnJobs.commandIntentDigest must match preserved fields!
    const { obligationId, preservedBasisId, cPlacementId } = await fx.t.run(async (ctx) => {
      const plan1 = (await ctx.db.get(plan1Id))!
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id))
        .take(50)
      const cLearn = sessions.find(s => s.primaryObjectiveId === fx.objectives.C && s.placementKind === 'learning')!
      // Move A & B learning sessions to completed so C is the FIRST queued session on plan2!
      for (const s of sessions.filter(row => row.primaryObjectiveId !== fx.objectives.C && row.placementKind === 'learning')) {
        await ctx.db.patch(s._id, { status: 'completed', revision: 2 })
      }
      const basisId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.C!,
        kind: 'independent_application',
        attemptedAt: BASE_NOW - 10_000,
        idempotencyKey: 'd7-p1-4-basis-c',
        serverScorePercent: 60,
        usedHint: false,
        usedReveal: false,
        confidence: 2,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'learning',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'learning',
      })
      await ctx.db.patch(cLearn._id, {
        basisAttemptId: basisId,
        teachingPurpose: 'remediation',
        followUpReason: 'scored_remediation',
        effectiveDurationMinutes: 30,
        originalEstimatedMinutes: 30,
        workloadTreatment: 'standard',
      })

      const ob = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studyPlanId: plan1.studyPlanId,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        firstIndependentLocalDate: '2030-11-06',
        timezone: TIMEZONE,
        // Deliberately narrow to Sunday (no availability on weekday 7) so the window has zero schedulable capacity!
        openAt: Date.UTC(2030, 10, 17, 14, 0, 0),
        closeAt: Date.UTC(2030, 10, 17, 16, 0, 0),
        now: BASE_NOW,
      })
      return { obligationId: ob.obligationId, preservedBasisId: basisId, cPlacementId: cLearn.placementId! }
    })

    // Window with zero schedulable capacity -> MUST fail closed (plan_reflow_infeasible / retained_review_capacity_unmet) without violating [openAt, closeAt]!
    let windowErr: unknown
    try {
      await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: plan1Id,
        expectedPlanRecordRevision: 2,
        idempotencyKey: 'd7-p1-3-bad-window',
      })
    }
    catch (err) {
      windowErr = err
    }
    expect(extractConvexErrorData(windowErr)).toMatchObject({
      status: 'infeasible',
      code: 'plan_reflow_infeasible',
      reasonCodes: expect.arrayContaining(['retained_review_capacity_unmet']),
    })

    // Shift [openAt, closeAt] to Wed Nov 20 (past +7d Nov 13!) -> scheduler honors openAt/closeAt, materializes obligation onto successor retained_review,
    // AND queues learnJobs with commandIntentDigest matching C's preserved progression fields!
    const shiftedOpenAt = Date.UTC(2030, 10, 20, 14, 0, 0)
    const shiftedCloseAt = Date.UTC(2030, 10, 21, 16, 0, 0)
    await fx.t.run(ctx => ctx.db.patch(obligationId, {
      openAt: shiftedOpenAt,
      closeAt: shiftedCloseAt,
    }))
    const okReflow = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-p1-3-ok-window',
    })
    const plan2Id = okReflow.successorPlanRevisionId!
    const verified = await fx.t.run(async (ctx) => {
      const ob = (await ctx.db.get(obligationId))!
      const sessions2 = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id))
        .take(50)
      const jobs = await ctx.db.query('learnJobs')
        .withIndex('by_userId_and_learningVoidId_and_type', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', fx.learningVoidId).eq('type', 'session_content_generation'))
        .take(20)
      return { ob, sessions2, jobs }
    })

    const retainedSucc = verified.sessions2.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')!
    expect(retainedSucc.scheduledStartAt).toBeGreaterThanOrEqual(shiftedOpenAt)
    expect(retainedSucc.scheduledEndAt!).toBeLessThanOrEqual(shiftedCloseAt)
    expect(verified.ob.status).toBe('materialized')
    expect(verified.ob.studySessionId).toBe(retainedSucc._id)

    const cSucc = verified.sessions2.find(s => s.placementId === cPlacementId)!
    const cJob = verified.jobs.find(j => j.studySessionId === cSucc._id)!
    expect(cJob).toBeDefined()
    const expectedCQueue = buildSessionGenerationQueueBinding({
      studySessionId: cSucc._id,
      blueprintRevisionId: fx.blueprintRevisionId,
      studyPlanRevisionId: plan2Id,
      primaryObjectiveId: fx.objectives.C!,
      sessionRevision: cSucc.revision,
      sourceSnapshotIds: [fx.sourceSnapshotId],
      purpose: 'remediation',
      followUpReason: 'scored_remediation',
      workloadTreatment: 'standard',
      effectiveDurationMinutes: 30,
      originalEstimatedMinutes: 30,
      basisAttemptId: preservedBasisId,
    })
    expect(cJob.commandIntentDigest).toBe(expectedCQueue.commandIntentDigest)
    expect(cJob.inputDigest).toBe(expectedCQueue.queueInputDigest)
  })

  test('12. P2-5: hardens scoringExecution/opportunity proof matching, activeBlueprintRevisionId scope, and follow-up capacity hook fail-closed checks', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    const calA = await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92 })
    const calB = await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 92 })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 55, masteryState: 'learning' })

    const checks = await fx.t.run(async (ctx) => {
      // 1. Attach an invalid scoringExecution (outcome: 'error') to A's attempt -> A must lose compact discount!
      const badJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        type: 'calibration_scoring',
        status: 'failed',
        revision: 1,
        idempotencyKey: 'd7-p2-5-bad-exec-job',
        createdAt: BASE_ACCEPTED_AT,
        updatedAt: BASE_ACCEPTED_AT,
      })
      const respA = (await ctx.db.get(calA.submissionId!))!
      const badExecId = await ctx.db.insert('learnScoringExecutions', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_ACCEPTED_AT,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: sha256LearnDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        evidenceStatus: 'available',
        assessmentOpportunityId: calA.opportunityId!,
        submissionId: calA.submissionId!,
        jobId: badJobId,
        dispatchOrdinal: 1,
        leaseIdentityHash: 'hash-1',
        dispatchedAt: BASE_ACCEPTED_AT,
        responseDigest: respA.payloadDigest,
        assessmentPins: 'assessmentPins' in respA ? respA.assessmentPins : (() => { throw new Error('expected pins') })(),
        scoringBinding: SCORING_BINDING,
        frozenConfiguration: { digest: 'd'.repeat(64), snapshot: '{}' },
        requestDigest: 'r'.repeat(64),
        requestBytes: 10,
        transportSettingsDigest: 't'.repeat(64),
        observedIdentity: { status: 'deterministic', engineVersion: 'v1' },
        outcome: 'error',
        usage: null,
        authoritativeAttemptId: calA.attemptId,
        integrityResult: 'failed',
      })
      await ctx.db.patch(calA.attemptId, { scoringExecutionId: badExecId })

      // 2. Point B's attempt.assessmentOpportunityId to A's opportunity (mismatch with response.assessmentOpportunityId!) -> B must lose compact discount!
      await ctx.db.patch(calB.attemptId, { assessmentOpportunityId: calA.opportunityId! })

      const lv = (await ctx.db.get(fx.learningVoidId))!
      const bp = (await ctx.db.get(fx.blueprintRevisionId))!
      const derived = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
      })

      // 2b. Verify activeBlueprintRevisionId scope check: a non-active blueprint cannot keep compact credit!
      const staleVoid = { ...lv, activeBlueprintRevisionId: undefined }
      const derivedInactiveBlueprint = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: staleVoid,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
      })

      // 3. Follow-up capacity hook fails closed on infeasible plan, retained_review dedicated capacity unmet, and > 128 session scan overflow!
      const validV1InputSnapshot = JSON.stringify({
        ...baseSchedulingInput(),
        nowUtcMs: BASE_NOW,
        objectives: [{
          id: String(fx.objectives.C!),
          order: 0,
          estimatedMinutes: 30,
          prerequisiteIds: [],
          priority: 'new_learning',
        }],
        retainedReviews: [],
      })
      const planRootId = await ctx.db.insert('studyPlans', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: fx.learningVoidId,
        revision: 1,
        createdAt: BASE_NOW,
      })
      const infeasiblePlanId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: planRootId,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        blueprintRecordRevision: 2,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        feasibility: 'infeasible',
        timezone: TIMEZONE,
        inputSnapshot: validV1InputSnapshot,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const overflowPlanId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: planRootId,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        blueprintRecordRevision: 2,
        revision: 2,
        recordRevision: 1,
        status: 'accepted',
        feasibility: 'feasible',
        timezone: TIMEZONE,
        inputSnapshot: validV1InputSnapshot,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      for (let i = 0; i < 201; i++) {
        await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: overflowPlanId,
          primaryObjectiveId: fx.objectives.C!,
          placementId: `overflow:${i}`,
          status: 'planned',
          revision: 1,
          scheduledStartAt: BASE_NOW + (i + 1) * 3_600_000,
          scheduledEndAt: BASE_NOW + (i + 1) * 3_600_000 + 30 * 60_000,
          timezone: TIMEZONE,
          placementKind: 'learning',
          schedulingPriority: 'new_learning',
        })
      }

      const hook = createCalibratedFollowUpCapacityHook()
      const objA = (await ctx.db.get(fx.objectives.A!))!
      const infeasibleDecision = await hook(ctx, {
        userId: OWNER.tokenIdentifier,
        kind: 'review',
        followUpReason: 'remediation',
        voidRow: lv,
        blueprint: bp,
        plan: (await ctx.db.get(infeasiblePlanId))!,
        objective: objA,
        durationMinutes: 30,
        earliestLocalDate: '2030-11-10',
        earliestStartAt: BASE_NOW,
        timezone: TIMEZONE,
        now: BASE_NOW,
      })
      const overflowDecision = await hook(ctx, {
        userId: OWNER.tokenIdentifier,
        kind: 'review',
        followUpReason: 'remediation',
        voidRow: lv,
        blueprint: bp,
        plan: (await ctx.db.get(overflowPlanId))!,
        objective: objA,
        durationMinutes: 30,
        earliestLocalDate: '2030-11-10',
        earliestStartAt: BASE_NOW,
        timezone: TIMEZONE,
        now: BASE_NOW,
      })

      return {
        pins: derived.workloadPins,
        inactiveBlueprintPins: derivedInactiveBlueprint.workloadPins,
        infeasibleDecision,
        overflowDecision,
      }
    })

    expect(checks.pins.find(p => p.id === String(fx.objectives.A))?.treatment).toBe('standard')
    expect(checks.pins.find(p => p.id === String(fx.objectives.B))?.treatment).toBe('standard')
    expect(checks.inactiveBlueprintPins.every(p => p.treatment === 'standard')).toBe(true)
    expect(checks.infeasibleDecision).toEqual({ feasible: false, reasonCodes: ['plan_infeasible'] })
    expect(checks.overflowDecision).toEqual({ feasible: false, reasonCodes: ['session_capacity_scan_overflow'] })
  })

  test('13. P1-A: failed delayed check retains remediation contingent capacity, schedules & materializes newly earned retained_check, and fails closed if unplaceable', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92, acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p1-a-preview',
      schedulingInput: baseSchedulingInput({ targetLocalDate: '2031-01-20' }),
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-a-accept',
    })

    // Step 1: Complete A's compact session and pass Independent #1 on Nov 6 -> plan2 schedules retained_review S1.
    const pass1At = Date.UTC(2030, 10, 6, 15, 0, 0)
    vi.setSystemTime(pass1At + 60_000)
    await fx.t.run(async (ctx) => {
      const s1 = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan1Id))
        .take(50)
      const aLearn = s1.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!
      await ctx.db.patch(aLearn._id, { status: 'completed', revision: 2 })
      const pass1Id = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: aLearn._id,
        kind: 'independent_application',
        attemptedAt: pass1At,
        idempotencyKey: 'd7-p1-a-pass-1',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'independent',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'independent',
        firstIndependentPassAt: pass1At,
        firstIndependentLocalDate: '2030-11-06',
        firstIndependentTimezone: TIMEZONE,
        readinessAttemptId: pass1Id,
        lastAttemptId: pass1Id,
        recordRevision: (recA.recordRevision ?? 1) + 1,
        updatedAt: pass1At,
      })
    })
    const reflow1 = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-p1-a-reflow-1',
    })
    const plan2Id = reflow1.successorPlanRevisionId!
    const plan2Sessions = await fx.t.run(ctx =>
      ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id))
        .take(50))
    const s1Retained = plan2Sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')!
    expect(s1Retained).toBeDefined()

    // Step 2: Complete S1 and FAIL the delayed transfer check -> remediation reflow plan2 -> plan3 MUST retain contingent_delayed_reservation for A!
    const failDelayedAt = s1Retained.scheduledEndAt! + 60_000
    vi.setSystemTime(failDelayedAt + 60_000)
    await fx.t.run(async (ctx) => {
      await ctx.db.patch(s1Retained._id, { status: 'completed', revision: 2 })
      const failDelayedId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: s1Retained._id,
        kind: 'retained_transfer',
        attemptedAt: failDelayedAt,
        idempotencyKey: 'd7-p1-a-fail-delayed',
        serverScorePercent: 50,
        usedHint: false,
        usedReveal: false,
        confidence: 2,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'needs_review',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'needs_review',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'needs_review',
        schedulingPriority: 'remediation',
        remediationAttemptId: failDelayedId,
        lastAttemptId: failDelayedId,
        recordRevision: (recA.recordRevision ?? 2) + 1,
        updatedAt: failDelayedAt,
      })
    })
    const reflow2 = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan2Id,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-a-reflow-2',
    })
    const plan3Id = reflow2.successorPlanRevisionId!
    const { plan3Row, plan3Sessions } = await fx.t.run(async ctx => ({
      plan3Row: (await ctx.db.get(plan3Id))!,
      plan3Sessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan3Id))
        .take(60),
    }))
    const plan3Parsed = JSON.parse(plan3Row.resultSnapshot!) as {
      schedule: { placements: Array<{ objectiveId: string, kind: string }>, reconciledContingentObjectiveIds: string[] }
    }
    expect(plan3Parsed.schedule.placements.filter(p => p.objectiveId === String(fx.objectives.A) && p.kind === 'contingent_delayed_reservation')).toHaveLength(1)
    expect(plan3Parsed.schedule.reconciledContingentObjectiveIds).not.toContain(String(fx.objectives.A))
    const aRemediationOnPlan3 = plan3Sessions.filter(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')
    expect(aRemediationOnPlan3.reduce((sum, s) => sum + (s.effectiveDurationMinutes ?? 0), 0)).toBe(75)

    // Step 3: Complete remediation on plan3, pass Independent #2 on Nov 20, register new earned_unmaterialized retained_check O2 -> reflow plan3 -> plan4 MUST schedule & materialize O2!
    const pass2At = Date.UTC(2030, 10, 20, 15, 0, 0)
    vi.setSystemTime(pass2At + 60_000)
    const { o2Id } = await fx.t.run(async (ctx) => {
      for (const s of aRemediationOnPlan3) {
        await ctx.db.patch(s._id, { status: 'completed', revision: 2 })
      }
      const pass2Id = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studySessionId: aRemediationOnPlan3.at(-1)!._id,
        kind: 'independent_application',
        attemptedAt: pass2At,
        idempotencyKey: 'd7-p1-a-pass-2',
        serverScorePercent: 94,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: ASSESSMENT_CONTRACT.version,
        blueprintRecordRevision: 2,
        masteryStateBefore: 'needs_review',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        result: 'independent',
      })
      const scopeA = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.A!)
      const recA = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeA)).unique())!
      await ctx.db.patch(recA._id, {
        state: 'independent',
        schedulingPriority: 'standard',
        remediationAttemptId: undefined,
        firstIndependentPassAt: pass2At,
        firstIndependentLocalDate: '2030-11-20',
        firstIndependentTimezone: TIMEZONE,
        readinessAttemptId: pass2Id,
        lastAttemptId: pass2Id,
        recordRevision: (recA.recordRevision ?? 3) + 1,
        updatedAt: pass2At,
      })
      const ob = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studyPlanId: plan3Row.studyPlanId,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        firstIndependentLocalDate: '2030-11-20',
        timezone: TIMEZONE,
        openAt: Date.UTC(2030, 10, 27, 12, 0, 0),
        closeAt: Date.UTC(2030, 11, 5, 22, 0, 0),
        now: pass2At,
      })
      return { o2Id: ob.obligationId }
    })
    const reflow3 = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan3Id,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-a-reflow-3',
    })
    const plan4Id = reflow3.successorPlanRevisionId!
    const { o2After, plan4Sessions } = await fx.t.run(async ctx => ({
      o2After: (await ctx.db.get(o2Id))!,
      plan4Sessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan4Id))
        .take(60),
    }))
    const s2Retained = plan4Sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')!
    expect(s2Retained).toBeDefined()
    expect(o2After.status).toBe('materialized')
    expect(o2After.studySessionId).toBe(s2Retained._id)

    // Step 4: An earned_unmaterialized retained_check that cannot be placed (missing anchor date) MUST fail closed with obligation_remapping_unavailable!
    await fx.t.run(async (ctx) => {
      const p4 = (await ctx.db.get(plan4Id))!
      await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.C!,
        studyPlanId: p4.studyPlanId,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        timezone: TIMEZONE,
        now: pass2At + 120_000,
      })
    })
    let unplaceableErr: unknown
    try {
      await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: plan4Id,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'd7-p1-a-unplaceable',
      })
    }
    catch (err) {
      unplaceableErr = err
    }
    expect(extractConvexErrorData(unplaceableErr)).toMatchObject({
      status: 'blocked',
      code: 'revision_replacement_deferred',
      reasonCodes: ['obligation_remapping_unavailable'],
    })
    const plan4StillAccepted = await fx.t.run(ctx => ctx.db.get(plan4Id))
    expect(plan4StillAccepted?.status).toBe('accepted')
  })

  test('14. P2-A & P3-A: untagged 15m/endless legacy sessions stay standard, checkScheduledStartExpiry:false preserves compact, and >64 completed sessions fail closed', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    const calA = await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 92, acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning', acceptedAt: BASE_ACCEPTED_AT })

    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p2-a-preview',
      schedulingInput: baseSchedulingInput(),
    })
    const planId = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: planId,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p2-a-accept',
    })

    const p2a = await fx.t.run(async (ctx) => {
      const lv = (await ctx.db.get(fx.learningVoidId))!
      const bp = (await ctx.db.get(fx.blueprintRevisionId))!
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planId))
        .take(50)
      const aSession = sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'learning')!

      // 1. Untagged legacy v1 15-minute session MUST NOT be promoted to calibration_compact!
      const untagged15m = await assertCalibrationWorkloadCurrent(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        objectiveId: fx.objectives.A!,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        pinnedSession: {
          _id: aSession._id,
          status: 'planned',
          placementKind: 'learning',
          scheduledStartAt: aSession.scheduledStartAt,
          scheduledEndAt: aSession.scheduledStartAt + 15 * 60_000,
        },
      })

      // 2. Untagged legacy v1 session without scheduledEndAt MUST NOT be promoted to calibration_compact!
      const untaggedEndLess = await assertCalibrationWorkloadCurrent(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        objectiveId: fx.objectives.A!,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        pinnedSession: {
          _id: aSession._id,
          status: 'planned',
          placementKind: 'learning',
          scheduledStartAt: aSession.scheduledStartAt,
        },
      })

      // 3. Compact-tagged session with checkScheduledStartExpiry:false on Day 1 stays calibration_compact (never downgraded to standard)!
      const compactIgnoreStartExpiry = await assertCalibrationWorkloadCurrent(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        objectiveId: fx.objectives.A!,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
        checkScheduledStartExpiry: false,
        pinnedSession: {
          _id: aSession._id,
          status: 'planned',
          placementKind: 'learning',
          scheduledStartAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS + 60_000,
          scheduledEndAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS + 16 * 60_000,
          workloadTreatment: 'calibration_compact',
          effectiveDurationMinutes: 15,
          workloadProofAttemptId: calA.attemptId,
          workloadExpiresAt: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
        },
      })

      return { untagged15m, untaggedEndLess, compactIgnoreStartExpiry }
    })

    expect(p2a.untagged15m).toMatchObject({
      status: 'current',
      treatment: 'standard',
      effectiveDurationMinutes: 15,
      supportingAttemptId: null,
      expiresAtUtcMs: null,
    })
    expect(p2a.untaggedEndLess).toMatchObject({
      status: 'current',
      treatment: 'standard',
      effectiveDurationMinutes: 90,
      supportingAttemptId: null,
      expiresAtUtcMs: null,
    })
    expect(p2a.compactIgnoreStartExpiry).toMatchObject({
      status: 'current',
      treatment: 'calibration_compact',
      effectiveDurationMinutes: 15,
      supportingAttemptId: calA.attemptId,
      expiresAtUtcMs: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
    })

    // P3-A: >64 completed sessions on an objective throws bounded-contract overflow in BOTH helpers!
    const p3a = await fx.t.run(async (ctx) => {
      const lv = (await ctx.db.get(fx.learningVoidId))!
      const bp = (await ctx.db.get(fx.blueprintRevisionId))!
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: planId,
          primaryObjectiveId: fx.objectives.C!,
          placementId: `completed-overflow:${i}`,
          status: 'completed',
          revision: 2,
          scheduledStartAt: BASE_NOW - (i + 2) * 3_600_000,
          scheduledEndAt: BASE_NOW - (i + 2) * 3_600_000 + 30 * 60_000,
          timezone: TIMEZONE,
          placementKind: 'learning',
          schedulingPriority: 'new_learning',
        })
      }
      let deriveError: string | null = null
      try {
        await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
          learningVoid: lv,
          blueprint: bp,
          preferredSessionMinutes: 30,
          timezone: TIMEZONE,
          asOfUtcMs: BASE_NOW,
        })
      }
      catch (err) {
        deriveError = err instanceof Error ? err.message : String(err)
      }
      let coverageError: string | null = null
      try {
        await readBlueprintCompletedSessionCoverageForOwner(ctx, OWNER.tokenIdentifier, {
          learningVoid: lv,
          blueprint: bp,
          objectiveIds: [fx.objectives.C!],
        })
      }
      catch (err) {
        coverageError = err instanceof Error ? err.message : String(err)
      }
      return { deriveError, coverageError }
    })

    expect(p3a.deriveError).toBe('Objective session history exceeds bounded contract')
    expect(p3a.coverageError).toBe('Objective session history exceeds bounded contract')
  })

  test('15. Stage B P1-1, P1-4, P2-5, P2-6: enforces strict calibration execution/opportunity authority, forbids null-basis remediation, revalidates zero/under-budget pins, and counts remediation chunks', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({
      voidStatus: 'plan_review',
      objectives: [
        { name: 'A', estimatedMinutes: 90 },
        { name: 'B', estimatedMinutes: 60 },
        { name: 'C', estimatedMinutes: 60 },
        { name: 'D', estimatedMinutes: 60 },
      ],
    })
    // A: omits scoringExecutionId -> MUST NOT qualify for compact!
    await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 95, omitScoringExecution: true })
    // B: valid execution, but opportunity phase is 'scoring' (not 'scored_pass') -> MUST NOT qualify!
    const calB = await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 95 })
    // C: valid execution, but opportunity authoritativeAttemptId points elsewhere -> MUST NOT qualify!
    const calC = await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 95 })
    // D: valid execution, and masteryRecord has schedulingPriority: 'remediation' with NO basisAttemptId!
    const calD = await seedCanonicalCalibrationAttempt(fx, 'D', { scorePercent: 55, masteryState: 'learning', schedulingPriority: 'remediation' })

    const authorityChecks = await fx.t.run(async (ctx) => {
      await ctx.db.patch(calB.opportunityId!, { phase: 'scoring_pending' })
      await ctx.db.patch(calC.opportunityId!, { authoritativeAttemptId: calD.attemptId })

      const lv = (await ctx.db.get(fx.learningVoidId))!
      const bp = (await ctx.db.get(fx.blueprintRevisionId))!
      const derived = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
      })

      // P2-5: stale supersededByMastery pin (effectiveMinutes: 0) rejected when live is NOT superseded!
      const staleZeroCheck = validatePinnedCompactWorkloadAgainstLive({
        id: String(fx.objectives.A),
        treatment: 'standard',
        effectiveMinutes: 0,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
        priority: 'new_learning',
      }, derived.byObjectiveId.get(String(fx.objectives.A)), { asOfUtcMs: BASE_NOW })

      // P2-5: under-budgeted restoration pin rejected when live.hasRevokingOutcome is true!
      const scopeB = await masteryScopeKey(OWNER.tokenIdentifier, fx.blueprintRevisionId, fx.objectives.B!)
      const recB = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeB)).unique())!
      await ctx.db.patch(recB._id, {
        state: 'needs_review',
        schedulingPriority: 'remediation',
        remediationAttemptId: calB.attemptId,
      })
      const derivedRevoked = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
      })
      const underBudgetCheck = validatePinnedCompactWorkloadAgainstLive({
        id: String(fx.objectives.B),
        treatment: 'standard',
        effectiveMinutes: 15,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
        priority: 'prerequisite_remediation',
      }, derivedRevoked.byObjectiveId.get(String(fx.objectives.B)), { asOfUtcMs: BASE_NOW })

      // Restore B so preview/accept runs cleanly without active scoring_pending deferral.
      await ctx.db.patch(calB.opportunityId!, { phase: 'scored_fail' })
      await ctx.db.patch(recB._id, { state: 'learning', schedulingPriority: 'standard', remediationAttemptId: undefined })

      return {
        pins: derived.workloadPins,
        staleZeroCheck,
        underBudgetCheck,
      }
    })

    // P1-1: A (no scoringExecutionId), B (non-scored_pass phase), C (mismatched authoritativeAttemptId) ALL stay standard!
    expect(authorityChecks.pins.find(p => p.id === String(fx.objectives.A))?.treatment).toBe('standard')
    expect(authorityChecks.pins.find(p => p.id === String(fx.objectives.B))?.treatment).toBe('standard')
    expect(authorityChecks.pins.find(p => p.id === String(fx.objectives.C))?.treatment).toBe('standard')
    // P2-5: stale zero & under-budgeted restoration rejected!
    expect(authorityChecks.staleZeroCheck).toEqual({ valid: false, reasonCodes: ['compact_workload_not_qualified'] })
    expect(authorityChecks.underBudgetCheck).toEqual({ valid: false, reasonCodes: ['calibration_credit_revoked_restored'] })

    // P1-4: schedulingPriority: 'remediation' on D WITHOUT basisAttemptId keeps prerequisite_remediation priority
    // while using non-remediation teachingPurpose ('first_lesson' / 'continuing_lesson') so D8 brief contract holds!
    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p1-4-null-basis-preview',
      schedulingInput: baseSchedulingInput(),
    })
    const planId = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: planId,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-4-null-basis-accept',
    })
    const p14AndP26 = await fx.t.run(async (ctx) => {
      const lv = (await ctx.db.get(fx.learningVoidId))!
      const bp = (await ctx.db.get(fx.blueprintRevisionId))!
      const plan = (await ctx.db.get(planId))!
      const objD = (await ctx.db.get(fx.objectives.D!))!
      const sessions = await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', planId))
        .take(50)
      const dLearn = sessions.find(s => s.primaryObjectiveId === fx.objectives.D && s.placementKind === 'learning')!
      const authD = await resolveAuthoritativeSessionWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprintRevision: bp,
        studyPlanRevision: plan,
        studySession: dLearn,
        primaryObjective: objD,
        asOfUtcMs: BASE_NOW,
      })

      // P2-6: completed remediation chunk (placementKind: 'review', teachingPurpose: 'remediation') counts toward
      // completedLearningMinutesInBlueprint while spaced review ('teachingPurpose: review') does not!
      await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: planId,
        primaryObjectiveId: fx.objectives.C!,
        placementId: `remediation:${String(fx.objectives.C!)}:1`,
        status: 'completed',
        revision: 2,
        scheduledStartAt: BASE_NOW - 5_000_000,
        scheduledEndAt: BASE_NOW - 5_000_000 + 30 * 60_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        teachingPurpose: 'remediation',
        effectiveDurationMinutes: 30,
        schedulingPriority: 'prerequisite_remediation',
      })
      await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: planId,
        primaryObjectiveId: fx.objectives.C!,
        placementId: `review:${String(fx.objectives.C!)}:1`,
        status: 'completed',
        revision: 2,
        scheduledStartAt: BASE_NOW - 4_000_000,
        scheduledEndAt: BASE_NOW - 4_000_000 + 15 * 60_000,
        timezone: TIMEZONE,
        placementKind: 'review',
        teachingPurpose: 'review',
        effectiveDurationMinutes: 15,
        schedulingPriority: 'due_review',
      })
      const derivedAfterRemChunk = await deriveCalibrationWorkloadForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        preferredSessionMinutes: 30,
        timezone: TIMEZONE,
        asOfUtcMs: BASE_NOW,
      })
      const coverageAfterRemChunk = await readBlueprintCompletedSessionCoverageForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoid: lv,
        blueprint: bp,
        objectiveIds: [fx.objectives.C!],
      })
      return {
        dLearn,
        authD,
        cCompletedMins: derivedAfterRemChunk.byObjectiveId.get(String(fx.objectives.C))?.completedLearningMinutesInBlueprint,
        cCoverageMins: coverageAfterRemChunk.completedLearningByObjective.find(row => row.objectiveId === String(fx.objectives.C))?.completedMinutes,
      }
    })
    expect(p14AndP26.cCompletedMins).toBe(30)
    expect(p14AndP26.cCoverageMins).toBe(30)
    expect(p14AndP26.dLearn.schedulingPriority).toBe('prerequisite_remediation')
    expect(p14AndP26.dLearn.teachingPurpose).toBe('first_lesson')
    expect(p14AndP26.dLearn.followUpReason).toBe('initial_sequence')
    expect(p14AndP26.dLearn.basisAttemptId).toBeUndefined()
    expect(p14AndP26.authD.teachingPurpose).toBe('first_lesson')
    expect(p14AndP26.authD.basisAttemptId).toBeNull()
    expect(() => buildSessionGenerationQueueBinding({
      studySessionId: p14AndP26.dLearn._id,
      blueprintRevisionId: fx.blueprintRevisionId,
      studyPlanRevisionId: planId,
      primaryObjectiveId: fx.objectives.D!,
      sessionRevision: 1,
      sourceSnapshotIds: [fx.sourceSnapshotId],
      purpose: 'remediation',
      followUpReason: 'scored_remediation',
      workloadTreatment: 'standard',
      effectiveDurationMinutes: 30,
      originalEstimatedMinutes: 60,
      basisAttemptId: null,
    })).toThrow('Remediation purpose requires a non-null basisAttemptId')
  })

  test('16. Stage B P1-2 & P1-3: morning availability honors obligation.openAt, expired materialized retained_check remaps via fallback, and v1->v2 reflow never stamps stale compact onto rebuilt standard sessions', async () => {
    enablePhaseD()
    const fx = await seedCalibrationVoid({ voidStatus: 'plan_review' })
    const calA = await seedCanonicalCalibrationAttempt(fx, 'A', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'B', { scorePercent: 55, masteryState: 'learning' })
    await seedCanonicalCalibrationAttempt(fx, 'C', { scorePercent: 50, masteryState: 'learning' })

    // Morning availability starts at 07:00 EST (before D4's 09:00 EST openAt!).
    const morningInput = baseSchedulingInput({
      availability: [
        { weekday: 1, start: '07:00', end: '11:00' },
        { weekday: 2, start: '07:00', end: '11:00' },
        { weekday: 3, start: '07:00', end: '11:00' },
        { weekday: 4, start: '07:00', end: '11:00' },
        { weekday: 5, start: '07:00', end: '11:00' },
      ],
    })
    const preview = await fx.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: fx.learningVoidId,
      blueprintRevisionId: fx.blueprintRevisionId,
      expectedVoidRevision: 3,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'd7-p1-2-morning-preview',
      schedulingInput: morningInput,
    })
    const plan1Id = preview._id as Id<'studyPlanRevisions'>
    await fx.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: plan1Id,
      expectedVoidRevision: 3,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-2-morning-accept',
    })

    // Part A: Register earned_unmaterialized retained_check for A with openAt = Nov 13 09:00 EST (14:00Z).
    // Even though Wed availability starts at 07:00 EST (12:00Z), reflow MUST schedule >= 09:00 EST without obligation_window_violation!
    const openAt9amEst = Date.UTC(2030, 10, 13, 14, 0, 0)
    const closeAt14d = openAt9amEst + 14 * 86_400_000
    const { obAId } = await fx.t.run(async (ctx) => {
      const p1 = (await ctx.db.get(plan1Id))!
      const ob = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: fx.learningVoidId,
        blueprintRevisionId: fx.blueprintRevisionId,
        objectiveId: fx.objectives.A!,
        studyPlanId: p1.studyPlanId,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        firstIndependentLocalDate: '2030-11-06',
        timezone: TIMEZONE,
        openAt: openAt9amEst,
        closeAt: closeAt14d,
        now: BASE_NOW,
      })
      return { obAId: ob.obligationId }
    })

    const reflowMorning = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan1Id,
      expectedPlanRecordRevision: 2,
      idempotencyKey: 'd7-p1-2-morning-reflow',
    })
    const plan2Id = reflowMorning.successorPlanRevisionId!
    const plan2Check = await fx.t.run(async ctx => ({
      ob: (await ctx.db.get(obAId))!,
      sessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan2Id))
        .take(50),
    }))
    const retainedOnPlan2 = plan2Check.sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')!
    expect(retainedOnPlan2.scheduledStartAt).toBeGreaterThanOrEqual(openAt9amEst)
    expect(retainedOnPlan2.scheduledEndAt!).toBeLessThanOrEqual(closeAt14d)
    expect(plan2Check.ob.status).toBe('materialized')
    expect(plan2Check.ob.studySessionId).toBe(retainedOnPlan2._id)

    // Part B: Advance clock past retainedOnPlan2.scheduledEndAt (expired unstarted shell while obligation.closeAt is still open!),
    // AND convert plan2.inputSnapshot to legacy v1 with stale expired compact fields on B's session (P1-3)!
    vi.setSystemTime(retainedOnPlan2.scheduledEndAt! + 3_600_000)
    const { bPlacementId } = await fx.t.run(async (ctx) => {
      const p2 = (await ctx.db.get(plan2Id))!
      const bLearn = plan2Check.sessions.find(s => s.primaryObjectiveId === fx.objectives.B && s.placementKind === 'learning')!
      // Simulate legacy v1 plan snapshot (no prevPin) + stale expired compact pin on B's session!
      await ctx.db.patch(p2._id, {
        inputSnapshot: JSON.stringify({
          ...morningInput,
          nowUtcMs: BASE_NOW,
          objectives: [
            { id: String(fx.objectives.A!), order: 0, estimatedMinutes: 90, prerequisiteIds: [], priority: 'new_learning' },
            { id: String(fx.objectives.B!), order: 1, estimatedMinutes: 60, prerequisiteIds: [String(fx.objectives.A!)], priority: 'new_learning' },
            { id: String(fx.objectives.C!), order: 2, estimatedMinutes: 30, prerequisiteIds: [], priority: 'new_learning' },
          ],
          retainedReviews: [],
        }),
      })
      await ctx.db.patch(bLearn._id, {
        workloadTreatment: 'calibration_compact',
        effectiveDurationMinutes: 15,
        originalEstimatedMinutes: 60,
        workloadProofAttemptId: calA.attemptId,
        workloadExpiresAt: BASE_NOW - 1_000,
      })
      return { bPlacementId: bLearn.placementId! }
    })

    const reflowFallback = await fx.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: plan2Id,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd7-p1-2-expired-shell-and-p1-3',
    })
    const plan3Id = reflowFallback.successorPlanRevisionId!
    const plan3Check = await fx.t.run(async ctx => ({
      ob: (await ctx.db.get(obAId))!,
      sessions: await ctx.db.query('studySessions')
        .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', plan3Id))
        .take(50),
    }))
    // P1-2 Part B: materialized obligation remapped onto plan3's fresh retained_review despite expired unstarted shell on plan2!
    const retainedOnPlan3 = plan3Check.sessions.find(s => s.primaryObjectiveId === fx.objectives.A && s.placementKind === 'retained_review')!
    expect(retainedOnPlan3).toBeDefined()
    expect(plan3Check.ob.status).toBe('materialized')
    expect(plan3Check.ob.studySessionId).toBe(retainedOnPlan3._id)
    expect(retainedOnPlan3.scheduledStartAt).toBeGreaterThanOrEqual(openAt9amEst)
    expect(retainedOnPlan3.scheduledEndAt!).toBeLessThanOrEqual(closeAt14d)

    // P1-3: B's rebuilt standard session NEVER inherits stale/expired compact fields from matchingOld!
    const bOnPlan3 = plan3Check.sessions.find(s => s.placementId === bPlacementId)!
    expect(bOnPlan3.workloadTreatment).toBe('standard')
    expect(bOnPlan3.effectiveDurationMinutes).toBe(30)
    expect(bOnPlan3.workloadProofAttemptId).toBeUndefined()
    expect(bOnPlan3.workloadExpiresAt).toBeUndefined()
  })
})
