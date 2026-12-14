/// <reference types="vite/client" />
import { createHash } from 'node:crypto'
import { convexTest, type TestConvex } from 'convex-test'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { unzipSync } from 'fflate'
import { afterEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { authorizeExport } from '../../tests/fixtures/learn-v2-personal-export'
import { canvasFamilyFixture, canvasIdentity } from '../../tests/fixtures/learn-v2-canvas'
import { assessmentDeliveryFixture, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../../tests/fixtures/learn-v2-assessment-delivery'
import { seedMeasurementStorage } from '../../tests/fixtures/learn-v2-measurement-storage'
import { provisionParityPilot, seedParityPilotWork } from '../../tests/fixtures/learn-v2-pilot-work'
import { HELP_OWNER, helpConsumerFixture } from '../../tests/fixtures/learn-v2-help-consumers'
import { seedTeachingReads } from '../../tests/fixtures/learn-v2-teaching-reads'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from '../../convex/lib/learnV2ScorerConfig'
import { privacyDigest } from '../../convex/lib/learnV2ResponsePrivacy'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../../shared/adaptive-v2-pilot-policy'
import { LEARN_TODAY_CHECK_POINTER_VERSION } from '../../shared/learn-v2-today-check'
import { LEARN_V2_PUBLIC_API_VERSION } from '../../convex/lib/learnV2PublicContract'
import devGolden from '../../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import devRequests from '../../tests/fixtures/learn-v2-pilot-cost/dev-24532072-requests.json'
import { isAllowedModel, SERVER_DEFAULT_MODEL } from '../utils/models'
import { openOwnerCursor } from '../../convex/lib/ownerCursor'

const policy = vi.hoisted(() => ({ responses: false, pointers: false, enrollment: false, protocol: null as unknown, scorer: null as unknown }))
vi.mock('../../shared/learn-v2-measurement-storage-manifest', async original => {
  const actual = await original<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { reports: false,
    get responses() { return policy.responses }, get enrollment() { return policy.enrollment || policy.pointers },
    get delivery() { return policy.pointers }, get scoring() { return policy.pointers }, get todayCanvasChecks() { return policy.pointers } } }
})
vi.mock('../../shared/learn-phase-e-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-e-capabilities')>()
  return { ...original, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: { conceptIdentity: false, fsrsReviewClock: false, masteryLadder: false, learnerModel: false, learnerBriefModelContext: false, proofOfLearningUi: false } }
})
vi.mock('../../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-g-capabilities')>()
  return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
})
vi.mock('../../convex/lib/learnV2TeachingEpochRegistry', async importOriginal => {
  const original = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochRegistry')>()
  return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: [], FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: original.buildLearnTeachingEpochRegistry([]), LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
})
vi.mock('../../convex/lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../../convex/lib/learnV2MeasurementAssignment', async original => ({
  ...await original<typeof import('../../convex/lib/learnV2MeasurementAssignment')>(),
  getFrozenLearnMeasurementProtocol: () => policy.protocol,
}))
vi.mock('../../convex/lib/learnV2MeasurementScorerInventory', () => ({ getLearnMeasurementScorer: async () => policy.scorer }))
const query = vi.fn()
const mutation = vi.fn()
vi.mock('convex/browser', () => ({ ConvexHttpClient: class { setAuth() {}; query = query; mutation = mutation } }))

const identity = { subject: 'parity-owner', issuer: 'https://parity.example', tokenIdentifier: 'https://parity.example|parity-owner' }
const userId = identity.tokenIdentifier
const other = 'https://parity.example|parity-other'
const now = 1_800_000_000_001
const adaptiveManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
const modules = import.meta.glob('../../convex/**/*.ts')
type Test = TestConvex<typeof schema>
type Owner = ReturnType<Test['withIdentity']>
type Setup = 'no pilot' | 'another owner' | 'same owner'
type ReadCounts = { ranges: number, rows: number }

function measuredOwner(owner: Owner, reads: ReadCounts): Owner {
  return {
    ...owner,
    query: (async (reference: FunctionReference<'query'>, args: never) => await owner.query(async ctx => {
      const result = await ctx.runQuery(reference, args)
      const metrics = await ctx.meta.getTransactionMetrics()
      reads.ranges += metrics.databaseQueries.used
      reads.rows += metrics.documentsRead.used
      return result
    })) as Owner['query'],
    mutation: (async (reference: FunctionReference<'mutation'>, args: never) => await owner.mutation(async ctx => {
      const result = await ctx.runMutation(reference, args)
      const metrics = await ctx.meta.getTransactionMetrics()
      reads.ranges += metrics.databaseQueries.used
      reads.rows += metrics.documentsRead.used
      return result
    })) as Owner['mutation'],
  }
}

afterEach(() => {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, adaptiveManifest)
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers()
})

const ordinaryFolder = (ctx: MutationCtx, name: string) => ctx.db.insert('folders', { userId, name, documentCount: 0 })

async function folders(t: Test, count: number) {
  return await t.run(async ctx => {
    const ids: Id<'folders'>[] = []
    for (let i = 0; i < count; i++) ids.push(await ordinaryFolder(ctx, `Ordinary folder ${i}`))
    return ids
  })
}

async function studySpaceFixture(t: Test, ownerId: string, count = 1, ordinary = false) {
  return await t.run(async ctx => {
    const title = ordinary ? 'Ordinary study space' : 'Equal Groups pilot'
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: title, documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: ownerId, folderId, title,
      status: ordinary ? 'scheduled' : 'draft', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: ownerId, learningVoidId, blueprintId,
      revision: 1, recordRevision: 1, status: ordinary ? 'accepted' : 'draft', createdAt: now, updatedAt: now })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId: ownerId, blueprintRevisionId, order: 0, title, depth: 'working' })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: ownerId, learningVoidId, studyPlanId, revision: 1,
      blueprintRevisionId, blueprintRecordRevision: 1, status: ordinary ? 'accepted' : 'draft', createdAt: now, updatedAt: now })
    if (ordinary) {
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    }
    const members = [['folders', folderId], ['learningVoids', learningVoidId], ['learnBlueprints', blueprintId],
      ['learnBlueprintRevisions', blueprintRevisionId], ['learnObjectives', objectiveId], ['studyPlans', studyPlanId], ['studyPlanRevisions', studyPlanRevisionId]] as const
    const sessionIds = []
    for (let i = 0; i < count; i++) sessionIds.push(await ctx.db.insert('studySessions', { userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId,
      status: ordinary || i === 0 ? 'planned' : 'completed', revision: 1, scheduledStartAt: now + i - 1,
      schedulerVersion: ordinary && i % 2 ? 'ordinary-scheduler.v1' : undefined }))
    return { marker: { userId: ownerId, folderId, learningVoidId, objectiveId, creationKey: 'pilot-cost-parity' },
      members: [...members, ...sessionIds.map(id => ['studySessions', id] as const)], sessionIds }
  })
}

async function largeTasks(t: Test, owner: Owner, count: number, kib: number) {
  const [folderId] = await folders(t, 1)
  const taskIds = []
  for (let i = 0; i < count; i++) {
    const { taskId } = await owner.mutation(api.tasks.create, { folderId: folderId!, type: 'quiz-generation',
      title: `Ordinary task ${i}`, metadata: { payload: 'x'.repeat(kib * 1024) } })
    taskIds.push(taskId)
  }
  return taskIds
}

async function journeyFixtures(t: Test, count: number) {
  const folderIds = await folders(t, count)
  return await t.run(async ctx => {
    const ids: Id<'learningVoids'>[] = []
    for (const [i, folderId] of folderIds.entries()) ids.push(await ctx.db.insert('learningVoids', { userId, folderId,
      title: `Ordinary Void ${i}`, status: 'draft', revision: 1, createdAt: now, updatedAt: now }))
    return ids
  })
}

async function createCourse(ctx: MutationCtx, folderId: Id<'folders'>, index: number) {
  return await ctx.db.insert('courses', { userId, folderId, title: `Ordinary course ${index}`, status: 'ready', sourceType: 'folder',
    sourceConfidence: { docCount: 0, webPercent: 0 }, pace: 'steady', outlineSections: [], completedSectionCount: 0,
    totalSectionCount: 0, webSearchEnabled: false, createdAt: now, updatedAt: now })
}

async function loadScopedChat(owner: Owner, folderIds: Id<'folders'>[], rootFolderId = folderIds[0]!) {
  query.mockReset().mockImplementation((reference: FunctionReference<'query'>, args: never) => owner.query(reference, args))
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('createError', (error: { message: string }) => Object.assign(new Error(error.message), error))
  vi.stubGlobal('useRuntimeConfig', () => ({ betterAuthSecret: 'synthetic-parity-message-signing', public: { convex: { url: 'https://parity.example' } } }))
  vi.stubGlobal('getConvexTokenIdentifier', () => userId)
  vi.stubGlobal('isAllowedModel', isAllowedModel)
  vi.stubGlobal('SERVER_DEFAULT_MODEL', SERVER_DEFAULT_MODEL)
  vi.stubGlobal('readBody', async () => ({ query: 'Explain the source', model: SERVER_DEFAULT_MODEL, folderId: rootFolderId, scope: { folderIds } }))
  vi.stubGlobal('getRequestHeader', () => 'pilot-cost-parity')
  vi.stubGlobal('searchDocuments', vi.fn(async () => ({ data: [] })))
  vi.stubGlobal('fetchFolderDocs', vi.fn(async () => []))
  vi.stubGlobal('generateCompletion', vi.fn(async () => ({ model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: 'Ordinary answer' } }] })))
  const chat = (await import('./rag/chat.post')).default
  const result = await chat({ context: { convexToken: 'fixture-token' } } as never)
  expect(result).toMatchObject({ answer: 'Ordinary answer', sources: [] })
  expect(query.mock.calls.map(([reference]) => getFunctionName(reference))).toEqual(folderIds.includes(rootFolderId)
    ? ['folders:resolveScope'] : ['folders:resolveScope', 'learnV2PilotSpaces:assertRouteTarget'])
  return result
}

async function loadExportZip(owner: Owner, pilotWork?: { learningVoidId: Id<'learningVoids'>, open: boolean }) {
  query.mockReset().mockImplementation((reference: FunctionReference<'query'>, args: never) => owner.query(reference, args))
  mutation.mockReset().mockImplementation((reference: FunctionReference<'mutation'>, args: never) => owner.mutation(reference, args))
  vi.stubEnv('CONVEX_URL', 'https://parity.example')
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('setResponseHeader', vi.fn())
  vi.stubGlobal('sendStream', (_event: unknown, stream: ReadableStream) => new Response(stream).arrayBuffer())
  const exportZip = (await import('./export/me.get')).default
  const buffer = await exportZip({ context: { convexToken: 'fixture-token' } } as never)
  const entries = unzipSync(new Uint8Array(buffer))
  const manifest = JSON.parse(Buffer.from(entries['manifest.json']!).toString('utf8'))
  expect(entries).not.toHaveProperty('learnSeparationProofs.json')
  expect(manifest.counts).not.toHaveProperty('learnSeparationProofs')
  expect(manifest.measurementStorage.policies.map((entry: { collection: string }) => entry.collection)).not.toContain('learnSeparationProofs')
  return Object.entries(entries).map(([file, bytes]) => {
    if (pilotWork && file === 'learnAssessmentOpportunities.json') {
      const checks = JSON.parse(Buffer.from(bytes).toString('utf8')) as { learningVoidId?: string, phase: string }[]
      expect(checks.filter(row => row.learningVoidId === pilotWork.learningVoidId)).toMatchObject([{ phase: pilotWork.open ? 'ready' : 'cancelled' }])
      return [file, checks.filter(row => row.learningVoidId !== pilotWork.learningVoidId)]
    }
    return [file, Buffer.from(bytes).toString('base64')]
  })
}

async function seedPointerWorkload(t: Test, owner: Owner, count: number) {
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-today-cursor-secret')
  const definition = { configurationId: 'parity.measurement.v1', configurationVersion: 'parity.measurement.v1', kind: 'measurement_rubric' as const,
    requestedModel: 'synthetic/model', endpoint: null, identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model',
      family: 'synthetic', snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
  const saved = await sealLearnScorerConfiguration(definition)
  const baseline = { ...definition, configurationId: 'parity.baseline.v1', kind: 'legacy_baseline' as const }
  const baselineSaved = await sealLearnScorerConfiguration(baseline)
  const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1', configurations: [{ definition, expectedDigest: saved.binding.configurationDigest },
    { definition: baseline, expectedDigest: baselineSaved.binding.configurationDigest }], legacyAllowlist: [baseline.configurationId], prospectiveConfigurationId: null })
  policy.scorer = { registry, saved }
  policy.protocol = { ...syntheticDeliveryProtocol(now), scoringBinding: saved.binding }
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', adaptiveManifest.version)
  for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true, startsAt: new Date(now - 86_400_000).toISOString(),
    endsAt: new Date(now + 40 * 86_400_000).toISOString(),
    cohort: { ...adaptiveManifest.cohort, subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', canvasIdentity.tokenIdentifier])] },
    modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...adaptiveManifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...adaptiveManifest.rollback, ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', canvasIdentity.tokenIdentifier]) } })
  for (let i = 0; i < count; i++) {
    const f = await canvasFamilyFixture(saved.binding, { test: t, rubric: true, fixtureKey: `parity-pointer-${i}` })
    await t.run(async ctx => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', canvasIdentity.tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
    })
    await publishDeliveryTeaching(f)
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: `parity_pointer_start_${i}`, entryPoint: 'today' })).toMatchObject({ status: 'assessment' })
  }
}

async function devTodayCursor(t: Test, cursor: string, count: 5 | 7 | 9) {
  const state = JSON.parse((await openOwnerCursor('today-checks-v3', canvasIdentity.tokenIdentifier, cursor))!)
  const position = await t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q =>
    q.eq('userId', canvasIdentity.tokenIdentifier).eq('delayedCheckId', state.position.delayedCheckId)).unique())
  if (!position) throw new Error('Missing Today fixture boundary')
  expect(state.position).toEqual({ closeAt: position.closeAt, delayedCheckId: position.delayedCheckId, learningVoidId: position.learningVoidId })
  const devPosition = { closeAt: position.closeAt, delayedCheckId: position.delayedCheckId }
  const legacy = `today-checks-v2:${encodeURIComponent(JSON.stringify({ ...state, position: devPosition }))}`
  expect(createHash('sha256').update(JSON.stringify(legacy)).digest('hex')).toBe(devGolden.legacyTodayCursorSha256[count])
  const ownedLegacy = `today-checks-v2:${encodeURIComponent(JSON.stringify({ ...state, position }))}`
  return { cursor: legacy, ownedLegacy, position }
}

const pointerVersion = LEARN_TODAY_CHECK_POINTER_VERSION

async function seedDevTodayResume(t: Test) {
  const owner = t.withIdentity(canvasIdentity)
  await seedPointerWorkload(t, owner, 7)
  const first = await owner.query(api.learnV2Today.getCheckPointers, { pointerVersion })
  expect(first.checks).toHaveLength(4)
  return await devTodayCursor(t, first.continueCursor!, 7)
}

async function pointerWorkload(t: Test, owner: Owner, count: 5 | 9 = 5) {
  await seedPointerWorkload(t, owner, count)
  return async () => {
    const first = await owner.query(api.learnV2Today.getCheckPointers, { pointerVersion })
    expect(first).toMatchObject({ status: 'available', isDone: false })
    expect(first.checks).toHaveLength(4)
    const second = await owner.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor: first.continueCursor! })
    expect(second).toMatchObject({ status: 'available', isDone: count === 5, continueCursor: count === 5 ? null : expect.stringMatching(/^today-checks-v3:/u) })
    expect(first.checks.length + second.checks.length).toBe(Math.min(8, count))
    const { cursor: devCursor, ownedLegacy } = await devTodayCursor(t, first.continueCursor!, count)
    const unmeasuredOwner = t.withIdentity(canvasIdentity)
    await expect(unmeasuredOwner.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor: devCursor })).resolves.toEqual(second)
    await expect(unmeasuredOwner.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor: ownedLegacy })).resolves.toEqual(second)
    const otherOwner = t.withIdentity(identity)
    await otherOwner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
    const signed = first.continueCursor!
    const byte = signed.indexOf(':') + 1
    const tampered = `${signed.slice(0, byte)}${signed[byte] === 'a' ? 'b' : 'a'}${signed.slice(byte + 1)}`
    for (const [reader, cursor] of [[unmeasuredOwner, tampered], [otherOwner, signed], [otherOwner, ownedLegacy]] as const) {
      await expect(reader.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor }))
        .resolves.toEqual({ status: 'restart_required', reasonCode: 'cursor_invalid', checks: [], isDone: false, continueCursor: null })
    }
    if (second.continueCursor) {
      const next = await unmeasuredOwner.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor: second.continueCursor })
      expect(next).toMatchObject({ status: 'available', isDone: true, continueCursor: null })
      expect(next.checks).toHaveLength(count - 8)
      expect(await otherOwner.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor: second.continueCursor }))
        .toMatchObject({ status: 'restart_required', reasonCode: 'cursor_invalid', checks: [] })
    }
    return [{ ...first, continueCursor: devCursor }, second]
  }
}

type Case = {
  endpoint: string
  pilotFirst?: boolean
  responses?: boolean
  pointers?: boolean
  enrollment?: boolean
  branchOnly?: boolean
  compactRanges?: number
  ownPilotReads?: ReadCounts
  pilotSessions?: number
  setup: (t: Test, owner: Owner) => Promise<(pilot: Awaited<ReturnType<typeof studySpaceFixture>>, condition: Setup, openPilotWork?: boolean) => Promise<unknown>>
}

const cases: Case[] = [
  {
    endpoint: 'withheld operational export pagination',
    setup: async (t, owner) => {
      await t.run(async ctx => {
        const base = { userId, storageVersion: 'learn-v2.measurement-storage.v1' as const, createdAt: now }
        for (let i = 0; i < 9; i++) {
          await ctx.db.insert('learnMeasurementDueWork', { ...base, key: `parity-assignment-${i}`, kind: 'assignment',
            state: 'terminal', dueAt: now, nextAttemptAt: now, attempts: 0, generation: 1, updatedAt: now })
          await ctx.db.insert('learnMeasurementReportViewerGrants', { ...base, cohortVersion: 'parity-cohort.v1', epoch: `parity-epoch-${i}`,
            principalBindingVersion: 'parity-binding.v1', grantVersion: 'parity-grant.v1', status: 'active', grantedAt: now, expiresAt: now + 60_000 })
        }
      })
      const legacyDueWork = await t.run(ctx => ctx.db.query('learnMeasurementDueWork')
        .withIndex('by_userId', q => q.eq('userId', userId)).paginate({ cursor: null, numItems: 8 }))
      return async () => {
        const authorizationId = await authorizeExport(t.withIdentity(identity))
        const results = []
        for (const collection of ['learnMeasurementDueWork', 'learnMeasurementReportViewerGrants'] as const) {
          const input = { collection, authorizationId }
          const first = await owner.query(api.dataExport.getUserDataPage, { ...input, paginationOpts: { cursor: null, numItems: 8 } })
          expect(first, collection).toMatchObject({ page: [], isDone: false, continueCursor: expect.any(String) })
          expect(first.continueCursor, collection).not.toBe('')
          const last = await owner.query(api.dataExport.getUserDataPage, { ...input, paginationOpts: { cursor: first.continueCursor, numItems: 8 } })
          expect(last, collection).toMatchObject({ page: [], isDone: true })
          expect(last.continueCursor, collection).not.toBe(first.continueCursor)
          const metadata = ({ page, isDone, continueCursor }: typeof first) => ({ page, isDone, hasCursor: continueCursor !== '' })
          results.push({ collection, first: metadata(first), last: metadata(last) })
          if (collection === 'learnMeasurementDueWork') {
            const legacy = await owner.query(api.dataExport.getUserDataPage, { ...input, paginationOpts: { cursor: legacyDueWork.continueCursor, numItems: 8 } })
            expect(metadata(legacy)).toEqual(metadata(last))
          }
        }
        return results
      }
    },
  },
  {
    endpoint: 'ordinary thread history resume',
    setup: async (t, owner) => {
      const ids = await t.run(async ctx => {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
        await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now } })
        const rows = []
        for (let i = 0; i < 17; i++) rows.push(await ctx.db.insert('learningThreads', {
          userId, originalNeed: `Ordinary thread ${i}`, outcomeProvenance: 'need_fallback', authorityKind: 'standalone',
          intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, evidenceState: 'none', lifecycle: 'ready',
          revision: 1, createdAt: now - 100, updatedAt: now - 20 + i,
        }))
        return rows.reverse()
      })
      return async (_pilot, condition) => {
        const first = await t.withIdentity(identity).query(api.learnAdaptive.listThreadHistory, { cursor: null })
        expect(first.page.map(row => row.threadId)).toEqual(ids.slice(0, 8))
        if (condition === 'same owner') expect(first.continueCursor).toMatch(/^pilot-ordinary-v1:/u)
        const { page, isDone } = await owner.query(api.learnAdaptive.listThreadHistory, { cursor: first.continueCursor })
        expect(page.map(row => row.threadId)).toEqual(ids.slice(8, 16))
        return { page: page.map(({ threadId: _id, ...row }) => row), isDone }
      }
    },
  },
  {
    endpoint: 'setReferenceScope with 512 references',
    setup: async (t, owner) => {
      const [folderId, ...folderIds] = await folders(t, 257)
      const fileIds = await t.run(async ctx => {
        const ids: Id<'documents'>[] = []
        for (let i = 0; i < 256; i++) ids.push(await ctx.db.insert('documents', { userId, folderId: folderId!,
          filename: `Source ${i}`, status: 'failed', fileSize: 1 }))
        return ids
      })
      return async () => {
        const result = await owner.mutation(api.folders.setReferenceScope, { folderId: folderId!, scope: { folderIds, fileIds } })
        const stored = (await t.run(ctx => ctx.db.get(folderId!)))?.referenceScope
        expect(stored).toEqual({ folderIds, fileIds })
        expect(result).toEqual({ cleared: false })
        return { result, stored }
      }
    },
  },
  {
    endpoint: 'setReferenceScope with 2,047 references',
    setup: async (t, owner) => {
      const [folderId] = await folders(t, 1)
      const fileIds = await t.run(async ctx => {
        const ids: Id<'documents'>[] = []
        for (let i = 0; i < 2_048; i++) ids.push(await ctx.db.insert('documents', { userId, folderId: folderId!,
          filename: `Source ${i}`, status: 'failed', fileSize: 1 }))
        return ids
      })
      return async () => {
        await expect(owner.mutation(api.folders.setReferenceScope, { folderId: folderId!, scope: { fileIds } })).rejects.toThrow(/database queries|index ranges/u)
        const result = await owner.mutation(api.folders.setReferenceScope, { folderId: folderId!, scope: { fileIds: fileIds.slice(0, 2_047) } })
        const stored = (await t.run(ctx => ctx.db.get(folderId!)))?.referenceScope
        return { result, stored }
      }
    },
  },
  {
    endpoint: 'resolveScope with 1,365 folders',
    setup: async (t, owner) => {
      const folderIds = await folders(t, 1_366)
      return async () => {
        await expect(owner.query(api.folders.resolveScope, { folderIds })).rejects.toThrow(/database queries|index ranges/u)
        const atLimit = folderIds.slice(0, 1_365)
        const result = await owner.query(api.folders.resolveScope, { folderIds: atLimit })
        expect(result.ownedFolderIds).toEqual(atLimit)
        return result
      }
    },
  },
  {
    endpoint: 'scoped chat with 1,365 folders',
    setup: async (t, owner) => {
      const folderIds = await folders(t, 1_366)
      return async () => {
        await expect(loadScopedChat(owner, folderIds)).rejects.toThrow(/database queries|index ranges/u)
        return await loadScopedChat(owner, folderIds.slice(0, 1_365))
      }
    },
  },
  {
    endpoint: 'root folders at 50',
    setup: async (t, owner) => {
      const ids = await folders(t, 50)
      return async () => {
        const listed = await owner.query(api.folders.listTopLevelFolders, {})
        expect(listed.map(row => row._id)).toEqual([...ids].reverse())
        return listed
      }
    },
  },
  {
    endpoint: 'all folders at 500',
    pilotFirst: true,
    setup: async (t, owner) => {
      const ids = await folders(t, 500)
      return async () => {
        const listed = await owner.query(api.folders.listAllFolders, {})
        expect(listed.map(row => row._id)).toEqual(ids)
        return listed
      }
    },
  },
  ...[true, false].map((detail): Case => ({
    endpoint: detail ? 'quiz detail at 200 questions' : 'quiz folder at 100 quizzes',
    setup: async (t, owner) => {
      const { folderId, id } = await t.run(async ctx => {
        const folderId = await ordinaryFolder(ctx, 'Quiz folder')
        for (let index = 0; index < 99; index++) {
          await ctx.db.insert('quizzes', { userId, folderId, title: `Ordinary quiz ${index}`, status: 'ready' })
        }
        const id = await ctx.db.insert('quizzes', { userId, folderId, title: 'Ordinary quiz detail', status: 'ready' })
        for (let order = 0; order < 200; order++) {
          await ctx.db.insert('quizQuestions', { userId, quizId: id, order, type: 'free-response',
            question: `Ordinary question ${order}`, correctAnswer: 'Answer' })
        }
        return { folderId, id }
      })
      return async () => {
        if (detail) {
          const result = await owner.query(api.quizzes.getWithQuestions, { id })
          expect(result?.questions).toHaveLength(200)
          return result
        }
        const result = await owner.query(api.quizzes.listByFolder, { folderId })
        expect(result).toHaveLength(100)
        return result
      }
    },
  })),
  {
    endpoint: 'conversation detail, list and replay at 500 messages',
    setup: async (t, owner) => {
      const id = await t.run(async ctx => {
        const folderId = await ordinaryFolder(ctx, 'Conversation folder')
        const conversationId = await ctx.db.insert('conversations', { userId, folderId, title: 'Ordinary conversation' })
        for (let index = 0; index < 500; index++) {
          await ctx.db.insert('messages', { userId, conversationId, role: 'user', content: `Ordinary message ${index}` })
        }
        return conversationId
      })
      return async () => {
        const conversation = await owner.query(api.conversations.getConversation, { id })
        const list = await owner.query(api.messages.listByConversation, { conversationId: id })
        const replay = await owner.mutation(api.messages.replayByConversation, { conversationId: id, idempotencyKey: 'ordinary_replay_parity' })
        expect(list).toHaveLength(500)
        expect(replay.messages).toEqual(list)
        return { conversation, list, replay }
      }
    },
  },
  {
    endpoint: 'large task detail at 1,023 KiB',
    setup: async (t, owner) => {
      const [taskId] = await largeTasks(t, owner, 1, 1023)
      return async () => {
        const result = await owner.query(api.tasks.get, { taskId: taskId! })
        expect(result?._id).toBe(taskId)
        return result
      }
    },
  },
  {
    endpoint: 'course detail',
    setup: async (t, owner) => {
      const id = await t.run(async ctx => await createCourse(ctx, await ordinaryFolder(ctx, 'Course detail folder'), 0))
      return async () => {
        const result = await owner.query(api.courses.get, { id })
        expect(result?._id).toBe(id)
        return result
      }
    },
  },
  {
    endpoint: 'flashcard room at 200 cards',
    setup: async (t, owner) => {
      const roomId = await t.run(async ctx => {
        const folderId = await ordinaryFolder(ctx, 'Flashcard folder')
        const roomId = await ctx.db.insert('flashcardRooms', { userId, folderId, title: 'Ordinary cards', updatedAt: now, cardCount: 200 })
        for (let displayOrder = 0; displayOrder < 200; displayOrder++) {
          await ctx.db.insert('flashcardRoomCards', { userId, roomId, displayOrder, term: `Term ${displayOrder}`, definition: 'Definition' })
        }
        return roomId
      })
      return async () => {
        const result = await owner.query(api.flashcardRooms.getRoom, { roomId })
        expect(result?.cards).toHaveLength(200)
        return result
      }
    },
  },
  {
    endpoint: 'audio detail and interjection metadata',
    setup: async (t, owner) => {
      const id = await t.run(async ctx => {
        const folderId = await ordinaryFolder(ctx, 'Audio folder')
        return await ctx.db.insert('audioOverviews', { userId, folderId, title: 'Ordinary audio', status: 'ready', turns: [],
          totalDurationMs: 0, voiceProfile: { hostA: 'asteria', hostB: 'orion' } })
      })
      return async () => {
        const overview = await owner.query(api.audioOverviews.getWithTurns, { id })
        const metadata = await owner.query(api.audioOverviews.getInterjectionMetadata, { id })
        expect(overview?._id).toBe(id)
        expect(metadata?._id).toBe(id)
        return { overview, metadata }
      }
    },
  },
  ...[false, true].map((responses): Case => ({
    endpoint: `scoped help admission and delivery at 64 references, responses ${responses ? 'on' : 'off'}`,
    responses,
    ...(responses ? {} : { compactRanges: 2 }),
    ownPilotReads: { ranges: responses ? 2 : 4, rows: 2 },
    setup: async (t, owner) => {
      const ids = await folders(t, 64)
      return async () => {
        const args = { version: 'learn-v2.help-admission.v1' as const, kind: 'chat' as const, idempotencyKey: 'ordinary_help_parity',
          scope: { references: ids.map(id => ({ kind: 'folder' as const, id })) } }
        const admission = await owner.mutation(api.learnV2Assistance.admitHelp, args)
        const delivery = await owner.mutation(api.learnV2Assistance.deliverHelp, args)
        expect(admission).toEqual({ version: args.version, status: 'ordinary' })
        expect(delivery).toEqual(admission)
        return { admission, delivery }
      }
    },
  })),
  {
    endpoint: 'scoped help with an open ordinary check',
    responses: true,
    ownPilotReads: { ranges: 0, rows: 1 },
    setup: async (t, owner) => {
      const folderId = await t.run(async ctx => {
        const fixture = await seedMeasurementStorage(ctx, userId)
        await ctx.db.patch(fixture.rows.learnAssessmentOpportunities, { phase: 'test_open', openAt: now - 5,
          closeAt: now + 60_000, submissionId: undefined })
        return fixture.folderId
      })
      return async () => {
        const args = { version: 'learn-v2.help-admission.v1' as const, kind: 'chat' as const, idempotencyKey: 'ordinary_open_help_parity',
          ordinaryOnly: true, scope: { references: [{ kind: 'folder' as const, id: folderId }] } }
        const result = await owner.mutation(api.learnV2Assistance.admitHelp, args)
        expect(result).toMatchObject({ status: 'denied', reasonCode: 'test_open' })
        return result
      }
    },
  },
  ...[false, true].map((responses): Case => ({
    endpoint: `personal export with 8 × 1023 KiB tasks, responses ${responses ? 'on' : 'off'}`,
    responses,
    compactRanges: responses ? 0 : 1,
    ownPilotReads: { ranges: 0, rows: 4 },
    setup: async (t, owner) => {
      const ids = await largeTasks(t, owner, 8, 1023)
      await largeTasks(t, owner, 1, 1)
      return async () => {
        const result = await owner.query(api.dataExport.getUserDataPage, { collection: 'tasks',
          authorizationId: await authorizeExport(owner), paginationOpts: { cursor: null, numItems: 9 } })
        expect(result.page.map(row => row._id)).toEqual(ids.slice(0, 8))
        return result
      }
    },
  })),
  ...[false, true].map((responses): Case => ({
    endpoint: `ordinary ZIP, responses ${responses ? 'on' : 'off'}`,
    responses,
    compactRanges: responses ? 0 : 1,
    ownPilotReads: { ranges: 14, rows: responses ? 291 : 292 },
    setup: async (t, owner) => {
      await largeTasks(t, owner, 1, 1)
      return async (pilot, _condition, open) => await loadExportZip(owner, open === undefined ? undefined : { learningVoidId: pilot.marker.learningVoidId, open })
    },
  })),
  {
    endpoint: 'route guard with 18 × 960 KiB tasks',
    branchOnly: true,
    setup: async (t, owner) => {
      const targets = (await largeTasks(t, owner, 18, 960)).map(id => ({ table: 'tasks', id }))
      return async () => {
        const result = await owner.query(api.learnV2PilotSpaces.assertRouteTarget, { references: [], targets })
        expect(result).toBeNull()
        return result
      }
    },
  },
  {
    endpoint: 'route guard with 512 sessions and populated pilot membership',
    branchOnly: true,
    pilotSessions: 128,
    setup: async (t, owner) => {
      const { sessionIds } = await studySpaceFixture(t, userId, 512, true)
      const targets = sessionIds.map(id => ({ table: 'studySessions', id }))
      return async (pilot, condition) => {
        const check = (targets: { table: string, id: string }[]) => owner.query(api.learnV2PilotSpaces.assertRouteTarget, { references: [], targets })
        const result = await check(targets)
        const mixed = check([...targets.slice(1), { table: 'studySessions', id: pilot.sessionIds[127]! }])
        if (condition === 'same owner') await expect(mixed).rejects.toThrow('pilot_space_generation_off')
        else await expect(mixed).resolves.toBeNull()
        expect(result).toBeNull()
        return result
      }
    },
  },
  {
    endpoint: 'courses at 100',
    setup: async (t, owner) => {
      const ids = await t.run(async ctx => {
        const folderId = await ordinaryFolder(ctx, 'Course folder')
        const ids: Id<'courses'>[] = []
        for (let i = 0; i < 100; i++) ids.push(await createCourse(ctx, folderId, i))
        return ids
      })
      return async () => {
        const result = await owner.query(api.courses.listByUser, {})
        expect(result.map(row => row._id)).toEqual([...ids].reverse())
        return result
      }
    },
  },
  {
    endpoint: 'due review items at 200',
    setup: async (t, owner) => {
      const ids = await t.run(async ctx => {
        const folderId = await ordinaryFolder(ctx, 'Review folder')
        const courseId = await createCourse(ctx, folderId, 0)
        const sectionId = await ctx.db.insert('courseSections', { userId, courseId, order: 0, title: 'Ordinary review section',
          knowledgeType: 'factual', status: 'ready', masteryLevel: 'new', contentBlocks: [] })
        const ids: Id<'reviewItems'>[] = []
        for (let i = 0; i < 200; i++) ids.push(await ctx.db.insert('reviewItems', { userId, courseId, sectionId,
          prompt: `Ordinary review ${i}`, answer: 'Answer', easeFactor: 2.5, interval: 1, repetitions: 1, nextReviewDate: '2000-01-01', flagged: false, createdAt: now }))
        return ids
      })
      return async () => {
        const result = await owner.query(api.reviewItems.listDueForUser, {})
        expect(result.map(row => row._id)).toEqual(ids)
        return result
      }
    },
  },
  {
    endpoint: 'Hub at 32 Voids',
    setup: async (t, owner) => {
      const ids = await journeyFixtures(t, 32)
      return async () => {
        const result = await owner.query(api.learnV2Journey.listHub, {})
        expect(result.items.map(row => row._id)).toEqual([...ids].reverse())
        return result
      }
    },
  },
  {
    endpoint: 'Current Mission at 32 Voids',
    setup: async (t, owner) => {
      const ids = await journeyFixtures(t, 32)
      return async () => {
        const result = await owner.query(api.learnV2Journey.getCurrentMission, {})
        expect(result?.learningVoid._id).toBe(ids.at(-1))
        return result
      }
    },
  },
  {
    endpoint: 'first ordinary check grant',
    responses: true,
    enrollment: true,
    setup: async (t, owner) => {
      policy.protocol = syntheticDeliveryProtocol(now)
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const { graph, begun } = await assessmentDeliveryFixture({ identity, test: t })
      const enrolled = await owner.mutation(api.learnV2Measurement.enrollProspect, { studySessionId: graph.studySessionId, familyId: begun.familyId, entryPoint: 'today' })
      expect(enrolled.status).toBe('admitted')
      const opportunity = (await t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_assignmentId_and_horizonDays', q => q.eq('userId', userId)
          .eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique()))!
      return async () => {
        const result = await owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, { version: LEARN_V2_PUBLIC_API_VERSION,
          assessmentOpportunityId: opportunity._id, expectedRevision: opportunity.revision, idempotencyKey: 'ordinary_first_grant' })
        if (result.status !== 'granted') throw new Error(JSON.stringify(result))
        expect(result.assessmentOpportunityId).toBe(opportunity._id)
        expect((await t.run(ctx => ctx.db.get(result.deliveryGrantId)))?.assessmentOpportunityId).toBe(opportunity._id)
        return { ...result, deliveryGrantId: 'ordinary grant' }
      }
    },
  },
  {
    endpoint: 'Today at 128 sessions',
    responses: true,
    setup: async (t, owner) => {
      const { sessionIds } = await studySpaceFixture(t, userId, 128, true)
      return async () => {
        const result = await owner.query(api.learnV2Today.getToday, {})
        expect(result).toMatchObject({ status: 'pending', sessionId: sessionIds[0] })
        return result
      }
    },
  },
  { endpoint: 'Today check pointers across two pages', responses: true, pointers: true, setup: pointerWorkload },
  {
    endpoint: 'Today resumes a dev cursor', responses: true, pointers: true,
    setup: async (t, owner) => {
      const { cursor } = await seedDevTodayResume(t)
      return async () => await owner.query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor })
    },
  },
]

test('a validated dev Today position resumes and issues an owner-bound continuation', async () => {
  policy.responses = true
  policy.pointers = true
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity(canvasIdentity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: canvasIdentity.tokenIdentifier, enabled: true })
  await (await pointerWorkload(t, owner, 9))()
})

test('a dev Today cursor resumes after its boundary folder is deleted', async () => {
  policy.responses = true
  policy.pointers = true
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity(canvasIdentity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: canvasIdentity.tokenIdentifier, enabled: true })
  const { cursor, position } = await seedDevTodayResume(t)
  const folderId = await t.run(async ctx => (await ctx.db.get(position.learningVoidId))!.folderId)
  await owner.mutation(api.folders.deleteFolder, { id: folderId })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await t.run(ctx => ctx.db.get(position._id))).toBeNull()

  const reads: ReadCounts = { ranges: 0, rows: 0 }
  const resumed = await measuredOwner(owner, reads).query(api.learnV2Today.getCheckPointers, { pointerVersion, cursor })
  expect(resumed).toMatchObject({ status: 'available', reasonCode: null, isDone: true, continueCursor: null })
  expect(resumed.checks).toHaveLength(3)
  expect(createHash('sha256').update(JSON.stringify(resumed)).digest('hex')).toBe(devGolden.sha256['Today resumes a dev cursor'])
  expect(reads).toEqual(devGolden.legacyTodayResumeAfterDeletion)
})

test.each([false, true])('ZIP authorization pages keep ordinary read costs with open pilot work, responses=%s', async responses => {
  policy.responses = responses
  vi.useFakeTimers()
  vi.setSystemTime(now)
  for (const openPilot of [false, true]) {
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    await t.run(async ctx => {
      await ordinaryFolder(ctx, 'Ordinary ZIP folder')
      const templateOwner = 'https://parity.example|authorization-template'
      const template = await seedMeasurementStorage(ctx, templateOwner)
      const { _id, _creationTime, ...fields } = (await ctx.db.get(template.rows.learnAssessmentOpportunities))!
      for (let check = 0; check < 9; check++) await ctx.db.insert('learnAssessmentOpportunities', {
        ...fields, userId, delayedCheckId: `zip-auth-${check}`, phase: 'ready', submissionId: undefined,
      })
      if (openPilot) await seedParityPilotWork(ctx, userId, _id, true, undefined, templateOwner)
    })
    const profile = []
    let position: { authorizationId?: Id<'learnAssessmentExposures'>, cursor?: string } = {}
    for (let page = 0; page < 2; page++) {
      const reads: ReadCounts = { ranges: 0, rows: 0 }
      const result = await measuredOwner(owner, reads).mutation(api.dataExport.authorizePersonalExport, position)
      expect(result.done).toBe(page === 1)
      profile.push(reads)
      position = { authorizationId: result.authorizationId, cursor: result.cursor ?? undefined }
    }
    const expected = devGolden.personalExportAuthorizationPages.map((page, index) =>
      index === 0 && !openPilot ? { ...page, ranges: page.ranges + 1 } : page)
    expect(profile, `open pilot=${openPilot}`).toEqual(expected)
  }
})

test.each(cases)('$endpoint preserves ordinary results and read budgets across pilot setups', async ({ endpoint, pilotFirst, responses, pointers, enrollment, branchOnly, compactRanges, ownPilotReads, pilotSessions, setup }) => {
  policy.responses = responses ?? false
  policy.pointers = pointers ?? false
  policy.enrollment = enrollment ?? false
  policy.protocol = null
  policy.scorer = null
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const setups: { condition: Setup, openPilotWork?: boolean }[] = [
    { condition: 'no pilot' }, { condition: 'another owner' }, { condition: 'same owner' },
    { condition: 'same owner', openPilotWork: false }, { condition: 'same owner', openPilotWork: true },
  ]
  const results = new Map<Setup, unknown>()
  let idlePilot: { result: unknown, reads: ReadCounts } | undefined
  const requestingIdentity = pointers ? canvasIdentity : identity
  for (const { condition, openPilotWork } of setups) {
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity(requestingIdentity)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: requestingIdentity.tokenIdentifier, enabled: true })
    const pilotOwner = condition === 'same owner' ? requestingIdentity.tokenIdentifier : other
    const earlyPilot = pilotFirst ? await studySpaceFixture(t, pilotOwner, pilotSessions) : null
    const reads: ReadCounts = { ranges: 0, rows: 0 }
    const workload = await setup(t, measuredOwner(owner, reads))
    const pilot = earlyPilot ?? await studySpaceFixture(t, pilotOwner, pilotSessions)
    if (condition !== 'no pilot') await t.run(async ctx => {
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', pilot.marker)
      await ctx.db.patch(pilot.marker.folderId, { pilotSpaceId: pilot.marker.learningVoidId })
      await ctx.db.patch(pilot.marker.learningVoidId, { pilotScoped: true })
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', pilotOwner)).unique()
      if (user) await ctx.db.patch(user._id, { hasPilotAuthority: true })
      for (const [table, rowId] of pilot.members) {
        await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
        if (table !== 'folders') await ctx.db.patch(rowId, { pilotScoped: true })
      }
      if (openPilotWork !== undefined) {
        const template = await seedMeasurementStorage(ctx, 'https://parity.example|pilot-work-template')
        await seedParityPilotWork(ctx, pilotOwner, template.rows.learnAssessmentOpportunities, openPilotWork, markerId, template.base.userId)
      }
    })
    reads.ranges = 0
    reads.rows = 0
    const result = await workload(pilot, condition, openPilotWork)
    if (openPilotWork !== undefined) {
      if (openPilotWork) expect({ result, reads }, 'open pilot work').toEqual(idlePilot)
      else idlePilot = { result, reads }
      continue
    }
    if (condition !== 'no pilot') expect(result, condition).toEqual(results.get('no pilot'))
    let baseReads: ReadCounts
    if (branchOnly) baseReads = { ranges: 4, rows: 1 }
    else {
      expect(createHash('sha256').update(JSON.stringify(result)).digest('hex'), `${condition} and pinned dev`)
        .toBe((devGolden.sha256 as Record<string, string>)[endpoint])
      baseReads = (devGolden.reads as Record<string, ReadCounts>)[endpoint]!
    }
    const pilotReads = condition === 'same owner' ? ownPilotReads : undefined
    const additionalReads = { ranges: Math.max(0, reads.ranges - baseReads.ranges), rows: Math.max(0, reads.rows - baseReads.rows) }
    const allowedEmptyRanges = condition === 'same owner' ? 0 : (compactRanges ?? 0)
    if (!branchOnly && condition === 'no pilot') expect(additionalReads, 'additional reads over pinned dev').toEqual({ ranges: allowedEmptyRanges, rows: 0 })
    else {
      expect(additionalReads.ranges, `${condition} additional ranges`).toBeLessThanOrEqual((pilotReads?.ranges ?? 0) + allowedEmptyRanges)
      expect(additionalReads.rows, `${condition} additional rows`).toBeLessThanOrEqual(pilotReads?.rows ?? 0)
    }
    results.set(condition, result)
  }
}, 120_000)

test('scoped chat leaves the full resolver budget available when the context folder is outside the source scope', async () => {
  policy.responses = false
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const t = convexTest({ schema, modules, transactionLimits: true })
  const [context, ...sourceIds] = await folders(t, 1_366)
  const reads: ReadCounts = { ranges: 0, rows: 0 }
  const owner = measuredOwner(t.withIdentity(identity), reads)
  expect(await loadScopedChat(owner, sourceIds, context)).toMatchObject({ answer: 'Ordinary answer' })
  expect(reads).toEqual({ ranges: 4097, rows: 1365 })

  await t.run(async ctx => {
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId: context!, pilotScoped: true,
      title: 'Pilot context', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    await ctx.db.patch(context!, { pilotSpaceId: learningVoidId })
    await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId: context!, learningVoidId })
  })
  await expect(loadScopedChat(owner, sourceIds, context)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(generateCompletion).not.toHaveBeenCalled()
}, 45_000)

test('GET /api/export/me after pilot publication and rollback reuses verified scope across both ZIP passes and section pages (#670)', async () => {
  const runPublishedRollbackExport = async (fixture: 'personalZip.25Folders' | 'personalZip.pagedCourse', mode: 'ordinary' | 'publishedRollback') => {
    policy.responses = false
    policy.pointers = false
    policy.enrollment = false
    vi.useFakeTimers()
    vi.setSystemTime(now)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('CONVEX_URL', 'https://parity.example')
    const s = await helpConsumerFixture(modules, true, true)
    const r = await s.t.run(async ctx => {
      await ctx.db.patch(s.f.documentId, { contentHash: 'a'.repeat(64), sourceRevision: 'source.r1' })
      return await seedTeachingReads(ctx, HELP_OWNER.tokenIdentifier, s.f.folderId, s.f.documentId, await ctx.storage.store(new Blob(['audio'])))
    })
    if (fixture === 'personalZip.25Folders') {
      await s.t.run(async ctx => {
        for (let index = 1; index < 25; index++) {
          const folderId = await ctx.db.insert('folders', { userId: HELP_OWNER.tokenIdentifier, name: `Archive folder ${index}`, documentCount: 1 })
          await ctx.db.insert('documents', { userId: HELP_OWNER.tokenIdentifier, folderId, filename: `Archive file ${index}.txt`, status: 'success', fileSize: 8 })
        }
      })
    } else {
      await s.t.run(async ctx => {
        const { _id, _creationTime, ...section } = (await ctx.db.get(r.sectionId))!
        for (let order = 1; order < 9; order++) await ctx.db.insert('courseSections', { ...section, order, title: `Section ${order}` })
        await ctx.db.insert('folders', { userId: HELP_OWNER.tokenIdentifier, name: 'Newer empty folder', documentCount: 0 })
      })
    }
    if (mode === 'publishedRollback') {
      const spaceId = await provisionParityPilot(s.t, HELP_OWNER.tokenIdentifier, s.f.rows.learnAssessmentCatalogs, policy)
      policy.responses = true
      policy.enrollment = true
      expect(await s.t.mutation(internal.learnV2PilotSpaces.publishCanvasManifest, { learningVoidId: spaceId })).toBeTruthy()
      policy.responses = false
      policy.enrollment = false
    }
    const cost = { ranges: 0, rows: 0, writes: 0 }
    const sectionPageCosts: ReadCounts[] = []
    query.mockReset().mockImplementation(async (reference: FunctionReference<'query'>, args: Record<string, unknown>) =>
      await s.owner.query(async ctx => {
        const result = await ctx.runQuery(reference, args as never)
        const metrics = await ctx.meta.getTransactionMetrics()
        cost.ranges += metrics.databaseQueries.used
        cost.rows += metrics.documentsRead.used
        if (getFunctionName(reference) === 'dataExport:getUserDataPage' && args?.collection === 'courseSections') {
          sectionPageCosts.push({ ranges: metrics.databaseQueries.used, rows: metrics.documentsRead.used })
        }
        return result
      }),
    )
    mutation.mockReset().mockImplementation(async (reference: FunctionReference<'mutation'>, args: Record<string, unknown>) =>
      await s.owner.mutation(async ctx => {
        const result = await ctx.runMutation(reference, args as never)
        const metrics = await ctx.meta.getTransactionMetrics()
        cost.ranges += metrics.databaseQueries.used
        cost.rows += metrics.documentsRead.used
        cost.writes += metrics.documentsWritten.used
        return result
      }),
    )
    vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
    vi.stubGlobal('setResponseHeader', vi.fn())
    vi.stubGlobal('sendStream', (_event: unknown, stream: ReadableStream) => new Response(stream).arrayBuffer())
    const exportZip = (await import('./export/me.get')).default
    const buffer = await exportZip({ context: { convexToken: 'fixture-token' } } as never)
    const archive = unzipSync(new Uint8Array(buffer))
    const entries = Object.fromEntries(Object.entries(archive).map(([file, bytes]) => {
      const text = Buffer.from(bytes).toString('utf8')
      if (file !== 'learnAssessmentExposures.json') return [file, text]
      const rows = (JSON.parse(text) as Array<Record<string, unknown>>).map(row =>
        row.policyVersion === 'learn-v2.personal-export.v1' ? { ...row, _id: 'export-exposure', _creationTime: 0 } : row)
      return [file, JSON.stringify(rows)]
    }))
    return { cost, sectionPageCosts, entries }
  }

  for (const fixture of ['personalZip.25Folders', 'personalZip.pagedCourse'] as const) {
    const devBaseline = devRequests.requests[fixture]
    const ordinary = await runPublishedRollbackExport(fixture, 'ordinary')
    const published = await runPublishedRollbackExport(fixture, 'publishedRollback')
    expect(published.entries, `${fixture} archive parity`).toEqual(ordinary.entries)
    // Every courseSections page reuses the verified receipt scope with zero extra reads or ranges.
    expect(published.sectionPageCosts, `${fixture} courseSections page costs`).toEqual(ordinary.sectionPageCosts)
    // Zero extra document reads and zero extra writes over pinned dev; matches ordinary owner ranges (+1 over dev).
    expect(published.cost.rows, `${fixture} document reads vs dev`).toBe(devBaseline.rows)
    expect(published.cost.writes, `${fixture} writes vs dev`).toBe(devBaseline.writes)
    expect(published.cost.ranges, `${fixture} ranges vs ordinary`).toBe(ordinary.cost.ranges)
    expect(published.cost.ranges - devBaseline.ranges, `${fixture} extra ranges vs dev`).toBeLessThanOrEqual(1)
  }
}, 60_000)
