/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { getFunctionName, makeFunctionReference } from 'convex/server'
import { getDocumentSize } from 'convex/values'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { action, type ActionCtx, type MutationCtx, type QueryCtx } from './_generated/server'
import schema from './schema'
import crons from './crons'
import baseline from '../tests/fixtures/c4-off-parity/c5-dev-427bd0fa.json'
import wideDev from '../tests/fixtures/c4-off-parity/c5-wide-dev-fd9e49f9.json'
import storedWorkDev from '../tests/fixtures/c4-off-parity/c5-stored-work-dev-24532072.json'
import startedReflowDev from '../tests/fixtures/c4-off-parity/c5-started-reflow-dev-640baa23.json'
import staleScoringDev from '../tests/fixtures/c4-off-parity/c5-stale-scoring-dev-89c4fee7.json'
import { reflows as devReflows } from '../tests/fixtures/c4-off-parity/c5-state-dev-24532072.json'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { seedFixedCheckPlan, seedPreDeferralReflow } from '../tests/fixtures/learn-v2-fixed-check-plan'
import { restoreDevState } from '../tests/fixtures/c4-off-parity/pre-upgrade-state'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'

const rollout = vi.hoisted(() => ({ responses: false, delivery: false, enrollment: false }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { scoring: false, reports: false, todayCanvasChecks: false,
    get responses() { return rollout.responses }, get delivery() { return rollout.delivery }, get enrollment() { return rollout.enrollment } } }
})
vi.mock('../shared/learn-phase-e-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return { ...original, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: { conceptIdentity: false, fsrsReviewClock: false, masteryLadder: false, learnerModel: false, learnerBriefModelContext: false, proofOfLearningUi: false } }
})
vi.mock('../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
})
vi.mock('./lib/learnV2TeachingEpochRegistry', async importOriginal => {
  const original = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))

const pin = '427bd0fa7f0542732a6597f89da89763d7faf57f'
const modules = import.meta.glob('./**/*.ts')
const userId = 'https://auth.example|c5-off-parity'
const captureRound19Dev = import.meta.env.C5_R19_DEV_CAPTURE === '24532072'
const contract = { version: 'learn-v2.assessment.v1' as const, kind: 'machine_checkable' as const, responseFormat: 'short_text' as const,
  instructions: 'Apply the source rule.', passingScorePercent: 80 as const, criteria: [{ key: 'rule', description: 'Apply the rule correctly.', weightPercent: 100 }] }

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_001); vi.stubEnv('LEARN_V2_ENABLED', 'true') })
afterEach(() => { Object.assign(rollout, { responses: false, delivery: false, enrollment: false }); vi.useRealTimers(); vi.unstubAllEnvs() })

// Reviewed #828 keys (Learn Standard #20): pinned dev baseline 427bd0fa included
// `assessmentRubricSnapshot` via object spread on learner-facing sessionContent
// projections. Stripping only that field verifies every remaining field matches dev verbatim.
const reviewed828PinnedKeys = new Set([
  'retained.delivery.false',
  'retained.delivery.true',
  'retained.read.false',
  'retained.read.true',
  'today.delivery.false',
  'today.delivery.true',
  'today.read.false',
  'today.read.ready.false',
  'today.read.ready.true',
  'today.read.true',
])

function stripReviewed828PinnedRubric(key: string, expected: unknown): unknown {
  if (!reviewed828PinnedKeys.has(key) || !expected || typeof expected !== 'object') return expected
  const record = expected as Record<string, unknown>
  if ('assessmentRubricSnapshot' in record) {
    const { assessmentRubricSnapshot: _stripped, ...rest } = record
    return rest
  }
  if (record.value && typeof record.value === 'object' && 'assessmentRubricSnapshot' in (record.value as Record<string, unknown>)) {
    const { assessmentRubricSnapshot: _stripped, ...rest } = record.value as Record<string, unknown>
    return { ...record, value: rest }
  }
  throw new Error(`Expected pinned baseline ${key} to include assessmentRubricSnapshot`)
}

// Reviewed #833 keys (Learn Standard #20): pinned dev baseline 427bd0fa included
// rubric criterion keys/descriptions in `feedback.criterionResults` on mastery replay.
// Clearing only `feedback.criterionResults` verifies every remaining field matches dev verbatim.
const reviewed833PinnedKeys = new Set([
  'feedback.legacy',
  'feedback.persisted',
])

function adaptReviewedPinnedBaseline(key: string, expected: unknown): unknown {
  const after828 = stripReviewed828PinnedRubric(key, expected)
  if (!reviewed833PinnedKeys.has(key) || !after828 || typeof after828 !== 'object') return after828
  const record = after828 as Record<string, unknown>
  if (record.feedback && typeof record.feedback === 'object') {
    const feedback = record.feedback as Record<string, unknown>
    if (Array.isArray(feedback.criterionResults) && feedback.criterionResults.length > 0) {
      return { ...record, feedback: { ...feedback, criterionResults: [] } }
    }
  }
  throw new Error(`Expected pinned baseline ${key} to include non-empty feedback.criterionResults`)
}

function expectPinned(key: string, value: unknown) {
  const serialized: unknown = JSON.parse(JSON.stringify(value))
  if (import.meta.env.C5_RECORD_DEV === pin) console.log(`C5_DEV_FIXTURE ${JSON.stringify({ key, value: serialized })}`)
  else {
    expect(Object.hasOwn(baseline, key), `Missing pinned dev fixture: ${key}`).toBe(true)
    if (reviewed828PinnedKeys.has(key)) {
      expect(JSON.stringify(serialized), `${key} must not disclose assessmentRubricSnapshot`).not.toContain('assessmentRubricSnapshot')
    }
    if (reviewed833PinnedKeys.has(key)) {
      const feedbackObj = (serialized as { feedback?: { criterionResults?: unknown[] } } | null)?.feedback
      expect(feedbackObj?.criterionResults, `${key} must not disclose rubric criterionResults`).toEqual([])
      expect(JSON.stringify(serialized), `${key} must not disclose rubric criterion description`).not.toContain('Apply the rule correctly.')
    }
    expect(serialized).toEqual(adaptReviewedPinnedBaseline(key, (baseline as Record<string, unknown>)[key]))
  }
}

async function fixture(placementKind: 'learning' | 'retained_review' = 'learning', started = true, transactionLimits = false, registeredModules = modules) {
  const t = convexTest({ schema, modules: registeredModules, transactionLimits })
  const owner = t.withIdentity({ tokenIdentifier: userId })
  const ids = await t.run(async ctx => {
    const now = Date.now()
    await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Learner', learnV2Entitlement: { enabled: true, updatedAt: now } })
    const folderId = await ctx.db.insert('folders', { userId, name: 'Sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Capability', status: 'active', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Apply a rule', depth: 'working', assessmentContract: contract })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: now })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: started ? 'in_progress' : 'ready', revision: 1, scheduledStartAt: now, timezone: 'UTC', placementKind })
    const sessionContentId = await ctx.db.insert('sessionContent', { userId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published', assessmentRubricSnapshot: JSON.stringify(contract), createdAt: now, publishedAt: now })
    if (started) await ctx.db.patch(studySessionId, { startedSessionContentId: sessionContentId, startedSessionContentRevision: 1 })
    for (const [index, kind] of ['worked_example', 'faded_example', 'transfer_challenge'].entries()) {
      await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId, order: index, kind: kind as 'worked_example' | 'faded_example' | 'transfer_challenge', content: `Teaching ${kind}` })
    }
    return { learningVoidId, blueprintRevisionId, objectiveId, studyPlanId, studyPlanRevisionId, studySessionId, sessionContentId }
  })
  return { t, owner, ids }
}

test.each(['today', 'hub', 'mission', 'currentMission', 'missionDelivery', 'currentMissionDelivery'] as const)(
  'off-state %s matches current dev at sixteen maximum-width ordinary sessions', async surface => {
  const f = await fixture('learning', false, true)
  const now = Date.now()
  await f.t.run(async ctx => {
    await ctx.db.patch(f.ids.studySessionId, { status: 'planned' })
    for (let index = 1; index < 16; index++) await ctx.db.insert('studySessions', {
      userId, studyPlanRevisionId: f.ids.studyPlanRevisionId, primaryObjectiveId: f.ids.objectiveId,
      status: 'planned', revision: 1, scheduledStartAt: now + index,
    })
  })
  const sessions = await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_status_and_scheduledStartAt', q =>
    q.eq('userId', userId).eq('status', 'planned')).take(16))
  for (const row of sessions) await f.t.run(ctx => ctx.db.patch(row._id, { auditReasonCode: 'x'.repeat(990 * 1024) }))
  const query = {
    today: () => f.owner.query(async ctx => ({
      value: await ctx.runQuery(api.learnV2Today.getToday, {}), metrics: await ctx.meta.getTransactionMetrics(),
    })),
    hub: () => f.owner.query(async ctx => ({
      value: await ctx.runQuery(api.learnV2Journey.listHub, {}), metrics: await ctx.meta.getTransactionMetrics(),
    })),
    mission: () => f.owner.query(async ctx => ({
      value: await ctx.runQuery(api.learnV2Journey.getMission, { learningVoidId: f.ids.learningVoidId }),
      metrics: await ctx.meta.getTransactionMetrics(),
    })),
    currentMission: () => f.owner.query(async ctx => ({
      value: await ctx.runQuery(api.learnV2Journey.getCurrentMission, {}), metrics: await ctx.meta.getTransactionMetrics(),
    })),
    missionDelivery: () => f.owner.mutation(async ctx => ({
      value: await ctx.runMutation(api.learnV2Journey.getMissionDelivery, {
        learningVoidId: f.ids.learningVoidId, idempotencyKey: 'wide_mission_delivery_12345',
      }), metrics: await ctx.meta.getTransactionMetrics(),
    })),
    currentMissionDelivery: () => f.owner.mutation(async ctx => ({
      value: await ctx.runMutation(api.learnV2Journey.getCurrentMissionDelivery, {
        idempotencyKey: 'wide_current_mission_delivery_12345',
      }), metrics: await ctx.meta.getTransactionMetrics(),
    })),
  }
  const after = await query[surface]()
  expect(after.metrics.bytesRead.used).toBeGreaterThan(15 * 1024 * 1024)
  expect(after.metrics.bytesRead.remaining).toBeGreaterThan(0)
  const digest = await privacyDigest(JSON.parse(JSON.stringify(after.value)))
  if (import.meta.env.C5_WIDE_DEV_CAPTURE === 'fd9e49f9') console.info('C5_WIDE_DEV', surface, digest)
  else expect(digest).toBe(wideDev[surface])
  const reads = {
    today: [16_259_032, 129, 135], hub: [16_227_072, 24, 12], mission: [16_228_169, 26, 24],
    currentMission: [16_228_467, 27, 25], missionDelivery: [16_228_169, 26, 24], currentMissionDelivery: [16_228_467, 27, 25],
  }
  expect([after.metrics.bytesRead.used, after.metrics.documentsRead.used, after.metrics.databaseQueries.used]).toEqual(reads[surface])
}, 30_000)

test.each(['addressed', 'bulk'] as const)('responses-off %s expiry matches dev outputs and reads', async scope => {
  const f = await fixture('learning', false, true)
  const now = Date.now()
  const expired = await f.t.run(async ctx => {
    await ctx.db.patch(f.ids.studySessionId, { scheduledStartAt: now - 60_000, scheduledEndAt: now - 1 })
    const planned = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.ids.studyPlanRevisionId, primaryObjectiveId: f.ids.objectiveId,
      status: 'planned', revision: 1, scheduledStartAt: now - 20_000, scheduledEndAt: now - 2 })
    return [f.ids.studySessionId, planned]
  })
  const { value, metrics } = await f.owner.mutation(async ctx => ({
    value: scope === 'addressed' ? await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, {
      studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'dev_parity_addressed_expiry',
    }) : await ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, {
      learningVoidId: f.ids.learningVoidId, idempotencyKey: 'dev_parity_bulk_expiry',
    }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(value).toEqual(scope === 'addressed' ? { _id: f.ids.studySessionId, status: 'missed', revision: 2 } : { missedSessionIds: expired })
  const reads = { addressed: [1_908, 7, 8], bulk: [2_502, 9, 8] }
  expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used]).toEqual(reads[scope])
  expect(metrics.functionsScheduled.used).toBe(0)
})

test('responses-off ordinary unavailable delivery matches dev outputs and reads', async () => {
  const f = await fixture('learning', false, true)
  await f.t.run(ctx => ctx.db.patch(f.ids.studySessionId, { status: 'planned' }))
  const { value, metrics } = await f.owner.mutation(async ctx => ({
    value: await ctx.runMutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: f.ids.studySessionId, idempotencyKey: 'dev_parity_unavailable_delivery',
    }), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(value).toEqual({ admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' }, value: null })
  expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used]).toEqual([489, 2, 3])
  expect(metrics.functionsScheduled.used).toBe(0)
})

test.each(['admitHelp', 'deliverHelp'] as const)('two responses-off scoped %s calls match dev reads', async route => {
  const f = await fixture('learning', false, true)
  for (const attempt of [0, 1]) {
    const { value, metrics } = await f.owner.mutation(async ctx => ({
      value: await ctx.runMutation(api.learnV2Assistance[route], { version: 'learn-v2.help-admission.v1', kind: 'chat',
        idempotencyKey: `ordinary_scoped_help_${attempt}_12345`,
        scope: { references: [{ kind: 'learning_void', id: f.ids.learningVoidId }] } }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(value).toEqual({ version: 'learn-v2.help-admission.v1', status: 'ordinary' })
    expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used,
      metrics.documentsWritten.used, metrics.functionsScheduled.used]).toEqual([0, 0, 3, 0, 0])
  }
})

async function legacyCheckFixture() {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity({ tokenIdentifier: userId })
  const check = await t.run(async ctx => {
    const now = Date.now()
    await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Learner', learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
    const f = await seedMeasurementStorage(ctx, userId)
    const assessmentOpportunityId = f.rows.learnAssessmentOpportunities
    const assignmentId = f.rows.learnMeasurementAssignments
    const { studyPlanId, studyPlanRevisionId, sessionContentId } = f.scope.contextPins
    const closeAt = now - 1
    const openAt = closeAt - 60_000
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    await ctx.db.patch(f.studySessionId, { assessmentOpportunityId, assessmentPurpose: 'measurement_delayed',
      schedulerVersion: 'learn-v2.delayed-delivery.v1', scheduledStartAt: openAt, scheduledEndAt: closeAt })
    await ctx.db.patch(sessionContentId, { studyPlanRevisionId, blueprintRevisionId: f.scope.blueprintRevisionId,
      objectiveId: f.scope.objectiveId, assessmentOpportunityId, assessmentPurpose: 'measurement_delayed' })
    await ctx.db.patch(assessmentOpportunityId, { phase: 'ready', submissionId: undefined, deliveryGrantId: undefined,
      horizonDays: 7, dueAt: openAt, openAt, closeAt, purpose: { kind: 'measurement_delayed', assignmentId, horizonDays: 7,
        clock: { protocolVersion: 'protocol.fixture', schedulingPolicyVersion: 'schedule.fixture', anchorKind: 'sealed_cold', anchorEventId: 'fixture-cold',
          anchorAt: openAt - 7 * 86_400_000, horizonDays: 7, timezone: 'UTC', dueLocalDate: new Date(openAt).toISOString().slice(0, 10), dueAt: openAt, openAt, closeAt } } })
    return { assessmentOpportunityId, studySessionId: f.studySessionId, learningVoidId: f.learningVoidId, threadId: f.threadId }
  })
  return { owner, ...check }
}

test.each(['preparation', 'acceptance', 'terminalization', 'grant', 'document move', 'document indexing', 'Void archival'] as const)(
  'ordinary %s with capabilities off matches current dev', async route => {
    const f = await fixture('learning', false, true)
    const result = route === 'terminalization' || route === 'grant' ? await (async () => {
      const legacy = await legacyCheckFixture()
      return await legacy.owner.mutation(async ctx => ({ value: route === 'terminalization' ? await ctx.runMutation(api.learnV2Responses.terminalizeResponse, {
        version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: legacy.assessmentOpportunityId }, expectedRevision: 1,
        reason: 'abandoned', idempotencyKey: 'parity_legacy_terminalization_12345',
      }) : await ctx.runMutation(api.learnV2Assessments.grantAssessmentDelivery, {
        version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: legacy.assessmentOpportunityId, expectedRevision: 1,
        idempotencyKey: 'parity_legacy_grant_12345',
      }), metrics: await ctx.meta.getTransactionMetrics() }))
    })() : await (async () => {
      if (route === 'preparation') await f.t.run(async ctx => {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
        await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
      })
      if (route === 'acceptance') await f.t.run(async ctx => {
        await ctx.db.patch(f.ids.learningVoidId, { status: 'plan_review' })
        await ctx.db.delete(f.ids.studyPlanId)
        await ctx.db.delete(f.ids.studyPlanRevisionId)
        await ctx.db.delete(f.ids.studySessionId)
      })
      if (route === 'acceptance') await restoreDevState(f.t.run, 'preview')
      const preview = route === 'acceptance' ? await f.t.run(ctx => ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_learningVoidId_and_status', q =>
        q.eq('userId', userId).eq('learningVoidId', f.ids.learningVoidId).eq('status', 'draft')).unique()) : null
      const document = route.startsWith('document') ? await f.t.run(async ctx => {
        const folderId = (await ctx.db.get(f.ids.learningVoidId))!.folderId
        const destinationFolderId = await ctx.db.insert('folders', { userId, name: 'Moved sources', documentCount: 0 })
        const id = await ctx.db.insert('documents', { userId, folderId, filename: 'Source.txt', fileSize: 1,
          status: route === 'document move' ? 'success' : 'processing' })
        return { id, destinationFolderId }
      }) : null
      const measured = await f.owner.mutation(async ctx => {
        const value = route === 'preparation' ? await ctx.runMutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
          studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'parity_ordinary_preparation_12345',
        }) : route === 'acceptance' ? await ctx.runMutation(api.learnV2Plans.acceptPlanPreview, {
          studyPlanRevisionId: preview!._id, expectedVoidRevision: 1, expectedPlanRecordRevision: 1,
          idempotencyKey: 'parity_ordinary_acceptance_12345',
        }) : route === 'document move' ? await ctx.runMutation(api.documents.moveDocument, document!)
          : route === 'document indexing' ? await ctx.runMutation(internal.documents.updateDocumentStatus, {
            id: document!.id, status: 'indexing', ...(import.meta.env.C5_R18_DEV_CAPTURE === '24532072' ? {} : { initialUpload: true as const }),
          })
          : await ctx.runMutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: f.ids.learningVoidId, expectedRevision: 1,
            status: 'archived', idempotencyKey: 'parity_ordinary_archive_12345' })
        return { value, metrics: await ctx.meta.getTransactionMetrics() }
      })
      if (document) expect(await f.t.run(ctx => ctx.db.get(document.id))).toMatchObject({ status: 'indexing',
        ...(route === 'document move' ? { folderId: document.destinationFolderId } : {}) })
      return measured
    })()
    const { value, metrics } = result
    const reads = [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]
    const disabled = { version: LEARN_V2_PUBLIC_API_VERSION, status: 'disabled', reasonCodes: ['disabled'] }
    const expected = {
      preparation: { kind: 'not_admitted', observations: 'no_observations', reasonCode: 'disabled' },
      acceptance: { _id: '00000000010014studyPlanRevisions', recordRevision: 2, sessionCount: 2, status: 'accepted', voidStatus: 'scheduled' },
      terminalization: disabled, grant: disabled,
      'document move': null, 'document indexing': null,
      'Void archival': { _id: f.ids.learningVoidId, activeBlueprintRevisionId: f.ids.blueprintRevisionId, revision: 2, status: 'archived' },
    }
    const devReads = { preparation: [486, 2, 3, 0], acceptance: [11_097, 14, 15, 2], terminalization: [4_977, 9, 12, 0],
      grant: [4_977, 9, 12, 0], 'document move': [992, 6, 4, 1], 'document indexing': [207, 1, 1, 0], 'Void archival': [917, 4, 5, 0] }
    // #656 chains the second initial session-content job via two learnJobs patches (followUpJobId + fallbackScheduledId).
    const reviewed656AcceptancePatchReads = route === 'acceptance' ? [1_794, 2, 0, 0] : [0, 0, 0, 0]
    expect(value).toEqual(expected[route])
    if (route === 'document indexing') expect(metrics.documentsWritten.used).toBe(1)
    if (import.meta.env.C5_R18_DEV_CAPTURE === '24532072') console.info('C5_R18_DEV', route, JSON.stringify({ value, reads }))
    else expect(reads).toEqual(devReads[route].map((count, index) => count + reviewed656AcceptancePatchReads[index]!))
  })

test.each(['assessment', 'assessmentState', 'canvas', 'canvasDelivery', 'legacyAddressedExpiry', 'legacyBulkExpiry'] as const)(
  'responses-off %s matches dev reads without a stored admission', async route => {
    const f = await legacyCheckFixture()
    const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: f.assessmentOpportunityId } as const
    const outcomes = {
      assessment: () => f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Assessments.getAssessment, reference), metrics: await ctx.meta.getTransactionMetrics() })),
      assessmentState: () => f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnV2Assessments.getAssessmentState, reference), metrics: await ctx.meta.getTransactionMetrics() })),
      canvas: () => f.owner.query(async ctx => ({ value: await ctx.runQuery(api.learnAdaptiveCanvas.getCanvas, { threadId: f.threadId }), metrics: await ctx.meta.getTransactionMetrics() })),
      canvasDelivery: () => f.owner.mutation(async ctx => ({ value: await ctx.runMutation(api.learnAdaptiveCanvas.getCanvasDelivery, {
        threadId: f.threadId, idempotencyKey: 'parity_legacy_canvas_delivery_12345',
      }), metrics: await ctx.meta.getTransactionMetrics() })),
      legacyAddressedExpiry: () => f.owner.mutation(async ctx => ({ value: await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, {
        studySessionId: f.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'parity_legacy_addressed_expiry_12345',
      }), metrics: await ctx.meta.getTransactionMetrics() })),
      legacyBulkExpiry: () => f.owner.mutation(async ctx => ({ value: await ctx.runMutation(api.learnV2Plans.markExpiredSessionsMissed, {
        learningVoidId: f.learningVoidId, idempotencyKey: 'parity_legacy_bulk_expiry_12345',
      }), metrics: await ctx.meta.getTransactionMetrics() })),
    }
    const { value, metrics } = await outcomes[route]()
    const disabled = { version: LEARN_V2_PUBLIC_API_VERSION, status: 'disabled', reasonCodes: ['disabled'] }
    const expected = {
      assessment: disabled, assessmentState: disabled, canvas: null,
      canvasDelivery: { admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' }, value: null },
      legacyAddressedExpiry: { _id: f.studySessionId, status: 'missed', revision: 2 }, legacyBulkExpiry: { missedSessionIds: [f.studySessionId] },
    }
    expect(value).toEqual(expected[route])
    const reads = {
      assessment: [4_977, 9, 12], assessmentState: [4_977, 9, 12], canvas: [1_073, 4, 5], canvasDelivery: [1_073, 4, 5],
      legacyAddressedExpiry: [2_046, 7, 8], legacyBulkExpiry: [2_046, 7, 8],
    }
    expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used]).toEqual(reads[route])
  })

test.each([false, true])('ordinary deletion reads and scheduling match dev with responses enabled=%s', async enabled => {
  rollout.responses = enabled
  const dev = {
    document: { documents: 4, ranges: 4, scheduled: 2 }, folder: { documents: 4, ranges: 8, scheduled: 6 },
    void: { documents: 41, ranges: 386, scheduled: 10 }, account: { documents: 42, ranges: 802, scheduled: 16 },
  }
  for (const scope of ['document', 'folder', 'void', 'account'] as const) {
    const deletionFixture = async () => {
      const f = await fixture('learning', false, true)
      const folderId = (await f.t.run(ctx => ctx.db.get(f.ids.learningVoidId)))!.folderId
      const documentId = await f.t.run(ctx => ctx.db.insert('documents', { folderId, userId, filename: 'Source.txt', status: 'processing', fileSize: 1 }))
      return { ...f, folderId, documentId }
    }
    const priorBatches = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const
    const deletionBatchFixture = async (table: 'void' | 'account', batch: number) => {
      const f = await deletionFixture()
      if (table === 'account') {
        await restoreDevState(f.t.run, 'account.false')
        await f.t.run(async ctx => {
          const job = (await ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', userId)).unique())!
          await ctx.db.patch(job._id, { phase: 'learnV2' })
        })
      }
      for (const prior of priorBatches.slice(0, batch)) await restoreDevState(f.t.run, `${table}.batch.${prior}`)
      return f
    }
    const f = await deletionFixture()
    const totals = { documents: 0, ranges: 0, scheduled: 0 }
    const add = (metrics: Awaited<ReturnType<import('./_generated/server').MutationCtx['meta']['getTransactionMetrics']>>) => {
      totals.documents += metrics.documentsRead.used
      totals.ranges += metrics.databaseQueries.used
      totals.scheduled += metrics.functionsScheduled.used
    }
    if (scope === 'document' || scope === 'folder') add(await f.owner.mutation(async ctx => {
      if (scope === 'document') await ctx.runMutation(api.documents.deleteDocument, { id: f.documentId })
      else await ctx.runMutation(api.folders.deleteFolder, { id: f.folderId })
      return await ctx.meta.getTransactionMetrics()
    }))
    if (scope === 'void') {
      for (let batch = 0; batch <= priorBatches.length; batch++) {
        const preUpgrade = await deletionBatchFixture(scope, batch)
        const { result, metrics } = await preUpgrade.t.mutation(async ctx => ({
          result: await ctx.runMutation(internal.learnV2Retention.deleteFolderFoundation, { userId, folderId: preUpgrade.folderId }),
          metrics: await ctx.meta.getTransactionMetrics(),
        }))
        add(metrics)
        expect(result.hasMore).toBe(batch < priorBatches.length)
        if (!result.hasMore) expect(await preUpgrade.t.run(ctx => ctx.db.get(preUpgrade.ids.learningVoidId))).toBeNull()
      }
    }
    if (scope === 'account') {
      add(await f.owner.mutation(async ctx => {
        await ctx.runMutation(internal.accountDeletion.deleteCurrentUser, {})
        return await ctx.meta.getTransactionMetrics()
      }))
      for (let batch = 0; batch <= priorBatches.length; batch++) {
        const preUpgrade = await deletionBatchFixture(scope, batch)
        add(await preUpgrade.t.mutation(async ctx => {
          await ctx.runMutation(internal.accountDeletion.runDeletionBatch, { userId })
          return await ctx.meta.getTransactionMetrics()
        }))
        const job = await preUpgrade.t.query(internal.accountDeletion.getDeletionTombstone, { userId })
        expect(job?.phase).toBe(batch < priorBatches.length ? 'learnV2' : 'audioMetadata')
      }
    }
    expect(totals, scope).toEqual(dev[scope])
  }
}, 30_000)

test.each(['none', 'ended', 'live'] as const)('the disabled coverage observer reads and writes nothing with %s availability', async availability => {
  const f = await fixture('learning', false, true)
  const observe = internal.learnV2Access.recordTodayDeliveryCoverage
  expect(crons.crons['record Learn V2 delivery coverage']).toEqual({ name: getFunctionName(observe), args: [{}], schedule: { type: 'interval', minutes: 1 } })
  if (availability !== 'none') await f.t.run(ctx => ctx.db.insert('learnMeasurementTodayAvailability', {
    startedAt: Date.now() - 60_000, endedAt: availability === 'ended' ? Date.now() : undefined,
  }))
  const metrics = await f.t.mutation(async ctx => {
    await ctx.runMutation(observe, {})
    return await ctx.meta.getTransactionMetrics()
  })
  expect([metrics.databaseQueries.used, metrics.documentsRead.used, metrics.bytesRead.used,
    metrics.documentsWritten.used, metrics.bytesWritten.used, metrics.functionsScheduled.used]).toEqual([0, 0, 0, 0, 0, 0])
})

test('an ordinary upload and deletion leave no measurement journal during rollback', async () => {
  const f = await fixture('learning', false, true)
  const folderId = (await f.t.run(ctx => ctx.db.get(f.ids.learningVoidId)))!.folderId
  const id = await f.owner.mutation(api.documents.createDocumentFromText, { folderId, filename: 'Upload.md', text: 'Ordinary uploaded text.' })
  const readDependency = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_indexingDocumentId_and_dueAt', q =>
    q.eq('userId', userId).eq('indexingDocumentId', id)).first())
  const metrics = await f.t.mutation(async ctx => {
    await ctx.runMutation(internal.documents.updateDocumentStatus, { id, status: 'indexing' })
    return await ctx.meta.getTransactionMetrics()
  })
  expect.soft(metrics.documentsWritten.used).toBe(1)
  expect.soft(await readDependency()).toBeNull()
  await f.owner.mutation(api.documents.deleteDocument, { id })
  vi.setSystemTime(Date.now() + 36 * 86_400_000)
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  expect(await f.t.run(ctx => ctx.db.get(id))).toBeNull()
  expect(await readDependency()).toBeNull()
  const journal = await f.t.run(ctx => ctx.db.query('learnMeasurementTodayWindowEvents').withIndex('by_userId', q =>
    q.eq('userId', userId)).first())
  expect(journal).toBeNull()
})

test('coverage defers expired dependency cleanup through full rollback and resumes in bounded batches', async () => {
  const f = await fixture('learning', false, true)
  expect(Object.values(LEARN_MEASUREMENT_CAPABILITIES).some(Boolean)).toBe(false)
  const now = Date.now()
  const expiredAt = now - 36 * 86_400_000
  await f.t.run(async ctx => {
    for (let index = 0; index < 66; index++) {
      const dueAt = index < 65 ? expiredAt : now - 34 * 86_400_000
      await ctx.db.insert('learnMeasurementDueWork', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        key: `old-dependency-${index}`, kind: 'today_dependency', state: 'observed', dueAt, nextAttemptAt: Number.MAX_SAFE_INTEGER,
        createdAt: dueAt, updatedAt: dueAt, attempts: 0, generation: 0 })
    }
  })
  const remaining = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_kind_and_dueAt', q =>
    q.eq('kind', 'today_dependency')).take(66))
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  expect(await remaining()).toHaveLength(66)
  rollout.responses = true
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  expect((await remaining()).map(row => row.key)).toEqual(['old-dependency-64', 'old-dependency-65'])
  await f.t.mutation(internal.learnV2Access.recordTodayDeliveryCoverage, {})
  expect((await remaining()).map(row => row.key)).toEqual(['old-dependency-65'])
})

test.each([0, 60_000])('the disabled due sweep checks one rollback range at tick offset %i', async offset => {
  const f = await fixture('learning', false, true)
  vi.setSystemTime(Date.now() + offset)
  const { result, metrics } = await f.t.mutation(async ctx => ({
    result: await ctx.runMutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:sweepDelayedCheckEligibility'), {}),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(result).toMatchObject({ status: 'disabled', visited: 0 })
  expect(metrics.databaseQueries.used).toBe(1)
  expect(metrics.documentsRead.used).toBe(0)
  expect(metrics.bytesRead.used).toBe(0)
  expect(metrics.documentsWritten.used).toBe(0)
  expect(metrics.functionsScheduled.used).toBe(0)
})

test.each(['standalone', 'v2_mission', 'pre-ledger Canvas check'] as const)('responses-off ordinary %s thread deletion matches dev reads', async shape => {
  const f = await fixture('learning', false, true)
  const threadId = await f.t.run(async ctx => {
    const { folderId } = (await ctx.db.get(f.ids.learningVoidId))!
    return await ctx.db.insert('learningThreads', { userId, authorityKind: shape === 'standalone' ? 'standalone' : 'v2_mission',
      intent: 'understand', originalNeed: 'Apply a rule', availableTime: '15',
      ...(shape === 'standalone' ? {} : { learningVoidId: f.ids.learningVoidId }),
      sourceScope: shape === 'v2_mission' ? { kind: 'folder', sourceId: String(folderId) } : { kind: 'none' },
      lifecycle: 'active', evidenceState: 'ready', revision: 1, createdAt: Date.now(), updatedAt: Date.now() })
  })
  const { result, metrics } = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnAdaptive.requestThreadDeletion, { threadId }), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(result).toMatchObject({ status: 'queued' })
  expect(await f.t.run(ctx => ctx.db.get(result.jobId))).toMatchObject({ userId, threadId, status: 'queued' })
  const reads = [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]
  expect(reads).toEqual([{ standalone: 632, v2_mission: 820, 'pre-ledger Canvas check': 730 }[shape], 2, 3, 1])
})

test('responses-off ordinary Void cleanup with two sessions matches the first dev batch', async () => {
  const f = await fixture('learning', false, true)
  const folderId = await f.t.run(async ctx => {
    const { folderId } = (await ctx.db.get(f.ids.learningVoidId))!
    await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: f.ids.studyPlanRevisionId, primaryObjectiveId: f.ids.objectiveId,
      status: 'planned', revision: 1, scheduledStartAt: Date.now() + 60_000 })
    return folderId
  })
  const { result, metrics } = await f.t.mutation(async ctx => ({
    result: await ctx.runMutation(internal.learnV2Retention.deleteFolderFoundation, { userId, folderId }), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(result).toEqual({ deleted: 1, hasMore: true })
  expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]).toEqual([3_531, 12, 44, 1])
})

test.each([false, true])('off-state retained content matches pinned dev when started=%s', async started => {
  const f = await fixture('retained_review', started)
  expectPinned(`retained.read.${started}`, await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.ids.studySessionId }))
  expectPinned(`retained.delivery.${started}`, await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.ids.studySessionId, idempotencyKey: 'off_retained_delivery' }))
})

test('off-state retained start matches pinned dev', async () => {
  const f = await fixture('retained_review', false)
  expectPinned('retained.start', await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'off_retained_start' }))
})

test('off-state retained generation retry matches pinned dev', async () => {
  const f = await fixture('retained_review', false)
  await f.t.run(async ctx => {
    await ctx.db.patch(f.ids.studySessionId, { status: 'blocked' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: f.ids.learningVoidId, origin: 'user_url', externalKey: 'off_retained_source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: f.ids.learningVoidId, sourceIdentityId, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
    await ctx.db.insert('learnJobs', { userId, learningVoidId: f.ids.learningVoidId, blueprintRevisionId: f.ids.blueprintRevisionId, studyPlanRevisionId: f.ids.studyPlanRevisionId,
      studySessionId: f.ids.studySessionId, type: 'session_content_generation', status: 'blocked', revision: 1, idempotencyKey: 'off_retained_prior', dispatchSupportingSourceSnapshotIds: [sourceSnapshotId] })
  })
  expectPinned('retained.retry', await f.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'off_retained_retry' }))
})

test.each(['learning', 'retained_review'] as const)('off-state %s help delivery and replay match pinned dev', async kind => {
  const bytes = kind === 'learning' ? { first: 4_827, replay: 4_118 } : { first: 4_841, replay: 4_125 }
  for (const attempt of ['first', 'replay'] as const) {
    const f = await fixture(kind, true, true)
    if (attempt === 'replay') await restoreDevState(f.t.run, `help.${kind}.first`)
    const request = { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, kind: 'substantive_hint' as const }
    const { value, metrics } = await f.owner.mutation(async ctx => ({
      value: await ctx.runMutation(api.learnV2Mastery.recordAssistanceUse, request), metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expectPinned(`help.${kind}.${attempt}`, value)
    expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used])
      .toEqual([bytes[attempt], ...(attempt === 'first' ? [16, 15, 0] : [13, 12, 0])])
    expect(await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').take(1))).toEqual([])
  }
})

function traceMasteryMutations(calls: string[]) {
  return { ...modules, './learnV2Mastery.ts': async () => {
    const mastery = await import('./learnV2Mastery')
    const handler = Reflect.get(mastery.submitMasteryAttempt, '_handler')
    if (typeof handler !== 'function') throw new Error('Mastery action handler is unavailable')
    const submitMasteryAttempt = action({ args: mastery.masteryAttemptArgs, returns: mastery.masteryAttemptReturnValidator,
      handler: (ctx, args): Promise<import('./learnV2Mastery').MasteryAttemptActionResult> => {
        const runMutation: ActionCtx['runMutation'] = (reference, ...input) => {
          calls.push(getFunctionName(reference))
          return ctx.runMutation(reference, ...input)
        }
        return Reflect.apply(handler, undefined, [{ ...ctx, runMutation }, args])
      },
    })
    return { ...mastery, submitMasteryAttempt }
  } }
}

test.each(['legacy', 'persisted', 'invalid'] as const)('off-state %s mastery feedback replay matches pinned dev', async kind => {
  const mutations: string[] = []
  const f = await fixture('learning', true, true, traceMasteryMutations(mutations))
  const request = { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4, idempotencyKey: 'off_mastery_replay' }
  const projection = { templateVersion: 'learn-adaptive.feedback-templates.v1' as const, taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1' as const, criterionResults: [{ key: 'rule', label: 'Apply the rule correctly.', awarded: true, template: 'criterion_met', message: 'Apply the rule correctly.: criterion met.' }], misconceptionTags: [], misconceptionFeedback: [] }
  await f.t.run(ctx => ctx.db.insert('masteryAttempts', { userId, objectiveId: f.ids.objectiveId, blueprintRevisionId: f.ids.blueprintRevisionId, studySessionId: f.ids.studySessionId,
    attemptedAt: Date.now(), idempotencyKey: request.idempotencyKey, requestFingerprint: JSON.stringify({ command: 'submitMasteryAttempt', ...request, idempotencyKey: undefined }),
    kind: 'independent_application', serverScorePercent: 100, result: 'independent', criterionResultsJson: JSON.stringify([{ key: 'rule', awarded: true }]), misconceptionTagsJson: '[]', rubricSnapshot: JSON.stringify(contract),
    ...(kind === 'legacy' ? {} : { feedbackTemplateVersion: projection.templateVersion, misconceptionTaxonomyVersion: projection.taxonomyVersion, feedbackProjectionJson: JSON.stringify(kind === 'invalid' ? { ...projection, criterionResults: null } : projection) }) }))
  try { expectPinned(`feedback.${kind}`, await f.owner.action(api.learnV2Mastery.submitMasteryAttempt, request)) }
  catch (error) {
    if (kind !== 'invalid') throw error
    expectPinned(`feedback.${kind}`, { error: (error as Error).message })
  }
  expect(mutations).toEqual(['learnV2Mastery:beginMasteryScoring'])
})

function traceTransactionReads<T extends object>(fn: T, observe: (usage: number[], result: unknown) => void) {
  return new Proxy(fn, {
    get(target, key) {
      const original: unknown = Reflect.get(target, key)
      if (key !== '_handler' || typeof original !== 'function') return original
      return async (ctx: MutationCtx | QueryCtx, args: unknown) => {
        let result: unknown
        try {
          result = await Reflect.apply(original, target, [ctx, args])
          return result
        } finally {
          const { bytesRead, documentsRead, databaseQueries, documentsWritten, functionsScheduled } = await ctx.meta.getTransactionMetrics()
          observe([bytesRead.used, documentsRead.used, databaseQueries.used, documentsWritten.used, functionsScheduled.used], result)
        }
      }
    },
  })
}

test('off-state scoring of a deleted submission matches dev ownership and reservation reads', async () => {
  const calls: Array<{ name: string, usage: number[], result?: unknown }> = []
  const trace = <T extends object>(name: string, fn: T) => traceTransactionReads(fn, (usage, result) => {
    calls.push({ name, usage, ...(result === undefined ? {} : { result }) })
  })
  const f = await fixture('learning', false, true, {
    ...modules,
    './learnV2Mastery.ts': async () => {
      const mastery = await import('./learnV2Mastery')
      return { ...mastery,
        beginSealedMasteryScoring: trace('beginSealedMasteryScoring', mastery.beginSealedMasteryScoring),
        getMasterySubmissionScoringState: trace('getMasterySubmissionScoringState', mastery.getMasterySubmissionScoringState) }
    },
  })
  const submissionId = await f.t.run(async ctx => {
    const { rows } = await seedMeasurementStorage(ctx, 'https://auth.example|deleted-response-owner')
    await ctx.db.delete(rows.learnResponses)
    return rows.learnResponses
  })
  const request = { version: LEARN_V2_PUBLIC_API_VERSION, submissionId, idempotencyKey: 'deleted_submission_scoring' } as const
  for (let attempt = 0; attempt < 2; attempt++) {
    calls.length = 0
    let error: string | null = null
    try { await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, request) }
    catch (cause) {
      if (!(cause instanceof Error)) throw cause
      error = cause.message
    }
    expect({ error, calls }).toEqual(staleScoringDev['learnV2Mastery:scoreMasterySubmission'])
  }
})

function traceCanvasDenialReads(reads: number[][]) {
  const trace = <T extends object>(fn: T) => traceTransactionReads(fn, usage => reads.push(usage))
  return { ...modules,
    './learnV2Mastery.ts': async () => {
      const mastery = await import('./learnV2Mastery')
      return { ...mastery, beginMasteryScoring: trace(mastery.beginMasteryScoring) }
    },
    './learnAdaptiveAccess.ts': async () => {
      const access = await import('./learnAdaptiveAccess')
      return { ...access, adaptiveStatus: trace(access.adaptiveStatus) }
    },
  }
}

test.each(['attach', 'attached', 'started', 'submitted', 'ended', 'lifecycle', 'archived', 'learn-revoked', 'canvas-revoked', 'runtime-off'] as const)(
  'Canvas %s from pinned dev state', async phase => {
  const revoked = phase === 'learn-revoked' || phase === 'canvas-revoked' || phase === 'runtime-off'
  const reads: number[][] = []
  const f = await fixture('learning', false, revoked || phase === 'lifecycle' || phase === 'archived', revoked ? traceCanvasDenialReads(reads) : modules)
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
    await ctx.db.patch(f.ids.sessionContentId, { inputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1', providerModel: 'test/model' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: f.ids.learningVoidId, origin: 'user_url', externalKey: 'off_canvas_source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: f.ids.learningVoidId, sourceIdentityId,
      blueprintRevisionId: f.ids.blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId: f.ids.objectiveId, sourceSnapshotId, coverage: 'strong' })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId, locator: 'rule', excerpt: 'The source supports this rule.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId, sessionContentId: f.ids.sessionContentId, order: 0,
      claim: 'The source supports this rule.', verifierVersion: 'verifier.v1', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', { userId, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId,
      entailment: 'entailed', conflictStatus: 'clear', evidenceStatus: 'evidence_available', verifierVersion: 'verifier.v1', confidence: 0.95 })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId: f.ids.sessionContentId, order: 3, kind: 'explanation',
      content: 'Study the supported explanation.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId: f.ids.sessionContentId, order: 4, kind: 'independent_application',
      content: 'Apply the rule independently.', claimOrdersJson: '[0]' })
  })
  const attach = { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1,
    idempotencyKey: 'adaptive-ready-12345678-1234-1234-1234-123456789012' }
  if (phase === 'attach') {
    expectPinned('canvas.attach', await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, attach))
    return
  }
  await restoreDevState(f.t.run, 'canvas.attach')
  const { threadId, activityId } = await f.t.run(async ctx => {
    const thread = await ctx.db.query('learningThreads').withIndex('by_userId', q => q.eq('userId', userId)).unique()
    const activity = thread?.currentActivityId && await ctx.db.get(thread.currentActivityId)
    if (!thread || !activity) throw new Error('Expected Canvas attachment')
    return { threadId: thread._id, activityId: activity.activityId }
  })
  if (phase === 'attached') {
    expectPinned('canvas.attach.replay', await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, attach))
    expectPinned('canvas.ready', await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId }))
    expectPinned('canvas.ready.delivery', await f.owner.mutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId, idempotencyKey: 'canvas_off_delivery_1234567890' }))
    return
  }
  await restoreDevState(f.t.run, 'canvas.start')
  if (phase === 'archived') {
    rollout.responses = true
    const left = await f.owner.mutation(api.learnAdaptive.leaveThread, { threadId, expectedRevision: 2,
      idempotencyKey: 'canvas_before_archiving' })
    if (left.kind !== 'ok') throw new Error('Expected the attached Canvas to pause')
    expect(await f.owner.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: f.ids.learningVoidId,
      expectedRevision: 1, status: 'archived', idempotencyKey: 'archive_paused_canvas_void' })).toMatchObject({ status: 'archived' })
    const before = await f.t.run(ctx => ctx.db.get(threadId))
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })).toMatchObject({ status: 'blocked' })
    expect(await f.owner.mutation(api.learnAdaptive.resumeThread, { threadId, expectedRevision: left.revision,
      idempotencyKey: 'resume_archived_canvas_void' })).toMatchObject({ kind: 'blocked', code: 'lifecycle_unavailable' })
    expect(await f.t.run(ctx => ctx.db.get(threadId))).toEqual(before)
    return
  }
  if (phase === 'lifecycle') {
    for (const [name, command, revision, lifecycle, bytes] of [
      ['leave', api.learnAdaptive.leaveThread, 2, 'paused', 8_996],
      ['resume', api.learnAdaptive.resumeThread, 3, 'ready', 9_082],
    ] as const) {
      const { result, metrics } = await f.owner.mutation(async ctx => ({
        result: await ctx.runMutation(command, { threadId, expectedRevision: revision, idempotencyKey: `ordinary_off_canvas_${name}` }),
        metrics: await ctx.meta.getTransactionMetrics(),
      }))
      expect(result).toMatchObject({ kind: 'ok', revision: revision + 1, value: { lifecycle } })
      expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used,
        metrics.documentsWritten.used, metrics.functionsScheduled.used]).toEqual([bytes, 8, 8, 3, 0])
    }
    expect(await f.t.run(ctx => ctx.db.get(threadId))).not.toHaveProperty('canvasLifecycleBinding')
    return
  }
  if (phase === 'ended') {
    const end = Date.now() + 60_000
    await f.t.run(async ctx => {
      await ctx.db.patch(f.ids.studyPlanRevisionId, { acceptedAt: Date.now() })
      await ctx.db.patch(f.ids.studySessionId, { scheduledEndAt: end })
    })
    await restoreDevState(f.t.run, 'canvas.end')
    vi.setSystemTime(end + 1)
    const before = await f.t.run(ctx => ctx.db.get(f.ids.studySessionId))
    const expiry = await f.owner.mutation(async ctx => {
      let error
      try {
        await ctx.runMutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: f.ids.studySessionId, expectedSessionRevision: 2,
          idempotencyKey: 'off_state_canvas_ended_expiry_12345' })
      } catch (failure) { error = (failure as Error).message }
      const metrics = await ctx.meta.getTransactionMetrics()
      return { error, reads: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used] }
    })
    expect(expiry).toEqual({ error: 'Study Session revision conflict', reads: [1_763, 6, 8, 0] })
    expect(await f.t.run(ctx => ctx.db.get(f.ids.studySessionId))).toEqual(before)
    return
  }
  const stage = { threadId, activityId, studySessionId: f.ids.studySessionId,
    expectedSessionRevision: 2, expectedRevision: 2, response: 'My committed response.', confidence: 3,
    idempotencyKey: 'adaptive-canvas-submit-12345678-1234-1234-1234-123456789012' }
  if (phase === 'started') {
    expectPinned('canvas.stage', await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage))
    return
  }
  await restoreDevState(f.t.run, 'canvas.stage')
  if (revoked) {
    if (phase === 'learn-revoked') await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
    else if (phase === 'canvas-revoked') await f.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    else vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const submit = { threadId, activityId, studySessionId: f.ids.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1,
      expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: stage.response, confidence: stage.confidence,
      idempotencyKey: 'canvas_revoked_scoring_12345' }
    const fallbackRoute = phase !== 'canvas-revoked'
      ? { href: '/', label: 'Open your folders for classic Voids', name: 'index' }
      : { href: '/app/learn?legacy=v2', label: 'Open V2 learning plans', name: 'app-learn' }
    const devReads = {
      'learn-revoked': [[243, 1, 2, 0, 0], [486, 2, 4, 0, 0]],
      'canvas-revoked': [[486, 2, 3, 0, 0], [729, 3, 5, 0, 0]],
      'runtime-off': [[0, 0, 1, 0, 0], [0, 0, 0, 0, 0]],
    }
    for (let call = 0; call < 2; call++) {
      reads.length = 0
      expect(await f.owner.action(api.learnAdaptive.submitResponse, submit)).toEqual({
        code: 'adaptive_gate_unavailable', fallbackRoute, kind: 'denied', message: 'Adaptive Learn is unavailable.', retryable: false,
      })
      expect(reads).toEqual(devReads[phase])
    }
    return
  }
  expectPinned('canvas.stage.replay', await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, stage))
  expectPinned('canvas.submitted', await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId }))
  expectPinned('canvas.score.denied', await f.owner.action(api.learnAdaptive.submitResponse, { threadId, activityId,
    studySessionId: f.ids.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, expectedPlanRecordRevision: 1,
    expectedBlueprintRecordRevision: 1, response: stage.response, confidence: stage.confidence, idempotencyKey: 'canvas_score_1234567890' }))
}, 30_000)

test.each([false, true])('off-state Today learning list and content match pinned dev when started=%s', async started => {
  const f = await fixture('learning', started)
  expectPinned(`today.list.${started}`, await f.owner.query(api.learnV2Today.getToday, {}))
  expectPinned(`today.read.${started}`, await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.ids.studySessionId }))
  expectPinned(`today.delivery.${started}`, await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: f.ids.studySessionId, idempotencyKey: 'off_today_delivery' }))
})

test('off-state Today learning start and replay match pinned dev', async () => {
  const dev = { 'today.start': [3_741, 12, 14, 0], 'today.start.replay': [2_616, 8, 9, 0] }
  for (const key of ['today.start', 'today.start.replay'] as const) {
    const f = await fixture('learning', false, true)
    if (key === 'today.start.replay') await restoreDevState(f.t.run, 'today.start')
    const request = { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'off_today_start' }
    const { value, metrics } = await f.owner.mutation(async ctx => ({ value: await ctx.runMutation(api.learnV2SessionContent.startStudySession, request),
      metrics: await ctx.meta.getTransactionMetrics() }))
    expectPinned(key, value)
    const reads = [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]
    if (captureRound19Dev) console.info('C5_R19_DEV', key, JSON.stringify(reads))
    else expect(reads).toEqual(dev[key])
    expect(await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').take(1))).toEqual([])
  }
}, 30_000)

async function ordinaryOffReflowFixture() {
  const f = await fixture('learning', false, true)
  await f.t.run(async ctx => {
    await seedFixedCheckPlan(ctx, userId, f.ids, Date.now())
    await ctx.db.patch(f.ids.studyPlanRevisionId, { acceptedAt: Date.now() - 1 })
    await ctx.db.patch(f.ids.studySessionId, { status: 'ready', missedAt: undefined })
  })
  return f
}

async function measureDeniedMutation<Ctx extends QueryCtx>(ctx: Ctx, run: (ctx: Ctx) => Promise<unknown>) {
  let outcome
  try { outcome = { value: await run(ctx) } }
  catch (error) { outcome = { error: (error as Error).message } }
  const metrics = await ctx.meta.getTransactionMetrics()
  return { outcome, usage: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used,
    metrics.documentsWritten.used, metrics.functionsScheduled.used] }
}

test.each(['capability off', 'Learn shutdown', 'historical marker', 'released pin'] as const)(
  'every public Canvas, Today, Study and Journey read or mutation keeps ordinary parity with %s', async condition => {
  const f = await fixture('learning', false, true)
  await restoreDevState(f.t.run, 'today.start')
  const { studySessionId, learningVoidId } = f.ids
  const session = (await f.t.run(ctx => ctx.db.get(studySessionId)))!
  const threadId = await f.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
    if (condition === 'historical marker') await ctx.db.patch(owner._id, { hasTodayAdmissions: true, learnTodayCheckSurfaceVersion: 'learn-v2.check-surface.v1' })
    if (condition === 'released pin') {
      const { studyPlanId, studyPlanRevisionId, objectiveId } = f.ids
      const ended = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'completed', revision: 2, scheduledStartAt: Date.now() - 1 })
      const pin = await ctx.db.insert('learnPlanWorkPins', { userId, studyPlanId, studyPlanRevisionId, learningVoidId, studySessionId: ended,
        planRevision: 1, planRecordRevision: 1, releasedAt: Date.now(), releaseDeadline: Date.now() })
      await ctx.db.patch(ended, { workPlanPinId: pin })
    }
    return await ctx.db.insert('learningThreads', { userId, authorityKind: 'v2_mission', intent: 'master',
      originalNeed: 'Apply the rule', availableTime: '15', learningVoidId, sourceScope: { kind: 'none' }, lifecycle: 'active',
      evidenceState: 'ready', revision: 1, createdAt: Date.now(), updatedAt: Date.now() })
  })
  const { owner: legacyOwner, assessmentOpportunityId } = await legacyCheckFixture()
  const idempotencyKey = 'ordinary_learn_shutdown_12345'
  const attachment = { studySessionId, expectedSessionRevision: session.revision, idempotencyKey }
  const start = { ...attachment, expectedContentRevision: 1 }
  const queries = {
    'learnAdaptiveCanvas:getCanvas': (ctx: QueryCtx) => ctx.runQuery(api.learnAdaptiveCanvas.getCanvas, { threadId }),
    'learnAdaptiveCanvas:listDueChecks': (ctx: QueryCtx) => ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks, {}),
    'learnV2Today:getToday': (ctx: QueryCtx) => ctx.runQuery(api.learnV2Today.getToday, {}),
    'learnV2Today:getCheckPointers': (ctx: QueryCtx) => ctx.runQuery(api.learnV2Today.getCheckPointers, {}),
    'learnV2SessionContent:getSessionContent': (ctx: QueryCtx) => ctx.runQuery(api.learnV2SessionContent.getSessionContent, { studySessionId }),
    'learnV2Journey:listHub': (ctx: QueryCtx) => ctx.runQuery(api.learnV2Journey.listHub, {}),
    'learnV2Journey:getMission': (ctx: QueryCtx) => ctx.runQuery(api.learnV2Journey.getMission, { learningVoidId }),
    'learnV2Journey:getCurrentMission': (ctx: QueryCtx) => ctx.runQuery(api.learnV2Journey.getCurrentMission, {}),
    'learnV2Journey:getSessionCandidate': (ctx: QueryCtx) => ctx.runQuery(api.learnV2Journey.getSessionCandidate, { studySessionId, learningVoidId }),
  }
  const mutations = {
    'learnAdaptiveCanvas:prepareCanvasSession': (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.prepareCanvasSession, attachment),
    'learnAdaptiveCanvas:startCanvasSession': (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.startCanvasSession, start),
    'learnAdaptiveCanvas:attachReadySession': (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.attachReadySession, attachment),
    'learnAdaptiveCanvas:getCanvasDelivery': (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId, idempotencyKey }),
    'learnAdaptiveCanvas:submitCanvasResponse': (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      ...attachment, threadId, activityId: 'ordinary-application', expectedRevision: 1, response: 'My answer', confidence: 3,
    }),
    'learnAdaptiveCanvas:reportRenderFailure': (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.reportRenderFailure, {
      threadId, activityId: 'ordinary-application', expectedPlanRevision: 1, reasonCode: 'renderer_unavailable',
    }),
    'learnV2SessionContent:getSessionContentDelivery': (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId, idempotencyKey }),
    'learnV2SessionContent:retrySessionContentGeneration': (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.retrySessionContentGeneration, attachment),
    'learnV2SessionContent:startStudySession': (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.startStudySession, start),
    'learnV2SessionContent:recordMeaningfulActivityStarted': (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, { studySessionId, expectedContentRevision: 1 }),
    'learnV2Today:recordCheckPresentation': (ctx: MutationCtx) => ctx.runMutation(api.learnV2Today.recordCheckPresentation, { assessmentOpportunityId, ledgerRevision: 1 }),
    'learnV2Journey:getMissionDelivery': (ctx: MutationCtx) => ctx.runMutation(api.learnV2Journey.getMissionDelivery, { learningVoidId, idempotencyKey }),
    'learnV2Journey:getCurrentMissionDelivery': (ctx: MutationCtx) => ctx.runMutation(api.learnV2Journey.getCurrentMissionDelivery, { idempotencyKey }),
  }
  const compared = [...Object.keys(queries), ...Object.keys(mutations).filter(name => name !== 'learnV2Today:recordCheckPresentation')]
  expect(compared.sort()).toEqual(Object.keys(storedWorkDev.off).sort())

  // Reviewed #828 digests (Learn Standard #20): `getSessionContent` and
  // `getSessionContentDelivery` redact `assessmentRubricSnapshot` with identical
  // transaction usage (`docs`, `ranges`, `writes`, `jobs`) to pinned 24532072.
  const reviewed828StoredWorkDigests: Readonly<Record<string, string>> = {
    'learnV2SessionContent:getSessionContent': 'sha256:512960fa5c316cde5ffba174a53553624e5ff24e8678dff2834da1ca77e734ce',
    'learnV2SessionContent:getSessionContentDelivery': 'sha256:cc0238e8d6136b2750e31d1112e3ad9995227d511594ed0b17f969d07e632edb',
  }
  if (condition === 'Learn shutdown') vi.stubEnv('LEARN_V2_ENABLED', 'false')
  const check = async (name: string, run: () => Promise<Awaited<ReturnType<typeof measureDeniedMutation>>>) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { outcome, usage } = await run()
      const digest = await privacyDigest(JSON.parse(JSON.stringify(outcome)))
      const baseline = storedWorkDev[condition === 'Learn shutdown' ? 'shutdown' : condition === 'released pin' ? 'released' : 'off'][name as keyof typeof storedWorkDev.off][attempt]!
      const [, docs, ranges, writes, jobs] = baseline.usage
      const savedHistoryRange = condition === 'historical marker' && name.startsWith('learnV2Today:') ? 1 : 0
      const pilotBoundaryRange = condition === 'Learn shutdown' && [
        'learnV2Journey:getMission',
        'learnV2Journey:getSessionCandidate',
        'learnAdaptiveCanvas:reportRenderFailure',
        'learnV2SessionContent:retrySessionContentGeneration',
        'learnV2Journey:getMissionDelivery',
      ].includes(name) ? 1 : 0
      const expectedDigest = condition !== 'Learn shutdown' && reviewed828StoredWorkDigests[name]
        ? reviewed828StoredWorkDigests[name]!
        : baseline.digest
      if (condition !== 'Learn shutdown' && reviewed828StoredWorkDigests[name]) {
        expect(JSON.stringify(outcome), `${name} must not disclose assessmentRubricSnapshot`).not.toContain('assessmentRubricSnapshot')
      }
      expect.soft(digest, name).toEqual(expectedDigest)
      expect.soft(usage.slice(1), name).toEqual([docs, ranges! + savedHistoryRange + pilotBoundaryRange, writes, jobs])
    }
  }
  for (const [name, run] of Object.entries(queries)) await check(name, () => f.owner.query(ctx => measureDeniedMutation(ctx, run)))
  for (const [name, run] of Object.entries(mutations)) {
    const presentation = name === 'learnV2Today:recordCheckPresentation'
    const owner = presentation ? legacyOwner : f.owner
    if (presentation) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await owner.mutation(ctx => measureDeniedMutation(ctx, run))
        expect.soft(result.usage[3], name).toBe(0)
        expect.soft(result.usage[4], name).toBe(0)
      }
    } else await check(name, () => owner.mutation(ctx => measureDeniedMutation(ctx, run)))
  }
}, 30_000)

test('ordinary pending Today with measurement enabled keeps the dev projection and read allowance twice', async () => {
  const f = await fixture('learning', false, true)
  await restoreDevState(f.t.run, 'today.start')
  await f.t.run(ctx => ctx.db.patch(f.ids.studySessionId, { status: 'planned' }))
  Object.assign(rollout, { responses: true, enrollment: true, delivery: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    const { outcome, usage } = await f.owner.query(ctx => measureDeniedMutation(ctx, ctx => ctx.runQuery(api.learnV2Today.getToday, {})))
    expect(outcome).toMatchObject({ value: { status: 'pending', sessionId: f.ids.studySessionId } })
    const [, docs, ranges] = storedWorkDev.pending[attempt]!
    expect(usage[1]).toBeLessThanOrEqual(docs!)
    expect(usage[2]).toBeLessThanOrEqual(ranges!)
    expect(usage.slice(0, 3)).toEqual([2413, 8, 23])
  }
})

test('consecutive off-state commands after Learn revocation match dev reads', async () => {
  const f = await fixture('learning', false, true)
  await restoreDevState(f.t.run, 'today.start')
  const session = (await f.t.run(ctx => ctx.db.get(f.ids.studySessionId)))!
  const threadId = await f.t.run(ctx => ctx.db.insert('learningThreads', { userId, authorityKind: 'v2_mission', intent: 'master',
    originalNeed: 'Apply the rule', availableTime: '15', learningVoidId: f.ids.learningVoidId, sourceScope: { kind: 'none' },
    lifecycle: 'active', evidenceState: 'ready', revision: 1, createdAt: Date.now(), updatedAt: Date.now() }))
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  const args = { studySessionId: session._id, expectedSessionRevision: session.revision }
  const keyed = { ...args, idempotencyKey: 'ordinary_after_learn_revocation' }
  const study = { ...keyed, expectedContentRevision: 1 }
  const lifecycle = { threadId, expectedRevision: 1, idempotencyKey: keyed.idempotencyKey }
  const routes = {
    assistance: (ctx: MutationCtx) => ctx.runMutation(api.learnV2Mastery.recordAssistanceUse, { ...args, kind: 'substantive_hint' }),
    studyStart: (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.startStudySession, study),
    studyDelivery: (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: session._id, idempotencyKey: keyed.idempotencyKey,
    }),
    meaningfulStart: (ctx: MutationCtx) => ctx.runMutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, {
      studySessionId: session._id, expectedContentRevision: 1,
    }),
    canvasPrepare: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.prepareCanvasSession, keyed),
    canvasStart: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.startCanvasSession, study),
    canvasAttach: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.attachReadySession, keyed),
    canvasDelivery: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.getCanvasDelivery, { threadId, idempotencyKey: keyed.idempotencyKey }),
    canvasSubmit: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      ...keyed, threadId, expectedRevision: 1, activityId: 'ordinary-application', response: 'My answer', confidence: 3,
    }),
    canvasLeave: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptive.leaveThread, lifecycle),
    canvasResume: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptive.resumeThread, lifecycle),
    canvasEnd: (ctx: MutationCtx) => ctx.runMutation(api.learnAdaptive.endThread, lifecycle),
  }
  const adaptiveError = JSON.stringify({ code: 'adaptive_access_denied', message: 'Adaptive Learn access denied',
    fallbackRoute: { name: 'index', href: '/', label: 'Open your folders for classic Voids' } })
  for (const [route, run] of Object.entries(routes)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await f.owner.mutation(ctx => measureDeniedMutation(ctx, run))
      if (route.startsWith('canvas')) expect(result, route).toEqual({ outcome: { error: adaptiveError }, usage: [356, 2, 4, 0, 0] })
      else expect(result, route).toEqual({ outcome: { error: 'Learn V2 access denied' }, usage: [178, 1, 2, 0, 0] })
    }
  }
  expect(await f.t.run(ctx => ctx.db.get(session._id))).toEqual(session)
}, 30_000)

test('off-state denials for an addressed legacy assessment match dev reads', async () => {
  const f = await legacyCheckFixture()
  await f.owner.mutation(ctx => ctx.runMutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false }))
  const { assessmentOpportunityId } = f
  const request = { version: LEARN_V2_PUBLIC_API_VERSION, idempotencyKey: 'revoked_legacy_assessment' } as const
  const target = { assessmentOpportunityId }
  const routes = {
    grant: (ctx: MutationCtx) => ctx.runMutation(api.learnV2Assessments.grantAssessmentDelivery, {
      ...request, assessmentOpportunityId, expectedRevision: 1,
    }),
    authorizeAssistance: (ctx: MutationCtx) => ctx.runMutation(api.learnV2Assistance.authorizeAssistance, { ...request, assessmentOpportunityId, kind: 'hint' }),
    terminalization: (ctx: MutationCtx) => ctx.runMutation(api.learnV2Responses.terminalizeResponse, {
      ...request, target, expectedRevision: 1, reason: 'abandoned',
    }),
    masteryAcceptance: (ctx: MutationCtx) => ctx.runMutation(api.learnV2Mastery.acceptMasterySubmission, { submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: request.idempotencyKey,
      response: { target, expectedRevision: 1, payload: { kind: 'text', text: 'My answer' } },
    } }),
  }
  for (const [route, run] of Object.entries(routes)) {
    const result = await f.owner.mutation(ctx => measureDeniedMutation(ctx, run))
    expect(result, route).toEqual({ outcome: { error: 'Learn access denied' }, usage: [3_555, 5, 8, 0, 0] })
  }
}, 30_000)

test.each(['ordinary', 'historical Today marker', 'released pin'] as const)('off-state denials match dev after access loss with %s', async history => {
  const scoringReads: number[][] = []
  const f = await fixture('learning', false, true, traceCanvasDenialReads(scoringReads))
  await restoreDevState(f.t.run, 'today.start')
  const { studySessionId, studyPlanId, learningVoidId, studyPlanRevisionId, objectiveId } = f.ids
  const { threadId, markerBytes } = await f.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    let markerBytes = 0
    if (history === 'historical Today marker') {
      await ctx.db.patch(owner._id, { hasTodayAdmissions: true })
      await ctx.db.insert('learnMeasurementTodayLedgers', { userId, createdAt: Date.now(), storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, entries: [], revision: 1 })
      markerBytes = getDocumentSize({ ...owner, hasTodayAdmissions: true }) - getDocumentSize(owner)
    }
    if (history === 'released pin') {
      const sibling = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId: objectiveId,
        status: 'completed', revision: 2, scheduledStartAt: Date.now() - 1000 })
      const pin = await ctx.db.insert('learnPlanWorkPins', { userId, studyPlanId, studyPlanRevisionId, learningVoidId, studySessionId: sibling,
        planRevision: 1, planRecordRevision: 1, releasedAt: Date.now() - 1, releaseDeadline: Date.now() })
      await ctx.db.patch(sibling, { workPlanPinId: pin })
      await ctx.db.patch(studyPlanId, { hasWorkPlanPins: true })
      await ctx.db.patch(learningVoidId, { hasWorkPlanPins: true })
    }
    const threadId = await ctx.db.insert('learningThreads', { userId, authorityKind: 'v2_mission', intent: 'master', originalNeed: 'Apply the rule',
      availableTime: '15', learningVoidId, sourceScope: { kind: 'none' }, lifecycle: 'active', evidenceState: 'ready', revision: 1,
      createdAt: Date.now(), updatedAt: Date.now() })
    return { threadId, markerBytes }
  })
  const session = (await f.t.run(ctx => ctx.db.get(studySessionId)))!
  const study = { studySessionId, expectedSessionRevision: session.revision }
  const scoring = { ...study, expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
    response: 'My ordinary answer.', confidence: 3, idempotencyKey: 'ordinary_scoring_access_lost_12345' }
  const canvas = { ...study, threadId, activityId: 'ordinary-application', expectedRevision: 1,
    response: scoring.response, confidence: scoring.confidence, idempotencyKey: 'ordinary_submission_access_lost_12345' }
  const error = JSON.stringify({ code: 'adaptive_access_denied', message: 'Adaptive Learn access denied',
    fallbackRoute: { name: 'index', href: '/', label: 'Open your folders for classic Voids' } })
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  for (const gate of ['revoked', 'runtime off'] as const) {
    if (gate === 'runtime off') vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const single = gate === 'revoked' ? [178 + markerBytes, 1, 2, 0, 0] : [0, 0, 0, 0, 0]
    const twice = single.map(value => value * 2)
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await f.owner.mutation(ctx => measureDeniedMutation(ctx, inner =>
        inner.runMutation(api.learnV2Mastery.recordAssistanceUse, { ...study, kind: 'substantive_hint' }))), gate)
        .toEqual({ outcome: { error: 'Learn V2 access denied' }, usage: single })
      expect(await f.owner.mutation(ctx => measureDeniedMutation(ctx, inner => inner.runMutation(api.learnAdaptiveCanvas.submitCanvasResponse, canvas))), gate)
        .toEqual({ outcome: { error }, usage: twice })
      scoringReads.length = 0
      await expect(f.owner.action(api.learnV2Mastery.submitMasteryAttempt, scoring), gate).rejects.toThrow('Learn V2 access denied')
      expect(scoringReads, gate).toEqual([gate === 'runtime off' ? [0, 0, 1, 0, 0] : single])
      scoringReads.length = 0
      expect(await f.owner.action(api.learnAdaptive.submitResponse, { ...scoring, threadId, activityId: canvas.activityId }), gate)
        .toMatchObject({ kind: 'denied', code: 'adaptive_gate_unavailable' })
      expect(scoringReads, gate).toEqual(gate === 'runtime off' ? [[0, 0, 1, 0, 0], [0, 0, 0, 0, 0]] : [single, twice])
    }
  }
  expect(await f.t.run(ctx => ctx.db.get(studySessionId))).toEqual(session)
}, 30_000)

test('off-state candidate, content and delivery match dev on a superseded plan', async () => {
  const f = await ordinaryOffReflowFixture()
  const { baseline } = await restoreDevState(f.t.run, 'today.started.reflow')
  const args = { studySessionId: f.ids.studySessionId }
  const read = await f.owner.query(async ctx => {
    const value = await ctx.runQuery(api.learnV2SessionContent.getSessionContent, args)
    const metrics = await ctx.meta.getTransactionMetrics()
    return { value, usage: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used] }
  })
  const delivery = await f.owner.mutation(async ctx => {
    const value = await ctx.runMutation(api.learnV2SessionContent.getSessionContentDelivery, { ...args, idempotencyKey: 'capture_dev_superseded_delivery' })
    const metrics = await ctx.meta.getTransactionMetrics()
    return { value, usage: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used] }
  })
  expect(read).toEqual(baseline.read)
  expect(delivery).toEqual(baseline.delivery)
  const candidate = await f.owner.query(async ctx => {
    const value = await ctx.runQuery(api.learnV2Journey.getSessionCandidate, { ...args, learningVoidId: f.ids.learningVoidId })
    const metrics = await ctx.meta.getTransactionMetrics()
    return { value, usage: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used] }
  })
  expect(candidate).toEqual({ value: null, usage: [4_729, 5, 6] })
})

test('chained off-state start and reflow reject ordinary superseded assistance like dev', async () => {
  const f = await ordinaryOffReflowFixture()
  const { studySessionId, studyPlanRevisionId } = f.ids
  const started = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'chain_off_state_study_start',
  })
  expect(started).toMatchObject({ status: 'in_progress' })
  expect(await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'chain_off_state_reflow' })).toMatchObject({ successorPlanRevisionId: expect.any(String) })
  const before = (await f.t.run(ctx => ctx.db.get(studySessionId)))!
  const attempt = await f.owner.mutation(async ctx => {
    let error
    try {
      await ctx.runMutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId,
        expectedSessionRevision: before.revision, kind: 'substantive_hint' })
    } catch (failure) { error = (failure as Error).message }
    const metrics = await ctx.meta.getTransactionMetrics()
    return { error, reads: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used],
      writes: metrics.documentsWritten.used, scheduled: metrics.functionsScheduled.used }
  })
  expect(attempt).toEqual({ error: 'Started session pin is no longer current', reads: [6_712, 10, 11], writes: 0, scheduled: 0 })
  expect(await f.t.run(ctx => ctx.db.get(studySessionId))).toEqual(before)
  expect(await f.owner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId: f.ids.learningVoidId, studySessionId })).toBeNull()
  await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId, expectedSessionRevision: before.revision,
    expectedContentRevision: 1, idempotencyKey: 'chain_off_state_superseded_start' })).rejects.toThrow('Study session is not current')
  await expect(f.owner.action(api.learnV2Mastery.submitMasteryAttempt, { studySessionId, expectedSessionRevision: before.revision,
    expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
    response: 'My answer', confidence: 4, idempotencyKey: 'chain_off_state_superseded_submit' }))
    .rejects.toThrow('Started session pin is no longer current')
  await expect(f.owner.mutation(api.learnV2Plans.markStudySessionMissed, { studySessionId, expectedSessionRevision: before.revision,
    idempotencyKey: 'chain_off_state_superseded_expiry' })).rejects.toThrow('Study-plan revision is not current')
  expect(await f.t.run(ctx => ctx.db.get(studySessionId))).toEqual(before)
})

test('off-state accept, start and two reflows before the slot ends match dev writes', async () => {
  const f = await fixture('learning', false, true)
  const { learningVoidId, blueprintRevisionId, objectiveId, studyPlanId, studyPlanRevisionId, studySessionId, sessionContentId } = f.ids
  vi.setSystemTime(Date.parse('2030-09-16T07:00:00Z'))
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
  vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', undefined)
  await f.t.run(async ctx => {
    await ctx.db.patch(learningVoidId, { status: 'plan_review' })
    await ctx.db.patch(objectiveId, { estimatedMinutes: 60 })
    await ctx.db.delete(studySessionId)
    await ctx.db.delete(studyPlanRevisionId)
    await ctx.db.delete(studyPlanId)
  })
  const preview = await f.owner.mutation(api.learnV2Plans.createPlanPreview, {
    learningVoidId, blueprintRevisionId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'ordinary_started_chain_preview',
    schedulingInput: { version: 'learn-v2.schedule-input.v1', timezone: 'UTC', startLocalDate: '2030-09-16', targetLocalDate: '2030-09-16',
      sessionMinutes: 30, minRestMinutes: 0, availability: [{ weekday: 1, start: '08:00', end: '12:00' }], blackoutDates: [], reviewIntervalsDays: [] },
  })
  expect(preview).toMatchObject({ feasibility: 'feasible' })
  const { _id: previewId } = preview
  const acceptedPlan = previewId && await f.t.run(async ctx => ctx.db.normalizeId('studyPlanRevisions', previewId))
  if (!acceptedPlan) throw new Error('Plan preview must identify a plan revision')
  expect(await f.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: acceptedPlan,
    expectedVoidRevision: 1, expectedPlanRecordRevision: 1, idempotencyKey: 'ordinary_started_chain_accept' })).toMatchObject({ status: 'accepted', sessionCount: 2 })
  const initial = await f.t.run(async ctx => {
    const [first, second] = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', acceptedPlan)).take(2)
    await ctx.db.patch(first!._id, { status: 'ready' })
    await ctx.db.patch(sessionContentId, { studySessionId: first!._id, studyPlanRevisionId: acceptedPlan })
    return { first: first!, second: second! }
  })
  vi.setSystemTime(initial.first.scheduledStartAt + 60_000)
  expect(initial.second.scheduledStartAt).toBeGreaterThan(Date.now())
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: initial.first._id,
    expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'ordinary_started_chain_start' })).toMatchObject({ status: 'in_progress' })

  let head = acceptedPlan
  for (const index of [0, 1] as const) {
    expect(Date.now()).toBeLessThan(initial.first.scheduledEndAt!)
    const { result, reads, writes } = await f.owner.mutation(async ctx => {
      const result = await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
        expectedPlanRecordRevision: index === 0 ? 2 : 1, idempotencyKey: `ordinary_started_chain_reflow_${index}` })
      const metrics = await ctx.meta.getTransactionMetrics()
      return { result, reads: [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used],
        writes: [metrics.bytesWritten.used, metrics.documentsWritten.used, metrics.functionsScheduled.used] }
    })
    expect(result.changedSessionIds).toHaveLength(1)
    expect(result.preservedSessionIds).toHaveLength(1)
    head = result.successorPlanRevisionId!
    const persisted = await f.t.run(async ctx => {
      const tables = ['studyPlans', 'studyPlanRevisions', 'studySessions', 'learnJobs', 'learnPlanCommandReceipts', 'learnPlanAuditEvents'] as const
      return await Promise.all(tables.map(table => ctx.db.query(table).take(16)))
    })
    // #656 chains the two initial accepted-plan jobs (followUpJobId + fallbackScheduledId) and inserts both before scheduling;
    // the single-session reflows add zero chaining fields, and stripping only those two initial #656 links reproduces the pinned dev digest verbatim.
    const jobs = persisted[3] as Doc<'learnJobs'>[]
    expect(jobs[0]?.followUpJobId).toBe(jobs[1]?._id)
    expect(jobs[1]?.fallbackScheduledId).toBeDefined()
    for (const reflowJob of jobs.slice(2)) {
      expect(reflowJob.followUpJobId).toBeUndefined()
      expect(reflowJob.fallbackScheduledId).toBeUndefined()
    }
    const normalizedPersisted = persisted.map((rows, tableIndex) => tableIndex !== 3 ? rows : (rows as Doc<'learnJobs'>[]).map((job, jobIndex) => {
      if (jobIndex === 0) {
        const { followUpJobId: _, ...rest } = job
        return rest
      }
      if (jobIndex === 1) {
        const { fallbackScheduledId: _, ...rest } = job
        return { ...rest, _id: job._id.replace(/10020learnJobs$/u, '10021learnJobs'), _creationTime: job._creationTime + 0.001 }
      }
      return job
    }))
    expect({ result, writes, persisted: await privacyDigest(normalizedPersisted) }, `reflow ${index + 1}`).toEqual(startedReflowDev[index]!.outcome)
    const [bytes, documents, ranges] = startedReflowDev[index]!.reads
    expect(reads).toEqual([bytes, documents, ranges! + index])
  }
  expect(await f.t.run(ctx => ctx.db.query('learnPlanWorkPins').first())).toBeNull()
}, 30_000)

test.each(['elapsed', 'future', 'preserved', 'preserved with Canvas entitlement', 'preserved with Canvas entitlement revoked'] as const)(
  'three off-state ordinary reflows match dev reads and scheduling for %s sessions', async scenario => {
  const hasCanvasEntitlement = scenario === 'preserved with Canvas entitlement' || scenario === 'preserved with Canvas entitlement revoked'
  const mode = hasCanvasEntitlement ? 'preserved' : scenario
  const later = mode === 'elapsed' ? [6_477, 10, 10, 2] : [6_969, 11, 10, 2]
  const dev = hasCanvasEntitlement ? [[9_547, 10, 9, 1], [5_610, 9, 9, 1], [5_542, 9, 9, 1]]
    : mode === 'preserved' ? [[9_482, 10, 9, 1], [5_545, 9, 9, 1], [5_477, 9, 9, 1]] : [[9_497, 10, 10, 2], later, later]
  for (const index of [0, 1, 2] as const) {
    vi.setSystemTime(1_800_000_000_001)
    const f = await fixture('learning', false, true)
    if (mode !== 'elapsed') vi.setSystemTime(new Date(Date.now()).setUTCHours(7, 0, 0, 0))
    await f.t.run(async ctx => {
      if (hasCanvasEntitlement) {
        const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
        await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: { enabled: scenario === 'preserved with Canvas entitlement', updatedAt: 1_800_000_000_001 } })
      }
      await seedFixedCheckPlan(ctx, userId, f.ids, Date.now())
      if (mode === 'preserved') await ctx.db.patch(f.ids.studySessionId, { status: 'completed', missedAt: undefined })
    })
    for (const previous of [0, 1] as const) {
      if (previous >= index) break
      await restoreDevState(f.t.run, `reflow.${mode}.${previous}`)
      if (mode === 'elapsed') await restoreDevState(f.t.run, `reflow.elapsed.expiry.${previous}`)
    }
    const { head, future } = await f.t.run(async ctx => {
      const root = (await ctx.db.get(f.ids.studyPlanId))!
      expect(root.hasCarriedApplications).toBeUndefined()
      const head = root.activeRevisionId!
      const sessions = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', userId).eq('studyPlanRevisionId', head)).take(2)
      const future = sessions.find(session => session.placementId === 'ordinary-future')!._id
      return { head, future }
    })
    const { value, metrics } = await f.owner.mutation(async ctx => ({
      value: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
        expectedPlanRecordRevision: 1, idempotencyKey: `off_ordinary_reflow_${index}_12345` }), metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(value).toEqual(devReflows[`reflow.${mode}.${index}`])
    expect(await f.t.run(ctx => ctx.db.get(future))).toMatchObject({ status: 'needs_reschedule', revision: 2 })
    const [bytes, documents, ranges, scheduled] = dev[index]!
    const legacyCarryLookup = Number(hasCanvasEntitlement)
    // #656 chains the second reflowed session-content job via two learnJobs patches when two jobs are scheduled (0 extra ranges/scheduled).
    const [chainingPatchBytes, chainingPatchDocs] = scheduled === 2 ? [1_856, 2] : [0, 0]
    expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used])
      .toEqual([bytes + chainingPatchBytes, documents + chainingPatchDocs, ranges + legacyCarryLookup, scheduled])
  }
}, 30_000)

test.each([false, true])('consecutive ordinary reflows preserve dev costs with stored Canvas history=%s', async canvasHistory => {
  const f = await fixture('learning', false, true)
  vi.setSystemTime(new Date(Date.now()).setUTCHours(7, 0, 0, 0))
  await f.t.run(async ctx => {
    if (canvasHistory) {
      const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
      await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: 1_800_000_000_001 } })
    }
    await seedFixedCheckPlan(ctx, userId, f.ids, Date.now())
    await ctx.db.patch(f.ids.studySessionId, { status: 'completed', missedAt: undefined })
  })
  const dev = canvasHistory ? [[9_547, 10, 10, 1], [5_610, 9, 10, 1], [5_542, 9, 10, 1]]
    : [[9_482, 10, 9, 1], [5_545, 9, 9, 1], [5_477, 9, 9, 1]]
  let head = f.ids.studyPlanRevisionId
  for (const index of [0, 1, 2] as const) {
    const { result, metrics } = await f.owner.mutation(async ctx => ({
      result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
        expectedPlanRecordRevision: 1, idempotencyKey: `off_ordinary_reflow_${index}_12345` }), metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(result).toEqual(devReflows[`reflow.preserved.${index}`])
    expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]).toEqual(dev[index])
    head = result.successorPlanRevisionId!
    const root = (await f.t.run(ctx => ctx.db.get(f.ids.studyPlanId)))!
    expect(root.hasCarriedApplications).toBeUndefined()
    expect(root.legacyCarriesConverted).toBeUndefined()
  }
}, 30_000)

function legacyCanvasPins(activity: Doc<'learningThreadActivities'>) {
  return { threadId: activity.threadId, threadRevision: 1, activityId: activity._id, activityRevision: activity.planRevision,
    planVersion: activity.planVersion, replayVersion: activity.replayVersion, rendererVersion: activity.rendererVersion,
    evaluationVersion: activity.evaluationContract.version, pilotConfigurationVersion: 'fixture.v1' }
}

test('four legacy carry rows in other Voids do not consume the addressed plan’s conversion budget', async () => {
  const f = await fixture('learning', false, true)
  vi.setSystemTime(new Date(Date.now()).setUTCHours(7, 0, 0, 0))
  await f.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: 1_800_000_000_001 } })
    await seedFixedCheckPlan(ctx, userId, f.ids, Date.now())
    await ctx.db.patch(f.ids.studySessionId, { status: 'completed', missedAt: undefined })
  })
  await restoreDevState(f.t.run, 'reflow.preserved.0')
  const head = (await f.t.run(ctx => ctx.db.get(f.ids.studyPlanId)))!.activeRevisionId!
  const otherCarries = await f.t.run(async ctx => {
    const sessions = []
    for (let i = 0; i < 4; i++) {
      const other = await seedMeasurementStorage(ctx, userId)
      await ctx.db.patch(other.studyPlanRevisionId, { blueprintRevisionId: other.scope.blueprintRevisionId, blueprintRecordRevision: 1 })
      const successor = await seedPreDeferralReflow(ctx, other.studyPlanRevisionId, Date.now())
      const activity = (await ctx.db.get(other.activityId))!
      await ctx.db.patch(other.rows.learnAssessmentOpportunities, { purpose: { kind: 'independent_application' }, phase: 'test_open',
        submissionId: undefined, contextPins: { ...other.scope.contextPins, canvas: legacyCanvasPins(activity) } })
      await ctx.db.patch(other.studySessionId, { status: 'in_progress', assessmentPurpose: 'independent_application',
        assessmentOpportunityId: other.rows.learnAssessmentOpportunities, canvasColdCheckId: other.rows.learnAssessmentOpportunities,
        carriedPlanRevisionId: successor, auditReasonCode: 'x'.repeat(256 * 1024) })
      sessions.push((await ctx.db.get(other.studySessionId))!)
    }
    return sessions
  })
  const { result, metrics } = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
      expectedPlanRecordRevision: 1, idempotencyKey: 'cross_void_legacy_carry_scan_12345' }), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(result).toMatchObject({ successorPlanRevisionId: expect.any(String) })
  expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]).toEqual([5_610, 9, 10, 1])
  expect(await f.t.run(ctx => ctx.db.get(f.ids.studyPlanId))).not.toHaveProperty('legacyCarriesConverted')
  expect(await f.t.run(ctx => Promise.all(otherCarries.map(row => ctx.db.get(row._id))))).toEqual(otherCarries)
}, 30_000)

test('five cancelled Canvas applications and five unbound checks leave the legacy range empty', async () => {
  const f = await fixture('learning', false, true)
  vi.setSystemTime(new Date(Date.now()).setUTCHours(7, 0, 0, 0))
  await f.t.run(async ctx => {
    const owner = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(owner._id, { learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: 1_800_000_000_001 } })
    await seedFixedCheckPlan(ctx, userId, f.ids, Date.now())
    await ctx.db.patch(f.ids.studySessionId, { status: 'completed', missedAt: undefined })
  })
  await restoreDevState(f.t.run, 'reflow.preserved.0')
  const head = (await f.t.run(ctx => ctx.db.get(f.ids.studyPlanId)))!.activeRevisionId!
  await f.t.run(async ctx => {
    const seed = await seedMeasurementStorage(ctx, userId)
    const activity = (await ctx.db.get(seed.activityId))!
    const { _id, _creationTime, ...row } = (await ctx.db.get(seed.rows.learnAssessmentOpportunities))!
    const { studyPlanId, studyPlanRevisionId, studySessionId, sessionContentId, learningVoidId, blueprintRevisionId, objectiveId } = f.ids
    const scope = { ...seed.scope.contextPins, studyPlanId, studyPlanRevisionId, studySessionId, sessionContentId }
    const canvas = legacyCanvasPins(activity)
    for (let index = 0; index < 5; index++) {
      const application = { ...row, learningVoidId, blueprintRevisionId, objectiveId, submissionId: undefined,
        purpose: { kind: 'independent_application' as const } }
      await ctx.db.insert('learnAssessmentOpportunities', { ...application, phase: 'cancelled', contextPins: { ...scope, canvas },
        delayedCheckId: `historical_canvas_application_${index}` })
      await ctx.db.insert('learnAssessmentOpportunities', { ...row, learningVoidId, blueprintRevisionId, objectiveId,
        submissionId: undefined, phase: 'ready', contextPins: { kind: 'planned_measurement', studyPlanId, studyPlanRevisionId,
          planRevision: scope.planRevision, planRecordRevision: scope.planRecordRevision },
        delayedCheckId: `unbound_native_check_${index}` })
    }
  })
  const { result, metrics } = await f.owner.mutation(async ctx => ({
    result: await ctx.runMutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
      expectedPlanRecordRevision: 1, idempotencyKey: 'historical_legacy_carry_reflow_12345' }), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(result).toMatchObject({ successorPlanRevisionId: expect.any(String) })
  expect([metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]).toEqual([5_610, 9, 10, 1])
  expect(await f.t.run(ctx => ctx.db.get(f.ids.studyPlanId))).not.toHaveProperty('legacyCarriesConverted')
}, 30_000)

test('off-state ingestion failure verifies document status once and matches dev reads', async () => {
  const f = await fixture('learning', false, true)
  const folderId = (await f.t.run(ctx => ctx.db.get(f.ids.learningVoidId)))!.folderId
  const id = await f.t.run(ctx => ctx.db.insert('documents', { userId, folderId, filename: 'upload.txt', fileSize: 1, status: 'processing' }))
  const failureReason = 'Upload failed.'
  const { value, metrics } = await f.t.mutation(async ctx => ({
    value: await ctx.runMutation(internal.documents.commitIngestionFailure, { id, failureReason }), metrics: await ctx.meta.getTransactionMetrics(),
  }))
  expect(value).toEqual({ status: 'failed', userId })
  expect(await f.t.run(ctx => ctx.db.get(id))).toMatchObject({ status: 'failed', failureReason })
  const reads = [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]
  expect(reads).toEqual([414, 2, 1, 0])
}, 30_000)

test.each([false, true])('off-state source purge and continuation match dev reads when reports were already revoked=%s', async reportsRevoked => {
  for (const continuation of [false, true]) {
    const f = await fixture('learning', false, true)
    const source = await f.t.run(async ctx => {
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: f.ids.learningVoidId,
        origin: 'folder_document', externalKey: 'upload-source' })
      const snapshot = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: f.ids.learningVoidId, sourceIdentityId,
        revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', createdAt: Date.now() })
      const excerpt = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: snapshot, locator: 'source', excerpt: 'Protected text.', rightsStatus: 'permitted' })
      return { sourceIdentityId, snapshot, excerpt }
    })
    if (continuation) await restoreDevState(f.t.run, `purge.${reportsRevoked}.false`)
    const { value, metrics } = await f.t.mutation(async ctx => ({
      value: await ctx.runMutation(internal.learnV2Retention.purgeSourceEvidence,
        { userId, sourceIdentityId: source.sourceIdentityId, ...(reportsRevoked || continuation ? { reportRevokedAt: null } : {}) }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(value).toEqual({ pending: !continuation })
    const reads = [metrics.bytesRead.used, metrics.documentsRead.used, metrics.databaseQueries.used, metrics.functionsScheduled.used]
    if (captureRound19Dev) console.info('C5_R19_DEV', `source purge ${reportsRevoked}/${continuation}`, JSON.stringify(reads))
    else expect(reads).toEqual(continuation ? [456, 2, 3, 0] : [1_544, 6, reportsRevoked ? 23 : 24, 2])
    expect(await f.t.run(ctx => ctx.db.get(source.snapshot))).toMatchObject({ evidencePurgedAt: expect.any(Number), effectiveStatus: 'unavailable' })
    expect((await f.t.run(ctx => ctx.db.get(source.excerpt)))?.excerpt).toBeUndefined()
  }
}, 30_000)

test('off-state Today learning generation retry matches pinned dev', async () => {
  const f = await fixture('learning', false)
  await f.t.run(async ctx => {
    await ctx.db.patch(f.ids.studySessionId, { status: 'blocked' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: f.ids.learningVoidId, origin: 'user_url', externalKey: 'off_today_source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: f.ids.learningVoidId, sourceIdentityId, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
    await ctx.db.insert('learnJobs', { userId, learningVoidId: f.ids.learningVoidId, blueprintRevisionId: f.ids.blueprintRevisionId, studyPlanRevisionId: f.ids.studyPlanRevisionId,
      studySessionId: f.ids.studySessionId, type: 'session_content_generation', status: 'blocked', revision: 1, idempotencyKey: 'off_today_prior', dispatchSupportingSourceSnapshotIds: [sourceSnapshotId] })
  })
  expectPinned('today.retry', await f.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, { studySessionId: f.ids.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'off_today_retry' }))
})

test.each([false, true])('off-state Today ready row with supported evidence matches pinned dev when started=%s', async started => {
  const f = await fixture('learning', started)
  await f.t.run(async ctx => {
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: f.ids.learningVoidId, origin: 'user_url', externalKey: 'off_today_evidence' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: f.ids.learningVoidId, sourceIdentityId, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId, locator: 'rule:1', excerpt: 'The rule applies.', rightsStatus: 'permitted' })
    const sessionContentClaimId = await ctx.db.insert('sessionContentClaims', { userId, sessionContentId: f.ids.sessionContentId, order: 0, claim: 'The rule applies.' })
    await ctx.db.insert('learnClaimSupports', { userId, sessionContentClaimId, sourceSnapshotId, sourceExcerptId, entailment: 'entailed', conflictStatus: 'clear', evidenceStatus: 'evidence_available', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
  })
  expectPinned(`today.list.ready.${started}`, await f.owner.query(api.learnV2Today.getToday, {}))
  expectPinned(`today.read.ready.${started}`, await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.ids.studySessionId }))
})
