import { z } from 'zod'
import { getDocumentSize } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { requireAuth } from './auth'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { learnReportPopulationAdmissionSchema, type learnReportReplacementPolicySchema } from '../../shared/learn-v2-measurement-report'

export type LearnReportApproval = {
  tokenIdentifier: string
  principalBindingVersion: string
  grantVersion: string
  cohortVersion: string
  epoch: string
  protocolVersion: string
  baselineSha: string
  frozenAt: number
  owners: readonly string[]
  replacementPolicy: z.infer<typeof learnReportReplacementPolicySchema>
  evidenceClass?: 'live' | 'synthetic'
}

// Server configuration only. No principal or collection scope is provisioned here.
export const LEARN_REPORT_APPROVALS: LearnReportApproval[] = []
export const REPORT_REVOCATION_RANGE_LIMIT = 3000
export const REPORT_REVOCATION_RANGES_PER_OWNER = 5
export const REPORT_MAX_OWNERS = REPORT_REVOCATION_RANGE_LIMIT / REPORT_REVOCATION_RANGES_PER_OWNER
const MAX_DOCUMENT_BYTES = 1024 * 1024
const REPORT_REVOCATION_BYTE_LIMIT = 8 * MAX_DOCUMENT_BYTES
export const REPORT_ADAPTER_VERSION = 'learn-v2.report-adapter.v1'
export const REPORT_BUILD_VERSION = 'learn-v2.report-build.v2'
export { LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION as REPORT_CODE_VERSION } from '../../shared/learn-v2-measurement-report'
const pageManifest = z.strictObject({ sequence: z.number().int().nonnegative(), count: z.number().int().min(1).max(8), digest: z.string() })
export const reportControlSchema = z.strictObject({
  version: z.enum(['learn-v2.report-build.v1', REPORT_BUILD_VERSION]), scopeDigest: z.string(), requestDigest: z.string(), requestKeys: z.array(z.string()).min(1).max(64),
  phase: z.enum(['pinning', 'extracting', 'computing', 'sealed']), pinnedOwners: z.number().int().min(0).max(10_000),
  sourcePages: z.array(pageManifest).max(5000), cellPages: z.array(pageManifest).max(10_000),
  episodeCount: z.number().int().min(0).max(10_000), claimCount: z.number().int().min(0).max(10_000),
  ownerIndex: z.number().int().min(0).max(10_000), afterSequence: z.number().int().nonnegative(),
  scannedBytes: z.number().int().nonnegative(), emittedBytes: z.number().int().nonnegative(),
  syntheticEvidence: z.boolean().optional(),
  publicationSummary: z.strictObject({
    populationAdmission: learnReportPopulationAdmissionSchema,
    syntheticEvidence: z.boolean().optional(),
  }).optional(),
})
export type ReportControl = z.infer<typeof reportControlSchema>
export function reportControl(run: Doc<'learnMeasurementReportRuns'>) {
  try { return reportControlSchema.parse(JSON.parse(run.cursor ?? '')) }
  catch { throw new Error('Learn report manifest unavailable') }
}
export async function approvalDigest(approval: LearnReportApproval) {
  return privacyDigest({ ...approval, owners: [...approval.owners].sort() })
}
const DENIED = 'Learn access denied'
function deny(): never { throw new Error(DENIED) }
async function requireConfiguredReportViewer(ctx: QueryCtx | MutationCtx) {
  const userId = await requireAuth(ctx)
  if (!LEARN_REPORT_APPROVALS.some(approval => approval.tokenIdentifier === userId)) deny()
  return userId
}
export function approvedReportGrant(grant: Doc<'learnMeasurementReportViewerGrants'>, userId: string) {
  const now = Date.now()
  const approval = LEARN_REPORT_APPROVALS.find(value => value.tokenIdentifier === userId
    && value.cohortVersion === grant.cohortVersion && value.epoch === grant.epoch)
  if (!approval || grant.userId !== userId || grant.status !== 'active' || grant.revokedAt !== undefined
    || grant.grantedAt > now || grant.expiresAt <= now || approval.principalBindingVersion !== grant.principalBindingVersion
    || approval.grantVersion !== grant.grantVersion || !userId.includes('|') || !approval.owners.length
    || new Set(approval.owners).size !== approval.owners.length) deny()
  return approval
}
export async function requireReportGrant(ctx: QueryCtx | MutationCtx, grantId: Id<'learnMeasurementReportViewerGrants'>) {
  const userId = await requireConfiguredReportViewer(ctx)
  const grant = await ctx.db.get(grantId)
  if (!grant) deny()
  const approval = approvedReportGrant(grant, userId)
  return { userId, grant, approval }
}
export function activeReportGrantsForScope(ctx: QueryCtx | MutationCtx, scope: Pick<Doc<'learnMeasurementReportRuns'>, 'userId' | 'cohortVersion' | 'epoch'>) {
  return ctx.db.query('learnMeasurementReportViewerGrants')
    .withIndex('by_userId_and_cohortVersion_and_epoch_and_status_and_expiresAt', q => q.eq('userId', scope.userId)
      .eq('cohortVersion', scope.cohortVersion).eq('epoch', scope.epoch).eq('status', 'active').gt('expiresAt', Date.now()))
    .order('desc').take(8)
}
export function approvedReportRunControl(run: Doc<'learnMeasurementReportRuns'>, approval: LearnReportApproval, scopeDigest: string) {
  if (run.userId !== approval.tokenIdentifier || run.cohortVersion !== approval.cohortVersion || run.epoch !== approval.epoch
    || run.protocolVersion !== approval.protocolVersion || run.baselineSha !== approval.baselineSha || run.approvalDigest !== scopeDigest) return null
  try {
    const control = reportControl(run)
    return control.scopeDigest === scopeDigest ? control : null
  } catch { return null }
}
export function reportRunMatchesApproval(run: Doc<'learnMeasurementReportRuns'>, approval: LearnReportApproval, scopeDigest: string) {
  return approvedReportRunControl(run, approval, scopeDigest) !== null
}
export async function requireReportRun(ctx: QueryCtx | MutationCtx, reportRunId: Id<'learnMeasurementReportRuns'>) {
  const userId = await requireConfiguredReportViewer(ctx)
  const run = await ctx.db.get(reportRunId)
  if (!run || run.userId !== userId) deny()
  for (const grant of await activeReportGrantsForScope(ctx, run)) {
    try {
      const approval = approvedReportGrant(grant, userId)
      const scopeDigest = await approvalDigest(approval)
      if (reportRunMatchesApproval(run, approval, scopeDigest)) return { run, approval, scopeDigest }
    } catch (error) {
      if (!(error instanceof Error) || error.message !== DENIED) throw error
    }
  }
  return deny()
}

export function reportSourceWasRevoked(run: Doc<'learnMeasurementReportRuns'>, watermark: Doc<'learnMeasurementSourceWatermarks'>) {
  return watermark.reportRevokedAt !== undefined && watermark.reportRevokedAt >= run.extractionStartedAt
}

// All candidates in one manifest read share the revocation budget.
export async function reportRevocationReason(ctx: QueryCtx | MutationCtx, run: Doc<'learnMeasurementReportRuns'>, approval: LearnReportApproval,
  budget = { ranges: 0, bytes: 0 }) {
  if (run.status === 'stale') return 'source_invalidated'
  const owners = [...approval.owners].sort()
  for (let index = 0; index < owners.length; index++) {
    budget.ranges += REPORT_REVOCATION_RANGES_PER_OWNER
    if (budget.ranges > REPORT_REVOCATION_RANGE_LIMIT || budget.bytes + REPORT_REVOCATION_RANGES_PER_OWNER * MAX_DOCUMENT_BYTES > REPORT_REVOCATION_BYTE_LIMIT) return 'source_validation_incomplete'
    const owner = owners[index]!
    if (await hasAccountDeletionTombstone(ctx, owner)) { budget.bytes += MAX_DOCUMENT_BYTES; return 'source_invalidated' }
    const pin = await ctx.db.query('learnMeasurementReportRows')
      .withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id).eq('sequence', index + 1)).unique()
    const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', owner)).unique()
    if (pin) budget.bytes += getDocumentSize(pin)
    if (watermark) budget.bytes += getDocumentSize(watermark)
    if (!watermark || !pin || watermark.sequence < pin.sourceWatermark) return 'missing_owner_watermark'
    if (reportSourceWasRevoked(run, watermark)) return 'source_invalidated'
    if (pin.snapshot.kind === 'owner_watermark' && (pin.snapshot.pilotEvidenceRevision ?? 0) !== (watermark.pilotEvidenceRevision ?? 0)) return 'source_invalidated'
    if (pin.snapshot.kind === 'owner_watermark' && pin.snapshot.historyCoverage === 'complete' && watermark.historyCoverage !== 'complete') return 'source_invalidated'
    if (pin.userId !== owner || pin.rowKind !== 'owner_watermark' || pin.invalidatedAt !== undefined) return 'missing_owner_watermark'
    const lost = await ctx.db.query('learnMeasurementReportRows')
      .withIndex('by_userId_and_invalidatedAt', q => q.eq('userId', owner).gte('invalidatedAt', run.extractionStartedAt)).first()
    if (lost) { budget.bytes += getDocumentSize(lost); return 'source_invalidated' }
    const integrity = await ctx.db.query('learnMeasurementReportFacts')
      .withIndex('by_userId_and_fact_kind_and_sequence', q => q.eq('userId', owner).eq('fact.kind', 'integrity').gt('sequence', pin.sourceWatermark)).first()
    if (integrity) { budget.bytes += getDocumentSize(integrity); return 'source_invalidated' }
  }
  return null
}
