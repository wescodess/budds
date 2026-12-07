/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ConvexError, type Value } from 'convex/values'
import { api, internal } from './_generated/api'
import { HELP_OWNER, helpConsumerFixture } from '../tests/fixtures/learn-v2-help-consumers'
import { seedTeachingReads } from '../tests/fixtures/learn-v2-teaching-reads'
import { STORAGE_CANARIES, seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { isTeachingMutationDenied } from '../shared/learn-v2-teaching-mutation'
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
