import { v } from 'convex/values'
import type { GenericDatabaseReader, GenericDataModel } from 'convex/server'
import { internalMutation, internalQuery, mutation } from './_generated/server'
import { internal } from './_generated/api'
import type { Doc, Id, TableNames } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import { assertPilotCleanupAuthority, indexedPilotMembers, pilotMarkerForOwner, recordPilotEvidenceChange } from './lib/learnV2PilotBoundary'
import { isPilotScopedTable, retirementReferences, referenceTargets, scopeFields } from './lib/learnV2PilotReferences'
import { requireAuth } from './lib/auth'
import { privateAdaptiveArtifactR2Key } from './lib/learnAdaptiveArtifacts'
import { invalidateMeasurementReportRun, scheduleReportCacheInvalidation } from './lib/learnV2MeasurementRetention'

type Marker = Doc<'learnPilotFolderTombstones'>
type Retirement = NonNullable<Marker['retirement']>
type OwnedMarker = Marker & { userId: string }
const batchSize = 16
const largeRowBatchSize = 4
const scanBytes = 512 * 1024
const membershipBatchSize = 1024
const initial: Retirement = { phase: 'discover', table: 0, cursor: null, found: false }

const ownerIndexes: Partial<Record<TableNames, string>> = {
  quizAnswerAssessments: 'by_userId_and_attemptId',
  tasks: 'by_userId_and_folderId',
  audioOverviewAlignments: 'by_userId_and_status',
  audioOverviewInterjectionsV2: 'by_userId_and_audioOverviewId_and_idempotencyKey',
  learnMeasurementReportRows: 'by_userId_and_invalidatedAt',
}
type TablePolicy = { kind: 'authority' | 'attempt' } | { kind: 'owner', index: string }
export const retirementTablePolicy: Record<string, TablePolicy> = Object.fromEntries(Object.keys(schema.tables)
  .filter(isPilotScopedTable)
  .map(table => {
    if (table === 'learnPilotFolderTombstones' || table === 'learnPilotRetirementRows') return [table, { kind: 'authority' }]
    if (table === 'attemptAnswers') return [table, { kind: 'attempt' }]
    return [table, { kind: 'owner', index: ownerIndexes[table as TableNames] ?? 'by_userId' }]
  }))
const tables = Object.entries(retirementTablePolicy).flatMap(([table, policy]) =>
  policy.kind === 'owner' ? [{ table: table as TableNames, index: policy.index }] : [])

const inventoryTables = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').map(([table]) => table as TableNames)
const inventoryPageRows = 8
const inventoryPageBytes = 512 * 1024

export const readActivationInventoryPage = internalQuery({
  args: { markerId: v.id('learnPilotFolderTombstones'), tableIndex: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { markerId, tableIndex, cursor }) => {
    const table = inventoryTables[tableIndex]
    if (!Number.isSafeInteger(tableIndex) || !table) throw new Error('Pilot inventory page unavailable')
    const marker = await ctx.db.get(markerId)
    if (!marker?.userId || !marker.creationKey || !marker.learningVoidId || !marker.objectiveId || marker.retirement)
      throw new Error('Pilot inventory scope unavailable')
    const ownerMarkers = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', marker.userId)).take(2)
    const [folder, space, objective] = await Promise.all([ctx.db.get(marker.folderId), ctx.db.get(marker.learningVoidId), ctx.db.get(marker.objectiveId)])
    const revision = objective && await ctx.db.get(objective.blueprintRevisionId)
    const blueprint = revision && await ctx.db.get(revision.blueprintId)
    if (ownerMarkers.length !== 1 || folder?.userId !== marker.userId || folder.parentId !== undefined || folder.documentCount !== 0
      || space?.userId !== marker.userId || space.folderId !== folder._id || space.status === 'archived'
      || objective?.userId !== marker.userId || revision?.userId !== marker.userId || revision.learningVoidId !== space._id
      || blueprint?.userId !== marker.userId || blueprint.learningVoidId !== space._id)
      throw new Error('Pilot inventory roots conflict')

    const page = await ctx.db.query(table).paginate({ cursor, numItems: inventoryPageRows, maximumRowsRead: inventoryPageRows + 1, maximumBytesRead: inventoryPageBytes })
    const roots = new Set<string>([folder._id, space._id, objective._id, revision._id, blueprint._id])
    const scopes = page.page.map(row => {
      const references = [...retirementReferences(table, row)]
      if (table === 'folders') {
        const scope = (row as Doc<'folders'>).referenceScope
        references.push(...(scope?.folderIds ?? []).map(id => ({ table: 'folders', id })),
          ...(scope?.fileIds ?? []).map(id => ({ table: 'documents', id })))
      }
      return { row, references }
    })
    const { members, complete } = await indexedPilotMembers(ctx, marker, scopes.flatMap(({ row, references }) => [{ table, id: row._id }, ...references]),
      { hasReadRoom: async () => (await ctx.meta.getTransactionMetrics()).bytesRead.used < 10 * 1024 * 1024 })
    if (!complete) throw new Error('Pilot inventory membership limit reached')
    const matches = { classicOrForeignRows: 0, chatSources: 0, contributionSources: 0, cleanupReferences: 0, savedScopes: 0 }
    const allowedPilotTable = /^(?:learn(?:Activity|Adaptive|Artifact|Assessment|Blueprint|Claim|Jobs|Lifecycle|Measurement|Objective|Plan|PostSeal|Response|Scoring|Separation|Source)|learningThreads$|learningThreadActivit|mastery|sessionContent|study)/u.test(table)
    for (const { row, references } of scopes) {
      const linked = references.some(({ table: targetTable, id }) => isPilotScopedTable(targetTable)
        && ctx.db.normalizeId(targetTable as TableNames, id) && (roots.has(id) || members.has(id)))
      const owned = 'userId' in row && row.userId === marker.userId
      if (roots.has(row._id) && table !== 'folders') continue
      if (!linked && !members.has(row._id) && !roots.has(row._id)) continue
      if (table === 'messages') matches.chatSources++
      else if (table === 'learningThreadContributions') matches.contributionSources++
      else if (table === 'pendingCleanup') matches.cleanupReferences++
      else if (table === 'folders' && !(row as Doc<'folders'>).parentId && (row as Doc<'folders'>).referenceScope) matches.savedScopes++
      else if (!owned || !allowedPilotTable || !members.has(row._id)) {
        if (!roots.has(row._id)) matches.classicOrForeignRows++
      }
    }
    const next = !page.isDone ? { tableIndex, cursor: page.continueCursor }
      : tableIndex + 1 < inventoryTables.length ? { tableIndex: tableIndex + 1, cursor: null } : null
    return { markerId, table, tableIndex, tableCount: inventoryTables.length, rowsChecked: page.page.length, matches, next }
  },
})

async function schedule(ctx: MutationCtx, marker: OwnedMarker, delay = 0) {
  await ctx.scheduler.runAfter(delay, internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId: marker.userId })
}

export async function startPilotRetirement(ctx: MutationCtx, marker: Marker, userId: string, reportRevokedAt?: number) {
  if (marker.userId !== userId) throw new Error('Pilot cleanup authority unavailable')
  if (marker.retirement) return
  await recordPilotEvidenceChange(ctx, userId)
  await scheduleReportCacheInvalidation(ctx, userId, reportRevokedAt)
  await ctx.db.patch(marker._id, { retirement: initial, retirementUpdatedAt: Date.now() })
  await schedule(ctx, { ...marker, userId })
}

export async function startNextAccountPilotRetirement(ctx: MutationCtx, userId: string) {
  const marker = await ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).first()
  if (marker) await startPilotRetirement(ctx, marker, userId)
  return !!marker
}

async function stage(ctx: MutationCtx, marker: OwnedMarker, table: TableNames, rowId: string) {
  const prior = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q =>
    q.eq('markerId', marker._id).eq('rowId', rowId)).first()
  if (prior) return false
  await ctx.db.insert('learnPilotRetirementRows', { markerId: marker._id, table, rowId, deleted: false })
  return true
}

function scopeMatches(ctx: MutationCtx, members: ReadonlySet<string | undefined>, table: TableNames, row: Doc<TableNames>) {
  if (members.has(row._id)) return true
  for (const target of retirementReferences(table, row)) {
    if (members.has(target.id) && isPilotScopedTable(target.table) && ctx.db.normalizeId(target.table as TableNames, target.id)) return true
  }
  return false
}

async function scan(ctx: MutationCtx, marker: OwnedMarker, state: Retirement): Promise<Retirement> {
  let { table, cursor, found } = state
  const membership = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => {
    const range = q.eq('markerId', marker._id)
    return state.memberAfter === undefined ? range : range.gt('rowId', state.memberAfter)
  }).take(membershipBatchSize + 1)
  const members = new Set([marker.folderId, marker.learningVoidId, marker.objectiveId,
    ...membership.slice(0, membershipBatchSize).map(row => row.rowId)])
  let paginated = false
  const db = ctx.db as GenericDatabaseReader<GenericDataModel>
  for (let checked = 0; checked < 24 && table < tables.length; checked++) {
    const entry = tables[table]!
    const owned = () => db.query(entry.table).withIndex(entry.index, q => q.eq('userId', marker.userId))
    if (!cursor && !await owned().first()) { table++; continue }
    if (paginated) break
    const page = await owned().paginate({ cursor, numItems: entry.table === 'learnMeasurementReportRows' ? largeRowBatchSize : batchSize, maximumBytesRead: scanBytes })
    paginated = true
    for (const candidate of page.page) {
      const row = candidate as Doc<TableNames>
      if (!('userId' in row) || row.userId !== marker.userId) throw new Error('Pilot cleanup ownership mismatch')
      if (entry.table === 'folders') {
        const folder = row as Doc<'folders'>
        const preference = folder.referenceScope
        if (preference && !members.has(folder._id)) {
          const folderIds = (preference.folderIds ?? []).filter(id => !members.has(id))
          const fileIds = (preference.fileIds ?? []).filter(id => !members.has(id))
          if (folderIds.length !== (preference.folderIds?.length ?? 0) || fileIds.length !== (preference.fileIds?.length ?? 0))
            await ctx.db.patch(folder._id, { referenceScope: { folderIds, fileIds } })
        }
      }
      if (!scopeMatches(ctx, members, entry.table, row)) continue
      if (await stage(ctx, marker, entry.table, row._id)) {
        members.add(row._id)
        found = true
        if (entry.table === 'learnMeasurementReportRows') {
          await invalidateMeasurementReportRun(ctx, (row as Doc<'learnMeasurementReportRows'>).reportRunId)
        }
      }
    }
    if (!page.isDone) return { ...state, table, cursor: page.continueCursor, found }
    cursor = null
    table++
  }
  if (table < tables.length) return { ...state, table, cursor, found }
  // Each pass uses a bounded membership slice even when a single row has thousands of references.
  if (membership.length > membershipBatchSize) return { ...initial, phase: state.phase, found, memberAfter: membership[membershipBatchSize - 1]!.rowId }
  if (found) return initial
  return { ...initial, phase: state.phase === 'verify' ? 'finish' : 'delete' }
}

async function queueCleanup(ctx: MutationCtx, marker: OwnedMarker, fields: Pick<Doc<'pendingCleanup'>, 'documentId' | 'kind' | 'r2Key'>) {
  await ctx.db.insert('pendingCleanup', { ...fields, pilotRetirementId: marker._id, userId: marker.userId, attempts: 0 })
}

async function remove(ctx: MutationCtx, marker: OwnedMarker, entry: Doc<'learnPilotRetirementRows'>) {
  const table = entry.table as TableNames
  const id = ctx.db.normalizeId(table, entry.rowId)
  if (!id) throw new Error('Pilot cleanup target unavailable')
  const row = await ctx.db.get(id)
  if (!row) return true
  if (!('userId' in row) || row.userId !== marker.userId) throw new Error('Pilot cleanup ownership mismatch')
  switch (table) {
    case 'quizQuestions': {
      const page = await ctx.db.query('attemptAnswers').withIndex('by_questionId', q =>
        q.eq('questionId', id as Id<'quizQuestions'>)).paginate({ cursor: entry.cursor ?? null, numItems: largeRowBatchSize, maximumBytesRead: scanBytes })
      for (const answer of page.page) {
        const attempt = await ctx.db.get(answer.attemptId)
        if (!attempt || attempt.userId === marker.userId) await ctx.db.delete(answer._id)
      }
      if (!page.isDone) {
        await ctx.db.patch(entry._id, { cursor: page.continueCursor })
        return false
      }
      break
    }
    case 'quizAttempts': {
      const answers = await ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', id as Id<'quizAttempts'>)).take(largeRowBatchSize)
      for (const answer of answers) await ctx.db.delete(answer._id)
      if (answers.length === largeRowBatchSize) return false
      break
    }
    case 'documents': {
      const document = row as Doc<'documents'>
      if (document.r2Key) await queueCleanup(ctx, marker, { kind: 'r2', documentId: id, r2Key: document.r2Key })
      if (document.status === 'success' || document.status === 'indexing')
        await queueCleanup(ctx, marker, { kind: 'ai-search', documentId: id, r2Key: document.r2Key })
      break
    }
    case 'audioOverviewAudioArtifacts': {
      const artifact = row as Doc<'audioOverviewAudioArtifacts'>
      if (artifact.status !== 'deleted')
        await queueCleanup(ctx, marker, { kind: 'r2', documentId: id, r2Key: artifact.objectKey })
      break
    }
    case 'learningThreadArtifacts': {
      const artifact = row as Doc<'learningThreadArtifacts'>
      if (artifact.r2ObjectKey && artifact.r2ObjectKey === await privateAdaptiveArtifactR2Key(marker.userId, artifact._id))
        await queueCleanup(ctx, marker, { kind: 'r2', documentId: id, r2Key: artifact.r2ObjectKey })
      break
    }
    case 'learnMeasurementReportFacts':
      await ctx.db.patch(row._id as Id<'learnMeasurementReportFacts'>, { learningVoidId: undefined, fact: { kind: 'scope_retired' } })
      return true
    case 'pendingCleanup':
      await ctx.db.patch(row._id as Id<'pendingCleanup'>, { pilotRetirementId: marker._id })
      return true
  }
  for (const target of referenceTargets(scopeFields(schema.tables[table].validator), row)) {
    if (target.table !== '_storage') continue
    const fileId = ctx.db.system.normalizeId('_storage', target.id)
    if (fileId && await ctx.db.system.get(fileId)) await ctx.storage.delete(fileId)
  }
  await ctx.db.delete(id)
  return true
}

export const runBatch = internalMutation({
  args: { markerId: v.id('learnPilotFolderTombstones'), userId: v.string() },
  handler: async (ctx, args) => {
    const marker = await ctx.db.get(args.markerId)
    if (!marker?.retirement || marker.userId !== args.userId) return
    const owned = { ...marker, userId: args.userId }
    await assertPilotCleanupAuthority(ctx, args)
    let state = marker.retirement
    let delay = 0
    if (state.phase === 'discover' || state.phase === 'verify') state = await scan(ctx, owned, state)
    else if (state.phase === 'delete') {
      const entries = await ctx.db.query('learnPilotRetirementRows')
        .withIndex('by_markerId_and_deleted', q => q.eq('markerId', marker._id).eq('deleted', false)).take(2)
      for (const entry of entries) {
        const complete = await remove(ctx, owned, entry)
        if (complete) await ctx.db.patch(entry._id, { deleted: true })
        if (!complete || entry.table === 'quizAttempts' || entry.table === 'quizQuestions') break
      }
      if (!entries.length) state = { ...initial, phase: 'verify' }
    } else {
      const pending = await ctx.db.query('pendingCleanup')
        .withIndex('by_pilotRetirementId', q => q.eq('pilotRetirementId', marker._id)).first()
      if (pending) {
        await ctx.scheduler.runAfter(0, internal.accountDeletion.drainPendingCleanup, { userId: args.userId })
        delay = 60_000
      } else {
        const entries = await ctx.db.query('learnPilotRetirementRows')
          .withIndex('by_markerId_and_deleted', q => q.eq('markerId', marker._id)).take(64)
        for (const entry of entries) await ctx.db.delete(entry._id)
        if (entries.length < 64) {
          await ctx.db.delete(marker._id)
          if (await ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', args.userId)).first())
            await ctx.scheduler.runAfter(0, internal.accountDeletion.runDeletionBatch, { userId: args.userId })
          return
        }
      }
    }
    await ctx.db.patch(marker._id, { retirement: state, retirementUpdatedAt: Date.now() })
    await schedule(ctx, owned, delay)
  },
})

export const resumeStale = internalMutation({
  args: {},
  handler: async (ctx) => {
    const stale = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_retirementUpdatedAt', q =>
      q.gt('retirementUpdatedAt', undefined).lt('retirementUpdatedAt', Date.now() - 5 * 60_000)).take(16)
    for (const marker of stale) if (marker.userId && marker.retirement) await schedule(ctx, { ...marker, userId: marker.userId })
  },
})

export const deleteVoid = mutation({
  args: { learningVoidId: v.id('learningVoids') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const marker = await pilotMarkerForOwner(ctx, userId, { learningVoidId: args.learningVoidId })
    if (!marker || marker.userId !== userId) throw new Error('Learning Void is unavailable')
    await startPilotRetirement(ctx, marker, userId)
    return null
  },
})
