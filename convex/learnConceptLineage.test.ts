/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import type { FunctionArgs } from 'convex/server'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
} from '../shared/learn-concept-identity'
import {
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LEARN_V2_RESPONSE_CONTEXT_VERSION } from '../shared/learn-v2-responses'
import { cloneBlueprintChildren } from './lib/learnV2BlueprintClone'
import {
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
  ensureCapabilityContractInTx,
  resolveApprovedConceptMappingInTx,
} from './lib/learnConceptIdentity'
import {
  bindCommittedBlueprintConceptLineageInTx,
  computeObjectiveSubjectDigest,
  inheritConceptMappingsForClonedObjectiveInTx,
  linkCanonicalAssessedResultForContributionInTx,
  linkVerifiedCalibrationConceptObservationsInTx,
  syncConvertedContributionConceptLineageInTx,
  syncRecordedContributionConceptLineageInTx,
} from './lib/learnConceptLineage'
import { loadContributionSource } from './learnAdaptive'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const capabilityFlags = vi.hoisted(() => ({ conceptIdentity: false }))

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...original,
    LEARN_MEASUREMENT_CAPABILITIES: Object.freeze({
      ...original.LEARN_MEASUREMENT_CAPABILITIES,
      responses: false,
      scoring: false,
    }),
  }
})

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...original,
    get HAS_PHASE_E_CAPABILITIES() {
      return capabilityFlags.conceptIdentity
    },
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...original.LEARN_PHASE_E_CAPABILITIES,
      get conceptIdentity() {
        return capabilityFlags.conceptIdentity
      },
    }),
  }
})

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://lineage.example|owner-1', name: 'Lineage Owner' }
const NOW = 1_760_000_000_000
const DIGEST_SUBJECT = `sha256:${'a'.repeat(64)}`
const DIGEST_INPUT = `sha256:${'b'.repeat(64)}`
const DIGEST_SCORING = `sha256:${'c'.repeat(64)}`

const ASSESSMENT_CONTRACT = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain and compute the outcome using the accepted source.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'system-boundary', description: 'Identifies the closed system.', weightPercent: 50 },
    { key: 'equation-setup', description: 'Applies the governing equation.', weightPercent: 50 },
  ],
}

const originalLearnV2Enabled = process.env.LEARN_V2_ENABLED

beforeEach(() => {
  process.env.LEARN_V2_ENABLED = 'true'
  capabilityFlags.conceptIdentity = false
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  capabilityFlags.conceptIdentity = false
  vi.useRealTimers()
})

afterAll(() => {
  if (originalLearnV2Enabled === undefined) delete process.env.LEARN_V2_ENABLED
  else process.env.LEARN_V2_ENABLED = originalLearnV2Enabled
})

async function setupBlueprintFixture(options: {
  blueprintStatus?: 'draft' | 'map_review' | 'accepted'
  voidStatus?: 'draft' | 'map_review' | 'calibration'
  objectiveDepths?: Array<'foundational' | 'working' | 'advanced'>
} = {}) {
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, {
    tokenIdentifier: OWNER.tokenIdentifier,
    enabled: true,
  })
  await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })

  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Lineage Folder' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId,
    title: 'Lineage Void',
    idempotencyKey: 'lineage-void-1',
  })
  const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: learningVoid._id,
    expectedVoidRevision: 1,
    idempotencyKey: 'lineage-bp-1',
  })

  const seeded = await t.run(async (ctx) => {
    const bpStatus = options.blueprintStatus ?? 'map_review'
    const voidStatus = options.voidStatus ?? 'map_review'
    await ctx.db.patch(learningVoid._id, {
      status: voidStatus,
      ...(bpStatus === 'accepted' ? { activeBlueprintRevisionId: blueprint._id } : {}),
    })
    await ctx.db.patch(blueprint._id, { status: bpStatus })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: learningVoid._id,
      origin: 'user_url',
      externalKey: 'https://example.com/physics-notes',
      canonicalUrl: 'https://example.com/physics-notes',
      publicLocator: 'https://example.com/physics-notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      publicLocator: 'https://example.com/physics-notes',
      privateLocator: 'https://example.com/physics-notes',
      contentHash: 'a'.repeat(64),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'section:1',
      excerpt: 'Momentum is conserved when net external force on the closed system is zero.',
      rightsStatus: 'permitted',
      trustClassification: 'untrusted_source_data',
    })

    const milestoneIds: Id<'learnMilestones'>[] = []
    for (let index = 0; index < 3; index++) {
      milestoneIds.push(await ctx.db.insert('learnMilestones', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: blueprint._id,
        stableKey: `milestone-${index + 1}`,
        order: index,
        title: `Milestone ${index + 1}`,
      }))
    }

    const objectiveIds: Id<'learnObjectives'>[] = []
    for (let index = 0; index < 6; index++) {
      const depth = options.objectiveDepths?.[index] ?? 'working'
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: blueprint._id,
        stableKey: `objective-${index + 1}`,
        milestoneId: milestoneIds[Math.floor(index / 2)]!,
        order: index,
        title: `Objective ${index + 1}`,
        capability: `Apply rule ${index + 1}`,
        estimatedMinutes: 25,
        depth,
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

    return { sourceIdentityId, sourceSnapshotId, sourceExcerptId, milestoneIds, objectiveIds }
  })

  return {
    t,
    owner,
    folderId,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id,
    ...seeded,
  }
}

async function seedConceptAndCapability(
  ctx: MutationCtx,
  userId: string,
  options: {
    label: string
    definition: string
    operation: string
    depth: 'foundational' | 'working' | 'advanced' | 'unknown'
    learningVoidId?: Id<'learningVoids'>
    criterionKeys?: string[]
  },
) {
  const created = await createOrUpdateConceptInTx(ctx, userId, {
    mode: 'create',
    label: options.label,
    canonicalDefinition: options.definition,
    learningVoidId: options.learningVoidId,
    now: NOW,
  })
  const capability = await ensureCapabilityContractInTx(ctx, userId, {
    conceptId: created.conceptId,
    contract: {
      operation: options.operation,
      depth: options.depth,
      transferDemand: 'near',
      permittedSupport: 'unassisted',
      scoringDemandDigest: DIGEST_SCORING,
      assessmentContractVersion: 'learn-v2.assessment.v1',
      criterionKeys: options.criterionKeys ?? ['system-boundary', 'equation-setup'],
    },
    learningVoidId: options.learningVoidId,
    now: NOW,
  })
  return {
    conceptId: created.conceptId,
    definitionDigest: created.definitionDigest,
    capabilityId: capability.capabilityId,
    demandDigest: capability.demandDigest,
  }
}

function buildMapEditCandidate(
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
  depths: Array<'foundational' | 'working' | 'advanced'>,
): FunctionArgs<typeof api.learnV2MapCalibration.replaceDraftMap>['candidate'] {
  return {
    version: 'learn-v2.blueprint-candidate.v1',
    generatorVersion: 'human-map-editor.v1',
    milestones: Array.from({ length: 3 }, (_, index) => ({
      key: `milestone-${index + 1}`,
      order: index,
      title: `Edited Milestone ${index + 1}`,
    })),
    objectives: Array.from({ length: 6 }, (_, index) => ({
      key: `objective-${index + 1}`,
      milestoneKey: `milestone-${Math.floor(index / 2) + 1}`,
      order: index,
      title: `Edited Objective ${index + 1}`,
      capability: `Edited capability ${index + 1}`,
      estimatedMinutes: 25,
      depth: depths[index] ?? 'working',
      coverage: 'strong' as const,
      sourceSnapshotIds: [sourceSnapshotId],
      gapSourceSnapshotIds: [],
      prerequisiteObjectiveKeys: index === 0 ? [] : [`objective-${index}`],
    })),
  }
}

async function seedVerifiedCalibrationSubmission(
  ctx: MutationCtx,
  params: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    sourceSnapshotId: Id<'learnSourceSnapshots'>
    depth: 'foundational' | 'working' | 'advanced'
    assistanceState?: 'unassisted' | 'assisted' | 'unknown'
    outsideHelp?: 'not_reported' | 'reported' | 'unknown'
    priorExposure?: 'prospectively_unexposed' | 'known' | 'unknown'
    caseUsageClass?: 'instructional' | 'measurement_reserved' | 'unknown'
    validityStatus?: 'valid' | 'excluded' | 'unknown'
    masteryEligible?: boolean
    executionOutcome?: 'validated' | 'error'
    idSuffix?: string
  },
) {
  const suffix = params.idSuffix ?? '1'
  const base = {
    userId: params.userId,
    storageVersion: 'learn-v2.measurement-storage.v1' as const,
    createdAt: NOW,
  }
  const capability = {
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    blueprintRecordRevision: 1,
    assessmentContractVersion: 'learn-v2.assessment.v1',
    assessmentContractDigest: DIGEST_SCORING,
    depth: params.depth,
  }
  const scoringBinding = {
    kind: 'deterministic' as const,
    engineVersion: 'engine.v1',
    thresholdVersion: 'threshold.v1',
    thresholdPercent: 80 as const,
    transitionVersion: 'learn-v2.mastery-transition.v1' as const,
  }

  const caseId = await ctx.db.insert('learnAssessmentCases', {
    ...base,
    caseKey: `cal-case-${suffix}`,
    scenarioFingerprint: `scenario-${suffix}`,
    solutionFingerprint: `solution-${suffix}`,
    identityPolicyVersion: 'identity.v1',
    usageClass: 'unknown',
  })
  const validationId = await ctx.db.insert('learnMeasurementValidations', {
    ...base,
    ...capability,
    evidenceStatus: 'available',
    subject: { kind: 'case', caseId },
    subjectRevision: 1,
    subjectDigest: DIGEST_SUBJECT,
    check: 'same_case_novelty',
    decision: 'pass',
    reasonCode: 'clean',
    validatorVersion: 'validator.v1',
    validatorModel: null,
    promptVersion: 'prompt.v1',
    harnessArtifactDigest: DIGEST_INPUT,
    comparedCatalogRevision: 1,
    corpusDigest: DIGEST_INPUT,
    coverageWatermark: 'wm-1',
  })
  const targetUsageClass = params.caseUsageClass ?? 'instructional'
  if (targetUsageClass !== 'unknown') {
    await ctx.db.patch(caseId, {
      usageClass: targetUsageClass,
      identityValidationId: validationId,
    })
  }

  const assessmentPins = {
    kind: 'calibration' as const,
    caseId,
    promptDigest: DIGEST_INPUT,
    assessmentContractVersion: 'learn-v2.assessment.v1',
    assessmentContractDigest: DIGEST_SCORING,
    supportManifestDigest: DIGEST_SUBJECT,
  }
  const contextPins = { kind: 'calibration' as const, origin: 'today' as const }

  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
    ...base,
    scopeKind: 'v2',
    ...capability,
    contextPins,
    evidenceStatus: 'available',
    delayedCheckId: `cal-opp-${suffix}`,
    purpose: { kind: 'calibration' },
    assessmentPins,
    scoringBinding,
    phase: 'submitted_sealed',
    revision: 1,
    eligibilityPolicyVersion: 'eligibility.v1',
    operationalEligibility: 'eligible',
    openAt: NOW,
    closeAt: NOW + 60_000,
    checkSequence: 0,
    originalSlot: true,
  })
  const exposureId = await ctx.db.insert('learnAssessmentExposures', {
    ...base,
    caseId,
    learningVoidId: params.learningVoidId,
    blueprintRevisionId: params.blueprintRevisionId,
    objectiveId: params.objectiveId,
    assessmentOpportunityId: opportunityId,
    purpose: 'calibration',
    status: 'granted',
    projectionDigest: DIGEST_INPUT,
    deliveryReceiptHash: DIGEST_SUBJECT,
    serverTime: NOW,
    policyVersion: 'disclosure.v1',
    provenanceVersion: 'grant.v1',
  })
  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
    ...base,
    learningVoidId: params.learningVoidId,
    idempotencyKeyHash: `cal-receipt-hash-${suffix}`,
    requestDigest: DIGEST_INPUT,
    commandVersion: 'accept.v1',
    result: { kind: 'rejected', reasonCode: 'init' },
    expiresAt: NOW + 60_000,
  })

  const payload = { kind: 'text' as const, text: 'Verified calibration learner answer.' }
  const payloadDigest = await privacyDigest(payload)
  const assistanceState = params.assistanceState ?? 'unassisted'
  const submissionId = await ctx.db.insert('learnResponses', {
    ...base,
    scopeKind: 'v2',
    ...capability,
    contextPins,
    evidenceStatus: 'available',
    acceptedAt: NOW,
    payloadDigest,
    confidence: 4,
    assistanceSnapshot: {
      policyVersion: 'learn-v2.assistance.v2',
      state: assistanceState,
      assistanceRevision: 1,
      substantiveHintUsedAt: assistanceState === 'assisted' ? NOW - 1_000 : null,
      answerRevealedAt: null,
      priorExposure: params.priorExposure ?? 'prospectively_unexposed',
      outsideHelp: params.outsideHelp ?? 'not_reported',
      pasteObserved: false,
      focusLossObserved: false,
      instrumentationVersion: 'inst.v1',
      instrumentationProvenance: 'server_verified',
    },
    validitySnapshot: {
      policyVersion: 'validity.v1',
      status: params.validityStatus ?? 'valid',
      measurementEligible: true,
      masteryEligible: params.masteryEligible ?? true,
      exclusionReasons: [],
    },
    bodyAvailability: 'available',
    currentEligibility: 'eligible',
    responseContractVersion: 'learn-v2.response.v1',
    disclosurePolicyVersion: 'disclosure.v1',
    receiptId,
    assessmentOpportunityId: opportunityId,
    assessmentPins,
    scoringBinding,
    deliveryGrantId: exposureId,
    responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
    flow: 'today',
    measurementContext: { status: 'not_enrolled' },
  })
  await ctx.db.patch(receiptId, {
    result: { kind: 'accepted', submissionId, acceptedAt: NOW },
    expiresAt: undefined,
  })
  await ctx.db.insert('learnResponseBodies', {
    ...base,
    learningVoidId: params.learningVoidId,
    submissionId,
    payload,
    payloadBytes: JSON.stringify(payload).length,
    payloadDigest,
  })
  await ctx.db.insert('learnResponseEvidenceLinks', {
    ...base,
    evidenceStatus: 'available',
    submissionId,
    learningVoidId: params.learningVoidId,
    aggregate: { learningVoidId: params.learningVoidId },
    dependency: {
      kind: 'snapshot',
      sourceSnapshotId: params.sourceSnapshotId,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      supportManifestDigest: DIGEST_SUBJECT,
    },
  })

  return {
    caseId,
    opportunityId,
    submissionId,
    scoringBinding,
    assessmentPins,
    payloadDigest,
    capability,
    base,
  }
}

describe('Phase E4 Concept Lineage — Blueprint Clone, Commit, Draft Replacement, Calibration & Adaptive Contributions (#473)', () => {
  test('1. exact Blueprint clone with unchanged demand inherits approved exact mapping with clone lineage and zero copied mastery/attempts/observations', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
      objectiveDepths: ['working', 'working', 'working', 'working', 'working', 'working'],
    })

    const { concept1, concept2, concept3, mapping1Id } = await f.t.run(async (ctx) => {
      const c1 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Momentum Conservation',
        definition: 'Total linear momentum is conserved in an isolated system.',
        operation: 'Compute final momentum',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      const c2 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Impulse Theorem',
        definition: 'Impulse equals change in momentum.',
        operation: 'Compute impulse',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      const c3 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Elastic Collisions',
        definition: 'Kinetic energy and momentum are both conserved.',
        operation: 'Solve elastic collision',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })

      // Seed historical mastery attempt + mastery record on source objective 1 to verify ZERO copying
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        kind: 'calibration',
        attemptedAt: NOW - 1000,
        idempotencyKey: 'source-attempt-1',
        serverScorePercent: 100,
        usedHint: false,
        usedReveal: false,
        confidence: 5,
        rubricVersion: 'learn-v2.assessment.v1',
        result: 'provisionally_known',
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        state: 'provisionally_known',
        schedulingPriority: 'deprioritized',
        recordRevision: 1,
        lastAttemptId: attemptId,
        updatedAt: NOW - 1000,
      })

      return { concept1: c1, concept2: c2, concept3: c3, mapping1Id: '' }
    })
    void mapping1Id

    // Approve exact mapping on objective 1
    const approved1 = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept1.conceptId,
      capabilityId: concept1.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Owner confirmed exact working momentum mapping.',
      idempotencyKey: 'approve-obj1-exact',
    })
    if (approved1.status !== 'ok') throw new Error('Expected ok')

    // Propose (suggested) mapping on objective 2 — must NOT be inherited
    const suggested2 = await f.owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[1]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[1]!,
      conceptId: concept2.conceptId,
      capabilityId: concept2.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'mapper.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: concept2.definitionDigest,
        demandDigest: concept2.demandDigest,
        confidence: 0.94,
      },
      idempotencyKey: 'propose-obj2-suggested',
    })
    if (suggested2.status !== 'ok') throw new Error('Expected ok')

    // Approve narrower mapping on objective 3 — must NOT be inherited (non-exact)
    const approvedNarrow3 = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[2]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[2]!,
      conceptId: concept3.conceptId,
      capabilityId: concept3.capabilityId,
      relation: 'narrower',
      coveredCriterionKeys: ['system-boundary'],
      idempotencyKey: 'approve-obj3-narrower',
    })
    if (approvedNarrow3.status !== 'ok') throw new Error('Expected ok')

    // Fork the Blueprint draft
    const forked = await f.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: f.blueprintRevisionId,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'fork-clone-lineage-1',
    })
    expect(forked.revision).toBe(2)

    const inspection = await f.t.run(async (ctx) => {
      const clonedObjectives = await ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .collect()
      const clonedMappings = await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_blueprintRevisionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .collect()
      const clonedAttempts = await ctx.db
        .query('masteryAttempts')
        .withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .collect()
      const clonedRecords = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .collect()
      const clonedObservations = await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect()
      const clonedSnapshots = await ctx.db
        .query('learnSourceSnapshots')
        .withIndex('by_userId_and_blueprintRevisionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .collect()
      const clonedExcerpts = clonedSnapshots[0]
        ? await ctx.db
            .query('learnSourceExcerpts')
            .withIndex('by_userId_and_sourceSnapshotId', q =>
              q.eq('userId', OWNER.tokenIdentifier).eq('sourceSnapshotId', clonedSnapshots[0]!._id),
            )
            .collect()
        : []
      const clonedDeps = clonedMappings[0]
        ? await ctx.db
            .query('learnConceptDependencies')
            .withIndex('by_userId_and_mappingId', q =>
              q.eq('userId', OWNER.tokenIdentifier).eq('mappingId', clonedMappings[0]!._id),
            )
            .collect()
        : []
      return {
        clonedObjectives,
        clonedMappings,
        clonedAttempts,
        clonedRecords,
        clonedObservations,
        clonedSnapshots,
        clonedExcerpts,
        clonedDeps,
      }
    })

    // All 6 cloned objectives record exact sourceClonedFromObjectiveId lineage
    expect(inspection.clonedObjectives).toHaveLength(6)
    for (let index = 0; index < 6; index++) {
      expect(inspection.clonedObjectives[index]!.sourceClonedFromObjectiveId).toBe(f.objectiveIds[index])
    }

    // Only objective 1's active approved exact mapping is inherited
    expect(inspection.clonedMappings).toHaveLength(1)
    const inherited = inspection.clonedMappings[0]!
    expect(inherited.state).toBe('approved')
    expect(inherited.relation).toBe('exact')
    expect(inherited.authority).toBe('clone_inheritance')
    expect(inherited.objectiveId).toBe(inspection.clonedObjectives[0]!._id)
    expect(inherited.cloneSourceObjectiveId).toBe(f.objectiveIds[0])
    expect(inherited.cloneSourceMappingId).toBe(approved1.receipt.mappingId)

    // Cloned source snapshot & excerpt carry Phase E dependency stamps and dependency records
    expect(inspection.clonedSnapshots[0]!.hasPhaseEDependencies).toBe(true)
    expect(inspection.clonedExcerpts[0]!.hasPhaseEDependencies).toBe(true)
    expect(inspection.clonedDeps.some(dep => dep.dependencyKind === 'source_snapshot')).toBe(true)
    expect(inspection.clonedDeps.some(dep => dep.dependencyKind === 'source_excerpt')).toBe(true)

    // ZERO copied attempts, mastery records, or observation links
    expect(inspection.clonedAttempts).toHaveLength(0)
    expect(inspection.clonedRecords).toHaveLength(0)
    expect(inspection.clonedObservations).toHaveLength(0)
  })

  test('2. Blueprint clone with changed depth, changed assessment demand, or changed concept definition does NOT inherit old mapping', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
      objectiveDepths: ['working', 'working', 'working', 'working', 'working', 'working'],
    })

    const { concept1, concept2, concept3 } = await f.t.run(async (ctx) => {
      const c1 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Depth Test Concept',
        definition: 'Definition 1.',
        operation: 'Solve working problem',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      const c2 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Demand Test Concept',
        definition: 'Definition 2.',
        operation: 'Apply rule 2',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      const c3 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Definition Drift Concept',
        definition: 'Original definition 3.',
        operation: 'Apply rule 3',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      return { concept1: c1, concept2: c2, concept3: c3 }
    })

    for (const [idx, concept] of [concept1, concept2, concept3].entries()) {
      const res = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${f.objectiveIds[idx]!}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        objectiveId: f.objectiveIds[idx]!,
        conceptId: concept.conceptId,
        capabilityId: concept.capabilityId,
        relation: 'exact',
        coveredCriterionKeys: ['system-boundary', 'equation-setup'],
        equivalenceBasis: `Approved mapping ${idx + 1}.`,
        idempotencyKey: `approve-drift-${idx + 1}`,
      })
      if (res.status !== 'ok') throw new Error('Expected ok')
    }

    // Clarify concept3's canonical definition so its definitionDigest drifts from mapping revision
    const clarified = await f.owner.mutation(api.learnConcepts.renameConcept, {
      conceptId: concept3.conceptId,
      expectedRevision: 1,
      label: 'Definition Drift Concept',
      changeKind: 'clarified',
      canonicalDefinition: 'Clarified definition 3 with altered scope.',
    })
    expect(clarified.status).toBe('ok')

    const { targetBlueprintId, inheritedMappings, clonedObjectives } = await f.t.run(async (ctx) => {
      const sourceBp = (await ctx.db.get(f.blueprintRevisionId))!
      const targetId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER.tokenIdentifier,
        blueprintId: sourceBp.blueprintId,
        learningVoidId: sourceBp.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'draft',
        createdAt: NOW + 1000,
        updatedAt: NOW + 1000,
      })
      const overrides = new Map([
        // Objective 1: changed depth working -> advanced
        [String(f.objectiveIds[0]!), { depth: 'advanced' as const }],
        // Objective 2: changed capability/assessment demand
        [String(f.objectiveIds[1]!), { capability: 'Completely new transfer synthesis demand' }],
      ])
      await cloneBlueprintChildren(ctx, OWNER.tokenIdentifier, sourceBp, targetId, {
        now: NOW + 1000,
        targetRecordRevision: 1,
        objectiveOverrides: overrides,
      })
      const mappings = await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_blueprintRevisionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', targetId),
        )
        .collect()
      const objectives = await ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', targetId),
        )
        .collect()
      return { targetBlueprintId: targetId, inheritedMappings: mappings, clonedObjectives: objectives }
    })

    expect(targetBlueprintId).toBeTruthy()
    expect(clonedObjectives).toHaveLength(6)
    expect(clonedObjectives[0]!.depth).toBe('advanced')
    expect(clonedObjectives[0]!.sourceClonedFromObjectiveId).toBe(f.objectiveIds[0])
    // ZERO inherited mappings: obj1 depth changed, obj2 demand changed, obj3 concept definition drifted
    expect(inheritedMappings).toHaveLength(0)
  })

  test('3. commitBlueprintCandidate invalidates obsolete draft mappings and never auto-approves suggested mappings', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: OWNER.tokenIdentifier,
      enabled: true,
    })

    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Commit Folder' })
    const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Commit Void',
      idempotencyKey: 'commit-void-1',
    })
    const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: learningVoid._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'commit-bp-1',
    })
    await owner.mutation(api.learnV2Blueprints.configureBlueprintIntent, {
      blueprintRevisionId: blueprint._id,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Master conservation laws',
      mode: 'apply',
      desiredDepth: 'working',
      sourcePolicy: 'web_only',
      targetLocalDate: null,
      sessionMinutes: 25,
      idempotencyKey: 'commit-intent-1',
    })

    const { sourceSnapshotId, staleSuggestedMappingId, staleApprovedMappingId } = await t.run(async (ctx) => {
      await ctx.db.patch(learningVoid._id, { status: 'source_review' })
      await ctx.db.patch(blueprint._id, { status: 'source_review' })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: learningVoid._id,
        origin: 'user_url',
        externalKey: 'https://example.com/commit-source',
        canonicalUrl: 'https://example.com/commit-source',
        publicLocator: 'https://example.com/commit-source',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprint._id,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        publicLocator: 'https://example.com/commit-source',
        privateLocator: 'https://example.com/commit-source',
        contentHash: 'b'.repeat(64),
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: snapshotId,
        locator: 'paragraph:1',
        excerpt: 'Conservation principle excerpt.',
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })

      const concept = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Commit Stale Concept',
        definition: 'Stale draft concept.',
        operation: 'Apply stale rule',
        depth: 'working',
        learningVoidId: learningVoid._id,
      })
      // Seed obsolete pre-existing mappings tied to this blueprintRevisionId (one suggested, one approved)
      const suggestedId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: 'objective:obsolete-suggested',
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprint._id,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'suggested',
        authority: 'model_suggestion',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary', 'equation-setup'],
        lastEventSequence: 1,
        createdAt: NOW - 500,
        updatedAt: NOW - 500,
      })
      const approvedId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: 'objective:obsolete-approved',
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprint._id,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary', 'equation-setup'],
        equivalenceBasis: 'Obsolete draft basis',
        lastEventSequence: 1,
        createdAt: NOW - 500,
        updatedAt: NOW - 500,
      })
      return {
        sourceSnapshotId: snapshotId,
        staleSuggestedMappingId: suggestedId,
        staleApprovedMappingId: approvedId,
      }
    })

    const job = await owner.mutation(api.learnV2Blueprints.startBlueprintGeneration, {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 2,
      idempotencyKey: 'commit-gen-1',
    })
    const leased = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: job._id,
      expectedRevision: 1,
    })
    if (leased.kind !== 'leased') throw new Error('Expected leased')
    const begun = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: job._id,
      leaseToken: leased.leaseToken,
      expectedRevision: leased.revision,
    })
    if (begun.status !== 'running') throw new Error('Expected running')

    const committed = await t.mutation(internal.learnV2Blueprints.commitBlueprintCandidate, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: job._id,
      leaseToken: leased.leaseToken,
      expectedJobRevision: begun.revision,
      candidate: {
        version: 'learn-v2.blueprint-candidate.v1',
        generatorVersion: 'test-gen.v1',
        milestones: Array.from({ length: 3 }, (_, idx) => ({
          key: `milestone-${idx + 1}`,
          order: idx,
          title: `Milestone ${idx + 1}`,
        })),
        objectives: Array.from({ length: 6 }, (_, idx) => ({
          key: `objective-${idx + 1}`,
          milestoneKey: `milestone-${Math.floor(idx / 2) + 1}`,
          order: idx,
          title: `Committed Objective ${idx + 1}`,
          capability: `Committed capability ${idx + 1}`,
          estimatedMinutes: 25,
          depth: 'working' as const,
          coverage: 'strong' as const,
          sourceSnapshotIds: [sourceSnapshotId],
          gapSourceSnapshotIds: [],
          prerequisiteObjectiveKeys: idx === 0 ? [] : [`objective-${idx}`],
          assessmentContract: ASSESSMENT_CONTRACT,
        })),
      },
    })
    expect(committed.status).toBe('map_review')

    const afterCommit = await t.run(async (ctx) => ({
      staleSuggested: await ctx.db.get(staleSuggestedMappingId),
      staleApproved: await ctx.db.get(staleApprovedMappingId),
    }))
    expect(afterCommit.staleSuggested?.state).toBe('revoked')
    expect(afterCommit.staleSuggested?.authority).toBe('system_invalidation')
    expect(afterCommit.staleApproved?.state).toBe('revoked')
    expect(afterCommit.staleApproved?.authority).toBe('system_invalidation')
  })

  test('4. replaceDraftMap reusing stableKey objective-1 with changed depth (working -> advanced) invalidates old draft binding and never silently inherits the old Capability Contract', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
      objectiveDepths: ['working', 'working', 'working', 'working', 'working', 'working'],
    })

    const { concept1, concept2 } = await f.t.run(async (ctx) => {
      const c1 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Energy Conservation',
        definition: 'Mechanical energy is conserved without non-conservative work.',
        operation: 'Compute energy transfer at working depth',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      const c2 = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Work-Energy Theorem',
        definition: 'Net work equals change in kinetic energy.',
        operation: 'Compute net work',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      })
      await ctx.db.insert('learnLearnerModelState', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        enabled: true,
        useEpoch: 1,
        knowledgeResetEpoch: 0,
        supportResetEpoch: 0,
        invalidationEpoch: 1,
        appliedInvalidationEpoch: 1,
        stateRevision: 1,
        lastEventSequence: 0,
        createdAt: NOW,
        updatedAt: NOW,
      })
      await ctx.db.insert('learnLearnerModelProjections', {
        userId: OWNER.tokenIdentifier,
        targetKey: buildConceptTargetKey(c1.conceptId, c1.capabilityId),
        conceptId: c1.conceptId,
        capabilityId: c1.capabilityId,
        modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        knowledgePolicyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
        supportPolicyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
        appliedUseEpoch: 1,
        appliedKnowledgeResetEpoch: 0,
        appliedSupportResetEpoch: 0,
        appliedInvalidationEpoch: 1,
        inputRevision: 1,
        inputDigest: DIGEST_INPUT,
        asOfUtcMs: NOW,
        knowledgeUncertainty: 'ready',
        knowledgeDirection: 'more_passes',
        knowledgePositiveWeightUnits: 2,
        knowledgeNegativeWeightUnits: 0,
        knowledgeFreshWeightUnits: 2,
        knowledgePosteriorMean: 0.75,
        knowledgePosteriorDispersion: 0.2,
        knowledgeGroupCount: 2,
        knowledgeDistinctCaseCount: 2,
        knowledgeFreshDistinctCaseCount: 2,
        knowledgeReasonCode: 'admitted',
        supportAvailability: 'ready',
        supportObservationCount: 2,
        supportHelpObservationCount: 2,
        supportHelpUsedCount: 0,
        supportHelpActionable: false,
        supportErrorObservationCount: 2,
        supportErrorCount: 0,
        supportErrorActionable: false,
        supportConfidencePairCount: 0,
        supportRecurringMisconceptionTags: [],
        supportActionableReasonCodes: [],
        openDisputeCount: 0,
        stale: false,
        createdAt: NOW,
        updatedAt: NOW,
      })
      return { concept1: c1, concept2: c2 }
    })

    const oldObj1Id = f.objectiveIds[0]!
    const oldObj2Id = f.objectiveIds[1]!

    // Approve exact working-depth mapping on objective-1
    const approved1 = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${oldObj1Id}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: oldObj1Id,
      conceptId: concept1.conceptId,
      capabilityId: concept1.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Working-depth mapping on draft objective-1.',
      idempotencyKey: 'approve-draft-obj1',
    })
    if (approved1.status !== 'ok') throw new Error('Expected ok')

    // Propose suggested mapping on objective-2
    const suggested2 = await f.owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${oldObj2Id}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: oldObj2Id,
      conceptId: concept2.conceptId,
      capabilityId: concept2.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'mapper.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: concept2.definitionDigest,
        demandDigest: concept2.demandDigest,
        confidence: 0.88,
      },
      idempotencyKey: 'propose-draft-obj2',
    })
    if (suggested2.status !== 'ok') throw new Error('Expected ok')

    // Replace draft map reusing stableKey 'objective-1' with depth changed 'working' -> 'advanced'
    const replaced = await f.owner.mutation(api.learnV2MapCalibration.replaceDraftMap, {
      blueprintRevisionId: f.blueprintRevisionId,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'replace-draft-depth-change',
      candidate: buildMapEditCandidate(f.sourceSnapshotId, [
        'advanced',
        'working',
        'working',
        'working',
        'working',
        'working',
      ]),
    })
    expect(replaced.status).toBe('map_review')

    const afterReplace = await f.t.run(async (ctx) => {
      const oldMapping1 = await ctx.db.get(approved1.receipt.mappingId)
      const oldMapping2 = await ctx.db.get(suggested2.receipt.mappingId)
      const oldDeps1 = await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('mappingId', approved1.receipt.mappingId),
        )
        .collect()
      const newObjectives = await ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', f.blueprintRevisionId),
        )
        .collect()
      const newObj1 = newObjectives.find(obj => obj.stableKey === 'objective-1')!
      const newObj1Mappings = await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_objectiveId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('objectiveId', newObj1._id),
        )
        .collect()
      const oldSubjectResolution = await resolveApprovedConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
        subjectKey: `objective:${oldObj1Id}`,
      })
      const newSubjectResolution = await resolveApprovedConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
        subjectKey: `objective:${newObj1._id}`,
      })
      const projection = await ctx.db
        .query('learnLearnerModelProjections')
        .withIndex('by_userId_and_targetKey', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('targetKey', buildConceptTargetKey(concept1.conceptId, concept1.capabilityId)),
        )
        .first()
      const modelState = await ctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .first()
      return {
        oldMapping1,
        oldMapping2,
        oldDeps1,
        newObj1,
        newObj1Mappings,
        oldSubjectResolution,
        newSubjectResolution,
        projection,
        modelState,
      }
    })

    // Old draft bindings are revoked via system_invalidation & dependents invalidated
    expect(afterReplace.oldMapping1?.state).toBe('revoked')
    expect(afterReplace.oldMapping1?.authority).toBe('system_invalidation')
    expect(afterReplace.oldMapping2?.state).toBe('revoked')
    expect(afterReplace.oldMapping2?.authority).toBe('system_invalidation')
    expect(afterReplace.oldDeps1.length).toBeGreaterThan(0)
    expect(afterReplace.oldDeps1.every(dep => dep.invalidatedAt !== undefined)).toBe(true)
    expect(afterReplace.projection?.stale).toBe(true)
    expect(afterReplace.modelState?.invalidationEpoch).toBeGreaterThan(1)

    // Reused stableKey='objective-1' with advanced depth NEVER silently inherits old working contract
    expect(afterReplace.newObj1._id).not.toBe(oldObj1Id)
    expect(afterReplace.newObj1.stableKey).toBe('objective-1')
    expect(afterReplace.newObj1.depth).toBe('advanced')
    expect(afterReplace.newObj1Mappings).toHaveLength(0)
    expect(afterReplace.oldSubjectResolution.status).toBe('unmapped')
    expect(afterReplace.newSubjectResolution.status).toBe('unmapped')
  })

  test('5. acceptBlueprintMap NEVER auto-approves suggested concept mappings', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
    })

    const { concept1, concept2 } = await f.t.run(async (ctx) => ({
      concept1: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Suggested Only Concept',
        definition: 'Suggested definition.',
        operation: 'Suggested op',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
      concept2: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Explicit Approved Concept',
        definition: 'Approved definition.',
        operation: 'Approved op',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    }))

    const suggested = await f.owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept1.conceptId,
      capabilityId: concept1.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'mapper.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: concept1.definitionDigest,
        demandDigest: concept1.demandDigest,
        confidence: 0.99,
      },
      idempotencyKey: 'accept-test-suggest-1',
    })
    if (suggested.status !== 'ok') throw new Error('Expected ok')

    const approved = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[1]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[1]!,
      conceptId: concept2.conceptId,
      capabilityId: concept2.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Owner explicitly confirmed exact mapping.',
      idempotencyKey: 'accept-test-approve-2',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')

    const accepted = await f.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
      blueprintRevisionId: f.blueprintRevisionId,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'accept-map-1',
    })
    expect(accepted.status).toBe('accepted')

    const state = await f.t.run(async (ctx) => ({
      suggestedMapping: await ctx.db.get(suggested.receipt.mappingId),
      approvedMapping: await ctx.db.get(approved.receipt.mappingId),
      obj1Resolution: await resolveApprovedConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
        subjectKey: `objective:${f.objectiveIds[0]!}`,
      }),
      obj2Resolution: await resolveApprovedConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
        subjectKey: `objective:${f.objectiveIds[1]!}`,
      }),
    }))

    expect(state.suggestedMapping?.state).toBe('suggested')
    expect(state.suggestedMapping?.authority).toBe('model_suggestion')
    expect(state.obj1Resolution.status).toBe('unmapped')
    expect(state.approvedMapping?.state).toBe('approved')
    expect(state.obj2Resolution.status).toBe('resolved')
  })

  test('6. recordCalibrationAttempt excludes legacy hard-coded usedHint:false/usedReveal:false fallback pins and unverified submissions, while admitting complete verified pins', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'accepted',
      voidStatus: 'calibration',
      objectiveDepths: ['working', 'working', 'working', 'working', 'working', 'working'],
    })

    const { concept1, concept2, concept3 } = await f.t.run(async (ctx) => ({
      concept1: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Legacy Calibration Concept',
        definition: 'Def 1.',
        operation: 'Op 1',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
      concept2: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Unverified Assistance Concept',
        definition: 'Def 2.',
        operation: 'Op 2',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
      concept3: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Verified Calibration Concept',
        definition: 'Def 3.',
        operation: 'Op 3',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    }))

    for (const [idx, concept] of [concept1, concept2, concept3].entries()) {
      const approved = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${f.objectiveIds[idx]!}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        objectiveId: f.objectiveIds[idx]!,
        conceptId: concept.conceptId,
        capabilityId: concept.capabilityId,
        relation: 'exact',
        coveredCriterionKeys: ['system-boundary', 'equation-setup'],
        equivalenceBasis: `Approved calibration mapping ${idx + 1}.`,
        idempotencyKey: `cal-approve-${idx + 1}`,
      })
      if (approved.status !== 'ok') throw new Error('Expected ok')
    }

    async function reserveAndDispatchCalibration(objectiveId: Id<'learnObjectives'>, idempotencyKey: string) {
      const reserved = await f.t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId,
        expectedBlueprintRecordRevision: 1,
        expectedVoidRevision: 2,
        response: 'My calibration answer',
        confidence: 4,
        usedHint: false,
        usedReveal: false,
        idempotencyKey,
      })
      if (reserved.kind !== 'acquired') throw new Error('Expected acquired')
      await f.t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: reserved.jobId,
        leaseToken: reserved.leaseToken,
        expectedRevision: reserved.revision,
      })
      const evidence = await f.t.run(async (ctx) => {
        const excerpt = (await ctx.db.get(f.sourceExcerptId))!
        const snapshot = (await ctx.db.get(f.sourceSnapshotId))!
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(excerpt.excerpt!)))
        const hash = `sha256:${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`
        return {
          sourceSnapshotIds: [snapshot._id],
          contentRevisionPins: [{
            sourceSnapshotId: String(snapshot._id),
            sourceExcerptId: String(excerpt._id),
            locator: excerpt.locator,
            revision: snapshot.revision,
            recordRevision: snapshot.recordRevision ?? 1,
            sourceRevision: snapshot.sourceRevision ?? null,
            evidenceContentHash: hash,
          }],
          verifierVersions: ['learn-v2.calibration-evidence-policy.v1'],
        }
      })
      return { ...reserved, evidence }
    }

    // 6A. Legacy unverified calibration job (hard-coded usedHint:false / usedReveal:false, no submissionId)
    const job1 = await reserveAndDispatchCalibration(f.objectiveIds[0]!, 'cal-legacy-unverified-1')
    const rec1 = await f.t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: f.blueprintRevisionId,
      objectiveId: f.objectiveIds[0]!,
      expectedBlueprintRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'cal-legacy-unverified-1',
      serverScorePercent: 100,
      usedHint: false,
      usedReveal: false,
      confidence: 4,
      rubricVersion: 'learn-v2.assessment.v1',
      response: 'My calibration answer',
      scoringJobId: job1.jobId,
      scoringLeaseToken: job1.leaseToken,
      scoredSourceSnapshotIds: job1.evidence.sourceSnapshotIds,
      scoredContentRevisionPins: job1.evidence.contentRevisionPins,
      scoredVerifierVersions: job1.evidence.verifierVersions,
    })
    expect(rec1.result).toBe('provisionally_known')

    // 6B. Submission with unknown assistance state — MUST be excluded
    const job2 = await reserveAndDispatchCalibration(f.objectiveIds[1]!, 'cal-unknown-assistance-2')
    await f.t.run(async (ctx) => {
      const sub2 = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[1]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        assistanceState: 'unknown',
        idSuffix: '2',
      })
      await ctx.db.patch(job2.jobId, {
        submissionId: sub2.submissionId,
        assessmentOpportunityId: sub2.opportunityId,
      })
    })
    await f.t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: f.blueprintRevisionId,
      objectiveId: f.objectiveIds[1]!,
      expectedBlueprintRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'cal-unknown-assistance-2',
      serverScorePercent: 100,
      usedHint: false,
      usedReveal: false,
      confidence: 4,
      rubricVersion: 'learn-v2.assessment.v1',
      response: 'My calibration answer',
      scoringJobId: job2.jobId,
      scoringLeaseToken: job2.leaseToken,
      scoredSourceSnapshotIds: job2.evidence.sourceSnapshotIds,
      scoredContentRevisionPins: job2.evidence.contentRevisionPins,
      scoredVerifierVersions: job2.evidence.verifierVersions,
    })

    // 6C. Complete verified calibration pins — MUST admit Knowledge observation & stamp hasPhaseEDependencies
    const job3 = await reserveAndDispatchCalibration(f.objectiveIds[2]!, 'cal-verified-complete-3')
    const verifiedSub = await f.t.run(async (ctx) => {
      const sub3 = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[2]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        assistanceState: 'unassisted',
        outsideHelp: 'not_reported',
        priorExposure: 'prospectively_unexposed',
        caseUsageClass: 'instructional',
        validityStatus: 'valid',
        masteryEligible: true,
        idSuffix: '3',
      })
      const executionId = await ctx.db.insert('learnScoringExecutions', {
        ...sub3.base,
        ...sub3.capability,
        evidenceStatus: 'available',
        assessmentOpportunityId: sub3.opportunityId,
        submissionId: sub3.submissionId,
        jobId: job3.jobId,
        dispatchOrdinal: 1,
        leaseIdentityHash: 'lease-hash-3',
        dispatchedAt: NOW,
        responseDigest: sub3.payloadDigest,
        assessmentPins: sub3.assessmentPins,
        scoringBinding: sub3.scoringBinding,
        frozenConfiguration: { digest: DIGEST_INPUT, snapshot: '{}' },
        requestDigest: DIGEST_INPUT,
        requestBytes: 128,
        transportSettingsDigest: DIGEST_INPUT,
        observedIdentity: { status: 'deterministic', engineVersion: 'engine.v1' },
        outcome: 'validated',
        verdict: {
          criterionResults: [
            { key: 'system-boundary', awarded: true },
            { key: 'equation-setup', awarded: true },
          ],
          misconceptionTags: [],
          scorePercent: 100,
          verdictDigest: DIGEST_SCORING,
          responseDigest: sub3.payloadDigest,
        },
        usage: null,
        integrityResult: 'ok',
      })
      await ctx.db.patch(job3.jobId, {
        submissionId: sub3.submissionId,
        assessmentOpportunityId: sub3.opportunityId,
      })
      return { ...sub3, executionId }
    })

    const rec3 = await f.t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      blueprintRevisionId: f.blueprintRevisionId,
      objectiveId: f.objectiveIds[2]!,
      expectedBlueprintRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'cal-verified-complete-3',
      serverScorePercent: 100,
      usedHint: false,
      usedReveal: false,
      confidence: 4,
      rubricVersion: 'learn-v2.assessment.v1',
      response: 'My calibration answer',
      scoringJobId: job3.jobId,
      scoringLeaseToken: job3.leaseToken,
      scoredSourceSnapshotIds: job3.evidence.sourceSnapshotIds,
      scoredContentRevisionPins: job3.evidence.contentRevisionPins,
      scoredVerifierVersions: job3.evidence.verifierVersions,
    })
    expect(rec3.result).toBe('provisionally_known')

    const result = await f.t.run(async (ctx) => ({
      observations: await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect(),
      submission: await ctx.db.get(verifiedSub.submissionId),
      snapshot: await ctx.db.get(f.sourceSnapshotId),
      excerpt: await ctx.db.get(f.sourceExcerptId),
      deps: await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect(),
    }))

    // ONLY the complete verified calibration attempt (6C) produces an observation link!
    expect(result.observations).toHaveLength(1)
    const obs = result.observations[0]!
    expect(obs.useKind).toBe('knowledge')
    expect(obs.status).toBe('admitted')
    expect(obs.submissionId).toBe(verifiedSub.submissionId)
    expect(obs.scoringExecutionId).toBe(verifiedSub.executionId)
    expect(obs.caseId).toBe(verifiedSub.caseId)
    expect(obs.objectiveId).toBe(f.objectiveIds[2])
    expect(obs.passed).toBe(true)
    expect(obs.usedSubstantiveHelp).toBe(false)

    // hasPhaseEDependencies stamped on submission, sourceSnapshot, and sourceExcerpt
    expect(result.submission?.hasPhaseEDependencies).toBe(true)
    expect(result.snapshot?.hasPhaseEDependencies).toBe(true)
    expect(result.excerpt?.hasPhaseEDependencies).toBe(true)
    expect(result.deps.some(d => d.dependencyKind === 'source_snapshot' && d.observationLinkId === obs._id)).toBe(true)
    expect(result.deps.some(d => d.dependencyKind === 'source_excerpt' && d.observationLinkId === obs._id)).toBe(true)
    expect(result.deps.some(d => d.dependencyKind === 'submission' && d.observationLinkId === obs._id)).toBe(true)
  })

  test('7. Adaptive contribution tags stay non-factual (cross_feature_contribution), never produce Knowledge observations, and repeated imports of one canonical assessed result across contributions/threads yield exactly one observation link', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: OWNER.tokenIdentifier,
      enabled: true,
    })
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })

    // Create two Adaptive threads + a chat message source + a canonical assessed submission
    const thread1Res = await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Review momentum concepts',
      outcome: 'Plan practice steps',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'contrib-thread-0001',
    })
    if (thread1Res.kind !== 'created') throw new Error('Expected thread 1')
    await owner.mutation(api.learnAdaptiveClarifications.prepareInitialDecision, {
      threadId: thread1Res.thread.id,
      expectedRevision: 1,
      idempotencyKey: 'contrib-dec-0001',
    })
    await owner.mutation(api.learnAdaptiveRecovery.continueDraft, {
      threadId: thread1Res.thread.id,
      expectedRevision: 2,
      idempotencyKey: 'contrib-cont-0001',
    })

    const thread2Res = await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Review momentum again in thread 2',
      outcome: 'Compare strategies',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'contrib-thread-0002',
    })
    if (thread2Res.kind !== 'created') throw new Error('Expected thread 2')
    await owner.mutation(api.learnAdaptiveClarifications.prepareInitialDecision, {
      threadId: thread2Res.thread.id,
      expectedRevision: 1,
      idempotencyKey: 'contrib-dec-0002',
    })
    await owner.mutation(api.learnAdaptiveRecovery.continueDraft, {
      threadId: thread2Res.thread.id,
      expectedRevision: 2,
      idempotencyKey: 'contrib-cont-0002',
    })

    const seeded = await t.run(async (ctx) => {
      const measurement = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      const conversationId = await ctx.db.insert('conversations', {
        userId: OWNER.tokenIdentifier,
        folderId: measurement.folderId,
        title: 'Study chat',
      })
      const messageId = await ctx.db.insert('messages', {
        userId: OWNER.tokenIdentifier,
        conversationId,
        role: 'user',
        content: 'Can you help me reflect on momentum conservation?',
      })
      const sourceInfo = await loadContributionSource(ctx, OWNER.tokenIdentifier, {
        feature: 'chat',
        id: messageId,
      })
      const concept = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Cross-Feature Momentum',
        definition: 'Linear momentum conservation across contexts.',
        operation: 'Analyze momentum conservation',
        depth: 'working',
        learningVoidId: measurement.learningVoidId,
      })
      return {
        measurement,
        messageId,
        sourceInfo,
        concept,
      }
    })

    // loadContributionSource marks canonical provenance as non-factual cross_feature_contribution
    expect(seeded.sourceInfo).toMatchObject({
      conceptProvenance: {
        canonicalSourceKey: `chat:${seeded.messageId}`,
        subjectKind: 'cross_feature_contribution',
        assessedKnowledgeAuthority: false,
      },
    })

    // Record contributions in BOTH Thread 1 and Thread 2 from the same canonical source
    const contrib1 = await owner.mutation(api.learnAdaptive.recordContribution, {
      threadId: thread1Res.thread.id,
      source: { feature: 'chat', id: String(seeded.messageId), revision: seeded.sourceInfo!.revision },
      contributionKind: 'context',
      classification: 'non_factual',
      metadata: { role: 'background' },
      expectedRevision: 3,
      idempotencyKey: 'contrib-rec-0001',
    })
    if (contrib1.kind !== 'recorded') throw new Error('Expected recorded contrib1')

    const contrib2 = await owner.mutation(api.learnAdaptive.recordContribution, {
      threadId: thread2Res.thread.id,
      source: { feature: 'chat', id: String(seeded.messageId), revision: seeded.sourceInfo!.revision },
      contributionKind: 'context',
      classification: 'non_factual',
      metadata: { role: 'review' },
      expectedRevision: 3,
      idempotencyKey: 'contrib-rec-0002',
    })
    if (contrib2.kind !== 'recorded') throw new Error('Expected recorded contrib2')

    // Tag Contribution 1 as an approved cross_feature_contribution mapping
    const contribMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `contribution:${contrib1.contributionId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      threadId: thread1Res.thread.id,
      contributionId: contrib1.contributionId,
      conceptId: seeded.concept.conceptId,
      capabilityId: seeded.concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Context reference tag on chat contribution.',
      idempotencyKey: 'approve-contrib-tag-1',
    })
    if (contribMapping.status !== 'ok') throw new Error('Expected ok')

    // Convert Contribution 1 to a non-factual activity — must produce ZERO Knowledge observations
    const converted = await owner.mutation(api.learnAdaptive.convertContributionToActivity, {
      threadId: thread1Res.thread.id,
      contributionId: contrib1.contributionId,
      expectedRevision: 3,
      idempotencyKey: 'convert-contrib-0001',
    })
    expect(converted).toMatchObject({ kind: 'ok', value: { activityClass: 'non_factual' } })

    // Approve an assessed exact mapping on the canonical objective
    const objectiveMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${seeded.measurement.scope.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: seeded.measurement.scope.objectiveId,
      conceptId: seeded.concept.conceptId,
      capabilityId: seeded.concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Assessed objective exact mapping.',
      idempotencyKey: 'approve-assessed-obj-1',
    })
    if (objectiveMapping.status !== 'ok') throw new Error('Expected ok')

    const dedupCheck = await t.run(async (ctx) => {
      // 7A. Attempting to emit a Knowledge observation via a cross_feature_contribution mapping is EXCLUDED
      const blockedContext = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contrib1.contributionId,
        mappingId: contribMapping.receipt.mappingId,
        submissionId: seeded.measurement.rows.learnResponses,
        componentKey: 'assessed:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW,
      })

      // 7B. Import canonical assessed result via Contribution 1 (Thread 1) -> admitted once
      const import1 = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contrib1.contributionId,
        mappingId: objectiveMapping.receipt.mappingId,
        submissionId: seeded.measurement.rows.learnResponses,
        scoringExecutionId: seeded.measurement.rows.learnScoringExecutions,
        componentKey: 'assessed:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        sourceSnapshotIds: [seeded.measurement.sourceSnapshotId],
        sourceExcerptIds: [seeded.measurement.sourceExcerptId],
        now: NOW,
      })

      // 7C. Re-import the SAME canonical assessed result via Contribution 2 (Thread 2) -> deduplicated!
      const import2 = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contrib2.contributionId,
        mappingId: objectiveMapping.receipt.mappingId,
        submissionId: seeded.measurement.rows.learnResponses,
        componentKey: 'assessed:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 1000,
      })

      const links = await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_submissionId_and_componentKey', q =>
          q.eq('userId', OWNER.tokenIdentifier)
            .eq('submissionId', seeded.measurement.rows.learnResponses)
            .eq('componentKey', 'assessed:component-1'),
        )
        .collect()
      return { blockedContext, import1, import2, links }
    })

    expect(dedupCheck.blockedContext).toEqual({
      status: 'excluded',
      reasonCode: 'contribution_context_only',
      observationLinkId: null,
      created: false,
    })
    expect(dedupCheck.import1.status).toBe('admitted')
    expect(dedupCheck.import1.created).toBe(true)
    expect(dedupCheck.import2.status).toBe('deduplicated')
    expect(dedupCheck.import2.reasonCode).toBe('canonical_observation_exists')
    expect(dedupCheck.import2.created).toBe(false)
    expect(dedupCheck.import2.observationLinkId).toBe(dedupCheck.import1.observationLinkId)
    expect(dedupCheck.links).toHaveLength(1)
  })

  test('8. source, excerpt, response, and Void purge cleanly invalidate E4-linked dependencies and observations including post-rollback via hasPhaseEDependencies', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'accepted',
      voidStatus: 'calibration',
      objectiveDepths: ['working', 'working', 'working', 'working', 'working', 'working'],
    })

    const { concept1, concept2 } = await f.t.run(async (ctx) => ({
      concept1: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Retention Source Concept',
        definition: 'Source retention concept.',
        operation: 'Retention op 1',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
      concept2: await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Retention Response Concept',
        definition: 'Response retention concept.',
        operation: 'Retention op 2',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    }))

    for (const [idx, concept] of [concept1, concept2].entries()) {
      const approved = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${f.objectiveIds[idx]!}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        objectiveId: f.objectiveIds[idx]!,
        conceptId: concept.conceptId,
        capabilityId: concept.capabilityId,
        relation: 'exact',
        coveredCriterionKeys: ['system-boundary', 'equation-setup'],
        equivalenceBasis: `Retention mapping ${idx + 1}.`,
        idempotencyKey: `ret-approve-${idx + 1}`,
      })
      if (approved.status !== 'ok') throw new Error('Expected ok')
    }

    async function recordVerifiedCalibration(objectiveId: Id<'learnObjectives'>, suffix: string) {
      const reserved = await f.t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId,
        expectedBlueprintRecordRevision: 1,
        expectedVoidRevision: 2,
        response: `Verified answer ${suffix}`,
        confidence: 4,
        usedHint: false,
        usedReveal: false,
        idempotencyKey: `ret-cal-${suffix}`,
      })
      if (reserved.kind !== 'acquired') throw new Error('Expected acquired')
      await f.t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: reserved.jobId,
        leaseToken: reserved.leaseToken,
        expectedRevision: reserved.revision,
      })
      const subAndEvidence = await f.t.run(async (ctx) => {
        const sub = await seedVerifiedCalibrationSubmission(ctx, {
          userId: OWNER.tokenIdentifier,
          learningVoidId: f.learningVoidId,
          blueprintRevisionId: f.blueprintRevisionId,
          objectiveId,
          sourceSnapshotId: f.sourceSnapshotId,
          depth: 'working',
          idSuffix: suffix,
        })
        await ctx.db.patch(reserved.jobId, {
          submissionId: sub.submissionId,
          assessmentOpportunityId: sub.opportunityId,
        })
        const excerpt = (await ctx.db.get(f.sourceExcerptId))!
        const snapshot = (await ctx.db.get(f.sourceSnapshotId))!
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(excerpt.excerpt!)))
        const hash = `sha256:${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`
        return {
          submissionId: sub.submissionId,
          sourceSnapshotIds: [snapshot._id],
          contentRevisionPins: [{
            sourceSnapshotId: String(snapshot._id),
            sourceExcerptId: String(excerpt._id),
            locator: excerpt.locator,
            revision: snapshot.revision,
            recordRevision: snapshot.recordRevision ?? 1,
            sourceRevision: snapshot.sourceRevision ?? null,
            evidenceContentHash: hash,
          }],
          verifierVersions: ['learn-v2.calibration-evidence-policy.v1'],
        }
      })
      await f.t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId,
        expectedBlueprintRecordRevision: 1,
        expectedVoidRevision: 2,
        idempotencyKey: `ret-cal-${suffix}`,
        serverScorePercent: 100,
        usedHint: false,
        usedReveal: false,
        confidence: 4,
        rubricVersion: 'learn-v2.assessment.v1',
        response: `Verified answer ${suffix}`,
        scoringJobId: reserved.jobId,
        scoringLeaseToken: reserved.leaseToken,
        scoredSourceSnapshotIds: subAndEvidence.sourceSnapshotIds,
        scoredContentRevisionPins: subAndEvidence.contentRevisionPins,
        scoredVerifierVersions: subAndEvidence.verifierVersions,
      })
      return subAndEvidence.submissionId
    }

    const submission1Id = await recordVerifiedCalibration(f.objectiveIds[0]!, 'ret-1')
    const submission2Id = await recordVerifiedCalibration(f.objectiveIds[1]!, 'ret-2')

    // SIMULATE PHASE E ROLLBACK: disable conceptIdentity before running retention purges!
    capabilityFlags.conceptIdentity = false

    // 8A. Response copy purge post-rollback invalidates submission2's observation & dependency via hasPhaseEDependencies
    await f.t.mutation(internal.learnV2Retention.purgeResponseCopies, {
      userId: OWNER.tokenIdentifier,
      submissionId: submission2Id,
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)

    const afterResponsePurge = await f.t.run(async (ctx) => ({
      obs2: await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_submissionId_and_componentKey', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', submission2Id),
        )
        .collect(),
      subDeps2: await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_submissionId_and_invalidatedAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', submission2Id),
        )
        .collect(),
      obs1: await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_submissionId_and_componentKey', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', submission1Id),
        )
        .collect(),
    }))
    expect(afterResponsePurge.obs2[0]?.status).toBe('invalidated')
    expect(afterResponsePurge.subDeps2.every(dep => dep.invalidatedAt !== undefined)).toBe(true)
    expect(afterResponsePurge.obs1[0]?.status).toBe('admitted')

    // 8B. Source evidence purge post-rollback invalidates snapshot + excerpt dependencies AND obs1!
    await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: f.sourceIdentityId,
      reason: 'source_deleted',
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)

    const afterSourcePurge = await f.t.run(async (ctx) => ({
      obs1: await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_submissionId_and_componentKey', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('submissionId', submission1Id),
        )
        .collect(),
      snapDeps: await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sourceSnapshotId', f.sourceSnapshotId),
        )
        .collect(),
      excerptDeps: await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('sourceExcerptId', f.sourceExcerptId),
        )
        .collect(),
    }))
    expect(afterSourcePurge.obs1[0]?.status).toBe('invalidated')
    expect(afterSourcePurge.snapDeps.length).toBeGreaterThan(0)
    expect(afterSourcePurge.snapDeps.every(dep => dep.invalidatedAt !== undefined)).toBe(true)
    expect(afterSourcePurge.excerptDeps.length).toBeGreaterThan(0)
    expect(afterSourcePurge.excerptDeps.every(dep => dep.invalidatedAt !== undefined)).toBe(true)

    // 8C. Void deletion post-rollback removes all Void-scoped Concept tables while preserving owner concepts/capabilities
    await f.t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
      userId: OWNER.tokenIdentifier,
      folderId: f.folderId,
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)

    const afterVoidDelete = await f.t.run(async (ctx) => ({
      voidRow: await ctx.db.get(f.learningVoidId),
      voidDeps: await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect(),
      voidObs: await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect(),
      voidMappings: await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect(),
      voidEvents: await ctx.db
        .query('learnConceptMappingEvents')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', f.learningVoidId),
        )
        .collect(),
      ownerConcepts: await ctx.db
        .query('learnConcepts')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .collect(),
      ownerCapabilities: await ctx.db
        .query('learnConceptCapabilities')
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .collect(),
    }))

    expect(afterVoidDelete.voidRow).toBeNull()
    expect(afterVoidDelete.voidDeps).toHaveLength(0)
    expect(afterVoidDelete.voidObs).toHaveLength(0)
    expect(afterVoidDelete.voidMappings).toHaveLength(0)
    expect(afterVoidDelete.voidEvents).toHaveLength(0)
    // Owner-level concepts and capabilities survive Void deletion
    expect(afterVoidDelete.ownerConcepts).toHaveLength(2)
    expect(afterVoidDelete.ownerCapabilities).toHaveLength(2)
  })

  test('9. strict #642 capability-off parity: 0 extra reads and 0 extra writes when conceptIdentity is false', async () => {
    capabilityFlags.conceptIdentity = false
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
    })

    // Fork with capability OFF: verify zero Phase E table reads/writes & zero sourceClonedFromObjectiveId
    const phaseETablesTouched: string[] = []
    const clonedBpId = await f.t.run(async (ctx) => {
      const sourceBp = (await ctx.db.get(f.blueprintRevisionId))!
      const targetId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER.tokenIdentifier,
        blueprintId: sourceBp.blueprintId,
        learningVoidId: sourceBp.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'draft',
        createdAt: NOW + 1000,
        updatedAt: NOW + 1000,
      })

      const rawQuery = ctx.db.query.bind(ctx.db)
      const rawInsert = ctx.db.insert.bind(ctx.db)
      const trackedDb = new Proxy(ctx.db, {
        get(target, prop, receiver) {
          if (prop === 'query') {
            return (table: string) => {
              if (table.startsWith('learnConcept') || table.startsWith('learnLearnerModel')) {
                phaseETablesTouched.push(`query:${table}`)
              }
              return rawQuery(table as never)
            }
          }
          if (prop === 'insert') {
            return (table: string, doc: unknown) => {
              if (table.startsWith('learnConcept') || table.startsWith('learnLearnerModel')) {
                phaseETablesTouched.push(`insert:${table}`)
              }
              return rawInsert(table as never, doc as never)
            }
          }
          return Reflect.get(target, prop, receiver)
        },
      })
      await cloneBlueprintChildren({ ...ctx, db: trackedDb } as MutationCtx, OWNER.tokenIdentifier, sourceBp, targetId)
      return targetId
    })

    expect(phaseETablesTouched).toEqual([])

    const clonedObjs = await f.t.run(ctx =>
      ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', clonedBpId),
        )
        .collect(),
    )
    expect(clonedObjs).toHaveLength(6)
    expect(clonedObjs.every(obj => obj.sourceClonedFromObjectiveId === undefined)).toBe(true)

    // replaceDraftMap & acceptBlueprintMap & recordCalibrationAttempt & loadContributionSource with capability OFF
    await f.owner.mutation(api.learnV2MapCalibration.replaceDraftMap, {
      blueprintRevisionId: clonedBpId,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'off-parity-replace',
      candidate: buildMapEditCandidate(
        (await f.t.run(ctx =>
          ctx.db
            .query('learnSourceSnapshots')
            .withIndex('by_userId_and_blueprintRevisionId', q =>
              q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', clonedBpId),
            )
            .first(),
        ))!._id,
        ['advanced', 'working', 'working', 'working', 'working', 'working'],
      ),
    })

    const offCheck = await f.t.run(async (ctx) => {
      const conversationId = await ctx.db.insert('conversations', {
        userId: OWNER.tokenIdentifier,
        folderId: f.folderId,
        title: 'Off parity chat',
      })
      const messageId = await ctx.db.insert('messages', {
        userId: OWNER.tokenIdentifier,
        conversationId,
        role: 'user',
        content: 'Off parity message',
      })
      const loaded = await loadContributionSource(ctx, OWNER.tokenIdentifier, {
        feature: 'chat',
        id: messageId,
      })
      const concepts = await ctx.db.query('learnConcepts').collect()
      const mappings = await ctx.db.query('learnConceptMappings').collect()
      const obs = await ctx.db.query('learnConceptObservationLinks').collect()
      const deps = await ctx.db.query('learnConceptDependencies').collect()
      return { loaded, concepts, mappings, obs, deps }
    })

    expect(offCheck.loaded).not.toBeNull()
    expect(Object.keys(offCheck.loaded!)).toEqual(['revision'])
    expect(offCheck.concepts).toHaveLength(0)
    expect(offCheck.mappings).toHaveLength(0)
    expect(offCheck.obs).toHaveLength(0)
    expect(offCheck.deps).toHaveLength(0)
  })

  test('10. active mappings, invalidation, calibration, contribution sync, and canonical dedup survive 45+ preceding historical terminal rows', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
    })

    const concept = await f.t.run(ctx =>
      seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Bounded History Concept',
        definition: 'Concept behind extensive revoked/rejected history.',
        operation: 'Apply bounded-history rule',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    )

    // Seed 45 preceding revoked/rejected rows on objective[0] and blueprintRevisionId BEFORE the active approved row
    const seededHistory = await f.t.run(async (ctx) => {
      for (let i = 0; i < 45; i++) {
        const state = i % 2 === 0 ? 'revoked' : 'rejected'
        const authority = state === 'revoked' ? 'system_invalidation' : 'learner_rejection'
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER.tokenIdentifier,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${f.objectiveIds[0]!}`,
          subjectRevision: 1,
          subjectDigest: DIGEST_SUBJECT,
          learningVoidId: f.learningVoidId,
          blueprintRevisionId: f.blueprintRevisionId,
          objectiveId: f.objectiveIds[0]!,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId,
          capabilityDemandDigest: concept.demandDigest,
          relation: 'exact',
          state,
          authority,
          mappingRevision: 1,
          mappingEpoch: 1,
          coveredCriterionKeys: ['system-boundary', 'equation-setup'],
          lastEventSequence: 1,
          createdAt: NOW - 50_000 + i,
          updatedAt: NOW - 50_000 + i,
        })
      }

      // Also seed an obsolete live mapping on the blueprintRevisionId behind the 45 terminal rows
      const obsoleteLiveId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: 'objective:obsolete-removed-draft-obj',
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        equivalenceBasis: 'Obsolete draft mapping behind terminal rows.',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary', 'equation-setup'],
        lastEventSequence: 1,
        createdAt: NOW - 10,
        updatedAt: NOW - 10,
      })
      return { obsoleteLiveId }
    })

    // Approve the live exact mapping AFTER the 45 historical terminal rows
    const liveApproved = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Active exact mapping after 45 terminal rows.',
      idempotencyKey: 'hist-live-approve-1',
    })
    if (liveApproved.status !== 'ok') throw new Error('Expected ok')

    // 10A. bindCommittedBlueprintConceptLineageInTx finds and revokes obsolete live row behind 45 terminal rows
    const bindRes = await f.t.run(ctx =>
      bindCommittedBlueprintConceptLineageInTx(ctx, OWNER.tokenIdentifier, {
        blueprintRevisionId: f.blueprintRevisionId,
        committedObjectiveIds: f.objectiveIds,
        objectiveCount: f.objectiveIds.length,
        maxCriteriaCount: 2,
        now: NOW + 100,
      }),
    )
    expect(bindRes.invalidatedCount).toBe(1)
    const afterBind = await f.t.run(async ctx => ({
      obsolete: await ctx.db.get(seededHistory.obsoleteLiveId),
      live: await ctx.db.get(liveApproved.receipt.mappingId),
    }))
    expect(afterBind.obsolete?.state).toBe('revoked')
    expect(afterBind.live?.state).toBe('approved')

    // 10B. forkBlueprintDraft still inherits the live approved exact mapping behind 45 terminal rows
    const forked = await f.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: f.blueprintRevisionId,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'hist-fork-1',
    })
    const forkedCheck = await f.t.run(async (ctx) => {
      const clonedObjs = await ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .collect()
      const clonedObj0 = clonedObjs.find(o => o.stableKey === 'objective-1')!
      const inherited = await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_subjectKey_and_state', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('subjectKey', `objective:${clonedObj0._id}`).eq('state', 'approved'),
        )
        .collect()
      return { clonedObj0, inherited }
    })
    expect(forkedCheck.inherited).toHaveLength(1)
    expect(forkedCheck.inherited[0]?.authority).toBe('clone_inheritance')

    // 10C. linkVerifiedCalibrationConceptObservationsInTx still finds and admits behind 45 terminal rows
    const calCheck = await f.t.run(async (ctx) => {
      const objective = (await ctx.db.get(f.objectiveIds[0]!))!
      const sub = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        idSuffix: 'hist-cal',
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        type: 'calibration_scoring',
        status: 'running',
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        submissionId: sub.submissionId,
        assessmentOpportunityId: sub.opportunityId,
        idempotencyKey: 'hist-cal-job',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        kind: 'calibration',
        attemptedAt: NOW,
        idempotencyKey: 'hist-cal-attempt-1',
        serverScorePercent: 95,
        confidence: 4,
        usedHint: false,
        usedReveal: false,
        rubricVersion: 'learn-v2.assessment.v1',
      })
      const job = (await ctx.db.get(jobId))!
      const excerpt = (await ctx.db.get(f.sourceExcerptId))!
      const snapshot = (await ctx.db.get(f.sourceSnapshotId))!
      return await linkVerifiedCalibrationConceptObservationsInTx(ctx, OWNER.tokenIdentifier, {
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objective,
        attemptId,
        serverScorePercent: 95,
        confidence: 4,
        scoringJob: job,
        sourceSnapshotIds: [snapshot._id],
        contentRevisionPins: [{
          sourceSnapshotId: String(snapshot._id),
          sourceExcerptId: String(excerpt._id),
          locator: excerpt.locator,
          revision: snapshot.revision,
          recordRevision: snapshot.recordRevision ?? 1,
          sourceRevision: snapshot.sourceRevision ?? null,
          evidenceContentHash: DIGEST_INPUT,
        }],
        now: NOW + 200,
      })
    })
    expect(calCheck.linkedObservationIds).toHaveLength(1)

    // 10D. replaceDraftMap invalidates ALL live mappings behind 45 terminal rows (including >32 live rows across batches)
    await f.t.run(async (ctx) => {
      for (let i = 0; i < 36; i++) {
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER.tokenIdentifier,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${forkedCheck.clonedObj0._id}:extra-${i}`,
          subjectRevision: 1,
          subjectDigest: DIGEST_SUBJECT,
          learningVoidId: f.learningVoidId,
          blueprintRevisionId: forked._id,
          objectiveId: forkedCheck.clonedObj0._id,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId,
          capabilityDemandDigest: concept.demandDigest,
          relation: 'exact',
          state: 'suggested',
          authority: 'model_suggestion',
          modelSuggestion: {
            modelVersion: 'mapper.v1',
            policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
            inputDigest: DIGEST_INPUT,
            definitionDigest: concept.definitionDigest,
            demandDigest: concept.demandDigest,
            confidence: 0.7,
          },
          mappingRevision: 1,
          mappingEpoch: 1,
          coveredCriterionKeys: ['system-boundary'],
          lastEventSequence: 1,
          createdAt: NOW + 300 + i,
          updatedAt: NOW + 300 + i,
        })
      }
    })

    const forkedSnapshot = await f.t.run(ctx =>
      ctx.db
        .query('learnSourceSnapshots')
        .withIndex('by_userId_and_blueprintRevisionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .first(),
    )
    await f.owner.mutation(api.learnV2MapCalibration.replaceDraftMap, {
      blueprintRevisionId: forked._id,
      expectedRecordRevision: 1,
      expectedVoidRevision: 3,
      idempotencyKey: 'hist-replace-draft',
      candidate: buildMapEditCandidate(forkedSnapshot!._id, [
        'advanced', 'working', 'working', 'working', 'working', 'working',
      ]),
    })

    const remainingLiveOnFork = await f.t.run(ctx =>
      ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_blueprintRevisionId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', forked._id),
        )
        .filter(q =>
          q.or(
            q.eq(q.field('state'), 'suggested'),
            q.eq(q.field('state'), 'approved'),
            q.eq(q.field('state'), 'disputed'),
          ),
        )
        .collect(),
    )
    expect(remainingLiveOnFork).toHaveLength(0)

    // 10E. syncConvertedContributionConceptLineageInTx and canonical dedup survive 40+ preceding terminal rows
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const threadRes = await f.owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Check history bounds on contributions',
      outcome: 'Verify live rows found',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'hist-thread-0001',
    })
    if (threadRes.kind !== 'created') throw new Error('Expected thread')
    await f.owner.mutation(api.learnAdaptiveClarifications.prepareInitialDecision, {
      threadId: threadRes.thread.id,
      expectedRevision: 1,
      idempotencyKey: 'hist-decision-0001',
    })
    await f.owner.mutation(api.learnAdaptiveRecovery.continueDraft, {
      threadId: threadRes.thread.id,
      expectedRevision: 2,
      idempotencyKey: 'hist-continue-0001',
    })

    const contribCheck = await f.t.run(async (ctx) => {
      const thread = (await ctx.db.get(threadRes.thread.id))!
      const contribId = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER.tokenIdentifier,
        threadId: thread._id,
        sourceFeature: 'chat',
        sourceIdentity: 'msg-hist-1',
        sourceRevision: 'rev-1',
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: 'chat:msg-hist-1:rev-1',
        classification: 'non_factual',
        idempotencyKeyHash: DIGEST_INPUT,
        requestFingerprint: DIGEST_SUBJECT,
        metadata: { role: 'background' },
        sourceStatus: 'available',
        createdAt: NOW,
      })

      // 45 preceding terminal contribution mappings on threadId + subjectKey
      for (let i = 0; i < 45; i++) {
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER.tokenIdentifier,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          subjectKind: 'cross_feature_contribution',
          subjectKey: `contribution:${contribId}`,
          subjectRevision: 1,
          subjectDigest: DIGEST_SUBJECT,
          threadId: thread._id,
          contributionId: contribId,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId,
          capabilityDemandDigest: concept.demandDigest,
          relation: 'exact',
          state: 'revoked',
          authority: 'system_invalidation',
          mappingRevision: 1,
          mappingEpoch: 1,
          coveredCriterionKeys: ['system-boundary'],
          lastEventSequence: 1,
          createdAt: NOW - 40_000 + i,
          updatedAt: NOW - 40_000 + i,
        })
      }

      // Live contribution mapping after 45 revoked rows
      await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'cross_feature_contribution',
        subjectKey: `contribution:${contribId}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        threadId: thread._id,
        contributionId: contribId,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        equivalenceBasis: 'Live contribution mapping behind 45 revoked rows.',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary'],
        lastEventSequence: 1,
        createdAt: NOW + 1,
        updatedAt: NOW + 1,
      })

      const contribution = (await ctx.db.get(contribId))!
      const syncRes = await syncConvertedContributionConceptLineageInTx(ctx, OWNER.tokenIdentifier, {
        contribution,
        thread,
        now: NOW + 500,
      })

      // Seed 25 invalidated/withdrawn observation links BEFORE an admitted canonical observation
      const sub = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        idSuffix: 'hist-dedup',
      })
      const targetKey = buildConceptTargetKey(concept.conceptId, concept.capabilityId)
      for (let i = 0; i < 25; i++) {
        await ctx.db.insert('learnConceptObservationLinks', {
          userId: OWNER.tokenIdentifier,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId,
          capabilityDemandDigest: concept.demandDigest,
          targetKey,
          mappingId: liveApproved.receipt.mappingId,
          mappingRevision: 1,
          mappingEpoch: 1,
          useKind: 'knowledge',
          status: i % 2 === 0 ? 'invalidated' : 'withdrawn',
          submissionId: sub.submissionId,
          componentKey: 'hist:component-1',
          componentRosterSize: 2,
          passed: true,
          heldOutMeasurement: false,
          knowledgeResetEpoch: 1,
          supportResetEpoch: 1,
          acceptedAt: NOW - 1000 + i,
          availableAt: NOW - 1000 + i,
          createdAt: NOW - 1000 + i,
          invalidatedAt: NOW - 500 + i,
          invalidationReason: 'historical_test_row',
        })
      }

      const firstAdmit = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: liveApproved.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'hist:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 600,
      })
      const secondDedup = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: liveApproved.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'hist:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 700,
      })
      return { syncRes, firstAdmit, secondDedup }
    })

    expect(contribCheck.syncRes.contextMappingCount).toBe(1)
    expect(contribCheck.syncRes.knowledgeObservationCount).toBe(0)
    expect(contribCheck.firstAdmit.status).toBe('admitted')
    expect(contribCheck.secondDedup.status).toBe('deduplicated')
    expect(contribCheck.secondDedup.observationLinkId).toBe(contribCheck.firstAdmit.observationLinkId)
  })

  test('11. standalone Adaptive thread referencing a Void evidenceSnapshotId propagates learningVoidId to source_excerpt deps, stamps hasConceptRecords, and deleteVoidFoundation cleans up both', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
    })
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })

    // Create a standalone Adaptive thread (thread.learningVoidId === undefined)
    const threadRes = await f.owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Standalone thread referencing Void evidence',
      outcome: 'Verify Void deletion removes both snapshot and excerpt dependencies',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'void-prop-thread-1',
    })
    if (threadRes.kind !== 'created') throw new Error('Expected standalone thread')

    const setup = await f.t.run(async (ctx) => {
      const thread = (await ctx.db.get(threadRes.thread.id))!
      expect(thread.learningVoidId).toBeUndefined()

      // Ensure learningVoid.hasConceptRecords starts unset/false
      await ctx.db.patch(f.learningVoidId, { hasConceptRecords: undefined })

      const concept = await seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Standalone Void Evidence Concept',
        definition: 'Concept tagged on standalone thread contribution with Void snapshot.',
        operation: 'Track Void evidence lineage',
        depth: 'working',
        // No learningVoidId on concept/mapping; Void comes solely from evidenceSnapshotId!
      })

      const contribId = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER.tokenIdentifier,
        threadId: thread._id,
        sourceFeature: 'documents',
        sourceIdentity: 'doc-void-1',
        sourceRevision: 'rev-1',
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: 'documents:doc-void-1:rev-1',
        classification: 'non_factual',
        sourceStatus: 'available',
        evidenceSnapshotId: f.sourceSnapshotId,
        idempotencyKeyHash: DIGEST_INPUT,
        requestFingerprint: DIGEST_SUBJECT,
        metadata: { role: 'background' },
        createdAt: NOW,
      })

      const mappingId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'cross_feature_contribution',
        subjectKey: `contribution:${contribId}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        threadId: thread._id,
        contributionId: contribId,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        equivalenceBasis: 'Standalone thread context mapping.',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary'],
        lastEventSequence: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })

      const synced = await syncRecordedContributionConceptLineageInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        threadId: thread._id,
        learningVoidId: undefined,
        evidenceSnapshotId: f.sourceSnapshotId,
        now: NOW + 100,
      })

      const voidAfterSync = await ctx.db.get(f.learningVoidId)
      const depsBeforeDelete = await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('mappingId', mappingId),
        )
        .collect()
      return { synced, voidAfterSync, depsBeforeDelete, mappingId }
    })

    expect(setup.synced.attachedDependencies).toBe(1)
    expect(setup.voidAfterSync?.hasConceptRecords).toBe(true)

    const snapshotDep = setup.depsBeforeDelete.find(d => d.dependencyKind === 'source_snapshot')
    const excerptDep = setup.depsBeforeDelete.find(d => d.dependencyKind === 'source_excerpt')
    expect(snapshotDep?.learningVoidId).toBe(f.learningVoidId)
    expect(excerptDep?.learningVoidId).toBe(f.learningVoidId)

    // Simulate rollback before deleting the Void — hasConceptRecords ensures Void deletion still cleans up BOTH deps!
    capabilityFlags.conceptIdentity = false
    await f.t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
      userId: OWNER.tokenIdentifier,
      folderId: f.folderId,
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)

    const depsAfterDelete = await f.t.run(ctx =>
      ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('mappingId', setup.mappingId),
        )
        .collect(),
    )
    expect(depsAfterDelete).toHaveLength(0)
  })

  test('12. linkCanonicalAssessedResultForContributionInTx validates eligibility BEFORE deduplication and attaches live excerpt for contribution.evidenceSnapshotId', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'accepted',
      voidStatus: 'calibration',
    })
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })

    const threadRes = await f.owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Validate eligibility order and excerpt attachment',
      outcome: 'Verify excluded results never deduplicate',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'elig-order-thread-1',
    })
    if (threadRes.kind !== 'created') throw new Error('Expected thread')

    const concept = await f.t.run(ctx =>
      seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Eligibility Order Concept',
        definition: 'Verifies eligibility runs before canonical dedup.',
        operation: 'Verify eligibility ordering',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    )

    const approved = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Approved exact mapping for eligibility ordering test.',
      idempotencyKey: 'elig-order-approve-1',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')

    // Also create a suggested mapping and a narrower approved mapping for the same (conceptId, capabilityId)
    const suggested = await f.owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[1]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[1]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'mapper.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: concept.definitionDigest,
        demandDigest: concept.demandDigest,
        confidence: 0.9,
      },
      idempotencyKey: 'elig-order-suggest-1',
    })
    if (suggested.status !== 'ok') throw new Error('Expected ok')

    const narrower = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[2]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[2]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'narrower',
      coveredCriterionKeys: ['system-boundary'],
      equivalenceBasis: 'Narrower relation.',
      idempotencyKey: 'elig-order-narrower-1',
    })
    if (narrower.status !== 'ok') throw new Error('Expected ok')

    const check = await f.t.run(async (ctx) => {
      const sub = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        idSuffix: 'elig-order',
      })

      const contribId = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER.tokenIdentifier,
        threadId: threadRes.thread.id,
        sourceFeature: 'documents',
        sourceIdentity: 'doc-elig-1',
        sourceRevision: 'rev-1',
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: 'documents:doc-elig-1:rev-1',
        classification: 'non_factual',
        sourceStatus: 'available',
        evidenceSnapshotId: f.sourceSnapshotId,
        idempotencyKeyHash: DIGEST_INPUT,
        requestFingerprint: DIGEST_SUBJECT,
        metadata: { role: 'background' },
        createdAt: NOW,
      })

      // 12A. Admit initial canonical observation WITHOUT passing sourceExcerptIds — must auto-attach live excerpt!
      const admitted = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: approved.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'elig:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 100,
      })

      const excerptAfterAdmit = await ctx.db.get(f.sourceExcerptId)
      const obsDeps = admitted.observationLinkId
        ? await ctx.db
            .query('learnConceptDependencies')
            .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
              q.eq('userId', OWNER.tokenIdentifier)
                .eq('sourceExcerptId', f.sourceExcerptId)
                .eq('invalidatedAt', undefined),
            )
            .collect()
        : []

      // 12B. Calling again with disqualified pins (unassisted: false / t0Backed: false) MUST exclude, NEVER deduplicate
      const assistedCall = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: approved.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'elig:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: false,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 200,
      })

      const suggestedCall = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: suggested.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'elig:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 300,
      })

      const narrowerCall = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: narrower.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'elig:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 400,
      })

      // Now dispute then revoke the approved mapping and verify calls return excluded (not deduplicated)
      await ctx.db.patch(approved.receipt.mappingId, { state: 'disputed' })
      const disputedCall = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: approved.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'elig:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 500,
      })

      await ctx.db.patch(approved.receipt.mappingId, { state: 'revoked' })
      const revokedCall = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: approved.receipt.mappingId,
        submissionId: sub.submissionId,
        componentKey: 'elig:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 600,
      })

      return {
        admitted,
        excerptAfterAdmit,
        obsDeps,
        assistedCall,
        suggestedCall,
        narrowerCall,
        disputedCall,
        revokedCall,
      }
    })

    expect(check.admitted.status).toBe('admitted')
    expect(check.excerptAfterAdmit?.hasPhaseEDependencies).toBe(true)
    expect(check.obsDeps.some(d => d.observationLinkId === check.admitted.observationLinkId)).toBe(true)

    expect(check.assistedCall).toMatchObject({ status: 'excluded', reasonCode: 'assisted_excluded', observationLinkId: null })
    expect(check.suggestedCall).toMatchObject({ status: 'excluded', reasonCode: 'mapping_not_approved', observationLinkId: null })
    expect(check.narrowerCall).toMatchObject({ status: 'excluded', reasonCode: 'mapping_not_exact', observationLinkId: null })
    expect(check.disputedCall).toMatchObject({ status: 'excluded', reasonCode: 'mapping_disputed', observationLinkId: null })
    expect(check.revokedCall).toMatchObject({ status: 'excluded', reasonCode: 'mapping_revoked', observationLinkId: null })
  })

  test('13. clone inheritance deduplicates duplicate (conceptId, capabilityId) targets across subjectKeys and blocks inheritance when coverage changes', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'map_review',
      voidStatus: 'map_review',
    })

    const concept = await f.t.run(ctx =>
      seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Clone Dedup & Coverage Concept',
        definition: 'Verifies targetKey deduplication and coverage guard.',
        operation: 'Check clone dedup & coverage',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    )

    // Approve two exact mappings for the SAME sourceObjectiveId & (conceptId, capabilityId) under two distinct subjectKeys
    const approvedPrimary = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Primary exact mapping.',
      idempotencyKey: 'dedup-clone-primary',
    })
    if (approvedPrimary.status !== 'ok') throw new Error('Expected ok')

    const approvedAlias = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}:alias`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Duplicate targetKey under distinct subjectKey.',
      idempotencyKey: 'dedup-clone-alias',
    })
    if (approvedAlias.status !== 'ok') throw new Error('Expected ok')

    const check = await f.t.run(async (ctx) => {
      const sourceBp = (await ctx.db.get(f.blueprintRevisionId))!
      const sourceObj = (await ctx.db.get(f.objectiveIds[0]!))!

      const targetBp1Id = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER.tokenIdentifier,
        blueprintId: sourceBp.blueprintId,
        learningVoidId: f.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'draft',
        createdAt: NOW + 1000,
        updatedAt: NOW + 1000,
      })
      const targetSameCoverageId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: targetBp1Id,
        stableKey: sourceObj.stableKey,
        order: sourceObj.order,
        title: sourceObj.title,
        capability: sourceObj.capability,
        depth: sourceObj.depth,
        coverage: sourceObj.coverage,
        assessmentContract: sourceObj.assessmentContract,
        sourceClonedFromObjectiveId: sourceObj._id,
      })
      const targetSameObj = (await ctx.db.get(targetSameCoverageId))!

      // 13A. Duplicate (conceptId, capabilityId) across distinct subjectKeys inherits ONCE and counts duplicate in skippedCount
      const dedupResult = await inheritConceptMappingsForClonedObjectiveInTx(ctx, OWNER.tokenIdentifier, {
        sourceObjective: sourceObj,
        targetObjective: targetSameObj,
        targetBlueprintRecordRevision: 1,
        learningVoidId: f.learningVoidId,
        now: NOW + 1000,
      })

      // 13B. Changed coverage ('strong' -> 'partial') blocks inheritance completely
      const targetChangedCoverageId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: targetBp1Id,
        stableKey: 'objective-coverage-changed',
        order: 99,
        title: sourceObj.title,
        capability: sourceObj.capability,
        depth: sourceObj.depth,
        coverage: 'partial',
        assessmentContract: sourceObj.assessmentContract,
        sourceClonedFromObjectiveId: sourceObj._id,
      })
      const targetChangedObj = (await ctx.db.get(targetChangedCoverageId))!
      const coverageBlocked = await inheritConceptMappingsForClonedObjectiveInTx(ctx, OWNER.tokenIdentifier, {
        sourceObjective: sourceObj,
        targetObjective: targetChangedObj,
        targetBlueprintRecordRevision: 1,
        learningVoidId: f.learningVoidId,
        now: NOW + 1001,
      })

      return { dedupResult, coverageBlocked }
    })

    expect(check.dedupResult.inheritedMappingIds).toHaveLength(1)
    expect(check.dedupResult.skippedCount).toBe(1)

    expect(check.coverageBlocked.inheritedMappingIds).toHaveLength(0)
    expect(check.coverageBlocked.skippedCount).toBe(2)
  })

  test('14. bindCommittedBlueprintConceptLineageInTx enforces <=15 unique committedObjectiveIds and filters out kept rows; linkCanonicalAssessedResultForContributionInTx fails closed on scope-pin mismatch before dedup', async () => {
    capabilityFlags.conceptIdentity = true
    const f = await setupBlueprintFixture({
      blueprintStatus: 'accepted',
      voidStatus: 'calibration',
    })
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })

    const threadRes = await f.owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, {
      need: 'Verify commit filter exclusion and scope mismatch fail-closed',
      outcome: 'Ensure mismatched mappings never deduplicate',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'scope-mismatch-thread-1',
    })
    if (threadRes.kind !== 'created') throw new Error('Expected thread')

    const concept = await f.t.run(ctx =>
      seedConceptAndCapability(ctx, OWNER.tokenIdentifier, {
        label: 'Scope Pin & Commit Bound Concept',
        definition: 'Tests unique committedObjectiveIds bound and scope mismatch before dedup.',
        operation: 'Validate scope pins before dedup',
        depth: 'working',
        learningVoidId: f.learningVoidId,
      }),
    )

    // 14A. Reject >15 unique committedObjectiveIds even when objectiveCount <= 15
    await expect(f.t.run(async (ctx) => {
      const extraObjectiveIds: Id<'learnObjectives'>[] = [...f.objectiveIds]
      for (let i = extraObjectiveIds.length; i < 16; i++) {
        const id = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId: f.blueprintRevisionId,
          stableKey: `extra-bound-${i}`,
          order: 100 + i,
          title: `Extra ${i}`,
          depth: 'working',
          coverage: 'strong',
        })
        extraObjectiveIds.push(id)
      }
      return await bindCommittedBlueprintConceptLineageInTx(ctx, OWNER.tokenIdentifier, {
        blueprintRevisionId: f.blueprintRevisionId,
        committedObjectiveIds: extraObjectiveIds,
        objectiveCount: 6,
        maxCriteriaCount: 2,
        now: NOW,
      })
    })).rejects.toThrow(/exceeds hard bound of 15 objectives/)

    // 14B. Scope-pin mismatches fail closed BEFORE canonical dedup
    const approved = await f.owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${f.objectiveIds[0]!}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: f.objectiveIds[0]!,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Valid exact mapping on Void 1.',
      idempotencyKey: 'scope-mismatch-approve-1',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')

    const scopeCheck = await f.t.run(async (ctx) => {
      const sub1 = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[0]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        idSuffix: 'scope-1',
      })
      const sub2 = await seedVerifiedCalibrationSubmission(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.blueprintRevisionId,
        objectiveId: f.objectiveIds[1]!,
        sourceSnapshotId: f.sourceSnapshotId,
        depth: 'working',
        idSuffix: 'scope-2',
      })
      const contribId = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER.tokenIdentifier,
        threadId: threadRes.thread.id,
        sourceFeature: 'documents',
        sourceIdentity: 'doc-scope-1',
        sourceRevision: 'rev-1',
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: 'documents:doc-scope-1:rev-1',
        classification: 'non_factual',
        sourceStatus: 'available',
        idempotencyKeyHash: DIGEST_INPUT,
        requestFingerprint: DIGEST_SUBJECT,
        metadata: { role: 'background' },
        createdAt: NOW,
      })

      // First admit canonical observation for sub1
      const first = await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
        contributionId: contribId,
        mappingId: approved.receipt.mappingId,
        submissionId: sub1.submissionId,
        componentKey: 'scope:component-1',
        componentRosterSize: 2,
        useKind: 'knowledge',
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: NOW + 100,
      })

      // Create an assessed_response_component mapping pinned to sub2 (NOT sub1) for the SAME (conceptId, capabilityId)
      const wrongSubmissionMappingId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'assessed_response_component',
        subjectKey: `submission:${sub2.submissionId}:component:scope:component-1`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        learningVoidId: f.learningVoidId,
        submissionId: sub2.submissionId,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        equivalenceBasis: 'Pinned to sub2.',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary'],
        lastEventSequence: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })

      // Create a second Void and a mapping pinned to that different Void for the SAME (conceptId, capabilityId)
      const otherFolderId = await ctx.db.insert('folders', {
        userId: OWNER.tokenIdentifier,
        name: 'Other Void Folder',
        color: '#3b82f6',
        documentCount: 0,
      })
      const otherVoidId = await ctx.db.insert('learningVoids', {
        userId: OWNER.tokenIdentifier,
        folderId: otherFolderId,
        title: 'Other Void',
        status: 'map_review',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const wrongVoidMappingId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER.tokenIdentifier,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:other-void-obj`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        learningVoidId: otherVoidId,
        conceptId: concept.conceptId,
        conceptRevision: 1,
        capabilityId: concept.capabilityId,
        capabilityDemandDigest: concept.demandDigest,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        equivalenceBasis: 'Pinned to other Void.',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['system-boundary'],
        lastEventSequence: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })

      let wrongSubmissionError: string | null = null
      try {
        await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
          contributionId: contribId,
          mappingId: wrongSubmissionMappingId,
          submissionId: sub1.submissionId,
          componentKey: 'scope:component-1',
          componentRosterSize: 2,
          useKind: 'knowledge',
          passed: true,
          heldOutMeasurement: false,
          acceptedAt: NOW,
          availableAt: NOW,
          assessedCapability: true,
          t0Backed: true,
          unassisted: true,
          serverScoredValid: true,
          completePins: true,
          caseClean: true,
          now: NOW + 200,
        })
      } catch (err) {
        wrongSubmissionError = err instanceof Error ? err.message : String(err)
      }

      let wrongVoidError: string | null = null
      try {
        await linkCanonicalAssessedResultForContributionInTx(ctx, OWNER.tokenIdentifier, {
          contributionId: contribId,
          mappingId: wrongVoidMappingId,
          submissionId: sub1.submissionId,
          componentKey: 'scope:component-1',
          componentRosterSize: 2,
          useKind: 'knowledge',
          passed: true,
          heldOutMeasurement: false,
          acceptedAt: NOW,
          availableAt: NOW,
          assessedCapability: true,
          t0Backed: true,
          unassisted: true,
          serverScoredValid: true,
          completePins: true,
          caseClean: true,
          now: NOW + 300,
        })
      } catch (err) {
        wrongVoidError = err instanceof Error ? err.message : String(err)
      }

      return { first, wrongSubmissionError, wrongVoidError }
    })

    expect(scopeCheck.first.status).toBe('admitted')
    expect(scopeCheck.wrongSubmissionError).toMatch(/Submission does not match assessed_response_component mapping submissionId/)
    expect(scopeCheck.wrongVoidError).toMatch(/Mapping learningVoidId does not match submission learningVoidId/)
  })
})

test('computeObjectiveSubjectDigest stays deterministic across key orderings', () => {
  const digestA = computeObjectiveSubjectDigest({
    title: 'Momentum',
    capability: 'Compute velocity',
    depth: 'working',
    assessmentContract: ASSESSMENT_CONTRACT,
  })
  const digestB = computeObjectiveSubjectDigest({
    title: 'Momentum',
    capability: 'Compute velocity',
    depth: 'working',
    assessmentContract: {
      passingScorePercent: 80,
      criteria: [...ASSESSMENT_CONTRACT.criteria],
      instructions: ASSESSMENT_CONTRACT.instructions,
      responseFormat: ASSESSMENT_CONTRACT.responseFormat,
      kind: ASSESSMENT_CONTRACT.kind,
      version: ASSESSMENT_CONTRACT.version,
    },
  })
  expect(digestA).toBe(digestB)
  expect(digestA).toMatch(/^sha256:[a-f0-9]{64}$/)
})
