/// <reference types="vite/client" />
import { getFunctionName } from 'convex/server'
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../shared/learn-v2-session-content'
import { SafeFetchError } from '../server/utils/learn-v2-safe-fetch'
import { orchestrateSourceFetch } from './learnV2SourceActions'
import {
  commitVerifiedPublicAccess,
  markLearningVoidDownstreamAuditPending,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import { resolveAssessmentDisclosureContextForOwner } from './lib/learnV2AssessmentDisclosure'
import { readLearnAssessmentScoringInput } from './lib/learnV2AssessmentScoringInput'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  beginSessionContentGenerationInTx,
  getSessionContentGenerationInputInTx,
  getSessionContentInTx,
  leaseSessionContentGenerationInTx,
  markSessionContentDispatchStartedInTx,
  markSessionContentVerifierDispatchStartedInTx,
  retrySessionContentGenerationInTx,
  startStudySessionInTx,
} from './learnV2SessionContent'
import {
  hasPendingPhaseGDownstreamBackfillOverflow,
  PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS,
  protectWithdrawnSnapshotDownstreamRows,
} from './lib/learnPhaseGDownstreamAuthority'
import { EQUAL_GROUPS_SOURCE } from './lib/learnV2EqualGroupsPack'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'

const phaseGFlags = vi.hoisted(() => ({
  enabled: false,
}))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() {
      return phaseGFlags.enabled
    },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.fromEntries(
        Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(key => [key, phaseGFlags.enabled]),
      )
    },
  }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      phaseEAdmission: false,
    },
  }
})
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_MEASUREMENT_CAPABILITIES).map(k => [k, false])) }
})
vi.mock('../shared/learn-phase-e-capabilities', async original => {
  const value = await original<typeof import('../shared/learn-phase-e-capabilities')>()
  return { ...value, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_E_CAPABILITIES).map(k => [k, false])) }
})

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|phase-g-downstream-owner', name: 'Downstream Owner' }
const OWNER_B = { tokenIdentifier: 'https://auth.example.com|phase-g-downstream-owner-b', name: 'Downstream Owner B' }
const HASH_1 = '1'.repeat(64)
const HASH_2 = '2'.repeat(64)
const HASH_S2 = '3'.repeat(64)
const SUBMITTED_URL = 'https://submitted.example.org/thermo-entry'
const FETCHED_URL = 'https://cdn.example.org/articles/thermo?v=1'
const SECOND_URL = 'https://reference.example.org/entropy-primer'

const assessmentContract = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain heat transfer from accepted evidence.',
  passingScorePercent: 80 as const,
  criteria: [{ key: 'accuracy', description: 'Accurately states conservation of energy.', weightPercent: 100 }],
}

const makeCandidate = (snapshotId: Id<'learnSourceSnapshots'>) => ({
  version: 'learn-v2.session-content.v1',
  generatorVersion: 'session-content-downstream-test',
  assessmentRubric: assessmentContract,
  blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
    order,
    kind,
    content: `${kind} protected lesson content`,
    claimOrders: [0],
  })),
  claims: [{
    order: 0,
    claim: 'Energy is conserved across closed thermodynamic systems.',
    supportSourceSnapshotIds: [String(snapshotId)],
  }],
})

const makeVerifierDecisions = (snapshotId: Id<'learnSourceSnapshots'>, excerptId: Id<'learnSourceExcerpts'>) =>
  JSON.stringify({
    version: 'learn-v2.entailment.v2',
    decisions: [{
      claimOrder: 0,
      sourceSnapshotId: String(snapshotId),
      sourceExcerptId: String(excerptId),
      decision: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.92,
    }],
  })

const masteryVerdict = () => ({
  scorerVersion: 'learn-v2.mastery-scorer.v1',
  criterionResults: [{ key: 'accuracy', awarded: true }],
  misconceptionTags: [],
  verifierVersions: ['learn-v2.entailment.v2'],
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  phaseGFlags.enabled = false
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-downstream-rights-secret')
})

afterEach(() => {
  phaseGFlags.enabled = false
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

type SeededGraph = {
  t: TestConvex<typeof schema>
  owner: ReturnType<TestConvex<typeof schema>['withIdentity']>
  userId: string
  folderId: Id<'folders'>
  voidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  planId: Id<'studyPlans'>
  planRevisionId: Id<'studyPlanRevisions'>
  sessionId: Id<'studySessions'>
  sourceIdentityId: Id<'learnSourceIdentities'>
  snapshotId: Id<'learnSourceSnapshots'>
  excerptId: Id<'learnSourceExcerpts'>
  secondSnapshotId?: Id<'learnSourceSnapshots'>
  jobId: Id<'learnJobs'>
}

async function seedPublicWebGraph(options: {
  runtime?: TestConvex<typeof schema>
  identity?: typeof OWNER
  submittedUrl?: string
  fetchedUrl?: string
  contentHash?: string
  legacyUnmarked?: boolean
  incompleteProvenance?: 'missing_hash' | 'missing_locator' | 'missing_fetched_locator' | 'origin_only_fetched_locator' | 'origin_only_slash_fetched_locator'
  hasRedirectHops?: boolean
  sourcePolicy?: 'folder_only' | 'folder_plus_web' | 'web_only'
  includeSecondWebSource?: boolean
  includeSecondUnmarkedWebSource?: boolean
  sessionStatus?: 'planned' | 'ready' | 'in_progress'
} = {}): Promise<SeededGraph> {
  const t = options.runtime ?? convexTest(schema, modules)
  const id = options.identity ?? OWNER
  const owner = t.withIdentity(id)
  const submittedUrl = options.submittedUrl ?? SUBMITTED_URL
  const fetchedUrl = options.fetchedUrl ?? FETCHED_URL
  const contentHash = options.contentHash ?? HASH_1
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: id.tokenIdentifier, enabled: true })
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', id.tokenIdentifier)).unique()
    if (user) {
      await ctx.db.patch(user._id, {
        learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() },
      })
    }
  })

  const ids = await t.run(async (ctx) => {
    const now = 1_800_000_000_000
    const folderId = await ctx.db.insert('folders', {
      userId: id.tokenIdentifier,
      name: 'Public Web Sources',
      documentCount: 0,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: id.tokenIdentifier,
      folderId,
      title: 'Thermodynamics',
      status: 'scheduled',
      revision: 2,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: id.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: id.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      ...(options.sourcePolicy ? { sourcePolicy: options.sourcePolicy } : {}),
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: id.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Conservation of energy',
      depth: 'working',
      assessmentContract,
    })
    const planId = await ctx.db.insert('studyPlans', {
      userId: id.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: id.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      timezone: 'America/Toronto',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sessionId = await ctx.db.insert('studySessions', {
      userId: id.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: options.sessionStatus ?? 'planned',
      revision: 1,
      scheduledStartAt: now,
      timezone: 'America/Toronto',
    })

    let publicAccess:
      | {
          submitted: { key: string, revision: number, pathOnly?: true }
          fetched: { key: string, revision: number, pathOnly?: true }
          hops?: Array<{ key: string, revision: number, pathOnly?: true }>
        }
      | undefined
    let primaryRightsKey: string | undefined
    let primaryRightsRevision: number | undefined

    if (!options.legacyUnmarked && !options.incompleteProvenance) {
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: submittedUrl,
        fetched: fetchedUrl,
        hash: contentHash,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') throw new Error(`Failed to admit primary public source: ${committed.kind}`)
      publicAccess = committed.publicAccess
      primaryRightsKey = committed.primaryRightsKey
      primaryRightsRevision = committed.primaryRightsRevision
    }

    const snapshotPublicLocator = options.incompleteProvenance === 'missing_locator'
      ? 'opaque-locator'
      : options.incompleteProvenance === 'missing_fetched_locator'
        ? new URL(fetchedUrl).origin
        : options.incompleteProvenance === 'origin_only_fetched_locator'
          ? new URL(fetchedUrl).origin
          : options.incompleteProvenance === 'origin_only_slash_fetched_locator'
            ? `${new URL(fetchedUrl).origin}/`
            : fetchedUrl
    const snapshotPrivateLocator = options.incompleteProvenance === 'missing_locator'
      || options.incompleteProvenance === 'missing_fetched_locator'
      ? undefined
      : options.incompleteProvenance === 'origin_only_fetched_locator'
        ? new URL(fetchedUrl).origin
        : options.incompleteProvenance === 'origin_only_slash_fetched_locator'
          ? `${new URL(fetchedUrl).origin}/`
          : fetchedUrl
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: id.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: `url:${submittedUrl}`,
      canonicalUrl: options.incompleteProvenance === 'missing_locator' ? undefined : submittedUrl,
      publicLocator: snapshotPublicLocator,
      privateLocator: options.incompleteProvenance === 'missing_locator' ? undefined : submittedUrl,
      title: 'Thermodynamics Primer',
    })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: id.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      publicLocator: snapshotPublicLocator,
      privateLocator: snapshotPrivateLocator,
      ...(options.hasRedirectHops ? { hasRedirectHops: true } : {}),
      contentHash: options.incompleteProvenance === 'missing_hash' ? undefined : contentHash,
      publicRightsKey: primaryRightsKey,
      publicRightsRevision: primaryRightsRevision,
      publicAccess,
      trustClassification: 'untrusted_source_data',
      fetchedAt: now,
      createdAt: now,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: id.tokenIdentifier,
      sourceSnapshotId: snapshotId,
      locator: options.incompleteProvenance === 'missing_locator' ? 'section:1' : snapshotPublicLocator,
      privateLocator: snapshotPrivateLocator,
      excerpt: 'Energy is conserved across closed thermodynamic systems.',
      rightsStatus: 'permitted',
      trustClassification: 'untrusted_source_data',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: id.tokenIdentifier,
      objectiveId,
      sourceSnapshotId: snapshotId,
      coverage: 'strong',
    })

    let secondSnapshotId: Id<'learnSourceSnapshots'> | undefined
    const dispatchSnapshotIds: Id<'learnSourceSnapshots'>[] = [snapshotId]
    if (options.includeSecondWebSource || options.includeSecondUnmarkedWebSource) {
      let secondPublicAccess:
        | {
            submitted: { key: string, revision: number, pathOnly?: true }
            fetched: { key: string, revision: number, pathOnly?: true }
            hops?: Array<{ key: string, revision: number, pathOnly?: true }>
          }
        | undefined
      let secondPrimaryRightsKey: string | undefined
      let secondPrimaryRightsRevision: number | undefined
      if (!options.includeSecondUnmarkedWebSource) {
        const committed2 = await commitVerifiedPublicAccess(ctx, {
          submitted: SECOND_URL,
          fetched: SECOND_URL,
          hash: HASH_S2,
          rightsProvenance: 'link_license',
          license: 'CC-BY-4.0',
          now,
          mode: 'admit',
        })
        if (committed2.kind !== 'ok') throw new Error(`Failed to admit secondary public source: ${committed2.kind}`)
        secondPublicAccess = committed2.publicAccess
        secondPrimaryRightsKey = committed2.primaryRightsKey
        secondPrimaryRightsRevision = committed2.primaryRightsRevision
      }
      const identity2 = await ctx.db.insert('learnSourceIdentities', {
        userId: id.tokenIdentifier,
        learningVoidId: voidId,
        origin: 'user_url',
        externalKey: `url:${SECOND_URL}`,
        canonicalUrl: SECOND_URL,
        publicLocator: SECOND_URL,
        privateLocator: SECOND_URL,
        title: 'Entropy Primer',
      })
      secondSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: id.tokenIdentifier,
        sourceIdentityId: identity2,
        learningVoidId: voidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        publicLocator: SECOND_URL,
        privateLocator: SECOND_URL,
        contentHash: HASH_S2,
        publicRightsKey: secondPrimaryRightsKey,
        publicRightsRevision: secondPrimaryRightsRevision,
        publicAccess: secondPublicAccess,
        trustClassification: 'untrusted_source_data',
        fetchedAt: now,
        createdAt: now,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: id.tokenIdentifier,
        sourceSnapshotId: secondSnapshotId,
        locator: SECOND_URL,
        privateLocator: SECOND_URL,
        excerpt: 'Entropy of an isolated system never decreases.',
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: id.tokenIdentifier,
        objectiveId,
        sourceSnapshotId: secondSnapshotId,
        coverage: 'partial',
      })
      dispatchSnapshotIds.push(secondSnapshotId)
    }

    const jobId = await ctx.db.insert('learnJobs', {
      userId: id.tokenIdentifier,
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      studySessionId: sessionId,
      type: 'session_content_generation',
      status: 'queued',
      revision: 1,
      idempotencyKey: `gen-job-${id.tokenIdentifier}`,
      inputDigest: `sha256:${'a'.repeat(64)}`,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      expectedSessionRevision: 1,
      attempts: 0,
      providerModel: 'openai/gpt-5.4-mini',
      dispatchSupportingSourceSnapshotIds: dispatchSnapshotIds,
      createdAt: now,
      updatedAt: now,
    })

    return {
      folderId,
      voidId,
      blueprintRevisionId,
      objectiveId,
      planId,
      planRevisionId,
      sessionId,
      sourceIdentityId,
      snapshotId,
      excerptId,
      secondSnapshotId,
      jobId,
    }
  })

  return { t, owner, userId: id.tokenIdentifier, ...ids }
}

async function leaseAndBeginJob(graph: SeededGraph) {
  const lease = await graph.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
    tokenIdentifier: graph.userId,
    jobId: graph.jobId,
    expectedRevision: 1,
  })
  if (lease.kind !== 'leased') throw new Error(`Expected leased job, got ${lease.kind}`)
  const begun = await graph.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
    tokenIdentifier: graph.userId,
    jobId: graph.jobId,
    leaseToken: lease.leaseToken,
    expectedRevision: lease.revision,
  })
  if (begun.status !== 'running') throw new Error(`Expected running job, got ${begun.status}`)
  return { leaseToken: lease.leaseToken, runningRevision: begun.revision }
}

async function publishLessonThroughRegisteredPipeline(graph: SeededGraph) {
  const { leaseToken, runningRevision } = await leaseAndBeginJob(graph)
  const genInput = await graph.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
    tokenIdentifier: graph.userId,
    jobId: graph.jobId,
    leaseToken,
    expectedRevision: runningRevision,
  })
  expect(genInput.sources.length).toBeGreaterThan(0)
  const committed = await graph.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
    tokenIdentifier: graph.userId,
    jobId: graph.jobId,
    leaseToken,
    expectedRevision: runningRevision,
    candidateJson: JSON.stringify(makeCandidate(graph.snapshotId)),
    verifierDecisionsJson: makeVerifierDecisions(graph.snapshotId, graph.excerptId),
  })
  if (committed.status !== 'ready') throw new Error(`Expected ready lesson, got ${committed.status}`)
  return committed.sessionContentId
}

async function startLesson(graph: SeededGraph, idempotencyKey: string) {
  const readySession = (await graph.t.run(ctx => ctx.db.get(graph.sessionId)))!
  const res = await graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: graph.sessionId,
    expectedSessionRevision: readySession.revision,
    expectedContentRevision: 1,
    idempotencyKey,
  })
  if (res.status !== 'in_progress') throw new Error(`Expected in_progress start, got ${res.status}`)
  const startedSession = (await graph.t.run(ctx => ctx.db.get(graph.sessionId)))!
  return { ...res, revision: startedSession.revision }
}

async function attachEvidenceDrawerActivity(
  graph: SeededGraph,
  sessionContentId: Id<'sessionContent'>,
  options: { activityId?: string, historical?: boolean } = {},
) {
  const activityKey = options.activityId ?? 'drawer-activity-1'
  return await graph.t.run(async (ctx) => {
    const now = 1_800_000_000_500
    const content = (await ctx.db.get(sessionContentId))!
    const claim = (await ctx.db.query('sessionContentClaims')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', graph.userId).eq('sessionContentId', sessionContentId))
      .first())!
    const support = (await ctx.db.query('learnClaimSupports')
      .withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', graph.userId).eq('sessionContentClaimId', claim._id))
      .first())!
    const threadId = await ctx.db.insert('learningThreads', {
      userId: graph.userId,
      originalNeed: 'Learn conservation of energy.',
      intent: 'understand',
      availableTime: '25',
      authorityKind: 'v2_mission',
      learningVoidId: graph.voidId,
      sourceScope: { kind: 'folder', sourceId: String(graph.folderId) },
      evidenceState: 'ready',
      lifecycle: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const activityDocId = await ctx.db.insert('learningThreadActivities', {
      userId: graph.userId,
      threadId,
      activityId: activityKey,
      boundaryOrdinal: 1,
      planRevision: 1,
      activityClass: 'factual',
      status: options.historical ? 'ended' : 'started',
      planVersion: 'learn-adaptive.activity-plan.v1',
      replayVersion: 'learn-adaptive.activity-replay.v1',
      contractVersion: 'learn-adaptive.activity-contract.v1',
      rendererVersion: 'learn-adaptive.renderer.v1',
      validationVersion: 'learn-adaptive.primitive-validation.v1',
      sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
      fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
      intent: 'understand',
      objectiveId: graph.objectiveId,
      purpose: 'Explain conservation of energy.',
      reasonCode: 'accepted_evidence_explanation',
      primitivePlan: [],
      requiredAction: { kind: 'continue', label: 'Continue' },
      evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null },
      fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Energy', body: 'Energy is conserved.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
      accessibilityMetadata: { heading: 'Energy', instructions: 'Read.', focusTargetTestId: 'focus', liveRegionMode: 'polite' },
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      sessionContentId,
      evidenceReferences: [{
        claimId: claim._id,
        supportId: support._id,
        sourceSnapshotId: graph.snapshotId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceEffectiveStatus: 'user_accepted',
        verifierVersion: 'learn-v2.entailment.v2',
        integrityState: 'accepted',
      }],
      generationInputs: {
        sessionContentRevision: content.revision,
        sessionContentInputDigest: content.inputDigest ?? null,
        generatorVersion: content.generatorVersion ?? null,
      },
      decisionInputs: {
        intentRevision: 1,
        routerVersion: 'learn-adaptive.router.v1',
        availableTime: '25',
        sourceState: 'ready',
        sourceInputs: [{ sourceSnapshotId: String(graph.snapshotId), effectiveStatus: 'user_accepted', recordRevision: 1 }],
        priorActivityId: null,
        priorAttemptId: null,
        priorOutcome: null,
        assistance: 'none',
        confidence: null,
      },
      replacesActivityId: null,
      canonicalInputSnapshot: '{}',
      inputDigest: `sha256:${'c'.repeat(64)}`,
      createdAt: now,
      updatedAt: now,
    })
    if (!options.historical) {
      await ctx.db.patch(threadId, { currentActivityId: activityDocId })
    }
    await ctx.db.insert('learnActivityEvidenceLinks', {
      userId: graph.userId,
      threadId,
      activityId: activityDocId,
      sourceSnapshotId: graph.snapshotId,
      boundaryOrdinal: 1,
      createdAt: now,
    })
    return { threadId, activityDocId, activityKey }
  })
}

async function seedAssessmentOpportunityForSession(graph: SeededGraph, sessionContentId: Id<'sessionContent'>) {
  return await graph.t.run(async (ctx) => {
    const now = 1_800_000_001_000
    const session = (await ctx.db.get(graph.sessionId))!
    const content = (await ctx.db.get(sessionContentId))!
    const blocks = await ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', graph.userId).eq('sessionContentId', sessionContentId))
      .collect()
    const appBlock = blocks.find(b => b.kind === 'independent_application')!
    const rubric = JSON.parse(content.assessmentRubricSnapshot!)
    const caseId = await ctx.db.insert('learnAssessmentCases', {
      userId: graph.userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      caseKey: `case-downstream-${graph.sessionId}`,
      scenarioFingerprint: `sha256:${'f'.repeat(64)}`,
      solutionFingerprint: `sha256:${'e'.repeat(64)}`,
      identityPolicyVersion: 'learn-v2.measurement-novelty.v1',
      usageClass: 'unknown',
      createdAt: now,
    })
    const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
      userId: graph.userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      scopeKind: 'v2',
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      objectiveId: graph.objectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: assessmentContract.version,
      assessmentContractDigest: await privacyDigest(assessmentContract),
      depth: 'working',
      delayedCheckId: 'app-downstream-1',
      purpose: { kind: 'independent_application' },
      phase: 'ready',
      revision: 1,
      eligibilityPolicyVersion: 'learn-v2.delayed-check.v1',
      operationalEligibility: 'eligible',
      openAt: now,
      closeAt: now + 86_400_000,
      checkSequence: 1,
      originalSlot: true,
      evidenceStatus: 'available',
      contextPins: {
        kind: 'session',
        studyPlanId: graph.planId,
        studyPlanRevisionId: graph.planRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId: graph.sessionId,
        sessionRevision: session.revision,
        sessionContentId,
        contentRevision: content.revision,
        contentInputDigest: content.inputDigest ?? `sha256:${'a'.repeat(64)}`,
        generatorVersion: content.generatorVersion ?? 'session-content-downstream-test',
      },
      assessmentPins: {
        kind: 'session_application',
        caseId,
        promptDigest: await privacyDigest(appBlock.content!),
        rubricVersion: rubric.version,
        rubricDigest: await privacyDigest(rubric),
        supportManifestDigest: `sha256:${'d'.repeat(64)}`,
      },
      scoringBinding: {
        kind: 'model',
        configurationId: 'baseline-mastery',
        configurationVersion: 'learn-v2.scorer-config.v1',
        configurationDigest: `sha256:${'c'.repeat(64)}`,
        requestedModel: 'openai/gpt-5.4-mini',
        routingMode: 'legacy_auto',
        endpoint: null,
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        promptVersion: 'learn-v2.mastery-prompt.v1',
        responseSchemaVersion: 'learn-v2.mastery-response.v1',
        parserVersion: 'learn-v2.mastery-parser.v1',
        guardVersion: 'learn-v2.mastery-guard.v1',
        thresholdVersion: 'learn-v2.mastery-threshold.v1',
        thresholdPercent: 80,
        transitionVersion: 'learn-v2.mastery-transition.v1',
      },
      createdAt: now,
    })
    return opportunityId
  })
}

async function seedFolderOnlyGraph(runtime?: TestConvex<typeof schema>) {
  const t = runtime ?? convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique()
    if (user) {
      await ctx.db.patch(user._id, {
        learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() },
      })
    }
  })

  const ids = await t.run(async (ctx) => {
    const now = 1_800_000_000_000
    const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Uploaded Notes', documentCount: 1 })
    const contentHash = 'f'.repeat(64)
    const sourceRevision = `sha256:${contentHash}`
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'thermo-notes.md',
      mimeType: 'text/markdown',
      fileSize: 128,
      r2Key: 'r2://folder-notes/thermo-notes.md',
      status: 'success',
      contentHash,
      sourceRevision,
    })
    const voidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Local Notes Thermodynamics',
      status: 'scheduled',
      revision: 2,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      sourcePolicy: 'folder_only',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Local thermodynamics',
      depth: 'working',
      assessmentContract,
    })
    const planId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      timezone: 'America/Toronto',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'ready',
      revision: 2,
      scheduledStartAt: now,
      timezone: 'America/Toronto',
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: `doc:${documentId}`,
      folderDocumentId: documentId,
      title: 'thermo-notes.md',
    })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'unknown',
      conflictStatus: 'clear',
      objectKey: 'r2://folder-notes/thermo-notes.md',
      contentHash,
      sourceRevision,
      createdAt: now,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: snapshotId,
      locator: `sha256:${contentHash}`,
      rightsStatus: 'unknown',
    })
    await ctx.db.insert('learnObjectiveSources', { userId: OWNER.tokenIdentifier, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId: sessionId,
      studyPlanRevisionId: planRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      inputDigest: `sha256:${'b'.repeat(64)}`,
      generatorVersion: 'learn-v2.session-content.v1',
      assessmentRubricSnapshot: JSON.stringify(assessmentContract),
      providerModel: 'test/model',
      createdAt: now,
      publishedAt: now,
    })
    for (const [order, kind] of LEARN_V2_MASTERY_LOOP_BLOCKS.entries()) {
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId,
        order,
        kind,
        content: `Local folder ${kind} block`,
      })
    }
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: OWNER.tokenIdentifier,
      sessionContentId,
      order: 0,
      claim: 'Local notes establish conservation.',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
    })
    await ctx.db.insert('learnClaimSupports', {
      userId: OWNER.tokenIdentifier,
      sessionContentClaimId: claimId,
      sourceExcerptId: excerptId,
      sourceSnapshotId: snapshotId,
      entailment: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.95,
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
    })
    const jobId = await ctx.db.insert('learnJobs', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId: planRevisionId,
      studySessionId: sessionId,
      type: 'session_content_generation',
      status: 'queued',
      revision: 1,
      idempotencyKey: 'folder-only-job',
      inputDigest: `sha256:${'b'.repeat(64)}`,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      expectedSessionRevision: 2,
      attempts: 0,
      dispatchSupportingSourceSnapshotIds: [snapshotId],
      createdAt: now,
      updatedAt: now,
    })
    return { folderId, voidId, blueprintRevisionId, objectiveId, planId, planRevisionId, sessionId, sourceIdentityId, snapshotId, excerptId, sessionContentId, jobId }
  })

  return { t, owner, userId: OWNER.tokenIdentifier, ...ids }
}

describe('Phase G live public-source rights enforcement across downstream teaching & assessment (#855)', () => {
  test.each([
    { label: 'submitted URL', withdrawUrls: [SUBMITTED_URL] },
    { label: 'redirected fetched URL', withdrawUrls: [FETCHED_URL] },
  ])('negative control: withdrawing $label immediately suppresses generation, publication, start, disclosure, drawer, and assessment before purge drains', async ({ withdrawUrls }) => {
    phaseGFlags.enabled = true

    // 1. Pre-publish pipeline: generation input & commit publication
    const prePublish = await seedPublicWebGraph()
    const { leaseToken, runningRevision } = await leaseAndBeginJob(prePublish)

    // Withdraw ONLY via canonical shared rights authority — snapshot/excerpt stay 'permitted' / 'user_accepted'
    await prePublish.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: withdrawUrls, reason: 'robots_denied', now: 1_800_000_002_000 })
    })

    await expect(prePublish.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: prePublish.userId,
      jobId: prePublish.jobId,
      leaseToken,
      expectedRevision: runningRevision,
    })).rejects.toThrow(/evidence_unavailable/)

    const commitBlocked = await prePublish.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: prePublish.userId,
      jobId: prePublish.jobId,
      leaseToken,
      expectedRevision: runningRevision,
      candidateJson: JSON.stringify(makeCandidate(prePublish.snapshotId)),
      verifierDecisionsJson: makeVerifierDecisions(prePublish.snapshotId, prePublish.excerptId),
    })
    expect(commitBlocked.status).toBe('blocked')
    const unreadySession = await prePublish.t.run(ctx => ctx.db.get(prePublish.sessionId))
    expect(unreadySession?.status).toBe('planned')

    // 2. Published -> ready -> start, disclosure, Evidence Drawer, Today, Journey, and Mastery surfaces
    const published = await seedPublicWebGraph()
    const contentId = await publishLessonThroughRegisteredPipeline(published)
    const drawer = await attachEvidenceDrawerActivity(published, contentId)
    const historicalDrawer = await attachEvidenceDrawerActivity(published, contentId, {
      activityId: 'drawer-activity-historical',
      historical: true,
    })
    const readySessionBeforeStart = await published.t.run(ctx => ctx.db.get(published.sessionId))
    expect(readySessionBeforeStart?.status).toBe('ready')

    // Withdraw before session starts
    await published.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: withdrawUrls, reason: 'noarchive', now: 1_800_000_003_000 })
    })

    await expect(published.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: published.sessionId,
      expectedSessionRevision: readySessionBeforeStart!.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'start-withdrawn-1',
    })).rejects.toThrow(/evidence is unavailable/)

    expect(await published.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: published.sessionId,
    })).toBeNull()
    expect(await published.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: published.sessionId,
      idempotencyKey: 'delivery-withdrawn-1',
    })).toMatchObject({ value: null })

    const drawerRes = await published.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: drawer.threadId,
      activityId: drawer.activityKey,
    })
    expect(drawerRes).toMatchObject({
      kind: 'factual',
      eligibility: 'blocked',
      integrityState: 'unavailable',
      claims: [],
    })
    const internalDrawerRes = await published.owner.query(internal.learnAdaptiveEvidence.getActivityEvidence, {
      activityId: drawer.activityKey,
    })
    expect(internalDrawerRes).toMatchObject({
      eligibility: 'blocked',
      integrityState: 'unavailable',
      claims: [],
    })
    const historicalDrawerRes = await published.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: historicalDrawer.threadId,
      activityId: historicalDrawer.activityKey,
    })
    expect(historicalDrawerRes).toMatchObject({
      eligibility: 'historical',
      integrityState: 'unavailable',
      claims: [],
    })

    const today = await published.owner.query(api.learnV2Today.getToday, {})
    expect(today).toMatchObject({ status: 'blocked', reason: 'content_evidence_unavailable' })

    const journey = await published.owner.query(api.learnV2Journey.getMission, { learningVoidId: published.voidId })
    expect(journey?.sources.counts.accepted).toBe(0)
    expect(journey?.sources.counts.unavailable).toBe(1)
    expect(journey?.sources.items[0]).toMatchObject({
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      publicLocator: null,
      excerpt: null,
    })

    // 3. Previously started in_progress lesson: assistance, mastery scoring, assessment disclosure & scoring input
    const started = await seedPublicWebGraph()
    const startedContentId = await publishLessonThroughRegisteredPipeline(started)
    const startRes = await startLesson(started, 'start-live-before-withdraw')
    const oppId = await seedAssessmentOpportunityForSession(started, startedContentId)
    const beforeWithdrawDisclosure = await started.t.run(async (ctx) => {
      const disclosure = await resolveAssessmentDisclosureContextForOwner(ctx, started.userId, oppId)
      const opp = (await ctx.db.get(oppId))!
      const scoring = await readLearnAssessmentScoringInput(ctx, started.userId, opp, 'acceptance', 'Energy is conserved.')
      return { evidenceAvailable: disclosure?.evidenceAvailable ?? false, evidenceCount: scoring.scoringInput.evidence.length }
    })
    expect(beforeWithdrawDisclosure).toEqual({ evidenceAvailable: true, evidenceCount: 1 })

    // Also acquire & dispatch a scoring lease while still permitted, then withdraw before commit
    await started.t.run(ctx => ctx.db.patch(startedContentId, { providerModel: 'test/mastery-model' }))
    const midScoreBegin = await started.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: started.userId,
      studySessionId: started.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-midflight-withdraw',
    })
    if (midScoreBegin.kind !== 'acquired') throw new Error(`Expected acquired scoring lease, got ${midScoreBegin.kind}`)
    const midScoreInput = await started.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      tokenIdentifier: started.userId,
      studySessionId: started.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-midflight-withdraw',
      scoringJobId: midScoreBegin.jobId,
    })
    if (midScoreInput.kind !== 'score') throw new Error(`Expected score input, got ${midScoreInput.kind}`)
    await started.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: started.userId,
      jobId: midScoreBegin.jobId,
      leaseToken: midScoreBegin.leaseToken,
    })

    await started.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: withdrawUrls, reason: 'robots_denied', now: 1_800_000_004_000 })
    })

    await expect(started.t.mutation(internal.learnV2Mastery.recordMasteryAttempt, {
      tokenIdentifier: started.userId,
      studySessionId: started.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-midflight-withdraw',
      scoringJobId: midScoreBegin.jobId,
      scoringLeaseToken: midScoreBegin.leaseToken,
      providerResponseId: 'resp-midflight-withdrawn',
      scoredSourceSnapshotIds: midScoreInput.sourceSnapshotIds,
      scoredContentRevisionPins: midScoreInput.contentRevisionPins,
      scorerVerdict: masteryVerdict(),
    })).rejects.toThrow(/Started session evidence is unavailable/)

    expect(await started.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: started.sessionId,
    })).toBeNull()
    await expect(started.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: started.sessionId,
      expectedSessionRevision: startRes.revision,
      kind: 'substantive_hint',
    })).rejects.toThrow(/Requested assistance is unavailable/)
    await expect(started.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: started.userId,
      studySessionId: started.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-withdrawn-1',
    })).rejects.toThrow(/Started session evidence is unavailable/)
    await expect(started.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      tokenIdentifier: started.userId,
      studySessionId: started.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-withdrawn-2',
    })).rejects.toThrow(/Started session evidence is unavailable/)

    const disclosureCheck = await started.t.run(async (ctx) => {
      const disclosure = await resolveAssessmentDisclosureContextForOwner(ctx, started.userId, oppId)
      let scoringRejected = false
      try {
        const opp = (await ctx.db.get(oppId))!
        await readLearnAssessmentScoringInput(ctx, started.userId, opp, 'acceptance', 'Energy is conserved.')
      }
      catch {
        scoringRejected = true
      }
      return { evidenceAvailable: disclosure?.evidenceAvailable ?? false, scoringRejected }
    })
    expect(disclosureCheck.evidenceAvailable).toBe(false)
    expect(disclosureCheck.scoringRejected).toBe(true)
  })

  test('negative control: superseding public source content hash immediately suppresses all downstream surfaces', async () => {
    phaseGFlags.enabled = true
    const graph = await seedPublicWebGraph()
    const contentId = await publishLessonThroughRegisteredPipeline(graph)
    await graph.t.run(ctx => ctx.db.patch(contentId, { providerModel: 'test/mastery-model' }))
    const drawer = await attachEvidenceDrawerActivity(graph, contentId)
    const startRes = await startLesson(graph, 'start-hash-supersede')

    // Supersede canonical representation with a different content hash
    await graph.t.run(async (ctx) => {
      const updated = await commitVerifiedPublicAccess(ctx, {
        submitted: SUBMITTED_URL,
        fetched: FETCHED_URL,
        hash: HASH_2,
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: 1_800_000_005_000,
        mode: 'admit',
        expectedRightsRevision: 0,
      })
      // Fallback: if expectedRightsRevision rejects hash mismatch, commit via corrections_only
      if (updated.kind !== 'ok') {
        const corrected = await commitVerifiedPublicAccess(ctx, {
          submitted: SUBMITTED_URL,
          fetched: FETCHED_URL,
          hash: HASH_2,
          rightsProvenance: 'link_license',
          license: 'CC-BY-4.0',
          now: 1_800_000_005_000,
          mode: 'corrections_only',
        })
        expect(corrected.kind).toBe('ok')
      }
    })

    expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })).toBeNull()
    const drawerRes = await graph.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: drawer.threadId,
      activityId: drawer.activityKey,
    })
    expect(drawerRes).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })
    await expect(graph.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: startRes.revision,
      kind: 'answer_reveal',
    })).rejects.toThrow(/Requested assistance is unavailable/)
    await expect(graph.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: graph.userId,
      studySessionId: graph.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-superseded-hash',
    })).rejects.toThrow(/Started session evidence is unavailable/)
  })

  test('negative control: complete web-dependency manifest suppresses mid-flight and post-rollback reads when an uncited web input is withdrawn, and never leaks manifest in public DTO or export', async () => {
    phaseGFlags.enabled = true

    // Mid-flight: S2 is in dispatchSupportingSourceSnapshotIds (generation input) even though candidate cites only S1
    const midFlight = await seedPublicWebGraph({ includeSecondWebSource: true })
    const { leaseToken, runningRevision } = await leaseAndBeginJob(midFlight)
    await midFlight.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL], reason: 'robots_denied', now: 1_800_000_006_000 })
    })
    const commitBlocked = await midFlight.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: midFlight.userId,
      jobId: midFlight.jobId,
      leaseToken,
      expectedRevision: runningRevision,
      candidateJson: JSON.stringify(makeCandidate(midFlight.snapshotId)),
      verifierDecisionsJson: makeVerifierDecisions(midFlight.snapshotId, midFlight.excerptId),
    })
    expect(commitBlocked.status).toBe('blocked')

    // Published + started -> Phase G rollback (true -> false) -> withdraw S2
    const rollbackGraph = await seedPublicWebGraph({ includeSecondWebSource: true })
    const contentId = await publishLessonThroughRegisteredPipeline(rollbackGraph)
    const storedContent = await rollbackGraph.t.run(ctx => ctx.db.get(contentId))
    expect(storedContent?.publicSourceSnapshotIds).toEqual(
      [rollbackGraph.snapshotId, rollbackGraph.secondSnapshotId!].sort((a, b) => String(a).localeCompare(String(b))),
    )

    const startRes = await startLesson(rollbackGraph, 'start-rollback-manifest')
    const drawer = await attachEvidenceDrawerActivity(rollbackGraph, contentId)

    // Verify public DTO and dataExport omit publicSourceSnapshotIds while still live
    const liveDto = await rollbackGraph.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: rollbackGraph.sessionId,
    })
    expect(liveDto).not.toBeNull()
    expect('publicSourceSnapshotIds' in (liveDto as Record<string, unknown>)).toBe(false)
    const authorizationId = await authorizeExport(rollbackGraph.owner)
    const exportPage = await rollbackGraph.owner.query(api.dataExport.getUserDataPage, {
      collection: 'sessionContent',
      paginationOpts: { cursor: null, numItems: 20 },
      authorizationId,
    })
    expect(exportPage.page.length).toBeGreaterThan(0)
    expect(JSON.stringify(exportPage.page)).not.toContain('publicSourceSnapshotIds')

    // Roll back Phase G flags to false, then withdraw uncited web dependency S2
    phaseGFlags.enabled = false
    await rollbackGraph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL], reason: 'noarchive', now: 1_800_000_007_000 })
    })

    // Previously started lesson MUST still be suppressed after rollback!
    expect(await rollbackGraph.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: rollbackGraph.sessionId,
    })).toBeNull()
    expect(await rollbackGraph.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: rollbackGraph.sessionId,
      idempotencyKey: 'delivery-after-rollback-1',
    })).toMatchObject({ value: null })
    const drawerAfterRollback = await rollbackGraph.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: drawer.threadId,
      activityId: drawer.activityKey,
    })
    expect(drawerAfterRollback).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })
    await expect(rollbackGraph.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: rollbackGraph.sessionId,
      expectedSessionRevision: startRes.revision,
      kind: 'substantive_hint',
    })).rejects.toThrow(/Requested assistance is unavailable/)
    await expect(rollbackGraph.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: rollbackGraph.userId,
      studySessionId: rollbackGraph.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-after-rollback-s2-withdrawn',
    })).rejects.toThrow(/Started session evidence is unavailable/)
  })

  test('negative control: unmarked pre-activation legacy web teaching jobs & incomplete web provenance fail closed, and started legacy web lessons backfill manifest for rollback', async () => {
    phaseGFlags.enabled = true

    // 1. Incomplete web provenance (missing contentHash / missing https locator) fails closed
    for (const incompleteProvenance of ['missing_hash', 'missing_locator'] as const) {
      const broken = await seedPublicWebGraph({ incompleteProvenance })
      const { leaseToken, runningRevision } = await leaseAndBeginJob(broken)
      await expect(broken.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: broken.userId,
        jobId: broken.jobId,
        leaseToken,
        expectedRevision: runningRevision,
      })).rejects.toThrow(/evidence_unavailable/)
    }

    // 2. Unmarked pre-activation legacy web snapshot (no publicAccess / no publicRightsKey)
    const legacy = await seedPublicWebGraph({ legacyUnmarked: true })
    const contentId = await publishLessonThroughRegisteredPipeline(legacy)
    // Simulate pre-activation published sessionContent by stripping Phase G provenance fields
    await legacy.t.run(ctx => ctx.db.patch(contentId, {
      publicSourceSnapshotIds: undefined,
      publicSourceAuditStatus: undefined,
    }))

    // Start while Phase G is active -> must backfill publicSourceSnapshotIds
    const startRes = await startLesson(legacy, 'start-legacy-backfill')
    const backfilled = await legacy.t.run(ctx => ctx.db.get(contentId))
    expect(backfilled?.publicSourceSnapshotIds).toEqual([legacy.snapshotId])

    // Roll back Phase G flags, withdraw legacy URL -> still suppressed!
    phaseGFlags.enabled = false
    await legacy.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_008_000 })
    })
    expect(await legacy.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: legacy.sessionId,
    })).toBeNull()
    await expect(legacy.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: legacy.sessionId,
      expectedSessionRevision: startRes.revision,
      kind: 'substantive_hint',
    })).rejects.toThrow(/Requested assistance is unavailable/)
  })

  test('positive control: unchanged permitted public source works end-to-end and preserves completed historical mastery outcomes after later withdrawal', async () => {
    phaseGFlags.enabled = true
    const graph = await seedPublicWebGraph()
    const contentId = await publishLessonThroughRegisteredPipeline(graph)
    await graph.t.run(ctx => ctx.db.patch(contentId, { providerModel: 'test/mastery-model' }))
    const drawer = await attachEvidenceDrawerActivity(graph, contentId)
    const startRes = await startLesson(graph, 'start-positive-e2e')

    const dto = await graph.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graph.sessionId,
    })
    expect(dto?.blocks.length).toBeGreaterThan(0)

    const drawerRes = await graph.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: drawer.threadId,
      activityId: drawer.activityKey,
    })
    expect(drawerRes).toMatchObject({
      eligibility: 'eligible',
      integrityState: 'accepted',
    })
    expect(drawerRes?.claims[0]?.claimText).toContain('Energy is conserved')

    const hintRes = await graph.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: startRes.revision,
      kind: 'substantive_hint',
    })
    if (!('status' in hintRes) || hintRes.status !== 'recorded') {
      throw new Error('Expected recorded assistance result')
    }

    const beginRes = await graph.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: graph.userId,
      studySessionId: graph.sessionId,
      expectedSessionRevision: hintRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy cannot be created or destroyed in a closed system.',
      confidence: 4,
      idempotencyKey: 'positive-mastery-attempt-1',
    })
    expect(beginRes.kind).toBe('acquired')
    if (beginRes.kind !== 'acquired') throw new Error('Expected acquired scoring lease')

    const scoringInput = await graph.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      tokenIdentifier: graph.userId,
      studySessionId: graph.sessionId,
      expectedSessionRevision: hintRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy cannot be created or destroyed in a closed system.',
      confidence: 4,
      idempotencyKey: 'positive-mastery-attempt-1',
      scoringJobId: beginRes.jobId,
    })
    expect(scoringInput.kind).toBe('score')
    if (scoringInput.kind !== 'score') throw new Error('Expected score scoring input')

    await graph.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: graph.userId,
      jobId: beginRes.jobId,
      leaseToken: beginRes.leaseToken,
    })
    const recorded = await graph.t.mutation(internal.learnV2Mastery.recordMasteryAttempt, {
      tokenIdentifier: graph.userId,
      studySessionId: graph.sessionId,
      expectedSessionRevision: hintRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy cannot be created or destroyed in a closed system.',
      confidence: 4,
      idempotencyKey: 'positive-mastery-attempt-1',
      scoringJobId: beginRes.jobId,
      scoringLeaseToken: beginRes.leaseToken,
      providerResponseId: 'resp-positive-1',
      scoredSourceSnapshotIds: scoringInput.sourceSnapshotIds,
      scoredContentRevisionPins: scoringInput.contentRevisionPins,
      scorerVerdict: masteryVerdict(),
    })
    expect(recorded.scorePercent).toBe(100)

    // Now withdraw the public URL AFTER the attempt has completed
    await graph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_010_000 })
    })

    // Historical completed attempt replay & persisted masteryRecord remain intact!
    const replay = await graph.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: graph.userId,
      studySessionId: graph.sessionId,
      expectedSessionRevision: hintRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy cannot be created or destroyed in a closed system.',
      confidence: 4,
      idempotencyKey: 'positive-mastery-attempt-1',
    })
    expect(replay).toMatchObject({ kind: 'replay', attemptId: recorded.attemptId, scorePercent: 100 })
  })

  test('positive control: normal deletion/eviction by Owner A does not suppress Owner B independent permitted copy', async () => {
    phaseGFlags.enabled = true
    const sharedRuntime = convexTest(schema, modules)
    const graphA = await seedPublicWebGraph({ runtime: sharedRuntime, identity: OWNER })
    const graphB = await seedPublicWebGraph({ runtime: sharedRuntime, identity: OWNER_B })
    const contentB = await publishLessonThroughRegisteredPipeline(graphB)
    const drawerB = await attachEvidenceDrawerActivity(graphB, contentB, { activityId: 'drawer-owner-b' })

    // Owner A's snapshot is normally evicted/deleted (NO publisher withdrawal in phaseGSharedPublicSources)
    await sharedRuntime.run(async (ctx) => {
      await ctx.db.patch(graphA.snapshotId, {
        status: 'unavailable',
        effectiveStatus: 'unavailable',
        evidencePurgedAt: 1_800_000_011_000,
      })
      await ctx.db.patch(graphA.sourceIdentityId, { tombstonedAt: 1_800_000_011_000 })
    })

    // Owner B's independent permitted copy remains completely usable across start, disclosure, drawer, assistance, and scoring
    const startB = await startLesson(graphB, 'start-owner-b')
    const contentDtoB = await graphB.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: graphB.sessionId,
    })
    expect(contentDtoB?.blocks.length).toBeGreaterThan(0)
    const drawerResB = await graphB.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: drawerB.threadId,
      activityId: drawerB.activityKey,
    })
    expect(drawerResB).toMatchObject({ eligibility: 'eligible', integrityState: 'accepted' })
    const hintB = await graphB.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: graphB.sessionId,
      expectedSessionRevision: startB.revision,
      kind: 'substantive_hint',
    })
    expect('status' in hintB && hintB.status).toBe('recorded')
  })

  test('positive control: folder_only lessons incur exact +0 extra reads in off-mode and stay unaffected when Phase G is active', async () => {
    phaseGFlags.enabled = false

    const measureOffModeFolderLesson = async (seedUnrelatedSharedSources: boolean) => {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const folder = await seedFolderOnlyGraph(t)
      const drawer = await attachEvidenceDrawerActivity(folder as unknown as SeededGraph, folder.sessionContentId, {
        activityId: 'folder-drawer-1',
      })
      if (seedUnrelatedSharedSources) {
        await t.run(async (ctx) => {
          await withdrawObservedPublicAccess(ctx, {
            urls: [SUBMITTED_URL, FETCHED_URL, SECOND_URL],
            reason: 'robots_denied',
            now: 1_800_000_012_000,
          })
        })
      }

      const readMetrics = await t.withIdentity(OWNER).query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2SessionContent.getSessionContent, {
          studySessionId: folder.sessionId,
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        return {
          hasContent: res !== null,
          ranges: metrics.databaseQueries.used,
          documents: metrics.documentsRead.used,
          bytes: metrics.bytesRead.used,
        }
      })

      const startMetrics = await t.withIdentity(OWNER).mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: folder.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'start-folder-parity',
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        const startedFolderSession = await ctx.db.get('studySessions', folder.sessionId)
        return {
          status: res.status,
          revision: startedFolderSession!.revision,
          ranges: metrics.databaseQueries.used,
          documents: metrics.documentsRead.used,
          bytes: metrics.bytesRead.used,
          writes: metrics.documentsWritten.used,
        }
      })

      const drawerMetrics = await t.withIdentity(OWNER).query(async (ctx) => {
        const res = await ctx.runQuery(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
          threadId: drawer.threadId,
          activityId: drawer.activityKey,
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        return {
          eligibility: res?.eligibility ?? null,
          ranges: metrics.databaseQueries.used,
          documents: metrics.documentsRead.used,
          bytes: metrics.bytesRead.used,
        }
      })

      const assistMetrics = await t.withIdentity(OWNER).mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2Mastery.recordAssistanceUse, {
          studySessionId: folder.sessionId,
          expectedSessionRevision: startMetrics.revision,
          kind: 'substantive_hint',
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        return {
          status: 'status' in res ? res.status : null,
          ranges: metrics.databaseQueries.used,
          documents: metrics.documentsRead.used,
          bytes: metrics.bytesRead.used,
          writes: metrics.documentsWritten.used,
        }
      })

      return { readMetrics, startMetrics, drawerMetrics, assistMetrics }
    }

    const baseline = await measureOffModeFolderLesson(false)
    const withSharedRows = await measureOffModeFolderLesson(true)
    expect(baseline.readMetrics.hasContent).toBe(true)
    expect(baseline.assistMetrics.status).toBe('recorded')
    expect(withSharedRows).toEqual(baseline)

    // With Phase G enabled, local folder_document (rightsStatus: 'unknown') remains 100% usable
    phaseGFlags.enabled = true
    const activeFolder = await seedFolderOnlyGraph()
    await activeFolder.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_013_000 })
    })
    const startedActive = await activeFolder.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: activeFolder.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-folder-active-phase-g',
    })
    expect(startedActive.status).toBe('in_progress')
    if (startedActive.status === 'in_progress') {
      expect(startedActive.sessionContentId).toBe(activeFolder.sessionContentId)
    }
    const activeDto = await activeFolder.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: activeFolder.sessionId,
    })
    expect(activeDto?.blocks.length).toBeGreaterThan(0)
  })

  test('R1 #1: rollback (true -> false) never restores withdrawn unmarked legacy web teaching, drawers, Today, Mission, hints, assessment delivery, scoring, or in-flight generation jobs', async () => {
    // 1. Pre-activation off-mode unmarked web lesson (zero Phase G authority history -> works & compact probe only)
    phaseGFlags.enabled = false
    const legacy = await seedPublicWebGraph({
      legacyUnmarked: true,
      sourcePolicy: 'folder_plus_web',
    })
    const contentId = await publishLessonThroughRegisteredPipeline(legacy)
    const preActivationStored = await legacy.t.run(ctx => ctx.db.get(contentId))
    expect(preActivationStored?.publicSourceSnapshotIds).toBeUndefined()
    await legacy.t.run(ctx => ctx.db.patch(contentId, { providerModel: 'test/mastery-model' }))
    const startRes = await startLesson(legacy, 'start-pre-activation-unmarked')
    const drawer = await attachEvidenceDrawerActivity(legacy, contentId)
    const oppId = await seedAssessmentOpportunityForSession(legacy, contentId)

    // Pre-activation before any Phase G authority exists: lesson is readable
    const preActivationDto = await legacy.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: legacy.sessionId,
    })
    expect(preActivationDto?.blocks.length).toBeGreaterThan(0)

    // Acquire and dispatch a mastery scoring lease pre-withdrawal
    const midScoreBegin = await legacy.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: legacy.userId,
      studySessionId: legacy.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-unmarked-rollback',
    })
    if (midScoreBegin.kind !== 'acquired') throw new Error(`Expected acquired scoring lease, got ${midScoreBegin.kind}`)
    const midScoreInput = await legacy.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      tokenIdentifier: legacy.userId,
      studySessionId: legacy.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-unmarked-rollback',
      scoringJobId: midScoreBegin.jobId,
    })
    if (midScoreInput.kind !== 'score') throw new Error(`Expected score input, got ${midScoreInput.kind}`)
    await legacy.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: legacy.userId,
      jobId: midScoreBegin.jobId,
      leaseToken: midScoreBegin.leaseToken,
    })

    // Also seed an unmarked in-flight generation job in the SAME runtime
    const inFlight = await seedPublicWebGraph({
      runtime: legacy.t,
      identity: OWNER_B,
      legacyUnmarked: true,
      sourcePolicy: 'folder_plus_web',
    })
    const { leaseToken: inFlightLease, runningRevision: inFlightRev } = await leaseAndBeginJob(inFlight)

    // 2. Enable Phase G, run pre-activation downstream provenance backfill, and withdraw NEVER-admitted pre-activation fetched URL
    phaseGFlags.enabled = true
    const backfillRes = await legacy.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    expect(backfillRes).toMatchObject({ ok: true, enabled: true })
    await legacy.t.finishAllScheduledFunctions(vi.runAllTimers)
    await legacy.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [FETCHED_URL], reason: 'robots_denied', now: 1_800_000_020_000 })
    })

    // 3. Roll back Phase G flags (true -> false)
    phaseGFlags.enabled = false

    // ALL surfaces MUST remain suppressed post-rollback!
    expect(await legacy.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: legacy.sessionId,
    })).toBeNull()
    expect(await legacy.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: legacy.sessionId,
      idempotencyKey: 'delivery-unmarked-rollback',
    })).toMatchObject({ value: null })

    const publicDrawer = await legacy.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: drawer.threadId,
      activityId: drawer.activityKey,
    })
    expect(publicDrawer).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })

    const internalDrawer = await legacy.owner.query(internal.learnAdaptiveEvidence.getActivityEvidence, {
      activityId: drawer.activityKey,
    })
    expect(internalDrawer).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })

    const today = await legacy.owner.query(api.learnV2Today.getToday, {})
    expect(today).toMatchObject({ status: 'blocked', reason: 'content_evidence_unavailable' })

    const mission = await legacy.owner.query(api.learnV2Journey.getMission, { learningVoidId: legacy.voidId })
    expect(mission?.sources.counts.accepted).toBe(0)
    expect(mission?.sources.counts.unavailable).toBe(1)
    expect(mission?.sources.items[0]).toMatchObject({
      effectiveStatus: 'unavailable',
      rightsStatus: 'prohibited',
      publicLocator: null,
      excerpt: null,
    })

    await expect(legacy.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: legacy.sessionId,
      expectedSessionRevision: startRes.revision,
      kind: 'substantive_hint',
    })).rejects.toThrow(/Requested assistance is unavailable/)

    const assessmentCheck = await legacy.t.run(async (ctx) => {
      const disclosure = await resolveAssessmentDisclosureContextForOwner(ctx, legacy.userId, oppId)
      let scoringRejected = false
      try {
        const opp = (await ctx.db.get(oppId))!
        await readLearnAssessmentScoringInput(ctx, legacy.userId, opp, 'acceptance', 'Energy is conserved.')
      }
      catch {
        scoringRejected = true
      }
      return { evidenceAvailable: disclosure?.evidenceAvailable ?? false, scoringRejected }
    })
    expect(assessmentCheck).toEqual({ evidenceAvailable: false, scoringRejected: true })

    await expect(legacy.t.mutation(internal.learnV2Mastery.recordMasteryAttempt, {
      tokenIdentifier: legacy.userId,
      studySessionId: legacy.sessionId,
      expectedSessionRevision: startRes.revision,
      expectedContentRevision: startRes.sessionContentRevision,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'score-unmarked-rollback',
      scoringJobId: midScoreBegin.jobId,
      scoringLeaseToken: midScoreBegin.leaseToken,
      providerResponseId: 'resp-unmarked-rollback',
      scoredSourceSnapshotIds: midScoreInput.sourceSnapshotIds,
      scoredContentRevisionPins: midScoreInput.contentRevisionPins,
      scorerVerdict: masteryVerdict(),
    })).rejects.toThrow(/Started session evidence is unavailable/)

    // Unmarked in-flight generation job MUST block rather than publishing ready after rollback!
    const inFlightCommit = await inFlight.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: inFlight.userId,
      jobId: inFlight.jobId,
      leaseToken: inFlightLease,
      expectedRevision: inFlightRev,
      candidateJson: JSON.stringify(makeCandidate(inFlight.snapshotId)),
      verifierDecisionsJson: makeVerifierDecisions(inFlight.snapshotId, inFlight.excerptId),
    })
    expect(inFlightCommit.status).toBe('blocked')
    const inFlightSession = await inFlight.t.run(ctx => ctx.db.get(inFlight.sessionId))
    expect(inFlightSession?.status).toBe('planned')
  })

  test('R1 #2: legacy 2-source unmarked job citing only S1 reconstructs complete lineage, backfills [S1, S2], blocks on uncited S2 withdrawal (active & post-rollback), and fails closed when lineage is missing', async () => {
    // Part A: Start-time backfill persists BOTH S1 and uncited S2
    phaseGFlags.enabled = false
    const backfillGraph = await seedPublicWebGraph({
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const backfillContentId = await publishLessonThroughRegisteredPipeline(backfillGraph)
    expect((await backfillGraph.t.run(ctx => ctx.db.get(backfillContentId)))?.publicSourceSnapshotIds).toBeUndefined()

    phaseGFlags.enabled = true
    await startLesson(backfillGraph, 'start-legacy-2source-backfill')
    const afterBackfill = await backfillGraph.t.run(ctx => ctx.db.get(backfillContentId))
    expect(afterBackfill?.publicSourceSnapshotIds).toEqual(
      [backfillGraph.snapshotId, backfillGraph.secondSnapshotId!].sort((a, b) => String(a).localeCompare(String(b))),
    )

    // Part B: Unbackfilled 2-source legacy lesson suppresses all surfaces on uncited S2 withdrawal (both active & post-rollback)
    phaseGFlags.enabled = false
    const unbackfilled = await seedPublicWebGraph({
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const unbackfilledContentId = await publishLessonThroughRegisteredPipeline(unbackfilled)
    await unbackfilled.t.run(ctx => ctx.db.patch(unbackfilledContentId, { providerModel: 'test/mastery-model' }))
    const unbackfilledStart = await startLesson(unbackfilled, 'start-legacy-2source-unbackfilled')
    const drawer = await attachEvidenceDrawerActivity(unbackfilled, unbackfilledContentId)
    expect((await unbackfilled.t.run(ctx => ctx.db.get(unbackfilledContentId)))?.publicSourceSnapshotIds).toBeUndefined()

    // Withdraw uncited S2 while Phase G is active (even BEFORE backfill runs, active mode suppresses!)
    phaseGFlags.enabled = true
    await unbackfilled.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL], reason: 'noarchive', now: 1_800_000_021_000 })
    })

    // First verify active Phase G suppresses BEFORE migration backfill runs,
    // then run pre-activation downstream backfill and verify post-rollback suppression!
    for (const flagState of [true, false] as const) {
      if (flagState === false) {
        phaseGFlags.enabled = true
        const migrated = await unbackfilled.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
        expect(migrated).toMatchObject({ ok: true, enabled: true, backfilledWebContent: 1 })
        const migratedContent = await unbackfilled.t.run(ctx => ctx.db.get(unbackfilledContentId))
        expect(migratedContent?.publicSourceSnapshotIds).toEqual(
          [unbackfilled.snapshotId, unbackfilled.secondSnapshotId!].sort((a, b) => String(a).localeCompare(String(b))),
        )
      }
      phaseGFlags.enabled = flagState
      expect(await unbackfilled.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: unbackfilled.sessionId,
      })).toBeNull()
      expect(await unbackfilled.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: drawer.threadId,
        activityId: drawer.activityKey,
      })).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })
      expect(await unbackfilled.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
        status: 'blocked',
        reason: 'content_evidence_unavailable',
      })
      await expect(unbackfilled.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
        studySessionId: unbackfilled.sessionId,
        expectedSessionRevision: unbackfilledStart.revision,
        kind: 'substantive_hint',
      })).rejects.toThrow(/Requested assistance is unavailable/)
      await expect(unbackfilled.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
        tokenIdentifier: unbackfilled.userId,
        studySessionId: unbackfilled.sessionId,
        expectedSessionRevision: unbackfilledStart.revision,
        expectedContentRevision: 1,
        expectedPlanRecordRevision: 1,
        expectedBlueprintRecordRevision: 1,
        response: 'Energy is conserved.',
        confidence: 4,
        idempotencyKey: `score-uncited-s2-${String(flagState)}`,
      })).rejects.toThrow(/Started session evidence is unavailable/)
    }

    // Part C: Missing generation lineage for an unmarked legacy web lesson MUST fail closed
    phaseGFlags.enabled = true
    const orphan = await seedPublicWebGraph({
      legacyUnmarked: true,
      sourcePolicy: 'folder_plus_web',
    })
    const orphanContentId = await publishLessonThroughRegisteredPipeline(orphan)
    await orphan.t.run(async (ctx) => {
      await ctx.db.patch(orphanContentId, {
        publicSourceSnapshotIds: undefined,
        publicSourceAuditStatus: undefined,
      })
      await ctx.db.delete(orphan.jobId)
    })
    expect(await orphan.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: orphan.sessionId,
    })).toBeNull()
    const orphanSession = (await orphan.t.run(ctx => ctx.db.get(orphan.sessionId)))!
    await expect(orphan.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: orphan.sessionId,
      expectedSessionRevision: orphanSession.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'start-orphan-legacy-web',
    })).rejects.toThrow(/evidence is unavailable/)
  })

  test('R1 #3: dispatch checkpoints refuse and write zero rate events when public source is withdrawn between input assembly and dispatch', async () => {
    phaseGFlags.enabled = true

    // 1. Blueprint provider dispatch checkpoint
    const bpGraph = await seedPublicWebGraph({ sourcePolicy: 'folder_plus_web' })
    const bpJobId = await bpGraph.t.run(async (ctx) => {
      const now = 1_800_000_022_000
      return await ctx.db.insert('learnJobs', {
        userId: bpGraph.userId,
        learningVoidId: bpGraph.voidId,
        blueprintRevisionId: bpGraph.blueprintRevisionId,
        type: 'blueprint_generation',
        status: 'running',
        revision: 2,
        idempotencyKey: 'bp-dispatch-checkpoint-test',
        inputDigest: `sha256:${'b'.repeat(64)}`,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        attempts: 0,
        leaseToken: 'bp-lease-1',
        leaseExpiresAt: now + 60_000,
        createdAt: now,
        updatedAt: now,
      })
    })
    await bpGraph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_022_500 })
    })
    await expect(bpGraph.t.mutation(internal.learnV2Blueprints.markBlueprintProviderDispatchStarted, {
      tokenIdentifier: bpGraph.userId,
      jobId: bpJobId,
      leaseToken: 'bp-lease-1',
      expectedRevision: 2,
      supportingSourceSnapshotIds: [bpGraph.snapshotId],
    })).rejects.toThrow(/accepted sources|unavailable/i)
    expect((await bpGraph.t.run(ctx => ctx.db.get(bpJobId)))?.checkpoint).not.toBe('provider_dispatch_started')

    // 2. Session content provider dispatch checkpoint
    const genGraph = await seedPublicWebGraph({ sourcePolicy: 'folder_plus_web' })
    const { leaseToken: genLease, runningRevision: genRev } = await leaseAndBeginJob(genGraph)
    const genInput = await genGraph.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: genGraph.userId,
      jobId: genGraph.jobId,
      leaseToken: genLease,
      expectedRevision: genRev,
    })
    expect(genInput.sources.length).toBe(1)
    await genGraph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [FETCHED_URL], reason: 'noarchive', now: 1_800_000_023_000 })
    })
    const genDispatchBlocked = await genGraph.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: genGraph.userId,
      jobId: genGraph.jobId,
      leaseToken: genLease,
      expectedRevision: genRev,
      dispatchProtocolVersion: 2,
    })
    expect(genDispatchBlocked).toEqual({ status: 'blocked', reason: 'evidence_unavailable' })
    const genJobAfter = await genGraph.t.run(ctx => ctx.db.get(genGraph.jobId))
    expect(genJobAfter?.status).toBe('blocked')
    expect(genJobAfter?.checkpoint).not.toBe('provider_dispatch_started')

    // 3. Verifier dispatch checkpoint
    const verifierGraph = await seedPublicWebGraph({ sourcePolicy: 'folder_plus_web' })
    const { leaseToken: verLease, runningRevision: verRev } = await leaseAndBeginJob(verifierGraph)
    const dispatchOk = await verifierGraph.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: verifierGraph.userId,
      jobId: verifierGraph.jobId,
      leaseToken: verLease,
      expectedRevision: verRev,
      dispatchProtocolVersion: 2,
    })
    expect(dispatchOk).toEqual({ status: 'ok' })
    await verifierGraph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_023_500 })
    })
    const verDispatchBlocked = await verifierGraph.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: verifierGraph.userId,
      jobId: verifierGraph.jobId,
      leaseToken: verLease,
      expectedRevision: verRev,
      dispatchProtocolVersion: 2,
    })
    expect(verDispatchBlocked).toEqual({ status: 'blocked', reason: 'evidence_unavailable' })
    const verJobAfter = await verifierGraph.t.run(ctx => ctx.db.get(verifierGraph.jobId))
    expect(verJobAfter?.status).toBe('blocked')
    expect(verJobAfter?.checkpoint).not.toBe('verifier_dispatch_started')

    // 4. Mastery scoring Io authorization & dispatch checkpoint (active AND post-rollback) -> zero rate events!
    for (const rollbackBeforeDispatch of [false, true] as const) {
      phaseGFlags.enabled = true
      const scoreGraph = await seedPublicWebGraph({ sourcePolicy: 'folder_plus_web' })
      const contentId = await publishLessonThroughRegisteredPipeline(scoreGraph)
      await scoreGraph.t.run(ctx => ctx.db.patch(contentId, { providerModel: 'test/mastery-model' }))
      const started = await startLesson(scoreGraph, `start-score-dispatch-${String(rollbackBeforeDispatch)}`)
      const begun = await scoreGraph.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
        tokenIdentifier: scoreGraph.userId,
        studySessionId: scoreGraph.sessionId,
        expectedSessionRevision: started.revision,
        expectedContentRevision: started.sessionContentRevision,
        expectedPlanRecordRevision: 1,
        expectedBlueprintRecordRevision: 1,
        response: 'Energy is conserved.',
        confidence: 4,
        idempotencyKey: `score-dispatch-cp-${String(rollbackBeforeDispatch)}`,
      })
      if (begun.kind !== 'acquired') throw new Error(`Expected acquired scoring lease, got ${begun.kind}`)
      const scoringInput = await scoreGraph.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
        tokenIdentifier: scoreGraph.userId,
        studySessionId: scoreGraph.sessionId,
        expectedSessionRevision: started.revision,
        expectedContentRevision: started.sessionContentRevision,
        expectedPlanRecordRevision: 1,
        expectedBlueprintRecordRevision: 1,
        response: 'Energy is conserved.',
        confidence: 4,
        idempotencyKey: `score-dispatch-cp-${String(rollbackBeforeDispatch)}`,
        scoringJobId: begun.jobId,
      })
      expect(scoringInput.kind).toBe('score')

      // Withdraw between input assembly and dispatch checkpoint
      await scoreGraph.t.run(async (ctx) => {
        await withdrawObservedPublicAccess(ctx, { urls: [FETCHED_URL], reason: 'robots_denied', now: 1_800_000_024_000 })
      })
      if (rollbackBeforeDispatch) {
        phaseGFlags.enabled = false
      }

      const ioAuth = await scoreGraph.t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
        tokenIdentifier: scoreGraph.userId,
        jobId: begun.jobId,
        leaseToken: begun.leaseToken,
        stage: 'provider_dispatch',
      })
      expect(ioAuth).toMatchObject({ kind: 'denied', code: 'evidence_unavailable', retryable: false })

      await expect(scoreGraph.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
        tokenIdentifier: scoreGraph.userId,
        jobId: begun.jobId,
        leaseToken: begun.leaseToken,
      })).rejects.toThrow(/Started session evidence is unavailable/)

      const jobAndRates = await scoreGraph.t.run(async (ctx) => {
        const job = await ctx.db.get(begun.jobId)
        const rateEvents = await ctx.db.query('learnMasteryScoringRateEvents')
          .withIndex('by_userId_and_createdAt', q => q.eq('userId', scoreGraph.userId))
          .collect()
        return { status: job?.status, checkpoint: job?.checkpoint, rateEventCount: rateEvents.length }
      })
      expect(jobAndRates).toEqual({
        status: 'leased',
        checkpoint: 'reserved',
        rateEventCount: 0,
      })
    }
  })

  test('R1 #4: missing or origin-only fetched privateLocator on unmarked redirected evidence fails closed, while complete non-redirected and redirected snapshots pass', async () => {
    phaseGFlags.enabled = true

    for (const variant of [
      { incompleteProvenance: 'missing_fetched_locator' as const, hasRedirectHops: true },
      { incompleteProvenance: 'missing_fetched_locator' as const, hasRedirectHops: false },
      { incompleteProvenance: 'origin_only_fetched_locator' as const, hasRedirectHops: false },
      { incompleteProvenance: 'origin_only_slash_fetched_locator' as const, hasRedirectHops: false },
    ]) {
      const { incompleteProvenance, hasRedirectHops } = variant
      const broken = await seedPublicWebGraph({
        legacyUnmarked: true,
        incompleteProvenance,
        hasRedirectHops,
        sourcePolicy: 'folder_plus_web',
      })
      const { leaseToken, runningRevision } = await leaseAndBeginJob(broken)
      await expect(broken.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: broken.userId,
        jobId: broken.jobId,
        leaseToken,
        expectedRevision: runningRevision,
      })).rejects.toThrow(/evidence_unavailable/)

      const commitRes = await broken.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: broken.userId,
        jobId: broken.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        candidateJson: JSON.stringify(makeCandidate(broken.snapshotId)),
        verifierDecisionsJson: makeVerifierDecisions(broken.snapshotId, broken.excerptId),
      })
      expect(commitRes.status).toBe('blocked')

      // Even if a pre-activation lesson was published before Phase G, start & 8-block delivery fail closed
      phaseGFlags.enabled = false
      const publishedBroken = await seedPublicWebGraph({
        legacyUnmarked: true,
        incompleteProvenance,
        hasRedirectHops,
        sourcePolicy: 'folder_plus_web',
      })
      const contentId = await publishLessonThroughRegisteredPipeline(publishedBroken)
      phaseGFlags.enabled = true
      const readySess = (await publishedBroken.t.run(ctx => ctx.db.get(publishedBroken.sessionId)))!
      await expect(publishedBroken.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: publishedBroken.sessionId,
        expectedSessionRevision: readySess.revision,
        expectedContentRevision: 1,
        idempotencyKey: `start-broken-${incompleteProvenance}-${String(hasRedirectHops)}`,
      })).rejects.toThrow(/evidence is unavailable/)
      expect(await publishedBroken.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: publishedBroken.sessionId,
      })).toBeNull()
      expect(contentId).toBeTruthy()
    }

    // Positive controls: complete non-redirected AND complete redirected permitted web snapshots still pass!
    phaseGFlags.enabled = true
    for (const pair of [
      { label: 'non-redirected', submittedUrl: FETCHED_URL, fetchedUrl: FETCHED_URL },
      { label: 'redirected', submittedUrl: SUBMITTED_URL, fetchedUrl: FETCHED_URL },
    ]) {
      const okGraph = await seedPublicWebGraph({
        submittedUrl: pair.submittedUrl,
        fetchedUrl: pair.fetchedUrl,
        sourcePolicy: 'folder_plus_web',
      })
      await publishLessonThroughRegisteredPipeline(okGraph)
      await startLesson(okGraph, `start-complete-${pair.label}`)
      const dto = await okGraph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: okGraph.sessionId,
      })
      expect(dto?.blocks.length).toBeGreaterThan(0)
    }
  })

  test('R1 #6: adaptive replayActivityPlan and recordMeaningfulActivityStarted fail closed on uncited manifest S2 withdrawal (active & post-rollback)', async () => {
    phaseGFlags.enabled = true
    const graph = await seedPublicWebGraph({
      includeSecondWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const contentId = await publishLessonThroughRegisteredPipeline(graph)
    const { threadId, claimId, supportId } = await graph.t.run(async (ctx) => {
      const now = 1_800_000_025_000
      const claim = (await ctx.db.query('sessionContentClaims')
        .withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', graph.userId).eq('sessionContentId', contentId))
        .first())!
      const support = (await ctx.db.query('learnClaimSupports')
        .withIndex('by_userId_and_sessionContentClaimId', q =>
          q.eq('userId', graph.userId).eq('sessionContentClaimId', claim._id))
        .first())!
      const tid = await ctx.db.insert('learningThreads', {
        userId: graph.userId,
        originalNeed: 'Learn conservation of energy.',
        intent: 'understand',
        availableTime: '25',
        authorityKind: 'v2_mission',
        learningVoidId: graph.voidId,
        sourceScope: { kind: 'folder', sourceId: String(graph.folderId) },
        evidenceState: 'ready',
        lifecycle: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      return { threadId: tid, claimId: claim._id, supportId: support._id }
    })

    // Commit a genuine cited_explanation adaptive plan via the registered pipeline
    const committed = await graph.owner.mutation(internal.learnAdaptiveActivities.commitActivityPlan, {
      threadId,
      expectedRevision: 1,
      idempotencyKey: 'adaptive-replay-s2-commit-1',
      boundaryOrdinal: 1,
      planRevision: 1,
      activityId: 'adaptive-replay-s2-1',
      activityClass: 'factual',
      intent: 'understand',
      objectiveId: graph.objectiveId,
      purpose: 'Explain conservation of energy.',
      reasonCode: 'accepted_evidence_explanation',
      primitiveSequence: [{
        type: 'cited_explanation',
        action: 'continue',
        props: {
          heading: 'Conservation of Energy',
          explanation: 'Protected explanation prose from lesson.',
          sourceRefs: [String(graph.snapshotId)],
        },
      }],
      requiredAction: { kind: 'continue', label: 'Continue' },
      evaluationContract: {
        version: 'learn-adaptive.evaluation.v1',
        kind: 'acknowledgement',
        responseFormat: 'none',
        passingScorePercent: null,
      },
      accessibilityMetadata: {
        heading: 'Conservation of Energy',
        instructions: 'Read and continue.',
        focusTargetTestId: 'learn-primitive-cited-explanation',
        liveRegionMode: 'polite',
      },
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      sessionContentId: contentId,
      evidenceReferences: [{
        claimId,
        supportId,
        sourceSnapshotId: graph.snapshotId,
      }],
      decisionInputs: {
        routerVersion: 'learn-adaptive.router.v1',
        availableTime: '25',
        sourceState: 'ready',
        priorActivityId: null,
        priorAttemptId: null,
        priorOutcome: null,
        assistance: 'none',
        confidence: null,
      },
    })
    expect(committed.kind).toBe('ok')
    if (committed.kind !== 'ok') throw new Error('Expected committed adaptive plan')
    const activityDocId = committed.value.activityDocumentId as Id<'learningThreadActivities'>

    // Start the study session (transitions adaptive activity to started & writes activity_started event)
    await startLesson(graph, 'start-adaptive-uncited-s2')

    // Positive control before withdrawal: replay succeeds
    const liveReplay = await graph.owner.query(internal.learnAdaptiveActivities.replayActivityPlan, {
      activityId: 'adaptive-replay-s2-1',
    })
    expect(liveReplay.ok).toBe(true)

    // Withdraw uncited S2
    await graph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL], reason: 'robots_denied', now: 1_800_000_026_000 })
    })

    // Both active Phase G AND post-rollback must block replayActivityPlan and recordMeaningfulActivityStarted
    for (const flagState of [true, false] as const) {
      phaseGFlags.enabled = flagState
      const blockedReplay = await graph.owner.query(internal.learnAdaptiveActivities.replayActivityPlan, {
        activityId: 'adaptive-replay-s2-1',
      })
      expect(blockedReplay).toEqual({ ok: false, reason: 'evidence_unavailable' })
      expect(JSON.stringify(blockedReplay)).not.toContain('Protected explanation prose')

      await expect(graph.owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, {
        studySessionId: graph.sessionId,
        expectedContentRevision: 1,
      })).rejects.toThrow(/Adaptive activity is not ready/)
    }

    const meaningfulEvents = await graph.t.run(async (ctx) => {
      const events = await ctx.db.query('learnActivityEvents')
        .withIndex('by_userId_and_threadId_and_occurredAt', q =>
          q.eq('userId', graph.userId).eq('threadId', threadId))
        .collect()
      return events.filter(event => event.activityId === activityDocId && event.eventType === 'meaningful_activity_started')
    })
    expect(meaningfulEvents).toHaveLength(0)
  })

  test('R1 #8: same-key startStudySession and treatment startStudySessionInTx replay refuse withdrawn lessons after rollback while folder_only replay stays exact +0 reads', async () => {
    // 1. Legacy startStudySession replay after rollback (with stored manifest)
    phaseGFlags.enabled = true
    const legacyReplay = await seedPublicWebGraph({ sourcePolicy: 'folder_plus_web' })
    await publishLessonThroughRegisteredPipeline(legacyReplay)
    const readySession = (await legacyReplay.t.run(ctx => ctx.db.get(legacyReplay.sessionId)))!
    const firstStart = await legacyReplay.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: legacyReplay.sessionId,
      expectedSessionRevision: readySession.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'replay-rollback-legacy-1',
    })
    expect(firstStart.status).toBe('in_progress')
    expect('checkPublicSourcesOnReplay' in (firstStart as Record<string, unknown>)).toBe(false)

    // Withdraw & roll back Phase G to false
    await legacyReplay.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_027_000 })
    })
    phaseGFlags.enabled = false

    await expect(legacyReplay.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: legacyReplay.sessionId,
      expectedSessionRevision: readySession.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'replay-rollback-legacy-1',
    })).rejects.toThrow(/Study session is not ready/)

    // 2. Treatment startStudySessionInTx replay after rollback
    phaseGFlags.enabled = true
    const treatmentReplay = await seedPublicWebGraph({ sourcePolicy: 'folder_plus_web' })
    const treatmentContentId = await publishLessonThroughRegisteredPipeline(treatmentReplay)
    const treatmentReadySession = (await treatmentReplay.t.run(ctx => ctx.db.get(treatmentReplay.sessionId)))!
    const teachingExecutionRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'test.epoch.v1',
      digest: `sha256:${'9'.repeat(64)}`,
    }
    const treatmentGuard = {
      resolveContinue: () => ({ allowed: true as const, patch: { teachingExecutionRef } }),
      hasPilotScope: () => false,
    }
    const txFirst = await treatmentReplay.t.run(async (ctx) => {
      return await startStudySessionInTx(
        ctx,
        {
          studySessionId: treatmentReplay.sessionId,
          expectedSessionRevision: treatmentReadySession.revision,
          expectedContentRevision: 1,
          idempotencyKey: 'replay-rollback-treatment-1',
        },
        treatmentReplay.userId,
        treatmentGuard,
      )
    })
    expect(txFirst).toEqual({
      status: 'in_progress',
      sessionContentId: treatmentContentId,
      sessionContentRevision: 1,
    })

    // Withdraw & roll back Phase G to false -> treatment replay MUST return null!
    await treatmentReplay.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [FETCHED_URL], reason: 'noarchive', now: 1_800_000_028_000 })
    })
    phaseGFlags.enabled = false
    const txReplayed = await treatmentReplay.t.run(async (ctx) => {
      return await startStudySessionInTx(
        ctx,
        {
          studySessionId: treatmentReplay.sessionId,
          expectedSessionRevision: treatmentReadySession.revision,
          expectedContentRevision: 1,
          idempotencyKey: 'replay-rollback-treatment-1',
        },
        treatmentReplay.userId,
        treatmentGuard,
      )
    })
    expect(txReplayed).toBeNull()

    // 3. folder_only start replay keeps exact +0 extra reads even when phaseGSharedPublicSources has rows
    const measureFolderReplay = async (seedShared: boolean) => {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const folder = await seedFolderOnlyGraph(t)
      if (seedShared) {
        await t.run(async (ctx) => {
          await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL, FETCHED_URL], reason: 'robots_denied', now: 1_800_000_029_000 })
        })
      }
      await t.withIdentity(OWNER).mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: folder.sessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'folder-replay-parity-key',
      })
      return await t.withIdentity(OWNER).mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: folder.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'folder-replay-parity-key',
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        return {
          status: res.status,
          ranges: metrics.databaseQueries.used,
          documents: metrics.documentsRead.used,
          bytes: metrics.bytesRead.used,
          writes: metrics.documentsWritten.used,
        }
      })
    }
    const replayBaseline = await measureFolderReplay(false)
    const replayWithShared = await measureFolderReplay(true)
    expect(replayBaseline.status).toBe('in_progress')
    expect(replayWithShared).toEqual(replayBaseline)
  })

  test('R2a #1: unmarked legacy V1 lessons (no candidateDigest, no sourcePolicy) require positive folder_only proof, migrate via bounded idempotent backfill, enforce >16 overflow gate, and stay suppressed after rollback', async () => {
    // 1. Off-mode backfill fails closed with exact 0 reads, 0 writes, 0 scheduled jobs
    phaseGFlags.enabled = false
    const offT = convexTest({ schema, modules, transactionLimits: true })
    const offBackfill = await offT.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
      const metrics = await ctx.meta.getTransactionMetrics()
      const scheduled = await ctx.db.system.query('_scheduled_functions').collect()
      return {
        result,
        ranges: metrics.databaseQueries.used,
        docs: metrics.documentsRead.used,
        writes: metrics.documentsWritten.used,
        scheduled: scheduled.length,
      }
    })
    expect(offBackfill).toEqual({
      result: { ok: false, enabled: false, reason: 'phase_g_disabled' },
      ranges: 0,
      docs: 0,
      writes: 0,
      scheduled: 0,
    })

    // 2. Unmarked legacy V1 lesson with NEITHER candidateDigest NOR blueprint.sourcePolicy (+ uncited S2)
    const v1Web = await seedPublicWebGraph({
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
    })
    const v1ContentId = await publishLessonThroughRegisteredPipeline(v1Web)
    await v1Web.t.run(async (ctx) => {
      await ctx.db.patch(v1ContentId, {
        candidateDigest: undefined,
        contentVersion: undefined,
        providerModel: 'test/mastery-model',
      })
      await ctx.db.patch(v1Web.blueprintRevisionId, { sourcePolicy: undefined })
    })
    const v1Start = await startLesson(v1Web, 'start-v1-unmarked-pre-activation')
    const v1Drawer = await attachEvidenceDrawerActivity(v1Web, v1ContentId, { activityId: 'v1-drawer-1' })
    const v1OppId = await seedAssessmentOpportunityForSession(v1Web, v1ContentId)

    // Also seed a pure folder_only unmarked V1 lesson (no candidateDigest, no sourcePolicy) with retained succeeded generation lineage in the SAME runtime
    const v1Folder = await seedFolderOnlyGraph(v1Web.t)
    await v1Web.t.run(async (ctx) => {
      await ctx.db.patch(v1Folder.sessionContentId, {
        candidateDigest: undefined,
        contentVersion: undefined,
      })
      await ctx.db.patch(v1Folder.blueprintRevisionId, { sourcePolicy: undefined })
      await ctx.db.patch(v1Folder.jobId, { status: 'succeeded' })
    })

    // Enable Phase G -> run bounded idempotent backfill
    phaseGFlags.enabled = true
    const migrated = await v1Web.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
      batchSize: 2,
    })
    expect(migrated).toMatchObject({ ok: true, enabled: true })
    await v1Web.t.finishAllScheduledFunctions(vi.runAllTimers)

    // Verify web V1 lesson persisted complete [S1, S2] manifest AND start receipt is web_tracked
    const v1ContentAfter = await v1Web.t.run(ctx => ctx.db.get(v1ContentId))
    expect(v1ContentAfter?.publicSourceAuditStatus).toBe('web_tracked')
    expect(v1ContentAfter?.publicSourceSnapshotIds).toEqual(
      [v1Web.snapshotId, v1Web.secondSnapshotId!].sort((a, b) => String(a).localeCompare(String(b))),
    )
    const v1ReceiptAfter = await v1Web.t.run(async ctx =>
      await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', v1Web.userId).eq('idempotencyKey', 'start-v1-unmarked-pre-activation'))
        .unique(),
    )
    expect(v1ReceiptAfter?.publicSourceAuditStatus).toBe('web_tracked')
    // Pure folder V1 lesson got positive folder_only proof without web manifest
    const v1FolderAfter = await v1Web.t.run(ctx => ctx.db.get(v1Folder.sessionContentId))
    expect(v1FolderAfter?.publicSourceAuditStatus).toBe('folder_only')
    expect(v1FolderAfter?.publicSourceSnapshotIds).toBeUndefined()

    // Re-running backfill is 100% idempotent
    const idempotentRun = await v1Web.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    expect(idempotentRun).toMatchObject({ ok: true, enabled: true, processed: 0, hasMore: false })

    // Withdraw uncited S2 AND S1, then roll back Phase G (true -> false)
    await v1Web.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL, SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_030_000 })
    })
    phaseGFlags.enabled = false

    // ALL surfaces for unmarked V1 web lesson MUST stay suppressed post-rollback!
    expect(await v1Web.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: v1Web.sessionId })).toBeNull()
    expect(await v1Web.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: v1Web.sessionId,
      idempotencyKey: 'v1-delivery-rollback',
    })).toMatchObject({ value: null })
    expect(await v1Web.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: v1Drawer.threadId,
      activityId: v1Drawer.activityKey,
    })).toMatchObject({ eligibility: 'blocked', integrityState: 'unavailable', claims: [] })
    expect(await v1Web.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
      status: 'blocked',
      reason: 'content_evidence_unavailable',
    })
    const v1Mission = await v1Web.owner.query(api.learnV2Journey.getMission, { learningVoidId: v1Web.voidId })
    expect(v1Mission?.sources.counts.accepted).toBe(0)
    await expect(v1Web.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: v1Web.sessionId,
      expectedSessionRevision: v1Start.revision,
      kind: 'substantive_hint',
    })).rejects.toThrow(/Requested assistance is unavailable/)
    const v1Assessment = await v1Web.t.run(async (ctx) => {
      const disclosure = await resolveAssessmentDisclosureContextForOwner(ctx, v1Web.userId, v1OppId)
      let scoringRejected = false
      try {
        await readLearnAssessmentScoringInput(ctx, v1Web.userId, (await ctx.db.get(v1OppId))!, 'acceptance', 'Energy is conserved.')
      }
      catch {
        scoringRejected = true
      }
      return { evidenceAvailable: disclosure?.evidenceAvailable ?? false, scoringRejected }
    })
    expect(v1Assessment).toEqual({ evidenceAvailable: false, scoringRejected: true })
    await expect(v1Web.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: v1Web.userId,
      studySessionId: v1Web.sessionId,
      expectedSessionRevision: v1Start.revision,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'Energy is conserved.',
      confidence: 4,
      idempotencyKey: 'v1-score-rollback',
    })).rejects.toThrow(/Started session evidence is unavailable/)
    await expect(v1Web.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: v1Web.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'start-v1-unmarked-pre-activation',
    })).rejects.toThrow(/Study session is not ready/)

    // Meanwhile, pure folder_only V1 lesson remains 100% readable after rollback!
    const folderDto = await v1Web.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: v1Folder.sessionId,
    })
    expect(folderDto?.blocks.length).toBeGreaterThan(0)

    // 3. Enabled-mode readiness gate: >16 unmarked published sessionContent rows fail closed until backfill drains
    phaseGFlags.enabled = false
    const overflow = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
    const targetContentId = await publishLessonThroughRegisteredPipeline(overflow)
    await overflow.t.run(async (ctx) => {
      const now = 1_800_000_031_000
      const otherSessionId = await ctx.db.insert('studySessions', {
        userId: overflow.userId,
        studyPlanRevisionId: overflow.planRevisionId,
        primaryObjectiveId: overflow.objectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: now + 60_000,
        timezone: 'America/Toronto',
      })
      for (let i = 0; i < 17; i++) {
        await ctx.db.insert('sessionContent', {
          userId: overflow.userId,
          studySessionId: otherSessionId,
          studyPlanRevisionId: overflow.planRevisionId,
          blueprintRevisionId: overflow.blueprintRevisionId,
          objectiveId: overflow.objectiveId,
          revision: 100 + i,
          status: 'published',
          createdAt: now,
          publishedAt: now,
        })
      }
    })
    phaseGFlags.enabled = true
    expect(await overflow.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: overflow.sessionId,
    })).toBeNull()
    expect(await overflow.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: overflow.sessionId,
      idempotencyKey: 'overflow-delivery-blocked',
    })).toMatchObject({ value: null })
    const overflowSession = (await overflow.t.run(ctx => ctx.db.get(overflow.sessionId)))!
    await expect(overflow.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: overflow.sessionId,
      expectedSessionRevision: overflowSession.revision,
      expectedContentRevision: 1,
      idempotencyKey: 'overflow-start-blocked',
    })).rejects.toThrow(/backfill is required/i)

    // Drain via bounded backfill -> now reads & start succeed!
    const drainStart = await overflow.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
      batchSize: 10,
    })
    expect(drainStart).toMatchObject({ ok: true, enabled: true, hasMore: true, continuationScheduled: true })
    await overflow.t.finishAllScheduledFunctions(vi.runAllTimers)
    const drainedContent = await overflow.t.run(ctx => ctx.db.get(targetContentId))
    expect(drainedContent?.publicSourceSnapshotIds).toEqual([overflow.snapshotId])
    expect((await overflow.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: overflow.sessionId,
    }))?.blocks.length).toBeGreaterThan(0)
  })

  test('R2a #2 & R2b #1: off-mode ordinary web paths preserve exact +0 reads/writes/bytes with populated phaseGSharedPublicSources and emit zero extra receipt/response fields', async () => {
    phaseGFlags.enabled = false

    const measureOrdinaryOffModeWeb = async (seedUnrelatedSharedSources: boolean) => {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const graph = await seedPublicWebGraph({
        runtime: t,
        legacyUnmarked: true,
        sourcePolicy: 'folder_plus_web',
      })
      if (seedUnrelatedSharedSources) {
        await t.run(async (ctx) => {
          await withdrawObservedPublicAccess(ctx, {
            urls: ['https://unrelated-other-owner.example.org/doc-1', 'https://unrelated-other-owner.example.org/doc-2'],
            reason: 'robots_denied',
            now: 1_800_000_032_000,
          })
        })
      }

      const { leaseToken, runningRevision } = await leaseAndBeginJob(graph)
      const genInputMetrics = await t.query(async (ctx) => {
        const res = await ctx.runQuery(internal.learnV2SessionContent.getSessionContentGenerationInput, {
          tokenIdentifier: graph.userId,
          jobId: graph.jobId,
          leaseToken,
          expectedRevision: runningRevision,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          hasPublicWebSourcesField: 'hasPublicWebSources' in res,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
        }
      })

      const commitRes = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: graph.userId,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        candidateJson: JSON.stringify(makeCandidate(graph.snapshotId)),
        verifierDecisionsJson: makeVerifierDecisions(graph.snapshotId, graph.excerptId),
      })
      if (commitRes.status !== 'ready') throw new Error(`Expected ready, got ${commitRes.status}`)
      const contentId = commitRes.sessionContentId
      const drawer = await attachEvidenceDrawerActivity(graph, contentId, { activityId: 'off-web-drawer-1' })

      const missionMetrics = await t.withIdentity(OWNER).query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Journey.getMission, { learningVoidId: graph.voidId })
        const m = await ctx.meta.getTransactionMetrics()
        return { accepted: res?.sources.counts.accepted ?? 0, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const readMetrics = await t.withIdentity(OWNER).query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })
        const m = await ctx.meta.getTransactionMetrics()
        return { hasContent: res !== null, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })
      const startMetrics = await t.withIdentity(OWNER).mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: graph.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'off-web-start-key',
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { status: res.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
      })
      const replayMetrics = await t.withIdentity(OWNER).mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: graph.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'off-web-start-key',
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { status: res.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
      })
      const drawerMetrics = await t.withIdentity(OWNER).query(async (ctx) => {
        const res = await ctx.runQuery(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
          threadId: drawer.threadId,
          activityId: drawer.activityKey,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { eligibility: res?.eligibility ?? null, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used }
      })

      const storedAfterStart = await t.run(async (ctx) => {
        const content = await ctx.db.get(contentId)
        const receipt = await ctx.db.query('learnPlanCommandReceipts')
          .withIndex('by_userId_and_idempotencyKey', q =>
            q.eq('userId', graph.userId).eq('idempotencyKey', 'off-web-start-key'))
          .unique()
        return {
          publicSourceSnapshotIds: content?.publicSourceSnapshotIds,
          publicSourceAuditStatus: content?.publicSourceAuditStatus,
          receiptAuditStatus: receipt?.publicSourceAuditStatus,
          receiptHasReplayFlag: receipt?.response.includes('checkPublicSourcesOnReplay') ?? false,
        }
      })

      return { genInputMetrics, missionMetrics, readMetrics, startMetrics, replayMetrics, drawerMetrics, storedAfterStart }
    }

    const baseline = await measureOrdinaryOffModeWeb(false)
    const withSharedRows = await measureOrdinaryOffModeWeb(true)
    expect(baseline.genInputMetrics.hasPublicWebSourcesField).toBe(false)
    expect(baseline.storedAfterStart).toEqual({
      publicSourceSnapshotIds: undefined,
      publicSourceAuditStatus: undefined,
      receiptAuditStatus: undefined,
      receiptHasReplayFlag: false,
    })
    expect(withSharedRows).toEqual(baseline)
  })

  test('R2a #3 & R2b #2: folder_only and ordinary off-mode dispatch, scoring authorization, Evidence Drawer, and treatment replay preserve exact base read counts', async () => {
    phaseGFlags.enabled = false
    const t = convexTest({ schema, modules, transactionLimits: true })
    const folder = await seedFolderOnlyGraph(t)
    await t.run(async (ctx) => {
      // Seed unrelated shared rows + generated candidateDigest on folder_only content
      await withdrawObservedPublicAccess(ctx, {
        urls: [SUBMITTED_URL, FETCHED_URL, SECOND_URL],
        reason: 'robots_denied',
        now: 1_800_000_033_000,
      })
      await ctx.db.patch(folder.snapshotId, { rightsStatus: 'permitted' })
      await ctx.db.patch(folder.excerptId, { rightsStatus: 'permitted' })
      await ctx.db.patch(folder.sessionContentId, {
        candidateDigest: `sha256:${'c'.repeat(64)}`,
        providerModel: 'test/mastery-model',
      })
    })
    const commitFolderActivity = async (
      runtime: typeof t,
      folderGraph: typeof folder,
      activityId: string,
    ) => {
      const setup = await runtime.run(async (ctx) => {
        const now = 1_800_000_033_100
        const claim = (await ctx.db.query('sessionContentClaims')
          .withIndex('by_userId_and_sessionContentId_and_order', q =>
            q.eq('userId', folderGraph.userId).eq('sessionContentId', folderGraph.sessionContentId))
          .first())!
        const support = (await ctx.db.query('learnClaimSupports')
          .withIndex('by_userId_and_sessionContentClaimId', q =>
            q.eq('userId', folderGraph.userId).eq('sessionContentClaimId', claim._id))
          .first())!
        const threadId = await ctx.db.insert('learningThreads', {
          userId: folderGraph.userId,
          originalNeed: 'Review folder notes.',
          intent: 'understand',
          availableTime: '25',
          authorityKind: 'v2_mission',
          learningVoidId: folderGraph.voidId,
          sourceScope: { kind: 'folder', sourceId: String(folderGraph.folderId) },
          evidenceState: 'ready',
          lifecycle: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
        return { threadId, claimId: claim._id, supportId: support._id }
      })
      const committed = await runtime.withIdentity(OWNER).mutation(internal.learnAdaptiveActivities.commitActivityPlan, {
        threadId: setup.threadId,
        expectedRevision: 1,
        idempotencyKey: `commit-${activityId}`,
        boundaryOrdinal: 1,
        planRevision: 1,
        activityId,
        activityClass: 'factual',
        intent: 'understand',
        objectiveId: folderGraph.objectiveId,
        purpose: 'Explain folder thermodynamics.',
        reasonCode: 'accepted_evidence_explanation',
        primitiveSequence: [{
          type: 'cited_explanation',
          action: 'continue',
          props: {
            heading: 'Local Notes',
            explanation: 'Energy is conserved in local notes.',
            sourceRefs: [String(folderGraph.snapshotId)],
          },
        }],
        requiredAction: { kind: 'continue', label: 'Continue' },
        evaluationContract: {
          version: 'learn-adaptive.evaluation.v1',
          kind: 'acknowledgement',
          responseFormat: 'none',
          passingScorePercent: null,
        },
        accessibilityMetadata: {
          heading: 'Local Notes',
          instructions: 'Read and continue.',
          focusTargetTestId: 'learn-primitive-cited-explanation',
          liveRegionMode: 'polite',
        },
        learningVoidId: folderGraph.voidId,
        blueprintRevisionId: folderGraph.blueprintRevisionId,
        sessionContentId: folderGraph.sessionContentId,
        evidenceReferences: [{
          claimId: setup.claimId,
          supportId: setup.supportId,
          sourceSnapshotId: folderGraph.snapshotId,
        }],
        decisionInputs: {
          routerVersion: 'learn-adaptive.router.v1',
          availableTime: '25',
          sourceState: 'ready',
          priorActivityId: null,
          priorAttemptId: null,
          priorOutcome: null,
          assistance: 'none',
          confidence: null,
        },
      })
      if (committed.kind !== 'ok') throw new Error(`Expected committed folder activity, got ${committed.kind}`)
      return { threadId: setup.threadId, activityKey: activityId }
    }

    const drawer = await commitFolderActivity(t, folder, 'folder-generated-drawer-1')

    // 1. Generated folder_only Evidence Drawer & activity replay (must NOT read blueprint!)
    const drawerCost = await t.withIdentity(OWNER).query(async (ctx) => {
      const res = await ctx.runQuery(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: drawer.threadId,
        activityId: drawer.activityKey,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { eligibility: res?.eligibility ?? null, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(drawerCost).toEqual({ eligibility: 'eligible', ranges: 15, docs: 13 })

    const activityReplayCost = await t.withIdentity(OWNER).query(async (ctx) => {
      const res = await ctx.runQuery(internal.learnAdaptiveActivities.replayActivityPlan, {
        activityId: drawer.activityKey,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { ok: res.ok, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(activityReplayCost).toEqual({ ok: true, ranges: 11, docs: 10 })

    // Compare against a fresh runtime with NO shared rows -> exact +0!
    const tClean = convexTest({ schema, modules, transactionLimits: true })
    const folderClean = await seedFolderOnlyGraph(tClean)
    await tClean.run(async (ctx) => {
      await ctx.db.patch(folderClean.snapshotId, { rightsStatus: 'permitted' })
      await ctx.db.patch(folderClean.excerptId, { rightsStatus: 'permitted' })
      await ctx.db.patch(folderClean.sessionContentId, {
        candidateDigest: `sha256:${'c'.repeat(64)}`,
        providerModel: 'test/mastery-model',
      })
    })
    const drawerClean = await commitFolderActivity(tClean, folderClean, 'folder-generated-drawer-1')
    const cleanDrawerCost = await tClean.withIdentity(OWNER).query(async (ctx) => {
      const res = await ctx.runQuery(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
        threadId: drawerClean.threadId,
        activityId: drawerClean.activityKey,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { eligibility: res?.eligibility ?? null, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    const cleanActivityReplayCost = await tClean.withIdentity(OWNER).query(async (ctx) => {
      const res = await ctx.runQuery(internal.learnAdaptiveActivities.replayActivityPlan, {
        activityId: drawerClean.activityKey,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { ok: res.ok, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(drawerCost).toEqual(cleanDrawerCost)
    expect(activityReplayCost).toEqual(cleanActivityReplayCost)

    // 2. folder_only authorizeMasteryScoringIo -> EXACT 1 range / 1 doc!
    const scoringJobId = await t.run(async (ctx) => {
      const now = 1_800_000_033_500
      return await ctx.db.insert('learnJobs', {
        userId: folder.userId,
        learningVoidId: folder.voidId,
        blueprintRevisionId: folder.blueprintRevisionId,
        studyPlanRevisionId: folder.planRevisionId,
        studySessionId: folder.sessionId,
        type: 'mastery_scoring',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'folder-score-auth-parity',
        leaseToken: 'folder-score-lease',
        leaseExpiresAt: now + 60_000,
        createdAt: now,
        updatedAt: now,
      })
    })
    const scoreAuthCost = await t.mutation(async (ctx) => {
      const res = await ctx.runMutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
        tokenIdentifier: folder.userId,
        jobId: scoringJobId,
        leaseToken: 'folder-score-lease',
        stage: 'provider_dispatch',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { kind: res.kind, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(scoreAuthCost).toEqual({ kind: 'allowed', ranges: 1, docs: 1 })

    // 3. folder_only markBlueprintProviderDispatchStarted -> EXACT 2 ranges / 2 docs!
    const bpJobId = await t.run(async (ctx) => {
      const now = 1_800_000_033_600
      return await ctx.db.insert('learnJobs', {
        userId: folder.userId,
        learningVoidId: folder.voidId,
        blueprintRevisionId: folder.blueprintRevisionId,
        type: 'blueprint_generation',
        status: 'running',
        revision: 2,
        idempotencyKey: 'folder-bp-dispatch-parity',
        inputDigest: `sha256:${'d'.repeat(64)}`,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        attempts: 0,
        leaseToken: 'folder-bp-lease',
        leaseExpiresAt: now + 60_000,
        createdAt: now,
        updatedAt: now,
      })
    })
    const bpDispatchCost = await t.mutation(async (ctx) => {
      const res = await ctx.runMutation(internal.learnV2Blueprints.markBlueprintProviderDispatchStarted, {
        tokenIdentifier: folder.userId,
        jobId: bpJobId,
        leaseToken: 'folder-bp-lease',
        expectedRevision: 2,
        supportingSourceSnapshotIds: [folder.snapshotId],
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { status: res.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(bpDispatchCost).toEqual({ status: 'running', ranges: 2, docs: 2 })

    // 4. folder_only markSessionContentDispatchStarted & markSessionContentVerifierDispatchStarted -> EXACT 1 range / 2 docs each!
    const genJobId = await t.run(async (ctx) => {
      const now = 1_800_000_033_700
      return await ctx.db.insert('learnJobs', {
        userId: folder.userId,
        learningVoidId: folder.voidId,
        blueprintRevisionId: folder.blueprintRevisionId,
        studyPlanRevisionId: folder.planRevisionId,
        studySessionId: folder.sessionId,
        type: 'session_content_generation',
        status: 'running',
        revision: 2,
        idempotencyKey: 'folder-content-dispatch-parity',
        inputDigest: `sha256:${'e'.repeat(64)}`,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        expectedSessionRevision: 1,
        attempts: 0,
        dispatchSupportingSourceSnapshotIds: [folder.snapshotId],
        leaseToken: 'folder-gen-lease',
        leaseExpiresAt: now + 60_000,
        createdAt: now,
        updatedAt: now,
      })
    })
    const genDispatchCost = await t.mutation(async (ctx) => {
      const res = await ctx.runMutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        tokenIdentifier: folder.userId,
        jobId: genJobId,
        leaseToken: 'folder-gen-lease',
        expectedRevision: 2,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { status: res.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(genDispatchCost).toEqual({ status: 'ok', ranges: 1, docs: 2 })

    const verDispatchCost = await t.mutation(async (ctx) => {
      const res = await ctx.runMutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
        tokenIdentifier: folder.userId,
        jobId: genJobId,
        leaseToken: 'folder-gen-lease',
        expectedRevision: 2,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { status: res.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(verDispatchCost).toEqual({ status: 'ok', ranges: 1, docs: 2 })

    // 5. folder_only startStudySessionInTx same-key replay -> EXACT 3 ranges / 3 docs!
    const teachingExecutionRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'test.epoch.v1',
      digest: `sha256:${'8'.repeat(64)}`,
    }
    const treatmentGuard = {
      resolveContinue: () => ({ allowed: true as const, patch: { teachingExecutionRef } }),
      hasPilotScope: () => false,
    }
    await t.run(async (ctx) => {
      await startStudySessionInTx(
        ctx,
        {
          studySessionId: folder.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'folder-tx-replay-parity',
        },
        folder.userId,
        treatmentGuard,
      )
    })
    const txReplayCost = await t.mutation(async (ctx) => {
      const res = await startStudySessionInTx(
        ctx,
        {
          studySessionId: folder.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'folder-tx-replay-parity',
        },
        folder.userId,
        treatmentGuard,
      )
      const m = await ctx.meta.getTransactionMetrics()
      return { status: res?.status ?? null, ranges: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(txReplayCost).toEqual({ status: 'in_progress', ranges: 3, docs: 3 })
  })

  test('R2b #3: exact non-redirected homepage HTTPS URL passes end-to-end while origin-only redirected or contradicting locators fail closed', async () => {
    phaseGFlags.enabled = true

    // Positive controls: exact root homepage URL with or without trailing slash (non-redirected)
    for (const pair of [
      { label: 'exact-root-slash-marked', submittedUrl: 'https://homepage.example.org/', fetchedUrl: 'https://homepage.example.org/', legacyUnmarked: false },
      { label: 'exact-root-noslash-unmarked', submittedUrl: 'https://homepage-unmarked.example.org', fetchedUrl: 'https://homepage-unmarked.example.org/', legacyUnmarked: true },
    ]) {
      const rootGraph = await seedPublicWebGraph({
        submittedUrl: pair.submittedUrl,
        fetchedUrl: pair.fetchedUrl,
        legacyUnmarked: pair.legacyUnmarked,
        sourcePolicy: 'folder_plus_web',
      })
      await publishLessonThroughRegisteredPipeline(rootGraph)
      await startLesson(rootGraph, `start-${pair.label}`)
      const dto = await rootGraph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: rootGraph.sessionId,
      })
      expect(dto?.blocks.length).toBeGreaterThan(0)

      // Withdrawing the exact homepage URL immediately suppresses the lesson
      await rootGraph.t.run(async (ctx) => {
        await withdrawObservedPublicAccess(ctx, { urls: [pair.submittedUrl], reason: 'robots_denied', now: 1_800_000_034_000 })
      })
      expect(await rootGraph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: rootGraph.sessionId,
      })).toBeNull()
    }

    // Negative controls: origin-only fetched locator contradicting submitted URL OR carrying hasRedirectHops: true MUST fail closed
    for (const bad of [
      { label: 'non-root-submitted-origin-fetched', submittedUrl: 'https://badroot.example.org/docs/ch1', fetchedUrl: 'https://badroot.example.org/', hasRedirectHops: false },
      { label: 'query-root-submitted-origin-fetched', submittedUrl: 'https://badroot.example.org/?article=42', fetchedUrl: 'https://badroot.example.org/', hasRedirectHops: false },
      { label: 'root-with-redirect-hops', submittedUrl: 'https://badroot.example.org/', fetchedUrl: 'https://badroot.example.org/', hasRedirectHops: true },
      { label: 'cross-origin-root-redirect', submittedUrl: 'https://origin-a.example.org/', fetchedUrl: 'https://origin-b.example.org/', hasRedirectHops: false },
    ]) {
      const badGraph = await seedPublicWebGraph({
        submittedUrl: bad.submittedUrl,
        fetchedUrl: bad.fetchedUrl,
        legacyUnmarked: true,
        hasRedirectHops: bad.hasRedirectHops,
        sourcePolicy: 'folder_plus_web',
      })
      const { leaseToken, runningRevision } = await leaseAndBeginJob(badGraph)
      await expect(badGraph.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: badGraph.userId,
        jobId: badGraph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
      })).rejects.toThrow(/evidence_unavailable/)
    }
  })

  test('R2b #4: pre-upgrade base-written startStudySession and treatment startStudySessionInTx receipts refuse same-key replay after backfill and Phase G rollback without altering off-mode receipt bytes', async () => {
    // 1. Pre-upgrade legacy startStudySession receipt written in off-mode
    phaseGFlags.enabled = false
    const legacy = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
    await publishLessonThroughRegisteredPipeline(legacy)
    const firstStart = await startLesson(legacy, 'pre-upgrade-base-receipt-key')
    const baseReceiptBefore = await legacy.t.run(async ctx =>
      await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', legacy.userId).eq('idempotencyKey', 'pre-upgrade-base-receipt-key'))
        .unique(),
    )
    expect(baseReceiptBefore?.publicSourceAuditStatus).toBeUndefined()
    expect(baseReceiptBefore?.response).toBe(JSON.stringify({
      status: 'in_progress',
      sessionContentId: firstStart.sessionContentId,
      sessionContentRevision: 1,
    }))

    // 2. Pre-upgrade treatment startStudySessionInTx receipt written in off-mode
    const treatment = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
    const treatmentContentId = await publishLessonThroughRegisteredPipeline(treatment)
    const teachingExecutionRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'test.epoch.v1',
      digest: `sha256:${'7'.repeat(64)}`,
    }
    const treatmentGuard = {
      resolveContinue: () => ({ allowed: true as const, patch: { teachingExecutionRef } }),
      hasPilotScope: () => false,
    }
    const txReadySession = (await treatment.t.run(ctx => ctx.db.get(treatment.sessionId)))!
    const txStart = await treatment.t.run(async ctx =>
      await startStudySessionInTx(
        ctx,
        {
          studySessionId: treatment.sessionId,
          expectedSessionRevision: txReadySession.revision,
          expectedContentRevision: 1,
          idempotencyKey: 'pre-upgrade-base-tx-receipt-key',
        },
        treatment.userId,
        treatmentGuard,
      ),
    )
    expect(txStart).toEqual({ status: 'in_progress', sessionContentId: treatmentContentId, sessionContentRevision: 1 })
    const txBaseReceiptBefore = await treatment.t.run(async ctx =>
      await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', treatment.userId).eq('idempotencyKey', 'pre-upgrade-base-tx-receipt-key'))
        .unique(),
    )
    expect(txBaseReceiptBefore?.publicSourceAuditStatus).toBeUndefined()
    expect(txBaseReceiptBefore?.response).not.toContain('checkPublicSourcesOnReplay')

    // Enable Phase G -> run bounded backfill on both runtimes -> withdraw -> roll back Phase G!
    phaseGFlags.enabled = true
    await legacy.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    await legacy.t.finishAllScheduledFunctions(vi.runAllTimers)
    await treatment.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    await treatment.t.finishAllScheduledFunctions(vi.runAllTimers)

    // Response JSON stays byte-for-byte identical while audit status is stamped!
    const baseReceiptAfter = await legacy.t.run(ctx => ctx.db.get(baseReceiptBefore!._id))
    expect(baseReceiptAfter?.response).toBe(baseReceiptBefore?.response)
    expect(baseReceiptAfter?.publicSourceAuditStatus).toBe('web_tracked')

    await legacy.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_035_000 })
    })
    await treatment.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [FETCHED_URL], reason: 'noarchive', now: 1_800_000_035_000 })
    })
    phaseGFlags.enabled = false

    // Same-key replay on BOTH pre-upgrade base receipts MUST fail closed post-rollback!
    await expect(legacy.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: legacy.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'pre-upgrade-base-receipt-key',
    })).rejects.toThrow(/Study session is not ready/)

    const txReplayAfterRollback = await treatment.t.run(async ctx =>
      await startStudySessionInTx(
        ctx,
        {
          studySessionId: treatment.sessionId,
          expectedSessionRevision: txReadySession.revision,
          expectedContentRevision: 1,
          idempotencyKey: 'pre-upgrade-base-tx-receipt-key',
        },
        treatment.userId,
        treatmentGuard,
      ),
    )
    expect(txReplayAfterRollback).toBeNull()
  })

  test('R3a #1: unmarked V1 mixed folder + uncited web lesson with missing generation lineage classifies incomplete_lineage (never folder_only) and fails closed enabled & post-rollback, while retained folder-only lineage stays permitted', async () => {
    phaseGFlags.enabled = false
    const now = 1_800_000_040_000

    const seedMixedMissingLineage = async (opts: { deleteJob: boolean, withTreatment?: boolean }) => {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const owner = t.withIdentity(OWNER)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })

      const ids = await t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'R3a1 Folder', documentCount: 1 })
        const folderHash = '4'.repeat(64)
        const folderRevision = `sha256:${folderHash}`
        const documentId = await ctx.db.insert('documents', {
          userId: OWNER.tokenIdentifier,
          folderId,
          filename: 'r3a1-local.md',
          r2Key: 'r2://r3a1/local.md',
          mimeType: 'text/markdown',
          fileSize: 128,
          status: 'success',
          contentHash: folderHash,
          sourceRevision: folderRevision,
        })
        const voidId = await ctx.db.insert('learningVoids', {
          userId: OWNER.tokenIdentifier,
          folderId,
          title: 'R3a1 Mixed Missing Lineage Void',
          status: 'scheduled',
          revision: 2,
          createdAt: now,
          updatedAt: now,
        })
        const blueprintId = await ctx.db.insert('learnBlueprints', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: voidId,
          revision: 1,
          createdAt: now,
        })
        // Legacy V1 blueprint WITHOUT sourcePolicy!
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: OWNER.tokenIdentifier,
          blueprintId,
          learningVoidId: voidId,
          revision: 1,
          recordRevision: 1,
          status: 'accepted',
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId,
          order: 0,
          title: 'Mixed evidence objective',
          depth: 'working',
          assessmentContract,
        })
        const planId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId: OWNER.tokenIdentifier,
          studyPlanId: planId,
          learningVoidId: voidId,
          revision: 1,
          recordRevision: 1,
          status: 'accepted',
          blueprintRevisionId,
          blueprintRecordRevision: 1,
          timezone: 'America/Toronto',
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
        const sessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: planRevisionId,
          primaryObjectiveId: objectiveId,
          status: 'ready',
          revision: 2,
          scheduledStartAt: now,
          timezone: 'America/Toronto',
        })

        // S1: permitted local folder document (CITED in learnClaimSupports)
        const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: voidId,
          origin: 'folder_document',
          externalKey: `doc:${documentId}`,
          folderDocumentId: documentId,
          title: 'r3a1-local.md',
        })
        const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER.tokenIdentifier,
          sourceIdentityId: folderIdentityId,
          learningVoidId: voidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          objectKey: 'r2://r3a1/local.md',
          contentHash: folderHash,
          sourceRevision: folderRevision,
          createdAt: now,
        })
        const folderExcerptId = await ctx.db.insert('learnSourceExcerpts', {
          userId: OWNER.tokenIdentifier,
          sourceSnapshotId: folderSnapshotId,
          locator: folderRevision,
          excerpt: 'Permitted local folder notes.',
          rightsStatus: 'permitted',
        })

        // S2: uncited public web source (present at generation, NOT cited in learnClaimSupports)
        const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: voidId,
          origin: 'user_url',
          externalKey: SECOND_URL,
          canonicalUrl: SECOND_URL,
          publicLocator: SECOND_URL,
          privateLocator: SECOND_URL,
          title: 'Uncited web source',
        })
        const webSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER.tokenIdentifier,
          sourceIdentityId: webIdentityId,
          learningVoidId: voidId,
          blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          publicLocator: SECOND_URL,
          privateLocator: SECOND_URL,
          contentHash: HASH_S2,
          contentType: 'text/html',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
          conflictStatus: 'clear',
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: OWNER.tokenIdentifier,
          sourceSnapshotId: webSnapshotId,
          locator: SECOND_URL,
          excerpt: 'Withdrawn uncited web excerpt text.',
          rightsStatus: 'permitted',
        })

        // Unmarked V1 lesson: no candidateDigest, no contentVersion, no sourcePolicy
        const sessionContentId = await ctx.db.insert('sessionContent', {
          userId: OWNER.tokenIdentifier,
          studySessionId: sessionId,
          studyPlanRevisionId: planRevisionId,
          blueprintRevisionId,
          objectiveId,
          revision: 1,
          status: 'published',
          inputDigest: `sha256:${'5'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
          assessmentRubricSnapshot: JSON.stringify(assessmentContract),
          providerModel: 'test/mastery-model',
          createdAt: now,
          publishedAt: now,
        })
        for (const [order, kind] of LEARN_V2_MASTERY_LOOP_BLOCKS.entries()) {
          await ctx.db.insert('sessionContentBlocks', {
            userId: OWNER.tokenIdentifier,
            sessionContentId,
            order,
            kind,
            content: `${kind} incorporating withdrawn web excerpt text`,
            claimOrdersJson: JSON.stringify([0]),
          })
        }
        // Only folder S1 is cited!
        const claimId = await ctx.db.insert('sessionContentClaims', {
          userId: OWNER.tokenIdentifier,
          sessionContentId,
          order: 0,
          claim: 'Claim citing only local folder S1.',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
        })
        await ctx.db.insert('learnClaimSupports', {
          userId: OWNER.tokenIdentifier,
          sessionContentClaimId: claimId,
          sourceExcerptId: folderExcerptId,
          sourceSnapshotId: folderSnapshotId,
          entailment: 'entailed',
          verifierVersion: 'learn-v2.entailment.v2',
          confidence: 0.95,
          conflictStatus: 'clear',
          evidenceStatus: 'evidence_available',
        })
        const jobId = await ctx.db.insert('learnJobs', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: voidId,
          blueprintRevisionId,
          studyPlanRevisionId: planRevisionId,
          studySessionId: sessionId,
          type: 'session_content_generation',
          status: 'succeeded',
          revision: 2,
          idempotencyKey: 'r3a1-gen-job',
          inputDigest: `sha256:${'5'.repeat(64)}`,
          expectedVoidRevision: 2,
          expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1,
          attempts: 1,
          dispatchSupportingSourceSnapshotIds: opts.deleteJob ? [folderSnapshotId, webSnapshotId] : [folderSnapshotId],
          createdAt: now,
          updatedAt: now,
        })
        if (opts.deleteJob) {
          await ctx.db.delete(jobId)
        }
        return { voidId, blueprintRevisionId, planRevisionId, sessionId, sessionContentId, folderSnapshotId, webSnapshotId }
      })

      const teachingExecutionRef = {
        version: 'learn-v2.teaching-execution.v1' as const,
        kind: 'treatment' as const,
        epochId: 'test.epoch.v1',
        digest: `sha256:${'6'.repeat(64)}`,
      }
      const treatmentGuard = {
        resolveContinue: () => ({ allowed: true as const, patch: { teachingExecutionRef } }),
        hasPilotScope: () => false,
      }

      if (opts.withTreatment) {
        const txStart = await t.run(async ctx =>
          await startStudySessionInTx(
            ctx,
            {
              studySessionId: ids.sessionId,
              expectedSessionRevision: 2,
              expectedContentRevision: 1,
              idempotencyKey: 'r3a1-tx-start-key',
            },
            OWNER.tokenIdentifier,
            treatmentGuard,
          ),
        )
        expect(txStart).toEqual({ status: 'in_progress', sessionContentId: ids.sessionContentId, sessionContentRevision: 1 })
      }
      else {
        const pubStart = await owner.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: ids.sessionId,
          expectedSessionRevision: 2,
          expectedContentRevision: 1,
          idempotencyKey: 'r3a1-pub-start-key',
        })
        expect(pubStart).toEqual({ status: 'in_progress', sessionContentId: ids.sessionContentId, sessionContentRevision: 1 })
      }

      return { t, owner, ...ids, treatmentGuard }
    }

    // 1. Public & treatment missing-lineage mixed folder+uncited-web V1 lessons
    const pubMissing = await seedMixedMissingLineage({ deleteJob: true, withTreatment: false })
    const txMissing = await seedMixedMissingLineage({ deleteJob: true, withTreatment: true })
    // 2. Positive control: pure folder-only unmarked V1 lesson WITH retained succeeded generation job
    const folderRetained = await seedMixedMissingLineage({ deleteJob: false, withTreatment: false })

    // Pre-migration live verification while enabled MUST already fail closed for missing lineage!
    phaseGFlags.enabled = true
    expect(await pubMissing.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: pubMissing.sessionId,
    })).toBeNull()

    // Run BOTH source & downstream migrations across all 3 runtimes
    for (const fixture of [pubMissing, txMissing, folderRetained]) {
      await fixture.t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      await fixture.t.finishAllScheduledFunctions(vi.runAllTimers)
      await fixture.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
      await fixture.t.finishAllScheduledFunctions(vi.runAllTimers)
    }

    // Verify exact classifications: missing lineage -> incomplete_lineage (NEVER folder_only), start receipts -> web_tracked (NEVER not_web)
    const pubContentAfter = await pubMissing.t.run(ctx => ctx.db.get(pubMissing.sessionContentId))
    expect(pubContentAfter?.publicSourceAuditStatus).toBe('incomplete_lineage')
    const pubReceiptAfter = await pubMissing.t.run(ctx =>
      ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'r3a1-pub-start-key'))
        .unique(),
    )
    expect(pubReceiptAfter?.publicSourceAuditStatus).toBe('web_tracked')

    const txContentAfter = await txMissing.t.run(ctx => ctx.db.get(txMissing.sessionContentId))
    expect(txContentAfter?.publicSourceAuditStatus).toBe('incomplete_lineage')
    const txReceiptAfter = await txMissing.t.run(ctx =>
      ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'r3a1-tx-start-key'))
        .unique(),
    )
    expect(txReceiptAfter?.publicSourceAuditStatus).toBe('web_tracked')

    // Positive control with retained folder-only job -> folder_only & not_web!
    const retainedContentAfter = await folderRetained.t.run(ctx => ctx.db.get(folderRetained.sessionContentId))
    expect(retainedContentAfter?.publicSourceAuditStatus).toBe('folder_only')
    const retainedReceiptAfter = await folderRetained.t.run(ctx =>
      ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'r3a1-pub-start-key'))
        .unique(),
    )
    expect(retainedReceiptAfter?.publicSourceAuditStatus).toBe('not_web')

    // Register withdrawal of uncited web URL S2 in all 3 runtimes
    for (const fixture of [pubMissing, txMissing, folderRetained]) {
      await fixture.t.run(async (ctx) => {
        await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL], reason: 'robots_denied', now: now + 1_000 })
      })
    }

    const assertMissingLineageRefused = async () => {
      // 0 visible blocks on public & treatment reads + delivery
      expect(await pubMissing.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: pubMissing.sessionId,
      })).toBeNull()
      expect(await pubMissing.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: pubMissing.sessionId,
        idempotencyKey: `r3a1-delivery-${phaseGFlags.enabled ? 'on' : 'off'}`,
      })).toMatchObject({ value: null })
      expect(await txMissing.t.run(ctx =>
        getSessionContentInTx(ctx, txMissing.sessionId, OWNER.tokenIdentifier, txMissing.treatmentGuard),
      )).toBeNull()

      // Public & treatment same-key startStudySession replay refused!
      await expect(pubMissing.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: pubMissing.sessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'r3a1-pub-start-key',
      })).rejects.toThrow(/Study session is not ready/)
      expect(await txMissing.t.run(ctx =>
        startStudySessionInTx(
          ctx,
          {
            studySessionId: txMissing.sessionId,
            expectedSessionRevision: 2,
            expectedContentRevision: 1,
            idempotencyKey: 'r3a1-tx-start-key',
          },
          OWNER.tokenIdentifier,
          txMissing.treatmentGuard,
        ),
      )).toBeNull()

      // Substantive hints refused!
      await expect(pubMissing.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
        studySessionId: pubMissing.sessionId,
        expectedSessionRevision: 3,
        kind: 'substantive_hint',
      })).rejects.toThrow(/Requested assistance is unavailable/)
    }

    // Assert refused while Phase G enabled AND after Phase G rollback!
    await assertMissingLineageRefused()
    phaseGFlags.enabled = false
    await assertMissingLineageRefused()

    // Positive control with retained folder-only lineage remains 100% readable, replayable, and hint-enabled both enabled and after rollback!
    for (const enabled of [true, false]) {
      phaseGFlags.enabled = enabled
      const dto = await folderRetained.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: folderRetained.sessionId,
      })
      expect(dto?.blocks.length).toBeGreaterThan(0)
      const replay = await folderRetained.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: folderRetained.sessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'r3a1-pub-start-key',
      })
      expect(replay.status).toBe('in_progress')
    }
    const hintRes = await folderRetained.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
      studySessionId: folderRetained.sessionId,
      expectedSessionRevision: 3,
      kind: 'substantive_hint',
    })
    expect(hintRes).toMatchObject({ status: 'recorded' })
  })

  test('R3a #2: pre-upgrade failed and blocked web generation jobs migrate, retain web_tracked across rollback retries (public & treatment), and block both generator and verifier dispatch checkpoints on cross-owner withdrawal', async () => {
    vi.useFakeTimers()
    const teachingExecutionRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: 'test.epoch.v1',
      digest: `sha256:${'9'.repeat(64)}`,
    }
    const treatmentGuard = {
      resolveContinue: () => ({ allowed: true as const, patch: { teachingExecutionRef } }),
      hasPilotScope: () => false,
    }
    const internalContinuationGuard = {
      resolveInternal: () => ({ allowed: true as const, patch: { teachingExecutionRef } }),
      hasPilotScope: () => false,
    }

    for (const terminalCase of [
      { jobStatus: 'failed' as const, sessionStatus: 'generation_failed' as const, terminalReason: 'provider_unavailable', useTreatment: false },
      { jobStatus: 'blocked' as const, sessionStatus: 'blocked' as const, terminalReason: 'provider_outcome_unknown', useTreatment: false },
      { jobStatus: 'failed' as const, sessionStatus: 'generation_failed' as const, terminalReason: 'provider_unavailable', useTreatment: true },
      { jobStatus: 'blocked' as const, sessionStatus: 'blocked' as const, terminalReason: 'provider_outcome_unknown', useTreatment: true },
    ]) {
      phaseGFlags.enabled = false
      const graph = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
      await graph.t.run(async (ctx) => {
        await ctx.db.patch(graph.sessionId, { status: terminalCase.sessionStatus, revision: 2 })
        await ctx.db.patch(graph.jobId, {
          status: terminalCase.jobStatus,
          terminalReason: terminalCase.terminalReason,
          revision: 2,
          attempts: 1,
          publicSourceAuditStatus: undefined,
        })
      })

      // Enable Phase G and run BOTH source and downstream provenance migrations
      phaseGFlags.enabled = true
      await graph.t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      await graph.t.finishAllScheduledFunctions(vi.runAllTimers)
      await graph.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
      await graph.t.finishAllScheduledFunctions(vi.runAllTimers)

      // Pre-upgrade terminal job MUST be stamped web_tracked by migration!
      const migratedPriorJob = await graph.t.run(ctx => ctx.db.get(graph.jobId))
      expect(migratedPriorJob?.publicSourceAuditStatus).toBe('web_tracked')

      // Roll back Phase G (true -> false) BEFORE retrying!
      phaseGFlags.enabled = false

      // Retry via registered public mutation (or treatment retrySessionContentGenerationInTx)
      const retryResult = terminalCase.useTreatment
        ? await graph.t.run(ctx =>
            retrySessionContentGenerationInTx(
              ctx,
              {
                studySessionId: graph.sessionId,
                expectedSessionRevision: 2,
                idempotencyKey: `r3a2-retry-${terminalCase.jobStatus}-tx`,
              },
              graph.userId,
              treatmentGuard,
            ),
          )
        : await graph.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
            studySessionId: graph.sessionId,
            expectedSessionRevision: 2,
            idempotencyKey: `r3a2-retry-${terminalCase.jobStatus}-pub`,
          })
      expect(retryResult).toMatchObject({ status: 'pending' })
      const retryJobId = retryResult!.jobId

      // Newly created retry job MUST retain publicSourceAuditStatus: 'web_tracked' during rollback!
      const retryJobBeforeLease = await graph.t.run(ctx => ctx.db.get(retryJobId))
      expect(retryJobBeforeLease?.publicSourceAuditStatus).toBe('web_tracked')

      // Lease, begin, and assemble generation input BEFORE cross-owner withdrawal
      const leased = terminalCase.useTreatment
        ? await graph.t.run(ctx =>
            leaseSessionContentGenerationInTx(
              ctx,
              {
                tokenIdentifier: graph.userId,
                jobId: retryJobId,
                expectedRevision: 1,
              },
              internalContinuationGuard,
            ),
          )
        : await graph.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
            tokenIdentifier: graph.userId,
            jobId: retryJobId,
            expectedRevision: 1,
          })
      if (leased.kind !== 'leased') throw new Error(`Expected leased retry job, got ${leased.kind}`)
      const begun = terminalCase.useTreatment
        ? await graph.t.run(ctx =>
            beginSessionContentGenerationInTx(
              ctx,
              {
                tokenIdentifier: graph.userId,
                jobId: retryJobId,
                leaseToken: leased.leaseToken,
                expectedRevision: leased.revision,
              },
              internalContinuationGuard,
            ),
          )
        : await graph.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
            tokenIdentifier: graph.userId,
            jobId: retryJobId,
            leaseToken: leased.leaseToken,
            expectedRevision: leased.revision,
          })
      if (begun.status !== 'running') throw new Error(`Expected running retry job, got ${begun.status}`)
      const assembled = terminalCase.useTreatment
        ? await graph.t.run(ctx =>
            getSessionContentGenerationInputInTx(
              ctx,
              {
                tokenIdentifier: graph.userId,
                jobId: retryJobId,
                leaseToken: leased.leaseToken,
                expectedRevision: begun.revision,
              },
              internalContinuationGuard,
            ),
          )
        : await graph.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
            tokenIdentifier: graph.userId,
            jobId: retryJobId,
            leaseToken: leased.leaseToken,
            expectedRevision: begun.revision,
          })
      expect(assembled.sources.length).toBeGreaterThan(0)

      // Register cross-owner withdrawal BEFORE dispatch!
      await graph.t.run(async (ctx) => {
        await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: 1_800_000_045_000 })
      })

      // BOTH generator AND verifier dispatch checkpoints MUST fail closed!
      if (terminalCase.useTreatment) {
        await expect(graph.t.run(ctx =>
          markSessionContentDispatchStartedInTx(
            ctx,
            {
              tokenIdentifier: graph.userId,
              jobId: retryJobId,
              leaseToken: leased.leaseToken,
              expectedRevision: begun.revision,
            },
            internalContinuationGuard,
          ),
        )).rejects.toThrow(/evidence_unavailable/)
        await expect(graph.t.run(ctx =>
          markSessionContentVerifierDispatchStartedInTx(
            ctx,
            {
              tokenIdentifier: graph.userId,
              jobId: retryJobId,
              leaseToken: leased.leaseToken,
              expectedRevision: begun.revision,
            },
            internalContinuationGuard,
          ),
        )).rejects.toThrow(/evidence_unavailable/)
      }
      else {
        await expect(graph.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
          tokenIdentifier: graph.userId,
          jobId: retryJobId,
          leaseToken: leased.leaseToken,
          expectedRevision: begun.revision,
        })).rejects.toThrow(/evidence_unavailable/)
        await expect(graph.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
          tokenIdentifier: graph.userId,
          jobId: retryJobId,
          leaseToken: leased.leaseToken,
          expectedRevision: begun.revision,
        })).rejects.toThrow(/evidence_unavailable/)
      }
      vi.clearAllTimers()
    }

    // Off-mode ordinary unmarked retry parity: exact Δ 0/0/0/0/0 (zero extra reads, zero audit field written)
    phaseGFlags.enabled = false
    const measureOrdinaryOffRetry = async (seedShared: boolean) => {
      const g = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
      await g.t.run(async (ctx) => {
        await ctx.db.patch(g.sessionId, { status: 'generation_failed', revision: 2 })
        await ctx.db.patch(g.jobId, { status: 'failed', terminalReason: 'provider_unavailable', revision: 2, attempts: 1 })
        if (seedShared) {
          await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL, FETCHED_URL], reason: 'robots_denied', now: 1_800_000_046_000 })
        }
      })
      return await g.owner.mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.retrySessionContentGeneration, {
          studySessionId: g.sessionId,
          expectedSessionRevision: 2,
          idempotencyKey: 'r3a2-ordinary-off-retry',
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        const newJob = await ctx.db.get(res.jobId)
        return {
          status: res.status,
          auditStatus: newJob?.publicSourceAuditStatus,
          ranges: metrics.databaseQueries.used,
          docs: metrics.documentsRead.used,
          bytes: metrics.bytesRead.used,
          writes: metrics.documentsWritten.used,
        }
      })
    }
    const offRetryEmpty = await measureOrdinaryOffRetry(false)
    const offRetryPopulated = await measureOrdinaryOffRetry(true)
    expect(offRetryEmpty.auditStatus).toBeUndefined()
    expect(offRetryPopulated).toEqual(offRetryEmpty)
  })

  test('R3a #3: enabled-mode folder-only plan acceptance (>18 new jobs across 10 owners) stamps not_web at insert time, creates 0 unmarked backlog rows, and never trips the global migration barrier', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    const now = Date.now()
    phaseGFlags.enabled = false

    // 1. Seed an unrelated migrated web lesson + an unrelated worker job on the same Convex runtime
    const migrated = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
    await publishLessonThroughRegisteredPipeline(migrated)
    await startLesson(migrated, 'r3a3-unrelated-start')
    const unrelatedWorkerSessionId = await migrated.t.run(async (ctx) => {
      const sid = await ctx.db.insert('studySessions', {
        userId: migrated.userId,
        studyPlanRevisionId: migrated.planRevisionId,
        primaryObjectiveId: migrated.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: now + 120_000,
        timezone: 'America/Toronto',
      })
      return sid
    })
    const unrelatedWorkerJobId = await migrated.t.run(async (ctx) => {
      return await ctx.db.insert('learnJobs', {
        userId: migrated.userId,
        learningVoidId: migrated.voidId,
        blueprintRevisionId: migrated.blueprintRevisionId,
        studyPlanRevisionId: migrated.planRevisionId,
        studySessionId: unrelatedWorkerSessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'r3a3-unrelated-worker-job',
        inputDigest: `sha256:${'f'.repeat(64)}`,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        expectedSessionRevision: 1,
        attempts: 0,
        dispatchSupportingSourceSnapshotIds: [migrated.snapshotId],
        createdAt: now,
        updatedAt: now,
      })
    })

    // 2. Enable Phase G and drain BOTH migrations completely
    phaseGFlags.enabled = true
    await migrated.t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await migrated.t.finishAllScheduledFunctions(vi.runAllTimers)
    await migrated.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    await migrated.t.finishAllScheduledFunctions(vi.runAllTimers)
    const drained = await migrated.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    expect(drained).toMatchObject({ ok: true, enabled: true, processed: 0, hasMore: false })

    // 3. Accept 10 folder-only plans across 10 owners via registered api.learnV2Plans.acceptPlanPreview -> creates 20 (>16) new learnJobs!
    const createdJobIds: Id<'learnJobs'>[] = []
    for (let ownerIdx = 0; ownerIdx < 10; ownerIdx++) {
      const folderOwnerId = { tokenIdentifier: `https://auth.example.com|r3a3-folder-owner-${ownerIdx}`, name: `Folder Owner ${ownerIdx}` }
      const folderOwner = migrated.t.withIdentity(folderOwnerId)
      await folderOwner.mutation(api.users.upsertUser, {})
      await migrated.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: folderOwnerId.tokenIdentifier, enabled: true })
      const folderId = await folderOwner.mutation(api.folders.createFolder, { name: `R3a3 Folder ${ownerIdx}` })
      const learningVoid = await folderOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: `Folder Plan ${ownerIdx}`,
        idempotencyKey: `r3a3-void-${ownerIdx}`,
      })
      const blueprint = await folderOwner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
        learningVoidId: learningVoid!._id,
        expectedVoidRevision: 1,
        idempotencyKey: `r3a3-bp-${ownerIdx}`,
      })
      await migrated.t.run(async (ctx) => {
        const docHash = String(ownerIdx % 10).repeat(64)
        const docRev = `sha256:${docHash}`
        const documentId = await ctx.db.insert('documents', {
          userId: folderOwnerId.tokenIdentifier,
          folderId,
          filename: `notes-${ownerIdx}.md`,
          r2Key: `r2://r3a3/notes-${ownerIdx}.md`,
          mimeType: 'text/markdown',
          fileSize: 64,
          status: 'success',
          contentHash: docHash,
          sourceRevision: docRev,
        })
        await ctx.db.patch(learningVoid!._id, { status: 'plan_review', activeBlueprintRevisionId: blueprint!._id, revision: 5 })
        await ctx.db.patch(blueprint!._id, { status: 'accepted', recordRevision: 4, sourcePolicy: 'folder_only' })
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId: folderOwnerId.tokenIdentifier,
          learningVoidId: learningVoid!._id,
          origin: 'folder_document',
          externalKey: `doc:${documentId}`,
          folderDocumentId: documentId,
          title: `notes-${ownerIdx}.md`,
        })
        const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: folderOwnerId.tokenIdentifier,
          sourceIdentityId,
          learningVoidId: learningVoid!._id,
          blueprintRevisionId: blueprint!._id,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'unknown',
          conflictStatus: 'clear',
          objectKey: `r2://r3a3/notes-${ownerIdx}.md`,
          contentHash: docHash,
          sourceRevision: docRev,
          createdAt: now,
        })
        for (const order of [0, 1]) {
          const objId = await ctx.db.insert('learnObjectives', {
            userId: folderOwnerId.tokenIdentifier,
            blueprintRevisionId: blueprint!._id,
            order,
            title: `Folder Obj ${ownerIdx}-${order}`,
            estimatedMinutes: 30,
            assessmentContract,
          })
          await ctx.db.insert('learnObjectiveSources', {
            userId: folderOwnerId.tokenIdentifier,
            objectiveId: objId,
            sourceSnapshotId: snapshotId,
            coverage: 'strong',
          })
        }
      })
      const preview = await folderOwner.mutation(api.learnV2Plans.createPlanPreview, {
        learningVoidId: learningVoid!._id,
        blueprintRevisionId: blueprint!._id,
        expectedVoidRevision: 5,
        expectedBlueprintRecordRevision: 4,
        idempotencyKey: `r3a3-preview-${ownerIdx}`,
        schedulingInput: {
          version: 'learn-v2.schedule-input.v1',
          timezone: 'America/Toronto',
          startLocalDate: '2030-09-16',
          targetLocalDate: '2030-09-20',
          sessionMinutes: 30,
          minRestMinutes: 720,
          availability: [
            { weekday: 1, start: '09:00', end: '13:00' },
            { weekday: 2, start: '09:00', end: '13:00' },
            { weekday: 3, start: '09:00', end: '13:00' },
            { weekday: 4, start: '09:00', end: '13:00' },
            { weekday: 5, start: '09:00', end: '13:00' },
          ],
          blackoutDates: [],
          reviewIntervalsDays: [1],
        },
      })
      const accepted = await folderOwner.mutation(api.learnV2Plans.acceptPlanPreview, {
        studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
        expectedVoidRevision: 5,
        expectedPlanRecordRevision: 1,
        idempotencyKey: `r3a3-accept-${ownerIdx}`,
      })
      expect(accepted.status).toBe('accepted')
      const ownerJobs = await migrated.t.run(ctx =>
        ctx.db.query('learnJobs')
          .withIndex('by_userId_and_learningVoidId_and_type', q =>
            q.eq('userId', folderOwnerId.tokenIdentifier).eq('learningVoidId', learningVoid!._id).eq('type', 'session_content_generation'))
          .collect(),
      )
      expect(ownerJobs.length).toBe(2)
      for (const job of ownerJobs) {
        expect(job.publicSourceAuditStatus).toBe('not_web')
        createdJobIds.push(job._id)
      }
    }
    expect(createdJobIds.length).toBe(20)

    // 4. Assert ZERO unmarked rows across all migratable tables/statuses & global barrier is NOT tripped!
    const unmarkedCounts = await migrated.t.run(async (ctx) => {
      const content = await ctx.db.query('sessionContent')
        .withIndex('by_status_and_publicSourceAuditStatus', q => q.eq('status', 'published').eq('publicSourceAuditStatus', undefined))
        .collect()
      const receipts = await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_command_and_publicSourceAuditStatus', q => q.eq('command', 'startStudySession').eq('publicSourceAuditStatus', undefined))
        .collect()
      let jobs = 0
      for (const status of ['queued', 'leased', 'running', 'blocked', 'failed'] as const) {
        const rows = await ctx.db.query('learnJobs')
          .withIndex('by_status_and_publicSourceAuditStatus', q => q.eq('status', status).eq('publicSourceAuditStatus', undefined))
          .collect()
        jobs += rows.length
      }
      const overflow = await hasPendingPhaseGDownstreamBackfillOverflow(ctx)
      return { content: content.length, receipts: receipts.length, jobs, overflow }
    })
    expect(unmarkedCounts).toEqual({ content: 0, receipts: 0, jobs: 0, overflow: false })

    // 5. Unrelated migrated lesson stays readable AND unrelated worker job advances past lease -> running cleanly!
    const unrelatedDto = await migrated.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: migrated.sessionId,
    })
    expect(unrelatedDto?.blocks.length).toBeGreaterThan(0)
    const workerLease = await migrated.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: migrated.userId,
      jobId: unrelatedWorkerJobId,
      expectedRevision: 1,
    })
    if (workerLease.kind !== 'leased') throw new Error(`Expected leased unrelated worker job, got ${workerLease.kind}`)
    const workerBegun = await migrated.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: migrated.userId,
      jobId: unrelatedWorkerJobId,
      leaseToken: workerLease.leaseToken,
      expectedRevision: workerLease.revision,
    })
    expect(workerBegun).toMatchObject({ status: 'running' })

    // 6. Off-mode parity control: when Phase G is disabled, accepting a folder-only plan omits publicSourceAuditStatus (byte-identical)
    phaseGFlags.enabled = false
    const offT = convexTest({ schema, modules, transactionLimits: true })
    const offOwner = offT.withIdentity(OWNER_B)
    await offOwner.mutation(api.users.upsertUser, {})
    await offT.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_B.tokenIdentifier, enabled: true })
    const offFolderId = await offOwner.mutation(api.folders.createFolder, { name: 'Off Folder' })
    const offVoid = await offOwner.mutation(api.learnV2Lifecycle.createLearningVoid, { folderId: offFolderId, title: 'Off Plan', idempotencyKey: 'off-void' })
    const offBp = await offOwner.mutation(api.learnV2Lifecycle.createBlueprintDraft, { learningVoidId: offVoid!._id, expectedVoidRevision: 1, idempotencyKey: 'off-bp' })
    await offT.run(async (ctx) => {
      const docHash = 'a'.repeat(64)
      const docRev = `sha256:${docHash}`
      const documentId = await ctx.db.insert('documents', {
        userId: OWNER_B.tokenIdentifier, folderId: offFolderId, filename: 'off.md', r2Key: 'r2://off.md',
        mimeType: 'text/markdown', fileSize: 32, status: 'success', contentHash: docHash, sourceRevision: docRev,
      })
      await ctx.db.patch(offVoid!._id, { status: 'plan_review', activeBlueprintRevisionId: offBp!._id, revision: 5 })
      await ctx.db.patch(offBp!._id, { status: 'accepted', recordRevision: 4, sourcePolicy: 'folder_only' })
      const sid = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER_B.tokenIdentifier, learningVoidId: offVoid!._id, origin: 'folder_document', externalKey: `doc:${documentId}`, folderDocumentId: documentId,
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER_B.tokenIdentifier, sourceIdentityId: sid, learningVoidId: offVoid!._id, blueprintRevisionId: offBp!._id,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'unknown', conflictStatus: 'clear',
        objectKey: 'r2://off.md', contentHash: docHash, sourceRevision: docRev, createdAt: now,
      })
      for (const order of [0, 1]) {
        const objId = await ctx.db.insert('learnObjectives', {
          userId: OWNER_B.tokenIdentifier, blueprintRevisionId: offBp!._id, order, title: `Off Obj ${order}`, estimatedMinutes: 30, assessmentContract,
        })
        await ctx.db.insert('learnObjectiveSources', { userId: OWNER_B.tokenIdentifier, objectiveId: objId, sourceSnapshotId: snapId, coverage: 'strong' })
      }
    })
    const offPreview = await offOwner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: offVoid!._id, blueprintRevisionId: offBp!._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4,
      idempotencyKey: 'off-preview',
      schedulingInput: {
        version: 'learn-v2.schedule-input.v1', timezone: 'America/Toronto', startLocalDate: '2030-09-16', targetLocalDate: '2030-09-20',
        sessionMinutes: 30, minRestMinutes: 720,
        availability: [
          { weekday: 1, start: '09:00', end: '13:00' },
          { weekday: 2, start: '09:00', end: '13:00' },
          { weekday: 3, start: '09:00', end: '13:00' },
          { weekday: 4, start: '09:00', end: '13:00' },
          { weekday: 5, start: '09:00', end: '13:00' },
        ],
        blackoutDates: [], reviewIntervalsDays: [1],
      },
    })
    await offOwner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: offPreview._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'off-accept',
    })
    const offJobs = await offT.run(ctx =>
      ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', OWNER_B.tokenIdentifier)).collect(),
    )
    expect(offJobs.length).toBe(2)
    for (const job of offJobs) {
      expect(job.publicSourceAuditStatus).toBeUndefined()
    }
    vi.clearAllTimers()
  })

  test('R3b Tier 2: getMission projects withdrawn evaluated snapshots pre-purge as unavailable/prohibited/locator:null while keeping unmarked off-mode Mission cost at exact Δ 0/0/0/0/0', async () => {
    phaseGFlags.enabled = false
    const now = 1_800_000_050_000

    // 1. Seed an evaluated permitted web snapshot (NOT yet accepted) and run source backfill
    const graph = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
    await graph.t.run(async (ctx) => {
      await ctx.db.patch(graph.snapshotId, {
        status: 'evaluated',
        effectiveStatus: 'evaluated',
        evaluatedAt: now,
        acceptedAt: undefined,
      })
    })
    phaseGFlags.enabled = true
    await graph.t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await graph.t.finishAllScheduledFunctions(vi.runAllTimers)

    // Before withdrawal: getMission reports evaluated + permitted + publicLocator
    const missionBefore = await graph.owner.query(api.learnV2Journey.getMission, { learningVoidId: graph.voidId })
    expect(missionBefore?.sources.counts.evaluated).toBe(1)
    expect(missionBefore?.sources.counts.unavailable).toBe(0)
    const evalBefore = missionBefore?.sources.items.find(item => item._id === graph.snapshotId)
    expect(evalBefore).toMatchObject({ effectiveStatus: 'evaluated', rightsStatus: 'permitted' })
    expect(evalBefore?.publicLocator).toBeTruthy()

    // Withdraw URL WITHOUT purging evidence (pre-purge window!)
    await graph.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL], reason: 'robots_denied', now: now + 500 })
    })

    // Both while enabled AND after rollback -> Mission MUST agree with Source Detail (unavailable, prohibited, locator: null, excerpt: null)!
    for (const enabled of [true, false]) {
      phaseGFlags.enabled = enabled
      const missionAfter = await graph.owner.query(api.learnV2Journey.getMission, { learningVoidId: graph.voidId })
      expect(missionAfter?.sources.counts.evaluated).toBe(0)
      expect(missionAfter?.sources.counts.unavailable).toBe(1)
      const evalAfter = missionAfter?.sources.items.find(item => item._id === graph.snapshotId)
      expect(evalAfter).toMatchObject({
        effectiveStatus: 'unavailable',
        rightsStatus: 'prohibited',
        publicLocator: null,
        excerpt: null,
      })
      const detailAfter = await graph.owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: graph.snapshotId })
      expect(detailAfter?.publicLocator).toBeUndefined()
      expect(detailAfter?.contentHash).toBeUndefined()
    }

    // 2. Off-mode unmarked ordinary evaluated + user_accepted Mission cost parity (exact Δ 0/0/0/0/0 with populated phaseGSharedPublicSources!)
    phaseGFlags.enabled = false
    const measureOffModeMission = async (seedShared: boolean) => {
      const g = await seedPublicWebGraph({ legacyUnmarked: true, sourcePolicy: 'folder_plus_web' })
      await g.t.run(async (ctx) => {
        await ctx.db.patch(g.snapshotId, {
          status: 'evaluated',
          effectiveStatus: 'evaluated',
          evaluatedAt: now,
          acceptedAt: undefined,
        })
        if (seedShared) {
          await withdrawObservedPublicAccess(ctx, { urls: [SUBMITTED_URL, FETCHED_URL], reason: 'robots_denied', now: now + 900 })
        }
      })
      return await g.owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Journey.getMission, { learningVoidId: g.voidId })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          evaluated: res?.sources.counts.evaluated,
          rightsStatus: res?.sources.items[0]?.rightsStatus,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
        }
      })
    }
    const missionOffEmpty = await measureOffModeMission(false)
    const missionOffPopulated = await measureOffModeMission(true)
    expect(missionOffEmpty.evaluated).toBe(1)
    expect(missionOffEmpty.rightsStatus).toBe('permitted')
    expect(missionOffPopulated).toEqual(missionOffEmpty)
  })

  test('Stage B P1 #1: incomplete downstream migration gates enabled observing admission (replayOrAcquireFetch / commitFetchResult / storeVerifiedSharedPublicSource / prepareDiscoveryContext / reserveAndSealDispatchPermit / markPermitDispatched), never delays direct withdrawals, and guarantees rollback suppression once admitted', async () => {
    const now = 1_800_000_060_000
    vi.setSystemTime(now)

    // Part A: >16 unmarked lessons after interrupted 1-row downstream migration -> all enabled observing admission gates fail closed with downstream_provenance_backfill_required!
    phaseGFlags.enabled = false
    const t = convexTest({ schema, modules, transactionLimits: true })
    const folderControl = await seedFolderOnlyGraph(t)
    const legacyWeb = await seedPublicWebGraph({
      runtime: t,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const legacyContentId = await publishLessonThroughRegisteredPipeline(legacyWeb)
    const legacyReadyRevision = (await t.run(ctx => ctx.db.get(legacyWeb.sessionId)))!.revision
    await startLesson(legacyWeb, 'stage-b-p1-1-start-key')
    expect((await legacyWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: legacyWeb.sessionId,
    }))?.blocks.length).toBe(8)

    // Seed 17 additional unmarked legacy published lessons so a 1-row batch leaves >16 unmarked rows
    // PLUS a second owner with a registered candidate, an off-mode fetch lease, and an approved publisher profile/reservation.
    const ownerB = t.withIdentity(OWNER_B)
    await ownerB.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_B.tokenIdentifier, enabled: true })
    const bFolderId = await ownerB.mutation(api.folders.createFolder, { name: 'Owner B Sources' })
    const bVoid = await ownerB.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: bFolderId,
      title: 'Owner B Topic',
      idempotencyKey: 'stage-b-p1-1-void-b',
    })
    const bBp = await ownerB.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: bVoid!._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'stage-b-p1-1-bp-b',
    })
    const bCand = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: bVoid!._id,
      blueprintRevisionId: bBp!._id,
      url: SECOND_URL,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'stage-b-p1-1-cand-b',
    }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }
    const bCand2 = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: bVoid!._id,
      blueprintRevisionId: bBp!._id,
      url: 'https://offmode-inflight.example.org/lesson',
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'stage-b-p1-1-cand-b2',
    }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }
    // Acquire an off-mode fetch lease on bCand2 BEFORE enabling Phase G (mid-flight false -> true flip test!)
    const offModeLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      sourceSnapshotId: bCand2.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'stage-b-p1-1-offmode-lease',
    })
    if (offModeLease.kind !== 'acquired') throw new Error(`Expected off-mode lease acquired, got ${offModeLease.kind}`)

    // Seed an approved provider profile & undispatched reservation BEFORE overflow so we can also test markPermitDispatched!
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: 'publisher_safe_fetch',
      providerAccountKey: 'pub-acct-1',
      profileVersion: 'v1',
      approvalStatus: 'approved',
      billingMode: 'free',
      windowKind: 'utc_month',
      windowStartsAt: now - 86_400_000,
      windowEndsAt: now + 30 * 86_400_000,
      providerWindowKey: '2027-01',
      maxRequestsPerWindow: 100,
      maxSpendMicroUsdPerWindow: 0,
      maxChargeMicroUsdPerRequest: 0,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 4,
      rateLimitRequests: 60,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: false,
      enabled: true,
      nowMs: now,
    })
    const hexA = 'a'.repeat(64)
    const preOverflowPermit = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId: bVoid!._id,
        blueprintRevisionId: bBp!._id,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
      },
      provider: 'publisher_safe_fetch',
      discoveryRunKey: `sha256:${hexA}`,
      idempotencyKeyHash: `sha256:${hexA}`,
      requestFingerprint: `sha256:${hexA}`,
      queryFingerprint: `hmac-sha256:${hexA}`,
      nowMs: now,
    })
    if (preOverflowPermit.kind !== 'admitted') throw new Error(`Expected admitted permit, got ${preOverflowPermit.kind}`)

    // Now seed 17 extra unmarked published lessons AND revert legacyWeb + folderControl to unmarked (simulating pre-migration state!)
    await t.run(async (ctx) => {
      await ctx.db.patch(folderControl.sessionContentId, { publicSourceAuditStatus: undefined })
      await ctx.db.patch(legacyContentId, { publicSourceAuditStatus: undefined, publicSourceSnapshotIds: undefined })
      const startReceipt = await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', legacyWeb.userId).eq('idempotencyKey', 'stage-b-p1-1-start-key'))
        .unique()
      if (startReceipt) {
        await ctx.db.patch(startReceipt._id, { publicSourceAuditStatus: undefined })
      }
      const fillerSessionId = await ctx.db.insert('studySessions', {
        userId: legacyWeb.userId,
        studyPlanRevisionId: legacyWeb.planRevisionId,
        primaryObjectiveId: legacyWeb.objectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: now,
        timezone: 'America/Toronto',
      })
      for (let i = 0; i < 17; i++) {
        await ctx.db.insert('sessionContent', {
          userId: legacyWeb.userId,
          studySessionId: fillerSessionId,
          studyPlanRevisionId: legacyWeb.planRevisionId,
          blueprintRevisionId: legacyWeb.blueprintRevisionId,
          objectiveId: legacyWeb.objectiveId,
          revision: 200 + i,
          status: 'published',
          createdAt: now,
          publishedAt: now,
        })
      }
    })

    // Start downstream migration with a 1-row batch (marks folderControl, leaves legacyWeb + 17 fillers unmarked!)
    const partialStep = await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
      batchSize: 1,
      scheduleContinuation: false,
    })
    expect(partialStep).toMatchObject({ ok: true, enabled: true, processed: 1, hasMore: true })
    expect((await t.run(ctx => ctx.db.get(legacyContentId)))?.publicSourceAuditStatus).toBeUndefined()

    // ALL enabled observing admission gates MUST fail closed with downstream_provenance_backfill_required!
    const deniedLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      sourceSnapshotId: bCand.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'stage-b-p1-1-lease-blocked',
    })
    expect(deniedLease).toEqual({ kind: 'retryable_denial', reason: 'downstream_provenance_backfill_required' })

    const deniedStore = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: 'https://blocked-store.example.org/page',
      publicLocator: 'https://blocked-store.example.org/page',
      title: 'Blocked Store',
      attribution: 'Publisher',
      rightsProvenance: 'html_license',
      contentHash: 'd'.repeat(64),
      contentType: 'text/html',
      verifiedExcerpt: 'Should stay rejected during incomplete downstream backfill.',
      nowMs: now + 100,
    })
    expect(deniedStore).toEqual({ kind: 'rejected', reason: 'downstream_provenance_backfill_required' })

    const deniedPrep = await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId: bVoid!._id,
        blueprintRevisionId: bBp!._id,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
      },
      nowMs: now + 100,
    })
    expect(deniedPrep).toMatchObject({ enabled: true, admitted: false, reason: 'downstream_provenance_backfill_required' })

    const hexB = 'b'.repeat(64)
    const deniedReserve = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      teachingScope: {
        kind: 'blueprint',
        learningVoidId: bVoid!._id,
        blueprintRevisionId: bBp!._id,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
      },
      provider: 'publisher_safe_fetch',
      discoveryRunKey: `sha256:${hexB}`,
      idempotencyKeyHash: `sha256:${hexB}`,
      requestFingerprint: `sha256:${hexB}`,
      queryFingerprint: `hmac-sha256:${hexB}`,
      nowMs: now + 100,
    })
    expect(deniedReserve).toMatchObject({
      kind: 'denied',
      reason: 'downstream_provenance_backfill_required',
      allowLabelledT2Teaching: false,
    })

    const deniedDispatch = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: preOverflowPermit.reservationId,
      permitToken: preOverflowPermit.permitToken,
      expectedRevision: preOverflowPermit.revision,
      nowMs: now + 100,
    })
    expect(deniedDispatch).toMatchObject({
      kind: 'denied',
      reason: 'downstream_provenance_backfill_required',
      allowLabelledT2Teaching: false,
    })

    // Enabled admitting commitFetchResult on an off-mode-acquired lease MUST ALSO fail closed!
    await expect(t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      sourceSnapshotId: bCand2.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'stage-b-p1-1-offmode-lease',
      leaseId: offModeLease.leaseId,
      leaseToken: offModeLease.leaseToken,
      requestFingerprint: offModeLease.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: 'https://offmode-inflight.example.org/lesson',
        observedUrls: ['https://offmode-inflight.example.org/lesson'],
        publicLocator: 'https://offmode-inflight.example.org/lesson',
        license: 'CC0-1.0',
        contentHash: 'e'.repeat(64),
        contentType: 'text/html',
        wireBytes: 256,
        decodedBytes: 256,
        excerpt: 'Off-mode inflight permitted excerpt.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })).rejects.toThrow(/downstream_provenance_backfill_required/)

    // Direct withdrawal recording MUST STILL succeed immediately even while downstream migration is incomplete!
    const immediateWithdrawal = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://immediate-withdraw-during-migration.example.org/doc'],
      reason: 'robots_denied',
      nowMs: now + 200,
    })
    expect(immediateWithdrawal).toMatchObject({ kind: 'invalidated', invalidatedShared: 1 })

    // Now finish draining downstream migration -> replayOrAcquireFetch admits -> S2 withdrawal suppresses BOTH enabled & after rollback!
    await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const admittedLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      sourceSnapshotId: bCand.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'stage-b-p1-1-lease-admitted',
    })
    if (admittedLease.kind !== 'acquired') throw new Error(`Expected acquired lease after backfill, got ${admittedLease.kind}`)

    // Record S2 withdrawal using the admitted fetch lease WITHOUT running scheduled cleanup before rollback!
    const s2Withdrawal = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [SECOND_URL],
      tokenIdentifier: OWNER_B.tokenIdentifier,
      fetchLeaseId: admittedLease.leaseId,
      fetchLeaseToken: admittedLease.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 300,
    })
    expect(s2Withdrawal).toMatchObject({ kind: 'invalidated', invalidatedShared: 1 })

    for (const enabled of [true, false]) {
      phaseGFlags.enabled = enabled
      expect(await legacyWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: legacyWeb.sessionId,
      })).toBeNull()
      await expect(legacyWeb.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: legacyWeb.sessionId,
        expectedSessionRevision: legacyReadyRevision,
        expectedContentRevision: 1,
        idempotencyKey: 'stage-b-p1-1-start-key',
      })).rejects.toThrow(/Study session is not ready/)
      // Unrelated folder control stays 8/8 blocks in both modes!
      expect((await folderControl.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: folderControl.sessionId,
      }))?.blocks.length).toBe(8)
    }

    // Part B: 2-lesson interrupted 1-row migration (<=16 remaining): replayOrAcquireFetch transparently completes
    // downstream backfill inline BEFORE admitting the lease, so rollback STILL suppresses 0/8 blocks & refuses replay!
    vi.setSystemTime(now)
    phaseGFlags.enabled = false
    const t2 = convexTest({ schema, modules, transactionLimits: true })
    const folder2 = await seedFolderOnlyGraph(t2)
    const web2 = await seedPublicWebGraph({
      runtime: t2,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const web2ContentId = await publishLessonThroughRegisteredPipeline(web2)
    const web2ReadyRevision = (await t2.run(ctx => ctx.db.get(web2.sessionId)))!.revision
    await startLesson(web2, 'stage-b-p1-1-small-start-key')
    const ownerB2 = t2.withIdentity(OWNER_B)
    await ownerB2.mutation(api.users.upsertUser, {})
    await t2.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_B.tokenIdentifier, enabled: true })
    const b2FolderId = await ownerB2.mutation(api.folders.createFolder, { name: 'Owner B2 Sources' })
    const b2Void = await ownerB2.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: b2FolderId,
      title: 'Owner B2 Topic',
      idempotencyKey: 'stage-b-p1-1-void-b2',
    })
    const b2Bp = await ownerB2.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: b2Void!._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'stage-b-p1-1-bp-b2',
    })
    const b2Cand = await ownerB2.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: b2Void!._id,
      blueprintRevisionId: b2Bp!._id,
      url: SECOND_URL,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'stage-b-p1-1-cand-b2-small',
    }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }

    phaseGFlags.enabled = true
    await t2.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t2.finishAllScheduledFunctions(vi.runAllTimers)
    // 1-row batch marks folder2 and leaves web2 unmarked!
    const stepSmall = await t2.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
      batchSize: 1,
      scheduleContinuation: false,
    })
    expect(stepSmall).toMatchObject({ ok: true, enabled: true, processed: 1, hasMore: true })
    expect((await t2.run(ctx => ctx.db.get(web2ContentId)))?.publicSourceAuditStatus).toBeUndefined()

    const leaseSmall = await t2.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      sourceSnapshotId: b2Cand.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'stage-b-p1-1-small-lease',
    })
    if (leaseSmall.kind !== 'acquired') throw new Error(`Expected inline-backfilled lease acquired, got ${leaseSmall.kind}`)
    // Lesson MUST now be marked web_tracked before lease admission!
    expect((await t2.run(ctx => ctx.db.get(web2ContentId)))?.publicSourceAuditStatus).toBe('web_tracked')
    await t2.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [SECOND_URL],
      tokenIdentifier: OWNER_B.tokenIdentifier,
      fetchLeaseId: leaseSmall.leaseId,
      fetchLeaseToken: leaseSmall.leaseToken,
      reason: 'robots_denied',
      nowMs: now + 400,
    })
    // Roll back BEFORE scheduled cleanup -> web2 MUST stay suppressed (0/8 blocks) & refuse same-key start replay!
    phaseGFlags.enabled = false
    expect(await web2.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: web2.sessionId,
    })).toBeNull()
    await expect(web2.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: web2.sessionId,
      expectedSessionRevision: web2ReadyRevision,
      expectedContentRevision: 1,
      idempotencyKey: 'stage-b-p1-1-small-start-key',
    })).rejects.toThrow(/Study session is not ready/)
    expect((await folder2.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: folder2.sessionId,
    }))?.blocks.length).toBe(8)
    vi.clearAllTimers()
  }, 30_000)

  test('Stage B P1 #2: generatorVersion metadata (validated-item.v1 / equal-groups.renderer.v1) NEVER exempts genuine web lessons, while genuine server-issued pilot Equal Groups lessons remain folder_only', async () => {
    const now = 1_800_000_070_000
    for (const spoofedVersion of ['learn-v2.validated-item.v1', 'learn-v2.equal-groups.renderer.v1'] as const) {
      vi.setSystemTime(1_800_000_000_000)
      phaseGFlags.enabled = false
      const graph = await seedPublicWebGraph({
        legacyUnmarked: true,
        includeSecondUnmarkedWebSource: true,
        sourcePolicy: 'folder_plus_web',
      })
      const { leaseToken, runningRevision } = await leaseAndBeginJob(graph)
      const committed = await graph.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: graph.userId,
        jobId: graph.jobId,
        leaseToken,
        expectedRevision: runningRevision,
        candidateJson: JSON.stringify({
          ...makeCandidate(graph.snapshotId),
          generatorVersion: spoofedVersion,
        }),
        verifierDecisionsJson: makeVerifierDecisions(graph.snapshotId, graph.excerptId),
      })
      if (committed.status !== 'ready') throw new Error(`Expected ready for ${spoofedVersion}, got ${committed.status}`)
      const contentId = committed.sessionContentId
      const readyRevision = (await graph.t.run(ctx => ctx.db.get(graph.sessionId)))!.revision
      const startKey = `stage-b-p1-2-start-${spoofedVersion}`
      await startLesson(graph, startKey)
      expect((await graph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: graph.sessionId,
      }))?.blocks.length).toBe(8)

      // Enable Phase G and drain BOTH source & downstream migrations
      phaseGFlags.enabled = true
      await graph.t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      await graph.t.finishAllScheduledFunctions(vi.runAllTimers)
      await graph.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
      await graph.t.finishAllScheduledFunctions(vi.runAllTimers)

      const migratedContent = await graph.t.run(ctx => ctx.db.get(contentId))
      expect(migratedContent?.publicSourceAuditStatus, `${spoofedVersion} content status`).toBe('web_tracked')
      expect(migratedContent?.publicSourceSnapshotIds).toEqual(
        [graph.snapshotId, graph.secondSnapshotId!].sort((a, b) => String(a).localeCompare(String(b))),
      )
      const migratedReceipt = await graph.t.run(async ctx =>
        await ctx.db.query('learnPlanCommandReceipts')
          .withIndex('by_userId_and_idempotencyKey', q =>
            q.eq('userId', graph.userId).eq('idempotencyKey', startKey))
          .unique(),
      )
      expect(migratedReceipt?.publicSourceAuditStatus, `${spoofedVersion} receipt status`).toBe('web_tracked')

      // Withdraw uncited S2 -> BOTH enabled and after rollback MUST suppress 0/8 blocks & refuse same-key start replay!
      await graph.t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [SECOND_URL],
        reason: 'robots_denied',
        nowMs: now,
      })
      for (const enabled of [true, false]) {
        phaseGFlags.enabled = enabled
        expect(await graph.owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: graph.sessionId,
        }), `${spoofedVersion} enabled=${String(enabled)}`).toBeNull()
        await expect(graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: graph.sessionId,
          expectedSessionRevision: readyRevision,
          expectedContentRevision: 1,
          idempotencyKey: startKey,
        })).rejects.toThrow(/Study session is not ready/)
      }
      vi.clearAllTimers()
    }

    // Positive control: genuine server-issued pilot Equal Groups lesson (authoritative pilot tombstone + EQUAL_GROUPS_SOURCE, zero web inputs)
    // is still verified non-web (folder_only) and stays readable when Phase G is enabled and after rollback!
    phaseGFlags.enabled = false
    const pilotT = convexTest({ schema, modules, transactionLimits: true })
    const pilotOwner = pilotT.withIdentity(OWNER)
    await pilotOwner.mutation(api.users.upsertUser, {})
    await pilotT.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
    const pilotFixture = await pilotT.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId: OWNER.tokenIdentifier, name: 'Pilot Space', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', {
        userId: OWNER.tokenIdentifier, folderId, title: 'Pilot Space', pilotScoped: true, status: 'scheduled', revision: 2, createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(folderId, { pilotSpaceId: voidId })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Equal Groups', depth: 'working', assessmentContract,
      })
      await ctx.db.insert('learnPilotFolderTombstones', {
        userId: OWNER.tokenIdentifier, folderId, learningVoidId: voidId, objectiveId, creationKey: 'pilot-equal-groups-ctrl', provisionedOnly: true,
      })
      const planId = await ctx.db.insert('studyPlans', { userId: OWNER.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 1,
        blueprintRevisionId, blueprintRecordRevision: 1, status: 'accepted', timezone: 'UTC', createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
      const sessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
        status: 'ready', revision: 2, scheduledStartAt: now, timezone: 'UTC', pilotScoped: true,
      })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier, learningVoidId: voidId, origin: EQUAL_GROUPS_SOURCE.origin, externalKey: EQUAL_GROUPS_SOURCE.externalKey,
      })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', contentHash: '9'.repeat(64),
        sourceRevision: EQUAL_GROUPS_SOURCE.revision, createdAt: now,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier, sourceSnapshotId, locator: EQUAL_GROUPS_SOURCE.locator, excerpt: EQUAL_GROUPS_SOURCE.text, rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier, learningVoidId: voidId, blueprintRevisionId, studyPlanRevisionId: planRevisionId,
        studySessionId: sessionId, type: 'session_content_generation', status: 'succeeded', revision: 2, attempts: 1,
        idempotencyKey: 'pilot-eg-job', inputDigest: `sha256:${'9'.repeat(64)}`,
        dispatchSupportingSourceSnapshotIds: [sourceSnapshotId], createdAt: now, updatedAt: now,
      })
      const contentId = await ctx.db.insert('sessionContent', {
        userId: OWNER.tokenIdentifier, studySessionId: sessionId, studyPlanRevisionId: planRevisionId, blueprintRevisionId,
        objectiveId, revision: 1, status: 'published', pilotSpaceId: voidId,
        inputDigest: `sha256:${'9'.repeat(64)}`, assessmentRubricSnapshot: JSON.stringify(assessmentContract),
        generatorVersion: 'learn-v2.equal-groups.renderer.v1', createdAt: now, publishedAt: now,
      })
      for (const [order, kind] of LEARN_V2_MASTERY_LOOP_BLOCKS.entries()) {
        await ctx.db.insert('sessionContentBlocks', {
          userId: OWNER.tokenIdentifier, sessionContentId: contentId, order, kind, content: `Pilot EG ${kind}`,
        })
      }
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: OWNER.tokenIdentifier, sessionContentId: contentId, order: 0, claim: 'Equal groups rule.',
        verifierVersion: 'learn-v2.entailment.v2', confidence: 1,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: OWNER.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId: excerptId, sourceSnapshotId,
        entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 1, conflictStatus: 'clear', evidenceStatus: 'evidence_available',
      })
      return { contentId, sessionId }
    })
    phaseGFlags.enabled = true
    await pilotT.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await pilotT.finishAllScheduledFunctions(vi.runAllTimers)
    await pilotT.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    await pilotT.finishAllScheduledFunctions(vi.runAllTimers)
    const migratedPilot = await pilotT.run(ctx => ctx.db.get(pilotFixture.contentId))
    expect(migratedPilot?.publicSourceAuditStatus).toBe('folder_only')
    expect(migratedPilot?.publicSourceSnapshotIds).toBeUndefined()
  }, 30_000)

  test('Stage B Activation P2 #1: exact non-redirected HTTPS homepage passes registered fetch + accept + Mission + generation both enabled and after rollback, while redirected homepage stays refused', async () => {
    const now = 1_800_000_080_000

    const runRegisteredHomepageFlow = async (args: {
      tag: string
      submittedUrl: string
      finalUrl: string
      observedUrls: string[]
      contentHash: string
      enabledDuringCheck: boolean
      forceLegacySameUrlHasRedirectHops?: boolean
    }) => {
      phaseGFlags.enabled = true
      const t = convexTest({ schema, modules, transactionLimits: true })
      const owner = t.withIdentity(OWNER)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
      const folderId = await owner.mutation(api.folders.createFolder, { name: `Homepage Folder ${args.tag}` })
      const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: `Homepage Void ${args.tag}`,
        idempotencyKey: `hp-void-${args.tag}`,
      })
      const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
        learningVoidId: learningVoid!._id,
        expectedVoidRevision: 1,
        idempotencyKey: `hp-bp-${args.tag}`,
      })
      await t.run(async (ctx) => {
        await ctx.db.patch(blueprint!._id, { sourcePolicy: 'folder_plus_web' })
      })

      const cand = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: learningVoid!._id,
        blueprintRevisionId: blueprint!._id,
        url: args.submittedUrl,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: `hp-cand-${args.tag}`,
      }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }

      const lease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: OWNER.tokenIdentifier,
        sourceSnapshotId: cand.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `hp-fetch-${args.tag}`,
      })
      if (lease.kind !== 'acquired') throw new Error(`Expected acquired fetch lease, got ${lease.kind}`)

      const fetched = await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: OWNER.tokenIdentifier,
        sourceSnapshotId: cand.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `hp-fetch-${args.tag}`,
        leaseId: lease.leaseId,
        leaseToken: lease.leaseToken,
        requestFingerprint: lease.requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: args.finalUrl,
          observedUrls: args.observedUrls,
          publicLocator: args.finalUrl,
          license: 'CC0-1.0',
          contentHash: args.contentHash,
          contentType: 'text/html',
          wireBytes: 512,
          decodedBytes: 512,
          excerpt: 'Energy is conserved across closed thermodynamic systems.',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      }) as { recordRevision: number }

      const afterFetchSnap = (await t.run(ctx => ctx.db.get(cand.sourceSnapshotId)))!
      const evaluated = await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier: OWNER.tokenIdentifier,
        sourceSnapshotId: cand.sourceSnapshotId,
        expectedRevision: fetched.recordRevision,
        idempotencyKey: `hp-eval-${args.tag}`,
        conflictStatus: 'clear',
      }) as { recordRevision: number }

      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: cand.sourceSnapshotId,
        expectedRevision: evaluated.recordRevision,
        idempotencyKey: `hp-accept-${args.tag}`,
      })

      if (args.forceLegacySameUrlHasRedirectHops) {
        await t.run(ctx => ctx.db.patch(cand.sourceSnapshotId, { hasRedirectHops: true }))
      }

      // Wire accepted snapshot into an accepted blueprint/plan + queued generation job
      const wired = await t.run(async (ctx) => {
        const bp = (await ctx.db.get(blueprint!._id))!
        const lv = (await ctx.db.get(learningVoid!._id))!
        const excerpt = (await ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('sourceSnapshotId', cand.sourceSnapshotId))
          .unique())!
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId: OWNER.tokenIdentifier,
          blueprintRevisionId: bp._id,
          order: 0,
          title: 'Homepage conservation',
          depth: 'working',
          assessmentContract,
        })
        await ctx.db.insert('learnObjectiveSources', {
          userId: OWNER.tokenIdentifier,
          objectiveId,
          sourceSnapshotId: cand.sourceSnapshotId,
          coverage: 'strong',
        })
        await ctx.db.patch(bp._id, { status: 'accepted', recordRevision: bp.recordRevision + 1 })
        await ctx.db.patch(lv._id, { status: 'scheduled', activeBlueprintRevisionId: bp._id, revision: lv.revision + 1 })
        const planId = await ctx.db.insert('studyPlans', {
          userId: OWNER.tokenIdentifier, learningVoidId: lv._id, revision: 1, createdAt: now,
        })
        const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId: OWNER.tokenIdentifier, studyPlanId: planId, learningVoidId: lv._id, revision: 1, recordRevision: 1,
          status: 'accepted', blueprintRevisionId: bp._id, blueprintRecordRevision: bp.recordRevision + 1,
          timezone: 'America/Toronto', createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
        const sessionId = await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId,
          status: 'planned', revision: 1, scheduledStartAt: now, timezone: 'America/Toronto',
        })
        const jobId = await ctx.db.insert('learnJobs', {
          userId: OWNER.tokenIdentifier, learningVoidId: lv._id, blueprintRevisionId: bp._id,
          studyPlanRevisionId: planRevisionId, studySessionId: sessionId, type: 'session_content_generation',
          status: 'queued', revision: 1, idempotencyKey: `hp-job-${args.tag}`,
          inputDigest: `sha256:${args.contentHash}`, expectedVoidRevision: lv.revision + 1,
          expectedBlueprintRecordRevision: bp.recordRevision + 1, expectedSessionRevision: 1,
          attempts: 0, providerModel: 'openai/gpt-5.4-mini',
          dispatchSupportingSourceSnapshotIds: [cand.sourceSnapshotId],
          publicSourceAuditStatus: 'web_tracked',
          createdAt: now, updatedAt: now,
        })
        return { voidId: lv._id, sessionId, jobId, excerptId: excerpt._id }
      })

      phaseGFlags.enabled = args.enabledDuringCheck
      const mission = await owner.query(api.learnV2Journey.getMission, { learningVoidId: wired.voidId })
      const leaseJob = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: wired.jobId,
        expectedRevision: 1,
      })
      if (leaseJob.kind !== 'leased') throw new Error(`Expected leased job, got ${leaseJob.kind}`)
      const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: wired.jobId,
        leaseToken: leaseJob.leaseToken,
        expectedRevision: leaseJob.revision,
      })
      if (begun.status !== 'running') throw new Error(`Expected running job, got ${begun.status}`)

      return {
        t,
        owner,
        snapshotId: cand.sourceSnapshotId,
        afterFetchSnap,
        mission,
        sessionId: wired.sessionId,
        jobId: wired.jobId,
        excerptId: wired.excerptId,
        leaseToken: leaseJob.leaseToken,
        runningRevision: begun.revision,
      }
    }

    // 1. Exact non-redirected HTTPS homepage (`https://example.org/`) passes BOTH enabled and after rollback!
    for (const enabled of [true, false]) {
      const okFlow = await runRegisteredHomepageFlow({
        tag: `valid-enabled-${String(enabled)}`,
        submittedUrl: 'https://example.org/',
        finalUrl: 'https://example.org/',
        observedUrls: ['https://example.org/'],
        contentHash: '5'.repeat(64),
        enabledDuringCheck: enabled,
      })
      expect(okFlow.afterFetchSnap.publicAccess?.hops).toHaveLength(2)
      expect(okFlow.afterFetchSnap.hasRedirectHops).toBeUndefined()
      expect(okFlow.mission?.sources.counts.accepted).toBe(1)
      expect(okFlow.mission?.sources.counts.unavailable).toBe(0)
      const genInput = await okFlow.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: okFlow.jobId,
        leaseToken: okFlow.leaseToken,
        expectedRevision: okFlow.runningRevision,
      })
      expect(genInput.sources).toHaveLength(1)
      const committed = await okFlow.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: okFlow.jobId,
        leaseToken: okFlow.leaseToken,
        expectedRevision: okFlow.runningRevision,
        candidateJson: JSON.stringify(makeCandidate(okFlow.snapshotId)),
        verifierDecisionsJson: makeVerifierDecisions(okFlow.snapshotId, okFlow.excerptId),
      })
      expect(committed.status).toBe('ready')
      const content = await okFlow.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: okFlow.sessionId,
      })
      expect(content?.blocks.length).toBe(8)
    }

    // 2. Backwards compatibility: legacy non-redirected homepage snapshot with 2 same-URL grants + legacy `hasRedirectHops: true` ALSO passes!
    const legacySameUrlFlow = await runRegisteredHomepageFlow({
      tag: 'legacy-same-url-2grants',
      submittedUrl: 'https://example.org/',
      finalUrl: 'https://example.org/',
      observedUrls: ['https://example.org/'],
      contentHash: '6'.repeat(64),
      enabledDuringCheck: true,
      forceLegacySameUrlHasRedirectHops: true,
    })
    expect(legacySameUrlFlow.mission?.sources.counts.accepted).toBe(1)
    expect(legacySameUrlFlow.mission?.sources.counts.unavailable).toBe(0)
    const legacyGenInput = await legacySameUrlFlow.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: legacySameUrlFlow.jobId,
      leaseToken: legacySameUrlFlow.leaseToken,
      expectedRevision: legacySameUrlFlow.runningRevision,
    })
    expect(legacyGenInput.sources).toHaveLength(1)

    // 3. Negative control: genuinely redirected homepage (`https://example.org/old -> https://example.org/`) MUST remain refused BOTH enabled and after rollback!
    for (const enabled of [true, false]) {
      const badFlow = await runRegisteredHomepageFlow({
        tag: `redirected-enabled-${String(enabled)}`,
        submittedUrl: 'https://example.org/old',
        finalUrl: 'https://example.org/',
        observedUrls: ['https://example.org/old', 'https://example.org/'],
        contentHash: '7'.repeat(64),
        enabledDuringCheck: enabled,
      })
      expect(badFlow.afterFetchSnap.hasRedirectHops).toBe(true)
      expect(badFlow.mission?.sources.counts.accepted).toBe(0)
      expect(badFlow.mission?.sources.counts.unavailable).toBe(1)
      await expect(badFlow.t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: badFlow.jobId,
        leaseToken: badFlow.leaseToken,
        expectedRevision: badFlow.runningRevision,
      })).rejects.toThrow(/evidence_unavailable/)
    }
  }, 30_000)

  test('Stage B Activation P2 #2: default downstream migration drains 32 dense legacy lessons (16 claims × 8 distinct excerpt-only supports each) cleanly via continuation while keeping EVERY transaction well below 4,096 ranges', async () => {
    const now = 1_800_000_090_000
    const DENSE_LESSON_COUNT = 32
    const CLAIMS_PER_LESSON = 16
    const SUPPORTS_PER_CLAIM = 8

    const seedDense32Lessons = async () => {
      phaseGFlags.enabled = false
      const t = convexTest({ schema, modules, transactionLimits: true })
      const graph = await seedPublicWebGraph({
        runtime: t,
        legacyUnmarked: true,
        sourcePolicy: 'folder_plus_web',
      })
      const lessonContentIds = await t.run(async (ctx) => {
        // Seed 128 distinct excerpts on the web snapshot so every claim×support lookup hits a distinct excerpt doc (worst-case range load!).
        const excerptIds: Id<'learnSourceExcerpts'>[] = []
        for (let e = 0; e < CLAIMS_PER_LESSON * SUPPORTS_PER_CLAIM; e++) {
          excerptIds.push(await ctx.db.insert('learnSourceExcerpts', {
            userId: graph.userId,
            sourceSnapshotId: graph.snapshotId,
            locator: `${FETCHED_URL}#sec-${e}`,
            privateLocator: FETCHED_URL,
            excerpt: `Dense excerpt ${e}: energy conservation evidence.`,
            rightsStatus: 'permitted',
            trustClassification: 'untrusted_source_data',
          }))
        }
        const contentIds: Id<'sessionContent'>[] = []
        for (let l = 0; l < DENSE_LESSON_COUNT; l++) {
          const sessionId = await ctx.db.insert('studySessions', {
            userId: graph.userId,
            studyPlanRevisionId: graph.planRevisionId,
            primaryObjectiveId: graph.objectiveId,
            status: 'ready',
            revision: 2,
            scheduledStartAt: now + l,
            timezone: 'America/Toronto',
          })
          await ctx.db.insert('learnJobs', {
            userId: graph.userId,
            learningVoidId: graph.voidId,
            blueprintRevisionId: graph.blueprintRevisionId,
            studyPlanRevisionId: graph.planRevisionId,
            studySessionId: sessionId,
            type: 'session_content_generation',
            status: 'succeeded',
            revision: 2,
            attempts: 1,
            idempotencyKey: `dense-job-${l}`,
            inputDigest: `sha256:${String(l).padStart(64, '0')}`,
            dispatchSupportingSourceSnapshotIds: [graph.snapshotId],
            createdAt: now + l,
            updatedAt: now + l,
          })
          const contentId = await ctx.db.insert('sessionContent', {
            userId: graph.userId,
            studySessionId: sessionId,
            studyPlanRevisionId: graph.planRevisionId,
            blueprintRevisionId: graph.blueprintRevisionId,
            objectiveId: graph.objectiveId,
            revision: 1,
            status: 'published',
            inputDigest: `sha256:${String(l).padStart(64, '0')}`,
            assessmentRubricSnapshot: JSON.stringify(assessmentContract),
            generatorVersion: 'learn-v2.session-content.v1',
            createdAt: now + l,
            publishedAt: now + l,
          })
          contentIds.push(contentId)
          for (let c = 0; c < CLAIMS_PER_LESSON; c++) {
            const claimId = await ctx.db.insert('sessionContentClaims', {
              userId: graph.userId,
              sessionContentId: contentId,
              order: c,
              claim: `Dense lesson ${l} claim ${c}.`,
              verifierVersion: 'learn-v2.entailment.v2',
              confidence: 0.9,
            })
            for (let s = 0; s < SUPPORTS_PER_CLAIM; s++) {
              // Excerpt-only support (sourceSnapshotId omitted -> forces ctx.db.get(support.sourceExcerptId)!)
              await ctx.db.insert('learnClaimSupports', {
                userId: graph.userId,
                sessionContentClaimId: claimId,
                sourceExcerptId: excerptIds[c * SUPPORTS_PER_CLAIM + s]!,
                entailment: 'entailed',
                verifierVersion: 'learn-v2.entailment.v2',
                confidence: 0.9,
                conflictStatus: 'clear',
                evidenceStatus: 'evidence_available',
              })
            }
          }
        }
        return contentIds
      })
      return { t, graph, lessonContentIds }
    }

    // 1. Measure exact per-transaction databaseQueries.used across EVERY default-batch step until completion!
    const metered = await seedDense32Lessons()
    phaseGFlags.enabled = true
    const batches: Array<{ processed: number, backfilledWebContent: number, hasMore: boolean, ranges: number }> = []
    let guard = 0
    while (guard < 32) {
      guard++
      const step = await metered.t.mutation(async (ctx) => {
        const res = await ctx.runMutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
          scheduleContinuation: false,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, ranges: m.databaseQueries.used }
      })
      if (!step.res.ok) throw new Error(`Expected ok backfill step, got ${JSON.stringify(step.res)}`)
      batches.push({
        processed: step.res.processed,
        backfilledWebContent: step.res.backfilledWebContent,
        hasMore: step.res.hasMore,
        ranges: step.ranges,
      })
      expect(step.ranges).toBeLessThan(2_500)
      expect(step.ranges).toBeLessThan(4_096)
      if (!step.res.hasMore) break
    }
    expect(batches.length).toBeGreaterThanOrEqual(2)
    expect(batches.reduce((sum, b) => sum + b.backfilledWebContent, 0)).toBe(DENSE_LESSON_COUNT)
    for (const contentId of metered.lessonContentIds) {
      const row = await metered.t.run(ctx => ctx.db.get(contentId))
      expect(row?.publicSourceAuditStatus).toBe('web_tracked')
      expect(row?.publicSourceSnapshotIds).toEqual([metered.graph.snapshotId])
    }

    // 2. Also verify single default-arg `{}` call auto-schedules continuations and drains all 32 dense lessons under transactionLimits: true!
    const autoDrain = await seedDense32Lessons()
    phaseGFlags.enabled = true
    const firstBatch = await autoDrain.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    expect(firstBatch).toMatchObject({ ok: true, enabled: true, hasMore: true, continuationScheduled: true })
    await autoDrain.t.finishAllScheduledFunctions(vi.runAllTimers)
    const remainingUnmarked = await autoDrain.t.run(async (ctx) => {
      const rows = await ctx.db.query('sessionContent')
        .withIndex('by_status_and_publicSourceAuditStatus', q =>
          q.eq('status', 'published').eq('publicSourceAuditStatus', undefined))
        .collect()
      return { unmarked: rows.length, overflow: await hasPendingPhaseGDownstreamBackfillOverflow(ctx) }
    })
    expect(remainingUnmarked).toEqual({ unmarked: 0, overflow: false })
    for (const contentId of autoDrain.lessonContentIds) {
      const row = await autoDrain.t.run(ctx => ctx.db.get(contentId))
      expect(row?.publicSourceAuditStatus).toBe('web_tracked')
      expect(row?.publicSourceSnapshotIds).toEqual([autoDrain.graph.snapshotId])
    }
    vi.clearAllTimers()
  }, 60_000)

  test('Stage B R2 P1: interrupted downstream lesson/receipt migration stays suppressed after rollback and scheduled cleanup across immediate, deferred, and carried-fetch timings while keeping ordinary all-off parity', async () => {
    const now = 1_800_000_100_000

    type MigrationMode = 'complete_migration' | 'interrupted_lesson' | 'interrupted_receipt_only'
    type WithdrawalPath =
      | 'immediate_orchestrated'
      | 'deferred_commit_orchestrated'
      | 'deferred_release_lease'
      | 'direct_failure_commit'

    const assertReplayRefused = async (
      owner: ReturnType<TestConvex<typeof schema>['withIdentity']>,
      studySessionId: Id<'studySessions'>,
      expectedSessionRevision: number,
      idempotencyKey: string,
      label: string,
      allowBackfillDenial = false,
    ) => {
      try {
        const res = await owner.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId,
          expectedSessionRevision,
          expectedContentRevision: 1,
          idempotencyKey,
        })
        expect(res, `${label} must never return in_progress`).toMatchObject({
          status: 'unavailable',
          reasonCode: 'evidence_unavailable',
        })
      }
      catch (error) {
        const pattern = allowBackfillDenial
          ? /Study session is not ready|Downstream public-source provenance backfill is required/
          : /Study session is not ready/
        expect(String(error), `${label} refusal error`).toMatch(pattern)
      }
    }

    const runCarriedFetchScenario = async (scenario: {
      tag: string
      mode: MigrationMode
      withdrawalPath: WithdrawalPath
      overflowFillers: boolean
    }) => {
      vi.setSystemTime(now)
      phaseGFlags.enabled = false
      const t = convexTest({ schema, modules, transactionLimits: true })
      const folderControl = await seedFolderOnlyGraph(t)
      const legacyWeb = await seedPublicWebGraph({
        runtime: t,
        legacyUnmarked: true,
        includeSecondUnmarkedWebSource: true,
        sourcePolicy: 'folder_plus_web',
      })
      const legacyContentId = await publishLessonThroughRegisteredPipeline(legacyWeb)
      const legacyReadyRevision = (await t.run(ctx => ctx.db.get(legacyWeb.sessionId)))!.revision
      const startKey = `r2-p1-start-${scenario.tag}`
      await startLesson(legacyWeb, startKey)
      expect((await legacyWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: legacyWeb.sessionId,
      }))?.blocks.length).toBe(8)

      // Seed Owner B with a candidate for SECOND_URL (uncited input to Owner A's started lesson)
      const ownerB = t.withIdentity(OWNER_B)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_B.tokenIdentifier, enabled: true })
      const bFolderId = await ownerB.mutation(api.folders.createFolder, { name: `Owner B ${scenario.tag}` })
      const bVoid = await ownerB.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId: bFolderId,
        title: `Owner B Void ${scenario.tag}`,
        idempotencyKey: `r2-p1-bvoid-${scenario.tag}`,
      })
      const bBp = await ownerB.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
        learningVoidId: bVoid!._id,
        expectedVoidRevision: 1,
        idempotencyKey: `r2-p1-bbp-${scenario.tag}`,
      })
      const bCand = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: bVoid!._id,
        blueprintRevisionId: bBp!._id,
        url: SECOND_URL,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: `r2-p1-bcand-${scenario.tag}`,
      }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }

      if (scenario.overflowFillers) {
        // Place 17 unmarked filler rows in Owner B's SEPARATE void so Owner A's
        // void-scoped protection cannot touch them and global inline backfill
        // genuinely hits >16 overflow!
        await t.run(async (ctx) => {
          const fillerObjId = await ctx.db.insert('learnObjectives', {
            userId: OWNER_B.tokenIdentifier,
            blueprintRevisionId: bBp!._id,
            order: 0,
            title: 'Filler Objective',
            depth: 'working',
            assessmentContract,
          })
          const fillerPlanId = await ctx.db.insert('studyPlans', {
            userId: OWNER_B.tokenIdentifier,
            learningVoidId: bVoid!._id,
            revision: 1,
            createdAt: now,
          })
          const fillerPlanRevId = await ctx.db.insert('studyPlanRevisions', {
            userId: OWNER_B.tokenIdentifier,
            studyPlanId: fillerPlanId,
            learningVoidId: bVoid!._id,
            revision: 1,
            recordRevision: 1,
            status: 'accepted',
            blueprintRevisionId: bBp!._id,
            blueprintRecordRevision: 1,
            timezone: 'America/Toronto',
            createdAt: now,
            updatedAt: now,
          })
          const fillerSessionId = await ctx.db.insert('studySessions', {
            userId: OWNER_B.tokenIdentifier,
            studyPlanRevisionId: fillerPlanRevId,
            primaryObjectiveId: fillerObjId,
            status: 'ready',
            revision: 1,
            scheduledStartAt: now,
            timezone: 'America/Toronto',
          })
          if (scenario.mode === 'interrupted_receipt_only') {
            for (let i = 0; i < 17; i++) {
              await ctx.db.insert('learnPlanCommandReceipts', {
                userId: OWNER_B.tokenIdentifier,
                learningVoidId: bVoid!._id,
                idempotencyKey: `r2-p1-filler-receipt-${scenario.tag}-${i}`,
                command: 'startStudySession',
                requestFingerprint: `fp-${i}`,
                response: JSON.stringify({ status: 'in_progress', sessionContentId: folderControl.sessionContentId, sessionContentRevision: 1 }),
                createdAt: now + i,
              })
            }
          }
          else {
            for (let i = 0; i < 17; i++) {
              await ctx.db.insert('sessionContent', {
                userId: OWNER_B.tokenIdentifier,
                studySessionId: fillerSessionId,
                studyPlanRevisionId: fillerPlanRevId,
                blueprintRevisionId: bBp!._id,
                objectiveId: fillerObjId,
                revision: 500 + i,
                status: 'published',
                createdAt: now + i,
                publishedAt: now + i,
              })
            }
          }
        })
      }

      const activateAndRunMigration = async () => {
        phaseGFlags.enabled = true
        await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
        await t.finishAllScheduledFunctions(vi.runAllTimers)

        if (scenario.mode === 'complete_migration') {
          await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
          await t.finishAllScheduledFunctions(vi.runAllTimers)
          const migratedContent = await t.run(ctx => ctx.db.get(legacyContentId))
          expect(migratedContent?.publicSourceAuditStatus, `${scenario.tag} control content`).toBe('web_tracked')
          return
        }

        if (scenario.mode === 'interrupted_lesson') {
          // Process 1 row (folderControl) with scheduled continuation pending, leaving Owner A's legacyWeb unmarked!
          const step = await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
            batchSize: 1,
            scheduleContinuation: true,
          })
          expect(step).toMatchObject({ ok: true, enabled: true, processed: 1, hasMore: true, continuationScheduled: true })
          const pendingContent = await t.run(ctx => ctx.db.get(legacyContentId))
          expect(pendingContent?.publicSourceAuditStatus, `${scenario.tag} lesson pending`).toBeUndefined()
          return
        }

        // interrupted_receipt_only: mark folderControl + legacyWeb lesson (2 rows), leaving Owner A's start receipt unmarked!
        const step = await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
          batchSize: 2,
          scheduleContinuation: true,
        })
        expect(step).toMatchObject({ ok: true, enabled: true, processed: 2, hasMore: true, continuationScheduled: true })
        const contentRow = await t.run(ctx => ctx.db.get(legacyContentId))
        const receiptRow = await t.run(async ctx =>
          await ctx.db.query('learnPlanCommandReceipts')
            .withIndex('by_userId_and_idempotencyKey', q =>
              q.eq('userId', legacyWeb.userId).eq('idempotencyKey', startKey))
            .unique(),
        )
        expect(contentRow?.publicSourceAuditStatus, `${scenario.tag} receipt-only content marked`).toBe('web_tracked')
        expect(receiptRow?.publicSourceAuditStatus, `${scenario.tag} receipt pending`).toBeUndefined()
      }

      // Execute Owner B's carried fetch through registered orchestrateSourceFetch (or direct commitFetchResult failure branch)!
      let activated = false
      let sawImmediateWithdrawal = false
      let sawDeferredCommit = false
      let sawDeferredRelease = false
      if (scenario.withdrawalPath === 'direct_failure_commit') {
        const offLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
          tokenIdentifier: OWNER_B.tokenIdentifier,
          sourceSnapshotId: bCand.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `r2-p1-fetch-${scenario.tag}`,
        })
        if (offLease.kind !== 'acquired') throw new Error(`Expected off-mode lease acquired, got ${offLease.kind}`)
        await activateAndRunMigration()
        const committed = await t.mutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier: OWNER_B.tokenIdentifier,
          sourceSnapshotId: bCand.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `r2-p1-fetch-${scenario.tag}`,
          leaseId: offLease.leaseId,
          leaseToken: offLease.leaseToken,
          requestFingerprint: offLease.requestFingerprint,
          result: {
            kind: 'failure',
            reason: 'robots_denied',
            observedUrls: [SECOND_URL],
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          },
        })
        expect(committed).toMatchObject({ status: 'unavailable', unavailableReason: 'robots_denied' })
      }
      else {
        const actionCtx = {
          auth: { getUserIdentity: async () => OWNER_B },
          runQuery: (ref: Parameters<typeof ownerB.query>[0], args: Record<string, unknown>) =>
            ownerB.query(ref, args as never),
          runMutation: async (ref: Parameters<typeof ownerB.mutation>[0], args: Record<string, unknown>) => {
            const fnName = getFunctionName(ref as never)
            if (fnName === 'learnPhaseGSearch:invalidateSharedPublicSourceRights') {
              sawImmediateWithdrawal = true
            }
            if (scenario.withdrawalPath === 'deferred_commit_orchestrated' && fnName === 'learnV2Sources:commitFetchResult' && !activated) {
              activated = true
              sawDeferredCommit = true
              await activateAndRunMigration()
            }
            if (scenario.withdrawalPath === 'deferred_release_lease' && fnName === 'learnV2Sources:releaseFetchLease' && !activated) {
              activated = true
              sawDeferredRelease = true
              await activateAndRunMigration()
            }
            return await ownerB.mutation(ref, args as never)
          },
        }

        const fetchOutcome = await orchestrateSourceFetch(actionCtx as never, {
          sourceSnapshotId: bCand.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `r2-p1-fetch-${scenario.tag}`,
        }, async (_url, options) => {
          // Lease was acquired while Phase G was OFF (carried fetch!)
          expect(options?.phaseGWithdrawalClassification).toBeUndefined()
          if (scenario.withdrawalPath === 'immediate_orchestrated') {
            activated = true
            await activateAndRunMigration()
            throw new SafeFetchError('robots_denied', false, [SECOND_URL])
          }
          if (scenario.withdrawalPath === 'deferred_commit_orchestrated') {
            // Fetch fails while Phase G is STILL OFF -> orchestrateSourceFetch skips immediate withdrawal
            // and passes deferredWithdrawal to commitFetchResult, where Phase G activates mid-flight!
            throw new SafeFetchError('robots_denied', false, [SECOND_URL])
          }
          // deferred_release_lease: retryable fetch error carrying definitive withdrawal URLs while Phase G is OFF ->
          // finally invokes releaseFetchLease after Phase G activates!
          throw new SafeFetchError('network_failure', true, [SECOND_URL], 'robots_denied', [SECOND_URL])
        })

        if (scenario.withdrawalPath === 'immediate_orchestrated') {
          expect(sawImmediateWithdrawal).toBe(true)
          expect(fetchOutcome).toMatchObject({ status: 'unavailable', unavailableReason: 'robots_denied' })
        }
        else if (scenario.withdrawalPath === 'deferred_commit_orchestrated') {
          expect(sawImmediateWithdrawal).toBe(false)
          expect(sawDeferredCommit).toBe(true)
          expect(fetchOutcome).toMatchObject({ status: 'unavailable', unavailableReason: 'robots_denied' })
        }
        else {
          expect(sawImmediateWithdrawal).toBe(false)
          expect(sawDeferredRelease).toBe(true)
          expect(fetchOutcome).toMatchObject({ ok: false, retryable: true })
        }
      }

      if (scenario.overflowFillers) {
        // Confirm global migration overflow genuinely persisted (17 unrelated fillers in Owner B's void
        // stayed unmarked) while Owner A's affected lesson & start receipt were durably protected!
        const overflowStillActive = await t.run(ctx => hasPendingPhaseGDownstreamBackfillOverflow(ctx))
        expect(overflowStillActive, `${scenario.tag} global overflow active`).toBe(true)
      }

      // Checkpoint 1 (Phase G enabled, pre-drain): 0 blocks & replay refused!
      phaseGFlags.enabled = true
      expect(await legacyWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: legacyWeb.sessionId,
      }), `${scenario.tag} enabled blocks`).toBeNull()
      await assertReplayRefused(
        legacyWeb.owner,
        legacyWeb.sessionId,
        legacyReadyRevision,
        startKey,
        `${scenario.tag} enabled replay`,
        scenario.overflowFillers,
      )
      if (!scenario.overflowFillers) {
        expect((await folderControl.owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: folderControl.sessionId,
        }))?.blocks.length).toBe(8)
      }

      // Checkpoint 2 (Immediately after rollback to all-false, pre-drain): 0 blocks & replay refused!
      phaseGFlags.enabled = false
      expect(await legacyWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: legacyWeb.sessionId,
      }), `${scenario.tag} rollback pre-drain blocks`).toBeNull()
      await assertReplayRefused(legacyWeb.owner, legacyWeb.sessionId, legacyReadyRevision, startKey, `${scenario.tag} rollback pre-drain replay`)
      expect((await folderControl.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: folderControl.sessionId,
      }))?.blocks.length).toBe(8)

      // Checkpoint 3 (After scheduled cleanup runs under rollback all-false): 0 blocks & replay refused!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await legacyWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: legacyWeb.sessionId,
      }), `${scenario.tag} rollback post-cleanup blocks`).toBeNull()
      await assertReplayRefused(legacyWeb.owner, legacyWeb.sessionId, legacyReadyRevision, startKey, `${scenario.tag} rollback post-cleanup replay`)
      expect((await folderControl.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: folderControl.sessionId,
      }))?.blocks.length).toBe(8)
      vi.clearAllTimers()
    }

    // 1. Complete migration control
    await runCarriedFetchScenario({
      tag: 'control-complete',
      mode: 'complete_migration',
      withdrawalPath: 'immediate_orchestrated',
      overflowFillers: false,
    })

    // 2. Interrupted lesson migration: immediate, deferred commit, deferred release, and direct failure commit × small AND >16 overflow!
    for (const withdrawalPath of ['immediate_orchestrated', 'deferred_commit_orchestrated', 'deferred_release_lease', 'direct_failure_commit'] as const) {
      for (const overflowFillers of [false, true]) {
        await runCarriedFetchScenario({
          tag: `lesson-${withdrawalPath}-ovf-${String(overflowFillers)}`,
          mode: 'interrupted_lesson',
          withdrawalPath,
          overflowFillers,
        })
      }
    }

    // 3. Interrupted receipt-only migration: immediate, deferred commit, deferred release, and direct failure commit × small AND >16 overflow!
    for (const withdrawalPath of ['immediate_orchestrated', 'deferred_commit_orchestrated', 'deferred_release_lease', 'direct_failure_commit'] as const) {
      for (const overflowFillers of [false, true]) {
        await runCarriedFetchScenario({
          tag: `receipt-${withdrawalPath}-ovf-${String(overflowFillers)}`,
          mode: 'interrupted_receipt_only',
          withdrawalPath,
          overflowFillers,
        })
      }
    }

    // 4. High-cardinality withdrawn void (>64 receipts in the SAME void) schedules bounded rollback-safe continuation
    //    that completes post-rollback under transactionLimits: true, while global backfill while off stays 0/0/0/0!
    vi.setSystemTime(now)
    phaseGFlags.enabled = false
    const bigVoidT = convexTest({ schema, modules, transactionLimits: true })
    const bigVoidWeb = await seedPublicWebGraph({
      runtime: bigVoidT,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    await publishLessonThroughRegisteredPipeline(bigVoidWeb)
    const bigVoidReadyRev = (await bigVoidT.run(ctx => ctx.db.get(bigVoidWeb.sessionId)))!.revision
    // Insert 68 non-start plan receipts BEFORE the actual startStudySession receipt so receipt #69 sits past INLINE_RECEIPT_LIMIT=64!
    await bigVoidT.run(async (ctx) => {
      for (let i = 0; i < 68; i++) {
        await ctx.db.insert('learnPlanCommandReceipts', {
          userId: bigVoidWeb.userId,
          learningVoidId: bigVoidWeb.voidId,
          idempotencyKey: `big-void-nonstart-${i}`,
          command: 'generateStudyPlan',
          requestFingerprint: `fp-nonstart-${i}`,
          response: JSON.stringify({ status: 'ok' }),
          createdAt: now + i,
        })
      }
    })
    await startLesson(bigVoidWeb, 'big-void-tail-start-key')
    phaseGFlags.enabled = true
    await bigVoidT.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await bigVoidT.finishAllScheduledFunctions(vi.runAllTimers)
    // Withdraw S2 WITHOUT running global downstream backfill first -> inline scan hits 64+1 receipts and schedules rollback-safe continuation!
    await bigVoidT.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [SECOND_URL],
      reason: 'robots_denied',
      nowMs: now + 500,
    })
    phaseGFlags.enabled = false
    await bigVoidT.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await bigVoidWeb.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: bigVoidWeb.sessionId,
    })).toBeNull()
    await assertReplayRefused(bigVoidWeb.owner, bigVoidWeb.sessionId, bigVoidReadyRev, 'big-void-tail-start-key', 'big-void post-continuation replay')
    // Global backfill with {} while off STILL returns phase_g_disabled with exact 0/0/0/0 DB ops!
    const offGlobal = await bigVoidT.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
      const m = await ctx.meta.getTransactionMetrics()
      return { result, ranges: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
    })
    expect(offGlobal).toEqual({
      result: { ok: false, enabled: false, reason: 'phase_g_disabled' },
      ranges: 0,
      docs: 0,
      writes: 0,
    })

    // 5. Ordinary all-off control: no Phase G activation / no withdrawal -> exact 0/0/0/0/0 parity on read & start replay!
    const measureOrdinaryAllOff = async (withUnrelatedSharedRow: boolean) => {
      phaseGFlags.enabled = false
      const offT = convexTest({ schema, modules, transactionLimits: true })
      const graph = await seedPublicWebGraph({
        runtime: offT,
        legacyUnmarked: true,
        includeSecondUnmarkedWebSource: true,
        sourcePolicy: 'folder_plus_web',
      })
      await publishLessonThroughRegisteredPipeline(graph)
      const readyRev = (await offT.run(ctx => ctx.db.get(graph.sessionId)))!.revision
      await startLesson(graph, 'ordinary-all-off-start')
      if (withUnrelatedSharedRow) {
        await offT.run(async (ctx) => {
          await withdrawObservedPublicAccess(ctx, { urls: ['https://unrelated-offmode.example.org/doc'], reason: 'robots_denied', now })
        })
      }
      const readMetrics = await graph.owner.query(async (ctx) => {
        const dto = await ctx.runQuery(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          blocks: dto?.blocks.length ?? 0,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
          writes: m.documentsWritten.used,
        }
      })
      const replayMetrics = await graph.owner.mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: graph.sessionId,
          expectedSessionRevision: readyRev,
          expectedContentRevision: 1,
          idempotencyKey: 'ordinary-all-off-start',
        })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          status: res.status,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
          writes: m.documentsWritten.used,
        }
      })
      return { readMetrics, replayMetrics }
    }
    const allOffClean = await measureOrdinaryAllOff(false)
    const allOffWithShared = await measureOrdinaryAllOff(true)
    expect(allOffClean.readMetrics.blocks).toBe(8)
    expect(allOffClean.replayMetrics.status).toBe('in_progress')
    expect(allOffWithShared).toEqual(allOffClean)
    vi.clearAllTimers()
  }, 90_000)

  test('Stage B R2 P2: commitDiscoveryDeliveryAuthority and verifyDiscoveryDeliveryAuthority enforce both source and downstream migration gates before help admission or folderless persistence', async () => {
    const now = 1_800_000_120_000
    vi.setSystemTime(now)

    const seedFolderlessDeliveryFixture = async (tag: string, pendingKind: 'none' | 'downstream_17' | 'source_17') => {
      phaseGFlags.enabled = false
      const t = convexTest({ schema, modules, transactionLimits: true })
      const base = await seedPublicWebGraph({
        runtime: t,
        legacyUnmarked: true,
        sourcePolicy: 'folder_plus_web',
      })
      const owner = base.owner

      // Complete base migrations first so only the explicitly requested pending kind remains
      phaseGFlags.enabled = true
      await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Admit a verified shared public source so candidate pins are live and valid
      const candidateUrl = `https://discovery-gate.example.org/${tag}`
      const candidateHash = 'c'.repeat(64)
      const stored = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: candidateUrl,
        publicLocator: candidateUrl,
        title: `Discovery Gate Source ${tag}`,
        attribution: 'Open Textbooks',
        license: 'CC0-1.0',
        rightsProvenance: 'html_license',
        contentHash: candidateHash,
        contentType: 'text/html',
        verifiedExcerpt: 'Conservation of energy holds for every closed thermodynamic system.',
        nowMs: now,
      })
      if (stored.kind !== 'stored' && stored.kind !== 'updated') {
        throw new Error(`Expected stored shared source, got ${stored.kind}`)
      }

      // Create an active folderless void at revision 1 via the registered mutation
      // (simulating an in-flight carried discovery run).
      const createdVoid = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: `Folderless ${tag}`,
        familiarity: 'First time seeing this',
        focus: 'Understand conservation of energy',
      })
      if (!createdVoid.enabled || !createdVoid.voidId) {
        throw new Error(`Expected created folderless void for ${tag}`)
      }
      const folderlessVoidId = createdVoid.voidId
      expect(createdVoid.revision).toBe(1)

      if (pendingKind === 'downstream_17') {
        await t.run(async (ctx) => {
          for (let i = 0; i < 17; i++) {
            await ctx.db.insert('sessionContent', {
              userId: OWNER.tokenIdentifier,
              studySessionId: base.sessionId,
              studyPlanRevisionId: base.planRevisionId,
              blueprintRevisionId: base.blueprintRevisionId,
              objectiveId: base.objectiveId,
              revision: 700 + i,
              status: 'published',
              createdAt: now + i,
              publishedAt: now + i,
            })
          }
        })
      }
      else if (pendingKind === 'source_17') {
        await t.run(async (ctx) => {
          for (let i = 0; i < 17; i++) {
            const url = `https://unindexed-snap.example.org/${tag}-${i}`
            const identityId = await ctx.db.insert('learnSourceIdentities', {
              userId: OWNER.tokenIdentifier,
              learningVoidId: base.voidId,
              origin: 'user_url',
              externalKey: `url:${url}`,
              canonicalUrl: url,
              publicLocator: url,
              privateLocator: url,
              title: `Unindexed ${i}`,
            })
            await ctx.db.insert('learnSourceSnapshots', {
              userId: OWNER.tokenIdentifier,
              sourceIdentityId: identityId,
              learningVoidId: base.voidId,
              blueprintRevisionId: base.blueprintRevisionId,
              revision: 1,
              recordRevision: 1,
              status: 'user_accepted',
              effectiveStatus: 'user_accepted',
              rightsStatus: 'permitted',
              conflictStatus: 'clear',
              publicLocator: url,
              privateLocator: url,
              contentHash: String(i).padStart(64, 'a'),
              trustClassification: 'untrusted_source_data',
              fetchedAt: now + i,
              createdAt: now + i,
            })
          }
        })
      }

      const teachingScope = {
        kind: 'folderless_first_lesson' as const,
        folderlessVoidId,
        expectedVoidRevision: 1,
      }
      const deliveryArgs = {
        tokenIdentifier: OWNER.tokenIdentifier,
        teachingScope,
        idempotencyKey: `r2-p2-delivery-${tag}`,
        acceptedSnapshotPins: [],
        deliverHelp: true,
        folderlessDelivery: {
          stage: 'lesson' as const,
          candidates: [{
            canonicalUrl: candidateUrl,
            representationKey: stored.representationKey,
            rightsRevision: stored.rightsRevision,
            grants: stored.grants,
            publicLocator: candidateUrl,
            title: `Discovery Gate Source ${tag}`,
            attribution: 'Open Textbooks',
            license: 'CC0-1.0',
            rightsStatus: 'permitted' as const,
            rightsProvenance: 'html_license' as const,
            verifiedContentHash: candidateHash,
            verifiedContentType: 'text/html' as const,
            verifiedExcerpt: 'Conservation of energy holds for every closed thermodynamic system.',
          }],
        },
        nowMs: now + 100,
      }

      const inspectPersisted = () => t.run(async (ctx) => {
        const voidRow = await ctx.db.get(folderlessVoidId)
        const sources = await ctx.db.query('phaseGFolderlessSources')
          .withIndex('by_userId_and_folderlessVoidId', q =>
            q.eq('userId', OWNER.tokenIdentifier).eq('folderlessVoidId', folderlessVoidId))
          .collect()
        return { revision: voidRow?.revision, stage: voidRow?.stage, sourceCount: sources.length }
      })

      return { t, owner, folderlessVoidId, teachingScope, deliveryArgs, inspectPersisted }
    }

    // 1. Positive control (0 pending lessons, 0 pending snapshots): carried discovery delivery succeeds!
    const control = await seedFolderlessDeliveryFixture('control-complete', 'none')
    const controlVerify = await control.t.query(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: control.teachingScope,
      nowMs: now + 100,
    })
    expect(controlVerify).toEqual({ admitted: true })
    const controlCommit = await control.t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, control.deliveryArgs)
    expect(controlCommit).toMatchObject({ admitted: true, folderlessVoidRevision: 2 })
    expect(await control.inspectPersisted()).toEqual({ revision: 2, stage: 'lesson', sourceCount: 1 })

    // 2. Incomplete downstream migration (17 unmarked downstream lessons pending): fails closed with 0 sources & revision unchanged!
    const downstreamBlocked = await seedFolderlessDeliveryFixture('downstream-17', 'downstream_17')
    const prepDownstream = await downstreamBlocked.t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: downstreamBlocked.teachingScope,
      nowMs: now + 100,
    })
    expect(prepDownstream).toMatchObject({ enabled: true, admitted: false, reason: 'downstream_provenance_backfill_required' })
    const verifyDownstream = await downstreamBlocked.t.query(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: downstreamBlocked.teachingScope,
      nowMs: now + 100,
    })
    expect(verifyDownstream).toEqual({ admitted: false, reason: 'downstream_provenance_backfill_required' })
    const commitDownstream = await downstreamBlocked.t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, downstreamBlocked.deliveryArgs)
    expect(commitDownstream).toEqual({ admitted: false, reason: 'downstream_provenance_backfill_required' })
    expect(await downstreamBlocked.inspectPersisted()).toEqual({ revision: 1, stage: 'empty', sourceCount: 0 })

    // Once downstream migration drains, the same carried delivery succeeds cleanly!
    await downstreamBlocked.t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
    await downstreamBlocked.t.finishAllScheduledFunctions(vi.runAllTimers)
    const commitDownstreamAfter = await downstreamBlocked.t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, downstreamBlocked.deliveryArgs)
    expect(commitDownstreamAfter).toMatchObject({ admitted: true, folderlessVoidRevision: 2 })
    expect(await downstreamBlocked.inspectPersisted()).toEqual({ revision: 2, stage: 'lesson', sourceCount: 1 })

    // 3. Incomplete source provenance migration (17 unindexed permitted snapshots pending): fails closed with 0 sources & revision unchanged!
    const sourceBlocked = await seedFolderlessDeliveryFixture('source-17', 'source_17')
    const verifySource = await sourceBlocked.t.query(internal.learnPhaseGSearch.verifyDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER.tokenIdentifier,
      teachingScope: sourceBlocked.teachingScope,
      nowMs: now + 100,
    })
    expect(verifySource).toEqual({ admitted: false, reason: 'provenance_backfill_required' })
    const commitSource = await sourceBlocked.t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, sourceBlocked.deliveryArgs)
    expect(commitSource).toEqual({ admitted: false, reason: 'provenance_backfill_required' })
    expect(await sourceBlocked.inspectPersisted()).toEqual({ revision: 1, stage: 'empty', sourceCount: 0 })

    // Once source migration drains, the same carried delivery succeeds cleanly!
    await sourceBlocked.t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await sourceBlocked.t.finishAllScheduledFunctions(vi.runAllTimers)
    const commitSourceAfter = await sourceBlocked.t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, sourceBlocked.deliveryArgs)
    expect(commitSourceAfter).toMatchObject({ admitted: true, folderlessVoidRevision: 2 })
    expect(await sourceBlocked.inspectPersisted()).toEqual({ revision: 2, stage: 'lesson', sourceCount: 1 })
    vi.clearAllTimers()
  }, 60_000)

  test('Stage B R3 Probe 1: cross-owner withdrawal with 26 started lessons suppresses 9th..26th owners immediately on rollback pre-drain across immediate, deferred commit, and deferred lease release', async () => {
    const now = 1_800_000_200_000
    vi.setSystemTime(now)

    const assertReplayRefused = async (
      ownerClient: SeededGraph['owner'],
      studySessionId: Id<'studySessions'>,
      expectedSessionRevision: number,
      idempotencyKey: string,
      label: string,
    ) => {
      try {
        const res = await ownerClient.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId,
          expectedSessionRevision,
          expectedContentRevision: 1,
          idempotencyKey,
        })
        expect(res, `${label} must never return in_progress`).toMatchObject({
          status: 'unavailable',
          reasonCode: 'evidence_unavailable',
        })
      }
      catch (error) {
        expect(String(error), `${label} refusal error`).toMatch(/Study session is not ready|evidence is unavailable/iu)
      }
    }

    for (const withdrawalPath of ['immediate_orchestrated', 'deferred_commit_orchestrated', 'deferred_release_lease'] as const) {
      vi.setSystemTime(now)
      phaseGFlags.enabled = false
      const t = convexTest({ schema, modules, transactionLimits: true })

      // Positive control: pure folder-only started lesson stays readable & replayable throughout.
      const folderControl = await seedFolderOnlyGraph(t)

      // Seed 26 distinct web owners, each with a published & started legacy unmarked lesson
      // citing S1 with uncited input S2 (SECOND_URL), so owners #9..#26 sit well past
      // LEARN_PHASE_G_CLEANUP_BATCH_SIZE (= 8).
      const webOwners: Array<{
        graph: SeededGraph
        contentId: Id<'sessionContent'>
        readyRev: number
        startKey: string
      }> = []
      for (let i = 0; i < 26; i++) {
        const graph = await seedPublicWebGraph({
          runtime: t,
          identity: {
            tokenIdentifier: `https://auth.example.com|r3-p1-web-${withdrawalPath}-${i}`,
            name: `Web Owner ${i}`,
          },
          submittedUrl: `https://submitted-${i}.example.org/thermo-entry`,
          fetchedUrl: `https://cdn-${i}.example.org/articles/thermo?v=1`,
          legacyUnmarked: true,
          includeSecondUnmarkedWebSource: true,
          sourcePolicy: 'folder_plus_web',
        })
        const contentId = await publishLessonThroughRegisteredPipeline(graph)
        const readyRev = (await t.run(ctx => ctx.db.get(graph.sessionId)))!.revision
        const startKey = `r3-p1-start-${withdrawalPath}-${i}`
        await startLesson(graph, startKey)
        webOwners.push({ graph, contentId, readyRev, startKey })
      }

      // Seed Owner B with a candidate for SECOND_URL (carried off-mode fetch).
      const ownerB = t.withIdentity(OWNER_B)
      await ownerB.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_B.tokenIdentifier, enabled: true })
      const bFolderId = await ownerB.mutation(api.folders.createFolder, { name: `Owner B ${withdrawalPath}` })
      const bVoid = await ownerB.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId: bFolderId,
        title: `Owner B Void ${withdrawalPath}`,
        idempotencyKey: `r3-p1-bvoid-${withdrawalPath}`,
      })
      const bBp = await ownerB.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
        learningVoidId: bVoid!._id,
        expectedVoidRevision: 1,
        idempotencyKey: `r3-p1-bbp-${withdrawalPath}`,
      })
      const bCand = await ownerB.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: bVoid!._id,
        blueprintRevisionId: bBp!._id,
        url: SECOND_URL,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: `r3-p1-bcand-${withdrawalPath}`,
      }) as { sourceSnapshotId: Id<'learnSourceSnapshots'> }

      const activateWithInterruptedMigration = async () => {
        phaseGFlags.enabled = true
        await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
        await t.finishAllScheduledFunctions(vi.runAllTimers)

        // Source migration stamped phaseGDownstreamAuditPending: true on ALL 26 web voids
        // and left the pure folder-only control void untouched.
        const voidFlags = await t.run(async (ctx) => ({
          folderFlag: (await ctx.db.get(folderControl.voidId))?.phaseGDownstreamAuditPending ?? null,
          webFlags: await Promise.all(webOwners.map(async w => (await ctx.db.get(w.graph.voidId))?.phaseGDownstreamAuditPending ?? null)),
        }))
        expect(voidFlags.folderFlag).toBeNull()
        expect(voidFlags.webFlags.every(flag => flag === true)).toBe(true)

        // Interrupt downstream migration after 1 row globally (leaving all 26 web lessons & receipts unmarked).
        const step = await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
          batchSize: 1,
          scheduleContinuation: true,
        })
        expect(step).toMatchObject({ ok: true, enabled: true, processed: 1, hasMore: true, continuationScheduled: true })
      }

      let activated = false
      let sawImmediate = false
      let sawDeferredCommit = false
      let sawDeferredRelease = false
      const actionCtx = {
        auth: { getUserIdentity: async () => OWNER_B },
        runQuery: (ref: Parameters<typeof ownerB.query>[0], args: Record<string, unknown>) =>
          ownerB.query(ref, args as never),
        runMutation: async (ref: Parameters<typeof ownerB.mutation>[0], args: Record<string, unknown>) => {
          const fnName = getFunctionName(ref as never)
          if (fnName === 'learnPhaseGSearch:invalidateSharedPublicSourceRights') {
            sawImmediate = true
          }
          if (withdrawalPath === 'deferred_commit_orchestrated' && fnName === 'learnV2Sources:commitFetchResult' && !activated) {
            activated = true
            sawDeferredCommit = true
            await activateWithInterruptedMigration()
          }
          if (withdrawalPath === 'deferred_release_lease' && fnName === 'learnV2Sources:releaseFetchLease' && !activated) {
            activated = true
            sawDeferredRelease = true
            await activateWithInterruptedMigration()
          }
          return await ownerB.mutation(ref, args as never)
        },
      }

      await orchestrateSourceFetch(actionCtx as never, {
        sourceSnapshotId: bCand.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: `r3-p1-fetch-${withdrawalPath}`,
      }, async () => {
        if (withdrawalPath === 'immediate_orchestrated') {
          activated = true
          await activateWithInterruptedMigration()
          throw new SafeFetchError('robots_denied', false, [SECOND_URL])
        }
        if (withdrawalPath === 'deferred_commit_orchestrated') {
          throw new SafeFetchError('robots_denied', false, [SECOND_URL])
        }
        throw new SafeFetchError('network_failure', true, [SECOND_URL], 'robots_denied', [SECOND_URL])
      })

      if (withdrawalPath === 'immediate_orchestrated') expect(sawImmediate).toBe(true)
      else if (withdrawalPath === 'deferred_commit_orchestrated') expect(sawDeferredCommit).toBe(true)
      else expect(sawDeferredRelease).toBe(true)

      // Confirm 9th..26th owners genuinely remain unmarked pre-drain (proving O(1) void guard is active!).
      const tailUnmarked = await t.run(async (ctx) => {
        const statuses = []
        for (const w of webOwners.slice(8)) {
          const content = await ctx.db.get(w.contentId)
          const receipt = await ctx.db.query('learnPlanCommandReceipts')
            .withIndex('by_userId_and_idempotencyKey', q =>
              q.eq('userId', w.graph.userId).eq('idempotencyKey', w.startKey))
            .unique()
          statuses.push({
            contentStatus: content?.publicSourceAuditStatus ?? null,
            receiptStatus: receipt?.publicSourceAuditStatus ?? null,
          })
        }
        return statuses
      })
      expect(tailUnmarked.filter(s => s.contentStatus === null && s.receiptStatus === null).length).toBeGreaterThanOrEqual(18)

      // IMMEDIATELY roll back Phase G BEFORE scheduled cleanup drains!
      phaseGFlags.enabled = false

      // ALL 26 owners (specifically including 9th..26th!) MUST receive 0 blocks & refused replay immediately pre-drain!
      for (const [idx, w] of webOwners.entries()) {
        const dto = await w.graph.owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: w.graph.sessionId,
        })
        expect(dto?.blocks.length ?? 0, `${withdrawalPath} pre-drain owner #${idx + 1} blocks`).toBe(0)
        await assertReplayRefused(w.graph.owner, w.graph.sessionId, w.readyRev, w.startKey, `${withdrawalPath} pre-drain owner #${idx + 1} replay`)
      }
      // Folder-only control stays readable immediately pre-drain!
      expect((await folderControl.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: folderControl.sessionId,
      }))?.blocks.length).toBe(8)

      // After scheduled cleanup drains under rollback, ALL 26 owners remain suppressed!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      for (const idx of [0, 8, 17, 25]) {
        const w = webOwners[idx]!
        expect((await w.graph.owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: w.graph.sessionId,
        }))?.blocks.length ?? 0, `${withdrawalPath} post-cleanup owner #${idx + 1} blocks`).toBe(0)
        await assertReplayRefused(w.graph.owner, w.graph.sessionId, w.readyRev, w.startKey, `${withdrawalPath} post-cleanup owner #${idx + 1} replay`)
      }

      // When Phase G re-activates and global downstream migration completes, phaseGDownstreamAuditPending
      // clears cleanly across all 26 voids while row-level provenance keeps rollback fail-closed!
      if (withdrawalPath === 'immediate_orchestrated') {
        phaseGFlags.enabled = true
        await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        const clearedFlags = await t.run(async ctx =>
          await Promise.all(webOwners.map(async w => (await ctx.db.get(w.graph.voidId))?.phaseGDownstreamAuditPending ?? null)),
        )
        expect(clearedFlags.every(flag => flag === null)).toBe(true)
        const idempotent = await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {})
        expect(idempotent).toMatchObject({ ok: true, enabled: true, processed: 0, hasMore: false })

        phaseGFlags.enabled = false
        for (const idx of [0, 8, 25]) {
          const w = webOwners[idx]!
          expect((await w.graph.owner.query(api.learnV2SessionContent.getSessionContent, {
            studySessionId: w.graph.sessionId,
          }))?.blocks.length ?? 0, `post-clear rollback owner #${idx + 1}`).toBe(0)
          await assertReplayRefused(w.graph.owner, w.graph.sessionId, w.readyRev, w.startKey, `post-clear rollback owner #${idx + 1} replay`)
        }
      }
      vi.clearAllTimers()
    }
  }, 120_000)

  test('Stage B R3 Probe 2: two matching owners with 13 superseded plans stay suppressed immediately on rollback pre-drain despite prohibited snapshot and zero unrelated backlog', async () => {
    const now = 1_800_000_250_000
    vi.setSystemTime(now)
    phaseGFlags.enabled = false
    const t = convexTest({ schema, modules, transactionLimits: true })

    // Seed Owner 0 first, then its 13 older superseded plans (no unrelated backlog — only Owner 0 + Owner 1!),
    // then Owner 1's active lesson & start receipt. Each superseded plan carries 64 sessions with 1 dense
    // unmarked published lesson on session 0 (13 superseded + 2 active = 15 total lessons <= 16 inline limit,
    // exhausting BOTH the 600-range inline scan budget on Owner 0 and the remaining 200-range global inline
    // backfill budget before reaching Owner 1!).
    const owners: Array<{
      graph: SeededGraph
      contentId: Id<'sessionContent'>
      readyRev: number
      startKey: string
    }> = []
    const owner0Graph = await seedPublicWebGraph({
      runtime: t,
      identity: {
        tokenIdentifier: 'https://auth.example.com|r3-p2-owner-0',
        name: 'Superseded Plan Owner 0',
      },
      submittedUrl: 'https://p2-submitted-0.example.org/thermo',
      fetchedUrl: 'https://p2-cdn-0.example.org/thermo?v=1',
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const owner0ContentId = await publishLessonThroughRegisteredPipeline(owner0Graph)
    const owner0ReadyRev = (await t.run(ctx => ctx.db.get(owner0Graph.sessionId)))!.revision
    const owner0StartKey = 'r3-p2-start-0'
    await startLesson(owner0Graph, owner0StartKey)
    owners.push({ graph: owner0Graph, contentId: owner0ContentId, readyRev: owner0ReadyRev, startKey: owner0StartKey })

    await t.run(async (ctx) => {
      const first = owner0Graph
      for (let p = 0; p < 13; p++) {
        const supPlanRevId = await ctx.db.insert('studyPlanRevisions', {
          userId: first.userId,
          studyPlanId: first.planId,
          learningVoidId: first.voidId,
          revision: 10 + p,
          recordRevision: 1,
          status: 'superseded',
          blueprintRevisionId: first.blueprintRevisionId,
          blueprintRecordRevision: 1,
          timezone: 'America/Toronto',
          createdAt: now - 10_000 + p,
          updatedAt: now - 10_000 + p,
        })
        let firstSessionId: Id<'studySessions'> | null = null
        for (let s = 0; s < 64; s++) {
          const sid = await ctx.db.insert('studySessions', {
            userId: first.userId,
            studyPlanRevisionId: supPlanRevId,
            primaryObjectiveId: first.objectiveId,
            status: 'planned',
            revision: 1,
            scheduledStartAt: now - 5_000 + s,
            timezone: 'America/Toronto',
          })
          if (s === 63) firstSessionId = sid
        }
        const supContentId = await ctx.db.insert('sessionContent', {
          userId: first.userId,
          studySessionId: firstSessionId!,
          studyPlanRevisionId: supPlanRevId,
          blueprintRevisionId: first.blueprintRevisionId,
          objectiveId: first.objectiveId,
          revision: 1,
          status: 'published',
          createdAt: now - 5_000 + p,
          publishedAt: now - 5_000 + p,
        })
        // 32 claims × 1 support each (~36 DB ops per superseded lesson) on the last session of each
        // superseded plan so 13 superseded plans exhaust BOTH the 600-range inline scan budget and
        // the remaining 200-range global inline backfill budget before reaching Owner 1!
        for (let c = 0; c < 32; c++) {
          const claimId = await ctx.db.insert('sessionContentClaims', {
            userId: first.userId,
            sessionContentId: supContentId,
            order: c,
            claim: `Superseded plan ${p} claim ${c}`,
            verifierVersion: 'learn-v2.entailment.v2',
            confidence: 0.92,
          })
          await ctx.db.insert('learnClaimSupports', {
            userId: first.userId,
            sessionContentClaimId: claimId,
            sourceExcerptId: first.excerptId,
            sourceSnapshotId: first.snapshotId,
            entailment: 'entailed',
            verifierVersion: 'learn-v2.entailment.v2',
            confidence: 0.92,
            conflictStatus: 'clear',
            evidenceStatus: 'evidence_available',
          })
        }
      }
    })

    const owner1Graph = await seedPublicWebGraph({
      runtime: t,
      identity: {
        tokenIdentifier: 'https://auth.example.com|r3-p2-owner-1',
        name: 'Superseded Plan Owner 1',
      },
      submittedUrl: 'https://p2-submitted-1.example.org/thermo',
      fetchedUrl: 'https://p2-cdn-1.example.org/thermo?v=1',
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const owner1ContentId = await publishLessonThroughRegisteredPipeline(owner1Graph)
    const owner1ReadyRev = (await t.run(ctx => ctx.db.get(owner1Graph.sessionId)))!.revision
    const owner1StartKey = 'r3-p2-start-1'
    await startLesson(owner1Graph, owner1StartKey)
    owners.push({ graph: owner1Graph, contentId: owner1ContentId, readyRev: owner1ReadyRev, startKey: owner1StartKey })

    // Enable Phase G, run source migration (stamping phaseGDownstreamAuditPending: true on both voids),
    // and withdraw SECOND_URL WITHOUT draining downstream migration first.
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [SECOND_URL],
      reason: 'robots_denied',
      nowMs: now + 500,
    })

    // Confirm BOTH owners' S2 snapshots are prohibited while Owner 1's downstream rows stayed unmarked pre-drain.
    const preDrainState = await t.run(async (ctx) => {
      const owner1Receipt = await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', owners[1]!.graph.userId).eq('idempotencyKey', owners[1]!.startKey))
        .unique()
      return {
        s2Statuses: await Promise.all(owners.map(async o => (await ctx.db.get(o.graph.secondSnapshotId!))?.rightsStatus ?? null)),
        owner1ContentStatus: (await ctx.db.get(owners[1]!.contentId))?.publicSourceAuditStatus ?? null,
        owner1ReceiptStatus: owner1Receipt?.publicSourceAuditStatus ?? null,
        voidFlags: await Promise.all(owners.map(async o => (await ctx.db.get(o.graph.voidId))?.phaseGDownstreamAuditPending ?? null)),
      }
    })
    expect(preDrainState.s2Statuses).toEqual(['prohibited', 'prohibited'])
    expect(preDrainState.owner1ContentStatus).toBeNull()
    expect(preDrainState.owner1ReceiptStatus).toBeNull()
    expect(preDrainState.voidFlags).toEqual([true, true])

    // IMMEDIATELY roll back Phase G BEFORE scheduled cleanup drains!
    phaseGFlags.enabled = false

    for (const [idx, o] of owners.entries()) {
      const dto = await o.graph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: o.graph.sessionId,
      })
      expect(dto?.blocks.length ?? 0, `Probe 2 pre-drain owner ${idx} blocks`).toBe(0)
      await expect(o.graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: o.graph.sessionId,
        expectedSessionRevision: o.readyRev,
        expectedContentRevision: 1,
        idempotencyKey: o.startKey,
      }), `Probe 2 pre-drain owner ${idx} replay`).rejects.toThrow(/Study session is not ready|evidence is unavailable/iu)
    }

    // Scheduled cleanup drains cleanly under rollback and both owners stay suppressed.
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    for (const [idx, o] of owners.entries()) {
      expect((await o.graph.owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: o.graph.sessionId,
      }))?.blocks.length ?? 0, `Probe 2 post-cleanup owner ${idx} blocks`).toBe(0)
      try {
        const res = await o.graph.owner.mutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: o.graph.sessionId,
          expectedSessionRevision: o.readyRev,
          expectedContentRevision: 1,
          idempotencyKey: o.startKey,
        })
        expect(res, `Probe 2 post-cleanup owner ${idx} replay`).toMatchObject({
          status: 'unavailable',
          reasonCode: 'evidence_unavailable',
        })
      }
      catch (error) {
        expect(String(error), `Probe 2 post-cleanup owner ${idx} replay error`).toMatch(/Study session is not ready|evidence is unavailable/iu)
      }
    }
    vi.clearAllTimers()
  }, 60_000)

  test('Stage B R3 Probe 3: 17 unrelated pending lessons with 65 start receipts refuse receipt #65 immediately on rollback pre-drain AND empty-history inline scan stays strictly <= 600 ranges', async () => {
    const now = 1_800_000_300_000
    vi.setSystemTime(now)
    phaseGFlags.enabled = false
    const t = convexTest({ schema, modules, transactionLimits: true })

    // Part A: Owner A with 65 start/plan receipts + 17 unrelated pending lessons in Owner B's void!
    const ownerA = await seedPublicWebGraph({
      runtime: t,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const ownerAContentId = await publishLessonThroughRegisteredPipeline(ownerA)
    const ownerAReadyRev = (await t.run(ctx => ctx.db.get(ownerA.sessionId)))!.revision

    // Insert 64 prior receipts in Owner A's void so the real startStudySession receipt is receipt #65 (> INLINE_RECEIPT_LIMIT=64)!
    await t.run(async (ctx) => {
      for (let i = 0; i < 64; i++) {
        await ctx.db.insert('learnPlanCommandReceipts', {
          userId: ownerA.userId,
          learningVoidId: ownerA.voidId,
          idempotencyKey: `r3-p3-prior-receipt-${i}`,
          command: 'generateStudyPlan',
          requestFingerprint: `r3-p3-fp-${i}`,
          response: JSON.stringify({ status: 'ok' }),
          createdAt: now + i,
        })
      }
    })
    const receipt65Key = 'r3-p3-receipt-65-start'
    await startLesson(ownerA, receipt65Key)

    // Seed Owner B with 17 unrelated pending unmarked published lessons (blocking global inline backfill!).
    const ownerB = t.withIdentity(OWNER_B)
    await ownerB.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_B.tokenIdentifier, enabled: true })
    const bFolderId = await ownerB.mutation(api.folders.createFolder, { name: 'R3 P3 Owner B' })
    const bVoid = await ownerB.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: bFolderId,
      title: 'R3 P3 Owner B Void',
      idempotencyKey: 'r3-p3-bvoid',
    })
    const bBp = await ownerB.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: bVoid!._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'r3-p3-bbp',
    })
    await t.run(async (ctx) => {
      const objId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_B.tokenIdentifier,
        blueprintRevisionId: bBp!._id,
        order: 0,
        title: 'Filler Objective',
        depth: 'working',
        assessmentContract,
      })
      const planId = await ctx.db.insert('studyPlans', {
        userId: OWNER_B.tokenIdentifier,
        learningVoidId: bVoid!._id,
        revision: 1,
        createdAt: now,
      })
      const planRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER_B.tokenIdentifier,
        studyPlanId: planId,
        learningVoidId: bVoid!._id,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        blueprintRevisionId: bBp!._id,
        blueprintRecordRevision: 1,
        timezone: 'America/Toronto',
        createdAt: now,
        updatedAt: now,
      })
      const sessionId = await ctx.db.insert('studySessions', {
        userId: OWNER_B.tokenIdentifier,
        studyPlanRevisionId: planRevId,
        primaryObjectiveId: objId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: now,
        timezone: 'America/Toronto',
      })
      for (let i = 0; i < 17; i++) {
        await ctx.db.insert('sessionContent', {
          userId: OWNER_B.tokenIdentifier,
          studySessionId: sessionId,
          studyPlanRevisionId: planRevId,
          blueprintRevisionId: bBp!._id,
          objectiveId: objId,
          revision: 900 + i,
          status: 'published',
          createdAt: now + i,
          publishedAt: now + i,
        })
      }
    })

    // Enable Phase G -> source migration stamps phaseGDownstreamAuditPending: true on Owner A's void.
    phaseGFlags.enabled = true
    await t.mutation(internal.learnPhaseGSearch.backfillPhaseGSourceProvenance, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // Backfill ONLY Owner A's sessionContent (batchSize: 1) so Owner A's content is marked
    // web_tracked (0 visible blocks) while 17 unrelated lessons remain AND receipt #65 stays unmarked!
    const step1 = await t.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, {
      batchSize: 1,
      scheduleContinuation: false,
    })
    expect(step1).toMatchObject({ ok: true, enabled: true, processed: 1, hasMore: true })
    expect(await t.run(ctx => hasPendingPhaseGDownstreamBackfillOverflow(ctx))).toBe(true)

    // Withdraw SECOND_URL -> receipt #65 sits past INLINE_RECEIPT_LIMIT=64, so it stays unmarked pre-drain!
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: [SECOND_URL],
      reason: 'robots_denied',
      nowMs: now + 500,
    })

    const preDrainReceiptState = await t.run(async (ctx) => {
      const receipt = await ctx.db.query('learnPlanCommandReceipts')
        .withIndex('by_userId_and_idempotencyKey', q =>
          q.eq('userId', ownerA.userId).eq('idempotencyKey', receipt65Key))
        .unique()
      const content = await ctx.db.get(ownerAContentId)
      const voidRow = await ctx.db.get(ownerA.voidId)
      return {
        receiptStatus: receipt?.publicSourceAuditStatus,
        contentStatus: content?.publicSourceAuditStatus,
        voidPending: voidRow?.phaseGDownstreamAuditPending,
      }
    })
    expect(preDrainReceiptState.contentStatus).toBe('web_tracked')
    expect(preDrainReceiptState.receiptStatus).toBeUndefined()
    expect(preDrainReceiptState.voidPending).toBe(true)

    // IMMEDIATELY roll back Phase G BEFORE scheduled cleanup drains!
    phaseGFlags.enabled = false
    expect((await ownerA.owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: ownerA.sessionId,
    }))?.blocks.length ?? 0).toBe(0)
    await expect(ownerA.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ownerA.sessionId,
      expectedSessionRevision: ownerAReadyRev,
      expectedContentRevision: 1,
      idempotencyKey: receipt65Key,
    }), 'Receipt #65 MUST be refused immediately on rollback pre-drain').rejects.toThrow(/Study session is not ready|evidence is unavailable/iu)

    // Part B: Empty-history inline scan MUST charge every `.take()` and stay strictly <= 600 ranges!
    const emptyT = convexTest({ schema, modules, transactionLimits: true })
    const emptyGraph = await seedPublicWebGraph({
      runtime: emptyT,
      legacyUnmarked: true,
      sourcePolicy: 'folder_plus_web',
    })
    await emptyT.run(async (ctx) => {
      // 16 superseded plans × 64 empty sessions = 1,024 empty sessions with ZERO sessionContent rows!
      for (let p = 0; p < 16; p++) {
        const supPlanRevId = await ctx.db.insert('studyPlanRevisions', {
          userId: emptyGraph.userId,
          studyPlanId: emptyGraph.planId,
          learningVoidId: emptyGraph.voidId,
          revision: 50 + p,
          recordRevision: 1,
          status: 'superseded',
          blueprintRevisionId: emptyGraph.blueprintRevisionId,
          blueprintRecordRevision: 1,
          timezone: 'America/Toronto',
          createdAt: now - 20_000 + p,
          updatedAt: now - 20_000 + p,
        })
        for (let s = 0; s < 64; s++) {
          await ctx.db.insert('studySessions', {
            userId: emptyGraph.userId,
            studyPlanRevisionId: supPlanRevId,
            primaryObjectiveId: emptyGraph.objectiveId,
            status: 'planned',
            revision: 1,
            scheduledStartAt: now - 10_000 + s,
            timezone: 'America/Toronto',
          })
        }
      }
      // Mark the single seeded job as not_web so processed stays strictly 0 on the empty history!
      await ctx.db.patch(emptyGraph.jobId, { publicSourceAuditStatus: 'not_web' })
    })

    const emptyScanMetrics = await emptyT.mutation(async (ctx) => {
      const budget = { used: 0, limit: PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS }
      const result = await protectWithdrawnSnapshotDownstreamRows(ctx, {
        userId: emptyGraph.userId,
        learningVoidId: emptyGraph.voidId,
        sourceSnapshotId: emptyGraph.snapshotId,
      }, budget)
      const m = await ctx.meta.getTransactionMetrics()
      return {
        result,
        budgetUsed: budget.used,
        databaseQueriesUsed: m.databaseQueries.used,
      }
    })
    expect(emptyScanMetrics.result.processed).toBe(0)
    expect(emptyScanMetrics.databaseQueriesUsed).toBeLessThanOrEqual(PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS)
    expect(emptyScanMetrics.budgetUsed).toBeLessThanOrEqual(PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS)
    expect(emptyScanMetrics.result.hasMore).toBe(true)
    vi.clearAllTimers()
  }, 60_000)

  test('Stage B R3 Probe 4: dataExport redacts learningVoids.phaseGDownstreamAuditPending AND ordinary all-off deployment keeps exact 0/0/0/0/0 parity', async () => {
    const now = 1_800_000_350_000
    vi.setSystemTime(now)

    // Part A: Export redaction of learningVoids.phaseGDownstreamAuditPending (both off-mode and enabled-mode!)
    phaseGFlags.enabled = false
    const exportT = convexTest({ schema, modules, transactionLimits: true })
    const exportGraph = await seedPublicWebGraph({
      runtime: exportT,
      legacyUnmarked: true,
      sourcePolicy: 'folder_plus_web',
    })
    await exportT.run(async (ctx) => {
      await ctx.db.patch(exportGraph.voidId, { phaseGDownstreamAuditPending: true })
    })
    expect((await exportT.run(ctx => ctx.db.get(exportGraph.voidId)))?.phaseGDownstreamAuditPending).toBe(true)

    for (const enabled of [false, true]) {
      phaseGFlags.enabled = enabled
      const authorizationId = await authorizeExport(exportGraph.owner)
      const page = await exportGraph.owner.query(api.dataExport.getUserDataPage, {
        collection: 'learningVoids',
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      })
      const exportedVoid = page.page.find(row => row._id === exportGraph.voidId)
      expect(exportedVoid, `exported void present (enabled=${String(enabled)})`).toBeDefined()
      expect(Object.prototype.hasOwnProperty.call(exportedVoid, 'phaseGDownstreamAuditPending')).toBe(false)
      expect(JSON.stringify(page)).not.toContain('phaseGDownstreamAuditPending')
    }

    // Part B: Ordinary all-off deployment (`phaseGDownstreamAuditPending === undefined`) holds exact 0/0/0/0/0 parity!
    const measureOrdinaryAllOff = async (withUnrelatedPhaseGState: boolean) => {
      phaseGFlags.enabled = false
      const offT = convexTest({ schema, modules, transactionLimits: true })
      const graph = await seedPublicWebGraph({
        runtime: offT,
        legacyUnmarked: true,
        includeSecondUnmarkedWebSource: true,
        sourcePolicy: 'folder_plus_web',
      })
      await publishLessonThroughRegisteredPipeline(graph)
      const readyRev = (await offT.run(ctx => ctx.db.get(graph.sessionId)))!.revision
      await startLesson(graph, 'r3-p4-all-off-start')
      if (withUnrelatedPhaseGState) {
        const otherGraph = await seedPublicWebGraph({
          runtime: offT,
          identity: OWNER_B,
          submittedUrl: 'https://other-unrelated.example.org/doc',
          fetchedUrl: 'https://other-unrelated.example.org/doc',
          legacyUnmarked: true,
          sourcePolicy: 'folder_plus_web',
        })
        await offT.run(async (ctx) => {
          await ctx.db.patch(otherGraph.voidId, { phaseGDownstreamAuditPending: true })
          await withdrawObservedPublicAccess(ctx, { urls: ['https://other-unrelated.example.org/doc'], reason: 'robots_denied', now })
        })
      }
      expect((await offT.run(ctx => ctx.db.get(graph.voidId)))?.phaseGDownstreamAuditPending).toBeUndefined()
      const readMetrics = await graph.owner.query(async (ctx) => {
        const dto = await ctx.runQuery(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          blocks: dto?.blocks.length ?? 0,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
          writes: m.documentsWritten.used,
        }
      })
      const replayMetrics = await graph.owner.mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
          studySessionId: graph.sessionId,
          expectedSessionRevision: readyRev,
          expectedContentRevision: 1,
          idempotencyKey: 'r3-p4-all-off-start',
        })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          status: res.status,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
          writes: m.documentsWritten.used,
        }
      })
      const todayMetrics = await graph.owner.query(async (ctx) => {
        const today = await ctx.runQuery(api.learnV2Today.getToday, {})
        const m = await ctx.meta.getTransactionMetrics()
        return {
          status: today.status,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
          writes: m.documentsWritten.used,
        }
      })
      const missionMetrics = await graph.owner.query(async (ctx) => {
        const mission = await ctx.runQuery(api.learnV2Journey.getMission, { learningVoidId: graph.voidId })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          hasMission: mission !== null,
          ranges: m.databaseQueries.used,
          docs: m.documentsRead.used,
          bytes: m.bytesRead.used,
          writes: m.documentsWritten.used,
        }
      })
      return { readMetrics, replayMetrics, todayMetrics, missionMetrics }
    }

    const cleanOff = await measureOrdinaryAllOff(false)
    const offWithUnrelatedPendingVoid = await measureOrdinaryAllOff(true)
    expect(cleanOff.readMetrics.blocks).toBe(8)
    expect(cleanOff.replayMetrics.status).toBe('in_progress')
    expect(cleanOff.missionMetrics.hasMission).toBe(true)
    expect(offWithUnrelatedPendingVoid).toEqual(cleanOff)
    vi.clearAllTimers()
  }, 60_000)

  test('Option 1B Finding #2: adaptive replay, public/internal evidence, canvas, and recordMeaningfulActivityStarted fail closed when cited S1 is unindexed, uncited S2 is withdrawn, and phaseGDownstreamAuditPending is true (+ positive controls & exact off-mode parity)', async () => {
    const now = 1_800_000_400_000
    vi.setSystemTime(now)

    // 1. Seed a legacy unmarked lesson with cited S1 (unindexed) + uncited S2 (unindexed) while Phase G is OFF.
    phaseGFlags.enabled = false
    const t = convexTest({ schema, modules, transactionLimits: true })
    const graph = await seedPublicWebGraph({
      runtime: t,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const contentId = await publishLessonThroughRegisteredPipeline(graph)

    // Attach Canvas session (which creates the factual cited_explanation adaptive activity bound to contentId)
    // and start the study session through the registered pipeline.
    const readySession = (await t.run(ctx => ctx.db.get(graph.sessionId)))!
    const attached = await graph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: readySession.revision,
      idempotencyKey: 'opt1b-f2-attach-canvas',
    })
    expect(attached).toMatchObject({ kind: 'attached' })
    const { threadId, activityId } = attached as {
      kind: 'attached'
      threadId: Id<'learningThreads'>
      activityId: string
    }
    const activityDocId = (await t.run(async ctx =>
      (await ctx.db.get(threadId))?.currentActivityId,
    ))!

    await startLesson(graph, 'opt1b-f2-start')

    // Positive control BEFORE withdrawal: all 4 adaptive surfaces are live and operable.
    const liveReplay = await graph.owner.query(internal.learnAdaptiveActivities.replayActivityPlan, {
      activityId,
    })
    expect(liveReplay.ok).toBe(true)
    const livePublicEvidence = await graph.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId,
      activityId,
    })
    expect(livePublicEvidence?.eligibility).toBe('eligible')
    expect(livePublicEvidence?.integrityState).toBe('accepted')
    const liveInternalEvidence = await graph.owner.query(internal.learnAdaptiveEvidence.getActivityEvidence, {
      activityId,
    })
    expect(liveInternalEvidence?.eligibility).toBe('eligible')
    const liveCanvas = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })
    expect(liveCanvas?.status).toBe('started')
    expect(liveCanvas?.activity.primitive).not.toBeNull()

    // 2. Simulate interrupted rollback where cited S1 remains unindexed, sessionContent remains unmarked,
    //    uncited S2 is withdrawn, and phaseGDownstreamAuditPending: true is stamped on void + owner.
    await t.run(async (ctx) => {
      await markLearningVoidDownstreamAuditPending(ctx, graph.voidId)
      await withdrawObservedPublicAccess(ctx, { urls: [SECOND_URL], reason: 'robots_denied', now: now + 1000 })
      // Keep sessionContent unmarked and cited S1 unindexed (exact Finding #2 reproduction state).
      await ctx.db.patch(contentId, {
        publicSourceAuditStatus: undefined,
        publicSourceSnapshotIds: undefined,
      })
      await ctx.db.patch(graph.snapshotId, {
        rightsKeysIndexed: undefined,
        publicAccess: undefined,
        publicRightsKey: undefined,
        publicRightsRevision: undefined,
      })
    })
    const stampedState = await t.run(async (ctx) => {
      const voidRow = await ctx.db.get(graph.voidId)
      const userRow = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', graph.userId))
        .unique()
      const s1 = await ctx.db.get(graph.snapshotId)
      const sc = await ctx.db.get(contentId)
      return {
        voidPending: voidRow?.phaseGDownstreamAuditPending,
        userPending: userRow?.phaseGDownstreamAuditPending,
        s1Indexed: s1?.rightsKeysIndexed,
        scAudit: sc?.publicSourceAuditStatus,
      }
    })
    expect(stampedState).toEqual({
      voidPending: true,
      userPending: true,
      s1Indexed: undefined,
      scAudit: undefined,
    })

    // Verify users.phaseGDownstreamAuditPending is never leaked in getExportMetadata or users:getUser.
    const exportMeta = await graph.owner.query(api.dataExport.getExportMetadata, {})
    expect(JSON.stringify(exportMeta)).not.toContain('phaseGDownstreamAuditPending')
    const userDto = await graph.owner.query(api.users.getUser, {})
    expect(JSON.stringify(userDto)).not.toContain('phaseGDownstreamAuditPending')

    // 3. Under rollback (phaseGFlags.enabled = false), ALL adaptive surfaces MUST fail closed!
    phaseGFlags.enabled = false
    const blockedReplay = await graph.owner.query(internal.learnAdaptiveActivities.replayActivityPlan, {
      activityId,
    })
    expect(blockedReplay).toEqual({ ok: false, reason: 'evidence_unavailable' })

    const blockedPublicEvidence = await graph.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId,
      activityId,
    })
    expect(blockedPublicEvidence).toMatchObject({
      eligibility: 'blocked',
      integrityState: 'unavailable',
      claims: [],
    })

    const blockedInternalEvidence = await graph.owner.query(internal.learnAdaptiveEvidence.getActivityEvidence, {
      activityId,
    })
    expect(blockedInternalEvidence).toMatchObject({
      eligibility: 'blocked',
      integrityState: 'unavailable',
      claims: [],
    })

    const blockedCanvas = await graph.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })
    expect(blockedCanvas?.status).toBe('blocked')
    expect(blockedCanvas?.activity.primitive).toBeNull()
    expect(blockedCanvas?.responsePrompt).toBeNull()

    await expect(graph.owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, {
      studySessionId: graph.sessionId,
      expectedContentRevision: 1,
    })).rejects.toThrow(/Adaptive activity is not ready/)
    const writtenEventsAfterRefusal = await t.run(async (ctx) => {
      const events = await ctx.db.query('learnActivityEvents')
        .withIndex('by_userId_and_threadId_and_occurredAt', q =>
          q.eq('userId', graph.userId).eq('threadId', threadId))
        .collect()
      return events.filter(e => e.activityId === activityDocId && e.eventType === 'meaningful_activity_started')
    })
    expect(writtenEventsAfterRefusal).toHaveLength(0)

    // 4. Positive control: unwithdrawn lesson stays operable both when pending audit clears and after global drain clears users.phaseGDownstreamAuditPending.
    phaseGFlags.enabled = false
    const cleanT = convexTest({ schema, modules, transactionLimits: true })
    const cleanGraph = await seedPublicWebGraph({
      runtime: cleanT,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    await publishLessonThroughRegisteredPipeline(cleanGraph)
    const cleanReadyRev = (await cleanT.run(ctx => ctx.db.get(cleanGraph.sessionId)))!.revision
    const cleanAttached = await cleanGraph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: cleanGraph.sessionId,
      expectedSessionRevision: cleanReadyRev,
      idempotencyKey: 'opt1b-f2-clean-attach',
    })
    const { threadId: cleanThreadId, activityId: cleanActivityId } = cleanAttached as {
      kind: 'attached'
      threadId: Id<'learningThreads'>
      activityId: string
    }
    await startLesson(cleanGraph, 'opt1b-f2-clean-start')

    // Stamp pending audit, then drain via backfillPhaseGDownstreamLessonProvenance to clear BOTH void & user markers.
    await cleanT.run(ctx => markLearningVoidDownstreamAuditPending(ctx, cleanGraph.voidId))
    phaseGFlags.enabled = true
    let drained = false
    for (let step = 0; step < 10; step++) {
      const batch = await cleanT.mutation(internal.learnV2SessionContent.backfillPhaseGDownstreamLessonProvenance, { batchSize: 16 })
      if (batch.ok && !batch.hasMore) {
        drained = true
        break
      }
    }
    expect(drained).toBe(true)
    const clearedFlags = await cleanT.run(async (ctx) => {
      const voidRow = await ctx.db.get(cleanGraph.voidId)
      const userRow = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', cleanGraph.userId))
        .unique()
      return {
        voidPending: voidRow?.phaseGDownstreamAuditPending,
        userPending: userRow?.phaseGDownstreamAuditPending,
      }
    })
    expect(clearedFlags).toEqual({ voidPending: undefined, userPending: undefined })

    // Positive control under rollback after clearing: all adaptive surfaces + recordMeaningfulActivityStarted succeed!
    phaseGFlags.enabled = false
    expect((await cleanGraph.owner.query(internal.learnAdaptiveActivities.replayActivityPlan, {
      activityId: cleanActivityId,
    })).ok).toBe(true)
    expect((await cleanGraph.owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
      threadId: cleanThreadId,
      activityId: cleanActivityId,
    }))?.eligibility).toBe('eligible')
    expect((await cleanGraph.owner.query(api.learnAdaptiveCanvas.getCanvas, {
      threadId: cleanThreadId,
    }))?.status).toBe('started')
    expect(await cleanGraph.owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, {
      studySessionId: cleanGraph.sessionId,
      expectedContentRevision: 1,
    })).toEqual({ status: 'recorded', replayed: false })

    // 5. Exact +0 off-mode parity across adaptive surfaces (both folder_only and folder_plus_web)
    //    even when an unrelated user has users.phaseGDownstreamAuditPending: true + learningVoids.phaseGDownstreamAuditPending: true!
    for (const sourcePolicy of ['folder_only', 'folder_plus_web'] as const) {
      const measureAdaptiveOffMode = async (withUnrelatedPendingOwner: boolean) => {
        phaseGFlags.enabled = false
        const parityT = convexTest({ schema, modules, transactionLimits: true })
        const pGraph = await seedPublicWebGraph({
          runtime: parityT,
          legacyUnmarked: true,
          sourcePolicy,
        })
        await publishLessonThroughRegisteredPipeline(pGraph)
        const pReadyRev = (await parityT.run(ctx => ctx.db.get(pGraph.sessionId)))!.revision
        const pAttached = await pGraph.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
          studySessionId: pGraph.sessionId,
          expectedSessionRevision: pReadyRev,
          idempotencyKey: `opt1b-f2-parity-attach-${sourcePolicy}`,
        })
        const { threadId: pThreadId, activityId: pActivityId } = pAttached as {
          kind: 'attached'
          threadId: Id<'learningThreads'>
          activityId: string
        }
        await startLesson(pGraph, `opt1b-f2-parity-start-${sourcePolicy}`)
        if (withUnrelatedPendingOwner) {
          const other = await seedPublicWebGraph({
            runtime: parityT,
            identity: OWNER_B,
            submittedUrl: 'https://other-parity-owner.example.org/doc',
            fetchedUrl: 'https://other-parity-owner.example.org/doc',
            legacyUnmarked: true,
            sourcePolicy: 'folder_plus_web',
          })
          await parityT.run(ctx => markLearningVoidDownstreamAuditPending(ctx, other.voidId))
        }
        const replayM = await pGraph.owner.query(async (ctx) => {
          const res = await ctx.runQuery(internal.learnAdaptiveActivities.replayActivityPlan, {
            activityId: pActivityId,
          })
          const m = await ctx.meta.getTransactionMetrics()
          return { ok: res.ok, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
        })
        const evidenceM = await pGraph.owner.query(async (ctx) => {
          const res = await ctx.runQuery(api.learnAdaptiveEvidence.getThreadActivityEvidence, {
            threadId: pThreadId,
            activityId: pActivityId,
          })
          const m = await ctx.meta.getTransactionMetrics()
          return { eligibility: res?.eligibility, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
        })
        const canvasM = await pGraph.owner.query(async (ctx) => {
          const res = await ctx.runQuery(api.learnAdaptiveCanvas.getCanvas, {
            threadId: pThreadId,
          })
          const m = await ctx.meta.getTransactionMetrics()
          return { status: res?.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
        })
        const meaningfulM = await pGraph.owner.mutation(async (ctx) => {
          const res = await ctx.runMutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, {
            studySessionId: pGraph.sessionId,
            expectedContentRevision: 1,
          })
          const m = await ctx.meta.getTransactionMetrics()
          return { status: res.status, ranges: m.databaseQueries.used, docs: m.documentsRead.used, bytes: m.bytesRead.used, writes: m.documentsWritten.used }
        })
        return { replayM, evidenceM, canvasM, meaningfulM }
      }
      const baseline = await measureAdaptiveOffMode(false)
      const withOtherPending = await measureAdaptiveOffMode(true)
      expect(baseline.replayM.ok).toBe(true)
      expect(baseline.evidenceM.eligibility).toBe('eligible')
      expect(baseline.canvasM.status).toBe('started')
      expect(baseline.meaningfulM.status).toBe('recorded')
      expect(withOtherPending).toEqual(baseline)
    }

    vi.clearAllTimers()
  }, 60_000)

  test('Option 1B Finding #3: 581 empty sessions + unmarked nested jobs (both keyed and unkeyed variants) never exceed 600 DB ranges or budget.used and return hasMore: true (+ positive control)', async () => {
    const now = 1_800_000_450_000
    vi.setSystemTime(now)
    phaseGFlags.enabled = false

    for (const variant of ['keyed', 'unkeyed'] as const) {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const graph = await seedPublicWebGraph({
        runtime: t,
        legacyUnmarked: variant === 'unkeyed',
        includeSecondWebSource: variant === 'keyed',
        includeSecondUnmarkedWebSource: variant === 'unkeyed',
        sourcePolicy: 'folder_plus_web',
      })

      const unmarkedJobIds: Id<'learnJobs'>[] = []
      await t.run(async (ctx) => {
        // Seed 581 empty sessions across 10 superseded plans (9 plans x 64 + 1 plan x 5 = 581 sessions)
        // plus the 1 initial seeded session, consuming ~597 range ops before entering unmarked jobs.
        let remainingSessions = 581
        for (let p = 0; p < 10 && remainingSessions > 0; p++) {
          const supPlanRevId = await ctx.db.insert('studyPlanRevisions', {
            userId: graph.userId,
            studyPlanId: graph.planId,
            learningVoidId: graph.voidId,
            revision: 100 + p,
            recordRevision: 1,
            status: 'superseded',
            blueprintRevisionId: graph.blueprintRevisionId,
            blueprintRecordRevision: 1,
            timezone: 'America/Toronto',
            createdAt: now - 30_000 + p,
            updatedAt: now - 30_000 + p,
          })
          const batchCount = Math.min(64, remainingSessions)
          for (let s = 0; s < batchCount; s++) {
            await ctx.db.insert('studySessions', {
              userId: graph.userId,
              studyPlanRevisionId: supPlanRevId,
              primaryObjectiveId: graph.objectiveId,
              status: 'planned',
              revision: 1,
              scheduledStartAt: now - 20_000 + p * 100 + s,
              timezone: 'America/Toronto',
            })
          }
          remainingSessions -= batchCount
        }
        // Seed multiple unmarked queued session_content_generation jobs pointing at S1 + S2
        // (each requiring blueprint + snapshot + identity reads, plus 4-op provenance backfill on unkeyed variant).
        const snapIds = [graph.snapshotId, ...(graph.secondSnapshotId ? [graph.secondSnapshotId] : [])]
        for (let j = 0; j < 4; j++) {
          const jobId = await ctx.db.insert('learnJobs', {
            userId: graph.userId,
            learningVoidId: graph.voidId,
            studyPlanRevisionId: graph.planRevisionId,
            blueprintRevisionId: graph.blueprintRevisionId,
            studySessionId: graph.sessionId,
            type: 'session_content_generation',
            status: 'queued',
            revision: 1,
            idempotencyKey: `opt1b-f3-${variant}-job-${j}`,
            inputDigest: `sha256:${'b'.repeat(64)}`,
            expectedVoidRevision: 2,
            expectedBlueprintRecordRevision: 1,
            expectedSessionRevision: 1,
            attempts: 0,
            dispatchSupportingSourceSnapshotIds: snapIds,
            createdAt: now - 5_000 + j,
            updatedAt: now - 5_000 + j,
          })
          unmarkedJobIds.push(jobId)
        }
      })

      const metrics = await t.mutation(async (ctx) => {
        const budget = { used: 0, limit: PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS }
        const result = await protectWithdrawnSnapshotDownstreamRows(ctx, {
          userId: graph.userId,
          learningVoidId: graph.voidId,
          sourceSnapshotId: graph.snapshotId,
        }, budget)
        const m = await ctx.meta.getTransactionMetrics()
        return {
          result,
          downstreamWorkUsed: budget.used,
          databaseQueriesUsed: m.databaseQueries.used,
        }
      })

      expect(metrics.databaseQueriesUsed, `${variant} exercises 600-op cliff`).toBeGreaterThanOrEqual(590)
      expect(metrics.databaseQueriesUsed, `${variant} actual DB ranges <= 600`).toBeLessThanOrEqual(PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS)
      expect(metrics.downstreamWorkUsed, `${variant} budget.used exercises 600-op cliff`).toBeGreaterThanOrEqual(590)
      expect(metrics.downstreamWorkUsed, `${variant} budget.used <= 600`).toBeLessThanOrEqual(PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS)
      expect(metrics.result.hasMore, `${variant} stops cleanly with hasMore: true`).toBe(true)

      // Any job that could not complete inside budget MUST stay unmarked (never misclassified as not_web).
      const jobStatuses = await t.run(async ctx =>
        await Promise.all(unmarkedJobIds.map(async id => (await ctx.db.get(id))?.publicSourceAuditStatus ?? null)),
      )
      expect(jobStatuses.some(status => status === null), `${variant} leaves deferred jobs unmarked for continuation`).toBe(true)
      expect(jobStatuses.every(status => status === null || status === 'web_tracked')).toBe(true)
    }

    // Positive control: small void with unmarked unkeyed job fits well inside 600-op ceiling and finishes with hasMore: false.
    const smallT = convexTest({ schema, modules, transactionLimits: true })
    const smallGraph = await seedPublicWebGraph({
      runtime: smallT,
      legacyUnmarked: true,
      includeSecondUnmarkedWebSource: true,
      sourcePolicy: 'folder_plus_web',
    })
    const smallJobId = await smallT.run(async (ctx) => {
      return await ctx.db.insert('learnJobs', {
        userId: smallGraph.userId,
        learningVoidId: smallGraph.voidId,
        studyPlanRevisionId: smallGraph.planRevisionId,
        blueprintRevisionId: smallGraph.blueprintRevisionId,
        studySessionId: smallGraph.sessionId,
        type: 'session_content_generation',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'opt1b-f3-small-control-job',
        inputDigest: `sha256:${'c'.repeat(64)}`,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        expectedSessionRevision: 1,
        attempts: 0,
        dispatchSupportingSourceSnapshotIds: [smallGraph.snapshotId, smallGraph.secondSnapshotId!],
        createdAt: now - 5_000,
        updatedAt: now - 5_000,
      })
    })
    const smallMetrics = await smallT.mutation(async (ctx) => {
      const budget = { used: 0, limit: PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS }
      const result = await protectWithdrawnSnapshotDownstreamRows(ctx, {
        userId: smallGraph.userId,
        learningVoidId: smallGraph.voidId,
        sourceSnapshotId: smallGraph.snapshotId,
      }, budget)
      const m = await ctx.meta.getTransactionMetrics()
      return {
        result,
        downstreamWorkUsed: budget.used,
        databaseQueriesUsed: m.databaseQueries.used,
      }
    })
    expect(smallMetrics.result.hasMore).toBe(false)
    expect(smallMetrics.result.backfilledJobs).toBeGreaterThanOrEqual(1)
    expect(smallMetrics.databaseQueriesUsed).toBeLessThanOrEqual(PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS)
    expect(smallMetrics.downstreamWorkUsed).toBeLessThanOrEqual(PHASE_G_WITHDRAWN_VOID_INLINE_MAX_RANGE_OPS)
    expect((await smallT.run(ctx => ctx.db.get(smallJobId)))?.publicSourceAuditStatus).toBe('web_tracked')
    vi.clearAllTimers()
  }, 60_000)
})
