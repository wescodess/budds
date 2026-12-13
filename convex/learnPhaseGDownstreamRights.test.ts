/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../shared/learn-v2-session-content'
import {
  commitVerifiedPublicAccess,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import { resolveAssessmentDisclosureContextForOwner } from './lib/learnV2AssessmentDisclosure'
import { readLearnAssessmentScoringInput } from './lib/learnV2AssessmentScoringInput'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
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
      return {
        ...actual.LEARN_PHASE_G_CAPABILITIES,
        sharedReservationLedger: phaseGFlags.enabled,
        discoveryWaterfall: phaseGFlags.enabled,
        sharedPublicSourceCache: phaseGFlags.enabled,
      }
    },
  }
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
  incompleteProvenance?: 'missing_hash' | 'missing_locator'
  includeSecondWebSource?: boolean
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

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: id.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'user_url',
      externalKey: `url:${submittedUrl}`,
      canonicalUrl: options.incompleteProvenance === 'missing_locator' ? undefined : submittedUrl,
      publicLocator: options.incompleteProvenance === 'missing_locator' ? 'opaque-locator' : fetchedUrl,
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
      publicLocator: options.incompleteProvenance === 'missing_locator' ? 'opaque-locator' : fetchedUrl,
      privateLocator: options.incompleteProvenance === 'missing_locator' ? undefined : fetchedUrl,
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
      locator: options.incompleteProvenance === 'missing_locator' ? 'section:1' : fetchedUrl,
      privateLocator: options.incompleteProvenance === 'missing_locator' ? undefined : fetchedUrl,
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
    if (options.includeSecondWebSource) {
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
        publicRightsKey: committed2.primaryRightsKey,
        publicRightsRevision: committed2.primaryRightsRevision,
        publicAccess: committed2.publicAccess,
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
    // Simulate pre-activation published sessionContent by stripping publicSourceSnapshotIds
    await legacy.t.run(ctx => ctx.db.patch(contentId, { publicSourceSnapshotIds: undefined }))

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
})
