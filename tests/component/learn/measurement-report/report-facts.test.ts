import { describe, expect, it } from 'vitest'
import {
  EMPTY_FACTS, NO_READ, buildUnresolved, deriveRead, nextEffects, reduce, requestedStatus, usableSeal, type FactEvent, type ReportFacts,
} from '~/components/learn/measurement-report/reportFacts'
import type { SealedManifest } from '~/components/learn/measurement-report/model'
import { FIXTURE_END, FIXTURE_NOW, FIXTURE_START, SCENARIOS, failedReceipt, sealedManifest, unavailableManifest } from '~~/tests/fixtures/learn-v2-baseline-dashboard'

const seal = (id: string) => sealedManifest(id) as SealedManifest
const BUILDING = unavailableManifest('building', ['report_building'])
const FAILED = failedReceipt()
const cells = SCENARIOS.partial()
const range = { start: FIXTURE_START, end: FIXTURE_END }
const facts = (...events: FactEvent[]): ReportFacts => events.reduce(reduce, EMPTY_FACTS)
const read = (state: ReportFacts, target = 'run_b') => deriveRead(state, target, { range, pending: false })
const request = { id: 'run_b', cutoff: FIXTURE_NOW, range, discovered: true, listed: true, replacedBy: null }
const ownVerified: FactEvent[] = [{ type: 'manifest', run: 'run_b', at: 1, manifest: seal('run_b') }, { type: 'cells', seal: seal('run_b'), at: 2, cells }]
const fallbackVerified: FactEvent[] = [{ type: 'manifest', run: 'run_b', at: 1, manifest: seal('run_a') }, { type: 'cells', seal: seal('run_a'), at: 2, cells }]

describe('Report facts', () => {
  it('prefers the run’s own verified seal over a fallback', () => {
    const state = facts(...fallbackVerified, { type: 'exact', run: 'run_b', at: 3, manifest: seal('run_b') }, { type: 'cells', seal: seal('run_b'), at: 4, cells })
    expect(read(state)).toMatchObject({ state: 'seal', seal: { reportRunId: 'run_b' } })
  }, 20_000)

  it.each([
    ['ordinary', { type: 'manifest', run: 'run_b', at: 3, manifest: FAILED }],
    ['exact', { type: 'exact', run: 'run_b', at: 3, manifest: FAILED }],
  ] as [string, FactEvent][])('withdraws a verified seal on a newer terminal %s status', (_name, event) => {
    expect(read(facts(...ownVerified)).state).toBe('seal')
    expect(read(facts(...ownVerified, event)).state).toBe('unavailable')
  })

  it('hides a refused seal until newer pages verify it, whatever order results arrive in', () => {
    const refused = facts(...ownVerified, { type: 'refused', seal: 'run_b', at: 5 })
    expect(usableSeal(refused, 'run_b')).toBeNull()
    expect(usableSeal(reduce(refused, { type: 'cells', seal: seal('run_b'), at: 4, cells }), 'run_b')).toBeNull()
    expect(usableSeal(reduce(refused, { type: 'cells', seal: seal('run_b'), at: 6, cells }), 'run_b')).not.toBeNull()
  })

  it('keeps a terminal exact status through newer operational failures, and lets failures unsettle only a build', () => {
    const terminal = facts({ type: 'request', request, at: 1 }, { type: 'exact', run: 'run_b', at: 5, manifest: null }, { type: 'exact', run: 'run_b', at: 2, manifest: FAILED })
    expect(requestedStatus(terminal)).toBe('unavailable')
    const building = facts({ type: 'request', request, at: 1 }, { type: 'exact', run: 'run_b', at: 2, manifest: BUILDING }, { type: 'exact', run: 'run_b', at: 5, manifest: null })
    expect(requestedStatus(building)).toBe('unknown')
    expect(buildUnresolved(building, 'run_b')).toBe(true)
  })

  it('treats a replaced request as finished once it sealed, without its pages', () => {
    const state = facts({ type: 'request', request: { ...request, replacedBy: 'run_c' }, at: 1 }, { type: 'exact', run: 'run_b', at: 1, manifest: seal('run_b') })
    expect(requestedStatus(state)).toBe('sealed')
  })

  it('finishes a request once its replacement ended, while the original still builds', () => {
    const state = facts({ type: 'request', request: { ...request, replacedBy: 'run_c' }, at: 1 }, { type: 'exact', run: 'run_b', at: 1, manifest: BUILDING })
    expect(requestedStatus(state)).toBe('building')
    expect(requestedStatus(reduce(state, { type: 'exact', run: 'run_c', at: 2, manifest: FAILED }))).toBe('unavailable')
  })

  it('ends a build on a terminal status and resolves the Refresh gate', () => {
    const building = facts(...fallbackVerified, { type: 'exact', run: 'run_b', at: 3, manifest: BUILDING })
    expect([read(building).state, buildUnresolved(building, 'run_b')]).toEqual(['fallback_building', true])
    const ended = reduce(building, { type: 'exact', run: 'run_b', at: 4, manifest: FAILED })
    expect([read(ended).state, buildUnresolved(ended, 'run_b')]).toEqual(['fallback_ended', false])
  })

  it('regression: a late cell response never undoes a newer verification', () => {
    const state = facts({ type: 'cells', seal: seal('run_b'), at: 30, cells: SCENARIOS.complete() }, { type: 'cells', seal: seal('run_b'), at: 10, cells },
      { type: 'refused', seal: 'run_b', at: 20 })
    expect(usableSeal(state, 'run_b')).toMatchObject({ verified: 30, cells: SCENARIOS.complete() })
  })

  it('keeps a refusal that arrives before its seal is known', () => {
    const state = facts({ type: 'refused', seal: 'run_b', at: 5 }, ...ownVerified)
    expect(usableSeal(state, 'run_b')).toBeNull()
  })

  it('regression: an older Refresh attempt never replaces a newer accepted one', () => {
    const state = facts({ type: 'request', request, at: 7 }, { type: 'request', request: { ...request, id: 'run_c' }, at: 4 })
    expect(state.request?.id).toBe('run_b')
  })

  it.each(Array.from({ length: 200 }, (_, seed) => seed))('reaches the same facts whatever order keyed results arrive in (seed %i)', (seed) => {
    let state = seed + 1
    const random = () => {
      state = (state + 0x6D2B79F5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!
    const runs = ['run_a', 'run_b', 'run_c'] as const
    const pages = [cells, SCENARIOS.complete()]
    const events: FactEvent[] = Array.from({ length: 24 }, (_, index) => {
      const at = index + 1
      const run = pick(runs)
      switch (pick(['exact', 'manifest', 'cells', 'refused', 'request', 'listed'] as const)) {
        case 'exact': return { type: 'exact', run, at, manifest: pick([null, BUILDING, FAILED, seal(run), seal(pick(runs))]) }
        case 'manifest': return { type: 'manifest', run, at, manifest: pick([BUILDING, FAILED, seal(run), seal(pick(runs))]) }
        case 'cells': return { type: 'cells', seal: seal(run), at, cells: pick(pages) }
        case 'refused': return { type: 'refused', seal: run, at }
        case 'request': return { type: 'request', request: { ...request, id: run }, at }
        case 'listed': return { type: 'listed', requestId: null, latest: null, discovery: pick([null, { status: 'not_found' } as never]), at }
      }
    })
    const shuffled = [...events]
    for (let index = shuffled.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1))
      ;[shuffled[index], shuffled[other]] = [shuffled[other]!, shuffled[index]!]
    }
    const expected = facts(...events)
    expect(facts(...shuffled)).toEqual(expected)
    for (const run of runs) expect(read(facts(...shuffled), run)).toEqual(read(expected, run))
  })

  it('shows nothing after expiry', () => {
    expect(read(facts(...ownVerified, { type: 'expired' }))).toEqual(NO_READ)
  })
})

describe('Next effects', () => {
  const ready: FactEvent = { type: 'discovered', phase: 'ready', discovery: null, at: 1 }
  const effects = (state: ReportFacts, over: Partial<Parameters<typeof nextEffects>[0]> = {}) => nextEffects({
    facts: state, target: 'run_b', read: read(state), poll: false, running: false, discovering: false, pollScheduled: false, hasGrant: true, ...over,
  })

  it('reads a target without facts, once, and again after its seal is refused', () => {
    expect(effects(facts(ready)).read).toBe(true)
    expect(effects(facts(ready), { running: true }).read).toBe(false)
    const settled = facts(ready, ...ownVerified, { type: 'cycle', run: 'run_b', at: 3, ok: true, confirmed: false })
    expect(effects(settled).read).toBe(false)
    expect(effects(reduce(settled, { type: 'refused', seal: 'run_b', at: 4 })).read).toBe(true)
  })

  it('lists a new request before reading it, and reads it even when that listing failed', () => {
    const accepted = facts(ready, { type: 'request', request: { ...request, discovered: false, listed: false }, at: 2 })
    expect(effects(accepted)).toEqual({ read: false, rediscover: true, poll: false })
    expect(effects(accepted, { discovering: true }).rediscover).toBe(false)
    const failed = reduce(accepted, { type: 'listed', requestId: 'run_b', latest: null, discovery: null, at: 3 })
    expect(effects(failed)).toEqual({ read: true, rediscover: false, poll: false })
  })

  it('does nothing without a grant or after expiry', () => {
    expect(effects(facts(ready), { hasGrant: false, poll: true })).toEqual({ read: false, rediscover: false, poll: false })
    expect(effects(facts(ready, { type: 'expired' }), { poll: true })).toEqual({ read: false, rediscover: false, poll: false })
  })
})
