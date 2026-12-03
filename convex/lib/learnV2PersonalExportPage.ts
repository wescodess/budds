import { z } from 'zod'
import type { PaginationResult } from 'convex/server'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { personalArchiveRows, pilotPartitionPage } from './learnV2PilotBoundary'
import { hasPilotExportTag, partitionsPilotExport, type PersonalExportCollection } from './learnV2PersonalExportCollections'
import { privacyReadBudgetExhausted } from './learnV2PrivacyReadContext'

export const PERSONAL_RESPONSE_COLLECTIONS = ['masteryAttempts', 'learningThreadActivities', 'learnResponses', 'learnResponseBodies'] as const
type Collection = typeof PERSONAL_RESPONSE_COLLECTIONS[number]
const prefix = 'learn-v2.personal-content-page.v1:'
const continuation = z.object({
  owner: z.string(), collection: z.enum(PERSONAL_RESPONSE_COLLECTIONS),
  pending: z.array(z.string()).min(1).max(8), cursor: z.string(), done: z.boolean(),
  splitCursor: z.string().nullish(), pageStatus: z.enum(['SplitRecommended', 'SplitRequired']).nullish(),
}).strict()
type PagePosition = Pick<z.infer<typeof continuation>, 'cursor' | 'done' | 'splitCursor' | 'pageStatus'>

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
// Only identifiers are carried; every resumed row is read and authorized again.
export async function personalResponsePage<C extends Collection, R>(ctx: QueryCtx, userId: string, collection: C,
  options: PageOptions, project: (row: Doc<C>) => Promise<R>, pilotPartition = false) {
  let rows: Doc<C>[]
  let position: PagePosition
  if (options.cursor?.startsWith(prefix)) {
    const parsed = continuation.parse(JSON.parse(options.cursor.slice(prefix.length)))
    if (parsed.owner !== userId || parsed.collection !== collection) throw new Error('Export continuation unavailable')
    rows = []
    for (const value of parsed.pending) {
      const id = ctx.db.normalizeId(collection, value)
      if (!id) throw new Error('Export continuation unavailable')
      const row = await ctx.db.get(collection, id)
      if (row && row.userId !== userId) throw new Error('Export continuation unavailable')
      if (row) rows.push(row)
    }
    position = parsed
  }
  else {
    const result = await personalOwnerPage(ctx, userId, collection, options, pilotPartition)
    rows = result.page
    position = { cursor: result.continueCursor, done: result.isDone, splitCursor: result.splitCursor, pageStatus: result.pageStatus }
  }
  rows = await personalArchiveRows(ctx, userId, collection, rows, usesOrdinaryExportPartition(collection, options.cursor, pilotPartition))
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
  if (pending.length) return { ...split, page, isDone: false,
    continueCursor: prefix + JSON.stringify({ owner: userId, collection, pending, cursor, done, ...split }) }
  return { ...split, page, isDone: done, continueCursor: cursor }
}
