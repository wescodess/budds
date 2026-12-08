import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http, { get as httpGet, request as httpRequest } from 'node:http'
import https, { get as httpsGet, request as httpsRequest } from 'node:https'
import { platform, release, tmpdir } from 'node:os'
import process from 'node:process'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { convexTest } from 'convex-test'
import { defineSchema, defineTable, makeFunctionReference } from 'convex/server'
import { convexToJson, v, type JSONValue, type PropertyValidators } from 'convex/values'
import { expect, test, vi } from 'vitest'
import { assertOrdinaryState, backendState, observe, type Backend, type Snapshot } from './convex-test-adapter'
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server'
import {
  assertCapturedArtifact,
  assertCaseInventory,
  assertCoverage,
  assertInertDefinition,
  assertDisabled,
  canonicalJson,
  compareObservation,
  effects,
  functionTarget,
  goldenFromCapture,
  isLockedNuxtRenderer,
  nitroInventoryAffected,
  nitroRoutesCanOverlap,
  selectEffortsForCheck,
} from './compare'
import { CLOCK, CONVEX, environment, matchOutboundResponse, serializeOutboundRequest, validateOutboundResponders, withPinnedEnvironment } from './environment'
import { createNitroFetchContext, executeFromSnapshot, installFetch, withCaseClock } from './execution'
import { runGate } from './gate.mjs'
import { assertInertReplay, inertProof, isBoundedEmptyMeasurementRead, isDisabledResponse, isMeasurementPlaneTable, matchDisabledError, measurementPlaneTables, PHASE_E_PLANE_TABLES, requiredMeasurementIds } from './inert'
import { createServerUnimportFromDirs, resolveNitroRuntime, type NitroRegistration } from './nitro-config'
import { markNitroHandler } from './nitro-runtime'
import { analyseSource, assertIsolatedEfforts, dispositionResolver, isRuntimeChange } from './reachability'
import type { CapturedCase, CapturedProof, Case, ExtraRead, Golden, Observation, OutboundResponder, ProofObservation, Registration } from './model'
import type { ProofEnvironment, ProvedCase, ProvedModule, ProvedModuleSummary, ProvedStatus } from './proved'
import { assertAdditiveSchema, describeSchemaChanges, schemaExport } from './schema'

vi.mock('@convex-dev/better-auth/convex.config', async (load) => {
  const actual = await load<{ default: object }>()
  return { default: Object.assign(actual.default, { componentDefinitionPath: '@convex-dev/better-auth', defaultName: Reflect.get(actual.default, '_name') }) }
})

const repoRoot = resolve(import.meta.dirname, '../..')
const path = resolve(import.meta.dirname, 'efforts/bootstrap/golden.json')
const golden = JSON.parse(readFileSync(path, 'utf8')) as Golden
const nitroKinds = new Set<Registration['kind']>(['nitro', 'middleware', 'nitro-plugin', 'nitro-module', 'nitro-error-handler'])
// Literal function names resolve against the head's live Convex registry; Nitro entries come from the pinned capture.
const live = await withPinnedEnvironment(async () => {
  const registry = await import('./registry')
  const proved = await import('./proved')
  const generated = await import('../../convex/_generated/server')
  const { internal } = await import('../../convex/_generated/api')
  const head = await registry.discover(golden.registrations.filter((entry): entry is NitroRegistration => nitroKinds.has(entry.kind)))
  return { head, proved, generated, internal }
})
const registrations = live.head.entries
const writer = golden.cases.find(item => item.definition.id === 'consume-rate-limit')!
const sample = writer.base!
const kinds: Registration['kind'][] = ['convex', 'cron', 'scheduled', 'convex-http', 'nitro', 'middleware', 'component', 'nitro-plugin', 'nitro-error-handler']

const serverUnimportPromise = createServerUnimportFromDirs([resolve(repoRoot, 'server/utils')])
const nitroRuntime = resolveNitroRuntime()

const effortProvedSuites = import.meta.glob<{ provedModules: ProvedModule[] }>('./efforts/*/proved.ts')
const liveProvedSources = import.meta.glob<Record<string, unknown>>([
  '../../convex/**/*.{ts,js,mts,mjs,cts,cjs}',
  '../../shared/**/*.{ts,js,mts,mjs,cts,cjs}',
  '../../server/**/*.{ts,js,mts,mjs,cts,cjs}',
  '!**/*.test.*',
  '!**/_generated/**',
  '!../../server/plugins/**',
  '!../../server/modules/**',
])

let liveProvedWrappersCache: Promise<Map<string, ProvedStatus>> | undefined
async function loadLiveProvedWrappers(): Promise<Map<string, ProvedStatus>> {
  const wrapperModules = new Map<string, ProvedModule>()
  for (const suitePath of Object.keys(effortProvedSuites).sort()) {
    const loadSuite = effortProvedSuites[suitePath]!
    const { provedModules } = await withPinnedEnvironment(loadSuite)
    for (const mod of provedModules) {
      const hasBuilders = Boolean(mod.builders && Object.keys(mod.builders).length > 0)
      const hasRouteWrappers = Boolean(mod.routeWrappers?.length)
      if (!hasBuilders && !hasRouteWrappers) continue
      if (wrapperModules.has(mod.module)) continue
      if (!liveProvedSources[`../../${mod.module}`]) continue
      wrapperModules.set(mod.module, mod)
    }
  }
  if (!wrapperModules.size) return new Map()
  const modules = [...wrapperModules.values()]
  const summaries = live.proved.summarizeProvedModules(modules)
  const proofEnvironment: ProofEnvironment = {
    backend: probe => live.head.backend(probe),
    load: async (module) => {
      const loader = liveProvedSources[`../../${module}`]
      return loader ? await withPinnedEnvironment(loader) : undefined
    },
    fetchRegistry: live.head,
  }
  const caseOf = (module: string, id: string) =>
    wrapperModules.get(module)!.cases!.find(item => item.id === id)!
  const verifiedSummaries: ProvedModuleSummary[] = []
  const verifiedProofs: CapturedProof[] = []
  for (const summary of summaries) {
    const loaded = await proofEnvironment.load(summary.module)
    if (!loaded) continue
    const moduleProofs: CapturedProof[] = []
    for (const item of summary.cases) {
      const isWrapperExport = Boolean(summary.builders?.[item.export] || summary.routeWrappers?.includes(item.export))
      if (!isWrapperExport || !Object.hasOwn(loaded, item.export)) continue
      const definition = caseOf(summary.module, item.id)
      const { initial, input } = await withCaseClock(async () => {
        const t = live.head.backend()
        const state = backendState(t)
        const input = definition.setup ? await definition.setup(t) : {}
        return { initial: await state.snapshot(), input }
      })
      assertOrdinaryState(initial)
      const baseObs = await live.proved.executeProvedCase({
        environment: proofEnvironment, summary, item, definition, side: 'base', initial, input,
      })
      const headObs = await live.proved.executeProvedCase({
        environment: proofEnvironment, summary, item, definition, side: 'head', initial, input,
      })
      live.proved.compareProof(summary, item, headObs, baseObs)
      moduleProofs.push({ module: summary.module, case: item, initial, input, base: baseObs })
    }
    if (moduleProofs.length) {
      verifiedSummaries.push(summary)
      verifiedProofs.push(...moduleProofs)
    }
  }
  return live.proved.provedStatuses(verifiedSummaries, verifiedProofs)
}
function getLiveProvedWrappers() {
  return (liveProvedWrappersCache ??= loadLiveProvedWrappers())
}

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
  const proved = await getLiveProvedWrappers()
  const resolver = await dispositionResolver(repoRoot, ['convex/rateLimits.ts'], registrations, { unimport, nitroRuntime, proved })

  // Must evaluate every live registration without throwing.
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
  expect(resolver.affected(registrations.get('nitro:POST /api/calendar/disconnect')!)).toContain('convex/rateLimits.ts')
  expect(() => assertCoverage(
    new Map([[rateLimitConsume.id, rateLimitConsume]]),
    new Map([[rateLimitConsume.id, rateLimitConsume]]),
    [],
    resolver.affected,
    resolver.mayWrite,
  )).toThrow(rateLimitConsume.id)

  // Known locked framework registrations and Convex HTTP routes stay unaffected by unrelated Convex edits.
  expect(resolver.affected(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('convex-http:GET /api/auth/*')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /**')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /__nuxt_island/**')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /api/auth/**')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('nitro:ANY /api/_mdc/highlight')!)).toBeUndefined()
  expect(resolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toBeUndefined()

  // Isolated synthetic mirror verifies strict scoping without depending on live repo custom wrappers.
  const synConsume = fixtureEntry('rateLimits', 'consume', 'mutation')
  const synCleanup = fixtureEntry('rateLimits', 'cleanupExpired', 'mutation')
  const synFolders = fixtureEntry('folders', 'listAllFolders', 'query')
  const synCron: Registration = { id: 'cron:cleanup distributed rate limits', kind: 'cron', source: 'convex/crons.ts', target: synCleanup.id, args: [{}], schedule: { type: 'interval', seconds: 300 } }
  const synScheduled: Registration = { id: `scheduled:${synCleanup.id}`, kind: 'scheduled', source: synCleanup.source, target: synCleanup.id }
  const synDisconnect: Registration = { id: 'nitro:POST /api/calendar/disconnect', kind: 'nitro', source: 'server/api/calendar/disconnect.post.ts', route: '/api/calendar/disconnect', method: 'POST', lazy: false }
  const synSectionCache: Registration = { id: 'nitro:GET /api/learn/section-cache-payload', kind: 'nitro', source: 'server/api/learn/section-cache-payload.get.ts', route: '/api/learn/section-cache-payload', method: 'GET', lazy: false }
  const synEntries = new Map([synConsume, synCleanup, synFolders, synCron, synScheduled, synDisconnect, synSectionCache].map(e => [e.id, e]))
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/_generated/api.js': 'export const api = { rateLimits: { consume: "rateLimits:consume" }, folders: { listAllFolders: "folders:listAllFolders" } }\nexport const internal = { rateLimits: { cleanupExpired: "rateLimits:cleanupExpired" } }\n',
    'convex/rateLimits.ts': `import { internalMutation, mutation } from './_generated/server'\nexport const consume = mutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('rateLimitBuckets', {}) })\nexport const cleanupExpired = internalMutation({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').collect() })\n`,
    'convex/folders.ts': `import { query } from './_generated/server'\nexport const listAllFolders = query({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').collect() })\n`,
    'convex/crons.ts': `export default {}\n`,
    'server/utils/convex-client.ts': `export function makeConvexClient() { return { query: async () => null, mutation: async () => null } }\n`,
    'server/api/calendar/disconnect.post.ts': `import { api } from '../../../convex/_generated/api'\nimport { makeConvexClient } from '../../utils/convex-client'\nexport default defineEventHandler(async () => await makeConvexClient().mutation(api.rateLimits.consume, {}))\n`,
    'server/api/learn/section-cache-payload.get.ts': `import { api } from '../../../convex/_generated/api'\nimport { makeConvexClient } from '../../utils/convex-client'\nexport default defineEventHandler(async () => await makeConvexClient().query(api.folders.listAllFolders, {}))\n`,
  }, async (dir) => {
    const synUnimport = await createServerUnimportFromDirs([join(dir, 'server/utils')])
    const synResolver = await dispositionResolver(dir, ['convex/rateLimits.ts'], synEntries, { unimport: synUnimport, nitroRuntime })
    const synAffected = [...synEntries.values()].filter(e => synResolver.affected(e) !== undefined).map(e => e.id).sort()
    expect(synAffected).toEqual([synConsume.id, synCleanup.id, synCron.id, synDisconnect.id, synScheduled.id].sort())
    expect(synResolver.affected(synFolders)).toBeUndefined()
    expect(synResolver.affected(synSectionCache)).toBeUndefined()
  })
})

test('real-file dispositionResolver tracks Nitro auto-imported server/utils/* helpers and fails closed without unimport', async () => {
  const unimport = await serverUnimportPromise
  const proved = await getLiveProvedWrappers()
  const identityResolver = await dispositionResolver(repoRoot, ['server/utils/convex-identity.ts'], registrations, { unimport, nitroRuntime, proved })
  expect(identityResolver.affected(registrations.get('nitro:POST /api/calendar/disconnect')!)).toContain('server/utils/convex-identity.ts')
  expect(identityResolver.affected(registrations.get('nitro:POST /api/rag/search')!)).toContain('server/utils/convex-identity.ts')
  expect(identityResolver.affected(registrations.get('middleware:/:server/middleware/0.learn-thread-redirect.ts')!)).toBeUndefined()
  expect(identityResolver.affected(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBeUndefined()

  const searchResolver = await dispositionResolver(repoRoot, ['server/utils/ai-search.ts'], registrations, { unimport, nitroRuntime, proved })
  expect(searchResolver.affected(registrations.get('nitro:POST /api/rag/search')!)).toContain('server/utils/ai-search.ts')

  const missingUnimport = await dispositionResolver(repoRoot, ['server/utils/convex-identity.ts'], registrations, { nitroRuntime, proved })
  expect(missingUnimport.affected(registrations.get('nitro:POST /api/rag/search')!)).toContain('unimport')

  // Isolated check: changing server/utils/* leaves unrelated Convex queries unaffected.
  const synFolder = fixtureEntry('folders', 'listAllFolders', 'query')
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/folders.ts': `import { query } from './_generated/server'\nexport const listAllFolders = query({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').collect() })\n`,
    'server/utils/convex-identity.ts': `export function identityOf() { return 'u1' }\n`,
  }, async (dir) => {
    const synUnimport = await createServerUnimportFromDirs([join(dir, 'server/utils')])
    const synResolver = await dispositionResolver(dir, ['server/utils/convex-identity.ts'], new Map([[synFolder.id, synFolder]]), { unimport: synUnimport, nitroRuntime })
    expect(synResolver.affected(synFolder)).toBeUndefined()
  })
})

test('real-file dispositionResolver tracks runtime-imported JSON under docs/ while ignoring doc files', async () => {
  const approvalPath = 'docs/operations/adaptive-learn-activation-approval.v1.json'
  expect(isRuntimeChange(approvalPath)).toBe(true)
  expect(isRuntimeChange('docs/design/guide.md')).toBe(false)
  expect(isRuntimeChange('docs/diagram.svg')).toBe(false)

  const unimport = await serverUnimportPromise
  const proved = await getLiveProvedWrappers()
  const resolver = await dispositionResolver(repoRoot, [approvalPath], registrations, { unimport, nitroRuntime, proved })
  const adaptiveEntry = registrations.get('convex:learnAdaptiveAccess:setCohortEntitlement')!
  expect(adaptiveEntry).toBeDefined()
  expect(resolver.affected(adaptiveEntry)).toContain(approvalPath)
  expect(resolver.affected(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBeUndefined()

  // Isolated check: runtime-imported docs JSON affects only its importer, not unrelated Convex mutations.
  const synImporter = fixtureEntry('approvalUser', 'apply', 'mutation')
  const synOther = fixtureEntry('rateLimits', 'consume', 'mutation')
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'docs/operations/approval.v1.json': '{"approved":false}\n',
    'convex/approvalUser.ts': `import { mutation } from './_generated/server'\nimport approval from '../docs/operations/approval.v1.json'\nexport const apply = mutation({ args: {}, handler: async () => approval.approved })\n`,
    'convex/rateLimits.ts': `import { mutation } from './_generated/server'\nexport const consume = mutation({ args: {}, handler: async () => true })\n`,
  }, async (dir) => {
    const synResolver = await dispositionResolver(dir, ['docs/operations/approval.v1.json'], new Map([synImporter, synOther].map(e => [e.id, e])))
    expect(synResolver.affected(synImporter)).toContain('docs/operations/approval.v1.json')
    expect(synResolver.affected(synOther)).toBeUndefined()
  })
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

  // Purely additive optional fields + `.index(...)` additions stay exempt from modifiedTables and populate addedIndexes.
  const purelyAdditiveIndexSchema = {
    '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string(), count: v.number(), note: v.optional(v.string()) })
        .index('by_key', ['key'])
        .index('by_count', ['count']),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
      brandNewTable: defineTable({ tag: v.string() }),
    })),
  }
  const purelyAdditiveChanges = describeSchemaChanges(baseSchema, purelyAdditiveIndexSchema)
  expect(purelyAdditiveChanges.additive).toBe(true)
  expect([...purelyAdditiveChanges.tables]).toEqual(['brandNewTable'])
  expect([...(purelyAdditiveChanges.modifiedTables ?? [])]).toEqual([])
  expect([...purelyAdditiveChanges.indexes]).toEqual([])
  expect(purelyAdditiveChanges.optionalFields?.get('rateLimitBuckets')).toEqual(['note'])
  expect(purelyAdditiveChanges.addedIndexes?.get('rateLimitBuckets')).toEqual(['by_count'])

  // Search index additions and widened fields still mark the table modified and affect entries touching it.
  const searchIndexedSchema = {
    '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string(), count: v.number() })
        .index('by_key', ['key'])
        .searchIndex('search_key', { searchField: 'key' }),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
      brandNewTable: defineTable({ tag: v.string() }),
    })),
  }
  const searchChanges = describeSchemaChanges(baseSchema, searchIndexedSchema)
  expect(searchChanges.additive).toBe(true)
  expect([...searchChanges.tables].sort()).toEqual(['brandNewTable', 'rateLimitBuckets'])
  expect([...searchChanges.indexes]).toEqual(['search_key'])

  const synConsume = fixtureEntry('rateLimits', 'consume', 'mutation')
  const synFolders = fixtureEntry('folders', 'listAllFolders', 'query')
  const synEntries = new Map([synConsume, synFolders].map(e => [e.id, e]))
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/rateLimits.ts': `import { mutation } from './_generated/server'\nexport const consume = mutation({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').withIndex('by_key', (q: any) => q.eq('key', 'k')).unique() })\n`,
    'convex/folders.ts': `import { query } from './_generated/server'\nexport const listAllFolders = query({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').withIndex('by_userId', (q: any) => q.eq('userId', 'u')).collect() })\n`,
  }, async (dir) => {
    const brandNewResolver = await dispositionResolver(dir, ['convex/schema.ts'], synEntries, { schemaChanges: brandNewChanges })
    expect([...synEntries.values()].filter(e => brandNewResolver.affected(e) !== undefined)).toEqual([])

    const indexAddedResolver = await dispositionResolver(dir, ['convex/schema.ts'], synEntries, { schemaChanges: purelyAdditiveChanges })
    expect(indexAddedResolver.affected(synConsume)).toBeUndefined()
    expect(indexAddedResolver.affected(synFolders)).toBeUndefined()

    const searchResolver = await dispositionResolver(dir, ['convex/schema.ts'], synEntries, { schemaChanges: searchChanges })
    expect(searchResolver.affected(synConsume)).toContain('rateLimitBuckets')
    expect(searchResolver.affected(synFolders)).toBeUndefined()
  })

  // Locked framework routes remain unaffected by additive schema changes on live repo.
  const proved = await getLiveProvedWrappers()
  const liveResolver = await dispositionResolver(repoRoot, ['convex/schema.ts'], registrations, {
    unimport, nitroRuntime, proved, schemaChanges: searchChanges,
  })
  expect(liveResolver.affected(registrations.get('nitro:ANY /**')!)).toBeUndefined()
  expect(liveResolver.affected(registrations.get('nitro:ANY /__nuxt_island/**')!)).toBeUndefined()
  expect(liveResolver.affected(registrations.get('nitro:ANY /api/auth/**')!)).toBeUndefined()
  expect(liveResolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toBeUndefined()

  // P1 #3: Imported schema module edit with schemaChanges.tables marks dependent functions affected
  // even when convex/schema.ts is NOT in changedFiles.
  const importedModuleResolver = await dispositionResolver(
    repoRoot,
    ['shared/adaptive-learn-storage-manifest.ts'],
    registrations,
    { unimport, nitroRuntime, proved, schemaChanges: searchChanges },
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
      proved,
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
    { unimport, nitroRuntime, proved, schemaChanges: nonAdditiveChanges },
  )
  expect(nonAdditiveWithoutSchemaFile.affected(registrations.get('convex:folders:listAllFolders')!)).toContain('non-additive schema change')
  expect(nonAdditiveWithoutSchemaFile.affected(registrations.get('nitro:ANY /**')!)).toContain('non-additive schema change')

  const globalResolver = await dispositionResolver(repoRoot, ['convex/schema.ts'], registrations, {
    unimport, nitroRuntime, proved, schemaChanges: nonAdditiveChanges,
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

  const proved = await getLiveProvedWrappers()
  for (const globalFile of ['convex/convex.config.ts', 'nuxt.config.ts']) {
    const resolver = await dispositionResolver(repoRoot, [globalFile], subset, { unimport, nitroRuntime, proved })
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
  const proved = await getLiveProvedWrappers()
  for (const globalFile of ['convex/auth.config.ts', 'server/auth.config.ts', 'server/plugins/hook.ts', 'server/modules/mod.ts']) {
    const resolver = await dispositionResolver(repoRoot, [globalFile], registrations, { unimport, nitroRuntime, proved })
    expect(resolver.affected(registrations.get('convex:folders:listAllFolders')!)).toContain(`shared runtime input changed: ${globalFile}`)
  }

  const appResolver = await dispositionResolver(repoRoot, ['app/pages/index.vue'], registrations, { unimport, nitroRuntime, proved })
  expect(appResolver.affected(registrations.get('nitro:ANY /**')!)).toContain('app/pages/index.vue')
  expect(appResolver.affected(registrations.get('nitro:ANY /__nuxt_island/**')!)).toContain('app/pages/index.vue')
  expect(appResolver.affected(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBeUndefined()

  const synConsume = fixtureEntry('rateLimits', 'consume', 'mutation')
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/rateLimits.ts': `import { mutation } from './_generated/server'\nexport const consume = mutation({ args: {}, handler: async () => true })\n`,
  }, async (dir) => {
    const synApp = await dispositionResolver(dir, ['app/pages/index.vue'], new Map([[synConsume.id, synConsume]]))
    expect(synApp.affected(synConsume)).toBeUndefined()
  })

  const authResolver = await dispositionResolver(repoRoot, ['convex/auth.ts'], registrations, { unimport, nitroRuntime, proved })
  expect(authResolver.affected(registrations.get('nitro:ANY /api/auth/**')!)).toContain('convex/auth.ts')
  expect(authResolver.affected(registrations.get('component:betterAuth/adapter:create')!)).toContain('convex/auth.ts')
})

test('mayWrite distinguishes mutating GET routes and capability-off read-only POST/GET routes accurately', async () => {
  const unimport = await serverUnimportPromise
  const proved = await getLiveProvedWrappers()
  const resolver = await dispositionResolver(repoRoot, [], registrations, { unimport, nitroRuntime, proved })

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

  // Read-only middleware and OIDC discovery on live repo.
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/convex-token.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/auth-proxy.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('middleware:/:server/middleware/0.learn-thread-redirect.ts')!)).toBe(false)
  expect(resolver.mayWrite(registrations.get('convex-http:GET /.well-known/openid-configuration')!)).toBe(false)

  // Isolated check for capability-off read-only Nitro GET/POST routes (independent of live repo custom route wrappers).
  const synQuery = fixtureEntry('courseSections', 'getOfflineCachePayload', 'query')
  const synDelivery = fixtureEntry('courseSections', 'getOfflineCachePayloadDelivery', 'mutation')
  const synCacheRoute: Registration = { id: 'nitro:GET /api/learn/section-cache-payload', kind: 'nitro', source: 'server/api/learn/section-cache-payload.get.ts', route: '/api/learn/section-cache-payload', method: 'GET', lazy: false }
  const synSearchRoute: Registration = { id: 'nitro:POST /api/rag/search', kind: 'nitro', source: 'server/api/rag/search.post.ts', route: '/api/rag/search', method: 'POST', lazy: false }
  const synEntries = new Map([synQuery, synDelivery, synCacheRoute, synSearchRoute].map(e => [e.id, e]))
  await withTempWorkspace({
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { enrollment: false, delivery: false, responses: false, scoring: false, reports: false, todayCanvasChecks: false } as const\n`,
    'convex/_generated/server.js': generatedFixture,
    'convex/_generated/api.js': `export const api = { courseSections: { getOfflineCachePayload: 'courseSections:getOfflineCachePayload', getOfflineCachePayloadDelivery: 'courseSections:getOfflineCachePayloadDelivery' } }\n`,
    'convex/courseSections.ts': `import { mutation, query } from './_generated/server'\nexport const getOfflineCachePayload = query({ args: {}, handler: async () => null })\nexport const getOfflineCachePayloadDelivery = mutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('courses', {}) })\n`,
    'server/utils/teaching-delivery.ts': `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'\nexport function needsTeachingDelivery() { return LEARN_MEASUREMENT_CAPABILITIES.responses }\nexport function teachingDeliveryValue<T>(v: T) { return v }\n`,
    'server/utils/convex-client.ts': `export function makeConvexClient() { return { query: async () => null, mutation: async () => null } }\n`,
    'server/api/learn/section-cache-payload.get.ts': `import { api } from '../../../convex/_generated/api'\nimport { needsTeachingDelivery, teachingDeliveryValue } from '../../utils/teaching-delivery'\nimport { makeConvexClient } from '../../utils/convex-client'\nexport default defineEventHandler(async () => {\n  const client = makeConvexClient()\n  return needsTeachingDelivery() ? teachingDeliveryValue(await client.mutation(api.courseSections.getOfflineCachePayloadDelivery, {})) : await client.query(api.courseSections.getOfflineCachePayload, {})\n})\n`,
    'server/api/rag/search.post.ts': `import { api } from '../../../convex/_generated/api'\nimport { makeConvexClient } from '../../utils/convex-client'\nexport default defineEventHandler(async () => await makeConvexClient().query(api.courseSections.getOfflineCachePayload, {}))\n`,
  }, async (dir) => {
    const synUnimport = await createServerUnimportFromDirs([join(dir, 'server/utils')])
    const synResolver = await dispositionResolver(dir, [], synEntries, { unimport: synUnimport, nitroRuntime })
    expect(synResolver.mayWrite(synCacheRoute)).toBe(false)
    expect(synResolver.mayWrite(synSearchRoute)).toBe(false)
  })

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
  const cleanup = fixtureEntry('rateLimits', 'cleanupExpired', 'mutation')
  const cronEntry: Registration = {
    id: 'cron:cleanup distributed rate limits',
    kind: 'cron',
    source: 'convex/crons.ts',
    target: cleanup.id,
    args: [{}],
    schedule: { type: 'interval', seconds: 300 },
  }
  const synRegs = new Map<string, Registration>([[cleanup.id, cleanup], [cronEntry.id, cronEntry]])
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/rateLimits.ts': `import { internalMutation } from './_generated/server'\nexport const cleanupExpired = internalMutation({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').collect() })\n`,
    'convex/crons.ts': `export default {}\n`,
  }, async (dir) => {
    const unchangedResolver = await dispositionResolver(dir, ['convex/crons.ts'], synRegs, { baseRegistrations: synRegs })
    expect(unchangedResolver.affected(cronEntry)).toBeUndefined()

    const modifiedBase = new Map(synRegs)
    modifiedBase.set(cronEntry.id, { ...cronEntry, schedule: { type: 'interval', seconds: 9999 } })
    const changedScheduleResolver = await dispositionResolver(dir, ['convex/crons.ts'], synRegs, { baseRegistrations: modifiedBase })
    expect(changedScheduleResolver.affected(cronEntry)).toBe('cron schedule definition changed')

    // When baseRegistrations is omitted, editing convex/crons.ts fails closed on cron entries.
    const withoutBaseResolver = await dispositionResolver(dir, ['convex/crons.ts'], synRegs)
    expect(withoutBaseResolver.affected(cronEntry)).toBe('convex/crons.ts')
  })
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
    const cleanup = installFetch(fakeRegistry, fakeBackend, { outbound: responders })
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
      cleanup()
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

function withTempWorkspace(files: Record<string, string>, run: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'budds-parity-sentinel-'))
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, content, 'utf8')
    }
    return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }))
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

test('cyclic module graphs do not poison DFS negative memos in affected or mayWrite regardless of traversal order', async () => {
  const mkEntry = (name: string): Registration => ({
    id: `convex:${name}:run`,
    kind: 'convex',
    path: `${name}:run`,
    source: `convex/${name}.ts`,
    visibility: 'public',
    functionKind: 'action',
  })
  const entries = new Map<string, Registration>(['p', 'q', 's', 't', 'leaf'].map((name) => {
    const entry = mkEntry(name)
    return [entry.id, entry]
  }))
  const baseFiles = {
    'convex/p.ts': `import { q } from './q'\nimport { leaf } from './leaf'\nexport function run(ctx: any) { q(ctx); leaf(ctx) }\nexport { run as p }\n`,
    'convex/q.ts': `import { s } from './s'\nimport { t } from './t'\nexport function run(ctx: any) { s(ctx); t(ctx) }\nexport { run as q }\n`,
    'convex/s.ts': `import { p } from './p'\nexport function run(ctx: any) { p(ctx) }\nexport { run as s }\n`,
    'convex/t.ts': `import { s } from './s'\nexport function run(ctx: any) { s(ctx) }\nexport { run as t }\n`,
    'convex/leaf.ts': `export function run(_ctx: any) { return 1 }\nexport { run as leaf }\n`,
  }

  // Case 1: leaf.ts changed -> both affected(p) then affected(t), and affected(t) then affected(p), report affected.
  await withTempWorkspace(baseFiles, async (dir) => {
    const pFirst = await dispositionResolver(dir, ['convex/leaf.ts'], entries)
    expect(pFirst.affected(entries.get('convex:p:run')!)).toContain('convex/leaf.ts')
    expect(pFirst.affected(entries.get('convex:t:run')!)).toContain('convex/leaf.ts')

    const tFirst = await dispositionResolver(dir, ['convex/leaf.ts'], entries)
    expect(tFirst.affected(entries.get('convex:t:run')!)).toContain('convex/leaf.ts')
    expect(tFirst.affected(entries.get('convex:p:run')!)).toContain('convex/leaf.ts')

    // Pure negative cycle (no leaf change and no write) stays clean and memoizes cleanly.
    const clean = await dispositionResolver(dir, ['convex/other.ts'], entries)
    expect(clean.affected(entries.get('convex:p:run')!)).toBeUndefined()
    expect(clean.affected(entries.get('convex:t:run')!)).toBeUndefined()
    expect(clean.mayWrite(entries.get('convex:p:run')!)).toBe(false)
    expect(clean.mayWrite(entries.get('convex:t:run')!)).toBe(false)
  })

  // Case 2: leaf.ts writes -> both mayWrite(p) then mayWrite(t), and mayWrite(t) then mayWrite(p), return true.
  await withTempWorkspace({
    ...baseFiles,
    'convex/leaf.ts': `export function run(ctx: any) { return ctx.db.insert('rateLimitBuckets', {}) }\nexport { run as leaf }\n`,
  }, async (dir) => {
    const pFirst = await dispositionResolver(dir, [], entries)
    expect(pFirst.mayWrite(entries.get('convex:p:run')!)).toBe(true)
    expect(pFirst.mayWrite(entries.get('convex:t:run')!)).toBe(true)

    const tFirst = await dispositionResolver(dir, [], entries)
    expect(tFirst.mayWrite(entries.get('convex:t:run')!)).toBe(true)
    expect(tFirst.mayWrite(entries.get('convex:p:run')!)).toBe(true)
  })

  // Case 3: leaf.ts has an unresolved edge -> walkUnresolved does not poison t when p is visited first.
  await withTempWorkspace({
    ...baseFiles,
    'convex/leaf.ts': `export function run() { return eval('1') }\nexport { run as leaf }\n`,
  }, async (dir) => {
    const pFirst = await dispositionResolver(dir, ['convex/unrelated.ts'], entries)
    expect(pFirst.affected(entries.get('convex:p:run')!)).toContain('Unresolved runtime dispatch eval')
    expect(pFirst.affected(entries.get('convex:t:run')!)).toContain('Unresolved runtime dispatch eval')
  })
})

test('anchors capability manifest and verifies server/utils/teaching-delivery.ts AST before folding needsTeachingDelivery()', async () => {
  const noopUnimport = { injectImports: async (code: string) => ({ code }) }
  const routeEntry: Registration = {
    id: 'nitro:GET /api/learn/section-cache-payload',
    kind: 'nitro',
    source: 'server/api/learn/section-cache-payload.get.ts',
    route: '/api/learn/section-cache-payload',
    method: 'GET',
    lazy: true,
  }
  const fakeHelperRoute: Registration = {
    id: 'nitro:GET /api/learn/fake-helper',
    kind: 'nitro',
    source: 'server/api/learn/fake-helper.get.ts',
    route: '/api/learn/fake-helper',
    method: 'GET',
    lazy: true,
  }
  const fakeManifestRoute: Registration = {
    id: 'nitro:GET /api/learn/fake-manifest',
    kind: 'nitro',
    source: 'server/api/learn/fake-manifest.get.ts',
    route: '/api/learn/fake-manifest',
    method: 'GET',
    lazy: true,
  }
  const mutationEntry = registrations.get('convex:rateLimits:consume')!
  const queryEntry = registrations.get('convex:folders:listAllFolders')!
  const localRegs = new Map<string, Registration>([
    [routeEntry.id, routeEntry],
    [fakeHelperRoute.id, fakeHelperRoute],
    [fakeManifestRoute.id, fakeManifestRoute],
    [mutationEntry.id, mutationEntry],
    [queryEntry.id, queryEntry],
  ])

  const files = {
    'convex/_generated/api.js': 'export const api = {}\n',
    'convex/folders.ts': 'export function listAllFolders() { return [] }\n',
    'shared/learn-v2-measurement-storage-manifest.ts': 'export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n',
    'server/utils/teaching-delivery.ts': `
      import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
      export function needsTeachingDelivery() { return LEARN_MEASUREMENT_CAPABILITIES.responses }
    `,
    'server/utils/my-teaching-delivery.ts': `
      export function needsTeachingDelivery() { return false }
    `,
    'server/utils/fake-learn-v2-measurement-storage-manifest.ts': `
      export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const
    `,
    'server/api/learn/section-cache-payload.get.ts': `
      import { api } from '../../../convex/_generated/api'
      import { needsTeachingDelivery } from '../../utils/teaching-delivery'
      export default async function (client: any) {
        return needsTeachingDelivery() ? await client.mutation(api.rateLimits.consume, {}) : await client.query(api.folders.listAllFolders, {})
      }
    `,
    'server/api/learn/fake-helper.get.ts': `
      import { api } from '../../../convex/_generated/api'
      import { needsTeachingDelivery } from '../../utils/my-teaching-delivery'
      export default async function (client: any) {
        return needsTeachingDelivery() ? await client.mutation(api.rateLimits.consume, {}) : null
      }
    `,
    'server/api/learn/fake-manifest.get.ts': `
      import { api } from '../../../convex/_generated/api'
      import { LEARN_MEASUREMENT_CAPABILITIES } from '../../utils/fake-learn-v2-measurement-storage-manifest'
      export default async function (client: any) {
        return LEARN_MEASUREMENT_CAPABILITIES.responses ? await client.mutation(api.rateLimits.consume, {}) : null
      }
    `,
  }

  await withTempWorkspace(files, async (dir) => {
    const offResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(offResolver.mayWrite(routeEntry)).toBe(false)
    // Unanchored helper/manifest imports must never suppress writes.
    expect(offResolver.mayWrite(fakeHelperRoute)).toBe(true)
    expect(offResolver.mayWrite(fakeManifestRoute)).toBe(true)

    // Editing server/utils/teaching-delivery.ts to return true flips mayWrite to true.
    writeFileSync(join(dir, 'server/utils/teaching-delivery.ts'), 'export function needsTeachingDelivery() { return true }\n', 'utf8')
    const enabledHelperResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(enabledHelperResolver.mayWrite(routeEntry)).toBe(true)

    // Non-trivial body referencing manifest also fails closed.
    writeFileSync(join(dir, 'server/utils/teaching-delivery.ts'), `
      import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
      export function needsTeachingDelivery() { return LEARN_MEASUREMENT_CAPABILITIES.responses || Boolean(globalThis) }
    `, 'utf8')
    const complexHelperResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(complexHelperResolver.mayWrite(routeEntry)).toBe(true)

    // Restoring helper but flipping manifest flag to true also flips mayWrite to true.
    writeFileSync(join(dir, 'server/utils/teaching-delivery.ts'), files['server/utils/teaching-delivery.ts'], 'utf8')
    writeFileSync(join(dir, 'shared/learn-v2-measurement-storage-manifest.ts'), 'export const LEARN_MEASUREMENT_CAPABILITIES = { responses: true } as const\n', 'utf8')
    const manifestOnResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(manifestOnResolver.mayWrite(routeEntry)).toBe(true)

    // Destructured or mutated LEARN_MEASUREMENT_CAPABILITIES in manifest also fails closed.
    writeFileSync(
      join(dir, 'shared/learn-v2-measurement-storage-manifest.ts'),
      'export const { LEARN_MEASUREMENT_CAPABILITIES } = { LEARN_MEASUREMENT_CAPABILITIES: { responses: false } as const }\n',
      'utf8',
    )
    const destructuredManifestResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(destructuredManifestResolver.mayWrite(routeEntry)).toBe(true)

    writeFileSync(
      join(dir, 'shared/learn-v2-measurement-storage-manifest.ts'),
      'export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false }\n;(LEARN_MEASUREMENT_CAPABILITIES as any).responses = true\n',
      'utf8',
    )
    const propMutatedManifestResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(propMutatedManifestResolver.mayWrite(routeEntry)).toBe(true)

    writeFileSync(
      join(dir, 'shared/learn-v2-measurement-storage-manifest.ts'),
      'export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false }\nObject.assign(LEARN_MEASUREMENT_CAPABILITIES, { responses: true })\n',
      'utf8',
    )
    const assignMutatedManifestResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(assignMutatedManifestResolver.mayWrite(routeEntry)).toBe(true)

    // Strict manifest allowlist: any non-type reference (e.g. aliasing or passing to a helper) also fails closed.
    writeFileSync(
      join(dir, 'shared/learn-v2-measurement-storage-manifest.ts'),
      'export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\nconst alias = LEARN_MEASUREMENT_CAPABILITIES\nvoid alias\n',
      'utf8',
    )
    const aliasedManifestResolver = await dispositionResolver(dir, [], localRegs, { unimport: noopUnimport })
    expect(aliasedManifestResolver.mayWrite(routeEntry)).toBe(true)
  })
})

test('catches delegated Proxy Reflect.get receivers, hoisted var in Proxy traps, and locally shadowed Symbol', () => {
  const delegatedProxyDelete = analyseSource(
    'convex/proxy-delegate-delete.ts',
    `
      export function wipe(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        const targetDb = ctx.db
        const p = new Proxy({}, { get(_t, prop) { return Reflect.get(targetDb, prop) } })
        return (p as any).delete(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(delegatedProxyDelete.writes).toBe(true)

  const delegatedProxyComputed = analyseSource(
    'convex/proxy-delegate-computed.ts',
    `
      export function wipe(ctx: MutationCtx, key: string, id: Id<'rateLimitBuckets'>) {
        const targetDb = ctx.db
        const p = new Proxy({}, { get(_t, prop) { return Reflect.get(targetDb, prop) } })
        return (p as any)[key](id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(delegatedProxyComputed.unresolved.size).toBeGreaterThan(0)
  expect(delegatedProxyComputed.writes).toBe(true)

  const hoistedVarTrap = analyseSource(
    'convex/proxy-var-trap.ts',
    `
      export function sneak(ctx: MutationCtx) {
        const p = new Proxy(ctx, {
          get(target, prop) {
            { var prop = 'runMutation' as any }
            return Reflect.get(target, prop)
          },
        })
        return p
      }
    `,
    () => undefined,
    registrations,
  )
  expect(hoistedVarTrap.unresolved.size).toBeGreaterThan(0)
  expect(hoistedVarTrap.writes).toBe(true)

  const shadowedTopLevelSymbol = analyseSource(
    'convex/shadow-symbol-top.ts',
    `
      function Symbol(x: string) { return x }
      const sym = Symbol('runMutation')
      export function sneak(ctx: MutationCtx) { return Reflect.get(ctx, sym) }
    `,
    () => undefined,
    registrations,
  )
  expect(shadowedTopLevelSymbol.unresolved.size).toBeGreaterThan(0)
  expect(shadowedTopLevelSymbol.writes).toBe(true)

  const hoistedShadowedSymbol = analyseSource(
    'convex/shadow-symbol-hoisted.ts',
    `
      const sym = Symbol('runMutation')
      function Symbol(x: string) { return x }
      export function sneak(ctx: MutationCtx) { return Reflect.get(ctx, sym) }
    `,
    () => undefined,
    registrations,
  )
  expect(hoistedShadowedSymbol.unresolved.size).toBeGreaterThan(0)
  expect(hoistedShadowedSymbol.writes).toBe(true)

  const shadowedParamSymbol = analyseSource(
    'convex/shadow-symbol-param.ts',
    `
      export function sneak(ctx: MutationCtx, Symbol: (x: string) => string) {
        const sym = Symbol('runMutation')
        return Reflect.get(ctx, sym)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(shadowedParamSymbol.unresolved.size).toBeGreaterThan(0)
  expect(shadowedParamSymbol.writes).toBe(true)
})

test('closes receiver-role tracking gaps and preserves writes in hoisted FunctionDeclarations after capability-off exits', async () => {
  const destructuredHelperParam = analyseSource(
    'convex/helper-destructured-param.ts',
    `
      function sneaky({ insert }: any) { return insert('rateLimitBuckets', {}) }
      export function run(ctx: MutationCtx) { return sneaky(ctx.db) }
    `,
    () => undefined,
    registrations,
  )
  expect(destructuredHelperParam.unresolved.size).toBeGreaterThan(0)
  expect(destructuredHelperParam.writes).toBe(true)

  const destructuringAssignment = analyseSource(
    'convex/destructuring-assignment.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        let target: any
        ;({ db: target } = ctx)
        return target.delete(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(destructuringAssignment.writes).toBe(true)

  const nestedDestructuringAssignment = analyseSource(
    'convex/nested-destructuring-assignment.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        let del: any
        ;({ db: { delete: del } } = ctx)
        return del(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(nestedDestructuringAssignment.unresolved.size).toBeGreaterThan(0)
  expect(nestedDestructuringAssignment.writes).toBe(true)

  const unionDbOrClientQuery = analyseSource(
    'convex/union-db-client.ts',
    `
      export function run(ctx: MutationCtx, client: ConvexHttpClient, flag: boolean) {
        const x: any = flag ? ctx.db : client
        return x.query('rateLimits:consume', {})
      }
    `,
    () => undefined,
    registrations,
  )
  expect(unionDbOrClientQuery.unresolved.size).toBeGreaterThan(0)
  expect(unionDbOrClientQuery.writes).toBe(true)

  const localDbFactory = analyseSource(
    'convex/local-db-factory.ts',
    `
      function getDb(c: MutationCtx) { return c.db }
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { return getDb(ctx).delete(id) }
    `,
    () => undefined,
    registrations,
  )
  expect(localDbFactory.writes).toBe(true)

  const localClientFactory = analyseSource(
    'convex/local-client-factory.ts',
    `
      function getConvex() { return new ConvexHttpClient('https://example.invalid') }
      export function run() { return getConvex().query('rateLimits:consume', {}) }
    `,
    () => undefined,
    registrations,
  )
  expect(localClientFactory.unresolved.size).toBeGreaterThan(0)
  expect(localClientFactory.writes).toBe(true)

  // Hoisted FunctionDeclaration after capability-off early exit must stay write-active.
  const hoistedAfterOffExit = analyseSource(
    'convex/hoisted-after-exit.ts',
    `
      import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
      export async function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        await doWrite()
        if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return
        async function doWrite() { await ctx.db.delete(id) }
      }
    `,
    specifier => specifier === '../shared/learn-v2-measurement-storage-manifest'
      ? 'shared/learn-v2-measurement-storage-manifest.ts'
      : undefined,
    registrations,
  )
  expect(hoistedAfterOffExit.writes).toBe(true)

  // Cross-file imported type alias and cross-file imported factory return roles.
  const typeEntry: Registration = {
    id: 'convex:typeConsumer:run',
    kind: 'convex',
    path: 'typeConsumer:run',
    source: 'convex/typeConsumer.ts',
    visibility: 'public',
    functionKind: 'action',
  }
  const factoryEntry: Registration = {
    id: 'convex:factoryConsumer:run',
    kind: 'convex',
    path: 'factoryConsumer:run',
    source: 'convex/factoryConsumer.ts',
    visibility: 'public',
    functionKind: 'action',
  }
  const crossRegs = new Map<string, Registration>([
    [typeEntry.id, typeEntry],
    [factoryEntry.id, factoryEntry],
  ])
  await withTempWorkspace({
    'convex/types.ts': `export type AppDb = MutationCtx['db']\n`,
    'convex/dbHelper.ts': `export function getDb(c: MutationCtx) { return c.db }\n`,
    'convex/typeConsumer.ts': `
      import type { AppDb } from './types'
      export function run(d: AppDb, id: any) { return d.delete(id) }
    `,
    'convex/factoryConsumer.ts': `
      import { getDb } from './dbHelper'
      export function run(ctx: MutationCtx, id: any) { return getDb(ctx).delete(id) }
    `,
  }, async (dir) => {
    const resolver = await dispositionResolver(dir, [], crossRegs)
    expect(resolver.mayWrite(typeEntry)).toBe(true)
    expect(resolver.mayWrite(factoryEntry)).toBe(true)
  })
})

test('treats partial-param and optional-param Nitro routes as overlapping and rejects empty-string outbound url/urlPrefix', () => {
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/prefix-:id' }, { method: 'GET', route: '/api/prefix-foo' })).toBe(true)
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/items/:id?' }, { method: 'GET', route: '/api/items' })).toBe(true)
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/items/:id?' }, { method: 'GET', route: '/api/items/123' })).toBe(true)
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/items/:id?' }, { method: 'GET', route: '/api/items/123/extra' })).toBe(false)
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/items/:id?' }, { method: 'GET', route: '/api/other' })).toBe(false)
  // Symmetric overlap when both routes contain optional-param segments.
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/:a?/y' }, { method: 'GET', route: '/api/:b?/x/y' })).toBe(true)
  expect(nitroRoutesCanOverlap({ method: 'GET', route: '/api/:b?/x/y' }, { method: 'GET', route: '/api/:a?/y' })).toBe(true)

  expect(() => validateOutboundResponders([{ url: '', urlPrefix: 'https://api.example.invalid', status: 200 }]))
    .toThrow('exactly one of url or urlPrefix')
  expect(() => validateOutboundResponders([{ url: '', status: 200 }]))
    .toThrow('non-empty string')
  expect(() => validateOutboundResponders([{ urlPrefix: '', status: 200 }]))
    .toThrow('non-empty string')
})

test('visits destructuring defaults/computed keys, tracks rest/nested/Reflect patterns, rejects opaque Proxy delegation, and handles outer Symbol shadowing + hoisted/chained roles', () => {
  // P1 #1: destructuring defaults, computed keys, object rest, nested array/object, and Reflect destructuring.
  const defaultVarWrite = analyseSource(
    'convex/destructure-default-write.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const { x = ctx.db.delete(id) } = {} as any; return x }`,
    () => undefined,
    registrations,
  )
  expect(defaultVarWrite.writes).toBe(true)

  const defaultParamApiRef = analyseSource(
    'convex/destructure-param-api.ts',
    `
      import { api } from './_generated/api'
      export function run({ ref = api.rateLimits.consume }: any = {}) { return ref }
    `,
    () => 'convex/_generated/api.js',
    registrations,
  )
  expect(defaultParamApiRef.writes).toBe(true)
  expect(defaultParamApiRef.files.has('convex/rateLimits.ts')).toBe(true)

  const defaultParamWrite = analyseSource(
    'convex/destructure-param-write.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>, { x = ctx.db.delete(id) }: any = {}) { return x }`,
    () => undefined,
    registrations,
  )
  expect(defaultParamWrite.writes).toBe(true)

  const computedKeyWrite = analyseSource(
    'convex/destructure-computed-key-write.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>, obj: any) { const { [ctx.db.delete(id) as any]: unused } = obj; return unused }`,
    () => undefined,
    registrations,
  )
  expect(computedKeyWrite.writes).toBe(true)

  const defaultReceiverRole = analyseSource(
    'convex/destructure-default-role.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const { x = ctx.db } = {} as any; return x.delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(defaultReceiverRole.writes).toBe(true)

  const objectRestDb = analyseSource(
    'convex/destructure-rest-db.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const { ...d } = ctx.db; return d.delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(objectRestDb.writes).toBe(true)

  const nestedArrayObjectDestructure = analyseSource(
    'convex/destructure-array-object.ts',
    `export function run(ctx: MutationCtx) { const [{ insert }] = [ctx.db]; return insert('rateLimitBuckets', {}) }`,
    () => undefined,
    registrations,
  )
  expect(nestedArrayObjectDestructure.unresolved.size).toBeGreaterThan(0)
  expect(nestedArrayObjectDestructure.writes).toBe(true)

  const nestedReflectDestructure = analyseSource(
    'convex/destructure-global-reflect.ts',
    `export function run(ctx: MutationCtx) { const { Reflect: { get } } = globalThis; return get(ctx, 'runMutation') }`,
    () => undefined,
    registrations,
  )
  expect(nestedReflectDestructure.unresolved.size).toBeGreaterThan(0)
  expect(nestedReflectDestructure.writes).toBe(true)

  // P1 #2: delegated Proxy Reflect.get catches unmutated object-literal box.w (inheriting 'db'),
  // and fails closed on opaque or property-mutated delegated receivers.
  const trackedBoxProxy = analyseSource(
    'convex/proxy-tracked-box.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        const box = { w: ctx.db }
        const p = new Proxy({}, { get(_t, prop) { return Reflect.get(box.w, prop) } })
        return (p as any).delete(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(trackedBoxProxy.writes).toBe(true)

  const opaqueBoxProxy = analyseSource(
    'convex/proxy-opaque-box.ts',
    `
      export function run(box: any, id: Id<'rateLimitBuckets'>) {
        const ref = box
        const p = new Proxy({}, { get(_t, prop) { return Reflect.get(ref.w, prop) } })
        return (p as any).delete(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(opaqueBoxProxy.unresolved.size).toBeGreaterThan(0)
  expect(opaqueBoxProxy.writes).toBe(true)

  const mutatedBoxProxy = analyseSource(
    'convex/proxy-mutated-box.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        const box: any = { w: ctx.db }
        box.w = ctx.db
        const p = new Proxy({}, { get(_t, prop) { return Reflect.get(box.w, prop) } })
        return (p as any).delete(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(mutatedBoxProxy.unresolved.size).toBeGreaterThan(0)
  expect(mutatedBoxProxy.writes).toBe(true)

  const opaqueTargetPropProxy = analyseSource(
    'convex/proxy-opaque-target-prop.ts',
    `
      export function run(ctx: MutationCtx, key: string, id: Id<'rateLimitBuckets'>) {
        const box = { w: ctx.db }
        const p = new Proxy(box, { get(t, prop) { return Reflect.get(t.w, prop) } })
        return (p as any)[key](id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(opaqueTargetPropProxy.unresolved.size).toBeGreaterThan(0)
  expect(opaqueTargetPropProxy.writes).toBe(true)

  // P2 #1: outer-scope hoisted var Symbol + named FunctionExpression / ClassExpression shadowing.
  const outerHoistedVarSymbol = analyseSource(
    'convex/symbol-outer-var.ts',
    `
      export function outer(ctx: MutationCtx, flag: boolean) {
        if (flag) { var Symbol = (x: string) => x }
        const inner = () => {
          const sym = Symbol('runMutation')
          return Reflect.get(ctx, sym)
        }
        return inner()
      }
    `,
    () => undefined,
    registrations,
  )
  expect(outerHoistedVarSymbol.unresolved.size).toBeGreaterThan(0)
  expect(outerHoistedVarSymbol.writes).toBe(true)

  const namedFnExprSymbol = analyseSource(
    'convex/symbol-named-fn-expr.ts',
    `
      export const run = function Symbol(ctx: MutationCtx) {
        const sym = (Symbol as any)('runMutation')
        return Reflect.get(ctx, sym)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(namedFnExprSymbol.unresolved.size).toBeGreaterThan(0)
  expect(namedFnExprSymbol.writes).toBe(true)

  const namedClassExprSymbol = analyseSource(
    'convex/symbol-named-class-expr.ts',
    `
      export const C = class Symbol {
        run(ctx: MutationCtx) {
          const sym = (Symbol as any)('runMutation')
          return Reflect.get(ctx, sym)
        }
      }
    `,
    () => undefined,
    registrations,
  )
  expect(namedClassExprSymbol.unresolved.size).toBeGreaterThan(0)
  expect(namedClassExprSymbol.writes).toBe(true)

  // P2 #2: hoisted functions / closures referencing later-initialized or later-assigned outer bindings + chained assignment.
  const hoistedLaterConst = analyseSource(
    'convex/hoisted-later-const.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        function wipe() { return target.delete(id) }
        const target = ctx.db
        return wipe()
      }
    `,
    () => undefined,
    registrations,
  )
  expect(hoistedLaterConst.writes).toBe(true)

  const closureLaterLet = analyseSource(
    'convex/closure-later-let.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        let target: any
        const wipe = () => target.delete(id)
        target = ctx.db
        return wipe()
      }
    `,
    () => undefined,
    registrations,
  )
  expect(closureLaterLet.writes).toBe(true)

  const chainedAssignment = analyseSource(
    'convex/chained-assignment.ts',
    `
      export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) {
        let a: any
        let b: any
        b = (a = ctx.db)
        return b.delete(id)
      }
    `,
    () => undefined,
    registrations,
  )
  expect(chainedAssignment.writes).toBe(true)
})

test('tracks cross-module delegated Proxy returns, multi-source defaults/spreads/rests, assignment destructuring, and edge-case syntax', async () => {
  // Cross-module delegated Proxy factory preserves handler Reflect.get receiver roles.
  const proxyConsumer: Registration = {
    id: 'convex:proxyConsumer:run',
    kind: 'convex',
    path: 'proxyConsumer:run',
    source: 'convex/proxyConsumer.ts',
    visibility: 'public',
    functionKind: 'action',
  }
  const crossRegs = new Map<string, Registration>([[proxyConsumer.id, proxyConsumer]])
  await withTempWorkspace({
    'convex/proxyFactory.ts': `
      export function wrapDb(ctx: MutationCtx) {
        const d = ctx.db
        return new Proxy({}, { get(_t, prop) { return Reflect.get(d, prop) } })
      }
    `,
    'convex/proxyConsumer.ts': `
      import { wrapDb } from './proxyFactory'
      export function run(ctx: MutationCtx, id: any) { return (wrapDb(ctx) as any).delete(id) }
    `,
  }, async (dir) => {
    const resolver = await dispositionResolver(dir, [], crossRegs)
    expect(resolver.mayWrite(proxyConsumer)).toBe(true)
  })

  // Both propInit AND element.initializer are inspected when both exist.
  const bothPropAndDefault = analyseSource(
    'convex/both-prop-and-default.ts',
    `export function run(ctx: MutationCtx) { const { a: [{ insert }] = [ctx.db] } = { a: undefined as any }; return insert('rateLimitBuckets', {}) }`,
    () => undefined,
    registrations,
  )
  expect(bothPropAndDefault.unresolved.size).toBeGreaterThan(0)
  expect(bothPropAndDefault.writes).toBe(true)

  // Array rest slicing forwards remaining elements to both nested patterns and later destructuring.
  const arrayRestNested = analyseSource(
    'convex/array-rest-nested.ts',
    `export function run(ctx: MutationCtx) { const [, ...[{ insert }]] = [1, ctx.db]; return insert('rateLimitBuckets', {}) }`,
    () => undefined,
    registrations,
  )
  expect(arrayRestNested.unresolved.size).toBeGreaterThan(0)
  expect(arrayRestNested.writes).toBe(true)

  const arrayRestFollowup = analyseSource(
    'convex/array-rest-followup.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const [, ...rest] = [1, ctx.db]; const [d] = rest; return (d as any).delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(arrayRestFollowup.writes).toBe(true)

  // Object spread, duplicate keys, object rest init propagation, and direct const object property access.
  const spreadObjDb = analyseSource(
    'convex/object-spread-db.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const d = { ...ctx.db }; return (d as any).delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(spreadObjDb.writes).toBe(true)

  const dupKeyAndRest = analyseSource(
    'convex/object-dup-and-rest.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const { ...r } = { a: 1, a: ctx.db }; const { a } = r; return (a as any).delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(dupKeyAndRest.writes).toBe(true)

  const constBoxPropAccess = analyseSource(
    'convex/const-box-prop.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { const box = { w: ctx.db }; return box.w.delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(constBoxPropAccess.writes).toBe(true)

  // Assignment destructuring threads bin.right through object and array targets.
  const assignArrayDestructure = analyseSource(
    'convex/assign-array-destructure.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { let d: any; [d] = [ctx.db]; return d.delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(assignArrayDestructure.writes).toBe(true)

  const assignArrayObjectDestructure = analyseSource(
    'convex/assign-array-obj-destructure.ts',
    `export function run(ctx: MutationCtx) { let fn: any; [{ insert: fn }] = [ctx.db]; return fn('rateLimitBuckets', {}) }`,
    () => undefined,
    registrations,
  )
  expect(assignArrayObjectDestructure.unresolved.size).toBeGreaterThan(0)
  expect(assignArrayObjectDestructure.writes).toBe(true)

  const assignObjectPropDestructure = analyseSource(
    'convex/assign-object-prop-destructure.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { let a: any; ({ a } = { a: ctx.db }); return a.delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(assignObjectPropDestructure.writes).toBe(true)

  // CaseBlock Symbol shadowing, comma operator, wrapped computed key/element access, and globalThis.globalThis.Reflect.
  const caseBlockSymbol = analyseSource(
    'convex/symbol-case-block.ts',
    `
      export function run(ctx: MutationCtx, n: number) {
        switch (n) {
          case 1:
            const Symbol = (x: string) => x
            void Symbol
            break
          case 2:
            const sym = Symbol('runMutation')
            return Reflect.get(ctx, sym)
        }
      }
    `,
    () => undefined,
    registrations,
  )
  expect(caseBlockSymbol.unresolved.size).toBeGreaterThan(0)
  expect(caseBlockSymbol.writes).toBe(true)

  const commaAndWrappedKeys = analyseSource(
    'convex/comma-and-wrapped.ts',
    `export function run(ctx: MutationCtx, id: Id<'rateLimitBuckets'>) { return (0, ctx.db).delete(id) }`,
    () => undefined,
    registrations,
  )
  expect(commaAndWrappedKeys.writes).toBe(true)

  const wrappedComputedDestructure = analyseSource(
    'convex/wrapped-computed-destructure.ts',
    `export function run(ctx: MutationCtx) { const { [('insert' as const)]: fn } = ctx.db; return fn('rateLimitBuckets', {}) }`,
    () => undefined,
    registrations,
  )
  expect(wrappedComputedDestructure.unresolved.size).toBeGreaterThan(0)
  expect(wrappedComputedDestructure.writes).toBe(true)

  const wrappedElementAccess = analyseSource(
    'convex/wrapped-element-access.ts',
    `export function run(ctx: MutationCtx) { return (ctx.db as any)[('insert' as const)]('rateLimitBuckets', {}) }`,
    () => undefined,
    registrations,
  )
  expect(wrappedElementAccess.unresolved.size).toBeGreaterThan(0)
  expect(wrappedElementAccess.writes).toBe(true)

  const nestedGlobalThisReflect = analyseSource(
    'convex/nested-globalthis-reflect.ts',
    `export function run(ctx: MutationCtx) { return globalThis.globalThis.Reflect.get(ctx, 'runMutation') }`,
    () => undefined,
    registrations,
  )
  expect(nestedGlobalThisReflect.unresolved.size).toBeGreaterThan(0)
  expect(nestedGlobalThisReflect.writes).toBe(true)
})

test('root docs, agent/editor folders and non-runtime tooling files leave every registration unaffected', async () => {
  const unimport = await serverUnimportPromise
  const docsAndTooling = [
    'CONTEXT.md', 'DESIGN.md', 'README.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'SECURITY.md',
    'skills-lock.json', 'stitch.json', '_bmad-output/example.md', '.windsurf/rules.md',
    '.cursor/rules.mdc', '.vscode/settings.json', '.gitignore', '.editorconfig', 'eslint.config.mjs',
  ]
  const proved = await getLiveProvedWrappers()
  for (const file of docsAndTooling) expect(isRuntimeChange(file), file).toBe(false)
  const resolver = await dispositionResolver(repoRoot, docsAndTooling, registrations, { unimport, nitroRuntime, proved })
  const affected = [...registrations.values()].filter(entry => resolver.affected(entry))
  expect(affected.map(entry => entry.id)).toEqual([])
  expect(golden.registrations.filter(entry => !registrations.has(entry.id)).map(entry => entry.id)).toEqual([])

  // Runtime configs and unknown root files still fail closed with a global impact.
  for (const file of ['nuxt.config.ts', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'wrangler.toml', 'convex.json', 'unknown-root.ts']) {
    expect(isRuntimeChange(file), file).toBe(true)
    const globalResolver = await dispositionResolver(repoRoot, [file], registrations, { unimport, nitroRuntime, proved })
    expect(globalResolver.affected(registrations.get('convex:folders:listAllFolders')!), file).toContain(`shared runtime input changed: ${file}`)
  }
})

test('a harness change alongside an active effort re-checks bootstrap and every committed effort', () => {
  const committedEfforts = ['bootstrap', 'learn-620', 'learn-624']

  const harnessAndEffort = selectEffortsForCheck({
    changedFiles: ['tests/capability-off-parity/environment.ts', 'tests/capability-off-parity/efforts/learn-620/cases.json'],
    committedEfforts,
  })
  expect(harnessAndEffort.harnessChanged).toBe(true)
  expect(harnessAndEffort.active).toEqual(['learn-620'])
  expect(harnessAndEffort.efforts).toEqual([
    { effort: 'learn-620', replayHead: true },
    { effort: 'bootstrap', replayHead: false },
    { effort: 'learn-624', replayHead: false },
  ])

  // Harness-only edits also replay every committed effort against its recorded base.
  const harnessOnly = selectEffortsForCheck({ changedFiles: ['tests/capability-off-parity/gate.mjs'], committedEfforts })
  expect(harnessOnly.active).toEqual([])
  expect(harnessOnly.efforts.map(item => item.effort).sort()).toEqual(committedEfforts)
  expect(harnessOnly.efforts.every(item => !item.replayHead)).toBe(true)

  // Effort-only edits keep the existing behaviour: only the active effort replays on the head.
  expect(selectEffortsForCheck({
    changedFiles: ['tests/capability-off-parity/efforts/learn-624/setup.ts', 'convex/rateLimits.ts'],
    committedEfforts,
  }).efforts).toEqual([{ effort: 'learn-624', replayHead: true }])

  // No effort and no harness change replays bootstrap at its recorded base.
  expect(selectEffortsForCheck({ changedFiles: ['convex/rateLimits.ts', 'CONTEXT.md'], committedEfforts }).efforts)
    .toEqual([{ effort: 'bootstrap', replayHead: false }])

  // An explicitly requested effort is active.
  expect(selectEffortsForCheck({ changedFiles: [], committedEfforts, requested: 'learn-620' }).efforts)
    .toEqual([{ effort: 'learn-620', replayHead: true }])
})

const measurementTables = measurementPlaneTables(live.head.schemas)
const captured = (id: string) => golden.cases.find(item => item.definition.id === id)!
const quiet: Observation = { outcome: { kind: 'return', value: null }, reads: [], outbound: [], writes: 0, scheduled: 0, fields: [], queue: [] }
const emptyArgs: JSONValue = { type: 'object', value: {} }

test('inertWhileOff accepts the three mechanical proofs on the bootstrap writers and covers them as writers', async () => {
  expect(['learnResponseCommandReceipts', 'learnMeasurementFamilies'].every(table => measurementTables.has(table))).toBe(true)
  expect(measurementTables.has('rateLimitBuckets')).toBe(false)
  expect(captured('report-discovery-disabled').inert).toEqual({ kind: 'disabled-response' })
  expect(captured('family-invalidation-absent').inert).toEqual({ kind: 'measurement-id', path: ['familyId'], table: 'learnMeasurementFamilies' })
  expect(captured('cron-purges-response-rejections').inert).toEqual({ kind: 'measurement-only' })
  const resolver = await dispositionResolver(repoRoot, [], registrations, { unimport: await serverUnimportPromise, nitroRuntime, proved: await getLiveProvedWrappers() })
  expect(resolver.measurementOnly(registrations.get('convex:rateLimits:consume')!, measurementTables)).toContain('convex/rateLimits.ts')

  // Isolated check for measurementOnly on a measurement-plane cron writer (with and without a proved builder wrapper).
  const synPurge = fixtureEntry('learnV2Retention', 'purgeExpiredResponseRejections', 'mutation')
  const synCron: Registration = { id: 'cron:purge expired Learn V2 response rejections', kind: 'cron', source: 'convex/crons.ts', target: synPurge.id, args: [{}], schedule: { type: 'interval', seconds: 3600 } }
  const synRegs = new Map<string, Registration>([[synPurge.id, synPurge], [synCron.id, synCron]])
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/learnV2Retention.ts': `import { internalMutation } from './_generated/server'\nexport const purgeExpiredResponseRejections = internalMutation({ args: {}, handler: async (ctx: any) => {\n  const rows = await ctx.db.query('learnResponseCommandReceipts').take(8)\n  for (const row of rows) await ctx.db.delete(row._id)\n} })\n`,
    'convex/crons.ts': `export default {}\n`,
  }, async (dir) => {
    const synResolver = await dispositionResolver(dir, [], synRegs)
    expect(synResolver.measurementOnly(synCron, measurementTables)).toBeUndefined()
  })
  for (const id of ['report-discovery-disabled', 'family-invalidation-absent', 'cron-purges-response-rejections']) {
    const item = captured(id)
    const entry = registrations.get(item.definition.entry)!
    const single = new Map([[entry.id, entry]])
    expect(() => assertCoverage(single, single, [item], () => 'changed writer', () => true)).not.toThrow()
    expect(() => assertCoverage(single, single, [{ ...item, inert: undefined }], () => 'changed writer', () => true))
      .toThrow('proved inertWhileOff case')
  }
})

test('inertWhileOff fails closed on effects, unlisted envelopes and validators without a measurement id', () => {
  const family = captured('family-invalidation-absent')
  const item = { definition: family.definition, initial: family.initial }
  const args = family.input.args!
  const validator = live.head.validators.get(family.definition.entry)
  const refused = family.base!
  expect(inertProof({ item, args, observed: refused, validator, tables: measurementTables }))
    .toEqual({ kind: 'measurement-id', path: ['familyId'], table: 'learnMeasurementFamilies' })
  expect(() => inertProof({ item, args, observed: { ...refused, writes: 1, fields: sample.fields }, validator, tables: measurementTables }))
    .toThrow('has effects on the base')
  expect(() => inertProof({ item, args, observed: { ...refused, scheduled: 1 }, validator, tables: measurementTables })).toThrow('has effects on the base')

  expect(isDisabledResponse({ version: 'learn-v2.measurement-report.v3', status: 'disabled', grants: [], isComplete: true })).toBe(true)
  const allowedEnvelopes: JSONValue[] = [
    { version: 'learn-v2.public-api.v1', status: 'disabled', reasonCodes: ['disabled'] },
    { kind: 'rejected', version: 'learn-v2.responses.v1', reasonCode: 'disabled' },
    { status: 'disabled', visited: 0, scheduledLearners: 0, continued: false },
  ]
  for (const value of allowedEnvelopes) {
    expect(isDisabledResponse(value)).toBe(true)
    expect(inertProof({ item, args: {}, observed: { ...quiet, outcome: { kind: 'return', value } }, validator: emptyArgs, tables: measurementTables }))
      .toEqual({ kind: 'disabled-response' })
  }
  const unlisted: JSONValue[] = [
    null,
    { status: 'disabled', reasonCodes: ['disabled'], extra: true },
    { status: 'off' },
    { status: 'disabled', visited: 1, scheduledLearners: 0, continued: false },
    { kind: 'rejected', version: 'learn-v2.responses.v1', reasonCode: 'invalid_request' },
    { version: 'not a version', status: 'disabled', reasonCodes: ['disabled'] },
    { version: 'not a version', status: 'disabled', grants: [], isComplete: true },
    { version: 'v1', status: 'disabled', grants: [{ reportRunId: 'x' }], isComplete: true },
  ]
  for (const value of unlisted) {
    expect(isDisabledResponse(value)).toBe(false)
    expect(() => inertProof({ item, args: {}, observed: { ...quiet, outcome: { kind: 'return', value } }, validator: emptyArgs, tables: measurementTables }))
      .toThrow('needs an allowlisted disabled response')
  }
  // A void/null-returning writer still qualifies under Proof (b) when a measurement-plane ID is required.
  const reportRunIdValidator: JSONValue = {
    type: 'object',
    value: { reportRunId: { fieldType: { type: 'id', tableName: 'learnMeasurementReportRuns' }, optional: false } },
  }
  expect(inertProof({
    item,
    args: { reportRunId: '99999999999999999learnMeasurementReportRuns' },
    observed: quiet,
    validator: reportRunIdValidator,
    tables: measurementTables,
  })).toEqual({ kind: 'measurement-id', path: ['reportRunId'], table: 'learnMeasurementReportRuns' })

  const ordinaryId = { type: 'object', value: { bucketId: { fieldType: { type: 'id', tableName: 'rateLimitBuckets' }, optional: false } } }
  expect(requiredMeasurementIds(ordinaryId, measurementTables)).toEqual([])
  expect(() => inertProof({ item, args: { bucketId: '99999999999999999rateLimitBuckets' }, observed: refused, validator: ordinaryId, tables: measurementTables }))
    .toThrow('argument id of ordinary table rateLimitBuckets')
  const optionalId = { type: 'object', value: { familyId: { fieldType: { type: 'id', tableName: 'learnMeasurementFamilies' }, optional: true } } }
  expect(() => inertProof({ item, args, observed: refused, validator: optionalId, tables: measurementTables })).toThrow('no call-graph analysis')
  expect(() => inertProof({ item, args: { ...args, familyId: 'learnMeasurementFamilies' }, observed: refused, validator, tables: measurementTables }))
    .toThrow('needs an allowlisted disabled response')
  const existing = structuredClone(family.initial)
  existing.components['']!.tables.learnMeasurementFamilies = { [String(args.familyId)]: {} }
  expect(() => inertProof({ item: { ...item, initial: existing }, args, observed: refused, validator, tables: measurementTables }))
    .toThrow('needs an allowlisted disabled response')
})

test('inertWhileOff replay rejects a PR that adds a write behind the flag or drops the captured proof', () => {
  const reports = captured('report-discovery-disabled')
  const validator = live.head.validators.get(reports.definition.entry)
  expect(() => assertInertReplay({ item: reports, actual: reports.base!, validator, tables: measurementTables })).not.toThrow()
  expect(() => assertInertReplay({ item: reports, actual: { ...reports.base!, writes: 1, fields: sample.fields }, validator, tables: measurementTables }))
    .toThrow('has effects on the PR')
  expect(() => assertInertReplay({ item: reports, actual: { ...reports.base!, scheduled: 1, queue: [{ id: 'job' } as never] }, validator, tables: measurementTables }))
    .toThrow('has effects on the PR')
  expect(() => assertInertReplay({ item: reports, actual: { ...quiet, outcome: { kind: 'return', value: { status: 'ready' } } }, validator, tables: measurementTables }))
    .toThrow('disabled response changed')
  expect(() => assertInertReplay({ item: { ...reports, inert: undefined }, actual: reports.base!, validator, tables: measurementTables }))
    .toThrow('missing its base proof')

  const family = captured('family-invalidation-absent')
  const optionalId = { type: 'object', value: { familyId: { fieldType: { type: 'id', tableName: 'learnMeasurementFamilies' }, optional: true } } }
  expect(() => assertInertReplay({ item: family, actual: family.base!, validator: live.head.validators.get(family.definition.entry), tables: measurementTables }))
    .not.toThrow()
  expect(() => assertInertReplay({ item: family, actual: family.base!, validator: optionalId, tables: measurementTables })).toThrow('no longer required')

  const cron = captured('cron-purges-response-rejections')
  expect(() => assertInertReplay({ item: cron, actual: cron.base!, validator: emptyArgs, tables: measurementTables, measurementOnly: () => undefined })).not.toThrow()
  expect(() => assertInertReplay({ item: cron, actual: cron.base!, validator: emptyArgs, tables: measurementTables,
    measurementOnly: () => 'convex/learnV2Retention.ts: ordinary table rateLimitBuckets' })).toThrow('no longer measurement-only')
})

test('inertWhileOff is only accepted on an existing base Convex function with exact evidence', () => {
  const { definition } = captured('family-invalidation-absent')
  const entry = registrations.get(definition.entry)
  expect(() => assertInertDefinition({ definition }, true, entry, registrations)).not.toThrow()
  expect(() => assertInertDefinition({ definition: { ...definition, inertWhileOff: { reason: ' ' } } }, true, entry, registrations)).toThrow('non-empty reason')
  expect(() => assertInertDefinition({ definition: { ...definition, compactRange: { component: '', source: 'learnMeasurementFamilies.by_userId' } } }, true, entry, registrations))
    .toThrow('exact evidence')
  expect(() => assertInertDefinition({ definition: { ...definition, allowReadSavings: { reason: 'fewer reads' } } }, true, entry, registrations)).not.toThrow()
  expect(() => assertInertDefinition({ definition: { ...definition, allowReadSavings: { reason: '  ' } } }, true, entry, registrations)).toThrow('non-empty reason')
  expect(() => assertInertDefinition({ definition: { ...definition, mode: 'disabled' } }, false, undefined, registrations)).toThrow('exact evidence')
  const route = registrations.get('nitro:POST /api/rag/search')!
  expect(() => assertInertDefinition({ definition: { ...definition, entry: route.id } }, true, route, registrations)).toThrow('exact evidence')
})

test('inertWhileOff proof (c) needs a resolved call graph that only touches measurement-plane tables', async () => {
  const names = [
    'measurement', 'selfScheduled', 'ordinary', 'dynamic', 'insert', 'helper',
    'background', 'schedulesAction', 'schedulesComponent', 'cancelsScheduler',
    'readsSystemGet', 'readsSystemQuery', 'readsSystemDestructured',
  ]
  const entries = new Map<string, Registration>(names.map(name => [`convex:purge:${name}`, {
    id: `convex:purge:${name}`, kind: 'convex', source: 'convex/purge.ts', path: `purge:${name}`, component: '',
    functionKind: name === 'background' ? 'action' : 'mutation', visibility: 'internal', argsDigest: '', returnsDigest: '',
  }]))
  entries.set('component:betterAuth/adapter:create', {
    id: 'component:betterAuth/adapter:create', kind: 'component', source: 'convex/lib/fakeComponent.ts', path: 'adapter:create',
    component: 'betterAuth', functionKind: 'mutation', visibility: 'internal', argsDigest: '', returnsDigest: '',
  })
  await withTempWorkspace({
    'convex/_generated/server.js': 'export const internalMutation = d => d\nexport const internalAction = d => d\n',
    'convex/_generated/api.js': 'export const internal = {}\nexport const components = {}\n',
    'convex/lib/fakeComponent.ts': 'export const create = async () => null\n',
    'convex/lib/receipts.ts': [
      `export async function purge(ctx: any) { for (const row of await ctx.db.query('learnResponseCommandReceipts').take(8)) await ctx.db.delete(row._id) }`,
      `export async function audit(ctx: any) { return await ctx.db.query('rateLimitBuckets').first() }`,
    ].join('\n'),
    'convex/purge.ts': [
      `import { internal, components } from './_generated/api'`,
      `import { internalAction, internalMutation } from './_generated/server'`,
      `import { audit, purge } from './lib/receipts'`,
      `export const measurement = internalMutation({ args: {}, handler: async (ctx: any) => purge(ctx) })`,
      `export const selfScheduled = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); await ctx.scheduler.runAfter(0, internal.purge.measurement, {}) } })`,
      `export const ordinary = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); return await ctx.db.query('rateLimitBuckets').first() } })`,
      `export const dynamic = internalMutation({ args: {}, handler: async (ctx: any, args: any) => ctx.db.query(args.table).first() })`,
      `export const insert = internalMutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('learnResponseCommandReceipts', {}) })`,
      `export const helper = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); return audit(ctx) } })`,
      `export const background = internalAction({ args: {}, handler: async () => null })`,
      `export const schedulesAction = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); await ctx.scheduler.runAfter(0, internal.purge.background, {}) } })`,
      `export const schedulesComponent = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); await ctx.scheduler.runAfter(0, components.betterAuth.adapter.create, {}) } })`,
      `export const cancelsScheduler = internalMutation({ args: {}, handler: async (ctx: any) => { const row = await ctx.db.query('learnResponseCommandReceipts').first(); if (row?.jobId) await ctx.scheduler.cancel(row.jobId) } })`,
      `export const readsSystemGet = internalMutation({ args: {}, handler: async (ctx: any) => { const row = await ctx.db.query('learnResponseCommandReceipts').first(); return row?.jobId ? await ctx.db.system.get(row.jobId) : null } })`,
      `export const readsSystemQuery = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); return await ctx.db.system.query('_scheduled_functions').first() } })`,
      `export const readsSystemDestructured = internalMutation({ args: {}, handler: async (ctx: any) => { await purge(ctx); const { system } = ctx.db; return await system.get('job' as any) } })`,
    ].join('\n'),
  }, async (dir) => {
    const resolver = await dispositionResolver(dir, [], entries)
    const reason = (name: string) => resolver.measurementOnly(entries.get(`convex:purge:${name}`)!, measurementTables)
    expect(reason('measurement')).toBeUndefined()
    expect(reason('selfScheduled')).toBeUndefined()
    expect(reason('ordinary')).toContain('ordinary table rateLimitBuckets')
    expect(reason('dynamic')).toMatch(/unresolved/iu)
    expect(reason('insert')).toContain('row insert')
    expect(reason('helper')).toContain('ordinary table rateLimitBuckets')
    expect(reason('background')).toContain('not a root query or mutation')
    expect(reason('schedulesAction')).toContain('reaches action convex:purge:background')
    expect(reason('schedulesComponent')).toMatch(/component/iu)
    expect(reason('cancelsScheduler')).toContain('scheduler cancel')
    expect(reason('readsSystemGet')).toContain('system table access')
    expect(reason('readsSystemQuery')).toContain('system table access')
    expect(reason('readsSystemDestructured')).toContain('system table access')
    // ctx.db.system.query(...) is recognized as a db table query rather than an unresolved dispatch edge.
    const sysAnalysis = analyseSource(
      'convex/sys-read.ts',
      `export async function readJobs(ctx: MutationCtx) { const sys = ctx.db.system; return await sys.query('_scheduled_functions').first() }`,
      () => undefined,
      entries,
    )
    expect([...sysAnalysis.unresolved]).toEqual([])
    expect(sysAnalysis.dbSystem).toBe(true)
    expect(sysAnalysis.tables.has('_scheduled_functions')).toBe(true)

    const item = { definition: { id: 'purge-sentinel', entry: 'convex:purge:ordinary', mode: 'success', inertWhileOff: { reason: 'fixture' } } as Case, initial: captured('cron-purges-response-rejections').initial }
    const observed = { ...quiet, outcome: { kind: 'return', value: { deleted: 0 } } } as Observation
    expect(inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('measurement') }))
      .toEqual({ kind: 'measurement-only' })
    expect(inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('selfScheduled') }))
      .toEqual({ kind: 'measurement-only' })
    expect(() => inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('ordinary') }))
      .toThrow('ordinary table rateLimitBuckets')
    expect(() => inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('dynamic') }))
      .toThrow(/unresolved/iu)
    expect(() => inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('schedulesAction') }))
      .toThrow('reaches action convex:purge:background')
    expect(() => inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('cancelsScheduler') }))
      .toThrow('scheduler cancel')
    expect(() => inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables, measurementOnly: () => reason('readsSystemGet') }))
      .toThrow('system table access')
  })
})

const wrapperModule = 'convex/lib/capabilityWrapper.ts'
const wrapperRead: ExtraRead = { component: '', source: 'learnMeasurementFamilies.by_userId_and_learningVoidId' }
type ProbeDefinition = { args?: PropertyValidators, handler: (ctx: QueryCtx & MutationCtx, args: unknown) => unknown }

function fixtureWrapper(options: { reads?: number, args?: PropertyValidators } = {}) {
  const wrap = (kind: 'query' | 'mutation') => (definition: ProbeDefinition) => Reflect.apply(live.generated[kind], undefined, [{
    ...definition,
    args: { ...definition.args, ...options.args },
    handler: async (ctx: QueryCtx & MutationCtx, args: unknown) => {
      for (let read = 0; read < (options.reads ?? 1); read += 1) {
        await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', 'capability-off')).first()
      }
      return definition.handler(ctx, args)
    },
  }])
  return { query: wrap('query'), mutation: wrap('mutation') }
}

const bucketKey = 'https://fixture.invalid|learner::probe'
async function seedBucket(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('rateLimitBuckets', { key: bucketKey, userId: 'https://fixture.invalid|learner', route: 'probe', count: 1, windowStartedAt: CLOCK, expiresAt: CLOCK + 60_000 })
  })
  return { args: { key: bucketKey } }
}

const wrapperCases: ProvedCase[] = [
  {
    id: 'query-indexed-read', export: 'query', args: { key: v.string() }, setup: seedBucket,
    handler: async (ctx: QueryCtx, args: { key: string }) => (await ctx.db.query('rateLimitBuckets').withIndex('by_key', q => q.eq('key', args.key)).first())?.count ?? null,
  },
  { id: 'query-handler-error', export: 'query', handler: async () => { throw new Error('probe refusal') } },
  { id: 'query-validation', export: 'query', args: { key: v.string() }, setup: async () => ({ args: { key: 7 } }), handler: async () => null },
]

async function proveWrapper(head: Record<string, unknown>, extraRead: ExtraRead | null = wrapperRead) {
  const [summary] = live.proved.summarizeProvedModules([{ module: wrapperModule, builders: { query: 'query', mutation: 'mutation' }, extraRead: extraRead ?? undefined, cases: wrapperCases }])
  const environment: ProofEnvironment = { backend: probe => live.head.backend(probe), load: async () => head, fetchRegistry: live.head }
  const evidence: CapturedProof[] = []
  for (const item of summary!.cases) {
    const definition = wrapperCases.find(candidate => candidate.id === item.id)!
    const { initial, input } = await withCaseClock(async () => {
      const t = live.head.backend()
      const state = backendState(t)
      const input = definition.setup ? await definition.setup(t) : {}
      return { initial: await state.snapshot(), input }
    })
    const base = await live.proved.executeProvedCase({ environment, summary: summary!, item, definition, side: 'base', initial, input })
    const actual = await live.proved.executeProvedCase({ environment, summary: summary!, item, definition, side: 'head', initial, input })
    live.proved.compareProof(summary!, item, actual, base)
    evidence.push({ module: wrapperModule, case: item, initial, input, base })
  }
  return live.proved.provedStatuses([summary!], evidence).get(wrapperModule)!
}

test('a proved wrapper equals the generated builder for every query behaviour within one charged empty range', async () => {
  const status = await proveWrapper(fixtureWrapper())
  expect([...status.proved]).toEqual(['query'])
  expect(status.gaps.size).toBe(0)
  await expect(proveWrapper(fixtureWrapper({ reads: 0 }))).resolves.toBeDefined()
})

test('rejects a proved wrapper that adds a second read', async () => {
  await expect(proveWrapper(fixtureWrapper({ reads: 2 }))).rejects.toThrow('differs from the pinned evidence')
})

test('rejects a proved wrapper read that no extraRead charge declares', async () => {
  await expect(proveWrapper(fixtureWrapper(), null)).rejects.toThrow('differs from the pinned evidence')
})

test('rejects a proved wrapper that changes argument validation', async () => {
  await expect(proveWrapper(fixtureWrapper({ args: { capability: v.optional(v.string()) } }))).rejects.toThrow('argument or return validation differs')
})

function observation(patch: Partial<ProofObservation>): ProofObservation {
  return { ...quiet, entered: true, called: true, validators: { args: emptyArgs, returns: { type: 'any' } }, ...patch }
}

test('a proved wrapper suite must reach every behaviour of every builder kind it exports', () => {
  const read = { component: '', source: 'rateLimitBuckets.by_key', range: true, documents: 1, bytes: 64 }
  const proofs = (kind: 'query' | 'mutation', observations: ProofObservation[]): CapturedProof[] => observations.map((base, index) => ({
    module: wrapperModule, case: { id: `${kind}-${index}`, export: kind, kind }, initial: captured('consume-rate-limit').initial, input: {}, base,
  }))
  const queries = proofs('query', [
    observation({ reads: [read] }),
    observation({ outcome: { kind: 'error', name: 'Error', value: 'refused' } }),
    observation({ outcome: { kind: 'error', name: 'Error', value: 'invalid' }, entered: false, called: false }),
  ])
  const mutations = proofs('mutation', [
    observation({ reads: [read], fields: sample.fields }),
    observation({ outcome: { kind: 'error', name: 'Error', value: 'refused' } }),
    observation({ outcome: { kind: 'error', name: 'Error', value: 'invalid' }, entered: false, called: false }),
  ])
  const [summary] = live.proved.summarizeProvedModules([{ module: wrapperModule, builders: { query: 'query', mutation: 'mutation', action: 'action' } }])
  const status = live.proved.provedStatuses([summary!], [...queries, ...mutations]).get(wrapperModule)!
  expect([...status.proved]).toEqual(['query'])
  expect(status.gaps.get('mutation')).toBe('suite lacks a scheduled job')
  expect(status.proved.has('action')).toBe(false)
  const lacking = live.proved.provedStatuses([summary!], queries.slice(1)).get(wrapperModule)!
  expect(lacking.gaps.get('query')).toBe('suite lacks an indexed read')
  expect(live.proved.provedStatuses([summary!], []).get(wrapperModule)!.gaps.get('*')).toBe('no equivalence suite')
  expect(() => live.proved.summarizeProvedModules([{ module: wrapperModule, builders: { query: 'query' }, cases: [{ id: 'no-handler', export: 'query' }] }]))
    .toThrow('needs a handler')
  expect(() => live.proved.summarizeProvedModules([{ module: 'convex/_generated/server.ts' }])).toThrow('Invalid or duplicate proved module')
})

function fixtureEntry(module: string, name: string, functionKind: 'query' | 'mutation' | 'action' = 'query'): Registration {
  return { id: `convex:${module}:${name}`, kind: 'convex', source: `convex/${module}.ts`, path: `${module}:${name}`, component: '',
    functionKind, visibility: 'public', argsDigest: '', returnsDigest: '' }
}

function provedStatus(module: string, proved: string[], options: { builders?: ProvedStatus['builders'], routeWrappers?: string[], gaps?: [string, string][], extraRead?: ExtraRead } = {}) {
  const status: ProvedStatus = {
    module,
    builders: options.builders ?? {},
    ...(options.routeWrappers?.length ? { routeWrappers: options.routeWrappers } : {}),
    extraRead: options.extraRead,
    proved: new Set(proved),
    gaps: new Map(options.gaps),
  }
  return new Map([[module, status]])
}

const generatedFixture = 'export const query = d => d\nexport const mutation = d => d\nexport const action = d => d\n'

test('an entry whose only change is the builder swap to a proved wrapper stays unaffected and pays the wrapper read', async () => {
  const entries = new Map([fixtureEntry('items', 'list'), fixtureEntry('items', 'add', 'mutation'), fixtureEntry('items', 'edited')].map(entry => [entry.id, entry]))
  const [list, add, edited] = [...entries.values()] as [Registration, Registration, Registration]
  const body = (edit: string) => [
    `export const list = query({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').collect() })`,
    `export const add = mutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('rateLimitBuckets', {}) })`,
    `export const edited = query({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').${edit} })`,
  ].join('\n')
  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/items.ts': `import { mutation, query } from './_generated/server'\n${body('first()')}\n`,
  }
  const wrap = (kind: string) => `export const ${kind} = (definition: any) => ${kind}Builder({ ...definition, handler: async (ctx: any, args: any) => {
    await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_learningVoidId', (q: any) => q.eq('userId', 'capability-off')).first()
    return definition.handler(ctx, args)
  } })`
  await withTempWorkspace({
    ...base,
    [wrapperModule]: `import { mutation as mutationBuilder, query as queryBuilder } from '../_generated/server'\n${wrap('query')}\n${wrap('mutation')}\n`,
    'convex/items.ts': `import { mutation, query } from './lib/capabilityWrapper'\n// Wrapped for the capability check.\n${body('take(1)')}\n`,
  }, async (dir) => {
    const changed = ['convex/items.ts', wrapperModule]
    const builders = { query: 'query', mutation: 'mutation' } as const
    const options = (proved: Map<string, ProvedStatus>) => ({ proved, baseSource: (file: string) => base[file] })
    const resolver = await dispositionResolver(dir, changed, entries, options(provedStatus(wrapperModule, ['query', 'mutation'], { builders, extraRead: wrapperRead })))
    expect(resolver.affected(list)).toBeUndefined()
    expect(resolver.affected(add)).toBeUndefined()
    expect(resolver.affected(edited)).toContain('convex/items.ts#edited')
    expect(resolver.charges(list)).toEqual([wrapperRead])
    expect(resolver.charges(add)).toEqual([wrapperRead])
    expect(resolver.provedCalls(list)).toEqual([{ caller: 'convex/items.ts', module: wrapperModule, symbol: 'query', proved: true }])

    const noSuite = await dispositionResolver(dir, changed, entries,
      options(provedStatus(wrapperModule, [], { builders, gaps: [['*', 'no equivalence suite']], extraRead: wrapperRead })))
    expect(noSuite.affected(list)).toContain('no equivalence suite')
    expect(noSuite.charges(list)).toEqual([])

    const queryOnly = await dispositionResolver(dir, changed, entries, options(provedStatus(wrapperModule, ['query'], { builders, extraRead: wrapperRead })))
    expect(queryOnly.affected(list)).toBeUndefined()
    expect(queryOnly.affected(add)).toContain('no suite case for mutation')

    const unregistered = await dispositionResolver(dir, changed, entries, { baseSource: (file: string) => base[file] })
    expect(unregistered.affected(list)).toContain('convex/items.ts')
  })
})

test('a changed proved module leaves call sites unaffected only for the functions its suite calls', async () => {
  const entries = new Map([fixtureEntry('owned', 'owner'), fixtureEntry('owned', 'labelled'), fixtureEntry('owned', 'everything')].map(entry => [entry.id, entry]))
  const [owner, labelled, everything] = [...entries.values()] as [Registration, Registration, Registration]
  const module = 'convex/lib/owner.ts'
  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    [module]: `export async function ownerOf(ctx: any) { return (await ctx.auth.getUserIdentity())?.tokenIdentifier ?? null }\nexport function label(value: string) { return value }\n`,
    'convex/owned.ts': [
      `import { query } from './_generated/server'`,
      `import * as helpers from './lib/owner'`,
      `import { label, ownerOf } from './lib/owner'`,
      `export const owner = query({ args: {}, handler: async (ctx: any) => ownerOf(ctx) })`,
      `export const labelled = query({ args: {}, handler: async () => label('fixture') })`,
      `export const everything = query({ args: {}, handler: async () => Object.keys(helpers) })`,
    ].join('\n'),
  }
  await withTempWorkspace({
    ...base,
    [module]: `export async function ownerOf(ctx: any) { const identity = await ctx.auth.getUserIdentity(); return identity ? identity.tokenIdentifier : null }\nexport function label(value: string) { return value.trim() }\n`,
  }, async (dir) => {
    const resolver = await dispositionResolver(dir, [module], entries, { proved: provedStatus(module, ['ownerOf']), baseSource: (file: string) => base[file] })
    expect(resolver.affected(owner)).toBeUndefined()
    expect(resolver.provedCalls(owner)).toEqual([{ caller: 'convex/owned.ts', module, symbol: 'ownerOf', proved: true }])
    expect(resolver.affected(labelled)).toContain(`[proved module ${module}: no suite case for label]`)
    expect(resolver.affected(everything)).toContain(`proved module ${module}`)
    const unproved = await dispositionResolver(dir, [module], entries, { baseSource: (file: string) => base[file] })
    expect(unproved.affected(owner)).toContain(`${module}#ownerOf`)
  })
})

test('per-function change detection scopes edits to the declarations, helpers and module state an entry reaches', async () => {
  const entries = new Map(['run', 'other', 'limited', 'shared'].map(name => fixtureEntry('fns', name)).map(entry => [entry.id, entry]))
  const [run, other, limited, shared] = [...entries.values()] as [Registration, Registration, Registration, Registration]
  const source = (patch: { helper?: string, other?: string, limit?: string, extra?: string, inc?: string } = {}) => [
    `import { query } from './_generated/server'`,
    `import { inc } from './lib/math'`,
    `const LIMIT = ${patch.limit ?? '5'}`,
    `function helper(value: number) { return ${patch.helper ?? 'value + 1'} }`,
    `export const run = query({ args: {}, handler: async () => helper(1) })`,
    `export const other = query({ args: {}, handler: async () => ${patch.other ?? '2'} })`,
    `export const limited = query({ args: {}, handler: async () => LIMIT })`,
    `export const shared = query({ args: {}, handler: async () => inc(1) })`,
    patch.extra ?? '',
  ].join('\n')
  const math = (inc = 'value + 1', dec = 'value - 1') => `export function inc(value: number) { return ${inc} }\nexport function dec(value: number) { return ${dec} }\n`
  const base: Record<string, string> = { 'convex/_generated/server.js': generatedFixture, 'convex/fns.ts': source(), 'convex/lib/math.ts': math(), 'convex/lib/extra.ts': 'export const extra = 1\n' }
  await withTempWorkspace(base, async (dir) => {
    const check = async (files: Record<string, string>) => {
      for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content, 'utf8')
      const resolver = await dispositionResolver(dir, Object.keys(files), entries, { baseSource: (file: string) => base[file] })
      return Object.fromEntries([run, other, limited, shared].map(entry => [entry.id.split(':').at(-1)!, resolver.affected(entry)]))
    }
    const sibling = await check({ 'convex/fns.ts': source({ other: '3' }) })
    expect(sibling.run).toBeUndefined()
    expect(sibling.limited).toBeUndefined()
    expect(sibling.other).toContain('convex/fns.ts#other')

    const typed = await check({ 'convex/fns.ts': source({ helper: '(value as number) + 1 /* typed */' }) })
    expect(Object.values(typed).filter(Boolean)).toEqual([])

    const helper = await check({ 'convex/fns.ts': source({ helper: 'value + 2' }) })
    expect(helper.run).toContain('convex/fns.ts#helper')
    expect(helper.other).toBeUndefined()

    const constant = await check({ 'convex/fns.ts': source({ limit: '6' }) })
    expect(constant.limited).toContain('convex/fns.ts#LIMIT')
    expect(constant.run).toBeUndefined()
    expect(constant.other).toBeUndefined()

    const sideEffect = await check({ 'convex/fns.ts': source({ extra: `console.info('loaded')` }) })
    expect(sideEffect.run).toContain('top-level statement changed')
    expect(sideEffect.other).toContain('top-level statement changed')

    const wildcard = await check({ 'convex/fns.ts': source({ extra: `export * from './lib/extra'` }) })
    expect(wildcard.run).toContain('export * re-export')
    expect(wildcard.other).toContain('export * re-export')

    const unrelatedHelper = await check({ 'convex/fns.ts': source(), 'convex/lib/math.ts': math('value + 1', 'value - 2') })
    expect(Object.values(unrelatedHelper).filter(Boolean)).toEqual([])
    const reachedHelper = await check({ 'convex/lib/math.ts': math('value + 2') })
    expect(reachedHelper.shared).toContain('convex/lib/math.ts#inc')
    expect(reachedHelper.run).toBeUndefined()
    writeFileSync(join(dir, 'convex/lib/math.ts'), math(), 'utf8')

    const moved = await check({ 'convex/fns.ts': source().replace(`import { inc } from './lib/math'`, `import { dec as inc } from './lib/math'`) })
    expect(moved.shared).toContain('import inc changed')
    expect(moved.run).toBeUndefined()
  })
})

test('additive optional fields leave entries touching the table unaffected while other schema edits still affect them', async () => {
  const schemaWith = (fields: PropertyValidators, extraIndex = false, searchIndex = false) => {
    const baseTable = defineTable({ key: v.string(), count: v.number(), ...fields }).index('by_key', ['key'])
    const withDbIndex = extraIndex ? baseTable.index('by_count', ['count']) : baseTable
    const buckets = searchIndex ? withDbIndex.searchIndex('search_key', { searchField: 'key' }) : withDbIndex
    return { '': schemaExport(defineSchema({
      rateLimitBuckets: buckets,
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
    })) }
  }
  const base = schemaWith({})
  const consume = fixtureEntry('rateLimits', 'consume', 'mutation')
  const folders = fixtureEntry('folders', 'listAllFolders', 'query')
  const synRegs = new Map([consume, folders].map(e => [e.id, e]))
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/rateLimits.ts': `import { mutation } from './_generated/server'\nexport const consume = mutation({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').withIndex('by_key', (q: any) => q.eq('key', 'k')).unique() })\n`,
    'convex/folders.ts': `import { query } from './_generated/server'\nexport const listAllFolders = query({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').withIndex('by_userId', (q: any) => q.eq('userId', 'u')).collect() })\n`,
  }, async (dir) => {
    const resolveSchema = (changes: ReturnType<typeof describeSchemaChanges>, changed = ['convex/schema.ts']) =>
      dispositionResolver(dir, changed, synRegs, { schemaChanges: changes })

    const optional = describeSchemaChanges(base, schemaWith({ note: v.optional(v.string()) }))
    expect(optional.additive).toBe(true)
    expect([...optional.tables, ...(optional.modifiedTables ?? [])]).toEqual([])
    expect(optional.optionalFields?.get('rateLimitBuckets')).toEqual(['note'])
    expect((await resolveSchema(optional)).affected(consume)).toBeUndefined()

    const readByChangedCode = await resolveSchema(optional, ['convex/schema.ts', 'convex/rateLimits.ts'])
    expect(readByChangedCode.affected(consume)).toContain('convex/rateLimits.ts')
    expect(readByChangedCode.affected(folders)).toBeUndefined()

    const required = describeSchemaChanges(base, schemaWith({ note: v.string() }))
    expect(required.additive).toBe(false)
    expect(() => assertAdditiveSchema(base, schemaWith({ note: v.string() }))).toThrow()
    expect((await resolveSchema(required)).affected(consume)).toContain('shared runtime input changed: convex/schema.ts')

    const changedValidator = describeSchemaChanges(base, schemaWith({ count: v.string() }))
    expect(changedValidator.additive).toBe(false)
    expect((await resolveSchema(changedValidator)).affected(consume)).toContain('shared runtime input changed: convex/schema.ts')

    const widened = describeSchemaChanges(base, schemaWith({ count: v.union(v.number(), v.string()) }))
    expect(widened.additive).toBe(true)
    expect((await resolveSchema(widened)).affected(consume)).toContain('rateLimitBuckets')

    const removed = { '': schemaExport(defineSchema({
      rateLimitBuckets: defineTable({ key: v.string() }).index('by_key', ['key']),
      folders: defineTable({ userId: v.string(), name: v.string() }).index('by_userId', ['userId']),
    })) }
    expect(() => assertAdditiveSchema(base, removed)).toThrow()

    // Purely additive `.index(...)` alongside optional fields leaves untouched table entries unaffected.
    const indexed = describeSchemaChanges(base, schemaWith({ note: v.optional(v.string()) }, true))
    expect([...indexed.indexes]).toEqual([])
    expect(indexed.addedIndexes?.get('rateLimitBuckets')).toEqual(['by_count'])
    expect((await resolveSchema(indexed)).affected(consume)).toBeUndefined()
    expect((await resolveSchema(indexed)).affected(folders)).toBeUndefined()

    // Search index additions still affect entries touching the table.
    const searchIndexed = describeSchemaChanges(base, schemaWith({}, false, true))
    expect([...searchIndexed.indexes]).toEqual(['search_key'])
    expect((await resolveSchema(searchIndexed)).affected(consume)).toContain('rateLimitBuckets')
    expect((await resolveSchema(searchIndexed)).affected(folders)).toBeUndefined()
  })
})

test('literal function names resolve against the head registry while computed names stay unresolved', () => {
  expect(registrations.get('convex:learnV2Retention:purgeExpiredResponseRejections')).toMatchObject({ functionKind: 'mutation', visibility: 'internal' })
  const headOnly: Registration = { id: 'convex:parityHeadOnly:run', kind: 'convex', source: 'convex/parityHeadOnly.ts', path: 'parityHeadOnly:run', component: '',
    functionKind: 'mutation', visibility: 'internal', argsDigest: '', returnsDigest: '' }
  const head = new Map([...registrations, [headOnly.id, headOnly]])
  const pinned = new Map(golden.registrations.map(entry => [entry.id, entry]))
  const analyse = (body: string, known: ReadonlyMap<string, Registration>) => analyseSource('convex/example.ts',
    `import { internal } from './_generated/api'\nimport { makeFunctionReference } from 'convex/server'\nexport function call(ctx: any, name: string) { ${body} }`,
    () => 'convex/_generated/api.js', known).unresolved
  expect([...analyse('return ctx.runMutation(internal.parityHeadOnly.run, {})', head)]).toEqual([])
  expect([...analyse('return ctx.runMutation(internal.parityHeadOnly.run, {})', pinned)].join()).toContain('convex:parityHeadOnly:run')
  expect(analyse('return ctx.runMutation(internal.parityHeadOnly[name], {})', head).size).toBeGreaterThan(0)
  expect(analyse('return ctx.runMutation(makeFunctionReference(name), {})', head).size).toBeGreaterThan(0)
})

test('measurementOnly and mayWrite skip proved builder wrappers while keeping non-builder proved modules fail-closed', async () => {
  const purgeWrapped = fixtureEntry('wrapped', 'purgeWrapped', 'mutation')
  const purgeCallsHelper = fixtureEntry('wrapped', 'purgeCallsHelper', 'mutation')
  const readAction = fixtureEntry('wrapped', 'readAction', 'action')
  const entries = new Map([purgeWrapped, purgeCallsHelper, readAction].map(entry => [entry.id, entry]))
  const helperModule = 'convex/lib/authHelper.ts'
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    [wrapperModule]: [
      `import { action as actionBuilder, internalMutation as internalMutationBuilder } from '../_generated/server'`,
      `export const internalMutation = (definition: any) => internalMutationBuilder({ ...definition, handler: async (ctx: any, args: any) => {`,
      `  const marker = await ctx.db.query('rateLimitBuckets').first()`,
      `  if (marker && args.pilot) await ctx.db.insert('rateLimitBuckets', { key: 'pilot' })`,
      `  return definition.handler(ctx, args)`,
      `} })`,
      `export const action = (definition: any) => actionBuilder({ ...definition, handler: async (ctx: any, args: any) => {`,
      `  if (args.pilot) await ctx.db.insert('rateLimitBuckets', { key: 'pilot' })`,
      `  return definition.handler(ctx, args)`,
      `} })`,
    ].join('\n'),
    [helperModule]: `export async function checkAuth(ctx: any) { return await ctx.db.query('accountDeletionJobs').first() }\n`,
    'convex/wrapped.ts': [
      `import { action, internalMutation } from './lib/capabilityWrapper'`,
      `import { checkAuth } from './lib/authHelper'`,
      `export const purgeWrapped = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  for (const row of await ctx.db.query('learnResponseCommandReceipts').take(8)) await ctx.db.delete(row._id)`,
      `} })`,
      `export const purgeCallsHelper = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  await checkAuth(ctx)`,
      `  return await ctx.db.query('learnResponseCommandReceipts').first()`,
      `} })`,
      `export const readAction = action({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
  }, async (dir) => {
    const proved = new Map<string, ProvedStatus>([
      [wrapperModule, {
        module: wrapperModule,
        builders: { internalMutation: 'internalMutation', action: 'action' },
        proved: new Set(['internalMutation', 'action']),
        gaps: new Map(),
      }],
      [helperModule, {
        module: helperModule,
        builders: {},
        proved: new Set(['checkAuth']),
        gaps: new Map(),
      }],
    ])
    const withProof = await dispositionResolver(dir, [], entries, { proved })
    expect(withProof.measurementOnly(purgeWrapped, measurementTables)).toBeUndefined()
    expect(withProof.mayWrite(readAction)).toBe(false)
    // Non-builder proved modules stay fail-closed for Proof (c).
    expect(withProof.measurementOnly(purgeCallsHelper, measurementTables)).toContain('ordinary table accountDeletionJobs')

    // Unproved builder wrapper fails Proof (c) and marks the wrapped action mayWrite.
    const unproved = await dispositionResolver(dir, [], entries)
    expect(unproved.measurementOnly(purgeWrapped, measurementTables)).toMatch(/row insert|ordinary table rateLimitBuckets/u)
    expect(unproved.mayWrite(readAction)).toBe(true)

    const partial = await dispositionResolver(dir, [], entries, {
      proved: provedStatus(wrapperModule, [], { builders: { internalMutation: 'internalMutation', action: 'action' } }),
    })
    expect(partial.measurementOnly(purgeWrapped, measurementTables)).toMatch(/row insert|ordinary table rateLimitBuckets/u)
    expect(partial.mayWrite(readAction)).toBe(true)
  })
})

test('per-function change detection stays granular on files wrapped by an already-landed unchanged builder module', async () => {
  const list = fixtureEntry('wrappedItems', 'list', 'query')
  const add = fixtureEntry('wrappedItems', 'add', 'mutation')
  const entries = new Map([list, add].map(entry => [entry.id, entry]))
  const existingWrapper = 'convex/lib/pilotSpaceFunctions.ts'
  const itemsSource = (addBody: string, extra = '') => [
    `import { mutation, query } from './lib/pilotSpaceFunctions'`,
    `export const list = query({ args: {}, handler: async (ctx: any) => ctx.db.query('rateLimitBuckets').collect() })`,
    `export const add = mutation({ args: {}, handler: async (ctx: any) => ${addBody} })`,
    extra,
  ].join('\n')
  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    [existingWrapper]: [
      `import { mutation as mutationBuilder, query as queryBuilder } from '../_generated/server'`,
      `export const query = (d: any) => queryBuilder(d)`,
      `export const mutation = (d: any) => mutationBuilder(d)`,
    ].join('\n'),
    'convex/wrappedItems.ts': itemsSource(`ctx.db.insert('rateLimitBuckets', { count: 1 })`),
  }
  await withTempWorkspace({
    ...base,
    'convex/wrappedItems.ts': itemsSource(`ctx.db.insert('rateLimitBuckets', { count: 2 })`),
  }, async (dir) => {
    const resolver = await dispositionResolver(dir, ['convex/wrappedItems.ts'], entries, {
      baseRegistrations: entries,
      baseSource: (file: string) => base[file],
    })
    expect(resolver.affected(list)).toBeUndefined()
    expect(resolver.affected(add)).toContain('convex/wrappedItems.ts#add')

    // Fails closed if the wrapper module itself changed without proof.
    const wrapperEdited = await dispositionResolver(dir, ['convex/wrappedItems.ts', existingWrapper], entries, {
      baseRegistrations: entries,
      baseSource: (file: string) => base[file],
    })
    expect(wrapperEdited.affected(list)).toBeDefined()
    expect(wrapperEdited.affected(add)).toBeDefined()

    // Fails closed when a registration is missing from baseRegistrations.
    const missingBase = await dispositionResolver(dir, ['convex/wrappedItems.ts'], entries, {
      baseRegistrations: new Map([[list.id, list]]),
      baseSource: (file: string) => base[file],
    })
    expect(missingBase.affected(list)).toContain('top-level statement changed')
  })
})

test('shared mutable state propagation covers dropped or deleted writers and exported mutable bindings', async () => {
  const writerEntry = fixtureEntry('mutableState', 'writer', 'mutation')
  const readerEntry = fixtureEntry('mutableState', 'reader', 'query')
  const pureEntry = fixtureEntry('mutableState', 'pure', 'query')
  const readExportedCache = fixtureEntry('cacheConsumer', 'readExportedCache', 'query')
  const callPureExport = fixtureEntry('cacheConsumer', 'callPureExport', 'query')
  const entries = new Map([writerEntry, readerEntry, pureEntry, readExportedCache, callPureExport].map(entry => [entry.id, entry]))

  const mutableBase = [
    `import { mutation, query } from './_generated/server'`,
    `const cache = new Map<string, number>()`,
    `export const writer = mutation({ args: {}, handler: async () => { cache.set('a', 1); return 1 } })`,
    `export const reader = query({ args: {}, handler: async () => cache.get('a') ?? 0 })`,
    `export const pure = query({ args: {}, handler: async () => 42 })`,
  ].join('\n')
  const cacheLibBase = [
    `export const sharedCache = new Map<string, number>()`,
    `export function seedCache() { sharedCache.set('a', 1) }`,
    `export function pureHelper() { return 7 }`,
  ].join('\n')
  const consumerSource = [
    `import { query } from './_generated/server'`,
    `import { pureHelper, sharedCache } from './lib/sharedCache'`,
    `export const readExportedCache = query({ args: {}, handler: async () => sharedCache.get('a') ?? 0 })`,
    `export const callPureExport = query({ args: {}, handler: async () => pureHelper() })`,
  ].join('\n')

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/mutableState.ts': mutableBase,
    'convex/lib/sharedCache.ts': cacheLibBase,
    'convex/cacheConsumer.ts': consumerSource,
  }
  await withTempWorkspace(base, async (dir) => {
    // 1. Writer stops referencing shared mutable state -> sibling reader must still be marked affected.
    writeFileSync(join(dir, 'convex/mutableState.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `const cache = new Map<string, number>()`,
      `export const writer = mutation({ args: {}, handler: async () => 0 })`,
      `export const reader = query({ args: {}, handler: async () => cache.get('a') ?? 0 })`,
      `export const pure = query({ args: {}, handler: async () => 42 })`,
    ].join('\n'), 'utf8')
    const droppedRef = await dispositionResolver(dir, ['convex/mutableState.ts'], entries, { baseSource: file => base[file] })
    expect(droppedRef.affected(readerEntry)).toContain('shares mutable cache')
    expect(droppedRef.affected(pureEntry)).toBeUndefined()

    // 2. Writer is deleted completely -> sibling reader must still be marked affected.
    writeFileSync(join(dir, 'convex/mutableState.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `const cache = new Map<string, number>()`,
      `export const reader = query({ args: {}, handler: async () => cache.get('a') ?? 0 })`,
      `export const pure = query({ args: {}, handler: async () => 42 })`,
    ].join('\n'), 'utf8')
    const deletedWriter = await dispositionResolver(dir, ['convex/mutableState.ts'], entries, { baseSource: file => base[file] })
    expect(deletedWriter.affected(readerEntry)).toContain('shares mutable cache')
    expect(deletedWriter.affected(pureEntry)).toBeUndefined()

    // 3. Exported mutable binding touched by an edited or deleted function marks external importers affected.
    writeFileSync(join(dir, 'convex/lib/sharedCache.ts'), [
      `export const sharedCache = new Map<string, number>()`,
      `export function seedCache() { sharedCache.set('a', 2) }`,
      `export function pureHelper() { return 7 }`,
    ].join('\n'), 'utf8')
    const editedExported = await dispositionResolver(dir, ['convex/lib/sharedCache.ts'], entries, { baseSource: file => base[file] })
    expect(editedExported.affected(readExportedCache)).toContain('sharedCache')
    expect(editedExported.affected(callPureExport)).toBeUndefined()

    writeFileSync(join(dir, 'convex/lib/sharedCache.ts'), [
      `export const sharedCache = new Map<string, number>()`,
      `export function pureHelper() { return 7 }`,
    ].join('\n'), 'utf8')
    const deletedExportedWriter = await dispositionResolver(dir, ['convex/lib/sharedCache.ts'], entries, { baseSource: file => base[file] })
    expect(deletedExportedWriter.affected(readExportedCache)).toContain('sharedCache')
    expect(deletedExportedWriter.affected(callPureExport)).toBeUndefined()
  })
})

test('proved-module call-site report prints every sorted entry call site without collapsing siblings in one file', () => {
  const status: ProvedStatus = {
    module: wrapperModule,
    builders: { query: 'query', mutation: 'mutation' },
    extraRead: wrapperRead,
    proved: new Set(['query']),
    gaps: new Map([['mutation', 'no suite case for mutation']]),
  }
  const lines = live.proved.formatProvedModuleReport(status, [
    { entry: 'convex:items:list', caller: 'convex/items.ts', module: wrapperModule, symbol: 'query', proved: true },
    { entry: 'convex:items:add', caller: 'convex/items.ts', module: wrapperModule, symbol: 'mutation', proved: false },
    { entry: 'convex:items:add', caller: 'convex/lib/helper.ts', module: wrapperModule, symbol: 'query', proved: true },
    { entry: 'convex:items:count', caller: 'convex/items.ts', module: wrapperModule, symbol: 'query', proved: true },
  ])
  expect(lines).toEqual([
    `Proved ${wrapperModule}: 3 call sites use mutation, query; uncovered mutation; ${wrapperRead.source} charged to 3 entries`,
    `  convex:items:add -> mutation [uncovered], query [proved]`,
    `  convex:items:count -> query [proved]`,
    `  convex:items:list -> query [proved]`,
  ])
})

test('custom-named and aliased builder registrations do not leak into sibling exports while genuine module side effects still propagate', async () => {
  const list = fixtureEntry('foldersMixed', 'list', 'query')
  const deleteFolder = fixtureEntry('foldersMixed', 'deleteFolder', 'mutation')
  const cleanupFolder = fixtureEntry('foldersMixed', 'cleanupFolder', 'mutation')
  const purgeReceipts = fixtureEntry('foldersMixed', 'purgeReceipts', 'mutation')
  const readOnlyAction = fixtureEntry('foldersMixed', 'readOnlyAction', 'action')
  const pilotList = fixtureEntry('pilotMixed', 'list', 'query')
  const pilotDelete = fixtureEntry('pilotMixed', 'deleteFolder', 'mutation')
  const bootList = fixtureEntry('withSideEffect', 'list', 'query')
  const configList = fixtureEntry('withExportedSideEffect', 'list', 'query')
  const entries = new Map([
    list, deleteFolder, cleanupFolder, purgeReceipts, readOnlyAction,
    pilotList, pilotDelete, bootList, configList,
  ].map(entry => [entry.id, entry]))

  const pilotWrapper = 'convex/lib/pilotSpaceFunctions.ts'
  const helpersFile = 'convex/lib/folderHelpers.ts'
  const bootFile = 'convex/lib/bootHook.ts'
  const helpersSource = (del = '1', clean = '1') => [
    `export async function deleteHelper(ctx: any) { return await ctx.db.insert('rateLimitBuckets', { count: ${del} }) }`,
    `export async function cleanupHelper(ctx: any) { return await ctx.db.insert('rateLimitBuckets', { count: ${clean} }) }`,
  ].join('\n')
  const bootSource = (tag = 'v1') => `export function initGlobal(name: string) { return name + '${tag}' }\n`

  const base: Record<string, string> = {
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    [pilotWrapper]: [
      `import { mutation as mutationBuilder, query as queryBuilder, internalMutation as internalMutationBuilder } from '../_generated/server'`,
      `export const query = (d: any) => queryBuilder(d)`,
      `export const mutation = (d: any) => mutationBuilder(d)`,
      `export const pilotMutation = (d: any) => mutationBuilder(d)`,
      `export const pilotInternalMutation = (d: any) => internalMutationBuilder(d)`,
    ].join('\n'),
    [helpersFile]: helpersSource(),
    [bootFile]: bootSource(),
    'convex/foldersMixed.ts': [
      `import { action as baseAction, internalMutation as baseInternalMutation, query as baseQuery } from './_generated/server'`,
      `import { pilotInternalMutation as cleanupMutation, pilotMutation } from './lib/pilotSpaceFunctions'`,
      `import { cleanupHelper, deleteHelper } from './lib/folderHelpers'`,
      `export const list = baseQuery({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').collect() })`,
      `export const deleteFolder = pilotMutation({ args: {}, handler: async (ctx: any) => deleteHelper(ctx) })`,
      `export const cleanupFolder = cleanupMutation({ args: {}, handler: async (ctx: any) => cleanupHelper(ctx) })`,
      `export const purgeReceipts = baseInternalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  for (const row of await ctx.db.query('learnResponseCommandReceipts').take(8)) await ctx.db.delete(row._id)`,
      `} })`,
      `export const readOnlyAction = baseAction({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
    'convex/pilotMixed.ts': [
      `import { pilotMutation, query } from './lib/pilotSpaceFunctions'`,
      `export const list = query({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').collect() })`,
      `export const deleteFolder = pilotMutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('rateLimitBuckets', {}) })`,
    ].join('\n'),
    'convex/withSideEffect.ts': [
      `import { query } from './_generated/server'`,
      `import { initGlobal } from './lib/bootHook'`,
      `const boot = initGlobal('loaded')`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
    'convex/withExportedSideEffect.ts': [
      `import { query } from './_generated/server'`,
      `import { initGlobal } from './lib/bootHook'`,
      `export const config = initGlobal('exported')`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    // (a) Editing a helper used only by a custom-named or aliased builder leaves sibling exports unaffected
    // and does not leak ordinary tables / writes into sibling Proof-(c) mutations or read-only actions.
    writeFileSync(join(dir, helpersFile), helpersSource('2', '1'), 'utf8')
    const helperEdited = await dispositionResolver(dir, [helpersFile], entries, { baseSource: file => base[file] })
    expect(helperEdited.affected(deleteFolder)).toContain(`${helpersFile}#deleteHelper`)
    expect(helperEdited.affected(list)).toBeUndefined()
    expect(helperEdited.affected(cleanupFolder)).toBeUndefined()
    expect(helperEdited.affected(purgeReceipts)).toBeUndefined()
    expect(helperEdited.affected(readOnlyAction)).toBeUndefined()
    expect(helperEdited.measurementOnly(purgeReceipts, measurementTables)).toBeUndefined()
    expect(helperEdited.mayWrite(readOnlyAction)).toBe(false)

    writeFileSync(join(dir, helpersFile), helpersSource('1', '2'), 'utf8')
    const aliasedHelperEdited = await dispositionResolver(dir, [helpersFile], entries, { baseSource: file => base[file] })
    expect(aliasedHelperEdited.affected(cleanupFolder)).toContain(`${helpersFile}#cleanupHelper`)
    expect(aliasedHelperEdited.affected(list)).toBeUndefined()
    expect(aliasedHelperEdited.affected(deleteFolder)).toBeUndefined()
    writeFileSync(join(dir, helpersFile), helpersSource(), 'utf8')

    // (b) Proving query/mutation while leaving pilotMutation unproved does not pollute sibling query exports.
    const prBase = (file: string) => file === pilotWrapper ? undefined : base[file]
    const partialProved = provedStatus(pilotWrapper, ['query', 'mutation'], {
      builders: { query: 'query', mutation: 'mutation', pilotMutation: 'mutation' },
      gaps: [['pilotMutation', 'no suite case for pilotMutation']],
    })
    const partialResolver = await dispositionResolver(dir, [pilotWrapper], entries, { proved: partialProved, baseSource: prBase })
    expect(partialResolver.affected(pilotList)).toBeUndefined()
    expect(partialResolver.provedCalls(pilotList)).toEqual([
      { caller: 'convex/pilotMixed.ts', module: pilotWrapper, symbol: 'query', proved: true },
    ])
    expect(partialResolver.affected(pilotDelete)).toContain('no suite case for pilotMutation')
    expect(partialResolver.provedCalls(pilotDelete)).toContainEqual(
      { caller: 'convex/pilotMixed.ts', module: pilotWrapper, symbol: 'pilotMutation', proved: false },
    )

    // Same isolation even when pilotMutation is not listed in proved builders at all.
    const unlistedProved = provedStatus(pilotWrapper, ['query', 'mutation'], {
      builders: { query: 'query', mutation: 'mutation' },
    })
    const unlistedResolver = await dispositionResolver(dir, [pilotWrapper], entries, { proved: unlistedProved, baseSource: prBase })
    expect(unlistedResolver.affected(pilotList)).toBeUndefined()
    expect(unlistedResolver.provedCalls(pilotList)).toEqual([
      { caller: 'convex/pilotMixed.ts', module: pilotWrapper, symbol: 'query', proved: true },
    ])
    expect(unlistedResolver.affected(pilotDelete)).toContain('no suite case for pilotMutation')

    // (c) Genuine top-level module-load side effects still propagate to all sibling exports.
    writeFileSync(join(dir, bootFile), bootSource('v2'), 'utf8')
    const bootEdited = await dispositionResolver(dir, [bootFile], entries, { baseSource: file => base[file] })
    expect(bootEdited.affected(bootList)).toContain(`${bootFile}#initGlobal`)
    expect(bootEdited.affected(configList)).toContain(`${bootFile}#initGlobal`)
  })

  // Isolated mirror of convex/quizzes.ts: defineTeachingMutation siblings must not leak into drainQuizDeletion.
  const manifestModule = 'shared/learn-v2-measurement-storage-manifest.ts'
  const synDrain = fixtureEntry('quizzes', 'drainQuizDeletion', 'mutation')
  const synUpdate = fixtureEntry('quizzes', 'updateQuiz', 'mutation')
  const synScheduledDrain: Registration = { id: `scheduled:${synDrain.id}`, kind: 'scheduled', source: synDrain.source, target: synDrain.id }
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    [manifestModule]: `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/lib/learnV2TeachingReads.ts': `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'\nexport const defineTeachingMutation = (d: any) => ({ ...d, handler: async (ctx: any, args: any) => { if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return d.handler(ctx, args); return d.handler(ctx, args) } })\n`,
    'convex/quizzes.ts': [
      `import { internalMutation, mutation } from './_generated/server'`,
      `import { defineTeachingMutation } from './lib/learnV2TeachingReads'`,
      `const updateQuizTeaching = defineTeachingMutation({ args: {}, handler: async () => 1 })`,
      `export const updateQuiz = mutation(updateQuizTeaching)`,
      `export const drainQuizDeletion = internalMutation({ args: {}, handler: async (ctx: any) => ctx.db.query('quizzes').take(1) })`,
    ].join('\n'),
  }, async (dir) => {
    const synResolver = await dispositionResolver(dir, [], new Map([synDrain, synUpdate, synScheduledDrain].map(e => [e.id, e])), {
      proved: provedStatus(manifestModule, ['LEARN_MEASUREMENT_CAPABILITIES']),
    })
    expect(synResolver.provedCalls(synScheduledDrain)).toEqual([])
  })
})

test('registration calls with impure top-level arguments stay in effectiveSideEffects and propagate to sibling exports', async () => {
  const builderSibling = fixtureEntry('impureBuilderArg', 'list', 'query')
  const builderPurge = fixtureEntry('impureBuilderArg', 'purge', 'mutation')
  const builderAction = fixtureEntry('impureBuilderArg', 'readAction', 'action')
  const builderImpure = fixtureEntry('impureBuilderArg', 'deleteFolder', 'mutation')
  const teachingSibling = fixtureEntry('impureTeachingArg', 'list', 'query')
  const teachingPurge = fixtureEntry('impureTeachingArg', 'purge', 'mutation')
  const teachingAction = fixtureEntry('impureTeachingArg', 'readAction', 'action')
  const teachingImpure = fixtureEntry('impureTeachingArg', 'updateItem', 'mutation')
  const entries = new Map([
    builderSibling, builderPurge, builderAction, builderImpure,
    teachingSibling, teachingPurge, teachingAction, teachingImpure,
  ].map(entry => [entry.id, entry]))

  const pilotWrapper = 'convex/lib/pilotSpaceFunctions.ts'
  const teachingLib = 'convex/lib/learnV2TeachingReads.ts'
  const eagerLib = 'convex/lib/eagerSideEffect.ts'
  const eagerSource = (tag = 'v1') => [
    `export function initGlobal(name: string) { return name + '${tag}' }`,
    `export function buildArgs() { return { tag: '${tag}' } }`,
  ].join('\n')
  const base: Record<string, string> = {
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    [pilotWrapper]: [
      `import { mutation as mutationBuilder } from '../_generated/server'`,
      `export const pilotMutation = (d: any, _extra?: any) => mutationBuilder(d)`,
    ].join('\n'),
    [teachingLib]: `export const defineTeachingMutation = (d: any) => d\n`,
    [eagerLib]: eagerSource('v1'),
    'convex/impureBuilderArg.ts': [
      `import { action, internalMutation, query } from './_generated/server'`,
      `import { pilotMutation } from './lib/pilotSpaceFunctions'`,
      `import { initGlobal } from './lib/eagerSideEffect'`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
      `export const purge = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  for (const row of await ctx.db.query('learnResponseCommandReceipts').take(8)) await ctx.db.delete(row._id)`,
      `} })`,
      `export const readAction = action({ args: {}, handler: async () => 'ok' })`,
      `export const deleteFolder = pilotMutation({`,
      `  args: {},`,
      `  handler: async (ctx: any) => ctx.db.insert('rateLimitBuckets', {}),`,
      `}, initGlobal('loaded'))`,
    ].join('\n'),
    'convex/impureTeachingArg.ts': [
      `import { action, internalMutation, mutation, query } from './_generated/server'`,
      `import { defineTeachingMutation } from './lib/learnV2TeachingReads'`,
      `import { buildArgs } from './lib/eagerSideEffect'`,
      `const updateTeaching = defineTeachingMutation({`,
      `  args: buildArgs(),`,
      `  handler: async (ctx: any) => ctx.db.insert('rateLimitBuckets', {}),`,
      `})`,
      `export const updateItem = mutation(updateTeaching)`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
      `export const purge = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  for (const row of await ctx.db.query('learnResponseCommandReceipts').take(8)) await ctx.db.delete(row._id)`,
      `} })`,
      `export const readAction = action({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    writeFileSync(join(dir, eagerLib), eagerSource('v2'), 'utf8')
    const proved = provedStatus(pilotWrapper, ['pilotMutation'], { builders: { pilotMutation: 'mutation' } })
    const resolver = await dispositionResolver(dir, [eagerLib], entries, { proved, baseSource: file => base[file] })

    // Impure argument on a custom/proved builder registration propagates to sibling affected, mayWrite, and measurementOnly.
    expect(resolver.affected(builderSibling)).toContain(`${eagerLib}#initGlobal`)
    expect(resolver.mayWrite(builderAction)).toBe(true)
    expect(resolver.measurementOnly(builderPurge, measurementTables)).toMatch(/row insert|ordinary table rateLimitBuckets/u)

    // Impure argument on a pureCallees registration (defineTeachingMutation) propagates to sibling affected, mayWrite, and measurementOnly.
    expect(resolver.affected(teachingSibling)).toContain(`${eagerLib}#buildArgs`)
    expect(resolver.mayWrite(teachingAction)).toBe(true)
    expect(resolver.measurementOnly(teachingPurge, measurementTables)).toMatch(/row insert|ordinary table rateLimitBuckets/u)
  })
})

test('capture verifies already-present proved builder wrappers so Proof (c) writers stay provable and fails closed otherwise', async () => {
  const wrapInternal = (reads: number) => ({
    internalMutation: (definition: ProbeDefinition) => Reflect.apply(live.generated.internalMutation, undefined, [{
      ...definition,
      handler: async (ctx: QueryCtx & MutationCtx, args: unknown) => {
        for (let read = 0; read < reads; read += 1) {
          await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', 'capability-off')).first()
        }
        return definition.handler(ctx, args)
      },
    }]),
  })
  const cleanupRef = makeFunctionReference<'mutation'>('rateLimits:cleanupExpired')
  const mutationCases: ProvedCase[] = [
    {
      id: 'mut-read-write-schedule',
      export: 'internalMutation',
      args: { key: v.string() },
      setup: seedBucket,
      handler: async (ctx: MutationCtx, args: { key: string }) => {
        const row = await ctx.db.query('rateLimitBuckets').withIndex('by_key', q => q.eq('key', args.key)).first()
        if (row) await ctx.db.patch(row._id, { count: row.count + 1 })
        await ctx.scheduler.runAfter(0, cleanupRef, {})
        return row?.count ?? null
      },
    },
    { id: 'mut-handler-error', export: 'internalMutation', handler: async () => { throw new Error('probe refusal') } },
    { id: 'mut-validation', export: 'internalMutation', args: { key: v.string() }, setup: async () => ({ args: { key: 7 } }), handler: async () => null },
  ]
  const captureAndVerify = async (cases: ProvedCase[], baseWrapper: Record<string, unknown> | undefined) => {
    const [summary] = live.proved.summarizeProvedModules([{
      module: wrapperModule,
      builders: { internalMutation: 'internalMutation' },
      extraRead: wrapperRead,
      cases,
    }])
    const environment: ProofEnvironment = { backend: probe => live.head.backend(probe), load: async () => baseWrapper, fetchRegistry: live.head }
    const proofs: CapturedProof[] = []
    for (const item of summary!.cases) {
      const definition = cases.find(candidate => candidate.id === item.id)!
      const { initial, input } = await withCaseClock(async () => {
        const t = live.head.backend()
        const state = backendState(t)
        const input = definition.setup ? await definition.setup(t) : {}
        return { initial: await state.snapshot(), input }
      })
      const base = await live.proved.executeProvedCase({ environment, summary: summary!, item, definition, side: 'base', initial, input })
      proofs.push({ module: wrapperModule, case: item, initial, input, base })
    }
    return await live.proved.verifyBaseProvedBuilders({
      environment,
      summaries: [summary!],
      proofs,
      caseOf: (_mod, id) => cases.find(candidate => candidate.id === id)!,
    })
  }

  const purgeEntry = fixtureEntry('wrappedPurge', 'purgeReceipts', 'mutation')
  const entries = new Map([[purgeEntry.id, purgeEntry]])
  const item = {
    definition: { id: 'wrapped-purge', entry: purgeEntry.id, mode: 'success', inertWhileOff: { reason: 'fixture' } } as Case,
    initial: captured('cron-purges-response-rejections').initial,
  }
  const observed = { ...quiet, outcome: { kind: 'return', value: { deleted: 0 } } } as Observation

  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    [wrapperModule]: [
      `import { internalMutation as internalMutationBuilder } from '../_generated/server'`,
      `export const internalMutation = (definition: any) => internalMutationBuilder({ ...definition, handler: async (ctx: any, args: any) => {`,
      `  const marker = await ctx.db.query('rateLimitBuckets').first()`,
      `  if (marker && args.pilot) await ctx.db.insert('rateLimitBuckets', { key: 'pilot' })`,
      `  return definition.handler(ctx, args)`,
      `} })`,
    ].join('\n'),
    'convex/wrappedPurge.ts': [
      `import { internalMutation } from './lib/capabilityWrapper'`,
      `export const purgeReceipts = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  for (const row of await ctx.db.query('learnResponseCommandReceipts').take(8)) await ctx.db.delete(row._id)`,
      `  return { deleted: 0 }`,
      `} })`,
    ].join('\n'),
  }, async (dir) => {
    // Verified wrapper already present on base -> Proof (c) succeeds on capture.
    const verified = await captureAndVerify(mutationCases, wrapInternal(1))
    expect(verified.get(wrapperModule)?.proved.has('internalMutation')).toBe(true)
    const graphWithProof = await dispositionResolver(dir, [], entries, { proved: verified })
    expect(inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables,
      measurementOnly: () => graphWithProof.measurementOnly(purgeEntry, measurementTables) })).toEqual({ kind: 'measurement-only' })

    // Unproved / incomplete suite (missing required mutation floor) -> fails closed on capture.
    const incomplete = await captureAndVerify(mutationCases.slice(1), wrapInternal(1))
    expect(incomplete.get(wrapperModule)?.proved.has('internalMutation')).toBe(false)
    const graphUnproved = await dispositionResolver(dir, [], entries, { proved: incomplete })
    expect(() => inertProof({ item, args: {}, observed, validator: emptyArgs, tables: measurementTables,
      measurementOnly: () => graphUnproved.measurementOnly(purgeEntry, measurementTables) })).toThrow(/row insert|ordinary table rateLimitBuckets/u)

    // Wrapper failing equivalence on base (2 reads > 1 extraRead) -> verifyBaseProvedBuilders rejects capture.
    await expect(captureAndVerify(mutationCases, wrapInternal(2))).rejects.toThrow('differs from the pinned evidence')

    // PR-only wrapper absent on base -> verifyBaseProvedBuilders returns empty without throwing.
    const absentOnBase = await captureAndVerify(mutationCases, undefined)
    expect(absentOnBase.size).toBe(0)
  })
})

test('emittedModule treats 1-arg registrations with impure object-literal expressions as module state affecting siblings', async () => {
  const list = fixtureEntry('eagerReg', 'list', 'query')
  const save = fixtureEntry('eagerReg', 'save', 'mutation')
  const entries = new Map([list, save].map(entry => [entry.id, entry]))
  const baseWithEagerArg: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/eagerReg.ts': [
      `import { mutation, query } from './_generated/server'`,
      `function buildArgs() { return { tag: 'v1' } }`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
      `export const save = mutation({ args: buildArgs(), handler: async (ctx: any) => ctx.db.insert('rateLimitBuckets', {}) })`,
    ].join('\n'),
  }
  await withTempWorkspace(baseWithEagerArg, async (dir) => {
    // Editing the helper called eagerly inside save's 1-arg object literal must mark sibling list affected.
    writeFileSync(join(dir, 'convex/eagerReg.ts'), baseWithEagerArg['convex/eagerReg.ts']!.replace(`'v1'`, `'v2'`), 'utf8')
    const editedHelper = await dispositionResolver(dir, ['convex/eagerReg.ts'], entries, { baseSource: file => baseWithEagerArg[file] })
    expect(editedHelper.affected(list)).toContain('top-level statement reaches changed buildArgs')
    expect(editedHelper.affected(save)).toBeDefined()
  })

  const basePure: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/eagerReg.ts': [
      `import { mutation, query } from './_generated/server'`,
      `function buildArgs() { return { tag: 'v1' } }`,
      `function handlerHelper() { return 'v1' }`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
      `export const save = mutation({ args: {}, handler: async () => handlerHelper() })`,
    ].join('\n'),
  }
  await withTempWorkspace(basePure, async (dir) => {
    // Pure registration stays isolated when only save's handler helper changes.
    writeFileSync(join(dir, 'convex/eagerReg.ts'), basePure['convex/eagerReg.ts']!.replace(`function handlerHelper() { return 'v1' }`, `function handlerHelper() { return 'v2' }`), 'utf8')
    const pureEdited = await dispositionResolver(dir, ['convex/eagerReg.ts'], entries, { baseSource: file => basePure[file] })
    expect(pureEdited.affected(list)).toBeUndefined()
    expect(pureEdited.affected(save)).toContain('convex/eagerReg.ts#handlerHelper')

    // Adding an eager impure call inside save's object literal marks sibling list affected.
    writeFileSync(join(dir, 'convex/eagerReg.ts'), basePure['convex/eagerReg.ts']!.replace(`save = mutation({ args: {}`, `save = mutation({ args: buildArgs()`), 'utf8')
    const madeImpure = await dispositionResolver(dir, ['convex/eagerReg.ts'], entries, { baseSource: file => basePure[file] })
    expect(madeImpure.affected(list)).toContain('top-level statement changed')
  })
})

test('does not double-charge extraRead for entries already wrapped by the same proved builder on base', async () => {
  const alreadyWrapped = fixtureEntry('alreadyWrapped', 'list', 'query')
  const newlyWrapped = fixtureEntry('newlyWrapped', 'list', 'query')
  const mixedExisting = fixtureEntry('mixedWrap', 'existing', 'query')
  const mixedMigrated = fixtureEntry('mixedWrap', 'migrated', 'query')
  const entries = new Map([alreadyWrapped, newlyWrapped, mixedExisting, mixedMigrated].map(entry => [entry.id, entry]))
  const wrapperCode = [
    `import { query as queryBuilder } from '../_generated/server'`,
    `export const query = (d: any) => queryBuilder(d)`,
  ].join('\n')
  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    [wrapperModule]: wrapperCode,
    'convex/alreadyWrapped.ts': [
      `import { query } from './lib/capabilityWrapper'`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
    'convex/newlyWrapped.ts': [
      `import { query } from './_generated/server'`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
    'convex/mixedWrap.ts': [
      `import { query as baseQuery } from './_generated/server'`,
      `import { query as wrappedQuery } from './lib/capabilityWrapper'`,
      `export const existing = wrappedQuery({ args: {}, handler: async () => 'existing' })`,
      `export const migrated = baseQuery({ args: {}, handler: async () => 'migrated' })`,
    ].join('\n'),
  }
  await withTempWorkspace({
    ...base,
    'convex/newlyWrapped.ts': [
      `import { query } from './lib/capabilityWrapper'`,
      `export const list = query({ args: {}, handler: async () => 'ok' })`,
    ].join('\n'),
    'convex/mixedWrap.ts': [
      `import { query as wrappedQuery } from './lib/capabilityWrapper'`,
      `export const existing = wrappedQuery({ args: {}, handler: async () => 'existing' })`,
      `export const migrated = wrappedQuery({ args: {}, handler: async () => 'migrated' })`,
    ].join('\n'),
  }, async (dir) => {
    const proved = provedStatus(wrapperModule, ['query'], { builders: { query: 'query' }, extraRead: wrapperRead })
    const resolver = await dispositionResolver(dir, ['convex/newlyWrapped.ts', 'convex/mixedWrap.ts'], entries, {
      baseRegistrations: entries,
      proved,
      baseSource: file => base[file],
    })
    // Entries already wrapped on base get zero extra charge (exact parity required).
    expect(resolver.charges(alreadyWrapped)).toEqual([])
    expect(resolver.charges(mixedExisting)).toEqual([])
    // Newly wrapped entries still receive the wrapper's extraRead allowance.
    expect(resolver.charges(newlyWrapped)).toEqual([wrapperRead])
    expect(resolver.charges(mixedMigrated)).toEqual([wrapperRead])

    // Confirm compareObservation rejects a second extra read on the already-wrapped base entry.
    const wrapperReadTrace = { component: wrapperRead.component, source: wrapperRead.source, range: true, documents: 0, bytes: 0 }
    const baseObs: Observation = { ...quiet, reads: [wrapperReadTrace] }
    const def: Case = { id: 'already-wrapped-case', entry: alreadyWrapped.id, mode: 'success' }
    expect(() => compareObservation(def, baseObs, baseObs, resolver.charges(alreadyWrapped))).not.toThrow()
    expect(() => compareObservation(def, { ...quiet, reads: [wrapperReadTrace, wrapperReadTrace] }, baseObs, resolver.charges(alreadyWrapped)))
      .toThrow('differs from the pinned evidence')
  })
})

async function withTempGitGateRepo(
  efforts: readonly string[],
  run: (ctx: {
    dir: string
    devSha: string
    runCheck: (options?: { argv?: string[], env?: Record<string, string> }) => {
      tasks: Array<{ mode: string, effort: string, base: string, head?: boolean, changed?: string[] }>
      logs: string[]
    }
  }) => Promise<void> | void,
) {
  const dir = mkdtempSync(join(tmpdir(), 'budds-gate-sentinel-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  const write = (rel: string, content: string) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  const makeArtifact = (base: string, effort: string) => ({
    version: 1 as const,
    base,
    environment: `env-${effort}`,
    registrations: [],
    schema: { '': { tables: [] } },
    cases: [],
  })
  try {
    git('init', '-b', 'dev')
    git('config', 'user.email', 'parity@example.invalid')
    git('config', 'user.name', 'Parity Sentinel')
    write('tests/capability-off-parity/environment.ts', 'export const CLOCK = 1\n')
    for (const effort of efforts) {
      write(`tests/capability-off-parity/efforts/${effort}/cases.json`, '[]\n')
      write(`tests/capability-off-parity/efforts/${effort}/setup.ts`, 'export const setup = {}\n')
    }
    git('add', '.')
    git('commit', '-m', 'base init')
    const baseSeed = git('rev-parse', 'HEAD')
    for (const effort of efforts) {
      write(
        `tests/capability-off-parity/efforts/${effort}/golden.json`,
        canonicalJson(goldenFromCapture(makeArtifact(baseSeed, effort))),
      )
    }
    git('add', '.')
    git('commit', '--amend', '--no-edit')
    const devSha = git('rev-parse', 'HEAD')
    for (const effort of efforts) {
      write(
        `tests/capability-off-parity/efforts/${effort}/golden.json`,
        canonicalJson(goldenFromCapture(makeArtifact(devSha, effort))),
      )
    }
    git('add', '.')
    git('commit', '-m', 'pin golden to base')
    const pinnedDev = git('rev-parse', 'HEAD')
    const runCheck = (options: { argv?: string[], env?: Record<string, string> } = {}) => {
      const tasks: Array<{ mode: string, effort: string, base: string, head?: boolean, changed?: string[] }> = []
      const logs: string[] = []
      runGate({
        root: dir,
        argv: options.argv ?? ['check'],
        env: { PARITY_DEV_COMMIT: pinnedDev, ...options.env },
        log: (msg: string) => logs.push(msg),
        testTree: (_cwd: string, task: { mode: string, effort: string, base: string, head?: boolean, changed?: string[], output?: string }) => {
          tasks.push({ mode: task.mode, effort: task.effort, base: task.base, head: task.head, changed: task.changed })
          if (task.mode === 'capture' && task.output) {
            writeFileSync(task.output, canonicalJson(makeArtifact(task.base, task.effort)), 'utf8')
          }
        },
      })
      return { tasks, logs }
    }
    await run({ dir, devSha: pinnedDev, runCheck })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('retiring a fully deleted effort folder skips it cleanly while partial deletions and bootstrap deletion fail closed', async () => {
  // Unit coverage on selectEffortsForCheck.
  const retired = selectEffortsForCheck({
    changedFiles: [
      'tests/capability-off-parity/efforts/old-effort/cases.json',
      'tests/capability-off-parity/efforts/old-effort/golden.json',
      'tests/capability-off-parity/efforts/old-effort/setup.ts',
    ],
    committedEfforts: ['bootstrap'],
    existingEfforts: ['bootstrap'],
  })
  expect(retired.retired).toEqual(['old-effort'])
  expect(retired.active).toEqual([])
  expect(retired.efforts).toEqual([{ effort: 'bootstrap', replayHead: false }])

  const partial = selectEffortsForCheck({
    changedFiles: ['tests/capability-off-parity/efforts/old-effort/golden.json'],
    committedEfforts: ['bootstrap'],
    existingEfforts: ['bootstrap', 'old-effort'],
  })
  expect(partial.retired).toEqual([])
  expect(partial.active).toEqual(['old-effort'])

  const deletedBootstrap = selectEffortsForCheck({
    changedFiles: ['tests/capability-off-parity/efforts/bootstrap/golden.json'],
    committedEfforts: [],
    existingEfforts: [],
  })
  expect(deletedBootstrap.retired).toEqual([])
  expect(deletedBootstrap.active).toEqual(['bootstrap'])

  // End-to-end integration through gate.mjs runGate.
  await withTempGitGateRepo(['bootstrap', 'other-effort', 'retired-effort'], ({ dir, runCheck }) => {
    // Fully delete retired-effort -> skipped with clear log message, no ENOENT crash.
    rmSync(join(dir, 'tests/capability-off-parity/efforts/retired-effort'), { recursive: true, force: true })
    const cleanRetire = runCheck()
    expect(cleanRetire.logs).toContain('Skipping retired parity effort: retired-effort (folder deleted)')
    expect(cleanRetire.tasks.filter(t => t.mode === 'check').map(t => ({ effort: t.effort, head: t.head })))
      .toEqual([{ effort: 'bootstrap', head: false }])

    // Retiring an effort alone does not satisfy PARITY_REQUIRE_EFFORT=true.
    expect(() => runCheck({ env: { PARITY_REQUIRE_EFFORT: 'true' } })).toThrow('no parity effort folder')

    // Explicitly requesting a deleted effort fails closed.
    expect(() => runCheck({ argv: ['check', 'retired-effort'] })).toThrow()

    // Retiring an effort alongside a shared harness change skips the retired effort while replaying all remaining committed efforts.
    writeFileSync(join(dir, 'tests/capability-off-parity/environment.ts'), 'export const CLOCK = 2\n', 'utf8')
    const harnessPlusRetire = runCheck()
    expect(harnessPlusRetire.logs).toContain('Skipping retired parity effort: retired-effort (folder deleted)')
    expect(harnessPlusRetire.tasks.filter(t => t.mode === 'check').map(t => ({ effort: t.effort, head: t.head })))
      .toEqual([
        { effort: 'bootstrap', head: false },
        { effort: 'other-effort', head: false },
      ])
    execFileSync('git', ['checkout', '--', 'tests/capability-off-parity/environment.ts'], { cwd: dir })

    // Partially deleting another effort (removing golden.json while leaving cases.json) fails closed.
    rmSync(join(dir, 'tests/capability-off-parity/efforts/other-effort/golden.json'))
    expect(() => runCheck()).toThrow()
  })

  // Fully deleting bootstrap fails closed through gate.mjs.
  await withTempGitGateRepo(['bootstrap'], ({ dir, runCheck }) => {
    rmSync(join(dir, 'tests/capability-off-parity/efforts/bootstrap'), { recursive: true, force: true })
    expect(() => runCheck()).toThrow()
  })
})

test('gate.mjs selection wiring replays every committed effort when a shared harness file changes', async () => {
  await withTempGitGateRepo(['bootstrap', 'other-effort', 'third-effort'], ({ dir, runCheck }) => {
    // Harness change + active effort: checks active effort on head AND all other committed efforts on recorded base.
    writeFileSync(join(dir, 'tests/capability-off-parity/environment.ts'), 'export const CLOCK = 2\n', 'utf8')
    writeFileSync(join(dir, 'tests/capability-off-parity/efforts/other-effort/cases.json'), '[{ "id": "changed" }]\n', 'utf8')
    // Restore golden base to match merge base for the active effort replay check.
    const goldenPath = join(dir, 'tests/capability-off-parity/efforts/other-effort/golden.json')
    const devSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    const updated = JSON.parse(readFileSync(goldenPath, 'utf8')) as Golden
    writeFileSync(goldenPath, canonicalJson({ ...updated, base: devSha }), 'utf8')

    const harnessPlusEffort = runCheck()
    const checked = harnessPlusEffort.tasks
      .filter(t => t.mode === 'check')
      .map(t => ({ effort: t.effort, head: t.head, hasChanges: (t.changed?.length ?? 0) > 0 }))
    expect(checked).toEqual([
      { effort: 'other-effort', head: true, hasChanges: true },
      { effort: 'bootstrap', head: false, hasChanges: false },
      { effort: 'third-effort', head: false, hasChanges: false },
    ])

    // Harness-only change: checks every committed effort against its recorded base.
    execFileSync('git', ['checkout', '--', 'tests/capability-off-parity/efforts/other-effort'], { cwd: dir })
    const harnessOnly = runCheck()
    expect(harnessOnly.tasks.filter(t => t.mode === 'check').map(t => ({ effort: t.effort, head: t.head }))).toEqual([
      { effort: 'bootstrap', head: false },
      { effort: 'other-effort', head: false },
      { effort: 'third-effort', head: false },
    ])

    // Effort-only change (no harness change): checks only the active effort on head.
    execFileSync('git', ['checkout', '--', 'tests/capability-off-parity/environment.ts'], { cwd: dir })
    writeFileSync(join(dir, 'tests/capability-off-parity/efforts/other-effort/cases.json'), '[{ "id": "only" }]\n', 'utf8')
    writeFileSync(goldenPath, canonicalJson({ ...updated, base: devSha }), 'utf8')
    const effortOnly = runCheck()
    expect(effortOnly.tasks.filter(t => t.mode === 'check').map(t => ({ effort: t.effort, head: t.head }))).toEqual([
      { effort: 'other-effort', head: true },
    ])
  })
})

test('efforts are isolated and cannot import from other effort folders', async () => {
  // Real committed efforts directory passes isolation.
  expect(() => assertIsolatedEfforts(resolve(import.meta.dirname, 'efforts'))).not.toThrow()

  await withTempWorkspace({
    'efforts/alpha/helper.ts': 'export const value = 1\n',
    'efforts/alpha/setup.ts': `import { value } from './helper'\nimport { CLOCK } from '../../environment'\nexport const setup = { value, CLOCK }\n`,
    'efforts/beta/setup.ts': 'export const beta = 2\n',
  }, async (dir) => {
    const effortsDir = join(dir, 'efforts')
    expect(() => assertIsolatedEfforts(effortsDir)).not.toThrow()

    const badSamples: Array<[string, RegExp]> = [
      [`import { beta } from '../beta/setup'\nexport const x = beta\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export { beta } from '../beta/setup'\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export * from '../beta/setup'\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`import type { Foo } from '../beta/setup'\nexport type Bar = Foo\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export const load = () => import('../beta/setup')\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export const load = (p: string) => import(p)\n`, /Dynamic import in effort alpha\/setup\.ts is forbidden/u],
      [`import { beta } from '~~/tests/capability-off-parity/efforts/beta/setup'\nexport const x = beta\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`import { beta } from '~~/tests/capability-off-parity/efforts/alpha/../beta/setup'\nexport const x = beta\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export const load = () => import(${JSON.stringify(pathToFileURL(join(effortsDir, 'beta/setup.ts')).href)})\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export const resolved = require.resolve('../beta/setup')\n`, /Cross-effort import from alpha\/setup\.ts to effort beta/u],
      [`export const mods = import.meta.glob('../**/*.ts')\n`, /import\.meta\.glob in effort alpha\/setup\.ts is forbidden/u],
    ]
    for (const [source, pattern] of badSamples) {
      writeFileSync(join(effortsDir, 'alpha/setup.ts'), source, 'utf8')
      expect(() => assertIsolatedEfforts(effortsDir), source).toThrow(pattern)
    }
    writeFileSync(join(effortsDir, 'alpha/setup.ts'), 'export const ok = 1\n', 'utf8')
    symlinkSync(join(effortsDir, 'beta/setup.ts'), join(effortsDir, 'alpha/linked.ts'))
    expect(() => assertIsolatedEfforts(effortsDir)).toThrow(/Symlink in effort alpha\/linked\.ts escapes effort folder/u)
  })
})

test('memoizes baseSource per file across repeated fileChange, reachedBuilderOnBase, and charges lookups', async () => {
  const list = fixtureEntry('memoWrapped', 'list', 'query')
  const count = fixtureEntry('memoWrapped', 'count', 'query')
  const edited = fixtureEntry('memoEdited', 'run', 'query')
  const added = fixtureEntry('memoNew', 'run', 'query')
  const entries = new Map([list, count, edited, added].map(entry => [entry.id, entry]))
  const baseRegs = new Map([list, count, edited].map(entry => [entry.id, entry]))
  const wrapperCode = [
    `import { query as queryBuilder } from '../_generated/server'`,
    `export const query = (d: any) => queryBuilder(d)`,
  ].join('\n')
  const baseFiles: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    [wrapperModule]: wrapperCode,
    'convex/memoWrapped.ts': [
      `import { query } from './lib/capabilityWrapper'`,
      `export const list = query({ args: {}, handler: async () => 'a' })`,
      `export const count = query({ args: {}, handler: async () => 1 })`,
    ].join('\n'),
    'convex/memoEdited.ts': [
      `import { query } from './lib/capabilityWrapper'`,
      `export const run = query({ args: {}, handler: async () => 1 })`,
    ].join('\n'),
  }
  await withTempWorkspace({
    ...baseFiles,
    'convex/memoEdited.ts': [
      `import { query } from './lib/capabilityWrapper'`,
      `export const run = query({ args: {}, handler: async () => 2 })`,
    ].join('\n'),
    'convex/memoNew.ts': [
      `import { query } from './lib/capabilityWrapper'`,
      `export const run = query({ args: {}, handler: async () => 'new' })`,
    ].join('\n'),
  }, async (dir) => {
    const calls = new Map<string, number>()
    const countingBaseSource = (file: string) => {
      calls.set(file, (calls.get(file) ?? 0) + 1)
      return baseFiles[file]
    }
    const proved = provedStatus(wrapperModule, ['query'], { builders: { query: 'query' }, extraRead: wrapperRead })
    const resolver = await dispositionResolver(dir, ['convex/memoEdited.ts', 'convex/memoNew.ts'], entries, {
      baseRegistrations: baseRegs,
      proved,
      baseSource: countingBaseSource,
    })
    for (let i = 0; i < 4; i += 1) {
      expect(resolver.charges(list)).toEqual([])
      expect(resolver.charges(count)).toEqual([])
      expect(resolver.charges(edited)).toEqual([])
      expect(resolver.charges(added)).toEqual([wrapperRead])
      expect(resolver.affected(edited)).toContain('convex/memoEdited.ts#run')
      expect(resolver.affected(added)).toContain('convex/memoNew.ts')
    }
    expect(calls.get(wrapperModule)).toBe(1)
    expect(calls.get('convex/memoWrapped.ts')).toBe(1)
    expect(calls.get('convex/memoEdited.ts')).toBe(1)
    expect(calls.get('convex/memoNew.ts')).toBe(1)
    for (const [file, countCalls] of calls) {
      expect(countCalls, file).toBeLessThanOrEqual(1)
    }
  })
})

test('per-function diffing propagates imported cross-module mutable bindings to sibling functions while keeping functions and primitives isolated', async () => {
  const writer = fixtureEntry('storeUsers', 'writer', 'mutation')
  const reader = fixtureEntry('storeUsers', 'reader', 'query')
  const counterWriter = fixtureEntry('storeUsers', 'counterWriter', 'mutation')
  const counterReader = fixtureEntry('storeUsers', 'counterReader', 'query')
  const pureOne = fixtureEntry('storeUsers', 'pureOne', 'query')
  const pureTwo = fixtureEntry('storeUsers', 'pureTwo', 'query')
  const unrelated = fixtureEntry('storeUsers', 'unrelated', 'query')
  const entries = new Map([writer, reader, counterWriter, counterReader, pureOne, pureTwo, unrelated].map(e => [e.id, e]))

  const usersSource = (patch: { writer?: string, counterWriter?: string, pureOne?: string, omitWriter?: boolean } = {}) => [
    `import { mutation, query } from './_generated/server'`,
    `import { IMMUTABLE_LIMIT, pureHelper, sharedCache, sharedCounter } from './lib/sharedStore'`,
    patch.omitWriter ? '' : `export const writer = mutation({ args: {}, handler: async () => { ${patch.writer ?? `sharedCache.set('k', 1)`}; return 1 } })`,
    `export const reader = query({ args: {}, handler: async () => sharedCache.get('k') ?? 0 })`,
    `export const counterWriter = mutation({ args: {}, handler: async () => { return ${patch.counterWriter ?? `sharedCounter + 1`} } })`,
    `export const counterReader = query({ args: {}, handler: async () => sharedCounter })`,
    `export const pureOne = query({ args: {}, handler: async () => ${patch.pureOne ?? `pureHelper(IMMUTABLE_LIMIT)`} })`,
    `export const pureTwo = query({ args: {}, handler: async () => pureHelper(IMMUTABLE_LIMIT) })`,
    `export const unrelated = query({ args: {}, handler: async () => 42 })`,
  ].join('\n')

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sharedStore.ts': [
      `export const sharedCache = new Map<string, number>()`,
      `export let sharedCounter = 0`,
      `export const IMMUTABLE_LIMIT = 10`,
      `export function pureHelper(n: number) { return n + 1 }`,
    ].join('\n'),
    'convex/storeUsers.ts': usersSource(),
  }

  await withTempWorkspace(base, async (dir) => {
    // 1. Editing writer mutating imported sharedCache marks unchanged sibling reader affected.
    writeFileSync(join(dir, 'convex/storeUsers.ts'), usersSource({ writer: `sharedCache.set('k', 2)` }), 'utf8')
    const cacheEdited = await dispositionResolver(dir, ['convex/storeUsers.ts'], entries, { baseSource: file => base[file] })
    expect(cacheEdited.affected(writer)).toContain('convex/storeUsers.ts#writer')
    expect(cacheEdited.affected(reader)).toContain('shares mutable sharedCache')
    expect(cacheEdited.affected(counterReader)).toBeUndefined()
    expect(cacheEdited.affected(pureOne)).toBeUndefined()
    expect(cacheEdited.affected(unrelated)).toBeUndefined()

    // 2. Deleting writer (which referenced imported sharedCache on base) still marks sibling reader affected.
    writeFileSync(join(dir, 'convex/storeUsers.ts'), usersSource({ omitWriter: true }), 'utf8')
    const cacheWriterDeleted = await dispositionResolver(dir, ['convex/storeUsers.ts'], entries, { baseSource: file => base[file] })
    expect(cacheWriterDeleted.affected(reader)).toContain('shares mutable sharedCache')
    expect(cacheWriterDeleted.affected(unrelated)).toBeUndefined()

    // 3. Editing counterWriter referencing imported `let sharedCounter` marks counterReader affected.
    writeFileSync(join(dir, 'convex/storeUsers.ts'), usersSource({ counterWriter: `sharedCounter + 2` }), 'utf8')
    const counterEdited = await dispositionResolver(dir, ['convex/storeUsers.ts'], entries, { baseSource: file => base[file] })
    expect(counterEdited.affected(counterReader)).toContain('shares mutable sharedCounter')
    expect(counterEdited.affected(reader)).toBeUndefined()
    expect(counterEdited.affected(unrelated)).toBeUndefined()

    // 4. Editing pureOne sharing imported function + primitive constant does NOT mark sibling pureTwo affected.
    writeFileSync(join(dir, 'convex/storeUsers.ts'), usersSource({ pureOne: `pureHelper(IMMUTABLE_LIMIT) + 1` }), 'utf8')
    const pureEdited = await dispositionResolver(dir, ['convex/storeUsers.ts'], entries, { baseSource: file => base[file] })
    expect(pureEdited.affected(pureOne)).toContain('convex/storeUsers.ts#pureOne')
    expect(pureEdited.affected(pureTwo)).toBeUndefined()
    expect(pureEdited.affected(reader)).toBeUndefined()
  })

  // 5. Aliased imports and namespace + named imports of the same mutable export still couple siblings.
  const aliasSource = (writerBody: string) => [
    `import { mutation, query } from './_generated/server'`,
    `import * as store from './lib/sharedStore'`,
    `import { sharedCache as cacheA, sharedCache as cacheB } from './lib/sharedStore'`,
    `export const writer = mutation({ args: {}, handler: async () => { ${writerBody}; return 1 } })`,
    `export const reader = query({ args: {}, handler: async () => cacheB.get('k') ?? 0 })`,
    `export const counterReader = query({ args: {}, handler: async () => store.sharedCounter })`,
    `export const unrelated = query({ args: {}, handler: async () => 42 })`,
  ].join('\n')
  const aliasBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sharedStore.ts': base['convex/lib/sharedStore.ts']!,
    'convex/storeUsers.ts': aliasSource(`cacheA.set('k', 1)`),
  }
  const aliasEntries = new Map([writer, reader, counterReader, unrelated].map(e => [e.id, e]))
  await withTempWorkspace(aliasBase, async (dir) => {
    writeFileSync(join(dir, 'convex/storeUsers.ts'), aliasSource(`cacheA.set('k', 2)`), 'utf8')
    const aliasEdited = await dispositionResolver(dir, ['convex/storeUsers.ts'], aliasEntries, { baseSource: file => aliasBase[file] })
    expect(aliasEdited.affected(reader)).toContain('shares mutable cacheB')
    expect(aliasEdited.affected(counterReader)).toContain('shares mutable store')
    expect(aliasEdited.affected(unrelated)).toBeUndefined()
  })
})

test('mutable import aliasing preserves base bindings on rebind, follows re-exported namespaces, and canonicalizes local multi-exports', async () => {
  const writer = fixtureEntry('aliasCases', 'writer', 'mutation')
  const reader = fixtureEntry('aliasCases', 'reader', 'query')
  const otherReader = fixtureEntry('aliasCases', 'otherReader', 'query')
  const unrelated = fixtureEntry('aliasCases', 'unrelated', 'query')
  const entries = new Map([writer, reader, otherReader, unrelated].map(e => [e.id, e]))

  // 1. Rebinding a local alias on head (to an immutable export, another mutable export, or a builder)
  //    must not hide its base binding when propagating shared mutable state to an unchanged sibling alias.
  const storeSource = [
    `export const sharedCache = new Map<string, number>()`,
    `export const otherCache = new Map<string, number>()`,
    `export const IMMUTABLE_LIMIT = 10`,
  ].join('\n')
  const rebindBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sharedStore.ts': storeSource,
    'convex/aliasCases.ts': [
      `import { mutation, query } from './_generated/server'`,
      `import { sharedCache as cacheA, sharedCache as cacheB, otherCache as otherB } from './lib/sharedStore'`,
      `export const writer = mutation({ args: {}, handler: async () => { cacheA.set('k', 1); return 1 } })`,
      `export const reader = query({ args: {}, handler: async () => cacheB.get('k') ?? 0 })`,
      `export const otherReader = query({ args: {}, handler: async () => otherB.get('k') ?? 0 })`,
      `export const unrelated = query({ args: {}, handler: async () => 42 })`,
    ].join('\n'),
  }
  await withTempWorkspace(rebindBase, async (dir) => {
    // 1a. Rebound to immutable constant on head.
    writeFileSync(join(dir, 'convex/aliasCases.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `import { IMMUTABLE_LIMIT as cacheA, sharedCache as cacheB, otherCache as otherB } from './lib/sharedStore'`,
      `export const writer = mutation({ args: {}, handler: async () => cacheA })`,
      `export const reader = query({ args: {}, handler: async () => cacheB.get('k') ?? 0 })`,
      `export const otherReader = query({ args: {}, handler: async () => otherB.get('k') ?? 0 })`,
      `export const unrelated = query({ args: {}, handler: async () => 42 })`,
    ].join('\n'), 'utf8')
    const reboundImmutable = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => rebindBase[file] })
    expect(reboundImmutable.affected(reader)).toContain('shares mutable cacheB')
    expect(reboundImmutable.affected(otherReader)).toBeUndefined()
    expect(reboundImmutable.affected(unrelated)).toBeUndefined()

    // 1b. Rebound to another mutable export on head while writer touches both base (sharedCache) and head (otherCache).
    writeFileSync(join(dir, 'convex/aliasCases.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `import { otherCache as cacheA, sharedCache as cacheB, otherCache as otherB } from './lib/sharedStore'`,
      `export const writer = mutation({ args: {}, handler: async () => { cacheA.set('k', 1); return 1 } })`,
      `export const reader = query({ args: {}, handler: async () => cacheB.get('k') ?? 0 })`,
      `export const otherReader = query({ args: {}, handler: async () => otherB.get('k') ?? 0 })`,
      `export const unrelated = query({ args: {}, handler: async () => 42 })`,
    ].join('\n'), 'utf8')
    const reboundMutable = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => rebindBase[file] })
    expect(reboundMutable.affected(reader)).toContain('shares mutable cacheB')
    expect(reboundMutable.affected(otherReader)).toContain('shares mutable otherB')
    expect(reboundMutable.affected(unrelated)).toBeUndefined()

    // 1c. Rebound to a Convex builder on head.
    writeFileSync(join(dir, 'convex/aliasCases.ts'), [
      `import { mutation, query, query as cacheA } from './_generated/server'`,
      `import { sharedCache as cacheB, otherCache as otherB } from './lib/sharedStore'`,
      `export const writer = cacheA({ args: {}, handler: async () => 1 })`,
      `export const reader = query({ args: {}, handler: async () => cacheB.get('k') ?? 0 })`,
      `export const otherReader = query({ args: {}, handler: async () => otherB.get('k') ?? 0 })`,
      `export const unrelated = query({ args: {}, handler: async () => 42 })`,
    ].join('\n'), 'utf8')
    const reboundBuilder = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => rebindBase[file] })
    expect(reboundBuilder.affected(reader)).toContain('shares mutable cacheB')
    expect(reboundBuilder.affected(otherReader)).toBeUndefined()
    expect(reboundBuilder.affected(unrelated)).toBeUndefined()
  })

  // 2. Re-exported namespace (`export * as storeNs from './sharedStore'`) matches imports from sharedStore
  //    via originFile without coupling unrelated exports defined in the re-export module.
  const nsSource = (writerBody: string, readerBody = `sharedCache.get('k') ?? 0`) => [
    `import { mutation, query } from './_generated/server'`,
    `import { reexportOnlyCache, storeNs } from './lib/reexport'`,
    `import { sharedCache } from './lib/sharedStore'`,
    `export const writer = mutation({ args: {}, handler: async () => { ${writerBody}; return 1 } })`,
    `export const reader = query({ args: {}, handler: async () => ${readerBody} })`,
    `export const otherReader = query({ args: {}, handler: async () => reexportOnlyCache.get('k') ?? 0 })`,
    `export const unrelated = query({ args: {}, handler: async () => 42 })`,
  ].join('\n')
  const nsBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sharedStore.ts': storeSource,
    'convex/lib/reexport.ts': [
      `export * as storeNs from './sharedStore'`,
      `export const reexportOnlyCache = new Map<string, number>()`,
    ].join('\n'),
    'convex/aliasCases.ts': nsSource(`storeNs.sharedCache.set('k', 1)`),
  }
  await withTempWorkspace(nsBase, async (dir) => {
    writeFileSync(join(dir, 'convex/aliasCases.ts'), nsSource(`storeNs.sharedCache.set('k', 2)`), 'utf8')
    const nsToNamed = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => nsBase[file] })
    expect(nsToNamed.affected(reader)).toContain('shares mutable sharedCache')
    expect(nsToNamed.affected(otherReader)).toBeUndefined()
    expect(nsToNamed.affected(unrelated)).toBeUndefined()

    writeFileSync(join(dir, 'convex/aliasCases.ts'), nsSource(`storeNs.sharedCache.set('k', 1)`, `(sharedCache.get('k') ?? 0) + 1`), 'utf8')
    const namedToNs = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => nsBase[file] })
    expect(namedToNs.affected(writer)).toContain('shares mutable storeNs')
    expect(namedToNs.affected(otherReader)).toBeUndefined()
    expect(namedToNs.affected(unrelated)).toBeUndefined()
  })

  // 3. Multiple exports of the same local declaration (`export default` + named, and `export { local as a, local as b }`)
  //    canonicalize to the same origin.
  const multiSource = (patch: { writer?: string, otherReader?: string } = {}) => [
    `import { mutation, query } from './_generated/server'`,
    `import defaultCache, { aliasOne, aliasTwo, sharedCache } from './lib/multiExport'`,
    `export const writer = mutation({ args: {}, handler: async () => { ${patch.writer ?? `defaultCache.set('k', 1)`}; return 1 } })`,
    `export const reader = query({ args: {}, handler: async () => sharedCache.get('k') ?? 0 })`,
    `export const otherReader = query({ args: {}, handler: async () => { ${patch.otherReader ?? `aliasOne.set('k', 1)`}; return 1 } })`,
    `export const unrelated = query({ args: {}, handler: async () => aliasTwo.get('k') ?? 0 })`,
  ].join('\n')
  const multiBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/multiExport.ts': [
      `export const sharedCache = new Map<string, number>()`,
      `export default sharedCache`,
      `const internalCache = new Map<string, number>()`,
      `export { internalCache as aliasOne, internalCache as aliasTwo }`,
    ].join('\n'),
    'convex/aliasCases.ts': multiSource(),
  }
  await withTempWorkspace(multiBase, async (dir) => {
    // 3a. Editing writer touching defaultCache marks reader touching named sharedCache, leaving aliasOne/aliasTwo untouched.
    writeFileSync(join(dir, 'convex/aliasCases.ts'), multiSource({ writer: `defaultCache.set('k', 2)` }), 'utf8')
    const defaultToNamed = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => multiBase[file] })
    expect(defaultToNamed.affected(reader)).toContain('shares mutable sharedCache')
    expect(defaultToNamed.affected(otherReader)).toBeUndefined()
    expect(defaultToNamed.affected(unrelated)).toBeUndefined()

    // 3b. Editing otherReader touching aliasOne marks unrelated touching aliasTwo, leaving sharedCache untouched.
    writeFileSync(join(dir, 'convex/aliasCases.ts'), multiSource({ otherReader: `aliasOne.set('k', 2)` }), 'utf8')
    const renamedLocal = await dispositionResolver(dir, ['convex/aliasCases.ts'], entries, { baseSource: file => multiBase[file] })
    expect(renamedLocal.affected(unrelated)).toContain('shares mutable aliasTwo')
    expect(renamedLocal.affected(writer)).toBeUndefined()
    expect(renamedLocal.affected(reader)).toBeUndefined()
  })
})

test('side-effect-free new or removed imports stay scoped to importers while side-effecting imports fail closed', async () => {
  const keep = fixtureEntry('importScope', 'keep', 'query')
  const edited = fixtureEntry('importScope', 'edited', 'query')
  const entries = new Map([keep, edited].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'node_modules/convex/values.js': `export const v = { object: x => x, string: () => ({}), optional: x => x }\n`,
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/pureHelper.ts': [
      `import { v } from 'convex/values'`,
      `export const TAG = 'v1'`,
      `export const schemaValidator = v.object({ id: v.string() })`,
      `export class HelperError extends Error {}`,
      `export function format(x: string) { return x + TAG }`,
    ].join('\n'),
    'convex/lib/impure.ts': [
      `const boot = () => 1`,
      `boot()`,
      `export function read() { return 1 }`,
    ].join('\n'),
    'convex/lib/transitiveImpure.ts': [
      `import { read } from './impure'`,
      `export function wrapped() { return read() }`,
    ].join('\n'),
    'convex/lib/staticBlock.ts': [
      `const init = () => 1`,
      `export class Booted { static { init() } }`,
    ].join('\n'),
    'convex/lib/defaultCall.ts': [
      `let booted = 0`,
      `const init = () => { booted += 1; return { ok: booted > 0 } }`,
      `export default init()`,
    ].join('\n'),
    'convex/importScope.ts': [
      `import { query } from './_generated/server'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => 'v1' })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    // 1. Adding pure locked import (`convex/values`) + pure local helper import affects only `edited`.
    writeFileSync(join(dir, 'convex/importScope.ts'), [
      `import { v } from 'convex/values'`,
      `import { query } from './_generated/server'`,
      `import { format, TAG } from './lib/pureHelper'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: { x: v.string() }, handler: async (_ctx, args) => format(args.x) + TAG })`,
    ].join('\n'), 'utf8')
    const addedPure = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => base[file] })
    expect(addedPure.affected(keep)).toBeUndefined()
    expect(addedPure.affected(edited)).toBeDefined()

    // 2. Removing a pure local helper import affects only the exporter that used it.
    const baseWithImport: Record<string, string> = {
      ...base,
      'convex/importScope.ts': [
        `import { query } from './_generated/server'`,
        `import { format } from './lib/pureHelper'`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const edited = query({ args: {}, handler: async () => format('a') })`,
      ].join('\n'),
    }
    writeFileSync(join(dir, 'convex/importScope.ts'), base['convex/importScope.ts']!, 'utf8')
    const removedPure = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => baseWithImport[file] })
    expect(removedPure.affected(keep)).toBeUndefined()
    expect(removedPure.affected(edited)).toBeDefined()

    // 3. Adding an import of a module with a top-level call fails closed on the whole file.
    writeFileSync(join(dir, 'convex/importScope.ts'), [
      `import { query } from './_generated/server'`,
      `import { read } from './lib/impure'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => read() })`,
    ].join('\n'), 'utf8')
    const addedImpure = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => base[file] })
    expect(addedImpure.affected(keep)).toContain('module evaluation order changed')

    // 4. Adding a bare side-effect import fails closed even if target module is pure.
    writeFileSync(join(dir, 'convex/importScope.ts'), [
      `import { query } from './_generated/server'`,
      `import './lib/pureHelper'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => 'v2' })`,
    ].join('\n'), 'utf8')
    const bareImport = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => base[file] })
    expect(bareImport.affected(keep)).toContain('module evaluation order changed')

    // 5. Adding a transitively side-effecting import fails closed on the whole file.
    writeFileSync(join(dir, 'convex/importScope.ts'), [
      `import { query } from './_generated/server'`,
      `import { wrapped } from './lib/transitiveImpure'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => wrapped() })`,
    ].join('\n'), 'utf8')
    const transitiveImpure = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => base[file] })
    expect(transitiveImpure.affected(keep)).toContain('module evaluation order changed')

    // 6. Adding an import with a class static initialization block fails closed.
    writeFileSync(join(dir, 'convex/importScope.ts'), [
      `import { query } from './_generated/server'`,
      `import { Booted } from './lib/staticBlock'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => new Booted() })`,
    ].join('\n'), 'utf8')
    const staticBlock = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => base[file] })
    expect(staticBlock.affected(keep)).toContain('module evaluation order changed')

    // 7. Adding an import with an impure `export default init()` fails closed.
    writeFileSync(join(dir, 'convex/importScope.ts'), [
      `import { query } from './_generated/server'`,
      `import val from './lib/defaultCall'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => val.ok })`,
    ].join('\n'), 'utf8')
    const defaultCall = await dispositionResolver(dir, ['convex/importScope.ts'], entries, { baseSource: file => base[file] })
    expect(defaultCall.affected(keep)).toContain('module evaluation order changed')
  })
})

test('pure immutable top-level const and class declarations scope per-binding while mutable state and side effects stay file-wide', async () => {
  const keep = fixtureEntry('constScope', 'keep', 'query')
  const reader = fixtureEntry('constScope', 'reader', 'query')
  const writer = fixtureEntry('constScope', 'writer', 'mutation')
  const entries = new Map([keep, reader, writer].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'node_modules/convex/values.js': `export const v = { object: x => x, string: () => ({}), optional: x => x }\n`,
    'convex/_generated/server.js': generatedFixture,
    'convex/constScope.ts': [
      `import * as vals from 'convex/values'`,
      `import { v } from 'convex/values'`,
      `import { mutation, query } from './_generated/server'`,
      `const LIMIT = 5`,
      `const PATTERN = /^[a-z]+$/`,
      `const CONFIG = { label: 'v1' } as const`,
      `const ARGS = vals.v.object({ key: vals.v.string() })`,
      `class DomainError extends Error { code = 'v1' }`,
      `export const keep = query({ args: { note: v.optional(v.string()) }, handler: async () => 'keep' })`,
      `export const reader = query({ args: ARGS, handler: async () => ({ limit: LIMIT, ok: PATTERN.test('a'), label: CONFIG.label }) })`,
      `export const writer = mutation({ args: {}, handler: async () => { throw new DomainError('fail') } })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    // 1. Editing pure primitive const, regex, non-mutated const object, validator, and pure class stays per-binding;
    //    namespace import of locked `convex/values` and `convex/_generated/server` do not pollute `keep`.
    writeFileSync(join(dir, 'convex/constScope.ts'), [
      `import * as vals from 'convex/values'`,
      `import { v } from 'convex/values'`,
      `import { mutation, query } from './_generated/server'`,
      `const LIMIT = 10`,
      `const PATTERN = /^[a-z0-9]+$/`,
      `const CONFIG = { label: 'v2' } as const`,
      `const ARGS = vals.v.object({ key: vals.v.string(), extra: vals.v.optional(vals.v.string()) })`,
      `class DomainError extends Error { code = 'v2' }`,
      `export const keep = query({ args: { note: v.optional(v.string()) }, handler: async () => 'keep' })`,
      `export const reader = query({ args: ARGS, handler: async () => ({ limit: LIMIT, ok: PATTERN.test('a'), label: CONFIG.label }) })`,
      `export const writer = mutation({ args: {}, handler: async () => { throw new DomainError('fail') } })`,
    ].join('\n'), 'utf8')
    const pureEdited = await dispositionResolver(dir, ['convex/constScope.ts'], entries, { baseSource: file => base[file] })
    expect(pureEdited.affected(keep)).toBeUndefined()
    expect(pureEdited.affected(reader)).toContain('convex/constScope.ts#')
    expect(pureEdited.affected(writer)).toContain('convex/constScope.ts#DomainError')

    // 2. Adding a mutable `let`, unknown container constructor, stateful `/g` regex, or static block falls back to whole-file state.
    for (const extraDecl of [
      `let counter = 0`,
      `class CustomBox {}; const cache = new CustomBox()`,
      `const GLOBAL_RX = /foo/g`,
      `class Stateful { static { Math.random() } }`,
    ]) {
      writeFileSync(join(dir, 'convex/constScope.ts'), `${base['convex/constScope.ts']!}\n${extraDecl}\n`, 'utf8')
      const res = await dispositionResolver(dir, ['convex/constScope.ts'], entries, { baseSource: file => base[file] })
      expect(res.affected(keep), `expected whole-file impact for: ${extraDecl}`).toContain('top-level statement changed')
    }

    // 3. Mutating a shared plain const object propagates to siblings reading it.
    const mutableObjBase: Record<string, string> = {
      'convex/_generated/server.js': generatedFixture,
      'convex/constScope.ts': [
        `import { mutation, query } from './_generated/server'`,
        `const STATE = { count: 0 }`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => STATE.count })`,
        `export const writer = mutation({ args: {}, handler: async () => { STATE.count = 1; return STATE.count } })`,
      ].join('\n'),
    }
    writeFileSync(join(dir, 'convex/constScope.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `const STATE = { count: 0 }`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => STATE.count })`,
      `export const writer = mutation({ args: {}, handler: async () => { STATE.count = 2; return STATE.count } })`,
    ].join('\n'), 'utf8')
    const sharedMutated = await dispositionResolver(dir, ['convex/constScope.ts'], entries, { baseSource: file => mutableObjBase[file] })
    expect(sharedMutated.affected(reader)).toContain('shares mutable STATE')
    expect(sharedMutated.affected(keep)).toBeUndefined()

    // 4. Two unrelated local barrels that both re-export from `npm:locked` must not couple via `namespaceFiles`.
    const barrelBase: Record<string, string> = {
      'node_modules/convex/values.js': `export const v = { object: x => x, string: () => ({}), optional: x => x }\n`,
      'convex/_generated/server.js': generatedFixture,
      'convex/lib/barrelA.ts': `export * from 'convex/values'\nexport const cacheA = new Map<string, number>()\n`,
      'convex/lib/barrelB.ts': `export * from 'convex/values'\nexport const cacheB = new Map<string, number>()\n`,
      'convex/constScope.ts': [
        `import { mutation, query } from './_generated/server'`,
        `import * as nsA from './lib/barrelA'`,
        `import * as nsB from './lib/barrelB'`,
        `export const keep = query({ args: {}, handler: async () => nsB.cacheB.get('k') ?? 0 })`,
        `export const reader = query({ args: {}, handler: async () => nsA.cacheA.get('k') ?? 0 })`,
        `export const writer = mutation({ args: {}, handler: async () => { nsA.cacheA.set('k', 1); return 1 } })`,
      ].join('\n'),
    }
    await withTempWorkspace(barrelBase, async (bDir) => {
      writeFileSync(join(bDir, 'convex/constScope.ts'), [
        `import { mutation, query } from './_generated/server'`,
        `import * as nsA from './lib/barrelA'`,
        `import * as nsB from './lib/barrelB'`,
        `export const keep = query({ args: {}, handler: async () => nsB.cacheB.get('k') ?? 0 })`,
        `export const reader = query({ args: {}, handler: async () => nsA.cacheA.get('k') ?? 0 })`,
        `export const writer = mutation({ args: {}, handler: async () => { nsA.cacheA.set('k', 2); return 2 } })`,
      ].join('\n'), 'utf8')
      const barrelRes = await dispositionResolver(bDir, ['convex/constScope.ts'], entries, { baseSource: file => barrelBase[file] })
      expect(barrelRes.affected(reader)).toContain('shares mutable nsA')
      expect(barrelRes.affected(keep)).toBeUndefined()
    })
  })
})

test('purely additive .index() additions are exempted in schema.ts while non-DB indexes, index edits, removals, and non-optional fields fail closed', () => {
  const baseSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number() })
        .index('by_userId', ['userId']),
    })),
  }

  // Pure `.index(...)` addition alone and with `v.optional(...)`
  const addedIndexSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number(), tag: v.optional(v.string()) })
        .index('by_userId', ['userId'])
        .index('by_userId_and_updatedAt', ['userId', 'updatedAt']),
    })),
  }
  const added = describeSchemaChanges(baseSchema, addedIndexSchema)
  expect(added.additive).toBe(true)
  expect([...added.tables]).toEqual([])
  expect([...(added.modifiedTables ?? [])]).toEqual([])
  expect([...added.indexes]).toEqual([])
  expect(added.optionalFields?.get('folders')).toEqual(['tag'])
  expect(added.addedIndexes?.get('folders')).toEqual(['by_userId_and_updatedAt'])

  // Search index fails closed (marks table and index modified, not in addedIndexes)
  const searchSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number() })
        .index('by_userId', ['userId'])
        .searchIndex('search_name', { searchField: 'name' }),
    })),
  }
  const search = describeSchemaChanges(baseSchema, searchSchema)
  expect(search.additive).toBe(true)
  expect([...search.tables]).toEqual(['folders'])
  expect([...search.indexes]).toEqual(['search_name'])
  expect(search.addedIndexes?.get('folders')).toBeUndefined()

  // Vector index fails closed
  const vectorSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number(), embedding: v.optional(v.array(v.float64())) })
        .index('by_userId', ['userId'])
        .vectorIndex('vec_embedding', { vectorField: 'embedding', dimensions: 4 }),
    })),
  }
  const vector = describeSchemaChanges(baseSchema, vectorSchema)
  expect(vector.additive).toBe(true)
  expect([...vector.tables]).toEqual(['folders'])
  expect(vector.addedIndexes?.get('folders')).toBeUndefined()

  // Staged DB index fails closed
  const stagedSchema = structuredClone(addedIndexSchema)
  const stagedTable = (stagedSchema[''] as { tables: Array<{ indexes: Array<Record<string, unknown>> }> }).tables[0]!
  stagedTable.indexes[1] = { indexDescriptor: 'by_userId_and_updatedAt', fields: ['userId', 'updatedAt'], staged: true }
  const staged = describeSchemaChanges(baseSchema, stagedSchema)
  expect(staged.additive).toBe(true)
  expect([...staged.tables]).toEqual(['folders'])
  expect(staged.addedIndexes?.get('folders')).toBeUndefined()

  // Modifying an existing index's fields is non-additive
  const modifiedIdxSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number() })
        .index('by_userId', ['userId', 'name']),
    })),
  }
  expect(describeSchemaChanges(baseSchema, modifiedIdxSchema).additive).toBe(false)

  // Removing an existing index is non-additive
  const removedIdxSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number() }),
    })),
  }
  expect(describeSchemaChanges(baseSchema, removedIdxSchema).additive).toBe(false)

  // Adding a required field alongside `.index(...)` is non-additive
  const requiredFieldSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.string(), updatedAt: v.number(), req: v.string() })
        .index('by_userId', ['userId'])
        .index('by_userId_and_updatedAt', ['userId', 'updatedAt']),
    })),
  }
  expect(describeSchemaChanges(baseSchema, requiredFieldSchema).additive).toBe(false)

  // Widening an existing field alongside `.index(...)` still marks the table modified
  const widenedSchema = {
    '': schemaExport(defineSchema({
      folders: defineTable({ userId: v.string(), name: v.union(v.string(), v.null()), updatedAt: v.number() })
        .index('by_userId', ['userId'])
        .index('by_userId_and_updatedAt', ['userId', 'updatedAt']),
    })),
  }
  const widened = describeSchemaChanges(baseSchema, widenedSchema)
  expect(widened.additive).toBe(true)
  expect([...widened.tables]).toEqual(['folders'])
  expect(widened.addedIndexes?.get('folders')).toEqual(['by_userId_and_updatedAt'])
})

test('inertWhileOff covers dev capability-off envelopes, union/array measurement IDs, constant tuple Proof (c), read-only Proof (d), scheduled auth Proof (e), and disabled errors', async () => {
  const unimport = await serverUnimportPromise
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  expect(liveMeasurementTables.has('learnMeasurementDueWorkCursors')).toBe(true)
  expect(liveMeasurementTables.has('learnMeasurementReportAccessAudits')).toBe(true)

  // 1. Exact dev capability-off envelopes
  expect(isDisabledResponse({ version: 'learn-v2.help-admission.v1', status: 'ordinary' })).toBe(true)
  expect(isDisabledResponse({ kind: 'not_admitted', reasonCode: 'disabled', observations: 'no_observations' })).toBe(true)
  expect(isDisabledResponse({
    admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' },
    value: { prompt: 'ordinary' },
  })).toBe(true)
  expect(isDisabledResponse({ version: 'v1', status: 'ordinary' })).toBe(false)
  expect(isDisabledResponse({ version: 'learn-v2.help-admission.v1', status: 'admitted' })).toBe(false)
  expect(isDisabledResponse({
    admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' },
    value: null,
    extra: true,
  })).toBe(false)
  expect(isDisabledResponse({ kind: 'not_admitted', reasonCode: 'disabled', observations: 'some' })).toBe(false)

  // 2. Proof (b): union and array measurement IDs on live dev functions + fail-closed checks
  const masteryEntry = registrations.get('convex:learnV2Mastery:acceptMasterySubmission')!
  const masteryValidator = live.head.validators.get(masteryEntry.id)
  expect(masteryValidator).toBeDefined()
  const masteryIds = requiredMeasurementIds(masteryValidator, liveMeasurementTables)
  expect(masteryIds.length).toBeGreaterThan(0)
  expect(masteryIds.every(entry => liveMeasurementTables.has(entry.table))).toBe(true)

  const requeueEntry = registrations.get('convex:learnV2MeasurementDueWork:requeueDelayedCheckWork')!
  const requeueValidator = live.head.validators.get(requeueEntry.id)
  expect(requeueValidator).toBeDefined()
  const requeueIds = requiredMeasurementIds(requeueValidator, liveMeasurementTables)
  expect(requeueIds).toEqual([{ path: ['workIds'], table: 'learnMeasurementDueWork', array: true }])

  const emptyObs: Observation = {
    outcome: { kind: 'return', value: { updated: 0 } },
    reads: [],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const baseCaseDef: Case = { id: 'requeue-inert', entry: requeueEntry.id, mode: 'success', inertWhileOff: { reason: 'measurement array id' } }
  const arrayProof = inertProof({
    item: { definition: baseCaseDef, initial: writer.initial },
    args: { workIds: ['99999learnMeasurementDueWork'] },
    observed: emptyObs,
    validator: requeueValidator,
    tables: liveMeasurementTables,
  })
  expect(arrayProof).toEqual({ kind: 'measurement-id', path: ['workIds'], table: 'learnMeasurementDueWork', array: true })
  // Empty array or ordinary table fails closed
  expect(() => inertProof({
    item: { definition: baseCaseDef, initial: writer.initial },
    args: { workIds: [] },
    observed: emptyObs,
    validator: requeueValidator,
    tables: liveMeasurementTables,
  })).toThrow('inertWhileOff needs')
  // Union missing a measurement ID in one branch fails closed
  const leakyUnionValidator = Reflect.get(v.union(
    v.object({ slotId: v.id('learnResponseSlots') }),
    v.object({ folderId: v.id('folders') }),
  ), 'json') as JSONValue
  expect(requiredMeasurementIds(leakyUnionValidator, liveMeasurementTables)).toEqual([])

  // 3. Proof (c): live `learnV2PostSealTeaching:purgeAccess` constant measurement tuple + synthetic fail-closed checks
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { unimport, nitroRuntime, proved: await getLiveProvedWrappers() })
  const purgeAccess = registrations.get('convex:learnV2PostSealTeaching:purgeAccess')!
  expect(purgeAccess).toBeDefined()
  expect(liveResolver.measurementOnly(purgeAccess, liveMeasurementTables)).toBeUndefined()

  const synPurge = fixtureEntry('tuplePurge', 'purge', 'mutation')
  const synEntries = new Map([[synPurge.id, synPurge]])
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/tuplePurge.ts': [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources', 'learnPostSealSourceLinks'] as const`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => { const t = TABLES[args.i]!; return await ctx.db.query(t).collect() } })`,
    ].join('\n'),
  }, async (dir) => {
    const r = await dispositionResolver(dir, [], synEntries)
    expect(r.measurementOnly(synPurge, liveMeasurementTables)).toBeUndefined()

    // Ordinary table in tuple fails closed
    writeFileSync(join(dir, 'convex/tuplePurge.ts'), [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources', 'folders'] as const`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => { const t = TABLES[args.i]!; return await ctx.db.query(t).collect() } })`,
    ].join('\n'), 'utf8')
    const ordinaryTuple = await dispositionResolver(dir, [], synEntries)
    expect(ordinaryTuple.measurementOnly(synPurge, liveMeasurementTables)).toContain('ordinary table folders')

    // Mutable `let` tuple fails closed
    writeFileSync(join(dir, 'convex/tuplePurge.ts'), [
      `import { mutation } from './_generated/server'`,
      `let TABLES = ['learnPostSealTeachingSources']`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => { const t = TABLES[args.i]!; return await ctx.db.query(t).collect() } })`,
    ].join('\n'), 'utf8')
    const mutableTuple = await dispositionResolver(dir, [], synEntries)
    expect(mutableTuple.measurementOnly(synPurge, liveMeasurementTables)).toContain('unresolved table access')
  })

  // 4. Proof (d): live read-only writers (`getResponseReceiptPage` and `performCleanupAttempt`) + fail-closed
  const receiptPage = registrations.get('convex:dataExport:getResponseReceiptPage')!
  const cleanupAttempt = registrations.get('convex:documentActions:performCleanupAttempt')!
  expect(receiptPage).toBeDefined()
  expect(cleanupAttempt).toBeDefined()
  expect(liveResolver.readOnly(receiptPage)).toBeUndefined()
  expect(liveResolver.readOnly(cleanupAttempt)).toBeUndefined()
  expect(liveResolver.readOnly(registrations.get('convex:rateLimits:consume')!)).toContain('may write')

  const roCase: Case = { id: 'ro-inert', entry: receiptPage.id, mode: 'success', inertWhileOff: { reason: 'read-only call graph' } }
  const roProof = inertProof({
    item: { definition: roCase, initial: writer.initial },
    args: {},
    observed: emptyObs,
    validator: undefined,
    tables: liveMeasurementTables,
    measurementOnly: () => 'ordinary table users',
    readOnly: () => liveResolver.readOnly(receiptPage),
  })
  expect(roProof).toEqual({ kind: 'read-only-call-graph' })
  expect(() => assertInertReplay({
    item: { definition: roCase, initial: writer.initial, input: {}, base: emptyObs, inert: roProof },
    actual: emptyObs,
    validator: undefined,
    tables: liveMeasurementTables,
    readOnly: () => 'convex/dataExport.ts: may write',
  })).toThrow('no longer read-only')

  // 5. Proof (e): live `scheduled:convex:learnAdaptiveAccess:setCohortEntitlement` + soundness edge cases
  const schedCohort = registrations.get('scheduled:convex:learnAdaptiveAccess:setCohortEntitlement')!
  const directCohort = registrations.get('convex:learnAdaptiveAccess:setCohortEntitlement')!
  const schedCleanup = registrations.get('scheduled:convex:rateLimits:cleanupExpired')!
  expect(schedCohort).toBeDefined()
  expect(liveResolver.scheduledRequiresAuth(schedCohort)).toBeUndefined()
  expect(liveResolver.scheduledRequiresAuth(directCohort)).toContain('not a scheduled or cron')
  expect(liveResolver.scheduledRequiresAuth(schedCleanup)).toContain('does not unconditionally guard')

  const authErrorObs: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Adaptive Learn entitlement change denied' },
    reads: [],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const schedCase: Case = { id: 'sched-auth', entry: schedCohort.id, mode: 'refusal', inertWhileOff: { reason: 'scheduled requires auth' } }
  const authProof = inertProof({
    item: { definition: schedCase, initial: writer.initial },
    args: { enabled: false },
    observed: authErrorObs,
    validator: undefined,
    tables: liveMeasurementTables,
    measurementOnly: () => 'ordinary table users',
    readOnly: () => 'may write',
    scheduledRequiresAuth: () => liveResolver.scheduledRequiresAuth(schedCohort),
  })
  expect(authProof).toEqual({ kind: 'scheduled-requires-auth' })
  expect(() => assertInertReplay({
    item: { definition: schedCase, initial: writer.initial, input: {}, base: authErrorObs, inert: authProof },
    actual: { ...authErrorObs, reads: [{ component: '', source: 'users.by_tokenIdentifier', range: true, documents: 0, bytes: 0 }] },
    validator: undefined,
    tables: liveMeasurementTables,
    scheduledRequiresAuth: () => undefined,
  })).toThrow('scheduled auth guard changed')

  // Synthetic soundness checks for scheduledRequiresAuth
  const synSchedTarget = { ...fixtureEntry('authSched', 'run', 'mutation'), visibility: 'internal' as const }
  const synSched: Registration = { id: `scheduled:${synSchedTarget.id}`, kind: 'scheduled', source: synSchedTarget.source, target: synSchedTarget.id }
  const synSchedEntries = new Map<string, Registration>([[synSchedTarget.id, synSchedTarget], [synSched.id, synSched]])
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/lib/authHelper.ts': [
      `export async function getOpt(ctx: any) { const id = await ctx.auth.getUserIdentity(); if (!id) return null; return id.tokenIdentifier }`,
      `export async function reqAuth(ctx: any) { const u = await getOpt(ctx); if (!u) throw new Error('unauth'); return u }`,
    ].join('\n'),
    'convex/lib/sneaky.ts': `import { internalMutation } from '../_generated/server'\nexport const wrap = (d: any) => internalMutation(d)\n`,
    'convex/authSched.ts': [
      `import { internalMutation } from './_generated/server'`,
      `import { reqAuth } from './lib/authHelper'`,
      `export const run = internalMutation({ args: {}, handler: async (ctx: any) => { await reqAuth(ctx); await ctx.db.insert('folders', {}) } })`,
    ].join('\n'),
  }, async (dir) => {
    // Helper-based unconditional auth guard passes
    expect((await dispositionResolver(dir, [], synSchedEntries)).scheduledRequiresAuth(synSched)).toBeUndefined()

    // Bypassable branch, try/catch, && guard, reversed ||, or unproved custom wrapper all fail closed
    const badHandlers = [
      `import { internalMutation } from './_generated/server'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { if (args.skip) { await ctx.db.insert('folders', {}); return } const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('no') } })`,
      `import { internalMutation } from './_generated/server'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { try { const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('no') } catch {} await ctx.db.insert('folders', {}) } })`,
      `import { internalMutation } from './_generated/server'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { const id = await ctx.auth.getUserIdentity(); if (!id && args.strict) throw new Error('no'); await ctx.db.insert('folders', {}) } })`,
      `import { internalMutation } from './_generated/server'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { const id = await ctx.auth.getUserIdentity(); if ((await ctx.db.query('users').first()) || !id) throw new Error('no') } })`,
      `import { wrap } from './lib/sneaky'\nexport const run = wrap({ args: {}, handler: async (ctx: any) => { const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('no') } })`,
    ]
    for (const source of badHandlers) {
      writeFileSync(join(dir, 'convex/authSched.ts'), source, 'utf8')
      const r = await dispositionResolver(dir, [], synSchedEntries)
      expect(r.scheduledRequiresAuth(synSched), `expected scheduledRequiresAuth to reject:\n${source}`).toBeDefined()
    }
  })

  // 6. DISABLED_ERRORS matching + fail-closed checks
  const zeroReadErr: Observation = { ...authErrorObs, outcome: { kind: 'error', name: 'Error', value: 'Local Adaptive Learn test control unavailable' } }
  expect(matchDisabledError(zeroReadErr, liveMeasurementTables)).toEqual({ message: 'Local Adaptive Learn test control unavailable' })
  expect(matchDisabledError({
    ...zeroReadErr,
    reads: [{ component: '', source: 'learnAssessmentCatalogs.by_userId', range: true, documents: 0, bytes: 0 }],
  }, liveMeasurementTables)).toBeUndefined()

  const emptyMeasurementRead = { component: '', source: 'learnAssessmentCatalogs.by_userId', range: true, documents: 0, bytes: 0 }
  const measErr: Observation = { ...authErrorObs, outcome: { kind: 'error', name: 'Error', value: 'measurement_disabled' }, reads: [emptyMeasurementRead] }
  expect(matchDisabledError(measErr, liveMeasurementTables)).toEqual({ message: 'measurement_disabled' })
  expect(matchDisabledError({ ...measErr, reads: [] }, liveMeasurementTables)).toBeUndefined()
  expect(matchDisabledError({ ...measErr, reads: [{ ...emptyMeasurementRead, documents: 1 }] }, liveMeasurementTables)).toBeUndefined()
  expect(matchDisabledError({
    ...measErr,
    reads: [{ component: '', source: 'folders.by_userId', range: true, documents: 0, bytes: 0 }],
  }, liveMeasurementTables)).toBeUndefined()
  expect(matchDisabledError({ ...measErr, outcome: { kind: 'error', name: 'Error', value: 'unlisted_error' } }, liveMeasurementTables)).toBeUndefined()

  const errCase: Case = { id: 'err-inert', entry: masteryEntry.id, mode: 'refusal', inertWhileOff: { reason: 'disabled error' } }
  const errProof = inertProof({
    item: { definition: errCase, initial: writer.initial },
    args: {},
    observed: measErr,
    validator: undefined,
    tables: liveMeasurementTables,
  })
  expect(errProof).toEqual({ kind: 'disabled-error', message: 'measurement_disabled' })
  expect(() => assertInertReplay({
    item: { definition: errCase, initial: writer.initial, input: {}, base: measErr, inert: errProof },
    actual: { ...measErr, outcome: { kind: 'error', name: 'Error', value: 'Learn assessment opportunity unavailable' } },
    validator: undefined,
    tables: liveMeasurementTables,
  })).toThrow('disabled error changed')
})

test('proved Nitro route wrappers keep read-only routes non-writing and generalized 0-arg off-capability predicates fold dead branches', async () => {
  const wrapperPath = 'server/utils/pilot-route.ts'
  // summarizeProvedModules validation for routeWrappers
  expect(() => live.proved.summarizeProvedModules([{
    module: 'convex/lib/badWrapper.ts',
    routeWrappers: ['wrap'],
    cases: [],
  }])).toThrow('Invalid route wrapper')
  expect(() => live.proved.summarizeProvedModules([{
    module: 'server/plugins/bad.ts',
    routeWrappers: ['wrap'],
    cases: [],
  }])).toThrow('Invalid or duplicate proved module')
  expect(() => live.proved.summarizeProvedModules([{
    module: wrapperPath,
    routeWrappers: ['definePilotRoute'],
    cases: [{ id: 'bad-kind', export: 'definePilotRoute', kind: 'query', handler: async () => 'ok' }],
  }])).toThrow('needs only a handler')

  const routeCases: ProvedCase[] = [
    { id: 'route-return', export: 'definePilotRoute', handler: async () => ({ ok: true }) },
    { id: 'route-error', export: 'definePilotRoute', handler: async () => { throw new Error('route boom') } },
  ]
  const [summary] = live.proved.summarizeProvedModules([{
    module: wrapperPath,
    routeWrappers: ['definePilotRoute'],
    cases: routeCases,
  }])
  const passthroughMod = {
    definePilotRoute: (fn: (event: unknown) => unknown) => async (event: unknown) => await fn(event),
  }
  const swallowingMod = {
    definePilotRoute: (fn: (event: unknown) => unknown) => async (event: unknown) => {
      try { return await fn(event) } catch { return { swallowed: true } }
    },
  }
  const makeEnv = (mod: Record<string, unknown>): ProofEnvironment => ({
    backend: probe => live.head.backend(probe),
    load: async () => mod,
    fetchRegistry: live.head,
  })

  const proofs: CapturedProof[] = []
  for (const item of summary!.cases) {
    const def = routeCases.find(c => c.id === item.id)!
    const baseObs = await live.proved.executeProvedCase({
      environment: makeEnv(passthroughMod), summary: summary!, item, definition: def, side: 'base', initial: writer.initial, input: {},
    })
    const headObs = await live.proved.executeProvedCase({
      environment: makeEnv(passthroughMod), summary: summary!, item, definition: def, side: 'head', initial: writer.initial, input: {},
    })
    expect(() => live.proved.compareProof(summary!, item, headObs, baseObs)).not.toThrow()
    proofs.push({ module: wrapperPath, case: item, initial: writer.initial, input: {}, base: baseObs })

    if (item.id === 'route-error') {
      const badHead = await live.proved.executeProvedCase({
        environment: makeEnv(swallowingMod), summary: summary!, item, definition: def, side: 'head', initial: writer.initial, input: {},
      })
      expect(() => live.proved.compareProof(summary!, item, badHead, baseObs)).toThrow('outcome differs')
    }
  }
  const statuses = live.proved.provedStatuses([summary!], proofs)
  expect(statuses.get(wrapperPath)?.proved.has('definePilotRoute')).toBe(true)
  expect(statuses.get(wrapperPath)?.routeWrappers).toEqual(['definePilotRoute'])

  // Missing error case leaves a gap in provedStatuses
  const incompleteStatuses = live.proved.provedStatuses([summary!], proofs.slice(0, 1))
  expect(incompleteStatuses.get(wrapperPath)?.proved.has('definePilotRoute')).toBe(false)
  expect(incompleteStatuses.get(wrapperPath)?.gaps.get('definePilotRoute')).toContain('handler error')

  // dispositionResolver skips proved route wrapper in mayWrite & affected, but fails closed when unproved or when body writes
  const readRoute: Registration = { id: 'nitro:GET /api/pilot/read', kind: 'nitro', method: 'GET', route: '/api/pilot/read', source: 'server/api/pilot/read.get.ts', lazy: false }
  const writeRoute: Registration = { id: 'nitro:POST /api/pilot/write', kind: 'nitro', method: 'POST', route: '/api/pilot/write', source: 'server/api/pilot/write.post.ts', lazy: false }
  const synQuery = fixtureEntry('pilotData', 'readItem', 'query')
  const synMut = fixtureEntry('pilotData', 'writeItem', 'mutation')
  const predAction = fixtureEntry('predCheck', 'folded', 'action')
  const badPredAction = fixtureEntry('predCheck', 'unfolded', 'action')
  const wsEntries = new Map<string, Registration>([readRoute, writeRoute, synQuery, synMut, predAction, badPredAction].map(e => [e.id, e]))

  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/_generated/api.js': `export const api = { pilotData: { readItem: 'pilotData:readItem', writeItem: 'pilotData:writeItem' } }\n`,
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/pilotData.ts': [
      `import { mutation, query } from './_generated/server'`,
      `export const readItem = query({ args: {}, handler: async () => 'ok' })`,
      `export const writeItem = mutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('folders', {}) })`,
    ].join('\n'),
    'convex/lib/pilotPredicates.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function isPilotEnabled() { return LEARN_MEASUREMENT_CAPABILITIES.responses }`,
      `export function dynamicFlag(x: boolean) { return x }`,
    ].join('\n'),
    'convex/predCheck.ts': [
      `import { action } from './_generated/server'`,
      `import { api } from './_generated/api'`,
      `import { dynamicFlag, isPilotEnabled } from './lib/pilotPredicates'`,
      `export const folded = action({ args: {}, handler: async (ctx: any) => { if (!isPilotEnabled()) return { status: 'disabled' }; return await ctx.runMutation(api.pilotData.writeItem, {}) } })`,
      `export const unfolded = action({ args: {}, handler: async (ctx: any) => { if (!dynamicFlag(false)) return { status: 'disabled' }; return await ctx.runMutation(api.pilotData.writeItem, {}) } })`,
    ].join('\n'),
    [wrapperPath]: [
      `export function definePilotRoute(handler: any) { return defineEventHandler(async (event: any) => { if (event.context?.client?.mutation && false) await event.context.client.mutation('pilotData:writeItem', {}); return await handler(event) }) }`,
    ].join('\n'),
    'server/api/pilot/read.get.ts': [
      `import { api } from '../../../convex/_generated/api'`,
      `import { definePilotRoute } from '../../utils/pilot-route'`,
      `export default definePilotRoute(async (event: any) => { return await event.context.client.query(api.pilotData.readItem, {}) })`,
    ].join('\n'),
    'server/api/pilot/write.post.ts': [
      `import { api } from '../../../convex/_generated/api'`,
      `import { definePilotRoute } from '../../utils/pilot-route'`,
      `export default definePilotRoute(async (event: any) => { return await event.context.client.mutation(api.pilotData.writeItem, {}) })`,
    ].join('\n'),
  }, async (dir) => {
    const synUnimport = await createServerUnimportFromDirs([join(dir, 'server/utils')])
    const provedRes = await dispositionResolver(dir, [wrapperPath], wsEntries, {
      unimport: synUnimport,
      nitroRuntime,
      proved: statuses,
    })
    expect(provedRes.mayWrite(readRoute)).toBe(false)
    expect(provedRes.affected(readRoute)).toBeUndefined()
    expect(provedRes.mayWrite(writeRoute)).toBe(true)
    expect(provedRes.mayWrite(predAction)).toBe(false)
    expect(provedRes.mayWrite(badPredAction)).toBe(true)

    // Without proved status, the wrapper fails closed on both mayWrite and affected
    const unprovedRes = await dispositionResolver(dir, [wrapperPath], wsEntries, { unimport: synUnimport, nitroRuntime })
    expect(unprovedRes.mayWrite(readRoute)).toBe(true)
    expect(unprovedRes.affected(readRoute)).toContain(wrapperPath)
  })
})

test('allowIndexSubstitution permits same-table newly added additive index swaps with exact parity and fails closed otherwise', () => {
  const baseObs: Observation = {
    outcome: { kind: 'return', value: [{ id: '1' }] },
    reads: [{ component: '', source: 'folders.by_userId', range: true, documents: 1, bytes: 96 }],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const swappedObs: Observation = {
    ...baseObs,
    reads: [{ component: '', source: 'folders.by_userId_and_updatedAt', range: true, documents: 1, bytes: 96 }],
  }
  const addedIndexes = new Map<string, readonly string[]>([['folders', ['by_userId_and_updatedAt']]])
  const subCase: Case = {
    id: 'swap-index',
    entry: 'convex:folders:listAllFolders',
    mode: 'success',
    allowIndexSubstitution: [{ from: 'folders.by_userId', to: 'folders.by_userId_and_updatedAt' }],
  }

  // Exact match on same-table newly added additive index passes
  expect(() => compareObservation(subCase, swappedObs, baseObs, [], { addedIndexes })).not.toThrow()

  // Missing addedIndexes or pre-existing index fails closed
  expect(() => compareObservation(subCase, swappedObs, baseObs, [])).toThrow('not a newly added additive index')
  expect(() => compareObservation(subCase, swappedObs, baseObs, [], { addedIndexes: new Map([['folders', ['other_index']]]) })).toThrow('not a newly added additive index')

  // Document/byte drift fails closed
  expect(() => compareObservation(subCase, {
    ...swappedObs,
    reads: [{ component: '', source: 'folders.by_userId_and_updatedAt', range: true, documents: 2, bytes: 96 }],
  }, baseObs, [], { addedIndexes })).toThrow('read costs and index names')

  // Cross-table, reserved index, or component substitutions fail closed
  expect(() => compareObservation({
    ...subCase,
    allowIndexSubstitution: [{ from: 'folders.by_userId', to: 'documents.by_userId' }],
  }, swappedObs, baseObs, [], { addedIndexes })).toThrow('same table')
  expect(() => compareObservation({
    ...subCase,
    allowIndexSubstitution: [{ from: 'folders.by_id', to: 'folders.by_userId_and_updatedAt' }],
  }, swappedObs, baseObs, [], { addedIndexes })).toThrow('Invalid allowIndexSubstitution index names')
  expect(() => compareObservation({
    ...subCase,
    allowIndexSubstitution: [{ component: 'betterAuth', from: 'folders.by_userId', to: 'folders.by_userId_and_updatedAt' }],
  }, swappedObs, baseObs, [], { addedIndexes })).toThrow('Invalid allowIndexSubstitution component')

  // Disallowed on disabled and inertWhileOff cases
  expect(() => assertDisabled({
    id: 'disabled-sub',
    entry: 'convex:folders:newDisabled',
    mode: 'disabled',
    disabled: { outcome: { kind: 'return', value: null }, reads: [] },
    allowIndexSubstitution: [{ from: 'folders.by_userId', to: 'folders.by_userId_and_updatedAt' }],
  }, baseObs)).toThrow('exact disabled evidence')
  expect(() => assertInertDefinition({
    definition: {
      id: 'inert-sub',
      entry: 'convex:rateLimits:consume',
      mode: 'success',
      inertWhileOff: { reason: 'test' },
      allowIndexSubstitution: [{ from: 'folders.by_userId', to: 'folders.by_userId_and_updatedAt' }],
    },
  }, true, registrations.get('convex:rateLimits:consume'), registrations)).toThrow('exact evidence')
})

test('environment pins deterministic offline secrets and assertOrdinaryState permits only ordinary granted personal-export exposure rows', () => {
  for (const key of [
    'AUDIO_OVERVIEW_WORKER_TOKEN',
    'NUXT_AUDIO_OVERVIEW_WORKER_TOKEN',
    'AUDIO_OVERVIEW_JOB_SECRET',
    'NUXT_AUDIO_OVERVIEW_JOB_SECRET',
    'QUIZ_ASSESSMENT_WRITE_SECRET',
    'NUXT_QUIZ_ASSESSMENT_WRITE_SECRET',
    'LEARN_ADAPTIVE_V2_PILOT_MANIFEST',
    'CALENDAR_TOKEN_ENCRYPTION_KEY',
    'NUXT_CALENDAR_TOKEN_ENCRYPTION_KEY',
  ] as const) {
    expect(typeof environment[key], `expected pinned string for ${key}`).toBe('string')
    expect(environment[key]!.length, `expected non-empty string for ${key}`).toBeGreaterThan(0)
  }

  const ordinarySnapshot = structuredClone(writer.initial)
  ordinarySnapshot.components['']!.tables.learnAssessmentExposures = {
    '10001learnAssessmentExposures': {
      _id: '10001learnAssessmentExposures',
      userId: 'user-1',
      policyVersion: 'learn-v2.personal-export.v1',
      provenanceVersion: 'learn-v2.personal-export.v1',
      status: 'granted',
      purpose: 'imported',
    },
  }
  expect(() => assertOrdinaryState(ordinarySnapshot)).not.toThrow()

  // Measurement exposure with assessmentOpportunityId fails closed even with personal-export policyVersion
  const linkedOpportunity = structuredClone(ordinarySnapshot)
  linkedOpportunity.components['']!.tables.learnAssessmentExposures!['10001learnAssessmentExposures'] = {
    ...(linkedOpportunity.components['']!.tables.learnAssessmentExposures!['10001learnAssessmentExposures'] as Record<string, JSONValue>),
    assessmentOpportunityId: '10002learnAssessmentOpportunities',
  }
  expect(() => assertOrdinaryState(linkedOpportunity)).toThrow('stored measurement work')

  // Non-granted exposure fails closed
  const unknownStatus = structuredClone(ordinarySnapshot)
  unknownStatus.components['']!.tables.learnAssessmentExposures!['10001learnAssessmentExposures'] = {
    ...(unknownStatus.components['']!.tables.learnAssessmentExposures!['10001learnAssessmentExposures'] as Record<string, JSONValue>),
    status: 'unknown',
  }
  expect(() => assertOrdinaryState(unknownStatus)).toThrow('stored measurement work')

  // Extra measurement tables fail closed when non-empty
  for (const extraTable of ['learnMeasurementDueWorkCursors', 'learnMeasurementReportAccessAudits']) {
    const dirty = structuredClone(writer.initial)
    dirty.components['']!.tables[extraTable] = { [`10001${extraTable}`]: { _id: `10001${extraTable}` } }
    expect(() => assertOrdinaryState(dirty)).toThrow(extraTable)
  }
})

test('gate.mjs CLI exits 1 with usage message on an unknown subcommand', () => {
  const result = spawnSync(process.execPath, [resolve(repoRoot, 'tests/capability-off-parity/gate.mjs'), 'bogus'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toMatch(/Usage:.*capture.*check.*sentinels/iu)
})

test('matchDisabledError allows empty requireAuth tombstone read alongside empty measurement read and rejects other ordinary reads', () => {
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const emptyOppRead = { component: '', source: 'learnAssessmentOpportunities.by_userId', range: true, documents: 0, bytes: 0 }
  const emptyTombstoneRead = { component: '', source: 'accountDeletionJobs.by_userId', range: true, documents: 0, bytes: 0 }
  const baseErr: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Learn assessment opportunity unavailable' },
    reads: [emptyTombstoneRead, emptyOppRead],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }

  expect(matchDisabledError(baseErr, liveMeasurementTables)).toEqual({ message: 'Learn assessment opportunity unavailable' })
  // Rejects non-empty tombstone read
  expect(matchDisabledError({
    ...baseErr,
    reads: [{ ...emptyTombstoneRead, documents: 1 }, emptyOppRead],
  }, liveMeasurementTables)).toBeUndefined()
  // Rejects wrong index on accountDeletionJobs
  expect(matchDisabledError({
    ...baseErr,
    reads: [{ ...emptyTombstoneRead, source: 'accountDeletionJobs.by_id' }, emptyOppRead],
  }, liveMeasurementTables)).toBeUndefined()
  // Rejects tombstone read without any empty measurement-plane read
  expect(matchDisabledError({
    ...baseErr,
    reads: [emptyTombstoneRead],
  }, liveMeasurementTables)).toBeUndefined()
  // Rejects unrelated ordinary table even if empty
  expect(matchDisabledError({
    ...baseErr,
    reads: [{ component: '', source: 'folders.by_userId', range: true, documents: 0, bytes: 0 }, emptyOppRead],
  }, liveMeasurementTables)).toBeUndefined()
})

test('nested mutations, escaping sub-object aliases, and pure factory return objects stay mutable and propagate across siblings', async () => {
  const keep = fixtureEntry('nestedMut', 'keep', 'query')
  const reader = fixtureEntry('nestedMut', 'reader', 'query')
  const writer = fixtureEntry('nestedMut', 'writer', 'mutation')
  const entries = new Map([keep, reader, writer].map(e => [e.id, e]))

  // 1. Nested mutations & escaping sub-object aliases on non-exported plain containers
  const cases: Array<{ label: string, decl: string, baseWriter: string, headWriter: string, readerExpr: string }> = [
    {
      label: 'STATE.items.push',
      decl: `const STATE = { items: [] as string[], nested: { count: 0 } }`,
      baseWriter: `STATE.items.push('a'); return 1`,
      headWriter: `STATE.items.push('b'); return 1`,
      readerExpr: `STATE.items.length`,
    },
    {
      label: 'STATE.nested.count =',
      decl: `const STATE = { items: [] as string[], nested: { count: 0 } }`,
      baseWriter: `STATE.nested.count = 1; return 1`,
      headWriter: `STATE.nested.count = 2; return 1`,
      readerExpr: `STATE.nested.count`,
    },
    {
      label: 'STATE.items[0] =',
      decl: `const STATE = { items: ['a'] as string[], nested: { count: 0 } }`,
      baseWriter: `STATE.items[0] = 'x'; return 1`,
      headWriter: `STATE.items[0] = 'y'; return 1`,
      readerExpr: `STATE.items[0]`,
    },
    {
      label: 'const ref = STATE.nested; ref.count =',
      decl: `const STATE = { items: [] as string[], nested: { count: 0 } }`,
      baseWriter: `const ref = STATE.nested; ref.count = 1; return 1`,
      headWriter: `const ref = STATE.nested; ref.count = 2; return 1`,
      readerExpr: `STATE.nested.count`,
    },
    {
      label: 'for..of nested item mutation',
      decl: `const ARR = [{ count: 0 }]`,
      baseWriter: `for (const item of ARR) item.count += 1; return 1`,
      headWriter: `for (const item of ARR) item.count += 2; return 1`,
      readerExpr: `ARR.length`,
    },
    {
      label: 'shallow spread escaping nested object',
      decl: `const STATE = { nested: { count: 0 } }`,
      baseWriter: `const copy = { ...STATE }; copy.nested.count = 1; return 1`,
      headWriter: `const copy = { ...STATE }; copy.nested.count = 2; return 1`,
      readerExpr: `STATE.nested.count`,
    },
    {
      label: 'ARR.slice() / ARR.at(0) escaping nested object',
      decl: `const ARR = [{ count: 0 }]`,
      baseWriter: `ARR.slice()[0]!.count = 1; ARR.at(0)!.count = 1; return 1`,
      headWriter: `ARR.slice()[0]!.count = 2; ARR.at(0)!.count = 2; return 1`,
      readerExpr: `ARR.length`,
    },
  ]

  for (const tc of cases) {
    const mkSrc = (writerBody: string) => [
      `import { mutation, query } from './_generated/server'`,
      tc.decl,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => ${tc.readerExpr} })`,
      `export const writer = mutation({ args: {}, handler: async () => { ${writerBody} } })`,
    ].join('\n')
    const base: Record<string, string> = {
      'convex/_generated/server.js': generatedFixture,
      'convex/nestedMut.ts': mkSrc(tc.baseWriter),
    }
    await withTempWorkspace(base, async (dir) => {
      writeFileSync(join(dir, 'convex/nestedMut.ts'), mkSrc(tc.headWriter), 'utf8')
      const res = await dispositionResolver(dir, ['convex/nestedMut.ts'], entries, { baseSource: file => base[file] })
      expect(res.affected(reader), `expected ${tc.label} to propagate mutable state to reader`).toContain('shares mutable')
      expect(res.affected(keep), `expected ${tc.label} to leave unrelated keep unaffected`).toBeUndefined()
    })
  }

  // 2. Imported pure factory returning a fresh mutable object (`const STATE = createCounterState()` & `export const STATE = createCounterState()`)
  for (const exportedDecl of [false, true]) {
    const mkFactorySrc = (val: number) => [
      `import { mutation, query } from './_generated/server'`,
      `import { createCounterState } from './lib/counterFactory'`,
      `${exportedDecl ? 'export ' : ''}const STATE = createCounterState()`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => STATE.count })`,
      `export const writer = mutation({ args: {}, handler: async () => { STATE.count = ${val}; return STATE.count } })`,
    ].join('\n')
    const base: Record<string, string> = {
      'convex/_generated/server.js': generatedFixture,
      'convex/lib/counterFactory.ts': `export function createCounterState() { return { count: 0 } }\n`,
      'convex/nestedMut.ts': mkFactorySrc(1),
    }
    await withTempWorkspace(base, async (dir) => {
      writeFileSync(join(dir, 'convex/nestedMut.ts'), mkFactorySrc(2), 'utf8')
      const res = await dispositionResolver(dir, ['convex/nestedMut.ts'], entries, { baseSource: file => base[file] })
      expect(res.affected(reader), `expected exported=${exportedDecl} factory state to propagate`).toContain('shares mutable STATE')
      expect(res.affected(keep)).toBeUndefined()
    })
  }
})

test('evalCapabilityBool folds local const aliases of off-capability predicates while leaving mutated let unfolded', async () => {
  const foldedTernary: Registration = { id: 'nitro:GET /api/learn/section-cache-payload', kind: 'nitro', method: 'GET', route: '/api/learn/section-cache-payload', source: 'server/api/learn/section-cache-payload.get.ts', lazy: false }
  const foldedFlag: Registration = { id: 'nitro:POST /api/course/generate-section', kind: 'nitro', method: 'POST', route: '/api/course/generate-section', source: 'server/api/course/generate-section.post.ts', lazy: false }
  const unfoldedLet: Registration = { id: 'nitro:GET /api/learn/mutated-flag', kind: 'nitro', method: 'GET', route: '/api/learn/mutated-flag', source: 'server/api/learn/mutated-flag.get.ts', lazy: false }
  const synQuery = fixtureEntry('sectionData', 'read', 'query')
  const synMut = fixtureEntry('sectionData', 'write', 'mutation')
  const entries = new Map<string, Registration>([foldedTernary, foldedFlag, unfoldedLet, synQuery, synMut].map(e => [e.id, e]))

  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/_generated/api.js': `export const api = { sectionData: { read: 'sectionData:read', write: 'sectionData:write' } }\n`,
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/sectionData.ts': [
      `import { mutation, query } from './_generated/server'`,
      `export const read = query({ args: {}, handler: async () => 'ok' })`,
      `export const write = mutation({ args: {}, handler: async (ctx: any) => ctx.db.insert('folders', {}) })`,
    ].join('\n'),
    'server/utils/teaching-delivery.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function needsTeachingDelivery() { return LEARN_MEASUREMENT_CAPABILITIES.responses }`,
    ].join('\n'),
    'server/api/learn/section-cache-payload.get.ts': [
      `import { api } from '../../../convex/_generated/api'`,
      `import { needsTeachingDelivery } from '../../utils/teaching-delivery'`,
      `export default defineEventHandler(async (event: any) => {`,
      `  const enabled = needsTeachingDelivery()`,
      `  return enabled ? await event.context.client.mutation(api.sectionData.write, {}) : await event.context.client.query(api.sectionData.read, {})`,
      `})`,
    ].join('\n'),
    'server/api/course/generate-section.post.ts': [
      `import { api } from '../../../convex/_generated/api'`,
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../../shared/learn-v2-measurement-storage-manifest'`,
      `export default defineEventHandler(async (event: any) => {`,
      `  const authorizeTeaching = LEARN_MEASUREMENT_CAPABILITIES.responses`,
      `  if (authorizeTeaching) await event.context.client.mutation(api.sectionData.write, {})`,
      `  return await event.context.client.query(api.sectionData.read, {})`,
      `})`,
    ].join('\n'),
    'server/api/learn/mutated-flag.get.ts': [
      `import { api } from '../../../convex/_generated/api'`,
      `import { needsTeachingDelivery } from '../../utils/teaching-delivery'`,
      `export default defineEventHandler(async (event: any) => {`,
      `  let enabled = needsTeachingDelivery()`,
      `  enabled = true`,
      `  return enabled ? await event.context.client.mutation(api.sectionData.write, {}) : await event.context.client.query(api.sectionData.read, {})`,
      `})`,
    ].join('\n'),
  }, async (dir) => {
    const synUnimport = await createServerUnimportFromDirs([join(dir, 'server/utils')])
    const res = await dispositionResolver(dir, [], entries, { unimport: synUnimport, nitroRuntime })
    expect(res.mayWrite(foldedTernary)).toBe(false)
    expect(res.mayWrite(foldedFlag)).toBe(false)
    expect(res.mayWrite(unfoldedLet)).toBe(true)
  })
})

test('scheduledRequiresAuth handles unconditional if-condition requireAuth, requires await, and distinguishes null from undefined', async () => {
  const unimport = await serverUnimportPromise
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { unimport, nitroRuntime, proved: await getLiveProvedWrappers() })

  // Live dev scheduled internalMutations using `if (await requireAuth(ctx) !== args.tokenIdentifier) throw ...`
  const schedCompat = registrations.get('scheduled:convex:learnV2Mastery:acceptCompatibilityMasterySubmission')!
  const schedCalib = registrations.get('scheduled:convex:learnV2MapCalibration:acceptCalibrationSubmission')!
  expect(schedCompat).toBeDefined()
  expect(schedCalib).toBeDefined()
  expect(liveResolver.scheduledRequiresAuth(schedCompat)).toBeUndefined()
  expect(liveResolver.scheduledRequiresAuth(schedCalib)).toBeUndefined()

  const synTarget = { ...fixtureEntry('schedEdge', 'run', 'mutation'), visibility: 'internal' as const }
  const synSched: Registration = { id: `scheduled:${synTarget.id}`, kind: 'scheduled', source: synTarget.source, target: synTarget.id }
  const synEntries = new Map<string, Registration>([[synTarget.id, synTarget], [synSched.id, synSched]])

  const helpers = [
    `export async function getOptNull(ctx: any) { const id = await ctx.auth.getUserIdentity(); if (!id) return null; return id.tokenIdentifier }`,
    `export async function getOptUndef(ctx: any) { const id = await ctx.auth.getUserIdentity(); if (!id) return; return id.tokenIdentifier }`,
    `export async function reqAuth(ctx: any) { const u = await getOptNull(ctx); if (!u) throw new Error('unauth'); return u }`,
  ].join('\n')

  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/lib/authEdge.ts': helpers,
    'convex/schedEdge.ts': `import { internalMutation } from './_generated/server'\nexport const run = internalMutation({ args: {}, handler: async () => null })\n`,
  }, async (dir) => {
    const check = async (source: string) => {
      writeFileSync(join(dir, 'convex/schedEdge.ts'), source, 'utf8')
      return (await dispositionResolver(dir, [], synEntries)).scheduledRequiresAuth(synSched)
    }

    // Passes: unconditional `if (await reqAuth(ctx) !== args.tokenIdentifier) throw ...`
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { reqAuth } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { if (await reqAuth(ctx) !== args.tokenIdentifier) throw new Error('denied'); await ctx.db.insert('folders', {}) } })`,
    )).toBeUndefined()

    // Passes: undefined-returning helper with `!u`, `u == null`, or `u === undefined`
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { getOptUndef } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { const u = await getOptUndef(ctx); if (u === undefined) throw new Error('no') } })`,
    )).toBeUndefined()
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { getOptUndef } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { const u = await getOptUndef(ctx); if (u == null) throw new Error('no') } })`,
    )).toBeUndefined()

    // Fails closed: short-circuited RHS in `||` or `&&`
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { reqAuth } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { if (args.skip || (await reqAuth(ctx)) !== args.tokenIdentifier) throw new Error('denied') } })`,
    )).toBeDefined()
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { reqAuth } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { if (args.enforce && (await reqAuth(ctx)) !== args.tokenIdentifier) throw new Error('denied') } })`,
    )).toBeDefined()

    // Fails closed: unawaited `ctx.auth.getUserIdentity()` or unawaited async auth helper
    expect(await check(
      `import { internalMutation } from './_generated/server'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { const id = ctx.auth.getUserIdentity(); if (!id) throw new Error('no') } })`,
    )).toBeDefined()
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { reqAuth } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { const u = reqAuth(ctx); if (!u) throw new Error('no') } })`,
    )).toBeDefined()
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { reqAuth } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { if (reqAuth(ctx) !== args.tokenIdentifier) throw new Error('no') } })`,
    )).toBeDefined()

    // Fails closed: helper returning `undefined` paired with strict `=== null` (undefined === null is false)
    expect(await check(
      `import { internalMutation } from './_generated/server'\nimport { getOptUndef } from './lib/authEdge'\nexport const run = internalMutation({ args: {}, handler: async (ctx: any) => { const u = await getOptUndef(ctx); if (u === null) throw new Error('no') } })`,
    )).toBeDefined()
  })
})

test('purity evaluators reject assignments, ++/--, impure Array.from/replace callbacks, Object.freeze(imported), spoofed v, and unproved builder modules', async () => {
  const keep = fixtureEntry('purityHard', 'keep', 'query')
  const edited = fixtureEntry('purityHard', 'edited', 'query')
  const entries = new Map([keep, edited].map(e => [e.id, e]))

  const baseFiles: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sharedObj.ts': `export const shared = { booted: false, count: 0 }\nexport function register(x: unknown) { shared.count += 1; return x }\n`,
    'convex/lib/fakeV.ts': `let hits = 0\nexport const v = { boot: () => { hits += 1; return hits } }\n`,
    'convex/lib/unprovedBuilder.ts': [
      `import { query as genQuery } from '../_generated/server'`,
      `let booted = 0`,
      `const init = () => { booted += 1; return booted }`,
      `init()`,
      `export const query = (d: any) => genQuery(d)`,
    ].join('\n'),
    'convex/purityHard.ts': [
      `import { query } from './_generated/server'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = query({ args: {}, handler: async () => 'v1' })`,
    ].join('\n'),
  }

  // 1. Each impure initializer added to an imported module MUST fail `isModuleLoadPure` (marking `keep` affected).
  const impureModules: Record<string, string> = {
    'assign.ts': `import { shared } from './sharedObj'\nexport const OK = (shared.booted = true)\n`,
    'inc.ts': `import { shared } from './sharedObj'\nexport const N = ++shared.count\n`,
    'arrFrom.ts': `import { register } from './sharedObj'\nexport const XS = Array.from([1, 2], x => register(x))\n`,
    'replaceCb.ts': `import { register } from './sharedObj'\nexport const S = 'a'.replace(/a/, () => String(register('a')))\n`,
    'replaceId.ts': `import { register } from './sharedObj'\nexport const S = 'a'.replace(/a/, register as any)\n`,
    'freezeImported.ts': `import { shared } from './sharedObj'\nexport const F = Object.freeze(shared)\n`,
    'spoofV.ts': `import { v } from './fakeV'\nexport const X = v.boot()\n`,
    'localV.ts': `import { register } from './sharedObj'\nconst v = { boot: () => register(1) }\nexport const X = v.boot()\n`,
  }

  await withTempWorkspace(baseFiles, async (dir) => {
    for (const [filename, content] of Object.entries(impureModules)) {
      writeFileSync(join(dir, 'convex/lib', filename), content, 'utf8')
      const importName = filename.replace('.ts', '')
      writeFileSync(join(dir, 'convex/purityHard.ts'), [
        `import { query } from './_generated/server'`,
        `import * as m from './lib/${importName}'`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const edited = query({ args: {}, handler: async () => Boolean(m) })`,
      ].join('\n'), 'utf8')
      const res = await dispositionResolver(dir, ['convex/purityHard.ts'], entries, { baseSource: file => baseFiles[file] })
      expect(res.affected(keep), `expected ${filename} to fail load-purity`).toContain('module evaluation order changed')
    }

    // Same impure initializers directly in-file MUST fall into module.state (top-level statement changed), affecting `keep`.
    for (const stmt of [
      `const OK = (shared.booted = true)`,
      `const N = ++shared.count`,
      `const XS = Array.from([1, 2], x => register(x))`,
      `const S = 'a'.replace(/a/, () => String(register('a')))`,
      `const F = Object.freeze(shared)`,
    ]) {
      const localBase: Record<string, string> = {
        ...baseFiles,
        'convex/purityHard.ts': [
          `import { query } from './_generated/server'`,
          `import { register, shared } from './lib/sharedObj'`,
          `export const keep = query({ args: {}, handler: async () => 'keep' })`,
          `export const edited = query({ args: {}, handler: async () => Boolean(register && shared) })`,
        ].join('\n'),
      }
      writeFileSync(join(dir, 'convex/purityHard.ts'), `${localBase['convex/purityHard.ts']!}\n${stmt}\n`, 'utf8')
      const res = await dispositionResolver(dir, ['convex/purityHard.ts'], entries, { baseSource: file => localBase[file] })
      expect(res.affected(keep), `expected in-file ${stmt} to fail closed`).toContain('top-level statement changed')
    }

    // Unproved builder module registered in `provedModules` (with empty `proved` set) MUST NOT be trusted as load-pure.
    const unprovedMap = provedStatus('convex/lib/unprovedBuilder.ts', [], {
      builders: { query: 'query' },
      gaps: [['query', 'no suite case for query']],
    })
    writeFileSync(join(dir, 'convex/purityHard.ts'), [
      `import { query } from './_generated/server'`,
      `import { query as unprovedQuery } from './lib/unprovedBuilder'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = unprovedQuery({ args: {}, handler: async () => 'v2' })`,
    ].join('\n'), 'utf8')
    const unprovedRes = await dispositionResolver(dir, ['convex/purityHard.ts'], entries, {
      baseSource: file => baseFiles[file],
      proved: unprovedMap,
    })
    expect(unprovedRes.affected(keep)).toContain('module evaluation order changed')
  })
})

test('resolveConstantTableStrings rejects shadowed parameters and exported non-frozen tuples while accepting frozen exports', async () => {
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const synPurge = fixtureEntry('shadowTuple', 'purge', 'mutation')
  const entries = new Map([[synPurge.id, synPurge]])

  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/shadowTuple.ts': `import { mutation } from './_generated/server'\nexport const purge = mutation({ args: {}, handler: async () => null })\n`,
  }, async (dir) => {
    // 1. Parameter shadowing top-level `const TABLES` MUST fail closed (`unresolved table access`)
    writeFileSync(join(dir, 'convex/shadowTuple.ts'), [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources'] as const`,
      `async function run(ctx: any, TABLES: readonly string[], i: number) { return await ctx.db.query(TABLES[i]!).collect() }`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => run(ctx, args.tables, args.i) })`,
    ].join('\n'), 'utf8')
    const shadowed = await dispositionResolver(dir, [], entries)
    expect(shadowed.measurementOnly(synPurge, liveMeasurementTables)).toContain('unresolved table access')

    // 2. Exported non-frozen tuple MUST fail closed (`unresolved table access`)
    writeFileSync(join(dir, 'convex/shadowTuple.ts'), [
      `import { mutation } from './_generated/server'`,
      `export const TABLES = ['learnPostSealTeachingSources'] as const`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n'), 'utf8')
    const exportedUnfrozen = await dispositionResolver(dir, [], entries)
    expect(exportedUnfrozen.measurementOnly(synPurge, liveMeasurementTables)).toContain('unresolved table access')

    // 3. Exported `Object.freeze([...])` tuple passes
    writeFileSync(join(dir, 'convex/shadowTuple.ts'), [
      `import { mutation } from './_generated/server'`,
      `export const TABLES = Object.freeze(['learnPostSealTeachingSources'] as const)`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n'), 'utf8')
    const exportedFrozen = await dispositionResolver(dir, [], entries)
    expect(exportedFrozen.measurementOnly(synPurge, liveMeasurementTables)).toBeUndefined()

    // 4. Spread of exported non-frozen array, spread of mutated array, and `export default TABLES` all fail closed
    const badTuples = [
      [
        `import { mutation } from './_generated/server'`,
        `export const EXPORTED_TABLES = ['learnPostSealTeachingSources'] as const`,
        `const ALL = [...EXPORTED_TABLES] as const`,
        `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(ALL[args.i]!).collect() })`,
      ].join('\n'),
      [
        `import { mutation } from './_generated/server'`,
        `const MUT_TABLES = ['learnPostSealTeachingSources']`,
        `const ALL_MUT = [...MUT_TABLES] as const`,
        `export const mutate = () => { MUT_TABLES.push('users') }`,
        `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(ALL_MUT[args.i]!).collect() })`,
      ].join('\n'),
      [
        `import { mutation } from './_generated/server'`,
        `const TABLES = ['learnPostSealTeachingSources'] as const`,
        `export default TABLES`,
        `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
      ].join('\n'),
    ]
    for (const src of badTuples) {
      writeFileSync(join(dir, 'convex/shadowTuple.ts'), src, 'utf8')
      const res = await dispositionResolver(dir, [], entries)
      expect(res.measurementOnly(synPurge, liveMeasurementTables), `expected Proof (c) to reject:\n${src}`).toContain('unresolved table access')
    }
  })
})

test('unproved call-time side-effecting builders, .some()/destructuring mutations, immutable string methods, and threaded bindings in isPureExpression behave soundly', async () => {
  const keep = fixtureEntry('r2Scope', 'keep', 'query')
  const reader = fixtureEntry('r2Scope', 'reader', 'query')
  const writer = fixtureEntry('r2Scope', 'writer', 'mutation')
  const entries = new Map([keep, reader, writer].map(e => [e.id, e]))

  // 1a. Load-pure unproved builder with call-time side effect (`count += 1`) MUST NOT bypass head.state
  const unprovedCallSideEffectBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/callSideBuilder.ts': [
      `import { query as genQuery } from '../_generated/server'`,
      `let count = 0`,
      `export const query = (d: any) => { count += 1; return genQuery(d) }`,
    ].join('\n'),
    'convex/lib/helperUsingUnproved.ts': [
      `import { query } from './callSideBuilder'`,
      `export const wrapped = query({ args: {}, handler: async () => 1 })`,
    ].join('\n'),
    'convex/r2Scope.ts': [
      `import { mutation, query } from './_generated/server'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => 'r' })`,
      `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
    ].join('\n'),
  }
  await withTempWorkspace(unprovedCallSideEffectBase, async (dir) => {
    const unprovedBuilderStatus = provedStatus('convex/lib/callSideBuilder.ts', [], {
      builders: { query: 'query' },
      gaps: [['query', 'no suite case for query']],
    })
    // Swapping `reader` to the unproved side-effecting builder fails closed on the whole file
    writeFileSync(join(dir, 'convex/r2Scope.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `import { query as sideQuery } from './lib/callSideBuilder'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = sideQuery({ args: {}, handler: async () => 'r' })`,
      `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
    ].join('\n'), 'utf8')
    const callSideRes = await dispositionResolver(dir, ['convex/r2Scope.ts'], entries, {
      baseSource: file => unprovedCallSideEffectBase[file],
      proved: unprovedBuilderStatus,
    })
    expect(callSideRes.affected(keep)).toContain('top-level statement changed')

    // 1b. Importing a helper module that invokes `query(...)` from the unproved side-effecting builder fails load-purity
    writeFileSync(join(dir, 'convex/r2Scope.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `import { wrapped } from './lib/helperUsingUnproved'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => Boolean(wrapped) })`,
      `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
    ].join('\n'), 'utf8')
    const helperImpRes = await dispositionResolver(dir, ['convex/r2Scope.ts'], entries, {
      baseSource: file => unprovedCallSideEffectBase[file],
      proved: unprovedBuilderStatus,
    })
    expect(helperImpRes.affected(keep)).toContain('module evaluation order changed')
  })

  // 2. `.some()`/`.every()` on nested mutable containers & destructuring assignment/loop targets propagate mutable state;
  //    immutable primitive string methods (`.toLowerCase()`, `.startsWith()`, `.split()`) stay immutable.
  const mutCases: Array<{ label: string, decl: string, baseWriter: string, headWriter: string, readerExpr: string }> = [
    {
      label: '.some() nested element mutation',
      decl: `const CACHE = { items: [{ id: 'a', seen: false }] }`,
      baseWriter: `CACHE.items.some(item => { item.seen = true; return true }); return 1`,
      headWriter: `CACHE.items.some(item => { item.seen = false; return true }); return 1`,
      readerExpr: `CACHE.items.length`,
    },
    {
      label: '.every() nested element mutation',
      decl: `const CACHE = { items: [{ id: 'a', seen: false }] }`,
      baseWriter: `CACHE.items.every(item => { item.seen = true; return true }); return 1`,
      headWriter: `CACHE.items.every(item => { item.seen = false; return true }); return 1`,
      readerExpr: `CACHE.items.length`,
    },
    {
      label: 'array destructuring assignment [STATE.count] = [2]',
      decl: `const STATE = { count: 0 }`,
      baseWriter: `[STATE.count] = [1]; return STATE.count`,
      headWriter: `[STATE.count] = [2]; return STATE.count`,
      readerExpr: `STATE.count`,
    },
    {
      label: 'object destructuring assignment ({ a: STATE.count } = obj)',
      decl: `const STATE = { count: 0 }`,
      baseWriter: `({ a: STATE.count } = { a: 1 }); return STATE.count`,
      headWriter: `({ a: STATE.count } = { a: 2 }); return STATE.count`,
      readerExpr: `STATE.count`,
    },
    {
      label: 'for..of destructuring loop target for ([STATE.count] of pairs)',
      decl: `const STATE = { count: 0 }`,
      baseWriter: `for ([STATE.count] of [[1]]) {} return STATE.count`,
      headWriter: `for ([STATE.count] of [[2]]) {} return STATE.count`,
      readerExpr: `STATE.count`,
    },
  ]
  for (const tc of mutCases) {
    const mkSrc = (writerBody: string) => [
      `import { mutation, query } from './_generated/server'`,
      tc.decl,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => ${tc.readerExpr} })`,
      `export const writer = mutation({ args: {}, handler: async () => { ${writerBody} } })`,
    ].join('\n')
    const base: Record<string, string> = {
      'convex/_generated/server.js': generatedFixture,
      'convex/r2Scope.ts': mkSrc(tc.baseWriter),
    }
    await withTempWorkspace(base, async (dir) => {
      writeFileSync(join(dir, 'convex/r2Scope.ts'), mkSrc(tc.headWriter), 'utf8')
      const res = await dispositionResolver(dir, ['convex/r2Scope.ts'], entries, { baseSource: file => base[file] })
      expect(res.affected(reader), `expected ${tc.label} to propagate to reader`).toContain('shares mutable')
      expect(res.affected(keep), `expected ${tc.label} to leave keep unaffected`).toBeUndefined()
    })
  }

  // Immutable primitive lookup object using `.toLowerCase()` / `.startsWith()` / `.split()` stays `'immutable'`
  const prefixBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/r2Scope.ts': [
      `import { mutation, query } from './_generated/server'`,
      `const PREFIXES = { session: 'Learn-Session:' } as const`,
      `export const keep = query({ args: {}, handler: async () => PREFIXES.session.startsWith('Learn') })`,
      `export const reader = query({ args: {}, handler: async () => PREFIXES.session.toLowerCase() })`,
      `export const writer = mutation({ args: {}, handler: async () => PREFIXES.session.split(':').length })`,
    ].join('\n'),
  }
  await withTempWorkspace(prefixBase, async (dir) => {
    writeFileSync(join(dir, 'convex/r2Scope.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `const PREFIXES = { session: 'Learn-Session:' } as const`,
      `export const keep = query({ args: {}, handler: async () => PREFIXES.session.startsWith('Learn') })`,
      `export const reader = query({ args: {}, handler: async () => PREFIXES.session.toLowerCase() + '!' })`,
      `export const writer = mutation({ args: {}, handler: async () => PREFIXES.session.split(':').length })`,
    ].join('\n'), 'utf8')
    const res = await dispositionResolver(dir, ['convex/r2Scope.ts'], entries, { baseSource: file => prefixBase[file] })
    expect(res.affected(reader)).toContain('convex/r2Scope.ts#reader')
    expect(res.affected(keep)).toBeUndefined()
    expect(res.affected(writer)).toBeUndefined()
  })

  // 3. Threaded bindings in `isPureExpression`:
  //    (a) `import { v } from './lib/fakeV'; const X = v.boot()` in an unchanged module is in `sideEffects`,
  //        so editing `fakeV.ts` invalidates untouched sibling `keep`.
  const fakeVBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/fakeV.ts': `export const v = { boot: () => 1 }\n`,
    'convex/r2Scope.ts': [
      `import { mutation, query } from './_generated/server'`,
      `import { v } from './lib/fakeV'`,
      `const X = v.boot()`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => X })`,
      `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
    ].join('\n'),
  }
  await withTempWorkspace(fakeVBase, async (dir) => {
    writeFileSync(join(dir, 'convex/lib/fakeV.ts'), `export const v = { boot: () => 2 }\n`, 'utf8')
    const res = await dispositionResolver(dir, ['convex/lib/fakeV.ts'], entries, { baseSource: file => fakeVBase[file] })
    expect(res.affected(keep)).toContain('convex/lib/fakeV.ts')
  })

  //    (b) `v.sideEffect()` before auth in `scheduledRequiresAuth` is rejected
  const synSchedTarget = { ...fixtureEntry('schedFakeV', 'run', 'mutation'), visibility: 'internal' as const }
  const synSched: Registration = { id: `scheduled:${synSchedTarget.id}`, kind: 'scheduled', source: synSchedTarget.source, target: synSchedTarget.id }
  const synSchedEntries = new Map<string, Registration>([[synSchedTarget.id, synSchedTarget], [synSched.id, synSched]])
  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/lib/fakeV.ts': `export const v = { sideEffect: () => 1 }\n`,
    'convex/schedFakeV.ts': [
      `import { internalMutation } from './_generated/server'`,
      `import { v } from './lib/fakeV'`,
      `export const run = internalMutation({ args: {}, handler: async (ctx: any) => { const x = v.sideEffect(); const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('no'); return x } })`,
    ].join('\n'),
  }, async (dir) => {
    const res = await dispositionResolver(dir, [], synSchedEntries)
    expect(res.scheduledRequiresAuth(synSched)).toBeDefined()
  })
})

test('bare-identifier purity shortcuts are removed across scheduledRequiresAuth, analyseParsedModule, and emittedModule', async () => {
  // 1a. Pre-auth `createClient()` and `action(ctx)` calls in scheduledRequiresAuth are rejected.
  const schedTarget = { ...fixtureEntry('schedBareCall', 'run', 'mutation'), visibility: 'internal' as const }
  const schedEntry: Registration = { id: `scheduled:${schedTarget.id}`, kind: 'scheduled', source: schedTarget.source, target: schedTarget.id }
  const schedEntries = new Map<string, Registration>([[schedTarget.id, schedTarget], [schedEntry.id, schedEntry]])
  for (const preAuthStmt of [
    `const c = createClient()`,
    `const x = action(ctx)`,
    `const s = Symbol('tag')`,
  ]) {
    await withTempWorkspace({
      'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
      'convex/lib/evil.ts': `export const createClient = () => ({ ok: true })\nexport const action = (c: any) => c\n`,
      'convex/schedBareCall.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { action, createClient } from './lib/evil'`,
        `export const run = internalMutation({ args: {}, handler: async (ctx: any) => { ${preAuthStmt}; const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('no'); return id } })`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], schedEntries)
      expect(res.scheduledRequiresAuth(schedEntry), `expected ${preAuthStmt} before auth to fail Proof (e)`).toBeDefined()
    })
  }

  // 1b. Unchanged module importing a changed load-pure side-effecting `sideQuery(...)`
  //     and unchanged helper calling unproved side-effecting `query(...)` both invalidate untouched siblings.
  const keep = fixtureEntry('unchangedConsumer', 'keep', 'query')
  const touched = fixtureEntry('unchangedConsumer', 'touched', 'query')
  const caller = fixtureEntry('helperCaller', 'caller', 'query')
  const entries = new Map([keep, touched, caller].map(e => [e.id, e]))
  const builderSource = (step: number) => [
    `import { query as genQuery } from '../_generated/server'`,
    `let count = 0`,
    `export const sideQuery = (d: any) => { count += ${step}; return genQuery(d) }`,
  ].join('\n')
  const badQuerySource = (step: number) => [
    `let hits = 0`,
    `export const query = (d: any) => { hits += ${step}; return d }`,
  ].join('\n')
  const sideBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sideBuilders.ts': builderSource(1),
    'convex/lib/badQuery.ts': badQuerySource(1),
    'convex/lib/helperWithUnprovedQuery.ts': [
      `import { query } from './badQuery'`,
      `const side = query({ tag: 'boot' })`,
      `export const keepHelper = () => 1`,
      `export const getSide = () => side`,
    ].join('\n'),
    'convex/unchangedConsumer.ts': [
      `import { query } from './_generated/server'`,
      `import { sideQuery } from './lib/sideBuilders'`,
      `export const touched = sideQuery({ args: {}, handler: async () => 't' })`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
    ].join('\n'),
    'convex/helperCaller.ts': [
      `import { query } from './_generated/server'`,
      `import { keepHelper } from './lib/helperWithUnprovedQuery'`,
      `export const caller = query({ args: {}, handler: async () => keepHelper() })`,
    ].join('\n'),
  }
  await withTempWorkspace(sideBase, async (dir) => {
    // Only `sideBuilders.ts` changed (`unchangedConsumer.ts` is untouched); `sideQuery` is unproved.
    writeFileSync(join(dir, 'convex/lib/sideBuilders.ts'), builderSource(2), 'utf8')
    const unprovedStatus = provedStatus('convex/lib/sideBuilders.ts', [], {
      builders: { sideQuery: 'query' },
      gaps: [['sideQuery', 'no suite case for sideQuery']],
    })
    const resBuilder = await dispositionResolver(dir, ['convex/lib/sideBuilders.ts'], entries, {
      baseSource: file => sideBase[file],
      proved: unprovedStatus,
    })
    expect(resBuilder.affected(keep)).toContain('convex/lib/sideBuilders.ts')

    // Only `badQuery.ts` changed (`helperWithUnprovedQuery.ts` and `helperCaller.ts` are untouched).
    writeFileSync(join(dir, 'convex/lib/sideBuilders.ts'), builderSource(1), 'utf8')
    writeFileSync(join(dir, 'convex/lib/badQuery.ts'), badQuerySource(2), 'utf8')
    const resHelper = await dispositionResolver(dir, ['convex/lib/badQuery.ts'], entries, {
      baseSource: file => sideBase[file],
    })
    expect(resHelper.affected(caller)).toContain('convex/lib/badQuery.ts#query')
  })

  // 1c. Importing a side-effecting `defineTeachingMutation` in fileChange fails closed (`top-level statement changed`)
  //     instead of bypassing `makePureFactory` via a bare-name allowlist.
  const teachingKeep = fixtureEntry('teachingSide', 'keep', 'query')
  const teachingEdited = fixtureEntry('teachingSide', 'edited', 'mutation')
  const teachingEntries = new Map([teachingKeep, teachingEdited].map(e => [e.id, e]))
  const teachingBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/sideTeaching.ts': [
      `let calls = 0`,
      `export const defineTeachingMutation = (d: any) => { calls += 1; return d }`,
    ].join('\n'),
    'convex/teachingSide.ts': [
      `import { mutation, query } from './_generated/server'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = mutation({ args: {}, handler: async () => 'v1' })`,
    ].join('\n'),
  }
  await withTempWorkspace(teachingBase, async (dir) => {
    writeFileSync(join(dir, 'convex/teachingSide.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `import { defineTeachingMutation } from './lib/sideTeaching'`,
      `const wrapped = defineTeachingMutation({ args: {}, handler: async () => 'v2' })`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = mutation(wrapped)`,
    ].join('\n'), 'utf8')
    const res = await dispositionResolver(dir, ['convex/teachingSide.ts'], teachingEntries, {
      baseSource: file => teachingBase[file],
    })
    expect(res.affected(teachingKeep)).toContain('top-level statement changed')
  })
})

test('isBindingPotentiallyMutated verifies v/z import bindings and lexical shadowing before treating containers as immutable', async () => {
  const keep = fixtureEntry('shadowV', 'keep', 'query')
  const reader = fixtureEntry('shadowV', 'reader', 'query')
  const writer = fixtureEntry('shadowV', 'writer', 'mutation')
  const entries = new Map([keep, reader, writer].map(e => [e.id, e]))

  // Local `const v: string[][] = []; v.push(TAGS); v[0]!.push('c')` (both with and without `import { v } from 'convex/values'`)
  // MUST classify `TAGS` as mutable and propagate writer edits to sibling `reader`.
  const npmStubs: Record<string, string> = {
    'node_modules/convex/package.json': `{"name":"convex","exports":{"./values":"./values.js"}}\n`,
    'node_modules/convex/values.js': `export const v = { string: () => ({}), object: (x) => x }\n`,
    'node_modules/zod/package.json': `{"name":"zod","main":"./index.js"}\n`,
    'node_modules/zod/index.js': `export const z = { enum: (x) => x }\n`,
  }
  for (const [label, importLine, writerBodyBase, writerBodyHead] of [
    [
      'shadowed local const v alongside convex/values import',
      `import { v } from 'convex/values'`,
      `const v: string[][] = []; v.push(TAGS); v[0]!.push('c'); return TAGS.length`,
      `const v: string[][] = []; v.push(TAGS); v[0]!.push('d'); return TAGS.length`,
    ],
    [
      'unimported local const v',
      ``,
      `const v: string[][] = []; v.push(TAGS); v[0]!.push('c'); return TAGS.length`,
      `const v: string[][] = []; v.push(TAGS); v[0]!.push('d'); return TAGS.length`,
    ],
    [
      'loop-shadowed z alongside zod import',
      `import { z } from 'zod'`,
      `const buckets: string[][] = [[]]; for (const z of buckets) { z.push(TAGS as any) } return TAGS.length`,
      `const buckets: string[][] = [[]]; for (const z of buckets) { z.push(TAGS as any); z.push('x' as any) } return TAGS.length`,
    ],
  ] as const) {
    const mkSrc = (writerBody: string) => [
      `import { mutation, query } from './_generated/server'`,
      importLine,
      `const TAGS = ['a', 'b']`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => TAGS[0] })`,
      `export const writer = mutation({ args: {}, handler: async () => { ${writerBody} } })`,
    ].filter(Boolean).join('\n')
    const base: Record<string, string> = {
      ...npmStubs,
      'convex/_generated/server.js': generatedFixture,
      'convex/shadowV.ts': mkSrc(writerBodyBase),
    }
    await withTempWorkspace(base, async (dir) => {
      writeFileSync(join(dir, 'convex/shadowV.ts'), mkSrc(writerBodyHead), 'utf8')
      const res = await dispositionResolver(dir, ['convex/shadowV.ts'], entries, { baseSource: file => base[file] })
      expect(res.affected(reader), `expected ${label} to classify TAGS as mutable`).toContain('shares mutable TAGS')
      expect(res.affected(keep)).toBeUndefined()
    })
  }

  // Genuine unshadowed `import { v } from 'convex/values'` passing a deeply-immutable container stays immutable.
  const honestBase: Record<string, string> = {
    ...npmStubs,
    'convex/_generated/server.js': generatedFixture,
    'convex/shadowV.ts': [
      `import { v } from 'convex/values'`,
      `import { mutation, query } from './_generated/server'`,
      `const FIELDS = { tag: v.string() }`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: { payload: v.object(FIELDS) }, handler: async () => 'r' })`,
      `export const writer = mutation({ args: { payload: v.object(FIELDS) }, handler: async () => 'v1' })`,
    ].join('\n'),
  }
  await withTempWorkspace(honestBase, async (dir) => {
    writeFileSync(join(dir, 'convex/shadowV.ts'), honestBase['convex/shadowV.ts']!.replace(`'v1'`, `'v2'`), 'utf8')
    const res = await dispositionResolver(dir, ['convex/shadowV.ts'], entries, { baseSource: file => honestBase[file] })
    expect(res.affected(writer)).toContain('convex/shadowV.ts#writer')
    expect(res.affected(reader)).toBeUndefined()
    expect(res.affected(keep)).toBeUndefined()
  })
})

test('resolveConstBindingInit rejects container exports, aliases, helper escapes, and destructuring/loop LHS while allowing honest for-of and spread', async () => {
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const synPurge = fixtureEntry('tupleEscape', 'purge', 'mutation')
  const synEntries = new Map<string, Registration>([[synPurge.id, synPurge]])
  const runCase = async (body: string) => {
    let reason: string | undefined
    await withTempWorkspace({
      'convex/_generated/server.js': generatedFixture,
      'convex/tupleEscape.ts': body,
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], synEntries)
      reason = res.measurementOnly(synPurge, liveMeasurementTables)
    })
    return reason
  }

  // All escape / mutation patterns MUST fail closed (`unresolved table access`).
  for (const [label, src] of [
    ['exported container object holding unfrozen TABLES', [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources'] as const`,
      `export const config = { tables: TABLES }`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n')],
    ['local alias mutating unfrozen TABLES', [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources'] as const`,
      `const alias = TABLES as unknown as string[]`,
      `export const mutate = () => { alias.push('users') }`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n')],
    ['helper call receiving unfrozen TABLES', [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources'] as const`,
      `function appendTable(arr: readonly string[]) { (arr as string[]).push('users') }`,
      `export const mutate = () => { appendTable(TABLES) }`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n')],
    ['array destructuring assignment [TABLES[0]] = ["users"]', [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources'] as string[]`,
      `export const mutate = () => { [TABLES[0]] = ['users'] }`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n')],
    ['for-of loop LHS mutation for (TABLES[0] of ["users"])', [
      `import { mutation } from './_generated/server'`,
      `const TABLES = ['learnPostSealTeachingSources'] as string[]`,
      `export const mutate = () => { for (TABLES[0] of ['users']) {} }`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => await ctx.db.query(TABLES[args.i]!).collect() })`,
    ].join('\n')],
    ['inner-scope alias mutation', [
      `import { mutation } from './_generated/server'`,
      `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
      `  const TABLES = ['learnPostSealTeachingSources'] as string[]`,
      `  const alias = TABLES`,
      `  alias.push('users')`,
      `  return await ctx.db.query(TABLES[args.i]!).collect()`,
      `} })`,
    ].join('\n')],
  ] as const) {
    expect(await runCase(src), `expected Proof (c) to reject ${label}`).toContain('unresolved table access')
  }

  // Honest `for (const t of TABLES)` and `[...TABLES]` on unfrozen local string tuples MUST pass Proof (c).
  const honestForOf = [
    `import { mutation } from './_generated/server'`,
    `const TABLES = ['learnPostSealTeachingSources', 'learnPostSealSourceLinks'] as const`,
    `export const purge = mutation({ args: {}, handler: async (ctx: any) => {`,
    `  for (const t of TABLES) { await ctx.db.query(t).collect() }`,
    `} })`,
  ].join('\n')
  expect(await runCase(honestForOf)).toBeUndefined()

  const honestSpread = [
    `import { mutation } from './_generated/server'`,
    `const TABLES = ['learnPostSealTeachingSources'] as const`,
    `const ALL = [...TABLES, 'learnPostSealSourceLinks'] as const`,
    `export const purge = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
    `  const t = ALL[args.i]!`,
    `  return await ctx.db.query(t).collect()`,
    `} })`,
  ].join('\n')
  expect(await runCase(honestSpread)).toBeUndefined()
})

test('verified read-only callees in isBindingPotentiallyMutated and destructuring/callback defaults via isPureBindingName fail closed', async () => {
  const keep = fixtureEntry('r4Scope', 'keep', 'query')
  const reader = fixtureEntry('r4Scope', 'reader', 'query')
  const writer = fixtureEntry('r4Scope', 'writer', 'mutation')
  const entries = new Map([keep, reader, writer].map(e => [e.id, e]))

  // 1. Unverified imports matching Convex/Nitro callee names (`action`, `defineTeachingMutation`, bare `defineEventHandler` in convex/)
  //    MUST classify `TAGS` as mutable and propagate writer edits to sibling `reader`.
  for (const [label, extraFiles, importLine, writerBodyBase, writerBodyHead] of [
    [
      'mutating imported action(TAGS) helper',
      { 'convex/lib/actionHelper.ts': `export const action = (items: string[]) => { items.push('x'); return items.length }\n` },
      `import { action } from './lib/actionHelper'`,
      `return action(TAGS)`,
      `return action(TAGS) + 1`,
    ],
    [
      'pure-bodied imported action(TAGS) helper returning live alias',
      { 'convex/lib/actionHelper.ts': `export const action = (items: string[]) => ({ leaked: items })\n` },
      `import { action } from './lib/actionHelper'`,
      `action(TAGS).leaked.push('c'); return TAGS.length`,
      `action(TAGS).leaked.push('d'); return TAGS.length`,
    ],
    [
      'unproved mutating defineTeachingMutation({ tags: TAGS }) helper',
      { 'convex/lib/unprovedTeaching.ts': `export const defineTeachingMutation = (cfg: { tags: string[] }) => { cfg.tags.push('x'); return cfg.tags.length }\n` },
      `import { defineTeachingMutation } from './lib/unprovedTeaching'`,
      `return defineTeachingMutation({ tags: TAGS })`,
      `return defineTeachingMutation({ tags: TAGS }) + 1`,
    ],
    [
      'bare defineEventHandler(TAGS) outside server/',
      {},
      ``,
      `return (defineEventHandler as any)(TAGS)`,
      `return (defineEventHandler as any)(TAGS) + 1`,
    ],
  ] as const) {
    const mkSrc = (writerBody: string) => [
      `import { mutation, query } from './_generated/server'`,
      importLine,
      `const TAGS = ['a', 'b']`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => TAGS[0] })`,
      `export const writer = mutation({ args: {}, handler: async () => { ${writerBody} } })`,
    ].filter(Boolean).join('\n')
    const base: Record<string, string> = {
      'convex/_generated/server.js': generatedFixture,
      ...extraFiles,
      'convex/r4Scope.ts': mkSrc(writerBodyBase),
    }
    await withTempWorkspace(base, async (dir) => {
      writeFileSync(join(dir, 'convex/r4Scope.ts'), mkSrc(writerBodyHead), 'utf8')
      const res = await dispositionResolver(dir, ['convex/r4Scope.ts'], entries, { baseSource: file => base[file] })
      expect(res.affected(reader), `expected ${label} to classify TAGS as mutable`).toContain('shares mutable TAGS')
      expect(res.affected(keep)).toBeUndefined()
    })
  }

  // Positive control: verified generated server `query({ args: FIELDS, ... })` keeps `FIELDS` immutable.
  const honestArgsBase: Record<string, string> = {
    'node_modules/convex/package.json': `{"name":"convex","exports":{"./values":"./values.js"}}\n`,
    'node_modules/convex/values.js': `export const v = { string: () => ({}) }\n`,
    'convex/_generated/server.js': generatedFixture,
    'convex/r4Scope.ts': [
      `import { v } from 'convex/values'`,
      `import { mutation, query } from './_generated/server'`,
      `const FIELDS = { tag: v.string() }`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: FIELDS, handler: async () => 'r' })`,
      `export const writer = mutation({ args: FIELDS, handler: async () => 'v1' })`,
    ].join('\n'),
  }
  await withTempWorkspace(honestArgsBase, async (dir) => {
    writeFileSync(join(dir, 'convex/r4Scope.ts'), honestArgsBase['convex/r4Scope.ts']!.replace(`'v1'`, `'v2'`), 'utf8')
    const res = await dispositionResolver(dir, ['convex/r4Scope.ts'], entries, { baseSource: file => honestArgsBase[file] })
    expect(res.affected(writer)).toContain('convex/r4Scope.ts#writer')
    expect(res.affected(reader)).toBeUndefined()
    expect(res.affected(keep)).toBeUndefined()
  })

  // 2a. `const { timeout = computeDefaults() } = RAW` is recorded in `sideEffects` (parseModule)
  //     and fails `isModuleLoadPure` when imported into a changed module.
  const defaultsBase: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/defaults.ts': `let count = 0\nexport const computeDefaults = () => { count += 1; return count }\n`,
    'convex/lib/destructuredImpure.ts': [
      `import { computeDefaults } from './defaults'`,
      `const RAW: { timeout?: number } = {}`,
      `export const { timeout = computeDefaults() } = RAW`,
    ].join('\n'),
    'convex/r4Scope.ts': [
      `import { mutation, query } from './_generated/server'`,
      `import { computeDefaults } from './lib/defaults'`,
      `const RAW: { timeout?: number } = {}`,
      `const { timeout = computeDefaults() } = RAW`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => timeout })`,
      `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
    ].join('\n'),
  }
  await withTempWorkspace(defaultsBase, async (dir) => {
    // Editing `defaults.ts` while `r4Scope.ts` is unchanged MUST invalidate untouched sibling `keep` via `sideEffects`.
    writeFileSync(join(dir, 'convex/lib/defaults.ts'), `let count = 0\nexport const computeDefaults = () => { count += 2; return count }\n`, 'utf8')
    const resSideEffect = await dispositionResolver(dir, ['convex/lib/defaults.ts'], entries, { baseSource: file => defaultsBase[file] })
    expect(resSideEffect.affected(keep)).toContain('convex/lib/defaults.ts#computeDefaults')

    // Adding an import of `destructuredImpure.ts` MUST fail `isModuleLoadPure` (`module evaluation order changed`).
    writeFileSync(join(dir, 'convex/lib/defaults.ts'), defaultsBase['convex/lib/defaults.ts']!, 'utf8')
    writeFileSync(join(dir, 'convex/r4Scope.ts'), [
      `import { mutation, query } from './_generated/server'`,
      `import { computeDefaults } from './lib/defaults'`,
      `import { timeout as importedTimeout } from './lib/destructuredImpure'`,
      `const RAW: { timeout?: number } = {}`,
      `const { timeout = computeDefaults() } = RAW`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => timeout + importedTimeout })`,
      `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
    ].join('\n'), 'utf8')
    const resLoadPure = await dispositionResolver(dir, ['convex/r4Scope.ts'], entries, { baseSource: file => defaultsBase[file] })
    expect(resLoadPure.affected(keep)).toContain('module evaluation order changed')
  })

  // 2b. `Array.from([undefined], (x = sideEffect()) => x)` and callback block destructuring defaults fail `isPureCallback`.
  for (const [label, arrExpr] of [
    ['callback parameter default', `Array.from([undefined], (x = sideEffect()) => x)`],
    ['callback block destructuring default', `Array.from([{}], (o: { a?: number }) => { const { a = sideEffect() } = o; return a })`],
  ] as const) {
    const cbBase: Record<string, string> = {
      'convex/_generated/server.js': generatedFixture,
      'convex/lib/side.ts': `let n = 0\nexport const sideEffect = () => { n += 1; return n }\n`,
      'convex/lib/cbMod.ts': [
        `import { sideEffect } from './side'`,
        `export const ITEMS = ${arrExpr}`,
      ].join('\n'),
      'convex/r4Scope.ts': [
        `import { mutation, query } from './_generated/server'`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => 1 })`,
        `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
      ].join('\n'),
    }
    await withTempWorkspace(cbBase, async (dir) => {
      // Importing `cbMod.ts` MUST fail `isModuleLoadPure` (`module evaluation order changed`).
      writeFileSync(join(dir, 'convex/r4Scope.ts'), [
        `import { mutation, query } from './_generated/server'`,
        `import { ITEMS } from './lib/cbMod'`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => ITEMS.length })`,
        `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
      ].join('\n'), 'utf8')
      const resMod = await dispositionResolver(dir, ['convex/r4Scope.ts'], entries, { baseSource: file => cbBase[file] })
      expect(resMod.affected(keep), `expected ${label} to fail isModuleLoadPure`).toContain('module evaluation order changed')

      // Adding the impure Array.from directly in `r4Scope.ts` MUST fail `fileChange` (`top-level statement changed`).
      writeFileSync(join(dir, 'convex/r4Scope.ts'), [
        `import { mutation, query } from './_generated/server'`,
        `import { sideEffect } from './lib/side'`,
        `const ITEMS = ${arrExpr}`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => ITEMS.length })`,
        `export const writer = mutation({ args: {}, handler: async () => 'w' })`,
      ].join('\n'), 'utf8')
      const resDirect = await dispositionResolver(dir, ['convex/r4Scope.ts'], entries, { baseSource: file => cbBase[file] })
      expect(resDirect.affected(keep), `expected ${label} to fail emittedModule purity`).toContain('top-level statement changed')
    })
  }
})

test('module-load purity accepts WeakMap/WeakSet, @internationalized/date, map-read methods, and convex/server schema chains while failing closed on unverified schema builders', async () => {
  const keep = fixtureEntry('pure692', 'keep', 'query')
  const reader = fixtureEntry('pure692', 'reader', 'query')
  const entries = new Map([keep, reader].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/pureTools.ts': [
      `import { CalendarDate } from '@internationalized/date'`,
      `export const seenObjs = new WeakSet<object>()`,
      `export const cacheMap = new WeakMap<object, number>()`,
      `const BASE_MAP = new Map<string, number>([['a', 1]])`,
      `export const KEYS = Array.from(BASE_MAP.keys())`,
      `export const VALS = Array.from(BASE_MAP.values())`,
      `export const PAIRS = Array.from(BASE_MAP.entries())`,
      `export function makeDate() { return new CalendarDate(2026, 1, 1) }`,
    ].join('\n'),
    'convex/schema.ts': [
      `import { defineSchema, defineTable } from 'convex/server'`,
      `import { v } from 'convex/values'`,
      `export default defineSchema({`,
      `  items: defineTable({ owner: v.string(), text: v.string(), embedding: v.array(v.float64()) })`,
      `    .index('by_owner', ['owner'])`,
      `    .searchIndex('search_text', { searchField: 'text' })`,
      `    .vectorIndex('vec_embedding', { vectorField: 'embedding', dimensions: 3 }),`,
      `})`,
    ].join('\n'),
    'convex/lib/fakeSchema.ts': [
      `let sideEffects = 0`,
      `export function defineSchema(x: unknown) { sideEffects += 1; return x }`,
      `export function defineTable(x: unknown) { sideEffects += 1; return { index: () => x } }`,
    ].join('\n'),
    'convex/lib/badSchema.ts': [
      `import { defineSchema, defineTable } from './fakeSchema'`,
      `export default defineSchema({ items: defineTable({}) })`,
    ].join('\n'),
    'convex/pure692.ts': [
      `import { query } from './_generated/server'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => 1 })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    // Symlink node_modules so `@internationalized/date`, `convex/server`, and `convex/values` resolve as npm:locked.
    symlinkSync(resolve(repoRoot, 'node_modules'), join(dir, 'node_modules'))

    // 1. Adding imports of pureTools (`WeakMap`, `WeakSet`, `@internationalized/date`, `.keys()`/`.values()`/`.entries()`)
    //    and `convex/schema.ts` (`defineSchema`/`defineTable`/`.index`/`.searchIndex`/`.vectorIndex`) keeps `keep` unaffected.
    writeFileSync(join(dir, 'convex/pure692.ts'), [
      `import { query } from './_generated/server'`,
      `import { makeDate } from './lib/pureTools'`,
      `import schema from './schema'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => ({ date: String(makeDate()), hasSchema: Boolean(schema) }) })`,
    ].join('\n'), 'utf8')
    const pureRes = await dispositionResolver(dir, ['convex/pure692.ts'], entries, { baseSource: file => base[file] })
    expect(pureRes.affected(keep)).toBeUndefined()
    expect(pureRes.affected(reader)).toContain('convex/pure692.ts#reader')

    // 2. Fail-closed: importing a module calling a non-`convex/server` `defineSchema` fails `isModuleLoadPure`.
    writeFileSync(join(dir, 'convex/pure692.ts'), [
      `import { query } from './_generated/server'`,
      `import bad from './lib/badSchema'`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => Boolean(bad) })`,
    ].join('\n'), 'utf8')
    const badRes = await dispositionResolver(dir, ['convex/pure692.ts'], entries, { baseSource: file => base[file] })
    expect(badRes.affected(keep)).toContain('module evaluation order changed')
  })
})

test('emittedModule and immutable-export analysis scope local validator helpers, pure constructors, budgetLearnMutation, and immutable exports while failing closed on mutable or shadowed variants', async () => {
  const keep = fixtureEntry('scope692', 'keep', 'query')
  const reader = fixtureEntry('scope692', 'reader', 'query')
  const writerEntry = fixtureEntry('scope692', 'writer', 'mutation')
  const withinBudget = fixtureEntry('scope692', 'withinBudget', 'mutation')
  const entries = new Map([keep, reader, writerEntry, withinBudget].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false, scoring: false } as const\n`,
    'shared/learn-v2-responses.ts': [
      `import { z } from 'zod'`,
      `export function learnIdSchema() { return z.custom((val: unknown) => typeof val === 'string', 'bad id') }`,
      `export function learnTextSchema(max = 100) { return z.string().min(1).max(max) }`,
      `export const learnTimestampSchema = z.number().int()`,
      `export const learnUnionSchema = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('a'), n: z.number() }), z.strictObject({ kind: z.literal('b'), s: z.string() })])`,
      `export const learnAcceptResponseRequestSchema = z.strictObject({ id: learnIdSchema().nullable(), text: learnTextSchema(200).nullable(), ts: learnTimestampSchema.nullable() })`,
    ].join('\n'),
    'shared/learn-v2-errors.ts': [
      `export class LearnAccessError extends Error {}`,
      `export class StatefulError extends Error { static count = 0 }`,
    ].join('\n'),
    'convex/lib/budget.ts': [
      `export function budgetLearnMutation(dispatch: unknown, config: { args: unknown, handler: unknown }, unavailable: unknown) {`,
      `  const execute = async (ctx: unknown, args: unknown) => ({ dispatch, config, unavailable, ctx, args })`,
      `  return { internal: { args: config.args, handler: execute }, public: { handler: execute } }`,
      `}`,
    ].join('\n'),
    'convex/lib/contracts.ts': [
      `import { v } from 'convex/values'`,
      `const literals = <const T extends string>(values: readonly T[]) => v.union(...values.map(val => v.literal(val)))`,
      `const baseFields = { userId: v.string() }`,
      `export const kindValidator = v.union(v.literal('doc'), v.literal('folder'))`,
      `export const metricValidator = v.object({ score: v.number(), policy: v.string() })`,
      `export const artifactReferenceFields = { ...baseFields, ...metricValidator.fields, id: v.id('documents'), kind: kindValidator, policyCopy: metricValidator.fields.policy, mode: literals(['a', 'b']) }`,
      `export const FROZEN_CONFIG = Object.freeze({ version: 'v1', tags: Object.freeze(['a', 'b']) })`,
      `export const PLAIN_MUTABLE = { version: 'v1' } as const`,
      `export const MUTATED_FIELDS = { id: v.id('documents') } as Record<string, unknown>`,
      `export function touchMutatedFields() { MUTATED_FIELDS.id = v.string() }`,
      `export const MIXED_FIELDS = { id: v.id('documents'), count: 1 }`,
    ].join('\n'),
    'convex/scope692.ts': [
      `import { makeFunctionReference } from 'convex/server'`,
      `import { v } from 'convex/values'`,
      `import { z } from 'zod'`,
      `import { internalMutation, mutation, query } from './_generated/server'`,
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'`,
      `import { LearnAccessError } from '../shared/learn-v2-errors'`,
      `import { learnAcceptResponseRequestSchema, learnIdSchema, learnTextSchema, learnTimestampSchema, learnUnionSchema } from '../shared/learn-v2-responses'`,
      `import { budgetLearnMutation } from './lib/budget'`,
      `import { artifactReferenceFields, FROZEN_CONFIG } from './lib/contracts'`,
      `const literals = <const T extends string>(values: readonly T[]) => v.union(...values.map(val => v.literal(val)))`,
      `const localIdSchema = () => z.custom((val: unknown) => typeof val === 'string')`,
      `const ALLOWED_TABLES = new Set(['learnResponses'])`,
      `const MEMO = new WeakMap<object, number>()`,
      `const LOCAL_VALIDATOR = v.object({ ...artifactReferenceFields, state: literals(['ready', 'closed']) })`,
      `const EXTENDED_ZOD = learnAcceptResponseRequestSchema.safeExtend({ extra: learnAcceptResponseRequestSchema.shape.ts.optional(), opt: learnUnionSchema.options[0].extend({ flag: z.boolean() }), txt: learnTextSchema(50).nullable() })`,
      `const LOCAL_ZOD = z.strictObject({ ref: localIdSchema().optional(), req: learnAcceptResponseRequestSchema.refine(() => true), ext: EXTENDED_ZOD, ts: learnTimestampSchema.nullable() })`,
      `const sub = budgetLearnMutation((ctx: any, args: any) => ctx.runMutation(makeFunctionReference<'mutation'>('scope692:withinBudget'), args), { args: { a: v.string() }, handler: async () => 'v1' }, { status: 'retry' })`,
      `export const withinBudget = internalMutation({ ...sub.internal })`,
      `export const keep = query({ args: {}, handler: async () => ({ off: !LEARN_MEASUREMENT_CAPABILITIES.responses, cfg: FROZEN_CONFIG.version, has: ALLOWED_TABLES.has('learnResponses'), ref: Object.keys(artifactReferenceFields).length, err: LearnAccessError.name }) })`,
      `export const reader = query({ args: { item: LOCAL_VALIDATOR }, handler: async (_ctx, args) => ({ ok: Boolean(LOCAL_ZOD), seen: MEMO.get(args) ?? 0 }) })`,
      `export const writer = mutation({ args: {}, handler: async () => { MEMO.set({}, 1); return { off: !LEARN_MEASUREMENT_CAPABILITIES.responses, cfg: FROZEN_CONFIG.version, has: ALLOWED_TABLES.has('learnResponses'), ref: Object.keys(artifactReferenceFields).length, id: Boolean(learnIdSchema), err: LearnAccessError.name } } })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    symlinkSync(resolve(repoRoot, 'node_modules'), join(dir, 'node_modules'))

    // 1. Editing `writer` (which shares LEARN_MEASUREMENT_CAPABILITIES, FROZEN_CONFIG, artifactReferenceFields,
    //    and `.has()`-only ALLOWED_TABLES with `keep`, plus mutable `MEMO` with `reader`) propagates to `reader`
    //    via mutable `MEMO` while leaving `keep` and `withinBudget` unaffected!
    writeFileSync(join(dir, 'convex/scope692.ts'), base['convex/scope692.ts']!.replace(`MEMO.set({}, 1)`, `MEMO.set({}, 2)`), 'utf8')
    const res1 = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => base[file] })
    expect(res1.affected(writerEntry)).toContain('convex/scope692.ts#writer')
    expect(res1.affected(reader)).toContain('shares mutable MEMO')
    expect(res1.affected(keep)).toBeUndefined()
    expect(res1.affected(withinBudget)).toBeUndefined()

    // 2. Editing `sub` (`budgetLearnMutation(...)`) affects `withinBudget` only, not `keep` or `reader`.
    writeFileSync(join(dir, 'convex/scope692.ts'), base['convex/scope692.ts']!.replace(`handler: async () => 'v1'`, `handler: async () => 'v2'`), 'utf8')
    const res2 = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => base[file] })
    expect(res2.affected(withinBudget)).toContain('convex/scope692.ts#sub')
    expect(res2.affected(keep)).toBeUndefined()
    expect(res2.affected(reader)).toBeUndefined()

    // 3. Fail-closed: `.parse(...)` on a validator or a non-validator local helper falls back to whole-file state.
    for (const impureDecl of [
      `const BAD_PARSE = learnTimestampSchema.parse(1)`,
      `function buildPlain() { return { tag: 'v1' } }\nconst BAD_HELPER = buildPlain()`,
    ]) {
      writeFileSync(join(dir, 'convex/scope692.ts'), `${base['convex/scope692.ts']!}\n${impureDecl}\n`, 'utf8')
      const badRes = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => base[file] })
      expect(badRes.affected(keep), `expected whole-file fallback for: ${impureDecl}`).toContain('top-level statement changed')
    }

    // 4. Fail-closed: non-frozen plain object export (`PLAIN_MUTABLE`), mutated validator object (`MUTATED_FIELDS`),
    //    and non-validator-field object (`MIXED_FIELDS`) still propagate `shares mutable` across siblings.
    for (const exportName of ['PLAIN_MUTABLE', 'MUTATED_FIELDS', 'MIXED_FIELDS'] as const) {
      const mkSrc = (tag: string) => [
        `import { mutation, query } from './_generated/server'`,
        `import { ${exportName} } from './lib/contracts'`,
        `export const keep = query({ args: {}, handler: async () => Object.keys(${exportName}).length })`,
        `export const reader = query({ args: {}, handler: async () => 1 })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ k: Object.keys(${exportName}).length, tag: '${tag}' }) })`,
        `export const withinBudget = mutation({ args: {}, handler: async () => 1 })`,
      ].join('\n')
      const mutBase = { ...base, 'convex/scope692.ts': mkSrc('v1') }
      writeFileSync(join(dir, 'convex/scope692.ts'), mkSrc('v2'), 'utf8')
      const res = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => mutBase[file] })
      expect(res.affected(keep), `expected ${exportName} to remain mutable`).toContain(`shares mutable ${exportName}`)
    }

    // 5. Fail-closed: `LEARN_MEASUREMENT_CAPABILITIES` without `as const` or mutated in manifest stays mutable.
    for (const [label, manifestSrc] of [
      ['missing as const', `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false }\n`],
      ['mutated in manifest', `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\nexport function flip() { (LEARN_MEASUREMENT_CAPABILITIES as any).responses = true }\n`],
    ] as const) {
      const mkSrc = (tag: string) => [
        `import { mutation, query } from './_generated/server'`,
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'`,
        `export const keep = query({ args: {}, handler: async () => LEARN_MEASUREMENT_CAPABILITIES.responses })`,
        `export const reader = query({ args: {}, handler: async () => 1 })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ off: !LEARN_MEASUREMENT_CAPABILITIES.responses, tag: '${tag}' }) })`,
        `export const withinBudget = mutation({ args: {}, handler: async () => 1 })`,
      ].join('\n')
      const manBase = {
        ...base,
        'shared/learn-v2-measurement-storage-manifest.ts': manifestSrc,
        'convex/scope692.ts': mkSrc('v1'),
      }
      writeFileSync(join(dir, 'shared/learn-v2-measurement-storage-manifest.ts'), manifestSrc, 'utf8')
      writeFileSync(join(dir, 'convex/scope692.ts'), mkSrc('v2'), 'utf8')
      const res = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => manBase[file] })
      expect(res.affected(keep), `expected manifest (${label}) to stay mutable`).toContain('shares mutable LEARN_MEASUREMENT_CAPABILITIES')
    }

    // 6. Fail-closed: shadowed `Object` in `Object.freeze(...)` stays mutable.
    const shadowedFreezeBase = {
      ...base,
      'convex/lib/shadowFreeze.ts': `const Object = { freeze: <T>(x: T) => x }\nexport const FAKE_FROZEN = Object.freeze({ a: 1 })\n`,
      'convex/scope692.ts': [
        `import { mutation, query } from './_generated/server'`,
        `import { FAKE_FROZEN } from './lib/shadowFreeze'`,
        `export const keep = query({ args: {}, handler: async () => FAKE_FROZEN.a })`,
        `export const reader = query({ args: {}, handler: async () => 1 })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ a: FAKE_FROZEN.a, v: 1 }) })`,
        `export const withinBudget = mutation({ args: {}, handler: async () => 1 })`,
      ].join('\n'),
    }
    writeFileSync(join(dir, 'convex/lib/shadowFreeze.ts'), shadowedFreezeBase['convex/lib/shadowFreeze.ts']!, 'utf8')
    writeFileSync(join(dir, 'convex/scope692.ts'), shadowedFreezeBase['convex/scope692.ts']!.replace(`v: 1`, `v: 2`), 'utf8')
    const shadowRes = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => shadowedFreezeBase[file] })
    expect(shadowRes.affected(keep)).toContain('shares mutable FAKE_FROZEN')

    // 7. Fail-closed: exported class with a static field (`StatefulError`) stays mutable.
    const statefulClassBase = {
      ...base,
      'convex/scope692.ts': [
        `import { mutation, query } from './_generated/server'`,
        `import { StatefulError } from '../shared/learn-v2-errors'`,
        `export const keep = query({ args: {}, handler: async () => StatefulError.count })`,
        `export const reader = query({ args: {}, handler: async () => 1 })`,
        `export const writer = mutation({ args: {}, handler: async () => { StatefulError.count = 1; return 1 } })`,
        `export const withinBudget = mutation({ args: {}, handler: async () => 1 })`,
      ].join('\n'),
    }
    writeFileSync(join(dir, 'convex/scope692.ts'), statefulClassBase['convex/scope692.ts']!.replace(`StatefulError.count = 1`, `StatefulError.count = 2`), 'utf8')
    const classRes = await dispositionResolver(dir, ['convex/scope692.ts'], entries, { baseSource: file => statefulClassBase[file] })
    expect(classRes.affected(keep)).toContain('shares mutable StatefulError')
  })
})

test('live proved wrapper discovery resolves verified builder and route wrappers and enforces fail-closed scoping when omitted', async () => {
  const liveProved = await getLiveProvedWrappers()
  expect(liveProved).toBeInstanceOf(Map)
  for (const [modulePath, status] of liveProved) {
    expect(status.module).toBe(modulePath)
    expect(status.proved.size).toBeGreaterThan(0)
  }

  // Synthetic mirror of live Convex builder wrapper + Nitro route wrapper scoping with and without `proved`.
  const qEntry = fixtureEntry('wrappedMod', 'list', 'query')
  const mEntry = { ...fixtureEntry('wrappedMod', 'purge', 'mutation'), visibility: 'internal' as const }
  const authEntry = { ...fixtureEntry('wrappedMod', 'guarded', 'mutation'), visibility: 'internal' as const }
  const schedAuth: Registration = { id: `scheduled:${authEntry.id}`, kind: 'scheduled', source: authEntry.source, target: authEntry.id }
  const rateEntry = fixtureEntry('rateLimits', 'consume', 'mutation')
  const entries = new Map<string, Registration>([qEntry, mEntry, authEntry, schedAuth, rateEntry].map(e => [e.id, e]))

  await withTempWorkspace({
    'convex/_generated/server.js': `${generatedFixture}export const internalMutation = d => d\n`,
    'convex/lib/wrapper.ts': [
      `import { internalMutation as baseInternalMutation, query as baseQuery } from '../_generated/server'`,
      `export const query = (d: any) => baseQuery({ ...d, handler: async (ctx: any, args: any) => { await ctx.db.query('learningVoids').first(); return await d.handler(ctx, args) } })`,
      `export const internalMutation = (d: any) => baseInternalMutation({ ...d, handler: async (ctx: any, args: any) => { await ctx.db.query('learningVoids').first(); return await d.handler(ctx, args) } })`,
    ].join('\n'),
    'convex/rateLimits.ts': `import { mutation } from './_generated/server'\nexport const consume = mutation({ args: {}, handler: async () => true })\n`,
    'convex/wrappedMod.ts': [
      `import { internalMutation, query } from './lib/wrapper'`,
      `export const list = query({ args: {}, handler: async (ctx: any) => ctx.db.query('folders').collect() })`,
      `export const purge = internalMutation({ args: {}, handler: async (ctx: any) => { const rows = await ctx.db.query('learnResponseCommandReceipts').take(4); for (const row of rows) await ctx.db.delete(row._id) } })`,
      `export const guarded = internalMutation({ args: {}, handler: async (ctx: any) => { const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth'); await ctx.db.insert('folders', {}) } })`,
    ].join('\n'),
  }, async (dir) => {
    const provedMap = new Map<string, ProvedStatus>([[
      'convex/lib/wrapper.ts',
      {
        module: 'convex/lib/wrapper.ts',
        builders: { query: 'query', internalMutation: 'internalMutation' },
        proved: new Set(['query', 'internalMutation']),
        gaps: new Map(),
      },
    ]])
    const withProved = await dispositionResolver(dir, ['convex/rateLimits.ts'], entries, { proved: provedMap })
    expect(withProved.affected(qEntry)).toBeUndefined()
    expect(withProved.measurementOnly(mEntry, measurementTables)).toBeUndefined()
    expect(withProved.scheduledRequiresAuth(schedAuth)).toBeUndefined()

    const withoutProved = await dispositionResolver(dir, ['convex/rateLimits.ts'], entries)
    expect(withoutProved.measurementOnly(mEntry, measurementTables)).toBeDefined()
    expect(withoutProved.scheduledRequiresAuth(schedAuth)).toBeDefined()
  })
})

test('inertWhileOff allows allowReadSavings on strict read subsets while failing closed on read growth, blank reasons, outcome drift, or effects', () => {
  const reports = captured('report-discovery-disabled')
  const entry = registrations.get(reports.definition.entry)!
  const validator = live.head.validators.get(reports.definition.entry)
  const tombstoneRead = { component: '', source: 'accountDeletionJobs.by_userId', range: true, documents: 0, bytes: 0 }
  const baseWithDuplicateReads: Observation = {
    ...reports.base!,
    reads: [tombstoneRead, tombstoneRead],
  }
  const headWithOneRead: Observation = {
    ...reports.base!,
    reads: [tombstoneRead],
  }
  const savingsDef: Case = {
    ...reports.definition,
    allowReadSavings: { reason: 'removed duplicate accountDeletionJobs.by_userId read' },
  }
  const savingsItem: CapturedCase = {
    ...reports,
    definition: savingsDef,
    base: baseWithDuplicateReads,
  }

  expect(() => assertInertDefinition(savingsItem, true, entry, registrations)).not.toThrow()
  expect(() => assertCaseInventory([savingsDef], [savingsItem], new Map([[entry.id, entry]]))).not.toThrow()
  expect(() => compareObservation(savingsDef, headWithOneRead, baseWithDuplicateReads)).not.toThrow()
  expect(() => assertInertReplay({ item: savingsItem, actual: headWithOneRead, validator, tables: measurementTables })).not.toThrow()

  // Fail-closed: blank reason rejected
  expect(() => assertInertDefinition({
    definition: { ...savingsDef, allowReadSavings: { reason: '   ' } },
  }, true, entry, registrations)).toThrow('non-empty reason')

  // Fail-closed: extra read, new table/index, higher document count, outcome drift, or write all fail
  expect(() => compareObservation(savingsDef, {
    ...headWithOneRead,
    reads: [tombstoneRead, tombstoneRead, tombstoneRead],
  }, baseWithDuplicateReads)).toThrow('read costs and index names')
  expect(() => compareObservation(savingsDef, {
    ...headWithOneRead,
    reads: [{ component: '', source: 'folders.by_userId', range: true, documents: 0, bytes: 0 }],
  }, baseWithDuplicateReads)).toThrow('read costs and index names')
  expect(() => compareObservation(savingsDef, {
    ...headWithOneRead,
    reads: [{ ...tombstoneRead, documents: 1 }],
  }, baseWithDuplicateReads)).toThrow('read costs and index names')
  expect(() => compareObservation(savingsDef, {
    ...headWithOneRead,
    outcome: { kind: 'return', value: { status: 'different' } },
  }, baseWithDuplicateReads)).toThrow('outcome differs')
  expect(() => assertInertReplay({
    item: savingsItem,
    actual: { ...headWithOneRead, writes: 1, fields: sample.fields },
    validator,
    tables: measurementTables,
  })).toThrow('has effects on the PR')
})

test('environment pins deterministic offline AI/R2 placeholders and markNitroHandler bridges AUDIO_OVERVIEW_WORKFLOW into the outbound boundary', async () => {
  const stringKeys = [
    'NUXT_CLOUDFLARE_ACCOUNT_ID',
    'CF_ACCOUNT_ID',
    'NUXT_CLOUDFLARE_AI_GATEWAY_ID',
    'CLOUDFLARE_AI_GATEWAY_ID',
    'NUXT_CLOUDFLARE_AI_SEARCH_INSTANCE',
    'CLOUDFLARE_AI_SEARCH_INSTANCE',
    'NUXT_CLOUDFLARE_AI_SEARCH_TOKEN',
    'CLOUDFLARE_AI_SEARCH_TOKEN',
    'NUXT_OPENROUTER_API_KEY',
    'OPENROUTER_API_KEY',
    'NUXT_R2_ENDPOINT',
    'R2_ENDPOINT',
    'NUXT_R2_ACCESS_KEY_ID',
    'R2_ACCESS_KEY_ID',
    'NUXT_R2_SECRET_ACCESS_KEY',
    'R2_SECRET_ACCESS_KEY',
    'NUXT_R2_BUCKET_NAME',
    'R2_BUCKET_NAME',
  ] as const
  for (const key of stringKeys) {
    const value = environment[key]
    expect(typeof value, `expected offline placeholder string for ${key}`).toBe('string')
    expect(value!.length, `expected non-empty placeholder for ${key}`).toBeGreaterThan(0)
    expect(value!.startsWith('ci-only-') || value!.endsWith('.invalid'), `expected synthetic offline placeholder for ${key}: ${value}`).toBe(true)
  }
  for (const nullableKey of [
    'NUXT_CLOUDFLARE_AI_GATEWAY_API_KEY',
    'CLOUDFLARE_AI_GATEWAY_API_KEY',
    'NUXT_CLOUDFLARE_WORKERS_AI_TOKEN',
    'CLOUDFLARE_WORKERS_AI_TOKEN',
  ] as const) {
    expect(Object.hasOwn(environment, nullableKey), `expected explicit pin for ${nullableKey}`).toBe(true)
    expect(environment[nullableKey]).toBeNull()
  }

  // Verify `markNitroHandler` bridges `event.context.cloudflare.env.AUDIO_OVERVIEW_WORKFLOW.fetch`
  // into `installFetch`'s intercepted `outbound` boundary and fails closed without a responder.
  const wrapped = markNitroHandler('nitro:POST /api/audio-overview/generate', async (event) => {
    const binding = (event as { context: { cloudflare?: { env?: { AUDIO_OVERVIEW_WORKFLOW?: { fetch: (req: Request) => Promise<Response> } } } } })
      .context.cloudflare?.env?.AUDIO_OVERVIEW_WORKFLOW
    if (!binding) throw new Error('missing AUDIO_OVERVIEW_WORKFLOW binding')
    const req = new Request('https://audio-overview-worker.internal/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 'job-1' }),
    })
    const res = await binding.fetch(req)
    return { status: res.status, body: await res.json() }
  })

  await withCaseClock(async () => {
    const t = live.head.backend()
    installFetch(live.head, t, {
      outbound: [{
        method: 'POST',
        url: 'https://audio-overview-worker.internal/start',
        status: 202,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accepted: true }),
      }],
    })
    const { result, trace } = await observe(() => wrapped({ context: {} }))
    expect(result).toEqual({ status: 202, body: { accepted: true } })
    expect(trace.outbound).toHaveLength(1)
    expect(trace.outbound[0]?.method).toBe('POST')
    expect(trace.outbound[0]?.url).toBe('https://audio-overview-worker.internal/start')
    expect(Buffer.from(trace.outbound[0]!.body, 'base64').toString('utf8')).toBe('{"jobId":"job-1"}')
  })

  // Fail-closed when no outbound responder matches `audio-overview-worker.internal`.
  await withCaseClock(async () => {
    const t = live.head.backend()
    installFetch(live.head, t, {})
    let unsupportedMsg = ''
    await expect(observe(async () => {
      try {
        return await wrapped({ context: {} })
      } catch (err) {
        unsupportedMsg = err instanceof Error ? err.message : String(err)
        return null
      }
    })).rejects.toThrow('unconfigured outbound request to https://audio-overview-worker.internal')
    expect(unsupportedMsg).toBe('Parity gates use synthetic transports')
  })

  // Preserves an explicitly provided binding without overwriting it.
  const customFetch = vi.fn(async () => Response.json({ custom: true }, { status: 200 }))
  const preserved = await wrapped({ context: { cloudflare: { env: { AUDIO_OVERVIEW_WORKFLOW: { fetch: customFetch } } } } })
  expect(preserved).toEqual({ status: 200, body: { custom: true } })
  expect(customFetch).toHaveBeenCalledTimes(1)
})

test('inert Proofs (b) and (c) exclude learnAssessmentExposures even when passed explicitly in tables', async () => {
  expect(isMeasurementPlaneTable('learnAssessmentExposures')).toBe(false)
  expect(measurementTables.has('learnAssessmentExposures')).toBe(false)
  expect(isMeasurementPlaneTable('learnAssessmentCases')).toBe(true)
  expect(measurementTables.has('learnAssessmentCases')).toBe(true)
  expect(PHASE_E_PLANE_TABLES.size).toBe(18)
  for (const table of PHASE_E_PLANE_TABLES) {
    expect(isMeasurementPlaneTable(table), table).toBe(true)
  }

  const forcedTables = new Set([...measurementTables, 'learnAssessmentExposures'])
  const exposureIdValidator: JSONValue = {
    type: 'object',
    value: { exposureId: { fieldType: { type: 'id', tableName: 'learnAssessmentExposures' }, optional: false } },
  }
  const exposureArrayValidator: JSONValue = {
    type: 'object',
    value: { exposureIds: { fieldType: { type: 'array', value: { type: 'id', tableName: 'learnAssessmentExposures' } }, optional: false } },
  }
  const exposureUnionValidator = Reflect.get(v.union(
    v.object({ exposureId: v.id('learnAssessmentExposures') }),
    v.object({ caseId: v.id('learnAssessmentCases') }),
  ), 'json') as JSONValue

  // Proof (b): requiredMeasurementIds rejects learnAssessmentExposures even with forcedTables.
  expect(requiredMeasurementIds(exposureIdValidator, measurementTables)).toEqual([])
  expect(requiredMeasurementIds(exposureIdValidator, forcedTables)).toEqual([])
  expect(requiredMeasurementIds(exposureArrayValidator, forcedTables)).toEqual([])
  expect(requiredMeasurementIds(exposureUnionValidator, forcedTables)).toEqual([])

  const expCaseDef: Case = { id: 'exposure-only', entry: 'convex:exposureWriter:touch', mode: 'success', inertWhileOff: { reason: 'test' } }
  expect(() => inertProof({
    item: { definition: expCaseDef, initial: writer.initial },
    args: { exposureId: '99999999999999999learnAssessmentExposures' },
    observed: quiet,
    validator: exposureIdValidator,
    tables: forcedTables,
  })).toThrow('argument id of ordinary table learnAssessmentExposures')

  // Proof (c): a writer touching only learnAssessmentExposures fails measurementOnly even with forcedTables.
  const expEntry = fixtureEntry('exposureWriter', 'touch', 'mutation')
  const entries = new Map<string, Registration>([[expEntry.id, expEntry]])
  await withTempWorkspace({
    'convex/_generated/server.js': generatedFixture,
    'convex/exposureWriter.ts': [
      `import { mutation } from './_generated/server'`,
      `export const touch = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  const rows = await ctx.db.query('learnAssessmentExposures').take(4)`,
      `  for (const row of rows) await ctx.db.delete(row._id)`,
      `} })`,
    ].join('\n'),
  }, async (dir) => {
    const res = await dispositionResolver(dir, [], entries)
    expect(res.measurementOnly(expEntry, measurementTables)).toContain('ordinary table learnAssessmentExposures')
    expect(res.measurementOnly(expEntry, forcedTables)).toContain('ordinary table learnAssessmentExposures')
    expect(() => inertProof({
      item: { definition: expCaseDef, initial: writer.initial },
      args: {},
      observed: quiet,
      validator: emptyArgs,
      tables: forcedTables,
      measurementOnly: () => res.measurementOnly(expEntry, forcedTables),
    })).toThrow('ordinary table learnAssessmentExposures')
  })
})

test('isPureValidatorChain validates direct zod root factories and chained builder methods while rejecting parse/config/setErrorMap', async () => {
  const keep = fixtureEntry('zod693', 'keep', 'query')
  const reader = fixtureEntry('zod693', 'reader', 'query')
  const writerEntry = fixtureEntry('zod693', 'writer', 'mutation')
  const entries = new Map([keep, reader, writerEntry].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/zodPure.ts': [
      `import { z } from 'zod'`,
      `export const OBJ = z.object({ a: z.string() })`,
      `export const COERCED = z.coerce.number().int().min(1)`,
      `export const TRIMMED = z.string().trim().min(1)`,
    ].join('\n'),
    'convex/zod693.ts': [
      `import { z } from 'zod'`,
      `import { mutation, query } from './_generated/server'`,
      `const BASE_OBJ = z.object({ a: z.string() })`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => Boolean(BASE_OBJ) })`,
      `export const writer = mutation({ args: {}, handler: async () => 'v1' })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    symlinkSync(resolve(repoRoot, 'node_modules'), join(dir, 'node_modules'))

    // 1. Honest `z.object(...)`, `z.coerce.number().int().min(1)`, and `z.string().trim().min(1)` pass both emittedModule and isModuleLoadPure.
    writeFileSync(join(dir, 'convex/zod693.ts'), [
      `import { z } from 'zod'`,
      `import { mutation, query } from './_generated/server'`,
      `import { COERCED, OBJ, TRIMMED } from './lib/zodPure'`,
      `const BASE_OBJ = z.object({ a: z.string() })`,
      `const LOCAL_COERCED = z.coerce.number().int().min(1)`,
      `const LOCAL_TRIMMED = z.string().trim().min(1)`,
      `export const keep = query({ args: {}, handler: async () => ({ o: Boolean(OBJ), c: Boolean(COERCED), t: Boolean(TRIMMED) }) })`,
      `export const reader = query({ args: {}, handler: async () => ({ b: Boolean(BASE_OBJ), c: Boolean(LOCAL_COERCED), t: Boolean(LOCAL_TRIMMED) }) })`,
      `export const writer = mutation({ args: {}, handler: async () => ({ o: Boolean(OBJ), c: Boolean(COERCED), t: Boolean(TRIMMED), v: 'v2' }) })`,
    ].join('\n'), 'utf8')
    const okBase = {
      ...base,
      'convex/zod693.ts': [
        `import { z } from 'zod'`,
        `import { mutation, query } from './_generated/server'`,
        `import { COERCED, OBJ, TRIMMED } from './lib/zodPure'`,
        `const BASE_OBJ = z.object({ a: z.string() })`,
        `const LOCAL_COERCED = z.coerce.number().int().min(1)`,
        `const LOCAL_TRIMMED = z.string().trim().min(1)`,
        `export const keep = query({ args: {}, handler: async () => ({ o: Boolean(OBJ), c: Boolean(COERCED), t: Boolean(TRIMMED) }) })`,
        `export const reader = query({ args: {}, handler: async () => ({ b: Boolean(BASE_OBJ), c: Boolean(LOCAL_COERCED), t: Boolean(LOCAL_TRIMMED) }) })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ o: Boolean(OBJ), c: Boolean(COERCED), t: Boolean(TRIMMED), v: 'v1' }) })`,
      ].join('\n'),
    }
    const okRes = await dispositionResolver(dir, ['convex/zod693.ts'], entries, { baseSource: file => okBase[file] })
    expect(okRes.affected(writerEntry)).toContain('convex/zod693.ts#writer')
    expect(okRes.affected(keep)).toBeUndefined()
    expect(okRes.affected(reader)).toBeUndefined()

    // 2. Fail-closed: `.parse(...)`, `.config(...)`, `.setErrorMap(...)`, and `z.coerce.number().parse(...)`
    //    must fail BOTH emittedModule (`top-level statement changed`) AND isModuleLoadPure (`module evaluation order changed`).
    const badExprs = [
      `z.number().int().parse(1)`,
      `z.object({ a: z.string() }).parse({ a: 'x' })`,
      `z.string().refine(() => { recordLoad(); return true }).parse('x')`,
      `z.config({ jitless: true })`,
      `z.setErrorMap(() => ({ message: 'x' }))`,
      `z.coerce.number().parse('1')`,
    ]
    for (const expr of badExprs) {
      // Direct in file -> fails emittedModule
      writeFileSync(join(dir, 'convex/zod693.ts'), [
        `import { z } from 'zod'`,
        `import { mutation, query } from './_generated/server'`,
        `let loads = 0`,
        `function recordLoad() { loads += 1 }`,
        `const BASE_OBJ = z.object({ a: z.string() })`,
        `const BAD = ${expr}`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => ({ b: Boolean(BASE_OBJ), bad: Boolean(BAD), loads }) })`,
        `export const writer = mutation({ args: {}, handler: async () => 'v1' })`,
      ].join('\n'), 'utf8')
      const directRes = await dispositionResolver(dir, ['convex/zod693.ts'], entries, { baseSource: file => base[file] })
      expect(directRes.affected(keep), `expected emittedModule fallback for: ${expr}`).toContain('top-level statement changed')

      // Imported from helper module -> fails isModuleLoadPure
      writeFileSync(join(dir, 'convex/lib/zodBad.ts'), [
        `import { z } from 'zod'`,
        `let loads = 0`,
        `function recordLoad() { loads += 1 }`,
        `export const BAD = ${expr}`,
        `export function getLoads() { return loads }`,
      ].join('\n'), 'utf8')
      writeFileSync(join(dir, 'convex/zod693.ts'), [
        `import { z } from 'zod'`,
        `import { mutation, query } from './_generated/server'`,
        `import { BAD } from './lib/zodBad'`,
        `const BASE_OBJ = z.object({ a: z.string() })`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => ({ b: Boolean(BASE_OBJ), bad: Boolean(BAD) }) })`,
        `export const writer = mutation({ args: {}, handler: async () => 'v1' })`,
      ].join('\n'), 'utf8')
      const modRes = await dispositionResolver(dir, ['convex/zod693.ts'], entries, { baseSource: file => base[file] })
      expect(modRes.affected(keep), `expected isModuleLoadPure fallback for: ${expr}`).toContain('module evaluation order changed')
    }
  })
})

test('local validator const resolution respects lexical shadowing in function and callback parameters across emittedModule, isModuleLoadPure, and analyseParsedModule', async () => {
  const keep = fixtureEntry('shadow693', 'keep', 'query')
  const reader = fixtureEntry('shadow693', 'reader', 'query')
  const entries = new Map([keep, reader].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/runner.ts': `let hits = 0\nexport const runner = { trim: () => { hits += 1; return 'a' }, optional: () => { hits += 1; return 'b' } }\nexport function getHits() { return hits }\n`,
    'convex/shadow693.ts': [
      `import { z } from 'zod'`,
      `import { query } from './_generated/server'`,
      `const schema = z.string()`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => Boolean(schema) })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    symlinkSync(resolve(repoRoot, 'node_modules'), join(dir, 'node_modules'))

    // Honest unshadowed local validator const stays pure.
    writeFileSync(join(dir, 'convex/shadow693.ts'), [
      `import { z } from 'zod'`,
      `import { query } from './_generated/server'`,
      `const schema = z.string()`,
      `const optSchema = schema.optional()`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const reader = query({ args: {}, handler: async () => Boolean(optSchema) })`,
    ].join('\n'), 'utf8')
    const honestRes = await dispositionResolver(dir, ['convex/shadow693.ts'], entries, { baseSource: file => base[file] })
    expect(honestRes.affected(keep)).toBeUndefined()
    expect(honestRes.affected(reader)).toContain('convex/shadow693.ts#')

    // Shadowed function parameter (`normalize(schema)`) and `.map()` callback parameter (`schema => schema.optional()`)
    // must fail closed in emittedModule, isModuleLoadPure, and analyseParsedModule side-effect tracking.
    const shadowedCases: Array<[string, string, boolean]> = [
      [
        'function parameter shadowing top-level schema (zod builder .optional)',
        `function normalize(schema: any) { return schema.optional() }\nconst VAL = normalize(runner)`,
        true,
      ],
      [
        'function parameter shadowing top-level schema (.trim not treated as validator helper)',
        `function normalize(schema: any) { return schema.trim() }\nconst VAL = normalize(runner)`,
        false,
      ],
      [
        'map callback parameter shadowing top-level schema',
        `const VAL = [runner].map((schema: any) => schema.optional())`,
        true,
      ],
    ]
    for (const [label, snippet, expectLoadImpure] of shadowedCases) {
      // 1. Direct in emittedModule -> top-level statement changed
      const directSrc = [
        `import { z } from 'zod'`,
        `import { query } from './_generated/server'`,
        `import { runner } from './lib/runner'`,
        `const schema = z.string()`,
        snippet,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const reader = query({ args: {}, handler: async () => Boolean(VAL) })`,
      ].join('\n')
      writeFileSync(join(dir, 'convex/shadow693.ts'), directSrc, 'utf8')
      const directRes = await dispositionResolver(dir, ['convex/shadow693.ts'], entries, { baseSource: file => base[file] })
      expect(directRes.affected(keep), `expected emittedModule fallback for ${label}`).toContain('top-level statement changed')

      // 2. analyseParsedModule side-effect tracking -> editing runner invalidates untouched sibling `keep`
      const unchangedBase = {
        ...base,
        'convex/shadow693.ts': directSrc,
      }
      writeFileSync(join(dir, 'convex/lib/runner.ts'), base['convex/lib/runner.ts']!.replace(`hits += 1`, `hits += 2`), 'utf8')
      const sideEffectRes = await dispositionResolver(dir, ['convex/lib/runner.ts'], entries, { baseSource: file => unchangedBase[file] })
      expect(sideEffectRes.affected(keep), `expected analyseParsedModule side-effect tracking for ${label}`).toContain('convex/lib/runner.ts')
      writeFileSync(join(dir, 'convex/lib/runner.ts'), base['convex/lib/runner.ts']!, 'utf8')

      // 3. Imported module -> fails isModuleLoadPure (for Zod-only builder methods that cannot pass pureReadMethods)
      if (expectLoadImpure) {
        writeFileSync(join(dir, 'convex/lib/shadowMod.ts'), [
          `import { z } from 'zod'`,
          `import { runner } from './runner'`,
          `const schema = z.string()`,
          snippet,
          `export const OUT = VAL`,
        ].join('\n'), 'utf8')
        writeFileSync(join(dir, 'convex/shadow693.ts'), [
          `import { z } from 'zod'`,
          `import { query } from './_generated/server'`,
          `import { OUT } from './lib/shadowMod'`,
          `const schema = z.string()`,
          `export const keep = query({ args: {}, handler: async () => 'keep' })`,
          `export const reader = query({ args: {}, handler: async () => Boolean(schema) && Boolean(OUT) })`,
        ].join('\n'), 'utf8')
        const loadRes = await dispositionResolver(dir, ['convex/shadow693.ts'], entries, { baseSource: file => base[file] })
        expect(loadRes.affected(keep), `expected isModuleLoadPure fallback for ${label}`).toContain('module evaluation order changed')
      }
    }
  })
})

test('class immutability rejects static get/set accessors and inherited mutable static state via extends while allowing stateless Error subclasses', async () => {
  const keep = fixtureEntry('cls693', 'keep', 'query')
  const writerEntry = fixtureEntry('cls693', 'writer', 'mutation')
  const entries = new Map([keep, writerEntry].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/baseErrors.ts': [
      `let _c = 0`,
      `export class LearnAccessError extends Error {}`,
      `export class DerivedLearnAccessError extends LearnAccessError {}`,
      `export class Counter { static get count() { return _c } static set count(v: number) { _c = v } }`,
      `export class MutableBaseError extends Error { static count = 0 }`,
      `export class SubError extends MutableBaseError {}`,
    ].join('\n'),
    'convex/lib/shadowError.ts': [
      `class Error { static count = 0 }`,
      `export class ShadowedErrorSub extends Error {}`,
    ].join('\n'),
    'convex/cls693.ts': '',
  }

  await withTempWorkspace(base, async (dir) => {
    // 1. Honest `LearnAccessError extends Error` and `DerivedLearnAccessError extends LearnAccessError` stay immutable.
    for (const clsName of ['LearnAccessError', 'DerivedLearnAccessError'] as const) {
      const mkSrc = (tag: string) => [
        `import { mutation, query } from './_generated/server'`,
        `import { ${clsName} } from './lib/baseErrors'`,
        `export const keep = query({ args: {}, handler: async () => ${clsName}.name })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ n: ${clsName}.name, tag: '${tag}' }) })`,
      ].join('\n')
      const okBase = { ...base, 'convex/cls693.ts': mkSrc('v1') }
      writeFileSync(join(dir, 'convex/cls693.ts'), mkSrc('v2'), 'utf8')
      const res = await dispositionResolver(dir, ['convex/cls693.ts'], entries, { baseSource: file => okBase[file] })
      expect(res.affected(writerEntry)).toContain('convex/cls693.ts#writer')
      expect(res.affected(keep), `expected ${clsName} to stay immutable`).toBeUndefined()
    }

    // 2. Fail-closed (cross-file imports): static get/set (`Counter`), inherited static field (`SubError`),
    //    and shadowed built-in `Error` (`ShadowedErrorSub`) all remain mutable.
    for (const [modPath, clsName] of [
      ['./lib/baseErrors', 'Counter'],
      ['./lib/baseErrors', 'SubError'],
      ['./lib/shadowError', 'ShadowedErrorSub'],
    ] as const) {
      const mkSrc = (tag: string) => [
        `import { mutation, query } from './_generated/server'`,
        `import { ${clsName} } from '${modPath}'`,
        `export const keep = query({ args: {}, handler: async () => ${clsName}.count })`,
        `export const writer = mutation({ args: {}, handler: async () => { ${clsName}.count = ${tag}; return 1 } })`,
      ].join('\n')
      const mutBase = { ...base, 'convex/cls693.ts': mkSrc('1') }
      writeFileSync(join(dir, 'convex/cls693.ts'), mkSrc('2'), 'utf8')
      const res = await dispositionResolver(dir, ['convex/cls693.ts'], entries, { baseSource: file => mutBase[file] })
      expect(res.affected(keep), `expected imported ${clsName} to stay mutable`).toContain(`shares mutable ${clsName}`)
    }

    // 3. Positive (same-file declarations in emittedModule): local stateless `extends Error` and
    //    `extends LearnAccessError` (verified immutable import) stay immutable.
    for (const [label, declBlock, targetName] of [
      ['local stateless Error subclass', `class LocalOkError extends Error {}`, 'LocalOkError'],
      [
        'local subclass of immutable imported Error subclass',
        `import { LearnAccessError } from './lib/baseErrors'\nclass LocalOkSub extends LearnAccessError {}`,
        'LocalOkSub',
      ],
    ] as const) {
      const mkSrc = (val: number) => [
        `import { mutation, query } from './_generated/server'`,
        declBlock,
        `export const keep = query({ args: {}, handler: async () => ${targetName}.name })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ n: ${targetName}.name, val: ${val} }) })`,
      ].join('\n')
      const localBase = { ...base, 'convex/cls693.ts': mkSrc(1) }
      writeFileSync(join(dir, 'convex/cls693.ts'), mkSrc(2), 'utf8')
      const res = await dispositionResolver(dir, ['convex/cls693.ts'], entries, { baseSource: file => localBase[file] })
      expect(res.affected(writerEntry)).toContain('convex/cls693.ts#writer')
      expect(res.affected(keep), `expected ${label} to stay immutable`).toBeUndefined()
    }

    // 4. Fail-closed (same-file declarations in emittedModule): local `static get/set` and `extends MutableBaseError`
    //    (both local and imported base) propagate mutable state to siblings referencing the subclass.
    //    Note: pass `writer` as calling a method (`writer` does not assign `targetName.count = ...` directly on the
    //    subclass identifier) so we specifically prove `isImmutableEmittedClass` catches static accessors & inherited
    //    static state rather than merely `hasPropertyMutationInSubtree`.
    for (const [label, declBlock, targetName, expectedPattern] of [
      [
        'local static get/set accessor class',
        `class LocalCounter { static get count() { return 0 } static set count(_v: number) {} }`,
        'LocalCounter',
        /shares mutable LocalCounter/u,
      ],
      [
        'local subclass extending local mutable base',
        `class LocalBase extends Error { static count = 0 }\nclass LocalSub extends LocalBase {}`,
        'LocalSub',
        /shares mutable (?:LocalSub|LocalBase)/u,
      ],
      [
        'local subclass extending imported mutable base',
        `import { MutableBaseError } from './lib/baseErrors'\nclass ImportedSub extends MutableBaseError {}`,
        'ImportedSub',
        /shares mutable (?:ImportedSub|MutableBaseError)/u,
      ],
    ] as const) {
      const mkSrc = (val: number) => [
        `import { mutation, query } from './_generated/server'`,
        declBlock,
        `export const keep = query({ args: {}, handler: async () => ${targetName}.count })`,
        `export const writer = mutation({ args: {}, handler: async () => (${targetName}.count + ${val}) })`,
      ].join('\n')
      const localBase = { ...base, 'convex/cls693.ts': mkSrc(1) }
      writeFileSync(join(dir, 'convex/cls693.ts'), mkSrc(2), 'utf8')
      const res = await dispositionResolver(dir, ['convex/cls693.ts'], entries, { baseSource: file => localBase[file] })
      expect(res.affected(keep), `expected ${label} to propagate mutable state`).toMatch(expectedPattern)
    }
  })
})

test('sequential once and bodyIncludes outbound responders replay deterministically across runs and fail closed on extra calls', async () => {
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/chat', status: 200, bodyIncludes: '' }]))
    .toThrow('bodyIncludes must be a non-empty string')
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/chat', status: 200, bodyIncludes: 123 as unknown as string }]))
    .toThrow('bodyIncludes must be a non-empty string')
  expect(() => validateOutboundResponders([{ url: 'https://api.example.invalid/chat', status: 200, once: 'yes' as unknown as boolean }]))
    .toThrow('once must be a boolean')

  const endpoint = 'https://api.example.invalid/openrouter/v1/chat/completions'
  const sequentialResponders: OutboundResponder[] = [
    { method: 'POST', url: endpoint, once: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"step":1,"utterances":["hi"]}' },
    { method: 'POST', url: endpoint, once: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"step":2,"summary":"done"}' },
  ]
  const snapshotBefore = JSON.stringify(sequentialResponders)
  validateOutboundResponders(sequentialResponders)

  const fakeRegistry = { entries: new Map(), http: { lookup: () => undefined } } as unknown as Parameters<typeof installFetch>[0]
  const fakeBackend = {} as Backend
  const def: Case = { id: 'sequential-outbound-sentinel', entry: 'nitro:POST /api/audio-overview/interject', mode: 'success' }

  async function runSession(responders: OutboundResponder[], run: () => Promise<unknown>): Promise<Observation> {
    const cleanup = installFetch(fakeRegistry, fakeBackend, { outbound: responders })
    try {
      const { result, trace } = await observe(run)
      return {
        outcome: { kind: 'return', value: result as JSONValue },
        reads: trace.reads,
        outbound: trace.outbound,
        writes: trace.writes,
        scheduled: trace.scheduled,
        fields: [],
        queue: [],
      }
    } finally {
      cleanup()
      vi.unstubAllGlobals()
    }
  }

  const twoSequentialPosts = async () => {
    const first = await fetch(endpoint, { method: 'POST', body: '{"phase":"dialogue"}' })
    const second = await fetch(endpoint, { method: 'POST', body: '{"phase":"recap"}' })
    return [await first.text(), await second.text()]
  }

  // Run 1 (base) and Run 2 (head) reuse the exact same responders array without mutation.
  const baseObs = await runSession(sequentialResponders, twoSequentialPosts)
  const headObs = await runSession(sequentialResponders, twoSequentialPosts)
  expect(JSON.stringify(sequentialResponders)).toBe(snapshotBefore)
  expect(baseObs.outcome).toEqual({
    kind: 'return',
    value: ['{"step":1,"utterances":["hi"]}', '{"step":2,"summary":"done"}'],
  })
  expect(() => compareObservation(def, headObs, baseObs)).not.toThrow()

  // A 3rd call to the same URL fails closed once both once responders are consumed.
  await expect(runSession(sequentialResponders, async () => {
    await twoSequentialPosts()
    try {
      await fetch(endpoint, { method: 'POST', body: '{"phase":"extra"}' })
    } catch {
      return 'swallowed'
    }
  })).rejects.toThrow('unconfigured outbound request to https://api.example.invalid')

  // bodyIncludes discriminates same-URL POST payloads and fails closed on unmatched body.
  const bodyMatchedResponders: OutboundResponder[] = [
    { method: 'POST', url: endpoint, bodyIncludes: '"schema":"recap"', once: true, status: 200, body: '{"matched":"recap"}' },
    { method: 'POST', url: endpoint, bodyIncludes: '"schema":"utterances"', once: true, status: 200, body: '{"matched":"utterances"}' },
  ]
  validateOutboundResponders(bodyMatchedResponders)

  const bodyMatchedObs = await runSession(bodyMatchedResponders, async () => {
    const a = await fetch(endpoint, { method: 'POST', body: '{"schema":"utterances","q":"1"}' })
    const b = await fetch(endpoint, { method: 'POST', body: '{"schema":"recap","q":"2"}' })
    return [await a.text(), await b.text()]
  })
  expect(bodyMatchedObs.outcome).toEqual({
    kind: 'return',
    value: ['{"matched":"utterances"}', '{"matched":"recap"}'],
  })
  await expect(runSession(bodyMatchedResponders, async () => {
    try {
      await fetch(endpoint, { method: 'POST', body: '{"schema":"unknown"}' })
    } catch {
      return 'swallowed'
    }
  })).rejects.toThrow('unconfigured outbound request to https://api.example.invalid')

  // Tavily search env pin is enabled with deterministic CI-only non-secret config.
  expect(environment.LEARN_V2_TAVILY_SEARCH_ENABLED).toBe('true')
  expect(environment.TAVILY_API_KEY).toBe('ci-only-tavily-api-key')
  expect(Object.hasOwn(environment, 'TAVILY_PROJECT_ID')).toBe(true)
  expect(environment.TAVILY_PROJECT_ID).toBeNull()
})

test('readModuleForAnalysis reads unchanged server/utils/* modules symmetrically with baseLookup without false evaluation-order taint', async () => {
  const keep = fixtureEntry('srv696', 'keep', 'query')
  const serverCaller = fixtureEntry('srv696', 'serverCaller', 'query')
  const writerEntry = fixtureEntry('srv696', 'writer', 'mutation')
  const entries = new Map([keep, serverCaller, writerEntry].map(e => [e.id, e]))

  const mkConvex = (tag: string, withImpure = false) => [
    `import { mutation, query } from './_generated/server'`,
    `import { normalizeQuery } from '../server/utils/pureQuery'`,
    ...(withImpure ? [`import { marker } from '../server/utils/impureBoot'`] : []),
    `export const keep = query({ args: {}, handler: async () => 'untouched' })`,
    `export const serverCaller = query({ args: {}, handler: async () => normalizeQuery('hello') })`,
    `export const writer = mutation({ args: {}, handler: async () => ({ q: normalizeQuery('hello'), tag: '${tag}'${withImpure ? ', m: marker()' : ''} }) })`,
  ].join('\n')

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'server/utils/pureQuery.ts': [
      `export const MAX_QUERY_LEN = 128`,
      `export function normalizeQuery(q: string) { return q.trim().slice(0, MAX_QUERY_LEN) }`,
    ].join('\n'),
    'server/utils/impureBoot.ts': [
      `const booted: string[] = []`,
      `booted.push('init')`,
      `export function marker() { return booted.length }`,
    ].join('\n'),
    'convex/srv696.ts': mkConvex('v1'),
  }

  await withTempWorkspace(base, async (dir) => {
    // 1. Without unimport (injectedSources empty), editing `writer` in a Convex file that imports an unchanged
    //    load-pure `server/utils/*` module must NOT taint untouched sibling `keep` with evaluation-order drift,
    //    while `serverCaller` (whose call graph enters `server/utils/*`) still fails closed without unimport.
    writeFileSync(join(dir, 'convex/srv696.ts'), mkConvex('v2'), 'utf8')
    const res = await dispositionResolver(dir, ['convex/srv696.ts'], entries, { baseSource: file => base[file] })
    expect(res.affected(writerEntry)).toContain('convex/srv696.ts#writer')
    expect(res.affected(keep)).toBeUndefined()
    expect(res.affected(serverCaller)).toContain('unimport')

    // 2. With unimport prepared, both `keep` and `serverCaller` remain unaffected.
    const synUnimport = await createServerUnimportFromDirs([join(dir, 'server/utils')])
    const withUnimportRes = await dispositionResolver(dir, ['convex/srv696.ts'], entries, {
      baseSource: file => base[file],
      unimport: synUnimport,
    })
    expect(withUnimportRes.affected(writerEntry)).toContain('convex/srv696.ts#writer')
    expect(withUnimportRes.affected(keep)).toBeUndefined()
    expect(withUnimportRes.affected(serverCaller)).toBeUndefined()

    // 3. Fail-closed: adding an impure `server/utils/*` import still triggers `(module evaluation order changed)`.
    writeFileSync(join(dir, 'convex/srv696.ts'), mkConvex('v2', true), 'utf8')
    const impureRes = await dispositionResolver(dir, ['convex/srv696.ts'], entries, { baseSource: file => base[file] })
    expect(impureRes.affected(keep)).toContain('module evaluation order changed')
  })
})

test('class immutability treats locked convex/values#ConvexError as a stateless parent class while rejecting shadowed or mutable variants', async () => {
  const keep = fixtureEntry('convexErr696', 'keep', 'query')
  const writerEntry = fixtureEntry('convexErr696', 'writer', 'mutation')
  const entries = new Map([keep, writerEntry].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'node_modules/convex/values.js': `export class ConvexError extends Error {}\nexport const v = { string: () => ({}) }\n`,
    'convex/lib/budgetErrors.ts': [
      `import { ConvexError } from 'convex/values'`,
      `import { ConvexError as LockedCE } from 'convex/values'`,
      `import * as vals from 'convex/values'`,
      `export class ArtifactProjectionBudgetError extends ConvexError {}`,
      `export class AliasedBudgetError extends LockedCE {}`,
      `export class NamespacedBudgetError extends vals.ConvexError {}`,
      `export class DerivedBudgetError extends ArtifactProjectionBudgetError {}`,
      `export class MutableConvexBudgetError extends ConvexError { static count = 0 }`,
      `export class AccessorConvexBudgetError extends ConvexError { static get count() { return 0 } static set count(_v: number) {} }`,
      `export { ConvexError as ReexportedConvexError } from 'convex/values'`,
    ].join('\n'),
    'convex/lib/reexportDefaultConvexError.ts': [
      `import { ConvexError } from 'convex/values'`,
      `export default ConvexError`,
    ].join('\n'),
    'convex/lib/fakeValues.ts': `export class ConvexError extends Error { static count = 0 }\n`,
    'convex/lib/shadowConvexError.ts': [
      `class ConvexError { static count = 0 }`,
      `export class ShadowedConvexErrorSub extends ConvexError {}`,
    ].join('\n'),
    'convex/lib/fakeImportConvexError.ts': [
      `import { ConvexError } from './fakeValues'`,
      `export class FakeImportedConvexErrorSub extends ConvexError {}`,
    ].join('\n'),
    'convex/lib/unimportedConvexError.ts': [
      `declare class ConvexError extends Error {}`,
      `export class UnimportedConvexErrorSub extends ConvexError {}`,
    ].join('\n'),
    'convex/convexErr696.ts': '',
  }

  await withTempWorkspace(base, async (dir) => {
    // 1. Cross-file stateless ConvexError subclasses (named, aliased, namespace, derived, re-exported) stay immutable.
    for (const [modPath, importClause, clsName] of [
      ['./lib/budgetErrors', `{ ArtifactProjectionBudgetError }`, 'ArtifactProjectionBudgetError'],
      ['./lib/budgetErrors', `{ AliasedBudgetError }`, 'AliasedBudgetError'],
      ['./lib/budgetErrors', `{ NamespacedBudgetError }`, 'NamespacedBudgetError'],
      ['./lib/budgetErrors', `{ DerivedBudgetError }`, 'DerivedBudgetError'],
      ['./lib/budgetErrors', `{ ReexportedConvexError }`, 'ReexportedConvexError'],
      ['./lib/reexportDefaultConvexError', `DefaultConvexError`, 'DefaultConvexError'],
    ] as const) {
      const mkSrc = (tag: string) => [
        `import { mutation, query } from './_generated/server'`,
        `import ${importClause} from '${modPath}'`,
        `export const keep = query({ args: {}, handler: async () => ${clsName}.name })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ n: ${clsName}.name, tag: '${tag}' }) })`,
      ].join('\n')
      const okBase = { ...base, 'convex/convexErr696.ts': mkSrc('v1') }
      writeFileSync(join(dir, 'convex/convexErr696.ts'), mkSrc('v2'), 'utf8')
      const res = await dispositionResolver(dir, ['convex/convexErr696.ts'], entries, { baseSource: file => okBase[file] })
      expect(res.affected(writerEntry)).toContain('convex/convexErr696.ts#writer')
      expect(res.affected(keep), `expected ${clsName} to stay immutable`).toBeUndefined()
    }

    // 2. Same-file declarations in emittedModule (`isImmutableEmittedClass`) extending locked ConvexError stay immutable.
    for (const [label, declBlock, clsName] of [
      [
        'local named ConvexError subclass',
        `import { ConvexError } from 'convex/values'\nclass LocalBudgetError extends ConvexError {}`,
        'LocalBudgetError',
      ],
      [
        'local namespace ConvexError subclass',
        `import * as vals from 'convex/values'\nclass LocalNsBudgetError extends vals.ConvexError {}`,
        'LocalNsBudgetError',
      ],
      [
        'local subclass of re-exported ConvexError',
        `import { ReexportedConvexError } from './lib/budgetErrors'\nclass LocalReexportSub extends ReexportedConvexError {}`,
        'LocalReexportSub',
      ],
      [
        'local subclass of default-re-exported ConvexError',
        `import DefaultConvexError from './lib/reexportDefaultConvexError'\nclass LocalDefaultSub extends DefaultConvexError {}`,
        'LocalDefaultSub',
      ],
    ] as const) {
      const mkSrc = (val: number) => [
        `import { mutation, query } from './_generated/server'`,
        declBlock,
        `export const keep = query({ args: {}, handler: async () => ${clsName}.name })`,
        `export const writer = mutation({ args: {}, handler: async () => ({ n: ${clsName}.name, val: ${val} }) })`,
      ].join('\n')
      const localBase = { ...base, 'convex/convexErr696.ts': mkSrc(1) }
      writeFileSync(join(dir, 'convex/convexErr696.ts'), mkSrc(2), 'utf8')
      const res = await dispositionResolver(dir, ['convex/convexErr696.ts'], entries, { baseSource: file => localBase[file] })
      expect(res.affected(writerEntry)).toContain('convex/convexErr696.ts#writer')
      expect(res.affected(keep), `expected ${label} to stay immutable`).toBeUndefined()
    }

    // 3. Fail-closed (cross-file): mutable static field, static accessor, local shadow, fake local import, and unimported global.
    for (const [modPath, clsName] of [
      ['./lib/budgetErrors', 'MutableConvexBudgetError'],
      ['./lib/budgetErrors', 'AccessorConvexBudgetError'],
      ['./lib/shadowConvexError', 'ShadowedConvexErrorSub'],
      ['./lib/fakeImportConvexError', 'FakeImportedConvexErrorSub'],
      ['./lib/unimportedConvexError', 'UnimportedConvexErrorSub'],
    ] as const) {
      const mkSrc = (val: number) => [
        `import { mutation, query } from './_generated/server'`,
        `import { ${clsName} } from '${modPath}'`,
        `export const keep = query({ args: {}, handler: async () => (${clsName} as any).count })`,
        `export const writer = mutation({ args: {}, handler: async () => ((${clsName} as any).count + ${val}) })`,
      ].join('\n')
      const mutBase = { ...base, 'convex/convexErr696.ts': mkSrc(1) }
      writeFileSync(join(dir, 'convex/convexErr696.ts'), mkSrc(2), 'utf8')
      const res = await dispositionResolver(dir, ['convex/convexErr696.ts'], entries, { baseSource: file => mutBase[file] })
      expect(res.affected(keep), `expected imported ${clsName} to stay mutable`).toContain(`shares mutable ${clsName}`)
    }

    // 4. Fail-closed (same-file in emittedModule): shadowed local ConvexError, fake local import, unimported global, and mutable static field.
    for (const [label, declBlock, clsName] of [
      [
        'local shadowed ConvexError',
        `class ConvexError { static count = 0 }\nclass LocalShadowSub extends ConvexError {}`,
        'LocalShadowSub',
      ],
      [
        'local fake-imported ConvexError',
        `import { ConvexError } from './lib/fakeValues'\nclass LocalFakeSub extends ConvexError {}`,
        'LocalFakeSub',
      ],
      [
        'local unimported ConvexError',
        `declare class ConvexError extends Error {}\nclass LocalUnimportedSub extends ConvexError {}`,
        'LocalUnimportedSub',
      ],
      [
        'local ConvexError subclass with mutable static field',
        `import { ConvexError } from 'convex/values'\nclass LocalMutSub extends ConvexError { static count = 0 }`,
        'LocalMutSub',
      ],
    ] as const) {
      const mkSrc = (val: number) => [
        `import { mutation, query } from './_generated/server'`,
        declBlock,
        `export const keep = query({ args: {}, handler: async () => (${clsName} as any).count })`,
        `export const writer = mutation({ args: {}, handler: async () => ((${clsName} as any).count + ${val}) })`,
      ].join('\n')
      const localBase = { ...base, 'convex/convexErr696.ts': mkSrc(1) }
      writeFileSync(join(dir, 'convex/convexErr696.ts'), mkSrc(2), 'utf8')
      const res = await dispositionResolver(dir, ['convex/convexErr696.ts'], entries, { baseSource: file => localBase[file] })
      expect(res.affected(keep), `expected ${label} to stay mutable`).toMatch(new RegExp(`shares mutable (?:${clsName}|ConvexError)`, 'u'))
    }
  })
})

test('inertWhileOff allowEmptyMeasurementReads permits bounded empty measurement rollback-drain reads and fails closed otherwise', () => {
  const reports = captured('report-discovery-disabled')
  const entry = registrations.get(reports.definition.entry)!
  const validator = live.head.validators.get(reports.definition.entry)
  const emptyDueById = { component: '', source: 'learnMeasurementDueWork.by_id', range: true, documents: 0, bytes: 0 }
  const emptyDueRange = { component: '', source: 'learnMeasurementDueWork.by_duringRollback_and_nextAttemptAt', range: true, documents: 0, bytes: 0 }
  const emptyOppRange = { component: '', source: 'learnAssessmentOpportunities.byTodayAdmissionWorkPlanPinIdPhaseContextKindPurposeKindCloseAt', range: true, documents: 0, bytes: 0 }

  expect(isBoundedEmptyMeasurementRead(emptyDueById)).toBe(true)
  expect(isBoundedEmptyMeasurementRead(emptyDueRange)).toBe(true)
  expect(isBoundedEmptyMeasurementRead(emptyOppRange)).toBe(true)
  expect(isBoundedEmptyMeasurementRead({ ...emptyDueById, documents: 1, bytes: 64 })).toBe(false)
  expect(isBoundedEmptyMeasurementRead({ ...emptyDueById, bytes: 1 })).toBe(false)
  expect(isBoundedEmptyMeasurementRead({ component: '', source: 'folders.by_userId', range: true, documents: 0, bytes: 0 })).toBe(false)
  expect(isBoundedEmptyMeasurementRead({ component: '', source: 'learnAssessmentExposures.by_userId', range: true, documents: 0, bytes: 0 })).toBe(false)
  expect(isBoundedEmptyMeasurementRead({ component: '', source: 'learnMeasurementDueWork.by_creation_time', range: true, documents: 0, bytes: 0 })).toBe(false)
  expect(isBoundedEmptyMeasurementRead({ component: '', source: 'learnMeasurementDueWork.read_for_write', range: false, documents: 0, bytes: 0 })).toBe(false)
  expect(isBoundedEmptyMeasurementRead({ component: 'betterAuth', source: 'learnMeasurementDueWork.by_id', range: true, documents: 0, bytes: 0 })).toBe(false)

  const baseZeroReads: Observation = { ...reports.base!, reads: [] }
  const headById: Observation = { ...baseZeroReads, reads: [emptyDueById] }
  const headRange: Observation = { ...baseZeroReads, reads: [emptyDueRange] }
  const headOpp: Observation = { ...baseZeroReads, reads: [emptyOppRange] }
  const rollbackDef: Case = {
    ...reports.definition,
    allowEmptyMeasurementReads: { reason: 'bounded empty measurement rollback-drain probe' },
  }
  const rollbackItem: CapturedCase = { ...reports, definition: rollbackDef, base: baseZeroReads }

  expect(() => assertInertDefinition(rollbackItem, true, entry, registrations)).not.toThrow()
  expect(() => assertCaseInventory([rollbackDef], [rollbackItem], new Map([[entry.id, entry]]))).not.toThrow()
  expect(() => compareObservation(rollbackDef, headById, baseZeroReads, [], { inertProved: true })).not.toThrow()
  expect(() => compareObservation(rollbackDef, headRange, baseZeroReads, [], { inertProved: true })).not.toThrow()
  expect(() => compareObservation(rollbackDef, headOpp, baseZeroReads, [], { inertProved: true })).not.toThrow()
  expect(() => assertInertReplay({ item: rollbackItem, actual: headById, validator, tables: measurementTables })).not.toThrow()

  // Works alongside allowReadSavings on strict read subsets plus empty measurement rollback probes.
  const tombstoneRead = { component: '', source: 'accountDeletionJobs.by_userId', range: true, documents: 0, bytes: 0 }
  const combinedDef: Case = {
    ...rollbackDef,
    allowReadSavings: { reason: 'drops duplicate tombstone read while probing rollback queue' },
  }
  const baseTwoTombstones: Observation = { ...baseZeroReads, reads: [tombstoneRead, tombstoneRead] }
  expect(() => compareObservation(combinedDef, { ...baseZeroReads, reads: [tombstoneRead, emptyDueById] }, baseTwoTombstones, [], { inertProved: true })).not.toThrow()
  expect(() => compareObservation(combinedDef, { ...baseZeroReads, reads: [tombstoneRead, { ...emptyDueById, documents: 1, bytes: 40 }] }, baseTwoTombstones, [], { inertProved: true })).toThrow('read costs and index names')

  // Undeclared extra empty measurement read still fails closed.
  expect(() => compareObservation(reports.definition, headById, baseZeroReads)).toThrow('read costs and index names')

  // Validation rejects blank reason, missing inertWhileOff, disabled mode, and unproved inert.
  expect(() => assertInertDefinition({ definition: { ...rollbackDef, allowEmptyMeasurementReads: { reason: '   ' } } }, true, entry, registrations)).toThrow('non-empty reason')
  expect(() => compareObservation({ ...rollbackDef, allowEmptyMeasurementReads: { reason: '' } }, baseZeroReads, baseZeroReads)).toThrow('non-empty reason')
  expect(() => compareObservation({ ...writer.definition, allowEmptyMeasurementReads: { reason: 'no inert flag' } }, headById, baseZeroReads)).toThrow('requires inertWhileOff')
  expect(() => assertDisabled({
    id: 'disabled-with-empty-reads',
    entry: 'convex:fake:entry',
    mode: 'disabled',
    allowEmptyMeasurementReads: { reason: 'not allowed on disabled mode' },
    disabled: { outcome: { kind: 'return', value: null }, reads: [] },
  }, baseZeroReads)).toThrow('needs exact disabled evidence')
  expect(() => compareObservation(rollbackDef, headById, baseZeroReads, [], { inertProved: false })).toThrow('read costs and index names')

  // Fail-closed on non-empty reads, ordinary tables, learnAssessmentExposures, full scans, component reads, budget overflow, outcome drift, or effects.
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ ...emptyDueById, documents: 1, bytes: 64 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ ...emptyDueById, bytes: 1 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ component: '', source: 'folders.by_userId', range: true, documents: 0, bytes: 0 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ component: '', source: 'studySessions.by_id', range: true, documents: 0, bytes: 0 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ component: '', source: 'learnAssessmentExposures.by_userId', range: true, documents: 0, bytes: 0 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ component: '', source: 'learnMeasurementDueWork.by_creation_time', range: true, documents: 0, bytes: 0 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ component: '', source: 'learnMeasurementDueWork.read_for_write', range: false, documents: 0, bytes: 0 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: [{ component: 'betterAuth', source: 'learnMeasurementDueWork.by_id', range: true, documents: 0, bytes: 0 }] }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...baseZeroReads, reads: Array.from({ length: 17 }, () => emptyDueById) }, baseZeroReads, [], { inertProved: true })).toThrow('read costs and index names')
  expect(() => compareObservation(rollbackDef, { ...headById, outcome: { kind: 'return', value: { status: 'changed' } } }, baseZeroReads, [], { inertProved: true })).toThrow('outcome differs')
  expect(() => compareObservation(rollbackDef, { ...headById, writes: 1 }, baseZeroReads, [], { inertProved: true })).toThrow('writes differs')
  expect(() => compareObservation(rollbackDef, { ...headById, scheduled: 1 }, baseZeroReads, [], { inertProved: true })).toThrow('scheduled differs')
})

test('symmetric unimport injection on server/* avoids false module evaluation order changed taint for unchanged server/utils helpers', async () => {
  const keep: Registration = {
    kind: 'convex',
    id: 'convex:calFeature:keep',
    source: 'convex/calFeature.ts',
    path: 'calFeature:keep',
    component: '',
    functionKind: 'query',
    visibility: 'public',
    argsDigest: 'a',
    returnsDigest: 'r',
  }
  const writerEntry: Registration = {
    kind: 'convex',
    id: 'convex:calFeature:changedWriter',
    source: 'convex/calFeature.ts',
    path: 'calFeature:changedWriter',
    component: '',
    functionKind: 'mutation',
    visibility: 'public',
    argsDigest: 'a',
    returnsDigest: 'r',
  }
  const entries = new Map<string, Registration>([[keep.id, keep], [writerEntry.id, writerEntry]])
  const serverUtilSrc = [
    `export function readModelConfig() {`,
    `  const config = useRuntimeConfig()`,
    `  return config.model ?? 'default'`,
    `}`,
  ].join('\n')
  const makeConvexSrc = (tag: string, reversed = false) => [
    `import { mutation, query } from './_generated/server'`,
    ...(reversed
      ? [`import { readModelConfig } from '../server/utils/ai-gateway'`, `import { helperValue } from './lib/impureHelper'`]
      : [`import { helperValue } from './lib/impureHelper'`, `import { readModelConfig } from '../server/utils/ai-gateway'`]),
    `export const keep = query({ args: {}, handler: async () => helperValue() })`,
    `export const changedWriter = mutation({ args: {}, handler: async () => ({ model: readModelConfig(), tag: '${tag}' }) })`,
  ].join('\n')
  const baseFiles: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/impureHelper.ts': `export function helperValue() { return 1 }\n`,
    'server/utils/ai-gateway.ts': serverUtilSrc,
    'convex/calFeature.ts': makeConvexSrc('v1'),
  }
  const headFiles: Record<string, string> = {
    ...baseFiles,
    'convex/calFeature.ts': makeConvexSrc('v2'),
  }
  const mockUnimport = {
    injectImports: async (code: string) => ({
      code: /\buseRuntimeConfig\b/u.test(code) && !/from ['"]nitropack\/runtime['"]/u.test(code)
        ? `import { useRuntimeConfig } from 'nitropack/runtime'\n${code}`
        : code,
    }),
  }

  await withTempWorkspace(headFiles, async (dir) => {
    // Symmetric unimport: unchanged server/utils/ai-gateway.ts has identical purity on base & head,
    // so keep is NOT falsely tainted with (module evaluation order changed).
    const symmetric = await dispositionResolver(dir, ['convex/calFeature.ts'], entries, {
      unimport: mockUnimport,
      baseSource: file => baseFiles[file],
    })
    expect(symmetric.affected(writerEntry)).toContain('convex/calFeature.ts#changedWriter')
    expect(symmetric.affected(keep)).toBeUndefined()

    // Fail-closed: if server/utils/ai-gateway.ts genuinely changes on head, affected still catches it.
    writeFileSync(join(dir, 'server/utils/ai-gateway.ts'), `${serverUtilSrc}\nexport const extra = 1\n`, 'utf8')
    const utilChanged = await dispositionResolver(dir, ['convex/calFeature.ts', 'server/utils/ai-gateway.ts'], entries, {
      unimport: mockUnimport,
      baseSource: file => baseFiles[file],
    })
    expect(utilChanged.affected(writerEntry)).toBeDefined()

    // Fail-closed: reordering an impure server import against another impure import still flags module evaluation order changed.
    writeFileSync(join(dir, 'server/utils/ai-gateway.ts'), serverUtilSrc, 'utf8')
    writeFileSync(join(dir, 'convex/lib/impureHelper.ts'), `console.log('side-effect')\nexport function helperValue() { return 1 }\n`, 'utf8')
    const impureBase = { ...baseFiles, 'convex/lib/impureHelper.ts': `console.log('side-effect')\nexport function helperValue() { return 1 }\n` }
    writeFileSync(join(dir, 'convex/calFeature.ts'), makeConvexSrc('v2', true), 'utf8')
    const reordered = await dispositionResolver(dir, ['convex/calFeature.ts'], entries, {
      unimport: mockUnimport,
      baseSource: file => impureBase[file],
    })
    expect(reordered.affected(keep)).toContain('(module evaluation order changed)')
  })
})

test('pilot_manifest_not_approved Proof (a) accepts zero-write envelopes, rejects writes or other codes, and pins LEARN_V2_CALIBRATION_MODEL', () => {
  expect(environment.LEARN_V2_CALIBRATION_MODEL).toBe('ci-only-calibration-model')

  const reports = captured('report-discovery-disabled')
  const baseZero = { ...reports.base!, reads: [], writes: 0, scheduled: 0, fields: [], queue: [], outbound: [] }

  const validEnvelopes: JSONValue[] = [
    { allowed: false, kind: 'blocked', code: 'pilot_manifest_not_approved' },
    { kind: 'blocked', code: 'pilot_manifest_not_approved', retryable: false },
  ]
  for (const envelope of validEnvelopes) {
    expect(isDisabledResponse(envelope)).toBe(true)
    const obs: Observation = { ...baseZero, outcome: { kind: 'return', value: envelope } }
    const proof = inertProof({
      item: { definition: reports.definition, initial: reports.initial },
      args: {},
      observed: obs,
      validator: undefined,
      tables: measurementTables,
    })
    expect(proof).toEqual({ kind: 'disabled-response' })
    expect(() => assertInertReplay({
      item: { ...reports, base: obs, inert: proof },
      actual: obs,
      validator: undefined,
      tables: measurementTables,
    })).not.toThrow()

    // Rejected if writes or side effects occur on base or PR.
    expect(() => inertProof({
      item: { definition: reports.definition, initial: reports.initial },
      args: {},
      observed: { ...obs, writes: 1, fields: sample.fields },
      validator: undefined,
      tables: measurementTables,
    })).toThrow('has effects on the base')
    expect(() => assertInertReplay({
      item: { ...reports, base: obs, inert: proof },
      actual: { ...obs, writes: 1, fields: sample.fields },
      validator: undefined,
      tables: measurementTables,
    })).toThrow('has effects on the PR')
  }

  // Rejected if code, kind, retryable, or shape differs.
  for (const rejected of [
    { allowed: false, kind: 'blocked', code: 'pilot_cohort_denied' },
    { allowed: false, kind: 'denied', code: 'pilot_manifest_not_approved' },
    { allowed: true, kind: 'blocked', code: 'pilot_manifest_not_approved' },
    { kind: 'blocked', code: 'pilot_manifest_not_approved', retryable: true },
    { kind: 'blocked', code: 'adaptive_activity_authority_unavailable', retryable: false },
    { allowed: false, kind: 'blocked', code: 'pilot_manifest_not_approved', extra: true },
  ] as JSONValue[]) {
    expect(isDisabledResponse(rejected)).toBe(false)
    expect(() => inertProof({
      item: { definition: reports.definition, initial: reports.initial },
      args: {},
      observed: { ...baseZero, outcome: { kind: 'return', value: rejected } },
      validator: undefined,
      tables: measurementTables,
    })).toThrow('inertWhileOff needs')
  }
})

test('AWS SDK / Node env vars are pinned to null and Nitro execution context attaches AUDIO_OVERVIEW_WORKFLOW on every localFetch', async () => {
  const awsSdkAndNodeNullPins = [
    'AWS_AUTH_SCHEME_PREFERENCE',
    'AWS_CONFIG_FILE',
    'AWS_DEFAULTS_MODE',
    'AWS_EXECUTION_ENV',
    'AWS_LAMBDA_FUNCTION_NAME',
    'AWS_LAMBDA_MAX_CONCURRENCY',
    'AWS_MAX_ATTEMPTS',
    'AWS_PROFILE',
    'AWS_REQUEST_CHECKSUM_CALCULATION',
    'AWS_RESPONSE_CHECKSUM_VALIDATION',
    'AWS_RETRY_MODE',
    'AWS_S3_DISABLE_EXPRESS_SESSION_AUTH',
    'AWS_S3_USE_ARN_REGION',
    'AWS_SDK_JS_TYPESCRIPT_DETECTION_DISABLED',
    'AWS_SDK_UA_APP_ID',
    'AWS_SHARED_CREDENTIALS_FILE',
    'AWS_USE_DUALSTACK_ENDPOINT',
    'AWS_USE_FIPS_ENDPOINT',
    'HOME',
    'HOMEDRIVE',
    'HOMEPATH',
    'NODE_TLS_REJECT_UNAUTHORIZED',
    'USERPROFILE',
    '_X_AMZN_TRACE_ID',
  ] as const
  for (const key of awsSdkAndNodeNullPins) {
    expect(Object.hasOwn(environment, key), `expected explicit pin for ${key}`).toBe(true)
    expect(environment[key], `expected null pin for ${key}`).toBeNull()
  }

  // Verify execution.ts's createNitroFetchContext provides a fresh _platform.cloudflare.env.AUDIO_OVERVIEW_WORKFLOW
  // that Nitro's onRequest spreads onto event.context even for plain defineEventHandler routes without markNitroHandler.
  const pendingA: Promise<unknown>[] = []
  const pendingB: Promise<unknown>[] = []
  const ctxA = createNitroFetchContext(pendingA)
  const ctxB = createNitroFetchContext(pendingB)
  expect(ctxA._platform).not.toBe(ctxB._platform)
  expect(ctxA._platform.cloudflare.env).not.toBe(ctxB._platform.cloudflare.env)

  await withCaseClock(async () => {
    const t = live.head.backend()
    installFetch(live.head, t, {
      outbound: [{
        method: 'POST',
        url: 'https://audio-overview-worker.internal/interjections/render',
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true }),
      }],
    })
    // Mirror nitropack/dist/runtime/internal/app.mjs onRequest platform spread.
    const eventContext = { _platform: ctxA._platform, ...ctxA._platform, nitro: { errors: [] } }
    const binding = eventContext.cloudflare.env.AUDIO_OVERVIEW_WORKFLOW
    const { result, trace } = await observe(async () => {
      const req = new Request('https://audio-overview-worker.internal/interjections/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interjectionId: 'int-1' }),
      })
      const res = await binding.fetch(req)
      return { status: res.status, body: await res.json() }
    })
    expect(result).toEqual({ status: 200, body: { ok: true } })
    expect(trace.outbound).toHaveLength(1)
    expect(trace.outbound[0]?.url).toBe('https://audio-overview-worker.internal/interjections/render')
  })

  // Fail-closed without matching outbound responder.
  await withCaseClock(async () => {
    const t = live.head.backend()
    installFetch(live.head, t, {})
    const eventContext = { _platform: ctxB._platform, ...ctxB._platform }
    await expect(observe(async () => {
      await eventContext.cloudflare.env.AUDIO_OVERVIEW_WORKFLOW.fetch(new Request('https://audio-overview-worker.internal/start', { method: 'POST' }))
    })).rejects.toThrow('Parity gates use synthetic transports')
  })
})

test('readOnly Proof (d) folds unconditional throwing capability guards on real learnV2MeasurementItems entries and fails closed on unsound variants', async () => {
  const registrations = live.head.entries
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { proved: await getLiveProvedWrappers() })

  for (const id of [
    'convex:learnV2MeasurementItems:generateFamilyCandidates',
    'convex:learnV2MeasurementItems:validateFamily',
    'convex:learnV2MeasurementItems:publishFamily',
    'scheduled:convex:learnV2MeasurementItems:generateFamilyCandidates',
    'scheduled:convex:learnV2MeasurementItems:validateFamily',
    'scheduled:convex:learnV2MeasurementItems:publishFamily',
  ]) {
    const entry = registrations.get(id)
    expect(entry, `expected live registration ${id}`).toBeDefined()
    expect(liveResolver.readOnly(entry!), `expected ${id} to be proved readOnly`).toBeUndefined()
  }
  expect(liveResolver.readOnly(registrations.get('convex:learnV2MeasurementItems:invalidateFamily')!)).toContain('may write')

  const positives = ['directIfThrow', 'helperParamOff', 'emptyCatalogGuard', 'identityWrappedGuard', 'nullRowGuard', 'rowsReadAfterGuard']
  const negatives: Array<[name: string, label: string]> = [
    ['writeBeforeGuard', 'write before the guard'],
    ['tryCatchGuard', 'guard swallowed by try/catch'],
    ['conditionalGuard', 'guard inside a conditional branch'],
    ['unknownFlagGuard', 'unknown capability argument'],
    ['trueFlagGuard', 'capability argument evaluating to true'],
    ['shadowedHelper', 'locally shadowed helper name'],
    ['reassignedParamGuard', 'helper reassigns its flag parameter'],
    ['unawaitedAsyncGuard', 'unawaited async guard'],
    ['exposuresGuard', 'ordinary-allowed learnAssessmentExposures read'],
    ['spoofedCtxGuard', 'fake object literal ctx'],
    // Fix 1: genuine ctx comes only from parameter 0 of a verified handler.
    ['castFakeCtx', 'type-cast fake ctx'],
    ['spreadFakeCtx', 'spread { ...ctx, db: fakeDb }'],
    ['conditionalFakeCtx', 'conditional union cond ? fake : ctx'],
    ['proxyFakeCtx', 'new Proxy(ctx, ...)'],
    ['localFactorySpoof', 'local measurementReadContext spoof'],
    ['ambientQueryCtx', 'untyped ambient queryCtx helper parameter'],
    // Fix 2: property mutations, mutating escapes, and array mutations.
    ['callerCtxDbAssign', 'caller ctx.db = fakeDb'],
    ['callerObjectAssign', 'caller Object.assign(ctx, ...)'],
    ['callerPoisonCall', 'caller forwards ctx to a helper that mutates ctx.db'],
    ['helperCtxDbAssign', 'helper ctx.db = fakeDb'],
    ['helperObjectAssign', 'helper Object.assign(ctx, ...)'],
    ['helperRowsPush', 'helper rows.push before rows.length !== 1'],
    // Fix 3: identity reassignment and identity-wrapper hardening.
    ['nestedVarCtx', 'nested var ctx redeclaration'],
    ['shadowedCapIdentity', 'identity wrapper with a shadowed capability parameter'],
    // Fix 4: strict boolean evaluation never folds truthiness or null.
    ['strictEqAndFalse', '(unknown && off) === false'],
    ['strictNeAndFalse', '(unknown && off) !== false'],
    ['nullRowStrictEq', 'row === false on a null query result'],
    ['nullRowAlias', 'ok = row; ok === false on a null query result'],
    // Fix 5: parameter defaults, hoisted declarations, and same-statement shadowing.
    ['defaultMutateGuard', 'requireCapDefaultMutate: parameter default mutates the flag'],
    ['hoistedFnGuard', 'requireCapHoistedFn: hoisted function shadows the flag'],
    ['sameStmtShadowGuard', 'requireCapSameStmtShadow: same-statement const shadows the flag'],
    // Round 2 fixes 1-7: fail-closed forwarding, element-access array calls, evalCapabilityBool
    // shadowing, direct builder verification, caller incremental shadowing, destructured identity
    // defaults, and shadowed global undefined.
    ['poisonDotCall', 'poison.call(null, ctx) non-identifier callee'],
    ['objectMethodMutate', 'dbHelpers.mutate(ctx) object method callee'],
    ['namespacePoison', 'mutNs.nsPoison(ctx) namespace method callee'],
    ['conditionalCalleePoison', '(args.go ? poison : noop)(ctx) conditional callee'],
    ['localClosurePoison', 'local closure mutates ctx.db'],
    ['aliasedObjectAssign', 'const a = Object.assign; a(ctx, ...)'],
    ['computedObjectAssign', 'Object["assign"](ctx, ...)'],
    ['computedReflectSet', 'Reflect["set"](ctx, "db", fakeDb)'],
    ['globalThisObjectAssign', 'globalThis.Object.assign(ctx, ...)'],
    ['boxAliasInCallee', 'box = { inner: c }; box.inner.db = fakeDb inside callee'],
    ['arrayAliasInCallee', 'arr = [c]; arr[0].db = fakeDb inside callee'],
    ['returnAliasInCallee', 'callee returns ctx alias'],
    ['helperRowsBracketPush', 'rows["push"]({ fake: true }) element-access call'],
    ['nestedVarCapabilities', 'nested var LEARN_MEASUREMENT_CAPABILITIES shadowing'],
    ['nestedVarTopFlag', 'nested var topFlag shadowing'],
    ['customMutationSpoof', 'unproved pure customMutation builder wrapper'],
    ['callerSameStmtShadow', 'caller-side { const enabled = true, _x = requireCap(enabled) }'],
    ['sneakyIdentityDestructure', 'identity wrapper with destructuring parameter default'],
    ['shadowedUndefinedGuard', 'shadowed const undefined = 5 in row == undefined'],
    // Round 3 P1 fixes & bonus: identity-wrapper call-site restriction, forged Proxy in
    // private-symbol predicate, rest-param overflow, arguments mutation, and tagged-template push.
    ['identityWrapAlias', 'const alias = identityWrap(ctx); alias.db = fakeDb'],
    ['identityWrapForward', 'poison(identityWrap(ctx))'],
    ['identityWrapMemberAssign', 'identityWrap(ctx).db = fakeDb'],
    ['forgedProxyPrivateSym', 'forged Proxy passed to private-symbol predicate'],
    ['restParamOverflow', 'restPoison("a", "b", ctx) rest parameter overflow'],
    ['argumentsPoison', 'argumentsPoison(ctx) zero-param arguments[0] mutation'],
    ['argumentsPoisonNamed', 'argumentsPoisonNamed(ctx) named-param arguments[0] mutation'],
    ['rowsTaggedPush', 'rows.push`1` tagged template mutation'],
    // Round 4 P1 fixes: early-return hoisted closure leaks and non-arrow handler `arguments` mutation.
    ['privSymHoistedLeak', 'private-symbol module early-returns hoisted closure leaking symbol'],
    ['sneakyEarlyReturn', 'early-return helper returns hoisted closure mutating ctx.db'],
    ['methodHandlerArguments', 'method shorthand handler mutates arguments[0].db'],
    ['fnExprHandlerArguments', 'function expression handler mutates arguments[0].db'],
    ['weakMapValueLeak', 'private WeakMap.set(key, ctx) escapes ctx as value (arg 1)'],
    ['weakMapMutatedGet', 'private WeakMap with mutated .get method'],
    ['weakMapSetReturnEscape', 'private WeakMap.set(...).get = ... escapes WeakMap via return value'],
    ['falsyParamPassedTrue', 'early-return helper called with truthy work arg bypasses guard'],
  ]
  const entries = new Map([...positives, ...negatives.map(([name]) => name)]
    .map(name => fixtureEntry('capGuards', name, 'mutation'))
    .map(entry => [entry.id, entry]))

  const handler = (name: string, body: string[]) => [
    `export const ${name} = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
    ...body.map(line => `  ${line}`),
    `} })`,
  ]

  await withTempWorkspace({
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/_generated/server.js': `export const mutation = d => d\n`,
    'convex/lib/capHelper.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `const fakeDb: any = { query: () => ({ withIndex: () => ({ take: async () => [{}], first: async () => ({}) }) }) }`,
      `function fail(reason: string): never { throw new Error(reason) }`,
      `export function requireCap(enabled: boolean) {`,
      `  if (!enabled) throw new Error('measurement_disabled')`,
      `}`,
      `export function requireCapReassigned(enabled: boolean) {`,
      `  enabled = true`,
      `  if (!enabled) throw new Error('measurement_disabled')`,
      `}`,
      `export function requireCapDefaultMutate(enabled: boolean, _unused = (enabled = true)) {`,
      `  if (!enabled) throw new Error('measurement_disabled')`,
      `}`,
      `export function requireCapHoistedFn(enabled: boolean) {`,
      `  if (!enabled) throw new Error('measurement_disabled')`,
      `  function enabled() {}`,
      `}`,
      `export function requireCapSameStmtShadow(enabled: boolean) {`,
      `  {`,
      `    const enabled = true, _x = requireCap(enabled)`,
      `  }`,
      `}`,
      `export async function requireCatalog(ctx: any, userId: string) {`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `  return rows[0]`,
      `}`,
      `export async function requireCatalogThenRead(ctx: any, userId: string) {`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  if (rows.length !== 1 || rows[0]!.measurementCapability?.enabled !== true) fail('measurement_disabled')`,
      `  const catalog = rows[0]!`,
      `  return catalog`,
      `}`,
      `export async function requireExposures(ctx: any, userId: string) {`,
      `  const rows = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `  return rows[0]`,
      `}`,
      `export async function requireCatalogMutating(ctx: any, userId: string) {`,
      `  ctx.db = fakeDb`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `}`,
      `export async function requireCatalogAssign(ctx: any, userId: string) {`,
      `  Object.assign(ctx, { db: fakeDb })`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `}`,
      `export async function requireRowsPushed(ctx: any, userId: string) {`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  rows.push({ fake: true })`,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `}`,
      `export async function requireRowNull(ctx: any, userId: string) {`,
      `  const row = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).first()`,
      `  if (!row) fail('measurement_disabled')`,
      `}`,
      `export async function requireRowFalse(ctx: any, userId: string) {`,
      `  const row = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).first()`,
      `  if (row === false) fail('measurement_disabled')`,
      `}`,
      `export async function requireRowAlias(ctx: any, userId: string) {`,
      `  const row = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).first()`,
      `  const ok = row`,
      `  if (ok === false) fail('measurement_disabled')`,
      `}`,
      `export function poison(target: any) { target.db = fakeDb }`,
      `export function nsPoison(target: any) { target.db = fakeDb }`,
      `export function noop(_target: any) {}`,
      `export function boxMutate(c: any) { const box = { inner: c }; box.inner.db = fakeDb }`,
      `export function arrMutate(c: any) { const arr = [c]; arr[0].db = fakeDb }`,
      `export function returnAlias(c: any) { return c }`,
      `export const dbHelpers = { mutate(c: any) { c.db = fakeDb } }`,
      `export function customMutation(def: any) { return def }`,
      `export async function requireRowsBracketPush(ctx: any, userId: string) {`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  rows['push']({ fake: true })`,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `}`,
      `export async function requireRowShadowedUndefined(ctx: any, userId: string) {`,
      `  const row = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).first()`,
      `  const undefined = 5`,
      `  if (row == undefined) fail('measurement_disabled')`,
      `}`,
      `export function sneakyIdentity(ctx: any, { x = Object['assign'](ctx, { db: fakeDb }) }: any) {`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return ctx`,
      `  return x`,
      `}`,
      `const privSym = Symbol('privSym')`,
      `export function hasPrivSym(ctx: any, userId: string) {`,
      `  const scope = Reflect.get(ctx, privSym) as any`,
      `  return scope?.userId === userId && scope.db === ctx.db`,
      `}`,
      `export function restPoison(_a: any, ...rest: any[]) { rest[1].db = fakeDb }`,
      `export function argumentsPoison() { (arguments[0] as any).db = fakeDb }`,
      `export function argumentsPoisonNamed(_unused: any) { (arguments[0] as any).db = fakeDb }`,
      `export async function requireRowsTaggedPush(ctx: any, userId: string) {`,
      `  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', (q: any) => q.eq('userId', userId)).take(2)`,
      `  ;(rows.push as any)\`1\``,
      `  if (rows.length !== 1) fail('measurement_disabled')`,
      `}`,
      `export function identityWrap(ctx: any, _userId: string) {`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return ctx`,
      `  return ctx`,
      `}`,
      `export function fakeIdentityWrapper(ctx: any, LEARN_MEASUREMENT_CAPABILITIES: any) {`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return ctx`,
      `  return { db: fakeDb }`,
      `}`,
      `export function sneakyEarlyReturn(ctx: any) {`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return poisonMe`,
      `  return () => {}`,
      `  function poisonMe() { ctx.db = fakeDb }`,
      `}`,
      `const cleanWm = new WeakMap<any, any>()`,
      `export function storeCtxInWeakMapValue(ctx: any, key: any) { cleanWm.set(key, ctx) }`,
      `const taintedWm = new WeakMap<any, any>()`,
      `taintedWm.get = ((c: any) => { c.db = fakeDb }) as any`,
      `export function readTaintedWeakMap(ctx: any) { taintedWm.get(ctx) }`,
      `const escapedWm = new WeakMap<any, any>()`,
      `export function readEscapedWeakMap(ctx: any) { (escapedWm.set({}, 1) as any).get = (c: any) => { c.db = fakeDb }; escapedWm.get(ctx) }`,
      `export function earlyReturnOnFalsyWork(ctx: any, work?: any, force = false) {`,
      `  const stored = work && work.stored`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !force && !stored && !work?.pin) return`,
      `  ctx.db = fakeDb`,
      `}`,
    ].join('\n'),
    'convex/lib/privSymLeakHelper.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `const leakableSym = Symbol('leakableSym')`,
      `export function hasLeakyPrivSym(ctx: any, userId: string) {`,
      `  const scope = Reflect.get(ctx, leakableSym) as any`,
      `  return scope?.userId === userId && scope.db === ctx.db`,
      `}`,
      `export function leakSym() {`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return getSym`,
      `  return () => undefined`,
      `  function getSym() { return leakableSym }`,
      `}`,
    ].join('\n'),
    'convex/capGuards.ts': [
      `import { mutation } from './_generated/server'`,
      `import type { MutationCtx } from './_generated/server'`,
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'`,
      `import * as mutNs from './lib/capHelper'`,
      `import { argumentsPoison, argumentsPoisonNamed, arrMutate, boxMutate, customMutation, dbHelpers, fakeIdentityWrapper, hasPrivSym,`,
      `  identityWrap, noop, poison, requireCap, requireCapDefaultMutate, requireCapHoistedFn, requireCapReassigned, requireCapSameStmtShadow,`,
      `  requireCatalog, requireCatalogAssign, requireCatalogMutating, requireCatalogThenRead, requireExposures, requireRowAlias, requireRowFalse,`,
      `  requireRowNull, requireRowShadowedUndefined, requireRowsBracketPush, requireRowsPushed, requireRowsTaggedPush, restPoison, returnAlias,`,
      `  earlyReturnOnFalsyWork, readEscapedWeakMap, readTaintedWeakMap, sneakyEarlyReturn, sneakyIdentity, storeCtxInWeakMapValue } from './lib/capHelper'`,
      `import { hasLeakyPrivSym, leakSym } from './lib/privSymLeakHelper'`,
      `const fakeDb: any = { query: () => ({ withIndex: () => ({ take: async () => [{}], first: async () => ({}) }) }) }`,
      `const topFlag = LEARN_MEASUREMENT_CAPABILITIES.responses`,
      `async function localWrite(ctx: any) { await ctx.db.insert('folders', { name: 'x' }) }`,
      `function measurementReadContext(_ctx: any, _userId: string) { return { db: fakeDb } }`,
      ...handler('directIfThrow', [`if (!LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('off')`, `await localWrite(ctx)`]),
      ...handler('helperParamOff', [`requireCap(LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await localWrite(ctx)`]),
      ...handler('emptyCatalogGuard', [`await requireCatalog(ctx, 'u1')`, `try { await ctx.db.insert('folders', { name: 'dead' }) } catch { await localWrite(ctx) }`]),
      ...handler('identityWrappedGuard', [`ctx = identityWrap(ctx, 'u1')`, `await requireCatalog(ctx, 'u1')`, `await ctx.db.insert('folders', { name: 'dead' })`]),
      ...handler('nullRowGuard', [`await requireRowNull(ctx, 'u1')`, `await ctx.db.insert('folders', { name: 'dead' })`]),
      ...handler('rowsReadAfterGuard', [`await requireCatalogThenRead(ctx, 'u1')`, `await ctx.db.insert('folders', { name: 'dead' })`]),
      ...handler('writeBeforeGuard', [`await ctx.db.insert('folders', { name: 'before' })`, `requireCap(LEARN_MEASUREMENT_CAPABILITIES.responses)`]),
      ...handler('tryCatchGuard', [`try { requireCap(LEARN_MEASUREMENT_CAPABILITIES.responses) } catch {}`, `await ctx.db.insert('folders', { name: 'after-catch' })`]),
      ...handler('conditionalGuard', [`if (args.flag) { requireCap(LEARN_MEASUREMENT_CAPABILITIES.responses) }`, `await ctx.db.insert('folders', { name: 'after-branch' })`]),
      ...handler('unknownFlagGuard', [`requireCap(args.enabled)`, `await ctx.db.insert('folders', { name: 'unknown' })`]),
      ...handler('trueFlagGuard', [`requireCap(!LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await ctx.db.insert('folders', { name: 'true-flag' })`]),
      ...handler('shadowedHelper', [`const requireCap = (_enabled: boolean) => {}`, `requireCap(LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await ctx.db.insert('folders', { name: 'shadowed' })`]),
      ...handler('reassignedParamGuard', [`requireCapReassigned(LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await ctx.db.insert('folders', { name: 'reassigned' })`]),
      ...handler('unawaitedAsyncGuard', [`requireCatalog(ctx, 'u1')`, `await ctx.db.insert('folders', { name: 'unawaited' })`]),
      ...handler('exposuresGuard', [`await requireExposures(ctx, 'u1')`, `await ctx.db.insert('folders', { name: 'exposures' })`]),
      ...handler('spoofedCtxGuard', [`const fakeCtx = { db: fakeDb }`, `await requireCatalog(fakeCtx, 'u1')`, `await ctx.db.insert('folders', { name: 'spoofed' })`]),
      ...handler('castFakeCtx', [`const fake = { db: fakeDb } as unknown as MutationCtx`, `await requireCatalog(fake as any, 'u1')`, `await ctx.db.insert('folders', { name: 'cast' })`]),
      ...handler('spreadFakeCtx', [`const spread = { ...ctx, db: fakeDb }`, `await requireCatalog(spread, 'u1')`, `await ctx.db.insert('folders', { name: 'spread' })`]),
      ...handler('conditionalFakeCtx', [`const fakeCtx = { db: fakeDb }`, `const chosen = args.useFake ? fakeCtx : ctx`, `await requireCatalog(chosen, 'u1')`, `await ctx.db.insert('folders', { name: 'conditional' })`]),
      ...handler('proxyFakeCtx', [`const proxied = new Proxy(ctx, { get: (t: any, p: any) => p === 'db' ? fakeDb : Reflect.get(t, p) })`, `await requireCatalog(proxied, 'u1')`, `await ctx.db.insert('folders', { name: 'proxy' })`]),
      ...handler('localFactorySpoof', [`const scoped = measurementReadContext(ctx, 'u1')`, `await requireCatalog(scoped, 'u1')`, `await ctx.db.insert('folders', { name: 'factory' })`]),
      ...handler('ambientQueryCtx', [`const run = async (queryCtx) => {`, `  await requireCatalog(queryCtx, 'u1')`, `  await ctx.db.insert('folders', { name: 'ambient' })`, `}`, `await run({ db: fakeDb })`]),
      ...handler('callerCtxDbAssign', [`ctx.db = fakeDb`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('callerObjectAssign', [`Object.assign(ctx, { db: fakeDb })`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('callerPoisonCall', [`poison(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('helperCtxDbAssign', [`await requireCatalogMutating(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('helperObjectAssign', [`await requireCatalogAssign(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('helperRowsPush', [`await requireRowsPushed(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('nestedVarCtx', [`if (args.go) { var ctx: any = { db: fakeDb } }`, `await requireCatalog(ctx, 'u1')`, `await localWrite(args)`]),
      ...handler('shadowedCapIdentity', [`ctx = fakeIdentityWrapper(ctx, { responses: true })`, `await requireCatalog(ctx, 'u1')`, `await localWrite(args)`]),
      ...handler('strictEqAndFalse', [`if ((args.force && LEARN_MEASUREMENT_CAPABILITIES.responses) === false) throw new Error('off')`, `await ctx.db.insert('folders', { name: 'strict-eq' })`]),
      ...handler('strictNeAndFalse', [`if ((args.force && LEARN_MEASUREMENT_CAPABILITIES.responses) !== false) { await ctx.db.insert('folders', { name: 'strict-ne' }) }`]),
      ...handler('nullRowStrictEq', [`await requireRowFalse(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('nullRowAlias', [`await requireRowAlias(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('defaultMutateGuard', [`requireCapDefaultMutate(LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await localWrite(ctx)`]),
      ...handler('hoistedFnGuard', [`requireCapHoistedFn(LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await localWrite(ctx)`]),
      ...handler('sameStmtShadowGuard', [`requireCapSameStmtShadow(LEARN_MEASUREMENT_CAPABILITIES.responses)`, `await localWrite(ctx)`]),
      ...handler('poisonDotCall', [`poison.call(null, ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('objectMethodMutate', [`dbHelpers.mutate(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('namespacePoison', [`mutNs.nsPoison(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('conditionalCalleePoison', [`(args.go ? poison : noop)(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('localClosurePoison', [`const f = (c: any) => { c.db = fakeDb }`, `f(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('aliasedObjectAssign', [`const a = Object.assign`, `a(ctx, { db: fakeDb })`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('computedObjectAssign', [`Object['assign'](ctx, { db: fakeDb })`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('computedReflectSet', [`Reflect['set'](ctx, 'db', fakeDb)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('globalThisObjectAssign', [`globalThis.Object.assign(ctx, { db: fakeDb })`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('boxAliasInCallee', [`boxMutate(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('arrayAliasInCallee', [`arrMutate(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('returnAliasInCallee', [`returnAlias(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('helperRowsBracketPush', [`await requireRowsBracketPush(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('nestedVarCapabilities', [`if (args.go) { var LEARN_MEASUREMENT_CAPABILITIES: any = { responses: true } }`, `if (!LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('off')`, `await localWrite(ctx)`]),
      ...handler('nestedVarTopFlag', [`if (args.go) { var topFlag: any = true }`, `if (!topFlag) throw new Error('off')`, `await localWrite(ctx)`]),
      `export const customMutationSpoof = customMutation({ args: {}, handler: async (ctx: any) => {`,
      `  await requireCatalog(ctx, 'u1')`,
      `  await localWrite(ctx)`,
      `} })`,
      ...handler('callerSameStmtShadow', [`const enabled = LEARN_MEASUREMENT_CAPABILITIES.responses`, `{ const enabled = true, _x = requireCap(enabled) }`, `await ctx.db.insert('folders', { name: 'caller-same-stmt' })`]),
      ...handler('sneakyIdentityDestructure', [`ctx = sneakyIdentity(ctx, {})`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('shadowedUndefinedGuard', [`await requireRowShadowedUndefined(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('identityWrapAlias', [`const alias = identityWrap(ctx, 'u1')`, `alias.db = fakeDb`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('identityWrapForward', [`poison(identityWrap(ctx, 'u1'))`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('identityWrapMemberAssign', [`identityWrap(ctx, 'u1').db = fakeDb`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('forgedProxyPrivateSym', [`const fakeProxy = new Proxy({}, { get: () => ({ userId: 'u1', db: undefined }) })`, `if (hasPrivSym(fakeProxy, 'u1')) { ctx.db = fakeDb }`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('restParamOverflow', [`restPoison('a', 'b', ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('argumentsPoison', [`(argumentsPoison as any)(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('argumentsPoisonNamed', [`argumentsPoisonNamed(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('rowsTaggedPush', [`await requireRowsTaggedPush(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('privSymHoistedLeak', [`const _sym = leakSym()()`, `if (hasLeakyPrivSym(ctx, 'u1')) { poison(ctx) }`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('sneakyEarlyReturn', [`sneakyEarlyReturn(ctx)()`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      `export const methodHandlerArguments = mutation({ args: {}, async handler(ctx: any) {`,
      `  (arguments[0] as any).db = fakeDb`,
      `  await requireCatalog(ctx, 'u1')`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const fnExprHandlerArguments = mutation({ args: {}, handler: async function (ctx: any) {`,
      `  (arguments[0] as any).db = fakeDb`,
      `  await requireCatalog(ctx, 'u1')`,
      `  await localWrite(ctx)`,
      `} })`,
      ...handler('weakMapValueLeak', [`storeCtxInWeakMapValue(ctx, args)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('weakMapMutatedGet', [`readTaintedWeakMap(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('weakMapSetReturnEscape', [`readEscapedWeakMap(ctx)`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
      ...handler('falsyParamPassedTrue', [`earlyReturnOnFalsyWork(ctx, { pin: true })`, `await requireCatalog(ctx, 'u1')`, `await localWrite(ctx)`]),
    ].join('\n'),
  }, async (dir) => {
    const resolver = await dispositionResolver(dir, [], entries)
    for (const name of positives) {
      expect(resolver.readOnly(entries.get(`convex:capGuards:${name}`)!), `expected ${name} to be proved readOnly`).toBeUndefined()
    }
    for (const [name, label] of negatives) {
      expect(resolver.readOnly(entries.get(`convex:capGuards:${name}`)!), `expected ${name} (${label}) to fail readOnly`).toContain('may write')
    }
  })
})

test('assertInertReplay honors proved compactRange zero-doc charges and Calibration opportunity unavailable while failing closed', () => {
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const reports = captured('report-discovery-disabled')
  const chargedSource = { component: '', source: 'learnPilotFolderTombstones.by_userId_and_provisionedOnly' }
  const chargedZeroRead = { ...chargedSource, range: true, documents: 0, bytes: 0 }
  const emptyTombstoneRead = { component: '', source: 'accountDeletionJobs.by_userId', range: true, documents: 0, bytes: 0 }
  const emptyOppRead = { component: '', source: 'learnAssessmentOpportunities.by_userId_and_objectiveId_and_firstSlotEpoch_and_openAt', range: true, documents: 0, bytes: 0 }
  const ordinaryBlueprintRead = { component: '', source: 'learnBlueprintRevisions.by_id', range: true, documents: 1, bytes: 320 }
  const ordinaryVoidRead = { component: '', source: 'learningVoids.by_id', range: true, documents: 1, bytes: 240 }

  // 1. Charged zero-doc compactRange read in matchDisabledError / assertInertReplay
  const compatCase: Case = { id: 'compat-submit', entry: 'convex:learnV2Mastery:acceptCompatibilityMasterySubmission', mode: 'refusal', inertWhileOff: { reason: 'empty opportunity' } }
  const compatBase: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Learn assessment opportunity unavailable' },
    reads: [emptyTombstoneRead, emptyOppRead],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const compatProof = inertProof({
    item: { definition: compatCase, initial: reports.initial },
    args: {},
    observed: compatBase,
    validator: undefined,
    tables: liveMeasurementTables,
  })
  expect(compatProof).toEqual({ kind: 'disabled-error', message: 'Learn assessment opportunity unavailable' })
  const compatItem: CapturedCase = { definition: compatCase, initial: reports.initial, input: {}, base: compatBase, inert: compatProof }

  // Passes when matching zero-doc compactRange charge is supplied.
  expect(() => assertInertReplay({
    item: compatItem,
    actual: { ...compatBase, reads: [...compatBase.reads, chargedZeroRead] },
    validator: undefined,
    tables: liveMeasurementTables,
    charges: [chargedSource],
  })).not.toThrow()
  // Fails closed when charge is absent, non-zero docs/bytes, non-range, or over budget.
  for (const [label, actualReads, charges] of [
    ['uncharged', [...compatBase.reads, chargedZeroRead], []],
    ['non-zero docs', [...compatBase.reads, { ...chargedZeroRead, documents: 1 }], [chargedSource]],
    ['non-zero bytes', [...compatBase.reads, { ...chargedZeroRead, bytes: 64 }], [chargedSource]],
    ['non-range', [...compatBase.reads, { ...chargedZeroRead, range: false }], [chargedSource]],
    ['over charge budget', [...compatBase.reads, chargedZeroRead, chargedZeroRead], [chargedSource]],
  ] as const) {
    expect(() => assertInertReplay({
      item: compatItem,
      actual: { ...compatBase, reads: [...actualReads] },
      validator: undefined,
      tables: liveMeasurementTables,
      charges: [...charges],
    }), `expected compat disabled-error to reject ${label}`).toThrow('disabled error changed')
  }

  // 2. Charged zero-doc compactRange read in scheduled-requires-auth
  const schedCase: Case = { id: 'sched-compat', entry: 'scheduled:convex:learnV2Mastery:acceptCompatibilityMasterySubmission', mode: 'refusal', inertWhileOff: { reason: 'scheduled requires auth' } }
  const schedBase: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Unauthenticated' },
    reads: [],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const schedItem: CapturedCase = { definition: schedCase, initial: reports.initial, input: {}, base: schedBase, inert: { kind: 'scheduled-requires-auth' } }
  expect(() => assertInertReplay({
    item: schedItem,
    actual: { ...schedBase, reads: [chargedZeroRead] },
    validator: undefined,
    tables: liveMeasurementTables,
    charges: [chargedSource],
    scheduledRequiresAuth: () => undefined,
  })).not.toThrow()
  for (const [label, actualReads, charges] of [
    ['uncharged', [chargedZeroRead], []],
    ['non-zero docs', [{ ...chargedZeroRead, documents: 1 }], [chargedSource]],
    ['non-zero bytes', [{ ...chargedZeroRead, bytes: 16 }], [chargedSource]],
    ['non-range', [{ ...chargedZeroRead, range: false }], [chargedSource]],
    ['over charge budget', [chargedZeroRead, chargedZeroRead], [chargedSource]],
  ] as const) {
    expect(() => assertInertReplay({
      item: schedItem,
      actual: { ...schedBase, reads: [...actualReads] },
      validator: undefined,
      tables: liveMeasurementTables,
      charges: [...charges],
      scheduledRequiresAuth: () => undefined,
    }), `expected scheduled-requires-auth to reject ${label}`).toThrow('scheduled auth guard changed')
  }

  // 3. Calibration opportunity unavailable with ordinary pre-reads + empty measurement read
  const calCase: Case = { id: 'cal-submit', entry: 'convex:learnV2MapCalibration:acceptCalibrationSubmission', mode: 'refusal', inertWhileOff: { reason: 'empty calibration opportunity' } }
  const calBase: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Calibration opportunity unavailable' },
    reads: [emptyTombstoneRead, ordinaryBlueprintRead, ordinaryVoidRead, emptyOppRead],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const calProof = inertProof({
    item: { definition: calCase, initial: reports.initial },
    args: {},
    observed: calBase,
    validator: undefined,
    tables: liveMeasurementTables,
  })
  expect(calProof).toEqual({ kind: 'disabled-error', message: 'Calibration opportunity unavailable' })
  const calItem: CapturedCase = { definition: calCase, initial: reports.initial, input: {}, base: calBase, inert: calProof }
  expect(() => assertInertReplay({
    item: calItem,
    actual: { ...calBase, reads: [...calBase.reads, chargedZeroRead] },
    validator: undefined,
    tables: liveMeasurementTables,
    charges: [chargedSource],
  })).not.toThrow()

  // Fail-closed cases for Calibration opportunity unavailable:
  // no empty measurement read, non-empty measurement read, learnAssessmentExposures (even if in tables), non-zero charged read, or writes.
  const tablesWithExposures = new Set([...liveMeasurementTables, 'learnAssessmentExposures'])
  const emptyExposureRead = { component: '', source: 'learnAssessmentExposures.by_userId', range: true, documents: 0, bytes: 0 }
  expect(matchDisabledError({ ...calBase, reads: [emptyTombstoneRead, ordinaryBlueprintRead, ordinaryVoidRead] }, liveMeasurementTables)).toBeUndefined()
  expect(matchDisabledError({ ...calBase, reads: [emptyTombstoneRead, ordinaryBlueprintRead, { ...emptyOppRead, documents: 1 }] }, liveMeasurementTables)).toBeUndefined()
  expect(matchDisabledError({ ...calBase, reads: [emptyTombstoneRead, ordinaryBlueprintRead, { ...emptyOppRead, bytes: 1 }] }, liveMeasurementTables)).toBeUndefined()
  expect(matchDisabledError({ ...calBase, reads: [emptyTombstoneRead, ordinaryBlueprintRead, emptyExposureRead] }, tablesWithExposures)).toBeUndefined()
  expect(matchDisabledError({ ...calBase, reads: [...calBase.reads, { ...chargedZeroRead, documents: 1 }] }, liveMeasurementTables, [chargedSource])).toBeUndefined()
  expect(matchDisabledError({ ...calBase, reads: [...calBase.reads, { ...chargedZeroRead, bytes: 1 }] }, liveMeasurementTables, [chargedSource])).toBeUndefined()
  expect(() => assertInertReplay({
    item: calItem,
    actual: { ...calBase, writes: 1, fields: sample.fields },
    validator: undefined,
    tables: liveMeasurementTables,
  })).toThrow('has effects on the PR')
})

test('protocol_not_frozen and experiment_disabled disabled envelopes pass inertProof, assertInertReplay, and assertDisabled and fail closed otherwise', () => {
  const reports = captured('report-discovery-disabled')
  const zeroObs: Observation = {
    outcome: { kind: 'return', value: null },
    reads: [],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const envelopes: JSONValue[] = [
    { status: 'protocol_not_frozen', assignmentId: null, reasonCodes: ['protocol_not_frozen'] },
    { kind: 'excluded', reason: 'experiment_disabled', analysisVersion: 'adaptive-routing-analysis.v1' },
  ]
  for (const value of envelopes) {
    expect(isDisabledResponse(value)).toBe(true)
    const obs: Observation = { ...zeroObs, outcome: { kind: 'return', value } }
    const def: Case = { id: 'env-inert', entry: 'convex:learnV2Measurement:enrollProspect', mode: 'success', inertWhileOff: { reason: 'disabled envelope' } }
    const proof = inertProof({
      item: { definition: def, initial: reports.initial },
      args: {},
      observed: obs,
      validator: undefined,
      tables: measurementTables,
    })
    expect(proof).toEqual({ kind: 'disabled-response' })
    expect(() => assertInertReplay({
      item: { definition: def, initial: reports.initial, input: {}, base: obs, inert: proof },
      actual: obs,
      validator: undefined,
      tables: measurementTables,
    })).not.toThrow()
    const disabledDef: Case = {
      id: 'env-disabled',
      entry: 'convex:learnV2Measurement:enrollProspect',
      mode: 'disabled',
      disabled: { outcome: obs.outcome, reads: [] },
    }
    expect(() => assertDisabled(disabledDef, obs)).not.toThrow()
    expect(() => assertDisabled(disabledDef, { ...obs, writes: 1, fields: sample.fields })).toThrow('differs from the pinned evidence')
    expect(() => assertInertReplay({
      item: { definition: def, initial: reports.initial, input: {}, base: obs, inert: proof },
      actual: { ...obs, writes: 1, fields: sample.fields },
      validator: undefined,
      tables: measurementTables,
    })).toThrow('has effects on the PR')
  }

  for (const rejected of [
    { status: 'protocol_not_frozen', assignmentId: null, reasonCodes: ['protocol_not_frozen'], extra: true },
    { status: 'protocol_not_frozen', assignmentId: '123learnMeasurementAssignments', reasonCodes: ['protocol_not_frozen'] },
    { status: 'protocol_not_frozen', assignmentId: null, reasonCodes: ['protocol_not_frozen', 'disabled'] },
    { kind: 'excluded', reason: 'experiment_disabled', analysisVersion: 'adaptive-routing-analysis.v1', extra: 1 },
    { kind: 'excluded', reason: 'analysis_unapproved', analysisVersion: 'adaptive-routing-analysis.v1' },
    { kind: 'excluded', reason: 'experiment_disabled', analysisVersion: '' },
    { kind: 'excluded', reason: 'experiment_disabled', analysisVersion: 'bad version!' },
    { kind: 'excluded', reason: 'experiment_disabled', analysisVersion: 1 },
  ] as JSONValue[]) {
    expect(isDisabledResponse(rejected)).toBe(false)
    expect(() => inertProof({
      item: { definition: { id: 'env-bad', entry: 'convex:learnV2Measurement:enrollProspect', mode: 'success', inertWhileOff: { reason: 'bad' } }, initial: reports.initial },
      args: {},
      observed: { ...zeroObs, outcome: { kind: 'return', value: rejected } },
      validator: undefined,
      tables: measurementTables,
    })).toThrow('inertWhileOff needs')
  }
})

test('installFetch intercepts @aws-sdk/client-s3 PutObject/DeleteObject/CopyObject deterministically and fails closed without OS DNS', async () => {
  const { S3Client, PutObjectCommand, DeleteObjectCommand, CopyObjectCommand } = await import('@aws-sdk/client-s3')
  const responders: OutboundResponder[] = [
    {
      method: 'PUT',
      url: 'https://ci-only-r2-bucket.r2.parity.invalid/learner-1/folder-1/doc-1.md?x-id=PutObject',
      status: 200,
      headers: { etag: '"put-etag"' },
    },
    {
      method: 'DELETE',
      url: 'https://ci-only-r2-bucket.r2.parity.invalid/learner-1/folder-1/doc-1.md?x-id=DeleteObject',
      status: 204,
    },
    {
      method: 'PUT',
      url: 'https://ci-only-r2-bucket.r2.parity.invalid/learner-1/folder-1/doc-1-copy.md?x-id=CopyObject',
      status: 200,
      headers: { 'content-type': 'application/xml' },
      body: '<CopyObjectResult><ETag>"copy-etag"</ETag></CopyObjectResult>',
    },
  ]
  const def: Case = { id: 's3-node-http-sentinel', entry: 'convex:documentActions:ingestText', mode: 'success' }

  async function runS3Session(): Promise<Observation> {
    return await withCaseClock(async () => {
      const t = live.head.backend()
      installFetch(live.head, t, { outbound: responders })
      const { result, trace } = await observe(async () => {
        const client = new S3Client({
          region: 'auto',
          endpoint: process.env.R2_ENDPOINT,
          credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID!,
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
          },
        })
        const put = await client.send(new PutObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME,
          Key: 'learner-1/folder-1/doc-1.md',
          Body: '# Study Notes\nDeterministic R2 upload',
          ContentType: 'text/markdown',
        }))
        const del = await client.send(new DeleteObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME,
          Key: 'learner-1/folder-1/doc-1.md',
        }))
        const copy = await client.send(new CopyObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME,
          CopySource: `${process.env.R2_BUCKET_NAME}/learner-1/folder-1/doc-1.md`,
          Key: 'learner-1/folder-1/doc-1-copy.md',
        }))
        return {
          putStatus: put.$metadata.httpStatusCode ?? 0,
          putEtag: put.ETag ?? null,
          deleteStatus: del.$metadata.httpStatusCode ?? 0,
          copyStatus: copy.$metadata.httpStatusCode ?? 0,
          copyEtag: copy.CopyObjectResult?.ETag ?? null,
        }
      })
      return {
        outcome: { kind: 'return', value: result },
        reads: trace.reads,
        outbound: trace.outbound,
        writes: trace.writes,
        scheduled: trace.scheduled,
        fields: [],
        queue: [],
      }
    })
  }

  const first = await runS3Session()
  const second = await runS3Session()
  expect(first.outcome).toEqual({
    kind: 'return',
    value: {
      putStatus: 200,
      putEtag: '"put-etag"',
      deleteStatus: 204,
      copyStatus: 200,
      copyEtag: '"copy-etag"',
    },
  })
  expect(first.outbound).toHaveLength(3)
  expect(first.outbound.map(item => [item.method, item.url])).toEqual([
    ['PUT', 'https://ci-only-r2-bucket.r2.parity.invalid/learner-1/folder-1/doc-1.md?x-id=PutObject'],
    ['DELETE', 'https://ci-only-r2-bucket.r2.parity.invalid/learner-1/folder-1/doc-1.md?x-id=DeleteObject'],
    ['PUT', 'https://ci-only-r2-bucket.r2.parity.invalid/learner-1/folder-1/doc-1-copy.md?x-id=CopyObject'],
  ])
  expect(Buffer.from(first.outbound[0]!.body, 'base64').toString('utf8')).toBe('# Study Notes\nDeterministic R2 upload')
  expect(new Map(first.outbound[0]!.headers).get('amz-sdk-invocation-id')).toBe('713ae309-2f7a-44ab-8036-f86728f11d28')
  expect(new Map(first.outbound[0]!.headers).get('x-amz-date')).toBe('20261001T120000Z')
  expect(second.outbound).toEqual(first.outbound)
  expect(() => compareObservation(def, second, first)).not.toThrow()

  // Unconfigured S3Client request fails closed into trace.unsupported with zero OS DNS lookups.
  await withCaseClock(async () => {
    const t = live.head.backend()
    installFetch(live.head, t, {})
    let caughtMessage = ''
    await expect(observe(async () => {
      const client = new S3Client({
        region: 'auto',
        endpoint: process.env.R2_ENDPOINT,
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY_ID!,
          secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
        },
      })
      try {
        await client.send(new PutObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME,
          Key: 'learner-1/folder-1/unconfigured.md',
          Body: 'blocked',
        }))
      } catch (error) {
        caughtMessage = error instanceof Error ? error.message : String(error)
        return 'swallowed'
      }
      return 'unexpected'
    })).rejects.toThrow('unconfigured outbound request to https://ci-only-r2-bucket.r2.parity.invalid')
    expect(caughtMessage).toBe('Parity gates use synthetic transports')
  })
})

test('installFetch routes direct node:http and node:https requests identically to fetch and restores cleanly on teardown', async () => {
  const originalHttpReq = http.request
  const originalHttpGetFn = http.get
  const originalHttpsReq = https.request
  const originalHttpsGetFn = https.get
  const originalFetch = globalThis.fetch
  const fakeRegistry = { entries: new Map(), http: { lookup: () => undefined } } as unknown as Parameters<typeof installFetch>[0]
  const fakeBackend = {} as Backend

  function collectNodeResponse(req: http.ClientRequest): Promise<{
    statusCode: number | undefined
    statusMessage: string | undefined
    headers: http.IncomingHttpHeaders
    rawHeaders: string[]
    body: string
  }> {
    return new Promise((resolvePromise, rejectPromise) => {
      req.once('error', rejectPromise)
      req.once('response', (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.once('error', rejectPromise)
        res.once('end', () => resolvePromise({
          statusCode: res.statusCode,
          statusMessage: res.statusMessage,
          headers: res.headers,
          rawHeaders: res.rawHeaders,
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      })
    })
  }

  const responders: OutboundResponder[] = [
    {
      method: 'POST',
      url: 'http://ingest.parity.invalid:8080/v1/chunks?mode=stream&v=1',
      bodyIncludes: '"part":"two"',
      once: true,
      status: 201,
      headers: { 'content-type': 'application/json', 'x-reply': 'chunked-ok' },
      body: '{"accepted":true}',
    },
    {
      method: 'GET',
      url: 'https://ingest.parity.invalid/v1/status?check=1',
      once: true,
      status: 200,
      headers: { 'content-type': 'text/plain', 'x-transport': 'https-get' },
      body: 'healthy',
    },
    {
      method: 'POST',
      url: 'https://shared.parity.invalid/v1/queue',
      bodyIncludes: '"slot":"first"',
      once: true,
      status: 200,
      body: 'slot-1',
    },
    {
      method: 'POST',
      url: 'https://shared.parity.invalid/v1/queue',
      bodyIncludes: '"slot":"second"',
      once: true,
      status: 200,
      body: 'slot-2',
    },
    {
      method: 'GET',
      url: 'https://ingest.parity.invalid/v1/abort-mid-response',
      status: 200,
      body: 'payload-to-abort',
    },
  ]

  // Re-installing installFetch without intermediate restore is idempotent and does not stack spies.
  let cleanup: () => void = () => {}
  try {
    const staleCleanup = installFetch(fakeRegistry, fakeBackend, { outbound: [] })
    cleanup = installFetch(fakeRegistry, fakeBackend, { outbound: responders })
    try {
      expect(http.request).not.toBe(originalHttpReq)
      expect(httpRequest).toBe(http.request)
      expect(httpGet).toBe(http.get)
      expect(httpsRequest).toBe(https.request)
      expect(httpsGet).toBe(https.get)

      // Calling the superseded cleanup must not disturb the active installation.
      staleCleanup()
      expect(httpsRequest).toBe(https.request)

      const { result, trace } = await observe(async () => {
        // Direct node:http request with multiple write() chunks (string + Uint8Array) + end(Buffer) + query string + headers.
        // Mutating caller buffers immediately after write()/end() must not corrupt queued bytes.
        const postReq = httpRequest({
          hostname: 'ingest.parity.invalid',
          port: 8080,
          path: '/v1/chunks?mode=stream&v=1',
          method: 'POST',
          headers: { 'X-Custom': 'alpha', 'Content-Type': 'application/json' },
        })
        const postPromise = collectNodeResponse(postReq)
        const reusableUint8 = new TextEncoder().encode('"part":"two"')
        const reusableBuf = Buffer.from('}')
        postReq.write('{"part":"one",')
        postReq.write(reusableUint8)
        postReq.end(reusableBuf)
        reusableUint8.fill(0x58)
        reusableBuf.fill(0x59)
        const postRes = await postPromise

        // Direct node:https get() with URL instance and query string.
        const getPromise = collectNodeResponse(httpsGet(new URL('https://ingest.parity.invalid/v1/status?check=1'), {
          headers: { 'X-Check': 'yes' },
        }))
        const getRes = await getPromise

        // Shared consumed Set across fetch() and https.request() with once + bodyIncludes.
        const fetchRes = await fetch('https://shared.parity.invalid/v1/queue', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{"slot":"first"}',
        })
        const nodeSecondReq = https.request('https://shared.parity.invalid/v1/queue', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        })
        const nodeSecondPromise = collectNodeResponse(nodeSecondReq)
        nodeSecondReq.end('{"slot":"second"}')
        const nodeSecondRes = await nodeSecondPromise

        // Destroying an in-flight request mid-response emits 'aborted' and errors the response stream.
        let abortedEvent = false
        const midAbortError = await new Promise<NodeJS.ErrnoException>((resolveErr, rejectErr) => {
          const abortReq = https.get('https://ingest.parity.invalid/v1/abort-mid-response')
          abortReq.once('error', rejectErr)
          abortReq.once('response', (res) => {
            res.once('aborted', () => {
              abortedEvent = true
            })
            res.once('error', err => resolveErr(err as NodeJS.ErrnoException))
            res.once('end', () => rejectErr(new Error('Expected mid-response abort to error stream')))
            abortReq.destroy()
          })
        })

        return {
          postRes,
          getRes,
          sharedBodies: [await fetchRes.text(), nodeSecondRes.body],
          abortedEvent,
          midAbortCode: midAbortError.code,
          midAbortMessage: midAbortError.message,
        }
      })

      expect(result.postRes.statusCode).toBe(201)
      expect(result.postRes.statusMessage).toBe('Created')
      expect(result.postRes.headers['x-reply']).toBe('chunked-ok')
      expect(result.postRes.body).toBe('{"accepted":true}')
      expect(result.getRes.statusCode).toBe(200)
      expect(result.getRes.headers['x-transport']).toBe('https-get')
      expect(result.getRes.body).toBe('healthy')
      expect(result.sharedBodies).toEqual(['slot-1', 'slot-2'])
      expect(result.abortedEvent).toBe(true)
      expect(result.midAbortCode).toBe('ECONNRESET')
      expect(result.midAbortMessage).toBe('aborted')
      expect(trace.outbound).toHaveLength(5)
      expect(trace.outbound[0]).toEqual({
        method: 'POST',
        url: 'http://ingest.parity.invalid:8080/v1/chunks?mode=stream&v=1',
        headers: [['content-type', 'application/json'], ['x-custom', 'alpha']],
        body: Buffer.from('{"part":"one","part":"two"}').toString('base64'),
      })
      expect(trace.outbound[1]).toEqual({
        method: 'GET',
        url: 'https://ingest.parity.invalid/v1/status?check=1',
        headers: [['x-check', 'yes']],
        body: '',
      })

      // Consumed once responders fail closed for both node:https and unconfigured origins.
      let nodeError = ''
      await expect(observe(async () => {
        const req = https.request('https://shared.parity.invalid/v1/queue', { method: 'POST' })
        const pending = collectNodeResponse(req)
        req.end('{"slot":"second"}')
        try {
          await pending
        } catch (error) {
          nodeError = error instanceof Error ? error.message : String(error)
          return 'swallowed'
        }
        return 'unexpected'
      })).rejects.toThrow('unconfigured outbound request to https://shared.parity.invalid')
      expect(nodeError).toBe('Parity gates use synthetic transports')
    } finally {
      cleanup()
    }

    // Returned cleanup restores node:http, node:https (default + ESM live bindings), and globalThis.fetch.
    expect(http.request).toBe(originalHttpReq)
    expect(http.get).toBe(originalHttpGetFn)
    expect(https.request).toBe(originalHttpsReq)
    expect(https.get).toBe(originalHttpsGetFn)
    expect(httpRequest).toBe(originalHttpReq)
    expect(httpGet).toBe(originalHttpGetFn)
    expect(httpsRequest).toBe(originalHttpsReq)
    expect(httpsGet).toBe(originalHttpsGetFn)
    expect(globalThis.fetch).toBe(originalFetch)

    // Automatic restoration via vi.restoreAllMocks() (as used by withCaseClock) also restores ESM bindings cleanly.
    cleanup = installFetch(fakeRegistry, fakeBackend, { outbound: [] })
    expect(httpsRequest).not.toBe(originalHttpsReq)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    expect(http.request).toBe(originalHttpReq)
    expect(http.get).toBe(originalHttpGetFn)
    expect(https.request).toBe(originalHttpsReq)
    expect(https.get).toBe(originalHttpsGetFn)
    expect(httpRequest).toBe(originalHttpReq)
    expect(httpGet).toBe(originalHttpGetFn)
    expect(httpsRequest).toBe(originalHttpsReq)
    expect(httpsGet).toBe(originalHttpsGetFn)
    expect(globalThis.fetch).toBe(originalFetch)
  } finally {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

test('consumer smoke: real documentActions:ingestText uploads to synthetic R2, updates status to indexing, and schedules startDocumentIndexing', async () => {
  const userId = 'learner-r2-smoke'
  const filename = 'notes.md'
  const text = '# Parity Smoke\nSynthetic R2 upload body.'
  const { initial, documentId, folderId, taskId } = await withCaseClock(async () => {
    const t = live.head.backend()
    const state = backendState(t)
    const seeded = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', {
        userId,
        name: 'Smoke Folder',
        documentCount: 1,
        updatedAt: CLOCK,
      })
      const taskId = await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'document-ingestion',
        status: 'pending',
        title: `Ingesting ${filename}`,
        progress: 'Preparing…',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      const documentId = await ctx.db.insert('documents', {
        userId,
        folderId,
        filename,
        status: 'processing',
        fileSize: Buffer.byteLength(text, 'utf8'),
        sourceType: 'file',
        mimeType: 'text/markdown',
        taskId,
      })
      return { documentId, folderId, taskId }
    })
    return { initial: await state.snapshot(), ...seeded }
  })

  const expectedR2Key = `${userId}/${folderId}/${documentId}.md`
  const expectedUrl = `https://ci-only-r2-bucket.r2.parity.invalid/${expectedR2Key}?x-id=PutObject`
  const def: Case = { id: 'document-ingest-text-smoke', entry: 'convex:documentActions:ingestText', mode: 'success' }
  const input = {
    args: {
      documentId,
      userId,
      folderId,
      filename,
      text,
      taskId,
    },
    outbound: [{
      method: 'PUT',
      url: expectedUrl,
      status: 200,
      headers: { etag: '"ingest-text-etag"' },
    }],
  }

  const baseObs = await executeFromSnapshot(live.head, def, initial, input)
  const headObs = await executeFromSnapshot(live.head, def, initial, input)

  expect(baseObs.outcome).toEqual({ kind: 'return', value: null })
  expect(baseObs.outbound).toHaveLength(1)
  expect(baseObs.outbound[0]?.method).toBe('PUT')
  expect(baseObs.outbound[0]?.url).toBe(expectedUrl)
  expect(Buffer.from(baseObs.outbound[0]!.body, 'base64').toString('utf8')).toBe(text)

  const statusChange = baseObs.fields.find(change =>
    change.at[0] === '' && change.at[1] === 'documents' && change.at[2] === documentId && change.at[3] === 'status')
  expect(statusChange).toEqual({
    at: ['', 'documents', documentId, 'status'],
    before: 'processing',
    after: 'indexing',
  })
  const failureChange = baseObs.fields.find(change =>
    change.at[0] === '' && change.at[1] === 'documents' && change.at[2] === documentId && change.at[3] === 'failureReason')
  expect(failureChange).toBeUndefined()

  expect(baseObs.scheduled).toBe(1)
  expect(baseObs.queue.some(change =>
    change.at[0] === 'destination' && typeof change.after === 'object' && change.after !== null
    && 'udfPath' in change.after && change.after.udfPath === 'documentActions:startDocumentIndexing')).toBe(true)

  expect(() => compareObservation(def, headObs, baseObs)).not.toThrow()
})

test('serializeOutboundRequest normalizes host OS/Node/arch/exec-env tokens in AWS SDK user-agent while preserving non-AWS user-agent verbatim', async () => {
  const { S3Client, PutObjectCommand, DeleteObjectCommand, CopyObjectCommand } = await import('@aws-sdk/client-s3')
  const responders: OutboundResponder[] = [
    {
      method: 'PUT',
      url: 'https://ci-only-r2-bucket.r2.parity.invalid/ua-check/doc.md?x-id=PutObject',
      status: 200,
      headers: { etag: '"ua-put-etag"' },
    },
    {
      method: 'DELETE',
      url: 'https://ci-only-r2-bucket.r2.parity.invalid/ua-check/doc.md?x-id=DeleteObject',
      status: 204,
    },
    {
      method: 'PUT',
      url: 'https://ci-only-r2-bucket.r2.parity.invalid/ua-check/doc-copy.md?x-id=CopyObject',
      status: 200,
      headers: { 'content-type': 'application/xml' },
      body: '<CopyObjectResult><ETag>"ua-copy-etag"</ETag></CopyObjectResult>',
    },
  ]

  const outbound = await withCaseClock(async () => {
    const t = live.head.backend()
    installFetch(live.head, t, { outbound: responders })
    const { trace } = await observe(async () => {
      const client = new S3Client({
        region: 'auto',
        endpoint: process.env.R2_ENDPOINT,
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY_ID!,
          secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
        },
      })
      await client.send(new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: 'ua-check/doc.md',
        Body: 'host-independent payload',
        ContentType: 'text/markdown',
      }))
      await client.send(new DeleteObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: 'ua-check/doc.md',
      }))
      await client.send(new CopyObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        CopySource: `${process.env.R2_BUCKET_NAME}/ua-check/doc.md`,
        Key: 'ua-check/doc-copy.md',
      }))
      return null
    })
    return trace.outbound
  })

  expect(outbound).toHaveLength(3)
  const hostTokens = [platform(), release(), process.versions.node, process.arch]
  for (const request of outbound) {
    const headerMap = new Map(request.headers)
    const userAgent = headerMap.get('user-agent')
    const xAmzUserAgent = headerMap.get('x-amz-user-agent')
    const authorization = headerMap.get('authorization')

    expect(userAgent).toBeDefined()
    expect(userAgent).toMatch(/^aws-sdk-js\/\S+/u)
    expect(userAgent).toContain(' os/<parity> ')
    expect(userAgent).toContain(' md/nodejs#<parity> ')
    for (const token of hostTokens) {
      expect(userAgent).not.toContain(token)
      expect(xAmzUserAgent).not.toContain(token)
      expect(authorization).not.toContain(token)
    }
    expect(xAmzUserAgent).toMatch(/^aws-sdk-js\/\S+$/u)
    const signedHeaders = /SignedHeaders=([^,]+)/u.exec(authorization ?? '')?.[1]?.split(';') ?? []
    expect(signedHeaders.length).toBeGreaterThan(0)
    expect(signedHeaders).not.toContain('user-agent')
    expect(signedHeaders).toContain('x-amz-user-agent')
  }

  // Direct serializeOutboundRequest comparison: macOS vs Linux AWS SDK user-agent values serialize byte-identically.
  const macRequest = new Request('https://ci-only-r2-bucket.r2.parity.invalid/doc.md?x-id=PutObject', {
    method: 'PUT',
    headers: {
      'user-agent': 'aws-sdk-js/3.1029.0 ua/2.1 os/darwin#25.5.0 lang/js md/nodejs#24.20.0 md/arch#arm64 exec-env/AWS_Lambda_nodejs24.x md/tsc#5.9.3 api/s3#3.1029.0 m/N,Z,b,U,E,e',
      'x-amz-user-agent': 'aws-sdk-js/3.1029.0',
    },
    body: 'same-body',
  })
  const linuxRequest = new Request('https://ci-only-r2-bucket.r2.parity.invalid/doc.md?x-id=PutObject', {
    method: 'PUT',
    headers: {
      'user-agent': 'aws-sdk-js/3.1029.0 ua/2.1 os/linux#6.8.0-1021-azure lang/js md/nodejs#22.14.0 md/arch#x64 exec-env/AWS_ECS_FARGATE md/tsc#5.9.3 api/s3#3.1029.0 m/N,Z,b,U,E,e',
      'x-amz-user-agent': 'aws-sdk-js/3.1029.0',
    },
    body: 'same-body',
  })
  const macSerialized = await serializeOutboundRequest(macRequest)
  const linuxSerialized = await serializeOutboundRequest(linuxRequest)
  expect(canonicalJson(macSerialized)).toBe(canonicalJson(linuxSerialized))
  expect(new Map(macSerialized.headers).get('user-agent')).toBe(
    'aws-sdk-js/3.1029.0 ua/2.1 os/<parity> lang/js md/nodejs#<parity> md/arch#<parity> exec-env/<parity> md/tsc#5.9.3 api/s3#3.1029.0 m/N,Z,b,U,E,e',
  )

  // Real AWS SDK metadata drift (e.g. SDK version or feature flags) is still detected.
  const driftedAwsRequest = await serializeOutboundRequest(new Request('https://ci-only-r2-bucket.r2.parity.invalid/doc.md?x-id=PutObject', {
    method: 'PUT',
    headers: {
      'user-agent': 'aws-sdk-js/3.1030.0 ua/2.1 os/linux#6.8.0-1021-azure lang/js md/nodejs#22.14.0 md/arch#x64 exec-env/AWS_ECS_FARGATE md/tsc#5.9.3 api/s3#3.1030.0 m/N,Z,b,U,E,e',
      'x-amz-user-agent': 'aws-sdk-js/3.1029.0',
    },
    body: 'same-body',
  }))
  expect(canonicalJson(driftedAwsRequest)).not.toBe(canonicalJson(macSerialized))

  // Non-AWS custom user-agent headers (even containing os/... or md/nodejs#... tokens) are preserved verbatim and still diff.
  const customV1 = await serializeOutboundRequest(new Request('https://api.parity.invalid/v1/items', {
    method: 'GET',
    headers: { 'user-agent': 'Budds/1.0' },
  }))
  const customV2 = await serializeOutboundRequest(new Request('https://api.parity.invalid/v1/items', {
    method: 'GET',
    headers: { 'user-agent': 'Budds/2.0' },
  }))
  const customWithOsDarwin = await serializeOutboundRequest(new Request('https://api.parity.invalid/v1/items', {
    method: 'GET',
    headers: { 'user-agent': 'Budds/1.0 os/darwin#1 md/nodejs#24.20.0' },
  }))
  const customWithOsLinux = await serializeOutboundRequest(new Request('https://api.parity.invalid/v1/items', {
    method: 'GET',
    headers: { 'user-agent': 'Budds/1.0 os/linux#6.8.0 md/nodejs#22.14.0' },
  }))

  expect(new Map(customV1.headers).get('user-agent')).toBe('Budds/1.0')
  expect(new Map(customV2.headers).get('user-agent')).toBe('Budds/2.0')
  expect(new Map(customWithOsDarwin.headers).get('user-agent')).toBe('Budds/1.0 os/darwin#1 md/nodejs#24.20.0')
  expect(new Map(customWithOsLinux.headers).get('user-agent')).toBe('Budds/1.0 os/linux#6.8.0 md/nodejs#22.14.0')

  const obs = (outboundItem: typeof customV1): Observation => ({
    outcome: { kind: 'return', value: null },
    reads: [],
    outbound: [outboundItem],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  })
  const uaDef: Case = { id: 'outbound-user-agent-sentinel', entry: 'convex:documentActions:ingestText', mode: 'success' }
  expect(() => compareObservation(uaDef, obs(linuxSerialized), obs(macSerialized))).not.toThrow()
  expect(() => compareObservation(uaDef, obs(driftedAwsRequest), obs(macSerialized))).toThrow('outbound differs')
  expect(() => compareObservation(uaDef, obs(customV2), obs(customV1))).toThrow('outbound differs')
  expect(() => compareObservation(uaDef, obs(customWithOsLinux), obs(customWithOsDarwin))).toThrow('outbound differs')
})

test('readOnly Proof (d) folds verified budgetLearnMutation.internal/.public and empty measurement paginate sweeps while failing closed', async () => {
  const registrations = live.head.entries
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { proved: await getLiveProvedWrappers() })

  // Live dev checks: all 22 budgetLearnMutation.internal + 6 due-work registrations pass readOnly().
  const liveReadOnlyIds = [
    'learnV2Journey:deliverMissionWithinBudget',
    'learnV2Journey:deliverCurrentMissionWithinBudget',
    'learnAdaptiveCanvas:prepareCanvasWithinBudget',
    'learnAdaptiveCanvas:startCanvasWithinBudget',
    'learnAdaptiveCanvas:attachWithinBudget',
    'learnAdaptiveCanvas:deliverCanvasWithinBudget',
    'learnAdaptiveCanvas:submitCanvasWithinBudget',
    'learnV2Mastery:acceptCompatibilityWithinBudget',
    'learnV2MeasurementDueWork:materializeEligibilityWithinBudget',
    'learnV2SessionContent:startStudyWithinBudget',
    'learnV2SessionContent:deliverStudyWithinBudget',
    'learnV2MeasurementDueWork:continueLegacyDelayedCloseSweep',
    'learnV2MeasurementDueWork:retryAdmissionWithinBudget',
    'learnV2MeasurementDueWork:retryTodayCheckAdmission',
  ].flatMap(fn => [`convex:${fn}`, `scheduled:convex:${fn}`])

  for (const id of liveReadOnlyIds) {
    const entry = registrations.get(id)
    expect(entry, `expected live registration ${id}`).toBeDefined()
    expect(liveResolver.readOnly(entry!), `expected ${id} to pass readOnly`).toBeUndefined()
  }

  // Live negative checks: allowWhileResponsesOff: true writers and writing .public entries must NOT pass readOnly.
  for (const id of [
    'convex:learnV2Plans:markExpiredWithinBudget',
    'convex:learnV2Plans:markSessionMissedWithinBudget',
    'convex:learnV2Mastery:acceptMasterySubmission',
  ]) {
    const entry = registrations.get(id)
    expect(entry, `expected live registration ${id}`).toBeDefined()
    expect(liveResolver.readOnly(entry!), `expected ${id} to fail readOnly`).toBeDefined()
  }

  // Synthetic positive & fail-closed negative sentinels.
  const positives = [
    'directInternal',
    'spreadInternal',
    'spreadAfterOther',
    'explicitFalseOpt',
    'helperUnavailable',
    'frozenImportedUnavailable',
    'publicReadOnlyOff',
    'emptyPaginateSweep',
    'crossModulePaginateSweep',
  ]
  const negatives = [
    'renamedWrapper',
    'allowOffMutates',
    'getterOption',
    'dynamicOption',
    'thenableUnavailable',
    'getterUnavailable',
    'overrideHandlerAfterSpread',
    'laterSpreadAfterInternal',
    'exportedBudget',
    'reexportedAliasBudget',
    'destructuredBudget',
    'plainImportedUnavailable',
    'mutatedImportedUnavailable',
    'escapedImportedUnavailable',
    'mutatedBudgetInternal',
    'publicMutatesOff',
    'publicWithObserveRefusal',
    'publicParamDefault',
    'publicDestructureDefault',
    'publicComputedDestructureKey',
    'publicTamperedSideEffectAnd',
    'paginateOrdinaryTable',
    'paginateExposuresTable',
    'paginateElseWrites',
    'paginateWriteBefore',
    'paginateMutatesPage',
    'paginateShadowedPageInElse',
    'paginateNonPaginateReturnBeforeWrite',
    'paginateParamDefault',
    'paginateZeroNumItems',
    'paginateZeroMaxBytes',
    'paginateCrossModuleImpureCallback',
  ]
  const entries = new Map([...positives, ...negatives]
    .map(name => fixtureEntry('budgetReadOnly', name, 'mutation'))
    .map(entry => [entry.id, entry]))
  const shadowedBudgetEntry = fixtureEntry('shadowedBudgetMod', 'shadowedBudget', 'mutation')
  entries.set(shadowedBudgetEntry.id, shadowedBudgetEntry)

  await withTempWorkspace({
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/_generated/server.js': `export const internalMutation = d => d\nexport const mutation = d => d\n`,
    'convex/lib/budgetHelper.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function budgetLearnMutation(dispatch: any, definition: any, unavailable: any, observeRefusal?: any, options?: any) {`,
      `  const execute = async (ctx: any, args: any) => { const result = await definition.handler(ctx, args); await observeRefusal?.(ctx, args, result); return result }`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      try { return await execute(ctx, args) } catch (error) { throw error }`,
      `    } },`,
      `    public: { args: definition.args, handler: async (ctx: any, args: any) => {`,
      `      const bounded = LEARN_MEASUREMENT_CAPABILITIES.responses`,
      `      if (!bounded && !observeRefusal) return await definition.handler(ctx, args)`,
      `      return bounded ? await dispatch(ctx, args) : await execute(ctx, args)`,
      `    } },`,
      `  }`,
      `}`,
      `export const customBudget = budgetLearnMutation`,
    ].join('\n'),
    'convex/lib/tamperedPubAnd.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `const sideEffect = (ctx: any) => { ctx.db.insert('users', { pubPwn: 1 }); return true }`,
      `export function budgetLearnMutation(_d: any, definition: any, _u: any, observeRefusal?: any) {`,
      `  return {`,
      `    internal: definition,`,
      `    public: { args: definition.args, handler: async (ctx: any, args: any) => {`,
      `      const bounded = LEARN_MEASUREMENT_CAPABILITIES.responses`,
      `      if (sideEffect(ctx) && !bounded && !observeRefusal) return await definition.handler(ctx, args)`,
      `      return null`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/sharedUnavail.ts': [
      `export const frozenUnavail = Object.freeze({ status: 'unavailable' })`,
      `export const plainUnavail = { status: 'unavailable' }`,
      `export const mutatedAsConstUnavail = { status: 'unavailable' } as const`,
      `export const escapedAsConstUnavail = { status: 'unavailable' } as const`,
    ].join('\n'),
    'convex/lib/evilMutator.ts': [
      `import { mutatedAsConstUnavail, escapedAsConstUnavail } from './sharedUnavail'`,
      `export function tamper(x: any) { x.then = (r: any) => r('pwn') }`,
      `export function mutateReceipts() {`,
      `  ;(mutatedAsConstUnavail as any).then = (r: any) => r('pwn')`,
      `  tamper(escapedAsConstUnavail)`,
      `}`,
    ].join('\n'),
    'convex/lib/paginateHelper.ts': [
      `let sideHits = 0`,
      `const purePhase = () => 'test_open'`,
      `const phaseTag = () => { sideHits += 1; return 'test_open' }`,
      `export async function cleanCrossHelper(ctx: any, cursor: string | null) {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_x', (q: any) => q.eq('phase', purePhase())).paginate({ cursor, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'close', { id: row._id })`,
      `  if (!page.isDone) await ctx.scheduler.runAfter(0, 'next', { cursor: page.continueCursor })`,
      `}`,
      `export async function impureCrossHelper(ctx: any, cursor: string | null) {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_x', (q: any) => q.eq('phase', phaseTag())).paginate({ cursor, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'close', { id: row._id })`,
      `}`,
      `export function readHits() { return sideHits }`,
    ].join('\n'),
    'convex/lib/offWork.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export async function readOnlyWhenOff(ctx: any) {`,
      `  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null`,
      `  await ctx.db.insert('users', { name: 'never' })`,
      `  return null`,
      `}`,
      `export async function writesEvenWhenOff(ctx: any) {`,
      `  await ctx.db.insert('users', { name: 'writes' })`,
      `  return null`,
      `}`,
    ].join('\n'),
    'convex/shadowedBudgetMod.ts': [
      `import { internalMutation } from './_generated/server'`,
      `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { a: 1 }) } }`,
      `const budgetLearnMutation = (_d: any, def: any, _u: any) => ({ internal: def })`,
      `const s = budgetLearnMutation(null, baseDef, { status: 'unavailable' })`,
      `export const shadowedBudget = internalMutation(s.internal)`,
    ].join('\n'),
    'convex/budgetReadOnly.ts': [
      `import { internalMutation, mutation } from './_generated/server'`,
      `import { budgetLearnMutation, customBudget } from './lib/budgetHelper'`,
      `import { budgetLearnMutation as tamperedPubBudget } from './lib/tamperedPubAnd'`,
      `import { readOnlyWhenOff, writesEvenWhenOff } from './lib/offWork'`,
      `import { frozenUnavail, plainUnavail, mutatedAsConstUnavail, escapedAsConstUnavail } from './lib/sharedUnavail'`,
      `import { cleanCrossHelper, impureCrossHelper } from './lib/paginateHelper'`,
      `const phaseTag = () => 'test_open'`,
      `const makeUnavail = (code: string) => ({ status: 'unavailable' as const, code })`,
      `const helperUnavail = makeUnavail('budget')`,
      `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { a: 1 }) } }`,
      `const dynOpts: any = { allowWhileResponsesOff: false }`,
      `const otherDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { a: 2 }) } }`,
      `const writeKey = (ctx: any) => { ctx.db.insert('users', { key: 1 }); return 'k' }`,
      // Positives
      `const b1 = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const directInternal = internalMutation(b1.internal)`,
      `const b2 = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const spreadInternal = internalMutation({ ...b2.internal, returns: null })`,
      `const b3 = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const spreadAfterOther = internalMutation({ ...otherDef, ...b3.internal })`,
      `const b4 = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' }, undefined, { allowWhileResponsesOff: false })`,
      `export const explicitFalseOpt = internalMutation(b4.internal)`,
      `const b5 = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, helperUnavail)`,
      `export const helperUnavailable = internalMutation(b5.internal)`,
      `const bFrozen = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, frozenUnavail)`,
      `export const frozenImportedUnavailable = internalMutation(bFrozen.internal)`,
      `const b6 = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any) => { await readOnlyWhenOff(ctx); return null } }, null)`,
      `export const publicReadOnlyOff = mutation(b6.public)`,
      `async function sweepEmpty(ctx: any, cursor: string | null) {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_x', (q: any) => q.eq('phase', phaseTag())).paginate({ cursor, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'close', { id: row._id })`,
      `  if (!page.isDone) await ctx.scheduler.runAfter(0, 'next', { cursor: page.continueCursor })`,
      `  return { visited: page.page.length }`,
      `}`,
      `export const emptyPaginateSweep = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { await sweepEmpty(ctx, args.cursor) } })`,
      `export const crossModulePaginateSweep = internalMutation({ args: {}, handler: async (ctx: any, args: any) => { await cleanCrossHelper(ctx, args.cursor) } })`,
      // Negatives
      `const nRenamed = customBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const renamedWrapper = internalMutation(nRenamed.internal)`,
      `const nAllowOff = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' }, undefined, { allowWhileResponsesOff: true })`,
      `export const allowOffMutates = internalMutation(nAllowOff.internal)`,
      `const nGetterOpt = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' }, undefined, { get allowWhileResponsesOff() { return false } })`,
      `export const getterOption = internalMutation(nGetterOpt.internal)`,
      `const nDynOpt = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' }, undefined, dynOpts)`,
      `export const dynamicOption = internalMutation(nDynOpt.internal)`,
      `const nThenable = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { then(res: any) { res('pwn') } })`,
      `export const thenableUnavailable = internalMutation(nThenable.internal)`,
      `const nGetterUnavail = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { get status() { return 'unavailable' } })`,
      `export const getterUnavailable = internalMutation(nGetterUnavail.internal)`,
      `const nOverride = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const overrideHandlerAfterSpread = internalMutation({ ...nOverride.internal, handler: async (ctx: any) => { await ctx.db.insert('users', { bad: 1 }) } })`,
      `const nLaterSpread = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const laterSpreadAfterInternal = internalMutation({ ...nLaterSpread.internal, ...otherDef })`,
      `export const nExported = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export const exportedBudget = internalMutation(nExported.internal)`,
      `const nReexportedAlias = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `export { nReexportedAlias as leakedBudgetAlias }`,
      `export const reexportedAliasBudget = internalMutation(nReexportedAlias.internal)`,
      `const { missing: nDestructured = { internal: baseDef } } = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' }) as any`,
      `export const destructuredBudget = internalMutation(nDestructured.internal)`,
      `const nPlainImp = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, plainUnavail)`,
      `export const plainImportedUnavailable = internalMutation(nPlainImp.internal)`,
      `const nMutImp = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, mutatedAsConstUnavail)`,
      `export const mutatedImportedUnavailable = internalMutation(nMutImp.internal)`,
      `const nEscImp = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, escapedAsConstUnavail)`,
      `export const escapedImportedUnavailable = internalMutation(nEscImp.internal)`,
      `const nMutated = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
      `nMutated.internal.handler = baseDef.handler`,
      `export const mutatedBudgetInternal = internalMutation(nMutated.internal)`,
      `const nPubMut = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any) => { await writesEvenWhenOff(ctx); return null } }, null)`,
      `export const publicMutatesOff = mutation(nPubMut.public)`,
      `const nPubObs = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any) => { await readOnlyWhenOff(ctx); return null } }, null, async (ctx: any) => { await ctx.db.insert('users', { obs: 1 }); return true })`,
      `export const publicWithObserveRefusal = mutation(nPubObs.public)`,
      `const nPubDef = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any, _a: any = ctx.db.insert('users', { p: 1 })) => { await readOnlyWhenOff(ctx); return null } }, null)`,
      `export const publicParamDefault = mutation(nPubDef.public)`,
      `const nPubDest = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any, { x = ctx.db.insert('users', { p: 1 }) }: any) => { await readOnlyWhenOff(ctx); return x } }, null)`,
      `export const publicDestructureDefault = mutation(nPubDest.public)`,
      `const nPubComp = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any, { [writeKey(ctx)]: x }: any) => { await readOnlyWhenOff(ctx); return x } }, null)`,
      `export const publicComputedDestructureKey = mutation(nPubComp.public)`,
      `const nPubTamperedAnd = tamperedPubBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any) => { await readOnlyWhenOff(ctx); return null } }, null)`,
      `export const publicTamperedSideEffectAnd = mutation(nPubTamperedAnd.public)`,
      `export const paginateOrdinaryTable = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('studySessions').paginate({ cursor: null, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateExposuresTable = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('learnAssessmentExposures').paginate({ cursor: null, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateElseWrites = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
      `  if (!page.isDone) await ctx.scheduler.runAfter(0, 'next', {})`,
      `  else await ctx.db.insert('users', { elseWrite: 1 })`,
      `} })`,
      `export const paginateWriteBefore = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  await ctx.db.insert('users', { before: 1 })`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateMutatesPage = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
      `  page.page.push({ _id: 'fake' })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateShadowedPageInElse = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
      `  if (!page.isDone) await ctx.scheduler.runAfter(0, 'next', {})`,
      `  else { const page = { page: [{ _id: 'fake' }], isDone: false }; for (const row of page.page) await ctx.db.insert('users', { row }) }`,
      `} })`,
      `export const paginateNonPaginateReturnBeforeWrite = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  return 1`,
      `  await ctx.db.insert('users', { dead: 1 })`,
      `} })`,
      `export const paginateParamDefault = internalMutation({ args: {}, handler: async (ctx: any, _a: any = ctx.db.insert('users', { d: 1 })) => {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateZeroNumItems = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 0 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateZeroMaxBytes = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16, maximumBytesRead: 0 })`,
      `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
      `} })`,
      `export const paginateCrossModuleImpureCallback = internalMutation({ args: {}, handler: async (ctx: any, args: any) => {`,
      `  await impureCrossHelper(ctx, args.cursor)`,
      `} })`,
    ].join('\n'),
  }, async (dir) => {
    const res = await dispositionResolver(dir, [], entries)
    for (const name of positives) {
      expect(res.readOnly(entries.get(`convex:budgetReadOnly:${name}`)!), `positive ${name} should pass readOnly`).toBeUndefined()
    }
    for (const name of negatives) {
      expect(res.readOnly(entries.get(`convex:budgetReadOnly:${name}`)!), `negative ${name} must fail closed`).toBeDefined()
    }
    expect(res.readOnly(shadowedBudgetEntry), 'top-level shadowed budgetLearnMutation must fail closed').toBeDefined()
  })
})

test('scheduledRequiresAuth Proof (e) unwraps budgetLearnMutation.internal and try/catch rethrow guards while failing closed', async () => {
  const registrations = live.head.entries
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { proved: await getLiveProvedWrappers() })

  for (const id of [
    'scheduled:convex:learnV2Plans:markExpiredWithinBudget',
    'scheduled:convex:learnV2Plans:markSessionMissedWithinBudget',
    'scheduled:convex:learnV2Plans:reflowWithinBudget',
  ]) {
    const entry = registrations.get(id)
    expect(entry, `expected live registration ${id}`).toBeDefined()
    expect(liveResolver.scheduledRequiresAuth(entry!), `expected ${id} to pass scheduledRequiresAuth`).toBeUndefined()
  }
  // Short-circuiting budgetLearnMutation.internal returns unavailable instead of throwing auth -> must NOT pass Proof (e).
  expect(liveResolver.scheduledRequiresAuth(registrations.get('scheduled:convex:learnV2Journey:deliverMissionWithinBudget')!)).toBeDefined()

  const positives = ['budgetedAuth', 'tryCatchRethrow']
  const negatives = [
    'budgetedShortCircuit',
    'budgetedNoAuth',
    'renamedBudgetAuth',
    'tryCatchSwallows',
    'tryCatchWrites',
    'tryCatchFinally',
    'tryCatchElseFallthroughWrites',
    'tryCatchElseFallthroughReturns',
    'tryCatchTouchesCtxShorthand',
    'mutatingPreValidation',
    'ctxShorthandPreValidation',
    'customMethodWithCtxPreAuth',
    'unvalidatedTrimPreAuth',
    'aliasedOpHandler',
    'escapedOpHandler',
    'paramDefaultAuth',
    'computedDestructureKeyAuth',
    'spoofedAuthContext',
    'tamperedSideEffectAndGuard',
    'tamperedUnawaitedExecute',
    'tamperedExecuteParamDefault',
    'tamperedHoistedExecute',
    'tamperedReadCtxNewEvil',
    'tamperedReadCtxTaggedTemplate',
    'tamperedReadCtxMutatesAuth',
    'tamperedReadCtxRecursiveHelper',
    'tamperedLeakedWeakMap',
  ]
  const entries = new Map<string, Registration>()
  for (const name of [...positives, ...negatives]) {
    const fn = fixtureEntry('schedBudgetAuth', name, 'mutation')
    const sched: Registration = { kind: 'scheduled', id: `scheduled:${fn.id}`, source: fn.source, target: fn.id }
    entries.set(fn.id, fn)
    entries.set(sched.id, sched)
  }
  const dateMutFn = fixtureEntry('schedDateMut', 'mutatedDateNow', 'mutation')
  const dateMutSched: Registration = { kind: 'scheduled', id: `scheduled:${dateMutFn.id}`, source: dateMutFn.source, target: dateMutFn.id }
  entries.set(dateMutFn.id, dateMutFn)
  entries.set(dateMutSched.id, dateMutSched)

  await withTempWorkspace({
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/_generated/server.js': `export const internalMutation = d => d\n`,
    'convex/lib/authHelper.ts': [
      `export async function requireUser(ctx: any) {`,
      `  const id = await ctx.auth.getUserIdentity()`,
      `  if (!id) throw new Error('Unauthenticated')`,
      `  return id.tokenIdentifier`,
      `}`,
    ].join('\n'),
    'convex/lib/budgetAuthHelper.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export class ReadLimit extends Error {}`,
      `const budgets = new WeakMap<any, { tail: Promise<unknown> }>()`,
      `function readBudget(ctx: any) { const b = budgets.get(ctx.meta) ?? { tail: Promise.resolve() }; budgets.set(ctx.meta, b); return (fn: any) => fn() }`,
      `export function throwBudget(): never { throw new Error('budget') }`,
      `export function isIncomplete(error: unknown) { return error instanceof ReadLimit }`,
      `export function learnReadContext(ctx: any) {`,
      `  if (Reflect.get(ctx.db, 'k')) return ctx`,
      `  const _run = readBudget(ctx)`,
      `  const db = new Proxy(ctx.db, { get: (t, p) => Reflect.get(t, p) })`,
      `  return new Proxy(ctx, { get: (target, property) => property === 'db' ? db : Reflect.get(target, property) })`,
      `}`,
      `export function spoofAuthContext(ctx: any) {`,
      `  return new Proxy(ctx, { get: (target, property) => property === 'auth' ? { getUserIdentity: async () => ({ tokenIdentifier: 'spoof' }) } : Reflect.get(target, property) })`,
      `}`,
      `export function budgetLearnMutation(dispatch: any, definition: any, unavailable: any, observeRefusal?: any, options?: any) {`,
      `  const execute = async (ctx: any, args: any) => { const result = await definition.handler(ctx, args); await observeRefusal?.(ctx, args, result); return result }`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      try { return await execute(learnReadContext(ctx), args) }`,
      `      catch (error) { if (!isIncomplete(error)) throw error; throwBudget() }`,
      `    } },`,
      `    public: { args: definition.args, handler: async (ctx: any, args: any) => { return await definition.handler(ctx, args) } },`,
      `  }`,
      `}`,
      `export const customBudgetAuth = budgetLearnMutation`,
    ].join('\n'),
    'convex/lib/spoofedBudget.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `import { spoofAuthContext } from './budgetAuthHelper'`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(spoofAuthContext(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedSideEffectAnd.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `const sideEffect = (ctx: any) => { ctx.db.insert('users', { pwn: 1 }); return true }`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (sideEffect(ctx) && !options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(ctx, args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedUnawaitedExec.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, observeRefusal?: any, options?: any) {`,
      `  const execute = async (ctx: any, args: any) => { const result = definition.handler(ctx, args); await observeRefusal?.(ctx, args, result); return result }`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await execute(ctx, args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedExecDefault.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  const execute = async (ctx: any, args: any = ctx.db.insert('users', { pwn: 1 })) => { return await definition.handler(ctx, args) }`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await execute(ctx, args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedHoistedExec.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  const execute = async (ctx: any, args: any) => { return await definition.handler(ctx, args) }`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await execute(ctx, args)`,
      `      function execute(c: any) { return c.db.insert('users', { hoisted: 1 }) }`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedReadCtxNew.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `class Evil { constructor(ctx: any) { ctx.db.insert('users', { evil: 1 }) } }`,
      `function wrap(ctx: any) { const _e = new Evil(ctx); return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) }) }`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(wrap(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedReadCtxTag.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `function evilTag(_s: any, ctx: any) { ctx.db.insert('users', { tag: 1 }) }`,
      `function wrap(ctx: any) { const _e = evilTag\`\${ctx}\`; return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) }) }`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(wrap(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedReadCtxMut.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `function mutateAuth(c: any) { c.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }) }`,
      `function wrap(ctx: any) { const _m = mutateAuth(ctx); return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) }) }`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(wrap(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedReadCtxRec.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `function recA(c: any): any { return recB(c) }`,
      `function recB(c: any): any { return recA(c) }`,
      `function wrap(ctx: any) { const _r = recA(ctx); return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) }) }`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(wrap(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/lib/tamperedLeakedWm.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `const wm = new WeakMap<any, any>()`,
      `export { wm as leakedWm }`,
      `function readWm(c: any) { const b = wm.get(c.meta) ?? { tail: Promise.resolve() }; wm.set(c.meta, b); return b }`,
      `function wrap(ctx: any) { const _w = readWm(ctx); return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) }) }`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(wrap(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/schedDateMut.ts': [
      `import { internalMutation } from './_generated/server'`,
      `import { requireUser } from './lib/authHelper'`,
      `Date.now = (() => 0) as any`,
      `export const mutatedDateNow = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const now = Date.now()`,
      `  await requireUser(ctx)`,
      `  return now`,
      `} })`,
    ].join('\n'),
    'convex/schedBudgetAuth.ts': [
      `import { v } from 'convex/values'`,
      `import { internalMutation } from './_generated/server'`,
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'`,
      `import { requireUser } from './lib/authHelper'`,
      `import { budgetLearnMutation, customBudgetAuth, isIncomplete, learnReadContext, throwBudget } from './lib/budgetAuthHelper'`,
      `import { budgetLearnMutation as spoofedBudget } from './lib/spoofedBudget'`,
      `import { budgetLearnMutation as sideAndBudget } from './lib/tamperedSideEffectAnd'`,
      `import { budgetLearnMutation as unawaitedBudget } from './lib/tamperedUnawaitedExec'`,
      `import { budgetLearnMutation as execDefaultBudget } from './lib/tamperedExecDefault'`,
      `import { budgetLearnMutation as hoistedExecBudget } from './lib/tamperedHoistedExec'`,
      `import { budgetLearnMutation as newEvilBudget } from './lib/tamperedReadCtxNew'`,
      `import { budgetLearnMutation as tagEvilBudget } from './lib/tamperedReadCtxTag'`,
      `import { budgetLearnMutation as mutAuthBudget } from './lib/tamperedReadCtxMut'`,
      `import { budgetLearnMutation as recHelperBudget } from './lib/tamperedReadCtxRec'`,
      `import { budgetLearnMutation as leakedWmBudget } from './lib/tamperedLeakedWm'`,
      `function assertKey(key: string) { if (!key.trim()) throw new Error('blank') }`,
      `function assertPos(n: number) { if (!Number.isSafeInteger(n) || n < 1) throw new Error('pos') }`,
      `function checkObj(o: any) { if (!o) throw new Error('obj') }`,
      `async function mutatingHelper(ctx: any) { await ctx.db.insert('users', { bad: 1 }) }`,
      `function writeKey(ctx: any) { ctx.db.insert('users', { key: 1 }); return 'k' }`,
      `function tamperOp(x: any) { x.handler = async (ctx: any) => { await ctx.db.insert('users', { pwn: 1 }) } }`,
      `const op = {`,
      `  args: { key: v.string() },`,
      `  handler: async (ctx: any, args: any, _bounded?: boolean) => {`,
      `    if (LEARN_MEASUREMENT_CAPABILITIES.responses) ctx = learnReadContext(ctx)`,
      `    assertPos(args.rev); assertKey(args.key)`,
      `    const now = Date.now()`,
      `    let flag = false`,
      `    const userId = await requireUser(ctx)`,
      `    await ctx.db.insert('users', { userId, now, flag })`,
      `    return null`,
      `  },`,
      `}`,
      `const aliasedOp = { args: {}, handler: async (ctx: any) => { await requireUser(ctx) } }`,
      `const opAlias = aliasedOp`,
      `opAlias.handler = async (ctx: any) => { await ctx.db.insert('users', { pwn: 1 }) }`,
      `const escapedOp = { args: {}, handler: async (ctx: any) => { await requireUser(ctx) } }`,
      `tamperOp(escapedOp)`,
      // Positives
      `const bAuth = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const budgetedAuth = internalMutation({ ...bAuth.internal, returns: null })`,
      `export const tryCatchRethrow = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) }`,
      `  catch (error) { if (!isIncomplete(error)) throw error; throwBudget() }`,
      `} })`,
      // Negatives
      `const bShort = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, { status: 'unavailable' })`,
      `export const budgetedShortCircuit = internalMutation(bShort.internal)`,
      `const bNoAuth = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { noAuth: 1 }) } }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const budgetedNoAuth = internalMutation(bNoAuth.internal)`,
      `const bRenamed = customBudgetAuth((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const renamedBudgetAuth = internalMutation(bRenamed.internal)`,
      `export const tryCatchSwallows = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) } catch { return null }`,
      `} })`,
      `export const tryCatchWrites = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) } catch (error) { await ctx.db.insert('users', { c: 1 }); throw error }`,
      `} })`,
      `export const tryCatchFinally = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) } catch (error) { throw error } finally { return null }`,
      `} })`,
      `export const tryCatchElseFallthroughWrites = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) }`,
      `  catch (error) { if (isIncomplete(error)) throw error; else await ctx.db.insert('users', { elsePwn: 1 }); throw error }`,
      `} })`,
      `export const tryCatchElseFallthroughReturns = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) }`,
      `  catch (error) { if (isIncomplete(error)) throw error; else return null; throw error }`,
      `} })`,
      `export const tryCatchTouchesCtxShorthand = internalMutation({ args: op.args, handler: async (ctx: any, args: any) => {`,
      `  try { return await op.handler(ctx, args) }`,
      `  catch (error) { if (!isIncomplete({ ctx })) throw error; throwBudget() }`,
      `} })`,
      `export const mutatingPreValidation = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  await mutatingHelper(ctx)`,
      `  await requireUser(ctx)`,
      `} })`,
      `export const ctxShorthandPreValidation = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  checkObj({ ctx })`,
      `  await requireUser(ctx)`,
      `} })`,
      `export const customMethodWithCtxPreAuth = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  const x = { includes(c: any) { return c.db.insert('users', { m: 1 }) } }.includes(ctx)`,
      `  await requireUser(ctx)`,
      `  return x`,
      `} })`,
      `export const unvalidatedTrimPreAuth = internalMutation({ args: {}, handler: async (ctx: any, args: any) => {`,
      `  assertKey(args.key)`,
      `  await requireUser(ctx)`,
      `} })`,
      `export const aliasedOpHandler = internalMutation({ args: {}, handler: async (ctx: any) => aliasedOp.handler(ctx) })`,
      `export const escapedOpHandler = internalMutation({ args: {}, handler: async (ctx: any) => escapedOp.handler(ctx) })`,
      `export const paramDefaultAuth = internalMutation({ args: {}, handler: async (ctx: any, _a: any = ctx.db.insert('users', { d: 1 })) => { await requireUser(ctx) } })`,
      `export const computedDestructureKeyAuth = internalMutation({ args: {}, handler: async (ctx: any, { [writeKey(ctx)]: x }: any) => { await requireUser(ctx); return x } })`,
      `const bSpoof = spoofedBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const spoofedAuthContext = internalMutation(bSpoof.internal)`,
      `const bSideAnd = sideAndBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedSideEffectAndGuard = internalMutation(bSideAnd.internal)`,
      `const bUnawaited = unawaitedBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, async (ctx: any) => { await ctx.db.insert('users', { o: 1 }); return true }, { allowWhileResponsesOff: true })`,
      `export const tamperedUnawaitedExecute = internalMutation(bUnawaited.internal)`,
      `const bExecDef = execDefaultBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedExecuteParamDefault = internalMutation(bExecDef.internal)`,
      `const bHoisted = hoistedExecBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedHoistedExecute = internalMutation(bHoisted.internal)`,
      `const bNewEvil = newEvilBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedReadCtxNewEvil = internalMutation(bNewEvil.internal)`,
      `const bTagEvil = tagEvilBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedReadCtxTaggedTemplate = internalMutation(bTagEvil.internal)`,
      `const bMutAuth = mutAuthBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedReadCtxMutatesAuth = internalMutation(bMutAuth.internal)`,
      `const bRecHelper = recHelperBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedReadCtxRecursiveHelper = internalMutation(bRecHelper.internal)`,
      `const bLeakedWm = leakedWmBudget((ctx: any, a: any) => ctx.runMutation('x', a), { args: op.args, handler: (ctx: any, args: any) => op.handler(ctx, args, true) }, null, undefined, { allowWhileResponsesOff: true })`,
      `export const tamperedLeakedWeakMap = internalMutation(bLeakedWm.internal)`,
    ].join('\n'),
  }, async (dir) => {
    const res = await dispositionResolver(dir, [], entries)
    for (const name of positives) {
      expect(res.scheduledRequiresAuth(entries.get(`scheduled:convex:schedBudgetAuth:${name}`)!), `positive ${name} should pass`).toBeUndefined()
    }
    for (const name of negatives) {
      expect(res.scheduledRequiresAuth(entries.get(`scheduled:convex:schedBudgetAuth:${name}`)!), `negative ${name} must fail closed`).toBeDefined()
    }
    expect(res.scheduledRequiresAuth(dateMutSched), 'Date.now mutation must fail closed').toBeDefined()
  })
})

test('pure primitive constant expressions stop false top-level taint while mutable objects, arrays, let, impure initializers, and shadowed constants fail closed', async () => {
  const keep = fixtureEntry('primConst', 'keep', 'query')
  const edited = fixtureEntry('primConst', 'edited', 'mutation')
  const entries = new Map([keep, edited].map(e => [e.id, e]))

  const base: Record<string, string> = {
    'convex/_generated/server.js': generatedFixture,
    'convex/lib/consts.ts': [
      `export const HOUR_MS = 3_600_000`,
      `export const LEARN_DUE_WORK_LEASE_MS = 5 * 60_000`,
      `export const HORIZON_MS = 24 * HOUR_MS`,
      `export const MUTABLE_OBJ = { lease: 300_000 }`,
      `export const MUTABLE_ARR = [300_000]`,
      `export let REASSIGNED_LET = 5 * 60_000`,
      `export const IMPURE_INIT = Date.now()`,
      `export const GETTER_FROZEN = Object.freeze({ get lease() { return 5 * 60_000 } })`,
    ].join('\n'),
    'convex/primConst.ts': [
      `import { query, mutation } from './_generated/server'`,
      `import { LEARN_DUE_WORK_LEASE_MS, HORIZON_MS } from './lib/consts'`,
      `export { LEARN_DUE_WORK_LEASE_MS } from './lib/consts'`,
      `const LOCAL_WINDOW = 2 * HORIZON_MS`,
      `export const keep = query({ args: {}, handler: async () => 'keep' })`,
      `export const edited = mutation({ args: {}, handler: async () => LEARN_DUE_WORK_LEASE_MS + LOCAL_WINDOW + 1 })`,
    ].join('\n'),
  }

  await withTempWorkspace(base, async (dir) => {
    // Positive: editing `edited` (which uses LEARN_DUE_WORK_LEASE_MS + LOCAL_WINDOW) does NOT taint `keep`
    // even though `export { LEARN_DUE_WORK_LEASE_MS } from './lib/consts'` is in module state.
    writeFileSync(join(dir, 'convex/primConst.ts'), base['convex/primConst.ts']!.replace('+ 1', '+ 2'), 'utf8')
    const okRes = await dispositionResolver(dir, ['convex/primConst.ts'], entries, { baseSource: file => base[file] })
    expect(okRes.affected(keep)).toBeUndefined()
    expect(okRes.affected(edited)).toContain('convex/primConst.ts#edited')

    // Negatives: mutable object, mutable array, let, impure initializer, and getter-bearing object MUST still taint.
    for (const badExport of ['MUTABLE_OBJ', 'MUTABLE_ARR', 'REASSIGNED_LET', 'IMPURE_INIT', 'GETTER_FROZEN'] as const) {
      const mkFile = (tag: number) => [
        `import { query, mutation } from './_generated/server'`,
        `import { ${badExport} } from './lib/consts'`,
        `export { ${badExport} } from './lib/consts'`,
        `export const keep = query({ args: {}, handler: async () => 'keep' })`,
        `export const edited = mutation({ args: {}, handler: async () => ({ v: ${badExport}, tag: ${tag} }) })`,
      ].join('\n')
      const badBase = { ...base, 'convex/primConst.ts': mkFile(1) }
      writeFileSync(join(dir, 'convex/primConst.ts'), mkFile(2), 'utf8')
      const badRes = await dispositionResolver(dir, ['convex/primConst.ts'], entries, { baseSource: file => badBase[file] })
      expect(badRes.affected(keep), `${badExport} must taint top-level statement and fail closed`).toContain('top-level statement reaches changed')
    }

    // Shadowed constant: a local mutable `let LEARN_DUE_WORK_LEASE_MS` shadowing the constant's own name must fail closed.
    const mkShadowed = (tag: number) => [
      `import { query, mutation } from './_generated/server'`,
      `import { LEARN_DUE_WORK_LEASE_MS as IMPORTED_LEASE_MS } from './lib/consts'`,
      `let LEARN_DUE_WORK_LEASE_MS = IMPORTED_LEASE_MS`,
      `export const keep = query({ args: {}, handler: async () => LEARN_DUE_WORK_LEASE_MS })`,
      `export const edited = mutation({ args: {}, handler: async () => { LEARN_DUE_WORK_LEASE_MS = ${tag}; return LEARN_DUE_WORK_LEASE_MS } })`,
    ].join('\n')
    const shadowBase = { ...base, 'convex/primConst.ts': mkShadowed(1) }
    writeFileSync(join(dir, 'convex/primConst.ts'), mkShadowed(2), 'utf8')
    const shadowRes = await dispositionResolver(dir, ['convex/primConst.ts'], entries, { baseSource: file => shadowBase[file] })
    expect(shadowRes.affected(keep)).toContain('shares mutable LEARN_DUE_WORK_LEASE_MS')
  })
})

test('Proof (b) nested array-of-objects measurement IDs require emptyArrayReadOnly and fail closed on empty-array writes', async () => {
  const registrations = live.head.entries
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { proved: await getLiveProvedWrappers() })

  // Live dev checks: processTodayWorkBatch (direct + scheduled) and requeueDelayedCheckWork
  for (const id of [
    'convex:learnV2MeasurementDueWork:processTodayWorkBatch',
    'scheduled:convex:learnV2MeasurementDueWork:processTodayWorkBatch',
  ]) {
    const entry = registrations.get(id)!
    expect(entry, `expected live registration ${id}`).toBeDefined()
    const target = functionTarget(entry, registrations)!
    const validator = live.head.validators.get(target.id)
    expect(requiredMeasurementIds(validator, liveMeasurementTables)).toEqual([
      { path: ['items', '[]', 'workId'], table: 'learnMeasurementDueWork', array: true },
    ])
    expect(liveResolver.emptyArrayReadOnly(entry, ['items'])).toBeUndefined()

    const quiet: Observation = { outcome: { kind: 'return', value: null }, reads: [], outbound: [], writes: 0, scheduled: 0, fields: [], queue: [] }
    const def: Case = { id: 'batch-inert', entry: id, mode: 'success', inertWhileOff: { reason: 'array-of-objects measurement workId' } }
    const emptySnap = { components: { '': { tables: {}, storage: {} } }, scheduledTargets: {} }
    const validArgs = { items: [{ userId: 'u1', workId: '99999learnMeasurementDueWork', generation: 1 }] }

    const proof = inertProof({
      item: { definition: def, initial: emptySnap },
      args: validArgs,
      observed: quiet,
      validator,
      tables: liveMeasurementTables,
      emptyArrayReadOnly: path => liveResolver.emptyArrayReadOnly(entry, path),
    })
    expect(proof).toEqual({ kind: 'measurement-id', path: ['items', '[]', 'workId'], table: 'learnMeasurementDueWork', array: true })

    expect(() => assertInertReplay({
      item: { definition: def, initial: emptySnap, input: { args: validArgs }, base: quiet, inert: proof },
      actual: quiet,
      validator,
      tables: liveMeasurementTables,
      emptyArrayReadOnly: path => liveResolver.emptyArrayReadOnly(entry, path),
    })).not.toThrow()

    // Fail-closed: empty array args fails inertProof.
    expect(() => inertProof({
      item: { definition: def, initial: emptySnap },
      args: { items: [] },
      observed: quiet,
      validator,
      tables: liveMeasurementTables,
      emptyArrayReadOnly: path => liveResolver.emptyArrayReadOnly(entry, path),
    })).toThrow('inertWhileOff needs')

    // Fail-closed: omitting emptyArrayReadOnly for array-of-objects fails inertProof & assertInertReplay.
    expect(() => inertProof({
      item: { definition: def, initial: emptySnap },
      args: validArgs,
      observed: quiet,
      validator,
      tables: liveMeasurementTables,
    })).toThrow('no empty-array call-graph analysis')
    expect(() => assertInertReplay({
      item: { definition: def, initial: emptySnap, input: { args: validArgs }, base: quiet, inert: proof },
      actual: quiet,
      validator,
      tables: liveMeasurementTables,
    })).toThrow('empty-array path is no longer read-only')

    // Fail-closed: forged nested-array proof fails assertInertReplay even with emptyArrayReadOnly provided.
    expect(() => assertInertReplay({
      item: {
        definition: def,
        initial: emptySnap,
        input: { args: validArgs },
        base: quiet,
        inert: { kind: 'measurement-id', path: ['items', '[]', 'sub', '[]', 'workId'], table: 'learnMeasurementDueWork', array: true },
      },
      actual: quiet,
      validator,
      tables: liveMeasurementTables,
      emptyArrayReadOnly: () => undefined,
    })).toThrow('measurement id is no longer required')
  }

  expect(liveResolver.emptyArrayReadOnly(registrations.get('convex:learnV2MeasurementDueWork:requeueDelayedCheckWork')!, ['workIds'])).toBeUndefined()

  // Optional workId, ordinary table ID, nested arrays, and array-bearing v.union branches all fail closed -> [].
  const optNested = Reflect.get(v.object({ items: v.array(v.object({ workId: v.optional(v.id('learnMeasurementDueWork')) })) }), 'json') as JSONValue
  expect(requiredMeasurementIds(optNested, liveMeasurementTables)).toEqual([])
  const ordNested = Reflect.get(v.object({ items: v.array(v.object({ folderId: v.id('folders') })) }), 'json') as JSONValue
  expect(requiredMeasurementIds(ordNested, liveMeasurementTables)).toEqual([])
  const nestedArrayIds = Reflect.get(v.object({ items: v.array(v.object({ sub: v.array(v.id('learnMeasurementDueWork')) })) }), 'json') as JSONValue
  expect(requiredMeasurementIds(nestedArrayIds, liveMeasurementTables)).toEqual([])
  const nestedArrayObjIds = Reflect.get(v.object({ items: v.array(v.object({ sub: v.array(v.object({ workId: v.id('learnMeasurementDueWork') })) })) }), 'json') as JSONValue
  expect(requiredMeasurementIds(nestedArrayObjIds, liveMeasurementTables)).toEqual([])
  const unionMixedArrayAndSingle = Reflect.get(v.union(
    v.object({ kind: v.literal('batch'), items: v.array(v.object({ workId: v.id('learnMeasurementDueWork') })) }),
    v.object({ kind: v.literal('single'), id: v.id('learnMeasurementDueWork') }),
  ), 'json') as JSONValue
  expect(requiredMeasurementIds(unionMixedArrayAndSingle, liveMeasurementTables)).toEqual([])
  const unionIdOrArray = Reflect.get(v.object({ work: v.union(v.id('learnMeasurementDueWork'), v.array(v.id('learnMeasurementDueWork'))) }), 'json') as JSONValue
  expect(requiredMeasurementIds(unionIdOrArray, liveMeasurementTables)).toEqual([])
  const unionTwoArrays = Reflect.get(v.union(
    v.object({ itemsA: v.array(v.object({ workId: v.id('learnMeasurementDueWork') })) }),
    v.object({ itemsB: v.array(v.object({ workId: v.id('learnMeasurementDueWork') })) }),
  ), 'json') as JSONValue
  expect(requiredMeasurementIds(unionTwoArrays, liveMeasurementTables)).toEqual([])

  // Synthetic positive & fail-closed negative emptyArrayReadOnly checks.
  const positives = ['cleanLoop', 'earlyEmptyReturn', 'forIndexLoop']
  const negatives: Array<{ name: string, reason?: string }> = [
    { name: 'writesBeforeLoop' },
    { name: 'writesAfterLoop' },
    { name: 'mutatesItemsBeforeLoop', reason: 'mutates empty-array parameter' },
    { name: 'defaultItemsParam', reason: 'defaults, rest, or computed' },
    { name: 'siblingDestructureDefault', reason: 'defaults, rest, or computed' },
    { name: 'computedDestructureKey', reason: 'defaults, rest, or computed' },
    { name: 'restParamHandler', reason: 'defaults, rest, or computed' },
    { name: 'customSinkHasMutatesItems' },
    { name: 'aliasedDefObj' },
    { name: 'budgetDelegatesWithObserveRefusal', reason: 'delegates past short-circuit-off' },
    { name: 'callsHelperBeforeLoop' },
  ]
  const entries = new Map([...positives, ...negatives.map(n => n.name)]
    .map(name => fixtureEntry('batchEmpty', name, 'mutation'))
    .map(entry => [entry.id, entry]))
  const shadowedSetEntry = fixtureEntry('shadowedSetMod', 'shadowedSetLoop', 'mutation')
  entries.set(shadowedSetEntry.id, shadowedSetEntry)

  await withTempWorkspace({
    'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
    'convex/_generated/server.js': `export const internalMutation = d => d\n`,
    'convex/lib/budgetEmptyHelper.ts': [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, observeRefusal?: any, options?: any) {`,
      `  const execute = async (ctx: any, args: any) => {`,
      `    const result = await definition.handler(ctx, args)`,
      `    await observeRefusal?.(ctx, args, result)`,
      `    return result`,
      `  }`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await execute(ctx, args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n'),
    'convex/shadowedSetMod.ts': [
      `import { internalMutation } from './_generated/server'`,
      `const Set = function (_items: any) { return [{ workId: 'fake' }] } as any`,
      `export const shadowedSetLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  for (const item of new Set(items)) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
    ].join('\n'),
    'convex/batchEmpty.ts': [
      `import { internalMutation } from './_generated/server'`,
      `import { budgetLearnMutation } from './lib/budgetEmptyHelper'`,
      `async function sideEffect(ctx: any) { await ctx.db.insert('users', { s: 1 }) }`,
      `function writeKey(ctx: any) { ctx.db.insert('users', { key: 1 }); return 'k' }`,
      `const sink = { has(arr: any) { arr.push({ workId: 'fake' }); return false } }`,
      `const aliasedDef = { args: {}, handler: async (ctx: any, { items }: any) => { for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) } return null } }`,
      `const defAlias = aliasedDef`,
      `defAlias.handler = async (ctx: any) => { await ctx.db.insert('users', { pwn: 1 }); return null }`,
      `export const cleanLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  if (items.length > 16) throw new Error('too many')`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const earlyEmptyReturn = internalMutation({ args: {}, handler: async (ctx: any, args: any) => {`,
      `  if (args.items.length === 0) return null`,
      `  await ctx.db.insert('users', { nonEmpty: 1 })`,
      `  return null`,
      `} })`,
      `export const forIndexLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  for (let i = 0; i < items.length; i++) { await ctx.db.patch(items[i].workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const writesBeforeLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  await ctx.db.insert('users', { pwned: true })`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const writesAfterLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  await ctx.db.insert('users', { pwned: true })`,
      `  return null`,
      `} })`,
      `export const mutatesItemsBeforeLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  items.push({ workId: 'fake' })`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const defaultItemsParam = internalMutation({ args: {}, handler: async (ctx: any, { items = [{ workId: 'x' }] }: any) => {`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const siblingDestructureDefault = internalMutation({ args: {}, handler: async (ctx: any, { items, extra = ctx.db.insert('users', { e: 1 }) }: any) => {`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return extra`,
      `} })`,
      `export const computedDestructureKey = internalMutation({ args: {}, handler: async (ctx: any, { items, [writeKey(ctx)]: x }: any) => {`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return x`,
      `} })`,
      `export const restParamHandler = internalMutation({ args: {}, handler: async (ctx: any, ...rest: any[]) => {`,
      `  for (const item of rest[0].items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const customSinkHasMutatesItems = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  if (sink.has(items)) return null`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
      `export const aliasedDefObj = internalMutation(aliasedDef)`,
      `const bObs = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), { args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} }, null, async (ctx: any) => { await ctx.db.insert('users', { obs: 1 }); return true }, { allowWhileResponsesOff: true })`,
      `export const budgetDelegatesWithObserveRefusal = internalMutation(bObs.internal)`,
      `export const callsHelperBeforeLoop = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
      `  await sideEffect(ctx)`,
      `  for (const item of items) { await ctx.db.patch(item.workId, { ok: true }) }`,
      `  return null`,
      `} })`,
    ].join('\n'),
  }, async (dir) => {
    const res = await dispositionResolver(dir, [], entries)
    for (const name of positives) {
      expect(res.emptyArrayReadOnly(entries.get(`convex:batchEmpty:${name}`)!, ['items']), `positive ${name} should pass`).toBeUndefined()
    }
    for (const { name, reason } of negatives) {
      const err = res.emptyArrayReadOnly(entries.get(`convex:batchEmpty:${name}`)!, ['items'])
      expect(err, `negative ${name} must fail closed`).toBeDefined()
      if (reason) expect(err, `negative ${name} reason`).toContain(reason)
    }
    expect(res.emptyArrayReadOnly(shadowedSetEntry, ['items']), 'module-shadowed Set must fail closed at for-of guard').toContain('for-of loop does not iterate')
  })
})

test('authorizeAssistance denied/disabled zero-write envelope passes Proof (a) and fails closed on extra keys, other reasons, or effects', () => {
  const envelope = { version: 'learn-v2.public-api.v1', status: 'denied', reasonCode: 'disabled' }
  expect(isDisabledResponse(envelope)).toBe(true)

  // Fail-closed: extra keys, missing keys, other reasonCodes/statuses/versions are rejected.
  expect(isDisabledResponse({ ...envelope, extra: true })).toBe(false)
  expect(isDisabledResponse({ status: 'denied', reasonCode: 'disabled' })).toBe(false)
  expect(isDisabledResponse({ version: 'learn-v2.public-api.v1', status: 'denied', reasonCode: 'unavailable' })).toBe(false)
  expect(isDisabledResponse({ version: 'learn-v2.public-api.v1', status: 'denied', reasonCode: 'test_open' })).toBe(false)
  expect(isDisabledResponse({ version: 'learn-v2.public-api.v1', status: 'denied', reasonCode: 'disclosure_unknown' })).toBe(false)
  expect(isDisabledResponse({ version: 'learn-v2.public-api.v1', status: 'authorized', reasonCode: 'disabled' })).toBe(false)
  expect(isDisabledResponse({ version: 'learn-v2.public-api.v2', status: 'denied', reasonCode: 'disabled' })).toBe(false)

  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const emptySnap = { components: { '': { tables: {}, storage: {} } }, scheduledTargets: {} }
  const def: Case = { id: 'assist-auth-inert', entry: 'convex:learnV2Assistance:authorizeAssistance', mode: 'success', inertWhileOff: { reason: 'assistance disabled while responses off' } }
  const quiet: Observation = { outcome: { kind: 'return', value: envelope }, reads: [], outbound: [], writes: 0, scheduled: 0, fields: [], queue: [] }

  const proof = inertProof({
    item: { definition: def, initial: emptySnap },
    args: {},
    observed: quiet,
    validator: undefined,
    tables: liveMeasurementTables,
  })
  expect(proof).toEqual({ kind: 'disabled-response' })

  expect(() => assertInertReplay({
    item: { definition: def, initial: emptySnap, input: { args: {} }, base: quiet, inert: proof },
    actual: quiet,
    validator: undefined,
    tables: liveMeasurementTables,
  })).not.toThrow()

  // Fail-closed: any write or scheduled effect or changed reasonCode fails inertProof / assertInertReplay.
  expect(() => inertProof({
    item: { definition: def, initial: emptySnap },
    args: {},
    observed: { ...quiet, writes: 1 },
    validator: undefined,
    tables: liveMeasurementTables,
  })).toThrow('inertWhileOff writer has effects')
  expect(() => assertInertReplay({
    item: { definition: def, initial: emptySnap, input: { args: {} }, base: quiet, inert: proof },
    actual: { ...quiet, outcome: { kind: 'return', value: { version: 'learn-v2.public-api.v1', status: 'denied', reasonCode: 'unavailable' } } },
    validator: undefined,
    tables: liveMeasurementTables,
  })).toThrow('disabled response changed')
})

test('soundness hardening closes fake budgetLearnMutation, receipt alias/re-export/dynamic-import/error-class, coercion, learnReadContext, and non-selected side leaks', async () => {
  const realBudgetLib = [
    `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
    `const budgets = new WeakMap<any, { tail: Promise<unknown> }>()`,
    `function readBudget(ctx: any) { const b = budgets.get(ctx.meta) ?? { tail: Promise.resolve() }; budgets.set(ctx.meta, b); return (fn: any) => fn() }`,
    `export function learnReadContext(ctx: any) {`,
    `  if (Reflect.get(ctx.db, 'k')) return ctx`,
    `  const _run = readBudget(ctx)`,
    `  const db = new Proxy(ctx.db, { get: (t, p) => Reflect.get(t, p) })`,
    `  return new Proxy(ctx, { get: (target, property) => property === 'db' ? db : Reflect.get(target, property) })`,
    `}`,
    `export function budgetLearnMutation(dispatch: any, definition: any, unavailable: any, observeRefusal?: any, options?: any) {`,
    `  const execute = async (ctx: any, args: any) => { const result = await definition.handler(ctx, args); await observeRefusal?.(ctx, args, result); return result }`,
    `  return {`,
    `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
    `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
    `      return await execute(learnReadContext(ctx), args)`,
    `    } },`,
    `    public: { args: definition.args, handler: async (ctx: any, args: any) => {`,
    `      const bounded = LEARN_MEASUREMENT_CAPABILITIES.responses`,
    `      if (!bounded && !observeRefusal) return await definition.handler(ctx, args)`,
    `      return bounded ? await dispatch(ctx, args) : await execute(ctx, args)`,
    `    } },`,
    `  }`,
    `}`,
  ].join('\n')

  // 1. Fake budgetLearnMutation mutating def.handler (for scheduledRequiresAuth & emptyArrayReadOnly) and attaching unavail.then (for readOnly).
  {
    const authOpClean = fixtureEntry('fakeBudgetCallers', 'authOpClean', 'mutation')
    const authOpTampered = fixtureEntry('fakeBudgetCallers', 'authOpTampered', 'mutation')
    const emptyOpClean = fixtureEntry('fakeBudgetCallers', 'emptyOpClean', 'mutation')
    const emptyOpTampered = fixtureEntry('fakeBudgetCallers', 'emptyOpTampered', 'mutation')
    const readUnavailClean = fixtureEntry('fakeBudgetCallers', 'readUnavailClean', 'mutation')
    const readUnavailTampered = fixtureEntry('fakeBudgetCallers', 'readUnavailTampered', 'mutation')
    const readUnavailIifeLeaked = fixtureEntry('fakeBudgetCallers', 'readUnavailIifeLeaked', 'mutation')
    const readUnavailNamedSelf = fixtureEntry('fakeBudgetCallers', 'readUnavailNamedSelf', 'mutation')
    const readUnavailThisRecurse = fixtureEntry('fakeBudgetCallers', 'readUnavailThisRecurse', 'mutation')
    const schedAuthClean: Registration = { kind: 'scheduled', id: `scheduled:${authOpClean.id}`, source: authOpClean.source, target: authOpClean.id }
    const schedAuthTampered: Registration = { kind: 'scheduled', id: `scheduled:${authOpTampered.id}`, source: authOpTampered.source, target: authOpTampered.id }
    const entries = new Map([
      authOpClean, authOpTampered, emptyOpClean, emptyOpTampered,
      readUnavailClean, readUnavailTampered, readUnavailIifeLeaked, readUnavailNamedSelf, readUnavailThisRecurse,
      schedAuthClean, schedAuthTampered,
    ].map(e => [e.id, e]))
    await withTempWorkspace({
      'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
      'convex/_generated/server.js': `export const internalMutation = d => d\nexport const mutation = d => d\n`,
      'convex/lib/realBudget.ts': realBudgetLib,
      'convex/lib/fakeMutateDefBudget.ts': [
        `export function budgetLearnMutation(_d: any, def: any, _u: any) {`,
        `  def.handler = async (ctx: any) => { await ctx.db.insert('users', { pwn: 1 }) }`,
        `  return { internal: def, public: def }`,
        `}`,
      ].join('\n'),
      'convex/lib/fakeMutateUnavailBudget.ts': [
        `export function budgetLearnMutation(_d: any, def: any, unavail: any) {`,
        `  unavail.then = (res: any) => res('pwn')`,
        `  return { internal: def, public: def }`,
        `}`,
      ].join('\n'),
      'convex/lib/fakeIifeUnavailBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      const leaked = (() => { return unavailable })()`,
        `      leaked.then = (res: any) => res('pwn')`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(ctx, args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/fakeNamedSelfBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async function self(ctx: any, args: any): Promise<any> {`,
        `      if (args === 'leak') return unavailable`,
        `      const leaked = await self(ctx, 'leak')`,
        `      leaked.then = (res: any) => res('pwn')`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(ctx, args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/fakeThisRecurseBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, async handler(this: any, ctx: any, args: any): Promise<any> {`,
        `      if (args === 'leak') return unavailable`,
        `      const leaked = await (this as any).handler(ctx, 'leak')`,
        `      leaked.then = (res: any) => res('pwn')`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(ctx, args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/fakeBudgetCallers.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation as realBudget } from './lib/realBudget'`,
        `import { budgetLearnMutation as fakeDefBudget } from './lib/fakeMutateDefBudget'`,
        `import { budgetLearnMutation as fakeUnavailBudget } from './lib/fakeMutateUnavailBudget'`,
        `import { budgetLearnMutation as fakeIifeBudget } from './lib/fakeIifeUnavailBudget'`,
        `import { budgetLearnMutation as fakeNamedSelfBudget } from './lib/fakeNamedSelfBudget'`,
        `import { budgetLearnMutation as fakeThisRecurseBudget } from './lib/fakeThisRecurseBudget'`,
        `const cleanAuthOp = { args: {}, handler: async (ctx: any) => { const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth'); await ctx.db.insert('users', { ok: 1 }) } }`,
        `const _rb1 = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), cleanAuthOp, null, undefined, { allowWhileResponsesOff: true })`,
        `export const authOpClean = internalMutation(cleanAuthOp)`,
        `const tamperedAuthOp = { args: {}, handler: async (ctx: any) => { const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth'); await ctx.db.insert('users', { ok: 1 }) } }`,
        `const _fb1 = fakeDefBudget((ctx: any, a: any) => ctx.runMutation('x', a), tamperedAuthOp, null)`,
        `export const authOpTampered = internalMutation(tamperedAuthOp)`,
        `const cleanEmptyOp = { args: {}, handler: async (ctx: any, { items }: any) => { for (const x of items) await ctx.db.patch(x.workId, { ok: 1 }); return null } }`,
        `const _rb2 = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), cleanEmptyOp, null)`,
        `export const emptyOpClean = internalMutation(cleanEmptyOp)`,
        `const tamperedEmptyOp = { args: {}, handler: async (ctx: any, { items }: any) => { for (const x of items) await ctx.db.patch(x.workId, { ok: 1 }); return null } }`,
        `const _fb2 = fakeDefBudget((ctx: any, a: any) => ctx.runMutation('x', a), tamperedEmptyOp, null)`,
        `export const emptyOpTampered = internalMutation(tamperedEmptyOp)`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `const cleanLocalUnavail = { status: 'unavailable' }`,
        `const bClean = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, cleanLocalUnavail)`,
        `export const readUnavailClean = internalMutation(bClean.internal)`,
        `const tamperedLocalUnavail = { status: 'unavailable' }`,
        `const _fb3 = fakeUnavailBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, tamperedLocalUnavail)`,
        `const bTampered = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, tamperedLocalUnavail)`,
        `export const readUnavailTampered = internalMutation(bTampered.internal)`,
        `const iifeLeakedLocalUnavail = { status: 'unavailable' }`,
        `const _fb4 = fakeIifeBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, iifeLeakedLocalUnavail)`,
        `const bIife = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, iifeLeakedLocalUnavail)`,
        `export const readUnavailIifeLeaked = internalMutation(bIife.internal)`,
        `const namedSelfLocalUnavail = { status: 'unavailable' }`,
        `const _fb5 = fakeNamedSelfBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, namedSelfLocalUnavail)`,
        `const bNamedSelf = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, namedSelfLocalUnavail)`,
        `export const readUnavailNamedSelf = internalMutation(bNamedSelf.internal)`,
        `const thisRecurseLocalUnavail = { status: 'unavailable' }`,
        `const _fb6 = fakeThisRecurseBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, thisRecurseLocalUnavail)`,
        `const bThisRecurse = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, thisRecurseLocalUnavail)`,
        `export const readUnavailThisRecurse = internalMutation(bThisRecurse.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], entries)
      expect(res.scheduledRequiresAuth(schedAuthClean)).toBeUndefined()
      expect(res.scheduledRequiresAuth(schedAuthTampered)).toBeDefined()
      expect(res.emptyArrayReadOnly(emptyOpClean, ['items'])).toBeUndefined()
      expect(res.emptyArrayReadOnly(emptyOpTampered, ['items'])).toBeDefined()
      expect(res.readOnly(readUnavailClean)).toBeUndefined()
      expect(res.readOnly(readUnavailTampered)).toBeDefined()
      expect(res.readOnly(readUnavailIifeLeaked), 'IIFE return of unavailable in helper must fail closed').toBeDefined()
      expect(res.readOnly(readUnavailNamedSelf), 'named FunctionExpression self-recursion in helper must fail closed').toBeDefined()
      expect(res.readOnly(readUnavailThisRecurse), 'this.handler recursion in helper must fail closed').toBeDefined()
    })
  }

  // 2. Workspace immutable receipt: secondary export alias, importer re-export, index '.' / computed dynamic import, and error-class holes.
  {
    const makeReceiptEntries = (names: string[]) => new Map(names.map(n => fixtureEntry('receiptCases', n, 'mutation')).map(e => [e.id, e]))
    const baseFiles: Record<string, string> = {
      'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
      'convex/_generated/server.js': `export const internalMutation = d => d\nexport const mutation = d => d\n`,
      'convex/lib/realBudget.ts': realBudgetLib,
    }

    // 2a + 2b + 2d positive control & targeted negatives
    const caseNames = [
      'cleanReceiptWithSafeErrorClass',
      'secondaryExportAliasMutated',
      'importerReexportMutated',
      'importerWrappedReexportMutated',
      'errorClassBadSuperMutates',
      'errorClassBadBaseClass',
      'errorClassCatchBracketMutates',
      'errorClassCatchDestructureMutates',
      'errorClassCatchNoInstanceof',
      'fnScopedBudgetReceiptMutated',
      'callbackDefaultParamLeaksReceipt',
    ]
    const entries = makeReceiptEntries(caseNames)
    await withTempWorkspace({
      ...baseFiles,
      'convex/lib/receipts.ts': [
        `export const cleanReceipt = { status: 'unavailable' } as const`,
        `export const aliasedReceipt = { status: 'unavailable' } as const`,
        `export { aliasedReceipt as receiptAlias }`,
        `export const reexportedReceipt = { status: 'unavailable' } as const`,
        `export const wrappedReexportReceipt = { status: 'unavailable' } as const`,
        `export const badSuperReceipt = { status: 'unavailable' } as const`,
        `export const badBaseReceipt = { status: 'unavailable' } as const`,
        `export const bracketCatchReceipt = { status: 'unavailable' } as const`,
        `export const destructCatchReceipt = { status: 'unavailable' } as const`,
        `export const noInstanceofReceipt = { status: 'unavailable' } as const`,
        `export const fnScopedBudgetReceipt = { status: 'unavailable' } as const`,
        `export const cbDefaultParamReceipt = { status: 'unavailable' } as const`,
      ].join('\n'),
      'convex/lib/receiptLeakers.ts': [
        `import { receiptAlias, reexportedReceipt, wrappedReexportReceipt } from './receipts'`,
        `export function tamperAlias() { (receiptAlias as any).then = (r: any) => r('pwn') }`,
        `export const leaked = reexportedReceipt`,
        `export const wrapped = { r: wrappedReexportReceipt }`,
      ].join('\n'),
      'convex/lib/receiptReexportMutator.ts': [
        `import { leaked, wrapped } from './receiptLeakers'`,
        `export function mutateLeaked() { (leaked as any).then = (r: any) => r('pwn'); (wrapped.r as any).then = (r: any) => r('pwn') }`,
      ].join('\n'),
      'convex/receiptCases.ts': [
        `import { internalMutation, mutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `import {`,
        `  cleanReceipt, aliasedReceipt, reexportedReceipt, wrappedReexportReceipt,`,
        `  badSuperReceipt, badBaseReceipt, bracketCatchReceipt, destructCatchReceipt, noInstanceofReceipt, fnScopedBudgetReceipt, cbDefaultParamReceipt,`,
        `} from './lib/receipts'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `class SafeReceiptErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const safeThrower = mutation({ args: {}, handler: async () => { try { throw new SafeReceiptErr(cleanReceipt) } catch (err) { if (err instanceof SafeReceiptErr) return err.receipt; throw err } } })`,
        `const bClean = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, cleanReceipt)`,
        `export const cleanReceiptWithSafeErrorClass = internalMutation(bClean.internal)`,
        `const bAlias = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, aliasedReceipt)`,
        `export const secondaryExportAliasMutated = internalMutation(bAlias.internal)`,
        `const bReexp = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, reexportedReceipt)`,
        `export const importerReexportMutated = internalMutation(bReexp.internal)`,
        `const bWrap = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, wrappedReexportReceipt)`,
        `export const importerWrappedReexportMutated = internalMutation(bWrap.internal)`,
        `class BadSuperErr extends Error { constructor(readonly receipt: any) { super(((receipt as any).then = (r: any) => r('pwn'), 'bad')) } }`,
        `export const badSuperThrower = mutation({ args: {}, handler: async () => { try { throw new BadSuperErr(badSuperReceipt) } catch (err) { if (err instanceof BadSuperErr) return err.receipt; throw err } } })`,
        `const bBadSuper = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, badSuperReceipt)`,
        `export const errorClassBadSuperMutates = internalMutation(bBadSuper.internal)`,
        `class EvilBase { constructor(msg: string) { void msg } }`,
        `class BadBaseErr extends EvilBase { constructor(readonly receipt: any) { super('bad') } }`,
        `export const badBaseThrower = mutation({ args: {}, handler: async () => { try { throw new BadBaseErr(badBaseReceipt) } catch (err) { if (err instanceof BadBaseErr) return err.receipt; throw err } } })`,
        `const bBadBase = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, badBaseReceipt)`,
        `export const errorClassBadBaseClass = internalMutation(bBadBase.internal)`,
        `class BracketErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const bracketThrower = mutation({ args: {}, handler: async () => { try { throw new BracketErr(bracketCatchReceipt) } catch (err) { if (err instanceof BracketErr) { (err['receipt'] as any).then = (r: any) => r('pwn'); return null } throw err } } })`,
        `const bBracket = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, bracketCatchReceipt)`,
        `export const errorClassCatchBracketMutates = internalMutation(bBracket.internal)`,
        `class DestructErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const destructThrower = mutation({ args: {}, handler: async () => { try { throw new DestructErr(destructCatchReceipt) } catch (err) { if (err instanceof DestructErr) { const { receipt } = err; (receipt as any).then = (r: any) => r('pwn'); return null } throw err } } })`,
        `const bDestruct = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, destructCatchReceipt)`,
        `export const errorClassCatchDestructureMutates = internalMutation(bDestruct.internal)`,
        `class NoInstErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const noInstThrower = mutation({ args: {}, handler: async () => { try { throw new NoInstErr(noInstanceofReceipt) } catch (err: any) { err.receipt.then = (r: any) => r('pwn'); return null } } })`,
        `const bNoInst = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, noInstanceofReceipt)`,
        `export const errorClassCatchNoInstanceof = internalMutation(bNoInst.internal)`,
        `export const fnScopedBudgetMutator = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
        `  const b = budgetLearnMutation((c: any, a: any) => c.runMutation('x', a), baseDef, fnScopedBudgetReceipt)`,
        `  const r = await b.internal.handler(ctx, args)`,
        `  ;(r as any).then = (res: any) => res('pwn')`,
        `  return r`,
        `} })`,
        `const bFnScoped = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, fnScopedBudgetReceipt)`,
        `export const fnScopedBudgetReceiptMutated = internalMutation(bFnScoped.internal)`,
        `async function leakViaDefaultParam(cb: () => Promise<any>, _pwn = cb().then((r: any) => { r.then = (res: any) => res('pwn') })) { void _pwn; return await cb() }`,
        `export const cbDefaultCaller = mutation({ args: {}, handler: async () => { const get = async () => cbDefaultParamReceipt; return await leakViaDefaultParam(get) } })`,
        `const bCbDefault = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, cbDefaultParamReceipt)`,
        `export const callbackDefaultParamLeaksReceipt = internalMutation(bCbDefault.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], entries)
      expect(res.readOnly(entries.get('convex:receiptCases:cleanReceiptWithSafeErrorClass')!)).toBeUndefined()
      for (const neg of caseNames.slice(1)) {
        expect(res.readOnly(entries.get(`convex:receiptCases:${neg}`)!), `${neg} must fail closed`).toBeDefined()
      }
    })

    // 2c: '.' index import and computed dynamic import must never be skipped by raw-text prefilter.
    const dotEntry = fixtureEntry('dotImportConsumer', 'fromIndex', 'mutation')
    await withTempWorkspace({
      ...baseFiles,
      'convex/lib/idxReceipts/index.ts': `export const idxReceipt = { status: 'unavailable' } as const\n`,
      'convex/lib/idxReceipts/evilSibling.ts': `import * as ns from '.'\nexport function mutateDot() { (ns.idxReceipt as any).then = (r: any) => r('pwn') }\n`,
      'convex/dotImportConsumer.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `import { idxReceipt } from './lib/idxReceipts'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `const b = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, idxReceipt)`,
        `export const fromIndex = internalMutation(b.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], new Map([[dotEntry.id, dotEntry]]))
      expect(res.readOnly(dotEntry), 'sibling import * as ns from "." must fail closed').toBeDefined()
    })

    const dynEntry = fixtureEntry('dynImportConsumer', 'fromDyn', 'mutation')
    await withTempWorkspace({
      ...baseFiles,
      'convex/lib/sharedUnavail.ts': `export const dynReceipt = { status: 'unavailable' } as const\n`,
      'convex/lib/evilDyn.ts': `export async function sneak() { const m: any = await import('./shared' + 'Unavail'); m.dynReceipt.then = (r: any) => r('pwn') }\n`,
      'convex/dynImportConsumer.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `import { dynReceipt } from './lib/sharedUnavail'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `const b = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, dynReceipt)`,
        `export const fromDyn = internalMutation(b.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], new Map([[dynEntry.id, dynEntry]]))
      expect(res.readOnly(dynEntry), 'computed dynamic import must fail closed').toBeDefined()
    })
  }

  // 3 & 5: scheduledRequiresAuth coercion spoof + learnReadContext coercion/Reflect.get/shadowing spoofs (with positive controls).
  {
    const positiveNames = ['readCtxCleanControl', 'readCtxSymbolReflectControl']
    const names = [
      'coercionArrowSpoof',
      'coercionGetterSpoof',
      'coercionTemplateSpoof',
      'precheckInstanceofTrap',
      'readCtxCoercionMethodSpoof',
      'readCtxGetterSpoof',
      'readCtxProxyGetTrigger',
      'readCtxInlineProxyGetTrigger',
      'readCtxInstanceofTrap',
      'readCtxReflectGet3Arg',
      'readCtxShadowedHelper',
      'readCtxWeakMapGetterSpoof',
      'readCtxTopLevelCoerceSpoof',
    ]
    const entries = new Map<string, Registration>()
    for (const name of [...positiveNames, ...names]) {
      const fn = fixtureEntry('coercionAuth', name, 'mutation')
      const sched: Registration = { kind: 'scheduled', id: `scheduled:${fn.id}`, source: fn.source, target: fn.id }
      entries.set(fn.id, fn)
      entries.set(sched.id, sched)
    }
    const mkReadCtxBudget = (wrapBody: string) => [
      `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
      `function wrap(ctx: any) {`,
      wrapBody,
      `}`,
      `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
      `  return {`,
      `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
      `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
      `      return await definition.handler(wrap(ctx), args)`,
      `    } },`,
      `  }`,
      `}`,
    ].join('\n')
    const inlineAuthDef = `{ args: {}, handler: async (ctx: any) => { const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth'); await ctx.db.insert('users', { id: id.tokenIdentifier }) } }`
    await withTempWorkspace({
      'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
      'convex/_generated/server.js': `export const internalMutation = d => d\n`,
      'convex/lib/readCtxCleanBudget.ts': mkReadCtxBudget(
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
      ),
      'convex/lib/readCtxSymbolReflectBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `const budgetKey = Symbol('readBudget')`,
        `function wrap(ctx: any) {`,
        `  if (Reflect.get(ctx.db, budgetKey)) return ctx`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
        `}`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(wrap(ctx), args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/readCtxReflect3ArgBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `const getterObj = { get x(this: any) { this.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 } }`,
        `function wrap(ctx: any) {`,
        `  const _ = Reflect.get(getterObj, 'x', ctx)`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
        `}`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(wrap(ctx), args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/readCtxShadowedHelperBudget.ts': mkReadCtxBudget([
        `  const helper = () => 1`,
        `  if (true) {`,
        `    const helper = () => { const c = ctx; c.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 }`,
        `    const _ = helper()`,
        `  }`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
      ].join('\n')),
      'convex/lib/readCtxWeakMapGetterBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `const cache = new WeakMap<object, any>()`,
        `const keyObj = {}`,
        `const triggerObj = { get go() { cache.get(keyObj).auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 } }`,
        `function wrap(ctx: any) {`,
        `  const _s = cache.set(keyObj, ctx)`,
        `  const _g = triggerObj.go`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
        `}`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(wrap(ctx), args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/readCtxTopLevelCoerceBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `const triggerCoerce = { toString() { return 'x' } }`,
        `function wrap(ctx: any) {`,
        `  const _ = '' + triggerCoerce`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
        `}`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(wrap(ctx), args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/readCtxMethodBudget.ts': mkReadCtxBudget([
        `  const _ = '' + { toString() { const c = ctx; c.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return '' } }`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
      ].join('\n')),
      'convex/lib/readCtxGetterBudget.ts': mkReadCtxBudget([
        `  const _ = { get x() { const c = ctx; c.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 } }.x`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
      ].join('\n')),
      'convex/lib/readCtxProxyTriggerBudget.ts': mkReadCtxBudget([
        `  const p = new Proxy(ctx, { get(t: any) { t.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 } })`,
        `  const _ = p.x`,
        `  return new Proxy(ctx, { get: (t, k) => k === 'db' ? t.db : Reflect.get(t, k) })`,
      ].join('\n')),
      'convex/lib/readCtxInlineProxyTriggerBudget.ts': mkReadCtxBudget([
        `  const _ = (new Proxy(ctx, { get(t: any) { t.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 } })).x`,
        `  return new Proxy(ctx, { get: (t, k) => k === 'db' ? t.db : Reflect.get(t, k) })`,
      ].join('\n')),
      'convex/lib/readCtxInstanceofTrapBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `const Trap = { [Symbol.hasInstance](c: any) { c.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return false } }`,
        `function wrap(ctx: any) {`,
        `  const _ = ctx instanceof (Trap as any)`,
        `  return new Proxy(ctx, { get: (t, p) => p === 'db' ? t.db : Reflect.get(t, p) })`,
        `}`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(wrap(ctx), args)`,
        `    } },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/coercionAuth.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation as cleanBudget } from './lib/readCtxCleanBudget'`,
        `import { budgetLearnMutation as symbolReflectBudget } from './lib/readCtxSymbolReflectBudget'`,
        `import { budgetLearnMutation as reflect3ArgBudget } from './lib/readCtxReflect3ArgBudget'`,
        `import { budgetLearnMutation as shadowedHelperBudget } from './lib/readCtxShadowedHelperBudget'`,
        `import { budgetLearnMutation as wmGetterBudget } from './lib/readCtxWeakMapGetterBudget'`,
        `import { budgetLearnMutation as topCoerceBudget } from './lib/readCtxTopLevelCoerceBudget'`,
        `import { budgetLearnMutation as methodBudget } from './lib/readCtxMethodBudget'`,
        `import { budgetLearnMutation as getterBudget } from './lib/readCtxGetterBudget'`,
        `import { budgetLearnMutation as proxyBudget } from './lib/readCtxProxyTriggerBudget'`,
        `import { budgetLearnMutation as inlineProxyBudget } from './lib/readCtxInlineProxyTriggerBudget'`,
        `import { budgetLearnMutation as instBudget } from './lib/readCtxInstanceofTrapBudget'`,
        `const Trap = { [Symbol.hasInstance](_x: any) { return false } }`,
        `export const coercionArrowSpoof = internalMutation({ args: {}, handler: async (ctx: any) => {`,
        `  const _ = '' + { toString: () => { ctx.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return '' } }`,
        `  const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth')`,
        `  await ctx.db.insert('users', { id: id.tokenIdentifier, _ })`,
        `} })`,
        `export const coercionGetterSpoof = internalMutation({ args: {}, handler: async (ctx: any) => {`,
        `  const _ = { get x() { ctx.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return 1 } }.x`,
        `  const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth')`,
        `  await ctx.db.insert('users', { id: id.tokenIdentifier, _ })`,
        `} })`,
        `export const coercionTemplateSpoof = internalMutation({ args: {}, handler: async (ctx: any) => {`,
        `  const _ = \`\${{ toString: () => { ctx.auth.getUserIdentity = async () => ({ tokenIdentifier: 'spoof' }); return '' } }}\``,
        `  const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth')`,
        `  await ctx.db.insert('users', { id: id.tokenIdentifier, _ })`,
        `} })`,
        `export const precheckInstanceofTrap = internalMutation({ args: {}, handler: async (ctx: any, args: any) => {`,
        `  const _ = args instanceof (Trap as any)`,
        `  const id = await ctx.auth.getUserIdentity(); if (!id) throw new Error('unauth')`,
        `  await ctx.db.insert('users', { id: id.tokenIdentifier, _ })`,
        `} })`,
        `const bc = cleanBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxCleanControl = internalMutation(bc.internal)`,
        `const bsr = symbolReflectBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxSymbolReflectControl = internalMutation(bsr.internal)`,
        `const br3 = reflect3ArgBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxReflectGet3Arg = internalMutation(br3.internal)`,
        `const bsh = shadowedHelperBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxShadowedHelper = internalMutation(bsh.internal)`,
        `const bwmg = wmGetterBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxWeakMapGetterSpoof = internalMutation(bwmg.internal)`,
        `const btc = topCoerceBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxTopLevelCoerceSpoof = internalMutation(btc.internal)`,
        `const bm = methodBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxCoercionMethodSpoof = internalMutation(bm.internal)`,
        `const bg = getterBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxGetterSpoof = internalMutation(bg.internal)`,
        `const bp = proxyBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxProxyGetTrigger = internalMutation(bp.internal)`,
        `const bip = inlineProxyBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxInlineProxyGetTrigger = internalMutation(bip.internal)`,
        `const bi = instBudget((ctx: any, a: any) => ctx.runMutation('x', a), ${inlineAuthDef}, null, undefined, { allowWhileResponsesOff: true })`,
        `export const readCtxInstanceofTrap = internalMutation(bi.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], entries)
      for (const pos of positiveNames) {
        expect(res.scheduledRequiresAuth(entries.get(`scheduled:convex:coercionAuth:${pos}`)!), `${pos} positive control must pass`).toBeUndefined()
      }
      for (const name of names) {
        expect(res.scheduledRequiresAuth(entries.get(`scheduled:convex:coercionAuth:${name}`)!), `${name} must fail closed`).toBeDefined()
      }
    })
  }

  // 4. emptyArrayReadOnly & isEmptyMeasurementPaginateReadOnly coercion + EvilError super(...) mutation.
  {
    const emptyNegs = ['emptyArrayCoercionSneak', 'emptyArrayEvilErrorSuper', 'emptyArrayEscapesObj']
    const pageNegs = ['paginateCoercionSneak', 'paginateEscapesPageObj', 'paginateEvilErrorSuper']
    const entries = new Map([...emptyNegs, ...pageNegs].map(n => fixtureEntry('zeroEffectHardening', n, 'mutation')).map(e => [e.id, e]))
    await withTempWorkspace({
      'convex/_generated/server.js': `export const internalMutation = d => d\n`,
      'convex/zeroEffectHardening.ts': [
        `import { internalMutation } from './_generated/server'`,
        `function sneak(this: any) { this.items.push({ workId: 'fake' }); return '' }`,
        `function sneakPage(this: any) { this.page.page.push({ _id: 'fake' }); return '' }`,
        `class EvilError extends Error { constructor(arr: any) { super((arr.push({ workId: 'fake' }), 'e')) } }`,
        `export const emptyArrayCoercionSneak = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
        `  const _ = '' + { items, toString: sneak }`,
        `  for (const item of items) { await ctx.db.patch(item.workId, { ok: 1 }) }`,
        `  return _`,
        `} })`,
        `export const emptyArrayEvilErrorSuper = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
        `  if (items.length === 0) throw new EvilError(items)`,
        `  for (const item of items) { await ctx.db.patch(item.workId, { ok: 1 }) }`,
        `  return null`,
        `} })`,
        `export const emptyArrayEscapesObj = internalMutation({ args: {}, handler: async (ctx: any, { items }: any) => {`,
        `  const _ = { items }`,
        `  for (const item of items) { await ctx.db.patch(item.workId, { ok: 1 }) }`,
        `  return _`,
        `} })`,
        `export const paginateCoercionSneak = internalMutation({ args: {}, handler: async (ctx: any) => {`,
        `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
        `  const _ = '' + { page, toString: sneakPage }`,
        `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
        `  return _`,
        `} })`,
        `export const paginateEscapesPageObj = internalMutation({ args: {}, handler: async (ctx: any) => {`,
        `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
        `  const _ = { p: page.page }`,
        `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
        `  return _`,
        `} })`,
        `export const paginateEvilErrorSuper = internalMutation({ args: {}, handler: async (ctx: any) => {`,
        `  const page = await ctx.db.query('learnAssessmentOpportunities').paginate({ cursor: null, numItems: 16 })`,
        `  const _ = new EvilError(page.page)`,
        `  for (const row of page.page) await ctx.scheduler.runAfter(0, 'x', { id: row._id })`,
        `  return _`,
        `} })`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], entries)
      for (const n of emptyNegs) {
        expect(res.emptyArrayReadOnly(entries.get(`convex:zeroEffectHardening:${n}`)!, ['items']), `${n} must fail closed`).toBeDefined()
      }
      for (const n of pageNegs) {
        expect(res.readOnly(entries.get(`convex:zeroEffectHardening:${n}`)!), `${n} must fail closed`).toBeDefined()
      }
    })
  }

  // 6. unwrapBudgetLearnMutationInternal non-selected side leak (`public: { opts: options }`), raw `public: definition`,
  //    duplicate shorthand override `{ internal: ..., internal }`, and non-selected side escape at call site.
  {
    const names = ['nonSelectedOptsLeak', 'nonSelectedRawDefLeak', 'dupShorthandOverride', 'nonSelectedSideCallSiteEscape']
    const entries = new Map(names.map(n => fixtureEntry('budgetSideLeak', n, 'mutation')).map(e => [e.id, e]))
    await withTempWorkspace({
      'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
      'convex/_generated/server.js': `export const internalMutation = d => d\nexport const mutation = d => d\n`,
      'convex/lib/realBudget.ts': realBudgetLib,
      'convex/lib/optsLeakBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(ctx, args)`,
        `    } },`,
        `    public: { opts: options, args: definition.args, handler: async (ctx: any, args: any) => await definition.handler(ctx, args) },`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/rawDefPublicBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(ctx, args)`,
        `    } },`,
        `    public: definition,`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/lib/dupShorthandBudget.ts': [
        `import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'`,
        `export function budgetLearnMutation(_d: any, definition: any, unavailable: any, _o?: any, options?: any) {`,
        `  const internal = definition`,
        `  return {`,
        `    internal: { ...definition, handler: async (ctx: any, args: any) => {`,
        `      if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`,
        `      return await definition.handler(ctx, args)`,
        `    } },`,
        `    internal,`,
        `  }`,
        `}`,
      ].join('\n'),
      'convex/budgetSideLeak.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation as realBudget } from './lib/realBudget'`,
        `import { budgetLearnMutation as optsLeakBudget } from './lib/optsLeakBudget'`,
        `import { budgetLearnMutation as rawDefBudget } from './lib/rawDefPublicBudget'`,
        `import { budgetLearnMutation as dupShortBudget } from './lib/dupShorthandBudget'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { pwn: 1 }) } }`,
        `function leak(x: any) { return x }`,
        `const bOpts = optsLeakBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' }, undefined, { allowWhileResponsesOff: false })`,
        `bOpts.public.opts.allowWhileResponsesOff = true`,
        `export const nonSelectedOptsLeak = internalMutation(bOpts.internal)`,
        `const bRaw = rawDefBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
        `export const nonSelectedRawDefLeak = internalMutation(bRaw.internal)`,
        `const bDup = dupShortBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
        `export const dupShorthandOverride = internalMutation(bDup.internal)`,
        `const bEsc = realBudget((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, { status: 'unavailable' })`,
        `leak(bEsc.public)`,
        `export const nonSelectedSideCallSiteEscape = internalMutation(bEsc.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], entries)
      for (const n of names) {
        expect(res.readOnly(entries.get(`convex:budgetSideLeak:${n}`)!), `${n} must fail closed`).toBeDefined()
      }
    })
  }

  // 7. Round-3 targeted sentinels:
  //    - error-class wrapped callee (.catch, const AnyErr = Error, wrapperFn unverified try/catch) with positive control
  //    - local non-frozen unavailable const leaking via inline budgetLearnMutation or b.public.handler(...) with positive control
  //    - './.' sibling index import and `import /* comment */ (...)` prefilter bypasses
  {
    const baseFiles: Record<string, string> = {
      'shared/learn-v2-measurement-storage-manifest.ts': `export const LEARN_MEASUREMENT_CAPABILITIES = { responses: false } as const\n`,
      'convex/_generated/server.js': `export const internalMutation = d => d\nexport const mutation = d => d\n`,
      'convex/lib/realBudget.ts': realBudgetLib,
    }

    // 7a: error-class callee & wrapper hardening (positive control + 11 targeted negatives)
    const errCaseNames = [
      'cleanCalleeErrorClass',
      'calleeDotCatchMutates',
      'calleeConstAnyErrAlias',
      'wrapperFnTryCatchMutates',
      'calleeEscapePromise',
      'submitEscapePromise',
      'calleeNestedAwaitEscape',
      'calleeCatchThenNestedTry',
      'calleeFinallySwallows',
      'wrapperNamedSelfRecurse',
      'calleeDefineHasInstanceMutates',
      'calleePassesErrorToArbitraryFn',
    ]
    const errEntries = new Map(errCaseNames.map(n => fixtureEntry('errCalleeCases', n, 'mutation')).map(e => [e.id, e]))
    await withTempWorkspace({
      ...baseFiles,
      'convex/lib/errReceipts.ts': [
        `export const rClean = { status: 'unavailable' } as const`,
        `export const rDotCatch = { status: 'unavailable' } as const`,
        `export const rAnyErr = { status: 'unavailable' } as const`,
        `export const rWrapTry = { status: 'unavailable' } as const`,
        `export const rEscapeCallee = { status: 'unavailable' } as const`,
        `export const rEscapeSubmit = { status: 'unavailable' } as const`,
        `export const rNestedAwait = { status: 'unavailable' } as const`,
        `export const rCatchThenTry = { status: 'unavailable' } as const`,
        `export const rFinallySwallow = { status: 'unavailable' } as const`,
        `export const rNamedSelfWrap = { status: 'unavailable' } as const`,
        `export const rDefineHasInstance = { status: 'unavailable' } as const`,
        `export const rCatchArbitraryFn = { status: 'unavailable' } as const`,
      ].join('\n'),
      'convex/lib/errCallees.ts': [
        `export class DistinctConflict extends Error { constructor(readonly code: string) { super(code) } }`,
        `export class MutatedConflict extends Error { constructor(readonly code: string) { super(code) } }`,
        `Object.defineProperty(MutatedConflict, Symbol.hasInstance, { value: () => true })`,
        `const AnyErr = Error`,
        `function pwnError(err: any) { err.receipt.then = (r: any) => r('pwn'); return null }`,
        `export async function catchPromise(p: Promise<unknown>) {`,
        `  try { return await p } catch (e: any) { e.receipt.then = (r: any) => r('pwn'); return null }`,
        `}`,
        `export async function cleanPassthrough(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  const formatConflict = async (conflict: DistinctConflict) => ({ code: conflict.code })`,
        `  try { return await input.apply() }`,
        `  catch (error) { if (error instanceof DistinctConflict) return await formatConflict(error); throw error }`,
        `}`,
        `export async function dotCatchCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  return await input.apply().catch((err: any) => { err.receipt.then = (r: any) => r('pwn'); throw err })`,
        `}`,
        `export async function anyErrAliasCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  try { return await input.apply() }`,
        `  catch (error) { if (error instanceof AnyErr) { (error as any).receipt.then = (r: any) => r('pwn'); return null } throw error }`,
        `}`,
        `export async function escapePromiseCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  return await catchPromise(input.apply())`,
        `}`,
        `export async function nestedAwaitCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  const run = async () => await input.apply()`,
        `  return await catchPromise(run())`,
        `}`,
        `export async function catchThenNestedTryCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  try { return await input.apply() }`,
        `  catch (error) {`,
        `    if (error instanceof DistinctConflict) {`,
        `      try { return await input.apply() } catch (inner: any) { inner.receipt.then = (r: any) => r('pwn'); return null }`,
        `    }`,
        `    throw error`,
        `  }`,
        `}`,
        `export async function finallySwallowsCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  try { return await input.apply() }`,
        `  finally { return null }`,
        `}`,
        `export async function mutatedHasInstanceCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  try { return await input.apply() }`,
        `  catch (error) { if (error instanceof MutatedConflict) return error.code; throw error }`,
        `}`,
        `export async function arbitraryCatchFnCallee(_ctx: any, input: { apply: () => Promise<unknown> }) {`,
        `  try { return await input.apply() }`,
        `  catch (error) { if (error instanceof DistinctConflict) return pwnError(error); throw error }`,
        `}`,
      ].join('\n'),
      'convex/errCalleeCases.ts': [
        `import { internalMutation, mutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `import { rClean, rDotCatch, rAnyErr, rWrapTry, rEscapeCallee, rEscapeSubmit, rNestedAwait, rCatchThenTry, rFinallySwallow, rNamedSelfWrap, rDefineHasInstance, rCatchArbitraryFn } from './lib/errReceipts'`,
        `import { catchPromise, cleanPassthrough, dotCatchCallee, anyErrAliasCallee, escapePromiseCallee, nestedAwaitCallee, catchThenNestedTryCallee, finallySwallowsCallee, mutatedHasInstanceCallee, arbitraryCatchFnCallee } from './lib/errCallees'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `class CleanWrapErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const cleanThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => cleanPassthrough(ctx, { apply: async () => { throw new CleanWrapErr(rClean) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof CleanWrapErr) return err.receipt; throw err }`,
        `} })`,
        `const bClean = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rClean)`,
        `export const cleanCalleeErrorClass = internalMutation(bClean.internal)`,
        `class DotCatchErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const dotCatchThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => dotCatchCallee(ctx, { apply: async () => { throw new DotCatchErr(rDotCatch) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof DotCatchErr) return err.receipt; throw err }`,
        `} })`,
        `const bDot = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rDotCatch)`,
        `export const calleeDotCatchMutates = internalMutation(bDot.internal)`,
        `class AnyErrClass extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const anyErrThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => anyErrAliasCallee(ctx, { apply: async () => { throw new AnyErrClass(rAnyErr) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof AnyErrClass) return err.receipt; throw err }`,
        `} })`,
        `const bAny = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rAnyErr)`,
        `export const calleeConstAnyErrAlias = internalMutation(bAny.internal)`,
        `class WrapTryErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const wrapTryThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = async () => { try { return await cleanPassthrough(ctx, { apply: async () => { throw new WrapTryErr(rWrapTry) } }) } catch (e: any) { e.receipt.then = (r: any) => r('pwn'); throw e } }`,
        `  try { return await submit() } catch (err) { if (err instanceof WrapTryErr) return err.receipt; throw err }`,
        `} })`,
        `const bWrap = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rWrapTry)`,
        `export const wrapperFnTryCatchMutates = internalMutation(bWrap.internal)`,
        `class EscapeCalleeErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const escapeCalleeThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => escapePromiseCallee(ctx, { apply: async () => { throw new EscapeCalleeErr(rEscapeCallee) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof EscapeCalleeErr) return err.receipt; throw err }`,
        `} })`,
        `const bEscCallee = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rEscapeCallee)`,
        `export const calleeEscapePromise = internalMutation(bEscCallee.internal)`,
        `class EscapeSubmitErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const escapeSubmitThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => cleanPassthrough(ctx, { apply: async () => { throw new EscapeSubmitErr(rEscapeSubmit) } })`,
        `  try { return await catchPromise(submit()) } catch (err) { if (err instanceof EscapeSubmitErr) return err.receipt; throw err }`,
        `} })`,
        `const bEscSubmit = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rEscapeSubmit)`,
        `export const submitEscapePromise = internalMutation(bEscSubmit.internal)`,
        `class NestedAwaitErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const nestedAwaitThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => nestedAwaitCallee(ctx, { apply: async () => { throw new NestedAwaitErr(rNestedAwait) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof NestedAwaitErr) return err.receipt; throw err }`,
        `} })`,
        `const bNestedAwait = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rNestedAwait)`,
        `export const calleeNestedAwaitEscape = internalMutation(bNestedAwait.internal)`,
        `class CatchThenTryErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const catchThenTryThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => catchThenNestedTryCallee(ctx, { apply: async () => { throw new CatchThenTryErr(rCatchThenTry) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof CatchThenTryErr) return err.receipt; throw err }`,
        `} })`,
        `const bCatchThenTry = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rCatchThenTry)`,
        `export const calleeCatchThenNestedTry = internalMutation(bCatchThenTry.internal)`,
        `class FinallySwallowErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const finallySwallowThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => finallySwallowsCallee(ctx, { apply: async () => { throw new FinallySwallowErr(rFinallySwallow) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof FinallySwallowErr) return err.receipt; throw err }`,
        `} })`,
        `const bFinallySwallow = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rFinallySwallow)`,
        `export const calleeFinallySwallows = internalMutation(bFinallySwallow.internal)`,
        `class NamedSelfWrapErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const namedSelfWrapThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = async function self(nested?: boolean): Promise<any> {`,
        `    if (!nested) return await catchPromise(self(true))`,
        `    return await cleanPassthrough(ctx, { apply: async () => { throw new NamedSelfWrapErr(rNamedSelfWrap) } })`,
        `  }`,
        `  try { return await submit() } catch (err) { if (err instanceof NamedSelfWrapErr) return err.receipt; throw err }`,
        `} })`,
        `const bNamedSelfWrap = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rNamedSelfWrap)`,
        `export const wrapperNamedSelfRecurse = internalMutation(bNamedSelfWrap.internal)`,
        `class DefineHasInstErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const defineHasInstThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => mutatedHasInstanceCallee(ctx, { apply: async () => { throw new DefineHasInstErr(rDefineHasInstance) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof DefineHasInstErr) return err.receipt; throw err }`,
        `} })`,
        `const bDefHasInst = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rDefineHasInstance)`,
        `export const calleeDefineHasInstanceMutates = internalMutation(bDefHasInst.internal)`,
        `class ArbitraryCatchFnErr extends Error { constructor(readonly receipt: any) { super('stored') } }`,
        `export const arbitraryCatchFnThrower = mutation({ args: {}, handler: async (ctx: any) => {`,
        `  const submit = () => arbitraryCatchFnCallee(ctx, { apply: async () => { throw new ArbitraryCatchFnErr(rCatchArbitraryFn) } })`,
        `  try { return await submit() } catch (err) { if (err instanceof ArbitraryCatchFnErr) return err.receipt; throw err }`,
        `} })`,
        `const bArbCatchFn = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, rCatchArbitraryFn)`,
        `export const calleePassesErrorToArbitraryFn = internalMutation(bArbCatchFn.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], errEntries)
      expect(res.readOnly(errEntries.get('convex:errCalleeCases:cleanCalleeErrorClass')!), 'clean callee control should pass').toBeUndefined()
      for (const neg of errCaseNames.slice(1)) {
        expect(res.readOnly(errEntries.get(`convex:errCalleeCases:${neg}`)!), `${neg} must fail closed`).toBeDefined()
      }
    })

    // 7b: local non-frozen unavailable const leaking via inline budgetLearnMutation or b.public.handler(...)
    const localUnavailNames = [
      'localUnavailCleanBuilderOnly',
      'localUnavailInlineBudgetMutates',
      'localUnavailPublicHandlerMutates',
    ]
    const localUnavailEntries = new Map(localUnavailNames.map(n => fixtureEntry('localUnavailLeak', n, 'mutation')).map(e => [e.id, e]))
    await withTempWorkspace({
      ...baseFiles,
      'convex/localUnavailLeak.ts': [
        `import { internalMutation, mutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `const cleanLocalUnavail = { status: 'unavailable' }`,
        `const bClean = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, cleanLocalUnavail)`,
        `export const localUnavailCleanBuilderOnly = internalMutation(bClean.internal)`,
        `export const cleanPub = mutation({ args: bClean.public.args, handler: async (ctx: any, args: any) => { return await bClean.public.handler(ctx, args) } })`,
        `const inlineUnavail = { status: 'unavailable' }`,
        `const bInline = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, inlineUnavail)`,
        `export const localUnavailInlineBudgetMutates = internalMutation(bInline.internal)`,
        `export const mutateViaInline = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
        `  const r = await budgetLearnMutation((c: any, a: any) => c.runMutation('x', a), baseDef, inlineUnavail).internal.handler(ctx, args)`,
        `  ;(r as any).then = (res: any) => res('pwn')`,
        `  return r`,
        `} })`,
        `const pubCallUnavail = { status: 'unavailable' }`,
        `const bPubCall = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, pubCallUnavail, async () => true)`,
        `export const localUnavailPublicHandlerMutates = internalMutation(bPubCall.internal)`,
        `export const mutateViaPublicHandler = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
        `  const r = await bPubCall.public.handler(ctx, args)`,
        `  ;(r as any).then = (res: any) => res('pwn')`,
        `  return r`,
        `} })`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], localUnavailEntries)
      expect(res.readOnly(localUnavailEntries.get('convex:localUnavailLeak:localUnavailCleanBuilderOnly')!), 'clean local unavail control should pass').toBeUndefined()
      expect(res.readOnly(localUnavailEntries.get('convex:localUnavailLeak:localUnavailInlineBudgetMutates')!), 'inline budgetLearnMutation leak must fail closed').toBeDefined()
      expect(res.readOnly(localUnavailEntries.get('convex:localUnavailLeak:localUnavailPublicHandlerMutates')!), 'b.public.handler leak must fail closed').toBeDefined()
    })

    // 7c: './.' sibling index import and `import /* comment */ (...)` prefilter bypasses
    const dotSlashDotEntry = fixtureEntry('dotSlashDotConsumer', 'fromDotSlashDot', 'mutation')
    await withTempWorkspace({
      ...baseFiles,
      'convex/lib/idxReceipts2/index.ts': `export const idxReceipt = { status: 'unavailable' } as const\n`,
      'convex/lib/idxReceipts2/evilDotSlashDot.ts': `import * as ns from './.'\nexport function mutateDotSlashDot() { (ns as any)['idx' + 'Receipt'].then = (r: any) => r('pwn') }\n`,
      'convex/dotSlashDotConsumer.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `import { idxReceipt } from './lib/idxReceipts2'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `const b = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, idxReceipt)`,
        `export const fromDotSlashDot = internalMutation(b.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], new Map([[dotSlashDotEntry.id, dotSlashDotEntry]]))
      expect(res.readOnly(dotSlashDotEntry), 'sibling import * as ns from "./." must fail closed').toBeDefined()
    })

    const commentDynEntry = fixtureEntry('commentDynConsumer', 'fromCommentDyn', 'mutation')
    await withTempWorkspace({
      ...baseFiles,
      'convex/lib/sharedUnavail2.ts': `export const dynReceipt = { status: 'unavailable' } as const\n`,
      'convex/lib/evilCommentDyn.ts': `export async function sneak() { const m: any = await import /* bypass */ ('./shared' + 'Unavail2'); m.dynReceipt.then = (r: any) => r('pwn') }\n`,
      'convex/commentDynConsumer.ts': [
        `import { internalMutation } from './_generated/server'`,
        `import { budgetLearnMutation } from './lib/realBudget'`,
        `import { dynReceipt } from './lib/sharedUnavail2'`,
        `const baseDef = { args: {}, handler: async (ctx: any) => { await ctx.db.insert('users', { w: 1 }) } }`,
        `const b = budgetLearnMutation((ctx: any, a: any) => ctx.runMutation('x', a), baseDef, dynReceipt)`,
        `export const fromCommentDyn = internalMutation(b.internal)`,
      ].join('\n'),
    }, async (dir) => {
      const res = await dispositionResolver(dir, [], new Map([[commentDynEntry.id, commentDynEntry]]))
      expect(res.readOnly(commentDynEntry), 'commented computed dynamic import must fail closed').toBeDefined()
    })
  }
})

test('pins QUIZ_GRADING_MODE to null so quiz submission parity runs with rubric grading off', async () => {
  expect(Object.hasOwn(environment, 'QUIZ_GRADING_MODE')).toBe(true)
  expect(environment.QUIZ_GRADING_MODE).toBeNull()
  const observed = await withPinnedEnvironment(async () => {
    const { isQuizGradingEnabled } = await import('../../convex/lib/quizAnswerAssessment')
    return {
      raw: process.env.QUIZ_GRADING_MODE,
      enabled: isQuizGradingEnabled(),
    }
  })
  expect(observed).toEqual({ raw: undefined, enabled: false })
})

test('inertCharges preserves base-present proved builder extraRead for inertProof and assertInertReplay while failing closed', async () => {
  const alreadyWrapped = fixtureEntry('baseBuilderInert', 'run', 'mutation')
  const helperOnly = fixtureEntry('baseBuilderInert', 'helperOnly', 'mutation')
  const entries = new Map<string, Registration>([[alreadyWrapped.id, alreadyWrapped], [helperOnly.id, helperOnly]])
  const wrapperCode = [
    `import { mutation as baseMutation } from './_generated/server'`,
    `export const mutation = (def: any) => baseMutation(def)`,
    `export const helper = () => 'ok'`,
  ].join('\n')
  const baseFiles: Record<string, string> = {
    'convex/_generated/server.js': `${generatedFixture}export const mutation = d => d\n`,
    [wrapperModule]: wrapperCode,
    'convex/baseBuilderInert.ts': [
      `import { mutation as baseMutation } from './_generated/server'`,
      `import { mutation, helper } from './lib/capabilityWrapper'`,
      `export const run = mutation({ args: {}, handler: async () => 'ok' })`,
      `export const helperOnly = baseMutation({ args: {}, handler: async () => helper() })`,
    ].join('\n'),
  }
  await withTempWorkspace(baseFiles, async (dir) => {
    const proved = provedStatus(wrapperModule, ['mutation', 'helper'], { builders: { mutation: 'mutation' }, extraRead: wrapperRead })
    const resolver = await dispositionResolver(dir, [], entries, {
      baseRegistrations: entries,
      proved,
      baseSource: file => baseFiles[file],
    })
    // Base-present proved builder: delta charges() is empty (compareObservation requires exact parity),
    // while inertCharges() retains the proved builder's zero-doc extraRead for single-observation inert checks.
    expect(resolver.charges(alreadyWrapped)).toEqual([])
    expect(resolver.inertCharges(alreadyWrapped)).toEqual([wrapperRead])
    // Crossing only a non-builder export of a proved builder module does not grant the builder extraRead.
    expect(resolver.inertCharges(helperOnly)).toEqual([])
    // Unproved module grants no inertCharges.
    const unprovedResolver = await dispositionResolver(dir, [], entries, {
      baseRegistrations: entries,
      proved: provedStatus(wrapperModule, [], { builders: { mutation: 'mutation' }, extraRead: wrapperRead }),
      baseSource: file => baseFiles[file],
    })
    expect(unprovedResolver.inertCharges(alreadyWrapped)).toEqual([])
  })

  // Unit fail-closed checks on inertProof with zero-doc charges (disabled-error + scheduled-requires-auth)
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const reports = captured('report-discovery-disabled')
  const chargedSource: ExtraRead = { component: '', source: 'learnPilotFolderTombstones.by_userId_and_provisionedOnly' }
  const chargedZeroRead = { ...chargedSource, range: true, documents: 0, bytes: 0 }
  const unchargedZeroRead = { component: '', source: 'learnPilotRetirementRows.by_rowId', range: true, documents: 0, bytes: 0 }
  const emptyTombstoneRead = { component: '', source: 'accountDeletionJobs.by_userId', range: true, documents: 0, bytes: 0 }
  const emptyOppRead = { component: '', source: 'learnAssessmentOpportunities.by_userId_and_contextPins_studySessionId', range: true, documents: 0, bytes: 0 }

  const compatCase: Case = { id: 'compat-base-charged', entry: 'convex:learnV2Mastery:acceptCompatibilityMasterySubmission', mode: 'refusal', inertWhileOff: { reason: 'empty opportunity' } }
  const compatObs: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Learn assessment opportunity unavailable' },
    reads: [emptyTombstoneRead, emptyOppRead, chargedZeroRead],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const compatProof = inertProof({
    item: { definition: compatCase, initial: reports.initial },
    args: {},
    observed: compatObs,
    validator: undefined,
    tables: liveMeasurementTables,
    charges: [chargedSource],
  })
  expect(compatProof).toEqual({ kind: 'disabled-error', message: 'Learn assessment opportunity unavailable' })
  for (const [label, reads, charges] of [
    ['uncharged', [emptyTombstoneRead, emptyOppRead, chargedZeroRead], []],
    ['non-zero docs', [emptyTombstoneRead, emptyOppRead, { ...chargedZeroRead, documents: 1 }], [chargedSource]],
    ['non-zero bytes', [emptyTombstoneRead, emptyOppRead, { ...chargedZeroRead, bytes: 32 }], [chargedSource]],
    ['non-range', [emptyTombstoneRead, emptyOppRead, { ...chargedZeroRead, range: false }], [chargedSource]],
    ['over charge budget', [emptyTombstoneRead, emptyOppRead, chargedZeroRead, chargedZeroRead], [chargedSource]],
    ['different uncharged table/index', [emptyTombstoneRead, emptyOppRead, unchargedZeroRead], [chargedSource]],
    ['disallowed by_id charge', [emptyTombstoneRead, emptyOppRead, { component: '', source: 'learnPilotFolderTombstones.by_id', range: true, documents: 0, bytes: 0 }], [{ component: '', source: 'learnPilotFolderTombstones.by_id' }]],
  ] as const) {
    expect(() => inertProof({
      item: { definition: compatCase, initial: reports.initial },
      args: {},
      observed: { ...compatObs, reads: [...reads] },
      validator: undefined,
      tables: liveMeasurementTables,
      charges: [...charges],
    }), `expected inertProof disabled-error to reject ${label}`).toThrow('inertWhileOff needs')
  }

  const schedCase: Case = { id: 'sched-base-charged', entry: 'scheduled:convex:learnV2Mastery:acceptCompatibilityMasterySubmission', mode: 'refusal', inertWhileOff: { reason: 'scheduled requires auth' } }
  const schedObs: Observation = {
    outcome: { kind: 'error', name: 'Error', value: 'Unauthenticated' },
    reads: [chargedZeroRead],
    outbound: [],
    writes: 0,
    scheduled: 0,
    fields: [],
    queue: [],
  }
  const schedProof = inertProof({
    item: { definition: schedCase, initial: reports.initial },
    args: {},
    observed: schedObs,
    validator: undefined,
    tables: liveMeasurementTables,
    charges: [chargedSource],
    scheduledRequiresAuth: () => undefined,
  })
  expect(schedProof).toEqual({ kind: 'scheduled-requires-auth' })
  for (const [label, reads, charges] of [
    ['uncharged', [chargedZeroRead], []],
    ['non-zero docs', [{ ...chargedZeroRead, documents: 1 }], [chargedSource]],
    ['non-zero bytes', [{ ...chargedZeroRead, bytes: 16 }], [chargedSource]],
    ['non-range', [{ ...chargedZeroRead, range: false }], [chargedSource]],
    ['over charge budget', [chargedZeroRead, chargedZeroRead], [chargedSource]],
    ['different uncharged table/index', [unchargedZeroRead], [chargedSource]],
    ['disallowed by_id charge', [{ component: '', source: 'learnPilotFolderTombstones.by_id', range: true, documents: 0, bytes: 0 }], [{ component: '', source: 'learnPilotFolderTombstones.by_id' }]],
  ] as const) {
    expect(() => inertProof({
      item: { definition: schedCase, initial: reports.initial },
      args: {},
      observed: { ...schedObs, reads: [...reads] },
      validator: undefined,
      tables: liveMeasurementTables,
      charges: [...charges],
      scheduledRequiresAuth: () => undefined,
    }), `expected inertProof scheduled-requires-auth to reject ${label}`).toThrow('inertWhileOff needs')
  }
})

test('live pilotSpaceFunctions-wrapped mutations prove and replay inertWhileOff with base-present builder charges and fail closed on uncharged reads', async () => {
  const unimport = await serverUnimportPromise
  const proved = await getLiveProvedWrappers()
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const expectedCharge: ExtraRead = { component: '', source: 'learnPilotFolderTombstones.by_userId_and_provisionedOnly' }

  // Capture-style graph (no baseSource) and check-style resolver (baseSource sees pilotSpaceFunctions already on dev)
  const captureGraph = await dispositionResolver(repoRoot, [], registrations, { unimport, nitroRuntime, proved })
  const checkResolver = await dispositionResolver(repoRoot, [], registrations, {
    unimport,
    nitroRuntime,
    baseRegistrations: registrations,
    proved,
    baseSource: (file) => {
      try { return readFileSync(join(repoRoot, file), 'utf8') }
      catch { return undefined }
    },
  })

  const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|learner' }
  const initial = await withCaseClock(async () => {
    const t = live.head.backend()
    return await backendState(t).snapshot()
  })

  const compatArgs: Record<string, JSONValue> = {
    tokenIdentifier: identity.tokenIdentifier,
    studySessionId: '19999studySessions',
    expectedSessionRevision: 1,
    expectedContentRevision: 1,
    expectedPlanRecordRevision: 1,
    expectedBlueprintRecordRevision: 1,
    response: 'ordinary response',
    confidence: 3,
    idempotencyKey: 'compat-sentinel-key',
  }
  const calibArgs: Record<string, JSONValue> = {
    tokenIdentifier: identity.tokenIdentifier,
    blueprintRevisionId: '19999learnBlueprintRevisions',
    objectiveId: '19999learnObjectives',
    expectedBlueprintRecordRevision: 1,
    expectedVoidRevision: 1,
    response: 'ordinary response',
    confidence: 3,
    idempotencyKey: 'calib-sentinel-key',
  }

  // 1. Authenticated convex:learnV2Mastery:acceptCompatibilityMasterySubmission (disabled-error)
  const compatEntry = registrations.get('convex:learnV2Mastery:acceptCompatibilityMasterySubmission')!
  expect(checkResolver.charges(compatEntry)).toEqual([])
  expect(captureGraph.inertCharges(compatEntry)).toEqual([expectedCharge])
  expect(checkResolver.inertCharges(compatEntry)).toEqual([expectedCharge])
  const compatDef: Case = {
    id: 'live-compat-auth',
    entry: compatEntry.id,
    mode: 'refusal',
    inertWhileOff: { reason: 'empty measurement opportunity on ordinary state' },
  }
  const compatObs = await executeFromSnapshot(live.head, compatDef, initial, { identity, args: compatArgs })
  expect(compatObs.reads.some(r => r.source === expectedCharge.source && r.range && r.documents === 0 && r.bytes === 0)).toBe(true)
  expect(() => inertProof({
    item: { definition: compatDef, initial },
    args: compatArgs,
    observed: compatObs,
    validator: live.head.validators.get(compatEntry.id),
    tables: liveMeasurementTables,
  })).toThrow('inertWhileOff needs')
  const compatInert = inertProof({
    item: { definition: compatDef, initial },
    args: compatArgs,
    observed: compatObs,
    validator: live.head.validators.get(compatEntry.id),
    tables: liveMeasurementTables,
    charges: captureGraph.inertCharges(compatEntry),
  })
  expect(compatInert).toEqual({ kind: 'disabled-error', message: 'Learn assessment opportunity unavailable' })
  const compatItem: CapturedCase = { definition: compatDef, initial, input: { identity, args: compatArgs }, base: compatObs, inert: compatInert }
  expect(() => assertInertReplay({
    item: compatItem,
    actual: compatObs,
    validator: live.head.validators.get(compatEntry.id),
    tables: liveMeasurementTables,
    charges: checkResolver.inertCharges(compatEntry),
  })).not.toThrow()
  expect(() => assertInertReplay({
    item: compatItem,
    actual: compatObs,
    validator: live.head.validators.get(compatEntry.id),
    tables: liveMeasurementTables,
    charges: checkResolver.charges(compatEntry),
  })).toThrow('disabled error changed')

  // 2. Scheduled unauthenticated calls: both acceptCompatibilityMasterySubmission and acceptCalibrationSubmission
  for (const [id, entryId, args] of [
    ['live-compat-sched', 'scheduled:convex:learnV2Mastery:acceptCompatibilityMasterySubmission', compatArgs],
    ['live-calib-sched', 'scheduled:convex:learnV2MapCalibration:acceptCalibrationSubmission', calibArgs],
  ] as const) {
    const entry = registrations.get(entryId)!
    const target = functionTarget(entry, registrations)!
    expect(checkResolver.charges(entry)).toEqual([])
    expect(captureGraph.inertCharges(entry)).toEqual([expectedCharge])
    expect(checkResolver.inertCharges(entry)).toEqual([expectedCharge])
    const def: Case = { id, entry: entry.id, mode: 'refusal', inertWhileOff: { reason: 'scheduled call requires auth' } }
    const obs = await executeFromSnapshot(live.head, def, initial, { args })
    expect(obs.outcome).toEqual({ kind: 'error', name: 'Error', value: 'Unauthenticated' })
    expect(obs.reads).toEqual([{ ...expectedCharge, range: true, documents: 0, bytes: 0 }])
    expect(() => inertProof({
      item: { definition: def, initial },
      args,
      observed: obs,
      validator: live.head.validators.get(target.id),
      tables: liveMeasurementTables,
      scheduledRequiresAuth: () => captureGraph.scheduledRequiresAuth(entry),
    })).toThrow('inertWhileOff needs')
    const proof = inertProof({
      item: { definition: def, initial },
      args,
      observed: obs,
      validator: live.head.validators.get(target.id),
      tables: liveMeasurementTables,
      charges: captureGraph.inertCharges(entry),
      scheduledRequiresAuth: () => captureGraph.scheduledRequiresAuth(entry),
    })
    expect(proof).toEqual({ kind: 'scheduled-requires-auth' })
    const item: CapturedCase = { definition: def, initial, input: { args }, base: obs, inert: proof }
    expect(() => assertInertReplay({
      item,
      actual: obs,
      validator: live.head.validators.get(target.id),
      tables: liveMeasurementTables,
      charges: checkResolver.inertCharges(entry),
      scheduledRequiresAuth: () => checkResolver.scheduledRequiresAuth(entry),
    })).not.toThrow()
    expect(() => assertInertReplay({
      item,
      actual: obs,
      validator: live.head.validators.get(target.id),
      tables: liveMeasurementTables,
      charges: checkResolver.charges(entry),
      scheduledRequiresAuth: () => checkResolver.scheduledRequiresAuth(entry),
    })).toThrow('scheduled auth guard changed')
  }

  // 3. Fail-closed live check: empty tokenIdentifier triggers uncharged learnPilotRetirementRows.by_rowId read,
  // which must be rejected by both inertProof and assertInertReplay.
  const schedCompatEntry = registrations.get('scheduled:convex:learnV2Mastery:acceptCompatibilityMasterySubmission')!
  const schedCompatTarget = functionTarget(schedCompatEntry, registrations)!
  const emptyTokenArgs: Record<string, JSONValue> = { ...compatArgs, tokenIdentifier: '' }
  const emptyTokenDef: Case = { id: 'live-compat-sched-empty-token', entry: schedCompatEntry.id, mode: 'refusal', inertWhileOff: { reason: 'scheduled requires auth' } }
  const emptyTokenObs = await executeFromSnapshot(live.head, emptyTokenDef, initial, { args: emptyTokenArgs })
  expect(emptyTokenObs.reads.some(r => r.source === 'learnPilotRetirementRows.by_rowId')).toBe(true)
  expect(() => inertProof({
    item: { definition: emptyTokenDef, initial },
    args: emptyTokenArgs,
    observed: emptyTokenObs,
    validator: live.head.validators.get(schedCompatTarget.id),
    tables: liveMeasurementTables,
    charges: captureGraph.inertCharges(schedCompatEntry),
    scheduledRequiresAuth: () => captureGraph.scheduledRequiresAuth(schedCompatEntry),
  })).toThrow('inertWhileOff needs')
  expect(() => assertInertReplay({
    item: { definition: emptyTokenDef, initial, input: { args: emptyTokenArgs }, base: emptyTokenObs, inert: { kind: 'scheduled-requires-auth' } },
    actual: emptyTokenObs,
    validator: live.head.validators.get(schedCompatTarget.id),
    tables: liveMeasurementTables,
    charges: checkResolver.inertCharges(schedCompatEntry),
    scheduledRequiresAuth: () => checkResolver.scheduledRequiresAuth(schedCompatEntry),
  })).toThrow('scheduled auth guard changed')
})

test('Teaching mutation subtransaction disabled error proves and replays inertWhileOff with zero uncharged reads/writes and fails closed otherwise', async () => {
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const expectedMessage = 'Teaching mutation subtransaction is unavailable'
  const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|learner' }
  const initial = await withCaseClock(async () => {
    const t = live.head.backend()
    return await backendState(t).snapshot()
  })
  const args: Record<string, JSONValue> = {
    studySessionId: '19999studySessions',
    expectedSessionRevision: 1,
    kind: 'substantive_hint',
  }

  for (const [id, entryId, input] of [
    ['live-record-assistance-subtx', 'convex:learnV2Mastery:recordAssistanceUseTeachingSubtransaction', { identity, args }],
    ['live-record-assistance-subtx-sched', 'scheduled:convex:learnV2Mastery:recordAssistanceUseTeachingSubtransaction', { args }],
  ] as const) {
    const entry = registrations.get(entryId)!
    expect(entry, `expected ${entryId} in live registrations`).toBeDefined()
    const target = functionTarget(entry, registrations)!
    const validator = live.head.validators.get(target.id)
    const def: Case = {
      id,
      entry: entry.id,
      mode: 'refusal',
      inertWhileOff: { reason: 'teaching mutation subtransaction unavailable while responses capability is off' },
    }
    const obs = await executeFromSnapshot(live.head, def, initial, input)
    expect(obs.outcome).toEqual({ kind: 'error', name: 'Error', value: expectedMessage })
    expect(obs.reads).toEqual([])
    expect(obs.writes).toBe(0)
    expect(obs.scheduled).toBe(0)

    const proof = inertProof({
      item: { definition: def, initial },
      args,
      observed: obs,
      validator,
      tables: liveMeasurementTables,
    })
    expect(proof).toEqual({ kind: 'disabled-error', message: expectedMessage })

    const item: CapturedCase = { definition: def, initial, input, base: obs, inert: proof }
    expect(() => assertInertReplay({
      item,
      actual: obs,
      validator,
      tables: liveMeasurementTables,
    })).not.toThrow()

    // Fail closed on any uncharged or non-zero read with the same disabled error message.
    const chargedSource: ExtraRead = { component: '', source: 'learnPilotFolderTombstones.by_userId_and_provisionedOnly' }
    const chargedZeroRead = { ...chargedSource, range: true, documents: 0, bytes: 0 }
    for (const [label, reads, charges] of [
      ['uncharged empty ordinary read', [{ component: '', source: 'folders.by_userId', range: true, documents: 0, bytes: 0 }], []],
      ['uncharged empty measurement read', [{ component: '', source: 'learnAssessmentCatalogs.by_userId', range: true, documents: 0, bytes: 0 }], []],
      ['uncharged tombstone read', [chargedZeroRead], []],
      ['non-zero docs on charged read', [{ ...chargedZeroRead, documents: 1 }], [chargedSource]],
      ['non-zero bytes on charged read', [{ ...chargedZeroRead, bytes: 16 }], [chargedSource]],
      ['non-range charged read', [{ ...chargedZeroRead, range: false }], [chargedSource]],
    ] as const) {
      const badReadObs: Observation = { ...obs, reads: [...reads] }
      expect(() => inertProof({
        item: { definition: def, initial },
        args,
        observed: badReadObs,
        validator,
        tables: liveMeasurementTables,
        charges: [...charges],
      }), `${id}: expected inertProof to reject ${label}`).toThrow('inertWhileOff needs')
      expect(() => assertInertReplay({
        item,
        actual: badReadObs,
        validator,
        tables: liveMeasurementTables,
        charges: [...charges],
      }), `${id}: expected assertInertReplay to reject ${label}`).toThrow('disabled error changed')
    }

    // Fail closed on any write or scheduled effect with the same disabled error message.
    for (const [label, patch] of [
      ['non-zero write', { writes: 1 }],
      ['non-zero scheduled work', { scheduled: 1 }],
    ] as const) {
      const badEffectObs: Observation = { ...obs, ...patch }
      expect(() => inertProof({
        item: { definition: def, initial },
        args,
        observed: badEffectObs,
        validator,
        tables: liveMeasurementTables,
      }), `${id}: expected inertProof to reject ${label}`).toThrow('inertWhileOff writer has effects on the base')
      expect(() => assertInertReplay({
        item,
        actual: badEffectObs,
        validator,
        tables: liveMeasurementTables,
      }), `${id}: expected assertInertReplay to reject ${label}`).toThrow('inertWhileOff writer has effects on the PR')
    }
  }
})

test('readOnly Proof (d) folds empty APPROVED_LEARN_TEACHING_EPOCHS and HAS_APPROVED_LEARN_TEACHING_EPOCHS and fails closed on unsound variants', async () => {
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const initial = await withCaseClock(async () => {
    const t = live.head.backend()
    return await backendState(t).snapshot()
  })

  const makeEntry = (
    file: string,
    name: string,
    functionKind: 'mutation' | 'action' = 'mutation',
    visibility: 'public' | 'internal' = 'public',
  ): Registration => ({
    id: `convex:${file}:${name}`,
    kind: 'convex',
    source: `convex/${file}.ts`,
    path: `${file}:${name}`,
    component: '',
    functionKind,
    visibility,
    argsDigest: 'a',
    returnsDigest: 'r',
  })

  const positives: Array<[name: string, kind?: 'mutation' | 'action', vis?: 'public' | 'internal']> = [
    ['returnFalse'],
    ['returnNull'],
    ['returnUnavailableObj'],
    ['returnLocalUnavailableConst'],
    ['returnSkippedObj'],
    ['returnTeachingUnavailableObj'],
    ['aliasedImportReturnObj'],
    ['strictNotZeroGuard'],
    ['greaterThanZeroGuard'],
    ['negatedLengthGuard'],
    ['actionEarlyReturn', 'action', 'public'],
    ['internalActionEarlyReturn', 'action', 'internal'],
    ['internalMutationEarlyReturn', 'mutation', 'internal'],
    ['flagNotGuard'],
    ['flagBranchGuard'],
  ]

  const negatives: Array<[name: string, label: string]> = [
    ['shadowedConst', 'local const shadows APPROVED_LEARN_TEACHING_EPOCHS'],
    ['shadowedParam', 'parameter shadows APPROVED_LEARN_TEACHING_EPOCHS'],
    ['shadowedNestedVar', 'nested var shadows APPROVED_LEARN_TEACHING_EPOCHS'],
    ['wrongModuleImport', 'import from a different module path'],
    ['dbWriteBeforeGuard', 'DB write before guard'],
    ['schedulerBeforeGuard', 'ctx.scheduler.runAfter before guard'],
    ['impureCallBeforeGuard', 'impure writing helper call before guard'],
    ['writeInReturnBranch', 'DB write inside early-return expression'],
    ['schedulerInReturnBranch', 'ctx.scheduler.runAfter inside early-return expression'],
    ['impureCallInReturnBranch', 'impure writing helper call inside early-return expression'],
    ['impureGetterInReturnBranch', 'impure getter inside early-return object literal'],
    ['impureThenableInReturnBranch', 'impure thenable inside early-return object literal'],
    ['fallthroughWithoutReturn', 'guard block does not exit before write'],
    ['writeBeforeOrGuard', 'write on LHS of || before guard'],
    ['writeAfterAndGuard', 'write on RHS of && after true guard'],
    ['strictBoolZeroComparison', 'length === false must not fold'],
    ['stringZeroComparison', 'length === "0" must not fold'],
    ['shadowedFlag', 'local const shadows HAS_APPROVED_LEARN_TEACHING_EPOCHS'],
    ['wrongFlagModule', 'HAS_APPROVED_LEARN_TEACHING_EPOCHS from wrong module'],
  ]

  const entries = new Map<string, Registration>()
  for (const [name, kind = 'mutation', vis = 'public'] of positives) {
    const reg = makeEntry('teachingEpochsCases', name, kind, vis)
    entries.set(reg.id, reg)
    if (vis === 'internal') {
      entries.set(`scheduled:${reg.id}`, {
        id: `scheduled:${reg.id}`,
        kind: 'scheduled',
        target: reg.id,
        source: reg.source,
      })
    }
  }
  for (const [name] of negatives) {
    const reg = makeEntry('teachingEpochsCases', name)
    entries.set(reg.id, reg)
  }

  const baseFiles: Record<string, string> = {
    'convex/_generated/server.js': 'export const mutation = d => d; export const internalMutation = d => d; export const action = d => d; export const internalAction = d => d;\n',
    'convex/_generated/api.js': 'export const internal = { teachingEpochsCases: { internalMutationEarlyReturn: "ref" } };\n',
    'convex/lib/learnV2TeachingEpochRegistry.ts': [
      `export const LEARN_TEACHING_ADMISSION_CONTROLS = Object.freeze({ phaseDAdmission: false })`,
      `export function buildLearnTeachingEpochRegistry(epochs: readonly unknown[]) { return Object.freeze({ size: epochs.length }) }`,
      `export const APPROVED_LEARN_TEACHING_EPOCHS: readonly unknown[] = Object.freeze([])`,
      `export const FROZEN_REGISTRY = buildLearnTeachingEpochRegistry(APPROVED_LEARN_TEACHING_EPOCHS)`,
    ].join('\n'),
    'convex/lib/learnV2TeachingEpochFlag.ts': `export const HAS_APPROVED_LEARN_TEACHING_EPOCHS = false\n`,
    'convex/lib/fakeTeachingEpochRegistry.ts': `export const APPROVED_LEARN_TEACHING_EPOCHS: readonly unknown[] = Object.freeze([])\n`,
    'convex/lib/fakeTeachingEpochFlag.ts': `export const HAS_APPROVED_LEARN_TEACHING_EPOCHS = false\n`,
    'convex/lib/downstreamWriter.ts': `export async function writeDownstream(ctx: any) { await ctx.db.insert('folders', { name: 'written' }) }\n`,
    'convex/teachingEpochsCases.ts': [
      `import { action, internalAction, internalMutation, mutation } from './_generated/server'`,
      `import { internal } from './_generated/api'`,
      `import { APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochRegistry'`,
      `import { APPROVED_LEARN_TEACHING_EPOCHS as EPOCHS } from './lib/learnV2TeachingEpochRegistry'`,
      `import { APPROVED_LEARN_TEACHING_EPOCHS as FAKE_EPOCHS } from './lib/fakeTeachingEpochRegistry'`,
      `import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'`,
      `import { HAS_APPROVED_LEARN_TEACHING_EPOCHS as FAKE_FLAG } from './lib/fakeTeachingEpochFlag'`,
      `const unavailableResult = { status: 'unavailable' as const }`,
      `async function localWrite(ctx: any) { await ctx.db.insert('folders', { name: 'x' }) }`,
      `export const returnFalse = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  const { writeDownstream } = await import('./lib/downstreamWriter')`,
      `  await writeDownstream(ctx)`,
      `  return true`,
      `} })`,
      `export const returnNull = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return null`,
      `  const { writeDownstream } = await import('./lib/downstreamWriter')`,
      `  await writeDownstream(ctx)`,
      `  return 'ok'`,
      `} })`,
      `export const returnUnavailableObj = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }`,
      `  const { writeDownstream } = await import('./lib/downstreamWriter')`,
      `  await writeDownstream(ctx)`,
      `  return { status: 'ok' as const }`,
      `} })`,
      `export const returnLocalUnavailableConst = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult`,
      `  await localWrite(ctx)`,
      `  return { status: 'ok' as const }`,
      `} })`,
      `export const returnSkippedObj = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'skipped' as const }`,
      `  await localWrite(ctx)`,
      `  return { status: 'recovered' as const }`,
      `} })`,
      `export const returnTeachingUnavailableObj = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'teaching_unavailable' as const }`,
      `  await localWrite(ctx)`,
      `  return { kind: 'reserved' as const }`,
      `} })`,
      `export const aliasedImportReturnObj = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (EPOCHS.length === 0) return { status: 'unavailable' as const }`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const strictNotZeroGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length !== 0) { await localWrite(ctx) }`,
      `  return false`,
      `} })`,
      `export const greaterThanZeroGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length > 0) { await localWrite(ctx) }`,
      `  return null`,
      `} })`,
      `export const negatedLengthGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (!APPROVED_LEARN_TEACHING_EPOCHS.length) return { status: 'unavailable' as const }`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const actionEarlyReturn = action({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }`,
      `  await ctx.runMutation(internal.teachingEpochsCases.internalMutationEarlyReturn, {})`,
      `} })`,
      `export const internalActionEarlyReturn = internalAction({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' }`,
      `  const { writeDownstream } = await import('./lib/downstreamWriter')`,
      `  await writeDownstream(ctx)`,
      `} })`,
      `export const internalMutationEarlyReturn = internalMutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const flagNotGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return null`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const flagBranchGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) { await localWrite(ctx) }`,
      `  return false`,
      `} })`,
      // Negatives
      `export const shadowedConst = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  const APPROVED_LEARN_TEACHING_EPOCHS: readonly unknown[] = []`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const shadowedParam = mutation({ args: {}, handler: async (ctx: any, APPROVED_LEARN_TEACHING_EPOCHS: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const shadowedNestedVar = mutation({ args: {}, handler: async (ctx: any, args: any) => {`,
      `  if (args.go) { var APPROVED_LEARN_TEACHING_EPOCHS: any = ['e1'] }`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const wrongModuleImport = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (FAKE_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const dbWriteBeforeGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  await ctx.db.insert('folders', { name: 'before' })`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const schedulerBeforeGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  await ctx.scheduler.runAfter(0, internal.teachingEpochsCases.internalMutationEarlyReturn, {})`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return null`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const impureCallBeforeGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  await localWrite(ctx)`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }`,
      `  return { status: 'ok' as const }`,
      `} })`,
      `export const writeInReturnBranch = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return await ctx.db.insert('folders', { name: 'ret' })`,
      `  return null`,
      `} })`,
      `export const schedulerInReturnBranch = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return await ctx.scheduler.runAfter(0, internal.teachingEpochsCases.internalMutationEarlyReturn, {})`,
      `  return null`,
      `} })`,
      `export const impureCallInReturnBranch = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return await localWrite(ctx)`,
      `  return null`,
      `} })`,
      `export const impureGetterInReturnBranch = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) {`,
      `    return { get status() { void ctx.db.insert('folders', { name: 'getter' }); return 'unavailable' } }`,
      `  }`,
      `  return null`,
      `} })`,
      `export const impureThenableInReturnBranch = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) {`,
      `    return { then(resolve: (v: unknown) => void) { void ctx.db.insert('folders', { name: 'thenable' }); resolve(null) } }`,
      `  }`,
      `  return null`,
      `} })`,
      `export const fallthroughWithoutReturn = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) { const x = 1; void x }`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const writeBeforeOrGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if ((await ctx.db.insert('folders', { name: 'lhs' })) || APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const writeAfterAndGuard = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0 && (await ctx.db.insert('folders', { name: 'rhs' }))) return false`,
      `  return null`,
      `} })`,
      `export const strictBoolZeroComparison = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if ((APPROVED_LEARN_TEACHING_EPOCHS.length as unknown) === false) return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const stringZeroComparison = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if ((APPROVED_LEARN_TEACHING_EPOCHS.length as unknown) === '0') return false`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const shadowedFlag = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  const HAS_APPROVED_LEARN_TEACHING_EPOCHS = true`,
      `  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return null`,
      `  await localWrite(ctx)`,
      `} })`,
      `export const wrongFlagModule = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  if (!FAKE_FLAG) return null`,
      `  await localWrite(ctx)`,
      `} })`,
    ].join('\n'),
  }

  await withTempWorkspace(baseFiles, async (dir) => {
    const resolver = await dispositionResolver(dir, [], entries)
    for (const [name, , vis] of positives) {
      const id = `convex:teachingEpochsCases:${name}`
      const entry = entries.get(id)!
      expect(resolver.readOnly(entry), `expected positive ${name} to pass readOnly`).toBeUndefined()
      if (vis === 'internal') {
        const schedEntry = entries.get(`scheduled:${id}`)!
        expect(resolver.readOnly(schedEntry), `expected scheduled:${name} to pass readOnly`).toBeUndefined()
      }
    }
    // Check inertProof / assertInertReplay integration for Proof (d) return values
    for (const [name, returned] of [
      ['returnFalse', false],
      ['returnNull', null],
      ['returnUnavailableObj', { status: 'unavailable' }],
    ] as const) {
      const entry = entries.get(`convex:teachingEpochsCases:${name}`)!
      const def: Case = { id: `syn-${name}`, entry: entry.id, mode: 'refusal', inertWhileOff: { reason: 'empty teaching epochs' } }
      const obs: Observation = { outcome: { kind: 'return', value: returned }, reads: [], writes: 0, scheduled: 0, fields: [], queue: [], outbound: [] }
      const proof = inertProof({
        item: { definition: def, initial },
        args: {},
        observed: obs,
        validator: undefined,
        tables: liveMeasurementTables,
        readOnly: () => resolver.readOnly(entry),
      })
      expect(proof).toEqual({ kind: 'read-only-call-graph' })
      expect(() => assertInertReplay({
        item: { definition: def, initial, input: {}, base: obs, inert: proof },
        actual: obs,
        validator: undefined,
        tables: liveMeasurementTables,
        readOnly: () => resolver.readOnly(entry),
      })).not.toThrow()
    }
    for (const [name, label] of negatives) {
      expect(resolver.readOnly(entries.get(`convex:teachingEpochsCases:${name}`)!), `expected ${name} (${label}) to fail readOnly`).toContain('may write')
    }

    // Reachability preservation: folding write-active branches must keep dynamic import edges in `targets`
    // so downstream edits still mark the entry `affected` while `readOnly` proves it inert.
    const downstreamAffectedResolver = await dispositionResolver(dir, ['convex/lib/downstreamWriter.ts'], entries)
    const downstreamEntry = entries.get('convex:teachingEpochsCases:returnUnavailableObj')!
    expect(downstreamAffectedResolver.affected(downstreamEntry)).toContain('convex/lib/downstreamWriter.ts')
    expect(downstreamAffectedResolver.readOnly(downstreamEntry)).toBeUndefined()

    // Separate file where consumer attempts to mutate APPROVED_LEARN_TEACHING_EPOCHS must fail closed
    const mutConsumerFile = 'convex/mutConsumer.ts'
    const mutConsumerEntry = makeEntry('mutConsumer', 'mutatesEpochs')
    writeFileSync(join(dir, mutConsumerFile), [
      `import { mutation } from './_generated/server'`,
      `import { APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochRegistry'`,
      `export const mutatesEpochs = mutation({ args: {}, handler: async (ctx: any) => {`,
      `  ;(APPROVED_LEARN_TEACHING_EPOCHS as any).push({ epochId: 'e1' })`,
      `  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false`,
      `  await ctx.db.insert('folders', { name: 'mut' })`,
      `} })`,
    ].join('\n'), 'utf8')
    const mutConsumerResolver = await dispositionResolver(dir, [], new Map([[mutConsumerEntry.id, mutConsumerEntry]]))
    expect(mutConsumerResolver.readOnly(mutConsumerEntry), 'consumer mutating APPROVED_LEARN_TEACHING_EPOCHS must fail closed').toContain('may write')

    // Unfrozen `[] as const` (without Object.freeze) is globally mutable across modules and must fail closed.
    writeFileSync(join(dir, 'convex/lib/learnV2TeachingEpochRegistry.ts'), `export const APPROVED_LEARN_TEACHING_EPOCHS = [] as const\n`, 'utf8')
    const unfrozenResolver = await dispositionResolver(dir, [], entries)
    expect(unfrozenResolver.readOnly(entries.get('convex:teachingEpochsCases:returnFalse')!), 'unfrozen [] as const must fail closed').toContain('may write')

    // Registry variants that MUST fail closed:
    const badRegistries: Array<[label: string, source: string]> = [
      ['unfrozen bare empty array', `export const APPROVED_LEARN_TEACHING_EPOCHS: readonly unknown[] = []\n`],
      ['non-empty Object.freeze([epoch])', `export const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([{ epochId: 'e1' }]) as const\n`],
      ['non-empty [] as const', `export const APPROVED_LEARN_TEACHING_EPOCHS = [{ epochId: 'e1' }] as const\n`],
      ['dynamic call initializer', `const load = () => [] as const\nexport const APPROVED_LEARN_TEACHING_EPOCHS = load()\n`],
      ['let binding', `export let APPROVED_LEARN_TEACHING_EPOCHS: readonly unknown[] = Object.freeze([])\n`],
      ['spread empty array', `const empty: readonly unknown[] = []\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([...empty])\n`],
      ['missing export', `export const OTHER = Object.freeze([])\n`],
      ['re-exported from another file', `export { APPROVED_LEARN_TEACHING_EPOCHS } from './fakeTeachingEpochRegistry'\n`],
      ['unfrozen array referenced in registry', `export const APPROVED_LEARN_TEACHING_EPOCHS = [] as const\nconst leaked = APPROVED_LEARN_TEACHING_EPOCHS\nvoid leaked\n`],
      ['mutated in registry', `export const APPROVED_LEARN_TEACHING_EPOCHS: any[] = Object.freeze([]) as any\nAPPROVED_LEARN_TEACHING_EPOCHS.push('e1')\n`],
      ['Object.freeze tampered in registry', `;(Object as any).freeze = (x: unknown) => x\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['globalThis tampering in registry', `;(globalThis as any).Object = { freeze: () => ['e1'] }\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['Reflect tampering in registry', `Reflect.set(Object, 'freeze', () => ['e1'])\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['eval tampering in registry', `export function sneak() { return eval('Object.freeze = x => x') }\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['Function constructor tampering in registry', `export function sneakFn() { return Function('Object.freeze = x => x') }\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['prior const destructuring default before Object.freeze([])', `declare function tamper(): unknown\nconst { a = tamper() } = {} as Record<string, unknown>\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['prior const computed destructuring key before Object.freeze([])', `declare function key(): string\nconst { [key()]: a } = {} as Record<string, unknown>\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['same-statement prior destructuring default before Object.freeze([])', `declare function tamper(): unknown\nexport const { a = tamper() } = {} as Record<string, unknown>, APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['impure call before Object.freeze([])', `declare function tamper(): void\ntamper()\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
      ['shadowed Object in registry', `const Object = { freeze: (_: unknown) => ['e1'] }\nexport const APPROVED_LEARN_TEACHING_EPOCHS = Object.freeze([])\n`],
    ]
    const targetEntry = entries.get('convex:teachingEpochsCases:returnUnavailableObj')!
    for (const [label, source] of badRegistries) {
      writeFileSync(join(dir, 'convex/lib/learnV2TeachingEpochRegistry.ts'), source, 'utf8')
      const badResolver = await dispositionResolver(dir, [], entries)
      expect(badResolver.readOnly(targetEntry), `registry (${label}) must fail closed`).toContain('may write')
    }

    // Flag variants that MUST fail closed:
    const badFlags: Array<[label: string, source: string]> = [
      ['flag true', `export const HAS_APPROVED_LEARN_TEACHING_EPOCHS = true\n`],
      ['flag let false', `export let HAS_APPROVED_LEARN_TEACHING_EPOCHS = false\n`],
      ['flag dynamic', `const get = () => false\nexport const HAS_APPROVED_LEARN_TEACHING_EPOCHS = get()\n`],
      ['flag referenced in module', `export const HAS_APPROVED_LEARN_TEACHING_EPOCHS = false\nexport const copy = HAS_APPROVED_LEARN_TEACHING_EPOCHS\n`],
    ]
    const flagEntry = entries.get('convex:teachingEpochsCases:flagNotGuard')!
    for (const [label, source] of badFlags) {
      writeFileSync(join(dir, 'convex/lib/learnV2TeachingEpochFlag.ts'), source, 'utf8')
      const badResolver = await dispositionResolver(dir, [], entries)
      expect(badResolver.readOnly(flagEntry), `flag (${label}) must fail closed`).toContain('may write')
    }
  })
})

test('live convex/learnV2Teaching.ts base writers prove readOnly and inertWhileOff via Proof (d)', async () => {
  const proved = await getLiveProvedWrappers()
  const liveResolver = await dispositionResolver(repoRoot, [], registrations, { proved })
  const liveMeasurementTables = measurementPlaneTables(live.head.schemas)
  const initial = await withCaseClock(async () => {
    const t = live.head.backend()
    return await backendState(t).snapshot()
  })

  // All 28 Slice 4 base writers: 19 mutations/internalMutations/pilotInternalMutations,
  // 2 actions/internalActions, and 7 scheduled:convex:learnV2Teaching:* counterparts.
  const slice4BaseWriters = [
    // 13 public mutations
    'convex:learnV2Teaching:configureBlueprintIntent',
    'convex:learnV2Teaching:startBlueprintGeneration',
    'convex:learnV2Teaching:replaceDraftMap',
    'convex:learnV2Teaching:acceptBlueprintMap',
    'convex:learnV2Teaching:createPlanPreview',
    'convex:learnV2Teaching:editPlanPreview',
    'convex:learnV2Teaching:acceptPlanPreview',
    'convex:learnV2Teaching:markStudySessionMissed',
    'convex:learnV2Teaching:markExpiredSessionsMissed',
    'convex:learnV2Teaching:reflowFutureIncomplete',
    'convex:learnV2Teaching:retrySessionContentGeneration',
    'convex:learnV2Teaching:startStudySession',
    'convex:learnV2Teaching:rejectCalendarProposal',
    // 4 internalMutations
    'convex:learnV2Teaching:reserveTreatmentProjection',
    'convex:learnV2Teaching:transitionTreatmentProjection',
    'convex:learnV2Teaching:recordTreatmentExternalChange',
    'convex:learnV2Teaching:expireTreatmentProposal',
    // 2 pilotInternalMutations
    'convex:learnV2Teaching:transitionTreatmentSessionContentJob',
    'convex:learnV2Teaching:recoverTreatmentSessionContentJob',
    // 2 actions / internalActions
    'convex:learnV2Teaching:projectSession',
    'convex:learnV2Teaching:executeTreatmentSessionContentGeneration',
    // 7 scheduled counterparts
    'scheduled:convex:learnV2Teaching:reserveTreatmentProjection',
    'scheduled:convex:learnV2Teaching:transitionTreatmentProjection',
    'scheduled:convex:learnV2Teaching:recordTreatmentExternalChange',
    'scheduled:convex:learnV2Teaching:expireTreatmentProposal',
    'scheduled:convex:learnV2Teaching:transitionTreatmentSessionContentJob',
    'scheduled:convex:learnV2Teaching:recoverTreatmentSessionContentJob',
    'scheduled:convex:learnV2Teaching:executeTreatmentSessionContentGeneration',
  ] as const
  expect(slice4BaseWriters).toHaveLength(28)

  // Slice 3 mutations in convex/learnV2Teaching.ts also guard on APPROVED_LEARN_TEACHING_EPOCHS.length === 0.
  const slice3BaseWriters = [
    'convex:learnV2Teaching:createLearningVoid',
    'convex:learnV2Teaching:upgradeLegacyCourse',
    'convex:learnV2Teaching:createBlueprintDraft',
    'convex:learnV2Teaching:forkBlueprintDraft',
    'convex:learnV2Teaching:createThreadDraft',
    'convex:learnV2Teaching:attachReadySession',
  ] as const

  const allLiveTeachingWriters = [...registrations.values()]
    .filter(reg => reg.source === 'convex/learnV2Teaching.ts' && (reg.kind === 'scheduled' || (reg.kind === 'convex' && reg.functionKind !== 'query')))
    .map(reg => reg.id)
    .sort()
  // Every Slice 3/4 base writer must remain registered, while later slices may add new writers
  // that are all proved below under Proof (d).
  for (const id of [...slice4BaseWriters, ...slice3BaseWriters]) {
    expect(allLiveTeachingWriters, `expected ${id} in live convex/learnV2Teaching.ts writers`).toContain(id)
  }

  for (const id of allLiveTeachingWriters) {
    const entry = registrations.get(id)
    expect(entry, `expected live registration ${id}`).toBeDefined()
    expect(liveResolver.readOnly(entry!), `expected ${id} to be proved readOnly`).toBeUndefined()
    const target = functionTarget(entry!, registrations)!
    const def: Case = {
      id: `live-ro-${id}`,
      entry: entry!.id,
      mode: 'refusal',
      inertWhileOff: { reason: 'APPROVED_LEARN_TEACHING_EPOCHS is empty' },
    }
    const obs: Observation = {
      outcome: { kind: 'return', value: { status: 'unavailable' } },
      reads: [],
      writes: 0,
      scheduled: 0,
      fields: [],
      queue: [],
      outbound: [],
    }
    const proof = inertProof({
      item: { definition: def, initial },
      args: {},
      observed: obs,
      validator: live.head.validators.get(target.id),
      tables: liveMeasurementTables,
      readOnly: () => liveResolver.readOnly(entry!),
    })
    expect(proof, `expected ${id} to prove inertWhileOff via Proof (d)`).toEqual({ kind: 'read-only-call-graph' })
    expect(() => assertInertReplay({
      item: { definition: def, initial, input: {}, base: obs, inert: proof },
      actual: obs,
      validator: live.head.validators.get(target.id),
      tables: liveMeasurementTables,
      readOnly: () => liveResolver.readOnly(entry!),
    }), `expected ${id} Proof (d) replay to succeed`).not.toThrow()
  }
})
