import { expect, test } from 'vitest'
import { assertD1GoldenCoverage } from './d1-coverage'

const expected = new Map([['C4.shared', 2], ['C5.single', 1]])

test('passes when every pinned comparison runs', () => {
  expect(() => assertD1GoldenCoverage(expected, 3, expected)).not.toThrow()
})

test('fails when the only comparison for a pinned case is removed', () => {
  const actual = new Map([['C4.shared', 2]])
  expect(() => assertD1GoldenCoverage(expected, 3, actual)).toThrow('C5.single: expected 1, saw 0')
})

test('fails when a repeated comparison disappears and a different comparison replaces it', () => {
  const actual = new Map([['C4.shared', 1], ['C5.single', 2]])
  expect(() => assertD1GoldenCoverage(expected, 3, actual)).toThrow('C4.shared: expected 2, saw 1')
})
