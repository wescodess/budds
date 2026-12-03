import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import base from '../../../vitest.config'
import pinned from '../../../scripts/c4-record-dev.config'

const parent = 'ccb229351e00f5d15605f494d46cf18abb1df1a1'
const recording = process.env.C4_PARITY_IMPLEMENTATION_PIN === parent
type GoldenGroup = { fixture: string, sha256: string, keys: string[] }
type GoldenManifest = { parent: string, C4: GoldenGroup, C5: GoldenGroup }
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

export default defineConfig({
  ...(recording ? pinned : base),
  plugins: [
    ...(recording ? pinned.plugins ?? [] : []),
    {
      name: 'd1-parent-goldens',
      enforce: 'pre',
      transform(source, id) {
        const helper = helpers.find(({ file }) => id.endsWith(file))
        if (!helper) return

        const comparison = manifest
          ? `expect(${JSON.stringify(manifest[helper.group].keys)}).toContain(key)`
          : `console.log('D1_DEV_FIXTURE ' + JSON.stringify({ key: '${helper.group}.' + key, value: serialized }))`
        const serialization = /^( +const serialized[^\n]*)$/m
        if (!serialization.test(source)) throw new Error(`Missing parity serialization in ${helper.file}`)
        return source.replace(serialization, (_line, declaration) => `${declaration}\n  ${comparison}`)
      },
    },
  ],
  test: {
    ...pinned.test,
    env: { C4_RECORD_DEV: '', C5_RECORD_DEV: '' },
    include: [
      'convex/learnV2DisclosureOffParity.test.ts',
      'server/api/disclosure-off-parity.test.ts',
      'convex/learnV2C5OffParity.test.ts',
    ],
    testTimeout: 30_000,
  },
})
