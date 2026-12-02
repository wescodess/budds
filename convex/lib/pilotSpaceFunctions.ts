import { makeFunctionReference } from 'convex/server'
import { asObjectValidator, type GenericValidator, type PropertyValidators } from 'convex/values'
import * as server from '../_generated/server'
import { assertInternalPilotGenerationAllowed, assertPilotGenerationAllowed, pilotMarkerReadContext, pilotTargets, type PilotTarget } from './learnV2PilotBoundary'
import { isPilotScopedTable, scopeFields } from './learnV2PilotReferences'

export type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server'

const checkActionTarget = makeFunctionReference<'query', { targets: PilotTarget[], ownerId?: string, internalCall?: boolean }, null>('learnV2PilotSpaces:assertActionTarget')
type Context = server.QueryCtx | server.MutationCtx | server.ActionCtx
type Definition = {
  args: PropertyValidators | GenericValidator
  handler: (ctx: Context, args: unknown) => unknown
}

function withPilotContext<Builder>(builder: Builder): Builder {
  const register = builder as (definition: Definition) => unknown
  return ((definition: Definition) => register({ ...definition,
    handler: (ctx, args) => definition.handler('db' in ctx ? pilotMarkerReadContext(ctx) : ctx, args),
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
          const targets = pilotTargets(validator, args)
          const input = args as Record<string, unknown>
          const owner = ownerFields.map(key => input[key]).find(value => typeof value === 'string')
          if ('db' in ctx) {
            if (internal) await assertInternalPilotGenerationAllowed(ctx, targets, owner)
            else await assertPilotGenerationAllowed(ctx, targets)
          } else {
            const inputs = [...targets]
            if (inputs.length) await ctx.runQuery(checkActionTarget, { targets: inputs, ...(owner ? { ownerId: owner } : {}), ...(internal ? { internalCall: true } : {}) })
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
