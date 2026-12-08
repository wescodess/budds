/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { getDocumentSize, type GenericValidator } from 'convex/values'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { LEARN_V2_CONTRACT } from '../shared/learn-v2-contract'
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from '../shared/learn-v2-scheduling'
import { LEARN_V2_FORMATIVE_PRACTICE_VERSION } from '../shared/learn-v2-formative'
import { composeAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import {
  LEARN_V2_LEARNER_BRIEF_VERSION,
  buildLearnerBrief,
  sha256LearnDigest,
} from '../shared/learn-v2-learner-brief'
import {
  LEARN_TEACHING_BRIEF_COLLECTIONS,
  LEARN_TEACHING_BRIEF_STORAGE_LIMITS,
  LEARN_TEACHING_BRIEF_STORAGE_MANIFEST,
  learnTeachingBriefIndexName,
} from '../shared/learn-v2-teaching-storage-manifest'
import {
  assertLearnerBriefCurrent,
  computeLearnerBriefContentDigest,
  computeLearnerBriefExcerptDigest,
  computeLearnerBriefPreferenceDigest,
  deriveFrozenBriefSnapshotInput,
  freezeLearnerBriefForJob,
  invalidateLearnerBriefDependenciesBatch,
  isAnyPhaseDTeachingEnabled,
  isPhaseDTeachingEnabled,
  readLearnerBriefInputsForOwner,
  recordLearnerBriefSnapshot,
  resolvePhaseDTeachingGate,
} from './lib/learnV2LearnerBrief'
import {
  MAX_LEARN_SESSION_STATE_BYTES,
  insertLearnSession,
  patchLearnSession,
  promoteLearnSession,
  readLearnSessionFromOriginal,
} from './lib/learnV2SessionStates'
import { deleteAdaptiveThreadAuthorityBatch } from './learnAdaptiveCommands'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { APPROVED_LEARN_TEACHING_EPOCHS, LEARN_TEACHING_ADMISSION_CONTROLS } from './lib/learnV2TeachingEpochRegistry'

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|d3-owner', name: 'D3 Owner' }
const FOREIGN = { tokenIdentifier: 'https://auth.example.com|d3-foreign', name: 'D3 Foreign' }
const NOW = 1_800_000_000_000
const DIGEST_A = sha256LearnDigest('digest-a')
const DIGEST_B = sha256LearnDigest('digest-b')
const EPOCH_PIN = {
  version: 'learn-v2.teaching-execution.v1' as const,
  kind: 'treatment' as const,
  epochId: 'd3-secret-epoch-canary',
  digest: `sha256:${'e'.repeat(64)}`,
}

afterEach(() => {
  vi.unstubAllEnvs()
})

function hasAnyValidator(validator: GenericValidator): boolean {
  if (validator.kind === 'any') return true
  if (validator.kind === 'object') return Object.values(validator.fields).some(field => hasAnyValidator(field))
  if (validator.kind === 'union') return validator.members.some(member => hasAnyValidator(member))
  if (validator.kind === 'array') return hasAnyValidator(validator.element)
  if (validator.kind === 'record') return hasAnyValidator(validator.key) || hasAnyValidator(validator.value)
  return false
}

async function seedD3Graph(
  t: TestConvex<typeof schema>,
  userId: string,
  name: string,
  teachingExecutionRef?: typeof EPOCH_PIN,
) {
  return await t.run(async (ctx) => {
    const existingUser = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    const userRowId = existingUser?._id ?? await ctx.db.insert('users', { tokenIdentifier: userId, name })
    const folderId = await ctx.db.insert('folders', { userId, name: `${name} Folder`, documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: `${name} Void`,
      status: 'active',
      revision: 1,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: NOW,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Apply conservation of momentum',
      capability: 'Compute shared velocity in isolated collisions.',
      depth: 'working',
    })
    const retrievalObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 1,
      title: 'Relate impulse to momentum change',
      capability: 'State J = F * dt = dp.',
      depth: 'foundational',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
    })
    const studySessionId = await insertLearnSession(ctx, {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: NOW + 60_000,
      scheduledEndAt: NOW + 1_560_000,
      effectiveDurationMinutes: 25,
      workloadTreatment: 'standard',
      teachingPurpose: 'continuing_lesson',
      followUpReason: 'continuation',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: `https://source.example.org/${name}`,
      canonicalUrl: `https://source.example.org/${name}`,
      title: `${name} Source`,
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: NOW,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId,
      locator: `https://source.example.org/${name}#s1`,
      excerpt: 'Total momentum is conserved when net external force is zero.',
      rightsStatus: 'permitted',
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      revision: 1,
      status: 'published',
      contentVersion: 'learn-v2.session-content.v2',
      proseCoverageVersion: 'learn-v2.prose-coverage.v1',
      richContentVersion: 'learn.rich-content.v1',
      teachingAvailability: 't0_backed',
      assessmentEligibility: 'eligible_t0',
      surfaceManifestDigest: DIGEST_A,
      verifierRequestDigest: DIGEST_B,
      verificationReceipt: {
        version: 'learn-v2.prose-coverage.v1',
        verifierVersion: 'learn-v2.prose-coverage.v1',
        verifierModel: 'openrouter/verifier-model',
        verifierRequestDigest: DIGEST_B,
        verifierResponseId: 'verif-secret-id',
        verifiedAt: NOW,
        entailmentPairCount: 1,
        surfaceVerdictCount: 1,
        retrievalTargetVerified: false,
        remediationChangeVerified: false,
        receiptDigest: DIGEST_A,
      },
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      publishedAt: NOW,
    })
    const contentBlockId = await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 0,
      kind: 'faded_example',
      content: 'Public prompt text',
      surfaceId: 'surf_practice_guide',
      surfaceRole: 'practice_guide',
      surfacePath: 'surfaces.practice_guide',
      targetObjectiveId: primaryObjectiveId,
      caseRole: 'faded_practice_p',
      caseAlias: 'case_pucks_p',
      releaseBoundary: 'after_practice_response',
      provenanceTier: 'T0_accepted_evidence',
      richBodyJson: JSON.stringify({ canary: 'SECRET_GUIDE_BODY' }),
      canonicalTextDigest: DIGEST_A,
      bindingManifestJson: JSON.stringify({ ranges: [] }),
      fadedPracticeJson: JSON.stringify({ finalStepSummary: 'SECRET_FINAL_STEP' }),
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
    })
    const generationJobId = await ctx.db.insert('learnJobs', {
      userId,
      learningVoidId,
      blueprintRevisionId,
      studyPlanRevisionId,
      studySessionId,
      type: 'session_content_generation',
      status: 'queued',
      revision: 1,
      idempotencyKey: `job-key-${name}`,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const threadId = await ctx.db.insert('learningThreads', {
      userId,
      learningVoidId,
      authorityKind: 'v2_mission',
      originalNeed: 'Learn momentum conservation',
      outcome: 'Apply momentum conservation to collisions',
      outcomeProvenance: 'explicit',
      intent: 'master',
      availableTime: '25',
      sourceScope: { kind: 'folder', sourceId: String(folderId) },
      evidenceState: 'ready',
      lifecycle: 'active',
      revision: 1,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const preferenceId = await ctx.db.insert('learningThreadPreferences', {
      userId,
      threadId,
      key: 'representation',
      value: 'Prefer step-by-step diagrams',
      state: 'active',
      revision: 1,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const exposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: NOW,
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      studySessionId,
      purpose: 'practice',
      status: 'granted',
      projectionDigest: DIGEST_A,
      deliveryReceiptHash: DIGEST_B,
      serverTime: NOW,
      policyVersion: 'learn-v2.assessment-disclosure.v1',
      provenanceVersion: 'learn-v2.exposure.v1',
    })
    const slotId = await ctx.db.insert('learnResponseSlots', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: NOW,
      evidenceStatus: 'available',
      scopeKind: 'v2',
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: 'learn-v2.assessment.v1',
      assessmentContractDigest: DIGEST_A,
      depth: 'working',
      contextPins: {
        kind: 'session',
        studyPlanId,
        studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId,
        sessionRevision: 1,
        sessionContentId,
        contentRevision: 1,
        contentInputDigest: DIGEST_A,
        generatorVersion: 'learn-v2.session-generator.v2',
      },
      stage: 'practice',
      slotKey: 'practice-slot-1',
      blockId: 'surf_practice_prompt',
      promptDigest: DIGEST_A,
      promptRevision: 1,
      responseFormatVersion: 'learn-v2.response-format.v1',
      deliveryExposureId: exposureId,
      revision: 1,
      status: 'accepted',
      confidenceRequested: false,
      targetObjectiveId: primaryObjectiveId,
      targetRole: 'primary_objective',
      promptSurfaceRole: 'practice_prompt',
      guideSurfaceRole: 'practice_guide',
      guideDigest: DIGEST_B,
      guideRevision: 1,
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      formativePolicyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    })
    const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: NOW,
      learningVoidId,
      idempotencyKeyHash: DIGEST_A,
      requestDigest: DIGEST_B,
      commandVersion: 'learn-v2.responses.v1',
      result: { kind: 'rejected', reasonCode: 'unavailable' },
      expiresAt: NOW + 60_000,
    })
    const submissionId = await ctx.db.insert('learnResponses', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: NOW,
      evidenceStatus: 'available',
      scopeKind: 'v2',
      learningVoidId,
      blueprintRevisionId,
      objectiveId: primaryObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: 'learn-v2.assessment.v1',
      assessmentContractDigest: DIGEST_A,
      depth: 'working',
      contextPins: {
        kind: 'session',
        studyPlanId,
        studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId,
        sessionRevision: 1,
        sessionContentId,
        contentRevision: 1,
        contentInputDigest: DIGEST_A,
        generatorVersion: 'learn-v2.session-generator.v2',
      },
      responseSlotId: slotId,
      acceptedAt: NOW,
      payloadDigest: DIGEST_A,
      assistanceSnapshot: {
        policyVersion: 'learn-v2.assistance.session-wide.v1',
        state: 'unassisted',
        assistanceRevision: 0,
        substantiveHintUsedAt: null,
        answerRevealedAt: null,
        priorExposure: 'prospectively_unexposed',
        outsideHelp: 'not_reported',
        pasteObserved: false,
        focusLossObserved: false,
        instrumentationVersion: 'learn-v2.instrumentation.v1',
        instrumentationProvenance: 'client',
      },
      validitySnapshot: {
        policyVersion: 'learn-v2.assessment-validity.v1',
        status: 'valid',
        measurementEligible: false,
        masteryEligible: false,
        exclusionReasons: [],
      },
      bodyAvailability: 'available',
      currentEligibility: 'eligible',
      responseContractVersion: 'learn-v2.responses.v1',
      disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
      receiptId,
    })
    const responseBodyId = await ctx.db.insert('learnResponseBodies', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: NOW,
      learningVoidId,
      submissionId,
      payload: { kind: 'text', text: 'RAW_LEARNER_ANSWER_CANARY_NEVER_IN_BRIEF' },
      payloadBytes: 64,
      payloadDigest: DIGEST_A,
    })
    return {
      userRowId,
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      primaryObjectiveId,
      retrievalObjectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sourceIdentityId,
      sourceSnapshotId,
      sourceExcerptId,
      sessionContentId,
      contentBlockId,
      generationJobId,
      threadId,
      preferenceId,
      exposureId,
      slotId,
      submissionId,
      responseBodyId,
    }
  })
}

describe('Phase D3 default-off gates, epoch registry, and schema/manifest index integrity', () => {
  test('Phase D teaching stays strictly default-off with empty approved epochs', async () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      phaseEAdmission: false,
    })
    expect(isPhaseDTeachingEnabled('today')).toBe(false)
    expect(isPhaseDTeachingEnabled('canvas')).toBe(false)
    expect(isAnyPhaseDTeachingEnabled()).toBe(false)
    expect(resolvePhaseDTeachingGate('today')).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_teaching_disabled' })
    expect(resolvePhaseDTeachingGate('canvas')).toMatchObject({ status: 'unavailable', reasonCode: 'phase_d_teaching_disabled' })

    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'Gate')
    const result = await t.run(async ctx => await freezeLearnerBriefForJob(ctx, OWNER.tokenIdentifier, {
      flow: 'today',
      briefBuildInput: {
        asOfUtcMs: NOW,
        purpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workload: {
          treatment: 'standard',
          effectiveScheduledMinutes: 25,
          calibrationProof: { status: 'none', policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, reasonCode: 'standard' },
        },
        goal: {
          primaryObjective: {
            objectiveId: g.primaryObjectiveId,
            title: 'Apply conservation of momentum',
            capability: 'Compute shared velocity.',
            depth: 'working',
          },
        },
        prerequisites: [],
        observations: [],
        retrievalTarget: { status: 'not_applicable_no_prior_teaching' },
        allSourceSnapshotIds: [g.sourceSnapshotId],
      },
      snapshot: {
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        studySessionId: g.studySessionId,
        primaryObjectiveId: g.primaryObjectiveId,
        generationJobId: g.generationJobId,
        asOfUtcMs: NOW,
        purpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workload: 'standard',
        effectiveScheduledMinutes: 25,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        retrievalMarker: 'no_prior_target',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: 1,
        historyCoverageWatermark: 'wm-1',
        selectedPins: {
          sourceSnapshotPins: [],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        now: NOW,
      },
      executionPins: {
        sourceManifestDigest: DIGEST_A,
        primaryObjectiveDigest: DIGEST_A,
        retrievalObjectiveDigest: null,
        assessmentContractDigest: DIGEST_A,
        voidRevision: 1,
        blueprintRecordRevision: 1,
        planRecordRevision: 1,
        sessionRevision: 1,
        responseVersionPinsDigest: DIGEST_A,
        readinessProofDigest: DIGEST_A,
        calibrationProofDigest: DIGEST_A,
        preferenceRevisionDigest: DIGEST_A,
        catalogRevision: 1,
        historyCoverageWatermark: 'wm-1',
        treatmentEpochDigest: null,
        generatorVersion: 'gen.v2',
        schemaVersion: 'learn-v2.session-content.v2',
        promptVersion: 'prompt.v2',
        verifierVersion: 'learn-v2.prose-coverage.v1',
        providerModel: 'openrouter/model-a',
      },
    }))
    expect(result).toEqual({
      status: 'unavailable',
      policyVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
      reasonCode: 'phase_d_teaching_disabled',
    })
    const snapshotCount = await t.run(async ctx => (await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(8)).length)
    expect(snapshotCount).toBe(0)
  })

  test('schema, storage manifest, and LEARN_V2_CONTRACT agree with zero v.any() and every index executes over seeded rows', async () => {
    expect(LEARN_TEACHING_BRIEF_STORAGE_LIMITS.cleanupBatchSize).toBe(8)
    for (const entry of LEARN_TEACHING_BRIEF_STORAGE_MANIFEST) {
      const tableDef = schema.tables[entry.table]
      expect(tableDef).toBeDefined()
      expect(hasAnyValidator(tableDef.validator)).toBe(false)
      const contractTable = LEARN_V2_CONTRACT.persistence.tables.find(item => item.name === entry.table)
      expect(contractTable).toBeDefined()
      for (const fields of entry.indexes) {
        const indexName = learnTeachingBriefIndexName(entry.table, fields)
        expect(indexName.length).toBeLessThanOrEqual(64)
        expect(contractTable?.indexes.some(idx => idx.name === indexName)).toBe(true)
      }
    }

    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'Indexes')
    const { briefSnapshotId } = await t.run(async ctx => await recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      generationJobId: g.generationJobId,
      sessionContentId: g.sessionContentId,
      asOfUtcMs: NOW,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      originatingThreadId: g.threadId,
      originatingThreadRevision: 1,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: {
        sourceSnapshotPins: [{
          sourceSnapshotId: g.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          excerptId: g.sourceExcerptId,
          excerptDigest: DIGEST_A,
        }],
        observationSubmissionIds: [g.submissionId],
        priorContentPins: [{
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          contentDigest: DIGEST_A,
        }],
        preferencePins: [{
          preferenceId: g.preferenceId,
          key: 'representation',
          revision: 1,
          valueDigest: DIGEST_A,
        }],
        omissions: [],
      },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_B,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }))

    // Execute every registered index over live seeded rows
    await t.run(async (ctx) => {
      expect((await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', g.learningVoidId)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId_and_studySessionId', q => q.eq('userId', OWNER.tokenIdentifier).eq('studySessionId', g.studySessionId)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId_and_generationJobId', q => q.eq('userId', OWNER.tokenIdentifier).eq('generationJobId', g.generationJobId)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId_and_sessionContentId', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', g.sessionContentId)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId_and_briefDigest', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefDigest', DIGEST_B)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId_and_status', q => q.eq('userId', OWNER.tokenIdentifier).eq('status', 'frozen')).take(8))).toHaveLength(1)

      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('briefSnapshotId', briefSnapshotId)).take(16))).toHaveLength(6)
      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('sourceSnapshotId', g.sourceSnapshotId).eq('invalidatedAt', undefined)).take(8))).toHaveLength(2)
      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('sourceExcerptId', g.sourceExcerptId).eq('invalidatedAt', undefined)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_submissionId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', g.submissionId).eq('invalidatedAt', undefined)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_sessionContentId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', g.sessionContentId).eq('invalidatedAt', undefined)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_threadId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', g.threadId).eq('invalidatedAt', undefined)).take(8))).toHaveLength(1)
      expect((await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId_and_preferenceId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('preferenceId', g.preferenceId).eq('invalidatedAt', undefined)).take(8))).toHaveLength(1)

      // Stored Brief snapshot contains zero raw learner answers
      const saved = await ctx.db.get(briefSnapshotId)
      expect(JSON.stringify(saved)).not.toContain('RAW_LEARNER_ANSWER_CANARY_NEVER_IN_BRIEF')
    })
  })
})

describe('Phase D3 symmetric epoch pins, bounded reads, freshness, and reverse invalidation', () => {
  test('enforces symmetric teachingEpochPin matching and rejects cross-owner writes', async () => {
    const t = convexTest(schema, modules)
    const baseline = await seedD3Graph(t, OWNER.tokenIdentifier, 'Baseline')
    const treatment = await seedD3Graph(t, OWNER.tokenIdentifier, 'Treatment', EPOCH_PIN)
    await seedD3Graph(t, FOREIGN.tokenIdentifier, 'Foreign')

    const makeSnapshotInput = (g: typeof baseline, userId: string, teachingEpochPin?: typeof EPOCH_PIN) => ({
      userId,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      generationJobId: g.generationJobId,
      asOfUtcMs: NOW,
      purpose: 'first_lesson' as const,
      followUpReason: 'initial_sequence' as const,
      workload: 'standard' as const,
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching' as const,
      retrievalMarker: 'no_prior_target' as const,
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: { sourceSnapshotPins: [], observationSubmissionIds: [], priorContentPins: [], preferencePins: [], omissions: [] },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_A,
      executionInputDigest: DIGEST_A,
      teachingEpochPin,
      now: NOW,
    })

    // Pin present on baseline parent -> rejected
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, makeSnapshotInput(baseline, OWNER.tokenIdentifier, EPOCH_PIN))))
      .rejects.toThrow(/symmetric teachingEpochPin/)

    // Pin absent on treatment parent -> rejected
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, makeSnapshotInput(treatment, OWNER.tokenIdentifier, undefined))))
      .rejects.toThrow(/symmetric teachingEpochPin/)

    // Pin digest mismatch -> rejected
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, makeSnapshotInput(treatment, OWNER.tokenIdentifier, { ...EPOCH_PIN, epochId: 'wrong-epoch' }))))
      .rejects.toThrow(/does not match parent teachingExecutionRef/)

    // Cross-owner -> rejected
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, makeSnapshotInput(baseline, FOREIGN.tokenIdentifier))))
      .rejects.toThrow(/not owned/)

    // Symmetric matching treatment pin -> accepted
    const ok = await t.run(ctx => recordLearnerBriefSnapshot(ctx, makeSnapshotInput(treatment, OWNER.tokenIdentifier, EPOCH_PIN)))
    expect(ok.briefSnapshotId).toBeDefined()
  })

  test('bounded owner read, freshness checks, and reverse invalidation on source, response, content, and thread purges', async () => {
    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'Invalidation')

    // Bounded owner read
    const inputs = await t.run(ctx => readLearnerBriefInputsForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      originatingThreadId: g.threadId,
    }))
    expect(inputs.acceptedSources).toHaveLength(1)
    expect(inputs.activePreferences).toHaveLength(1)
    expect(inputs.priorContents).toHaveLength(1)
    expect(inputs.sourcesOverflow).toBe(false)

    // Record Brief with all 6 dependency kinds using exact canonical digests
    const [excerptRow, contentRow, prefRow] = await t.run(async ctx => [
      (await ctx.db.get(g.sourceExcerptId))!,
      (await ctx.db.get(g.sessionContentId))!,
      (await ctx.db.get(g.preferenceId))!,
    ] as const)
    const excerptDigest = computeLearnerBriefExcerptDigest(excerptRow)
    const contentDigest = computeLearnerBriefContentDigest(contentRow)
    const preferenceDigest = computeLearnerBriefPreferenceDigest(prefRow)

    const { briefSnapshotId } = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      generationJobId: g.generationJobId,
      sessionContentId: g.sessionContentId,
      asOfUtcMs: NOW,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      originatingThreadId: g.threadId,
      originatingThreadRevision: 1,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: {
        sourceSnapshotPins: [{
          sourceSnapshotId: g.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          excerptId: g.sourceExcerptId,
          excerptDigest,
        }],
        observationSubmissionIds: [g.submissionId],
        priorContentPins: [{
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          contentDigest,
        }],
        preferencePins: [{
          preferenceId: g.preferenceId,
          key: 'representation',
          revision: 1,
          valueDigest: preferenceDigest,
        }],
        omissions: [],
      },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_B,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }))

    // Freshness is initially current
    const fresh = await t.run(ctx => assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, briefSnapshotId, {
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
    }))
    expect(fresh.status).toBe('current')

    // Purging source evidence invalidates source dependencies, parent snapshot, and blocks unstarted generation job!
    let pending = true
    for (let step = 0; step < 10 && pending; step++) {
      const res = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: g.sourceIdentityId,
      })
      pending = res.pending
    }
    const [afterSnapshot, afterJob, staleCheck] = await t.run(async ctx => [
      await ctx.db.get(briefSnapshotId),
      await ctx.db.get(g.generationJobId),
      await assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, briefSnapshotId, { catalogRevision: 1, historyCoverageWatermark: 'wm-1' }),
    ] as const)
    expect(afterSnapshot?.status).toBe('invalidated')
    expect(afterSnapshot?.invalidationReason).toBe('source_dependency_purged')
    expect(afterJob?.status).toBe('blocked')
    expect(afterJob?.terminalReason).toBe('stale_brief_input')
    expect(staleCheck.status).toBe('stale')

    // Purging content copies redacts v2 verificationReceipt, surfaceManifestDigest, and block richBodyJson/bindingManifestJson/fadedPracticeJson
    await t.mutation(internal.learnV2Retention.purgeContentCopies, {
      userId: OWNER.tokenIdentifier,
      sessionContentId: g.sessionContentId,
    })
    await t.mutation(internal.learnV2Retention.purgeContentCopies, {
      userId: OWNER.tokenIdentifier,
      sessionContentId: g.sessionContentId,
    })
    const [purgedContent, purgedBlock] = await t.run(async ctx => [
      await ctx.db.get(g.sessionContentId),
      await ctx.db.get(g.contentBlockId),
    ] as const)
    expect(purgedContent?.verificationReceipt).toBeUndefined()
    expect(purgedContent?.surfaceManifestDigest).toBeUndefined()
    expect(purgedContent?.verifierRequestDigest).toBeUndefined()
    expect(purgedBlock?.richBodyJson).toBeUndefined()
    expect(purgedBlock?.bindingManifestJson).toBeUndefined()
    expect(purgedBlock?.fadedPracticeJson).toBeUndefined()

    // Purging response copies invalidates response dependency
    await t.mutation(internal.learnV2Retention.purgeResponseCopies, {
      userId: OWNER.tokenIdentifier,
      submissionId: g.submissionId,
    })
    const responseDep = await t.run(ctx => ctx.db.query('learnLearnerBriefDependencies')
      .withIndex('by_userId_and_submissionId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', g.submissionId))
      .first())
    expect(responseDep?.invalidatedAt).toBeDefined()
    expect(responseDep?.invalidationReason).toBe('response_dependency_purged')

    // Adaptive thread deletion invalidates thread & preference dependencies in batches of 8
    const delJobId = await t.run(ctx => ctx.db.insert('learnAdaptiveThreadDeletionJobs', {
      userId: OWNER.tokenIdentifier,
      threadId: g.threadId,
      phase: 'children',
      status: 'running',
      attempts: 1,
      createdAt: NOW,
      updatedAt: NOW,
    }))
    await t.run(async (ctx) => {
      const job = (await ctx.db.get(delJobId))!
      const batch1 = await deleteAdaptiveThreadAuthorityBatch(ctx, job)
      expect(batch1.phase).toBe('brief_dependencies')
    })
    const threadDep = await t.run(ctx => ctx.db.query('learnLearnerBriefDependencies')
      .withIndex('by_userId_and_threadId_and_invalidatedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', g.threadId))
      .first())
    expect(threadDep?.invalidatedAt).toBeDefined()
    expect(threadDep?.invalidationReason).toBe('thread_dependency_deleted')
  })

  test('reverse invalidation respects batch size of 8 when more than 8 dependencies exist', async () => {
    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'Batch8')
    const snapshotIds = []
    for (let i = 0; i < 10; i++) {
      const { briefSnapshotId } = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        studySessionId: g.studySessionId,
        primaryObjectiveId: g.primaryObjectiveId,
        asOfUtcMs: NOW + i,
        purpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workload: 'standard',
        effectiveScheduledMinutes: 25,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        retrievalMarker: 'no_prior_target',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: 1,
        historyCoverageWatermark: 'wm-1',
        selectedPins: {
          sourceSnapshotPins: [{
            sourceSnapshotId: g.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: g.sourceExcerptId,
            excerptDigest: DIGEST_A,
          }],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        commandIntentDigest: DIGEST_A,
        briefDigest: sha256LearnDigest(`brief-${i}`),
        executionInputDigest: DIGEST_A,
        now: NOW + i,
      }))
      snapshotIds.push(briefSnapshotId)
    }

    // 10 snapshots * 2 source deps each = 20 rows on by_userId_and_sourceSnapshotId_and_invalidatedAt
    // Batch 1 invalidates 8, batch 2 invalidates 8, batch 3 invalidates 4, batch 4 returns false!
    const batches: boolean[] = []
    for (let b = 0; b < 5; b++) {
      batches.push(await t.run(ctx => invalidateLearnerBriefDependenciesBatch(
        ctx,
        OWNER.tokenIdentifier,
        { kind: 'source_snapshot', id: g.sourceSnapshotId },
        'source_dependency_purged',
      )))
    }
    expect(batches).toEqual([true, true, true, false, false])

    for (const id of snapshotIds) {
      const snap = await t.run(ctx => ctx.db.get(id))
      expect(snap?.status).toBe('invalidated')
    }
  })
})

describe('Phase D3 compact session state forwarding, export gating, Void deletion, and account deletion', () => {
  test('compact learnSessionStates forwards all D3 studySessionFields within 2048-byte ceiling even in worst-case fully populated session (P0-2)', async () => {
    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'CompactState', EPOCH_PIN)
    const { briefSnapshotId } = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      asOfUtcMs: NOW,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: { sourceSnapshotPins: [], observationSubmissionIds: [], priorContentPins: [], preferencePins: [], omissions: [] },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_A,
      executionInputDigest: DIGEST_A,
      teachingEpochPin: EPOCH_PIN,
      now: NOW,
    }))

    // Populate EVERY optional field simultaneously on studySessions & verify compact learnSessionStates stays <= 2048 bytes (with 128-byte guard margin)
    const { projected, compactBytes } = await t.run(async (ctx) => {
      const readinessSnapshotId = await ctx.db.insert('learnReadinessSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        blueprintRecordRevision: 1,
        studyPlanRevisionId: g.studyPlanRevisionId,
        studySessionId: g.studySessionId,
        primaryObjectiveId: g.primaryObjectiveId,
        sessionContentId: g.sessionContentId,
        contentRevision: 1,
        version: 'learn-v2.readiness-snapshot.v1',
        predicateVersion: 'learn-v2.prerequisite-readiness.v1',
        graphDigest: DIGEST_A,
        observedAncestors: [],
        sourceSnapshotIds: [],
        evidenceStatus: 'available',
        admittedAt: NOW,
        createdAt: NOW,
      })
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.primaryObjectiveId,
        studySessionId: g.studySessionId,
        attemptedAt: NOW - 10_000,
        idempotencyKey: 'worst-case-basis-attempt',
      })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: NOW,
        caseKey: 'worst-case-case',
        scenarioFingerprint: DIGEST_A,
        solutionFingerprint: DIGEST_B,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const assessmentOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: NOW,
        scopeKind: 'v2',
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.primaryObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment-contract.v1',
        assessmentContractDigest: DIGEST_A,
        depth: 'working',
        evidenceStatus: 'available',
        delayedCheckId: 'worst-case-check',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest: DIGEST_A,
          rubricVersion: 'learn-v2.rubric.v1',
          rubricDigest: DIGEST_B,
          supportManifestDigest: DIGEST_A,
        },
        scoringBinding: {
          kind: 'deterministic',
          engineVersion: 'learn-v2.det.v1',
          thresholdVersion: 'learn-v2.threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1',
        },
        phase: 'scored_pass',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
        operationalEligibility: 'eligible',
        contextPins: {
          kind: 'session',
          studyPlanId: g.studyPlanId,
          studyPlanRevisionId: g.studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: g.studySessionId,
          sessionRevision: 1,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          contentInputDigest: DIGEST_A,
          generatorVersion: 'learn-v2.generator.v2',
        },
        openAt: NOW,
        closeAt: NOW + 3_600_000,
        checkSequence: 1,
        originalSlot: true,
      })
      const workPlanPinId = await ctx.db.insert('learnPlanWorkPins', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        studyPlanId: g.studyPlanId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId: g.studySessionId,
        fixed: true,
      })

      await patchLearnSession(ctx, g.studySessionId, {
        workPlanPinId,
        carriedPlanRevisionId: g.studyPlanRevisionId,
        canvasColdCheckId: assessmentOpportunityId,
        assessmentOpportunityId,
        assessmentPurpose: 'independent_application',
        scheduledEndAt: NOW + 1_800_000,
        missedAt: NOW + 3_600_000,
        startedSessionContentId: g.sessionContentId,
        startedSessionContentRevision: 1,
        substantiveHintUsedAt: NOW + 1_000,
        answerRevealedAt: NOW + 2_000,
        assistanceRevision: 2,
        placementKind: 'retained_review',
        offsetMinutes: 30,
        placementId: 'placement_id_20chars',
        timezone: 'America/New_York',
        schedulingPriority: 'high',
        schedulerVersion: 'learn-v2.scheduler.v2',
        auditReasonCode: 'calibration_workload_v2',
        effectiveDurationMinutes: 25,
        originalEstimatedMinutes: 30,
        workloadTreatment: 'standard',
        workloadProofAttemptId: basisAttemptId,
        workloadExpiresAt: NOW + 86_400_000,
        readinessSnapshotId,
        teachingPurpose: 'remediation',
        followUpReason: 'scored_remediation',
        basisAttemptId,
        activeBriefSnapshotId: briefSnapshotId,
        formativeStageState: {
          stage: 'independent_application',
          sealed: true,
          retrieval: 'released',
          prediction: 'released',
          practice: 'released',
          teachBack: 'seal_wait',
        },
      })
      const raw = (await ctx.db.get(g.studySessionId))!
      await promoteLearnSession(ctx, raw)
      const stateRow = await ctx.db.query('learnSessionStates')
        .withIndex('by_sessionId', q => q.eq('sessionId', g.studySessionId))
        .unique()
      expect(stateRow).not.toBeNull()
      const { _id: _stateId, _creationTime: _stateTime, ...definedFields } = stateRow!
      const bytes = getDocumentSize(definedFields)
      const promotedRaw = (await ctx.db.get(g.studySessionId))!
      return {
        projected: await readLearnSessionFromOriginal(ctx, promotedRaw),
        compactBytes: bytes,
      }
    })

    expect(compactBytes + 128).toBeLessThanOrEqual(MAX_LEARN_SESSION_STATE_BYTES)
    expect(projected?.teachingPurpose).toBe('remediation')
    expect(projected?.followUpReason).toBe('scored_remediation')
    expect(projected?.activeBriefSnapshotId).toBe(briefSnapshotId)
    expect(projected?.formativeStageState?.stage).toBe('independent_application')
    expect(projected?.formativeStageState?.sealed).toBe(true)
    expect(projected?.formativeStageState?.retrieval).toBe('released')
    expect(projected?.formativeStageState?.teachBack).toBe('seal_wait')
  })

  test('P1-4: validates Brief storage scope, source deduplication, basisSubmissionId tracking, 144-dep ceiling, and freshness drift detection', async () => {
    expect(LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief).toBe(144)
    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'BriefHardening')
    const otherVoid = await seedD3Graph(t, OWNER.tokenIdentifier, 'OtherVoid')

    const [excerptRow, contentRow, prefRow] = await t.run(async ctx => [
      (await ctx.db.get(g.sourceExcerptId))!,
      (await ctx.db.get(g.sessionContentId))!,
      (await ctx.db.get(g.preferenceId))!,
    ] as const)
    const excerptDigest = computeLearnerBriefExcerptDigest(excerptRow)
    const contentDigest = computeLearnerBriefContentDigest(contentRow)
    const preferenceDigest = computeLearnerBriefPreferenceDigest(prefRow)

    // Reject preferencePins when originatingThreadId is omitted
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      asOfUtcMs: NOW,
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: {
        sourceSnapshotPins: [],
        observationSubmissionIds: [],
        priorContentPins: [],
        preferencePins: [{ preferenceId: g.preferenceId, key: 'representation', revision: 1, valueDigest: preferenceDigest }],
        omissions: [],
      },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_A,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }))).rejects.toThrow(/originatingThreadId/)

    // Reject cross-Void response and cross-Void prior sessionContent dependencies
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      asOfUtcMs: NOW,
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: {
        sourceSnapshotPins: [],
        observationSubmissionIds: [otherVoid.submissionId],
        priorContentPins: [],
        preferencePins: [],
        omissions: [],
      },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_A,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }))).rejects.toThrow(/scoped Learning Void/)

    // Deduplicates duplicate source_snapshot pins AND tracks basisSubmissionId in reverse dependencies
    const recorded = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      asOfUtcMs: NOW,
      purpose: 'remediation',
      followUpReason: 'scored_remediation',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      basisSubmissionId: g.submissionId,
      staleContext: false,
      measurementContextWithheld: false,
      originatingThreadId: g.threadId,
      originatingThreadRevision: 1,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: {
        sourceSnapshotPins: [
          { sourceSnapshotId: g.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, excerptId: g.sourceExcerptId, excerptDigest },
          { sourceSnapshotId: g.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, excerptId: g.sourceExcerptId, excerptDigest },
        ],
        observationSubmissionIds: [], // basisSubmissionId alone must still create a response dependency!
        priorContentPins: [{ sessionContentId: g.sessionContentId, contentRevision: 1, contentDigest }],
        preferencePins: [{ preferenceId: g.preferenceId, key: 'representation', revision: 1, valueDigest: preferenceDigest }],
        omissions: [],
      },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_B,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }))
    // 1 source_snapshot + 1 source_excerpt + 1 basisSubmissionId response + 1 session_content + 1 thread + 1 preference = 6
    expect(recorded.dependencyCount).toBe(6)

    // Current before mutations
    const initialFresh = await t.run(ctx => assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, recorded.briefSnapshotId, {
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
    }))
    expect(initialFresh.status).toBe('current')

    // Thread revision change + preference value mutation + tombstoned source identity all trigger stale detection
    await t.run(async (ctx) => {
      await ctx.db.patch(g.threadId, { revision: 2 })
      await ctx.db.patch(g.preferenceId, { value: 'Updated preference text' })
      await ctx.db.patch(g.sourceIdentityId, { tombstonedAt: NOW + 10 })
    })
    const drifted = await t.run(ctx => assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, recorded.briefSnapshotId, {
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
    }))
    expect(drifted.status).toBe('stale')
    expect(drifted.reasonCodes).toEqual(expect.arrayContaining([
      'source_dependency_purged',
      'thread_dependency_deleted',
      'preference_dependency_changed',
    ]))

    // readLearnerBriefInputsForOwner also omits tombstoned sources via retainedSourceExcerpt
    const ownerInputs = await t.run(ctx => readLearnerBriefInputsForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
    }))
    expect(ownerInputs.acceptedSources).toHaveLength(0)

    // Archived Learning Void marks authority_changed
    await t.run(ctx => ctx.db.patch(g.learningVoidId, { status: 'archived' }))
    const archivedCheck = await t.run(ctx => assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, recorded.briefSnapshotId, {
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
    }))
    expect(archivedCheck.status).toBe('stale')
    expect(archivedCheck.reasonCodes).toContain('authority_changed')
  })

  test('P1-3 & P3-2: enforces generationJob/exposure scoping, supersedes prior frozen Brief, and validates readLearnerBriefInputsForOwner activity scoping', async () => {
    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'R2BriefIntegrity')
    const otherVoid = await seedD3Graph(t, OWNER.tokenIdentifier, 'R2OtherVoid')

    const {
      otherSessionJobId,
      wrongBlueprintJobId,
      validActivityId,
      otherThreadActivityId,
      deniedExposureId,
      unknownExposureId,
      possibleExposureId,
      coldMeasurementExposureId,
      calibrationExposureId,
      exportExposureId,
      wrongVoidExposureId,
      wrongObjectiveExposureId,
      validExposureId,
      validPracticeExposureId,
      proofAttemptId,
    } = await t.run(async (ctx) => {
      const secondSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: g.studyPlanRevisionId,
        primaryObjectiveId: g.primaryObjectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: NOW + 10_000,
      })
      const otherSessionJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        studySessionId: secondSessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'r2-other-session-job',
      })
      const wrongBlueprintJobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: otherVoid.blueprintRevisionId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        studySessionId: g.studySessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'r2-wrong-blueprint-job',
      })
      const insertActivity = async (threadId: typeof g.threadId, activityId: string) => {
        const composed = await composeAdaptiveActivityPlan({
          activityId,
          threadId: String(threadId),
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'non_factual',
          intent: 'understand',
          objectiveId: null,
          purpose: 'Check prior understanding.',
          reasonCode: 'standalone_diagnostic',
          primitiveSequence: [{ type: 'diagnostic_prompt', action: 'submit_response', props: { prompt: 'Summarize momentum.', responseFormat: 'short_text', assistance: 'none' } }],
          requiredAction: { kind: 'submit_response', label: 'Save response' },
          evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'learner_response', responseFormat: 'short_text', passingScorePercent: null },
          accessibilityMetadata: { heading: 'Starting point', instructions: 'Write a short summary.', focusTargetTestId: 'learn-primitive-diagnostic-prompt', liveRegionMode: 'polite' },
          pins: { learningVoidId: null, blueprintRevisionId: null, objectiveId: null, sessionContentId: null },
          evidenceReferences: [],
          generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
          decisionInputs: {
            intentRevision: 1,
            routerVersion: 'learn-adaptive.router.v1',
            availableTime: '15',
            sourceState: 'none',
            sourceInputs: [],
            priorActivityId: null,
            priorAttemptId: null,
            priorOutcome: null,
            assistance: 'none',
            confidence: null,
          },
        })
        return await ctx.db.insert('learningThreadActivities', {
          userId: OWNER.tokenIdentifier,
          threadId,
          activityId,
          boundaryOrdinal: 1,
          planRevision: 1,
          activityClass: 'non_factual',
          status: 'eligible',
          planVersion: composed.planVersion,
          replayVersion: composed.replayVersion,
          contractVersion: composed.contractVersion,
          rendererVersion: composed.rendererVersion,
          validationVersion: composed.validationVersion,
          sequenceValidationVersion: composed.sequenceValidationVersion,
          fallbackVersion: composed.fallbackVersion,
          intent: composed.intent,
          objectiveId: null,
          purpose: composed.purpose,
          reasonCode: composed.reasonCode,
          primitivePlan: composed.primitivePlan,
          requiredAction: composed.requiredAction,
          evaluationContract: composed.evaluationContract,
          fallback: composed.fallback,
          accessibilityMetadata: composed.accessibilityMetadata,
          learningVoidId: null,
          blueprintRevisionId: null,
          sessionContentId: null,
          evidenceReferences: [],
          generationInputs: composed.generationInputs,
          decisionInputs: composed.decisionInputs,
          replacesActivityId: null,
          canonicalInputSnapshot: composed.canonicalInputSnapshot,
          inputDigest: composed.inputDigest,
          createdAt: NOW,
          updatedAt: NOW,
        })
      }
      const validActivityId = await insertActivity(g.threadId, 'act-valid-1')
      const otherThreadActivityId = await insertActivity(otherVoid.threadId, 'act-other-1')
      const baseExposure = {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1' as const,
        createdAt: NOW,
        learningVoidId: g.learningVoidId,
        objectiveId: g.retrievalObjectiveId,
        purpose: 'teaching' as const,
        status: 'acknowledged' as const,
        projectionDigest: DIGEST_A,
        deliveryReceiptHash: DIGEST_B,
        serverTime: NOW,
        policyVersion: 'learn-v2.teaching-delivery.v1',
        provenanceVersion: 'learn-v2.provenance.v1',
      }
      const deniedExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, status: 'requested_denied' })
      const unknownExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, status: 'unknown' })
      const possibleExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, status: 'possible' })
      const coldMeasurementExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, purpose: 'cold_measurement' })
      const calibrationExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, purpose: 'calibration' })
      const exportExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, policyVersion: 'learn-v2.personal-export.v1' })
      const wrongVoidExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, learningVoidId: otherVoid.learningVoidId })
      const wrongObjectiveExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, objectiveId: g.primaryObjectiveId })
      const validExposureId = await ctx.db.insert('learnAssessmentExposures', baseExposure)
      const validPracticeExposureId = await ctx.db.insert('learnAssessmentExposures', { ...baseExposure, purpose: 'practice', status: 'known' })
      const proofAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.primaryObjectiveId,
        studySessionId: g.studySessionId,
        attemptedAt: NOW - 20_000,
        idempotencyKey: 'stage-b-expired-proof-attempt',
      })
      return {
        otherSessionJobId,
        wrongBlueprintJobId,
        validActivityId,
        otherThreadActivityId,
        deniedExposureId,
        unknownExposureId,
        possibleExposureId,
        coldMeasurementExposureId,
        calibrationExposureId,
        exportExposureId,
        wrongVoidExposureId,
        wrongObjectiveExposureId,
        validExposureId,
        validPracticeExposureId,
        proofAttemptId,
      }
    })

    const baseRecordArgs = {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      asOfUtcMs: NOW,
      purpose: 'first_lesson' as const,
      followUpReason: 'initial_sequence' as const,
      workload: 'standard' as const,
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching' as const,
      retrievalMarker: 'no_prior_target' as const,
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-r2',
      selectedPins: { sourceSnapshotPins: [], observationSubmissionIds: [], priorContentPins: [], preferencePins: [], omissions: [] },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_A,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }

    // Cross-session and wrong-blueprint generationJobId are rejected
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, { ...baseRecordArgs, generationJobId: otherSessionJobId })))
      .rejects.toThrow(/generation job does not belong to the scoped study session/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, { ...baseRecordArgs, generationJobId: wrongBlueprintJobId })))
      .rejects.toThrow(/generation job does not belong to the scoped study session/)

    // Stage B P1-2: retrievalStatus <-> pin consistency
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      retrievalStatus: 'selected',
      retrievalMarker: undefined,
      retrievalObjectiveId: g.retrievalObjectiveId,
    }))).rejects.toThrow(/requires both retrievalObjectiveId and retrievalPriorExposureId/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      retrievalStatus: 'selected',
      retrievalMarker: undefined,
      retrievalPriorExposureId: validExposureId,
    }))).rejects.toThrow(/requires both retrievalObjectiveId and retrievalPriorExposureId/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalObjectiveId: g.retrievalObjectiveId,
    }))).rejects.toThrow(/cannot pin retrievalObjectiveId/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      retrievalStatus: 'retrieval_target_unknown',
      retrievalMarker: undefined,
      retrievalObjectiveId: g.retrievalObjectiveId,
    }))).rejects.toThrow(/cannot pin retrievalObjectiveId/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      retrievalStatus: 'retrieval_evidence_unavailable',
      retrievalMarker: undefined,
      retrievalObjectiveId: g.retrievalObjectiveId,
      retrievalPriorExposureId: validExposureId,
    }))).rejects.toThrow(/cannot pin retrievalPriorExposureId/)

    // Invalid retrievalPriorExposureId purpose/status/scope combinations are rejected
    const selectedBase = {
      ...baseRecordArgs,
      retrievalStatus: 'selected' as const,
      retrievalMarker: undefined,
      retrievalObjectiveId: g.retrievalObjectiveId,
    }
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: wrongVoidExposureId,
    }))).rejects.toThrow(/does not belong to the scoped Learning Void/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: wrongObjectiveExposureId,
    }))).rejects.toThrow(/does not match retrievalObjectiveId/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: exportExposureId,
    }))).rejects.toThrow(/personal export exposure/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: coldMeasurementExposureId,
    }))).rejects.toThrow(/teaching or practice prior exposure/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: calibrationExposureId,
    }))).rejects.toThrow(/teaching or practice prior exposure/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: possibleExposureId,
    }))).rejects.toThrow(/admitted prior exposure/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: deniedExposureId,
    }))).rejects.toThrow(/admitted prior exposure/)
    await expect(t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: unknownExposureId,
    }))).rejects.toThrow(/admitted prior exposure/)

    // Admitted practice/known exposure also passes
    const practiceSnap = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...selectedBase,
      retrievalPriorExposureId: validPracticeExposureId,
      briefDigest: sha256LearnDigest('practice-exposure-ok'),
    }))
    expect(practiceSnap.briefSnapshotId).toBeDefined()

    // Stage B P2-1: deriveFrozenBriefSnapshotInput derives persisted metadata directly from built.brief
    // so an expired calibration_compact proof downgraded to standard cannot mismatch persisted snapshot metadata
    const builtDowngraded = buildLearnerBrief({
      asOfUtcMs: NOW,
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      workload: {
        treatment: 'calibration_compact',
        effectiveScheduledMinutes: 15,
        calibrationProof: {
          status: 'valid_compact',
          policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          proofAttemptAlias: 'att_expired_01',
          acceptedAt: NOW - 20_000,
          expiresAt: NOW - 1,
          assisted: false,
          validityStatus: 'valid',
        },
      },
      goal: {
        voidTitle: 'Physics notes for secret@example.com',
        primaryObjective: {
          objectiveId: g.primaryObjectiveId,
          title: 'Conservation of momentum',
          capability: 'Predict final velocity',
          depth: 'working',
        },
      },
      prerequisites: [],
      observations: [],
      retrievalTarget: { status: 'not_applicable_no_prior_teaching' },
      allSourceSnapshotIds: [g.sourceSnapshotId],
    })
    expect(builtDowngraded.ok).toBe(true)
    if (builtDowngraded.ok) {
      const derivedInput = deriveFrozenBriefSnapshotInput(
        OWNER.tokenIdentifier,
        builtDowngraded,
        {
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.primaryObjectiveId,
          asOfUtcMs: NOW,
          purpose: 'first_lesson',
          followUpReason: 'initial_sequence',
          workload: 'calibration_compact', // stale caller input must be overridden by built.brief
          effectiveScheduledMinutes: 15,
          calibrationProofAttemptId: proofAttemptId,
          remediationRepairStrategy: 'contrast_cases', // stale caller input must be cleared for non-remediation
          retrievalStatus: 'not_applicable_no_prior_teaching',
          retrievalMarker: 'no_prior_target',
          staleContext: true,
          measurementContextWithheld: true,
          catalogRevision: 1,
          historyCoverageWatermark: 'wm-r2',
          selectedPins: { sourceSnapshotPins: [], observationSubmissionIds: [], priorContentPins: [], preferencePins: [], omissions: [] },
          now: NOW,
        },
        {
          sourceManifestDigest: DIGEST_A,
          primaryObjectiveDigest: DIGEST_A,
          retrievalObjectiveDigest: null,
          assessmentContractDigest: DIGEST_A,
          voidRevision: 1,
          blueprintRecordRevision: 1,
          planRecordRevision: 1,
          sessionRevision: 1,
          responseVersionPinsDigest: DIGEST_A,
          readinessProofDigest: DIGEST_A,
          calibrationProofDigest: DIGEST_A,
          preferenceRevisionDigest: DIGEST_A,
          catalogRevision: 1,
          historyCoverageWatermark: 'wm-r2',
          treatmentEpochDigest: null,
          generatorVersion: 'learn-v2.generator.v2',
          schemaVersion: 'learn-v2.session-content.v2',
          promptVersion: 'learn-v2.prompt.v1',
          verifierVersion: 'learn-v2.prose-coverage.v1',
          providerModel: 'test-model',
        },
      )
      expect(derivedInput.workload).toBe('standard')
      expect(derivedInput.calibrationProofAttemptId).toBeUndefined()
      expect(derivedInput.remediationRepairStrategy).toBeUndefined()
      expect(derivedInput.staleContext).toBe(false)
      expect(derivedInput.measurementContextWithheld).toBe(false)
      expect(derivedInput.selectedPins.omissions).toEqual(builtDowngraded.brief.omissions)
      expect(derivedInput.selectedPins.omissions).toContainEqual({ field: 'goal_excerpt', reason: 'protected_content_omitted' })
      const persistedDowngraded = await t.run(ctx => recordLearnerBriefSnapshot(ctx, derivedInput))
      const savedRow = await t.run(ctx => ctx.db.get(persistedDowngraded.briefSnapshotId))
      expect(savedRow?.workload).toBe('standard')
      expect(savedRow?.calibrationProofAttemptId).toBeUndefined()
      expect(savedRow?.remediationRepairStrategy).toBeUndefined()
      expect(savedRow?.selectedPins.omissions).toEqual(builtDowngraded.brief.omissions)
    }

    const builtRemediation = buildLearnerBrief({
      asOfUtcMs: NOW,
      purpose: 'remediation',
      followUpReason: 'scored_remediation',
      workload: {
        treatment: 'standard',
        effectiveScheduledMinutes: 25,
        calibrationProof: { status: 'none', policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, reasonCode: 'none' },
      },
      goal: {
        voidTitle: 'Momentum',
        primaryObjective: {
          objectiveId: g.primaryObjectiveId,
          title: 'Conservation of momentum',
          capability: 'Predict final velocity',
          depth: 'working',
        },
      },
      prerequisites: [],
      observations: [],
      retrievalTarget: { status: 'not_applicable_no_prior_teaching' },
      remediation: {
        basisIdentity: proofAttemptId,
        cause: {
          version: 'learn-v2.remedial-cause.v1',
          kind: 'unassisted_application_failure',
          attemptId: proofAttemptId,
          scorePercent: 50,
          assisted: false,
          failedCriterionKeys: ['c1'],
          misconceptionTags: ['confused_concepts'],
          recordedAt: NOW - 5_000,
        },
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        scorerVersion: 'learn-v2.scorer.v1',
        priorInstructionPin: null,
        isMeasurementBasis: false,
      },
      allSourceSnapshotIds: [g.sourceSnapshotId],
    })
    expect(builtRemediation.ok).toBe(true)
    if (builtRemediation.ok) {
      const derivedRem = deriveFrozenBriefSnapshotInput(
        OWNER.tokenIdentifier,
        builtRemediation,
        {
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.primaryObjectiveId,
          asOfUtcMs: NOW,
          purpose: 'remediation',
          followUpReason: 'scored_remediation',
          workload: 'standard',
          effectiveScheduledMinutes: 25,
          basisAttemptId: proofAttemptId,
          remediationRepairStrategy: 'trace_steps', // stale caller input must be replaced by 'contrast_cases'
          retrievalStatus: 'not_applicable_no_prior_teaching',
          retrievalMarker: 'no_prior_target',
          staleContext: true,
          measurementContextWithheld: true,
          catalogRevision: 1,
          historyCoverageWatermark: 'wm-r2',
          selectedPins: { sourceSnapshotPins: [], observationSubmissionIds: [], priorContentPins: [], preferencePins: [], omissions: [] },
          now: NOW,
        },
        {
          sourceManifestDigest: DIGEST_A,
          primaryObjectiveDigest: DIGEST_A,
          retrievalObjectiveDigest: null,
          assessmentContractDigest: DIGEST_A,
          voidRevision: 1,
          blueprintRecordRevision: 1,
          planRecordRevision: 1,
          sessionRevision: 1,
          responseVersionPinsDigest: DIGEST_A,
          readinessProofDigest: DIGEST_A,
          calibrationProofDigest: DIGEST_A,
          preferenceRevisionDigest: DIGEST_A,
          catalogRevision: 1,
          historyCoverageWatermark: 'wm-r2',
          treatmentEpochDigest: null,
          generatorVersion: 'learn-v2.generator.v2',
          schemaVersion: 'learn-v2.session-content.v2',
          promptVersion: 'learn-v2.prompt.v1',
          verifierVersion: 'learn-v2.prose-coverage.v1',
          providerModel: 'test-model',
        },
      )
      expect(derivedRem.remediationRepairStrategy).toBe('contrast_cases')
    }

    // First valid Brief freezes cleanly with admitted exposure
    const first = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      retrievalStatus: 'selected',
      retrievalMarker: undefined,
      retrievalObjectiveId: g.retrievalObjectiveId,
      retrievalPriorExposureId: validExposureId,
    }))
    // Recording a second Brief on the same session supersedes the first and invalidates it via authority_changed
    const second = await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      ...baseRecordArgs,
      briefDigest: DIGEST_B,
      now: NOW + 1_000,
    }))
    const [firstRow, secondRow] = await t.run(async ctx => [
      await ctx.db.get(first.briefSnapshotId),
      await ctx.db.get(second.briefSnapshotId),
    ] as const)
    expect(firstRow?.status).toBe('superseded')
    expect(secondRow?.status).toBe('frozen')

    const firstFreshness = await t.run(ctx => assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, first.briefSnapshotId, {
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-r2',
    }))
    expect(firstFreshness.status).toBe('stale')
    expect(firstFreshness.reasonCodes).toContain('authority_changed')

    const secondFreshness = await t.run(ctx => assertLearnerBriefCurrent(ctx, OWNER.tokenIdentifier, second.briefSnapshotId, {
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-r2',
    }))
    expect(secondFreshness.status).toBe('current')

    // P3-2: readLearnerBriefInputsForOwner validates originatingActivityId against originatingThread
    await expect(t.run(ctx => readLearnerBriefInputsForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      originatingActivityId: validActivityId,
    }))).rejects.toThrow(/originatingActivityId requires a pinned originatingThreadId/)

    await expect(t.run(ctx => readLearnerBriefInputsForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      originatingThreadId: g.threadId,
      originatingActivityId: otherThreadActivityId,
    }))).rejects.toThrow(/originating activity does not belong to the scoped originating thread/)

    const scopedInputs = await t.run(ctx => readLearnerBriefInputsForOwner(ctx, OWNER.tokenIdentifier, {
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      originatingThreadId: g.threadId,
      originatingActivityId: validActivityId,
    }))
    expect(scopedInputs.originatingActivity?._id).toBe(validActivityId)
  })

  test('presence-flagged export metadata omits D3 collections on baseline owners and exposes metadata-only with flags off when present', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const t = convexTest(schema, modules)
    const baselineOwner = t.withIdentity(FOREIGN)
    await seedD3Graph(t, FOREIGN.tokenIdentifier, 'BaselineExport')
    const baselineMeta = await baselineOwner.query(api.dataExport.getExportMetadata, {})
    expect(baselineMeta).not.toHaveProperty('teachingBriefCollections')

    const owner = t.withIdentity(OWNER)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'D3Export')
    await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
      userId: OWNER.tokenIdentifier,
      learningVoidId: g.learningVoidId,
      blueprintRevisionId: g.blueprintRevisionId,
      studyPlanRevisionId: g.studyPlanRevisionId,
      studySessionId: g.studySessionId,
      primaryObjectiveId: g.primaryObjectiveId,
      generationJobId: g.generationJobId,
      sessionContentId: g.sessionContentId,
      asOfUtcMs: NOW,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'watermark-private-canary',
      selectedPins: {
        sourceSnapshotPins: [{
          sourceSnapshotId: g.sourceSnapshotId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          excerptId: g.sourceExcerptId,
          excerptDigest: DIGEST_A,
        }],
        observationSubmissionIds: [g.submissionId],
        priorContentPins: [],
        preferencePins: [],
        omissions: [],
      },
      commandIntentDigest: DIGEST_A,
      briefDigest: DIGEST_B,
      executionInputDigest: DIGEST_A,
      now: NOW,
    }))

    const meta = await owner.query(api.dataExport.getExportMetadata, {})
    expect(meta.teachingBriefCollections).toEqual([...LEARN_TEACHING_BRIEF_COLLECTIONS])

    const authorizationId = await authorizeExport(owner)
    const snapPage = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnLearnerBriefSnapshots',
      authorizationId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(snapPage.page).toHaveLength(1)
    expect(snapPage.page[0]).not.toHaveProperty('selectedPins')
    expect(snapPage.page[0]).not.toHaveProperty('briefDigest')
    expect(snapPage.page[0]).not.toHaveProperty('teachingEpochPin')
    expect(JSON.stringify(snapPage.page)).not.toContain('watermark-private-canary')

    const depPage = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'learnLearnerBriefDependencies',
      authorizationId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(depPage.page.length).toBeGreaterThan(0)
    expect(depPage.page[0]).not.toHaveProperty('sourceSnapshotId')
    expect(depPage.page[0]).not.toHaveProperty('sourceExcerptId')
    expect(depPage.page[0]).not.toHaveProperty('pinnedDigest')

    // Hidden guides and verification receipts never leak from sessionContent or sessionContentBlocks
    const contentPage = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'sessionContent',
      authorizationId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(JSON.stringify(contentPage.page)).not.toContain('verif-secret-id')
    const blocksPage = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'sessionContentBlocks',
      authorizationId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(JSON.stringify(blocksPage.page)).not.toContain('SECRET_GUIDE_BODY')
    expect(JSON.stringify(blocksPage.page)).not.toContain('SECRET_FINAL_STEP')

    // learningThreadPreferences strips internal presence flag
    const prefsPage = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'learningThreadPreferences',
      authorizationId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(prefsPage.page[0]).not.toHaveProperty('hasLearnerBriefDependencies')
  })

  test('folder/Void deletion and account deletion clean up all Brief snapshots and dependencies in batches of 8', async () => {
    const t = convexTest(schema, modules)
    const g = await seedD3Graph(t, OWNER.tokenIdentifier, 'VoidCleanup')
    // Seed 10 snapshots (> batch size 8)
    for (let i = 0; i < 10; i++) {
      await t.run(ctx => recordLearnerBriefSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        studySessionId: g.studySessionId,
        primaryObjectiveId: g.primaryObjectiveId,
        asOfUtcMs: NOW + i,
        purpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workload: 'standard',
        effectiveScheduledMinutes: 25,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        retrievalMarker: 'no_prior_target',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: 1,
        historyCoverageWatermark: 'wm-1',
        selectedPins: {
          sourceSnapshotPins: [{
            sourceSnapshotId: g.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: g.sourceExcerptId,
            excerptDigest: DIGEST_A,
          }],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        commandIntentDigest: DIGEST_A,
        briefDigest: sha256LearnDigest(`void-del-${i}`),
        executionInputDigest: DIGEST_A,
        now: NOW + i,
      }))
    }
    // Remove thread first so deleteFolderFoundation enters deleteVoidFoundation directly
    await t.run(async (ctx) => {
      await ctx.db.delete(g.preferenceId)
      await ctx.db.delete(g.threadId)
    })

    // Drain deleteFolderFoundation
    for (let step = 0; step < 60; step++) {
      const res = await t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
        userId: OWNER.tokenIdentifier,
        folderId: g.folderId,
      })
      if (!res.hasMore) break
    }
    const [remainingDeps, remainingSnaps] = await t.run(async ctx => [
      await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(8),
      await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(8),
    ] as const)
    expect(remainingDeps).toHaveLength(0)
    expect(remainingSnaps).toHaveLength(0)

    // Now verify full account deletion drains D3 tables completely too
    const t2 = convexTest(schema, modules)
    const g2 = await seedD3Graph(t2, OWNER.tokenIdentifier, 'AccountCleanup')
    for (let i = 0; i < 10; i++) {
      await t2.run(ctx => recordLearnerBriefSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g2.learningVoidId,
        blueprintRevisionId: g2.blueprintRevisionId,
        studyPlanRevisionId: g2.studyPlanRevisionId,
        studySessionId: g2.studySessionId,
        primaryObjectiveId: g2.primaryObjectiveId,
        asOfUtcMs: NOW + i,
        purpose: 'first_lesson',
        followUpReason: 'initial_sequence',
        workload: 'standard',
        effectiveScheduledMinutes: 25,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        retrievalMarker: 'no_prior_target',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: 1,
        historyCoverageWatermark: 'wm-1',
        selectedPins: { sourceSnapshotPins: [], observationSubmissionIds: [], priorContentPins: [], preferencePins: [], omissions: [] },
        commandIntentDigest: DIGEST_A,
        briefDigest: sha256LearnDigest(`acct-del-${i}`),
        executionInputDigest: DIGEST_A,
        now: NOW + i,
      }))
    }
    await t2.mutation(internal.accountDeletion.deleteAccountCascade, { userId: OWNER.tokenIdentifier })
    for (let step = 0; step < 120; step++) {
      const res = await t2.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER.tokenIdentifier })
      if (res.state === 'complete' || res.state === 'inactive') break
    }
    const [acctDeps, acctSnaps, acctUser] = await t2.run(async ctx => [
      await ctx.db.query('learnLearnerBriefDependencies').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(8),
      await ctx.db.query('learnLearnerBriefSnapshots').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(8),
      await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique(),
    ] as const)
    expect(acctDeps).toHaveLength(0)
    expect(acctSnaps).toHaveLength(0)
    expect(acctUser).toBeNull()
  })
})
