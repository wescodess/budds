export const ORDINARY_PARITY_DEV = '640baa23b9e1fcbc33ba2219baac3143a89cb3a3'
export const ORDINARY_PARITY_RECORD_MODE = 'LEARN_V2_ORDINARY_PARITY_BASELINE'
export const ORDINARY_PARITY_TEST = '[ordinary parity]'

export type ParityCost = { ranges: number, rows: number, writes: number }
export type ParityEvidence = Record<string, unknown>

export type ParitySavings = { ranges: number, rows: number, reason: string }

export function assertOrdinaryParityCost(id: string, actual: ParityCost, dev: ParityCost, compactLookup: 0 | 1 = 0,
  savings?: ParitySavings) {
  const expected = { ranges: dev.ranges - (savings?.ranges ?? 0), rows: dev.rows - (savings?.rows ?? 0), writes: dev.writes }
  const ranges = actual.ranges - expected.ranges
  if (actual.rows !== expected.rows || actual.writes !== expected.writes || ranges < 0 || ranges > compactLookup) {
    throw new Error(`${id} measured ${JSON.stringify(actual)} against expected ${JSON.stringify(expected)} (compact range allowance ${compactLookup})`)
  }
}

export function assertExecutedParityCases(required: Iterable<string>, passed: Iterable<string>) {
  const ran = new Set(passed)
  const missing = [...required].filter(id => !ran.has(id)).sort()
  if (missing.length) throw new Error(`Parity cases missing successful execution: ${missing.join(', ')}`)
}
