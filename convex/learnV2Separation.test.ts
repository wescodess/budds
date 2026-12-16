import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { deriveAudioOverviewJobCapability, hashAudioOverviewJobCapability } from '../server/utils/audio-overview-job-auth'
import { seedTeachingReads } from '../tests/fixtures/learn-v2-teaching-reads'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { anyApi, makeFunctionReference, type ApiFromModules, type GenericDatabaseReader, type GenericDataModel } from 'convex/server'
import { convexTest } from 'convex-test'
import { v } from 'convex/values'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { prepareMeasurementFamilyFixture } from '../tests/fixtures/learn-v2-measurement/family'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../shared/learn-v2-assessment-disclosure'
import type { LearnScorerBinding } from '../shared/learn-v2-measurement'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { learnMeasurementProtocolSchema } from './lib/learnV2MeasurementAssignment'
import { materializeLearnMeasurementAssignment, recordPilotCheckDenial, settlePilotCheck } from './lib/learnV2MeasurementDueWork'
import { finalizePinnedPlanWork } from './lib/learnV2PlanWorkExpiry'
import { recordPilotDeliveryWitness } from './lib/learnV2PilotDeliveryWindow'
import {
  MEASUREMENT_HARNESS_VERSION,
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  equalGroupsFamilyRenderer,
  measurementDigest,
  measurementItemAdapters,
  readMeasurementCorpusDigestForCatalog,
} from './lib/learnV2MeasurementItems'
import { instructionalReservationSemanticAdapter, normalizedInstructionalCaseFingerprints, publicationCatalog } from './lib/learnV2ArtifactLineage'
import {
  EQUAL_GROUPS_RENDERER, EQUAL_GROUPS_SOURCE, renderEqualGroupsCheck, renderEqualGroupsQuiz, renderEqualGroupsSession,
} from './lib/learnV2EqualGroupsPack'
import { compareLearnSeparation, SEPARATION_POLICY, type SeparationCheck, type SeparationSource } from './lib/learnV2SeparationPolicy'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { learnDueCron } from '../tests/fixtures/learn-v2-due-cron'
import { retirementTablePolicy } from './learnV2PilotRetirement'
import { LEARN_DELAYED_DELIVERY_VERSION } from './lib/learnV2FixedChecks'
import { openOwnerCursor } from './lib/ownerCursor'
import { withPilotMembership } from './lib/learnV2PilotBoundary'
import { recordPilotDeliveryDenial } from './lib/learnV2PilotCheckDisposition'
import { localDateAt } from '../shared/learn-v2-mastery'
import { freezeFirstIndependentClaimForOwner } from './lib/learnV2Measurement'
import { masteryScopeKey, transitionScopedMasteryRecord } from './lib/learnV2MasteryScope'
import { readLearnReportInventory } from './lib/learnV2MeasurementReportSource'
import { buildLearningMeasurementReport, fingerprintLearnReportInput, LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION, type LearnReportInputSnapshot } from '../shared/learn-v2-measurement-report'
import { pilotMutation } from './lib/pilotSpaceFunctions'
import { M2_DAILY_LOOP_EXPORT_FLAGS, M4_MULTIMODAL_EXPORT_FLAGS, M4_PHASE_F_EXPORT_FLAGS, M5_CAPSTONE_EXPORT_FLAGS, M5_CREATOR_TRACK_EXPORT_FLAGS, PERSONAL_EXPORT_COLLECTIONS, PHASE_E_EXPORT_FLAGS, PHASE_G_EXPORT_FLAGS, PHASE_G_FOLDERLESS_EXPORT_FLAGS, PROGRESSION_EXPORT_FLAGS, TEACHING_BRIEF_EXPORT_FLAGS, type PersonalExportCollection } from './lib/learnV2PersonalExportCollections'
import { LEARN_MEASUREMENT_STORAGE_MANIFEST } from '../shared/learn-v2-measurement-storage-manifest'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import devGolden from '../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import schema from './schema'

const policy = vi.hoisted(() => ({ enabled: true, responses: undefined as boolean | undefined, pointers: false, protocol: null as unknown, scorer: null as unknown }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const actual = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return policy.responses ?? policy.enabled }, get delivery() { return policy.enabled },
    get scoring() { return policy.enabled }, get enrollment() { return policy.enabled }, get todayCanvasChecks() { return policy.pointers } } }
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
  policy.responses = undefined
  policy.pointers = false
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

async function pilot(lossFixture = false, labels = 'ABC', teachFirst = false,
  options: Pick<Parameters<typeof prepareMeasurementFamilyFixture>[1], 'test' | 'fixtureKey'> & { legacyBaseline?: boolean } = {}) {
  let scoringBinding: LearnScorerBinding = numericBinding
  if (lossFixture) {
    const definition = { configurationId: 'separation.synthetic.v1', configurationVersion: 'separation.synthetic.v1',
      kind: 'measurement_rubric' as const, requestedModel: 'synthetic/model', endpoint: null,
      identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model',
        family: 'synthetic', snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
    const saved = await sealLearnScorerConfiguration(definition)
    const baseline = { ...definition, configurationId: 'separation.baseline.v1', kind: 'legacy_baseline' as const }
    const legacy = options.legacyBaseline ? await sealLearnScorerConfiguration(baseline) : null
    const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1',
      configurations: [{ definition, expectedDigest: saved.binding.configurationDigest }, ...(legacy ? [{ definition: baseline, expectedDigest: legacy.binding.configurationDigest }] : [])],
      legacyAllowlist: legacy ? [baseline.configurationId] : [], prospectiveConfigurationId: null })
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
  const f = await prepareMeasurementFamilyFixture(scoringBinding, { ...options, identity, adapters: false, equalGroups: true, rubric: lossFixture, reserve: labels.includes('D') })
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
async function enrollTodayCold(f: Pick<Pilot, 't' | 'owner' | 'begun' | 'graph'>, studySessionId = f.graph.studySessionId) {
  const enrolled = await f.owner.mutation(measurement.enrollProspect, { studySessionId, familyId: f.begun.familyId, entryPoint: 'today' })
  expect(enrolled).toMatchObject({ status: 'admitted' })
  const cold = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique())
  if (!cold) throw new Error('Expected enrolled cold check')
  return cold
}

async function openTodayCold(f: Pick<Pilot, 't' | 'owner' | 'begun' | 'graph'>, studySessionId = f.graph.studySessionId, seal = true) {
  const cold = await enrollTodayCold(f, studySessionId)
  const opened = await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId,
    expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: `equal_groups_cold_start_${studySessionId}` })
  if (opened.status !== 'assessment' || opened.deliveryGrant?.status !== 'granted') throw new Error(JSON.stringify(opened))
  if (!seal) return { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: cold._id }
  const receipt = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
    submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: `equal_groups_cold_answer_${studySessionId}`,
      response: { target: { assessmentOpportunityId: cold._id }, expectedRevision: opened.deliveryGrant.revision,
        payload: { kind: 'numeric', value: 26, unit: 'items' } },
    },
  })
  if (receipt.kind !== 'accepted') throw new Error(JSON.stringify(receipt))
  return { assessmentOpportunityId: cold._id, version: LEARN_V2_POST_SEAL_TEACHING_VERSION }
}

async function seedIndependentBasis(f: Pilot, coldId: Id<'learnAssessmentOpportunities'>) {
  const cold = (await f.t.run(ctx => ctx.db.get(coldId)))!
  const scored = await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, { version: LEARN_V2_PUBLIC_API_VERSION,
    submissionId: cold.submissionId!, idempotencyKey: 'novelty_cold_score' })
  if (scored.status !== 'scored') throw new Error('Expected scored cold check')
  await f.t.run(async ctx => {
    const writer = await withPilotMembership(ctx, userId, cold.learningVoidId)
    const attempt = (await writer.db.get(scored.result.attemptId))!
    const response = (await writer.db.get(cold.submissionId!))!
    if (!('assessmentOpportunityId' in response)) throw new Error('Expected assessment response')
    const { _id: _response, _creationTime: _responseTime, ...responseFields } = response
    const { _id: _execution, _creationTime: _executionTime, ...execution } = (await writer.db.get(attempt.scoringExecutionId!))!
    const { _id: _cold, _creationTime: _time, ...check } = cold
    const basisCheck = await writer.db.insert('learnAssessmentOpportunities', { ...check, assignmentId: undefined, firstSlotEpoch: undefined,
      delayedCheckId: 'novelty-claim-basis', purpose: { kind: 'independent_application' }, originalSlot: false, phase: 'scored_pass' })
    const validitySnapshot = { ...response.validitySnapshot, measurementEligible: false, masteryEligible: true }
    const submissionId = await writer.db.insert('learnResponses', { ...responseFields, assessmentOpportunityId: basisCheck, validitySnapshot })
    const scoringExecutionId = await writer.db.insert('learnScoringExecutions', { ...execution, assessmentOpportunityId: basisCheck, submissionId,
      dispatchOrdinal: execution.dispatchOrdinal + 1 })
    const { blueprintRevisionId, objectiveId } = cold
    const acceptedAt = Date.now(), attemptTimezone = 'UTC', attemptLocalDate = localDateAt(acceptedAt, attemptTimezone)
    const basisAttemptId = await writer.db.insert('masteryAttempts', { userId, blueprintRevisionId, objectiveId, attemptedAt: acceptedAt, acceptedAt,
      attemptTimezone, attemptLocalDate, idempotencyKey: 'novelty-claim-basis', kind: 'independent_application', serverScorePercent: 100,
      masteryStateBefore: 'unseen', masteryStateAfter: 'independent', masteryRecordRevision: 1,
      masteryTransitionVersion: 'learn-v2.mastery-transition.v1', masteryTransitionReason: 'unassisted_pass_independent',
      usedHint: false, usedReveal: false, assistanceSnapshot: response.assistanceSnapshot, validitySnapshot,
      scoringBinding: numericBinding, scoringExecutionId, submissionId })
    await writer.db.patch(scoringExecutionId, { authoritativeAttemptId: basisAttemptId })
    await writer.db.patch(basisCheck, { authoritativeAttemptId: basisAttemptId, submissionId })
    await transitionScopedMasteryRecord(writer, { userId, blueprintRevisionId, objectiveId, historyAttemptId: basisAttemptId, transition: { state: 'independent' } })
    await freezeFirstIndependentClaimForOwner(writer, userId, { assignmentId: cold.assignmentId, basisAttemptId })
  })
}

async function checkReportDispositions(f: Pilot, assignmentId: Id<'learnMeasurementAssignments'>) {
  const protocol = learnMeasurementProtocolSchema.parse(policy.protocol)
  const approval = { epoch: protocol.epoch, cohortVersion: protocol.cohortVersion, baselineSha: protocol.baselineSha, protocolVersion: protocol.version,
    tokenIdentifier: 'reviewer', principalBindingVersion: 'synthetic.v1', grantVersion: 'synthetic.v1', owners: [userId], frozenAt: protocol.enrollmentStartAt - 1, replacementPolicy: { kind: 'secondary_only' as const } }
  const run = await f.t.run(async ctx => {
    const id = await ctx.db.insert('learnMeasurementReportRuns', { userId: approval.tokenIdentifier, storageVersion: 'learn-v2.measurement-storage.v1',
      cohortVersion: protocol.cohortVersion, epoch: protocol.epoch, protocolVersion: protocol.version, baselineSha: protocol.baselineSha,
      reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION, queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, adapterVersion: 'synthetic.v1',
      codeVersion: 'synthetic.v1', rosterDigest: 'synthetic', cutoff: Date.now(), enrollmentStartAt: protocol.enrollmentStartAt,
      enrollmentEndAt: protocol.enrollmentEndAt, status: 'building', createdAt: Date.now(), extractionStartedAt: Date.now(),
      sourceCoverage: 'complete', rowCount: 0, inputBytes: 0, bootstrapSeed: 'synthetic', bootstrapReplicates: 10000 })
    return (await ctx.db.get(id))!
  })
  const { episodes, first, sequence, dueWorkThrough } = await f.t.run(async ctx => {
    const watermark = (await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    const enrollment = (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q =>
      q.eq('userId', userId).eq('fact.assignmentId', assignmentId)).order('desc').first())!
    const facts = await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q => q.eq('userId', userId)).take(128)
    const claim = facts.find(row => row.fact.kind === 'independent_claim_v2' && row.learningVoidId === f.graph.learningVoidId)
    const episodes = (await readLearnReportInventory(ctx, run, approval, userId, watermark.sequence, 'complete', enrollment._id)).snapshots
      .filter(row => row.kind === 'episode')
    const first = claim ? (await readLearnReportInventory(ctx, run, approval, userId, watermark.sequence, 'complete', claim._id)).snapshots[0] : null
    return { episodes, first, sequence: watermark.sequence, dueWorkThrough: watermark.dueWorkThrough }
  })
  const episode = episodes.find(row => row.horizonDays === 7)!
  const roster = [episode.learnerKey]
  const rows: LearnReportInputSnapshot[] = [{ kind: 'owner_watermark', learnerKey: episode.learnerKey, sequence, dueWorkThrough,
    historyCoverage: 'complete', legacyIndependentAudit: { unknownCount: 0, sourceCoverage: 'complete' } }, ...episodes, ...(first ? [first] : [])]
  const { cohortVersion, epoch, protocolVersion, enrollmentStartAt, enrollmentEndAt, cutoff } = run
  const built = await buildLearningMeasurementReport({ reportRunId: run._id, roster, rows,
    query: { version: run.queryVersion, cohortVersion, epoch, protocolVersion, enrollmentStartAt, enrollmentEndAt, cutoff },
    provenance: { kind: 'aggregate_snapshot', sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, queryVersion: run.queryVersion,
      adapterVersion: run.adapterVersion, codeVersion: run.codeVersion, cutoff, extractionStartedAt: cutoff, extractionEndedAt: cutoff,
      sourceCoverage: 'complete', bootstrapReplicates: 10000, ...await fingerprintLearnReportInput(roster, rows) } })
  expect(built.report).toMatchObject({ status: 'sealed' })
  const cells = built.pages.flatMap(page => page.cells).filter(cell => cell.horizonDays === 7
    && cell.weighting === 'capability_episode' && cell.stratum.startingBand === 'all')
  return { episode, first, gain: cells.find(cell => cell.metric === 'verified_learning_gain.v1'),
    falseMastery: cells.find(cell => cell.metric === 'false_mastery_next_delayed.v1') }
}

type CheckClosureDisposition = 'missing_cold' | 'missing_delayed' | 'evidence_unavailable' | 'abandoned'

async function expectCheckClosureReport(f: Pilot, assignmentId: Id<'learnMeasurementAssignments'>, reasonCode: string,
  episodeDisposition: CheckClosureDisposition, firstDisposition: CheckClosureDisposition | null) {
  const report = await checkReportDispositions(f, assignmentId)
  expect(report.episode).toMatchObject({ disposition: episodeDisposition, closureDisposition: episodeDisposition, reasonCodes: expect.arrayContaining([reasonCode]) })
  expect(report.gain).toMatchObject({ counts: { maturedEpisodes: 1, comparablePairs: 0,
    dispositions: { missing_cold: 0, missing_delayed: 0, evidence_unavailable: 0, [episodeDisposition]: 1 } } })
  if (firstDisposition) {
    expect(report.first).toMatchObject({ kind: 'first_check_claim_v2', firstSlot: { kind: 'linked',
      unresolvedReason: reasonCode === 'missed_window' ? firstDisposition : reasonCode, closureDisposition: firstDisposition } })
    expect(report.falseMastery).toMatchObject({ counts: { maturedClaims: 1, checkedClaims: 0, failedClaims: 0,
      dispositions: { missing_cold: 0, missing_delayed: 0, evidence_unavailable: 0, [firstDisposition]: 1 } } })
  } else expect(report.falseMastery).toBeUndefined()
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

test.each(['ordinary first', 'pilot first'] as const)('matching instructional cases stay in their publication scope with %s', async order => {
  const f = await pilot()
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary practice' })
  const { title, ...question } = renderEqualGroupsQuiz()
  const publishQuiz = () => f.owner.mutation(api.quizzes.createWithQuestions, { folderId, title, questions: [question] })
  await f.reserve()
  const quiz = order === 'ordinary first' ? await publishQuiz() : null
  const contentId = await f.publish()
  const { quizId } = quiz ?? await publishQuiz()
  const pins = await normalizedInstructionalCaseFingerprints(question.question, question.correctAnswer)
  const { ordinaryCaseId, pilotCaseId } = await f.t.run(async ctx => {
    const cases = await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_scenarioFingerprint_and_solutionFingerprint', q =>
      q.eq('userId', userId).eq('scenarioFingerprint', pins.scenarioFingerprint).eq('solutionFingerprint', pins.solutionFingerprint)).take(3)
    expect(cases).toHaveLength(2)
    const ordinaryCase = cases.find(row => row.pilotSpaceId === undefined)!
    const pilotCase = cases.find(row => row.pilotSpaceId === f.graph.learningVoidId)!
    const quizQuestion = (await ctx.db.query('quizQuestions').withIndex('by_quizId', q => q.eq('quizId', quizId)).unique())!
    const block = (await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', contentId).eq('order', 6)).unique())!
    for (const [caseRow, artifact] of [[ordinaryCase, { kind: 'quiz_question', id: quizQuestion._id }],
      [pilotCase, { kind: 'session_block', id: block._id }]] as const) {
      const link = (await ctx.db.query('learnArtifactCaseBindings').withIndex('by_userId_and_caseId', q =>
        q.eq('userId', userId).eq('caseId', caseRow._id)).unique())!
      expect(await ctx.db.get(link.lineageId)).toMatchObject({ artifact, key: 'whole' })
    }
    return { ordinaryCaseId: ordinaryCase._id, pilotCaseId: pilotCase._id }
  })
  const readQuiz = () => f.owner.query(api.quizzes.getWithQuestions, { id: quizId })
  const before = await readQuiz()
  expect(before).toMatchObject({ quiz: { title }, questions: [{ question: question.question }] })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await readQuiz()).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.get(ordinaryCaseId))).not.toBeNull()
  expect(await f.t.run(ctx => ctx.db.get(pilotCaseId))).toBeNull()
})

test('ungranted ordinary cases with the same stimulus do not prevent pilot enrollment', async () => {
  const f = await pilot()
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary stimulus variants' })
  const { title, ...question } = renderEqualGroupsQuiz()
  const prompt = f.members[0]!.prompt
  await f.owner.mutation(api.quizzes.createWithQuestions, { folderId, title,
    questions: Array.from({ length: 9 }, (_, order) => ({ ...question, order, question: prompt, correctAnswer: `Variant ${order}` })) })
  const { scenarioFingerprint } = await normalizedInstructionalCaseFingerprints(prompt, 'Variant 0')
  const cases = await f.t.run(ctx => ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_scenarioFingerprint', q =>
    q.eq('userId', userId).eq('pilotSpaceId', undefined).eq('scenarioFingerprint', scenarioFingerprint)).take(10))
  expect(cases).toHaveLength(9)
  await f.reserve()
  await f.publish()
  await expect(f.owner.mutation(measurement.enrollProspect, { studySessionId: f.graph.studySessionId, familyId: f.begun.familyId, entryPoint: 'today' }))
    .resolves.toMatchObject({ status: 'admitted' })
})

test.each([
  ['enrollment', null, null],
  ['cold closure', 'missing_cold', null],
  ['delayed closure', 'missing_delayed', null],
  ['first-check closure', 'missing_delayed', 'missing_delayed'],
] as const)('incomplete legacy novelty verification settles as a system loss during %s', async (stage, episodeDisposition, firstDisposition) => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  let checkId: Id<'learnAssessmentOpportunities'> | undefined
  if (stage === 'cold closure') {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const cold = await enrollTodayCold(f)
    checkId = cold._id
    vi.setSystemTime(cold.closeAt)
  } else if (stage !== 'enrollment') {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const { assessmentOpportunityId } = await openTodayCold(f)
    if (firstDisposition) await seedIndependentBasis(f, assessmentOpportunityId)
    await materialize()
    const delayed = await f.t.run(async ctx => {
      const cold = (await ctx.db.get(assessmentOpportunityId))!
      return (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique())!
    })
    checkId = delayed._id
    vi.setSystemTime(delayed.closeAt)
  }
  const label = episodeDisposition === 'missing_delayed' ? 'B' : 'A'
  const form = f.members.find(member => member.formLabel === label)!
  const { scenarioFingerprint } = await normalizedInstructionalCaseFingerprints(form.prompt, form.referenceSolution)
  await f.t.run(async ctx => {
    const base = { userId, storageVersion: 'learn-v2.measurement-storage.v1' as const, createdAt: now }
    const insertCase = (caseKey: string, scenario: string) => ctx.db.insert('learnAssessmentCases', { ...base, caseKey,
      scenarioFingerprint: scenario, solutionFingerprint: caseKey, identityPolicyVersion: 'fixture', usageClass: 'unknown' })
    const unrelated = await insertCase('unrelated', 'unrelated')
    for (let i = 0; i < 33; i++) await ctx.db.insert('learnAssessmentExposures', { ...base, caseId: unrelated,
      purpose: 'practice', status: 'known', projectionDigest: 'fixture', deliveryReceiptHash: `legacy-unrelated-${i}`,
      serverTime: now, policyVersion: 'fixture', provenanceVersion: 'fixture' })
    for (let i = 0; i < 65; i++) await insertCase(`legacy-variant-${i}`, scenarioFingerprint)
  })
  const fifteenMinutes = 15 * 60_000
  if (stage === 'enrollment') {
    const enroll = () => f.owner.mutation(measurement.enrollProspect, { studySessionId: f.graph.studySessionId, familyId: f.begun.familyId, entryPoint: 'today' })
    await expect(enroll()).resolves.toMatchObject({ status: 'not_admitted', assignmentId: null, reasonCodes: ['verification_incomplete'] })
    vi.setSystemTime(Date.now() + fifteenMinutes)
    const excluded = await enroll()
    expect(excluded).toMatchObject({ status: 'not_admitted', assignmentId: expect.any(String), reasonCodes: ['evidence_unavailable'] })
    expect(await enroll()).toEqual(excluded)
  } else {
    const before = await f.t.run(ctx => ctx.db.get(checkId!))
    const terminalize = () => f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: checkId! }, expectedRevision: before!.revision,
      idempotencyKey: 'system_loss_terminalize_12345', reason: 'abandoned',
    })
    await expect(terminalize()).resolves.toMatchObject({ status: 'unavailable', reasonCodes: ['verification_incomplete'] })
    expect(await f.t.run(ctx => ctx.db.get(checkId!))).toEqual(before)
    await expect(materialize()).resolves.toMatchObject({ status: 'verification_incomplete', complete: false })
    expect(await f.t.run(ctx => ctx.db.get(checkId!))).toEqual(before)
    vi.setSystemTime(Date.now() + fifteenMinutes)
    await expect(terminalize()).resolves.toMatchObject({ status: 'unavailable', reasonCodes: ['verification_incomplete'] })
    await expect(materialize()).resolves.toMatchObject({ status: 'processed', complete: true })
    const closed = (await f.t.run(ctx => ctx.db.get(checkId!)))!
    expect(closed).toMatchObject({ phase: 'abandoned', operationalEligibility: 'blocked', reasonCode: 'system_due_work_late' })
    if (stage === 'cold closure') {
      const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', closed.assignmentId).eq('horizonDays', 7)).unique()))!
      await openReportCheckAtStart(f, day7)
      vi.setSystemTime(day7.closeAt)
      await expect(materialize()).resolves.toMatchObject({ status: 'processed', complete: true })
    }
    await expectCheckClosureReport(f, closed.assignmentId!, 'system_due_work_late', episodeDisposition!, firstDisposition)
  }
})

test.each([
  ['cold', 'system_check_capacity', 'missing_cold', null],
  ['delayed', 'system_check_capacity', 'missing_delayed', null],
  ['first check', 'system_check_capacity', 'missing_delayed', 'missing_delayed'],
  ['cold', 'evidence_unavailable', 'evidence_unavailable', null],
  ['delayed', 'evidence_unavailable', 'evidence_unavailable', null],
  ['first check', 'evidence_unavailable', 'evidence_unavailable', 'evidence_unavailable'],
] as const)('counts a %s closure with %s using its normalized disposition', async (kind, reasonCode, episodeDisposition, firstDisposition) => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  const cold = kind === 'cold' ? await enrollTodayCold(f)
    : await openTodayCold(f).then(({ assessmentOpportunityId }) => f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))
  if (!cold) throw new Error('Expected cold check')
  const close = (id: Id<'learnAssessmentOpportunities'>) => f.t.run(async ctx => {
    const row = (await ctx.db.get(id))!
    const assignment = (await ctx.db.get(row.assignmentId!))!
    if (assignment.status !== 'admitted') throw new Error('Expected admitted assignment')
    await settlePilotCheck(ctx, assignment, row, reasonCode === 'system_check_capacity' ? { kind: 'capacity_exhausted' }
      : { kind: 'withdrawn', effectiveAt: Date.now() })
  })
  if (kind === 'cold') await close(cold._id)
  if (kind === 'first check') await seedIndependentBasis(f, cold._id)
  await materialize()
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  if (kind !== 'cold') {
    vi.setSystemTime(delayed.openAt)
    await close(delayed._id)
  } else if (reasonCode === 'system_check_capacity') await openReportCheckAtStart(f, delayed)
  vi.setSystemTime(delayed.closeAt)
  await materialize()
  expect(await f.t.run(ctx => ctx.db.get(kind === 'cold' ? cold._id : delayed._id))).toMatchObject({ phase: 'cancelled', reasonCode })
  await expectCheckClosureReport(f, cold.assignmentId!, reasonCode, episodeDisposition, firstDisposition)
})

test('registered check writers reject direct terminal fields', async () => {
  const bypass = pilotMutation({ args: { id: v.id('learnAssessmentOpportunities'), operation: v.union(
    v.literal('reason'), v.literal('phase'), v.literal('replace'), v.literal('insert')) },
  handler: async (ctx, { id, operation }) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get(id))!
    if (operation === 'reason') await ctx.db.patch(id, { reasonCode: 'abandoned' })
    else if (operation === 'phase') await ctx.db.patch('learnAssessmentOpportunities', id, { phase: 'abandoned' })
    else if (operation === 'replace') await ctx.db.replace(id, { ...row, phase: 'abandoned' })
    else await ctx.db.insert('learnAssessmentOpportunities', { ...row, phase: 'abandoned' })
  } })
  const t = convexTest({ schema, modules: { ...import.meta.glob('./**/*.ts'), './checkWrites.ts': async () => ({ bypass }) }, transactionLimits: true })
  const f = await pilot(false, 'ABC', false, { test: t })
  await f.reserve()
  await f.publish()
  const cold = await enrollTodayCold(f)
  const command = makeFunctionReference<'mutation', { id: typeof cold._id, operation: 'reason' | 'phase' | 'replace' | 'insert' }>('checkWrites:bypass')
  for (const operation of ['reason', 'phase', 'replace', 'insert'] as const) {
    await expect(f.owner.mutation(command, { id: cold._id, operation })).rejects.toThrow('Learn check terminal fields require a disposition')
  }
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toEqual(cold)
})

type NoveltyCase = {
  check: 'cold' | 'delayed' | 'first_check'
  timing: 'before_readiness' | 'before_grant' | 'after_grant' | 'after_close'
  action: 'never_opened' | 'denied' | 'granted' | 'cancel_then_exposure' | 'exposure_then_cancel'
  closeVia?: 'response' | 'plan'
  reasonCode: 'novel_item_unavailable' | 'missing_cold' | 'missed_window'
  episode: 'invalid_item_novelty' | 'missing_cold' | 'abandoned'
  firstCheck: 'invalid_item_novelty' | 'abandoned' | null
}
const noveltyCases: Record<string, NoveltyCase> = {
  'ordinary exposure after cold admission with a grant attempt': { check: 'cold', timing: 'before_grant', action: 'denied',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure after cold admission without a grant attempt': { check: 'cold', timing: 'before_grant', action: 'never_opened',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure after cold grant': { check: 'cold', timing: 'after_grant', action: 'granted',
    reasonCode: 'missing_cold', episode: 'missing_cold', firstCheck: null },
  'ordinary exposure after cold expiry': { check: 'cold', timing: 'after_close', action: 'never_opened',
    reasonCode: 'missing_cold', episode: 'missing_cold', firstCheck: null },
  'ordinary exposure before delayed readiness': { check: 'delayed', timing: 'before_readiness', action: 'never_opened',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure after delayed readiness with a grant attempt': { check: 'delayed', timing: 'before_grant', action: 'denied',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure before terminalizing the response': { check: 'delayed', timing: 'before_grant', action: 'denied', closeVia: 'response',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure before the plan expiry sweep': { check: 'delayed', timing: 'before_grant', action: 'denied', closeVia: 'plan',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure after delayed readiness without a grant attempt': { check: 'delayed', timing: 'before_grant', action: 'never_opened',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: null },
  'ordinary exposure after delayed grant': { check: 'delayed', timing: 'after_grant', action: 'granted',
    reasonCode: 'missed_window', episode: 'abandoned', firstCheck: null },
  'ordinary exposure before first-check readiness': { check: 'first_check', timing: 'before_readiness', action: 'never_opened',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: 'invalid_item_novelty' },
  'ordinary exposure after first-check readiness with a grant attempt': { check: 'first_check', timing: 'before_grant', action: 'denied',
    reasonCode: 'novel_item_unavailable', episode: 'invalid_item_novelty', firstCheck: 'invalid_item_novelty' },
  'ordinary exposure after first-check grant': { check: 'first_check', timing: 'after_grant', action: 'granted',
    reasonCode: 'missed_window', episode: 'abandoned', firstCheck: 'abandoned' },
}
for (const check of ['cold', 'delayed', 'first_check'] as const) {
  for (const action of ['cancel_then_exposure', 'exposure_then_cancel'] as const) {
    noveltyCases[`${check} ${action}`] = { check, timing: 'before_grant', action, reasonCode: 'novel_item_unavailable',
      episode: 'invalid_item_novelty', firstCheck: check === 'first_check' ? 'invalid_item_novelty' : null }
  }
}

test.each(['ordinary first', 'pilot first', 'ordinary publication between pilot validation and publication',
  'pilot publication between ordinary validation and publication', 'ordinary exposure before pilot admission',
  'legacy ordinary exposure before pilot admission', ...Object.keys(noveltyCases),
])('matching form stimuli, solutions, and family keys stay scoped with %s', { timeout: 30_000 }, async order => {
  const ordinaryFixture = (test?: Pilot['t']) => prepareMeasurementFamilyFixture(numericBinding, {
    identity, test, fixtureKey: 'ordinary-shared-form', adapters: false,
  })
  const beginOrdinary = ({ t, graph, descriptor }: Awaited<ReturnType<typeof ordinaryFixture>>) => t.mutation(commands.beginFamilyGeneration, {
    tokenIdentifier: userId, studySessionId: graph.studySessionId, expectedSessionRevision: 1, familyKey: 'synthetic.family.v1',
    revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
    equivalenceDescriptorJson: JSON.stringify({ ...descriptor, thresholdVersion: numericBinding.thresholdVersion }),
    idempotencyKey: 'ordinary-shared-family',
  })
  const earlier = order === 'ordinary first' ? await ordinaryFixture() : null
  const earlierJob = earlier && await beginOrdinary(earlier)
  const f = await pilot(false, 'ABC', false, earlier ? { test: earlier.t } : {})
  const ordinary = earlier ?? await ordinaryFixture(f.t)
  const family = (await f.t.run(ctx => ctx.db.get(f.begun.familyId)))!
  const begun = earlierJob ?? await beginOrdinary(ordinary)
  expect(await f.t.run(ctx => ctx.db.get(begun.familyId))).toMatchObject({ familyKey: family.familyKey, revision: family.revision })
  const compare = measurementItemAdapters.compare
  vi.spyOn(measurementItemAdapters, 'compare').mockImplementation(async input =>
    input.separation ? await compare(input) : { decision: 'pass', coverage: 'complete' })
  vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({
    generatorVersion: ordinary.generated.generatorVersion,
    members: f.members.map(member => ({ ...member, claims: member.claims.map(claim => ({ ...claim, supports: [ordinary.graph.support] })) })),
  })
  const validateOrdinary = async () => {
    const args = { tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken!, expectedRevision: begun.revision }
    const staged = await f.t.mutation(commands.generateFamilyCandidates, args)
    if (!('revision' in staged)) throw new Error(JSON.stringify(staged))
    const validated = await f.t.mutation(commands.validateFamily, { ...args, expectedRevision: staged.revision })
    if (!('revision' in validated)) throw new Error(JSON.stringify(validated))
    return { ...args, expectedRevision: validated.revision }
  }
  const publishOrdinary = async (lease?: Awaited<ReturnType<typeof validateOrdinary>>) => {
    await expect(f.t.mutation(commands.publishFamily, lease ?? await validateOrdinary())).resolves.toMatchObject({ status: 'published' })
  }
  const revisions = () => f.t.run(async ctx => {
    const catalog = (await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
    return { ordinary: catalog.catalogRevision, pilot: (await ctx.db.get(f.graph.learningVoidId))!.pilotCatalogRevision! }
  })
  if (order === 'ordinary first') await publishOrdinary()
  if (order === 'ordinary publication between pilot validation and publication') {
    const validated = await f.validate()
    if (validated.status !== 'validated') throw new Error(JSON.stringify(validated))
    const before = await revisions()
    await publishOrdinary()
    expect(await revisions()).toEqual({ ordinary: before.ordinary + 1, pilot: before.pilot })
    await expect(f.t.mutation(commands.publishFamily, { ...f.args, expectedRevision: validated.revision })).resolves.toMatchObject({ status: 'published' })
    expect(await revisions()).toEqual({ ordinary: before.ordinary + 1, pilot: before.pilot + 1 })
  } else if (order === 'pilot publication between ordinary validation and publication') {
    const validated = await validateOrdinary()
    const before = await revisions()
    await f.reserve()
    await f.publish()
    const afterPilot = await revisions()
    expect(afterPilot.ordinary).toBe(before.ordinary)
    expect(afterPilot.pilot).toBeGreaterThan(before.pilot)
    await publishOrdinary(validated)
    expect(await revisions()).toEqual({ ordinary: before.ordinary + 1, pilot: afterPilot.pilot })
  } else await f.reserve()
  if (order === 'pilot first') await publishOrdinary()
  if (order === 'ordinary exposure before pilot admission' || order === 'legacy ordinary exposure before pilot admission') {
    await publishOrdinary()
    await publishDeliveryTeaching(ordinary)
    const { assessmentOpportunityId } = await openTodayCold({ ...ordinary, begun }, ordinary.graph.studySessionId, false)
    const { exposure, caseId } = await f.t.run(async ctx => {
      const check = (await ctx.db.get(assessmentOpportunityId))!
      if (check.assessmentPins.kind !== 'measurement') throw new Error('Expected ordinary measurement check')
      const exposure = (await ctx.db.get(check.deliveryGrantId!))!
      return { exposure, caseId: check.assessmentPins.itemPins.caseId }
    })
    expect(exposure).toMatchObject({ userId, caseId, status: 'granted' })
    expect(exposure).not.toHaveProperty('stimulusHash')
    expect(await f.owner.query(api.dataExport.getExportMetadata, {})).not.toHaveProperty('pilotCollections')
    if (order === 'legacy ordinary exposure before pilot admission') {
      await f.t.run(async ctx => {
        const base = { userId, storageVersion: 'learn-v2.measurement-storage.v1' as const, createdAt: now }
        const unrelated = await ctx.db.insert('learnAssessmentCases', {
          ...base, caseKey: 'ordinary-history-padding', scenarioFingerprint: 'ordinary-history-padding',
          solutionFingerprint: 'ordinary-history-padding', identityPolicyVersion: 'fixture', usageClass: 'unknown',
        })
        for (let i = 0; i < 33; i++) {
          await ctx.db.insert('learnAssessmentExposures', {
            ...base, caseId: unrelated, purpose: 'practice', status: 'granted', projectionDigest: 'fixture',
            deliveryReceiptHash: `ordinary-history-padding-${i}`, serverTime: now - 1, policyVersion: 'fixture', provenanceVersion: 'fixture',
          })
        }
      })
    }
    await f.publish()
    expect(await f.owner.mutation(measurement.enrollProspect, { studySessionId: f.graph.studySessionId,
      familyId: f.begun.familyId, entryPoint: 'today' })).toMatchObject({ status: 'not_admitted', reasonCodes: expect.arrayContaining(['novel_item_unavailable']) })
    expect(await f.t.run(ctx => ctx.db.get(caseId))).not.toBeNull()
  }
  const scenario = noveltyCases[order]
  const materialize = async () => {
    const due = makeFunctionReference<'mutation', { userId: string, cursor?: string }, { status: string, cursor: string | null }>(
      'learnV2MeasurementDueWork:materializeDelayedCheckEligibility')
    const first = await f.t.mutation(due, { userId })
    expect(first).toMatchObject({ status: 'processed', cursor: expect.any(String) })
    expect(await f.t.mutation(due, { userId, cursor: first.cursor! }))
      .toMatchObject({ status: 'processed', cursor: null })
  }
  const latestFact = (id: Id<'learnAssessmentOpportunities'>) => f.t.run(async ctx =>
    (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', id)).order('desc').first())?.fact)
  const cancel = async (assessmentOpportunityId: Id<'learnAssessmentOpportunities'>) => {
    const row = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
    const before = await latestFact(assessmentOpportunityId)
    await expect(f.owner.mutation(api.learnV2Responses.terminalizeResponse, { version: LEARN_V2_PUBLIC_API_VERSION,
      target: { assessmentOpportunityId }, expectedRevision: row.revision, idempotencyKey: 'cancel_shared_stimulus_check', reason: 'cancelled' }))
      .resolves.toMatchObject({ status: 'terminal', reason: 'cancelled' })
    expect(await latestFact(assessmentOpportunityId)).toEqual(before)
    vi.setSystemTime(Date.now() + 1)
  }
  const assertNoveltyLoss = async (assessmentOpportunityId: Id<'learnAssessmentOpportunities'>) => {
    await expect(f.owner.query(api.learnV2Assessments.getAssessmentState, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId }))
      .resolves.toMatchObject({ status: 'unavailable', reasonCodes: ['novel_item_unavailable'] })
  }
  const assertDisposition = async (row: Doc<'learnAssessmentOpportunities'>) => {
    const { reasonCode, episode: disposition, firstCheck: firstDisposition } = scenario!
    const phase = reasonCode === 'novel_item_unavailable' ? 'cancelled' : 'abandoned'
    expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ phase, operationalEligibility: 'blocked', reasonCode })
    expect(await latestFact(row._id)).toMatchObject({ status: phase, reasonCode })
    const report = await checkReportDispositions(f, row.assignmentId!)
    expect(report.episode).toMatchObject({ disposition })
    if (reasonCode === 'novel_item_unavailable') expect(report.episode?.reasonCodes).toContain(reasonCode)
    expect(report.gain).toMatchObject({ counts: { maturedEpisodes: 1, comparablePairs: 0,
      dispositions: { missing_cold: Number(disposition === 'missing_cold'), [disposition]: 1 } },
    sourceAccounting: { exhaustedInventory: { affected: Number(disposition === 'invalid_item_novelty') } } })
    if (firstDisposition) {
      expect(report.first).toMatchObject({ kind: 'first_check_claim_v2', firstSlot: { kind: 'linked', unresolvedReason: firstDisposition,
        ...(reasonCode === 'novel_item_unavailable' ? { inventoryLossReason: reasonCode } : {}) } })
      expect(report.falseMastery).toMatchObject({ counts: { maturedClaims: 1, checkedClaims: 0,
        dispositions: { missing_cold: 0, [firstDisposition]: 1 } },
      sourceAccounting: { exhaustedInventory: { affected: Number(firstDisposition === 'invalid_item_novelty') } } })
    } else {
      expect(report.first).toBeNull()
      expect(report.falseMastery).toBeUndefined()
    }
  }
  if (scenario?.check === 'cold') {
    await publishOrdinary()
    await publishDeliveryTeaching(ordinary)
    await f.publish()
    const allocation = vi.spyOn(Math, 'random').mockReturnValue(0)
    const enrolled = await f.owner.mutation(measurement.enrollProspect, { studySessionId: f.graph.studySessionId,
      familyId: f.begun.familyId, entryPoint: 'today' })
    expect(enrolled.status).toBe('admitted')
    const cold = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique())
    if (!cold) throw new Error('Expected admitted cold check')
    const start = () => f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'cold_shared_stimulus_start' })
    if (scenario.action === 'granted') await expect(start()).resolves.toMatchObject({ status: 'assessment', deliveryGrant: { status: 'granted' } })
    if (scenario.timing === 'after_close') vi.setSystemTime(cold.closeAt + 1)
    if (scenario.action === 'cancel_then_exposure') await cancel(cold._id)
    await openTodayCold({ ...ordinary, begun }, ordinary.graph.studySessionId, false)
    allocation.mockRestore()
    if (scenario.action === 'exposure_then_cancel') {
      await assertNoveltyLoss(cold._id)
      vi.setSystemTime(Date.now() + 1)
      await cancel(cold._id)
    }
    if (scenario.action === 'denied') {
      await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { version: LEARN_V2_PUBLIC_API_VERSION,
        assessmentOpportunityId: cold._id, expectedRevision: cold.revision, idempotencyKey: 'cold_shared_stimulus_grant' }))
        .resolves.toMatchObject({ status: 'unavailable', reasonCodes: ['novel_item_unavailable'] })
      expect(await latestFact(cold._id)).toMatchObject({ status: 'blocked', reasonCode: 'novel_item_unavailable' })
      await expect(f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.graph.studySessionId,
        idempotencyKey: 'teach_after_registered_novelty_denial' })).resolves.toMatchObject({ admission: { status: 'ordinary' },
        value: { blocks: expect.arrayContaining([expect.objectContaining({ kind: 'explanation' })]) } })
    }
    vi.setSystemTime(Math.max(Date.now(), cold.closeAt))
    await materialize()
    const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
    await openReportCheckAtStart(f, day7, materialize)
    vi.setSystemTime(day7.closeAt)
    await materialize()
    await assertDisposition(cold)
  }
  if (scenario && scenario.check !== 'cold') {
    const beforeReadiness = scenario.timing === 'before_readiness'
    await publishOrdinary()
    await publishDeliveryTeaching(ordinary)
    await f.publish()
    const allocation = vi.spyOn(Math, 'random').mockReturnValue(0)
    const pilotCold = await openTodayCold(f)
    if (scenario.check === 'first_check') await seedIndependentBasis(f, pilotCold.assessmentOpportunityId)
    allocation.mockReturnValue((beforeReadiness ? 2 : 5) / 0x1_0000_0000)
    const ordinaryCold = await openTodayCold({ ...ordinary, begun }, ordinary.graph.studySessionId)
    allocation.mockRestore()
    const delayed = (coldId: Id<'learnAssessmentOpportunities'>) => f.t.run(async ctx => {
      const cold = (await ctx.db.get(coldId))!
      return (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique())!
    })
    const grant = (row: { _id: Id<'learnAssessmentOpportunities'>, revision: number }, idempotencyKey: string) =>
      f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { version: LEARN_V2_PUBLIC_API_VERSION,
        assessmentOpportunityId: row._id, expectedRevision: row.revision, idempotencyKey })
    await materialize()
    const pilotDelay = await delayed(pilotCold.assessmentOpportunityId)
    expect(pilotDelay.assessmentPins).toMatchObject({ kind: 'measurement', itemPins: { formLabel: 'B' } })
    if (scenario.check === 'first_check') expect(pilotDelay.firstCheckClaim).toBeDefined()
    vi.setSystemTime(pilotDelay.openAt)
    await materialize()
    const whenOpened = await delayed(pilotCold.assessmentOpportunityId)
    if (beforeReadiness) {
      expect(await f.t.run(ctx => ctx.db.get(ordinaryCold.assessmentOpportunityId))).toMatchObject({
        assessmentPins: { itemPins: { formLabel: 'B' } }, phase: 'submitted_sealed',
      })
      expect(whenOpened).toMatchObject({ phase: 'preparing', operationalEligibility: 'blocked', reasonCode: 'novel_item_unavailable' })
      expect(await latestFact(pilotDelay._id)).toMatchObject({ status: 'blocked', reasonCode: 'novel_item_unavailable' })
    } else {
      expect(whenOpened).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible' })
      const ordinaryDelay = await delayed(ordinaryCold.assessmentOpportunityId)
      expect(ordinaryDelay).toMatchObject({
        assessmentPins: { kind: 'measurement', itemPins: { formLabel: 'B' } }, phase: 'ready', operationalEligibility: 'eligible',
      })
      if (scenario.action === 'granted') await expect(grant(whenOpened, 'pilot_delayed_shared_stimulus')).resolves.toMatchObject({ status: 'granted' })
      if (scenario.action === 'cancel_then_exposure') await cancel(whenOpened._id)
      const exposed = await grant(ordinaryDelay, 'ordinary_delayed_shared_stimulus')
      if (exposed.status !== 'granted') throw new Error(JSON.stringify(exposed))
      if (scenario.action === 'exposure_then_cancel') {
        await assertNoveltyLoss(whenOpened._id)
        if (scenario.check === 'first_check') {
          await expect(grant(whenOpened, 'novelty_deny_before_cancellation')).resolves.toMatchObject({ status: 'unavailable', reasonCodes: ['novel_item_unavailable'] })
          expect(await latestFact(whenOpened._id)).toMatchObject({ status: 'blocked', reasonCode: 'novel_item_unavailable' })
        }
        vi.setSystemTime(Date.now() + 1)
        await cancel(whenOpened._id)
      }
      if (scenario.action === 'denied') {
        await expect(grant(whenOpened, 'pilot_delayed_shared_stimulus')).resolves.toMatchObject({
          status: 'unavailable', reasonCodes: ['novel_item_unavailable'],
        })
        expect(await latestFact(pilotDelay._id)).toMatchObject({ status: 'blocked', reasonCode: 'novel_item_unavailable' })
      }
    }
    vi.setSystemTime(pilotDelay.closeAt)
    if (scenario.closeVia === 'response') {
      const current = (await f.t.run(ctx => ctx.db.get(pilotDelay._id)))!
      const request = { version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: current._id }, expectedRevision: current.revision,
        idempotencyKey: 'novelty_terminalize_123456', reason: 'abandoned' as const }
      const terminalized = await f.owner.mutation(api.learnV2Responses.terminalizeResponse, request)
      expect(terminalized).toMatchObject({ status: 'terminal', reason: 'cancelled' })
      expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, request)).toEqual(terminalized)
    } else if (scenario.closeVia === 'plan') {
      await expect(f.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, {
        learningVoidId: f.graph.learningVoidId, idempotencyKey: 'novelty_plan_expiry_123456',
      })).rejects.toThrow('pilot_space_generation_off')
      if (whenOpened.contextPins.kind !== 'session') throw new Error('Expected a bound delayed check')
      await expect(f.owner.mutation(api.learnV2Plans.markStudySessionMissed, {
        studySessionId: whenOpened.contextPins.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'novelty_session_expiry_123456',
      })).rejects.toThrow('pilot_space_generation_off')
      expect(await f.t.run(ctx => ctx.db.get(whenOpened._id))).toMatchObject({ phase: 'ready', reasonCode: 'novel_item_unavailable' })
    }
    await materialize()
    await assertDisposition(pilotDelay)
    if (!beforeReadiness && scenario.action !== 'granted' && whenOpened.contextPins.kind === 'session') {
      const sessionId = whenOpened.contextPins.studySessionId
      expect(await f.t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ status: 'cancelled', auditReasonCode: 'novel_item_unavailable' })
    }
  }
  const readItems = (familyId: Id<'learnMeasurementFamilies'>) => f.t.run(ctx => ctx.db.query('learnMeasurementItems')
    .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q => q.eq('userId', userId).eq('familyId', familyId).eq('familyRevision', family.revision)).take(4))
  const [ordinaryItems, pilotItems] = await Promise.all([readItems(begun.familyId), readItems(f.begun.familyId)])
  expect(ordinaryItems).toHaveLength(3)
  expect(pilotItems.map(item => [item.formLabel, item.prompt, item.learningVoidId])).toEqual(
    ordinaryItems.map(item => [item.formLabel, item.prompt, f.graph.learningVoidId]))
  for (const [index, item] of ordinaryItems.entries()) {
    const pilotItem = pilotItems[index]!
    expect(item.caseId).not.toBe(pilotItem.caseId)
    const [regular, reserved] = await f.t.run(async ctx => Promise.all([ctx.db.get(item.caseId), ctx.db.get(pilotItem.caseId)]))
    expect(regular).not.toHaveProperty('pilotSpaceId')
    expect(reserved).toMatchObject({ pilotSpaceId: f.graph.learningVoidId,
      scenarioFingerprint: regular!.scenarioFingerprint, solutionFingerprint: regular!.solutionFingerprint })
  }
  const getOrdinary = () => f.t.query(commands.getValidatedFamily, { tokenIdentifier: userId, familyId: begun.familyId })
  const before = await getOrdinary()
  expect(before.members).toHaveLength(3)
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await readItems(begun.familyId)).toEqual(ordinaryItems)
  expect(await readItems(f.begun.familyId)).toEqual([])
  expect(await getOrdinary()).toEqual(before)
})

test('registered source reuse keeps URL identities and snapshot revisions in their Void', async () => {
  const f = await pilot()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'ordinary-source-reuse', adapters: false })
  const url = 'https://example.com/same-source'
  const externalKey = await measurementDigest({ sourceUrl: url })
  await f.t.run(async ctx => {
    await ctx.db.patch(ordinary.graph.blueprintRevisionId, { status: 'draft' })
    await ctx.db.patch(f.graph.sourceIdentityId, { externalKey })
  })
  const register = (graph: typeof f.graph, idempotencyKey: string) => f.owner.mutation(api.learnV2Sources.registerCandidate, {
    learningVoidId: graph.learningVoidId, blueprintRevisionId: graph.blueprintRevisionId, url,
    expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey,
  })
  const first = await register(ordinary.graph, 'ordinary-source-reuse-first')
  await expect(register(f.graph, 'pilot-source-reuse-refused')).rejects.toThrow('pilot_space_generation_off')
  const second = await register(ordinary.graph, 'ordinary-source-reuse-second')
  const [a, b] = await f.t.run(ctx => Promise.all([ctx.db.get(first.sourceSnapshotId), ctx.db.get(second.sourceSnapshotId)]))
  expect(a).toMatchObject({ learningVoidId: ordinary.graph.learningVoidId, revision: 1 })
  expect(b).toMatchObject({ sourceIdentityId: a!.sourceIdentityId, learningVoidId: ordinary.graph.learningVoidId, revision: 2 })
  expect(a!.sourceIdentityId).not.toBe(f.graph.sourceIdentityId)
})

test('identical source snapshots cannot supply teaching across publication scopes', async () => {
  const f = await pilot()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'ordinary-matching-source', adapters: false })
  await f.reserve()
  const links = await f.t.run(async ctx => {
    const { _id: _identityId, _creationTime: _identityTime, ...source } = (await ctx.db.get(f.graph.sourceIdentityId))!
    const { _id: _snapshotId, _creationTime: _snapshotTime, ...snapshot } = (await ctx.db.get(f.graph.sourceSnapshotId))!
    const { _id: _excerptId, _creationTime: _excerptTime, ...excerpt } = (await ctx.db.get(f.graph.sourceExcerptId))!
    await ctx.db.replace(ordinary.graph.sourceIdentityId, { ...source, learningVoidId: ordinary.graph.learningVoidId, canonicalUrl: 'https://ordinary-scope.example/source' })
    await ctx.db.replace(ordinary.graph.sourceSnapshotId, { ...snapshot, sourceIdentityId: ordinary.graph.sourceIdentityId,
      learningVoidId: ordinary.graph.learningVoidId, blueprintRevisionId: ordinary.graph.blueprintRevisionId,
      privateLocator: 'https://ordinary-scope.example/source', contentHash: snapshot.contentHash ?? 'a'.repeat(64) })
    await ctx.db.replace(ordinary.graph.sourceExcerptId, { ...excerpt, sourceSnapshotId: ordinary.graph.sourceSnapshotId })
    const pilot = (await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
      q.eq('userId', userId).eq('objectiveId', f.graph.objectiveId)).unique())!
    const regular = (await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
      q.eq('userId', userId).eq('objectiveId', ordinary.graph.objectiveId)).unique())!
    await ctx.db.patch(pilot._id, { sourceSnapshotId: ordinary.graph.sourceSnapshotId })
    await ctx.db.patch(regular._id, { sourceSnapshotId: f.graph.sourceSnapshotId })
    return { pilot, regular }
  })
  await expect(f.publish()).rejects.toThrow('comparison_coverage_unknown')
  await expect(publishDeliveryTeaching({ t: f.t, graph: { ...ordinary.graph, sourceSnapshotId: f.graph.sourceSnapshotId,
    sourceExcerptId: f.graph.sourceExcerptId } })).rejects.toThrow('evidence_unavailable')
  await f.t.run(async ctx => {
    await ctx.db.patch(links.pilot._id, { sourceSnapshotId: f.graph.sourceSnapshotId })
    await ctx.db.patch(links.regular._id, { sourceSnapshotId: ordinary.graph.sourceSnapshotId })
  })
  const pilotContent = await f.publish()
  const ordinaryContent = await publishDeliveryTeaching(ordinary)
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  await f.t.run(async ctx => {
    expect(await ctx.db.get(pilotContent)).toBeNull()
    expect(await ctx.db.get(f.graph.sourceSnapshotId)).toBeNull()
    expect(await ctx.db.get(ordinaryContent)).toMatchObject({ status: 'published' })
    expect(await ctx.db.get(ordinary.graph.sourceSnapshotId)).toMatchObject({ status: 'user_accepted' })
  })
})

test('retiring and reprovisioning a pilot preserves stimulus novelty until account deletion', async () => {
  const first = await pilot()
  await first.reserve()
  await first.publish()
  const { assessmentOpportunityId } = await openTodayCold(first, first.graph.studySessionId, false)
  const { studyCase, history } = await first.t.run(async ctx => {
    const opportunity = (await ctx.db.get(assessmentOpportunityId))!
    if (opportunity.assessmentPins.kind !== 'measurement') throw new Error('Expected a measurement check')
    const studyCase = (await ctx.db.get(opportunity.assessmentPins.itemPins.caseId))!
    return { studyCase, history: await ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId', q => q.eq('userId', userId)).unique() }
  })
  expect(history).toEqual({ _id: expect.any(String), _creationTime: expect.any(Number), userId,
    stimulusHash: await measurementDigest(['learn-v2.pilot-stimulus.v1', userId, studyCase.scenarioFingerprint]) })
  await first.t.run(ctx => ctx.db.delete(history!._id))
  await first.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: first.graph.learningVoidId })
  await first.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await first.t.run(ctx => ctx.db.get(studyCase._id))).toBeNull()

  const next = await pilot(false, 'ABC', false, { test: first.t, fixtureKey: 'replacement' })
  await next.reserve()
  await next.publish()
  expect(await next.owner.mutation(measurement.enrollProspect, { studySessionId: next.graph.studySessionId,
    familyId: next.begun.familyId, entryPoint: 'today',
  })).toMatchObject({ status: 'not_admitted', reasonCodes: expect.arrayContaining(['novel_item_unavailable']) })
  const authorizationId = await authorizeExport(next.owner)
  const exported = await next.owner.query(api.dataExport.getUserDataPage, { collection: 'learnPilotStimulusExposures', authorizationId, paginationOpts: { cursor: null, numItems: 1 } })
  expect(exported.page).toEqual([{ _id: expect.any(String), _creationTime: expect.any(Number), stimulusHash: history!.stimulusHash }])
  await next.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: next.graph.learningVoidId })
  await next.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  policy.enabled = false
  await next.t.mutation(internal.accountDeletion.deleteAccountCascade, { userId })
  let phase
  for (let batch = 0; batch < 250; batch++) {
    await next.t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    phase = (await next.t.query(internal.accountDeletion.getDeletionTombstone, { userId }))?.phase
    if (phase === 'waitingExternal' || phase === 'complete') break
  }
  expect(phase).toMatch(/^(waitingExternal|complete)$/u)
  expect(await next.t.run(ctx => ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId', q => q.eq('userId', userId)).first())).toBeNull()
}, 30_000)

test('publication refuses a fourth pilot lesson before it can strand a granted check', { timeout: 30_000 }, async () => {
  const f = await pilot(false, 'ABCD')
  await f.reserve()
  await f.publish()
  const { assessmentOpportunityId } = await openTodayCold(f, f.graph.studySessionId, false)
  const sessions = await f.t.run(async ctx => {
    const first = (await ctx.db.get(f.graph.studySessionId))!
    const { studyPlanRevisionId, primaryObjectiveId, scheduledStartAt } = first
    const later = []
    for (let day = 1; day <= 3; day++) later.push(await ctx.db.insert('studySessions', {
      userId, studyPlanRevisionId, primaryObjectiveId, status: 'planned', revision: 1, scheduledStartAt: scheduledStartAt + day * 86_400_000,
    }))
    return later
  })
  await f.publish(undefined, sessions[0]!)
  await f.publish(undefined, sessions[1]!)
  await expect(f.publish(undefined, sessions[2]!)).rejects.toThrow('pilot_publication_inventory_limit')
  const cold = await f.t.run(async ctx => {
    expect(await ctx.db.get(sessions[2]!)).toMatchObject({ status: 'planned', revision: 1 })
    expect(await ctx.db.query('sessionContent').withIndex('by_userId_and_pilotSpaceId', q =>
      q.eq('userId', userId).eq('pilotSpaceId', f.graph.learningVoidId)).take(4)).toHaveLength(3)
    expect(await ctx.db.query('learnArtifactLineages').withIndex('by_userId_and_pilotSpaceId_and_classification', q =>
      q.eq('userId', userId).eq('pilotSpaceId', f.graph.learningVoidId).eq('classification', 'teaching')).take(33)).toHaveLength(30)
    return (await ctx.db.get(assessmentOpportunityId))!
  })
  expect(await f.proofs()).toHaveLength(120)
  const receipt = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'pilot_answer_after_third_publication',
    response: { target: { assessmentOpportunityId }, expectedRevision: cold.revision, payload: { kind: 'numeric', value: 26, unit: 'items' } },
  } })
  expect(receipt.kind).toBe('accepted')
  if (receipt.kind !== 'accepted') throw new Error('Expected answer acceptance at the publication ceiling')
  expect(await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, { version: LEARN_V2_PUBLIC_API_VERSION,
    submissionId: receipt.submissionId, idempotencyKey: 'pilot_score_after_third_publication',
  })).toMatchObject({ status: 'scored' })
  expect(await f.t.mutation(makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId }))
    .toMatchObject({ status: 'processed', complete: true })
})

test('an incomplete pilot lineage read leaves the granted check and answer retry available', async () => {
  const f = await pilot(false, 'ABCD')
  await f.reserve()
  await f.publish()
  const { assessmentOpportunityId } = await openTodayCold(f, f.graph.studySessionId, false)
  const cold = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  const overfill = () => f.t.run(async ctx => {
    const first = (await ctx.db.query('learnArtifactLineages').withIndex('by_userId_and_pilotSpaceId_and_classification', q =>
      q.eq('userId', userId).eq('pilotSpaceId', f.graph.learningVoidId).eq('classification', 'teaching')).first())!
    const { _id, _creationTime, ...lineage } = first
    const ids = []
    for (let i = 0; i < 23; i++) ids.push(await ctx.db.insert('learnArtifactLineages', lineage))
    return ids
  })
  const clear = (ids: Id<'learnArtifactLineages'>[]) => f.t.run(async ctx => {
    for (const id of ids) await ctx.db.delete(id)
  })
  const overflow = await overfill()
  const answer = () => f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'pilot_incomplete_then_retry_answer',
    response: { target: { assessmentOpportunityId }, expectedRevision: cold.revision, payload: { kind: 'numeric', value: 26, unit: 'items' } },
  } })
  expect(await answer()).toMatchObject({ kind: 'rejected', reasonCode: 'verification_incomplete' })
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId }))
    .toMatchObject({ status: 'unavailable', reasonCodes: ['verification_incomplete'] })
  expect(await f.t.mutation(makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId }))
    .toMatchObject({ status: 'verification_incomplete', cursor: null, processed: 0, complete: false })
  const cron = learnDueCron()
  await f.t.mutation(cron.reference, cron.args)
  const work = (await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', userId).eq('key', `${assessmentOpportunityId}:open`)).unique()))!
  expect(work.inFlight).toBe(true)
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:applyDelayedCheckWork'), { userId, workId: work._id, generation: work.generation })
  const pending = await f.t.run(ctx => ctx.db.get(work._id))
  expect(pending).toMatchObject({ state: 'pending', inFlight: false, attempts: 0, domainChecks: 1 })
  expect(pending?.lastProcessedAt).toBeUndefined()
  expect(pending?.nextAttemptAt).toBeGreaterThan(Date.now())
  expect(await f.t.run(ctx => ctx.db.get(assessmentOpportunityId))).toEqual(cold)
  await clear(overflow)
  const accepted = await answer()
  if (accepted.kind !== 'accepted') throw new Error('Expected the original answer command to be retryable')
  const score = () => f.owner.action(api.learnV2Mastery.scoreMasterySubmission, { version: LEARN_V2_PUBLIC_API_VERSION,
    submissionId: accepted.submissionId, idempotencyKey: 'pilot_incomplete_then_retry_scoring',
  })
  const scoringOverflow = await overfill()
  const sealed = await f.t.run(ctx => ctx.db.get(assessmentOpportunityId))
  expect(await score()).toMatchObject({ status: 'retryable_failure', reasonCodes: ['verification_incomplete'] })
  expect(await f.t.run(ctx => ctx.db.get(assessmentOpportunityId))).toEqual(sealed)
  await clear(scoringOverflow)
  expect(await score()).toMatchObject({ status: 'scored' })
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

async function preparePilotCanvas(test?: Pilot['t'], entryPoint: 'canvas' | 'today' | 'session_deep_link' = 'canvas', manifestDuration?: number,
  options: { teachFirst?: boolean, legacyBaseline?: boolean } = {}) {
  const f = await pilot(true, 'ABC', options.teachFirst ?? false, { test, legacyBaseline: options.legacyBaseline })
  if (manifestDuration !== undefined) Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { endsAt: new Date(Date.now() + manifestDuration).toISOString() })
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
  })
  await f.reserve()
  const contentId = await f.publish()
  expect(await f.t.run(ctx => ctx.db.get(contentId))).not.toHaveProperty('providerModel')
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2 }
  if (entryPoint !== 'canvas') {
    policy.pointers = true
    const started = await f.owner.mutation(api.learnV2SessionContent.startStudySession, { ...request, entryPoint,
      expectedContentRevision: 1, idempotencyKey: 'equal_groups_prepare_today_canvas_123456' })
    expect(started).toMatchObject({ status: 'assessment', assessment: { kind: 'check', check: { state: 'ready', destination: { kind: 'canvas' } } }, deliveryGrant: null })
    const cold = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first())
    if (cold?.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected a Today-bound Canvas check')
    return { f, prepared: { assessmentOpportunityId: cold._id, sessionContentId: cold.contextPins.sessionContentId }, request }
  }
  const prepared = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { ...request,
    idempotencyKey: 'equal_groups_prepare_canvas_123456' })
  if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared))
  return { f, prepared, request }
}

async function attachPilotCanvas(test?: Pilot['t'], options: { teachFirst?: boolean, legacyBaseline?: boolean } = {}) {
  const { f, request } = await preparePilotCanvas(test, 'canvas', undefined, options)
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { ...request, idempotencyKey: 'equal_groups_attach_canvas_123456' })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  return { f, attached }
}

function materializePilotDueWork(f: Pilot) {
  return f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
}

async function openReportCheckAtStart(f: Pilot, row: Doc<'learnAssessmentOpportunities'>, materialize = () => materializePilotDueWork(f)) {
  vi.setSystemTime(row.openAt)
  await materialize()
  expect(await f.t.run(ctx => ctx.db.get(row._id))).toMatchObject({ pilotDeliveryWitness: { effectiveAt: row.openAt } })
}

test('Today admission and the shared grant can each witness a pilot cold check', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const cold = await enrollTodayCold(f)
  const window = { surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt }
  expect(cold.pilotDeliveryWitness).toEqual({ ...window, effectiveAt: cold.openAt, discoveredAtOpening: true })
  await f.t.run(ctx => ctx.db.patch(cold._id, { pilotDeliveryWitness: undefined }))
  vi.setSystemTime(cold.openAt + 1)
  await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { version: LEARN_V2_PUBLIC_API_VERSION,
    assessmentOpportunityId: cold._id, expectedRevision: cold.revision, idempotencyKey: 'witness_missing_today_grant_123456' }))
    .resolves.toMatchObject({ status: 'granted' })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'test_open', pilotDeliveryWitness: { ...window, effectiveAt: Date.now() } })
})

test('a served Today prompt witnesses a pilot check while its lesson is planned', async () => {
  const f = await pilot()
  await f.reserve()
  const cold = await enrollTodayCold(f)
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toMatchObject({ status: 'planned' })
  expect(cold.pilotDeliveryWitness).toBeUndefined()

  vi.setSystemTime(cold.openAt + 1)
  const args = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: cold._id }
  await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { ...args, expectedRevision: cold.revision + 1,
    idempotencyKey: 'wrong_revision_prompt_witness_123456' })).resolves.toMatchObject({ status: 'unavailable', reasonCodes: ['revision_conflict'] })
  expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryWitness).toBeUndefined()

  const grant = { ...args, expectedRevision: cold.revision, idempotencyKey: 'planned_lesson_prompt_witness_123456' }
  const result = await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, grant)
  expect(result).toMatchObject({ status: 'granted' })
  await expect(f.owner.query(api.learnV2Assessments.getAssessment, args)).resolves.toMatchObject({ status: 'delivered', prompt: expect.any(String) })
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toMatchObject({ status: 'planned' })
  const pilotDeliveryWitness = { surface: 'today', effectiveAt: Date.now(), openAt: cold.openAt, closeAt: cold.closeAt }
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'test_open', pilotDeliveryWitness })

  vi.setSystemTime(cold.openAt + 1_000)
  await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, grant)).resolves.toEqual(result)
  expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryWitness).toEqual(pilotDeliveryWitness)

  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime(day7.closeAt)
  await materializePilotDueWork(f)
  await expectCheckClosureReport(f, cold.assignmentId!, 'evidence_unavailable', 'evidence_unavailable', null)
})

test('publishing the bound lesson late witnesses the Today check without counting a learner miss', async () => {
  const f = await pilot()
  await f.reserve()
  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toBeUndefined()
  const atOpening = await f.owner.query(api.learnV2Today.getToday, {})
  expect(atOpening).toMatchObject({ status: 'empty' })
  expect(atOpening).not.toHaveProperty('checkPointers.checks.0')
  const publishedAt = cold.openAt + 1
  vi.setSystemTime(publishedAt)
  await f.publish()
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'ready', assessment: { kind: 'check' } })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'ready',
    pilotDeliveryWitness: { surface: 'today', effectiveAt: publishedAt, openAt: cold.openAt, closeAt: cold.closeAt } })
  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
})

test('a pilot check displaced by the ordinary Today session at opening is a system loss', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'today-opening-ordinary-priority', adapters: false })
  await publishDeliveryTeaching(ordinary)
  const earlier = ordinary.graph.studySessionId
  const slotEnd = Date.now() + 60_000
  await f.t.run(ctx => ctx.db.patch(earlier, { scheduledStartAt: Date.now() - 60_000, scheduledEndAt: slotEnd }))
  const cold = await enrollTodayCold(f)

  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'ready', sessionId: earlier })
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).resolves.toMatchObject({ checks: [] })
  vi.setSystemTime(slotEnd + 1)
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId,
    assessment: { kind: 'check', state: { assessmentOpportunityId: cold._id } } })

  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
})

test.each([
  'operator pause',
  'coverage observer',
  'grant refusal',
  'delivery read refusal',
  'submission refusal',
  'session start refusal',
] as const)('Today expiry treats an in-window response capability rollback (%s) as evidence_unavailable', async path => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt, effectiveAt: cold.openAt, discoveredAtOpening: true })

  vi.setSystemTime(cold.openAt + 60_000)
  if (path === 'operator pause') {
    expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })).toEqual({ enabled: false })
    policy.enabled = false
  } else if (path === 'coverage observer') {
    policy.responses = false
  } else {
    policy.enabled = false
  }

  await expect(f.owner.query(api.learnV2Assessments.getAssessment, {
    version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: cold._id,
  })).resolves.toMatchObject({ status: 'disabled' })

  if (path === 'coverage observer') {
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  } else if (path === 'grant refusal') {
    await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: cold._id, expectedRevision: cold.revision,
      idempotencyKey: 'today_rollback_grant_refusal_12345',
    })).resolves.toMatchObject({ status: 'disabled' })
  } else if (path === 'delivery read refusal') {
    await expect(f.owner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: cold._id, idempotencyKey: 'today_rollback_read_refusal_12345',
    })).resolves.toMatchObject({ value: { status: 'disabled' } })
  } else if (path === 'submission refusal') {
    await expect(f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'today_rollback_submit_refusal_12345',
        response: { target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision, payload: { kind: 'numeric', value: 26, unit: 'items' } },
      },
    })).resolves.toMatchObject({ kind: 'rejected', reasonCode: 'disabled' })
  } else if (path === 'session start refusal') {
    await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
      entryPoint: 'today', idempotencyKey: 'today_rollback_session_start_12345',
    })).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  }

  vi.setSystemTime(cold.closeAt - 60_000)
  policy.enabled = true
  policy.responses = undefined
  if (path === 'operator pause') {
    expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: true })).toEqual({ enabled: true })
  }

  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime(day7.closeAt)
  await materializePilotDueWork(f)
  await expectCheckClosureReport(f, cold.assignmentId!, 'evidence_unavailable', 'evidence_unavailable', null)
}, 30_000)

const todayCapabilityCutoffCases = (['operator pause', 'coverage observer', 'grant refusal'] as const)
  .flatMap(path => ([-1, 0, 1] as const).map(offset => ({ path, offset })))

test.each(todayCapabilityCutoffCases)('Today capability rollback via $path at close plus $offset ms respects the exclusive closeAt cutoff', async ({ path, offset }) => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt, effectiveAt: cold.openAt, discoveredAtOpening: true })

  vi.setSystemTime(cold.closeAt + offset)
  if (path === 'operator pause') {
    expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: false })).toEqual({ enabled: false })
    policy.enabled = false
  } else if (path === 'coverage observer') {
    policy.responses = false
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  } else {
    policy.enabled = false
    await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: cold._id, expectedRevision: cold.revision,
      idempotencyKey: `today_cutoff_grant_${offset}_12345`,
    })).resolves.toMatchObject({ status: 'disabled' })
  }

  vi.setSystemTime(cold.closeAt + 2)
  policy.enabled = true
  policy.responses = undefined
  if (path === 'operator pause') {
    expect(await f.t.mutation(internal.learnV2Access.setTodayDeliveryAvailability, { enabled: true })).toEqual({ enabled: true })
  }
  await materializePilotDueWork(f)
  const expected = offset < 0
    ? { phase: 'cancelled', reasonCode: 'evidence_unavailable' }
    : { phase: 'abandoned', reasonCode: 'missing_cold' }
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject(expected)
}, 30_000)

test.each([
  'remains due through close',
  'slot expires before close',
  'folder deleted before close',
  'started before close',
] as const)('Today expiry settles as evidence_unavailable when an ordinary retained review displaces the route (%s)', async mode => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: `today-route-loss-${mode}`, adapters: false })
  await publishDeliveryTeaching(ordinary)
  const retainedSessionId = ordinary.graph.studySessionId
  const dueAt = now + 60_000
  if (mode === 'started before close') {
    await f.t.run(async ctx => {
      await ctx.db.patch(retainedSessionId, { scheduledStartAt: dueAt, scheduledEndAt: undefined })
      await ctx.db.insert('masteryRecords', {
        userId, blueprintRevisionId: ordinary.graph.blueprintRevisionId, objectiveId: ordinary.graph.objectiveId,
        scopeKey: await masteryScopeKey(userId, ordinary.graph.blueprintRevisionId, ordinary.graph.objectiveId),
        state: 'independent', nextReviewAt: dueAt, updatedAt: now,
      })
    })
  } else {
    await f.t.run(ctx => ctx.db.patch(retainedSessionId, {
      placementKind: 'retained_review',
      scheduledStartAt: dueAt,
      scheduledEndAt: mode === 'slot expires before close' ? dueAt + 60_000 : undefined,
    }))
  }

  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt, effectiveAt: cold.openAt, discoveredAtOpening: true })
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({
    status: 'ready', sessionId: f.graph.studySessionId, assessment: { kind: 'check', state: { assessmentOpportunityId: cold._id } },
  })

  vi.setSystemTime(dueAt)
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ sessionId: retainedSessionId })
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).resolves.toMatchObject({ checks: [] })

  if (mode === 'folder deleted before close') {
    vi.setSystemTime(dueAt + 30_000)
    const ordinaryVoid = (await f.t.run(ctx => ctx.db.get(ordinary.graph.learningVoidId)))!
    await f.owner.mutation(api.folders.deleteFolder, { id: ordinaryVoid.folderId })
    expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryInterruptedAt).toBe(dueAt + 30_000)
    await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({
      status: 'ready', sessionId: f.graph.studySessionId, assessment: { kind: 'check', state: { assessmentOpportunityId: cold._id } },
    })
  } else if (mode === 'started before close') {
    vi.setSystemTime(dueAt + 30_000)
    await f.t.run(ctx => ctx.db.patch(ordinary.graph.catalogId, { measurementCapability: { enabled: false } }))
    await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: retainedSessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
      entryPoint: 'today', idempotencyKey: 'start_displacing_retained_review_12345',
    })).resolves.toMatchObject({ status: 'in_progress' })
    await f.t.run(ctx => ctx.db.patch(ordinary.graph.catalogId, { measurementCapability: { enabled: true } }))
    expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryInterruptedAt).toBe(dueAt + 30_000)
  }

  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime(day7.closeAt)
  await materializePilotDueWork(f)
  await expectCheckClosureReport(f, cold.assignmentId!, 'evidence_unavailable', 'evidence_unavailable', null)
}, 30_000)

test.each([-1, 0, 1] as const)('Today route displacement by an ordinary retained review at close plus %i ms respects the exclusive closeAt cutoff', async offset => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: `today-route-cutoff-${offset}`, adapters: false })
  await publishDeliveryTeaching(ordinary)
  const retainedSessionId = ordinary.graph.studySessionId
  await f.t.run(ctx => ctx.db.patch(retainedSessionId, {
    placementKind: 'retained_review',
    scheduledStartAt: now + 3_600_000,
    scheduledEndAt: undefined,
  }))

  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt, effectiveAt: cold.openAt, discoveredAtOpening: true })
  const dueAt = cold.closeAt + offset
  await f.t.run(ctx => ctx.db.patch(retainedSessionId, { scheduledStartAt: dueAt }))

  vi.setSystemTime(cold.openAt + 60_000)
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({
    status: 'ready', sessionId: f.graph.studySessionId, assessment: { kind: 'check', state: { assessmentOpportunityId: cold._id } },
  })

  vi.setSystemTime(dueAt)
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ sessionId: retainedSessionId })

  vi.setSystemTime(cold.closeAt + 2)
  await materializePilotDueWork(f)
  const expected = offset < 0
    ? { phase: 'cancelled', reasonCode: 'evidence_unavailable' }
    : { phase: 'abandoned', reasonCode: 'missing_cold' }
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject(expected)
}, 30_000)

test.each([
  'post-close before sweep',
  'bounded folder deletion',
  'same-ms report revocation',
] as const)('Today route loss latches across %s before competing state is removed', async mode => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: `today-route-loss-edge-${mode}`, adapters: false })
  await publishDeliveryTeaching(ordinary)
  const retainedSessionId = ordinary.graph.studySessionId
  const dueAt = now + 60_000
  const ordinaryVoid = (await f.t.run(ctx => ctx.db.get(ordinary.graph.learningVoidId)))!
  await f.t.run(async ctx => {
    await ctx.db.patch(retainedSessionId, { placementKind: 'retained_review', scheduledStartAt: dueAt, scheduledEndAt: undefined })
    if (mode === 'bounded folder deletion') {
      for (let index = 0; index < 6; index++) {
        await ctx.db.insert('documents', { userId, folderId: ordinaryVoid.folderId, filename: `doc-${index}.txt`, status: 'success', fileSize: 16 })
      }
    }
  })

  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt, effectiveAt: cold.openAt, discoveredAtOpening: true })

  vi.setSystemTime(dueAt)
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ sessionId: retainedSessionId })

  const deleteAt = mode === 'post-close before sweep' ? cold.closeAt + 30_000 : dueAt + 30_000
  vi.setSystemTime(deleteAt)
  if (mode === 'same-ms report revocation') {
    await f.t.run(async ctx => {
      const watermark = (await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
      await ctx.db.patch(watermark._id, { reportRevokedAt: deleteAt })
    })
  }
  const deleted = await f.owner.mutation(api.folders.deleteFolder, { id: ordinaryVoid.folderId })
  if (mode === 'bounded folder deletion') expect(deleted).toMatchObject({ pending: true })
  expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryInterruptedAt).toBe(Math.min(deleteAt, cold.closeAt - 1))

  vi.setSystemTime(Math.max(cold.closeAt, deleteAt + 1))
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
}, 30_000)

test('Today expiry treats a competing non-pilot Today-admitted check that opens and closes before closeAt as evidence_unavailable', async () => {
  const f = await pilot()
  policy.protocol = { ...policy.protocol!, enrollmentEndAt: now + 30 * 86_400_000 }
  await f.reserve()
  await f.publish()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'today-competing-native-check', adapters: false })
  const begun = await f.t.mutation(commands.beginFamilyGeneration, {
    tokenIdentifier: userId, studySessionId: ordinary.graph.studySessionId, expectedSessionRevision: 1,
    familyKey: 'synthetic.family.v1.today-competing-native-check', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
    equivalenceDescriptorJson: JSON.stringify({ ...ordinary.descriptor, thresholdVersion: numericBinding.thresholdVersion }),
    idempotencyKey: 'today-competing-native-family',
  })
  const ordinaryArgs = { tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken!, expectedRevision: begun.revision }
  const compare = measurementItemAdapters.compare
  vi.spyOn(measurementItemAdapters, 'compare').mockImplementation(async input =>
    input.separation ? await compare(input) : { decision: 'pass', coverage: 'complete' })
  vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({
    generatorVersion: ordinary.generated.generatorVersion,
    members: ordinary.generated.members.map(member => ({ ...member, scoringBinding: numericBinding })),
  })
  const staged = await f.t.mutation(commands.generateFamilyCandidates, ordinaryArgs)
  if (!('revision' in staged)) throw new Error(JSON.stringify(staged))
  const validated = await f.t.mutation(commands.validateFamily, { ...ordinaryArgs, expectedRevision: staged.revision })
  if (validated.status !== 'validated') throw new Error(JSON.stringify(validated))
  expect(await f.t.mutation(commands.publishFamily, { ...ordinaryArgs, expectedRevision: validated.revision })).toMatchObject({ status: 'published' })
  await publishDeliveryTeaching(ordinary)

  // Enroll an ordinary episode first, materialize its day-7 Today check, and complete its ordinary lesson.
  const enrolled = await f.owner.mutation(measurement.enrollProspect, {
    studySessionId: ordinary.graph.studySessionId, entryPoint: 'today', familyId: begun.familyId,
  })
  expect(enrolled).toMatchObject({ status: 'admitted' })
  const delayedOpenAt = await f.t.run(async ctx => {
    const assignment = (await ctx.db.get(enrolled.assignmentId!))!
    if (assignment.status !== 'admitted') throw new Error('Expected admitted ordinary assignment')
    if (assignment.anchorAt === null) await ctx.db.patch(assignment._id, { anchorAt: now, anchorEventId: 'ordinary-anchor' })
    const anchored = (await ctx.db.get(assignment._id))!
    if (anchored.status !== 'admitted') throw new Error('Expected admitted ordinary assignment')
    await materializeLearnMeasurementAssignment(ctx, anchored, learnMeasurementProtocolSchema.parse(policy.protocol), now)
    const rows = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!)).take(4)
    const ordinaryCold = rows.find(row => row.purpose.kind === 'measurement_cold')!
    const ordinaryDelayed = rows.find(row => row.purpose.kind === 'measurement_delayed')!
    await ctx.db.patch(ordinaryCold._id, { phase: 'scored_pass', revision: ordinaryCold.revision + 1 })
    await ctx.db.patch(ordinary.graph.studySessionId, { status: 'completed', revision: 3 })
    await ctx.db.patch(f.graph.studySessionId, { scheduledStartAt: ordinaryDelayed.openAt - 60_000, scheduledEndAt: undefined })
    return ordinaryDelayed.openAt
  })

  // Open the pilot cold check 1 minute before the ordinary delayed Today check becomes due.
  vi.setSystemTime(delayedOpenAt - 60_000)
  const cold = await enrollTodayCold(f)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'today', openAt: cold.openAt, closeAt: cold.closeAt, effectiveAt: cold.openAt, discoveredAtOpening: true })

  // At delayedOpenAt, the ordinary Today check opens (displacing the pilot check on Today) and latches route loss.
  const drainDueWork = async () => {
    for (let cursor: string | null = null; ;) {
      const batch: { cursor: string | null } = await f.t.mutation(makeFunctionReference<'mutation', { userId: string, cursor?: string | null }, { cursor: string | null }>(
        'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId, cursor })
      if (!batch.cursor) break
      cursor = batch.cursor
    }
  }
  vi.setSystemTime(delayedOpenAt)
  await drainDueWork()
  const ordinaryDelayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId', q => q.eq('userId', userId)).take(16)))
    .find(row => !row.pilotScoped && row.purpose.kind === 'measurement_delayed')!
  expect(ordinaryDelayed.todayAdmission).toBe('open')
  expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryInterruptedAt).toBe(delayedOpenAt)

  // Close the competing ordinary Today check before the pilot cold check's closeAt.
  vi.setSystemTime(delayedOpenAt + 60_000)
  await expect(f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
    version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: ordinaryDelayed._id },
    expectedRevision: ordinaryDelayed.revision, reason: 'cancelled', idempotencyKey: 'cancel_competing_today_delayed_12345',
  })).resolves.toMatchObject({ status: 'terminal', reason: 'cancelled' })

  vi.setSystemTime(cold.closeAt)
  await drainDueWork()
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
}, 30_000)

test('Today expiry detects a full-capability rollback coverage gap without off-samples and treats delivery-read rollback and cancelled pilot session as evidence_unavailable', async () => {
  // 1) Full-capability rollback (all gates false, no off-sample written, cron resumes before closeAt with startedAt > openAt)
  {
    const f = await pilot()
    await f.reserve()
    await f.publish()
    const cold = await enrollTodayCold(f)
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})

    vi.setSystemTime(cold.openAt + 60_000)
    policy.enabled = false
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})

    vi.setSystemTime(cold.openAt + 240_000)
    policy.enabled = true
    await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})

    vi.setSystemTime(cold.closeAt)
    await materializePilotDueWork(f)
    expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  }

  // 2) getSessionContentDelivery refusal during response rollback commits the interruption latch
  {
    const f = await pilot()
    await f.reserve()
    await f.publish()
    const cold = await enrollTodayCold(f)

    vi.setSystemTime(cold.openAt + 60_000)
    policy.enabled = false
    await expect(f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: f.graph.studySessionId, idempotencyKey: 'today_rollback_content_delivery_12345',
    })).resolves.toMatchObject({ value: null })
    expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryInterruptedAt).toBe(cold.openAt + 60_000)

    policy.enabled = true
    vi.setSystemTime(cold.closeAt)
    await materializePilotDueWork(f)
    expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  }

  // 3) Pilot session cancelled before closeAt without learner cancellation settles as evidence_unavailable
  {
    const f = await pilot()
    await f.reserve()
    await f.publish()
    const cold = await enrollTodayCold(f)
    await f.t.run(ctx => ctx.db.patch(f.graph.studySessionId, { status: 'cancelled' }))

    vi.setSystemTime(cold.closeAt)
    await materializePilotDueWork(f)
    expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  }
}, 30_000)

test('Today delivers the lesson after accepting cancellation and settles the check at close', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const { assessmentOpportunityId } = await openTodayCold(f, f.graph.studySessionId, false)
  const cold = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  vi.setSystemTime(cold.openAt + 1)
  expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, { version: LEARN_V2_PUBLIC_API_VERSION,
    target: { assessmentOpportunityId }, expectedRevision: cold.revision, reason: 'cancelled', idempotencyKey: 'cancel_before_today_lesson' }))
    .toMatchObject({ status: 'terminal', reason: 'cancelled' })

  const lesson = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
    studySessionId: f.graph.studySessionId, idempotencyKey: 'deliver_lesson_after_cancellation',
  })
  expect(lesson).toMatchObject({ value: { blocks: expect.arrayContaining([expect.objectContaining({ kind: 'explanation' })]) } })
  expect(lesson.admission.status).toBe('ordinary')
  expect(await f.t.run(ctx => ctx.db.get(assessmentOpportunityId))).toMatchObject({ phase: 'test_open', pilotLearnerCancelledAt: cold.openAt + 1 })
  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(assessmentOpportunityId))).toMatchObject({ phase: 'abandoned', reasonCode: 'abandoned' })
})

test('Today delivers verified instruction without a Canvas exposure after native Canvas authority is revoked', async () => {
  const { f, prepared } = await preparePilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  vi.setSystemTime(cold.openAt + 1)
  await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })

  const studySessionId = f.graph.studySessionId
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'ready', sessionId: studySessionId })
  await expect(f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
    studySessionId, idempotencyKey: 'deliver_after_native_canvas_revocation',
  })).resolves.toMatchObject({ admission: { status: 'ordinary' },
    value: { blocks: expect.arrayContaining([expect.objectContaining({ kind: 'explanation' })]) } })
  const session = (await f.t.run(ctx => ctx.db.get(studySessionId)))!
  await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId, expectedSessionRevision: session.revision,
    expectedContentRevision: 1, idempotencyKey: 'start_after_native_canvas_revocation' })).resolves.toMatchObject({ status: 'in_progress' })
  const exposures = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', userId)).collect())
  expect(exposures.some(row => row.purpose === 'teaching')).toBe(false)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: cold.phase, revision: cold.revision })
  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ reasonCode: 'evidence_unavailable' })
})

test('Canvas serves a witnessed prompt before a scheduled loss of Canvas authority', async () => {
  const duration = 120_000
  const { f, prepared, request } = await preparePilotCanvas(undefined, 'canvas', duration)
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  const endsAt = cold.openAt + duration
  expect(endsAt).toBeLessThan(cold.closeAt)
  vi.setSystemTime(cold.openAt + 1)
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { ...request,
    idempotencyKey: 'attach_before_manifest_ends' })
  if (attached.kind !== 'attached') throw new Error('Expected an attached Canvas')
  await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .resolves.toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'test_open',
    pilotDeliveryWitness: { surface: 'canvas', effectiveAt: cold.openAt, openAt: cold.openAt, closeAt: cold.closeAt, discoveredAtOpening: true } })
  await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ checkPointers: {
    checks: expect.arrayContaining([expect.objectContaining({ reference: cold.delayedCheckId, state: 'ready' })]),
  } })
  vi.setSystemTime(endsAt)
  await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .resolves.toMatchObject({ responsePrompt: null })
  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ reasonCode: 'evidence_unavailable' })
})

test.each([
  ['shorten', 60_000, 'evidence_unavailable'],
  ['extend', 60_000, 'missing_cold'],
  ['extend', 120_000, 'missing_cold'],
  ['extend', 120_001, 'evidence_unavailable'],
  ['withdraw', 'before close', 'evidence_unavailable'],
  ['withdraw', 'close', 'missing_cold'],
] as const)('Canvas settles against manifest %s applied at %s', async (change, offset, reasonCode) => {
  const oldDuration = change === 'extend' ? 120_000 : undefined
  const { f, prepared, request } = await preparePilotCanvas(undefined, 'canvas', oldDuration)
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    ...request, idempotencyKey: 'attach_before_manifest_change',
  })
  if (attached.kind !== 'attached') throw new Error('Expected an attached Canvas')
  const readCanvas = () => f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
  await expect(readCanvas()).resolves.toMatchObject({ responsePrompt: expect.any(String) })

  vi.setSystemTime(typeof offset === 'number' ? cold.openAt + offset : cold.closeAt - Number(offset === 'before close'))
  const endsAt = change === 'extend' ? cold.closeAt + 60_000 : cold.openAt + 120_000
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, change === 'withdraw' ? { pilotApproved: false } : { endsAt: new Date(endsAt).toISOString() })
  expect(await f.t.mutation(internal.learnV2PilotSpaces.publishCanvasManifest, { learningVoidId: cold.learningVoidId })).toBeTruthy()
  if (change !== 'withdraw') {
    vi.setSystemTime(change === 'extend' ? cold.closeAt - 1 : endsAt)
    await expect(readCanvas()).resolves.toMatchObject({ responsePrompt: change === 'extend' ? expect.any(String) : null })
  }

  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ reasonCode })
})

test('an incomplete Canvas manifest history retries settlement and resolves as system loss at the deadline', async () => {
  const { f, attached } = await attachPilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).resolves.toMatchObject({ responsePrompt: expect.any(String) })
  await f.t.run(async ctx => {
    const event = (await ctx.db.query('learnPilotCanvasManifestEvents').withIndex('by_userId', q => q.eq('userId', userId)).first())!
    for (let i = 1; i <= 65; i++) await ctx.db.insert('learnPilotCanvasManifestEvents', { userId, learningVoidId: cold.learningVoidId,
      effectiveAt: cold.openAt + i, authority: event.authority })
  })
  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  const pending = await f.t.run(ctx => ctx.db.get(cold._id))
  expect(pending?.phase).toBe('test_open')
  expect(pending?.reasonCode).toBe(cold.reasonCode)
  vi.setSystemTime(cold.closeAt + 15 * 60_000)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ reasonCode: 'system_due_work_late' })
})

test('Canvas withholds a granted prompt if its playability witness is absent', async () => {
  const { f, attached } = await attachPilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  expect(cold.deliveryGrantId).toBeDefined()
  expect(cold.pilotDeliveryWitness).toBeDefined()
  await f.t.run(ctx => ctx.db.patch(cold._id, { pilotDeliveryWitness: undefined }))
  await expect(f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .resolves.toMatchObject({ status: 'blocked', responsePrompt: null })
})

test('scoped ordinary help has the same read cost before and after unrelated pilot provisioning', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary help folder' })
  const documentId = await t.run(ctx => ctx.db.insert('documents', { userId, folderId, filename: 'ordinary.txt', status: 'success', fileSize: 8 }))
  const references = [{ kind: 'folder', id: folderId }, { kind: 'document', id: documentId }] as const
  const measure = () => Promise.all(references.map(reference => owner.mutation(async ctx => {
    const result = await ctx.runMutation(api.learnV2Assistance.admitHelp, { version: 'learn-v2.help-admission.v1', kind: 'chat',
      idempotencyKey: 'scoped_help_before_after_pilot', scope: { references: [reference] } })
    const cost = await ctx.meta.getTransactionMetrics()
    return { result, ranges: cost.databaseQueries.used, rows: cost.documentsRead.used }
  })))
  const previous = await measure()
  expect(previous).toMatchObject(Array(2).fill({ result: { status: 'ordinary' }, ranges: 18, rows: 0 }))
  await pilot(false, 'ABC', false, { test: t })
  expect(await measure()).toEqual(previous)
})

test.each(['novelty loss', 'delivery denial', 'Canvas revocation', 'surface loss', 'retirement'] as const)(
  '%s releases the Today teaching lock while retaining the check', async state => {
    const canvas = state === 'Canvas revocation' || state === 'surface loss'
    const prepared = canvas ? await preparePilotCanvas(undefined, 'today') : null
    const f = prepared?.f ?? await pilot()
    if (!prepared) {
      await f.reserve()
      await f.publish()
    }
    const cold = prepared ? (await f.t.run(ctx => ctx.db.get(prepared.prepared.assessmentOpportunityId)))! : await enrollTodayCold(f)
    vi.setSystemTime(cold.openAt + 1)
    let studySessionId = f.graph.studySessionId
    if (state === 'novelty loss') {
      await f.t.run(async ctx => {
        const assignment = (await ctx.db.get(cold.assignmentId!))!
        if (assignment.status !== 'admitted') throw new Error('Expected an admitted assignment')
        await recordPilotCheckDenial(ctx, assignment, cold, 'stimulus_exposed')
      })
    } else if (state === 'delivery denial') {
      await f.t.run(ctx => recordPilotDeliveryDenial(ctx, cold))
    } else if (state === 'Canvas revocation') {
      await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    } else if (state === 'surface loss') {
      if (cold.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected a Canvas surface')
      await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: cold.contextPins.canvas.threadId })
    } else {
      const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'ordinary-at-retirement' })
      await publishDeliveryTeaching(ordinary)
      studySessionId = ordinary.graph.studySessionId
      await f.t.run(ctx => ctx.db.patch(ordinary.graph.catalogId, { measurementCapability: { enabled: false } }))
      await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
    }
    const lesson = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId, idempotencyKey: 'deliver_after_pilot_check_lost_actionability',
    })
    expect(lesson).toMatchObject({ admission: { status: 'ordinary' },
      value: { blocks: expect.arrayContaining([expect.objectContaining({ kind: 'explanation' })]) } })
    expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.phase).toBe(cold.phase)
  },
)

test('a session deep link records Canvas readiness before a grant', async () => {
  const { f, prepared } = await preparePilotCanvas(undefined, 'session_deep_link')
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  expect(cold.deliveryGrantId).toBeUndefined()
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'canvas', effectiveAt: cold.openAt, openAt: cold.openAt, closeAt: cold.closeAt, discoveredAtOpening: true })
})

test.each(['canvas', 'today'] as const)('%s attachment can witness a bound Canvas check at grant', async entryPoint => {
  const { f, prepared } = await preparePilotCanvas(undefined, entryPoint)
  const cold = await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId))
  if (cold?.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected a bound Canvas check')
  await f.t.run(ctx => ctx.db.patch(cold._id, { pilotDeliveryWitness: undefined }))
  vi.setSystemTime(cold.openAt + 1)
  const { studySessionId, sessionRevision } = cold.contextPins
  await expect(f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId,
    expectedSessionRevision: sessionRevision, idempotencyKey: 'witness_missing_canvas_grant_123456' }))
    .resolves.toMatchObject({ kind: 'attached' })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'test_open',
    pilotDeliveryWitness: { surface: 'canvas', effectiveAt: Date.now(), openAt: cold.openAt, closeAt: cold.closeAt } })
})

test.each(['canvas', 'today'] as const)('delayed readiness witnesses the Canvas surface for a %s assignment', async entryPoint => {
  const { f, prepared } = await preparePilotCanvas(undefined, entryPoint)
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  await materializePilotDueWork(f)
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  expect(delayed.phase).toBe('preparing')
  expect(delayed.pilotDeliveryWitness).toBeUndefined()
  vi.setSystemTime(delayed.openAt)
  await materializePilotDueWork(f)
  expect(await f.t.run(ctx => ctx.db.get(delayed._id))).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible',
    pilotDeliveryWitness: { surface: 'canvas', effectiveAt: delayed.openAt, openAt: delayed.openAt, closeAt: delayed.closeAt } })
  await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})).resolves.toMatchObject({ status: 'available',
    checks: [expect.objectContaining({ assessmentOpportunityId: delayed._id, horizonDays: 7 })] })
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).resolves.toMatchObject({ status: 'available',
    checks: expect.arrayContaining([expect.objectContaining({ reference: delayed.delayedCheckId, state: 'ready' })]) })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  await expect(f.owner.query(api.learnAdaptiveCanvas.listDueChecks, {})).resolves.toMatchObject({ status: 'available', checks: [] })
})

test('native pilot discovery reaches its check ahead of unrelated ordinary pointer rows', async () => {
  const { f, prepared } = await preparePilotCanvas()
  const pilotCheck = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  if (pilotCheck.contextPins.kind !== 'session' || !pilotCheck.contextPins.canvas) throw new Error('Expected a pilot Canvas binding')
  const canvas = pilotCheck.contextPins.canvas
  await f.t.run(async ctx => {
    const ordinary = await seedMeasurementStorage(ctx, userId)
    await ctx.db.delete(ordinary.rows.learnAssessmentCatalogs)
    const row = (await ctx.db.get(ordinary.rows.learnAssessmentOpportunities))!
    if (row.contextPins.kind !== 'session') throw new Error('Expected an ordinary session')
    const { _id, _creationTime, ...fields } = row
    const contextPins = { ...row.contextPins, canvas: { ...canvas, threadId: ordinary.threadId, activityId: ordinary.activityId } }
    for (let index = 0; index < 9; index++) await ctx.db.insert('learnAssessmentOpportunities', { ...fields,
      contextPins, delayedCheckId: `ordinary-inactive-canvas-${index}`, closeAt: pilotCheck.closeAt + index + 1 })
  })
  await expect(f.owner.query(api.learnV2Today.getCheckPointers, {})).resolves.toMatchObject({ status: 'available', isDone: true,
    checks: [expect.objectContaining({ reference: pilotCheck.delayedCheckId, state: 'ready' })] })
})

test.each([false, true])('day 7 opens its own Canvas after cold deletion, linked first check=%s', async linked => {
  const { f, attached } = await attachPilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  if (cold.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected a bound cold Canvas check')
  const accepted = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { threadId: attached.threadId, activityId: attached.activityId,
    studySessionId: cold.contextPins.studySessionId, expectedSessionRevision: cold.contextPins.sessionRevision,
    expectedRevision: cold.contextPins.canvas.threadRevision, idempotencyKey: 'answer_cold_before_canvas_deletion', response: 'There are 26 items.', confidence: 3 })
  if (accepted.kind !== 'accepted') throw new Error(JSON.stringify(accepted))
  const day7 = () => f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique())
  if (linked) {
    const claim = await f.t.run(async ctx => {
      const writer = await withPilotMembership(ctx, userId, cold.learningVoidId)
      const response = (await writer.db.get(accepted.submissionId))!
      const acceptedAt = Date.now()
      const basisAttemptId = await writer.db.insert('masteryAttempts', { userId, blueprintRevisionId: cold.blueprintRevisionId,
        objectiveId: cold.objectiveId, attemptedAt: acceptedAt, acceptedAt, attemptTimezone: 'UTC', attemptLocalDate: localDateAt(acceptedAt, 'UTC'),
        idempotencyKey: 'independent_before_canvas_deletion', kind: 'independent_application', serverScorePercent: 100,
        masteryStateBefore: 'unseen', masteryStateAfter: 'independent', masteryRecordRevision: 1,
        masteryTransitionVersion: 'learn-v2.mastery-transition.v1', masteryTransitionReason: 'unassisted_pass_independent',
        usedHint: false, usedReveal: false, assistanceSnapshot: response.assistanceSnapshot,
        validitySnapshot: { ...response.validitySnapshot, status: 'valid', measurementEligible: false, masteryEligible: true, exclusionReasons: [] },
        scoringBinding: cold.scoringBinding })
      return await freezeFirstIndependentClaimForOwner(writer, userId, { assignmentId: cold.assignmentId, basisAttemptId })
    })
    expect(claim).toMatchObject({ firstSlot: { kind: 'linked', firstCheckOpportunityId: (await day7())!._id } })
  }
  const { jobId } = await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: attached.threadId })
  for (let batch = 0; batch < 12 && await f.t.run(ctx => ctx.db.get(attached.threadId)); batch++)
    await f.t.mutation(internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId })
  expect(await f.t.run(ctx => ctx.db.get(attached.threadId))).toBeNull()
  await materializePilotDueWork(f)
  const pending = (await day7())!
  vi.setSystemTime(pending.openAt)
  if (!linked) {
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    await materializePilotDueWork(f)
    expect(await day7()).toMatchObject({ phase: 'preparing', operationalEligibility: 'blocked', reasonCode: 'canvas_not_admitted',
      contextPins: { kind: 'planned_measurement' } })
    vi.setSystemTime(pending.openAt + 1)
    vi.stubEnv('BUDDS_E2E_MODE', 'true')
    vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', 'fixture-token'.repeat(3))
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')
    await f.owner.mutation(api.learnAdaptiveAccess.setLocalE2eEntitlement, { enabled: true })
  }
  await materializePilotDueWork(f)
  const ready = (await day7())!
  expect(ready).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible', checkSequence: linked ? 1 : 0,
    pilotDeliveryWitness: { surface: 'canvas', effectiveAt: Date.now() } })
  if (ready.contextPins.kind !== 'session' || !ready.contextPins.canvas) throw new Error('Expected a new Canvas surface')
  expect(ready.contextPins.canvas.threadId).not.toBe(attached.threadId)
  await expect(f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, { studySessionId: ready.contextPins.studySessionId,
    expectedSessionRevision: ready.contextPins.sessionRevision, idempotencyKey: 'attach_day7_after_cold_deletion' }))
    .resolves.toMatchObject({ kind: 'attached', threadId: ready.contextPins.canvas.threadId })
})

test.each(['canvas', 'today'] as const)('tags %s cold and delayed content and withholds legacy members from the ZIP', async entryPoint => {
  const { f, prepared } = await preparePilotCanvas(undefined, entryPoint)
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  await materializePilotDueWork(f)
  const pending = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime(pending.openAt)
  await materializePilotDueWork(f)
  const delayed = (await f.t.run(ctx => ctx.db.get(pending._id)))!
  if (delayed.contextPins.kind !== 'session') throw new Error('Expected a delayed session')
  const checkContents = [prepared.sessionContentId, delayed.contextPins.sessionContentId]
  const ordinary = await f.t.run(async ctx => {
    const { studySessionId } = await seedMeasurementStorage(ctx, userId)
    return (await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
      q.eq('userId', userId).eq('studySessionId', studySessionId)).unique())!._id
  })
  const authorizationId = await authorizeExport(f.owner)
  const archive = (cursor: string | null) => f.owner.query(api.dataExport.getUserDataPage, {
    collection: 'sessionContent', authorizationId, paginationOpts: { cursor, numItems: 8 },
  })
  expect((await archive(null)).page).toMatchObject([{ _id: ordinary }])
  const earlier = await f.t.query(ctx => ctx.db.query('sessionContent').withIndex('by_userId', q => q.eq('userId', userId))
    .paginate({ cursor: null, numItems: 1 }))
  await f.t.run(async ctx => {
    for (const id of checkContents) {
      expect(await ctx.db.get(id)).toMatchObject({ pilotSpaceId: f.graph.learningVoidId })
      expect(await ctx.db.query('learnPilotContentIds').withIndex('by_rowId', q => q.eq('rowId', id)).unique()).toMatchObject({ userId })
      await ctx.db.patch(id, { pilotSpaceId: undefined })
    }
  })
  for (const cursor of [null, earlier.continueCursor]) {
    expect(await archive(cursor)).toMatchObject({ page: [{ _id: ordinary }], isDone: true })
  }
})

const canvasSettlementCases = (['canvas', 'today'] as const).flatMap(entryPoint =>
  (['playable', 'surface deleted', 'reattach denied', 'thread ended', 'Canvas entitlement revoked at opening',
    'cancel only', 'cancel then delete', 'cancel then delete without a readiness witness', 'no discoverable route'] as const).map(surface => ({
    deliveryPath: entryPoint === 'canvas' ? 'Canvas-native' : 'Today-bound', entryPoint, surface,
  })))

test.each(canvasSettlementCases)('$deliveryPath settles the cold check when $surface', async ({ entryPoint, surface }) => {
  const { f, prepared } = await preparePilotCanvas(undefined, entryPoint)
  const cold = await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId))
  if (cold?.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected a Canvas-bound check')
  const { studySessionId, sessionRevision, canvas: { threadId } } = cold.contextPins
  expect(cold).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible' })
  expect(cold.deliveryGrantId).toBeUndefined()
  vi.setSystemTime(surface === 'Canvas entitlement revoked at opening' ? cold.openAt : cold.openAt + 1)
  const unwitnessed = surface === 'cancel then delete without a readiness witness'
  if (surface === 'playable') await expect(f.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({
    checkPointers: { checks: expect.arrayContaining([expect.objectContaining({ reference: cold.delayedCheckId, state: 'ready' })]) },
  })
  if (unwitnessed) {
    await materializePilotDueWork(f)
    await f.t.run(ctx => ctx.db.patch(cold._id, { pilotDeliveryWitness: undefined }))
  }
  if (surface.startsWith('cancel')) {
    await expect(f.owner.mutation(api.learnV2Responses.terminalizeResponse, { version: LEARN_V2_PUBLIC_API_VERSION,
      target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision, idempotencyKey: 'cancel_prepared_canvas_123456',
      reason: 'cancelled' })).resolves.toMatchObject({ status: 'terminal', reason: 'cancelled' })
    vi.setSystemTime(Date.now() + 1)
  }
  if (surface === 'no discoverable route') {
    await f.t.run(async ctx => {
      await ctx.db.patch(studySessionId, { assessmentOpportunityId: undefined })
      await ctx.db.patch(cold._id, { pilotDeliveryWitness: undefined })
      await recordPilotDeliveryWitness(ctx, { ...cold, pilotDeliveryWitness: undefined })
    })
    expect((await f.t.run(ctx => ctx.db.get(cold._id)))?.pilotDeliveryWitness).toBeUndefined()
    expect((await f.owner.query(api.learnV2Today.getCheckPointers, {})).checks).toEqual([])
  } else if (surface === 'Canvas entitlement revoked at opening') {
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    vi.setSystemTime(cold.openAt + 1_000)
    vi.stubEnv('BUDDS_E2E_MODE', 'true')
    vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', 'fixture-token'.repeat(3))
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')
    await f.owner.mutation(api.learnAdaptiveAccess.setLocalE2eEntitlement, { enabled: true })
  } else if (surface === 'thread ended') {
    await f.t.run(async ctx => (await withPilotMembership(ctx, userId, f.graph.learningVoidId)).db.patch(threadId,
      { lifecycle: 'ended', lifecycleChangedAt: Date.now() }))
  } else if (surface !== 'playable' && surface !== 'cancel only') {
    const { jobId } = await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId })
    if (surface === 'reattach denied') {
      expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
        studySessionId, expectedSessionRevision: sessionRevision, idempotencyKey: 'cannot_reattach_assigned_check',
      })).toMatchObject({ kind: 'not_admitted' })
      expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ pilotDeliveryDeniedAt: Date.now() })
      await f.t.run(ctx => ctx.db.patch(threadId, { deletionStartedAt: undefined }))
    } else {
      for (let batch = 0; batch < 12 && await f.t.run(ctx => ctx.db.get(threadId)); batch++)
        await f.t.mutation(internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId })
      expect(await f.t.run(ctx => ctx.db.get(threadId))).toBeNull()
    }
  }
  vi.setSystemTime(cold.closeAt)
  await materializePilotDueWork(f)
  const disposition = surface === 'playable' ? 'missing_cold' : surface === 'cancel only' ? 'abandoned' : 'evidence_unavailable'
  const settled = await f.t.run(ctx => ctx.db.get(cold._id))
  expect(settled).toMatchObject({ phase: disposition === 'evidence_unavailable' ? 'cancelled' : 'abandoned', reasonCode: disposition })
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  if (unwitnessed) {
    expect(settled?.pilotSurfaceLostAt).toBe(cold.openAt + 2)
    expect(delayed.pilotSurfaceLostAt).toBeUndefined()
  }
  if (disposition !== 'evidence_unavailable') await openReportCheckAtStart(f, delayed)
  vi.setSystemTime(delayed.closeAt)
  await materializePilotDueWork(f)
  await expectCheckClosureReport(f, cold.assignmentId!, disposition, disposition, null)
  expect(cold.pilotDeliveryWitness).toEqual({ surface: 'canvas', effectiveAt: cold.openAt, openAt: cold.openAt, closeAt: cold.closeAt, discoveredAtOpening: true })
})

const deliveryBoundaries = (['thread deletion', 'entitlement revocation', 'thread revision', 'activity blocked', 'delivery denial', 'learner cancellation', 'proof withdrawal'] as const)
  .flatMap(event => [-1, 0, 1].map(offset => ({ event, offset })))

test.each(deliveryBoundaries)('Canvas expiry uses the effective time of $event at close plus $offset ms', async ({ event, offset }) => {
  const { f, attached } = await attachPilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  if (cold.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected a bound Canvas check')
  const canvas = cold.contextPins.canvas
  vi.setSystemTime(cold.closeAt + offset)
  let withdrawnProof: Id<'learnSeparationProofs'> | undefined
  if (event === 'thread deletion') {
    const { jobId } = await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: attached.threadId })
    for (let batch = 0; batch < 12 && await f.t.run(ctx => ctx.db.get(attached.threadId)); batch++)
      await f.t.mutation(internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId })
    expect(await f.t.run(ctx => ctx.db.get(attached.threadId))).toBeNull()
  } else if (event === 'entitlement revocation') {
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
  } else if (event === 'proof withdrawal') {
    withdrawnProof = await withdrawPilotPair(f)
  } else if (event === 'learner cancellation') {
    await expect(f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision,
      idempotencyKey: 'pilot_boundary_cancellation', reason: 'cancelled',
    })).resolves.toMatchObject({ status: 'terminal' })
  } else {
    await f.t.run(async ctx => {
      const writer = await withPilotMembership(ctx, userId, f.graph.learningVoidId)
      if (event === 'thread revision') await writer.db.patch(canvas.threadId, { revision: canvas.threadRevision + 1 })
      else if (event === 'activity blocked') await writer.db.patch(canvas.activityId, { status: 'blocked' })
      else await recordPilotDeliveryDenial(writer, cold)
    })
  }
  vi.setSystemTime(cold.closeAt + 2)
  await f.t.mutation(makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  const expected = offset >= 0 ? { phase: 'abandoned', reasonCode: 'missing_cold' }
    : event === 'learner cancellation' ? { phase: 'abandoned', reasonCode: 'abandoned' } : { phase: 'cancelled', reasonCode: 'evidence_unavailable' }
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject(expected)
  if (withdrawnProof) {
    await f.t.mutation(internal.learnV2PilotSpaces.closeWithdrawnChecks, { proofId: withdrawnProof })
    expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject(expected)
    const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
    vi.setSystemTime(delayed.closeAt)
    await f.t.mutation(makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
    const report = await checkReportDispositions(f, cold.assignmentId!)
    expect(report.episode).toMatchObject({ coldClosureReason: expected.reasonCode })
  }
}, 30_000)

test.each([
  { order: 'cancel only', reason: 'abandoned', phase: 'abandoned' },
  { order: 'cancel then revoke', reason: 'evidence_unavailable', phase: 'cancelled' },
  { order: 'revoke then cancel', reason: 'evidence_unavailable', phase: 'cancelled' },
] as const)('Canvas waits for the window to close after $order', async ({ order, reason, phase }) => {
  const { f, attached } = await attachPilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  if (cold.contextPins.kind !== 'session') throw new Error('Expected a bound Canvas check')
  const { studySessionId, sessionRevision } = cold.contextPins
  const snapshot = () => f.t.run(async ctx => ({
    session: await ctx.db.get(studySessionId),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', cold._id)).take(16),
  }))
  const before = await snapshot()
  const request = { version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision,
    idempotencyKey: 'canvas_learner_cancellation_123456', reason: 'cancelled' as const }
  const cancel = () => f.owner.mutation(api.learnV2Responses.terminalizeResponse, request)
  const revokeAndRestore = async () => {
    await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    vi.setSystemTime(Date.now() + 1)
    vi.stubEnv('BUDDS_E2E_MODE', 'true')
    vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', 'fixture-token'.repeat(3))
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')
    await f.owner.mutation(api.learnAdaptiveAccess.setLocalE2eEntitlement, { enabled: true })
  }
  vi.setSystemTime(cold.openAt + 1)
  if (order === 'revoke then cancel') await revokeAndRestore()
  const receipt = await cancel()
  expect(receipt).toMatchObject({ status: 'terminal', reason: 'cancelled' })
  expect(await cancel()).toEqual(receipt)
  expect(await snapshot()).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'test_open', pilotLearnerCancelledAt: Date.now() })
  expect(await f.owner.query(api.learnV2Responses.getResponseState, { version: LEARN_V2_PUBLIC_API_VERSION, target: request.target }))
    .toMatchObject({ state: 'terminal' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })).toMatchObject({ responsePrompt: null })
  const thread = (await f.t.run(ctx => ctx.db.get(attached.threadId)))!
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    threadId: attached.threadId, activityId: attached.activityId, studySessionId, expectedRevision: thread.revision,
    expectedSessionRevision: sessionRevision, response: '26 items', confidence: 3, idempotencyKey: 'answer_cancelled_canvas_123456',
  })).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
  if (order === 'cancel then revoke') {
    vi.setSystemTime(Date.now() + 1)
    await revokeAndRestore()
  }
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  vi.setSystemTime(cold.closeAt - 1)
  await materialize()
  expect(await snapshot()).toEqual(before)
  vi.setSystemTime(cold.closeAt)
  await materialize()
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase, reasonCode: reason })
  const closed = await snapshot()
  expect(closed.session).toMatchObject({ status: 'cancelled', auditReasonCode: reason })
  expect(closed.session).not.toHaveProperty('missedAt')
  expect(closed.facts).toHaveLength(before.facts.length + 1)
  expect(closed.facts.at(-1)?.fact).toMatchObject({ status: phase, reasonCode: reason })
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  if (reason === 'abandoned') await openReportCheckAtStart(f, delayed)
  vi.setSystemTime(delayed.closeAt)
  await materialize()
  await expectCheckClosureReport(f, cold.assignmentId!, reason, reason, null)
})

test.each([
  ['cancel before readiness', 0, 'cancel before readiness', 'abandoned', 'abandoned'],
  ['cancel at readiness', 1, 'cancel', 'abandoned', 'abandoned'],
  ['cancel after readiness', 1, 'cancel after readiness', 'abandoned', 'abandoned'],
  ['cancel before readiness then lose access', 0, 'cancel before readiness then revoke', 'evidence_unavailable', 'evidence_unavailable'],
  ['ready just before close then cancel', -2, 'cancel', 'abandoned', 'abandoned'],
  ['ready late then cancel then lose access', 1, 'cancel then revoke', 'evidence_unavailable', 'evidence_unavailable'],
  ['ready late then lose access then cancel', 1, 'revoke then cancel', 'evidence_unavailable', 'evidence_unavailable'],
  ['ready at opening then no action', 0, 'none', 'missed_window', 'abandoned'],
  ['ready one millisecond late then no action', 1, 'none', 'evidence_unavailable', 'evidence_unavailable'],
  ['ready for one full minute then no action', -60_000, 'none', 'evidence_unavailable', 'evidence_unavailable'],
  ['ready for less than a minute then no action', -59_999, 'none', 'evidence_unavailable', 'evidence_unavailable'],
  ['still preparing at close with no action', null, 'none', 'evidence_unavailable', 'evidence_unavailable'],
] as const)('delayed settlement after $0', { timeout: 20_000 }, async (_case, offset, action, reason, disposition) => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { assessmentOpportunityId } = await openTodayCold(f)
  await seedIndependentBasis(f, assessmentOpportunityId)
  const cold = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  await materialize()
  const day7 = async () => (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  const { openAt, closeAt } = await day7()
  const cancelBeforeReadiness = action === 'cancel before readiness' || action === 'cancel before readiness then revoke'
  vi.setSystemTime(offset === null ? closeAt : (offset >= 0 ? openAt : closeAt) + offset)
  if (!cancelBeforeReadiness && offset !== null) await materialize()
  const check = await day7()
  if (cancelBeforeReadiness || offset === null) {
    expect(check.phase).toBe('preparing')
    expect(check.pilotDeliveryWitness).toBeUndefined()
  } else expect(check).toMatchObject({ phase: 'ready', pilotDeliveryWitness: { effectiveAt: Date.now() } })
  const setAccess = (enabled: boolean) => f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled })
  const revokeAndRestore = async () => {
    vi.setSystemTime(Date.now() + 1)
    await setAccess(false)
    vi.setSystemTime(Date.now() + 1)
    await setAccess(true)
  }
  if (action === 'revoke then cancel') await revokeAndRestore()
  if (action === 'cancel after readiness') vi.setSystemTime(Date.now() + 1)
  if (action !== 'none') {
    await expect(f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: check._id }, expectedRevision: check.revision,
      idempotencyKey: 'delayed_late_readiness_cancel', reason: 'cancelled',
    })).resolves.toMatchObject({ status: 'terminal', reason: 'cancelled' })
    expect(await day7()).toMatchObject({ phase: check.phase, pilotLearnerCancelledAt: Date.now() })
  }
  if (action === 'cancel then revoke' || action === 'cancel before readiness then revoke') await revokeAndRestore()
  if (cancelBeforeReadiness) {
    vi.setSystemTime(Date.now() + 1)
    await materialize()
    const cancelled = await day7()
    expect(cancelled.phase).toBe('preparing')
    expect(cancelled.pilotDeliveryWitness).toBeUndefined()
  }
  vi.setSystemTime(closeAt)
  await materialize()
  expect(await day7()).toMatchObject({ phase: reason === 'evidence_unavailable' ? 'cancelled' : 'abandoned', reasonCode: reason })
  await expectCheckClosureReport(f, cold.assignmentId!, reason, disposition, disposition)
})

test.each([
  ['delayed', 'missing delivery content'],
  ['first check', 'missing delivery content'],
  ['delayed', 'delivery content removed at close'],
  ['first check', 'delivery content removed at close'],
  ['delayed', 'entitlement revoked at opening'],
  ['first check', 'entitlement revoked at opening'],
  ['delayed', 'entitlement revoked after the window'],
] as const)('a %s settles from delivery evidence with %s', async (kind, loss) => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { assessmentOpportunityId } = await openTodayCold(f)
  if (kind === 'first check') await seedIndependentBasis(f, assessmentOpportunityId)
  const cold = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  await materialize()
  const day7 = async () => (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime((await day7()).openAt)
  await materialize()
  const ready = await day7()
  expect(ready).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible' })
  if (ready.contextPins.kind !== 'session') throw new Error('Expected a bound delayed check')
  const { sessionContentId } = ready.contextPins
  if (loss === 'entitlement revoked after the window') {
    vi.setSystemTime(ready.closeAt)
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  } else if (loss === 'entitlement revoked at opening') {
    const setAccess = (enabled: boolean) => f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled })
    await setAccess(false)
    await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: ready._id, expectedRevision: ready.revision,
      idempotencyKey: 'revoked_at_delayed_opening',
    })).rejects.toThrow('Learn access denied')
    vi.setSystemTime(ready.openAt + 1_000)
    await setAccess(true)
  } else {
    vi.setSystemTime(loss === 'delivery content removed at close' ? ready.closeAt : ready.openAt + 1)
    await f.t.run(async ctx => (await withPilotMembership(ctx, userId, f.graph.learningVoidId)).db.delete(sessionContentId))
  }
  vi.setSystemTime(ready.closeAt)
  await materialize()
  if (loss === 'entitlement revoked after the window' || loss === 'delivery content removed at close') {
    expect(await day7()).toMatchObject({ phase: 'abandoned', reasonCode: 'missed_window' })
    return
  }
  expect(await day7()).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
  await expectCheckClosureReport(f, cold.assignmentId!, 'evidence_unavailable', 'evidence_unavailable', kind === 'first check' ? 'evidence_unavailable' : null)
})

async function withdrawPilotPair(f: Pilot) {
  const proofs = await f.proofs()
  const proof = proofs.find(row => row.check.itemId === proofs.at(-1)!.check.itemId)!
  await f.t.mutation(internal.learnV2PilotSpaces.withdrawProof, { proofId: proof._id })
  return proof._id
}

test.each([-1, 0, 1])('delayed settlement and first-check reporting use proof withdrawal at close plus %i ms', async offset => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { assessmentOpportunityId } = await openTodayCold(f)
  await seedIndependentBasis(f, assessmentOpportunityId)
  const cold = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>(
    'learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  await materialize()
  const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime(day7.openAt)
  await materialize()
  const ready = (await f.t.run(ctx => ctx.db.get(day7._id)))!
  expect(ready).toMatchObject({ phase: 'ready', pilotDeliveryWitness: { effectiveAt: day7.openAt } })
  vi.setSystemTime(day7.closeAt + offset)
  const proofId = await withdrawPilotPair(f)
  vi.setSystemTime(day7.closeAt + 2)
  await f.t.mutation(internal.learnV2PilotSpaces.closeWithdrawnChecks, { proofId })
  if (offset === 0) {
    await expect(f.owner.mutation(api.learnV2Responses.terminalizeResponse, {
      version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: day7._id }, expectedRevision: ready.revision,
      idempotencyKey: 'terminalize_after_boundary_withdrawal', reason: 'cancelled',
    })).resolves.toMatchObject({ status: 'terminal', reason: 'abandoned' })
  }
  await materialize()
  const reason = offset < 0 ? 'evidence_unavailable' : 'missed_window'
  const disposition = offset < 0 ? 'evidence_unavailable' : 'abandoned'
  expect(await f.t.run(ctx => ctx.db.get(day7._id))).toMatchObject({ phase: offset < 0 ? 'cancelled' : 'abandoned', reasonCode: reason })
  await expectCheckClosureReport(f, cold.assignmentId!, reason, disposition, disposition)
}, 30_000)

test('Canvas refuses a grant after withdrawal from a prepared lesson', async () => {
  const { f, prepared } = await preparePilotCanvas()
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  if (cold.contextPins.kind !== 'session' || !cold.contextPins.canvas) throw new Error('Expected prepared Canvas check')
  await withdrawPilotPair(f)
  const { studySessionId, sessionRevision, canvas } = cold.contextPins
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId, expectedSessionRevision: sessionRevision, idempotencyKey: 'withdrawn_canvas_grant_123456',
  })).toMatchObject({ kind: 'not_admitted', reasonCode: 'evidence_unavailable' })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: canvas.threadId }))
    .toMatchObject({ status: 'blocked', responsePrompt: null })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
})

test('Canvas and Today leave enrollment retryable when lesson proof discovery is incomplete', async () => {
  const f = await pilot(true, 'ABCD')
  policy.pointers = true
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
  })
  await f.reserve()
  await f.publish()
  const surplus = await f.t.run(async ctx => {
    const { _id, _creationTime, ...sample } = (await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_usageClass', q =>
      q.eq('userId', userId).eq('pilotSpaceId', f.graph.learningVoidId).eq('usageClass', 'measurement_reserved')).first())!
    return await ctx.db.insert('learnAssessmentCases', { ...sample, caseKey: 'surplus-proof-case' })
  })
  const request = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2 }
  const prepareCanvas = () => f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { ...request,
    idempotencyKey: 'pilot_proof_budget_canvas_prepare' })
  const startToday = () => f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    ...request, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'pilot_proof_budget_today_start',
  })
  expect(await prepareCanvas()).toMatchObject({ kind: 'not_admitted', reasonCode: 'verification_incomplete' })
  expect(await startToday()).toMatchObject({ status: 'assessment', assessment: { kind: 'blocked', reasonCode: 'verification_incomplete' }, deliveryGrant: null })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'blocked', reason: 'verification_incomplete' })
  await f.t.run(async ctx => {
    expect(await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId)).first()).toBeNull()
    expect(await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()).toBeNull()
    expect(await ctx.db.get(f.graph.studySessionId)).toMatchObject({ status: 'ready', revision: 2 })
    await ctx.db.delete(surplus)
  })
  expect(await startToday()).toMatchObject({ status: 'assessment', assessment: { kind: 'check' } })
})

test('Today pointer continuations omit the pilot check record and skip retiring candidates', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-today-cursor-secret')
  const { f, prepared } = await preparePilotCanvas()
  policy.pointers = true
  const check = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  expect(check.pilotScoped).toBe(true)
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...fields } = check
    for (let i = 0; i < 7; i++) await ctx.db.insert('learnAssessmentOpportunities', { ...fields, delayedCheckId: `z-${i}` })
    await ctx.db.insert('learnAssessmentOpportunities', { ...fields, delayedCheckId: 'a-final' })
  })
  const first = await f.owner.query(api.learnV2Today.getCheckPointers, {})
  expect(first).toMatchObject({ status: 'available', isDone: false, checks: [expect.objectContaining({ reference: check.delayedCheckId })] })
  const cursor = first.continueCursor!
  const contents = JSON.parse((await openOwnerCursor('today-checks-v3', userId, cursor))!)
  expect(contents.position).toEqual({ closeAt: check.closeAt, delayedCheckId: check.delayedCheckId, learningVoidId: check.learningVoidId })
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor })).toMatchObject({ isDone: true, checks: [] })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, { cursor })).toMatchObject({ status: 'restart_required', reasonCode: 'cursor_scope_retired', checks: [] })
  expect(await f.owner.query(api.learnV2Today.getCheckPointers, {})).toMatchObject({ isDone: true, continueCursor: null, checks: [] })
})

test('ordinary thread history and resume use indexed partitions ahead of large pilot rows', async () => {
  const { f, prepared } = await preparePilotCanvas()
  const pilotThread = await f.t.run(async ctx => {
    const check = await ctx.db.get(prepared.assessmentOpportunityId)
    if (check?.contextPins.kind !== 'session' || !check.contextPins.canvas) throw new Error('Expected pilot Canvas pins')
    const thread = (await ctx.db.get(check.contextPins.canvas.threadId))!
    expect(thread.pilotScoped).toBe(true)
    expect(await ctx.db.get(thread.currentActivityId!)).toMatchObject({ pilotScoped: true })
    const { _id, _creationTime, ...fields } = thread
    return fields
  })
  const ordinary = await f.t.run(async ctx => {
    const ids = []
    for (let i = 0; i < 9; i++) ids.push(await ctx.db.insert('learningThreads', {
      userId, originalNeed: `Ordinary thread ${i}`, outcome: `Ordinary thread ${i}`, outcomeProvenance: 'explicit', authorityKind: 'standalone',
      intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, evidenceState: 'none', lifecycle: 'ready',
      revision: 1, createdAt: now - 100, updatedAt: now - 10 + i,
    }))
    return ids.reverse()
  })
  const legacy = await f.t.run(ctx => ctx.db.query('learningThreads').withIndex('by_userId_and_updatedAt', q =>
    q.eq('userId', userId)).order('desc').paginate({ cursor: null, numItems: 8 }))
  for (let page = 0; page < 5; page++) await f.t.run(async ctx => {
    for (let i = 0; i < 5; i++) await ctx.db.insert('learningThreads', {
      ...pilotThread, originalNeed: 'x'.repeat(800 * 1024), updatedAt: now + page * 5 + i, currentActivityId: undefined,
    })
  })
  const first = await f.owner.query(api.learnAdaptive.listThreadHistory, { cursor: null })
  expect(first.page.map(thread => thread.threadId)).toEqual(ordinary.slice(0, 8))
  const second = await f.owner.query(api.learnAdaptive.listThreadHistory, { cursor: first.continueCursor })
  expect(second.page.map(thread => thread.threadId)).toEqual(ordinary.slice(8))
  expect((await f.owner.query(api.learnAdaptive.listResumeCandidates, {})).map(thread => thread.threadId)).toEqual(ordinary)
  const boundary = legacy.page.at(-1)!
  await f.t.run(ctx => ctx.db.delete(boundary._id))
  const resumed = await f.owner.query(api.learnAdaptive.listThreadHistory, { cursor: legacy.continueCursor })
  expect(resumed.page.map(thread => thread.threadId)).toEqual(ordinary.slice(ordinary.indexOf(boundary._id) + 1))
})

test('Canvas withholds a granted prompt and rejects an answer after proof withdrawal', async () => {
  const { f, attached } = await attachPilotCanvas()
  const cold = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first())
  if (cold?.contextPins.kind !== 'session') throw new Error('Expected Canvas-bound check')
  await f.t.run(async ctx => {
    const marker = (await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).unique())!
    const receipts = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_threadId', q =>
      q.eq('userId', userId).eq('threadId', attached.threadId)).take(4)
    expect(receipts.map(row => row.commandName)).toEqual(['prepareCanvasSession', 'prepareCanvasSession', 'attachReadySession'])
    for (const row of receipts) expect(await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q =>
      q.eq('markerId', marker._id).eq('rowId', row._id)).unique()).toMatchObject({ table: 'learnActivityCommandReceipts', deleted: false })
  })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .toMatchObject({ status: 'started', responsePrompt: expect.any(String) })
  await withdrawPilotPair(f)
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId }))
    .toMatchObject({ status: 'blocked', responsePrompt: null })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    threadId: attached.threadId, activityId: attached.activityId, studySessionId: cold.contextPins.studySessionId,
    expectedRevision: 1, expectedSessionRevision: cold.contextPins.sessionRevision, response: '26 items', confidence: 3,
    idempotencyKey: 'withdrawn_canvas_answer_123456',
  })).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
})

test.each([false, true])('Today withdraws a check after enrollment (granted=%s)', async granted => {
  const f = await pilot(false, 'ABCD')
  await f.reserve()
  await f.publish()
  const enrolled = await f.owner.mutation(measurement.enrollProspect, {
    studySessionId: f.graph.studySessionId, familyId: f.begun.familyId, entryPoint: 'today',
  })
  expect(enrolled).toMatchObject({ status: 'admitted' })
  const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
  const ref = { version: 'learn-v2.public-api.v1' as const, assessmentOpportunityId: cold._id }
  const grant = { ...ref, idempotencyKey: 'withdrawn_today_grant_123456', expectedRevision: cold.revision }
  if (granted) {
    expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, grant)).toMatchObject({ status: 'granted' })
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, ref)).toMatchObject({ status: 'delivered' })
  }
  await withdrawPilotPair(f)
  expect(await f.owner.query(api.learnV2Assessments.getAssessment, ref)).toMatchObject({
    status: 'unavailable', reasonCodes: ['evidence_unavailable'],
  })
  if (granted) {
    expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'withdrawn_today_answer_123456',
      response: { target: { assessmentOpportunityId: cold._id }, expectedRevision: cold.revision + 1,
        payload: { kind: 'numeric', value: 26, unit: 'items' } },
    } })).toMatchObject({ kind: 'rejected', reasonCode: 'evidence_unavailable' })
  } else {
    expect(await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, grant))
      .toMatchObject({ status: 'unavailable', reasonCodes: ['evidence_unavailable'] })
  }
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'empty', nextScheduledAt: null })
  await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    entryPoint: 'today', idempotencyKey: 'withdrawn_today_start_123456',
  })).rejects.toThrow('Study session is not ready')
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'cancelled', reasonCode: 'evidence_unavailable' })
})

test.each(['due work first', 'withdrawal worker first'])('a granted cold check closes through expiry with %s and no learner action', async order => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const reference = await openTodayCold(f, f.graph.studySessionId, false)
  const cold = (await f.t.run(ctx => ctx.db.get(reference.assessmentOpportunityId)))!
  const proofId = await withdrawPilotPair(f)
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  vi.setSystemTime(cold.closeAt + 1)
  if (order === 'withdrawal worker first') await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  await materialize()
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  await materialize()
  const closed = await f.t.run(ctx => ctx.db.get(cold._id))
  expect(closed).toMatchObject({ phase: 'cancelled', operationalEligibility: 'blocked', reasonCode: 'evidence_unavailable' })
  await f.t.mutation(internal.learnV2PilotSpaces.withdrawProof, { proofId })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toEqual(closed)
  const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
    q.eq('userId', userId).eq('fact.assessmentOpportunityId', cold._id)).collect())
  expect(facts.map(row => row.fact)).not.toEqual(expect.arrayContaining([expect.objectContaining({ status: 'abandoned' })]))
  expect(facts.at(-1)?.fact).toMatchObject({ status: 'cancelled', reasonCode: 'evidence_unavailable' })
})

test('withdrawal withholds the sealed prompt while the saved answer remains available', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const { assessmentOpportunityId } = await openTodayCold(f)
  const ref = { assessmentOpportunityId }
  const getAssessment = () => f.owner.query(api.learnV2Assessments.getAssessment, { version: LEARN_V2_PUBLIC_API_VERSION, ...ref })
  const getReceipt = () => f.owner.query(api.learnV2Responses.getResponseState, { version: LEARN_V2_PUBLIC_API_VERSION, target: ref })
  const before = await getReceipt()
  expect(before).toMatchObject({ status: 'available', state: 'accepted', work: { body: { bodyAvailability: 'available',
    payload: { kind: 'numeric', value: 26, unit: 'items' } } } })
  expect(await getAssessment()).toMatchObject({ status: 'delivered', prompt: expect.any(String) })
  await withdrawPilotPair(f)
  for (const drained of [false, true]) {
    if (drained) await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await getAssessment()).toMatchObject({ status: 'unavailable', reasonCodes: ['evidence_unavailable'] })
    expect(await getReceipt()).toMatchObject({ status: 'available', state: 'accepted', work: before.status === 'available' ? before.work : null })
  }
  expect(await f.t.run(ctx => ctx.db.get(assessmentOpportunityId))).toMatchObject({ phase: 'invalid', reasonCode: 'evidence_unavailable', submissionId: expect.any(String) })
})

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

function equalGroupsScoreReply(awarded: boolean) {
  return new Response(JSON.stringify({
    id: 'equal-groups-score-execution', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: 'accuracy', awarded }], misconceptionTags: [],
    }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
    openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] },
  }))
}

async function setupPilotCanvasReconciliation(options: { teachFirst: boolean, mode: 'unpublished' | 'published_feedback' }) {
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  const { f, attached } = await attachPilotCanvas(undefined, { teachFirst: options.teachFirst, legacyBaseline: true })
  const thread = { threadId: attached.threadId, activityId: attached.activityId }
  const cold = await f.t.run(async ctx => (await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(4))
    .find(row => row.purpose.kind === 'measurement_cold'))
  if (cold?.contextPins.kind !== 'session') throw new Error('Expected Canvas-bound cold check')
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, { ...thread, studySessionId: cold.contextPins.studySessionId,
    expectedRevision: 1, expectedSessionRevision: 3, response: '26 items', confidence: 3, idempotencyKey: 'equal_groups_recon_seal_123456' })
  if (sealed.kind !== 'accepted') throw new Error(JSON.stringify(sealed))
  const reference = { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: cold._id }
  let sourceRef: string | null = null
  let priorHintKey: string | null = null
  let openedPractice: { responseSlotId: Id<'learnResponseSlots'>, revision: number, prompt: string }
  if (options.mode === 'unpublished') {
    const opened = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
    if (opened.status !== 'available' || !opened.practice) throw new Error(JSON.stringify(opened))
    openedPractice = opened.practice
    const score = { ...thread, submissionId: sealed.submissionId, idempotencyKey: 'equal_groups_recon_lost_123456' }
    expect(await f.owner.action(api.learnAdaptive.submitResponse, score)).toMatchObject({ kind: 'blocked', code: 'reconciliation_required', retryable: false })
    expect(fetch).toHaveBeenCalledTimes(1)
  } else {
    vi.stubGlobal('fetch', vi.fn(async () => equalGroupsScoreReply(false)))
    const score = { ...thread, submissionId: sealed.submissionId, idempotencyKey: 'equal_groups_recon_scored_123456' }
    expect(await f.owner.action(api.learnAdaptive.submitResponse, score)).toMatchObject({ kind: 'accepted', status: 'completed' })
    const opened = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
    if (opened.status !== 'available' || !opened.feedback || !opened.lesson || !opened.practice) throw new Error(JSON.stringify(opened))
    openedPractice = opened.practice
    sourceRef = opened.feedback.citations[0]!.sourceRef
    expect(await f.owner.query(api.learnV2PostSealTeaching.getPostSealCitationSource, { postSealReference: reference, sourceRef }))
      .toMatchObject({ status: 'available' })
    priorHintKey = 'equal_groups_recon_prior_hint_123456'
    expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, {
      ...reference, target: { responseSlotId: openedPractice.responseSlotId }, expectedRevision: openedPractice.revision,
      kind: 'hint', idempotencyKey: priorHintKey,
    })).toMatchObject({ status: 'authorized', content: { kind: 'hint' } })
    await f.t.run(ctx => ctx.db.patch(cold._id, { phase: 'reconciliation_required', authoritativeAttemptId: undefined }))
  }
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  return { f, thread, cold, sealed, reference, openedPractice, sourceRef, priorHintKey }
}

test.each([
  { teachFirst: false, mode: 'unpublished' as const },
  { teachFirst: true, mode: 'unpublished' as const },
  { teachFirst: false, mode: 'published_feedback' as const },
  { teachFirst: true, mode: 'published_feedback' as const },
])('production adapters preserve practice and planned Canvas lesson start during $mode reconciliation (teachFirst=$teachFirst)', async ({ teachFirst, mode }) => {
  const { f, thread, cold, reference, openedPractice, sourceRef, priorHintKey } = await setupPilotCanvasReconciliation({ teachFirst, mode })
  const read = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: thread.threadId })
  const delivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
    threadId: thread.threadId, idempotencyKey: 'equal_groups_recon_canvas_delivery_123456',
  })
  expect(read?.checkReceipt).toMatchObject({ state: 'result_unconfirmed', postSealReference: reference })
  expect(read?.assessment).toBeUndefined()
  expect(delivery.value?.checkReceipt).toEqual(read?.checkReceipt)
  expect(delivery.value?.assessment).toBeUndefined()

  const teaching = await f.owner.query(api.learnV2Assessments.getPostSealTeaching, reference)
  expect(teaching).toMatchObject({
    status: 'available', feedback: null, lesson: null,
    availability: { feedback: 'scoring_pending', practice: { status: 'available' },
      help: { hint: { status: 'unavailable', reasonCode: 'unavailable' }, worked_example: { status: 'available' } } },
    practice: openedPractice,
  })
  if (sourceRef) {
    expect(await f.owner.query(api.learnV2PostSealTeaching.getPostSealCitationSource, { postSealReference: reference, sourceRef }))
      .toEqual({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'unavailable' })
  }
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, {
    ...reference, target: { responseSlotId: openedPractice.responseSlotId }, expectedRevision: openedPractice.revision,
    kind: 'hint', idempotencyKey: priorHintKey ?? 'equal_groups_recon_hint_denied_123456',
  })).toEqual({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'denied', reasonCode: 'unavailable' })
  expect(await f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, {
    ...reference, target: { responseSlotId: openedPractice.responseSlotId }, expectedRevision: openedPractice.revision,
    kind: 'worked_example', idempotencyKey: 'equal_groups_recon_worked_example_123456',
  })).toMatchObject({ status: 'authorized', content: { kind: 'worked_example' } })

  const startRequest = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'equal_groups_recon_canvas_start_123456' }
  const started = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
  expect(started).toMatchObject({ kind: 'attached', replayed: false })
  if (started.kind !== 'attached') throw new Error(JSON.stringify(started))
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest))
    .toEqual({ ...started, replayed: true })
  const applicationCanvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: started.threadId })
  expect(applicationCanvas).toMatchObject({ status: 'started', responsePrompt: f.candidate.blocks[6]!.content })
  const applicationDelivery = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
    threadId: started.threadId, idempotencyKey: 'equal_groups_recon_app_delivery_123456',
  })
  expect(applicationDelivery.value).toMatchObject({ status: 'started', responsePrompt: f.candidate.blocks[6]!.content })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'reconciliation_required' })
}, 30_000)

test('stamped pending teaching source entering reconciliation preserves practice and Canvas start while rejecting stray source links', async () => {
  const { f, cold, sealed, reference } = await setupPilotCanvasReconciliation({ teachFirst: false, mode: 'published_feedback' })
  // Convert the stored teaching source back to a stamped pending row (simulating stampPostSealTeachingAttempt before publish).
  const { sourceId, savedLink } = await f.t.run(async ctx => {
    const source = (await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', userId).eq('submissionId', sealed.submissionId)).unique())!
    const links = await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_target_teachingSourceId', q =>
      q.eq('userId', userId).eq('target.teachingSourceId', source._id)).take(64)
    const { _id: _linkId, _creationTime: _linkTime, ...savedLink } = links[0]!
    for (const link of links) await ctx.db.delete(link._id)
    await ctx.db.patch(source._id, { sourceDependencyCount: 0, content: { status: 'pending' } })
    const practiceBindings = await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', userId).eq('submissionId', sealed.submissionId)).take(2)
    for (const binding of practiceBindings) {
      const practiceLinks = await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_target_practiceBindingId', q =>
        q.eq('userId', userId).eq('target.practiceBindingId', binding._id)).take(64)
      for (const link of practiceLinks) await ctx.db.delete(link._id)
      const helpReceipts = await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId_and_responseSlotId_and_assistanceSequence', q =>
        q.eq('userId', userId).eq('responseSlotId', binding.responseSlotId)).take(16)
      for (const receipt of helpReceipts) {
        const helpLinks = await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_target_helpReceiptId', q =>
          q.eq('userId', userId).eq('target.helpReceiptId', receipt._id)).take(64)
        for (const link of helpLinks) await ctx.db.delete(link._id)
        await ctx.db.delete(receipt._id)
      }
      await ctx.db.delete(binding.responseSlotId)
      await ctx.db.delete(binding._id)
    }
    return { sourceId: source._id, savedLink }
  })
  const storedSource = (await f.t.run(ctx => ctx.db.get(sourceId)))!
  expect(storedSource.attemptId).toBeTruthy()
  expect(storedSource.content).toEqual({ status: 'pending' })

  // A stray source link attached to the stale pending row must fail closed on read, practice open, and Canvas start.
  const strayLinkId = await f.t.run(async ctx => {
    const writer = await withPilotMembership(ctx, userId, cold.learningVoidId)
    return await writer.db.insert('learnPostSealSourceLinks', savedLink)
  })
  const startRequest = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'equal_groups_stamped_pending_start_123456' }
  expect(await f.owner.query(api.learnV2Assessments.getPostSealTeaching, reference))
    .toMatchObject({ status: 'unavailable', reasonCode: 'disclosure_unknown' })
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference))
    .toMatchObject({ status: 'unavailable', reasonCode: 'disclosure_unknown' })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest))
    .toMatchObject({ kind: 'not_admitted', reasonCode: 'disclosure_unknown', observations: 'no_observations' })
  await f.t.run(ctx => ctx.db.delete(strayLinkId))

  expect(await f.owner.query(api.learnV2Assessments.getPostSealTeaching, reference)).toMatchObject({
    status: 'available', feedback: null, lesson: null, practice: null,
    availability: { feedback: 'scoring_pending', practice: { status: 'not_opened' } },
  })
  const opened = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)
  expect(opened).toMatchObject({
    status: 'available', feedback: null, lesson: null,
    availability: { feedback: 'scoring_pending', practice: { status: 'available' } },
    practice: { prompt: expect.any(String) },
  })
  const started = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
  expect(started).toMatchObject({ kind: 'attached', replayed: false })
  expect(await f.t.run(ctx => ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
    q.eq('userId', userId).eq('submissionId', sealed.submissionId)).take(4))).toHaveLength(1)
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest))
    .toEqual({ ...started, replayed: true })
}, 30_000)

test.each(['lineage_purge', 'proof_withdrawal'] as const)('Canvas lesson start, replay and delivery fail closed after %s during reconciliation', async failure => {
  for (const timing of ['before_start', 'after_start'] as const) {
    const { f } = await setupPilotCanvasReconciliation({ teachFirst: false, mode: 'published_feedback' })
    const startRequest = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
      expectedContentRevision: 1, idempotencyKey: `equal_groups_fail_closed_${failure}_${timing}_123456` }
    let started: { kind: 'attached', threadId: Id<'learningThreads'>, activityId: string, replayed: boolean } | null = null
    if (timing === 'after_start') {
      const result = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
      if (result.kind !== 'attached') throw new Error(JSON.stringify(result))
      started = result
    }
    if (failure === 'lineage_purge') {
      await f.t.run(async ctx => {
        const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId)).take(16)
        const applicationBlock = blocks.find(block => block.kind === 'independent_application')!
        const lineages = await ctx.db.query('learnArtifactLineages').withIndex('by_artifact_kind_and_artifact_id_and_nextId', q =>
          q.eq('artifact.kind', 'session_block').eq('artifact.id', applicationBlock._id).eq('nextId', undefined)).take(2)
        await ctx.db.delete(lineages[0]!._id)
      })
    } else {
      const proofId = (await f.proofs())[0]!._id
      await f.t.mutation(internal.learnV2PilotSpaces.withdrawProof, { proofId })
    }
    const denied = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
    expect(denied).toMatchObject({ kind: 'not_admitted', observations: 'no_observations' })
    if (started) {
      const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: started.threadId })
      expect(canvas).toMatchObject({ status: 'blocked', responsePrompt: null })
      const delivered = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
        threadId: started.threadId, idempotencyKey: `equal_groups_denied_delivery_${failure}_123456`,
      })
      expect(delivered.value).toMatchObject({ status: 'blocked', responsePrompt: null })
      const submit = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
        threadId: started.threadId, activityId: started.activityId, studySessionId: f.graph.studySessionId,
        expectedRevision: 1, expectedSessionRevision: 3, response: '77 items', confidence: 3,
        idempotencyKey: `equal_groups_denied_submit_${failure}_123456`,
      })
      expect(submit).toMatchObject({ kind: 'rejected' })
    }
  }
}, 30_000)

test.each([
  'deleted_grant', 'revoked_grant', 'closed_cancelled', 'closed_abandoned', 'revoked_check',
  'invalidated_cold_response', 'deleted_cold_response', 'open_delayed_check',
] as const)(
  'startCanvasSession replay and delivery reject %s', async mutationKind => {
    const { f, cold, sealed } = await setupPilotCanvasReconciliation({ teachFirst: false, mode: 'published_feedback' })
    const startRequest = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
      expectedContentRevision: 1, idempotencyKey: `equal_groups_replay_guard_${mutationKind}_123456` }
    const started = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
    if (started.kind !== 'attached') throw new Error(JSON.stringify(started))

    if (mutationKind === 'open_delayed_check') {
      await materializePilotDueWork(f)
      const day7 = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', cold.assignmentId).eq('horizonDays', 7)).unique()))!
      vi.setSystemTime(day7.openAt + 1)
      await materializePilotDueWork(f)
    } else {
      await f.t.run(async ctx => {
        if (mutationKind === 'deleted_grant') await ctx.db.delete(cold.deliveryGrantId!)
        if (mutationKind === 'revoked_grant') await ctx.db.patch(cold.deliveryGrantId!, { status: 'unknown' })
        if (mutationKind === 'closed_cancelled') await ctx.db.patch(cold._id, { phase: 'cancelled' })
        if (mutationKind === 'closed_abandoned') await ctx.db.patch(cold._id, { phase: 'abandoned' })
        if (mutationKind === 'revoked_check') await ctx.db.patch(cold._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() })
        if (mutationKind === 'invalidated_cold_response') await ctx.db.patch(sealed.submissionId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() })
        if (mutationKind === 'deleted_cold_response') await ctx.db.delete(sealed.submissionId)
      })
    }

    const replay = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
    expect(replay).toMatchObject({ kind: 'not_admitted', observations: 'no_observations' })
    const canvas = await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: started.threadId })
    expect(canvas).toMatchObject({ status: 'blocked', responsePrompt: null })
    const delivered = await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
      threadId: started.threadId, idempotencyKey: `equal_groups_replay_delivery_${mutationKind}_123456`,
    })
    expect(delivered.value).toMatchObject({ status: 'blocked', responsePrompt: null })
    const submit = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      threadId: started.threadId, activityId: started.activityId, studySessionId: f.graph.studySessionId,
      expectedRevision: 1, expectedSessionRevision: 3, response: '77 items', confidence: 3,
      idempotencyKey: `equal_groups_replay_submit_${mutationKind}_123456`,
    })
    expect(submit).toMatchObject({ kind: 'rejected' })
  }, 30_000,
)

test('Equal Groups case reuse across quiz and second pilot lesson preserves reconciliation continuity with production adapters', async () => {
  const { f, cold } = await setupPilotCanvasReconciliation({ teachFirst: false, mode: 'published_feedback' })
  // Publish an ordinary quiz with the same Equal Groups application question so case reuse across scopes is also exercised.
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Reconciliation case reuse' })
  const { title, ...question } = renderEqualGroupsQuiz()
  await f.owner.mutation(api.quizzes.createWithQuestions, { folderId, title, questions: [question] })
  // Publish a second planned lesson on the active pilot plan that reuses the Equal Groups instructional cases.
  const secondSessionId = await f.t.run(async ctx => {
    const writer = await withPilotMembership(ctx, userId, f.graph.learningVoidId)
    const origin = (await writer.db.get(f.graph.studySessionId))!
    return await writer.db.insert('studySessions', {
      userId, studyPlanRevisionId: origin.studyPlanRevisionId, primaryObjectiveId: origin.primaryObjectiveId,
      placementId: 'second-equal-groups-lesson', status: 'planned', revision: 1,
      scheduledStartAt: origin.scheduledStartAt + 86_400_000, scheduledEndAt: origin.scheduledStartAt + 86_400_000 + 30 * 60_000,
      timezone: origin.timezone, placementKind: 'learning', schedulingPriority: 'new_learning',
      schedulerVersion: origin.schedulerVersion,
    })
  })
  expect(await f.publish(undefined, secondSessionId)).toBeTruthy()
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  expect(await f.proofs()).toHaveLength(60)

  const startRequest = { studySessionId: f.graph.studySessionId, expectedSessionRevision: 2,
    expectedContentRevision: 1, idempotencyKey: 'equal_groups_recon_case_reuse_start_123456' }
  const started = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest)
  expect(started).toMatchObject({ kind: 'attached', replayed: false })
  if (started.kind !== 'attached') throw new Error(JSON.stringify(started))
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startRequest))
    .toEqual({ ...started, replayed: true })
  expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: started.threadId }))
    .toMatchObject({ status: 'started', responsePrompt: f.candidate.blocks[6]!.content })
  expect(await f.t.run(ctx => ctx.db.get(cold._id))).toMatchObject({ phase: 'reconciliation_required' })
}, 30_000)

test('non-pilot reconciliation fails closed under production comparison adapters', async () => {
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  const definition = { configurationId: 'nonpilot.synthetic.v1', configurationVersion: 'nonpilot.synthetic.v1',
    kind: 'measurement_rubric' as const, requestedModel: 'synthetic/model', endpoint: null,
    identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model',
      family: 'synthetic', snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
  const saved = await sealLearnScorerConfiguration(definition)
  const baseline = { ...definition, configurationId: 'nonpilot.baseline.v1', kind: 'legacy_baseline' as const }
  const legacy = await sealLearnScorerConfiguration(baseline)
  const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1',
    configurations: [{ definition, expectedDigest: saved.binding.configurationDigest }, { definition: baseline, expectedDigest: legacy.binding.configurationDigest }],
    legacyAllowlist: [baseline.configurationId], prospectiveConfigurationId: null })
  policy.scorer = { registry, saved }
  policy.protocol = learnMeasurementProtocolSchema.parse({ ...syntheticDeliveryProtocol(now, true), scoringBinding: saved.binding })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
  for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true,
    startsAt: new Date(now - 86_400_000).toISOString(), endsAt: new Date(now + 40 * 86_400_000).toISOString(),
    cohort: { ...manifest.cohort, subjectHashes: [await measurementDigest(['adaptive-v2-pilot-cohort.v1', userId])] },
    modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...manifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...manifest.rollback, ownerSubjectHash: await measurementDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', userId]) } })

  const f = await prepareMeasurementFamilyFixture(saved.binding, { identity, adapters: true, rubric: true })
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
  })
  const { args } = await f.begin()
  const staged = await f.t.mutation(commands.generateFamilyCandidates, args)
  if (!('revision' in staged)) throw new Error(JSON.stringify(staged))
  const validated = await f.t.mutation(commands.validateFamily, { ...args, expectedRevision: staged.revision })
  if (validated.status !== 'validated') throw new Error(JSON.stringify(validated))
  expect(await f.t.mutation(commands.publishFamily, { ...args, expectedRevision: validated.revision })).toMatchObject({ status: 'published' })
  await publishDeliveryTeaching(f)
  const prepared = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'nonpilot_recon_prepare_123456',
  })
  if (prepared.kind !== 'prepared') throw new Error(JSON.stringify(prepared))
  const attached = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'nonpilot_recon_attach_123456',
  })
  if (attached.kind !== 'attached') throw new Error(JSON.stringify(attached))
  const cold = (await f.t.run(ctx => ctx.db.get(prepared.assessmentOpportunityId)))!
  if (cold.contextPins.kind !== 'session') throw new Error('Expected session check')
  const sealed = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
    threadId: attached.threadId, activityId: attached.activityId, studySessionId: cold.contextPins.studySessionId,
    expectedRevision: 1, expectedSessionRevision: 3, response: 'Unsupported subject answer.', confidence: 3,
    idempotencyKey: 'nonpilot_recon_seal_123456',
  })
  if (sealed.kind !== 'accepted') throw new Error(JSON.stringify(sealed))
  expect(await f.owner.action(api.learnAdaptive.submitResponse, {
    threadId: attached.threadId, activityId: attached.activityId, submissionId: sealed.submissionId,
    idempotencyKey: 'nonpilot_recon_lost_123456',
  })).toMatchObject({ kind: 'blocked', code: 'reconciliation_required', retryable: false })

  // Restore both comparison adapters to production fail-closed behavior.
  vi.restoreAllMocks()
  expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
  expect(vi.isMockFunction(instructionalReservationSemanticAdapter.compare)).toBe(false)
  const reference = { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: cold._id }
  expect(await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, reference)).toMatchObject({
    status: 'available', practice: null, availability: { practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' } },
  })
  expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, {
    studySessionId: f.graph.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
    idempotencyKey: 'nonpilot_recon_start_denied_123456',
  })).toMatchObject({ kind: 'not_admitted', reasonCode: 'disclosure_unknown', observations: 'no_observations' })
}, 30_000)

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

test('pilot validation remains retryable when the comparison exhausts its read budget', async () => {
  const f = await pilot(false, 'ABCD')
  const staged = await f.stage()
  const items = await f.t.run(async ctx => {
    const items = await ctx.db.query('learnMeasurementItems').withIndex('by_userId', q => q.eq('userId', userId)).take(4)
    expect(items).toHaveLength(4)
    for (const item of items) await ctx.db.patch(item._id, { inputDigest: 'x'.repeat(800 * 1024) })
    return items
  })
  expect(await f.t.mutation(commands.validateFamily, staged)).toEqual({ status: 'verification_incomplete', reasonCode: 'verification_incomplete' })
  const job = await f.t.run(ctx => ctx.db.get(f.begun.jobId))
  expect(job).toMatchObject({ status: 'running', checkpoint: 'family_validation_pending', leaseToken: staged.leaseToken, revision: staged.expectedRevision })
  expect(await f.proofs()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementValidations').take(1))).toEqual([])
  await f.t.run(async ctx => {
    for (const item of items) await ctx.db.patch(item._id, { inputDigest: item.inputDigest })
  })
  expect(await f.t.mutation(commands.validateFamily, staged)).toMatchObject({ status: 'validated' })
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
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'today-other-lesson', adapters: false })
  await f.reserve()
  const contentId = await f.publish()
  await openTodayCold(f)
  const args = { studySessionId: f.graph.studySessionId }
  const delivery = { ...args, idempotencyKey: 'pilot_lesson_delivery_123456' }
  const today = () => f.owner.query(api.learnV2Today.getToday, {})
  expect(await today()).toMatchObject({ status: 'ready', sessionId: f.graph.studySessionId })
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
  expect(await today()).toMatchObject({ status: 'pending', sessionId: ordinary.graph.studySessionId })
  expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, args)).toMatchObject({ blocks: [] })
  expect(await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, delivery)).toMatchObject({ value: { blocks: [] } })
  expect(fetch).not.toHaveBeenCalled()
})

test('the registered pilot journey preserves scoped IDs through retirement and clears them on account deletion', async () => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'test-only-lesson-delivery-signing')
  const f = await pilot(false, 'ABCD')
  const user = () => f.t.run(ctx => ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())
  const ownerId = (await user())!._id
  await f.t.run(ctx => ctx.db.patch(ownerId, { hasPilotContentIds: undefined }))
  await f.reserve()
  expect(await user()).toMatchObject({ hasPilotContentIds: true })
  await f.publish()
  const cold = await openTodayCold(f)
  const score = async (assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, idempotencyKey: string) => {
    const row = (await f.t.run(ctx => ctx.db.get(assessmentOpportunityId)))!
    expect(await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: LEARN_V2_PUBLIC_API_VERSION, submissionId: row.submissionId!, idempotencyKey,
    })).toMatchObject({ status: 'scored' })
    return row
  }
  const { assignmentId } = await score(cold.assessmentOpportunityId, 'pilot_journey_cold_score')
  expect(await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
    studySessionId: f.graph.studySessionId, idempotencyKey: 'pilot_journey_teach_fixture',
  })).toMatchObject({ value: { blocks: expect.arrayContaining([expect.objectContaining({ kind: 'explanation' })]) } })
  const practice = await f.owner.mutation(api.learnV2PostSealTeaching.openPractice, cold)
  if (practice.status !== 'available' || !practice.practice) throw new Error('Expected a post-seal practice slot')
  const { responseSlotId, revision: expectedRevision } = practice.practice
  expect(await f.t.run(ctx => ctx.db.get(responseSlotId))).toMatchObject({ pilotScoped: true })
  const practiceResponse = { version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKey: 'pilot_journey_post_seal_answer', response: { target: { responseSlotId }, expectedRevision,
      payload: { kind: 'text' as const, text: 'Multiply the group count by the size of each group.' } } }
  await expect(f.owner.mutation(api.learnV2Responses.acceptResponse, { ...practiceResponse, idempotencyKey: 'pilot_journey_stale_practice_answer',
    response: { ...practiceResponse.response, expectedRevision: expectedRevision + 1 } })).resolves.toMatchObject({ kind: 'rejected', reasonCode: 'stale_revision' })
  const response = await f.owner.mutation(api.learnV2Responses.acceptResponse, practiceResponse)
  if (response.kind !== 'accepted') throw new Error(response.reasonCode)
  expect(await f.t.run(ctx => ctx.db.get(response.submissionId))).toMatchObject({ responseSlotId, pilotScoped: true })
  const materialize = () => f.t.mutation(makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  const delayed = () => f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', assignmentId).eq('horizonDays', 7)).unique())
  await materialize()
  vi.setSystemTime((await delayed())!.openAt + 1)
  await materialize()
  const check = await delayed()
  if (check?.contextPins.kind !== 'session') throw new Error('Expected a bound delayed check')
  const opened = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: check.contextPins.studySessionId, expectedSessionRevision: check.contextPins.sessionRevision,
    expectedContentRevision: check.contextPins.contentRevision, entryPoint: 'today', idempotencyKey: 'pilot_journey_delayed_start',
  })
  if (opened.status !== 'assessment' || opened.deliveryGrant?.status !== 'granted') throw new Error('Expected delayed delivery')
  expect(await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
    version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'pilot_journey_delayed_answer',
    response: { target: { assessmentOpportunityId: check._id }, expectedRevision: opened.deliveryGrant.revision, payload: { kind: 'numeric', value: 26, unit: 'items' } },
  } })).toMatchObject({ kind: 'accepted' })
  const scored = await score(check._id, 'pilot_journey_delayed_score')
  await f.t.mutation(internal.learnV2Retention.purgeResponseCopies, { userId, submissionId: scored.submissionId! })
  const revokeAt = Date.now()
  const setAccess = (enabled: boolean) => f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled })
  await setAccess(false)
  vi.setSystemTime(revokeAt + 1)
  await setAccess(true)
  const accessLosses = () => f.t.run(ctx => ctx.db.query('learnPilotAccessLosses').withIndex('by_userId', q => q.eq('userId', userId)).take(2))
  expect(await accessLosses()).toMatchObject([{ entitlement: 'learn_v2', revokedAt: revokeAt, restoredAt: revokeAt + 1 }])

  const marker = (await f.t.run(ctx => ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).unique()))!
  expect(await user()).toMatchObject({ pilotLearningVoidId: f.graph.learningVoidId })
  expect(marker.provisionedOnly).toBeUndefined()
  const expectedTables = ['folders', 'learningVoids', 'learnBlueprints', 'learnBlueprintRevisions', 'learnObjectives', 'studyPlans', 'studyPlanRevisions',
    'studySessions', 'learnSourceIdentities', 'learnSourceSnapshots', 'learnSourceExcerpts', 'learnObjectiveSources', 'sessionContent', 'sessionContentClaims',
    'sessionContentBlocks', 'learnClaimSupports', 'learnJobs', 'learnSeparationProofs', 'learnArtifactLineages', 'learnMeasurementAssignments', 'learnAssessmentOpportunities',
    'learnAssessmentExposures', 'learnScoringExecutions', 'learnResponses', 'learnResponseBodies', 'learnResponseEvidenceLinks', 'learnResponseCommandReceipts', 'learnResponseIntegrityEvents',
    'learnPostSealTeachingSources', 'learnPostSealPracticeBindings', 'learnMeasurementReportFacts', 'learnMeasurementDueWork', 'learnPilotAccessLosses', 'masteryAttempts']
  const { counts, registeredIds } = await f.t.run(async ctx => {
    const db: GenericDatabaseReader<GenericDataModel> = ctx.db
    const counts: Record<string, number> = {}
    const missing: string[] = []
    const registeredIds = await ctx.db.query('learnPilotContentIds').withIndex('by_userId', q => q.eq('userId', userId)).take(513)
    expect(registeredIds.length).toBeLessThan(513)
    const origins = new Set(registeredIds.map(row => row.rowId))
    expect(origins.size).toBe(registeredIds.length)
    for (const [table, policy] of Object.entries(retirementTablePolicy)) {
      if (policy.kind !== 'owner') continue
      const rows = await db.query(table).withIndex(policy.index, q => q.eq('userId', userId)).take(257)
      expect(rows.length, table).toBeLessThan(257)
      for (const row of rows) {
        if (table === 'learnMeasurementDueWork' && (row.kind === 'owner' || row.kind === 'today_authority' && !row.learningVoidId)) continue
        const member = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q =>
          q.eq('markerId', marker._id).eq('rowId', String(row._id))).unique()
        if (member?.table !== table || member.deleted || !origins.has(String(row._id))) missing.push(table)
        const indexes = schema.tables[table as keyof typeof schema.tables][' indexes']()
        if (indexes.some(index => index.fields.includes('pilotScoped')) || table === 'learnResponses') expect(row.pilotScoped, table).toBe(true)
        if (table === 'folders' || table === 'sessionContent') expect(row.pilotSpaceId, table).toBe(f.graph.learningVoidId)
        counts[table] = (counts[table] ?? 0) + 1
      }
    }
    expect(missing).toEqual([])
    return { counts, registeredIds }
  })
  expect(Object.keys(counts)).toEqual(expect.arrayContaining(expectedTables))
  expect(counts.learnAssessmentOpportunities).toBe(3)
  expect(counts.learnScoringExecutions).toBe(2)
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await f.t.run(ctx => ctx.db.get(marker._id))).toBeNull()
  expect((await user())?.pilotLearningVoidId).toBeUndefined()
  expect(await f.t.run(ctx => ctx.db.get(check._id))).toBeNull()
  expect(await accessLosses()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => q.eq('markerId', marker._id)).first())).toBeNull()
  const registry = () => f.t.run(ctx => ctx.db.query('learnPilotContentIds').withIndex('by_userId', q => q.eq('userId', userId)).take(513))
  expect(await registry()).toEqual(registeredIds)
  await f.owner.mutation(internal.accountDeletion.deleteCurrentUser, {})
  for (let batch = 0; batch < 300 && await user(); batch++)
    await f.t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
  expect(await user()).toBeNull()
  expect(await registry()).toEqual([])
}, 30_000)

test('retirement leaves dispatched delayed work and its opportunity facts unchanged', async () => {
  const f = await pilot(false, 'ABCD')
  await f.reserve()
  await f.publish()
  const cold = await openTodayCold(f)
  const enrolled = (await f.t.run(ctx => ctx.db.get(cold.assessmentOpportunityId)))!
  expect(await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
    version: LEARN_V2_PUBLIC_API_VERSION, submissionId: enrolled.submissionId!, idempotencyKey: 'pilot_delay_retirement_score',
  })).toMatchObject({ status: 'scored' })
  await f.t.mutation(makeFunctionReference<'mutation', { userId: string }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  const delayed = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId).eq('horizonDays', 7)).unique()))!
  vi.setSystemTime(delayed.openAt + 1)
  const cron = learnDueCron()
  await f.t.mutation(cron.reference, cron.args)
  const work = (await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', userId).eq('key', `${delayed._id}:open`)).unique()))!
  expect(work).toMatchObject({ pilotScoped: true, inFlight: true, generation: 1, scheduledFunctionId: expect.any(String) })
  const scheduled = () => f.t.run(ctx => ctx.db.system.get(work.scheduledFunctionId!))
  expect(await scheduled()).toMatchObject({ name: 'learnV2MeasurementDueWork:processDelayedCheckWork', state: { kind: 'pending' } })

  vi.setSystemTime(delayed.closeAt + 1)
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  const state = () => f.t.run(async ctx => ({ work: await ctx.db.get(work._id), opportunity: await ctx.db.get(delayed._id),
    facts: await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', delayed._id)).take(8) }))
  const before = await state()
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:applyDelayedCheckWork'), { userId, workId: work._id, generation: work.generation })
  expect(await state()).toEqual(before)
  await vi.advanceTimersByTimeAsync(0)
  await f.t.finishInProgressScheduledFunctions()
  expect(await scheduled()).toMatchObject({ state: { kind: 'success' } })
  expect(await state()).toEqual(before)

  await f.t.run(async ctx => {
    await ctx.db.patch(work._id, { learningVoidId: undefined })
    await ctx.db.delete(delayed._id)
    await ctx.db.delete(enrolled.assignmentId!)
  })
  const orphaned = await state()
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:applyDelayedCheckWork'), { userId, workId: work._id, generation: work.generation })
  expect(await state()).toEqual(orphaned)

  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await state()).toEqual({ work: null, opportunity: null, facts: [] })
})

test('a page of retiring delayed work does not block dispatch for another learner', async () => {
  const f = await pilot()
  const ordinaryWorkId = await f.t.run(async ctx => {
    const fields = { storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, updatedAt: now,
      state: 'scheduled', attempts: 0, generation: 0 } as const
    const writer = await withPilotMembership(ctx, userId, f.graph.learningVoidId)
    for (let i = 0; i < 17; i++) await writer.db.insert('learnMeasurementDueWork', { ...fields, userId,
      learningVoidId: f.graph.learningVoidId, kind: 'assignment', key: `held-assignment-${i}`, dueAt: now - 1, nextAttemptAt: now - 1 })
    return await ctx.db.insert('learnMeasurementDueWork', { ...fields, userId: 'ordinary-due-learner',
      kind: 'owner', key: 'owner', dueAt: now, nextAttemptAt: now })
  })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  const cron = learnDueCron()
  expect(await f.t.mutation(cron.reference, cron.args)).toMatchObject({ visited: 16, scheduledLearners: 0, continued: true })
  const next = (await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').take(16)))
    .find(row => row.name === 'learnV2MeasurementDueWork:continueDelayedCheckSweep')!
  expect(await f.t.mutation(makeFunctionReference<'mutation'>(next.name), next.args[0])).toMatchObject({ visited: 2, scheduledLearners: 1 })
  expect(await f.t.run(ctx => ctx.db.get(ordinaryWorkId))).toMatchObject({ inFlight: true, generation: 1 })
  const held = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_learningVoidId', q =>
    q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(18))
  expect(held).toHaveLength(17)
  expect(held.every(row => row.generation === 0 && row.scheduledFunctionId === undefined)).toBe(true)
})

test('post-seal teaching, citation, practice and help recheck an unused form', { timeout: 25_000 }, async () => {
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
    await ctx.db.patch(courseId, { status: 'ready', folderId: space.folderId, pilotScoped: true })
    await ctx.db.patch(f.graph.studyPlanRevisionId, { inputSnapshot: 'PRIVATE-PILOT-PLAN' })
    const section = { courseId, userId, title: 'PRIVATE-PILOT-COURSE', knowledgeType: 'factual' as const, masteryLevel: 'new' as const, contentBlocks: [] }
    const first = await ctx.db.insert('courseSections', { ...section, order: 0, status: 'locked' })
    const cached = await ctx.db.insert('courseSections', { ...section, order: 1, status: 'completed', offlineAvailable: true,
      contentBlocks: [{ type: 'text', order: 0, content: 'PRIVATE-PILOT-CACHE' }] })
    await ctx.db.insert('reviewItems', { userId, courseId, sectionId: cached, pilotScoped: true, prompt: 'PRIVATE-PILOT-REVIEW', answer: 'Private answer',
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

test('owner export pages preserve ordinary data and read costs with a published pilot lesson and an open check', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await owner.mutation(api.folders.createFolder, { name: 'Ordinary export folder' })
  const read = async (tables: readonly PersonalExportCollection[]) => {
    const authorizationId = await authorizeExport(owner)
    const paginationOpts = { cursor: null, numItems: 8 }
    const pages = await Promise.all(tables.map(collection => collection === 'learnResponseCommandReceipts'
      ? owner.mutation(async ctx => {
          const result = await ctx.runMutation(api.dataExport.getResponseReceiptPage, { authorizationId, paginationOpts })
          const cost = await ctx.meta.getTransactionMetrics()
          return { collection, result, ranges: cost.databaseQueries.used, rows: cost.documentsRead.used }
        })
      : owner.query(async ctx => {
          const result = await ctx.runQuery(api.dataExport.getUserDataPage, { collection, authorizationId, paginationOpts })
          const cost = await ctx.meta.getTransactionMetrics()
          return { collection, result, ranges: cost.databaseQueries.used, rows: cost.documentsRead.used }
        })))
    return new Map(pages.map(page => [page.collection, page]))
  }
  const phaseGCollections = new Set<string>([
    ...Object.keys(PHASE_G_EXPORT_FLAGS),
    ...Object.keys(PHASE_G_FOLDERLESS_EXPORT_FLAGS),
  ])
  const m2DailyLoopCollections = new Set<string>(Object.keys(M2_DAILY_LOOP_EXPORT_FLAGS))
  const m4MultimodalCollections = new Set<string>(Object.keys(M4_MULTIMODAL_EXPORT_FLAGS))
  const m4PhaseFCollections = new Set<string>(Object.keys(M4_PHASE_F_EXPORT_FLAGS))
  const m5CapstoneCollections = new Set<string>(Object.keys(M5_CAPSTONE_EXPORT_FLAGS))
  const m5CreatorTrackCollections = new Set<string>(Object.keys(M5_CREATOR_TRACK_EXPORT_FLAGS))
  const activeExportCollections = PERSONAL_EXPORT_COLLECTIONS.filter(collection => !phaseGCollections.has(collection) && !m2DailyLoopCollections.has(collection) && !m4MultimodalCollections.has(collection) && !m4PhaseFCollections.has(collection) && !m5CapstoneCollections.has(collection) && !m5CreatorTrackCollections.has(collection))
  const baseline = await read(activeExportCollections)
  const pinned = devGolden.ordinaryArchivePages
  const todayCollections = new Set(['learnMeasurementTodayLedgers', 'learnMeasurementTodayAuthorities', 'learnMeasurementTodayWindowEvents'])
  const progressionCollections = new Set<string>(Object.keys(PROGRESSION_EXPORT_FLAGS))
  const teachingBriefCollections = new Set<string>(Object.keys(TEACHING_BRIEF_EXPORT_FLAGS))
  const phaseECollections = new Set<string>(Object.keys(PHASE_E_EXPORT_FLAGS))
  const ordinaryBaseline = [...baseline.values()].filter(({ collection }) =>
    collection !== 'learnSeparationProofs'
    && collection !== 'learnPilotStimulusExposures'
    && !todayCollections.has(collection)
    && !progressionCollections.has(collection)
    && !teachingBriefCollections.has(collection)
    && !phaseECollections.has(collection)
    && !phaseGCollections.has(collection))
  expect(await privacyDigest(ordinaryBaseline.map(({ collection, result: { page, isDone } }) => ({ collection, page, isDone })))).toBe(pinned.resultDigest)
  const folderDeletionProbeCollections = new Set<PersonalExportCollection>(['documents', 'audioOverviews', 'learningVoids'])
  for (const { collection, result, ranges, rows } of baseline.values()) {
    if (collection === 'learnSeparationProofs' || collection === 'learnPilotStimulusExposures') continue
    if (todayCollections.has(collection) || progressionCollections.has(collection) || teachingBriefCollections.has(collection) || phaseECollections.has(collection) || phaseGCollections.has(collection)) expect(result, collection).toMatchObject({ page: [], isDone: true })
    const budget = pinned.exceptions.find(entry => entry.collections.includes(collection)) ?? pinned.default
    expect(ranges, collection).toBeLessThanOrEqual(budget.ranges + (folderDeletionProbeCollections.has(collection) ? 1 : 0))
    expect(rows, collection).toBeLessThanOrEqual(budget.rows)
  }
  expect(baseline.get('sessionContentBlocks')?.result).toMatchObject({ page: [], isDone: true })
  const f = await pilot(false, 'ABC', false, { test: t })
  const provisioned = await read(['documents'])
  expect(provisioned.get('documents')).toEqual(baseline.get('documents'))
  await f.reserve()
  await f.publish()
  const idle = await read(activeExportCollections)
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const check = await openTodayCold(f, f.graph.studySessionId, false)
  const open = await read(activeExportCollections)
  const members = await t.run(async ctx => {
    const marker = (await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).unique())!
    const rows = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => q.eq('markerId', marker._id)).take(512)
    expect(rows.length).toBeLessThan(512)
    return rows
  })
  const participantMetadata = new Set<string>(LEARN_MEASUREMENT_STORAGE_MANIFEST.filter(entry => entry.export !== 'withheld').map(entry => entry.table))
  for (const table of activeExportCollections) {
    const active = open.get(table)!
    const inactive = idle.get(table)!
    if (participantMetadata.has(table)) {
      expect(active.ranges, table).toBeLessThanOrEqual(inactive.ranges + 1)
      expect(active.rows, table).toBeLessThanOrEqual(inactive.rows + active.result.page.length + 1)
    }
    if (table === 'learnPilotStimulusExposures') {
      expect(active.result.page).toMatchObject([{ stimulusHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u) }])
      continue
    }
    if (table === 'learnMeasurementSourceWatermarks') {
      expect(active.result.page).toEqual([{ _id: expect.any(String), sequence: expect.any(Number), historyCoverage: 'unknown', sourceVersion: expect.any(String) }])
      continue
    }
    if (participantMetadata.has(table)) {
      const rows = active.result.page.filter(row => !members.some(member => member.table === table && member.rowId === row._id))
      expect(rows, table).toEqual(inactive.result.page.filter(row => !members.some(member => member.table === table && member.rowId === row._id)))
    } else {
      expect(active, table).toEqual(inactive)
      expect(active.result, table).toEqual(baseline.get(table)!.result)
      if (table === 'documents' || members.some(member => member.table === table)) expect(active, table).toEqual(baseline.get(table))
    }
  }
  expect(open.get('learnAssessmentOpportunities')?.result.page).toEqual(expect.arrayContaining([
    expect.objectContaining({ _id: check.assessmentOpportunityId, phase: 'test_open' }),
  ]))
}, 60_000)

test('a populated documents export reuses its ordinary folder and bounds legacy scope checks', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary source folder' })
  const documentId = await t.run(ctx => ctx.db.insert('documents', { userId, folderId, filename: 'ordinary.txt', status: 'success', fileSize: 8 }))
  const read = async () => {
    const authorizationId = await authorizeExport(owner)
    return await owner.query(async ctx => {
      const result = await ctx.runQuery(api.dataExport.getUserDataPage, { collection: 'documents', authorizationId, paginationOpts: { cursor: null, numItems: 8 } })
      const cost = await ctx.meta.getTransactionMetrics()
      return { page: result.page, done: result.isDone, ranges: cost.databaseQueries.used, rows: cost.documentsRead.used }
    })
  }
  const baseline = await read()
  expect(baseline.page).toMatchObject([{ _id: documentId }])
  const { graph } = await pilot(false, 'ABC', false, { test: t })
  expect(await read()).toEqual(baseline)

  const space = await owner.query(api.learnV2PilotSpaces.get, { learningVoidId: graph.learningVoidId })
  expect(space).not.toBeNull()
  await t.run(ctx => ctx.db.insert('documents', { userId, folderId: space!.folderId, filename: 'legacy-pilot.txt', status: 'success', fileSize: 8 }))
  const legacy = await read()
  expect(legacy.page).toEqual(baseline.page)
  expect(legacy.done).toBe(true)
  expect(legacy.ranges).toBe(baseline.ranges)
})

test('an open Canvas pilot leaves its thread, activity, and command receipts outside ordinary export pages', async () => {
  const { f } = await attachPilotCanvas()
  const authorizationId = await authorizeExport(f.owner)
  for (const collection of ['learningThreads', 'learningThreadActivities', 'learnActivityCommandReceipts'] as const) {
    expect(await f.t.run(ctx => ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', userId)).first())).not.toBeNull()
    await f.owner.query(async ctx => {
      const result = await ctx.runQuery(api.dataExport.getUserDataPage, { collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 } })
      expect(result, collection).toMatchObject({ page: [], isDone: true })
      const cost = await ctx.meta.getTransactionMetrics()
      expect(cost.databaseQueries.used, collection).toBeLessThanOrEqual(devGolden.ordinaryArchivePages.default.ranges)
      expect(cost.documentsRead.used, collection).toBeLessThanOrEqual(devGolden.ordinaryArchivePages.default.rows)
    })
  }
})

test('a pre-rollout archive cursor never exports a later pilot Canvas activity', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  vi.setSystemTime(now - 1)
  const ordinary = await t.run(async ctx => {
    const fixture = await seedMeasurementStorage(ctx, userId)
    await ctx.db.patch(fixture.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } })
    const { _id, _creationTime, ...row } = (await ctx.db.get(fixture.activityId))!
    return { first: _id, next: await ctx.db.insert('learningThreadActivities', { ...row, activityId: 'ordinary-archive-next' }) }
  })
  const legacy = await t.run(ctx => ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', userId))
    .paginate({ cursor: null, numItems: 1 }))
  expect(legacy.page.map(row => row._id)).toEqual([ordinary.first])
  expect(legacy.isDone).toBe(false)
  vi.setSystemTime(now)
  const { f } = await attachPilotCanvas(t)
  const authorizationId = await authorizeExport(f.owner)
  const result = await f.owner.query(api.dataExport.getUserDataPage, { collection: 'learningThreadActivities', authorizationId,
    paginationOpts: { cursor: legacy.continueCursor, numItems: 8 } })
  expect(result.page.map(row => row._id)).toEqual([ordinary.next])
  expect(result.isDone).toBe(true)
  const first = await f.owner.query(api.dataExport.getUserDataPage, { collection: 'learningThreadActivities', authorizationId,
    paginationOpts: { cursor: null, numItems: 8 } })
  expect(first.page.map(row => row._id)).toEqual([ordinary.first, ordinary.next])
})

test('personal archive keeps active pilot participation metadata and withholds it once retirement begins', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const cold = await openTodayCold(f)
  const response = (await f.t.run(ctx => ctx.db.get(cold.assessmentOpportunityId)))!.submissionId!
  const authorizationId = await authorizeExport(f.owner)
  const page = async (collection: PersonalExportCollection) => await f.owner.query(api.dataExport.getUserDataPage,
    { collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 } })
  expect((await page('learnResponses')).page.map(row => row._id)).toEqual([response])
  expect((await page('learnResponseBodies')).page).toHaveLength(1)
  expect((await page('sessionContentBlocks')).page).toHaveLength(0)
  expect((await page('learnSeparationProofs')).page.length).toBeGreaterThan(0)

  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  expect(await f.t.run(ctx => ctx.db.get(response))).not.toBeNull()
  for (const collection of ['learnResponses', 'learnResponseBodies', 'learnSeparationProofs'] as const) {
    expect((await page(collection)).page.map(row => row._id), collection).toEqual([])
  }
  expect((await page('learnPilotStimulusExposures')).page).toMatchObject([{ stimulusHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u) }])
})

test('lesson-block export resumes both rollout and scoped cursors', async () => {
  const f = await pilot()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'export-cursor', adapters: false })
  const contentId = await publishDeliveryTeaching(ordinary)
  await f.reserve()
  await f.publish()
  const fromDev = await f.t.run(ctx => ctx.db.query('sessionContentBlocks').withIndex('by_userId', q => q.eq('userId', userId))
    .paginate({ cursor: null, numItems: 1 }))
  const authorizationId = await authorizeExport(f.owner)
  const read = (cursor: string | null) => f.owner.query(api.dataExport.getUserDataPage, {
    collection: 'sessionContentBlocks', authorizationId, paginationOpts: { cursor, numItems: 1 },
  })
  const first = await read(null)
  expect(first.page.map(row => row._id)).toEqual(fromDev.page.map(row => row._id))
  expect(first.continueCursor).toMatch(/^pilot-ordinary-v1:/u)
  const next = await read(first.continueCursor)
  const legacy = await read(fromDev.continueCursor)
  expect(legacy.page).toEqual(next.page)
  expect(legacy.page).toMatchObject([{ sessionContentId: contentId }])
  await f.t.run(ctx => ctx.db.delete(fromDev.page[0]!._id))
  expect((await read(fromDev.continueCursor)).page).toEqual(legacy.page)
})

test('folder deletion keeps legacy course content private through bounded cleanup', async () => {
  const f = await pilot()
  const { folderId } = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const ordinary = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const { courseId } = await f.owner.mutation(api.courses.create, { folderId: ordinary, title: 'Legacy course', sourceType: 'web-only' })
  const sectionId = await f.t.run(async ctx => {
    const child = await ctx.db.insert('folders', { userId, parentId: folderId, name: 'Legacy child', documentCount: 0 })
    await ctx.db.patch(courseId, { folderId: child })
    const sections = []
    for (let order = 0; order < 35; order++) {
      sections.push(await ctx.db.insert('courseSections', { userId, courseId, order, title: 'Private lesson', status: 'completed',
        knowledgeType: 'factual', masteryLevel: 'new', contentBlocks: [{ type: 'text', order: 0, content: 'Private' }] }))
    }
    return sections.at(-1)!
  })
  policy.enabled = false
  await f.owner.mutation(api.folders.deleteFolder, { id: folderId })
  const marker = await f.t.run(ctx => ctx.db.query('learnPilotFolderTombstones').withIndex('by_folderId', q => q.eq('folderId', folderId)).unique())
  expect(marker?.retirement?.phase).toBe('discover')
  await expect(f.owner.query(api.courseSections.get, { id: sectionId })).rejects.toThrow('pilot_space_generation_off')
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await f.t.run(ctx => ctx.db.get(marker!._id))).toBeNull()
  for (const enabled of [false, true]) {
    policy.enabled = enabled
    expect(await f.owner.query(api.courses.get, { id: courseId })).toBeNull()
    expect(await f.owner.query(api.courses.listByUser, {})).toEqual([])
    expect(await f.owner.query(api.courseSections.get, { id: sectionId })).toBeNull()
    expect(await f.owner.query(api.courseSections.listByCourse, { courseId })).toEqual([])
  }
})

test('pilot Void retirement resumes after interruption and removes owned content, storage and history', { timeout: 25_000 }, async () => {
  const { f, attached } = await attachPilotCanvas()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const activityId = (await f.t.run(ctx => ctx.db.get(attached.threadId)))!.currentActivityId!
  const ordinary = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary folder' })
  const { courseId: ordinaryCourse } = await f.owner.mutation(api.courses.create, { folderId: ordinary, title: 'Ordinary course', sourceType: 'web-only' })
  const legacy = await f.t.run(async ctx => {
    const audioFileId = await ctx.storage.store(new Blob(['fixture audio']))
    const documentId = await ctx.db.insert('documents', { userId, folderId: space.folderId, filename: 'legacy.txt', status: 'failed',
      fileSize: 1, sourceRevision: 'fixture.r1', contentHash: 'a'.repeat(64) })
    const audio = await seedTeachingReads(ctx, userId, space.folderId, documentId, audioFileId)
    for (const row of await ctx.db.query('audioOverviewAudioArtifacts').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
      await ctx.db.patch(row._id, { status: 'deleted' })
    const preference = await ctx.db.get(ordinary)
    await ctx.db.patch(ordinary, { referenceScope: { ...preference?.referenceScope, folderIds: [space.folderId], fileIds: [documentId] } })
    return { ...audio, audioFileId, documentId }
  })
  const marker = (await f.t.run(ctx => ctx.db.query('learnPilotFolderTombstones').withIndex('by_folderId', q => q.eq('folderId', space.folderId)).unique()))!
  const proofs = await f.proofs()
  expect(proofs.length).toBeGreaterThan(0)
  await expect(f.t.withIdentity({ tokenIdentifier: 'another-owner' })
    .mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: space.learningVoidId })).rejects.toThrow('Learning Void is unavailable')
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: space.learningVoidId })
  const args = { markerId: marker._id, userId }
  for (let steps = 0; steps < 300; steps++) {
    await f.t.mutation(internal.learnV2PilotRetirement.runBatch, args)
    if ((await f.t.run(ctx => ctx.db.get(marker._id)))?.retirement?.phase === 'delete') break
  }
  expect((await f.t.run(ctx => ctx.db.get(marker._id)))?.retirement?.phase).toBe('delete')
  await f.t.mutation(internal.learnV2PilotRetirement.runBatch, args)
  await f.t.run(async ctx => {
    const jobs = await ctx.db.system.query('_scheduled_functions').collect()
    for (const job of jobs) if (job.name === 'learnV2PilotRetirement:runBatch' && job.state.kind === 'pending') await ctx.scheduler.cancel(job._id)
    expect(await ctx.db.get(space.folderId)).toMatchObject({ pilotSpaceId: space.learningVoidId })
    expect(await ctx.db.get(legacy.sectionId)).not.toBeNull()
    expect(await ctx.db.get(legacy.overviewId)).toMatchObject({ status: 'ready' })
  })
  for (const enabled of [false, true]) {
    policy.enabled = enabled
    expect(await f.owner.query(api.reviewItems.listDueForUser, {})).toEqual([])
    await expect(f.owner.query(api.courseSections.getOfflineCachePayload, { sectionId: legacy.sectionId })).rejects.toThrow('pilot_space_generation_off')
    await expect(f.owner.query(api.audioOverviews.getWithTurns, { id: legacy.overviewId })).rejects.toThrow('pilot_space_generation_off')
    expect(await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: space.learningVoidId })).toBeNull()
    expect((await f.owner.query(api.folders.listAllFolders, {})).map(folder => folder._id)).toEqual([ordinary])
    expect(await f.owner.query(api.courses.get, { id: ordinaryCourse })).toMatchObject({ title: 'Ordinary course' })
    const authorizationId = await authorizeExport(f.owner)
    expect(await f.owner.query(api.dataExport.getUserDataPage, { collection: 'courseSections', authorizationId,
      paginationOpts: { cursor: null, numItems: 8 } })).toMatchObject({ page: [] })
  }
  vi.setSystemTime(Date.now() + 6 * 60_000)
  await f.t.mutation(internal.learnV2PilotRetirement.resumeStale, {})
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  await f.t.run(async ctx => {
    for (const id of [space.learningVoidId, space.folderId, attached.threadId, activityId, f.graph.studySessionId,
      legacy.documentId, legacy.courseId, legacy.sectionId, legacy.quizId, legacy.questionId, legacy.attemptId, legacy.roomId,
      legacy.versionId, legacy.overviewId, legacy.interjectionId, legacy.interjectionV2Id, legacy.artifactId, legacy.jobId, ...proofs.map(proof => proof._id)])
      expect(await ctx.db.get(id), id).toBeNull()
    expect(await ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', legacy.attemptId)).first()).toBeNull()
    expect(await ctx.db.system.get(legacy.audioFileId)).toBeNull()
    expect(await ctx.db.get(marker._id)).toBeNull()
    expect(await ctx.db.query('learnPilotRetirementRows').first()).toBeNull()
    expect(await ctx.db.get(ordinary)).toMatchObject({ referenceScope: { folderIds: [], fileIds: [] } })
  })
  expect(await f.owner.query(api.reviewItems.listDueForUser, {})).toEqual([])
  expect(await f.owner.query(api.courseSections.getOfflineCachePayload, { sectionId: legacy.sectionId })).toBeNull()
  expect(await f.owner.query(api.courses.get, { id: ordinaryCourse })).toMatchObject({ title: 'Ordinary course' })
  expect(fetch).not.toHaveBeenCalled()
})

test('registered account deletion retires the pilot before the ordinary account sweep', async () => {
  const f = await pilot()
  await f.reserve()
  await f.publish()
  const ordinary = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary folder' })
  const marker = (await f.t.run(ctx => ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q =>
    q.eq('learningVoidId', f.graph.learningVoidId)).unique()))!
  await f.owner.mutation(internal.accountDeletion.deleteCurrentUser, {})
  expect((await f.t.run(ctx => ctx.db.get(marker._id)))?.retirement).toMatchObject({ phase: 'discover' })
  await f.t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
  expect(await f.t.run(ctx => ctx.db.get(ordinary))).not.toBeNull()
  for (let batch = 0; batch < 300; batch++) {
    if (!await f.t.run(ctx => ctx.db.get(marker._id))) break
    await f.t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId })
  }
  expect(await f.t.run(ctx => ctx.db.get(marker._id))).toBeNull()
  expect(await f.t.run(ctx => ctx.db.get(f.graph.studySessionId))).toBeNull()
  expect(await f.proofs()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.get(ordinary))).not.toBeNull()
})

test('retirement drains both reachable and maximum-size saved reference lists under native limits', { timeout: 30_000 }, async () => {
  const f = await pilot()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const ordinary = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const fileIds = await f.t.run(async ctx => {
    const ids = []
    for (let i = 0; i < 320; i++) ids.push(await ctx.db.insert('documents', {
      userId, folderId: ordinary, filename: `ordinary-${i}.txt`, status: 'failed', fileSize: 1,
    }))
    return ids
  })
  const maximumFiles = Array.from({ length: 8192 }, (_, i) => fileIds[i % fileIds.length]!)
  const maximumFolders = Array.from({ length: 8192 }, (_, i) => i === 8191 ? space.folderId : ordinary)
  const folders: Id<'folders'>[] = []
  for (let i = 0; i < 16; i++) {
    const folderId = await f.owner.mutation(api.folders.createFolder, { name: `Ordinary scope ${i}` })
    await f.owner.mutation(api.folders.setReferenceScope, { folderId, scope: { fileIds } })
    folders.push(folderId)
  }
  const largest = await f.t.run(ctx => ctx.db.insert('folders', { userId, name: 'Maximum saved scope', documentCount: 0,
    referenceScope: { folderIds: maximumFolders, fileIds: maximumFiles } }))
  const marker = (await f.t.run(ctx => ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q =>
    q.eq('learningVoidId', space.learningVoidId)).unique()))!
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: space.learningVoidId })
  for (let batch = 0; batch < 120; batch++) {
    if (!await f.t.run(ctx => ctx.db.get(marker._id))) break
    await f.t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId })
  }
  await f.t.run(async ctx => {
    expect(await ctx.db.get(marker._id)).toBeNull()
    expect(await ctx.db.get(space.folderId)).toBeNull()
    for (const id of folders) expect((await ctx.db.get(id))?.referenceScope?.fileIds).toEqual(fileIds)
    expect((await ctx.db.get(largest))?.referenceScope).toEqual({ folderIds: maximumFolders.slice(0, -1), fileIds: maximumFiles })
  })
})

test('large ordinary task inputs preserve route admission when a pilot marker exists', async () => {
  const f = await pilot()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const targets = []
  for (let i = 0; i < 18; i++) {
    const { taskId } = await f.owner.mutation(api.tasks.create, { folderId, type: 'quiz-generation',
      title: `Ordinary task ${i}`, metadata: { payload: 'x'.repeat(960 * 1024) } })
    targets.push({ table: 'tasks', id: taskId })
  }
  await expect(f.owner.query(api.learnV2PilotSpaces.assertRouteTarget, { references: [], targets })).resolves.toBeNull()
  await expect(f.owner.query(api.learnV2PilotSpaces.assertRouteTarget, {
    references: [{ kind: 'folder', id: space.folderId }], targets,
  })).rejects.toThrow('pilot_space_generation_off')
  const oldTask = await f.t.run(ctx => ctx.db.insert('tasks', { userId, folderId: space.folderId, type: 'quiz-generation',
    title: 'Legacy task', status: 'pending', createdAt: now, updatedAt: now }))
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: space.learningVoidId })
  await expect(f.owner.query(api.learnV2PilotSpaces.assertRouteTarget, { references: [], targets })).resolves.toBeNull()
  await expect(f.owner.query(api.learnV2PilotSpaces.assertRouteTarget, {
    references: [], targets: [...targets, { table: 'tasks', id: oldTask }],
  })).rejects.toThrow('pilot_space_generation_off')
})

test('provisioning caps active and retiring pilots per owner at one', async () => {
  const f = await pilot()
  const create = (idempotencyKey: string) => f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey })
  await expect(create('equal-groups-fixture-primary')).resolves.toBe(f.graph.learningVoidId)
  await expect(create('second-pilot-space')).rejects.toThrow('pilot_owner_limit')
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  await expect(create('equal-groups-fixture-primary')).rejects.toThrow('pilot_owner_limit')
  await expect(create('second-pilot-space')).rejects.toThrow('pilot_owner_limit')
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  const replacement = await create('second-pilot-space')
  expect(replacement).toBeTruthy()
  expect(replacement).not.toBe(f.graph.learningVoidId)
})

test('the bulk guard rejects an indexed pilot thread for its owner', async () => {
  const { f, attached } = await attachPilotCanvas()
  const targets = []
  for (let i = 0; i < 8; i++) targets.push({ table: 'folders', id: await f.owner.mutation(api.folders.createFolder, { name: `Ordinary ${i}` }) })
  const args = { references: [], targets: [...targets, { table: 'learningThreads', id: attached.threadId }] }
  await expect(f.owner.query(api.learnV2PilotSpaces.assertRouteTarget, args)).rejects.toThrow('pilot_space_generation_off')
  await expect(f.t.withIdentity({ tokenIdentifier: 'another-owner' }).query(api.learnV2PilotSpaces.assertRouteTarget, args)).resolves.toBeNull()
})

test.each(['retired', 'withdrawn', 'disabled'] as const)('Today keeps 128 ordinary sessions when a pilot is %s', async hidden => {
  const f = await pilot()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'today-ordinary', adapters: false })
  await f.t.run(async ctx => {
    await ctx.db.patch(ordinary.graph.studySessionId, { scheduledStartAt: now - 1 })
    for (let i = 0; i < 127; i++) await ctx.db.insert('studySessions', { userId,
      studyPlanRevisionId: ordinary.graph.studyPlanRevisionId, primaryObjectiveId: ordinary.graph.objectiveId,
      status: 'planned', scheduledStartAt: now + 100 + i, revision: 1 })
  })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'pending', sessionId: ordinary.graph.studySessionId })
  if (hidden === 'retired') await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  if (hidden === 'withdrawn') {
    await f.reserve()
    await f.publish()
    await f.t.mutation(internal.learnV2PilotSpaces.withdrawProof, { proofId: (await f.proofs())[0]!._id })
  }
  if (hidden === 'disabled') policy.enabled = false
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'pending', sessionId: ordinary.graph.studySessionId })
})

test('Today reads large dedicated rows only in their scheduler range', async () => {
  const f = await pilot()
  const ordinary = await prepareMeasurementFamilyFixture(numericBinding, { identity, test: f.t, fixtureKey: 'today-large-dedicated', adapters: false })
  for (let page = 0; page < 3; page++) await f.t.run(async ctx => {
    for (let i = 0; i < 6; i++) await ctx.db.insert('studySessions', { userId,
      studyPlanRevisionId: ordinary.graph.studyPlanRevisionId, primaryObjectiveId: ordinary.graph.objectiveId,
      status: 'planned', scheduledStartAt: now, revision: 1, schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
      auditReasonCode: 'x'.repeat(560 * 1024) })
  })
  expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'pending', sessionId: ordinary.graph.studySessionId })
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
  const conversationId = await f.owner.mutation(api.conversations.createConversation, { folderId, title: 'Ordinary conversation' })
  await expect(f.owner.mutation(api.messages.appendMessage, { conversationId, role: 'assistant', content: 'Candidate reply',
    provenance: { version: 'learn-v2.message-provenance.v3', scope: 'known', references: [{ kind: 'folder', id: space.folderId }], signature: 'fixture' },
  })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.documents.createDocumentFromText, { folderId: space.folderId, filename: 'note.txt', text: 'Learner note' })).rejects.toThrow('pilot_space_generation_off')
  expect(await f.owner.mutation(api.learnV2Assistance.admitHelp, { ...help, scope: { references: [{ kind: 'folder', id: space.folderId }] } }))
    .toMatchObject({ status: 'denied', reasonCode: 'pilot_space_generation_off' })
  expect(await f.owner.mutation(api.learnV2Assistance.admitHelp, { ...help, scope: { references: [{ kind: 'folder', id: folderId }] } }))
    .toMatchObject({ status: 'ordinary' })
  const { quizId } = await f.owner.mutation(api.quizzes.createWithQuestions, { ...quiz, folderId })
  expect(await f.owner.query(api.quizzes.getWithQuestions, { id: quizId })).toMatchObject({ quiz: { title: quiz.title } })
  const legacyQuizId = await f.t.run(async ctx => {
    const { _id, _creationTime, ...quiz } = (await ctx.db.get(quizId))!
    return await ctx.db.insert('quizzes', { ...quiz, folderId: space.folderId, pilotScoped: true })
  })
  policy.enabled = false
  await expect(f.owner.query(api.quizzes.getWithQuestions, { id: legacyQuizId })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.quizzes.getWithQuestionsDelivery, { id: legacyQuizId, idempotencyKey: 'pilot_tagged_quiz_delivery' })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.messages.appendMessage, { conversationId, role: 'assistant', content: 'Candidate reply',
    provenance: { version: 'learn-v2.message-provenance.v3', scope: 'known', references: [{ kind: 'folder', id: space.folderId }], signature: 'fixture' },
  })).rejects.toThrow('pilot_space_generation_off')
  expect(await f.owner.query(api.messages.listByConversation, { conversationId })).toEqual([])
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

test.each(['source purge', 'lesson redaction'] as const)('%s revokes pilot evidence before closing the scored check', async change => {
  const f = await pilot()
  await f.reserve()
  const sessionContentId = await f.publish()
  const { assessmentOpportunityId } = await openTodayCold(f)
  const opportunity = () => f.t.run(ctx => ctx.db.get(assessmentOpportunityId))
  await expect(f.owner.action(api.learnV2Mastery.scoreMasterySubmission, { version: LEARN_V2_PUBLIC_API_VERSION,
    submissionId: (await opportunity())!.submissionId!, idempotencyKey: 'pilot_score_before_revocation' })).resolves.toMatchObject({ status: 'scored' })
  const scoredPhase = (await opportunity())?.phase
  expect(scoredPhase).toMatch(/^scored_/u)

  if (change === 'source purge') await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId, sourceIdentityId: f.graph.sourceIdentityId })
  else await f.t.mutation(internal.learnV2Retention.purgeContentCopies, { userId, sessionContentId })
  expect(await f.t.run(async ctx => ({
    marker: await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', f.graph.learningVoidId)).unique(),
    watermark: await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique(),
  }))).toMatchObject({ marker: { evidenceWithdrawnAt: Date.now() }, watermark: { pilotEvidenceRevision: 1 } })
  expect((await opportunity())?.phase).toBe(scoredPhase)
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await opportunity()).toMatchObject({ phase: 'invalid', reasonCode: 'evidence_unavailable' })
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


test('pilot folder retirement hides and removes Canvas threads and history', async () => {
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
  for (const enabled of [false, true]) {
    policy.enabled = enabled
    expect(await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: space.learningVoidId })).toBeNull()
    expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.studySessionId })).toBeNull()
    expect(await f.owner.query(api.learnV2Today.getToday, {})).toMatchObject({ status: 'empty' })
  }
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  await f.t.run(async ctx => {
    expect(await ctx.db.get(threadId)).toBeNull()
    expect(await ctx.db.get(space.learningVoidId)).toBeNull()
    expect(await ctx.db.get(space.folderId)).toBeNull()
  })
  expect(fetch).not.toHaveBeenCalled()
})

test('the queued thread deletion worker leaves an orphaned pilot job for retirement', { timeout: 25_000 }, async () => {
  const { f, attached: { threadId } } = await attachPilotCanvas()
  const { jobId } = await f.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId })
  const queued = await f.t.run(async ctx => {
    const job = (await ctx.db.get(jobId))!
    const marker = (await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).unique())!
    expect(await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q =>
      q.eq('markerId', marker._id).eq('rowId', jobId)).unique()).toMatchObject({ table: 'learnAdaptiveThreadDeletionJobs', deleted: false })
    const scheduled = (await ctx.db.system.query('_scheduled_functions').take(32))
      .find(row => row.name === 'learnAdaptiveCommands:runThreadDeletionJob' && row.state.kind === 'pending')!
    return { job, markerId: marker._id, scheduledId: scheduled._id }
  })
  await f.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: f.graph.learningVoidId })
  const batch = { markerId: queued.markerId, userId }
  for (let i = 0; i < 300 && await f.t.run(ctx => ctx.db.get(threadId)); i++) await f.t.mutation(internal.learnV2PilotRetirement.runBatch, batch)

  await f.t.run(async ctx => {
    expect(await ctx.db.get(threadId)).toBeNull()
    expect(await ctx.db.get(jobId)).toEqual(queued.job)
    for (const row of await ctx.db.system.query('_scheduled_functions').take(512)) {
      if (row.name === 'learnV2PilotRetirement:runBatch' && row.state.kind === 'pending') await ctx.scheduler.cancel(row._id)
    }
  })
  vi.setSystemTime(Date.now() + 1_000)
  await vi.advanceTimersByTimeAsync(0)
  await f.t.finishInProgressScheduledFunctions()
  await f.t.run(async ctx => {
    expect(await ctx.db.system.get(queued.scheduledId)).toMatchObject({ state: { kind: 'success' } })
    expect(await ctx.db.get(jobId)).toEqual(queued.job)
    const callbacks = await ctx.db.system.query('_scheduled_functions').take(512)
    expect(callbacks.filter(row => row.name === 'learnAdaptiveCommands:runThreadDeletionJob').map(row => row._id)).toEqual([queued.scheduledId])
  })

  await f.t.mutation(internal.learnV2PilotRetirement.runBatch, batch)
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await f.t.run(ctx => ctx.db.get(jobId))).toBeNull()
  expect(await f.t.run(ctx => ctx.db.get(queued.markerId))).toBeNull()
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
  const downloadFrom = (folderId: Id<'folders'>) => f.owner.query(api.courseSections.getOfflineCachePayload, { ...download, folderId })
  const payload = await downloadFrom(folderId)
  expect(payload).toMatchObject({ sectionId, courseId })
  if (enabled) {
    expect(payload?.scope).toEqual({ folderId, kind: 'ordinary' })
    expect(await downloadFrom(await f.owner.mutation(api.folders.createFolder, { name: 'Other folder' }))).toBeNull()
  } else {
    expect(payload).not.toHaveProperty('scope')
    await expect(downloadFrom(space.folderId)).rejects.toThrow('pilot_space_generation_off')
  }
  await expect(f.owner.mutation(api.courseSections.finalizeSectionGeneration, { sectionId, audioEntityId: String(audioId) }))
    .rejects.toThrow('pilot_space_generation_off')
  await f.t.run(ctx => ctx.db.patch(sectionId, { contentBlocks: [{ type: 'audio', order: 0, entityId: String(audioId) }] }))
  const section = api.courseSections
  const key = 'indirect_pilot_read_123456'
  const score = { sectionId, practiceScore: 0, quizCorrect: 0, quizTotal: 1 }
  const reads = [
    () => f.owner.query(section.get, { id: sectionId }),
    () => f.owner.mutation(section.getDelivery, { id: sectionId, idempotencyKey: key }),
    () => f.owner.query(section.listByCourse, { courseId }),
    () => f.owner.mutation(section.listByCourseDelivery, { courseId, idempotencyKey: key }),
    () => f.owner.query(section.getNextSection, { courseId, currentOrder: -1 }),
    () => f.owner.mutation(section.getNextSectionDelivery, { courseId, currentOrder: -1, idempotencyKey: key }),
    () => f.owner.query(section.getOfflineCachePayload, download),
    () => f.owner.mutation(section.getOfflineCachePayloadDelivery, { ...download, idempotencyKey: key }),
    () => f.owner.query(internal.courseSections.getForGeneration, { sectionId }),
  ]
  const writes = [
    () => f.owner.mutation(section.updateTitle, { sectionId, title: 'Updated' }),
    () => f.owner.mutation(section.updateKnowledgeType, { sectionId, knowledgeType: 'mixed' }),
    () => f.owner.mutation(section.remove, { sectionId }),
    () => f.owner.mutation(section.updateOrder, { courseId, sectionIds: [sectionId] }),
    () => f.owner.mutation(section.completeSection, score),
    () => f.owner.mutation(section.setOfflineAvailable, { sectionId, offlineAvailable: true }),
    () => f.owner.mutation(section.reviewSection, score),
    () => f.owner.mutation(internal.courseSections.markReady, { sectionId, contentBlocks: [] }),
  ]
  for (const operation of [...reads, ...writes]) await expect(operation()).rejects.toThrow('pilot_space_generation_off')
})


test.each([false, true])('stored source inputs refuse pilot documents with responses %s', async enabled => {
  const f = await pilot()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const folderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const { documentId, roomId, seeded, taskId } = await f.t.run(async ctx => {
    const documentId = await ctx.db.insert('documents', { userId, folderId, filename: 'legacy.txt', status: 'success',
      fileSize: 1, sourceRevision: 'legacy.r1', contentHash: 'a'.repeat(64), r2Key: 'fixture/legacy' })
    const roomId = await ctx.db.insert('audioOverviewRooms', { userId, folderId, title: 'Ordinary audio', createdAt: now, updatedAt: now })
    const seeded = await seedTeachingReads(ctx, userId, folderId, documentId, await ctx.storage.store(new Blob(['audio'])))
    const job = (await ctx.db.get(seeded.jobId))!
    await ctx.db.patch(documentId, { folderId: space.folderId })
    await ctx.db.patch(seeded.sectionId, { contentBlocks: [] })
    const task = (await ctx.db.get(job.taskId))!
    await ctx.db.patch(task._id, { audioOverviewRequest: { ...task.audioOverviewRequest!, scope: { mode: 'folder' },
      hostNames: { hostA: 'A', hostB: 'B' } } })
    return { documentId, roomId, seeded, taskId: job.taskId }
  })
  policy.enabled = enabled
  const question = { order: 0, question: 'Name the rule', type: 'free-response' as const, correctAnswer: 'Grouping',
    explanation: 'Use equal groups', sourceDocumentId: documentId }
  const quiz = { folderId, title: 'Quiz', questions: [question] }
  await expect(f.owner.mutation(api.quizzes.createWithQuestions, quiz)).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(internal.quizzes.createCourseScopedQuiz, { ...quiz, courseId: seeded.courseId, userId }))
    .rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.query(internal.courseSections.getForGeneration, { sectionId: seeded.sectionId })).rejects.toThrow('pilot_space_generation_off')
  const secret = 'fixture-audio-secret'
  vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', secret)
  const idempotencyKey = 'pilot_audio_frozen_source'
  const capability = await deriveAudioOverviewJobCapability(secret, userId, idempotencyKey)
  const capabilityHash = await hashAudioOverviewJobCapability(capability)
  await f.t.run(ctx => ctx.db.patch(seeded.jobId, { idempotencyKey, capabilityHash, roomId }))
  const request = { idempotencyKey, capability }
  await expect(f.owner.mutation(api.audioOverviewJobs.request, { ...request, folderId, roomId,
    scope: { mode: 'folder' }, preferences: { lengthMinutes: 5, complexity: 'beginner' },
    voiceProfile: { hostA: 'asteria', hostB: 'orion' }, hostNames: { hostA: 'A', hostB: 'B' },
  })).rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.mutation(api.audioOverviewJobs.adoptLegacyRequest, { ...request, taskId })).rejects.toThrow('pilot_space_generation_off')
})

test.each([false, true])('folders.resolveScope and documents.countsByFolder isolate legacy untagged pilot documents with responses %s', async enabled => {
  const f = await pilot()
  const space = (await f.owner.query(api.learnV2PilotSpaces.get, { learningVoidId: f.graph.learningVoidId }))!
  const ordinaryFolderId = await f.owner.mutation(api.folders.createFolder, { name: 'Ordinary library' })
  const { ordinaryDocId, legacyPilotDocId } = await f.t.run(async ctx => {
    const ordinaryDocId = await ctx.db.insert('documents', {
      userId, folderId: ordinaryFolderId, filename: 'ordinary.txt', status: 'success',
      fileSize: 1, sourceRevision: 'ordinary.r1', contentHash: 'b'.repeat(64), r2Key: 'fixture/ordinary',
    })
    const legacyPilotDocId = await ctx.db.insert('documents', {
      userId, folderId: space.folderId, filename: 'legacy-pilot.txt', status: 'success',
      fileSize: 1, sourceRevision: 'pilot.r1', contentHash: 'c'.repeat(64), r2Key: 'fixture/legacy-pilot',
    })
    return { ordinaryDocId, legacyPilotDocId }
  })
  policy.enabled = enabled
  await expect(f.owner.query(api.folders.resolveScope, { fileIds: [legacyPilotDocId] }))
    .rejects.toThrow('pilot_space_generation_off')
  await expect(f.owner.query(api.folders.resolveScope, { fileIds: [ordinaryDocId, legacyPilotDocId] }))
    .rejects.toThrow('pilot_space_generation_off')
  expect(await f.owner.query(api.folders.resolveScope, { fileIds: [ordinaryDocId] }))
    .toMatchObject({ documentIds: [ordinaryDocId] })
  expect(await f.owner.query(api.documents.countsByFolder, {}))
    .toEqual([{ folderId: ordinaryFolderId, count: 1 }])
})

test('finalizePinnedPlanWork tags pilot learnPlanAuditEvents, tracks retirement membership, and excludes them from ordinary export', async () => {
  const f = await pilot()
  const { pinId, sessionId, markerId } = await f.t.run(async ctx => {
    const session = (await ctx.db.get(f.graph.studySessionId))!
    const plan = (await ctx.db.get(f.graph.studyPlanRevisionId))!
    const marker = (await ctx.db.query('learnPilotFolderTombstones')
      .withIndex('by_learningVoidId', q => q.eq('learningVoidId', f.graph.learningVoidId)).unique())!
    const pinId = await ctx.db.insert('learnPlanWorkPins', {
      userId, learningVoidId: f.graph.learningVoidId, studyPlanId: plan.studyPlanId,
      studyPlanRevisionId: plan._id, planRevision: plan.revision, planRecordRevision: plan.recordRevision ?? 1,
      studySessionId: session._id, fixed: false, releaseDeadline: now + 1000,
    })
    await ctx.db.patch(session._id, { status: 'in_progress', pilotScoped: true, workPlanPinId: pinId })
    return { pinId, sessionId: session._id, markerId: marker._id }
  })
  vi.setSystemTime(now + 2000)
  const outcome = await f.t.run(async ctx => {
    const pin = (await ctx.db.get(pinId))!
    return await finalizePinnedPlanWork(ctx, pin, Date.now(), { sweep: true })
  })
  expect(outcome).toBe('closed')
  const { session, events, retirementRow } = await f.t.run(async ctx => {
    const session = await ctx.db.get(sessionId)
    const events = await ctx.db.query('learnPlanAuditEvents')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', f.graph.learningVoidId)).take(8)
    const auditId = events[0]?._id
    const retirementRow = auditId ? await ctx.db.query('learnPilotRetirementRows')
      .withIndex('by_markerId_and_rowId', q => q.eq('markerId', markerId).eq('rowId', auditId)).first() : null
    return { session, events, retirementRow }
  })
  expect(session).toMatchObject({ status: 'cancelled' })
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ pilotScoped: true, studySessionId: sessionId })
  expect(retirementRow).toMatchObject({ markerId, table: 'learnPlanAuditEvents', rowId: events[0]!._id, deleted: false })

  const authorizationId = await authorizeExport(f.owner)
  const exported = await f.owner.query(api.dataExport.getUserDataPage, {
    authorizationId, collection: 'learnPlanAuditEvents', paginationOpts: { cursor: null, numItems: 8 },
  })
  expect(exported.page).toEqual([])
})

test('pinned pilot fixed check settles on post-closeAt authority loss and defers pin release on pre-closeAt cancellation or retry', async () => {
  const applyWork = makeFunctionReference<'mutation', { userId: string, workId: Id<'learnMeasurementDueWork'>, generation: number }>(
    'learnV2MeasurementDueWork:applyDelayedCheckWork')

  // 1) Post-closeAt authority loss settles the check and releases the pin instead of no-oping and deleting plan_pin_release
  {
    const { f, attached } = await attachPilotCanvas()
    const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId)).first()))!
    expect(cold.workPlanPinId).toBeDefined()
    const pinId = cold.workPlanPinId!
    await f.t.run(ctx => ctx.db.patch(attached.threadId, { lifecycle: 'ended' }))
    vi.setSystemTime(cold.closeAt + 1)
    const workId = await f.t.run(async ctx => {
      const existing = (await ctx.db.query('learnMeasurementDueWork')
        .withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', `plan-pin-release:${pinId}`)).unique())!
      await ctx.db.patch(existing._id, { inFlight: true, generation: existing.generation + 1, nextAttemptAt: Date.now() })
      return { id: existing._id, generation: existing.generation + 1 }
    })
    await f.t.mutation(applyWork, { userId, workId: workId.id, generation: workId.generation })
    const after = await f.t.run(async ctx => ({
      row: await ctx.db.get(cold._id),
      pin: await ctx.db.get(pinId),
      work: await ctx.db.get(workId.id),
    }))
    expect(after.row?.phase).toBe('abandoned')
    expect(after.pin?.releasedAt).toBeDefined()
    expect(after.work).toBeNull()
  }

  // 2) Pre-closeAt learner-cancelled pilot check with authority loss defers plan_pin_release instead of deleting it
  {
    const { f, attached } = await attachPilotCanvas()
    const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId)).first()))!
    const pinId = cold.workPlanPinId!
    await f.t.run(async ctx => {
      await ctx.db.patch(cold._id, { pilotLearnerCancelledAt: now })
      await ctx.db.patch(attached.threadId, { lifecycle: 'ended' })
    })
    const work = await f.t.run(async ctx => {
      const existing = (await ctx.db.query('learnMeasurementDueWork')
        .withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', `plan-pin-release:${pinId}`)).unique())!
      await ctx.db.patch(existing._id, { inFlight: true, generation: existing.generation + 1, nextAttemptAt: now })
      return { id: existing._id, generation: existing.generation + 1 }
    })
    await f.t.mutation(applyWork, { userId, workId: work.id, generation: work.generation })
    const after = await f.t.run(async ctx => ({
      row: await ctx.db.get(cold._id),
      pin: await ctx.db.get(pinId),
      work: await ctx.db.get(work.id),
    }))
    expect(['preparing', 'ready', 'test_open']).toContain(after.row?.phase)
    expect(after.pin?.releasedAt).toBeUndefined()
    expect(after.work).toMatchObject({ _id: work.id, inFlight: false })
  }

  // 3) Post-closeAt verification_incomplete retry defers both plan_pin_release and rollback close due work
  {
    const { f } = await preparePilotCanvas()
    const cold = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', userId)).first()))!
    const pinId = cold.workPlanPinId!
    if (cold.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement cold check')
    const coldCase = (await f.t.run(ctx => ctx.db.get(cold.assessmentPins.kind === 'measurement' ? cold.assessmentPins.itemPins.caseId : cold.assessmentPins.caseId)))!
    const { scenarioFingerprint } = coldCase
    await f.t.run(async ctx => {
      const base = { userId, storageVersion: 'learn-v2.measurement-storage.v1' as const, createdAt: now }
      const insertCase = (caseKey: string, scenario: string) => ctx.db.insert('learnAssessmentCases', {
        ...base, caseKey, scenarioFingerprint: scenario, solutionFingerprint: caseKey,
        identityPolicyVersion: 'fixture', usageClass: 'unknown',
      })
      const unrelated = await insertCase('pin-retry-unrelated', 'pin-retry-unrelated')
      for (let i = 0; i < 33; i++) await ctx.db.insert('learnAssessmentExposures', {
        ...base, caseId: unrelated, purpose: 'practice', status: 'known', projectionDigest: 'fixture',
        deliveryReceiptHash: `pin-retry-unrelated-${i}`, serverTime: now, policyVersion: 'fixture', provenanceVersion: 'fixture',
      })
      for (let i = 0; i < 65; i++) await insertCase(`pin-retry-variant-${i}`, scenarioFingerprint)
    })
    vi.setSystemTime(cold.closeAt + 1)
    const pinWork = await f.t.run(async ctx => {
      const existing = (await ctx.db.query('learnMeasurementDueWork')
        .withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', `plan-pin-release:${pinId}`)).unique())!
      await ctx.db.patch(pinId, { releaseDeadline: cold.closeAt + 1 })
      await ctx.db.patch(existing._id, { inFlight: true, generation: existing.generation + 1, dueAt: cold.closeAt + 1, nextAttemptAt: Date.now() })
      return { id: existing._id, generation: existing.generation + 1 }
    })
    await f.t.mutation(applyWork, { userId, workId: pinWork.id, generation: pinWork.generation })
    expect(await f.t.run(ctx => ctx.db.get(pinWork.id))).toMatchObject({ _id: pinWork.id, inFlight: false })
    expect((await f.t.run(ctx => ctx.db.get(pinId)))?.releasedAt).toBeUndefined()

    // Rollback close due work also reschedules via waitForDomain instead of deleting work or leaving inFlight true
    policy.enabled = false
    const closeWork = await f.t.run(async ctx => {
      const id = await ctx.db.insert('learnMeasurementDueWork', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', learningVoidId: cold.learningVoidId,
        assignmentId: cold.assignmentId, assessmentOpportunityId: cold._id,
        key: `${cold._id}:close`, kind: 'close', state: 'pending',
        dueAt: cold.closeAt, nextAttemptAt: Date.now(), inFlight: true, generation: 1, attempts: 0,
        createdAt: now, updatedAt: Date.now(), duringRollback: true, pilotScoped: true,
      })
      return { id, generation: 1 }
    })
    await f.t.mutation(applyWork, { userId, workId: closeWork.id, generation: closeWork.generation })
    expect(await f.t.run(ctx => ctx.db.get(closeWork.id))).toMatchObject({
      _id: closeWork.id, state: 'pending', inFlight: false,
    })
  }
}, 30_000)

test('stale audio reconciliation leaves a retiring untagged pilot audio job untouched during discovery and fallback (#655)', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  const catalogId = await t.run(ctx => ctx.db.insert('learnAssessmentCatalogs', {
    userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
    catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete',
    historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark',
    measurementCapability: { enabled: true },
  }))
  expect(catalogId).toBeTruthy()
  const learningVoidId = (await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'retirement-audio-655' }))!
  const marker = (await t.run(ctx => ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_learningVoidId', q => q.eq('learningVoidId', learningVoidId)).unique()))!
  const staleAt = now - 3 * 60 * 60_000
  const ordinaryFolderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary audio folder' })
  const seeded = await t.run(async ctx => {
    const pilotTaskId = await ctx.db.insert('tasks', {
      userId, folderId: marker.folderId, type: 'audio-overview-generation', status: 'pending',
      title: 'Stale pilot audio task', createdAt: staleAt, updatedAt: staleAt,
    })
    const discoveredJobId = await ctx.db.insert('audioOverviewJobs', {
      userId, taskId: pilotTaskId, folderId: marker.folderId, idempotencyKey: 'stale-pilot-discovered-655',
      capabilityHash: await hashAudioOverviewJobCapability('fixture-cap-discovered'),
      status: 'accepted', stage: 'accepted', completedTurns: 0, createdAt: staleAt, updatedAt: staleAt,
    })
    const fallbackTaskId = await ctx.db.insert('tasks', {
      userId, folderId: ordinaryFolderId, type: 'audio-overview-generation', status: 'pending',
      title: 'Pre-existing untagged fallback task', createdAt: staleAt, updatedAt: staleAt,
    })
    const fallbackJobId = await ctx.db.insert('audioOverviewJobs', {
      userId, taskId: fallbackTaskId, folderId: ordinaryFolderId, idempotencyKey: 'stale-pilot-fallback-655',
      capabilityHash: await hashAudioOverviewJobCapability('fixture-cap-fallback'),
      status: 'running', stage: 'preparing', completedTurns: 0, createdAt: staleAt, updatedAt: staleAt,
    })
    await ctx.db.insert('learnPilotRetirementRows', {
      markerId: marker._id, table: 'audioOverviewJobs', rowId: fallbackJobId, deleted: false,
    })
    return { pilotTaskId, discoveredJobId, fallbackTaskId, fallbackJobId }
  })

  await owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })

  // Pre-existing untagged membership and pilot-folder job are both protected even before discovery completes.
  expect(await t.mutation(internal.audioOverviewJobs.reconcileStale, {})).toEqual({ failed: 0 })
  expect(await t.run(ctx => ctx.db.get(seeded.discoveredJobId))).toMatchObject({ status: 'accepted', stage: 'accepted' })
  const fallbackBefore = await t.run(ctx => ctx.db.get(seeded.fallbackJobId))
  expect(fallbackBefore).toMatchObject({ status: 'running', stage: 'preparing' })
  expect(fallbackBefore?.pilotScoped).toBeUndefined()

  // Run registered retirement discovery until the pilot-folder job's membership is recorded (before delete phase).
  let recorded = false
  for (let step = 0; step < 300; step++) {
    const current = await t.run(ctx => ctx.db.get(marker._id))
    expect(current?.retirement?.phase).not.toBe('delete')
    await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId })
    const membership = await t.run(ctx => ctx.db.query('learnPilotRetirementRows')
      .withIndex('by_markerId_and_table_and_rowId', q =>
        q.eq('markerId', marker._id).eq('table', 'audioOverviewJobs').eq('rowId', seeded.discoveredJobId))
      .first())
    if (membership) {
      recorded = true
      break
    }
  }
  expect(recorded).toBe(true)
  expect(await t.run(ctx => ctx.db.get(seeded.discoveredJobId))).toMatchObject({ status: 'accepted', pilotScoped: true })

  // Reconciling stale jobs before the delete phase leaves both retiring jobs untouched.
  expect(await t.mutation(internal.audioOverviewJobs.reconcileStale, {})).toEqual({ failed: 0 })
  expect(await t.run(ctx => ctx.db.get(seeded.discoveredJobId))).toMatchObject({ status: 'accepted', stage: 'accepted', pilotScoped: true })
  expect(await t.run(ctx => ctx.db.get(seeded.fallbackJobId))).toMatchObject({ status: 'running', stage: 'preparing' })
  expect(await t.run(ctx => ctx.db.get(seeded.pilotTaskId))).toMatchObject({ status: 'pending' })
  expect(await t.run(ctx => ctx.db.get(seeded.fallbackTaskId))).toMatchObject({ status: 'pending' })
})

test('export excludes untagged legacy documents and courses under a provisionedOnly pilot root (#655)', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  await t.run(ctx => ctx.db.insert('learnAssessmentCatalogs', {
    userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
    catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete',
    historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark',
    measurementCapability: { enabled: true },
  }))

  const ordinaryFolderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary export root' })
  const ordinaryDocId = await t.run(ctx => ctx.db.insert('documents', {
    userId, folderId: ordinaryFolderId, filename: 'ordinary-doc.txt', status: 'success', fileSize: 16,
  }))
  const readDocuments = async () => {
    const authorizationId = await authorizeExport(owner)
    return await owner.query(async ctx => {
      const result = await ctx.runQuery(api.dataExport.getUserDataPage, {
        collection: 'documents', authorizationId, paginationOpts: { cursor: null, numItems: 8 },
      })
      const cost = await ctx.meta.getTransactionMetrics()
      return { page: result.page, isDone: result.isDone, ranges: cost.databaseQueries.used, rows: cost.documentsRead.used }
    })
  }
  const baseline = await readDocuments()
  expect(baseline.page.map(doc => doc._id)).toEqual([ordinaryDocId])

  // Provision a pilot space without writing non-root pilot members so provisionedOnly stays true.
  const learningVoidId = (await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'provisioned-export-655' }))!
  const marker = (await t.run(ctx => ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_learningVoidId', q => q.eq('learningVoidId', learningVoidId)).unique()))!
  expect(marker.provisionedOnly).toBe(true)

  // Registered document and course mutations refuse the provisioned pilot folder (legacy untagged rows are unreachable via registered functions).
  await expect(owner.mutation(api.documents.createDocumentFromText, {
    folderId: marker.folderId, filename: 'blocked.txt', text: 'Should not create under pilot root',
  })).rejects.toThrow('pilot_space_generation_off')
  await expect(owner.mutation(api.courses.create, {
    folderId: marker.folderId, title: 'Blocked course', sourceType: 'web-only',
  })).rejects.toThrow('pilot_space_generation_off')

  // Seed synthetic untagged legacy document, course, and section under the provisionedOnly pilot root folder.
  await t.run(async ctx => {
    await ctx.db.insert('documents', {
      userId, folderId: marker.folderId, filename: 'legacy-untagged-pilot.txt', status: 'success', fileSize: 16,
    })
    const legacyCourseId = await ctx.db.insert('courses', {
      userId, folderId: marker.folderId, title: 'Legacy untagged pilot course', status: 'ready', sourceType: 'web-only',
      sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady', outlineSections: [], completedSectionCount: 0,
      totalSectionCount: 1, webSearchEnabled: false, createdAt: now, updatedAt: now,
    })
    await ctx.db.insert('courseSections', {
      userId, courseId: legacyCourseId, order: 0, title: 'Legacy untagged pilot section',
      knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
    })
  })
  expect((await t.run(ctx => ctx.db.get(marker._id)))?.provisionedOnly).toBe(true)

  // Ordinary documents export with exact baseline ranges; untagged legacy pilot rows under the provisioned root are excluded.
  const exportedDocs = await readDocuments()
  expect(exportedDocs.page).toEqual(baseline.page)
  expect(exportedDocs.isDone).toBe(true)
  expect(exportedDocs.ranges).toBe(baseline.ranges)

  const authorizationId = await authorizeExport(owner)
  const exportedCourses = await owner.query(api.dataExport.getUserDataPage, {
    collection: 'courses', authorizationId, paginationOpts: { cursor: null, numItems: 8 },
  })
  expect(exportedCourses.page).toEqual([])
  const exportedSections = await owner.query(api.dataExport.getUserDataPage, {
    collection: 'courseSections', authorizationId, paginationOpts: { cursor: null, numItems: 8 },
  })
  expect(exportedSections.page).toEqual([])
})

test('export reuses verified course scope after pilot publication and invalidates fail-closed when pilot courses change (#670)', async () => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  await t.run(ctx => ctx.db.insert('learnAssessmentCatalogs', {
    userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
    catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete',
    historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark',
    measurementCapability: { enabled: true },
  }))

  const ordinaryFolderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary course folder' })
  const ordinaryCourseId = await t.run(async ctx => {
    const courseId = await ctx.db.insert('courses', {
      userId, folderId: ordinaryFolderId, title: 'Ordinary course', status: 'ready', sourceType: 'web-only',
      sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady', outlineSections: [], completedSectionCount: 0,
      totalSectionCount: 9, webSearchEnabled: false, createdAt: now, updatedAt: now,
    })
    for (let order = 0; order < 9; order++) {
      await ctx.db.insert('courseSections', {
        userId, courseId, order, title: `Ordinary section ${order}`,
        knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
      })
    }
    await ctx.db.insert('folders', { userId, name: 'Newer empty folder', documentCount: 0 })
    return courseId
  })

  const readSectionPages = async (authorizationId: Id<'learnAssessmentExposures'>) => {
    const pages: Array<{ page: Array<{ _id: string, courseId?: string }>, isDone: boolean, continueCursor: string, ranges: number, rows: number }> = []
    let cursor: string | null = null
    while (true) {
      const page = await owner.query(async ctx => {
        const result = await ctx.runQuery(api.dataExport.getUserDataPage, {
          collection: 'courseSections', authorizationId, paginationOpts: { cursor, numItems: 8 },
        })
        const metrics = await ctx.meta.getTransactionMetrics()
        const rows = (result.page as Array<{ _id: string, courseId?: string }>).map(row => ({ _id: row._id, courseId: row.courseId }))
        return { page: rows, isDone: result.isDone, continueCursor: result.continueCursor, ranges: metrics.databaseQueries.used, rows: metrics.documentsRead.used }
      })
      pages.push(page)
      if (page.isDone) break
      cursor = page.continueCursor
    }
    return pages
  }

  policy.enabled = false
  const ordinaryAuth = await authorizeExport(owner)
  const baselinePages = await readSectionPages(ordinaryAuth)
  expect(baselinePages).toHaveLength(2)

  // Provision and publish the Canvas manifest, then roll back capabilities.
  policy.enabled = true
  const learningVoidId = (await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'published-export-670' }))!
  const marker = (await t.run(ctx => ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_learningVoidId', q => q.eq('learningVoidId', learningVoidId)).unique()))!
  expect(await t.mutation(internal.learnV2PilotSpaces.publishCanvasManifest, { learningVoidId })).toBeTruthy()
  expect((await t.run(ctx => ctx.db.get(marker._id)))?.provisionedOnly).toBeUndefined()
  policy.enabled = false

  // Section pages reuse verified scope from the receipt with exact ordinary page costs (no per-page scope re-resolution).
  const publishedAuth = await authorizeExport(owner)
  const publishedPages = await readSectionPages(publishedAuth)
  expect(publishedPages.map(p => ({ ranges: p.ranges, rows: p.rows, ids: p.page.map(row => row._id) })))
    .toEqual(baselinePages.map(p => ({ ranges: p.ranges, rows: p.rows, ids: p.page.map(row => row._id) })))

  // Fail-closed invalidation when an existing course is patched into the pilot folder mid-export.
  await t.run(ctx => ctx.db.patch(ordinaryCourseId, { folderId: marker.folderId }))
  await expect(owner.query(api.dataExport.getUserDataPage, {
    collection: 'courseSections', authorizationId: publishedAuth, paginationOpts: { cursor: null, numItems: 8 },
  })).rejects.toThrow('Export authorization unavailable')

  // Re-authorizing does not reuse the verified receipt and excludes all untagged sections of the pilot-root course.
  const refreshedAuth = await authorizeExport(owner)
  expect(refreshedAuth).not.toBe(publishedAuth)
  expect((await readSectionPages(refreshedAuth)).flatMap(p => p.page)).toEqual([])

  // Moving the course back to the ordinary folder and inserting a separate tagged pilot course with untagged sections
  // also excludes only the pilot course's sections.
  await t.run(async ctx => {
    await ctx.db.patch(ordinaryCourseId, { folderId: ordinaryFolderId })
    const pilotCourseId = await ctx.db.insert('courses', {
      userId, folderId: ordinaryFolderId, pilotScoped: true, title: 'Tagged pilot course', status: 'ready', sourceType: 'web-only',
      sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady', outlineSections: [], completedSectionCount: 0,
      totalSectionCount: 1, webSearchEnabled: false, createdAt: now, updatedAt: now,
    })
    await ctx.db.insert('courseSections', {
      userId, courseId: pilotCourseId, order: 0, title: 'Untagged section under tagged pilot course',
      knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
    })
  })
  const mixedAuth = await authorizeExport(owner)
  const mixedSections = (await readSectionPages(mixedAuth)).flatMap(p => p.page)
  expect(mixedSections).toHaveLength(9)
  expect(mixedSections.every(section => section.courseId === ordinaryCourseId)).toBe(true)
})

test('mid-export course scope stays fail-closed for ordinary pilotScoped patches, multi-course owners, and pilot retirement (#670)', async () => {
  // 1) P1-1: Ordinary owner (no pilot marker) whose course is patched pilotScoped: true mid-export fails closed.
  {
    const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary single-course folder' })
    const courseId = await t.run(async ctx => {
      const id = await ctx.db.insert('courses', {
        userId, folderId, title: 'Ordinary C1', status: 'ready', sourceType: 'web-only',
        sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady', outlineSections: [], completedSectionCount: 0,
        totalSectionCount: 1, webSearchEnabled: false, createdAt: now, updatedAt: now,
      })
      await ctx.db.insert('courseSections', {
        userId, courseId: id, order: 0, title: 'C1 untagged section',
        knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
      })
      return id
    })
    policy.enabled = false
    const ordinaryAuth = await authorizeExport(owner)
    await t.run(ctx => ctx.db.patch(courseId, { pilotScoped: true }))
    await expect(owner.query(api.dataExport.getUserDataPage, {
      collection: 'courseSections', authorizationId: ordinaryAuth, paginationOpts: { cursor: null, numItems: 8 },
    })).rejects.toThrow('Export authorization unavailable')
  }

  // 2) P1-2a: Multi-course owner (older courseA + newer courseB) with published pilot never fails open on mid-export patches to courseA.
  {
    const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await t.run(ctx => ctx.db.insert('learnAssessmentCatalogs', {
      userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
      catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark',
      measurementCapability: { enabled: true },
    }))
    const ordinaryFolderId = await owner.mutation(api.folders.createFolder, { name: 'Multi-course folder' })
    const { courseA, courseB, secB } = await t.run(async ctx => {
      const baseCourse = {
        userId, folderId: ordinaryFolderId, status: 'ready' as const, sourceType: 'web-only' as const,
        sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady' as const, outlineSections: [],
        completedSectionCount: 0, totalSectionCount: 1, webSearchEnabled: false, createdAt: now, updatedAt: now,
      }
      const courseA = await ctx.db.insert('courses', { ...baseCourse, title: 'Older course A' })
      await ctx.db.insert('courseSections', {
        userId, courseId: courseA, order: 0, title: 'Section A',
        knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
      })
      const courseB = await ctx.db.insert('courses', { ...baseCourse, title: 'Newer course B' })
      const secB = await ctx.db.insert('courseSections', {
        userId, courseId: courseB, order: 0, title: 'Section B',
        knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
      })
      return { courseA, courseB, secB }
    })
    policy.enabled = true
    const learningVoidId = (await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'multi-course-export-670' }))!
    const marker = (await t.run(ctx => ctx.db.query('learnPilotFolderTombstones')
      .withIndex('by_learningVoidId', q => q.eq('learningVoidId', learningVoidId)).unique()))!
    expect(await t.mutation(internal.learnV2PilotSpaces.publishCanvasManifest, { learningVoidId })).toBeTruthy()
    policy.enabled = false

    const multiAuth = await authorizeExport(owner)
    const receipt = await t.run(ctx => ctx.db.get(multiAuth))
    expect(receipt?.archivePilotPartition).toBeUndefined()

    // Patch older courseA into the pilot folder mid-export while newer courseB remains latest.
    await t.run(ctx => ctx.db.patch(courseA, { folderId: marker.folderId }))
    const afterFolderMove = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'courseSections', authorizationId: multiAuth, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect((afterFolderMove.page as Array<{ _id: string, courseId?: string }>).map(row => ({ _id: row._id, courseId: row.courseId })))
      .toEqual([{ _id: secB, courseId: courseB }])

    // Restore courseA folder and patch older courseA to pilotScoped: true mid-export.
    await t.run(ctx => ctx.db.patch(courseA, { folderId: ordinaryFolderId, pilotScoped: true }))
    const afterPilotTag = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'courseSections', authorizationId: multiAuth, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect((afterPilotTag.page as Array<{ _id: string, courseId?: string }>).map(row => ({ _id: row._id, courseId: row.courseId })))
      .toEqual([{ _id: secB, courseId: courseB }])
  }

  // 3) P1-2b: Mid-export startPilotRetirement invalidates granted verified-course-scope receipts so retiring sections never leak.
  {
    const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await t.run(ctx => ctx.db.insert('learnAssessmentCatalogs', {
      userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
      catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark',
      measurementCapability: { enabled: true },
    }))
    policy.enabled = true
    const learningVoidId = (await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'retire-mid-export-670' }))!
    const marker = (await t.run(ctx => ctx.db.query('learnPilotFolderTombstones')
      .withIndex('by_learningVoidId', q => q.eq('learningVoidId', learningVoidId)).unique()))!
    expect(await t.mutation(internal.learnV2PilotSpaces.publishCanvasManifest, { learningVoidId })).toBeTruthy()
    const { childCourseId } = await t.run(async ctx => {
      const childFolder = await ctx.db.insert('folders', { userId, parentId: marker.folderId, name: 'Pilot child folder', documentCount: 0 })
      const childCourseId = await ctx.db.insert('courses', {
        userId, folderId: childFolder, title: 'Legacy child-folder course', status: 'ready', sourceType: 'web-only',
        sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady', outlineSections: [], completedSectionCount: 0,
        totalSectionCount: 1, webSearchEnabled: false, createdAt: now, updatedAt: now,
      })
      await ctx.db.insert('courseSections', {
        userId, courseId: childCourseId, order: 0, title: 'Legacy child section',
        knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
      })
      return { childCourseId }
    })
    policy.enabled = false

    const inFlightAuth = await authorizeExport(owner)
    expect((await t.run(ctx => ctx.db.get(inFlightAuth)))?.archivePilotPartition).toBe(true)

    // Start pilot retirement mid-export; cached receipt immediately drops verified course scope.
    await owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    expect((await t.run(ctx => ctx.db.get(inFlightAuth)))?.archivePilotPartition).toBeUndefined()

    // Run discovery until the child-folder course is tagged/staged (before deletion).
    let staged = false
    for (let step = 0; step < 200; step++) {
      await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId })
      const member = await t.run(ctx => ctx.db.query('learnPilotRetirementRows')
        .withIndex('by_markerId_and_table_and_rowId', q =>
          q.eq('markerId', marker._id).eq('table', 'courses').eq('rowId', childCourseId))
        .first())
      if (member) {
        staged = true
        break
      }
    }
    expect(staged).toBe(true)
    const exportedSections = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'courseSections', authorizationId: inFlightAuth, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedSections.page).toEqual([])
  }

  // 4) Document-scoped export authorization succeeds for ordinary downloads even with an ordinary section and newer pilotScoped course.
  {
    const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await t.run(ctx => ctx.db.insert('learnAssessmentCatalogs', {
      userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
      catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark',
      measurementCapability: { enabled: true },
    }))
    const ordinaryFolderId = await owner.mutation(api.folders.createFolder, { name: 'Document export folder' })
    const { documentId } = await t.run(async ctx => {
      const fileId = await ctx.storage.store(new Blob(['ordinary document bytes']))
      const documentId = await ctx.db.insert('documents', {
        userId, folderId: ordinaryFolderId, filename: 'ordinary-notes.txt', status: 'success', fileSize: 23, fileId,
      })
      const baseCourse = {
        userId, folderId: ordinaryFolderId, status: 'ready' as const, sourceType: 'web-only' as const,
        sourceConfidence: { docCount: 0, webPercent: 100 }, pace: 'steady' as const, outlineSections: [],
        completedSectionCount: 0, totalSectionCount: 1, webSearchEnabled: false, createdAt: now, updatedAt: now,
      }
      const ordinaryCourse = await ctx.db.insert('courses', { ...baseCourse, title: 'Ordinary course' })
      await ctx.db.insert('courseSections', {
        userId, courseId: ordinaryCourse, order: 0, title: 'Ordinary section',
        knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [],
      })
      await ctx.db.insert('courses', { ...baseCourse, title: 'Newer pilot course', pilotScoped: true })
      return { documentId }
    })
    policy.enabled = true
    const learningVoidId = (await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'doc-scoped-export-670' }))!
    expect(await t.mutation(internal.learnV2PilotSpaces.publishCanvasManifest, { learningVoidId })).toBeTruthy()
    policy.enabled = false

    const auth = await owner.mutation(api.dataExport.authorizePersonalExport, { documentId })
    expect(auth.done).toBe(true)
    const download = await owner.query(api.dataExport.getDocumentDownloadUrl, { documentId, authorizationId: auth.authorizationId })
    expect(download).toMatchObject({ filename: 'ordinary-notes.txt', url: expect.any(String) })
    await expect(owner.query(api.dataExport.getUserDataPage, {
      collection: 'courseSections', authorizationId: auth.authorizationId, paginationOpts: { cursor: null, numItems: 8 },
    })).rejects.toThrow('Export authorization unavailable')
  }
})

test.each([true, false] as const)(
  'registered publishPilotLesson (teachFirst=%s) commits every instructional novelty proof bound to final pilot catalogue revision and live corpus digest, and subsequent drift invalidates them (#850)',
  async (teachFirst) => {
    const f = await pilot(false, 'ABC', teachFirst)
    if (!teachFirst) {
      await f.reserve()
      await f.publish()
    }

    // Immediately after publishPilotLesson commits, EVERY newly created instructional novelty proof
    // MUST match the final committed pilot catalogue revision and exact live pilot partition corpus digest.
    const committed = await f.t.run(async (ctx) => {
      const ownerCatalog = (await ctx.db.get(f.graph.catalogId))!
      const pilotVoid = (await ctx.db.get(f.graph.learningVoidId))!
      const pilotCatalog = publicationCatalog(ownerCatalog, pilotVoid)
      const cases = await ctx.db.query('learnAssessmentCases')
        .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', userId).eq('pilotSpaceId', f.graph.learningVoidId))
        .take(64)
      const instructionalCases = cases.filter(row => row.usageClass === 'instructional')
      const validations = await Promise.all(instructionalCases.map(row => ctx.db.get(row.identityValidationId!)))
      const liveCorpus = await readMeasurementCorpusDigestForCatalog(ctx, userId, pilotCatalog, f.graph.learningVoidId)
      if (liveCorpus.status !== 'ok') throw new Error('Expected ok pilot corpus digest')
      const expectedHarnessDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: liveCorpus.digest })
      const expectedSubjectDigests = await Promise.all(instructionalCases.map(row =>
        measurementDigest({ scenarioFingerprint: row.scenarioFingerprint, solutionFingerprint: row.solutionFingerprint })))
      return {
        pilotCatalog,
        instructionalCases,
        validations,
        liveCorpusDigest: liveCorpus.digest,
        expectedHarnessDigest,
        expectedSubjectDigests,
      }
    })

    expect(committed.instructionalCases).toHaveLength(12)
    expect(committed.pilotCatalog.catalogRevision).toBe(teachFirst ? 2 : 3)
    for (const [idx, validation] of committed.validations.entries()) {
      expect(validation).toMatchObject({
        reasonCode: 'instructional_holdout_checked',
        decision: 'pass',
        check: 'same_case_novelty',
        comparedCatalogRevision: committed.pilotCatalog.catalogRevision,
        corpusDigest: committed.liveCorpusDigest,
        harnessArtifactDigest: committed.expectedHarnessDigest,
        subjectDigest: committed.expectedSubjectDigests[idx],
        coverageWatermark: committed.pilotCatalog.historyCoverageWatermark,
        validatorVersion: measurementItemAdapters.version,
        promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      })
    }

    // Negative control 1: mutating the pilot partition corpus (without bumping revision) invalidates every proof's corpusDigest.
    const afterCorpusDrift = await f.t.run(async (ctx) => {
      const fp = await normalizedInstructionalCaseFingerprints('Subsequent pilot corpus case.', 'Subsequent pilot corpus case.')
      await ctx.db.insert('learnAssessmentCases', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now + 100,
        pilotSpaceId: f.graph.learningVoidId,
        caseKey: `pilot-drift:${String(teachFirst)}`,
        ...fp,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const ownerCatalog = (await ctx.db.get(f.graph.catalogId))!
      const pilotVoid = (await ctx.db.get(f.graph.learningVoidId))!
      const pilotCatalog = publicationCatalog(ownerCatalog, pilotVoid)
      const driftedCorpus = await readMeasurementCorpusDigestForCatalog(ctx, userId, pilotCatalog, f.graph.learningVoidId)
      if (driftedCorpus.status !== 'ok') throw new Error('Expected ok pilot corpus digest')
      return driftedCorpus.digest
    })
    expect(afterCorpusDrift).not.toBe(committed.liveCorpusDigest)
    expect(committed.validations.every(val => val!.corpusDigest !== afterCorpusDrift)).toBe(true)

    // Negative control 2: subsequent pilot catalogue revision advance invalidates every proof's comparedCatalogRevision.
    const afterRevisionBump = await f.t.run(async (ctx) => {
      const pilotVoid = (await ctx.db.get(f.graph.learningVoidId))!
      const nextRevision = (pilotVoid.pilotCatalogRevision ?? 1) + 1
      await ctx.db.patch(f.graph.learningVoidId, { pilotCatalogRevision: nextRevision })
      return nextRevision
    })
    expect(committed.validations.every(val => val!.comparedCatalogRevision !== afterRevisionBump)).toBe(true)
  },
)
