import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { convexTest } from 'convex-test'
import { defineSchema, defineTable } from 'convex/server'
import { convexToJson, v } from 'convex/values'
import { expect, test } from 'vitest'
import { assertOrdinaryState, backendState, observe, type Backend, type Snapshot } from './convex-test-adapter'
import { assertCapturedArtifact, assertCaseInventory, assertCoverage, assertDisabled, compareObservation, effects } from './compare'
import { CONVEX, matchOutboundResponse, validateOutboundResponders, withPinnedEnvironment } from './environment'
import { createServerUnimportFromDirs, resolveNitroRuntime } from './nitro-config'
import { analyseSource, dispositionResolver, isRuntimeChange } from './reachability'
import type { Case, Golden, Observation, Registration } from './model'
import { assertAdditiveSchema, describeSchemaChanges, schemaExport } from './schema'

const repoRoot = resolve(import.meta.dirname, '../..')
const path = resolve(import.meta.dirname, 'efforts/bootstrap/golden.json')
const golden = JSON.parse(readFileSync(path, 'utf8')) as Golden
const registrations = new Map(golden.registrations.map(entry => [entry.id, entry]))
const writer = golden.cases.find(item => item.definition.id === 'consume-rate-limit')!
const sample = writer.base!
const kinds: Registration['kind'][] = ['convex', 'cron', 'scheduled', 'convex-http', 'nitro', 'middleware', 'component', 'nitro-plugin', 'nitro-error-handler']

const serverUnimportPromise = createServerUnimportFromDirs([resolve(repoRoot, 'server/utils')])
const nitroRuntime = resolveNitroRuntime()

for (const kind of kinds) {
  test(`rejects an uncovered ${kind} from the runtime inventory`, () => {
    const entry = golden.registrations.find(candidate => candidate.kind === kind)!
    expect(entry, `Expected a live ${kind} registration in bootstrap golden`).toBeDefined()
    const head = new Map([[entry.id, entry]])
    expect(() => assertCoverage(new Map(), head, [], () => undefined, () => false)).toThrow(`Uncovered registrations (1):\n${entry.id}`)
    expect(() => assertCoverage(head, head, [], () => 'changed dependency', () => false)).toThrow(entry.id)
  })
}

test('rejects an uncovered nitro-module registration from the runtime inventory', () => {
  const mod: Registration = { id: 'nitro-module:server/modules/custom.ts', kind: 'nitro-module', source: 'server/modules/custom.ts' }
  const head = new Map([[mod.id, mod]])
  expect(() => assertCoverage(new Map(), head, [], () => undefined, () => false)).toThrow(`Uncovered registrations (1):\n${mod.id}`)
  expect(() => assertCoverage(head, head, [], () => 'changed dependency', () => false)).toThrow(mod.id)
})

test('excludes Better Auth test helpers from the production component inventory', () => {
  const componentIds = golden.registrations.filter(entry => entry.kind === 'component').map(entry => entry.id)
  expect(componentIds.length).toBeGreaterThan(0)
  expect(componentIds.some(id => id.includes('testProfiles/') || id.includes('testTriggerHandlers'))).toBe(false)
})

test('restricts scheduled:* registrations to internal mutations and actions', () => {
  const scheduled = golden.registrations.filter(entry => entry.kind === 'scheduled')
  expect(scheduled.length).toBeGreaterThan(0)
  for (const entry of scheduled) {
    const target = registrations.get(entry.target)
    expect(target && 'visibility' in target && target.visibility).toBe('internal')
    expect(target && 'functionKind' in target && target.functionKind).not.toBe('query')
  }
})

test('rejects a deleted case or a relaxed golden', () => {
  const definitions = golden.cases.map(item => item.definition)
  expect(() => assertCaseInventory(definitions.slice(1), golden.cases, registrations)).toThrow('Deleted or unexecuted')
  const relaxed = structuredClone(golden)
  relaxed.cases.find(item => item.definition.id === writer.definition.id)!.base!.fields = []
  expect(() => assertCapturedArtifact(relaxed, golden, golden.base)).toThrow('fresh capture')
  expect(() => assertCapturedArtifact(golden, golden, 'f'.repeat(40))).toThrow('merge base')
})

test('rejects an actual convexTest .withIndex swap on the same owner prefix with identical result and counts', async () => {
  const schema = defineSchema({
    items: defineTable({ userId: v.string(), status: v.string(), group: v.string() })
      .index('by_userId_and_status', ['userId', 'status'])
      .index('by_userId_and_group', ['userId', 'group']),
  })
  const fresh = () => convexTest(schema, { './_generated/server.ts': async () => ({}) })
  const seed = fresh()
  await seed.run(ctx => ctx.db.insert('items', { userId: 'owner-1', status: 'open', group: 'alpha' }))
  const initial = await backendState(seed as unknown as Backend).snapshot()

  async function runIndex(indexName: 'by_userId_and_status' | 'by_userId_and_group'): Promise<Observation> {
    const t = fresh()
    const state = backendState(t as unknown as Backend)
    state.restore(initial)
    const before = await state.snapshot()
    const { result, trace } = await observe(() =>
      t.run(ctx => ctx.db.query('items').withIndex(indexName, q => q.eq('userId', 'owner-1')).collect()))
    const after = await state.snapshot()
    return {
      outcome: { kind: 'return', value: convexToJson(result) },
      reads: trace.reads,
      writes: trace.writes,
      scheduled: trace.scheduled,
      ...effects(before, after),
    }
  }

  const baseObs = await runIndex('by_userId_and_status')
  const headObs = await runIndex('by_userId_and_group')
  expect(headObs.outcome).toEqual(baseObs.outcome)
  expect(headObs.reads.map(r => ({ documents: r.documents, bytes: r.bytes }))).toEqual(baseObs.reads.map(r => ({ documents: r.documents, bytes: r.bytes })))
  expect(baseObs.reads[0]?.source).toBe('items.by_userId_and_status')
  expect(headObs.reads[0]?.source).toBe('items.by_userId_and_group')
  const def: Case = { id: 'index-swap-sentinel', entry: 'convex:items:list', mode: 'success' }
  expect(() => compareObservation(def, headObs, baseObs)).toThrow('read costs and index names')
})

test('rejects an actual convexTest same-write-count patched-field change', async () => {
  const schema = defineSchema({
    buckets: defineTable({ key: v.string(), route: v.string(), count: v.number() }),
  })
  const fresh = () => convexTest(schema, { './_generated/server.ts': async () => ({}) })
  const seed = fresh()
  const rowId = await seed.run(ctx => ctx.db.insert('buckets', { key: 'u1::ordinary', route: 'ordinary', count: 1 }))
  const initial = await backendState(seed as unknown as Backend).snapshot()

  async function runPatch(route: string): Promise<Observation> {
    const t = fresh()
    const state = backendState(t as unknown as Backend)
    state.restore(initial)
    const before = await state.snapshot()
    const { result, trace } = await observe(() => t.run(async (ctx) => {
      await ctx.db.patch(rowId, { count: 2, route })
      return { allowed: true }
    }))
    const after = await state.snapshot()
    return {
      outcome: { kind: 'return', value: convexToJson(result) },
      reads: trace.reads,
      writes: trace.writes,
      scheduled: trace.scheduled,
      ...effects(before, after),
    }
  }

  const baseObs = await runPatch('ordinary')
  const headObs = await runPatch('mutated-route')
  expect(headObs.outcome).toEqual(baseObs.outcome)
  expect(headObs.writes).toBe(baseObs.writes)
  expect(headObs.writes).toBeGreaterThan(0)
  const def: Case = { id: 'patched-field-sentinel', entry: 'convex:buckets:patch', mode: 'success' }
  expect(() => compareObservation(def, headObs, baseObs)).toThrow('fields differs')
})

test('rejects writer coverage supplied only by a refusal', () => {
  const entry = registrations.get(writer.definition.entry)!
  const single = new Map([[entry.id, entry]])
  const refusal = golden.cases.find(item => item.definition.id === 'refuse-anonymous-rate-limit')!
  expect(() => assertCoverage(single, single, [refusal], () => 'changed writer', () => true)).toThrow('success case with persisted writes')
})

test.each([
  'const calls = api; return calls[name]',
  'return api[name].lookup',
  'return internal?.[name].enqueue',
  'const { module } = internal; return module[name]',
  'return ctx.runMutation(referenceFromRequest, {})',
  'const m = ctx.runMutation; return m(internal.rateLimits.cleanupExpired, {})',
  'return ctx.runMutation.call(ctx, internal.rateLimits.cleanupExpired, {})',
  "return ctx.db.insert.apply(ctx.db, ['rateLimitBuckets', {}])",
  'const bound = ctx.runMutation.bind(ctx); return bound(internal.rateLimits.cleanupExpired, {})',
  'return Reflect.apply(ctx.scheduler.runAfter, ctx.scheduler, [0, internal.rateLimits.cleanupExpired, {}])',
  "const fn = Reflect.get(ctx, 'runMutation'); return fn(internal.rateLimits.cleanupExpired, {})",
  'const { runMutation } = ctx; return runMutation(internal.rateLimits.cleanupExpired, {})',
  "const { insert } = ctx.db; return insert('rateLimitBuckets', {})",
  "const fn = ctx.db['insert']; return fn('rateLimitBuckets', {})",
  'const fn = ctx[method]; return fn(internal.rateLimits.cleanupExpired, {})',
  'return invoke(ctx[method])',
])('requires an executed case and marks potential writer for unresolved/indirect dispatch: %s', (body) => {
  const entry = registrations.get(writer.definition.entry)!
  const single = new Map([[entry.id, entry]])
  const source = `import { api, internal } from './_generated/api'; export function call() { ${body} }`
  const edges = analyseSource('convex/example.ts', source, () => 'convex/_generated/api.js', registrations)
  const unresolved = [...edges.unresolved][0]
  expect(unresolved).toMatch(/Unresolved/)
  expect(edges.writes).toBe(true)
  expect(() => assertCoverage(single, single, [], () => unresolved, () => true)).toThrow(entry.id)
})

test('real-file dispositionResolver on convex/rateLimits.ts resolves without crashing and scopes accurately', async () => {
  const unimport = await serverUnimportPromise
  const resolver = await dispositionResolver(repoRoot, ['convex/rateLimits.ts'], registrations, { unimport, nitroRuntime })

  // Must evaluate every live registration (including virtual:#internal/nuxt/island-renderer.mjs) without throwing.
  for (const entry of registrations.values()) {
    expect(() => resolver.affected(entry)).not.toThrow()
    expect(() => resolver.mayWrite(entry)).not.toThrow()
  }

  const rateLimitConsume = registrations.get('convex:rateLimits:consume')!
  const rateLimitCron = registrations.get('cron:cleanup distributed rate limits')!
  const rateLimitScheduled = registrations.get('scheduled:convex:rateLimits:cleanupExpired')!
  expect(resolver.affected(rateLimitConsume)).toBe('convex/rateLimits.ts')
  expect(resolver.affected(rateLimitCron)).toContain('convex/rateLimits.ts')
  expect(resolver.affected(rateLimitScheduled)).toContain('convex/rateLimits.ts')
  expect(() => assertCoverage(
    new Map([[rateLimitConsume.id, rateLimitConsume]]),
    new Map([[rateLimitConsume.id, rateLimitConsume]]),
    [],
    resolver.affected,
    resolver.mayWrite,
  )).toThrow(rateLimitConsume.id)

  // Unrelated Convex query resolves unaffected via .d.ts -> .js sibling resolution.
  const unrelatedQuery = registrations.get('convex:folders:listAllFolders')!
  expect(resolver.affected(unrelatedQuery)).toBeUndefined()

  // Known locked framework registrations stay unaffected by unrelated Convex edits.
  expect(resolver.affected(registrations.get('nitro:ANY /**')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /__nuxt_island/**')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /api/auth/**')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /api/_mdc/highlight')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toBeUndefined()
})

test('real-file dispositionResolver tracks Nitro auto-imported server/utils/* helpers and fails closed without unimport', async () => {
  const unimport = await serverUnimportPromise
  const identityResolver = await dispositionResolver(repoRoot, ['server/utils/convex-identity.ts'], registrations, { unimport, nitroRuntime })
  expect(identityResolver.affected(registrations.get('nitro:POST /api/calendar/disconnect')!)).toContain('server/utils/convex-identity.ts')
  expect(identityResolver.affected(registrations.get('nitro:POST /api/rag/search')!)).toContain('server/utils/convex-identity.ts')
  expect(identityResolver.affected(registrations.get('middleware:/:server/middleware/0.learn-thread-redirect.ts')!)).toBeUndefined()
  expect(identityResolver.affected(registrations.get('convex:folders:listAllFolders')!)).toBeUndefined()

  const searchResolver = await dispositionResolver(repoRoot, ['server/utils/ai-search.ts'], registrations, { unimport, nitroRuntime })
  expect(searchResolver.affected(registrations.get('nitro:POST /api/rag/search')!)).toContain('server/utils/ai-search.ts')

  const missingUnimport = await dispositionResolver(repoRoot, ['server/utils/convex-identity.ts'], registrations, { nitroRuntime })
  expect(missingUnimport.affected(registrations.get('nitro:POST /api/rag/search')!)).toContain('unimport')
})

test('real-file dispositionResolver tracks runtime-imported JSON under docs/ while ignoring doc files', async () => {
  const approvalPath = 'docs/operations/adaptive-learn-activation-approval.v1.json'
  expect(isRuntimeChange(approvalPath)).toBe(true)
  expect(isRuntimeChange('docs/design/guide.md')).toBe(false)
  expect(isRuntimeChange('docs/diagram.svg')).toBe(false)

  const unimport = await serverUnimportPromise
  const resolver = await dispositionResolver(repoRoot, [approvalPath], registrations, { unimport, nitroRuntime })
  const adaptiveEntry = registrations.get('convex:learnAdaptiveAccess:setCohortEntitlement')!
  expect(adaptiveEntry).toBeDefined()
  expect(resolver.affected(adaptiveEntry)).toContain(approvalPath)
  expect(resolver.affected(registrations.get('convex:rateLimits:consume')!)).toBeUndefined()
})

test('additive convex/schema.ts edits scope to affected tables/indexes while non-additive edits stay global', async () => {
  const unimport = await serverUnimportPromise
  const baseSchema = {
    '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string(), count: v.number() }).index('by_key', ['key']),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
    })),
  }
  const additiveSchema = {
    '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string(), count: v.number(), note: v.optional(v.string()) })
        .index('by_key', ['key'])
        .index('by_count', ['count']),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
      brandNewTable: defineTable({ tag: v.string() }),
    })),
  }
  const additiveChanges = describeSchemaChanges(baseSchema, additiveSchema)
  expect(additiveChanges.additive).toBe(true)
  expect([...additiveChanges.tables].sort()).toEqual(['brandNewTable', 'rateLimitBuckets'])
  expect([...additiveChanges.indexes]).toEqual(['by_count'])

  const additiveResolver = await dispositionResolver(repoRoot, ['convex/schema.ts'], registrations, {
    unimport, nitroRuntime, schemaChanges: additiveChanges,
  })
  expect(additiveResolver.affected(registrations.get('convex:rateLimits:consume')!)).toContain('rateLimitBuckets')
  expect(additiveResolver.affected(registrations.get('convex:folders:listAllFolders')!)).toBeUndefined()
  expect(additiveResolver.affected(registrations.get('nitro:ANY /**')!)).toBeUndefined()
  expect(additiveResolver.affected(registrations.get('nitro:ANY /__nuxt_island/**')!)).toBeUndefined()
  expect(additiveResolver.affected(registrations.get('nitro:ANY /api/auth/**')!)).toBeUndefined()
  expect(additiveResolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toBeUndefined()

  const nonAdditiveChanges = describeSchemaChanges(baseSchema, { '': { schemaValidation: true, tables: [] } })
  expect(nonAdditiveChanges.additive).toBe(false)
  const globalResolver = await dispositionResolver(repoRoot, ['convex/schema.ts'], registrations, {
    unimport, nitroRuntime, schemaChanges: nonAdditiveChanges,
  })
  expect(globalResolver.affected(registrations.get('convex:folders:listAllFolders')!)).toContain('shared runtime input changed: convex/schema.ts')
  expect(globalResolver.affected(registrations.get('nitro:ANY /**')!)).toContain('shared runtime input changed: convex/schema.ts')
})

test('global auth/plugin/module configs and locked framework inputs propagate accurately', async () => {
  const unimport = await serverUnimportPromise
  for (const globalFile of ['convex/auth.config.ts', 'server/auth.config.ts', 'server/plugins/hook.ts', 'server/modules/mod.ts']) {
    const resolver = await dispositionResolver(repoRoot, [globalFile], registrations, { unimport, nitroRuntime })
    expect(resolver.affected(registrations.get('convex:folders:listAllFolders')!)).toContain(`shared runtime input changed: ${globalFile}`)
  }

  const appResolver = await dispositionResolver(repoRoot, ['app/pages/index.vue'], registrations, { unimport, nitroRuntime })
  expect(appResolver.affected(registrations.get('nitro:ANY /**')!)).toContain('app/pages/index.vue')
  expect(appResolver.affected(registrations.get('nitro:ANY /__nuxt_island/**')!)).toContain('app/pages/index.vue')
  expect(appResolver.affected(registrations.get('convex:rateLimits:consume')!)).toBeUndefined()

  const authResolver = await dispositionResolver(repoRoot, ['convex/auth.ts'], registrations, { unimport, nitroRuntime })
  expect(authResolver.affected(registrations.get('nitro:ANY /api/auth/**')!)).toContain('convex/auth.ts')
  expect(authResolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toContain('convex/auth.ts')
})

test('mayWrite distinguishes real writers from read-only HTTP GET routes and read-only middleware', async () => {
  const unimport = await serverUnimportPromise
  const resolver = await dispositionResolver(repoRoot, [], registrations, { unimport, nitroRuntime })

  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/convex-token.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/auth-proxy.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/0.learn-thread-redirect.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('convex-http:GET /api/auth/*')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/learn/section-cache-payload')!)).toBe(false)

  expect(resolver.mayWrite(registrations.get('convex:rateLimits:consume')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('cron:cleanup distributed rate limits')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('scheduled:convex:rateLimits:cleanupExpired')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('convex-http:POST /learn-v2/calendar/webhook')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('nitro:POST /api/calendar/disconnect')!)).toBe(true)

  const readOnlySource = `
    export async function readOnly(url: string) {
      const seen = new Set<string>(['a'])
      seen.delete('a')
      const headers = new Headers({ 'x-test': '1' })
      headers.delete('x-test')
      const clean = url.replace(/foo/, 'bar')
      return await fetch(clean)
    }
  `
  const edges = analyseSource('server/middleware/read-only.ts', readOnlySource, () => undefined, registrations)
  expect(edges.writes).toBe(false)
})

test('assertOrdinaryState rejects non-learnMeasurement* measurement collections like learnResponseBodies', () => {
  const withResponseBody: Snapshot = {
    components: {
      '': {
        tables: {
          learnResponseBodies: {
            '10001learnResponseBodies': { _id: '10001learnResponseBodies', _creationTime: 1, userId: 'u1' },
          },
        },
        storage: {},
        nextDocId: 10002,
        nextQueryId: 1,
        lastCreationTime: 1,
      },
    },
    commitTime: '1',
    scheduledTargets: {},
  }
  expect(() => assertOrdinaryState(withResponseBody)).toThrow('stored measurement work in learnResponseBodies')

  const ordinary: Snapshot = {
    components: {
      '': {
        tables: {
          rateLimitBuckets: {
            '10001rateLimitBuckets': { _id: '10001rateLimitBuckets', _creationTime: 1, route: 'ordinary' },
          },
        },
        storage: {},
        nextDocId: 10002,
        nextQueryId: 1,
        lastCreationTime: 1,
      },
    },
    commitTime: '1',
    scheduledTargets: {},
  }
  expect(() => assertOrdinaryState(ordinary)).not.toThrow()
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

test('rejects removing an existing table and handles additive vs non-additive unions, arrays, and records', () => {
  const before = schemaExport(defineSchema({ rows: defineTable({ name: v.string() }) }))
  expect(() => assertAdditiveSchema({ '': before }, { '': { schemaValidation: true, tables: [] } })).toThrow('Non-additive schema')

  const baseComplex = schemaExport(defineSchema({
    events: defineTable(v.union(
      v.object({ kind: v.literal('a'), userId: v.string() }),
      v.object({ kind: v.literal('b'), tags: v.array(v.object({ label: v.string() })), meta: v.record(v.string(), v.object({ ok: v.boolean() })) }),
    )),
    dueWork: defineTable({ state: v.union(v.literal('pending'), v.literal('done')) }),
  }))

  const additiveComplex = schemaExport(defineSchema({
    events: defineTable(v.union(
      v.object({ kind: v.literal('a'), userId: v.string(), pilotScoped: v.optional(v.literal(true)) }),
      v.object({
        kind: v.literal('b'),
        tags: v.array(v.object({ label: v.string(), rank: v.optional(v.number()) })),
        meta: v.record(v.string(), v.object({ ok: v.boolean(), note: v.optional(v.string()) })),
      }),
      v.object({ kind: v.literal('c'), userId: v.string() }),
    )),
    dueWork: defineTable({ state: v.union(v.literal('pending'), v.literal('done'), v.literal('deferred')) }),
  }))
  expect(() => assertAdditiveSchema({ '': baseComplex }, { '': additiveComplex })).not.toThrow()
  const changes = describeSchemaChanges({ '': baseComplex }, { '': additiveComplex })
  expect(changes.additive).toBe(true)
  expect([...changes.tables].sort()).toEqual(['dueWork', 'events'])

  const narrowedUnion = schemaExport(defineSchema({
    events: defineTable(v.union(
      v.object({ kind: v.literal('a'), userId: v.string() }),
      v.object({ kind: v.literal('b'), tags: v.array(v.object({ label: v.string() })), meta: v.record(v.string(), v.object({ ok: v.boolean() })) }),
    )),
    dueWork: defineTable({ state: v.union(v.literal('pending')) }),
  }))
  expect(() => assertAdditiveSchema({ '': baseComplex }, { '': narrowedUnion })).toThrow('Non-additive schema')

  const requiredInUnion = schemaExport(defineSchema({
    events: defineTable(v.union(
      v.object({ kind: v.literal('a'), userId: v.string(), requiredAdded: v.boolean() }),
      v.object({ kind: v.literal('b'), tags: v.array(v.object({ label: v.string() })), meta: v.record(v.string(), v.object({ ok: v.boolean() })) }),
    )),
    dueWork: defineTable({ state: v.union(v.literal('pending'), v.literal('done')) }),
  }))
  expect(() => assertAdditiveSchema({ '': baseComplex }, { '': requiredInUnion })).toThrow('Non-additive schema')

  const requiredInRecord = schemaExport(defineSchema({
    events: defineTable(v.union(
      v.object({ kind: v.literal('a'), userId: v.string() }),
      v.object({ kind: v.literal('b'), tags: v.array(v.object({ label: v.string() })), meta: v.record(v.string(), v.object({ ok: v.boolean(), requiredAdded: v.string() })) }),
    )),
    dueWork: defineTable({ state: v.union(v.literal('pending'), v.literal('done')) }),
  }))
  expect(() => assertAdditiveSchema({ '': baseComplex }, { '': requiredInRecord })).toThrow('Non-additive schema')
})

test('pins #620/#624 environment variables without triggering unpinned access errors', async () => {
  const keys = [
    'OPENROUTER_API_KEY', 'LEARN_V2_CALIBRATION_MODEL', 'LEARN_V2_MASTERY_MODEL',
    'LEARN_V2_SESSION_CONTENT_MODEL', 'LEARN_V2_BLUEPRINT_MODEL', 'LEARN_V2_CALENDAR_WEBHOOK_URL',
    'CLOUDFLARE_AI_SEARCH_TOKEN', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY',
    'CALENDAR_TOKEN_ENCRYPTION_KEY', 'AUDIO_OVERVIEW_JOB_SECRET', 'QUIZ_ASSESSMENT_WRITE_SECRET',
  ]
  await expect(withPinnedEnvironment(async () => keys.map(key => process.env[key]))).resolves.toHaveLength(keys.length)
})

test('excludes scripts/ from runtime changes and scopes unchanged crons in convex/crons.ts by schedule and target', async () => {
  expect(isRuntimeChange('scripts/validate-env.mjs')).toBe(false)
  const unimport = await serverUnimportPromise
  const cronEntry = registrations.get('cron:cleanup distributed rate limits')!
  const unchangedResolver = await dispositionResolver(repoRoot, ['convex/crons.ts'], registrations, {
    unimport, nitroRuntime, baseRegistrations: registrations,
  })
  expect(unchangedResolver.affected(cronEntry)).toBeUndefined()

  const modifiedBase = new Map(registrations)
  if ('schedule' in cronEntry) {
    modifiedBase.set(cronEntry.id, { ...cronEntry, schedule: { type: 'interval', seconds: 9999 } })
  }
  const changedScheduleResolver = await dispositionResolver(repoRoot, ['convex/crons.ts'], registrations, {
    unimport, nitroRuntime, baseRegistrations: modifiedBase,
  })
  expect(changedScheduleResolver.affected(cronEntry)).toBe('cron schedule definition changed')
})

test('validates and replays declarative outbound HTTP responders deterministically while failing closed on unconfigured URLs', async () => {
  expect(() => validateOutboundResponders([{ status: 200 }])).toThrow('exactly one of url or urlPrefix')
  expect(() => validateOutboundResponders([{ url: `${CONVEX}/api/query`, status: 200 }])).toThrow('Convex backend')
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/x', status: 200, body: 'a', bodyBase64: 'YQ==' }])).toThrow('both body and bodyBase64')

  const responders = [
    { method: 'POST', url: 'https://api.example.invalid/v1/chat', status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' },
    { urlPrefix: 'https://api.example.invalid/empty', status: 204 },
  ]
  validateOutboundResponders(responders)

  const hit = matchOutboundResponse(new Request('https://api.example.invalid/v1/chat', { method: 'POST' }), responders)
  expect(hit?.status).toBe(200)
  expect(await hit?.text()).toBe('{"ok":true}')

  const empty = matchOutboundResponse(new Request('https://api.example.invalid/empty/item', { method: 'GET' }), responders)
  expect(empty?.status).toBe(204)

  const wrongMethod = matchOutboundResponse(new Request('https://api.example.invalid/v1/chat', { method: 'GET' }), responders)
  expect(wrongMethod).toBeUndefined()

  const unconfigured = matchOutboundResponse(new Request('https://unconfigured.example.invalid/x', { method: 'GET' }), responders)
  expect(unconfigured).toBeUndefined()
})

test('supports multi-RPC compactRange and explicitly declared non-increasing read savings while keeping exact parity default', () => {
  const extraA = { component: '', source: 'rateLimitBuckets.by_expiresAt', range: true, documents: 0, bytes: 0 }
  const extraB = { component: '', source: 'users.by_tokenIdentifier', range: true, documents: 0, bytes: 0 }
  const multiDef: Case = {
    ...writer.definition,
    compactRange: [
      { component: '', source: 'rateLimitBuckets.by_expiresAt', maxExtra: 2 },
      { component: '', source: 'users.by_tokenIdentifier' },
    ],
  }
  expect(() => compareObservation(multiDef, { ...sample, reads: [...sample.reads, extraA, extraA, extraB] }, sample)).not.toThrow()
  expect(() => compareObservation(multiDef, { ...sample, reads: [...sample.reads, extraA, extraA, extraA] }, sample)).toThrow('read costs')

  const baseTwoReads: Observation = {
    ...sample,
    reads: [
      { component: '', source: 'rateLimitBuckets.by_key', range: true, documents: 2, bytes: 400 },
      { component: '', source: 'users.by_tokenIdentifier', range: true, documents: 1, bytes: 200 },
    ],
  }
  const savedReads: Observation = {
    ...sample,
    reads: [{ component: '', source: 'rateLimitBuckets.by_key', range: true, documents: 1, bytes: 200 }],
  }
  // Undeclared read savings fail exact parity by default.
  expect(() => compareObservation(writer.definition, savedReads, baseTwoReads)).toThrow('read costs')

  const savingsDef: Case = { ...writer.definition, allowReadSavings: { reason: 'skips redundant lookup on ordinary path' } }
  expect(() => compareObservation(savingsDef, savedReads, baseTwoReads)).not.toThrow()

  // Swapped index or increased bytes/docs are still rejected even with allowReadSavings.
  const swappedIndex: Observation = {
    ...sample,
    reads: [{ component: '', source: 'rateLimitBuckets.by_expiresAt', range: true, documents: 0, bytes: 0 }],
  }
  expect(() => compareObservation(savingsDef, swappedIndex, baseTwoReads)).toThrow('read costs')
  const largerBytes: Observation = {
    ...sample,
    reads: [{ component: '', source: 'rateLimitBuckets.by_key', range: true, documents: 1, bytes: 401 }],
  }
  expect(() => compareObservation(savingsDef, largerBytes, baseTwoReads)).toThrow('read costs')
  expect(() => compareObservation({ ...writer.definition, allowReadSavings: { reason: '   ' } }, savedReads, baseTwoReads)).toThrow('non-empty reason')
})
