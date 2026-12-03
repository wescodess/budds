import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { convexTest } from 'convex-test'
import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { expect, test } from 'vitest'
import { backendState, type Backend } from './convex-test-adapter'
import { assertCapturedArtifact, assertCaseInventory, assertCoverage, assertDisabled, compareObservation } from './compare'
import { withPinnedEnvironment } from './environment'
import { analyseSource } from './reachability'
import type { Case, Golden, Observation, Registration } from './model'
import { assertAdditiveSchema, schemaExport } from './schema'

const path = resolve(import.meta.dirname, 'efforts/bootstrap/golden.json')
const golden = JSON.parse(readFileSync(path, 'utf8')) as Golden
const registrations = new Map(golden.registrations.map(entry => [entry.id, entry]))
const writer = golden.cases.find(item => item.definition.id === 'consume-rate-limit')!
const sample = writer.base!
const kinds: Registration['kind'][] = ['convex', 'cron', 'scheduled', 'convex-http', 'nitro', 'middleware', 'component']

for (const kind of kinds) {
  test(`rejects an uncovered ${kind} from the runtime inventory`, () => {
    const entry = golden.registrations.find(entry => entry.kind === kind)!
    const head = new Map([[entry.id, entry]])
    expect(() => assertCoverage(new Map(), head, [], () => undefined, () => false)).toThrow(`Uncovered registrations (1):\n${entry.id}`)
    expect(() => assertCoverage(head, head, [], () => 'changed dependency', () => false)).toThrow(entry.id)
  })
}

test('rejects a deleted case or a relaxed golden', () => {
  const definitions = golden.cases.map(item => item.definition)
  expect(() => assertCaseInventory(definitions.slice(1), golden.cases, registrations)).toThrow('Deleted or unexecuted')
  const relaxed = structuredClone(golden)
  relaxed.cases.find(item => item.definition.id === writer.definition.id)!.base!.fields = []
  expect(() => assertCapturedArtifact(relaxed, golden, golden.base)).toThrow('fresh capture')
  expect(() => assertCapturedArtifact(golden, golden, 'f'.repeat(40))).toThrow('merge base')
})

test('rejects changing the index when the read counts and bytes are identical', () => {
  const reads = sample.reads.map(read => ({ ...read, source: 'rateLimitBuckets.by_expiresAt' }))
  expect(() => compareObservation(writer.definition, { ...sample, reads }, sample)).toThrow('read costs and index names')
})

test('rejects a different stored field at the same write count', () => {
  const fields = structuredClone(sample.fields)
  const row = fields[0]!.after as Record<string, unknown>
  fields[0]!.after = { ...row, route: 'a-different-route' }
  expect(() => compareObservation(writer.definition, { ...sample, fields }, sample)).toThrow('fields differs')
})

test('rejects writer coverage supplied only by a refusal', () => {
  const entry = registrations.get(writer.definition.entry)!
  const single = new Map([[entry.id, entry]])
  const refusal = golden.cases.find(item => item.definition.id === 'refuse-anonymous-rate-limit')!
  expect(() => assertCoverage(single, single, [refusal], () => 'changed writer', () => true)).toThrow('success case with persisted writes')
})

test.each([
  "const calls = api; return calls[name]",
  "return api[name].lookup",
  "return internal?.[name].enqueue",
  "const { module } = internal; return module[name]",
  "return ctx.runMutation(referenceFromRequest, {})",
])('requires an executed case for unresolved dispatch %s', (body) => {
  const entry = registrations.get(writer.definition.entry)!
  const single = new Map([[entry.id, entry]])
  const source = `import { api, internal } from './_generated/api'; export function call() { ${body} }`
  const edges = analyseSource('convex/example.ts', source, () => 'convex/_generated/api.js', registrations)
  const unresolved = [...edges.unresolved][0]
  expect(unresolved).toMatch(/Unresolved/)
  expect(() => assertCoverage(single, single, [], () => unresolved, () => true)).toThrow(entry.id)
})

test('rejects even a caught dynamic read of an unpinned environment variable', async () => {
  const key = ['COOKIE', 'SECRET', 'SENTINEL'].join('_')
  await expect(withPinnedEnvironment(async () => {
    try {
      if (!process.env[key]) throw new Error('Uses fallback')
    } catch {
      return 'fallback'
    }
  })).rejects.toThrow(`Unpinned environment access: ${key}`)
})

test('refuses restoration after a setup handler would have built the same state', async () => {
  const schema = defineSchema({ rows: defineTable({ name: v.string() }) })
  // The sentinel uses the same patched database engine with a small schema.
  const fresh = () => convexTest(schema, { './_generated/server.ts': async () => ({}) })
  const t = fresh()
  await t.run(ctx => ctx.db.insert('rows', { name: 'setup state' }))
  const captured = await backendState(t as unknown as Backend).snapshot()
  const restore = () => backendState(t as unknown as Backend).restore(captured)
  expect(restore).toThrow('Restore requires a pristine backend')
  const blank = backendState(fresh() as unknown as Backend)
  blank.restore(captured)
  expect(await blank.snapshot()).toEqual(captured)
})

test('permits only one additional empty, named index range', () => {
  const compactRange = { component: '', source: 'rateLimitBuckets.by_expiresAt' }
  const extra = { ...compactRange, range: true, documents: 0, bytes: 0 }
  const definition = { ...writer.definition, compactRange }
  const observed = { ...sample, reads: [...sample.reads, extra] }
  expect(() => compareObservation(definition, observed, sample)).not.toThrow()
  expect(() => compareObservation(definition, { ...observed, reads: [...observed.reads, extra] }, sample)).toThrow('read costs')
  expect(() => compareObservation(definition, { ...observed, reads: [...sample.reads, { ...extra, bytes: 10, documents: 1 }] }, sample)).toThrow('read costs')
})

test('PR-only cases require absence on the base and exact disabled observations', () => {
  const definition: Case = {
    id: 'new-disabled', entry: 'convex:new:write', mode: 'disabled',
    disabled: { outcome: { kind: 'return', value: { status: 'disabled' } }, reads: [] },
  }
  const actual: Observation = { ...definition.disabled!, writes: 0, scheduled: 0, fields: [], queue: [] }
  const candidate = { definition, base: null, initial: writer.initial, input: {} }
  expect(() => assertCaseInventory([definition], [candidate], new Map())).not.toThrow()
  expect(() => assertCaseInventory([definition], [candidate], new Map([[definition.entry, registrations.get(writer.definition.entry)!]]))).toThrow('Base registration')
  expect(() => assertDisabled(definition, actual)).not.toThrow()
  expect(() => assertDisabled(definition, { ...actual, writes: 1 })).toThrow('writes differs')
  expect(() => assertDisabled(definition, { ...actual, scheduled: 1 })).toThrow('scheduled differs')
  expect(() => assertDisabled(definition, { ...actual, reads: sample.reads })).toThrow('read costs')
})

test('rejects removing an existing table', () => {
  const before = schemaExport(defineSchema({ rows: defineTable({ name: v.string() }) }))
  expect(() => assertAdditiveSchema({ '': before }, { '': { schemaValidation: true, tables: [] } })).toThrow('Non-additive schema')
})
