import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'

export const REPORT_ACCESS_AUDIT_LIMIT = 128
export const REPORT_ACCESS_AUDIT_RETENTION_MS = 30 * 86_400_000
export const REPORT_ACCESS_AUDIT_BATCH = 8
export type ReportAccessAction = Doc<'learnMeasurementReportAccessAudits'>['action']
export type ReportAccessStatus = Doc<'learnMeasurementReportAccessAudits'>['status']

export function deniedReportAccess() {
  console.info({ status: 'denied' })
}
export const REPORT_CURSOR_RESTART_MESSAGE = 'Report continuation must restart'
const REPORT_REFUSALS = {
  'Learn access denied': 'report_access_denied',
  'Unauthenticated': 'report_unauthenticated',
  'Account deletion is in progress': 'report_account_deletion',
  'Invalid Learn request': 'report_invalid_request',
  [REPORT_CURSOR_RESTART_MESSAGE]: 'report_cursor_restart',
} as const
export type ReportErrorCode = typeof REPORT_REFUSALS[keyof typeof REPORT_REFUSALS] | 'report_operational_failure'
export type ReportErrorData = { code: ReportErrorCode, message: string }

export function reportOperationalFailure(message = 'Report operation failed') {
  return new ConvexError<ReportErrorData>({ code: 'report_operational_failure', message })
}
export function failedReportAccess(error: unknown) {
  const failure = reportAccessError(error)
  if ((failure.data as ReportErrorData).code === 'report_operational_failure') console.info({ status: 'failed' })
  else deniedReportAccess()
  return failure
}
export function reportAccessError(error: unknown) {
  if (error instanceof ConvexError) return error
  const message = error instanceof Error ? error.message : ''
  const code = Object.hasOwn(REPORT_REFUSALS, message) ? REPORT_REFUSALS[message as keyof typeof REPORT_REFUSALS] : null
  return code ? new ConvexError<ReportErrorData>({ code, message }) : reportOperationalFailure()
}
export async function writeReportAccessAudit(ctx: MutationCtx, userId: string, reportRunId: Id<'learnMeasurementReportRuns'> | null, action: ReportAccessAction, status: ReportAccessStatus) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return
  const createdAt = Date.now()
  const id = await ctx.db.insert('learnMeasurementReportAccessAudits', { userId, reportRunId, action, status, createdAt })
  const recent = await ctx.db.query('learnMeasurementReportAccessAudits')
    .withIndex('by_userId_and_createdAt', q => q.eq('userId', userId)).order('desc').take(REPORT_ACCESS_AUDIT_LIMIT + 1)
  const obsolete = recent.filter(row => row._id !== id).filter((row, index) => index >= REPORT_ACCESS_AUDIT_LIMIT - 1 || row.createdAt < createdAt - REPORT_ACCESS_AUDIT_RETENTION_MS)
  for (const row of obsolete.slice(0, REPORT_ACCESS_AUDIT_BATCH)) await ctx.db.delete(row._id)
}
