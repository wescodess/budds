import { anyApi, type ApiFromModules } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { prepareMeasurementFamilyFixture } from '../tests/fixtures/learn-v2-measurement/family'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../shared/learn-v2-assessment-disclosure'
import type { LearnScorerBinding } from '../shared/learn-v2-measurement'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { learnMeasurementProtocolSchema } from './lib/learnV2MeasurementAssignment'
import { MEASUREMENT_HARNESS_VERSION, equalGroupsFamilyRenderer, measurementDigest, measurementItemAdapters } from './lib/learnV2MeasurementItems'
import { instructionalReservationSemanticAdapter } from './lib/learnV2ArtifactLineage'
import {
  EQUAL_GROUPS_RENDERER, EQUAL_GROUPS_SOURCE, renderEqualGroupsCheck, renderEqualGroupsSession,
} from './lib/learnV2EqualGroupsPack'
import { compareLearnSeparation, SEPARATION_POLICY, type SeparationCheck, type SeparationSource } from './lib/learnV2SeparationPolicy'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'

const policy = vi.hoisted(() => ({ enabled: true, protocol: null as unknown, scorer: null as unknown }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const actual = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return policy.enabled }, get delivery() { return policy.enabled },
    get scoring() { return policy.enabled }, get enrollment() { return policy.enabled } } }
})
vi.mock('./lib/learnV2MeasurementAssignment', async original => ({
  ...await original<typeof import('./lib/learnV2MeasurementAssignment')>(),
  getFrozenLearnMeasurementProtocol: () => policy.protocol,
}))
vi.mock('./lib/learnV2MeasurementScorerInventory', () => ({ getLearnMeasurementScorer: async () => policy.scorer }))

const commands = (anyApi as unknown as ApiFromModules<{ learnV2MeasurementItems: typeof import('./learnV2MeasurementItems') }>).learnV2MeasurementItems
const measurement = (anyApi as unknown as ApiFromModules<{ learnV2Measurement: typeof import('./learnV2Measurement') }>).learnV2Measurement
const identity = deliveryIdentity
const userId = identity.tokenIdentifier
const now = 1_800_000_000_001
const manifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
const numericBinding = { kind: 'deterministic', engineVersion: 'equal-groups.exact.v1', thresholdVersion: 'equal-groups.threshold.v1',
  thresholdPercent: 80, transitionVersion: 'learn-v2.mastery-transition.v1' } as const satisfies LearnScorerBinding

beforeEach(() => {
  policy.enabled = true
  policy.protocol = null
  policy.scorer = null
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Synthetic transport lost the response after dispatch') }))
})
afterEach(() => {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, manifest)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function pilot(lossFixture = false, labels = 'ABC', teachFirst = false) {
  let scoringBinding: LearnScorerBinding = numericBinding
  if (lossFixture) {
    const definition = { configurationId: 'separation.synthetic.v1', configurationVersion: 'separation.synthetic.v1',
      kind: 'measurement_rubric' as const, requestedModel: 'synthetic/model', endpoint: null,
      identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model',
        family: 'synthetic', snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
    const saved = await sealLearnScorerConfiguration(definition)
    const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1',
      configurations: [{ definition, expectedDigest: saved.binding.configurationDigest }], legacyAllowlist: [], prospectiveConfigurationId: null })
    policy.scorer = { registry, saved }
    scoringBinding = saved.binding
    vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
    for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true,
      startsAt: new Date(now - 86_400_000).toISOString(), endsAt: new Date(now + 40 * 86_400_000).toISOString(),
      cohort: { ...manifest.cohort, subjectHashes: [await measurementDigest(['adaptive-v2-pilot-cohort.v1', userId])] },
      modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
      productControls: { ...manifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
      rollback: { ...manifest.rollback, ownerSubjectHash: await measurementDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', userId]) } })
  }
  policy.protocol = learnMeasurementProtocolSchema.parse({ ...syntheticDeliveryProtocol(now, lossFixture), scoringBinding })
  const f = await prepareMeasurementFamilyFixture(scoringBinding, { identity, adapters: false, equalGroups: true, rubric: lossFixture, reserve: labels.includes('D') })
  const { t, graph } = f
  const candidate = renderEqualGroupsSession(graph.sourceSnapshotId)
  const publish = async (teaching?: typeof candidate, studySessionId = graph.studySessionId) => {
    if (teaching) return await publishDeliveryTeaching({ t, graph: { ...graph, studySessionId } }, undefined, teaching)
    const result = await t.mutation(internal.learnV2SessionContent.publishPilotLesson, { tokenIdentifier: userId, studySessionId, expectedSessionRevision: 1 })
    return result.sessionContentId
  }
  if (teachFirst) await publish()
  const { begun, args } = await f.begin(teachFirst ? 2 : 1)
  const members = [...labels].map(label => {
    const form = renderEqualGroupsCheck(label, lossFixture)!
    return { ...form, scoringBinding, claims: form.claims.map(claim => ({ ...claim, supports: [graph.support] })) }
  })
  vi.spyOn(measurementItemAdapters, 'sourceKey').mockImplementation(async ({ member }) => ({
    decision: 'pass', coverage: 'complete', coveredParts: member.claims.map(claim => claim.part),
  }))
  vi.spyOn(measurementItemAdapters, 'equivalence').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
  vi.spyOn(measurementItemAdapters, 'harness').mockImplementation(async pins => ({
    version: MEASUREMENT_HARNESS_VERSION, evidenceStatus: 'offline_contract_only', artifactDigest: await measurementDigest(pins.itemDigest),
    itemDigest: pins.itemDigest, scoringDigest: pins.scoringDigest, sourceKeyDigest: pins.sourceKeyDigest,
    checks: { sourceKeyProof: true, wrong: true, partial: true, injection: true, scorer: true },
  }))
  const stage = async (lease = args) => {
    const staged = await t.mutation(commands.generateFamilyCandidates, lease)
    if (!('revision' in staged)) throw new Error(JSON.stringify(staged))
    return { ...lease, expectedRevision: staged.revision }
  }
  const validate = async (lease = args) => t.mutation(commands.validateFamily, await stage(lease))
  const reserve = async (lease = args) => {
    const validated = await validate(lease)
    if (validated.status !== 'validated') throw new Error(JSON.stringify(validated))
    expect(await t.mutation(commands.publishFamily, { ...lease, expectedRevision: validated.revision })).toMatchObject({ status: 'published' })
  }
  const proofs = () => t.run(ctx => ctx.db.query('learnSeparationProofs').withIndex('by_userId', q => q.eq('userId', userId)).take(129))
  const practiceBindings = () => t.run(ctx => ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', userId)).take(3))
  return { ...f, begun, args, candidate, members, stage, validate, reserve, publish, proofs, practiceBindings }
}

type Pilot = Awaited<ReturnType<typeof pilot>>
async function openTodayCold(f: Pilot, studySessionId = f.graph.studySessionId, seal = true) {
  const enrolled = await f.owner.mutation(measurement.enrollProspect, { studySessionId, familyId: f.begun.familyId, entryPoint: 'today' })
  expect(enrolled).toMatchObject({ status: 'admitted' })
  const cold = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique())
  if (!cold) throw new Error('Expected enrolled cold check')
  const opened = await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'equal_groups_cold_start_123456' })
  if (opened.status !== 'assessment' || opened.deliveryGrant?.status !== 'granted') throw new Error(JSON.stringify(opened))
  if (!seal) return { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: cold._id }
  const receipt = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
    submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'equal_groups_cold_answer_123456',
      response: { target: { assessmentOpportunityId: cold._id }, expectedRevision: opened.deliveryGrant.revision,
        payload: { kind: 'numeric', value: 26, unit: 'items' } },
    },
  })
  if (receipt.kind !== 'accepted') throw new Error(JSON.stringify(receipt))
  return { assessmentOpportunityId: cold._id, version: LEARN_V2_POST_SEAL_TEACHING_VERSION }
}

test('reserve first publishes exact proofs for the whole pack lesson and opens its first practice', async () => {
  const f = await pilot(false, 'ABCD')
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  await f.reserve()
  expect(await f.proofs()).toEqual([])
  const contentId = await f.publish()
  expect(await f.publish()).toBe(contentId)
  const proofs = await f.proofs()
  expect(proofs).toHaveLength(40)
  expect(proofs.every(row => row.pilotSpaceId === f.graph.learningVoidId && row.coverage === 'complete'
    && row.inventory.items.length === 4 && row.policy.policyVersion === SEPARATION_POLICY.policyVersion)).toBe(true)
  const reference = await openTodayCold(f)
  expect(await f.practiceBindings()).toEqual([])
  const result = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(result).toMatchObject({ status: 'available', feedback: null, lesson: null, practice: { tier: 'T0', prompt: f.candidate.blocks[5]!.content } })
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toEqual(result)
  expect(await f.practiceBindings()).toHaveLength(1)
  expect(await f.proofs()).toEqual(proofs)
  expect(fetch).not.toHaveBeenCalled()
})

test('teach first receives exact proof at the reservation commit and can open practice', async () => {
  const f = await pilot(false, 'ABC', true)
  expect(await f.proofs()).toEqual([])
  await f.reserve()
  const proofs = await f.proofs()
  expect(proofs).toHaveLength(30)
  expect(new Set(proofs.map(row => row.inventory.digest)).size).toBe(1)
  expect(proofs.every(row => row.inventory.lineages.length === 10 && row.inventory.items.length === 3)).toBe(true)
  const reference = await openTodayCold(f)
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toMatchObject({
    status: 'available', practice: { prompt: f.candidate.blocks[5]!.content },
  })
  expect(fetch).not.toHaveBeenCalled()
})

async function attachPilotCanvas() {
  const f = await pilot(true)
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
  })
  await f.reserve()
  const contentId = await f.publish()
  expect(await f.t.run(ctx => ctx.db.get(contentId))).not.toHaveProperty('providerModel')
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2 }
  const prepared = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { ...request,
    idempotencyKey: 'equal_groups_prepare_canvas_123456' })
  if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared))
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { ...request, idempotencyKey: 'equal_groups_attach_canvas_123456' })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  return { f, attached }
}

test('Canvas can open its first practice after a lost scoring response before attempt commit', async () => {
  const { f, attached } = await attachPilotCanvas()
  const thread = { threadId: attached.threadId, activityId: attached.activityId }
  await expect(f.owner.query(internal.learnAdaptiveActivities.replayActivityPlan, { activityId: thread.activityId })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.query(internal.learnAdaptiveEvidence.getActivityEvidence, { activityId: thread.activityId })).rejects.toThrow('pilot_space_generation_off')
  const cold = await f.t.run(async ctx => (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(4))
    .find(row => row.purpose.kind === 'measurement_cold'))
  if (cold?.contextPins.kind !== 'session') throw new Error('Expected Canvas-bound cold check')
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { ...thread, studySessionId: cold.contextPins.studySessionId,
    expectedRevision: 1, expectedSessionRevision: 3, response: '26 items', confidence: 3, idempotencyKey: 'equal_groups_canvas_answer_123456' })
  if (sealed.kind !== 'accepted') throw new Error(JSON.stringify(sealed))
  expect(await f.practiceBindings()).toEqual([])
  const score = { ...thread, submissionId: sealed.submissionId, idempotencyKey: 'equal_groups_lost_score_123456' }
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await f.owner.action(api.learnAdaptive.submitResponse, score)).toMatchObject({ kind: 'blocked', code: 'reconciliation_required', retryable: false })
  }
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(await f.t.run(ctx => ctx.db.query('masteryAttempts').take(1))).toEqual([])
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'reconciliation_required', submissionId: sealed.submissionId })
  const reference = { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: cold._id }
  const read = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: thread.threadId })
  const delivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId: thread.threadId, idempotencyKey: 'equal_groups_canvas_delivery_123456' })
  for (const value of [read, delivery]) {
    expect(JSON.stringify(value)).toContain('"state":"result_unconfirmed"')
    expect(JSON.stringify(value)).toContain('"postSealReference"')
  }
  const result = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(result).toMatchObject({ status: 'available', feedback: null, lesson: null,
    availability: { feedback: 'scoring_pending', practice: { status: 'available' } }, practice: { prompt: f.candidate.blocks[5]!.content } })
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toEqual(result)
  expect(await f.practiceBindings()).toHaveLength(1)
  expect(fetch).toHaveBeenCalledTimes(1)
})

test.each(['prompt', 'stimulus', 'key', 'renamed', 'addition', 'subtotal', 'split', 'unreviewed'] as const)(
  'lesson publication rolls back for %s', async kind => {
    const f = await pilot()
    await f.reserve()
    const check = f.members[0]!
    const content = { prompt: check.prompt, stimulus: check.declaredStimulus, key: 'Twenty-seven items', renamed: 'Nine bowls hold three pebbles apiece.',
      addition: '9 plus 9 plus 9', subtotal: 'The subtotal is 27 items.', split: 'There are 9 per group.', unreviewed: 'An additional unreviewed instruction.' }
    const candidate = structuredClone(f.candidate)
    candidate.blocks[kind === 'split' ? 9 : 4]!.content = content[kind]
    await expect(f.publish(candidate)).rejects.toThrow(/instructional_case_reserved|instructional_holdout_unknown/)
    expect(await f.proofs()).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('sessionContent').take(1))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('learnArtifactLineages').take(1))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toMatchObject({ status: 'planned' })
  },
)

test('the inherited content writer refuses a non-pack lesson in the pilot', async () => {
  const f = await pilot()
  await expect(f.publish({ ...f.candidate, generatorVersion: 'unreviewed.fixture.v1' })).rejects.toThrow('pilot_space_generation_off')
  expect(await f.t.run(ctx => ctx.db.query('sessionContent').take(1))).toEqual([])
  await f.reserve()
  expect(await f.proofs()).toEqual([])
})

test('a rendered sample with fixture source acceptance cannot reserve outside the test runtime', async () => {
  const f = await pilot()
  vi.stubEnv('NODE_ENV', 'production')
  expect(await f.t.mutation(commands.generateFamilyCandidates, f.args)).toMatchObject({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  expect(await f.proofs()).toEqual([])
})

test('Equal Groups cannot reserve its forms in an ordinary Void', async () => {
  const f = await pilot()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, adapters: false, fixtureKey: '-ordinary', test: f.t })
  const { args } = await ordinary.begin()
  vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({ generatorVersion: EQUAL_GROUPS_RENDERER, members: f.members })
  expect(await f.t.mutation(commands.generateFamilyCandidates, args)).toMatchObject({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_usageClass', q =>
    q.eq('userId', userId).eq('usageClass', 'measurement_reserved')).take(1))).toEqual([])
})

test('a fresh family revision reserves the same cases after lesson publication supersedes its lease', async () => {
  const f = await pilot()
  const staged = await f.stage()
  await f.publish()
  await expect(f.t.mutation(commands.validateFamily, staged)).rejects.toThrow('pins_mismatch')
  expect(await f.proofs()).toEqual([])
  const retry = await f.begin(2, 2)
  await f.reserve(retry.args)
  const manifest = await f.t.query(commands.getValidatedFamily, { tokenIdentifier: userId, familyId: retry.begun.familyId })
  const previousItems = await f.t.run(ctx => ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
    q.eq('userId', userId).eq('familyId', f.begun.familyId).eq('familyRevision', 1)).take(4))
  expect(manifest.members.map(member => member.pins.caseId)).toEqual(previousItems.map(item => item.caseId))
  expect(previousItems.every(item => item.status !== 'published')).toBe(true)
  const proofs = await f.proofs()
  expect(proofs).toHaveLength(30)
  expect(proofs.every(proof => proof.check.familyId === retry.begun.familyId && proof.check.familyRevision === 2)).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
})

test('oversized stored items quarantine the family when the typed comparison exhausts its read budget', async () => {
  const f = await pilot(false, 'ABCD')
  const staged = await f.stage()
  await f.t.run(async ctx => {
    const items = await ctx.db.query('learnMeasurementItems').withIndex('by_userId', q => q.eq('userId', userId)).take(4)
    expect(items).toHaveLength(4)
    for (const item of items) await ctx.db.patch(item._id, { inputDigest: 'x'.repeat(800 * 1024) })
  })
  expect(await f.t.mutation(commands.validateFamily, staged)).toEqual({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  const job = await f.t.run(ctx => ctx.db.get(f.begun.jobId))
  expect(job).toMatchObject({ status: 'blocked', terminalReason: 'comparison_coverage_unknown' })
  expect(job).not.toHaveProperty('checkpoint')
  expect(job).not.toHaveProperty('leaseToken')
  expect(await f.proofs()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementValidations').take(1))).toEqual([])
})

test('a staged row exceeding the write cap blocks generation before it writes any cases or items', async () => {
  const f = await pilot(false, 'ABCD')
  await f.t.run(ctx => ctx.db.patch(f.begun.jobId, { inputDigest: 'x'.repeat(800 * 1024) }))
  expect(await f.t.mutation(commands.generateFamilyCandidates, f.args)).toEqual({ status: 'quarantined', reasonCode: 'item_payload_limit' })
  await f.t.run(async ctx => {
    expect(await ctx.db.query('learnAssessmentCases').take(1)).toEqual([])
    expect(await ctx.db.query('learnMeasurementItems').take(1)).toEqual([])
    expect(await ctx.db.query('learnMeasurementScoringSpecs').take(1)).toEqual([])
  })
})

test('check key drift takes precedence over an apparent collision at family validation', async () => {
  const f = await pilot(false, 'ABC', true)
  const key = f.members[0]!.privateScoring
  if (key.kind !== 'numeric') throw new Error('Expected a numeric key')
  key.expected = 6
  vi.spyOn(equalGroupsFamilyRenderer, 'render').mockResolvedValue({ generatorVersion: EQUAL_GROUPS_RENDERER, members: f.members })
  expect(await f.validate()).toEqual({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  expect(await f.proofs()).toEqual([])
})

test('direct lesson delivery requires the current publication and all pairs, including hidden blocks', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'test-only-lesson-delivery-signing')
  const f = await pilot(false, 'ABCD')
  await f.reserve()
  const contentId = await f.publish()
  await openTodayCold(f)
  const args = { studySessionId: f.graph.studySessionId }
  const delivery = { ...args, idempotencyKey: 'pilot_lesson_delivery_123456' }
  const lesson = (await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, delivery)).value
  expect(lesson).toMatchObject({ blocks: expect.arrayContaining([expect.objectContaining({ content: f.candidate.blocks[1]!.content })]) })
  await expect(f.owner.query(api.learnV2SessionContent.getSessionContent, args)).rejects.toThrow('help_delivery_required')
  const hidden = await f.t.run(async ctx => {
    const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', contentId)).take(11)
    return blocks.find(block => block.kind === 'worked_example')!._id
  })
  const proof = (await f.proofs()).find(row => row.teaching.artifactId === hidden)!
  await f.t.run(ctx => ctx.db.delete(proof._id))
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, args)).toMatchObject({ blocks: [] })
  expect(await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, delivery)).toMatchObject({ value: { blocks: [] } })
  expect(fetch).not.toHaveBeenCalled()
})

test('post-seal teaching, citation, practice and help recheck an unused form', async () => {
  const f = await pilot(false, 'ABCD')
  await f.reserve()
  await f.publish()
  const reference = await openTodayCold(f)
  const cold = (await f.t.run(ctx => ctx.db.get(reference.assessmentOpportunityId)))!
  expect(await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
    version: 'learn-v2.public-api.v1', submissionId: cold.submissionId!, idempotencyKey: 'pilot_exact_score_123456',
  })).toMatchObject({ status: 'scored' })
  const first = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(first).toMatchObject({ status: 'available', feedback: expect.any(Object), lesson: expect.any(Object), practice: expect.any(Object) })
  if (first.status !== 'available' || !first.practice || !first.lesson?.citations[0]) throw new Error('Expected proof-bound practice and a citation')
  const citation = { postSealReference: reference, sourceRef: first.lesson.citations[0].sourceRef }
  const help = { ...reference, kind: 'hint' as const, target: { responseSlotId: first.practice.responseSlotId },
    expectedRevision: first.practice.revision, idempotencyKey: 'pilot_postseal_hint_123456' }
  expect(await f.owner.query(api.learnV2PostSealTeaching.getPostSealCitationSource, citation)).toMatchObject({ status: 'available' })
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, help)).toMatchObject({ status: 'authorized' })
  const reserve = await f.t.run(ctx => ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
    q.eq('userId', userId).eq('familyId', f.begun.familyId).eq('familyRevision', 1).eq('formLabel', 'D')).unique())
  const unused = (await f.proofs()).find(row => row.check.itemId === reserve?._id)!
  await f.t.run(ctx => ctx.db.delete(unused._id))
  const replay = await f.owner.query(api.learnV2Assessments.getPostSealTeaching, reference)
  expect(replay).toMatchObject({ status: 'unavailable' })
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toMatchObject({ status: 'unavailable' })
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.publishFeedback, reference)).toMatchObject({ status: 'unavailable' })
  expect(await f.owner.query(api.learnV2PostSealTeaching.getPostSealCitationSource, citation)).toMatchObject({ status: 'unavailable' })
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, help)).toMatchObject({ status: 'denied' })
  expect(fetch).not.toHaveBeenCalled()
})

test('legacy previews, course starts and offline copies are refused at the pilot boundary', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  expect(space).toMatchObject({ objectiveId: f.graph.objectiveId, reasonCode: 'pilot_space_generation_off', offlineReplay: false })
  const outsideFolder = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const { courseId } = await f.owner.mutation(api.courses.create, { folderId: outsideFolder, title: 'Ordinary course', sourceType: 'web-only' })
  const { first, cached } = await f.t.run(async ctx => {
    await ctx.db.patch(courseId, { status: 'ready', folderId: space.folderId })
    await ctx.db.patch(f.graph.studyPlanRevisionId, { inputSnapshot: 'PRIVATE-PILOT-PLAN' })
    const section = { courseId, userId, title: 'PRIVATE-PILOT-COURSE', knowledgeType: 'factual' as const, masteryLevel: 'new' as const, contentBlocks: [] }
    const first = await ctx.db.insert('courseSections', { ...section, order: 0, status: 'locked' })
    const cached = await ctx.db.insert('courseSections', { ...section, order: 1, status: 'completed', offlineAvailable: true,
      contentBlocks: [{ type: 'text', order: 0, content: 'PRIVATE-PILOT-CACHE' }] })
    await ctx.db.insert('reviewItems', { userId, courseId, sectionId: cached, prompt: 'PRIVATE-PILOT-REVIEW', answer: 'Private answer',
      easeFactor: 2.5, interval: 1, repetitions: 0, nextReviewDate: '2000-01-01', flagged: false, createdAt: now })
    return { first, cached }
  })
  const denied = 'pilot_space_generation_off'
  await expect(f.owner.query(api.learnV2Plans.getPlanPreview, { studyPlanRevisionId: f.graph.studyPlanRevisionId })).rejects.toThrow(denied)
  await expect(f.owner.query(api.learnV2Journey.getMission, { learningVoidId: space.learningVoidId })).rejects.toThrow(denied)
  expect(await f.owner.query(api.learnV2Journey.getCurrentMission, {})).toBeNull()
  await expect(f.owner.mutation(api.courses.startCourse, { courseId })).rejects.toThrow(denied)
  expect(await f.t.run(ctx => ctx.db.get(first))).toMatchObject({ status: 'locked' })
  expect(await f.t.run(ctx => ctx.db.query('tasks').withIndex('by_userId_and_folderId', q => q.eq('userId', userId).eq('folderId', space.folderId)).take(1))).toEqual([])
  await expect(f.owner.query(api.courseSections.getOfflineCachePayload, { sectionId: cached })).rejects.toThrow(denied)
  await expect(f.owner.mutation(api.courseSections.getOfflineCachePayloadDelivery, { sectionId: cached, idempotencyKey: 'stale_pilot_cache_123456' })).rejects.toThrow(denied)
  expect(await f.owner.query(api.reviewItems.listDueWithContext, {})).toEqual([])
  policy.enabled = false
  expect(await f.owner.query(api.reviewItems.listDueForUser, {})).toEqual([])
  policy.enabled = true
  const authorizationId = await authorizeExport(f.owner)
  for (const collection of ['studyPlanRevisions', 'sessionContent', 'sessionContentBlocks', 'courseSections'] as const) {
    const page = await f.owner.query(api.dataExport.getUserDataPage, { collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 } })
    expect(page.page).toEqual([])
  }
  const proofPage = await f.owner.query(api.dataExport.getUserDataPage, { collection: 'learnSeparationProofs', authorizationId, paginationOpts: { cursor: null, numItems: 1 } })
  expect(proofPage.page).toMatchObject([{ decision: 'pass', coverage: 'complete' }])
  expect(proofPage.page[0]).not.toHaveProperty('teaching')
  expect(fetch).not.toHaveBeenCalled()
})

test('an active pilot rejects generation, notes and uploads in its folder while ordinary generation works', async () => {
  const f = await pilot()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  await f.reserve()
  const contentId = await f.publish()
  await openTodayCold(f, f.graph.studySessionId, false)
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const quiz = { title: 'Ordinary science', questions: [{ order: 0, type: 'free-response' as const, question: 'What is evaporation?', correctAnswer: 'Liquid changes into a gas.' }] }
  const help = { version: 'learn-v2.help-admission.v1' as const, kind: 'chat' as const, idempotencyKey: 'pilot_chat_123456' }
  const publicationJob = await f.t.run(async ctx => (await ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q =>
    q.eq('userId', userId).eq('idempotencyKey', `pilot-lesson:${f.graph.studySessionId}`)).unique())!)
  await expect(f.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
    tokenIdentifier: userId, jobId: publicationJob._id, expectedRevision: publicationJob.revision,
  })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.quizzes.createWithQuestions, { ...quiz, folderId: space.folderId })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.flashcardRooms.createRoom, { title: 'Blocked cards', folderId: space.folderId })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.conversations.createConversation, { folderId: space.folderId, title: 'Blocked conversation' })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.documents.createDocumentFromText, { folderId: space.folderId, filename: 'note.txt', text: 'Learner note' })).rejects.toThrow('pilot_space_generation_off')
  expect(await f.owner.mutation(api.learnV2Assistance.admitHelp, { ...help, scope: { references: [{ kind: 'folder', id: space.folderId }] } }))
    .toMatchObject({ status: 'denied', reasonCode: 'pilot_space_generation_off' })
  expect(await f.owner.mutation(api.learnV2Assistance.admitHelp, { ...help, scope: { references: [{ kind: 'folder', id: folderId }] } }))
    .toMatchObject({ status: 'ordinary' })
  const { quizId } = await f.owner.mutation(api.quizzes.createWithQuestions, { ...quiz, folderId })
  expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toMatchObject({ quiz: { title: quiz.title } })
  policy.enabled = false
  expect(await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: space.learningVoidId })).toBeNull()
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.studySessionId })).toBeNull()
  expect(await f.t.run(ctx => ctx.db.get(contentId))).toMatchObject({ status: 'published' })
  expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toMatchObject({ quiz: { title: quiz.title } })
  expect(fetch).not.toHaveBeenCalled()
})

test.each(['missing', 'superseded', 'purged', 'disabled'] as const)('first practice fails closed when its proof is %s', async failure => {
  const f = await pilot()
  await f.reserve()
  const contentId = await f.publish()
  const reference = await openTodayCold(f)
  if (failure === 'missing') {
    await f.t.run(async ctx => {
      for (const proof of await ctx.db.query('learnSeparationProofs').take(33)) await ctx.db.delete(proof._id)
    })
  } else if (failure === 'superseded') {
    await f.t.run(ctx => ctx.db.patch(contentId, { status: 'superseded' }))
  } else if (failure === 'purged') {
    await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId, sourceIdentityId: f.graph.sourceIdentityId })
  } else {
    policy.enabled = false
  }
  const result = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(result.status === 'unavailable' || result.practice === null).toBe(true)
  expect(await f.practiceBindings()).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
})

test('a persisted pair cannot replay practice after the sealed cold grant is deleted', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const reference = await openTodayCold(f)
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toMatchObject({
    status: 'available', practice: { prompt: f.candidate.blocks[5]!.content },
  })
  await f.t.run(async ctx => {
    const cold = await ctx.db.get(reference.assessmentOpportunityId)
    if (!cold?.deliveryGrantId) throw new Error('Expected saved cold grant')
    await ctx.db.delete(cold.deliveryGrantId)
  })
  const result = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(result.status === 'unavailable' || result.practice === null).toBe(true)
  expect(await f.practiceBindings()).toHaveLength(1)
  expect(await f.proofs()).toHaveLength(30)
})

test('the policy rejects concrete overlaps and restricted origins, and abstains on unsupported inputs', async () => {
  const source: SeparationSource = { snapshotId: 'snapshot', excerptId: 'excerpt', revision: 1, recordRevision: 1,
    sourceRevision: EQUAL_GROUPS_SOURCE.revision, contentHash: await measurementDigest(EQUAL_GROUPS_SOURCE.text),
    text: EQUAL_GROUPS_SOURCE.text, locator: EQUAL_GROUPS_SOURCE.locator }
  const check: SeparationCheck = { ...renderEqualGroupsCheck('A')!, rendererVersion: EQUAL_GROUPS_RENDERER, scoringBinding: numericBinding, source }
  const projection = () => ({ kind: 'session' as const, origin: 'original' as const, sources: [source], candidate: renderEqualGroupsSession(source.snapshotId) })
  expect(compareLearnSeparation({ teaching: [projection()], checks: [check] })).toEqual({ decision: 'pass', coverage: 'complete' })
  expect(compareLearnSeparation({ teaching: [{ ...projection(), origin: 'restricted' }], checks: [check] }).decision).toBe('reject')
  for (const text of ['Three buckets of nine bolts.', 'Nine buckets of three bolts.', '9 + 9 + 9', 'Twenty-seven units in subtotal.', check.referenceSolution]) {
    const teaching = projection()
    teaching.candidate.blocks[0]!.content = text
    expect(compareLearnSeparation({ teaching: [teaching], checks: [check] }).decision, text).toBe('reject')
  }
  const split = projection()
  split.candidate.blocks[0]!.content = 'Nine in each group.'
  expect(compareLearnSeparation({ teaching: [split], checks: [check] }).decision).toBe('reject')
  const badKey = structuredClone(check)
  if (badKey.privateScoring.kind !== 'numeric') throw new Error('Expected numeric key')
  badKey.privateScoring.expected = 29
  expect(compareLearnSeparation({ teaching: [projection()], checks: [badKey] })).toEqual({ decision: 'unknown', coverage: 'unknown' })
  expect(compareLearnSeparation({ teaching: [{ ...projection(), sources: [] }], checks: [check] }).decision).toBe('unknown')
  expect(compareLearnSeparation({ teaching: [projection()], checks: [check, check] }).decision).toBe('reject')
})


test('pilot Canvas deletion is owner-scoped and the folder cascade detaches history before removing its thread', async () => {
  const { f, attached } = await attachPilotCanvas()
  const threadId = attached.threadId
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const cold = await f.t.run(async ctx => (await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId', q => q.eq('userId', userId)).take(4)).find(row => row.purpose.kind === 'measurement_cold'))
  if (cold?.contextPins.kind !== 'session') throw new Error('Expected Canvas-bound cold check')
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    threadId, activityId: attached.activityId, studySessionId: cold.contextPins.studySessionId,
    expectedRevision: 1, expectedSessionRevision: 3, response: '26 items', confidence: 3,
    idempotencyKey: 'pilot_delete_canvas_answer_123456',
  })).toMatchObject({ kind: 'accepted' })

  await expect(f.t.withIdentity({ tokenIdentifier: 'another-owner' })
    .mutation(api.learnAdaptive.requestThreadDeletion, { threadId })).rejects.toThrow()
  policy.enabled = false
  await f.owner.mutation(api.folders.deleteFolder, { id: space.folderId })
  await f.t.mutation(internal.learnV2Retention.deleteFolderFoundation, { userId, folderId: space.folderId })
  const job = await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId })
  expect(job).toMatchObject({ status: 'queued' })
  await f.t.mutation(internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId: job.jobId })
  const retained = await f.t.run(ctx => ctx.db.get(cold._id))
  expect(retained?.contextPins).toMatchObject({ kind: 'session' })
  expect(retained?.contextPins).not.toHaveProperty('canvas')
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  await f.t.run(async ctx => {
    expect(await ctx.db.get(threadId)).toBeNull()
    expect(await ctx.db.get(space.learningVoidId)).toBeNull()
    expect(await ctx.db.get(space.folderId)).toBeNull()
  })
  expect(fetch).not.toHaveBeenCalled()
})

test('Hub and current mission retain all 32 ordinary Voids when a pilot also exists', async () => {
  const f = await pilot()
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const ids = await f.t.run(async ctx => {
    const ids = []
    for (let i = 0; i < 32; i++) ids.push(await ctx.db.insert('learningVoids', {
      userId, folderId, title: `Ordinary Void ${i + 1}`, status: 'draft', revision: 1, createdAt: now, updatedAt: now,
    }))
    return ids.reverse()
  })
  expect((await f.owner.query(api.learnV2Journey.listHub, {})).items.map(row => row._id)).toEqual(ids)
  expect(await f.owner.query(api.learnV2Journey.getCurrentMission, {})).toMatchObject({ learningVoid: { _id: ids[0] } })
  expect(await f.owner.mutation(api.learnV2Journey.getCurrentMissionDelivery, { idempotencyKey: 'ordinary_hub_capacity_123456' }))
    .toMatchObject({ value: { learningVoid: { _id: ids[0] } } })
})

test.each([false, true])('section finalization and offline download enforce indirect pilot scope with responses %s', async (enabled) => {
  const f = await pilot()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const { courseId } = await f.owner.mutation(api.courses.create, { folderId, title: 'Ordinary course', sourceType: 'web-only' })
  const { sectionId, audioId } = await f.t.run(async ctx => {
    const sectionId = await ctx.db.insert('courseSections', { courseId, userId, title: 'Ordinary section', order: 0,
      status: 'completed', knowledgeType: 'factual', masteryLevel: 'new', contentBlocks: [] })
    const audioId = await ctx.db.insert('audioOverviews', { userId, folderId: space.folderId, title: 'Pilot audio', turns: [], status: 'ready',
      voiceProfile: { hostA: 'a', hostB: 'b' }, totalDurationMs: 0 })
    return { sectionId, audioId }
  })
  policy.enabled = enabled
  const download = { sectionId, courseId, folderId }
  const payload = await f.owner.query(api.courseSections.getOfflineCachePayload, download)
  expect(payload).toMatchObject({ sectionId, courseId, scope: { folderId, kind: 'ordinary' } })
  expect(await f.owner.query(api.courseSections.getOfflineCachePayload, { ...download, folderId: await f.owner.mutation(api.folders.createFolder, { name: 'Other folder' }) })).toBeNull()
  await expect(f.owner.mutation(api.courseSections.finalizeSectionGeneration, { sectionId, audioEntityId: String(audioId) }))
    .rejects.toThrow('pilot_space_generation_off')
  await f.t.run(ctx => ctx.db.patch(sectionId, { contentBlocks: [{ type: 'audio', order: 0, entityId: String(audioId) }] }))
  await expect(f.owner.query(api.courseSections.getOfflineCachePayload, download)).rejects.toThrow('pilot_space_generation_off')
})
