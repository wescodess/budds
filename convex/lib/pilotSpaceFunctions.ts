import {
  makeFunctionReference,
  type ArgsArrayForOptionalValidator,
  type ArgsArrayToObject,
  type DefaultArgsForOptionalValidator,
  type RegisteredMutation,
  type ReturnValueForOptionalValidator,
} from 'convex/server'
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
  allowTreatmentSessionJobs?: boolean
}
type PilotInternalMutationBuilder = typeof server.internalMutation & {
  <
    ArgsValidator extends PropertyValidators | GenericValidator,
    ReturnsValidator extends PropertyValidators | GenericValidator,
    ReturnValue extends ReturnValueForOptionalValidator<ReturnsValidator> = ReturnValueForOptionalValidator<ReturnsValidator>,
    OneOrZeroArgs extends ArgsArrayForOptionalValidator<ArgsValidator> = DefaultArgsForOptionalValidator<ArgsValidator>,
  >(mutation: {
    args: ArgsValidator
    returns: ReturnsValidator
    allowTreatmentSessionJobs: true
    handler: (ctx: server.MutationCtx, ...args: OneOrZeroArgs) => ReturnValue
  }): RegisteredMutation<'internal', ArgsArrayToObject<OneOrZeroArgs>, ReturnValue>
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

function protectLegacySessionContentJob<Ctx extends server.QueryCtx | server.MutationCtx>(
  ctx: Ctx,
  args: unknown,
  requireLeaseToken = false,
): Ctx {
  if (!args || typeof args !== 'object' || !('jobId' in args) || typeof args.jobId !== 'string') return ctx
  const hasLeaseToken = 'leaseToken' in args
  if (requireLeaseToken && !hasLeaseToken) return ctx
  const primaryJobId = args.jobId
  let primaryJobType: string | undefined
  let sawStampedTeaching = false
  const reject = (): never => {
    throw new Error(hasLeaseToken ? 'Session-content lease unavailable' : 'Session-content job not found')
  }
  const isStamped = (row: unknown) =>
    Boolean(row && typeof row === 'object' && 'teachingExecutionRef' in row && row.teachingExecutionRef !== undefined)
  const checkQueriedRow = (row: unknown) => {
    if (primaryJobType === 'session_content_generation' && isStamped(row)) {
      sawStampedTeaching = true
      reject()
    }
  }
  const wrapQuery = (query: object): object => new Proxy(query, {
    get(target, key) {
      const method: unknown = Reflect.get(target, key)
      if (typeof method !== 'function') return method
      if (key === 'withIndex' || key === 'withSearchIndex' || key === 'order' || key === 'filter')
        return (...queryArgs: unknown[]) => wrapQuery(Reflect.apply(method, target, queryArgs))
      if (key === 'take' || key === 'collect' || key === 'paginate' || key === 'first' || key === 'unique') {
        return async (...queryArgs: unknown[]) => {
          const result: unknown = await Reflect.apply(method, target, queryArgs)
          const rows = key === 'paginate' && result && typeof result === 'object' && 'page' in result ? result.page : result
          if (Array.isArray(rows)) rows.forEach(checkQueriedRow)
          else checkQueriedRow(rows)
          return result
        }
      }
      if (key === Symbol.asyncIterator) {
        return () => {
          const iterator = Reflect.apply(method, target, []) as AsyncIterator<unknown>
          return {
            [Symbol.asyncIterator]() {
              return this
            },
            async next() {
              const step = await iterator.next()
              if (!step.done) checkQueriedRow(step.value)
              return step
            },
            ...(iterator.return ? { return: iterator.return.bind(iterator) } : {}),
            ...(iterator.throw ? { throw: iterator.throw.bind(iterator) } : {}),
          }
        }
      }
      return method.bind(target)
    },
  })
  const db = new Proxy(ctx.db, {
    get(target, key) {
      const method: unknown = Reflect.get(target, key)
      if (typeof method !== 'function') return method
      if (key === 'get') {
        return async (...getArgs: unknown[]) => {
          const row = await Reflect.apply(method, target, getArgs)
          const requestedId = getArgs.length >= 2 ? getArgs[1] : getArgs[0]
          if (requestedId === primaryJobId && row && typeof row === 'object' && 'type' in row && typeof row.type === 'string') {
            primaryJobType = row.type
            if (row.type === 'session_content_generation' && isStamped(row)) {
              sawStampedTeaching = true
              reject()
            }
          } else if (primaryJobType === 'session_content_generation' && isStamped(row)) {
            if (row && typeof row === 'object' && 'type' in row && row.type === 'session_content_generation') {
              return null
            }
            sawStampedTeaching = true
            reject()
          }
          return row
        }
      }
      if (key === 'query') return (...queryArgs: unknown[]) => wrapQuery(Reflect.apply(method, target, queryArgs))
      if (key === 'insert' || key === 'patch' || key === 'replace' || key === 'delete') {
        return (...writeArgs: unknown[]) => {
          if (sawStampedTeaching) reject()
          return Reflect.apply(method, target, writeArgs)
        }
      }
      return method.bind(target)
    },
  })
  return new Proxy(ctx, { get: (target, key) => (key === 'db' ? db : Reflect.get(target, key)) })
}

function withPilotContext<Builder>(builder: Builder, protectJobLeases = false): Builder {
  const register = builder as (definition: Definition) => unknown
  return ((definition: Definition) => {
    const { allowTreatmentSessionJobs, ...rest } = definition
    const protectLegacyJob = protectJobLeases && allowTreatmentSessionJobs !== true
    return register({ ...rest,
      handler: (ctx, args) => {
        if (!('db' in ctx)) return definition.handler(ctx, args)
        const base = protectLearnCheckWrites(pilotMarkerReadContext(ctx))
        return definition.handler(protectLegacyJob ? protectLegacySessionContentJob(base, args, true) : base, args)
      },
    })
  }) as Builder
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
        const invoke = (activeCtx: Context) => definition.handler(
          internal && 'db' in activeCtx ? protectLegacySessionContentJob(activeCtx, args) : activeCtx,
          args,
        )
        if (hasScope) {
          const targets = [...pilotTargets(validator, args)]
          const input = args as Record<string, unknown>
          const owner = ownerFields.map(key => input[key]).find(value => typeof value === 'string')
          if ('db' in ctx) {
            if (targets.length) return await guardUsingStoredScope(ctx, targets, internal, owner, scoped => invoke(scoped))
          } else {
            if (targets.length) await ctx.runQuery(checkActionTarget, { targets, ...(owner ? { ownerId: owner } : {}), ...(internal ? { internalCall: true } : {}) })
          }
        }
        return await invoke(ctx)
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
export const pilotInternalMutation: PilotInternalMutationBuilder = withPilotContext(server.internalMutation, true)
