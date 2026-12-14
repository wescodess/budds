import { getLearnSession, insertLearnSession, patchLearnSession } from './lib/learnV2SessionStates'
/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import type { MutationCtx } from './_generated/server'
import { api, internal } from './_generated/api'
import { makeFunctionReference } from 'convex/server'
import type { Doc, Id } from './_generated/dataModel'
import schema from './schema'
import { assessmentDeliveryFixture, deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol, type DeliveryTeachingShape } from '../tests/fixtures/learn-v2-assessment-delivery'
import { canvasFamilyFixture } from '../tests/fixtures/learn-v2-canvas'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { prepareAndRegisterInstructionalArtifactsForOwner, instructionalReservationSemanticAdapter, normalizedInstructionalCaseFingerprints } from './lib/learnV2ArtifactLineage'
import { measurementItemAdapters } from './lib/learnV2MeasurementItems'
import { measurementCaseExposed } from './lib/learnV2Measurement'
import * as casePrompt from '../shared/learn-v2-case-prompt'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { postSealApplicationFields } from './lib/learnV2PostSealStamp'
import { measurementClock } from './lib/learnV2MeasurementAssignment'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION as version } from '../shared/learn-v2-assessment-disclosure'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { learnV2CanvasMeasurementApi } from './learnV2ApiAdapters'
import { closeUnplayableLearnCheck } from './lib/learnV2MeasurementDueWork'
import { learnAssessmentBoundSurface, LEARN_CHECK_SURFACE_VERSION } from '../shared/learn-v2-measurement'
import { learnReportCheckSurface } from '../shared/learn-v2-measurement-report'
import { seedFixedCheckPlan, seedPreDeferralReflow } from '../tests/fixtures/learn-v2-fixed-check-plan'
import { learnDueCron, runLearnDueCron } from '../tests/fixtures/learn-v2-due-cron'
import { restoreDevState } from '../tests/fixtures/c4-off-parity/pre-upgrade-state'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { releaseLearnPlanPin } from './lib/learnV2PlanPins'
import * as postSealTeaching from './lib/learnV2PostSealTeaching'
import { resolveStoredMeasurementWork, type StoredMeasurementWork } from './lib/learnV2StoredWork'

const policy = vi.hoisted(() => ({ protocol: null as unknown, scorer: null as unknown, todayCanvas: false,
  responses: true, enrollment: true, delivery: true, scoring: true }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    reports: false,
    get responses() { return policy.responses }, get enrollment() { return policy.enrollment }, get delivery() { return policy.delivery },
    get scoring() { return policy.scoring }, get todayCanvasChecks() { return policy.todayCanvas } } }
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
vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({ getLearnMeasurementScorer: async (binding?: { configurationId: string }) => {
  const scorer = policy.scorer as { registry: unknown, saved: unknown, legacy?: { binding: { configurationId: string } } } | null
  return scorer?.legacy && scorer.legacy.binding.configurationId === binding?.configurationId ? { ...scorer, saved: scorer.legacy } : scorer
} }))

const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
const materializeDue = makeFunctionReference<'mutation', { userId: string, through: number }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility')
const processDue = makeFunctionReference<'mutation', { userId: string, workId: Id<'learnMeasurementDueWork'>, generation: number }>('learnV2MeasurementDueWork:processDelayedCheckWork')
const enrollProspect = makeFunctionReference<'mutation', { studySessionId: Id<'studySessions'>, familyId?: Id<'learnMeasurementFamilies'>,
  entryPoint: 'today' | 'session_deep_link' | 'canvas' }>('learnV2Measurement:enrollProspect')
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
  Object.assign(policy, { protocol: syntheticDeliveryProtocol(), scorer: null, todayCanvas: false,
    responses: true, enrollment: true, delivery: true, scoring: true })
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})
afterEach(() => {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers()
})

type TeachingOptions = { blocks?: DeliveryTeachingShape['blockContents'], pass?: boolean }
async function configureFixtureScorer(canvas: boolean) {
  const definition = { configurationId: 'post-seal.synthetic', configurationVersion: 'post-seal.synthetic.v1',
    kind: canvas ? 'measurement_rubric' as const : 'legacy_baseline' as const, requestedModel: 'synthetic/model', endpoint: null,
    identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model', family: 'synthetic',
      snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
  const saved = await sealLearnScorerConfiguration(definition)
  const baseline = { ...definition, configurationId: 'post-seal.baseline', kind: 'legacy_baseline' as const }
  const legacy = await sealLearnScorerConfiguration(baseline)
  const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1', configurations: [
    { definition, expectedDigest: saved.binding.configurationDigest }, ...(canvas ? [{ definition: baseline, expectedDigest: legacy.binding.configurationDigest }] : [])],
  legacyAllowlist: [canvas ? baseline.configurationId : definition.configurationId], prospectiveConfigurationId: null })
  policy.scorer = { registry, saved, legacy }
  if (canvas) policy.protocol = { ...syntheticDeliveryProtocol(Date.now(), true), scoringBinding: saved.binding }
  return saved
}

function stubScoringRuntime() {
  for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
}

async function fixture(canvas = false, collision?: 'identical' | 'normalized' | 'near', lineage?: 'sibling' | 'unknown', options: TeachingOptions = {}) {
  const saved = await configureFixtureScorer(canvas)
  const f = canvas ? await canvasFamilyFixture(saved.binding, { rubric: true, transactionLimits: true })
    : await assessmentDeliveryFixture({ transactionLimits: true })
  const legacyPrompt = 'TEACHING-CANARY-independent_application: Seven parcels contain eleven spare parts apiece. Determine the shipment inventory.'
  const legacyPractice = collision === 'identical' ? legacyPrompt : collision === 'normalized'
    ? `  ${legacyPrompt.toUpperCase().replaceAll(' ', '  \n')}  ` : legacyPrompt.replace('inventory', 'stock')
  const guard = collision ? vi.spyOn(casePrompt, 'learnCasePromptsMatch').mockReturnValue(false) : null
  let contentId: Id<'sessionContent'>
  try { contentId = await publishDeliveryTeaching(f, collision || options.blocks ? { claims: 1, supports: 1,
    blockContents: { ...options.blocks, ...(collision ? { faded_example: legacyPractice } : {}) } } : undefined) }
  finally { guard?.mockRestore() }
  const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId)).take(16))
  const registered = await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
    artifacts: blocks.filter(block => !lineage || block.kind !== 'faded_example').map(block => ({
      artifact: { kind: 'session_block', id: block._id }, key: 'whole', origins: [], sources: [{ kind: 'excerpt',
        sourceSnapshotId: f.graph.sourceSnapshotId, sourceExcerptId: f.graph.sourceExcerptId, revision: 1, recordRevision: 1,
        contentHash: f.graph.support.sourceContentHash }],
    })),
  }))
  if (lineage === 'sibling') {
    const check = blocks.find(block => block.kind === 'independent_application')!
    const origin = registered.references.find(reference => reference.artifact.id === check._id)!
    await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, { artifacts: [{
      artifact: { kind: 'session_block', id: blocks.find(block => block.kind === 'faded_example')!._id }, key: 'whole',
      origins: [{ reference: origin, transformation: 'rewrite' }], sources: [],
    }] }))
  }
  stubScoringRuntime()
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'post-seal-synthetic-execution', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: canvas ? 'private-criterion' : 'accuracy', awarded: options.pass !== false }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } }))))
  const reference = (id: Id<'learnAssessmentOpportunities'>) => ({ version, assessmentOpportunityId: id })
  const read = (id: Id<'learnAssessmentOpportunities'>) => f.owner.query(api.learnV2Assessments.getPostSealTeaching, reference(id))
  const open = (id: Id<'learnAssessmentOpportunities'>) => f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference(id))
  const score = (submissionId: Id<'learnResponses'>) => f.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
    version: LEARN_V2_PUBLIC_API_VERSION, submissionId, idempotencyKey: 'post_seal_transition_score_12345' })
  return { ...f, contentId, read, open, score }
}

async function expectRollbackReflow(f: Awaited<ReturnType<typeof fixture>>, studySessionId: Id<'studySessions'>, deferred: boolean, count = 1) {
  const { studyPlanId } = f.graph
  const snapshot = () => f.t.run(async ctx => {
    const session = (await getLearnSession(ctx, studySessionId))!
    const assessment = session.assessmentOpportunityId && await ctx.db.get(session.assessmentOpportunityId)
    const pinId = (assessment && assessment.workPlanPinId) || session.workPlanPinId
    return { session, assessment, pin: pinId ? await ctx.db.get(pinId) : null, origin: await ctx.db.get(session.studyPlanRevisionId) }
  })
  const before = await snapshot()
  let head = (await f.t.run(ctx => ctx.db.get(studyPlanId)))!.activeRevisionId!
  const originalResponses = policy.responses
  const reflow = (key: string) => f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head, expectedPlanRecordRevision: 1, idempotencyKey: key }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  const assertDeferred = async (attempt: Awaited<ReturnType<typeof reflow>>) => {
    expect(attempt.result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
    expect(attempt.metrics.documentsWritten.used).toBe(0)
    expect(attempt.metrics.functionsScheduled.used).toBe(0)
    expect(await snapshot()).toEqual(before)
  }
  if (deferred) {
    const originalScoring = policy.scoring
    try {
      for (const { name, responses, scoring } of scoringRolloutStates) {
        Object.assign(policy, { responses, scoring })
        await assertDeferred(await reflow(`pinned_reflow_${name.replaceAll(' ', '_')}_${head}`))
      }
    } finally { Object.assign(policy, { responses: originalResponses, scoring: originalScoring }) }
  }
  await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })
  policy.responses = false
  try {
    for (let index = 0; index < count; index++) {
      const attempt = await reflow(`started_session_rollback_reflow_${head}_${index}_12345`)
      if (deferred) await assertDeferred(attempt)
      else {
        expect(await f.t.run(async ctx => {
          const pins = await ctx.db.query('learnPlanWorkPins').withIndex('by_userId_and_learningVoidId_and_releasedAt', q =>
            q.eq('userId', deliveryIdentity.tokenIdentifier).eq('learningVoidId', f.graph.learningVoidId).eq('releasedAt', undefined)).take(8)
          return await Promise.all(pins.map(async pin => {
            const assessment = pin.assessmentOpportunityId && await ctx.db.get(pin.assessmentOpportunityId)
            return { pin, purpose: assessment && assessment.purpose.kind, phase: assessment && assessment.phase }
          }))
        })).toEqual([])
        expect(attempt.result).toMatchObject({ successorPlanRevisionId: expect.any(String) })
        head = attempt.result.successorPlanRevisionId!
      }
    }
    expect(await f.t.run(ctx => ctx.db.get(studyPlanId))).toMatchObject({ activeRevisionId: head })
  } finally {
    policy.responses = true
    try {
      expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: true })).toEqual({ enabled: true })
    } finally {
      policy.responses = originalResponses
    }
  }
}

const rollbackStages = ['started', 'submitted', 'scored', 'fed back', 'ended'] as const
type RollbackStage = typeof rollbackStages[number]

async function releaseScoredColdFixturePin(f: Awaited<ReturnType<typeof fixture>>) {
  await f.t.run(async ctx => {
    const row = (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('learningVoidId', f.graph.learningVoidId)).take(8))
      .find(row => row.purpose.kind === 'measurement_cold')!
    expect(row.authoritativeAttemptId).toBeDefined()
    await releaseLearnPlanPin(ctx, row.workPlanPinId, deliveryIdentity.tokenIdentifier, { assessmentOpportunityId: row._id })
  })
}

async function finishRollbackAssessment(f: Awaited<ReturnType<typeof fixture>>, stage: RollbackStage, studySessionId: Id<'studySessions'>,
  assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, submit: () => Promise<Id<'learnResponses'>>, reflows = 2) {
  const pin = () => f.t.run(async ctx => ctx.db.get((await ctx.db.get(assessmentOpportunityId))!.workPlanPinId!))
  const read = () => f.owner.query(api.learnV2Assessments.getPostSealTeaching, { version, assessmentOpportunityId })
  if (stage === 'ended') {
    const row = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
    const terminal = await f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId }, expectedRevision: row.revision,
      reason: 'cancelled', idempotencyKey: 'rollback_matrix_end_assessment_12345',
    })
    expect(terminal).toMatchObject({ status: 'terminal' })
    expect(await pin()).toMatchObject({ releasedAt: Date.now() })
    await expectRollbackReflow(f, studySessionId, false)
    expect(await read()).toMatchObject({ status: 'unavailable' })
    return
  }
  if (stage === 'started') await expectRollbackReflow(f, studySessionId, true, reflows)
  const submissionId = await submit()
  if (stage === 'submitted') await expectRollbackReflow(f, studySessionId, true)
  const publication = stage === 'scored' ? vi.spyOn(postSealTeaching, 'publishPostSealTeachingForOwner').mockResolvedValue(
    { version, status: 'unavailable', reasonCode: 'disclosure_unknown' }) : undefined
  try {
    expect(await f.score(submissionId)).toMatchObject({ status: 'scored' })
  } finally { publication?.mockRestore() }
  if (stage === 'scored') {
    await runLearnDueCron(f.t)
    expect((await pin())?.releasedAt).toBeUndefined()
    expect(await read()).toMatchObject({ status: 'available', feedback: null })
    await expectRollbackReflow(f, studySessionId, true)
    expect(await f.owner.mutation(api.learnV2PostSealTeaching.publishFeedback, { version, assessmentOpportunityId }))
      .toMatchObject({ status: 'available', feedback: { tier: 'T0' } })
  }
  expect(await pin()).toMatchObject({ releasedAt: Date.now() })
  await expectRollbackReflow(f, studySessionId, false)
  expect(await read()).toMatchObject({ status: 'available', feedback: { tier: 'T0' } })
}

async function cold(f: Awaited<ReturnType<typeof fixture>>) {
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'post_seal_transition_cold_12345', entryPoint: 'today' })).toMatchObject({ status: 'assessment' })
  const row = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.purpose.kind === 'measurement_cold')!
  const receipt = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'post_seal_transition_seal_12345', response: {
      target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision, payload: { kind: 'numeric', value: 0, unit: 'members' } } } })
  if (receipt.kind !== 'accepted') throw new Error('Expected cold acceptance')
  return row
}

async function ordinary(assisted = false, collision?: 'identical' | 'normalized' | 'near', lineage?: 'sibling' | 'unknown', options: TeachingOptions = {}) {
  const f = await fixture(false, collision, lineage, options)
  const first = await cold(f)
  const coldSubmissionId = (await f.t.run(ctx => ctx.db.get(first._id)))!.submissionId!
  expect(await f.score(coldSubmissionId)).toMatchObject({ status: 'scored' })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'post_seal_transition_teach_12345', entryPoint: 'today' })).toMatchObject({ status: 'in_progress' })
  const row = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.purpose.kind === 'independent_application')!
  if (assisted) expect(await f.owner.mutation(api.learnV2Assistance.authorizeAssistance, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: row._id, kind: 'hint', idempotencyKey: 'post_seal_ordinary_hint_12345' })).toMatchObject({ status: 'authorized' })
  const receipt = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'post_seal_transition_ordinary_12345', response: {
      target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
      payload: { kind: 'text', text: 'A supported ordinary application.' }, confidence: 3 } } })
  if (receipt.kind !== 'accepted') throw new Error('Expected ordinary acceptance')
  return { ...f, row, receipt }
}

test.each(['identical', 'normalized', 'near'] as const)('legacy publication cannot expose a %s ordinary check as practice', async collision => {
  const f = await ordinary(false, collision)
  if (collision === 'near') {
    const compare = vi.mocked(measurementItemAdapters.compare)
    const original = compare.getMockImplementation()!
    compare.mockImplementation(async input => JSON.stringify(input.content).includes('stock')
      ? { decision: 'reject' as const, coverage: 'complete' as const } : original(input))
  }
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.open(f.row._id)).toMatchObject({ status: 'available', practice: null, availability: { practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' } } })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').take(2))).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnResponseSlots').take(2))).toEqual([])
})

const ordinaryPrompt = 'TEACHING-CANARY-independent_application: Seven parcels contain eleven spare parts apiece. Determine the shipment inventory.'
const feedbackClaim = 'TEACHING-CLAIM-CANARY: the source supports the separate practice case.'

async function ordinarySource(f: Awaited<ReturnType<typeof ordinary>>) {
  return (await f.t.run(ctx => ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('submissionId', f.receipt.submissionId)).unique()))!
}
function deliveryKind(value: unknown) {
  if (!value || typeof value !== 'object' || !('delivery' in value)) return null
  const delivery = value.delivery
  return delivery && typeof delivery === 'object' && 'kind' in delivery ? delivery.kind : null
}

test.each([
  ['hint', false], ['hint', true], ['worked_example', false], ['worked_example', true],
] as const)('post-seal %s denies the ordinary check as help, canonical=%s', async (kind, canonical) => {
  const f = await ordinary(false, undefined, undefined, { pass: false, blocks: {
    [kind === 'hint' ? 'explanation' : 'worked_example']: canonical ? ` ${ordinaryPrompt.toUpperCase().replaceAll(' ', '\n  ')} ` : ordinaryPrompt,
  } })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const opened = await f.open(f.row._id)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected separate practice')
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, { version, assessmentOpportunityId: f.row._id,
    target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: 1, kind, idempotencyKey: 'check_as_help_denied_12345' }))
    .toMatchObject({ status: 'denied', reasonCode: 'disclosure_unknown' })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealHelpReceipts').take(2))).toEqual([])
})

test.each([
  ['feedback', false], ['feedback', true], ['lesson', false], ['lesson', true],
] as const)('post-seal %s cannot publish the ordinary check, canonical=%s', async (kind, canonical) => {
  const f = await ordinary(false, undefined, undefined, kind === 'feedback'
    ? { blocks: { independent_application: canonical ? ` ${feedbackClaim.toUpperCase().replaceAll(' ', '\n  ')} ` : feedbackClaim } }
    : { pass: false, blocks: { explanation: canonical ? ` ${ordinaryPrompt.toUpperCase().replaceAll(' ', '\n  ')} ` : ordinaryPrompt } })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.read(f.row._id)).toMatchObject({ status: 'available', feedback: null, lesson: null })
  const source = await ordinarySource(f)
  expect(source).toMatchObject({ content: { status: 'pending' }, sourceDependencyCount: 0 })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_target_teachingSourceId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('target.teachingSourceId', source._id)).take(2))).toEqual([])
})

test.each(['hint', 'worked_example', 'feedback', 'lesson'] as const)('post-seal %s requires a complete comparison before delivery', async kind => {
  const f = await ordinary(false, undefined, undefined, { pass: false })
  const compare = vi.mocked(measurementItemAdapters.compare)
  const original = compare.getMockImplementation()!
  compare.mockImplementation(async input => deliveryKind(input.content) === kind
    ? { decision: 'unknown' as const, coverage: 'unknown' as const } : original(input))
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  if (kind === 'feedback' || kind === 'lesson') {
    expect(await ordinarySource(f)).toMatchObject({ content: { status: 'pending' }, sourceDependencyCount: 0 })
    expect(await f.read(f.row._id)).toMatchObject({ status: 'available', feedback: null, lesson: null })
  } else {
    const opened = await f.open(f.row._id)
    if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
    expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, { version, assessmentOpportunityId: f.row._id,
      target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: 1, kind, idempotencyKey: 'unknown_help_comparison_12345' }))
      .toMatchObject({ status: 'denied', reasonCode: 'disclosure_unknown' })
  }
  expect(compare.mock.calls.some(([input]) => deliveryKind(input.content) === kind)).toBe(true)
})

test('post-seal distinct artifacts pass one shared proof and preserve replay', async () => {
  const f = await ordinary(false, undefined, undefined, { pass: false })
  const compare = vi.mocked(measurementItemAdapters.compare)
  compare.mockClear()
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored', result: { scorePercent: 0 } })
  expect(await f.read(f.row._id)).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' } })
  const opened = await f.open(f.row._id)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
  for (const kind of ['hint', 'worked_example'] as const) {
    const request = { version, assessmentOpportunityId: f.row._id, target: { responseSlotId: opened.practice.responseSlotId },
      expectedRevision: 1, kind, idempotencyKey: `separate_${kind}_replay_12345` }
    const delivered = await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, request)
    expect(delivered).toMatchObject({ status: 'authorized', content: { kind, tier: 'T0' } })
    const comparisons = compare.mock.calls.length
    expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, request)).toEqual(delivered)
    expect(compare).toHaveBeenCalledTimes(comparisons)
  }
  expect(new Set(compare.mock.calls.map(([input]) => deliveryKind(input.content)))).toEqual(new Set(['practice', 'feedback', 'lesson', 'hint', 'worked_example']))
  const comparisons = compare.mock.calls.length
  expect(await f.read(f.row._id)).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' } })
  expect(compare).toHaveBeenCalledTimes(comparisons)
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealHelpReceipts').take(3))).toHaveLength(2)
})

test.each([
  ['Using the provided atlas, identify the capital city of France.', 'Using the provided atlas, identify the capital city of Japan.'],
  ['Calculate 123 + 456', 'Calculate 123 - 456'],
])('post-seal distinct cases are delivered after a complete comparison: %s', async (practice, check) => {
  const f = await ordinary(false, undefined, undefined, { blocks: { faded_example: practice!, independent_application: check! } })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.open(f.row._id)).toMatchObject({ status: 'available', practice: { prompt: practice } })
})

test.each(['feedback', 'hint'] as const)('post-seal %s comparison propagates unexpected resource errors', async kind => {
  const f = await ordinary(false, undefined, undefined, { pass: false })
  if (kind === 'hint') expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const compare = vi.mocked(measurementItemAdapters.compare)
  const original = compare.getMockImplementation()!
  compare.mockImplementation(async input => {
    if (deliveryKind(input.content) === kind) throw new Error('Read limit exceeded')
    return original(input)
  })
  if (kind === 'feedback') {
    await expect(f.score(f.receipt.submissionId)).rejects.toThrow('Read limit exceeded')
    expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toMatchObject({ phase: 'scored_fail' })
    expect(await ordinarySource(f)).toMatchObject({ content: { status: 'pending' }, sourceDependencyCount: 0 })
  } else {
    const opened = await f.open(f.row._id)
    if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
    await expect(f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, { version, assessmentOpportunityId: f.row._id,
      target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: 1, kind, idempotencyKey: 'help_resource_failure_12345' }))
      .rejects.toThrow('Read limit exceeded')
    expect(await f.t.run(ctx => ctx.db.query('learnPostSealHelpReceipts').take(2))).toEqual([])
  }
})

test.each(['hint', 'worked_example'] as const)('post-seal %s replay rechecks the saved content against the check', async kind => {
  const f = await ordinary(false, undefined, undefined, { pass: false })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const opened = await f.open(f.row._id)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
  const request = { version, assessmentOpportunityId: f.row._id, target: { responseSlotId: opened.practice.responseSlotId },
    expectedRevision: 1, kind, idempotencyKey: 'saved_help_collision_12345' }
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, request)).toMatchObject({ status: 'authorized' })
  const receipt = (await f.t.run(ctx => ctx.db.query('learnPostSealHelpReceipts').take(2)))[0]!
  if (receipt.content.status !== 'available') throw new Error('Expected saved receipt')
  const payload = { ...receipt.content.payload, text: ordinaryPrompt }
  const content = { ...receipt.content, payload, publication: { ...receipt.content.publication, payloadDigest: await privacyDigest(payload) } }
  await f.t.run(async ctx => {
    await ctx.db.patch(receipt._id, { content })
    await ctx.db.patch(receipt.authorizationId, { projectionDigest: await privacyDigest(payload) })
  })
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, request)).toMatchObject({ status: 'denied', reasonCode: 'disclosure_unknown' })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealHelpReceipts').take(3))).toHaveLength(1)
})

test.each(['feedback', 'lesson'] as const)('post-seal %s read rechecks the saved content against the check', async kind => {
  const f = await ordinary(false, undefined, undefined, { pass: false })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const source = await ordinarySource(f)
  if (source.content.status !== 'available' || !source.content.payload.feedback || !source.content.payload.lesson) throw new Error('Expected published teaching')
  const payload = { ...source.content.payload, feedback: kind === 'feedback' ? { ...source.content.payload.feedback, text: ordinaryPrompt } : source.content.payload.feedback,
    lesson: kind === 'lesson' ? { ...source.content.payload.lesson, paragraphs: [ordinaryPrompt] } : source.content.payload.lesson }
  const content = { ...source.content, payload, publication: { ...source.content.publication, payloadDigest: await privacyDigest(payload) } }
  await f.t.run(ctx => ctx.db.patch(source._id, { content }))
  expect(await f.read(f.row._id)).toEqual({ version, status: 'unavailable', reasonCode: 'disclosure_unknown' })
  expect((await ordinarySource(f)).content).toEqual(content)
})

test.each(['sibling', 'unknown'] as const)('ordinary practice rejects %s lineage', async lineage => {
  const f = await ordinary(false, undefined, lineage)
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.open(f.row._id)).toMatchObject({ status: 'available', practice: null, availability: { practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' } } })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').take(2))).toEqual([])
})

test.each([
  { label: 'sibling', decision: 'reject', coverage: 'complete' },
  { label: 'unknown relationship', decision: 'unknown', coverage: 'unknown' },
  { label: 'incomplete comparison', decision: 'pass', coverage: 'unknown' },
] as const)('ordinary practice denies a %s verdict for the exact sealed pair', async verdict => {
  const f = await ordinary()
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const compare = vi.spyOn(measurementItemAdapters, 'compare').mockResolvedValue(verdict)
  expect(await f.open(f.row._id)).toMatchObject({ status: 'available', practice: null, availability: { practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' } } })
  if (f.row.assessmentPins.kind !== 'session_application') throw new Error('Expected ordinary check')
  expect(compare).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'instructional',
    corpus: [expect.objectContaining({ _id: f.row.assessmentPins.caseId, usageClass: 'instructional' })],
    content: expect.objectContaining({ check: expect.objectContaining({ caseId: f.row.assessmentPins.caseId, pins: f.row.assessmentPins }) }) }))
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').take(2))).toEqual([])
})

test('a separate ordinary practice case is proved once and its prompt case owns both exposures', async () => {
  const f = await ordinary()
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const compare = vi.spyOn(measurementItemAdapters, 'compare')
  compare.mockClear()
  const opened = await f.open(f.row._id)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
  expect(compare).toHaveBeenCalledOnce()
  expect(await f.open(f.row._id)).toEqual(opened)
  await f.read(f.row._id)
  expect(compare).toHaveBeenCalledOnce()
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, { version, assessmentOpportunityId: f.row._id,
    target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: 1, kind: 'worked_example', idempotencyKey: 'separate_prompt_help_12345' })).toMatchObject({ status: 'authorized' })
  const binding = (await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').take(2)))[0]!
  const promptCase = (await f.t.run(ctx => ctx.db.get(binding.practiceCaseId)))!
  expect(promptCase).toMatchObject(await normalizedInstructionalCaseFingerprints(opened.practice.prompt, opened.practice.prompt))
  const exposures = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_serverTime', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('caseId', binding.practiceCaseId)).take(8))
  expect(exposures).toHaveLength(2)
  expect(exposures.filter(row => row.practiceHelp)).toHaveLength(1)
  expect(exposures.every(row => row.caseId === binding.practiceCaseId && row.assessmentOpportunityId === undefined)).toBe(true)
  expect(await f.t.run(ctx => measurementCaseExposed(ctx, deliveryIdentity.tokenIdentifier, binding.practiceCaseId))).toBe(true)
  expect(await f.t.run(ctx => measurementCaseExposed(ctx, deliveryIdentity.tokenIdentifier, binding.practiceCaseId, f.row._id))).toBe(true)
})

test.each([false, true])('ordinary scoring preserves teaching and immutable acceptance pins, assisted=%s', async assisted => {
  const f = await ordinary(assisted)
  const accepted = (await f.t.run(ctx => ctx.db.get(f.receipt.submissionId)))!
  if (accepted.scopeKind !== 'v2' || accepted.contextPins.kind !== 'session') throw new Error('Expected session pins')
  expect(accepted.assistanceSnapshot).toMatchObject({ state: assisted ? 'assisted' : 'unassisted' })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })
  expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toMatchObject({ status: 'completed', revision: accepted.contextPins.sessionRevision + 1 })
  expect(await f.read(f.row._id)).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: null })
  const opened = await f.open(f.row._id)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice opening')
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, { version, assessmentOpportunityId: f.row._id,
    target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: 1, kind: 'worked_example', idempotencyKey: 'completed_session_practice_hint_12345' }))
    .toMatchObject({ status: 'authorized' })
  expect(await f.owner.mutation(api.learnV2Responses.acceptResponse, { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: 'completed_session_practice_answer_12345', response: { target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: 1,
      payload: { kind: 'text', text: 'A separate supported practice response.' } } })).toMatchObject({ kind: 'accepted' })
  expect(await f.owner.query(api.learnV2Assessments.getAssessmentState, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: f.row._id })).toMatchObject({ status: 'unavailable' })
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.t.run(ctx => ctx.db.get(f.receipt.submissionId))).toEqual(accepted)
  expect((await f.t.run(ctx => ctx.db.get(f.row._id)))!.contextPins).toEqual(accepted.contextPins)
})

test.each([{ pass: false, separate: true }, { pass: true, separate: true }, { pass: true, separate: false }])(
  'retained-transfer teaching uses its exact Independent basis and a fresh pair proof: %j', verifyRetainedTransfer,
)

async function startRetainedTransfer(reflowSchedule: boolean) {
  const f = await ordinary()
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })
  if (reflowSchedule) await releaseScoredColdFixturePin(f)
  const basis = (await f.t.run(ctx => ctx.db.get(f.row._id)))!
  const basisAt = Date.now()
  vi.setSystemTime(basisAt + 7 * 86_400_000)
  const retained = await f.t.run(async ctx => {
    const userId = deliveryIdentity.tokenIdentifier
    if (reflowSchedule) {
      await seedFixedCheckPlan(ctx, userId, f.graph, Date.now())
      await patchLearnSession(ctx, f.graph.studySessionId, { status: 'completed', missedAt: undefined })
    }
    const checks = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8)
    for (const check of checks) if (check.horizonDays === 7) await ctx.db.patch(check._id, { phase: 'cancelled' })
    const prompt = 'Use six pallets with thirteen boxes each to determine the warehouse delivery total.'
    if (basis.assessmentPins.kind !== 'session_application' || basis.contextPins.kind !== 'session') throw new Error('Expected Independent basis')
    const checkCase = (await ctx.db.get(basis.assessmentPins.caseId))!
    const caseId = await ctx.db.insert('learnAssessmentCases', { ...postSealApplicationFields(checkCase),
      ...await normalizedInstructionalCaseFingerprints(prompt, prompt), caseKey: 'retained-transfer-case',
      usageClass: 'instructional', identityValidationId: checkCase.identityValidationId! })
    const validation = (await ctx.db.get(checkCase.identityValidationId!))!
    const catalog = (await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    await ctx.db.patch(catalog._id, { catalogRevision: catalog.catalogRevision + 1 })
    const validationId = await ctx.db.insert('learnMeasurementValidations', { ...postSealApplicationFields(validation),
      subject: { kind: 'case', caseId }, comparedCatalogRevision: catalog.catalogRevision + 1 })
    await ctx.db.patch(caseId, { identityValidationId: validationId })
    const clock = measurementClock(syntheticDeliveryProtocol(), { at: basisAt, eventId: basis.authoritativeAttemptId! }, 'UTC', 7)
    const studySessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId,
      primaryObjectiveId: f.graph.objectiveId, status: 'ready', revision: 1, assistanceRevision: 0, scheduledStartAt: Date.now(),
      placementKind: 'retained_review', assessmentPurpose: 'retained_transfer',
      ...(reflowSchedule ? { placementId: 'retained-transfer', schedulingPriority: 'overdue_retained_review', scheduledEndAt: Date.now() + 1_800_000 } : {}) })
    const original = (await ctx.db.get(f.contentId))!
    const sessionContentId = await ctx.db.insert('sessionContent', { ...postSealApplicationFields(original), studySessionId,
      assessmentPurpose: 'retained_transfer' })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId, order: 0, kind: 'transfer_challenge', content: prompt, claimOrdersJson: '[0]' })
    const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', original._id)).take(32)
    const retainedSupports: Doc<'learnClaimSupports'>[] = []
    for (const claim of claims) {
      const sessionContentClaimId = await ctx.db.insert('sessionContentClaims', { ...postSealApplicationFields(claim), sessionContentId })
      const supports = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q =>
        q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(8)
      for (const support of supports) {
        const supportId = await ctx.db.insert('learnClaimSupports', { ...postSealApplicationFields(support), sessionContentClaimId })
        retainedSupports.push((await ctx.db.get(supportId))!)
      }
    }
    const { submissionId: _submission, scoringJobId: _job, authoritativeAttemptId: _attempt, deliveryGrantId: _grant, workPlanPinId: _pin,
      ...fields } = postSealApplicationFields(basis)
    const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...fields, phase: 'ready', revision: 1,
      purpose: { kind: 'retained_transfer', basisAttemptId: basis.authoritativeAttemptId!, clock },
      contextPins: { ...basis.contextPins, studySessionId, sessionContentId, sessionRevision: 1 },
      assessmentPins: { ...basis.assessmentPins, caseId, promptDigest: await privacyDigest(prompt), supportManifestDigest: await privacyDigest(retainedSupports) },
      openAt: clock.openAt, closeAt: clock.closeAt, dueAt: clock.dueAt, checkSequence: 1, originalSlot: true })
    await patchLearnSession(ctx, studySessionId, { assessmentOpportunityId: opportunityId })
    await ctx.db.patch(sessionContentId, { assessmentOpportunityId: opportunityId })
    return { opportunityId, studySessionId, caseId }
  })
  const start = { studySessionId: retained.studySessionId,
    expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'retained_teaching_start_12345' }
  const started = await f.owner.mutation(api.learnV2SessionContent.startStudySession, start)
  if (started.status !== 'assessment' || started.deliveryGrant?.status !== 'granted') throw new Error(`Expected retained grant: ${JSON.stringify(started)}`)
  const grant = started.deliveryGrant
  const submit = async () => {
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, start)).toEqual(started)
    const accepted = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'retained_teaching_accept_12345', response: {
        target: { assessmentOpportunityId: retained.opportunityId }, expectedRevision: grant.revision,
        payload: { kind: 'text', text: 'A retained transfer response.' }, confidence: 3 } } })
    if (accepted.kind !== 'accepted') throw new Error(`Expected retained acceptance: ${JSON.stringify(accepted)}`)
    expect(await f.t.run(ctx => ctx.db.get(accepted.submissionId))).toMatchObject({ validitySnapshot: { status: 'valid', masteryEligible: true } })
    return accepted.submissionId
  }
  return { f, retained, submit }
}

async function verifyRetainedTransfer({ pass, separate, rollback }: { pass: boolean, separate: boolean, rollback?: RollbackStage }) {
  const { f, retained, submit } = await startRetainedTransfer(rollback !== undefined)
  if (rollback) return await finishRollbackAssessment(f, rollback, retained.studySessionId, retained.opportunityId, submit)
  const submissionId = await submit()
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ id: 'retained-synthetic-execution', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: 'accuracy', awarded: pass }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } })))
  const compare = vi.mocked(measurementItemAdapters.compare)
  const original = compare.getMockImplementation()!
  if (!separate) compare.mockImplementation(async input => deliveryKind(input.content)
    ? { decision: 'unknown', coverage: 'unknown' } : original(input))
  compare.mockClear()
  expect(await f.score(submissionId)).toMatchObject({ status: 'scored', result: { scorePercent: pass ? 100 : 0 } })
  if (!separate) {
    expect(await f.read(retained.opportunityId)).toMatchObject({ status: 'available', feedback: null, lesson: null,
      availability: { feedback: 'feedback_publishing', practice: { status: 'not_opened' } } })
    expect(await f.open(retained.opportunityId)).toMatchObject({ status: 'available', feedback: null, lesson: null, practice: null,
      availability: { feedback: 'feedback_publishing', practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' } } })
    return
  }
  expect(await f.read(retained.opportunityId)).toMatchObject({ status: 'available', feedback: { tier: 'T0' },
    lesson: pass ? null : { tier: 'T0' }, availability: { feedback: 'available', practice: { status: 'not_opened' } } })
  expect(await f.open(retained.opportunityId)).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, practice: { revision: 1 } })
  expect(compare.mock.calls.filter(([input]) => deliveryKind(input.content)).every(([input]) => input.corpus.length === 1
    && input.corpus[0]!._id === retained.caseId)).toBe(true)
  expect(new Set(compare.mock.calls.map(([input]) => deliveryKind(input.content)))).toEqual(new Set(pass ? ['feedback', 'practice'] : ['feedback', 'lesson', 'practice']))
}
test('an unrelated post-seal revision cannot impersonate scoring completion', async () => {
  const f = await ordinary()
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId, { revision: 4 }))
  for (const result of [await f.read(f.row._id), await f.open(f.row._id)]) expect(result).toEqual({ version, status: 'unavailable', reasonCode: 'disclosure_unknown' })
})

test.each(['extra_revision', 'missing_transition', 'unconsumed_execution', 'assistance_changed'] as const)('post-seal completion proof rejects %s', async change => {
  const f = await ordinary()
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.open(f.row._id)).toMatchObject({ status: 'available', practice: { revision: 1 } })
  await f.t.run(async ctx => {
    const row = (await ctx.db.get(f.row._id))!
    const attempt = (await ctx.db.get(row.authoritativeAttemptId!))!
    const session = (await getLearnSession(ctx, f.graph.studySessionId))!
    if (change === 'extra_revision') await ctx.db.patch(session._id, { revision: session.revision + 1 })
    else if (change === 'missing_transition') await ctx.db.patch(attempt._id, { masteryTransitionReason: undefined })
    else if (change === 'unconsumed_execution') await ctx.db.patch(attempt.scoringExecutionId!, { authoritativeAttemptId: undefined })
    else await ctx.db.patch(session._id, { substantiveHintUsedAt: Date.now(), assistanceRevision: 1 })
  })
  expect(await f.read(f.row._id)).toEqual({ version, status: 'unavailable', reasonCode: 'disclosure_unknown' })
  expect(await f.open(f.row._id)).toEqual({ version, status: 'unavailable', reasonCode: 'disclosure_unknown' })
})

test('Canvas scoring preserves its sealed check and teaching authority', async () => {
  const f = await fixture(true)
  const studySessionId = await f.t.run(ctx => ctx.db.insert('studySessions', { userId: deliveryIdentity.tokenIdentifier,
    studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId, status: 'planned', revision: 1, scheduledStartAt: Date.now() }))
  await publishDeliveryTeaching({ t: f.t, graph: { ...f.graph, studySessionId } })
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true, startsAt: new Date(Date.now() - 86_400_000).toISOString(),
    endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    cohort: { ...originalManifest.cohort, subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', deliveryIdentity.tokenIdentifier])] },
    modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...originalManifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...originalManifest.rollback, ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', deliveryIdentity.tokenIdentifier]) } })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
  })
  const prepared = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId,
    expectedSessionRevision: 2, idempotencyKey: 'post_seal_canvas_prepare_12345' })
  if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared))
  const check = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  if (check.contextPins.kind !== 'session') throw new Error('Expected Canvas check session')
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId,
    expectedSessionRevision: 2, idempotencyKey: 'post_seal_canvas_attach_12345' })
  if (attached.kind !== 'attached') throw new Error('Expected Canvas attachment')
  const receipt = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId: attached.threadId, activityId: attached.activityId,
    studySessionId: check.contextPins.studySessionId, expectedRevision: 1, expectedSessionRevision: 3, response: 'A supported Canvas response.',
    confidence: 3, idempotencyKey: 'post_seal_canvas_seal_12345' })
  if (receipt.kind !== 'accepted') throw new Error('Expected Canvas acceptance')
  const response = (await f.t.run(ctx => ctx.db.get(receipt.submissionId)))!
  if (!('assessmentOpportunityId' in response)) throw new Error('Expected assessment response')
  expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId: receipt.submissionId, idempotencyKey: 'post_seal_canvas_score_12345' })).toMatchObject({ kind: 'accepted', status: 'completed' })
  expect(await f.read(response.assessmentOpportunityId)).toMatchObject({ status: 'available', feedback: { tier: 'T0' } })
  expect(await f.open(response.assessmentOpportunityId)).toMatchObject({ status: 'available', practice: { revision: 1 } })
  expect(await f.t.run(ctx => ctx.db.get(receipt.submissionId))).toEqual(response)
})

async function configureCanvasPilotFixture() {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true, startsAt: new Date(Date.now() - 86_400_000).toISOString(),
    endsAt: new Date(Date.now() + 40 * 86_400_000).toISOString(),
    cohort: { ...originalManifest.cohort, subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', deliveryIdentity.tokenIdentifier])] },
    modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...originalManifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...originalManifest.rollback, ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', deliveryIdentity.tokenIdentifier]) } })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
}

async function canvasTeachingFixture(entryPoint: 'today' | 'canvas', pass = false) {
  policy.todayCanvas = entryPoint === 'today'
  const f = await fixture(true, undefined, undefined, { pass })
  await configureCanvasPilotFixture()
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
  })
  return f
}

type CanvasColdOptions = { score?: boolean, pass?: boolean,
  beforePreparation?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
  afterPreparation?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
  beforeAnswer?: (f: Awaited<ReturnType<typeof fixture>>, row: Doc<'learnAssessmentOpportunities'>) => Promise<void> }

async function startCanvasColdTeaching(entryPoint: 'today' | 'canvas', options: CanvasColdOptions) {
  const f = await canvasTeachingFixture(entryPoint, options.pass)
  const instructionalSession = await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))
  const instructionalContent = await f.t.run(ctx => ctx.db.get(f.contentId))
  await options.beforePreparation?.(f)
  if (entryPoint === 'canvas') {
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2, idempotencyKey: 'canvas_cold_post_seal_prepare_12345' })).toMatchObject({ kind: 'prepared' })
  } else {
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'today_surface_post_seal_start_12345' }))
      .toMatchObject({ status: 'assessment' })
  }
  await options.afterPreparation?.(f)
  const row = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))).find(row => row.purpose.kind === 'measurement_cold')!
  const assignment = (await f.t.run(ctx => ctx.db.get(row.assignmentId!)))!
  expect(assignment).toMatchObject(entryPoint === 'today'
    ? { status: 'admitted', flow: 'v2_today', checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } }
    : { status: 'admitted', flow: 'v2_canvas' })
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected dedicated Canvas check')
  expect(row.contextPins.studySessionId).not.toBe(f.graph.studySessionId)
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: row.contextPins.studySessionId,
    expectedSessionRevision: row.contextPins.sessionRevision, idempotencyKey: 'today_surface_post_seal_attach_12345' })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  await options.beforeAnswer?.(f, row)
  const studySessionId = row.contextPins.studySessionId
  const submit = async () => {
    const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))!
    expect(canvas.responsePrompt).toBeTruthy()
    const receipt = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId: attached.threadId, activityId: attached.activityId,
      studySessionId, expectedRevision: canvas.thread.revision, expectedSessionRevision: canvas.session.revision,
      response: 'A separate Canvas-surface answer in the Today treatment.', confidence: 3, idempotencyKey: 'today_surface_post_seal_accept_12345' })
    if (receipt.kind !== 'accepted') throw new Error('Expected Canvas acceptance')
    return receipt.submissionId
  }
  return { f, row, assignment, instructionalSession, instructionalContent, attached, studySessionId, submit }
}

async function canvasColdTeaching(entryPoint: 'today' | 'canvas' = 'today', options: CanvasColdOptions = {}) {
  const { f, row, assignment, instructionalSession, instructionalContent, attached, submit } = await startCanvasColdTeaching(entryPoint, options)
  const submissionId = await submit()
  const response = (await f.t.run(ctx => ctx.db.get(submissionId)))!
  expect(response).toMatchObject({ flow: 'canvas', measurementContext: { status: 'admitted' },
    ...(entryPoint === 'today' ? { contextPins: { checkSurface: { surface: 'canvas', measurementFlow: 'v2_today' } } } : {}) })
  if (options.score !== false) expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId, idempotencyKey: 'today_surface_post_seal_score_12345' })).toMatchObject({ kind: 'accepted', status: 'completed' })
  const reference = { version, assessmentOpportunityId: row._id }
  const read = () => f.owner.query(learnV2CanvasMeasurementApi.getPostSealTeaching, reference)
  const open = () => f.owner.mutation(learnV2CanvasMeasurementApi.openPostSealPractice, reference)
  const help = (slotId: Id<'learnResponseSlots'>, kind: 'hint' | 'worked_example') => f.owner.mutation(learnV2CanvasMeasurementApi.authorizePracticeAssistance,
    { ...reference, target: { responseSlotId: slotId }, expectedRevision: 1, kind, idempotencyKey: `today_surface_help_${kind}_12345` })
  const canvasReceipt = async () => (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, {
    threadId: attached.threadId, checkReference: row.delayedCheckId }))?.checkReceipt
  return { ...f, row, response, assignment, instructionalSession, instructionalContent, attached, canvasReceipt, read, open, help }
}

async function verifyCanvasColdRollback(stage: RollbackStage) {
  const { f, row, studySessionId, submit } = await startCanvasColdTeaching('canvas', {})
  await fillOrdinaryPlan(f, 2)
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId,
    { scheduledStartAt: Date.now() + 60_000, scheduledEndAt: Date.now() + 31 * 60_000 }))
  await finishRollbackAssessment(f, stage, studySessionId, row._id, submit)
}

test('ending a sealed Canvas thread retains its pin through scoring and feedback', async () => {
  const { f, row, studySessionId, attached, submit } = await startCanvasColdTeaching('canvas', {})
  await fillOrdinaryPlan(f, 2)
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId,
    { scheduledStartAt: Date.now() + 60_000, scheduledEndAt: Date.now() + 31 * 60_000 }))
  const submissionId = await submit()
  const thread = (await f.t.run(ctx => ctx.db.get(attached.threadId)))!
  const pin = () => f.t.run(async ctx => ctx.db.get((await ctx.db.get(row._id))!.workPlanPinId!))
  const before = await pin()
  expect(before?.releasedAt).toBeUndefined()
  expect(await f.owner.mutation(api.learnAdaptive.endThread, { threadId: thread._id, expectedRevision: thread.revision,
    idempotencyKey: 'end_sealed_canvas_before_feedback_12345' })).toMatchObject({ kind: 'ok' })
  await runLearnDueCron(f.t)
  expect(await pin()).toEqual(before)
  await expectRollbackReflow(f, studySessionId, true)
  expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId, idempotencyKey: 'score_ended_sealed_canvas_12345' })).toMatchObject({ kind: 'accepted', status: 'completed' })
  expect(await f.owner.query(learnV2CanvasMeasurementApi.getPostSealTeaching, { version, assessmentOpportunityId: row._id }))
    .toMatchObject({ status: 'available', feedback: { tier: 'T0' } })
  expect(await pin()).toMatchObject({ releasedAt: Date.now() })
  await expectRollbackReflow(f, studySessionId, false)
}, 30_000)

test('deleting a Canvas thread releases its plan pin during rollback', async () => {
  const { f, row, studySessionId, attached } = await startCanvasColdTeaching('canvas', {})
  await fillOrdinaryPlan(f, 2)
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId,
    { scheduledStartAt: Date.now() + 60_000, scheduledEndAt: Date.now() + 31 * 60_000 }))
  await expectRollbackReflow(f, studySessionId, true)
  policy.responses = false
  expect(await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: attached.threadId })).toMatchObject({ status: 'queued' })
  await runLearnDueCron(f.t)
  const pin = await f.t.run(async ctx => ctx.db.get((await ctx.db.get(row._id))!.workPlanPinId!))
  expect(pin).toMatchObject({ releasedAt: Date.now() })
  await expectRollbackReflow(f, studySessionId, false)
}, 30_000)

test('reflow cannot schedule a replacement over a live fixed check', async () => {
  const { f, row, studySessionId } = await startCanvasColdTeaching('canvas', {})
  await fillOrdinaryPlan(f, 2)
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId, { status: 'missed', missedAt: Date.now() }))
  const snapshot = () => f.t.run(async ctx => ({
    original: await getLearnSession(ctx, f.graph.studySessionId), fixed: await getLearnSession(ctx, studySessionId),
    root: await ctx.db.get(f.graph.studyPlanId),
  }))
  const command = { studyPlanRevisionId: f.graph.studyPlanRevisionId, expectedPlanRecordRevision: 1,
    idempotencyKey: 'reflow_overlap_with_live_fixed_check_12345' }
  const before = await snapshot()
  const attempt = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, command), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(attempt.result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(attempt.metrics.documentsWritten.used).toBe(0)
  expect(attempt.metrics.functionsScheduled.used).toBe(0)
  expect(await snapshot()).toEqual(before)
  const current = (await f.t.run(ctx => ctx.db.get(row._id)))!
  expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, { version: LEARN_V2_PUBLIC_API_VERSION,
    target: { assessmentOpportunityId: row._id }, expectedRevision: current.revision, reason: 'cancelled',
    idempotencyKey: 'cancel_fixed_check_before_reflow_12345' })).toMatchObject({ status: 'terminal' })
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toMatchObject({ successorPlanRevisionId: expect.any(String),
    changedSessionIds: expect.arrayContaining([f.graph.studySessionId]) })
}, 30_000)

async function startCanvasDelayedCheck() {
  const f = await canvasColdTeaching('canvas')
  await fillOrdinaryPlan(f, 2)
  const delayed = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('horizonDays', 7)).unique())
  if (!delayed) throw new Error('Expected a delayed check')
  vi.setSystemTime(delayed.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  const ready = (await f.t.run(ctx => ctx.db.get(delayed._id)))!
  if (ready.contextPins.kind !== 'session') throw new Error('Expected the Canvas delayed session')
  const studySessionId = ready.contextPins.studySessionId
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId, expectedSessionRevision: ready.contextPins.sessionRevision, idempotencyKey: 'delayed_canvas_before_rollback_12345',
  })
  if (attached.kind !== 'attached') throw new Error('Expected to start the Canvas delayed check')
  const read = () => f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
  const before = await read()
  if (before?.status !== 'started') throw new Error('Expected the Canvas delayed prompt')
  const submit = async () => {
    expect(await read()).toEqual(before)
    const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      studySessionId, threadId: attached.threadId, activityId: attached.activityId, expectedRevision: before.thread.revision,
      expectedSessionRevision: before.session.revision, response: 'A response to the resumed delayed check.', confidence: 3,
      idempotencyKey: 'delayed_canvas_after_rollback_12345',
    })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
    return accepted.submissionId
  }
  return { f, row: ready, studySessionId, threadId: attached.threadId, submit }
}

async function verifyCanvasDelayedRollback(stage: RollbackStage, reflowCount = 2) {
  const { f, row, studySessionId, submit } = await startCanvasDelayedCheck()
  await finishRollbackAssessment(f, stage, studySessionId, row._id, submit, reflowCount)
}

test('a started Canvas check stays playable through 33 deferred rollback reflow attempts', async () => {
  await verifyCanvasDelayedRollback('started', 33)
}, 60_000)

async function fillOrdinaryPlan(f: Awaited<ReturnType<typeof fixture>>, count: number) {
  await f.t.run(async ctx => {
    const { futureId } = await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
    await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined })
    const { _id, _creationTime, ...future } = (await ctx.db.get(futureId))!
    for (let index = 2; index < count; index++) await ctx.db.insert('studySessions', {
      ...future, placementId: `ordinary-boundary-${index}`, status: 'completed',
    })
  })
}

async function fillDedicatedPlan(f: Awaited<ReturnType<typeof canvasColdTeaching>>, count: number) {
  if (count === 1) return
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))).find(row => row.horizonDays === 7)!
  const now = Date.now()
  vi.setSystemTime(delayed.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  const ready = (await f.t.run(ctx => ctx.db.get(delayed._id)))!
  if (ready.contextPins.kind !== 'session') throw new Error('Expected dedicated delayed check')
  const sessionId = ready.contextPins.studySessionId
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: sessionId,
    expectedSessionRevision: ready.contextPins.sessionRevision, idempotencyKey: 'boundary_delayed_attach_12345' })
  if (attached.kind !== 'attached') throw new Error('Expected delayed attachment')
  const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))!
  const receipt = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId: attached.threadId, activityId: attached.activityId,
    studySessionId: sessionId, expectedRevision: canvas.thread.revision, expectedSessionRevision: canvas.session.revision,
    response: 'A separately sealed delayed boundary check.', confidence: 3, idempotencyKey: 'boundary_delayed_submit_12345' })
  if (receipt.kind !== 'accepted') throw new Error('Expected delayed acceptance')
  expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId: receipt.submissionId, idempotencyKey: 'boundary_delayed_score_12345' })).toMatchObject({ kind: 'accepted', status: 'completed' })
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...session } = (await getLearnSession(ctx, sessionId))!
    for (let index = 2; index < count; index++) await insertLearnSession(ctx, { ...session, scheduledStartAt: now - 1 })
  })
  vi.setSystemTime(now)
}

let boundaryMissionRead = 0
async function boundaryMission(f: Awaited<ReturnType<typeof fixture>>) {
  const result = await f.owner.mutation(api.learnV2Journey.getMissionDelivery, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: `boundary_mission_${++boundaryMissionRead}_12345` })
  expect(result.admission.status).not.toBe('denied')
  if (!result.value) throw new Error('Expected readable Mission')
  return result.value
}

test.each(['hub', 'mission'] as const)('32 ordinary sessions remain readable on %s through cold preparation, sealing and scoring', async reader => {
  const read = async (f: Awaited<ReturnType<typeof fixture>>) => reader === 'hub'
    ? await f.owner.query(api.learnV2Journey.listHub, {})
    : (await boundaryMission(f)).plan.sessions
  let baseline: Awaited<ReturnType<typeof read>>
  const f = await canvasColdTeaching('canvas', { score: false, beforePreparation: async f => {
    await fillOrdinaryPlan(f, 32)
    baseline = await read(f)
  }, afterPreparation: async f => {
    if (reader === 'hub') expect(await read(f)).toEqual(baseline!)
    else expect(await f.owner.mutation(api.learnV2Journey.getMissionDelivery, { learningVoidId: f.graph.learningVoidId,
      idempotencyKey: 'boundary_open_mission_12345' })).toMatchObject({ admission: { status: 'denied' }, value: null })
  } })
  expect(await read(f)).toEqual(baseline!)
  expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: f.attached.threadId, activityId: f.attached.activityId,
    submissionId: f.response._id, idempotencyKey: `boundary_${reader}_score_12345` })).toMatchObject({ kind: 'accepted', status: 'completed' })
  expect(await read(f)).toEqual(baseline!)
})

test.each(['hub', 'mission', 'reflow'] as const)('32 ordinary sessions retain their contract on %s at the dedicated-check allowance', async reader => {
  let before = ''
  const f = await canvasColdTeaching('canvas', { beforePreparation: async f => {
    await fillOrdinaryPlan(f, 32)
    before = JSON.stringify((await f.owner.query(api.learnV2Journey.getMission, { learningVoidId: f.graph.learningVoidId }))!.plan.sessions)
  } })
  await fillDedicatedPlan(f, 128)
  if (reader === 'hub') expect(await f.owner.query(api.learnV2Journey.listHub, {})).toMatchObject({ items: [{ nextAction: 'study_session', nextScheduledAt: Date.now() }] })
  else if (reader === 'mission') {
    const mission = await boundaryMission(f)
    expect(mission.plan.sessions).toHaveLength(32)
    expect(JSON.stringify(mission.plan.sessions)).toBe(before)
    expect(mission.plan.fixedChecks).toHaveLength(128)
    expect(mission.plan.fixedChecks?.filter(row => row.assessmentPurpose === 'measurement_cold')).toHaveLength(1)
  } else {
    const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'boundary_maximum_checks_reflow_12345' })
    expect(reflow.changedSessionIds).toHaveLength(1)
    expect(reflow.preservedSessionIds).toHaveLength(31)
    const mission = await boundaryMission(f)
    expect(mission.plan.fixedChecks).toHaveLength(128)
    expect(mission.plan.sessions).toHaveLength(2)
  }
})

test.each((['hub', 'mission'] as const).flatMap(reader => [1, 129, 512].map(checks => ({ reader, checks }))))(
  '33 ordinary sessions still exceed the $reader contract with $checks dedicated checks', async ({ reader, checks }) => {
  const f = await canvasColdTeaching('canvas', { beforePreparation: f => fillOrdinaryPlan(f, 33) })
  await fillDedicatedPlan(f, checks)
  await expect(reader === 'hub' ? f.owner.query(api.learnV2Journey.listHub, {})
    : f.owner.query(api.learnV2Journey.getMission, { learningVoidId: f.graph.learningVoidId }))
    .rejects.toThrow('Learn V2 sessions exceed their bounded contract')
})

test.each(['reflow', 'expiry'] as const)('600 ordinary sessions keep their %s allowance separate from dedicated checks', async reader => {
  const f = await canvasColdTeaching('canvas', { beforePreparation: f => fillOrdinaryPlan(f, 600) })
  await fillDedicatedPlan(f, 128)
  if (reader === 'reflow') {
    const receipt = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'boundary_large_plan_reflow_12345' })
    expect(receipt.changedSessionIds).toHaveLength(1)
    expect(receipt.preservedSessionIds).toHaveLength(599)
  } else expect(await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: 'boundary_large_plan_expiry_12345' })).toEqual({ missedSessionIds: [] })
})

test.each([{ ordinary: 32, checks: 129 }, { ordinary: 128, checks: 128 }, { ordinary: 128, checks: 129 }, { ordinary: 128, checks: 512 }])(
  '$ordinary ordinary Today candidates remain usable with $checks active dedicated checks', async ({ ordinary, checks }) => {
  const f = await canvasColdTeaching('canvas', { beforePreparation: f => fillOrdinaryPlan(f, ordinary) })
  await f.t.run(async ctx => {
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('studyPlanRevisionId', f.graph.studyPlanRevisionId)).take(130)
    for (const row of rows) if (!row.assessmentPurpose && row.status === 'completed') await ctx.db.patch(row._id, { status: 'planned' })
  })
  const before = await f.owner.query(api.learnV2Today.getToday, {})
  expect(before).not.toMatchObject({ status: 'blocked', reason: 'today_candidate_limit' })
  expect(before).not.toMatchObject({ status: 'blocked', reason: 'today_plan_capacity' })
  await fillDedicatedPlan(f, checks)
  await f.t.run(async ctx => {
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('studyPlanRevisionId', f.graph.studyPlanRevisionId)).take(641)
    for (const row of rows) if (row.schedulerVersion === 'learn-v2.delayed-delivery.v1'
      && (row.assessmentPurpose === 'measurement_delayed' || checks > 128)) await patchLearnSession(ctx, row._id, { status: 'ready' })
  })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toEqual(before)
  await f.t.run(ctx => ctx.db.insert('studySessions', { userId: deliveryIdentity.tokenIdentifier,
    studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId,
    status: 'planned', revision: 1, scheduledStartAt: Date.now() + 3 * 86_400_000 }))
  if (ordinary === 128) expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({
    status: 'blocked', reason: 'today_plan_capacity', planRoute: '/app/learn?legacy=v2',
  })
})

test.each((['hub', 'mission', 'reflow'] as const).flatMap(reader => [129, 512].map(checks => ({ reader, checks }))))(
  '$checks dedicated overflow rows preserve ordinary work on $reader', async ({ reader, checks }) => {
  const f = await canvasColdTeaching('canvas', { beforePreparation: f => fillOrdinaryPlan(f, 32) })
  const before = (await boundaryMission(f)).plan.sessions
  const hub = reader === 'hub' ? await f.owner.query(api.learnV2Journey.listHub, {}) : null
  await fillDedicatedPlan(f, checks)
  if (reader === 'hub') expect(await f.owner.query(api.learnV2Journey.listHub, {})).toEqual(hub)
  else if (reader === 'mission') {
    const mission = await boundaryMission(f)
    expect(mission.plan.sessions).toEqual(before)
    expect(mission.plan.fixedChecks!.length).toBeLessThanOrEqual(128)
  } else {
    const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'boundary_dedicated_overflow_reflow_12345' })
    expect(reflow.changedSessionIds).toHaveLength(1)
    const ordinaryIds = new Set<string>(before.map(row => row._id))
    expect(reflow.preservedSessionIds!.filter(id => ordinaryIds.has(id))).toHaveLength(31)
    expect((await boundaryMission(f)).plan.sessions).toHaveLength(2)
  }
})

async function padCheckCapacity(f: Awaited<ReturnType<typeof fixture>>, count: number, opportunityId?: Id<'learnAssessmentOpportunities'>) {
  await f.t.run(async ctx => {
    for (let index = 0; index < count; index++) await insertLearnSession(ctx, { userId: deliveryIdentity.tokenIdentifier,
      studyPlanRevisionId: f.graph.studyPlanRevisionId, primaryObjectiveId: f.graph.objectiveId, status: 'completed', revision: 1,
      scheduledStartAt: Date.now() - 1, schedulerVersion: 'learn-v2.delayed-delivery.v1', assessmentPurpose: 'measurement_delayed',
      ...(opportunityId ? { assessmentOpportunityId: opportunityId } : {}) })
  })
}

test.each(['canvas', 'today'] as const)('%s cold creation at capacity records system missing and leaves the lesson usable', async entryPoint => {
  const f = await canvasTeachingFixture(entryPoint)
  await padCheckCapacity(f, 128)
  const prepare = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: `capacity_${entryPoint}_cold_prepare_12345` }
  if (entryPoint === 'canvas') expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, prepare))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'system_check_capacity' })
  else expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { ...prepare,
    expectedContentRevision: 1, entryPoint: 'today' })).toMatchObject({ status: 'in_progress' })
  const state = await f.t.run(async ctx => ({ sessions: await ctx.db.query('studySessions').take(140),
    assignments: await ctx.db.query('learnMeasurementAssignments').take(4), facts: await ctx.db.query('learnMeasurementReportFacts').take(16) }))
  expect(state.sessions).toHaveLength(129)
  expect(state.assignments[0]).toMatchObject({ status: 'not_admitted', exclusionReasons: expect.arrayContaining(['system_check_capacity']) })
  expect(state.facts.map(row => row.fact)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'enrollment', status: 'not_admitted' })]))
  expect(state.sessions.every(row => row.status !== 'missed')).toBe(true)
  expect(await f.owner.query(api.learnV2Today.getToday, {})).not.toMatchObject({ status: 'blocked' })
})

test('non-reflow superseded plan returns pins_mismatch instead of throwing during capacity checks', async () => {
  const f = await canvasTeachingFixture('canvas')
  const family = (await f.t.run(ctx => ctx.db.query('learnMeasurementFamilies').take(2)))[0]!
  await f.t.run(async ctx => {
    const rev1 = (await ctx.db.get(f.graph.studyPlanRevisionId))!
    const { _id, _creationTime, ...revFields } = rev1
    const rev2Id = await ctx.db.insert('studyPlanRevisions', {
      ...revFields, revision: rev1.revision + 1, status: 'accepted', changeReason: 'availability_changed',
      parentRevisionId: rev1._id, acceptedAt: Date.now(), recordRevision: 1,
    })
    await ctx.db.patch(rev1._id, { status: 'superseded' })
    await ctx.db.patch(f.graph.studyPlanId, { activeRevisionId: rev2Id })
  })
  const prepare = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'non_reflow_capacity_prepare_12345' }
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, prepare))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'pins_mismatch' })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { ...prepare, idempotencyKey: 'non_reflow_capacity_attach_12345' }))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'pins_mismatch' })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(4))).toEqual([])
  expect(await f.owner.mutation(enrollProspect, { studySessionId: f.graph.studySessionId, familyId: family._id, entryPoint: 'canvas' }))
    .toMatchObject({ status: 'not_admitted', reasonCodes: expect.arrayContaining(['pins_mismatch']) })
})

test('delayed creation at capacity records system missing without inserting or marking a learner miss', async () => {
  const f = await canvasColdTeaching('canvas')
  await padCheckCapacity(f, 127, f.row._id)
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.horizonDays === 7)!
  vi.setSystemTime(delayed.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.query('studySessions').take(140))).toHaveLength(129)
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'system_check_capacity' })
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('fact.assessmentOpportunityId', delayed._id)).take(16))
  expect(facts.at(-1)?.fact).toMatchObject({ kind: 'opportunity', status: 'cancelled', reasonCode: 'system_check_capacity' })
  vi.setSystemTime(delayed.closeAt + 1)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'system_check_capacity' })
})

test('starting a lesson preserves an admitted cold system-missing outcome', async () => {
  const f = await canvasTeachingFixture('today')
  policy.todayCanvas = false
  const family = (await f.t.run(ctx => ctx.db.query('learnMeasurementFamilies').take(2)))[0]!
  expect(await f.owner.mutation(enrollProspect, { studySessionId: f.graph.studySessionId,
    familyId: family._id, entryPoint: 'today' })).toMatchObject({ status: 'admitted' })
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.purpose.kind === 'measurement_cold')!
  const contextPins = cold.contextPins
  if (contextPins.kind === 'calibration') throw new Error('Expected session-bound enrollment')
  const checkSurface = { version: LEARN_CHECK_SURFACE_VERSION, surface: 'canvas' as const, measurementFlow: 'v2_today' as const }
  await f.t.run(async ctx => {
    await ctx.db.patch(cold.assignmentId!, { checkSurface })
    await ctx.db.patch(cold._id, { contextPins: { ...contextPins, checkSurface }, phase: 'cancelled',
      operationalEligibility: 'blocked', reasonCode: 'system_check_capacity' })
  })
  policy.todayCanvas = true
  await padCheckCapacity(f, 128, cold._id)
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'admitted_cold_capacity_start_12345' }))
    .toMatchObject({ status: 'in_progress' })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'system_check_capacity' })
  expect(await f.t.run(ctx => ctx.db.query('studySessions').take(140))).toHaveLength(129)
})

test('retained creation at capacity records system missing and keeps Independent without a blocked shell', async () => {
  const f = await ordinary()
  await padCheckCapacity(f, 128, f.row._id)
  const before = await f.t.run(ctx => ctx.db.query('studySessions').take(140))
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })
  const records = await f.t.run(ctx => ctx.db.query('masteryRecords').take(4))
  expect(records).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'independent' })]))
  expect(records.find(row => row.objectiveId === f.graph.objectiveId)?.nextReviewAt).toBeUndefined()
  expect(await f.t.run(ctx => ctx.db.query('studySessions').take(140))).toHaveLength(before.length)
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.horizonDays === 7)!
  expect(delayed).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'system_check_capacity' })
  const today = await f.owner.query(api.learnV2Today.getToday, {})
  expect(today).toMatchObject({ status: 'empty', nextScheduledAt: null })
  expect(today).not.toHaveProperty('admittedChecks')
})

test.each(['canvas', 'today'] as const)('%s cold creation admits the last dedicated slot and replays at capacity', async entryPoint => {
  const f = await canvasTeachingFixture(entryPoint)
  await padCheckCapacity(f, 127)
  const args = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: `last_slot_${entryPoint}_12345` }
  const start = () => entryPoint === 'canvas' ? f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, args)
    : f.owner.mutation(api.learnV2SessionContent.startStudySession, { ...args, expectedContentRevision: 1, entryPoint: 'today' })
  const result = await start()
  expect(result).toMatchObject(entryPoint === 'canvas' ? { kind: 'prepared' } : { status: 'assessment' })
  expect(await start()).toEqual(result)
  expect(await f.t.run(ctx => ctx.db.query('studySessions').take(140))).toHaveLength(129)
})

test.each(['reflow', 'expiry'] as const)('601 ordinary sessions still exceed the %s contract', async reader => {
  const f = await canvasColdTeaching('canvas', { beforePreparation: f => fillOrdinaryPlan(f, 601) })
  await expect(reader === 'reflow'
    ? f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'boundary_ordinary_overflow_reflow_12345' })
    : f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId,
      idempotencyKey: 'boundary_ordinary_overflow_expiry_12345' }))
    .rejects.toThrow('Study plan session count is outside the bounded contract')
})

test.each(['result_unconfirmed', 'closed'] as const)('the %s Canvas receipt reaches only separate-case practice', async state => {
  const f = await canvasColdTeaching('today', { score: false })
  if (state === 'result_unconfirmed') {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('lost provider receipt') }))
    expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: f.attached.threadId, activityId: f.attached.activityId,
      submissionId: f.response._id, idempotencyKey: 'receipt_unconfirmed_score_12345' }))
      .toMatchObject({ kind: 'blocked', code: 'reconciliation_required', retryable: false })
  } else await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'cancelled' }))
  const receipt = await f.canvasReceipt()
  expect(receipt?.state).toBe(state)
  const reference = receipt?.postSealReference
  if (!reference) throw new Error('Expected receipt reference')
  expect(reference).toEqual({ version, assessmentOpportunityId: f.row._id })
  expect(await f.owner.query(learnV2CanvasMeasurementApi.getPostSealTeaching, reference))
    .toMatchObject({ status: 'available', feedback: null, lesson: null, practice: null })
  const opened = await f.owner.mutation(learnV2CanvasMeasurementApi.openPostSealPractice, reference)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected separate practice')
  expect(opened).toMatchObject({ feedback: null, lesson: null, availability: { practice: { status: 'available' } } })
  expect(await f.help(opened.practice.responseSlotId, 'worked_example')).toMatchObject({ status: 'authorized' })
  expect(await f.help(opened.practice.responseSlotId, 'hint')).toMatchObject({ status: 'denied', reasonCode: 'unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
})

test.each(['open_check', 'revoked', 'separation'] as const)('a receipt reference cannot bypass %s gates', async gate => {
  const f = await canvasColdTeaching('today', { score: false })
  await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'reconciliation_required' }))
  const reference = (await f.canvasReceipt())?.postSealReference
  if (!reference) throw new Error('Expected receipt reference')
  const opened = await f.owner.mutation(learnV2CanvasMeasurementApi.openPostSealPractice, reference)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected separate practice')
  const slotId = opened.practice.responseSlotId
  await f.help(slotId, 'worked_example')
  if (gate === 'open_check') {
    const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.horizonDays === 7)!
    vi.setSystemTime(delayed.openAt)
    await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  } else if (gate === 'revoked') await f.t.run(ctx => ctx.db.patch(f.graph.sourceSnapshotId, { rightsStatus: 'prohibited' }))
  else await f.t.run(async ctx => {
    const binding = (await ctx.db.query('learnPostSealPracticeBindings').take(2))[0]!
    const checkCaseId = f.row.assessmentPins.kind === 'measurement' ? f.row.assessmentPins.itemPins.caseId : null
    if (!checkCaseId) throw new Error('Expected measurement case')
    await ctx.db.patch(binding._id, { practiceCaseId: checkCaseId })
  })
  const read = await f.owner.query(learnV2CanvasMeasurementApi.getPostSealTeaching, reference)
  const retried = await f.owner.mutation(learnV2CanvasMeasurementApi.openPostSealPractice, reference)
  if (gate === 'separation') {
    expect(read).toMatchObject({ status: 'available', practice: null, availability: { practice: { status: 'unavailable' } } })
    expect(retried).toMatchObject({ status: 'available', practice: null })
  } else {
    expect(read).toMatchObject({ status: 'unavailable', reasonCode: gate === 'open_check' ? 'test_open' : 'evidence_unavailable' })
    expect(retried).toEqual(read)
    if (gate === 'revoked') expect(await f.canvasReceipt()).toMatchObject({ state: 'closed', postSealReference: reference })
  }
  expect(await f.help(slotId, 'worked_example')).toMatchObject({ status: 'denied' })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').take(2))).toHaveLength(1)
  const foreign = f.t.withIdentity({ tokenIdentifier: 'foreign-owner', subject: 'foreign' })
  await expect(foreign.query(learnV2CanvasMeasurementApi.getPostSealTeaching, reference)).rejects.toThrow('Learn access denied')
  await expect(foreign.mutation(learnV2CanvasMeasurementApi.openPostSealPractice, reference)).rejects.toThrow('Learn access denied')
})

test('Today treatment on the Canvas surface seals, scores and delivers teaching, practice and both help kinds', async () => {
  const f = await canvasColdTeaching()
  expect(await f.read()).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' },
    availability: { feedback: 'available', practice: { status: 'not_opened' } } })
  const [opened, retry] = await Promise.all([f.open(), f.open()])
  expect(retry).toEqual(opened)
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
  for (const kind of ['hint', 'worked_example'] as const) {
    const first = await f.help(opened.practice.responseSlotId, kind)
    expect(first).toMatchObject({ status: 'authorized', content: { kind, tier: 'T0' } })
    expect(await f.help(opened.practice.responseSlotId, kind)).toEqual(first)
  }
  expect(opened.availability.help).toEqual({ remaining: 8, hint: { status: 'available' }, worked_example: { status: 'available' } })
  const helped = { ...opened, availability: { ...opened.availability,
    help: { remaining: 6, hint: { status: 'delivered' }, worked_example: { status: 'delivered' } } } }
  policy.todayCanvas = false
  expect(await f.open()).toEqual(helped)
  expect(await f.read()).toEqual(helped)
  expect(await f.help(opened.practice.responseSlotId, 'worked_example')).toMatchObject({ status: 'authorized' })
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
  expect(await f.t.run(ctx => ctx.db.get(f.assignment._id))).toMatchObject({ flow: 'v2_today', exclusionReasons: [] })
  for (const table of ['learnPostSealTeachingSources', 'learnPostSealPracticeBindings'] as const) {
    expect(await f.t.run(ctx => ctx.db.query(table).withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('submissionId', f.response._id)).take(2))).toHaveLength(1)
  }
})

async function reflowCanvasTeaching(f: Awaited<ReturnType<typeof canvasColdTeaching>>, preparedPlan = false) {
  if (!preparedPlan) await f.t.run(async ctx => {
    const { futureId } = await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
    await ctx.db.delete(futureId)
    await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined })
  })
  const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: `canvas_teaching_reflow_${f.graph.studyPlanRevisionId}` })
  const successorPlanRevisionId = reflow.successorPlanRevisionId
  if (!successorPlanRevisionId) throw new Error('Expected a reflow successor')
  const successor = (await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('studyPlanRevisionId', successorPlanRevisionId)).take(8)))
    .find(row => row.placementId === 'ordinary-past')!
  const graph = { ...f.graph, studyPlanRevisionId: successorPlanRevisionId, studySessionId: successor._id }
  const contentId = await publishDeliveryTeaching({ t: f.t, graph })
  const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId)).take(16))
  await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
    artifacts: blocks.map(block => ({ artifact: { kind: 'session_block', id: block._id }, key: 'whole', origins: [], sources: [{ kind: 'excerpt',
      sourceSnapshotId: graph.sourceSnapshotId, sourceExcerptId: graph.sourceExcerptId, revision: 1, recordRevision: 1, contentHash: graph.support.sourceContentHash }] })),
  }))
  const instructionalSession = await f.t.run(ctx => ctx.db.get(successor._id))
  const instructionalContent = await f.t.run(ctx => ctx.db.get(contentId))
  return { ...f, graph, contentId, instructionalSession, instructionalContent }
}

test('Canvas continuation resolves reflow lineage at the ordinary and dedicated session limits', async () => {
  const original = await canvasColdTeaching('canvas', { beforePreparation: f => fillOrdinaryPlan(f, 600) })
  await fillDedicatedPlan(original, 128)
  const f = await reflowCanvasTeaching(original, true)
  const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, { studySessionId: session._id,
    expectedSessionRevision: session.revision, expectedContentRevision: 1, idempotencyKey: 'boundary_canvas_successor_start_12345' }))
    .toMatchObject({ kind: 'attached' })
})

test.each([0, 1, 2])('Canvas cold original-session control delivers teaching and reaches Independent after %s reflows', async reflows => {
  let f = await canvasColdTeaching('canvas')
  const fixedCheck = await f.t.run(ctx => ctx.db.get(f.row._id))
  const reference = { version, assessmentOpportunityId: f.row._id }
  const teaching = await f.read()
  if (teaching.status !== 'available') throw new Error(JSON.stringify(teaching))
  expect(teaching).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' }, practice: null })
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.publishPostSealFeedback, reference))
    .toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' }, practice: null })
  const opened = await f.open()
  if (opened.status !== 'available' || !opened.practice) throw new Error(JSON.stringify(opened))
  expect(await f.open()).toEqual(opened)
  for (const kind of ['hint', 'worked_example'] as const) {
    const first = await f.help(opened.practice.responseSlotId, kind)
    expect(first).toMatchObject({ status: 'authorized', content: { kind, tier: 'T0' } })
    expect(await f.help(opened.practice.responseSlotId, kind)).toEqual(first)
  }
  const practiceCommand = { version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'canvas_cold_practice_accept_12345', response: {
    target: { responseSlotId: opened.practice.responseSlotId }, expectedRevision: opened.practice.revision,
    payload: { kind: 'text' as const, text: 'A separate formative practice response.' } } }
  const accepted = await f.owner.mutation(api.learnV2Responses.acceptResponse, practiceCommand)
  expect(accepted).toMatchObject({ kind: 'accepted' })
  expect(await f.owner.mutation(api.learnV2Responses.acceptResponse, practiceCommand)).toEqual(accepted)
  expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toEqual(f.instructionalSession)
  expect(await f.t.run(ctx => ctx.db.get(f.contentId))).toEqual(f.instructionalContent)
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toEqual(fixedCheck)
  const binding = (await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId_and_submissionId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('submissionId', f.response._id)).unique()))!
  const exposures = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(16))
  const later = exposures.filter(row => row.purpose === 'practice')
  expect(later).toHaveLength(3)
  for (const exposure of later) {
    expect(exposure.caseId).toBe(binding.practiceCaseId)
    expect(exposure).not.toHaveProperty('assessmentOpportunityId')
  }
  expect(binding.practiceCaseId).not.toBe(binding.checkCaseId)
  for (let index = 0; index < reflows; index++) f = await reflowCanvasTeaching(f)
  const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  if (reflows) expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: session._id,
    expectedSessionRevision: session.revision, idempotencyKey: 'canvas_reflow_preparation_retry_12345' }))
    .toMatchObject({ kind: 'prepared', assessmentOpportunityId: f.row._id, sessionContentId: fixedCheck!.contextPins.kind === 'session' ? fixedCheck!.contextPins.sessionContentId : null })
  const continuation = { studySessionId: session._id, expectedSessionRevision: session.revision,
    expectedContentRevision: 1, idempotencyKey: 'canvas_cold_teaching_start_12345' }
  const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, continuation)
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, continuation)).toEqual({ ...attached, replayed: true })
  expect(await f.t.run(ctx => ctx.db.get(f.assignment._id))).toMatchObject({ flow: 'v2_canvas', exclusionReasons: [] })
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toMatchObject({ operationalEligibility: 'eligible' })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assignmentId_and_purpose_and_status_and_serverTime', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('purpose', 'teaching').eq('status', 'granted')).take(2)))
    .toEqual([expect.objectContaining({ provenanceVersion: 'learn-v2.instructional-flow.v2_canvas.v1' })])
  expect(await f.read()).toMatchObject({ status: 'unavailable', reasonCode: 'test_open' })
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ id: 'canvas-cold-independent-execution', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } })))
  const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))!
  expect(canvas.responsePrompt).toBeTruthy()
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { studySessionId: session._id,
    threadId: attached.threadId, activityId: attached.activityId, expectedRevision: canvas.thread.revision,
    expectedSessionRevision: canvas.session.revision, response: 'Separate ordinary application.', confidence: 3, idempotencyKey: 'canvas_cold_independent_12345' })
  if (sealed.kind !== 'accepted') throw new Error(JSON.stringify(sealed))
  const independent = { threadId: attached.threadId, activityId: attached.activityId, submissionId: sealed.submissionId, idempotencyKey: 'canvas_cold_independent_score_12345' }
  const result = await f.owner.action(api.learnAdaptive.submitResponse, independent)
  expect(result).toMatchObject({ kind: 'accepted', status: 'completed' })
  expect(await f.owner.action(api.learnAdaptive.submitResponse, independent)).toMatchObject({ kind: 'accepted', status: 'completed' })
  const attempts = await f.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))
  expect(attempts)
    .toEqual([expect.objectContaining({ kind: 'measurement_cold' }), expect.objectContaining({ kind: 'independent_application', studySessionId: session._id,
      masteryStateAfter: 'independent', serverScorePercent: 100,
      assistanceSnapshot: expect.objectContaining({ state: 'unassisted' }) })])
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('contextPins.studySessionId', session._id)).take(2)))
    .toEqual([expect.objectContaining({ purpose: { kind: 'independent_application' }, phase: 'scored_pass' })])
  const claims = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_kind_and_sequence', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('fact.kind', 'independent_claim_v2')).take(2))
  const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('horizonDays', 7)).unique()))!
  expect(claims).toEqual([expect.objectContaining({ fact: expect.objectContaining({ basisAttemptId: attempts[1]!._id,
    stratum: expect.objectContaining({ flow: 'v2_canvas', entryPoint: 'canvas' }),
    firstSlot: expect.objectContaining({ kind: 'linked', firstCheckOpportunityId: day7._id, checkSequence: 1,
      stratum: expect.objectContaining({ flow: 'v2_canvas', entryPoint: 'canvas' }) }) }) })])
  const claim = claims[0]!.fact
  if (claim.kind !== 'independent_claim_v2' || claim.firstSlot.kind !== 'linked') throw new Error('Expected linked Independent claim')
  expect(learnReportCheckSurface(claim.stratum)).toBe('canvas')
  expect(learnReportCheckSurface(claim.firstSlot.stratum)).toBe('canvas')
  expect(day7.firstCheckClaim).toMatchObject({ claimKey: claim.claimKey, basisAttemptId: attempts[1]!._id, claimSequence: 1 })
  const applicationResponse = (await f.t.run(ctx => ctx.db.get(sealed.submissionId)))!
  expect(applicationResponse).toMatchObject({ flow: 'canvas',
    contextPins: { kind: 'session', studySessionId: session._id, canvas: { threadId: attached.threadId } } })
  if (!('contextPins' in applicationResponse)) throw new Error('Expected application response')
  expect(learnAssessmentBoundSurface(null, applicationResponse.contextPins)).toBe('canvas')
  expect(await f.t.run(ctx => ctx.db.get(f.assignment._id))).toMatchObject({ flow: 'v2_canvas', exclusionReasons: [] })
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toMatchObject({ operationalEligibility: 'eligible' })
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
  expect(await f.t.run(ctx => ctx.db.get(f.contentId))).toEqual(f.instructionalContent)
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toEqual(fixedCheck)
  expect(await f.read()).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' } })
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, continuation)).toEqual({ ...attached, replayed: true })
})

test.each([0, 1])('published-feedback reconciliation authorizes Canvas lesson start after %s reflows and blocks after lineage purge', async reflows => {
  let f = await canvasColdTeaching('canvas')
  const opened = await f.open()
  if (opened.status !== 'available' || !opened.feedback || !opened.lesson || !opened.practice) throw new Error(JSON.stringify(opened))
  if (reflows) f = await reflowCanvasTeaching(f)
  await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'reconciliation_required', authoritativeAttemptId: undefined }))
  expect(await f.read()).toMatchObject({
    status: 'available', feedback: null, lesson: null,
    availability: { feedback: 'scoring_pending', practice: { status: 'available' } },
    practice: opened.practice,
  })
  const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  const continuation = { studySessionId: session._id, expectedSessionRevision: session.revision,
    expectedContentRevision: 1, idempotencyKey: `canvas_recon_reflow_${reflows}_12345` }
  const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, continuation)
  expect(attached).toMatchObject({ kind: 'attached', replayed: false })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, continuation)).toEqual({ ...attached, replayed: true })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .toMatchObject({ status: 'started', responsePrompt: expect.any(String) })

  await f.t.run(async ctx => {
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', f.contentId)).take(16)
    const applicationBlock = blocks.find(block => block.kind === 'independent_application')!
    const lineages = await ctx.db.query('learnArtifactLineages').withIndex('by_artifact_kind_and_artifact_id_and_nextId', q =>
      q.eq('artifact.kind', 'session_block').eq('artifact.id', applicationBlock._id).eq('nextId', undefined)).take(2)
    await ctx.db.delete(lineages[0]!._id)
  })
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, continuation))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'disclosure_unknown', observations: 'no_observations' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .toMatchObject({ status: 'blocked', responsePrompt: null })
})

async function canvasContinuationWrites(f: Awaited<ReturnType<typeof canvasColdTeaching>>) {
  return await f.t.run(async ctx => ({ session: await getLearnSession(ctx, f.graph.studySessionId),
    opportunities: await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(16),
    exposures: await ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(16),
    receipts: await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(16) }))
}

test.each([[1, 'enabled'], [2, 'enabled'], [1, 'rollback'], [2, 'rollback'], [2, 'marked legacy rollback']] as const)(
  'Canvas continuation keeps its older cold check during %s deferred reflows in %s', async (count, mode) => {
  const originalPlan = await canvasColdTeaching('canvas')
  const f = await reflowCanvasTeaching(originalPlan)
  expect(f.graph.studyPlanRevisionId).not.toBe(originalPlan.graph.studyPlanRevisionId)
  await f.t.run(ctx => seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now()))
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined }))
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'canvas_start_before_reflow_12345' }
  const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  const before = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))!
  expect(before.status).toBe('started')
  const started = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  expect(started.canvasColdCheckId).toBe(f.row._id)
  const application = (await f.t.run(ctx => ctx.db.get(started.assessmentOpportunityId!)))!
  const pin = await f.t.run(ctx => ctx.db.get(application.workPlanPinId!))
  expect(pin).toMatchObject({ studyPlanRevisionId: f.graph.studyPlanRevisionId, studySessionId: started._id })
  const grant = await f.t.run(ctx => ctx.db.get(application.deliveryGrantId!))
  const coldCheck = await f.t.run(ctx => ctx.db.get(f.row._id))
  const ledger = await f.t.run(ctx => ctx.db.query('learnMeasurementTodayLedgers').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).first())
  expect(ledger?.entries ?? []).toEqual([])
  let planId = f.graph.studyPlanRevisionId
  if (mode === 'marked legacy rollback') {
    planId = await f.t.run(async ctx => {
      const head = await seedPreDeferralReflow(ctx, planId, Date.now())
      await ctx.db.patch(head, { resultSnapshot: legacyCarrySnapshot(started._id) })
      await ctx.db.patch(f.graph.studyPlanId, { hasCarriedApplications: true, reflowAuthority: undefined, legacyCarriesConverted: undefined })
      await patchLearnSession(ctx, started._id, { carriedPlanRevisionId: head })
      await ctx.db.patch(application._id, { workPlanPinId: undefined })
      await ctx.db.delete(pin!._id)
      return head
    })
  }
  const rollback = mode !== 'enabled'
  let workPlanPinId = mode === 'marked legacy rollback' ? undefined : application.workPlanPinId
  for (let index = 0; index < count; index++) {
    if (rollback) await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })
    policy.responses = !rollback
    const reflow = await f.owner.mutation(async ctx => ({
      result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: planId,
        expectedPlanRecordRevision: 1, idempotencyKey: `canvas_started_reflow_${index}_12345` }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    policy.responses = true
    if (rollback) expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: true })).toEqual({ enabled: true })
    expect(reflow.result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
    const storedApplication = (await f.t.run(ctx => ctx.db.get(application._id)))!
    if (mode === 'marked legacy rollback' && index === 0) {
      workPlanPinId = storedApplication.workPlanPinId
      expect(workPlanPinId).toBeDefined()
      expect(reflow.metrics.documentsWritten.used).toBeGreaterThan(0)
    } else expect(reflow.metrics.documentsWritten.used).toBe(0)
    expect(reflow.metrics.functionsScheduled.used).toBe(0)
    expect(await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId))).toMatchObject({ activeRevisionId: planId })
    const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))!
    expect(canvas.status).toBe('started')
    expect(canvas.responsePrompt).toBe(before.responsePrompt)
    expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)).toEqual({ ...attached, replayed: true })
    expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId })
    const carriedPlanRevisionId = mode === 'marked legacy rollback' ? planId : undefined
    expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toEqual({ ...started, carriedPlanRevisionId })
    expect(storedApplication).toEqual({ ...application, workPlanPinId })
    expect(await f.t.run(ctx => ctx.db.get(application.deliveryGrantId!))).toEqual(grant)
    expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId: f.graph.learningVoidId,
      studySessionId: f.graph.studySessionId })).toMatchObject({ studySessionId: f.graph.studySessionId, status: 'in_progress', content: { revision: 1 } })
  }
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ id: 'canvas-carried-independent-execution', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } })))
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { studySessionId: f.graph.studySessionId,
    threadId: attached.threadId, activityId: attached.activityId, expectedRevision: before.thread.revision,
    expectedSessionRevision: before.session.revision, response: 'A supported continuation response.', confidence: 3,
    idempotencyKey: 'canvas_carried_submit_12345' })
  if (sealed.kind !== 'accepted') throw new Error(JSON.stringify(sealed))
  expect(await f.owner.action(api.learnAdaptive.submitResponse, { threadId: attached.threadId, activityId: attached.activityId,
    submissionId: sealed.submissionId, idempotencyKey: 'canvas_carried_score_12345' })).toMatchObject({ kind: 'accepted', status: 'completed' })
  const completed = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  expect(completed.status).toBe('completed')
  if (mode !== 'marked legacy rollback') expect(completed.carriedPlanRevisionId).toBeUndefined()
  const attempts = await f.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))
  expect(attempts).toEqual([expect.objectContaining({ kind: 'measurement_cold' }), expect.objectContaining({ kind: 'independent_application',
    masteryStateAfter: 'independent', serverScorePercent: 100, studySessionId: f.graph.studySessionId,
    assistanceSnapshot: expect.objectContaining({ state: 'unassisted' }) })])
  const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('horizonDays', 7)).unique()))!
  const claims = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_kind_and_sequence', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('fact.kind', 'independent_claim_v2')).take(2))
  expect(claims).toEqual([expect.objectContaining({ fact: expect.objectContaining({ basisAttemptId: attempts[1]!._id,
    stratum: expect.objectContaining({ flow: 'v2_canvas' }), firstSlot: expect.objectContaining({ firstCheckOpportunityId: day7._id }) }) })])
  expect(await f.t.run(ctx => ctx.db.get(f.assignment._id))).toMatchObject({ flow: 'v2_canvas', exclusionReasons: [] })
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toEqual(coldCheck)
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assignmentId_and_purpose_and_status_and_serverTime', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('purpose', 'teaching').eq('status', 'granted')).take(2)))
    .toEqual([expect.objectContaining({ provenanceVersion: 'learn-v2.instructional-flow.v2_canvas.v1' })])
}, 30_000)

async function startNativeApplication(placementKind: 'learning' | 'review' = 'learning') {
  const f = await fixture()
  const first = await cold(f)
  const coldSubmissionId = (await f.t.run(ctx => ctx.db.get(first._id)))!.submissionId!
  expect(await f.score(coldSubmissionId)).toMatchObject({ status: 'scored' })
  await releaseScoredColdFixturePin(f)
  await f.t.run(async ctx => {
    await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
    await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined, placementKind })
  })
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    idempotencyKey: 'native_application_before_rollback_12345', entryPoint: 'today' as const }
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, request)).toMatchObject({ status: 'in_progress' })
  const started = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  const application = (await f.t.run(ctx => ctx.db.get(started.assessmentOpportunityId!)))!
  expect(application.purpose.kind).toBe('independent_application')
  expect(started.placementKind).toBe(placementKind)
  const submit = async () => {
    expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId: f.graph.learningVoidId, studySessionId: started._id }))
      .toMatchObject({ studySessionId: started._id, status: 'in_progress' })
    const accepted = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'native_application_after_rollback_12345', response: {
        target: { assessmentOpportunityId: application._id }, expectedRevision: application.revision,
        payload: { kind: 'text', text: 'A supported application after restoration.' }, confidence: 3 } } })
    if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
    return accepted.submissionId
  }
  return { f, row: application, studySessionId: started._id, submit }
}

async function verifyNativeApplicationRollback(stage: RollbackStage, placementKind: 'learning' | 'review' = 'learning') {
  const { f, row, studySessionId, submit } = await startNativeApplication(placementKind)
  await finishRollbackAssessment(f, stage, studySessionId, row._id, submit)
}

test.each(['substantive_hint', 'answer_reveal'] as const)('a pinned native application keeps its answer binding after rollback %s', async kind => {
  const { f, row, studySessionId } = await startNativeApplication()
  const before = (await f.t.run(ctx => getLearnSession(ctx, studySessionId)))!
  expect(row.workPlanPinId).toBeDefined()
  policy.responses = false
  const request = { studySessionId, expectedSessionRevision: before.revision, kind }
  expect(await f.owner.mutation(api.learnV2Mastery.recordAssistanceUse, request))
    .toMatchObject({ status: 'recorded', revision: before.revision + 1, replayed: false })
  expect(await f.owner.mutation(api.learnV2Mastery.recordAssistanceUse, request))
    .toMatchObject({ status: 'recorded', revision: before.revision + 1, replayed: true })
  const current = (await f.t.run(ctx => ctx.db.get(row._id)))!
  if (current.contextPins.kind !== 'session') throw new Error('Expected a session binding')
  policy.scoring = false
  await expect(f.owner.action(api.learnV2Mastery.submitMasteryAttempt, {
    studySessionId, expectedSessionRevision: before.revision + 1, expectedContentRevision: current.contextPins.contentRevision,
    expectedPlanRecordRevision: current.contextPins.planRecordRevision, expectedBlueprintRecordRevision: current.blueprintRecordRevision,
    response: 'A legacy scoring request against pinned work.', confidence: 3, idempotencyKey: 'legacy_score_after_rollback_assistance',
  })).rejects.toThrow('Saved submission and verified execution receipt required')
  policy.scoring = true
  policy.responses = true
  const response = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'answer_after_rollback_assistance',
    response: { target: { assessmentOpportunityId: row._id }, expectedRevision: current.revision,
      payload: { kind: 'text', text: 'An application after recorded assistance.' }, confidence: 3 },
  } })
  expect(response).toMatchObject({ kind: 'accepted' })
  expect(current).toMatchObject({ revision: row.revision + 1, workPlanPinId: row.workPlanPinId,
    contextPins: { sessionRevision: before.revision + 1 } })
  if (response.kind !== 'accepted') throw new Error('Expected an accepted application')
  expect(await f.t.run(ctx => ctx.db.get(response.submissionId))).toMatchObject({
    assistanceSnapshot: { state: 'assisted', assistanceRevision: (before.assistanceRevision ?? 0) + 1 },
  })
  policy.responses = false
  expect(await f.owner.mutation(api.learnV2Mastery.recordAssistanceUse, {
    studySessionId, expectedSessionRevision: before.revision + 1, kind: kind === 'substantive_hint' ? 'answer_reveal' : 'substantive_hint',
  })).toEqual({ status: 'denied', reasonCode: 'unavailable', revision: before.revision + 1 })
  policy.responses = true
  expect(await f.score(response.submissionId)).toMatchObject({ status: 'scored' })
}, 30_000)

const scoringRolloutStates = [
  { name: 'on', responses: true, scoring: true },
  { name: 'scoring off', responses: true, scoring: false },
  { name: 'responses off', responses: false, scoring: true },
  { name: 'both off', responses: false, scoring: false },
  { name: 'restored', responses: true, scoring: true },
] as const

test.each(['active pin', 'released pin', 'pre-upgrade'] as const)('a sealed native application with %s rejects replacement across rollback', async kind => {
  const native = kind === 'pre-upgrade' ? null : await startNativeApplication()
  const t = native?.f.t ?? convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const captured = native ? null : await restoreDevState(t.run, 'native.dev-application')
  if (captured) {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await configureFixtureScorer(false)
    stubScoringRuntime()
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected scoring dispatch') }))
  }
  const opportunityId = native?.row._id ?? captured!.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const row = (await t.run(ctx => ctx.db.get(opportunityId)))!
  const pins = row.contextPins
  if (pins.kind !== 'session') throw new Error('Expected a bound application')
  const accepted = native ? await native.submit() : await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'seal_unpinned_preupgrade_application', response: {
      target: { assessmentOpportunityId: row._id }, expectedRevision: row.revision,
      payload: { kind: 'text', text: 'The original pre-upgrade answer.' }, confidence: 3,
    },
  } }).then(receipt => {
    if (receipt.kind !== 'accepted') throw new Error(`Expected a sealed response: ${receipt.kind}`)
    return receipt.submissionId
  })
  if (kind === 'released pin') {
    const pin = (await t.run(ctx => ctx.db.get(row.workPlanPinId!)))!
    vi.setSystemTime(pin.releaseDeadline!)
    await runLearnDueCron(t)
    expect(await t.run(ctx => ctx.db.get(pin._id))).toMatchObject({ releasedAt: pin.releaseDeadline })
  } else if (kind === 'pre-upgrade') expect(row.workPlanPinId).toBeUndefined()
  const readScoringState = () => t.run(async ctx => ({
    response: await ctx.db.get(accepted), assessment: await ctx.db.get(row._id),
    attempts: (await ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', row.userId)).take(8))
      .filter(attempt => attempt.studySessionId === pins.studySessionId),
  }))
  const before = await readScoringState()
  expect(before.assessment).toMatchObject({ phase: 'submitted_sealed', submissionId: accepted })
  for (const { name, responses, scoring } of scoringRolloutStates) {
    Object.assign(policy, { responses, scoring })
    const substitute = owner.action(api.learnV2Mastery.submitMasteryAttempt, {
      studySessionId: pins.studySessionId, expectedSessionRevision: pins.sessionRevision, expectedContentRevision: pins.contentRevision,
      expectedPlanRecordRevision: pins.planRecordRevision, expectedBlueprintRecordRevision: row.blueprintRecordRevision,
      response: 'A different answer cannot replace that submission.', confidence: 3, idempotencyKey: `replacement_${name.replaceAll(' ', '_')}_12345`,
    })
    if (scoring) expect(await substitute, name).toMatchObject({ status: 'invalid' })
    else await expect(substitute, name).rejects.toThrow('Saved submission and verified execution receipt required')
    expect(await readScoringState(), name).toEqual(before)
  }
  if (kind === 'released pin') {
    const reflow = await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: pins.studyPlanRevisionId,
      expectedPlanRecordRevision: pins.planRecordRevision, idempotencyKey: 'reflow_released_sealed_application' })
    expect(reflow).toMatchObject({ successorPlanRevisionId: expect.any(String) })
    policy.responses = false
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId: row.learningVoidId, studySessionId: pins.studySessionId }))
      .toMatchObject({ studySessionId: pins.studySessionId, plan: { recordRevision: pins.planRecordRevision } })
    policy.responses = true
  }
  if (native) expect(await native.f.score(accepted)).toMatchObject({ status: 'scored' })
}, 30_000)

async function verifyUnboundSessionRollback(stage: RollbackStage) {
  const f = await canvasTeachingFixture('canvas')
  await fillOrdinaryPlan(f, 2)
  policy.responses = false
  policy.scoring = false
  const { studySessionId } = f.graph
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId, expectedSessionRevision: 2, idempotencyKey: 'unbound_canvas_rollback_attach_12345',
  })
  if (attached.kind !== 'attached') throw new Error('Expected ordinary Canvas attachment')
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'unbound_canvas_rollback_start_12345',
  })).toMatchObject({ status: 'in_progress' })
  const before = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
  if (before?.status !== 'started') throw new Error('Expected the ordinary Canvas prompt')
  expect((await f.t.run(ctx => getLearnSession(ctx, studySessionId)))?.assessmentPurpose).toBeUndefined()
  if (stage === 'ended') {
    expect(await f.owner.mutation(api.learnAdaptive.endThread, { threadId: attached.threadId, expectedRevision: before.thread.revision,
      idempotencyKey: 'unbound_canvas_rollback_end_12345' })).toMatchObject({ kind: 'ok' })
    await expectRollbackReflow(f, studySessionId, false)
    return
  }
  const response = 'A response to the original activity.'
  const submit = () => f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    studySessionId, threadId: attached.threadId, activityId: attached.activityId, expectedRevision: before.thread.revision,
    expectedSessionRevision: before.session.revision, response, confidence: 3,
    idempotencyKey: 'unbound_canvas_rollback_submit_12345',
  })
  const score = () => f.owner.action(api.learnAdaptive.submitResponse, {
    studySessionId, threadId: attached.threadId, activityId: attached.activityId, expectedSessionRevision: before.session.revision,
    expectedContentRevision: before.session.contentRevision, expectedPlanRecordRevision: before.session.planRecordRevision!,
    expectedBlueprintRecordRevision: before.session.blueprintRecordRevision, response, confidence: 3, idempotencyKey: 'unbound_canvas_rollback_score_12345',
  })
  const expectBlockedAfterReflow = async () => {
    await expectRollbackReflow(f, studySessionId, false)
    const args = { threadId: attached.threadId }
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, args)).toMatchObject({ status: 'blocked', responsePrompt: null })
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...args, idempotencyKey: 'unbound_superseded_canvas_delivery' }))
      .toMatchObject({ value: { status: 'blocked', responsePrompt: null } })
  }
  if (stage === 'started') {
    await expectBlockedAfterReflow()
    await expect(submit()).rejects.toThrow('Started Canvas activity is unavailable')
    return
  }
  expect(await submit()).toMatchObject({ kind: 'ok', value: { status: 'submitted' } })
  if (stage === 'submitted') {
    await expectBlockedAfterReflow()
    await expect(score()).rejects.toThrow('Started session pin is no longer current')
    return
  }
  await f.t.run(async ctx => ctx.db.insert('masteryRecords', {
    userId: deliveryIdentity.tokenIdentifier, blueprintRevisionId: f.graph.blueprintRevisionId, objectiveId: f.graph.objectiveId,
    scopeKey: await masteryScopeKey(deliveryIdentity.tokenIdentifier, f.graph.blueprintRevisionId, f.graph.objectiveId),
    state: 'independent', recordRevision: 1, firstIndependentPassAt: Date.now(), firstIndependentLocalDate: '2027-03-07',
    firstIndependentTimezone: 'UTC', updatedAt: Date.now(),
  }))
  vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ id: 'legacy-rollback-score', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })))
  expect(await score()).toMatchObject({ kind: 'accepted', status: 'completed' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toMatchObject({ status: 'feedback' })
  await expectBlockedAfterReflow()
}

const sessionValidators = schema.tables.studySessions.validator.fields
const assessmentValidators = schema.tables.learnAssessmentOpportunities.validator.fields
const retainedRollback = (rollback: RollbackStage) => verifyRetainedTransfer({ pass: true, separate: true, rollback })
test('a retained transfer sealed before rollback reflow can score and return feedback after restore', async () => {
  await verifyRetainedTransfer({ pass: true, separate: true, rollback: 'submitted' })
}, 30_000)
type RollbackScenario = (stage: RollbackStage) => void | Promise<void>
type AssessmentKind = NonNullable<Doc<'studySessions'>['assessmentPurpose']> | Doc<'learnAssessmentOpportunities'>['purpose']['kind']
const assessmentRollbackScenarios = {
  calibration: () => {
    const calibration = assessmentValidators.contextPins.members.find(member => member.fields.kind.value === 'calibration')
    expect(calibration?.fields).toHaveProperty('kind')
    expect(calibration?.fields).not.toHaveProperty('studyPlanRevisionId')
    expect(calibration?.fields).not.toHaveProperty('studySessionId')
  },
  independent_application: verifyNativeApplicationRollback,
  retained_transfer: retainedRollback,
  measurement_cold: verifyCanvasColdRollback,
  measurement_delayed: verifyCanvasDelayedRollback,
} satisfies Record<AssessmentKind, RollbackScenario>
const placementRollbackScenarios = {
  learning: verifyNativeApplicationRollback,
  review: stage => verifyNativeApplicationRollback(stage, 'review'),
  retained_review: retainedRollback,
} satisfies Record<NonNullable<Doc<'studySessions'>['placementKind']>, RollbackScenario>

const assessmentKinds = new Set<AssessmentKind | undefined>([
  ...sessionValidators.assessmentPurpose.members.map(member => member.value),
  ...assessmentValidators.purpose.members.map(member => member.fields.kind.value),
])
if (sessionValidators.assessmentPurpose.isOptional === 'optional') assessmentKinds.add(undefined)
test.each([...assessmentKinds].flatMap(kind => rollbackStages.map(stage => [kind, stage] as const)))(
  'rollback preserves assessment kind %s at %s', async (kind, stage) => {
  if (kind === undefined) return await verifyUnboundSessionRollback(stage)
  expect(Object.hasOwn(assessmentRollbackScenarios, kind), `Classify assessment kind ${kind}`).toBe(true)
  await assessmentRollbackScenarios[kind](stage)
}, 30_000)

test.each(sessionValidators.placementKind.members.flatMap(member => rollbackStages.map(stage => [member.value, stage] as const)))(
  'rollback preserves session placement %s at %s', async (kind, stage) => {
  expect(Object.hasOwn(placementRollbackScenarios, kind), `Classify placement kind ${kind}`).toBe(true)
  await placementRollbackScenarios[kind](stage)
}, 30_000)

type PinnedAssessment = { f: Awaited<ReturnType<typeof fixture>>, row: Doc<'learnAssessmentOpportunities'>,
  studySessionId: Id<'studySessions'>, threadId?: Id<'learningThreads'>, submit: () => Promise<Id<'learnResponses'>> }
const startPinnedAssessment = {
  independent_application: startNativeApplication,
  retained_transfer: async () => {
    const { f, retained, submit } = await startRetainedTransfer(true)
    return { f, row: (await f.t.run(ctx => ctx.db.get(retained.opportunityId)))!, studySessionId: retained.studySessionId, submit }
  },
  measurement_cold: async () => {
    const { f, row, studySessionId, attached, submit } = await startCanvasColdTeaching('canvas', {})
    await fillOrdinaryPlan(f, 2)
    await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId,
      { status: 'completed', scheduledStartAt: Date.now(), scheduledEndAt: Date.now() + 30 * 60_000 }))
    return { f, row, studySessionId, threadId: attached.threadId, submit }
  },
  measurement_delayed: startCanvasDelayedCheck,
} satisfies Record<Exclude<AssessmentKind, 'calibration'>, () => Promise<PinnedAssessment>>
const pinnedKinds = [...assessmentKinds].filter(kind => kind !== undefined && kind !== 'calibration')
const pinReleasePaths = ['feedback published', 'terminal assessment', 'terminal scoring', 'unanswered expiry', 'sealed grace elapsed',
  'source withdrawal', 'withdrawal before answer', 'entitlement revocation', 'folder deletion', 'account deletion'] as const

test('full rollback releases queued pin work on its next sweep', async () => {
  const { f, row } = await startPinnedAssessment.independent_application()
  const pinId = row.workPlanPinId!
  const pin = (await f.t.run(ctx => ctx.db.get(pinId)))!
  const deadlineMinute = Math.ceil(pin.releaseDeadline! / 60_000)
  const legacyTick = (deadlineMinute + (deadlineMinute % 2 === 0 ? 1 : 0)) * 60_000
  Object.assign(policy, { responses: false, scoring: false, enrollment: false, delivery: false, todayCanvas: false })
  vi.setSystemTime(legacyTick)
  const cron = learnDueCron()
  expect(await f.t.mutation(cron.reference, cron.args)).toMatchObject({ status: 'disabled', visited: 0 })
  expect((await f.t.run(ctx => ctx.db.get(pinId)))!.releasedAt).toBeUndefined()
  vi.setSystemTime(legacyTick + 60_000)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(pinId))).toMatchObject({ releasedAt: Date.now() })
}, 30_000)

async function expectReflowAfterPinRelease(f: PinnedAssessment['f']) {
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_after_pin_release_12345' })).toMatchObject({ successorPlanRevisionId: expect.any(String) })
}

test.each([[true, -1, true, 60_000], [false, 0, true, 60_000], [false, -1, false, 60_000], [true, 0, true, 0], [false, 0, true, 0]] as const)(
  'one due sweep reclaims a cancelled pin worker with responses=%s, dispatch offset=%s, a leased sweep=%s and reclaim delay=%s', async (responses, offset, sweepLeased, delay) => {
    const { f, row } = await startPinnedAssessment.independent_application()
    const pinId = row.workPlanPinId!
    const readPin = () => f.t.run(ctx => ctx.db.get(pinId))
    const readWork = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
      q.eq('userId', row.userId).eq('key', `plan-pin-release:${pinId}`)).unique())
    const deadline = (await readPin())!.releaseDeadline!
    const cron = learnDueCron()
    policy.responses = responses
    vi.setSystemTime(deadline + offset)
    await f.t.mutation(cron.reference, cron.args)
    const cancelled = (await readWork())!
    expect(cancelled).toMatchObject({ inFlight: true, generation: 1 })
    if (delay === 0) {
      expect(Date.now()).toBe(deadline)
      expect(await f.t.mutation(cron.reference, cron.args)).toMatchObject({ status: responses ? 'busy' : 'disabled', visited: 0 })
      expect(await readWork()).toEqual(cancelled)
    }
    await f.t.run(ctx => ctx.scheduler.cancel(cancelled.scheduledFunctionId!))
    if (!sweepLeased) await f.t.finishAllScheduledFunctions(vi.runAllTimers)

    vi.setSystemTime(deadline + delay)
    expect(cancelled.nextAttemptAt).toBeGreaterThan(Date.now())
    const sweepLease = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWorkCursors').withIndex('by_key', q => q.eq('key', 'delayed_checks')).unique())
    expect((sweepLease?.leaseExpiresAt ?? 0) > Date.now()).toBe(sweepLeased)
    expect(await f.t.mutation(cron.reference, cron.args)).toMatchObject({ status: 'scheduled', visited: 1 })
    const reclaimed = (await readWork())!
    expect(reclaimed).toMatchObject({ inFlight: true, generation: cancelled.generation + 1 })
    expect(reclaimed.scheduledFunctionId).not.toBe(cancelled.scheduledFunctionId)
    await f.t.mutation(processDue, { userId: row.userId, workId: cancelled._id, generation: cancelled.generation })
    expect(await readWork()).toEqual(reclaimed)
    expect((await readPin())?.releasedAt).toBeUndefined()

    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await readWork()).toBeNull()
    expect((await readPin())?.releasedAt).toBeDefined()
    expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'system_due_work_late' })
    await expectReflowAfterPinRelease(f)
  }, 30_000)

test.each(pinnedKinds.flatMap(kind => {
  const paths = kind === 'measurement_cold' || kind === 'measurement_delayed' ? [...pinReleasePaths, 'Canvas entitlement revocation' as const] : pinReleasePaths
  return paths.flatMap(path => [true, false].map(responses => [kind, path, responses] as const))
}))(
  'the due sweep releases %s after %s with responses=%s', async (kind, path, responses) => {
    const { f, row, submit } = await startPinnedAssessment[kind]()
    const readRow = () => f.t.run(ctx => ctx.db.get(row._id))
    const pinId = (await readRow())!.workPlanPinId!
    const readPin = () => f.t.run(ctx => ctx.db.get(pinId))
    const pin = (await readPin())!
    const end = row.closeAt < 8_640_000_000_000_000 ? row.closeAt : row.openAt
    expect(pin.releaseDeadline).toBe(end + 24 * 60 * 60_000)
    expect(pin.sourceSnapshotIds).toContain(f.graph.sourceSnapshotId)
    expect(pin.releasedAt).toBeUndefined()
    const sealed = ['source withdrawal', 'sealed grace elapsed', 'feedback published', 'terminal scoring'].includes(path) ? await submit() : undefined
    if (path === 'feedback published') expect(await f.score(sealed!)).toMatchObject({ status: 'scored' })
    if (path === 'terminal assessment') {
      const current = (await readRow())!
      expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
        version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: row._id }, expectedRevision: current.revision,
        reason: 'cancelled', idempotencyKey: 'pin_release_terminal_assessment_12345',
      })).toMatchObject({ status: 'terminal' })
    }
    if (path === 'terminal scoring') {
      const current = (await readRow())!
      await f.t.run(ctx => ctx.db.patch(current.scoringJobId!, { attempts: 1000 }))
      expect(await f.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
        tokenIdentifier: deliveryIdentity.tokenIdentifier, submissionId: sealed!,
      })).toEqual({ kind: 'blocked' })
      expect(await readRow()).toMatchObject({ phase: 'invalid', reasonCode: 'scoring_attempt_limit' })
    }
    policy.responses = responses
    if (path === 'source withdrawal' || path === 'withdrawal before answer') {
      const source = (await f.t.run(ctx => ctx.db.get(f.graph.sourceSnapshotId)))!
      await f.owner.mutation(api.learnV2Sources.markUnavailable, { sourceSnapshotId: source._id, expectedRevision: source.recordRevision!,
        idempotencyKey: 'pin_release_withdraw_source_12345', reason: 'access_lost' })
      await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
    }
    if (path === 'entitlement revocation') await f.t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: deliveryIdentity.tokenIdentifier, enabled: false,
    })
    if (path === 'Canvas entitlement revocation') await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    if (path === 'folder deletion') {
      const learningVoid = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!
      await f.owner.mutation(api.folders.deleteFolder, { id: learningVoid.folderId })
    }
    if (path === 'account deletion') {
      await f.owner.mutation(internal.accountDeletion.deleteCurrentUser, {})
      const leased = await f.t.run(async ctx => {
        const work = (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
          q.eq('userId', deliveryIdentity.tokenIdentifier).eq('key', `plan-pin-release:${pinId}`)).unique())!
        const generation = work.generation + 1
        await ctx.db.patch(work._id, { inFlight: true, generation })
        return { userId: work.userId, workId: work._id, generation }
      })
      await f.t.mutation(processDue, leased)
      expect(await f.t.run(ctx => ctx.db.get(leased.workId))).toBeNull()
      expect(await readPin()).toMatchObject({ releasedAt: Date.now() })
      expect(await readRow()).not.toBeNull()
      for (let batch = 0; batch < 120 && await readPin(); batch++) {
        await f.t.mutation(internal.accountDeletion.runDeletionBatch, { userId: deliveryIdentity.tokenIdentifier })
      }
      const cron = learnDueCron()
      await f.t.mutation(cron.reference, cron.args)
      expect(await readPin()).toBeNull()
      expect(await readRow()).toBeNull()
      return
    }
    const record = await readRow()
    const response = sealed ? await f.t.run(ctx => ctx.db.get(sealed)) : null
    if (path === 'unanswered expiry' || path === 'sealed grace elapsed') vi.setSystemTime(pin.releaseDeadline! + 1)
    await runLearnDueCron(f.t)
    if (path === 'folder deletion') {
      expect(await readPin()).toBeNull()
      expect(await readRow()).toBeNull()
      return
    }
    expect((await readPin())?.releasedAt).toBeDefined()
    if (path === 'Canvas entitlement revocation') {
      expect(await readRow()).toMatchObject({ phase: 'cancelled', reasonCode: 'canvas_not_admitted' })
      expect((await readRow())?.todayWindowOutcome?.reasonCode).not.toBe('missed_window')
    }
    if (sealed) {
      expect(await readRow()).toEqual(record)
      expect(await f.t.run(ctx => ctx.db.get(sealed))).toEqual(response)
    }
    if (path === 'entitlement revocation') await f.t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: deliveryIdentity.tokenIdentifier, enabled: true,
    })
    await expectReflowAfterPinRelease(f)
  }, 30_000)

test.each([true, false])('a sealed Canvas answer stays pinned through revocation and scores after restore with responses=%s at the sweep', async responses => {
  const { f, row, submit } = await startCanvasDelayedCheck()
  const submissionId = await submit()
  const sealed = (await f.t.run(ctx => ctx.db.get(row._id)))!
  policy.responses = responses
  await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  await runLearnDueCron(f.t)
  expect((await f.t.run(ctx => ctx.db.get(sealed.workPlanPinId!)))?.releasedAt).toBeUndefined()
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toEqual(sealed)
  policy.responses = true
  await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  expect(await f.score(submissionId)).toMatchObject({ status: 'scored' })
})

test.each([true, false])('Canvas entitlement revocation releases an unanswered application with responses=%s', async responses => {
  const f = await startedCarry()
  const pinId = f.application.workPlanPinId!
  expect(pinId).toBeDefined()
  policy.responses = responses
  await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(pinId))).toMatchObject({ releasedAt: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(f.application._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'canvas_not_admitted' })
  expect(await f.t.run(ctx => getLearnSession(ctx, f.session._id))).toMatchObject({ status: 'cancelled' })
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_after_canvas_revocation_12345' })).toMatchObject({ successorPlanRevisionId: expect.any(String) })
})

const pinRollbackGates = ['delivery', 'enrollment', 'scoring', 'protocol', 'feature', 'pilot'] as const
test.each(pinnedKinds.flatMap(kind => pinRollbackGates.map(gate => [kind, gate] as const)))(
  'the due sweep releases sealed %s at its deadline with %s off', async (kind, gate) => {
  const { f, row, submit } = await startPinnedAssessment[kind]()
  const submissionId = await submit()
  const sealed = (await f.t.run(ctx => ctx.db.get(row._id)))!
  const pin = (await f.t.run(ctx => ctx.db.get(sealed.workPlanPinId!)))!
  vi.setSystemTime(pin.releaseDeadline! + 1)
  if (gate === 'feature') vi.stubEnv('LEARN_V2_ENABLED', 'false')
  else if (gate === 'pilot') Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: false })
  else if (gate === 'protocol') policy.protocol = null
  else policy[gate] = false
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(pin._id))).toMatchObject({ releasedAt: Date.now() })
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toEqual(sealed)
  expect(await f.t.run(ctx => ctx.db.get(submissionId))).toMatchObject({ _id: submissionId, evidenceStatus: 'available' })
  if (gate === 'feature') vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await expectReflowAfterPinRelease(f)
}, 30_000)

test('a sealed native application can score and publish from its released revision after reflow', async () => {
  const { f, row, submit } = await startNativeApplication()
  const submissionId = await submit()
  const pin = (await f.t.run(ctx => ctx.db.get(row.workPlanPinId!)))!
  policy.responses = false
  vi.setSystemTime(pin.releaseDeadline! + 1)
  await runLearnDueCron(f.t)
  await expectReflowAfterPinRelease(f)
  policy.responses = true
  expect(await f.score(submissionId)).toMatchObject({ status: 'scored' })
  expect(await f.read(row._id)).toMatchObject({ status: 'available', feedback: { tier: 'T0' } })
}, 30_000)

test.each(pinnedKinds.filter(kind => kind === 'measurement_cold' || kind === 'measurement_delayed')
  .flatMap(kind => [true, false].flatMap(responses => [false, true].map(deletion => [kind, responses, deletion] as const))))(
  'the due sweep releases unanswered %s with responses=%s and thread deletion=%s', async (kind, responses, deletion) => {
    const { f, row, threadId } = await startPinnedAssessment[kind]()
    const thread = (await f.t.run(ctx => ctx.db.get(threadId!)))!
    policy.responses = responses
    if (deletion) expect(await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: thread._id })).toMatchObject({ status: 'queued' })
    else expect(await f.owner.mutation(api.learnAdaptive.endThread, { threadId: thread._id, expectedRevision: thread.revision,
      idempotencyKey: 'end_pinned_check_thread_12345' })).toMatchObject({ kind: 'ok' })
    await runLearnDueCron(f.t)
    expect(await f.t.run(ctx => ctx.db.get(row.workPlanPinId!))).toMatchObject({ releasedAt: Date.now() })
    expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'cancelled' })
    await expectReflowAfterPinRelease(f)
  }, 30_000)

test.each([false, true])('the due sweep releases an unanswered Canvas application after thread end with responses=%s', async responses => {
  const f = await canvasColdTeaching('canvas')
  const { futureId } = await f.t.run(async ctx => {
    const schedule = await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
    await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined })
    return schedule
  })
  const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    idempotencyKey: 'ended_canvas_application_start_12345',
  })
  if (attached.kind !== 'attached') throw new Error('Expected Canvas application')
  const thread = (await f.t.run(ctx => ctx.db.get(attached.threadId)))!
  expect(await f.owner.mutation(api.learnAdaptive.endThread, { threadId: thread._id, expectedRevision: thread.revision,
    idempotencyKey: 'ended_canvas_application_finish_12345' })).toMatchObject({ kind: 'ok' })
  const before = await canvasContinuationWrites(f)
  policy.responses = responses
  const reflow = () => f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'ended_canvas_application_reflow_12345' })
  expect(await reflow()).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await canvasContinuationWrites(f)).toEqual(before)
  const application = before.opportunities.find(row => row.purpose.kind === 'independent_application')!
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(application._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'thread_ended' })
  expect(await f.t.run(ctx => ctx.db.get(application.workPlanPinId!))).toMatchObject({ releasedAt: Date.now() })
  const advanced = await reflow()
  expect(advanced).toMatchObject({ changedSessionIds: [futureId], successorPlanRevisionId: expect.any(String) })
  expect(advanced.preservedSessionIds).not.toContain(f.graph.studySessionId)
  const successors = await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('studyPlanRevisionId', advanced.successorPlanRevisionId!)).take(8))
  expect(successors).toEqual([expect.objectContaining({ status: 'planned', placementId: 'ordinary-future' })])
}, 30_000)

test.each(['placement', 'plan_root', 'objective', 'parent', 'blueprint', 'origin_digest', 'ambiguous_origin'] as const)(
  'Canvas successor continuation rejects unrelated or broken %s lineage', async failure => {
    const original = await canvasColdTeaching('canvas')
    const f = await reflowCanvasTeaching(original)
    await f.t.run(async ctx => {
      if (failure === 'placement') await patchLearnSession(ctx, f.graph.studySessionId, { placementId: 'unrelated-lesson' })
      if (failure === 'parent') await ctx.db.patch(f.graph.studyPlanRevisionId, { parentRevisionId: undefined })
      if (failure === 'blueprint') await ctx.db.patch(f.graph.studyPlanRevisionId, { blueprintRecordRevision: 2 })
      if (failure === 'origin_digest') await ctx.db.patch(original.contentId, { inputDigest: 'different-original-input' })
      if (failure === 'ambiguous_origin') {
        const { _id: _id, _creationTime: _time, ...source } = (await getLearnSession(ctx, original.graph.studySessionId))!
        await ctx.db.insert('studySessions', source)
      }
      if (failure === 'objective') {
        const { _id: _id, _creationTime: _time, ...objective } = (await ctx.db.get(f.graph.objectiveId))!
        const objectiveId = await ctx.db.insert('learnObjectives', objective)
        await patchLearnSession(ctx, f.graph.studySessionId, { primaryObjectiveId: objectiveId })
        await ctx.db.patch(f.contentId, { objectiveId })
      }
      if (failure === 'plan_root') {
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: deliveryIdentity.tokenIdentifier, learningVoidId: f.graph.learningVoidId,
          revision: 1, createdAt: Date.now() })
        const { _id: _id, _creationTime: _time, ...plan } = (await ctx.db.get(f.graph.studyPlanRevisionId))!
        const planId = await ctx.db.insert('studyPlanRevisions', { ...plan, studyPlanId, parentRevisionId: undefined })
        await ctx.db.patch(studyPlanId, { activeRevisionId: planId })
        await patchLearnSession(ctx, f.graph.studySessionId, { studyPlanRevisionId: planId })
        await ctx.db.patch(f.contentId, { studyPlanRevisionId: planId })
      }
    })
    const before = await canvasContinuationWrites(f)
    const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'canvas_unrelated_successor_12345' }
    expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { ...request, expectedContentRevision: 1 })).toMatchObject({ kind: 'not_admitted' })
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, request)).toMatchObject({ kind: 'not_admitted' })
    expect(await canvasContinuationWrites(f)).toEqual(before)
    expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
  })

test.each(['missing_membership', 'foreign_membership', 'broken_lineage', 'binding', 'source_purge', 'cold_link', 'cold_assignment', 'cold_session'] as const)(
  'carried Canvas application rejects %s without changing its frozen pins', async failure => {
    const f = await canvasColdTeaching('canvas')
    await f.t.run(async ctx => {
      const { futureId } = await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
      await ctx.db.delete(futureId)
      await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined })
    })
    const start = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
      idempotencyKey: 'canvas_carried_denial_start_12345' }
    const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, start)
    if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
    const before = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))!
    const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
    const application = (await f.t.run(ctx => ctx.db.get(session.assessmentOpportunityId!)))!
    const coldPins = (await f.t.run(ctx => ctx.db.get(f.row._id)))!.contextPins
    if (!('contextPins' in f.response)) throw new Error('Expected assessment response')
    const responsePins = f.response.contextPins
    await f.t.run(ctx => seedPreDeferralReflow(ctx, f.graph.studyPlanRevisionId, Date.now()))
    await f.t.run(async ctx => {
      if (failure === 'missing_membership') await ctx.db.delete(application.workPlanPinId!)
      if (failure === 'cold_link') await patchLearnSession(ctx, session._id, { canvasColdCheckId: application._id })
      if (failure === 'cold_assignment') await ctx.db.patch(f.assignment._id, { flow: 'v2_today' })
      if (failure === 'cold_session' && coldPins.kind === 'session') await patchLearnSession(ctx, coldPins.studySessionId, { schedulerVersion: 'ordinary-session.v1' })
      if (failure === 'broken_lineage') await ctx.db.patch(session.studyPlanRevisionId, { recordRevision: 2 })
      if (failure === 'binding' && application.contextPins.kind === 'session') await ctx.db.patch(application._id, {
        contextPins: { ...application.contextPins, contentInputDigest: 'mismatched-application-input' } })
      if (failure === 'foreign_membership') await ctx.db.patch(application.workPlanPinId!, { userId: 'https://auth.example|foreign' })
    })
    if (failure === 'source_purge') await f.owner.mutation(api.learnV2Sources.markUnavailable, { sourceSnapshotId: f.graph.sourceSnapshotId,
      expectedRevision: 1, reason: 'source_deleted', idempotencyKey: 'canvas_carried_source_withdrawal_12345' })
    const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
    expect(canvas?.status ?? 'blocked').toBe('blocked')
    expect(canvas?.responsePrompt).toBeFalsy()
    expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, start)).toMatchObject({ kind: 'not_admitted' })
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId: attached.threadId, activityId: attached.activityId,
      studySessionId: session._id, expectedRevision: before.thread.revision, expectedSessionRevision: before.session.revision,
      response: 'A response with withdrawn authority.', confidence: 3, idempotencyKey: 'canvas_carried_denied_submit_12345' })).toMatchObject({ kind: 'rejected' })
    expect((await f.t.run(ctx => ctx.db.get(f.row._id)))!.contextPins).toEqual(coldPins)
    expect((await f.t.run(ctx => ctx.db.get(f.response._id)))!).toMatchObject({ contextPins: responsePins })
    expect(await f.t.run(ctx => ctx.db.query('learnResponses').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))).toHaveLength(1)
    const hub = await f.owner.query(api.learnV2Journey.listHub, {})
    expect(hub.items).toEqual(expect.arrayContaining([expect.objectContaining({ _id: f.graph.learningVoidId })]))
    const missionDelivery = await f.owner.mutation(api.learnV2Journey.getMissionDelivery, {
      learningVoidId: f.graph.learningVoidId, idempotencyKey: `canvas_carried_denied_mission_${failure}_12345`,
    })
    if (failure === 'missing_membership' || failure === 'foreign_membership') {
      expect(missionDelivery).toMatchObject({ admission: { status: 'denied' }, value: null })
    } else {
      expect(missionDelivery.admission.status).not.toBe('denied')
      expect(missionDelivery.value).not.toBeNull()
      expect(missionDelivery.value?.plan.sessions.map(row => row._id)).not.toContain(session._id)
      const mission = await f.owner.query(api.learnV2Journey.getMission, { learningVoidId: f.graph.learningVoidId })
      expect(mission).not.toBeNull()
      expect(mission?.plan.sessions.map(row => row._id)).not.toContain(session._id)
    }
    const today = await f.owner.query(api.learnV2Today.getToday, {})
    expect(today).not.toMatchObject({ sessionId: session._id })
  })

test.each(['unsealed', 'open_check', 'separation_unknown', 'evidence'] as const)('Canvas successor retains the %s gate', async failure => {
  const f = await reflowCanvasTeaching(await canvasColdTeaching('canvas'))
  if (failure === 'unsealed') await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'test_open', submissionId: undefined, authoritativeAttemptId: undefined }))
  if (failure === 'evidence') await f.t.run(ctx => ctx.db.patch(f.graph.sourceSnapshotId, { effectiveStatus: 'unavailable' }))
  if (failure === 'separation_unknown') {
    const compare = vi.mocked(measurementItemAdapters.compare)
    const original = compare.getMockImplementation()!
    compare.mockImplementation(async input => JSON.stringify(input.content).includes('"kind":"independent_application"')
      ? { decision: 'unknown', coverage: 'unknown' } : original(input))
  }
  if (failure === 'open_check') {
    const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('horizonDays', 7)).unique()))!
    await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId, { scheduledEndAt: delayed.closeAt + 60_000 }))
    vi.setSystemTime(delayed.openAt)
    await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  }
  const before = await canvasContinuationWrites(f)
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'canvas_successor_guard_12345' })).toMatchObject({ kind: 'not_admitted',
    reasonCode: failure === 'unsealed' ? 'not_sealed' : failure === 'open_check' ? 'test_open' : failure === 'evidence' ? 'evidence_unavailable' : 'disclosure_unknown' })
  expect(await canvasContinuationWrites(f)).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
})

test.each([false, true])('Canvas successor origin lookup keeps the ordinary plan bound with overflow=%s', async overflow => {
  const original = await canvasColdTeaching('canvas')
  const f = await reflowCanvasTeaching(original)
  await f.t.run(async ctx => {
    const { _id: _id, _creationTime: _time, ...source } = (await getLearnSession(ctx, original.graph.studySessionId))!
    for (let index = 0; index < 599; index++) await ctx.db.insert('studySessions', { ...source, placementId: `other-placement-${index}` })
  })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, idempotencyKey: 'canvas_successor_bounded_prepare_12345' })).toMatchObject({ kind: 'prepared', assessmentOpportunityId: f.row._id })
  if (overflow) await f.t.run(async ctx => {
    const { _id: _id, _creationTime: _time, ...source } = (await getLearnSession(ctx, original.graph.studySessionId))!
    await ctx.db.insert('studySessions', { ...source, placementId: 'overflow-placement' })
  })
  const before = await canvasContinuationWrites(f)
  const result = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'canvas_successor_overflow_start_12345' })
  expect(result).toMatchObject(overflow ? { kind: 'not_admitted', reasonCode: 'pins_mismatch' } : { kind: 'attached' })
  if (overflow) expect(await canvasContinuationWrites(f)).toEqual(before)
})

test('Canvas continuation preserves the Today treatment and rejects an unsealed check', async () => {
  const f = await canvasColdTeaching('today')
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'today_cannot_canvas_start_12345' }
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)).toMatchObject({ kind: 'not_admitted', reasonCode: 'flow_mismatch' })
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { ...request, entryPoint: 'today' }))
    .toMatchObject({ status: 'in_progress', sessionContentId: f.contentId })
  expect(await f.t.run(ctx => ctx.db.get(f.assignment._id))).toMatchObject({ flow: 'v2_today', exclusionReasons: [] })
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toMatchObject({ operationalEligibility: 'eligible' })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_assignmentId_and_purpose_and_status_and_serverTime', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assignmentId', f.assignment._id).eq('purpose', 'teaching').eq('status', 'granted')).take(2)))
    .toEqual([expect.objectContaining({ provenanceVersion: 'learn-v2.instructional-flow.v2_today.v1' })])
  const canvas = await canvasColdTeaching('canvas', { score: false })
  await canvas.t.run(ctx => ctx.db.patch(canvas.row._id, { phase: 'test_open', submissionId: undefined }))
  expect(await canvas.owner.mutation(learnV2CanvasMeasurementApi.startSession, { ...request, studySessionId: canvas.graph.studySessionId }))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'not_sealed' })
  expect(await canvas.t.run(ctx => getLearnSession(ctx, canvas.graph.studySessionId))).toEqual(canvas.instructionalSession)
})

test('Canvas attach returns pins_mismatch rather than flow_already_bound for Today-started applications', async () => {
  const f = await canvasColdTeaching('today')
  const started = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    entryPoint: 'today', idempotencyKey: 'today_started_app_canvas_attach_start_12345',
  })
  expect(started).toMatchObject({ status: 'in_progress', sessionContentId: f.contentId })
  const session = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
  expect(session.assessmentOpportunityId).toBeDefined()
  expect(session.canvasColdCheckId).toBeUndefined()
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: session._id, expectedSessionRevision: session.revision,
    idempotencyKey: 'today_started_app_canvas_attach_12345',
  })).toMatchObject({ kind: 'not_admitted', reasonCode: 'pins_mismatch', observations: 'no_observations' })
  expect(await f.t.run(ctx => getLearnSession(ctx, session._id))).toEqual(session)
})

test('Canvas continuation rechecks pins, pilot, evidence and idempotency without starting a second application', async () => {
  const f = await canvasColdTeaching('canvas')
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'canvas_cold_continuation_retry_12345' }
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { ...request, expectedContentRevision: 2 }))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'evidence_unavailable' })
  const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  await expect(f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { ...request, expectedContentRevision: 2 })).rejects.toThrow(/different request/)
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { ...request, idempotencyKey: 'canvas_cold_second_continuation_12345' }))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'session_unavailable' })
  const before = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(16))
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', '')
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)).toMatchObject({ kind: 'not_admitted' })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
  await f.t.run(ctx => ctx.db.patch(f.contentId, { inputDigest: 'stale-content-input' }))
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)).toMatchObject({ kind: 'not_admitted' })
  await f.t.run(ctx => ctx.db.patch(f.contentId, { inputDigest: f.instructionalContent!.inputDigest }))
  await f.t.run(ctx => ctx.db.patch(f.graph.sourceSnapshotId, { effectiveStatus: 'unavailable' }))
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, request)).toMatchObject({ kind: 'not_admitted' })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).take(16))).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('contextPins.studySessionId', f.graph.studySessionId)).take(2))).toHaveLength(1)
})

test('Canvas cold permits separate practice while scoring is pending and withholds pass-only teaching', async () => {
  const f = await canvasColdTeaching('canvas', { score: false, pass: true })
  expect(await f.read()).toMatchObject({ status: 'available', feedback: null, lesson: null, practice: null,
    availability: { feedback: 'scoring_pending', practice: { status: 'not_opened' } } })
  const opened = await f.open()
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected pending practice')
  expect(await f.help(opened.practice.responseSlotId, 'worked_example')).toMatchObject({ status: 'authorized' })
  expect(await f.help(opened.practice.responseSlotId, 'hint')).toMatchObject({ status: 'denied', reasonCode: 'unavailable' })
  expect(await f.score(f.response._id)).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })
  expect(await f.read()).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: null,
    practice: { responseSlotId: opened.practice.responseSlotId } })
  expect(await f.help(opened.practice.responseSlotId, 'hint')).toMatchObject({ status: 'denied', reasonCode: 'unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
})

test('Canvas cold rechecks a relevant open sibling before teaching, help replay and practice acceptance', async () => {
  const f = await canvasColdTeaching('canvas')
  const opened = await f.open()
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
  expect(await f.help(opened.practice.responseSlotId, 'hint')).toMatchObject({ status: 'authorized' })
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))).find(row => row.horizonDays === 7)!
  await f.t.run(ctx => patchLearnSession(ctx, f.graph.studySessionId, { scheduledEndAt: delayed.closeAt + 60_000 }))
  vi.setSystemTime(delayed.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  expect(await f.read()).toMatchObject({ status: 'unavailable', reasonCode: 'test_open' })
  expect(await f.open()).toMatchObject({ status: 'unavailable', reasonCode: 'test_open' })
  expect(await f.help(opened.practice.responseSlotId, 'hint')).toMatchObject({ status: 'denied', reasonCode: 'test_open' })
  expect(await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { studySessionId: f.graph.studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'canvas_cold_locked_continuation_12345' }))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'test_open' })
  expect(await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId))).toMatchObject({ status: 'ready', revision: 2 })
  expect(await f.owner.mutation(api.learnV2Responses.acceptResponse, { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: 'canvas_cold_locked_practice_12345', response: { target: { responseSlotId: opened.practice.responseSlotId },
      expectedRevision: opened.practice.revision, payload: { kind: 'text', text: 'A separate practice response.' } } })).toMatchObject({ kind: 'rejected' })
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
  vi.setSystemTime(delayed.closeAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  expect(await f.read()).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' } })
})

test.each(['feedback', 'lesson', 'practice', 'hint', 'worked_example'] as const)('Canvas cold %s requires complete exact-check separation', async kind => {
  const f = await canvasColdTeaching('canvas', { score: kind !== 'feedback' && kind !== 'lesson' })
  const opened = kind === 'hint' || kind === 'worked_example' ? await f.open() : null
  const compare = vi.mocked(measurementItemAdapters.compare)
  const original = compare.getMockImplementation()!
  compare.mockImplementation(async input => deliveryKind(input.content) === kind
    ? { decision: 'unknown', coverage: 'unknown' } : original(input))
  if (kind === 'feedback' || kind === 'lesson') {
    expect(await f.score(f.response._id)).toMatchObject({ status: 'scored' })
    expect(await f.read()).toMatchObject({ status: 'available', feedback: null, lesson: null })
  } else if (kind === 'practice') {
    expect(await f.open()).toMatchObject({ status: 'available', practice: null,
      availability: { practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' } } })
  } else {
    if (opened?.status !== 'available' || !opened.practice) throw new Error('Expected practice')
    expect(await f.help(opened.practice.responseSlotId, kind)).toMatchObject({ status: 'denied', reasonCode: 'disclosure_unknown' })
  }
})

test('closing an unplayable Today check removes its post-seal teaching lock', async () => {
  const f = await canvasColdTeaching()
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))).find(row => row.horizonDays === 7)!
  vi.setSystemTime(delayed.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  const ready = (await f.t.run(ctx => ctx.db.get(delayed._id)))!
  if (ready.contextPins.kind !== 'session' || !ready.contextPins.canvas) throw new Error('Expected delayed Canvas check')
  expect(await f.read()).toMatchObject({ status: 'unavailable', reasonCode: 'test_open' })
  const threadId = ready.contextPins.canvas.threadId
  await f.t.run(ctx => ctx.db.delete(threadId))
  await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
    idempotencyKey: 'unplayable_today_check_delivery_12345' })
  expect(await f.t.run(ctx => ctx.db.get(ready._id))).toMatchObject({ phase: 'cancelled' })
  expect(await f.read()).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, lesson: { tier: 'T0' } })
  expect(await f.open()).toMatchObject({ status: 'available', practice: { revision: 1 } })
})

test.each(['today', 'canvas'] as const)('a sealed cancelled %s check retains separate practice without releasing score-driven teaching', async entryPoint => {
  const f = await canvasColdTeaching(entryPoint)
  const opened = await f.open()
  if (opened.status !== 'available' || !opened.practice) throw new Error('Expected practice')
  const slotId = opened.practice.responseSlotId
  const savedHelp = await f.help(slotId, 'worked_example')
  const sealed = (await f.t.run(ctx => ctx.db.get(f.row._id)))!
  const assignment = f.assignment
  if (assignment.status !== 'admitted') throw new Error('Expected assignment')
  await f.owner.run(ctx => closeUnplayableLearnCheck(ctx, assignment, sealed, 'canvas_not_admitted'))
  expect(await f.t.run(ctx => ctx.db.get(f.row._id))).toEqual(sealed)
  await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'cancelled' }))
  expect(await f.read()).toMatchObject({ status: 'available', feedback: null, lesson: null, practice: { responseSlotId: slotId },
    availability: { feedback: 'unavailable', practice: { status: 'available' } } })
  expect(await f.help(slotId, 'worked_example')).toEqual(savedHelp)
  expect(await f.help(slotId, 'hint')).toMatchObject({ status: 'denied', reasonCode: 'unavailable' })
  expect(await f.owner.query(api.learnV2Assessments.getAssessmentState, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: f.row._id })).toMatchObject({ status: 'unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(f.response._id))).toEqual(f.response)
})

test('dedicated sealing, expiry and due-work closure preserve their exact revision', async () => {
  const f = await ordinary()
  expect(await f.score(f.receipt.submissionId)).toMatchObject({ status: 'scored' })
  const row = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.horizonDays === 7)!
  vi.setSystemTime(row.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  const ready = (await f.t.run(ctx => ctx.db.get(row._id)))!
  if (ready.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  const opened = await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: ready.contextPins.studySessionId,
    expectedSessionRevision: ready.contextPins.sessionRevision, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'post_seal_dedicated_start_12345' })
  if (opened.status !== 'assessment' || opened.deliveryGrant?.status !== 'granted') throw new Error('Expected check grant')
  const receipt = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'post_seal_dedicated_seal_12345', response: {
      target: { assessmentOpportunityId: row._id }, expectedRevision: opened.deliveryGrant.revision, payload: { kind: 'numeric', value: 0, unit: 'members' } } } })
  if (receipt.kind !== 'accepted') throw new Error('Expected dedicated acceptance')
  const response = (await f.t.run(ctx => ctx.db.get(receipt.submissionId)))!
  if (response.scopeKind !== 'v2' || response.contextPins.kind !== 'session') throw new Error('Expected session pins')
  expect(await f.t.run(ctx => getLearnSession(ctx, ready.contextPins.kind === 'session' ? ready.contextPins.studySessionId : f.graph.studySessionId)))
    .toMatchObject({ status: 'completed', revision: response.contextPins.sessionRevision })
  expect(await f.open(row._id)).toMatchObject({ status: 'available', practice: { revision: 1 } })
  expect(await f.score(receipt.submissionId)).toMatchObject({ status: 'scored' })
  vi.setSystemTime(row.closeAt + 1)
  await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId, idempotencyKey: 'post_seal_dedicated_expiry_12345' })
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  expect(await f.read(row._id)).toMatchObject({ status: 'available', feedback: { tier: 'T0' }, practice: { revision: 1 } })
  expect(await f.t.run(ctx => getLearnSession(ctx, response.contextPins.kind === 'session' ? response.contextPins.studySessionId : f.graph.studySessionId)))
    .toMatchObject({ status: 'completed', revision: response.contextPins.sessionRevision })
  expect(await f.t.run(ctx => ctx.db.get(receipt.submissionId))).toEqual(response)
})

test('expiry and due-work closure never admit an unsubmitted dedicated check or bump its revision', async () => {
  const f = await fixture()
  await cold(f)
  const row = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(8))).find(row => row.horizonDays === 7)!
  vi.setSystemTime(row.openAt)
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  const ready = (await f.t.run(ctx => ctx.db.get(row._id)))!
  if (ready.contextPins.kind !== 'session') throw new Error('Expected dedicated session')
  const pins = ready.contextPins
  vi.setSystemTime(row.closeAt + 1)
  expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: pins.studySessionId,
    expectedSessionRevision: pins.sessionRevision, idempotencyKey: 'unsubmitted_check_expiry_12345' }))
    .toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  await f.t.mutation(materializeDue, { userId: deliveryIdentity.tokenIdentifier, through: Date.now() })
  expect(await f.t.run(ctx => getLearnSession(ctx, pins.studySessionId))).toMatchObject({ status: 'cancelled', revision: pins.sessionRevision })
  expect((await f.t.run(ctx => ctx.db.get(row._id)))!.contextPins).toEqual(pins)
  expect(await f.read(row._id)).toMatchObject({ status: 'unavailable' })
  expect(await f.open(row._id)).toMatchObject({ status: 'unavailable' })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').take(2))).toEqual([])
})

test.each(['hub', 'mission', 'reflow'] as const)('%s skips a carried row that loses its application binding', async surface => {
  const f = await canvasColdTeaching('canvas')
  const { futureId } = await f.t.run(async ctx => {
    const plan = await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
    await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined })
    return plan
  })
  const studySessionId = f.graph.studySessionId
  const learningVoidId = f.graph.learningVoidId
  const attached = await f.owner.mutation(learnV2CanvasMeasurementApi.startSession, { studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'start_before_invalid_carry_12345' })
  if (attached.kind !== 'attached') throw new Error('Expected Canvas continuation')
  const planId = await f.t.run(ctx => seedPreDeferralReflow(ctx, f.graph.studyPlanRevisionId, Date.now(), [futureId]))
  const before = await boundaryMission(f)
  expect(before.plan.sessions.map(row => row._id)).toContain(studySessionId)
  const [upcoming] = before.plan.sessions.filter(row => row._id !== studySessionId)
  if (upcoming?.status !== 'planned') throw new Error('Expected a planned sibling session')
  const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
  if (!canvas) throw new Error('Expected carried Canvas')
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    studySessionId, threadId: attached.threadId, activityId: attached.activityId, expectedRevision: canvas.thread.revision,
    expectedSessionRevision: canvas.session.revision, response: 'My carried application answer.', confidence: 3,
    idempotencyKey: 'seal_before_invalid_carry_12345',
  })).toMatchObject({ kind: 'accepted' })
  const applicationId = await f.t.run(async ctx => {
    const carried = (await getLearnSession(ctx, studySessionId))!
    const opportunity = (await ctx.db.get(carried.assessmentOpportunityId!))!
    if (opportunity.contextPins.kind !== 'session') throw new Error('Expected application session pins')
    await ctx.db.patch(opportunity._id, { contextPins: { ...opportunity.contextPins, contentInputDigest: 'invalid-carried-binding' } })
    return opportunity._id
  })
  const readCarriedState = () => f.t.run(async ctx => ({
    session: await getLearnSession(ctx, studySessionId),
    application: await ctx.db.get(applicationId),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('learningVoidId', learningVoidId)).take(32),
  }))
  const carriedState = await readCarriedState()
  expect(carriedState.facts.length).toBeLessThan(32)

  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'empty', nextScheduledAt: upcoming.scheduledStartAt })
  expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId, studySessionId })).toBeNull()
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId })).toMatchObject({
    blocks: [], claims: [], supports: [], delivered: { status: 'unavailable' }, work: { result: null },
  })
  if (surface === 'hub') {
    expect(await f.owner.query(api.learnV2Journey.listHub, {})).toMatchObject({ items: [
      { _id: learningVoidId, nextAction: 'study_session', nextScheduledAt: upcoming.scheduledStartAt },
    ] })
  } else if (surface === 'mission') {
    const siblings = await f.t.run(async ctx => {
      const ids = []
      for (let index = 1; index < 32; index++) ids.push(await ctx.db.insert('studySessions', {
        userId: deliveryIdentity.tokenIdentifier, studyPlanRevisionId: planId, primaryObjectiveId: f.graph.objectiveId,
        status: 'completed', revision: 1, scheduledStartAt: Date.now(),
      }))
      return [...ids, upcoming._id]
    })
    const after = await boundaryMission(f)
    expect(after.plan).toMatchObject({ accepted: { _id: planId }, fixedChecks: before.plan.fixedChecks })
    expect(after.plan.sessions.map(row => row._id)).toEqual(siblings)
  } else {
    const next = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: planId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_after_invalid_carry_12345' })
    expect(next).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
    expect(await boundaryMission(f)).toMatchObject({ plan: {
      accepted: { _id: planId }, sessions: [expect.objectContaining({ _id: upcoming._id, status: 'planned' })],
    } })
  }
  expect(await readCarriedState()).toEqual(carriedState)
})

async function startedCarry() {
  const f = await canvasColdTeaching('canvas')
  const { futureId } = await f.t.run(async ctx => {
    const plan = await seedFixedCheckPlan(ctx, deliveryIdentity.tokenIdentifier, f.graph, Date.now())
    await patchLearnSession(ctx, f.graph.studySessionId, { status: 'ready', missedAt: undefined })
    return plan
  })
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    idempotencyKey: 'started_carry_boundary_12345' }
  const applicationCanvas = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, request)
  if (applicationCanvas.kind !== 'attached') throw new Error('Expected a Canvas application')
  const planId = await f.t.run(ctx => seedPreDeferralReflow(ctx, f.graph.studyPlanRevisionId, Date.now(), [futureId]))
  const planned = (await f.t.run(ctx => ctx.db.query('studySessions')
    .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', deliveryIdentity.tokenIdentifier).eq('studyPlanRevisionId', planId)).take(3))).find(row => row.status === 'planned')!
  const session = (await f.t.run(ctx => getLearnSession(ctx, request.studySessionId)))!
  const application = (await f.t.run(ctx => ctx.db.get(session.assessmentOpportunityId!)))!
  return { ...f, session, application, applicationCanvas, planned, planId }
}

async function restoreCapturedDevCanvasCarry(beforeFirstCarry = false) {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'canvas.dev-carry')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  stubScoringRuntime()
  await configureFixtureScorer(true)
  await configureCanvasPilotFixture()
  const studyPlanId = state.studyPlanId as Id<'studyPlans'>
  const successorId = state.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const studySessionId = state.studySessionId as Id<'studySessions'>
  const studyPlanRevisionId = beforeFirstCarry ? await t.run(async ctx => {
    const session = (await ctx.db.get(studySessionId))!
    const source = (await ctx.db.get(session.studyPlanRevisionId))!
    const future = (await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', source.userId).eq('studyPlanRevisionId', successorId)).unique())!
    await ctx.db.patch(source._id, { status: 'accepted', recordRevision: source.recordRevision! - 1 })
    await ctx.db.patch(studyPlanId, { activeRevisionId: source._id })
    await ctx.db.patch(studySessionId, { carriedPlanRevisionId: undefined })
    await ctx.db.patch(future._id, { studyPlanRevisionId: source._id, auditReasonCode: undefined })
    await ctx.db.delete(successorId)
    return source._id
  }) : successorId
  const threadId = state.threadId as Id<'learningThreads'>
  const activityId = state.activityId as Id<'learningThreadActivities'>
  const read = () => owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })
  const answer = async () => {
    const canvas = await read()
    expect(canvas).toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
    return await owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { studySessionId, threadId, activityId,
      expectedRevision: canvas!.thread.revision, expectedSessionRevision: canvas!.session.revision,
      response: 'A supported Canvas response.', confidence: 3, idempotencyKey: 'captured_legacy_carry_answer_12345' })
  }
  return { t, owner, studyPlanId, studyPlanRevisionId, studySessionId, read, answer }
}

function legacyCarrySnapshot(...preservedSessionIds: Id<'studySessions'>[]) {
  return JSON.stringify({ version: 'learn-v2.session-reflow.v1', preservedSessionIds, replacedSessionIds: [], replacements: [] })
}

async function readCapturedCarryPin(f: Awaited<ReturnType<typeof restoreCapturedDevCanvasCarry>>) {
  return await f.t.run(async ctx => {
    const session = (await ctx.db.get(f.studySessionId))!
    const row = (await ctx.db.get(session.assessmentOpportunityId!))!
    const pin = row.workPlanPinId ? await ctx.db.get(row.workPlanPinId) : null
    const work = pin && await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
      q.eq('userId', pin.userId).eq('key', `plan-pin-release:${pin._id}`)).unique()
    return { session, row, pin, work }
  })
}

test.each([true, false])('reflow protects a live Canvas application before its first carry with responses enabled=%s', async responses => {
  const f = await restoreCapturedDevCanvasCarry(true)
  const prompt = await f.read()
  expect(prompt).toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
  const snapshot = () => f.t.run(async ctx => ({ root: await ctx.db.get(f.studyPlanId), plan: await ctx.db.get(f.studyPlanRevisionId),
    session: await ctx.db.get(f.studySessionId) }))
  const before = await snapshot()
  expect(before.plan).toMatchObject({ status: 'accepted', revision: 1 })
  expect(before.session?.carriedPlanRevisionId).toBeUndefined()
  expect((await readCapturedCarryPin(f)).pin).toBeNull()

  policy.responses = responses
  const result = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'before_first_canvas_carry_reflow' })
  expect(result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const after = await snapshot()
  expect(after.root).toMatchObject({ activeRevisionId: f.studyPlanRevisionId, legacyCarriesConverted: true })
  expect([after.plan, after.session]).toEqual([before.plan, before.session])
  expect((await readCapturedCarryPin(f)).pin).toMatchObject({ studyPlanRevisionId: f.studyPlanRevisionId, studySessionId: f.studySessionId })
  policy.responses = true
  expect(await f.read()).toEqual(prompt)
  expect(await f.answer()).toMatchObject({ kind: 'accepted' })
}, 30_000)

test('reflow pins a verified legacy Canvas application on an ancestor without a saved destination', async () => {
  const f = await restoreCapturedDevCanvasCarry()
  const origin = await f.t.run(async ctx => {
    const session = (await ctx.db.get(f.studySessionId))!
    await ctx.db.patch(session._id, { carriedPlanRevisionId: undefined })
    return session.studyPlanRevisionId
  })
  policy.responses = false
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'legacy_canvas_ancestor_without_destination' }))
    .toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await f.t.run(ctx => ctx.db.get(f.studyPlanId))).toMatchObject({ activeRevisionId: f.studyPlanRevisionId })
  expect((await readCapturedCarryPin(f)).pin).toMatchObject({ studyPlanRevisionId: origin, studySessionId: f.studySessionId })
  policy.responses = true
  expect(await f.answer()).toMatchObject({ kind: 'accepted' })
}, 30_000)

test.each([true, false])('ended pre-upgrade Canvas work does not reserve time in reflow with responses=%s', async responses => {
  const f = await restoreCapturedDevCanvasCarry(true)
  const canvas = (await f.read())!
  expect(canvas).toMatchObject({ status: 'started' })
  const { row, session } = await readCapturedCarryPin(f)
  expect(row.workPlanPinId).toBeUndefined()
  policy.responses = responses
  expect(await f.owner.mutation(api.learnAdaptive.endThread, { threadId: canvas.thread.id, expectedRevision: canvas.thread.revision,
    idempotencyKey: 'end_captured_legacy_canvas' })).toMatchObject({ kind: 'ok' })
  const future = await f.t.run(async ctx => {
    const sessions = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', session.userId).eq('studyPlanRevisionId', f.studyPlanRevisionId)).take(8)
    const replacement = sessions.find(value => value.placementId === 'ordinary-future')!
    const scheduledStartAt = Date.now() + 60_000
    await ctx.db.patch(replacement._id, { scheduledStartAt, scheduledEndAt: scheduledStartAt + 30 * 60_000 })
    return { id: replacement._id, scheduledStartAt }
  })
  const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_ended_legacy_canvas' })
  expect(reflow).toMatchObject({ successorPlanRevisionId: expect.any(String), changedSessionIds: [future.id] })
  expect(reflow.preservedSessionIds).not.toContain(f.studySessionId)
  const replacements = await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
    q.eq('userId', session.userId).eq('studyPlanRevisionId', reflow.successorPlanRevisionId!)).take(4))
  expect(replacements).toEqual([expect.objectContaining({ placementId: 'ordinary-future', scheduledStartAt: future.scheduledStartAt })])
  expect(await f.t.run(ctx => ctx.db.get(f.studySessionId))).toEqual(session)
}, 30_000)

const legacyApplicationSurfaces = {
  calibration: [],
  independent_application: ['today', 'canvas'],
  retained_transfer: ['today'],
  measurement_cold: [],
  measurement_delayed: [],
} as const satisfies Record<AssessmentKind, readonly ('today' | 'canvas')[]>

async function restoreNativeLegacyApplication(purpose: 'independent_application' | 'retained_transfer', ancestor: boolean) {
  const application = purpose === 'independent_application' ? await startNativeApplication() : await startRetainedTransfer(true)
  const { f, submit } = application
  const studySessionId = 'retained' in application ? application.retained.studySessionId : application.studySessionId
  const studyPlanRevisionId = await f.t.run(async ctx => {
    const session = (await ctx.db.get(studySessionId))!
    const row = (await ctx.db.get(session.assessmentOpportunityId!))!
    await ctx.db.patch(row._id, { workPlanPinId: undefined })
    if (row.workPlanPinId) await ctx.db.delete(row.workPlanPinId)
    let head = session.studyPlanRevisionId
    if (ancestor) {
      head = await seedPreDeferralReflow(ctx, head, Date.now())
      await ctx.db.patch(head, { resultSnapshot: legacyCarrySnapshot(session._id) })
      await ctx.db.insert('studySessions', { ...postSealApplicationFields(session), studyPlanRevisionId: head,
        assessmentOpportunityId: undefined, assessmentPurpose: undefined, workPlanPinId: undefined,
        startedSessionContentId: undefined, startedSessionContentRevision: undefined, auditReasonCode: 'preserved_during_reflow' })
    }
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', session.userId)).unique())!
    await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: undefined })
    await ctx.db.patch(f.graph.studyPlanId, { hasWorkPlanPins: undefined, reflowAuthority: undefined })
    await ctx.db.patch(f.graph.learningVoidId, { hasWorkPlanPins: undefined })
    return head
  })
  return { t: f.t, owner: f.owner, studyPlanId: f.graph.studyPlanId, studyPlanRevisionId, studySessionId, answer: submit }
}

const legacyApplicationMatrix = assessmentValidators.purpose.members.flatMap(member => {
  const purpose = member.fields.kind.value
  return legacyApplicationSurfaces[purpose].flatMap(surface => [false, true].map(ancestor => ({ purpose, surface, ancestor })))
})

test.each([true, false])('an unpinned native Today application captured on dev still accepts after reflow with responses=%s', async responses => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'native.dev-application')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await configureFixtureScorer(false)
  const studyPlanRevisionId = state.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const assessmentOpportunityId = state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const row = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  expect(row).toMatchObject({ purpose: { kind: 'independent_application' }, phase: 'test_open', deliveryGrantId: expect.any(String) })
  expect(row.workPlanPinId).toBeUndefined()
  policy.responses = responses
  const reflow = await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_captured_native_application' })
  policy.responses = true
  const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'answer_captured_native_application', response: {
      target: { assessmentOpportunityId }, expectedRevision: row.revision,
      payload: { kind: 'text', text: 'A supported native application.' }, confidence: 3 } } })
  expect(accepted.kind, accepted.kind === 'rejected' ? accepted.reasonCode : undefined).toBe('accepted')
  expect(reflow).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await t.run(ctx => ctx.db.get(assessmentOpportunityId))).toMatchObject({ workPlanPinId: expect.any(String) })
}, 30_000)

test('the native candidate and Today hand off the original binding after a captured dev reflow', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'native.dev-reflow')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await configureFixtureScorer(false)
  const studySessionId = state.studySessionId as Id<'studySessions'>
  const assessmentOpportunityId = state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const learningVoidId = state.learningVoidId as Id<'learningVoids'>
  const studyPlanRevisionId = state.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const original = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  const pins = original.contextPins
  if (pins.kind !== 'session') throw new Error('Expected the original assessment binding')
  expect(await t.run(ctx => ctx.db.get(pins.studyPlanRevisionId)))
    .toMatchObject({ status: 'superseded', recordRevision: pins.planRecordRevision + 1 })
  expect(await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'convert_reflowed_native_application' }))
    .toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const candidate = (await owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId, studySessionId }))!
  expect(candidate).toMatchObject({ studySessionId, plan: { recordRevision: pins.planRecordRevision } })
  for (const { name, responses, scoring } of scoringRolloutStates) {
    Object.assign(policy, { responses, scoring })
    expect(await owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId, studySessionId }), name).toEqual(candidate)
  }
  expect(await owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'ready', sessionId: studySessionId, plan: candidate.plan })
  await owner.action(api.learnV2Mastery.submitMasteryAttempt, {
    studySessionId, expectedSessionRevision: candidate.sessionRevision, expectedContentRevision: candidate.content!.revision,
    expectedPlanRecordRevision: candidate.plan.recordRevision, expectedBlueprintRecordRevision: candidate.blueprint.recordRevision,
    response: 'A supported application from the historical handoff.', confidence: 3, idempotencyKey: 'submit_historical_application_handoff',
  })
  expect(await t.run(ctx => ctx.db.get(assessmentOpportunityId)))
    .toMatchObject({ submissionId: expect.any(String), contextPins: original.contextPins })
}, 30_000)

test.each([true, false])('reflow protects a prepared cold Canvas captured on dev with responses=%s', async responses => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'canvas.dev-prepared')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  stubScoringRuntime()
  await configureFixtureScorer(true)
  await configureCanvasPilotFixture()
  const threadId = state.threadId as Id<'learningThreads'>
  const assessmentOpportunityId = state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const studyPlanRevisionId = state.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const row = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  const pins = row.contextPins
  if (pins.kind !== 'session' || !pins.canvas) throw new Error('Expected a prepared Canvas binding')
  expect(row.phase).toBe('ready')
  expect(row.deliveryGrantId).toBeUndefined()
  expect(row.workPlanPinId).toBeUndefined()
  policy.responses = responses
  expect(await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'protect_preupgrade_prepared_cold_check' }))
    .toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const pinned = (await t.run(ctx => ctx.db.get(row._id)))!
  expect(pinned).toEqual({ ...row, workPlanPinId: expect.any(String) })
  expect(await t.run(ctx => ctx.db.get(pinned.workPlanPinId!))).toMatchObject({ threadId, studyPlanRevisionId, fixed: true,
    studySessionId: pins.studySessionId, assessmentOpportunityId: row._id })
  policy.responses = true
  expect(await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: pins.studySessionId,
    expectedSessionRevision: pins.sessionRevision, idempotencyKey: 'attach_converted_prepared_cold_check' })).toMatchObject({ kind: 'attached', threadId })
  expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })).toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
}, 30_000)

test.each(['addressed', 'bulk'] as const)('prepared cold Canvas expiry is a system loss through %s expiry', async route => {
  for (const responses of [false, true]) {
    policy.responses = true
    const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
    const owner = t.withIdentity(deliveryIdentity)
    const capture = await restoreDevState(t.run, 'canvas.dev-prepared')
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    stubScoringRuntime()
    await configureFixtureScorer(true)
    await configureCanvasPilotFixture()
    const row = (await t.run(ctx => ctx.db.get(capture.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>)))!
    if (row.contextPins.kind !== 'session') throw new Error('Expected a session binding')
    const { studySessionId, sessionRevision, studyPlanRevisionId } = row.contextPins
    expect(row.phase).toBe('ready')
    expect(row.workPlanPinId).toBeUndefined()
    expect(row.deliveryGrantId).toBeUndefined()
    if (responses) expect(await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'convert_prepared_check_before_expiry' })).toMatchObject({ reasonCode: 'live_measurement_work' })
    policy.responses = responses
    vi.setSystemTime(row.closeAt + 1)
    if (route === 'addressed') expect(await owner.mutation(api.learnV2Plans.markStudySessionMissed, {
      studySessionId, expectedSessionRevision: sessionRevision, idempotencyKey: 'expire_prepared_cold_check',
    })).toMatchObject({ status: 'unavailable' })
    else {
      const result = await owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
        learningVoidId: row.learningVoidId, idempotencyKey: 'expire_prepared_cold_check_in_bulk',
      })
      expect(result).toHaveProperty('missedSessionIds')
      expect(result.missedSessionIds).not.toContain(studySessionId)
    }
    expect(await t.run(ctx => getLearnSession(ctx, studySessionId))).toMatchObject({ status: 'cancelled', auditReasonCode: 'missing_cold' })
    expect(await t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'missing_cold' })
  }
}, 30_000)

test.each(['due sweep', 'bulk expiry'] as const)('unconverted granted Today work closes during rollback through %s', async route => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'today.dev-delayed')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const row = (await t.run(ctx => ctx.db.get(state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>)))!
  const studySessionId = state.studySessionId as Id<'studySessions'>
  expect(row).toMatchObject({ phase: 'test_open', deliveryGrantId: expect.any(String) })
  expect(row.workPlanPinId).toBeUndefined()
  expect(row.todayAdmission).toBeUndefined()
  Object.assign(policy, { responses: false, scoring: false, enrollment: false, delivery: false })
  vi.setSystemTime(row.closeAt)
  if (route === 'due sweep') {
    await runLearnDueCron(t)
    vi.setSystemTime(row.closeAt + 60_000)
    await runLearnDueCron(t)
  }
  else expect(await owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
    learningVoidId: row.learningVoidId, idempotencyKey: 'bulk_expire_unconverted_native_today',
  })).toMatchObject({ missedSessionIds: [] })
  expect(await t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase: 'abandoned', todayAdmission: 'closed',
    todayWindowOutcome: { closedAt: row.closeAt, reasonCode: 'system_today_authority_lost_v1' } })
  expect(await t.run(ctx => getLearnSession(ctx, studySessionId))).toMatchObject({ status: 'cancelled' })
}, 30_000)

test('archiving an unconverted prepared Canvas Void denies resume during rollback', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'canvas.dev-prepared')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await configureFixtureScorer(true)
  await configureCanvasPilotFixture()
  const threadId = state.threadId as Id<'learningThreads'>
  const thread = (await t.run(ctx => ctx.db.get(threadId)))!
  const paused = await owner.mutation(api.learnAdaptive.leaveThread, { threadId, expectedRevision: thread.revision,
    idempotencyKey: 'leave_unconverted_canvas_check' })
  if (paused.kind !== 'ok') throw new Error('Expected a paused Canvas thread')
  const snapshot = (await t.run(ctx => ctx.db.get(threadId)))!
  const learningVoid = (await t.run(ctx => ctx.db.get(snapshot.learningVoidId!)))!
  expect(await owner.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: learningVoid._id,
    expectedRevision: learningVoid.revision, status: 'archived', idempotencyKey: 'archive_unconverted_canvas_scope' })).toMatchObject({ status: 'archived' })
  for (const { name, responses, scoring } of scoringRolloutStates) {
    Object.assign(policy, { responses, scoring })
    expect(await owner.mutation(api.learnAdaptive.resumeThread, { threadId, expectedRevision: paused.revision,
      idempotencyKey: `resume_unconverted_archived_${name.replaceAll(' ', '_')}` }), name).toMatchObject({ kind: 'blocked', code: 'lifecycle_unavailable' })
    expect(await t.run(ctx => ctx.db.get(threadId)), name).toEqual(snapshot)
  }
}, 30_000)

const storedWorkCases = [
  { name: 'prepared', capture: 'canvas.dev-prepared', phase: 'prepared', authority: 'legacy' },
  { name: 'granted', capture: 'canvas.dev-cold', phase: 'started', authority: 'legacy' },
  { name: 'paused', capture: 'canvas.dev-cold', phase: 'paused', authority: 'legacy' },
  { name: 'sealed', capture: 'canvas.dev-cold', phase: 'sealed', authority: 'sealed_record' },
  { name: 'scored', capture: 'canvas.dev-cold', phase: 'scored', authority: 'sealed_record' },
  { name: 'converted', capture: 'canvas.dev-prepared', phase: 'prepared', authority: 'pin' },
  { name: 'released', capture: 'canvas.dev-cold', phase: 'sealed', authority: 'released_pin' },
  { name: 'unconverted Today', capture: 'today.dev-delayed', phase: 'started', authority: 'legacy' },
] as const satisfies ReadonlyArray<{ name: string, capture: string, phase: StoredMeasurementWork['phase'], authority: StoredMeasurementWork['authority'] }>

test.each(storedWorkCases)('stored $name authority and read models survive on, off and restored states', async ({ name, capture, phase, authority }) => {
  const restore = (responses: boolean) => Object.assign(policy, { responses, enrollment: responses, delivery: responses, scoring: responses })
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, capture)
  const userId = deliveryIdentity.tokenIdentifier
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  stubScoringRuntime()
  await configureFixtureScorer(capture !== 'today.dev-delayed')
  if (capture !== 'today.dev-delayed') await configureCanvasPilotFixture()
  const assessmentOpportunityId = state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const original = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  if (original.contextPins.kind !== 'session') throw new Error('Expected captured session authority')
  const { studySessionId, studyPlanRevisionId, canvas } = original.contextPins
  const reflow = { studyPlanRevisionId, expectedPlanRecordRevision: 1, idempotencyKey: 'authority_matrix_reflow' }
  if (name === 'converted' || name === 'released') {
    expect(await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, reflow)).toMatchObject({ reasonCode: 'live_measurement_work' })
  }
  const readCanvas = canvas && (() => owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: canvas.threadId }))
  const initial = readCanvas && await readCanvas()
  const stage = initial && canvas && { threadId: canvas.threadId, activityId: initial.activity.id, studySessionId, assessmentOpportunityId,
    expectedRevision: initial.thread.revision, expectedSessionRevision: initial.session.revision, response: 'A supported authority matrix answer.',
    confidence: 3, idempotencyKey: 'authority_matrix_canvas_answer' }
  if (phase === 'paused' && canvas && initial) {
    expect(await owner.mutation(api.learnAdaptive.leaveThread, { threadId: canvas.threadId, expectedRevision: initial.thread.revision,
      idempotencyKey: 'authority_matrix_pause' })).toMatchObject({ kind: 'ok' })
  }
  let submissionId: Id<'learnResponses'> | undefined
  if (phase === 'sealed' || phase === 'scored') {
    if (!stage) throw new Error('Expected captured Canvas response binding')
    const sealed = await owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage)
    if (sealed.kind !== 'accepted') throw new Error('Expected the authority matrix answer to be saved')
    submissionId = sealed.submissionId
  }
  const score = submissionId && { version: LEARN_V2_PUBLIC_API_VERSION, submissionId, idempotencyKey: 'authority_matrix_score_replay' }
  let scored: Awaited<ReturnType<typeof owner.action<typeof api.learnV2Mastery.scoreMasterySubmission>>> | undefined
  if (phase === 'scored' && score) {
    if (original.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement scoring pins')
    const { scoringSpecId } = original.assessmentPins.itemPins
    const spec = await t.run(ctx => ctx.db.get(scoringSpecId))
    if (spec?.evidenceStatus !== 'available' || spec.payload.kind !== 'bounded_rubric') throw new Error('Expected a scoring rubric')
    const criteria = spec.payload.criteria.map(({ key }) => ({ key, awarded: true }))
    const reply = new Response(JSON.stringify({ id: 'synthetic-execution', model: 'synthetic/model', choices: [{ index: 0, finish_reason: 'stop',
      message: { role: 'assistant', content: JSON.stringify({ criterionResults: criteria, misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply))
    scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, score)
    expect(scored).toMatchObject({ status: 'scored' })
  }
  if (name === 'released') {
    const pin = await t.run(async ctx => ctx.db.get((await ctx.db.get(assessmentOpportunityId))!.workPlanPinId!))
    if (!pin?.releaseDeadline) throw new Error('Expected a measured release deadline')
    vi.setSystemTime(pin.releaseDeadline)
    await runLearnDueCron(t)
    expect(await t.run(ctx => ctx.db.get(pin._id))).toMatchObject({ releasedAt: pin.releaseDeadline })
  }
  const restoreSnapshot = 'Restore the authority matrix snapshot'
  const probe = async (run: (ctx: MutationCtx) => Promise<void>) => {
    await expect(owner.mutation(async ctx => {
      await run(ctx)
      throw new Error(restoreSnapshot)
    })).rejects.toThrow(restoreSnapshot)
  }
  for (const responses of [true, false, true]) {
    restore(responses)
    const work = await t.run(async ctx => {
      const assessment = (await ctx.db.get(assessmentOpportunityId))!
      const session = await getLearnSession(ctx, studySessionId)
      const thread = canvas ? await ctx.db.get(canvas.threadId) : null
      const activity = canvas ? await ctx.db.get(canvas.activityId) : null
      return await resolveStoredMeasurementWork(ctx, { userId, assessment, session,
        canvas: thread && activity ? { thread, activity } : undefined })
    })
    expect(work).toMatchObject({ phase, authority, fixed: true, assessment: { _id: assessmentOpportunityId } })
    const today = await owner.query(api.learnV2Today.getToday, {})
    const pointers = await owner.query(api.learnV2Today.getCheckPointers, {})
    const dueChecks = canvas ? await owner.query(api.learnAdaptiveCanvas.listDueChecks, {}) : { checks: [] }
    if (!responses || phase === 'paused' || submissionId) {
      expect(today.admittedChecks ?? []).not.toContainEqual(expect.objectContaining({ assessmentOpportunityId }))
      expect(pointers.checks).not.toContainEqual(expect.objectContaining({ reference: original.delayedCheckId, state: 'ready' }))
      expect(dueChecks.checks).not.toContainEqual(expect.objectContaining({ assessmentOpportunityId }))
    }
    const projection = readCanvas && await readCanvas()
    if (phase === 'paused') expect(projection).toMatchObject({ status: 'paused', activity: { requiredAction: { kind: 'resume_thread' } } })
    if (phase === 'prepared') expect(projection?.responsePrompt).toBeNull()
    if (submissionId) expect(projection?.checkReceipt).toMatchObject({ submissionId })
    if (stage && submissionId && name !== 'released') expect(await owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage))
      .toMatchObject({ kind: 'accepted', submissionId })
    if (score && scored) expect(await owner.action(api.learnV2Mastery.scoreMasterySubmission, score)).toEqual(scored)
    if (submissionId) continue
    await probe(async ctx => {
      expect(await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, reflow)).toMatchObject({ reasonCode: 'live_measurement_work' })
    })
    if (canvas && projection) await probe(async ctx => {
      const command = { threadId: canvas.threadId, expectedRevision: projection.thread.revision, idempotencyKey: 'authority_matrix_lifecycle' }
      const changed = phase === 'paused' ? await ctx.runMutation(api.learnAdaptive.resumeThread, command)
        : await ctx.runMutation(api.learnAdaptive.leaveThread, command)
      expect(changed).toMatchObject({ kind: 'ok' })
    })
    const current = (await t.run(ctx => getLearnSession(ctx, studySessionId)))!
    const beforeClose = Date.now()
    vi.setSystemTime(original.closeAt + 1)
    try {
      for (const addressed of [true, false]) await probe(async ctx => {
        const result = addressed ? await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, { studySessionId,
          expectedSessionRevision: current.revision, idempotencyKey: 'authority_matrix_addressed_close' })
          : await ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: original.learningVoidId,
            idempotencyKey: 'authority_matrix_bulk_close' })
        if (addressed) expect(result).toMatchObject({ status: 'unavailable' })
        expect(result.missedSessionIds ?? []).not.toContain(studySessionId)
        expect(await getLearnSession(ctx, studySessionId)).toMatchObject({ status: 'cancelled' })
        const closed = (await ctx.db.get(assessmentOpportunityId))!
        expect(closed).toMatchObject({ phase: 'abandoned' })
        expect(closed.reasonCode).not.toBe('missed_window')
      })
    } finally { vi.setSystemTime(beforeClose) }
  }
}, 30_000)

test('archiving a pinned Canvas Void denies resume across rollback', async () => {
  const { f, row, attached } = await startCanvasColdTeaching('canvas', {})
  const thread = (await f.t.run(ctx => ctx.db.get(attached.threadId)))!
  expect(thread.workPlanPinId).toBeDefined()
  const paused = await f.owner.mutation(api.learnAdaptive.leaveThread, { threadId: thread._id, expectedRevision: thread.revision,
    idempotencyKey: 'leave_pinned_before_archiving' })
  if (paused.kind !== 'ok') throw new Error('Expected to pause the pinned Canvas')
  const learningVoid = (await f.t.run(ctx => ctx.db.get(row.learningVoidId)))!
  expect(await f.owner.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: learningVoid._id,
    expectedRevision: learningVoid.revision, status: 'archived', idempotencyKey: 'archive_pinned_canvas_scope' })).toMatchObject({ status: 'archived' })
  const snapshot = await f.t.run(ctx => ctx.db.get(thread._id))
  for (const { name, responses, scoring } of scoringRolloutStates) {
    Object.assign(policy, { responses, scoring })
    expect(await f.owner.mutation(api.learnAdaptive.resumeThread, { threadId: thread._id, expectedRevision: paused.revision,
      idempotencyKey: `resume_archived_pin_${name.replaceAll(' ', '_')}` }), name).toMatchObject({ kind: 'blocked', code: 'lifecycle_unavailable' })
    expect(await f.t.run(ctx => ctx.db.get(thread._id)), name).toEqual(snapshot)
  }
}, 30_000)

test.each([true, false])('reflow protects a live cold Canvas check captured on dev with responses=%s', async responses => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'canvas.dev-cold')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  stubScoringRuntime()
  await configureFixtureScorer(true)
  await configureCanvasPilotFixture()
  const threadId = state.threadId as Id<'learningThreads'>
  const assessmentOpportunityId = state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const planId = state.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const canvas = (await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId }))!
  expect(canvas).toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
  expect(await t.run(ctx => ctx.db.get(assessmentOpportunityId))).not.toHaveProperty('workPlanPinId')
  policy.responses = responses
  expect(await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: planId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_captured_cold_check' })).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const stored = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  expect(await t.run(ctx => ctx.db.get(stored.workPlanPinId!))).toMatchObject({ studyPlanRevisionId: planId, threadId, fixed: true,
    assessmentOpportunityId, studySessionId: state.studySessionId, releaseDeadline: stored.closeAt + 24 * 60 * 60_000 })
  policy.responses = true
  expect(await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })).toMatchObject({ status: 'started', responsePrompt: canvas.responsePrompt })
  expect(await owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId, activityId: state.activityId,
    studySessionId: state.studySessionId as Id<'studySessions'>, expectedRevision: canvas.thread.revision,
    expectedSessionRevision: canvas.session.revision, response: 'A supported cold check answer.', confidence: 3,
    idempotencyKey: 'answer_captured_cold_check' })).toMatchObject({ kind: 'accepted' })
}, 30_000)

test.each([[true, 'answer'], [false, 'answer'], [true, 'expire'], [false, 'expire'], [false, 'bulk expiry'], [false, 'due worker']] as const)('reflow protects a live delayed Today check captured on dev with responses=%s, then %s', async (responses, finish) => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(deliveryIdentity)
  const state = await restoreDevState(t.run, 'today.dev-delayed')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const assessmentOpportunityId = state.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>
  const studyPlanRevisionId = state.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const before = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  expect(before).toMatchObject({ phase: 'test_open', deliveryGrantId: expect.any(String) })
  expect(before.workPlanPinId).toBeUndefined()
  expect(before.todayAdmission).toBeUndefined()
  policy.responses = responses
  expect(await owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_captured_delayed_check' }))
    .toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const row = (await t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  expect(await t.run(ctx => ctx.db.get(row.workPlanPinId!))).toMatchObject({ studyPlanRevisionId, fixed: true,
    assessmentOpportunityId, studySessionId: state.studySessionId })
  policy.responses = true
  expect(await owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId }))
    .toMatchObject({ status: 'delivered', deliveryGrantId: before.deliveryGrantId })
  if (finish !== 'answer') {
    if (row.contextPins.kind !== 'session') throw new Error('Expected a bound delayed check')
    const { studySessionId, sessionRevision } = row.contextPins
    Object.assign(policy, { responses, scoring: responses })
    vi.setSystemTime(row.closeAt)
    if (finish === 'due worker') await runLearnDueCron(t)
    else if (finish === 'bulk expiry') expect(await owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: row.learningVoidId,
      idempotencyKey: 'bulk_expire_captured_delayed_check' })).toMatchObject({ missedSessionIds: [] })
    else expect(await owner.mutation(api.learnV2Plans.markStudySessionMissed, { studySessionId, expectedSessionRevision: sessionRevision,
      idempotencyKey: 'expire_captured_delayed_check' })).toMatchObject({ status: 'unavailable' })
    expect(await t.run(ctx => ctx.db.get(row._id))).toMatchObject({ todayAdmission: 'closed',
      todayWindowOutcome: { closedAt: row.closeAt, reasonCode: 'system_today_authority_lost_v1' } })
    expect(await t.run(ctx => ctx.db.get(studySessionId))).toMatchObject({ status: 'cancelled' })
    expect(await t.run(ctx => ctx.db.get(row.workPlanPinId!))).toMatchObject({ releasedAt: row.closeAt })
    return
  }
  expect(await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'answer_captured_delayed_check', response: {
      target: { assessmentOpportunityId }, expectedRevision: before.revision,
      payload: { kind: 'numeric', value: 0, unit: 'members' },
    },
  } })).toMatchObject({ kind: 'accepted' })
}, 30_000)

test.each(legacyApplicationMatrix)('legacy reflow pins $purpose on $surface with ancestor=$ancestor', async ({ purpose, surface, ancestor }) => {
  const f = surface === 'canvas' ? await restoreCapturedDevCanvasCarry(!ancestor) : await restoreNativeLegacyApplication(
    purpose === 'retained_transfer' ? purpose : 'independent_application', ancestor)
  const readPin = () => f.t.run(async ctx => {
    const session = (await ctx.db.get(f.studySessionId))!
    const row = (await ctx.db.get(session.assessmentOpportunityId!))!
    return { session, row, pin: row.workPlanPinId ? await ctx.db.get(row.workPlanPinId) : null }
  })
  const before = await readPin()
  expect(before.row.purpose.kind).toBe(purpose)
  expect(before.pin).toBeNull()
  policy.responses = false
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'legacy_application_convert_then_answer' })).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await f.t.run(ctx => ctx.db.get(f.studyPlanId))).toMatchObject({ activeRevisionId: f.studyPlanRevisionId, legacyCarriesConverted: true })
  const after = await readPin()
  expect(after.session).toEqual(before.session)
  expect(after.pin).toMatchObject({ studyPlanRevisionId: before.session.studyPlanRevisionId, assessmentOpportunityId: before.row._id,
    studySessionId: before.session._id, releaseDeadline: expect.any(Number) })
  policy.responses = true
  const receipt = await f.answer()
  if (typeof receipt !== 'string') expect(receipt).toMatchObject({ kind: 'accepted' })
}, 30_000)

test('pausing a pinned Canvas application preserves it through the sweep and resume', async () => {
  const f = await startedCarry()
  const { threadId, activityId } = f.applicationCanvas
  const read = () => f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })
  const canvas = (await read())!
  expect(canvas).toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
  const leave = { threadId, expectedRevision: canvas.thread.revision, idempotencyKey: 'observe_pinned_canvas_leave' }
  const paused = await f.owner.mutation(api.learnAdaptive.leaveThread, leave)
  expect(paused).toMatchObject({ kind: 'ok', revision: canvas.thread.revision + 1 })
  expect(await f.owner.mutation(api.learnAdaptive.leaveThread, leave)).toEqual(paused)
  await runLearnDueCron(f.t)
  expect((await f.t.run(ctx => ctx.db.get(f.application.workPlanPinId!)))?.releasedAt).toBeUndefined()
  const resumed = await f.owner.mutation(api.learnAdaptive.resumeThread, { threadId, expectedRevision: canvas.thread.revision + 1,
    idempotencyKey: 'observe_pinned_canvas_resume' })
  expect(resumed).toMatchObject({ kind: 'ok', revision: canvas.thread.revision + 2 })
  expect(await read()).toMatchObject({ status: 'started', responsePrompt: canvas.responsePrompt })
  expect(await f.t.run(ctx => ctx.db.get(f.application._id))).toEqual(f.application)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId, activityId, studySessionId: f.session._id,
    expectedRevision: canvas.thread.revision + 2, expectedSessionRevision: canvas.session.revision,
    response: 'A supported application after resume.', confidence: 3, idempotencyKey: 'observe_pinned_canvas_answer' })).toMatchObject({ kind: 'accepted' })
}, 30_000)

test.each(['thread', 'activity'] as const)('the due sweep closes a pinned Canvas application after its %s revision changes', async scope => {
  const f = await startedCarry()
  const { threadId } = f.applicationCanvas
  const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId }))!
  if (scope === 'thread') {
    expect(await f.owner.mutation(api.learnAdaptive.setIntent, { threadId, expectedRevision: canvas.thread.revision,
      intent: 'explore', idempotencyKey: 'invalidate_canvas_thread_revision' })).toMatchObject({ kind: 'ok' })
  } else {
    const pins = f.application.contextPins
    if (pins.kind !== 'session' || !pins.canvas) throw new Error('Expected a Canvas binding')
    await f.t.run(ctx => ctx.db.patch(pins.canvas!.activityId, { planRevision: pins.canvas!.activityRevision + 1 }))
  }
  policy.responses = false
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(f.application._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'canvas_not_admitted' })
  expect((await f.t.run(ctx => ctx.db.get(f.application.workPlanPinId!)))?.releasedAt).toBeDefined()
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_after_canvas_binding_loss' })).toMatchObject({ successorPlanRevisionId: expect.any(String) })
}, 30_000)

test.each([true, false])('reflow defers a live Canvas carry captured on dev with responses enabled=%s', async responses => {
  const f = await restoreCapturedDevCanvasCarry()
  const snapshot = () => f.t.run(async ctx => ({ root: await ctx.db.get(f.studyPlanId), plan: await ctx.db.get(f.studyPlanRevisionId),
    session: await ctx.db.get(f.studySessionId) }))
  const initial = await snapshot()
  expect(initial.root?.hasCarriedApplications).toBeUndefined()
  expect(initial.root?.hasWorkPlanPins).toBeUndefined()
  expect(initial.session).toMatchObject({ status: 'in_progress', carriedPlanRevisionId: f.studyPlanRevisionId })
  const prompt = await f.read()
  expect(prompt?.status).toBe('started')
  policy.responses = responses
  const { result, metrics } = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.studyPlanRevisionId,
      expectedPlanRecordRevision: 1, idempotencyKey: 'captured_legacy_carry_reflow_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(metrics.functionsScheduled.used).toBe(0)
  const converted = await snapshot()
  expect(converted.root).toMatchObject({ activeRevisionId: f.studyPlanRevisionId, legacyCarriesConverted: true, hasWorkPlanPins: true })
  expect({ plan: converted.plan, session: converted.session }).toEqual({ plan: initial.plan, session: initial.session })
  const { row, pin, work } = await readCapturedCarryPin(f)
  expect(pin).toMatchObject({ studySessionId: f.studySessionId, studyPlanRevisionId: initial.session!.studyPlanRevisionId,
    releaseDeadline: row.closeAt + 24 * 60 * 60_000, legacyCarry: expect.any(Object) })
  expect(work).toMatchObject({ workPlanPinId: pin?._id, dueAt: pin?.releaseDeadline, kind: 'plan_pin_release' })
  policy.responses = true
  expect(await f.read()).toEqual(prompt)
  expect(await f.answer()).toMatchObject({ kind: 'accepted' })
})

test.each([true, false])('35 rollback reflow attempts preserve the playable Canvas carry on a captured dev ancestor with Canvas entitlement=%s', async canvasEntitled => {
  const f = await restoreCapturedDevCanvasCarry()
  const prompt = await f.read()
  expect(prompt?.status).toBe('started')
  const advanced = await restoreDevState(f.t.run, 'canvas.dev-carry.rollback')
  const head = advanced.studyPlanRevisionId as Id<'studyPlanRevisions'>
  const snapshot = () => f.t.run(async ctx => ({ root: await ctx.db.get(f.studyPlanId), plan: await ctx.db.get(head),
    session: await ctx.db.get(f.studySessionId) }))
  const before = await snapshot()
  expect(before.root?.activeRevisionId).toBe(head)
  expect(before.plan?.parentRevisionId).toBe(f.studyPlanRevisionId)
  expect(JSON.parse(before.plan!.resultSnapshot!).preservedSessionIds).toEqual([])
  expect(before.session?.carriedPlanRevisionId).toBe(f.studyPlanRevisionId)
  policy.responses = false
  if (!canvasEntitled) await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  const command = { studyPlanRevisionId: head, expectedPlanRecordRevision: 1, idempotencyKey: 'captured_ancestor_legacy_conversion_12345' }
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const converted = await snapshot()
  expect(converted.root).toMatchObject({ activeRevisionId: head, legacyCarriesConverted: true })
  expect({ plan: converted.plan, session: converted.session }).toEqual({ plan: before.plan, session: before.session })
  const firstPin = (await readCapturedCarryPin(f)).pin!
  expect(firstPin).toMatchObject({ studyPlanRevisionId: before.session!.studyPlanRevisionId, studySessionId: f.studySessionId })
  if (!canvasEntitled) {
    await runLearnDueCron(f.t)
    expect((await readCapturedCarryPin(f)).pin).toEqual(firstPin)
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    policy.responses = true
  }
  for (let attempt = 0; attempt < 35; attempt++) {
    const { result, metrics } = await f.owner.mutation(async ctx => ({
      result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
        expectedPlanRecordRevision: 1, idempotencyKey: `captured_ancestor_rollback_reflow_${attempt}` }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
    expect([metrics.documentsWritten.used, metrics.functionsScheduled.used]).toEqual([0, 0])
  }
  expect(await snapshot()).toEqual(converted)
  expect((await readCapturedCarryPin(f)).pin).toEqual(firstPin)
  policy.responses = true
  const restored = await f.read()
  expect(restored?.status).toBe('started')
  expect(restored?.responsePrompt).toEqual(prompt?.responsePrompt)
  expect(await f.answer()).toMatchObject({ kind: 'accepted' })
}, 30_000)

test('a budget-bound legacy carry conversion resumes its persisted candidate', async () => {
  const f = await restoreCapturedDevCanvasCarry()
  const { row, session } = await readCapturedCarryPin(f)
  const root = () => f.t.run(ctx => ctx.db.get(f.studyPlanId))
  const command = { studyPlanRevisionId: f.studyPlanRevisionId, expectedPlanRecordRevision: 1, idempotencyKey: 'resume_legacy_carry_conversion_12345' }
  policy.responses = false
  const limited = await f.owner.mutation(ctx => ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, command, {
    transactionLimits: { databaseQueries: 18 },
  }))
  expect(limited).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await root()).toMatchObject({ activeRevisionId: f.studyPlanRevisionId,
    legacyCarryConversion: { headRevisionId: f.studyPlanRevisionId, cursor: null, pending: [session.canvasColdCheckId, row._id] } })
  expect((await root())?.legacyCarriesConverted).toBeUndefined()
  expect((await readCapturedCarryPin(f)).pin).toBeNull()

  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await root()).toMatchObject({ activeRevisionId: f.studyPlanRevisionId, legacyCarriesConverted: true })
  expect((await root())?.legacyCarryConversion).toBeUndefined()
  expect((await readCapturedCarryPin(f)).pin).toMatchObject({ studySessionId: f.studySessionId })
  policy.responses = true
  expect(await f.answer()).toMatchObject({ kind: 'accepted' })
}, 30_000)

test('legacy carry conversion checkpoints wide pre-upgrade ancestors before retrying', async () => {
  const f = await restoreCapturedDevCanvasCarry()
  const { row, session } = await readCapturedCarryPin(f)
  const padding = JSON.stringify({ padding: 'x'.repeat(990 * 1024) })
  let head = f.studyPlanRevisionId
  for (let pass = 0; pass < 18; pass++) {
    head = await f.t.run(async ctx => {
      const successor = await seedPreDeferralReflow(ctx, head, Date.now())
      await ctx.db.patch(head, { status: 'superseded', recordRevision: 2, ...(pass ? { resultSnapshot: padding } : {}) })
      return successor
    })
  }
  await f.t.run(ctx => ctx.db.patch(f.studyPlanId, { reflowAuthority: undefined }))
  policy.responses = false
  const command = { studyPlanRevisionId: head, expectedPlanRecordRevision: 1, idempotencyKey: 'checkpoint_wide_legacy_carry_12345' }
  const first = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, command), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(first.result).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(first.metrics.bytesRead.remaining).toBeGreaterThan(0)
  expect(await f.t.run(ctx => ctx.db.get(f.studyPlanId))).toMatchObject({ activeRevisionId: head,
    reflowAuthority: { legacyParentRevisionId: expect.any(String) }, legacyCarryConversion: { pending: [session.canvasColdCheckId, row._id] } })

  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await f.t.run(ctx => ctx.db.get(f.studyPlanId))).toMatchObject({ activeRevisionId: head, legacyCarriesConverted: true })
  policy.responses = true
  expect(await f.answer()).toMatchObject({ kind: 'accepted' })
}, 120_000)

test('legacy carry conversion finishes later pages after the first page creates a pin', async () => {
  const f = await restoreCapturedDevCanvasCarry()
  const { row } = await readCapturedCarryPin(f)
  const { _id, _creationTime, ...fields } = row
  vi.setSystemTime(Math.max(Date.now(), _creationTime + 1))
  await f.t.run(async ctx => {
    for (let i = 0; i < 6; i++) await ctx.db.insert('learnAssessmentOpportunities', {
      ...fields, delayedCheckId: `unbound-legacy-application-${i}`,
    })
  })
  policy.responses = false
  const command = { studyPlanRevisionId: f.studyPlanRevisionId, expectedPlanRecordRevision: 1, idempotencyKey: 'page_legacy_carry_conversion_12345' }
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(f.studyPlanId))).toMatchObject({ legacyCarryConversion: { cursor: expect.any(String), pending: [] } })
  const firstPin = (await readCapturedCarryPin(f)).pin!
  expect(firstPin.studySessionId).toBe(f.studySessionId)
  const firstPage = (await f.t.run(ctx => ctx.db.get(f.studyPlanId)))!.legacyCarryConversion
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  const secondPage = (await f.t.run(ctx => ctx.db.get(f.studyPlanId)))!.legacyCarryConversion
  expect(secondPage).toMatchObject({ cursor: expect.any(String), pending: [] })
  expect(secondPage?.cursor).not.toBe(firstPage?.cursor)
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await f.t.run(ctx => ctx.db.get(f.studyPlanId))).toMatchObject({ activeRevisionId: f.studyPlanRevisionId, legacyCarriesConverted: true })
  expect((await readCapturedCarryPin(f)).pin).toEqual(firstPin)
}, 30_000)

test('a converted legacy carry releases its pin at the deadline during Canvas revocation', async () => {
  const f = await restoreCapturedDevCanvasCarry()
  policy.responses = false
  await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  const command = { studyPlanRevisionId: f.studyPlanRevisionId, expectedPlanRecordRevision: 1, idempotencyKey: 'expiry_converted_legacy_carry_12345' }
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  const { pin } = await readCapturedCarryPin(f)
  vi.setSystemTime(pin!.releaseDeadline! + 1)
  await runLearnDueCron(f.t)
  const closed = await readCapturedCarryPin(f)
  expect(closed.row).toMatchObject({ phase: 'cancelled', reasonCode: 'system_due_work_late' })
  expect(closed.pin?.releasedAt).toBeDefined()
  expect(closed.work).toBeNull()
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toMatchObject({ successorPlanRevisionId: expect.any(String) })
}, 30_000)

test('addressed and bulk expiry leave a withdrawn pre-upgrade Canvas carry unchanged', async () => {
  const f = await restoreCapturedDevCanvasCarry()
  const session = (await f.t.run(ctx => ctx.db.get(f.studySessionId)))!
  const row = (await f.t.run(ctx => ctx.db.get(session.assessmentOpportunityId!)))!
  const userId = deliveryIdentity.tokenIdentifier
  const source = (await f.t.run(ctx => ctx.db.query('learnSourceSnapshots').withIndex('by_userId', q => q.eq('userId', userId)).unique()))!
  await f.owner.mutation(api.learnV2Sources.markUnavailable, { sourceSnapshotId: source._id, expectedRevision: source.recordRevision!,
    idempotencyKey: 'captured_legacy_carry_source_loss_12345', reason: 'access_lost' })
  vi.setSystemTime(row.closeAt)
  const state = () => f.t.run(async ctx => ({ session: await ctx.db.get(session._id), application: await ctx.db.get(row._id),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', row._id)).take(16) }))
  const before = await state()
  expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: session._id,
    expectedSessionRevision: session.revision, idempotencyKey: 'captured_legacy_carry_expire_12345' }))
    .toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await state()).toEqual(before)
  const bulkExpiry = () => f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: row.learningVoidId,
    idempotencyKey: 'captured_legacy_carry_bulk_expire_12345' })
  expect(await bulkExpiry()).toMatchObject({ status: 'unavailable' })
  const promoted = { ...before, session: { ...before.session, hasCompactState: true } }
  expect(await state()).toEqual(promoted)
  expect((await bulkExpiry()).missedSessionIds).not.toContain(session._id)
  expect(await state()).toEqual(promoted)
})

test('source withdrawal and purge release a sealed Canvas application pin while preserving its expiry state and facts', async () => {
  const f = await startedCarry()
  const { threadId, activityId } = f.applicationCanvas
  const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId }))!
  expect(canvas.status).toBe('started')
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { studySessionId: f.session._id,
    threadId, activityId, expectedRevision: canvas.thread.revision, expectedSessionRevision: canvas.session.revision,
    response: 'A supported response before source withdrawal.', confidence: 3, idempotencyKey: 'seal_carried_application_before_withdrawal' })
  if (sealed.kind !== 'accepted') throw new Error('Expected a sealed Canvas application')
  const readPin = () => f.t.run(ctx => ctx.db.get(f.application.workPlanPinId!))
  expect(await readPin()).toMatchObject({ assessmentOpportunityId: f.application._id })
  expect((await readPin())?.releasedAt).toBeUndefined()
  const source = (await f.t.run(ctx => ctx.db.get(f.graph.sourceSnapshotId)))!
  const userId = deliveryIdentity.tokenIdentifier
  await f.owner.mutation(api.learnV2Sources.markUnavailable, { sourceSnapshotId: source._id, expectedRevision: source.recordRevision!,
    idempotencyKey: 'expired_carry_source_unavailable_12345', reason: 'access_lost' })
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await f.t.run(ctx => ctx.db.get(sealed.submissionId))).toMatchObject({ bodyAvailability: 'purged' })
  const state = () => f.t.run(async ctx => ({
    originalSession: await ctx.db.get(f.session._id), session: await getLearnSession(ctx, f.session._id),
    application: await ctx.db.get(f.application._id),
    response: await ctx.db.get(sealed.submissionId),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', f.application._id)).take(16),
  }))
  const before = await state()
  await runLearnDueCron(f.t)
  expect(await readPin()).toMatchObject({ releasedAt: Date.now() })
  expect(await state()).toEqual(before)
  vi.setSystemTime(f.application.closeAt)
  const bulk = await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: 'expired_broken_carry_bulk_12345' })
  expect(bulk.missedSessionIds).not.toContain(f.session._id)
  expect(await state()).toEqual(before)
  expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: f.session._id,
    expectedSessionRevision: before.session!.revision, idempotencyKey: 'expired_broken_carry_addressed_12345' }))
    .toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await state()).toEqual(before)
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId, expectedPlanRecordRevision: 1,
    idempotencyKey: 'reflow_after_withdrawn_canvas_pin' })).toMatchObject({ successorPlanRevisionId: expect.any(String) })
})

test.each([true, false])('Hub reserves legacy reads for a carry when its binding is valid=%s', async valid => {
  const f = await startedCarry()
  const { _id, _creationTime, hasCompactState: _compact, ...legacyCarry } = f.session
  const { _id: _planned, _creationTime: _time, ...planned } = f.planned
  await f.t.run(async ctx => {
    const state = (await ctx.db.query('learnSessionStates').withIndex('by_sessionId', q => q.eq('sessionId', _id)).unique())!
    await ctx.db.delete(state._id)
    await ctx.db.replace(_id, legacyCarry)
    if (!valid) {
      if (f.application.assessmentPins.kind !== 'session_application') throw new Error('Expected application pins')
      await ctx.db.patch(f.application._id, { assessmentPins: { ...f.application.assessmentPins, rubricDigest: 'broken-legacy-carry' } })
    }
    for (let index = 0; index < 4; index++) await ctx.db.insert('studySessions', {
      ...planned, status: 'ready', assessmentOpportunityId: f.row._id, assessmentPurpose: 'measurement_cold',
      schedulerVersion: 'learn-v2.delayed-delivery.v1', placementId: `legacy-fixed-${index}`,
    })
  })
  expect(await f.owner.query(api.learnV2Journey.listHub, {})).toMatchObject({
    items: [{ _id: f.graph.learningVoidId, nextAction: valid ? 'mastery' : 'needs_attention', nextScheduledAt: null }],
  })
})

test.each(['plan_pin', 'deleted_source', 'rubric_digest', 'deleted_plan'] as const)('Hub and reflow reject a carried application with %s', async failure => {
  const f = await startedCarry()
  await f.t.run(async ctx => {
    if (failure === 'deleted_source') await ctx.db.delete(f.graph.sourceSnapshotId)
    else if (failure === 'deleted_plan') await ctx.db.delete(f.session.studyPlanRevisionId)
    else if (failure === 'rubric_digest') {
      if (f.application.assessmentPins.kind !== 'session_application') throw new Error('Expected application assessment pins')
      await ctx.db.patch(f.application._id, { assessmentPins: { ...f.application.assessmentPins, rubricDigest: 'stale-rubric' } })
    } else {
      if (f.application.contextPins.kind !== 'session') throw new Error('Expected application plan pins')
      await ctx.db.patch(f.application._id, { contextPins: { ...f.application.contextPins, planRecordRevision: 2 } })
    }
  })
  if (failure === 'deleted_plan') {
    await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.session._id,
      expectedSessionRevision: f.session.revision, expectedContentRevision: 1, idempotencyKey: 'deleted_carry_plan_start_12345' }))
      .rejects.toThrow('Study session is not ready')
  }
  expect.soft(await f.owner.query(api.learnV2Journey.listHub, {})).toMatchObject({ items: [
    { _id: f.graph.learningVoidId, nextAction: 'study_session', nextScheduledAt: f.planned.scheduledStartAt },
  ] })
  const next = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reject_stale_carry_reflow_12345' })
  expect(next).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await f.t.run(ctx => getLearnSession(ctx, f.session._id))).toEqual(f.session)
})

test.each(['bulk', 'addressed'] as const)('%s rollback expiry releases a carried pin and lets reflow advance', async expiry => {
  const f = await startedCarry()
  const pinId = f.application.workPlanPinId!
  const command = { studyPlanRevisionId: f.planId, expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_after_carry_expiry_12345' }
  expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId: f.graph.learningVoidId, studySessionId: f.session._id }))
    .toMatchObject({ status: 'in_progress', studySessionId: f.session._id })
  vi.setSystemTime(f.session.scheduledEndAt! + 1)
  policy.responses = false
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  if (expiry === 'bulk') {
    expect(await f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
      learningVoidId: f.graph.learningVoidId, idempotencyKey: 'expire_carried_plan_12345',
    })).toMatchObject({ missedSessionIds: expect.not.arrayContaining([f.session._id]) })
  } else {
    const expiryCommand = { studySessionId: f.session._id, expectedSessionRevision: f.session.revision, idempotencyKey: 'expire_addressed_carry_12345' }
    const result = await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, expiryCommand)
    expect(result).toMatchObject({ status: 'unavailable' })
    expect(await f.owner.mutation(api.learnV2Plans.markStudySessionMissed, expiryCommand)).toEqual(result)
  }
  const expired = await f.t.run(ctx => getLearnSession(ctx, f.session._id))
  expect(expired).toMatchObject({ status: 'cancelled', auditReasonCode: 'session_expired' })
  expect(expired?.carriedPlanRevisionId).toBeUndefined()
  expect(await f.t.run(ctx => ctx.db.get(f.application._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'session_expired' })
  expect(await f.t.run(ctx => ctx.db.get(pinId))).toMatchObject({ releasedAt: Date.now() })
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toMatchObject({ successorPlanRevisionId: expect.any(String) })
}, 30_000)

async function cancelFixtureApplication(f: Awaited<ReturnType<typeof startedCarry>>) {
  expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, { version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: f.application._id },
    expectedRevision: f.application.revision, reason: 'cancelled', idempotencyKey: 'terminate_fixture_application_12345' })).toMatchObject({ status: 'terminal' })
}

test.each([undefined, 'not json', '{}'] as const)('reflow returns unavailable for a missing or invalid scheduling snapshot (%s)', async inputSnapshot => {
  const f = await startedCarry()
  await cancelFixtureApplication(f)
  await f.t.run(ctx => ctx.db.patch(f.planId, { inputSnapshot }))
  const plan = (await f.t.run(ctx => ctx.db.get(f.planId)))!
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'reflow_invalid_scheduling_snapshot_12345' }))
    .toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(plan.studyPlanId))).toMatchObject({ activeRevisionId: f.planId })
  expect(await f.t.run(ctx => getLearnSession(ctx, f.session._id))).toEqual(f.session)
})

test('an overlapping availability snapshot returns recoverable without changing the head', async () => {
  const f = await startedCarry()
  await cancelFixtureApplication(f)
  await f.t.run(async ctx => {
    const plan = (await ctx.db.get(f.planId))!
    const input = JSON.parse(plan.inputSnapshot!)
    input.availability.push(input.availability[0])
    await ctx.db.patch(f.planId, { inputSnapshot: JSON.stringify(input) })
  })
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, {
    studyPlanRevisionId: f.planId, expectedPlanRecordRevision: 1, idempotencyKey: 'overlapping_reflow_windows_12345',
  })).toEqual({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId))).toMatchObject({ activeRevisionId: f.planId })
})

test('a preserved parent-linked carry converts even without a stored Canvas entitlement', async () => {
  const f = await startedCarry()
  await f.t.run(async ctx => {
    const state = (await ctx.db.query('learnSessionStates').withIndex('by_sessionId', q => q.eq('sessionId', f.session._id)).unique())!
    const { _id, _creationTime, hasCompactState, ...session } = f.session
    await ctx.db.delete(state._id)
    await ctx.db.replace(_id, { ...session, carriedPlanRevisionId: f.planId })
    await ctx.db.patch(f.application._id, { workPlanPinId: undefined })
    await ctx.db.delete(f.application.workPlanPinId!)
    await ctx.db.patch(f.session.studyPlanRevisionId, { status: 'superseded', recordRevision: 2 })
    await ctx.db.patch(f.planId, { resultSnapshot: legacyCarrySnapshot(f.session._id) })
    await ctx.db.patch(f.graph.studyPlanId, { reflowAuthority: undefined, hasCarriedApplications: true })
  })
  expect(await f.owner.query(api.learnV2Journey.listHub, {})).toMatchObject({ items: [expect.objectContaining({ nextAction: 'mastery' })] })
  expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId: f.graph.learningVoidId, studySessionId: f.session._id }))
    .toMatchObject({ status: 'in_progress' })
  await f.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier)).unique())!
    await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: undefined })
  })
  policy.responses = false
  const result = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'upgrade_parent_linked_carry_12345' })
  expect(result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(await f.t.run(ctx => getLearnSession(ctx, f.session._id))).toMatchObject({ carriedPlanRevisionId: f.planId })
  expect(await f.t.run(ctx => ctx.db.get(f.application._id))).toMatchObject({ workPlanPinId: expect.any(String) })
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId))).toMatchObject({ legacyCarriesConverted: true })
})

test('reflow defers without reading the carried session’s wide parent-linked history', async () => {
  const f = await startedCarry()
  let head = f.planId
  for (let pass = 2; pass <= 17; pass++) {
    head = await f.t.run(ctx => seedPreDeferralReflow(ctx, head, Date.now()))
  }
  const root = (await f.t.run(ctx => ctx.db.get(f.graph.studyPlanId)))!
  const resultSnapshot = JSON.stringify({ padding: 'x'.repeat(990 * 1024) })
  for (const { id } of root.reflowAuthority!.ancestors) await f.t.run(ctx => ctx.db.patch(id, { resultSnapshot }))
  await f.t.run(ctx => ctx.db.patch(root._id, { reflowAuthority: undefined }))
  const command = { studyPlanRevisionId: head, expectedPlanRecordRevision: 1, idempotencyKey: 'wide_legacy_parent_retry_12345' }
  const first = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, command), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(first.value).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(first.metrics.bytesRead.used).toBeLessThan(32 * 1024)
  expect(first.metrics.documentsWritten.used).toBe(0)
  expect(await f.t.run(ctx => ctx.db.get(root._id))).toMatchObject({ activeRevisionId: head })
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, command)).toEqual(first.value)
  expect(await f.t.run(ctx => getLearnSession(ctx, f.session._id))).toEqual(f.session)
  console.info('wide-legacy-parent-budget', first.metrics.bytesRead.used, first.metrics.documentsRead.used, first.metrics.databaseQueries.used)
}, 120_000)

test.each(['source', 'cold_anchor'] as const)('Mission returns metadata when an unsubmitted carry loses %s authority', async failure => {
  const f = await startedCarry()
  expect(f.application.submissionId).toBeUndefined()
  await f.t.run(ctx => failure === 'source' ? ctx.db.delete(f.graph.sourceSnapshotId)
    : patchLearnSession(ctx, f.session._id, { canvasColdCheckId: undefined }))
  const args = { learningVoidId: f.graph.learningVoidId }
  const expected = { learningVoid: { _id: f.graph.learningVoidId }, nextAction: 'study_session',
    plan: { sessions: [expect.objectContaining({ _id: f.planned._id })] },
    sources: { items: [] }, map: null, calibration: { attempts: [], items: [] }, mastery: [] }
  const read = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Journey.getMissionDelivery, { ...args, idempotencyKey: 'broken_unsubmitted_mission_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(read.result).toMatchObject({ admission: { status: 'ordinary' }, value: expected })
  const { bytesRead, documentsRead, databaseQueries } = read.metrics
  console.info('broken-carry-mission-budget', { failure, bytes: bytesRead.used, documents: documentsRead.used, ranges: databaseQueries.used })
  expect(await f.owner.query(api.learnV2Journey.getMission, args)).toMatchObject(expected)
  expect(await f.owner.mutation(api.learnV2Journey.getCurrentMissionDelivery, { idempotencyKey: 'broken_current_mission_12345' }))
    .toMatchObject({ admission: { status: 'ordinary' }, value: expected })
})

test('reflow preserves the accepted review floor after skipping the only learning carry', async () => {
  const f = await startedCarry()
  await cancelFixtureApplication(f)
  const userId = deliveryIdentity.tokenIdentifier
  const floor = f.planned.scheduledStartAt
  const reviewPlacement = `review:${f.graph.objectiveId}:1`
  await f.t.run(async ctx => {
    await ctx.db.patch(f.planned._id, { placementKind: 'review', placementId: reviewPlacement })
    if (f.application.contextPins.kind !== 'session') throw new Error('Expected application session pins')
    await ctx.db.patch(f.application._id, { contextPins: { ...f.application.contextPins, contentInputDigest: 'invalid-carried-binding' } })
  })
  const snapshot = () => f.t.run(async ctx => ({ session: await getLearnSession(ctx, f.session._id), application: await ctx.db.get(f.application._id),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(32) }))
  const before = await snapshot()
  let active = f.planId
  for (let pass = 0; pass < 2; pass++) {
    const next = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: active,
      expectedPlanRecordRevision: 1, idempotencyKey: `review_timing_after_skipped_carry_${pass}_12345` })
    active = next.successorPlanRevisionId!
    expect(next.preservedSessionIds).not.toContain(f.session._id)
    const review = await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt',
      q => q.eq('userId', userId).eq('studyPlanRevisionId', active)).unique())
    expect(review).toMatchObject({ placementId: reviewPlacement, status: 'planned' })
    expect(review!.scheduledStartAt).toBeGreaterThanOrEqual(floor)
  }
  expect(await snapshot()).toEqual(before)
})

test.each(['hub', 'mission', 'reflow'] as const)('%s resolves wide plan histories and broken carries within transaction limits', async surface => {
  const f = await startedCarry()
  const userId = deliveryIdentity.tokenIdentifier
  const width = surface === 'reflow' ? 920_000 : 28_000
  const resultSnapshot = JSON.stringify({ padding: 'x'.repeat(width) })
  const roots = surface === 'hub' ? 31 : 1
  const plans = []
  const { _id: _application, _creationTime: _created, ...application } = f.application
  const pins = application.contextPins
  if (pins.kind !== 'session') throw new Error('Expected application plan pins')
  for (let ordinal = 0; ordinal < roots; ordinal++) {
    plans.push(await f.t.run(async ctx => {
      const { _id: _source, _creationTime, ...original } = (await ctx.db.get(f.session.studyPlanRevisionId))!
      const now = Date.now()
      const folderId = await ctx.db.insert('folders', { userId, name: 'Carried plan history', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Carried plan history',
        status: 'scheduled', revision: 1, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId,
        revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Apply a rule', depth: 'working' })
      const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
      const scope = { ...original, studyPlanId, learningVoidId, blueprintRevisionId,
        resultSnapshot: surface === 'reflow' ? undefined : resultSnapshot, acceptedAt: now }
      const ancestors: { id: Id<'studyPlanRevisions'>, revision: number, acceptedRecordRevision: number }[] = []
      for (let revision = 1; revision <= 31; revision++) {
        const id = await ctx.db.insert('studyPlanRevisions', { ...scope, revision, recordRevision: 2, status: 'superseded',
          parentRevisionId: ancestors.at(-1)?.id, ...(revision > 1 ? { changeReason: 'future_incomplete_reflow' as const } : {}) })
        ancestors.push({ id, revision, acceptedRecordRevision: 1 })
      }
      const planId = await ctx.db.insert('studyPlanRevisions', { ...scope, revision: 32, recordRevision: 1, status: 'accepted',
        parentRevisionId: ancestors.at(-1)!.id, changeReason: 'future_incomplete_reflow' })
      await ctx.db.patch(studyPlanId, { activeRevisionId: planId, reflowAuthority: { headRevisionId: planId,
        blueprintRevisionId, blueprintRecordRevision: 1, ancestors } })
      const { _id: _row, _creationTime: _time, hasCompactState: _compact, ...started } = f.session
      for (let index = 0; index < 15; index++) {
        const ancestor = ancestors[index]!
        const studySessionId = await insertLearnSession(ctx, { ...started, primaryObjectiveId: objectiveId,
          carriedPlanRevisionId: planId, studyPlanRevisionId: ancestor.id })
        const assessmentOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...application,
          delayedCheckId: `wide-carry-${ordinal}-${index}`, learningVoidId, blueprintRevisionId, objectiveId,
          contextPins: { ...pins, studySessionId, studyPlanId, studyPlanRevisionId: ancestor.id,
            planRevision: ancestor.revision, planRecordRevision: ancestor.acceptedRecordRevision } })
        await patchLearnSession(ctx, studySessionId, { assessmentOpportunityId })
      }
      const { _id: _planned, _creationTime: _plannedTime, ...upcoming } = f.planned
      const upcomingId = await ctx.db.insert('studySessions', { ...upcoming, primaryObjectiveId: objectiveId, studyPlanRevisionId: planId })
      return { planId, learningVoidId, upcomingId, revisionIds: [...ancestors.map(row => row.id), planId] }
    }))
  }
  if (surface === 'reflow') {
    for (const id of plans[0]!.revisionIds) await f.t.run(ctx => ctx.db.patch(id, { resultSnapshot }))
  }
  const { planId, learningVoidId, upcomingId } = plans[0]!
  const read = surface === 'hub'
    ? await f.owner.query(async ctx => ({
      value: await ctx.runQuery(api.learnV2Journey.listHub, {}),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    : surface === 'mission'
      ? await f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Journey.getMissionDelivery, { learningVoidId, idempotencyKey: 'wide_carry_mission_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      }))
      : await f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: planId,
          expectedPlanRecordRevision: 1, idempotencyKey: 'wide_carry_reflow_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      }))
  if (surface === 'hub') {
    expect(read.value).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ _id: f.graph.learningVoidId, nextAction: 'mastery' }),
      ...plans.map(plan => expect.objectContaining({ _id: plan.learningVoidId,
        nextAction: 'study_session', nextScheduledAt: f.planned.scheduledStartAt })),
    ]) })
  } else if (surface === 'mission') expect(read.value).toMatchObject({ admission: { status: 'ordinary' }, value: {
    plan: { sessions: [expect.objectContaining({ _id: upcomingId })] },
  } })
  else expect(read.value).toMatchObject({ changedSessionIds: [upcomingId], preservedSessionIds: [] })
  const { bytesRead, documentsRead, databaseQueries } = read.metrics
  expect(bytesRead.used).toBeLessThan(4 * 1024 * 1024)
  expect(documentsRead.used).toBeLessThan(3000)
  expect(databaseQueries.used).toBeLessThan(2500)
  console.info('wide-carry-budget', { surface, bytes: bytesRead.used, documents: documentsRead.used, ranges: databaseQueries.used })
}, 60_000)

test.each(['blocks', 'claims'] as const)('large carried %s stay within native limits after the frozen pins match', async kind => {
  const f = await startedCarry()
  const userId = deliveryIdentity.tokenIdentifier
  const sessionContentId = f.session.startedSessionContentId!
  const text = 'x'.repeat(990 * 1024)
  for (let start = 0; start < 17; start += 4) await f.t.run(async ctx => {
    for (let order = start; order < Math.min(start + 4, 17); order++) {
      if (kind === 'blocks') await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId,
        order: order - 17, kind: 'explanation', content: text })
      else await ctx.db.insert('sessionContentClaims', { userId, sessionContentId, order: order - 17, claim: text })
    }
  })
  const hub = await f.owner.query(async ctx => ({ result: await ctx.runQuery(api.learnV2Journey.listHub, {}),
    metrics: await ctx.meta.getTransactionMetrics() }))
  expect(hub.result).toMatchObject({ items: [{ _id: f.graph.learningVoidId, nextAction: 'study_session', nextScheduledAt: f.planned.scheduledStartAt }] })
  const mission = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Journey.getMissionDelivery, { learningVoidId: f.graph.learningVoidId, idempotencyKey: `large_carried_${kind}_mission_12345` }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(mission.result).toMatchObject({ admission: { status: 'ordinary' }, value: { plan: { sessions: [expect.objectContaining({ _id: f.planned._id })] } } })
  const reflow = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.planId, expectedPlanRecordRevision: 1,
      idempotencyKey: `large_carried_${kind}_reflow_12345` }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(reflow.result).toEqual({ status: 'unavailable', reasonCode: 'live_measurement_work' })
  expect(reflow.metrics.documentsWritten.used).toBe(0)
  expect(await f.t.run(ctx => getLearnSession(ctx, f.session._id))).toEqual(f.session)
  for (const [surface, { metrics }] of Object.entries({ hub, mission, reflow })) {
    expect(metrics.bytesRead.used).toBeLessThan(4 * 1024 * 1024)
    console.info('large-carry-budget', { kind, surface, bytes: metrics.bytesRead.used, documents: metrics.documentsRead.used,
      ranges: metrics.databaseQueries.used })
  }
}, 120_000)

async function maximumSessionInventory() {
  const f = await startedCarry()
  policy.todayCanvas = true
  const userId = deliveryIdentity.tokenIdentifier
  const wide = 'x'.repeat(990 * 1024)
  const { _id: _sessionId, _creationTime: _sessionTime, hasCompactState: _state, ...session } = f.session
  const { _id: _plannedId, _creationTime: _plannedTime, ...planned } = f.planned
  const { _id: _applicationId, _creationTime: _applicationTime, ...application } = f.application
  if (application.contextPins.kind !== 'session' || application.assessmentPins.kind !== 'session_application' || f.row.contextPins.kind !== 'session') throw new Error('Expected session bindings')
  const pins = application.contextPins
  const assessmentPins = application.assessmentPins
  const { _id: _contentId, _creationTime: _contentTime, ...content } = (await f.t.run(ctx => ctx.db.get(pins.sessionContentId)))!
  const coldPins = f.row.contextPins
  let head = f.planId
  for (let pass = 2; pass <= 32; pass++) {
    head = await f.t.run(async ctx => {
      const future = (await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', userId).eq('studyPlanRevisionId', head)).take(4)).find(row => row.placementId === 'ordinary-future')!
      return await seedPreDeferralReflow(ctx, head, Date.now(), [future._id])
    })
  }

  const lastPlan = (await f.t.run(ctx => ctx.db.get(head)))!
  const root = (await f.t.run(ctx => ctx.db.get(lastPlan.studyPlanId)))!
  expect(root.reflowAuthority?.ancestors).toHaveLength(32)
  const heavySnapshot = JSON.stringify({ padding: wide })
  for (const id of [...root.reflowAuthority!.ancestors.map(pin => pin.id), head])
    await f.t.run(ctx => ctx.db.patch(id, { resultSnapshot: heavySnapshot }))

  const fixedIds: Id<'studySessions'>[] = []
  for (let start = 0; start < 127; start += 4) await f.t.run(async ctx => {
    for (let i = start; i < Math.min(start + 4, 127); i++) {
      fixedIds.push(await insertLearnSession(ctx, { userId, studyPlanRevisionId: head, primaryObjectiveId: session.primaryObjectiveId,
        status: 'ready', revision: 1, scheduledStartAt: Date.now() - 60_000, scheduledEndAt: Date.now() - 1,
        assessmentPurpose: 'measurement_delayed', assessmentOpportunityId: f.row._id,
        schedulerVersion: 'learn-v2.delayed-delivery.v1', auditReasonCode: wide }))
    }
  })
  const brokenIds: Id<'studySessions'>[] = []
  for (let start = 0; start < 15; start += 4) await f.t.run(async ctx => {
    for (let i = start; i < Math.min(start + 4, 15); i++) {
      const studySessionId = await insertLearnSession(ctx, { ...session, carriedPlanRevisionId: head, auditReasonCode: wide, placementId: `broken-${i}` })
      const sessionContentId = await ctx.db.insert('sessionContent', { ...content, studySessionId, assessmentOpportunityId: undefined })
      const assessmentOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...application,
        delayedCheckId: `wide-broken-${i}`, contextPins: { ...pins, studySessionId, sessionContentId },
        assessmentPins: { ...assessmentPins, rubricDigest: 'mismatched-stress-rubric' } })
      await patchLearnSession(ctx, studySessionId, { assessmentOpportunityId, startedSessionContentId: sessionContentId })
      brokenIds.push(studySessionId)
    }
  })
  for (const id of [f.session._id, coldPins.studySessionId]) await f.t.run(ctx => ctx.db.patch(id, { auditReasonCode: wide }))
  return { f, userId, wide, session, planned, coldPins, head, fixedIds, brokenIds }
}

test('registered session paths stay bounded with maximum fixed inventory and wide carried rows', async () => {
  const { f, wide, session, planned, coldPins, head, fixedIds, brokenIds } = await maximumSessionInventory()
  await f.t.run(async ctx => {
    for (let i = 0; i < 30; i++) await ctx.db.insert('studySessions', { ...planned, studyPlanRevisionId: head,
      status: 'completed', placementId: `completed-wide-session-${i}` })
  })

  expect(await f.t.run(async ctx => (await ctx.db.get(fixedIds[0]!))?.auditReasonCode?.length)).toBe(wide.length)
  const args = { learningVoidId: f.graph.learningVoidId }
  const candidate = { ...args, studySessionId: f.session._id }
  const canvasArgs = { threadId: f.attached.threadId, checkReference: f.row.delayedCheckId }
  const hub = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Journey.listHub, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(hub.value).toMatchObject({ items: [expect.objectContaining({ nextAction: 'mastery' })] })
  const mission = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Journey.getMission, args), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(mission.value?.plan?.sessions).toHaveLength(32)
  expect(mission.value?.plan?.fixedChecks).toHaveLength(128)
  for (const id of brokenIds) expect(mission.value?.plan?.sessions.map(row => row._id)).not.toContain(id)
  const missionDelivery = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2Journey.getMissionDelivery, { ...args, idempotencyKey: 'wide_session_mission_delivery_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(missionDelivery.value).toMatchObject({ value: { nextAction: 'mastery' } })
  const currentMission = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Journey.getCurrentMission, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  const currentDelivery = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2Journey.getCurrentMissionDelivery, { idempotencyKey: 'wide_session_current_mission_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(currentMission.value).toMatchObject({ nextAction: 'mastery' })
  expect(currentDelivery.value).toMatchObject({ value: { nextAction: 'mastery' } })
  const today = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  const pointers = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Today.getCheckPointers, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(today.value).not.toMatchObject({ status: 'blocked', reason: 'today_candidate_limit' })
  expect(today.value).not.toMatchObject({ status: 'blocked', reason: 'today_plan_capacity' })
  expect(pointers.value.status).toBe('available')
  const sessionCandidate = await f.owner.query(async ctx => ({
    value: await ctx.runQuery(api.learnV2Journey.getSessionCandidate, candidate), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(sessionCandidate.value?.status).toBe('in_progress')
  const sessionContent = await f.owner.query(async ctx => ({
    value: await ctx.runQuery(api.learnV2SessionContent.getSessionContent, { studySessionId: f.session._id }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(sessionContent.value).toBeTruthy()
  const contentDelivery = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: f.session._id, idempotencyKey: 'wide_session_content_delivery_12345',
    }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(contentDelivery.value.value).toBeTruthy()
  const addressedCheck = await f.owner.query(async ctx => ({
    value: await ctx.runQuery(api.learnV2Assessments.getAssessmentState, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: f.row._id }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(addressedCheck.value).toBeTruthy()
  const canvas = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnAdaptiveCanvas.getCanvas, canvasArgs), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(canvas.value?.checkReceipt).toBeDefined()
  const canvasDelivery = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...canvasArgs, idempotencyKey: 'wide_session_canvas_delivery_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(canvasDelivery.value.value?.checkReceipt).toBeDefined()
  const canvasAttachment = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: coldPins.studySessionId,
      expectedSessionRevision: coldPins.sessionRevision, idempotencyKey: 'today_surface_post_seal_attach_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(canvasAttachment.value.kind).toBe('attached')
  const coldDiscovery = await f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks, {}), metrics: await ctx.meta.getTransactionMetrics() }))
  expect(coldDiscovery.value.status).toBe('available')

  vi.setSystemTime(f.session.scheduledEndAt! + 1)
  const readBroken = () => f.t.run(ctx => Promise.all(brokenIds.map(id => getLearnSession(ctx, id))))
  const brokenBeforeExpiry = await readBroken()
  const addressedExpiry = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, {
      studySessionId: brokenIds[0]!, expectedSessionRevision: session.revision, idempotencyKey: 'wide_session_addressed_expiry_12345',
    }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(addressedExpiry.value.status).toBe('unavailable')
  expect(await readBroken()).toEqual(brokenBeforeExpiry)
  const bulkExpiry = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, { ...args, idempotencyKey: 'wide_session_bulk_expiry_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(bulkExpiry.value.missedSessionIds).not.toContain(f.session._id)
  expect((await f.t.run(ctx => getLearnSession(ctx, f.session._id)))?.status).toBe('cancelled')
  expect((await f.t.run(ctx => ctx.db.get(f.session._id)))?.status).toBe('cancelled')
  expect(await readBroken()).toEqual(brokenBeforeExpiry)

  await f.t.run(async ctx => {
    for (let i = 30; i < 599; i++) await ctx.db.insert('studySessions', { ...planned, studyPlanRevisionId: head,
      status: 'completed', placementId: `completed-wide-session-${i}` })
  })
  const reflow = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head, expectedPlanRecordRevision: 1,
      idempotencyKey: 'wide_session_reflow_12345' }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(reflow.value).toMatchObject({ successorPlanRevisionId: expect.any(String) })
  expect(reflow.value.preservedSessionIds).not.toContain(f.session._id)
  for (const [endpoint, { metrics }] of Object.entries({ hub, mission, missionDelivery, currentMission, currentDelivery, today, pointers,
    sessionCandidate, sessionContent, contentDelivery, addressedCheck, canvas, canvasDelivery, canvasAttachment, coldDiscovery, addressedExpiry, bulkExpiry, reflow })) {
    expect(metrics.bytesRead.remaining).toBeGreaterThan(0)
    expect(metrics.documentsRead.remaining).toBeGreaterThan(0)
    expect(metrics.databaseQueries.remaining).toBeGreaterThan(0)
    console.info('wide-session-native-budget', endpoint, metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used)
  }
}, 180_000)

const readBudgetCases = [
  'Hub', 'Mission', 'Mission delivery', 'Current Mission', 'Current Mission delivery', 'Today', 'Today pointers',
  'Carry candidate', 'Carry content', 'Carry delivery', 'Study start', 'Canvas', 'Canvas delivery', 'Canvas preparation', 'Canvas start', 'Canvas attachment',
  'Canvas attachment with exhausted document budget', 'Canvas discovery', 'Assessment state', 'Assessment grant',
  'Admission', 'Due work', 'Single expiry', 'Bulk expiry', 'Reflow', 'Reflow after pin release',
] as const

describe('registered endpoints with wide ordinary and fixed sessions', () => {
  let inventory: Awaited<ReturnType<typeof maximumSessionInventory>> | undefined
  let manifest: typeof ADAPTIVE_V2_PILOT_MANIFEST
  let activePolicy: typeof policy
  let now: number
  let ordinaryIds: Id<'studySessions'>[] = []

  beforeAll(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
    vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
    const data = inventory = await maximumSessionInventory()
    const { f, planned, head, wide } = data
    manifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    activePolicy = { ...policy }
    now = Date.now()
    for (let start = 0; start < 599; start += 8) await f.t.run(async ctx => {
      for (let i = start; i < Math.min(start + 8, 599); i++) {
        const id = await ctx.db.insert('studySessions', { ...planned, studyPlanRevisionId: head,
          status: 'ready', placementId: `wide-ordinary-${i}`, auditReasonCode: wide })
        if (i < 15) ordinaryIds.push(id)
      }
    })
  }, 180_000)

  beforeEach(() => {
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, structuredClone(manifest))
    Object.assign(policy, activePolicy)
    vi.setSystemTime(now)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
    vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
  })
  afterAll(() => {
    inventory = undefined
    ordinaryIds = []
  })

  test.each(readBudgetCases)('%s observes the transaction read budget', async endpoint => {
    const { f, userId, head, coldPins, session, brokenIds } = inventory!
    const scope = { learningVoidId: f.graph.learningVoidId }
    const sessionArgs = { studySessionId: f.session._id }
    const canvas = { threadId: f.attached.threadId, checkReference: f.row.delayedCheckId }
    const attachment = { studySessionId: coldPins.studySessionId, expectedSessionRevision: coldPins.sessionRevision,
      idempotencyKey: 'today_surface_post_seal_attach_12345' }
    const check = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: f.row._id }
    const unavailable = { status: 'unavailable', reasonCode: 'evidence_unavailable' }
    const canvasUnavailable = { kind: 'not_admitted', reasonCode: 'assessment_unavailable' }
    if (endpoint === 'Single expiry' || endpoint === 'Bulk expiry') vi.setSystemTime(f.session.scheduledEndAt! + 1)
    if (endpoint === 'Reflow after pin release') await cancelFixtureApplication(f)

    const cases = {
      Hub: () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Journey.listHub, {}), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      Mission: () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Journey.getMission, scope), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Mission delivery': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Journey.getMissionDelivery, { ...scope, idempotencyKey: 'wide_ordinary_mission_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Current Mission': () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Journey.getCurrentMission, {}), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Current Mission delivery': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Journey.getCurrentMissionDelivery, { idempotencyKey: 'wide_ordinary_current_mission_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      Today: () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Today pointers': () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Today.getCheckPointers, {}), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Carry candidate': () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Journey.getSessionCandidate, { ...scope, ...sessionArgs }), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Carry content': () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2SessionContent.getSessionContent, sessionArgs), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Carry delivery': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2SessionContent.getSessionContentDelivery, { ...sessionArgs, idempotencyKey: 'wide_ordinary_carry_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Study start': () => f.owner.mutation(async ctx => {
        for (const id of ordinaryIds) await ctx.db.get(id)
        return { value: await ctx.runMutation(api.learnV2SessionContent.startStudySession, { ...sessionArgs, expectedSessionRevision: session.revision,
          expectedContentRevision: 1, idempotencyKey: 'wide_ordinary_start_study_12345' }), metrics: await ctx.meta.getTransactionMetrics() }
      }),
      Canvas: () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnAdaptiveCanvas.getCanvas, canvas), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Canvas delivery': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnAdaptiveCanvas.getCanvasDelivery, { ...canvas, idempotencyKey: 'wide_ordinary_canvas_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Canvas preparation': () => f.owner.mutation(async ctx => {
        for (const id of ordinaryIds) await ctx.db.get(id)
        return { value: await ctx.runMutation(api.learnAdaptiveCanvas.prepareCanvasSession, { ...attachment, idempotencyKey: 'wide_ordinary_prepare_canvas_12345' }),
          metrics: await ctx.meta.getTransactionMetrics() }
      }),
      'Canvas start': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnAdaptiveCanvas.startCanvasSession, { ...sessionArgs, expectedSessionRevision: 2,
          expectedContentRevision: 1, idempotencyKey: 'started_carry_boundary_12345' }), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Canvas attachment': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnAdaptiveCanvas.attachReadySession, attachment), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Canvas attachment with exhausted document budget': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnAdaptiveCanvas.attachReadySession, attachment, { transactionLimits: { documentsRead: 2 } }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Canvas discovery': () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks, {}), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Assessment state': () => f.owner.query(async ctx => ({
        value: await ctx.runQuery(api.learnV2Assessments.getAssessmentState, check), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Assessment grant': () => f.owner.mutation(async ctx => {
        for (const id of ordinaryIds) await ctx.db.get(id)
        return { value: await ctx.runMutation(api.learnV2Assessments.grantAssessmentDelivery, { ...check, expectedRevision: f.row.revision,
          idempotencyKey: 'wide_ordinary_assessment_grant_12345' }), metrics: await ctx.meta.getTransactionMetrics() }
      }),
      Admission: () => f.owner.mutation(async ctx => {
        for (const id of ordinaryIds) await ctx.db.get(id)
        return { value: await ctx.runMutation(api.learnV2Today.recordCheckPresentation, { assessmentOpportunityId: f.row._id, ledgerRevision: 1 }),
          metrics: await ctx.meta.getTransactionMetrics() }
      }),
      'Due work': () => f.t.mutation(async ctx => {
        for (const id of ordinaryIds) await ctx.db.get(id)
        return { value: await ctx.runMutation(materializeDue, { userId, through: Date.now() }), metrics: await ctx.meta.getTransactionMetrics() }
      }),
      'Single expiry': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: brokenIds[0]!,
          expectedSessionRevision: session.revision, idempotencyKey: 'wide_ordinary_addressed_expiry_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Bulk expiry': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, { ...scope, idempotencyKey: 'wide_ordinary_bulk_expiry_12345' }),
        metrics: await ctx.meta.getTransactionMetrics(),
      })),
      Reflow: () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
          expectedPlanRecordRevision: 1, idempotencyKey: 'wide_ordinary_reflow_12345' }), metrics: await ctx.meta.getTransactionMetrics(),
      })),
      'Reflow after pin release': () => f.owner.mutation(async ctx => ({
        value: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
          expectedPlanRecordRevision: 1, idempotencyKey: 'wide_ordinary_reflow_released_12345' }), metrics: await ctx.meta.getTransactionMetrics(),
      })),
    }
    const missionPrefix = { plan: { incomplete: true, sessions: expect.arrayContaining([expect.objectContaining({ _id: expect.any(String) })]) } }
    const expected = {
      Hub: { status: 'unavailable', items: [expect.objectContaining({ _id: f.row.learningVoidId })] },
      Mission: missionPrefix, 'Mission delivery': { value: missionPrefix },
      'Current Mission': missionPrefix, 'Current Mission delivery': { value: missionPrefix },
      Today: { status: 'blocked', reason: 'today_candidate_limit' }, 'Today pointers': { status: 'available' },
      'Carry candidate': { status: 'in_progress' }, 'Carry content': { _id: f.contentId },
      'Carry delivery': { value: { _id: f.contentId } }, 'Study start': unavailable,
      Canvas: { checkReceipt: { reference: f.row.delayedCheckId } },
      'Canvas delivery': { value: { checkReceipt: { reference: f.row.delayedCheckId } } },
      'Canvas start': { kind: 'attached', replayed: true }, 'Canvas preparation': canvasUnavailable, 'Canvas attachment': { kind: 'attached' },
      'Canvas attachment with exhausted document budget': canvasUnavailable,
      'Canvas discovery': { status: 'available' }, 'Assessment state': { status: 'unavailable', reasonCodes: ['flow_mismatch'] },
      'Assessment grant': { status: 'unavailable', reasonCodes: ['assessment_unavailable'] }, Admission: { status: 'unavailable' },
      'Due work': { status: 'unavailable', complete: false }, 'Single expiry': unavailable, 'Bulk expiry': unavailable,
      Reflow: { status: 'unavailable', reasonCode: 'live_measurement_work' }, 'Reflow after pin release': unavailable,
    }
    const { value, metrics } = await cases[endpoint]()
    if (expected[endpoint] === null) expect(value).toBeNull()
    else expect(value).toMatchObject(expected[endpoint]!)
    const { bytesRead, documentsRead, databaseQueries, documentsWritten } = metrics
    expect(bytesRead.remaining).toBeGreaterThan(0)
    expect(documentsRead.remaining).toBeGreaterThan(0)
    expect(databaseQueries.remaining).toBeGreaterThan(0)
    if (endpoint === 'Canvas attachment with exhausted document budget') expect(documentsRead.used).toBeLessThan(2)
    if (['Study start', 'Canvas preparation', 'Admission', 'Assessment grant', 'Due work', 'Bulk expiry', 'Reflow', 'Reflow after pin release'].includes(endpoint))
      expect(documentsWritten.used).toBe(0)
    console.info('wide-ordinary-native-budget', endpoint, bytesRead.used, documentsRead.used, databaseQueries.used)
  }, 30_000)
})
