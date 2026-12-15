/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'
import {
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../shared/learn-v2-assistance'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_VALIDITY_POLICY_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import { normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
} from './lib/learnV2MeasurementItems'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'

const flags = vi.hoisted(() => ({
  m2Enabled: true,
  hasEpochs: true,
  phaseDAdmission: true,
  phaseDCanvasAdmission: true,
  responses: true,
  scoring: true,
  delivery: true,
  scorer: null as { registry: Awaited<ReturnType<typeof createLearnScorerRegistry>>, saved: Awaited<ReturnType<typeof sealLearnScorerConfiguration>> | null } | null,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return flags.m2Enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        dailyLoop: flags.m2Enabled,
        expandingMaps: flags.m2Enabled,
        inSessionTutor: flags.m2Enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: flags.m2Enabled,
        expandingMaps: flags.m2Enabled,
        inSessionTutor: flags.m2Enabled,
      }
    },
  }
})

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return flags.hasEpochs
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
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

vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async () => {
    if (!flags.scorer) {
      const def = {
        configurationId: 'm2-tutor-auth.test.scorer.v1',
        configurationVersion: 'm2-tutor-auth.test.scorer.v1',
        kind: 'legacy_baseline' as const,
        requestedModel: 'openai/gpt-4o-mini',
        endpoint: null,
        identity: {
          mappingVersion: 'm2-tutor-auth.identity.v1',
          canonicalModel: 'openai/gpt-4o-mini',
          family: 'gpt-4o',
          snapshotAssurance: 'documented_snapshot' as const,
          verifiedReturnedModels: ['openai/gpt-4o-mini'],
        },
      }
      const sealed = await sealLearnScorerConfiguration(def)
      const registry = await createLearnScorerRegistry({
        epoch: 'm2-tutor-auth.test.epoch.v1',
        configurations: [{ definition: def, expectedDigest: sealed.binding.configurationDigest }],
        legacyAllowlist: [def.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved: sealed }
    }
    return flags.scorer
  },
}))

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|m2-tutor-auth-owner', name: 'M2 Tutor Authority Owner' }
const NOW = 1_800_000_000_000
const TIMEZONE = 'America/Toronto'

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Answer directly from accepted evidence.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'core_reasoning', description: 'Applies equal-groups reasoning accurately.', weightPercent: 60 },
    { key: 'boundary_check', description: 'Handles boundary condition.', weightPercent: 40 },
  ],
}
const RUBRIC_JSON = JSON.stringify(ASSESSMENT_CONTRACT)
const WORKED_EXAMPLE_A = 'Worked example A: A store packs 4 boxes with 6 apples each, giving 24 apples total.'
const FADED_PRACTICE_P = 'Faded practice P: A gardener plants 5 rows with 3 tulips each. Complete step 2.'
const DISTINCT_CASE_B = 'Independent application B: A lab prepares 7 trays with 9 vials each. Compute total vials and justify.'
const DISTINCT_CASE_C = 'Independent application C: A bakery arranges 8 racks with 11 loaves each. Compute total loaves and explain.'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function canonicalDigest(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

async function seedPhaseDTutorSession(options: {
  formativeCommitted?: boolean
} = {}) {
  const t: TestConvex<typeof schema> = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const formativeCommitted = options.formativeCommitted ?? true

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      learnV2Entitlement: { enabled: true, updatedAt: NOW },
    })
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'M2 Tutor Authority Folder',
      documentCount: 1,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Equal Groups Foundations',
      status: 'active',
      revision: 1,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: NOW,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 2,
      status: 'accepted',
      desiredDepth: 'working',
      mode: 'understand',
      sourcePolicy: 'folder_only',
      sessionMinutes: 25,
      createdAt: NOW,
      updatedAt: NOW,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Equal Groups Mastery',
      depth: 'working',
      estimatedMinutes: 25,
      assessmentContract: ASSESSMENT_CONTRACT,
    })

    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: NOW,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 2,
      revision: 1,
      recordRevision: 3,
      status: 'accepted',
      feasibility: 'feasible',
      timezone: TIMEZONE,
      createdAt: NOW,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })

    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 4,
      scheduledStartAt: NOW,
      scheduledEndAt: NOW + 1_800_000,
      timezone: TIMEZONE,
      placementKind: 'learning',
      assistanceRevision: 0,
      formativeStageState: {
        stage: 'practice',
        retrieval: 'na',
        prediction: 'na',
        practice: formativeCommitted ? 'released' : 'open',
        teachBack: 'seal_wait',
        sealed: false,
      },
      teachingPurpose: 'first_lesson',
    })

    const contentInputDigest = await canonicalDigest({ sessionId, rev: 1 })
    const generatorVersion = 'learn-v2.session-content.v2'
    const contentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId: sessionId,
      studyPlanRevisionId: planRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 5,
      status: 'published',
      inputDigest: contentInputDigest,
      generatorVersion,
      assessmentRubricSnapshot: RUBRIC_JSON,
      providerModel: 'openai/gpt-4o-mini',
      contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      teachingAvailability: 't0_backed',
      assessmentEligibility: 'eligible_t0',
      hasLearnerBriefDependencies: true,
      createdAt: NOW,
      publishedAt: NOW,
    })
    await ctx.db.patch(sessionId, { startedSessionContentId: contentId, startedSessionContentRevision: 5 })

    const caseKeyA = 'case:worked-example-a'
    const caseKeyB = 'case:independent-b'
    const caseKeyC = 'case:independent-c'

    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 1,
      kind: 'worked_example',
      content: WORKED_EXAMPLE_A,
      caseAlias: caseKeyA,
      caseRole: 'worked_example_a',
      surfaceRole: 'worked_example_body',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 2,
      kind: 'faded_example',
      content: FADED_PRACTICE_P,
      caseAlias: 'case:faded-p',
      caseRole: 'faded_practice_p',
      surfaceRole: 'practice_prompt',
    })
    const applicationBlockId = await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 3,
      kind: 'independent_application',
      content: DISTINCT_CASE_B,
      caseAlias: caseKeyB,
      caseRole: 'independent_application_b',
      surfaceRole: 'independent_application_prompt',
    })

    const docId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'equal-groups.txt',
      status: 'success',
      fileSize: 128,
      sourceType: 'file',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: `doc:${String(docId)}`,
      folderDocumentId: docId,
      title: 'Equal Groups Notes',
    })
    const sourceId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
      createdAt: NOW,
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId: sourceId,
      coverage: 'strong',
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: sourceId,
      locator: 'paragraph:1',
      excerpt: 'Equal groups multiplication counts total items by multiplying group count by items per group.',
      rightsStatus: 'permitted',
    })
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: OWNER.tokenIdentifier,
      sessionContentId: contentId,
      order: 1,
      claim: 'Total items in equal groups equals number of groups times group size.',
      verifierVersion: 'test.verifier.v1',
      confidence: 0.95,
    })
    await ctx.db.insert('learnClaimSupports', {
      userId: OWNER.tokenIdentifier,
      sessionContentClaimId: claimId,
      sourceExcerptId: excerptId,
      sourceSnapshotId: sourceId,
      entailment: 'entailed',
      verifierVersion: 'test.verifier.v1',
      confidence: 0.95,
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
    })

    if (formativeCommitted) {
      const practiceExposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 5_000,
        serverTime: NOW - 5_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        studySessionId: sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: await canonicalDigest(FADED_PRACTICE_P),
        deliveryReceiptHash: await canonicalDigest(['practice-slot-delivery', sessionId]),
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        provenanceVersion: 'learn-v2.formative-practice.v1',
      })
      const practiceSlotId = await ctx.db.insert('learnResponseSlots', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 5_000,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: planId,
          studyPlanRevisionId: planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: sessionId,
          sessionRevision: 4,
          sessionContentId: contentId,
          contentRevision: 5,
          contentInputDigest,
          generatorVersion,
        },
        stage: 'practice',
        slotKey: `practice:${sessionId}:1`,
        blockId: 'block:practice:1',
        promptDigest: await canonicalDigest(FADED_PRACTICE_P),
        promptRevision: 1,
        responseFormatVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        deliveryExposureId: practiceExposureId,
        revision: 2,
        status: 'accepted',
      })
      const practiceReceiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 4_000,
        learningVoidId: voidId,
        idempotencyKeyHash: await canonicalDigest(['practice-receipt', sessionId]),
        requestDigest: await canonicalDigest(['practice-submission', sessionId]),
        commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: practiceSlotId },
        result: { kind: 'rejected', reasonCode: 'unavailable' },
        expiresAt: NOW + 86_400_000,
      })
      const practiceSubmissionId = await ctx.db.insert('learnResponses', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 4_000,
        evidenceStatus: 'available',
        acceptedAt: NOW - 4_000,
        payloadDigest: await canonicalDigest('5 * 3 = 15 tulips'),
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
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
        currentEligibility: 'excluded',
        responseContractVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        disclosurePolicyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        receiptId: practiceReceiptId,
        scopeKind: 'v2',
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: await canonicalDigest(ASSESSMENT_CONTRACT),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: planId,
          studyPlanRevisionId: planRevisionId,
          planRevision: 1,
          planRecordRevision: 3,
          studySessionId: sessionId,
          sessionRevision: 4,
          sessionContentId: contentId,
          contentRevision: 5,
          contentInputDigest,
          generatorVersion,
        },
        responseSlotId: practiceSlotId,
      })
      await ctx.db.patch(practiceSlotId, { submissionId: practiceSubmissionId })
    }

    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      instrumentationEpoch: 'm2-tutor-auth-epoch.v1',
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: 'watermark:m2:v1',
      createdAt: NOW,
    })
    const catalog = (await ctx.db.get(catalogId))!
    const contractDigest = await canonicalDigest(ASSESSMENT_CONTRACT)

    const fpA = await normalizedInstructionalCaseFingerprints(WORKED_EXAMPLE_A, WORKED_EXAMPLE_A)
    const fpB = await normalizedInstructionalCaseFingerprints(DISTINCT_CASE_B, DISTINCT_CASE_B)
    const fpC = await normalizedInstructionalCaseFingerprints(DISTINCT_CASE_C, DISTINCT_CASE_C)

    const caseAId = await ctx.db.insert('learnAssessmentCases', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: caseKeyA,
      usageClass: 'unknown',
      scenarioFingerprint: fpA.scenarioFingerprint,
      solutionFingerprint: fpA.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: NOW,
    })
    const caseBId = await ctx.db.insert('learnAssessmentCases', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: caseKeyB,
      usageClass: 'unknown',
      scenarioFingerprint: fpB.scenarioFingerprint,
      solutionFingerprint: fpB.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: NOW,
    })
    const caseCId = await ctx.db.insert('learnAssessmentCases', {
      userId: OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: caseKeyC,
      usageClass: 'unknown',
      scenarioFingerprint: fpC.scenarioFingerprint,
      solutionFingerprint: fpC.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: NOW,
    })

    const allCases = await ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
      .take(64)
    const finalCorpusCases = allCases.map(row => ({ ...row, usageClass: 'instructional' as const }))
    const corpusDigest = await computeMeasurementCorpusDigest(catalog, finalCorpusCases)
    const harnessArtifactDigest = await measurementDigest({
      policy: MEASUREMENT_NOVELTY_VERSION,
      corpus: corpusDigest,
    })

    for (const [caseId, fp] of [[caseAId, fpA], [caseBId, fpB], [caseCId, fpC]] as const) {
      const valId = await ctx.db.insert('learnMeasurementValidations', {
        userId: OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 2,
        assessmentContractVersion: ASSESSMENT_CONTRACT.version,
        assessmentContractDigest: contractDigest,
        depth: 'working',
        subject: { kind: 'case', caseId },
        subjectRevision: 1,
        subjectDigest: await measurementDigest(fp),
        check: 'same_case_novelty',
        decision: 'pass',
        reasonCode: 'instructional_holdout_checked',
        validatorVersion: measurementItemAdapters.version,
        validatorModel: null,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
        harnessArtifactDigest,
        comparedCatalogRevision: 1,
        corpusDigest,
        coverageWatermark: 'watermark:m2:v1',
        evidenceStatus: 'available',
        createdAt: NOW,
      })
      await ctx.db.patch(caseId, { identityValidationId: valId, usageClass: 'instructional' })
    }

    return {
      voidId,
      blueprintRevisionId,
      objectiveId,
      sessionId,
      contentId,
      applicationBlockId,
      sourceId,
      caseKeyB,
      caseKeyC,
    }
  })

  return { t, owner, ids }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  flags.m2Enabled = true
  flags.hasEpochs = true
  flags.phaseDAdmission = true
  flags.phaseDCanvasAdmission = true
  flags.responses = true
  flags.scoring = true
  flags.delivery = true
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('M2 Exit Blockers 1 & 3 — Tutor hints atomically bind to assessment authority & prevent unassisted bypass', () => {
  test('Blocker 1 backend coordination: requestFreshIndependentProblem refuses to advance tutor cycle ahead of teaching_not_closed', async () => {
    const { owner, ids } = await seedPhaseDTutorSession({ formativeCommitted: false })

    // Disclose H1 during incomplete formative phase.
    const hint1 = await owner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: ids.sessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Start by identifying how many equal groups are described.',
      pinnedSourceSnapshotIds: [ids.sourceId],
      citedSourceSnapshotIds: [ids.sourceId],
    })
    expect(hint1.enabled && hint1.state.attemptCycle).toBe(1)

    // requestFreshIndependentProblem MUST reject with teaching_not_closed and NOT advance cycle 1 -> 2!
    await expect(owner.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: ids.sessionId,
      pinnedSourceSnapshotIds: [ids.sourceId],
    })).rejects.toThrow(/teaching_not_closed/i)

    const ctxAfter = await owner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: ids.sessionId,
    })
    expect(ctxAfter.enabled).toBe(true)
    if (!ctxAfter.enabled) return
    expect(ctxAfter.state.attemptCycle).toBe(1)
    expect(ctxAfter.assistedAttemptContaminated).toBe(true)
  })

  test('Blocker 3 exact attack sequence: open application -> H1 -> requestFreshIndependentProblem blocked -> submitting original opportunity is ALWAYS classified assisted (even after M2 rollback)', async () => {
    const { t, owner, ids } = await seedPhaseDTutorSession({ formativeCommitted: true })

    // 1. Open independent application B via real registered mutation.
    const opened = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'attack_open_opp1_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:attack:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(opened.status).toBe('opened')
    if (opened.status !== 'opened') return

    // 2. Disclose H1 via real tutor mutation while opp1 is open.
    vi.setSystemTime(NOW + 2_000)
    const hint1 = await owner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: ids.sessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Identify the number of trays and vials per tray before multiplying.',
      pinnedSourceSnapshotIds: [ids.sourceId],
      citedSourceSnapshotIds: [ids.sourceId],
    })
    expect(hint1.enabled && hint1.state.assistedAttemptContaminated).toBe(true)

    // 3. Assessment authority IMMEDIATELY reflects assisted state across prompt reads & canonical exposures.
    const promptAfterHint = await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      assessmentOpportunityId: opened.assessmentOpportunityId,
      flow: 'today',
    })
    expect(promptAfterHint.status).toBe('available')
    if (promptAfterHint.status === 'available') {
      expect(promptAfterHint.assistanceState).toBe('assisted')
    }

    // 4. Attacker attempts requestFreshIndependentProblem while opp1 is still open -> MUST REJECT (never silently resets contamination!).
    vi.setSystemTime(NOW + 3_000)
    await expect(owner.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: ids.sessionId,
      pinnedSourceSnapshotIds: [ids.sourceId],
    })).rejects.toThrow(/application_already_open/i)

    const tutorCtxAfterAttack = await owner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: ids.sessionId,
    })
    expect(tutorCtxAfterAttack.enabled).toBe(true)
    if (tutorCtxAfterAttack.enabled) {
      expect(tutorCtxAfterAttack.state.attemptCycle).toBe(1)
      expect(tutorCtxAfterAttack.assistedAttemptContaminated).toBe(true)
    }

    // 5. Even if M2 tutor is rolled back OFF before submission, submitting original opp1 MUST be classified as assisted (NEVER unassisted T0 mastery!).
    flags.m2Enabled = false
    vi.setSystemTime(NOW + 4_000)
    const receipt = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'attack_submit_opp1_01',
        response: {
          target: { assessmentOpportunityId: opened.assessmentOpportunityId },
          expectedRevision: opened.revision,
          payload: { kind: 'text', text: '7 trays times 9 vials gives 63 vials total.' },
          confidence: 5,
        },
      },
    })
    expect(receipt.kind).toBe('accepted')
    if (receipt.kind !== 'accepted') return

    const persistedResponse = await t.run(ctx => ctx.db.get(receipt.submissionId))
    expect(persistedResponse).not.toBeNull()
    expect(persistedResponse!.assistanceSnapshot.state).toBe('assisted')
    expect(persistedResponse!.assistanceSnapshot.state).not.toBe('unassisted')
    expect(persistedResponse!.assistanceSnapshot.substantiveHintUsedAt).toBe(NOW + 2_000)
  })

  test('Blocker 3 paired recovery: closing contaminated opp1 and opening a genuinely distinct replacement opportunity opp2 restores independent unassisted status across reload', async () => {
    const { t, owner, ids } = await seedPhaseDTutorSession({ formativeCommitted: true })

    // 1. Open opp1 (case B) and disclose H1 (contaminating opp1).
    const opp1 = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'recovery_open_opp1_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:recovery:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(opp1.status).toBe('opened')
    if (opp1.status !== 'opened') return

    vi.setSystemTime(NOW + 2_000)
    await owner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: ids.sessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Multiply tray count by vials per tray.',
      pinnedSourceSnapshotIds: [ids.sourceId],
      citedSourceSnapshotIds: [ids.sourceId],
    })

    // 2. Terminalize/cancel contaminated opp1 via real authority mutation.
    vi.setSystemTime(NOW + 4_000)
    const term = await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opp1.assessmentOpportunityId,
      expectedRevision: opp1.revision,
      disposition: 'cancelled',
      reasonCode: 'learner_requested_fresh_case',
      idempotencyKey: 'recovery_term_opp1_01',
      flow: 'today',
    })
    expect(term.status).toBe('terminalized')

    // 3. Now requestFreshIndependentProblem SUCCEEDS (cycle 1 -> 2, contamination cleared cleanly).
    vi.setSystemTime(NOW + 5_000)
    const fresh = await owner.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: ids.sessionId,
      pinnedSourceSnapshotIds: [ids.sourceId],
    })
    expect(fresh.enabled).toBe(true)
    if (!fresh.enabled) return
    expect(fresh.attemptCycle).toBe(2)
    expect(fresh.assistedAttemptContaminated).toBe(false)

    // 4. Replace session application block with genuinely distinct unexposed Case C and open opp2.
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.applicationBlockId, {
        content: DISTINCT_CASE_C,
        caseAlias: ids.caseKeyC,
      })
    })
    const currentSession = await t.run(ctx => ctx.db.get(ids.sessionId))
    vi.setSystemTime(NOW + 6_000)
    const opp2 = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'recovery_open_opp2_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: currentSession!.revision,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:recovery:2',
      candidateCaseRef: ids.caseKeyC,
      flow: 'today',
    })
    expect(opp2.status).toBe('opened')
    if (opp2.status !== 'opened') return
    expect(opp2.assessmentOpportunityId).not.toBe(opp1.assessmentOpportunityId)

    // 5. Simulate reload reads: opp2 prompt reports unassisted, tutor reports clean cycle 2.
    const reloadedPrompt = await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
      studySessionId: ids.sessionId,
      assessmentOpportunityId: opp2.assessmentOpportunityId,
      flow: 'today',
    })
    expect(reloadedPrompt.status).toBe('available')
    if (reloadedPrompt.status === 'available') {
      expect(reloadedPrompt.assistanceState).toBe('unassisted')
    }
    const reloadedTutor = await owner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: ids.sessionId,
    })
    expect(reloadedTutor.enabled && reloadedTutor.assistedAttemptContaminated).toBe(false)

    // 6. Submitting genuinely distinct replacement opp2 with zero hints yields assistanceSnapshot.state === 'unassisted'!
    vi.setSystemTime(NOW + 7_000)
    const receipt2 = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'recovery_submit_opp2_01',
        response: {
          target: { assessmentOpportunityId: opp2.assessmentOpportunityId },
          expectedRevision: opp2.revision,
          payload: { kind: 'text', text: '8 racks with 11 loaves each equals 88 loaves total.' },
          confidence: 5,
        },
      },
    })
    expect(receipt2.kind).toBe('accepted')
    if (receipt2.kind !== 'accepted') return

    const persistedOpp2 = await t.run(ctx => ctx.db.get(receipt2.submissionId))
    expect(persistedOpp2).not.toBeNull()
    expect(persistedOpp2!.assistanceSnapshot.state).toBe('unassisted')
    expect(persistedOpp2!.assistanceSnapshot.substantiveHintUsedAt).toBeNull()
    expect(persistedOpp2!.assistanceSnapshot.answerRevealedAt).toBeNull()
    expect(persistedOpp2!.validitySnapshot.masteryEligible).toBe(true)
  })

  test('PR #909 Fix 4: freshProblemEligible is false in recordTutorInteraction and getSessionTutorContext while an active independent application is open, and becomes true once closed', async () => {
    const { owner, ids } = await seedPhaseDTutorSession({ formativeCommitted: true })

    // 1. Open active independent application opp1.
    const opp1 = await owner.mutation(api.learnV2Mastery.openIndependentApplication, {
      version: LEARN_V2_OPEN_APPLICATION_VERSION,
      idempotencyKey: 'fix4_open_opp1_01',
      studySessionId: ids.sessionId,
      expectedSessionRevision: 4,
      expectedContentRevision: 5,
      teachingEpisodeId: 'ep:fix4:1',
      candidateCaseRef: ids.caseKeyB,
      flow: 'today',
    })
    expect(opp1.status).toBe('opened')
    if (opp1.status !== 'opened') return

    // 2. Disclose H1 while opp1 is open -> contaminated is true, but freshProblemEligible MUST be false (matches application_already_open guard).
    vi.setSystemTime(NOW + 2_000)
    const hint1 = await owner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: ids.sessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Multiply tray count by vials per tray.',
      pinnedSourceSnapshotIds: [ids.sourceId],
      citedSourceSnapshotIds: [ids.sourceId],
    })
    expect(hint1.enabled).toBe(true)
    if (!hint1.enabled) return
    expect(hint1.state.assistedAttemptContaminated).toBe(true)
    expect(hint1.state.freshProblemEligible).toBe(false)

    // Follow-up non-hint turn while opp1 is still open also reports freshProblemEligible === false.
    vi.setSystemTime(NOW + 2_500)
    const followUp = await owner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: ids.sessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Each tray holds the same number of vials.',
      pinnedSourceSnapshotIds: [ids.sourceId],
      citedSourceSnapshotIds: [ids.sourceId],
    })
    expect(followUp.enabled).toBe(true)
    if (!followUp.enabled) return
    expect(followUp.state.assistedAttemptContaminated).toBe(true)
    expect(followUp.state.freshProblemEligible).toBe(false)

    // 3. Registered getSessionTutorContext reports freshProblemEligible === false while opp1 is open.
    const ctxWhileOpen = await owner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: ids.sessionId,
    })
    expect(ctxWhileOpen.enabled).toBe(true)
    if (!ctxWhileOpen.enabled) return
    expect(ctxWhileOpen.assistedAttemptContaminated).toBe(true)
    expect(ctxWhileOpen.freshProblemEligible).toBe(false)
    expect(ctxWhileOpen.state.freshProblemEligible).toBe(false)

    // Server mutation guard still rejects with application_already_open.
    await expect(owner.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: ids.sessionId,
      pinnedSourceSnapshotIds: [ids.sourceId],
    })).rejects.toThrow(/application_already_open/i)

    // 4. Close/cancel opp1 -> getSessionTutorContext flips freshProblemEligible to true and requestFreshIndependentProblem succeeds!
    vi.setSystemTime(NOW + 4_000)
    const term = await owner.mutation(api.learnV2Mastery.terminalizeOpportunityAuthority, {
      assessmentOpportunityId: opp1.assessmentOpportunityId,
      expectedRevision: opp1.revision,
      disposition: 'cancelled',
      reasonCode: 'learner_requested_fresh_case',
      idempotencyKey: 'fix4_term_opp1_01',
      flow: 'today',
    })
    expect(term.status).toBe('terminalized')

    const ctxAfterClose = await owner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: ids.sessionId,
    })
    expect(ctxAfterClose.enabled).toBe(true)
    if (!ctxAfterClose.enabled) return
    expect(ctxAfterClose.assistedAttemptContaminated).toBe(true)
    expect(ctxAfterClose.freshProblemEligible).toBe(true)
    expect(ctxAfterClose.state.freshProblemEligible).toBe(true)

    const fresh = await owner.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: ids.sessionId,
      pinnedSourceSnapshotIds: [ids.sourceId],
    })
    expect(fresh.enabled).toBe(true)
    if (!fresh.enabled) return
    expect(fresh.attemptCycle).toBe(2)
    expect(fresh.freshProblemEligible).toBe(false)
    expect(fresh.state.freshProblemEligible).toBe(false)
  })
})
