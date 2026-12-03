import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { convexTest } from 'convex-test'
import { defineSchema, defineTable } from 'convex/server'
import { convexToJson, v } from 'convex/values'
import { expect, test, vi } from 'vitest'
import { assertOrdinaryState, backendState, observe, type Backend, type Snapshot } from './convex-test-adapter'
import {
  assertCapturedArtifact,
  assertCaseInventory,
  assertCoverage,
  assertDisabled,
  compareObservation,
  effects,
  isLockedNuxtRenderer,
  nitroInventoryAffected,
} from './compare'
import { CONVEX, matchOutboundResponse, validateOutboundResponders, withPinnedEnvironment } from './environment'
import { installFetch } from './execution'
import { createServerUnimportFromDirs, resolveNitroRuntime } from './nitro-config'
import { analyseSource, dispositionResolver, isRuntimeChange } from './reachability'
import type { CapturedCase, Case, Golden, Observation, Registration } from './model'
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
    const entry = golden.registrations.find(candidate => candidate.kind === kind && !isLockedNuxtRenderer(candidate))!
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
      outbound: trace.outbound,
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
      outbound: trace.outbound,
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
  "return client.query('rateLimits:consume', {})",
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

test('catches aliased db/storage/scheduler writes, normalizeId tables, shadowed local symbols, and Proxy trap param mutations', () => {
  const aliasedDbDelete = analyseSource(
    'convex/example.ts',
    'export async function run(ctx: MutationCtx, id: Id<"rateLimitBuckets">) { const database = ctx.db; return database.delete(id) }',
    () => undefined,
    registrations,
  )
  expect(aliasedDbDelete.writes).toBe(true)

  const aliasedStorageStore = analyseSource(
    'convex/example.ts',
    'export async function run(ctx: ActionCtx, blob: Blob) { const s = ctx.storage; return s.store(blob) }',
    () => undefined,
    registrations,
  )
  expect(aliasedStorageStore.writes).toBe(true)

  const aliasedSchedulerCancel = analyseSource(
    'convex/example.ts',
    'export async function run(ctx: MutationCtx, jobId: Id<"_scheduled_functions">) { const sched = ctx.scheduler; return sched.cancel(jobId) }',
    () => undefined,
    registrations,
  )
  expect(aliasedSchedulerCancel.writes).toBe(true)

  const typedHelperParam = analyseSource(
    'convex/example.ts',
    'export async function rm(writer: DatabaseWriter, id: Id<"rateLimitBuckets">) { return writer.delete(id) }',
    () => undefined,
    registrations,
  )
  expect(typedHelperParam.writes).toBe(true)

  const untypedHelperParam = analyseSource(
    'convex/example.ts',
    'function rm(writer, id) { return writer.delete(id) } export async function run(ctx: MutationCtx, id: Id<"rateLimitBuckets">) { return rm(ctx.db, id) }',
    () => undefined,
    registrations,
  )
  expect(untypedHelperParam.writes).toBe(true)

  const normalizeStatic = analyseSource(
    'convex/example.ts',
    'export function check(ctx: QueryCtx, raw: string) { const database = ctx.db; return database.normalizeId("rateLimitBuckets", raw) }',
    () => undefined,
    registrations,
  )
  expect(normalizeStatic.tables.has('rateLimitBuckets')).toBe(true)
  expect(normalizeStatic.dynamicTables).toBe(false)

  const normalizeDynamic = analyseSource(
    'convex/example.ts',
    'export function check(ctx: QueryCtx, table: string, raw: string) { return ctx.db.normalizeId(table, raw) }',
    () => undefined,
    registrations,
  )
  expect(normalizeDynamic.dynamicTables).toBe(true)

  // Shadowed top-level Symbol cannot bypass Reflect.get.
  const shadowedParamSymbol = analyseSource(
    'convex/example.ts',
    'const sym = Symbol("safe"); export function bad(ctx: ActionCtx, sym: string) { return Reflect.get(ctx, sym) }',
    () => undefined,
    registrations,
  )
  expect([...shadowedParamSymbol.unresolved][0]).toMatch(/Unresolved Reflect\.get/)
  expect(shadowedParamSymbol.writes).toBe(true)

  const shadowedBlockSymbol = analyseSource(
    'convex/example.ts',
    'const sym = Symbol("safe"); export function bad(ctx: ActionCtx) { const sym = "runMutation"; return Reflect.get(ctx, sym) }',
    () => undefined,
    registrations,
  )
  expect([...shadowedBlockSymbol.unresolved][0]).toMatch(/Unresolved Reflect\.get/)
  expect(shadowedBlockSymbol.writes).toBe(true)

  // Reassigned or shadowed Proxy trap parameter cannot bypass Reflect.get/apply.
  const reassignedTrapParam = analyseSource(
    'convex/example.ts',
    'export function bad(ctx: ActionCtx) { return new Proxy(ctx, { get(t, p) { p = "runMutation"; return Reflect.get(t, p) } }) }',
    () => undefined,
    registrations,
  )
  expect([...reassignedTrapParam.unresolved][0]).toMatch(/Unresolved Reflect\.get/)
  expect(reassignedTrapParam.writes).toBe(true)

  const shadowedTrapParam = analyseSource(
    'convex/example.ts',
    'export function bad(ctx: ActionCtx) { return new Proxy(ctx, { get(t, p) { const f = (p: string) => Reflect.get(t, p); return f("runMutation") } }) }',
    () => undefined,
    registrations,
  )
  expect([...shadowedTrapParam.unresolved][0]).toMatch(/Unresolved Reflect\.get/)
  expect(shadowedTrapParam.writes).toBe(true)
})

test('real-file dispositionResolver on convex/rateLimits.ts scopes strictly to dependent registrations without false deadlocks', async () => {
  const unimport = await serverUnimportPromise
  const resolver = await dispositionResolver(repoRoot, ['convex/rateLimits.ts'], registrations, { unimport, nitroRuntime })

  // Must evaluate every live registration without throwing and without mass false deadlocks.
  const affectedEntries: Array<[string, string]> = []
  for (const entry of registrations.values()) {
    const reason = resolver.affected(entry)
    if (reason) affectedEntries.push([entry.id, reason])
    expect(() => resolver.mayWrite(entry)).not.toThrow()
  }
  expect(affectedEntries.length).toBeGreaterThanOrEqual(4)
  expect(affectedEntries.length).toBeLessThanOrEqual(20)

  const rateLimitConsume = registrations.get('convex:rateLimits:consume')!
  const rateLimitCron = registrations.get('cron:cleanup distributed rate limits')!
  const rateLimitScheduled = registrations.get('scheduled:convex:rateLimits:cleanupExpired')!
  expect(resolver.affected(rateLimitConsume)).toBe('convex/rateLimits.ts')
  expect(resolver.affected(rateLimitCron)).toContain('convex/rateLimits.ts')
  expect(resolver.affected(rateLimitScheduled)).toContain('convex/rateLimits.ts')
  expect(resolver.affected(registrations.get('nitro:POST /api/calendar/disconnect')!)).toContain('convex/rateLimits.ts')
  expect(() => assertCoverage(
    new Map([[rateLimitConsume.id, rateLimitConsume]]),
    new Map([[rateLimitConsume.id, rateLimitConsume]]),
    [],
    resolver.affected,
    resolver.mayWrite,
  )).toThrow(rateLimitConsume.id)

  // Unrelated Convex queries, convex-http routes, fetch-using routes, and forwarding-proxy callers stay unaffected.
  expect(resolver.affected(registrations.get('convex:folders:listAllFolders')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('convex-http:GET /api/auth/*')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:GET /api/calendar/connect')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:GET /api/learn/section-cache-payload')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:POST /api/rag/search')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:POST /api/chat/general')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:POST /api/quiz/topics')!)).toBeUndefined()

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

test('additive convex/schema.ts edits and imported/component schema edits scope accurately without false deadlocks', async () => {
  const unimport = await serverUnimportPromise
  const baseSchema = {
    '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string(), count: v.number() }).index('by_key', ['key']),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
    })),
  }
  const brandNewOnlySchema = {
    '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string(), count: v.number() }).index('by_key', ['key']),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
      brandNewTable: defineTable({ userId: v.string(), tag: v.string() }).index('by_userId', ['userId']),
    })),
  }
  const brandNewChanges = describeSchemaChanges(baseSchema, brandNewOnlySchema)
  expect(brandNewChanges.additive).toBe(true)
  expect([...brandNewChanges.tables]).toEqual(['brandNewTable'])
  expect([...(brandNewChanges.modifiedTables ?? [])]).toEqual([])
  expect([...brandNewChanges.indexes]).toEqual([])

  // Adding an additive brand-new table (even with a common index name like by_userId) affects 0 existing registrations.
  const brandNewResolver = await dispositionResolver(repoRoot, ['convex/schema.ts'], registrations, {
    unimport, nitroRuntime, schemaChanges: brandNewChanges,
  })
  const brandNewAffected = [...registrations.values()].filter(entry => brandNewResolver.affected(entry) !== undefined)
  expect(brandNewAffected).toEqual([])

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

  // P1 #3: Imported schema module edit with schemaChanges.tables marks dependent functions affected
  // even when convex/schema.ts is NOT in changedFiles.
  const importedModuleResolver = await dispositionResolver(
    repoRoot,
    ['shared/adaptive-learn-storage-manifest.ts'],
    registrations,
    { unimport, nitroRuntime, schemaChanges: additiveChanges },
  )
  expect(importedModuleResolver.affected(registrations.get('convex:rateLimits:consume')!)).toContain('rateLimitBuckets')
  expect(importedModuleResolver.affected(registrations.get('convex:folders:listAllFolders')!)).toBeUndefined()

  // P1 #3: Component schema change marks Better Auth component affected even without convex/schema.ts in changedFiles.
  const componentSchemaResolver = await dispositionResolver(
    repoRoot,
    [],
    registrations,
    {
      unimport,
      nitroRuntime,
      schemaChanges: { additive: true, tables: new Set(), modifiedTables: new Set(), indexes: new Set(), components: new Set(['betterAuth']) },
    },
  )
  expect(componentSchemaResolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toContain('betterAuth')
  expect(componentSchemaResolver.affected(registrations.get('convex:folders:listAllFolders')!)).toBeUndefined()

  // P1 #3: Non-additive schema change forces global impact even when convex/schema.ts is NOT in changedFiles.
  const nonAdditiveChanges = describeSchemaChanges(baseSchema, { '': { schemaValidation: true, tables: [] } })
  expect(nonAdditiveChanges.additive).toBe(false)
  const nonAdditiveWithoutSchemaFile = await dispositionResolver(
    repoRoot,
    ['shared/adaptive-learn-storage-manifest.ts'],
    registrations,
    { unimport, nitroRuntime, schemaChanges: nonAdditiveChanges },
  )
  expect(nonAdditiveWithoutSchemaFile.affected(registrations.get('convex:folders:listAllFolders')!)).toContain('non-additive schema change')
  expect(nonAdditiveWithoutSchemaFile.affected(registrations.get('nitro:ANY /**')!)).toContain('non-additive schema change')

  const globalResolver = await dispositionResolver(repoRoot, ['convex/schema.ts'], registrations, {
    unimport, nitroRuntime, schemaChanges: nonAdditiveChanges,
  })
  expect(globalResolver.affected(registrations.get('convex:folders:listAllFolders')!)).toContain('shared runtime input changed: convex/schema.ts')
  expect(globalResolver.affected(registrations.get('nitro:ANY /**')!)).toContain('shared runtime input changed: convex/schema.ts')
})

test('adding a new disabled Nitro API route or editing global configs does not deadlock on lifecycle hooks or locked renderers', async () => {
  const unimport = await serverUnimportPromise
  const newDisabledRoute: Registration = {
    id: 'nitro:POST /api/learn-v2/new-disabled-endpoint',
    kind: 'nitro',
    source: 'server/api/learn-v2/new-disabled-endpoint.post.ts',
    route: '/api/learn-v2/new-disabled-endpoint',
    method: 'POST',
    lazy: true,
  }
  const headWithNewRoute = new Map(registrations)
  headWithNewRoute.set(newDisabledRoute.id, newDisabledRoute)
  const nitroImpact = nitroInventoryAffected(registrations, headWithNewRoute)

  // Unrelated existing Nitro routes, middleware, plugins, error handlers, and locked renderers stay unaffected.
  expect(nitroImpact(registrations.get('nitro:POST /api/calendar/disconnect')!)).toBeUndefined()
  expect(nitroImpact(registrations.get('nitro:GET /api/export/me')!)).toBeUndefined()
  expect(nitroImpact(registrations.get('nitro:ANY /api/auth/**')!)).toBeUndefined()
  expect(nitroImpact(registrations.get('middleware:/:server/middleware/convex-token.ts')!)).toBeUndefined()
  expect(nitroImpact(registrations.get('nitro-plugin:npm:@nuxt/nitro-server/dist/runtime/plugins/route-rules')!)).toBeUndefined()
  expect(nitroImpact(registrations.get('nitro:ANY /**')!)).toBeUndefined()

  const newDisabledCase: CapturedCase = {
    definition: {
      id: 'new-disabled-nitro',
      entry: newDisabledRoute.id,
      mode: 'disabled',
      disabled: { outcome: { kind: 'http', status: 404, headers: [], body: '' }, reads: [] },
    },
    initial: writer.initial,
    input: { request: { path: '/api/learn-v2/new-disabled-endpoint', method: 'POST' } },
    base: null,
  }
  expect(() => assertCoverage(
    registrations,
    headWithNewRoute,
    [newDisabledCase],
    entry => nitroImpact(entry),
    () => false,
  )).not.toThrow()

  // Overlapping new routes still invalidate the shadowed existing route.
  const overlappingRoute: Registration = {
    id: 'nitro:POST /api/calendar/:action',
    kind: 'nitro',
    source: 'server/api/calendar/[action].post.ts',
    route: '/api/calendar/:action',
    method: 'POST',
    lazy: true,
  }
  const headWithOverlap = new Map(registrations)
  headWithOverlap.set(overlappingRoute.id, overlappingRoute)
  const overlapImpact = nitroInventoryAffected(registrations, headWithOverlap)
  expect(overlapImpact(registrations.get('nitro:POST /api/calendar/disconnect')!)).toContain('Nitro route precedence overlap')
  expect(overlapImpact(registrations.get('nitro:GET /api/export/me')!)).toBeUndefined()

  // Global edits (convex/convex.config.ts and nuxt.config.ts) do not deadlock on non-directly-callable
  // lifecycle hooks or unchanged locked Nuxt renderers once affected executable routes are covered.
  const disconnectRoute = registrations.get('nitro:POST /api/calendar/disconnect')!
  const rateLimitEntry = registrations.get('convex:rateLimits:consume')!
  const routeRulesPlugin = registrations.get('nitro-plugin:npm:@nuxt/nitro-server/dist/runtime/plugins/route-rules')!
  const errorHandler = registrations.get('nitro-error-handler:npm:@nuxt/nitro-server/dist/runtime/handlers/error')!
  const pageRenderer = registrations.get('nitro:ANY /**')!
  const islandRenderer = registrations.get('nitro:ANY /__nuxt_island/**')!
  const customPlugin: Registration = {
    id: 'nitro-plugin:server/plugins/custom.ts',
    kind: 'nitro-plugin',
    source: 'server/plugins/custom.ts',
  }
  const subset = new Map<string, Registration>([
    [rateLimitEntry.id, rateLimitEntry],
    [disconnectRoute.id, disconnectRoute],
    [routeRulesPlugin.id, routeRulesPlugin],
    [errorHandler.id, errorHandler],
    [customPlugin.id, customPlugin],
    [pageRenderer.id, pageRenderer],
    [islandRenderer.id, islandRenderer],
  ])
  const disconnectCase: CapturedCase = {
    definition: { id: 'disconnect-covered', entry: disconnectRoute.id, mode: 'refusal' },
    initial: writer.initial,
    input: { request: { path: '/api/calendar/disconnect', method: 'POST' } },
    base: { outcome: { kind: 'http', status: 401, headers: [], body: '' }, reads: [], outbound: [], writes: 0, scheduled: 0, fields: [], queue: [] },
  }

  for (const globalFile of ['convex/convex.config.ts', 'nuxt.config.ts']) {
    const resolver = await dispositionResolver(repoRoot, [globalFile], subset, { unimport, nitroRuntime })
    // Covering the affected executable entries satisfies lifecycle hooks and unchanged locked renderers without deadlocking.
    expect(() => assertCoverage(subset, subset, [writer, disconnectCase], resolver.affected, () => false)).not.toThrow()
    // Omitting executable Nitro coverage still fails closed for affected lifecycle hooks.
    expect(() => assertCoverage(subset, subset, [writer], resolver.affected, () => false)).toThrow('Uncovered registrations')
  }

  // Locked Nuxt renderers still fail closed on addition, removal, or metadata drift.
  const extraRenderer: Registration = {
    id: 'nitro:ANY /leaked-route/**',
    kind: 'nitro',
    source: 'npm:@nuxt/nitro-server/dist/runtime/handlers/renderer',
    route: '/leaked-route/**',
    method: 'ANY',
    lazy: true,
  }
  const withExtraRenderer = new Map(subset)
  withExtraRenderer.set(extraRenderer.id, extraRenderer)
  expect(() => assertCoverage(subset, withExtraRenderer, [writer, disconnectCase], () => undefined, () => false)).toThrow('PR-only renderer registration')

  const mutatedRenderer = new Map(subset)
  mutatedRenderer.set(pageRenderer.id, { ...pageRenderer, lazy: !('lazy' in pageRenderer && pageRenderer.lazy) } as Registration)
  expect(() => assertCoverage(subset, mutatedRenderer, [writer, disconnectCase], () => undefined, () => false)).toThrow('renderer metadata changed')

  const missingRenderer = new Map(subset)
  missingRenderer.delete(pageRenderer.id)
  expect(() => assertCoverage(subset, missingRenderer, [writer, disconnectCase], () => undefined, () => false)).toThrow(`Removed registration ${pageRenderer.id}`)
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

test('mayWrite distinguishes mutating GET routes and capability-off read-only POST/GET routes accurately', async () => {
  const unimport = await serverUnimportPromise
  const resolver = await dispositionResolver(repoRoot, [], registrations, { unimport, nitroRuntime })

  // Real mutating GET and POST routes.
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/export/me')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/calendar/callback')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/learn-v2/calendar/callback')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('convex-http:GET /api/auth/*')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('convex-http:POST /api/auth/*')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('convex-http:POST /learn-v2/calendar/webhook')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('nitro:POST /api/calendar/disconnect')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('convex:rateLimits:consume')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('cron:cleanup distributed rate limits')!)).toBe(true)
  expect(resolver.mayWrite(registrations.get('scheduled:convex:rateLimits:cleanupExpired')!)).toBe(true)

  // Read-only middleware, OIDC discovery, and capability-off read-only GET/POST routes.
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/convex-token.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/auth-proxy.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/0.learn-thread-redirect.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/learn/section-cache-payload')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/audio-overview/media/:artifactId')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/audio-overview/interjections/:interjectionId/media')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:GET /api/audio-overview/public/:token/media')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:POST /api/rag/search')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:POST /api/chat/general')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('nitro:POST /api/quiz/topics')!)).toBe(false)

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

test('PR-only cases require absence on the base and exact disabled observations including zero outbound requests', () => {
  const definition: Case = {
    id: 'new-disabled', entry: 'convex:new:write', mode: 'disabled',
    disabled: { outcome: { kind: 'return', value: { status: 'disabled' } }, reads: [] },
  }
  const actual: Observation = { ...definition.disabled!, outbound: [], writes: 0, scheduled: 0, fields: [], queue: [] }
  const candidate = { definition, base: null, initial: writer.initial, input: {} }
  expect(() => assertCaseInventory([definition], [candidate], new Map())).not.toThrow()
  expect(() => assertCaseInventory([definition], [candidate], new Map([[definition.entry, registrations.get(writer.definition.entry)!]]))).toThrow('Base registration')
  expect(() => assertDisabled(definition, actual)).not.toThrow()
  expect(() => assertDisabled(definition, { ...actual, writes: 1 })).toThrow('writes differs')
  expect(() => assertDisabled(definition, { ...actual, scheduled: 1 })).toThrow('scheduled differs')
  expect(() => assertDisabled(definition, { ...actual, reads: sample.reads })).toThrow('read costs')
  expect(() => assertDisabled(definition, {
    ...actual,
    outbound: [{ method: 'POST', url: 'https://api.example.invalid/v1/chat', headers: [], body: '' }],
  })).toThrow('outbound differs')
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

test('excludes scripts/ from runtime changes, scopes unchanged crons with baseRegistrations, and fails closed without it', async () => {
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

  // P2 #2: When baseRegistrations is omitted, editing convex/crons.ts fails closed on cron entries.
  const withoutBaseResolver = await dispositionResolver(repoRoot, ['convex/crons.ts'], registrations, {
    unimport, nitroRuntime,
  })
  expect(withoutBaseResolver.affected(cronEntry)).toBe('convex/crons.ts')
})

test('validates outbound HTTP responders, rejects host-prefix confusion and status < 200, and catches outbound drift end-to-end', async () => {
  expect(() => validateOutboundResponders([{ status: 200 }])).toThrow('exactly one of url or urlPrefix')
  expect(() => validateOutboundResponders([{ url: `${CONVEX}/api/query`, status: 200 }])).toThrow('Convex backend')
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/x', status: 200, body: 'a', bodyBase64: 'YQ==' }])).toThrow('both body and bodyBase64')
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/x', status: 199 }])).toThrow('Invalid outbound HTTP status')
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/x', status: 101 }])).toThrow('Invalid outbound HTTP status')

  const responders = [
    { urlPrefix: 'https://api.example.invalid', status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' },
    { urlPrefix: 'https://empty.example.invalid/empty', status: 204 },
  ]
  validateOutboundResponders(responders)

  // Host-prefix confusion must not match urlPrefix across origins.
  expect(matchOutboundResponse(new Request('https://api.example.invalid.evil.test/v1/chat', { method: 'POST' }), responders)).toBeUndefined()
  expect((await matchOutboundResponse(new Request('https://empty.example.invalid/empty/item', { method: 'GET' }), responders))?.status).toBe(204)

  // End-to-end through installFetch + observe + compareObservation.
  const fakeRegistry = { entries: new Map(), http: { lookup: () => undefined } } as unknown as Parameters<typeof installFetch>[0]
  const fakeBackend = {} as Backend
  const def: Case = { id: 'outbound-drift-sentinel', entry: 'nitro:POST /api/chat/general', mode: 'success' }

  async function runObservedFetch(run: () => Promise<unknown>): Promise<Observation> {
    installFetch(fakeRegistry, fakeBackend, { outbound: responders })
    try {
      const { result, trace } = await observe(run)
      return {
        outcome: { kind: 'return', value: result as string },
        reads: trace.reads,
        outbound: trace.outbound,
        writes: trace.writes,
        scheduled: trace.scheduled,
        fields: [],
        queue: [],
      }
    } finally {
      vi.unstubAllGlobals()
    }
  }

  // Unconfigured URL is rejected and marks trace unsupported.
  await expect(runObservedFetch(async () => {
    try {
      await fetch('https://unconfigured.example.invalid/x')
    } catch {
      return 'swallowed'
    }
  })).rejects.toThrow('unconfigured outbound request to https://unconfigured.example.invalid')

  const baseObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=1', {
      method: 'POST',
      headers: { 'X-B': '2', 'X-A': '1' },
      body: '{"prompt":"hello"}',
    })
    return await res.text()
  })
  expect(baseObs.outbound).toEqual([{
    method: 'POST',
    url: 'https://api.example.invalid/v1/items?a=1',
    headers: [['content-type', 'text/plain;charset=UTF-8'], ['x-a', '1'], ['x-b', '2']],
    body: Buffer.from('{"prompt":"hello"}').toString('base64'),
  }])

  // Reversed header insertion order matches canonically.
  const reorderedHeadersObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=1', {
      method: 'POST',
      headers: { 'x-a': '1', 'x-b': '2' },
      body: '{"prompt":"hello"}',
    })
    return await res.text()
  })
  expect(() => compareObservation(def, reorderedHeadersObs, baseObs)).not.toThrow()

  // Extra outbound call fails.
  const extraCallObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=1', {
      method: 'POST',
      headers: { 'X-A': '1', 'X-B': '2' },
      body: '{"prompt":"hello"}',
    })
    await fetch('https://empty.example.invalid/empty/ping', { method: 'GET' })
    return await res.text()
  })
  expect(() => compareObservation(def, extraCallObs, baseObs)).toThrow('outbound differs')

  // Dropped outbound call fails.
  const droppedCallObs = await runObservedFetch(async () => '{"ok":true}')
  expect(() => compareObservation(def, droppedCallObs, baseObs)).toThrow('outbound differs')

  // Mutated URL under urlPrefix fails.
  const mutatedUrlObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=2', {
      method: 'POST',
      headers: { 'X-A': '1', 'X-B': '2' },
      body: '{"prompt":"hello"}',
    })
    return await res.text()
  })
  expect(() => compareObservation(def, mutatedUrlObs, baseObs)).toThrow('outbound differs')

  // Mutated HTTP method fails.
  const mutatedMethodObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=1', {
      method: 'PUT',
      headers: { 'X-A': '1', 'X-B': '2' },
      body: '{"prompt":"hello"}',
    })
    return await res.text()
  })
  expect(() => compareObservation(def, mutatedMethodObs, baseObs)).toThrow('outbound differs')

  // Mutated request header fails.
  const mutatedHeaderObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=1', {
      method: 'POST',
      headers: { 'X-A': '9', 'X-B': '2' },
      body: '{"prompt":"hello"}',
    })
    return await res.text()
  })
  expect(() => compareObservation(def, mutatedHeaderObs, baseObs)).toThrow('outbound differs')

  // Mutated request body fails.
  const mutatedBodyObs = await runObservedFetch(async () => {
    const res = await fetch('https://api.example.invalid/v1/items?a=1', {
      method: 'POST',
      headers: { 'X-A': '1', 'X-B': '2' },
      body: '{"prompt":"drifted"}',
    })
    return await res.text()
  })
  expect(() => compareObservation(def, mutatedBodyObs, baseObs)).toThrow('outbound differs')
})

test('supports multi-RPC compactRange, rejects duplicate or oversized compactRange arrays, and checks allowReadSavings', () => {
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

  // P3 #1: Reject duplicate (component, source) entries and cap array size.
  const duplicateCompactDef: Case = {
    ...writer.definition,
    compactRange: [
      { component: '', source: 'rateLimitBuckets.by_expiresAt', maxExtra: 1 },
      { component: '', source: 'rateLimitBuckets.by_expiresAt', maxExtra: 2 },
    ],
  }
  expect(() => compareObservation(duplicateCompactDef, { ...sample, reads: [...sample.reads, extraA] }, sample)).toThrow('Duplicate compactRange allowance')

  const oversizedCompactDef: Case = {
    ...writer.definition,
    compactRange: Array.from({ length: 17 }, (_, i) => ({ component: '', source: `table.by_field_${i}` })),
  }
  expect(() => compareObservation(oversizedCompactDef, { ...sample, reads: [...sample.reads, extraA] }, sample)).toThrow('exceeds maximum')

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
