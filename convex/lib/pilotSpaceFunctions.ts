import { makeFunctionReference } from 'convex/server'
import { asObjectValidator, type GenericValidator, type PropertyValidators } from 'convex/values'
import * as server from '../_generated/server'
import { assertInternalPilotGenerationAllowed, assertPilotGenerationAllowed, assertStoredOrdinaryScope, assertUnloadedPilotRoots, hasStoredPilotScope, pilotMarkerReadContext, pilotTargets, storesPilotScope, type PilotTarget } from './learnV2PilotBoundary'
import { isPilotScopedTable, scopeFields } from './learnV2PilotReferences'
import { protectLearnCheckWrites } from './learnV2PilotCheckDisposition'

export type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server'

const checkActionTarget = makeFunctionReference<'query', { targets: PilotTarget[], ownerId?: string, internalCall?: boolean }, null>('learnV2PilotSpaces:assertActionTarget')
type Context = server.QueryCtx | server.MutationCtx | server.ActionCtx
type Definition = {
  args: PropertyValidators | GenericValidator
  handler: (ctx: Context, args: unknown) => unknown
}

async function guardUsingStoredScope(ctx: server.QueryCtx | server.MutationCtx, targets: PilotTarget[], internal: boolean, owner: string | undefined,
  handler: (ctx: Context) => unknown) {
  const check = (targets: PilotTarget[]) => internal ? assertInternalPilotGenerationAllowed(ctx, targets, owner) : assertPilotGenerationAllowed(ctx, targets, owner)
  const unresolved = new Map<string, PilotTarget>()
  const other: PilotTarget[] = []
  for (const target of targets) {
    if (!storesPilotScope(target.table)) other.push(target)
    else {
      const id = ctx.db.normalizeId(target.table, target.id)
      if (id) unresolved.set(id, { table: target.table, id })
    }
  }
  if (!other.length && !unresolved.size) return await handler(ctx)
  const userId = owner ?? (await ctx.auth.getUserIdentity())?.tokenIdentifier
  let denied: unknown
  let pending: Promise<void> | undefined
  const finish = async () => {
    if (denied) throw denied
    if (other.length || unresolved.size) await (pending ??= check([...other, ...unresolved.values()]))
  }
  const beforeWrite = (target: object, method: (...args: never[]) => unknown) => async (...args: unknown[]) => {
    await finish()
    if (userId && unresolved.size) await assertUnloadedPilotRoots(ctx, userId, unresolved.values())
    return Reflect.apply(method, target, args)
  }
  const observe = (row: unknown) => {
    if (!row || typeof row !== 'object' || !('_id' in row) || typeof row._id !== 'string' || !unresolved.has(row._id)) return
    if ((userId ? 'userId' in row && row.userId === userId : internal) && hasStoredPilotScope(row)) {
      try { assertStoredOrdinaryScope(row) }
      catch (error) { denied = error; throw error }
    }
    unresolved.delete(row._id)
  }
  const readQuery = (query: object): object => new Proxy(query, { get(target, key) {
    const method: unknown = Reflect.get(target, key)
    if (typeof method !== 'function') return method
    if (key === 'withIndex' || key === 'withSearchIndex' || key === 'order' || key === 'filter')
      return (...args: unknown[]) => readQuery(Reflect.apply(method, target, args))
    if (key === 'take' || key === 'collect' || key === 'paginate' || key === 'first' || key === 'unique') return async (...args: unknown[]) => {
      const result: unknown = await Reflect.apply(method, target, args)
      const rows = key === 'paginate' && result && typeof result === 'object' && 'page' in result ? result.page : result
      if (Array.isArray(rows)) rows.forEach(observe)
      else observe(rows)
      return result
    }
    return method.bind(target)
  } })
  const db = new Proxy(ctx.db, {
    get(target, key) {
      const method: unknown = Reflect.get(target, key)
      if (typeof method !== 'function') return method
      if (key === 'get') return async (...args: unknown[]) => {
        const row = await Reflect.apply(method, target, args)
        observe(row)
        return row
      }
      if (key === 'query' && unresolved.size) return (...args: unknown[]) => readQuery(Reflect.apply(method, target, args))
      if (key === 'insert' || key === 'patch' || key === 'replace' || key === 'delete') return beforeWrite(target, method as (...args: never[]) => unknown)
      return method.bind(target)
    },
  })
  const guardedEffects = <T extends object>(target: T, keys: string[]) => new Proxy(target, {
    get(target, key) {
      const method: unknown = Reflect.get(target, key)
      return typeof method === 'function' && typeof key === 'string' && keys.includes(key) ? beforeWrite(target, method as (...args: never[]) => unknown) : method
    },
  })
  const guarded = new Proxy(ctx, { get(target, key) {
    if (key === 'db') return db
    if (key === 'scheduler' && 'scheduler' in target) return guardedEffects(target.scheduler, ['runAt', 'runAfter', 'cancel'])
    if (key === 'storage') return guardedEffects(target.storage, ['store', 'delete', 'generateUploadUrl'])
    const value: unknown = Reflect.get(target, key)
    return key === 'runMutation' && typeof value === 'function' ? beforeWrite(target, value as (...args: never[]) => unknown) : value
  } })
  let result
  try { result = await handler(guarded) }
  catch (error) { await finish(); throw error }
  await finish()
  return result
}

function withPilotContext<Builder>(builder: Builder): Builder {
  const register = builder as (definition: Definition) => unknown
  return ((definition: Definition) => register({ ...definition,
    handler: (ctx, args) => definition.handler('db' in ctx ? protectLearnCheckWrites(pilotMarkerReadContext(ctx)) : ctx, args),
  })) as Builder
}

function guarded<Builder>(builder: Builder, internal = false): Builder {
  const register = withPilotContext(builder) as (definition: Definition) => unknown
  return ((definition: Definition) => {
    if (!definition?.args || typeof definition.handler !== 'function') throw new Error('A registered function needs validated arguments')
    const validator = asObjectValidator(definition.args)
    const hasScope = [...scopeFields(validator)].some(field => field.tables.some(isPilotScopedTable))
    const ownerFields = internal && validator.kind === 'object'
      ? ['tokenIdentifier', 'userId', 'ownerId'].filter(key => validator.fields[key]?.kind === 'string') : []
    return register({
      ...definition,
      async handler(ctx, args) {
        if (hasScope) {
          const targets = [...pilotTargets(validator, args)]
          const input = args as Record<string, unknown>
          const owner = ownerFields.map(key => input[key]).find(value => typeof value === 'string')
          if ('db' in ctx) {
            if (targets.length) return await guardUsingStoredScope(ctx, targets, internal, owner, scoped => definition.handler(scoped, args))
          } else {
            if (targets.length) await ctx.runQuery(checkActionTarget, { targets, ...(owner ? { ownerId: owner } : {}), ...(internal ? { internalCall: true } : {}) })
          }
        }
        return await definition.handler(ctx, args)
      },
    })
  }) as Builder
}

export const query = guarded(server.query)
export const mutation = guarded(server.mutation)
export const action = guarded(server.action)
export const internalQuery = guarded(server.internalQuery, true)
export const internalMutation = guarded(server.internalMutation, true)
export const internalAction = guarded(server.internalAction, true)

export const pilotQuery = withPilotContext(server.query)
export const pilotMutation = withPilotContext(server.mutation)
export const pilotInternalQuery = withPilotContext(server.internalQuery)
export const pilotInternalMutation = withPilotContext(server.internalMutation)
