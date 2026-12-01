import { makeFunctionReference } from 'convex/server'
import { asObjectValidator, type GenericValidator, type PropertyValidators } from 'convex/values'
import * as server from '../_generated/server'
import { assertPilotGenerationAllowed, pilotTargets, type PilotTarget } from './learnV2PilotBoundary'

export type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server'

const checkActionTarget = makeFunctionReference<'query', { targets: PilotTarget[] }, null>('learnV2PilotSpaces:assertActionTarget')
type Context = server.QueryCtx | server.MutationCtx | server.ActionCtx
type Definition = {
  args: PropertyValidators | GenericValidator
  handler: (ctx: Context, args: unknown) => unknown
}

function guarded<Builder>(builder: Builder): Builder {
  const register = builder as (definition: Definition) => unknown
  return ((definition: Definition) => {
    if (!definition?.args || typeof definition.handler !== 'function') throw new Error('A registered function needs validated arguments')
    const validator = asObjectValidator(definition.args)
    return register({
      ...definition,
      async handler(ctx, args) {
        const targets = [...pilotTargets(validator, args)]
        if (targets.length && 'db' in ctx) await assertPilotGenerationAllowed(ctx, targets)
        else if (targets.length) await (ctx as server.ActionCtx).runQuery(checkActionTarget, { targets })
        return await definition.handler(ctx, args)
      },
    })
  }) as Builder
}

export const query = guarded(server.query)
export const mutation = guarded(server.mutation)
export const action = guarded(server.action)
export const internalQuery = guarded(server.internalQuery)
export const internalMutation = guarded(server.internalMutation)
export const internalAction = guarded(server.internalAction)
