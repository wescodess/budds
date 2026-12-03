import { defineTeachingRead } from './lib/learnV2TeachingReads'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { cardCopyOrigins, teachingSourcePinsValidator, admitTeachingSourcePins, assertTeachingInputs, assertRoomTeaching, teachingDocuments, publishTeaching, publishCardRoom, publishContainingSections } from './lib/learnV2AssessmentLineage'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { mutation, query, internalMutation, pilotInternalMutation } from './lib/pilotSpaceFunctions'
import type { Id, Doc } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { getOptionalAuthUserId, requireAuth } from './lib/auth'
import { assertPilotGenerationAllowed, assertStoredOrdinaryScope, assertUnloadedPilotRoots } from './lib/learnV2PilotBoundary'

const sourceInput = v.optional(
  v.object({
    documentId: v.optional(v.string()),
    filename: v.string(),
    chunkContent: v.string(),
  }),
)

const metadataInput = v.optional(
  v.object({
    source: sourceInput,
  }),
)

type RoomDoc = Doc<'flashcardRooms'>
type RoomCardDoc = Doc<'flashcardRoomCards'>

async function requireIdentity(ctx: QueryCtx | MutationCtx) {
  return await requireAuth(ctx)
}

async function requireOwnedRoom(
  ctx: MutationCtx,
  roomId: Id<'flashcardRooms'>,
  userId: string,
): Promise<RoomDoc> {
  const room = await ctx.db.get(roomId)
  if (!room || room.userId !== userId) {
    throw new Error('Room not found')
  }
  return room
}

async function requireTeachingRoom(ctx: MutationCtx, roomId: Id<'flashcardRooms'>, userId: string) {
  const room = await requireOwnedRoom(ctx, roomId, userId)
  await assertRoomTeaching(ctx, userId, roomId)
  return room
}

async function resolveDocumentId(
  ctx: MutationCtx,
  userId: string,
  raw: string | undefined,
  folderId?: Id<'folders'>,
): Promise<Id<'documents'> | undefined> {
  if (!raw) return undefined
  const normalized = ctx.db.normalizeId('documents', raw)
  if (!normalized) { if (LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('Teaching input is unavailable'); return undefined }
  const doc = await ctx.db.get(normalized)
  if (!doc || doc.userId !== userId) { if (LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('Teaching input is unavailable'); return undefined }
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) await teachingDocuments(ctx, userId, [normalized])
  else {
    assertStoredOrdinaryScope(doc)
    if (doc.folderId !== folderId) await assertPilotGenerationAllowed(ctx, [{ table: 'folders', id: doc.folderId }], userId)
  }
  return normalized
}

function normalizeTitle(raw: string | undefined, fallback = 'Flash Cards'): string {
  const trimmed = (raw ?? '').trim().slice(0, 120)
  return trimmed.length === 0 ? fallback : trimmed
}

async function normalizeMetadata(
  ctx: MutationCtx,
  userId: string,
  metadata: { source?: { documentId?: string; filename: string; chunkContent: string } } | undefined,
  folderId?: Id<'folders'>,
): Promise<RoomCardDoc['metadata']> {
  if (!metadata?.source) return undefined
  const docId = await resolveDocumentId(ctx, userId, metadata.source.documentId, folderId)
  return {
    source: {
      documentId: docId,
      filename: metadata.source.filename,
      chunkContent: metadata.source.chunkContent,
    },
  }
}

async function getMaxDisplayOrder(
  ctx: MutationCtx,
  roomId: Id<'flashcardRooms'>,
): Promise<number> {
  const top = await ctx.db
    .query('flashcardRoomCards')
    .withIndex('by_roomId_and_displayOrder', (q) => q.eq('roomId', roomId))
    .order('desc')
    .first()
  return top?.displayOrder ?? -1
}

async function deleteAllRoomCards(
  ctx: MutationCtx,
  roomId: Id<'flashcardRooms'>,
): Promise<number> {
  let deleted = 0
  while (true) {
    const batch = await ctx.db
      .query('flashcardRoomCards')
      .withIndex('by_roomId', (q) => q.eq('roomId', roomId))
      .take(500)
    if (batch.length === 0) break
    for (const row of batch) {
      await ctx.db.delete(row._id)
      deleted += 1
    }
    if (batch.length < 500) break
  }
  return deleted
}

async function resolveArchiveOpts(
  ctx: MutationCtx,
  room: RoomDoc,
): Promise<{ title: string; origin: string; prompt?: string; requestedCardCount?: number; model?: string }> {
  if (room.activeVersionId) {
    const version = await ctx.db.get(room.activeVersionId)
    if (version) {
      return {
        title: version.title,
        origin: version.origin,
        prompt: version.prompt,
        requestedCardCount: version.requestedCardCount,
        model: version.model,
      }
    }
  }
  return { title: room.title || 'Previous deck', origin: 'manual' }
}

async function archiveCurrentCards(
  ctx: MutationCtx,
  room: RoomDoc,
  opts: { title: string; origin: string; prompt?: string; requestedCardCount?: number; model?: string },
): Promise<Id<'flashcardRoomVersions'> | null> {
  const currentCards = await ctx.db
    .query('flashcardRoomCards')
    .withIndex('by_roomId', (q) => q.eq('roomId', room._id))
    .collect()

  if (currentCards.length === 0) return null

  const versionId = await ctx.db.insert('flashcardRoomVersions', {
    roomId: room._id,
    userId: room.userId,
    title: opts.title,
    origin: opts.origin,
    prompt: opts.prompt,
    requestedCardCount: opts.requestedCardCount,
    cardCount: currentCards.length,
    model: opts.model,
  })

  const sorted = [...currentCards].sort((a, b) => a.displayOrder - b.displayOrder)
  for (const card of sorted) {
    await ctx.db.insert('flashcardVersionCards', {
      versionId,
      roomId: room._id,
      userId: room.userId,
      displayOrder: card.displayOrder,
      term: card.term,
      definition: card.definition,
      metadata: card.metadata,
      ...(LEARN_MEASUREMENT_CAPABILITIES.responses ? { sourceDocumentId: card.sourceDocumentId, sourceChunkContent: card.sourceChunkContent, sourceFilename: card.sourceFilename } : {}),
    })
  }

  await publishTeaching(ctx, room.userId, [{ artifact: { kind: 'flashcard_version', id: versionId }, key: 'whole', origins: await cardCopyOrigins(ctx, room.userId, room.activeVersionId) }])
  return versionId
}

export const createCourseScopedRoom = pilotInternalMutation({
  args: {
    userId: v.string(),
    folderId: v.id('folders'),
    title: v.string(),
    cards: v.array(v.object({
      term: v.string(),
      definition: v.string(),
      sourceFilename: v.optional(v.string()),
      sourceChunkContent: v.optional(v.string()),
    })),
  },
  handler: async (ctx, args) => {
    const userId = LEARN_MEASUREMENT_CAPABILITIES.responses ? await requireAuth(ctx) : args.userId
    if (userId !== args.userId) throw new Error('Learn access denied')
    const folder = LEARN_MEASUREMENT_CAPABILITIES.responses ? await ctx.db.get(args.folderId) : null
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && (!folder || folder.userId !== userId)) throw new Error('Folder not found')
    if (folder) assertStoredOrdinaryScope(folder)
    else await assertUnloadedPilotRoots(ctx, userId, [{ table: 'folders', id: args.folderId }])
    const title = normalizeTitle(args.title, 'Section Flashcards')
    const now = Date.now()

    const roomId = await ctx.db.insert('flashcardRooms', {
      userId: args.userId,
      folderId: args.folderId,
      title,
      updatedAt: now,
      cardCount: args.cards.length,
      courseScoped: true,
    })

    const versionId = await ctx.db.insert('flashcardRoomVersions', {
      roomId,
      userId: args.userId,
      title,
      origin: 'ai',
      cardCount: args.cards.length,
    })

    for (let i = 0; i < args.cards.length; i++) {
      const c = args.cards[i]!
      const term = c.term.trim()
      const definition = c.definition.trim()
      if (!term || !definition) continue

      const metadata = c.sourceFilename
        ? { source: { filename: c.sourceFilename, chunkContent: c.sourceChunkContent || '' } }
        : undefined

      await ctx.db.insert('flashcardRoomCards', {
        roomId,
        userId: args.userId,
        displayOrder: i,
        term,
        definition,
        metadata,
      })

      await ctx.db.insert('flashcardVersionCards', {
        versionId,
        roomId,
        userId: args.userId,
        displayOrder: i,
        term,
        definition,
        metadata,
      })
    }

    await ctx.db.patch(roomId, { activeVersionId: versionId, currentCardCount: args.cards.length })

    await publishCardRoom(ctx, userId, roomId)
    return { roomId }
  },
})

export const createRoom = mutation({
  args: {
    folderId: v.id('folders'),
    title: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)

    const folder = await ctx.db.get(args.folderId)
    if (!folder || folder.userId !== userId) {
      throw new Error('Folder not found')
    }

    const title = normalizeTitle(args.title)
    const now = Date.now()

    const roomId = await ctx.db.insert('flashcardRooms', {
      userId,
      folderId: args.folderId,
      title,
      updatedAt: now,
      cardCount: 0,
      activeVersionId: undefined,
    })

    return { roomId }
  },
})

export const renameRoom = mutation({
  args: {
    roomId: v.id('flashcardRooms'),
    title: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const room = await requireOwnedRoom(ctx, args.roomId, userId)

    const nextTitle = normalizeTitle(args.title)
    await ctx.db.patch(room._id, { title: nextTitle, updatedAt: Date.now() })
    return { roomId: room._id, title: nextTitle }
  },
})

export const listRoomsByFolder = query({
  args: { folderId: v.id('folders') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []
    const folder = await ctx.db.get(args.folderId)
    if (!folder || folder.userId !== userId) return []

    const allRooms = await ctx.db
      .query('flashcardRooms')
      .withIndex('by_userId_and_folderId', (q) =>
        q.eq('userId', userId).eq('folderId', args.folderId),
      )
      .take(200)

    const rooms = allRooms.filter((r) => r.courseScoped !== true)

    const admitted = []
    for (const room of rooms) {
      try { await assertRoomTeaching(ctx, userId, room._id); admitted.push(room) }
      catch { continue }
    }
    const summaries = admitted.map((room) => ({
      _id: room._id,
      _creationTime: room._creationTime,
      title: room.title,
      cardCount: room.cardCount ?? 0,
      updatedAt: room.updatedAt,
      legacyCreatedAt: room.legacyCreatedAt,
    }))

    summaries.sort((a, b) => b.updatedAt - a.updatedAt)
    return summaries
  },
})

const getRoomRead = defineTeachingRead({
  name: 'flashcardRooms.getRoom',
  scope: async (ctx, userId, args) => await teachingReadScope(ctx, userId, [{ kind: 'room', id: args.roomId }]),

  args: { roomId: v.id('flashcardRooms') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null
    const room = await ctx.db.get(args.roomId)
    if (!room || room.userId !== userId) return null

    await assertRoomTeaching(ctx, userId, room._id)
    const collection = ctx.db
      .query('flashcardRoomCards')
      .withIndex('by_roomId', (q) => q.eq('roomId', room._id))
    const cards = LEARN_MEASUREMENT_CAPABILITIES.responses ? await collection.take(201) : await collection.collect()
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && cards.length > 200) throw new Error('Teaching content exceeds its read limit')

    cards.sort((a, b) => a.displayOrder - b.displayOrder)
    return { room, cards }
  },

}, { hasContent: value => Boolean(value?.cards.length) })
export const getRoom = query(getRoomRead.query)
export const getRoomDelivery = mutation(getRoomRead.delivery)

export const createCard = mutation({
  args: {
    roomId: v.id('flashcardRooms'),
    term: v.string(),
    definition: v.string(),
    metadata: metadataInput,
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const room = await requireTeachingRoom(ctx, args.roomId, userId)

    const term = args.term.trim()
    if (term.length === 0) throw new Error('Term required')
    const definition = args.definition.trim()
    if (definition.length === 0) throw new Error('Definition required')

    const max = await getMaxDisplayOrder(ctx, room._id)
    const metadata = await normalizeMetadata(ctx, userId, args.metadata, room.folderId)

    const cardId = await ctx.db.insert('flashcardRoomCards', {
      roomId: room._id,
      userId,
      displayOrder: max + 1,
      term,
      definition,
      metadata,
    })

    await ctx.db.patch(room._id, {
      activeVersionId: undefined,
      updatedAt: Date.now(),
      cardCount: (room.cardCount ?? 0) + 1,
    })

    await publishCardRoom(ctx, userId, room._id, room.activeVersionId)
    return { cardId }
  },
})

export const updateCard = mutation({
  args: {
    cardId: v.id('flashcardRoomCards'),
    term: v.string(),
    definition: v.string(),
    metadata: metadataInput,
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const existing = await ctx.db.get(args.cardId)
    if (!existing || existing.userId !== userId) {
      throw new Error('Card not found')
    }

    await assertRoomTeaching(ctx, userId, existing.roomId)
    const room = await ctx.db.get(existing.roomId)
    const previousVersionId = room?.activeVersionId
    const term = args.term.trim()
    if (term.length === 0) throw new Error('Term required')
    const definition = args.definition.trim()
    if (definition.length === 0) throw new Error('Definition required')

    const patch: Partial<RoomCardDoc> = { term, definition }
    if (args.metadata !== undefined) {
      patch.metadata = await normalizeMetadata(ctx, userId, args.metadata, room?.folderId)
    }

    await ctx.db.patch(args.cardId, patch)
    await ctx.db.patch(existing.roomId, {
      activeVersionId: undefined,
      updatedAt: Date.now(),
    })

    await publishCardRoom(ctx, userId, existing.roomId, previousVersionId)
    return { cardId: args.cardId }
  },
})

export const deleteCard = mutation({
  args: { cardId: v.id('flashcardRoomCards') },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const existing = await ctx.db.get(args.cardId)
    if (!existing || existing.userId !== userId) {
      throw new Error('Card not found')
    }

    await assertRoomTeaching(ctx, userId, existing.roomId)
    const previousVersionId = (await ctx.db.get(existing.roomId))?.activeVersionId
    const roomId = existing.roomId
    await ctx.db.delete(args.cardId)
    const room = await ctx.db.get(roomId)
    const nextCount = Math.max(0, (room?.cardCount ?? 0) - 1)
    await ctx.db.patch(roomId, {
      activeVersionId: undefined,
      updatedAt: Date.now(),
      cardCount: nextCount,
    })

    await publishCardRoom(ctx, userId, existing.roomId, previousVersionId)
    return { cardId: args.cardId, roomId }
  },
})

export const reorderCards = mutation({
  args: {
    roomId: v.id('flashcardRooms'),
    order: v.array(
      v.object({
        cardId: v.id('flashcardRoomCards'),
        displayOrder: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const room = await requireTeachingRoom(ctx, args.roomId, userId)

    const currentCards = await ctx.db
      .query('flashcardRoomCards')
      .withIndex('by_roomId', (q) => q.eq('roomId', room._id))
      .collect()

    const currentIds = new Set(currentCards.map((c) => String(c._id)))

    for (const entry of args.order) {
      if (!currentIds.has(String(entry.cardId))) {
        throw new Error('Invalid card')
      }
    }

    if (args.order.length !== currentCards.length) {
      throw new Error('Invalid reorder permutation')
    }

    const seenIds = new Set<string>()
    const seenOrders = new Set<number>()
    const n = currentCards.length

    for (const entry of args.order) {
      const key = String(entry.cardId)
      if (seenIds.has(key)) throw new Error('Invalid reorder permutation')
      seenIds.add(key)

      if (
        !Number.isInteger(entry.displayOrder) ||
        entry.displayOrder < 0 ||
        entry.displayOrder >= n ||
        seenOrders.has(entry.displayOrder)
      ) {
        throw new Error('Invalid reorder permutation')
      }
      seenOrders.add(entry.displayOrder)
    }

    for (const entry of args.order) {
      await ctx.db.patch(entry.cardId, { displayOrder: entry.displayOrder })
    }

    await ctx.db.patch(room._id, {
      activeVersionId: undefined,
      updatedAt: Date.now(),
    })

    await publishCardRoom(ctx, userId, room._id, room.activeVersionId)
    return { roomId: room._id, updated: args.order.length }
  },
})

export const generateRoomCards = mutation({
  args: {
    roomId: v.id('flashcardRooms'),
    origin: v.union(v.literal('ai'), v.literal('manual')),
    prompt: v.optional(v.string()),
    requestedCardCount: v.optional(v.number()),
    sourcePins: v.optional(teachingSourcePinsValidator),
    model: v.optional(v.string()),
    title: v.optional(v.string()),
    cards: v.array(
      v.object({
        term: v.string(),
        definition: v.string(),
        metadata: metadataInput,
      }),
    ),
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const room = await requireTeachingRoom(ctx, args.roomId, userId)

    if (LEARN_MEASUREMENT_CAPABILITIES.responses && (args.requestedCardCount !== undefined && (!Number.isInteger(args.requestedCardCount) || args.requestedCardCount < 1 || args.requestedCardCount > 200)
      || args.cards.length > (args.requestedCardCount ?? 200))) throw new Error('Flashcards exceed the requested publication size')
    const sources = await admitTeachingSourcePins(ctx, userId, args.sourcePins ?? [])
    const cards = []
    for (const [displayOrder, card] of args.cards.entries()) {
      const term = card.term.trim()
      const definition = card.definition.trim()
      if (!term || !definition) continue
      const metadata = await normalizeMetadata(ctx, userId, card.metadata, room.folderId)
      cards.push({ term, definition, displayOrder, metadata })
    }
    const archiveOpts = await resolveArchiveOpts(ctx, room)
    await archiveCurrentCards(ctx, room, archiveOpts)

    // Delete current cards
    await deleteAllRoomCards(ctx, room._id)

    // Insert new cards
    const title = normalizeTitle(args.title, room.title || 'Flash Cards')
    const versionId = await ctx.db.insert('flashcardRoomVersions', {
      roomId: room._id,
      userId,
      title,
      origin: args.origin,
      prompt: args.prompt,
      requestedCardCount: args.requestedCardCount,
      cardCount: args.cards.length,
      model: args.model,
    })

    for (const card of cards) {
      await ctx.db.insert('flashcardRoomCards', {
        roomId: room._id,
        userId,
        ...card,
      })
      await ctx.db.insert('flashcardVersionCards', {
        versionId,
        roomId: room._id,
        userId,
        ...card,
      })
    }

    const inserted = cards.length
    if (inserted === 0) {
      await ctx.db.delete(versionId)
      throw new Error('Generation produced no valid cards')
    }

    await ctx.db.patch(versionId, { cardCount: inserted })
    await ctx.db.patch(room._id, {
      activeVersionId: versionId,
      updatedAt: Date.now(),
      cardCount: inserted,
    })

    await publishContainingSections(ctx, userId, room._id, [{ artifact: { kind: 'flashcard_version', id: versionId }, key: 'whole', sources }])
    return { roomId: room._id, versionId, cardCount: inserted }
  },
})

const listRoomVersionsRead = defineTeachingRead({
  name: 'flashcardRooms.listRoomVersions',
  scope: async(ctx,userId,args)=>{const rows=await ctx.db.query('flashcardRoomVersions').withIndex('by_roomId',q=>q.eq('roomId',args.roomId)).order('desc').take(100);return await teachingReadScope(ctx,userId,rows.map(row=>({kind:'version' as const,id:row._id})))},

  args: { roomId: v.id('flashcardRooms') },
  handler: async (ctx, args) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return []
    const room = await ctx.db.get(args.roomId)
    if (!room || room.userId !== userId) return []

    const versions = await ctx.db
      .query('flashcardRoomVersions')
      .withIndex('by_roomId', (q) => q.eq('roomId', args.roomId))
      .order('desc')
      .take(100)

    await assertTeachingInputs(ctx, userId, versions.map(version => ({ kind: 'flashcard_version', id: version._id })))
    return versions.map((v) => ({
      _id: v._id,
      _creationTime: v._creationTime,
      title: v.title,
      origin: v.origin,
      prompt: v.prompt,
      requestedCardCount: v.requestedCardCount,
      cardCount: v.cardCount,
      model: v.model,
    }))
  },

}, { hasContent: value => value.some(row => Boolean(row.prompt)) })
export const listRoomVersions = query(listRoomVersionsRead.query)
export const listRoomVersionsDelivery = mutation(listRoomVersionsRead.delivery)

const getRoomVersionRead = defineTeachingRead({
  name: 'flashcardRooms.getRoomVersion',
  scope: async(ctx,userId,args)=>args.versionId?await teachingReadScope(ctx,userId,[{kind:'version',id:args.versionId}]):null,

  args: { versionId: v.optional(v.id('flashcardRoomVersions')) },
  handler: async (ctx, args) => {
    if (!args.versionId) return null

    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null
    const version = await ctx.db.get(args.versionId)
    if (!version || version.userId !== userId) return null

    await assertTeachingInputs(ctx, userId, [{ kind: 'flashcard_version', id: version._id }])
    const collection = ctx.db
      .query('flashcardVersionCards')
      .withIndex('by_versionId', (q) => q.eq('versionId', args.versionId!))
    const cards = LEARN_MEASUREMENT_CAPABILITIES.responses ? await collection.take(201) : await collection.collect()
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && cards.length > 200) throw new Error('Teaching content exceeds its read limit')

    cards.sort((a, b) => a.displayOrder - b.displayOrder)
    return { version, cards }
  },

}, { hasContent: value => Boolean(value?.cards.length) })
export const getRoomVersion = query(getRoomVersionRead.query)
export const getRoomVersionDelivery = mutation(getRoomVersionRead.delivery)

export const restoreRoomVersion = mutation({
  args: {
    roomId: v.id('flashcardRooms'),
    versionId: v.id('flashcardRoomVersions'),
  },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const room = await requireTeachingRoom(ctx, args.roomId, userId)

    const version = await ctx.db.get(args.versionId)
    if (!version || version.userId !== userId) throw new Error('Version not found')
    if (version.roomId !== room._id) throw new Error('Version not found')

    await assertTeachingInputs(ctx, userId, [{ kind: 'flashcard_version', id: version._id }])
    if (room.activeVersionId === args.versionId) {
      const currentCards = await ctx.db
        .query('flashcardRoomCards')
        .withIndex('by_roomId', (q) => q.eq('roomId', room._id))
        .collect()
      return { roomId: room._id, versionId: args.versionId, cardCount: currentCards.length }
    }

    const restoreArchiveOpts = await resolveArchiveOpts(ctx, room)
    await archiveCurrentCards(ctx, room, restoreArchiveOpts)

    await deleteAllRoomCards(ctx, room._id)

    const versionCards = await ctx.db
      .query('flashcardVersionCards')
      .withIndex('by_versionId', (q) => q.eq('versionId', args.versionId))
      .collect()

    const sorted = [...versionCards].sort((a, b) => a.displayOrder - b.displayOrder)

    for (const card of sorted) {
      await ctx.db.insert('flashcardRoomCards', {
        roomId: room._id,
        userId,
        displayOrder: card.displayOrder,
        term: card.term,
        definition: card.definition,
        metadata: card.metadata,
        ...(LEARN_MEASUREMENT_CAPABILITIES.responses ? { sourceDocumentId: card.sourceDocumentId, sourceChunkContent: card.sourceChunkContent, sourceFilename: card.sourceFilename } : {}),
      })
    }

    await ctx.db.patch(room._id, {
      activeVersionId: args.versionId,
      updatedAt: Date.now(),
      cardCount: sorted.length,
    })

    await publishCardRoom(ctx, userId, room._id)
    return { roomId: room._id, versionId: args.versionId, cardCount: sorted.length }
  },
})

export const deleteRoom = mutation({
  args: { roomId: v.id('flashcardRooms') },
  handler: async (ctx, args) => {
    const userId = await requireIdentity(ctx)
    const room = await requireOwnedRoom(ctx, args.roomId, userId)

    await deleteAllRoomCards(ctx, room._id)

    while (true) {
      const batch = await ctx.db
        .query('flashcardVersionCards')
        .withIndex('by_roomId', (q) => q.eq('roomId', room._id))
        .take(500)
      if (batch.length === 0) break
      for (const row of batch) await ctx.db.delete(row._id)
      if (batch.length < 500) break
    }

    while (true) {
      const batch = await ctx.db
        .query('flashcardRoomVersions')
        .withIndex('by_roomId', (q) => q.eq('roomId', room._id))
        .take(500)
      if (batch.length === 0) break
      for (const row of batch) await ctx.db.delete(row._id)
      if (batch.length < 500) break
    }

    await ctx.db.delete(room._id)
    await ctx.scheduler.runAfter(0, internal.learnAdaptiveContributionRetention.purgeUnavailableContributions, { userId })
    return { roomId: args.roomId }
  },
})
