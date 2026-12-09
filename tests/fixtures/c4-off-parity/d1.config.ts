import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import base from '../../../vitest.config.ts'
import { D1_COMPARISON_MARKER, d1GoldenCoverageReporter } from './d1-coverage.ts'

const parent = 'ccb229351e00f5d15605f494d46cf18abb1df1a1'
const recording = process.env.C4_PARITY_IMPLEMENTATION_PIN === parent
const config = recording ? (await import('../../../scripts/c4-record-dev.config.ts')).default : base
type GoldenGroup = { fixture: string, sha256: string, comparisonsByKey: Record<string, number> }
type GoldenManifest = { parent: string, comparisonCount: number, C4: GoldenGroup, C5: GoldenGroup }
const manifest: GoldenManifest | null = recording
  ? null
  : JSON.parse(readFileSync(new URL('./d1-dev-ccb22935.json', import.meta.url), 'utf8'))

// The recorded parent values matched the checked-in fixtures exactly.
// Pin their bytes and the observed keys instead of duplicating the payloads.
if (manifest) {
  if (manifest.parent !== parent) throw new Error('D1 golden parent changed')
  for (const { fixture, sha256 } of [manifest.C4, manifest.C5]) {
    const bytes = readFileSync(new URL(fixture, import.meta.url))
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new Error(`D1 golden fixture changed: ${fixture}`)
    }
  }
}
const helpers = [
  { file: '/tests/fixtures/c4-off-parity/expect-dev.ts', group: 'C4' },
  { file: '/convex/learnV2C5OffParity.test.ts', group: 'C5' },
] as const
const expected = new Map<string, number>()
if (manifest) {
  for (const group of ['C4', 'C5'] as const) {
    for (const [key, count] of Object.entries(manifest[group].comparisonsByKey)) {
      expected.set(`${group}.${key}`, count)
    }
  }
}

export default defineConfig({
  ...config,
  plugins: [
    ...(config.plugins ?? []),
    {
      name: 'd1-parent-goldens',
      enforce: 'pre',
      transform(source, id) {
        const helper = helpers.find(({ file }) => id.endsWith(file))
        if (!helper) return

        const serialization = /^( +const serialized[^\n]*)$/m
        if (!serialization.test(source)) throw new Error(`Missing parity serialization in ${helper.file}`)

        if (manifest) {
          const fixture = manifest[helper.group].fixture
          const path = fileURLToPath(new URL(fixture, import.meta.url))
          const header = `import d1ExpectedValues from ${JSON.stringify(path)}\n`
          const namespacedKey = `'${helper.group}.' + key`
          const comparison = [
            'expect(Object.hasOwn(d1ExpectedValues, key)).toBe(true)',
            helper.group === 'C5'
              ? 'expect(serialized).toEqual(stripReviewed828PinnedRubric(key, d1ExpectedValues[key]))'
              : 'expect(serialized).toEqual(d1ExpectedValues[key])',
            `console.log(${JSON.stringify(D1_COMPARISON_MARKER)} + ${namespacedKey})`,
          ].join('\n  ')
          return header + source.replace(serialization, (_line, declaration) => `${declaration}\n  ${comparison}`)
        }

        const comparison = `console.log('D1_DEV_FIXTURE ' + JSON.stringify({ key: '${helper.group}.' + key, value: serialized }))`
        return source.replace(serialization, (_line, declaration) => `${declaration}\n  ${comparison}`)
      },
    },
  ],
  test: {
    ...config.test,
    disableConsoleIntercept: recording,
    silent: !recording,
    maxWorkers: 1,
    reporters: manifest ? ['default', d1GoldenCoverageReporter(expected, manifest.comparisonCount)] : ['default'],
    env: { C4_RECORD_DEV: '', C5_RECORD_DEV: '' },
    include: [
      'convex/learnV2DisclosureOffParity.test.ts',
      'server/api/disclosure-off-parity.test.ts',
      'convex/learnV2C5OffParity.test.ts',
      ...(recording ? [] : ['tests/fixtures/c4-off-parity/d1-coverage.test.ts']),
    ],
    testTimeout: 30_000,
  },
})
