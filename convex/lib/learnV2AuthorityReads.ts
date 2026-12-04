import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { PaginationOptions } from 'convex/server'
import { ConvexError, getDocumentSize, type ObjectType, type PropertyValidators, type Value } from 'convex/values'
import { PrivacyReadBudgetExceeded, remainingPrivacyReadBudget } from './learnV2PrivacyReadContext'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'

type ReadCtx = QueryCtx | MutationCtx
const DOCUMENT_BYTES = 1024 * 1024
export const TODAY_WRITE_HEADROOM = 2 * DOCUMENT_BYTES

export class LearnAuthorityReadLimit extends Error {}

const budgetKey = Symbol('learnReadBudget')
const budgetCode = 'learn_transaction_read_budget'
const budgets = new WeakMap<ReadCtx['meta'], { tail: Promise<unknown> }>()

export function throwLearnReadBudgetExceeded(): never {
  throw new ConvexError({ code: budgetCode })
}

export function isLearnReadBudgetExceeded(error: unknown) {
  return error instanceof ConvexError && typeof error.data === 'object' && error.data !== null
    && 'code' in error.data && error.data.code === budgetCode
}

export function isLearnReadIncomplete(error: unknown) {
  return error instanceof LearnAuthorityReadLimit || error instanceof PrivacyReadBudgetExceeded || isLearnReadBudgetExceeded(error)
}

type ReadMetrics = Awaited<ReturnType<ReadCtx['meta']['getTransactionMetrics']>>

function fits({ bytesRead, documentsRead, databaseQueries }: ReadMetrics, documents: number, ranges: number, reserve = DOCUMENT_BYTES) {
  return bytesRead.remaining >= documents * DOCUMENT_BYTES + reserve
    && documentsRead.remaining > documents && databaseQueries.remaining > ranges
}

function readBudget(ctx: ReadCtx) {
  const budget = budgets.get(ctx.meta) ?? { tail: Promise.resolve() }
  budgets.set(ctx.meta, budget)
  return function run<T>(read: (metrics: ReadMetrics) => T | Promise<T>) {
    // The native meter is shared by parallel reads. Check it immediately before each syscall.
    const result = budget.tail.then(async () => read(await ctx.meta.getTransactionMetrics()))
    budget.tail = result.catch(() => undefined)
    return result
  }
}

function boundedQuery(query: object, run: ReturnType<typeof readBudget>, filtered = false): object {
  const iterator = () => {
    if (filtered) throwLearnReadBudgetExceeded()
    let source: AsyncIterator<unknown> | undefined
    return {
      next: () => run(async metrics => {
        if (!fits(metrics, 1, source ? 0 : 1)) throwLearnReadBudgetExceeded()
        source ??= (query as AsyncIterable<unknown>)[Symbol.asyncIterator]()
        return await source.next()
      }),
      return: async () => await source?.return?.() ?? { done: true as const, value: undefined },
    }
  }
  async function take(limit: number) {
    const rows: unknown[] = []
    const stream = iterator()
    try {
      while (rows.length < limit) {
        const next = await stream.next()
        if (next.done) break
        rows.push(next.value)
      }
    } finally { await stream.return() }
    return rows
  }
  return new Proxy(query, {
    get(target, property) {
      if (property === Symbol.asyncIterator) return iterator
      const method: unknown = Reflect.get(target, property)
      if (typeof method !== 'function') return method
      if (['withIndex', 'withSearchIndex', 'fullTableScan', 'order', 'filter'].includes(String(property))) {
        return (...args: unknown[]) => boundedQuery(Reflect.apply(method, target, args) as object, run, filtered || property === 'filter')
      }
      if (property === 'first' || property === 'unique' || property === 'take') return (...args: unknown[]) => {
        const size = property === 'unique' ? 2 : property === 'first' ? 1 : Number(args[0])
        if (filtered || !Number.isSafeInteger(size) || size < 0) throwLearnReadBudgetExceeded()
        return run(async metrics => fits(metrics, size, 1) ? { value: await (Reflect.apply(method, target, args) as Promise<unknown>) } : null)
          .then(async fast => {
            if (fast) return await fast.value
            const rows = await take(size)
            if (property === 'unique' && rows.length > 1) throw new Error('Learn query returned more than one result')
            return property === 'take' ? rows : rows[0] ?? null
          })
      }
      if (property === 'collect') return () => take(Infinity)
      if (property === 'paginate') return (options: PaginationOptions) => run(metrics => {
        if (!fits(metrics, 2, 1, 0)) throwLearnReadBudgetExceeded()
        const maximumRowsRead = Math.min(options.maximumRowsRead ?? Infinity, metrics.documentsRead.remaining - 2)
        const maximumBytesRead = Math.min(options.maximumBytesRead ?? Infinity, metrics.bytesRead.remaining - 2 * DOCUMENT_BYTES)
        return Reflect.apply(method, target, [{ ...options,
          ...(Number.isFinite(maximumRowsRead) ? { maximumRowsRead } : {}),
          ...(Number.isFinite(maximumBytesRead) ? { maximumBytesRead } : {}),
        }]) as Promise<unknown>
      })
      return method.bind(target)
    },
  })
}

export function learnReadContext<T extends ReadCtx>(ctx: T): T {
  if (Reflect.get(ctx.db, budgetKey)) return ctx
  const run = readBudget(ctx)
  const scope = <DB extends object>(db: DB): DB => new Proxy(db, {
    get(target, property) {
      if (property === budgetKey) return true
      const method: unknown = Reflect.get(target, property)
      if (property === 'system' && method && typeof method === 'object') return scope(method)
      if (typeof method !== 'function') return method
      if (property === 'query') return (...args: unknown[]) => boundedQuery(Reflect.apply(method, target, args) as object, run)
      if (property === 'get' || property === 'patch' || property === 'replace' || property === 'delete')
        return (...args: unknown[]) => run(metrics => {
          if (!fits(metrics, 1, property === 'get' ? 1 : 0)) throwLearnReadBudgetExceeded()
          return Reflect.apply(method, target, args) as Promise<unknown>
        })
      return method.bind(target)
    },
  })
  const db = scope(ctx.db)
  return new Proxy(ctx, { get: (target, property) => property === 'db' ? db : Reflect.get(target, property) })
}

export async function withLearnReadBudget<T extends ReadCtx, Result, Unavailable>(ctx: T, handler: (ctx: T) => Promise<Result>, unavailable: Unavailable) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await handler(ctx)
  try { return await handler(learnReadContext(ctx)) }
  catch (error) {
    if (!isLearnReadBudgetExceeded(error)) throw error
    return unavailable
  }
}

export function budgetLearnMutation<Args extends PropertyValidators, Result, Unavailable>(
  dispatch: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<unknown>,
  definition: { args: Args, handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result> }, unavailable: Unavailable,
  observeRefusal?: (ctx: MutationCtx, args: ObjectType<Args>, result?: Result, error?: unknown) => Promise<boolean>,
  options?: { allowWhileResponsesOff?: boolean },
) {
  const execute = async (ctx: MutationCtx, args: ObjectType<Args>) => {
    const result = await definition.handler(ctx, args)
    // Completed refusals can reuse the access and binding reads in this transaction.
    await observeRefusal?.(ctx, args, result)
    return result
  }
  return {
    internal: { ...definition, handler: async (ctx: MutationCtx, args: ObjectType<Args>) => {
      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable
      try { return await execute(learnReadContext(ctx), args) }
      catch (error) {
        if (!isLearnReadIncomplete(error)) throw error
        throwLearnReadBudgetExceeded()
      }
    } },
    public: { args: definition.args, handler: async (ctx: MutationCtx, args: ObjectType<Args>) => {
      const bounded = LEARN_MEASUREMENT_CAPABILITIES.responses
      if (!bounded && !observeRefusal) return await definition.handler(ctx, args)
      try { return bounded ? await dispatch(ctx, args) as Result : await execute(ctx, args) }
      catch (error) {
        if (bounded && isLearnReadBudgetExceeded(error) || await observeRefusal?.(ctx, args, undefined, error)) return unavailable
        throw error
      }
    } },
  }
}

export async function requireLearnAuthorityReadRoom(ctx: ReadCtx, documents = 1) {
  const metrics = await ctx.meta.getTransactionMetrics()
  if (!fits(metrics, documents, documents + 16, TODAY_WRITE_HEADROOM) || metrics.documentsRead.remaining < documents + 16
    || remainingPrivacyReadBudget(ctx) < documents + 1)
    throw new LearnAuthorityReadLimit('Learn authority cannot be verified within the read budget')
}

export async function readLearnAuthorityDocument<T extends TableNames>(ctx: ReadCtx, id: Id<T>): Promise<Doc<T> | null> {
  await requireLearnAuthorityReadRoom(ctx)
  return await learnReadContext(ctx).db.get(id)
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
  return fits(await ctx.meta.getTransactionMetrics(), maximumDocuments, 1, reserve)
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
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    return null
  } finally {
    await iterator.return?.()
  }
}
