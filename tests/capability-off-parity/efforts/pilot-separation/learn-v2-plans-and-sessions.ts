import { api, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../../../../shared/learn-v2-session-content'
import { encryptCalendarToken } from '../../../../shared/calendar-token-encryption'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, environment } from '../../environment'
import type { Input } from '../../model'
import { learner, ordinaryCanvasGraph, ordinaryCourse, ordinarySpace, ordinaryUser, userId } from './fixtures'

const RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain using the accepted source.',
  passingScorePercent: 80,
  criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }],
}

function planSchedulingInput() {
  return {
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
    blackoutDates: [],
    reviewIntervalsDays: [1],
  }
}

async function seedPlanPreview(t: Backend) {
  const owner = t.withIdentity(learner)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Plan sources' })
  const learningVoid = (await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId,
    title: 'Plan me',
    idempotencyKey: 'ordinary-plan-void',
  }))!
  const blueprint = (await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: learningVoid._id,
    expectedVoidRevision: 1,
    idempotencyKey: 'ordinary-plan-blueprint',
  }))!
  const { objectiveIds, snapshotId, excerptId } = await t.run(async ctx => {
    await ctx.db.patch(learningVoid._id, { status: 'plan_review', activeBlueprintRevisionId: blueprint._id, revision: 5 })
    await ctx.db.patch(blueprint._id, { status: 'accepted', recordRevision: 4 })
    const objectiveIds = await Promise.all([0, 1].map(order => ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: blueprint._id,
      order,
      title: `Objective ${order + 1}`,
      estimatedMinutes: 30,
      assessmentContract: RUBRIC,
    })))
    await ctx.db.insert('learnObjectivePrerequisites', {
      userId,
      blueprintRevisionId: blueprint._id,
      objectiveId: objectiveIds[1]!,
      prerequisiteObjectiveId: objectiveIds[0]!,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId: learningVoid._id,
      origin: 'user_url',
      externalKey: 'https://source.parity.invalid/study-material',
    })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId: learningVoid._id,
      sourceIdentityId,
      blueprintRevisionId: blueprint._id,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: CLOCK,
    })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: snapshotId,
      locator: 'section:1',
      excerpt: 'The accepted source explains the worked example.',
      rightsStatus: 'permitted',
    })
    for (const objectiveId of objectiveIds) {
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
    }
    return { objectiveIds, snapshotId, excerptId }
  })
  const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id,
    expectedVoidRevision: 5,
    expectedBlueprintRecordRevision: 4,
    idempotencyKey: 'ordinary-plan-preview-01',
    schedulingInput: planSchedulingInput(),
  })
  return {
    owner,
    folderId,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id,
    studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
    objectiveIds,
    snapshotId,
    excerptId,
  }
}

async function seedAcceptedPlanWithJob(t: Backend) {
  const fixture = await seedPlanPreview(t)
  await fixture.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
    studyPlanRevisionId: fixture.studyPlanRevisionId,
    expectedVoidRevision: 5,
    expectedPlanRecordRevision: 1,
    idempotencyKey: 'ordinary-plan-accept-setup',
  })
  const job = await t.run(async ctx => {
    const rows = await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', userId)).take(4)
    const found = rows.find(row => row.type === 'session_content_generation')
    if (!found) throw new Error('Expected queued session_content_generation job after plan acceptance')
    return found
  })
  return { ...fixture, jobId: job._id }
}

async function seedRunningSessionContentJob(t: Backend) {
  const fixture = await seedAcceptedPlanWithJob(t)
  const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
    tokenIdentifier: userId,
    jobId: fixture.jobId,
    expectedRevision: 1,
  })
  if (lease.kind !== 'leased') throw new Error('Expected session-content job to lease')
  const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
    tokenIdentifier: userId,
    jobId: fixture.jobId,
    leaseToken: lease.leaseToken,
    expectedRevision: lease.revision,
  })
  if (begun.status !== 'running') throw new Error('Expected session-content job to start running')
  return { ...fixture, leaseToken: lease.leaseToken, expectedRevision: begun.revision }
}

async function seedPastSession(t: Backend) {
  const owner = t.withIdentity(learner)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  const seeded = await ordinaryCanvasGraph(t)
  await t.run(ctx => ctx.db.patch(seeded.studySessionId, {
    status: 'planned',
    revision: 1,
    scheduledStartAt: CLOCK - 7_200_000,
    scheduledEndAt: CLOCK - 3_600_000,
  }))
  return seeded
}

async function seedExpiredSessionContentJob(t: Backend): Promise<Input> {
  const fixture = await seedAcceptedPlanWithJob(t)
  await t.run(ctx => ctx.db.patch(fixture.jobId, {
    status: 'leased',
    leaseToken: 'expired-session-content-lease',
    leaseExpiresAt: CLOCK - 1_000,
    attempts: 1,
  }))
  return {}
}

async function commitCandidateSetup(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision, snapshotId, excerptId } = await seedRunningSessionContentJob(t)
  const candidate = {
    version: 'learn-v2.session-content.v1',
    generatorVersion: 'ordinary-parity-session',
    assessmentRubric: RUBRIC,
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
      kind,
      order,
      content: `${kind} ordinary example`,
      claimOrders: [0],
    })),
    claims: [{
      order: 0,
      claim: 'The accepted source explains the worked example.',
      supportSourceSnapshotIds: [snapshotId],
    }],
  }
  const verification = {
    version: 'learn-v2.entailment.v2',
    decisions: [{
      claimOrder: 0,
      sourceSnapshotId: snapshotId,
      sourceExcerptId: excerptId,
      decision: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2',
      confidence: 0.99,
    }],
  }
  return {
    args: {
      tokenIdentifier: userId,
      jobId,
      leaseToken,
      expectedRevision,
      candidateJson: JSON.stringify(candidate),
      verifierDecisionsJson: JSON.stringify(verification),
    },
  }
}

async function queuedSessionJobSetup(t: Backend): Promise<Input> {
  const { jobId } = await seedAcceptedPlanWithJob(t)
  return { args: { tokenIdentifier: userId, jobId, expectedRevision: 1 } }
}

async function leasedSessionJobSetup(t: Backend): Promise<Input> {
  const { jobId } = await seedAcceptedPlanWithJob(t)
  const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
    tokenIdentifier: userId,
    jobId,
    expectedRevision: 1,
  })
  if (lease.kind !== 'leased') throw new Error('Expected session-content job to lease')
  return { args: { tokenIdentifier: userId, jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision } }
}

async function runningSessionJobSetup(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision } }
}

async function runningSessionProviderResponseSetup(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
  return {
    args: {
      tokenIdentifier: userId,
      jobId,
      leaseToken,
      expectedRevision,
      providerResponseId: 'resp-parity-1',
      providerResponseModel: 'google/gemini-2.5-flash',
    },
  }
}

async function runningSessionTerminalizeSetup(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
  return {
    args: {
      tokenIdentifier: userId,
      jobId,
      leaseToken,
      expectedRevision,
      reason: 'Synthetic generation failure',
      sessionStatus: 'generation_failed',
    },
  }
}

async function seedCalendarSyncFixture(t: Backend, courseCount: number) {
  const { folderId } = await ordinarySpace(t, userId, learner)
  const owner = t.withIdentity(learner)
  const key = environment.CALENDAR_TOKEN_ENCRYPTION_KEY!
  const accessToken = await encryptCalendarToken('fixture-token', key)
  const refreshToken = await encryptCalendarToken('fixture-refresh', key)
  const calendarConnectionId = await owner.mutation(api.calendarConnections.upsertConnection, {
    provider: 'google',
    timezone: 'UTC',
    accessToken,
    refreshToken,
    expiresAt: CLOCK + 3_600_000,
  })
  await t.run(async ctx => {
    await ctx.db.patch(calendarConnectionId, {
      preferences: {
        preferredDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
        morningStart: '09:00',
        eveningEnd: '17:00',
        sessionMinutes: 30,
      },
    })
  })
  for (let i = 0; i < courseCount; i++) {
    const { courseId } = await ordinaryCourse(t, folderId, userId, 1)
    await t.run(ctx => ctx.db.patch(courseId, { completedSectionCount: 0, totalSectionCount: 1 }))
  }
  return { calendarConnectionId }
}

const googleCalendarCreateResponder = [
  {
    method: 'POST',
    url: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'gcal-sync-parity-1' }),
  },
]

async function maintainConnectionsSetup(t: Backend): Promise<Input> {
  await seedCalendarConnectionWithProjection(t)
  return { args: { cursor: null } }
}

async function syncConnectionSetup(t: Backend): Promise<Input> {
  const { calendarConnectionId } = await seedCalendarConnectionWithProjection(t)
  const key = environment.CALENDAR_TOKEN_ENCRYPTION_KEY!
  const accessToken = await encryptCalendarToken('fixture-token', key)
  const refreshToken = await encryptCalendarToken('fixture-refresh', key)
  await t.run(ctx => ctx.db.patch(calendarConnectionId, { accessToken, refreshToken }))
  return {
    args: { userId, calendarConnectionId },
    outbound: [
      {
        method: 'GET',
        urlPrefix: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: [], nextSyncToken: 'parity-sync-token-1' }),
      },
    ],
  }
}

async function continueSyncCalendarSetup(t: Backend): Promise<Input> {
  await seedCalendarSyncFixture(t, 26)
  const page = await t.query(internal.courses.getCalendarSyncPage, { userId, cursor: null })
  if (page.isDone || !page.continueCursor) throw new Error('Expected non-terminal calendar sync cursor')
  return {
    args: {
      userId,
      cursor: page.continueCursor,
      hasDueReviews: false,
      nextSlotAfter: CLOCK,
    },
    outbound: googleCalendarCreateResponder,
  }
}

async function seedCalendarConnectionWithProjection(t: Backend) {
  const owner = t.withIdentity(learner)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  const seeded = await ordinaryCanvasGraph(t)
  const calendarConnectionId = await owner.mutation(api.calendarConnections.upsertConnection, {
    provider: 'google',
    timezone: 'UTC',
    accessToken: 'fixture-token',
    refreshToken: 'fixture-refresh',
    expiresAt: CLOCK + 3_600_000,
    learnV2ConsentVersion: 1,
    grantedScopes: [
      'https://www.googleapis.com/auth/calendar.events.owned',
      'https://www.googleapis.com/auth/calendar.events.freebusy',
    ],
  })
  const { projectionId, proposalId } = await t.run(async ctx => {
    const session = (await ctx.db.get(seeded.studySessionId))!
    const projectionId = await ctx.db.insert('calendarProjections', {
      userId,
      calendarConnectionId,
      studySessionId: seeded.studySessionId,
      studyPlanRevisionId: session.studyPlanRevisionId,
      pinnedPlanRevision: 5,
      pinnedSessionRevision: 2,
      provider: 'google',
      externalEventId: 'google-event-ordinary-01',
      status: 'projected',
      projectedAt: CLOCK - 60_000,
      createdAt: CLOCK - 60_000,
      updatedAt: CLOCK - 60_000,
    })
    const proposalId = await ctx.db.insert('calendarReconciliationProposals', {
      userId,
      calendarConnectionId,
      projectionId,
      kind: 'moved',
      status: 'open',
      expectedPlanRecordRevision: 5,
      expectedSessionRevision: 2,
      proposedStartAt: CLOCK + 3_600_000,
      proposedEndAt: CLOCK + 5_400_000,
      expiresAt: CLOCK + 86_400_000,
      createdAt: CLOCK - 1_000,
      updatedAt: CLOCK - 1_000,
    })
    return { projectionId, proposalId }
  })
  return { calendarConnectionId, projectionId, proposalId, ...seeded }
}

async function recordExternalChangeSetup(t: Backend): Promise<Input> {
  const { calendarConnectionId } = await seedCalendarConnectionWithProjection(t)
  return {
    args: {
      calendarConnectionId,
      externalEventId: 'google-event-ordinary-01',
      kind: 'moved',
      providerUpdatedAt: CLOCK,
      proposedStartAt: CLOCK + 7_200_000,
      proposedEndAt: CLOCK + 9_000_000,
    },
  }
}

async function setCohortEntitlementSetup(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { tokenIdentifier: userId, enabled: true } }
}

export const learnV2PlansAndSessionsSetup = {
  async 'learn-v2-accept-plan-preview'(t) {
    const { studyPlanRevisionId } = await seedPlanPreview(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId,
        expectedVoidRevision: 5,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'ordinary-plan-accept-01',
      },
    }
  },
  async 'learn-v2-mark-expired-sessions-missed'(t) {
    const { learningVoidId } = await seedPastSession(t)
    return {
      identity: learner,
      args: { learningVoidId, idempotencyKey: 'ordinary-mark-expired-01' },
    }
  },
  async 'learn-v2-mark-study-session-missed'(t) {
    const { studySessionId } = await seedPastSession(t)
    return {
      identity: learner,
      args: { studySessionId, expectedSessionRevision: 1, idempotencyKey: 'ordinary-mark-missed-01' },
    }
  },
  'learn-v2-session-lease-generation': queuedSessionJobSetup,
  'scheduled-learn-v2-session-lease-generation': queuedSessionJobSetup,
  async 'learn-v2-session-get-generation-input'(t) {
    const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
    return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision } }
  },
  'learn-v2-session-recover-expired-jobs': seedExpiredSessionContentJob,
  'scheduled-learn-v2-session-recover-expired-jobs': seedExpiredSessionContentJob,
  'cron-recover-expired-session-content-jobs': seedExpiredSessionContentJob,
  'learn-v2-session-commit-candidate': commitCandidateSetup,
  'scheduled-learn-v2-session-commit-candidate': commitCandidateSetup,
  'learn-v2-session-execute-generation': queuedSessionJobSetup,
  'scheduled-learn-v2-session-execute-generation': queuedSessionJobSetup,
  async 'learn-v2-session-start-study-session'(t) {
    await ordinaryUser(t)
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const { studySessionId } = await ordinaryCanvasGraph(t)
    return {
      identity: learner,
      args: {
        studySessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'ordinary-start-session-01',
        entryPoint: 'today',
      },
    }
  },
  async 'learn-v2-session-record-meaningful-activity'(t) {
    const owner = t.withIdentity(learner)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await t.run(async ctx => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
      await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK } })
    })
    const { studySessionId } = await ordinaryCanvasGraph(t)
    await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'ordinary-meaningful-attach',
    })
    await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'ordinary-meaningful-start',
      entryPoint: 'today',
    })
    return {
      identity: learner,
      args: { studySessionId, expectedContentRevision: 1 },
    }
  },
  async 'learn-v2-session-get-content'(t) {
    await ordinaryUser(t)
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const { studySessionId } = await ordinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId } }
  },
  async 'learn-v2-calendar-list-projections'(t) {
    await seedCalendarConnectionWithProjection(t)
    return { identity: learner, args: {} }
  },
  async 'learn-v2-calendar-list-proposals'(t) {
    await seedCalendarConnectionWithProjection(t)
    return { identity: learner, args: {} }
  },
  'learn-v2-calendar-record-external-change': recordExternalChangeSetup,
  'scheduled-learn-v2-calendar-record-external-change': recordExternalChangeSetup,
  async 'cron-expire-calendar-proposals'(t) {
    const { proposalId } = await seedCalendarConnectionWithProjection(t)
    await t.run(ctx => ctx.db.patch(proposalId, { expiresAt: CLOCK - 1_000 }))
    return {}
  },
  async 'cron-poll-renew-calendar-watches'(t) {
    await seedCalendarConnectionWithProjection(t)
    return {}
  },
  async 'cron-purge-calendar-webhook-receipts'(t) {
    const { calendarConnectionId } = await seedCalendarConnectionWithProjection(t)
    await t.run(ctx => ctx.db.insert('calendarWebhookReceipts', {
      userId,
      calendarConnectionId,
      channelId: 'expired-channel',
      messageNumber: '1',
      messageNumberOrder: '0000000001',
      receivedAt: CLOCK - 8 * 86_400_000,
    }))
    return {}
  },
  async 'cron-purge-stopped-calendar-watches'(t) {
    const { calendarConnectionId } = await seedCalendarConnectionWithProjection(t)
    await t.run(ctx => ctx.db.insert('calendarWatchChannels', {
      userId,
      calendarConnectionId,
      channelId: 'stopped-channel',
      resourceId: 'stopped-resource',
      tokenHash: 'a'.repeat(64),
      expiresAt: CLOCK - 1_000,
      status: 'stopped',
      createdAt: CLOCK - 60_000,
      updatedAt: CLOCK - 1_000,
    }))
    return {}
  },
  'learn-v2-access-set-cohort-entitlement': setCohortEntitlementSetup,
  'scheduled-learn-v2-access-set-cohort-entitlement': setCohortEntitlementSetup,
  async 'search-public-web'(t) {
    const owner = t.withIdentity(learner)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Search sources' })
    const learningVoid = (await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId,
      title: 'Search topic',
      idempotencyKey: 'ordinary-search-void',
    }))!
    const blueprint = (await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
      learningVoidId: learningVoid._id,
      expectedVoidRevision: 1,
      idempotencyKey: 'ordinary-search-blueprint',
    }))!
    const { voidRevision, blueprintRecordRevision } = await t.run(async (ctx) => {
      const currentVoid = await ctx.db.get(learningVoid._id)
      const currentBlueprint = await ctx.db.get(blueprint._id)
      if (!currentVoid || !currentBlueprint) throw new Error('Expected seeded learning void and blueprint')
      return { voidRevision: currentVoid.revision, blueprintRecordRevision: currentBlueprint.recordRevision }
    })
    return {
      identity: learner,
      args: {
        learningVoidId: learningVoid._id,
        blueprintRevisionId: blueprint._id,
        expectedVoidRevision: voidRevision,
        expectedBlueprintRecordRevision: blueprintRecordRevision,
        query: 'Newton universal gravitation',
        idempotencyKey: 'ordinary-search-01',
      },
      outbound: [
        {
          method: 'GET',
          url: 'https://api.tavily.com/usage',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            key: { usage: 1, limit: 800 },
            account: {
              current_plan: 'Researcher',
              plan_usage: 1,
              plan_limit: 1000,
              paygo_usage: 0,
              paygo_limit: 0,
            },
          }),
        },
        {
          method: 'POST',
          url: 'https://api.tavily.com/search',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            request_id: 'tavily-req-parity-01',
            usage: { credits: 1 },
            results: [
              {
                title: 'Universal Gravitation Notes',
                url: 'https://example.org/gravitation',
                content: 'Gravity attracts masses proportional to their mass.',
                score: 0.91,
              },
            ],
          }),
        },
      ],
    }
  },
  async 'learn-v2-reflow-future-incomplete'(t) {
    const { studyPlanRevisionId } = await seedAcceptedPlanWithJob(t)
    const expectedPlanRecordRevision = await t.run(async ctx => {
      const plan = await ctx.db.get(studyPlanRevisionId)
      if (!plan || plan.recordRevision === undefined) throw new Error('Expected accepted study plan revision')
      return plan.recordRevision
    })
    return {
      identity: learner,
      args: {
        studyPlanRevisionId,
        expectedPlanRecordRevision,
        idempotencyKey: 'ordinary-reflow-01',
      },
    }
  },
  'learn-v2-session-begin-generation': leasedSessionJobSetup,
  'scheduled-learn-v2-session-begin-generation': leasedSessionJobSetup,
  'learn-v2-session-mark-dispatch-started': runningSessionJobSetup,
  'scheduled-learn-v2-session-mark-dispatch-started': runningSessionJobSetup,
  'learn-v2-session-mark-verifier-dispatch-started': runningSessionJobSetup,
  'scheduled-learn-v2-session-mark-verifier-dispatch-started': runningSessionJobSetup,
  'learn-v2-session-record-provider-response': runningSessionProviderResponseSetup,
  'scheduled-learn-v2-session-record-provider-response': runningSessionProviderResponseSetup,
  'learn-v2-session-terminalize-generation': runningSessionTerminalizeSetup,
  'scheduled-learn-v2-session-terminalize-generation': runningSessionTerminalizeSetup,
  async 'learn-v2-session-retry-generation'(t) {
    const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
    await t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
      tokenIdentifier: userId,
      jobId,
      leaseToken,
      expectedRevision,
      reason: 'Synthetic generation failure',
      sessionStatus: 'generation_failed',
    })
    const { studySessionId, sessionRevision } = await t.run(async ctx => {
      const job = await ctx.db.get(jobId)
      if (!job?.studySessionId) throw new Error('Expected session id on terminalized job')
      const session = await ctx.db.get(job.studySessionId)
      if (!session) throw new Error('Expected terminalized study session')
      return { studySessionId: session._id, sessionRevision: session.revision }
    })
    return {
      identity: learner,
      args: {
        studySessionId,
        expectedSessionRevision: sessionRevision,
        idempotencyKey: 'ordinary-retry-sc-01',
      },
    }
  },
  'learn-v2-calendar-maintain-connections': maintainConnectionsSetup,
  'scheduled-learn-v2-calendar-maintain-connections': maintainConnectionsSetup,
  'learn-v2-calendar-sync-connection': syncConnectionSetup,
  'scheduled-learn-v2-calendar-sync-connection': syncConnectionSetup,
  async 'calendar-events-sync-calendar'(t) {
    await seedCalendarSyncFixture(t, 1)
    return {
      identity: learner,
      args: {},
      outbound: googleCalendarCreateResponder,
    }
  },
  'calendar-events-continue-sync-calendar': continueSyncCalendarSetup,
  'scheduled-calendar-events-continue-sync-calendar': continueSyncCalendarSetup,
} satisfies Record<string, (t: Backend) => Promise<Input>>
