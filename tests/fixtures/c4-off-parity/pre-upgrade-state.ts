import { makeFunctionReference, type GenericDatabaseWriter, type GenericDataModel } from 'convex/server'
import { jsonToConvex, type GenericId, type JSONValue, type Value } from 'convex/values'
import { expect, vi } from 'vitest'
import type { MutationCtx } from '../../../convex/_generated/server'
import { states } from './c5-state-dev-24532072.json'
import coldCanvas from './c5-canvas-cold-dev-24532072.json'
import preparedCanvas from './c5-canvas-prepared-dev-24532072.json'
import delayedToday from './c5-today-delayed-dev-24532072.json'
import nativeReflow from './c5-native-reflow-dev-24532072.json'

type DevAction = { table: string, value: Record<string, JSONValue>, id: string }
  | { patch: string, value: Record<string, JSONValue> }
  | { remove: string }
  | { schedule: string, at: number, args: Record<string, JSONValue>, id: string }
  | { reserve: number }

const native = states['native.dev-application']
const devStates = { ...states, 'canvas.dev-cold': coldCanvas, 'today.dev-delayed': delayedToday,
  'canvas.dev-prepared': { ...coldCanvas, actions: [...coldCanvas.actions, ...preparedCanvas.actions] },
  'native.dev-reflow': { ...native, ...nativeReflow, actions: [...native.actions, ...nativeReflow.actions] } }

export async function restoreDevState<Key extends keyof typeof devStates>(run: (apply: (ctx: MutationCtx) => Promise<void>) => Promise<void>, key: Key) {
  const state = devStates[key]
  const { now, actions } = state as unknown as { now: number, actions: DevAction[] }
  vi.setSystemTime(now)
  await run(async ctx => {
    const db = ctx.db as GenericDatabaseWriter<GenericDataModel>
    for (const action of actions) {
      if ('reserve' in action) {
        for (let slot = 0; slot < action.reserve; slot++)
          await ctx.db.delete(await ctx.db.insert('users', { tokenIdentifier: 'omitted-snapshot-record', name: 'Omitted snapshot record' }))
      } else if ('schedule' in action) {
        expect(await ctx.scheduler.runAt(action.at, makeFunctionReference<'mutation'>(action.schedule),
          jsonToConvex(action.args) as Record<string, Value>)).toBe(action.id)
      } else if ('table' in action) {
        expect(await db.insert(action.table, jsonToConvex(action.value) as Record<string, Value>)).toBe(action.id)
      } else if ('remove' in action) {
        await db.delete(action.remove as GenericId<string>)
      } else {
        const patch = Object.fromEntries(Object.entries(action.value).map(([field, value]) => [field,
          value && typeof value === 'object' && '$undefined' in value ? undefined : jsonToConvex(value)]))
        await db.patch(action.patch as GenericId<string>, patch)
      }
    }
  })
  return state
}
