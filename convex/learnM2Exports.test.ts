/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import {
  LEARN_M2_ICS_EXPORT_VERSION,
  LEARN_M2_ICS_MIME_TYPE,
  LEARN_M2_ICS_PRODID,
} from '../shared/learn-m2-ics-export'
import { LEARN_M2_TRANSCRIPT_VERSION } from '../shared/learn-m2-transcript-export'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { buildConceptTargetKey } from './lib/learnConceptIdentity'
import schema from './schema'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER_A = 'https://m2-exports.example|owner-a'
const OWNER_B = 'https://m2-exports.example|owner-b'
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`

const PRIVACY_CANARIES = {
  privateDocFilename: 'PRIVATE_UPLOAD_FILENAME_CANARY_101.pdf',
  privateSourceExcerpt: 'PRIVATE_SOURCE_EXCERPT_CANARY_202',
  privateRubricInstructions: 'PRIVATE_RUBRIC_INSTRUCTIONS_CANARY_303',
  privateGradingCriteria: 'PRIVATE_GRADING_CRITERIA_CANARY_404',
  privateRubricSnapshot: 'PRIVATE_RUBRIC_SNAPSHOT_CANARY_505',
  learnerDraftResponse: 'LEARNER_RAW_DRAFT_RESPONSE_CANARY_606',
  criterionResultsAnswerKey: 'PRIVATE_ANSWER_KEY_CRITERION_CANARY_707',
  privateSourceTitle: 'PRIVATE_SOURCE_TITLE_CANARY_808',
} as const

function unfoldIcs(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/gu, '').split('\r\n').filter(Boolean)
}

async function seedOwnerBase(
  t: ReturnType<typeof convexTest>,
  ownerId: string,
  title = 'Linear Algebra',
) {
  const now = Date.UTC(2026, 11, 14, 10, 0, 0)
  return await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: ownerId,
      name: 'Learner',
      email: 'learner@example.com',
    })

    const folderId = await ctx.db.insert('folders', {
      userId: ownerId,
      name: `${title} Folder`,
      documentCount: 1,
    })

    const storageId = await ctx.storage.store(new Blob(['private document bytes']))
    const documentId = await ctx.db.insert('documents', {
      userId: ownerId,
      folderId,
      filename: PRIVACY_CANARIES.privateDocFilename,
      fileId: storageId,
      fileSize: 128,
      mimeType: 'application/pdf',
      status: 'success',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.rev.1',
    })

    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: ownerId,
      folderId,
      title,
      status: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: ownerId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })

    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: ownerId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      sourcePolicy: 'folder_only',
      createdAt: now,
      updatedAt: now,
    })

    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: ownerId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: PRIVACY_CANARIES.privateSourceTitle,
    })

    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: ownerId,
      learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.rev.1',
      createdAt: now,
      updatedAt: now,
    })

    await ctx.db.insert('learnSourceExcerpts', {
      userId: ownerId,
      sourceSnapshotId,
      locator: 'page:1',
      excerpt: PRIVACY_CANARIES.privateSourceExcerpt,
      rightsStatus: 'permitted',
    })

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: ownerId,
      learningVoidId,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })

    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: ownerId,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })

    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    return {
      now,
      folderId,
      documentId,
      learningVoidId,
      blueprintRevisionId,
      sourceIdentityId,
      sourceSnapshotId,
      studyPlanId,
      studyPlanRevisionId,
    }
  })
}

describe('convex/learnM2Exports (registered convexTest integration)', () => {
  test('denies unauthenticated callers, cross-user learningVoidId access, and account deletion tombstones', async () => {
    const t = convexTest(schema, modules)
    const ownerA = await seedOwnerBase(t, OWNER_A, 'Linear Algebra')
    await seedOwnerBase(t, OWNER_B, 'Macroeconomics')

    // Unauthenticated calls fail closed.
    await expect(t.query(api.learnM2Exports.exportStudyScheduleIcs, {})).rejects.toThrow(/Unauthenticated/u)
    await expect(t.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {})).rejects.toThrow(/Unauthenticated/u)

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const asB = t.withIdentity({ tokenIdentifier: OWNER_B })

    // Cross-user denial when User B passes User A's learningVoidId.
    await expect(
      asB.query(api.learnM2Exports.exportStudyScheduleIcs, { learningVoidId: ownerA.learningVoidId }),
    ).rejects.toThrow(/not found for authenticated owner/u)

    await expect(
      asB.query(api.learnM2Exports.exportVerifiedAcademicTranscript, { learningVoidId: ownerA.learningVoidId }),
    ).rejects.toThrow(/not found for authenticated owner/u)

    // Pre-DB short-circuit rejects invalid bounds and limit > 200.
    await expect(
      asA.query(api.learnM2Exports.exportStudyScheduleIcs, { limit: 201 }),
    ).rejects.toThrow(/between 1 and 200/u)
    await expect(
      asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
        fromUtcMs: Date.UTC(2026, 11, 20),
        toUtcMs: Date.UTC(2026, 11, 15),
      }),
    ).rejects.toThrow(/less than or equal/u)

    // Account deletion tombstone blocks export immediately (G-01).
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A,
        status: 'active',
        phase: 'learnV2',
        startedAt: ownerA.now,
        updatedAt: ownerA.now,
      })
    })
    await expect(asA.query(api.learnM2Exports.exportStudyScheduleIcs, {})).rejects.toThrow(/Account deletion/u)
    await expect(asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {})).rejects.toThrow(/Account deletion/u)
  })

  test('exports RFC 5545 .ics calendar strictly scoped to owner, date window, void filter, and schedule-only allowlist', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Linear Algebra')
    const baseB = await seedOwnerBase(t, OWNER_B, 'Secret Other User Subject')

    const t1 = Date.UTC(2026, 11, 15, 14, 0, 0)
    const t2 = Date.UTC(2026, 11, 16, 16, 0, 0)
    const t3 = Date.UTC(2026, 11, 22, 10, 0, 0)

    const seeded = await t.run(async (ctx) => {
      const objA = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 1,
        title: 'Eigenvalues',
        capability: 'Compute eigenvalues',
        assessmentContract: {
          version: LEARN_V2_ASSESSMENT_V2_VERSION,
          kind: 'bounded_rubric',
          responseFormat: 'short_text',
          instructions: PRIVACY_CANARIES.privateRubricInstructions,
          passingScorePercent: 80,
          criteria: [
            { key: 'eigen-eq', description: PRIVACY_CANARIES.privateGradingCriteria, weightPercent: 100 },
          ],
          essentialCriterionKeys: ['eigen-eq'],
        },
      })

      const objB = await ctx.db.insert('learnObjectives', {
        userId: OWNER_B,
        blueprintRevisionId: baseB.blueprintRevisionId,
        order: 1,
        title: 'User B Objective',
      })

      const sess1 = await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        primaryObjectiveId: objA,
        status: 'planned',
        revision: 1,
        scheduledStartAt: t1,
        scheduledEndAt: t1 + 30 * 60_000,
        placementKind: 'learning',
      })

      const sess2 = await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        primaryObjectiveId: objA,
        status: 'ready',
        revision: 1,
        scheduledStartAt: t2,
        scheduledEndAt: t2 + 45 * 60_000,
        assessmentPurpose: 'retained_transfer',
      })

      // Cancelled session MUST be excluded.
      await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        primaryObjectiveId: objA,
        status: 'cancelled',
        revision: 1,
        scheduledStartAt: t1 + 2 * 3_600_000,
        scheduledEndAt: t1 + 2 * 3_600_000 + 30 * 60_000,
      })

      // Outside date window when filtered to Dec 15-17.
      const sess3 = await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        primaryObjectiveId: objA,
        status: 'planned',
        revision: 1,
        scheduledStartAt: t3,
        scheduledEndAt: t3 + 25 * 60_000,
      })

      // User B's session MUST never leak into User A's export.
      await ctx.db.insert('studySessions', {
        userId: OWNER_B,
        studyPlanRevisionId: baseB.studyPlanRevisionId,
        primaryObjectiveId: objB,
        status: 'planned',
        revision: 1,
        scheduledStartAt: t1,
        scheduledEndAt: t1 + 30 * 60_000,
      })

      // Private session content + rubric snapshot must never leak into ICS.
      await ctx.db.insert('sessionContent', {
        userId: OWNER_A,
        studySessionId: sess1,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objA,
        revision: 1,
        status: 'published',
        assessmentRubricSnapshot: PRIVACY_CANARIES.privateRubricSnapshot,
        createdAt: baseA.now,
      })

      return { sess1, sess2, sess3 }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const res = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: baseA.learningVoidId,
      fromUtcMs: Date.UTC(2026, 11, 15, 0, 0, 0),
      toUtcMs: Date.UTC(2026, 11, 17, 23, 59, 59),
      limit: 50,
    })

    expect(res.version).toBe(LEARN_M2_ICS_EXPORT_VERSION)
    expect(res.mimeType).toBe(LEARN_M2_ICS_MIME_TYPE)
    expect(res.filename).toBe('budds-study-schedule-linear-algebra.ics')
    expect(res.eventCount).toBe(2)

    const lines = unfoldIcs(res.icsContent)
    expect(lines).toContain(`PRODID:${LEARN_M2_ICS_PRODID}`)
    expect(lines).toContain(`UID:budds-session-${String(seeded.sess1)}@budds.app`)
    expect(lines).toContain(`UID:budds-session-${String(seeded.sess2)}@budds.app`)
    expect(lines).not.toContain(`UID:budds-session-${String(seeded.sess3)}@budds.app`)
    expect(lines).toContain('SUMMARY:Linear Algebra — Study session')
    expect(lines).toContain('SUMMARY:Linear Algebra — Retained transfer check')

    // Zero cross-user or private-source/rubric/owner-id leaks in ICS.
    expect(res.icsContent).not.toContain('Secret Other User Subject')
    expect(res.icsContent).not.toContain(OWNER_A)
    for (const canary of Object.values(PRIVACY_CANARIES)) {
      expect(res.icsContent).not.toContain(canary)
    }
  })

  test('reproduces exact Independent & Retained proof dates, refuses non-verified promotion, blocks private/Learn-#20 leaks, and fails closed on rights withdrawal & open disputes', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Linear Algebra <script>alert("xss")</script>')
    await seedOwnerBase(t, OWNER_B, 'Foreign User Biology')

    const indepAt1 = Date.UTC(2026, 10, 1, 11, 22, 33)
    const retainedAt1 = Date.UTC(2026, 11, 5, 16, 44, 55)
    const indepAt2 = Date.UTC(2026, 11, 8, 9, 10, 11)
    const v1IndepAt = Date.UTC(2026, 11, 9, 13, 14, 15)

    const ids = await t.run(async (ctx) => {
      const makeObjective = async (order: number, stableKey: string, title: string, capability: string) =>
        await ctx.db.insert('learnObjectives', {
          userId: OWNER_A,
          blueprintRevisionId: baseA.blueprintRevisionId,
          order,
          stableKey,
          title,
          capability,
          assessmentContract: {
            version: LEARN_V2_ASSESSMENT_V2_VERSION,
            kind: 'bounded_rubric',
            responseFormat: 'short_text',
            instructions: PRIVACY_CANARIES.privateRubricInstructions,
            passingScorePercent: 80,
            criteria: [
              { key: 'core-proof', description: PRIVACY_CANARIES.privateGradingCriteria, weightPercent: 100 },
            ],
            essentialCriterionKeys: ['core-proof'],
          },
        })

      const objRetained = await makeObjective(1, 'obj-retained', 'Diagonalize symmetric matrices', 'Diagonalize symmetric matrices')
      const objIndependent = await makeObjective(2, 'obj-indep', 'Compute vector projections', 'Compute orthogonal projections')
      const objPractising = await makeObjective(3, 'obj-practising', 'Determinant expansion', 'Expand 3x3 determinants')
      const objRevoked = await makeObjective(4, 'obj-revoked', 'Singular value decomposition', 'Compute SVD factors')
      const objGuidedV1 = await makeObjective(5, 'obj-guided-v1', 'Gaussian elimination', 'Solve systems with guided hints')
      const objIndepV1 = await makeObjective(6, 'obj-indep-v1', 'Matrix rank & nullity', 'Determine rank and nullity')

      for (const objId of [objRetained, objIndependent, objPractising, objRevoked, objGuidedV1, objIndepV1]) {
        await ctx.db.insert('learnObjectiveSources', {
          userId: OWNER_A,
          objectiveId: objId,
          sourceSnapshotId: baseA.sourceSnapshotId,
          coverage: 'strong',
        })
      }

      // Seed Concept Identity + Approved Mappings for objRetained and objIndependent.
      const conceptRetained = await ctx.db.insert('learnConcepts', {
        userId: OWNER_A,
        conceptKey: 'spectral-theorem',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'active',
        currentRevision: 1,
        label: 'Spectral Theorem',
        aliases: [],
        canonicalDefinition: 'Real symmetric matrices are orthogonally diagonalizable.',
        disambiguators: [],
        inclusions: [],
        exclusions: [],
        definitionDigest: DIGEST_A,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })
      const capRetained = await ctx.db.insert('learnConceptCapabilities', {
        userId: OWNER_A,
        conceptId: conceptRetained,
        capabilityKey: 'diagonalize-symmetric',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        operation: 'Construct orthogonal eigenbasis and diagonalize symmetric matrix',
        coverageSummary: 'Symmetric matrices',
        exclusions: [],
        depth: 'working',
        assumptionsContext: 'Real finite-dimensional space',
        transferDemand: 'far',
        permittedSupport: 'unassisted',
        responseRequirement: 'Worked derivation',
        scoringDemandDigest: DIGEST_A,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        criterionKeys: ['core-proof'],
        demandDigest: DIGEST_A,
        createdAt: baseA.now,
      })
      await ctx.db.insert('learnConceptMappings', {
        userId: OWNER_A,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${String(objRetained)}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_A,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objRetained,
        conceptId: conceptRetained,
        conceptRevision: 1,
        capabilityId: capRetained,
        capabilityDemandDigest: DIGEST_A,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['core-proof'],
        equivalenceBasis: 'Direct capability match',
        lastEventSequence: 1,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      const conceptIndep = await ctx.db.insert('learnConcepts', {
        userId: OWNER_A,
        conceptKey: 'orthogonal-projection',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'active',
        currentRevision: 1,
        label: 'Orthogonal Projection',
        aliases: [],
        canonicalDefinition: 'Projection onto a subspace minimizing Euclidean distance.',
        disambiguators: [],
        inclusions: [],
        exclusions: [],
        definitionDigest: DIGEST_B,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })
      const capIndep = await ctx.db.insert('learnConceptCapabilities', {
        userId: OWNER_A,
        conceptId: conceptIndep,
        capabilityKey: 'project-onto-subspace',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        operation: 'Compute orthogonal projection onto a spanned subspace',
        coverageSummary: 'Inner product spaces',
        exclusions: [],
        depth: 'working',
        assumptionsContext: 'Euclidean inner product',
        transferDemand: 'near',
        permittedSupport: 'unassisted',
        responseRequirement: 'Short derivation',
        scoringDemandDigest: DIGEST_B,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        criterionKeys: ['core-proof'],
        demandDigest: DIGEST_B,
        createdAt: baseA.now,
      })
      await ctx.db.insert('learnConceptMappings', {
        userId: OWNER_A,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${String(objIndependent)}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_B,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objIndependent,
        conceptId: conceptIndep,
        conceptRevision: 1,
        capabilityId: capIndep,
        capabilityDemandDigest: DIGEST_B,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['core-proof'],
        equivalenceBasis: 'Direct capability match',
        lastEventSequence: 1,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      // Seed Mastery Ladder records: Retained, Independent, Practising (not verified), Revoked (not verified).
      const ladderRetained = await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: `scope:${String(objRetained)}`,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objRetained,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 2,
        lastDecisionSequence: 6,
        independentBasis: [],
        independentAttainedAtUtcMs: indepAt1,
        retainedBasis: [],
        retainedAttainedAtUtcMs: retainedAt1,
        lastVerifiedResultAtUtcMs: retainedAt1,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      const ladderIndep = await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: `scope:${String(objIndependent)}`,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objIndependent,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung: 'independent',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 3,
        independentBasis: [],
        independentAttainedAtUtcMs: indepAt2,
        retainedBasis: [],
        lastVerifiedResultAtUtcMs: indepAt2,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      // Non-verified Practising ladder record -> MUST NOT be promoted.
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: `scope:${String(objPractising)}`,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objPractising,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung: 'practising',
        liveReadiness: false,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 1,
        practisingAtUtcMs: indepAt2,
        independentBasis: [],
        retainedBasis: [],
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      // Revoked ladder record (`needs_review`) + stale v1 `independent` masteryRecord on same objective -> MUST NOT appear!
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: `scope:${String(objRevoked)}`,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objRevoked,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung: 'needs_review',
        liveReadiness: false,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 2,
        recordRevision: 3,
        lastDecisionSequence: 5,
        independentBasis: [],
        retainedBasis: [],
        revokedAtUtcMs: retainedAt1,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objRevoked,
        state: 'independent',
        firstIndependentPassAt: indepAt1,
        updatedAt: baseA.now,
      })

      // Assisted-only v1 `guided` masteryRecord -> MUST NOT be promoted!
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objGuidedV1,
        state: 'guided',
        lastAttemptAt: v1IndepAt,
        updatedAt: baseA.now,
      })

      // Verified v1 `independent` masteryRecord without ladder record -> SHOULD appear with verbatim timestamp.
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objIndepV1,
        state: 'independent',
        firstIndependentPassAt: v1IndepAt,
        updatedAt: baseA.now,
      })

      // Seed toxic learner draft + criterionResultsJson + rubricSnapshot in masteryAttempts.
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objRetained,
        kind: 'independent_application',
        attemptedAt: indepAt1,
        idempotencyKey: 'attempt-canary-1',
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        response: PRIVACY_CANARIES.learnerDraftResponse,
        rubricSnapshot: PRIVACY_CANARIES.privateRubricSnapshot,
        criterionResultsJson: JSON.stringify({ answerKey: PRIVACY_CANARIES.criterionResultsAnswerKey }),
      })

      const depIndep = await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: OWNER_A,
        ladderRecordId: ladderIndep,
        learningVoidId: baseA.learningVoidId,
        dependencyKind: 'source_snapshot',
        sourceSnapshotId: baseA.sourceSnapshotId,
        pinnedRevision: 1,
        createdAt: baseA.now,
      })

      return {
        conceptRetained,
        capRetained,
        conceptIndep,
        capIndep,
        ladderRetained,
        ladderIndep,
        depIndep,
      }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const exported = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {})

    expect(exported.transcript.transcriptVersion).toBe(LEARN_M2_TRANSCRIPT_VERSION)
    expect(exported.transcript.summary).toEqual({
      totalSubjects: 1,
      totalVerifiedCapabilities: 3,
      independentCount: 2,
      retainedCount: 1,
    })

    const caps = exported.transcript.subjects[0]!.capabilities
    expect(caps.map(c => c.conceptKey)).toEqual([
      'spectral-theorem',
      'objective:obj-indep-v1',
      'orthogonal-projection',
    ])

    // Exact verbatim ISO timestamps reproduced from stored records.
    const spectral = caps.find(c => c.conceptKey === 'spectral-theorem')!
    expect(spectral).toMatchObject({
      proofTier: 'retained',
      verificationSource: 'mastery_ladder_v2',
      independentVerifiedAt: new Date(indepAt1).toISOString(),
      retainedVerifiedAt: new Date(retainedAt1).toISOString(),
    })

    const ortho = caps.find(c => c.conceptKey === 'orthogonal-projection')!
    expect(ortho).toMatchObject({
      proofTier: 'independent',
      verificationSource: 'mastery_ladder_v2',
      independentVerifiedAt: new Date(indepAt2).toISOString(),
      retainedVerifiedAt: null,
    })

    const v1Rank = caps.find(c => c.conceptKey === 'objective:obj-indep-v1')!
    expect(v1Rank).toMatchObject({
      proofTier: 'independent',
      verificationSource: 'mastery_record_v1',
      independentVerifiedAt: new Date(v1IndepAt).toISOString(),
      retainedVerifiedAt: null,
    })

    // Non-verified, practising, revoked, and assisted-only guided states are excluded.
    const serializedAll = `${JSON.stringify(exported.transcript)}\n${exported.markdown}\n${exported.printableHtml}`
    expect(serializedAll).not.toContain('Determinant expansion')
    expect(serializedAll).not.toContain('Singular value decomposition')
    expect(serializedAll).not.toContain('Gaussian elimination')
    expect(serializedAll).not.toContain('Foreign User Biology')

    // ZERO private-source, Learn #20 rubric/answer-key/criterionResults, or owner ID leaks!
    expect(serializedAll).not.toContain(OWNER_A)
    for (const canary of Object.values(PRIVACY_CANARIES)) {
      expect(serializedAll).not.toContain(canary)
    }

    // Strict HTML escaping in printableHtml (zero raw <script> tags).
    expect(exported.printableHtml).not.toContain('<script>')
    expect(exported.printableHtml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')

    // Open knowledge dispute excludes the disputed concept target fail-closed (G-01).
    const disputeId = await t.run(async (ctx) => {
      const targetKey = buildConceptTargetKey(ids.conceptRetained, ids.capRetained)
      return await ctx.db.insert('learnLearnerModelEvents', {
        userId: OWNER_A,
        policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
        sequence: 1,
        eventKind: 'evidence_disputed',
        actor: 'owner',
        targetKey,
        disputeLayer: 'knowledge',
        disputeStatus: 'open',
        reasonCode: 'learner_contested_scoring',
        createdAt: baseA.now,
      })
    })
    const afterDispute = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {})
    expect(afterDispute.transcript.subjects[0]!.capabilities.map(c => c.conceptKey)).not.toContain('spectral-theorem')
    expect(afterDispute.transcript.summary.totalVerifiedCapabilities).toBe(2)

    // Clear dispute, then withdraw rights on backing source snapshot -> ALL capabilities backed by it fail closed (G-01)!
    await t.run(async (ctx) => {
      await ctx.db.patch(disputeId as Id<'learnLearnerModelEvents'>, { disputeStatus: 'withdrawn' })
      await ctx.db.patch(baseA.sourceSnapshotId, { rightsStatus: 'prohibited' })
    })
    const afterWithdrawal = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {})
    expect(afterWithdrawal.transcript.subjects).toEqual([])
    expect(afterWithdrawal.transcript.summary.totalVerifiedCapabilities).toBe(0)
  })
})
