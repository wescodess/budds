import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { v } from 'convex/values'
import { expect, test, vi } from 'vitest'
import { mutation, query } from '../../convex/_generated/server'
import { LEARN_HELP_ADMISSION_VERSION } from '../../convex/lib/learnV2HelpContract'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '../../shared/learn-v2-measurement-report'
import schema from '../../convex/schema'
import {
  assertExactParity, invokeRegistration, measuredModules, observeParityCase, requireRegistrationEvidence,
  type Owner,
} from '../../tests/fixtures/c4-off-parity/registration-parity'
import {
  affectedRegistrations, convexModules, getRegistrations, publicFunctions, type ScopeGolden,
} from '../../tests/fixtures/c4-off-parity/registration-parity-scope'
import {
  configureRegistrationDiscovery, runRegistrationCase,
} from '../../tests/fixtures/c4-off-parity/registration-parity-runner'

const mock = vi.hoisted(() => ({ owner: null as Owner | null }))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: Parameters<Owner['query']>) { return mock.owner!.query(...args) }
    mutation(...args: Parameters<Owner['mutation']>) { return mock.owner!.mutation(...args) }
    action(...args: Parameters<Owner['action']>) { return mock.owner!.action(...args) }
  },
}))

const pin = '89c4fee766a910c11f0f42dac067ff40b1a87aa2'
type Sample = Awaited<ReturnType<typeof runRegistrationCase>>
type Golden = { base: string, scope: ScopeGolden, cases: Record<string, Sample>, disabled: Record<string, Sample> }

const allowedCompactRange: Readonly<Record<string, string>> = {
  'learnV2Plans:reflowFutureIncomplete': 'learnAssessmentOpportunities.userIdLearningVoidIdStudyPlanIdWorkPlanPinIdContextKindPhase',
}

type FolderLivenessReadDelta = Readonly<{ bytes: number, documents: number, ranges: number }>

const SINGLE_ROOT_FOLDER_READ: FolderLivenessReadDelta = { bytes: 160, documents: 1, ranges: 1 }

// Exact read-cost deltas for V1 registrations where bounded folder-deletion
// ancestry verification (#634/#639) loads the owning folder row that dev at
// 89c4fee7 did not read. Outcome, writes, index traces, persisted changes,
// and scheduled jobs still require exact equality against 89c4fee7.
const folderLivenessReadDeltas: Readonly<Record<string, FolderLivenessReadDelta>> = {
  'GET /api/audio-overview/media/:artifactId': SINGLE_ROOT_FOLDER_READ,
  'GET /api/audio-overview/public/:token/media': SINGLE_ROOT_FOLDER_READ,
  'GET /api/export/me': { bytes: 640, documents: 4, ranges: 4 },
  'POST /api/audio-overview/generate': SINGLE_ROOT_FOLDER_READ,
  'POST /api/audio-overview/interject': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewInterjections:create': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewInterjections:getTurnUrls': { bytes: 778, documents: 2, ranges: 2 },
  'audioOverviewInterjections:getTurnUrlsDelivery': { bytes: 778, documents: 2, ranges: 2 },
  'audioOverviewInterjections:listByOverview': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewInterjections:listByOverviewDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewRooms:getForConversation': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:getPlaybackForOwner': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:getPlaybackForOwnerDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaByShareToken': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaByShareTokenDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaByShareTokenPreparation': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaForOwner': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaForOwnerDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaForOwnerPreparation': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getCourseScopedOverview': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getCourseScopedOverviewDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getInterjectionMetadata': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getTurnUrls': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getTurnUrlsDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getWithTurns': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getWithTurnsDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:publishOverview': SINGLE_ROOT_FOLDER_READ,
  'conversations:getConversation': SINGLE_ROOT_FOLDER_READ,
  'conversations:getMostRecentForFolder': SINGLE_ROOT_FOLDER_READ,
  'documents:countsByFolder': SINGLE_ROOT_FOLDER_READ,
  'documents:listDocumentsByFolder': SINGLE_ROOT_FOLDER_READ,
  'folders:listChildFolders': SINGLE_ROOT_FOLDER_READ,
}

function withFolderLivenessDelta(name: string, expected: Sample): Sample {
  const delta = folderLivenessReadDeltas[name]
  if (!delta) return expected
  return {
    ...expected,
    cost: {
      ...expected.cost,
      bytes: expected.cost.bytes + delta.bytes,
      documents: expected.cost.documents + delta.documents,
      ranges: expected.cost.ranges + delta.ranges,
    },
  }
}

function loadGolden() {
  return JSON.parse(readFileSync(new URL('../../tests/fixtures/c4-off-parity/c5-registration-dev-89c4fee7.json', import.meta.url), 'utf8')) as Golden
}

function assertDisabled(name: string, result: Sample) {
  if (name === 'learnV2Assessments:getAssessmentDelivery' || name === 'learnV2Assessments:getAssessmentStateDelivery') {
    expect(result.outcome, name).toStrictEqual({
      status: 'ok', value: { admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }, value: null },
    })
  } else if (name === 'learnV2MeasurementReports:readReportView') {
    expect(result.outcome, name).toStrictEqual({
      status: 'ok', value: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'disabled' },
    })
  } else expect(result.outcome, name).toStrictEqual({ status: 'ok', value: { status: expect.stringMatching(/^(?:disabled|unavailable)$/u) } })
  expect(result.documents, name).toEqual([])
  expect(result.jobs, name).toEqual([])
  expect(result.cost.writes, name).toBe(0)
  expect(result.cost.scheduled, name).toBe(0)
  expect(result.cost.documents, name).toBeLessThanOrEqual(2)
  expect(result.cost.ranges, name).toBeLessThanOrEqual(8)
  expect(result.cost.bytes, name).toBeLessThanOrEqual(4096)
}

function assertExpectedPath(name: string, sample: Sample) {
  if (name === 'GET /api/export/me') expect(sample.outcome).toMatchObject({
    status: 200, body: { 'studySessions.json': expect.stringContaining('studyPlanRevisionId') },
  })
  if (name === 'Convex POST /api/auth/*') {
    expect(sample.outcome).toMatchObject({ status: 200, body: { success: true } })
    expect(sample.documents).toEqual(expect.arrayContaining([expect.objectContaining({
      table: 'studySessions', deleted: expect.any(Object),
    })]))
  }
  if (name === 'POST /api/e2e/session') {
    expect(sample.outcome).toMatchObject({ status: 200, body: { authenticated: true } })
    expect(sample.documents).toEqual(expect.arrayContaining([expect.objectContaining({
      table: 'betterAuth.session', inserted: expect.any(Object),
    })]))
  }
  if (name === 'learnV2Calendar:projectSession') expect(sample.outcome).toMatchObject({ status: 'ok', value: { kind: 'projected' } })
}

test('every affected registration replays pinned capability-off evidence', { timeout: 900_000 }, async () => {
  const { scope, cases, disabled, base } = loadGolden()
  expect([scope.base, base]).toEqual([pin, pin])
  configureRegistrationDiscovery()
  const { files, registrations } = await getRegistrations()
  const affected = affectedRegistrations(files, registrations, scope)
  const dev = new Set(scope.registrations)
  const executed = new Set<string>()

  expect([...affected].filter(([, reaches]) => reaches).map(([name]) => name)).toEqual(expect.arrayContaining([
    'GET /api/export/me', 'learnV2Calendar:projectSession', 'Convex POST /api/auth/*', 'POST /api/e2e/session',
  ]))
  for (const registration of registrations) {
    const { name } = registration
    const hasDevPeer = dev.has(name)
    if (!affected.get(name) && hasDevPeer) continue
    const expected = hasDevPeer ? cases[name] : disabled[name]
    if (!expected) continue
    const sample = await runRegistrationCase(registration, owner => { mock.owner = owner })
    assertExpectedPath(name, sample)
    if (!hasDevPeer) assertDisabled(name, sample)
    assertExactParity(name, sample, hasDevPeer ? withFolderLivenessDelta(name, expected) : expected, hasDevPeer ? allowedCompactRange[name] : undefined)
    executed.add(name)
  }
  for (const name of Object.keys(folderLivenessReadDeltas)) {
    expect(executed.has(name), `Unused folder-liveness read delta: ${name}`).toBe(true)
  }
  requireRegistrationEvidence(affected, executed, new Set(), dev, new Set(Object.keys(disabled)))
  expect([...executed].filter(name => dev.has(name)).sort()).toEqual(Object.keys(cases).sort())
  expect([...executed].filter(name => !dev.has(name)).sort()).toEqual(Object.keys(disabled).sort())
})

test('a disposition on a registration that reaches an affected table fails', async () => {
  const source = 'convex/paritySentinel.ts'
  const caller = 'server/api/sentinel.get.ts'
  const registered = query({ args: {}, handler: async ctx => await ctx.db.query('studySessions').first() })
  const registrations = await publicFunctions({ [source]: async () => ({ registered }) })
  const unchanged = 'api.paritySentinel.registered'
  const sources = { [source]: String(Reflect.get(registered, '_handler')), [caller]: unchanged }
  const baseline: ScopeGolden = {
    base: pin, sources: [[caller, createHash('sha256').update(unchanged).digest('hex')]],
    tables: [], registrations: ['paritySentinel:registered', 'GET /api/sentinel'],
  }
  const affected = affectedRegistrations(sources, [...registrations, { source: caller, name: 'GET /api/sentinel' }], baseline)
  const names = new Set(baseline.registrations)
  expect(() => requireRegistrationEvidence(affected, new Set(), names, names, new Set())).toThrow(
    'Disposition reaches changed code: GET /api/sentinel',
  )
})

test('a deleted executed parity case fails even with its golden still present', () => {
  const route = 'GET /api/export/me'
  expect(() => requireRegistrationEvidence(new Map([[route, true]]), new Set(), new Set(), new Set([route]), new Set()))
    .toThrow(`Missing executed parity case: ${route}`)
})

test('a new registration requires an executed pinned disabled case', () => {
  const route = 'learnV2Today:recordCheckPresentation'
  expect(() => requireRegistrationEvidence(new Map([[route, true]]), new Set([route]), new Set(), new Set(), new Set()))
    .toThrow(`Missing executed disabled case: ${route}`)
  expect(() => requireRegistrationEvidence(new Map([[route, true]]), new Set(), new Set(), new Set(), new Set([route])))
    .toThrow(`Missing executed disabled case: ${route}`)
})

async function writeFixture(field: 'name' | 'documentCount') {
  const write = mutation({
    args: { id: v.id('folders') },
    handler: async (ctx, { id }) => {
      await ctx.db.patch(id, field === 'name' ? { name: 'New value' } : { documentCount: 1 })
      return null
    },
  })
  const t = convexTest({ schema, modules: measuredModules({ ...convexModules, '../../../convex/parityWrite.ts': async () => ({ write }) }),
    transactionLimits: true })
  const id = await t.run(ctx => ctx.db.insert('folders', { userId: 'parity-owner', name: 'Original', documentCount: 0 }))
  return await observeParityCase(t, ['folders'], false, () => invokeRegistration(t.withIdentity({ tokenIdentifier: 'parity-owner' }),
    'mutation', 'parityWrite:write', { id }))
}

test('a write to a different field fails even when its write count matches', async () => {
  const golden = await writeFixture('name')
  const result = await writeFixture('documentCount')
  expect([golden.cost.writes, result.cost.writes]).toEqual([1, 1])
  expect(() => assertExactParity('write sentinel', result, golden)).toThrow('differs from its pinned')
})

test('removing a pinned field fails rather than loosening comparison', async () => {
  const result = await writeFixture('name')
  const incomplete = structuredClone(result)
  Reflect.deleteProperty(incomplete.cost, 'bytes')
  expect(() => assertExactParity('golden sentinel', result, incomplete)).toThrow('differs from its pinned')
})
