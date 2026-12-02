import { memoizedPrivacyRead } from './learnV2PrivacyReadContext'
import { ConvexError } from 'convex/values'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { contributionSourceReference, isPilotScopedTable, pilotScopeFields, referenceTargets, type PilotTarget } from './learnV2PilotReferences'

export { isPilotScopedTable, pilotTargets, type PilotTarget } from './learnV2PilotReferences'

export const PILOT_SPACE_TITLE = 'Equal Groups pilot'
export const PILOT_SCOPE_READ_LIMIT = 512

type ReadCtx = Pick<QueryCtx, 'db'>
type Root = { folderId: Id<'folders'> } | { learningVoidId: Id<'learningVoids'> }
type CleanupAuthority = { markerId: Id<'learnPilotFolderTombstones'>, userId: string }

export async function pilotMarker(ctx: ReadCtx, root: Root) {
  return 'folderId' in root
    ? await ctx.db.query('learnPilotFolderTombstones').withIndex('by_folderId', q => q.eq('folderId', root.folderId)).unique()
    : await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', root.learningVoidId)).unique()
}

async function pilotMarkersExist(ctx: ReadCtx) {
  return await memoizedPrivacyRead(ctx, '', ['pilot-markers-exist'], async () => !!await ctx.db.query('learnPilotFolderTombstones').first())
}

async function hasLegacyPilotMarker(ctx: ReadCtx) {
  return await memoizedPrivacyRead(ctx, '', ['legacy-pilot-markers-exist'], async () =>
    !!await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', undefined)).first())
}

export async function ownerHasPilotSpace(ctx: ReadCtx, userId: string) {
  return await memoizedPrivacyRead(ctx, userId, ['pilot-scope-exists'], async () => {
    if (!await pilotMarkersExist(ctx)) return false
    return !!await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).first()
      || await hasLegacyPilotMarker(ctx)
  })
}

export async function pilotMarkerForOwner(ctx: ReadCtx, userId: string, root: Root) {
  if (!await ownerHasPilotSpace(ctx, userId)) return null
  return await memoizedPrivacyRead(ctx, userId, ['pilot-marker', root], async () => {
    const marker = await pilotMarker(ctx, root)
    if (marker || 'folderId' in root || !await hasLegacyPilotMarker(ctx)) return marker
    const space = await ctx.db.get(root.learningVoidId)
    return space?.userId === userId ? await pilotMarker(ctx, { folderId: space.folderId }) : null
  })
}

export async function isRetiringPilot(ctx: ReadCtx, root: Root, userId?: string) {
  const marker = userId ? await pilotMarkerForOwner(ctx, userId, root) : await pilotMarker(ctx, root)
  return !!marker && (!!marker.retirement || marker.userId === undefined)
}

const primary = new Set(['pilotSpaceId', 'learningVoidId', 'folderId', 'parentId', 'studyPlanRevisionId', 'studySessionId',
  'sessionContentId', 'sessionContentClaimId', 'blueprintRevisionId', 'objectiveId', 'sourceSnapshotId', 'sourceIdentityId',
  'manifestId', 'threadId', 'activityId', 'assessmentOpportunityId', 'submissionId', 'assignmentId', 'practiceBindingId',
  'responseSlotId', 'courseId', 'sectionId', 'sourceSectionId', 'quizId', 'questionId', 'attemptId', 'documentId',
  'sourceDocumentId', 'conversationId', 'roomId', 'setId', 'versionId', 'sourceVersionId', 'flashcardRoomCardId',
  'audioOverviewId', 'overviewId', 'jobId', 'episodeId', 'sceneId', 'interjectionId', 'artifactId', 'familyId', 'itemId',
  'scoringSpecId', 'alignmentId', 'lineageId', 'sourceExcerptId', 'adaptiveThreadId', 'adaptiveActivityId',
  'projectionId', 'rootFolderId', 'folderDocumentId', 'sourceScope.sourceId', 'artifact.id', 'dependency.folderId',
  'dependency.documentId', 'dependency.sourceSnapshotId', 'dependency.sourceExcerptId', 'aggregate.learningVoidId',
  'aggregate.threadId', 'contentBlocks.entityId', 'metadata.source.documentId', 'taskId', 'jobTurnId',
  'helpScope.references.id', 'interjectionContext.overviewId', 'interjectionContext.interjectionId'])
const parents = new Map([...pilotScopeFields].map(([table, fields]) => [table, fields.filter(({ path }) => primary.has(path))]))

function pilotMatcher(ctx: ReadCtx, readLimit = PILOT_SCOPE_READ_LIMIT, retiringOnly = false, hasReadRoom?: () => Promise<boolean>) {
  const documents = new Map<string, Doc<TableNames> | null>()
  const markers = new Map<string, boolean>()
  const owners = new Map<string, boolean>()
  let markersExist: Promise<boolean> | undefined
  return async (targets: Iterable<PilotTarget>) => {
    const seen = new Set<string>()
    const inside = async ({ table, id }: PilotTarget, depth: number): Promise<boolean> => {
      if (!isPilotScopedTable(table) || table === 'pendingCleanup') return false
      const normalized = ctx.db.normalizeId(table as TableNames, id)
      if (!normalized || seen.has(id)) return false
      if (depth >= 16) return true
      if (hasReadRoom && !await hasReadRoom()) return true
      seen.add(id)
      if (table === 'folders' || table === 'learningVoids') {
        if (!markers.has(id)) {
          const marker = await pilotMarker(ctx, table === 'folders'
            ? { folderId: normalized as Id<'folders'> }
            : { learningVoidId: normalized as Id<'learningVoids'> })
          markers.set(id, !!marker && (!retiringOnly || !!marker.retirement || marker.userId === undefined))
        }
        if (markers.get(id)) return true
      }
      if (!documents.has(id)) {
        if (documents.size >= readLimit) return true
        documents.set(id, await ctx.db.get(normalized))
      }
      const row = documents.get(id)
      if (table === 'learningThreadContributions') {
        const source = contributionSourceReference(row)
        if (source && await inside(source, depth + 1)) return true
      }
      for (const parent of referenceTargets(parents.get(table) ?? [], row))
        if (await inside(parent, depth + 1)) return true
      if (row && 'userId' in row && typeof row.userId === 'string') {
        if (!owners.has(row.userId)) owners.set(row.userId, await ownerHasPilotSpace(ctx, row.userId))
        if (!owners.get(row.userId)) return false
      }
      const retirement = await ctx.db.query('learnPilotRetirementRows').withIndex('by_rowId', q => q.eq('rowId', id)).first()
      return !!retirement && !!(await ctx.db.get(retirement.markerId))?.retirement
    }
    for (const target of targets) {
      if (!await (markersExist ??= pilotMarkersExist(ctx))) return false
      if (await inside(target, 0)) return true
    }
    return false
  }
}

export async function isPilotTarget(ctx: ReadCtx, targets: Iterable<PilotTarget>) {
  return await pilotMatcher(ctx)(targets)
}

export async function assertPilotGenerationAllowed(ctx: ReadCtx, targets: Iterable<PilotTarget>, readLimit?: number, cleanup?: CleanupAuthority) {
  if (cleanup) {
    const marker = await ctx.db.get(cleanup.markerId)
    if (marker?.userId === cleanup.userId && marker.retirement) return
    throw new Error('Pilot cleanup authority unavailable')
  }
  if (await pilotMatcher(ctx, readLimit)(targets)) throw new ConvexError({ code: PILOT_GENERATION_OFF })
}

export async function assertRoutePilotGenerationAllowed(ctx: QueryCtx, inputs: PilotTarget[]) {
  if (!inputs.length || !await pilotMarkersExist(ctx)) return
  const hasReadRoom = async () => {
    const { bytesRead, databaseQueries, documentsRead } = await ctx.meta.getTransactionMetrics()
    return bytesRead.remaining >= 5 * 1024 * 1024 && databaseQueries.remaining >= 16 && documentsRead.remaining >= 16
  }
  let targets = inputs
  const indexedTables = ['folders', 'tasks', 'documents'] as const
  if (inputs.filter(({ table }) => indexedTables.some(name => name === table)).length > 8) {
    const ids = new Map(indexedTables.map(table => [table, new Set<string>(inputs.flatMap(input => {
      const id = input.table === table ? ctx.db.normalizeId(table, input.id) : null
      return id ? [id] : []
    }))]))
    const deny = () => { throw new ConvexError({ code: PILOT_GENERATION_OFF }) }
    // Fresh pilots have no tasks, documents or child folders. The reverse reads also cover old directly scoped rows.
    for await (const marker of ctx.db.query('learnPilotFolderTombstones')) {
      if (ids.get('folders')!.has(marker.folderId) || !await hasReadRoom()) deny()
      for (const table of ['tasks', 'documents'] as const) {
        if (!ids.get(table)!.size) continue
        if (!await hasReadRoom()) deny()
        for await (const row of ctx.db.query(table).withIndex('by_folderId', q => q.eq('folderId', marker.folderId))) {
          if (ids.get(table)!.has(row._id) || !await hasReadRoom()) deny()
        }
      }
    }
    for (const table of indexedTables) {
      const wanted = ids.get(table)!
      if (!wanted.size) continue
      if (!await hasReadRoom()) deny()
      for await (const row of ctx.db.query('learnPilotRetirementRows').withIndex('by_table', q => q.eq('table', table))) {
        if (wanted.has(row.rowId) || !await hasReadRoom()) deny()
      }
    }
    targets = inputs.filter(({ table }) => !indexedTables.some(name => name === table))
  }
  if (await pilotMatcher(ctx, 4096, false, hasReadRoom)(targets)) throw new ConvexError({ code: PILOT_GENERATION_OFF })
}

export async function outsidePilotSpace<T extends { _id: string }>(ctx: ReadCtx, table: TableNames, rows: T[], retiringOnly = false) {
  if (!rows.length || !isPilotScopedTable(table)) return rows
  const first = rows[0]!
  if ('userId' in first && typeof first.userId === 'string'
    && rows.every(row => 'userId' in row && row.userId === first.userId) && !await ownerHasPilotSpace(ctx, first.userId)) return rows
  const inside = pilotMatcher(ctx, undefined, retiringOnly)
  const admitted: T[] = []
  for (const row of rows) if (!await inside([{ table, id: row._id }])) admitted.push(row)
  return admitted
}

export async function recordPilotEvidenceChange(ctx: Pick<MutationCtx, 'db'>, userId: string) {
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique()
  if (watermark) await ctx.db.patch(watermark._id, { pilotEvidenceRevision: (watermark.pilotEvidenceRevision ?? 0) + 1 })
}

export async function readPilotSpace(ctx: ReadCtx, userId: string, voidId: Id<'learningVoids'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  const marker = await pilotMarkerForOwner(ctx, userId, { learningVoidId: voidId })
  if (!marker?.objectiveId || marker.userId !== userId || marker.retirement) return null
  const space = await ctx.db.get(voidId)
  if (space?.userId !== userId || space.folderId !== marker.folderId || space.status === 'archived') return null
  const folder = await ctx.db.get(marker.folderId)
  if (folder?.userId !== userId || folder.parentId !== undefined) return null
  return { space, folder, objectiveId: marker.objectiveId }
}

export async function pilotSessionSpace(ctx: ReadCtx, session: Pick<Doc<'studySessions'>, 'studyPlanRevisionId' | 'userId' | 'primaryObjectiveId'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan || plan.userId !== session.userId) return null
  const pilot = await readPilotSpace(ctx, session.userId, plan.learningVoidId)
  return pilot?.objectiveId === session.primaryObjectiveId ? pilot.space._id : null
}
