// @vitest-environment node
/// <reference types="vite/client" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convexTest, type TestConvex } from 'convex-test'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
  LEARN_M2_TUTOR_POLICY_VERSION,
} from '../shared/learn-m2-capabilities'
import {
  m2MaintenanceCadenceProposalSchema,
  m2NextLevelSeedSpecSchema,
} from '../shared/learn-m2-expanding-maps'
import {
  LEARN_M2_ICS_EXPORT_VERSION,
  LEARN_M2_ICS_MIME_TYPE,
} from '../shared/learn-m2-ics-export'
import { verifiedAcademicTranscriptExportSchema } from '../shared/learn-m2-transcript-export'
import { m2TutorApiRequestSchema } from '../shared/learn-m2-tutor'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { markOwnerHasM2DailyLoopRecordsOrFailInTx } from './learnM2ExpandingMaps'
import {
  approveConceptMappingInTx,
  createOrUpdateConceptInTx,
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { computeObjectiveSubjectDigest } from './lib/learnConceptLineage'
import {
  commitVerifiedPublicAccess,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import schema from './schema'

const m2Flags = vi.hoisted(() => ({
  enabled: true,
}))

const tutorApiMocks = vi.hoisted(() => ({
  client: null as null | {
    query: (...args: unknown[]) => Promise<unknown>
    mutation: (...args: unknown[]) => Promise<unknown>
  },
  queryCalls: 0,
  mutationCalls: 0,
  generateCompletion: vi.fn<(params: GenerateParams) => Promise<GenerateResponse>>(),
  readBody: vi.fn(),
  setResponseHeader: vi.fn(),
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get HAS_M2_EXPANDING_MAPS_CAPABILITY() {
      return m2Flags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        expandingMaps: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        expandingMaps: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    isLearnM2ExpandingMapsEnabled() {
      return m2Flags.enabled
    },
  }
})

interface FakeNitroEvent {
  context: Record<string, unknown>
  node: { req: { headers: Record<string, string> }, res: Record<string, unknown> }
}

vi.mock('../server/utils/convex-client', () => ({
  makeConvexClient: vi.fn((event: FakeNitroEvent) => {
    const token = event.context.convexToken
    if (!token) return null
    return tutorApiMocks.client
  }),
}))

vi.mock('../server/utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (...args: Parameters<typeof actual.generateCompletion>) =>
      tutorApiMocks.generateCompletion(args[0]),
  }
})

vi.stubGlobal('defineEventHandler', (handler: (event: FakeNitroEvent) => unknown) => handler)
vi.stubGlobal('createError', (options: { statusCode: number, message: string, data?: unknown }) =>
  Object.assign(new Error(options.message), options))
vi.stubGlobal('readBody', (event: FakeNitroEvent) => tutorApiMocks.readBody(event))
vi.stubGlobal('setResponseHeader', (...args: unknown[]) => tutorApiMocks.setResponseHeader(...args))

// Dynamic runtime specifier keeps Nitro auto-imported route files outside `convex/tsconfig.json`.
const tutorRouteSpecifier = '../server/api/learn/tutor.post'
const tutorPostHandler = ((await import(/* @vite-ignore */ tutorRouteSpecifier)) as {
  default: (event: FakeNitroEvent) => Promise<unknown>
}).default
const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

const OWNER = {
  tokenIdentifier: 'https://m2-client-contract.example|owner-a',
  name: 'Contract Guard Owner',
  email: 'contract.owner@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 12, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

const CANARIES = {
  rubricInstructions: 'CANARY_CONTRACT_RUBRIC_INSTRUCTIONS_881',
  gradingCriterion: 'CANARY_CONTRACT_GRADING_CRITERION_882',
  rubricSnapshot: 'CANARY_CONTRACT_RUBRIC_SNAPSHOT_883',
  criterionResults: 'CANARY_CONTRACT_CRITERION_RESULTS_884',
  learnerDraft: 'CANARY_CONTRACT_LEARNER_DRAFT_885',
  rawExcerpt: 'CANARY_CONTRACT_RAW_EXCERPT_886',
  sourceUrl: 'https://private.internal.example/canary-887',
  generatorVersion: 'CANARY_CONTRACT_GENERATOR_VER_888',
  generationModel: 'CANARY_CONTRACT_PROVIDER_MODEL_889',
  generationRequestId: 'CANARY_CONTRACT_PROVIDER_REQ_890',
} as const

const FORBIDDEN_OUTPUT_KEYS = new Set([
  'assessmentContract',
  'assessmentRubricSnapshot',
  'rubric',
  'rubricSnapshot',
  'criterionResults',
  'criterionResultsJson',
  'answerKey',
  'gradingGuide',
  'generatorVersion',
  'generationModel',
  'generationRequestId',
  'providerModel',
  'providerRequestId',
  'userId',
  'tokenIdentifier',
])

function wireJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function collectAllObjectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectAllObjectKeys(item, out)
  }
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k)
      collectAllObjectKeys(v, out)
    }
  }
  return out
}

function makeFakeTutorEvent(token = 'valid-session-token'): FakeNitroEvent {
  return {
    context: { convexToken: token },
    node: { req: { headers: {} }, res: {} },
  }
}

function makeModelCompletion(payload: Record<string, unknown> = {}): GenerateResponse {
  return {
    id: CANARIES.generationRequestId,
    model: CANARIES.generationModel,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: JSON.stringify({
          reply: 'Clear grounded explanation of chain rule composition.',
          provenanceTier: 'T0',
          t2TeachingUse: null,
          citedSourceSnapshotIds: [],
          mermaidSource: null,
          mermaidDescription: null,
          revisionCheckpoints: null,
          ...payload,
        }),
      },
      finish_reason: 'stop',
    }],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 60,
      total_tokens: 160,
      cost: 0.0001,
    },
  }
}

async function seedContractFixture(
  t: TestConvex<typeof schema>,
  options: {
    withWebSource?: boolean
    withCanaries?: boolean
  } = {},
) {
  const withCanaries = options.withCanaries ?? true
  const webUrl = 'https://oer.example.org/linear-algebra/eigenvalues'

  return await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      email: OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
    })

    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Contract Guard Folder',
      documentCount: 1,
    })

    const storageId = await ctx.storage.store(new Blob(['contract fixture bytes']))
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'notes.pdf',
      fileId: storageId,
      fileSize: 128,
      mimeType: 'application/pdf',
      status: 'success',
      contentHash: 'e'.repeat(64),
      sourceRevision: 'doc.r1',
    })

    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Linear Algebra',
      status: 'completed',
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
    })

    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      desiredDepth: 'working',
      mode: 'understand',
      sourcePolicy: 'folder_plus_web',
      sessionMinutes: 25,
      ...(withCanaries
        ? {
            generatorVersion: CANARIES.generatorVersion,
            generationModel: CANARIES.generationModel,
            generationRequestId: CANARIES.generationRequestId,
          }
        : {}),
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - 14 * DAY_MS,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    let sourceIdentityId: Id<'learnSourceIdentities'>
    let sourceSnapshotId: Id<'learnSourceSnapshots'>

    if (options.withWebSource) {
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: webUrl,
        fetched: webUrl,
        hash: `sha256:${'f'.repeat(64)}`,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: BASE_TIME - 14 * DAY_MS,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') {
        throw new Error(`commitVerifiedPublicAccess failed: ${committed.kind}`)
      }
      sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        origin: 'open_database',
        externalKey: `oer:${webUrl}`,
        canonicalUrl: webUrl,
        publicLocator: new URL(webUrl).origin,
        privateLocator: webUrl,
        title: 'OpenStax Eigenvalues',
      })
      sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        sourceIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        contentHash: `sha256:${'f'.repeat(64)}`,
        publicLocator: new URL(webUrl).origin,
        privateLocator: webUrl,
        publicAccess: committed.publicAccess,
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        createdAt: BASE_TIME - 14 * DAY_MS,
        updatedAt: BASE_TIME - 14 * DAY_MS,
      })
    }
    else {
      sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        origin: 'folder_document',
        externalKey: `doc:${String(documentId)}`,
        folderDocumentId: documentId,
        canonicalUrl: withCanaries ? CANARIES.sourceUrl : undefined,
        title: 'Linear Algebra Notes',
      })
      sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        sourceIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        contentHash: 'e'.repeat(64),
        sourceRevision: 'doc.r1',
        createdAt: BASE_TIME - 14 * DAY_MS,
        updatedAt: BASE_TIME - 14 * DAY_MS,
      })
    }

    await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId,
      locator: 'p:1',
      excerpt: withCanaries ? CANARIES.rawExcerpt : 'Eigenvalues satisfy det(A - lambda I) = 0.',
      rightsStatus: 'permitted',
    })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      stableKey: 'eigenvalues-2x2',
      order: 0,
      title: 'Compute eigenvalues of 2x2 matrices',
      capability: 'Solve characteristic polynomial equations for eigenvalues',
      depth: 'working',
      assessmentContract: {
        version: LEARN_V2_ASSESSMENT_V2_VERSION,
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: withCanaries ? CANARIES.rubricInstructions : 'Show characteristic polynomial steps.',
        passingScorePercent: 80,
        criteria: [{
          key: 'char-poly',
          description: withCanaries ? CANARIES.gradingCriterion : 'Correctly solves det(A - lambda I) = 0',
          weightPercent: 100,
        }],
        essentialCriterionKeys: ['char-poly'],
      },
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      status: 'active',
      createdAt: BASE_TIME - 14 * DAY_MS,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const studySessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      scheduledStartAt: BASE_TIME + HOUR_MS,
      scheduledEndAt: BASE_TIME + HOUR_MS + 30 * 60_000,
      status: 'ready',
      revision: 1,
      placementKind: 'learning',
    })

    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId,
      revision: 1,
      status: 'ready',
      publicSourceSnapshotIds: [sourceSnapshotId],
      assessmentRubricSnapshot: withCanaries ? CANARIES.rubricSnapshot : undefined,
      createdAt: BASE_TIME - HOUR_MS,
    })
    await ctx.db.patch(studySessionId, { startedSessionContentId: sessionContentId })

    const indepAt = BASE_TIME - 10 * DAY_MS
    const retAt = BASE_TIME - 2 * DAY_MS

    const m = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
    const responseTemplate = (await ctx.db.get(m.rows.learnResponses))!
    const { _id, _creationTime, ...respRest } = responseTemplate
    if (!('contextPins' in respRest) || respRest.contextPins.kind !== 'session') {
      throw new Error('Expected session-scoped response fixture')
    }
    const submissionId = await ctx.db.insert('learnResponses', {
      ...respRest,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      contextPins: {
        ...respRest.contextPins,
        studyPlanId,
        studyPlanRevisionId,
        studySessionId,
        sessionContentId,
      },
    })
    await ctx.db.insert('learnResponseEvidenceLinks', {
      storageVersion: 'learn-v2.measurement-storage.v1',
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      submissionId,
      aggregate: { learningVoidId },
      evidenceStatus: 'available',
      dependency: {
        kind: 'snapshot',
        sourceSnapshotId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        supportManifestDigest: 'sha256:manifest-contract',
      },
      createdAt: indepAt,
    })

    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      objectiveId,
      submissionId,
      kind: 'retained_transfer',
      attemptedAt: retAt,
      idempotencyKey: `attempt-contract-${String(objectiveId)}`,
      serverScorePercent: 95,
      response: withCanaries ? CANARIES.learnerDraft : 'det(A - lambda I) = 0',
      criterionResultsJson: withCanaries
        ? JSON.stringify([{ key: 'char-poly', note: CANARIES.criterionResults, awarded: true }])
        : undefined,
      rubricSnapshot: withCanaries ? CANARIES.rubricSnapshot : undefined,
      usedHint: false,
      usedReveal: false,
      allEssentialCriteriaMet: true,
      sourceSnapshotIdsJson: JSON.stringify([String(sourceSnapshotId)]),
      masteryStateBefore: 'independent',
      masteryStateAfter: 'retained',
      masteryTransitionReason: 'eligible_delayed_pass_retained',
    })

    const ladderRecordId = await ctx.db.insert('learnMasteryLadderRecords', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      scopeKey: `scope:${String(blueprintRevisionId)}:${String(objectiveId)}`,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      rung: 'retained',
      liveReadiness: true,
      evidenceAvailability: 'available',
      proofSequenceEpoch: 1,
      recordRevision: 2,
      independentAttainedAtUtcMs: indepAt,
      retainedAttainedAtUtcMs: retAt,
      independentBasis: [{
        attemptId,
        submissionId,
        caseId: m.rows.learnAssessmentCases,
        acceptedAtUtcMs: indepAt,
        scoreCommittedAtUtcMs: indepAt + 1_000,
        sequence: 1,
      }],
      retainedBasis: [{
        attemptId,
        submissionId,
        caseId: m.rows.learnAssessmentCases,
        acceptedAtUtcMs: retAt,
        scoreCommittedAtUtcMs: retAt + 1_000,
        sequence: 2,
      }],
      lastDecisionSequence: 2,
      lastVerifiedResultAtUtcMs: retAt,
      createdAt: indepAt,
      updatedAt: retAt,
    })

    await ctx.db.insert('learnMasteryLadderDependencies', {
      userId: OWNER.tokenIdentifier,
      ladderRecordId,
      learningVoidId,
      dependencyKind: 'source_snapshot',
      sourceSnapshotId,
      pinnedRevision: 1,
      createdAt: indepAt,
    })

    const concept = await createOrUpdateConceptInTx(ctx, OWNER.tokenIdentifier, {
      mode: 'create',
      label: 'Eigenvalues of Linear Operators',
      canonicalDefinition: 'Scalars lambda satisfying Av = lambda v for nonzero vector v.',
      learningVoidId,
      initialCapability: {
        operation: 'Compute eigenvalues of a 2x2 matrix',
        depth: 'working',
        transferDemand: 'near',
        permittedSupport: 'unassisted',
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        criterionKeys: ['char-poly'],
      },
      now: indepAt,
    })
    const objDoc = (await ctx.db.get(objectiveId))!
    const proposal = await proposeConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:${objectiveId}`,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      conceptId: concept.conceptId,
      capabilityId: concept.capabilityId!,
      relation: 'exact',
      coveredCriterionKeys: ['char-poly'],
      subjectRevision: 1,
      subjectDigest: computeObjectiveSubjectDigest(objDoc),
      modelSuggestion: {
        modelVersion: 'test-model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: `sha256:${'e'.repeat(64)}`,
        definitionDigest: concept.definitionDigest,
        demandDigest: concept.capabilityDemandDigest!,
        confidence: 0.96,
      },
      idempotencyKey: `propose-contract-${String(objectiveId)}`,
      now: indepAt,
    })
    await approveConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
      mode: 'existing',
      mappingId: proposal.mappingId,
      expectedMappingRevision: proposal.mappingRevision,
      equivalenceBasis: 'Matches exact capability demand and rubric criteria',
      idempotencyKey: `approve-contract-${String(objectiveId)}`,
      now: indepAt + 1_000,
    })

    return {
      folderId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      sourceSnapshotId,
      studySessionId,
      submissionId,
      webUrl,
    }
  })
}

beforeEach(() => {
  m2Flags.enabled = true
  tutorApiMocks.client = null
  tutorApiMocks.queryCalls = 0
  tutorApiMocks.mutationCalls = 0
  tutorApiMocks.generateCompletion.mockReset()
  tutorApiMocks.readBody.mockReset()
  tutorApiMocks.setResponseHeader.mockReset()
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.unstubAllEnvs()
})

describe('Guard (f) — Real Serialized Client Payloads vs Registered Convex Validators', () => {
  test('Daily Loop: rejects extra fields, malformed types, oversized strings, and prototype-pollution payloads pre-DB, and passes valid round-trip DTO assertions', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedContractFixture(t)
    const asOwner = t.withIdentity(OWNER)

    // 1. Extra / caller-injected fields rejected by strict Convex validators.
    await expect(asOwner.mutation(api.learnM2DailyLoop.saveSessionWorkingState, wireJson({
      studySessionId: seeded.studySessionId,
      phase: 'guided_practice',
      draftText: 'Valid draft',
      draftRevision: 1,
      activeStudySeconds: 60,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
      userId: 'spoofed-other-user',
    }) as any)).rejects.toThrow(/Unexpected field|Validator error/iu)

    // 2. Prototype-pollution JSON payload (`prototype` key) rejected pre-DB; Object.prototype stays clean.
    const protoKeyPayload = JSON.parse(
      `{"studySessionId":"${String(seeded.studySessionId)}","phase":"guided_practice","draftText":"x","draftRevision":1,"activeStudySeconds":60,"hintTierUsed":0,"assistedHelpUsed":false,"timerState":"running","prototype":{"polluted":true}}`,
    )
    await expect(asOwner.mutation(api.learnM2DailyLoop.saveSessionWorkingState, protoKeyPayload)).rejects.toThrow(/Unexpected field|Validator error/iu)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    // 3. Oversized string rejected cleanly pre-DB (0 rows inserted!).
    await expect(asOwner.mutation(api.learnM2DailyLoop.saveSessionWorkingState, wireJson({
      studySessionId: seeded.studySessionId,
      phase: 'guided_practice',
      draftText: 'a'.repeat(24_001),
      draftRevision: 1,
      activeStudySeconds: 60,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    }))).rejects.toThrow(/must not exceed 24000/u)

    await expect(asOwner.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, wireJson({
      tag: 't'.repeat(101),
      status: 'active',
    }))).rejects.toThrow(/safe identifier up to 100/u)

    await expect(asOwner.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, wireJson({
      tag: 'eigenvalue-sign-error',
      status: 'active',
      learnerNote: 'n'.repeat(1_001),
    }))).rejects.toThrow(/must not exceed 1000/u)

    const preDbWorkingRows = await t.run(ctx => ctx.db.query('learnSessionWorkingState').collect())
    expect(preDbWorkingRows).toHaveLength(0)

    // 4. Valid serialized wire payload succeeds and returns strictly allowlisted DTO.
    const saved = await asOwner.mutation(api.learnM2DailyLoop.saveSessionWorkingState, wireJson({
      studySessionId: seeded.studySessionId,
      phase: 'guided_practice' as const,
      draftText: 'Solve det(A - lambda I) = 0 for lambda.',
      draftRevision: 1,
      activeStudySeconds: 120,
      hintTierUsed: 0 as const,
      assistedHelpUsed: false,
      timerState: 'running' as const,
    }))
    expect(saved.enabled).toBe(true)
    if (!saved.enabled) throw new Error('expected enabled')
    expect(Object.keys(saved.workingState).sort()).toEqual([
      'activeStudyMinutes',
      'activeStudySeconds',
      'assistedHelpUsed',
      'draftRevision',
      'draftText',
      'endedPartiallyAt',
      'hintTierUsed',
      'lastSavedAt',
      'learningVoidId',
      'phase',
      'resumePhase',
      'studySessionId',
      'timerState',
      'updatedAt',
    ])
  })

  test('Exports (ICS & Verified Academic Transcript): rejects extra/malformed args pre-DB and passes strict Zod schema validation on round-trip output', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedContractFixture(t)
    const asOwner = t.withIdentity(OWNER)

    // Malformed / out-of-range bounds reject pre-DB.
    await expect(asOwner.query(api.learnM2Exports.exportStudyScheduleIcs, wireJson({
      limit: 501,
    }))).rejects.toThrow(/limit must be an integer/u)

    await expect(asOwner.query(api.learnM2Exports.exportStudyScheduleIcs, wireJson({
      fromUtcMs: BASE_TIME + DAY_MS,
      toUtcMs: BASE_TIME,
    }))).rejects.toThrow(/fromUtcMs must be less than or equal to toUtcMs/u)

    // Extra fields rejected by Convex validator.
    await expect(asOwner.query(api.learnM2Exports.exportVerifiedAcademicTranscript, wireJson({
      learningVoidId: seeded.learningVoidId,
      userId: 'other-owner',
    }) as any)).rejects.toThrow(/Unexpected field|Validator error/iu)

    // Valid round-trip ICS export.
    const ics = await asOwner.query(api.learnM2Exports.exportStudyScheduleIcs, wireJson({
      learningVoidId: seeded.learningVoidId,
      limit: 50,
    }))
    expect(ics.version).toBe(LEARN_M2_ICS_EXPORT_VERSION)
    expect(ics.mimeType).toBe(LEARN_M2_ICS_MIME_TYPE)
    expect(ics.icsContent).toContain('BEGIN:VCALENDAR')
    expect(ics.icsContent).toContain('END:VCALENDAR')

    // Valid round-trip Verified Academic Transcript strictly matches shared Zod schema with zero canary leaks.
    const transcript = await asOwner.query(api.learnM2Exports.exportVerifiedAcademicTranscript, wireJson({
      learningVoidId: seeded.learningVoidId,
    }))
    const parsed = verifiedAcademicTranscriptExportSchema.safeParse(wireJson(transcript))
    expect(parsed.success).toBe(true)
    const serialized = JSON.stringify(transcript)
    for (const canary of Object.values(CANARIES)) {
      expect(serialized).not.toContain(canary)
    }
  })

  test('Tutor Convex validators & POST /api/learn/tutor: rejects malformed, extra-field, oversized, unpaired-surrogate, and prototype-pollution payloads pre-DB with 0 Convex/LLM calls', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedContractFixture(t, { withCanaries: false })
    const asOwner = t.withIdentity(OWNER)

    tutorApiMocks.client = {
      query: async (...args: unknown[]) => {
        tutorApiMocks.queryCalls += 1
        return await (asOwner.query as (...a: unknown[]) => Promise<unknown>)(...args)
      },
      mutation: async (...args: unknown[]) => {
        tutorApiMocks.mutationCalls += 1
        return await (asOwner.mutation as (...a: unknown[]) => Promise<unknown>)(...args)
      },
    }

    // 1. Registered Convex validator checks (extra fields, oversized strings, unpaired UTF-16 surrogates).
    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, wireJson({
      studySessionId: seeded.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Safe reply',
      pinnedSourceSnapshotIds: [seeded.sourceSnapshotId],
      awardsMastery: true,
    }) as any)).rejects.toThrow(/Unexpected field|Validator error/iu)

    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, wireJson({
      studySessionId: seeded.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'r'.repeat(12_001),
      pinnedSourceSnapshotIds: [seeded.sourceSnapshotId],
    }))).rejects.toThrow(/must not exceed 12000/u)

    // Unpaired UTF-16 surrogate rejected cleanly pre-DB (never persisted).
    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: seeded.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Broken surrogate \uD800 text',
      pinnedSourceSnapshotIds: [seeded.sourceSnapshotId],
    })).rejects.toThrow(/prohibited control|invalid Unicode|surrogate/iu)

    // 2. Real `POST /api/learn/tutor` handler pre-DB rejection matrix (0 Convex calls, 0 LLM calls!).
    const badHttpPayloads: Array<{ label: string, body: unknown }> = [
      {
        label: 'extra client-injected rubric/model/userId fields',
        body: wireJson({
          studySessionId: String(seeded.studySessionId),
          action: 'explain_simpler',
          userId: 'other-user',
          rubric: 'leaked',
          answerKey: 'secret',
          model: 'openai/gpt-override',
        }),
      },
      {
        label: 'oversized learnerMessage (> 4,000 chars)',
        body: wireJson({
          studySessionId: String(seeded.studySessionId),
          action: 'explain_simpler',
          learnerMessage: 'x'.repeat(4_001),
        }),
      },
      {
        label: 'oversized learnerDraft (> 12,000 chars)',
        body: wireJson({
          studySessionId: String(seeded.studySessionId),
          action: 'revise_before_answer',
          learnerDraft: 'd'.repeat(12_001),
        }),
      },
      {
        label: 'unpaired UTF-16 surrogate in learnerMessage',
        body: {
          studySessionId: String(seeded.studySessionId),
          action: 'explain_simpler',
          learnerMessage: 'Explain \uD800 eigenvalues',
        },
      },
      {
        label: 'prohibited null/BiDi control chars in learnerDraft',
        body: {
          studySessionId: String(seeded.studySessionId),
          action: 'revise_before_answer',
          learnerDraft: 'My draft \u202E reversed \u0000',
        },
      },
      {
        label: 'prototype-pollution constructor key',
        body: JSON.parse(
          `{"studySessionId":"${String(seeded.studySessionId)}","action":"explain_simpler","constructor":{"prototype":{"pollutedTutor":true}}}`,
        ),
      },
      {
        label: 'prototype-pollution __proto__ own key',
        body: JSON.parse(
          `{"studySessionId":"${String(seeded.studySessionId)}","action":"explain_simpler","__proto__":{"pollutedTutor":true}}`,
        ),
      },
      {
        label: 'missing requestedHintTier on progressive_hint',
        body: wireJson({
          studySessionId: String(seeded.studySessionId),
          action: 'progressive_hint',
        }),
      },
    ]

    for (const entry of badHttpPayloads) {
      expect(m2TutorApiRequestSchema.safeParse(entry.body).success, entry.label).toBe(false)
      tutorApiMocks.readBody.mockResolvedValueOnce(entry.body)
      await expect(tutorPostHandler(makeFakeTutorEvent()), entry.label).rejects.toMatchObject({ statusCode: 400 })
    }

    expect(tutorApiMocks.queryCalls).toBe(0)
    expect(tutorApiMocks.mutationCalls).toBe(0)
    expect(tutorApiMocks.generateCompletion).not.toHaveBeenCalled()
    expect(({} as Record<string, unknown>).pollutedTutor).toBeUndefined()

    // 3. Valid round-trip `POST /api/learn/tutor` request succeeds with strictly allowlisted output and zero provider metadata leaks!
    const validRequest = wireJson({
      studySessionId: String(seeded.studySessionId),
      action: 'explain_simpler' as const,
      learnerMessage: 'Can you clarify the characteristic polynomial?',
    })
    expect(m2TutorApiRequestSchema.safeParse(validRequest).success).toBe(true)

    tutorApiMocks.readBody.mockResolvedValueOnce(validRequest)
    tutorApiMocks.generateCompletion.mockResolvedValueOnce(
      makeModelCompletion({
        reply: 'Start by subtracting lambda along the diagonal of A, then set the determinant to zero.',
        provenanceTier: 'T0',
        citedSourceSnapshotIds: [String(seeded.sourceSnapshotId)],
      }),
    )

    const httpResponse = await tutorPostHandler(makeFakeTutorEvent()) as Record<string, unknown>
    expect(httpResponse).toMatchObject({
      action: 'explain_simpler',
      policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
      awardsMastery: false,
      turn: { provenanceTier: 'T0', awardsMastery: false },
    })
    expect(Object.keys(httpResponse).sort()).toEqual([
      'action',
      'awardsMastery',
      'enabled',
      'policyVersion',
      'provenanceLabel',
      'provenanceTier',
      'state',
      'turn',
    ])
    const serializedHttp = JSON.stringify(httpResponse)
    expect(serializedHttp).not.toContain(CANARIES.generationModel)
    expect(serializedHttp).not.toContain(CANARIES.generationRequestId)
    expect(serializedHttp).not.toContain(OWNER.tokenIdentifier)
  })

  test('Expanding Maps: rejects extra/malformed/oversized/control-char/prototype-pollution payloads pre-DB and matches strict shared Zod DTO schemas on round-trip', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedContractFixture(t)
    const asOwner = t.withIdentity(OWNER)

    // 1. Extra client-injected fields rejected by strict Convex validators.
    await expect(asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, wireJson({
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'contract-extra-field',
      parentLifecycleAfterAdvance: 'maintenance',
      userId: 'other-user',
    }) as any)).rejects.toThrow(/Unexpected field|Validator error/iu)

    // 2. Prototype-pollution JSON payload (`prototype` key) rejected pre-DB; Object.prototype stays clean.
    const pollutedAdvance = JSON.parse(
      `{"learningVoidId":"${String(seeded.learningVoidId)}","idempotencyKey":"proto-key","parentLifecycleAfterAdvance":"maintenance","prototype":{"pollutedExpand":true}}`,
    )
    await expect(asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, pollutedAdvance)).rejects.toThrow(/Unexpected field|Validator error/iu)
    expect(({} as Record<string, unknown>).pollutedExpand).toBeUndefined()

    // 3. Oversized strings and prohibited control characters rejected pre-DB.
    await expect(asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, wireJson({
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'k'.repeat(129),
      parentLifecycleAfterAdvance: 'maintenance',
    }))).rejects.toThrow(/idempotencyKey|128/iu)

    await expect(asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, wireJson({
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'valid-key-oversized-title',
      parentLifecycleAfterAdvance: 'maintenance',
      nextTitle: 'T'.repeat(161),
    }))).rejects.toThrow(/nextTitle must not exceed 160/u)

    await expect(asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'valid-key-ctrl-title',
      parentLifecycleAfterAdvance: 'maintenance',
      nextTitle: 'Linear Algebra \u202E Level 2',
    })).rejects.toThrow(/prohibited control or format characters/u)

    await expect(asOwner.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, wireJson({
      learningVoidId: seeded.learningVoidId,
      maintenanceCadenceDays: 2,
    }))).rejects.toThrow(/maintenanceCadenceDays|between 3 and 90/iu)

    // 4. Valid round-trip DTOs strictly conform to shared Zod schemas.
    const proposal = await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, wireJson({
      learningVoidId: seeded.learningVoidId,
      nowUtcMs: BASE_TIME,
    }))
    expect(proposal.enabled).toBe(true)
    if (!proposal.enabled) throw new Error('expected enabled')
    expect(proposal.policyVersion).toBe(LEARN_M2_EXPANDING_MAPS_POLICY_VERSION)
    expect(m2NextLevelSeedSpecSchema.safeParse(wireJson(proposal.nextLevelProposal)).success).toBe(true)
    expect(m2MaintenanceCadenceProposalSchema.safeParse(wireJson(proposal.maintenanceProposal)).success).toBe(true)

    const advanced = await asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, wireJson({
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'contract-roundtrip-advance',
      parentLifecycleAfterAdvance: 'maintenance' as const,
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    }))
    expect(advanced.enabled).toBe(true)
    if (!advanced.enabled) throw new Error('expected enabled')
    expect(m2NextLevelSeedSpecSchema.safeParse(wireJson(advanced.nextLevelSpec)).success).toBe(true)
  })
})

describe('Guard (f) — learnM2ExpandingMaps AST Access/Owner-Marker, Live Withdrawal & #20 Allowlist Coverage', () => {
  test('AST audit verifies all 3 learnM2ExpandingMaps entrypoints enforce capability gate -> access guard -> owner marker strictly before DB access with zero caller-supplied userId', () => {
    const filePath = resolve(REPO_ROOT, 'convex/learnM2ExpandingMaps.ts')
    const sourceText = readFileSync(filePath, 'utf8')
    const sourceFile = ts.createSourceFile('convex/learnM2ExpandingMaps.ts', sourceText, ts.ScriptTarget.Latest, true)

    const discovered = new Map<string, {
      kind: 'query' | 'mutation'
      argNames: string[]
      handlerText: string
      capGateIdx: number
      accessIdx: number
      accessSymbol: string | null
      firstDbIdx: number
      ownerMarkerIdx: number
      firstWriteIdx: number
    }>()

    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableStatement(node)
        && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        for (const decl of node.declarationList.declarations) {
          if (
            ts.isIdentifier(decl.name)
            && decl.initializer
            && ts.isCallExpression(decl.initializer)
            && ts.isIdentifier(decl.initializer.expression)
            && (decl.initializer.expression.text === 'query' || decl.initializer.expression.text === 'mutation')
          ) {
            const kind = decl.initializer.expression.text
            const configArg = decl.initializer.arguments[0]
            if (!configArg || !ts.isObjectLiteralExpression(configArg)) continue
            const argNames: string[] = []
            let handlerNode: ts.FunctionLikeDeclaration | null = null
            for (const prop of configArg.properties) {
              if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
                if (prop.name.text === 'args' && ts.isObjectLiteralExpression(prop.initializer)) {
                  for (const argProp of prop.initializer.properties) {
                    if ((ts.isPropertyAssignment(argProp) || ts.isShorthandPropertyAssignment(argProp)) && ts.isIdentifier(argProp.name)) {
                      argNames.push(argProp.name.text)
                    }
                  }
                }
                else if (prop.name.text === 'handler' && (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer))) {
                  handlerNode = prop.initializer
                }
              }
            }
            const handlerText = handlerNode ? handlerNode.getText(sourceFile) : ''
            const capGateIdx = handlerText.indexOf('isLearnM2ExpandingMapsEnabled()')
            const expectedAccess = kind === 'query' ? 'requireLearnV2QueryAccess(' : 'requireLearnV2MutationAccess('
            const accessIdx = handlerText.indexOf(expectedAccess)
            const firstDbMatch = /ctx\.db\.(?:get|query|insert|patch|replace|delete)\s*\(/u.exec(handlerText)
            const firstWriteMatch = /ctx\.db\.(?:insert|patch|replace|delete)\s*\(/u.exec(handlerText)
            const ownerMarkerIdx = handlerText.indexOf('markOwnerHasM2DailyLoopRecordsOrFailInTx(')
            discovered.set(decl.name.text, {
              kind,
              argNames,
              handlerText,
              capGateIdx,
              accessIdx,
              accessSymbol: accessIdx >= 0 ? expectedAccess.slice(0, -1) : null,
              firstDbIdx: firstDbMatch ? firstDbMatch.index : -1,
              ownerMarkerIdx,
              firstWriteIdx: firstWriteMatch ? firstWriteMatch.index : -1,
            })
          }
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sourceFile)

    expect([...discovered.keys()].sort()).toEqual([
      'advanceMissionToNextLevel',
      'getMissionProgressionProposal',
      'moveMissionToMaintenance',
    ])

    for (const [name, info] of discovered.entries()) {
      // No caller-supplied identity arg.
      expect(info.argNames, `${name}: caller-supplied identity arg forbidden`).not.toContain('userId')
      expect(info.argNames, `${name}: caller-supplied ownerId forbidden`).not.toContain('ownerId')
      expect(info.argNames, `${name}: caller-supplied tokenIdentifier forbidden`).not.toContain('tokenIdentifier')

      // Capability gate runs strictly before access guard & any DB call.
      expect(info.capGateIdx, `${name}: missing capability gate`).toBeGreaterThanOrEqual(0)
      expect(info.accessIdx, `${name}: missing ${info.kind} access guard`).toBeGreaterThan(info.capGateIdx)
      if (info.firstDbIdx >= 0) {
        expect(info.accessIdx, `${name}: access guard must precede DB access`).toBeLessThan(info.firstDbIdx)
      }

      // Every mutation writing M2 records stamps users.hasM2DailyLoopRecords atomically BEFORE any DB write!
      if (info.kind === 'mutation') {
        expect(info.ownerMarkerIdx, `${name}: missing pre-bootstrap owner marker stamp`).toBeGreaterThan(info.accessIdx)
        expect(info.firstWriteIdx, `${name}: expected DB write`).toBeGreaterThan(info.ownerMarkerIdx)
      }
    }
  })

  test('pre-bootstrap owner marker helper fails closed with LearnAccessError when users row is absent and stamps hasM2DailyLoopRecords atomically when present', async () => {
    const t = convexTest(schema, modules)
    await expect(t.run(ctx => markOwnerHasM2DailyLoopRecordsOrFailInTx(ctx, 'https://missing.example|ghost'))).rejects.toThrow(/Owner user record is required/u)

    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER.tokenIdentifier,
        name: OWNER.name,
        email: OWNER.email,
      })
      const stamped = await markOwnerHasM2DailyLoopRecordsOrFailInTx(ctx, OWNER.tokenIdentifier)
      const reloaded = await ctx.db.get(stamped._id)
      expect(reloaded?.hasM2DailyLoopRecords).toBe(true)
    })
  })

  test('live canonical rights-withdrawal excludes withdrawn public sources from BOTH getMissionProgressionProposal AND advanceMissionToNextLevel even with stale permitted snapshot cache', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedContractFixture(t, { withWebSource: true, withCanaries: false })
    const asOwner = t.withIdentity(OWNER)

    // Before withdrawal: verified capability is eligible for carry-forward!
    const before = await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
      nowUtcMs: BASE_TIME,
    })
    expect(before.enabled).toBe(true)
    if (!before.enabled) throw new Error('expected enabled')
    expect(before.carriedPrerequisites).toHaveLength(1)
    expect(before.readiness.excludedWithdrawnCount).toBe(0)

    // Canonically withdraw the public source while leaving cached `learnSourceSnapshots.rightsStatus: 'permitted'` untouched!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [seeded.webUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 1_000,
      })
      const cachedSnap = await ctx.db.get(seeded.sourceSnapshotId)
      expect(cachedSnap?.rightsStatus).toBe('permitted')
    })

    // After canonical withdrawal: BOTH proposal AND advance fail closed on the withdrawn capability!
    const after = await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
      nowUtcMs: BASE_TIME + 2_000,
    })
    expect(after.enabled).toBe(true)
    if (!after.enabled) throw new Error('expected enabled')
    expect(after.carriedPrerequisites).toHaveLength(0)
    expect(after.readiness.excludedWithdrawnCount).toBe(1)

    await expect(asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'advance-after-withdrawal',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 2_000,
    })).rejects.toThrow(/not eligible to advance|no_verified_capabilities/iu)
  })

  test('Learn Standard #20 allowlist audit proves zero privacy canary, forbidden key, owner token, or internal sha256 digest leaks across all learnM2ExpandingMaps outputs', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedContractFixture(t, { withCanaries: true })
    const asOwner = t.withIdentity(OWNER)

    const proposal = await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
      learningVoidId: seeded.learningVoidId,
      nowUtcMs: BASE_TIME,
    })
    const maintained = await asOwner.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: seeded.learningVoidId,
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    const advanced = await asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'allowlist-canary-advance',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 1,
      nowUtcMs: BASE_TIME,
    })
    const replayed = await asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: seeded.learningVoidId,
      idempotencyKey: 'allowlist-canary-advance',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 1,
      nowUtcMs: BASE_TIME,
    })

    for (const [label, payload] of [
      ['getMissionProgressionProposal', proposal],
      ['moveMissionToMaintenance', maintained],
      ['advanceMissionToNextLevel', advanced],
      ['advanceMissionToNextLevel.replay', replayed],
    ] as const) {
      const keys = collectAllObjectKeys(payload)
      for (const forbidden of FORBIDDEN_OUTPUT_KEYS) {
        expect(keys.has(forbidden), `${label}: forbidden key ${forbidden}`).toBe(false)
      }
      const serialized = JSON.stringify(payload)
      expect(serialized, `${label}: owner tokenIdentifier leaked`).not.toContain(OWNER.tokenIdentifier)
      expect(serialized, `${label}: internal sha256 digest leaked`).not.toMatch(/\bsha256:[0-9a-f]{64}\b/iu)
      for (const [canaryName, canaryVal] of Object.entries(CANARIES)) {
        expect(serialized, `${label}: canary ${canaryName} leaked`).not.toContain(canaryVal)
      }
    }
  })
})
