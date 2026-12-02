import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getDocumentSize, type Value } from 'convex/values'
import { remainingPrivacyReadBudget } from './learnV2PrivacyReadContext'

type ReadCtx = QueryCtx | MutationCtx
const DOCUMENT_BYTES = 1024 * 1024
export const TODAY_WRITE_HEADROOM = 2 * DOCUMENT_BYTES

export class LearnAuthorityReadLimit extends Error {}

export async function requireLearnAuthorityReadRoom(ctx: ReadCtx, documents = 1) {
  const { bytesRead, documentsRead, databaseQueries } = await ctx.meta.getTransactionMetrics()
  if (bytesRead.remaining < documents * DOCUMENT_BYTES + TODAY_WRITE_HEADROOM || documentsRead.remaining < documents + 16
    || databaseQueries.remaining < documents + 16 || remainingPrivacyReadBudget(ctx) < documents + 1)
    throw new LearnAuthorityReadLimit('Learn authority cannot be verified within the read budget')
}

export async function readLearnAuthorityDocument<T extends TableNames>(ctx: ReadCtx, id: Id<T>): Promise<Doc<T> | null> {
  await requireLearnAuthorityReadRoom(ctx)
  return await ctx.db.get(id)
}

export async function readLearnAuthorityRows<T extends Record<string, Value>>(ctx: ReadCtx, range: AsyncIterable<T>, maximumRows: number, maximumBytes: number) {
  const rows: T[] = []
  const iterator = range[Symbol.asyncIterator]()
  let bytes = 0
  try {
    for (;;) {
      await requireLearnAuthorityReadRoom(ctx)
      const next = await iterator.next()
      if (next.done) return rows
      bytes += getDocumentSize(next.value)
      if (bytes > maximumBytes || rows.length === maximumRows) return null
      rows.push(next.value)
    }
  } finally {
    await iterator.return?.()
  }
}

export async function hasTodayReadRoom(ctx: ReadCtx, maximumDocuments: number, reserve = TODAY_WRITE_HEADROOM) {
  const { bytesRead } = await ctx.meta.getTransactionMetrics()
  return bytesRead.remaining >= maximumDocuments * 1024 * 1024 + reserve
}

export async function readTodayPreparationRows<T>(ctx: ReadCtx, query: AsyncIterable<T>, limit: number): Promise<T[] | null> {
  const rows: T[] = []
  const iterator = query[Symbol.asyncIterator]()
  try {
    while (rows.length < limit) {
      if (!await hasTodayReadRoom(ctx, 1)) return null
      const item = await iterator.next()
      if (item.done) break
      rows.push(item.value)
    }
    return rows
  } finally {
    await iterator.return?.()
  }
}
