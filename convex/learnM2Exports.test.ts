/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, test, vi } from 'vitest'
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
import {
  approveConceptMappingInTx,
  buildConceptTargetKey,
  createOrUpdateConceptInTx,
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import {
  commitVerifiedPublicAccess,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import { openEvidenceDisputeInTx } from './lib/learnV2LearnerModelControls'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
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

  test('regression #1: 129th revoked ladder record beyond scan cap NEVER leaks through v1 masteryRecords fallback', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Large Subject')
    const indepAt = Date.UTC(2026, 10, 10, 12, 0, 0)
    const revokedAt = Date.UTC(2026, 11, 10, 12, 0, 0)

    await t.run(async (ctx) => {
      // Seed 128 practising ladder records to saturate the 128-row void scan cap.
      for (let idx = 1; idx <= 128; idx++) {
        const objId = await ctx.db.insert('learnObjectives', {
          userId: OWNER_A,
          blueprintRevisionId: baseA.blueprintRevisionId,
          order: idx,
          stableKey: `filler-${idx}`,
          title: `Filler Objective ${idx}`,
        })
        await ctx.db.insert('learnMasteryLadderRecords', {
          userId: OWNER_A,
          scopeKey: `scope:filler:${idx}`,
          learningVoidId: baseA.learningVoidId,
          blueprintRevisionId: baseA.blueprintRevisionId,
          objectiveId: objId,
          assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
          rung: 'practising',
          liveReadiness: false,
          evidenceAvailability: 'available',
          proofSequenceEpoch: 1,
          recordRevision: 1,
          lastDecisionSequence: 1,
          independentBasis: [],
          retainedBasis: [],
          createdAt: baseA.now,
          updatedAt: baseA.now,
        })
      }

      // 129th objective: revoked in Mastery Ladder, but stale v1 masteryRecords still says `independent`.
      const obj129 = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 129,
        stableKey: 'revoked-129',
        title: 'Revoked 129th Objective',
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: 'scope:revoked:129',
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: obj129,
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
        revokedAtUtcMs: revokedAt,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: obj129,
        state: 'independent',
        firstIndependentPassAt: indepAt,
        updatedAt: baseA.now,
      })
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const exported = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: baseA.learningVoidId,
    })

    expect(exported.transcript.subjects).toEqual([])
    expect(exported.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(exported.markdown).not.toContain('Revoked 129th Objective')
  })

  test('regression #2: submission-scoped open knowledge dispute excludes affected capability via observation links', async () => {
    const t = convexTest(schema, modules)
    const indepAt = Date.UTC(2026, 10, 15, 9, 0, 0)

    const seeded = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER_A)
      const now = Date.UTC(2026, 11, 14, 10, 0, 0)
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER_A,
        name: 'Learner',
        email: 'learner@example.com',
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
      await ctx.db.patch(m.learningVoidId, { activeBlueprintRevisionId: m.scope.blueprintRevisionId })
      const submissionId = m.rows.learnResponses as Id<'learnResponses'>
      const objectiveId = m.scope.objectiveId
      const blueprintRevisionId = m.scope.blueprintRevisionId

      const conceptId = await ctx.db.insert('learnConcepts', {
        userId: OWNER_A,
        conceptKey: 'bayes-theorem',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'active',
        currentRevision: 1,
        label: 'Bayes Theorem',
        aliases: [],
        canonicalDefinition: 'Posterior probability update given prior and likelihood.',
        disambiguators: [],
        inclusions: [],
        exclusions: [],
        definitionDigest: DIGEST_A,
        createdAt: now,
        updatedAt: now,
      })
      const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
        userId: OWNER_A,
        conceptId,
        capabilityKey: 'compute-posterior',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        operation: 'Compute posterior probability from conditional rates',
        coverageSummary: 'Discrete Bayes updates',
        exclusions: [],
        depth: 'working',
        assumptionsContext: 'Positive marginal probability',
        transferDemand: 'near',
        permittedSupport: 'unassisted',
        responseRequirement: 'Short numeric derivation',
        scoringDemandDigest: DIGEST_A,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        criterionKeys: ['posterior'],
        demandDigest: DIGEST_A,
        createdAt: now,
      })
      const mappingId = await ctx.db.insert('learnConceptMappings', {
        userId: OWNER_A,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${String(objectiveId)}`,
        subjectRevision: 1,
        subjectDigest: DIGEST_A,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId,
        objectiveId,
        conceptId,
        conceptRevision: 1,
        capabilityId,
        capabilityDemandDigest: DIGEST_A,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['posterior'],
        equivalenceBasis: 'Direct capability match',
        lastEventSequence: 1,
        createdAt: now,
        updatedAt: now,
      })

      const targetKey = buildConceptTargetKey(conceptId, capabilityId)
      await ctx.db.insert('learnConceptObservationLinks', {
        userId: OWNER_A,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        targetKey,
        conceptId,
        conceptRevision: 1,
        capabilityId,
        capabilityDemandDigest: DIGEST_A,
        mappingId,
        mappingRevision: 1,
        mappingEpoch: 1,
        useKind: 'knowledge',
        status: 'admitted',
        learningVoidId: m.learningVoidId,
        blueprintRevisionId,
        objectiveId,
        submissionId,
        componentKey: 'primary',
        componentRosterSize: 1,
        passed: true,
        heldOutMeasurement: false,
        knowledgeResetEpoch: 0,
        supportResetEpoch: 0,
        acceptedAt: indepAt,
        availableAt: indepAt,
        createdAt: now,
      })

      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: `scope:${String(objectiveId)}`,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId,
        objectiveId,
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
        independentAttainedAtUtcMs: indepAt,
        retainedBasis: [],
        lastVerifiedResultAtUtcMs: indepAt,
        createdAt: now,
        updatedAt: now,
      })

      return { learningVoidId: m.learningVoidId, submissionId }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    // Included before dispute is opened.
    const beforeDispute = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(beforeDispute.transcript.summary.totalVerifiedCapabilities).toBe(1)
    expect(beforeDispute.transcript.subjects[0]!.capabilities[0]!.conceptKey).toBe('bayes-theorem')

    // Open a real submission-scoped knowledge dispute (targetKey === undefined).
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    let disputeEventId: Id<'learnLearnerModelEvents'>
    try {
      disputeEventId = await t.run(async (ctx) => {
        const receipt = await openEvidenceDisputeInTx(ctx, OWNER_A, {
          disputeKind: 'result',
          disputeLayer: 'knowledge',
          disputedSubmissionId: seeded.submissionId,
          expectedStateRevision: 0,
          idempotencyKey: 'submission-dispute-1',
          reasonCode: 'contested_grading',
        })
        return receipt.disputeEventId
      })
    } finally {
      vi.unstubAllEnvs()
    }

    const duringDispute = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(duringDispute.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(duringDispute.transcript.subjects).toEqual([])

    // Withdraw dispute -> verified capability is cleanly restored.
    await t.run(async (ctx) => {
      await ctx.db.patch(disputeEventId, { disputeStatus: 'withdrawn' })
    })
    const afterWithdraw = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(afterWithdraw.transcript.summary.totalVerifiedCapabilities).toBe(1)
  })

  test('regression #3: v1 retained proof date stays pinned to qualifying retained pass despite later assisted failure, and omits unverified retained rows', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Calculus')

    const indepAt = Date.UTC(2026, 11, 1, 10, 0, 0)
    const retainedPassAt = Date.UTC(2026, 11, 12, 14, 30, 0)
    const laterAssistedFailAt = Date.UTC(2026, 11, 14, 18, 0, 0)

    await t.run(async (ctx) => {
      const objPinned = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 1,
        stableKey: 'chain-rule',
        title: 'Apply the Chain Rule',
        capability: 'Differentiate composite functions',
      })
      const objNoQualifyingAttempt = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 2,
        stableKey: 'orphan-retained',
        title: 'Orphan Retained Without Attempt Proof',
      })

      // Objective 1: valid retained pass on 2026-12-12 followed by assisted failure on 2026-12-14.
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objPinned,
        state: 'retained',
        firstIndependentPassAt: indepAt,
        lastAttemptAt: laterAssistedFailAt,
        updatedAt: laterAssistedFailAt,
      })
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objPinned,
        kind: 'retained_transfer',
        attemptedAt: retainedPassAt,
        idempotencyKey: 'qualifying-retained-pass-1',
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'retained',
        masteryTransitionReason: 'eligible_delayed_pass_retained',
      })
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objPinned,
        kind: 'retained_transfer',
        attemptedAt: laterAssistedFailAt,
        idempotencyKey: 'later-assisted-fail-2',
        serverScorePercent: 45,
        usedHint: true,
        usedReveal: false,
        masteryStateBefore: 'retained',
        masteryStateAfter: 'retained',
        masteryTransitionReason: 'assisted_mastery_preserved',
      })

      // Objective 2: `state: 'retained'` in masteryRecords with NO qualifying attempt -> MUST be omitted.
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objNoQualifyingAttempt,
        state: 'retained',
        firstIndependentPassAt: indepAt,
        lastAttemptAt: laterAssistedFailAt,
        updatedAt: laterAssistedFailAt,
      })
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const exported = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: baseA.learningVoidId,
    })

    expect(exported.transcript.summary).toEqual({
      totalSubjects: 1,
      totalVerifiedCapabilities: 1,
      independentCount: 0,
      retainedCount: 1,
    })
    const cap = exported.transcript.subjects[0]!.capabilities[0]!
    expect(cap).toMatchObject({
      conceptKey: 'objective:chain-rule',
      proofTier: 'retained',
      verificationSource: 'mastery_record_v1',
      independentVerifiedAt: new Date(indepAt).toISOString(),
      independentVerifiedDate: '2026-12-01',
      retainedVerifiedAt: new Date(retainedPassAt).toISOString(),
      retainedVerifiedDate: '2026-12-12',
    })
    expect(exported.markdown).not.toContain('2026-12-14T18:00:00.000Z')
    expect(exported.markdown).not.toContain('Orphan Retained Without Attempt Proof')
  })

  test('regression #4: scoped ICS export handles 180-200 char subject titles without ZodError and excludes archived voids consistently', async () => {
    const t = convexTest(schema, modules)
    const longTitle = `Foundations of Distributed Consensus, Linearizability, Raft Log Replication, Fault-Tolerant State Machine Verification, and Real-World Storage Engine Engineering ${'A'.repeat(30)}`
    expect(longTitle.length).toBeGreaterThanOrEqual(180)
    expect(longTitle.length).toBeLessThanOrEqual(200)

    const baseA = await seedOwnerBase(t, OWNER_A, longTitle)
    const startAt = Date.UTC(2026, 11, 18, 10, 0, 0)

    await t.run(async (ctx) => {
      const objId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 1,
        title: 'Raft Safety',
      })
      await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        primaryObjectiveId: objId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: startAt,
        scheduledEndAt: startAt + 30 * 60_000,
      })
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const res = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: baseA.learningVoidId,
    })

    expect(res.eventCount).toBe(1)
    const lines = unfoldIcs(res.icsContent)
    const calNameLine = lines.find(line => line.startsWith('X-WR-CALNAME:'))!
    expect(calNameLine).toBeDefined()
    const rawCalName = calNameLine.slice('X-WR-CALNAME:'.length).replace(/\\([\\,;])/gu, '$1')
    expect(rawCalName.length).toBeLessThanOrEqual(120)

    // Archived void consistency: both scoped and all-subject exports exclude archived void sessions.
    await t.run(async (ctx) => {
      await ctx.db.patch(baseA.learningVoidId, { status: 'archived' })
    })
    const scopedArchived = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: baseA.learningVoidId,
    })
    const allArchived = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {})
    expect(scopedArchived.eventCount).toBe(0)
    expect(allArchived.eventCount).toBe(0)
  })

  test('regression #5: unmapped v1 retained proof respects open submission-scoped knowledge dispute, 65-attempt overflow omits fail-closed without drifting date, and emoji calendarName avoids lone surrogates', async () => {
    const t = convexTest(schema, modules)
    const indepAt = Date.UTC(2026, 7, 15, 9, 0, 0)
    const retained1At = Date.UTC(2026, 8, 1, 12, 0, 0) // 2026-09-01
    const retained2At = Date.UTC(2026, 8, 2, 12, 0, 0) // 2026-09-02

    const seeded = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER_A)
      const now = Date.UTC(2026, 11, 14, 10, 0, 0)
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER_A,
        name: 'Learner',
        email: 'learner@example.com',
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
      const emojiTitle = `${'A'.repeat(110)}😀${'B'.repeat(88)}`
      await ctx.db.patch(m.learningVoidId, {
        title: emojiTitle,
        activeBlueprintRevisionId: m.scope.blueprintRevisionId,
      })
      const submissionId = m.rows.learnResponses as Id<'learnResponses'>
      const objectiveId = m.scope.objectiveId
      const blueprintRevisionId = m.scope.blueprintRevisionId

      // Unmapped v1 retained record (NO learnConceptMappings and NO learnMasteryLadderRecords).
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        state: 'retained',
        firstIndependentPassAt: indepAt,
        lastAttemptAt: retained2At,
        updatedAt: retained2At,
      })

      // Two qualifying retained passes (Sept 1 linked to submissionId, Sept 2 unlinked).
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        kind: 'retained_transfer',
        attemptedAt: retained1At,
        idempotencyKey: 'v1-ret-1',
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'retained',
        masteryTransitionReason: 'eligible_delayed_pass_retained',
        submissionId,
      })
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        kind: 'retained_transfer',
        attemptedAt: retained2At,
        idempotencyKey: 'v1-ret-2',
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        masteryStateBefore: 'retained',
        masteryStateAfter: 'retained',
        masteryTransitionReason: 'eligible_delayed_pass_retained',
      })

      // Add 62 assisted-only attempts -> 64 total (exact cap boundary).
      for (let i = 0; i < 62; i++) {
        await ctx.db.insert('masteryAttempts', {
          userId: OWNER_A,
          blueprintRevisionId,
          objectiveId,
          kind: 'independent_application',
          attemptedAt: retained2At + (i + 1) * 60_000,
          idempotencyKey: `v1-assisted-${i}`,
          serverScorePercent: 50,
          usedHint: true,
          usedReveal: false,
          masteryStateBefore: 'retained',
          masteryStateAfter: 'retained',
          masteryTransitionReason: 'assisted_mastery_preserved',
        })
      }

      return { learningVoidId: m.learningVoidId, blueprintRevisionId, objectiveId, submissionId }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })

    // 1. Surrogate-safe emoji truncation on scoped ICS calendarName (zero lone surrogates).
    const icsRes = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: seeded.learningVoidId,
    })
    const calNameLine = unfoldIcs(icsRes.icsContent).find(line => line.startsWith('X-WR-CALNAME:'))!
    const rawCalName = calNameLine.slice('X-WR-CALNAME:'.length).replace(/\\([\\,;])/gu, '$1')
    expect(rawCalName.length).toBeLessThanOrEqual(120)
    expect(Array.from(rawCalName).every(ch => !(ch.length === 1 && ch.charCodeAt(0) >= 0xD800 && ch.charCodeAt(0) <= 0xDFFF))).toBe(true)

    // 2. At 64 attempts before dispute: exports 1 capability pinned to 2026-09-01.
    const at64 = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(at64.transcript.summary.totalVerifiedCapabilities).toBe(1)
    expect(at64.transcript.subjects[0]!.capabilities[0]!.retainedVerifiedDate).toBe('2026-09-01')

    // 3. Open submission-scoped knowledge dispute on unmapped v1 submission -> excluded (0 capabilities).
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    let disputeEventId: Id<'learnLearnerModelEvents'>
    try {
      disputeEventId = await t.run(async (ctx) => {
        const receipt = await openEvidenceDisputeInTx(ctx, OWNER_A, {
          disputeKind: 'result',
          disputeLayer: 'knowledge',
          disputedSubmissionId: seeded.submissionId,
          expectedStateRevision: 0,
          idempotencyKey: 'v1-unmapped-dispute-1',
          reasonCode: 'contested_grading',
        })
        return receipt.disputeEventId
      })
    } finally {
      vi.unstubAllEnvs()
    }
    const disputed = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(disputed.transcript.summary.totalVerifiedCapabilities).toBe(0)

    // Withdraw dispute -> restored cleanly to 2026-09-01.
    await t.run(ctx => ctx.db.patch(disputeEventId, { disputeStatus: 'withdrawn' }))
    const restored = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(restored.transcript.summary.totalVerifiedCapabilities).toBe(1)
    expect(restored.transcript.subjects[0]!.capabilities[0]!.retainedVerifiedDate).toBe('2026-09-01')

    // 4. Add a 65th assisted-only attempt -> bounded scan fails closed (omitted instead of drifting to 2026-09-02).
    await t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: OWNER_A,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      kind: 'independent_application',
      attemptedAt: retained2At + 63 * 60_000,
      idempotencyKey: 'v1-assisted-overflow-65',
      serverScorePercent: 50,
      usedHint: true,
      usedReveal: false,
      masteryStateBefore: 'retained',
      masteryStateAfter: 'retained',
      masteryTransitionReason: 'assisted_mastery_preserved',
    }))
    const at65 = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(at65.transcript.summary.totalVerifiedCapabilities).toBe(0)
  })

  test('stage B regression #1 (P1): withdrawing an additional public source pinned in attempt sourceSnapshotIdsJson omits the capability fail-closed', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Thermodynamics')
    const publicUrl = 'https://reference.example.org/entropy-primer'
    const publicHash = 'c'.repeat(64)
    const passAt = Date.UTC(2026, 11, 10, 12, 0, 0)

    const seeded = await t.run(async (ctx) => {
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: publicUrl,
        fetched: publicUrl,
        hash: publicHash,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: baseA.now,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') {
        throw new Error(`Failed to admit public source: ${committed.kind}`)
      }

      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A,
        learningVoidId: baseA.learningVoidId,
        origin: 'open_database',
        externalKey: 'oer:entropy-primer',
        canonicalUrl: publicUrl,
        publicLocator: new URL(publicUrl).origin,
        privateLocator: publicUrl,
        title: 'Entropy Primer',
      })

      const webSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A,
        learningVoidId: baseA.learningVoidId,
        sourceIdentityId: webIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        contentHash: publicHash,
        publicLocator: new URL(publicUrl).origin,
        privateLocator: publicUrl,
        publicAccess: committed.publicAccess,
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      const objId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 1,
        stableKey: 'second-law',
        title: 'Apply Second Law of Thermodynamics',
        capability: 'Analyze entropy production in irreversible cycles',
      })

      // Objective only links primary folder source; qualifying attempt ALSO pins the public web source.
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER_A,
        objectiveId: objId,
        sourceSnapshotId: baseA.sourceSnapshotId,
        coverage: 'strong',
      })

      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objId,
        state: 'independent',
        firstIndependentPassAt: passAt,
        lastAttemptAt: passAt,
        updatedAt: passAt,
      })

      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objId,
        kind: 'independent_application',
        attemptedAt: passAt,
        idempotencyKey: 'thermo-pass-1',
        serverScorePercent: 92,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        sourceSnapshotIdsJson: JSON.stringify([String(baseA.sourceSnapshotId), String(webSnapshotId)]),
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })

      return { webSnapshotId, attemptId }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    // Live before withdrawal -> exported cleanly.
    const beforeWithdraw = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: baseA.learningVoidId,
    })
    expect(beforeWithdraw.transcript.summary.totalVerifiedCapabilities).toBe(1)

    // Withdraw the additional public source via canonical withdrawal -> omitted fail-closed (0 exported).
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [publicUrl],
        reason: 'robots_denied',
        now: baseA.now + 5_000,
      })
    })
    const afterWithdraw = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: baseA.learningVoidId,
    })
    expect(afterWithdraw.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(afterWithdraw.transcript.subjects).toEqual([])

    // Also verify malformed sourceSnapshotIdsJson fails closed even when primary source is live.
    await t.run(ctx => ctx.db.patch(seeded.attemptId, { sourceSnapshotIdsJson: '{malformed-json' }))
    const malformedRes = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: baseA.learningVoidId,
    })
    expect(malformedRes.transcript.summary.totalVerifiedCapabilities).toBe(0)
  })

  test('stage B regression #2 (P2): approved non-exact (related) concept mapping does NOT certify unrelated concept credential', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Arithmetic Foundations')
    const passAt = Date.UTC(2026, 11, 10, 9, 0, 0)

    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A)).unique())!
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: baseA.now } })

      const objId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 1,
        stableKey: 'add-integers',
        title: 'Add integers',
        capability: 'Add signed two-digit integers accurately',
      })

      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A,
        scopeKey: `scope:${String(objId)}`,
        learningVoidId: baseA.learningVoidId,
        blueprintRevisionId: baseA.blueprintRevisionId,
        objectiveId: objId,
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
        independentAttainedAtUtcMs: passAt,
        retainedBasis: [],
        lastVerifiedResultAtUtcMs: passAt,
        createdAt: baseA.now,
        updatedAt: baseA.now,
      })

      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      try {
        const created = await createOrUpdateConceptInTx(ctx, OWNER_A, {
          mode: 'create',
          label: 'Prove the group axioms',
          canonicalDefinition: 'Verify closure, associativity, identity, and inverse axioms for algebraic groups.',
          initialCapability: {
            operation: 'Prove all four group axioms for a candidate algebraic structure',
            coverageSummary: 'Abstract algebra groups',
            depth: 'advanced',
            transferDemand: 'far',
            permittedSupport: 'unassisted',
          },
          learningVoidId: baseA.learningVoidId,
          now: baseA.now,
        })

        const proposed = await proposeConceptMappingInTx(ctx, OWNER_A, {
          subjectKind: 'blueprint_objective',
          subjectKey: `objective:${String(objId)}`,
          subjectRevision: 1,
          subjectDigest: DIGEST_A,
          learningVoidId: baseA.learningVoidId,
          blueprintRevisionId: baseA.blueprintRevisionId,
          objectiveId: objId,
          conceptId: created.conceptId,
          capabilityId: created.capabilityId!,
          relation: 'related',
          modelSuggestion: {
            modelVersion: 'model.v1',
            policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
            inputDigest: DIGEST_A,
            definitionDigest: created.definitionDigest,
            demandDigest: created.capabilityDemandDigest!,
            confidence: 0.72,
          },
          idempotencyKey: 'propose-related-group-axioms',
          now: baseA.now + 1_000,
        })

        await approveConceptMappingInTx(ctx, OWNER_A, {
          mode: 'existing',
          mappingId: proposed.mappingId,
          expectedMappingRevision: proposed.mappingRevision,
          idempotencyKey: 'approve-related-group-axioms',
          now: baseA.now + 2_000,
        })
      } finally {
        vi.unstubAllEnvs()
      }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const exported = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: baseA.learningVoidId,
    })

    expect(exported.transcript.summary.totalVerifiedCapabilities).toBe(1)
    const cap = exported.transcript.subjects[0]!.capabilities[0]!
    // Must stay objective-level ("Add integers") and NEVER certify "Prove the group axioms".
    expect(cap.conceptKey).toBe('objective:add-integers')
    expect(cap.conceptTitle).toBe('Add integers')
    expect(cap.capabilityTitle).toBe('Add signed two-digit integers accurately')
    expect(exported.markdown).not.toContain('Prove the group axioms')
    expect(exported.printableHtml).not.toContain('Prove the group axioms')
  })

  test('stage B regression #3 (P2): after Independent -> needs_review -> Independent, certifies post-revocation T2 (not disputed pre-revocation T1) and excludes if post-revocation sub2 is disputed', async () => {
    const t = convexTest(schema, modules)
    const t1 = Date.UTC(2027, 0, 15, 8, 0, 0) // pre-revocation Independent
    const tRevoke = Date.UTC(2027, 0, 18, 8, 0, 0) // needs_review
    const t2 = Date.UTC(2027, 0, 22, 14, 0, 0) // post-revocation Independent

    const seeded = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER_A)
      const now = Date.UTC(2027, 0, 25, 10, 0, 0)
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER_A,
        name: 'Learner',
        email: 'learner@example.com',
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
      await ctx.db.patch(m.learningVoidId, { activeBlueprintRevisionId: m.scope.blueprintRevisionId })

      const sub1 = m.rows.learnResponses as Id<'learnResponses'>
      const sub1Doc = (await ctx.db.get(sub1))!
      const { _id: _ignoreId, _creationTime: _ignoreTime, ...sub1Fields } = sub1Doc
      const sub2 = await ctx.db.insert('learnResponses', {
        ...sub1Fields,
        acceptedAt: t2,
        payloadDigest: DIGEST_B,
      })

      const objectiveId = m.scope.objectiveId
      const blueprintRevisionId = m.scope.blueprintRevisionId

      // Historical `firstIndependentPassAt` remains pinned at T1 on masteryRecords after requalification.
      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        state: 'independent',
        firstIndependentPassAt: t1,
        lastAttemptAt: t2,
        updatedAt: t2,
      })

      // Attempt 1 (T1, sub1): initial Independent pass.
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: t1,
        idempotencyKey: 'reval-indep-1',
        serverScorePercent: 88,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        submissionId: sub1,
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })
      // Attempt 2 (tRevoke): failed check -> needs_review revocation boundary.
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: tRevoke,
        idempotencyKey: 'reval-revoke-2',
        serverScorePercent: 40,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'needs_review',
        masteryTransitionReason: 'failed_check_needs_review',
      })
      // Attempt 3 (T2, sub2): post-revocation requalifying Independent pass.
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: t2,
        idempotencyKey: 'reval-indep-3',
        serverScorePercent: 94,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        submissionId: sub2,
        masteryStateBefore: 'needs_review',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })

      return { learningVoidId: m.learningVoidId, sub1, sub2 }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })

    // Open a knowledge dispute on pre-revocation sub1.
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    try {
      await t.run(async (ctx) => {
        await openEvidenceDisputeInTx(ctx, OWNER_A, {
          disputeKind: 'result',
          disputeLayer: 'knowledge',
          disputedSubmissionId: seeded.sub1,
          expectedStateRevision: 0,
          idempotencyKey: 'dispute-pre-revocation-sub1',
          reasonCode: 'contested_old_attempt',
        })
      })
    } finally {
      vi.unstubAllEnvs()
    }

    // Must NOT certify disputed T1; must certify post-revocation T2!
    const afterSub1Dispute = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(afterSub1Dispute.transcript.summary.totalVerifiedCapabilities).toBe(1)
    const cap = afterSub1Dispute.transcript.subjects[0]!.capabilities[0]!
    expect(cap.independentVerifiedAt).toBe(new Date(t2).toISOString())
    expect(cap.independentVerifiedAt).not.toBe(new Date(t1).toISOString())
    expect(afterSub1Dispute.markdown).not.toContain('2027-01-15T08:00:00.000Z')

    // Now open a knowledge dispute on post-revocation sub2 -> must export 0!
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    try {
      await t.run(async (ctx) => {
        await openEvidenceDisputeInTx(ctx, OWNER_A, {
          disputeKind: 'result',
          disputeLayer: 'knowledge',
          disputedSubmissionId: seeded.sub2,
          expectedStateRevision: 1,
          idempotencyKey: 'dispute-post-revocation-sub2',
          reasonCode: 'contested_requalifying_attempt',
        })
      })
    } finally {
      vi.unstubAllEnvs()
    }

    const afterSub2Dispute = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(afterSub2Dispute.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(afterSub2Dispute.transcript.subjects).toEqual([])
  })

  test('stage B regression #4 (P2): scoped ICS export excludes 100 completed sessions before applying limit (both limit=1 and default limit=100)', async () => {
    const t = convexTest(schema, modules)
    const baseA = await seedOwnerBase(t, OWNER_A, 'Algorithms')
    const baseOther = await seedOwnerBase(t, OWNER_A, 'Databases')
    const baseStart = Date.UTC(2026, 11, 1, 9, 0, 0)

    const seeded = await t.run(async (ctx) => {
      const objA = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseA.blueprintRevisionId,
        order: 1,
        title: 'Dynamic Programming',
      })
      const objOther = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A,
        blueprintRevisionId: baseOther.blueprintRevisionId,
        order: 1,
        title: 'B-Tree Indexing',
      })

      // Seed 100 completed sessions earlier in Algorithms.
      for (let i = 0; i < 100; i++) {
        await ctx.db.insert('studySessions', {
          userId: OWNER_A,
          studyPlanRevisionId: baseA.studyPlanRevisionId,
          primaryObjectiveId: objA,
          status: 'completed',
          revision: 1,
          scheduledStartAt: baseStart + i * 3_600_000,
          scheduledEndAt: baseStart + i * 3_600_000 + 30 * 60_000,
        })
      }

      // Seed an earlier planned session in another subject (Databases) to prove
      // scoped limit=1 skips other subjects before hitting the limit.
      await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseOther.studyPlanRevisionId,
        primaryObjectiveId: objOther,
        status: 'planned',
        revision: 1,
        scheduledStartAt: baseStart + 101 * 3_600_000,
        scheduledEndAt: baseStart + 101 * 3_600_000 + 30 * 60_000,
      })

      // Seed 1 upcoming planned session in Algorithms AFTER all 100 completed sessions.
      const plannedA = await ctx.db.insert('studySessions', {
        userId: OWNER_A,
        studyPlanRevisionId: baseA.studyPlanRevisionId,
        primaryObjectiveId: objA,
        status: 'planned',
        revision: 1,
        scheduledStartAt: baseStart + 105 * 3_600_000,
        scheduledEndAt: baseStart + 105 * 3_600_000 + 30 * 60_000,
      })

      return { plannedA }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    const scopedLimit1 = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: baseA.learningVoidId,
      limit: 1,
    })
    const scopedDefault = await asA.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: baseA.learningVoidId,
    })

    expect(scopedLimit1.eventCount).toBe(1)
    expect(unfoldIcs(scopedLimit1.icsContent)).toContain(`UID:budds-session-${String(seeded.plannedA)}@budds.app`)
    expect(scopedDefault.eventCount).toBe(1)
    expect(unfoldIcs(scopedDefault.icsContent)).toContain(`UID:budds-session-${String(seeded.plannedA)}@budds.app`)
  })

  test('stage B regression #5 (P1): submission-linked learnResponseEvidenceLinks enforce live canonical withdrawal without legacy sourceSnapshotIdsJson (and survive capability rollback)', async () => {
    const t = convexTest(schema, modules)
    const indepAt = Date.UTC(2026, 11, 10, 9, 0, 0)
    const now = Date.UTC(2026, 11, 14, 10, 0, 0)
    const withdrawnUrl = 'https://oer.example.org/submission-linked-withdrawn'

    const seeded = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER_A)
      await ctx.db.patch(m.learningVoidId, { activeBlueprintRevisionId: m.scope.blueprintRevisionId })
      const submissionId = m.rows.learnResponses as Id<'learnResponses'>
      const objectiveId = m.scope.objectiveId
      const blueprintRevisionId = m.scope.blueprintRevisionId

      // Create an additional public snapshot pinned ONLY via `learnResponseEvidenceLinks`
      // (NOT via legacy `masteryAttempts.sourceSnapshotIdsJson` and NOT via `learnObjectiveSources`).
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: withdrawnUrl,
        fetched: withdrawnUrl,
        hash: DIGEST_B,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') {
        throw new Error(`Failed to admit public source: ${committed.kind}`)
      }
      const extraIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_A,
        learningVoidId: m.learningVoidId,
        origin: 'open_database',
        externalKey: 'oer:submission-linked-withdrawn',
        canonicalUrl: withdrawnUrl,
        publicLocator: new URL(withdrawnUrl).origin,
        privateLocator: withdrawnUrl,
        title: 'Submission-Linked OER Source',
      })
      const extraSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_A,
        learningVoidId: m.learningVoidId,
        sourceIdentityId: extraIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        contentHash: DIGEST_B,
        publicLocator: new URL(withdrawnUrl).origin,
        privateLocator: withdrawnUrl,
        publicAccess: committed.publicAccess,
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        createdAt: now,
        updatedAt: now,
      })

      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: OWNER_A,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        evidenceStatus: 'available',
        submissionId,
        aggregate: { learningVoidId: m.learningVoidId },
        learningVoidId: m.learningVoidId,
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: extraSnapId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: DIGEST_B,
        },
      })

      await ctx.db.insert('masteryRecords', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        state: 'independent',
        firstIndependentPassAt: indepAt,
        lastAttemptAt: indepAt,
        updatedAt: indepAt,
      })
      // Qualifying sealed-scoring attempt: carries `submissionId`, NO legacy `sourceSnapshotIdsJson`.
      await ctx.db.insert('masteryAttempts', {
        userId: OWNER_A,
        blueprintRevisionId,
        objectiveId,
        kind: 'independent_application',
        attemptedAt: indepAt,
        idempotencyKey: 'sub-linked-indep-1',
        serverScorePercent: 95,
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        submissionId,
        masteryStateBefore: 'guided',
        masteryStateAfter: 'independent',
        masteryTransitionReason: 'unassisted_pass_independent',
      })

      return { learningVoidId: m.learningVoidId, extraSnapId }
    })

    const asA = t.withIdentity({ tokenIdentifier: OWNER_A })
    // Live submission-linked public source -> exports 1 verified capability.
    const before = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(before.transcript.summary.totalVerifiedCapabilities).toBe(1)

    // Canonically withdraw the submission-linked public source while its snapshot row remains `permitted`.
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [withdrawnUrl],
        reason: 'robots_denied',
        now: now + 1000,
      })
    })

    // Must omit fail-closed (0 capabilities) even with capability flags off (Learn Standard #2).
    const after = await asA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(after.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(after.transcript.subjects).toEqual([])
  })
})
