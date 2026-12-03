import type { Reporter } from 'vitest/node'

export const D1_COMPARISON_MARKER = 'D1_GOLDEN_COMPARISON '

export function assertD1GoldenCoverage(
  expected: ReadonlyMap<string, number>,
  expectedCount: number,
  actual: ReadonlyMap<string, number>,
) {
  const actualCount = [...actual.values()].reduce((total, count) => total + count, 0)
  const differences: string[] = []
  for (const key of new Set([...expected.keys(), ...actual.keys()])) {
    const expectedForKey = expected.get(key) ?? 0
    const actualForKey = actual.get(key) ?? 0
    if (expectedForKey !== actualForKey) {
      differences.push(`${key}: expected ${expectedForKey}, saw ${actualForKey}`)
    }
  }
  if (actualCount !== expectedCount || differences.length > 0) {
    throw new Error([
      `D1 golden coverage mismatch. Expected ${expectedCount} comparisons across ${expected.size} keys, saw ${actualCount} across ${actual.size}.`,
      ...differences.slice(0, 12),
    ].join('\n'))
  }
}

export function d1GoldenCoverageReporter(expected: ReadonlyMap<string, number>, expectedCount: number): Reporter {
  const actual = new Map<string, number>()
  return {
    onTestRunStart() {
      actual.clear()
    },
    onUserConsoleLog(log) {
      for (const line of log.content.split('\n')) {
        if (!line.startsWith(D1_COMPARISON_MARKER)) continue
        const key = line.slice(D1_COMPARISON_MARKER.length)
        actual.set(key, (actual.get(key) ?? 0) + 1)
      }
    },
    onTestRunEnd(_modules, _errors, reason) {
      if (reason === 'passed') assertD1GoldenCoverage(expected, expectedCount, actual)
    },
  }
}
