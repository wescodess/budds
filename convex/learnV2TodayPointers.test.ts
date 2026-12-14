import { getLearnSession, insertLearnSession, LEARN_DELAYED_DELIVERY_VERSION, patchLearnSession } from './lib/learnV2SessionStates'
/// <reference types="vite/client" />
import { makeFunctionReference } from 'convex/server'
import { getDocumentSize } from 'convex/values'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { api, internal } from './_generated/api'
import { canvasFamilyFixture, canvasIdentity } from '../tests/fixtures/learn-v2-canvas'
import { publishDeliveryTeaching, syntheticDeliveryProtocol, type DeliveryTeachingShape } from '../tests/fixtures/learn-v2-assessment-delivery'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { ADAPTIVE_ACTIVATION_CONFIGURATION } from '../shared/adaptive-activation-approval'
import { syntheticReviewedActivationApproval } from '../tests/fixtures/adaptive-activation-approval'
import { LEARN_V2_ASSISTANCE_POLICY_VERSION, LEARN_V2_RESPONSE_CONTRACT_VERSION, learnIdSchema } from '../shared/learn-v2-responses'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_CANVAS_CHECK_TIMING_VERSION, LEARN_TODAY_CHECK_POINTER_VERSION, learnCanvasCheckReceiptSchema, learnTodayCheckPointerSchema } from '../shared/learn-v2-today-check'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_HELP_ADMISSION_VERSION } from './lib/learnV2HelpContract'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import * as privacyContext from './lib/learnV2PrivacyReadContext'
import { loadReadyCanvas, readCanvasCheckPointerForOwner } from './learnAdaptiveCanvas'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { prepareSavedLearnModelScoring } from './lib/learnV2MeasurementScoring'
import { LEARN_REPORT_APPROVALS, reportControl } from './lib/learnV2MeasurementReportAccess'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, learnReportFactPayloadSchema } from '../shared/learn-v2-measurement-report'
import { seedFixedCheckPlan, seedPreDeferralReflow } from '../tests/fixtures/learn-v2-fixed-check-plan'
import * as dedicatedChecks from './lib/learnV2DelayedDelivery'
import * as canvasPreparation from './learnAdaptiveCanvas'
import { LEARN_CHECK_SURFACE_VERSION, LEARN_V2_MEASUREMENT_ADMISSION_REASONS } from '../shared/learn-v2-measurement'
import { todayCheckLabel } from './lib/learnV2TodayCheckLabel'
import * as todayAdmissions from './lib/learnV2TodayAdmission'
import { TODAY_ADMISSION_BYTES } from './lib/learnV2TodayAdmission'
import { replaceMeasurementOpportunity } from '../tests/fixtures/learn-v2-measurement-replacement'
import { openOwnerCursor } from './lib/ownerCursor'
import { runLearnDueCron } from '../tests/fixtures/learn-v2-due-cron'
import { bindCanvasCheckProjection, canvasCheckStartArgs, canvasCheckSubmitArgs } from '../app/utils/learn-canvas-check'
import { studySessionAssistanceArgs } from '../app/utils/learn-session-requests'

let policy = vi.hoisted(() => ({ pointers: true, responses: true, enrollment: true, delivery: true, scoring: true, reports: false, evidenceRows: 64, protocol: null as unknown, scorer: null as unknown }))
vi.mock('../shared/learn-v2-measurement-item-limits', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-item-limits')>()
  return { ...value, LEARN_MEASUREMENT_ITEM_LIMITS: { ...value.LEARN_MEASUREMENT_ITEM_LIMITS, get evidenceRows() { return policy.evidenceRows } },
    assertMeasurementEvidenceRows(claims: Parameters<typeof value.assertMeasurementEvidenceRows>[0]) {
      if (claims.reduce((count, claim) => count + claim.supports.length, 0) > policy.evidenceRows) throw new value.MeasurementItemBoundsError('item_evidence_limit')
      value.assertMeasurementEvidenceRows(claims)
    } }
})
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    get enrollment() { return policy.enrollment }, get delivery() { return policy.delivery }, get scoring() { return policy.scoring }, get responses() { return policy.responses }, get reports() { return policy.reports },
    get todayCanvasChecks() { return policy.pointers } } }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../shared/learn-phase-e-capabilities', async original => {
  const value = await original<typeof import('../shared/learn-phase-e-capabilities')>()
  return { ...value, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_E_CAPABILITIES).map(k => [k, false])) }
})
vi.mock('../shared/learn-phase-g-capabilities', async original => {
  const value = await original<typeof import('../shared/learn-phase-g-capabilities')>()
  return { ...value, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_G_CAPABILITIES).map(k => [k, false])) }
})
vi.mock('./lib/learnV2MeasurementAssignment', async original => {
  const value = await original<typeof import('./lib/learnV2MeasurementAssignment')>()
  return { ...value, getFrozenLearnMeasurementProtocol: () => policy.protocol }
})
vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({ getLearnMeasurementScorer: async () => policy.scorer }))

const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
const originalActivationApproval = ADAPTIVE_ACTIVATION_CONFIGURATION.approval
const userId = canvasIdentity.tokenIdentifier
const due = makeFunctionReference<'mutation', { userId: string, through: number }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility')
const processDue = makeFunctionReference<'mutation', { userId: string, workId: Id<'learnMeasurementDueWork'>, generation: number }>('learnV2MeasurementDueWork:processDelayedCheckWork')
const retryAdmission = makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:retryTodayCheckAdmission')
const enrollProspect = makeFunctionReference<'mutation', { studySessionId: Id<'studySessions'>, familyId: Id<'learnMeasurementFamilies'>,
  entryPoint: 'today' }>('learnV2Measurement:enrollProspect')
const invalidateFamily = makeFunctionReference<'mutation', { tokenIdentifier: string, familyId: Id<'learnMeasurementFamilies'>,
  expectedRecordRevision: number, reasonCode: 'retired' | 'wrong_key' }>('learnV2MeasurementItems:invalidateFamily')
const NOW = Date.parse('2027-03-07T15:00:00Z')

function setUpPointerTest() {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  policy = { pointers: true, responses: true, enrollment: true, delivery: true, scoring: true, reports: false, evidenceRows: 64, protocol: null, scorer: null }
  LEARN_REPORT_APPROVALS.splice(0)
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-today-cursor-secret')
  for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
}
function tearDownPointerTest() {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, structuredClone(originalManifest))
  LEARN_REPORT_APPROVALS.splice(0)
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers()
}
beforeEach(setUpPointerTest)
afterEach(tearDownPointerTest)

function maximumPointerEnvironment(fixtureName: string, release: () => void) {
  const preparationMilliseconds: number[] = []
  let wallStartedAt: number | undefined
  let prepared: { manifest: typeof ADAPTIVE_V2_PILOT_MANIFEST, protocol: unknown, scorer: unknown, at: number } | undefined
  beforeAll(() => {
    setUpPointerTest()
    ADAPTIVE_ACTIVATION_CONFIGURATION.approval = syntheticReviewedActivationApproval()
    wallStartedAt = vi.getRealSystemTime()
  })
  beforeEach(() => {
    if (!prepared) throw new Error('Maximum-family preparation did not complete')
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, prepared.manifest)
    policy.protocol = prepared.protocol; policy.scorer = prepared.scorer
    vi.setSystemTime(prepared.at)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
  })
  afterAll(() => {
    if (wallStartedAt !== undefined) console.info('today-fixture-wall-measurement', JSON.stringify({ fixture: fixtureName,
      milliseconds: vi.getRealSystemTime() - wallStartedAt, preparationMilliseconds }))
    release()
    prepared = undefined
    tearDownPointerTest()
    ADAPTIVE_ACTIVATION_CONFIGURATION.approval = originalActivationApproval
  })
  return { preparationMilliseconds, capture: () => {
    prepared = { manifest: structuredClone(ADAPTIVE_V2_PILOT_MANIFEST), protocol: policy.protocol, scorer: policy.scorer, at: Date.now() }
  } }
}

async function fixture(options: { canvas?: boolean, rubric?: boolean, inventory?: { claims: number, supports: number, sources: number, backingDocuments?: boolean }, reserveCount?: number,
  test?: Awaited<ReturnType<typeof canvasFamilyFixture>>['t'], fixtureKey?: string, teaching?: DeliveryTeachingShape, closeDayOffset?: number, windowMinutes?: number } = {}) {
  const definition = { configurationId: 'today-canvas.synthetic.v1', configurationVersion: 'today-canvas.synthetic.v1', kind: 'measurement_rubric' as const,
    requestedModel: 'synthetic/model', endpoint: null, identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model',
      family: 'synthetic', snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
  const saved = await sealLearnScorerConfiguration(definition)
  const baseline = { ...definition, configurationId: 'today-canvas.baseline.v1', kind: 'legacy_baseline' as const }
  const baselineSaved = await sealLearnScorerConfiguration(baseline)
  const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1', configurations: [{ definition, expectedDigest: saved.binding.configurationDigest },
    { definition: baseline, expectedDigest: baselineSaved.binding.configurationDigest }], legacyAllowlist: [baseline.configurationId], prospectiveConfigurationId: null })
  policy.scorer = { registry, saved }
  const protocol = syntheticDeliveryProtocol()
  policy.protocol = { ...protocol, scoringBinding: saved.binding,
    ...(options.windowMinutes ? { todayPresentation: { version: 'learn-v2.today-presentation.v1', minimumPlayableMs: 60_000 } } : {}),
    windows: protocol.windows.map(window => options.windowMinutes ? { horizonDays: window.horizonDays, dueMinute: 1,
      openMinute: 0, closeMinute: options.windowMinutes, openDayOffset: 0, closeDayOffset: 0 }
      : { ...window, closeDayOffset: options.closeDayOffset ?? window.closeDayOffset }) }
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true,
    startsAt: new Date(NOW - 86_400_000).toISOString(), endsAt: new Date(NOW + 40 * 86_400_000).toISOString(),
    cohort: { ...originalManifest.cohort, subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', userId])] },
    modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...originalManifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...originalManifest.rollback, ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', userId]) } })
  const f = await canvasFamilyFixture(saved.binding, { rubric: options.rubric ?? true, inventory: options.inventory, reserveCount: options.reserveCount, test: options.test, fixtureKey: options.fixtureKey })
  if (options.canvas !== false) await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: NOW } })
  })
  const contentId = await publishDeliveryTeaching(f, options.teaching)
  const start = (entryPoint: 'today' | 'session_deep_link' = 'today') => f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    idempotencyKey: `today_pointer_start_${entryPoint}`, entryPoint })
  const opportunities = () => f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(16))
  const read = async (pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION) => {
    const today = await f.owner.query(api.learnV2Today.getToday, { pointerVersion })
    if (!('checkPointers' in today)) throw new Error('Expected pointer projection')
    expect(today.checkPointers.status).toBe('available')
    const checks = [...today.checkPointers.checks]
    let isDone = today.checkPointers.isDone
    let cursor = today.checkPointers.continueCursor
    let pages = 1
    while (!isDone) {
      expect(cursor).toBeTruthy()
      const page = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: cursor!, pointerVersion })
      expect(page.status).toBe('available')
      checks.push(...page.checks)
      isDone = page.isDone
      cursor = page.continueCursor
      expect(++pages).toBeLessThan(100)
    }
    return checks
  }
  return { ...f, contentId, baselineScorer: { registry, saved: baselineSaved }, start, opportunities, read }
}

async function attach(f: Awaited<ReturnType<typeof fixture>>, opportunity: Doc<'learnAssessmentOpportunities'>, addressed = false) {
  if (addressed) opportunity = (await f.t.run(ctx => ctx.db.get(opportunity._id)))!
  if (opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas) throw new Error('Expected Canvas pins')
  const session = (await f.t.run(ctx => getLearnSession(ctx, opportunity.contextPins.kind === 'session' ? opportunity.contextPins.studySessionId : f.graph.studySessionId)))!
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: session._id,
    expectedSessionRevision: session.revision, idempotencyKey: `pointer_attach_${opportunity._id}` })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId,
    ...(addressed ? { checkReference: opportunity.delayedCheckId } : {}) }))!
  expect(canvas.responsePrompt).toBeTruthy()
  return { attached, canvas, stage: { threadId: attached.threadId, activityId: attached.activityId, studySessionId: session._id,
    expectedRevision: canvas.thread.revision, expectedSessionRevision: canvas.session.revision, response: 'A saved learner answer.',
    confidence: 3, idempotencyKey: `pointer_save_${opportunity._id}` } }
}

function modelReply(awarded = true, key = 'private-criterion') {
  return new Response(JSON.stringify({ id: 'synthetic-execution', model: 'synthetic/model', choices: [{ index: 0, finish_reason: 'stop',
    message: { role: 'assistant', content: JSON.stringify({ criterionResults: [{ key, awarded }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } }))
}

async function coldFor(f: Awaited<ReturnType<typeof fixture>>) {
  const rows = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
    q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8))
  const row = rows.find(value => value.purpose.kind === 'measurement_cold')
  if (!row) throw new Error('Expected cold check')
  return row
}

test.each([undefined, 7, 30] as const)('topic pointers expose only the current map title and coarse timing for horizon %s', async horizon => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  let row = cold
  if (horizon !== undefined) {
    const opened = await attach(f, cold)
    expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
    await f.start()
    row = (await f.opportunities()).find(value => value.horizonDays === horizon)!
    vi.setSystemTime(row.openAt + 1000)
    await f.t.mutation(due, { userId, through: Date.now() })
  }
  const title = (await f.t.run(ctx => ctx.db.get(row.objectiveId)))!.title
  const pointer = (await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(value => value.reference === row.delayedCheckId)!
  expect(pointer).toMatchObject({ version: 'learn-v2.today-check-pointer.v2', topic: title,
    timing: horizon === undefined ? 'this_session' : horizon === 7 ? 'about_a_week' : 'about_a_month' })
  expect(Object.keys(pointer).sort()).toEqual(['destination', 'reference', 'state', 'timing', 'topic', 'version'])
  expect(learnTodayCheckPointerSchema.parse(pointer)).toEqual(pointer)
  expect(JSON.stringify(pointer)).not.toMatch(/Hypothetical|PRIVATE|rubric|scorePercent|openAt|closeAt|dueAt|horizonDays|itemId/)
  const checkTiming = { version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing: pointer.version === LEARN_TODAY_CHECK_POINTER_VERSION ? pointer.timing : '' }
  const assessmentPurpose = horizon === undefined ? 'measurement_cold' : 'measurement_delayed'
  const opened = await attach(f, row, true)
  expect(opened.canvas.assessment).toMatchObject({ checkTiming, assessmentPurpose })
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(canvas?.checkReceipt).toMatchObject({ checkTiming, assessmentPurpose })
  expect(canvas?.assessment).toMatchObject({ checkTiming, assessmentPurpose })
  const delivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: opened.attached.threadId,
    checkReference: row.delayedCheckId, idempotencyKey: 'canvas_timing_receipt_delivery_12345' })
  expect(delivery.value?.checkReceipt).toEqual(canvas?.checkReceipt)
})

async function timingFixture(options: { teach?: boolean, taughtAt?: number, reserveCount?: number,
  inventory?: { claims: number, supports: number, sources: number, backingDocuments?: boolean },
  test?: Awaited<ReturnType<typeof canvasFamilyFixture>>['t'], fixtureKey?: string, surface?: 'canvas' | 'today', windowMinutes?: number } = {}) {
  const f = await fixture({ reserveCount: options.reserveCount ?? 1, closeDayOffset: 31, inventory: options.inventory,
    test: options.test, fixtureKey: options.fixtureKey, windowMinutes: options.windowMinutes })
  if (options.surface === 'today') policy.pointers = false
  await f.start()
  const cold = await coldFor(f)
  if (options.surface === 'today') {
    expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: `timing_native_cold_${cold._id}`,
      response: { target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision, payload: { kind: 'text', text: 'A saved learner answer.' } },
    } })).toMatchObject({ kind: 'accepted' })
  } else {
    const opened = await attach(f, cold)
    expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  }
  if (options.teach !== false) {
    vi.setSystemTime(options.taughtAt ?? NOW)
    await f.start()
    const delivery = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
      idempotencyKey: 'timing_teaching_delivery_1234567890' })
    if (!delivery.value) throw new Error(`Expected teaching delivery: ${JSON.stringify(delivery.admission)}`)
    expect(delivery.value?.blocks.length).toBeGreaterThan(0)
  }
  const delayed = await f.t.run(async ctx => (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId',
    q => q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8)).find(row => row.horizonDays === 7))
  if (!delayed) throw new Error('Expected delayed check')
  return { ...f, delayed }
}

async function seedTimingTeaching(f: Awaited<ReturnType<typeof timingFixture>>) {
  await f.t.run(ctx => ctx.db.insert('learnAssessmentExposures', { userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: NOW,
    learningVoidId: f.delayed.learningVoidId, blueprintRevisionId: f.delayed.blueprintRevisionId, objectiveId: f.delayed.objectiveId,
    studySessionId: f.graph.studySessionId, assignmentId: f.delayed.assignmentId, purpose: 'teaching', status: 'granted', serverTime: NOW,
    projectionDigest: 'synthetic-timing-budget', deliveryReceiptHash: 'synthetic-timing-budget',
    policyVersion: 'synthetic.timing-budget.v1', provenanceVersion: 'learn-v2.instructional-flow.v2_today.v1' }))
}

test.each([
  [0, 'earlier'], [4 * 86_400_000 - 1, 'earlier'], [4 * 86_400_000, 'about_a_week'],
  [14 * 86_400_000 - 1, 'about_a_week'], [14 * 86_400_000, 'about_a_month'],
  [46 * 86_400_000 - 1, 'about_a_month'], [46 * 86_400_000, 'earlier'], [90 * 86_400_000, 'earlier'],
] as const)('teaching age %s ms projects the coarse bucket %s', async (elapsed, expected) => {
  const f = await timingFixture()
  vi.setSystemTime(NOW + elapsed)
  const label = await f.owner.query(ctx => todayCheckLabel(measurementReadContext(ctx, userId), userId, f.delayed, LEARN_TODAY_CHECK_POINTER_VERSION))
  expect(label).toMatchObject({ timing: expected })
  expect(JSON.stringify(label)).not.toMatch(/serverTime|anchorAt|horizonDays|dueAt|openAt|closeAt/)
})

test.each([false, true])('a day-seven check read on day thirty uses the teaching age after replacement=%s', async replace => {
  const f = await timingFixture()
  vi.setSystemTime(NOW + 7 * 86_400_000 + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect((await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(pointer => pointer.reference === f.delayed.delayedCheckId))
    .toMatchObject({ state: 'ready', timing: 'about_a_week' })
  const original = await f.t.run(ctx => ctx.db.get(f.delayed._id))
  vi.setSystemTime(NOW + 30 * 86_400_000)
  let reference = f.delayed.delayedCheckId
  if (replace) {
    await f.t.run(ctx => ctx.db.patch(f.delayed._id, { reasonCode: 'contaminated' }))
    const replacement = await f.owner.mutation(replaceMeasurementOpportunity, { assessmentOpportunityId: f.delayed._id, reason: 'contaminated' })
    if (replacement.status !== 'replaced') throw new Error(`Expected replacement: ${replacement.status}`)
    await f.t.mutation(due, { userId, through: Date.now() })
    const row = (await f.t.run(ctx => ctx.db.get(replacement.assessmentOpportunityId)))!
    expect(row.createdAt).toBe(Date.now())
    expect(row.purpose).toEqual(f.delayed.purpose)
    reference = row.delayedCheckId
  } else expect(await f.t.run(ctx => ctx.db.get(f.delayed._id))).toEqual(original)
  expect((await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(pointer => pointer.reference === reference))
    .toMatchObject({ state: 'ready', timing: 'about_a_month' })
})

test('timing uses actual teaching rather than the enrollment or cold-submission clock', async () => {
  const f = await timingFixture({ taughtAt: NOW + 2 * 86_400_000 })
  vi.setSystemTime(NOW + 14 * 86_400_000)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect((await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(pointer => pointer.reference === f.delayed.delayedCheckId))
    .toMatchObject({ state: 'ready', timing: 'about_a_week' })
})

test('unknown teaching time uses generic timing despite a seven-day horizon', async () => {
  const f = await timingFixture({ teach: false })
  vi.setSystemTime(NOW + 30 * 86_400_000)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect((await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(pointer => pointer.reference === f.delayed.delayedCheckId))
    .toMatchObject({ state: 'ready', timing: 'earlier' })
  const opened = await attach(f, f.delayed, true)
  expect(opened.canvas.assessment?.checkTiming).toEqual({ version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing: 'earlier' })
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  expect((await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId }))?.checkReceipt?.checkTiming)
    .toEqual({ version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing: 'earlier' })
})

test.each(['foreign', 'mismatched', 'future', 'nonfinite', 'negative'] as const)('a %s teaching receipt cannot authorize age copy', async condition => {
  const f = await timingFixture()
  await f.t.run(async ctx => {
    const receipt = (await ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assignmentId_and_purpose_and_status_and_serverTime', q =>
        q.eq('userId', userId).eq('assignmentId', f.delayed.assignmentId).eq('purpose', 'teaching').eq('status', 'granted')).first())!
    await ctx.db.patch(receipt._id, condition === 'foreign' ? { userId: 'foreign-owner' }
      : condition === 'mismatched' ? { objectiveId: undefined }
        : { serverTime: condition === 'future' ? NOW + 31 * 86_400_000 : condition === 'negative' ? -1 : NaN })
  })
  vi.setSystemTime(NOW + 30 * 86_400_000)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect((await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(pointer => pointer.reference === f.delayed.delayedCheckId))
    .toMatchObject({ state: 'ready', timing: 'earlier' })
})

test('a maximum delayed family with teaching-age lookup fits the unchanged pointer reservation', async () => {
  const f = await timingFixture({ teach: false, reserveCount: 3, inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await seedTimingTeaching(f)
  vi.setSystemTime(NOW + 7 * 86_400_000 + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 896, options))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }))
    .toMatchObject({ status: 'available', checks: [expect.objectContaining({ reference: f.delayed.delayedCheckId, timing: 'about_a_week' })] })
}, 60_000)

describe.sequential('four maximum delayed checks include teaching receipts in the first-page read budget', () => {
  const families: Awaited<ReturnType<typeof timingFixture>>[] = []
  const environment = maximumPointerEnvironment('delayed-4', () => { families.length = 0 })
  let legacyQueries: number | undefined
  for (let index = 0; index < 4; index++) beforeAll(async () => {
    const startedAt = vi.getRealSystemTime()
    const family = await timingFixture({ test: families[0]?.t, fixtureKey: `delayed-budget-${index}`, teach: false,
      reserveCount: 3, inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
    await seedTimingTeaching(family)
    families.push(family)
    environment.preparationMilliseconds.push(vi.getRealSystemTime() - startedAt)
  }, 30_000)
  beforeAll(async () => {
    const f = families[0]!
    vi.setSystemTime(NOW + 7 * 86_400_000 + 1000)
    await runLearnDueCron(f.t)
    environment.capture()
  }, 30_000)
  beforeAll(async () => {
    legacyQueries = await families[0]!.owner.query(async ctx => {
      await ctx.runQuery(api.learnV2Today.getToday, {})
      return (await ctx.meta.getTransactionMetrics()).databaseQueries.used
    })
  }, 30_000)

  test('bounds the first page including every teaching receipt', async () => {
    const f = families[0]!
    if (legacyQueries === undefined) throw new Error('Legacy page measurement did not complete')
    const pageStartedAt = vi.getRealSystemTime()
    const result = await f.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }),
      metrics: await ctx.meta.getTransactionMetrics() }))
    console.info('today-first-page-measurement', JSON.stringify({ fixture: 'delayed-4', milliseconds: vi.getRealSystemTime() - pageStartedAt,
      queries: result.metrics.databaseQueries.used, documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used,
      extraQueries: result.metrics.databaseQueries.used - legacyQueries }))
    expect('checkPointers' in result.today && result.today.checkPointers).toMatchObject({ status: 'available', checks: expect.arrayContaining(families.map(family =>
      expect.objectContaining({ reference: family.delayed.delayedCheckId, version: LEARN_TODAY_CHECK_POINTER_VERSION, timing: 'about_a_week' }))) })
    expect('checkPointers' in result.today && result.today.checkPointers.checks).toHaveLength(4)
    expect(result.metrics.databaseQueries.used).toBeLessThanOrEqual(2850)
    expect(result.metrics.documentsRead.used).toBeLessThanOrEqual(4900)
    expect(result.metrics.bytesRead.used).toBeLessThanOrEqual(4_300_000)
    expect(result.metrics.databaseQueries.used).toBeLessThanOrEqual(legacyQueries + 4)
  }, 30_000)
})

test('retained pointers classify the retained purpose without exposing its clock or basis attempt', async () => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'retained_topic_score_1234567890' })
  const delayed = (await f.opportunities()).find(value => value.horizonDays === 7)!
  await f.t.run(async ctx => {
    const scored = (await ctx.db.get(cold._id))!
    if (!scored.authoritativeAttemptId || delayed.purpose.kind !== 'measurement_delayed') throw new Error('Expected attempt and clock')
    await ctx.db.patch(cold._id, { purpose: { kind: 'retained_transfer', basisAttemptId: scored.authoritativeAttemptId, clock: delayed.purpose.clock } })
  })
  const pointer = (await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).find(value => value.reference === cold.delayedCheckId)!
  expect(pointer).toMatchObject({ version: 'learn-v2.today-check-pointer.v2', timing: 'retained' })
  expect(JSON.stringify(pointer)).not.toMatch(/basisAttemptId|clock|dueAt|anchorAt|horizonDays/)
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: cold.delayedCheckId })
  expect(canvas?.checkReceipt).toMatchObject({ state: 'result_ready', assessmentPurpose: 'retained_transfer',
    checkTiming: { version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing: 'retained' } })
  expect(canvas?.assessment?.checkTiming).toEqual(canvas?.checkReceipt?.checkTiming)
  expect(canvas?.assessment?.assessmentPurpose).toBe('retained_transfer')
})

test.each([false, true])('topic pointers use the renamed objective title after saved=%s', async saved => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  if (saved) {
    const opened = await attach(f, cold)
    expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  }
  await f.t.run(ctx => ctx.db.patch(cold.objectiveId, { title: 'Renamed learner-visible topic' }))
  expect(await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)).toEqual([expect.objectContaining({ topic: 'Renamed learner-visible topic' })])
})

test.each(['objective_deleted', 'objective_foreign', 'objective_unlinked', 'blank_title', 'blueprint_foreign', 'blueprint_superseded',
  'void_foreign', 'void_archived', 'void_revoked', 'folder_foreign', 'folder_deleted'] as const)('saved topic pointers omit labels when %s', async change => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  const opened = await attach(f, cold)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  await f.t.run(async ctx => {
    const learningVoid = (await ctx.db.get(cold.learningVoidId))!
    if (change === 'objective_deleted') await ctx.db.delete(cold.objectiveId)
    if (change === 'objective_foreign') await ctx.db.patch(cold.objectiveId, { userId: 'foreign-owner', title: 'FOREIGN-TOPIC-CANARY' })
    if (change === 'objective_unlinked') {
      const blueprint = (await ctx.db.get(cold.blueprintRevisionId))!
      const other = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId: blueprint.blueprintId, learningVoidId: cold.learningVoidId,
        revision: 2, recordRevision: 1, status: 'draft', createdAt: NOW, updatedAt: NOW })
      await ctx.db.patch(cold.objectiveId, { blueprintRevisionId: other })
    }
    if (change === 'blank_title') await ctx.db.patch(cold.objectiveId, { title: '   ' })
    if (change === 'blueprint_foreign') await ctx.db.patch(cold.blueprintRevisionId, { userId: 'foreign-owner' })
    if (change === 'blueprint_superseded') await ctx.db.patch(cold.blueprintRevisionId, { status: 'superseded' })
    if (change === 'void_foreign') await ctx.db.patch(cold.learningVoidId, { userId: 'foreign-owner' })
    if (change === 'void_archived') await ctx.db.patch(cold.learningVoidId, { status: 'archived' })
    if (change === 'void_revoked') await ctx.db.patch(cold.learningVoidId, { activeBlueprintRevisionId: undefined })
    if (change === 'folder_foreign') await ctx.db.patch(learningVoid.folderId, { userId: 'foreign-owner' })
    if (change === 'folder_deleted') await ctx.db.delete(learningVoid.folderId)
  })
  const pointers = await f.owner.query(api.learnV2Today.getCheckPointers, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION })
  expect(pointers.checks).toHaveLength(1)
  expect(pointers.checks[0]).toMatchObject({ version: 'learn-v2.today-check-pointer.v2', reference: cold.delayedCheckId, timing: 'this_session' })
  expect(pointers.checks[0]).not.toHaveProperty('topic')
  expect(JSON.stringify(pointers)).not.toContain('FOREIGN-TOPIC-CANARY')
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: cold.delayedCheckId })
  expect(canvas?.checkReceipt?.checkTiming).toEqual({ version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing: 'this_session' })
  expect(JSON.stringify(canvas?.checkReceipt)).not.toMatch(/topic|FOREIGN-TOPIC-CANARY/)
})

test('Today-enrolled saved check without a frozen Canvas binding stays hidden with the flag off', async () => {
  const f = await fixture()
  await f.start()
  const row = await coldFor(f)
  const opened = await attach(f, row)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  const assignment = (await f.t.run(ctx => ctx.db.get(row.assignmentId!)))!
  expect(assignment).toMatchObject({ flow: 'v2_today', entryPoint: 'today' })
  await f.t.run(ctx => ctx.db.patch(assignment._id, { checkSurface: undefined }))
  policy.pointers = false
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, {
    threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(canvas?.checkReceipt).toBeUndefined()
})

test('Canvas purpose survives frozen-cohort rollback while timing and post-seal references disappear byte-for-byte', async () => {
  const f = await fixture()
  await f.start()
  const row = await coldFor(f)
  const opened = await attach(f, row)
  const { checkTiming: _timing, ...legacyAssessment } = opened.canvas.assessment!
  expect(legacyAssessment.assessmentPurpose).toBe('measurement_cold')
  expect(legacyAssessment.checkReference).toBe(row.delayedCheckId)
  policy.pointers = false
  expect((await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId }))?.assessment).toEqual(legacyAssessment)
  policy.responses = false
  const unsubmittedOff = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId })
  expect(unsubmittedOff?.checkReceipt).toBeUndefined()
  expect(unsubmittedOff?.assessment).not.toHaveProperty('assessmentPurpose')
  expect(unsubmittedOff?.assessment).not.toHaveProperty('checkReference')
  policy.responses = true
  policy.pointers = true
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  const enabled = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId }))!
  const { checkTiming: _receiptTiming, postSealReference: _reference, ...legacyReceipt } = enabled.checkReceipt!
  expect(legacyReceipt.assessmentPurpose).toBe('measurement_cold')
  expect(_receiptTiming).toBeTruthy()
  expect(_reference).toBeTruthy()
  policy.pointers = false
  const disabled = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId })
  expect(JSON.stringify(disabled?.checkReceipt)).toBe(JSON.stringify(legacyReceipt))
  expect(disabled?.assessment).not.toHaveProperty('checkTiming')
  expect(disabled?.assessment?.assessmentPurpose).toBe('measurement_cold')
  expect(disabled?.assessment?.checkReference).toBe(row.delayedCheckId)
  expect(disabled?.assessment?.checkReference).toBe(disabled?.checkReceipt?.reference)
  const delivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: opened.attached.threadId,
    checkReference: row.delayedCheckId, idempotencyKey: 'purpose_rollback_receipt_1234567890' })
  expect(delivery.value?.checkReceipt).toEqual(disabled?.checkReceipt)
  expect(delivery.value?.assessment?.assessmentPurpose).toBe('measurement_cold')
  const withoutBody = await f.owner.query(ctx => loadReadyCanvas(ctx, userId, opened.attached.threadId,
    { checkReference: row.delayedCheckId, includeSavedResponse: false }))
  expect(withoutBody?.checkReceipt).toMatchObject({ assessmentPurpose: 'measurement_cold', body: { bodyAvailability: 'unavailable' } })
  expect(withoutBody?.assessment?.assessmentPurpose).toBe('measurement_cold')
  vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: enabled.checkReceipt!.submissionId, idempotencyKey: 'purpose_rollback_score_1234567890' })
  const scored = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(scored?.checkReceipt).toMatchObject({ state: 'result_ready', assessmentPurpose: 'measurement_cold' })
  expect(scored?.assessment?.assessmentPurpose).toBe('measurement_cold')
  expect(scored?.assessment?.checkReference).toBe(row.delayedCheckId)
  const scoredWithoutBody = await f.owner.query(ctx => loadReadyCanvas(ctx, userId, opened.attached.threadId,
    { checkReference: row.delayedCheckId, includeSavedResponse: false }))
  expect(scoredWithoutBody?.checkReceipt).toMatchObject({ state: 'result_ready', assessmentPurpose: 'measurement_cold', body: { bodyAvailability: 'unavailable' } })
  expect(scoredWithoutBody?.assessment?.assessmentPurpose).toBe('measurement_cold')
  await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'reconciliation_required' }))
  const unconfirmed = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(unconfirmed?.checkReceipt).toMatchObject({ state: 'result_unconfirmed', assessmentPurpose: 'measurement_cold' })
  expect(unconfirmed?.assessment).toBeUndefined()
  await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'cancelled' }))
  const closed = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(closed?.checkReceipt).toMatchObject({ state: 'closed', assessmentPurpose: 'measurement_cold' })
  expect(closed?.assessment).toBeUndefined()
  policy.responses = false
  const responsesOff = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(responsesOff?.checkReceipt).toEqual(closed?.checkReceipt)
  expect(responsesOff?.assessment).toBeUndefined()
  policy.responses = true
  policy.pointers = true
  const foreign = f.t.withIdentity({ tokenIdentifier: 'foreign-owner', subject: 'foreign' })
  await expect(foreign.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .rejects.toThrow('Adaptive Learn access denied')
})

test('topic extension is absent through flag rollback and the original v1 payload still parses', async () => {
  const f = await fixture()
  await f.start()
  const [pointer] = await f.read(LEARN_TODAY_CHECK_POINTER_VERSION)
  if (!pointer) throw new Error('Expected pointer')
  const legacy = { destination: pointer.destination, reference: pointer.reference, state: pointer.state, version: 'learn-v2.today-check-pointer.v1' }
  const originalClientSchema = z.strictObject({ version: z.literal('learn-v2.today-check-pointer.v1'), reference: z.string().min(1).max(256),
    state: z.enum(['ready', 'saved_scoring', 'result_unconfirmed', 'result_ready', 'closed']),
    destination: z.strictObject({ kind: z.literal('canvas'), threadId: learnIdSchema<'learningThreads'>(), route: z.string().max(512) }),
  })
  const originalClientPointers = await f.read()
  expect(originalClientPointers).toEqual([legacy])
  expect(originalClientSchema.parse(originalClientPointers[0])).toEqual(legacy)
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ checks: [legacy] })
  expect(learnTodayCheckPointerSchema.parse(legacy)).toEqual(legacy)
  policy.pointers = false
  expect(JSON.stringify(await f.read(LEARN_TODAY_CHECK_POINTER_VERSION))).toBe(JSON.stringify([legacy]))
  policy.responses = false
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION })).toEqual({ status: 'disabled', reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null })
})

async function anotherTodayLesson(f: Awaited<ReturnType<typeof fixture>>) {
  const studySessionId = await f.t.run(ctx => ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId,
    primaryObjectiveId: f.graph.objectiveId, status: 'planned', revision: 1, scheduledStartAt: NOW }))
  await publishDeliveryTeaching({ t: f.t, graph: { ...f.graph, studySessionId } })
  return studySessionId
}

test('Today preserves its planned lesson behind a dedicated Canvas check and opens it after saving', async () => {
  const f = await fixture()
  const lesson = await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))
  await f.start()
  const cold = (await f.opportunities())[0]!
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated session')
  expect(cold.contextPins.studySessionId).not.toBe(f.graph.studySessionId)
  expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toEqual(lesson)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId,
    assessment: { kind: 'check', check: { state: 'ready' } }, checkPointers: { checks: [expect.objectContaining({ state: 'ready' })] } })
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.studySessionId })).toMatchObject({ blocks: [] })
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  expect(accepted.kind).toBe('accepted')
  expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toEqual(lesson)
  expect(await f.t.run(ctx => getLearnSession(ctx, opened.stage.studySessionId))).toMatchObject({ status: 'completed' })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId,
    assessment: { kind: 'teach' }, checkPointers: { checks: [expect.objectContaining({ state: 'saved_scoring' })] } })
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
    idempotencyKey: 'preserved_today_lesson_delivery_1234567890' })
  expect(teaching.value?.blocks.length).toBeGreaterThan(0)
  expect(JSON.stringify(teaching)).toContain('TEACHING-CANARY')
  expect(JSON.stringify(teaching)).not.toMatch(/Hypothetical|PRIVATE|A saved learner answer/)
})

test('a due delayed Canvas check locks the later Today lesson until its answer is saved', async () => {
  const f = await fixture()
  await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { scheduledEndAt: NOW + 30 * 60_000 }))
  await f.start()
  const cold = await coldFor(f)
  const opening = await attach(f, cold)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opening.stage)).kind).toBe('accepted')
  const delayed = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(delayed.openAt + 1000)
  await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: 'prior_today_lesson_expired_1234567890' })
  await f.t.mutation(due, { userId, through: Date.now() })
  const later = await anotherTodayLesson(f)
  await f.t.run(ctx => ctx.db.patch(later, { scheduledStartAt: Date.now() }))
  const lesson = (await f.t.run(ctx => ctx.db.get(later)))!
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: later,
    assessment: { kind: 'check', check: { reference: delayed.delayedCheckId, state: 'ready' } } })
  const start = () => f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later,
    expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'due_check_today_lesson_1234567890' })
  expect(await start()).toMatchObject({ status: 'assessment', deliveryGrant: null,
    assessment: { check: { reference: delayed.delayedCheckId } } })
  expect(await f.t.run(ctx => ctx.db.get(later))).toEqual(lesson)
  const opened = await attach(f, (await f.opportunities()).find(row => row._id === delayed._id)!)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ operationalEligibility: 'eligible' })
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  expect(await start()).toMatchObject({ status: 'in_progress' })
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: later,
    idempotencyKey: 'after_delayed_save_lesson_1234567890' })
  expect(teaching.value?.blocks.length).toBeGreaterThan(0)
})

test('a dedicated cold check retains its frozen binding while repeated lesson reflows defer', async () => {
  vi.setSystemTime(NOW - 8 * 60 * 60_000)
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  vi.setSystemTime(NOW - 8 * 60 * 60_000 + 30 * 60_000 + 1000)
  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  const first = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'cold_check_first_reflow_1234567890' })
  expect(first).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  policy.pointers = false
  const active = (await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId)))!.activeRevisionId!
  const second = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: active,
    expectedPlanRecordRevision: 1, idempotencyKey: 'cold_check_second_reflow_1234567890' })
  expect(second).toEqual(first)
  expect(active).toBe(f.graph.studyPlanRevisionId)
  expect((await f.t.run(ctx => ctx.db.get(cold._id)))!.contextPins).toEqual(cold.contextPins)
  expect(await f.read()).toEqual([expect.objectContaining({ reference: cold.delayedCheckId, state: 'ready' })])
  await attach(f, cold)
})

test.each([true, false])('later Today teaching preserves its treatment flow and Canvas checks after cold pass=%s', async passed => {
  const f = await fixture()
  await f.start()
  const cold = (await f.opportunities())[0]!
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  vi.stubGlobal('fetch', vi.fn(async () => modelReply(passed)))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'today_treatment_score_1234567890' })
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  const later = await anotherTodayLesson(f)
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'later_today_treatment_1234567890', entryPoint: 'today' })).toMatchObject({ status: 'in_progress' })
  const assignment = (await f.t.run(ctx => ctx.db.get(cold.assignmentId!)))!
  expect(assignment).toMatchObject({ flow: 'v2_today', entryPoint: 'today', checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } })
  expect(assignment.exclusionReasons).not.toContain('mixed_flow')
  const response = await f.t.run(ctx => ctx.db.get(accepted.submissionId))
  expect(response).toMatchObject({ flow: 'canvas', contextPins: { checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } } })
  const delayed = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(delayed.openAt + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  const ready = (await f.opportunities()).find(row => row._id === delayed._id)!
  expect((await f.read()).find(row => row.reference === delayed.delayedCheckId)).toMatchObject({ state: 'ready' })
  await attach(f, ready)
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: ready._id })).toMatchObject({ status: 'unavailable', reasonCodes: ['flow_mismatch'] })
})

async function revokeCanvas(revocation: 'entitlement' | 'pilot', f: Awaited<ReturnType<typeof fixture>>) {
  if (revocation === 'pilot') Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: false })
  else await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: Date.now() } })
  })
}

const measurementRows = (f: Awaited<ReturnType<typeof fixture>>) => Promise.all([
  f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(4)),
  f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').take(8)),
  f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(4)),
  f.opportunities().then(rows => rows.filter(row => row.assignmentId)),
])

async function expectTeachingDelivery(f: Awaited<ReturnType<typeof fixture>>, studySessionId: Id<'studySessions'>, key: string) {
  const delivered = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
    studySessionId, idempotencyKey: `fallback_delivery_${key}` })
  expect(delivered.admission.status).not.toBe('denied')
  expect(delivered.value?.blocks.length).toBeGreaterThan(0)
  expect(JSON.stringify(delivered)).toContain('TEACHING-CANARY')
  return delivered
}

test.each([true, false])('initial protocol absence opens teaching only with Today Canvas checks enabled=%s', async enabled => {
  const f = await fixture()
  policy.pointers = enabled
  policy.protocol = null
  for (let retry = 0; retry < 2; retry++) {
    expect(await f.start()).toMatchObject(enabled ? { status: 'in_progress' }
      : { status: 'assessment', assessment: { kind: 'blocked', reasonCode: 'protocol_not_frozen', state: null } })
    expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toMatchObject({ status: enabled ? 'in_progress' : 'ready' })
    if (enabled) await expectTeachingDelivery(f, f.graph.studySessionId, `missing_protocol_${retry}`)
  }
  for (const rows of (await measurementRows(f)).slice(0, 2)) expect(rows).toEqual([])
})

test.each(['protocol', 'enrollment', 'delivery', 'catalog', 'cold_inventory'] as const)(
  'early %s unavailability settles an unanswered check before ordinary teaching', async failure => {
    const f = await fixture()
    await f.start()
    const cold = await coldFor(f)
    if (failure === 'protocol') policy.protocol = null
    if (failure === 'enrollment') policy.enrollment = false
    if (failure === 'delivery') policy.delivery = false
    if (failure === 'catalog') await f.t.run(ctx => ctx.db.patch(f.graph.catalogId, { measurementCapability: { enabled: false } }))
    if (failure === 'cold_inventory') await f.t.run(ctx => ctx.db.delete(cold._id))
    expect(await f.start()).toMatchObject({ status: 'in_progress' })
    await expectTeachingDelivery(f, f.graph.studySessionId, `early_${failure}`)
    const settled = await f.t.run(ctx => ctx.db.get(cold._id))
    if (failure === 'cold_inventory') expect(settled).toBeNull()
    else expect(settled).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked',
      reasonCode: failure === 'protocol' ? 'protocol_not_frozen' : failure === 'catalog' ? 'unknown_history'
        : failure === 'delivery' ? 'cold_after_teaching' : 'disabled' })
  })

const TRANSIENT_PREPARATION = ['disabled', 'protocol_not_frozen', 'session_unavailable', 'outside_window', 'evidence_unavailable', 'scorer_unavailable'] as const
test('historical non-admissions cannot impose a new teaching limit during protocol fallback', async () => {
  const f = await fixture({ canvas: false })
  await f.start()
  await f.t.run(async ctx => {
    const assignment = (await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    const { _id: _assignmentId, _creationTime: _created, ...fields } = assignment
    for (let index = 1; index < 9; index++) await ctx.db.insert('learnMeasurementAssignments', { ...fields,
      assignmentKey: `historical_non_admission_${index}`, epoch: `synthetic.history.${index}`, createdAt: NOW - index })
    const practice = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', f.graph.studySessionId)).take(2)
    for (const row of practice) await ctx.db.patch(row._id, { phase: 'cancelled' })
    await ctx.db.patch(f.graph.studySessionId, { status: 'completed' })
  })
  const later = await anotherTodayLesson(f)
  policy.protocol = null
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: later })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
    expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'historical_non_admission_lesson' })).toMatchObject({ status: 'in_progress' })
  await expectTeachingDelivery(f, later, 'historical_non_admissions')
})

const PREPARATION_REASON_SWEEP = [...new Set([...TRANSIENT_PREPARATION, ...LEARN_V2_MEASUREMENT_ADMISSION_REASONS,
  'pilot_not_admitted', 'response_format_unavailable', 'assessment_unavailable', 'canvas_not_admitted',
  'outside_enrollment_window', 'protocol_horizon_mismatch'])]
test.each(PREPARATION_REASON_SWEEP)('preparation reason %s always starts and delivers valid ordinary teaching', async reasonCode => {
  const f = await fixture()
  vi.spyOn(canvasPreparation, 'prepareCanvasSessionForOwner').mockResolvedValue({ kind: 'not_admitted', reasonCode, observations: 'no_observations' })
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  await expectTeachingDelivery(f, f.graph.studySessionId, `reason_${reasonCode}`)
  const [assignments, facts, , opportunities] = await measurementRows(f)
  if (TRANSIENT_PREPARATION.some(reason => reason === reasonCode)) {
    expect(assignments).toEqual([])
    expect(facts).toEqual([])
  } else {
    expect(assignments).toMatchObject([{ status: 'not_admitted', reasonCode }])
    expect(facts).toMatchObject([{ fact: { kind: 'enrollment', status: 'not_admitted' } }])
  }
  expect(opportunities).toEqual([])
})

test.each(['preparing_pending', 'preparing_blocked', 'ready_blocked', 'test_open_blocked', 'ready_eligible'] as const)(
  'an unavailable %s check cannot keep a later lesson locked', async state => {
    const f = await fixture()
    await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { scheduledEndAt: NOW + 30 * 60_000 }))
    await f.start()
    const cold = await coldFor(f)
    const opening = await attach(f, cold)
    expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opening.stage)).kind).toBe('accepted')
    const savedCold = await f.t.run(ctx => ctx.db.get(cold._id))
    const delayed = (await f.opportunities()).find(row => row.horizonDays === 7)!
    vi.setSystemTime(delayed.openAt + 1000)
    await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId,
      idempotencyKey: `settled_prior_${state}` })
    if (!state.startsWith('preparing')) {
      await f.t.mutation(due, { userId, through: Date.now() })
      if (state.startsWith('test_open')) await attach(f, (await f.opportunities()).find(row => row._id === delayed._id)!)
    }
    await revokeCanvas('entitlement', f)
    if (state.endsWith('blocked')) await f.t.mutation(due, { userId, through: Date.now() })
    const later = await anotherTodayLesson(f)
    await f.t.run(ctx => ctx.db.patch(later, { scheduledStartAt: Date.now() }))
    expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: later, assessment: { kind: 'teach' } })
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
      expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: `settled_start_${state}` })).toMatchObject({ status: 'in_progress' })
    await expectTeachingDelivery(f, later, state)
    expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject(state.startsWith('preparing')
      ? { phase: 'preparing' }
      : { phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'system_today_authority_lost_v1' })
    expect(await f.t.run(ctx => ctx.db.get(cold._id))).toEqual(savedCold)
    const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', delayed._id)).take(16))
    expect(facts.some(row => row.fact.kind === 'opportunity' && row.fact.status === 'cancelled' && row.fact.reasonCode === 'system_today_authority_lost_v1')).toBe(!state.startsWith('preparing'))
    expect(facts.some(row => row.fact.kind === 'opportunity' && row.fact.reasonCode === 'missed_window')).toBe(false)
    expect((await f.opportunities()).filter(row => ['measurement_cold', 'measurement_delayed', 'retained_transfer'].includes(row.purpose.kind)
      && row.submissionId === undefined && row.openAt <= Date.now() && row.closeAt > Date.now()
      && row.todayAdmission === 'open')).toEqual([])
  })

test.each(['scorer', 'evidence'] as const)('a transient %s preparation failure writes nothing and opens the Today lesson', async failure => {
  const f = await fixture()
  const scorer = policy.scorer
  if (failure === 'scorer') policy.scorer = { ...(scorer as object), saved: null }
  if (failure === 'evidence') await f.t.run(ctx => ctx.db.patch(f.graph.sourceSnapshotId, { rightsStatus: 'unknown' }))
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  const [assignments, facts, exposures, opportunities] = await measurementRows(f)
  for (const rows of [assignments, facts, opportunities]) expect(rows).toEqual([])
  expect(exposures.filter(row => row.purpose === 'teaching' || row.assignmentId)).toEqual([])
  const owner = await f.t.run(ctx => ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())
  expect(owner?.learnTodayCheckSurfaceVersion).toBeUndefined()
  expect(await f.read()).toEqual([])
  if (failure === 'evidence') await f.t.run(ctx => ctx.db.patch(f.graph.sourceSnapshotId, { rightsStatus: 'permitted' }))
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
    idempotencyKey: `transient_${failure}_lesson_delivery_1234567890` })
  expect(JSON.stringify(teaching)).toContain('TEACHING-CANARY')
  policy.scorer = scorer
  const later = await anotherTodayLesson(f)
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: `transient_${failure}_retry_1234567890`, entryPoint: 'today' })).toMatchObject({ status: 'in_progress' })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(2))).toMatchObject([{ status: 'not_admitted',
    reasonCode: 'prior_exposure', historyStatus: 'returning', flow: 'v2_today', checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } }])
  expect((await f.opportunities()).filter(row => row.assignmentId)).toEqual([])
})

const PERMANENT_PREPARATION = ['pilot_not_admitted', 'novel_item_unavailable', 'response_format_unavailable', 'assessment_unavailable',
  'outside_enrollment_window', 'unknown_history', 'protocol_horizon_mismatch'] as const
test.each(PERMANENT_PREPARATION)('a permanent %s preparation outcome records its non-admission and the lesson resolves as ordinary', async reasonCode => {
  const f = await fixture({ rubric: reasonCode !== 'response_format_unavailable' })
  const family = (await f.t.run(ctx => ctx.db.query('learnMeasurementFamilies').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  if (reasonCode === 'pilot_not_admitted') Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: false })
  if (reasonCode === 'novel_item_unavailable') await f.t.run(ctx => ctx.db.patch(family._id, { status: 'quarantined' }))
  if (reasonCode === 'assessment_unavailable') await f.t.run(async ctx => {
    const item = (await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
      q.eq('userId', userId).eq('familyId', family._id)).first())!
    await ctx.db.patch(item._id, { promptDigest: `sha256:${'0'.repeat(64)}` })
  })
  const protocol = policy.protocol as ReturnType<typeof syntheticDeliveryProtocol>
  if (reasonCode === 'outside_enrollment_window') policy.protocol = { ...protocol, enrollmentEndAt: NOW - 1 }
  if (reasonCode === 'protocol_horizon_mismatch') policy.protocol = { ...protocol, windows: protocol.windows.slice(0, 1) }
  if (reasonCode === 'unknown_history') await f.t.run(ctx => ctx.db.patch(f.graph.catalogId, { createdAt: NOW + 1 }))
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  await expectTeachingDelivery(f, f.graph.studySessionId, `permanent_${reasonCode}`)
  const [assignments, facts, exposures, opportunities] = await measurementRows(f)
  expect(assignments).toMatchObject([{ status: 'not_admitted', reasonCode, flow: 'v2_today', entryPoint: 'today',
    checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } }])
  expect(assignments[0]!.exclusionReasons).toContain(reasonCode)
  expect(facts).toMatchObject([{ fact: { kind: 'enrollment', status: 'not_admitted' } }])
  expect(exposures.filter(row => row.purpose === 'teaching' || row.assignmentId)).toEqual([])
  expect(opportunities).toEqual([])
  const later = await anotherTodayLesson(f)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).not.toHaveProperty('assessment')
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: `permanent_${reasonCode}_later`, entryPoint: 'today' })).toMatchObject({ status: 'in_progress' })
  await expectTeachingDelivery(f, later, `permanent_later_${reasonCode}`)
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(4))).toHaveLength(1)
})

test.each(['entitlement', 'pilot'] as const)('a ready cold check that loses its Canvas %s stops locking the lesson without a fabricated miss', async revocation => {
  const f = await fixture()
  expect(await f.start()).toMatchObject({ status: 'assessment', assessment: { check: { state: 'ready' } } })
  const cold = await coldFor(f)
  await revokeCanvas(revocation, f)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId,
    assessment: { kind: 'teach' }, checkPointers: { checks: [] } })
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'cold_after_teaching' })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', cold._id)).take(8))
  expect(facts.map(row => row.fact.kind === 'opportunity' ? [row.fact.status, row.fact.reasonCode ?? null] : null).slice(-3))
    .toEqual([['blocked', 'canvas_not_admitted'], ['cancelled', 'canvas_not_admitted'], ['cancelled', 'cold_after_teaching']])
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  const dedicated = cold.contextPins.studySessionId
  expect(await f.t.run(ctx => getLearnSession(ctx, dedicated))).toMatchObject({ status: 'cancelled', auditReasonCode: 'canvas_not_admitted' })
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
    idempotencyKey: `cold_${revocation}_revoked_lesson_1234567890` })
  expect(JSON.stringify(teaching)).toContain('TEACHING-CANARY')
})

test.each(['entitlement', 'pilot'] as const)('a ready day-7 check that loses its Canvas %s opens the later lesson and records system-missing authority loss', async revocation => {
  const f = await fixture()
  await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { scheduledEndAt: NOW + 30 * 60_000 }))
  await f.start()
  const cold = await coldFor(f)
  const opening = await attach(f, cold)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opening.stage)).kind).toBe('accepted')
  const delayed = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(delayed.openAt + 1000)
  await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: `revoked_${revocation}_prior_lesson_1234567890` })
  await f.t.mutation(due, { userId, through: Date.now() })
  const later = await anotherTodayLesson(f)
  await f.t.run(ctx => ctx.db.patch(later, { scheduledStartAt: Date.now() }))
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ sessionId: later,
    assessment: { kind: 'check', check: { reference: delayed.delayedCheckId, state: 'ready' } } })
  await revokeCanvas(revocation, f)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: later,
    assessment: { kind: 'teach' }, checkPointers: { checks: [expect.objectContaining({ reference: cold.delayedCheckId, state: 'closed' })] } })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
    expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: `revoked_${revocation}_later_lesson_1234567890` })).toMatchObject({ status: 'in_progress' })
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'system_today_authority_lost_v1' })
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: later,
    idempotencyKey: `delayed_${revocation}_revoked_lesson_1234567890` })
  expect(JSON.stringify(teaching)).toContain('TEACHING-CANARY')
  vi.setSystemTime(delayed.closeAt + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'system_today_authority_lost_v1' })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', delayed._id)).take(8))
  expect(facts.map(row => row.fact.kind === 'opportunity' ? row.fact.reasonCode ?? null : null)).not.toContain('missed_window')
  expect(facts.at(-1)?.fact).toMatchObject({ status: 'cancelled', reasonCode: 'system_today_authority_lost_v1' })
})

test('the merged due-work binder applies Canvas gates by frozen surface and admits dedicated cold rows', async () => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  const assignment = (await f.t.run(ctx => ctx.db.get(cold.assignmentId!)))!
  if (assignment.status !== 'admitted') throw new Error('Expected admission')
  expect(assignment.flow).toBe('v2_today')
  expect(await f.t.run(ctx => dedicatedChecks.learnDelayedCheckBindingBlock(ctx, assignment, cold))).toBeNull()
  await revokeCanvas('entitlement', f)
  expect(await f.t.run(ctx => dedicatedChecks.learnDelayedCheckBindingBlock(ctx, assignment, cold))).toBe('canvas_not_admitted')
  const legacy = { ...assignment, checkSurface: undefined, flow: 'v2_today' as const }
  expect(await f.t.run(ctx => dedicatedChecks.learnDelayedCheckBindingBlock(ctx, legacy, cold))).toBe('pins_mismatch')
})

test('Journey projects the purpose of a dedicated cold check', async () => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  const opened = await attach(f, cold)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  const mission = await f.owner.mutation(api.learnV2Journey.getMissionDelivery, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: 'dedicated_cold_purpose_1234567890' })
  expect(mission.value?.plan.fixedChecks).toEqual([expect.objectContaining({ _id: cold.contextPins.studySessionId,
    assessmentPurpose: 'measurement_cold', assessmentOpportunityId: cold._id })])
})

test('an explicit Today treatment cannot be rebound to Canvas teaching or accepted without its Canvas surface', async () => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  const opened = await attach(f, cold)
  const assignment = await f.t.run(ctx => ctx.db.get(cold.assignmentId!))
  const later = await anotherTodayLesson(f)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: later, expectedSessionRevision: 2,
    idempotencyKey: 'deny_today_canvas_teaching_1234567890' })).toMatchObject({ kind: 'not_admitted', reasonCode: 'flow_mismatch' })
  expect(await f.t.run(ctx => ctx.db.get(cold.assignmentId!))).toEqual(assignment)
  const current = (await f.t.run(ctx => ctx.db.get(cold._id)))!
  if (current.contextPins.kind !== 'session') throw new Error('Expected Canvas context')
  const { canvas: _canvas, ...contextPins } = current.contextPins
  await f.t.run(ctx => ctx.db.patch(cold._id, { contextPins }))
  expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: 'deny_unbound_today_accept_1234567890', response: { target: { assessmentOpportunityId: cold._id },
      expectedRevision: current.revision, payload: { kind: 'text', text: opened.stage.response }, confidence: 3 } } }))
    .toMatchObject({ kind: 'rejected', reasonCode: 'pins_mismatch' })
  expect(await f.t.run(ctx => ctx.db.query('learnResponses').take(2))).toEqual([])
})

test('a preparation resource failure after admission rolls back every enrollment write and retries', async () => {
  const f = await fixture()
  const lesson = await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))
  const failure = vi.spyOn(dedicatedChecks, 'bindLearnDelayedCheck').mockRejectedValue(new Error('Learn source validation budget exhausted'))
  await expect(f.start()).rejects.toThrow('Learn source validation budget exhausted')
  for (const rows of await Promise.all([
    f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(2)),
    f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(2)),
    f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').take(2)),
    f.t.run(ctx => ctx.db.query('learnMeasurementSourceWatermarks').take(2)),
    f.t.run(ctx => ctx.db.query('learnActivityCommandReceipts').take(2)),
  ])) expect(rows).toEqual([])
  expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toEqual(lesson)
  const owner = await f.t.run(ctx => ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())
  expect(owner?.learnTodayCheckSurfaceVersion).toBeUndefined()
  failure.mockRestore()
  expect(await f.start()).toMatchObject({ status: 'assessment', assessment: { check: { state: 'ready' } } })
})

test('prospective Today callers cannot bypass the server-owned Canvas preparation binding', async () => {
  const f = await fixture()
  const family = (await f.t.run(ctx => ctx.db.query('learnMeasurementFamilies').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  expect(await f.owner.mutation(enrollProspect, { studySessionId: f.graph.studySessionId, familyId: family._id,
    entryPoint: 'today' })).toEqual({ status: 'not_admitted', assignmentId: null, reasonCodes: ['canvas_preparation_required'] })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(2))).toEqual([])
  expect(await f.start()).toMatchObject({ status: 'assessment', assessment: { check: { state: 'ready' } } })
})

test('C6 pins Today treatment and honest entry strata in frozen Canvas-check source inputs', async () => {
  policy.reports = true
  const f = await fixture()
  await f.t.run(ctx => ctx.db.insert('learnMeasurementSourceWatermarks', { userId, storageVersion: 'learn-v2.measurement-storage.v1',
    createdAt: NOW, sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, sequence: 0, dueWorkThrough: null, historyCoverage: 'complete', updatedAt: NOW }))
  await f.start()
  const cold = await coldFor(f)
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected cold seal')
  vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'today_c6_cold_score_1234567890' })
  await f.start()
  const day7 = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(day7.openAt + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  const check = await attach(f, (await f.opportunities()).find(row => row._id === day7._id)!)
  const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, check.stage)
  if (saved.kind !== 'accepted') throw new Error('Expected delayed seal')
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: check.attached.threadId, activityId: check.attached.activityId,
    submissionId: saved.submissionId, idempotencyKey: 'today_c6_delayed_score_1234567890' })
  await f.t.mutation(due, { userId, through: Date.now() })
  const protocol = syntheticDeliveryProtocol(NOW)
  const viewerId = 'https://report.example|today-surface-viewer'
  LEARN_REPORT_APPROVALS.push({ tokenIdentifier: viewerId, principalBindingVersion: 'today.binding.v1', grantVersion: 'today.grant.v1',
    cohortVersion: protocol.cohortVersion, epoch: protocol.epoch, protocolVersion: protocol.version, baselineSha: protocol.baselineSha,
    frozenAt: protocol.enrollmentStartAt - 1, owners: [userId], replacementPolicy: { kind: 'secondary_only' } })
  const viewerGrantId = await f.t.run(ctx => ctx.db.insert('learnMeasurementReportViewerGrants', { userId: viewerId,
    storageVersion: 'learn-v2.measurement-storage.v1', createdAt: Date.now(), cohortVersion: protocol.cohortVersion, epoch: protocol.epoch,
    principalBindingVersion: 'today.binding.v1', grantVersion: 'today.grant.v1', status: 'active', grantedAt: Date.now(), expiresAt: Date.now() + 86_400_000 }))
  const viewer = f.t.withIdentity({ tokenIdentifier: viewerId, subject: 'today-surface-viewer' })
  const request = await viewer.mutation(api.learnV2MeasurementReports.requestReport, { version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
    viewerGrantId, idempotencyKey: 'today_surface_report_1234567890', enrollmentStartAt: protocol.enrollmentStartAt,
    enrollmentEndAt: protocol.enrollmentEndAt, cutoff: Date.now() })
  if (request.status !== 'requested') throw new Error('Expected report request')
  await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: request.reportRunId })
  for (let batch = 0; batch < 16; batch++) {
    const run = (await f.t.run(ctx => ctx.db.get(request.reportRunId)))!
    if (run.status !== 'building' || reportControl(run).phase !== 'extracting') break
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: request.reportRunId })
  }
  const run = (await f.t.run(ctx => ctx.db.get(request.reportRunId)))!
  expect(reportControl(run).phase).toBe('computing')
  expect(run.codeVersion).toBe('learn-v2.report-code.c6.2.v9')
  const rows = await f.t.query(internal.learnV2MeasurementReports.readSourcePage, { reportRunId: request.reportRunId, after: 0 })
  const episodes = rows.map(row => row.snapshot).filter(row => row.kind === 'episode')
  expect(episodes).toHaveLength(2)
  for (const episode of episodes) expect(episode).toMatchObject({ assignment: { flow: 'v2_today', checkSurface: 'canvas', entryPoint: 'today' }, mixedFlow: false })
  const enrollment = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q =>
    q.eq('userId', userId).eq('fact.assignmentId', cold.assignmentId!)).first())
  expect(enrollment?.fact).toMatchObject({ kind: 'enrollment', snapshot: { flow: 'v2_today', checkSurface: 'canvas' } })
  expect(episodes.find(row => row.horizonDays === 7)).toMatchObject({ cold: { scorePercent: 100 }, delayed: { scorePercent: 100 } })
})

test('bound Today first-Independent commit persists its claim and first slot after Canvas cold scoring', async () => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  vi.stubGlobal('fetch', vi.fn(async () => modelReply(false)))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'bound_claim_cold_score_1234567890' })
  vi.setSystemTime(cold.closeAt + 1)
  const content = await f.t.run(ctx => ctx.db.get(f.contentId))
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  const delivery = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
    studySessionId: f.graph.studySessionId, idempotencyKey: 'bound_claim_teaching_1234567890' })
  expect(JSON.stringify(delivery)).toContain('TEACHING-CANARY-explanation')
  policy.scorer = f.baselineScorer
  vi.stubGlobal('fetch', vi.fn(async () => modelReply(true, 'accuracy')))
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
    expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'Separate ordinary application.', confidence: 3,
    idempotencyKey: 'bound_claim_independent_1234567890' }
  const result = await f.owner.action(api.learnV2Mastery.submitMasteryAttempt, request)
  expect(result).toMatchObject({ status: 'completed', state: 'independent', scorePercent: 100 })
  expect(await f.owner.action(api.learnV2Mastery.submitMasteryAttempt, request)).toEqual({ ...result, replayed: true })
  const attempts = await f.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
  expect(attempts).toHaveLength(2)
  const basis = attempts.find(row => row.kind === 'independent_application')!
  expect(basis).toMatchObject({ masteryStateAfter: 'independent' })
  const claims = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_kind_and_sequence', q =>
    q.eq('userId', userId).eq('fact.kind', 'independent_claim_v2')).take(8))
  expect(claims).toHaveLength(1)
  const day7 = (await f.opportunities()).find(row => row.horizonDays === 7)!
  expect(learnReportFactPayloadSchema.parse(claims[0]!.fact)).toEqual(claims[0]!.fact)
  expect(claims[0]!.fact).toMatchObject({ basisAttemptId: basis._id, firstIndependentAt: Date.now(),
    stratum: { flow: 'v2_today', checkSurface: 'canvas', entryPoint: 'today' },
    firstSlot: { kind: 'linked', firstCheckOpportunityId: day7._id, stratum: { flow: 'v2_today', checkSurface: 'canvas' } } })
  expect(day7).toMatchObject({ originalSlot: true, firstCheckClaim: { basisAttemptId: basis._id } })
  expect(await f.t.run(ctx => ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', userId)).take(1)))
    .toEqual([expect.objectContaining({ state: 'independent' })])
  expect(await f.t.run(ctx => ctx.db.get(f.contentId))).toEqual(content)
})

test('off-state parity uses a real Canvas-entered assignment through an ordinary Today lesson', async () => {
  policy.pointers = false
  const f = await fixture()
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, idempotencyKey: 'real_canvas_enrollment_1234567890' })).toMatchObject({ kind: 'prepared' })
  const cold = (await f.opportunities())[0]!
  expect(await f.t.run(ctx => ctx.db.get(cold.assignmentId!))).toMatchObject({ entryPoint: 'canvas', flow: 'v2_canvas' })
  const later = await anotherTodayLesson(f)
  const content = (await f.t.run(ctx => ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
    q.eq('userId', userId).eq('studySessionId', later)).unique()))!
  const envelope = { _id: content._id, studySessionId: later, studyPlanRevisionId: content.studyPlanRevisionId,
    blueprintRevisionId: content.blueprintRevisionId, objectiveId: content.objectiveId, revision: content.revision, status: 'published',
    blocks: [], claims: [], supports: [] }
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: later })).toEqual({ ...envelope,
    assessment: { kind: 'blocked', reasonCode: 'flow_mismatch', state: null }, delivered: null, work: null })
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  const own = await f.owner.query(api.learnV2Responses.getResponseState, { version: LEARN_V2_PUBLIC_API_VERSION,
    target: { assessmentOpportunityId: cold._id } })
  if (own.status !== 'available') throw new Error('Expected canonical own work')
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: later })).toEqual({ ...envelope,
    assessment: { kind: 'teach', reasonCode: 'instruction_not_delivered', state: null },
    delivered: { version: LEARN_V2_PUBLIC_API_VERSION, status: 'unavailable', reasonCodes: ['flow_mismatch'] }, work: own.work })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).not.toHaveProperty('checkPointers')
})

test('a frozen Today owner recovers a saved Canvas-native check only on Canvas with the flag off', async () => {
  policy.pointers = false
  const f = await fixture()
  await f.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(owner._id, { learnTodayCheckSurfaceVersion: LEARN_CHECK_SURFACE_VERSION })
  })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, idempotencyKey: 'native_pointer_enrollment_1234567890' })).toMatchObject({ kind: 'prepared' })
  const cold = await coldFor(f)
  const { attached, stage } = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  const emptyPointers = { status: 'available', reasonCode: null, checks: [], isDone: true, continueCursor: null }
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toEqual(emptyPointers)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ checkPointers: emptyPointers })

  vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'native_pointer_score_1234567890' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId, checkReference: cold.delayedCheckId }))
    .toMatchObject({ checkReceipt: { state: 'result_ready', reference: cold.delayedCheckId, submissionId: accepted.submissionId } })
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toEqual(emptyPointers)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ checkPointers: emptyPointers })
})

test('historical surface-binding labels remain readable through rollback without narrowing stored versions', async () => {
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  await f.t.run(async ctx => {
    const assignment = (await ctx.db.get(cold.assignmentId!))!
    if (!assignment.checkSurface || cold.contextPins.kind !== 'session' || !cold.contextPins.checkSurface) throw new Error('Expected surface binding')
    await ctx.db.patch(assignment._id, { checkSurface: { ...assignment.checkSurface, version: 'learn-v2.check-surface.v0' } })
    await ctx.db.patch(cold._id, { contextPins: { ...cold.contextPins, checkSurface: { ...cold.contextPins.checkSurface, version: 'learn-v2.check-surface.v0' } } })
  })
  policy.pointers = false
  expect(await f.read()).toEqual([expect.objectContaining({ reference: cold.delayedCheckId, state: 'ready' })])
  await attach(f, (await f.t.run(ctx => ctx.db.get(cold._id)))!)
})

test('an expired subscribed pointer continuation returns a typed restart', async () => {
  const f = await fixture()
  await f.start()
  for (let index = 1; index < 5; index++) {
    const next = await fixture({ test: f.t, fixtureKey: `restart-${index}` })
    await next.start()
  }
  const page = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(page.continueCursor).toBeTruthy()
  vi.setSystemTime(NOW + 3_600_001)
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: page.continueCursor! })).toEqual({
    status: 'restart_required', reasonCode: 'cursor_expired', checks: [], isDone: false, continueCursor: null,
  })
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ status: 'available', checks: expect.any(Array) })
})

test.each(['today', 'session_deep_link'] as const)('%s records its entry while the row delivers, seals, scores and reads on Canvas', async entryPoint => {
  const f = await fixture()
  expect(await f.read()).toEqual([])
  expect(await f.start(entryPoint)).toMatchObject({ status: 'assessment', deliveryGrant: null, assessment: { check: { state: 'ready' } } })
  const row = (await f.opportunities())[0]!
  const [pointer] = await f.read()
  expect(learnTodayCheckPointerSchema.parse(pointer)).toEqual(pointer)
  expect(pointer).toMatchObject({ reference: row.delayedCheckId, state: 'ready', destination: { kind: 'canvas',
    route: `/app/learn/void/${row.contextPins.kind === 'session' ? row.contextPins.canvas!.threadId : ''}?check=${encodeURIComponent(row.delayedCheckId)}` } })
  expect(await f.t.run(ctx => ctx.db.get(row.assignmentId!))).toMatchObject({ flow: 'v2_today', entryPoint, checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(4))).toEqual([])
  const { attached, canvas, stage } = await attach(f, row)
  expect((await f.read())[0]).toEqual(pointer)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  expect((await f.read())[0]).toEqual({ ...pointer, state: 'saved_scoring' })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)).toEqual(accepted)
  vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'pointer_score_1234567890' })
  expect((await f.read())[0]).toEqual({ ...pointer, state: 'result_ready' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toMatchObject({ status: 'feedback', savedResponse: { response: stage.response } })
  const todayReads = [await f.owner.query(api.learnV2Today.getToday, {}),
    await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.studySessionId })]
  for (const value of todayReads) expect(JSON.stringify(value)).not.toMatch(/Hypothetical|PRIVATE|A saved learner answer|criterionResults|declaredStimulus|scoringSpec|scorePercent|scored_pass|scored_fail|feedbackCodes|authoritativeAttemptId/)
  expect(canvas.responsePrompt).toMatch(/Hypothetical/)
  const saved = (await f.t.run(ctx => ctx.db.get(accepted.submissionId)))!
  expect(saved).toMatchObject({ flow: 'canvas' })
  const fact = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_submissionId', q => q.eq('userId', userId).eq('fact.submissionId', accepted.submissionId)).first())
  expect(fact?.fact).toMatchObject({ kind: 'response', submissionId: accepted.submissionId })
  const enrollment = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q => q.eq('userId', userId).eq('fact.assignmentId', row.assignmentId!)).first())
  expect(enrollment?.fact).toMatchObject({ kind: 'enrollment', snapshot: { flow: 'v2_today', entryPoint } })
})

test('a dedicated delayed check remains on Today after sealing and refresh', async () => {
  const f = await fixture()
  await f.start()
  const cold = (await f.opportunities())[0]!
  const opening = await attach(f, cold)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opening.stage)).kind).toBe('accepted')
  const day7 = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(day7.openAt + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  const ready = (await f.opportunities()).find(row => row._id === day7._id)!
  const pointer = (await f.read()).find(row => row.reference === day7.delayedCheckId)!
  expect(pointer).toMatchObject({ state: 'ready' })
  const check = await attach(f, ready)
  const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, check.stage)
  if (saved.kind !== 'accepted') throw new Error('Expected delayed seal')
  expect(await f.t.run(ctx => getLearnSession(ctx, check.stage.studySessionId))).toMatchObject({ status: 'completed' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: check.stage.threadId })).toMatchObject({ status: 'submitted', assessment: { bodyAvailability: 'available' } })
  expect(await f.owner.query(internal.learnV2Mastery.getMasterySubmissionScoringState, { version: LEARN_V2_PUBLIC_API_VERSION,
    submissionId: saved.submissionId, idempotencyKey: 'delayed_pointer_recovery_1234567890' })).toMatchObject({ status: 'scoring_pending' })
  expect((await f.read()).find(row => row.reference === pointer.reference)).toEqual({ ...pointer, state: 'saved_scoring' })
  expect(await f.read()).toEqual(await f.read())
  vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
  await f.owner.action(api.learnAdaptive.submitResponse, { threadId: check.stage.threadId, activityId: check.stage.activityId,
    submissionId: saved.submissionId, idempotencyKey: 'pointer_delayed_score_1234567890' })
  expect((await f.read()).find(row => row.reference === pointer.reference)).toEqual({ ...pointer, state: 'result_ready' })
})

test.each([1, 2])('saved scoring capacity after %s definitive failures agrees on Today and Canvas', async failures => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  const network = vi.fn(async () => new Response('Definitive synthetic failure', { status: 400 }))
  vi.stubGlobal('fetch', network)
  const score = () => f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'pointer_scoring_capacity_1234567890' })
  for (let attempt = 0; attempt < failures; attempt++) await score()
  const current = (await f.t.run(ctx => ctx.db.get(row._id)))!
  const job = (await f.t.run(ctx => ctx.db.get(current.scoringJobId!)))!
  expect(job).toMatchObject({ attempts: failures, status: 'queued' })
  expect(current.phase).toBe('retryable_failure')
  const expected = failures === 2 ? 'closed' : 'saved_scoring'
  expect(await f.read()).toEqual([expect.objectContaining({ reference: row.delayedCheckId, state: expected })])
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(canvas).toMatchObject({ status: expected === 'closed' ? 'blocked' : 'submitted', checkReceipt: {
    state: expected, submissionId: accepted.submissionId, body: { bodyAvailability: 'available' },
  } })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId,
    idempotencyKey: 'capacity_delivery_1234567890' })).toEqual({ admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' }, value: canvas })
  expect(JSON.stringify(canvas)).not.toMatch(/Hypothetical|PRIVATE|scorePercent|feedbackCodes/)
  expect(await f.t.run(ctx => ctx.db.get(job._id))).toEqual(job)
  expect(network).toHaveBeenCalledTimes(failures)
  if (failures === 2) {
    await score()
    expect(network).toHaveBeenCalledTimes(2)
    expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'invalid', reasonCode: 'scoring_attempt_limit' })
  } else {
    network.mockImplementation(async () => modelReply())
    await score()
    expect(network).toHaveBeenCalledTimes(2)
    expect(await f.read()).toEqual([expect.objectContaining({ state: 'result_ready' })])
  }
})

test('a final validated scoring execution awaiting commit remains recoverable after its lease expires', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  const network = vi.fn(async () => new Response('Definitive synthetic failure', { status: 400 }))
  vi.stubGlobal('fetch', network)
  const score = () => f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'validated_capacity_recovery_1234567890' })
  await score()
  const args = { tokenIdentifier: userId, submissionId: accepted.submissionId }
  const reservation = await f.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, args)
  if (reservation.kind !== 'acquired') throw new Error('Expected final dispatch reservation')
  const input = await f.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, args)
  const { service, prepared } = await prepareSavedLearnModelScoring(input, { dispatchedAt: NOW, dispatchOrdinal: 2,
    leaseIdentityHash: await privacyDigest(reservation.leaseToken) })
  const executionId = await f.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, { ...args, receiptJson: JSON.stringify(prepared.receipt) })
  expect(await f.t.run(ctx => ctx.db.get(input.job._id))).toMatchObject({ attempts: 2, status: 'running' })
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'saved_scoring' })])
  network.mockImplementation(async () => modelReply())
  const result = await service.dispatch(prepared)
  expect(await f.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, { tokenIdentifier: userId, executionId,
    resultJson: JSON.stringify(result) })).toBe(true)
  expect(await f.t.run(ctx => ctx.db.get(executionId))).toMatchObject({ outcome: 'validated' })
  vi.setSystemTime(NOW + ADAPTIVE_V2_PILOT_MANIFEST.limits.leaseMs + 1)
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'saved_scoring' })])
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .toMatchObject({ checkReceipt: { state: 'saved_scoring' } })
  expect(network).toHaveBeenCalledTimes(2)
  await score()
  expect(network).toHaveBeenCalledTimes(2)
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'result_ready' })])
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .toMatchObject({ checkReceipt: { state: 'result_ready' } })
})

const recoveryChanges = ['none', 'claim_loss', 'source_purge', 'claim_revoked', 'assignment_revoked', 'validity_revoked', 'response_excluded', 'retryable_failure',
  'reconciliation_required', 'invalid', 'cancelled', 'abandoned', 'missing_result', 'entitlement', 'pilot'] as const

test.each(([false, true] as const).flatMap(scored => recoveryChanges.map(change => ({ scored, change }))))(
  'saved recovery policy: scored=$scored change=$change', async ({ scored, change }) => {
    const f = await fixture()
    await f.start()
    const row = (await f.opportunities())[0]!
    const opened = await attach(f, row)
    const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
    if (accepted.kind !== 'accepted') throw new Error('Expected seal')
    if (scored) {
      vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
      await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
        submissionId: accepted.submissionId, idempotencyKey: 'recovery_matrix_score_1234567890' })
    }
    await f.t.run(async ctx => {
      if (change === 'source_purge') await ctx.db.patch(f.graph.sourceSnapshotId, { evidencePurgedAt: NOW })
      if (change === 'claim_loss' || change === 'claim_revoked') {
        if (row.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement pins')
        const itemId = row.assessmentPins.itemPins.itemId
        const claim = (await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', itemId)).first())!
        await ctx.db.patch(claim._id, change === 'claim_loss' ? { evidenceStatus: 'evidence_unavailable' } : { invalidatedAt: NOW })
      }
      if (change === 'assignment_revoked') await ctx.db.patch(row.assignmentId!, { invalidatedAt: NOW })
      if (change === 'validity_revoked') {
        const response = (await ctx.db.get(accepted.submissionId))!
        await ctx.db.patch(accepted.submissionId, { validitySnapshot: { ...response.validitySnapshot, status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['evidence_unavailable'] } })
      }
      if (change === 'response_excluded') await ctx.db.patch(accepted.submissionId, { currentEligibility: 'excluded' })
      if (['retryable_failure', 'reconciliation_required', 'invalid', 'cancelled', 'abandoned'].some(phase => phase === change)) {
        await ctx.db.patch(row._id, { phase: change as 'retryable_failure' | 'reconciliation_required' | 'invalid' | 'cancelled' | 'abandoned' })
      }
      if (change === 'missing_result') await ctx.db.patch(row._id, { phase: 'scored_pass', authoritativeAttemptId: undefined })
      if (change === 'entitlement') {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
        await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: NOW } })
      }
    })
    if (change === 'pilot') Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: false })
    const closed = ['claim_loss', 'source_purge', 'claim_revoked', 'assignment_revoked', 'validity_revoked', 'response_excluded', 'invalid', 'cancelled', 'abandoned', 'entitlement'].includes(change)
      || change === 'pilot' && !scored
    const expected = closed ? 'closed' : ['missing_result', 'reconciliation_required'].includes(change) || change === 'pilot'
      ? 'result_unconfirmed' : scored ? 'result_ready' : 'saved_scoring'
    const pointers = await f.read()
    expect(pointers).toEqual([expect.objectContaining({ reference: row.delayedCheckId, state: expected })])
    const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId })
    expect(learnCanvasCheckReceiptSchema.parse(canvas?.checkReceipt)).toEqual(canvas?.checkReceipt)
    expect(canvas).toMatchObject({ status: expected === 'closed' ? 'blocked' : expected === 'result_unconfirmed' ? 'reconciling'
      : expected === 'result_ready' ? 'feedback' : 'submitted', checkReceipt: {
      version: 'learn-v2.canvas-check-receipt.v1', reference: row.delayedCheckId, state: expected,
      assessmentPurpose: 'measurement_cold', submissionId: accepted.submissionId,
    }, responsePrompt: null, declaredStimulus: null, responseSpec: null, activity: { primitive: null, evidenceScope: { sourceRefs: [] } } })
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })).toEqual(canvas)
    if (change === 'entitlement') {
      await expect(f.owner.query(api.learnV2Responses.getResponseState, { version: LEARN_V2_PUBLIC_API_VERSION,
        target: { assessmentOpportunityId: row._id } })).rejects.toThrow('Learn access denied')
      expect(canvas!.checkReceipt!.body.bodyAvailability).toBe('unavailable')
    } else {
      const canonical = await f.owner.query(api.learnV2Responses.getResponseState, { version: LEARN_V2_PUBLIC_API_VERSION,
        target: { assessmentOpportunityId: row._id } })
      if (canonical.status !== 'available' || !canonical.work) throw new Error('Expected accepted response')
      expect(canonical.state).toBe('accepted')
      expect(canvas!.checkReceipt!.body).toEqual(canonical.work.body)
    }
    expect(JSON.stringify(pointers)).not.toMatch(/Hypothetical|PRIVATE|A saved learner answer|scorePercent|feedbackCodes|scored_pass|scored_fail/)
    expect(JSON.stringify(canvas)).not.toMatch(/Hypothetical|PRIVATE|criterionResults/)
    if (expected === 'result_ready') {
      const read = await f.owner.query(internal.learnV2Mastery.getMasterySubmissionScoringState, { version: LEARN_V2_PUBLIC_API_VERSION,
        submissionId: accepted.submissionId, idempotencyKey: 'matrix_result_read_1234567890' })
      if (read.status !== 'scored' || canvas?.checkReceipt?.state !== 'result_ready') throw new Error('Expected authoritative result')
      expect(canvas.checkReceipt.result).toEqual(read.result)
    } else expect(JSON.stringify(canvas)).not.toMatch(/scorePercent|feedbackCodes/)
    if (expected === 'closed' || expected === 'result_unconfirmed') expect(JSON.stringify(canvas)).not.toMatch(/scored_pass|scored_fail|authoritativeAttemptId/)
    if (expected === 'closed' || expected === 'result_unconfirmed') {
      expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId, idempotencyKey: 'receipt_delivery_matrix_1234567890' }))
        .toEqual({ admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' }, value: canvas })
    }
  })

test.each([false, true])('owned saved work keeps its addressed receipt after routing changes, scored=%s', async scored => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  if (scored) {
    vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
    await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
      submissionId: accepted.submissionId, idempotencyKey: 'routing_recovery_score_1234567890' })
  }
  await f.t.run(ctx => ctx.db.patch(opened.attached.threadId, { currentActivityId: undefined, revision: opened.canvas.thread.revision + 1 }))
  const expected = scored ? 'result_unconfirmed' : 'closed'
  const [pointer] = await f.read()
  expect(pointer).toMatchObject({ reference: row.delayedCheckId, state: expected })
  const route = new URL(pointer!.destination.route, 'https://example.test')
  expect(route.searchParams.get('check')).toBe(row.delayedCheckId)
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: pointer!.destination.threadId, checkReference: route.searchParams.get('check')! })
  expect(canvas?.checkReceipt).toMatchObject({ state: expected, submissionId: accepted.submissionId })
  expect(JSON.stringify(canvas)).not.toMatch(/Hypothetical|PRIVATE|scorePercent|feedbackCodes|scored_pass|scored_fail/)
})

test.each(([false, true] as const).flatMap(scored => (['deleted', 'deleting', 'foreign'] as const).map(change => ({ scored, change }))))(
  'saved work has no destination after thread $change, scored=$scored', async ({ scored, change }) => {
    const f = await fixture()
    await f.start()
    const row = (await f.opportunities())[0]!
    const opened = await attach(f, row)
    const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
    if (accepted.kind !== 'accepted') throw new Error('Expected seal')
    if (scored) {
      vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
      await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
        submissionId: accepted.submissionId, idempotencyKey: 'deleted_recovery_score_1234567890' })
    }
    await f.t.run(async ctx => {
      if (change === 'deleted') await ctx.db.delete(opened.attached.threadId)
      else await ctx.db.patch(opened.attached.threadId, change === 'deleting' ? { deletionStartedAt: NOW } : { userId: 'different-owner' })
    })
    expect(await f.read()).toEqual([])
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })).toBeNull()
  })

test('a check reference cannot address another owned Canvas', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  const other = await fixture({ test: f.t, fixtureKey: 'other-receipt' })
  await other.start()
  const next = await coldFor(other)
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: next.delayedCheckId })).toBeNull()
})

test.each(['invalid', 'cancelled', 'abandoned'] as const)('an unanswered %s check still has no row', async phase => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  await f.t.run(ctx => ctx.db.patch(row._id, { phase }))
  expect(await f.read()).toEqual([])
})

test('terminal discovery is recent while direct owned receipt recovery has no expiry', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'invalid' }))
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'closed' })])
  vi.setSystemTime(NOW + 91 * 86_400_000)
  expect(await f.read()).toEqual([])
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .toMatchObject({ checkReceipt: { state: 'closed' } })
  await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'submitted_sealed' }))
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'closed' })])
})

test.each([false, true])('historical saved Canvas labels remain discoverable beyond terminal recency, scored=%s', async scored => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  if (scored) {
    vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
    await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
      submissionId: accepted.submissionId, idempotencyKey: 'historical_recovery_score_1234567890' })
  }
  await f.t.run(async ctx => {
    const current = (await ctx.db.get(row._id))!
    if (current.contextPins.kind !== 'session' || !current.contextPins.canvas) throw new Error('Expected Canvas pins')
    await ctx.db.patch(row._id, { contextPins: { ...current.contextPins, canvas: { ...current.contextPins.canvas, planVersion: 'historical-plan' } } })
    const response = (await ctx.db.get(accepted.submissionId))!
    if (response.scopeKind !== 'v2' || response.contextPins.kind !== 'session' || !response.contextPins.canvas) throw new Error('Expected saved Canvas pins')
    await ctx.db.patch(accepted.submissionId, { contextPins: { ...response.contextPins, canvas: { ...response.contextPins.canvas, planVersion: 'historical-plan' } } })
  })
  vi.setSystemTime(NOW + 91 * 86_400_000)
  const expected = scored ? 'result_unconfirmed' : 'closed'
  expect(await f.read()).toEqual([expect.objectContaining({ reference: row.delayedCheckId, state: expected })])
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .toMatchObject({ checkReceipt: { state: expected } })
})

test('a lost scoring response keeps a readable unconfirmed receipt without redispatch', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (accepted.kind !== 'accepted') throw new Error('Expected seal')
  const network = vi.fn(async () => { throw new TypeError('lost provider receipt') })
  vi.stubGlobal('fetch', network)
  const request = { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
    submissionId: accepted.submissionId, idempotencyKey: 'recovery_lost_score_1234567890' }
  expect(await f.owner.action(api.learnAdaptive.submitResponse, request)).toMatchObject({ kind: 'blocked', code: 'reconciliation_required', retryable: false })
  expect(await f.owner.action(api.learnAdaptive.submitResponse, request)).toMatchObject({ kind: 'blocked', code: 'reconciliation_required', retryable: false })
  expect(network).toHaveBeenCalledTimes(1)
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'result_unconfirmed' })])
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId })
  expect(canvas?.checkReceipt).toMatchObject({ state: 'result_unconfirmed', submissionId: accepted.submissionId,
    body: { bodyAvailability: 'available', payload: { kind: 'text', text: opened.stage.response } } })
  expect(JSON.stringify(canvas)).not.toMatch(/Hypothetical|PRIVATE|scorePercent|feedbackCodes|scored_pass|scored_fail/)
})

test('saved receipt pointer discovery signals an incomplete page on resource exhaustion', async () => {
  const f = await fixture({ inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 64, options))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({
    status: 'unavailable', reasonCode: 'pointer_page_budget', isDone: false, checks: [],
  })
  await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .rejects.toThrow('Learn source validation budget exhausted')
}, 30_000)

test.each(['submitted_sealed', 'scoring_pending', 'retryable_failure', 'reconciliation_required', 'scored_pass', 'scored_fail', 'invalid', 'cancelled', 'abandoned'] as const)(
  'refresh projects only the safe %s state', async phase => {
    const f = await fixture()
    await f.start()
    const row = (await f.opportunities())[0]!
    const opened = await attach(f, row)
    const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
    if (saved.kind !== 'accepted') throw new Error('Expected seal')
    await f.t.run(ctx => ctx.db.patch(row._id, { phase }))
    const closed = ['invalid', 'cancelled', 'abandoned'].includes(phase)
    const expected = closed ? 'closed' : ['reconciliation_required', 'scored_pass', 'scored_fail'].includes(phase) ? 'result_unconfirmed' : 'saved_scoring'
    const pointers = await f.read()
    expect(pointers).toEqual([expect.objectContaining({ state: expected })])
    const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId })
    expect(canvas?.status ?? 'blocked').toBe(closed ? 'blocked' : expected === 'result_unconfirmed' ? 'reconciling' : phase === 'scoring_pending' ? 'scoring' : 'submitted')
    expect(await f.read()).toEqual(pointers)
    expect(JSON.stringify(pointers)).not.toMatch(/Hypothetical|PRIVATE|payload|score|feedback|submissionId|deliveryGrantId/)
  })

test('no Canvas means no check row or invented destination and an explicit non-admission', async () => {
  const f = await fixture({ canvas: false })
  expect(await f.read()).toEqual([])
  expect(await f.start()).toMatchObject({ status: 'in_progress' })
  expect(await f.read()).toEqual([])
  expect((await f.opportunities()).filter(row => row.purpose.kind.startsWith('measurement_'))).toEqual([])
  const assignment = await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').first())
  expect(assignment).toMatchObject({ status: 'not_admitted', flow: 'v2_today', entryPoint: 'today', exclusionReasons: ['canvas_not_admitted', 'not_admitted'] })
  expect((await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(4))).filter(row => ['cold_measurement', 'delayed_measurement'].includes(row.purpose))).toEqual([])
})

test('Today grants and reads cannot change flow; canonical acceptance and scoring retain adaptive gates', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id }
  expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { ...reference, expectedRevision: row.revision,
    idempotencyKey: 'pointer_launder_grant_1234567890' })).toMatchObject({ reasonCodes: ['flow_mismatch'] })
  const opened = await attach(f, row)
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({ reasonCodes: ['flow_mismatch'] })
  const setEntitlement = async (enabled: boolean) => f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled, updatedAt: NOW } })
  })
  await setEntitlement(false)
  await expect(f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: 'pointer_launder_accept_1234567890', response: { target: { assessmentOpportunityId: row._id }, expectedRevision: 2,
      payload: { kind: 'text', text: opened.stage.response }, confidence: 3 } } })).rejects.toThrow('Learn access denied')
  await setEntitlement(true)
  const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (saved.kind !== 'accepted') throw new Error('Expected seal')
  await setEntitlement(false)
  await expect(f.owner.action(api.learnV2Mastery.scoreMasterySubmission, { version: LEARN_V2_PUBLIC_API_VERSION,
    submissionId: saved.submissionId, idempotencyKey: 'pointer_launder_score_1234567890' })).rejects.toThrow('Learn access denied')
})

test.each(['entitlement', 'pilot', 'thread', 'void'] as const)('refresh never invents a destination after %s revocation', async revoked => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  expect(await f.read()).toHaveLength(1)
  await f.t.run(async ctx => {
    if (revoked === 'entitlement') {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
      await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: NOW } })
    }
    if (revoked === 'thread' && row.contextPins.kind === 'session') await ctx.db.patch(row.contextPins.canvas!.threadId, { deletionStartedAt: NOW })
    if (revoked === 'void') await ctx.db.delete(f.graph.learningVoidId)
  })
  if (revoked === 'pilot') Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: false })
  expect(await f.read()).toEqual([])
})

test.each(([false, true] as const).flatMap(opened =>
  (['source_purge', 'source_rights', 'document_access', 'claim_loss', 'support_loss', 'excerpt_loss'] as const).map(loss => ({ opened, loss }))))(
  '$loss removes an unplayable ready pointer, already opened=$opened', async ({ opened, loss }) => {
  const f = await fixture({ inventory: { claims: 3, supports: 1, sources: 2, backingDocuments: true } })
  await f.start()
  const row = (await f.opportunities())[0]!
  if (opened) await attach(f, row)
  const pointers = await f.read()
  expect(pointers).toEqual([expect.objectContaining({ state: 'ready' })])
  await f.t.run(async ctx => {
    if (loss === 'source_purge') await ctx.db.patch(f.graph.sourceSnapshotId, { evidencePurgedAt: NOW })
    if (loss === 'source_rights') await ctx.db.patch(f.graph.sourceSnapshotId, { rightsStatus: 'prohibited' })
    if (loss === 'document_access') {
      const identity = (await ctx.db.get(f.graph.sourceIdentityId))!
      const document = (await ctx.db.get(identity.folderDocumentId!))!
      await ctx.db.patch(document.folderId, { userId: 'foreign-owner' })
    }
    if (loss === 'excerpt_loss') await ctx.db.patch(f.graph.sourceExcerptId, { excerpt: undefined })
    if (row.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement pins')
    const itemId = row.assessmentPins.itemPins.itemId
    if (loss === 'claim_loss') {
      const claim = (await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', itemId)).first())!
      await ctx.db.patch(claim._id, { evidenceStatus: 'evidence_unavailable' })
    }
    if (loss === 'support_loss') {
      const support = (await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_itemId', q => q.eq('userId', userId).eq('itemId', itemId)).first())!
      await ctx.db.patch(support._id, { evidenceStatus: 'evidence_unavailable' })
    }
  })
  expect(await f.read()).toEqual([])
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ status: 'available', checks: [] })
  const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: session.revision, idempotencyKey: 'revoked_pointer_attach_1234567890' })).toMatchObject({ kind: 'not_admitted' })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(3))).toHaveLength(opened ? 1 : 0)
  expect((await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: pointers[0]!.destination.threadId }))?.responsePrompt ?? null).toBeNull()
})

test('pointer readers signal an exhausted shared read budget', async () => {
  const f = await fixture()
  await f.start()
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 1, options))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({
    status: 'unavailable', reasonCode: 'pointer_page_budget', isDone: false,
  })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'blocked', reason: 'today_candidate_limit' })
})

test('ready-pointer validation signals an incomplete page when its authority check runs out of budget', async () => {
  const f = await fixture({ inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await f.start()
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 64, options))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({
    status: 'unavailable', reasonCode: 'pointer_page_budget', isDone: false, checks: [],
  })
})

test('Today defers pointer discovery before its remaining budget is insufficient', async () => {
  const f = await fixture()
  await f.start()
  const original = privacyContext.createResponsePrivacyReadContext
  const budget = vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 80, options))
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId, checkPointers: {
    status: 'unavailable', reasonCode: 'pointer_page_budget', checks: [], isDone: false, continueCursor: null,
  } })
  budget.mockRestore()
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ status: 'available', checks: [expect.objectContaining({ state: 'ready' })] })
})

test('the amendment off keeps the dev Today grant contract and adds no projection field', async () => {
  policy.pointers = false
  const f = await fixture()
  expect(await f.owner.query(api.learnV2Today.getToday, {})).not.toHaveProperty('checkPointers')
  expect(await f.start()).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  const assignment = await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').first())
  expect(assignment).toMatchObject({ flow: 'v2_today', entryPoint: 'today' })
})

test('pointer reads and Canvas attachment fit the shared 64-row inventory bound with native limits', async () => {
  const f = await fixture({ inventory: { claims: 32, supports: 2, sources: 64 } })
  await f.start()
  expect(await f.read()).toEqual([expect.objectContaining({ state: 'ready' })])
  await attach(f, (await f.opportunities())[0]!)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toEqual('checkPointers' in today ? today.checkPointers : null)
})

test('a playable six-form family fits the ready-pointer reservation with native limits', async () => {
  const f = await fixture({ reserveCount: 3, inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await f.start()
  const original = privacyContext.createResponsePrivacyReadContext
  const budget = vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 896, options))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION })).toMatchObject({ status: 'available', checks: [expect.objectContaining({ state: 'ready', timing: 'this_session' })] })
  budget.mockRestore()
  await attach(f, (await f.opportunities())[0]!)
}, 20_000)

test('bounded discovery pages retain an older check after more than 32 later records', async () => {
  const f = await fixture()
  await f.start()
  await f.t.run(async ctx => {
    const row = (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_phase', q => q.eq('userId', userId).eq('phase', 'ready')).first())!
    const { _id, _creationTime, ...fields } = row
    for (let index = 0; index < 32; index++) await ctx.db.insert('learnAssessmentOpportunities', { ...fields, delayedCheckId: `overflow-${index}` })
  })
  const first = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(first).toMatchObject({ status: 'available', isDone: false })
  let page = first
  let pages = 1
  const checks = [...first.checks]
  while (!page.isDone) {
    const cursor = page.continueCursor!
    page = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor })
    expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor })).toEqual(page)
    checks.push(...page.checks)
    expect(++pages).toBeLessThan(40)
  }
  expect(pages).toBeGreaterThan(1)
  expect(checks).toEqual([expect.objectContaining({ state: 'ready' })])
})

test('an ungranted expired check has no pointer to a blocked Canvas or a new grant', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  vi.setSystemTime(row.closeAt)
  expect(await f.read()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(4))).toEqual([])
})

test('measurement read caches revalidate authority after writes', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  await f.owner.mutation(async raw => {
    const ctx = measurementReadContext(raw, userId)
    const read = () => readCanvasCheckPointerForOwner(ctx, userId, row)
    expect(await read()).toMatchObject({ state: 'ready' })
    await ctx.db.patch(f.graph.sourceSnapshotId, { evidencePurgedAt: NOW })
    expect(await read()).toBeNull()
    await ctx.db.patch(f.graph.sourceSnapshotId, { evidencePurgedAt: undefined })
    expect(await read()).toMatchObject({ state: 'ready' })
    if (row.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement pins')
    const itemId = row.assessmentPins.itemPins.itemId
    const claim = (await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', itemId)).first())!
    await ctx.db.patch(claim._id, { evidenceStatus: 'evidence_unavailable' })
    expect(await read()).toBeNull()
    await ctx.db.patch(claim._id, { evidenceStatus: 'available' })
    expect(await read()).toMatchObject({ state: 'ready' })
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: NOW } })
    expect(await read()).toBeNull()
  })
})

test('measurement caches recheck indexed exposure and replaced or deleted evidence', async () => {
  const f = await fixture()
  await f.start()
  const row = await coldFor(f)
  if (row.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement pins')
  const caseId = row.assessmentPins.itemPins.caseId
  await f.owner.mutation(async raw => {
    const ctx = measurementReadContext(raw, userId)
    const read = () => readCanvasCheckPointerForOwner(ctx, userId, row)
    expect(await read()).toMatchObject({ state: 'ready' })
    const digest = await privacyDigest(['prior-practice', row._id])
    const exposureId = await ctx.db.insert('learnAssessmentExposures', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: NOW,
      learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, caseId,
      purpose: 'practice', status: 'known', projectionDigest: digest, deliveryReceiptHash: digest, serverTime: NOW,
      policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION, provenanceVersion: 'learn-v2.practice.v1' })
    expect(await read()).toBeNull()
    await ctx.db.delete('learnAssessmentExposures', exposureId)
    expect(await read()).toMatchObject({ state: 'ready' })
    const source = (await ctx.db.get(f.graph.sourceSnapshotId))!
    const { _id: _sourceId, _creationTime: _sourceTime, ...fields } = source
    await ctx.db.replace('learnSourceSnapshots', source._id, { ...fields, rightsStatus: 'prohibited' })
    expect(await read()).toBeNull()
    await ctx.db.replace(source._id, fields)
    expect(await read()).toMatchObject({ state: 'ready' })
    await ctx.db.delete(f.graph.sourceExcerptId)
    expect(await read()).toBeNull()
  })
})

test('saved-work read caches invalidate after body and source revocation', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (saved.kind !== 'accepted') throw new Error('Expected seal')
  await f.owner.mutation(async raw => {
    const ctx = measurementReadContext(raw, userId)
    const read = async () => readCanvasCheckPointerForOwner(ctx, userId, (await ctx.db.get(row._id))!)
    expect(await read()).toMatchObject({ state: 'saved_scoring' })
    await ctx.db.patch(f.graph.sourceSnapshotId, { evidencePurgedAt: NOW })
    expect(await read()).toMatchObject({ state: 'closed' })
    await ctx.db.patch(f.graph.sourceSnapshotId, { evidencePurgedAt: undefined })
    expect(await read()).toMatchObject({ state: 'saved_scoring' })
    await ctx.db.patch(saved.submissionId, { bodyAvailability: 'purged', bodyPurgedAt: NOW })
    expect(await read()).toMatchObject({ state: 'closed' })
  })
})

test.each(['saved_scoring', 'result_ready'] as const)('$state recovers under completed-work bounds after publication limits tighten', async state => {
  const limits = policy
  const f = await fixture({ inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (saved.kind !== 'accepted') throw new Error('Expected seal')
  if (state === 'result_ready') {
    vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
    await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
      submissionId: saved.submissionId, idempotencyKey: 'historical_pointer_score_1234567890' })
  }
  const before = await f.t.run(ctx => ctx.db.get(saved.submissionId))
  limits.evidenceRows = 1
  expect(await f.read()).toEqual([expect.objectContaining({ state })])
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId })).toMatchObject({
    status: state === 'result_ready' ? 'feedback' : 'submitted', savedResponse: { response: opened.stage.response },
  })
  expect(await f.t.run(ctx => ctx.db.get(saved.submissionId))).toEqual(before)
}, 30_000)

test.each([false, true])('anonymous Canvas reads retain the existing denial shape, capability=%s', async enabled => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected Canvas pins')
  policy.pointers = enabled
  await expect(f.t.query(api.learnAdaptiveCanvas.getCanvas, { threadId: row.contextPins.canvas.threadId }))
    .rejects.toThrow('Adaptive Learn access denied')
  await expect(f.t.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: row.contextPins.canvas.threadId,
    idempotencyKey: 'anonymous_canvas_delivery_1234567890' })).rejects.toThrow('Adaptive Learn access denied')
})

test('responses off dominates the new capability and preserves the original Today projection', async () => {
  const f = await fixture()
  policy.responses = false
  policy.pointers = false
  const original = await f.owner.query(api.learnV2Today.getToday, {})
  policy.pointers = true
  expect(JSON.stringify(await f.owner.query(api.learnV2Today.getToday, {}))).toBe(JSON.stringify(original))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toEqual({ status: 'disabled', reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null })
})

describe.sequential.each([6, 12])('%s maximum-sized families return bounded pointer pages without exhausting Today', count => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  const expectedReferences: string[] = []
  const references: string[] = []
  let cursor: string | undefined
  let pages = 0
  let completed = false
  const environment = maximumPointerEnvironment(`families-${count}`, () => { families.length = 0 })
  for (let index = 0; index < count; index++) beforeAll(async () => {
    const startedAt = vi.getRealSystemTime()
    const f = await fixture({ test: families[0]?.t, fixtureKey: `volume-${index}`, inventory: { claims: 32, supports: 2, sources: 64 } })
    await f.start()
    families.push(f)
    environment.preparationMilliseconds.push(vi.getRealSystemTime() - startedAt)
  }, 30_000)
  beforeAll(async () => {
    const f = families[0]!
    await f.t.mutation(due, { userId, through: NOW })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const rows = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(count * 3 + 1))
    expect(rows).toHaveLength(count * 3)
    expectedReferences.push(...rows.filter(row => row.purpose.kind === 'measurement_cold').map(row => row.delayedCheckId))
    expect(expectedReferences).toHaveLength(count)
    environment.capture()
  }, 30_000)

  test('bounds the first Today page without exhausting reads', async () => {
    const f = families[0]!
    const pageStartedAt = vi.getRealSystemTime()
    const result = await f.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }), metrics: await ctx.meta.getTransactionMetrics() }))
    const today = result.today
    console.info('today-first-page-measurement', JSON.stringify({ fixture: `families-${count}`, milliseconds: vi.getRealSystemTime() - pageStartedAt,
      queries: result.metrics.databaseQueries.used, documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used }))
    expect('checkPointers' in today && today.checkPointers.status).toBe('available')
    expect('checkPointers' in today && today.checkPointers.checks).toHaveLength(4)
    expect(result.metrics.databaseQueries.used).toBeLessThanOrEqual(1950)
    expect(result.metrics.documentsRead.used).toBeLessThanOrEqual(3250)
    expect(result.metrics.bytesRead.used).toBeLessThanOrEqual(2_700_000)
  }, 30_000)

  for (let pageIndex = 0; pageIndex < Math.ceil(count / 4); pageIndex++) test(`returns bounded page ${pageIndex + 1}`, async () => {
    const f = families[0]!
    expect(pages).toBe(pageIndex)
    expect(completed).toBe(false)
    const page = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor, pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION })
    expect(page.status).toBe('available')
    expect(page.checks.length).toBeLessThanOrEqual(4)
    references.push(...page.checks.map(check => check.reference))
    pages++
    cursor = page.continueCursor ?? undefined
    completed = page.isDone
    if (!completed) {
      expect(cursor).toBeTruthy()
      expect(pages).toBeLessThan(count * 3)
    }
  }, 30_000)

  test('reaches every check through bounded continuation pages', () => {
    expect(completed).toBe(true)
    expect(pages).toBe(Math.ceil(count / 4))
    expect(references).toHaveLength(count)
    expect(new Set(references).size).toBe(count)
    expect(references.sort()).toEqual([...expectedReferences].sort())
  })
})

test('overflow continues across saved, ready and both scored phases without exposing their phases', async () => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  const references: string[] = []
  for (const [index, state] of ['ready', 'scored_pass', 'invalid', 'result_unconfirmed', 'scored_fail', 'ready', 'cancelled'].entries()) {
    const f = await fixture({ test: families[0]?.t, fixtureKey: `overflow-state-${index}` })
    await f.start()
    const row = await coldFor(f)
    references.push(row.delayedCheckId)
    if (state !== 'ready') {
      const opened = await attach(f, row)
      const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
      if (saved.kind !== 'accepted') throw new Error('Expected seal')
      if (state === 'result_unconfirmed') await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'reconciliation_required' }))
      if (state === 'invalid' || state === 'cancelled') await f.t.run(ctx => ctx.db.patch(row._id, { phase: state }))
      if (state.startsWith('scored_')) {
        vi.stubGlobal('fetch', vi.fn(async () => modelReply(state === 'scored_pass')))
        await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
          submissionId: saved.submissionId, idempotencyKey: 'overflow_pointer_score_1234567890' })
        expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: state })
      }
    }
    families.push(f)
  }
  const f = families[0]!
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  if (!('checkPointers' in today)) throw new Error('Expected pointer projection')
  expect(today.checkPointers).toMatchObject({ status: 'available', isDone: false, checks: expect.any(Array) })
  expect(today.checkPointers.checks).toHaveLength(4)
  expect(today.checkPointers.continueCursor).toBeTruthy()
  vi.setSystemTime(NOW + 1_000)
  const next = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: today.checkPointers.continueCursor! })
  expect(next).toMatchObject({ status: 'available', isDone: true, continueCursor: null })
  expect(next.checks).toHaveLength(3)
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: today.checkPointers.continueCursor! })).toEqual(next)
  expect([...today.checkPointers.checks, ...next.checks].map(pointer => pointer.reference).sort()).toEqual(references.sort())
  expect(JSON.stringify([today.checkPointers, next])).not.toMatch(/scored_pass|scored_fail|criterionResults|scorePercent|feedbackCodes/)
})

test('saved pointer pages drop retiring checks from discovery and from an existing queue', async () => {
  const f = await fixture({ fixtureKey: 'ordinary-saved-99' })
  await f.start()
  const savedCheck = await coldFor(f)
  const opened = await attach(f, savedCheck)
  const receipt = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (receipt.kind !== 'accepted') throw new Error('Expected a saved response')
  const readyReferences = []
  for (let i = 0; i < 8; i++) {
    const current = await fixture({ test: f.t, fixtureKey: `retiring-pointer-ordinary-${i}` })
    await current.start()
    readyReferences.push((await coldFor(current)).delayedCheckId)
  }

  const pilotId = (await f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'retiring-pointer-pilot' }))!
  await f.t.run(ctx => ctx.db.patch(savedCheck._id, { phase: 'cancelled' }))
  const savedCopies = (references: string[], pilotScoped?: true) => f.t.run(async ctx => {
    const { _id: _checkId, _creationTime: _checkTime, ...check } = (await ctx.db.get(savedCheck._id))!
    const { _id: _responseId, _creationTime: _responseTime, ...response } = (await ctx.db.get(receipt.submissionId))!
    if (!('assessmentOpportunityId' in response)) throw new Error('Expected Canvas assessment response')
    for (const reference of references) {
      const assessmentOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...check, learningVoidId: pilotId, delayedCheckId: reference, pilotScoped })
      const submissionId = await ctx.db.insert('learnResponses', { ...response, learningVoidId: pilotId, assessmentOpportunityId, acceptedAt: response.acceptedAt + 1, pilotScoped })
      await ctx.db.patch(assessmentOpportunityId, { submissionId })
    }
  })
  await savedCopies(['saved-pilot-legacy'])
  await savedCopies(['saved-pilot-indexed'], true)
  const queue = async (cursor: string | null) => {
    if (!cursor) throw new Error('Expected pointer continuation')
    return JSON.parse((await openOwnerCursor('today-checks-v3', userId, cursor))!).pending
  }
  const first = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(first.checks).toHaveLength(4)
  expect(await queue(first.continueCursor)).toEqual(expect.arrayContaining(['saved-pilot-legacy', 'saved-pilot-indexed', savedCheck.delayedCheckId]))

  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId })
  const resumed = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: first.continueCursor! })
  expect(resumed.checks).toHaveLength(4)
  expect(await queue(resumed.continueCursor)).toEqual([savedCheck.delayedCheckId])

  await savedCopies(Array.from({ length: 32 }, (_, i) => `saved-pilot-indexed-${i}`), true)
  const fresh = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(fresh.checks).toEqual(first.checks)
  expect(await queue(fresh.continueCursor)).toEqual([savedCheck.delayedCheckId])
  const last = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: resumed.continueCursor! })
  expect(last).toMatchObject({ isDone: true, continueCursor: null, checks: [expect.objectContaining({ reference: savedCheck.delayedCheckId })] })
  expect([...first.checks, ...resumed.checks].map(row => row.reference).sort()).toEqual(readyReferences.sort())
})

test('late legacy pointer exhaustion keeps the verified check and resumes unfinished discovery', async () => {
  const f = await fixture({ fixtureKey: 'retiring-pointer-budget-201' })
  await f.start()
  const ready = await coldFor(f)
  const later = await fixture({ test: f.t, fixtureKey: 'retiring-pointer-budget-202' })
  await later.start()
  const sealed = await coldFor(later)
  const opened = await attach(later, sealed)
  expect(await later.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).toMatchObject({ kind: 'accepted' })

  const pilotId = (await f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'retiring-pointer-budget' }))!
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...row } = (await ctx.db.get(sealed._id))!
    expect(row.phase).toBe('submitted_sealed')
    for (let i = 0; i < 129; i++) await ctx.db.insert('learnAssessmentOpportunities', {
      ...row, learningVoidId: pilotId, pilotScoped: undefined, delayedCheckId: `legacy-retiring-${i}`, closeAt: row.closeAt + i + 1,
    })
  })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId })
  const first = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(first).toMatchObject({ status: 'available', reasonCode: 'pointer_page_budget', isDone: false,
    continueCursor: expect.any(String), checks: [expect.objectContaining({ reference: ready.delayedCheckId })] })
  const continuation = JSON.parse((await openOwnerCursor('today-checks-v3', userId, first.continueCursor!))!)
  expect(continuation).toMatchObject({ position: null, mainDone: false, legacyScan: { cursor: null, shown: [ready.delayedCheckId] } })

  const references = first.checks.map(row => row.reference)
  const cursors = new Set<string>()
  let current = first
  while (!current.isDone) {
    const cursor = current.continueCursor!
    expect(cursor).toBeTruthy()
    expect(cursors.has(cursor)).toBe(false)
    cursors.add(cursor)
    expect(cursors.size).toBeLessThan(12)
    current = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor })
    expect(current.status).toBe('available')
    references.push(...current.checks.map(row => row.reference))
  }
  expect(cursors.size).toBeGreaterThan(4)
  expect(references).toEqual([ready.delayedCheckId, sealed.delayedCheckId])
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
    q.eq('userId', userId).eq('learningVoidId', pilotId)).take(130))).toHaveLength(129)
  await f.t.run(async ctx => {
    const marker = (await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', pilotId)).unique())!
    await ctx.db.patch(marker._id, { retirement: undefined })
  })
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: first.continueCursor! }))
    .toMatchObject({ status: 'restart_required', reasonCode: 'cursor_scope_retired', checks: [] })
})

test('Today rejects foreign and altered cursors and retains a deleted sort boundary during legacy fallback', async () => {
  const f = await fixture({ fixtureKey: 'retiring-pointer-boundary-290' })
  const ready = []
  for (let i = 0; i < 7; i++) {
    const current = i === 0 ? f : await fixture({ test: f.t, fixtureKey: `retiring-pointer-boundary-${290 + i}` })
    await current.start()
    ready.push(await coldFor(current))
  }
  const later = await fixture({ test: f.t, fixtureKey: 'retiring-pointer-boundary-299' })
  await later.start()
  const sealed = await coldFor(later)
  const opened = await attach(later, sealed)
  expect(await later.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).toMatchObject({ kind: 'accepted' })

  const first = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(first.checks).toHaveLength(4)
  const cursor = first.continueCursor!
  const payload = JSON.parse((await openOwnerCursor('today-checks-v3', userId, cursor))!)
  const issuerBoundary = payload.position
  expect(cursor).not.toContain(issuerBoundary.delayedCheckId)
  const otherId = 'https://today.example|other-cursor-owner'
  const other = f.t.withIdentity({ tokenIdentifier: otherId, subject: 'other-cursor-owner' })
  await other.mutation(api.users.upsertUser, {})
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherId, enabled: true })
  expect(await other.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ status: 'available', isDone: true })
  expect(await other.query(api.learnV2Today.getCheckPointers, { cursor })).toMatchObject({ status: 'restart_required', reasonCode: 'cursor_invalid', checks: [] })
  const index = cursor.indexOf(':') + 2
  const changed = `${cursor.slice(0, index)}${cursor[index] === 'a' ? 'b' : 'a'}${cursor.slice(index + 1)}`
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: changed })).toMatchObject({ status: 'restart_required', reasonCode: 'cursor_invalid', checks: [] })

  const pilotId = (await f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'retiring-pointer-deleted-boundary' }))!
  await f.t.run(async ctx => {
    const boundary = (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q =>
      q.eq('userId', userId).eq('delayedCheckId', issuerBoundary.delayedCheckId)).unique())!
    await ctx.db.delete(boundary._id)
    const { _id, _creationTime, ...row } = (await ctx.db.get(sealed._id))!
    for (let i = 0; i < 129; i++) await ctx.db.insert('learnAssessmentOpportunities', {
      ...row, learningVoidId: pilotId, pilotScoped: undefined, delayedCheckId: `legacy-deleted-boundary-${i}`, closeAt: issuerBoundary.closeAt - i - 1,
    })
  })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId })
  let next = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor })
  expect(next).toMatchObject({ status: 'available', reasonCode: 'pointer_page_budget', isDone: false })
  expect(JSON.parse((await openOwnerCursor('today-checks-v3', userId, next.continueCursor!))!).position).toEqual(issuerBoundary)
  const references = [...first.checks, ...next.checks].map(check => check.reference)
  for (let page = 0; !next.isDone && page < 12; page++) {
    next = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: next.continueCursor! })
    expect(next.status).toBe('available')
    references.push(...next.checks.map(check => check.reference))
  }
  expect(next.isDone).toBe(true)
  expect(references.sort()).toEqual([...ready, sealed].map(row => row.delayedCheckId).sort())
})

test('expired unanswered candidates do not displace the first-page check before cleanup runs', async () => {
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities())[0]!
  await f.t.run(async ctx => {
    const { _id: _id, _creationTime: _creationTime, ...fields } = row
    const assignment = (await ctx.db.get(row.assignmentId!))!
    const { _id: _assignmentId, _creationTime: _assignmentTime, ...assignmentFields } = assignment
    for (let index = 0; index < 24; index++) {
      const assignmentId = await ctx.db.insert('learnMeasurementAssignments', { ...assignmentFields, assignmentKey: `expired-assignment-${index}` })
      await ctx.db.insert('learnAssessmentOpportunities', { ...fields, assignmentId,
        purpose: { kind: 'measurement_cold', assignmentId, protocolVersion: syntheticDeliveryProtocol().version },
        delayedCheckId: `expired-${index}`, closeAt: NOW - 1 })
    }
  })
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  expect('checkPointers' in today && today.checkPointers).toEqual({ status: 'available', reasonCode: null,
    checks: [expect.objectContaining({ reference: row.delayedCheckId, state: 'ready' })], isDone: true, continueCursor: null })
})

test.each([1, 2, 4])('%s maximum checks appear together on the first Today page', async count => {
  const wallStartedAt = vi.getRealSystemTime()
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  for (let index = 0; index < count; index++) {
    const f = await fixture({ test: families[0]?.t, fixtureKey: `first-${index}`, reserveCount: 3,
      inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
    if (index === count - 1) {
      const result = await f.owner.mutation(async ctx => ({ response: await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
        idempotencyKey: 'today_pointer_start_today', entryPoint: 'today' }), metrics: await ctx.meta.getTransactionMetrics() }))
      console.info('today-preparation-read-measurement', JSON.stringify({ queries: result.metrics.databaseQueries.used,
        documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used }))
      if (count === 4) {
        expect(result.metrics.databaseQueries.used).toBeLessThanOrEqual(1250)
        expect(result.metrics.documentsRead.used).toBeLessThanOrEqual(2300)
        expect(result.metrics.bytesRead.used).toBeLessThanOrEqual(2_100_000)
      }
    } else await f.start()
    families.push(f)
  }
  const f = families[0]!
  await f.t.mutation(due, { userId, through: NOW })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(count * 3 + 1))).toHaveLength(count * 3)
  const legacy = await f.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  const pageStartedAt = vi.getRealSystemTime()
  const result = await f.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }), metrics: await ctx.meta.getTransactionMetrics() }))
  console.info('today-first-page-measurement', JSON.stringify({ fixture: `ready-${count}`, milliseconds: vi.getRealSystemTime() - pageStartedAt,
    queries: result.metrics.databaseQueries.used, documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used }))
  console.info('today-pointer-read-budget', JSON.stringify({ checks: count, queries: result.metrics.databaseQueries.used,
    documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used, extraQueries: result.metrics.databaseQueries.used - legacy.metrics.databaseQueries.used }))
  expect('checkPointers' in result.today && result.today.checkPointers).toMatchObject({ status: 'available', isDone: true, continueCursor: null })
  expect('checkPointers' in result.today && result.today.checkPointers.checks).toHaveLength(count)
  expect('checkPointers' in result.today && result.today.checkPointers.checks.every(pointer => pointer.version === LEARN_TODAY_CHECK_POINTER_VERSION && pointer.topic && pointer.timing === 'this_session')).toBe(true)
  expect(result.metrics.databaseQueries.used).toBe(legacy.metrics.databaseQueries.used)
  expect(result.metrics.databaseQueries.used).toBeLessThanOrEqual(2850)
  expect(result.metrics.documentsRead.used).toBeLessThanOrEqual(4900)
  expect(result.metrics.bytesRead.used).toBeLessThanOrEqual(4_250_000)
  console.info('today-fixture-wall-measurement', JSON.stringify({ fixture: `ready-${count}`, milliseconds: vi.getRealSystemTime() - wallStartedAt }))
}, 60_000)

test('four maximum mixed-state checks appear on the first Today page', async () => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  for (const [index, state] of (['ready', 'saved_scoring', 'result_unconfirmed', 'result_ready'] as const).entries()) {
    const f = await fixture({ test: families[0]?.t, fixtureKey: `mixed-${index}`, reserveCount: 3,
      inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
    await f.start()
    if (state !== 'ready') {
      const row = await coldFor(f)
      const opened = await attach(f, row)
      const saved = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
      if (saved.kind !== 'accepted') throw new Error('Expected seal')
      if (state === 'result_unconfirmed') await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'reconciliation_required' }))
      if (state === 'result_ready') {
        vi.stubGlobal('fetch', vi.fn(async () => modelReply()))
        await f.owner.action(api.learnAdaptive.submitResponse, { threadId: opened.attached.threadId, activityId: opened.attached.activityId,
          submissionId: saved.submissionId, idempotencyKey: 'mixed_pointer_score_1234567890' })
      }
    }
    families.push(f)
  }
  const f = families[0]!
  await f.t.mutation(due, { userId, through: NOW })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  const result = await f.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }), metrics: await ctx.meta.getTransactionMetrics() }))
  console.info('today-pointer-read-budget', JSON.stringify({ checks: 'mixed-4', queries: result.metrics.databaseQueries.used,
    documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used }))
  expect('checkPointers' in result.today && result.today.checkPointers).toMatchObject({ status: 'available', isDone: true, continueCursor: null })
  expect('checkPointers' in result.today && result.today.checkPointers.checks.map(pointer => pointer.state).sort()).toEqual(['ready', 'saved_scoring', 'result_unconfirmed', 'result_ready'].sort())
  expect(result.metrics.databaseQueries.used).toBeLessThan(3072)
}, 120_000)

test('historical Canvas version batches continue without dropping saved checks', async () => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  const references: string[] = []
  for (let index = 0; index < 6; index++) {
    const f = await fixture({ test: families[0]?.t, fixtureKey: `version-batch-${index}` })
    await f.start()
    const row = await coldFor(f)
    const opened = await attach(f, row)
    const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
    if (accepted.kind !== 'accepted') throw new Error('Expected seal')
    if (index > 0) await f.t.run(async ctx => {
      const opportunity = (await ctx.db.get(row._id))!
      const response = (await ctx.db.get(accepted.submissionId))!
      if (opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas || response.scopeKind !== 'v2'
        || response.contextPins.kind !== 'session' || !response.contextPins.canvas) throw new Error('Expected Canvas pins')
      await ctx.db.patch(row._id, { contextPins: { ...opportunity.contextPins, canvas: { ...opportunity.contextPins.canvas, planVersion: `historical-${index}` } } })
      await ctx.db.patch(accepted.submissionId, { contextPins: { ...response.contextPins, canvas: { ...response.contextPins.canvas, planVersion: `historical-${index}` } } })
    })
    references.push(row.delayedCheckId)
    families.push(f)
  }
  const f = families[0]!
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  if (!('checkPointers' in today)) throw new Error('Expected pointers')
  expect(today.checkPointers.checks).toHaveLength(4)
  const next = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: today.checkPointers.continueCursor! })
  expect(next).toMatchObject({ isDone: true, continueCursor: null })
  expect([...today.checkPointers.checks, ...next.checks].map(pointer => pointer.reference).sort()).toEqual(references.sort())
})

test('recent deleted checks cannot displace four owned closed receipts from the first page', async () => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  const references: string[] = []
  for (let index = 0; index < 16; index++) {
    const f = await fixture({ test: families[0]?.t, fixtureKey: `closed-history-${index}` })
    await f.start()
    const row = await coldFor(f)
    const opened = await attach(f, row)
    await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
    await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'invalid' }))
    if (index >= 4) await f.t.run(ctx => ctx.db.delete(opened.attached.threadId))
    else references.push(row.delayedCheckId)
    families.push(f)
  }
  const today = await families[0]!.owner.query(api.learnV2Today.getToday, {})
  expect('checkPointers' in today && today.checkPointers).toMatchObject({ isDone: true, continueCursor: null })
  expect('checkPointers' in today && today.checkPointers.checks.map(pointer => pointer.reference).sort()).toEqual(references.sort())
}, 20_000)

test('four maximum ready checks remain on the first page with retired historical Canvas labels', async () => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  for (let index = 0; index < 7; index++) {
    const historical = index < 3
    const f = await fixture({ test: families[0]?.t, fixtureKey: `historical-headroom-${index}`,
      ...(historical ? {} : { reserveCount: 3, inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } }) })
    await f.start()
    if (historical) await f.t.run(async ctx => {
      const row = (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8)).find(value => value.purpose.kind === 'measurement_cold')!
      if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected Canvas pins')
      await ctx.db.patch(row._id, { phase: 'invalid', contextPins: { ...row.contextPins,
        canvas: { ...row.contextPins.canvas, planVersion: `historical-retired-${index}` } } })
      await ctx.db.patch(f.graph.studySessionId, { status: 'completed' })
    })
    families.push(f)
  }
  const result = await families[0]!.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }), metrics: await ctx.meta.getTransactionMetrics() }))
  console.info('today-pointer-read-budget', JSON.stringify({ checks: 'ready-4-historical', queries: result.metrics.databaseQueries.used,
    documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used }))
  expect('checkPointers' in result.today && result.today.checkPointers.checks).toHaveLength(4)
  expect('checkPointers' in result.today && result.today.checkPointers).toMatchObject({ isDone: true, continueCursor: null })
  expect(result.metrics.databaseQueries.used).toBeLessThan(3072)
}, 60_000)

test('four maximum closed receipts appear on the first Today page', async () => {
  const families: Awaited<ReturnType<typeof fixture>>[] = []
  for (let index = 0; index < 4; index++) {
    const f = await fixture({ test: families[0]?.t, fixtureKey: `closed-maximum-${index}`, reserveCount: 3,
      inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
    await f.start()
    const row = await coldFor(f)
    const opened = await attach(f, row)
    await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
    await f.t.run(ctx => ctx.db.patch(row._id, { phase: 'invalid' }))
    families.push(f)
  }
  const f = families[0]!
  const result = await f.owner.query(async ctx => ({ today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }), metrics: await ctx.meta.getTransactionMetrics() }))
  console.info('today-pointer-read-budget', JSON.stringify({ checks: 'closed-4', queries: result.metrics.databaseQueries.used,
    documents: result.metrics.documentsRead.used, bytes: result.metrics.bytesRead.used }))
  expect('checkPointers' in result.today && result.today.checkPointers).toMatchObject({ isDone: true, continueCursor: null })
  expect('checkPointers' in result.today && result.today.checkPointers.checks.map(pointer => pointer.state)).toEqual(['closed', 'closed', 'closed', 'closed'])
  expect(result.metrics.databaseQueries.used).toBeLessThan(3072)
}, 60_000)

test.each([17, 32])('Today preparation accepts %s teaching claims without a teaching Canvas ceiling', async claims => {
  const f = await fixture({ teaching: { claims, supports: claims === 32 ? 2 : 1, sources: claims === 32 ? 64 : 17 } })
  const started = await f.start()
  expect(started).toMatchObject({ status: 'assessment', deliveryGrant: null, assessment: { check: { state: 'ready' } } })
  expect(await f.start()).toEqual(started)
  const row = (await f.opportunities()).find(row => row.purpose.kind === 'measurement_cold')!
  await attach(f, row)
  expect(await f.t.run(ctx => ctx.db.query('learningThreads').take(3))).toHaveLength(1)
})

test.each([false, true])('a mid-flight flag toggle preserves its frozen flow: initially enabled=%s', async enabled => {
  policy.pointers = enabled
  const f = await fixture()
  await f.start()
  const row = (await f.opportunities()).find(row => row.purpose.kind === 'measurement_cold')!
  const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id }
  const opened = enabled ? await attach(f, row) : null
  policy.pointers = !enabled
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const state = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  if (opened) {
    expect('checkPointers' in today && today.checkPointers.checks).toEqual([expect.objectContaining({ reference: row.delayedCheckId, state: 'ready' })])
    expect(state.checks).toEqual([expect.objectContaining({ reference: row.delayedCheckId })])
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({ reasonCodes: ['flow_mismatch'] })
    const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: session._id, expectedSessionRevision: session.revision,
      expectedContentRevision: 1, idempotencyKey: 'toggle_canvas_start_1234567890' })).toMatchObject({ deliveryGrant: null, assessment: { check: { state: 'ready' } } })
    expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
    expect((await f.read())[0]).toMatchObject({ state: 'saved_scoring' })
  } else {
    expect(today).toMatchObject({ status: 'ready', assessment: { kind: 'check', state: { phase: 'test_open' } } })
    expect(state.checks).toEqual([])
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({ status: 'delivered' })
    expect(await f.start()).toMatchObject({ deliveryGrant: { status: 'granted' } })
    const current = (await f.opportunities()).find(value => value._id === row._id)!
    const accepted = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'toggle_today_accept_1234567890', response: { target: { assessmentOpportunityId: row._id }, expectedRevision: current.revision,
        payload: { kind: 'text', text: 'A saved Today answer.' } } } })
    expect(accepted).toMatchObject({ kind: 'accepted' })
  }
  policy.pointers = enabled
  await f.owner.query(api.learnV2Today.getToday, {})
  expect(await f.t.run(ctx => ctx.db.get(row.assignmentId!))).toMatchObject({ flow: 'v2_today',
    ...(enabled ? { checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } } : {}) })
  expect(await f.t.run(ctx => ctx.db.query('learnResponses').withIndex('by_userId_and_assessmentOpportunityId', q => q.eq('userId', userId).eq('assessmentOpportunityId', row._id)).first()))
    .toMatchObject({ flow: enabled ? 'canvas' : 'today' })
})

test.each(['today', 'session_deep_link'] as const)('a frozen %s Canvas check survives rollback before its first grant', async entryPoint => {
  const f = await fixture()
  const started = await f.start(entryPoint)
  const row = (await f.opportunities()).find(row => row.purpose.kind === 'measurement_cold')!
  policy.pointers = false
  expect(await f.start(entryPoint)).toEqual(started)
  expect(await f.read()).toEqual([expect.objectContaining({ reference: row.delayedCheckId, state: 'ready' })])
  const opened = await attach(f, row)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  expect((await f.read())[0]).toMatchObject({ state: 'saved_scoring' })
})

test('a legacy Today assignment keeps its dedicated delayed entry after rollout', async () => {
  policy.pointers = false
  const f = await fixture()
  await f.start()
  const cold = (await f.opportunities()).find(row => row.purpose.kind === 'measurement_cold')!
  expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: 'legacy_cold_save_1234567890', response: { target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision,
      payload: { kind: 'text', text: 'A saved Today answer.' } } } })).toMatchObject({ kind: 'accepted' })
  const day7 = (await f.opportunities()).find(row => row.horizonDays === 7)!
  policy.pointers = true
  vi.setSystemTime(day7.openAt + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  const ready = (await f.opportunities()).find(row => row._id === day7._id)!
  if (ready.contextPins.kind !== 'session') throw new Error('Expected session pins')
  const session = (await f.t.run(ctx => getLearnSession(ctx, ready.contextPins.kind === 'session' ? ready.contextPins.studySessionId : f.graph.studySessionId)))!
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: session._id,
    assessment: { kind: 'check', state: { phase: 'ready' } }, checkPointers: { checks: [] } })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: session._id,
    expectedSessionRevision: session.revision, expectedContentRevision: ready.contextPins.contentRevision,
    idempotencyKey: 'legacy_delayed_start_1234567890', entryPoint: 'today' })).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: ready._id })).toMatchObject({ status: 'delivered' })
  expect(await f.read()).toEqual([])
})

type SweepFixture = Awaited<ReturnType<typeof fixture>>
type SweepTarget = 'same_objective' | 'other_objective' | 'other_void' | 'shared_source_void'
const SWEEP_TARGETS: SweepTarget[] = ['same_objective', 'other_objective', 'other_void', 'shared_source_void']
const SCHEDULER_STATES = ['preparing_pending', 'preparing_blocked', 'ready_blocked', 'test_open_blocked'] as const
type SweepCondition = { kind: 'playable' | 'protocol_removed' | 'protocol_version' | 'protocol_window' | 'entitlement' | 'pilot' | 'thread_lost' | 'expired'
  | 'saved' | 'saved_protocol_version' | 'saved_protocol_window' } | { kind: 'reason', reasonCode: string } | { kind: 'scheduler', state: typeof SCHEDULER_STATES[number] }
const SWEEP_CONDITIONS: SweepCondition[] = [
  ...(['playable', 'protocol_removed', 'protocol_version', 'protocol_window', 'entitlement', 'pilot', 'thread_lost', 'expired',
    'saved', 'saved_protocol_version', 'saved_protocol_window'] as const).map(kind => ({ kind })),
  ...PREPARATION_REASON_SWEEP.map(reasonCode => ({ kind: 'reason' as const, reasonCode })),
  ...SCHEDULER_STATES.map(state => ({ kind: 'scheduler' as const, state })),
]
const conditionLabel = (condition: SweepCondition) => condition.kind === 'reason' ? `reason ${condition.reasonCode}`
  : condition.kind === 'scheduler' ? `scheduler ${condition.state}` : condition.kind

async function sweepTarget(f: SweepFixture, target: SweepTarget) {
  if (target === 'same_objective') return { lessonId: await anotherTodayLesson(f), g: f }
  if (target === 'other_void' || target === 'shared_source_void') {
    const g = await fixture({ test: f.t, fixtureKey: 'sweep-void-2' })
    if (target === 'shared_source_void') await f.t.run(async ctx => ctx.db.patch(g.graph.sourceIdentityId,
      { externalKey: (await ctx.db.get(f.graph.sourceIdentityId))!.externalKey }))
    return { lessonId: g.graph.studySessionId, g }
  }
  const lessonId = await f.t.run(async ctx => {
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId: f.graph.blueprintRevisionId, order: 1,
      title: 'Apply a second rule', depth: 'working', assessmentContract: (await ctx.db.get(f.graph.objectiveId))!.assessmentContract })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: f.graph.sourceSnapshotId, coverage: 'strong' })
    return await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: objectiveId,
      status: 'planned', revision: 1, scheduledStartAt: NOW })
  })
  await publishDeliveryTeaching({ t: f.t, graph: { ...f.graph, studySessionId: lessonId } })
  return { lessonId, g: f }
}

async function applySweepCondition(f: SweepFixture, condition: SweepCondition, check: Doc<'learnAssessmentOpportunities'>) {
  const protocol = policy.protocol as ReturnType<typeof syntheticDeliveryProtocol>
  if (condition.kind.startsWith('saved')) {
    const opened = await attach(f, check)
    expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  }
  if (condition.kind === 'protocol_removed') policy.protocol = null
  if (condition.kind.endsWith('protocol_version')) policy.protocol = { ...protocol, version: 'synthetic.delivery-protocol.v2' }
  if (condition.kind.endsWith('protocol_window')) policy.protocol = { ...protocol, coldWindowMs: protocol.coldWindowMs + 60_000 }
  if (condition.kind === 'entitlement' || condition.kind === 'pilot') await revokeCanvas(condition.kind, f)
  if (condition.kind === 'thread_lost' && check.contextPins.kind === 'session' && check.contextPins.canvas) {
    const threadId = check.contextPins.canvas.threadId
    await f.t.run(ctx => ctx.db.delete(threadId))
  }
  if (condition.kind === 'expired') vi.setSystemTime(check.closeAt + 60_000)
  if (condition.kind === 'reason') await f.t.run(ctx => ctx.db.patch(check._id, { operationalEligibility: 'blocked', reasonCode: condition.reasonCode }))
  if (condition.kind === 'scheduler') {
    const [phase, operationalEligibility] = condition.state === 'test_open_blocked' ? ['test_open', 'blocked'] as const
      : condition.state.split('_') as ['preparing' | 'ready', 'pending' | 'blocked']
    await f.t.run(ctx => ctx.db.patch(check._id, { phase, operationalEligibility, reasonCode: 'synthetic_scheduler_block' }))
  }
}

function expectedCloseReason(condition: SweepCondition) {
  if (condition.kind === 'reason') return condition.reasonCode
  if (condition.kind === 'scheduler') return 'synthetic_scheduler_block'
  if (['protocol_removed', 'protocol_version', 'protocol_window'].includes(condition.kind)) return 'protocol_not_frozen'
  if (condition.kind === 'entitlement') return 'canvas_not_admitted'
  return null
}

async function expectTodayLessonInvariant(f: SweepFixture, lessonId: Id<'studySessions'>, key: string) {
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  expect(today).toMatchObject({ status: 'ready', sessionId: lessonId })
  if (today.status !== 'ready' || !('checkPointers' in today)) throw new Error('Expected a ready Today projection with pointers')
  const lesson = (await f.t.run(ctx => ctx.db.get(lessonId)))!
  const content = await f.t.run(ctx => ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
    q.eq('userId', userId).eq('studySessionId', lessonId)).order('desc').first())
  const start = () => f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: lessonId,
    expectedSessionRevision: lesson.revision, expectedContentRevision: content!.revision, entryPoint: 'today', idempotencyKey: `sweep_start_${key}` })
  const assessment = 'assessment' in today ? today.assessment : undefined
  if (assessment?.kind === 'check') {
    const reference = assessment.check?.reference
    expect(assessment.check).toMatchObject({ state: 'ready' })
    expect(today.checkPointers.checks).toContainEqual(expect.objectContaining({ reference, state: 'ready' }))
    const started = await start()
    expect(started).toMatchObject({ status: 'assessment', assessment: { kind: 'check', check: { state: 'ready' } } })
    const after = await f.owner.query(api.learnV2Today.getToday, {})
    const locked = 'assessment' in after && after.assessment?.kind === 'check' ? after.assessment.check?.reference : null
    expect(locked).toBe('assessment' in started && started.assessment.check ? started.assessment.check.reference : undefined)
    expect('checkPointers' in after && after.checkPointers.checks).toContainEqual(expect.objectContaining({ reference: locked, state: 'ready' }))
    expect(await f.t.run(ctx => ctx.db.get(lessonId))).toEqual(lesson)
    const withheld = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: lessonId,
      idempotencyKey: `sweep_withheld_${key}_1234567890` })
    expect(JSON.stringify(withheld)).not.toContain('TEACHING-CANARY')
    return 'locked' as const
  }
  expect(assessment?.kind ?? 'ordinary').toMatch(/^(teach|unprepared|ordinary)$/)
  expect(await start()).toMatchObject({ status: 'in_progress' })
  await expectTeachingDelivery(f, lessonId, `sweep_${key}`)
  return 'taught' as const
}

test.each(SWEEP_TARGETS.flatMap(target => SWEEP_CONDITIONS.map(condition => [target, conditionLabel(condition), condition] as const)))(
  'Today startable implies start and delivery for a %s lesson when the open check has %s', async (target, label, condition) => {
    const f = await fixture()
    await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { scheduledEndAt: NOW + 30 * 60_000 }))
    await f.start()
    const check = await coldFor(f)
    const { lessonId, g } = await sweepTarget(f, target)
    await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { scheduledStartAt: NOW + 3 * 86_400_000, scheduledEndAt: undefined }))
    await applySweepCondition(f, condition, check)
    const before = (await f.t.run(ctx => ctx.db.get(check._id)))!
    const savedResponse = before.submissionId ? await f.t.run(ctx => ctx.db.get(before.submissionId!)) : null
    vi.spyOn(canvasPreparation, 'prepareCanvasSessionForOwner').mockResolvedValue({ kind: 'not_admitted',
      reasonCode: condition.kind === 'reason' ? condition.reasonCode : 'novel_item_unavailable', observations: 'no_observations' })
    const key = `${target}_${label}`.replace(/[^a-z0-9]+/giu, '_')
    const outcome = await expectTodayLessonInvariant(g, lessonId, key)
    const after = (await f.t.run(ctx => ctx.db.get(check._id)))!
    // The C4 guard cannot scope a check whose thread is gone, so it withholds every teaching read until that check closes.
    const independent = target === 'other_void' && condition.kind !== 'thread_lost'
    if (condition.kind === 'playable' && !independent) {
      expect(outcome).toBe('locked')
      expect(after).toEqual(before)
      const opened = await attach(f, after)
      expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
      expect(await expectTodayLessonInvariant(g, lessonId, `${key}_after_save`)).toBe('taught')
      return
    }
    expect(outcome).toBe('taught')
    if (savedResponse) expect(await f.t.run(ctx => ctx.db.get(before.submissionId!))).toEqual(savedResponse)
    const closable = !independent && !before.submissionId && condition.kind !== 'expired' && condition.kind !== 'playable'
    if (!closable) {
      if (independent || before.submissionId) expect(after).toEqual(before)
      return
    }
    expect(after).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked' })
    const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', check._id)).take(16))
    const cancelled = facts.filter(row => row.fact.kind === 'opportunity' && row.fact.status === 'cancelled')
    expect(cancelled.length).toBeGreaterThan(0)
    const reason = expectedCloseReason(condition)
    if (reason) expect(cancelled.map(row => row.fact.kind === 'opportunity' ? row.fact.reasonCode : null)).toContain(reason)
  }, 60_000)

async function pendingTodayAdmissionFixture(count: number, surface?: 'canvas' | 'today',
  familyOptions: Pick<NonNullable<Parameters<typeof timingFixture>[0]>, 'inventory' | 'reserveCount' | 'windowMinutes'> = {}) {
  const families: Awaited<ReturnType<typeof timingFixture>>[] = []
  for (let index = 0; index < count; index++) {
    families.push(await timingFixture({ test: families[0]?.t, fixtureKey: `admission-${index}`, teach: false, surface, ...familyOptions }))
  }
  const f = families[0]!
  const checks = families.map(family => family.delayed).sort((a, b) =>
    a.closeAt - b.closeAt || a.delayedCheckId.localeCompare(b.delayedCheckId) || a._id.localeCompare(b._id))
  return { f, families, checks }
}

async function todayAdmissionFixture(count: number, beforeOpen?: (family: Awaited<ReturnType<typeof timingFixture>>,
  checks: Doc<'learnAssessmentOpportunities'>[]) => Promise<void>, surface?: 'canvas' | 'today', windowMinutes?: number,
  inventory?: NonNullable<Parameters<typeof timingFixture>[0]>['inventory']) {
  const { f, families, checks } = await pendingTodayAdmissionFixture(count, surface, { windowMinutes, inventory })
  await beforeOpen?.(f, checks)
  vi.setSystemTime(f.delayed.openAt)
  await runLearnDueCron(f.t)
  return { f, families, checks }
}

type TodayFixture = Awaited<ReturnType<typeof timingFixture>>
async function readTodayDomainState(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>) {
  return await f.t.run(ctx => readTodayDomainStateInTransaction(ctx, check))
}

async function readTodayDomainStateInTransaction(ctx: QueryCtx, check: Doc<'learnAssessmentOpportunities'>) {
  const row = (await ctx.db.get(check._id))!
  const ledger = await ctx.db.query('learnMeasurementTodayLedgers').withIndex('by_userId', q => q.eq('userId', userId)).unique()
  const facts = await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', row._id)).take(12)
  const entry = ledger?.entries.find(entry => entry.opportunityId === row._id)
  return { row, ledger, facts, session: entry ? await getLearnSession(ctx, entry.studySessionId) : null }
}

async function widePriorReads(f: TodayFixture, count: number) {
  const ids = []
  for (let index = 0; index < count; index++) {
    ids.push(await f.t.run(ctx => ctx.db.insert('studySessions', {
      userId, studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId,
      status: 'completed', revision: 1, scheduledStartAt: Date.now(), auditReasonCode: 'x'.repeat(990 * 1024),
    })))
  }
  return ids
}

test('new Today admission with prior reads defers unknown capacity and opens with a complete read', async () => {
  await todayAdmissionFixture(1, async (f, [check]) => {
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.setSystemTime(check!.openAt)
    const wide = await widePriorReads(f, 14)
    const before = await readTodayDomainState(f, check!)
    expect(before.row).toMatchObject({ phase: 'preparing', operationalEligibility: 'pending' })
    expect(before.ledger).toBeNull()
    const incomplete = await f.t.mutation(async ctx => {
      for (const id of wide) await ctx.db.get(id)
      const result = await ctx.runMutation(due, { userId, through: Date.now() })
      return { result, metrics: await ctx.meta.getTransactionMetrics() }
    })
    expect(incomplete.result).toMatchObject({ status: 'unavailable', complete: false })
    expect(incomplete.metrics.bytesRead.used).toBeGreaterThan(13 * 1024 * 1024)
    expect(incomplete.metrics.bytesRead.remaining).toBeGreaterThan(0)
    expect(incomplete.metrics.documentsWritten.used).toBe(0)
    console.info('round-5-budget', 'new admission after prior reads', incomplete.metrics.bytesRead.used,
      incomplete.metrics.documentsRead.used, incomplete.metrics.databaseQueries.used)
    expect(await readTodayDomainState(f, check!)).toEqual(before)
    await f.t.mutation(async ctx => {
      for (const id of wide.slice(0, 3)) await ctx.db.get(id)
      await ctx.runMutation(due, { userId, through: Date.now() })
    })
    const opened = await readTodayDomainState(f, check!)
    expect(opened.row).toMatchObject({ phase: 'ready', todayAdmission: 'open', operationalEligibility: 'eligible' })
    expect(opened.row.todayCapacityWaited).toBeUndefined()
    expect(opened.ledger?.entries.map(entry => entry.opportunityId)).toEqual([check!._id])
  })
}, 60_000)

test('an incomplete legacy fixed-check inventory leaves prospective Today enrollment pending', async () => {
  const f = await fixture()
  await f.t.run(async ctx => {
    for (let index = 0; index < 5; index++) {
      await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId,
        status: 'completed', revision: 1, scheduledStartAt: NOW, schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION, assessmentPurpose: 'measurement_delayed' })
    }
  })
  const snapshot = () => f.t.run(async ctx => ({
    assignments: await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId)).take(8),
    opportunities: await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(8),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId', q => q.eq('userId', userId)).take(8),
  }))
  const before = await snapshot()
  expect.soft(await f.start()).toMatchObject({ status: 'unavailable' })
  expect(await snapshot()).toEqual(before)
}, 60_000)

test('partial Today and Canvas retain verified admissions and resume beyond the verified prefix', async () => {
  const { f, families, checks } = await todayAdmissionFixture(2)
  for (const family of families)
    await f.t.run(ctx => ctx.db.patch(family.graph.studyPlanRevisionId, { resultSnapshot: 'x'.repeat(990 * 1024) }))
  const limits = { transactionLimits: { bytesRead: 11.5 * 1024 * 1024 } }
  const result = await f.owner.query(async ctx => ({
    today: await ctx.runQuery(api.learnV2Today.getToday, {}, limits),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  const { today } = result
  if (!('admittedChecks' in today) || !today.admittedChecks?.[0] || today.admittedChecksContinuation === undefined)
    throw new Error('Expected verified Today admissions and a continuation')
  const shown = today.admittedChecks[0]
  expect(today.admittedChecks.map(row => row.assessmentOpportunityId)).toEqual([checks[0]!._id])
  expect(today.admittedChecksContinuation).toBe(shown.ledgerRevision)
  expect(result.metrics.bytesRead.used).toBeLessThan(limits.transactionLimits.bytesRead)
  console.info('round-5-budget', 'partial Today', result.metrics.bytesRead.used,
    result.metrics.documentsRead.used, result.metrics.databaseQueries.used)
  const canvas = await f.owner.query(ctx => ctx.runQuery(api.learnV2Today.getCheckPointers, {}, limits))
  expect(canvas.checks.map(row => row.reference)).toEqual([shown.reference])
  expect(canvas.isDone).toBe(false)
  expect(canvas.continueCursor).toEqual(expect.any(String))
  const nextCanvas = await f.owner.query(ctx => ctx.runQuery(api.learnV2Today.getCheckPointers, { cursor: canvas.continueCursor! }, limits))
  expect(nextCanvas.checks[0]?.reference).toBe(checks[1]!.delayedCheckId)
  expect(nextCanvas.checks.map(row => row.reference)).not.toContain(shown.reference)
  const next = await f.owner.query(ctx => ctx.runQuery(api.learnV2Today.getToday, { admissionCursor: today.admittedChecksContinuation }, limits))
  const hidden = 'admittedChecks' in next && next.admittedChecks?.[0]
  if (!hidden) throw new Error('Expected the remaining Today admission')
  expect(hidden.assessmentOpportunityId).toBe(checks[1]!._id)
  const args = { assessmentOpportunityId: hidden.assessmentOpportunityId, ledgerRevision: hidden.ledgerRevision }
  expect(await f.owner.mutation(ctx => ctx.runMutation(api.learnV2Today.recordCheckPresentation, args, limits))).toEqual({ status: 'unavailable' })
  expect((await readTodayDomainState(f, checks[1]!)).ledger?.entries.find(entry => entry.opportunityId === args.assessmentOpportunityId)?.presentedAt).toBeUndefined()
  vi.setSystemTime(checks[1]!.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect((await readTodayDomainState(f, checks[1]!)).row.reasonCode).toBe('system_today_never_presented_v1')
}, 60_000)

test.each(['Today', 'Canvas pointers'] as const)('%s continuation keeps an admission emitted before it was saved out of later pages', async surface => {
  const { f, families, checks } = await todayAdmissionFixture(2)
  for (const family of families)
    await f.t.run(ctx => ctx.db.patch(family.graph.studyPlanRevisionId, { resultSnapshot: 'x'.repeat(990 * 1024) }))
  const limit = { transactionLimits: { bytesRead: 11.5 * 1024 * 1024 } }
  const first = surface === 'Today'
    ? await f.owner.query(async ctx => {
      const today = await ctx.runQuery(api.learnV2Today.getToday, {}, limit)
      if (!('checkPointers' in today)) throw new Error('Expected Canvas pointers')
      return today.checkPointers
    })
    : await f.owner.query(ctx => ctx.runQuery(api.learnV2Today.getCheckPointers, {}, limit))
  expect(first.checks.map(row => row.reference)).toEqual([checks[0]!.delayedCheckId])
  expect(first.isDone).toBe(false)
  expect(first.continueCursor).toEqual(expect.any(String))
  const { stage } = await attach(f, checks[0]!, true)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)).toMatchObject({ kind: 'accepted' })

  const next = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: first.continueCursor! })
  expect(next.checks.map(row => row.reference)).toContain(checks[1]!.delayedCheckId)
  expect(next.checks.map(row => row.reference)).not.toContain(checks[0]!.delayedCheckId)
  const fresh = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(fresh.checks).toContainEqual(expect.objectContaining({ reference: checks[0]!.delayedCheckId, state: 'saved_scoring' }))

  const second = await attach(f, checks[1]!, true)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, second.stage)).toMatchObject({ kind: 'accepted' })
  const limited = await f.owner.query(ctx => ctx.runQuery(api.learnV2Today.getCheckPointers, { cursor: first.continueCursor! },
    { transactionLimits: { databaseQueries: 20 } }))
  expect(limited).toMatchObject({ status: 'unavailable', checks: [], isDone: false, continueCursor: expect.any(String) })
  const resumed = await f.owner.query(api.learnV2Today.getCheckPointers, { cursor: limited.continueCursor! })
  expect(resumed.checks).toContainEqual(expect.objectContaining({ reference: checks[1]!.delayedCheckId, state: 'saved_scoring' }))
  expect(resumed.checks.map(row => row.reference)).not.toContain(checks[0]!.delayedCheckId)
}, 60_000)

test.each(['retired', 'wrong_key', 'source'] as const)('Today admission presents every tied deadline and retries after %s revocation', async revocation => {
  const { f, families, checks } = await todayAdmissionFixture(10)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  if (!('admittedChecks' in today) || !today.admittedChecks) throw new Error('Expected Today admissions')
  expect(today.admittedChecks.map(row => row.assessmentOpportunityId)).toEqual(checks.slice(0, 8).map(check => check._id))
  expect(today.admittedChecks.filter(row => row.primary)).toEqual([today.admittedChecks[0]])
  expect((await f.owner.query(api.learnV2Today.getCheckPointers, {})).checks.map(row => row.reference)).toEqual(checks.slice(0, 8).map(check => check.delayedCheckId))
  expect(await f.t.run(ctx => ctx.db.get(checks[8]!._id))).toMatchObject({ todayAdmission: 'waiting' })
  const first = checks[0]!
  if (first.assessmentPins.kind !== 'measurement') throw new Error('Expected a measurement item')
  const familyId = first.assessmentPins.itemPins.familyId
  const family = (await f.t.run(ctx => ctx.db.get(familyId)))!
  if (revocation === 'source') {
    const selected = families.find(value => value.graph.learningVoidId === first.learningVoidId)!
    const source = (await f.t.run(ctx => ctx.db.get(selected.graph.sourceSnapshotId)))!
    await f.owner.mutation(api.learnV2Sources.markUnavailable, { sourceSnapshotId: source._id, expectedRevision: source.recordRevision!,
      idempotencyKey: 'today_revoke_source_1234567890', reason: 'access_lost' })
  } else {
    await f.t.mutation(invalidateFamily, {
      tokenIdentifier: userId, familyId: family._id, expectedRecordRevision: family.recordRevision, reasonCode: revocation,
    })
  }
  expect((await f.owner.query(api.learnV2Today.getCheckPointers, {})).checks.map(row => row.reference)).not.toContain(first.delayedCheckId)
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  await runLearnDueCron(f.t)
  const after = await f.owner.query(api.learnV2Today.getToday, {})
  expect('admittedChecks' in after && after.admittedChecks?.map(row => row.reference)).toEqual(checks.slice(1, 9).map(check => check.delayedCheckId))
  expect(await f.t.run(ctx => ctx.db.get(first._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'system_today_authority_lost_v1' })
  vi.setSystemTime(first.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  for (const check of checks.slice(1, 9)) expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({
    phase: 'abandoned', reasonCode: 'system_today_never_presented_v1',
  })
  expect(await f.t.run(ctx => ctx.db.get(checks[9]!._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_capacity_v1' })
}, 30_000)

test('Today admission ranks all due contenders across bounded promotion batches', async () => {
  const { f, checks } = await todayAdmissionFixture(17)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  expect('admittedChecks' in today && today.admittedChecks?.map(row => row.reference)).toEqual(checks.slice(0, 8).map(row => row.delayedCheckId))
  for (const check of checks.slice(8)) expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ todayAdmission: 'waiting' })
}, 90_000)

test('Today admission skips the first deadline contender when its family was already retired', async () => {
  const { f, checks } = await todayAdmissionFixture(9, async (fixture, [first]) => {
    if (first?.assessmentPins.kind !== 'measurement') throw new Error('Expected a measurement item')
    const familyId = first.assessmentPins.itemPins.familyId
    const family = (await fixture.t.run(ctx => ctx.db.get(familyId)))!
    await fixture.t.mutation(invalidateFamily, { tokenIdentifier: userId, familyId,
      expectedRecordRevision: family.recordRevision, reasonCode: 'retired' })
  })
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  expect('admittedChecks' in today && today.admittedChecks?.map(row => row.reference)).toEqual(checks.slice(1).map(row => row.delayedCheckId))
}, 30_000)

test('Today admission requires an owner presentation and a full playable interval at scheduling expiry', async () => {
  const { f, checks } = await todayAdmissionFixture(3)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  if (!('admittedChecks' in today) || !today.admittedChecks) throw new Error('Expected Today admissions')
  const [shown, late, unseen] = today.admittedChecks
  expect(today.admittedChecks).toHaveLength(3)
  const proof = (row: typeof shown) => ({ assessmentOpportunityId: row!.assessmentOpportunityId, ledgerRevision: row!.ledgerRevision })
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, { ...proof(shown), ledgerRevision: 100 })).toEqual({ status: 'unavailable' })
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof(shown))).toEqual({ status: 'recorded' })
  vi.setSystemTime(checks[0]!.closeAt - 60_000)
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof(shown))).toEqual({ status: 'recorded' })
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof(late))).toEqual({ status: 'recorded' })
  await seedCompleteCoverage(f, checks[0]!)
  vi.setSystemTime(checks[0]!.closeAt)
  const addressed = (await f.t.run(ctx => ctx.db.get(shown!.assessmentOpportunityId)))!
  if (addressed.contextPins.kind !== 'session') throw new Error('Expected bound session')
  expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, {
    studySessionId: addressed.contextPins.studySessionId, expectedSessionRevision: addressed.contextPins.sessionRevision,
    idempotencyKey: 'today_expiry_addressed_12345678',
  })).toMatchObject({ status: 'missed' })
  const expire = (check: typeof shown) => f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
    learningVoidId: checks.find(value => value._id === check!.assessmentOpportunityId)!.learningVoidId,
    idempotencyKey: `today_expiry_${check!.ledgerRevision}_12345678`,
  })
  for (const row of [late, unseen]) {
    const check = (await f.t.run(ctx => ctx.db.get(row!.assessmentOpportunityId)))!
    if (check.contextPins.kind !== 'session') throw new Error('Expected bound session')
    expect((await expire(row)).missedSessionIds).not.toContain(check.contextPins.studySessionId)
  }
  await f.t.mutation(due, { userId, through: Date.now() })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  for (const [index, reasonCode] of ['missed_window', 'system_today_presented_too_late_v1', 'system_today_never_presented_v1'].entries()) {
    const row = today.admittedChecks[index]!
    expect(await f.t.run(ctx => ctx.db.get(row.assessmentOpportunityId))).toMatchObject({ phase: 'abandoned', reasonCode })
    const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId',
      q => q.eq('userId', userId).eq('fact.assessmentOpportunityId', row.assessmentOpportunityId)).order('desc').take(1))
    expect(facts[0]?.fact).toMatchObject({ status: 'abandoned', reasonCode })
  }
}, 30_000)

test('Today admission reads eight near-capacity measurement rows within native transaction limits', async () => {
  const { f, checks } = await todayAdmissionFixture(8)
  for (const check of checks) {
    const { stage } = await attach(f, check, true)
    expect(stage.studySessionId).toBeTruthy()
  }
  await f.t.run(async ctx => {
    const ledger = (await ctx.db.query('learnMeasurementTodayLedgers').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    expect(ledger.entries).toHaveLength(8)
    for (const entry of ledger.entries) {
      const authority = (await ctx.db.get(entry.authorityId))!
      const remaining = TODAY_ADMISSION_BYTES.authority - getDocumentSize(authority) - 256
      await ctx.db.patch(authority._id, { dependencyKeys: [...authority.dependencyKeys, 'x'.repeat(remaining)] })
    }
    for (const check of checks) {
      const current = (await ctx.db.get(check._id))!
      const grant = (await ctx.db.get(current.deliveryGrantId!))!
      const reasonCode = 'x'.repeat(TODAY_ADMISSION_BYTES.opportunity - getDocumentSize(current) - 256)
      const deliveryReceiptHash = 'x'.repeat(TODAY_ADMISSION_BYTES.grant - getDocumentSize(grant) - 256)
      await ctx.db.patch(current._id, { reasonCode })
      await ctx.db.patch(grant._id, { deliveryReceiptHash })
    }
  })
  const result = await f.owner.query(async ctx => ({
    today: await ctx.runQuery(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect('admittedChecks' in result.today && result.today.admittedChecks?.map(row => row.reference)).toEqual(checks.map(check => check.delayedCheckId))
  const { bytesRead, documentsRead, databaseQueries } = result.metrics
  expect(bytesRead.used).toBeLessThan(2 * 1024 * 1024)
  expect(documentsRead.used).toBeLessThan(600)
  expect(databaseQueries.used).toBeLessThan(600)
  console.info('today-admission-budget', { bytes: bytesRead.used, documents: documentsRead.used, ranges: databaseQueries.used })
}, 30_000)

describe('maximum-family Today dispatcher', () => {
  const families: TodayFixture[] = []
  let checks: Doc<'learnAssessmentOpportunities'>[] = []
  const used: number[][] = []
  const prefixes: NonNullable<Doc<'learnMeasurementTodayLedgers'>['capacityVerification']>[] = []
  const environment = maximumPointerEnvironment('dispatcher', () => { families.length = 0; checks = [] })

  for (const start of [0, 3, 6]) beforeAll(async () => {
    const startedAt = vi.getRealSystemTime()
    for (let index = start; index < start + 3; index++) {
      families.push(await timingFixture({ test: families[0]?.t, fixtureKey: `admission-${index}`, teach: false,
        reserveCount: 3, inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } }))
    }
    environment.preparationMilliseconds.push(vi.getRealSystemTime() - startedAt)
  }, 180_000)

  beforeAll(async () => {
    const transition = todayAdmissions.transitionTodayAdmission
    const observed = vi.spyOn(todayAdmissions, 'transitionTodayAdmission').mockImplementation(async (ctx, owner, command) => {
      const result = await transition(ctx, owner, command)
      if (result && command.kind === 'open') {
        const metrics = await ctx.meta.getTransactionMetrics()
        used.push([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used])
      }
      if (result && command.kind === 'capacity_verification') prefixes.push(command.verification)
      return result
    })
    const f = families[0]!
    checks = families.map(family => family.delayed).sort(todayAdmissions.todayAdmissionOrder)
    vi.setSystemTime(f.delayed.openAt)
    try { await runLearnDueCron(f.t) } finally { observed.mockRestore() }
    environment.capture()
  }, 180_000)

  test('all eight maximum families open and the ninth waits through the real dispatcher', async () => {
    const f = families[0]!
    const { row, ledger } = await readTodayDomainState(f, checks[7]!)
    expect(row).toMatchObject({ phase: 'ready', todayAdmission: 'open' })
    expect(ledger?.entries.map(entry => entry.opportunityId)).toEqual(checks.slice(0, 8).map(check => check._id))
    expect((await readTodayDomainState(f, checks[8]!)).row).toMatchObject({
      todayAdmission: 'waiting', todayCapacityWaited: true, reasonCode: 'system_today_capacity_v1',
    })
    expect(prefixes.some(proof => proof.afterRevision > 0 && proof.afterRevision < 8)).toBe(true)
    expect(prefixes.at(-1)?.afterRevision).toBe(8)
    expect(used).toHaveLength(8)
    console.info('today-maximum-family-admission', used)
  })

  test.each(['authority', 'manifest'] as const)('a changed %s invalidates a verified capacity prefix', async gate => {
    const f = families[0]!
    const queued = checks[8]!
    const { ledger } = await readTodayDomainState(f, queued)
    const prefix = prefixes.find(proof => proof.afterRevision > 0 && proof.afterRevision < 8)
    expect(prefix).toBeDefined()
    if (gate === 'manifest') vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'other-manifest')
    await expect(f.t.mutation(async ctx => {
      await ctx.db.patch(ledger!._id, { capacityVerification: prefix })
      await ctx.db.patch(queued._id, { todayAdmission: 'queued', todayCapacityWaited: undefined })
      if (gate === 'authority') {
        const authority = (await ctx.db.get(ledger!.entries[0]!.authorityId))!
        await ctx.db.patch(authority._id, { revision: authority.revision + 1 })
      }
      await ctx.runMutation(retryAdmission, { userId })
      expect((await ctx.db.get(queued._id))?.todayCapacityWaited).toBeUndefined()
      expect((await ctx.db.get(ledger!._id))?.entries.map(entry => entry.opportunityId)).not.toContain(ledger!.entries[0]!.opportunityId)
      throw new Error('Restore the full inventory')
    })).rejects.toThrow('Restore the full inventory')
  }, 60_000)
})

test.each([null, -1, 0, 1])('a scheduled Today outcome uses off samples before its deadline, offset=%s', async offset => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1)
  expect(check).toMatchObject({ todayAdmission: 'scheduled', phase: 'preparing' })
  if (offset !== null) {
    vi.setSystemTime(check!.closeAt + offset)
    policy.responses = false
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  }
  vi.setSystemTime(check!.closeAt + 1)
  await processTodayClose(f, check!)
  expect((await readTodayDomainState(f, check!)).row).toMatchObject({
    todayAdmission: 'closed', phase: 'abandoned',
    reasonCode: offset === -1 ? 'system_today_authority_lost_v1' : 'system_today_never_presented_v1',
  })
})

test.each([-1, 0, 1])('a scheduled Today outcome uses opening faults before its deadline, offset=%s', async offset => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1, 'today')
  await f.t.run(async ctx => {
    const opening = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
      q.eq('userId', userId).eq('key', `${check!._id}:open`)).unique()
    await ctx.db.patch(opening!._id, { windowFaultAt: check!.closeAt + offset })
  })
  vi.setSystemTime(check!.closeAt + 1)
  policy.responses = false
  await processTodayClose(f, check!)
  expect((await readTodayDomainState(f, check!)).row.todayWindowOutcome).toEqual({
    closedAt: check!.closeAt, reasonCode: offset === -1 ? 'system_due_work_late' : 'system_today_never_presented_v1',
  })
})

test('a wide Today queue commits the promoted prefix before the read budget is exhausted', async () => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1)
  const { _id, _creationTime, ...fields } = check!
  const ids: Id<'learnAssessmentOpportunities'>[] = []
  for (let index = 0; index < 11; index++) ids.push(await f.t.run(ctx => ctx.db.insert('learnAssessmentOpportunities', {
    ...fields, delayedCheckId: `wide-queue-${index}`, reasonCode: 'x'.repeat(990 * 1024),
  })))
  vi.setSystemTime(check!.openAt)
  const metrics = await f.t.mutation(async ctx => {
    await ctx.runMutation(retryAdmission, { userId })
    return await ctx.meta.getTransactionMetrics()
  })
  const result = await f.t.run(async ctx => {
    const rows = await Promise.all(ids.map(id => ctx.db.get(id)))
    const queued = rows.filter(row => row?.todayAdmission === 'queued').length
    return { queued, waited: rows.some(row => row?.todayCapacityWaited),
      retry: await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
        q.eq('userId', userId).eq('key', 'today-admission-retry')).unique() }
  })
  expect(result.queued).toBeGreaterThan(0)
  expect(result.queued).toBeLessThan(ids.length)
  expect(result.waited).toBe(false)
  expect(result.retry).toMatchObject({ kind: 'today_retry', dueAt: Date.now() })
  expect(metrics.bytesRead.remaining).toBeGreaterThan(0)
})

test('adopting a legacy opportunity retains its Today close edge before it can open', async () => {
  const { f, checks } = await pendingTodayAdmissionFixture(2)
  const adopted = checks[1]!
  const closeWork = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', userId).eq('key', `${adopted._id}:close`)).unique())
  const olderEdge = (await closeWork())!
  await f.t.run(async ctx => {
    await ctx.db.patch(adopted._id, { todayAdmission: undefined })
    await ctx.db.patch(olderEdge._id, { kind: 'close' })
  })
  vi.setSystemTime(adopted.openAt)
  await processTodayWork(f, adopted, 'open')
  expect((await readTodayDomainState(f, adopted)).row).toMatchObject({ todayAdmission: 'queued', phase: 'preparing' })
  expect(await closeWork()).toMatchObject({ _id: olderEdge._id, kind: 'today_close', dueAt: adopted.closeAt })
  policy.responses = false
  vi.setSystemTime(adopted.closeAt)
  await runLearnDueCron(f.t)
  expect((await readTodayDomainState(f, adopted)).row).toMatchObject({
    todayAdmission: 'closed', phase: 'abandoned', todayWindowOutcome: { closedAt: adopted.closeAt, reasonCode: 'system_today_never_presented_v1' },
  })
  expect(await closeWork()).toBeNull()
})

test('restoring responses after a window with no availability coverage cannot record a learner miss', async () => {
  const { f, check } = await presentedTodayCheck()
  vi.setSystemTime(check.openAt + 60_000)
  policy.responses = false
  vi.setSystemTime(check.closeAt - 60_000)
  policy.responses = true
  vi.setSystemTime(check.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect((await readTodayDomainState(f, check)).row).toMatchObject({
    todayAdmission: 'closed', phase: 'abandoned', reasonCode: 'system_today_authority_lost_v1',
  })
})

test.each([
  ['off_then_on', 'system_today_authority_lost_v1'], ['before_first', 'system_today_authority_lost_v1'],
  ['rolled_back', 'system_today_authority_lost_v1'], ['gap', 'system_today_authority_lost_v1'],
  ['off_record', 'system_today_authority_lost_v1'], ['full', 'missed_window'],
] as const)('Today deadline uses committed availability coverage for %s', async (sampling, reasonCode) => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const observe = internal.learnV2Access.recordTodayDeliveryCoverage
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(check.openAt + sample * 60_000)
    if (sampling === 'before_first' && sample === 0 || sampling === 'gap' && sample === 2) continue
    if (sampling === 'off_then_on' && sample === 2) {
      policy.responses = false
      await runLearnDueCron(f.t)
      vi.setSystemTime(Date.now() + 1_000)
      policy.responses = true
      continue
    }
    if (sampling === 'rolled_back' && sample === 2) {
      await expect(f.t.mutation(async ctx => {
        await ctx.runMutation(observe, {})
        throw new Error('Discard the observation')
      })).rejects.toThrow('Discard the observation')
      continue
    }
    policy.responses = !(sampling === 'off_record' && sample === 2)
    await f.t.mutation(observe, {})
  }
  expect(Date.now()).toBe(check.closeAt)
  await processTodayClose(f, check)
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ phase: 'abandoned', todayAdmission: 'closed',
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode } })
  expect(after.facts.at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode })
})

test.each([
  ['canvas', 'manifest'], ['canvas', 'rollout'], ['today', 'manifest'],
] as const)('a %s check keeps the correct coverage through a Canvas %s change', async (surface, gate) => {
  const { f, check } = await presentedTodayCheck(surface, 4)
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(check.openAt + sample * 60_000)
    if (gate === 'manifest') vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', sample === 2 ? 'other-manifest' : ADAPTIVE_V2_PILOT_MANIFEST.version)
    else policy.pointers = sample !== 2
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  }
  await processTodayClose(f, check)
  const after = await readTodayDomainState(f, check)
  const reasonCode = surface === 'canvas' ? 'system_today_authority_lost_v1' : 'missed_window'
  expect(after.row).toMatchObject({ phase: 'abandoned', todayAdmission: 'closed',
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode } })
  expect(after.facts.at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode })
})

test('responses off preserves a large ordinary folder reference scope through document deletion', async () => {
  policy.responses = false
  const f = await fixture()
  const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId
  const documents = await f.t.run(async ctx => {
    const ids = []
    for (let index = 0; index < 600; index++) ids.push(await ctx.db.insert('documents', {
      userId, folderId, filename: `reference-${index}.txt`, fileSize: 1, status: 'processing',
    }))
    return ids
  })
  expect(await f.owner.mutation(api.folders.setReferenceScope, { folderId, scope: { fileIds: documents } })).toEqual({ cleared: false })
  expect(getDocumentSize((await f.t.run(ctx => ctx.db.get(folderId)))!)).toBeGreaterThan(16 * 1024)
  await f.owner.mutation(api.documents.deleteDocument, { id: documents[0]! })
  expect(await f.t.run(ctx => ctx.db.get(documents[0]!))).toBeNull()
  expect((await f.t.run(ctx => ctx.db.get(folderId)))?.referenceScope?.fileIds).toHaveLength(600)
})

test.each(['deleted', 'mismatched'] as const)('Today admission rejects a %s Canvas grant and expires it as authority lost', async corrupt => {
  const { f, checks } = await todayAdmissionFixture(2)
  const broken = checks[0]!
  const affected = (await f.t.run(ctx => ctx.db.get(broken._id)))!
  const attached = await attach(f, affected)
  const opened = (await f.t.run(ctx => ctx.db.get(affected._id)))!
  await f.t.run(ctx => corrupt === 'deleted' ? ctx.db.delete(opened.deliveryGrantId!)
    : ctx.db.patch(opened.deliveryGrantId!, { objectiveId: checks[1]!.objectiveId }))
  const pointers = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(pointers.checks.filter(row => row.state === 'ready').map(row => row.reference)).toEqual([checks[1]!.delayedCheckId])
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.attached.threadId, checkReference: opened.delayedCheckId })
  expect(canvas?.responsePrompt ?? null).toBeNull()
  const delivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
    threadId: attached.attached.threadId, checkReference: opened.delayedCheckId, idempotencyKey: `corrupt_${corrupt}_grant_delivery_12345`,
  })
  expect(delivery.value?.responsePrompt ?? null).toBeNull()
  vi.setSystemTime(opened.closeAt + 1)
  await f.t.mutation(due, { userId, through: Date.now() })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await f.t.run(ctx => ctx.db.get(opened._id))).toMatchObject({ reasonCode: 'system_today_authority_lost_v1' })
}, 30_000)

test('Today admission hides a corrupt Canvas activity from every live path and does not record a miss', async () => {
  const { f, checks: [check] } = await todayAdmissionFixture(1)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : null
  if (!check || !shown || shown.destination.kind !== 'canvas') throw new Error('Expected a live Canvas-bound admission')
  const proof = { assessmentOpportunityId: shown.assessmentOpportunityId, ledgerRevision: shown.ledgerRevision }
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'recorded' })
  const row = (await f.t.run(ctx => ctx.db.get(check._id)))!
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected a bound check')
  const { canvas, studySessionId, sessionRevision } = row.contextPins
  await f.t.run(ctx => ctx.db.patch(canvas.activityId, { inputDigest: 'corrupt-activity-digest' }))
  const after = await f.owner.query(api.learnV2Today.getToday, {})
  expect.soft('admittedChecks' in after ? after.admittedChecks ?? [] : []).toEqual([])
  expect.soft((await f.owner.query(api.learnV2Today.getCheckPointers, {})).checks.map(row => row.reference)).not.toContain(row.delayedCheckId)
  expect.soft(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'unavailable' })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId,
    expectedSessionRevision: sessionRevision, idempotencyKey: 'corrupt_today_activity_1234567890' })).toMatchObject({ kind: 'not_admitted' })
  vi.setSystemTime(row.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_authority_lost_v1' })
  expect(await f.t.run(ctx => getLearnSession(ctx, studySessionId))).toMatchObject({ status: 'cancelled' })
}, 30_000)

test.each(['prompt', 'scoring', 'source', 'support', 'wide_claims'] as const)('Today withholds a check that loses %s integrity after presentation', async failure => {
  const { f, checks: [check] } = await todayAdmissionFixture(1)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : null
  const row = (await f.t.run(ctx => ctx.db.get(check!._id)))!
  if (!shown || row.contextPins.kind !== 'session' || row.assessmentPins.kind !== 'measurement') throw new Error('Expected a live delayed check')
  const { studySessionId, sessionRevision } = row.contextPins
  const pins = row.assessmentPins.itemPins
  const proof = { assessmentOpportunityId: row._id, ledgerRevision: shown.ledgerRevision }
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'recorded' })
  const lesson = await anotherTodayLesson(f)
  const wideClaim = await f.t.run(async ctx => {
    await ctx.db.patch(lesson, { scheduledStartAt: Date.now() })
    if (failure === 'prompt') await ctx.db.patch(pins.itemId, { prompt: 'Changed prompt with an unchanged digest.' })
    else if (failure === 'scoring') await ctx.db.patch(pins.scoringSpecId, { referenceSolution: 'Changed solution with an unchanged digest.' })
    else {
      const claim = (await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q =>
        q.eq('userId', userId).eq('itemId', pins.itemId)).first())!
      if (failure === 'wide_claims') return claim
      const support = (await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_claimId', q =>
        q.eq('userId', userId).eq('claimId', claim._id)).first())!
      if (failure === 'source') await ctx.db.delete(support.sourceSnapshotId)
      else await ctx.db.patch(support._id, { verifierModel: 'changed-support-with-an-unchanged-digest' })
    }
    return null
  })
  if (wideClaim) {
    const { _id, _creationTime, ...fields } = wideClaim
    const text = 'x'.repeat(990 * 1024)
    for (let start = 0; start < 17; start += 4) await f.t.run(async ctx => {
      for (let order = start; order < Math.min(start + 4, 17); order++)
        await ctx.db.insert('learnMeasurementClaims', { ...fields, order: order - 17, claim: text })
    })
  }
  const after = await f.owner.query(api.learnV2Today.getToday, {})
  expect.soft('admittedChecks' in after ? after.admittedChecks ?? [] : []).toEqual([])
  expect.soft('assessment' in after && after.assessment?.kind).not.toBe('check')
  expect.soft((await f.owner.query(api.learnV2Today.getCheckPointers, {})).checks.map(pointer => pointer.reference)).not.toContain(row.delayedCheckId)
  expect.soft(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'unavailable' })
  expect.soft(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId, expectedSessionRevision: sessionRevision,
    idempotencyKey: `withhold_${failure}_check_1234567890` })).toMatchObject({ kind: 'not_admitted' })
  vi.setSystemTime(row.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_authority_lost_v1' })
  expect(await f.t.run(ctx => getLearnSession(ctx, studySessionId))).toMatchObject({ status: 'cancelled' })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', row._id)).order('desc').take(1))
  expect(facts[0]?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_today_authority_lost_v1' })
}, 120_000)

test.each(['foreign_owner', 'wrong_assignment'] as const)('Today reconciliation skips an opportunity with %s', async failure => {
  const { f, checks: [check] } = await todayAdmissionFixture(1)
  const foreignUser = 'https://auth.example.com|other-reconciliation-learner'
  const target = await f.t.run(async ctx => {
    const ledger = (await ctx.db.query('learnMeasurementTodayLedgers').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    const entry = ledger.entries[0]!
    const { _id, _creationTime, ...row } = (await ctx.db.get(check!._id))!
    if (failure === 'foreign_owner') {
      const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...row, userId: foreignUser })
      await ctx.db.patch(ledger._id, { entries: [{ ...entry, opportunityId }] })
      return opportunityId
    }
    const assignment = (await ctx.db.get(entry.assignmentId))!
    const { _id: _assignmentId, _creationTime: _assignmentTime, ...fields } = assignment
    const assignmentId = await ctx.db.insert('learnMeasurementAssignments', { ...fields, assignmentKey: 'wrong-reconciliation-assignment' })
    await ctx.db.patch(ledger._id, { entries: [{ ...entry, assignmentId }] })
    return _id
  })
  const read = () => f.t.run(async ctx => ({ opportunity: await ctx.db.get(target),
    facts: (await Promise.all([userId, foreignUser].map(owner => ctx.db.query('learnMeasurementReportFacts')
      .withIndex('by_userId_and_fact_assessmentOpportunityId', q => q.eq('userId', owner).eq('fact.assessmentOpportunityId', target)).take(16)))).flat(),
  }))
  const before = await read()
  const lesson = await anotherTodayLesson(f)
  await f.t.run(ctx => ctx.db.patch(lesson, { scheduledStartAt: Date.now() }))
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: lesson, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: `reconcile_${failure}_1234567890` })).toMatchObject({ status: 'in_progress' })
  expect(await read()).toEqual(before)
}, 120_000)

test.each([false, true])('Today admission cannot count playability across a Learn shutdown observed after close=%s', async observedAfterClose => {
  const { f, checks: [check] } = await todayAdmissionFixture(1)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : null
  if (!check || !shown) throw new Error('Expected a live admission')
  const proof = { assessmentOpportunityId: shown.assessmentOpportunityId, ledgerRevision: shown.ledgerRevision }
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'recorded' })
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  const observedAt = (observedAfterClose ? check.closeAt : check.openAt) + 60_000
  vi.setSystemTime(check.openAt + 60_000)
  vi.stubEnv('LEARN_V2_ENABLED', 'false')
  vi.setSystemTime(observedAt)
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  vi.setSystemTime(observedAt + 60_000)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({
    status: observedAfterClose ? 'unavailable' : 'recorded',
  })
  vi.setSystemTime(Math.max(Date.now(), check.closeAt))
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_authority_lost_v1' })
}, 30_000)

test.each([-60_000, -1, 0, 1])('Today records an operator pause %s ms from the deadline only when it is in the window', async offset => {
  const { f, checks: [check] } = await todayAdmissionFixture(1)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : null
  if (!check || !shown) throw new Error('Expected a live admission')
  const proof = { assessmentOpportunityId: shown.assessmentOpportunityId, ledgerRevision: shown.ledgerRevision }
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'recorded' })
  await seedCompleteCoverage(f, check)
  const generationId = (await readTodayDomainState(f, check)).ledger?.entries[0]?.availabilityGenerationId
  if (!generationId) throw new Error('Expected a pinned availability generation')
  const pausedAt = check.closeAt + offset
  vi.setSystemTime(pausedAt)
  const setAvailability = internal.learnV2Access.setTodayDeliveryAvailability
  expect(await f.t.mutation(setAvailability, { enabled: false })).toEqual({ enabled: false })
  const availabilityEnds = () => f.t.run(ctx => ctx.db.query('learnMeasurementTodayAvailabilityEnds').withIndex('by_generationId', q =>
    q.eq('generationId', generationId)).take(2))
  const firstPause = await availabilityEnds()
  expect(firstPause).toMatchObject([{ generationId, effectiveAt: pausedAt }])
  expect(await f.t.mutation(setAvailability, { enabled: false })).toEqual({ enabled: false })
  expect(await availabilityEnds()).toEqual(firstPause)
  expect(await f.t.run(ctx => ctx.db.get(generationId))).toMatchObject({ endedAt: pausedAt, operatorPaused: true })
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, proof)).toEqual({ status: 'unavailable' })
  expect(await f.t.mutation(setAvailability, { enabled: true })).toEqual({ enabled: true })
  vi.setSystemTime(Math.max(pausedAt, check.closeAt))
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ phase: 'abandoned',
    reasonCode: offset >= 0 ? 'missed_window' : 'system_today_authority_lost_v1' })
}, 30_000)

test.each(['pause', 'worker'] as const)('%s first freezes the same outcome at the exclusive deadline', async first => {
  const { f, check } = await presentedTodayCheck('today', 4)
  await sampleTodayWindow(f, check, async () => {})
  vi.setSystemTime(check.closeAt)
  const pause = () => f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })
  if (first === 'pause') await pause()
  expect(await processTodayClose(f, check)).toBeNull()
  const outcome = (await readTodayDomainState(f, check)).row.todayWindowOutcome
  expect(outcome).toEqual({ closedAt: check.closeAt, reasonCode: 'missed_window' })
  if (first === 'worker') await pause()
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual(outcome)
}, 30_000)

test.each([
  ['responses', 'cron'], ['delivery', 'observer'], ['enrollment', 'writer'],
  ['responses', 'presentation'],
] as const)('Today expiry records system loss after %s rollback without complete coverage through the %s', async (capability, observation) => {
  const { f, check } = await presentedTodayCheck()
  const before = await readTodayDomainState(f, check)
  const admission = before.ledger?.entries.find(entry => entry.opportunityId === check._id)
  expect(admission?.availabilityGenerationId).toBeDefined()
  vi.setSystemTime(check.openAt + 60_000)
  policy[capability] = false
  if (observation === 'cron') await runLearnDueCron(f.t)
  else if (observation === 'observer') await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  else if (observation === 'presentation') expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
    assessmentOpportunityId: check._id, ledgerRevision: admission!.revision,
  })).toEqual({ status: 'disabled' })
  else expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: true })).toEqual({ enabled: false })
  policy[capability] = true
  vi.setSystemTime(check.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ phase: 'abandoned', todayAdmission: 'closed', reasonCode: 'system_today_authority_lost_v1' })
  expect(after.ledger?.entries.some(entry => entry.opportunityId === check._id)).toBe(false)
  expect(await f.t.run(ctx => ctx.db.get(admission!.authorityId))).toBeNull()
  expect(after.facts.at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_today_authority_lost_v1' })
}, 30_000)

test.each(['folder', 'account'] as const)('%s cleanup releases an admission in the batch that deletes its opportunity during rollback', async scope => {
  const { f, checks: [removed] } = await todayAdmissionFixture(1, undefined, 'today')
  const before = await readTodayDomainState(f, removed!)
  const { folderId } = (await f.t.run(ctx => ctx.db.get(removed!.learningVoidId)))!
  const authorityId = before.ledger?.entries.find(entry => entry.opportunityId === removed!._id)?.authorityId
  expect(authorityId).toBeDefined()
  const sessionId = before.session!._id
  const compactId = (await f.t.run(ctx => ctx.db.query('learnSessionStates').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique()))!._id
  policy.responses = false
  if (scope === 'folder') await f.owner.mutation(api.folders.deleteFolder, { id: folderId })
  else await f.owner.mutation(internal.accountDeletion.deleteCurrentUser, {})
  for (let batch = 0; batch < 100; batch++) {
    const after = await f.t.mutation(async ctx => {
      if (scope === 'folder') await ctx.runMutation(internal.learnV2Retention.deleteFolderFoundation, { userId, folderId })
      else await ctx.runMutation(internal.accountDeletion.runDeletionBatch, { userId })
      return { row: await ctx.db.get(removed!._id), authority: await ctx.db.get(authorityId!),
        session: await ctx.db.get(sessionId), compact: await ctx.db.get(compactId),
        ledger: await ctx.db.query('learnMeasurementTodayLedgers').withIndex('by_userId', q => q.eq('userId', userId)).unique() }
    })
    if (scope === 'account') expect(after.compact === null).toBe(after.session === null)
    if (after.row) continue
    expect(after.authority).toBeNull()
    expect(after.ledger?.entries ?? []).toEqual([])
    if (scope === 'account' && after.session) continue
    return
  }
  throw new Error('Expected scheduled cleanup to delete the opportunity')
}, 60_000)

test.each(['folder', 'account'] as const)('%s deletion commits a prefix before the legacy check read limit', async scope => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const { row, session } = await readTodayDomainState(f, check)
  if (!session || row.contextPins.kind !== 'session') throw new Error('Expected a delayed session')
  const pins = row.contextPins
  const folderId = (await f.t.run(ctx => ctx.db.get(row.learningVoidId)))!.folderId
  const legacy = await f.t.run(async ctx => {
    const { _id: _sessionId, _creationTime: _sessionCreated, hasCompactState: _compact, ...sessionFields } = session
    const { _id: _contentId, _creationTime: _contentCreated, ...contentFields } = (await ctx.db.get(pins.sessionContentId))!
    const { _id: _opportunityId, _creationTime: _opportunityCreated, todayAdmission: _admission, ...opportunityFields } = row
    const references = []
    for (let index = 0; index < 6; index++) {
      const sessionId = await ctx.db.insert('studySessions', { ...sessionFields, auditReasonCode: 'x'.repeat(990 * 1024) })
      const contentId = await ctx.db.insert('sessionContent', { ...contentFields, studySessionId: sessionId })
      const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...opportunityFields,
        delayedCheckId: `legacy-deletion-${index}`, contextPins: { ...pins, studySessionId: sessionId, sessionContentId: contentId } })
      await ctx.db.patch(sessionId, { assessmentOpportunityId: opportunityId })
      await ctx.db.patch(contentId, { assessmentOpportunityId: opportunityId })
      references.push({ sessionId, opportunityId })
    }
    return references
  })
  if (scope === 'folder') await f.owner.mutation(api.folders.deleteFolder, { id: folderId })
  else await f.owner.mutation(internal.accountDeletion.deleteCurrentUser, {})
  let observedPrefix = false
  for (let batch = 0; batch < 160; batch++) {
    if (scope === 'folder') await f.t.mutation(internal.learnV2Retention.deleteFolderFoundation, { userId, folderId })
    else await f.t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    const remaining = await f.t.run(async ctx => ({
      opportunities: (await Promise.all(legacy.map(({ opportunityId }) => ctx.db.get(opportunityId)))).filter(Boolean).length,
      sessions: (await Promise.all(legacy.map(({ sessionId }) => ctx.db.get(sessionId)))).filter(Boolean).length,
    }))
    if (remaining.opportunities > 0 && remaining.opportunities < legacy.length) observedPrefix = true
    if (!remaining.opportunities && !remaining.sessions) {
      expect(observedPrefix).toBe(true)
      return
    }
  }
  throw new Error('Legacy checks were not deleted')
}, 60_000)

test.each(['addressed', 'bulk'] as const)('responses-off %s expiry closes a verified ungranted delayed check as system loss', async expiry => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const { ledger, row, session } = await readTodayDomainState(f, check)
  await f.t.run(async ctx => {
    await ctx.db.patch(row._id, { todayAdmission: undefined, workPlanPinId: undefined })
    await ctx.db.delete(row.workPlanPinId!)
    await ctx.db.delete(ledger!.entries[0]!.authorityId)
    await ctx.db.delete(ledger!._id)
  })
  policy.responses = false
  vi.setSystemTime(row.closeAt + 1)
  if (expiry === 'addressed') expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, {
    studySessionId: session!._id, expectedSessionRevision: session!.revision, idempotencyKey: 'legacy_addressed_expiry_12345',
  })).toMatchObject({ status: 'unavailable' })
  else expect(await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
    learningVoidId: row.learningVoidId, idempotencyKey: 'legacy_bulk_expiry_12345',
  })).toEqual({ missedSessionIds: [f.graph.studySessionId] })
  expect(await f.t.run(ctx => getLearnSession(ctx, session!._id))).toMatchObject({
    status: 'cancelled', revision: session!.revision,
  })
  const closed = await f.t.run(ctx => ctx.db.get(row._id))
  expect(closed).toMatchObject({ phase: 'abandoned', todayAdmission: 'closed', todayWindowOutcome: { closedAt: row.closeAt } })
  expect(closed?.todayWindowOutcome?.reasonCode).not.toBe('missed_window')
})

test.each([false, true])('deleting a document with no affected admission keeps the original scheduled work (responses=%s)', async enabled => {
  policy.responses = enabled
  const f = await fixture()
  const id = await f.t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Unrelated document deletion', documentCount: 1 })
    return await ctx.db.insert('documents', { userId, folderId, filename: 'unrelated.txt', fileSize: 1, status: 'failed' })
  })
  const metrics = await f.owner.mutation(async ctx => {
    await ctx.runMutation(api.documents.deleteDocument, { id })
    return await ctx.meta.getTransactionMetrics()
  })
  expect(metrics.functionsScheduled.used).toBe(2)
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await f.t.run(ctx => ctx.db.get(id))).toBeNull()
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
    q.eq('userId', userId).eq('kind', 'today_authority')).first())).toBeNull()
})

test('a check admitted after a shutdown during its window stays playable and expires as system loss', async () => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1)
  vi.setSystemTime(check!.openAt - 1)
  expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: true })).toEqual({ enabled: true })
  vi.setSystemTime(check!.openAt + 60_000)
  policy.responses = false
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  policy.responses = true
  await processTodayWork(f, check!, 'open')
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : null
  expect(shown?.assessmentOpportunityId).toBe(check!._id)
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
    assessmentOpportunityId: shown!.assessmentOpportunityId, ledgerRevision: shown!.ledgerRevision,
  })).toEqual({ status: 'recorded' })
  vi.setSystemTime(check!.closeAt)
  expect(await processTodayClose(f, check!)).toBeNull()
  expect((await readTodayDomainState(f, check!)).row).toMatchObject({
    phase: 'abandoned', todayAdmission: 'closed', reasonCode: 'system_today_authority_lost_v1',
  })
}, 30_000)

test('temporary document status loss journals Today authority while responses are off', async () => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1, undefined, {
    inventory: { claims: 3, supports: 1, sources: 3, backingDocuments: true },
  })
  vi.setSystemTime(check!.openAt)
  await processTodayWork(f, check!, 'open')
  const { ledger } = await readTodayDomainState(f, check!)
  const authority = await f.t.run(ctx => ctx.db.get(ledger!.entries[0]!.authorityId))
  const document = await f.t.run(async ctx => (await ctx.db.query('documents').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
    .find(row => authority?.dependencyKeys.includes(row._id)))
  expect(document?.status).toBe('success')
  policy.responses = false
  await f.t.mutation(internal.documents.updateDocumentStatus, { id: document!._id, status: 'failed' })
  await f.t.mutation(internal.documents.updateDocumentStatus, { id: document!._id, status: 'success' })
  policy.responses = true
  const pointers = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(pointers.checks.map(row => row.reference)).not.toContain(check!.delayedCheckId)
  await runLearnDueCron(f.t)
  expect((await readTodayDomainState(f, check!)).row).toMatchObject({
    todayAdmission: 'closed', phase: 'cancelled', reasonCode: 'system_today_authority_lost_v1',
  })
})

test('rollback indexing records one interruption for the stored document authority on replay', async () => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1, 'today', {
    windowMinutes: 4, inventory: { claims: 3, supports: 1, sources: 3, backingDocuments: true },
  })
  vi.setSystemTime(check!.openAt)
  await processTodayWork(f, check!, 'open')
  const { ledger } = await readTodayDomainState(f, check!)
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
    assessmentOpportunityId: check!._id, ledgerRevision: ledger!.entries[0]!.revision,
  })).toEqual({ status: 'recorded' })
  const pinned = await f.t.run(async ctx => {
    const authority = (await ctx.db.get(ledger!.entries[0]!.authorityId))!
    return (await ctx.db.query('documents').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
      .find(row => authority.dependencyKeys.includes(row._id))!
  })
  expect(pinned.hasTodayAuthorities).toBe(true)
  await sampleTodayWindow(f, check!, () => duringTodayGateOutage('responses', async () => {
    const index = () => f.t.mutation(internal.documents.updateDocumentStatus, { id: pinned._id, status: 'indexing' })
    const observations = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_indexingDocumentId_and_dueAt', q =>
      q.eq('userId', pinned.userId).eq('indexingDocumentId', pinned._id)).take(2))
    await index()
    const first = await observations()
    expect(first).toMatchObject([{ kind: 'today_dependency', dueAt: Date.now() }])
    vi.setSystemTime(Date.now() + 1)
    await index()
    expect(await observations()).toEqual(first)
    await f.t.mutation(internal.documents.updateDocumentStatus, { id: pinned._id, status: 'success' })
  }))
  await processTodayClose(f, check!)
  expect((await readTodayDomainState(f, check!)).row.todayWindowOutcome).toEqual({ closedAt: check!.closeAt, reasonCode: 'system_today_authority_lost_v1' })
})

test.each([false, true])('seventeen unrelated document changes cannot interfere with a Today grant (affected=%s)', async affected => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1, 'today', {
    inventory: { claims: 3, supports: 1, sources: 3, backingDocuments: true },
  })
  vi.setSystemTime(check!.openAt)
  await processTodayWork(f, check!, 'open')
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : null
  expect(shown?.assessmentOpportunityId).toBe(check!._id)
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
    assessmentOpportunityId: shown!.assessmentOpportunityId, ledgerRevision: shown!.ledgerRevision,
  })).toEqual({ status: 'recorded' })
  await seedCompleteCoverage(f, check!)
  const { row, ledger } = await readTodayDomainState(f, check!)
  const { unrelated, pinned } = await f.t.run(async ctx => {
    const authority = (await ctx.db.get(ledger!.entries[0]!.authorityId))!
    const pinned = (await ctx.db.query('documents').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
      .find(document => authority.dependencyKeys.includes(document._id))
    if (!pinned) throw new Error('Expected a pinned document')
    const folderId = await ctx.db.insert('folders', { userId, name: 'Unrelated documents', documentCount: 17 })
    const unrelated = []
    for (let index = 0; index < 17; index++) unrelated.push(await ctx.db.insert('documents', {
      userId, folderId, filename: `unrelated-${index}.txt`, fileSize: 1, status: 'success',
    }))
    return { unrelated, pinned }
  })
  for (const id of unrelated) await f.t.mutation(internal.documents.updateDocumentStatus, { id, status: 'failed' })
  if (affected) {
    await f.t.mutation(internal.documents.updateDocumentStatus, { id: pinned._id, status: 'failed' })
    await f.t.mutation(internal.documents.updateDocumentStatus, { id: pinned._id, status: 'success' })
  }
  const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
    q.eq('userId', userId).eq('kind', 'today_authority')).take(20))
  const changedDocuments = new Set<string>([...unrelated, ...(affected ? [pinned._id] : [])])
  expect(pending.filter(work => work.todayAuthorityChange?.keys.some(key => changedDocuments.has(key))))
    .toHaveLength(changedDocuments.size)
  const args = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id, expectedRevision: row.revision,
    idempotencyKey: 'document_journal_today_grant_12345' }
  if (affected) await expect(f.owner.mutation(async ctx => {
    expect(await ctx.runMutation(api.learnV2Assessments.grantAssessmentDelivery, args)).toMatchObject({
      status: 'unavailable', reasonCodes: ['assessment_unavailable'],
    })
    throw new Error('Discard the grant transaction')
  })).rejects.toThrow('Discard the grant transaction')
  else expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, args)).toMatchObject({ status: 'granted' })
  await runLearnDueCron(f.t)
  vi.setSystemTime(check!.closeAt)
  await runLearnDueCron(f.t)
  const after = await readTodayDomainState(f, check!)
  const reasonCode = affected ? 'system_today_authority_lost_v1' : 'missed_window'
  expect(after.row).toMatchObject({ todayAdmission: 'closed', reasonCode })
  expect(after.facts.at(-1)?.fact).toMatchObject({ reasonCode })
  expect(after.ledger?.entries.map(entry => entry.opportunityId)).not.toContain(check!._id)
}, 30_000)

test('Canvas attachment and Today pointers survive nineteen large historical reflow revisions', async () => {
  vi.setSystemTime(NOW - 8 * 60 * 60_000)
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  const { studySessionId, sessionRevision } = cold.contextPins
  vi.setSystemTime(Date.now() + 31 * 60_000)
  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  const history = []
  let head = f.graph.studyPlanRevisionId
  for (let index = 0; index < 19; index++) {
    history.push(head)
    head = await f.t.run(ctx => seedPreDeferralReflow(ctx, head, Date.now()))
  }
  const snapshot = JSON.stringify({ padding: 'x'.repeat(920_000) })
  for (const id of history) await f.t.run(ctx => ctx.db.patch(id, { resultSnapshot: snapshot }))
  const pointerRead = await f.owner.query(async ctx => ({
    page: await ctx.runQuery(api.learnV2Today.getCheckPointers, {}), metrics: await ctx.meta.getTransactionMetrics(),
  })).catch((error: unknown) => ({ error: String(error) }))
  expect.soft(pointerRead).toMatchObject({ page: { checks: [expect.objectContaining({ reference: cold.delayedCheckId, state: 'ready' })] } })
  const attachment = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId,
      expectedSessionRevision: sessionRevision, idempotencyKey: 'wide_canvas_attach_1234567890' }), metrics: await ctx.meta.getTransactionMetrics(),
  })).catch((error: unknown) => ({ error: String(error) }))
  expect(attachment).toMatchObject({ result: { kind: 'attached' } })
  for (const result of [pointerRead, attachment]) {
    if (!('metrics' in result)) throw new Error(result.error)
    const { bytesRead, documentsRead, databaseQueries } = result.metrics
    expect(bytesRead.used).toBeLessThan(3 * 1024 * 1024)
    expect(documentsRead.used).toBeLessThan(600)
    expect(databaseQueries.used).toBeLessThan(600)
    console.info('wide-reflow-budget', { bytes: bytesRead.used, documents: documentsRead.used, ranges: databaseQueries.used })
  }
  await expect(f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
    expectedPlanRecordRevision: 1, idempotencyKey: 'wide_canvas_final_reflow_1234567890' }))
    .resolves.toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
}, 60_000)

test('broken carries leave room for 128 ordinary Today candidates and true overflow keeps admitted checks', async () => {
  const { f, checks: [check] } = await todayAdmissionFixture(1)
  const ordinary = { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId,
    status: 'planned' as const, revision: 1, scheduledStartAt: Date.now() + 86_400_000 }
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...plan } = (await ctx.db.get(f.graph.studyPlanRevisionId))!
    const stale = await ctx.db.insert('studyPlanRevisions', { ...plan, status: 'superseded', recordRevision: 2 })
    for (let index = 0; index < 40; index++) await ctx.db.insert('studySessions', { ...ordinary, studyPlanRevisionId: stale,
      status: 'in_progress', carriedPlanRevisionId: _id, assessmentPurpose: 'independent_application',
      assessmentOpportunityId: check!._id, canvasColdCheckId: check!._id,
      startedSessionContentId: f.contentId, startedSessionContentRevision: 1 })
    await ctx.db.patch(f.graph.studySessionId, { status: 'planned', scheduledStartAt: Date.now(), scheduledEndAt: undefined })
    for (let index = 0; index < 127; index++) await ctx.db.insert('studySessions', ordinary)
  })
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const admittedChecks = [expect.objectContaining({ reference: check!.delayedCheckId, state: 'ready' })]
  expect.soft(today).toMatchObject({ status: 'pending', sessionId: f.graph.studySessionId, admittedChecks })
  await f.t.run(ctx => ctx.db.insert('studySessions', ordinary))
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'blocked', reason: 'today_plan_capacity',
    planRoute: '/app/learn?legacy=v2', admittedChecks, checkPointers: { checks: expect.arrayContaining(admittedChecks) } })
}, 30_000)

test('Today shows the plan fallback beside a native admission only after it verifies overflow', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const admittedChecks = [expect.objectContaining({ assessmentOpportunityId: check._id, primary: true, state: 'ready' })]
  const ordinary = { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId,
    status: 'planned' as const, revision: 1, scheduledStartAt: Date.now() + 86_400_000 }
  await f.t.run(async ctx => {
    await ctx.db.patch(f.graph.studySessionId, ordinary)
    for (let index = 0; index < 127; index++) await ctx.db.insert('studySessions', ordinary)
  })
  const withinCapacity = await f.owner.query(api.learnV2Today.getToday, {})
  expect(withinCapacity).toMatchObject({ status: 'ready', admittedChecks })
  expect(withinCapacity).not.toHaveProperty('planRoute')
  await f.t.run(ctx => ctx.db.insert('studySessions', ordinary))
  const overflow = await f.owner.query(api.learnV2Today.getToday, {})
  expect(overflow).toMatchObject({ status: 'ready', reason: 'today_plan_capacity', admittedChecks, planRoute: '/app/learn?legacy=v2' })
  expect(overflow).not.toHaveProperty('planIncomplete')

  const partial = await f.owner.query(ctx => ctx.runQuery(api.learnV2Today.getToday, {}, { transactionLimits: { documentsRead: 125 } }))
  expect(partial).toMatchObject({ status: 'ready', admittedChecks, planIncomplete: true })
  expect(partial).not.toHaveProperty('planRoute')
}, 30_000)

test.each(['before_open', 'after_capacity'] as const)('Today expiry preserves family retirement %s', async when => {
  const retire = async (f: Awaited<ReturnType<typeof fixture>>, row: Doc<'learnAssessmentOpportunities'>) => {
    if (row.assessmentPins.kind !== 'measurement') throw new Error('Expected a measurement item')
    const { familyId } = row.assessmentPins.itemPins
    const family = (await f.t.run(ctx => ctx.db.get(familyId)))!
    const retireFamily = () => f.t.mutation(invalidateFamily, { tokenIdentifier: userId, familyId,
      expectedRecordRevision: family.recordRevision, reasonCode: 'retired' })
    await retireFamily()
    const evidence = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_invalidatedFamilyId_and_dueAt', q =>
      q.eq('userId', userId).eq('invalidatedFamilyId', familyId)).take(2))
    const first = await evidence()
    expect(first).toMatchObject([{ kind: 'today_dependency' }])
    await expect(retireFamily()).rejects.toThrow('family_revision_conflict')
    expect(await evidence()).toEqual(first)
  }
  const { f, checks } = await todayAdmissionFixture(when === 'before_open' ? 1 : 9, when === 'before_open'
    ? async (f, [check]) => await retire(f, check!) : undefined)
  const check = checks.at(-1)!
  if (when === 'after_capacity') {
    expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ todayAdmission: 'waiting', todayCapacityWaited: true })
    await retire(f, check)
  } else expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ todayAdmission: 'deferred', reasonCode: 'family_quarantined' })
  vi.setSystemTime(check.closeAt)
  await runLearnDueCron(f.t)
  const details = { reasonCode: 'system_today_family_quarantined_v1' }
  expect.soft(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ phase: 'abandoned', ...details })
  const terminal = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', check._id)).order('desc').first())
  expect(terminal?.fact).toMatchObject({ status: 'abandoned', ...details })
}, 90_000)

async function presentedTodayCheck(surface?: 'canvas' | 'today', windowMinutes?: number, inventory?: NonNullable<Parameters<typeof timingFixture>[0]>['inventory']) {
  const { f, checks } = await todayAdmissionFixture(1, undefined, surface, windowMinutes, inventory)
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  const shown = 'admittedChecks' in today ? today.admittedChecks?.[0] : undefined
  if (!shown) throw new Error('Expected a live check')
  expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
    assessmentOpportunityId: shown.assessmentOpportunityId, ledgerRevision: shown.ledgerRevision,
  })).toEqual({ status: 'recorded' })
  return { f, check: checks[0]! }
}

async function seedCompleteCoverage(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>) {
  const { ledger } = await readTodayDomainState(f, check)
  const entry = ledger?.entries.find(entry => entry.opportunityId === check._id)
  if (!entry) throw new Error('Expected Today availability pins')
  await f.t.run(ctx => ctx.db.insert('learnMeasurementTodayCoverage', {
    startedAt: check.openAt, endsAt: check.closeAt - 1, allGatesOn: true, protocolDigest: entry.protocolDigest,
    surface: entry.surface === 'canvas' ? 'canvas' : undefined, canvasGateDigest: entry.canvasGateDigest, canvasSubject: entry.canvasSubject,
  }))
}

function readTodayWindowEvents(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>) {
  return f.t.run(ctx => ctx.db.query('learnMeasurementTodayWindowEvents').withIndex('by_userId_and_opportunityId_and_kind_and_effectiveAt', q =>
    q.eq('userId', userId).eq('opportunityId', check._id)).take(24))
}

test('registered admission, presentation, coverage, reflow and revocation replays keep the first journal entries', async () => {
  const { f, checks: [check] } = await pendingTodayAdmissionFixture(1, 'today', { windowMinutes: 4 })
  vi.setSystemTime(check!.openAt)
  const open = await f.t.run(ctx => leaseTodayWork(ctx, check!, 'open'))
  await f.t.mutation(processDue, open)
  const admitted = await readTodayWindowEvents(f, check!)
  expect(admitted).toMatchObject([{ kind: 'admitted' }])
  await f.t.mutation(processDue, open)
  expect(await readTodayWindowEvents(f, check!)).toEqual(admitted)

  const { ledger } = await readTodayDomainState(f, check!)
  const receipt = { assessmentOpportunityId: check!._id, ledgerRevision: ledger!.entries[0]!.revision }
  const presented = () => f.owner.mutation(api.learnV2Today.recordCheckPresentation, receipt)
  expect(await presented()).toEqual({ status: 'recorded' })
  const presentation = await readTodayWindowEvents(f, check!)
  expect(presentation.map(event => event.kind)).toEqual(['admitted', 'presented'])
  expect(await presented()).toEqual({ status: 'recorded' })
  expect(await readTodayWindowEvents(f, check!)).toEqual(presentation)

  const observe = () => f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  const observations = () => f.t.run(ctx => ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_endsAt', q =>
    q.eq('endsAt', check!.openAt)).take(64))
  await observe()
  const sample = await observations()
  expect(sample.length).toBeGreaterThan(0)
  await observe()
  expect(await observations()).toEqual(sample)

  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  const reflow = () => f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'today_journal_reflow_replay_12345' })
  const deferred = await reflow()
  expect(deferred).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const lineage = await readTodayWindowEvents(f, check!)
  expect(lineage).toEqual(presentation)
  expect(await reflow()).toEqual(deferred)
  expect(await readTodayWindowEvents(f, check!)).toEqual(lineage)

  const revoke = () => f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  await revoke()
  const interruption = await readTodayWindowEvents(f, check!)
  expect(interruption.map(event => event.kind)).toEqual(['admitted', 'interrupted', 'presented'])
  vi.setSystemTime(Date.now() + 1)
  await revoke()
  expect(await readTodayWindowEvents(f, check!)).toEqual(interruption)
}, 30_000)

test('a refused grant retry shares the first pending interruption and its journal entry', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const { row } = await readTodayDomainState(f, check)
  const grant = () => f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
    version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id, expectedRevision: row.revision,
    idempotencyKey: 'today_journal_refused_grant_replay_12345',
  })
  await duringTodayGateOutage('CLOUDFLARE_AI_GATEWAY_ID', async () => {
    vi.setSystemTime(check.openAt + 1)
    expect(await grant()).toMatchObject({ status: 'unavailable' })
    const first = await readTodayWindowEvents(f, check)
    expect(first).toContainEqual(expect.objectContaining({ kind: 'interrupted', cause: 'delivery', effectiveAt: Date.now() }))
    vi.setSystemTime(Date.now() + 1)
    expect(await grant()).toMatchObject({ status: 'unavailable' })
    expect(await readTodayWindowEvents(f, check)).toEqual(first)
    const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
      q.eq('userId', userId).eq('kind', 'today_authority')).take(8))
    expect(pending).toMatchObject([{ todayDeliveryInterrupted: true, assessmentOpportunityId: check._id, dueAt: check.openAt + 1 }])
    await runLearnDueCron(f.t)
    expect(await grant()).toMatchObject({ status: 'unavailable' })
    expect(await readTodayWindowEvents(f, check)).toEqual(first)
  })
}, 30_000)

test.each(['canvas', 'today'] as const)('an incomplete %s submission leaves no refusal or receipt and retries with the same key', async surface => {
  const { f, check } = await presentedTodayCheck(surface)
  let submit
  if (surface === 'canvas') {
    const { stage } = await attach(f, check, true)
    submit = (bytesRead?: number) => f.owner.mutation(ctx => ctx.runMutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage,
      bytesRead ? { transactionLimits: { bytesRead } } : undefined))
  } else {
    const ready = (await f.t.run(ctx => ctx.db.get(check._id)))!
    if (ready.contextPins.kind !== 'session') throw new Error('Expected native Today pins')
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: ready.contextPins.studySessionId,
      expectedSessionRevision: ready.contextPins.sessionRevision, expectedContentRevision: ready.contextPins.contentRevision,
      idempotencyKey: 'native_today_retry_start_12345', entryPoint: 'today' })).toMatchObject({ deliveryGrant: { status: 'granted' } })
    const opened = (await f.t.run(ctx => ctx.db.get(check._id)))!
    const args = { submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'native_today_retry_submit_12345',
      response: { target: { assessmentOpportunityId: check._id }, expectedRevision: opened.revision,
        payload: { kind: 'text' as const, text: 'A saved learner answer.' } } } }
    submit = (bytesRead?: number) => f.owner.mutation(ctx => ctx.runMutation(api.learnV2Mastery.acceptMasterySubmission, args,
      bytesRead ? { transactionLimits: { bytesRead } } : undefined))
  }
  const getReceipts = () => f.t.run(ctx => ctx.db.query('learnResponseCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).take(10))
  const before = await readTodayDomainState(f, check)
  const receipts = await getReceipts()
  expect.soft(await submit(6 * 1024 * 1024)).toMatchObject({ kind: 'retryable', reasonCode: 'verification_incomplete' })
  expect(await readTodayDomainState(f, check)).toEqual(before)
  expect(await getReceipts()).toEqual(receipts)
  expect(await submit()).toMatchObject({ kind: 'accepted' })
}, 60_000)

async function processTodayWork(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>, edge: 'open' | 'close', bytesRead?: number) {
  const work = await f.t.run(ctx => leaseTodayWork(ctx, check, edge))
  const metrics = await f.t.mutation(async ctx => {
    await ctx.runMutation(processDue, work, bytesRead === undefined ? undefined : { transactionLimits: { bytesRead } })
    return await ctx.meta.getTransactionMetrics()
  })
  expect(metrics.bytesRead.remaining).toBeGreaterThan(0)
  return { row: await f.t.run(ctx => ctx.db.get(work.workId)), metrics }
}

async function leaseTodayWork(ctx: MutationCtx, check: Doc<'learnAssessmentOpportunities'>, edge: 'open' | 'close') {
  const row = (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', userId).eq('key', `${check._id}:${edge}`)).unique())!
  const generation = row.generation + 1
  await ctx.db.patch(row._id, { inFlight: true, generation })
  return { userId, workId: row._id, generation }
}

async function processTodayClose(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>, bytesRead?: number) {
  return (await processTodayWork(f, check, 'close', bytesRead)).row
}

test('a recovered Today close verifies after four incomplete attempts', async () => {
  const { f, check } = await presentedTodayCheck()
  await seedCompleteCoverage(f, check)
  const before = await readTodayDomainState(f, check)
  vi.setSystemTime(check.closeAt)
  for (let attempt = 1; attempt <= 4; attempt++) {
    expect(await processTodayClose(f, check, 2.5 * 1024 * 1024)).toMatchObject({ state: 'pending', incompleteChecks: attempt })
    expect(await readTodayDomainState(f, check)).toEqual(before)
  }
  expect(await processTodayClose(f, check)).toBeNull()
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ phase: 'abandoned', reasonCode: 'missed_window',
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode: 'missed_window' } })
  expect(after.ledger?.entries).toEqual([])
}, 60_000)

test('a budget-bound Today close leaves domain facts untouched until the system-side retry horizon', async () => {
  const { f, check } = await presentedTodayCheck()
  const before = await readTodayDomainState(f, check)
  const runClose = () => processTodayClose(f, check, 2.5 * 1024 * 1024)
  vi.setSystemTime(check.closeAt)
  expect(await runClose()).toMatchObject({ state: 'pending', incompleteChecks: 1, inFlight: false })
  expect(await readTodayDomainState(f, check)).toEqual(before)
  vi.setSystemTime(check.closeAt + 24 * 3_600_000)
  expect(await runClose()).toMatchObject({ state: 'pending', todayVerificationExhausted: true })
  expect(await readTodayDomainState(f, check)).toEqual(before)
  expect(await processTodayClose(f, check)).toBeNull()
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_unavailable_v1',
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode: 'system_today_unavailable_v1' } })
  expect(after.row.todayCapacityWaited).toBeUndefined()
  expect(after.facts.filter(row => row.fact.kind === 'opportunity' && row.fact.status === 'abandoned').map(row => row.fact))
    .toEqual([expect.objectContaining({ reasonCode: 'system_today_unavailable_v1' })])
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await readTodayDomainState(f, check)).toMatchObject({ row: after.row, facts: after.facts })
}, 60_000)

test('a pending authority change closes the stored ledger admission after responses roll back', async () => {
  const { f, check } = await presentedTodayCheck()
  const before = await readTodayDomainState(f, check)
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  policy.responses = false
  await runLearnDueCron(f.t)
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ todayAdmission: 'closed', phase: 'cancelled', reasonCode: 'system_today_authority_lost_v1' })
  expect(after.ledger?.entries).toEqual([])
  expect(after.facts.at(-1)?.fact).toMatchObject({ status: 'cancelled', reasonCode: 'system_today_authority_lost_v1' })
  expect(await f.t.run(ctx => getLearnSession(ctx, before.session!._id))).toMatchObject({ status: 'cancelled' })
}, 60_000)

test('entitlement revocation commits after maximum-width prior reads and closes outside that transaction', async () => {
  const { f, check } = await presentedTodayCheck()
  vi.setSystemTime(check.closeAt + 1)
  const wide = await widePriorReads(f, 15)
  const before = await readTodayDomainState(f, check)
  const result = await f.t.mutation(async ctx => {
    for (const id of wide) await ctx.db.get(id)
    const entitlement = await ctx.runMutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
    return { entitlement, metrics: await ctx.meta.getTransactionMetrics() }
  })
  expect(result.entitlement).toEqual({ enabled: false, updatedAt: Date.now() })
  expect(result.metrics.bytesRead.used).toBeGreaterThan(14 * 1024 * 1024)
  expect(result.metrics.bytesRead.remaining).toBeGreaterThan(0)
  expect(result.metrics.functionsScheduled.used).toBe(0)
  console.info('round-5-budget', 'entitlement revocation after prior reads', result.metrics.bytesRead.used,
    result.metrics.documentsRead.used, result.metrics.databaseQueries.used)
  expect(await readTodayDomainState(f, check)).toEqual(before)
  const user = await f.t.run(ctx => ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())
  expect(user?.learnV2Entitlement).toMatchObject({ enabled: false })
  await runLearnDueCron(f.t)
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_authority_lost_v1',
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1' } })
  expect(after.ledger?.entries).toEqual([])
}, 60_000)

test('restoring entitlement before the worker runs retains the interruption', async () => {
  const { f, check } = await presentedTodayCheck()
  for (const enabled of [false, true])
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled })
  const pointers = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(pointers.checks.map(pointer => pointer.reference)).not.toContain(check.delayedCheckId)
  expect((await readTodayDomainState(f, check)).row.phase).toBe('ready')
  await runLearnDueCron(f.t)
  expect((await readTodayDomainState(f, check)).row).toMatchObject({ phase: 'cancelled', reasonCode: 'system_today_authority_lost_v1' })
}, 60_000)

test('an answer attempted before start does not excuse a presented Today check', async () => {
  const { f, check } = await presentedTodayCheck()
  const row = (await f.t.run(ctx => ctx.db.get(check._id)))!
  expect(row.phase).toBe('ready')
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected Canvas binding')
  const { activityId } = row.contextPins.canvas
  const activity = (await f.t.run(ctx => ctx.db.get(activityId)))!
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    threadId: row.contextPins.canvas.threadId, activityId: activity.activityId, studySessionId: row.contextPins.studySessionId,
    expectedRevision: row.contextPins.canvas.threadRevision, expectedSessionRevision: row.contextPins.sessionRevision,
    idempotencyKey: 'answer_before_today_start_12345', response: 'An early answer.', confidence: 3,
  })).toMatchObject({ kind: 'rejected' })
  await seedCompleteCoverage(f, check)
  vi.setSystemTime(check.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  const expired = await f.t.run(ctx => ctx.db.get(check._id))
  expect(expired?.todaySystemRefusal).toBeUndefined()
  expect(expired?.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: 'missed_window' })
})

test.each(['opportunity', 'assignment'] as const)('Today leaves out a session linked to a foreign %s', async foreign => {
  const { f, check } = await presentedTodayCheck()
  const before = await f.owner.query(api.learnV2Today.getToday, {})
  await f.t.run(async ctx => {
    const { _id: _opportunityId, _creationTime: _opportunityTime, ...row } = (await ctx.db.get(check._id))!
    if (row.contextPins.kind !== 'session') throw new Error('Expected session pins')
    const { _id: _assignmentId, _creationTime: _assignmentTime, ...assignment } = (await ctx.db.get(row.assignmentId!))!
    if (assignment.status !== 'admitted') throw new Error('Expected admitted assignment')
    const assignmentId = await ctx.db.insert('learnMeasurementAssignments', { ...assignment, userId: 'foreign-today',
      flow: 'v2_canvas', entryPoint: 'canvas', checkSurface: undefined, assignmentKey: 'foreign-today-assignment' })
    const { _id: _sessionId, _creationTime: _time, hasCompactState: _compact, ...session } =
      (await getLearnSession(ctx, row.contextPins.studySessionId))!
    const assessmentOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...row,
      userId: foreign === 'opportunity' ? 'foreign-today' : userId, assignmentId, todayAdmission: undefined,
      delayedCheckId: 'foreign-today-opportunity', contextPins: { ...row.contextPins, canvas: undefined, checkSurface: undefined } })
    await insertLearnSession(ctx, { ...session, assessmentOpportunityId, status: 'blocked', auditReasonCode: 'foreign-today-canary' })
  })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toEqual(before)
})

test('denied help receipts do not prevent a presented Today check from sealing and surviving expiry', async () => {
  const { f, check } = await presentedTodayCheck()
  const { stage } = await attach(f, check, true)
  for (let request = 0; request < 65; request++) {
    expect(await f.owner.mutation(api.learnV2Assistance.admitHelp, { version: 'learn-v2.help-admission.v1',
      kind: 'chat', scope: { references: [{ kind: 'learning_void', id: check.learningVoidId }] }, idempotencyKey: `denied_today_help_${request}_12345`,
    })).toMatchObject({ status: 'denied', reasonCode: 'test_open' })
  }
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)
  expect(accepted.kind).toBe('accepted')
  vi.setSystemTime(check.closeAt)
  const close = await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
    learningVoidId: check.learningVoidId, idempotencyKey: 'close_today_after_denied_help_12345',
  })
  expect(close.missedSessionIds).not.toContain(stage.studySessionId)
  expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ phase: 'submitted_sealed' })
  expect(await f.t.run(ctx => getLearnSession(ctx, stage.studySessionId))).toMatchObject({ status: 'completed' })
}, 120_000)

test('a system refusal during the window survives recovery and closes as system-missing', async () => {
  const { f, check } = await presentedTodayCheck()
  const { stage } = await attach(f, check, true)
  const row = (await f.t.run(ctx => ctx.db.get(check._id)))!
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected Canvas binding')
  const activityId = row.contextPins.canvas.activityId
  const activity = (await f.t.run(ctx => ctx.db.get(activityId)))!
  await f.t.run(ctx => ctx.db.patch(activityId, { inputDigest: 'temporary-invalid-activity' }))
  const rejected = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)
  expect(rejected).toMatchObject({ kind: 'rejected' })
  const refusal = (await f.t.run(ctx => ctx.db.get(check._id)))?.todaySystemRefusal
  expect(refusal?.refusedAt).toBe(Date.now())
  const journal = await readTodayWindowEvents(f, check)
  expect(journal).toContainEqual(expect.objectContaining({ kind: 'refused', effectiveAt: refusal?.refusedAt }))
  vi.setSystemTime(Date.now() + 1)
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { ...stage, idempotencyKey: 'repeat_system_refusal_12345' })
  expect((await f.t.run(ctx => ctx.db.get(check._id)))?.todaySystemRefusal).toEqual(refusal)
  expect(await readTodayWindowEvents(f, check)).toEqual(journal)
  await f.t.run(ctx => ctx.db.patch(activityId, { inputDigest: activity.inputDigest }))
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ checks: expect.arrayContaining([expect.objectContaining({ reference: check.delayedCheckId })]) })
  vi.setSystemTime(check.closeAt)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_response_refused_v1',
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode: 'system_today_response_refused_v1' } })
  expect(await f.t.run(ctx => getLearnSession(ctx, stage.studySessionId))).toMatchObject({ status: 'cancelled' })
}, 120_000)

async function withdrawDeadlineSource(f: TodayFixture, purgeFirst: boolean) {
  const source = (await f.t.run(ctx => ctx.db.get(f.graph.sourceSnapshotId)))!
  await f.owner.mutation(api.learnV2Sources.markUnavailable, { sourceSnapshotId: source._id, expectedRevision: source.recordRevision!,
    idempotencyKey: 'post_close_source_withdrawal_12345', reason: 'access_lost' })
  if (!purgeFirst) return
  let pending = true
  for (let batch = 0; pending && batch < 16; batch++) {
    ({ pending } = await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId, sourceIdentityId: source.sourceIdentityId, reason: 'access_lost', reportRevokedAt: null,
    }))
  }
  expect(pending).toBe(false)
  await f.t.mutation(internal.learnV2Retention.purgeLegacyObjectiveCopies, {
    userId, sourceSnapshotId: source._id, objectiveId: f.graph.objectiveId,
  })
  expect(await f.t.run(ctx => ctx.db.get(f.graph.sourceExcerptId))).toMatchObject({ evidencePurgedAt: expect.any(Number) })
}

test.each(['close', 'withdrawal', 'purge'] as const)('a post-deadline source withdrawal preserves the outcome with %s first', async first => {
  const { f, check } = await presentedTodayCheck()
  await seedCompleteCoverage(f, check)
  vi.setSystemTime(check.closeAt)
  if (first === 'close') await f.t.mutation(due, { userId, through: Date.now() })
  vi.setSystemTime(check.closeAt + 1)
  await withdrawDeadlineSource(f, first === 'purge')
  if (first === 'purge') {
    if (check.assessmentPins.kind !== 'measurement') throw new Error('Expected an assigned measurement form')
    const pins = check.assessmentPins.itemPins
    const item = await f.t.run(ctx => ctx.db.get(pins.itemId))
    const spec = await f.t.run(ctx => ctx.db.get(pins.scoringSpecId))
    expect(item).toMatchObject({ evidenceStatus: 'evidence_unavailable' })
    expect(item?.prompt).toBeUndefined()
    expect(spec?.payload).toBeUndefined()
  }
  await f.t.mutation(due, { userId, through: Date.now() })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  const reasonCode = 'missed_window'
  expect(await f.t.run(ctx => ctx.db.get(check._id))).toMatchObject({ phase: 'abandoned', reasonCode,
    todayWindowOutcome: { closedAt: check.closeAt, reasonCode } })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId',
    q => q.eq('userId', userId).eq('fact.assessmentOpportunityId', check._id)).order('desc').take(5))
  expect(facts[0]?.fact).toMatchObject({ status: 'abandoned', reasonCode })
}, 120_000)

test('entitlement revoked one millisecond after close preserves the verified deadline outcome', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  await seedCompleteCoverage(f, check)
  vi.setSystemTime(check.closeAt + 1)
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  expect(await f.owner.query(api.learnV2Access.status, {})).toMatchObject({ kind: 'denied' })
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: 'missed_window' })
})

test('responses-off Today retains ordinary work after 129 compact checks cancel', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const { session } = await readTodayDomainState(f, check)
  if (!session || session.status !== 'ready') throw new Error('Expected a ready dedicated session')
  const { _id, _creationTime: _created, hasCompactState: _compact, ...fixed } = session
  policy.responses = false
  vi.setSystemTime(check.closeAt)
  await processTodayClose(f, check)
  expect(await f.t.run(ctx => ctx.db.get(_id))).toMatchObject({ status: 'cancelled', hasCompactState: true })
  expect(await f.t.run(ctx => getLearnSession(ctx, _id))).toMatchObject({ status: 'cancelled' })
  const mission = await f.owner.query(api.learnV2Journey.getMission, { learningVoidId: check.learningVoidId })
  expect(mission?.plan.sessions).toContainEqual(expect.objectContaining({ _id, status: 'cancelled' }))
  policy.responses = true
  const further = await f.t.run(async ctx => {
    const ids = []
    for (let index = 0; index < 128; index++) ids.push(await insertLearnSession(ctx, fixed))
    return ids
  })
  policy.responses = false
  for (let offset = 0; offset < further.length; offset += 8) await f.t.run(async ctx => {
    for (const id of further.slice(offset, offset + 8)) await patchLearnSession(ctx, id, { status: 'cancelled' })
  })
  await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { status: 'planned', scheduledStartAt: Date.now(), scheduledEndAt: undefined }))
  const stale = await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_status_and_scheduledStartAt', q =>
    q.eq('userId', userId).eq('status', 'ready')).take(130))
  expect(stale.filter(row => row.assessmentOpportunityId === check._id)).toEqual([])
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'pending', sessionId: f.graph.studySessionId })
})

test.each(['command', 'worker'] as const)('%s first freezes the same deadline outcome before terminalization', async first => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const { row } = await readTodayDomainState(f, check)
  await seedCompleteCoverage(f, check)
  vi.setSystemTime(check.closeAt + 1)
  if (first === 'worker') await processTodayClose(f, check)
  const terminalize = () => f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
    version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
    reason: 'cancelled', idempotencyKey: 'after_deadline_terminalization_12345',
  })
  const receipt = { status: 'terminal', revision: row.revision + 1, reason: 'abandoned', terminalizedAt: check.closeAt }
  expect(await terminalize()).toMatchObject(receipt)
  if (first === 'command') await runLearnDueCron(f.t)
  expect(await terminalize()).toMatchObject(receipt)
  const closed = await readTodayDomainState(f, check)
  expect(closed.ledger?.entries).toEqual([])
  expect(closed.row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: 'missed_window' })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', check._id)).order('desc').take(8))
  expect(facts.filter(({ fact }) => fact.kind === 'opportunity' && fact.status === 'abandoned').map(({ fact }) => fact))
    .toEqual([expect.objectContaining({ reasonCode: 'missed_window' })])
})

test('abandoning an unpresented Today admission before close cancels the session without a miss', async () => {
  const { f, checks: [check] } = await todayAdmissionFixture(1, undefined, 'today', 4)
  const before = await readTodayDomainState(f, check!)
  expect(before.row).toMatchObject({ phase: 'ready', todayAdmission: 'open' })
  expect(before.ledger?.entries[0]?.presentedAt).toBeUndefined()
  const sessionId = before.session!._id
  expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
    version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: before.row._id }, expectedRevision: before.row.revision,
    reason: 'abandoned', idempotencyKey: 'unpresented_admission_abandon_12345',
  })).toMatchObject({ status: 'terminal', reason: 'abandoned' })
  const terminal = await readTodayDomainState(f, before.row)
  expect(terminal.ledger?.entries).toEqual([])
  expect(terminal.row).toMatchObject({ phase: 'abandoned', reasonCode: 'abandoned', todayAdmission: 'closed' })
  expect(terminal.facts.filter(({ fact }) => fact.kind === 'opportunity' && fact.status === 'abandoned'))
    .toEqual([expect.objectContaining({ fact: expect.objectContaining({ reasonCode: 'abandoned' }) })])
  expect(terminal.row.todayWindowOutcome).toBeUndefined()
  const session = await f.t.run(ctx => getLearnSession(ctx, sessionId))
  expect(session).toMatchObject({ status: 'cancelled', auditReasonCode: 'abandoned' })
  expect(session?.missedAt).toBeUndefined()
  expect((await f.t.run(ctx => ctx.db.get(sessionId)))?.status).toBe('cancelled')
  vi.setSystemTime(before.row.closeAt)
  await runLearnDueCron(f.t)
  expect((await readTodayDomainState(f, before.row)).row).toEqual(terminal.row)
  expect(await f.t.run(ctx => getLearnSession(ctx, sessionId))).toEqual(session)
})

test.each(['worker', 'revocation'] as const)('%s first preserves the coverage-gap disposition after the deadline', async first => {
  const { f, check } = await presentedTodayCheck('today', 4)
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  vi.setSystemTime(check.openAt + 60_000)
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  vi.setSystemTime(check.closeAt + 1)
  const revoke = () => f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  if (first === 'revocation') await revoke()
  await processTodayClose(f, check)
  if (first === 'worker') await revoke()
  await runLearnDueCron(f.t)
  const { row } = await readTodayDomainState(f, check)
  expect(row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1' })
  expect(row.reasonCode).toBe('system_today_authority_lost_v1')
})

test.each([['today', 'delivery'], ['today', 'enrollment'], ['today', 'responses'], ['canvas', 'responses']] as const)(
  '%s admission stays playable after reflow defers with %s off', async (surface, capability) => {
    const { f, check } = await presentedTodayCheck(surface, 4)
    const { row, ledger, session } = await readTodayDomainState(f, check)
    if (!session || row.contextPins.kind !== 'session') throw new Error('Expected a ready admission')
    await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
    const result = await duringTodayGateOutage(capability, () => f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: f.graph.studyPlanRevisionId, expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_held_admission_during_rollback_12345',
    }))
    expect(result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
    const entry = ledger!.entries[0]!
    expect(await f.t.run(ctx => ctx.db.get(entry.authorityId))).toMatchObject({ activePlanRevisionId: row.contextPins.studyPlanRevisionId, planDistance: 0 })
    const today = await f.owner.query(api.learnV2Today.getToday, {})
    expect(today).toMatchObject({ admittedChecks: [expect.objectContaining({ assessmentOpportunityId: row._id, state: 'ready' })] })
    if (surface === 'canvas') {
      const { attached } = await attach(f, row, true)
      expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId, checkReference: row.delayedCheckId }))
        .toMatchObject({ status: 'started' })
    } else {
      await startNativeAdmission(f, row)
      expect(await f.owner.query(api.learnV2Assessments.getAssessment, {
        version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id,
      })).toMatchObject({ status: 'delivered' })
    }
  })

test.each([
  ['worker', 'after'], ['bulk', 'before'], ['bulk', 'after'], ['addressed', 'before'], ['addressed', 'after'],
] as const)('%s closes the original reflowed admission with responses turned off %s the deadline', async (path, shutdown) => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const { session } = await readTodayDomainState(f, check)
  if (!session) throw new Error('Expected an admitted session')
  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  await f.t.run(async ctx => {
    const future = (await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', session.studyPlanRevisionId)).take(8)).find(row => row.placementId === 'ordinary-future')!
    await seedPreDeferralReflow(ctx, session.studyPlanRevisionId, Date.now(), [future._id])
  })
  await startNativeAdmission(f, check)
  expect((await readTodayDomainState(f, check)).session?.studyPlanRevisionId).toBe(session.studyPlanRevisionId)

  const pause = async () => {
    await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })
    policy.responses = false
  }
  await sampleTodayWindow(f, check, async () => { if (shutdown === 'before') await pause() })
  vi.setSystemTime(check.closeAt + 1)
  if (shutdown === 'after') await pause()

  const missed = shutdown === 'after'
  if (path === 'worker') await processTodayClose(f, check)
  else if (path === 'addressed') {
    const before = await readTodayDomainState(f, check)
    const args = { studySessionId: session._id, expectedSessionRevision: before.session!.revision, idempotencyKey: 'rollback_addressed_expiry_12345' }
    const expire = () => f.owner.mutation(api.learnV2Plans.markStudySessionMissed, args)
    expect(await f.owner.mutation(ctx => ctx.runMutation(api.learnV2Plans.markStudySessionMissed, args, {
      transactionLimits: { bytesRead: 3 * 1024 * 1024 },
    }))).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    expect(await readTodayDomainState(f, check)).toEqual(before)
    const expected = missed ? { _id: session._id, status: 'missed', revision: args.expectedSessionRevision }
      : { status: 'unavailable', reasonCode: 'evidence_unavailable' }
    expect(await expire()).toEqual(expected)
    expect(await expire()).toEqual(expected)
  }
  else {
    const args = { learningVoidId: check.learningVoidId, idempotencyKey: 'rollback_bulk_expiry_12345' }
    if (missed) {
      const before = await readTodayDomainState(f, check)
      expect(await f.owner.mutation(ctx => ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, args, {
        transactionLimits: { bytesRead: 2.5 * 1024 * 1024 },
      }))).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
      expect(await readTodayDomainState(f, check)).toEqual(before)
    }
    const expire = () => f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, args)
    const expected = { missedSessionIds: missed ? [session._id] : [] }
    expect.soft(await expire()).toEqual(expected)
    expect(await expire()).toEqual(expected)
  }
  const reasonCode = missed ? 'missed_window' : 'system_today_authority_lost_v1'
  const after = await readTodayDomainState(f, check)
  expect(after.row).toMatchObject({ todayAdmission: 'closed', reasonCode, todayWindowOutcome: { closedAt: check.closeAt, reasonCode } })
  expect(after.ledger?.entries).toEqual([])
  expect(await f.t.run(ctx => ctx.db.get(after.row.workPlanPinId!))).toMatchObject({ releasedAt: expect.any(Number) })
  expect(await f.t.run(ctx => getLearnSession(ctx, session._id))).toMatchObject({ status: missed ? 'missed' : 'cancelled' })
  expect(after.facts.at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode })
})

type DeadlineCase = {
  granted?: boolean
  presented?: false
  coverage?: 'gap' | 'off'
  interruption?: 'render' | 'delivery' | 'processed_delivery' | 'response'
  lineage?: 'reflow' | 'missing' | 'wrong_pin'
  lateGate?: RefusalGate
  lateRevocation?: true
  result: string
}
const systemLoss = 'system_today_authority_lost_v1'
const deadlineCases: Record<string, DeadlineCase> = {
  'playable before start': { result: 'missed_window' },
  'playable after grant': { granted: true, result: 'missed_window' },
  'no presentation': { presented: false, result: 'system_today_never_presented_v1' },
  'no presentation with a coverage gap': { presented: false, coverage: 'gap', result: 'system_today_never_presented_v1' },
  'gap in coverage': { coverage: 'gap', result: systemLoss },
  'off sample in coverage': { granted: true, coverage: 'off', result: systemLoss },
  'render failure before start': { interruption: 'render', result: systemLoss },
  'render failure after grant': { interruption: 'render', granted: true, result: systemLoss },
  'delivery interruption pending': { interruption: 'delivery', granted: true, result: systemLoss },
  'delivery interruption processed': { interruption: 'processed_delivery', granted: true, result: systemLoss },
  'answer refused': { interruption: 'response', granted: true, result: 'system_today_response_refused_v1' },
  'verified reflow': { lineage: 'reflow', lateGate: 'responses', result: 'missed_window' },
  'later revocation': { lineage: 'reflow', lateRevocation: true, result: 'missed_window' },
  'source plan removed after cutoff and revocation': { lineage: 'missing', lateRevocation: true, result: 'missed_window' },
  'record pin changed after cutoff and revocation': { lineage: 'wrong_pin', lateRevocation: true, granted: true, result: 'missed_window' },
  'delivery off after close': { lateGate: 'delivery', result: 'missed_window' },
  'enrollment off after close': { lateGate: 'enrollment', result: 'missed_window' },
  'protocol off after close': { lateGate: 'protocol', result: 'missed_window' },
  'Canvas manifest off after close': { lateGate: 'LEARN_ADAPTIVE_V2_PILOT_MANIFEST', result: 'missed_window' },
}

const lateChanges = ['none', 'purge', 'revocation applied', 'reflow', 'reflow after applied revocation', 'archive', 'rollback',
  'document deletion', 'family retirement', 'folder deletion', 'indexing write', 'operator pause before the next sample', 'Canvas thread ending'] as const
const backingDocumentInventory = { claims: 3, supports: 1, sources: 3, backingDocuments: true }

async function pinnedTodayDocument(f: TodayFixture, entry: NonNullable<Awaited<ReturnType<typeof readTodayDomainState>>['ledger']>['entries'][number]) {
  return await f.t.run(async ctx => {
    const authority = (await ctx.db.get(entry.authorityId))!
    const id = authority.dependencyKeys.map(key => ctx.db.normalizeId('documents', key)).find(id => id !== null)
    if (!id) throw new Error('Expected a pinned backing document')
    return (await ctx.db.get(id))!
  })
}

test('late document deletion cannot erase an in-window indexing interruption', async () => {
  const { f, check } = await presentedTodayCheck('today', 4, backingDocumentInventory)
  const entry = (await readTodayDomainState(f, check)).ledger!.entries[0]!
  const document = await pinnedTodayDocument(f, entry)
  await sampleTodayWindow(f, check, () => duringTodayGateOutage('responses', async () => {
    await f.t.mutation(internal.documents.updateDocumentStatus, { id: document._id, status: 'indexing' })
    await f.t.mutation(internal.documents.updateDocumentStatus, { id: document._id, status: 'success' })
  }))
  vi.setSystemTime(check.closeAt + 1)
  await f.owner.mutation(api.documents.deleteDocument, { id: document._id })
  expect(await f.t.run(ctx => ctx.db.get(document._id))).toBeNull()
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: systemLoss })
}, 30_000)

test('a committed off sample at opening survives an on sample at the same time', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const observe = () => f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  vi.setSystemTime(check.openAt)
  await duringTodayGateOutage('delivery', observe)
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(check.openAt + sample * 60_000)
    await observe()
  }
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: systemLoss })
}, 30_000)
const deadlineOrderings = [
  ...Object.entries(deadlineCases).flatMap(([name, scenario]) => lateChanges.map(change => ({ name, scenario, change, offset: undefined, fullRollbackAt: undefined }))),
  ...[-1, 0, 1].map(offset => ({ name: 'playable after grant',
    scenario: { ...deadlineCases['playable after grant']!, result: offset < 0 ? systemLoss : 'missed_window' },
    change: `operator pause ${offset} ms from the deadline`, offset, fullRollbackAt: undefined })),
  ...[-59_000, -30_000, -10_000, 0, 1].map(fullRollbackAt => ({ name: 'playable after grant',
    scenario: { ...deadlineCases['playable after grant']!, result: fullRollbackAt < 0 ? systemLoss : 'missed_window' },
    change: `full rollback observed ${fullRollbackAt} ms from the deadline`, offset: undefined, fullRollbackAt })),
]

async function applyLateCanvasRevocation(f: TodayFixture, entry: NonNullable<Awaited<ReturnType<typeof readTodayDomainState>>['ledger']>['entries'][number]) {
  await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  const work = await f.t.run(async ctx => {
    const row = (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_todayAuthorityId_and_dueAt', q =>
      q.eq('userId', userId).eq('todayAuthorityId', entry.authorityId)).first())!
    const generation = row.generation + 1
    await ctx.db.patch(row._id, { inFlight: true, generation })
    return { userId, workId: row._id, generation }
  })
  await f.t.mutation(processDue, work)
  expect(await f.t.run(ctx => ctx.db.get(entry.authorityId))).toMatchObject({ invalidatedAt: Date.now() })
}

test.each(deadlineOrderings)('all expiry routes preserve $name with $change', async ({ scenario, change, offset, fullRollbackAt }) => {
  const inventory = change === 'document deletion' || change === 'indexing write' ? backingDocumentInventory : undefined
  const { f, check } = scenario.presented === false
    ? await todayAdmissionFixture(1, undefined, 'canvas', 4, inventory).then(({ f, checks: [check] }) => ({ f, check: check! }))
    : await presentedTodayCheck('canvas', 4, inventory)
  const before = await readTodayDomainState(f, check)
  const session = before.session!
  const reflowAfterDeadline = change === 'reflow' || change === 'reflow after applied revocation'
  let head = session.studyPlanRevisionId
  if (scenario.lineage || reflowAfterDeadline) {
    await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  }
  if (scenario.lineage) {
    head = await f.t.run(ctx => seedPreDeferralReflow(ctx, head, Date.now()))
  }
  const attached = scenario.granted ? await attach(f, check, true) : undefined
  const binding = (await readTodayDomainState(f, check)).row.contextPins
  if (binding.kind !== 'session' || !binding.canvas) throw new Error('Expected the pinned Canvas activity')
  const { threadId, activityId } = binding.canvas
  const activity = (await f.t.run(ctx => ctx.db.get(activityId)))!

  const fullRollbackBeforeClose = fullRollbackAt !== undefined && fullRollbackAt < 0
  const observationStart = check.openAt - Number(fullRollbackBeforeClose)
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(observationStart + sample * 60_000)
    if (sample === 4 && (offset !== undefined || fullRollbackAt !== undefined || change === 'operator pause before the next sample')) break
    const observe = () => f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
    if (sample === 2 && scenario.coverage === 'off') await duringTodayGateOutage('delivery', observe)
    else if (sample !== 2 || scenario.coverage !== 'gap') await observe()
    if (sample !== 1 || !scenario.interruption) continue

    vi.setSystemTime(Date.now() + 30_000)
    if (scenario.interruption === 'render') expect(await f.owner.mutation(api.learnAdaptiveCanvas.reportRenderFailure, {
      threadId, activityId: activity.activityId, expectedPlanRevision: activity.planRevision, reasonCode: 'renderer_unavailable',
    })).toEqual({ recorded: true })
    else if (scenario.interruption === 'response') await duringTodayGateOutage('responses', async () => {
      expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, attached!.stage)).toMatchObject({ kind: expect.stringMatching(/^(disabled|rejected)$/u) })
    })
    else {
      await duringTodayGateOutage('delivery', async () => {
        expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: session._id,
          expectedSessionRevision: binding.sessionRevision, idempotencyKey: 'deadline_proof_matrix_delivery_12345' })).toMatchObject({ kind: 'not_admitted', reasonCode: 'disabled' })
      })
      if (scenario.interruption === 'processed_delivery') {
        await runLearnDueCron(f.t)
        expect((await readTodayDomainState(f, check)).row.todayDeliveryInterruptedAt).toBeDefined()
      }
    }
  }
  if (fullRollbackAt !== undefined) {
    vi.setSystemTime(check.closeAt + fullRollbackAt)
    const previous = { ...policy }
    Object.assign(policy, { responses: false, delivery: false, enrollment: false, scoring: false, reports: false, pointers: false })
    try {
      const observe = () => f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
      await observe()
      if (fullRollbackBeforeClose) {
        vi.setSystemTime(check.closeAt - 1)
        await observe()
      }
    }
    finally { Object.assign(policy, previous) }
  }
  vi.setSystemTime(check.closeAt + (offset ?? 1))
  if (offset !== undefined) {
    await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })
    vi.setSystemTime(Math.max(Date.now(), check.closeAt))
  }
  if (change === 'revocation applied' || change === 'reflow after applied revocation') await applyLateCanvasRevocation(f, before.ledger!.entries[0]!)
  if (reflowAfterDeadline) {
    const result = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
      expectedPlanRecordRevision: 1, idempotencyKey: 'deadline_proof_matrix_late_reflow_12345' })
    expect(result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  }
  if (change === 'purge') await withdrawDeadlineSource(f, true)
  if (change === 'archive') {
    const scope = (await f.t.run(ctx => ctx.db.get(check.learningVoidId)))!
    expect(await f.owner.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: scope._id,
      expectedRevision: scope.revision, idempotencyKey: 'deadline_proof_matrix_archive_12345', status: 'archived' })).toMatchObject({ status: 'archived' })
  }
  if (change === 'document deletion' || change === 'indexing write') {
    const document = await pinnedTodayDocument(f, before.ledger!.entries[0]!)
    if (change === 'document deletion') await f.owner.mutation(api.documents.deleteDocument, { id: document._id })
    else await duringTodayGateOutage('responses', () =>
      f.t.mutation(internal.documents.updateDocumentStatus, { id: document._id, status: 'indexing' }))
  }
  if (change === 'family retirement') {
    if (check.assessmentPins.kind !== 'measurement') throw new Error('Expected a measurement family')
    const familyId = check.assessmentPins.itemPins.familyId
    const family = (await f.t.run(ctx => ctx.db.get(familyId)))!
    await f.t.mutation(invalidateFamily, { tokenIdentifier: userId, familyId, expectedRecordRevision: family.recordRevision, reasonCode: 'retired' })
  }
  if (change === 'folder deletion') {
    const scope = (await f.t.run(ctx => ctx.db.get(check.learningVoidId)))!
    await f.owner.mutation(api.folders.deleteFolder, { id: scope.folderId })
    expect(await f.t.run(ctx => ctx.db.get(scope.folderId))).toBeNull()
  }
  if (change === 'operator pause before the next sample') {
    await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })
    vi.setSystemTime(check.closeAt + 60_000)
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  }
  if (change === 'Canvas thread ending') {
    const thread = (await f.t.run(ctx => ctx.db.get(threadId)))!
    expect(await f.owner.mutation(api.learnAdaptive.endThread, { threadId, expectedRevision: thread.revision,
      idempotencyKey: 'deadline_journal_thread_end_12345' })).toMatchObject({ kind: 'ok' })
  }
  if (scenario.lateRevocation && change !== 'revocation applied' && change !== 'reflow after applied revocation')
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  if (scenario.lineage === 'wrong_pin') await f.t.run(ctx => ctx.db.patch(session.studyPlanRevisionId, { recordRevision: 99 }))
  if (scenario.lineage === 'missing') await f.t.run(ctx => ctx.db.delete(session.studyPlanRevisionId))
  const beforeClose = await readTodayDomainState(f, check)
  const expectedSessionRevision = beforeClose.session!.revision
  const missed = scenario.result === 'missed_window'
  const outcomes: Array<{ opportunity: Doc<'learnAssessmentOpportunities'>['todayWindowOutcome']; revision: number;
    session: Doc<'studySessions'> | null; fact: Doc<'learnMeasurementReportFacts'>['fact'] | undefined; occurredAt: number | undefined }> = []
  for (const path of ['addressed', 'bulk', 'worker'] as const) {
    const expire = () => f.owner.mutation(async ctx => {
      if (path === 'addressed') expect(await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: session._id,
        expectedSessionRevision, idempotencyKey: 'deadline_proof_matrix_expiry_12345' })).toEqual(missed
        ? { _id: session._id, status: 'missed', revision: expectedSessionRevision } : { status: 'unavailable', reasonCode: 'evidence_unavailable' })
      else if (path === 'bulk') {
        const bulk = await ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, {
          learningVoidId: check.learningVoidId, idempotencyKey: 'deadline_proof_matrix_expiry_12345',
        })
        expect(bulk.missedSessionIds?.includes(session._id)).toBe(missed)
      } else {
        const work = await leaseTodayWork(ctx, check, 'close')
        await ctx.runMutation(processDue, work)
        expect(await ctx.db.get(work.workId)).toBeNull()
      }
      const { row, ledger, facts } = await readTodayDomainStateInTransaction(ctx, check)
      const stored = await getLearnSession(ctx, session._id)
      expect(row).toEqual({ ...beforeClose.row, todayAdmission: 'closed', phase: 'abandoned', operationalEligibility: 'blocked',
        reasonCode: scenario.result, revision: beforeClose.row.revision + 1, todayWindowOutcome: { closedAt: check.closeAt, reasonCode: scenario.result } })
      expect(stored?.status).toBe(missed ? 'missed' : 'cancelled')
      expect(stored?.missedAt).toBe(missed ? check.closeAt : undefined)
      expect((await ctx.db.get(session._id))?.status).toBe(stored?.status)
      expect(await ctx.db.get(before.ledger!.entries[0]!.authorityId)).toBeNull()
      expect(ledger?.entries).toEqual([])
      expect(facts.at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: scenario.result })
      expect(facts.slice(0, -1)).toEqual(beforeClose.facts)
      outcomes.push({ opportunity: row.todayWindowOutcome, revision: row.revision, session: stored, fact: facts.at(-1)?.fact,
        occurredAt: facts.at(-1)?.occurredAt })
      throw new Error('Restore the deadline fixture for the next registered route')
    })
    const result = change === 'rollback' ? duringTodayGateOutage('responses', expire)
      : scenario.lateGate ? duringTodayGateOutage(scenario.lateGate, expire) : expire()
    await expect(result).rejects.toThrow('Restore the deadline fixture for the next registered route')
  }
  expect(outcomes).toHaveLength(3)
  expect(outcomes.slice(1)).toEqual([outcomes[0], outcomes[0]])
}, 120_000)

test('Canvas due checks keep verified rows when a later activity loses its binding', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')
  const { f, checks } = await todayAdmissionFixture(2, undefined, 'canvas', 4)
  const before = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect(before.status).toBe('available')
  expect(new Set(before.checks.map(row => row.assessmentOpportunityId))).toEqual(new Set(checks.map(row => row._id)))
  const broken = (await readTodayDomainState(f, checks.find(row => row._id === before.checks[1]?.assessmentOpportunityId)!)).row
  if (broken.contextPins.kind !== 'session' || !broken.contextPins.canvas) throw new Error('Expected a Canvas binding')
  const activityId = broken.contextPins.canvas.activityId
  await f.t.run(ctx => ctx.db.patch(activityId, { inputDigest: 'unavailable_canvas_binding' }))
  expect(await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})).toEqual({ status: 'available', reasonCode: null, checks: [before.checks[0]] })
  const { _id, _creationTime, contextPins, ...fields } = broken
  await f.t.run(async ctx => {
    for (let i = 0; i < 31; i++) await ctx.db.insert('learnAssessmentOpportunities', {
      ...fields, contextPins: { ...contextPins, canvas: undefined },
    })
  })
  const page = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect(page).toEqual({ status: 'unavailable', reasonCode: 'discovery_limit', checks: [before.checks[0]], continueCursor: expect.any(String) })
  expect((await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor: page.continueCursor })).checks).toEqual([])
}, 30_000)

test('Canvas due checks resume from the last verified row after the native document limit', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')
  const { f, checks } = await todayAdmissionFixture(2, undefined, 'canvas', 4)
  const read = (cursor?: string) => f.owner.query(ctx => ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks,
    cursor === undefined ? {} : { cursor }, { transactionLimits: { documentsRead: 100 } }))
  const first = await read()
  expect(first).toMatchObject({ status: 'unavailable', reasonCode: 'today_preparation_budget', continueCursor: expect.any(String) })
  expect(first.checks).toHaveLength(1)
  const second = await read(first.continueCursor)
  expect(second).toMatchObject({ status: 'available' })
  expect(second.continueCursor).toBeUndefined()
  const ids = [...first.checks, ...second.checks].map(row => row.assessmentOpportunityId).sort()
  expect(ids).toEqual(checks.map(row => row._id).sort())
}, 30_000)

test('Canvas due checks do not repeat a returned ready check after it starts between pages', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')
  const { f, checks } = await todayAdmissionFixture(2, undefined, 'canvas', 4)
  const read = (cursor?: string) => f.owner.query(ctx => ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks,
    cursor === undefined ? {} : { cursor }, { transactionLimits: { documentsRead: 100 } }))
  const first = await read()
  expect(first).toMatchObject({ status: 'unavailable', reasonCode: 'today_preparation_budget', continueCursor: expect.any(String) })
  expect(first.checks).toHaveLength(1)
  const returned = first.checks[0]!
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: returned.studySessionId, expectedSessionRevision: returned.sessionRevision,
    idempotencyKey: `due_checks_start_between_pages_${returned.assessmentOpportunityId}`,
  })
  expect(attached).toMatchObject({ kind: 'attached' })
  expect(await f.t.run(ctx => ctx.db.get(returned.assessmentOpportunityId))).toMatchObject({ phase: 'test_open', deliveryGrantId: expect.any(String) })
  const seen = [...first.checks]
  let cursor = first.continueCursor
  let pages = 1
  while (cursor !== undefined) {
    const page = await read(cursor)
    seen.push(...page.checks)
    cursor = page.continueCursor
    expect(++pages).toBeLessThan(8)
  }
  const ids = seen.map(row => row.assessmentOpportunityId)
  expect(ids).toHaveLength(checks.length)
  expect(new Set(ids).size).toBe(checks.length)
  expect([...ids].sort()).toEqual(checks.map(row => row._id).sort())
}, 30_000)

test('Canvas due checks paginate interleaved ready and test_open phases in stable key order without duplicates or omissions', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')
  const { f, checks } = await todayAdmissionFixture(2, undefined, 'canvas')
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { endsAt: new Date(NOW + 70 * 86_400_000).toISOString() })
  const day30 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId', q => q.eq('userId', userId)).take(16)))
    .filter(row => row.horizonDays === 30)
  expect(day30).toHaveLength(2)
  vi.setSystemTime(day30[0]!.openAt + 1000)
  await runLearnDueCron(f.t)
  const allChecks = [...checks, ...day30]
  const sorted = allChecks.sort((a, b) =>
    a.openAt - b.openAt || (a.delayedCheckId < b.delayedCheckId ? -1 : a.delayedCheckId > b.delayedCheckId ? 1 : 0))
  expect(sorted[0]!.openAt).toBe(sorted[1]!.openAt)
  expect(sorted[1]!.openAt).toBeLessThan(sorted[2]!.openAt)
  // Interleave phases across both same-openAt and distinct-openAt keys: [test_open, ready, test_open, ready].
  const firstOpened = await attach(f, sorted[0]!, true)
  await attach(f, sorted[2]!, true)
  const read = (cursor?: string) => f.owner.query(ctx => ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks,
    cursor === undefined ? {} : { cursor }, { transactionLimits: { documentsRead: 125 } }))
  const page1 = await read()
  expect(page1).toMatchObject({ status: 'unavailable', reasonCode: 'today_preparation_budget', continueCursor: expect.any(String) })
  expect(page1.checks.map(row => row.assessmentOpportunityId)).toEqual([sorted[0]!._id])
  // Between page 1 and page 2: settle check 0 (submitted_sealed) and start check 1 (ready -> test_open).
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, firstOpened.stage)).kind).toBe('accepted')
  await attach(f, sorted[1]!, true)
  const seen = [...page1.checks]
  let cursor = page1.continueCursor
  let pages = 1
  while (cursor !== undefined) {
    const page = await read(cursor)
    seen.push(...page.checks)
    cursor = page.continueCursor
    expect(++pages).toBeLessThan(12)
  }
  const ids = seen.map(row => row.assessmentOpportunityId)
  expect(ids).toEqual(sorted.map(row => row._id))
}, 45_000)

test('Canvas due checks reject foreign, tampered, legacy, and stale cursors', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')
  const { f, checks } = await todayAdmissionFixture(2, undefined, 'canvas', 4)
  const read = (cursor?: string) => f.owner.query(ctx => ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks,
    cursor === undefined ? {} : { cursor }, { transactionLimits: { documentsRead: 100 } }))
  const first = await read()
  expect(first.continueCursor).toBeTruthy()
  const cursor = first.continueCursor!
  const parsed = JSON.parse(cursor) as Record<string, unknown>

  // Foreign authenticated caller with adaptive entitlement cannot use another learner's cursor.
  const foreignIdentity = { tokenIdentifier: 'https://foreign.example|canvas-due-cursor', subject: 'foreign-due-cursor' }
  await f.t.run(ctx => ctx.db.insert('users', {
    tokenIdentifier: foreignIdentity.tokenIdentifier, name: 'Foreign Learner', email: 'foreign-due@example.com',
    learnV2Entitlement: { enabled: true, updatedAt: Date.now() },
    learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() },
  }))
  const foreign = f.t.withIdentity(foreignIdentity)
  await expect(foreign.query(api.learnAdaptiveCanvas.listDueChecks, { cursor })).rejects.toThrow('Invalid Canvas due continuation')

  // Tampered payload, extra keys, legacy phase cursor, malformed JSON, and overlong cursor are rejected.
  const position = parsed.position as { openAt: number, reference: string }
  const tamperedCases = [
    JSON.stringify({ ...parsed, position: { ...position, openAt: position.openAt - 1 } }),
    JSON.stringify({ ...parsed, position: { ...position, reference: `${position.reference}-tampered` } }),
    JSON.stringify({ ...parsed, startedAt: Number(parsed.startedAt) + 1 }),
    JSON.stringify({ ...parsed, extra: true }),
    cursor.replace(/\}$/, ',"__proto__":{"polluted":true}}'),
    cursor.replace('"reference":', '"__proto__":{"polluted":true},"reference":'),
    JSON.stringify({ ...parsed, tag: `hmac-sha256:${'0'.repeat(64)}` }),
    JSON.stringify({ ...parsed, tag: await privacyDigest(['learn-v2.canvas-due-cursor.v1', userId, parsed.startedAt, position]) }),
    JSON.stringify({ phase: 'ready', openAt: checks[0]!.openAt, reference: checks[0]!.delayedCheckId }),
    '{not-json',
    'x'.repeat(2049),
  ]
  for (const invalid of tamperedCases) {
    await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor: invalid })).rejects.toThrow('Invalid Canvas due continuation')
  }

  // Secret rotation invalidates an existing HMAC-protected cursor.
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'rotated-canvas-due-cursor-secret')
  await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor })).rejects.toThrow('Invalid Canvas due continuation')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')

  // Validly signed cursor with future startedAt (clock rollback) is rejected.
  const issuedAt = Date.now()
  vi.setSystemTime(issuedAt - 1)
  await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor })).rejects.toThrow('Invalid Canvas due continuation')

  // Stale cursor past TTL is rejected.
  vi.setSystemTime(issuedAt + 3_600_001)
  await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor })).rejects.toThrow('Invalid Canvas due continuation')

  // Unset signing secrets fail closed: reject incoming cursors, never mint unkeyed cursors, and keep single-page reads working.
  vi.setSystemTime(issuedAt + 1000)
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', '')
  vi.stubEnv('BETTER_AUTH_SECRET', '')
  await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor })).rejects.toThrow('Invalid Canvas due continuation')
  const unsignedBudgetPage = await read()
  expect(unsignedBudgetPage).toMatchObject({ status: 'unavailable', reasonCode: 'today_preparation_budget' })
  expect(unsignedBudgetPage.checks).toHaveLength(1)
  expect(unsignedBudgetPage.continueCursor).toBeUndefined()
  const unsignedFullPage = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect(unsignedFullPage.status).toBe('available')
  expect(unsignedFullPage.continueCursor).toBeUndefined()
  expect(unsignedFullPage.checks).toHaveLength(checks.length)
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')

  // Within TTL with signing secret restored, the original cursor still succeeds cleanly.
  const resumed = await read(cursor)
  expect(resumed).toMatchObject({ status: 'available', reasonCode: null })
  expect(resumed.checks).toHaveLength(1)
  expect(resumed.checks[0]!.assessmentOpportunityId).not.toBe(first.checks[0]!.assessmentOpportunityId)
}, 30_000)

test('Canvas due checks handle empty and exact-boundary discovery pages across ready and test_open', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'canvas-due-cursor-hmac-secret')
  const emptyFixture = await fixture()
  expect(await emptyFixture.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})).toEqual({
    status: 'available', reasonCode: null, checks: [],
  })

  const { f, checks } = await todayAdmissionFixture(1, undefined, 'canvas')
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { endsAt: new Date(NOW + 70 * 86_400_000).toISOString() })
  const day30 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId', q => q.eq('userId', userId)).take(16)))
    .find(row => row.horizonDays === 30)!
  vi.setSystemTime(day30.openAt + 1000)
  await runLearnDueCron(f.t)
  const sorted = [checks[0]!, day30]
  expect(sorted[0]!.openAt).toBeLessThan(sorted[1]!.openAt)
  const firstCheck = (await readTodayDomainState(f, sorted[0]!)).row
  const secondCheck = (await readTodayDomainState(f, sorted[1]!)).row
  await attach(f, sorted[1]!, true)
  const { _id, _creationTime, contextPins, ...fields } = firstCheck
  if (contextPins.kind !== 'session') throw new Error('Expected session pins')
  await f.t.run(async ctx => {
    for (let i = 0; i < 30; i++) {
      await ctx.db.insert('learnAssessmentOpportunities', {
        ...fields,
        phase: i % 2 === 0 ? 'ready' : 'test_open',
        openAt: firstCheck.openAt + 500,
        delayedCheckId: `boundary-filler-${String(i).padStart(2, '0')}`,
        contextPins: { ...contextPins, canvas: undefined },
      })
    }
  })

  // Exactly 32 rows across ready + test_open completes in a single page with no continuation.
  const exact = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect(exact.status).toBe('available')
  expect(exact.continueCursor).toBeUndefined()
  expect(new Set(exact.checks.map(row => row.assessmentOpportunityId))).toEqual(new Set(sorted.map(row => row._id)))

  // Adding a 33rd row triggers discovery_limit; starting page 1's ready check before page 2 yields the 33rd-row check without repeating page 1's check.
  await f.t.run(ctx => ctx.db.insert('learnAssessmentOpportunities', {
    ...fields,
    phase: 'ready',
    openAt: firstCheck.openAt + 500,
    delayedCheckId: 'boundary-filler-30',
    contextPins: { ...contextPins, canvas: undefined },
  }))
  const page1 = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect(page1).toMatchObject({ status: 'unavailable', reasonCode: 'discovery_limit', continueCursor: expect.any(String) })
  expect(page1.checks.map(row => row.assessmentOpportunityId)).toEqual([firstCheck._id])
  await attach(f, sorted[0]!, true)
  const page2 = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, { cursor: page1.continueCursor })
  expect(page2).toMatchObject({ status: 'available', reasonCode: null })
  expect(page2.continueCursor).toBeUndefined()
  expect(page2.checks.map(row => row.assessmentOpportunityId)).toEqual([secondCheck._id])

  // Without a signing secret, discovery_limit also fails closed without minting an unkeyed cursor.
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', '')
  vi.stubEnv('BETTER_AUTH_SECRET', '')
  const unsignedDiscovery = await f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect(unsignedDiscovery).toMatchObject({ status: 'unavailable', reasonCode: 'discovery_limit' })
  expect(unsignedDiscovery.checks.map(row => row.assessmentOpportunityId)).toEqual([firstCheck._id])
  expect(unsignedDiscovery.continueCursor).toBeUndefined()
}, 45_000)

test('saved Canvas checks retain their receipt and Today pointer through rollback', async () => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const opened = await attach(f, check, true)
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  if (sealed.kind !== 'accepted') throw new Error('Expected the Canvas answer to be saved')
  const canvasArgs = { threadId: opened.attached.threadId, checkReference: check.delayedCheckId }
  const pointers = () => f.owner.query(api.learnV2Today.getCheckPointers, {})
  const baseline = (await pointers()).checks.find(pointer => pointer.reference === check.delayedCheckId)
  expect(baseline).toMatchObject({ state: 'saved_scoring' })
  const read = async () => {
    expect((await pointers()).checks).toContainEqual(baseline)
    expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ checkPointers: { checks: expect.arrayContaining([baseline]) } })
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, canvasArgs)).toMatchObject({ checkReceipt: {
      reference: check.delayedCheckId, state: 'saved_scoring', submissionId: sealed.submissionId,
    } })
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).toMatchObject({ kind: 'accepted', submissionId: sealed.submissionId })
  }
  await read()
  await duringTodayGateOutage('responses', read)
  await read()
}, 30_000)

test('Canvas coverage is unaffected by another learner joining or leaving the allowlist', async () => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const other = await privacyDigest(['adaptive-v2-pilot-cohort.v1', 'another-learner'])
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(check.openAt + sample * 60_000)
    if (sample === 1) ADAPTIVE_V2_PILOT_MANIFEST.cohort.subjectHashes.unshift(other)
    if (sample === 3) ADAPTIVE_V2_PILOT_MANIFEST.cohort.subjectHashes.shift()
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  }
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: 'missed_window' })
}, 30_000)

test('an incomplete grant writes no interruption and expiry can verify the window', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const before = await readTodayDomainState(f, check)
  expect(await f.owner.mutation(ctx => ctx.runMutation(api.learnV2Assessments.grantAssessmentDelivery, {
    version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: check._id, expectedRevision: before.row.revision,
    idempotencyKey: 'incomplete_today_grant_12345',
  }, { transactionLimits: { bytesRead: 4 * 1024 * 1024 } }))).toMatchObject({ status: 'unavailable' })
  expect(await readTodayDomainState(f, check)).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
    q.eq('userId', userId).eq('kind', 'today_authority')).first())).toBeNull()
  await seedCompleteCoverage(f, check)
  vi.setSystemTime(check.closeAt)
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: 'missed_window' })
})

type RefusalGate = 'responses' | 'delivery' | 'enrollment' | 'scoring' | 'protocol' | 'LEARN_V2_ENABLED'
  | 'OPENROUTER_API_KEY' | 'CF_ACCOUNT_ID' | 'CLOUDFLARE_AI_GATEWAY_ID' | 'LEARN_ADAPTIVE_V2_PILOT_MANIFEST'

async function duringTodayGateOutage<T>(gate: RefusalGate, attempt: () => Promise<T>): Promise<T> {
  if (gate === 'responses' || gate === 'delivery' || gate === 'enrollment' || gate === 'scoring' || gate === 'protocol') {
    const previous = { ...policy }
    if (gate === 'protocol') policy.protocol = null
    else policy[gate] = false
    try { return await attempt() } finally { Object.assign(policy, previous) }
  }
  const previous = process.env[gate]
  vi.stubEnv(gate, '')
  try { return await attempt() } finally { vi.stubEnv(gate, previous) }
}

async function sampleTodayWindow(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>, betweenSamples: () => Promise<void>) {
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(check.openAt + sample * 60_000)
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
    if (sample === 1) {
      vi.setSystemTime(Date.now() + 30_000)
      await betweenSamples()
    }
  }
}

test.each(['Canvas submission', 'Today assistance'] as const)('a refused %s built by the client closes as system loss during full shutdown', async action => {
  const { f, check } = await presentedTodayCheck(action === 'Canvas submission' ? 'canvas' : 'today', 4)
  let run: () => Promise<unknown>
  if (action === 'Canvas submission') {
    const { canvas } = await attach(f, check, true)
    const binding = bindCanvasCheckProjection(canvas)
    if (!binding) throw new Error('Expected the bound Canvas check')
    const request = canvasCheckSubmitArgs(binding, { response: 'A learner answer.', confidence: 3, idempotencyKey: 'canvas_client_shutdown_12345' })
    if (!request) throw new Error('Expected a Canvas response request')
    run = () => f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, request)
  } else {
    const { row, session } = await readTodayDomainState(f, check)
    if (!session || row.contextPins.kind !== 'session') throw new Error('Expected the native check session')
    expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { studySessionId: session._id, learningVoidId: row.learningVoidId }))
      .toMatchObject({ studySessionId: session._id, assessmentOpportunityId: check._id })
    const start = await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: session._id,
      expectedSessionRevision: session.revision, expectedContentRevision: row.contextPins.contentRevision, idempotencyKey: 'study_client_start_12345' })
    if (start.status !== 'assessment' || start.deliveryGrant?.status !== 'granted') throw new Error('Expected the Study start grant')
    const request = studySessionAssistanceArgs(session._id, session.revision + 1, 'substantive_hint', start.deliveryGrant.assessmentOpportunityId)
    run = () => f.owner.mutation(api.learnV2Mastery.recordAssistanceUse, request)
  }
  await sampleTodayWindow(f, check, () => duringTodayGateOutage('responses', () => duringTodayGateOutage('scoring', () =>
    duringTodayGateOutage('LEARN_V2_ENABLED', async () => {
      const result = await run().catch((error: Error) => ({ error: error.message }))
      expect.soft(result).toMatchObject(action === 'Canvas submission' ? { kind: 'rejected', reasonCode: 'disabled' }
        : { status: 'denied', reasonCode: 'unavailable' })
    }))))
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt,
    reasonCode: action === 'Canvas submission' ? 'system_today_response_refused_v1' : 'system_today_authority_lost_v1' })
}, 30_000)

test('a Canvas paused before its first grant withholds the prompt and keeps the resume action', async () => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const { row } = await readTodayDomainState(f, check)
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected the Canvas check binding')
  const { threadId } = row.contextPins.canvas
  const args = { threadId, checkReference: row.delayedCheckId }
  const awaiting = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)
  expect(awaiting).toMatchObject({ assessment: { reasonCode: 'awaiting_start', phase: 'ready' }, responsePrompt: null })
  const paused = await f.owner.mutation(api.learnAdaptive.leaveThread, { threadId, expectedRevision: awaiting!.thread.revision,
    idempotencyKey: 'pause_before_first_canvas_grant' })
  if (paused.kind !== 'ok') throw new Error('Expected the prepared Canvas to pause')
  const projection = { status: 'paused', thread: { revision: paused.revision }, responsePrompt: null, responseSpec: null, declaredStimulus: null,
    activity: { id: awaiting!.activity.id, primitive: null, requiredAction: { kind: 'resume_thread' } },
    assessment: { assessmentOpportunityId: check._id, phase: 'ready', reasonCode: 'paused' } }
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)).toMatchObject(projection)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...args, idempotencyKey: 'deliver_canvas_paused_before_grant' }))
    .toMatchObject({ value: projection })
  expect((await readTodayDomainState(f, check)).row.deliveryGrantId).toBeUndefined()

  expect(await f.owner.mutation(api.learnAdaptive.resumeThread, { threadId, expectedRevision: paused.revision,
    idempotencyKey: 'resume_before_first_canvas_grant' })).toMatchObject({ kind: 'ok' })
  const resumed = bindCanvasCheckProjection(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, args))
  const start = resumed && canvasCheckStartArgs(resumed, 'attach_resumed_prepared_canvas')
  expect(start).toBeTruthy()
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, start!)).toMatchObject({ kind: 'attached' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)).toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
}, 30_000)

test.each(['resume and submit', 'reach the deadline'] as const)('a presented Canvas check can %s after a learner pause', async finish => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const { attached, canvas, stage } = await attach(f, check, true)
  const pointer = expect.objectContaining({ reference: check.delayedCheckId, state: 'ready' })
  const dueCheck = expect.objectContaining({ assessmentOpportunityId: check._id })
  const pointers = () => f.owner.query(api.learnV2Today.getCheckPointers, {})
  const dueChecks = () => f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})
  expect((await pointers()).checks).toContainEqual(pointer)
  expect((await dueChecks()).checks).toContainEqual(dueCheck)
  await sampleTodayWindow(f, check, async () => {
    const pause = await f.owner.mutation(api.learnAdaptive.leaveThread, { threadId: attached.threadId,
      expectedRevision: canvas.thread.revision, idempotencyKey: 'pause_presented_canvas_check' })
    if (pause.kind !== 'ok') throw new Error('Expected the Canvas check to pause')
    const args = { threadId: attached.threadId, checkReference: check.delayedCheckId }
    const pausedProjection = {
      status: 'paused', thread: { revision: pause.revision }, responsePrompt: canvas.responsePrompt, responseSpec: null,
      session: canvas.session, activity: { id: canvas.activity.id, primitive: null },
      assessment: { assessmentOpportunityId: check._id, reasonCode: 'paused' },
    }
    const paused = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)
    expect(paused).toMatchObject(pausedProjection)
    expect(paused?.activity.requiredAction.kind).not.toBe('submit_response')
    expect((await pointers()).checks).not.toContainEqual(pointer)
    expect((await dueChecks()).checks).not.toContainEqual(dueCheck)
    expect((await f.owner.query(api.learnV2Today.getToday, {})).admittedChecks ?? []).not.toContainEqual(pointer)
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...args, idempotencyKey: 'deliver_paused_canvas' }))
      .toMatchObject({ value: pausedProjection })
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { ...stage, expectedRevision: pause.revision }))
      .toMatchObject({ kind: 'rejected', reasonCode: 'unavailable' })
    if (finish === 'reach the deadline') return
    const resumed = await f.owner.mutation(api.learnAdaptive.resumeThread, { threadId: attached.threadId,
      expectedRevision: pause.revision, idempotencyKey: 'resume_presented_canvas_check' })
    if (resumed.kind !== 'ok') throw new Error('Expected the Canvas check to resume')
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId, checkReference: check.delayedCheckId }))
      .toMatchObject({ status: 'started', responsePrompt: canvas.responsePrompt })
    expect((await pointers()).checks).toContainEqual(pointer)
    expect((await dueChecks()).checks).toContainEqual(dueCheck)
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { ...stage, expectedRevision: resumed.revision }))
      .toMatchObject({ kind: 'accepted' })
  })
  if (finish === 'reach the deadline') {
    await processTodayClose(f, check)
    expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({ closedAt: check.closeAt, reasonCode: systemLoss })
  }
}, 30_000)

test.each([
  ['responses', 'disabled'], ['delivery', 'disabled'], ['LEARN_V2_ENABLED', 'assessment_unavailable'],
  ['OPENROUTER_API_KEY', 'provider_blocked'], ['LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'canvas_not_admitted'],
] as const)('Canvas preparation refused during %s closes as system loss', async (gate, reasonCode) => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const { session } = await readTodayDomainState(f, check)
  if (!session) throw new Error('Expected the Canvas admission session')
  const prepare = () => f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
    studySessionId: session._id, expectedSessionRevision: session.revision, idempotencyKey: 'between_samples_canvas_prepare_12345',
    ...(gate === 'LEARN_V2_ENABLED' ? { assessmentOpportunityId: check._id } : {}),
  })
  expect(await prepare()).toMatchObject({ kind: 'prepared', assessmentOpportunityId: check._id })
  await sampleTodayWindow(f, check, async () => {
    expect(await duringTodayGateOutage(gate, prepare)).toMatchObject({ kind: 'not_admitted', reasonCode })
  })
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
    closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1',
  })
}, 30_000)

test('incomplete Canvas preparation keeps the admission and can reuse the same key', async () => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const before = await readTodayDomainState(f, check)
  if (!before.session) throw new Error('Expected the Canvas admission session')
  const args = { studySessionId: before.session._id, expectedSessionRevision: before.session.revision, idempotencyKey: 'incomplete_canvas_prepare_12345' }
  expect(await f.owner.mutation(ctx => ctx.runMutation(api.learnAdaptiveCanvas.prepareCanvasSession, args, {
    transactionLimits: { bytesRead: 4 * 1024 * 1024 },
  }))).toMatchObject({ kind: 'not_admitted', reasonCode: 'assessment_unavailable' })
  expect(await readTodayDomainState(f, check)).toEqual(before)
  const work = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
    q.eq('userId', userId).eq('kind', 'today_authority')).take(8))
  expect(work.some(row => row.todayDeliveryInterrupted)).toBe(false)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, args)).toMatchObject({ kind: 'prepared', assessmentOpportunityId: check._id })
}, 30_000)

test.each(['before', 'after'] as const)('a current Canvas render failure %s grant records one interruption before close', async when => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  if (when === 'after') await attach(f, check, true)
  const { row } = await readTodayDomainState(f, check)
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected the Canvas admission')
  const { threadId, activityId } = row.contextPins.canvas
  const activity = (await f.t.run(ctx => ctx.db.get(activityId)))!
  const args = { threadId, activityId: activity.activityId, expectedPlanRevision: activity.planRevision, reasonCode: 'renderer_unavailable' as const }
  const interruptions = () => f.t.run(async ctx => (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
    q.eq('userId', userId).eq('kind', 'today_authority')).take(8)).filter(row => row.todayDeliveryInterrupted))
  await sampleTodayWindow(f, check, async () => {
    await expect(f.owner.mutation(api.learnAdaptiveCanvas.reportRenderFailure, { ...args, expectedPlanRevision: args.expectedPlanRevision + 1 }))
      .rejects.toThrow('Current Canvas render authority is unavailable')
    await expect(f.owner.mutation(ctx => ctx.runMutation(api.learnAdaptiveCanvas.reportRenderFailure, args, {
      transactionLimits: { bytesRead: 3 * 1024 * 1024 },
    }))).rejects.toMatchObject({ data: { code: 'learn_transaction_read_budget' } })
    expect(await interruptions()).toEqual([])
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.reportRenderFailure, args)).toEqual({ recorded: true })
    const first = await readTodayWindowEvents(f, check)
    expect(first).toContainEqual(expect.objectContaining({ kind: 'interrupted', cause: 'delivery' }))
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.reportRenderFailure, args)).toEqual({ recorded: false })
    expect(await readTodayWindowEvents(f, check)).toEqual(first)
    expect.soft(await interruptions()).toEqual([expect.objectContaining({ assessmentOpportunityId: check._id, todayDeliveryInterrupted: true })])
  })
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
    closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1',
  })
}, 30_000)

test('deleting the bound Canvas thread during rollback invalidates the stored admission', async () => {
  const { f, check } = await presentedTodayCheck('canvas', 4)
  const { row, ledger } = await readTodayDomainState(f, check)
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected the bound Canvas thread')
  const { threadId } = row.contextPins.canvas
  await sampleTodayWindow(f, check, async () => {
    await duringTodayGateOutage('responses', async () => {
      expect(await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId })).toMatchObject({ status: 'queued' })
    })
    const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
      q.eq('userId', userId).eq('kind', 'today_authority')).take(8))
    expect(pending).toContainEqual(expect.objectContaining({ todayAuthorityId: ledger?.entries[0]?.authorityId, assessmentOpportunityId: check._id }))
  })
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
    closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1',
  })
}, 30_000)

async function startNativeAdmission(f: TodayFixture, check: Doc<'learnAssessmentOpportunities'>) {
  const { row, session } = await readTodayDomainState(f, check)
  if (row.contextPins.kind !== 'session' || !session) throw new Error('Expected an admission binding')
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: session._id, expectedSessionRevision: session.revision, expectedContentRevision: row.contextPins.contentRevision,
    idempotencyKey: 'start_admitted_rollback_12345',
  })).toMatchObject({ deliveryGrant: { status: 'granted' } })
  return (await readTodayDomainState(f, check)).row
}

test.each(['grant', 'start'] as const)('a native delayed check can resume and submit after a rollback reflow attempt from %s', async step => {
  const { f, check } = await presentedTodayCheck('today')
  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  if (step === 'start') await startNativeAdmission(f, check)
  else {
    const { row } = await readTodayDomainState(f, check)
    expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id, expectedRevision: row.revision,
      idempotencyKey: 'delayed_check_grant_before_rollback_reflow_12345',
    })).toMatchObject({ status: 'granted' })
  }
  const before = await readTodayDomainState(f, check)
  expect(!!before.session?.startedSessionContentId).toBe(step === 'start')
  expect(before.row.phase).toBe('test_open')
  const reflow = await duringTodayGateOutage('responses', async () => {
    return await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
      studyPlanRevisionId: f.graph.studyPlanRevisionId, expectedPlanRecordRevision: 1,
      idempotencyKey: 'delayed_check_rollback_reflow_12345',
    })
  })
  expect(reflow).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await readTodayDomainState(f, check)).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId))).toMatchObject({ activeRevisionId: f.graph.studyPlanRevisionId })
  const row = step === 'grant' ? await startNativeAdmission(f, check) : before.row
  expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'delayed_check_submit_after_rollback_reflow_12345',
    response: { target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
      payload: { kind: 'text', text: 'A saved learner answer after rollback.' } },
  } })).toMatchObject({ kind: 'accepted' })
}, 30_000)

test.each(['responses', 'delivery', 'enrollment'] as const)(
  '33 reflow attempts preserve a started Today check during %s rollback', async gate => {
    const { f, check } = await presentedTodayCheck('today', 4)
    await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
    const row = await startNativeAdmission(f, check)
    const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id }
    const delivery = await f.owner.query(api.learnV2Assessments.getAssessment, reference)
    expect(delivery).toMatchObject({ status: 'delivered' })
    const admission = await readTodayDomainState(f, check)
    const origin = await f.t.run(ctx => ctx.db.get(f.graph.studyPlanRevisionId))
    expect(row.workPlanPinId).toBeDefined()
    const pin = await f.t.run(ctx => ctx.db.get(row.workPlanPinId!))
    expect(pin).toMatchObject({ studyPlanRevisionId: origin!._id, assessmentOpportunityId: check._id })

    const reflow = (index: number) => f.owner.mutation(async ctx => ({
      result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, {
        studyPlanRevisionId: origin!._id, expectedPlanRecordRevision: 1, idempotencyKey: `today_origin_pin_rollback_${index}_12345`,
      }), metrics: await ctx.meta.getTransactionMetrics(),
    }))
    await duringTodayGateOutage(gate, async () => {
      const state = () => f.t.run(async ctx => ({ root: await ctx.db.get(f.graph.studyPlanId),
        origin: await ctx.db.get(origin!._id), pin: await ctx.db.get(row.workPlanPinId!),
        revisions: await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q =>
          q.eq('userId', userId).eq('studyPlanId', f.graph.studyPlanId)).take(35),
      }))
      const before = await state()
      for (let index = 1; index <= 33; index++) {
        const attempt = await reflow(index)
        expect(attempt.result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
        expect(attempt.metrics.documentsWritten.used).toBe(0)
        expect(attempt.metrics.functionsScheduled.used).toBe(0)
      }
      expect(await state()).toEqual(before)
      expect(await readTodayDomainState(f, check)).toEqual(admission)
    })

    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toEqual(delivery)
    expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'submit_today_origin_after_32_reflows',
      response: { target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
        payload: { kind: 'text', text: 'A saved learner answer after reflow.' } },
    } })).toMatchObject({ kind: 'accepted' })
    expect((await reflow(33)).result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  }, 60_000)

const nativeSubmissionGates = ['responses', 'delivery', 'enrollment', 'protocol', 'LEARN_V2_ENABLED', 'OPENROUTER_API_KEY',
  'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID'] as const
test.each([
  ...nativeSubmissionGates.map(gate => ['today', gate] as const),
  ...(['responses', 'delivery', 'enrollment', 'LEARN_V2_ENABLED', 'LEARN_ADAPTIVE_V2_PILOT_MANIFEST'] as const).map(gate => ['canvas', gate] as const),
])('a rejected %s answer while %s is off cannot become a learner miss', async (surface, gate) => {
  const { f, check } = await presentedTodayCheck(surface, 4)
  const submit = surface === 'canvas'
    ? await attach(f, check, true).then(({ stage }) => () => f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      ...stage, ...(gate === 'LEARN_V2_ENABLED' ? { assessmentOpportunityId: check._id } : {}),
    }))
    : await startNativeAdmission(f, check).then(row => () => f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: { version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'submit_admitted_rollback_12345',
        response: { target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
          payload: { kind: 'text', text: 'A saved learner answer.' } } },
    }))
  await sampleTodayWindow(f, check, async () => {
    const attempt = () => duringTodayGateOutage(gate, submit)
    const refusal = surface === 'canvas' && gate === 'LEARN_V2_ENABLED'
      ? await duringTodayGateOutage('responses', () => duringTodayGateOutage('scoring', attempt)) : await attempt()
    expect(refusal).toMatchObject({ kind: expect.stringMatching(/^(disabled|rejected)$/u) })
  })
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
    closedAt: check.closeAt, reasonCode: 'system_today_response_refused_v1',
  })
})

test('an incomplete rollback submission leaves the admission and response receipts untouched', async () => {
  const { f, check } = await presentedTodayCheck('today', 4)
  const row = await startNativeAdmission(f, check)
  const receipts = () => f.t.run(ctx => ctx.db.query('learnResponseCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
  const before = await receipts()
  await duringTodayGateOutage('responses', async () => {
    expect(await f.owner.mutation(ctx => ctx.runMutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'incomplete_rollback_submission_12345',
      response: { target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
        payload: { kind: 'text', text: 'A saved learner answer.' } },
    } }, { transactionLimits: { bytesRead: 1024 * 1024 } }))).toMatchObject({ kind: 'retryable', reasonCode: 'verification_incomplete' })
  })
  expect((await readTodayDomainState(f, check)).row).toEqual(row)
  expect(await receipts()).toEqual(before)
})

test.each([['today', 'responses'], ['today', 'full'], ['canvas', 'full']] as const)(
  'the compatibility %s submission uses the same refusal during %s rollback', async (surface, rollback) => {
  const { f, check } = await presentedTodayCheck(surface, 4)
  const attached = surface === 'canvas' ? (await attach(f, check, true)).attached : null
  const row = attached ? (await readTodayDomainState(f, check)).row : await startNativeAdmission(f, check)
  if (row.contextPins.kind !== 'session') throw new Error('Expected a started admission')
  const pins = row.contextPins
  const args = { studySessionId: pins.studySessionId, expectedSessionRevision: pins.sessionRevision, expectedContentRevision: pins.contentRevision,
    expectedPlanRecordRevision: pins.planRecordRevision, expectedBlueprintRecordRevision: row.blueprintRecordRevision,
    response: 'A saved learner answer.', confidence: 3, idempotencyKey: 'compatibility_today_refusal_12345' }
  const addressed = rollback === 'full' ? { ...args, assessmentOpportunityId: row._id } : args
  const submit = async () => attached ? await f.owner.action(api.learnAdaptive.submitResponse, { ...addressed, threadId: attached.threadId, activityId: attached.activityId })
    : await f.owner.action(api.learnV2Mastery.submitMasteryAttempt, addressed)
  await sampleTodayWindow(f, check, () => duringTodayGateOutage('responses', async () => {
    const result = rollback === 'full' ? await duringTodayGateOutage('scoring', () => duringTodayGateOutage('LEARN_V2_ENABLED', submit)) : await submit()
    expect(result).toMatchObject({ ...(surface === 'canvas' ? { kind: 'invalid' } : { status: 'invalid' }), code: rollback === 'full' ? 'unavailable' : 'disabled' })
  }))
  await processTodayClose(f, check)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
    closedAt: check.closeAt, reasonCode: 'system_today_response_refused_v1',
  })
})

test.each(['assessment', 'assessment-state', 'rollback-assessment', 'rollback-assessment-state', 'rollback-grant', 'rollback-grant-shutdown',
  'rollback-delivery', 'rollback-canvas-delivery', 'rollback-canvas-delivery-shutdown', 'acknowledgment',
  'admit-help', 'deliver-help', 'authorize-help', 'record-assistance', 'record-assistance-shutdown', 'terminalization'] as const)(
  'a refused %s between samples journals the stored admission', async step => {
    const canvas = step === 'rollback-canvas-delivery' || step === 'rollback-canvas-delivery-shutdown'
    const { f, check } = await presentedTodayCheck(canvas ? 'canvas' : 'today', 4)
    const state = await readTodayDomainState(f, check)
    const { row, session } = state
    if (!session || row.contextPins.kind !== 'session') throw new Error('Expected an admission binding')
    const pins = row.contextPins
    if (canvas) await attach(f, check, true)
    else if (['assessment', 'assessment-state', 'rollback-assessment', 'rollback-assessment-state', 'rollback-delivery', 'record-assistance', 'record-assistance-shutdown'].includes(step)) await startNativeAdmission(f, check)
    const idempotencyKey = 'rollback_registered_refusal_12345'
    const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: check._id } as const
    const phase = (await readTodayDomainState(f, check)).row
    if (step === 'acknowledgment') {
      const ledger = state.ledger!
      await f.t.run(ctx => ctx.db.patch(ledger._id, { entries: ledger.entries.map(entry => ({ ...entry, presentedAt: undefined, presentationAfterRevision: undefined })) }))
    }
    await sampleTodayWindow(f, check, async () => {
      const gate = step === 'assessment' ? 'OPENROUTER_API_KEY' : step === 'assessment-state' ? 'delivery' : 'responses'
      await duringTodayGateOutage(gate, async () => {
        switch (step) {
          case 'assessment': case 'assessment-state': case 'rollback-assessment': case 'rollback-assessment-state': {
            const state = step.endsWith('-state')
            const query = state ? api.learnV2Assessments.getAssessmentState : api.learnV2Assessments.getAssessment
            const deliver = state ? api.learnV2Assessments.getAssessmentStateDelivery : api.learnV2Assessments.getAssessmentDelivery
            await expect(f.owner.query(query, reference)).rejects.toMatchObject({ data: { code: 'help_delivery_required' } })
            expect(await f.owner.mutation(deliver, { ...reference, idempotencyKey })).toMatchObject({ value: { status: gate === 'responses' ? 'disabled' : 'unavailable' } })
            break
          }
          case 'rollback-grant': case 'rollback-grant-shutdown': {
            const grant = () => f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
              ...reference, expectedRevision: row.revision, idempotencyKey,
            })
            if (step === 'rollback-grant') expect(await grant()).toMatchObject({ status: 'disabled' })
            else await duringTodayGateOutage('LEARN_V2_ENABLED', async () => {
              expect(await grant()).toMatchObject({ status: 'unavailable' })
            })
            break
          }
          case 'rollback-delivery': {
            const args = { studySessionId: session._id }
            await expect(f.owner.query(api.learnV2SessionContent.getSessionContent, args)).rejects.toMatchObject({ data: { code: 'help_delivery_required' } })
            expect(await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { ...args, idempotencyKey })).toMatchObject({ value: null })
            break
          }
          case 'rollback-canvas-delivery': case 'rollback-canvas-delivery-shutdown': {
            const deliver = async (args: { threadId: Id<'learningThreads'>, checkReference?: string, assessmentOpportunityId?: Id<'learnAssessmentOpportunities'> }) => {
              await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)).rejects.toMatchObject({ data: { code: 'help_delivery_required' } })
              expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...args, idempotencyKey })).toMatchObject({ value: null })
            }
            if (step === 'rollback-canvas-delivery') await deliver({ threadId: pins.canvas!.threadId, checkReference: check.delayedCheckId })
            else await duringTodayGateOutage('LEARN_V2_ENABLED', () => deliver({ threadId: pins.canvas!.threadId, assessmentOpportunityId: check._id }))
            break
          }
          case 'acknowledgment': {
            const entry = state.ledger!.entries[0]!
            expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
              assessmentOpportunityId: check._id, ledgerRevision: entry.revision,
            })).toEqual({ status: 'disabled' })
            break
          }
          case 'admit-help': case 'deliver-help': {
            const help = step === 'admit-help' ? api.learnV2Assistance.admitHelp : api.learnV2Assistance.deliverHelp
            expect(await f.owner.mutation(help, { version: LEARN_HELP_ADMISSION_VERSION, kind: 'source', idempotencyKey,
              scope: { references: [{ kind: 'learning_void', id: row.learningVoidId }] },
            })).toMatchObject({ status: 'denied', reasonCode: 'unavailable' })
            break
          }
          case 'authorize-help':
            expect(await f.owner.mutation(api.learnV2Assistance.authorizeAssistance, { ...reference, kind: 'hint', idempotencyKey }))
              .toMatchObject({ status: 'denied', reasonCode: 'disabled' })
            break
          case 'record-assistance': case 'record-assistance-shutdown': {
            if (phase.contextPins.kind !== 'session') throw new Error('Expected a started admission')
            const request = { studySessionId: session._id, expectedSessionRevision: phase.contextPins.sessionRevision, kind: 'substantive_hint' as const,
              ...(step === 'record-assistance-shutdown' ? { assessmentOpportunityId: check._id } : {}) }
            const assist = () => f.owner.mutation(api.learnV2Mastery.recordAssistanceUse, request)
            const result = step === 'record-assistance-shutdown' ? await duringTodayGateOutage('LEARN_V2_ENABLED', assist) : await assist()
            expect(result).toMatchObject({ status: 'denied', reasonCode: 'unavailable' })
            break
          }
          case 'terminalization':
            expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
              version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: reference.assessmentOpportunityId },
              expectedRevision: phase.revision, reason: 'cancelled', idempotencyKey,
            })).toMatchObject({ status: 'disabled' })
        }
      })
      if (step === 'acknowledgment') expect(await f.owner.mutation(api.learnV2Today.recordCheckPresentation, {
        assessmentOpportunityId: check._id, ledgerRevision: state.ledger!.entries[0]!.revision,
      })).toEqual({ status: 'recorded' })
    })
    const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
      q.eq('userId', userId).eq('kind', 'today_authority')).take(8))
    expect(pending).toContainEqual(expect.objectContaining({ assessmentOpportunityId: row._id, todayDeliveryInterrupted: true }))
    await runLearnDueCron(f.t)
    expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
      closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1',
    })
  })

test.each(['admit-help', 'deliver-help'] as const)(
  'mixed ordinary and pilot %s during an active Today gate interruption denies with PILOT_GENERATION_OFF without mutating ordinary journals',
  async step => {
    const { f, check } = await presentedTodayCheck('today', 4)
    const { row } = await readTodayDomainState(f, check)
    const ordinaryFolderId = (await f.t.run(ctx => ctx.db.get(row.learningVoidId)))!.folderId
    const pilotVoidId = (await f.t.mutation(internal.learnV2PilotSpaces.create, {
      tokenIdentifier: userId, idempotencyKey: `today_gate_pilot_space_${step}`,
    }))!
    const pilotFolderId = (await f.t.run(ctx => ctx.db.get(pilotVoidId)))!.folderId
    const help = step === 'admit-help' ? api.learnV2Assistance.admitHelp : api.learnV2Assistance.deliverHelp
    const eventsBefore = await f.t.run(ctx => ctx.db.query('learnMeasurementTodayWindowEvents')
      .withIndex('by_userId_and_opportunityId_and_eventKey', q => q.eq('userId', userId).eq('opportunityId', row._id)).take(16))

    await sampleTodayWindow(f, check, async () => {
      await duringTodayGateOutage('responses', async () => {
        expect(await f.owner.mutation(help, {
          version: LEARN_HELP_ADMISSION_VERSION, kind: 'source', idempotencyKey: 'mixed_pilot_today_gate_12345',
          scope: { references: [{ kind: 'learning_void', id: row.learningVoidId }, { kind: 'folder', id: pilotFolderId }] },
        })).toEqual({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF })
        expect(await f.owner.mutation(help, {
          version: LEARN_HELP_ADMISSION_VERSION, kind: 'source', idempotencyKey: 'secondary_pilot_today_gate_12345',
          scope: { references: [{ kind: 'learning_void', id: row.learningVoidId }] },
          pilotTarget: { kind: 'learning_void', id: pilotVoidId },
        })).toEqual({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF })
        expect(await f.owner.mutation(help, {
          version: LEARN_HELP_ADMISSION_VERSION, kind: 'source', idempotencyKey: 'pure_pilot_today_gate_12345',
          scope: { references: [{ kind: 'folder', id: pilotFolderId }] },
        })).toEqual({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF })

        const pilotDocId = await f.t.run(async ctx => {
          const marker = (await ctx.db.query('learnPilotFolderTombstones')
            .withIndex('by_folderId', q => q.eq('folderId', pilotFolderId)).unique())!
          await ctx.db.patch(marker._id, { provisionedOnly: undefined })
          const docId = await ctx.db.insert('documents', {
            userId, folderId: pilotFolderId, filename: 'pilot-secret.txt', status: 'success',
            fileSize: 1, sourceRevision: 'pilot.r1', contentHash: 'd'.repeat(64), r2Key: 'fixture/pilot-secret',
            pilotScoped: true,
          })
          await ctx.db.insert('learnPilotRetirementRows', {
            markerId: marker._id, table: 'documents', rowId: docId, deleted: false,
          })
          return docId
        })
        expect(await f.owner.mutation(help, {
          version: LEARN_HELP_ADMISSION_VERSION, kind: 'source', idempotencyKey: 'ordinary_void_pilot_doc_12345',
          scope: { references: [{ kind: 'learning_void', id: row.learningVoidId }] },
          pilotTarget: { kind: 'document', id: pilotDocId },
        })).toEqual({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF })
        expect(await f.owner.mutation(help, {
          version: LEARN_HELP_ADMISSION_VERSION, kind: 'source', idempotencyKey: 'ordinary_folder_pilot_doc_12345',
          scope: { references: [{ kind: 'folder', id: ordinaryFolderId }] },
          pilotTarget: { kind: 'document', id: pilotDocId },
        })).toEqual({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF })
        if (step === 'admit-help') {
          await expect(f.owner.mutation(api.learnV2Assistance.admitHelp, {
            version: LEARN_HELP_ADMISSION_VERSION, kind: 'audio', ordinaryOnly: true, idempotencyKey: 'audio_pilot_doc_12345',
            scope: { references: [{ kind: 'folder', id: ordinaryFolderId }] },
            audioSources: { documentIds: [pilotDocId] },
          })).rejects.toThrow(PILOT_GENERATION_OFF)
        }
      })
    })

    const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
      q.eq('userId', userId).eq('kind', 'today_authority')).take(8))
    expect(pending.filter(item => item.assessmentOpportunityId === row._id && item.todayDeliveryInterrupted === true)).toEqual([])
    const eventsAfter = await f.t.run(ctx => ctx.db.query('learnMeasurementTodayWindowEvents')
      .withIndex('by_userId_and_opportunityId_and_eventKey', q => q.eq('userId', userId).eq('opportunityId', row._id)).take(16))
    expect(eventsAfter).toEqual(eventsBefore)
    await runLearnDueCron(f.t)
    expect((await readTodayDomainState(f, check)).row.todayWindowOutcome?.reasonCode).not.toBe('system_today_authority_lost_v1')
  }, 15_000)

test.each(['start', 'rollback-start', 'grant', 'delivery', 'canvas-attach', 'canvas-delivery'] as const)('a refused %s between coverage samples prevents a learner miss', async step => {
  const surface = step === 'canvas-attach' || step === 'canvas-delivery' ? 'canvas' : 'today'
  const { f, check } = await presentedTodayCheck(surface, 4)
  const { row, session } = await readTodayDomainState(f, check)
  if (row.contextPins.kind !== 'session' || !session) throw new Error('Expected an admission binding')
  const request = { studySessionId: session._id, expectedSessionRevision: session.revision, expectedContentRevision: row.contextPins.contentRevision,
    idempotencyKey: 'between_samples_start_12345', ...(step === 'rollback-start' ? {} : { assessmentOpportunityId: row._id }) }
  if (step === 'delivery') await f.owner.mutation(api.learnV2SessionContent.startStudySession, request)
  if (step === 'canvas-delivery') await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: session._id, expectedSessionRevision: session.revision, idempotencyKey: 'between_samples_canvas_attach_12345',
  })
  for (let sample = 0; sample <= 4; sample++) {
    vi.setSystemTime(check.openAt + sample * 60_000)
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
    if (sample !== 1) continue
    vi.setSystemTime(Date.now() + 30_000)
    if (step === 'rollback-start') policy.responses = false
    else vi.stubEnv(step === 'grant' ? 'CLOUDFLARE_AI_GATEWAY_ID' : 'LEARN_V2_ENABLED', '')
    if (step === 'start' || step === 'rollback-start')
      expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, request)).toMatchObject({ status: 'unavailable' })
    if (step === 'grant') expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id, expectedRevision: row.revision, idempotencyKey: 'between_samples_grant_12345',
    })).toMatchObject({ status: 'unavailable' })
    if (step === 'delivery') {
      const args = { studySessionId: session._id, assessmentOpportunityId: row._id }
      await expect(f.owner.query(api.learnV2SessionContent.getSessionContent, args)).rejects.toMatchObject({ data: { code: 'help_delivery_required' } })
      expect(await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { ...args, idempotencyKey: 'between_samples_delivery_12345' }))
        .toMatchObject({ value: null })
    }
    if (step === 'canvas-attach') expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: session._id, expectedSessionRevision: session.revision, idempotencyKey: 'between_samples_canvas_attach_12345', assessmentOpportunityId: row._id,
    })).toMatchObject({ kind: 'not_admitted' })
    if (step === 'canvas-delivery') {
      const args = { threadId: row.contextPins.canvas!.threadId, checkReference: check.delayedCheckId, assessmentOpportunityId: row._id }
      await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)).rejects.toMatchObject({ data: { code: 'help_delivery_required' } })
      expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...args, idempotencyKey: 'between_samples_canvas_delivery_12345' }))
        .toMatchObject({ value: null })
    }
    policy.responses = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'synthetic-unused')
  }
  const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_kind_and_dueAt', q =>
    q.eq('userId', userId).eq('kind', 'today_authority')).take(8))
  expect(pending).toContainEqual(expect.objectContaining({ assessmentOpportunityId: row._id, todayDeliveryInterrupted: true }))
  await runLearnDueCron(f.t)
  expect((await readTodayDomainState(f, check)).row.todayWindowOutcome).toEqual({
    closedAt: check.closeAt, reasonCode: 'system_today_authority_lost_v1',
  })
})

test.each(['LEARN_V2_ENABLED', 'OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID', 'responses', 'delivery',
  'enrollment', 'protocol', 'pilotManifest', 'pilotApproval', 'pilotRollback', 'pilotMembership', 'pilotModel', 'pilotWindow',
  'pilotActivityContract', 'pilotEvaluationContract', 'operator'] as const)(
  'the coverage observer records the same closed check gate for %s', async gate => {
    const { f, check } = await presentedTodayCheck('canvas', 4)
    const observe = internal.learnV2Access.recordTodayDeliveryCoverage
    await f.t.mutation(observe, {})
    vi.setSystemTime(check.openAt + 60_000)
    const manifest = ADAPTIVE_V2_PILOT_MANIFEST
    switch (gate) {
      case 'responses': case 'delivery': case 'enrollment': policy[gate] = false; break
      case 'protocol': policy.protocol = null; break
      case 'pilotManifest': vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'unavailable'); break
      case 'pilotApproval': Object.assign(manifest, { pilotApproved: false }); break
      case 'pilotRollback': Object.assign(manifest.rollback, { enabled: true }); break
      case 'pilotMembership': manifest.cohort.subjectHashes.splice(0, 1, await privacyDigest('other-learner')); break
      case 'pilotModel': manifest.modelPolicies[0] = { ...manifest.modelPolicies[0]!, model: 'other/model' }; break
      case 'pilotWindow': Object.assign(manifest, { endsAt: new Date(Date.now()).toISOString() }); break
      case 'pilotActivityContract': Object.assign(manifest, { activityContractVersions: ['other-activity-contract'] }); break
      case 'pilotEvaluationContract': Object.assign(manifest, { evaluationContractVersions: ['other-evaluation-contract'] }); break
      case 'operator': await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false }); break
      default: vi.stubEnv(gate, '')
    }
    await f.t.mutation(observe, {})
    const { ledger } = await readTodayDomainState(f, check)
    const last = await f.t.run(ctx => ctx.db.query('learnMeasurementTodayCoverage').withIndex('by_surface_and_canvasSubject_and_startedAt', q =>
      q.eq('surface', 'canvas').eq('canvasSubject', ledger!.entries[0]!.canvasSubject)).order('desc').first())
    expect(last).toMatchObject({ allGatesOn: false, startedAt: Date.now() })
    if (gate === 'LEARN_V2_ENABLED') await expect(f.owner.query(api.learnV2Today.getToday, {})).rejects.toThrow('Learn V2 access denied')
    else {
      const today = await f.owner.query(api.learnV2Today.getToday, {})
      expect('admittedChecks' in today ? today.admittedChecks ?? [] : []).toEqual([])
    }
  },
)

test('legacy expiry skips a check linked to another learner’s assignment', async () => {
  const { f, check } = await presentedTodayCheck()
  const { stage } = await attach(f, check, true)
  const foreign = 'https://auth.example.com|legacy-expiry-other'
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...assignment } = (await ctx.db.get(check.assignmentId!))!
    if (assignment.status !== 'admitted') throw new Error('Expected admitted assignment')
    const assignmentId = await ctx.db.insert('learnMeasurementAssignments', { ...assignment, userId: foreign,
      flow: 'v2_canvas', entryPoint: 'canvas', checkSurface: undefined, assignmentKey: 'foreign-legacy-expiry' })
    const row = (await ctx.db.get(check._id))!
    if (row.contextPins.kind !== 'session') throw new Error('Expected session pins')
    await ctx.db.patch(check._id, { assignmentId, todayAdmission: undefined, contextPins: { ...row.contextPins, checkSurface: undefined } })
  })
  const read = () => f.t.run(async ctx => ({
    row: await ctx.db.get(check._id), session: await getLearnSession(ctx, stage.studySessionId),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId',
      q => q.eq('userId', userId).eq('fact.assessmentOpportunityId', check._id)).take(10),
  }))
  const before = await read()
  vi.setSystemTime(check.closeAt + 1)
  const expired = await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
    learningVoidId: check.learningVoidId, idempotencyKey: 'skip_foreign_legacy_expiry_12345',
  })
  expect(expired.missedSessionIds).not.toContain(stage.studySessionId)
  expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, {
    studySessionId: stage.studySessionId, expectedSessionRevision: stage.expectedSessionRevision,
    idempotencyKey: 'skip_foreign_addressed_expiry_12345',
  })).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await read()).toEqual(before)
}, 120_000)
