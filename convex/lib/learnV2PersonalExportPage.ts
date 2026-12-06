import { z } from 'zod'
import type { PaginationResult } from 'convex/server'
import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { personalArchiveRows, pilotPartitionPage } from './learnV2PilotBoundary'
import { hasPilotExportTag, partitionsPilotExport, type PersonalExportCollection } from './learnV2PersonalExportCollections'
import { privacyReadBudgetExhausted } from './learnV2PrivacyReadContext'
import { isInvalidPaginationCursor, openOwnerCursor, sealOwnerCursor } from './ownerCursor'

export const PERSONAL_RESPONSE_COLLECTIONS = ['masteryAttempts', 'learningThreadActivities', 'learnResponses', 'learnResponseBodies'] as const
type Collection = typeof PERSONAL_RESPONSE_COLLECTIONS[number]
const LEGACY_CONTENT_CURSOR_PREFIX = 'learn-v2.personal-content-page.v1:'
const PERSONAL_CONTENT_CURSOR_SCOPE = 'learn-v2-personal-content-page-v2'
const PERSONAL_CONTENT_CURSOR_TTL_MS = 3_600_000
const continuation = z.object({
  owner: z.string(),
  collection: z.enum(PERSONAL_RESPONSE_COLLECTIONS),
  authorizationId: z.string().nullable(),
  pilotPartition: z.boolean(),
  pending: z.array(z.string().min(1).max(256)).min(1).max(8),
  cursor: z.string().max(8192),
  done: z.boolean(),
  startedAt: z.number().int().nonnegative(),
  splitCursor: z.string().max(8192).nullish(),
  pageStatus: z.enum(['SplitRecommended', 'SplitRequired']).nullish(),
}).strict()
type PagePosition = Pick<z.infer<typeof continuation>, 'cursor' | 'done' | 'splitCursor' | 'pageStatus'>

function restartExportContinuation(): never {
  throw new ConvexError({ code: 'personal_export_cursor_restart', message: 'Export continuation unavailable' })
}

function personalContentCursorBinding(
  userId: string,
  collection: Collection,
  authorizationId: Id<'learnAssessmentExposures'> | undefined,
  pilotPartition: boolean,
) {
  return JSON.stringify([userId, collection, authorizationId ?? null, pilotPartition])
}

type OwnerCollection = Exclude<PersonalExportCollection, 'quizAnswerAssessments' | 'audioOverviewEpisodes' | 'audioOverviewAlignments'>
type PageOptions = { cursor: string | null, numItems: number }

export function usesOrdinaryExportPartition(collection: PersonalExportCollection, cursor: string | null, pilotPartition = false) {
  return partitionsPilotExport(collection) && pilotPartitionPage(cursor, pilotPartition).partitioned
}

export function ordinaryExportRange(ctx: QueryCtx, userId: string, collection: PersonalExportCollection) {
  if (collection === 'folders' || collection === 'sessionContent') return ctx.db.query(collection)
    .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', userId).eq('pilotSpaceId', undefined))
  if (hasPilotExportTag(collection)) return ctx.db.query(collection).withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined))
  return null
}

export async function personalOwnerPage<C extends OwnerCollection>(ctx: QueryCtx, userId: string, collection: C, options: PageOptions,
  pilotPartition = false): Promise<PaginationResult<Doc<C>>> {
  const position = pilotPartitionPage(options.cursor, pilotPartition)
  const ordinary = position.partitioned ? ordinaryExportRange(ctx, userId, collection) : null
  if (!ordinary) return await ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', userId as never)).paginate(options)
  const result = await ordinary.paginate({ ...options, cursor: position.cursor })
  return {
    ...result,
    page: result.page as unknown as Doc<C>[],
    continueCursor: result.isDone ? result.continueCursor : position.continuation(result.continueCursor),
    splitCursor: result.splitCursor ? position.continuation(result.splitCursor) : result.splitCursor,
  }
}

// A native page is read once. If its projections exhaust the shared budget,
// resume the remaining IDs before advancing to that page's native cursor.
// Only identifiers are carried inside a sealed continuation bound to the
// requester, collection, authorization grant, and partition mode; every
// resumed row is read and authorized again.
export async function personalResponsePage<C extends Collection, R>(ctx: QueryCtx, userId: string, collection: C,
  options: PageOptions, project: (row: Doc<C>) => Promise<R>, pilotPartition = false, authorizationId?: Id<'learnAssessmentExposures'>) {
  let rows: Doc<C>[]
  let position: PagePosition
  let startedAt: number | null = null
  let resumedContinuation = false
  if (options.cursor?.startsWith(LEGACY_CONTENT_CURSOR_PREFIX)) restartExportContinuation()
  if (options.cursor?.startsWith(`${PERSONAL_CONTENT_CURSOR_SCOPE}:`)) {
    resumedContinuation = true
    const binding = personalContentCursorBinding(userId, collection, authorizationId, pilotPartition)
    const plain = await openOwnerCursor(PERSONAL_CONTENT_CURSOR_SCOPE, binding, options.cursor)
    if (plain === null) restartExportContinuation()
    let raw: unknown
    try { raw = JSON.parse(plain) }
    catch (error) {
      if (error instanceof SyntaxError) restartExportContinuation()
      throw error
    }
    const checked = continuation.safeParse(raw)
    if (!checked.success) restartExportContinuation()
    const parsed = checked.data
    const now = Date.now()
    if (parsed.owner !== userId || parsed.collection !== collection
      || parsed.authorizationId !== (authorizationId ?? null) || parsed.pilotPartition !== pilotPartition
      || parsed.startedAt > now || now - parsed.startedAt > PERSONAL_CONTENT_CURSOR_TTL_MS
      || new Set(parsed.pending).size !== parsed.pending.length) {
      restartExportContinuation()
    }
    rows = []
    for (const value of parsed.pending) {
      const id = ctx.db.normalizeId(collection, value)
      if (!id) restartExportContinuation()
      const row = await ctx.db.get(collection, id)
      if (row && row.userId !== userId) restartExportContinuation()
      if (row) rows.push(row)
    }
    position = parsed
    startedAt = parsed.startedAt
  }
  else {
    const result = await personalOwnerPage(ctx, userId, collection, options, pilotPartition).catch((error: unknown) => {
      if (options.cursor !== null && isInvalidPaginationCursor(error)) restartExportContinuation()
      throw error
    })
    rows = result.page
    position = { cursor: result.continueCursor, done: result.isDone, splitCursor: result.splitCursor, pageStatus: result.pageStatus }
  }
  rows = await personalArchiveRows(ctx, userId, collection, rows,
    resumedContinuation ? false : usesOrdinaryExportPartition(collection, options.cursor, pilotPartition))
  const page: R[] = []
  for (const row of rows.slice(0, options.numItems)) {
    const projected = await project(row)
    // Retry a later row with a fresh budget; a first-row denial must advance.
    if (privacyReadBudgetExhausted(ctx) && page.length > 0) break
    page.push(projected)
    if (privacyReadBudgetExhausted(ctx)) break
  }
  const pending = rows.slice(page.length).map(row => row._id)
  const { cursor, done, splitCursor, pageStatus } = position
  const split = splitCursor != null || pageStatus != null ? { splitCursor, pageStatus } : {}
  if (pending.length) {
    const binding = personalContentCursorBinding(userId, collection, authorizationId, pilotPartition)
    return {
      ...split,
      page,
      isDone: false,
      continueCursor: await sealOwnerCursor(
        PERSONAL_CONTENT_CURSOR_SCOPE,
        binding,
        JSON.stringify({
          owner: userId,
          collection,
          authorizationId: authorizationId ?? null,
          pilotPartition,
          pending,
          cursor,
          done,
          startedAt: startedAt ?? Date.now(),
          ...split,
        }),
      ),
    }
  }
  return { ...split, page, isDone: done, continueCursor: cursor }
}
