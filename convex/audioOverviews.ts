import { startPilotRetirement } from './lib/learnV2PilotRetirementStart'
import { assertPilotGenerationAllowed, assertStoredOrdinaryScope, hasStoredPilotScope, isRetiringPilot, pilotMarker } from './lib/learnV2PilotBoundary'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { assertAudioTeaching } from './lib/learnV2AssessmentLineage'
import { defineTeachingRead } from './lib/learnV2TeachingReads'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, mutation, pilotInternalMutation as cleanupMutation, query } from './lib/pilotSpaceFunctions'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { getOptionalAuthUserId, requireAuth } from './lib/auth'
import { getLiveFolder } from './lib/folderAncestry'
import { releaseUploadOwnership } from './audioOverviewUploads'
import { stageV2OverviewDeletion } from './audioOverviewV2'
import { rejectLegacyAudioOverviewWrite } from './lib/audioOverviewLegacyBoundary'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'

const speakerValidator = v.union(v.literal('host_a'), v.literal('host_b'))

const turnInputValidator = v.object({
  speaker: speakerValidator,
  text: v.string(),
  audioFileId: v.id('_storage'),
  uploadClaimId: v.id('audioOverviewUploadClaims'),
  durationMs: v.number(),
  sourceIndex: v.optional(v.number()),
  wordTimings: v.optional(v.array(
    v.object({
      word: v.string(),
      start: v.number(),
      end: v.number(),
    }),
  )),
})

const voiceProfileValidator = v.object({
  hostA: v.string(),
  hostB: v.string(),
})

const preferencesValidator = v.object({
  lengthMinutes: v.number(),
  complexity: v.union(v.literal('beginner'), v.literal('expert')),
})

export const createWithTurns = mutation({
  args: {
    folderId: v.id('folders'),
    taskId: v.optional(v.id('tasks')),
    title: v.string(),
    model: v.optional(v.string()),
    turns: v.array(turnInputValidator),
    voiceProfile: voiceProfileValidator,
    preferences: v.optional(preferencesValidator),
    sourceDocumentIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx) => {
    await requireAuth(ctx)
    rejectLegacyAudioOverviewWrite()
  },
})

export const createCourseScopedOverview = mutation({
  args: {
    folderId: v.id('folders'),
    taskId: v.id('tasks'),
    title: v.string(),
    model: v.optional(v.string()),
    turns: v.array(turnInputValidator),
    voiceProfile: voiceProfileValidator,
    preferences: v.optional(preferencesValidator),
    sourceDocumentIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx) => {
    await requireAuth(ctx)
    rejectLegacyAudioOverviewWrite()
  },
})

const getCourseScopedOverviewRead = defineTeachingRead({
  name: 'audioOverviews.getCourseScopedOverview',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx, userId, [{ kind: 'audio_overview', id: args.id }]),

  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null
    const overview = await ctx.db.get(args.id)
    if (!overview || overview.userId !== userId) return null
    if (!(await getLiveFolder(ctx, userId, overview.folderId))) return null

    await assertAudioTeaching(ctx, overview, true)
    const turnUrls: (string | null)[] = []
    for (const turn of overview.turns) {
      turnUrls.push(await ctx.storage.getUrl(turn.audioFileId))
    }

    const sourceFilenames: string[] = []
    for (const docId of overview.sourceDocumentIds ?? []) {
      const doc = await ctx.db.get(docId)
      sourceFilenames.push(doc?.filename ?? 'Source')
    }

    return {
      _id: overview._id,
      title: overview.title,
      status: overview.status,
      turns: overview.turns,
      turnUrls,
      voiceProfile: overview.voiceProfile,
      hostNames: overview.hostNames,
      totalDurationMs: overview.totalDurationMs,
      sourceDocumentIds: overview.sourceDocumentIds ?? [],
      sourceFilenames,
    }
  },

}, {hasContent:value=>Boolean(value?.turns.length || value?.turnUrls.some(Boolean))})
export const getCourseScopedOverview = query(getCourseScopedOverviewRead.query)
export const getCourseScopedOverviewDelivery = mutation(getCourseScopedOverviewRead.delivery)

export const listByFolder = query({
  args: { folderId: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []

    const folder = await getLiveFolder(ctx, userId, args.folderId)
    if (!folder) return []

    const collection = ctx.db
      .query('audioOverviews')
      .withIndex('by_userId_and_folderId', (q) =>
        q.eq('userId', userId).eq('folderId', args.folderId),
      )
      .order('desc')
    const allRows = LEARN_MEASUREMENT_CAPABILITIES.responses ? await collection.take(101) : await collection.collect()

    if (LEARN_MEASUREMENT_CAPABILITIES.responses && allRows.length > 100) throw new Error('Teaching input is unavailable')
    const rows = allRows.filter((r) => r.courseScoped !== true)

    const admitted = []
    for (const row of rows) {
      try { await assertAudioTeaching(ctx, row); admitted.push(row) }
      catch { continue }
    }
    return admitted.map((row) => ({
      _id: row._id,
      _creationTime: row._creationTime,
      title: row.title,
      status: row.status,
      turnCount: row.turns.length,
      totalDurationMs: row.totalDurationMs,
      taskId: row.taskId,
      shareToken: row.shareToken,
      publishedAt: row.publishedAt,
    }))
  },
})

export const listByRoom = query({
  args: { roomId: v.id('audioOverviewRooms') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []
    const room = await ctx.db.get(args.roomId)
    if (!room || room.userId !== userId) return []
    if (!(await getLiveFolder(ctx, userId, room.folderId))) return []

    const rows = await ctx.db
      .query('audioOverviews')
      .withIndex('by_userId_and_roomId', q => q.eq('userId', userId).eq('roomId', args.roomId))
      .order('desc')
      .take(100)

    const admitted = []
    for (const row of rows) {
      if (row.courseScoped === true) continue
      try { await assertAudioTeaching(ctx, row); admitted.push(row) }
      catch { continue }
    }
    return admitted.map(row => ({
        _id: row._id,
        _creationTime: row._creationTime,
        title: row.title,
        status: row.status,
        turnCount: row.turns.length,
        totalDurationMs: row.totalDurationMs,
        taskId: row.taskId,
        shareToken: row.shareToken,
        publishedAt: row.publishedAt,
        hostNames: row.hostNames,
      }))
  },
})

const getWithTurnsRead = defineTeachingRead({
  name: 'audioOverviews.getWithTurns',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx,userId,[{kind:'audio_overview',id:args.id}]),
  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null
    const overview = await ctx.db.get(args.id)
    if (!overview || overview.userId !== userId) return null
    if (!(await getLiveFolder(ctx, userId, overview.folderId))) return null

    await assertAudioTeaching(ctx, overview, true)
    return overview
  },
}, { hasContent: value => Boolean(value?.turns.length) })
export const getWithTurns = query(getWithTurnsRead.query)
export const getWithTurnsDelivery = mutation(getWithTurnsRead.delivery)

export const getInterjectionMetadata = query({
  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    const row = await ctx.db.get(args.id)
    if (!userId || !row || row.userId !== userId) return null
    if (!(await getLiveFolder(ctx, userId, row.folderId))) return null
    return { _id: row._id, title: row.title, status: row.status, folderId: row.folderId,
      episodeId: row.episodeId, scopeDocIds: row.scopeDocIds, hostNames: row.hostNames, voiceProfile: row.voiceProfile }
  },
})

const getTurnUrlsRead = defineTeachingRead({
  name: 'audioOverviews.getTurnUrls',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx,userId,[{kind:'audio_overview',id:args.id}]),
  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null
    const overview = await ctx.db.get(args.id)
    if (!overview || overview.userId !== userId) return null
    if (!(await getLiveFolder(ctx, userId, overview.folderId))) return null

    await assertAudioTeaching(ctx, overview, true)
    const urls: (string | null)[] = []
    for (const turn of overview.turns) {
      urls.push(await ctx.storage.getUrl(turn.audioFileId))
    }
    return urls
  },
}, { hasContent: value => Boolean(value?.some(Boolean)) })
export const getTurnUrls = query(getTurnUrlsRead.query)
export const getTurnUrlsDelivery = mutation(getTurnUrlsRead.delivery)

export const deleteOverview = mutation({
  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const overview = await ctx.db.get(args.id)
    if (!overview || overview.userId !== userId) throw new Error('Audio overview not found')

    await scheduleAudioOverviewDeletion(ctx, overview, userId)
    return { scheduled: true }
  },
})

export async function scheduleAudioOverviewDeletion(
  ctx: MutationCtx,
  target: Id<'audioOverviews'> | Doc<'audioOverviews'>,
  userId: string,
): Promise<void> {
  const overview = typeof target === 'string' ? await ctx.db.get(target) : target
  if (!overview || overview.userId !== userId || hasStoredPilotScope(overview)
    || await isRetiringPilot(ctx, { folderId: overview.folderId }, userId)) return
  if (overview.status !== 'deleting' || overview.shareToken || overview.publishedAt) {
    await ctx.db.patch(overview._id, {
      status: 'deleting',
      shareToken: undefined,
      publishedAt: undefined,
    })
  }
  await ctx.scheduler.runAfter(0, internal.learnAdaptiveContributionRetention.purgeUnavailableContributions, { userId })
  if (await stageV2OverviewDeletion(ctx, overview, userId)) return
  await ctx.scheduler.runAfter(0, internal.audioOverviews.deleteOverviewBatch, {
    overviewId: overview._id,
    userId,
  })
}

export const deleteFolderOverviews = cleanupMutation({
  args: {
    folderId: v.id('folders'),
    userId: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const marker = await pilotMarker(ctx, { folderId: args.folderId })
    if (marker) {
      if (marker.userId === args.userId) await startPilotRetirement(ctx, marker, args.userId)
      return
    }
    const batch = await ctx.db
      .query('audioOverviews')
      .withIndex('by_folderId', q => q.eq('folderId', args.folderId))
      .paginate({ cursor: args.cursor, numItems: 25 })
    for (const overview of batch.page) {
      if (overview.userId === args.userId) {
        await scheduleAudioOverviewDeletion(ctx, overview._id, args.userId)
      }
    }
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.audioOverviews.deleteFolderOverviews, {
        ...args,
        cursor: batch.continueCursor,
      })
    }
  },
})

export const deleteUserOverviews = internalMutation({
  args: {
    userId: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const batch = await ctx.db
      .query('audioOverviews')
      .withIndex('by_userId', q => q.eq('userId', args.userId))
      .paginate({ cursor: args.cursor, numItems: 25 })
    for (const overview of batch.page) {
      await scheduleAudioOverviewDeletion(ctx, overview._id, args.userId)
    }
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.audioOverviews.deleteUserOverviews, {
        ...args,
        cursor: batch.continueCursor,
      })
    }
  },
})

async function deleteTurnStorage(ctx: MutationCtx, storageId: Id<'_storage'>): Promise<boolean> {
  let deletionSucceeded = false
  try {
    await ctx.storage.delete(storageId)
    deletionSucceeded = true
  }
  catch {
    try {
      deletionSucceeded = (await ctx.storage.getUrl(storageId)) === null
    }
    catch { /* retry in a later batch */ }
  }
  await releaseUploadOwnership(ctx, storageId, deletionSucceeded)
  return deletionSucceeded
}

export const deleteOverviewBatch = internalMutation({
  args: {
    overviewId: v.id('audioOverviews'),
    userId: v.string(),
  },
  handler: async (ctx, args) => {
    const overview = await ctx.db.get(args.overviewId)
    if (!overview || overview.userId !== args.userId || overview.status !== 'deleting') return

    const interjection = await ctx.db
      .query('audioOverviewInterjections')
      .withIndex('by_audioOverview', q => q.eq('audioOverviewId', overview._id))
      .first()
    if (interjection) {
      const batch = interjection.answerTurns.slice(0, 4)
      const failed: typeof batch = []
      for (const turn of batch) {
        if (!(await deleteTurnStorage(ctx, turn.audioFileId))) failed.push(turn)
      }
      const remaining = [...failed, ...interjection.answerTurns.slice(batch.length)]
      if (remaining.length > 0) await ctx.db.patch(interjection._id, { answerTurns: remaining })
      else await ctx.db.delete(interjection._id)
      await ctx.scheduler.runAfter(failed.length > 0 ? 60_000 : 0, internal.audioOverviews.deleteOverviewBatch, args)
      return
    }

    const batch = overview.turns.slice(0, 10)
    const failed: typeof batch = []
    for (const turn of batch) {
      if (!(await deleteTurnStorage(ctx, turn.audioFileId))) failed.push(turn)
    }
    const remaining = [...failed, ...overview.turns.slice(batch.length)]
    if (remaining.length > 0) {
      await ctx.db.patch(overview._id, { turns: remaining })
      await ctx.scheduler.runAfter(failed.length > 0 ? 60_000 : 0, internal.audioOverviews.deleteOverviewBatch, args)
      return
    }
    await ctx.db.delete(overview._id)
  },
})

const SHARE_TOKEN_PATTERN = /^[0-9a-f]{32}$/

function generateShareToken(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

export const publishOverview = mutation({
  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const overview = await ctx.db.get(args.id)
    if (!overview || overview.userId !== userId) throw new Error('Audio overview not found')
    if (!(await getLiveFolder(ctx, userId, overview.folderId))) throw new Error('Audio overview not found')
    if (overview.status !== 'ready') throw new Error('Audio overview is not ready to share')

    await assertAudioTeaching(ctx, overview, true)
    if (overview.shareToken) {
      return { token: overview.shareToken, publishedAt: overview.publishedAt ?? Date.now() }
    }

    let token = ''
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateShareToken()
      const collision = await ctx.db
        .query('audioOverviews')
        .withIndex('by_shareToken', (q) => q.eq('shareToken', candidate))
        .unique()
      if (!collision) { token = candidate; break }
    }
    if (!token) throw new Error('Failed to mint unique share token')

    const publishedAt = Date.now()
    await ctx.db.patch(args.id, { shareToken: token, publishedAt })
    return { token, publishedAt }
  },
})

export const unpublishOverview = mutation({
  args: { id: v.id('audioOverviews') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const overview = await ctx.db.get(args.id)
    if (!overview || overview.userId !== userId) throw new Error('Audio overview not found')
    await ctx.db.patch(args.id, { shareToken: undefined, publishedAt: undefined })
    return null
  },
})

const getByShareTokenRead = defineTeachingRead({
  name: 'audioOverviews.getByShareToken',
  anonymousShare: true,
  scope: async(ctx,userId,args)=>await teachingReadScope(ctx,userId,[{kind:'share',token:args.token}]),

  args: { token: v.string() },
  handler: async (ctx, args) => {
    if (!SHARE_TOKEN_PATTERN.test(args.token)) return null
    const overview = await ctx.db
      .query('audioOverviews')
      .withIndex('by_shareToken', (q) => q.eq('shareToken', args.token))
      .unique()
    if (!overview || overview.status !== 'ready') return null
    if (await hasAccountDeletionTombstone(ctx, overview.userId)) return null
    assertStoredOrdinaryScope(overview)
    const folder = await getLiveFolder(ctx, overview.userId, overview.folderId)
    if (!folder) return null
    assertStoredOrdinaryScope(folder)
    if (folder.parentId) await assertPilotGenerationAllowed(ctx, [{ table: 'audioOverviews', id: overview._id }], overview.userId)

    const ids = overview.sourceDocumentIds ?? []
    const sourceFilenames: string[] = []
    for (const id of ids) {
      const doc = await ctx.db.get(id)
      sourceFilenames.push(doc?.filename ?? 'Source')
    }

    await assertAudioTeaching(ctx, overview, false)
    return {
      title: overview.title,
      turns: overview.turns.map(t => ({
        speaker: t.speaker,
        text: t.text,
        durationMs: t.durationMs,
        sourceIndex: t.sourceIndex,
      })),
      voiceProfile: overview.voiceProfile,
      totalDurationMs: overview.totalDurationMs,
      sourceDocumentIds: overview.sourceDocumentIds ?? [],
      sourceFilenames,
      publishedAt: overview.publishedAt ?? null,
      hostNames: overview.hostNames,
    }
  },

}, {hasContent:value=>Boolean(value?.turns.length)})
export const getByShareToken = query(getByShareTokenRead.query)
export const getByShareTokenDelivery = mutation(getByShareTokenRead.delivery)

const getTurnUrlsByShareTokenRead = defineTeachingRead({
  name: 'audioOverviews.getTurnUrlsByShareToken',
  anonymousShare: true,
  scope: async(ctx,userId,args)=>await teachingReadScope(ctx,userId,[{kind:'share',token:args.token}]),

  args: { token: v.string() },
  handler: async (ctx, args) => {
    if (!SHARE_TOKEN_PATTERN.test(args.token)) return null
    const overview = await ctx.db
      .query('audioOverviews')
      .withIndex('by_shareToken', (q) => q.eq('shareToken', args.token))
      .unique()
    if (!overview || overview.status !== 'ready') return null
    if (await hasAccountDeletionTombstone(ctx, overview.userId)) return null
    assertStoredOrdinaryScope(overview)
    const folder = await getLiveFolder(ctx, overview.userId, overview.folderId)
    if (!folder) return null
    assertStoredOrdinaryScope(folder)
    if (folder.parentId) await assertPilotGenerationAllowed(ctx, [{ table: 'audioOverviews', id: overview._id }], overview.userId)

    await assertAudioTeaching(ctx, overview, false)
    const urls: (string | null)[] = []
    for (const turn of overview.turns) {
      urls.push(await ctx.storage.getUrl(turn.audioFileId))
    }
    return urls
  },

}, { hasContent: value => Boolean(value?.some(Boolean)) })
export const getTurnUrlsByShareToken = query(getTurnUrlsByShareTokenRead.query)
export const getTurnUrlsByShareTokenDelivery = mutation(getTurnUrlsByShareTokenRead.delivery)
