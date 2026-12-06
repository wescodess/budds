import { hasStoredPilotScope, outsidePilotSpace, pilotMarkerForOwner, pilotWriteContext } from './lib/learnV2PilotBoundary'
import { ConvexError, getDocumentSize, v, type Infer } from 'convex/values'
import { z } from 'zod'
import type { Doc, Id } from './_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from './_generated/server'
import { internalAction } from './_generated/server'
import { pilotMutation as mutation, pilotQuery as query, pilotInternalMutation as internalMutation, pilotInternalQuery as internalQuery } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import {
  aggregateExportValidator, parsePublicLearnRequest, reportCellsValidator, reportPageArgs, reportPageSchema,
  REPORT_FAILURE_REASON, reportDiscoveryArgs, reportDiscoveryValidator, reportManifestArgs, reportManifestSchema,
  reportPopulationAdmissionValidator, reportReferenceArgs, reportReferenceSchema, reportValidator,
  requestReportArgs, requestReportSchema, requestReportValidator, reportViewArgs, reportViewSchema, reportViewValidator,
  type LearnV2AggregateExport, type LearnV2ReportView, type LearnV2Report, type LearnV2ReportCells, type LearnV2ReportDiscovery, type LearnV2ReportOperationalReason, type LearnV2ReportRequest,
} from './lib/learnV2PublicContract'
import {
  LEARN_V2_MEASUREMENT_REPORT_VERSION as version, LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION as sourceVersion,
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION as queryVersion, LEARN_REPORT_POPULATIONS, deriveLearnReportLearnerKey,
  buildPublishedLearningMeasurementReport, fingerprintLearnReportInput, reconcileLearnReportSourceRows,
  learnReportInputSnapshotSchema, learnPublishedReportMetricSchema, validateLearnPublishedMeasurementReportCells, publishLearnReportProvenance, type LearnReportInputSnapshot,
  type LearnPublishedReportMetric,
} from '../shared/learn-v2-measurement-report'
import { learnSerializedBytes } from '../shared/learn-v2-responses'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_LIMITS as limits, LEARN_MEASUREMENT_STORAGE_VERSION as storageVersion } from '../shared/learn-v2-measurement-storage-manifest'
import {
  activeReportGrantsForScope, approvedReportGrant, approvedReportRunControl, approvalDigest, reportControl, reportControlSchema,
  requireReportGrant, requireReportRun, reportRevocationReason, reportRunMatchesApproval, reportSourceWasRevoked,
  REPORT_ADAPTER_VERSION, REPORT_BUILD_VERSION, REPORT_CODE_VERSION, REPORT_MAX_OWNERS, type LearnReportApproval, type ReportControl,
} from './lib/learnV2MeasurementReportAccess'
import { requireOwnedReport, requireOwnedReportGrant } from './lib/learnV2PublicAccess'
import { normalizeLearnReportSnapshotEvidence, readLearnReportFactPage, readLearnReportInventory, readLearnReportInventorySynthetic, validateLearnReportEvidenceBatch } from './lib/learnV2MeasurementReportSource'
import { learnReportInputSnapshotValidator, learnReportMetricValidator } from './lib/learnV2MeasurementReportContract'
import { reportRunFields } from './lib/learnV2MeasurementStorage'
import { readLearnMeasurementWatermarkSnapshot } from './lib/learnV2MeasurementFacts'
import { getFrozenLearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { extendLearnDueWorkCoverage } from './lib/learnV2MeasurementDueWork'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { requireAuth } from './lib/auth'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { decideReportView } from './lib/learnV2MeasurementReportView'

import { openOwnerCursor, sealOwnerCursor } from './lib/ownerCursor'
import {
  deniedReportAccess, failedReportAccess, reportAccessError, reportOperationalFailure, writeReportAccessAudit,
  REPORT_ACCESS_AUDIT_BATCH, REPORT_ACCESS_AUDIT_RETENTION_MS, REPORT_CURSOR_RESTART_MESSAGE,
  type ReportAccessAction, type ReportErrorData,
} from './lib/learnV2MeasurementReportAudit'

const unavailable = (status: 'disabled' | 'unavailable' | 'building', reason: LearnV2ReportOperationalReason) => ({ version, status, reasonCodes: status === 'disabled' ? [reason, 'protocol_not_frozen' as const] : [reason] })
const failedReceipt: Extract<LearnV2Report, { status: 'failed' }> = { version, status: 'failed', reasonCodes: [REPORT_FAILURE_REASON] }
const NO_ELIGIBLE_POPULATION = 'no_eligible_population'
const NOT_ADMITTED = 'not_admitted'
const runArgs = { reportRunId: v.id('learnMeasurementReportRuns') }
const REPORT_PROGRESS_LEASE_MS = 15 * 60 * 1000
const REPORT_RECOVERY_LEASE_LIMIT = 2
const REPORT_SEALED_LOOKUP_LIMIT = 8
const sourceRow = v.object({ userId: v.string(), sourceWatermark: v.number(), snapshot: learnReportInputSnapshotValidator })
const inventoryRecord = v.object({ rows: v.array(sourceRow), pilotScoped: v.optional(v.literal(true)) })
const runValidator = v.object({ ...reportRunFields, _id: v.id('learnMeasurementReportRuns'), _creationTime: v.number() })
const controlJson = (value: ReportControl) => {
  const parsed = reportControlSchema.parse(value)
  learnSerializedBytes(parsed, 768 * 1024)
  return JSON.stringify(parsed)
}
function runQueryValue(run: Doc<'learnMeasurementReportRuns'>) {
  return { version: queryVersion, cohortVersion: run.cohortVersion, epoch: run.epoch, protocolVersion: run.protocolVersion,
    enrollmentStartAt: run.enrollmentStartAt, enrollmentEndAt: run.enrollmentEndAt, cutoff: run.cutoff }
}
function protocolExcludedPopulations(run: Doc<'learnMeasurementReportRuns'>) {
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!protocol || protocol.version !== run.protocolVersion || protocol.baselineSha !== run.baselineSha
    || protocol.cohortVersion !== run.cohortVersion || protocol.epoch !== run.epoch) return []
  return LEARN_REPORT_POPULATIONS.filter(population => !protocol.flows.includes(population === 'canvas' ? 'v2_canvas' : 'v2_today'))
}
function provenance(run: Doc<'learnMeasurementReportRuns'>) {
  const control = reportControl(run)
  return { kind: 'aggregate_snapshot' as const, sourceVersion, queryVersion, adapterVersion: run.adapterVersion, codeVersion: run.codeVersion,
    rosterDigest: run.rosterDigest, inputDigest: run.inputDigest!, cutoff: run.cutoff, extractionStartedAt: run.extractionStartedAt,
    extractionEndedAt: run.extractionEndedAt!, sourceCoverage: run.sourceCoverage, episodeCount: control.episodeCount,
    inputBytes: run.inputBytes, bootstrapSeed: run.bootstrapSeed, bootstrapReplicates: 10000 as const }
}
async function internalRun(ctx: QueryCtx | MutationCtx, id: Id<'learnMeasurementReportRuns'>) {
  const run = await ctx.db.get(id)
  if (!run || await hasAccountDeletionTombstone(ctx, run.userId)) throw new Error('Learn access denied')
  for (const grant of await activeReportGrantsForScope(ctx, run)) {
    try {
      const approval = approvedReportGrant(grant, run.userId)
      if (reportRunMatchesApproval(run, approval, await approvalDigest(approval))) return { run, approval }
    } catch { /* Revoked or mismatched grants convey no authority. */ }
  }
  throw new Error('Learn access denied')
}
async function scheduleReportStep(ctx: MutationCtx, reportRunId: Id<'learnMeasurementReportRuns'>, phase: 'pinning' | 'extracting' | 'computing'): Promise<void> {
  const step = phase === 'pinning' ? internal.learnV2MeasurementReports.pinReportOwners
    : phase === 'extracting' ? internal.learnV2MeasurementReports.buildReportBatch : internal.learnV2MeasurementReports.finalizeReport
  const continuationId = await ctx.scheduler.runAfter(0, step, { reportRunId })
  await ctx.db.patch(reportRunId, { continuationId, progressDeadlineAt: Date.now() + REPORT_PROGRESS_LEASE_MS })
}
async function reportBuildFailure(ctx: QueryCtx | MutationCtx, run: Doc<'learnMeasurementReportRuns'>) {
  const continuation = run.continuationId ? await ctx.db.system.get('_scheduled_functions', run.continuationId) : null
  if (!continuation || (continuation.state.kind !== 'pending' && continuation.state.kind !== 'inProgress')) return 'continuation_lost'
  return run.progressDeadlineAt === undefined || run.progressDeadlineAt <= Date.now() ? 'progress_deadline_exceeded' : null
}
async function recoverOtherReportBuilds(ctx: MutationCtx, approval: LearnReportApproval, scopeDigest: string, cutoff: number) {
  const candidates = await ctx.db.query('learnMeasurementReportRuns')
    .withIndex('by_userId_cohort_epoch_approvalDigest_status_progressDeadlineAt', q => q
      .eq('userId', approval.tokenIdentifier).eq('cohortVersion', approval.cohortVersion).eq('epoch', approval.epoch)
      .eq('approvalDigest', scopeDigest).eq('status', 'building')).take(REPORT_RECOVERY_LEASE_LIMIT)
  for (const run of candidates) {
    if (run.cutoff === cutoff) continue
    if (!approvedReportRunControl(run, approval, scopeDigest)) continue
    const reason = await reportBuildFailure(ctx, run)
    if (reason) await recordReportFailure(ctx, run, reason)
  }
}
type ReportAccessResult = LearnV2ReportRequest | LearnV2Report | LearnV2ReportCells | LearnV2AggregateExport
async function auditedAccess<T extends ReportAccessResult>(ctx: MutationCtx, action: ReportAccessAction,
  access: () => Promise<{ userId: string, reportRunId: Id<'learnMeasurementReportRuns'> | null, result: T }>): Promise<T> {
  let completed: { userId: string, reportRunId: Id<'learnMeasurementReportRuns'> | null, result: T }
  try { completed = await access() }
  catch (error) { throw failedReportAccess(error) }
  const { result } = completed
  const reportRunId = 'reportRunId' in result ? result.reportRunId : 'manifest' in result ? result.manifest.reportRunId : completed.reportRunId
  try { await writeReportAccessAudit(ctx, completed.userId, reportRunId, action, 'status' in result ? result.status : 'read') }
  catch { console.info({ status: 'failed' }); throw reportOperationalFailure('Report audit unavailable') }
  return result
}
async function requestWithAudit(ctx: MutationCtx, args: ReturnType<typeof requestReportSchema.parse>, authenticated: boolean, action: 'request' | 'refresh'): Promise<LearnV2ReportRequest> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return begin(ctx, parsePublicLearnRequest(requestReportSchema, args), authenticated)
  return auditedAccess(ctx, action, async () => {
    const request = parsePublicLearnRequest(requestReportSchema, args)
    const result = await begin(ctx, request, authenticated)
    const grant = await ctx.db.get(request.viewerGrantId)
    if (!grant) throw new Error('Learn access denied')
    return { userId: grant.userId, reportRunId: null, result }
  })
}
async function begin(ctx: MutationCtx, request: ReturnType<typeof requestReportSchema.parse>, authenticated: boolean): Promise<LearnV2ReportRequest> {
  let grant: Doc<'learnMeasurementReportViewerGrants'>
  if (authenticated) grant = (await requireReportGrant(ctx, request.viewerGrantId)).grant
  else {
    const stored = await ctx.db.get(request.viewerGrantId)
    if (!stored || await hasAccountDeletionTombstone(ctx, stored.userId)) throw new Error('Learn access denied')
    approvedReportGrant(stored, stored.userId)
    grant = stored
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return unavailable('disabled', 'disabled')
  const approval = approvedReportGrant(grant, grant.userId)
  if (approval.owners.length > REPORT_MAX_OWNERS) return unavailable('unavailable', 'roster_capacity_exceeded')
  if (request.cutoff > Date.now() || approval.frozenAt > request.enrollmentStartAt) return unavailable('unavailable', 'protocol_not_frozen')
  const { idempotencyKey: _key, ...queryRequest } = request
  const requestDigest = await privacyDigest(queryRequest)
  const requestKey = await privacyDigest([grant.userId, request.idempotencyKey])
  const scopeDigest = await approvalDigest(approval)
  const candidates = await ctx.db.query('learnMeasurementReportRuns')
    .withIndex('by_userId_and_epoch_and_cutoff', q => q.eq('userId', grant.userId).eq('epoch', approval.epoch).eq('cutoff', request.cutoff)).take(8)
  if (candidates.length === 8) return unavailable('unavailable', 'refresh_inventory_overflow')
  const matches = candidates.flatMap(run => {
    const control = approvedReportRunControl(run, approval, scopeDigest)
    return control ? [{ run, control }] : []
  })
  if (matches.some(({ control }) => control.requestKeys.includes(requestKey) && control.requestDigest !== requestDigest)) {
    return unavailable('unavailable', 'idempotency_conflict')
  }
  let reusable: typeof matches[number] | undefined
  for (const match of matches) {
    const { run, control } = match
    if (run.status === 'building') {
      const reason = await reportBuildFailure(ctx, run)
      if (reason) { await recordReportFailure(ctx, run, reason); continue }
    }
    if (!reusable && run.codeVersion === REPORT_CODE_VERSION && control.requestDigest === requestDigest
      && (run.status === 'building' || (run.status === 'sealed' && control.requestKeys.includes(requestKey)))) {
      reusable = match
    }
  }
  await recoverOtherReportBuilds(ctx, approval, scopeDigest, request.cutoff)
  if (reusable) {
    const { run, control } = reusable
    if (!control.requestKeys.includes(requestKey)) {
      if (control.requestKeys.length === 64) return unavailable('unavailable', 'refresh_inventory_overflow')
      control.requestKeys.push(requestKey)
      await ctx.db.patch(run._id, { cursor: controlJson(control) })
    }
    return { version, status: 'requested', reportRunId: run._id }
  }
  const now = Date.now()
  const rosterDigest = await privacyDigest([...approval.owners].sort())
  const reportRunId = await ctx.db.insert('learnMeasurementReportRuns', { userId: grant.userId, storageVersion, createdAt: now,
    cohortVersion: approval.cohortVersion, epoch: approval.epoch, protocolVersion: approval.protocolVersion, baselineSha: approval.baselineSha,
    reportVersion: version, queryVersion, adapterVersion: REPORT_ADAPTER_VERSION, codeVersion: REPORT_CODE_VERSION,
    rosterDigest, cutoff: request.cutoff, enrollmentStartAt: request.enrollmentStartAt, enrollmentEndAt: request.enrollmentEndAt,
    status: 'building', approvalDigest: scopeDigest, extractionStartedAt: now, sourceCoverage: 'unknown', rowCount: 0, inputBytes: 0,
    bootstrapSeed: await privacyDigest([requestDigest, now]), bootstrapReplicates: 10000,
    cursor: controlJson({ version: REPORT_BUILD_VERSION, scopeDigest, requestDigest, requestKeys: [requestKey],
      phase: 'pinning', pinnedOwners: 0, sourcePages: [], cellPages: [], episodeCount: 0, claimCount: 0, ownerIndex: 0, afterSequence: 0,
      scannedBytes: 0, emittedBytes: 0, syntheticEvidence: approval.evidenceClass === 'synthetic' }) })
  await scheduleReportStep(ctx, reportRunId, 'pinning')
  return { version, status: 'requested', reportRunId }
}
export const requestReport = mutation({
  args: requestReportArgs, returns: requestReportValidator,
  handler: async (ctx, args): Promise<LearnV2ReportRequest> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) {
      const request = parsePublicLearnRequest(requestReportSchema, args)
      await requireOwnedReportGrant(ctx, request.viewerGrantId)
      return unavailable('disabled', 'disabled')
    }
    return requestWithAudit(ctx, args, true, 'request')
  },
})

const REPORT_DISCOVERY_GRANT_LIMIT = 4
const REPORT_DISCOVERY_RUN_LIMIT = 10
async function latestDiscoverableRun(candidates: AsyncIterable<Doc<'learnMeasurementReportRuns'>>, approval: LearnReportApproval,
  scopeDigest: string, budget: { runReads: number, isComplete: boolean }) {
  if (budget.runReads < REPORT_DISCOVERY_RUN_LIMIT) {
    for await (const run of candidates) {
      budget.runReads++
      if (reportRunMatchesApproval(run, approval, scopeDigest)) return run
      if (budget.runReads === REPORT_DISCOVERY_RUN_LIMIT) break
    }
  }
  if (budget.runReads === REPORT_DISCOVERY_RUN_LIMIT) budget.isComplete = false
  return null
}

export const discoverReports = mutation({
  args: reportDiscoveryArgs, returns: reportDiscoveryValidator,
  handler: async (ctx): Promise<LearnV2ReportDiscovery> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) {
      await requireAuth(ctx)
      return { version, status: 'disabled', grants: [], isComplete: true }
    }
    try { return await discoverGrants(ctx) } catch (error) { throw reportAccessError(error) }
  },
})
const runReference = (run: Doc<'learnMeasurementReportRuns'>) =>
  ({ reportRunId: run._id, enrollmentStartAt: run.enrollmentStartAt, enrollmentEndAt: run.enrollmentEndAt, cutoff: run.cutoff })
async function discoverGrants(ctx: MutationCtx): Promise<LearnV2ReportDiscovery> {
  const userId = await requireAuth(ctx)
  const serverTime = Date.now()
  const { grants, isComplete } = await discoverScopes(ctx, userId)
  return { version, status: 'available', grants: grants.map(({ entry, latestRun }) => ({ ...entry, latestRun: latestRun && runReference(latestRun) })), isComplete, serverTime }
}
async function discoverScopes(ctx: MutationCtx, userId: string) {
  const candidates = await ctx.db.query('learnMeasurementReportViewerGrants')
    .withIndex('by_userId_and_status_and_expiresAt', q => q.eq('userId', userId).eq('status', 'active').gt('expiresAt', Date.now()))
    .order('desc').take(REPORT_DISCOVERY_GRANT_LIMIT + 1)
  const budget = { runReads: 0, isComplete: candidates.length <= REPORT_DISCOVERY_GRANT_LIMIT }
  const grants: { entry: Omit<LearnV2ReportDiscovery['grants'][number], 'latestRun'>, latestRun: Doc<'learnMeasurementReportRuns'> | null,
    approval: LearnReportApproval, scopeDigest: string }[] = []
  for (const grant of candidates.slice(0, REPORT_DISCOVERY_GRANT_LIMIT)) {
    let approval: LearnReportApproval
    try { approval = approvedReportGrant(grant, userId) }
    catch { continue }
    const { cohortVersion, epoch, protocolVersion, frozenAt } = approval
    const scopeDigest = await approvalDigest(approval)
    const latestRun = await latestDiscoverableRun(ctx.db.query('learnMeasurementReportRuns')
      .withIndex('by_userId_and_cohortVersion_and_epoch_and_createdAt', q => q.eq('userId', userId).eq('cohortVersion', cohortVersion).eq('epoch', epoch))
      .order('desc'), approval, scopeDigest, budget)
    grants.push({ entry: { viewerGrantId: grant._id, cohortVersion, epoch, protocolVersion, enrollableFrom: frozenAt, expiresAt: grant.expiresAt },
      latestRun, approval, scopeDigest })
  }
  return { grants, isComplete: budget.isComplete }
}

export const beginReportSnapshot = internalMutation({
  args: requestReportArgs, returns: requestReportValidator,
  handler: async (ctx, args): Promise<LearnV2ReportRequest> => requestWithAudit(ctx, args, false, 'request'),
})

async function requireLiveReportWatermark(ctx: QueryCtx | MutationCtx, run: Doc<'learnMeasurementReportRuns'>, userId: string) {
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique()
  if (!watermark) throw new Error('missing_owner_watermark')
  if (reportSourceWasRevoked(run, watermark)) throw new Error('source_invalidated')
  return watermark
}

async function writeSources(ctx: MutationCtx, run: Doc<'learnMeasurementReportRuns'>, sequence: number, rows: Infer<typeof sourceRow>[]) {
  if (!rows.length || rows.length > 8) throw new Error('source_page_overflow')
  const snapshots = rows.map(row => learnReportInputSnapshotSchema.parse(row.snapshot))
  learnSerializedBytes(snapshots, limits.maxReportPageBytes)
  const digest = await privacyDigest(rows)
  const control = reportControl(run)
  const previous = control.sourcePages.find(page => page.sequence === sequence)
  if (previous) {
    if (previous.count !== rows.length || previous.digest !== digest) throw new Error('conflicting_source_page')
    return
  }
  if (sequence !== run.rowCount + 1 || sequence + rows.length - 1 > 40_000) throw new Error('missing_source_page')
  for (const userId of new Set(rows.map(row => row.userId))) await requireLiveReportWatermark(ctx, run, userId)
  for (const [index, row] of rows.entries()) {
    const snapshot = snapshots[index]!
    const claim = snapshot.kind === 'first_check_claim' || snapshot.kind === 'first_check_claim_v2' ? snapshot : null
    const slotId = claim?.kind === 'first_check_claim' ? claim.firstCheckOpportunityId
      : claim?.firstSlot.kind === 'linked' ? claim.firstSlot.firstCheckOpportunityId : null
    const claimSlot = slotId ? await ctx.db.get(slotId) : null
    if (slotId && (!claimSlot || claimSlot.userId !== row.userId)) throw new Error('source_invalidated')
    let learningVoidId = claimSlot?.learningVoidId
    let pilot = hasStoredPilotScope(claimSlot)
    if (claim && !slotId) {
      const basis = await ctx.db.get(claim.claim.basisAttemptId)
      const blueprint = basis?.blueprintRevisionId ? await ctx.db.get(basis.blueprintRevisionId) : null
      if (!basis || !blueprint || basis.userId !== row.userId || blueprint.userId !== row.userId) throw new Error('source_invalidated')
      learningVoidId = blueprint.learningVoidId
      pilot = hasStoredPilotScope(basis) || hasStoredPilotScope(blueprint)
    }
    const scope = snapshot.kind === 'episode' ? snapshot.learningVoidId : pilot ? learningVoidId : undefined
    const marker = scope ? await pilotMarkerForOwner(ctx, row.userId, { learningVoidId: scope }) : null
    if (marker?.retirement) throw new Error('source_invalidated')
    const writer = marker && scope ? pilotWriteContext(ctx, { markerId: marker._id, userId: row.userId, learningVoidId: scope }) : ctx
    await writer.db.insert('learnMeasurementReportRows', { userId: row.userId, storageVersion, createdAt: Date.now(),
      reportRunId: run._id, sequence: sequence + index, sourceWatermark: row.sourceWatermark, sourceVersion, rowKind: snapshot.kind, snapshot,
      ...(snapshot.kind === 'episode' ? { learningVoidId: snapshot.learningVoidId, assignmentId: snapshot.assignmentId, horizonDays: snapshot.horizonDays }
        : learningVoidId ? { learningVoidId } : {}),
      facts: { disposition: snapshot.kind === 'episode' ? snapshot.disposition : snapshot.kind, coldScorePercent: snapshot.kind === 'episode' ? snapshot.cold?.scorePercent ?? null : null,
        delayedScorePercent: snapshot.kind === 'episode' ? snapshot.delayed?.scorePercent ?? null : null,
        claimKey: claim?.claim.claimKey ?? null,
        claimSequence: claim?.claim.claimSequence ?? null,
        checkSequence: claim?.kind === 'first_check_claim' ? claim.checkSequence : claim?.firstSlot.kind === 'linked' ? claim.firstSlot.checkSequence : null,
        admitted: snapshot.kind === 'episode' && snapshot.assignment.status === 'admitted', matured: false, valid: false } })
  }
  control.sourcePages.push({ sequence, count: rows.length, digest })
  await ctx.db.patch(run._id, { rowCount: run.rowCount + rows.length, cursor: controlJson(control), progressDeadlineAt: Date.now() + REPORT_PROGRESS_LEASE_MS })
}
async function recordReportFailure(ctx: MutationCtx, run: Doc<'learnMeasurementReportRuns'> | null, reason: string, stale = false) {
  const reasonCode = reason === 'Learn access denied' ? 'report_access_revoked'
    : /^[a-z][a-z0-9_]{0,80}$/.test(reason) ? reason : 'source_incomplete'
  if (run?.status === 'building') await ctx.db.patch(run._id, { status: stale ? 'stale' : 'failed', sourceCoverage: 'unknown', reasonCode })
  return { status: 'failed' as const, reasonCode }
}
export const pinReportOwners = internalMutation({
  args: runArgs, returns: v.union(v.null(), v.object({ status: v.literal('failed'), reasonCode: v.string() })), handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return null
    try {
      const { run, approval } = await internalRun(ctx, args.reportRunId)
      if (run.status !== 'building') return null
      const control = reportControl(run)
      if (control.phase !== 'pinning') return null
      const owners = [...approval.owners].sort()
      const rows = []
      for (const userId of owners.slice(control.pinnedOwners, control.pinnedOwners + 8)) {
        if (await hasAccountDeletionTombstone(ctx, userId)) throw new Error('source_invalidated')
        const watermark = await requireLiveReportWatermark(ctx, run, userId)
        await extendLearnDueWorkCoverage(ctx, watermark, run.cutoff)
        rows.push({ userId, sourceWatermark: watermark.sequence, snapshot: await readLearnMeasurementWatermarkSnapshot(ctx, userId, run._id) })
      }
      await writeSources(ctx, run, run.rowCount + 1, rows)
      const updated = (await ctx.db.get(run._id))!
      const next = reportControl(updated)
      next.pinnedOwners += rows.length
      if (next.pinnedOwners === owners.length) next.phase = 'extracting'
      await ctx.db.patch(run._id, { cursor: controlJson(next) })
      await scheduleReportStep(ctx, run._id, next.phase === 'pinning' ? 'pinning' : 'extracting')
      return null
    } catch (error) {
      return recordReportFailure(ctx, await ctx.db.get(args.reportRunId), error instanceof Error ? error.message : 'source_incomplete')
    }
  },
})
export const readBuildState = internalQuery({
  args: runArgs, returns: runValidator,
  handler: async (ctx, args): Promise<Doc<'learnMeasurementReportRuns'>> => (await internalRun(ctx, args.reportRunId)).run,
})
export const readSourcePage = internalQuery({
  args: { ...runArgs, after: v.number(), count: v.optional(v.number()) }, returns: v.array(sourceRow), handler: async (ctx, args) => {
    const { run } = await internalRun(ctx, args.reportRunId)
    if (!Number.isSafeInteger(args.after) || args.after < 0 || (args.count !== undefined && (!Number.isInteger(args.count) || args.count < 1 || args.count > 8))) throw new Error('invalid_source_page')
    if (run.status === 'stale') throw new Error('source_invalidated')
    const rows = await ctx.db.query('learnMeasurementReportRows')
      .withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id).gt('sequence', args.after)).take(args.count ?? 8)
    learnSerializedBytes(rows.map(row => row.snapshot), limits.maxReportPageBytes)
    if (rows.some(row => row.invalidatedAt !== undefined)) throw new Error('source_invalidated')
    const retiringOwners = new Set<string>()
    for (const userId of new Set(rows.map(row => row.userId))) {
      const watermark = await requireLiveReportWatermark(ctx, run, userId)
      if (watermark.hasRetiringPilot) retiringOwners.add(userId)
    }
    const scoped = rows.filter(row => row.rowKind !== 'owner_watermark' && retiringOwners.has(row.userId))
    if ((await outsidePilotSpace(ctx, 'learnMeasurementReportRows', scoped, true)).length !== scoped.length) throw new Error('source_invalidated')
    return rows.map(row => ({ userId: row.userId, sourceWatermark: row.sourceWatermark, snapshot: row.snapshot }))
  },
})
const ownerPinArgs = { ...runArgs, ownerIndex: v.number() }
async function ownerPin(ctx: QueryCtx, args: { reportRunId: Id<'learnMeasurementReportRuns'>, ownerIndex: number }) {
  const { run, approval } = await internalRun(ctx, args.reportRunId)
  const owner = [...approval.owners].sort()[args.ownerIndex]
  if (!Number.isInteger(args.ownerIndex) || !owner || await hasAccountDeletionTombstone(ctx, owner)) throw new Error('source_invalidated')
  const pin = await ctx.db.query('learnMeasurementReportRows')
    .withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id).eq('sequence', args.ownerIndex + 1)).unique()
  if (!pin || pin.userId !== owner || pin.rowKind !== 'owner_watermark' || pin.invalidatedAt !== undefined) throw new Error('missing_owner_watermark')
  await requireLiveReportWatermark(ctx, run, owner)
  return { run, approval, owner, pin }
}
export const readInventoryPage = internalQuery({
  args: { ...ownerPinArgs, after: v.number() },
  returns: v.object({ records: v.array(v.object({ id: v.id('learnMeasurementReportFacts'), sequence: v.number(), inScope: v.boolean() })), isDone: v.boolean(), bytes: v.number() }),
  handler: async (ctx, args) => {
    const { run, owner, pin } = await ownerPin(ctx, args)
    return readLearnReportFactPage(ctx, owner, run.epoch, args.after, pin.sourceWatermark)
  },
})
export const readInventoryRecord = internalQuery({
  args: { ...ownerPinArgs, factId: v.id('learnMeasurementReportFacts') }, returns: inventoryRecord,
  handler: async (ctx, args) => {
    const { run, approval, owner, pin } = await ownerPin(ctx, args)
    const watermark = pin.snapshot.kind === 'owner_watermark' ? pin.snapshot : null
    const coverage = watermark?.historyCoverage === 'complete' && watermark.dueWorkThrough !== null && watermark.dueWorkThrough >= run.cutoff ? 'complete' : 'unknown'
    const { pilot, snapshots } = await readLearnReportInventory(ctx, run, approval, owner, pin.sourceWatermark, coverage, args.factId)
    return { rows: snapshots.map(snapshot => ({ userId: owner, sourceWatermark: pin.sourceWatermark, snapshot })),
      ...(pilot ? { pilotScoped: true as const } : {}) }
  },
})
export const readInventorySynthetic = internalQuery({
  args: { ...ownerPinArgs, factId: v.id('learnMeasurementReportFacts') }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const { run, owner, pin } = await ownerPin(ctx, args)
    return readLearnReportInventorySynthetic(ctx, run, owner, pin.sourceWatermark, args.factId)
  },
})
const responseEvidenceScope = v.object({ ...ownerPinArgs, submissionId: v.id('learnResponses') })
const evidenceLinkId = v.id('learnResponseEvidenceLinks')
const evidenceLinkPage = v.object({ linkIds: v.array(evidenceLinkId), cursor: v.union(v.string(), v.null()) })
export const readEvidenceLinkPage = internalQuery({
  args: { ...responseEvidenceScope.fields, cursor: evidenceLinkPage.fields.cursor }, returns: evidenceLinkPage,
  handler: async (ctx, args) => {
    const { owner } = await ownerPin(ctx, args)
    const page = await ctx.db.query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', owner).eq('submissionId', args.submissionId))
      .paginate({ cursor: args.cursor, numItems: limits.maxSourceDependencies + 1, maximumBytesRead: 2 * 1024 * 1024 })
    return { linkIds: page.page.map(link => link._id), cursor: page.isDone ? null : page.continueCursor }
  },
})
export const validateEvidenceBatch = internalQuery({
  args: { ...responseEvidenceScope.fields, linkIds: v.array(evidenceLinkId) }, returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const { owner } = await ownerPin(ctx, args)
    return validateLearnReportEvidenceBatch(ctx, owner, args.submissionId, args.linkIds)
  },
})
async function readReportEvidenceAvailable(ctx: ActionCtx, args: Infer<typeof responseEvidenceScope>) {
  const linkIds: Id<'learnResponseEvidenceLinks'>[] = []
  let cursor: string | null = null
  do {
    const page: Infer<typeof evidenceLinkPage> = await ctx.runQuery(internal.learnV2MeasurementReports.readEvidenceLinkPage, { ...args, cursor })
    linkIds.push(...page.linkIds)
    if (linkIds.length > limits.maxSourceDependencies) return false
    if (page.cursor !== null && (page.cursor === cursor || !page.linkIds.length)) throw new Error('stuck_response_evidence_cursor')
    cursor = page.cursor
  } while (cursor !== null)
  if (!linkIds.length) return false
  for (let start = 0; start < linkIds.length;) {
    const checked: number | null = await ctx.runQuery(internal.learnV2MeasurementReports.validateEvidenceBatch, { ...args, linkIds: linkIds.slice(start) })
    if (checked === null) return false
    start += checked
  }
  return true
}
export const saveSourcePage = internalMutation({
  args: { ...runArgs, sequence: v.number(), rows: v.array(sourceRow) }, returns: v.null(), handler: async (ctx, args) => {
    const { run, approval } = await internalRun(ctx, args.reportRunId)
    if (run.status !== 'building' || reportControl(run).phase !== 'extracting') return null
    for (const row of args.rows) {
      if (!approval.owners.includes(row.userId) || row.snapshot.kind === 'owner_watermark') throw new Error('invalid_source_owner')
      const index = [...approval.owners].sort().indexOf(row.userId)
      const pin = await ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id).eq('sequence', index + 1)).unique()
      if (!pin || pin.sourceWatermark !== row.sourceWatermark || row.snapshot.learnerKey !== await deriveLearnReportLearnerKey(run._id, row.userId)) throw new Error('invalid_source_owner')
    }
    await writeSources(ctx, run, args.sequence, args.rows)
    return null
  },
})
export const failReport = internalMutation({
  args: { ...runArgs, reason: v.string(), stale: v.optional(v.boolean()) }, returns: v.null(), handler: async (ctx, args) => {
    await recordReportFailure(ctx, await ctx.db.get(args.reportRunId), args.reason, args.stale)
    return null
  },
})
export const commitBuildBatch = internalMutation({
  args: { ...runArgs, ownerIndex: v.number(), after: v.number(), next: v.number(), isDone: v.boolean(), bytes: v.number(), sequence: v.number(),
    rows: v.array(sourceRow), syntheticEvidence: v.optional(v.boolean()) },
  returns: v.null(), handler: async (ctx, args) => {
    const { run, approval } = await internalRun(ctx, args.reportRunId)
    if (run.status !== 'building') return null
    const control = reportControl(run)
    if (control.ownerIndex !== args.ownerIndex || control.afterSequence !== args.after) {
      if (args.rows.length) await writeSources(ctx, run, args.sequence, args.rows)
      return null
    }
    if (control.phase !== 'extracting' || args.rows.length > 8 || (!args.isDone && args.next <= args.after)) throw new Error('stuck_source_cursor')
    if (args.rows.some(row => row.userId !== [...approval.owners].sort()[args.ownerIndex])) throw new Error('invalid_source_owner')
    if (control.syntheticEvidence === undefined) throw new Error('incomplete_report_manifest')
    if (args.syntheticEvidence) control.syntheticEvidence = true
    control.scannedBytes += args.bytes
    control.emittedBytes += args.rows.reduce((sum, row) => sum + learnSerializedBytes(row.snapshot, limits.maxReportPageBytes), 0)
    control.episodeCount += new Set(args.rows.flatMap(row => row.snapshot.kind === 'episode' ? [row.snapshot.assignmentId] : [])).size
    control.claimCount += args.rows.filter(row => row.snapshot.kind === 'first_check_claim' || row.snapshot.kind === 'first_check_claim_v2').length
    if (control.scannedBytes > limits.maxReportInputBytes || control.emittedBytes > limits.maxReportInputBytes
      || control.episodeCount > limits.maxReportEpisodes || control.claimCount > limits.maxReportEpisodes) throw new Error('source_input_overflow')
    if (args.rows.length) await writeSources(ctx, run, args.sequence, args.rows)
    const updated = (await ctx.db.get(run._id))!
    control.sourcePages = reportControl(updated).sourcePages
    if (args.isDone) { control.ownerIndex++; control.afterSequence = 0 }
    else control.afterSequence = args.next
    if (control.ownerIndex === control.pinnedOwners) control.phase = 'computing'
    await ctx.db.patch(run._id, { cursor: controlJson(control), ...(control.phase === 'computing' ? { extractionEndedAt: Date.now() } : {}) })
    await scheduleReportStep(ctx, run._id, control.phase === 'computing' ? 'computing' : 'extracting')
    return null
  },
})
export const buildReportBatch = internalAction({
  args: runArgs, returns: v.null(), handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return null
    try {
      const run: Doc<'learnMeasurementReportRuns'> = await ctx.runQuery(internal.learnV2MeasurementReports.readBuildState, args)
      const control = reportControl(run)
      if (run.status !== 'building' || control.phase !== 'extracting') return null
      const page: { records: { id: Id<'learnMeasurementReportFacts'>, sequence: number, inScope: boolean }[], isDone: boolean, bytes: number } =
        await ctx.runQuery(internal.learnV2MeasurementReports.readInventoryPage, { ...args, ownerIndex: control.ownerIndex, after: control.afterSequence })
      const rows: Infer<typeof sourceRow>[] = []
      let syntheticEvidence = control.syntheticEvidence === true
      for (const record of page.records) {
        if (!record.inScope) continue
        const ownerScope = { ...args, ownerIndex: control.ownerIndex }
        if (!syntheticEvidence) {
          syntheticEvidence = await ctx.runQuery(internal.learnV2MeasurementReports.readInventorySynthetic, {
            ...ownerScope, factId: record.id,
          })
        }
        const inventory: Infer<typeof inventoryRecord> = await ctx.runQuery(internal.learnV2MeasurementReports.readInventoryRecord, {
          ...ownerScope, factId: record.id,
        })
        const evidence = new Map<Id<'learnResponses'>, boolean>()
        for (const row of inventory.rows) {
          const snapshot = await normalizeLearnReportSnapshotEvidence(row.snapshot, async submissionId => {
            const known = evidence.get(submissionId)
            if (known !== undefined) return known
            const available = await readReportEvidenceAvailable(ctx, { ...ownerScope, submissionId })
            evidence.set(submissionId, available)
            return available
          }, inventory.pilotScoped === true)
          rows.push({ ...row, snapshot })
        }
      }
      await ctx.runMutation(internal.learnV2MeasurementReports.commitBuildBatch, { ...args, ownerIndex: control.ownerIndex, after: control.afterSequence,
        next: page.records.at(-1)?.sequence ?? control.afterSequence, isDone: page.isDone, bytes: page.bytes, sequence: run.rowCount + 1, rows, syntheticEvidence })
    } catch (error) {
      await ctx.runMutation(internal.learnV2MeasurementReports.failReport, { ...args, reason: error instanceof Error ? error.message : 'source_incomplete' })
    }
    return null
  },
})

export const prepareComputedReport = internalMutation({
  args: { ...runArgs, inputDigest: v.string(), rosterDigest: v.string(), bootstrapSeed: v.string(), inputBytes: v.number(), episodeCount: v.number(), sourceCoverage: v.union(v.literal('complete'), v.literal('unknown')) },
  returns: v.null(), handler: async (ctx, args) => {
    const { run } = await internalRun(ctx, args.reportRunId)
    if (run.status !== 'building') return null
    if (reportControl(run).phase !== 'computing') throw new Error('invalid_report_phase')
    if (run.inputDigest && run.inputDigest !== args.inputDigest) throw new Error('conflicting_input_digest')
    if (args.inputBytes > limits.maxReportInputBytes || args.episodeCount > limits.maxReportEpisodes) throw new Error('source_input_overflow')
    const control = reportControl(run)
    control.episodeCount = args.episodeCount
    await ctx.db.patch(run._id, { inputDigest: args.inputDigest, rosterDigest: args.rosterDigest, bootstrapSeed: args.bootstrapSeed,
      inputBytes: args.inputBytes, sourceCoverage: args.sourceCoverage, cursor: controlJson(control),
      ...(run.inputDigest === undefined ? { progressDeadlineAt: Date.now() + REPORT_PROGRESS_LEASE_MS } : {}) })
    return null
  },
})
export const saveCellPage = internalMutation({
  args: { ...runArgs, sequence: v.number(), cells: v.array(learnReportMetricValidator) }, returns: v.null(), handler: async (ctx, args) => {
    const { run } = await internalRun(ctx, args.reportRunId)
    if (run.status !== 'building' || reportControl(run).phase !== 'computing') return null
    validateLearnPublishedMeasurementReportCells({ version, reportRunId: run._id, cells: args.cells, cursor: null, isDone: true })
    if (!args.cells.length) throw new Error('empty_cell_page')
    const control = reportControl(run)
    const digest = await privacyDigest(args.cells)
    const previous = control.cellPages.find(page => page.sequence === args.sequence)
    if (previous) {
      if (previous.count !== args.cells.length || previous.digest !== digest) throw new Error('conflicting_cell_page')
      return null
    }
    if (args.sequence !== control.cellPages.reduce((sum, page) => sum + page.count, 0) + 1) throw new Error('missing_cell_page')
    for (const [index, cell] of args.cells.entries()) await ctx.db.insert('learnMeasurementReportCells', { userId: run.userId, storageVersion,
      createdAt: Date.now(), reportRunId: run._id, sequence: args.sequence + index, cellKey: String(args.sequence + index), reportVersion: version, ...cell })
    control.cellPages.push({ sequence: args.sequence, count: args.cells.length, digest })
    await ctx.db.patch(run._id, { cursor: controlJson(control), progressDeadlineAt: Date.now() + REPORT_PROGRESS_LEASE_MS })
    return null
  },
})
const publicationSummaryValidator = v.object({ populationAdmission: reportPopulationAdmissionValidator, syntheticEvidence: v.optional(v.boolean()) })
export const sealReport = internalMutation({
  args: { ...runArgs, cellCount: v.number(), inputDigest: v.string(),
    publicationSummary: publicationSummaryValidator, emptyReason: v.optional(v.union(v.literal(NO_ELIGIBLE_POPULATION), v.literal(NOT_ADMITTED))) },
  returns: v.null(), handler: async (ctx, args) => {
    const { run, approval } = await internalRun(ctx, args.reportRunId)
    if (run.status !== 'building') return null
    const control = reportControl(run)
    const empty = args.emptyReason !== undefined
    const expectedSynthetic = control.syntheticEvidence === undefined
      ? undefined
      : control.syntheticEvidence || approval.evidenceClass === 'synthetic'
    if (control.phase !== 'computing' || run.inputDigest !== args.inputDigest
      || empty !== (args.cellCount === 0)
      || (empty && args.publicationSummary.populationAdmission.some(entry => entry.status === 'published'))
      || (!empty && (expectedSynthetic === undefined || args.publicationSummary.syntheticEvidence !== expectedSynthetic))
      || control.cellPages.reduce((sum, page) => sum + page.count, 0) !== args.cellCount
      || control.sourcePages.reduce((sum, page) => sum + page.count, 0) !== run.rowCount) throw new Error('incomplete_report_manifest')
    const reason = await reportRevocationReason(ctx, run, approval)
    if (reason) { await ctx.db.patch(run._id, { status: 'stale', sourceCoverage: 'unknown', reasonCode: reason }); return null }
    control.phase = 'sealed'
    if (!empty) control.publicationSummary = args.publicationSummary
    await ctx.db.patch(run._id, { status: empty ? 'failed' : 'sealed',
      ...(args.emptyReason ? { reasonCode: args.emptyReason } : {}), cursor: controlJson(control) })
    return null
  },
})
export const finalizeReport = internalAction({
  args: runArgs, returns: v.null(), handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return null
    try {
      let run: Doc<'learnMeasurementReportRuns'> = await ctx.runQuery(internal.learnV2MeasurementReports.readBuildState, args)
      const control = reportControl(run)
      if (run.status !== 'building' || control.phase !== 'computing') return null
      const rows: LearnReportInputSnapshot[] = []
      let count = 0
      let bytes = 0
      for (const manifest of control.sourcePages) {
        if (manifest.sequence !== count + 1) throw new Error('missing_source_page')
        const page: Infer<typeof sourceRow>[] = await ctx.runQuery(internal.learnV2MeasurementReports.readSourcePage, { ...args, after: count, count: manifest.count })
        if (page.length !== manifest.count) throw new Error('source_manifest_mismatch')
        if (await privacyDigest(page) !== manifest.digest) throw new Error('source_manifest_mismatch')
        for (const { snapshot } of page) {
          bytes += learnSerializedBytes(snapshot, limits.maxReportPageBytes)
          if (bytes > limits.maxReportInputBytes) throw new Error('source_input_overflow')
          rows.push(snapshot)
        }
        count += page.length
      }
      if (count !== run.rowCount) throw new Error('missing_source_page')
      const roster = rows.slice(0, control.pinnedOwners).map(row => {
        if (row.kind !== 'owner_watermark') throw new Error('missing_owner_watermark')
        return row.learnerKey
      })
      // Full reconciliation, fingerprinting and bootstrap belong in an action at 10,000 episodes / 64 MiB.
      const reconciliation = reconcileLearnReportSourceRows(roster, rows)
      if (reconciliation.status !== 'complete') throw new Error(reconciliation.reasonCodes[0] ?? 'source_incomplete')
      const fingerprint = await fingerprintLearnReportInput(roster, rows)
      const covered = rows.filter(row => row.kind === 'owner_watermark').every(row => row.historyCoverage === 'complete'
        && row.dueWorkThrough !== null && row.dueWorkThrough >= run.cutoff)
      await ctx.runMutation(internal.learnV2MeasurementReports.prepareComputedReport, { ...args, ...fingerprint, sourceCoverage: covered ? 'complete' : 'unknown' })
      run = await ctx.runQuery(internal.learnV2MeasurementReports.readBuildState, args)
      if (run.status !== 'building') return null
      const syntheticEvidence = reportControl(run).syntheticEvidence
      if (syntheticEvidence === undefined) throw new Error('incomplete_report_manifest')
      const result = await buildPublishedLearningMeasurementReport(
        { reportRunId: run._id, query: runQueryValue(run), provenance: provenance(run), roster, rows },
        { excludedPopulations: protocolExcludedPopulations(run), syntheticEvidence },
      )
      let emptyReason: typeof NOT_ADMITTED | typeof NO_ELIGIBLE_POPULATION | undefined
      if (result.report.status !== 'sealed') {
        const reason = result.report.reasonCodes[0]
        if (result.report.status !== 'unavailable' || (reason !== NOT_ADMITTED && reason !== NO_ELIGIBLE_POPULATION)) {
          throw new Error(reason ?? 'computation_incomplete')
        }
        emptyReason = reason
      }
      if (!result.report.populationAdmission) throw new Error('incomplete_report_manifest')
      const publicationSummary = {
        populationAdmission: result.report.populationAdmission,
        ...(result.report.status === 'sealed' ? { syntheticEvidence } : {}),
      }
      let sequence = 1
      for (const page of result.pages) {
        await ctx.runMutation(internal.learnV2MeasurementReports.saveCellPage, { ...args, sequence, cells: page.cells })
        sequence += page.cells.length
      }
      await ctx.runMutation(internal.learnV2MeasurementReports.sealReport, { ...args, cellCount: sequence - 1, inputDigest: fingerprint.inputDigest,
        publicationSummary, emptyReason })
    } catch (error) {
      await ctx.runMutation(internal.learnV2MeasurementReports.failReport, { ...args, reason: error instanceof Error ? error.message : 'source_incomplete' })
    }
    return null
  },
})

type AuthorizedReportRun = Awaited<ReturnType<typeof requireReportRun>>
type SealedReport = Extract<LearnV2Report, { status: 'sealed' }>
async function sealedManifest(ctx: QueryCtx | MutationCtx, run: Doc<'learnMeasurementReportRuns'>, approval: LearnReportApproval,
  budget: { ranges: number, bytes: number }): Promise<SealedReport | null> {
  if (run.codeVersion !== REPORT_CODE_VERSION || await reportRevocationReason(ctx, run, approval, budget)) return null
  const control = reportControl(run)
  const populationAdmission = control.publicationSummary?.populationAdmission
  const syntheticEvidence = control.publicationSummary?.syntheticEvidence
  try {
    return { version, status: 'sealed', reportRunId: run._id, query: runQueryValue(run), provenance: publishLearnReportProvenance(provenance(run)),
      ...(populationAdmission ? { populationAdmission } : {}),
      ...(syntheticEvidence !== undefined ? { syntheticEvidence } : {}) }
  } catch { return null }
}
async function fallbackSeal(ctx: QueryCtx | MutationCtx, { run, approval, scopeDigest }: AuthorizedReportRun, budget: { ranges: number, bytes: number }) {
  const { userId, cohortVersion, epoch, enrollmentStartAt, enrollmentEndAt, cutoff } = run
  const candidates = ctx.db.query('learnMeasurementReportRuns')
    .withIndex('by_userId_cohort_epoch_approvalDigest_status_range_code_cutoff', q => q.eq('userId', userId).eq('cohortVersion', cohortVersion)
      .eq('epoch', epoch).eq('approvalDigest', scopeDigest).eq('status', 'sealed').eq('enrollmentStartAt', enrollmentStartAt).eq('enrollmentEndAt', enrollmentEndAt)
      .eq('codeVersion', REPORT_CODE_VERSION).lte('cutoff', cutoff)).order('desc')
  let inspected = 0
  for await (const candidate of candidates) {
    budget.bytes += getDocumentSize(candidate)
    if (candidate._id !== run._id && reportRunMatchesApproval(candidate, approval, scopeDigest)) {
      const manifest = await sealedManifest(ctx, candidate, approval, budget)
      if (manifest) return { manifest, run: candidate }
    }
    if (++inspected === REPORT_SEALED_LOOKUP_LIMIT) break
  }
  return null
}
async function resolveManifest(ctx: QueryCtx | MutationCtx, { run, approval, scopeDigest }: AuthorizedReportRun, allowFallback: boolean): Promise<LearnV2Report> {
  if (run.status !== 'sealed' && run.status !== 'building' && !allowFallback) return failedReceipt
  const budget = { ranges: 0, bytes: 0 }
  if (run.status === 'sealed') {
    const manifest = await sealedManifest(ctx, run, approval, budget)
    if (manifest) return manifest
  }
  if (allowFallback) {
    const fallback = await fallbackSeal(ctx, { run, approval, scopeDigest }, budget)
    if (fallback) return fallback.manifest
  }
  if (run.status === 'building' && !await reportBuildFailure(ctx, run)) {
    return unavailable('building', 'report_building')
  }
  return failedReceipt
}
const REPORT_CELL_CURSOR_SCOPE = 'learn-v2-report-cells-v1'
const REPORT_CELL_PAGE_LIMIT = 8
const REPORT_CELL_CURSOR_TTL_MS = 3_600_000
type ReportCellPageShape = 'cells' | 'export' | 'download'
const reportCellCursorPayloadSchema = z.strictObject({
  after: z.number().int().positive(),
  nextSequence: z.number().int().positive(),
  nextCount: z.number().int().min(1).max(REPORT_CELL_PAGE_LIMIT),
  nextDigest: z.string().min(1).max(128),
  totalCells: z.number().int().positive(),
  pageCount: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
})
function restartReportCursor(): never {
  throw new ConvexError<ReportErrorData>({ code: 'report_cursor_restart', message: REPORT_CURSOR_RESTART_MESSAGE })
}
function reportCellCursorBinding(viewerId: string, run: Doc<'learnMeasurementReportRuns'>, shape: ReportCellPageShape, limit: number) {
  return JSON.stringify([viewerId, run._id, shape, limit, run.approvalDigest, run.inputDigest ?? null, run.codeVersion])
}
async function manifestFor(ctx: QueryCtx | MutationCtx, reportRunId: Id<'learnMeasurementReportRuns'>, allowFallback?: boolean): Promise<LearnV2Report> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.reports) { await requireOwnedReport(ctx, reportRunId); return unavailable('disabled', 'disabled') }
  const authorized = await requireReportRun(ctx, reportRunId)
  return resolveManifest(ctx, authorized, allowFallback ?? authorized.run.status === 'building')
}
async function cellsFor(
  ctx: QueryCtx | MutationCtx,
  reportRunId: Id<'learnMeasurementReportRuns'>,
  cursor: string | null,
  shape: ReportCellPageShape,
  resolved?: SealedReport,
): Promise<LearnV2ReportCells> {
  const manifest = resolved ?? await manifestFor(ctx, reportRunId, cursor === null ? undefined : false)
  if (manifest.status !== 'sealed') return manifest
  const { run } = await requireReportRun(ctx, manifest.reportRunId)
  return cellPage(ctx, run, cursor, run.userId, shape)
}
async function cellPage(
  ctx: QueryCtx | MutationCtx,
  run: Doc<'learnMeasurementReportRuns'>,
  cursor: string | null,
  viewerId: string,
  shape: ReportCellPageShape,
): Promise<LearnV2ReportCells> {
  const control = reportControl(run)
  const total = control.cellPages.reduce((sum, page) => sum + page.count, 0)
  const binding = reportCellCursorBinding(viewerId, run, shape, REPORT_CELL_PAGE_LIMIT)
  const now = Date.now()
  let after = 0
  let startedAt = now
  let expectedNext: { sequence: number, count: number, digest: string } | null = null
  if (cursor !== null) {
    const plain = await openOwnerCursor(REPORT_CELL_CURSOR_SCOPE, binding, cursor)
    if (plain === null) restartReportCursor()
    let raw: unknown
    try { raw = JSON.parse(plain) }
    catch (error) {
      if (error instanceof SyntaxError) restartReportCursor()
      throw error
    }
    const checked = reportCellCursorPayloadSchema.safeParse(raw)
    if (!checked.success) restartReportCursor()
    const parsed = checked.data
    if (parsed.totalCells !== total
      || parsed.pageCount !== control.cellPages.length
      || parsed.after >= total
      || parsed.startedAt > now
      || now - parsed.startedAt > REPORT_CELL_CURSOR_TTL_MS
      || !control.cellPages.some(page => page.sequence + page.count - 1 === parsed.after)) {
      restartReportCursor()
    }
    after = parsed.after
    startedAt = parsed.startedAt
    expectedNext = { sequence: parsed.nextSequence, count: parsed.nextCount, digest: parsed.nextDigest }
  }
  const next = control.cellPages.find(page => page.sequence === after + 1)
  if (expectedNext) {
    if (!next || next.sequence !== expectedNext.sequence || next.count !== expectedNext.count || next.digest !== expectedNext.digest) {
      restartReportCursor()
    }
  }
  if (!next) return { version, reportRunId: run._id, cells: [], cursor: null, isDone: true }
  const stored = await ctx.db.query('learnMeasurementReportCells')
    .withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id).gt('sequence', after)).take(next.count)
  if (stored.length !== next.count || stored.some((row, index) => row.sequence !== after + index + 1)) return failedReceipt
  let cells: LearnPublishedReportMetric[]
  try {
    cells = stored.map(row => learnPublishedReportMetricSchema.parse(Object.fromEntries(Object.keys(learnPublishedReportMetricSchema.shape).map(key => [key, row[key as keyof typeof row]]))))
  } catch { return failedReceipt }
  const digest = LEARN_MEASUREMENT_CAPABILITIES.reports ? await privacyDigest(cells) : await privacyDigest(cells).catch(() => null)
  if (digest !== next.digest) return failedReceipt
  let nextCursor: string | null = null
  const nextAfter = after + cells.length
  if (nextAfter < total) {
    const upcoming = control.cellPages.find(page => page.sequence === nextAfter + 1)
    if (!upcoming) return failedReceipt
    nextCursor = await sealOwnerCursor(
      REPORT_CELL_CURSOR_SCOPE,
      binding,
      JSON.stringify({
        after: nextAfter,
        nextSequence: upcoming.sequence,
        nextCount: upcoming.count,
        nextDigest: upcoming.digest,
        totalCells: total,
        pageCount: control.cellPages.length,
        startedAt,
      }),
    )
  }
  try {
    return validateLearnPublishedMeasurementReportCells({ version, reportRunId: run._id, cells, cursor: nextCursor, isDone: nextAfter === total })
  } catch { return failedReceipt }
}
async function legacyReportRead(ctx: QueryCtx, reference: () => Id<'learnMeasurementReportRuns'>) {
  try { await requireReportRun(ctx, reference()) } catch (error) { throw failedReportAccess(error) }
  deniedReportAccess()
  return unavailable('unavailable', 'audited_access_required')
}
async function exportFor(ctx: QueryCtx | MutationCtx, request: ReturnType<typeof reportPageSchema.parse>, shape: Extract<ReportCellPageShape, 'export' | 'download'>): Promise<LearnV2AggregateExport> {
  const manifest = await manifestFor(ctx, request.reportRunId, request.cursor === null ? undefined : false)
  if (manifest.status !== 'sealed') return manifest
  const page = await cellsFor(ctx, manifest.reportRunId, request.cursor, shape, manifest)
  if ('status' in page) return page
  const { reportRunId, query, provenance, populationAdmission, syntheticEvidence } = manifest
  return { version, status: 'aggregate_page', manifest: { reportRunId, query, provenance,
    ...(populationAdmission ? { populationAdmission } : {}),
    ...(syntheticEvidence !== undefined ? { syntheticEvidence } : {}) }, page }
}
export const getReport = query({
  args: reportReferenceArgs, returns: reportValidator, handler: async (ctx, args): Promise<LearnV2Report> => {
    if (LEARN_MEASUREMENT_CAPABILITIES.reports) return legacyReportRead(ctx, () => parsePublicLearnRequest(reportReferenceSchema, args).reportRunId)
    return manifestFor(ctx, parsePublicLearnRequest(reportReferenceSchema, args).reportRunId)
  },
})
export const getReportCells = query({
  args: reportPageArgs, returns: reportCellsValidator, handler: async (ctx, args): Promise<LearnV2ReportCells> => {
    if (LEARN_MEASUREMENT_CAPABILITIES.reports) return legacyReportRead(ctx, () => parsePublicLearnRequest(reportPageSchema, args).reportRunId)
    const request = parsePublicLearnRequest(reportPageSchema, args)
    return cellsFor(ctx, request.reportRunId, request.cursor, 'cells')
  },
})
export const exportAggregateReport = query({
  args: reportPageArgs, returns: aggregateExportValidator, handler: async (ctx, args): Promise<LearnV2AggregateExport> => {
    if (LEARN_MEASUREMENT_CAPABILITIES.reports) return legacyReportRead(ctx, () => parsePublicLearnRequest(reportPageSchema, args).reportRunId)
    return exportFor(ctx, parsePublicLearnRequest(reportPageSchema, args), 'export')
  },
})
export const readReportManifest = mutation({
  args: reportManifestArgs, returns: reportValidator, handler: async (ctx, args): Promise<LearnV2Report> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return manifestFor(ctx, parsePublicLearnRequest(reportManifestSchema, args).reportRunId)
    return auditedAccess(ctx, 'manifest', async () => {
      const { reportRunId, exactRun } = parsePublicLearnRequest(reportManifestSchema, args)
      const authorized = await requireReportRun(ctx, reportRunId)
      return { userId: authorized.run.userId, reportRunId, result: await resolveManifest(ctx, authorized, !exactRun) }
    })
  },
})
const REPORT_VIEW_PAGE_LIMIT = 16
type ReportViewAudit = { reportRunId: Id<'learnMeasurementReportRuns'> | null, action: ReportAccessAction, status: Doc<'learnMeasurementReportAccessAudits'>['status'] }
async function resolveView(ctx: MutationCtx, refresh: Id<'learnMeasurementReportRuns'> | null): Promise<{ userId: string, audits: ReportViewAudit[], result: LearnV2ReportView }> {
  const userId = await requireAuth(ctx)
  const serverTime = Date.now()
  const { grants, isComplete } = await discoverScopes(ctx, userId)
  const scope = grants[0]
  if (!scope) return { userId, audits: [], result: { version, status: 'no_grant', serverTime } }
  const { entry, approval, scopeDigest, latestRun } = scope
  const requested = refresh ? await ctx.db.get(refresh) : null
  const own = requested && requested.userId === userId && requested.cohortVersion === approval.cohortVersion && requested.epoch === approval.epoch ? requested : null
  const request = own && approvedReportRunControl(own, approval, scopeDigest) ? own : null
  const target = request && (!latestRun || request._id === latestRun._id || request.createdAt > latestRun.createdAt) ? request : latestRun
  const budget = { ranges: 0, bytes: 0 }
  let status: 'sealed' | 'building' | 'ended' = 'ended'
  let shown: { manifest: SealedReport, run: Doc<'learnMeasurementReportRuns'> } | null = null
  if (target) {
    const own = target.status === 'sealed' ? await sealedManifest(ctx, target, approval, budget) : null
    if (own) { status = 'sealed'; shown = { manifest: own, run: target } }
    else if (target.status === 'building' && !await reportBuildFailure(ctx, target)) status = 'building'
    shown ??= await fallbackSeal(ctx, { run: target, approval, scopeDigest }, budget)
  }
  const cells: LearnPublishedReportMetric[] = []
  let cursor: string | null = null
  let pagesFailed = false
  for (let page = 0; shown && page < REPORT_VIEW_PAGE_LIMIT; page++) {
    const result = await cellPage(ctx, shown.run, cursor, userId, 'cells')
    if ('status' in result) { pagesFailed = true; break }
    cells.push(...result.cells)
    cursor = result.cursor
    if (result.isDone) break
  }
  const decision = decideReportView({
    now: serverTime, enrollableFrom: entry.enrollableFrom, complete: isComplete, pagesFailed, request: own && { id: own._id, createdAt: own.createdAt },
    target: target && { id: target._id, start: target.enrollmentStartAt, end: target.enrollmentEndAt, cutoff: target.cutoff, createdAt: target.createdAt, status },
    shown: shown && { id: shown.run._id, start: shown.run.enrollmentStartAt, end: shown.run.enrollmentEndAt },
  })
  const audits: ReportViewAudit[] = [{ reportRunId: shown?.run._id ?? target?._id ?? null, action: 'manifest',
    status: shown ? 'sealed' : status === 'building' ? 'building' : target ? 'failed' : 'unavailable' }]
  if (shown) audits.push({ reportRunId: shown.run._id, action: 'page', status: pagesFailed ? 'failed' : 'read' })
  return { userId, audits, result: {
    version, status: 'ready', serverTime, ...decision,
    grant: entry,
    report: shown && !pagesFailed ? { manifest: shown.manifest, cells, cursor } : null,
    run: target && runReference(target),
  } }
}
export const readReportView = mutation({
  args: reportViewArgs, returns: reportViewValidator, handler: async (ctx, args): Promise<LearnV2ReportView> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) {
      await requireAuth(ctx)
      return { version, status: 'disabled' }
    }
    let resolved: Awaited<ReturnType<typeof resolveView>>
    try { resolved = await resolveView(ctx, parsePublicLearnRequest(reportViewSchema, args).refresh ?? null) }
    catch (error) { throw failedReportAccess(error) }
    try { for (const audit of resolved.audits) await writeReportAccessAudit(ctx, resolved.userId, audit.reportRunId, audit.action, audit.status) }
    catch { console.info({ status: 'failed' }); throw reportOperationalFailure('Report audit unavailable') }
    return resolved.result
  },
})
export const readReportCells = mutation({
  args: reportPageArgs, returns: reportCellsValidator, handler: async (ctx, args): Promise<LearnV2ReportCells> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.reports) {
      const request = parsePublicLearnRequest(reportPageSchema, args)
      return cellsFor(ctx, request.reportRunId, request.cursor, 'cells')
    }
    return auditedAccess(ctx, 'page', async () => {
      const { reportRunId, cursor } = parsePublicLearnRequest(reportPageSchema, args)
      const { run } = await requireReportRun(ctx, reportRunId)
      return { userId: run.userId, reportRunId, result: await cellsFor(ctx, reportRunId, cursor, 'cells') }
    })
  },
})
async function auditedExport(ctx: MutationCtx, args: ReturnType<typeof reportPageSchema.parse>, action: 'export' | 'download'): Promise<LearnV2AggregateExport> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return exportFor(ctx, parsePublicLearnRequest(reportPageSchema, args), action)
  return auditedAccess(ctx, action, async () => {
    const request = parsePublicLearnRequest(reportPageSchema, args)
    const { run } = await requireReportRun(ctx, request.reportRunId)
    return { userId: run.userId, reportRunId: request.reportRunId, result: await exportFor(ctx, request, action) }
  })
}
export const exportReportPage = mutation({
  args: reportPageArgs, returns: aggregateExportValidator,
  handler: async (ctx, args): Promise<LearnV2AggregateExport> => auditedExport(ctx, args, 'export'),
})
export const downloadReportPage = mutation({
  args: reportPageArgs, returns: aggregateExportValidator,
  handler: async (ctx, args): Promise<LearnV2AggregateExport> => auditedExport(ctx, args, 'download'),
})
export const purgeExpiredAccessAudits = internalMutation({
  args: {}, returns: v.null(), handler: async (ctx) => {
    const rows = await ctx.db.query('learnMeasurementReportAccessAudits')
      .withIndex('by_createdAt', q => q.lt('createdAt', Date.now() - REPORT_ACCESS_AUDIT_RETENTION_MS)).take(REPORT_ACCESS_AUDIT_BATCH)
    for (const row of rows) await ctx.db.delete(row._id)
    if (rows.length === REPORT_ACCESS_AUDIT_BATCH) await ctx.scheduler.runAfter(0, internal.learnV2MeasurementReports.purgeExpiredAccessAudits, {})
    return null
  },
})
export const dailyRefresh = internalMutation({
  args: requestReportArgs, returns: requestReportValidator, handler: async (ctx, args): Promise<LearnV2ReportRequest> => {
    const result = await requestWithAudit(ctx, { ...args, cutoff: Date.now() }, false, 'refresh')
    if (result.status === 'requested') await ctx.scheduler.runAfter(86_400_000, internal.learnV2MeasurementReports.dailyRefresh, args)
    return result
  },
})
