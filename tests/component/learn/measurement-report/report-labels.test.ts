import { describe, expect, it } from 'vitest'
import { groupMeasures, type ReportCell } from '~/components/learn/measurement-report/model'
import { SCENARIOS } from '~~/tests/fixtures/learn-v2-baseline-dashboard'

function twins(change: (stratum: ReportCell['stratum']) => Partial<ReportCell['stratum']>, rubric: boolean) {
  const cells = SCENARIOS.complete() as ReportCell[]
  const kind = rubric ? 'bounded_rubric' : 'keyed'
  const extra = cells.filter(cell => cell.metric === 'verified_learning_gain.v1' && cell.horizonDays === 7 && cell.stratum.responseKind === kind)
    .map(cell => ({ ...cell, stratum: { ...cell.stratum, ...change(cell.stratum) } }))
  return groupMeasures([...cells, ...extra]).measures.get('today|vlg|7')!.strata
}

describe('Report stratum labels', () => {
  it.each([
    ['entry point', (stratum: ReportCell['stratum']) => ({ entryPoint: `${stratum.entryPoint}.alternate` }), false],
    ['entry point under the same model', (stratum: ReportCell['stratum']) => ({ entryPoint: `${stratum.entryPoint}.alternate` }), true],
    ['observed upstream', () => ({ observedUpstream: 'upstream-b' }), true],
    ['configuration digest', () => ({ configurationDigest: `sha256:${'c'.repeat(60)}d00d` }), false],
  ] as const)('keeps tile and drawer labels unique for strata that differ only by %s', (_name, change, rubric) => {
    const strata = twins(change, rubric)
    expect(new Set(strata.map(stratum => stratum.label)).size).toBe(strata.length)
    expect(new Set(strata.map(stratum => stratum.short)).size).toBe(strata.length)
  }, 20_000)

  it('leaves labels that are already distinct unchanged', () => {
    const strata = groupMeasures(SCENARIOS.complete() as ReportCell[]).measures.get('today|vlg|7')!.strata
    expect(strata.map(stratum => [stratum.label, stratum.short])).toEqual([['Keyed, deterministic scorer', 'Keyed'], ['Rubric, model scorer', 'Rubric']])
  })
})
