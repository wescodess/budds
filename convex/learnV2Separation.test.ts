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
import { MEASUREMENT_HARNESS_VERSION, measurementDigest, measurementItemAdapters } from './lib/learnV2MeasurementItems'
import { instructionalReservationSemanticAdapter } from './lib/learnV2ArtifactLineage'
import {
  EQUAL_GROUPS_LOSS_RENDERER, EQUAL_GROUPS_RENDERER, EQUAL_GROUPS_SOURCE, renderEqualGroupsCheck, renderEqualGroupsQuiz, renderEqualGroupsSession,
} from './lib/learnV2EqualGroupsPack'
import { compareLearnSeparation, SEPARATION_POLICY, type SeparationCheck, type SeparationSource } from './lib/learnV2SeparationPolicy'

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
  const f = await prepareMeasurementFamilyFixture(scoringBinding, { identity, adapters: false, equalGroups: true, rubric: lossFixture })
  const { t, owner, graph } = f
  const candidate = renderEqualGroupsSession(graph.sourceSnapshotId)
  const publish = (teaching = candidate, studySessionId = graph.studySessionId) =>
    publishDeliveryTeaching({ t, graph: { ...graph, studySessionId } }, undefined, teaching)
  if (teachFirst) await publish()
  const { begun, args } = await f.begin(teachFirst ? 2 : 1)
  const members = [...labels].map(label => {
    const form = renderEqualGroupsCheck(label, lossFixture)!
    return { ...form, scoringBinding, claims: form.claims.map(claim => ({ ...claim, supports: [graph.support] })) }
  })
  vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({ generatorVersion: lossFixture ? EQUAL_GROUPS_LOSS_RENDERER : EQUAL_GROUPS_RENDERER, members })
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
  const quiz = async () => {
    const folderId = (await t.run(ctx => ctx.db.get(graph.learningVoidId)))!.folderId
    const { title, ...question } = renderEqualGroupsQuiz()
    return owner.mutation(api.quizzes.createWithQuestions, { folderId, title, creationMethod: 'manual', questions: [question] })
  }
  return { ...f, begun, args, candidate, members, stage, validate, reserve, publish, proofs, practiceBindings, quiz }
}

type Pilot = Awaited<ReturnType<typeof pilot>>
async function openTodayCold(f: Pilot, studySessionId = f.graph.studySessionId) {
  const enrolled = await f.owner.mutation(measurement.enrollProspect, { studySessionId, familyId: f.begun.familyId, entryPoint: 'today' })
  expect(enrolled).toMatchObject({ status: 'admitted' })
  const cold = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique())
  if (!cold) throw new Error('Expected enrolled cold check')
  const opened = await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'equal_groups_cold_start_123456' })
  if (opened.status !== 'assessment' || opened.deliveryGrant?.status !== 'granted') throw new Error(JSON.stringify(opened))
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

test('reserve first publishes Quiz and the whole session atomically, then opens its first practice', async () => {
  const f = await pilot(false, 'ABCD')
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  await f.reserve()
  expect(await f.proofs()).toEqual([])
  await f.quiz()
  expect(await f.proofs()).toHaveLength(4)
  const contentId = await f.publish()
  const proof = await f.proofs()
  expect(proof).toHaveLength(44)
  expect(proof.every(row => row.decision === 'pass' && row.coverage === 'complete' && row.inventory.items.length === 4)).toBe(true)
  expect(proof.every(row => row.policy.policyVersion === SEPARATION_POLICY.policyVersion)).toBe(true)
  const application = await f.t.run(async ctx => {
    const block = (await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', contentId).eq('order', 6)).unique())!
    const lineage = (await ctx.db.query('learnArtifactLineages').withIndex('by_artifact_kind_and_artifact_id_and_nextId', q =>
      q.eq('artifact.kind', 'session_block').eq('artifact.id', block._id).eq('nextId', undefined)).unique())!
    const pin = (await ctx.db.query('learnArtifactCaseBindings').withIndex('by_userId_and_lineageId', q => q.eq('userId', userId).eq('lineageId', lineage._id)).unique())!
    const quizLineage = (await ctx.db.query('learnArtifactLineages').withIndex('by_userId_and_classification', q =>
      q.eq('userId', userId).eq('classification', 'teaching')).take(12)).find(row => row.artifact.kind === 'quiz_question')!
    const quizPin = (await ctx.db.query('learnArtifactCaseBindings').withIndex('by_userId_and_lineageId', q => q.eq('userId', userId).eq('lineageId', quizLineage._id)).unique())!
    return { lineage, caseId: pin.caseId, quizCaseId: quizPin.caseId }
  })
  expect(application.caseId).toBe(application.quizCaseId)
  expect(proof.find(row => row.teaching.lineageId === application.lineage._id)).toMatchObject({
    teaching: { artifactRevision: '1', payloadDigest: application.lineage.payloadDigest, lineageManifestDigest: application.lineage.manifestDigest },
  })
  const reference = await openTodayCold(f)
  expect(await f.practiceBindings()).toEqual([])
  const result = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(result).toMatchObject({ status: 'available', feedback: null, lesson: null, practice: { tier: 'T0', prompt: f.candidate.blocks[5]!.content } })
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toEqual(result)
  expect(await f.practiceBindings()).toHaveLength(1)
  expect(await f.proofs()).toEqual(proof)
  const mission = await f.owner.mutation(api.learnV2Journey.getMissionDelivery, { learningVoidId: f.graph.learningVoidId,
    idempotencyKey: 'equal_groups_mission_123456' })
  expect(mission.value).toMatchObject({ map: null, sources: { items: [], counts: { accepted: 1 } },
    plan: { sessions: [expect.objectContaining({ _id: f.graph.studySessionId })] } })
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

test('Canvas can open its first practice after a lost scoring response before attempt commit', async () => {
  const f = await pilot(true)
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
  })
  await f.reserve()
  await f.publish()
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2 }
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { ...request,
    idempotencyKey: 'equal_groups_prepare_canvas_123456' })).toMatchObject({ kind: 'prepared' })
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { ...request, idempotencyKey: 'equal_groups_attach_canvas_123456' })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  const thread = { threadId: attached.threadId, activityId: attached.activityId }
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
    f.candidate.blocks[kind === 'split' ? 9 : 4]!.content = content[kind]
    await expect(f.publish()).rejects.toThrow(/instructional_case_reserved|instructional_holdout_unknown/)
    expect(await f.proofs()).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('sessionContent').take(1))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('learnArtifactLineages').take(1))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toMatchObject({ status: 'planned' })
  },
)

test('an earlier published unsupported lesson prevents reservation with no proof or reserved cases', async () => {
  const f = await pilot()
  const studySessionId = await f.t.run(ctx => ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.graph.studyPlanRevisionId,
    primaryObjectiveId: f.graph.objectiveId, status: 'planned', revision: 1, scheduledStartAt: now }))
  await f.publish({ ...f.candidate, generatorVersion: 'unreviewed.fixture.v1' }, studySessionId)
  expect(await f.validate()).toMatchObject({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  expect(await f.proofs()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_usageClass', q => q.eq('userId', userId).eq('usageClass', 'measurement_reserved')).take(1))).toEqual([])
})

test('a rendered sample with fixture source acceptance cannot reserve outside the test runtime', async () => {
  const f = await pilot()
  vi.stubEnv('NODE_ENV', 'production')
  expect(await f.validate()).toMatchObject({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  expect(await f.proofs()).toEqual([])
})

test.each(['Quiz', 'lesson'] as const)('a fresh family revision reserves the same cases after a %s publication race', async side => {
  const f = await pilot()
  const staged = await f.stage()
  if (side === 'Quiz') {
    const validated = await f.t.mutation(commands.validateFamily, staged)
    if (validated.status !== 'validated') throw new Error(JSON.stringify(validated))
    await f.quiz()
    expect(await f.t.mutation(commands.publishFamily, { ...staged, expectedRevision: validated.revision })).toMatchObject({
      status: 'quarantined', reasonCode: 'catalog_revision_conflict',
    })
  } else {
    await f.publish()
    await expect(f.t.mutation(commands.validateFamily, staged)).rejects.toThrow('pins_mismatch')
  }
  expect(await f.proofs()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_usageClass', q =>
    q.eq('userId', userId).eq('usageClass', 'measurement_reserved')).take(1))).toEqual([])

  const retry = await f.begin(side === 'lesson' ? 2 : 1, 2)
  await f.reserve(retry.args)
  const manifest = await f.t.query(commands.getValidatedFamily, { tokenIdentifier: userId, familyId: retry.begun.familyId })
  const previousItems = await f.t.run(ctx => ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
    q.eq('userId', userId).eq('familyId', f.begun.familyId).eq('familyRevision', 1)).take(4))
  expect(manifest.members.map(member => member.pins.caseId)).toEqual(previousItems.map(item => item.caseId))
  expect(previousItems.every(item => item.status !== 'published')).toBe(true)
  expect(await f.proofs()).toHaveLength(side === 'Quiz' ? 3 : 30)

  if (side === 'Quiz') await f.publish()
  else await f.quiz()
  const proofs = await f.proofs()
  expect(proofs).toHaveLength(33)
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

test('the artifact adapter covers Quiz headings and learner-visible citation labels', async () => {
  const f = await pilot()
  await f.reserve()
  const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId
  const { title, ...question } = renderEqualGroupsQuiz()
  for (const inputs of [{ title: 'The check subtotal is twenty-seven items.', questions: [question] },
    { title, questions: [{ ...question, sourceFilename: 'The answer is 27 items' }] }]) {
    await expect(f.owner.mutation(api.quizzes.createWithQuestions, { ...inputs, folderId, creationMethod: 'manual' }))
      .rejects.toThrow('Instructional reservation check rejected')
  }
  expect(await f.t.run(ctx => ctx.db.query('quizzes').take(1))).toEqual([])
  expect(await f.proofs()).toEqual([])
})

test('empty Quiz metadata stays withheld before and after reservation', async () => {
  const f = await pilot()
  const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId
  const title = 'The check subtotal is twenty-seven items'
  const { quizId } = await f.owner.mutation(api.quizzes.createWithQuestions, { folderId, title, questions: [] })
  const checkVisibility = async () => {
    expect(await f.owner.query(api.quizzes.listByFolder, { folderId })).toEqual([])
    expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toBeNull()
    expect(await f.owner.mutation(api.quizzes.getWithQuestionsDelivery, { id: quizId, idempotencyKey: 'empty_quiz_delivery_123456' }))
      .toMatchObject({ value: null })
  }
  await checkVisibility()
  await f.reserve()
  await checkVisibility()
  policy.enabled = false
  expect(await f.owner.query(api.quizzes.listByFolder, { folderId })).toMatchObject([{ _id: quizId, title }])
})

test('graded Quiz results withhold provider prose and retain the grade after reservation', async () => {
  vi.stubEnv('QUIZ_GRADING_MODE', 'graded')
  const f = await pilot()
  await f.reserve()
  const { quizId } = await f.quiz()
  const quiz = await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })
  const { attemptId } = await f.owner.mutation(api.quizzes.submitAttempt, { quizId,
    answers: [{ questionId: quiz!.questions[0]!._id, response: 'Seventy-seven items' }] })
  const { claimId, items } = (await f.t.mutation(internal.quizGrading.claimBatch, { attemptId }))!
  const [input] = (await f.t.mutation(internal.quizGrading.markDispatched, { attemptId, claimId, items }))!
  const feedback = 'The check subtotal is twenty-seven items'
  expect(await f.t.mutation(internal.quizGrading.commitBatch, { attemptId, claimId,
    results: [{ ...items[0]!, criterionResults: input!.criteria.map(({ key }) => ({ key, verdict: 'met' as const })), feedback }] })).toBe(1)
  const checkResults = async () => {
    const read = await f.owner.query(api.quizzes.getAttemptResults, { attemptId })
    const delivered = await f.owner.mutation(api.quizzes.getAttemptResultsDelivery, { attemptId, idempotencyKey: 'graded_quiz_delivery_123456' })
    expect(read?.results[0]?.grade).toEqual({ status: 'graded', credit: 1, label: 'fully_correct', source: 'model' })
    expect(delivered.value).toEqual(read)
    expect(JSON.stringify(read)).not.toContain(feedback)
  }
  await checkResults()
  const answer = (await f.t.run(ctx => ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', attemptId)).unique()))!
  const storedGrade = (await f.t.run(ctx => ctx.db.query('quizAnswerAssessments').withIndex('by_attemptAnswerId', q => q.eq('attemptAnswerId', answer._id)).unique()))!
  expect(storedGrade).not.toHaveProperty('feedback')
  await f.t.run(async (ctx) => {
    // Exercise pre-existing feedback on both storage paths.
    await ctx.db.patch(storedGrade._id, { feedback, questionSnapshot: { ...storedGrade.questionSnapshot, explanation: feedback } })
    await ctx.db.patch(answer._id, { feedback })
  })
  await checkResults()
  expect(fetch).not.toHaveBeenCalled()
})

test('Quiz read, delivery and edit projections omit free-form model metadata', async () => {
  const f = await pilot()
  await f.reserve()
  const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId
  const { title, ...question } = renderEqualGroupsQuiz()
  const model = 'The check subtotal is twenty-seven items'
  const { quizId } = await f.owner.mutation(api.quizzes.createWithQuestions, { folderId, title, model, questions: [question] })
  const read = await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })
  expect(read?.quiz).toMatchObject({ title })
  expect(read?.quiz).not.toHaveProperty('model')
  expect((await f.owner.mutation(api.quizzes.getWithQuestionsDelivery, { id: quizId, idempotencyKey: 'quiz_model_delivery_123456' })).value).toEqual(read)
  expect(await f.owner.mutation(api.quizzes.updateQuiz, { quizId })).not.toHaveProperty('model')
  policy.enabled = false
  expect((await f.owner.query(api.quizzes.getWithQuestions, { id: quizId }))?.quiz.model).toBe(model)
})

test('check key drift takes precedence over an apparent collision at family validation', async () => {
  const f = await pilot(false, 'ABC', true)
  const key = f.members[0]!.privateScoring
  if (key.kind !== 'numeric') throw new Error('Expected a numeric key')
  key.expected = 6
  expect(await f.validate()).toEqual({ status: 'quarantined', reasonCode: 'comparison_coverage_unknown' })
  expect(await f.proofs()).toEqual([])
})

test('reservation withholds unsupported Flashcard metadata and live generated help before the first check opens', async () => {
  const f = await pilot()
  const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId
  const { roomId } = await f.owner.mutation(api.flashcardRooms.createRoom, { folderId, title: 'The check subtotal is twenty-seven items' })
  expect(await f.owner.query(api.flashcardRooms.listRoomsByFolder, { folderId })).toEqual([])
  await f.reserve()
  expect(await f.owner.query(api.flashcardRooms.listRoomsByFolder, { folderId })).toEqual([])
  expect(await f.owner.mutation(api.flashcardRooms.getRoomDelivery, { roomId, idempotencyKey: 'room_delivery_123456' }))
    .toMatchObject({ admission: { status: 'denied', reasonCode: 'unavailable' }, value: null })
  expect(await f.owner.mutation(api.learnV2Assistance.admitHelp, { version: 'learn-v2.help-admission.v1',
    kind: 'chat', scope: null, idempotencyKey: 'unreviewed_generated_help_123456' })).toMatchObject({ status: 'denied' })
  expect(fetch).not.toHaveBeenCalled()
})

test('both Quiz read modes require a live proof for every reserved item', async () => {
  const f = await pilot()
  const { quizId } = await f.quiz()
  await f.reserve()
  expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toMatchObject({ quiz: { title: renderEqualGroupsQuiz().title } })
  const [proof] = await f.proofs()
  await f.t.run(ctx => ctx.db.delete(proof!._id))
  await expect(f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).rejects.toThrow(/unavailable/i)
  await expect(f.owner.mutation(api.quizzes.getWithQuestionsDelivery, { id: quizId,
    idempotencyKey: 'quiz_proof_delivery_123456' })).rejects.toThrow(/unavailable/i)
})

test('Quiz metadata edits require a fresh passing comparison and roll back on rejection or abstention', async () => {
  const f = await pilot()
  await f.reserve()
  const { quizId } = await f.quiz()
  const original = await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })
  expect(original?.quiz.title).toBe(renderEqualGroupsQuiz().title)
  const proofs = await f.proofs()
  expect(proofs).toHaveLength(3)
  for (const field of ['title', 'description', 'language', 'difficulty'] as const) {
    await expect(f.owner.mutation(api.quizzes.updateQuiz, { quizId, [field]: 'The answer is twenty-seven items.' }))
      .rejects.toThrow('Instructional reservation check rejected')
  }
  await expect(f.owner.mutation(api.quizzes.updateQuiz, { quizId, title: 'An unreviewed heading' }))
    .rejects.toThrow('Instructional reservation check unknown')
  expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toEqual(original)
  expect(await f.proofs()).toEqual(proofs)

  const questionId = original!.questions[0]!._id
  await expect(f.owner.mutation(api.quizzes.updateQuestion, { questionId, explanation: 'The answer is 27 items.' }))
    .rejects.toThrow('Instructional reservation check rejected')
  await expect(f.owner.mutation(api.contentFlags.flagQuizQuestion, { questionId, correctedAnswer: '27 items' }))
    .rejects.toThrow('Instructional reservation check rejected')
  await f.owner.mutation(api.quizzes.deleteQuestion, { questionId })
  await expect(f.owner.mutation(api.quizzes.updateQuiz, { quizId, title: 'The answer is 27 items.' }))
    .rejects.toThrow('Instructional reservation check unknown')
  expect(await f.t.run(ctx => ctx.db.get(quizId))).toEqual({ ...original!.quiz, questionCount: 0 })
  expect(await f.proofs()).toEqual(proofs)
})

test('a Quiz with drifted metadata or citation text cannot use the old publication on read', async () => {
  const f = await pilot()
  await f.reserve()
  const { quizId } = await f.quiz()
  const quiz = await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })
  const questionId = quiz!.questions[0]!._id

  await f.t.run(ctx => ctx.db.patch(quizId, { title: 'The answer is 27 items.' }))
  await expect(f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).rejects.toThrow(/unavailable/i)
  await expect(f.owner.mutation(api.quizzes.updateQuiz, { quizId })).rejects.toThrow(/unavailable/i)
  await f.owner.mutation(api.quizzes.updateQuiz, { quizId, title: quiz!.quiz.title })
  expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toEqual(quiz)

  await f.t.run(ctx => ctx.db.patch(questionId, { sourceFilename: 'The answer is 27 items.' }))
  await expect(f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).rejects.toThrow(/unavailable/i)
  expect(await f.proofs()).toHaveLength(3)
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
