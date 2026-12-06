import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { api } from '~~/convex/_generated/api'
import type { Id } from '~~/convex/_generated/dataModel'
import { syntheticDeliveryProtocol } from '../../fixtures/learn-v2-assessment-delivery'
import { instructionalReservationSemanticAdapter } from '~~/convex/lib/learnV2ArtifactLineage'
import { canvasCheckServerFixture, restoreCanvasCheckManifest } from '../support/canvas-check-server'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '#shared/learn-v2-responses'
import { LEARN_V2_PUBLIC_API_VERSION } from '~~/convex/lib/learnV2PublicContract'
import {
  canvasCheckBinding, canvasCheckEndpoints, canvasCheckPostSealId, canvasCheckResponseTarget, canvasCheckScoreArgs,
  canvasCheckStage, canvasCheckStartArgs, canvasCheckSubmitArgs, canvasCheckTeachingReference, type CanvasCheckBinding,
} from '~/utils/learn-canvas-check'

const policy = vi.hoisted(() => ({ protocol: null as unknown, scorer: null as unknown, todayCanvas: true }))
vi.mock('#shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    responses: true, enrollment: true, delivery: true, scoring: true, todayCanvasChecks: true } }
})
vi.mock('~~/convex/lib/learnV2MeasurementAssignment', async original => {
  const value = await original<typeof import('~~/convex/lib/learnV2MeasurementAssignment')>()
  return { ...value, getFrozenLearnMeasurementProtocol: () => policy.protocol }
})
vi.mock('~~/convex/lib/learnV2MeasurementScorerInventory', () => ({ getLearnMeasurementScorer: async () => policy.scorer }))

const TODAY_READERS = ['getAssessmentState', 'getAssessment', 'grantAssessmentDelivery', 'acceptMasterySubmission', 'scoreMasterySubmission', 'authorizeAssistance']

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
  policy.protocol = syntheticDeliveryProtocol(); policy.scorer = null
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})
afterEach(() => {
  restoreCanvasCheckManifest()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers()
})

async function canvasCheckFixture(entryPoint: 'today' | 'canvas', pass: boolean) {
  const f = await canvasCheckServerFixture(policy, entryPoint, pass)
  const work = async (binding: CanvasCheckBinding) => {
    const state = await f.owner.query(canvasCheckEndpoints.responseState, canvasCheckResponseTarget(binding.assessmentOpportunityId!))
    return state.status === 'available' ? state.work : null
  }
  const stage = async (binding: CanvasCheckBinding) => canvasCheckStage(binding, { work: binding.submissionId ? await work(binding) : null, localSubmissionId: null, scoreFailed: false })
  const todayState = () => f.owner.query(api.learnV2Assessments.getAssessmentState, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: f.row._id })
  const todayDelivery = () => f.owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: f.row._id })
  return { ...f, work, stage, todayState, todayDelivery }
}

test('the Canvas check client endpoint map holds only Canvas-safe endpoints', () => {
  const names = Object.values(canvasCheckEndpoints).map(reference => getFunctionName(reference))
  expect(names).toEqual([
    'learnAdaptiveCanvas:attachReadySession', 'learnAdaptiveCanvas:submitCanvasResponse', 'learnAdaptive:submitResponse',
    'learnV2Responses:getResponseState', 'learnV2Responses:acceptResponse', 'learnV2Assessments:getPostSealTeaching',
    'learnV2PostSealTeaching:openPractice', 'learnV2PostSealTeaching:publishFeedback', 'learnV2Assistance:authorizePracticeAssistance',
    'learnV2PostSealTeaching:getPostSealCitationSource',
  ])
  for (const name of names) expect(TODAY_READERS).not.toContain(name.split(':')[1])
})

test.each([
  ['Canvas', 'canvas', true, 'passed'],
  ['Canvas', 'canvas', false, 'not_yet'],
  ['Today-flow', 'today', true, 'passed'],
] as const)('a %s check runs start to practice through the Canvas client against the registered endpoints (%s, pass=%s)', async (_label, entryPoint, pass, outcome) => {
  const f = await canvasCheckFixture(entryPoint, pass)

  const awaiting = await f.bind()
  expect(awaiting).toMatchObject({ assessmentOpportunityId: f.row._id, checkReference: f.row.delayedCheckId, phase: 'ready', question: null, submit: null, receipt: null })
  expect(awaiting.start).not.toBeNull()
  expect(await f.stage(awaiting)).toEqual({ kind: 'entry' })
  expect(await f.todayState()).toMatchObject({ status: 'unavailable' })
  expect(await f.todayDelivery()).toMatchObject({ status: 'unavailable' })

  expect(await f.owner.mutation(canvasCheckEndpoints.start, canvasCheckStartArgs(awaiting, 'canvas_client_start_12345')!)).toMatchObject({ kind: 'attached', threadId: f.threadId })
  const open = await f.bind()
  expect(open).toMatchObject({ checkReference: f.row.delayedCheckId, phase: 'test_open', start: null, submissionId: null })
  expect(open.question).toBeTruthy()
  expect(await f.stage(open)).toEqual({ kind: 'open', question: open.question })
  expect(await f.todayState()).toMatchObject({ status: 'unavailable', reasonCodes: expect.arrayContaining([expect.stringMatching(/flow_mismatch|surface/)]) })

  const sealed = await f.owner.mutation(canvasCheckEndpoints.submit, canvasCheckSubmitArgs(open, {
    response: 'Enzymes keep their shape only inside the range their organism lives in.', confidence: 3, idempotencyKey: 'canvas_client_submit_12345' })!)
  if (sealed.kind !== 'accepted' || !('submissionId' in sealed)) throw new Error(JSON.stringify(sealed))
  expect(sealed).toMatchObject({ phase: 'submitted_sealed' })
  const saved = await f.bind()
  expect(saved.submissionId).toBe(sealed.submissionId)
  expect(saved.checkReference).toBe(f.row.delayedCheckId)
  expect(await f.stage(saved)).toEqual({ kind: 'receipt', receipt: 'saved' })

  expect(await f.owner.action(canvasCheckEndpoints.score, canvasCheckScoreArgs(saved, sealed.submissionId))).toMatchObject({ kind: 'accepted', status: 'completed' })
  const scored = await f.bind()
  expect(scored.receipt).toMatchObject({ state: 'result_ready', reference: f.row.delayedCheckId, submissionId: sealed.submissionId })
  expect(scored.checkReference).toBe(f.row.delayedCheckId)
  expect(scored.phase).toBe(pass ? 'scored_pass' : 'scored_fail')
  const canonical = await f.work(scored)
  expect(canonical).toMatchObject({ submissionId: sealed.submissionId, result: null })
  expect(await f.stage(scored)).toEqual({ kind: 'receipt', receipt: outcome })

  const postSealId = canvasCheckPostSealId(scored)!
  expect(postSealId).toBe(f.row._id)
  const reference = canvasCheckTeachingReference(postSealId)
  let teaching = await f.owner.query(canvasCheckEndpoints.teaching, reference)
  if (teaching.status === 'available' && teaching.availability.feedback === 'feedback_publishing') {
    await f.owner.mutation(canvasCheckEndpoints.publishFeedback, reference)
    teaching = await f.owner.query(canvasCheckEndpoints.teaching, reference)
  }
  if (teaching.status !== 'available' || !teaching.feedback) throw new Error(JSON.stringify(teaching))
  expect(teaching.availability.feedback).toBe('available')
  if (!pass) expect(teaching.lesson).not.toBeNull()
  const sourceRef = teaching.feedback.citations[0]!.sourceRef
  expect(await f.owner.query(canvasCheckEndpoints.citationSource, { postSealReference: reference, sourceRef }))
    .toMatchObject({ status: 'available', evidence: { readOnly: true, claims: [{ claimId: sourceRef, source: { sourceSnapshotId: f.graph.sourceSnapshotId } }] } })

  const opened = await f.owner.mutation(canvasCheckEndpoints.openPractice, reference)
  if (opened.status !== 'available' || !opened.practice) throw new Error(JSON.stringify(opened))
  expect(opened.availability.practice).toEqual({ status: 'available' })
  const slot = opened.practice.responseSlotId
  const helpKind = (['hint', 'worked_example'] as const).find(kind => opened.availability.help?.[kind].status === 'available')
  expect(helpKind).toBeDefined()
  expect(await f.owner.mutation(canvasCheckEndpoints.authorizeHelp, { ...reference, target: { responseSlotId: slot }, expectedRevision: opened.practice.revision,
    kind: helpKind!, idempotencyKey: 'canvas_client_help_12345' })).toMatchObject({ status: 'authorized', content: { kind: helpKind } })
  expect(await f.owner.mutation(canvasCheckEndpoints.submitPractice, { version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'canvas_client_practice_12345',
    response: { target: { responseSlotId: slot }, expectedRevision: opened.practice.revision, payload: { kind: 'text', text: 'Habitat sets the range.' } } }))
    .toMatchObject({ kind: 'accepted' })
  expect(await f.owner.query(canvasCheckEndpoints.responseState, { version: LEARN_V2_PUBLIC_API_VERSION, target: { responseSlotId: slot as Id<'learnResponseSlots'> } }))
    .toMatchObject({ status: 'available', state: 'accepted' })
  expect(await f.todayState()).toMatchObject({ status: 'unavailable' })
}, 30_000)

test('the canonical response reader still reports acceptance after the check is revoked, so a stale draft can be cleared', async () => {
  const f = await canvasCheckFixture('canvas', true)
  await f.owner.mutation(canvasCheckEndpoints.start, canvasCheckStartArgs(await f.bind(), 'canvas_client_revoke_start_12345')!)
  const open = await f.bind()
  const sealed = await f.owner.mutation(canvasCheckEndpoints.submit, canvasCheckSubmitArgs(open, {
    response: 'A sealed answer before revocation.', confidence: 2, idempotencyKey: 'canvas_client_revoke_submit_12345' })!)
  if (sealed.kind !== 'accepted' || !('submissionId' in sealed)) throw new Error(JSON.stringify(sealed))
  await f.t.run(ctx => ctx.db.patch(sealed.submissionId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() }))
  expect(await f.todayState()).toMatchObject({ status: 'unavailable' })
  const revoked = canvasCheckBinding(await f.projection())
  expect(revoked?.receipt).toMatchObject({ state: 'closed', reference: f.row.delayedCheckId })
  expect(revoked?.checkReference).toBe(open.checkReference)
  expect(await f.owner.query(canvasCheckEndpoints.responseState, canvasCheckResponseTarget(f.row._id)))
    .toMatchObject({ status: 'available', state: 'accepted', work: { submissionId: sealed.submissionId } })
})
