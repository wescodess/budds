/// <reference types="vite/client" />
import { makeFunctionReference } from 'convex/server'
import { getDocumentSize, type Value } from 'convex/values'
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
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import type { Doc, Id } from './_generated/dataModel'
import * as privacyContext from './lib/learnV2PrivacyReadContext'
import { loadReadyCanvas, readCanvasCheckPointerForOwner } from './learnAdaptiveCanvas'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { prepareSavedLearnModelScoring } from './lib/learnV2MeasurementScoring'
import { LEARN_REPORT_APPROVALS, reportControl } from './lib/learnV2MeasurementReportAccess'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, learnReportFactPayloadSchema } from '../shared/learn-v2-measurement-report'
import { seedFixedCheckPlan } from '../tests/fixtures/learn-v2-fixed-check-plan'
import * as dedicatedChecks from './lib/learnV2DelayedDelivery'
import * as canvasPreparation from './learnAdaptiveCanvas'
import { LEARN_CHECK_SURFACE_VERSION, LEARN_V2_MEASUREMENT_ADMISSION_REASONS } from '../shared/learn-v2-measurement'
import { todayCheckLabel } from './lib/learnV2TodayCheckLabel'
import { replaceMeasurementOpportunity } from '../tests/fixtures/learn-v2-measurement-replacement'
import { LEARN_DELAYED_DELIVERY_VERSION, MAX_LEARN_DEDICATED_CHECKS } from './lib/learnV2FixedChecks'
import { LEARN_DELAYED_CONTENT_BYTES, LEARN_HOT_ROW_BYTES, LEARN_INLINE_PLAN_ROW_BYTES } from './lib/learnV2StorageBounds'

let policy = vi.hoisted(() => ({ pointers: true, responses: true, enrollment: true, delivery: true, reports: false, evidenceRows: 64, protocol: null as unknown, scorer: null as unknown }))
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
    get enrollment() { return policy.enrollment }, get delivery() { return policy.delivery }, scoring: true, get responses() { return policy.responses }, get reports() { return policy.reports },
    get todayCanvasChecks() { return policy.pointers } } }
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
const applyDue = makeFunctionReference<'mutation', { userId: string, workId: Id<'learnMeasurementDueWork'>, generation: number }>('learnV2MeasurementDueWork:applyDelayedCheckWork')
const invalidateFamily = makeFunctionReference<'mutation', { tokenIdentifier: string, familyId: Id<'learnMeasurementFamilies'>,
  expectedRecordRevision: number, reasonCode: 'retired' }>('learnV2MeasurementItems:invalidateFamily')
const enrollProspect = makeFunctionReference<'mutation', { studySessionId: Id<'studySessions'>, familyId: Id<'learnMeasurementFamilies'>,
  entryPoint: 'today' }>('learnV2Measurement:enrollProspect')
const NOW = Date.parse('2027-03-07T15:00:00Z')

function setUpPointerTest() {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  policy = { pointers: true, responses: true, enrollment: true, delivery: true, reports: false, evidenceRows: 64, protocol: null, scorer: null }
  LEARN_REPORT_APPROVALS.splice(0)
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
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
  test?: Awaited<ReturnType<typeof canvasFamilyFixture>>['t'], fixtureKey?: string, teaching?: DeliveryTeachingShape, closeDayOffset?: number } = {}) {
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
    windows: protocol.windows.map(window => ({ ...window, closeDayOffset: options.closeDayOffset ?? window.closeDayOffset })) }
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
  const session = (await f.t.run(ctx => ctx.db.get(opportunity.contextPins.kind === 'session' ? opportunity.contextPins.studySessionId : f.graph.studySessionId)))!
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
  test?: Awaited<ReturnType<typeof canvasFamilyFixture>>['t'], fixtureKey?: string } = {}) {
  const f = await fixture({ reserveCount: options.reserveCount ?? 1, closeDayOffset: 31, inventory: options.inventory,
    test: options.test, fixtureKey: options.fixtureKey })
  await f.start()
  const cold = await coldFor(f)
  const opened = await attach(f, cold)
  expect((await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).kind).toBe('accepted')
  if (options.teach !== false) {
    vi.setSystemTime(options.taughtAt ?? NOW)
    await f.start()
    const delivery = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
      idempotencyKey: 'timing_teaching_delivery_1234567890' })
    if (!delivery.value) throw new Error(`Expected teaching delivery: ${JSON.stringify(delivery.admission)}`)
    expect(delivery.value?.blocks.length).toBeGreaterThan(0)
  }
  const delayed = (await f.opportunities()).find(row => row.horizonDays === 7)!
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
    await f.t.mutation(due, { userId, through: Date.now() })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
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
  expect(canvas?.checkReceipt?.checkTiming).toEqual({ version: LEARN_CANVAS_CHECK_TIMING_VERSION, timing: 'retained' })
  expect(canvas?.assessment?.checkTiming).toEqual(canvas?.checkReceipt?.checkTiming)
  expect(canvas?.checkReceipt?.assessmentPurpose).toBe('retained_transfer')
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
  policy.pointers = false
  expect((await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId }))?.assessment).toEqual(legacyAssessment)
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
  const delivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: opened.attached.threadId,
    checkReference: row.delayedCheckId, idempotencyKey: 'purpose_rollback_receipt_1234567890' })
  expect(delivery.value?.checkReceipt).toEqual(disabled?.checkReceipt)
  expect(delivery.value?.assessment?.assessmentPurpose).toBe('measurement_cold')
  const withoutBody = await f.owner.query(ctx => loadReadyCanvas(ctx, userId, opened.attached.threadId,
    { checkReference: row.delayedCheckId, includeSavedResponse: false }))
  expect(withoutBody?.checkReceipt).toMatchObject({ assessmentPurpose: 'measurement_cold', body: { bodyAvailability: 'unavailable' } })
  expect(withoutBody?.assessment?.assessmentPurpose).toBe('measurement_cold')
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
  expect(responsesOff?.checkReceipt).toBeUndefined()
  expect(responsesOff?.assessment).not.toHaveProperty('assessmentPurpose')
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
  const lesson = await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))
  await f.start()
  const cold = (await f.opportunities())[0]!
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated session')
  expect(cold.contextPins.studySessionId).not.toBe(f.graph.studySessionId)
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toEqual(lesson)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId,
    assessment: { kind: 'check', check: { state: 'ready' } }, checkPointers: { checks: [expect.objectContaining({ state: 'ready' })] } })
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.studySessionId })).toMatchObject({ blocks: [] })
  const opened = await attach(f, cold)
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  expect(accepted.kind).toBe('accepted')
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toEqual(lesson)
  expect(await f.t.run(ctx => ctx.db.get(opened.stage.studySessionId))).toMatchObject({ status: 'completed' })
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

test('dedicated cold checks retain their frozen binding through repeated lesson reflows and rollback', async () => {
  vi.setSystemTime(NOW - 8 * 60 * 60_000)
  const f = await fixture()
  await f.start()
  const cold = await coldFor(f)
  if (cold.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  vi.setSystemTime(NOW - 8 * 60 * 60_000 + 30 * 60_000 + 1000)
  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  const first = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'cold_check_first_reflow_1234567890' })
  expect(first.preservedSessionIds).toContain(cold.contextPins.studySessionId)
  policy.pointers = false
  const active = (await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId)))!.activeRevisionId!
  const second = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: active,
    expectedPlanRecordRevision: 1, idempotencyKey: 'cold_check_second_reflow_1234567890' })
  expect(second.preservedSessionIds).toContain(cold.contextPins.studySessionId)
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
    expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toMatchObject({ status: enabled ? 'in_progress' : 'ready' })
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
  'a due unanswered %s check is settled before the later lesson starts and delivers', async state => {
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
    const [phase, operationalEligibility] = state.startsWith('test_open') ? ['test_open', 'blocked'] : state.split('_')
    expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase, operationalEligibility })
    const later = await anotherTodayLesson(f)
    await f.t.run(ctx => ctx.db.patch(later, { scheduledStartAt: Date.now() }))
    expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: later, assessment: { kind: 'teach' } })
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: later, expectedSessionRevision: 2,
      expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: `settled_start_${state}` })).toMatchObject({ status: 'in_progress' })
    await expectTeachingDelivery(f, later, state)
    expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'canvas_not_admitted' })
    expect(await f.t.run(ctx => ctx.db.get(cold._id))).toEqual(savedCold)
    const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', delayed._id)).take(16))
    expect(facts.some(row => row.fact.kind === 'opportunity' && row.fact.status === 'blocked' && row.fact.reasonCode === 'canvas_not_admitted')).toBe(true)
    expect(facts.some(row => row.fact.kind === 'opportunity' && row.fact.status === 'cancelled' && row.fact.reasonCode === 'canvas_not_admitted')).toBe(true)
    expect(facts.some(row => row.fact.kind === 'opportunity' && row.fact.reasonCode === 'missed_window')).toBe(false)
    expect((await f.opportunities()).filter(row => ['measurement_cold', 'measurement_delayed', 'retained_transfer'].includes(row.purpose.kind)
      && row.submissionId === undefined && row.openAt <= Date.now() && row.closeAt > Date.now()
      && ['preparing', 'ready', 'test_open'].includes(row.phase))).toEqual([])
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
  expect(await f.t.run(ctx => ctx.db.get(dedicated))).toMatchObject({ status: 'cancelled', auditReasonCode: 'canvas_not_admitted' })
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
    idempotencyKey: `cold_${revocation}_revoked_lesson_1234567890` })
  expect(JSON.stringify(teaching)).toContain('TEACHING-CANARY')
})

test.each(['entitlement', 'pilot'] as const)('a ready day-7 check that loses its Canvas %s opens the later lesson and closes as an access block', async revocation => {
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
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'canvas_not_admitted' })
  const teaching = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: later,
    idempotencyKey: `delayed_${revocation}_revoked_lesson_1234567890` })
  expect(JSON.stringify(teaching)).toContain('TEACHING-CANARY')
  vi.setSystemTime(delayed.closeAt + 1000)
  await f.t.mutation(due, { userId, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'canvas_not_admitted' })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', delayed._id)).take(8))
  expect(facts.map(row => row.fact.kind === 'opportunity' ? row.fact.reasonCode ?? null : null)).not.toContain('missed_window')
  expect(facts.findLast(row => row.fact.kind === 'opportunity' && ['eligible', 'blocked', 'pending'].includes(row.fact.status))?.fact)
    .toMatchObject({ status: 'blocked', reasonCode: 'canvas_not_admitted' })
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
  const lesson = await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))
  const failure = vi.spyOn(dedicatedChecks, 'bindLearnDelayedCheck').mockRejectedValue(new Error('Learn source validation budget exhausted'))
  await expect(f.start()).rejects.toThrow('Learn source validation budget exhausted')
  for (const rows of await Promise.all([
    f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(2)),
    f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(2)),
    f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').take(2)),
    f.t.run(ctx => ctx.db.query('learnMeasurementSourceWatermarks').take(2)),
    f.t.run(ctx => ctx.db.query('learnActivityCommandReceipts').take(2)),
  ])) expect(rows).toEqual([])
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toEqual(lesson)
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
  expect(await f.t.run(ctx => ctx.db.get(check.stage.studySessionId))).toMatchObject({ status: 'completed' })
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
      version: 'learn-v2.canvas-check-receipt.v1', reference: row.delayedCheckId, state: expected, submissionId: accepted.submissionId,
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

test('saved receipt reads propagate resource exhaustion instead of relabelling it', async () => {
  const f = await fixture({ inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await f.start()
  const row = (await f.opportunities())[0]!
  const opened = await attach(f, row)
  await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 64, options))
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).rejects.toThrow('Learn source validation budget exhausted')
  await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: opened.attached.threadId, checkReference: row.delayedCheckId }))
    .rejects.toThrow('Learn source validation budget exhausted')
})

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
  const session = (await f.t.run(ctx => ctx.db.get(f.graph.studySessionId)))!
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: session.revision, idempotencyKey: 'revoked_pointer_attach_1234567890' })).toMatchObject({ kind: 'not_admitted' })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(3))).toHaveLength(opened ? 1 : 0)
  expect((await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: pointers[0]!.destination.threadId }))?.responsePrompt ?? null).toBeNull()
})

test('pointer readers propagate an exhausted shared read budget', async () => {
  const f = await fixture()
  await f.start()
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 1, options))
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).rejects.toThrow('Learn source validation budget exhausted')
  await expect(f.owner.query(api.learnV2Today.getToday, {})).rejects.toThrow('Learn source validation budget exhausted')
})

test('ready-pointer validation propagates exhaustion inside its full authority check', async () => {
  const f = await fixture({ inventory: { claims: 32, supports: 2, sources: 64, backingDocuments: true } })
  await f.start()
  const original = privacyContext.createResponsePrivacyReadContext
  vi.spyOn(privacyContext, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner, _limit, options) => original(ctx, owner, 64, options))
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).rejects.toThrow('Learn source validation budget exhausted')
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
})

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
}, 60_000)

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
    const session = (await f.t.run(ctx => ctx.db.get(f.graph.studySessionId)))!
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
  const session = (await f.t.run(ctx => ctx.db.get(ready.contextPins.kind === 'session' ? ready.contextPins.studySessionId : f.graph.studySessionId)))!
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: session._id,
    assessment: { kind: 'check', state: { phase: 'ready' } }, checkPointers: { checks: [] } })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: session._id,
    expectedSessionRevision: session.revision, expectedContentRevision: ready.contextPins.contentRevision,
    idempotencyKey: 'legacy_delayed_start_1234567890', entryPoint: 'today' })).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: ready._id })).toMatchObject({ status: 'delivered' })
  expect(await f.read()).toEqual([])
})

async function mixedTodayChecks() {
  policy.pointers = false
  const today = await fixture({ fixtureKey: 'today-capacity-1' })
  await today.start('session_deep_link')
  const todayCold = await coldFor(today)
  expect(await today.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'cross_void_today_cold_save_12345',
    response: { target: { assessmentOpportunityId: todayCold._id }, expectedRevision: todayCold.revision,
      payload: { kind: 'text', text: 'My Today cold answer.' } },
  } })).toMatchObject({ kind: 'accepted' })

  policy.pointers = true
  const canvas = await fixture({ test: today.t, fixtureKey: 'today-capacity-2' })
  await canvas.start()
  const canvasCold = await coldFor(canvas)
  const opened = await attach(canvas, canvasCold)
  expect(await canvas.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, opened.stage)).toMatchObject({ kind: 'accepted' })

  const expiredReservations = [todayCold, canvasCold].map((cold, index) => ({ userId,
    studyPlanRevisionId: [today, canvas][index]!.graph.studyPlanRevisionId, primaryObjectiveId: cold.objectiveId, status: 'ready' as const, revision: 1,
    schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION, assessmentPurpose: 'measurement_delayed' as const,
    assessmentOpportunityId: cold._id, scheduledStartAt: NOW - 2000, scheduledEndAt: NOW - 1000 }))
  const readDay7 = (f: typeof today) => f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8))
    .then(rows => rows.find(row => row.horizonDays === 7)!)
  const open = async () => {
    vi.setSystemTime((await readDay7(today)).openAt + 1000)
    await today.t.mutation(due, { userId, through: Date.now() })
    await today.t.finishAllScheduledFunctions(vi.runAllTimers)
    const delayed = await readDay7(today)
    expect(delayed).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible' })
    if (delayed.contextPins.kind !== 'session') throw new Error('Expected Today session pins')
    return { ...delayed, contextPins: delayed.contextPins }
  }
  return { today, canvas, expiredReservations, readDay7, open }
}

test('a due Today check and Canvas pointers survive the combined dedicated count of two Voids', async () => {
  const { today, canvas, expiredReservations, readDay7, open } = await mixedTodayChecks()
  await today.t.run(async ctx => {
    for (const fields of expiredReservations) for (let index = 0; index < MAX_LEARN_DEDICATED_CHECKS / 2 - 1; index++) {
      await ctx.db.insert('studySessions', fields)
    }
  })

  const delayed = await open()
  const canvasDelayed = await readDay7(canvas)
  const { studySessionId } = delayed.contextPins
  const readToday = () => today.owner.query(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION })
  const atLimit = await readToday()
  expect(atLimit).toMatchObject({ status: 'ready', sessionId: studySessionId, assessment: { kind: 'check',
    state: { assessmentOpportunityId: delayed._id } }, checkPointers: { status: 'available', checks: expect.arrayContaining([
    expect.objectContaining({ reference: canvasDelayed.delayedCheckId, state: 'ready' }),
  ]) } })
  await today.t.run(ctx => ctx.db.insert('studySessions', { ...expiredReservations[1]!, scheduledStartAt: delayed.closeAt + 1, scheduledEndAt: delayed.closeAt + 1000 }))
  expect(await readToday()).toEqual(atLimit)
  await today.t.run(async ctx => {
    for (let index = 0; index < MAX_LEARN_DEDICATED_CHECKS / 2 - 1; index++) await ctx.db.insert('studySessions', expiredReservations[1]!)
  })
  expect(await readToday()).toEqual(atLimit)

  expect(await today.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId })).toMatchObject({
    blocks: [], claims: [], supports: [], assessment: { kind: 'check', state: { phase: 'ready' } }, work: null,
  })
  expect(await today.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId,
    expectedSessionRevision: delayed.contextPins.sessionRevision, expectedContentRevision: delayed.contextPins.contentRevision,
    idempotencyKey: 'cross_void_today_delayed_start_12345' })).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  const delivery = await today.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
    studySessionId, idempotencyKey: 'cross_void_today_delayed_delivery_12345',
  })
  expect(delivery.value).toMatchObject({ blocks: [], claims: [], supports: [], delivered: { status: 'delivered', phase: 'test_open' } })
  expect(JSON.stringify(delivery.value)).not.toContain('PRIVATE-RUBRIC-CANARY')
  const granted = await readDay7(today)
  expect(await today.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'cross_void_today_delayed_save_12345',
    response: { target: { assessmentOpportunityId: granted._id }, expectedRevision: granted.revision,
      payload: { kind: 'text', text: 'My Today delayed answer.' } },
  } })).toMatchObject({ kind: 'accepted' })
  vi.setSystemTime(granted.closeAt)
  await today.t.mutation(due, { userId, through: Date.now() })
  await today.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await readDay7(today)).toMatchObject({ phase: 'submitted_sealed', submissionId: expect.any(String) })
})

test.each(['31 newer draft plans', 'more than 128 stored checks on the Today lineage'] as const)(
  'a due Today check stays reachable with %s', async shape => {
    const { today, canvas, expiredReservations, readDay7, open } = await mixedTodayChecks()
    const delayed = await open()
    const canvasDelayed = await readDay7(canvas)
    const { studySessionId } = delayed.contextPins
    const readToday = () => today.owner.query(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION })
    await today.t.run(async ctx => {
      if (shape === '31 newer draft plans') {
        for (let index = 0; index < 31; index++) {
          const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId: today.graph.learningVoidId, revision: 1, createdAt: Date.now() })
          await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId, learningVoidId: today.graph.learningVoidId,
            revision: 1, status: 'draft', createdAt: Date.now() })
        }
      } else {
        for (let index = 0; index < 128; index++) await ctx.db.insert('studySessions', { ...expiredReservations[0]!, status: 'completed' })
      }
    })
    const expected = { status: 'ready', sessionId: studySessionId, assessment: { kind: 'check', state: { assessmentOpportunityId: delayed._id } },
      checkPointers: { status: 'available', checks: expect.arrayContaining([expect.objectContaining({ reference: canvasDelayed.delayedCheckId, state: 'ready' })]) } }
    expect(await readToday()).toMatchObject(expected)

    await today.t.run(async ctx => {
      for (let index = 0; index < 128; index++) await ctx.db.insert('studySessions', expiredReservations[1]!)
    })
    expect(await today.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ status: 'available', checks: expect.arrayContaining([
      expect.objectContaining({ reference: canvasDelayed.delayedCheckId, state: 'ready' }),
    ]) })
    expect(await today.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId })).toMatchObject({ blocks: [], claims: [], supports: [],
      assessment: { kind: 'check', state: { assessmentOpportunityId: delayed._id, phase: 'ready' } } })
    expect(await readToday()).toMatchObject(expected)

    expect(await today.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId,
      expectedSessionRevision: delayed.contextPins.sessionRevision, expectedContentRevision: delayed.contextPins.contentRevision,
      idempotencyKey: 'overflow_today_delayed_start_12345' })).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
    const granted = await readDay7(today)
    expect(await today.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'overflow_today_delayed_save_12345',
      response: { target: { assessmentOpportunityId: granted._id }, expectedRevision: granted.revision,
        payload: { kind: 'text', text: 'My Today delayed answer.' } },
    } })).toMatchObject({ kind: 'accepted' })
    vi.setSystemTime(granted.closeAt)
    await today.t.mutation(due, { userId, through: Date.now() })
    await today.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await readDay7(today)).toMatchObject({ phase: 'submitted_sealed', submissionId: expect.any(String) })
  })

test.each(['small', 'populated'] as const)('Today and check pointers fit native limits with 30 deep lineages and 450 unrelated reservations (%s snapshots)', async shape => {
  const { today, canvas, expiredReservations, readDay7, open } = await mixedTodayChecks()
  const delayed = await open()
  const canvasDelayed = await readDay7(canvas)
  const day30 = (await today.opportunities()).find(row => row.learningVoidId === delayed.learningVoidId && row.horizonDays === 30)!
  const snapshot = shape === 'populated' ? JSON.stringify({ version: 'learn-v2.session-reflow.v1', preservedSessionIds: [], replacedSessionIds: [],
    replacements: Array.from({ length: 480 }, (_, index) => ({ id: `placement-${index}`, objectiveId: delayed.objectiveId,
      kind: 'learning', priority: 'new_learning', startUtcMs: NOW + index * 1_800_000, endUtcMs: NOW + (index + 1) * 1_800_000,
      offsetMinutes: 0, localDate: '2027-03-07' })) }) : undefined
  if (snapshot) {
    await today.t.run(ctx => seedFixedCheckPlan(ctx, userId, today.graph, Date.now()))
    let studyPlanRevisionId = today.graph.studyPlanRevisionId
    for (let revision = 1; revision < 32; revision++) {
      const next = await today.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
        expectedPlanRecordRevision: 1, idempotencyKey: `snapshot_budget_reflow_${revision}` })
      if (!next.successorPlanRevisionId) throw new Error('Expected a successor')
      studyPlanRevisionId = next.successorPlanRevisionId
      await today.t.run(async ctx => {
        const plan = (await ctx.db.get(studyPlanRevisionId))!
        if (plan.reflowSnapshotId) {
          const audit = (await ctx.db.get(plan.reflowSnapshotId))!
          await ctx.db.patch(audit._id, { schedulingSnapshot: { ...audit.schedulingSnapshot!, resultSnapshot: snapshot } })
        } else await ctx.db.patch(plan._id, { resultSnapshot: snapshot })
      })
    }
  }
  for (let root = 0; root < 30; root++) await today.t.run(async ctx => {
    const { _id: _contentId, _creationTime: _contentTime, ...content } = (await ctx.db.get(delayed.contextPins.sessionContentId))!
    const { _id: _opportunityId, _creationTime: _opportunityTime, ...opportunity } = delayed
      const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId: delayed.learningVoidId, revision: 32, createdAt: Date.now() })
      let firstRevisionId: Id<'studyPlanRevisions'> | undefined
      let parentRevisionId: Id<'studyPlanRevisions'> | undefined
      for (let revision = 1; revision <= 32; revision++) {
        const revisionId: Id<'studyPlanRevisions'> = await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId, learningVoidId: delayed.learningVoidId,
          blueprintRevisionId: delayed.blueprintRevisionId, blueprintRecordRevision: delayed.blueprintRecordRevision,
          revision, recordRevision: revision === 32 ? 1 : 2, status: revision === 32 ? 'accepted' : 'superseded',
          parentRevisionId, changeReason: parentRevisionId ? 'future_incomplete_reflow' : undefined, createdAt: NOW, acceptedAt: NOW, resultSnapshot: snapshot })
        firstRevisionId ??= revisionId
        parentRevisionId = revisionId
      }
      await ctx.db.patch(studyPlanId, { activeRevisionId: parentRevisionId })
      const studyPlanRevisionId = firstRevisionId!
      for (let check = 0; check < 15; check++) {
        await ctx.db.insert('studySessions', { ...expiredReservations[0]!, studyPlanRevisionId, assessmentOpportunityId: day30._id,
          scheduledStartAt: day30.openAt, scheduledEndAt: day30.closeAt })
      }
      if (root >= 7) return
      const checkId = await ctx.db.insert('learnAssessmentOpportunities', { ...opportunity, delayedCheckId: `bounded-delayed-${root}`,
        assignmentId: undefined, firstSlotEpoch: undefined })
      const sessionId = await ctx.db.insert('studySessions', { ...expiredReservations[0]!, studyPlanRevisionId, assessmentOpportunityId: checkId,
        scheduledStartAt: delayed.openAt + 1, scheduledEndAt: delayed.closeAt })
      const contentId = await ctx.db.insert('sessionContent', { ...content, studySessionId: sessionId, studyPlanRevisionId, assessmentOpportunityId: checkId })
      await ctx.db.patch(checkId, { contextPins: { ...opportunity.contextPins, studyPlanId, studyPlanRevisionId, studySessionId: sessionId, sessionContentId: contentId } })
  })

  const todayCall = await today.owner.query(async ctx => ({ result: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  const pointersCall = await today.owner.query(async ctx => ({ result: await ctx.runQuery(api.learnV2Today.getCheckPointers, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  const pointer = expect.objectContaining({ reference: canvasDelayed.delayedCheckId, state: 'ready' })
  expect(todayCall.result).toMatchObject({ status: 'ready', sessionId: delayed.contextPins.studySessionId,
    assessment: { state: { assessmentOpportunityId: delayed._id } }, checkPointers: { status: 'available', checks: expect.arrayContaining([pointer]) } })
  expect(pointersCall.result).toMatchObject({ status: 'available', checks: expect.arrayContaining([pointer]) })
  for (const { metrics } of [todayCall, pointersCall]) {
    expect(metrics.databaseQueries.used).toBeLessThan(1200)
    expect(metrics.documentsRead.used).toBeLessThan(2400)
    expect(metrics.bytesRead.used).toBeLessThan(4 * 1024 * 1024)
  }
  if (snapshot) console.info('today-deep-reflow-budget', JSON.stringify({
    queries: todayCall.metrics.databaseQueries.used, documents: todayCall.metrics.documentsRead.used, bytes: todayCall.metrics.bytesRead.used,
  }))

  policy.pointers = false
  await today.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(owner._id, { learnTodayCheckSurfaceVersion: undefined })
  })
  const legacy = await today.owner.query(async ctx => ({ result: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(legacy.result).toMatchObject({ status: 'ready', sessionId: delayed.contextPins.studySessionId })
  expect(legacy.result).not.toHaveProperty('checkPointers')
  expect(legacy.metrics.databaseQueries.used).toBeLessThan(500)
})

async function enrollTodayCheck(f: Awaited<ReturnType<typeof fixture>>) {
  const id = f.graph.studySessionId
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: id,
    expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: `today_open_${id}` }))
    .toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  const cold = await coldFor(f)
  await saveTodayCheck(f, cold)
  return (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
    q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8))).find(row => row.horizonDays === 7)!
}

async function saveTodayCheck(f: Awaited<ReturnType<typeof fixture>>, row: Doc<'learnAssessmentOpportunities'>) {
  expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: `today_save_${row._id}`,
    response: { target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision, payload: { kind: 'text', text: 'My saved check.' } },
  } })).toMatchObject({ kind: 'accepted' })
}

async function openTodayChecks(f: Awaited<ReturnType<typeof fixture>>, at: number) {
  vi.setSystemTime(at)
  await f.t.mutation(due, { userId, through: at })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
}

function fillRowSize(row: Record<string, Value>, field: string, bytes: number) {
  const text = 'x'.repeat(bytes - getDocumentSize({ ...row, [field]: '' }))
  expect(getDocumentSize({ ...row, [field]: text })).toBe(bytes)
  return text
}

test('registered Today, pointer, start, delivery and due reads fit transactions with full-sized discovery and exposure rows', async () => {
  const { today, canvas, readDay7, open } = await mixedTodayChecks()
  const delayed = await open()
  const canvasDelayed = await readDay7(canvas)
  if (canvasDelayed.contextPins.kind !== 'session' || delayed.assessmentPins.kind !== 'measurement') throw new Error('Expected bound checks')
  const { caseId, familyId } = delayed.assessmentPins.itemPins
  const canvasCold = await coldFor(canvas)
  const args = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: delayed._id } as const
  expect(await today.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { ...args, expectedRevision: delayed.revision,
    idempotencyKey: 'capacity_full_row_public_grant' })).toMatchObject({ status: 'granted' })
  await today.t.run(async ctx => {
    const granted = (await ctx.db.get(delayed._id))!
    await ctx.db.patch(granted._id, { reasonCode: fillRowSize(granted, 'reasonCode', LEARN_HOT_ROW_BYTES.learnAssessmentOpportunities) })
    const plan = (await ctx.db.get(delayed.contextPins.studyPlanRevisionId))!
    await ctx.db.patch(plan._id, { resultSnapshot: fillRowSize(plan, 'resultSnapshot', LEARN_INLINE_PLAN_ROW_BYTES) })
    const content = (await ctx.db.get(delayed.contextPins.sessionContentId))!
    await ctx.db.patch(content._id, { assessmentRubricSnapshot: fillRowSize(content, 'assessmentRubricSnapshot', LEARN_DELAYED_CONTENT_BYTES) })
    const family = (await ctx.db.get(familyId))!
    await ctx.db.patch(family._id, { reasonCode: fillRowSize(family, 'reasonCode', LEARN_HOT_ROW_BYTES.learnMeasurementFamilies) })
    for (let index = 0; index < 63; index++) {
      const id = await ctx.db.insert('learnAssessmentExposures', { userId, caseId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: Date.now(), serverTime: Date.now() + index, purpose: 'assistance_requested_denied', status: 'requested_denied',
        projectionDigest: '', deliveryReceiptHash: `capacity-denial-${index}`, policyVersion: 'test', provenanceVersion: 'test' })
      await ctx.db.patch(id, { projectionDigest: fillRowSize((await ctx.db.get(id))!, 'projectionDigest', LEARN_HOT_ROW_BYTES.learnAssessmentExposures) })
    }
    const { _id, _creationTime, ...fields } = canvasDelayed
    for (const phase of ['ready', 'test_open'] as const) {
      for (let index = 0; index < 9; index++) {
        const id = await ctx.db.insert('learnAssessmentOpportunities', { ...fields, phase, closeAt: canvasDelayed.closeAt + index + 1,
          delayedCheckId: `capacity-pointer-${phase}-${index}` })
        await ctx.db.patch(id, { reasonCode: fillRowSize((await ctx.db.get(id))!, 'reasonCode', LEARN_HOT_ROW_BYTES.learnAssessmentOpportunities) })
      }
    }
  })
  const main = await today.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(main.value).toMatchObject({ status: 'ready', sessionId: delayed.contextPins.studySessionId })
  const pointerPages = []
  let cursor: string | null = null
  do {
    const input: { cursor?: string } = { cursor: cursor ?? undefined }
    const page = await today.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Today.getCheckPointers, input),
      metrics: await ctx.meta.getTransactionMetrics() }))
    expect(page.value.status).toBe('available')
    pointerPages.push(page)
    cursor = page.value.continueCursor
    expect(pointerPages.length).toBeLessThan(8)
  } while (cursor)
  expect(pointerPages.flatMap(page => page.value.checks).map(check => check.reference)).toEqual([canvasDelayed.delayedCheckId, canvasCold.delayedCheckId])
  const start = await today.owner.mutation(async ctx => ({ value: await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: delayed.contextPins.studySessionId, expectedSessionRevision: delayed.contextPins.sessionRevision,
    expectedContentRevision: delayed.contextPins.contentRevision, idempotencyKey: 'capacity_full_row_start',
  }), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(start.value).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  const delivery = await today.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Assessments.getAssessment, args),
    metrics: await ctx.meta.getTransactionMetrics() }))
  expect(delivery.value).toMatchObject({ status: 'delivered' })
  vi.setSystemTime(delayed.closeAt)
  const materialized = await today.t.mutation(async ctx => ({ value: await ctx.runMutation(due, { userId, through: Date.now() }),
    metrics: await ctx.meta.getTransactionMetrics() }))
  await today.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await readDay7(today)).toMatchObject({ phase: 'abandoned', reasonCode: 'missed_window' })
  for (const [path, call] of [['getToday', main], ['startStudySession', start], ['getAssessment', delivery], ['due', materialized],
    ...pointerPages.map(page => ['getCheckPointers', page] as const)] as const) {
    const { bytesRead, documentsRead, databaseQueries } = call.metrics
    console.info('learn-capacity-at-row-limits', { path, bytes: bytesRead.used, documents: documentsRead.used, ranges: databaseQueries.used })
    expect(bytesRead.used, path).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(documentsRead.used, path).toBeLessThanOrEqual(512)
    expect(databaseQueries.used, path).toBeLessThanOrEqual(512)
  }
})

test('the registered grant rolls back its exposure when the updated opportunity exceeds its row cap', async () => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: 'oversize-today-grant' })
  const slot = await enrollTodayCheck(f)
  await openTodayChecks(f, slot.openAt + 1000)
  const row = await f.t.run(async ctx => {
    const ready = (await ctx.db.get(slot._id))!
    await ctx.db.patch(ready._id, { reasonCode: fillRowSize(ready, 'reasonCode', LEARN_HOT_ROW_BYTES.learnAssessmentOpportunities) })
    return ready
  })
  await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: row._id, expectedRevision: row.revision, idempotencyKey: 'oversize_today_grant_rollback' }))
    .rejects.toThrow(/learn_storage_size_limit/)
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'ready', revision: row.revision })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assessmentOpportunityId',
    q => q.eq('userId', userId).eq('assessmentOpportunityId', row._id)).take(1))).toEqual([])
})

test.each(['start', 'expiry'] as const)('a missing Today delivery grant releases the lesson and is system-missing at %s', async edge => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: `lost-today-grant-${edge}` })
  const slot = await enrollTodayCheck(f)
  await openTodayChecks(f, slot.openAt + 1000)
  const row = (await f.t.run(ctx => ctx.db.get(slot._id)))!
  const lesson = await anotherTodayLesson(f)
  const args = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id } as const
  expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { ...args,
    expectedRevision: row.revision, idempotencyKey: 'public_today_grant_will_be_lost' })).toMatchObject({ status: 'granted' })
  await f.t.run(async ctx => {
    const granted = (await ctx.db.get(row._id))!
    await ctx.db.delete(granted.deliveryGrantId!)
    await ctx.db.patch(f.graph.studySessionId, { scheduledEndAt: NOW + 30 * 60_000 })
    await ctx.db.patch(lesson, { scheduledStartAt: Date.now() })
  })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, args)).toMatchObject({ status: 'unavailable', reasonCodes: ['system_delivery_grant_unavailable'] })
  if (edge === 'start') {
    policy.pointers = true
    expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: lesson })
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: lesson,
      expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'start_after_lost_today_grant' })).toMatchObject({ status: 'in_progress' })
    expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'system_delivery_grant_unavailable' })
  }
  await openTodayChecks(f, row.closeAt)
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: edge === 'start' ? 'cancelled' : 'abandoned',
    operationalEligibility: 'blocked', reasonCode: 'system_delivery_grant_unavailable' })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', row._id)).order('desc').first()))
    .toMatchObject({ fact: { reasonCode: 'system_delivery_grant_unavailable' } })
})

test.each(['retired', 'quarantined'] as const)('a %s family releases its Today reservation before another check opens', async status => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: `released-capacity-${status}-0`, closeDayOffset: 2 })
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const frozen = policy.protocol
  const first = await enrollTodayCheck(f)
  if (first.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement pins')
  const familyId = first.assessmentPins.itemPins.familyId
  await f.t.run(ctx => ctx.db.patch(familyId, { todayReadUnits: 8 }))
  vi.setSystemTime(NOW + 12 * 60 * 60_000)
  const last = await fixture({ test: f.t, fixtureKey: `released-capacity-${status}-1`, closeDayOffset: 2 })
  policy.protocol = frozen
  const next = await enrollTodayCheck(last)
  expect(next.openAt).toBeGreaterThan(first.openAt)
  expect(next.openAt).toBeLessThan(first.closeAt)
  await openTodayChecks(f, first.openAt + 1000)
  expect(await f.t.run(ctx => ctx.db.get(first._id))).toMatchObject({ todayAdmission: { readUnits: 8 } })
  if (status === 'retired') {
    const family = (await f.t.run(ctx => ctx.db.get(familyId)))!
    await f.t.mutation(invalidateFamily, { tokenIdentifier: userId, familyId,
      expectedRecordRevision: family.recordRevision, reasonCode: 'retired' })
    expect(await f.t.run(ctx => ctx.db.get(first._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  } else {
    await f.t.run(ctx => ctx.db.patch(familyId, { status }))
  }
  vi.setSystemTime(next.openAt + 1000)
  const work = await f.t.run(async ctx => {
    const current = (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
      q.eq('userId', userId).eq('key', `${next._id}:open`)).unique())!
    await ctx.db.patch(current._id, { inFlight: true, generation: current.generation + 1 })
    return { userId, workId: current._id, generation: current.generation + 1 }
  })
  await f.t.mutation(applyDue, work)
  expect(await f.t.run(ctx => ctx.db.get(next._id))).toMatchObject({ phase: 'ready', todayAdmission: { state: 'admitted' } })
  expect(await f.t.run(ctx => ctx.db.get(first._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready',
    assessment: { kind: 'check', state: { assessmentOpportunityId: next._id } } })
})

test('Today continues past an unavailable check in another Void with the same closing time', async () => {
  policy.pointers = false
  const first = await fixture({ fixtureKey: 'equal-deadline-0' })
  const second = await fixture({ test: first.t, fixtureKey: 'equal-deadline-1' })
  const slots = [await enrollTodayCheck(first), await enrollTodayCheck(second)]
  expect(slots[0]!.closeAt).toBe(slots[1]!.closeAt)
  await openTodayChecks(first, slots[0]!.openAt + 1000)
  const today = () => first.owner.query(api.learnV2Today.getToday, {})
  const before = await today()
  if (before.status !== 'ready') throw new Error('Expected a playable check')
  expect(await today()).toEqual(before)
  const offered = (await first.t.run(ctx => ctx.db.get(before.sessionId)))!.assessmentOpportunityId!
  const unavailable = slots.find(row => row._id === offered)!
  const remaining = (await first.t.run(ctx => ctx.db.get(slots.find(row => row._id !== offered)!._id)))!
  if (remaining.contextPins.kind !== 'session') throw new Error('Expected a bound check')
  const { studySessionId } = remaining.contextPins
  await first.t.run(ctx => ctx.db.patch(unavailable.assignmentId!, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() }))

  expect(await first.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId }))
    .toMatchObject({ assessment: { kind: 'check', state: { assessmentOpportunityId: remaining._id } } })
  expect(await today()).toMatchObject({ status: 'ready', sessionId: studySessionId,
    assessment: { kind: 'check', state: { assessmentOpportunityId: remaining._id } } })
  await openTodayChecks(first, remaining.closeAt)
  expect(await first.t.run(ctx => ctx.db.get(remaining._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'missed_window' })
  expect(await first.t.run(ctx => ctx.db.get(unavailable._id))).toMatchObject({ operationalEligibility: 'blocked', reasonCode: 'evidence_unavailable' })
})

test.each(['saved', 'open'] as const)('eight %s Today checks determine admission of a ninth overlapping check through expiry', async state => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: 'saved-capacity-0', closeDayOffset: 2 })
  const frozen = policy.protocol
  const slots = [await enrollTodayCheck(f)]
  for (let index = 1; index < 8; index++) {
    slots.push(await enrollTodayCheck(await fixture({ test: f.t, fixtureKey: `saved-capacity-${index}`, closeDayOffset: 2 })))
  }
  vi.setSystemTime(NOW + 12 * 60 * 60_000)
  const last = await fixture({ test: f.t, fixtureKey: 'saved-capacity-8', closeDayOffset: 2 })
  policy.protocol = frozen
  const ninth = await enrollTodayCheck(last)
  expect(ninth.openAt).toBeGreaterThan(slots[0]!.openAt)
  expect(ninth.openAt).toBeLessThan(slots[0]!.closeAt)
  await openTodayChecks(f, slots[0]!.openAt + 1000)
  for (const slot of state === 'saved' ? slots : []) {
    const row = (await f.t.run(ctx => ctx.db.get(slot._id)))!
    if (row.contextPins.kind !== 'session') throw new Error('Expected a bound check')
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: row.contextPins.studySessionId,
      expectedSessionRevision: row.contextPins.sessionRevision, expectedContentRevision: row.contextPins.contentRevision,
      idempotencyKey: `today_delayed_start_${row._id}` })).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
    await saveTodayCheck(f, (await f.t.run(ctx => ctx.db.get(row._id)))!)
  }

  await openTodayChecks(f, ninth.openAt + 1000)
  if (state === 'open') {
    expect(await f.t.run(ctx => ctx.db.get(ninth._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'system_check_capacity' })
    await openTodayChecks(f, ninth.closeAt)
    expect(await f.t.run(ctx => ctx.db.get(ninth._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'system_check_capacity' })
    return
  }
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready',
    assessment: { kind: 'check', state: { assessmentOpportunityId: ninth._id } } })
  await openTodayChecks(f, ninth.closeAt)
  expect(await f.t.run(ctx => ctx.db.get(ninth._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'missed_window' })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', ninth._id)).order('desc').first()))
    .toMatchObject({ fact: { status: 'abandoned', reasonCode: 'missed_window' } })
})

test('a previously granted Today check fails closed when the admission decision is absent', async () => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: 'legacy-granted' })
  const slot = await enrollTodayCheck(f)
  await openTodayChecks(f, slot.openAt + 1000)
  const row = (await f.t.run(ctx => ctx.db.get(slot._id)))!
  if (row.contextPins.kind !== 'session') throw new Error('Expected a bound check')
  const args = { studySessionId: row.contextPins.studySessionId, expectedSessionRevision: row.contextPins.sessionRevision,
    expectedContentRevision: row.contextPins.contentRevision, idempotencyKey: 'legacy_granted_delayed_start' }
  const started = await f.owner.mutation(api.learnV2SessionContent.startStudySession, args)
  expect(started).toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
  await f.t.run(ctx => ctx.db.patch(row._id, { todayAdmission: undefined }))
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, args)).toMatchObject({ status: 'assessment',
    assessment: { kind: 'blocked', reasonCode: 'legacy_today_admission_missing' }, deliveryGrant: null })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment,
    { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id })).toMatchObject({ status: 'unavailable', reasonCodes: ['legacy_today_admission_missing'] })
  await openTodayChecks(f, row.closeAt)
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'legacy_today_admission_missing' })
})

test('an inline reflow in an admitted check’s plan chain is system-missing', async () => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: 'legacy-inline-reflow' })
  const slot = await enrollTodayCheck(f)
  await openTodayChecks(f, slot.openAt + 1000)
  const row = (await f.t.run(ctx => ctx.db.get(slot._id)))!
  const args = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: row._id } as const
  expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { ...args,
    expectedRevision: row.revision, idempotencyKey: 'legacy_reflow_grant' })).toMatchObject({ status: 'granted' })
  await f.t.run(ctx => seedFixedCheckPlan(ctx, userId, f.graph, Date.now()))
  const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'legacy_inline_reflow' })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, args)).toMatchObject({ status: 'delivered' })
  await f.t.run(async ctx => {
    const successor = (await ctx.db.get(reflow.successorPlanRevisionId!))!
    const audit = (await ctx.db.get(successor.reflowSnapshotId!))!
    await ctx.db.patch(successor._id, { ...audit.schedulingSnapshot!, reflowSnapshotId: undefined })
  })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, args)).toMatchObject({ status: 'unavailable', reasonCodes: ['legacy_inline_reflow_snapshot'] })
  await openTodayChecks(f, row.closeAt)
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'legacy_inline_reflow_snapshot' })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', row._id)).order('desc').first()))
    .toMatchObject({ fact: { reasonCode: 'legacy_inline_reflow_snapshot' } })
})

test('legacy Today overflow denies check delivery without withholding an otherwise available lesson', async () => {
  policy.pointers = false
  const f = await fixture({ fixtureKey: 'legacy-overflow' })
  const slot = await enrollTodayCheck(f)
  await openTodayChecks(f, slot.openAt + 1000)
  const row = (await f.t.run(ctx => ctx.db.get(slot._id)))!
  if (row.contextPins.kind !== 'session') throw new Error('Expected a bound check')
  const lesson = await anotherTodayLesson(f)
  await f.t.run(async ctx => {
    await ctx.db.patch(f.graph.studySessionId, { scheduledEndAt: NOW + 30 * 60_000 })
    await ctx.db.patch(lesson, { scheduledStartAt: Date.now() })
    await ctx.db.patch(row._id, { todayAdmission: undefined })
    const { _id: _rowId, _creationTime: _rowTime, todayAdmission: _admitted, ...fields } = row
    for (let index = 0; index < 8; index++) await ctx.db.insert('learnAssessmentOpportunities', { ...fields,
      delayedCheckId: `legacy-overflow-${index}`, assignmentId: undefined, firstSlotEpoch: undefined })
  })
  policy.pointers = true
  const grant = await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: row._id, expectedRevision: row.revision, idempotencyKey: 'legacy_overflow_direct_grant_12345' })
  expect(grant).toMatchObject({ status: 'unavailable', reasonCodes: ['legacy_today_admission_missing'] })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: lesson })
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: row.contextPins.studySessionId }))
    .toMatchObject({ assessment: { kind: 'blocked', reasonCode: 'legacy_today_admission_missing' } })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: row.contextPins.studySessionId,
    expectedSessionRevision: row.contextPins.sessionRevision, expectedContentRevision: row.contextPins.contentRevision,
    idempotencyKey: 'legacy_overflow_session_start_12345' })).toMatchObject({ status: 'assessment',
    assessment: { kind: 'blocked', reasonCode: 'legacy_today_admission_missing' }, deliveryGrant: null })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: lesson,
    expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'legacy_overflow_lesson_start_12345' }))
    .toMatchObject({ status: 'in_progress' })
  await expectTeachingDelivery(f, lesson, 'legacy_today_overflow')
  await openTodayChecks(f, row.closeAt)
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ operationalEligibility: 'blocked', reasonCode: 'legacy_today_admission_missing' })
})

test.each(['opening', 'expiry'] as const)('due work records system missing when Today discovery is saturated at %s', async edge => {
  const { today, canvas, readDay7, open } = await mixedTodayChecks()
  const slot = edge === 'expiry' ? await open() : await readDay7(today)
  if (slot.contextPins.kind === 'calibration') throw new Error('Expected plan pins')
  const pins = slot.contextPins
  vi.setSystemTime(slot.openAt + 1000)
  const { _id: _slotId, _creationTime: _slotTime, ...fields } = slot
  const reservations = await today.t.run(async ctx => {
    const session = (await ctx.db.get(today.graph.studySessionId))!
    const content = (await ctx.db.get(today.contentId))!
    const contextPins = { ...pins, kind: 'session' as const, studySessionId: session._id, sessionRevision: session.revision,
      sessionContentId: content._id, contentRevision: content.revision, contentInputDigest: content.inputDigest!, generatorVersion: LEARN_DELAYED_DELIVERY_VERSION }
    const rows: Id<'learnAssessmentOpportunities'>[] = []
    for (let index = 0; index < 8; index++) rows.push(await ctx.db.insert('learnAssessmentOpportunities', { ...fields,
      delayedCheckId: `saturated-delayed-${index}`, contextPins, phase: 'ready', operationalEligibility: 'eligible',
      eligibleAt: Date.now(), todayAdmission: edge === 'opening' ? { state: 'admitted', readUnits: 1 } : undefined, assignmentId: undefined, firstSlotEpoch: undefined }))
    if (edge === 'expiry') await ctx.db.patch(slot._id, { todayAdmission: undefined })
    return rows
  })
  if (edge === 'expiry') {
    if (pins.kind !== 'session') throw new Error('Expected session pins')
    const canvasDelayed = await readDay7(canvas)
    const todayResult = await today.owner.query(api.learnV2Today.getToday, {})
    expect(todayResult).toMatchObject({
      checkPointers: { status: 'available', checks: expect.arrayContaining([expect.objectContaining({ reference: canvasDelayed.delayedCheckId, state: 'ready' })]) } })
    expect(todayResult).not.toMatchObject({ status: 'blocked', reason: 'system_check_capacity' })
    expect(await today.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: pins.studySessionId })).toMatchObject({ blocks: [], claims: [],
      assessment: { kind: 'blocked', reasonCode: 'legacy_today_admission_missing' } })
    vi.setSystemTime(slot.closeAt)
    await today.t.run(async ctx => {
      for (const id of reservations) await ctx.db.patch(id, { phase: 'abandoned', operationalEligibility: 'blocked' })
    })
    const expired = await today.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: today.graph.learningVoidId,
      idempotencyKey: 'saturated_today_expiry_12345' })
    expect(expired.missedSessionIds).not.toContain(pins.studySessionId)
  }
  await today.t.mutation(due, { userId, through: Date.now() })
  await today.t.finishAllScheduledFunctions(vi.runAllTimers)
  const closed = await readDay7(today)
  const reasonCode = edge === 'expiry' ? 'legacy_today_admission_missing' : 'system_check_capacity'
  expect(closed).toMatchObject({ phase: edge === 'expiry' ? 'abandoned' : 'cancelled', operationalEligibility: 'blocked', reasonCode })
  if (closed.contextPins.kind !== 'session') throw new Error('Expected closed session pins')
  const { studySessionId } = closed.contextPins
  expect(await today.t.run(ctx => ctx.db.get(studySessionId))).toMatchObject({ status: 'cancelled', auditReasonCode: reasonCode })
  expect(await today.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', closed._id)).order('desc').first())).toMatchObject({ fact: { reasonCode } })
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
