import { assertStoredOrdinaryScope, hasStoredPilotScope, pilotMarkerForOwner } from './lib/learnV2PilotBoundary'
import { ConvexError, getDocumentSize, v } from 'convex/values'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import type { Id, Doc } from './_generated/dataModel'
import type { QueryCtx, MutationCtx } from './_generated/server'
import { internalMutation, mutation, pilotMutation, pilotQuery, query } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import { startPilotRetirement } from './lib/learnV2PilotRetirementStart'
import { enqueueDocumentCleanup } from './accountDeletion'
import {
  cancelActiveAudioOverviewTasksForFolders,
  cancelActiveAudioOverviewTasksWithDeadFolders,
} from './tasks'
import { DEFAULT_COLOR_KEY, isValidColorKey } from './folderPalette'
import { DEFAULT_ICON_KEY, isValidIconKey } from './folderIcons'
import { getOptionalAuthUserId, requireAuth } from './lib/auth'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { filterLiveFolders, getLiveFolder, isFolderAncestryLive } from './lib/folderAncestry'
import { revokeMeasurementReports } from './lib/learnV2MeasurementRetention'
import { observePilotTodayRouteLoss } from './lib/learnV2PilotDeliveryWindow'

const INLINE_MAX_FOLDERS = 16
const INLINE_MAX_DOCS = 5
const INLINE_MAX_DOC_BYTES = 4 * 1024 * 1024
const INLINE_MAX_AUDIO_ROOMS_PER_FOLDER = 100

const CASCADE_DISCOVER_BATCH_SIZE = 32
const CASCADE_DOC_BATCH_SIZE = 4
const CASCADE_DOC_BYTES_BUDGET = 4 * 1024 * 1024
const CASCADE_AUDIO_ROOM_BATCH_SIZE = 32
const CASCADE_CLEANUP_FOLDERS_PER_BATCH = 16
const CASCADE_MAX_QUEUE_ENTRIES_PER_BATCH = 16
const STALE_FOLDER_DELETION_JOB_MS = 15 * 60 * 1000

function normalizeName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 100) {
    throw new ConvexError('Folder name must be between 1 and 100 characters')
  }
  return trimmed
}

function normalizeDescription(description: string | undefined): string {
  const value = description ?? ''
  if (value.length > 280) {
    throw new ConvexError('Description must be 280 characters or fewer')
  }
  return value
}

function resolveColor(color: string | undefined): string {
  if (color === undefined) return DEFAULT_COLOR_KEY
  if (!isValidColorKey(color)) {
    throw new ConvexError(`Invalid color: ${color}`)
  }
  return color
}

function resolveIcon(icon: string | undefined): string {
  if (icon === undefined) return DEFAULT_ICON_KEY
  if (!isValidIconKey(icon)) {
    throw new ConvexError(`Invalid icon: ${icon}`)
  }
  return icon
}

export const listAllFolders = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []

    const folders = await ctx.db
      .query('folders')
      .withIndex('by_userId_and_pilotSpaceId', (q) => q.eq('userId', userId).eq('pilotSpaceId', undefined))
      .take(500)
    const live = await filterLiveFolders(ctx, userId, folders)
    if (folders.length < 500 || live.length >= 500) {
      return live
    }
    const expanded = await ctx.db
      .query('folders')
      .withIndex('by_userId_and_pilotSpaceId', (q) => q.eq('userId', userId).eq('pilotSpaceId', undefined))
      .take(2000)
    return (await filterLiveFolders(ctx, userId, expanded)).slice(0, 500)
  },
})

export const listTopLevelFolders = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []

    return await ctx.db.query('folders').withIndex('by_userId_and_parentId_and_pilotSpaceId', q =>
      q.eq('userId', userId).eq('parentId', undefined).eq('pilotSpaceId', undefined)).order('desc').take(50)
  },
})

export const createFolder = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    icon: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const name = normalizeName(args.name)
    const description = normalizeDescription(args.description)
    const color = resolveColor(args.color)
    const icon = resolveIcon(args.icon)

    return await ctx.db.insert('folders', {
      userId,
      name,
      parentId: undefined,
      documentCount: 0,
      updatedAt: Date.now(),
      description,
      color,
      icon,
    })
  },
})

export const createSubfolder = mutation({
  args: {
    name: v.string(),
    parentId: v.id('folders'),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    icon: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const name = normalizeName(args.name)
    const description = normalizeDescription(args.description)
    const color = resolveColor(args.color)
    const icon = resolveIcon(args.icon)

    const parent = await ctx.db.get(args.parentId)
    if (!parent || parent.userId !== userId) {
      throw new Error('Parent folder not found')
    }

    let depth = 1
    let current: Id<'folders'> | undefined = parent.parentId
    const seen = new Set<string>([String(parent._id)])
    while (current) {
      if (seen.has(String(current))) {
        throw new Error('Parent folder not found')
      }
      seen.add(String(current))
      depth++
      const ancestor = await ctx.db.get(current)
      if (!ancestor || ancestor.userId !== userId) {
        throw new Error('Parent folder not found')
      }
      current = ancestor.parentId
    }

    if (depth >= 3) {
      throw new Error('Maximum folder depth (3 levels) reached')
    }

    return await ctx.db.insert('folders', {
      userId,
      name,
      parentId: args.parentId,
      documentCount: 0,
      updatedAt: Date.now(),
      description,
      color,
      icon,
    })
  },
})

export const listChildFolders = query({
  args: { parentId: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []
    if (!(await getLiveFolder(ctx, userId, args.parentId))) return []

    return await ctx.db
      .query('folders')
      .withIndex('by_userId_and_parentId', (q) =>
        q.eq('userId', userId).eq('parentId', args.parentId),
      )
      .take(100)
  },
})

export const getFolder = query({
  args: { id: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null

    return await getLiveFolder(ctx, userId, args.id)
  },
})

async function collectDescendants(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  folderId: Id<'folders'>,
  maximumRows?: number,
): Promise<Doc<'folders'>[]> {
  const query = ctx.db
    .query('folders')
    .withIndex('by_userId_and_parentId', (q) =>
      q.eq('userId', userId).eq('parentId', folderId),
    )
  const children = maximumRows === undefined ? await query.collect() : await query.take(maximumRows)
  const all = [...children]
  for (const child of children) {
    all.push(...(await collectDescendants(ctx, userId, child._id, maximumRows)))
  }
  return all
}

async function getFolderDocumentStats(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  folderId: Id<'folders'>,
) {
  const directDocs = await ctx.db
    .query('documents')
    .withIndex('by_userId_and_folderId', (q) =>
      q.eq('userId', userId).eq('folderId', folderId),
    )
    .collect()
  const successfulDirectDocs = directDocs.filter(doc => doc.status === 'success')

  const descendants = await collectDescendants(ctx, userId, folderId)
  let descendantFileCount = successfulDirectDocs.length

  for (const descendant of descendants) {
    const docs = await ctx.db
      .query('documents')
      .withIndex('by_userId_and_folderId', (q) =>
        q.eq('userId', userId).eq('folderId', descendant._id),
      )
      .collect()
    descendantFileCount += docs.filter(doc => doc.status === 'success').length
  }

  return {
    fileCount: successfulDirectDocs.length,
    descendantFileCount,
    hasChildren: descendants.length > 0,
  }
}

export const renameFolder = mutation({
  args: { id: v.id('folders'), name: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const folder = await getLiveFolder(ctx, userId, args.id)
    if (!folder) throw new Error('Folder not found')

    const name = normalizeName(args.name)

    await ctx.db.patch(args.id, { name, updatedAt: Date.now() })
  },
})

export const updateFolder = mutation({
  args: {
    id: v.id('folders'),
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    icon: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const folder = await getLiveFolder(ctx, userId, args.id)
    if (!folder) throw new Error('Folder not found')

    const patch: Partial<Doc<'folders'>> = { updatedAt: Date.now() }

    if (args.name !== undefined) patch.name = normalizeName(args.name)
    if (args.description !== undefined) patch.description = normalizeDescription(args.description)
    if (args.color !== undefined) {
      if (!isValidColorKey(args.color)) {
        throw new ConvexError(`Invalid color: ${args.color}`)
      }
      patch.color = args.color
    }
    if (args.icon !== undefined) {
      if (!isValidIconKey(args.icon)) {
        throw new ConvexError(`Invalid icon: ${args.icon}`)
      }
      patch.icon = args.icon
    }

    await ctx.db.patch(args.id, patch)
  },
})

export const setPreferredMainPane = mutation({
  args: {
    folderId: v.id('folders'),
    pane: v.union(v.literal('chat'), v.literal('podcast')),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const folder = await getLiveFolder(ctx, userId, args.folderId)
    if (!folder) throw new Error('Folder not found')
    await ctx.db.patch(args.folderId, { preferredMainPane: args.pane, updatedAt: Date.now() })
    return { pane: args.pane }
  },
})

export const setReferenceScope = pilotMutation({
  args: {
    folderId: v.id('folders'),
    scope: v.optional(v.object({
      folderIds: v.optional(v.array(v.id('folders'))),
      fileIds: v.optional(v.array(v.id('documents'))),
    })),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const folder = await getLiveFolder(ctx, userId, args.folderId)
    if (!folder) throw new Error('Folder not found')
    assertStoredOrdinaryScope(folder)

    const ownedFolderIds: Id<'folders'>[] = []
    const ownedFileIds: Id<'documents'>[] = []

    if (args.scope) {
      for (const fid of args.scope.folderIds ?? []) {
        const f = await getLiveFolder(ctx, userId, fid)
        if (f) { assertStoredOrdinaryScope(f); ownedFolderIds.push(fid) }
      }
      for (const did of args.scope.fileIds ?? []) {
        const d = await ctx.db.get(did)
        if (d && d.userId === userId) {
          assertStoredOrdinaryScope(d)
          const docFolder = await getLiveFolder(ctx, userId, d.folderId)
          if (docFolder) { assertStoredOrdinaryScope(docFolder); ownedFileIds.push(did) }
        }
      }
    }

    const nothingSelected = ownedFolderIds.length === 0 && ownedFileIds.length === 0

    await ctx.db.patch(args.folderId, {
      referenceScope: nothingSelected
        ? undefined
        : { folderIds: ownedFolderIds, fileIds: ownedFileIds },
      updatedAt: Date.now(),
    })
    return { cleared: nothingSelected }
  },
})

async function collectDescendantsBounded(
  ctx: MutationCtx,
  userId: string,
  rootId: Id<'folders'>,
  maxTotalFolders: number,
): Promise<{ descendants: Doc<'folders'>[], overflow: boolean }> {
  const descendants: Doc<'folders'>[] = []
  const visited = new Set<string>([String(rootId)])
  const queue: Id<'folders'>[] = [rootId]

  while (queue.length > 0) {
    const parentId = queue.shift()!
    const remaining = maxTotalFolders - (descendants.length + 1)
    const children = await ctx.db
      .query('folders')
      .withIndex('by_userId_and_parentId', (q) =>
        q.eq('userId', userId).eq('parentId', parentId),
      )
      .take(remaining + 1)

    if (children.length > remaining) {
      return { descendants, overflow: true }
    }

    for (const child of children) {
      const key = String(child._id)
      if (visited.has(key)) continue
      visited.add(key)
      descendants.push(child)
      queue.push(child._id)
    }
  }

  return { descendants, overflow: false }
}

async function deleteSingleFolderDocument(
  ctx: MutationCtx,
  userId: string,
  doc: Doc<'documents'>,
): Promise<boolean> {
  const { r2Enqueued, aiSearchEnqueued } = await enqueueDocumentCleanup(ctx, {
    userId,
    documentId: String(doc._id),
    status: doc.status,
    r2Key: doc.r2Key,
  })

  if (doc.fileId) {
    try {
      await ctx.storage.delete(doc.fileId)
    } catch {
      // best-effort; blob may already be gone
    }
  }
  await ctx.scheduler.runAfter(0, internal.learnV2Retention.purgeFolderDocumentSources, {
    userId,
    documentId: doc._id,
    reportRevokedAt: null,
  })
  await ctx.scheduler.runAfter(0, internal.learnV2Retention.purgeFolderDocumentManifestHeaders, {
    userId,
    documentId: doc._id,
  })
  await ctx.db.delete(doc._id)
  return r2Enqueued || aiSearchEnqueued
}

async function startBoundedFolderDeletion(
  ctx: MutationCtx,
  userId: string,
  rootFolderId: Id<'folders'>,
) {
  const now = Date.now()
  const reportRevokedAt = await revokeMeasurementReports(
    ctx,
    userId,
    [rootFolderId],
    { kind: 'unbounded' },
    LEARN_MEASUREMENT_CAPABILITIES.responses ? () => observePilotTodayRouteLoss(ctx, userId) : undefined,
  )
  await ctx.db.delete(rootFolderId)
  await cancelActiveAudioOverviewTasksWithDeadFolders(ctx, userId)

  const jobId = await ctx.db.insert('folderDeletionJobs', {
    userId,
    rootFolderId,
    status: 'active',
    generation: 1,
    reportRevokedAt,
    anyCleanupEnqueued: false,
    deletedFolders: 1,
    deletedDocuments: 0,
    createdAt: now,
    updatedAt: now,
  })

  await ctx.db.insert('folderDeletionQueue', {
    jobId,
    userId,
    folderId: rootFolderId,
    stage: 'discover',
    updatedAt: now,
  })

  await ctx.scheduler.runAfter(0, internal.folders.runFolderDeletionBatch, {
    jobId,
    generation: 1,
  })

  return { deletedFolders: 1, deletedDocuments: 0, pending: true as const }
}

export const deleteFolder = pilotMutation({
  args: { id: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const folder = await ctx.db.get(args.id)
    const marker = !folder || hasStoredPilotScope(folder) ? await pilotMarkerForOwner(ctx, userId, { folderId: args.id }) : null
    if (marker) {
      if (marker.userId !== userId) throw new Error('Folder not found')
      await startPilotRetirement(ctx, marker, userId)
      return { deletedFolders: 1, deletedDocuments: 0 }
    }
    if (!folder || !(await isFolderAncestryLive(ctx, userId, folder))) throw new Error('Folder not found')

    const { descendants, overflow: folderOverflow } = await collectDescendantsBounded(
      ctx,
      userId,
      args.id,
      INLINE_MAX_FOLDERS,
    )
    if (folderOverflow) {
      return await startBoundedFolderDeletion(ctx, userId, args.id)
    }

    const folderIds: Id<'folders'>[] = [...descendants.map((d) => d._id), args.id]
    const docsByFolder = new Map<Id<'folders'>, Doc<'documents'>[]>()
    let scannedDocCount = 0
    let scannedDocBytes = 0
    let docOverflow = false

    for (const folderId of folderIds) {
      const remainingDocs = INLINE_MAX_DOCS - scannedDocCount
      const docs = await ctx.db
        .query('documents')
        .withIndex('by_folderId', (q) => q.eq('folderId', folderId))
        .take(remainingDocs + 1)

      if (docs.length > remainingDocs) {
        docOverflow = true
        break
      }

      const ownedDocs: Doc<'documents'>[] = []
      for (const doc of docs) {
        scannedDocCount++
        scannedDocBytes += getDocumentSize(doc)
        if (scannedDocBytes > INLINE_MAX_DOC_BYTES) {
          docOverflow = true
          break
        }
        if (doc.userId === userId) {
          ownedDocs.push(doc)
        }
      }
      if (docOverflow) break
      docsByFolder.set(folderId, ownedDocs)
    }

    if (docOverflow) {
      return await startBoundedFolderDeletion(ctx, userId, args.id)
    }

    const documentIds: Id<'documents'>[] = []
    for (const folderId of folderIds) {
      for (const doc of docsByFolder.get(folderId) ?? []) {
        documentIds.push(doc._id)
      }
    }
    const reportRevokedAt = await revokeMeasurementReports(
      ctx,
      userId,
      documentIds.length ? [...folderIds, ...documentIds] : folderIds,
      { kind: 'folders', folderIds, documentIds },
      LEARN_MEASUREMENT_CAPABILITIES.responses ? () => observePilotTodayRouteLoss(ctx, userId) : undefined,
    )

    await cancelActiveAudioOverviewTasksForFolders(
      ctx,
      userId,
      new Set(folderIds.map(String)),
    )

    let deletedDocuments = 0
    let anyCleanupEnqueued = false

    for (const folderId of folderIds) {
      const docs = docsByFolder.get(folderId) ?? []
      for (const doc of docs) {
        if (await deleteSingleFolderDocument(ctx, userId, doc)) {
          anyCleanupEnqueued = true
        }
        deletedDocuments++
      }
    }

    for (let i = descendants.length - 1; i >= 0; i--) {
      await ctx.db.delete(descendants[i]!._id)
    }
    await ctx.db.delete(args.id)
    await ctx.scheduler.runAfter(0, internal.learnAdaptiveContributionRetention.purgeUnavailableContributions, { userId })

    const overflowRoomFolderIds: Id<'folders'>[] = []
    for (const folderId of folderIds) {
      // The folder is already gone, so V2's public commands reject the
      // aggregate immediately. Its bounded foundational cleanup continues
      // independently and never broadens the established V1 cascade.
      await ctx.scheduler.runAfter(0, internal.learnV2Retention.deleteFolderFoundation, {
        userId,
        folderId,
        reportRevokedAt: folderId === args.id ? reportRevokedAt : null,
      })
      await ctx.scheduler.runAfter(0, internal.learnV2Retention.purgeFolderManifestFolder, {
        userId,
        folderId,
        reportRevokedAt: null,
      })
      await ctx.scheduler.runAfter(0, internal.audioOverviews.deleteFolderOverviews, {
        folderId,
        userId,
        cursor: null,
      })
      const audioRooms = await ctx.db
        .query('audioOverviewRooms')
        .withIndex('by_userId_and_folderId', q => q.eq('userId', userId).eq('folderId', folderId))
        .take(INLINE_MAX_AUDIO_ROOMS_PER_FOLDER)
      for (const room of audioRooms) await ctx.db.delete(room._id)
      if (audioRooms.length === INLINE_MAX_AUDIO_ROOMS_PER_FOLDER) {
        overflowRoomFolderIds.push(folderId)
      }
    }

    if (overflowRoomFolderIds.length > 0) {
      const now = Date.now()
      const jobId = await ctx.db.insert('folderDeletionJobs', {
        userId,
        rootFolderId: args.id,
        status: 'active',
        generation: 1,
        reportRevokedAt: null,
        anyCleanupEnqueued: false,
        deletedFolders: descendants.length + 1,
        deletedDocuments,
        createdAt: now,
        updatedAt: now,
      })
      for (const folderId of overflowRoomFolderIds) {
        await ctx.db.insert('folderDeletionQueue', {
          jobId,
          userId,
          folderId,
          stage: 'audioRooms',
          skipCleanup: true,
          updatedAt: now,
        })
      }
      await ctx.scheduler.runAfter(0, internal.folders.runFolderDeletionBatch, {
        jobId,
        generation: 1,
      })
    }

    if (anyCleanupEnqueued) {
      await ctx.scheduler.runAfter(0, internal.accountDeletion.drainPendingCleanup, { userId })
    }

    return { deletedFolders: descendants.length + 1, deletedDocuments }
  },
})

export const runFolderDeletionBatch = internalMutation({
  args: {
    jobId: v.id('folderDeletionJobs'),
    generation: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId)
    if (!job || job.status !== 'active') {
      return { state: 'complete' as const }
    }
    if (args.generation !== undefined && args.generation !== job.generation) {
      return { state: 'stale' as const }
    }

    const now = Date.now()
    const nextGeneration = job.generation + 1

    if (await hasAccountDeletionTombstone(ctx, job.userId)) {
      const queueRows = await ctx.db
        .query('folderDeletionQueue')
        .withIndex('by_jobId_and_stage', (q) => q.eq('jobId', job._id))
        .take(CASCADE_DISCOVER_BATCH_SIZE)
      for (const row of queueRows) {
        await ctx.db.delete(row._id)
      }
      if (queueRows.length === CASCADE_DISCOVER_BATCH_SIZE) {
        await ctx.db.patch(job._id, { generation: nextGeneration, updatedAt: now })
        await ctx.scheduler.runAfter(0, internal.folders.runFolderDeletionBatch, {
          jobId: job._id,
          generation: nextGeneration,
        })
        return { state: 'delegating' as const }
      }
      await ctx.db.delete(job._id)
      return { state: 'delegated' as const }
    }

    const entries = await ctx.db
      .query('folderDeletionQueue')
      .withIndex('by_jobId_and_stage', (q) => q.eq('jobId', job._id))
      .take(CASCADE_MAX_QUEUE_ENTRIES_PER_BATCH)

    if (entries.length === 0) {
      await ctx.scheduler.runAfter(0, internal.learnAdaptiveContributionRetention.purgeUnavailableContributions, {
        userId: job.userId,
      })
      if (job.anyCleanupEnqueued) {
        await ctx.scheduler.runAfter(0, internal.accountDeletion.drainPendingCleanup, {
          userId: job.userId,
        })
      }
      await ctx.db.delete(job._id)
      return {
        state: 'complete' as const,
        deletedFolders: job.deletedFolders,
        deletedDocuments: job.deletedDocuments,
      }
    }

    let discoveredFolders = 0
    let deletedDocs = 0
    let docBytesProcessed = 0
    let deletedRooms = 0
    let cleanedFolders = 0
    let anyCleanupEnqueued = job.anyCleanupEnqueued
    let reportRevokedAt = job.reportRevokedAt ?? null
    const foldersNeedingTaskCancel: Id<'folders'>[] = []
    const descendantIdsForRevocation: Id<'folders'>[] = []

    for (const entry of entries) {
      if (entry.userId !== job.userId) {
        throw new Error('Folder deletion queue ownership mismatch')
      }

      let stage = entry.stage
      let entryDeleted = false
      let entryTouched = false

      if (stage === 'discover') {
        const remainingDiscover = CASCADE_DISCOVER_BATCH_SIZE - discoveredFolders
        if (remainingDiscover <= 0) break

        const existingFolder = await ctx.db.get(entry.folderId)
        if (existingFolder && existingFolder.userId === job.userId) {
          await ctx.db.delete(existingFolder._id)
        }

        const children = await ctx.db
          .query('folders')
          .withIndex('by_userId_and_parentId', (q) =>
            q.eq('userId', job.userId).eq('parentId', entry.folderId),
          )
          .take(remainingDiscover)

        for (const child of children) {
          const alreadyQueued = await ctx.db
            .query('folderDeletionQueue')
            .withIndex('by_jobId_and_folderId', (q) =>
              q.eq('jobId', job._id).eq('folderId', child._id),
            )
            .unique()
          if (!alreadyQueued) {
            await ctx.db.insert('folderDeletionQueue', {
              jobId: job._id,
              userId: job.userId,
              folderId: child._id,
              stage: 'discover',
              updatedAt: now,
            })
          }
          await ctx.db.delete(child._id)
          descendantIdsForRevocation.push(child._id)
          foldersNeedingTaskCancel.push(child._id)
          discoveredFolders++
          entryTouched = true
        }

        if (children.length === remainingDiscover) {
          if (entryTouched) {
            await ctx.db.patch(entry._id, { updatedAt: now })
          }
          break
        }

        stage = 'documents'
        entryTouched = true
      }

      if (stage === 'documents') {
        const remainingDocs = CASCADE_DOC_BATCH_SIZE - deletedDocs
        if (remainingDocs <= 0 || docBytesProcessed >= CASCADE_DOC_BYTES_BUDGET) {
          if (entryTouched) {
            await ctx.db.patch(entry._id, { stage, updatedAt: now })
          }
          break
        }

        const docs = await ctx.db
          .query('documents')
          .withIndex('by_userId_and_folderId', (q) =>
            q.eq('userId', job.userId).eq('folderId', entry.folderId),
          )
          .take(remainingDocs)

        let stoppedMidFolder = false
        for (const doc of docs) {
          const docBytes = getDocumentSize(doc)
          if (deletedDocs > 0 && docBytesProcessed + docBytes > CASCADE_DOC_BYTES_BUDGET) {
            stoppedMidFolder = true
            break
          }
          if (await deleteSingleFolderDocument(ctx, job.userId, doc)) {
            anyCleanupEnqueued = true
          }
          deletedDocs++
          docBytesProcessed += docBytes
          entryTouched = true
        }

        if (stoppedMidFolder || docs.length === remainingDocs) {
          if (entryTouched || stage !== entry.stage) {
            await ctx.db.patch(entry._id, { stage, updatedAt: now })
          }
          break
        }

        stage = 'audioRooms'
        entryTouched = true
      }

      if (stage === 'audioRooms') {
        const remainingRooms = CASCADE_AUDIO_ROOM_BATCH_SIZE - deletedRooms
        if (remainingRooms <= 0) {
          if (entryTouched || stage !== entry.stage) {
            await ctx.db.patch(entry._id, { stage, updatedAt: now })
          }
          break
        }

        const rooms = await ctx.db
          .query('audioOverviewRooms')
          .withIndex('by_userId_and_folderId', (q) =>
            q.eq('userId', job.userId).eq('folderId', entry.folderId),
          )
          .take(remainingRooms)

        for (const room of rooms) {
          await ctx.db.delete(room._id)
          deletedRooms++
          entryTouched = true
        }

        if (rooms.length === remainingRooms) {
          if (entryTouched || stage !== entry.stage) {
            await ctx.db.patch(entry._id, { stage, updatedAt: now })
          }
          break
        }

        if (entry.skipCleanup) {
          await ctx.db.delete(entry._id)
          continue
        }

        stage = 'cleanup'
        entryTouched = true
      }

      if (stage === 'cleanup') {
        if (cleanedFolders >= CASCADE_CLEANUP_FOLDERS_PER_BATCH) {
          if (entryTouched || stage !== entry.stage) {
            await ctx.db.patch(entry._id, { stage, updatedAt: now })
          }
          break
        }

        foldersNeedingTaskCancel.push(entry.folderId)

        const folderReportRevokedAt = entry.folderId === job.rootFolderId
          ? reportRevokedAt
          : null
        if (entry.folderId === job.rootFolderId) {
          reportRevokedAt = null
        }

        await ctx.scheduler.runAfter(0, internal.learnV2Retention.deleteFolderFoundation, {
          userId: job.userId,
          folderId: entry.folderId,
          reportRevokedAt: folderReportRevokedAt,
        })
        await ctx.scheduler.runAfter(0, internal.learnV2Retention.purgeFolderManifestFolder, {
          userId: job.userId,
          folderId: entry.folderId,
          reportRevokedAt: null,
        })
        await ctx.scheduler.runAfter(0, internal.audioOverviews.deleteFolderOverviews, {
          folderId: entry.folderId,
          userId: job.userId,
          cursor: null,
        })

        await ctx.db.delete(entry._id)
        entryDeleted = true
        cleanedFolders++
      }

      if (!entryDeleted && (entryTouched || stage !== entry.stage)) {
        await ctx.db.patch(entry._id, { stage, updatedAt: now })
      }
    }

    if (descendantIdsForRevocation.length > 0) {
      const revoked = await revokeMeasurementReports(ctx, job.userId, descendantIdsForRevocation, { kind: 'unbounded' })
      if (revoked !== null) {
        await ctx.scheduler.runAfter(0, internal.learnV2Retention.invalidateReportRows, {
          userId: job.userId,
          revokedAt: revoked,
        })
      }
    }

    if (foldersNeedingTaskCancel.length > 0) {
      await cancelActiveAudioOverviewTasksForFolders(
        ctx,
        job.userId,
        new Set(foldersNeedingTaskCancel.map(String)),
      )
    }

    await ctx.db.patch(job._id, {
      generation: nextGeneration,
      reportRevokedAt,
      anyCleanupEnqueued,
      deletedFolders: job.deletedFolders + discoveredFolders,
      deletedDocuments: job.deletedDocuments + deletedDocs,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(0, internal.folders.runFolderDeletionBatch, {
      jobId: job._id,
      generation: nextGeneration,
    })

    return {
      state: 'running' as const,
      discoveredFolders,
      deletedDocs,
      cleanedFolders,
    }
  },
})

export const resumeStaleFolderDeletionJobs = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const stale = await ctx.db
      .query('folderDeletionJobs')
      .withIndex('by_status_and_updatedAt', (q) =>
        q.eq('status', 'active').lt('updatedAt', now - STALE_FOLDER_DELETION_JOB_MS),
      )
      .take(25)
    for (const job of stale) {
      const nextGeneration = job.generation + 1
      await ctx.db.patch(job._id, {
        generation: nextGeneration,
        updatedAt: now,
      })
      await ctx.scheduler.runAfter(0, internal.folders.runFolderDeletionBatch, {
        jobId: job._id,
        generation: nextGeneration,
      })
    }
    return { resumed: stale.length }
  },
})

export const listSubtree = query({
  args: { folderId: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return { subfolders: [], files: [] }
    const root = await getLiveFolder(ctx, userId, args.folderId)
    if (!root) return { subfolders: [], files: [] }

    const children = await ctx.db
      .query('folders')
      .withIndex('by_userId_and_parentId', (q) =>
        q.eq('userId', userId).eq('parentId', args.folderId),
      )
      .take(200)

    const subfolders = []
    for (const child of children) {
      const stats = await getFolderDocumentStats(ctx, userId, child._id)
      subfolders.push({
        id: child._id,
        name: child.name,
        color: child.color,
        icon: child.icon,
        fileCount: stats.fileCount,
        descendantFileCount: stats.descendantFileCount,
        hasChildren: stats.hasChildren,
      })
    }

    const docs = await ctx.db
      .query('documents')
      .withIndex('by_userId_and_folderId', (q) =>
        q.eq('userId', userId).eq('folderId', args.folderId),
      )
      .take(500)

    const files = docs
      .filter((d) => d.status === 'success')
      .map((d) => ({
        id: d._id,
        filename: d.filename,
        fileSize: d.fileSize,
      }))

    return { subfolders, files }
  },
})

export const searchScopeItems = query({
  args: {
    rootFolderId: v.id('folders'),
    search: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return { folders: [], files: [] }
    const root = await getLiveFolder(ctx, userId, args.rootFolderId)
    if (!root) return { folders: [], files: [] }

    const descendants = await collectDescendants(ctx, userId, args.rootFolderId)
    const descendantIds: Id<'folders'>[] = [args.rootFolderId, ...descendants.map(folder => folder._id)]

    const rootStats = await getFolderDocumentStats(ctx, userId, args.rootFolderId)
    const folders = [{
      id: args.rootFolderId,
      name: root.name,
      parentId: undefined as string | undefined,
      color: root.color,
      icon: root.icon,
      fileCount: rootStats.fileCount,
      descendantFileCount: rootStats.descendantFileCount,
      hasChildren: rootStats.hasChildren || descendants.length > 0,
    }]
    for (const folder of descendants) {
      const stats = await getFolderDocumentStats(ctx, userId, folder._id)
      folders.push({
        id: folder._id,
        name: folder.name,
        parentId: (folder.parentId ?? args.rootFolderId) as string | undefined,
        color: folder.color,
        icon: folder.icon,
        fileCount: stats.fileCount,
        descendantFileCount: stats.descendantFileCount,
        hasChildren: stats.hasChildren,
      })
      if (folders.length >= 20) break
    }

    const files = []
    for (const fId of descendantIds) {
      const docs = await ctx.db
        .query('documents')
        .withIndex('by_userId_and_folderId', (q) =>
          q.eq('userId', userId).eq('folderId', fId),
        )
        .take(200)

      for (const doc of docs) {
        if (doc.status !== 'success') continue
        files.push({
          id: doc._id,
          folderId: fId as string,
          filename: doc.filename,
          fileSize: doc.fileSize,
        })
        if (files.length >= 50) break
      }

      if (files.length >= 50) break
    }

    return { folders, files }
  },
})

export const resolveScope = pilotQuery({
  args: {
    folderIds: v.optional(v.array(v.id('folders'))),
    fileIds: v.optional(v.array(v.id('documents'))),
    rootFolderId: v.optional(v.id('folders')),
  },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return { documentIds: [], documents: [], ownedFolderIds: [] }
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const documents = new Map<string, { id: Id<'documents'>, folderId: Id<'folders'>, filename: string, r2Key?: string }>()
      const ownedFolderIds: Id<'folders'>[] = []
      const checkedFolders = new Set<Id<'folders'>>()
      const add = (doc: Doc<'documents'>) => {
        assertStoredOrdinaryScope(doc)
        if (doc.status === 'success') documents.set(doc._id, { id: doc._id, folderId: doc.folderId, filename: doc.filename, r2Key: doc.r2Key })
      }
      for (const folderId of args.folderIds ?? []) {
        const folder = await getLiveFolder(ctx, userId, folderId)
        if (!folder) continue
        assertStoredOrdinaryScope(folder)
        ownedFolderIds.push(folderId)
        const descendants = await collectDescendants(ctx, userId, folderId)
        for (const child of descendants) assertStoredOrdinaryScope(child)
        for (const id of [folderId, ...descendants.map(row => row._id)]) {
          checkedFolders.add(id)
          const rows = await ctx.db.query('documents').withIndex('by_userId_and_folderId', q => q.eq('userId', userId).eq('folderId', id)).collect()
          for (const row of rows) add(row)
        }
      }
      const uncheckedFolders = new Set<Id<'folders'>>()
      if (args.rootFolderId && !checkedFolders.has(args.rootFolderId)) uncheckedFolders.add(args.rootFolderId)
      for (const id of args.fileIds ?? []) {
        const doc = await ctx.db.get(id)
        if (doc?.userId !== userId) continue
        assertStoredOrdinaryScope(doc)
        const docFolder = await getLiveFolder(ctx, userId, doc.folderId)
        if (docFolder) { assertStoredOrdinaryScope(docFolder); add(doc) }
      }
      return { documentIds: [...documents.keys()], documents: [...documents.values()], ownedFolderIds,
        ...(uncheckedFolders.size ? { uncheckedFolderIds: [...uncheckedFolders] } : {}) }
    }
    if ((args.folderIds?.length ?? 0) + (args.fileIds?.length ?? 0) > 64) throw new Error('Teaching input is unavailable')
    const documentIds = new Set<string>()
    const documents = new Map<string, {
      id: Id<'documents'>
      folderId: Id<'folders'>
      filename: string
      r2Key?: string
    }>()
    const ownedFolderIds: Id<'folders'>[] = []

    const pending: Id<'folders'>[] = []
    const visited = new Set<string>()
    let inspectedDocuments = 0
    for (const folderId of args.folderIds ?? []) {
      const folder = await getLiveFolder(ctx, userId, folderId)
      if (!folder) continue
      assertStoredOrdinaryScope(folder)
      ownedFolderIds.push(folderId)
      if (!visited.has(folderId)) { visited.add(folderId); pending.push(folderId) }
    }
    while (pending.length) {
      const folderId = pending.shift()!
      const docs = await ctx.db.query('documents').withIndex('by_userId_and_folderId', q => q.eq('userId', userId).eq('folderId', folderId))
        .take(65 - inspectedDocuments)
      inspectedDocuments += docs.length
      if (inspectedDocuments > 64) throw new Error('Teaching input is unavailable')
      for (const doc of docs) {
        assertStoredOrdinaryScope(doc)
        if (doc.status !== 'success') continue
        documentIds.add(doc._id)
        documents.set(doc._id, { id: doc._id, folderId: doc.folderId, filename: doc.filename, r2Key: doc.r2Key })
      }
      const children = await ctx.db.query('folders').withIndex('by_userId_and_parentId', q => q.eq('userId', userId).eq('parentId', folderId)).take(65)
      if (children.length > 64) throw new Error('Teaching input is unavailable')
      for (const child of children) {
        assertStoredOrdinaryScope(child)
        if (visited.has(child._id)) continue
        visited.add(child._id)
        if (visited.size > 64) throw new Error('Teaching input is unavailable')
        pending.push(child._id)
      }
    }

    for (const fileId of args.fileIds ?? []) {
      if (documentIds.has(fileId)) continue
      const doc = await ctx.db.get(fileId)
      if (!doc || doc.userId !== userId) continue
      assertStoredOrdinaryScope(doc)
      if (doc.status !== 'success') continue
      const docFolder = await getLiveFolder(ctx, userId, doc.folderId)
      if (!docFolder) continue
      assertStoredOrdinaryScope(docFolder)
      if (++inspectedDocuments > 64) throw new Error('Teaching input is unavailable')
      const key = doc._id as unknown as string
      documentIds.add(key)
      documents.set(key, {
        id: doc._id,
        folderId: doc.folderId,
        filename: doc.filename,
        r2Key: doc.r2Key,
      })
    }

    return { documentIds: [...documentIds], documents: [...documents.values()], ownedFolderIds }
  },
})

export const getFolderDescendantCounts = query({
  args: { id: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const folder = await getLiveFolder(ctx, userId, args.id)
    if (!folder) return null

    const descendants = await collectDescendants(ctx, userId, args.id)

    let documentCount = folder.documentCount ?? 0
    for (const d of descendants) {
      documentCount += d.documentCount ?? 0
    }

    return { subfolderCount: descendants.length, documentCount }
  },
})

export const backfillFolderDefaults = internalMutation({
  args: {},
  handler: async (ctx) => {
    const folders = await ctx.db.query('folders').take(2000)
    let patched = 0
    for (const folder of folders) {
      const patch: Partial<Doc<'folders'>> = {}
      if (folder.color === undefined) patch.color = DEFAULT_COLOR_KEY
      if (folder.icon === undefined) patch.icon = DEFAULT_ICON_KEY
      if (folder.description === undefined) patch.description = ''
      if (Object.keys(patch).length > 0) {
        await ctx.db.patch(folder._id, patch)
        patched++
      }
    }
    return { patched }
  },
})
