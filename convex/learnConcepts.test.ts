/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_CONCEPT_IDENTITY_LIMITS,
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  validateConceptMapping,
} from '../shared/learn-concept-identity'
import {
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
  ensureCapabilityContractInTx,
  inheritApprovedConceptMappingInTx,
  linkConceptObservationForOwnerInTx,
  resolveApprovedConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const capabilityFlags = vi.hoisted(() => ({ conceptIdentity: false }))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...original,
    LEARN_PHASE_E_CAPABILITIES: Object.freeze({
      ...original.LEARN_PHASE_E_CAPABILITIES,
      get conceptIdentity() {
        return capabilityFlags.conceptIdentity
      },
    }),
  }
})

const modules = import.meta.glob('./**/*.ts')

const OWNER_A = 'https://concepts.example|owner-a'
const OWNER_B = 'https://concepts.example|owner-b'
const NOW = 1_750_000_000_000
const DIGEST_SUBJECT = `sha256:${'1'.repeat(64)}`
const DIGEST_SUBJECT_2 = `sha256:${'2'.repeat(64)}`
const DIGEST_INPUT = `sha256:${'3'.repeat(64)}`
const DIGEST_SCORING = `sha256:${'4'.repeat(64)}`
const DIGEST_BRIEF = `sha256:${'5'.repeat(64)}`

afterEach(() => {
  capabilityFlags.conceptIdentity = false
  vi.useRealTimers()
})

async function seedOwnerFixture(ctx: MutationCtx, userId: string) {
  await ctx.db.insert('users', {
    tokenIdentifier: userId,
    name: `Learner ${userId}`,
  })
  const measurement = await seedMeasurementStorage(ctx, userId)
  const objective = (await ctx.db.get(measurement.scope.objectiveId))!
  await ctx.db.patch(objective._id, {
    stableKey: 'objective-1',
    depth: 'foundational',
    assessmentContract: {
      version: 'learn-v2.assessment.v2',
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Apply momentum conservation with units and boundary justification.',
      passingScorePercent: 80,
      criteria: [
        { key: 'system-boundary', description: 'Identifies isolated boundary', weightPercent: 20 },
        { key: 'equation-setup', description: 'Sets up conservation equation', weightPercent: 40 },
        { key: 'numeric-units', description: 'Computes accurate result with units', weightPercent: 40 },
      ],
      essentialCriterionKeys: ['system-boundary', 'equation-setup'],
    },
  })

  const threadId = await ctx.db.insert('learningThreads', {
    userId,
    learningVoidId: measurement.scope.learningVoidId,
    authorityKind: 'standalone',
    originalNeed: 'Understand momentum conservation',
    outcomeProvenance: 'need_fallback',
    intent: 'understand',
    availableTime: '25',
    sourceScope: { kind: 'none' },
    evidenceState: 'none',
    lifecycle: 'ready',
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
  })

  const contributionId = await ctx.db.insert('learningThreadContributions', {
    userId,
    threadId,
    sourceFeature: 'chat',
    sourceIdentity: 'chat-msg-1',
    sourceRevision: `sha256:${'a'.repeat(64)}`,
    contributionKind: 'context',
    provenanceVersion: 'learn-adaptive.contribution.v1',
    provenanceKey: `contrib:${userId}:chat-msg-1`,
    classification: 'non_factual',
    idempotencyKeyHash: `sha256:${'b'.repeat(64)}`,
    requestFingerprint: `sha256:${'c'.repeat(64)}`,
    metadata: {},
    sourceStatus: 'available',
    createdAt: NOW,
  })

  const attemptId = await ctx.db.insert('masteryAttempts', {
    userId,
    blueprintRevisionId: measurement.scope.blueprintRevisionId,
    objectiveId: measurement.scope.objectiveId,
    studySessionId: measurement.studySessionId,
    kind: 'independent_application',
    attemptedAt: NOW,
    idempotencyKey: `attempt-${userId}`,
    serverScorePercent: 90,
    usedHint: false,
    usedReveal: false,
  })

  await ctx.db.insert('masteryRecords', {
    userId,
    blueprintRevisionId: measurement.scope.blueprintRevisionId,
    objectiveId: measurement.scope.objectiveId,
    scopeKey: `${userId}:${measurement.scope.blueprintRevisionId}:${measurement.scope.objectiveId}`,
    state: 'independent',
    recordRevision: 1,
    lastAttemptAt: NOW,
    lastAttemptId: attemptId,
    updatedAt: NOW,
  })

  return {
    ...measurement,
    learningVoidId: measurement.scope.learningVoidId,
    blueprintRevisionId: measurement.scope.blueprintRevisionId,
    objectiveId: measurement.scope.objectiveId,
    submissionId: measurement.rows.learnResponses,
    scoringExecutionId: measurement.rows.learnScoringExecutions,
    attemptId,
    caseId: measurement.rows.learnAssessmentCases,
    exposureId: measurement.rows.learnAssessmentExposures,
    studySessionId: measurement.studySessionId,
    studyPlanRevisionId: measurement.scope.contextPins.studyPlanRevisionId,
    threadId,
    contributionId,
  }
}

async function seedBriefSnapshot(
  ctx: MutationCtx,
  fixture: Awaited<ReturnType<typeof seedOwnerFixture>>,
  userId: string,
  status: 'frozen' | 'consumed',
  options: { withModelContext?: boolean, withQueuedJob?: boolean } = {},
) {
  const jobId = options.withQueuedJob
    ? await ctx.db.insert('learnJobs', {
        userId,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        studyPlanRevisionId: fixture.studyPlanRevisionId,
        studySessionId: fixture.studySessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: `brief-job-${status}-${Math.random()}`,
        createdAt: NOW,
        updatedAt: NOW,
      })
    : undefined

  const snapshotId = await ctx.db.insert('learnLearnerBriefSnapshots', {
    userId,
    learningVoidId: fixture.learningVoidId,
    blueprintRevisionId: fixture.blueprintRevisionId,
    blueprintRecordRevision: 1,
    studyPlanRevisionId: fixture.studyPlanRevisionId,
    studySessionId: fixture.studySessionId,
    primaryObjectiveId: fixture.objectiveId,
    ...(jobId ? { generationJobId: jobId } : {}),
    version: 'learn-v2.learner-brief.v1',
    asOfUtcMs: NOW,
    recentWindowCutoffUtcMs: NOW - 30 * 86_400_000,
    purpose: 'first_lesson',
    followUpReason: 'initial_sequence',
    workload: 'standard',
    effectiveScheduledMinutes: 25,
    retrievalStatus: 'not_applicable_no_prior_teaching',
    retrievalMarker: 'no_prior_target',
    staleContext: false,
    measurementContextWithheld: false,
    catalogRevision: 1,
    historyCoverageWatermark: 'watermark.v1',
    selectedPins: {
      sourceSnapshotPins: [],
      observationSubmissionIds: [fixture.submissionId],
      priorContentPins: [],
      preferencePins: [],
      omissions: [],
    },
    policyVersions: {
      briefVersion: 'learn-v2.learner-brief.v1',
      generationPayloadVersion: 'learn-v2.generation-minimized-payload.v1',
      freshnessVersion: 'learn-v2.generation-freshness.v1',
      reconciliationVersion: 'learn-v2.generation-reconciliation.v1',
      misconceptionTaxonomyVersion: 'adaptive-misconception.v1',
      richContentVersion: 'learn.rich-content.v1',
    },
    commandIntentDigest: DIGEST_BRIEF,
    briefDigest: DIGEST_BRIEF,
    executionInputDigest: DIGEST_BRIEF,
    status,
    ...(options.withModelContext
      ? {
          modelContextVersion: 'learn-v2.learner-brief-model-context.v1' as const,
          modelContextDigest: DIGEST_BRIEF,
          modelContextExpiryAt: NOW + 86_400_000,
          modelContextReasonCode: 'included' as const,
        }
      : {}),
    createdAt: NOW,
    updatedAt: NOW,
  })

  const depId = await ctx.db.insert('learnLearnerBriefDependencies', {
    userId,
    learningVoidId: fixture.learningVoidId,
    briefSnapshotId: snapshotId,
    studySessionId: fixture.studySessionId,
    ...(jobId ? { generationJobId: jobId } : {}),
    dependencyKind: 'response',
    submissionId: fixture.submissionId,
    pinnedRevision: 1,
    createdAt: NOW,
  })

  return { snapshotId, depId, jobId }
}

describe('Phase E3 Concept Identity — capability-off parity (#642)', () => {
  test('all 10 public endpoints return allowlisted disabled response with 0 documents read and 0 documents written when capability is off', async () => {
    capabilityFlags.conceptIdentity = false
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    // Seed a concept, capability, and mapping directly in DB to verify even with
    // existing rows and valid IDs, flag-off executes 0 doc reads and 0 doc writes.
    const seeded = await t.run(async (ctx) => {
      const created = await createOrUpdateConceptInTx(ctx, OWNER_A, {
        mode: 'create',
        label: 'Momentum Conservation',
        canonicalDefinition: 'Total linear momentum in an isolated system remains constant.',
        initialCapability: { operation: 'Apply momentum conservation', depth: 'working' },
        now: NOW,
      })
      const mappingId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER_A,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${fixture.objectiveId}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId: fixture.objectiveId,
        conceptId: created.conceptId,
        conceptRevision: 1,
        capabilityId: created.capabilityId!,
        capabilityDemandDigest: created.capabilityDemandDigest!,
        relation: 'exact',
        state: 'suggested',
        authority: 'model_suggestion',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: [],
        lastEventSequence: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      return { conceptId: created.conceptId, capabilityId: created.capabilityId!, mappingId }
    })

    const expectedDisabled = {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'disabled',
      reasonCodes: ['disabled'],
    }

    const measureMutation = async <Args extends Record<string, unknown>>(
      fn: Parameters<typeof owner.mutation>[0],
      args: Args,
      expectZeroQueries: boolean,
    ) => {
      return await owner.mutation(async (ctx) => {
        const result = await ctx.runMutation(fn as never, args as never)
        const meta = await ctx.meta.getTransactionMetrics()
        expect(result).toEqual(expectedDisabled)
        expect(meta.documentsRead.used).toBe(0)
        expect(meta.documentsWritten.used).toBe(0)
        if (expectZeroQueries) expect(meta.databaseQueries.used).toBe(0)
        return result
      })
    }

    const measureQuery = async <Args extends Record<string, unknown>>(
      fn: Parameters<typeof owner.query>[0],
      args: Args,
    ) => {
      return await owner.query(async (ctx) => {
        const result = await ctx.runQuery(fn as never, args as never)
        const meta = await ctx.meta.getTransactionMetrics()
        expect(result).toEqual(expectedDisabled)
        expect(meta.documentsRead.used).toBe(0)
        expect(meta.documentsWritten.used).toBe(0)
        expect(meta.databaseQueries.used).toBe(0)
        return result
      })
    }

    await measureMutation(api.learnConcepts.createConcept, {
      label: 'Disabled test',
      canonicalDefinition: 'Should not write.',
    }, true)
    await measureMutation(api.learnConcepts.renameConcept, {
      conceptId: seeded.conceptId,
      expectedRevision: 1,
      label: 'Renamed while off',
    }, true)
    await measureMutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: seeded.conceptId,
      capabilityId: seeded.capabilityId,
      relation: 'exact',
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: DIGEST_SUBJECT,
        demandDigest: DIGEST_SCORING,
        confidence: 0.9,
      },
      idempotencyKey: 'off-propose',
    }, false)
    await measureMutation(api.learnConcepts.approveConceptMapping, {
      mappingId: seeded.mappingId,
      expectedMappingRevision: 1,
      equivalenceBasis: 'Disabled check',
      idempotencyKey: 'off-approve',
    }, false)
    await measureMutation(api.learnConcepts.rejectConceptMapping, {
      mappingId: seeded.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'off-reject',
    }, false)
    await measureMutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: seeded.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'off-dispute',
    }, false)
    await measureMutation(api.learnConcepts.revokeConceptMapping, {
      mappingId: seeded.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'off-revoke',
    }, false)
    await measureMutation(api.learnConcepts.correctConceptMapping, {
      mappingId: seeded.mappingId,
      expectedMappingRevision: 1,
      replacements: [{
        conceptId: seeded.conceptId,
        capabilityId: seeded.capabilityId,
        relation: 'related',
      }],
      idempotencyKey: 'off-correct',
    }, false)
    await measureQuery(api.learnConcepts.listOwnerConcepts, {})
    await measureQuery(api.learnConcepts.getConceptMappingsForSubject, {
      subjectKey: `objective:${fixture.objectiveId}`,
    })

    // Unauthenticated callers also receive the disabled response without touching DB.
    expect(await t.query(api.learnConcepts.listOwnerConcepts, {})).toEqual(expectedDisabled)
  })
})

describe('Phase E3 Concept Identity — Concept & Capability Contracts (#473)', () => {
  test('rename preserves conceptId via immutable revisions while meaning change creates a new conceptId with explicit relation', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const created = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Linear Momentum',
      aliases: ['p = mv'],
      canonicalDefinition: 'Product of mass and velocity conserved in an isolated mechanical system.',
      disambiguators: ['classical mechanics'],
      inclusions: ['1D elastic collisions'],
      exclusions: ['relativistic momentum'],
      learningVoidId: fixture.learningVoidId,
      initialCapability: {
        operation: 'State linear momentum conservation',
      },
    })
    expect(created.status).toBe('ok')
    if (created.status !== 'ok') throw new Error('Expected ok')
    expect(created.kind).toBe('created')
    expect(created.revision).toBe(1)
    expect(created.capabilityId).toBeDefined()

    // Verify presence flags set on both user and Void, and missing depth/demand stored as 'unknown'
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A)).unique())!
      expect(user.hasConceptRecords).toBe(true)
      const voidRow = (await ctx.db.get(fixture.learningVoidId))!
      expect(voidRow.hasConceptRecords).toBe(true)
      const cap = (await ctx.db.get(created.capabilityId!))!
      expect(cap.depth).toBe('unknown')
      expect(cap.transferDemand).toBe('unknown')
      expect(cap.permittedSupport).toBe('unknown')
      expect(cap.coverageSummary).toBe('unknown')
      expect(cap.responseRequirement).toBe('unknown')
    })

    // Rename preserves conceptId and definitionDigest, appends immutable revision 2
    const renamed = await owner.mutation(api.learnConcepts.renameConcept, {
      conceptId: created.conceptId,
      expectedRevision: 1,
      label: 'Conservation of Linear Momentum',
      aliases: ['momentum conservation', 'p = mv'],
    })
    expect(renamed.status).toBe('ok')
    if (renamed.status !== 'ok') throw new Error('Expected ok')
    expect(renamed.kind).toBe('renamed')
    expect(renamed.conceptId).toBe(created.conceptId)
    expect(renamed.revision).toBe(2)
    expect(renamed.definitionDigest).toBe(created.definitionDigest)

    // Optimistic revision conflict on rename fails closed
    await expect(owner.mutation(api.learnConcepts.renameConcept, {
      conceptId: created.conceptId,
      expectedRevision: 1,
      label: 'Stale Rename',
    })).rejects.toThrow('Optimistic concept revision conflict')

    // Meaning change with unchanged definition is rejected
    await expect(owner.mutation(api.learnConcepts.createConcept, {
      label: 'Angular Momentum',
      canonicalDefinition: 'Product of mass and velocity conserved in an isolated mechanical system.',
      disambiguators: ['classical mechanics'],
      inclusions: ['1D elastic collisions'],
      exclusions: ['relativistic momentum'],
      supersedesConceptId: created.conceptId,
      relationToPrior: 'related',
      expectedPriorRevision: 2,
    })).rejects.toThrow('Meaning change requires an updated semantic definition')

    // True meaning change creates a NEW conceptId and supersedes old concept while keeping old history intact
    const meaningChanged = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Relativistic Four-Momentum',
      canonicalDefinition: 'Lorentz-covariant energy-momentum four-vector conserved in special relativity.',
      disambiguators: ['special relativity'],
      inclusions: ['high-energy collisions'],
      supersedesConceptId: created.conceptId,
      relationToPrior: 'broader',
      expectedPriorRevision: 2,
      markPriorSuperseded: true,
    })
    expect(meaningChanged.status).toBe('ok')
    if (meaningChanged.status !== 'ok') throw new Error('Expected ok')
    expect(meaningChanged.kind).toBe('meaning_changed')
    expect(meaningChanged.conceptId).not.toBe(created.conceptId)
    expect(meaningChanged.previousConceptId).toBe(created.conceptId)
    expect(meaningChanged.relationToPrior).toBe('broader')

    await t.run(async (ctx) => {
      const oldRevisions = await ctx.db
        .query('learnConceptRevisions')
        .withIndex('by_userId_and_conceptId_and_revision', q =>
          q.eq('userId', OWNER_A).eq('conceptId', created.conceptId),
        )
        .collect()
      expect(oldRevisions.map(r => [r.revision, r.changeKind, r.label])).toEqual([
        [1, 'created', 'Linear Momentum'],
        [2, 'renamed', 'Conservation of Linear Momentum'],
        [3, 'superseded', 'Conservation of Linear Momentum'],
      ])
      const oldConcept = (await ctx.db.get(created.conceptId))!
      expect(oldConcept.status).toBe('superseded')
      expect(oldConcept.supersededByConceptId).toBe(meaningChanged.conceptId)
      const newConcept = (await ctx.db.get(meaningChanged.conceptId))!
      expect(newConcept.supersedesConceptId).toBe(created.conceptId)
    })
  })

  test('same stableKey with changed depth (foundational -> advanced) creates distinct Capability Contract and blocks clone inheritance', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const fixtureA = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))
    await t.run(ctx => seedOwnerFixture(ctx, OWNER_B))

    const result = await t.run(async (ctx) => {
      const conceptA = await createOrUpdateConceptInTx(ctx, OWNER_A, {
        mode: 'create',
        label: 'Conservation of Momentum',
        canonicalDefinition: 'Total momentum is conserved in closed systems.',
        now: NOW,
      })
      const conceptB = await createOrUpdateConceptInTx(ctx, OWNER_B, {
        mode: 'create',
        label: 'Conservation of Momentum',
        canonicalDefinition: 'Total momentum is conserved in closed systems.',
        now: NOW,
      })
      // Zero cross-owner dedup
      expect(conceptA.conceptId).not.toBe(conceptB.conceptId)

      const foundational = await ensureCapabilityContractInTx(ctx, OWNER_A, {
        conceptId: conceptA.conceptId,
        contract: {
          operation: 'Compute final velocity in 1D collision',
          depth: 'foundational',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          scoringDemandDigest: DIGEST_SCORING,
          criterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
        },
        now: NOW,
      })
      const foundationalReplay = await ensureCapabilityContractInTx(ctx, OWNER_A, {
        conceptId: conceptA.conceptId,
        contract: {
          operation: '  Compute   final velocity in 1D collision  ',
          depth: 'foundational',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          scoringDemandDigest: DIGEST_SCORING,
          criterionKeys: ['numeric-units', 'system-boundary', 'equation-setup'],
        },
        now: NOW + 1000,
      })
      expect(foundational.created).toBe(true)
      expect(foundationalReplay.created).toBe(false)
      expect(foundationalReplay.capabilityId).toBe(foundational.capabilityId)

      const advanced = await ensureCapabilityContractInTx(ctx, OWNER_A, {
        conceptId: conceptA.conceptId,
        contract: {
          operation: 'Compute final velocity in 1D collision',
          depth: 'advanced',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          scoringDemandDigest: DIGEST_SCORING,
          criterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
        },
        now: NOW + 2000,
      })
      expect(advanced.created).toBe(true)
      expect(advanced.capabilityId).not.toBe(foundational.capabilityId)
      expect(advanced.demandDigest).not.toBe(foundational.demandDigest)

      // Different owner gets distinct capabilityId (zero cross-owner dedup)
      const ownerBCap = await ensureCapabilityContractInTx(ctx, OWNER_B, {
        conceptId: conceptB.conceptId,
        contract: {
          operation: 'Compute final velocity in 1D collision',
          depth: 'foundational',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          scoringDemandDigest: DIGEST_SCORING,
          criterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
        },
        now: NOW,
      })
      expect(ownerBCap.capabilityId).not.toBe(foundational.capabilityId)

      // Create second objective with SAME stableKey='objective-1' but advanced depth
      const clonedObjSameDemandId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: fixtureA.blueprintRevisionId,
        stableKey: 'objective-1',
        sourceClonedFromObjectiveId: fixtureA.objectiveId,
        order: 2,
        title: 'Momentum (clone unchanged)',
        depth: 'foundational',
      })
      const replacedObjAdvancedId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: fixtureA.blueprintRevisionId,
        stableKey: 'objective-1',
        sourceClonedFromObjectiveId: fixtureA.objectiveId,
        order: 3,
        title: 'Momentum (advanced)',
        depth: 'advanced',
      })

      return {
        conceptId: conceptA.conceptId,
        foundational,
        advanced,
        clonedObjSameDemandId,
        replacedObjAdvancedId,
      }
    })

    // Approve foundational mapping on objective 1
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const approved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixtureA.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixtureA.objectiveId,
      conceptId: result.conceptId,
      capabilityId: result.foundational.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
      equivalenceBasis: 'Owner confirmed foundational collision demand.',
      idempotencyKey: 'approve-foundational-1',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')

    // Exact clone with unchanged demand inherits approved mapping with clone_inheritance
    const inherited = await t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approved.receipt.mappingId,
      sourceObjectiveId: fixtureA.objectiveId,
      targetObjectiveId: result.clonedObjSameDemandId,
      targetSubjectKey: `objective:${result.clonedObjSameDemandId}`,
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT,
      targetDemandDigest: result.foundational.demandDigest,
      idempotencyKey: 'clone-unchanged-1',
      now: NOW + 5000,
    }))
    expect(inherited.state).toBe('approved')
    expect(inherited.reasonCode).toBe('clone_inherited_unchanged_demand')

    // Same stableKey with changed depth (advanced) MUST fail clone inheritance
    await expect(t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approved.receipt.mappingId,
      sourceObjectiveId: fixtureA.objectiveId,
      targetObjectiveId: result.replacedObjAdvancedId,
      targetSubjectKey: `objective:${result.replacedObjAdvancedId}`,
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT_2,
      targetDemandDigest: result.advanced.demandDigest,
      idempotencyKey: 'clone-changed-depth',
      now: NOW + 6000,
    }))).rejects.toThrow('objective depth changed')

    // Same depth but changed demand digest MUST also fail clone inheritance
    await expect(t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approved.receipt.mappingId,
      sourceObjectiveId: fixtureA.objectiveId,
      targetObjectiveId: result.clonedObjSameDemandId,
      targetSubjectKey: `objective:${result.clonedObjSameDemandId}:changed-demand`,
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT_2,
      targetDemandDigest: result.advanced.demandDigest,
      idempotencyKey: 'clone-changed-demand-same-depth',
      now: NOW + 7000,
    }))).rejects.toThrow('assessment or capability demand changed')
  })
})

describe('Phase E3 Concept Identity — Mapping Authority, Transitivity, Idempotency & Bounds (#473)', () => {
  test('model suggestion cannot auto-approve, rejects transitive exactness, and requires explicit owner approval', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const created = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Newton Third Law',
      canonicalDefinition: 'For every action force there is an equal and opposite reaction force.',
      initialCapability: {
        operation: 'Identify force pairs',
        depth: 'working',
        criterionKeys: ['system-boundary', 'equation-setup'],
      },
    })
    if (created.status !== 'ok') throw new Error('Expected ok')

    // Model suggestion with stale/mismatched definitionDigest is rejected
    await expect(owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'classifier.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: DIGEST_SCORING, // mismatched!
        demandDigest: created.capabilityDemandDigest!,
        confidence: 0.99,
      },
      idempotencyKey: 'bad-suggestion-digest',
    })).rejects.toThrow('definitionDigest does not match')

    // Valid model suggestion stays 'suggested' even at confidence 0.99
    const proposed = await owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'classifier.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: created.definitionDigest,
        demandDigest: created.capabilityDemandDigest!,
        confidence: 0.99,
      },
      idempotencyKey: 'propose-1',
    })
    if (proposed.status !== 'ok') throw new Error('Expected ok')
    expect(proposed.receipt.state).toBe('suggested')
    expect(proposed.receipt.replayed).toBe(false)

    // Replay same idempotencyKey + same payload returns exact same safe receipt
    const proposedReplay = await owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'classifier.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: created.definitionDigest,
        demandDigest: created.capabilityDemandDigest!,
        confidence: 0.99,
      },
      idempotencyKey: 'propose-1',
    })
    if (proposedReplay.status !== 'ok') throw new Error('Expected ok')
    expect(proposedReplay.receipt.replayed).toBe(true)
    expect(proposedReplay.receipt.mappingId).toBe(proposed.receipt.mappingId)
    expect(proposedReplay.receipt.sequence).toBe(proposed.receipt.sequence)

    // Same idempotencyKey + CHANGED payload conflicts cleanly
    await expect(owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'related', // changed!
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      modelSuggestion: {
        modelVersion: 'classifier.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: created.definitionDigest,
        demandDigest: created.capabilityDemandDigest!,
        confidence: 0.99,
      },
      idempotencyKey: 'propose-1',
    })).rejects.toThrow('Idempotency key conflict')

    // Suggested mapping is NOT resolved as active approved exact and CANNOT admit Knowledge observation
    const unresolvedWhileSuggested = await t.run(ctx =>
      resolveApprovedConceptMappingInTx(ctx, OWNER_A, { subjectKey: `objective:${fixture.objectiveId}` }),
    )
    expect(unresolvedWhileSuggested.status).toBe('unmapped')

    const obsWhileSuggested = await t.run(ctx => linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
      mappingId: proposed.receipt.mappingId,
      useKind: 'knowledge',
      submissionId: fixture.submissionId,
      scoringExecutionId: fixture.scoringExecutionId,
      attemptId: fixture.attemptId,
      caseId: fixture.caseId,
      componentKey: 'comp-1',
      componentRosterSize: 1,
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
    }))
    expect(obsWhileSuggested).toEqual({
      status: 'excluded',
      reasonCode: 'mapping_not_approved',
      observationLinkId: null,
      created: false,
    })

    // Exact approval without equivalenceBasis fails
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: proposed.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'approve-missing-basis',
    })).rejects.toThrow('equivalence basis')

    // Optimistic revision conflict on approval fails
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: proposed.receipt.mappingId,
      expectedMappingRevision: 99,
      equivalenceBasis: 'Confirmed.',
      idempotencyKey: 'approve-wrong-rev',
    })).rejects.toThrow('Optimistic mapping revision conflict')

    // Explicit learner approval succeeds
    const approved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: proposed.receipt.mappingId,
      expectedMappingRevision: 1,
      equivalenceBasis: 'Owner verified force-pair rubric matches capability contract.',
      idempotencyKey: 'approve-1',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')
    expect(approved.receipt.state).toBe('approved')
    expect(approved.receipt.mappingRevision).toBe(2)

    const resolvedNow = await t.run(ctx =>
      resolveApprovedConceptMappingInTx(ctx, OWNER_A, { subjectKey: `objective:${fixture.objectiveId}` }),
    )
    expect(resolvedNow.status).toBe('resolved')

    // Zero transitive exactness:
    // 1. validateConceptMapping forbids transitivelyDerived: true
    expect(() => validateConceptMapping({
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      conceptId: created.conceptId,
      conceptRevision: 1,
      capabilityId: created.capabilityId!,
      capabilityDemandDigest: created.capabilityDemandDigest!,
      relation: 'exact',
      state: 'approved',
      authority: 'learner_approval',
      transitivelyDerived: true,
      equivalenceBasis: 'Transitive chain',
    })).toThrow()

    // 2. Approved 'related' mapping on contribution subject never resolves as exact
    const relatedApproved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `contribution:${fixture.contributionId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT_2,
      contributionId: fixture.contributionId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'related',
      idempotencyKey: 'approve-related-contrib',
    })
    if (relatedApproved.status !== 'ok') throw new Error('Expected ok')
    const contribResolution = await t.run(ctx =>
      resolveApprovedConceptMappingInTx(ctx, OWNER_A, { subjectKey: `contribution:${fixture.contributionId}` }),
    )
    expect(contribResolution.status).toBe('unmapped')

    // Rejecting a fresh suggestion transitions cleanly to 'rejected'
    const secondCap = await t.run(ctx => ensureCapabilityContractInTx(ctx, OWNER_A, {
      conceptId: created.conceptId,
      contract: { operation: 'Explain action-reaction', depth: 'foundational' },
      now: NOW,
    }))
    const secondProposed = await owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: secondCap.capabilityId,
      relation: 'narrower',
      modelSuggestion: {
        modelVersion: 'classifier.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: created.definitionDigest,
        demandDigest: secondCap.demandDigest,
        confidence: 0.65,
      },
      idempotencyKey: 'propose-2',
    })
    if (secondProposed.status !== 'ok') throw new Error('Expected ok')
    const rejected = await owner.mutation(api.learnConcepts.rejectConceptMapping, {
      mappingId: secondProposed.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'reject-2',
    })
    if (rejected.status !== 'ok') throw new Error('Expected ok')
    expect(rejected.receipt.state).toBe('rejected')
  })

  test('enforces hard bounds (<= 8 links/subject, <= 8 criteria, <= 15 objectives) and rejects partial criterion coverage on exact mappings', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const created = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Bounded Concept',
      canonicalDefinition: 'Tests hard bounds and exact criterion coverage.',
      initialCapability: {
        operation: 'Apply full 3-criterion rubric',
        depth: 'working',
        criterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
      },
    })
    if (created.status !== 'ok') throw new Error('Expected ok')

    // Partial criterion coverage (missing 'numeric-units') MUST fail for relation 'exact'
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Partial coverage attempt',
      idempotencyKey: 'partial-exact-fail',
    })).rejects.toThrow('Partial criterion coverage')

    // Unknown criterion key not in objective rubric MUST fail
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'narrower',
      coveredCriterionKeys: ['nonexistent-criterion'],
      idempotencyKey: 'unknown-criterion-fail',
    })).rejects.toThrow('not present on the pinned objective rubric')

    // Partial criterion coverage IS allowed for 'narrower' (and cannot admit Knowledge observations)
    const partialNarrower = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: created.capabilityId,
      relation: 'narrower',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      idempotencyKey: 'partial-narrower-ok',
    })
    expect(partialNarrower.status).toBe('ok')

    // > 8 rubric criteria on Capability Contract fails
    await expect(t.run(ctx => ensureCapabilityContractInTx(ctx, OWNER_A, {
      conceptId: created.conceptId,
      contract: {
        operation: 'Too many criteria',
        criterionKeys: ['c-1', 'c-2', 'c-3', 'c-4', 'c-5', 'c-6', 'c-7', 'c-8', 'c-9'],
      },
      now: NOW,
    }))).rejects.toThrow()

    // <= 8 capability links per subject: create 7 more (total 8), then 9th fails
    const extraCaps = await t.run(async (ctx) => {
      const ids: Id<'learnConceptCapabilities'>[] = []
      for (let i = 1; i <= LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject; i++) {
        const cap = await ensureCapabilityContractInTx(ctx, OWNER_A, {
          conceptId: created.conceptId,
          contract: { operation: `Capability op ${i}`, depth: 'working' },
          now: NOW + i,
        })
        ids.push(cap.capabilityId)
      }
      return ids
    })

    for (let i = 0; i < 7; i++) {
      const res = await owner.mutation(api.learnConcepts.approveConceptMapping, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${fixture.objectiveId}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        objectiveId: fixture.objectiveId,
        conceptId: created.conceptId,
        capabilityId: extraCaps[i]!,
        relation: 'related',
        idempotencyKey: `bound-link-${i}`,
      })
      expect(res.status).toBe('ok')
    }

    // 9th link on the same subject MUST fail
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: extraCaps[7]!,
      relation: 'related',
      idempotencyKey: 'bound-link-9-fail',
    })).rejects.toThrow('hard bound of 8 capability links')

    // > 15 objectives per Blueprint MUST fail
    await t.run(async (ctx) => {
      for (let order = 2; order <= 16; order++) {
        await ctx.db.insert('learnObjectives', {
          userId: OWNER_A,
          blueprintRevisionId: fixture.blueprintRevisionId,
          order,
          title: `Extra objective ${order}`,
          depth: 'working',
        })
      }
    })
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: 'objective:overflow-bp',
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: created.conceptId,
      capabilityId: extraCaps[7]!,
      relation: 'related',
      idempotencyKey: 'bp-16-objectives-fail',
    })).rejects.toThrow('hard bound of 15 objectives')
  })

  test('denies foreign owners on every mutation and isolates every query', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const ownerA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const ownerB = t.withIdentity({ tokenIdentifier: OWNER_B })
    const fixtureA = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))
    const fixtureB = await t.run(ctx => seedOwnerFixture(ctx, OWNER_B))

    const conceptA = await ownerA.mutation(api.learnConcepts.createConcept, {
      label: 'Owner A Concept',
      canonicalDefinition: 'Belongs exclusively to Owner A.',
      initialCapability: { operation: 'Apply A', depth: 'working' },
    })
    if (conceptA.status !== 'ok') throw new Error('Expected ok')

    const conceptB = await ownerB.mutation(api.learnConcepts.createConcept, {
      label: 'Owner B Concept',
      canonicalDefinition: 'Belongs exclusively to Owner B.',
      initialCapability: { operation: 'Apply B', depth: 'working' },
    })
    if (conceptB.status !== 'ok') throw new Error('Expected ok')

    const mappingA = await ownerA.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixtureA.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixtureA.objectiveId,
      conceptId: conceptA.conceptId,
      capabilityId: conceptA.capabilityId,
      relation: 'exact',
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: conceptA.definitionDigest,
        demandDigest: conceptA.capabilityDemandDigest!,
        confidence: 0.85,
      },
      idempotencyKey: 'owner-a-propose',
    })
    if (mappingA.status !== 'ok') throw new Error('Expected ok')

    // Foreign owner denied on every mutation targeting Owner A's records
    await expect(ownerB.mutation(api.learnConcepts.renameConcept, {
      conceptId: conceptA.conceptId,
      expectedRevision: 1,
      label: 'Hijacked',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.createConcept, {
      label: 'Foreign supersede',
      canonicalDefinition: 'Attempted foreign supersession.',
      supersedesConceptId: conceptA.conceptId,
      relationToPrior: 'related',
      expectedPriorRevision: 1,
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixtureA.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixtureA.objectiveId, // Owner A's objective!
      conceptId: conceptB.conceptId,
      capabilityId: conceptB.capabilityId,
      relation: 'exact',
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: conceptB.definitionDigest,
        demandDigest: conceptB.capabilityDemandDigest!,
        confidence: 0.8,
      },
      idempotencyKey: 'foreign-obj-propose',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: mappingA.receipt.mappingId,
      expectedMappingRevision: 1,
      equivalenceBasis: 'Hijack approval',
      idempotencyKey: 'foreign-approve',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.rejectConceptMapping, {
      mappingId: mappingA.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'foreign-reject',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: mappingA.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'foreign-dispute',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.revokeConceptMapping, {
      mappingId: mappingA.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'foreign-revoke',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(ownerB.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: mappingA.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [{
        conceptId: conceptB.conceptId,
        capabilityId: conceptB.capabilityId,
        relation: 'related',
      }],
      idempotencyKey: 'foreign-correct',
    })).rejects.toThrow('not found for authenticated owner')

    await expect(t.run(ctx => linkConceptObservationForOwnerInTx(ctx, OWNER_B, {
      mappingId: mappingA.receipt.mappingId,
      useKind: 'knowledge',
      submissionId: fixtureB.submissionId,
      componentKey: 'comp-1',
      componentRosterSize: 1,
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
    }))).rejects.toThrow('not found for authenticated owner')

    // Queries strictly isolate owner records
    const listB = await ownerB.query(api.learnConcepts.listOwnerConcepts, {})
    if (listB.status !== 'ok') throw new Error('Expected ok')
    expect(listB.concepts.map(c => c.conceptId)).toEqual([conceptB.conceptId])

    const subjectMappingsB = await ownerB.query(api.learnConcepts.getConceptMappingsForSubject, {
      subjectKey: `objective:${fixtureA.objectiveId}`,
    })
    if (subjectMappingsB.status !== 'ok') throw new Error('Expected ok')
    expect(subjectMappingsB.mappings).toEqual([])
    expect(subjectMappingsB.resolutionStatus).toBe('unmapped')

    // Unauthenticated callers fail closed when capability is enabled
    await expect(t.query(api.learnConcepts.listOwnerConcepts, {})).rejects.toThrow('Unauthenticated')
  })
})

describe('Phase E3 Concept Identity — Split/Merge, Races, Reversal/Rebuild & Exposure Invariance (#473)', () => {
  test('dispute/revocation invalidates dependencies, projections, and future Briefs while preserving consumed Briefs, attempts, mastery, and case exposures; supports deterministic reversal and rebuild', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const concept = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Energy Conservation',
      canonicalDefinition: 'Mechanical energy is conserved when only conservative forces act.',
      initialCapability: {
        operation: 'Apply energy conservation',
        depth: 'working',
        criterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
      },
    })
    if (concept.status !== 'ok') throw new Error('Expected ok')

    const approved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup', 'numeric-units'],
      equivalenceBasis: 'Owner confirmed energy conservation mapping.',
      idempotencyKey: 'energy-approve-1',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')

    // Capture immutable baseline snapshots of attempt, mastery, response, case, and exposure tombstone
    const baseline = await t.run(async (ctx) => {
      const targetKey = buildConceptTargetKey(concept.conceptId, concept.capabilityId!)
      const modelStateId = await ctx.db.insert('learnLearnerModelState', {
        userId: OWNER_A,
        policyVersion: 'learn-v2.learner-model.v1',
        enabled: true,
        useEpoch: 1,
        knowledgeResetEpoch: 0,
        supportResetEpoch: 0,
        invalidationEpoch: 0,
        appliedInvalidationEpoch: 0,
        stateRevision: 1,
        lastEventSequence: 0,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const projectionId = await ctx.db.insert('learnLearnerModelProjections', {
        userId: OWNER_A,
        targetKey,
        conceptId: concept.conceptId,
        capabilityId: concept.capabilityId!,
        modelPolicyVersion: 'learn-v2.learner-model.v1',
        knowledgePolicyVersion: 'learn-v2.knowledge-estimate.v1',
        supportPolicyVersion: 'learn-v2.support-estimate.v1',
        appliedUseEpoch: 1,
        appliedKnowledgeResetEpoch: 0,
        appliedSupportResetEpoch: 0,
        appliedInvalidationEpoch: 0,
        inputRevision: 1,
        inputDigest: DIGEST_BRIEF,
        asOfUtcMs: NOW,
        knowledgeUncertainty: 'ready',
        knowledgeDirection: 'more_passes',
        knowledgePositiveWeightUnits: 6720,
        knowledgeNegativeWeightUnits: 0,
        knowledgeFreshWeightUnits: 6720,
        knowledgePosteriorMean: 0.75,
        knowledgePosteriorDispersion: 0.0375,
        knowledgeGroupCount: 2,
        knowledgeDistinctCaseCount: 2,
        knowledgeFreshDistinctCaseCount: 2,
        knowledgeReasonCode: 'ready',
        supportAvailability: 'unknown',
        supportObservationCount: 0,
        supportHelpObservationCount: 0,
        supportHelpUsedCount: 0,
        supportHelpActionable: false,
        supportErrorObservationCount: 0,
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

      const frozenBrief = await seedBriefSnapshot(ctx, fixture, OWNER_A, 'frozen', {
        withModelContext: true,
        withQueuedJob: true,
      })
      const consumedBrief = await seedBriefSnapshot(ctx, fixture, OWNER_A, 'consumed', {
        withModelContext: true,
      })

      // Link canonical observation + verify canonical dedup across repeated imports
      const obs1 = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: approved.receipt.mappingId,
        expectedMappingRevision: 1,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        attemptId: fixture.attemptId,
        caseId: fixture.caseId,
        componentKey: 'full-objective',
        componentRosterSize: 1,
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
      expect(obs1.status).toBe('admitted')

      // Repeated import of the SAME canonical (submissionId, resultId, componentKey) via another thread deduplicates!
      const obsDup = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: approved.receipt.mappingId,
        expectedMappingRevision: 1,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        attemptId: fixture.attemptId,
        caseId: fixture.caseId,
        threadId: fixture.threadId,
        componentKey: 'full-objective',
        componentRosterSize: 1,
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
        now: NOW + 50,
      })
      expect(obsDup.status).toBe('deduplicated')
      expect(obsDup.observationLinkId).toBe(obs1.observationLinkId)

      return {
        modelStateId,
        projectionId,
        frozenBrief,
        consumedBrief,
        obs1Id: obs1.observationLinkId!,
        attemptBefore: await ctx.db.get(fixture.attemptId),
        masteryBefore: await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', OWNER_A)).collect(),
        responseBefore: await ctx.db.get(fixture.submissionId),
        caseBefore: await ctx.db.get(fixture.caseId),
        exposureBefore: await ctx.db.get(fixture.exposureId),
      }
    })

    // Dispute immediately invalidates dependencies, observation links, projections, learner model epoch, and future frozen Brief
    const disputed = await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: approved.receipt.mappingId,
      expectedMappingRevision: 1,
      reasonCode: 'rubric_scope_disputed',
      idempotencyKey: 'dispute-1',
    })
    if (disputed.status !== 'ok') throw new Error('Expected ok')
    expect(disputed.receipt.state).toBe('disputed')
    expect(disputed.invalidation).toMatchObject({
      invalidatedObservationLinks: 1,
      invalidatedProjections: 1,
      invalidatedBriefSnapshots: 1,
      learnerModelEpochAdvanced: true,
    })

    await t.run(async (ctx) => {
      const obs = (await ctx.db.get(baseline.obs1Id))!
      expect(obs.status).toBe('disputed')
      expect(obs.invalidationReason).toBe('mapping_disputed')

      const proj = (await ctx.db.get(baseline.projectionId))!
      expect(proj.stale).toBe(true)
      expect(proj.knowledgeUncertainty).toBe('unavailable')
      expect(proj.knowledgeDirection).toBe('none')

      const state = (await ctx.db.get(baseline.modelStateId))!
      expect(state.invalidationEpoch).toBe(1)

      const frozen = (await ctx.db.get(baseline.frozenBrief.snapshotId))!
      expect(frozen.status).toBe('invalidated')
      expect(frozen.invalidationReason).toBe('authority_changed')
      const frozenDep = (await ctx.db.get(baseline.frozenBrief.depId))!
      expect(frozenDep.invalidatedAt).toBeDefined()
      const queuedJob = (await ctx.db.get(baseline.frozenBrief.jobId!))!
      expect(queuedJob.status).toBe('blocked')
      expect(queuedJob.terminalReason).toBe('stale_brief_input')

      // Already-started ('consumed') Brief is strictly preserved!
      const consumed = (await ctx.db.get(baseline.consumedBrief.snapshotId))!
      expect(consumed.status).toBe('consumed')
      expect(consumed.invalidatedAt).toBeUndefined()

      // Concurrent observation race with stale expectedMappingRevision fails closed
      const raced = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: approved.receipt.mappingId,
        expectedMappingRevision: 1, // stale!
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        attemptId: fixture.attemptId,
        caseId: fixture.caseId,
        componentKey: 'full-objective',
        componentRosterSize: 1,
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
      })
      expect(raced).toEqual({
        status: 'excluded',
        reasonCode: 'mapping_revision_changed',
        observationLinkId: null,
        created: false,
      })

      // Even with current revision 2, disputed mapping cannot admit observations
      const blockedWhileDisputed = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: approved.receipt.mappingId,
        expectedMappingRevision: 2,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        attemptId: fixture.attemptId,
        caseId: fixture.caseId,
        componentKey: 'full-objective',
        componentRosterSize: 1,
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
      })
      expect(blockedWhileDisputed.status).toBe('excluded')
      expect(blockedWhileDisputed.reasonCode).toBe('mapping_disputed')
    })

    // Revoke the disputed mapping -> upgrades disputed observation link to invalidated
    const revoked = await owner.mutation(api.learnConcepts.revokeConceptMapping, {
      mappingId: approved.receipt.mappingId,
      expectedMappingRevision: 2,
      idempotencyKey: 'revoke-after-dispute',
    })
    if (revoked.status !== 'ok') throw new Error('Expected ok')
    expect(revoked.receipt.state).toBe('revoked')

    // Deterministic reversal: re-approving creates a NEW approval event referencing the revocation event
    const reversed = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: approved.receipt.mappingId,
      expectedMappingRevision: 3,
      equivalenceBasis: 'Re-verified equivalence after rubric audit.',
      reasonCode: 'revocation_reversed',
      idempotencyKey: 'reverse-revocation-1',
    })
    if (reversed.status !== 'ok') throw new Error('Expected ok')
    expect(reversed.receipt.state).toBe('approved')
    expect(reversed.receipt.mappingRevision).toBe(4)
    expect(reversed.receipt.mappingEpoch).toBe(4)

    // Deterministic rebuild admits a fresh observation link pinned to the new mappingEpoch=4
    const rebuilt = await t.run(async (ctx) => {
      const events = await ctx.db
        .query('learnConceptMappingEvents')
        .withIndex('by_userId_and_mappingId_and_sequence', q =>
          q.eq('userId', OWNER_A).eq('mappingId', approved.receipt.mappingId),
        )
        .collect()
      expect(events.map(e => [e.sequence, e.eventKind, e.nextState])).toEqual([
        [1, 'approved', 'approved'],
        [2, 'disputed', 'disputed'],
        [3, 'revoked', 'revoked'],
        [4, 'approved', 'approved'],
      ])
      expect(events[3]!.supersededEventId).toBe(events[2]!._id)

      const rebuiltObs = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: approved.receipt.mappingId,
        expectedMappingRevision: 4,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        attemptId: fixture.attemptId,
        caseId: fixture.caseId,
        componentKey: 'full-objective',
        componentRosterSize: 1,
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
        now: NOW + 10_000,
      })
      expect(rebuiltObs.status).toBe('admitted')
      expect(rebuiltObs.observationLinkId).not.toBe(baseline.obs1Id)
      const freshLink = (await ctx.db.get(rebuiltObs.observationLinkId!))!
      expect(freshLink.mappingEpoch).toBe(4)
      expect(freshLink.mappingRevision).toBe(4)

      // Original attempt, scope mastery, response, case, and exposure tombstone are BIT-FOR-BIT UNCHANGED!
      expect(await ctx.db.get(fixture.attemptId)).toEqual(baseline.attemptBefore)
      expect(await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', OWNER_A)).collect()).toEqual(baseline.masteryBefore)
      expect(await ctx.db.get(fixture.submissionId)).toEqual(baseline.responseBefore)
      expect(await ctx.db.get(fixture.caseId)).toEqual(baseline.caseBefore)
      expect(await ctx.db.get(fixture.exposureId)).toEqual(baseline.exposureBefore)
      return freshLink
    })
    expect(rebuilt.status).toBe('admitted')
  })

  test('split/merge correction appends replacement mappings under new epoch without aggregate score inheritance or exposure mutation', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    // Bundled concept -> split into Child A (system-boundary) and Child B (equation-setup)
    const bundled = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Bundled Collision Modeling',
      canonicalDefinition: 'Combines boundary identification and equation setup.',
      initialCapability: {
        operation: 'Model collision',
        depth: 'working',
        criterionKeys: ['system-boundary', 'equation-setup'],
      },
    })
    const childA = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Isolated System Boundary',
      canonicalDefinition: 'Identify external forces and system boundary.',
      initialCapability: {
        operation: 'Identify boundary',
        depth: 'working',
        criterionKeys: ['system-boundary'],
      },
    })
    const childB = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Conservation Equation Setup',
      canonicalDefinition: 'Write initial and final momentum balance.',
      initialCapability: {
        operation: 'Set up conservation equation',
        depth: 'working',
        criterionKeys: ['equation-setup'],
      },
    })
    if (bundled.status !== 'ok' || childA.status !== 'ok' || childB.status !== 'ok') {
      throw new Error('Expected ok')
    }

    const bundledMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: bundled.conceptId,
      capabilityId: bundled.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Initial bundled mapping.',
      idempotencyKey: 'bundled-approve',
    })
    if (bundledMapping.status !== 'ok') throw new Error('Expected ok')

    const exposureBefore = await t.run(ctx => ctx.db.get(fixture.exposureId))

    // Split correction revokes bundled mapping and appends 2 child exact component mappings under mappingEpoch=2
    const corrected = await owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: bundledMapping.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [
        {
          conceptId: childA.conceptId,
          capabilityId: childA.capabilityId,
          relation: 'exact',
          coveredCriterionKeys: ['system-boundary'],
          equivalenceBasis: 'Individually assessed system-boundary criterion.',
        },
        {
          conceptId: childB.conceptId,
          capabilityId: childB.capabilityId,
          relation: 'exact',
          coveredCriterionKeys: ['equation-setup'],
          equivalenceBasis: 'Individually assessed equation-setup criterion.',
        },
      ],
      reasonCode: 'split_bundled_concept',
      idempotencyKey: 'split-correction-1',
    })
    if (corrected.status !== 'ok') throw new Error('Expected ok')
    expect(corrected.revokedMappingId).toBe(bundledMapping.receipt.mappingId)
    expect(corrected.replacementMappingIds).toHaveLength(2)
    expect(corrected.receipt.mappingEpoch).toBe(2)

    // Replay same correction idempotencyKey returns safe receipt without duplicating replacements
    const correctedReplay = await owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: bundledMapping.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [
        {
          conceptId: childA.conceptId,
          capabilityId: childA.capabilityId,
          relation: 'exact',
          coveredCriterionKeys: ['system-boundary'],
          equivalenceBasis: 'Individually assessed system-boundary criterion.',
        },
        {
          conceptId: childB.conceptId,
          capabilityId: childB.capabilityId,
          relation: 'exact',
          coveredCriterionKeys: ['equation-setup'],
          equivalenceBasis: 'Individually assessed equation-setup criterion.',
        },
      ],
      reasonCode: 'split_bundled_concept',
      idempotencyKey: 'split-correction-1',
    })
    if (correctedReplay.status !== 'ok') throw new Error('Expected ok')
    expect(correctedReplay.receipt.replayed).toBe(true)

    // Aggregate compound total score MUST NOT fan out as a pass onto child concepts
    await t.run(async (ctx) => {
      const oldMapping = (await ctx.db.get(bundledMapping.receipt.mappingId))!
      expect(oldMapping.state).toBe('revoked')
      expect(oldMapping.conceptId).toBe(bundled.conceptId) // old assertion never edited!

      const childAMappingId = corrected.replacementMappingIds[0]!
      const childBMappingId = corrected.replacementMappingIds[1]!

      const compoundRejected = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: childAMappingId,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        componentKey: 'compound-total',
        componentRosterSize: 2,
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
        compoundTotalOnly: true,
      })
      expect(compoundRejected).toEqual({
        status: 'excluded',
        reasonCode: 'compound_total_excluded',
        observationLinkId: null,
        created: false,
      })

      // Independently assessed criterion components admit separately with distinct componentKey
      const compA = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: childAMappingId,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        componentKey: 'system-boundary',
        componentRosterSize: 2,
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
      })
      const compB = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: childBMappingId,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        componentKey: 'equation-setup',
        componentRosterSize: 2,
        passed: false,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
      })
      expect(compA.status).toBe('admitted')
      expect(compB.status).toBe('admitted')
      expect(compA.observationLinkId).not.toBe(compB.observationLinkId)

      // Exposure tombstone remains invariant across split/remapping
      expect(await ctx.db.get(fixture.exposureId)).toEqual(exposureBefore)
    })

    // Subject query reports ambiguous multi-component exact resolution cleanly
    const subjectView = await owner.query(api.learnConcepts.getConceptMappingsForSubject, {
      subjectKey: `objective:${fixture.objectiveId}`,
    })
    if (subjectView.status !== 'ok') throw new Error('Expected ok')
    expect(subjectView.resolutionStatus).toBe('ambiguous')
    expect(subjectView.resolvedTargetKeys).toHaveLength(2)
  })

  test('merge retains original concepts without inheriting partial passes and excludes non-qualifying contribution/unknown-pin observations', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const partA = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Part A Concept',
      canonicalDefinition: 'First partial component.',
      initialCapability: { operation: 'Perform A', depth: 'working', criterionKeys: ['system-boundary'] },
    })
    const partB = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Part B Concept',
      canonicalDefinition: 'Second partial component.',
      initialCapability: { operation: 'Perform B', depth: 'working', criterionKeys: ['equation-setup'] },
    })
    const combined = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Merged Combined Capability',
      canonicalDefinition: 'Combined capability requiring both A and B together.',
      supersedesConceptId: partA.status === 'ok' ? partA.conceptId : undefined,
      relationToPrior: 'broader',
      markPriorSuperseded: false, // retain Part A and Part B identities!
      initialCapability: {
        operation: 'Perform combined A+B',
        depth: 'working',
        criterionKeys: ['system-boundary', 'equation-setup'],
      },
    })
    if (partA.status !== 'ok' || partB.status !== 'ok' || combined.status !== 'ok') {
      throw new Error('Expected ok')
    }

    // Part A and Part B remain active and distinct; combined has zero inherited observations
    await t.run(async (ctx) => {
      expect((await ctx.db.get(partA.conceptId))?.status).toBe('active')
      expect((await ctx.db.get(partB.conceptId))?.status).toBe('active')
      const combinedTarget = buildConceptTargetKey(combined.conceptId, combined.capabilityId!)
      const combinedObs = await ctx.db
        .query('learnConceptObservationLinks')
        .withIndex('by_userId_and_targetKey_and_acceptedAt', q =>
          q.eq('userId', OWNER_A).eq('targetKey', combinedTarget),
        )
        .collect()
      expect(combinedObs).toEqual([])
    })

    // assessed_response_component mapping MUST pin at least one covered criterion key
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'assessed_response_component',
      subjectKey: `submission:${fixture.submissionId}:empty`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      submissionId: fixture.submissionId,
      conceptId: combined.conceptId,
      capabilityId: combined.capabilityId,
      relation: 'related',
      coveredCriterionKeys: [],
      idempotencyKey: 'component-empty-criteria-fail',
    })).rejects.toThrow('at least one covered criterion key')

    // Cross-feature contribution mapping is context-only and NEVER admits Knowledge observations
    const contribMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `contribution:${fixture.contributionId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT_2,
      contributionId: fixture.contributionId,
      conceptId: combined.conceptId,
      capabilityId: combined.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Context link to chat contribution.',
      idempotencyKey: 'contrib-exact-context',
    })
    if (contribMapping.status !== 'ok') throw new Error('Expected ok')

    const objMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: combined.conceptId,
      capabilityId: combined.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary', 'equation-setup'],
      equivalenceBasis: 'Combined objective matches merged capability.',
      idempotencyKey: 'merged-obj-approve',
    })
    if (objMapping.status !== 'ok') throw new Error('Expected ok')

    await t.run(async (ctx) => {
      const baseObs = {
        useKind: 'knowledge' as const,
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        componentKey: 'merged-check',
        componentRosterSize: 2,
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true as const,
        serverScoredValid: true,
        completePins: true,
        caseClean: true as const,
      }

      expect(await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: contribMapping.receipt.mappingId,
      })).toMatchObject({ status: 'excluded', reasonCode: 'contribution_context_only' })

      expect(await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: objMapping.receipt.mappingId,
        unassisted: 'unknown',
      })).toMatchObject({ status: 'excluded', reasonCode: 'assistance_unknown' })

      expect(await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: objMapping.receipt.mappingId,
        caseClean: 'unknown',
      })).toMatchObject({ status: 'excluded', reasonCode: 'case_novelty_unknown' })

      expect(await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: objMapping.receipt.mappingId,
        t0Backed: false,
      })).toMatchObject({ status: 'excluded', reasonCode: 'missing_t0_support' })
    })
  })
})

describe('Phase E3 Concept Identity — Stage A Round 1 hardening regressions', () => {
  test('F1 & F2 & F8: excludes cross_feature_contribution from exact resolution, normalizes padded subjectKeys on write, and propagates thread learningVoidId', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    // Seed a second Void to test mismatched thread learningVoidId rejection
    const otherVoidId = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId: OWNER_A, name: 'Other Void Folder', documentCount: 0 })
      return await ctx.db.insert('learningVoids', {
        userId: OWNER_A,
        folderId,
        title: 'Other Void',
        status: 'draft',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
    })

    const concept = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Hardening Concept',
      canonicalDefinition: 'Verifies F1, F2, and F8 invariants.',
      initialCapability: { operation: 'Verify invariants', depth: 'working' },
    })
    if (concept.status !== 'ok') throw new Error('Expected ok')

    // F8: mismatched learningVoidId with thread.learningVoidId fails closed
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `  contribution:${fixture.contributionId}  `,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      learningVoidId: otherVoidId,
      contributionId: fixture.contributionId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Mismatched void test.',
      idempotencyKey: 'f8-mismatched-void',
    })).rejects.toThrow('does not belong to the specified Learning Void')

    // F1 + F2 + F8: padded subjectKey normalized on write; thread.learningVoidId propagated;
    // approved exact cross_feature_contribution still resolves as 'unmapped'
    const contribApproved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `  contribution:${fixture.contributionId}  `,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      contributionId: fixture.contributionId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Context-only exact link.',
      idempotencyKey: 'f1-f2-f8-contrib',
    })
    if (contribApproved.status !== 'ok') throw new Error('Expected ok')

    await t.run(async (ctx) => {
      const row = (await ctx.db.get(contribApproved.receipt.mappingId))!
      expect(row.subjectKey).toBe(`contribution:${fixture.contributionId}`)
      expect(row.learningVoidId).toBe(fixture.learningVoidId)
      const voidRow = (await ctx.db.get(fixture.learningVoidId))!
      expect(voidRow.hasConceptRecords).toBe(true)

      const resolved = await resolveApprovedConceptMappingInTx(ctx, OWNER_A, {
        subjectKey: `contribution:${fixture.contributionId}`,
      })
      expect(resolved).toEqual({ status: 'unmapped', mappings: [] })
    })

    const contribView = await owner.query(api.learnConcepts.getConceptMappingsForSubject, {
      subjectKey: `contribution:${fixture.contributionId}`,
    })
    if (contribView.status !== 'ok') throw new Error('Expected ok')
    expect(contribView.resolutionStatus).toBe('unmapped')
    expect(contribView.resolvedTargetKeys).toEqual([])
    expect(contribView.mappings).toHaveLength(1)

    // F2: padded objective subjectKey normalized on write and resolved on read
    const objApproved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: '   objective:padded-1   ',
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Padded key normalization test.',
      idempotencyKey: 'f2-padded-obj',
    })
    if (objApproved.status !== 'ok') throw new Error('Expected ok')

    const objView = await owner.query(api.learnConcepts.getConceptMappingsForSubject, {
      subjectKey: 'objective:padded-1',
    })
    if (objView.status !== 'ok') throw new Error('Expected ok')
    expect(objView.resolutionStatus).toBe('resolved')
    expect(objView.mappings[0]!.subjectKey).toBe('objective:padded-1')
  })

  test('F3 & F4: enforces live link bound past 65 revoked mappings and drains >64 obs links, >8 brief snapshots/deps via bounded continuation', async () => {
    vi.useFakeTimers()
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const concept = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'High Churn Concept',
      canonicalDefinition: 'Verifies F3 live-state indexing and F4 complete drain + projection updates.',
      initialCapability: { operation: 'Apply concept', depth: 'working' },
    })
    if (concept.status !== 'ok') throw new Error('Expected ok')

    const subjectKey = `objective:${fixture.objectiveId}`

    // F3: seed 65 historical revoked mappings on the same subjectKey
    const extraCaps = await t.run(async (ctx) => {
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('learnConceptMappings', {
          userId: OWNER_A,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          subjectKind: 'blueprint_objective',
          subjectKey,
          subjectRevision: 1,
          subjectDigest: DIGEST_SUBJECT,
          learningVoidId: fixture.learningVoidId,
          blueprintRevisionId: fixture.blueprintRevisionId,
          objectiveId: fixture.objectiveId,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId!,
          capabilityDemandDigest: concept.capabilityDemandDigest!,
          relation: 'related',
          state: 'revoked',
          authority: 'learner_revocation',
          mappingRevision: 2,
          mappingEpoch: 2,
          coveredCriterionKeys: [],
          lastEventSequence: 2,
          createdAt: NOW + i,
          updatedAt: NOW + i,
        })
      }
      const capIds: Id<'learnConceptCapabilities'>[] = [concept.capabilityId!]
      for (let i = 1; i <= 8; i++) {
        const cap = await ensureCapabilityContractInTx(ctx, OWNER_A, {
          conceptId: concept.conceptId,
          contract: { operation: `Live capability ${i}`, depth: 'working' },
          now: NOW + i,
        })
        capIds.push(cap.capabilityId)
      }
      return capIds
    })

    // Add 8 live links (must succeed past 65 revoked rows), then 9th MUST fail!
    let firstLiveMappingId!: Id<'learnConceptMappings'>
    for (let i = 0; i < 8; i++) {
      const res = await owner.mutation(api.learnConcepts.approveConceptMapping, {
        subjectKind: 'blueprint_objective',
        subjectKey,
        subjectRevision: 1,
        subjectDigest: DIGEST_SUBJECT,
        objectiveId: fixture.objectiveId,
        conceptId: concept.conceptId,
        capabilityId: extraCaps[i]!,
        relation: i === 0 ? 'exact' : 'related',
        ...(i === 0 ? { equivalenceBasis: 'Primary exact capability.' } : {}),
        idempotencyKey: `f3-live-${i}`,
      })
      if (res.status !== 'ok') throw new Error('Expected ok')
      if (i === 0) firstLiveMappingId = res.receipt.mappingId
    }

    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: concept.conceptId,
      capabilityId: extraCaps[8]!,
      relation: 'related',
      idempotencyKey: 'f3-live-9-must-fail',
    })).rejects.toThrow('hard bound of 8 capability links')

    // F4: seed 66 admitted observation links, 10 brief dependencies on a frozen Brief,
    // and an active projection with actionable support fields
    const seededF4 = await t.run(async (ctx) => {
      const targetKey = buildConceptTargetKey(concept.conceptId, concept.capabilityId!)
      const projectionId = await ctx.db.insert('learnLearnerModelProjections', {
        userId: OWNER_A,
        targetKey,
        conceptId: concept.conceptId,
        capabilityId: concept.capabilityId!,
        modelPolicyVersion: 'learn-v2.learner-model.v1',
        knowledgePolicyVersion: 'learn-v2.knowledge-estimate.v1',
        supportPolicyVersion: 'learn-v2.support-estimate.v1',
        appliedUseEpoch: 1,
        appliedKnowledgeResetEpoch: 0,
        appliedSupportResetEpoch: 0,
        appliedInvalidationEpoch: 0,
        inputRevision: 1,
        inputDigest: DIGEST_BRIEF,
        asOfUtcMs: NOW,
        knowledgeUncertainty: 'ready',
        knowledgeDirection: 'more_passes',
        knowledgePositiveWeightUnits: 6720,
        knowledgeNegativeWeightUnits: 0,
        knowledgeFreshWeightUnits: 6720,
        knowledgePosteriorMean: 0.75,
        knowledgePosteriorDispersion: 0.0375,
        knowledgeGroupCount: 2,
        knowledgeDistinctCaseCount: 2,
        knowledgeFreshDistinctCaseCount: 2,
        knowledgeReasonCode: 'ready',
        supportAvailability: 'ready',
        supportObservationCount: 4,
        supportHelpObservationCount: 4,
        supportHelpUsedCount: 3,
        supportHelpRate: 0.666667,
        supportHelpActionable: true,
        supportErrorObservationCount: 4,
        supportErrorCount: 3,
        supportErrorRate: 0.666667,
        supportErrorActionable: true,
        supportConfidencePairCount: 3,
        supportRecurringMisconceptionTags: ['sign-error'],
        supportActionableReasonCodes: ['high_help_rate', 'high_error_rate'],
        openDisputeCount: 0,
        stale: false,
        createdAt: NOW,
        updatedAt: NOW,
      })

      const obsIds: Id<'learnConceptObservationLinks'>[] = []
      for (let i = 0; i < 66; i++) {
        obsIds.push(await ctx.db.insert('learnConceptObservationLinks', {
          userId: OWNER_A,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          targetKey,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId!,
          capabilityDemandDigest: concept.capabilityDemandDigest!,
          mappingId: firstLiveMappingId,
          mappingRevision: 1,
          mappingEpoch: 1,
          useKind: 'knowledge',
          status: 'admitted',
          learningVoidId: fixture.learningVoidId,
          submissionId: fixture.submissionId,
          componentKey: `comp-${i}`,
          componentRosterSize: 1,
          passed: true,
          heldOutMeasurement: false,
          knowledgeResetEpoch: 0,
          supportResetEpoch: 0,
          acceptedAt: NOW + i,
          availableAt: NOW + i,
          createdAt: NOW + i,
        }))
      }

      const frozenBrief = await seedBriefSnapshot(ctx, fixture, OWNER_A, 'frozen', { withModelContext: true })
      const briefDepIds: Id<'learnLearnerBriefDependencies'>[] = [frozenBrief.depId]
      for (let i = 1; i < 10; i++) {
        briefDepIds.push(await ctx.db.insert('learnLearnerBriefDependencies', {
          userId: OWNER_A,
          learningVoidId: fixture.learningVoidId,
          briefSnapshotId: frozenBrief.snapshotId,
          studySessionId: fixture.studySessionId,
          dependencyKind: 'response',
          submissionId: fixture.submissionId,
          pinnedRevision: i + 1,
          createdAt: NOW + i,
        }))
      }

      // Seed 10 additional frozen Brief snapshots (> INVALIDATION_BATCH_SIZE) so
      // brief_snapshots pagination continuation is also exercised end-to-end.
      const extraFrozenSnapshotIds: Id<'learnLearnerBriefSnapshots'>[] = []
      for (let i = 0; i < 10; i++) {
        const extra = await seedBriefSnapshot(ctx, fixture, OWNER_A, 'frozen', { withModelContext: true })
        extraFrozenSnapshotIds.push(extra.snapshotId)
      }

      return { projectionId, obsIds, briefDepIds, frozenBriefId: frozenBrief.snapshotId, extraFrozenSnapshotIds }
    })

    const disputed = await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: firstLiveMappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'f4-dispute-drain',
    })
    if (disputed.status !== 'ok') throw new Error('Expected ok')
    // Synchronous pass is strictly bounded (8 per table) and schedules continuation.
    expect(disputed.invalidation?.invalidatedObservationLinks).toBe(8)
    expect(disputed.invalidation?.invalidatedBriefSnapshots).toBe(8)
    expect(disputed.invalidation?.continuationScheduled).toBe(true)

    // Projections are updated synchronously before scheduled continuation drains.
    await t.run(async (ctx) => {
      const proj = (await ctx.db.get(seededF4.projectionId))!
      expect(proj.supportAvailability).toBe('unavailable')
      expect(proj.supportHelpActionable).toBe(false)
      expect(proj.supportErrorActionable).toBe(false)
      expect(proj.supportActionableReasonCodes).toEqual([])
      expect(proj.supportRecurringMisconceptionTags).toEqual([])
      expect(proj.openDisputeCount).toBe(1)
    })

    // Run scheduled bounded continuation batches to completion.
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    await t.run(async (ctx) => {
      for (const obsId of seededF4.obsIds) {
        expect((await ctx.db.get(obsId))?.status).toBe('disputed')
      }
      for (const depId of seededF4.briefDepIds) {
        expect((await ctx.db.get(depId))?.invalidatedAt).toBeDefined()
      }
      expect((await ctx.db.get(seededF4.frozenBriefId))?.status).toBe('invalidated')
      for (const snapId of seededF4.extraFrozenSnapshotIds) {
        expect((await ctx.db.get(snapId))?.status).toBe('invalidated')
      }
    })
  })

  test('F5 & F6 & F10: enforces supersession guards, clone lineage/depth/definition verification, rename field rejection, and disputed->rejected block', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const base = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Base Concept',
      canonicalDefinition: 'Original canonical meaning.',
      initialCapability: { operation: 'Apply base', depth: 'foundational' },
    })
    if (base.status !== 'ok') throw new Error('Expected ok')

    // F10: rename mode rejects definition fields
    await expect(owner.mutation(api.learnConcepts.renameConcept, {
      conceptId: base.conceptId,
      expectedRevision: 1,
      label: 'Renamed Label',
      canonicalDefinition: 'Sneaky definition change without clarify',
    })).rejects.toThrow('Rename mode cannot modify definition fields')

    // F5: markPriorSuperseded without supersedesConceptId fails
    await expect(owner.mutation(api.learnConcepts.createConcept, {
      label: 'Orphan Supersede',
      canonicalDefinition: 'No prior concept.',
      markPriorSuperseded: true,
    })).rejects.toThrow('markPriorSuperseded requires supersedesConceptId')

    // F5: markPriorSuperseded without expectedPriorRevision fails
    await expect(owner.mutation(api.learnConcepts.createConcept, {
      label: 'Missing Expected Rev',
      canonicalDefinition: 'Updated canonical meaning.',
      supersedesConceptId: base.conceptId,
      relationToPrior: 'broader',
      markPriorSuperseded: true,
    })).rejects.toThrow('expectedPriorRevision is required when markPriorSuperseded is true')

    // F5: markPriorSuperseded with identical definition fails
    await expect(owner.mutation(api.learnConcepts.createConcept, {
      label: 'Same Meaning Supersede',
      canonicalDefinition: 'Original canonical meaning.',
      supersedesConceptId: base.conceptId,
      relationToPrior: 'broader',
      markPriorSuperseded: true,
      expectedPriorRevision: 1,
    })).rejects.toThrow('Meaning change requires an updated semantic definition')

    // F6: clone inheritance checks (self-clone, missing lineage, depth change, clarified definition)
    const approvedBase = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: base.conceptId,
      capabilityId: base.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Verified base mapping.',
      idempotencyKey: 'f6-base-approve',
    })
    if (approvedBase.status !== 'ok') throw new Error('Expected ok')

    const { unlinkedObjId, depthChangedObjId, validCloneObjId } = await t.run(async (ctx) => {
      const unlinkedObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: fixture.blueprintRevisionId,
        order: 2,
        title: 'Unlinked objective',
        depth: 'foundational',
      })
      const depthChangedObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: fixture.blueprintRevisionId,
        sourceClonedFromObjectiveId: fixture.objectiveId,
        order: 3,
        title: 'Depth-changed clone',
        depth: 'advanced',
      })
      const validCloneObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: fixture.blueprintRevisionId,
        sourceClonedFromObjectiveId: fixture.objectiveId,
        order: 4,
        title: 'Valid clone',
        depth: 'foundational',
      })
      return { unlinkedObjId, depthChangedObjId, validCloneObjId }
    })

    // Self-clone rejected
    await expect(t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approvedBase.receipt.mappingId,
      sourceObjectiveId: fixture.objectiveId,
      targetObjectiveId: fixture.objectiveId,
      targetSubjectKey: 'objective:self',
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT,
      targetDemandDigest: base.capabilityDemandDigest!,
      idempotencyKey: 'f6-self-clone',
    }))).rejects.toThrow('distinct target objective')

    // Missing sourceClonedFromObjectiveId rejected
    await expect(t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approvedBase.receipt.mappingId,
      sourceObjectiveId: fixture.objectiveId,
      targetObjectiveId: unlinkedObjId,
      targetSubjectKey: `objective:${unlinkedObjId}`,
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT,
      targetDemandDigest: base.capabilityDemandDigest!,
      idempotencyKey: 'f6-no-lineage',
    }))).rejects.toThrow('sourceClonedFromObjectiveId')

    // Changed objective depth rejected even if targetDemandDigest matches
    await expect(t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approvedBase.receipt.mappingId,
      sourceObjectiveId: fixture.objectiveId,
      targetObjectiveId: depthChangedObjId,
      targetSubjectKey: `objective:${depthChangedObjId}`,
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT,
      targetDemandDigest: base.capabilityDemandDigest!,
      idempotencyKey: 'f6-depth-changed',
    }))).rejects.toThrow('objective depth changed')

    // Clarify concept definition -> definitionDigest changes -> clone inheritance MUST reject
    await owner.mutation(api.learnConcepts.renameConcept, {
      conceptId: base.conceptId,
      expectedRevision: 1,
      label: 'Base Concept',
      changeKind: 'clarified',
      canonicalDefinition: 'Clarified canonical meaning with extra scope detail.',
    })
    await expect(t.run(ctx => inheritApprovedConceptMappingInTx(ctx, OWNER_A, {
      sourceMappingId: approvedBase.receipt.mappingId,
      sourceObjectiveId: fixture.objectiveId,
      targetObjectiveId: validCloneObjId,
      targetSubjectKey: `objective:${validCloneObjId}`,
      targetSubjectRevision: 1,
      targetSubjectDigest: DIGEST_SUBJECT,
      targetDemandDigest: base.capabilityDemandDigest!,
      idempotencyKey: 'f6-clarified-def',
    }))).rejects.toThrow('concept definition changed')

    // F10: rejectConceptMapping cannot transition from 'disputed'
    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: approvedBase.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'f10-dispute',
    })
    await expect(owner.mutation(api.learnConcepts.rejectConceptMapping, {
      mappingId: approvedBase.receipt.mappingId,
      expectedMappingRevision: 2,
      idempotencyKey: 'f10-reject-disputed-fail',
    })).rejects.toThrow('Cannot transition concept mapping from "disputed" to "rejected"')

    // F5: superseding an already superseded concept fails
    await owner.mutation(api.learnConcepts.createConcept, {
      label: 'First Superseder',
      canonicalDefinition: 'Distinct replacement concept definition.',
      supersedesConceptId: base.conceptId,
      relationToPrior: 'broader',
      markPriorSuperseded: true,
      expectedPriorRevision: 2,
    })
    await expect(owner.mutation(api.learnConcepts.createConcept, {
      label: 'Second Superseder',
      canonicalDefinition: 'Another replacement concept definition.',
      supersedesConceptId: base.conceptId,
      relationToPrior: 'broader',
      markPriorSuperseded: true,
      expectedPriorRevision: 3,
    })).rejects.toThrow('Cannot supersede a prior concept with status "superseded"')
  })

  test('F7 & F9: enforces dual-arg exclusivity, pre-loop correction bounds, immutable correction replay after mutation, and observation targetKey/tag/pin guards', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const c1 = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Concept One',
      canonicalDefinition: 'First concept.',
      initialCapability: { operation: 'Op 1', depth: 'working' },
    })
    const c2 = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Concept Two',
      canonicalDefinition: 'Second concept.',
      initialCapability: { operation: 'Op 2', depth: 'working' },
    })
    if (c1.status !== 'ok' || c2.status !== 'ok') throw new Error('Expected ok')

    // F7: dual capabilityId + capabilityContract rejected on propose
    await expect(owner.mutation(api.learnConcepts.proposeConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      capabilityContract: { operation: 'Duplicate', depth: 'working' },
      relation: 'related',
      modelSuggestion: {
        modelVersion: 'm.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_INPUT,
        definitionDigest: c1.definitionDigest,
        demandDigest: c1.capabilityDemandDigest!,
        confidence: 0.7,
      },
      idempotencyKey: 'f7-dual-propose',
    })).rejects.toThrow('not both')

    const m1 = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Initial mapping.',
      idempotencyKey: 'f7-initial-approve',
    })
    if (m1.status !== 'ok') throw new Error('Expected ok')

    // F7: mixing mappingId with direct fields rejected
    await expect(owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: m1.receipt.mappingId,
      expectedMappingRevision: 1,
      conceptId: c2.conceptId,
      idempotencyKey: 'f7-mix-approve',
    })).rejects.toThrow('Cannot mix mappingId')

    // F7: > 8 replacements rejected BEFORE creating capabilities
    const capsBefore = await t.run(ctx => ctx.db.query('learnConceptCapabilities').withIndex('by_userId', q => q.eq('userId', OWNER_A)).collect())
    await expect(owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: m1.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: Array.from({ length: 9 }, (_, i) => ({
        conceptId: c2.conceptId,
        capabilityContract: { operation: `Overflow op ${i}`, depth: 'working' as const },
        relation: 'related' as const,
      })),
      idempotencyKey: 'f7-overflow-replacements',
    })).rejects.toThrow('between 1 and 8 replacement mappings')
    const capsAfter = await t.run(ctx => ctx.db.query('learnConceptCapabilities').withIndex('by_userId', q => q.eq('userId', OWNER_A)).collect())
    expect(capsAfter).toHaveLength(capsBefore.length)

    // F7: perform correction, then DISPUTE and REVOKE the replacement mapping, then replay the original correction idempotencyKey!
    const corrected = await owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: m1.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [{
        conceptId: c2.conceptId,
        capabilityId: c2.capabilityId,
        relation: 'exact',
        equivalenceBasis: 'Corrected to Concept Two.',
      }],
      idempotencyKey: 'f7-correct-1',
    })
    if (corrected.status !== 'ok') throw new Error('Expected ok')
    const replacementId = corrected.replacementMappingIds[0]!

    // F7: correcting an already-revoked mapping (m1) is rejected
    await expect(owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: m1.receipt.mappingId,
      expectedMappingRevision: 2,
      replacements: [{
        conceptId: c1.conceptId,
        capabilityId: c1.capabilityId,
        relation: 'related',
      }],
      idempotencyKey: 'f7-correct-revoked-fail',
    })).rejects.toThrow('Cannot correct a mapping with status "revoked"')

    // Mutate the replacement mapping (dispute -> revoke) so its mutable authority/epoch change
    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: replacementId,
      expectedMappingRevision: 1,
      idempotencyKey: 'f7-dispute-replacement',
    })
    await owner.mutation(api.learnConcepts.revokeConceptMapping, {
      mappingId: replacementId,
      expectedMappingRevision: 2,
      idempotencyKey: 'f7-revoke-replacement',
    })

    // Replay original correction idempotencyKey MUST still return exact original replacementMappingIds!
    const replayed = await owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: m1.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [{
        conceptId: c2.conceptId,
        capabilityId: c2.capabilityId,
        relation: 'exact',
        equivalenceBasis: 'Corrected to Concept Two.',
      }],
      idempotencyKey: 'f7-correct-1',
    })
    if (replayed.status !== 'ok') throw new Error('Expected ok')
    expect(replayed.receipt.replayed).toBe(true)
    expect(replayed.replacementMappingIds).toEqual([replacementId])

    // F9: observation link targetKey dedup, confidence/timestamp validation, misconceptionTag sanitization, and submission pin check
    const mA = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'assessed_response_component',
      subjectKey: `submission:${fixture.submissionId}:a`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      submissionId: fixture.submissionId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['system-boundary'],
      equivalenceBasis: 'Component mapped to C1.',
      idempotencyKey: 'f9-map-a',
    })
    const mB = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'assessed_response_component',
      subjectKey: `submission:${fixture.submissionId}:b`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT_2,
      submissionId: fixture.submissionId,
      conceptId: c2.conceptId,
      capabilityId: c2.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['equation-setup'],
      equivalenceBasis: 'Component mapped to C2.',
      idempotencyKey: 'f9-map-b',
    })
    if (mA.status !== 'ok' || mB.status !== 'ok') throw new Error('Expected ok')

    await t.run(async (ctx) => {
      const baseObs = {
        useKind: 'knowledge' as const,
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        componentKey: 'shared-comp-key',
        componentRosterSize: 2,
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true as const,
        serverScoredValid: true,
        completePins: true,
        caseClean: true as const,
      }

      // Non-finite confidenceRating rejected
      await expect(linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: mA.receipt.mappingId,
        confidenceRating: Number.NaN,
      })).rejects.toThrow('confidenceRating must be a finite number')

      // Too many misconceptionTags (> 8) rejected
      await expect(linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: mA.receipt.mappingId,
        misconceptionTags: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
      })).rejects.toThrow('misconceptionTags exceeds maximum of 8')

      // Admit to targetKey A with padded/duplicate tags -> sanitized & stored
      const obsA = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: mA.receipt.mappingId,
        confidenceRating: 4,
        misconceptionTags: ['  sign-error ', 'unit-mismatch', 'sign-error'],
      })
      expect(obsA.status).toBe('admitted')
      expect((await ctx.db.get(obsA.observationLinkId!))?.misconceptionTags).toEqual(['sign-error', 'unit-mismatch'])

      // Same (submissionId, resultId, componentKey) admitted to DISTINCT targetKey B succeeds!
      const obsB = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: mB.receipt.mappingId,
      })
      expect(obsB.status).toBe('admitted')
      expect(obsB.observationLinkId).not.toBe(obsA.observationLinkId)

      // Duplicate admission to SAME targetKey A deduplicates!
      const obsADup = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        ...baseObs,
        mappingId: mA.receipt.mappingId,
      })
      expect(obsADup.status).toBe('deduplicated')
      expect(obsADup.observationLinkId).toBe(obsA.observationLinkId)
    })
  })
})

describe('Phase E3 Concept Identity — Stage A Round 2 hardening regressions', () => {
  test('R2-F1 & R2-F2: tracks openDisputeCount 0->1->0 across disputed->revoked, disputed->corrected, and disputed->approved->disputed, clears misconception tags, and invalidates modelContextVersion-only frozen Briefs past non-matching snapshots', async () => {
    vi.useFakeTimers()
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const c1 = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Dispute Lifecycle Concept',
      canonicalDefinition: 'Verifies projection openDisputeCount transitions.',
      initialCapability: { operation: 'Apply lifecycle', depth: 'working' },
    })
    const c2 = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Replacement Concept',
      canonicalDefinition: 'Target for correction replacement.',
      initialCapability: { operation: 'Apply replacement', depth: 'working' },
    })
    if (c1.status !== 'ok' || c2.status !== 'ok') throw new Error('Expected ok')

    const { modelStateId, projectionId, unrelatedBriefIds, versionOnlyBriefId } = await t.run(async (ctx) => {
      const targetKey = buildConceptTargetKey(c1.conceptId, c1.capabilityId!)
      const modelStateId = await ctx.db.insert('learnLearnerModelState', {
        userId: OWNER_A,
        policyVersion: 'learn-v2.learner-model.v1',
        enabled: true,
        useEpoch: 1,
        knowledgeResetEpoch: 0,
        supportResetEpoch: 0,
        invalidationEpoch: 0,
        appliedInvalidationEpoch: 0,
        stateRevision: 1,
        lastEventSequence: 0,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const projectionId = await ctx.db.insert('learnLearnerModelProjections', {
        userId: OWNER_A,
        targetKey,
        conceptId: c1.conceptId,
        capabilityId: c1.capabilityId!,
        modelPolicyVersion: 'learn-v2.learner-model.v1',
        knowledgePolicyVersion: 'learn-v2.knowledge-estimate.v1',
        supportPolicyVersion: 'learn-v2.support-estimate.v1',
        appliedUseEpoch: 1,
        appliedKnowledgeResetEpoch: 0,
        appliedSupportResetEpoch: 0,
        appliedInvalidationEpoch: 0,
        inputRevision: 1,
        inputDigest: DIGEST_BRIEF,
        asOfUtcMs: NOW,
        knowledgeUncertainty: 'ready',
        knowledgeDirection: 'more_passes',
        knowledgePositiveWeightUnits: 6720,
        knowledgeNegativeWeightUnits: 0,
        knowledgeFreshWeightUnits: 6720,
        knowledgePosteriorMean: 0.75,
        knowledgePosteriorDispersion: 0.0375,
        knowledgeGroupCount: 2,
        knowledgeDistinctCaseCount: 2,
        knowledgeFreshDistinctCaseCount: 2,
        knowledgeReasonCode: 'ready',
        supportAvailability: 'ready',
        supportObservationCount: 3,
        supportHelpObservationCount: 3,
        supportHelpUsedCount: 2,
        supportHelpRate: 0.666667,
        supportHelpActionable: true,
        supportErrorObservationCount: 3,
        supportErrorCount: 2,
        supportErrorRate: 0.666667,
        supportErrorActionable: true,
        supportConfidencePairCount: 2,
        supportRecurringMisconceptionTags: ['sign-error', 'unit-drift'],
        supportActionableReasonCodes: ['high_help_rate'],
        openDisputeCount: 0,
        stale: false,
        createdAt: NOW,
        updatedAt: NOW,
      })

      // Seed 9 unrelated frozen Briefs (different void & objective, no modelContext)
      // BEFORE 1 frozen Brief that only has `modelContextVersion` (no `modelContextDigest`),
      // proving continuation scans past non-matching frozen Briefs without looping.
      const existingVoid = (await ctx.db.get(fixture.learningVoidId))!
      const { _id: _voidId, _creationTime: _voidTime, ...voidFields } = existingVoid
      const otherVoidId = await ctx.db.insert('learningVoids', {
        ...voidFields,
        title: 'Unrelated Void',
      })
      const existingBlueprint = (await ctx.db.get(fixture.blueprintRevisionId))!
      const { _id: _bpId, _creationTime: _bpTime, ...bpFields } = existingBlueprint
      const otherBlueprintId = await ctx.db.insert('learnBlueprintRevisions', {
        ...bpFields,
        learningVoidId: otherVoidId,
      })
      const otherObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: otherBlueprintId,
        order: 1,
        title: 'Unrelated objective',
        depth: 'foundational',
      })
      const unrelatedBriefIds: Id<'learnLearnerBriefSnapshots'>[] = []
      const baseBrief = {
        userId: OWNER_A,
        learningVoidId: otherVoidId,
        blueprintRevisionId: otherBlueprintId,
        blueprintRecordRevision: 1,
        studyPlanRevisionId: fixture.studyPlanRevisionId,
        studySessionId: fixture.studySessionId,
        primaryObjectiveId: otherObjectiveId,
        version: 'learn-v2.learner-brief.v1' as const,
        asOfUtcMs: NOW,
        recentWindowCutoffUtcMs: NOW - 30 * 86_400_000,
        purpose: 'first_lesson' as const,
        followUpReason: 'initial_sequence' as const,
        workload: 'standard' as const,
        effectiveScheduledMinutes: 25,
        retrievalStatus: 'not_applicable_no_prior_teaching' as const,
        retrievalMarker: 'no_prior_target' as const,
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: 1,
        historyCoverageWatermark: 'watermark.v1',
        selectedPins: {
          sourceSnapshotPins: [],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        policyVersions: {
          briefVersion: 'learn-v2.learner-brief.v1',
          generationPayloadVersion: 'learn-v2.generation-minimized-payload.v1',
          freshnessVersion: 'learn-v2.generation-freshness.v1',
          reconciliationVersion: 'learn-v2.generation-reconciliation.v1',
          misconceptionTaxonomyVersion: 'adaptive-misconception.v1',
          richContentVersion: 'learn.rich-content.v1',
        },
        commandIntentDigest: DIGEST_BRIEF,
        briefDigest: DIGEST_BRIEF,
        executionInputDigest: DIGEST_BRIEF,
        status: 'frozen' as const,
        createdAt: NOW,
        updatedAt: NOW,
      }
      for (let i = 0; i < 9; i++) {
        unrelatedBriefIds.push(await ctx.db.insert('learnLearnerBriefSnapshots', baseBrief))
      }
      const versionOnlyBriefId = await ctx.db.insert('learnLearnerBriefSnapshots', {
        ...baseBrief,
        modelContextVersion: 'learn-v2.learner-brief-model-context.v1',
      })

      return { modelStateId, projectionId, unrelatedBriefIds, versionOnlyBriefId }
    })

    // 1) approved -> disputed -> revoked (openDisputeCount: 0 -> 1 -> 0)
    const mRevoke = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Path 1 exact mapping.',
      idempotencyKey: 'r2-f2-approve-1',
    })
    if (mRevoke.status !== 'ok') throw new Error('Expected ok')

    const d1 = await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: mRevoke.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'r2-f2-dispute-1',
    })
    if (d1.status !== 'ok') throw new Error('Expected ok')
    expect(d1.invalidation?.continuationScheduled).toBe(true)

    await t.finishAllScheduledFunctions(vi.runAllTimers)

    await t.run(async (ctx) => {
      const proj = (await ctx.db.get(projectionId))!
      expect(proj.openDisputeCount).toBe(1)
      expect(proj.supportRecurringMisconceptionTags).toEqual([])
      expect((await ctx.db.get(versionOnlyBriefId))?.status).toBe('invalidated')
      for (const unrelatedId of unrelatedBriefIds) {
        expect((await ctx.db.get(unrelatedId))?.status).toBe('frozen')
      }
    })

    await owner.mutation(api.learnConcepts.revokeConceptMapping, {
      mappingId: mRevoke.receipt.mappingId,
      expectedMappingRevision: 2,
      idempotencyKey: 'r2-f2-revoke-1',
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(projectionId)))?.openDisputeCount).toBe(0)

    // 2) approved -> disputed -> corrected (openDisputeCount: 0 -> 1 -> 0)
    const mCorrect = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}:corr`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Path 2 exact mapping.',
      idempotencyKey: 'r2-f2-approve-2',
    })
    if (mCorrect.status !== 'ok') throw new Error('Expected ok')

    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: mCorrect.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'r2-f2-dispute-2',
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(projectionId)))?.openDisputeCount).toBe(1)

    await owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: mCorrect.receipt.mappingId,
      expectedMappingRevision: 2,
      replacements: [{
        conceptId: c2.conceptId,
        capabilityId: c2.capabilityId,
        relation: 'exact',
        equivalenceBasis: 'Replaced disputed mapping.',
      }],
      idempotencyKey: 'r2-f2-correct-2',
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(projectionId)))?.openDisputeCount).toBe(0)

    // 3) approved -> disputed -> approved -> disputed (openDisputeCount: 0 -> 1 -> 0 -> 1)
    const mReapprove = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}:reapprove`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Path 3 exact mapping.',
      idempotencyKey: 'r2-f2-approve-3',
    })
    if (mReapprove.status !== 'ok') throw new Error('Expected ok')

    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: mReapprove.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'r2-f2-dispute-3a',
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const beforeReapprove = await t.run(async ctx => ({
      proj: (await ctx.db.get(projectionId))!,
      state: (await ctx.db.get(modelStateId))!,
    }))
    expect(beforeReapprove.proj.openDisputeCount).toBe(1)

    // Mark projection fresh to prove disputed -> approved sets stale: true + advances epoch + updates updatedAt
    await t.run(ctx => ctx.db.patch(projectionId, { stale: false, updatedAt: 1 }))

    await owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: mReapprove.receipt.mappingId,
      expectedMappingRevision: 2,
      equivalenceBasis: 'Dispute resolved in favor of approval.',
      idempotencyKey: 'r2-f2-reapprove-3',
    })
    const afterReapprove = await t.run(async ctx => ({
      proj: (await ctx.db.get(projectionId))!,
      state: (await ctx.db.get(modelStateId))!,
    }))
    expect(afterReapprove.proj.openDisputeCount).toBe(0)
    expect(afterReapprove.proj.stale).toBe(true)
    expect(afterReapprove.proj.updatedAt).toBeGreaterThan(1)
    expect(afterReapprove.state.invalidationEpoch).toBe(beforeReapprove.state.invalidationEpoch + 1)

    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: mReapprove.receipt.mappingId,
      expectedMappingRevision: 3,
      idempotencyKey: 'r2-f2-dispute-3b',
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(projectionId)))?.openDisputeCount).toBe(1)
  })

  test('R2-F3: rejects mapping.threadId mismatch on standalone submissions and preserves submission learningVoidId/threadId fallbacks', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })

    const seeded = await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER_A, name: 'Standalone Tester' })
      const f = await seedMeasurementStorage(ctx, OWNER_A)
      // Create a second standalone thread for mismatch testing
      const otherThreadId = await ctx.db.insert('learningThreads', {
        userId: OWNER_A,
        authorityKind: 'standalone',
        originalNeed: 'Separate standalone thread',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'ready',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const standaloneSlotId = await ctx.db.insert('learnResponseSlots', {
        ...f.base,
        evidenceStatus: 'available',
        scopeKind: 'standalone',
        threadId: f.threadId,
        activityId: f.activityId,
        threadRevision: 1,
        activityRevision: 1,
        activityContractVersion: 'diagnostic.v1',
        stage: 'diagnostic',
        slotKey: 'standalone-slot',
        blockId: 'block-1',
        promptDigest: DIGEST_SUBJECT,
        promptRevision: 1,
        responseFormatVersion: 'text.v1',
        deliveryExposureId: f.rows.learnAssessmentExposures,
        revision: 1,
        status: 'accepted',
      })
      const standaloneSubmissionId = await ctx.db.insert('learnResponses', {
        ...f.base,
        evidenceStatus: 'available',
        scopeKind: 'standalone',
        threadId: f.threadId,
        activityId: f.activityId,
        threadRevision: 1,
        activityRevision: 1,
        activityContractVersion: 'diagnostic.v1',
        responseSlotId: standaloneSlotId,
        acceptedAt: NOW,
        payloadDigest: DIGEST_SUBJECT,
        assistanceSnapshot: f.assistanceSnapshot,
        validitySnapshot: { ...f.validitySnapshot, measurementEligible: false },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: 'response.v1',
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId: f.rows.learnResponseCommandReceipts,
      })
      const otherContributionId = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER_A,
        threadId: otherThreadId,
        sourceFeature: 'chat',
        sourceIdentity: 'chat-msg-other',
        sourceRevision: `sha256:${'a'.repeat(64)}`,
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: `contrib:${OWNER_A}:chat-msg-other`,
        classification: 'non_factual',
        idempotencyKeyHash: `sha256:${'b'.repeat(64)}`,
        requestFingerprint: `sha256:${'c'.repeat(64)}`,
        metadata: {},
        sourceStatus: 'available',
        createdAt: NOW,
      })
      return {
        v2VoidId: f.scope.learningVoidId,
        v2SubmissionId: f.rows.learnResponses,
        standaloneThreadId: f.threadId,
        otherThreadId,
        otherContributionId,
        standaloneSubmissionId,
      }
    })

    const concept = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Standalone Fallback Concept',
      canonicalDefinition: 'Tests standalone threadId validation and scope fallbacks.',
      initialCapability: { operation: 'Apply fallback', depth: 'working', criterionKeys: ['criterion-1'] },
    })
    if (concept.status !== 'ok') throw new Error('Expected ok')

    // 1) Mapping pinned to otherThreadId fails against standaloneSubmissionId (on standaloneThreadId)
    const wrongThreadMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `contribution:${seeded.otherContributionId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      threadId: seeded.otherThreadId,
      contributionId: seeded.otherContributionId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'related',
      idempotencyKey: 'r2-f3-wrong-thread',
    })
    if (wrongThreadMapping.status !== 'ok') throw new Error('Expected ok')

    await expect(t.run(ctx => linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
      mappingId: wrongThreadMapping.receipt.mappingId,
      useKind: 'support_only',
      submissionId: seeded.standaloneSubmissionId,
      componentKey: 'comp-mismatch',
      componentRosterSize: 1,
      heldOutMeasurement: false,
      acceptedAt: NOW,
      availableAt: NOW,
      assessedCapability: true,
      t0Backed: false,
      unassisted: true,
      serverScoredValid: true,
      completePins: true,
      caseClean: true,
    }))).rejects.toThrow('Mapping threadId does not match submission threadId')

    // 2) Mapping without threadId/learningVoidId persists fallback threadId on standalone submission
    //    and fallback learningVoidId on v2 submission (both observation link and dependency row).
    const cleanStandaloneMapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'assessed_response_component',
      subjectKey: `submission:${seeded.standaloneSubmissionId}:clean`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT_2,
      submissionId: seeded.standaloneSubmissionId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['criterion-1'],
      equivalenceBasis: 'Clean standalone mapping without explicit threadId.',
      idempotencyKey: 'r2-f3-clean-standalone',
    })
    const cleanV2Mapping = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'assessed_response_component',
      subjectKey: `submission:${seeded.v2SubmissionId}:clean`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      submissionId: seeded.v2SubmissionId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['criterion-1'],
      equivalenceBasis: 'Clean v2 mapping.',
      idempotencyKey: 'r2-f3-clean-v2',
    })
    if (cleanStandaloneMapping.status !== 'ok' || cleanV2Mapping.status !== 'ok') {
      throw new Error('Expected ok')
    }

    await t.run(async (ctx) => {
      // Clear mapping.learningVoidId & mapping.threadId to verify submission fallback path directly
      await ctx.db.patch(cleanStandaloneMapping.receipt.mappingId, { threadId: undefined, learningVoidId: undefined })
      await ctx.db.patch(cleanV2Mapping.receipt.mappingId, { learningVoidId: undefined })

      const standaloneObs = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: cleanStandaloneMapping.receipt.mappingId,
        useKind: 'support_only',
        submissionId: seeded.standaloneSubmissionId,
        componentKey: 'standalone-comp',
        componentRosterSize: 1,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: false,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
      })
      expect(standaloneObs.status).toBe('admitted')
      const standaloneLink = (await ctx.db.get(standaloneObs.observationLinkId!))!
      expect(standaloneLink.threadId).toBe(seeded.standaloneThreadId)

      const v2Obs = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: cleanV2Mapping.receipt.mappingId,
        useKind: 'knowledge',
        submissionId: seeded.v2SubmissionId,
        componentKey: 'v2-comp',
        componentRosterSize: 1,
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
      })
      expect(v2Obs.status).toBe('admitted')
      const v2Link = (await ctx.db.get(v2Obs.observationLinkId!))!
      expect(v2Link.learningVoidId).toBe(seeded.v2VoidId)

      const depRows = await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER_A).eq('mappingId', cleanV2Mapping.receipt.mappingId),
        )
        .collect()
      const obsDep = depRows.find(d => d.observationLinkId === v2Obs.observationLinkId)
      expect(obsDep?.learningVoidId).toBe(seeded.v2VoidId)
    })
  })

  test('R2-F4: multi-replacement (>= 2) correction replay returns all original replacementMappingIds in order after mutating/revoking one replacement', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const bundled = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Bundled Concept',
      canonicalDefinition: 'Original bundled concept.',
      initialCapability: { operation: 'Bundled op', depth: 'working' },
    })
    const partA = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Split Part A',
      canonicalDefinition: 'First split part.',
      initialCapability: { operation: 'Part A op', depth: 'working' },
    })
    const partB = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Split Part B',
      canonicalDefinition: 'Second split part.',
      initialCapability: { operation: 'Part B op', depth: 'working' },
    })
    if (bundled.status !== 'ok' || partA.status !== 'ok' || partB.status !== 'ok') {
      throw new Error('Expected ok')
    }

    const orig = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: bundled.conceptId,
      capabilityId: bundled.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Original bundled mapping.',
      idempotencyKey: 'r2-f4-orig',
    })
    if (orig.status !== 'ok') throw new Error('Expected ok')

    const splitPayload = {
      mappingId: orig.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [
        {
          conceptId: partA.conceptId,
          capabilityId: partA.capabilityId,
          relation: 'narrower' as const,
        },
        {
          conceptId: partB.conceptId,
          capabilityId: partB.capabilityId,
          relation: 'narrower' as const,
        },
      ],
      idempotencyKey: 'r2-f4-split-2',
    }

    const corrected = await owner.mutation(api.learnConcepts.correctConceptMapping, splitPayload)
    if (corrected.status !== 'ok') throw new Error('Expected ok')
    expect(corrected.replacementMappingIds).toHaveLength(2)
    const [firstReplacementId, secondReplacementId] = corrected.replacementMappingIds

    // Mutate and revoke the first replacement mapping
    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: firstReplacementId!,
      expectedMappingRevision: 1,
      idempotencyKey: 'r2-f4-dispute-first',
    })
    await owner.mutation(api.learnConcepts.revokeConceptMapping, {
      mappingId: firstReplacementId!,
      expectedMappingRevision: 2,
      idempotencyKey: 'r2-f4-revoke-first',
    })

    // Replay original multi-replacement correction -> must return BOTH original IDs in exact order
    const replayed = await owner.mutation(api.learnConcepts.correctConceptMapping, splitPayload)
    if (replayed.status !== 'ok') throw new Error('Expected ok')
    expect(replayed.receipt.replayed).toBe(true)
    expect(replayed.revokedMappingId).toBe(orig.receipt.mappingId)
    expect(replayed.replacementMappingIds).toEqual([firstReplacementId, secondReplacementId])
  })

  test('R3-F1: fences async drainMappingInvalidationBatch to cutoffMappingRevision and snapshot.createdAt <= disputeNow across re-approval before drain', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW + 60_000)
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })
    const fixture = await t.run(ctx => seedOwnerFixture(ctx, OWNER_A))

    const concept = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Async Fence Concept',
      canonicalDefinition: 'Verifies async invalidation continuation respects revision and timestamp fences.',
      initialCapability: { operation: 'Apply fence', depth: 'working' },
    })
    if (concept.status !== 'ok') throw new Error('Expected ok')

    const approved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${fixture.objectiveId}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      objectiveId: fixture.objectiveId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId,
      relation: 'exact',
      equivalenceBasis: 'Verified mapping at revision 1.',
      idempotencyKey: 'r3-f1-approve-1',
    })
    if (approved.status !== 'ok') throw new Error('Expected ok')
    const mappingId = approved.receipt.mappingId

    // Seed > 8 pre-dispute dependencies (pinnedRevision=1), > 8 pre-dispute
    // observations (mappingRevision=1), and > 8 pre-dispute frozen Briefs.
    const preDispute = await t.run(async (ctx) => {
      const targetKey = buildConceptTargetKey(concept.conceptId, concept.capabilityId!)
      const depIds: Id<'learnConceptDependencies'>[] = []
      const obsIds: Id<'learnConceptObservationLinks'>[] = []
      for (let i = 0; i < 12; i++) {
        depIds.push(await ctx.db.insert('learnConceptDependencies', {
          userId: OWNER_A,
          conceptId: concept.conceptId,
          mappingId,
          learningVoidId: fixture.learningVoidId,
          dependencyKind: 'submission',
          submissionId: fixture.submissionId,
          pinnedRevision: 1,
          createdAt: NOW + i,
        }))
        obsIds.push(await ctx.db.insert('learnConceptObservationLinks', {
          userId: OWNER_A,
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          targetKey,
          conceptId: concept.conceptId,
          conceptRevision: 1,
          capabilityId: concept.capabilityId!,
          capabilityDemandDigest: concept.capabilityDemandDigest!,
          mappingId,
          mappingRevision: 1,
          mappingEpoch: 1,
          useKind: 'knowledge',
          status: 'admitted',
          learningVoidId: fixture.learningVoidId,
          submissionId: fixture.submissionId,
          componentKey: `pre-dispute-comp-${i}`,
          componentRosterSize: 1,
          passed: true,
          heldOutMeasurement: false,
          knowledgeResetEpoch: 0,
          supportResetEpoch: 0,
          acceptedAt: NOW + i,
          availableAt: NOW + i,
          createdAt: NOW + i,
        }))
      }
      const briefIds: Id<'learnLearnerBriefSnapshots'>[] = []
      for (let i = 0; i < 10; i++) {
        const snap = await seedBriefSnapshot(ctx, fixture, OWNER_A, 'frozen', { withModelContext: true })
        briefIds.push(snap.snapshotId)
      }
      return { depIds, obsIds, briefIds }
    })

    // Dispute at disputeNow = NOW + 60_000 -> schedules async drainMappingInvalidationBatch
    // fenced to cutoffMappingRevision=1 and now=disputeNow.
    const disputeNow = NOW + 60_000
    const disputed = await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'r3-f1-dispute',
    })
    if (disputed.status !== 'ok') throw new Error('Expected ok')
    expect(disputed.invalidation?.continuationScheduled).toBe(true)

    // BEFORE draining scheduled continuation:
    // Advance time, re-approve the disputed mapping (revision 2 -> 3, attaches pinnedRevision=3 deps),
    // admit a fresh rev-3 observation, and freeze a new post-dispute Brief (createdAt > disputeNow).
    vi.setSystemTime(disputeNow + 5_000)
    const reapproved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId,
      expectedMappingRevision: 2,
      equivalenceBasis: 'Re-approved after audit at revision 3.',
      idempotencyKey: 'r3-f1-reapprove',
    })
    if (reapproved.status !== 'ok') throw new Error('Expected ok')
    expect(reapproved.receipt.mappingRevision).toBe(3)

    const postReapproval = await t.run(async (ctx) => {
      const obs = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId,
        expectedMappingRevision: 3,
        useKind: 'knowledge',
        submissionId: fixture.submissionId,
        scoringExecutionId: fixture.scoringExecutionId,
        attemptId: fixture.attemptId,
        caseId: fixture.caseId,
        componentKey: 'post-reapproval-comp',
        componentRosterSize: 1,
        passed: true,
        heldOutMeasurement: false,
        acceptedAt: disputeNow + 5_000,
        availableAt: disputeNow + 5_000,
        assessedCapability: true,
        t0Backed: true,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
        now: disputeNow + 5_000,
      })
      expect(obs.status).toBe('admitted')

      const postBrief = await seedBriefSnapshot(ctx, fixture, OWNER_A, 'frozen', { withModelContext: true })
      await ctx.db.patch(postBrief.snapshotId, {
        createdAt: disputeNow + 5_000,
        updatedAt: disputeNow + 5_000,
      })

      const rev3DepIds = (await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q => q.eq('userId', OWNER_A).eq('mappingId', mappingId))
        .collect())
        .filter(dep => dep.pinnedRevision === 3)
        .map(dep => dep._id)
      expect(rev3DepIds.length).toBeGreaterThan(0)

      return {
        obsId: obs.observationLinkId!,
        postBriefId: postBrief.snapshotId,
        rev3DepIds,
      }
    })

    // Now run the scheduled continuation batches to completion!
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    await t.run(async (ctx) => {
      // Pre-dispute (rev <= 1) dependencies & observations are drained
      for (const depId of preDispute.depIds) {
        expect((await ctx.db.get(depId))?.invalidatedAt).toBeDefined()
      }
      for (const obsId of preDispute.obsIds) {
        expect((await ctx.db.get(obsId))?.status).toBe('disputed')
      }
      // Pre-dispute Briefs (createdAt <= disputeNow) are invalidated
      for (const briefId of preDispute.briefIds) {
        expect((await ctx.db.get(briefId))?.status).toBe('invalidated')
      }

      // Post-reapproval (rev 3) dependencies & observation remain ACTIVE / ADMITTED!
      for (const depId of postReapproval.rev3DepIds) {
        expect((await ctx.db.get(depId))?.invalidatedAt).toBeUndefined()
      }
      const postObs = (await ctx.db.get(postReapproval.obsId))!
      expect(postObs.status).toBe('admitted')
      expect(postObs.invalidatedAt).toBeUndefined()

      // Post-dispute Brief (createdAt > disputeNow) remains FROZEN!
      const postBrief = (await ctx.db.get(postReapproval.postBriefId))!
      expect(postBrief.status).toBe('frozen')
      expect(postBrief.invalidatedAt).toBeUndefined()
    })
  })

  test('Stage B F1, F2, F3: syncs learningVoidId & hasConceptRecords on correction and re-approval, reconciles standalone submission thread Void, and enforces definition change on any supersedesConceptId', async () => {
    capabilityFlags.conceptIdentity = true
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: OWNER_A })

    const seeded = await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER_A, name: 'Stage B Tester' })
      const f = await seedMeasurementStorage(ctx, OWNER_A)
      const baseVoid = (await ctx.db.get(f.scope.learningVoidId))!
      const { _id: _vId, _creationTime: _vTime, hasConceptRecords: _hcr, ...voidFields } = baseVoid

      const voidForCorrect = await ctx.db.insert('learningVoids', { ...voidFields, title: 'Void For Correct' })
      const voidForReapprove = await ctx.db.insert('learningVoids', { ...voidFields, title: 'Void For Reapprove' })
      const voidForStandaloneObs = await ctx.db.insert('learningVoids', { ...voidFields, title: 'Void For Standalone Obs' })

      const threadForCorrect = await ctx.db.insert('learningThreads', {
        userId: OWNER_A,
        authorityKind: 'standalone',
        originalNeed: 'Thread attached later for correction',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'ready',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const contribForCorrect = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER_A,
        threadId: threadForCorrect,
        sourceFeature: 'chat',
        sourceIdentity: 'stageb-correct-msg',
        sourceRevision: `sha256:${'a'.repeat(64)}`,
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: `contrib:${OWNER_A}:stageb-correct-msg`,
        classification: 'non_factual',
        idempotencyKeyHash: `sha256:${'b'.repeat(64)}`,
        requestFingerprint: `sha256:${'c'.repeat(64)}`,
        metadata: {},
        sourceStatus: 'available',
        createdAt: NOW,
      })

      const threadForReapprove = await ctx.db.insert('learningThreads', {
        userId: OWNER_A,
        authorityKind: 'standalone',
        originalNeed: 'Thread attached later for reapproval',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'ready',
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      })
      const contribForReapprove = await ctx.db.insert('learningThreadContributions', {
        userId: OWNER_A,
        threadId: threadForReapprove,
        sourceFeature: 'chat',
        sourceIdentity: 'stageb-reapprove-msg',
        sourceRevision: `sha256:${'d'.repeat(64)}`,
        contributionKind: 'context',
        provenanceVersion: 'learn-adaptive.contribution.v1',
        provenanceKey: `contrib:${OWNER_A}:stageb-reapprove-msg`,
        classification: 'non_factual',
        idempotencyKeyHash: `sha256:${'e'.repeat(64)}`,
        requestFingerprint: `sha256:${'f'.repeat(64)}`,
        metadata: {},
        sourceStatus: 'available',
        createdAt: NOW,
      })

      const standaloneSlotId = await ctx.db.insert('learnResponseSlots', {
        ...f.base,
        evidenceStatus: 'available',
        scopeKind: 'standalone',
        threadId: f.threadId,
        activityId: f.activityId,
        threadRevision: 1,
        activityRevision: 1,
        activityContractVersion: 'diagnostic.v1',
        stage: 'diagnostic',
        slotKey: 'stageb-standalone-slot',
        blockId: 'block-stageb',
        promptDigest: DIGEST_SUBJECT,
        promptRevision: 1,
        responseFormatVersion: 'text.v1',
        deliveryExposureId: f.rows.learnAssessmentExposures,
        revision: 1,
        status: 'accepted',
      })
      const standaloneSubmissionId = await ctx.db.insert('learnResponses', {
        ...f.base,
        evidenceStatus: 'available',
        scopeKind: 'standalone',
        threadId: f.threadId,
        activityId: f.activityId,
        threadRevision: 1,
        activityRevision: 1,
        activityContractVersion: 'diagnostic.v1',
        responseSlotId: standaloneSlotId,
        acceptedAt: NOW,
        payloadDigest: DIGEST_SUBJECT,
        assistanceSnapshot: f.assistanceSnapshot,
        validitySnapshot: { ...f.validitySnapshot, measurementEligible: false },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: 'response.v1',
        disclosurePolicyVersion: 'disclosure.v1',
        receiptId: f.rows.learnResponseCommandReceipts,
      })

      return {
        voidForCorrect,
        voidForReapprove,
        voidForStandaloneObs,
        otherVoidId: f.scope.learningVoidId,
        threadForCorrect,
        contribForCorrect,
        threadForReapprove,
        contribForReapprove,
        standaloneThreadId: f.threadId,
        standaloneSubmissionId,
      }
    })

    const c1 = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Stage B Concept 1',
      canonicalDefinition: 'Original canonical meaning for Stage B.',
      initialCapability: { operation: 'Apply Stage B 1', depth: 'working', criterionKeys: ['c-1'] },
    })
    const c2 = await owner.mutation(api.learnConcepts.createConcept, {
      label: 'Stage B Concept 2',
      canonicalDefinition: 'Second canonical meaning for Stage B.',
      initialCapability: { operation: 'Apply Stage B 2', depth: 'working', criterionKeys: ['c-1'] },
    })
    if (c1.status !== 'ok' || c2.status !== 'ok') throw new Error('Expected ok')

    // Stage B F3: supersedesConceptId with identical definition MUST reject even when markPriorSuperseded is false
    await expect(owner.mutation(api.learnConcepts.createConcept, {
      label: 'Same Meaning Non-Superseding Link',
      canonicalDefinition: 'Original canonical meaning for Stage B.',
      supersedesConceptId: c1.conceptId,
      relationToPrior: 'broader',
      markPriorSuperseded: false,
    })).rejects.toThrow('Meaning change requires an updated semantic definition')

    // Stage B F1a: standalone thread -> Void attachment -> correctConceptMapping
    const mForCorrect = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `contribution:${seeded.contribForCorrect}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      threadId: seeded.threadForCorrect,
      contributionId: seeded.contribForCorrect,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'related',
      idempotencyKey: 'stageb-f1-correct-init',
    })
    if (mForCorrect.status !== 'ok') throw new Error('Expected ok')

    // Attach standalone thread to voidForCorrect AFTER initial mapping creation
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.threadForCorrect, { learningVoidId: seeded.voidForCorrect })
      expect((await ctx.db.get(seeded.voidForCorrect))?.hasConceptRecords).toBeUndefined()
    })

    const corrected = await owner.mutation(api.learnConcepts.correctConceptMapping, {
      mappingId: mForCorrect.receipt.mappingId,
      expectedMappingRevision: 1,
      replacements: [{
        conceptId: c2.conceptId,
        capabilityId: c2.capabilityId,
        relation: 'related',
      }],
      idempotencyKey: 'stageb-f1-correct-run',
    })
    if (corrected.status !== 'ok') throw new Error('Expected ok')

    await t.run(async (ctx) => {
      expect((await ctx.db.get(seeded.voidForCorrect))?.hasConceptRecords).toBe(true)
      const replacementId = corrected.replacementMappingIds[0]!
      const replacement = (await ctx.db.get(replacementId))!
      expect(replacement.learningVoidId).toBe(seeded.voidForCorrect)
      const prior = (await ctx.db.get(mForCorrect.receipt.mappingId))!
      expect(prior.learningVoidId).toBe(seeded.voidForCorrect)
      const repEvents = await ctx.db
        .query('learnConceptMappingEvents')
        .withIndex('by_userId_and_mappingId_and_sequence', q =>
          q.eq('userId', OWNER_A).eq('mappingId', replacementId),
        )
        .collect()
      expect(repEvents.every(e => e.learningVoidId === seeded.voidForCorrect)).toBe(true)
      const repDeps = await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER_A).eq('mappingId', replacementId),
        )
        .collect()
      expect(repDeps.length).toBeGreaterThan(0)
      expect(repDeps.every(d => d.learningVoidId === seeded.voidForCorrect)).toBe(true)
    })

    // Stage B F1b: standalone thread -> Void attachment -> disputed -> approveConceptMapping (mode: 'existing')
    const mForReapprove = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'cross_feature_contribution',
      subjectKey: `contribution:${seeded.contribForReapprove}`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT_2,
      threadId: seeded.threadForReapprove,
      contributionId: seeded.contribForReapprove,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'related',
      idempotencyKey: 'stageb-f1-reapprove-init',
    })
    if (mForReapprove.status !== 'ok') throw new Error('Expected ok')

    await owner.mutation(api.learnConcepts.disputeConceptMapping, {
      mappingId: mForReapprove.receipt.mappingId,
      expectedMappingRevision: 1,
      idempotencyKey: 'stageb-f1-reapprove-dispute',
    })

    // Attach standalone thread to voidForReapprove BEFORE re-approval
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.threadForReapprove, { learningVoidId: seeded.voidForReapprove })
      expect((await ctx.db.get(seeded.voidForReapprove))?.hasConceptRecords).toBeUndefined()
    })

    const reapproved = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      mappingId: mForReapprove.receipt.mappingId,
      expectedMappingRevision: 2,
      idempotencyKey: 'stageb-f1-reapprove-approve',
    })
    if (reapproved.status !== 'ok') throw new Error('Expected ok')

    await t.run(async (ctx) => {
      expect((await ctx.db.get(seeded.voidForReapprove))?.hasConceptRecords).toBe(true)
      const mapping = (await ctx.db.get(mForReapprove.receipt.mappingId))!
      expect(mapping.learningVoidId).toBe(seeded.voidForReapprove)
      const reapproveEvents = await ctx.db
        .query('learnConceptMappingEvents')
        .withIndex('by_userId_and_mappingId_and_sequence', q =>
          q.eq('userId', OWNER_A).eq('mappingId', mForReapprove.receipt.mappingId).eq('sequence', 3),
        )
        .collect()
      expect(reapproveEvents).toHaveLength(1)
      expect(reapproveEvents[0]?.learningVoidId).toBe(seeded.voidForReapprove)
      const freshDeps = (await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER_A).eq('mappingId', mForReapprove.receipt.mappingId),
        )
        .collect()).filter(d => d.pinnedRevision === 3)
      expect(freshDeps.length).toBeGreaterThan(0)
      expect(freshDeps.every(d => d.learningVoidId === seeded.voidForReapprove)).toBe(true)
    })

    // Stage B F2: standalone submission thread Void reconciliation & mismatch rejection
    const standaloneMap = await owner.mutation(api.learnConcepts.approveConceptMapping, {
      subjectKind: 'assessed_response_component',
      subjectKey: `submission:${seeded.standaloneSubmissionId}:stageb`,
      subjectRevision: 1,
      subjectDigest: DIGEST_SUBJECT,
      submissionId: seeded.standaloneSubmissionId,
      conceptId: c1.conceptId,
      capabilityId: c1.capabilityId,
      relation: 'exact',
      coveredCriterionKeys: ['c-1'],
      equivalenceBasis: 'Standalone submission component.',
      idempotencyKey: 'stageb-f2-standalone-map',
    })
    if (standaloneMap.status !== 'ok') throw new Error('Expected ok')

    await t.run(async (ctx) => {
      // Attach standalone submission's thread to voidForStandaloneObs & clear mapping.learningVoidId
      await ctx.db.patch(seeded.standaloneThreadId, { learningVoidId: seeded.voidForStandaloneObs })
      await ctx.db.patch(standaloneMap.receipt.mappingId, { learningVoidId: undefined })
      expect((await ctx.db.get(seeded.voidForStandaloneObs))?.hasConceptRecords).toBeUndefined()

      // Conflicting input.learningVoidId MUST reject
      await expect(linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: standaloneMap.receipt.mappingId,
        useKind: 'support_only',
        submissionId: seeded.standaloneSubmissionId,
        learningVoidId: seeded.otherVoidId,
        componentKey: 'stageb-mismatch-input',
        componentRosterSize: 1,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: false,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
      })).rejects.toThrow('learningVoidId does not match submission thread learningVoidId')

      // Conflicting mapping.learningVoidId MUST reject
      await ctx.db.patch(standaloneMap.receipt.mappingId, { learningVoidId: seeded.otherVoidId })
      await expect(linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: standaloneMap.receipt.mappingId,
        useKind: 'support_only',
        submissionId: seeded.standaloneSubmissionId,
        componentKey: 'stageb-mismatch-mapping',
        componentRosterSize: 1,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: false,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
      })).rejects.toThrow('Mapping learningVoidId does not match submission thread learningVoidId')

      // Without explicit learningVoidId, propagates submissionThread.learningVoidId to link, dep, and hasConceptRecords
      await ctx.db.patch(standaloneMap.receipt.mappingId, { learningVoidId: undefined })
      const admitted = await linkConceptObservationForOwnerInTx(ctx, OWNER_A, {
        mappingId: standaloneMap.receipt.mappingId,
        useKind: 'support_only',
        submissionId: seeded.standaloneSubmissionId,
        componentKey: 'stageb-fallback-void',
        componentRosterSize: 1,
        heldOutMeasurement: false,
        acceptedAt: NOW,
        availableAt: NOW,
        assessedCapability: true,
        t0Backed: false,
        unassisted: true,
        serverScoredValid: true,
        completePins: true,
        caseClean: true,
      })
      expect(admitted.status).toBe('admitted')
      expect((await ctx.db.get(seeded.voidForStandaloneObs))?.hasConceptRecords).toBe(true)
      const obsLink = (await ctx.db.get(admitted.observationLinkId!))!
      expect(obsLink.learningVoidId).toBe(seeded.voidForStandaloneObs)
      expect(obsLink.threadId).toBe(seeded.standaloneThreadId)
      const obsDep = (await ctx.db
        .query('learnConceptDependencies')
        .withIndex('by_userId_and_mappingId', q =>
          q.eq('userId', OWNER_A).eq('mappingId', standaloneMap.receipt.mappingId),
        )
        .collect()).find(d => d.observationLinkId === admitted.observationLinkId)
      expect(obsDep?.learningVoidId).toBe(seeded.voidForStandaloneObs)
    })
  })
})
