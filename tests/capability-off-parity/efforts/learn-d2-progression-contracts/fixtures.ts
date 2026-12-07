import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { symmetricEncrypt } from 'better-auth/crypto'
import { api, components, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { privacyDigest } from '../../../../convex/lib/learnV2ResponsePrivacy'
import { encryptCalendarToken } from '../../../../shared/calendar-token-encryption'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../../../../shared/learn-v2-session-content'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, CONVEX, environment, SITE } from '../../environment'

export const learner = {
  name: 'Ordinary learner',
  tokenIdentifier: 'https://fixture.invalid|d1-slice-5-learner',
}
export const userId = learner.tokenIdentifier

export function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

export const RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain from the evidence.',
  passingScorePercent: 80,
  criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }],
}

export const planSchedulingInput = {
  version: 'learn-v2.schedule-input.v1' as const,
  timezone: 'UTC',
  startLocalDate: '2026-10-05',
  targetLocalDate: '2026-10-09',
  sessionMinutes: 30,
  minRestMinutes: 720,
  availability: [
    { weekday: 1, start: '09:00', end: '13:00' },
    { weekday: 2, start: '09:00', end: '13:00' },
    { weekday: 3, start: '09:00', end: '13:00' },
    { weekday: 4, start: '09:00', end: '13:00' },
    { weekday: 5, start: '09:00', end: '13:00' },
  ],
  blackoutDates: [] as string[],
  reviewIntervalsDays: [1],
}

export const openRouterMasteryOutbound = [{
  method: 'POST',
  urlPrefix: 'https://gateway.ai.cloudflare.com/',
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    id: 'gen-s4-mastery-1',
    model: 'openai/gpt-4o-mini',
    choices: [{
      index: 0,
      finish_reason: 'stop',
      message: {
        role: 'assistant',
        content: JSON.stringify({ criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [] }),
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }),
}]

export async function seedEntitledUser(t: Backend, ownerId = userId, name = learner.name) {
  await t.run(async (ctx) => {
    const existing = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ownerId)).unique()
    const entitlements = {
      learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
    }
    if (existing) {
      await ctx.db.patch(existing._id, entitlements)
    }
    else {
      await ctx.db.insert('users', { tokenIdentifier: ownerId, name, ...entitlements })
    }
  })
}

export async function seedSlice4Graph(t: Backend, ownerId = userId) {
  await seedEntitledUser(t, ownerId)
  return await t.run(async (ctx) => {
    const now = CLOCK
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Slice 4 sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: ownerId, folderId, title: 'Slice 4 Physics', status: 'active', revision: 1, createdAt: now, updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: ownerId, blueprintId, learningVoidId, revision: 1, recordRevision: 3, status: 'accepted', createdAt: now, updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: ownerId, blueprintRevisionId, order: 0, title: 'Kinematics',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: ownerId, studyPlanId, learningVoidId, revision: 1, recordRevision: 5, status: 'accepted',
      blueprintRevisionId, blueprintRecordRevision: 3, timezone: 'UTC', createdAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2,
      scheduledStartAt: now + 3_600_000, scheduledEndAt: now + 5_100_000, timezone: 'UTC',
    })
    const jobId = await ctx.db.insert('learnJobs', {
      userId: ownerId, learningVoidId, blueprintRevisionId, type: 'blueprint_generation', status: 'queued',
      revision: 1, idempotencyKey: 'd1-slice4-seed-job-01', attempts: 0, createdAt: now, updatedAt: now,
    })
    const connectionId = await ctx.db.insert('calendarConnections', {
      userId: ownerId, provider: 'google', accessToken: btoa('s4-access'), refreshToken: btoa('s4-refresh'),
      expiresAt: now + 3_600_000, timezone: 'UTC', status: 'connected', connectedAt: now,
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.events.owned',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
      learnV2ConsentVersion: 1,
    })
    const projectionId = await ctx.db.insert('calendarProjections', {
      userId: ownerId, calendarConnectionId: connectionId, studySessionId, studyPlanRevisionId,
      pinnedPlanRevision: 1, pinnedSessionRevision: 2, provider: 'google', externalEventId: 'b00000000000000000001',
      status: 'projected', createdAt: now, updatedAt: now,
    })
    const proposalId = await ctx.db.insert('calendarReconciliationProposals', {
      userId: ownerId, calendarConnectionId: connectionId, projectionId, kind: 'moved', status: 'open',
      expectedPlanRecordRevision: 5, expectedSessionRevision: 2, expiresAt: now + 3_600_000, createdAt: now, updatedAt: now,
    })
    return {
      folderId, learningVoidId, blueprintId, blueprintRevisionId, objectiveId,
      studyPlanId, studyPlanRevisionId, studySessionId, jobId, connectionId, projectionId, proposalId,
    }
  })
}

export async function seedOrdinaryCanvasGraph(t: Backend, ownerId = userId) {
  await seedEntitledUser(t, ownerId)
  return await t.run(async (ctx) => {
    const now = CLOCK
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Slice 4 canvas sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: ownerId, folderId, title: 'Explain gravity', status: 'active', revision: 1, createdAt: now, updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: ownerId, blueprintId, learningVoidId, revision: 1, recordRevision: 3, status: 'accepted', createdAt: now, updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: ownerId, blueprintRevisionId, order: 0, title: 'Explain gravity', assessmentContract: RUBRIC,
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: ownerId, studyPlanId, learningVoidId, revision: 1, recordRevision: 5, status: 'accepted',
      blueprintRevisionId, blueprintRecordRevision: 3, acceptedAt: now, createdAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2,
      scheduledStartAt: now - 1_000, scheduledEndAt: now + 30 * 60_000, timezone: 'UTC',
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: ownerId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published',
      inputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1', providerModel: 'test/mastery-model',
      assessmentRubricSnapshot: JSON.stringify(RUBRIC), createdAt: now, publishedAt: now,
    })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 0, kind: 'explanation', content: 'Gravity attracts masses.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 1, kind: 'independent_application', content: 'Explain why an apple falls.', claimOrdersJson: '[0,1]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 2, kind: 'worked_example', content: 'The apple accelerates toward Earth.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 3, kind: 'faded_example', content: 'Think about mass and distance.', claimOrdersJson: '[0]' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'gravity-source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: ownerId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now,
    })
    await ctx.db.insert('learnObjectiveSources', { userId: ownerId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 0, claim: 'Gravity attracts masses.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', {
      userId: ownerId, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available',
    })
    const laterSourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'apple-source' })
    const laterSourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: ownerId, sourceIdentityId: laterSourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now,
    })
    await ctx.db.insert('learnObjectiveSources', { userId: ownerId, objectiveId, sourceSnapshotId: laterSourceSnapshotId, coverage: 'strong' })
    const laterExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId: laterSourceSnapshotId, locator: 'p:2', excerpt: 'Earth attracts nearby apples.', rightsStatus: 'permitted' })
    const laterClaimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 1, claim: 'Earth attracts nearby apples.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', {
      userId: ownerId, sessionContentClaimId: laterClaimId, sourceExcerptId: laterExcerptId, sourceSnapshotId: laterSourceSnapshotId,
      entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available',
    })
    return { folderId, learningVoidId, blueprintRevisionId, objectiveId, studyPlanRevisionId, studySessionId, sessionContentId, sourceIdentityId, sourceSnapshotId }
  })
}

export async function seedAttachedCanvas(t: Backend) {
  const graph = await seedOrdinaryCanvasGraph(t)
  const attached = await t.withIdentity(learner).mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 2,
    idempotencyKey: 's4_setup_attach_canvas_01',
  })
  if (attached.kind !== 'attached') throw new Error(`Expected attached Canvas, got ${attached.kind}`)
  return { ...graph, threadId: attached.threadId, activityId: attached.activityId }
}

export async function seedStartedCanvas(t: Backend) {
  const attached = await seedAttachedCanvas(t)
  await t.withIdentity(learner).mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: attached.studySessionId,
    expectedSessionRevision: 2,
    expectedContentRevision: 1,
    idempotencyKey: 's4_setup_start_canvas_01',
  })
  const threadRevision = await t.run(async (ctx) => {
    const thread = await ctx.db.get(attached.threadId)
    if (!thread) throw new Error('Expected started Canvas thread')
    return thread.revision
  })
  return { ...attached, threadRevision }
}

export async function seedStandaloneDraft(t: Backend) {
  await seedEntitledUser(t)
  const created = await t.withIdentity(learner).mutation(api.learnAdaptiveDrafts.createThreadDraft, {
    need: 'Understand thermodynamics',
    intent: 'understand',
    availableTime: '15',
    sourceScope: { kind: 'none' },
    idempotencyKey: 's4_setup_standalone_draft_01',
  })
  if (created.kind !== 'created') throw new Error(`Expected standalone draft, got ${created.kind}`)
  return { threadId: created.thread.id, revision: created.thread.revision }
}

export async function seedStandaloneDiagnostic(t: Backend) {
  const draft = await seedStandaloneDraft(t)
  const owner = t.withIdentity(learner)
  const prepared = await owner.mutation(api.learnAdaptiveClarifications.prepareInitialDecision, {
    threadId: draft.threadId,
    expectedRevision: draft.revision,
    idempotencyKey: 's4_setup_prepare_decision_01',
  })
  if (prepared.kind !== 'ok') throw new Error(`Expected prepareInitialDecision ok, got ${prepared.kind}`)
  let revision = prepared.revision
  if (prepared.value.status === 'pending') {
    const resolved = await owner.mutation(api.learnAdaptiveClarifications.resolveClarification, {
      threadId: draft.threadId,
      expectedRevision: revision,
      idempotencyKey: 's4_setup_resolve_clarification_01',
      resolution: { kind: 'skip' },
    })
    if (resolved.kind !== 'ok') throw new Error(`Expected resolveClarification ok, got ${resolved.kind}`)
    revision = resolved.revision
  }
  const continued = await owner.mutation(api.learnAdaptiveRecovery.continueDraft, {
    threadId: draft.threadId,
    expectedRevision: revision,
    idempotencyKey: 's4_setup_continue_draft_01',
  })
  if (continued.kind !== 'ok') throw new Error(`Expected continueDraft ok, got ${continued.kind}`)
  return { threadId: draft.threadId, activityId: continued.value.activityId, revision: continued.revision }
}

export async function seedBlueprintSourceReview(t: Backend) {
  await seedEntitledUser(t)
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Blueprint Sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Thermodynamics', status: 'source_review', revision: 2, createdAt: CLOCK, updatedAt: CLOCK,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId, blueprintId, learningVoidId, revision: 1, recordRevision: 2, status: 'source_review',
      intentVersion: 'learn-v2.blueprint-intent.v1', desiredOutcome: 'Master the first law of thermodynamics',
      mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only', sessionMinutes: 25,
      createdAt: CLOCK, updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId, learningVoidId, origin: 'user_url', externalKey: 's4-thermo-source',
      publicLocator: 'https://physics.parity.invalid/thermo', title: 'First Law Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
      publicLocator: 'https://physics.parity.invalid/thermo', createdAt: CLOCK,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Energy is conserved in isolated systems.', rightsStatus: 'permitted',
    })
    return { folderId, learningVoidId, blueprintId, blueprintRevisionId, sourceSnapshotId }
  })
}

export async function seedQueuedBlueprintJob(t: Backend) {
  const bp = await seedBlueprintSourceReview(t)
  const job = await t.withIdentity(learner).mutation(api.learnV2Blueprints.startBlueprintGeneration, {
    learningVoidId: bp.learningVoidId, blueprintRevisionId: bp.blueprintRevisionId,
    expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2, idempotencyKey: 's4_setup_bp_job_01',
  })
  return { ...bp, jobId: job._id, jobRevision: job.revision }
}

export async function seedLeasedBlueprintJob(t: Backend) {
  const queued = await seedQueuedBlueprintJob(t)
  const leased = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
    tokenIdentifier: userId, jobId: queued.jobId, expectedRevision: queued.jobRevision,
  })
  if (leased.kind !== 'leased') throw new Error(`Expected leased blueprint job, got ${leased.kind}`)
  return { ...queued, leaseToken: leased.leaseToken, jobRevision: leased.revision }
}

export async function seedRunningBlueprintJob(t: Backend) {
  const leased = await seedLeasedBlueprintJob(t)
  const begun = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, {
    tokenIdentifier: userId, jobId: leased.jobId, leaseToken: leased.leaseToken, expectedRevision: leased.jobRevision,
  })
  if (begun.status !== 'running') throw new Error(`Expected running blueprint job, got ${begun.status}`)
  return { ...leased, jobRevision: begun.revision }
}

export function validBlueprintCandidate(sourceSnapshotId: Id<'learnSourceSnapshots'>) {
  return {
    version: 'learn-v2.blueprint-candidate.v1' as const,
    generatorVersion: 'parity-generator.v1',
    milestones: [
      { key: 'foundations', order: 0, title: 'Foundations' },
      { key: 'practice', order: 1, title: 'Practice' },
      { key: 'transfer', order: 2, title: 'Transfer' },
    ],
    objectives: Array.from({ length: 6 }, (_, index) => ({
      key: `objective-${index + 1}`,
      milestoneKey: index < 2 ? 'foundations' : index < 4 ? 'practice' : 'transfer',
      order: index,
      title: `Objective ${index + 1}`,
      capability: `Apply capability ${index + 1} to a bounded case`,
      estimatedMinutes: 25,
      coverage: 'strong' as const,
      sourceSnapshotIds: [sourceSnapshotId],
      gapSourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
      prerequisiteObjectiveKeys: index === 0 ? [] : [`objective-${index}`],
      assessmentContract: {
        version: 'learn-v2.assessment.v1' as const,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: `Apply capability ${index + 1} to a novel case.`,
        passingScorePercent: 80 as const,
        criteria: [
          { key: 'accuracy', description: 'Uses accepted evidence accurately.', weightPercent: 60 },
          { key: 'application', description: 'Applies the capability.', weightPercent: 40 },
        ],
      },
    })),
  }
}

export async function seedPlanBlueprint(t: Backend) {
  await seedEntitledUser(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Slice 4 plan sources' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId, title: 'Slice 4 plan void', idempotencyKey: 's4-setup-plan-void',
  })
  const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: learningVoid!._id, expectedVoidRevision: 1, idempotencyKey: 's4-setup-plan-blueprint',
  })
  const { objectiveIds, snapshotId, excerptId } = await t.run(async (ctx) => {
    await ctx.db.patch(learningVoid!._id, { status: 'plan_review', activeBlueprintRevisionId: blueprint!._id, revision: 5 })
    await ctx.db.patch(blueprint!._id, { status: 'accepted', recordRevision: 4 })
    const objectiveIds = await Promise.all([0, 1].map(order => ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId: blueprint!._id, order, title: `Objective ${order + 1}`, estimatedMinutes: 30, assessmentContract: RUBRIC,
    })))
    await ctx.db.insert('learnObjectivePrerequisites', {
      userId, blueprintRevisionId: blueprint!._id, objectiveId: objectiveIds[1]!, prerequisiteObjectiveId: objectiveIds[0]!,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId, learningVoidId: learningVoid!._id, origin: 'user_url', externalKey: 'https://source.parity.invalid/s4-study',
    })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId, learningVoidId: learningVoid!._id, sourceIdentityId, blueprintRevisionId: blueprint!._id,
      revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId, sourceSnapshotId: snapshotId, locator: 'section:1', excerpt: 'The accepted source explains the worked example.', rightsStatus: 'permitted',
    })
    for (const objectiveId of objectiveIds) {
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
    }
    return { objectiveIds, snapshotId, excerptId }
  })
  return { owner, folderId, learningVoidId: learningVoid!._id, blueprintRevisionId: blueprint!._id, objectiveIds, snapshotId, excerptId }
}

export async function seedPlanPreview(t: Backend) {
  const scope = await seedPlanBlueprint(t)
  const preview = await scope.owner.mutation(api.learnV2Plans.createPlanPreview, {
    learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
    expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 's4-setup-plan-preview',
    schedulingInput: planSchedulingInput,
  })
  return { ...scope, studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'> }
}

export async function seedAcceptedPlan(t: Backend) {
  const scope = await seedPlanPreview(t)
  await scope.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
    studyPlanRevisionId: scope.studyPlanRevisionId, expectedVoidRevision: 5,
    expectedPlanRecordRevision: 1, idempotencyKey: 's4-setup-plan-accept',
  })
  const firstSession = await t.run(async ctx =>
    await ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', userId).eq('studyPlanRevisionId', scope.studyPlanRevisionId))
      .first(),
  )
  if (!firstSession) throw new Error('Expected a scheduled study session')
  const job = await t.run(async (ctx) => {
    const rows = await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', userId)).take(4)
    const found = rows.find(row => row.type === 'session_content_generation')
    if (!found) throw new Error('Expected queued session_content_generation job')
    return found
  })
  return { ...scope, firstSession, jobId: job._id }
}

export async function seedRunningSessionContentJob(t: Backend) {
  const fixture = await seedAcceptedPlan(t)
  const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
    tokenIdentifier: userId, jobId: fixture.jobId, expectedRevision: 1,
  })
  if (lease.kind !== 'leased') throw new Error('Expected session-content job to lease')
  const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
    tokenIdentifier: userId, jobId: fixture.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision,
  })
  if (begun.status !== 'running') throw new Error('Expected session-content job to start running')
  return { ...fixture, leaseToken: lease.leaseToken, expectedRevision: begun.revision }
}

export function sessionContentCandidateJson(snapshotId: Id<'learnSourceSnapshots'>) {
  return JSON.stringify({
    version: 'learn-v2.session-content.v1',
    generatorVersion: 's4-parity-session',
    assessmentRubric: RUBRIC,
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
      kind, order, content: `${kind} ordinary example`, claimOrders: [0],
    })),
    claims: [{
      order: 0, claim: 'The accepted source explains the worked example.', supportSourceSnapshotIds: [String(snapshotId)],
    }],
  })
}

export function sessionContentVerifierJson(snapshotId: Id<'learnSourceSnapshots'>, excerptId: Id<'learnSourceExcerpts'>) {
  return JSON.stringify({
    version: 'learn-v2.entailment.v2',
    decisions: [{
      claimOrder: 0, sourceSnapshotId: String(snapshotId), sourceExcerptId: String(excerptId),
      decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.99,
    }],
  })
}

export async function seedMapReviewFixture(t: Backend) {
  await seedEntitledUser(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Slice 4 map review' })
  const ids = await t.run(async (ctx) => {
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Map review void', status: 'map_review', revision: 2, createdAt: CLOCK, updatedAt: CLOCK,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId, blueprintId, learningVoidId, revision: 1, recordRevision: 2, status: 'map_review', createdAt: CLOCK, updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId, learningVoidId, origin: 'user_url', externalKey: 's4-map-source', title: 'Map source',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK, updatedAt: CLOCK,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted',
    })
    const milestoneIds: Id<'learnMilestones'>[] = []
    for (let m = 0; m < 3; m++) {
      milestoneIds.push(await ctx.db.insert('learnMilestones', { userId, blueprintRevisionId, order: m, title: `Milestone ${m + 1}` }))
    }
    const objectiveIds: Id<'learnObjectives'>[] = []
    for (let o = 0; o < 6; o++) {
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, stableKey: `o${o + 1}`, milestoneId: milestoneIds[Math.floor(o / 2)]!, order: o,
        title: `Objective ${o + 1}`, capability: `Explain topic ${o + 1} from evidence`, estimatedMinutes: 30,
        depth: 'working', coverage: 'strong', assessmentContract: RUBRIC,
      })
      objectiveIds.push(objectiveId)
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    }
    return { folderId, learningVoidId, blueprintRevisionId, sourceSnapshotId, sourceExcerptId, objectiveId: objectiveIds[0]!, objectiveIds }
  })
  return { owner, ...ids }
}

export async function seedCalibrationFixture(t: Backend, opts: { reserve?: boolean, dispatch?: boolean, recordAttempts?: number } = {}) {
  const scope = await seedMapReviewFixture(t)
  await scope.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
    blueprintRevisionId: scope.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 's4-cal-accept-map',
  })
  const excerptHash = `sha256:${createHash('sha256').update('Gravity attracts masses.').digest('hex')}`
  const rubricSnapshot = JSON.stringify(RUBRIC)
  const makeReserveArgs = (objectiveId: Id<'learnObjectives'>, idempotencyKey: string) => ({
    tokenIdentifier: userId, blueprintRevisionId: scope.blueprintRevisionId, objectiveId,
    expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3, response: 'Gravity attracts masses proportionally.',
    confidence: 4, usedHint: false, usedReveal: false, idempotencyKey,
  })
  const makeRecordArgs = (objectiveId: Id<'learnObjectives'>, idempotencyKey: string, jobId: Id<'learnJobs'>, leaseToken: string) => ({
    tokenIdentifier: userId, blueprintRevisionId: scope.blueprintRevisionId, objectiveId,
    expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3, idempotencyKey, serverScorePercent: 90,
    usedHint: false, usedReveal: false, confidence: 4, rubricVersion: 'learn-v2.assessment.v1',
    response: 'Gravity attracts masses proportionally.', scorerVersion: 'learn-v2.calibration-scorer.v1',
    scorerModel: 'openai/gpt-4o-mini',
    criterionResultsJson: JSON.stringify([{ key: 'accuracy', awarded: true, rationale: 'Matches evidence.' }]),
    rubricSnapshot, providerResponseId: `s4-cal-resp-${idempotencyKey}`, scoringJobId: jobId, scoringLeaseToken: leaseToken,
    scoredSourceSnapshotIds: [scope.sourceSnapshotId],
    scoredContentRevisionPins: [{
      sourceSnapshotId: String(scope.sourceSnapshotId), sourceExcerptId: String(scope.sourceExcerptId),
      locator: 'p:1', revision: 1, recordRevision: 1, sourceRevision: null, evidenceContentHash: excerptHash,
    }],
    scoredVerifierVersions: ['learn-v2.calibration-evidence-policy.v1'],
  })
  for (let i = 0; i < (opts.recordAttempts ?? 0); i++) {
    const objId = scope.objectiveIds[i]!
    const key = `s4-cal-setup-${i + 1}`
    const reserved = await t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, makeReserveArgs(objId, key))
    if (reserved.kind !== 'acquired') throw new Error(`Expected acquired calibration job, got ${reserved.kind}`)
    await t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
      tokenIdentifier: userId, jobId: reserved.jobId, leaseToken: reserved.leaseToken, expectedRevision: reserved.revision,
    })
    await t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, makeRecordArgs(objId, key, reserved.jobId, reserved.leaseToken))
  }
  let jobId: Id<'learnJobs'> | undefined
  let leaseToken: string | undefined
  let revision: number | undefined
  if (opts.reserve || opts.dispatch) {
    const reserved = await t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, makeReserveArgs(scope.objectiveId, 's4-cal-attempt'))
    if (reserved.kind !== 'acquired') throw new Error(`Expected acquired calibration job, got ${reserved.kind}`)
    jobId = reserved.jobId
    leaseToken = reserved.leaseToken
    revision = reserved.revision
    if (opts.dispatch) {
      const dispatched = await t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
        tokenIdentifier: userId, jobId, leaseToken, expectedRevision: revision,
      })
      revision = dispatched.revision
    }
  }
  return { ...scope, makeReserveArgs, makeRecordArgs, jobId, leaseToken, revision }
}

export async function seedStartedMasteryFixture(t: Backend) {
  const scope = await seedOrdinaryCanvasGraph(t)
  await t.withIdentity(learner).mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: scope.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 's4-setup-mastery-start',
  })
  const baseArgs = {
    studySessionId: scope.studySessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
    expectedPlanRecordRevision: 5, expectedBlueprintRecordRevision: 3,
    response: 'Gravity attracts masses toward each other.', confidence: 4, idempotencyKey: 's4-mastery-attempt',
  }
  return { ...scope, baseArgs }
}

export async function seedLeasedMasteryFixture(t: Backend, dispatch = true) {
  const scope = await seedStartedMasteryFixture(t)
  const begun = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, { tokenIdentifier: userId, ...scope.baseArgs })
  if (begun.kind !== 'acquired') throw new Error(`Expected acquired mastery scoring job, got ${begun.kind}`)
  if (dispatch) {
    await t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken,
    })
  }
  return { ...scope, jobId: begun.jobId, leaseToken: begun.leaseToken }
}

export async function seedSourceFixture(t: Backend, status: 'evaluated' | 'user_accepted' = 'evaluated') {
  await seedEntitledUser(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Slice 4 source review' })
  const ids = await t.run(async (ctx) => {
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Source review void', status: 'source_review', revision: 2, createdAt: CLOCK, updatedAt: CLOCK,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: CLOCK, updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId, learningVoidId, origin: 'user_url', externalKey: 's4-source-key',
      canonicalUrl: 'https://example.invalid/s4-source', publicLocator: 'https://example.invalid/s4-source', title: 'Slice 4 source',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status, effectiveStatus: status, rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK, updatedAt: CLOCK,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted',
    })
    return { folderId, learningVoidId, blueprintRevisionId, sourceIdentityId, sourceSnapshotId }
  })
  return { owner, ...ids }
}

export async function seedRetentionDocContributionFixture(t: Backend) {
  const scope = await seedAttachedCanvas(t)
  return await t.run(async (ctx) => {
    const documentId = await ctx.db.insert('documents', {
      userId, folderId: scope.folderId, filename: 's4-contrib.pdf', fileSize: 1024, status: 'success',
    })
    await ctx.db.insert('learningThreadContributions', {
      userId, threadId: scope.threadId, sourceFeature: 'documents', sourceIdentity: String(documentId),
      sourceRevision: 'rev-1', contributionKind: 'source', provenanceVersion: 'learn-adaptive.contribution.v1',
      provenanceKey: 's4-contrib-1', classification: 'non_factual', metadata: {}, sourceStatus: 'available',
      idempotencyKeyHash: `sha256:${'1'.repeat(64)}`, requestFingerprint: `sha256:${'2'.repeat(64)}`, createdAt: CLOCK,
    })
    return { documentId }
  })
}

export async function seedDocFixture(t: Backend, status: 'processing' | 'indexing' | 'success' | 'failed') {
  await seedEntitledUser(t)
  const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 doc folder' })
  const r2Key = `s4-parity/${folderId}/notes.md`
  const documentId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('documents', {
      userId, folderId, filename: 'notes.md', fileSize: 256, status,
      r2Key: status === 'processing' ? undefined : r2Key,
      contentHash: status === 'success' ? 'a'.repeat(64) : undefined,
      sourceRevision: status === 'success' ? `sha256:${'a'.repeat(64)}` : undefined,
    })
    await ctx.db.patch(folderId, { documentCount: 1 })
    return id
  })
  return { folderId, documentId, r2Key }
}

export async function seedActiveFolderDeletionJob(t: Backend, updatedAt = CLOCK) {
  await seedEntitledUser(t)
  const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 deleting folder' })
  const jobId = await t.run(async (ctx) => {
    return await ctx.db.insert('folderDeletionJobs', {
      userId, rootFolderId: folderId, status: 'active', generation: 1, anyCleanupEnqueued: false,
      deletedFolders: 0, deletedDocuments: 0, createdAt: updatedAt, updatedAt,
    })
  })
  return { folderId, jobId }
}

export const ingestTextR2Put = {
  method: 'PUT',
  urlPrefix: 'https://ci-only-r2-bucket.r2.parity.invalid/fixture.invalid_d1-slice-5-learner/',
  bodyIncludes: 'Gravity attracts masses toward each other.',
  once: true,
  status: 200,
  headers: { etag: '"s4-r2-etag"' },
  body: '',
}

export async function seedConnectedCalendarFixture(
  t: Backend,
  mode: 'none' | 'reserving' | 'creating' | 'projected' | 'proposal' | 'expired_proposal' = 'none',
) {
  const scope = await seedAcceptedPlan(t)
  const key = environment.CALENDAR_TOKEN_ENCRYPTION_KEY!
  const accessToken = await encryptCalendarToken('s4-fixture-access', key)
  const refreshToken = await encryptCalendarToken('s4-fixture-refresh', key)
  const connectionId = await scope.owner.mutation(api.calendarConnections.upsertConnection, {
    provider: 'google', accessToken, refreshToken, expiresAt: CLOCK + 3_600_000, timezone: 'UTC',
    grantedScopes: [
      'https://www.googleapis.com/auth/calendar.events.owned',
      'https://www.googleapis.com/auth/calendar.events.freebusy',
    ],
    learnV2ConsentVersion: 1,
  })
  const extra = await t.run(async (ctx) => {
    if (mode === 'none') return {}
    const status = mode === 'reserving' ? 'reserving' as const : mode === 'creating' ? 'creating' as const : 'projected' as const
    const lease = mode === 'reserving' || mode === 'creating'
      ? { providerCreateLeaseToken: 's4-cal-lease', providerCreateLeaseExpiresAt: CLOCK + 60_000 }
      : {}
    const projectionId = await ctx.db.insert('calendarProjections', {
      userId, calendarConnectionId: connectionId, studySessionId: scope.firstSession._id,
      studyPlanRevisionId: scope.studyPlanRevisionId, pinnedPlanRevision: 2, pinnedSessionRevision: scope.firstSession.revision,
      provider: 'google', externalEventId: 'b00000000000000000010', status, ...lease,
      ...(status === 'projected' ? { projectedAt: CLOCK - 60_000 } : {}),
      createdAt: CLOCK - 60_000, updatedAt: CLOCK - 60_000,
    })
    const proposalId = mode === 'proposal' || mode === 'expired_proposal'
      ? await ctx.db.insert('calendarReconciliationProposals', {
          userId, calendarConnectionId: connectionId, projectionId, kind: 'moved', status: 'open',
          expectedPlanRecordRevision: 2, expectedSessionRevision: scope.firstSession.revision,
          proposedStartAt: scope.firstSession.scheduledStartAt + 3_600_000,
          proposedEndAt: (scope.firstSession.scheduledEndAt ?? scope.firstSession.scheduledStartAt + 1_800_000) + 3_600_000,
          expiresAt: mode === 'expired_proposal' ? CLOCK - 1_000 : CLOCK + 86_400_000,
          createdAt: CLOCK - 2_000, updatedAt: CLOCK - 2_000,
        })
      : undefined
    return { projectionId, proposalId }
  })
  return { ...scope, connectionId, ...extra }
}

export async function seedPilotRoots(t: Backend) {
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot S4', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Pilot Void S4', pilotScoped: true, status: 'draft', revision: 1, createdAt: CLOCK, updatedAt: CLOCK,
    })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    await ctx.db.insert('users', {
      tokenIdentifier: userId, name: learner.name, hasPilotAuthority: true, hasPilotContentIds: true, pilotLearningVoidId: learningVoidId,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, pilotScoped: true, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId, learningVoidId, blueprintId, pilotScoped: true, revision: 1, recordRevision: 1, status: 'draft', createdAt: CLOCK, updatedAt: CLOCK,
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId, pilotScoped: true, order: 0, title: 'Equal Groups', depth: 'working',
    })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', {
      userId, folderId, learningVoidId, objectiveId, creationKey: 'd1-slice-4-pilot-root',
    })
    for (const [table, rowId] of [
      ['folders', folderId], ['learningVoids', learningVoidId], ['learnBlueprints', blueprintId],
      ['learnBlueprintRevisions', blueprintRevisionId], ['learnObjectives', objectiveId],
    ] as const) {
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
      await ctx.db.insert('learnPilotContentIds', { userId, rowId })
    }
    return { folderId, learningVoidId, markerId }
  })
}

export async function seedPilotInventoryPageInput(t: Backend) {
  const { markerId } = await seedPilotRoots(t)
  const walk = { id: 'd1-slice-4-inventory-walk', expiresAt: CLOCK + 86_400_000 }
  const cursor = { markerId, tableIndex: 0, pageCursor: null, walk }
  const nextDigest = await privacyDigest(cursor)
  await t.run(async (ctx) => {
    await ctx.db.insert('learnPilotInventoryFrontiers', {
      markerId, walkId: walk.id, depth: 0, expiresAt: walk.expiresAt,
      data: JSON.stringify({
        request: 'prior-page-request', next: nextDigest,
        page: {
          markerId, table: 'attemptAnswers', tableIndex: 0, tableCount: 1, rowsChecked: 0, unresolvedRows: 0,
          matches: { classicOrForeignRows: 0, chatSources: 0, contributionSources: 0, cleanupReferences: 0, savedScopes: 0, extraObjectives: 0 },
          next: null,
        },
      }),
    })
  })
  return { args: { markerId, tableIndex: 0, cursor } }
}

function modPow(base: bigint, exp: bigint, mod: bigint) {
  let result = 1n, b = base % mod, e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    e >>= 1n
    b = (b * b) % mod
  }
  return result
}
function isProbablePrime(n: bigint) {
  if (n < 2n) return false
  const witnesses = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]
  for (const p of witnesses) {
    if (n === p) return true
    if (n % p === 0n) return false
  }
  let d = n - 1n, s = 0
  while ((d & 1n) === 0n) { d >>= 1n; s++ }
  for (const a of witnesses) {
    let x = modPow(a, d, n)
    if (x === 1n || x === n - 1n) continue
    let composite = true
    for (let r = 1; r < s; r++) {
      x = (x * x) % n
      if (x === n - 1n) { composite = false; break }
    }
    if (composite) return false
  }
  return true
}
function nextPrime(start: bigint) { let n = start | 1n; while (!isProbablePrime(n)) n += 2n; return n }
function modInverse(a: bigint, m: bigint) {
  let [oldR, r] = [a, m], [oldS, s] = [1n, 0n]
  while (r !== 0n) { const q = oldR / r; [oldR, r] = [r, oldR - q * r]; [oldS, s] = [s, oldS - q * s] }
  return ((oldS % m) + m) % m
}
function bigintBase64Url(n: bigint, byteLength?: number) {
  let hex = n.toString(16)
  if (hex.length % 2) hex = `0${hex}`
  if (byteLength) hex = hex.padStart(byteLength * 2, '0')
  return Buffer.from(hex, 'hex').toString('base64url')
}

let cachedRs256Jwk: { publicWebKey: Record<string, string>, privateWebKey: Record<string, string> } | undefined
function deterministicRs256Jwk() {
  if (cachedRs256Jwk) return cachedRs256Jwk
  const p = nextPrime((1n << 1023n) + (1n << 1022n) + 0x123456789abcdef1n)
  const q = nextPrime((1n << 1023n) + (1n << 1022n) + 0x987654321fedcba3n)
  const n = p * q, e = 65537n, phi = (p - 1n) * (q - 1n), d = modInverse(e, phi)
  const nEnc = bigintBase64Url(n, 256), eEnc = bigintBase64Url(e)
  cachedRs256Jwk = {
    publicWebKey: { kty: 'RSA', n: nEnc, e: eEnc },
    privateWebKey: {
      kty: 'RSA', n: nEnc, e: eEnc, d: bigintBase64Url(d, 256), p: bigintBase64Url(p, 128), q: bigintBase64Url(q, 128),
      dp: bigintBase64Url(d % (p - 1n), 128), dq: bigintBase64Url(d % (q - 1n), 128), qi: bigintBase64Url(modInverse(q, p), 128),
    },
  }
  return cachedRs256Jwk
}

export async function signedBetterAuthSession(
  t: Backend,
  email = 'slice5-ordinary@parity.invalid',
  options: { sessionUpdatedAt?: number, verifyToken?: boolean } = {},
) {
  const secret = environment.BETTER_AUTH_SECRET
  if (!secret) throw new Error('Missing pinned BETTER_AUTH_SECRET')
  const { publicWebKey, privateWebKey } = deterministicRs256Jwk()
  const encryptedPrivateKey = await symmetricEncrypt({ key: secret, data: JSON.stringify(privateWebKey) })
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'jwks',
      data: { publicKey: JSON.stringify(publicWebKey), privateKey: JSON.stringify(encryptedPrivateKey), createdAt: CLOCK, alg: 'RS256' },
    },
  })
  const createdUser = await t.mutation(components.betterAuth.adapter.create, {
    input: { model: 'user', data: { name: 'Ordinary learner', email, emailVerified: true, createdAt: CLOCK, updatedAt: CLOCK } },
  }) as { _id: string }
  const sessionToken = 's5-ordinary-parity-session-token-01'
  const sessionUpdatedAt = options.sessionUpdatedAt ?? CLOCK
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'session',
      data: {
        token: sessionToken, userId: createdUser._id, expiresAt: sessionUpdatedAt + 30 * 86_400_000,
        createdAt: sessionUpdatedAt, updatedAt: sessionUpdatedAt,
      },
    },
  })
  const signature = createHmac('sha256', secret).update(sessionToken).digest('base64')
  const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${sessionToken}.${signature}`)}`
  const tokenIdentifier = `${CONVEX}|${createdUser._id}`
  const identity = { name: 'Ordinary learner', subject: createdUser._id, issuer: CONVEX, tokenIdentifier }
  if (options.verifyToken !== false) {
    const tokenRes = await t.fetch('/api/auth/convex/token', { headers: { cookie, origin: SITE } })
    if (tokenRes.status !== 200) throw new Error(`Better Auth cookie verification failed (${tokenRes.status})`)
  }
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
  return { cookie, identity, userId: tokenIdentifier }
}


export async function seedSlice5Graph(t: Backend, ownerId = userId) {
  await seedEntitledUser(t, ownerId)
  return await t.run(async (ctx) => {
    const now = CLOCK
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Slice 5 sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: ownerId, folderId, title: 'Slice 5 Physics', status: 'active', revision: 1, createdAt: now, updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: ownerId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: ownerId, blueprintRevisionId, order: 0, title: 'Kinematics S5',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: ownerId, studyPlanId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted',
      blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'in_progress', revision: 1,
      scheduledStartAt: now, timezone: 'UTC',
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: ownerId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published',
      createdAt: now, publishedAt: now,
    })
    const jobId = await ctx.db.insert('learnJobs', {
      userId: ownerId, learningVoidId, blueprintRevisionId, studySessionId, type: 'mastery_scoring', status: 'queued',
      revision: 1, idempotencyKey: 'd1-slice5-parity-job-01', attempts: 0, createdAt: now, updatedAt: now,
    })
    return {
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      jobId,
      opportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
      responseSlotId: missingId('learnResponseSlots') as Id<'learnResponseSlots'>,
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
      workId: missingId('learnMeasurementDueWork') as Id<'learnMeasurementDueWork'>,
    }
  })
}
