import { AsyncLocalStorage } from 'node:async_hooks'
import { isDeepStrictEqual } from 'node:util'
import type { TestConvex } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { convexToJson, ConvexError, type JSONValue, type Value } from 'convex/values'
import type { MutationCtx, QueryCtx } from '../../../convex/_generated/server'
import type schema from '../../../convex/schema'

export type Backend = TestConvex<typeof schema>
export type Owner = ReturnType<Backend['withIdentity']>
export type ModuleLoaders = Record<string, () => Promise<unknown>>
export type FunctionKind = 'query' | 'mutation' | 'action'
type ReadContext = QueryCtx | MutationCtx
type Cost = { bytes: number, documents: number, ranges: number, indexes: Record<string, number>, writes: number, scheduled: number }
type Sample = { outcome: JSONValue, cost: Cost, documents: JSONValue[], jobs: JSONValue[] }
export type TableSnapshot = Record<string, Map<string, Record<string, JSONValue>>>

const measurement = new AsyncLocalStorage<{ cost: Cost, entered: Set<string>, inTransaction?: true }>()

function observeIndexes(ctx: ReadContext, indexes: Cost['indexes']) {
  return { ...ctx, db: new Proxy(ctx.db, {
    get(db, property) {
      const method: unknown = Reflect.get(db, property)
      if (typeof method !== 'function') return method
      if (property !== 'query') return method.bind(db)
      return (table: string) => {
        const query: object = Reflect.apply(method, db, [table])
        return new Proxy(query, {
          get(builder, methodKey) {
            const queryMethod: unknown = Reflect.get(builder, methodKey)
            if (typeof queryMethod !== 'function') return queryMethod
            if (methodKey !== 'withIndex') return queryMethod.bind(builder)
            return (name: string, ...args: unknown[]) => {
              const key = `${table}.${name}`
              indexes[key] = (indexes[key] ?? 0) + 1
              return Reflect.apply(queryMethod, builder, [name, ...args]) as unknown
            }
          },
        })
      }
    },
  }) }
}

export function measuredModules(modules: ModuleLoaders): ModuleLoaders {
  return Object.fromEntries(Object.entries(modules).map(([path, load]) => [path, async () => {
    const module = path.replace(/^.*\/convex\//u, '').replace(/\.[cm]?[jt]sx?$/u, '')
    const exports = await load() as Record<string, unknown>
    return Object.fromEntries(Object.entries(exports).map(([name, fn]) => {
      if (typeof fn !== 'function' || !('isMutation' in fn || 'isQuery' in fn || 'isAction' in fn)) return [name, fn]
      const action = 'isAction' in fn
      return [name, new Proxy(fn, {
        get(registration, property) {
          const handler: unknown = Reflect.get(registration, property)
          if (property !== '_handler' || typeof handler !== 'function') return handler
          return async (ctx: ReadContext, args: Value) => {
            const scope = measurement.getStore()
            scope?.entered.add(`${module}:${name}`)
            if (!scope || action || scope.inTransaction) return await Reflect.apply(handler, registration, [ctx, args])
            return await measurement.run({ ...scope, inTransaction: true }, async () => {
              try { return await Reflect.apply(handler, registration, [observeIndexes(ctx, scope.cost.indexes), args]) }
              finally {
                const { bytesRead, documentsRead, databaseQueries, documentsWritten, functionsScheduled } = await ctx.meta.getTransactionMetrics()
                scope.cost.bytes += bytesRead.used
                scope.cost.documents += documentsRead.used
                scope.cost.ranges += databaseQueries.used
                scope.cost.writes += documentsWritten.used
                scope.cost.scheduled += functionsScheduled.used
              }
            })
          }
        },
      })]
    }))
  }]))
}

export function normalizeDocs(rows: ({ _id: string, _creationTime: number } & Record<string, Value>)[]) {
  if (rows.length > 256) throw new Error('The registration fixture exceeds its snapshot bound')
  return new Map(rows.map(({ _id, _creationTime: _time, ...fields }) => [_id, convexToJson(fields) as Record<string, JSONValue>]))
}

async function snapshot(t: Backend, tables: (keyof typeof schema.tables)[]): Promise<TableSnapshot> {
  const rows = await t.run(async ctx => {
    const entries = await Promise.all(tables.map(async table => [table, await ctx.db.query(table).take(257)] as const))
    return [
      ...entries,
      ['_storage', await ctx.db.system.query('_storage').take(257)] as const,
      ['_scheduled_functions', await ctx.db.system.query('_scheduled_functions').take(257)] as const,
    ]
  })
  return Object.fromEntries(rows.map(([table, documents]) => [table, normalizeDocs(documents)]))
}

export function persistedChanges(before: TableSnapshot, after: TableSnapshot) {
  const documents: JSONValue[] = [], jobs: JSONValue[] = []
  for (const table of Object.keys(after).sort()) {
    const previous = before[table]!, current = after[table]!
    const changes = table === '_scheduled_functions' ? jobs : documents
    for (const id of [...new Set([...previous.keys(), ...current.keys()])].sort()) {
      const old = previous.get(id), saved = current.get(id)
      if (!old || !saved) {
        changes.push({ table, id, ...(saved ? { inserted: saved } : { deleted: old! }) })
        continue
      }
      const fields: Record<string, JSONValue> = {}
      for (const key of new Set([...Object.keys(old), ...Object.keys(saved)])) {
        if (isDeepStrictEqual(old[key], saved[key])) continue
        fields[key] = { ...(Object.hasOwn(old, key) ? { before: old[key]! } : {}),
          ...(Object.hasOwn(saved, key) ? { after: saved[key]! } : {}) }
      }
      if (Object.keys(fields).length) changes.push({ table, id, fields })
    }
  }
  return { documents, jobs }
}

export async function observeParityCase(t: Backend, tables: (keyof typeof schema.tables)[], readOnly: boolean, run: () => Promise<JSONValue>,
  extraSnapshot?: () => Promise<TableSnapshot>): Promise<Sample> {
  const take = async () => ({ ...await snapshot(t, tables), ...await extraSnapshot?.() })
  const before = readOnly ? null : await take()
  const cost: Cost = { bytes: 0, documents: 0, ranges: 0, indexes: {}, writes: 0, scheduled: 0 }
  const outcome = await measurement.run({ cost, entered: new Set() }, run)
  const changes = before ? persistedChanges(before, await take()) : { documents: [], jobs: [] }
  return { outcome, cost, ...changes }
}

export async function invokeRegistration(owner: Owner, kind: FunctionKind, name: string, args: Record<string, Value>): Promise<JSONValue> {
  let result: JSONValue
  try {
    const value = kind === 'query' ? await owner.query(makeFunctionReference<'query'>(name), args)
      : kind === 'mutation' ? await owner.mutation(makeFunctionReference<'mutation'>(name), args)
        : await owner.action(makeFunctionReference<'action'>(name), args)
    result = { status: 'ok', value: convexToJson(value) }
  } catch (error) {
    result = { status: 'error', value: error instanceof ConvexError ? convexToJson(error.data)
      : error instanceof Error ? error.message : String(error) }
  }
  const scope = measurement.getStore()
  if (scope && !scope.entered.has(name)) throw new Error(`Fixture did not enter the registered handler: ${name}`)
  return result
}

export type ParityAllowance = {
  compactIndexes?: ReadonlySet<string>
  indexSubstitutions?: readonly (readonly [from: string, to: string])[]
  savings?: { bytes?: number, documents?: number, ranges?: number }
}

export function assertExactParity(name: string, actual: Sample, expected: Sample, compactRange?: string | ParityAllowance) {
  const { indexes: actualIndexes, ...cost } = actual.cost
  const { indexes: expectedIndexes, ...expectedCost } = expected.cost
  if (!expectedIndexes || Array.isArray(expectedIndexes)) throw new Error(`${name} is missing its pinned index trace`)
  if (typeof compactRange === 'string') {
    if (cost.ranges === expectedCost.ranges + 1) {
      const allowed = { ...expectedIndexes, [compactRange]: (expectedIndexes[compactRange] ?? 0) + 1 }
      if (!isDeepStrictEqual(actualIndexes, allowed)) throw new Error(`${name} did not use its allowed compact index`)
      cost.ranges--
    }
  } else if (compactRange) {
    if (compactRange.savings) {
      expectedCost.bytes += compactRange.savings.bytes ?? 0
      expectedCost.documents += compactRange.savings.documents ?? 0
      expectedCost.ranges += compactRange.savings.ranges ?? 0
    }
    if (cost.ranges > expectedCost.ranges) {
      const normalized: Record<string, number> = { ...actualIndexes }
      for (const [from, to] of compactRange.indexSubstitutions ?? []) {
        const missing = (expectedIndexes[from] ?? 0) - (normalized[from] ?? 0)
        const added = (normalized[to] ?? 0) - (expectedIndexes[to] ?? 0)
        if (missing > 0 && added === missing) {
          normalized[from] = (normalized[from] ?? 0) + missing
          if ((normalized[to] ?? 0) === missing) Reflect.deleteProperty(normalized, to)
          else normalized[to] = (normalized[to] ?? 0) - missing
        }
      }
      let extraCompact = 0
      for (const key of compactRange.compactIndexes ?? []) {
        const delta = (normalized[key] ?? 0) - (expectedIndexes[key] ?? 0)
        if (delta > 0) {
          extraCompact += delta
          if ((normalized[key] ?? 0) === delta) Reflect.deleteProperty(normalized, key)
          else normalized[key] = (normalized[key] ?? 0) - delta
        }
      }
      if (extraCompact > 0) {
        if (!isDeepStrictEqual(normalized, expectedIndexes)) throw new Error(`${name} did not match allowed compact indexes`)
        cost.ranges -= extraCompact
      }
    }
  }
  const compared = { ...actual, cost }
  const pinned = { ...expected, cost: expectedCost }
  if (isDeepStrictEqual(compared, pinned)) return
  const fields = (['outcome', 'documents', 'jobs', 'cost'] as const).filter(key => !isDeepStrictEqual(compared[key], pinned[key]))
  throw new Error(`${name} differs from its pinned evidence (${fields.join(', ') || 'sample shape'})`)
}

export function requireRegistrationEvidence(registrations: ReadonlyMap<string, boolean>, executed: ReadonlySet<string>,
  dispositions: ReadonlySet<string>, devNames: ReadonlySet<string>, disabled: ReadonlySet<string>) {
  const errors: string[] = []
  for (const [name, affected] of registrations) {
    if (affected && dispositions.has(name)) errors.push(`Disposition reaches changed code: ${name}`)
    if (!devNames.has(name) && (!disabled.has(name) || !executed.has(name))) errors.push(`Missing executed disabled case: ${name}`)
    if (affected && !executed.has(name)) errors.push(`Missing executed parity case: ${name}`)
  }
  for (const name of [...executed, ...dispositions, ...disabled]) if (!registrations.has(name)) errors.push(`Unknown registration: ${name}`)
  if (errors.length) throw new Error(errors.sort().join('\n'))
}
