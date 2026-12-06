import { AsyncLocalStorage } from 'node:async_hooks'
import type { Value } from 'convex/values'
import { expect, TestRunner } from 'vitest'
import type { QueryCtx } from '../../convex/_generated/server'
import reviewedChanges from '../fixtures/learn-v2-pilot-cost/ordinary-parity-reviewed-changes.json'
import { assertOrdinaryParityCost, ORDINARY_PARITY_DEV, ORDINARY_PARITY_RECORD_MODE, type ParityCost, type ParityEvidence } from './ordinary-parity-contract'

export const recordingOrdinaryParity = process.env[ORDINARY_PARITY_RECORD_MODE] === ORDINARY_PARITY_DEV

export function recordOrdinaryParityCase(id: string, observation: unknown = true) {
  const test = TestRunner.getCurrentTest()
  if (!test) throw new Error(`No running test for parity case ${id}`)
  const meta = test.meta as { ordinaryParityCases?: ParityEvidence }
  const cases = meta.ordinaryParityCases ??= {}
  cases[id] = observation
}

export function expectWorkerParity(
  id: string,
  measured: unknown,
  golden: unknown,
  idlePilot = false,
  compactLookup: 0 | 1 = 0,
) {
  if (!recordingOrdinaryParity) {
    const reviewed = !idlePilot
      ? (reviewedChanges.workers as Record<string, { reason: string, expected: unknown }>)[id]
      : undefined
    if (reviewed) {
      expect(reviewed.reason.trim(), `${id} reviewed change reason`).not.toBe('')
      expect(measured, id).toEqual(reviewed.expected)
    }
    else if (compactLookup > 0 && measured && golden && typeof measured === 'object' && typeof golden === 'object'
      && 'ranges' in measured && 'rows' in measured && 'writes' in measured
      && 'ranges' in golden && 'rows' in golden && 'writes' in golden) {
      const { ranges: actualRanges, rows: actualRows, writes: actualWrites, ...actualRest } = measured as Record<string, unknown> & ParityCost
      const { ranges: expectedRanges, rows: expectedRows, writes: expectedWrites, ...expectedRest } = golden as Record<string, unknown> & ParityCost
      expect(actualRest, id).toEqual(expectedRest)
      assertOrdinaryParityCost(
        id,
        { ranges: actualRanges, rows: actualRows, writes: actualWrites },
        { ranges: expectedRanges, rows: expectedRows, writes: expectedWrites },
        compactLookup,
      )
    }
    else expect(measured, id).toEqual(golden)
  }
  recordOrdinaryParityCase(`${idlePilot ? 'worker-idle' : 'worker'}:${id}`, recordingOrdinaryParity ? measured : true)
}

export async function addOrdinaryTransactionCost(ctx: QueryCtx, cost: ParityCost) {
  const metrics = await ctx.meta.getTransactionMetrics()
  cost.ranges += metrics.databaseQueries.used
  cost.rows += metrics.documentsRead.used
  cost.writes += metrics.documentsWritten.used
}

const transaction = new AsyncLocalStorage<boolean>()

export function instrumentOrdinaryTransactions(modules: Record<string, () => Promise<unknown>>, cost: ParityCost) {
  return Object.fromEntries(Object.entries(modules).map(([path, load]) => [path, async () => {
    const loaded = await load() as Record<string, unknown>
    return Object.fromEntries(Object.entries(loaded).map(([name, registered]) => {
      if (typeof registered !== 'function' || !(('isQuery' in registered && registered.isQuery) || ('isMutation' in registered && registered.isMutation)))
        return [name, registered]
      return [name, new Proxy(registered, { get(target, key) {
        const handler: unknown = Reflect.get(target, key)
        if (key !== '_handler' || typeof handler !== 'function') return handler
        return async (ctx: QueryCtx, args: Value) => {
          const invoke = () => Reflect.apply(handler, target, [ctx, args])
          if (transaction.getStore()) return await invoke()
          return await transaction.run(true, async () => {
            try { return await invoke() }
            finally { await addOrdinaryTransactionCost(ctx, cost) }
          })
        }
      } })]
    }))
  }]))
}
