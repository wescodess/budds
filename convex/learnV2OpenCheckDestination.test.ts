/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ConvexError, type Value } from 'convex/values'
import { api, internal } from './_generated/api'
import { HELP_OWNER, helpConsumerFixture } from '../tests/fixtures/learn-v2-help-consumers'
import { seedTeachingReads } from '../tests/fixtures/learn-v2-teaching-reads'
import { STORAGE_CANARIES, seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { isTeachingMutationDenied } from '../shared/learn-v2-teaching-mutation'
import { LearnAuthorityReadLimit } from './lib/learnV2AuthorityReads'
import { resolveOpenCheckDestinationForOwner } from './lib/learnV2OpenCheckDestination'
import { PrivacyReadBudgetExceeded } from './lib/learnV2PrivacyReadContext'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

const policy = vi.hoisted(() => ({ responses: true }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...original,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...original.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() { return policy.responses },
    },
  }
})

const modules = import.meta.glob('./**/*.ts')
const VISITOR = { tokenIdentifier: 'https://visitor.example|open-check-visitor', subject: 'visitor-sub' }
const LEARNER_SAFE_TOPIC = 'Enzymes and reaction rates'

beforeEach(() => {
  policy.responses = true
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'open-check-destination-fixture')
  vi.stubEnv('AUDIO_OVERVIEW_WORKER_TOKEN', 'fixture-worker-token-000000000000000000000')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_ADAPTIVE_ENABLED', 'true')
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_001)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function canvasOpenCheckFixture() {
  const s = await helpConsumerFixture(modules, true)
  await s.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  const HASH = `sha256:${'a'.repeat(64)}`
  await s.t.run(async ctx => {
    await ctx.db.patch(s.f.documentId, {
      r2Key: 'fixture/source',
    })
    await ctx.db.patch(s.f.sourceSnapshotId, {
      blueprintRevisionId: s.f.scope.blueprintRevisionId,
      objectKey: 'fixture/source',
    })
  })
  const r = await s.t.run(async ctx =>
    await seedTeachingReads(ctx, HELP_OWNER.tokenIdentifier, s.f.folderId, s.f.documentId, await ctx.storage.store(new Blob(['audio fixture']))),
  )
  const { threadId, delayedCheckId } = await s.t.run(async ctx => {
    const now = Date.now()
    await ctx.db.patch(s.f.scope.blueprintRevisionId, { status: 'accepted', acceptedAt: now })
    await ctx.db.patch(s.f.scope.objectiveId, { title: LEARNER_SAFE_TOPIC })
    await ctx.db.patch(s.f.threadId, {
      authorityKind: 'v2_mission',
      learningVoidId: s.f.learningVoidId,
      currentActivityId: s.f.activityId,
      sourceScope: { kind: 'folder', sourceId: String(s.f.folderId) },
      evidenceState: 'ready',
      lifecycle: 'active',
    })
    await ctx.db.patch(s.f.activityId, {
      learningVoidId: s.f.learningVoidId,
      blueprintRevisionId: s.f.scope.blueprintRevisionId,
      objectiveId: s.f.scope.objectiveId,
      sessionContentId: s.f.scope.contextPins.sessionContentId,
    })
    const thread = (await ctx.db.get(s.f.threadId))!
    const activity = (await ctx.db.get(s.f.activityId))!
    await ctx.db.patch(s.f.rows.learnMeasurementAssignments, { flow: 'v2_canvas' })
    const opp = (await ctx.db.get(s.f.rows.learnAssessmentOpportunities))!
    await ctx.db.patch(opp._id, {
      phase: 'test_open',
      submissionId: undefined,
      purpose: {
        kind: 'measurement_cold',
        assignmentId: s.f.rows.learnMeasurementAssignments,
        protocolVersion: 'protocol.fixture',
      },
      contextPins: {
        ...s.f.scope.contextPins,
        contentInputDigest: HASH,
        canvas: {
          threadId: thread._id,
          threadRevision: thread.revision,
          activityId: activity._id,
          activityRevision: activity.planRevision,
          planVersion: activity.planVersion,
          replayVersion: activity.replayVersion,
          rendererVersion: activity.rendererVersion,
          evaluationVersion: activity.evaluationContract.version,
          pilotConfigurationVersion: 'learn-pilot.canvas.v1',
        },
      },
    })
    return { threadId: thread._id, delayedCheckId: opp.delayedCheckId }
  })
  return { ...s, r, threadId, delayedCheckId }
}

test('attaches caller-owned safe checkDestination on read-side test_open denials (query and delivery) without leaking assessment content', async () => {
  const s = await canvasOpenCheckFixture()
  const expectedHref = `/app/learn/void/${encodeURIComponent(s.threadId)}?check=${encodeURIComponent(s.delayedCheckId)}`

  let queryError: unknown
  try {
    await s.owner.query(api.quizzes.getWithQuestions, { id: s.r.quizId })
  }
  catch (error) {
    queryError = error
  }
  expect(queryError).toBeInstanceOf(ConvexError)
  const queryPayload = (queryError as ConvexError<Value>).data
  expect(queryPayload).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'test_open' },
    checkDestination: {
      href: expectedHref,
      topicLabel: LEARNER_SAFE_TOPIC,
    },
  })
  const queryJson = JSON.stringify(queryPayload)
  expect(queryJson).not.toContain(STORAGE_CANARIES.prompt)
  expect(queryJson).not.toContain(STORAGE_CANARIES.rubric)
  expect(queryJson).not.toContain(STORAGE_CANARIES.solution)
  expect(queryJson).not.toContain(String(s.f.rows.learnMeasurementItems))
  expect(queryJson).not.toContain('TEACHING_READ_CANARY')

  const deliveryResult = await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, {
    id: s.r.quizId,
    idempotencyKey: 'open_check_dest_delivery_1',
  })
  expect(deliveryResult).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'test_open' },
    value: null,
    checkDestination: {
      href: expectedHref,
      topicLabel: LEARNER_SAFE_TOPIC,
    },
  })
  const deliveryJson = JSON.stringify(deliveryResult)
  expect(deliveryJson).not.toContain(STORAGE_CANARIES.prompt)
  expect(deliveryJson).not.toContain(STORAGE_CANARIES.rubric)
  expect(deliveryJson).not.toContain(STORAGE_CANARIES.solution)
  expect(deliveryJson).not.toContain('TEACHING_READ_CANARY')
})

test('omits checkDestination for non-Canvas open checks, disclosure_unknown, and unavailable denials', async () => {
  const s = await helpConsumerFixture(modules, true)
  const r = await s.t.run(async ctx =>
    await seedTeachingReads(ctx, HELP_OWNER.tokenIdentifier, s.f.folderId, s.f.documentId, await ctx.storage.store(new Blob(['audio fixture']))),
  )

  // Planned measurement (non-Canvas) test_open -> no Canvas href -> checkDestination omitted
  const nonCanvasDelivery = await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, {
    id: r.quizId,
    idempotencyKey: 'non_canvas_open_check',
  })
  expect(nonCanvasDelivery).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'test_open' },
    value: null,
  })
  expect(nonCanvasDelivery).not.toHaveProperty('checkDestination')

  // Unavailable denial -> checkDestination omitted
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'ready' }))
  const unavailableDelivery = await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, {
    id: r.quizId,
    idempotencyKey: 'unavailable_denial_no_dest',
  })
  expect(unavailableDelivery).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'unavailable' },
    value: null,
  })
  expect(unavailableDelivery).not.toHaveProperty('checkDestination')

  // disclosure_unknown denial (unscoped read while an open check exists) -> checkDestination omitted
  await s.t.run(async ctx => {
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'test_open' })
    const links = await ctx.db.query('courseSourceDocs').collect()
    for (const link of links) await ctx.db.delete(link._id)
  })
  const disclosureUnknownDelivery = await s.owner.mutation(api.courses.getDelivery, {
    id: r.courseId,
    idempotencyKey: 'disclosure_unknown_no_dest',
  })
  expect(disclosureUnknownDelivery).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'disclosure_unknown' },
    value: null,
  })
  expect(disclosureUnknownDelivery).not.toHaveProperty('checkDestination')
})

test('omits topicLabel when the objective blueprint is not accepted while still returning the safe Canvas href', async () => {
  const s = await canvasOpenCheckFixture()
  await s.t.run(ctx => ctx.db.patch(s.f.scope.blueprintRevisionId, { status: 'draft' }))
  const expectedHref = `/app/learn/void/${encodeURIComponent(s.threadId)}?check=${encodeURIComponent(s.delayedCheckId)}`

  let queryError: unknown
  try {
    await s.owner.query(api.quizzes.getWithQuestions, { id: s.r.quizId })
  }
  catch (error) {
    queryError = error
  }
  expect(queryError).toBeInstanceOf(ConvexError)
  expect((queryError as ConvexError<Value>).data).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'test_open' },
    checkDestination: {
      href: expectedHref,
    },
  })
})

test('preserves strict 3-key helpAdmissionValidator and 2-key denied payload on wrapped teaching mutations', async () => {
  const s = await canvasOpenCheckFixture()
  const deniedMutation = await s.owner.mutation(api.quizzes.submitAttempt, {
    quizId: s.r.quizId,
    answers: [{ questionId: s.r.questionId, response: 'True' }],
  })
  expect(isTeachingMutationDenied(deniedMutation)).toBe(true)
  expect(Object.keys(deniedMutation as Record<string, unknown>).sort()).toEqual(['admission', 'value'])
  expect(Object.keys((deniedMutation as { admission: Record<string, unknown> }).admission).sort()).toEqual(['reasonCode', 'status', 'version'])
  expect(deniedMutation).not.toHaveProperty('checkDestination')
})

test('anonymous public-share reads never leak owner checkDestination and authenticated visitors only resolve their own open check', async () => {
  const s = await canvasOpenCheckFixture()

  // Anonymous visitor reading owner's public share while owner has an open check -> no test_open and no checkDestination
  const anonResult = await s.t.query(api.audioOverviews.getByShareToken, { token: s.r.token })
  expect(JSON.stringify(anonResult)).not.toContain(String(s.threadId))
  expect(JSON.stringify(anonResult)).not.toContain(LEARNER_SAFE_TOPIC)

  // Authenticated visitor with NO open check reading owner's public share -> never sees owner's checkDestination
  await s.t.withIdentity(VISITOR).mutation(api.users.upsertUser, {})
  await s.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: VISITOR.tokenIdentifier, enabled: true })
  const visitorNoCheck = await s.t.withIdentity(VISITOR).query(api.audioOverviews.getByShareToken, { token: s.r.token })
  expect(JSON.stringify(visitorNoCheck)).not.toContain(String(s.threadId))
  expect(JSON.stringify(visitorNoCheck)).not.toContain(LEARNER_SAFE_TOPIC)

  // Authenticated visitor with their OWN open check -> resolves ONLY visitor's check, never owner's
  const vf = await s.t.run(ctx => seedMeasurementStorage(ctx, VISITOR.tokenIdentifier))
  const contract = {
    version: 'learn-v2.assessment.v1' as const,
    kind: 'bounded_rubric' as const,
    responseFormat: 'short_text' as const,
    instructions: 'Visitor rule.',
    passingScorePercent: 80 as const,
    criteria: [{ key: 'correct', description: 'Correct', weightPercent: 100 }],
  }
  const contractDigest = await privacyDigest(contract)
  await s.t.run(async ctx => {
    await ctx.db.patch(vf.learningVoidId, { activeBlueprintRevisionId: vf.scope.blueprintRevisionId })
    await ctx.db.patch(vf.scope.blueprintRevisionId, { status: 'accepted' })
    await ctx.db.patch(vf.scope.objectiveId, { title: 'Visitor own topic', depth: 'working', assessmentContract: contract })
    await ctx.db.patch(vf.rows.learnAssessmentOpportunities, {
      assessmentContractVersion: contract.version,
      assessmentContractDigest: contractDigest,
      phase: 'test_open',
      submissionId: undefined,
      purpose: {
        kind: 'measurement_cold',
        assignmentId: vf.rows.learnMeasurementAssignments,
        protocolVersion: 'protocol.fixture',
      },
    })
  })
  // Even if visitor's read is denied (for any reason), owner's threadId and topic NEVER appear
  const visitorResult = await s.t.withIdentity(VISITOR).mutation(api.audioOverviews.getByShareTokenDelivery, {
    token: s.r.token,
    idempotencyKey: 'visitor_public_share_check',
  })
  expect(JSON.stringify(visitorResult)).not.toContain(String(s.threadId))
  expect(JSON.stringify(visitorResult)).not.toContain(LEARNER_SAFE_TOPIC)
})

test('does zero extra work and returns ordinary content unchanged when responses capability is off', async () => {
  const s = await canvasOpenCheckFixture()
  policy.responses = false
  const quiz = await s.owner.query(api.quizzes.getWithQuestions, { id: s.r.quizId })
  expect(quiz).not.toBeNull()
  expect(quiz).not.toHaveProperty('checkDestination')

  const delivery = await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, {
    id: s.r.quizId,
    idempotencyKey: 'responses_off_delivery',
  })
  expect(delivery).toEqual({
    admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' },
    value: quiz,
  })
  expect(delivery).not.toHaveProperty('checkDestination')
})

test('skips expired, invalidated, and not-yet-open Canvas checks even when >= 8 expired rows precede a live check', async () => {
  const s = await canvasOpenCheckFixture()
  const now = Date.now()
  const expectedHref = `/app/learn/void/${encodeURIComponent(s.threadId)}?check=${encodeURIComponent(s.delayedCheckId)}`

  await s.t.run(async ctx => {
    const live = (await ctx.db.get(s.f.rows.learnAssessmentOpportunities))!
    const { _id: _omitId, _creationTime: _omitTime, ...template } = live
    for (let i = 0; i < 9; i++) {
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...template,
        delayedCheckId: `expired-canvas-check-${i}`,
        openAt: now - 10_000 - i * 100,
        closeAt: now - 1_000 - i * 100,
      })
    }
    await ctx.db.insert('learnAssessmentOpportunities', {
      ...template,
      delayedCheckId: 'invalidated-canvas-check',
      openAt: now - 500,
      closeAt: now + 200,
      invalidatedAt: now - 10,
    })
    await ctx.db.insert('learnAssessmentOpportunities', {
      ...template,
      delayedCheckId: 'unopened-canvas-check',
      openAt: now + 50,
      closeAt: now + 250,
    })
  })

  const resolved = await s.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))
  expect(resolved).toEqual({ href: expectedHref, topicLabel: LEARNER_SAFE_TOPIC })

  // If the only live check is non-Canvas while expired Canvas checks remain un-swept, return null (State 2 fallback)
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, {
    contextPins: {
      kind: 'planned_measurement',
      studyPlanId: s.f.scope.contextPins.studyPlanId,
      studyPlanRevisionId: s.f.scope.contextPins.studyPlanRevisionId,
      planRevision: 1,
      planRecordRevision: 1,
    },
  }))
  const onlyExpiredCanvas = await s.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))
  expect(onlyExpiredCanvas).toBeNull()
})

test('rejects D1-stamped, deleted-folder, archived-void, thread-mismatched, pilot-scoped, and unverified todayAdmission open checks', async () => {
  // 1) D1 teachingExecutionRef on opportunity -> omitted on legacy read
  const d1 = await canvasOpenCheckFixture()
  await d1.t.run(ctx => ctx.db.patch(d1.f.rows.learnAssessmentOpportunities, {
    teachingExecutionRef: {
      version: 'learn-v2.teaching-execution.v1',
      kind: 'treatment',
      epochId: 'epoch_d1',
      digest: 'a'.repeat(64),
    },
  }))
  expect(await d1.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toBeNull()

  // 2) Deleted folder -> omitted even when todayAdmission === 'open'
  const deletedFolder = await canvasOpenCheckFixture()
  await deletedFolder.t.run(async ctx => {
    await ctx.db.patch(deletedFolder.f.rows.learnAssessmentOpportunities, { todayAdmission: 'open' })
    await ctx.db.delete(deletedFolder.f.folderId)
  })
  expect(await deletedFolder.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toBeNull()

  // 3) Archived learningVoid -> omitted even when todayAdmission === 'open'
  const archivedVoid = await canvasOpenCheckFixture()
  await archivedVoid.t.run(async ctx => {
    await ctx.db.patch(archivedVoid.f.rows.learnAssessmentOpportunities, { todayAdmission: 'open' })
    await ctx.db.patch(archivedVoid.f.learningVoidId, { status: 'archived' })
  })
  expect(await archivedVoid.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toBeNull()

  // 4) Unaccepted blueprint with todayAdmission === 'open' -> does not leak topicLabel
  const unacceptedBlueprint = await canvasOpenCheckFixture()
  await unacceptedBlueprint.t.run(async ctx => {
    await ctx.db.patch(unacceptedBlueprint.f.rows.learnAssessmentOpportunities, { todayAdmission: 'open' })
    await ctx.db.patch(unacceptedBlueprint.f.scope.blueprintRevisionId, { status: 'draft' })
  })
  expect(await unacceptedBlueprint.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toEqual({
    href: `/app/learn/void/${encodeURIComponent(unacceptedBlueprint.threadId)}?check=${encodeURIComponent(unacceptedBlueprint.delayedCheckId)}`,
  })

  // 5) Thread authorityKind / learningVoid mismatch -> omitted
  const badThread = await canvasOpenCheckFixture()
  await badThread.t.run(ctx => ctx.db.patch(badThread.f.threadId, { authorityKind: 'standalone' }))
  expect(await badThread.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toBeNull()

  // 6) Pilot-scoped row on ordinary read -> omitted
  const pilotRow = await canvasOpenCheckFixture()
  await pilotRow.t.run(ctx => ctx.db.patch(pilotRow.f.rows.learnAssessmentOpportunities, { pilotScoped: true }))
  expect(await pilotRow.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toBeNull()
})

test('excludes ended and rollback Canvas threads and does not let them mask a live Canvas check', async () => {
  for (const lifecycle of ['ended', 'rollback'] as const) {
    const s = await canvasOpenCheckFixture()
    const liveHref = `/app/learn/void/${encodeURIComponent(s.threadId)}?check=${encodeURIComponent(s.delayedCheckId)}`

    // Standalone ended/rollback thread -> omitted
    await s.t.run(ctx => ctx.db.patch(s.threadId, { lifecycle }))
    expect(await s.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toBeNull()

    // Restore live thread and add an earlier-closing opportunity bound to a second ended/rollback thread
    await s.t.run(async ctx => {
      await ctx.db.patch(s.threadId, { lifecycle: 'active' })
      const liveThread = (await ctx.db.get(s.threadId))!
      const liveOpp = (await ctx.db.get(s.f.rows.learnAssessmentOpportunities))!
      const { _id: _threadId, _creationTime: _threadCreation, ...threadFields } = liveThread
      const deadThreadId = await ctx.db.insert('learningThreads', {
        ...threadFields,
        lifecycle,
      })
      const { _id: _oppId, _creationTime: _oppCreation, ...oppFields } = liveOpp
      if (!('canvas' in oppFields.contextPins) || !oppFields.contextPins.canvas) {
        throw new Error('Expected canvas contextPins on live opportunity')
      }
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppFields,
        delayedCheckId: `chk_${lifecycle}_dead`,
        closeAt: liveOpp.closeAt - 10_000,
        contextPins: {
          ...oppFields.contextPins,
          canvas: {
            ...oppFields.contextPins.canvas,
            threadId: deadThreadId,
          },
        },
      })
    })
    expect(await s.t.run(ctx => resolveOpenCheckDestinationForOwner(ctx, HELP_OWNER.tokenIdentifier))).toEqual({
      href: liveHref,
      topicLabel: LEARNER_SAFE_TOPIC,
    })
  }
})

test('catches real PrivacyReadBudgetExceeded and LearnAuthorityReadLimit errors (default Error.name) and returns null', async () => {
  const s = await canvasOpenCheckFixture()
  for (const budgetError of [new PrivacyReadBudgetExceeded('budget'), new LearnAuthorityReadLimit('limit')]) {
    expect(budgetError.name).toBe('Error')
    const result = await s.t.run(async ctx => {
      const throwingCtx = {
        ...ctx,
        db: {
          ...ctx.db,
          query: () => { throw budgetError },
        },
      }
      return await resolveOpenCheckDestinationForOwner(throwingCtx as never, HELP_OWNER.tokenIdentifier)
    })
    expect(result).toBeNull()
  }
})
