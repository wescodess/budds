/// <reference types="vite/client" />
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { ConvexError, getDocumentSize, v } from 'convex/values'
import { makeFunctionReference, type FunctionArgs } from 'convex/server'
import { internalAction, internalMutation } from './_generated/server'
import * as reportFunctions from './learnV2MeasurementReports'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import * as reportAccess from './lib/learnV2MeasurementReportAccess'
import { LEARN_REPORT_APPROVALS, reportControl } from './lib/learnV2MeasurementReportAccess'
import * as measurementProtocol from './lib/learnV2MeasurementAssignment'
import * as source from './lib/learnV2MeasurementReportSource'
import * as reportAudit from './lib/learnV2MeasurementReportAudit'
import * as responsePrivacy from './lib/learnV2ResponsePrivacy'
import { appendLearnMeasurementFact, writeLearnMeasurementEnrollmentFact } from './lib/learnV2MeasurementFacts'
import {
  LEARN_V2_MEASUREMENT_REPORT_VERSION as version, LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION as queryVersion,
  buildLearningMeasurementReport, buildPublishedLearningMeasurementReport, type LearnPublishedReportMetric,
} from '../shared/learn-v2-measurement-report'
import { REPORT_NOW, REPORT_START, REPORT_END, seedReportSource, seedOrdinaryReportClaim, seedReportClaimLink } from '../tests/fixtures/learn-v2-measurement-report-source'
import { sealedMeasurementReportInput } from '../tests/fixtures/learn-v2-measurement-report-run'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { tracePrivacyReads } from '../tests/fixtures/learn-v2-privacy-reads'
import { reportPages as devReportPages } from '../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import { syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { seedSeparationProof, STORAGE_CANARIES } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_V2_PUBLIC_API_VERSION, reportPopulationAdmissionValidator, type LearnV2ReportCells } from './lib/learnV2PublicContract'
import type { Id } from './_generated/dataModel'

const capabilities = vi.hoisted(() => ({ reports: true, responses: false, enrollment: false, maxInputBytes: 64 * 1024 * 1024, maxEpisodes: 10_000 }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_STORAGE_LIMITS: { ...original.LEARN_MEASUREMENT_STORAGE_LIMITS, get maxReportInputBytes() { return capabilities.maxInputBytes }, get maxReportEpisodes() { return capabilities.maxEpisodes } }, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, get reports() { return capabilities.reports }, get responses() { return capabilities.responses }, get enrollment() { return capabilities.enrollment } } }
})
const VIEWER = { tokenIdentifier: 'https://report.example|project-owner', subject: 'project-owner' }
const FOREIGN = { tokenIdentifier: 'https://elsewhere.example|project-owner', subject: 'project-owner' }
const OWNER = 'https://learner.example|learner-1'
const failedReceipt = { reasonCodes: ['report_unavailable'], status: 'failed', version }
const modules = import.meta.glob('./**/*.ts')
const originalSealReport = makeFunctionReference<'mutation', FunctionArgs<typeof internal.learnV2MeasurementReports.sealReport>, null>('measurementReportRecoveryOriginals:sealReport')
beforeEach(() => { capabilities.reports = true; capabilities.responses = false; capabilities.enrollment = false; capabilities.maxInputBytes = 64 * 1024 * 1024; capabilities.maxEpisodes = 10_000; LEARN_REPORT_APPROVALS.splice(0); vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-report-cursor-secret'); vi.useFakeTimers(); vi.setSystemTime(REPORT_NOW) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); LEARN_REPORT_APPROVALS.splice(0) })
async function drainScheduled(t: Awaited<ReturnType<typeof fixture>>['t']) {
  for (let round = 0; round < 1000; round++) {
    vi.runAllTimers()
    const jobs = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    if (!jobs.some(job => job.state.kind === 'pending' || job.state.kind === 'inProgress')) return
    await t.finishInProgressScheduledFunctions()
  }
  throw new Error('Scheduled functions did not drain')
}
async function fixture(count = 5, mode: 'scored' | 'missing' | 'unscored' = 'scored', overrides: Partial<typeof reportFunctions> = {}, transactionLimits = false) {
  const t = convexTest({ schema, transactionLimits, modules: { ...modules,
    './learnV2MeasurementReports.ts': async () => ({ ...reportFunctions, ...overrides }),
    './measurementReportRecoveryOriginals.ts': async () => ({ sealReport: reportFunctions.sealReport }),
  } })
  const sources: Awaited<ReturnType<typeof seedReportSource>>[] = []
  for (let index = 0; index < count; index++) sources.push(await t.run(ctx => seedReportSource(ctx, index === 0 ? OWNER : `https://learner.example|learner-${index + 1}`, mode)))
  if (count > 8) await t.run(async ctx => {
    const id = sources[8]!.rows.learnMeasurementAssignments
    await ctx.db.patch(id, { entryPoint: 'today.alternate' })
    await writeLearnMeasurementEnrollmentFact(ctx, sources[8]!.base.userId, (await ctx.db.get(id))!)
  })
  LEARN_REPORT_APPROVALS.push({ tokenIdentifier: VIEWER.tokenIdentifier, principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1',
    cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', protocolVersion: 'protocol.fixture', baselineSha: 'a'.repeat(40),
    frozenAt: REPORT_START - 1, owners: sources.map(value => value.base.userId), replacementPolicy: { kind: 'secondary_only' } })
  const grantId = await t.run(ctx => ctx.db.insert('learnMeasurementReportViewerGrants', { userId: VIEWER.tokenIdentifier,
    storageVersion: 'learn-v2.measurement-storage.v1', createdAt: REPORT_NOW, cohortVersion: 'cohort.v1', epoch: 'fixture-epoch',
    principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1', status: 'active', grantedAt: REPORT_NOW - 1000, expiresAt: REPORT_NOW + 10 * 86_400_000 }))
  const viewer = t.withIdentity(VIEWER)
  const request = { version: queryVersion, viewerGrantId: grantId, idempotencyKey: 'report-fixture-command-0001',
    enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW }
  const begin = async (overrides: Partial<typeof request> = {}) => {
    const result = await viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...request, ...overrides })
    if (result.status !== 'requested') throw new Error(JSON.stringify(result))
    return result.reportRunId
  }
  const extract = async (reportRunId: Id<'learnMeasurementReportRuns'>) => {
    for (let index = 0; index < Math.ceil(count / 8); index++) await t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
    for (let batch = 0; batch < count * 8; batch++) {
      const run = (await t.run(ctx => ctx.db.get(reportRunId)))!
      if (run.status !== 'building' || reportControl(run).phase !== 'extracting') break
      await t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId })
    }
  }
  const complete = async (reportRunId: Id<'learnMeasurementReportRuns'>) => {
    await extract(reportRunId)
    await t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId })
    return viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })
  }
  return { t, sources, viewer, grantId, request, begin, complete, extract }
}
async function allCells(f: Awaited<ReturnType<typeof fixture>>, reportRunId: Id<'learnMeasurementReportRuns'>) {
  const cells: LearnPublishedReportMetric[] = []
  let cursor: string | null = null
  for (let pageIndex = 0; pageIndex < 100; pageIndex++) {
    const page: LearnV2ReportCells = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor })
    if ('status' in page) throw new Error(JSON.stringify(page))
    cells.push(...page.cells)
    if (page.isDone) return cells
    cursor = page.cursor
  }
  throw new Error('stuck fixture cursor')
}
// Recomputes the unpublished cells from the sealed rows and proves the server released exactly their published form.
async function computedCells(f: Awaited<ReturnType<typeof fixture>>, reportRunId: Id<'learnMeasurementReportRuns'>) {
  const input = await sealedMeasurementReportInput(f.t, reportRunId)
  const published = await buildPublishedLearningMeasurementReport(input)
  expect(await allCells(f, reportRunId)).toEqual(published.pages.flatMap(page => page.cells))
  return (await buildLearningMeasurementReport(input)).pages.flatMap(page => page.cells)
}

async function notAdmitted(f: Awaited<ReturnType<typeof fixture>>, index: number, flow: 'v2_today' | 'v2_canvas', candidateAt?: number) {
  await f.t.run(async ctx => {
    const id = f.sources[index]!.rows.learnMeasurementAssignments
    const row = (await ctx.db.get(id))!
    if (row.status !== 'admitted') throw new Error('Expected an admitted fixture')
    const { _id, _creationTime, responseKind, allocation, randomizationSeed, allocationVersion, sequenceIndex, protocolVersion,
      schedulingPolicyVersion, enrollmentAt, enrollmentTimezone, anchorKind, anchorEventId, anchorAt, windowPolicyDigest, scoringBinding, ...base } = row
    const candidate = { ...base, createdAt: candidateAt ?? enrollmentAt, flow, status: 'not_admitted' as const, protocolStatus: 'blocked' as const, reasonCode: 'not_admitted' }
    await ctx.db.replace(id, candidate)
    await writeLearnMeasurementEnrollmentFact(ctx, row.userId, (await ctx.db.get(id))!)
  })
}

function approveTodayOnlyProtocol() {
  const { cohortVersion, epoch, baselineSha, protocolVersion } = LEARN_REPORT_APPROVALS[0]!
  vi.spyOn(measurementProtocol, 'getFrozenLearnMeasurementProtocol').mockReturnValue({
    ...syntheticDeliveryProtocol(REPORT_START), version: protocolVersion, cohortVersion, epoch, baselineSha, flows: ['v2_today'],
  })
}

async function reportFailureReceipts(f: Awaited<ReturnType<typeof fixture>>, reportRunId: Id<'learnMeasurementReportRuns'>) {
  const reference = { version, reportRunId }
  const pages = [api.learnV2MeasurementReports.readReportCells, api.learnV2MeasurementReports.exportReportPage, api.learnV2MeasurementReports.downloadReportPage]
  return [await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, reference),
    ...await Promise.all(pages.map(read => f.viewer.mutation(read, { ...reference, cursor: null })))].map(value => JSON.stringify(value))
}

describe('bounded real-table report snapshots', () => {
  test('distinguishes published, withheld and protocol-excluded populations', async () => {
    const f = await fixture(11)
    approveTodayOnlyProtocol()
    await f.t.run(async ctx => {
      const id = f.sources[5]!.rows.learnMeasurementAssignments
      await ctx.db.patch(id, { checkSurface: { version: 'learn-v2.check-surface.v1', surface: 'canvas', measurementFlow: 'v2_today' } })
      const assignment = (await ctx.db.get(id))!
      await writeLearnMeasurementEnrollmentFact(ctx, assignment.userId, assignment)
    })
    for (let index = 6; index < 11; index++) await notAdmitted(f, index, 'v2_canvas')
    const reportRunId = await f.begin()
    const populationAdmission = [
      { population: 'today', status: 'published', considered: null, admitted: null },
      { population: 'today_canvas', status: 'withheld', considered: null, admitted: null },
      { population: 'canvas', status: 'not_admitted', considered: null, admitted: 0 },
    ]
    expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed', populationAdmission })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId, cursor: null }))
      .toMatchObject({ status: 'aggregate_page', manifest: { populationAdmission } })
  }, 30_000)

  test('withholds population counts whose complement would expose a small non-admitted group', async () => {
    const f = await fixture(11)
    approveTodayOnlyProtocol()
    await notAdmitted(f, 5, 'v2_today')
    for (let index = 6; index < 11; index++) await notAdmitted(f, index, 'v2_canvas')
    expect(await f.complete(await f.begin())).toMatchObject({ status: 'sealed', populationAdmission: [
      { population: 'today', status: 'published', considered: null, admitted: null },
      { population: 'today_canvas', status: 'withheld', considered: null, admitted: null },
      { population: 'canvas', status: 'not_admitted', considered: null, admitted: 0 },
    ] })
  })

  test('an empty Canvas population and an admitted singleton have identical public summaries', async () => {
    const f = await fixture(6)
    const enrollmentEndAt = await f.t.run(async ctx => {
      const assignment = (await ctx.db.get(f.sources[5]!.rows.learnMeasurementAssignments))!
      if (assignment.status !== 'admitted') throw new Error('Expected an admitted fixture')
      const enrollmentAt = assignment.enrollmentAt + 1
      await ctx.db.patch(assignment._id, { flow: 'v2_canvas', enrollmentAt })
      await writeLearnMeasurementEnrollmentFact(ctx, assignment.userId, (await ctx.db.get(assignment._id))!)
      return enrollmentAt
    })
    const populationAdmission = [
      { population: 'today', status: 'published', considered: null, admitted: null },
      { population: 'today_canvas', status: 'withheld', considered: null, admitted: null },
      { population: 'canvas', status: 'withheld', considered: null, admitted: null },
    ]
    const shorter = await f.begin({ enrollmentEndAt, idempotencyKey: 'report-fixture-shorter-window' })
    for (const reportRunId of [shorter, await f.begin()]) {
      expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed', populationAdmission })
      expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId, cursor: null }))
        .toMatchObject({ status: 'aggregate_page', manifest: { populationAdmission } })
    }
  })

  test('overlapping runs with five and six excluded Canvas assignments withhold both considered counts', async () => {
    const f = await fixture(11)
    approveTodayOnlyProtocol()
    const enrollmentEndAt = REPORT_END - 1
    for (let index = 5; index < 11; index++) await notAdmitted(f, index, 'v2_canvas', index === 10 ? enrollmentEndAt : undefined)
    const shorter = await f.begin({ enrollmentEndAt, idempotencyKey: 'report-fixture-shorter-window' })
    for (const reportRunId of [shorter, await f.begin()]) {
      const canvas = { population: 'canvas', status: 'not_admitted', considered: null, admitted: 0 }
      expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed', populationAdmission: expect.arrayContaining([canvas]) })
      expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId, cursor: null }))
        .toMatchObject({ status: 'aggregate_page', manifest: { populationAdmission: expect.arrayContaining([canvas]) } })
    }
  }, 30_000)

  test('cohort-level synthetic marker stays fixed across ranges when one out-of-range learner is fixture-seeded', async () => {
    const f = await fixture(6)
    const enrollmentEndAt = await f.t.run(async ctx => {
      for (const source of f.sources.slice(0, 5)) {
        await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
        await ctx.db.patch(source.rows.learnMeasurementFamilies, { reasonCode: 'validated_inventory' })
      }
      const assignment = (await ctx.db.get(f.sources[5]!.rows.learnMeasurementAssignments))!
      if (assignment.status !== 'admitted') throw new Error('Expected an admitted fixture')
      const enrollmentAt = assignment.enrollmentAt + 1
      await ctx.db.patch(assignment._id, { enrollmentAt })
      await writeLearnMeasurementEnrollmentFact(ctx, assignment.userId, (await ctx.db.get(assignment._id))!)
      return enrollmentAt
    })
    const shorter = await f.begin({ enrollmentEndAt, idempotencyKey: 'report-fixture-shorter-window' })
    const longer = await f.begin()
    for (const [reportRunId, learners] of [[shorter, 5], [longer, 6]] as const) {
      const manifest = await f.complete(reportRunId)
      expect(manifest).toMatchObject({ status: 'sealed', syntheticEvidence: true })
      const all = (await allCells(f, reportRunId)).find(cell => cell.stratum.startingBand === 'all' && cell.horizonDays === 7)
      expect(all).toMatchObject({ counts: { distinctLearners: { comparablePairs: learners } }, stratum: { familyValidationStatus: 'provisional_equivalent' } })
      for (const read of [api.learnV2MeasurementReports.exportReportPage, api.learnV2MeasurementReports.downloadReportPage]) {
        const exported = await f.viewer.mutation(read, { version, reportRunId, cursor: null })
        expect(exported).toMatchObject({ status: 'aggregate_page', manifest: { syntheticEvidence: true } })
      }
    }
  }, 30_000)

  test('out-of-range admitted assignment with missing family and validation classifies synthetic on both ranges', async () => {
    const f = await fixture(6)
    const enrollmentEndAt = await f.t.run(async ctx => {
      for (const source of f.sources.slice(0, 5)) {
        await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
        await ctx.db.patch(source.rows.learnMeasurementFamilies, { reasonCode: 'validated_inventory' })
      }
      const outOfRange = f.sources[5]!
      await ctx.db.delete(outOfRange.rows.learnMeasurementValidations)
      await ctx.db.delete(outOfRange.rows.learnMeasurementFamilies)
      const assignment = (await ctx.db.get(outOfRange.rows.learnMeasurementAssignments))!
      if (assignment.status !== 'admitted') throw new Error('Expected an admitted fixture')
      const enrollmentAt = assignment.enrollmentAt + 1
      await ctx.db.patch(assignment._id, { enrollmentAt })
      await writeLearnMeasurementEnrollmentFact(ctx, assignment.userId, (await ctx.db.get(assignment._id))!)
      return enrollmentAt
    })
    const shorter = await f.begin({ enrollmentEndAt, idempotencyKey: 'report-missing-family-shorter' })
    const longer = await f.begin({ idempotencyKey: 'report-missing-family-longer' })
    for (const reportRunId of [shorter, longer]) {
      expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed', syntheticEvidence: true })
    }
  }, 30_000)

  test('treats family reasonCode fixture as synthetic even when validation is validated_inventory', async () => {
    const f = await fixture(5)
    await f.t.run(async ctx => {
      for (const source of f.sources) {
        await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
        await ctx.db.patch(source.rows.learnMeasurementFamilies, { reasonCode: 'validated_inventory' })
      }
      await ctx.db.patch(f.sources[0]!.rows.learnMeasurementFamilies, { reasonCode: 'fixture' })
    })
    expect(await f.complete(await f.begin())).toMatchObject({ status: 'sealed', syntheticEvidence: true })
  }, 30_000)

  test('fails closed on an in-flight pre-#627 build whose control.syntheticEvidence is undefined', async () => {
    const f = await fixture(5)
    await f.t.run(async ctx => {
      for (const source of f.sources) {
        await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
        await ctx.db.patch(source.rows.learnMeasurementFamilies, { reasonCode: 'validated_inventory' })
      }
    })
    const runId = await f.begin()
    await f.extract(runId)
    await f.t.run(async ctx => {
      const run = (await ctx.db.get(runId))!
      const { syntheticEvidence: _omitted, ...legacyInFlight } = reportControl(run)
      await ctx.db.patch(runId, { cursor: JSON.stringify(legacyInFlight) })
    })
    await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId: runId })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'incomplete_report_manifest' })

    const batchRunId = await f.begin({ idempotencyKey: 'report-in-flight-batch-0001' })
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: batchRunId })
    await f.t.run(async ctx => {
      const run = (await ctx.db.get(batchRunId))!
      const { syntheticEvidence: _omitted, ...legacyInFlight } = reportControl(run)
      await ctx.db.patch(batchRunId, { cursor: JSON.stringify(legacyInFlight) })
    })
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: batchRunId })
    expect(await f.t.run(ctx => ctx.db.get(batchRunId))).toMatchObject({ status: 'failed', reasonCode: 'incomplete_report_manifest' })
  }, 30_000)

  test('marks live-validated cohorts with syntheticEvidence false and honors cohort approval evidenceClass', async () => {
    const f = await fixture(5)
    await f.t.run(async ctx => {
      for (const source of f.sources) {
        await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
        await ctx.db.patch(source.rows.learnMeasurementFamilies, { reasonCode: 'validated_inventory' })
      }
    })
    const liveRunId = await f.begin({ idempotencyKey: 'report-live-cohort-0001' })
    expect(await f.complete(liveRunId)).toMatchObject({ status: 'sealed', syntheticEvidence: false })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: liveRunId, cursor: null }))
      .toMatchObject({ status: 'aggregate_page', manifest: { syntheticEvidence: false } })

    LEARN_REPORT_APPROVALS[0]!.evidenceClass = 'synthetic'
    const approvedSyntheticRunId = await f.begin({ idempotencyKey: 'report-synthetic-approval-0001' })
    expect(await f.complete(approvedSyntheticRunId)).toMatchObject({ status: 'sealed', syntheticEvidence: true })

    LEARN_REPORT_APPROVALS[0]!.evidenceClass = 'live'
    await f.t.run(async ctx => {
      await ctx.db.patch(f.sources[0]!.rows.learnMeasurementValidations, { reasonCode: 'offline_contract_only' })
      await ctx.db.patch(f.sources[0]!.rows.learnMeasurementFamilies, { reasonCode: 'offline_contract_only' })
    })
    const failClosedRunId = await f.begin({ idempotencyKey: 'report-offline-contract-0001' })
    expect(await f.complete(failClosedRunId)).toMatchObject({ status: 'sealed', syntheticEvidence: true })
  }, 30_000)

  test('still reads a sealed v3 report without a publication summary or synthetic marker', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    await f.t.run(async ctx => {
      const run = (await ctx.db.get(reportRunId))!
      const { publicationSummary: _summary, syntheticEvidence: _synthetic, ...legacyControl } = reportControl(run)
      await ctx.db.patch(reportRunId, { cursor: JSON.stringify({ ...legacyControl, version: 'learn-v2.report-build.v1' }) })
    })
    const manifest = await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })
    expect(manifest).toMatchObject({ version, status: 'sealed', reportRunId })
    expect(manifest).not.toHaveProperty('populationAdmission')
    expect(manifest).not.toHaveProperty('syntheticEvidence')
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor: null }))
      .toMatchObject({ reportRunId, cells: expect.any(Array) })

    await f.t.run(async ctx => {
      const run = (await ctx.db.get(reportRunId))!
      const legacyV2 = reportControl(run)
      await ctx.db.patch(reportRunId, { cursor: JSON.stringify({
        ...legacyV2, version: 'learn-v2.report-build.v2',
        publicationSummary: { populationAdmission: [
          { population: 'today', status: 'published', considered: null, admitted: null },
          { population: 'today_canvas', status: 'withheld', considered: null, admitted: null },
          { population: 'canvas', status: 'withheld', considered: null, admitted: null },
        ] },
      }) })
    })
    const legacyV2Manifest = await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })
    expect(legacyV2Manifest).toMatchObject({ version, status: 'sealed', reportRunId, populationAdmission: expect.any(Array) })
    expect(legacyV2Manifest).not.toHaveProperty('syntheticEvidence')
  })

  test('rejects 601 owners before creating a run or scheduling work, but accepts 600', async () => {
    const f = await fixture()
    const approval = LEARN_REPORT_APPROVALS[0]!
    const owners = Array.from({ length: 601 }, (_, index) => `https://learner.example|capacity-${index}`)
    approval.owners = owners
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, f.request))
      .toMatchObject({ status: 'unavailable', reasonCodes: ['roster_capacity_exceeded'] })
    expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportRuns').take(1))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows').take(1))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').take(1))).toEqual([])
    approval.owners = owners.slice(0, 600)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, f.request)).toMatchObject({ status: 'requested' })
  })

  test.each([0, 1])('normalizes a linked claim without the opportunity back-reference at sequence %i as unresolved', async checkSequence => {
    const f = await fixture()
    const claim = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!))
    await f.t.run(ctx => ctx.db.patch(claim.firstCheckOpportunityId, { firstCheckClaim: undefined, checkSequence }))
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const cells = (await computedCells(f, runId)).filter(cell => cell.metric === 'false_mastery_next_delayed.v1'
      && cell.stratum.startingBand === 'all' && cell.weighting === 'capability_episode')
    expect(cells).toHaveLength(1)
    expect(cells[0]).toMatchObject({ horizonDays: null, counts: { maturedClaims: 1, checkedClaims: 0 },
      missingOutcomeBounds: { lower: 0, upper: 1 } })
    expect(cells[0]!.reasonCodes).toContain('first_slot_claim_missing')
    expect(reportControl((await f.t.run(ctx => ctx.db.get(runId)))!).claimCount).toBe(1)
  })

  test('a range that adds one conflicting first-check claim returns the same failed receipt', async () => {
    const f = await fixture(1)
    const claim = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!))
    await f.t.run(ctx => ctx.db.patch(claim.firstCheckOpportunityId, { firstCheckClaim: { ...claim.claim, claimKey: 'conflicting-claim' } }))
    const shorter = await f.begin({ enrollmentEndAt: claim.claim.firstIndependentAt, idempotencyKey: 'report-before-first-claim' })
    const longer = await f.begin({ enrollmentEndAt: claim.claim.firstIndependentAt + 1 })
    await f.complete(shorter)
    await f.complete(longer)
    const receipts = await reportFailureReceipts(f, longer)
    expect(receipts).toEqual(await reportFailureReceipts(f, shorter))
    expect(receipts).toEqual(Array(4).fill(JSON.stringify(failedReceipt)))
    const conflicted = (await f.t.run(ctx => ctx.db.get(longer)))!
    expect(conflicted).toMatchObject({ status: 'failed', reasonCode: 'conflicting_first_slot' })
    expect(reportControl(conflicted).cellPages).toEqual([])
  })

  test('seals multiple bounded source/cell pages and preserves independent negative-gain arithmetic', async () => {
    const fetch = vi.fn(() => { throw new Error('No model or network work is authorized') })
    vi.stubGlobal('fetch', fetch)
    const f = await fixture(9)
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed', provenance: { sourceCoverage: 'complete', episodeCount: null, inputBytes: null },
      populationAdmission: expect.arrayContaining([{ population: 'today', status: 'published', considered: null, admitted: null }]) })
    const run = (await f.t.run(ctx => ctx.db.get(runId)))!
    expect(reportControl(run).sourcePages.slice(0, 2).map(page => page.count)).toEqual([8, 1])
    expect(reportControl(run).sourcePages.every(page => page.count <= 8)).toBe(true)
    const cells = await allCells(f, runId)
    expect(reportControl(run).cellPages.length).toBeGreaterThan(1)
    // Every fixture pair goes 60 -> 40: an eight-owner stratum has 8*(-20)/8 = -20.
    const cell = cells.find(value => value.metric === 'verified_learning_gain.v1' && value.horizonDays === 7 && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
    expect(cell).toMatchObject({ observedValue: -20, allEligibleValue: -20, missingOutcomeBounds: { lower: -20, upper: -20 }, counts: { considered: 8, comparablePairs: 8 } })
    expect(new Set(cells.flatMap(value => value.legacyIndependentAudit ? [JSON.stringify(value.legacyIndependentAudit)] : [])).size).toBe(1)
    expect(cells.some(value => value.stratum.entryPoint === 'today.alternate')).toBe(false)
    expect(cells).toHaveLength(20)
    const exported = await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })
    const serialized = JSON.stringify(exported)
    for (const secret of [...Object.values(STORAGE_CANARIES), VIEWER.tokenIdentifier, OWNER, 'learnerKey', 'capabilityKey', 'submissionId', 'frozenConfiguration']) expect(serialized).not.toContain(secret)
    expect(exported).toMatchObject({ status: 'aggregate_page', manifest: { provenance: { cutoff: REPORT_NOW } } })
    expect(fetch).not.toHaveBeenCalled()
  })

  test.each(['missing', 'unscored'] as const)('retains %s outcomes without dropping admissions or imputing gains', async mode => {
    const f = await fixture(5, mode)
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const cell = (await computedCells(f, runId)).find(value => value.horizonDays === 7 && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
    // Missing both endpoints gives [-100,100]; cold=60 and missing delayed gives [-60,40].
    expect(cell.observedValue).toBeNull()
    expect(cell.allEligibleValue).toBeNull()
    expect(cell.missingOutcomeBounds).toEqual(mode === 'missing' ? { lower: -100, upper: 100 } : { lower: -60, upper: 40 })
    expect(cell.counts).toMatchObject({ considered: 5, maturedEpisodes: 5, acceptedSubmissions: mode === 'missing' ? 0 : 5 })
  })

  test('a singleton cohort reads like an empty cohort and exposes no counts or scores', async () => {
    const f = await fixture(1, 'unscored')
    const runId = await f.begin()
    expect(await f.complete(runId)).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportCells').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).take(1))).toEqual([])
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
    await f.t.run(ctx => ctx.db.delete(f.sources[0]!.watermarkId))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
  })

  test('empty and non-admitted singleton ranges return identical failed receipts', async () => {
    const f = await fixture(1)
    approveTodayOnlyProtocol()
    const enrollmentEndAt = REPORT_END - 1
    await notAdmitted(f, 0, 'v2_today', enrollmentEndAt)
    const empty = await f.begin({ enrollmentEndAt, idempotencyKey: 'report-fixture-empty-window' })
    const singleton = await f.begin()
    await f.complete(empty)
    await f.complete(singleton)
    const receipts = await reportFailureReceipts(f, singleton)
    expect(receipts).toEqual(await reportFailureReceipts(f, empty))
    expect(receipts).toEqual(Array(4).fill(JSON.stringify(failedReceipt)))
    expect(await f.t.run(ctx => ctx.db.get(empty))).toMatchObject({ reasonCode: 'no_eligible_population' })
    expect(await f.t.run(ctx => ctx.db.get(singleton))).toMatchObject({ reasonCode: 'not_admitted' })
  })

  test.each(['v1', 'v2'] as const)('returns identical receipts for retained %s failure causes', async buildVersion => {
    const f = await fixture(1)
    await notAdmitted(f, 0, 'v2_today')
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const control = reportControl((await f.t.run(ctx => ctx.db.get(reportRunId)))!)
    const populationAdmission = [
      { population: 'today', status: 'withheld', considered: null, admitted: null },
      { population: 'today_canvas', status: 'withheld', considered: null, admitted: null },
      { population: 'canvas', status: 'not_admitted', considered: null, admitted: 0 },
    ]
    for (const reasonCode of ['not_admitted', 'no_eligible_population', 'conflicting_first_slot', 'protocol_not_frozen', 'source_invalidated', 'unknown_retained_reason']) {
      await f.t.run(ctx => ctx.db.patch(reportRunId, { reasonCode, cursor: JSON.stringify({
        ...control, version: `learn-v2.report-build.${buildVersion}`,
        publicationSummary: buildVersion === 'v2' ? { populationAdmission } : undefined,
      }) }))
      expect(await reportFailureReceipts(f, reportRunId), reasonCode).toEqual(Array(4).fill(JSON.stringify(failedReceipt)))
    }
  })

  test('withholds a sealed run from an earlier publication policy and rebuilds instead of reusing it', async () => {
    const f = await fixture()
    const runId = await f.begin()
    await f.complete(runId)
    await f.t.run(ctx => ctx.db.patch(runId, { codeVersion: 'learn-v2.report-code.c6.2.v5' }))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
    const rebuilt = await f.begin()
    expect(rebuilt).not.toBe(runId)
    expect(await f.complete(rebuilt)).toMatchObject({ status: 'sealed', provenance: { publicationPolicyVersion: 'learn-v2.report-publication.minimum-five-learners.v3' } })
  })

  test('enumerates an ordinary blocked first claim without an assignment or thread and preserves unknown state', async () => {
    const f = await fixture()
    await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!, false))
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const cells = (await computedCells(f, runId)).filter(value => value.metric === 'false_mastery_next_delayed.v1')
    expect(cells.length).toBeGreaterThan(0)
    expect(cells[0]).toMatchObject({ populationState: 'unknown', allEligibleValue: null, counts: { maturedClaims: 1, checkedClaims: 0 } })
    const rows = await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).take(8))
    expect(rows.find(row => row.rowKind === 'first_check_claim_v2')?.snapshot).toMatchObject({ firstSlot: { stateAtEligibility: 'unknown', acceptance: null, stateAtAcceptance: null } })
  })

  test.each(['unresolved', 'late'] as const)('seals one %s v2 claim, retaining its reason and deletion scope', async slotState => {
    const f = await fixture()
    const claim = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!, true, slotState))
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const cells = (await computedCells(f, runId)).filter(value => value.metric === 'false_mastery_next_delayed.v1'
      && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')
    expect(cells).toHaveLength(1)
    expect(cells[0]).toMatchObject({ counts: { maturedClaims: 1, checkedClaims: 0 }, allEligibleValue: null })
    expect(cells[0]!.reasonCodes).toContain(slotState === 'unresolved' ? 'no_qualifying_delayed_slot' : 'abandoned')
    expect(cells[0]!.horizonDays).toBe(slotState === 'unresolved' ? null : 7)
    const run = (await f.t.run(ctx => ctx.db.get(runId)))!
    expect(reportControl(run).claimCount).toBe(1)
    const rows = await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).take(8))
    const saved = rows.filter(row => row.rowKind === 'first_check_claim_v2')
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ learningVoidId: f.sources[0]!.learningVoidId, facts: { claimKey: claim.claim.claimKey, claimSequence: 1 } })
    const serialized = JSON.stringify(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null }))
    for (const secret of [...Object.values(STORAGE_CANARIES), OWNER, claim.claim.claimKey, claim.claim.basisAttemptId, claim.firstCheckOpportunityId]) expect(serialized).not.toContain(secret)
  })

  test.each(['watermark', 'cutoff'] as const)('a post-%s link cannot replace the pinned unresolved claim', async boundary => {
    const f = await fixture()
    const claim = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!, true, 'unresolved'))
    const runId = await f.begin()
    if (boundary === 'watermark') await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
    await f.t.run(ctx => seedReportClaimLink(ctx, f.sources[0]!, claim, REPORT_NOW + (boundary === 'cutoff' ? 1 : -1)))
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const cell = (await computedCells(f, runId)).find(value => value.metric === 'false_mastery_next_delayed.v1'
      && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
    expect(cell).toMatchObject({ horizonDays: null, counts: { maturedClaims: 1, checkedClaims: 0 } })
    expect(cell.reasonCodes).toContain('no_qualifying_delayed_slot')
  })

  test('coalesces request/build replay and excludes concurrent post-watermark changes', async () => {
    const f = await fixture()
    const [runId, repeated] = await Promise.all([f.begin(), f.begin()])
    expect(repeated).toBe(runId)
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
    const sourceOwner = f.sources[0]!
    await f.t.run(async ctx => {
      const fact = await ctx.db.get(sourceOwner.rows.learnMeasurementReportFacts)
      expect(fact).toBeNull()
      const assignment = (await ctx.db.get(sourceOwner.rows.learnMeasurementAssignments))!
      const enrollment = (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q => q.eq('userId', OWNER).eq('fact.assignmentId', assignment._id)).first())!
      if (enrollment.fact.kind !== 'enrollment') throw new Error('Missing enrollment')
      await appendLearnMeasurementFact(ctx, OWNER, { epoch: 'fixture-epoch', learningVoidId: sourceOwner.learningVoidId, occurredAt: REPORT_NOW + 1,
        fact: { ...enrollment.fact, recordRevision: 2, snapshot: { ...enrollment.fact.snapshot, anchorAt: null } } })
    })
    await Promise.all([f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId }), f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })])
    await f.complete(runId)
    const before = await allCells(f, runId)
    expect((await computedCells(f, runId)).some(cell => cell.allEligibleValue === -20)).toBe(true)
    await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId: runId })
    expect(await allCells(f, runId)).toEqual(before)
    expect(await f.begin()).toBe(runId)
  })

  test('missing source pages cannot seal', async () => {
    const f = await fixture(1)
    const runId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })
    await f.t.run(async ctx => { const row = await ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId).eq('sequence', 2)).unique(); await ctx.db.delete(row!._id) })
    await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId: runId })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'source_manifest_mismatch' })
  })

  test('oversized source records fail incomplete instead of silently truncating', async () => {
    const f = await fixture()
    const runId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
    capabilities.maxInputBytes = 1
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'source_input_overflow' })
  })
})

describe('viewer grants and current revocation', () => {
  test('a fresh discovery read drops grant and run references at expiry as time advances', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const discover = () => f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })
    const expiresAt = REPORT_NOW + 10 * 86_400_000
    vi.setSystemTime(expiresAt - 1)
    expect(await discover()).toMatchObject({ status: 'available', grants: [{ viewerGrantId: f.grantId, expiresAt,
      latestRun: { reportRunId } }] })
    vi.setSystemTime(expiresAt)
    expect(await discover()).toEqual({ version, status: 'available', grants: [], isComplete: true, serverTime: expect.any(Number) })
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).rejects.toThrow('Learn access denied')
  })

  test('a newly discovered grant can refresh from its earliest enrollment start', async () => {
    const f = await fixture()
    const discovery = await f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })
    expect(discovery).toMatchObject({ status: 'available', isComplete: true, grants: [
      { viewerGrantId: f.grantId, enrollableFrom: REPORT_START - 1, latestRun: null },
    ] })
    const { viewerGrantId, enrollableFrom } = discovery.grants[0]!
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, viewerGrantId, enrollmentStartAt: enrollableFrom - 1 }))
      .toEqual({ version, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    const result = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, viewerGrantId, enrollmentStartAt: enrollableFrom })
    if (result.status !== 'requested') throw new Error('Expected first refresh')
    expect(await f.complete(result.reportRunId)).toMatchObject({ status: 'sealed', query: { enrollmentStartAt: enrollableFrom } })
  })

  test('discovery stays identical through first publication and returns the latest refresh identity', async () => {
    const f = await fixture()
    const discover = () => f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })
    const discovery = { version, status: 'available', isComplete: true, serverTime: expect.any(Number) }
    const grant = { viewerGrantId: f.grantId, cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', protocolVersion: 'protocol.fixture',
      enrollableFrom: REPORT_START - 1, expiresAt: REPORT_NOW + 10 * 86_400_000 }
    const noRun = await discover()
    const reportRunId = await f.begin()
    const requestAudits = await reportAudits(f)
    const building = await discover()
    expect(await reportAudits(f)).toEqual(requestAudits)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId }))
      .toMatchObject({ status: 'building' })
    expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed' })
    const manifestAudits = await reportAudits(f)
    expect(manifestAudits.slice(requestAudits.length)).toMatchObject([
      { action: 'manifest', status: 'building', reportRunId },
      { action: 'manifest', status: 'sealed', reportRunId },
    ])
    expect(await discover()).toEqual(building)
    expect(await reportAudits(f)).toEqual(manifestAudits)

    const reference = { reportRunId, cutoff: REPORT_NOW, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END }
    expect(noRun).toEqual({ ...discovery, grants: [{ ...grant, latestRun: null }] })
    expect(building).toEqual({ ...discovery, grants: [{ ...grant, latestRun: reference }] })
    vi.setSystemTime(REPORT_NOW + 1000)
    const next = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, cutoff: Date.now(),
      idempotencyKey: 'report-fixture-refresh-0002' })
    if (next.status !== 'requested') throw new Error('Expected refresh')
    expect(await discover()).toEqual({ ...discovery, grants: [{ ...grant,
      latestRun: { ...reference, reportRunId: next.reportRunId, cutoff: REPORT_NOW + 1000 } }] })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: next.reportRunId }))
      .toMatchObject({ status: 'sealed', reportRunId, query: { cutoff: REPORT_NOW } })
  })

  test.each(['building', 'failed'] as const)('fresh discovery resolves the last readable sealed report past nine other ranges while the refresh is %s', async status => {
    const f = await fixture()
    const lastReadable = await f.begin()
    expect(await f.complete(lastReadable)).toMatchObject({ status: 'sealed', reportRunId: lastReadable })
    vi.setSystemTime(REPORT_NOW + 1)
    const unreadable = await f.begin({ cutoff: Date.now(), idempotencyKey: 'newer-same-range-report' })
    expect(await f.complete(unreadable)).toMatchObject({ status: 'sealed', reportRunId: unreadable })
    await f.t.run(async ctx => {
      const pin = await ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', unreadable).eq('sequence', 1)).unique()
      await ctx.db.delete(pin!._id)
    })
    for (let index = 1; index <= 9; index++) {
      vi.setSystemTime(REPORT_NOW + 1 + index)
      const other = await f.begin({ enrollmentEndAt: REPORT_END + index, cutoff: Date.now(), idempotencyKey: `other-report-range-${index}` })
      expect(await f.complete(other)).toMatchObject({ status: 'sealed', reportRunId: other })
    }
    vi.setSystemTime(REPORT_NOW + 20)
    const refresh = await f.begin({ cutoff: Date.now(), idempotencyKey: 'refresh-original-range' })
    if (status === 'failed') {
      const claim = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!))
      await f.t.run(ctx => ctx.db.patch(claim.firstCheckOpportunityId, { firstCheckClaim: { ...claim.claim, claimKey: 'conflicting-claim' } }))
      await f.complete(refresh)
      expect(await f.t.run(ctx => ctx.db.get(refresh))).toMatchObject({ status: 'failed', reasonCode: 'conflicting_first_slot' })
    }
    const before = await reportAudits(f)
    const discovery = await f.t.withIdentity(VIEWER).mutation(api.learnV2MeasurementReports.discoverReports, { version })
    expect(discovery.grants[0]?.latestRun).toEqual({ reportRunId: refresh, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW + 20 })
    expect(await reportAudits(f)).toEqual(before)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: discovery.grants[0]!.latestRun!.reportRunId }))
      .toMatchObject({ status: 'sealed', reportRunId: lastReadable, query: { cutoff: REPORT_NOW } })
    expect((await reportAudits(f)).slice(before.length)).toMatchObject([{ action: 'manifest', status: 'sealed', reportRunId: lastReadable }])
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: lastReadable, cursor: null }))
      .toMatchObject({ reportRunId: lastReadable, cells: expect.any(Array) })
  }, 30_000)

  test('fallback finds a readable seal past nine same-range seals under another approval', async () => {
    const f = await fixture(6)
    const lastReadable = await f.begin()
    expect(await f.complete(lastReadable)).toMatchObject({ status: 'sealed', reportRunId: lastReadable })

    const approval = LEARN_REPORT_APPROVALS[0]!
    const owners = approval.owners
    approval.owners = owners.slice(0, 5)
    for (let index = 1; index <= 9; index++) {
      vi.setSystemTime(REPORT_NOW + index)
      const other = await f.begin({ cutoff: Date.now(), idempotencyKey: `other-report-approval-${index}` })
      expect(await f.complete(other)).toMatchObject({ status: 'sealed', reportRunId: other })
    }

    approval.owners = owners
    vi.setSystemTime(REPORT_NOW + 10)
    const refresh = await f.begin({ cutoff: Date.now(), idempotencyKey: 'refresh-original-approval' })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: refresh }))
      .toMatchObject({ status: 'sealed', reportRunId: lastReadable, query: { cutoff: REPORT_NOW } })
  }, 30_000)

  test.each([true, false])('cold discovery falls back after a failed refresh only when the seal has its approval digest (%s)', async indexed => {
    const f = await fixture(6)
    const sealed = await f.begin()
    expect(await f.complete(sealed)).toMatchObject({ status: 'sealed' })
    const coldViewer = f.t.withIdentity(VIEWER)
    if (!indexed) {
      await f.t.run(ctx => ctx.db.patch(sealed, { approvalDigest: undefined }))
      expect(await coldViewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })).toMatchObject({ grants: [{ latestRun: null }] })
      await expect(coldViewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealed }))
        .rejects.toThrow('Learn access denied')
    }
    const claim = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!))
    await f.t.run(ctx => ctx.db.patch(claim.firstCheckOpportunityId, { firstCheckClaim: { ...claim.claim, claimKey: 'conflicting-claim' } }))
    vi.setSystemTime(REPORT_NOW + 1)
    const reportRunId = await f.begin({ cutoff: Date.now(), idempotencyKey: 'failed-report-refresh' })
    await f.complete(reportRunId)
    const discovery = await coldViewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })
    expect(discovery.grants[0]?.latestRun?.reportRunId).toBe(reportRunId)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor: null })).toEqual(failedReceipt)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId, exactRun: true })).toEqual(failedReceipt)
    expect((await reportAudits(f)).at(-1)).toMatchObject({ action: 'manifest', status: 'failed', reportRunId })
    const fallback = await coldViewer.mutation(api.learnV2MeasurementReports.readReportManifest,
      { version, reportRunId: discovery.grants[0]!.latestRun!.reportRunId })
    if (indexed) expect(fallback).toMatchObject({ status: 'sealed', reportRunId: sealed })
    else expect(fallback).toEqual(failedReceipt)
    expect((await reportAudits(f)).at(-1)).toMatchObject({ action: 'manifest', status: fallback.status, reportRunId: indexed ? sealed : reportRunId })
  })

  test('personal export withholds runs and cells even after viewer access expires', async () => {
    const f = await fixture()
    const sealed = await f.begin()
    expect(await f.complete(sealed)).toMatchObject({ status: 'sealed' })
    const failed = await f.begin({ idempotencyKey: 'report-personal-export-control' })
    await f.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId: failed, reason: 'source_incomplete' })
    const authorizationId = await authorizeExport(f.viewer)
    const exportPage = (collection: 'learnMeasurementReportRuns' | 'learnMeasurementReportCells', numItems: number) =>
      f.viewer.query(api.dataExport.getUserDataPage, { authorizationId, collection, paginationOpts: { cursor: null, numItems } })
    const emptyPage = { page: [], isDone: true, continueCursor: '' }
    const expiresAt = REPORT_NOW + 10 * 86_400_000
    for (const now of [expiresAt - 1, expiresAt]) {
      vi.setSystemTime(now)
      expect(await exportPage('learnMeasurementReportRuns', 1)).toEqual(emptyPage)
      expect(await exportPage('learnMeasurementReportCells', 1)).toEqual(emptyPage)
    }
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealed }))
      .rejects.toThrow('Learn access denied')

    capabilities.reports = false
    expect(await exportPage('learnMeasurementReportRuns', 2)).toEqual(emptyPage)
    expect(await exportPage('learnMeasurementReportCells', 1)).toEqual(emptyPage)
  }, 30_000)

  test('another learner’s report source changes leave personal export unchanged', async () => {
    const f = await fixture(2)
    const learner = f.t.withIdentity({ tokenIdentifier: f.sources[1]!.base.userId })
    expect(await f.complete(await f.begin())).toEqual(failedReceipt)
    const authorizationId = await authorizeExport(learner)
    const collections = ['learnMeasurementReportRows', 'learnMeasurementSourceWatermarks', 'learnMeasurementReportFacts'] as const
    const exportPages = () => Promise.all(collections.map(collection => learner.query(api.dataExport.getUserDataPage, {
      authorizationId, collection, paginationOpts: { cursor: null, numItems: 8 },
    })))
    const before = await exportPages()
    capabilities.reports = false
    const beforeOff = await exportPages()

    capabilities.reports = true
    await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!))
    const refresh = await f.begin({ idempotencyKey: 'report-export-other-learner' })
    expect(await f.complete(refresh)).toEqual(failedReceipt)

    const after = await exportPages()
    capabilities.reports = false
    const rolledBack = await exportPages()
    expect(JSON.stringify(rolledBack)).toBe(JSON.stringify(beforeOff))
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    expect(JSON.stringify(rolledBack)).toBe(JSON.stringify(after))
    expect(rolledBack[0]).toEqual({ page: [], isDone: true, continueCursor: '' })
    expect(rolledBack[1].page).toMatchObject([{ sequence: expect.any(Number), historyCoverage: 'complete' }])
    for (const timestamp of ['_creationTime', 'createdAt', 'updatedAt']) expect(rolledBack[1].page[0]).not.toHaveProperty(timestamp)
    expect(rolledBack[2].page.length).toBeGreaterThan(0)

    await f.t.run(async ctx => {
      const other = f.sources[0]!
      const id = other.rows.learnMeasurementAssignments
      await ctx.db.patch(id, { entryPoint: 'today.alternate' })
      await writeLearnMeasurementEnrollmentFact(ctx, other.base.userId, (await ctx.db.get(id))!)
    })
    expect(JSON.stringify(await exportPages())).toBe(JSON.stringify(rolledBack))
  })

  test('off-state report handlers keep dev\'s disabled receipts and uncoded errors', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    capabilities.reports = false
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const shapeOf = (call: Promise<unknown>) => call.then(() => null, (error: Error & { data?: unknown }) => ({ data: error.data, message: error.message }))
    for (const [caller, message] of [[f.t.withIdentity(FOREIGN), 'Learn access denied'], [f.t, 'Unauthenticated']] as const) {
      const legacy = await shapeOf(caller.query(api.learnV2MeasurementReports.getReport, { version, reportRunId }))
      expect(legacy).toMatchObject({ data: undefined })
      expect(legacy!.message).toContain(message)
      const shapes = await Promise.all([
        caller.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId }),
        caller.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor: null }),
        caller.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId, cursor: null }),
        caller.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId, cursor: null }),
        caller.mutation(api.learnV2MeasurementReports.requestReport, f.request),
      ].map(shapeOf))
      for (const shape of shapes) {
        expect(shape).toMatchObject({ data: legacy!.data })
        expect(shape!.message).toContain(message)
      }
    }
    expect(await f.t.withIdentity(FOREIGN).mutation(api.learnV2MeasurementReports.discoverReports, { version }))
      .toEqual({ version, status: 'disabled', grants: [], isComplete: true })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId }))
      .toEqual({ version, status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, f.request)).toMatchObject({ status: 'disabled' })
    expect(log).not.toHaveBeenCalled()
  })

  test('legacy report queries keep their original uncoded errors while reports are off', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    capabilities.reports = false
    const shapeOf = (call: Promise<unknown>) => call.then(() => null, (error: Error & { data?: unknown }) => ({ data: error.data, message: error.message }))
    const calls = (caller: typeof f.viewer) => [
      caller.query(api.learnV2MeasurementReports.getReport, { version, reportRunId }),
      caller.query(api.learnV2MeasurementReports.getReportCells, { version, reportRunId, cursor: null }),
      caller.query(api.learnV2MeasurementReports.exportAggregateReport, { version, reportRunId, cursor: null }),
    ]
    for (const [caller, message] of [[f.t.withIdentity(FOREIGN), 'Learn access denied'], [f.t, 'Unauthenticated']] as const) {
      for (const shape of await Promise.all(calls(caller).map(shapeOf))) {
        expect(shape).toMatchObject({ data: undefined })
        expect(shape!.message).toContain(message)
      }
    }
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReport, { version, reportRunId }))
      .toEqual({ version, status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] })
  })

  test('discovery inherits signed-in ownership and hides grant and run metadata while reports are off', async () => {
    const f = await fixture()
    const runId = await f.begin()
    await f.complete(runId)
    await expect(f.t.mutation(api.learnV2MeasurementReports.discoverReports, { version })).rejects.toThrow('Unauthenticated')
    expect(await f.t.withIdentity(FOREIGN).mutation(api.learnV2MeasurementReports.discoverReports, { version }))
      .toEqual({ version, status: 'available', grants: [], isComplete: true, serverTime: expect.any(Number) })
    capabilities.reports = false
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version }))
      .toEqual({ version, status: 'disabled', grants: [], isComplete: true })
    const unauthenticated = await f.t.mutation(api.learnV2MeasurementReports.discoverReports, { version }).then(() => null, (error: Error & { data?: { code?: string } }) => error)
    expect(unauthenticated!.data?.code).toBeUndefined()
    expect(unauthenticated!.message).toContain('Unauthenticated')
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId }))
      .toEqual({ version, status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] })
  })

  test('discovers only current-scope runs and cannot fall back to a sealed run under a previous approval', async () => {
    const f = await fixture()
    await f.complete(await f.begin())
    LEARN_REPORT_APPROVALS[0]!.owners = f.sources.slice(0, 4).map(source => source.base.userId)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version }))
      .toMatchObject({ isComplete: true, grants: [{ viewerGrantId: f.grantId, latestRun: null }] })
    vi.setSystemTime(REPORT_NOW + 1000)
    const next = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, cutoff: Date.now() })
    if (next.status !== 'requested') throw new Error('Expected refresh')
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: next.reportRunId }))
      .toEqual({ version, status: 'building', reasonCodes: ['report_building'] })
  })

  test('direct request, manifest, page and export reject foreign and different-issuer principals', async () => {
    const f = await fixture()
    const runId = await f.begin()
    await f.complete(runId)
    for (const client of [f.t, f.t.withIdentity(FOREIGN), f.t.withIdentity({ tokenIdentifier: 'https://report.example|stranger', subject: 'stranger' })]) {
      await expect(client.mutation(api.learnV2MeasurementReports.requestReport, f.request)).rejects.toThrow()
      await expect(client.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).rejects.toThrow()
      await expect(client.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: runId, cursor: null })).rejects.toThrow()
      await expect(client.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).rejects.toThrow()
    }
    const foreignId = await f.t.run(async ctx => {
      const { _id: _id, _creationTime: _time, ...fields } = (await ctx.db.get(runId))!
      return ctx.db.insert('learnMeasurementReportRuns', { ...fields, userId: FOREIGN.tokenIdentifier })
    })
    const missingId = await f.t.run(async ctx => {
      const { _id: _id, _creationTime: _time, ...fields } = (await ctx.db.get(runId))!
      const id = await ctx.db.insert('learnMeasurementReportRuns', fields)
      await ctx.db.delete(id)
      return id
    })
    for (const reportRunId of [foreignId, missingId]) await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).rejects.toThrow('Learn access denied')
  })

  test.each(['revoked', 'expired', 'binding', 'grantVersion', 'cohort', 'epoch', 'unapproved'] as const)('rechecks %s grant on every RPC and export', async change => {
    const f = await fixture()
    const runId = await f.begin()
    await f.complete(runId)
    if (change === 'unapproved') LEARN_REPORT_APPROVALS.splice(0)
    else await f.t.run(ctx => ctx.db.patch(f.grantId, change === 'revoked' ? { status: 'revoked', revokedAt: REPORT_NOW }
      : change === 'expired' ? { expiresAt: REPORT_NOW } : change === 'binding' ? { principalBindingVersion: 'forged' }
        : change === 'grantVersion' ? { grantVersion: 'forged' } : change === 'cohort' ? { cohortVersion: 'foreign.cohort' } : { epoch: 'foreign.epoch' }))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version }))
      .toEqual({ version, status: 'available', grants: [], isComplete: true, serverTime: expect.any(Number) })
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.requestReport, f.request)).rejects.toThrow('Learn access denied')
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).rejects.toThrow('Learn access denied')
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: runId, cursor: null })).rejects.toThrow('Learn access denied')
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).rejects.toThrow('Learn access denied')
  })

  test.each(['active', 'complete'] as const)('a %s requester deletion tombstone denies stale JWT replay', async status => {
    const f = await fixture()
    const runId = await f.begin()
    await f.complete(runId)
    await f.t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId: VIEWER.tokenIdentifier, status, phase: 'learnV2', startedAt: REPORT_NOW, updatedAt: REPORT_NOW }))
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).rejects.toThrow('deletion')
  })

  test('a source-owner tombstone immediately withholds cached aggregates before bounded deletion drains', async () => {
    const f = await fixture()
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const discover = () => f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })
    const before = await discover()
    await f.t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId: OWNER, status: 'active', phase: 'learnV2', startedAt: REPORT_NOW, updatedAt: REPORT_NOW }))
    expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'sealed' })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId }))
      .toEqual(failedReceipt)
    const audits = await reportAudits(f)
    expect(audits.at(-1)).toMatchObject({ action: 'manifest', status: 'failed', reportRunId: runId })
    const after = await discover()
    expect(after).toEqual(before)
    expect(after.grants[0]).not.toHaveProperty('latestSealedRun')
    expect(after.grants[0]?.latestRun).toEqual({ reportRunId: runId, cutoff: REPORT_NOW, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END })
    expect(await reportAudits(f)).toEqual(audits)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
  })

  test.each(['snapshot', 'document', 'folder'] as const)('%s removal revokes report reads before the cache drains', async sourceKind => {
    const f = await fixture()
    const runId = await f.begin()
    await f.complete(runId)
    const owner = f.sources[0]!
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    if (sourceKind === 'snapshot') await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: OWNER, sourceIdentityId: owner.sourceIdentityId })
    else if (sourceKind === 'document') await learner.mutation(api.documents.deleteDocument, { id: owner.documentId })
    else await learner.mutation(api.folders.deleteFolder, { id: owner.folderId })
    expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'sealed' })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
  }, 30_000)

  test('pilot retirement revokes the owner watermark before invalidating and draining report rows', async () => {
    const f = await fixture(5, 'scored', {}, true)
    const reportRunId = await f.begin()
    expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed' })
    const owner = f.sources[0]!
    const { learningVoidId, markerId } = await f.t.run(async ctx => {
      const folderId = await ctx.db.insert('folders', { userId: OWNER, name: 'Pilot', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId: OWNER, folderId, title: 'Pilot',
        status: 'draft', revision: 1, createdAt: REPORT_NOW, updatedAt: REPORT_NOW })
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId: OWNER, folderId, learningVoidId })
      return { learningVoidId, markerId }
    })

    vi.setSystemTime(REPORT_NOW + 1)
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    await learner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    expect(await f.t.run(ctx => ctx.db.get(owner.watermarkId))).toMatchObject({ reportRevokedAt: REPORT_NOW + 1, pilotEvidenceRevision: 1, hasRetiringPilot: true })
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'sealed' })
    for (const after of [0, f.sources.length])
      await expect(f.t.query(internal.learnV2MeasurementReports.readSourcePage, { reportRunId, after, count: 1 })).rejects.toThrow('source_invalidated')
    expect((await reportFailureReceipts(f, reportRunId)).map(receipt => JSON.parse(receipt))).toEqual(Array(4).fill(failedReceipt))

    await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'stale', reasonCode: 'source_invalidated' })
    expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows').withIndex('by_userId_and_reportRunId_and_sequence', q =>
      q.eq('userId', OWNER).eq('reportRunId', reportRunId)).first())).toMatchObject({ invalidatedAt: REPORT_NOW + 1 })
    expect(await f.t.run(ctx => ctx.db.get(markerId))).toBeNull()
    const historical = await f.t.run(ctx => ctx.db.get(owner.watermarkId))
    expect(historical).toMatchObject({ pilotEvidenceRevision: 1 })
    expect(historical).not.toHaveProperty('hasRetiringPilot')
    expect(await f.t.run(ctx => ctx.db.get(owner.learningVoidId))).not.toBeNull()
  })

  test.each(['legacy', 'v2', 'family', 'purge'] as const)('rebuild excludes revoked pilot scores from %s first checks and gain before check closure', async kind => {
    const f = await fixture(6, 'scored', {}, true)
    const pilot = f.sources[0]!
    const { proofId, markerId } = await f.t.run(async ctx => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER, name: 'Pilot learner', hasPilotAuthority: true })
      const { claim, slot } = await seedOrdinaryReportClaim(ctx, pilot)
      const claimFact = await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_claimKey_and_fact_claimSequence', q =>
        q.eq('userId', OWNER).eq('fact.claimKey', claim.claimKey).eq('fact.claimSequence', 1)).unique()
      if (claimFact?.fact.kind !== 'independent_claim_v2') throw new Error('Expected first-check claim')
      await ctx.db.patch(claimFact._id, { fact: kind !== 'legacy' ? { ...claimFact.fact, firstSlot: { ...slot,
        clock: pilot.clock, firstCheckOpportunityId: pilot.delayedId } } : { kind: 'independent_claim', ...claim,
        firstCheckOpportunityId: pilot.delayedId, stratum: slot.stratum, checkSequence: 1 } })
      const score = (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_submissionId', q =>
        q.eq('userId', OWNER).eq('fact.submissionId', pilot.outcomes[1]!.submissionId)).take(8)).find(row => row.fact.kind === 'score')
      if (score?.fact.kind !== 'score') throw new Error('Expected a scored delayed check')
      await ctx.db.patch(score._id, { fact: { ...score.fact, snapshot: { ...score.fact.snapshot, masteryEligible: true } } })
      await ctx.db.patch(pilot.delayedId, { phase: 'scored_fail', firstCheckClaim: claim, checkSequence: 1, pilotScoped: true })
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId: OWNER, folderId: pilot.folderId,
        learningVoidId: pilot.learningVoidId, objectiveId: pilot.scope.objectiveId, creationKey: 'report-withdrawal' })
      await ctx.db.patch(pilot.learningVoidId, { pilotScoped: true })
      await ctx.db.patch(pilot.sourceIdentityId, { pilotScoped: true })
      if (kind === 'family') await ctx.db.patch(pilot.rows.learnMeasurementFamilies, {
        pilotSpaceId: pilot.learningVoidId, status: 'provisional_equivalent',
      })
      return { markerId, proofId: await seedSeparationProof(ctx, pilot) }
    })
    const metrics = async (reportRunId: Id<'learnMeasurementReportRuns'>) => {
      const input = await sealedMeasurementReportInput(f.t, reportRunId)
      const cells = (await buildLearningMeasurementReport(input)).pages.flatMap(page => page.cells)
      const claim = input.rows.find(row => row.kind === 'first_check_claim' || row.kind === 'first_check_claim_v2')
      const episode = input.rows.find(row => row.kind === 'episode' && row.learningVoidId === pilot.learningVoidId)
      return { firstSlot: claim?.kind === 'first_check_claim_v2' ? claim.firstSlot : claim, episode,
        falseMastery: cells.find(cell => cell.metric === 'false_mastery_next_delayed.v1' && cell.stratum.startingBand === 'all' && cell.weighting === 'capability_episode'),
        gain: cells.find(cell => cell.metric === 'verified_learning_gain.v1' && cell.horizonDays === 7 && cell.stratum.startingBand === 'all' && cell.weighting === 'capability_episode') }
    }
    const original = await f.begin()
    expect(await f.complete(original)).toMatchObject({ status: 'sealed' })
    expect(await metrics(original)).toMatchObject({ firstSlot: { unresolvedReason: null, result: { evidenceAvailable: true } },
      falseMastery: { counts: { checkedClaims: 1, failedClaims: 1 } }, gain: { counts: { comparablePairs: 6 } } })

    capabilities.responses = true
    vi.setSystemTime(REPORT_NOW + 1)
    if (kind === 'family') {
      const familyId = pilot.rows.learnMeasurementFamilies
      const family = (await f.t.run(ctx => ctx.db.get(familyId)))!
      const invalidateFamily = makeFunctionReference<'mutation'>('learnV2MeasurementItems:invalidateFamily')
      await expect(f.t.mutation(invalidateFamily, { tokenIdentifier: OWNER, familyId,
        expectedRecordRevision: family.recordRevision, reasonCode: 'wrong_key' })).resolves.toMatchObject({ status: 'quarantined' })
      expect(await f.t.run(ctx => ctx.db.get(markerId))).toMatchObject({ evidenceWithdrawnAt: REPORT_NOW + 1, evidenceWithdrawal: { cursor: null } })
    } else if (kind === 'purge') {
      for (let batch = 0; ; batch++) {
        expect(batch).toBeLessThan(8)
        const { pending } = await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: OWNER, sourceIdentityId: pilot.sourceIdentityId })
        if (!pending) break
      }
      expect(await f.t.run(ctx => ctx.db.get(markerId))).toMatchObject({ evidenceWithdrawnAt: REPORT_NOW + 1, evidenceWithdrawal: { cursor: null } })
      vi.setSystemTime(REPORT_NOW + 2)
    } else {
      await f.t.mutation(internal.learnV2PilotSpaces.withdrawProof, { proofId })
      expect(await f.t.run(ctx => ctx.db.get(proofId))).toMatchObject({ withdrawnAt: REPORT_NOW + 1, withdrawal: { cursor: null } })
    }
    expect(await f.t.run(ctx => ctx.db.get(pilot.watermarkId))).toMatchObject({ pilotEvidenceRevision: 1 })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: original })).toEqual(failedReceipt)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: original, cursor: null })).toEqual(failedReceipt)
    const rebuilt = await f.begin({ idempotencyKey: 'report-after-evidence-revocation', cutoff: Date.now() })
    expect(await f.complete(rebuilt)).toMatchObject({ status: 'sealed' })
    const rebuiltMetrics = await metrics(rebuilt)
    expect(rebuiltMetrics).toMatchObject({
      firstSlot: { evidenceExcludedByWithdrawal: true, unresolvedReason: null, result: { evidenceAvailable: true } },
      episode: { evidenceExcludedByWithdrawal: true, disposition: 'valid_scored', cold: { evidenceAvailable: true }, delayed: { evidenceAvailable: true } },
      falseMastery: { observedValue: null, counts: { checkedClaims: 0, failedClaims: 0, scoredEvidenceExcluded: 1, dispositions: { valid_scored: 1, evidence_unavailable: 0 } },
        attritionByStartingBand: { from40To80: { population: 1, accepted: 1, validScored: 1, paired: 0 } } },
      gain: { observedValue: -20, counts: { validColdScores: 6, validDelayedScores: 6, comparablePairs: 5, scoredEvidenceExcluded: 1,
        distinctLearners: { validColdScores: 6, validDelayedScores: 6, comparablePairs: 5 }, dispositions: { valid_scored: 6, evidence_unavailable: 0 } },
        attritionByStartingBand: { from40To80: { population: 6, accepted: 6, validScored: 6, paired: 5 } } },
    })
    expect(rebuiltMetrics.firstSlot).not.toHaveProperty('closureDisposition')
    expect(rebuiltMetrics.episode).not.toHaveProperty('closureDisposition')
    expect(await f.t.run(ctx => ctx.db.get(pilot.delayedId))).toMatchObject({ phase: 'scored_fail' })
    if (kind === 'legacy' || kind === 'v2') expect(await f.t.run(ctx => ctx.db.get(proofId))).toMatchObject({ withdrawal: { cursor: null } })
    await f.t.run(async ctx => {
      const rows = await ctx.db.query('learnMeasurementReportRows').withIndex('by_userId_and_reportRunId_and_sequence', q =>
        q.eq('userId', OWNER).eq('reportRunId', rebuilt)).take(8)
      const scoped = rows.filter(row => row.learningVoidId === pilot.learningVoidId)
      expect(scoped).toHaveLength(2)
      for (const row of scoped) expect(await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q =>
        q.eq('markerId', markerId).eq('rowId', row._id)).unique()).toMatchObject({ table: 'learnMeasurementReportRows', deleted: false })
    })
    if (kind === 'family') {
      await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
      expect(await f.t.run(ctx => ctx.db.get(pilot.delayedId))).toMatchObject({ phase: 'scored_fail' })
      expect(await f.t.run(ctx => ctx.db.get(markerId))).not.toHaveProperty('evidenceWithdrawal')
    }
  })

  test.each([false, true])('deletes a 332-subfolder tree in bounded batches with reports enabled=%s', async reports => {
    capabilities.reports = reports
    const f = await fixture(reports ? 5 : 0, 'scored', {}, true)
    const reportRunId = reports ? await f.begin() : null
    if (reportRunId) expect(await f.complete(reportRunId)).toMatchObject({ status: 'sealed' })
    await drainScheduled(f.t)
    const rootId = await f.t.run(async ctx => {
      const userId = OWNER
      const rootId = await ctx.db.insert('folders', { userId, name: 'Root', documentCount: 0 })
      for (let index = 0; index < 332; index++) {
        await ctx.db.insert('folders', { userId, name: `Subfolder ${index}`, parentId: rootId, documentCount: 0 })
      }
      return rootId
    })
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    await expect(learner.mutation(api.folders.deleteFolder, { id: rootId })).resolves.toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })
    const scheduled = () => f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    const jobs = (await scheduled()).filter(job => job.state.kind === 'pending')
    expect(jobs).toHaveLength(1)
    expect(jobs.some(job => job.name === 'learnV2Retention:invalidateReportRows')).toBe(false)
    expect(await f.t.run(ctx => ctx.db.get(rootId))).toBeNull()
    if (reportRunId) {
      expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
      expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'sealed' })
    }
    for (let round = 0; ; round++) {
      expect(round).toBeLessThan(500)
      vi.runAllTimers()
      if (!(await scheduled()).some(job => job.state.kind === 'pending' || job.state.kind === 'inProgress')) break
      await f.t.finishInProgressScheduledFunctions()
    }
    expect((await scheduled()).some(job => job.name === 'learnV2Retention:invalidateReportRows')).toBe(reports)
    const remainingSubtree = await f.t.run(ctx =>
      ctx.db.query('folders').withIndex('by_userId_and_parentId', q => q.eq('userId', OWNER).eq('parentId', rootId)).collect(),
    )
    expect(remainingSubtree).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
    expect(await f.t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
    if (reportRunId) expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'stale' })
  }, 60_000)

  test('normalizes two scores with twenty large backing documents under transaction limits', async () => {
    const f = await fixture(5, 'scored', {}, true)
    const owner = f.sources[0]!
    const backingBytes = 860 * 1024
    const snapshot = (await f.t.run(ctx => ctx.db.get(owner.sourceSnapshotId)))!
    const lastDocuments: Id<'documents'>[] = []
    for (const { submissionId } of owner.outcomes) {
      for (let index = 0; index < 10; index++) {
        const documentId = await f.t.run(async ctx => {
          const documentId = await ctx.db.insert('documents', { userId: OWNER, folderId: owner.folderId, status: 'success',
            filename: `Source ${index}`, fileSize: 1, sourceUrl: 'x'.repeat(backingBytes),
            sourceRevision: snapshot.sourceRevision, contentHash: snapshot.contentHash })
          const identityId = await ctx.db.insert('learnSourceIdentities', { userId: OWNER, learningVoidId: owner.learningVoidId,
            origin: 'folder_document', externalKey: String(documentId), folderDocumentId: documentId })
          const { _id, _creationTime, ...fields } = snapshot
          const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { ...fields, sourceIdentityId: identityId })
          await ctx.db.insert('learnResponseEvidenceLinks', { ...owner.base, learningVoidId: owner.learningVoidId,
            aggregate: { learningVoidId: owner.learningVoidId }, submissionId, evidenceStatus: 'available',
            dependency: { kind: 'snapshot', sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: 'support-hash' } })
          return documentId
        })
        if (index === 9) lastDocuments.push(documentId)
      }
    }
    expect(backingBytes * 20).toBeGreaterThan(16 * 1024 * 1024)
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const episodeFor = async (reportRunId: Id<'learnMeasurementReportRuns'>) => (await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows')
      .withIndex('by_userId_and_reportRunId_and_sequence', q => q.eq('userId', OWNER).eq('reportRunId', reportRunId)).take(4)))
      .find(row => row.rowKind === 'episode')?.snapshot
    expect(await episodeFor(runId)).toMatchObject({ cold: { evidenceAvailable: true }, delayed: { evidenceAvailable: true } })

    await f.t.run(ctx => ctx.db.patch(lastDocuments[1]!, { contentHash: 'revised' }))
    vi.setSystemTime(REPORT_NOW + 1)
    const refreshed = await f.begin({ cutoff: Date.now() })
    await f.extract(refreshed)
    expect(await episodeFor(refreshed)).toMatchObject({ cold: { evidenceAvailable: true }, delayed: { evidenceAvailable: false } })
  }, 30_000)

  test('cache invalidation preserves failed and stale build diagnostics', async () => {
    const f = await fixture(1)
    const failed = await f.begin()
    const stale = await f.begin({ enrollmentEndAt: REPORT_END + 1, idempotencyKey: 'report-stale-diagnostic' })
    for (const reportRunId of [failed, stale]) {
      await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
      await f.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId, reason: 'progress_deadline_exceeded', stale: reportRunId === stale })
    }
    await f.t.withIdentity({ tokenIdentifier: OWNER }).mutation(api.documents.deleteDocument, { id: f.sources[0]!.documentId })
    await drainScheduled(f.t)
    for (const [reportRunId, status] of [[failed, 'failed'], [stale, 'stale']] as const) {
      expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status, reasonCode: 'progress_deadline_exceeded' })
      const rows = await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows')
        .withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', reportRunId)).take(1))
      expect(rows).toMatchObject([{ invalidatedAt: REPORT_NOW }])
    }
  }, 30_000)

  test('large post-watermark score history in another epoch leaves audited reads sealed until an integrity change', async () => {
    const f = await fixture(5, 'scored', {}, true)
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const owner = f.sources[0]!
    const score = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts')
      .withIndex('by_userId_and_fact_kind', q => q.eq('userId', OWNER).eq('fact.kind', 'score')).first())
    if (!score) throw new Error('Missing score fixture')
    expect(getDocumentSize(score) * 12_000).toBeGreaterThan(16_777_216)
    const { _id, _creationTime, ...record } = score
    const watermark = (await f.t.run(ctx => ctx.db.get(owner.watermarkId)))!
    for (let offset = 0; offset < 12_000; offset += 200) await f.t.run(async ctx => {
      for (let index = 0; index < 200; index++) await ctx.db.insert('learnMeasurementReportFacts', {
        ...record, epoch: 'another-epoch', sequence: watermark.sequence + offset + index + 1,
      })
    })
    await f.t.run(ctx => ctx.db.patch(owner.watermarkId, { sequence: watermark.sequence + 12_000 }))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toMatchObject({ status: 'sealed' })
    const page = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: runId, cursor: null })
    expect(page).toMatchObject({ reportRunId: runId, cells: expect.any(Array) })
    expect(page).not.toHaveProperty('status')
    for (const read of [api.learnV2MeasurementReports.exportReportPage, api.learnV2MeasurementReports.downloadReportPage]) {
      expect(await f.viewer.mutation(read, { version, reportRunId: runId, cursor: null })).toMatchObject({ status: 'aggregate_page' })
    }
    await f.t.run(async ctx => {
      const integrityEventId = await ctx.db.insert('learnResponseIntegrityEvents', { ...owner.base, learningVoidId: owner.learningVoidId,
        submissionId: owner.outcomes[1]!.submissionId, sequence: 1, sourceFactSequence: watermark.sequence + 12_001,
        kind: 'evidence_unavailable', reasonCode: 'source_invalidated', policyVersion: 'integrity.v1', effectiveAt: REPORT_NOW })
      await appendLearnMeasurementFact(ctx, OWNER, { epoch: 'another-epoch', learningVoidId: owner.learningVoidId, occurredAt: REPORT_NOW,
        fact: { kind: 'integrity', submissionId: owner.outcomes[1]!.submissionId, integrityEventId,
          currentEligibility: 'excluded', evidenceAvailable: false, bodyAvailability: 'available' } })
    })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    for (const read of [api.learnV2MeasurementReports.readReportCells, api.learnV2MeasurementReports.exportReportPage, api.learnV2MeasurementReports.downloadReportPage]) {
      expect(await f.viewer.mutation(read, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
    }
  }, 120_000)

  test('revocation byte budget exhaustion returns incomplete without throwing under transaction limits', async () => {
    const f = await fixture(9, 'scored', {}, true)
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: 'sealed' })
    const pins = await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows')
      .withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).take(9))
    for (const pin of pins) await f.t.run(ctx => ctx.db.patch(pin._id, { snapshot: { ...pin.snapshot, learnerKey: 'x'.repeat(900 * 1024) } }))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    for (const read of [api.learnV2MeasurementReports.readReportCells, api.learnV2MeasurementReports.exportReportPage, api.learnV2MeasurementReports.downloadReportPage]) {
      expect(await f.viewer.mutation(read, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
    }
  }, 30_000)

  test.each([-1, 0, 1])('a pilot integrity fact at close plus %s ms revokes the old snapshot and preserves window accounting', async offset => {
    const f = await fixture()
    const owner = f.sources[0]!
    await f.t.run(async ctx => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER, name: 'Pilot learner', hasPilotAuthority: true })
      await ctx.db.insert('learnPilotFolderTombstones', { userId: OWNER, folderId: owner.folderId, learningVoidId: owner.learningVoidId })
      await ctx.db.patch(owner.learningVoidId, { pilotScoped: true })
    })
    const runId = await f.begin()
    await f.complete(runId)
    const inputDigest = (await f.t.run(ctx => ctx.db.get(runId)))!.inputDigest
    await f.t.run(async ctx => {
      const opportunity = (await ctx.db.get(owner.delayedId))!
      const eventId = await ctx.db.insert('learnResponseIntegrityEvents', { ...owner.base, learningVoidId: owner.learningVoidId,
        submissionId: owner.outcomes[1]!.submissionId, sequence: 1, sourceFactSequence: 8, kind: 'evidence_unavailable',
        reasonCode: 'source_invalidated', policyVersion: 'integrity.v1', effectiveAt: opportunity.closeAt + offset })
      await ctx.db.patch(owner.outcomes[1]!.submissionId, { currentEligibility: 'excluded', evidenceStatus: 'evidence_unavailable' })
      await appendLearnMeasurementFact(ctx, OWNER, { epoch: 'fixture-epoch', learningVoidId: owner.learningVoidId, occurredAt: REPORT_NOW,
        fact: { kind: 'integrity', submissionId: owner.outcomes[1]!.submissionId, integrityEventId: eventId,
          currentEligibility: 'excluded', evidenceAvailable: false, bodyAvailability: 'available' } })
    })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
    vi.setSystemTime(REPORT_NOW + 1000)
    await f.t.run(async ctx => { for (const source of f.sources) await ctx.db.patch(source.watermarkId, { dueWorkThrough: REPORT_NOW + 1000 }) })
    const next = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, cutoff: REPORT_NOW + 1000 })
    if (next.status !== 'requested') throw new Error('Expected refresh')
    expect(next.reportRunId).not.toBe(runId)
    expect(await f.complete(next.reportRunId)).toMatchObject({ status: 'sealed' })
    expect((await f.t.run(ctx => ctx.db.get(next.reportRunId)))!.inputDigest).not.toBe(inputDigest)
    const cell = (await computedCells(f, next.reportRunId)).find(value => value.horizonDays === 7 && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
    // Four pairs go 60 -> 40; the excluded delayed score leaves cold 60, so bounds are (4*-20 - 60)/5 and (4*-20 + 40)/5.
    expect(cell).toMatchObject({ observedValue: -20, allEligibleValue: null, missingOutcomeBounds: { lower: -28, upper: -8 }, counts: {
      comparablePairs: 4, validColdScores: 5, validDelayedScores: offset < 0 ? 4 : 5,
      dispositions: { valid_scored: offset < 0 ? 4 : 5, evidence_unavailable: offset < 0 ? 1 : 0 },
    } })
    expect(cell.counts.scoredEvidenceExcluded ?? 0).toBe(offset < 0 ? 0 : 1)
  }, 30_000)

  test('refresh creates a new run and exposes the dated last-completed manifest while building', async () => {
    const f = await fixture()
    const first = await f.begin()
    await f.complete(first)
    vi.setSystemTime(REPORT_NOW + 86_400_000)
    const next = await f.t.mutation(internal.learnV2MeasurementReports.dailyRefresh, f.request)
    if (next.status !== 'requested') throw new Error('Expected refresh')
    expect(next.reportRunId).not.toBe(first)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: next.reportRunId })).toMatchObject({
      status: 'sealed', reportRunId: first, query: { cutoff: REPORT_NOW }, provenance: { extractionEndedAt: REPORT_NOW },
    })
    expect((await reportAudits(f)).at(-1)).toMatchObject({ action: 'manifest', reportRunId: first })
    const jobs = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(jobs.some(job => job.name === 'learnV2MeasurementReports:dailyRefresh' && job.scheduledTime > REPORT_NOW + 86_400_000)).toBe(true)
  })
})

async function continuation(f: Awaited<ReturnType<typeof fixture>>, reportRunId: Id<'learnMeasurementReportRuns'>) {
  const run = (await f.t.run(ctx => ctx.db.get(reportRunId)))!
  if (!run.continuationId) throw new Error('Missing persisted report continuation')
  const job = await f.t.run(ctx => ctx.db.system.get('_scheduled_functions', run.continuationId!))
  return { run, job }
}

describe('report continuation recovery', () => {
  test.each([false, true])('reads and recovers a stranded run at another cutoff with a prior seal=%s', async priorSeal => {
    const f = await fixture()
    const sealed = priorSeal ? await f.begin() : null
    if (sealed) expect(await f.complete(sealed)).toMatchObject({ status: 'sealed' })
    vi.setSystemTime(REPORT_NOW + 1)
    const cutoff = Date.now()
    const reportRunId = await f.begin({ cutoff })
    const { run } = await continuation(f, reportRunId)
    await f.t.run(ctx => ctx.scheduler.cancel(run.continuationId!))
    vi.setSystemTime(run.progressDeadlineAt!)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })).toMatchObject({
      grants: [{ latestRun: { reportRunId, cutoff, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END } }],
    })
    const reference = { version, reportRunId }
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { ...reference, exactRun: true })).toEqual(failedReceipt)
    const resolved = await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, reference)
    if (sealed) expect(resolved).toMatchObject({ status: 'sealed', reportRunId: sealed })
    else expect(resolved).toEqual(failedReceipt)
    const healthy = await f.begin({ cutoff: Date.now(), enrollmentEndAt: REPORT_END + 1, idempotencyKey: 'report-healthy-new-cutoff' })
    const refresh = await f.begin({ cutoff: Date.now() })
    expect(refresh).not.toBe(reportRunId)
    expect(await f.t.run(ctx => ctx.db.get(healthy))).toMatchObject({ status: 'building' })
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', reasonCode: 'continuation_lost' })
    expect((await continuation(f, refresh)).job?.state.kind).toBe('pending')
  })

  test('leaves stranded runs without an approval digest untouched at both cutoffs', async () => {
    const f = await fixture(1)
    const older = await f.begin()
    vi.setSystemTime(REPORT_NOW + 1)
    const cutoff = Date.now()
    const sameCutoff = await f.begin({ cutoff })
    await f.t.run(async ctx => {
      for (const reportRunId of [older, sameCutoff]) {
        const run = (await ctx.db.get(reportRunId))!
        await ctx.scheduler.cancel(run.continuationId!)
        await ctx.db.patch(reportRunId, { approvalDigest: undefined })
      }
    })
    const before = await f.t.run(ctx => Promise.all([ctx.db.get(older), ctx.db.get(sameCutoff)]))
    const replacement = await f.begin({ cutoff })
    expect(replacement).not.toBe(sameCutoff)
    expect(await f.t.run(ctx => Promise.all([ctx.db.get(older), ctx.db.get(sameCutoff)]))).toEqual(before)
    expect((await continuation(f, replacement)).job?.state.kind).toBe('pending')
  })

  test('checks keys bound to a later candidate before coalescing with a building run', async () => {
    const f = await fixture(1)
    const first = await f.begin()
    const idempotencyKey = 'report-other-range-command'
    const second = await f.begin({ enrollmentEndAt: REPORT_END + 1, idempotencyKey })
    const before = await f.t.run(ctx => ctx.db.get(first))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, idempotencyKey })).toEqual({
      version, status: 'unavailable', reasonCodes: ['idempotency_conflict'],
    })
    expect(await f.t.run(ctx => ctx.db.get(first))).toEqual(before)
    expect(await f.begin({ enrollmentEndAt: REPORT_END + 1, idempotencyKey })).toBe(second)
  })

  test.each(['success', 'failed', 'canceled'] as const)('recovers a building run whose current continuation is %s', async state => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = await fixture(1, 'scored', { finalizeReport: internalAction({
      args: { reportRunId: v.id('learnMeasurementReportRuns') }, returns: v.null(),
      handler: async () => { if (state === 'failed') throw new Error('report_worker_interrupted'); return null },
    }) })
    const reportRunId = await f.begin()
    if (state === 'canceled') {
      const current = await continuation(f, reportRunId)
      await f.t.run(ctx => ctx.scheduler.cancel(current.run.continuationId!))
    } else await drainScheduled(f.t)
    const before = await continuation(f, reportRunId)
    expect(before.run.status).toBe('building')
    expect(before.job?.state.kind).toBe(state)
    expect(errors).toHaveBeenCalledTimes(state === 'failed' ? 1 : 0)
    const replacement = await f.begin()
    expect(replacement).not.toBe(reportRunId)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', reasonCode: 'continuation_lost' })
    expect((await continuation(f, replacement)).job).toMatchObject({ name: 'learnV2MeasurementReports:pinReportOwners', state: { kind: 'pending' } })
    expect(await f.begin()).toBe(replacement)
  })

  test('recovers when the failure-recording RPC itself fails', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = await fixture(1, 'scored', { failReport: internalMutation({
      args: { reportRunId: v.id('learnMeasurementReportRuns'), reason: v.string(), stale: v.optional(v.boolean()) }, returns: v.null(),
      handler: async () => { throw new Error('failure_recorder_unavailable') },
    }) })
    vi.spyOn(source, 'readLearnReportFactPage').mockRejectedValueOnce(new Error('source_read_interrupted'))
    const reportRunId = await f.begin()
    await drainScheduled(f.t)
    const before = await continuation(f, reportRunId)
    expect(before.run.status).toBe('building')
    expect(before.job).toMatchObject({ name: 'learnV2MeasurementReports:buildReportBatch', state: { kind: 'failed' } })
    expect(errors).toHaveBeenCalledOnce()
    expect(await f.begin()).not.toBe(reportRunId)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', reasonCode: 'continuation_lost' })
  })

  test.each(['pending', 'inProgress'] as const)('expires a progress lease with a %s job without letting requests renew it', async state => {
    let started: () => void = () => {}
    let release: () => void = () => {}
    const running = new Promise<void>(resolve => { started = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const f = await fixture(1, 'scored', state === 'pending' ? {} : { buildReportBatch: internalAction({
      args: { reportRunId: v.id('learnMeasurementReportRuns') }, returns: v.null(),
      handler: async () => { started(); await gate; return null },
    }) })
    const reportRunId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
    if (state === 'inProgress') { vi.runOnlyPendingTimers(); await running }
    const before = await continuation(f, reportRunId)
    expect(before.job?.state.kind).toBe(state)
    expect(before.run.progressDeadlineAt).toBe(REPORT_NOW + 15 * 60 * 1000)
    vi.setSystemTime(before.run.progressDeadlineAt! - 1)
    expect(await f.begin()).toBe(reportRunId)
    expect((await continuation(f, reportRunId)).run.progressDeadlineAt).toBe(before.run.progressDeadlineAt)
    vi.setSystemTime(before.run.progressDeadlineAt!)
    const replacement = await f.begin()
    expect(replacement).not.toBe(reportRunId)
    if (state === 'inProgress') { release(); await f.t.finishInProgressScheduledFunctions() }
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', reasonCode: 'progress_deadline_exceeded' })
    expect((await continuation(f, replacement)).job?.state.kind).toBe('pending')
  })

  test('ignores a late valid seal after recovery and keeps the original terminal reason', async () => {
    let allowSeal = false
    let pendingSeal: FunctionArgs<typeof internal.learnV2MeasurementReports.sealReport> | undefined
    const f = await fixture(5, 'scored', { sealReport: internalMutation({
      args: { reportRunId: v.id('learnMeasurementReportRuns'), cellCount: v.number(), inputDigest: v.string(),
        publicationSummary: v.object({ populationAdmission: reportPopulationAdmissionValidator, syntheticEvidence: v.optional(v.boolean()) }),
        emptyReason: v.optional(v.union(v.literal('no_eligible_population'), v.literal('not_admitted'))) },
      returns: v.null(),
      handler: async (ctx, args) => {
        if (allowSeal) return ctx.runMutation(originalSealReport, args)
        pendingSeal = args
        return null
      },
    }) })
    const reportRunId = await f.begin()
    await drainScheduled(f.t)
    const before = await continuation(f, reportRunId)
    expect(before.job?.state.kind).toBe('success')
    expect(before.run.status).toBe('building')
    expect(pendingSeal?.cellCount).toBeGreaterThan(0)
    expect(await f.begin()).not.toBe(reportRunId)
    allowSeal = true
    await f.t.mutation(internal.learnV2MeasurementReports.sealReport, pendingSeal!)
    await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId })
    await f.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId, reason: 'late_worker_failure', stale: true })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', reasonCode: 'continuation_lost' })
  })

  test('tracks new steps, renews only on progress, and preserves a normally sealed run', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    const initial = await continuation(f, reportRunId)
    expect(initial.job).toMatchObject({ name: 'learnV2MeasurementReports:pinReportOwners', state: { kind: 'pending' } })
    vi.setSystemTime(REPORT_NOW + 14 * 60 * 1000)
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
    const progressed = await continuation(f, reportRunId)
    expect(progressed.run.continuationId).not.toBe(initial.run.continuationId)
    expect(progressed.job).toMatchObject({ name: 'learnV2MeasurementReports:buildReportBatch', state: { kind: 'pending' } })
    expect(progressed.run.progressDeadlineAt).toBe(Date.now() + 15 * 60 * 1000)
    vi.setSystemTime(initial.run.progressDeadlineAt! + 1)
    expect(await f.begin()).toBe(reportRunId)
    await drainScheduled(f.t)
    const sealed = await continuation(f, reportRunId)
    expect(sealed.run.status).toBe('sealed')
    expect(sealed.job).toMatchObject({ name: 'learnV2MeasurementReports:finalizeReport', state: { kind: 'success' } })
    await f.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId, reason: 'late_worker_failure' })
    expect(await f.begin()).toBe(reportRunId)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toMatchObject({ status: 'sealed' })
  })

  test('rebuilds a legacy building run without persisted continuation metadata', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.t.run(ctx => ctx.db.patch(reportRunId, { continuationId: undefined, progressDeadlineAt: undefined }))
    expect(await f.begin()).not.toBe(reportRunId)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', reasonCode: 'continuation_lost' })
  })
})

describe('snapshot failure controls', () => {
  test.each(['pinning', 'extracting', 'computing'] as const)('owner deletion during %s terminates the run and retries allocate a new one', async phase => {
    const f = await fixture()
    const reportRunId = await f.begin()
    if (phase !== 'pinning') await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
    if (phase === 'computing') {
      for (let batch = 0; batch < 40; batch++) {
        const run = (await f.t.run(ctx => ctx.db.get(reportRunId)))!
        if (reportControl(run).phase === 'computing') break
        await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId })
      }
      expect(reportControl((await f.t.run(ctx => ctx.db.get(reportRunId)))!).phase).toBe('computing')
    }
    await f.t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId: OWNER, status: 'active', phase: 'learnV2', startedAt: REPORT_NOW, updatedAt: REPORT_NOW }))
    if (phase === 'pinning') {
      expect(await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })).toEqual({ status: 'failed', reasonCode: 'source_invalidated' })
    } else if (phase === 'extracting') await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId })
    else await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ reasonCode: 'source_invalidated', sourceCoverage: 'unknown' })
    const retry = await f.begin()
    expect(retry).not.toBe(reportRunId)
    const fresh = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, idempotencyKey: 'report-fixture-command-retry' })
    expect(fresh).toMatchObject({ status: 'requested', reportRunId: retry })
    const jobs = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(jobs.some(job => job.name === 'learnV2MeasurementReports:pinReportOwners' && job.args[0].reportRunId === retry)).toBe(true)
  })

  test('an expired grant during pinning records failure even though build authorization throws', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.t.run(ctx => ctx.db.patch(f.grantId, { expiresAt: REPORT_NOW }))
    expect(await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })).toEqual({ status: 'failed', reasonCode: 'report_access_revoked' })
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status: 'failed', sourceCoverage: 'unknown', reasonCode: 'report_access_revoked' })
    await f.t.run(ctx => ctx.db.patch(f.grantId, { expiresAt: REPORT_NOW + 86_400_000 }))
    expect(await f.begin()).not.toBe(reportRunId)
  })

  test.each(['failed', 'stale'] as const)('a retry never reuses a %s run, including the original idempotency key', async status => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId, reason: 'source_invalidated', stale: status === 'stale' })
    const retry = await f.begin()
    expect(retry).not.toBe(reportRunId)
    await f.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId, reason: 'late_build_failure' })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ status, reasonCode: 'source_invalidated' })
    expect(await f.begin()).toBe(retry)
  })

  test('registered inventory preserves a cold separation closure as unavailable evidence', async () => {
    const f = await fixture(1, 'missing')
    const sample = f.sources[0]!
    const factId = await f.t.run(async ctx => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER, name: 'Pilot learner', hasPilotAuthority: true })
      const { folderId } = (await ctx.db.get(sample.learningVoidId))!
      await ctx.db.insert('learnPilotFolderTombstones', { userId: OWNER, folderId, learningVoidId: sample.learningVoidId })
      await ctx.db.patch(sample.learningVoidId, { pilotScoped: true })
      const id = sample.rows.learnAssessmentOpportunities
      const cold = (await ctx.db.get(id))!
      await ctx.db.patch(id, { phase: 'cancelled', reasonCode: 'evidence_unavailable', operationalEligibility: 'blocked', revision: cold.revision + 1 })
      await appendLearnMeasurementFact(ctx, OWNER, { epoch: 'fixture-epoch', learningVoidId: sample.learningVoidId, occurredAt: REPORT_NOW,
        fact: { kind: 'opportunity', assessmentOpportunityId: id, recordRevision: cold.revision + 1, status: 'cancelled',
          dueAt: null, closeAt: cold.closeAt, clock: null, originalSlot: true, reasonCode: 'evidence_unavailable' } })
      return (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q =>
        q.eq('userId', OWNER).eq('fact.assignmentId', sample.rows.learnMeasurementAssignments)).first())!._id
    })
    const reportRunId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
    const { rows } = await f.t.query(internal.learnV2MeasurementReports.readInventoryRecord, { reportRunId, ownerIndex: 0, factId })
    expect(rows).toMatchObject([{ snapshot: { kind: 'episode', coldClosureReason: 'evidence_unavailable',
        reasonCodes: ['evidence_unavailable'], disposition: 'evidence_unavailable', cold: null } }])
  })

  test('rejects nine-record pages and conflicting duplicate pages', async () => {
    const f = await fixture(1)
    const runId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
    const { rows: page } = await f.t.query(internal.learnV2MeasurementReports.readInventoryRecord, { reportRunId: runId, ownerIndex: 0, factId: (await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q => q.eq('userId', OWNER).eq('fact.assignmentId', f.sources[0]!.rows.learnMeasurementAssignments)).first()))!._id })
    await expect(f.t.mutation(internal.learnV2MeasurementReports.saveSourcePage, { reportRunId: runId, sequence: 2, rows: Array(9).fill(page[0]) })).rejects.toThrow('source_page_overflow')
    await f.t.mutation(internal.learnV2MeasurementReports.saveSourcePage, { reportRunId: runId, sequence: 2, rows: page })
    const row = page[0]!
    if (row.snapshot.kind !== 'episode') throw new Error('Expected episode')
    await expect(f.t.mutation(internal.learnV2MeasurementReports.saveSourcePage, { reportRunId: runId, sequence: 2,
      rows: [{ ...row, snapshot: { ...row.snapshot, operationalEligibility: 'blocked' } }] })).rejects.toThrow('conflicting_source_page')
  })

  test('saving an ordinary report page reads the scope marker once for all rows in that scope', async () => {
    const f = await fixture(1, 'scored', {}, true)
    const sample = f.sources[0]!
    const { claim } = await f.t.run(ctx => seedOrdinaryReportClaim(ctx, sample))
    const facts = await f.t.run(async ctx => [
      (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q =>
        q.eq('userId', OWNER).eq('fact.assignmentId', sample.rows.learnMeasurementAssignments)).first())!._id,
      (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q =>
        q.eq('userId', OWNER).eq('sequence', claim.claimFactSequence)).unique())!._id,
    ])
    const reportRunId = await f.begin()
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
    const pages = await Promise.all(facts.map(factId => f.t.query(internal.learnV2MeasurementReports.readInventoryRecord, { reportRunId, ownerIndex: 0, factId })))
    const rows = pages.flatMap(page => page.rows)
    expect(rows.map(row => row.snapshot.kind)).toEqual(expect.arrayContaining(['episode', 'first_check_claim_v2']))
    await f.t.run(async ctx => {
      const { ctx: traced, stats } = tracePrivacyReads(ctx)
      const handler = Reflect.get(reportFunctions.saveSourcePage, '_handler')
      expect(await handler(traced, { reportRunId, sequence: 2, rows })).toBeNull()
      expect(stats.byTable['query:learnPilotFolderTombstones']).toBe(1)
    })
    expect(await f.t.run(ctx => ctx.db.get(reportRunId))).toMatchObject({ rowCount: rows.length + 1 })
  })

  test('saving an ordinary episode does not read an unrelated pilot marker', async () => {
    const f = await fixture(1, 'scored', {}, true)
    const sample = f.sources[0]!
    capabilities.responses = true
    capabilities.enrollment = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await f.t.withIdentity({ tokenIdentifier: OWNER }).mutation(api.users.upsertUser, {})
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER, enabled: true })
    await f.t.run(ctx => ctx.db.patch(sample.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
    const factId = (await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q =>
      q.eq('userId', OWNER).eq('fact.assignmentId', sample.rows.learnMeasurementAssignments)).first()))!._id
    const save = async (idempotencyKey: string) => {
      const reportRunId = await f.begin({ idempotencyKey, cutoff: Date.now() })
      await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId })
      const { rows } = await f.t.query(internal.learnV2MeasurementReports.readInventoryRecord, { reportRunId, ownerIndex: 0, factId })
      expect(rows).toMatchObject([{ snapshot: { kind: 'episode', learningVoidId: sample.learningVoidId } }])
      return await f.t.mutation(async ctx => {
        await ctx.runMutation(internal.learnV2MeasurementReports.saveSourcePage, { reportRunId, sequence: 2, rows })
        const cost = await ctx.meta.getTransactionMetrics()
        return { ranges: cost.databaseQueries.used, documents: cost.documentsRead.used, writes: cost.documentsWritten.used }
      })
    }
    const before = await save('report-page-before-pilot-0001')
    expect(before.writes).toBe(2)
    await expect(f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: OWNER, idempotencyKey: 'report-page-pilot' })).resolves.not.toBeNull()
    vi.setSystemTime(REPORT_NOW + 1)
    await f.t.run(ctx => ctx.db.patch(sample.watermarkId, { dueWorkThrough: Date.now() }))
    expect(await save('report-page-after-pilot-0001')).toEqual(before)
  })

  test('a real table-backed history overflow fails incomplete', async () => {
    const f = await fixture()
    await f.t.run(async ctx => {
      const opportunity = (await ctx.db.get(f.sources[0]!.delayedId))!
      for (let index = 0; index < 8; index++) await appendLearnMeasurementFact(ctx, OWNER, { epoch: 'fixture-epoch',
        learningVoidId: opportunity.learningVoidId, occurredAt: REPORT_NOW, fact: { kind: 'opportunity', assessmentOpportunityId: opportunity._id,
          recordRevision: index + 2, status: 'blocked', dueAt: opportunity.dueAt!, closeAt: opportunity.closeAt, clock: f.sources[0]!.clock, originalSlot: true } })
    })
    const runId = await f.begin()
    expect(await f.complete(runId)).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'opportunity_history_overflow' })
  })

  test('missing watermarks, stuck cursors, and cell corruption cannot become complete reports', async () => {
    const f = await fixture()
    await f.t.run(ctx => ctx.db.delete(f.sources[0]!.watermarkId))
    const missing = await f.begin()
    expect(await f.complete(missing)).toEqual(failedReceipt)
    expect(await f.t.run(ctx => ctx.db.get(missing))).toMatchObject({ status: 'failed', reasonCode: 'missing_owner_watermark' })
    const g = await fixture()
    const stuck = await g.begin()
    await g.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: stuck })
    const spy = vi.spyOn(source, 'readLearnReportFactPage').mockResolvedValueOnce({ records: [], isDone: false, bytes: 0 })
    await g.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: stuck })
    expect(await g.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: stuck })).toEqual(failedReceipt)
    expect(await g.t.run(ctx => ctx.db.get(stuck))).toMatchObject({ status: 'failed', reasonCode: 'stuck_source_cursor' })
    spy.mockRestore()
    const h = await fixture()
    const runId = await h.begin()
    await h.complete(runId)
    await h.t.run(async ctx => { const cell = await ctx.db.query('learnMeasurementReportCells').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).first(); await ctx.db.delete(cell!._id) })
    expect(await h.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
  }, 30_000)

  test('default-off report commands do not schedule work or invoke a model', async () => {
    const f = await fixture()
    capabilities.reports = false
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, f.request)).toMatchObject({ status: 'disabled' })
    expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportRuns').take(8))).toEqual([])
    expect(await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).toEqual([])
  })
})

test('the registered scheduled pipeline completes without a model call', async () => {
  const f = await fixture()
  const runId = await f.begin()
  await drainScheduled(f.t)
  expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toMatchObject({ status: 'sealed' })
})

test('population overflow is checked against the configured ceiling before a page is committed', async () => {
  const f = await fixture(1)
  capabilities.maxEpisodes = 0
  const runId = await f.begin()
  expect(await f.complete(runId)).toEqual(failedReceipt)
  expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'source_input_overflow' })
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).take(8))).toHaveLength(1)
})

test('a fresh command at the same cutoff creates a new snapshot after a completed run', async () => {
  const f = await fixture()
  const first = await f.begin()
  await f.complete(first)
  const requested = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, idempotencyKey: f.request.idempotencyKey + '_new' })
  expect(requested).toMatchObject({ status: 'requested' })
  if (requested.status !== 'requested') throw new Error('Expected refresh')
  expect(requested.reportRunId).not.toBe(first)
})

test('a missing source fact is diagnosed from the owner sequence, including across other epochs', async () => {
  const f = await fixture()
  await f.t.run(async ctx => {
    const row = await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q => q.eq('userId', OWNER).eq('sequence', 2)).unique()
    await ctx.db.delete(row!._id)
  })
  const runId = await f.begin()
  expect(await f.complete(runId)).toEqual(failedReceipt)
  expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'missing_source_fact' })
})

test('changing a normalized source row without its manifest cannot seal', async () => {
  const f = await fixture(1)
  const runId = await f.begin()
  await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
  await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })
  await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })
  await f.t.run(async ctx => {
    const row = (await ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId).eq('sequence', 2)).unique())!
    if (row.snapshot.kind !== 'episode') throw new Error('Expected episode')
    await ctx.db.patch(row._id, { snapshot: { ...row.snapshot, assignment: { ...row.snapshot.assignment, historyStatus: 'unknown' } } })
  })
  await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId: runId })
  expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
  expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'source_manifest_mismatch' })
})

test.each(['digest', 'cell_count', 'empty_cells', 'source_count', 'phase', 'synthetic', 'unscanned_synthetic'] as const)('sealing rejects an incomplete %s clause', async clause => {
  const f = await fixture()
  const runId = await f.begin()
  await f.complete(runId)
  const run = (await f.t.run(ctx => ctx.db.get(runId)))!
  const control = reportControl(run)
  const cellCount = control.cellPages.reduce((sum, page) => sum + page.count, 0)
  control.phase = clause === 'phase' ? 'extracting' : 'computing'
  if (clause === 'source_count') control.sourcePages.pop()
  if (clause === 'empty_cells') control.cellPages = []
  if (clause === 'unscanned_synthetic') delete control.syntheticEvidence
  await f.t.run(ctx => ctx.db.patch(runId, { status: 'building', cursor: JSON.stringify(control) }))
  const publicationSummary = clause === 'synthetic'
    ? { ...control.publicationSummary!, syntheticEvidence: !control.publicationSummary!.syntheticEvidence }
    : control.publicationSummary!
  await expect(f.t.mutation(internal.learnV2MeasurementReports.sealReport, { reportRunId: runId,
    publicationSummary, inputDigest: clause === 'digest' ? 'forged' : run.inputDigest!,
    cellCount: clause === 'cell_count' ? cellCount + 1 : clause === 'empty_cells' ? 0 : cellCount })).rejects.toThrow('incomplete_report_manifest')
})

test('a lost live watermark invalidates cached output and internal reads enforce their page bound', async () => {
  const f = await fixture()
  const runId = await f.begin()
  await f.complete(runId)
  await expect(f.t.query(internal.learnV2MeasurementReports.readSourcePage, { reportRunId: runId, after: 0, count: 9 })).rejects.toThrow('invalid_source_page')
  await f.t.run(ctx => ctx.db.delete(f.sources[0]!.watermarkId))
  expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
})

test('report extraction skips retired facts and verifies the gaps in source sequence', async () => {
  const f = await fixture(1, 'scored', {}, true)
  const ordinary = f.sources[0]!
  const userId = ordinary.base.userId
  const owner = f.t.withIdentity({ tokenIdentifier: userId })
  capabilities.responses = true
  capabilities.enrollment = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await owner.mutation(api.users.upsertUser, {})
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  await f.t.run(ctx => ctx.db.patch(ordinary.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
  const learningVoidId = await f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'report-retired-sequence-span' })
  if (!learningVoidId) throw new Error('Expected a provisioned pilot')
  const { start, ordinaryId } = await f.t.run(async ctx => {
    const watermark = (await ctx.db.get(ordinary.watermarkId))!
    const devPage = await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q =>
      q.eq('userId', userId).gt('sequence', Math.max(0, watermark.sequence - 4)).lte('sequence', watermark.sequence)).take(4)
    const { _id: _id, _creationTime, ...opportunity } = (await ctx.db.get(ordinary.rows.learnAssessmentOpportunities))!
    const pilotId = await ctx.db.insert('learnAssessmentOpportunities', { ...opportunity, learningVoidId, pilotScoped: true })
    const fact = { kind: 'opportunity' as const, assessmentOpportunityId: pilotId,
      recordRevision: 100, status: 'eligible' as const, dueAt: null, closeAt: REPORT_END, clock: null, originalSlot: true }
    const appendPilot = (count: number) => appendLearnMeasurementFact(ctx, userId, {
      epoch: 'fixture-epoch', learningVoidId, occurredAt: REPORT_NOW, fact: { ...fact, recordRevision: 100 + count },
    })
    for (let count = 0; count < 12; count++) await appendPilot(count)
    await appendLearnMeasurementFact(ctx, userId, { epoch: 'another-epoch', learningVoidId: opportunity.learningVoidId, occurredAt: REPORT_NOW,
      fact: { ...fact, assessmentOpportunityId: ordinary.rows.learnAssessmentOpportunities } })
    const ordinaryFact = await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q =>
      q.eq('userId', userId).eq('sequence', watermark.sequence + 13)).unique()
    for (let count = 12; count < 22; count++) await appendPilot(count)
    return { start: devPage.at(-1)!.sequence, ordinaryId: ordinaryFact!._id }
  })
  await owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1000)
  expect(await f.t.run(ctx => ctx.db.get(learningVoidId))).toBeNull()
  capabilities.responses = false
  capabilities.enrollment = false
  vi.setSystemTime(Date.now() + 1)
  const runId = await f.begin({ cutoff: Date.now(), idempotencyKey: 'report-after-retired-sequence-span' })
  expect(await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })).toBeNull()
  const read = () => f.t.query(internal.learnV2MeasurementReports.readInventoryPage, { reportRunId: runId, ownerIndex: 0, after: start })
  expect(await read()).toMatchObject({ records: [{ sequence: start + 13, inScope: false }], isDone: true })
  await f.t.run(ctx => ctx.db.delete(ordinaryId))
  await expect(read()).rejects.toThrow('missing_source_fact')
})

test('registered multi-owner report pages stay within the pinned ordinary read budget after pilot retirement', async () => {
  const f = await fixture(5, 'scored', {}, true)
  const first = await f.begin()
  await f.extract(first)
  const read = (reportRunId: Id<'learnMeasurementReportRuns'>, after: number, count: number) => f.t.query(async ctx => {
    const rows = await ctx.runQuery(internal.learnV2MeasurementReports.readSourcePage, { reportRunId, after, count })
    const metrics = await ctx.meta.getTransactionMetrics()
    return { rows, ranges: metrics.databaseQueries.used, documents: metrics.documentsRead.used }
  })
  const pages = [['watermarks', 0, 5, 'owner_watermark'], ['content', 5, 8, 'episode']] as const
  for (const [name, after, count, kind] of pages) {
    const { rows, ...cost } = await read(first, after, count)
    expect(rows.map(row => row.snapshot.kind)).toEqual(Array(5).fill(kind))
    expect({ ...cost, sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex') }).toEqual(devReportPages[name])
  }
  const ordinaryContent = (await read(first, 5, 8)).rows
  capabilities.responses = true
  capabilities.enrollment = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.setSystemTime(REPORT_NOW + 1)
  const pilots: Id<'learningVoids'>[] = []
  for (const source of f.sources) {
    const userId = source.base.userId
    await f.t.withIdentity({ tokenIdentifier: userId }).mutation(api.users.upsertUser, {})
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await f.t.run(ctx => ctx.db.patch(source.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
    const learningVoidId = await f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'report-parity-pilot' })
    if (!learningVoidId) throw new Error('Expected a provisioned pilot')
    pilots.push(learningVoidId)
    await f.t.withIdentity({ tokenIdentifier: userId }).mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
  }
  await expect(read(first, 0, 5)).rejects.toThrow('source_invalidated')
  await f.t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
  expect(await f.t.run(ctx => Promise.all(pilots.map(id => ctx.db.get(id))))).toEqual(Array(5).fill(null))
  const cutoff = Date.now() + 1
  vi.setSystemTime(cutoff)
  capabilities.responses = false
  capabilities.enrollment = false
  await f.t.run(async ctx => { for (const source of f.sources) await ctx.db.patch(source.watermarkId, { dueWorkThrough: cutoff }) })
  const rebuilt = await f.begin({ cutoff, idempotencyKey: 'report-parity-after-five-retirements' })
  await f.extract(rebuilt)
  for (const [name, after, count, kind] of pages) {
    const { rows, ...cost } = await read(rebuilt, after, count)
    expect(rows.map(row => row.snapshot.kind)).toEqual(Array(5).fill(kind))
    expect(cost).toEqual({ ranges: devReportPages[name].ranges, documents: devReportPages[name].documents })
    if (kind === 'owner_watermark') expect(rows.map(row => row.snapshot)).toMatchObject(Array(5).fill({ pilotEvidenceRevision: 1 }))
    else {
      const compare = (row: typeof rows[number]) => {
        if (row.snapshot.kind !== 'episode') throw new Error('Expected an ordinary episode')
        const { learnerKey: _learner, capabilityKey: _capability, ...snapshot } = row.snapshot
        return { ...row, snapshot }
      }
      expect(rows.map(compare)).toEqual(ordinaryContent.map(compare))
    }
  }
})

test('an ordinary source purge after close matches dev while the older report cache is still draining', async () => {
  const f = await fixture(5, 'scored', {}, true)
  const first = await f.begin()
  await f.complete(first)
  const owner = f.sources[0]!
  expect((await f.t.run(ctx => ctx.db.get(owner.delayedId)))!.closeAt).toBeLessThan(Date.now())
  for (let batch = 0; batch < 20; batch++) {
    const { pending } = await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: OWNER, sourceIdentityId: owner.sourceIdentityId })
    if (!pending) break
    if (batch === 19) throw new Error('Source cleanup did not finish')
  }
  expect(await f.t.run(ctx => ctx.db.get(first))).toMatchObject({ status: 'sealed' })
  vi.setSystemTime(REPORT_NOW + 1000)
  await f.t.run(async ctx => { for (const source of f.sources) await ctx.db.patch(source.watermarkId, { dueWorkThrough: REPORT_NOW + 1000 }) })
  const next = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, cutoff: REPORT_NOW + 1000 })
  if (next.status !== 'requested') throw new Error('Expected refresh')
  await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: next.reportRunId })
  const factId = (await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assignmentId', q =>
    q.eq('userId', OWNER).eq('fact.assignmentId', owner.rows.learnMeasurementAssignments)).unique()))!._id
  const inventoryRead = await f.t.query(async ctx => {
    const { rows } = await ctx.runQuery(internal.learnV2MeasurementReports.readInventoryRecord, { reportRunId: next.reportRunId, ownerIndex: 0, factId })
    const metrics = await ctx.meta.getTransactionMetrics()
    return { ranges: metrics.databaseQueries.used, documents: metrics.documentsRead.used,
      evidence: rows.map(({ snapshot }) => snapshot.kind === 'episode' ? [snapshot.cold?.evidenceAvailable ?? null, snapshot.delayed?.evidenceAvailable ?? null] : null) }
  })
  expect(inventoryRead).toEqual(devReportPages.purgeAfterClose)
  expect(await f.complete(next.reportRunId)).toMatchObject({ status: 'sealed' })
  await drainScheduled(f.t)
  expect(await f.t.run(ctx => ctx.db.get(first))).toMatchObject({ status: 'stale' })
  const cell = (await computedCells(f, next.reportRunId)).find(value => value.horizonDays === 7 && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
  expect(cell).toMatchObject({ observedValue: -20, allEligibleValue: null, sourceCoverage: 'complete', counts: { considered: 5,
    validColdScores: 4, validDelayedScores: 4, acceptedSubmissions: 5, dispositions: { valid_scored: 4, evidence_unavailable: 1 } } })
  expect(cell.counts).not.toHaveProperty('scoredEvidenceExcluded')
  const input = await sealedMeasurementReportInput(f.t, next.reportRunId)
  expect(input.rows.find(row => row.kind === 'episode' && row.learningVoidId === owner.learningVoidId))
    .toMatchObject({ cold: { evidenceAvailable: false }, delayed: { evidenceAvailable: false } })
  expect(await f.t.run(ctx => ctx.db.get(owner.outcomes[0]!.executionId!))).toMatchObject({ evidenceStatus: 'evidence_unavailable' })
})

test('another learner’s watermark cannot change the response purge timestamp', async () => {
  capabilities.responses = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const timings: number[] = []
  for (const otherWatermarkPresent of [false, true]) {
    vi.setSystemTime(REPORT_NOW)
    LEARN_REPORT_APPROVALS.splice(0)
    const f = await fixture()
    const owner = f.sources[0]!
    await f.t.run(async ctx => {
      await ctx.db.insert('users', { tokenIdentifier: OWNER, name: 'Learner', learnV2Entitlement: { enabled: true, updatedAt: REPORT_NOW } })
      await ctx.db.patch(owner.scope.contextPins.sessionContentId, { blueprintRevisionId: owner.scope.blueprintRevisionId })
    })
    if (!otherWatermarkPresent) await f.t.run(ctx => ctx.db.delete(f.sources[1]!.watermarkId))
    const runId = await f.begin()
    expect(await f.complete(runId)).toMatchObject({ status: otherWatermarkPresent ? 'sealed' : 'failed' })
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    const target = { assessmentOpportunityId: owner.rows.learnAssessmentOpportunities }
    const state = () => learner.query(api.learnV2Responses.getResponseState, { version: LEARN_V2_PUBLIC_API_VERSION, target })
    for (let batch = 0; batch < 8; batch++) {
      vi.setSystemTime(REPORT_NOW + 1000 + batch)
      await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: OWNER, sourceIdentityId: owner.sourceIdentityId })
      const result = await state()
      if (result.status === 'available' && result.work?.body.bodyAvailability === 'purged') {
        timings.push(result.work.body.purgedAt)
        const authorizationId = await authorizeExport(learner)
        const { page } = await learner.query(api.dataExport.getUserDataPage, { authorizationId, collection: 'learnResponses',
          paginationOpts: { cursor: null, numItems: 8 } })
        expect(page.find(row => row._id === owner.outcomes[0]!.submissionId)).toMatchObject({ bodyPurgedAt: result.work.body.purgedAt })
        break
      }
    }
  }
  expect(timings).toHaveLength(2)
  expect(timings[1]).toBe(timings[0])
})

test('another approved principal still cannot use this viewer grant', async () => {
  const f = await fixture()
  LEARN_REPORT_APPROVALS.push({ ...LEARN_REPORT_APPROVALS[0]!, tokenIdentifier: FOREIGN.tokenIdentifier })
  await expect(f.t.withIdentity(FOREIGN).mutation(api.learnV2MeasurementReports.requestReport, f.request)).rejects.toThrow('Learn access denied')
})

test('changing the approved roster cannot authorize a cached run under a different scope', async () => {
  const f = await fixture()
  const runId = await f.begin()
  await f.complete(runId)
  LEARN_REPORT_APPROVALS[0]!.owners = [FOREIGN.tokenIdentifier]
  await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).rejects.toThrow('Learn access denied')
})

test('raw source byte accounting is enforced even for pages without admissions', async () => {
  const f = await fixture()
  await f.t.run(async ctx => {
    const first = (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_sequence', q => q.eq('userId', OWNER).eq('sequence', 1)).unique())!
    await ctx.db.patch(first._id, { epoch: 'other.epoch' })
  })
  capabilities.maxInputBytes = 1
  const runId = await f.begin()
  await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: runId })
  await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: runId })
  expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })).toEqual(failedReceipt)
  expect(await f.t.run(ctx => ctx.db.get(runId))).toMatchObject({ status: 'failed', reasonCode: 'source_input_overflow' })
})

test('invalidation is immediate for a cached run beyond the first eight cleanup rows', async () => {
  const f = await fixture()
  let last!: Id<'learnMeasurementReportRuns'>
  for (let index = 0; index < 9; index++) {
    const now = REPORT_NOW + index * 1000
    vi.setSystemTime(now)
    await f.t.run(ctx => ctx.db.patch(f.sources[0]!.watermarkId, { dueWorkThrough: now }))
    const next = await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { ...f.request, cutoff: now })
    if (next.status !== 'requested') throw new Error('Expected request')
    last = next.reportRunId
    expect(await f.complete(last)).toMatchObject({ status: 'sealed' })
  }
  await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: OWNER, sourceIdentityId: f.sources[0]!.sourceIdentityId })
  expect((await f.t.run(ctx => ctx.db.get(last)))!.status).toBe('sealed')
  expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: last, cursor: null })).toEqual(failedReceipt)
  await expect(f.t.query(internal.learnV2MeasurementReports.readSourcePage, { reportRunId: last, after: 0 })).rejects.toThrow('source_invalidated')
}, 30_000)

test('an altered aggregate cell with the same page length fails its digest check', async () => {
  const f = await fixture()
  const runId = await f.begin()
  await f.complete(runId)
  await f.t.run(async ctx => {
    const cell = (await ctx.db.query('learnMeasurementReportCells').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).first())!
    await ctx.db.patch(cell._id, { stratum: { ...cell.stratum, entryPoint: 'fixture_corruption' } })
  })
  expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).toEqual(failedReceipt)
}, 30_000)

test('a captured ordinary blocked first slot remains unresolved with its blocking disposition', async () => {
  const f = await fixture()
  await f.t.run(ctx => seedOrdinaryReportClaim(ctx, f.sources[0]!, true))
  const runId = await f.begin()
  await f.complete(runId)
  const cell = (await computedCells(f, runId)).find(value => value.metric === 'false_mastery_next_delayed.v1' && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
  expect(cell).toMatchObject({ populationState: 'known', counts: { maturedClaims: 1, checkedClaims: 0, dispositions: { access_provider_blocked: 1 } }, missingOutcomeBounds: { lower: 0, upper: 1 } })
})

test('an unanswered original slot retains its terminalization disposition', async () => {
  const f = await fixture(5, 'missing')
  await f.t.run(async ctx => {
    const id = f.sources[0]!.delayedId
    await appendLearnMeasurementFact(ctx, OWNER, { epoch: 'fixture-epoch', learningVoidId: f.sources[0]!.learningVoidId, occurredAt: REPORT_NOW,
      fact: { kind: 'opportunity', assessmentOpportunityId: id, recordRevision: 2, status: 'abandoned', dueAt: f.sources[0]!.clock.dueAt,
        closeAt: f.sources[0]!.clock.closeAt, clock: f.sources[0]!.clock, originalSlot: true } })
  })
  const runId = await f.begin()
  await f.complete(runId)
  const cell = (await computedCells(f, runId)).find(value => value.horizonDays === 7 && value.stratum.startingBand === 'all' && value.weighting === 'capability_episode')!
  expect(cell.counts.dispositions.abandoned).toBe(1)
})

async function reportAudits(f: Awaited<ReturnType<typeof fixture>>) {
  return f.t.run(ctx => ctx.db.query('learnMeasurementReportAccessAudits').withIndex('by_userId', q => q.eq('userId', VIEWER.tokenIdentifier)).take(129))
}

describe('report access audits', () => {
  test.each(['manifest', 'page', 'export', 'download'] as const)('records every %s page before releasing its closed result', async action => {
    const f = await fixture(9)
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    await f.t.run(async ctx => { for (const row of await ctx.db.query('learnMeasurementReportAccessAudits').take(129)) await ctx.db.delete(row._id) })
    let cursor: string | null = null
    let calls = 0
    for (let index = 0; index < 100; index++) {
      const reference = { version, reportRunId }
      calls++
      if (action === 'manifest') {
        expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, reference)).toMatchObject({ status: 'sealed' })
        break
      }
      const args: FunctionArgs<typeof api.learnV2MeasurementReports.readReportCells> = { ...reference, cursor }
      if (action === 'page') {
        const page: LearnV2ReportCells = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, args)
        if ('status' in page) throw new Error('Expected audited cells')
        cursor = page.cursor
      } else {
        const result = action === 'export' ? await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, args)
          : await f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, args)
        if (result.status !== 'aggregate_page') throw new Error('Expected audited aggregate page')
        cursor = result.page.cursor
      }
      if (cursor === null) break
      if (index === 99) throw new Error('Audited pagination did not finish')
    }
    const rows = await reportAudits(f)
    expect(rows).toHaveLength(calls)
    if (action !== 'manifest') expect(calls).toBeGreaterThan(1)
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['_creationTime', '_id', 'action', 'createdAt', 'reportRunId', 'status', 'userId'])
      expect(row).toMatchObject({ userId: VIEWER.tokenIdentifier, reportRunId, action, createdAt: REPORT_NOW,
        status: action === 'manifest' ? 'sealed' : action === 'page' ? 'read' : 'aggregate_page' })
      for (const secret of [...Object.values(STORAGE_CANARIES), OWNER, 'cohortVersion', 'inputDigest', 'rosterDigest', 'bootstrapSeed', 'cells']) expect(JSON.stringify(row)).not.toContain(secret)
    }
  })

  test('denied existing and missing references emit only a status and never a foreign reference or actor', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    const references = await f.t.run(async ctx => {
      const { _id: _id, _creationTime: _time, ...fields } = (await ctx.db.get(reportRunId))!
      const foreign = await ctx.db.insert('learnMeasurementReportRuns', { ...fields, userId: FOREIGN.tokenIdentifier })
      const missing = await ctx.db.insert('learnMeasurementReportRuns', fields)
      await ctx.db.delete(missing)
      for (const row of await ctx.db.query('learnMeasurementReportAccessAudits').take(129)) await ctx.db.delete(row._id)
      return [foreign, missing]
    })
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    for (const id of references) {
      const reference = { version, reportRunId: id }
      const calls = [
        () => f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, reference),
        () => f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { ...reference, cursor: null }),
        () => f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { ...reference, cursor: null }),
        () => f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { ...reference, cursor: null }),
        () => f.viewer.query(api.learnV2MeasurementReports.getReport, reference),
        () => f.viewer.query(api.learnV2MeasurementReports.getReportCells, { ...reference, cursor: null }),
        () => f.viewer.query(api.learnV2MeasurementReports.exportAggregateReport, { ...reference, cursor: null }),
      ]
      for (const call of calls) await expect(call()).rejects.toThrow('Learn access denied')
    }
    await expect(f.t.withIdentity(FOREIGN).mutation(api.learnV2MeasurementReports.requestReport, f.request)).rejects.toThrow('Learn access denied')
    await expect(f.t.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId, cursor: null })).rejects.toThrow('Unauthenticated')
    expect(log.mock.calls).toEqual(Array.from({ length: 16 }, () => [{ status: 'denied' }]))
    expect(await reportAudits(f)).toEqual([])
  })

  test('legacy query transports cannot bypass audited access while reports are enabled', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const before = await reportAudits(f)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const expected = { status: 'unavailable', reasonCodes: ['audited_access_required'] }
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReport, { version, reportRunId })).toMatchObject(expected)
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReportCells, { version, reportRunId, cursor: null })).toMatchObject(expected)
    expect(await f.viewer.query(api.learnV2MeasurementReports.exportAggregateReport, { version, reportRunId, cursor: null })).toMatchObject(expected)
    expect(log.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ status: 'denied' }]))
    expect(await reportAudits(f)).toEqual(before)
  })

  test('refusals and operational failures carry structured codes that survive message redaction', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const codeOf = (call: Promise<unknown>) => call.then(() => null, (error: { data?: { code?: string, message?: string } }) => error.data ?? null)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(await codeOf(f.t.mutation(api.learnV2MeasurementReports.discoverReports, { version })))
      .toEqual({ code: 'report_unauthenticated', message: 'Unauthenticated' })
    expect(await codeOf(f.t.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })))
      .toEqual({ code: 'report_unauthenticated', message: 'Unauthenticated' })
    expect(await codeOf(f.t.withIdentity(FOREIGN).mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })))
      .toEqual({ code: 'report_access_denied', message: 'Learn access denied' })
    expect(log.mock.calls.at(-1)).toEqual([{ status: 'denied' }])
    vi.spyOn(reportAccess, 'requireReportRun').mockRejectedValueOnce(new Error('private-handler-canary'))
    const unexpected = await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor: null }))
    expect(unexpected).toEqual({ code: 'report_operational_failure', message: 'Report operation failed' })
    expect(log.mock.calls.at(-1)).toEqual([{ status: 'failed' }])
    expect(JSON.stringify(log.mock.calls)).not.toContain('canary')
    vi.spyOn(reportAudit, 'writeReportAccessAudit').mockRejectedValueOnce(new Error('private-audit-canary'))
    expect(await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId, cursor: null })))
      .toEqual({ code: 'report_operational_failure', message: 'Report audit unavailable' })
    await f.t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId: VIEWER.tokenIdentifier, status: 'active', phase: 'learnV2', startedAt: REPORT_NOW, updatedAt: REPORT_NOW }))
    expect(await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })))
      .toEqual({ code: 'report_account_deletion', message: 'Account deletion is in progress' })
    expect(await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version })))
      .toEqual({ code: 'report_account_deletion', message: 'Account deletion is in progress' })
  })

  test('regression: a cell-page digest exception is an operational failure, not an unavailable report', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const original = responsePrivacy.privacyDigest
    vi.spyOn(responsePrivacy, 'privacyDigest').mockImplementation(async (value: unknown) => {
      if (Array.isArray(value)) throw new Error('private-hash-canary')
      return original(value)
    })
    const outcome = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor: null })
      .then(result => ({ result }), (error: { data?: { code?: string } }) => ({ code: error.data?.code }))
    expect(outcome).toEqual({ code: 'report_operational_failure' })
    vi.restoreAllMocks()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId, cursor: null })).toMatchObject({ isDone: expect.any(Boolean) })
  })

  test('a digest failure during the grant check is an operational failure, not a denial', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const codeOf = (call: Promise<unknown>) => call.then(() => null, (error: { data?: { code?: string } }) => error.data?.code ?? null)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(responsePrivacy, 'privacyDigest').mockRejectedValueOnce(new Error('private-digest-canary'))
    expect(await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId }))).toBe('report_operational_failure')
    expect(log.mock.calls.at(-1)).toEqual([{ status: 'failed' }])
    vi.spyOn(responsePrivacy, 'privacyDigest').mockRejectedValueOnce(new Error('private-digest-canary'))
    expect(await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.discoverReports, { version }))).toBe('report_operational_failure')
    expect(JSON.stringify(log.mock.calls)).not.toContain('canary')
    expect(await codeOf(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId }))).toBeNull()
  })

  test('legacy report queries log operational failures as failed and the audited-access outcome as denied', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const codeOf = (call: Promise<unknown>) => call.then(() => null, (error: { data?: { code?: string } }) => error.data?.code ?? null)
    vi.spyOn(reportAccess, 'requireReportRun').mockRejectedValueOnce(new Error('private-legacy-canary'))
    expect(await codeOf(f.viewer.query(api.learnV2MeasurementReports.getReport, { version, reportRunId }))).toBe('report_operational_failure')
    expect(log.mock.calls).toEqual([[{ status: 'failed' }]])
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReport, { version, reportRunId }))
      .toEqual({ version, status: 'unavailable', reasonCodes: ['audited_access_required'] })
    expect(log.mock.calls).toEqual([[{ status: 'failed' }], [{ status: 'denied' }]])
    expect(await codeOf(f.t.withIdentity(FOREIGN).query(api.learnV2MeasurementReports.getReport, { version, reportRunId }))).toBe('report_access_denied')
    expect(log.mock.calls.at(-1)).toEqual([{ status: 'denied' }])
  })

  test('an unavailable audit store fails closed without returning cells or logging a payload', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const before = await reportAudits(f)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(reportAudit, 'writeReportAccessAudit').mockRejectedValueOnce(new Error('private-audit-error-canary'))
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId, cursor: null })).rejects.toThrow('Report audit unavailable')
    expect(log.mock.calls).toEqual([[{ status: 'failed' }]])
    expect(await reportAudits(f)).toEqual(before)
  })

  test('bounds each actor history and prunes expired audit rows in eight-row batches', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    const other = await f.t.run(async ctx => {
      for (let index = 1; index < reportAudit.REPORT_ACCESS_AUDIT_LIMIT; index++) await ctx.db.insert('learnMeasurementReportAccessAudits', {
        userId: VIEWER.tokenIdentifier, reportRunId, action: 'manifest', status: 'building', createdAt: REPORT_NOW - index,
      })
      return ctx.db.insert('learnMeasurementReportAccessAudits', { userId: FOREIGN.tokenIdentifier, reportRunId: null,
        action: 'request', status: 'requested', createdAt: REPORT_NOW + reportAudit.REPORT_ACCESS_AUDIT_RETENTION_MS + 86_400_000 })
    })
    await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })
    expect(await reportAudits(f)).toHaveLength(reportAudit.REPORT_ACCESS_AUDIT_LIMIT)
    expect((await reportAudits(f)).some(row => row.action === 'manifest' && row.createdAt === REPORT_NOW)).toBe(true)
    await f.t.run(async ctx => { const run = (await ctx.db.get(reportRunId))!; await ctx.scheduler.cancel(run.continuationId!) })
    vi.setSystemTime(REPORT_NOW + reportAudit.REPORT_ACCESS_AUDIT_RETENTION_MS + 1)
    capabilities.reports = false
    await f.t.mutation(internal.learnV2MeasurementReports.purgeExpiredAccessAudits, {})
    expect(await reportAudits(f)).toHaveLength(reportAudit.REPORT_ACCESS_AUDIT_LIMIT - reportAudit.REPORT_ACCESS_AUDIT_BATCH)
    await drainScheduled(f.t)
    expect(await reportAudits(f)).toEqual([])
    expect(await f.t.run(ctx => ctx.db.get(other))).not.toBeNull()
  })

  test('actor account deletion drains audits even with reports off and cannot repopulate them', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.complete(reportRunId)
    const foreign = await f.t.run(ctx => ctx.db.insert('learnMeasurementReportAccessAudits', { userId: FOREIGN.tokenIdentifier, reportRunId: null,
      action: 'request', status: 'requested', createdAt: REPORT_NOW }))
    capabilities.reports = false
    await f.t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, { userId: VIEWER.tokenIdentifier })
    await f.t.run(async ctx => {
      const job = (await ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', VIEWER.tokenIdentifier)).unique())!
      await ctx.db.patch(job._id, { phase: 'learnV2' })
    })
    for (let batch = 0; batch < 5 && (await reportAudits(f)).length; batch++) await f.t.mutation(internal.accountDeletion.runDeletionBatch, { userId: VIEWER.tokenIdentifier })
    expect(await reportAudits(f)).toEqual([])
    expect(await f.t.run(ctx => ctx.db.get(foreign))).not.toBeNull()
    capabilities.reports = true
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId })).rejects.toThrow('deletion')
    expect(log.mock.calls).toEqual([[{ status: 'denied' }]])
    expect(await reportAudits(f)).toEqual([])
  })

  test('capability-off access paths add no audit records or logs', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    await f.t.run(async ctx => { for (const row of await ctx.db.query('learnMeasurementReportAccessAudits').take(129)) await ctx.db.delete(row._id) })
    capabilities.reports = false
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const reference = { version, reportRunId }
    const page = { ...reference, cursor: null }
    const expected = { status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] }
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, f.request)).toMatchObject(expected)
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReport, reference)).toMatchObject(expected)
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReportCells, page)).toMatchObject(expected)
    expect(await f.viewer.query(api.learnV2MeasurementReports.exportAggregateReport, page)).toMatchObject(expected)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, reference)).toMatchObject(expected)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, page)).toMatchObject(expected)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, page)).toMatchObject(expected)
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, page)).toMatchObject(expected)
    await f.t.mutation(internal.learnV2MeasurementReports.purgeExpiredAccessAudits, {})
    expect(await reportAudits(f)).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  test('records requests and scheduled refreshes with the closed payload-free fields', async () => {
    const f = await fixture()
    const reportRunId = await f.begin()
    expect(await f.t.mutation(internal.learnV2MeasurementReports.beginReportSnapshot, f.request)).toMatchObject({ status: 'requested', reportRunId })
    const refreshed = await f.t.mutation(internal.learnV2MeasurementReports.dailyRefresh, f.request)
    expect(refreshed).toMatchObject({ status: 'requested', reportRunId })
    const rows = await reportAudits(f)
    expect(rows).toHaveLength(3)
    expect(rows.map(row => row.action)).toEqual(['request', 'request', 'refresh'])
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['_creationTime', '_id', 'action', 'createdAt', 'reportRunId', 'status', 'userId'])
      expect(row).toMatchObject({ userId: VIEWER.tokenIdentifier, reportRunId, status: 'requested', createdAt: REPORT_NOW })
      for (const secret of [...Object.values(STORAGE_CANARIES), OWNER, 'cohortVersion', 'inputDigest', 'rosterDigest', 'bootstrapSeed', 'cells']) expect(JSON.stringify(row)).not.toContain(secret)
    }
  })
})

describe('server-decided report view', () => {
  const readView = (caller: { mutation: typeof f0.viewer.mutation }, refresh?: Id<'learnMeasurementReportRuns'>) =>
    caller.mutation(api.learnV2MeasurementReports.readReportView, { version, ...(refresh ? { refresh } : {}) })
  let f0: Awaited<ReturnType<typeof fixture>>
  const ready = async (refresh?: Id<'learnMeasurementReportRuns'>) => {
    const view = await readView(f0.viewer, refresh)
    if (view.status !== 'ready') throw new Error(JSON.stringify(view))
    return view
  }
  const clearAudits = () => f0.t.run(async (ctx) => { for (const row of await ctx.db.query('learnMeasurementReportAccessAudits').take(129)) await ctx.db.delete(row._id) })

  test('keeps dev\'s off-state surface: a disabled envelope, uncoded errors, no audit and no log', async () => {
    f0 = await fixture()
    const runId = await f0.begin()
    await f0.complete(runId)
    await clearAudits()
    capabilities.reports = false
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(await readView(f0.viewer)).toEqual({ version, status: 'disabled' })
    expect(await readView(f0.viewer, runId)).toEqual({ version, status: 'disabled' })
    const unauthenticated = await readView(f0.t).then(() => null, (error: Error & { data?: unknown }) => error)
    expect(unauthenticated!.data).toBeUndefined()
    expect(unauthenticated!.message).toContain('Unauthenticated')
    expect(await reportAudits(f0)).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  test('returns no grant without an audit row for a signed-in principal without a viewer grant', async () => {
    f0 = await fixture()
    await f0.complete(await f0.begin())
    await clearAudits()
    expect(await readView(f0.t.withIdentity(FOREIGN))).toEqual({ version, status: 'no_grant', serverTime: REPORT_NOW })
    expect(await reportAudits(f0)).toEqual([])
    const refused = await readView(f0.t).then(() => null, (error: Error & { data?: { code?: string } }) => error)
    expect(refused!.data?.code).toBe('report_unauthenticated')
  })

  test('decides a sealed report in one audited step with its manifest, every cell and the allowed actions', async () => {
    f0 = await fixture(9)
    const runId = await f0.begin()
    const manifest = await f0.complete(runId)
    const cells = await allCells(f0, runId)
    await clearAudits()
    const view = await ready()
    expect(view).toMatchObject({
      view: { kind: 'sealed', fallback: false, latestUnavailable: false, latestUnconfirmed: false },
      report: { manifest, cursor: null }, building: null, outcome: null, announcement: null, exportable: true, poll: false,
      grant: { viewerGrantId: f0.grantId, enrollableFrom: REPORT_START - 1 },
      refresh: { enabled: true, range: { start: REPORT_START, end: REPORT_END }, block: null, opensAt: null },
      run: { reportRunId: runId, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW },
    })
    expect(view.report!.cells).toEqual(cells)
    expect((await reportAudits(f0)).map(({ action, status, reportRunId }) => ({ action, status, reportRunId })))
      .toEqual([{ action: 'manifest', status: 'sealed', reportRunId: runId }, { action: 'page', status: 'read', reportRunId: runId }])
  })

  test('keeps the same-range seal under a build, settles the Refresh it names and announces each step once', async () => {
    f0 = await fixture()
    const first = await f0.begin()
    await f0.complete(first)
    vi.setSystemTime(REPORT_NOW + 60_000)
    const next = await f0.begin({ idempotencyKey: 'report-fixture-command-0002', cutoff: REPORT_NOW + 60_000 })
    expect(await ready()).toMatchObject({
      view: { kind: 'sealed', fallback: true, latestUnconfirmed: false }, report: { manifest: { reportRunId: first } },
      building: { reportRunId: next, cutoff: REPORT_NOW + 60_000 }, outcome: null, announcement: null, exportable: false, poll: true,
      refresh: { enabled: false, block: null },
    })
    expect(await ready(next)).toMatchObject({ outcome: 'open', announcement: 'building', poll: true })
    await f0.complete(next)
    expect(await ready(next)).toMatchObject({
      view: { kind: 'sealed', fallback: false }, report: { manifest: { reportRunId: next } }, building: null,
      outcome: 'sealed', announcement: 'sealed', exportable: true, poll: false, refresh: { enabled: true },
    })
    expect(await ready()).toMatchObject({ outcome: null, announcement: null })
  })

  test('a first build announces itself, and a run that ends settles the Refresh with the unavailable state', async () => {
    f0 = await fixture()
    const runId = await f0.begin()
    expect(await ready(runId)).toMatchObject({
      view: { kind: 'placeholder', placeholder: 'building' }, report: null, outcome: 'open', announcement: 'building_first', poll: true, refresh: { enabled: false },
    })
    await f0.t.mutation(internal.learnV2MeasurementReports.failReport, { reportRunId: runId, reason: 'fixture_failure' })
    expect(await ready(runId)).toMatchObject({
      view: { kind: 'placeholder', placeholder: 'failed' }, building: null, outcome: 'ended', announcement: 'ended', poll: false,
      refresh: { enabled: true, range: { start: REPORT_START, end: REPORT_END } }, exportable: false,
    })
  })

  test('shows a readable earlier seal as the fallback when the latest run was invalidated', async () => {
    f0 = await fixture()
    const first = await f0.begin()
    await f0.complete(first)
    vi.setSystemTime(REPORT_NOW + 60_000)
    const latest = await f0.begin({ idempotencyKey: 'report-fixture-command-0002', cutoff: REPORT_NOW + 60_000 })
    await f0.complete(latest)
    await f0.t.run(ctx => ctx.db.patch(latest, { codeVersion: 'learn-v2.report-code.c6.2.v5' }))
    expect(await ready(latest)).toMatchObject({
      view: { kind: 'sealed', fallback: true, latestUnavailable: true }, report: { manifest: { reportRunId: first } },
      building: null, outcome: 'ended', announcement: 'ended', exportable: true, poll: false, refresh: { enabled: true },
    })
  })

  test('round 42b: a closed building run settles its build and re-enables Refresh where the range allows', async () => {
    f0 = await fixture()
    const first = await f0.begin()
    await f0.complete(first)
    vi.setSystemTime(REPORT_NOW + 60_000)
    const building = await f0.begin({ idempotencyKey: 'report-fixture-command-0002', cutoff: REPORT_NOW + 60_000 })
    expect(await ready(building)).toMatchObject({ building: { reportRunId: building }, outcome: 'open', refresh: { enabled: false } })
    await f0.t.run(ctx => ctx.db.patch(building, { approvalDigest: 'sha256:closed' }))
    await expect(f0.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: building })).rejects.toThrow()
    expect(await ready(building)).toMatchObject({
      view: { kind: 'sealed', fallback: false }, report: { manifest: { reportRunId: first } }, run: { reportRunId: first },
      building: null, outcome: 'ended', announcement: 'ended', poll: false, exportable: true, refresh: { enabled: true, block: null },
    })
  })

  test('a report list that cannot be read completely keeps the seal unconfirmed with Refresh and Export off', async () => {
    f0 = await fixture()
    const runId = await f0.begin()
    await f0.complete(runId)
    await f0.t.run(async (ctx) => {
      for (let index = 0; index < 4; index++) await ctx.db.insert('learnMeasurementReportViewerGrants', { userId: VIEWER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1', createdAt: REPORT_NOW, cohortVersion: 'cohort.other', epoch: 'other-epoch',
        principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1', status: 'active', grantedAt: REPORT_NOW - 1000, expiresAt: REPORT_NOW + index + 1 })
    })
    expect(await ready(runId)).toMatchObject({
      view: { kind: 'sealed', latestUnconfirmed: true }, outcome: 'open', announcement: null, exportable: false,
      refresh: { enabled: false, block: 'list_incomplete' },
    })
  })

  test('a seal whose pages fail verification is a retryable error, never an unavailable report', async () => {
    f0 = await fixture()
    const runId = await f0.begin()
    await f0.complete(runId)
    await f0.t.run(async (ctx) => {
      const cell = (await ctx.db.query('learnMeasurementReportCells').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', runId)).first())!
      await ctx.db.patch(cell._id, { stratum: { ...cell.stratum, entryPoint: 'fixture_corruption' } })
    })
    await clearAudits()
    expect(await ready()).toMatchObject({ view: { kind: 'error' }, report: null, exportable: false, poll: false, refresh: { enabled: false } })
    expect((await reportAudits(f0)).map(row => row.status)).toEqual(['sealed', 'failed'])
  })

  test('a view whose audit cannot be written fails closed with a coded operational failure', async () => {
    f0 = await fixture()
    await f0.complete(await f0.begin())
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(reportAudit, 'writeReportAccessAudit').mockRejectedValueOnce(new Error('private-audit-error-canary'))
    const failure = await readView(f0.viewer).then(() => null, (error: Error & { data?: { code?: string } }) => error)
    expect(failure!.data?.code).toBe('report_operational_failure')
    expect(log.mock.calls).toEqual([[{ status: 'failed' }]])
  })

  test('a Refresh run from another principal is ignored and never read', async () => {
    f0 = await fixture()
    const runId = await f0.begin()
    await f0.complete(runId)
    const foreign = await f0.t.run(async (ctx) => {
      const { _id, _creationTime, ...run } = (await ctx.db.get(runId))!
      return ctx.db.insert('learnMeasurementReportRuns', { ...run, userId: FOREIGN.tokenIdentifier })
    })
    expect(await ready(foreign)).toMatchObject({ report: { manifest: { reportRunId: runId } }, outcome: null, announcement: null })
  })
})

describe('scoped report revocation', () => {
  async function grantOwnerLearnV2(f: Awaited<ReturnType<typeof fixture>>) {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await f.t.run(async (ctx) => {
      const existing = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER)).unique()
      if (!existing) {
        await ctx.db.insert('users', {
          tokenIdentifier: OWNER,
          name: 'Learner 1',
          learnV2Entitlement: { enabled: true, updatedAt: REPORT_NOW },
        })
      } else {
        await ctx.db.patch(existing._id, { learnV2Entitlement: { enabled: true, updatedAt: REPORT_NOW } })
      }
    })
  }

  async function startSealedAndBuildingRuns(f: Awaited<ReturnType<typeof fixture>>) {
    const sealedRunId = await f.begin()
    expect(await f.complete(sealedRunId)).toMatchObject({ status: 'sealed' })
    await drainScheduled(f.t)
    vi.setSystemTime(REPORT_NOW + 1)
    const buildingRunId = await f.begin({
      cutoff: REPORT_NOW + 1,
      idempotencyKey: 'report-fixture-command-in-progress',
    })
    await f.t.mutation(internal.learnV2MeasurementReports.pinReportOwners, { reportRunId: buildingRunId })
    return { sealedRunId, buildingRunId }
  }

  test('deleting unrelated documents, failed uploads, unrelated folders, and unrelated sources preserves seals and in-progress builds', async () => {
    const f = await fixture()
    await grantOwnerLearnV2(f)
    const owner = f.sources[0]!
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    const { sealedRunId, buildingRunId } = await startSealedAndBuildingRuns(f)

    const unrelated = await f.t.run(async (ctx) => {
      const plainDocId = await ctx.db.insert('documents', {
        userId: OWNER,
        folderId: owner.folderId,
        filename: 'unrelated-notes.md',
        fileSize: 128,
        status: 'success',
        sourceRevision: 'sha256:unrelated',
        contentHash: 'unrelated',
      })
      const personalLineageId = await ctx.db.insert('learnArtifactLineages', {
        ...owner.base,
        evidenceStatus: 'available',
        artifact: { kind: 'document', id: plainDocId },
        key: 'whole',
        revision: 'sha256:unrelated',
        payloadDigest: 'a'.repeat(64),
        lineageVersion: 'learn-v2.artifact-lineage.v1',
        manifestDigest: 'b'.repeat(64),
        classification: 'genuine_personal_work',
        authority: 'personal_authorship',
        authorityVersion: 'learn-v2.artifact-preparation.v1',
        derivation: 'original',
        originCount: 0,
        caseCount: 0,
        sourceCount: 1,
      })
      await ctx.db.insert('learnArtifactSourceLinks', {
        ...owner.base,
        evidenceStatus: 'available',
        lineageId: personalLineageId,
        dependency: { kind: 'document', documentId: plainDocId, sourceRevision: 'sha256:unrelated' },
      })

      const failedUserDocId = await ctx.db.insert('documents', {
        userId: OWNER,
        folderId: owner.folderId,
        filename: 'broken-upload.pdf',
        fileSize: 64,
        status: 'failed',
        failureReason: 'Parse failed',
      })
      const failedInternalDocId = await ctx.db.insert('documents', {
        userId: OWNER,
        folderId: owner.folderId,
        filename: 'broken-upload-internal.pdf',
        fileSize: 64,
        status: 'failed',
        failureReason: 'Parse failed',
      })

      const unrelatedFolderId = await ctx.db.insert('folders', {
        userId: OWNER,
        name: 'Unrelated Folder',
        documentCount: 1,
      })
      const unrelatedSubfolderId = await ctx.db.insert('folders', {
        userId: OWNER,
        name: 'Unrelated Subfolder',
        parentId: unrelatedFolderId,
        documentCount: 1,
      })
      await ctx.db.insert('documents', {
        userId: OWNER,
        folderId: unrelatedFolderId,
        filename: 'folder-note.txt',
        fileSize: 32,
        status: 'success',
      })
      await ctx.db.insert('documents', {
        userId: OWNER,
        folderId: unrelatedSubfolderId,
        filename: 'subfolder-note.txt',
        fileSize: 32,
        status: 'success',
      })

      const unrelatedIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER,
        learningVoidId: owner.learningVoidId,
        origin: 'user_url',
        externalKey: 'unrelated-url-source',
        canonicalUrl: 'https://example.com/unrelated',
        publicLocator: 'https://example.com/',
      })
      const unrelatedSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER,
        learningVoidId: owner.learningVoidId,
        sourceIdentityId: unrelatedIdentityId,
        blueprintRevisionId: owner.scope.blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: REPORT_NOW,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER,
        sourceSnapshotId: unrelatedSnapshotId,
        locator: 'https://example.com/',
        excerpt: 'Unused reading excerpt',
        rightsStatus: 'permitted',
      })

      return { plainDocId, failedUserDocId, failedInternalDocId, unrelatedFolderId, unrelatedSnapshotId }
    })

    await learner.mutation(api.documents.deleteDocument, { id: unrelated.plainDocId })
    await learner.mutation(api.documents.deleteDocument, { id: unrelated.failedUserDocId })
    await f.t.mutation(internal.documents.removeFailedDocument, { id: unrelated.failedInternalDocId })
    await learner.mutation(api.folders.deleteFolder, { id: unrelated.unrelatedFolderId })
    await learner.mutation(api.learnV2Sources.markUnavailable, {
      sourceSnapshotId: unrelated.unrelatedSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'unrelated-source-mark-unavailable-01',
      reason: 'source_deleted',
    })

    const watermarkBeforeDrain = await f.t.run(ctx => ctx.db.get(owner.watermarkId))
    expect(watermarkBeforeDrain?.reportRevokedAt).toBeUndefined()

    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealedRunId }))
      .toMatchObject({ status: 'sealed', reportRunId: sealedRunId })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: sealedRunId, cursor: null }))
      .toMatchObject({ status: 'aggregate_page' })

    await drainScheduled(f.t)

    const scheduled = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(scheduled.some(job => job.name === 'learnV2Retention:invalidateReportRows')).toBe(false)
    expect(await f.t.run(ctx => ctx.db.get(sealedRunId))).toMatchObject({ status: 'sealed' })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealedRunId }))
      .toMatchObject({ status: 'sealed', reportRunId: sealedRunId })
    expect(await f.t.run(ctx => ctx.db.get(buildingRunId))).toMatchObject({ status: 'sealed' })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: buildingRunId }))
      .toMatchObject({ status: 'sealed', reportRunId: buildingRunId })
  }, 30_000)

  test.each([
    'backing_document',
    'folder_containing_backing_document',
    'direct_document_evidence_link',
    'source_mark_unavailable',
    'source_excerpt_support',
  ] as const)('deleting measurement-relevant %s revokes earlier seals and fails in-progress builds', async scenario => {
    const f = await fixture()
    await grantOwnerLearnV2(f)
    const owner = f.sources[0]!
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    const { sealedRunId, buildingRunId } = await startSealedAndBuildingRuns(f)

    if (scenario === 'backing_document') {
      await learner.mutation(api.documents.deleteDocument, { id: owner.documentId })
    } else if (scenario === 'folder_containing_backing_document') {
      const otherFolderId = await f.t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId: OWNER, name: 'External Source Folder', documentCount: 1 })
        await ctx.db.patch(owner.documentId, { folderId })
        return folderId
      })
      await learner.mutation(api.folders.deleteFolder, { id: otherFolderId })
    } else if (scenario === 'direct_document_evidence_link') {
      const linkedDocId = await f.t.run(async (ctx) => {
        const docId = await ctx.db.insert('documents', {
          userId: OWNER,
          folderId: owner.folderId,
          filename: 'direct-evidence.md',
          fileSize: 64,
          status: 'success',
          sourceRevision: 'sha256:direct',
          contentHash: 'direct',
        })
        await ctx.db.insert('learnResponseEvidenceLinks', {
          ...owner.base,
          learningVoidId: owner.learningVoidId,
          aggregate: { learningVoidId: owner.learningVoidId },
          submissionId: owner.outcomes[0]!.submissionId,
          evidenceStatus: 'available',
          dependency: { kind: 'document', documentId: docId, sourceRevision: 'sha256:direct' },
        })
        return docId
      })
      await learner.mutation(api.documents.deleteDocument, { id: linkedDocId })
    } else if (scenario === 'source_mark_unavailable') {
      await f.t.run(ctx => ctx.db.patch(owner.sourceSnapshotId, { blueprintRevisionId: owner.scope.blueprintRevisionId }))
      await learner.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId: owner.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'relevant-source-mark-unavailable-01',
        reason: 'source_deleted',
      })
    } else {
      const excerptIdentityId = await f.t.run(async (ctx) => {
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER,
          learningVoidId: owner.learningVoidId,
          origin: 'user_url',
          externalKey: 'excerpt-only-support',
          canonicalUrl: 'https://example.com/excerpt-support',
          publicLocator: 'https://example.com/',
        })
        const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER,
          learningVoidId: owner.learningVoidId,
          sourceIdentityId: identityId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          createdAt: REPORT_NOW,
        })
        const excerptId = await ctx.db.insert('learnSourceExcerpts', {
          userId: OWNER,
          sourceSnapshotId: snapshotId,
          locator: 'https://example.com/',
          excerpt: 'Supported claim text',
          rightsStatus: 'permitted',
        })
        const existingSupport = (await ctx.db.get(owner.rows.learnMeasurementSupports))!
        const { _id, _creationTime, ...supportFields } = existingSupport
        await ctx.db.insert('learnMeasurementSupports', {
          ...supportFields,
          sourceSnapshotId: owner.sourceSnapshotId,
          sourceExcerptId: excerptId,
        })
        return identityId
      })
      await f.t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: OWNER, sourceIdentityId: excerptIdentityId })
    }

    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealedRunId }))
      .toEqual(failedReceipt)
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: buildingRunId })
    expect(await f.t.run(ctx => ctx.db.get(buildingRunId))).toMatchObject({ status: 'failed', reasonCode: 'source_invalidated' })
    await drainScheduled(f.t)
    expect(await f.t.run(ctx => ctx.db.get(sealedRunId))).toMatchObject({ status: 'stale', reasonCode: 'source_invalidated' })
  }, 30_000)

  test.each(['account_deletion', 'void_folder_deletion', 'void_foundation_deletion'] as const)('%s still triggers full revocation', async kind => {
    const f = await fixture()
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    const { sealedRunId, buildingRunId } = await startSealedAndBuildingRuns(f)

    if (kind === 'account_deletion') {
      await learner.mutation(internal.accountDeletion.deleteCurrentUser, {})
    } else {
      const emptyVoidFolderId = await f.t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId: OWNER, name: 'Empty Void Folder', documentCount: 0 })
        await ctx.db.insert('learningVoids', {
          userId: OWNER,
          folderId,
          title: 'Separate Void without measurement rows',
          status: 'draft',
          revision: 1,
          createdAt: REPORT_NOW,
          updatedAt: REPORT_NOW,
        })
        return folderId
      })
      if (kind === 'void_folder_deletion') {
        await learner.mutation(api.folders.deleteFolder, { id: emptyVoidFolderId })
      } else {
        await f.t.mutation(internal.learnV2Retention.deleteFolderFoundation, { userId: OWNER, folderId: emptyVoidFolderId })
      }
    }

    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealedRunId }))
      .toEqual(failedReceipt)
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: buildingRunId })
    expect(await f.t.run(ctx => ctx.db.get(buildingRunId))).toMatchObject({ status: 'failed', reasonCode: 'source_invalidated' })
  }, 30_000)

  test.each([
    'document_identities_overflow',
    'source_snapshots_overflow',
    'snapshot_excerpts_overflow',
    'artifact_links_overflow',
    'folder_docs_overflow',
  ] as const)('fails closed and revokes when bounded relevance probe hits %s', async overflowCase => {
    const f = await fixture()
    await grantOwnerLearnV2(f)
    const owner = f.sources[0]!
    const learner = f.t.withIdentity({ tokenIdentifier: OWNER })
    const { sealedRunId, buildingRunId } = await startSealedAndBuildingRuns(f)

    if (overflowCase === 'document_identities_overflow') {
      const docId = await f.t.run(async (ctx) => {
        const id = await ctx.db.insert('documents', { userId: OWNER, folderId: owner.folderId, filename: 'many-identities.md', fileSize: 16, status: 'success' })
        for (let index = 0; index < 9; index++) {
          await ctx.db.insert('learnSourceIdentities', {
            userId: OWNER,
            learningVoidId: owner.learningVoidId,
            origin: 'folder_document',
            externalKey: `many-id-${index}`,
            folderDocumentId: id,
          })
        }
        return id
      })
      await learner.mutation(api.documents.deleteDocument, { id: docId })
    } else if (overflowCase === 'source_snapshots_overflow') {
      const snapshotId = await f.t.run(async (ctx) => {
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER,
          learningVoidId: owner.learningVoidId,
          origin: 'user_url',
          externalKey: 'many-snapshots-source',
          canonicalUrl: 'https://example.com/many-snapshots',
          publicLocator: 'https://example.com/',
        })
        let lastSnapshotId!: Id<'learnSourceSnapshots'>
        for (let index = 0; index < 9; index++) {
          lastSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
            userId: OWNER,
            learningVoidId: owner.learningVoidId,
            sourceIdentityId: identityId,
            blueprintRevisionId: owner.scope.blueprintRevisionId,
            revision: index + 1,
            recordRevision: 1,
            status: 'user_accepted',
            effectiveStatus: 'user_accepted',
            rightsStatus: 'permitted',
            conflictStatus: 'clear',
            createdAt: REPORT_NOW,
          })
        }
        return lastSnapshotId
      })
      await learner.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId: snapshotId,
        expectedRevision: 1,
        idempotencyKey: 'overflow-snapshots-mark-unavailable-01',
        reason: 'source_deleted',
      })
    } else if (overflowCase === 'snapshot_excerpts_overflow') {
      const snapshotId = await f.t.run(async (ctx) => {
        const identityId = await ctx.db.insert('learnSourceIdentities', {
          userId: OWNER,
          learningVoidId: owner.learningVoidId,
          origin: 'user_url',
          externalKey: 'many-excerpts-source',
          canonicalUrl: 'https://example.com/many-excerpts',
          publicLocator: 'https://example.com/',
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: OWNER,
          learningVoidId: owner.learningVoidId,
          sourceIdentityId: identityId,
          blueprintRevisionId: owner.scope.blueprintRevisionId,
          revision: 1,
          recordRevision: 1,
          status: 'user_accepted',
          effectiveStatus: 'user_accepted',
          rightsStatus: 'permitted',
          conflictStatus: 'clear',
          createdAt: REPORT_NOW,
        })
        for (let index = 0; index < 9; index++) {
          await ctx.db.insert('learnSourceExcerpts', {
            userId: OWNER,
            sourceSnapshotId: snapId,
            locator: 'https://example.com/',
            excerpt: `Excerpt ${index}`,
            rightsStatus: 'permitted',
          })
        }
        return snapId
      })
      await learner.mutation(api.learnV2Sources.markUnavailable, {
        sourceSnapshotId: snapshotId,
        expectedRevision: 1,
        idempotencyKey: 'overflow-excerpts-mark-unavailable-01',
        reason: 'source_deleted',
      })
    } else if (overflowCase === 'artifact_links_overflow') {
      const docId = await f.t.run(async (ctx) => {
        const id = await ctx.db.insert('documents', {
          userId: OWNER,
          folderId: owner.folderId,
          filename: 'many-artifact-links.md',
          fileSize: 16,
          status: 'success',
          sourceRevision: 'sha256:many-links',
          contentHash: 'many-links',
        })
        const lineageId = await ctx.db.insert('learnArtifactLineages', {
          ...owner.base,
          evidenceStatus: 'available',
          artifact: { kind: 'document', id },
          key: 'whole',
          revision: 'sha256:many-links',
          payloadDigest: 'a'.repeat(64),
          lineageVersion: 'learn-v2.artifact-lineage.v1',
          manifestDigest: 'b'.repeat(64),
          classification: 'genuine_personal_work',
          authority: 'personal_authorship',
          authorityVersion: 'learn-v2.artifact-preparation.v1',
          derivation: 'original',
          originCount: 0,
          caseCount: 0,
          sourceCount: 9,
        })
        for (let index = 0; index < 9; index++) {
          await ctx.db.insert('learnArtifactSourceLinks', {
            ...owner.base,
            evidenceStatus: 'available',
            lineageId,
            dependency: { kind: 'document', documentId: id, sourceRevision: 'sha256:many-links' },
          })
        }
        return id
      })
      await learner.mutation(api.documents.deleteDocument, { id: docId })
    } else {
      const folderId = await f.t.run(async (ctx) => {
        const id = await ctx.db.insert('folders', { userId: OWNER, name: 'Large Unrelated Folder', documentCount: 6 })
        for (let index = 0; index < 6; index++) {
          await ctx.db.insert('documents', { userId: OWNER, folderId: id, filename: `doc-${index}.md`, fileSize: 16, status: 'success' })
        }
        return id
      })
      await learner.mutation(api.folders.deleteFolder, { id: folderId })
    }

    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: sealedRunId }))
      .toEqual(failedReceipt)
    await f.t.action(internal.learnV2MeasurementReports.buildReportBatch, { reportRunId: buildingRunId })
    expect(await f.t.run(ctx => ctx.db.get(buildingRunId))).toMatchObject({ status: 'failed', reasonCode: 'source_invalidated' })
  }, 30_000)

  test('binds measurement report cell continuations to viewer, report run, and page shape across all endpoints and restarts cleanly', async () => {
    const f = await fixture(5)
    const run1 = await f.begin({ idempotencyKey: 'report-cursor-run-0001', cutoff: REPORT_NOW - 10_000 })
    expect(await f.complete(run1)).toMatchObject({ status: 'sealed', reportRunId: run1, syntheticEvidence: true })
    const run2 = await f.begin({ idempotencyKey: 'report-cursor-run-0002', cutoff: REPORT_NOW })
    expect(await f.complete(run2)).toMatchObject({ status: 'sealed', reportRunId: run2, syntheticEvidence: true })
    // Also create a building run whose fallback would be run2 when cursor is null.
    const buildingRun = await f.begin({ idempotencyKey: 'report-cursor-run-0003', cutoff: REPORT_NOW })
    expect(buildingRun).not.toBe(run2)

    // Provision a second authorized viewer with their own valid grant and sealed report run.
    LEARN_REPORT_APPROVALS.push({
      tokenIdentifier: FOREIGN.tokenIdentifier, principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1',
      cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', protocolVersion: 'protocol.fixture', baselineSha: 'a'.repeat(40),
      frozenAt: REPORT_START - 1, owners: f.sources.map(value => value.base.userId), replacementPolicy: { kind: 'secondary_only' },
    })
    const foreignGrantId = await f.t.run(ctx => ctx.db.insert('learnMeasurementReportViewerGrants', {
      userId: FOREIGN.tokenIdentifier, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: REPORT_NOW,
      cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1',
      status: 'active', grantedAt: REPORT_NOW - 1000, expiresAt: REPORT_NOW + 10 * 86_400_000,
    }))
    const foreignViewer = f.t.withIdentity(FOREIGN)
    const foreignRequest = await foreignViewer.mutation(api.learnV2MeasurementReports.requestReport, {
      version: queryVersion, viewerGrantId: foreignGrantId, idempotencyKey: 'foreign-report-cursor-0001',
      enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW,
    })
    if (foreignRequest.status !== 'requested') throw new Error(JSON.stringify(foreignRequest))
    const foreignRun = foreignRequest.reportRunId
    await f.extract(foreignRun)
    await f.t.action(internal.learnV2MeasurementReports.finalizeReport, { reportRunId: foreignRun })
    expect(await foreignViewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: foreignRun }))
      .toMatchObject({ status: 'sealed', reportRunId: foreignRun })

    const cellsPage1 = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: null })
    if ('status' in cellsPage1) throw new Error(JSON.stringify(cellsPage1))
    expect(cellsPage1.isDone).toBe(false)
    expect(cellsPage1.cursor).toMatch(/^learn-v2-report-cells-v1:/)
    expect(cellsPage1.cursor).not.toBe('8')
    expect(cellsPage1.cursor).not.toContain(VIEWER.tokenIdentifier)
    expect(cellsPage1.cursor).not.toContain(String(run1))

    const exportPage1 = await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: run1, cursor: null })
    if (exportPage1.status !== 'aggregate_page') throw new Error(JSON.stringify(exportPage1))
    expect(exportPage1.manifest.syntheticEvidence).toBe(true)
    expect(exportPage1.page.cursor).toMatch(/^learn-v2-report-cells-v1:/)
    expect(exportPage1.page.cursor).not.toBe(cellsPage1.cursor)

    const downloadPage1 = await f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId: run1, cursor: null })
    if (downloadPage1.status !== 'aggregate_page') throw new Error(JSON.stringify(downloadPage1))
    expect(downloadPage1.manifest.syntheticEvidence).toBe(true)
    expect(downloadPage1.page.cursor).toMatch(/^learn-v2-report-cells-v1:/)
    expect(downloadPage1.page.cursor).not.toBe(cellsPage1.cursor)
    expect(downloadPage1.page.cursor).not.toBe(exportPage1.page.cursor)

    const expectRestart = async (call: Promise<unknown>) => {
      await expect(call).rejects.toSatisfy((error: unknown) =>
        error instanceof ConvexError
        && typeof error.data === 'object' && error.data !== null
        && 'code' in error.data && error.data.code === 'report_cursor_restart')
    }

    // Raw numeric offsets are rejected across all three endpoints.
    for (const badOffset of ['0', '8', 'cells:8']) {
      await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: badOffset }))
      await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: run1, cursor: badOffset }))
      await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId: run1, cursor: badOffset }))
    }

    // Foreign viewer cannot replay viewer's cursor on viewer's run (access denied) or on foreign viewer's own sealed run (cursor restart).
    await expect(foreignViewer.mutation(api.learnV2MeasurementReports.readReportCells, {
      version, reportRunId: run1, cursor: cellsPage1.cursor,
    })).rejects.toThrow('Learn access denied')
    await expectRestart(foreignViewer.mutation(api.learnV2MeasurementReports.readReportCells, {
      version, reportRunId: foreignRun, cursor: cellsPage1.cursor,
    }))
    await expectRestart(foreignViewer.mutation(api.learnV2MeasurementReports.exportReportPage, {
      version, reportRunId: foreignRun, cursor: exportPage1.page.cursor,
    }))
    await expectRestart(foreignViewer.mutation(api.learnV2MeasurementReports.downloadReportPage, {
      version, reportRunId: foreignRun, cursor: downloadPage1.page.cursor,
    }))

    // Report-run change rejects run1's cursor on run2, and buildingRun never accepts run2's cursor via fallback.
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run2, cursor: cellsPage1.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: run2, cursor: exportPage1.page.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId: run2, cursor: downloadPage1.page.cursor }))
    const run2Page1 = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run2, cursor: null })
    if ('status' in run2Page1) throw new Error(JSON.stringify(run2Page1))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, {
      version, reportRunId: buildingRun, cursor: run2Page1.cursor,
    })).toEqual({ version, status: 'building', reasonCodes: ['report_building'] })

    // Page-shape changes reject cross-endpoint cursor replay across readReportCells / exportReportPage / downloadReportPage.
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: run1, cursor: cellsPage1.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId: run1, cursor: cellsPage1.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: exportPage1.page.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId: run1, cursor: exportPage1.page.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: downloadPage1.page.cursor }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: run1, cursor: downloadPage1.page.cursor }))

    // Modified cursor is rejected.
    const tampered = `${cellsPage1.cursor!.slice(0, -1)}${cellsPage1.cursor!.endsWith('A') ? 'B' : 'A'}`
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: tampered }))

    // Stale continuations: secret rotation and TTL expiration both reject with report_cursor_restart.
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'rotated-report-cursor-secret')
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: cellsPage1.cursor }))
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-report-cursor-secret')
    vi.setSystemTime(REPORT_NOW + 3_600_001)
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: cellsPage1.cursor }))
    vi.setSystemTime(REPORT_NOW + 1_000)

    // Page-shape manifest tampering on the run rejects an earlier cursor bound to the old page layout.
    const originalRun = (await f.t.run(ctx => ctx.db.get(run1)))!
    const control = reportControl(originalRun)
    const altered = { ...control, cellPages: control.cellPages.map((page, index) => index === 1 ? { ...page, digest: 'sha256:altered-page-digest' } : page) }
    await f.t.run(ctx => ctx.db.patch(run1, { cursor: JSON.stringify(altered) }))
    await expectRestart(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: cellsPage1.cursor }))
    await f.t.run(ctx => ctx.db.patch(run1, { cursor: originalRun.cursor }))

    // Compatibility queries still enforce owner/grant authorization and audited_access_required while reports are enabled,
    // and return disabled while reports are off.
    await expect(foreignViewer.query(api.learnV2MeasurementReports.getReportCells, {
      version, reportRunId: run1, cursor: cellsPage1.cursor,
    })).rejects.toThrow('Learn access denied')
    expect(await f.viewer.query(api.learnV2MeasurementReports.getReportCells, {
      version, reportRunId: run1, cursor: tampered,
    })).toEqual({ version, status: 'unavailable', reasonCodes: ['audited_access_required'] })
    expect(await f.viewer.query(api.learnV2MeasurementReports.exportAggregateReport, {
      version, reportRunId: run1, cursor: tampered,
    })).toEqual({ version, status: 'unavailable', reasonCodes: ['audited_access_required'] })

    // Missing signing secret fails closed with operational failure.
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', '')
    vi.stubEnv('BETTER_AUTH_SECRET', '')
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, {
      version, reportRunId: run1, cursor: cellsPage1.cursor,
    })).rejects.toSatisfy((error: unknown) =>
      error instanceof ConvexError
      && typeof error.data === 'object' && error.data !== null
      && 'code' in error.data && error.data.code === 'report_operational_failure')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-report-cursor-secret')

    // Valid continuation advances cleanly on each endpoint, and restarting from cursor null reads all pages.
    const cellsPage2 = await f.viewer.mutation(api.learnV2MeasurementReports.readReportCells, { version, reportRunId: run1, cursor: cellsPage1.cursor })
    expect(cellsPage2).toMatchObject({ reportRunId: run1, cells: expect.any(Array) })
    const exportPage2 = await f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: run1, cursor: exportPage1.page.cursor })
    expect(exportPage2).toMatchObject({ status: 'aggregate_page', manifest: { reportRunId: run1, syntheticEvidence: true } })
    const downloadPage2 = await f.viewer.mutation(api.learnV2MeasurementReports.downloadReportPage, { version, reportRunId: run1, cursor: downloadPage1.page.cursor })
    expect(downloadPage2).toMatchObject({ status: 'aggregate_page', manifest: { reportRunId: run1, syntheticEvidence: true } })
    const viewResult = await f.viewer.mutation(api.learnV2MeasurementReports.readReportView, { version })
    expect(viewResult).toMatchObject({ status: 'ready', report: { manifest: { reportRunId: run2, syntheticEvidence: true }, cursor: null } })
    const restartedCells = await allCells(f, run1)
    expect(restartedCells.length).toBeGreaterThan(8)
  }, 60_000)
})
