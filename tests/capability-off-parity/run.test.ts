import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, vi } from 'vitest'
import nitro, { autoImports, runtime as nitroRuntime } from '#parity-nitro-registry'
import { assertOrdinaryState, backendState, type Backend } from './convex-test-adapter'
import { assertCaseInventory, assertCoverage, assertDisabled, canonicalJson, compareObservation, fingerprint, functionTarget, nitroInventoryAffected } from './compare'
import { CLOCK, environment, withPinnedEnvironment } from './environment'
import { assertInertReplay, inertProof, invocationArgs, measurementPlaneTables } from './inert'
import type { Artifact, CapturedCase, CapturedProof, Case, Input, Registration } from './model'
import { createServerUnimport } from './nitro-config'
import type { ProofEnvironment, ProvedModule } from './proved'
import { assertIsolatedEfforts, dispositionResolver } from './reachability'
import { assertAdditiveSchema, describeSchemaChanges } from './schema'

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
  head?: boolean
  input?: string
  output?: string
  changed?: string[]
}
type Setup = (backend: Backend) => Promise<Input>
const setups = import.meta.glob<{ setup: Record<string, Setup> }>('./efforts/*/setup.ts')
const suites = import.meta.glob<{ provedModules: ProvedModule[] }>('./efforts/*/proved.ts')
const sources = import.meta.glob<Record<string, unknown>>([
  '../../convex/**/*.{ts,js,mts,mjs,cts,cjs}',
  '../../shared/**/*.{ts,js,mts,mjs,cts,cjs}',
  '../../server/**/*.{ts,js,mts,mjs,cts,cjs}',
  '!**/*.test.*',
  '!**/_generated/**',
  '!../../server/plugins/**',
  '!../../server/modules/**',
])
const request = JSON.parse(process.env.PARITY_TASK ?? '{}') as Run
const dir = resolve(import.meta.dirname, 'efforts', request.effort ?? '')

function isWriter(entry: Registration, entries: ReadonlyMap<string, Registration>, evidence: CapturedCase[]) {
  const fn = 'target' in entry ? entries.get(entry.target) : entry
  return (fn && 'functionKind' in fn && fn.functionKind === 'mutation')
    || evidence.some(item => item.definition.entry === entry.id && (item.base?.fields.length || item.base?.queue.length))
}

const baseFileCache = new Map<string, string | undefined>()
function baseFile(base: string, file: string) {
  const key = `${base}\u0000${file}`
  if (baseFileCache.has(key)) return baseFileCache.get(key)
  let content: string | undefined
  try {
    content = execFileSync('git', ['show', `${base}:${file}`], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    content = undefined
  }
  baseFileCache.set(key, content)
  return content
}

async function loadSource(module: string) {
  const load = sources[`../../${module}`]
  return load ? await withPinnedEnvironment(load) : undefined
}

test('capture or replay registered capability-off cases', async () => {
  assertIsolatedEfforts(resolve(import.meta.dirname, 'efforts'))
  const definitions = JSON.parse(readFileSync(resolve(dir, 'cases.json'), 'utf8')) as Case[]
  const { registry, execution, proved } = await withPinnedEnvironment(async () => {
    const registry = await import('./registry')
    const execution = await import('./execution')
    const proved = await import('./proved')
    return { registry: await registry.discover(nitro), execution, proved }
  })
  const suite = suites[`./efforts/${request.effort}/proved.ts`]
  const modules = suite ? (await withPinnedEnvironment(suite)).provedModules : []
  const summaries = proved.summarizeProvedModules(modules)
  const proofEnvironment: ProofEnvironment = { backend: probe => registry.backend(probe), load: loadSource, fetchRegistry: registry }
  const provedCase = (module: string, id: string) => modules.find(item => item.module === module)!.cases!.find(item => item.id === id)!
  const tables = measurementPlaneTables(registry.schemas)
  const unimport = autoImports ? await createServerUnimport(autoImports) : undefined
  const environmentPin = fingerprint({ environment, clock: CLOCK })
  const ids = [...registry.entries.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const evidence: CapturedCase[] = []
  if (request.mode === 'capture') {
    const load = setups[`./efforts/${request.effort}/setup.ts`]
    if (!load || !request.output) throw new Error('Missing base capture setup or output')
    const { setup } = await withPinnedEnvironment(load)
    if (Object.keys(setup).sort().join() !== definitions.map(e => e.id).sort().join()) throw new Error('Case and base setup registry differ')
    const proofs: CapturedProof[] = []
    for (const summary of summaries) {
      for (const item of summary.cases) {
        const definition = provedCase(summary.module, item.id)
        const { initial, input } = await execution.withCaseClock(async () => {
          const t = registry.backend()
          const state = backendState(t)
          const input = definition.setup ? await definition.setup(t) : {}
          return { initial: await state.snapshot(), input }
        })
        assertOrdinaryState(initial)
        const base = await proved.executeProvedCase({ environment: proofEnvironment, summary, item, definition, side: 'base', initial, input })
        proofs.push({ module: summary.module, case: item, initial, input, base })
      }
    }
    const baseProved = await proved.verifyBaseProvedBuilders({ environment: proofEnvironment, summaries, proofs, caseOf: provedCase })
    const graph = await dispositionResolver(process.cwd(), [], registry.entries, {
      unimport,
      nitroRuntime: nitroRuntime ?? undefined,
      proved: baseProved,
    })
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
      const item: CapturedCase = { definition, initial, input, base }
      if (definition.inertWhileOff && entry && base) {
        const target = functionTarget(entry, registry.entries)
        item.inert = inertProof({
          item,
          args: invocationArgs(entry, input.args),
          observed: base,
          validator: target && registry.validators.get(target.id),
          tables,
          charges: graph.inertCharges(entry),
          measurementOnly: () => graph.measurementOnly(entry, tables),
          readOnly: () => graph.readOnly(entry),
          scheduledRequiresAuth: () => graph.scheduledRequiresAuth(entry),
          emptyArrayReadOnly: arrayPath => graph.emptyArrayReadOnly(entry, arrayPath),
        })
      }
      evidence.push(item)
    }
    assertCaseInventory(definitions, evidence, registry.entries)
    assertCoverage(registry.entries, registry.entries, evidence.filter(item => item.base), () => undefined,
      entry => isWriter(entry, registry.entries, evidence))
    const artifact: Artifact = { version: 1, base: request.base, environment: environmentPin,
      registrations: ids, schema: registry.schemas, cases: evidence, ...(summaries.length ? { provedModules: summaries, proved: proofs } : {}) }
    writeFileSync(request.output, canonicalJson(artifact))
    console.info(`Captured ${evidence.length} cases and ${proofs.length} proved module cases; ${ids.length} registered entries`)
    return
  }
  if (request.mode !== 'check' || !request.input) throw new Error('Missing checked base artifact')
  const head = request.head !== false
  const artifact = JSON.parse(readFileSync(request.input, 'utf8')) as Artifact
  expect([artifact.version, artifact.base, artifact.environment]).toEqual([1, request.base, environmentPin])
  assertAdditiveSchema(artifact.schema, registry.schemas)
  const before = new Map(artifact.registrations.map(entry => [entry.id, entry]))
  assertCaseInventory(definitions, artifact.cases, before)
  proved.assertProvedInventory(summaries, artifact.provedModules, artifact.proved)
  for (const captured of artifact.proved ?? []) {
    const summary = summaries.find(item => item.module === captured.module)!
    // A recorded base predates a wrapper or builder export its effort introduced; the effort's own head run proved it.
    if (!head && (summary.builders?.[captured.case.export] || summary.routeWrappers?.includes(captured.case.export))) {
      const loaded = await loadSource(summary.module)
      if (!loaded || !Object.hasOwn(loaded, captured.case.export)) continue
    }
    const actual = await proved.executeProvedCase({ environment: proofEnvironment, summary, item: captured.case,
      definition: provedCase(summary.module, captured.case.id), side: 'head', initial: captured.initial, input: captured.input })
    proved.compareProof(summary, captured.case, actual, captured.base)
  }
  const statuses = proved.provedStatuses(summaries, artifact.proved ?? [])
  const schemaChanges = describeSchemaChanges(artifact.schema, registry.schemas)
  const resolver = await dispositionResolver(process.cwd(), request.changed ?? [], registry.entries, {
    unimport,
    nitroRuntime: nitroRuntime ?? undefined,
    schemaChanges,
    baseRegistrations: before,
    proved: statuses,
    baseSource: file => baseFile(request.base, file),
  })
  for (const item of artifact.cases) {
    const { definition, initial, input, base } = item
    // PR-only registrations do not exist when a committed effort replays at its recorded base.
    if (!head && !base) continue
    const entry = registry.entries.get(definition.entry)
    const actual = await execution.executeFromSnapshot(registry, definition, initial, input)
    if (base) compareObservation(definition, actual, base, entry ? resolver.charges(entry) : [], { addedIndexes: schemaChanges.addedIndexes, inertProved: Boolean(item.inert) })
    else assertDisabled(definition, actual)
    if (definition.inertWhileOff && entry) {
      const target = functionTarget(entry, registry.entries)
      assertInertReplay({
        item,
        actual,
        validator: target && registry.validators.get(target.id),
        tables,
        charges: resolver.inertCharges(entry),
        measurementOnly: () => resolver.measurementOnly(entry, tables),
        readOnly: () => resolver.readOnly(entry),
        scheduledRequiresAuth: () => resolver.scheduledRequiresAuth(entry),
        emptyArrayReadOnly: arrayPath => resolver.emptyArrayReadOnly(entry, arrayPath),
      })
    }
    evidence.push(item)
  }
  const nitroAffected = nitroInventoryAffected(before, registry.entries)
  function affected(entry: Registration) {
    if (fingerprint(entry) !== fingerprint(before.get(entry.id))) return 'registration metadata changed'
    return nitroAffected(entry) ?? resolver.affected(entry)
  }
  for (const status of [...statuses.values()].sort((a, b) => a.module < b.module ? -1 : a.module > b.module ? 1 : 0)) {
    const calls = ids.flatMap(entry => resolver.provedCalls(entry)
      .filter(call => call.module === status.module)
      .map(call => ({ ...call, entry: entry.id })))
    const chargedEntries = status.extraRead
      ? new Set(ids.filter(entry => resolver.charges(entry).some(charge =>
          charge.component === status.extraRead!.component && charge.source === status.extraRead!.source)).map(entry => entry.id))
      : undefined
    for (const line of proved.formatProvedModuleReport(status, calls, chargedEntries)) console.info(line)
  }
  assertCoverage(before, registry.entries, evidence, affected,
    entry => isWriter(entry, registry.entries, evidence) || (!!affected(entry) && resolver.mayWrite(entry)))
  console.info(`Replayed ${evidence.length} cases and ${artifact.proved?.length ?? 0} proved module cases; disposition checked for ${ids.length} registered entries`)
})
