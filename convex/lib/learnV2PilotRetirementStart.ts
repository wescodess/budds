import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { invalidatePilotExportCourseScope } from './learnV2PersonalExport'
import { forgetOwnerPilotMarker, recordPilotEvidenceChange } from './learnV2PilotBoundary'

type Marker = Doc<'learnPilotFolderTombstones'>
type Retirement = NonNullable<Marker['retirement']>
type OwnedMarker = Marker & { userId: string }

const initial: Retirement = { phase: 'discover', table: 0, cursor: null, found: false }

async function revokeMeasurementReports(ctx: MutationCtx, userId: string) {
  const revokedAt = Date.now()
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).first()
  if (!watermark || (watermark.reportRevokedAt !== undefined && watermark.reportRevokedAt >= revokedAt)) return null
  await ctx.db.patch(watermark._id, { reportRevokedAt: revokedAt })
  return revokedAt
}

async function scheduleReportCacheInvalidation(ctx: MutationCtx, userId: string, reportRevokedAt?: number | null) {
  const revokedAt = reportRevokedAt === undefined ? await revokeMeasurementReports(ctx, userId) : reportRevokedAt
  if (revokedAt !== null) await ctx.scheduler.runAfter(0, internal.learnV2Retention.invalidateReportRows, { userId, revokedAt })
}

function inventoryOwners(ctx: MutationCtx, markerId: Id<'learnPilotFolderTombstones'>, walkId?: string) {
  return ctx.db.query('learnPilotInventoryWalkOwners').withIndex('by_markerId_and_walkId_and_userId', q =>
    walkId === undefined ? q.eq('markerId', markerId) : q.eq('markerId', markerId).eq('walkId', walkId))
}

async function scheduleRetirementBatch(ctx: MutationCtx, marker: OwnedMarker, delay = 0) {
  await ctx.scheduler.runAfter(delay, internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId: marker.userId })
}

export async function drainPilotInventoryWalk(ctx: MutationCtx, markerId: Id<'learnPilotFolderTombstones'>, walkId: string) {
  const frames = await ctx.db.query('learnPilotInventoryFrontiers').withIndex('by_markerId_and_walkId_and_depth', q =>
    q.eq('markerId', markerId).eq('walkId', walkId)).take(128)
  for (const frame of frames) await ctx.db.delete(frame._id)
  if (frames.length === 128) return false
  const owners = await inventoryOwners(ctx, markerId, walkId).take(128)
  for (const owner of owners) await ctx.db.delete(owner._id)
  return owners.length < 128
}

export async function startPilotRetirement(ctx: MutationCtx, marker: Marker, userId: string, reportRevokedAt?: number) {
  if (marker.userId !== userId) throw new Error('Pilot cleanup authority unavailable')
  if (marker.retirement) return
  await recordPilotEvidenceChange(ctx, userId, true)
  await scheduleReportCacheInvalidation(ctx, userId, reportRevokedAt)
  await ctx.db.patch(marker._id, { retirement: initial, retirementUpdatedAt: Date.now() })
  await invalidatePilotExportCourseScope(ctx, userId)
  const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (user) await ctx.db.patch(user._id, { hasRetiringPilot: true, hasPilotCanvasChecks: undefined })
  forgetOwnerPilotMarker(ctx, userId)
  await scheduleRetirementBatch(ctx, { ...marker, userId })
}

export async function startNextAccountPilotRetirement(ctx: MutationCtx, userId: string) {
  const marker = await ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).first()
  if (marker) await startPilotRetirement(ctx, marker, userId)
  return !!marker
}
