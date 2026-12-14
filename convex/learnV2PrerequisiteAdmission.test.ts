/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../shared/learn-v2-session-content'
import { LEARN_V2_MASTERY_TRANSITION_VERSION, type MasteryState } from '../shared/learn-v2-mastery'
import { LEARN_V2_MASTERY_TRANSITION_V2_VERSION, LEARN_V2_REMEDIAL_CAUSE_VERSION } from '../shared/learn-v2-mastery-v2'
import { LEARN_V2_CALIBRATION_CREDIT_TTL_MS } from '../shared/learn-v2-scheduling'
import {
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
  LEARN_V2_READINESS_SNAPSHOT_VERSION,
  learnSessionAdmissionBlockSchema,
} from '../shared/learn-v2-prerequisites'
import {
  LEARN_V2_LEARNER_BRIEF_VERSION,
  sha256LearnDigest,
} from '../shared/learn-v2-learner-brief'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_VALIDITY_POLICY_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION } from '../shared/learn-v2-assistance'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { computeScopedHistoryWatermarkForOwner, recordLearnerBriefSnapshot } from './lib/learnV2LearnerBrief'
import { isPhaseDProgressionEnabled, readRevisionReplacementBlockers } from './lib/learnV2RevisionReplacement'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { assessmentDeliveryFixture, deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { canvasFamilyFixture } from '../tests/fixtures/learn-v2-canvas'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { learnMeasurementProtocolSchema, measurementClock } from './lib/learnV2MeasurementAssignment'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { instructionalReservationSemanticAdapter, prepareAndRegisterInstructionalArtifactsForOwner } from './lib/learnV2ArtifactLineage'
import { publishInstructionalSessionCases, sessionMeasurementScope } from './lib/learnV2MeasurementItems'
import { bindSessionApplication } from './lib/learnV2SessionApplication'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { ADAPTIVE_ASSESSMENT_PLAN_VERSION, composeAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|d5-owner' }
const OTHER = { tokenIdentifier: 'https://auth.example.com|d5-other' }
const BASE_NOW = Date.parse('2027-04-12T15:00:00Z')
const SECRET_DEPENDENT_EXPLANATION = 'SECRET-DEPENDENT-TEXT-ONLY-FOR-ADMITTED-LEARNERS-9472'
const SECRET_DEPENDENT_APPLICATION = 'SECRET-DEPENDENT-PROMPT-ONLY-FOR-ADMITTED-LEARNERS-9472'
const originalFlag = process.env.LEARN_V2_ENABLED

const flags = vi.hoisted(() => ({
  hasEpochs: false,
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  responses: false,
  delivery: false,
  enrollment: false,
  scoring: false,
  protocol: null as unknown,
  scorer: null as unknown,
  actualHasEpochs: false,
  actualControls: { phaseDAdmission: false as boolean | undefined, phaseDCanvasAdmission: false as boolean | undefined },
  actualEpochCount: 0,
}))

vi.mock('./lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochFlag')>()
  flags.actualHasEpochs = actual.HAS_APPROVED_LEARN_TEACHING_EPOCHS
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
  return {
    ...actual,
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
      reports: false,
      todayCanvasChecks: false,
      get responses() {
        return flags.responses
      },
      get delivery() {
        return flags.delivery
      },
      get enrollment() {
        return flags.enrollment
      },
      get scoring() {
        return flags.scoring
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

vi.mock('./lib/learnV2MeasurementAssignment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementAssignment')>()
  return {
    ...actual,
    getFrozenLearnMeasurementProtocol: () => flags.protocol ?? actual.getFrozenLearnMeasurementProtocol(),
  }
})

vi.mock('./lib/learnV2MeasurementScorerInventory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementScorerInventory')>()
  return {
    ...actual,
    getLearnMeasurementScorer: async (...args: Parameters<typeof actual.getLearnMeasurementScorer>) =>
      (flags.scorer as Awaited<ReturnType<typeof actual.getLearnMeasurementScorer>> | null) ?? await actual.getLearnMeasurementScorer(...args),
  }
})

function enablePhaseD(canvas = true) {
  flags.hasEpochs = true
  flags.phaseDAdmission = true
  flags.phaseDCanvasAdmission = canvas
}

function disablePhaseD() {
  flags.hasEpochs = false
  flags.phaseDAdmission = false
  flags.phaseDCanvasAdmission = false
}

beforeEach(() => {
  process.env.LEARN_V2_ENABLED = 'true'
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  disablePhaseD()
  flags.responses = false
  flags.delivery = false
  flags.enrollment = false
  flags.scoring = false
  flags.protocol = null
  flags.scorer = null
})

afterEach(() => {
  disablePhaseD()
  flags.responses = false
  flags.delivery = false
  flags.enrollment = false
  flags.scoring = false
  flags.protocol = null
  flags.scorer = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

afterAll(() => {
  if (originalFlag === undefined) delete process.env.LEARN_V2_ENABLED
  else process.env.LEARN_V2_ENABLED = originalFlag
})

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain the target concept using supported evidence.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'mechanism', description: 'Explain the core mechanism.', weightPercent: 60 },
    { key: 'evidence', description: 'Cite supporting evidence.', weightPercent: 40 },
  ],
}

const SCORING_BINDING = {
  kind: 'model' as const,
  configurationId: 'd5-fixture-scorer',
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

async function seedGraph(options: {
  objectiveNames: string[]
  edges: Array<[string, string]> // [objective, prerequisite]
  estimatedMinutes?: Record<string, number>
  sessionConfigs?: Record<string, {
    status?: 'ready' | 'planned' | 'in_progress' | 'completed' | 'cancelled'
    scheduledStartAt?: number
    scheduledEndAt?: number
    effectiveDurationMinutes?: number
    originalEstimatedMinutes?: number
    workloadTreatment?: 'standard' | 'calibration_compact'
    workloadProofAttemptId?: Id<'masteryAttempts'>
    workloadExpiresAt?: number
    contentVersion?: 'learn-v2.session-content.v1' | 'learn-v2.session-content.v2'
    secretText?: boolean
  }>
  folderBackedSource?: boolean
}) {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const other = t.withIdentity(OTHER)
  for (const actor of [owner, other]) {
    await actor.mutation(api.users.upsertUser, {})
  }
  for (const identity of [OWNER, OTHER]) {
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
    await t.withIdentity(identity).mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  }

  const seeded = await t.run(async (ctx) => {
    const userId = OWNER.tokenIdentifier
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: 'Physics D5',
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'thermodynamics-notes.txt',
      fileSize: 42,
      status: 'success',
      contentHash: 'sha256:doc-energy-v1',
      sourceRevision: 'doc-rev-1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Thermodynamics Void',
      status: 'active',
      revision: 3,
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
      sessionMinutes: 30,
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW,
      acceptedAt: BASE_NOW,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: options.folderBackedSource ? 'folder_document' : 'user_url',
      externalKey: options.folderBackedSource ? `folder-doc-${String(documentId)}` : 'thermo-source-main',
      ...(options.folderBackedSource ? { folderDocumentId: documentId } : { canonicalUrl: 'https://thermo.example.invalid/main' }),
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
      ...(options.folderBackedSource ? {} : { privateLocator: 'https://thermo.example.invalid/main' }),
      contentHash: 'sha256:doc-energy-v1',
      sourceRevision: 'doc-rev-1',
      createdAt: BASE_NOW,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId,
      locator: 'p.1',
      excerpt: 'Energy cannot be created or destroyed in an isolated system.',
      rightsStatus: 'permitted',
    })

    const objectives: Record<string, Id<'learnObjectives'>> = {}
    for (const [order, name] of options.objectiveNames.entries()) {
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        order,
        title: `Objective ${name}`,
        capability: `Explain and apply ${name}`,
        estimatedMinutes: options.estimatedMinutes?.[name] ?? 30,
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      objectives[name] = objectiveId
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId,
        sourceSnapshotId,
        coverage: 'strong',
      })
    }

    for (const [objName, prereqName] of options.edges) {
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId,
        blueprintRevisionId,
        objectiveId: objectives[objName]!,
        prerequisiteObjectiveId: objectives[prereqName]!,
      })
    }

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_NOW,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      createdAt: BASE_NOW,
      acceptedAt: BASE_NOW,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const sessions: Record<string, Id<'studySessions'>> = {}
    const contents: Record<string, {
      contentId: Id<'sessionContent'>
      claimId: Id<'sessionContentClaims'>
      supportId: Id<'learnClaimSupports'>
    }> = {}
    for (const [index, name] of options.objectiveNames.entries()) {
      const cfg = options.sessionConfigs?.[name] ?? {}
      const startAt = cfg.scheduledStartAt ?? (BASE_NOW - (options.objectiveNames.length - index) * 60_000)
      const endAt = cfg.scheduledEndAt ?? (startAt + 30 * 60_000)
      const sessionId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId,
        primaryObjectiveId: objectives[name]!,
        status: cfg.status ?? 'ready',
        revision: 2,
        scheduledStartAt: startAt,
        scheduledEndAt: endAt,
        timezone: 'UTC',
        placementKind: 'learning',
        ...(cfg.effectiveDurationMinutes !== undefined ? { effectiveDurationMinutes: cfg.effectiveDurationMinutes } : {}),
        ...(cfg.originalEstimatedMinutes !== undefined ? { originalEstimatedMinutes: cfg.originalEstimatedMinutes } : {}),
        ...(cfg.workloadTreatment !== undefined ? { workloadTreatment: cfg.workloadTreatment } : {}),
        ...(cfg.workloadProofAttemptId !== undefined ? { workloadProofAttemptId: cfg.workloadProofAttemptId } : {}),
        ...(cfg.workloadExpiresAt !== undefined ? { workloadExpiresAt: cfg.workloadExpiresAt } : {}),
      })
      sessions[name] = sessionId

      const contentId = await ctx.db.insert('sessionContent', {
        userId,
        studySessionId: sessionId,
        studyPlanRevisionId,
        blueprintRevisionId,
        objectiveId: objectives[name]!,
        revision: 1,
        status: 'published',
        inputDigest: `sha256:${name.toLowerCase().padEnd(64, '0').slice(0, 64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
        ...(cfg.contentVersion ? { contentVersion: cfg.contentVersion } : {}),
        assessmentRubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        createdAt: BASE_NOW,
        publishedAt: BASE_NOW,
      })

      for (const [order, kind] of LEARN_V2_MASTERY_LOOP_BLOCKS.entries()) {
        const text = cfg.secretText && kind === 'explanation'
          ? SECRET_DEPENDENT_EXPLANATION
          : cfg.secretText && kind === 'independent_application'
            ? SECRET_DEPENDENT_APPLICATION
            : `${name} ${kind}: Energy is conserved in isolated systems.`
        await ctx.db.insert('sessionContentBlocks', {
          userId,
          sessionContentId: contentId,
          order,
          kind,
          content: text,
          claimOrdersJson: '[0]',
        })
      }

      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId,
        sessionContentId: contentId,
        order: 0,
        claim: `${name}: Energy cannot be created or destroyed.`,
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })
      const supportId = await ctx.db.insert('learnClaimSupports', {
        userId,
        sessionContentClaimId: claimId,
        sourceExcerptId,
        sourceSnapshotId,
        entailment: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      contents[name] = { contentId, claimId, supportId }
    }

    return {
      folderId,
      documentId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      studyPlanId,
      studyPlanRevisionId,
      sourceIdentityId,
      sourceSnapshotId,
      sourceExcerptId,
      objectives,
      sessions,
      contents,
    }
  })

  return { t, owner, other, ...seeded }
}

type SeedGraphResult = Awaited<ReturnType<typeof seedGraph>>

async function seedMasteryProof(
  graph: SeedGraphResult,
  objectiveName: string,
  options: {
    state?: MasteryState
    kind?: 'calibration' | 'guided_application' | 'independent_application' | 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'
    scorePercent?: number
    usedHint?: boolean
    usedReveal?: boolean
    useLegacyPointerOnly?: boolean
    omitReadinessAndLast?: boolean
    recordRevision?: number
    nextReviewAt?: number
    omitEvidence?: boolean
    overrideBlueprintRevisionId?: Id<'learnBlueprintRevisions'>
    overrideSourceSnapshotIds?: string[]
    overrideContentRevisionPins?: unknown[]
    rubricSnapshot?: string | null
    scorerVersion?: string | null
    masteryStateAfter?: MasteryState
    masteryTransitionReason?: 'eligible_delayed_pass_retained' | 'unassisted_pass_independent' | 'failed_check_needs_review'
    readinessAttemptAction?: 'establish' | 'preserve' | 'clear'
    validityStatus?: 'valid' | 'excluded'
    masteryEligible?: boolean
    useCanonicalSubmission?: boolean
    useTestOnlyMeasurementSessionContent?: boolean
    laterAssistedLastAttempt?: boolean
  } = {},
) {
  const userId = OWNER.tokenIdentifier
  const objectiveId = graph.objectives[objectiveName]!
  const sessionId = graph.sessions[objectiveName]!
  const contentMeta = graph.contents[objectiveName]!
  const state = options.state ?? 'independent'
  const kind = options.kind ?? 'independent_application'
  const scorePercent = options.scorePercent ?? 85
  const usedHint = options.usedHint ?? false
  const usedReveal = options.usedReveal ?? false
  const recordRevision = options.recordRevision ?? 1
  const targetBpId = options.overrideBlueprintRevisionId ?? graph.blueprintRevisionId

  return await graph.t.run(async (ctx) => {
    const scopeKey = await masteryScopeKey(userId, graph.blueprintRevisionId, objectiveId)
    const existing = await ctx.db.query('masteryRecords')
      .withIndex('by_userId_and_scopeKey', q => q.eq('userId', userId).eq('scopeKey', scopeKey))
      .unique()

    const base = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: BASE_NOW - 5_000 }
    let submissionId: Id<'learnResponses'> | undefined
    let opportunityId: Id<'learnAssessmentOpportunities'> | undefined
    let measurementStorageField: Record<string, unknown> | undefined
    let measurementAssessmentPins: Record<string, unknown> | undefined
    let measurementClaimId: Id<'learnMeasurementClaims'> | undefined
    let measurementSupportId: Id<'learnMeasurementSupports'> | undefined
    let proofSessionContentId: Id<'sessionContent'> = contentMeta.contentId
    if (options.useTestOnlyMeasurementSessionContent) {
      proofSessionContentId = await ctx.db.insert('sessionContent', {
        userId,
        studySessionId: sessionId,
        studyPlanRevisionId: graph.studyPlanRevisionId,
        blueprintRevisionId: targetBpId,
        objectiveId,
        revision: 2,
        status: 'published',
        inputDigest: `sha256:testonly-${objectiveName.toLowerCase().padEnd(55, '0').slice(0, 55)}`,
        generatorVersion: 'learn-v2.delayed-delivery.v1',
        assessmentPurpose: kind === 'measurement_cold' ? 'measurement_cold' : 'measurement_delayed',
        createdAt: BASE_NOW - 8_000,
        publishedAt: BASE_NOW - 8_000,
      })
    }
    const proofContentRevision = options.useTestOnlyMeasurementSessionContent ? 2 : 1
    if (options.useCanonicalSubmission || kind === 'measurement_cold' || kind === 'measurement_delayed') {
      const capability = {
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: targetBpId,
        objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: sha256LearnDigest(ASSESSMENT_CONTRACT),
        depth: 'working' as const,
      }
      const contextPins = {
        kind: 'session' as const,
        studyPlanId: graph.studyPlanId,
        studyPlanRevisionId: graph.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId: sessionId,
        sessionRevision: 2,
        sessionContentId: proofSessionContentId,
        contentRevision: proofContentRevision,
        contentInputDigest: `sha256:${objectiveName.toLowerCase().padEnd(64, '0').slice(0, 64)}`,
        generatorVersion: options.useTestOnlyMeasurementSessionContent ? 'learn-v2.delayed-delivery.v1' : 'learn-v2.session-content.v1',
      }
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        ...base,
        caseKey: `case-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        scenarioFingerprint: 's'.repeat(64),
        solutionFingerprint: 't'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const assessmentPins = {
        kind: 'session_application' as const,
        caseId,
        promptDigest: `prompt-${objectiveName}`,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricDigest: sha256LearnDigest(ASSESSMENT_CONTRACT),
        supportManifestDigest: 'support-hash',
      }
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...base,
        scopeKind: 'v2',
        ...capability,
        contextPins,
        evidenceStatus: 'available',
        delayedCheckId: `chk-${objectiveName}-${recordRevision}-${Math.random().toString(36).slice(2, 8)}`,
        purpose: { kind: 'independent_application' },
        assessmentPins,
        scoringBinding: SCORING_BINDING,
        phase: 'scored_pass',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: BASE_NOW - 10_000,
        openAt: BASE_NOW - 10_000,
        closeAt: BASE_NOW + 60_000,
        checkSequence: 0,
        originalSlot: true,
      })
      opportunityId = oppId
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        ...base,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: targetBpId,
        objectiveId,
        studySessionId: sessionId,
        assessmentOpportunityId: oppId,
        purpose: kind === 'measurement_delayed' ? 'delayed_measurement' : kind === 'measurement_cold' ? 'cold_measurement' : 'teaching',
        status: 'granted',
        projectionDigest: 'proj-hash',
        deliveryReceiptHash: `receipt-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        serverTime: BASE_NOW - 9_000,
        policyVersion: 'disclosure.v1',
        provenanceVersion: 'grant.v1',
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...base,
        learningVoidId: graph.learningVoidId,
        idempotencyKeyHash: `hash-${objectiveName}-${recordRevision}-${Math.random().toString(36).slice(2, 8)}`,
        requestDigest: `req-${objectiveName}-${recordRevision}`,
        commandVersion: 'accept.v1',
        result: { kind: 'rejected', reasonCode: 'pending' },
        expiresAt: BASE_NOW + 86_400_000,
      })
      const payload = { kind: 'text' as const, text: 'Energy is conserved in isolated systems.' }
      const payloadDigest = await privacyDigest(payload)
      const assistanceSnapshot = {
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        state: (usedHint || usedReveal ? 'assisted' : 'unassisted') as 'assisted' | 'unassisted',
        assistanceRevision: 1,
        substantiveHintUsedAt: usedHint ? BASE_NOW - 6_000 : null,
        answerRevealedAt: usedReveal ? BASE_NOW - 6_000 : null,
        priorExposure: 'prospectively_unexposed' as const,
        outsideHelp: 'unknown' as const,
        pasteObserved: 'unknown' as const,
        focusLossObserved: 'unknown' as const,
        instrumentationVersion: 'instrumentation.v1',
        instrumentationProvenance: 'd5-fixture',
      }
      const validitySnapshot = {
        policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
        status: (options.validityStatus ?? 'valid') as 'valid' | 'excluded',
        measurementEligible: true,
        masteryEligible: options.masteryEligible ?? (options.validityStatus !== 'excluded'),
        exclusionReasons: [] as string[],
      }
      submissionId = await ctx.db.insert('learnResponses', {
        ...base,
        scopeKind: 'v2',
        ...capability,
        contextPins,
        evidenceStatus: 'available',
        acceptedAt: BASE_NOW - 5_000,
        payloadDigest,
        confidence: 4,
        assistanceSnapshot,
        validitySnapshot,
        bodyAvailability: 'available',
        currentEligibility: options.validityStatus === 'excluded' ? 'excluded' : 'eligible',
        responseContractVersion: 'response.v1',
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId,
        assessmentOpportunityId: oppId,
        assessmentPins,
        scoringBinding: SCORING_BINDING,
        deliveryGrantId: grantId,
        baselineEpoch: 'd5-fixture-epoch',
        flow: 'v2_today',
      })
      await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId, acceptedAt: BASE_NOW - 5_000 }, expiresAt: undefined })
      await ctx.db.patch(oppId, { submissionId, deliveryGrantId: grantId })
      if (!options.omitEvidence) {
        await ctx.db.insert('learnResponseEvidenceLinks', {
          ...base,
          evidenceStatus: 'available',
          submissionId,
          learningVoidId: graph.learningVoidId,
          aggregate: { learningVoidId: graph.learningVoidId },
          dependency: {
            kind: 'snapshot',
            sourceSnapshotId: graph.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            supportManifestDigest: 'support-hash',
          },
        })
      }
      if (kind === 'measurement_cold' || kind === 'measurement_delayed') {
        const jobId = await ctx.db.insert('learnJobs', {
          userId,
          learningVoidId: graph.learningVoidId,
          type: 'mastery_scoring',
          status: 'succeeded',
          revision: 1,
          idempotencyKey: `job-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        })
        const familyId = await ctx.db.insert('learnMeasurementFamilies', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          familyKey: `fam-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
          revision: 1,
          recordRevision: 1,
          equivalenceVersion: 'equivalence.v1',
          equivalenceDescriptor: {
            operation: 'apply',
            contentCoverage: 'one rule',
            transferDemand: 'new case',
            responseModality: 'text',
            scoreScale: 'percent_0_100',
            criteriaDigest: 'criteria-hash',
            thresholdVersion: 'threshold.v1',
            rationale: 'Fixture',
            difficultyPrior: 'unknown',
          },
          coreFormCount: 3,
          totalFormCount: 3,
          validationArtifactDigest: 'artifact-hash',
          status: 'quarantined',
          reasonCode: 'fixture',
        })
        const itemId = await ctx.db.insert('learnMeasurementItems', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          familyId,
          familyRevision: 1,
          itemKey: `item-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
          revision: 1,
          caseId,
          formLabel: 'A',
          reserve: false,
          prompt: 'Apply conservation of energy.',
          declaredStimulus: 'Isolated box',
          promptDigest: 'prompt-hash',
          responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 },
          scoringSpecRevision: 1,
          scoringSpecDigest: 'spec-hash',
          generatorVersion: 'generator.v1',
          generationJobId: jobId,
          inputDigest: 'input-hash',
          catalogRevision: 1,
          supportManifestDigest: 'support-hash',
          status: 'candidate',
        })
        const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          itemId,
          revision: 1,
          digest: 'spec-hash',
          payload: {
            kind: 'bounded_rubric',
            keyInsufficientReason: 'Reasoning required',
            criteria: [{ key: 'mechanism', description: 'Explain mechanism', weightPercent: 100 }],
          },
          referenceSolution: 'Energy stays constant.',
          derivation: 'Source bound',
          scoringBinding: SCORING_BINDING,
        })
        const validationId = await ctx.db.insert('learnMeasurementValidations', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          subject: { kind: 'item', itemId },
          subjectRevision: 1,
          subjectDigest: 'item-hash',
          check: 'publication',
          decision: 'pass',
          reasonCode: 'fixture',
          validatorVersion: 'validator.v1',
          validatorModel: null,
          promptVersion: 'validation.v1',
          harnessArtifactDigest: 'harness-hash',
          comparedCatalogRevision: 1,
          corpusDigest: 'corpus-hash',
          coverageWatermark: 'coverage',
        })
        await ctx.db.patch(caseId, { usageClass: 'measurement_reserved', identityValidationId: validationId, reservedAt: BASE_NOW - 10_000 })
        await ctx.db.patch(familyId, { status: 'provisional_equivalent', validationId })
        await ctx.db.patch(itemId, { scoringSpecId, publicationValidationId: validationId, status: 'published' })
        measurementClaimId = await ctx.db.insert('learnMeasurementClaims', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          itemId,
          scoringSpecId,
          order: 0,
          part: 'stimulus',
          claim: `${objectiveName}: Energy is conserved in isolated systems.`,
          claimDigest: `claim-digest-${objectiveName}`,
          revision: 1,
        })
        measurementSupportId = await ctx.db.insert('learnMeasurementSupports', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          claimId: measurementClaimId,
          itemId,
          scoringSpecId,
          sourceSnapshotId: graph.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          sourceContentHash: 'sha256:doc-energy-v1',
          sourceRevision: 'doc-rev-1',
          sourceExcerptId: graph.sourceExcerptId,
          excerptDigest: 'excerpt-digest',
          locatorDigest: 'locator-digest',
          supportRevision: 1,
          supportDigest: 'support-digest',
          rightsStatus: 'permitted',
          accessStatus: 'available',
          conflictStatus: 'none',
          entailment: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          verifierModel: 'fixture-verifier',
        })
        const itemPins = {
          itemId,
          itemRevision: 1,
          promptDigest: 'prompt-hash',
          caseId,
          familyId,
          familyRevision: 1,
          formLabel: 'A',
          equivalenceVersion: 'equivalence.v1',
          noveltyPolicyVersion: 'novelty.v1',
          scoringSpecId,
          scoringSpecRevision: 1,
          scoringSpecDigest: 'spec-hash',
          supportManifestDigest: 'support-hash',
          publicationValidationId: validationId,
        }
        measurementAssessmentPins = { kind: 'measurement', itemPins }
        await ctx.db.patch(oppId, { assessmentPins: { kind: 'measurement', itemPins } })
        await ctx.db.patch(submissionId, { assessmentPins: { kind: 'measurement', itemPins } })
        const executionId = await ctx.db.insert('learnScoringExecutions', {
          ...base,
          ...capability,
          evidenceStatus: 'available',
          assessmentOpportunityId: oppId,
          submissionId,
          jobId,
          dispatchOrdinal: 1,
          leaseIdentityHash: 'lease-hash',
          dispatchedAt: BASE_NOW - 5_000,
          responseDigest: payloadDigest,
          assessmentPins: { kind: 'measurement', itemPins },
          scoringBinding: SCORING_BINDING,
          frozenConfiguration: { digest: 'config-digest', snapshot: 'snapshot' },
          requestDigest: 'req-hash',
          requestBytes: 16,
          transportSettingsDigest: 'transport-hash',
          observedIdentity: {
            status: 'unknown',
            requestedScorerModel: 'fixture-model',
            returnedScorerModel: null,
            generationId: null,
            servingProvider: null,
            upstreamRequestId: null,
            endpoint: null,
            revision: null,
            fingerprint: null,
            observationSource: 'fixture',
            observationVersion: 'observation.v1',
            observedAt: BASE_NOW - 5_000,
          },
          outcome: 'validated',
          usage: null,
          integrityResult: 'identity_verified',
        })
        measurementStorageField = {
          version: LEARN_MEASUREMENT_STORAGE_VERSION,
          scope: { scopeKind: 'v2', ...capability, contextPins },
          assessmentOpportunityId: oppId,
          submissionId,
          executionId,
          itemPins,
          scoringBinding: SCORING_BINDING,
          assistanceSnapshot,
          validitySnapshot,
          acceptedAt: BASE_NOW - 5_000,
          scoreCommittedAt: BASE_NOW - 4_000,
          requestedScorerModel: 'fixture-model',
          returnedScorerModel: null,
        }
      }
    }

    const defaultPins = [{
      claimId: String(contentMeta.claimId),
      supportId: String(contentMeta.supportId),
      sourceExcerptId: String(graph.sourceExcerptId),
      sourceSnapshotId: String(graph.sourceSnapshotId),
      sourceRevisionNumber: 1,
      sourceRecordRevision: 1,
      sourceRevision: 'doc-rev-1',
      excerptLocator: 'p.1',
      verifierVersion: 'learn-v2.entailment.v2',
    }]

    const attemptDoc: Record<string, unknown> = {
      userId,
      blueprintRevisionId: targetBpId,
      objectiveId,
      studySessionId: sessionId,
      sessionContentId: proofSessionContentId,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      kind,
      ...(kind === 'measurement_delayed' ? { horizonDays: 7 as const } : {}),
      ...(measurementStorageField ? { measurementStorage: measurementStorageField } : {}),
      ...(measurementAssessmentPins ? { assessmentPins: measurementAssessmentPins } : {}),
      ...(opportunityId ? { assessmentOpportunityId: opportunityId } : {}),
      attemptedAt: BASE_NOW - 5_000,
      idempotencyKey: `proof-${objectiveName}-${recordRevision}-${Math.random().toString(36).slice(2, 8)}`,
      serverScorePercent: scorePercent,
      usedHint,
      usedReveal,
      confidence: 4,
      ...(options.rubricSnapshot === null
        ? {}
        : {
            rubricVersion: 'learn-v2.assessment.v1',
            rubricSnapshot: options.rubricSnapshot ?? JSON.stringify(ASSESSMENT_CONTRACT),
          }),
      ...(options.scorerVersion === null ? {} : { scorerVersion: options.scorerVersion ?? 'learn-v2.scorer.v1' }),
      ...(submissionId ? { submissionId } : {}),
      ...(options.omitEvidence || options.useCanonicalSubmission || kind === 'measurement_cold' || kind === 'measurement_delayed'
        ? {}
        : {
            sourceSnapshotIdsJson: JSON.stringify(options.overrideSourceSnapshotIds ?? [String(graph.sourceSnapshotId)]),
            contentRevisionPinsJson: JSON.stringify(options.overrideContentRevisionPins ?? defaultPins),
          }),
      contentRevision: proofContentRevision,
      masteryStateBefore: 'unseen',
      masteryStateAfter: options.masteryStateAfter ?? state,
      ...(options.readinessAttemptAction
        ? {
            masteryTransitionV2: {
              version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
              event: kind === 'measurement_delayed' ? 'delayed_pass' : 'independent_pass',
              reason: options.masteryTransitionReason ?? (kind === 'measurement_delayed' ? 'eligible_delayed_pass_retained' : 'unassisted_pass_independent'),
              readinessAttemptAction: options.readinessAttemptAction,
              revokesReadiness: false,
            },
          }
        : {
            masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
            masteryTransitionReason: options.masteryTransitionReason ?? (state === 'retained' ? 'eligible_delayed_pass_retained' : 'unassisted_pass_independent'),
          }),
      ...(options.validityStatus || options.masteryEligible !== undefined
        ? {
            validitySnapshot: {
              policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
              status: options.validityStatus ?? 'valid',
              measurementEligible: true,
              masteryEligible: options.masteryEligible ?? (options.validityStatus !== 'excluded'),
              exclusionReasons: [],
            },
          }
        : {}),
      masteryRecordRevision: recordRevision,
      result: state,
    }
    const attemptId = await ctx.db.insert('masteryAttempts', attemptDoc as never)

    let lastAttemptId: Id<'masteryAttempts'> | undefined = attemptId
    if (options.laterAssistedLastAttempt) {
      lastAttemptId = await ctx.db.insert('masteryAttempts', {
        userId,
        blueprintRevisionId: targetBpId,
        objectiveId,
        studySessionId: sessionId,
        sessionContentId: contentMeta.contentId,
        studyPlanRevisionId: graph.studyPlanRevisionId,
        kind: 'independent_application',
        attemptedAt: BASE_NOW - 1_000,
        idempotencyKey: `later-assisted-${objectiveName}-${Math.random().toString(36).slice(2, 8)}`,
        serverScorePercent: 90,
        usedHint: true,
        usedReveal: false,
        confidence: 4,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        scorerVersion: 'learn-v2.scorer.v1',
        sourceSnapshotIdsJson: JSON.stringify([String(graph.sourceSnapshotId)]),
        contentRevisionPinsJson: JSON.stringify(defaultPins),
        contentRevision: 1,
        masteryStateBefore: state,
        masteryStateAfter: state,
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        masteryTransitionReason: 'assisted_mastery_preserved',
        masteryRecordRevision: recordRevision + 1,
        result: state,
      })
    }

    const readinessAttemptId = options.omitReadinessAndLast || options.useLegacyPointerOnly
      ? undefined
      : (state === 'independent' || state === 'retained' ? attemptId : undefined)
    const effectiveLastId = options.omitReadinessAndLast ? undefined : lastAttemptId
    const effectiveRev = options.laterAssistedLastAttempt ? recordRevision + 1 : recordRevision

    const recordPatch = {
      state,
      recordRevision: effectiveRev,
      readinessAttemptId,
      lastAttemptId: effectiveLastId,
      lastAttemptAt: BASE_NOW - 1_000,
      ...(options.nextReviewAt !== undefined ? { nextReviewAt: options.nextReviewAt } : {}),
      updatedAt: BASE_NOW - 1_000,
    }

    if (existing) {
      await ctx.db.patch(existing._id, recordPatch)
      return { attemptId, recordId: existing._id, submissionId }
    }
    const recordId = await ctx.db.insert('masteryRecords', {
      userId,
      blueprintRevisionId: graph.blueprintRevisionId,
      objectiveId,
      scopeKey,
      ...recordPatch,
    })
    return { attemptId, recordId, submissionId, measurementClaimId, measurementSupportId, proofSessionContentId }
  })
}

async function seedValidCalibrationCredit(
  graph: SeedGraphResult,
  targetObjectiveName: string,
  options: {
    acceptedAt?: number
    scorePercent?: number
    assisted?: boolean
    validityStatus?: 'valid' | 'excluded'
    calibratedObjectiveNames?: string[]
  } = {},
) {
  const userId = OWNER.tokenIdentifier
  const acceptedAt = options.acceptedAt ?? (BASE_NOW - 24 * 60 * 60_000)
  const scorePercent = options.scorePercent ?? 88
  const names = options.calibratedObjectiveNames ?? Object.keys(graph.objectives)

  return await graph.t.run(async (ctx) => {
    const base = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: acceptedAt }
    let targetAttemptId!: Id<'masteryAttempts'>
    let targetResponseId!: Id<'learnResponses'>
    for (const name of names) {
      const objectiveId = graph.objectives[name]!
      const capability = {
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: sha256LearnDigest(ASSESSMENT_CONTRACT),
        depth: 'working' as const,
      }
      const calCaseId = await ctx.db.insert('learnAssessmentCases', {
        ...base,
        caseKey: `cal-case-${name}-${Math.random().toString(36).slice(2, 8)}`,
        scenarioFingerprint: 'c'.repeat(64),
        solutionFingerprint: 'd'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      const assessmentPins = {
        kind: 'calibration' as const,
        caseId: calCaseId,
        promptDigest: `cal-prompt-${name}`,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: sha256LearnDigest(ASSESSMENT_CONTRACT),
        supportManifestDigest: 'support-hash',
      }
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...base,
        scopeKind: 'v2',
        ...capability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: `cal-${name}-${Math.random().toString(36).slice(2, 8)}`,
        purpose: { kind: 'calibration' },
        assessmentPins,
        scoringBinding: SCORING_BINDING,
        phase: 'scored_pass',
        revision: 2,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: acceptedAt - 10_000,
        openAt: acceptedAt - 10_000,
        closeAt: acceptedAt + 60_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        ...base,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId,
        assessmentOpportunityId: oppId,
        purpose: 'calibration',
        status: 'granted',
        projectionDigest: 'cal-proj-hash',
        deliveryReceiptHash: `cal-receipt-${name}-${Math.random().toString(36).slice(2, 8)}`,
        serverTime: acceptedAt - 5_000,
        policyVersion: 'disclosure.v1',
        provenanceVersion: 'grant.v1',
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        ...base,
        learningVoidId: graph.learningVoidId,
        idempotencyKeyHash: `cal-hash-${name}-${Math.random().toString(36).slice(2, 8)}`,
        requestDigest: `cal-req-${name}`,
        commandVersion: 'accept.v1',
        result: { kind: 'rejected', reasonCode: 'pending' },
        expiresAt: acceptedAt + 86_400_000,
      })
      const isTarget = name === targetObjectiveName
      const payload = { kind: 'text' as const, text: `cal-${name}` }
      const payloadDigest = await privacyDigest(payload)
      const responseId = await ctx.db.insert('learnResponses', {
        ...base,
        scopeKind: 'v2',
        ...capability,
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        acceptedAt,
        payloadDigest,
        confidence: 4,
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          state: isTarget && options.assisted ? 'assisted' : 'unassisted',
          assistanceRevision: 1,
          substantiveHintUsedAt: isTarget && options.assisted ? acceptedAt - 1_000 : null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'unknown',
          pasteObserved: 'unknown',
          focusLossObserved: 'unknown',
          instrumentationVersion: 'instrumentation.v1',
          instrumentationProvenance: 'd5-fixture',
        },
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: isTarget ? (options.validityStatus ?? 'valid') : 'valid',
          measurementEligible: true,
          masteryEligible: isTarget ? (options.validityStatus !== 'excluded') : true,
          exclusionReasons: [],
        },
        bodyAvailability: 'available',
        currentEligibility: isTarget && options.validityStatus === 'excluded' ? 'excluded' : 'eligible',
        responseContractVersion: 'response.v1',
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId,
        assessmentOpportunityId: oppId,
        assessmentPins,
        scoringBinding: SCORING_BINDING,
        deliveryGrantId: grantId,
        baselineEpoch: 'd5-fixture-epoch',
        flow: 'v2_today',
      })
      await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId: responseId, acceptedAt }, expiresAt: undefined })
      await ctx.db.patch(oppId, { submissionId: responseId, deliveryGrantId: grantId })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        ...base,
        evidenceStatus: 'available',
        submissionId: responseId,
        learningVoidId: graph.learningVoidId,
        aggregate: { learningVoidId: graph.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: graph.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'support-hash',
        },
      })
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId,
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId,
        kind: 'calibration',
        attemptedAt: acceptedAt,
        acceptedAt,
        idempotencyKey: `cal-attempt-${name}-${Math.random().toString(36).slice(2, 8)}`,
        submissionId: responseId,
        assessmentOpportunityId: oppId,
        serverScorePercent: isTarget ? scorePercent : 85,
        usedHint: Boolean(isTarget && options.assisted),
        usedReveal: false,
        confidence: 4,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        scorerVersion: 'learn-v2.calibration-scorer.v1',
        sourceSnapshotIdsJson: JSON.stringify([String(graph.sourceSnapshotId)]),
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'provisionally_known',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        masteryTransitionReason: 'calibration_provisional',
        masteryRecordRevision: 1,
        result: 'provisionally_known',
      })
      if (isTarget) {
        targetAttemptId = attemptId
        targetResponseId = responseId
        const scopeKey = await masteryScopeKey(userId, graph.blueprintRevisionId, objectiveId)
        const existing = await ctx.db.query('masteryRecords')
          .withIndex('by_userId_and_scopeKey', q => q.eq('userId', userId).eq('scopeKey', scopeKey))
          .unique()
        if (existing) {
          await ctx.db.patch(existing._id, {
            state: 'provisionally_known',
            schedulingPriority: 'deprioritized',
            recordRevision: (existing.recordRevision ?? 0) + 1,
            lastAttemptId: attemptId,
            lastAttemptAt: acceptedAt,
            updatedAt: acceptedAt,
          })
        }
        else {
          await ctx.db.insert('masteryRecords', {
            userId,
            blueprintRevisionId: graph.blueprintRevisionId,
            objectiveId,
            scopeKey,
            state: 'provisionally_known',
            schedulingPriority: 'deprioritized',
            recordRevision: 1,
            lastAttemptId: attemptId,
            lastAttemptAt: acceptedAt,
            updatedAt: acceptedAt,
          })
        }
      }
    }
    return { attemptId: targetAttemptId, responseId: targetResponseId, expiresAt: acceptedAt + LEARN_V2_CALIBRATION_CREDIT_TTL_MS }
  })
}

describe('Phase D5: Prerequisite readiness & live session admission', () => {
  test('enables M1 Closed-Beta admission controls and enforces master phaseDAdmission kill-switch over Canvas', async () => {
    expect(flags.actualEpochCount).toBe(1)
    expect(flags.actualHasEpochs).toBe(true)
    expect(flags.actualControls).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })

    // Master phaseDAdmission=false overrides phaseDCanvasAdmission=true.
    flags.hasEpochs = true
    flags.phaseDAdmission = false
    flags.phaseDCanvasAdmission = true
    expect(isPhaseDProgressionEnabled('today')).toBe(false)
    expect(isPhaseDProgressionEnabled('canvas')).toBe(false)

    // With controls default-off, baseline dependent session behavior is completely unchanged.
    disablePhaseD()
    const graph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [['B', 'A']],
      sessionConfigs: {
        A: { scheduledStartAt: BASE_NOW + 60 * 60_000, scheduledEndAt: BASE_NOW + 90 * 60_000 },
        B: { scheduledStartAt: BASE_NOW - 60_000, scheduledEndAt: BASE_NOW + 30 * 60_000 },
      },
    })
    const today = await graph.owner.query(api.learnV2Today.getToday, {})
    expect(today).toMatchObject({ status: 'ready', sessionId: graph.sessions.B })
    const content = await graph.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessions.B! })
    expect(content?.blocks.length).toBeGreaterThan(0)
    const started = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'off-parity-start-b',
    })
    expect(started).toMatchObject({ status: 'in_progress', sessionContentId: graph.contents.B!.contentId })
    // Zero Phase D snapshots or protected work links written when default-off.
    const counts = await graph.t.run(async ctx => ({
      snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
      links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
    }))
    expect(counts).toEqual({ snapshots: 0, links: 0 })
  })

  test('enforces transitive A->B->C regression and diamond DAG deduplication with zero writes on denial, then permits fresh retry after repair', async () => {
    enablePhaseD(true)
    const chain = await seedGraph({
      objectiveNames: ['A', 'B', 'C'],
      edges: [['B', 'A'], ['C', 'B']],
      sessionConfigs: {
        A: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
        B: { scheduledStartAt: BASE_NOW + 2 * 60 * 60_000, scheduledEndAt: BASE_NOW + 3 * 60 * 60_000 },
        C: { scheduledStartAt: BASE_NOW - 60_000, scheduledEndAt: BASE_NOW + 30 * 60_000, secretText: true },
      },
    })
    // B stays independent with valid proof while root A failed to needs_review.
    await seedMasteryProof(chain, 'B', { state: 'independent', scorePercent: 90 })
    await seedMasteryProof(chain, 'A', { state: 'needs_review', scorePercent: 55, omitReadinessAndLast: false })

    // Every Today & Canvas entry blocks C on transitive ancestor A with zero side effects.
    const startBlocked = await chain.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: chain.sessions.C!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-c-trans-1',
    })
    expect(learnSessionAdmissionBlockSchema.parse(startBlocked)).toEqual({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: chain.sessions.C,
      blueprintRevisionId: chain.blueprintRevisionId,
      blockingPrerequisites: [{
        objectiveId: chain.objectives.A,
        state: 'needs_review',
        reason: 'state_insufficient',
      }],
      canRetryGeneration: false,
    })

    const attachBlocked = await chain.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: chain.sessions.C!,
      expectedSessionRevision: 2,
      idempotencyKey: 'attach-c-trans-1',
    })
    expect(attachBlocked).toEqual({
      kind: 'blocked',
      status: 'blocked',
      code: 'prerequisites_not_ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: chain.sessions.C,
      blueprintRevisionId: chain.blueprintRevisionId,
      blockingPrerequisites: [{
        objectiveId: chain.objectives.A,
        state: 'needs_review',
        reason: 'state_insufficient',
      }],
      canRetryGeneration: false,
    })

    // Zero writes, zero receipts, zero snapshots, zero threads created on denial.
    const stateAfterDenial = await chain.t.run(async ctx => ({
      session: await ctx.db.get(chain.sessions.C!),
      planReceipts: (await ctx.db.query('learnPlanCommandReceipts').collect()).length,
      canvasReceipts: (await ctx.db.query('learnActivityCommandReceipts').collect()).length,
      snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
      links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
      threads: (await ctx.db.query('learningThreads').collect()).length,
    }))
    expect(stateAfterDenial.session?.status).toBe('ready')
    expect(stateAfterDenial.session?.revision).toBe(2)
    expect(stateAfterDenial.planReceipts).toBe(0)
    expect(stateAfterDenial.canvasReceipts).toBe(0)
    expect(stateAfterDenial.snapshots).toBe(0)
    expect(stateAfterDenial.links).toBe(0)
    expect(stateAfterDenial.threads).toBe(0)

    // Repair A with valid independent proof -> fresh retry with the SAME idempotencyKey now succeeds!
    await seedMasteryProof(chain, 'A', { state: 'independent', scorePercent: 84, recordRevision: 2 })
    const startAfterRepair = await chain.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: chain.sessions.C!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-c-trans-1',
    })
    expect(startAfterRepair).toEqual({
      status: 'in_progress',
      sessionContentId: chain.contents.C!.contentId,
      sessionContentRevision: 1,
    })

    // Diamond graph: A -> B, A -> C, B -> D, C -> D deduplicates A and sorts blockers by objectiveId.
    const diamond = await seedGraph({
      objectiveNames: ['A', 'B', 'C', 'D'],
      edges: [['B', 'A'], ['C', 'A'], ['D', 'B'], ['D', 'C']],
    })
    await seedMasteryProof(diamond, 'B', { state: 'independent', scorePercent: 85 })
    await seedMasteryProof(diamond, 'A', { state: 'learning', scorePercent: 60 })
    await seedMasteryProof(diamond, 'C', { state: 'provisionally_known', kind: 'calibration', scorePercent: 95 })

    const diamondBlock = await diamond.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: diamond.sessions.D!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'diamond-start-d',
    })
    const expectedBlockers = [
      { objectiveId: diamond.objectives.A!, state: 'learning', reason: 'state_insufficient' },
      { objectiveId: diamond.objectives.C!, state: 'provisionally_known', reason: 'state_insufficient' },
    ].sort((l, r) => String(l.objectiveId).localeCompare(String(r.objectiveId)))
    expect(diamondBlock).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: expectedBlockers,
      canRetryGeneration: false,
    })
  })

  test('enforces full 79/80 + mastery state matrix, calibration non-readiness, preserved readinessAttemptId, due-review admissibility, measurement_delayed mastery-awarding proof, and root remediation', async () => {
    enablePhaseD(true)

    // Root remediation: root objective in needs_review MUST remain startable!
    const rootGraph = await seedGraph({ objectiveNames: ['Root'], edges: [] })
    await seedMasteryProof(rootGraph, 'Root', { state: 'needs_review', scorePercent: 40 })
    const rootToday = await rootGraph.owner.query(api.learnV2Today.getToday, {})
    expect(rootToday).toMatchObject({ status: 'ready', sessionId: rootGraph.sessions.Root })
    const rootStart = await rootGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: rootGraph.sessions.Root!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'root-remediation-start',
    })
    expect(rootStart).toMatchObject({ status: 'in_progress', sessionContentId: rootGraph.contents.Root!.contentId })

    // Non-qualifying mastery states all block with state_insufficient.
    for (const nonQualState of ['unseen', 'learning', 'guided', 'provisionally_known', 'needs_review', 'blocked'] as const) {
      const g = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
      if (nonQualState !== 'unseen') {
        await seedMasteryProof(g, 'A', {
          state: nonQualState,
          kind: nonQualState === 'provisionally_known' ? 'calibration' : 'independent_application',
          scorePercent: nonQualState === 'provisionally_known' ? 95 : 80,
          usedHint: nonQualState === 'guided',
        })
      }
      const res = await g.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: g.sessions.B!,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: `state-${nonQualState}`,
      })
      expect(res).toMatchObject({
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: [{ objectiveId: g.objectives.A, state: nonQualState, reason: 'state_insufficient' }],
      })
    }

    // 79% unassisted, 80% assisted (hint), 80% assisted (reveal), and 80% calibration all fail proof_unavailable even if state was independent.
    const proofRejectCases = [
      { label: '79_unassisted', scorePercent: 79, usedHint: false, usedReveal: false, kind: 'independent_application' as const },
      { label: '80_hint', scorePercent: 80, usedHint: true, usedReveal: false, kind: 'independent_application' as const },
      { label: '80_reveal', scorePercent: 80, usedHint: false, usedReveal: true, kind: 'independent_application' as const },
      { label: '80_calibration', scorePercent: 80, usedHint: false, usedReveal: false, kind: 'calibration' as const },
      { label: '80_cold_measurement', scorePercent: 80, usedHint: false, usedReveal: false, kind: 'measurement_cold' as const },
      { label: '80_non_mastery_delayed', scorePercent: 80, usedHint: false, usedReveal: false, kind: 'measurement_delayed' as const },
    ]
    for (const tc of proofRejectCases) {
      const g = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
      await seedMasteryProof(g, 'A', {
        state: 'independent',
        scorePercent: tc.scorePercent,
        usedHint: tc.usedHint,
        usedReveal: tc.usedReveal,
        kind: tc.kind,
        masteryEligible: tc.kind === 'measurement_delayed' ? false : undefined,
      })
      const res = await g.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: g.sessions.B!,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: `reject-${tc.label}`,
      })
      expect(res, tc.label).toMatchObject({
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: [{ objectiveId: g.objectives.A, state: 'independent', reason: 'proof_unavailable' }],
      })
    }

    // 80% unassisted + later assisted pass preserving readinessAttemptId + due review alone -> ADMISSIBLE!
    const preservedGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(preservedGraph, 'A', {
      state: 'independent',
      scorePercent: 80,
      laterAssistedLastAttempt: true,
      nextReviewAt: BASE_NOW - 86_400_000, // review due!
    })
    expect(await preservedGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: preservedGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'preserved-and-due-review',
    })).toMatchObject({ status: 'in_progress' })

    // Retained via canonical Phase C/D mastery-awarding measurement_delayed pass -> ADMISSIBLE!
    const delayedGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(delayedGraph, 'A', {
      state: 'retained',
      kind: 'measurement_delayed',
      scorePercent: 82,
      useCanonicalSubmission: true,
      readinessAttemptAction: 'establish',
      masteryStateAfter: 'retained',
      validityStatus: 'valid',
      masteryEligible: true,
      nextReviewAt: BASE_NOW - 10_000,
    })
    expect(await delayedGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: delayedGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'delayed-retained-pass',
    })).toMatchObject({ status: 'in_progress' })

    // Valid unassisted Retained failure revokes readiness cleanly.
    const revokedRetained = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(revokedRetained, 'A', {
      state: 'needs_review',
      kind: 'retained_transfer',
      scorePercent: 60,
      omitReadinessAndLast: false,
    })
    expect(await revokedRetained.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: revokedRetained.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'revoked-retained-fail',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: revokedRetained.objectives.A, state: 'needs_review', reason: 'state_insufficient' }],
    })
  })

  test('verifies legacy lastAttemptId without history scan, foreign scope rejection, live T0 purge/tombstone/conflict/rights/access loss, and refuses silent repair via newer snapshot', async () => {
    enablePhaseD(true)

    // 1. Legacy record without readinessAttemptId: valid lastAttemptId succeeds.
    const legacyOk = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(legacyOk, 'A', { state: 'independent', scorePercent: 86, useLegacyPointerOnly: true })
    expect(await legacyOk.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: legacyOk.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'legacy-valid-start',
    })).toMatchObject({ status: 'in_progress' })

    // 2. Legacy record without readinessAttemptId whose lastAttemptId is assisted fails closed (no history scan even though an older valid attempt exists!).
    const legacyNoScan = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(legacyNoScan, 'A', {
      state: 'independent',
      scorePercent: 86,
      useLegacyPointerOnly: true,
      laterAssistedLastAttempt: true,
    })
    expect(await legacyNoScan.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: legacyNoScan.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'legacy-no-history-scan',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: legacyNoScan.objectives.A, state: 'independent', reason: 'proof_unavailable' }],
    })

    // 3. Proof belonging to another blueprintRevisionId fails closed with proof_unavailable.
    const foreignBp = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const otherBpId = await foreignBp.t.run(ctx => ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId: foreignBp.blueprintId,
      learningVoidId: foreignBp.learningVoidId,
      revision: 2,
      recordRevision: 1,
      status: 'draft',
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW,
    }))
    await seedMasteryProof(foreignBp, 'A', { state: 'independent', overrideBlueprintRevisionId: otherBpId })
    expect(await foreignBp.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: foreignBp.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'foreign-bp-proof',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: foreignBp.objectives.A, state: 'independent', reason: 'proof_unavailable' }],
    })

    // 4. Purged proof source blocks with evidence_unavailable; adding a newer accepted snapshot for the same identity does NOT silently repair it.
    const purgedGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(purgedGraph, 'A', { state: 'independent', scorePercent: 90 })
    await purgedGraph.t.run(async (ctx) => {
      const bIdentity = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedGraph.learningVoidId,
        origin: 'user_url',
        externalKey: 'thermo-b-source',
      })
      const bSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedGraph.learningVoidId,
        blueprintRevisionId: purgedGraph.blueprintRevisionId,
        sourceIdentityId: bIdentity,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: BASE_NOW,
      })
      const bExcerpt = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: bSnap,
        locator: 'p.2',
        excerpt: 'B supported excerpt.',
        rightsStatus: 'permitted',
      })
      await ctx.db.patch(purgedGraph.contents.B!.supportId, {
        sourceSnapshotId: bSnap,
        sourceExcerptId: bExcerpt,
      })
      await ctx.db.patch(purgedGraph.sourceSnapshotId, { evidencePurgedAt: BASE_NOW })
      const newerSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedGraph.learningVoidId,
        blueprintRevisionId: purgedGraph.blueprintRevisionId,
        sourceIdentityId: purgedGraph.sourceIdentityId,
        revision: 2,
        recordRevision: 2,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: BASE_NOW + 1_000,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: newerSnap,
        locator: 'p.1',
        excerpt: 'Newer revision cannot repair purged proof.',
        rightsStatus: 'permitted',
      })
    })
    expect(await purgedGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: purgedGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'purged-proof-source',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: purgedGraph.objectives.A, state: 'independent', reason: 'evidence_unavailable' }],
    })

    // 5. Tombstoned identity, unresolved conflict, prohibited rights, and lost folder-document access BEFORE purge all block with evidence_unavailable.
    for (const lossKind of ['tombstoned', 'conflicting', 'prohibited', 'folder_doc_access_lost'] as const) {
      const g = await seedGraph({
        objectiveNames: ['A', 'B'],
        edges: [['B', 'A']],
        folderBackedSource: lossKind === 'folder_doc_access_lost',
      })
      await seedMasteryProof(g, 'A', { state: 'independent', scorePercent: 90 })
      await g.t.run(async (ctx) => {
        const bIdentity = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: g.learningVoidId,
          origin: 'user_url',
          externalKey: `b-indep-${lossKind}`,
        })
        const bSnap = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          sourceIdentityId: bIdentity,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          createdAt: BASE_NOW,
        })
        const bExcerpt = await ctx.db.insert('learnSourceExcerpts', {
          userId: OWNER.tokenIdentifier,
          sourceSnapshotId: bSnap,
          locator: 'p.3',
          excerpt: 'B independent excerpt.',
          rightsStatus: 'permitted',
        })
        await ctx.db.patch(g.contents.B!.supportId, { sourceSnapshotId: bSnap, sourceExcerptId: bExcerpt })

        if (lossKind === 'tombstoned') {
          await ctx.db.patch(g.sourceIdentityId, { tombstonedAt: BASE_NOW })
        }
        else if (lossKind === 'conflicting') {
          await ctx.db.patch(g.sourceSnapshotId, { conflictStatus: 'unresolved' })
        }
        else if (lossKind === 'prohibited') {
          await ctx.db.patch(g.sourceSnapshotId, { rightsStatus: 'prohibited' })
        }
        else {
          await ctx.db.patch(g.documentId, { status: 'failed', sourceRevision: 'doc-rev-replaced' })
        }
      })
      expect(await g.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: g.sessions.B!,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: `loss-${lossKind}`,
      }), lossKind).toMatchObject({
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: [{ objectiveId: g.objectives.A, state: 'independent', reason: 'evidence_unavailable' }],
      })
    }
  })

  test('fails closed with prerequisite_graph_invalid on cycle, self-edge, duplicate edge, missing node, foreign edge, >15 objectives, >60 edges, and proof bounds overflow', async () => {
    enablePhaseD(true)

    const cyclic = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A'], ['A', 'B']] })
    expect(await cyclic.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: cyclic.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'graph-cycle',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['cycle_detected'], canRetryGeneration: false })

    const selfEdge = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'B']] })
    expect(await selfEdge.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: selfEdge.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'graph-self',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['self_edge'] })

    const dupEdge = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A'], ['B', 'A']] })
    expect(await dupEdge.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: dupEdge.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'graph-dup',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['duplicate_edge'] })

    const foreignEdge = await seedGraph({ objectiveNames: ['A', 'B'], edges: [] })
    await foreignEdge.t.run(async (ctx) => {
      const otherBp = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER.tokenIdentifier,
        blueprintId: foreignEdge.blueprintId,
        learningVoidId: foreignEdge.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'draft',
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const foreignObj = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: otherBp,
        order: 0,
        title: 'Foreign Obj',
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: foreignEdge.blueprintRevisionId,
        objectiveId: foreignEdge.objectives.B!,
        prerequisiteObjectiveId: foreignObj,
      })
    })
    expect(await foreignEdge.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: foreignEdge.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'graph-foreign-edge',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['foreign_edge_scope'] })

    const sixteen = await seedGraph({
      objectiveNames: Array.from({ length: 16 }, (_, i) => `O${i}`),
      edges: [],
    })
    expect(await sixteen.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: sixteen.sessions.O0!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'graph-16-objectives',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['objective_limit_exceeded'] })

    const edges61: Array<[string, string]> = []
    for (let i = 1; i < 15 && edges61.length < 61; i++) {
      for (let j = 0; j < i && edges61.length < 61; j++) {
        edges61.push([`O${i}`, `O${j}`])
      }
    }
    const sixtyOneEdges = await seedGraph({
      objectiveNames: Array.from({ length: 15 }, (_, i) => `O${i}`),
      edges: edges61,
    })
    expect(await sixtyOneEdges.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: sixtyOneEdges.sessions.O14!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'graph-61-edges',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['edge_limit_exceeded'] })

    const overflowClaims = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const thirtyThreePins = Array.from({ length: 33 }, (_, i) => ({
      claimId: `claim-overflow-${i}`,
      supportId: `support-overflow-${i}`,
      sourceExcerptId: String(overflowClaims.sourceExcerptId),
      sourceSnapshotId: String(overflowClaims.sourceSnapshotId),
      sourceRevisionNumber: 1,
      sourceRecordRevision: 1,
      sourceRevision: 'doc-rev-1',
      excerptLocator: 'p.1',
      verifierVersion: 'learn-v2.entailment.v2',
    }))
    await seedMasteryProof(overflowClaims, 'A', { state: 'independent', overrideContentRevisionPins: thirtyThreePins })
    expect(await overflowClaims.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: overflowClaims.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'proof-overflow-33-claims',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['proof_limit_exceeded'] })

    const overflowSupports = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const nineSupportPins = Array.from({ length: 9 }, (_, i) => ({
      claimId: String(overflowSupports.contents.A!.claimId),
      supportId: `support-nine-${i}`,
      sourceExcerptId: String(overflowSupports.sourceExcerptId),
      sourceSnapshotId: String(overflowSupports.sourceSnapshotId),
      sourceRevisionNumber: 1,
      sourceRecordRevision: 1,
      sourceRevision: 'doc-rev-1',
      excerptLocator: 'p.1',
      verifierVersion: 'learn-v2.entailment.v2',
    }))
    await seedMasteryProof(overflowSupports, 'A', { state: 'independent', overrideContentRevisionPins: nineSupportPins })
    expect(await overflowSupports.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: overflowSupports.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'proof-overflow-9-supports',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['proof_limit_exceeded'] })

    const overflowSources = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const sixtyFiveSourceIds = await overflowSources.t.run(async (ctx) => {
      const ids: string[] = [String(overflowSources.sourceSnapshotId)]
      for (let i = 1; i < 65; i++) {
        const snap = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: overflowSources.learningVoidId,
          blueprintRevisionId: overflowSources.blueprintRevisionId,
          sourceIdentityId: overflowSources.sourceIdentityId,
          revision: i + 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          createdAt: BASE_NOW + i,
        })
        ids.push(String(snap))
      }
      return ids
    })
    await seedMasteryProof(overflowSources, 'A', {
      state: 'independent',
      overrideSourceSnapshotIds: sixtyFiveSourceIds,
      overrideContentRevisionPins: undefined,
    })
    await overflowSources.t.run(async (ctx) => {
      const attempts = await ctx.db.query('masteryAttempts').collect()
      for (const att of attempts) {
        if (att.objectiveId === overflowSources.objectives.A) {
          await ctx.db.patch(att._id, { contentRevisionPinsJson: undefined })
        }
      }
    })
    expect(await overflowSources.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: overflowSources.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'proof-overflow-65-sources',
    })).toMatchObject({ status: 'blocked', code: 'prerequisite_graph_invalid', graphReasonCodes: ['proof_limit_exceeded'] })
  })

  test('blocks attach -> prerequisite failure -> stale replay / resume / start and prevents unstarted dependent text leak across Today, Journey, and Canvas', async () => {
    enablePhaseD(true)
    const graph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [['B', 'A']],
      sessionConfigs: {
        A: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
        B: { scheduledStartAt: BASE_NOW - 60_000, scheduledEndAt: BASE_NOW + 30 * 60_000, secretText: true },
      },
    })
    await seedMasteryProof(graph, 'A', { state: 'independent', scorePercent: 88 })

    const attached = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      idempotencyKey: 'attach-b-before-fail',
    })
    expect(attached).toMatchObject({ kind: 'attached', replayed: false })
    if (attached.kind !== 'attached') throw new Error('Expected attachment while prerequisite is ready')

    // Prerequisite A fails BEFORE B is started!
    await seedMasteryProof(graph, 'A', { state: 'needs_review', scorePercent: 45, recordRevision: 2 })

    // Stale attachment replay AND linked reuse block with zero writes.
    expect(await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      idempotencyKey: 'attach-b-before-fail',
    })).toMatchObject({ kind: 'blocked', status: 'blocked', code: 'prerequisites_not_ready', canRetryGeneration: false })

    expect(await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      idempotencyKey: 'attach-b-fresh-after-fail',
    })).toMatchObject({ kind: 'blocked', status: 'blocked', code: 'prerequisites_not_ready', canRetryGeneration: false })

    // Canvas reads withhold all unstarted dependent text.
    const canvasRead = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
    expect(canvasRead).toMatchObject({
      status: 'blocked',
      recoveryState: 'blocked',
      responsePrompt: null,
      activity: {
        primitive: null,
        evidenceScope: { integrityState: 'blocked', sourceRefs: [] },
        fallback: { body: '' },
      },
      readiness: {
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: [{ objectiveId: graph.objectives.A, state: 'needs_review', reason: 'state_insufficient' }],
        canRetryGeneration: false,
      },
    })
    expect(JSON.stringify(canvasRead)).not.toContain(SECRET_DEPENDENT_EXPLANATION)
    expect(JSON.stringify(canvasRead)).not.toContain(SECRET_DEPENDENT_APPLICATION)

    const canvasDelivery = await graph.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
      threadId: attached.threadId,
      idempotencyKey: 'canvas-delivery-after-fail',
    })
    expect(canvasDelivery.value).toMatchObject({ status: 'blocked', responsePrompt: null, activity: { primitive: null } })
    expect(JSON.stringify(canvasDelivery)).not.toContain(SECRET_DEPENDENT_EXPLANATION)
    expect(JSON.stringify(canvasDelivery)).not.toContain(SECRET_DEPENDENT_APPLICATION)

    const threadProjection = await graph.owner.query(api.learnAdaptive.getThread, { threadId: attached.threadId })
    expect(threadProjection?.thread.evidenceState).toBe('blocked')
    expect(threadProjection?.nextAction.kind).toBe('recover')
    expect(JSON.stringify(threadProjection)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const resumeCandidates = await graph.owner.query(api.learnAdaptive.listResumeCandidates, {})
    const candidateForB = resumeCandidates.find(c => c.threadId === attached.threadId)
    expect(candidateForB?.reason).not.toBe('unfinished_activity')

    // Pause + resumeThread on unstarted stale attachment blocks with ZERO lifecycle change and ZERO command receipt!
    const left = await graph.owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: attached.threadId,
      expectedRevision: 2,
      idempotencyKey: 'leave-b-before-resume',
    })
    expect(left.kind).toBe('ok')
    const receiptsBeforeResume = await graph.t.run(async ctx => (await ctx.db.query('learnActivityCommandReceipts').collect()).length)

    const resumeBlocked = await graph.owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'resume-b-after-fail',
    })
    expect(resumeBlocked).toMatchObject({
      kind: 'blocked',
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: graph.objectives.A, state: 'needs_review', reason: 'state_insufficient' }],
      canRetryGeneration: false,
    })
    const afterBlockedResume = await graph.t.run(async ctx => ({
      thread: await ctx.db.get(attached.threadId),
      receiptCount: (await ctx.db.query('learnActivityCommandReceipts').collect()).length,
    }))
    expect(afterBlockedResume.thread?.lifecycle).toBe('paused')
    expect(afterBlockedResume.thread?.revision).toBe(3)
    expect(afterBlockedResume.receiptCount).toBe(receiptsBeforeResume)

    // When A is due today in needs_review, Today prioritizes root remediation A (not dependent B).
    const todayRootRemediation = await graph.owner.query(api.learnV2Today.getToday, {})
    expect(todayRootRemediation).toMatchObject({
      status: 'ready',
      sessionId: graph.sessions.A,
    })

    // When only dependent B is scheduled today (A moved to tomorrow), Today blocks B and withholds all unstarted text!
    await graph.t.run(ctx => ctx.db.patch(graph.sessions.A!, {
      scheduledStartAt: BASE_NOW + 24 * 60 * 60_000,
      scheduledEndAt: BASE_NOW + 25 * 60 * 60_000,
    }))
    const todayBlocked = await graph.owner.query(api.learnV2Today.getToday, {})
    expect(todayBlocked).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      reason: 'prerequisites_not_ready',
      canRetryGeneration: false,
    })
    expect(JSON.stringify(todayBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const contentBlocked = await graph.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessions.B! })
    expect(contentBlocked).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blocks: [],
      claims: [],
      supports: [],
      canRetryGeneration: false,
    })
    expect(JSON.stringify(contentBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)
    expect(JSON.stringify(contentBlocked)).not.toContain(SECRET_DEPENDENT_APPLICATION)

    const contentDeliveryBlocked = await graph.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: graph.sessions.B!,
      idempotencyKey: 'content-delivery-after-fail',
    })
    expect(contentDeliveryBlocked.value).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready', blocks: [] })
    expect(JSON.stringify(contentDeliveryBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const journeyCandidate = await graph.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: graph.learningVoidId,
      studySessionId: graph.sessions.B!,
    })
    expect(journeyCandidate).toMatchObject({
      content: null,
      readiness: { status: 'blocked', code: 'prerequisites_not_ready', canRetryGeneration: false },
    })

    // Start rechecks after attachment -> blocked with zero writes!
    expect(await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-after-attach-fail',
    })).toMatchObject({ status: 'blocked', code: 'prerequisites_not_ready', canRetryGeneration: false })

    // Repair A -> resumeThread (same key!), getCanvas, and startStudySession all recover cleanly!
    await seedMasteryProof(graph, 'A', { state: 'independent', scorePercent: 92, recordRevision: 3 })
    const resumedOk = await graph.owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'resume-b-after-fail',
    })
    expect(resumedOk).toMatchObject({ kind: 'ok', value: { lifecycle: 'ready' } })
    const canvasRecovered = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
    expect(canvasRecovered?.status).toBe('ready')
    expect(canvasRecovered?.activity.primitive).not.toBeNull()
    expect(await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-after-attach-fail',
    })).toMatchObject({ status: 'in_progress' })
  })

  test('persists readiness snapshot & protected-work replacement guard atomically on start, preserves exact replay, permits continuation after prerequisite regression, and blocks own-evidence/access/cancel loss', async () => {
    enablePhaseD(true)
    const graph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [['B', 'A']],
      sessionConfigs: {
        A: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
        B: { scheduledStartAt: BASE_NOW - 60_000, scheduledEndAt: BASE_NOW + 30 * 60_000 },
      },
    })
    const bSourceId = await graph.t.run(async (ctx) => {
      const bIdentity = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: graph.learningVoidId,
        origin: 'user_url',
        externalKey: 'b-own-source',
      })
      const bSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        sourceIdentityId: bIdentity,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: BASE_NOW,
      })
      const bExcerpt = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: bSnap,
        locator: 'p.4',
        excerpt: 'B own supported excerpt.',
        rightsStatus: 'permitted',
      })
      await ctx.db.patch(graph.contents.B!.supportId, { sourceSnapshotId: bSnap, sourceExcerptId: bExcerpt })
      return bSnap
    })

    const proofA = await seedMasteryProof(graph, 'A', { state: 'independent', scorePercent: 90 })
    const attached = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      idempotencyKey: 'attach-b-atomic-01',
    })
    if (attached.kind !== 'attached') throw new Error('Expected Canvas attachment')

    // Start B BEFORE A regresses!
    const started = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-atomic',
    })
    expect(started).toEqual({
      status: 'in_progress',
      sessionContentId: graph.contents.B!.contentId,
      sessionContentRevision: 1,
    })

    const persisted = await graph.t.run(async (ctx) => {
      const session = (await ctx.db.get(graph.sessions.B!))!
      const snapshots = await ctx.db.query('learnReadinessSnapshots').collect()
      const snapshotSources = await ctx.db.query('learnReadinessSnapshotSources').collect()
      const protectedLinks = await ctx.db.query('learnProtectedWorkLinks').collect()
      const guard = await ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', graph.learningVoidId))
        .unique()
      const blockers = await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: graph.learningVoidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: graph.blueprintRevisionId,
      })
      return { session, snapshots, snapshotSources, protectedLinks, guard, blockers }
    })
    expect(persisted.session.status).toBe('in_progress')
    expect(persisted.session.readinessSnapshotId).toBeDefined()
    expect(persisted.snapshots).toHaveLength(1)
    expect(persisted.snapshots[0]).toMatchObject({
      _id: persisted.session.readinessSnapshotId,
      version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: graph.sessions.B,
      primaryObjectiveId: graph.objectives.B,
      sessionContentId: graph.contents.B!.contentId,
      contentRevision: 1,
      evidenceStatus: 'available',
      observedAncestors: [{
        objectiveId: graph.objectives.A,
        state: 'independent',
        recordRevision: 1,
        proofAttemptId: proofA.attemptId,
        proofRevision: 1,
      }],
      sourceSnapshotIds: [graph.sourceSnapshotId],
    })
    expect(persisted.snapshotSources).toHaveLength(1)
    expect(persisted.snapshotSources[0]?.sourceSnapshotId).toBe(graph.sourceSnapshotId)
    expect(persisted.protectedLinks).toHaveLength(1)
    expect(persisted.protectedLinks[0]).toMatchObject({
      workKind: 'admitted_session',
      status: 'active',
      studySessionId: graph.sessions.B,
    })
    expect(persisted.guard?.guardRevision).toBeGreaterThanOrEqual(2)
    expect(persisted.blockers).toMatchObject({
      status: 'blocked',
      code: 'revision_replacement_deferred',
      reasonCodes: expect.arrayContaining(['active_admitted_session']),
    })

    // Regress prerequisite A AFTER B is admitted -> continuation & exact replay remain permitted!
    await seedMasteryProof(graph, 'A', { state: 'needs_review', scorePercent: 40, recordRevision: 2 })

    const exactReplay = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-atomic',
    })
    expect(exactReplay).toEqual(started)

    const afterReplayCounts = await graph.t.run(async ctx => ({
      snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
      links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
    }))
    expect(afterReplayCounts).toEqual({ snapshots: 1, links: 1 })

    expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessions.B! })).toMatchObject({
      _id: graph.contents.B!.contentId,
      status: 'published',
    })
    // When A is due today in needs_review, Today prioritizes root remediation A; when A is scheduled tomorrow, Today keeps in_progress B runnable.
    expect(await graph.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'ready',
      sessionId: graph.sessions.A,
    })
    await graph.t.run(ctx => ctx.db.patch(graph.sessions.A!, {
      scheduledStartAt: BASE_NOW + 24 * 60 * 60_000,
      scheduledEndAt: BASE_NOW + 25 * 60 * 60_000,
    }))
    expect(await graph.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'ready',
      sessionId: graph.sessions.B,
    })
    expect(await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toMatchObject({
      status: 'started',
    })
    const leftInProg = await graph.owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: attached.threadId,
      expectedRevision: 2,
      idempotencyKey: 'leave-in-progress-b',
    })
    expect(leftInProg.kind).toBe('ok')
    expect(await graph.owner.mutation(api.learnAdaptive.resumeThread, {
      threadId: attached.threadId,
      expectedRevision: 3,
      idempotencyKey: 'resume-in-progress-b',
    })).toMatchObject({ kind: 'ok' })

    // Replay cannot retarget content revision or admit a different start request.
    await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 2,
      idempotencyKey: 'start-b-atomic',
    })).rejects.toThrow(/Idempotency key was already used for a different request/)

    await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-different-key',
    })).rejects.toThrow(/Study session is not ready/)

    // Own-evidence loss STILL blocks continuation and exact start replay!
    await graph.t.run(ctx => ctx.db.patch(bSourceId, { evidencePurgedAt: BASE_NOW + 1_000 }))
    expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessions.B! })).toBeNull()
    expect(await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toMatchObject({ status: 'blocked', responsePrompt: null })
    await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-atomic',
    })).rejects.toThrow(/Study session is not ready/)

    // Restore B's own evidence, then archive the Void -> continuation and exact start replay are blocked!
    await graph.t.run(async (ctx) => {
      await ctx.db.patch(bSourceId, { evidencePurgedAt: undefined })
      await ctx.db.patch(graph.learningVoidId, { status: 'archived' })
    })
    expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessions.B! })).toBeNull()
    await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-atomic',
    })).rejects.toThrow()

    // Restore Void, then delete backing folder -> continuation and exact start replay are blocked!
    await graph.t.run(async (ctx) => {
      await ctx.db.patch(graph.learningVoidId, { status: 'active' })
      await ctx.db.delete(graph.folderId)
    })
    expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessions.B! })).toBeNull()
    await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-atomic',
    })).rejects.toThrow()

    // Restore folder, then cancel session -> exact start replay cannot revive cancelled session!
    await graph.t.run(async (ctx) => {
      const restoredFolderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Physics D5 Restored', documentCount: 1 })
      await ctx.db.patch(graph.learningVoidId, { folderId: restoredFolderId })
      await ctx.db.patch(graph.sessions.B!, { status: 'cancelled' })
    })
    await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-b-atomic',
    })).rejects.toThrow(/Study session is not ready/)
  })

  test('consumes compact-workload and Brief-freshness seams, projects effective duration across Today/Journey/Canvas, and fails closed on expiry, revocation, rubric drift, or stale Brief', async () => {
    enablePhaseD(true)
    const graph = await seedGraph({
      objectiveNames: ['A', 'B', 'C'],
      edges: [],
      estimatedMinutes: { A: 90, B: 60, C: 60 },
      sessionConfigs: {
        A: {
          scheduledStartAt: BASE_NOW - 60_000,
          scheduledEndAt: BASE_NOW + 14 * 60_000,
          effectiveDurationMinutes: 15,
          originalEstimatedMinutes: 90,
          workloadTreatment: 'calibration_compact',
        },
        B: { scheduledStartAt: BASE_NOW + 3 * 60 * 60_000, scheduledEndAt: BASE_NOW + 4 * 60 * 60_000 },
        C: { scheduledStartAt: BASE_NOW + 5 * 60 * 60_000, scheduledEndAt: BASE_NOW + 6 * 60 * 60_000 },
      },
    })
    const cal = await seedValidCalibrationCredit(graph, 'A', { acceptedAt: BASE_NOW - 24 * 60 * 60_000 })
    await graph.t.run(ctx => ctx.db.patch(graph.sessions.A!, {
      workloadProofAttemptId: cal.attemptId,
      workloadExpiresAt: cal.expiresAt,
    }))

    // Valid compact session projects effective 15 min (not 90 min original estimate!) across Today, Journey, and Canvas!
    const today = await graph.owner.query(api.learnV2Today.getToday, {})
    expect(today).toMatchObject({
      status: 'ready',
      sessionId: graph.sessions.A,
      objective: { estimatedMinutes: 15 },
    })
    const candidate = await graph.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: graph.learningVoidId,
      studySessionId: graph.sessions.A!,
    })
    expect(candidate).toMatchObject({
      objective: { estimatedMinutes: 15 },
      content: { revision: 1 },
    })
    const attached = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessions.A!,
      expectedSessionRevision: 2,
      idempotencyKey: 'attach-compact-a',
    })
    expect(attached).toMatchObject({ kind: 'attached' })
    if (attached.kind !== 'attached') throw new Error('Expected compact Canvas attachment')
    const attachedThread = await graph.t.run(ctx => ctx.db.get(attached.threadId))
    expect(attachedThread?.availableTime).toBe('15')

    // Exact 30-day expiry (now === expiresAt) fails closed with compact_workload_invalid!
    vi.setSystemTime(cal.expiresAt)
    await graph.t.run(ctx => ctx.db.patch(graph.sessions.A!, {
      scheduledStartAt: cal.expiresAt - 60_000,
      scheduledEndAt: cal.expiresAt + 14 * 60_000,
    }))
    expect(await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'compact-expired-start',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['calibration_credit_expired']),
      canRetryGeneration: false,
    })

    // Return before expiry, then revoke calibration credit via D4 remediation -> fails closed with compact_workload_invalid!
    vi.setSystemTime(BASE_NOW)
    await graph.t.run(async (ctx) => {
      await ctx.db.patch(graph.sessions.A!, {
        scheduledStartAt: BASE_NOW - 60_000,
        scheduledEndAt: BASE_NOW + 14 * 60_000,
      })
      const scopeKey = await masteryScopeKey(OWNER.tokenIdentifier, graph.blueprintRevisionId, graph.objectives.A!)
      const rec = (await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeKey)).unique())!
      await ctx.db.patch(rec._id, {
        state: 'learning',
        schedulingPriority: 'remediation',
        remedialCause: {
          version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
          kind: 'calibration_nonqualifying',
          attemptId: cal.attemptId,
          scorePercent: 50,
          assisted: false,
          failedCriterionKeys: ['mechanism'],
          misconceptionTags: [],
          recordedAt: BASE_NOW - 1_000,
        },
      })
    })
    expect(await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'compact-revoked-start',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['calibration_credit_revoked_restored']),
      canRetryGeneration: false,
    })

    // Rubric drift, calibration source purge, and assisted/79% calibration each fail closed with compact_workload_invalid.
    const driftGraph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [],
      estimatedMinutes: { A: 90, B: 60 },
      sessionConfigs: {
        A: {
          scheduledStartAt: BASE_NOW - 60_000,
          scheduledEndAt: BASE_NOW + 14 * 60_000,
          effectiveDurationMinutes: 15,
          originalEstimatedMinutes: 90,
          workloadTreatment: 'calibration_compact',
        },
        B: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
      },
    })
    const driftCal = await seedValidCalibrationCredit(driftGraph, 'A', { acceptedAt: BASE_NOW - 12 * 60 * 60_000 })
    const driftedContract = {
      ...ASSESSMENT_CONTRACT,
      instructions: 'Drifted rubric instructions after calibration!',
    }
    await driftGraph.t.run(async (ctx) => {
      await ctx.db.patch(driftGraph.sessions.A!, {
        workloadProofAttemptId: driftCal.attemptId,
        workloadExpiresAt: driftCal.expiresAt,
      })
      await ctx.db.patch(driftGraph.objectives.A!, {
        assessmentContract: driftedContract,
      })
    })
    // Content rubric snapshot mismatching objective contract blocks with admission_authority_invalid.
    expect(await driftGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: driftGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'compact-content-rubric-mismatch',
    })).toMatchObject({
      status: 'blocked',
      code: 'admission_authority_invalid',
      canRetryGeneration: false,
    })
    // Once sessionContent matches the drifted objective rubric, calibration rubric drift blocks with compact_workload_invalid!
    await driftGraph.t.run(ctx => ctx.db.patch(driftGraph.contents.A!.contentId, {
      assessmentRubricSnapshot: JSON.stringify(driftedContract),
    }))
    expect(await driftGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: driftGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'compact-rubric-drift',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      canRetryGeneration: false,
    })

    const assistedCompactGraph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [],
      estimatedMinutes: { A: 90, B: 60 },
      sessionConfigs: {
        A: {
          scheduledStartAt: BASE_NOW - 60_000,
          scheduledEndAt: BASE_NOW + 14 * 60_000,
          effectiveDurationMinutes: 15,
          originalEstimatedMinutes: 90,
          workloadTreatment: 'calibration_compact',
        },
        B: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
      },
    })
    const assistedCal = await seedValidCalibrationCredit(assistedCompactGraph, 'A', {
      acceptedAt: BASE_NOW - 12 * 60 * 60_000,
      scorePercent: 79,
      assisted: true,
    })
    await assistedCompactGraph.t.run(ctx => ctx.db.patch(assistedCompactGraph.sessions.A!, {
      workloadProofAttemptId: assistedCal.attemptId,
      workloadExpiresAt: assistedCal.expiresAt,
    }))
    expect(await assistedCompactGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: assistedCompactGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'compact-assisted-79',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      canRetryGeneration: false,
    })

    // Purging the calibration source snapshot (while B's own session uses an independent intact source) also fails closed with compact_workload_invalid!
    const purgedCalGraph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [],
      estimatedMinutes: { A: 90, B: 60 },
      sessionConfigs: {
        A: {
          scheduledStartAt: BASE_NOW - 60_000,
          scheduledEndAt: BASE_NOW + 14 * 60_000,
          effectiveDurationMinutes: 15,
          originalEstimatedMinutes: 90,
          workloadTreatment: 'calibration_compact',
        },
        B: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
      },
    })
    const purgedCal = await seedValidCalibrationCredit(purgedCalGraph, 'A', { acceptedAt: BASE_NOW - 12 * 60 * 60_000 })
    await purgedCalGraph.t.run(async (ctx) => {
      await ctx.db.patch(purgedCalGraph.sessions.A!, {
        workloadProofAttemptId: purgedCal.attemptId,
        workloadExpiresAt: purgedCal.expiresAt,
      })
      const intactIdentity = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedCalGraph.learningVoidId,
        origin: 'user_url',
        externalKey: 'compact-a-own-intact-source',
      })
      const intactSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedCalGraph.learningVoidId,
        blueprintRevisionId: purgedCalGraph.blueprintRevisionId,
        sourceIdentityId: intactIdentity,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: BASE_NOW,
      })
      const intactExcerpt = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: intactSnap,
        locator: 'p.9',
        excerpt: 'Intact A session excerpt.',
        rightsStatus: 'permitted',
      })
      await ctx.db.patch(purgedCalGraph.contents.A!.supportId, {
        sourceSnapshotId: intactSnap,
        sourceExcerptId: intactExcerpt,
      })
      await ctx.db.patch(purgedCalGraph.sourceSnapshotId, { evidencePurgedAt: BASE_NOW })
    })
    expect(await purgedCalGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: purgedCalGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'compact-purged-cal-source',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      canRetryGeneration: false,
    })

    // New-format v2 content without Brief snapshot fails closed with stale_brief_input (brief_snapshot_missing).
    const briefGraph = await seedGraph({
      objectiveNames: ['Root'],
      edges: [],
      sessionConfigs: {
        Root: { contentVersion: 'learn-v2.session-content.v2' },
      },
    })
    expect(await briefGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: briefGraph.sessions.Root!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'v2-missing-brief',
    })).toMatchObject({
      status: 'blocked',
      code: 'stale_brief_input',
      staleReasonCodes: ['brief_snapshot_missing'],
      canRetryGeneration: false,
    })

    // Freeze a fresh Learner Brief snapshot for the v2 session.
    const briefSnapshotId = await briefGraph.t.run(async (ctx) => {
      const watermark = await computeScopedHistoryWatermarkForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoidId: briefGraph.learningVoidId,
        blueprintRevisionId: briefGraph.blueprintRevisionId,
        studyPlanRevisionId: briefGraph.studyPlanRevisionId,
        studySessionId: briefGraph.sessions.Root!,
        primaryObjectiveId: briefGraph.objectives.Root!,
      })
      const excerpt = (await ctx.db.get(briefGraph.sourceExcerptId))!
      const excerptDigest = sha256LearnDigest({ excerptId: excerpt._id, locator: excerpt.locator, excerpt: excerpt.excerpt ?? null })
      const recorded = await recordLearnerBriefSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: briefGraph.learningVoidId,
        blueprintRevisionId: briefGraph.blueprintRevisionId,
        studyPlanRevisionId: briefGraph.studyPlanRevisionId,
        studySessionId: briefGraph.sessions.Root!,
        primaryObjectiveId: briefGraph.objectives.Root!,
        sessionContentId: briefGraph.contents.Root!.contentId,
        asOfUtcMs: BASE_NOW,
        purpose: 'first_lesson',
        followUpReason: 'none',
        workload: 'standard',
        effectiveScheduledMinutes: 30,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: watermark.catalogRevision,
        historyCoverageWatermark: watermark.historyCoverageWatermark,
        selectedPins: {
          sourceSnapshotPins: [{
            sourceSnapshotId: briefGraph.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: briefGraph.sourceExcerptId,
            excerptDigest,
          }],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        commandIntentDigest: sha256LearnDigest({ intent: 'v2-brief' }),
        briefDigest: sha256LearnDigest({ version: LEARN_V2_LEARNER_BRIEF_VERSION }),
        executionInputDigest: sha256LearnDigest({ exec: 'v2-brief' }),
        now: BASE_NOW,
      })
      await ctx.db.patch(briefGraph.sessions.Root!, { activeBriefSnapshotId: recorded.briefSnapshotId })
      await ctx.db.patch(briefGraph.contents.Root!.contentId, { briefSnapshotId: recorded.briefSnapshotId })
      return recorded.briefSnapshotId
    })

    // Invalidate a Brief dependency -> fails closed with stale_brief_input!
    await briefGraph.t.run(async (ctx) => {
      const deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefSnapshotId', briefSnapshotId))
        .collect()
      await ctx.db.patch(deps[0]!._id, { invalidatedAt: BASE_NOW + 100, invalidationReason: 'source_dependency_changed' })
    })
    expect(await briefGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: briefGraph.sessions.Root!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'v2-stale-brief',
    })).toMatchObject({
      status: 'blocked',
      code: 'stale_brief_input',
      staleReasonCodes: expect.arrayContaining(['source_dependency_changed']),
      canRetryGeneration: false,
    })

    // Clear dependency invalidation -> fresh v2 Brief now admits cleanly!
    await briefGraph.t.run(async (ctx) => {
      const deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefSnapshotId', briefSnapshotId))
        .collect()
      await ctx.db.patch(deps[0]!._id, { invalidatedAt: undefined, invalidationReason: undefined })
    })
    expect(await briefGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: briefGraph.sessions.Root!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'v2-fresh-brief',
    })).toMatchObject({ status: 'in_progress' })
  })

  test('allows measurement-only delivery without Independent prerequisites while gating post-seal dependent teaching on Today and Canvas', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true

    const measNow = Date.parse('2027-03-07T15:00:00Z')
    vi.setSystemTime(measNow)
    flags.protocol = syntheticDeliveryProtocol(measNow)
    const scorerDef = {
      configurationId: 'today.synthetic',
      configurationVersion: 'today.synthetic.v1',
      kind: 'legacy_baseline' as const,
      requestedModel: 'synthetic/model',
      endpoint: null,
      identity: {
        mappingVersion: 'synthetic.identity.v1',
        canonicalModel: 'synthetic/model',
        family: 'synthetic',
        snapshotAssurance: 'unknown' as const,
        verifiedReturnedModels: [],
      },
    }
    const savedScorer = await sealLearnScorerConfiguration(scorerDef)
    const scorerRegistry = await createLearnScorerRegistry({
      epoch: 'synthetic.epoch.v1',
      configurations: [{ definition: scorerDef, expectedDigest: savedScorer.binding.configurationDigest }],
      legacyAllowlist: [scorerDef.configurationId],
      prospectiveConfigurationId: null,
    })
    flags.scorer = { registry: scorerRegistry, saved: savedScorer }

    const f = await assessmentDeliveryFixture()
    await f.t.withIdentity(deliveryIdentity).mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const contentId = await publishDeliveryTeaching(f, {
      claims: 1,
      supports: 1,
      blockContents: { explanation: SECRET_DEPENDENT_EXPLANATION },
    })
    const userId = deliveryIdentity.tokenIdentifier

    // Add an unmastered prerequisite A -> f.graph.objectiveId so the objective is dependent!
    const prereq = await f.t.run(async (ctx) => {
      const prereqObjId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId: f.graph.blueprintRevisionId,
        order: 1,
        title: 'Prerequisite A',
        capability: 'Master A first',
        estimatedMinutes: 30,
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId,
        blueprintRevisionId: f.graph.blueprintRevisionId,
        objectiveId: f.graph.objectiveId,
        prerequisiteObjectiveId: prereqObjId,
      })
      const prereqSessionId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: f.graph.studyPlanRevisionId,
        primaryObjectiveId: prereqObjId,
        status: 'ready',
        revision: 2,
        scheduledStartAt: measNow + 24 * 60 * 60_000,
        scheduledEndAt: measNow + 25 * 60 * 60_000,
        timezone: 'UTC',
        placementKind: 'learning',
      })
      const prereqContentId = await ctx.db.insert('sessionContent', {
        userId,
        studySessionId: prereqSessionId,
        studyPlanRevisionId: f.graph.studyPlanRevisionId,
        blueprintRevisionId: f.graph.blueprintRevisionId,
        objectiveId: prereqObjId,
        revision: 1,
        status: 'published',
        inputDigest: `sha256:${'c'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
        assessmentRubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        createdAt: measNow,
        publishedAt: measNow,
      })
      const prereqClaimId = await ctx.db.insert('sessionContentClaims', {
        userId,
        sessionContentId: prereqContentId,
        order: 0,
        claim: 'Prerequisite rule applies.',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })
      const prereqSupportId = await ctx.db.insert('learnClaimSupports', {
        userId,
        sessionContentClaimId: prereqClaimId,
        sourceExcerptId: f.graph.sourceExcerptId,
        sourceSnapshotId: f.graph.sourceSnapshotId,
        entailment: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
      return { prereqObjId, prereqSessionId, prereqContentId, prereqClaimId, prereqSupportId }
    })

    // 1. Measurement-only cold check on dependent objective MUST stay deliverable on Today without Independent prerequisite!
    const todayCheck = await f.owner.query(api.learnV2Today.getToday, {})
    expect(todayCheck).toMatchObject({
      status: 'ready',
      sessionId: f.graph.studySessionId,
      assessment: { kind: 'unprepared' },
    })
    const candidateBeforeCheck = await f.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: f.graph.learningVoidId,
      studySessionId: f.graph.studySessionId,
    })
    expect(candidateBeforeCheck).toMatchObject({
      studySessionId: f.graph.studySessionId,
      content: { revision: 1 },
    })
    const contentBeforeCheck = await f.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: f.graph.studySessionId,
    })
    expect(contentBeforeCheck).toMatchObject({ blocks: [], assessment: { kind: 'unprepared' } })
    expect(JSON.stringify(contentBeforeCheck)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const startedCheck = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      entryPoint: 'today',
      idempotencyKey: 'measurement-cold-start-without-prereq',
    })
    expect(startedCheck).toMatchObject({
      status: 'assessment',
      assessment: { kind: 'check' },
      deliveryGrant: { status: 'granted' },
    })

    // Zero readiness snapshots written for opening the measurement-only check.
    expect(await f.t.run(async ctx => (await ctx.db.query('learnReadinessSnapshots').collect()).length)).toBe(0)

    // 2. Seal the cold check -> session now transitions to post-seal dependent teaching (`assessment.kind === 'teach'`)!
    const coldOpportunity = await f.t.run(async (ctx) => {
      const opps = await ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .take(16)
      return opps.find(row => row.purpose.kind === 'measurement_cold')!
    })
    const sealed = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'measurement-cold-seal-01',
        response: {
          target: { assessmentOpportunityId: coldOpportunity._id },
          expectedRevision: coldOpportunity.revision,
          payload: { kind: 'numeric', value: 0, unit: 'members' },
        },
      },
    })
    expect(sealed.kind).toBe('accepted')

    // 3. Post-seal dependent teaching MUST now hit the D5 prerequisite gate on Today, Journey, SessionContent, startStudySession, and Canvas!
    const todayPostSealBlocked = await f.owner.query(api.learnV2Today.getToday, {})
    expect(todayPostSealBlocked).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      reason: 'prerequisites_not_ready',
      blockingPrerequisites: [{
        objectiveId: prereq.prereqObjId,
        state: 'unseen',
        reason: 'state_insufficient',
      }],
      canRetryGeneration: false,
    })
    expect(JSON.stringify(todayPostSealBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const candidatePostSealBlocked = await f.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: f.graph.learningVoidId,
      studySessionId: f.graph.studySessionId,
    })
    expect(candidatePostSealBlocked).toMatchObject({
      content: null,
      readiness: { status: 'blocked', code: 'prerequisites_not_ready', canRetryGeneration: false },
    })

    const contentPostSealWithheld = await f.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: f.graph.studySessionId,
    })
    expect(contentPostSealWithheld).toMatchObject({ blocks: [], claims: [], supports: [] })
    expect(JSON.stringify(contentPostSealWithheld)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const deliveryPostSealBlocked = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: f.graph.studySessionId,
      idempotencyKey: 'post-seal-delivery-blocked-01',
    })
    expect(deliveryPostSealBlocked.value).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blocks: [],
      claims: [],
      supports: [],
      canRetryGeneration: false,
    })
    expect(JSON.stringify(deliveryPostSealBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

    const sessionAfterSeal = await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))
    const postSealStartBlocked = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: sessionAfterSeal!.revision,
      expectedContentRevision: 1,
      entryPoint: 'today',
      idempotencyKey: 'post-seal-teaching-start-blocked-01',
    })
    expect(postSealStartBlocked).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{
        objectiveId: prereq.prereqObjId,
        state: 'unseen',
        reason: 'state_insufficient',
      }],
      canRetryGeneration: false,
    })
    expect(await f.t.run(async ctx => (await ctx.db.query('learnReadinessSnapshots').collect()).length)).toBe(0)

    // Cross-flow Today-enrolled session is also never admitted onto Canvas.
    const canvasCrossFlow = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: sessionAfterSeal!.revision,
      idempotencyKey: 'post-seal-canvas-attach-blocked-01',
    })
    expect(canvasCrossFlow).toMatchObject({ kind: 'not_admitted' })

    // 4. Master prerequisite A -> post-seal dependent teaching admits atomically with readiness snapshot & protected-work guard!
    await f.t.run(async (ctx) => {
      const scopeKey = await masteryScopeKey(userId, f.graph.blueprintRevisionId, prereq.prereqObjId)
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId,
        blueprintRevisionId: f.graph.blueprintRevisionId,
        objectiveId: prereq.prereqObjId,
        studySessionId: prereq.prereqSessionId,
        sessionContentId: prereq.prereqContentId,
        studyPlanRevisionId: f.graph.studyPlanRevisionId,
        kind: 'independent_application',
        attemptedAt: measNow - 5_000,
        idempotencyKey: 'prereq-a-independent-proof',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
        scorerVersion: 'learn-v2.scorer.v1',
        sourceSnapshotIdsJson: JSON.stringify([String(f.graph.sourceSnapshotId)]),
        contentRevisionPinsJson: JSON.stringify([{
          claimId: String(prereq.prereqClaimId),
          supportId: String(prereq.prereqSupportId),
          sourceExcerptId: String(f.graph.sourceExcerptId),
          sourceSnapshotId: String(f.graph.sourceSnapshotId),
          sourceRevisionNumber: 1,
          sourceRecordRevision: 1,
          sourceRevision: 'source.v1',
          excerptLocator: 'rule:1',
          verifierVersion: 'learn-v2.entailment.v2',
        }]),
        contentRevision: 1,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        masteryTransitionReason: 'unassisted_pass_independent',
        masteryRecordRevision: 1,
        result: 'independent',
      })
      await ctx.db.insert('masteryRecords', {
        userId,
        blueprintRevisionId: f.graph.blueprintRevisionId,
        objectiveId: prereq.prereqObjId,
        scopeKey,
        state: 'independent',
        recordRevision: 1,
        readinessAttemptId: attemptId,
        lastAttemptId: attemptId,
        lastAttemptAt: measNow - 5_000,
        updatedAt: measNow - 5_000,
      })
    })

    const todayPostSealAdmitted = await f.owner.query(api.learnV2Today.getToday, {})
    expect(todayPostSealAdmitted).toMatchObject({
      status: 'ready',
      sessionId: f.graph.studySessionId,
      assessment: { kind: 'teach' },
    })

    const postSealStarted = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: sessionAfterSeal!.revision,
      expectedContentRevision: 1,
      entryPoint: 'today',
      idempotencyKey: 'post-seal-teaching-start-blocked-01',
    })
    expect(postSealStarted).toMatchObject({
      status: 'in_progress',
      sessionContentId: contentId,
      sessionContentRevision: 1,
    })

    const persistedAfterPostSeal = await f.t.run(async ctx => ({
      session: await ctx.db.get(f.graph.studySessionId),
      snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
      links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
    }))
    expect(persistedAfterPostSeal.session?.readinessSnapshotId).toBeDefined()
    expect(persistedAfterPostSeal.snapshots).toBe(1)
    expect(persistedAfterPostSeal.links).toBe(1)
  })

  test('allows Canvas measurement-only cold check without Independent prerequisite while gating post-seal startCanvasSession with atomic snapshot and replay', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true

    const measNow = Date.parse('2027-03-07T15:00:00Z')
    vi.setSystemTime(measNow)
    const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    try {
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) {
        vi.stubEnv(name, 'synthetic-unused')
      }
      const definition = {
        configurationId: 'canvas.d5.v1',
        configurationVersion: 'canvas.d5.v1',
        kind: 'measurement_rubric' as const,
        requestedModel: 'synthetic/model',
        endpoint: null,
        identity: {
          mappingVersion: 'synthetic.identity.v1',
          canonicalModel: 'synthetic/model',
          family: 'synthetic',
          snapshotAssurance: 'unknown' as const,
          verifiedReturnedModels: [],
        },
      }
      const saved = await sealLearnScorerConfiguration(definition)
      const baseline = { ...definition, configurationId: 'canvas.baseline.d5.v1', kind: 'legacy_baseline' as const }
      const legacy = await sealLearnScorerConfiguration(baseline)
      const registry = await createLearnScorerRegistry({
        epoch: 'synthetic.epoch.v1',
        configurations: [
          { definition, expectedDigest: saved.binding.configurationDigest },
          { definition: baseline, expectedDigest: legacy.binding.configurationDigest },
        ],
        legacyAllowlist: [baseline.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved }
      flags.protocol = learnMeasurementProtocolSchema.parse({
        ...syntheticDeliveryProtocol(measNow, true),
        scoringBinding: saved.binding,
      })
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        startsAt: new Date(measNow - 86_400_000).toISOString(),
        endsAt: new Date(measNow + 86_400_000).toISOString(),
        cohort: {
          ...originalManifest.cohort,
          subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', deliveryIdentity.tokenIdentifier])],
        },
        modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
        productControls: {
          ...originalManifest.productControls,
          maxDispatchesPerHour: 4,
          maxDispatchesPerDay: 8,
          maxConcurrent: 2,
          maxReservedMicroUsdPerDay: 100_000,
        },
        rollback: {
          ...originalManifest.rollback,
          ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', deliveryIdentity.tokenIdentifier]),
        },
      })

      const f = await canvasFamilyFixture(saved.binding, { rubric: true })
      const userId = deliveryIdentity.tokenIdentifier
      await f.t.run(async (ctx) => {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
        await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: measNow } })
      })
      await publishDeliveryTeaching(f)

      // Add unmastered prerequisite A -> f.graph.objectiveId!
      const prereq = await f.t.run(async (ctx) => {
        const prereqObjId = await ctx.db.insert('learnObjectives', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          order: 1,
          title: 'Canvas Prereq A',
          capability: 'Master A first',
          estimatedMinutes: 30,
          assessmentContract: ASSESSMENT_CONTRACT,
        })
        await ctx.db.insert('learnObjectivePrerequisites', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: f.graph.objectiveId,
          prerequisiteObjectiveId: prereqObjId,
        })
        const prereqSessionId = await ctx.db.insert('studySessions', {
          userId,
          studyPlanRevisionId: f.graph.studyPlanRevisionId,
          primaryObjectiveId: prereqObjId,
          status: 'ready',
          revision: 2,
          scheduledStartAt: measNow + 24 * 60 * 60_000,
          scheduledEndAt: measNow + 25 * 60 * 60_000,
          timezone: 'UTC',
          placementKind: 'learning',
        })
        const prereqContentId = await ctx.db.insert('sessionContent', {
          userId,
          studySessionId: prereqSessionId,
          studyPlanRevisionId: f.graph.studyPlanRevisionId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: prereqObjId,
          revision: 1,
          status: 'published',
          inputDigest: `sha256:${'e'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
          assessmentRubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
          createdAt: measNow,
          publishedAt: measNow,
        })
        const prereqClaimId = await ctx.db.insert('sessionContentClaims', {
          userId,
          sessionContentId: prereqContentId,
          order: 0,
          claim: 'Prerequisite rule applies.',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
        })
        const prereqSupportId = await ctx.db.insert('learnClaimSupports', {
          userId,
          sessionContentClaimId: prereqClaimId,
          sourceExcerptId: f.graph.sourceExcerptId,
          sourceSnapshotId: f.graph.sourceSnapshotId,
          entailment: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
        return { prereqObjId, prereqSessionId, prereqContentId, prereqClaimId, prereqSupportId }
      })

      // 1. Canvas measurement-only cold check prepares, attaches, and seals WITHOUT Independent prerequisite!
      const prepared = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
        studySessionId: f.graph.studySessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'canvas_d5_prepare_0001',
      })
      expect(prepared).toMatchObject({ kind: 'prepared' })
      if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared))

      const attachedCheck = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: f.graph.studySessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'canvas_d5_attach_cold_0001',
      })
      expect(attachedCheck).toMatchObject({ kind: 'attached' })
      if (attachedCheck.kind !== 'attached') throw new Error(JSON.stringify(attachedCheck))

      const coldCheckSessionId = await f.t.run(async (ctx) => {
        const opp = (await ctx.db.get(prepared.assessmentOpportunityId))!
        return opp.contextPins.kind === 'session' ? opp.contextPins.studySessionId : f.graph.studySessionId
      })
      const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
        threadId: attachedCheck.threadId,
        activityId: attachedCheck.activityId,
        studySessionId: coldCheckSessionId,
        expectedRevision: 1,
        expectedSessionRevision: 3,
        response: 'My cold check response.',
        confidence: 3,
        idempotencyKey: 'canvas_d5_seal_cold_0001',
      })
      expect(sealed.kind).toBe('accepted')

      // 2. Post-seal Canvas teaching start (`startCanvasSession`) BLOCKS on unmastered prerequisite A with zero writes!
      const startCanvasReq = {
        studySessionId: f.graph.studySessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'canvas_d5_post_seal_start_0001',
      }
      const blockedCanvasStart = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startCanvasReq)
      expect(blockedCanvasStart).toMatchObject({
        kind: 'blocked',
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: [{
          objectiveId: prereq.prereqObjId,
          state: 'unseen',
          reason: 'state_insufficient',
        }],
        canRetryGeneration: false,
      })
      expect(await f.t.run(async ctx => ({
        session: (await ctx.db.get(f.graph.studySessionId))?.status,
        snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
        links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
      }))).toEqual({ session: 'ready', snapshots: 0, links: 0 })

      // 3. Master prerequisite A -> retry startCanvasSession with SAME idempotencyKey succeeds atomically!
      const prereqRecordId = await f.t.run(async (ctx) => {
        const scopeKey = await masteryScopeKey(userId, f.graph.blueprintRevisionId, prereq.prereqObjId)
        const attemptId = await ctx.db.insert('masteryAttempts', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: prereq.prereqObjId,
          studySessionId: prereq.prereqSessionId,
          sessionContentId: prereq.prereqContentId,
          studyPlanRevisionId: f.graph.studyPlanRevisionId,
          kind: 'independent_application',
          attemptedAt: measNow - 5_000,
          idempotencyKey: 'canvas-prereq-a-independent-proof',
          serverScorePercent: 92,
          usedHint: false,
          usedReveal: false,
          confidence: 4,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
          scorerVersion: 'learn-v2.scorer.v1',
          sourceSnapshotIdsJson: JSON.stringify([String(f.graph.sourceSnapshotId)]),
          contentRevisionPinsJson: JSON.stringify([{
            claimId: String(prereq.prereqClaimId),
            supportId: String(prereq.prereqSupportId),
            sourceExcerptId: String(f.graph.sourceExcerptId),
            sourceSnapshotId: String(f.graph.sourceSnapshotId),
            sourceRevisionNumber: 1,
            sourceRecordRevision: 1,
            sourceRevision: 'source.v1',
            excerptLocator: 'rule:1',
            verifierVersion: 'learn-v2.entailment.v2',
          }]),
          contentRevision: 1,
          masteryStateBefore: 'unseen',
          masteryStateAfter: 'independent',
          masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
          masteryTransitionReason: 'unassisted_pass_independent',
          masteryRecordRevision: 1,
          result: 'independent',
        })
        return await ctx.db.insert('masteryRecords', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: prereq.prereqObjId,
          scopeKey,
          state: 'independent',
          recordRevision: 1,
          readinessAttemptId: attemptId,
          lastAttemptId: attemptId,
          lastAttemptAt: measNow - 5_000,
          updatedAt: measNow - 5_000,
        })
      })

      const startedCanvas = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startCanvasReq)
      expect(startedCanvas).toMatchObject({ kind: 'attached', replayed: false })
      expect(await f.t.run(async ctx => ({
        readinessSnapshotId: (await ctx.db.get(f.graph.studySessionId))?.readinessSnapshotId !== undefined,
        snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
        links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
      }))).toEqual({ readinessSnapshotId: true, snapshots: 1, links: 1 })

      // 4. Regress prerequisite A AFTER Canvas session started -> exact replay remains valid without duplicating snapshots!
      await f.t.run(ctx => ctx.db.patch(prereqRecordId, {
        state: 'needs_review',
        readinessAttemptId: undefined,
        recordRevision: 2,
      }))
      const replayedCanvas = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startCanvasReq)
      expect(replayedCanvas).toEqual({ ...startedCanvas, replayed: true })
      expect(await f.t.run(async ctx => ({
        snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
        links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
      }))).toEqual({ snapshots: 1, links: 1 })
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
      vi.unstubAllEnvs()
    }
  })

  test('gates post-seal openPractice, publishFeedback, getPostSealTeaching, and authorizePracticeAssistance on live prerequisite readiness with zero writes or text leaks (P0-1)', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true

    const measNow = Date.parse('2027-03-07T15:00:00Z')
    vi.setSystemTime(measNow)
    const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    try {
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) {
        vi.stubEnv(name, 'synthetic-unused')
      }
      const definition = {
        configurationId: 'canvas.p0.v1',
        configurationVersion: 'canvas.p0.v1',
        kind: 'measurement_rubric' as const,
        requestedModel: 'synthetic/model',
        endpoint: null,
        identity: {
          mappingVersion: 'synthetic.identity.v1',
          canonicalModel: 'synthetic/model',
          family: 'synthetic',
          snapshotAssurance: 'unknown' as const,
          verifiedReturnedModels: [],
        },
      }
      const saved = await sealLearnScorerConfiguration(definition)
      const baseline = { ...definition, configurationId: 'canvas.baseline.p0.v1', kind: 'legacy_baseline' as const }
      const legacy = await sealLearnScorerConfiguration(baseline)
      const registry = await createLearnScorerRegistry({
        epoch: 'synthetic.epoch.v1',
        configurations: [
          { definition, expectedDigest: saved.binding.configurationDigest },
          { definition: baseline, expectedDigest: legacy.binding.configurationDigest },
        ],
        legacyAllowlist: [baseline.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved }
      flags.protocol = learnMeasurementProtocolSchema.parse({
        ...syntheticDeliveryProtocol(measNow, true),
        scoringBinding: saved.binding,
      })
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        startsAt: new Date(measNow - 86_400_000).toISOString(),
        endsAt: new Date(measNow + 86_400_000).toISOString(),
        cohort: {
          ...originalManifest.cohort,
          subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', deliveryIdentity.tokenIdentifier])],
        },
        modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
        productControls: {
          ...originalManifest.productControls,
          maxDispatchesPerHour: 4,
          maxDispatchesPerDay: 8,
          maxConcurrent: 2,
          maxReservedMicroUsdPerDay: 100_000,
        },
        rollback: {
          ...originalManifest.rollback,
          ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', deliveryIdentity.tokenIdentifier]),
        },
      })

      const f = await canvasFamilyFixture(saved.binding, { rubric: true })
      const userId = deliveryIdentity.tokenIdentifier
      await f.t.run(async (ctx) => {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
        await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: measNow } })
      })
      const teachingContentId = await publishDeliveryTeaching(f, {
        claims: 1,
        supports: 1,
        blockContents: {
          explanation: SECRET_DEPENDENT_EXPLANATION,
          faded_example: `FADED-${SECRET_DEPENDENT_APPLICATION}`,
          worked_example: `WORKED-${SECRET_DEPENDENT_EXPLANATION}`,
        },
      })
      vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
      await f.owner.run(async (ctx) => {
        const blocks = await ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', teachingContentId))
          .take(16)
        await prepareAndRegisterInstructionalArtifactsForOwner(ctx, userId, {
          artifacts: blocks.map(block => ({
            artifact: { kind: 'session_block', id: block._id },
            key: 'whole',
            origins: [],
            sources: [{
              kind: 'excerpt',
              sourceSnapshotId: f.graph.sourceSnapshotId,
              sourceExcerptId: f.graph.sourceExcerptId,
              revision: 1,
              recordRevision: 1,
              contentHash: f.graph.support.sourceContentHash,
            }],
          })),
        })
      })

      // Add unmastered prerequisite A -> f.graph.objectiveId!
      const prereq = await f.t.run(async (ctx) => {
        const prereqObjId = await ctx.db.insert('learnObjectives', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          order: 1,
          title: 'Post-Seal Prereq A',
          capability: 'Master A first',
          estimatedMinutes: 30,
          assessmentContract: ASSESSMENT_CONTRACT,
        })
        await ctx.db.insert('learnObjectivePrerequisites', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: f.graph.objectiveId,
          prerequisiteObjectiveId: prereqObjId,
        })
        const prereqSessionId = await ctx.db.insert('studySessions', {
          userId,
          studyPlanRevisionId: f.graph.studyPlanRevisionId,
          primaryObjectiveId: prereqObjId,
          status: 'ready',
          revision: 2,
          scheduledStartAt: measNow + 24 * 60 * 60_000,
          scheduledEndAt: measNow + 25 * 60 * 60_000,
          timezone: 'UTC',
          placementKind: 'learning',
        })
        const prereqContentId = await ctx.db.insert('sessionContent', {
          userId,
          studySessionId: prereqSessionId,
          studyPlanRevisionId: f.graph.studyPlanRevisionId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: prereqObjId,
          revision: 1,
          status: 'published',
          inputDigest: `sha256:${'f'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
          assessmentRubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
          createdAt: measNow,
          publishedAt: measNow,
        })
        const prereqClaimId = await ctx.db.insert('sessionContentClaims', {
          userId,
          sessionContentId: prereqContentId,
          order: 0,
          claim: 'Prerequisite rule applies.',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
        })
        const prereqSupportId = await ctx.db.insert('learnClaimSupports', {
          userId,
          sessionContentClaimId: prereqClaimId,
          sourceExcerptId: f.graph.sourceExcerptId,
          sourceSnapshotId: f.graph.sourceSnapshotId,
          entailment: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
        return { prereqObjId, prereqSessionId, prereqContentId, prereqClaimId, prereqSupportId }
      })

      // Open and seal Canvas cold check while prerequisite A is unmastered.
      const prepared = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
        studySessionId: f.graph.studySessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'p0_canvas_prepare_0001',
      })
      if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared))
      const attachedCheck = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: f.graph.studySessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'p0_canvas_attach_0001',
      })
      if (attachedCheck.kind !== 'attached') throw new Error(JSON.stringify(attachedCheck))
      const coldCheckSessionId = await f.t.run(async (ctx) => {
        const opp = (await ctx.db.get(prepared.assessmentOpportunityId))!
        return opp.contextPins.kind === 'session' ? opp.contextPins.studySessionId : f.graph.studySessionId
      })
      const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
        threadId: attachedCheck.threadId,
        activityId: attachedCheck.activityId,
        studySessionId: coldCheckSessionId,
        expectedRevision: 1,
        expectedSessionRevision: 3,
        response: 'Sealed cold check answer.',
        confidence: 3,
        idempotencyKey: 'p0_canvas_seal_0001',
      })
      expect(sealed.kind).toBe('accepted')

      const postSealRef = {
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        assessmentOpportunityId: prepared.assessmentOpportunityId,
      }

      // 1. All post-seal teaching endpoints MUST fail closed with zero DB writes and zero leaked text while prerequisite A is unmastered!
      const openBlocked = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, postSealRef)
      expect(openBlocked).toEqual({
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        status: 'unavailable',
        reasonCode: 'unavailable',
      })
      expect(JSON.stringify(openBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)
      expect(JSON.stringify(openBlocked)).not.toContain(SECRET_DEPENDENT_APPLICATION)

      const feedbackBlocked = await f.owner.mutation(api.learnV2PostSealTeaching.publishFeedback, postSealRef)
      expect(feedbackBlocked).toEqual({
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        status: 'unavailable',
        reasonCode: 'unavailable',
      })

      const readBlocked = await f.owner.query(api.learnV2Assessments.getPostSealTeaching, postSealRef)
      expect(readBlocked).toEqual({
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        status: 'unavailable',
        reasonCode: 'unavailable',
      })
      expect(JSON.stringify(readBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

      // Zero post-seal rows created on denial!
      expect(await f.t.run(async ctx => ({
        bindings: (await ctx.db.query('learnPostSealPracticeBindings').collect()).length,
        sources: (await ctx.db.query('learnPostSealTeachingSources').collect()).length,
        slots: (await ctx.db.query('learnResponseSlots').collect()).length,
        helpReceipts: (await ctx.db.query('learnPostSealHelpReceipts').collect()).length,
        links: (await ctx.db.query('learnPostSealSourceLinks').collect()).length,
      }))).toEqual({ bindings: 0, sources: 0, slots: 0, helpReceipts: 0, links: 0 })

      // startCanvasSession still returns the exact typed prerequisites_not_ready block (NOT unavailable)!
      const startCanvasBlocked = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, {
        studySessionId: f.graph.studySessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'p0_canvas_start_blocked_0001',
      })
      expect(startCanvasBlocked).toMatchObject({
        kind: 'blocked',
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: [{ objectiveId: prereq.prereqObjId, state: 'unseen', reason: 'state_insufficient' }],
        canRetryGeneration: false,
      })

      // 2. Master prerequisite A -> openPractice succeeds and creates the practice slot.
      const prereqRecordId = await f.t.run(async (ctx) => {
        const scopeKey = await masteryScopeKey(userId, f.graph.blueprintRevisionId, prereq.prereqObjId)
        const attemptId = await ctx.db.insert('masteryAttempts', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: prereq.prereqObjId,
          studySessionId: prereq.prereqSessionId,
          sessionContentId: prereq.prereqContentId,
          studyPlanRevisionId: f.graph.studyPlanRevisionId,
          kind: 'independent_application',
          attemptedAt: measNow - 5_000,
          idempotencyKey: 'p0-prereq-a-independent-proof',
          serverScorePercent: 90,
          usedHint: false,
          usedReveal: false,
          confidence: 4,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricSnapshot: JSON.stringify(ASSESSMENT_CONTRACT),
          scorerVersion: 'learn-v2.scorer.v1',
          sourceSnapshotIdsJson: JSON.stringify([String(f.graph.sourceSnapshotId)]),
          contentRevisionPinsJson: JSON.stringify([{
            claimId: String(prereq.prereqClaimId),
            supportId: String(prereq.prereqSupportId),
            sourceExcerptId: String(f.graph.sourceExcerptId),
            sourceSnapshotId: String(f.graph.sourceSnapshotId),
            sourceRevisionNumber: 1,
            sourceRecordRevision: 1,
            sourceRevision: 'source.v1',
            excerptLocator: 'rule:1',
            verifierVersion: 'learn-v2.entailment.v2',
          }]),
          contentRevision: 1,
          masteryStateBefore: 'unseen',
          masteryStateAfter: 'independent',
          masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
          masteryTransitionReason: 'unassisted_pass_independent',
          masteryRecordRevision: 1,
          result: 'independent',
        })
        return await ctx.db.insert('masteryRecords', {
          userId,
          blueprintRevisionId: f.graph.blueprintRevisionId,
          objectiveId: prereq.prereqObjId,
          scopeKey,
          state: 'independent',
          recordRevision: 1,
          readinessAttemptId: attemptId,
          lastAttemptId: attemptId,
          lastAttemptAt: measNow - 5_000,
          updatedAt: measNow - 5_000,
        })
      })

      const opened = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, postSealRef)
      expect(opened.status).toBe('available')
      if (opened.status !== 'available' || !opened.practice) throw new Error(JSON.stringify(opened))

      // 3. Regress prerequisite A BEFORE the session starts -> authorizePracticeAssistance & getPostSealTeaching fail closed with zero help receipts and zero leaked text!
      await f.t.run(ctx => ctx.db.patch(prereqRecordId, {
        state: 'needs_review',
        readinessAttemptId: undefined,
        recordRevision: 2,
      }))

      const helpBlocked = await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, {
        ...postSealRef,
        target: { responseSlotId: opened.practice.responseSlotId },
        expectedRevision: opened.practice.revision,
        kind: 'worked_example',
        idempotencyKey: 'p0_help_after_prereq_regression_0001',
      })
      expect(helpBlocked).toEqual({
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        status: 'denied',
        reasonCode: 'unavailable',
      })
      expect(JSON.stringify(helpBlocked)).not.toContain(SECRET_DEPENDENT_EXPLANATION)

      const readBlockedAfterRegression = await f.owner.query(api.learnV2Assessments.getPostSealTeaching, postSealRef)
      expect(readBlockedAfterRegression).toEqual({
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        status: 'unavailable',
        reasonCode: 'unavailable',
      })
      expect(JSON.stringify(readBlockedAfterRegression)).not.toContain(SECRET_DEPENDENT_EXPLANATION)
      expect(JSON.stringify(readBlockedAfterRegression)).not.toContain(SECRET_DEPENDENT_APPLICATION)

      expect(await f.t.run(async ctx => (await ctx.db.query('learnPostSealHelpReceipts').collect()).length)).toBe(0)
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
      vi.unstubAllEnvs()
    }
  })

  test('blocks startStudySession on unprepared dependent objective without measurement family before any enrollment or measurement fact writes (P1-1)', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true
    flags.protocol = syntheticDeliveryProtocol(BASE_NOW)

    const graph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [['B', 'A']],
      sessionConfigs: {
        A: { scheduledStartAt: BASE_NOW + 24 * 60 * 60_000, scheduledEndAt: BASE_NOW + 25 * 60 * 60_000 },
        B: { scheduledStartAt: BASE_NOW - 60_000, scheduledEndAt: BASE_NOW + 30 * 60_000, secretText: true },
      },
    })

    // Enable measurement catalog WITHOUT publishing any measurement family for B so resolveTodayAssessment returns 'unprepared'.
    await graph.t.run(async (ctx) => {
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW - 10_000,
        catalogRevision: 1,
        instrumentationEpoch: 'synthetic.epoch.v1',
        historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'synthetic.history.v1',
        historyCoverageWatermark: 'synthetic.coverage.v1',
        measurementCapability: { enabled: true },
      })
    })

    // getToday blocks B immediately since no measurement family exists.
    const todayBlocked = await graph.owner.query(api.learnV2Today.getToday, {})
    expect(todayBlocked).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      canRetryGeneration: false,
    })

    // startStudySession MUST return prerequisites_not_ready with ZERO learnMeasurementAssignments or learnMeasurementReportFacts written!
    const started = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'p1_unprepared_no_family_start_0001',
    })
    expect(started).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{
        objectiveId: graph.objectives.A,
        state: 'unseen',
        reason: 'state_insufficient',
      }],
      canRetryGeneration: false,
    })

    const dbState = await graph.t.run(async ctx => ({
      assignments: (await ctx.db.query('learnMeasurementAssignments').collect()).length,
      reportFacts: (await ctx.db.query('learnMeasurementReportFacts').collect()).length,
      receipts: (await ctx.db.query('learnPlanCommandReceipts').collect()).length,
      snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
      links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
      sessionStatus: (await ctx.db.get(graph.sessions.B!))?.status,
    }))
    expect(dbState).toEqual({
      assignments: 0,
      reportFacts: 0,
      receipts: 0,
      snapshots: 0,
      links: 0,
      sessionStatus: 'ready',
    })
  })

  test('persists readiness snapshot and protected-work link on attachAssessmentCanvas ready->in_progress, enforces in_progress continuation, and fails closed on missing/foreign authority in loadAssessmentCanvas (P1-2, P1-3)', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true

    const measNow = BASE_NOW
    const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    try {
      vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) {
        vi.stubEnv(name, 'synthetic-unused')
      }
      const definition = {
        configurationId: 'canvas.p12.v1',
        configurationVersion: 'canvas.p12.v1',
        kind: 'legacy_baseline' as const,
        requestedModel: 'synthetic/model',
        endpoint: null,
        identity: {
          mappingVersion: 'synthetic.identity.v1',
          canonicalModel: 'synthetic/model',
          family: 'synthetic',
          snapshotAssurance: 'unknown' as const,
          verifiedReturnedModels: [],
        },
      }
      const saved = await sealLearnScorerConfiguration(definition)
      const registry = await createLearnScorerRegistry({
        epoch: 'synthetic.epoch.v1',
        configurations: [{ definition, expectedDigest: saved.binding.configurationDigest }],
        legacyAllowlist: [definition.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved }
      flags.protocol = learnMeasurementProtocolSchema.parse({
        ...syntheticDeliveryProtocol(measNow, true),
        scoringBinding: saved.binding,
      })
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
        pilotApproved: true,
        startsAt: new Date(measNow - 86_400_000).toISOString(),
        endsAt: new Date(measNow + 86_400_000).toISOString(),
        cohort: {
          ...originalManifest.cohort,
          subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', OWNER.tokenIdentifier])],
        },
        modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
        productControls: {
          ...originalManifest.productControls,
          maxDispatchesPerHour: 4,
          maxDispatchesPerDay: 8,
          maxConcurrent: 2,
          maxReservedMicroUsdPerDay: 100_000,
        },
        rollback: {
          ...originalManifest.rollback,
          ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', OWNER.tokenIdentifier]),
        },
      })

      const graph = await seedGraph({
        objectiveNames: ['A', 'B'],
        edges: [['B', 'A']],
        estimatedMinutes: { A: 30, B: 90 },
        sessionConfigs: {
          A: { scheduledStartAt: measNow + 24 * 60 * 60_000, scheduledEndAt: measNow + 25 * 60 * 60_000 },
          B: {
            scheduledStartAt: measNow - 60_000,
            scheduledEndAt: measNow + 30 * 60_000,
            effectiveDurationMinutes: 15,
            originalEstimatedMinutes: 90,
            secretText: true,
          },
        },
      })

      // Give B its own distinct source snapshot so we can purge B's own evidence independently of A's proof.
      const { bSourceId, opportunityId } = await graph.owner.run(async (ctx) => {
        const bIdentity = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: graph.learningVoidId,
          origin: 'user_url',
          externalKey: 'p12-b-own-source',
        })
        const bContentHash = `sha256:${'1'.repeat(64)}`
        const bSnap = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          sourceIdentityId: bIdentity,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          contentHash: bContentHash,
          sourceRevision: 'p12-rev-1',
          createdAt: measNow,
        })
        const bExcerpt = await ctx.db.insert('learnSourceExcerpts', {
          userId: OWNER.tokenIdentifier,
          sourceSnapshotId: bSnap,
          locator: 'p.12',
          excerpt: 'B independent source excerpt.',
          rightsStatus: 'permitted',
        })
        await ctx.db.patch(graph.contents.B!.supportId, { sourceSnapshotId: bSnap, sourceExcerptId: bExcerpt })
        await ctx.db.insert('learnAssessmentCatalogs', {
          userId: OWNER.tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: measNow - 10_000,
          catalogRevision: 1,
          instrumentationEpoch: 'synthetic.epoch.v1',
          historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'synthetic.history.v1',
          historyCoverageWatermark: 'synthetic.coverage.v1',
          measurementCapability: { enabled: true },
        })
        // Bind a ready independent_application opportunity directly onto session B so attachReadySession routes through attachAssessmentCanvas!
        await ctx.db.patch(graph.objectives.B!, { depth: 'working' })
        const bBlocks = await ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', graph.contents.B!.contentId))
          .take(16)
        const bScope = await sessionMeasurementScope(ctx, OWNER.tokenIdentifier, (await ctx.db.get(graph.sessions.B!))!)
        await publishInstructionalSessionCases(ctx, OWNER.tokenIdentifier, bScope.scope, {
          blocks: bBlocks.map(block => ({ kind: block.kind, content: block.content ?? '' })),
          claims: [{ claim: 'B: Energy cannot be created or destroyed.' }],
          assessmentRubric: ASSESSMENT_CONTRACT,
        })
        await ctx.db.patch(graph.contents.B!.contentId, { providerModel: 'synthetic/model' })
        await ctx.db.patch(graph.sessions.B!, {
          status: 'in_progress',
          startedSessionContentId: graph.contents.B!.contentId,
          startedSessionContentRevision: 1,
        })
        const sessionDoc = (await ctx.db.get(graph.sessions.B!))!
        const contentDoc = (await ctx.db.get(graph.contents.B!.contentId))!
        const oppId = await bindSessionApplication(ctx, OWNER.tokenIdentifier, sessionDoc, contentDoc, 'canvas')
        if (!oppId) throw new Error('Expected bound independent_application opportunity')
        await ctx.db.patch(graph.sessions.B!, {
          status: 'ready',
          revision: 2,
          startedSessionContentId: undefined,
          startedSessionContentRevision: undefined,
          assessmentOpportunityId: oppId,
          assessmentPurpose: 'independent_application',
        })
        await ctx.db.patch(graph.contents.B!.contentId, {
          assessmentOpportunityId: oppId,
          assessmentPurpose: 'independent_application',
        })
        const opp = (await ctx.db.get(oppId))!
        if (opp.contextPins.kind === 'session') {
          await ctx.db.patch(oppId, {
            phase: 'ready',
            deliveryGrantId: undefined,
            contextPins: { ...opp.contextPins, sessionRevision: 2 },
          })
        }
        return { bSourceId: bSnap, opportunityId: oppId }
      })

      // 1. While prerequisite A is unmastered, attachAssessmentCanvas blocks with prerequisites_not_ready and zero writes.
      const blockedAttach = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 2,
        assessmentOpportunityId: opportunityId,
        idempotencyKey: 'p12_attach_blocked_0001',
      })
      expect(blockedAttach).toMatchObject({
        kind: 'blocked',
        status: 'blocked',
        code: 'prerequisites_not_ready',
        canRetryGeneration: false,
      })

      // 2. Master prerequisite A -> attachAssessmentCanvas transitions ready -> in_progress AND persists readiness snapshot + protected-work guard!
      const proofA = await seedMasteryProof(graph, 'A', { state: 'independent', scorePercent: 92 })
      const attachedOk = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 2,
        assessmentOpportunityId: opportunityId,
        idempotencyKey: 'p12_attach_admitted_0001',
      })
      expect(attachedOk).toMatchObject({ kind: 'attached', replayed: false })
      if (attachedOk.kind !== 'attached') throw new Error(JSON.stringify(attachedOk))

      const persisted = await graph.t.run(async ctx => ({
        session: await ctx.db.get(graph.sessions.B!),
        snapshots: await ctx.db.query('learnReadinessSnapshots').collect(),
        links: await ctx.db.query('learnProtectedWorkLinks').collect(),
      }))
      expect(persisted.session?.status).toBe('in_progress')
      expect(persisted.session?.readinessSnapshotId).toBeDefined()
      expect(persisted.snapshots).toHaveLength(1)
      expect(persisted.snapshots[0]).toMatchObject({
        _id: persisted.session?.readinessSnapshotId,
        studySessionId: graph.sessions.B,
        observedAncestors: [{ objectiveId: graph.objectives.A, proofAttemptId: proofA.attemptId }],
      })
      expect(persisted.links).toHaveLength(1)
      expect(persisted.links[0]).toMatchObject({
        workKind: 'admitted_session',
        status: 'active',
        studySessionId: graph.sessions.B,
      })

      // Also verify P3-1: Today check projection uses resolveEffectiveSessionDurationMinutes (15, not 90) under Phase D!
      const todayCheckProjection = await graph.owner.query(api.learnV2Today.getToday, {})
      expect(todayCheckProjection).toMatchObject({
        status: 'ready',
        sessionId: graph.sessions.B,
        objective: { estimatedMinutes: 15 },
      })

      // 3. Regress prerequisite A AFTER admission -> in_progress Canvas continuation remains valid!
      await seedMasteryProof(graph, 'A', { state: 'needs_review', scorePercent: 40, recordRevision: 2 })
      const canvasAfterPrereqRegress = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: attachedOk.threadId,
      })
      expect(canvasAfterPrereqRegress?.status).toBe('started')

      // 4. Purge B's own source snapshot -> attachAssessmentCanvas AND loadAssessmentCanvas MUST block in_progress continuation!
      await graph.t.run(ctx => ctx.db.patch(bSourceId, { evidencePurgedAt: measNow + 1_000 }))
      const attachOwnLoss = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 3,
        assessmentOpportunityId: opportunityId,
        idempotencyKey: 'p12_attach_own_evidence_loss_0001',
      })
      expect(attachOwnLoss).toMatchObject({ kind: 'not_admitted', reasonCode: 'evidence_unavailable' })

      const canvasOwnLoss = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: attachedOk.threadId,
      })
      expect(canvasOwnLoss).toMatchObject({
        status: 'blocked',
        responsePrompt: null,
        activity: { primitive: null },
      })
      expect(JSON.stringify(canvasOwnLoss)).not.toContain(SECRET_DEPENDENT_APPLICATION)

      // 5. P1-3: Restore B's own evidence, then corrupt studyPlan ownership -> loadAssessmentCanvas fails closed (returns null) instead of failing open!
      await graph.t.run(async (ctx) => {
        await ctx.db.patch(bSourceId, { evidencePurgedAt: undefined })
        await ctx.db.patch(graph.studyPlanId, { userId: OTHER.tokenIdentifier })
      })
      const canvasForeignAuthority = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: attachedOk.threadId,
      })
      expect(canvasForeignAuthority).toBeNull()
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
      vi.unstubAllEnvs()
    }
  })

  test('accepts real measurement_delayed proof backed by learnMeasurementClaims/learnMeasurementSupports with zero sessionContentClaims, and fails closed on support invalidation, link mismatch, or purged source (Stage B P1-1)', async () => {
    enablePhaseD(true)

    // 1. Valid real measurement_delayed proof: test-only sessionContent has ZERO sessionContentClaims;
    // claims and supports live in learnMeasurementClaims / learnMeasurementSupports and match learnResponseEvidenceLinks.
    const validGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const validProof = await seedMasteryProof(validGraph, 'A', {
      state: 'retained',
      kind: 'measurement_delayed',
      scorePercent: 84,
      useCanonicalSubmission: true,
      useTestOnlyMeasurementSessionContent: true,
      readinessAttemptAction: 'establish',
      masteryStateAfter: 'retained',
      validityStatus: 'valid',
      masteryEligible: true,
      rubricSnapshot: null,
    })

    // Confirm test-only measurement sessionContent truly has ZERO sessionContentClaims.
    const testOnlyClaims = await validGraph.t.run(ctx =>
      ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', validProof.proofSessionContentId!))
        .collect(),
    )
    expect(testOnlyClaims).toHaveLength(0)

    const admitted = await validGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: validGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p1-1-valid-measurement-delayed',
    })
    expect(admitted).toMatchObject({ status: 'in_progress' })

    const snapshots = await validGraph.t.run(ctx => ctx.db.query('learnReadinessSnapshots').collect())
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      studySessionId: validGraph.sessions.B,
      observedAncestors: [{ objectiveId: validGraph.objectives.A, proofAttemptId: validProof.attemptId }],
      sourceSnapshotIds: [validGraph.sourceSnapshotId],
    })

    // 2. Invalidating learnMeasurementSupports fails closed with proof_evidence_unavailable.
    const invalidSupportGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const invalidSupportProof = await seedMasteryProof(invalidSupportGraph, 'A', {
      state: 'retained',
      kind: 'measurement_delayed',
      scorePercent: 84,
      useCanonicalSubmission: true,
      useTestOnlyMeasurementSessionContent: true,
      readinessAttemptAction: 'establish',
      masteryStateAfter: 'retained',
      validityStatus: 'valid',
      masteryEligible: true,
      rubricSnapshot: null,
    })
    await invalidSupportGraph.t.run(ctx =>
      ctx.db.patch(invalidSupportProof.measurementSupportId!, {
        evidenceStatus: 'evidence_unavailable',
        invalidatedAt: BASE_NOW - 500,
      }),
    )
    expect(await invalidSupportGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: invalidSupportGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p1-1-invalidated-support',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: invalidSupportGraph.objectives.A, reason: 'evidence_unavailable' }],
    })

    // 3. Mismatched learnResponseEvidenceLinks (extra unverified snapshot link not in measurement item supports) fails closed.
    const mismatchLinkGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    const mismatchProof = await seedMasteryProof(mismatchLinkGraph, 'A', {
      state: 'retained',
      kind: 'measurement_delayed',
      scorePercent: 84,
      useCanonicalSubmission: true,
      useTestOnlyMeasurementSessionContent: true,
      readinessAttemptAction: 'establish',
      masteryStateAfter: 'retained',
      validityStatus: 'valid',
      masteryEligible: true,
      rubricSnapshot: null,
    })
    await mismatchLinkGraph.t.run(async (ctx) => {
      const extraIdentity = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: mismatchLinkGraph.learningVoidId,
        origin: 'user_url',
        externalKey: 'extra-unpinned-source',
      })
      const extraSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: mismatchLinkGraph.learningVoidId,
        blueprintRevisionId: mismatchLinkGraph.blueprintRevisionId,
        sourceIdentityId: extraIdentity,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        contentHash: 'sha256:extra',
        sourceRevision: 'extra-rev-1',
        createdAt: BASE_NOW,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: BASE_NOW - 5_000,
        evidenceStatus: 'available',
        submissionId: mismatchProof.submissionId!,
        learningVoidId: mismatchLinkGraph.learningVoidId,
        aggregate: { learningVoidId: mismatchLinkGraph.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: extraSnap,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'extra-hash',
        },
      })
    })
    expect(await mismatchLinkGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: mismatchLinkGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p1-1-link-mismatch',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: mismatchLinkGraph.objectives.A, reason: 'evidence_unavailable' }],
    })

    // 4. Purging the source snapshot backing learnMeasurementSupports fails closed.
    const purgedGraph = await seedGraph({ objectiveNames: ['A', 'B'], edges: [['B', 'A']] })
    await seedMasteryProof(purgedGraph, 'A', {
      state: 'retained',
      kind: 'measurement_delayed',
      scorePercent: 84,
      useCanonicalSubmission: true,
      useTestOnlyMeasurementSessionContent: true,
      readinessAttemptAction: 'establish',
      masteryStateAfter: 'retained',
      validityStatus: 'valid',
      masteryEligible: true,
      rubricSnapshot: null,
    })
    await purgedGraph.t.run(async (ctx) => {
      // Give B its own intact source so B's own evidence stays live while A's measurement source is purged.
      const bIdentity = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedGraph.learningVoidId,
        origin: 'user_url',
        externalKey: 'b-intact-source-p1-1',
      })
      const bSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: purgedGraph.learningVoidId,
        blueprintRevisionId: purgedGraph.blueprintRevisionId,
        sourceIdentityId: bIdentity,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        contentHash: 'sha256:b-intact',
        sourceRevision: 'b-rev-1',
        createdAt: BASE_NOW,
      })
      const bExcerpt = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: bSnap,
        locator: 'p.2',
        excerpt: 'Intact B source excerpt.',
        rightsStatus: 'permitted',
      })
      await ctx.db.patch(purgedGraph.contents.B!.supportId, {
        sourceSnapshotId: bSnap,
        sourceExcerptId: bExcerpt,
      })
      await ctx.db.patch(purgedGraph.sourceSnapshotId, { evidencePurgedAt: BASE_NOW })
    })
    expect(await purgedGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: purgedGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p1-1-purged-source',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{ objectiveId: purgedGraph.objectives.A, reason: 'evidence_unavailable' }],
    })
  })

  test('gates retained_transfer / retained_review on live prerequisites across Today, Journey, Canvas, and resumeThread while preserving measurement_delayed delivery (Stage B P1-2)', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true

    const measNow = BASE_NOW
    const protocol = learnMeasurementProtocolSchema.parse(syntheticDeliveryProtocol(measNow))
    flags.protocol = protocol
    const scorerDef = {
      configurationId: 'canvas.retained.synthetic',
      configurationVersion: 'canvas.retained.synthetic.v1',
      kind: 'legacy_baseline' as const,
      requestedModel: 'synthetic/model',
      endpoint: null,
      identity: {
        mappingVersion: 'synthetic.identity.v1',
        canonicalModel: 'synthetic/model',
        family: 'synthetic',
        snapshotAssurance: 'unknown' as const,
        verifiedReturnedModels: [],
      },
    }
    const savedScorer = await sealLearnScorerConfiguration(scorerDef)
    const scorerRegistry = await createLearnScorerRegistry({
      epoch: 'synthetic.epoch.v1',
      configurations: [{ definition: scorerDef, expectedDigest: savedScorer.binding.configurationDigest }],
      legacyAllowlist: [scorerDef.configurationId],
      prospectiveConfigurationId: null,
    })
    flags.scorer = { registry: scorerRegistry, saved: savedScorer }

    const originalManifest = { ...ADAPTIVE_V2_PILOT_MANIFEST }
    vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('CF_ACCOUNT_ID', 'test-account')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
      rolloutEnabled: true,
      allowedModels: ['synthetic/model'],
      allowedLearnerHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', OWNER.tokenIdentifier])],
      rolloutWindow: { startAtUtcMs: measNow - 86_400_000, endAtUtcMs: measNow + 30 * 86_400_000 },
    })

    try {
      const graph = await seedGraph({
        objectiveNames: ['A', 'B'],
        edges: [['B', 'A']],
        sessionConfigs: {
          A: { scheduledStartAt: measNow + 24 * 60 * 60_000, scheduledEndAt: measNow + 25 * 60 * 60_000 },
          B: { scheduledStartAt: measNow - 60_000, scheduledEndAt: measNow + 30 * 60_000, secretText: true },
        },
      })

      const { bSourceId, retainedOppId } = await graph.t.run(async (ctx) => {
        const userId = OWNER.tokenIdentifier
        const base = { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: measNow - 10_000 }
        await ctx.db.patch(graph.objectives.A!, { depth: 'working' })
        await ctx.db.patch(graph.objectives.B!, { depth: 'working' })
        await ctx.db.insert('learnAssessmentCatalogs', {
          ...base,
          catalogRevision: 1,
          instrumentationEpoch: 'synthetic.epoch.v1',
          historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'synthetic.history.v1',
          historyCoverageWatermark: 'synthetic.coverage.v1',
          measurementCapability: { enabled: true },
        })
        const bIdentity = await ctx.db.insert('learnSourceIdentities', {
          userId,
          learningVoidId: graph.learningVoidId,
          origin: 'user_url',
          externalKey: 'retained-b-own-source',
        })
        const bSnap = await ctx.db.insert('learnSourceSnapshots', {
          userId,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          sourceIdentityId: bIdentity,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          contentHash: 'sha256:retained-b',
          sourceRevision: 'retained-b-rev-1',
          createdAt: measNow,
        })
        const bExcerpt = await ctx.db.insert('learnSourceExcerpts', {
          userId,
          sourceSnapshotId: bSnap,
          locator: 'p.4',
          excerpt: 'B transfer evidence text.',
          rightsStatus: 'permitted',
        })
        await ctx.db.patch(graph.contents.B!.supportId, {
          sourceSnapshotId: bSnap,
          sourceExcerptId: bExcerpt,
        })
        const existingBBlocks = await ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q =>
            q.eq('userId', userId).eq('sessionContentId', graph.contents.B!.contentId))
          .collect()
        for (const blk of existingBBlocks) {
          if (blk.kind === 'independent_application') {
            await ctx.db.delete(blk._id)
          }
        }
        await ctx.db.insert('sessionContentBlocks', {
          userId,
          sessionContentId: graph.contents.B!.contentId,
          order: 10,
          kind: 'transfer_challenge',
          content: SECRET_DEPENDENT_APPLICATION,
          claimOrdersJson: '[0]',
        })

        // Seed B's prior independent mastery + retained_transfer check opportunity.
        const basisAttemptId = await ctx.db.insert('masteryAttempts', {
          userId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectives.B!,
          attemptedAt: measNow - 7 * 86_400_000,
          idempotencyKey: 'b-basis-independent-for-retained',
          serverScorePercent: 90,
          kind: 'independent_application',
        })
        await ctx.db.insert('masteryRecords', {
          userId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectives.B!,
          scopeKey: await masteryScopeKey(userId, graph.blueprintRevisionId, graph.objectives.B!),
          state: 'independent',
          recordRevision: 1,
          firstIndependentPassAt: measNow - 7 * 86_400_000,
          firstIndependentLocalDate: '2027-04-05',
          firstIndependentTimezone: 'UTC',
        })

        const caseId = await ctx.db.insert('learnAssessmentCases', {
          ...base,
          caseKey: 'retained-b-case-1',
          scenarioFingerprint: 'r'.repeat(64),
          solutionFingerprint: 's'.repeat(64),
          identityPolicyVersion: 'identity.v1',
          usageClass: 'unknown',
        })
        const validationId = await ctx.db.insert('learnMeasurementValidations', {
          ...base,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectives.B!,
          blueprintRecordRevision: 1,
          assessmentContractVersion: 'learn-v2.assessment.v1',
          assessmentContractDigest: await privacyDigest(ASSESSMENT_CONTRACT),
          depth: 'working',
          evidenceStatus: 'available',
          subject: { kind: 'case', caseId },
          subjectRevision: 1,
          subjectDigest: 'case-digest',
          check: 'same_case_novelty',
          decision: 'pass',
          reasonCode: 'fixture',
          validatorVersion: 'validator.v1',
          validatorModel: null,
          promptVersion: 'prompt.v1',
          harnessArtifactDigest: 'harness',
          comparedCatalogRevision: 1,
          corpusDigest: 'corpus',
          coverageWatermark: 'synthetic.coverage.v1',
        })
        await ctx.db.patch(caseId, { usageClass: 'instructional', identityValidationId: validationId })

        const bSupport = (await ctx.db.get(graph.contents.B!.supportId))!
        const clock = measurementClock(protocol, { at: measNow - 7 * 86_400_000, eventId: basisAttemptId }, 'UTC', 7)
        const contentB = (await ctx.db.get(graph.contents.B!.contentId))!
        const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
          ...base,
          scopeKind: 'v2',
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectives.B!,
          blueprintRecordRevision: 1,
          assessmentContractVersion: 'learn-v2.assessment.v1',
          assessmentContractDigest: await privacyDigest(ASSESSMENT_CONTRACT),
          depth: 'working',
          contextPins: {
            kind: 'session',
            studyPlanId: graph.studyPlanId,
            studyPlanRevisionId: graph.studyPlanRevisionId,
            planRevision: 1,
            planRecordRevision: 1,
            studySessionId: graph.sessions.B!,
            sessionRevision: 2,
            sessionContentId: graph.contents.B!.contentId,
            contentRevision: 1,
            contentInputDigest: contentB.inputDigest!,
            generatorVersion: contentB.generatorVersion!,
          },
          evidenceStatus: 'available',
          delayedCheckId: 'retained-transfer-b-1',
          purpose: { kind: 'retained_transfer', basisAttemptId, clock },
          assessmentPins: {
            kind: 'session_application',
            caseId,
            promptDigest: await privacyDigest(SECRET_DEPENDENT_APPLICATION),
            rubricVersion: 'learn-v2.assessment.v1',
            rubricDigest: await privacyDigest(ASSESSMENT_CONTRACT),
            supportManifestDigest: await privacyDigest([bSupport]),
          },
          scoringBinding: savedScorer.binding,
          phase: 'ready',
          revision: 1,
          eligibilityPolicyVersion: 'learn-v2.session-application.v1',
          operationalEligibility: 'eligible',
          dueAt: clock.dueAt,
          openAt: clock.openAt,
          closeAt: clock.closeAt,
          checkSequence: 1,
          originalSlot: true,
        })
        await ctx.db.patch(graph.sessions.B!, {
          placementKind: 'retained_review',
          assessmentPurpose: 'retained_transfer',
          assessmentOpportunityId: oppId,
        })
        await ctx.db.patch(graph.contents.B!.contentId, {
          assessmentPurpose: 'retained_transfer',
          assessmentOpportunityId: oppId,
          providerModel: 'synthetic/model',
        })
        return { bSourceId: bSnap, retainedOppId: oppId }
      })

      // 1. While prerequisite A is unseen, EVERY surface MUST block retained_transfer with prerequisites_not_ready and zero prompt leaks!
      // Verify getToday directly when the retained_review session resolves its retained_transfer opportunity via contextPins.studySessionId (without session.assessmentOpportunityId).
      await graph.t.run(ctx => ctx.db.patch(graph.sessions.B!, { assessmentOpportunityId: undefined }))
      const todayBlocked = await graph.owner.query(api.learnV2Today.getToday, {})
      expect(todayBlocked).toMatchObject({
        status: 'blocked',
        code: 'prerequisites_not_ready',
        canRetryGeneration: false,
      })
      expect(JSON.stringify(todayBlocked)).not.toContain(SECRET_DEPENDENT_APPLICATION)
      await graph.t.run(ctx => ctx.db.patch(graph.sessions.B!, { assessmentOpportunityId: retainedOppId }))

      const journeyBlocked = await graph.owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: graph.learningVoidId,
        studySessionId: graph.sessions.B!,
      })
      expect(journeyBlocked).toMatchObject({
        content: null,
        readiness: { status: 'blocked', code: 'prerequisites_not_ready' },
      })

      const contentBlocked = await graph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: graph.sessions.B!,
      })
      expect(contentBlocked).toMatchObject({
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blocks: [],
        claims: [],
        supports: [],
      })
      expect(JSON.stringify(contentBlocked)).not.toContain(SECRET_DEPENDENT_APPLICATION)

      const startBlocked = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'stage-b-p1-2-retained-start-blocked',
      })
      expect(startBlocked).toMatchObject({
        status: 'blocked',
        code: 'prerequisites_not_ready',
        canRetryGeneration: false,
      })

      const attachBlocked = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 2,
        assessmentOpportunityId: retainedOppId,
        idempotencyKey: 'stage-b-p1-2-retained-attach-blocked',
      })
      expect(attachBlocked).toMatchObject({
        kind: 'blocked',
        status: 'blocked',
        code: 'prerequisites_not_ready',
        canRetryGeneration: false,
      })

      // Zero writes (exposures, snapshots, protected-work links, threads) while blocked!
      expect(await graph.t.run(async ctx => ({
        exposures: (await ctx.db.query('learnAssessmentExposures').collect()).length,
        snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
        links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
        threads: (await ctx.db.query('learningThreads').collect()).length,
        sessionStatus: (await ctx.db.get(graph.sessions.B!))?.status,
      }))).toEqual({
        exposures: 0,
        snapshots: 0,
        links: 0,
        threads: 0,
        sessionStatus: 'ready',
      })

      // 2. Pre-attached ready Canvas thread for retained_transfer MUST block on BOTH getCanvas AND resumeThread!
      const preparedThreadId = await graph.t.run(async (ctx) => {
        const userId = OWNER.tokenIdentifier
        const contentB = (await ctx.db.get(graph.contents.B!.contentId))!
        const opp = (await ctx.db.get(retainedOppId))!
        const threadId = await ctx.db.insert('learningThreads', {
          userId,
          originalNeed: 'Complete the assigned check.',
          outcome: 'Assigned check',
          outcomeProvenance: 'explicit',
          intent: 'master',
          availableTime: '15',
          authorityKind: 'v2_mission',
          learningVoidId: graph.learningVoidId,
          sourceScope: { kind: 'none' },
          evidenceState: 'ready',
          lifecycle: 'paused',
          lifecycleBeforePause: 'ready',
          revision: 2,
          createdAt: measNow,
          updatedAt: measNow,
        })
        const evidenceReferences = [{
          claimId: graph.contents.B!.claimId,
          supportId: graph.contents.B!.supportId,
          sourceSnapshotId: bSourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          sourceEffectiveStatus: 'user_accepted' as const,
          verifierVersion: 'learn-v2.entailment.v2',
          integrityState: 'accepted' as const,
        }]
        const composed = await composeAdaptiveActivityPlan({
          activityId: `assessment:${String(opp._id)}`,
          threadId: String(threadId),
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'factual',
          intent: 'master',
          objectiveId: String(graph.objectives.B!),
          purpose: 'Complete the assigned check.',
          reasonCode: 'assessment_check',
          primitiveSequence: [{
            type: 'independent_application',
            action: 'submit_response',
            props: { prompt: 'Complete the assigned application.', responseFormat: 'short_text', draftPersistence: false },
          }],
          requiredAction: { kind: 'submit_response', label: 'Submit response' },
          evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 },
          accessibilityMetadata: { heading: 'Assigned check', instructions: 'Submit your response.', focusTargetTestId: 'learn-primitive-independent-application', liveRegionMode: 'polite' },
          pins: { learningVoidId: String(graph.learningVoidId), blueprintRevisionId: String(graph.blueprintRevisionId), objectiveId: String(graph.objectives.B!), sessionContentId: String(contentB._id) },
          evidenceReferences,
          generationInputs: { sessionContentRevision: contentB.revision, sessionContentInputDigest: contentB.inputDigest!, generatorVersion: contentB.generatorVersion! },
          decisionInputs: { intentRevision: 1, routerVersion: ADAPTIVE_ASSESSMENT_PLAN_VERSION, availableTime: '15', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(bSourceId), effectiveStatus: 'user_accepted' as const, recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
        })
        const { pins: _pins, threadId: _tid, objectiveId: _oid, evidenceReferences: _refs, ...fields } = composed
        const activityId = await ctx.db.insert('learningThreadActivities', {
          ...fields,
          userId,
          threadId,
          status: 'eligible',
          objectiveId: graph.objectives.B!,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          sessionContentId: contentB._id,
          evidenceReferences,
          createdAt: measNow,
          updatedAt: measNow,
        })
        await ctx.db.patch(threadId, { currentActivityId: activityId })
        if (opp.contextPins.kind === 'session') {
          await ctx.db.patch(retainedOppId, {
            contextPins: {
              ...opp.contextPins,
              canvas: {
                threadId,
                threadRevision: 2,
                activityId,
                activityRevision: 1,
                planVersion: composed.planVersion,
                replayVersion: composed.replayVersion,
                rendererVersion: composed.rendererVersion,
                evaluationVersion: composed.evaluationContract.version,
                pilotConfigurationVersion: ADAPTIVE_V2_PILOT_MANIFEST.version,
              },
            },
          })
        }
        return threadId
      })

      const canvasBlocked = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: preparedThreadId,
      })
      expect(canvasBlocked).toMatchObject({
        status: 'blocked',
        responsePrompt: null,
        readiness: { status: 'blocked', code: 'prerequisites_not_ready' },
      })
      expect(JSON.stringify(canvasBlocked)).not.toContain(SECRET_DEPENDENT_APPLICATION)

      const resumeBlocked = await graph.owner.mutation(api.learnAdaptive.resumeThread, {
        threadId: preparedThreadId,
        expectedRevision: 2,
        idempotencyKey: 'stage-b-p1-2-retained-resume-blocked',
      })
      expect(resumeBlocked).toMatchObject({
        kind: 'blocked',
        status: 'blocked',
        code: 'prerequisites_not_ready',
      })

      // Remove temporary canvas pin so we can test Today admission end-to-end on the same retained_transfer session.
      await graph.t.run(async (ctx) => {
        const opp = (await ctx.db.get(retainedOppId))!
        if (opp.contextPins.kind === 'session') {
          const { canvas: _canvas, ...todayPins } = opp.contextPins
          await ctx.db.patch(retainedOppId, { contextPins: todayPins })
        }
      })

      // 3. Master prerequisite A -> retained_transfer admits cleanly and persists readiness snapshot + protected-work guard!
      const proofA = await seedMasteryProof(graph, 'A', { state: 'independent', scorePercent: 92 })
      await graph.t.run(ctx => ctx.db.patch(graph.sessions.B!, { assessmentOpportunityId: undefined }))
      expect(await graph.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
        status: 'ready',
        sessionId: graph.sessions.B,
        assessment: { kind: 'check' },
      })
      await graph.t.run(ctx => ctx.db.patch(graph.sessions.B!, { assessmentOpportunityId: retainedOppId }))

      const startedRetained = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'stage-b-p1-2-retained-start-admitted',
      })
      expect(startedRetained).toMatchObject({
        status: 'assessment',
        assessment: { kind: 'check' },
        deliveryGrant: { status: 'granted' },
      })

      const persisted = await graph.t.run(async ctx => ({
        session: await ctx.db.get(graph.sessions.B!),
        snapshots: await ctx.db.query('learnReadinessSnapshots').collect(),
        links: await ctx.db.query('learnProtectedWorkLinks').collect(),
      }))
      expect(persisted.session?.status).toBe('in_progress')
      expect(persisted.session?.readinessSnapshotId).toBeDefined()
      expect(persisted.snapshots).toHaveLength(1)
      expect(persisted.snapshots[0]).toMatchObject({
        _id: persisted.session?.readinessSnapshotId,
        studySessionId: graph.sessions.B,
        observedAncestors: [{ objectiveId: graph.objectives.A, proofAttemptId: proofA.attemptId }],
      })
      expect(persisted.links).toHaveLength(1)
      expect(persisted.links[0]).toMatchObject({
        workKind: 'admitted_session',
        status: 'active',
        studySessionId: graph.sessions.B,
      })

      // 4. Regress A AFTER admission -> in_progress retained_transfer continuation remains allowed!
      await seedMasteryProof(graph, 'A', { state: 'needs_review', scorePercent: 45, recordRevision: 2 })
      expect(await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'stage-b-p1-2-retained-start-admitted',
      })).toMatchObject({
        status: 'assessment',
        deliveryGrant: { status: 'granted' },
      })

      // 5. Purge B's own source -> in_progress retained_transfer continuation blocks!
      await graph.t.run(ctx => ctx.db.patch(bSourceId, { evidencePurgedAt: measNow + 1_000 }))
      await graph.t.run(ctx => ctx.db.patch(graph.sessions.B!, { assessmentOpportunityId: undefined }))
      expect(await graph.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
        status: 'blocked',
        reason: 'content_evidence_unavailable',
      })
      await graph.t.run(ctx => ctx.db.patch(graph.sessions.B!, { assessmentOpportunityId: retainedOppId }))
      expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: graph.sessions.B!,
      })).toBeNull()
      await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: graph.sessions.B!,
        expectedSessionRevision: 3,
        expectedContentRevision: 1,
        idempotencyKey: 'stage-b-p1-2-retained-own-purged',
      })).rejects.toThrow('Study session is not ready')

      // 6. Measurement-only cold AND delayed checks on a dependent objective with unmastered prerequisite remain deliverable without readiness snapshots!
      const delayedFixture = await assessmentDeliveryFixture()
      await delayedFixture.t.withIdentity(deliveryIdentity).mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
      await publishDeliveryTeaching(delayedFixture, {
        claims: 1,
        supports: 1,
        blockContents: { explanation: SECRET_DEPENDENT_EXPLANATION },
      })
      await delayedFixture.t.run(async (ctx) => {
        const prereqObjId = await ctx.db.insert('learnObjectives', {
          userId: deliveryIdentity.tokenIdentifier,
          blueprintRevisionId: delayedFixture.graph.blueprintRevisionId,
          order: 1,
          title: 'Unmastered Prereq For Delayed Measurement',
          capability: 'Master prereq first',
          estimatedMinutes: 30,
          assessmentContract: ASSESSMENT_CONTRACT,
        })
        await ctx.db.insert('learnObjectivePrerequisites', {
          userId: deliveryIdentity.tokenIdentifier,
          blueprintRevisionId: delayedFixture.graph.blueprintRevisionId,
          objectiveId: delayedFixture.graph.objectiveId,
          prerequisiteObjectiveId: prereqObjId,
        })
      })
      const startedMeasCold = await delayedFixture.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: delayedFixture.graph.studySessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        entryPoint: 'today',
        idempotencyKey: 'stage-b-p1-2-meas-cold-still-delivers',
      })
      expect(startedMeasCold).toMatchObject({
        status: 'assessment',
        assessment: { kind: 'check' },
        deliveryGrant: { status: 'granted' },
      })
      const coldOpp = await delayedFixture.t.run(async (ctx) => {
        const opps = await ctx.db.query('learnAssessmentOpportunities').collect()
        return opps.find(row => row.purpose.kind === 'measurement_cold')!
      })
      const sealedCold = await delayedFixture.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
        submission: {
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          idempotencyKey: 'stage-b-p1-2-meas-cold-seal',
          response: {
            target: { assessmentOpportunityId: coldOpp._id },
            expectedRevision: coldOpp.revision,
            payload: { kind: 'numeric', value: 0, unit: 'members' },
          },
        },
      })
      expect(sealedCold).toMatchObject({ kind: 'accepted' })
      if (sealedCold.kind !== 'accepted') throw new Error(JSON.stringify(sealedCold))
      await delayedFixture.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: LEARN_V2_PUBLIC_API_VERSION,
        submissionId: sealedCold.submissionId,
        idempotencyKey: 'stage-b-p1-2-meas-cold-score',
      })
      const day7Opp = await delayedFixture.t.run(async (ctx) => {
        const opps = await ctx.db.query('learnAssessmentOpportunities').collect()
        return opps.find(row => row.horizonDays === 7)!
      })
      vi.setSystemTime(day7Opp.openAt + 1_000)
      const materializeDelayedCheckEligibility = makeFunctionReference<'mutation', { userId: string, through?: number }>(
        'learnV2MeasurementDueWork:materializeDelayedCheckEligibility',
      )
      await delayedFixture.t.mutation(materializeDelayedCheckEligibility, {
        userId: deliveryIdentity.tokenIdentifier,
        through: Date.now(),
      })
      const todayDelayed = await delayedFixture.owner.query(api.learnV2Today.getToday, {})
      expect(todayDelayed).toMatchObject({
        status: 'ready',
        assessment: { kind: 'check', state: { assessmentOpportunityId: day7Opp._id } },
      })
      if (todayDelayed.status !== 'ready') throw new Error(JSON.stringify(todayDelayed))
      expect(await delayedFixture.owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: delayedFixture.graph.learningVoidId,
        studySessionId: todayDelayed.sessionId,
      })).toMatchObject({
        studySessionId: todayDelayed.sessionId,
        content: { revision: todayDelayed.content.revision },
      })
      const startedMeasDelayed = await delayedFixture.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: todayDelayed.sessionId,
        expectedSessionRevision: todayDelayed.sessionRevision,
        expectedContentRevision: todayDelayed.content.revision,
        entryPoint: 'today',
        idempotencyKey: 'stage-b-p1-2-meas-delayed-still-delivers',
      })
      expect(startedMeasDelayed).toMatchObject({
        status: 'assessment',
        assessment: { kind: 'check' },
        deliveryGrant: { status: 'granted' },
      })
      expect(await delayedFixture.t.run(async ctx => (await ctx.db.query('learnReadinessSnapshots').collect()).length)).toBe(0)
    }
    finally {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
      vi.unstubAllEnvs()
    }
  })

  test('blocks unprepared dependent session when a measurement family exists but enrollment would not admit (returning history or expired window) with zero writes, and preserves reused idempotency conflict (Stage B P2-1 + Stage A R2 P3)', async () => {
    enablePhaseD(true)
    flags.responses = true
    flags.delivery = true
    flags.enrollment = true
    flags.scoring = true

    const measNow = BASE_NOW
    flags.protocol = syntheticDeliveryProtocol(measNow)
    const scorerDef = {
      configurationId: 'p21.delivery.synthetic',
      configurationVersion: 'p21.delivery.synthetic.v1',
      kind: 'legacy_baseline' as const,
      requestedModel: 'synthetic/model',
      endpoint: null,
      identity: {
        mappingVersion: 'synthetic.identity.v1',
        canonicalModel: 'synthetic/model',
        family: 'synthetic',
        snapshotAssurance: 'unknown' as const,
        verifiedReturnedModels: [],
      },
    }
    const savedScorer = await sealLearnScorerConfiguration(scorerDef)
    const scorerRegistry = await createLearnScorerRegistry({
      epoch: 'synthetic.epoch.v1',
      configurations: [{ definition: scorerDef, expectedDigest: savedScorer.binding.configurationDigest }],
      legacyAllowlist: [scorerDef.configurationId],
      prospectiveConfigurationId: null,
    })
    flags.scorer = { registry: scorerRegistry, saved: savedScorer }

    // Case 1: Published measurement family exists for dependent objective, but returning exposure history makes enrollment non-admitted.
    const returningFixture = await assessmentDeliveryFixture()
    await returningFixture.t.withIdentity(deliveryIdentity).mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await publishDeliveryTeaching(returningFixture, {
      claims: 1,
      supports: 1,
      blockContents: { explanation: SECRET_DEPENDENT_EXPLANATION },
    })
    const deliveryUserId = deliveryIdentity.tokenIdentifier
    await returningFixture.t.run(async (ctx) => {
      const prereqObjId = await ctx.db.insert('learnObjectives', {
        userId: deliveryUserId,
        blueprintRevisionId: returningFixture.graph.blueprintRevisionId,
        order: 1,
        title: 'Unmastered Prerequisite A',
        capability: 'Master A first',
        estimatedMinutes: 30,
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: deliveryUserId,
        blueprintRevisionId: returningFixture.graph.blueprintRevisionId,
        objectiveId: returningFixture.graph.objectiveId,
        prerequisiteObjectiveId: prereqObjId,
      })
      // Prior non-denied exposure for this objective -> enrollmentHistory returns 'returning' -> enrollment would write not_admitted!
      await ctx.db.insert('learnAssessmentExposures', {
        userId: deliveryUserId,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: measNow - 5_000,
        learningVoidId: returningFixture.graph.learningVoidId,
        blueprintRevisionId: returningFixture.graph.blueprintRevisionId,
        objectiveId: returningFixture.graph.objectiveId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: 'prior-teaching-proj',
        deliveryReceiptHash: 'prior-teaching-receipt-p2-1',
        serverTime: measNow - 5_000,
        policyVersion: 'disclosure.v1',
        provenanceVersion: 'grant.v1',
      })
    })

    expect(await returningFixture.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      canRetryGeneration: false,
    })
    expect(await returningFixture.owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: returningFixture.graph.learningVoidId,
      studySessionId: returningFixture.graph.studySessionId,
    })).toMatchObject({
      content: null,
      readiness: { status: 'blocked', code: 'prerequisites_not_ready' },
    })
    expect(await returningFixture.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: returningFixture.graph.studySessionId,
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blocks: [],
    })
    expect(await returningFixture.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: returningFixture.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      entryPoint: 'today',
      idempotencyKey: 'stage-b-p2-1-returning-history-start',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      canRetryGeneration: false,
    })

    expect(await returningFixture.t.run(async ctx => ({
      assignments: (await ctx.db.query('learnMeasurementAssignments').collect()).length,
      reportFacts: (await ctx.db.query('learnMeasurementReportFacts').collect()).length,
      receipts: (await ctx.db.query('learnPlanCommandReceipts').collect()).length,
      snapshots: (await ctx.db.query('learnReadinessSnapshots').collect()).length,
      links: (await ctx.db.query('learnProtectedWorkLinks').collect()).length,
      sessionStatus: (await ctx.db.get(returningFixture.graph.studySessionId))?.status,
    }))).toEqual({
      assignments: 0,
      reportFacts: 0,
      receipts: 0,
      snapshots: 0,
      links: 0,
      sessionStatus: 'ready',
    })

    // Case 2: Published measurement family exists, but enrollment window is expired.
    const expiredWindowFixture = await assessmentDeliveryFixture()
    await expiredWindowFixture.t.withIdentity(deliveryIdentity).mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await publishDeliveryTeaching(expiredWindowFixture, {
      claims: 1,
      supports: 1,
      blockContents: { explanation: SECRET_DEPENDENT_EXPLANATION },
    })
    await expiredWindowFixture.t.run(async (ctx) => {
      const prereqObjId = await ctx.db.insert('learnObjectives', {
        userId: deliveryUserId,
        blueprintRevisionId: expiredWindowFixture.graph.blueprintRevisionId,
        order: 1,
        title: 'Unmastered Prerequisite A2',
        capability: 'Master A2 first',
        estimatedMinutes: 30,
        assessmentContract: ASSESSMENT_CONTRACT,
      })
      await ctx.db.insert('learnObjectivePrerequisites', {
        userId: deliveryUserId,
        blueprintRevisionId: expiredWindowFixture.graph.blueprintRevisionId,
        objectiveId: expiredWindowFixture.graph.objectiveId,
        prerequisiteObjectiveId: prereqObjId,
      })
    })
    flags.protocol = {
      ...syntheticDeliveryProtocol(measNow),
      enrollmentStartAt: measNow - 60_000,
      enrollmentEndAt: measNow - 1_000,
    }
    expect(await expiredWindowFixture.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      canRetryGeneration: false,
    })
    expect(await expiredWindowFixture.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: expiredWindowFixture.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      entryPoint: 'today',
      idempotencyKey: 'stage-b-p2-1-expired-window-start',
    })).toMatchObject({
      status: 'blocked',
      code: 'prerequisites_not_ready',
      canRetryGeneration: false,
    })
    expect(await expiredWindowFixture.t.run(async ctx => ({
      assignments: (await ctx.db.query('learnMeasurementAssignments').collect()).length,
      reportFacts: (await ctx.db.query('learnMeasurementReportFacts').collect()).length,
      sessionStatus: (await ctx.db.get(expiredWindowFixture.graph.studySessionId))?.status,
    }))).toEqual({
      assignments: 0,
      reportFacts: 0,
      sessionStatus: 'ready',
    })

    // Case 3 (Stage A R2 P3): Reused idempotency key on an unprepared no-family session throws idempotency conflict instead of returning { assessment: { kind: 'unprepared' } }.
    flags.protocol = syntheticDeliveryProtocol(measNow)
    const conflictGraph = await seedGraph({
      objectiveNames: ['A', 'B'],
      edges: [['B', 'A']],
      sessionConfigs: {
        A: { scheduledStartAt: measNow - 120_000, scheduledEndAt: measNow + 30 * 60_000 },
        B: { scheduledStartAt: measNow - 60_000, scheduledEndAt: measNow + 30 * 60_000 },
      },
    })
    // Start root A first (creates receipt for key 'reused-key-unprepared-p3'), then enable measurement catalog without family so B is 'unprepared'.
    const startedA = await conflictGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: conflictGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'reused-key-unprepared-p3',
    })
    expect(startedA).toMatchObject({ status: 'in_progress' })

    await conflictGraph.t.run(async (ctx) => {
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: measNow - 10_000,
        catalogRevision: 1,
        instrumentationEpoch: 'synthetic.epoch.v1',
        historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'synthetic.history.v1',
        historyCoverageWatermark: 'synthetic.coverage.v1',
        measurementCapability: { enabled: true },
      })
    })
    await expect(conflictGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: conflictGraph.sessions.B!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'reused-key-unprepared-p3',
    })).rejects.toThrow('Idempotency key was already used for a different request')
  })

  test('fails closed when calibration proof has zero evidence links or when compact Brief is paired with standard treatment or mismatched duration (Stage B P2-2)', async () => {
    enablePhaseD(true)

    // Case 1: Calibration proof with zero learnResponseEvidenceLinks (and no sourceSnapshotIdsJson) fails closed!
    const zeroLinkGraph = await seedGraph({
      objectiveNames: ['A', 'B', 'C'],
      edges: [],
      estimatedMinutes: { A: 90, B: 60, C: 60 },
      sessionConfigs: {
        A: {
          scheduledStartAt: BASE_NOW - 60_000,
          scheduledEndAt: BASE_NOW + 14 * 60_000,
          effectiveDurationMinutes: 15,
          originalEstimatedMinutes: 90,
          workloadTreatment: 'calibration_compact',
        },
        B: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
        C: { scheduledStartAt: BASE_NOW + 6 * 60 * 60_000, scheduledEndAt: BASE_NOW + 7 * 60 * 60_000 },
      },
    })
    const zeroLinkCal = await seedValidCalibrationCredit(zeroLinkGraph, 'A', { acceptedAt: BASE_NOW - 12 * 60 * 60_000 })
    await zeroLinkGraph.t.run(async (ctx) => {
      await ctx.db.patch(zeroLinkGraph.sessions.A!, {
        workloadProofAttemptId: zeroLinkCal.attemptId,
        workloadExpiresAt: zeroLinkCal.expiresAt,
      })
      await ctx.db.patch(zeroLinkCal.attemptId, { sourceSnapshotIdsJson: undefined })
      const links = await ctx.db.query('learnResponseEvidenceLinks')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', zeroLinkCal.responseId))
        .collect()
      for (const link of links) {
        await ctx.db.delete(link._id)
      }
    })
    expect(await zeroLinkGraph.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['calibration_evidence_or_rubric_changed']),
      canRetryGeneration: false,
    })
    expect(await zeroLinkGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: zeroLinkGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p2-2-zero-links',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['calibration_evidence_or_rubric_changed']),
      canRetryGeneration: false,
    })

    // Case 2: Valid calibration proof + compact Brief paired with a standard 30-min session OR mismatched duration fails closed with compact_workload_not_qualified!
    const mismatchGraph = await seedGraph({
      objectiveNames: ['A', 'B', 'C'],
      edges: [],
      estimatedMinutes: { A: 90, B: 60, C: 60 },
      sessionConfigs: {
        A: {
          scheduledStartAt: BASE_NOW - 60_000,
          scheduledEndAt: BASE_NOW + 29 * 60_000,
          effectiveDurationMinutes: 30,
          originalEstimatedMinutes: 90,
          workloadTreatment: 'standard',
          contentVersion: 'learn-v2.session-content.v2',
        },
        B: { scheduledStartAt: BASE_NOW + 4 * 60 * 60_000, scheduledEndAt: BASE_NOW + 5 * 60 * 60_000 },
        C: { scheduledStartAt: BASE_NOW + 6 * 60 * 60_000, scheduledEndAt: BASE_NOW + 7 * 60 * 60_000 },
      },
    })
    const mismatchCal = await seedValidCalibrationCredit(mismatchGraph, 'A', { acceptedAt: BASE_NOW - 12 * 60 * 60_000 })
    await mismatchGraph.t.run(async (ctx) => {
      const watermark = await computeScopedHistoryWatermarkForOwner(ctx, OWNER.tokenIdentifier, {
        learningVoidId: mismatchGraph.learningVoidId,
        blueprintRevisionId: mismatchGraph.blueprintRevisionId,
        studyPlanRevisionId: mismatchGraph.studyPlanRevisionId,
        studySessionId: mismatchGraph.sessions.A!,
        primaryObjectiveId: mismatchGraph.objectives.A!,
      })
      const excerpt = (await ctx.db.get(mismatchGraph.sourceExcerptId))!
      const excerptDigest = sha256LearnDigest({ excerptId: excerpt._id, locator: excerpt.locator, excerpt: excerpt.excerpt ?? null })
      const recorded = await recordLearnerBriefSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: mismatchGraph.learningVoidId,
        blueprintRevisionId: mismatchGraph.blueprintRevisionId,
        studyPlanRevisionId: mismatchGraph.studyPlanRevisionId,
        studySessionId: mismatchGraph.sessions.A!,
        primaryObjectiveId: mismatchGraph.objectives.A!,
        sessionContentId: mismatchGraph.contents.A!.contentId,
        asOfUtcMs: BASE_NOW,
        purpose: 'first_lesson',
        followUpReason: 'none',
        workload: 'calibration_compact',
        effectiveScheduledMinutes: 15,
        calibrationProofAttemptId: mismatchCal.attemptId,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: watermark.catalogRevision,
        historyCoverageWatermark: watermark.historyCoverageWatermark,
        selectedPins: {
          sourceSnapshotPins: [{
            sourceSnapshotId: mismatchGraph.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: mismatchGraph.sourceExcerptId,
            excerptDigest,
          }],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        commandIntentDigest: sha256LearnDigest({ intent: 'compact-brief-mismatch' }),
        briefDigest: sha256LearnDigest({ version: LEARN_V2_LEARNER_BRIEF_VERSION, workload: 'calibration_compact' }),
        executionInputDigest: sha256LearnDigest({ exec: 'compact-brief-mismatch' }),
        now: BASE_NOW,
      })
      await ctx.db.patch(mismatchGraph.sessions.A!, {
        activeBriefSnapshotId: recorded.briefSnapshotId,
        workloadProofAttemptId: mismatchCal.attemptId,
        workloadExpiresAt: mismatchCal.expiresAt,
      })
      await ctx.db.patch(mismatchGraph.contents.A!.contentId, {
        briefSnapshotId: recorded.briefSnapshotId,
      })
    })

    // 2a. Standard treatment + 30-min session paired with compact Brief -> blocked!
    expect(await mismatchGraph.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['compact_workload_not_qualified']),
      canRetryGeneration: false,
    })
    expect(await mismatchGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: mismatchGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p2-2-standard-treatment-mismatch',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['compact_workload_not_qualified']),
      canRetryGeneration: false,
    })

    // 2b. Compact treatment but mismatched 30-min duration (expected 15) -> still blocked!
    await mismatchGraph.t.run(ctx =>
      ctx.db.patch(mismatchGraph.sessions.A!, { workloadTreatment: 'calibration_compact' }),
    )
    expect(await mismatchGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: mismatchGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p2-2-duration-mismatch',
    })).toMatchObject({
      status: 'blocked',
      code: 'compact_workload_invalid',
      reasonCodes: expect.arrayContaining(['compact_workload_not_qualified']),
      canRetryGeneration: false,
    })

    // 2c. Aligning session duration to 15 min -> admits cleanly!
    await mismatchGraph.t.run(ctx =>
      ctx.db.patch(mismatchGraph.sessions.A!, {
        effectiveDurationMinutes: 15,
        scheduledEndAt: BASE_NOW + 14 * 60_000,
      }),
    )
    expect(await mismatchGraph.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: mismatchGraph.sessions.A!,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p2-2-aligned-compact-admits',
    })).toMatchObject({ status: 'in_progress' })
  })
})
