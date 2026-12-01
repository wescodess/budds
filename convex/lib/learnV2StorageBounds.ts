import { ConvexError, getDocumentSize, type Value } from 'convex/values'
import type { WithoutSystemFields } from 'convex/server'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

const KiB = 1024
export const LEARN_HOT_ROW_BYTES = {
  accountDeletionJobs: 4 * KiB,
  learnActivityCommandReceipts: 16 * KiB,
  learnActivityEvidenceLinks: 2 * KiB,
  learnArtifactCaseBindings: 2 * KiB,
  learnArtifactLineages: 4 * KiB,
  learnArtifactSourceLinks: 2 * KiB,
  learnArtifactLineageOrigins: 2 * KiB,
  learnArtifactValidations: 4 * KiB,
  learnAssessmentOpportunities: 6 * KiB,
  learnAssessmentExposures: 2 * KiB,
  learnAssessmentCases: 2 * KiB,
  learnAssessmentCatalogs: 2 * KiB,
  learnMeasurementAssignments: 8 * KiB,
  learnMeasurementFamilies: 8 * KiB,
  learnMeasurementItems: 32 * KiB,
  learnMeasurementScoringSpecs: 64 * KiB,
  learnMeasurementValidations: 2 * KiB,
  learnMeasurementClaims: 4 * KiB,
  learnMeasurementSupports: 2 * KiB,
  learnMeasurementDueWork: 4 * KiB,
  learnMeasurementDueWorkCursors: 2 * KiB,
  learnMeasurementReportFacts: 8 * KiB,
  learnMeasurementSourceWatermarks: 2 * KiB,
  learnResponses: 8 * KiB,
  learnResponseBodies: 52 * KiB,
  learnResponseEvidenceLinks: 2 * KiB,
  learnResponseSlots: 8 * KiB,
  learnResponseIntegrityEvents: 4 * KiB,
  learnScoringExecutions: 64 * KiB,
  learnJobs: 128 * KiB,
  learnActivityEvents: 16 * KiB,
  learnBlueprints: 2 * KiB,
  learnBlueprintRevisions: 8 * KiB,
  learnObjectives: 16 * KiB,
  learnObjectiveSources: 1 * KiB,
  learnObjectivePrerequisites: 1 * KiB,
  learnSourceSnapshots: 8 * KiB,
  learnSourceIdentities: 12 * KiB,
  learnSourceExcerpts: 16 * KiB,
  learnClaimSupports: 2 * KiB,
  learningVoids: 4 * KiB,
  learningThreads: 32 * KiB,
  learningThreadContributions: 16 * KiB,
  learningThreadActivities: 224 * KiB,
  learnPlanAuditEvents: 384 * KiB,
  learnPlanCommandReceipts: 128 * KiB,
  studyPlans: 2 * KiB,
  studyPlanRevisions: 256 * KiB,
  studySessions: 4 * KiB,
  sessionContent: 64 * KiB,
  sessionContentBlocks: 48 * KiB,
  sessionContentClaims: 8 * KiB,
  masteryAttempts: 64 * KiB,
  masteryRecords: 2 * KiB,
  documents: 8 * KiB,
  folders: 16 * KiB,
  users: 64 * KiB,
} as const satisfies Partial<Record<TableNames, number>>

export const LEARN_PLAN_METADATA_BYTES = 2 * KiB
export const LEARN_INLINE_PLAN_ROW_BYTES = 16 * KiB
export const LEARN_DELAYED_CONTENT_BYTES = 8 * KiB
type BoundedTable = keyof typeof LEARN_HOT_ROW_BYTES
type Writer = MutationCtx['db']
type Patch<Table extends TableNames> = Partial<Doc<Table>>

function checkRow(table: BoundedTable, row: Record<string, Value>) {
  // Reserve for storage identifiers even if the SDK's insert estimate is smaller.
  const bytes = getDocumentSize(row, { customIdLength: 64 })
  const tooLong = (value: Value | undefined, max: number) => typeof value === 'string' && new TextEncoder().encode(value).length > max
  const tooMany = (value: Value | undefined, max: number) => Array.isArray(value) && value.length > max
  let bounded = bytes <= LEARN_HOT_ROW_BYTES[table]
  if (table === 'learnAssessmentOpportunities') {
    const context = row.contextPins as { canvas?: { planVersion?: string } } | undefined
    bounded &&= !tooLong(row.delayedCheckId, 256) && !tooLong(context?.canvas?.planVersion, 200)
  }
  if (table === 'learnAssessmentExposures') bounded &&= !tooLong(row.deliveryReceiptHash, 256)
  if (table === 'learnMeasurementAssignments' || table === 'learnResponses') {
    const validity = row.validitySnapshot as { exclusionReasons?: string[] } | undefined
    bounded &&= !tooMany(row.exclusionReasons ?? validity?.exclusionReasons, 32)
  }
  if (table === 'studyPlanRevisions') {
    const { inputSnapshot: _input, resultSnapshot: _result, ...metadata } = row
    bounded &&= getDocumentSize(metadata, { customIdLength: 64 }) <= LEARN_PLAN_METADATA_BYTES
  }
  if (table === 'sessionContent' && row.assessmentPurpose === 'measurement_delayed') bounded &&= bytes <= LEARN_DELAYED_CONTENT_BYTES
  if (!bounded) throw new ConvexError({ reasonCode: 'learn_storage_size_limit', table })
}

export function needsLearnPlanSnapshotRecord(snapshot: { inputSnapshot: string, resultSnapshot: string }) {
  return getDocumentSize(snapshot, { customIdLength: 64 }) > LEARN_INLINE_PLAN_ROW_BYTES - LEARN_PLAN_METADATA_BYTES
}

export async function hasLearnReadRoom(ctx: Pick<QueryCtx, 'meta'>, bytes: number, ranges = 0, documents = 0) {
  const used = await ctx.meta.getTransactionMetrics()
  return used.bytesRead.remaining >= bytes && used.databaseQueries.remaining >= ranges && used.documentsRead.remaining >= documents
}

export async function insertBoundedLearn<Table extends BoundedTable>(db: Writer, table: Table, row: WithoutSystemFields<Doc<NoInfer<Table>>>) {
  const value = row as Record<string, Value>
  checkRow(table, value)
  if (table === 'studyPlanRevisions' && getDocumentSize(value, { customIdLength: 64 }) > LEARN_INLINE_PLAN_ROW_BYTES)
    throw new ConvexError({ reasonCode: 'learn_storage_size_limit', table })
  return await db.insert(table, row)
}

export async function patchBoundedLearn<Table extends BoundedTable>(db: Writer, table: Table,
  target: Id<NoInfer<Table>> | Doc<NoInfer<Table>>, patch: Patch<NoInfer<Table>>) {
  const current = typeof target === 'string' ? await db.get(target) : target
  if (current) checkRow(table, { ...current, ...patch } as Record<string, Value>)
  await db.patch<Table>(typeof target === 'string' ? target : target._id, patch)
}
