import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, vi } from 'vitest'
import nitro from '#parity-nitro-registry'
import { backendState, type Backend, type Snapshot } from './convex-test-adapter'
import { assertCaseInventory, assertCoverage, assertDisabled, canonicalJson, compareObservation, fingerprint } from './compare'
import { CLOCK, environment, withPinnedEnvironment } from './environment'
import type { Artifact, CapturedCase, Case, Input, Registration } from './model'
import { dispositionResolver } from './reachability'
import { assertAdditiveSchema } from './schema'

// Convex's component-definition bundler attaches this path before evaluating
// app.use(). Supply the same metadata and let app.use() populate the registry.
vi.mock('@convex-dev/better-auth/convex.config', async (load) => {
  const actual = await load<{ default: object }>()
  return { default: Object.assign(actual.default, { componentDefinitionPath: '@convex-dev/better-auth', defaultName: Reflect.get(actual.default, '_name') }) }
})

type Run = {
  base: string
  effort: string
  mode: 'capture' | 'check'
  input?: string
  output?: string
  changed?: string[]
}
type Setup = (backend: Backend) => Promise<Input>
const setups = import.meta.glob<{ setup: Record<string, Setup> }>('./efforts/*/setup.ts')
const request = JSON.parse(process.env.PARITY_TASK ?? '{}') as Run
const dir = resolve(import.meta.dirname, 'efforts', request.effort ?? '')

function isWriter(entry: Registration, entries: ReadonlyMap<string, Registration>, evidence: CapturedCase[]) {
  const fn = 'target' in entry ? entries.get(entry.target) : entry
  return (fn && 'functionKind' in fn && fn.functionKind === 'mutation')
    || evidence.some(item => item.definition.entry === entry.id && (item.base?.fields.length || item.base?.queue.length))
}

const measurementPurposes = new Set(['measurement_cold', 'measurement_delayed', 'retained_transfer', 'calibration'])

function assertOrdinaryState(initial: Snapshot) {
  const tables = initial.components['']?.tables ?? {}
  for (const [table, rows] of Object.entries(tables)) {
    if (table.startsWith('learnMeasurement') && Object.keys(rows).length) {
      throw new Error(`Ordinary fixtures cannot start with stored measurement work in ${table}`)
    }
    for (const row of Object.values(rows)) {
      const { assessmentPurpose, purpose } = row as { assessmentPurpose?: string, purpose?: { kind?: string } | string }
      const kind = typeof purpose === 'string' ? purpose : purpose?.kind
      if (measurementPurposes.has(assessmentPurpose ?? '') || measurementPurposes.has(kind ?? '')) {
        throw new Error(`Ordinary fixtures cannot start with a measurement purpose in ${table}`)
      }
    }
  }
}

test('capture or replay registered capability-off cases', async () => {
  const definitions = JSON.parse(readFileSync(resolve(dir, 'cases.json'), 'utf8')) as Case[]
  const { registry, execution } = await withPinnedEnvironment(async () => {
    const registry = await import('./registry')
    const execution = await import('./execution')
    return { registry: await registry.discover(nitro), execution }
  })
  const environmentPin = fingerprint({ environment, clock: CLOCK })
  const ids = [...registry.entries.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const evidence: CapturedCase[] = []
  if (request.mode === 'capture') {
    const load = setups[`./efforts/${request.effort}/setup.ts`]
    if (!load || !request.output) throw new Error('Missing base capture setup or output')
    const { setup } = await withPinnedEnvironment(load)
    if (Object.keys(setup).sort().join() !== definitions.map(e => e.id).sort().join()) throw new Error('Case and base setup registry differ')
    for (const definition of definitions) {
      const { initial, input } = await execution.withCaseClock(async () => {
        const t = registry.backend()
        const state = backendState(t)
        const input = await setup[definition.id]!(t)
        return { initial: await state.snapshot(), input }
      })
      assertOrdinaryState(initial)
      const entry = registry.entries.get(definition.entry)
      const base = entry ? await execution.executeFromSnapshot(registry, definition, initial, input) : null
      evidence.push({ definition, initial, input, base })
    }
    assertCaseInventory(definitions, evidence, registry.entries)
    assertCoverage(registry.entries, registry.entries, evidence.filter(item => item.base), () => undefined,
      entry => isWriter(entry, registry.entries, evidence))
    const artifact: Artifact = { version: 1, base: request.base, environment: environmentPin,
      registrations: ids, schema: registry.schemas, cases: evidence }
    writeFileSync(request.output, canonicalJson(artifact))
    console.info(`Captured ${evidence.length} cases; ${ids.length} registered entries`)
    return
  }
  if (request.mode !== 'check' || !request.input) throw new Error('Missing checked base artifact')
  const artifact = JSON.parse(readFileSync(request.input, 'utf8')) as Artifact
  expect([artifact.version, artifact.base, artifact.environment]).toEqual([1, request.base, environmentPin])
  assertAdditiveSchema(artifact.schema, registry.schemas)
  const before = new Map(artifact.registrations.map(entry => [entry.id, entry]))
  assertCaseInventory(definitions, artifact.cases, before)
  for (const item of artifact.cases) {
    const { definition, initial, input, base } = item
    const actual = await execution.executeFromSnapshot(registry, definition, initial, input)
    if (base) compareObservation(definition, actual, base)
    else assertDisabled(definition, actual)
    evidence.push(item)
  }
  const resolver = dispositionResolver(process.cwd(), request.changed ?? [], registry.entries)
  const httpInventoryChanged = fingerprint(artifact.registrations.filter(entry => entry.kind === 'nitro' || entry.kind === 'middleware'))
    !== fingerprint(ids.filter(entry => entry.kind === 'nitro' || entry.kind === 'middleware'))
  function affected(entry: Registration) {
    if (fingerprint(entry) !== fingerprint(before.get(entry.id))) return 'registration metadata changed'
    if (httpInventoryChanged && (entry.kind === 'nitro' || entry.kind === 'middleware')) return 'Nitro dispatch registry changed'
    return resolver.affected(entry)
  }
  assertCoverage(before, registry.entries, evidence, affected,
    entry => isWriter(entry, registry.entries, evidence) || (!!affected(entry) && resolver.mayWrite(entry)))
  console.info(`Replayed ${evidence.length} cases; disposition checked for ${ids.length} registered entries`)
})
