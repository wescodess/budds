import { isDeepStrictEqual } from 'node:util'
import { makeFunctionReference } from 'convex/server'
import { convexToJson, jsonToConvex, type JSONValue, type PropertyValidators, type Value } from 'convex/values'
import * as generated from '../../convex/_generated/server'
import { backendState, markHandler, observe, type Backend, type Snapshot } from './convex-test-adapter'
import { canonicalJson, compareObservation, effects } from './compare'
import { errorOutcome, installFetch, withCaseClock } from './execution'
import type { BuilderKind, CapturedProof, ExtraRead, Input, Outcome, ProofObservation, ProvedCaseSummary, ProvedModuleSummary } from './model'

type Handler = (ctx: never, args: never, target: never) => unknown
export type ProvedCase = {
  id: string
  export: string
  kind?: BuilderKind
  args?: PropertyValidators
  returns?: unknown
  handler?: Handler
  setup?: (t: Backend) => Promise<Input>
}
export type ProvedModule = {
  module: string
  builders?: Record<string, BuilderKind>
  routeWrappers?: readonly string[]
  extraRead?: ExtraRead
  cases?: ProvedCase[]
}
export type ProvedStatus = {
  module: string
  builders: Readonly<Record<string, BuilderKind>>
  routeWrappers?: readonly string[]
  extraRead?: ExtraRead
  proved: ReadonlySet<string>
  gaps: ReadonlyMap<string, string>
}
export type ProofEnvironment = {
  backend: (probe: Record<string, unknown>) => Backend
  load: (module: string) => Promise<Record<string, unknown> | undefined>
  fetchRegistry: Parameters<typeof installFetch>[0]
}

const kinds: readonly BuilderKind[] = ['query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction']
const reservedModules = /^(?:convex\/(?:_generated\/|schema\.ts$|http\.ts$|crons\.ts$|convex\.config\.ts$|auth\.config\.ts$)|server\/(?:plugins\/|modules\/|auth\.config\.ts$))/u
const modulePath = /^(?:convex|shared|server)\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]s)$/u
const caseId = /^[a-z0-9][a-z0-9-]*$/u
const probeId = 'parity-probe'
const probeReference = 'parityProbe:probe'

function family(kind: BuilderKind) {
  return kind.replace(/^internal/u, '').toLowerCase() as 'query' | 'mutation' | 'action'
}

export function registeredKind(value: unknown): BuilderKind | undefined {
  if (typeof value !== 'function' && (typeof value !== 'object' || !value)) return
  const flag = (key: string) => Reflect.get(value, key) === true
  const found = (['query', 'mutation', 'action'] as const).filter(kind => flag(`is${kind[0]!.toUpperCase()}${kind.slice(1)}`))
  if (found.length !== 1 || flag('isPublic') === flag('isInternal')) return
  return flag('isInternal') ? `internal${found[0]![0]!.toUpperCase()}${found[0]!.slice(1)}` as BuilderKind : found[0]
}

export function summarizeProvedModules(modules: readonly ProvedModule[]): ProvedModuleSummary[] {
  const seen = new Set<string>()
  return modules.map((definition) => {
    const { module, builders, routeWrappers, extraRead, cases = [] } = definition
    if (!modulePath.test(module) || reservedModules.test(module) || seen.has(module)) throw new Error(`Invalid or duplicate proved module ${module}`)
    seen.add(module)
    for (const [name, kind] of Object.entries(builders ?? {})) {
      if (!name || !kinds.includes(kind)) throw new Error(`Invalid builder ${name} in proved module ${module}`)
    }
    const wrapperSet = new Set<string>()
    for (const name of routeWrappers ?? []) {
      if (!module.startsWith('server/') || !name || wrapperSet.has(name) || builders?.[name]) {
        throw new Error(`Invalid route wrapper ${name || '(empty)'} in proved module ${module}`)
      }
      wrapperSet.add(name)
    }
    if (extraRead && (!extraRead.source || /\.(?:by_id|by_creation_time|read_for_write)$/u.test(extraRead.source) || typeof extraRead.component !== 'string')) {
      throw new Error(`Invalid extraRead for proved module ${module}`)
    }
    const ids = new Set<string>()
    const summary = cases.map((item) => {
      if (!caseId.test(item.id) || ids.has(item.id) || !item.export) throw new Error(`Invalid or duplicate proved case ${module}#${item.id}`)
      ids.add(item.id)
      const builder = builders?.[item.export]
      const routeWrapper = wrapperSet.has(item.export)
      if (routeWrapper) {
        if (!item.handler || item.kind || item.args || item.returns) {
          throw new Error(`Proved route wrapper case ${module}#${item.id} needs only a handler`)
        }
      } else if (builder ? (item.kind && item.kind !== builder) || !item.handler : item.handler ? !item.kind || !kinds.includes(item.kind) : item.kind || item.args || item.returns) {
        throw new Error(`Proved case ${module}#${item.id} needs a handler with one builder kind, or no handler for a value export`)
      }
      const kind = builder ?? item.kind
      return { id: item.id, export: item.export, ...(kind ? { kind } : {}) } satisfies ProvedCaseSummary
    })
    return {
      module,
      ...(builders ? { builders: { ...builders } } : {}),
      ...(wrapperSet.size ? { routeWrappers: [...wrapperSet] } : {}),
      ...(extraRead ? { extraRead: { ...extraRead } } : {}),
      cases: summary,
    }
  })
}

function plain(value: unknown, at: string): JSONValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Proved value ${at} is not finite`)
    return value
  }
  if (Array.isArray(value)) return value.map((item, index) => plain(item, `${at}[${index}]`))
  if (value && typeof value === 'object' && Reflect.get(value, 'isConvexValidator') === true) {
    return { validator: plain(Reflect.get(value, 'json'), `${at}.json`) }
  }
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item, `${at}.${key}`)]))
  }
  throw new Error(`Proved value ${at} is not plain data; prove it through a handler`)
}

async function resolveTarget(environment: ProofEnvironment, summary: ProvedModuleSummary, item: ProvedCaseSummary, side: 'base' | 'head') {
  if (summary.builders?.[item.export] && side === 'base') return Reflect.get(generated, item.kind!) as unknown
  if (summary.routeWrappers?.includes(item.export) && side === 'base') return ((fn: unknown) => fn) as unknown
  const namespace = await environment.load(summary.module)
  if (!namespace) throw new Error(`Proved module ${summary.module} is absent on the ${side}`)
  if (!Object.hasOwn(namespace, item.export)) throw new Error(`Proved module ${summary.module} has no export ${item.export} on the ${side}`)
  return namespace[item.export]
}

async function invoke(t: Backend, kind: BuilderKind, input: Input) {
  const owner = input.identity ? t.withIdentity(input.identity) : t
  const args = jsonToConvex(input.args ?? {}) as Record<string, Value>
  switch (family(kind)) {
    case 'query': return await owner.query(makeFunctionReference<'query'>(probeReference), args)
    case 'mutation': return await owner.mutation(makeFunctionReference<'mutation'>(probeReference), args)
    case 'action': return await owner.action(makeFunctionReference<'action'>(probeReference), args)
  }
}

export async function executeProvedCase(options: {
  environment: ProofEnvironment
  summary: ProvedModuleSummary
  item: ProvedCaseSummary
  definition: ProvedCase
  side: 'base' | 'head'
  initial: Snapshot
  input: Input
}): Promise<ProofObservation> {
  const { environment, summary, item, definition, side, initial, input } = options
  const label = `${summary.module}#${item.id}`
  const target = await resolveTarget(environment, summary, item, side)
  if (!definition.handler) {
    if (typeof target === 'function') throw new Error(`${label} proves a function export without a handler`)
    const outcome: Outcome = { kind: 'return', value: plain(target, label) }
    return { outcome, reads: [], outbound: [], writes: 0, scheduled: 0, fields: [], queue: [], entered: false, called: false }
  }
  const routeWrapper = Boolean(summary.routeWrappers?.includes(item.export))
  if (routeWrapper) {
    if (typeof target !== 'function') throw new Error(`${label} route wrapper export is not a function`)
    const handler = definition.handler as (event: unknown, input: Input) => unknown
    return await withCaseClock(async () => {
      const globalObj = globalThis as Record<string, unknown>
      const hadDefine = Object.hasOwn(globalObj, 'defineEventHandler')
      const previousDefine = globalObj.defineEventHandler
      if (!hadDefine) globalObj.defineEventHandler = (fn: unknown) => fn
      try {
        let called = false
        const wrapped = Reflect.apply(target as (fn: (event: unknown) => unknown) => unknown, undefined, [
          (event: unknown) => {
            called = true
            return handler(event, input)
          },
        ])
        if (typeof wrapped !== 'function') throw new Error(`${label} route wrapper did not return a handler function on the ${side}`)
        const t = environment.backend({})
        const state = backendState(t)
        state.restore(initial)
        const before = await state.snapshot()
        installFetch(environment.fetchRegistry, t, input)
        const headers = new Headers(input.request?.headers)
        const event = {
          context: { ...(input.identity ? { convexToken: 'parity-fixture-token' } : {}) },
          headers,
          node: {
            req: {
              method: input.request?.method ?? 'GET',
              url: input.request?.path ?? '/',
              headers: Object.fromEntries(headers.entries()),
            },
          },
        }
        const { result: outcome, trace } = await observe(async (): Promise<Outcome> => {
          try {
            const value = await Reflect.apply(wrapped as (ev: unknown) => unknown, undefined, [event])
            return { kind: 'return', value: plain(value ?? null, label) }
          } catch (error) {
            return errorOutcome(error)
          }
        })
        const after = await state.snapshot()
        const reads = trace.reads.sort((a, b) => {
          const left = canonicalJson(a), right = canonicalJson(b)
          return left < right ? -1 : left > right ? 1 : 0
        })
        return { outcome, reads, outbound: trace.outbound, writes: trace.writes, scheduled: trace.scheduled, ...effects(before, after),
          entered: true, called }
      } finally {
        if (!hadDefine) delete globalObj.defineEventHandler
        else globalObj.defineEventHandler = previousDefine
      }
    })
  }
  const builder = !!summary.builders?.[item.export]
  if (builder && typeof target !== 'function') throw new Error(`${label} builder export is not a function`)
  const handler = definition.handler as (ctx: unknown, args: unknown, target?: unknown) => unknown
  return await withCaseClock(async () => {
    let called = false
    const recorder = typeof target === 'function' && !builder
      ? (...args: unknown[]) => {
          called = true
          return Reflect.apply(target, undefined, args)
        }
      : target
    const register = (builder ? target : Reflect.get(generated, item.kind!)) as (definition: object) => unknown
    const registered = register({
      args: definition.args ?? {},
      ...(definition.returns ? { returns: definition.returns } : {}),
      handler: builder
        ? (ctx: unknown, args: unknown) => {
            called = true
            return handler(ctx, args)
          }
        : (ctx: unknown, args: unknown) => handler(ctx, args, recorder),
    })
    if (registeredKind(registered) !== item.kind) throw new Error(`${label} did not register a ${item.kind} on the ${side}`)
    const exported = (key: string) => JSON.parse(Reflect.apply(Reflect.get(registered as object, key) as () => string, registered, [])) as JSONValue
    const validators = { args: exported('exportArgs'), returns: exported('exportReturns') }
    const t = environment.backend({ probe: markHandler(registered as object, probeId) })
    const state = backendState(t)
    state.restore(initial)
    const before = await state.snapshot()
    installFetch(environment.fetchRegistry, t, input)
    const { result: outcome, trace } = await observe(async (): Promise<Outcome> => {
      try {
        return { kind: 'return', value: convexToJson(await invoke(t, item.kind!, input) as Value) }
      } catch (error) {
        return errorOutcome(error)
      }
    })
    const after = await state.snapshot()
    const reads = trace.reads.sort((a, b) => {
      const left = canonicalJson(a), right = canonicalJson(b)
      return left < right ? -1 : left > right ? 1 : 0
    })
    return { outcome, reads, outbound: trace.outbound, writes: trace.writes, scheduled: trace.scheduled, ...effects(before, after),
      entered: trace.entered.has(probeId), called, validators }
  })
}

export function compareProof(summary: ProvedModuleSummary, item: ProvedCaseSummary, head: ProofObservation, base: ProofObservation) {
  const label = `${summary.module}#${item.id}`
  if (head.entered !== base.entered || head.called !== base.called) throw new Error(`${label} handler entry differs from the base`)
  if (!isDeepStrictEqual(head.validators, base.validators)) throw new Error(`${label} argument or return validation differs from the base`)
  compareObservation({ id: label, entry: summary.module, mode: 'success' }, head, base, summary.extraRead ? [summary.extraRead] : [])
}

const indexed = (observation: ProofObservation) => observation.outcome.kind === 'return'
  && observation.reads.some(read => read.range && !/\.(?:by_id|by_creation_time|read_for_write)$/u.test(read.source))

const behaviours: Record<'query' | 'mutation' | 'action', [string, (observation: ProofObservation) => boolean][]> = {
  query: [['an indexed read', indexed]],
  mutation: [['an indexed read', indexed], ['a persisted field write', item => item.fields.length > 0], ['a scheduled job', item => item.queue.length > 0]],
  action: [['a returned result', item => item.entered && item.outcome.kind === 'return'], ['a scheduled job', item => item.queue.length > 0]],
}

function missingBehaviours(kind: BuilderKind, observations: ProofObservation[]) {
  const required: [string, (observation: ProofObservation) => boolean][] = [
    ...behaviours[family(kind)],
    ['a handler error', item => item.entered && item.outcome.kind === 'error'],
    ['an argument validation rejection', item => !item.entered && item.outcome.kind === 'error'],
  ]
  return required.filter(([, test]) => !observations.some(test)).map(([label]) => label)
}

export function provedStatuses(summaries: readonly ProvedModuleSummary[], evidence: readonly CapturedProof[]) {
  const statuses = new Map<string, ProvedStatus>()
  for (const summary of summaries) {
    const proved = new Set<string>()
    const gaps = new Map<string, string>()
    const byExport = new Map<string, ProofObservation[]>()
    for (const item of evidence.filter(proof => proof.module === summary.module)) {
      byExport.set(item.case.export, [...byExport.get(item.case.export) ?? [], item.base])
    }
    for (const [name, observations] of byExport) {
      const kind = summary.builders?.[name]
      const routeWrapper = Boolean(summary.routeWrappers?.includes(name))
      const values = observations.every(item => !item.validators)
      const missing = kind
        ? missingBehaviours(kind, observations)
        : routeWrapper
          ? ([
              ['a returned result', (item: ProofObservation) => item.entered && item.called && item.outcome.kind === 'return'],
              ['a handler error', (item: ProofObservation) => item.entered && item.called && item.outcome.kind === 'error'],
            ] as const).filter(([, test]) => !observations.some(test)).map(([label]) => label)
          : values || (observations.some(item => item.called) && !observations.some(item => item.validators && item.entered !== item.called))
            ? []
            : ['a call to the export in every entered case']
      if (missing.length) gaps.set(name, `suite lacks ${missing.join(', ')}`)
      else proved.add(name)
    }
    if (!summary.cases.length) gaps.set('*', 'no equivalence suite')
    statuses.set(summary.module, {
      module: summary.module,
      builders: summary.builders ?? {},
      ...(summary.routeWrappers?.length ? { routeWrappers: [...summary.routeWrappers] } : {}),
      extraRead: summary.extraRead,
      proved,
      gaps,
    })
  }
  return statuses
}

export function assertProvedInventory(summaries: readonly ProvedModuleSummary[], recorded: readonly ProvedModuleSummary[] | undefined,
  evidence: readonly CapturedProof[] | undefined) {
  if (!isDeepStrictEqual(summaries, recorded ?? [])) throw new Error('Proved module definitions differ from the pinned evidence')
  const expected = summaries.flatMap(summary => summary.cases.map(item => `${summary.module}#${item.id}`))
  const captured = (evidence ?? []).map(item => `${item.module}#${item.case.id}`)
  if (!isDeepStrictEqual(expected, captured)) throw new Error('Deleted or unexecuted proved module case')
}

export async function verifyBaseProvedBuilders(options: {
  environment: ProofEnvironment
  summaries: readonly ProvedModuleSummary[]
  proofs: readonly CapturedProof[]
  caseOf: (module: string, id: string) => ProvedCase
}): Promise<Map<string, ProvedStatus>> {
  const { environment, summaries, proofs, caseOf } = options
  const verifiedSummaries: ProvedModuleSummary[] = []
  const verifiedProofs: CapturedProof[] = []
  for (const summary of summaries) {
    if (!summary.builders || !Object.keys(summary.builders).length) continue
    const loaded = await environment.load(summary.module)
    if (!loaded) continue
    const moduleProofs: CapturedProof[] = []
    for (const captured of proofs) {
      if (captured.module !== summary.module || !summary.builders[captured.case.export]) continue
      if (!Object.hasOwn(loaded, captured.case.export)) continue
      const actual = await executeProvedCase({
        environment,
        summary,
        item: captured.case,
        definition: caseOf(summary.module, captured.case.id),
        side: 'head',
        initial: captured.initial,
        input: captured.input,
      })
      compareProof(summary, captured.case, actual, captured.base)
      moduleProofs.push(captured)
    }
    if (moduleProofs.length) {
      verifiedSummaries.push(summary)
      verifiedProofs.push(...moduleProofs)
    }
  }
  return provedStatuses(verifiedSummaries, verifiedProofs)
}

export type ProvedCallSite = { entry: string, caller: string, module: string, symbol: string, proved: boolean }

export function formatProvedModuleReport(
  status: ProvedStatus,
  calls: readonly ProvedCallSite[],
  chargedEntries?: ReadonlySet<string>,
): string[] {
  const byEntry = new Map<string, Map<string, boolean>>()
  for (const call of calls) {
    if (call.module !== status.module) continue
    let symbols = byEntry.get(call.entry)
    if (!symbols) {
      symbols = new Map()
      byEntry.set(call.entry, symbols)
    }
    const existing = symbols.get(call.symbol)
    if (existing === undefined || (!call.proved && existing)) symbols.set(call.symbol, call.proved)
  }
  const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
  const entries = [...byEntry.keys()].sort(cmp)
  const allExports = new Set<string>()
  const uncovered = new Set<string>()
  let charged = 0
  const lines: string[] = []
  for (const entry of entries) {
    const symbols = byEntry.get(entry)!
    const names = [...symbols.keys()].sort(cmp)
    let anyProved = false
    const parts = names.map((symbol) => {
      allExports.add(symbol)
      const isProved = symbols.get(symbol)!
      if (isProved) anyProved = true
      else uncovered.add(symbol)
      return `${symbol} [${isProved ? 'proved' : 'uncovered'}]`
    })
    if (status.extraRead && (chargedEntries ? chargedEntries.has(entry) : anyProved)) charged += 1
    lines.push(`  ${entry} -> ${parts.join(', ')}`)
  }
  const exportsUsed = [...allExports].sort(cmp)
  const uncoveredList = [...uncovered].sort(cmp)
  const header = `Proved ${status.module}: ${entries.length} call sites use ${exportsUsed.join(', ') || 'nothing'}`
    + `${uncoveredList.length ? `; uncovered ${uncoveredList.join(', ')}` : ''}`
    + `${status.extraRead ? `; ${status.extraRead.source} charged to ${charged} entries` : ''}`
  return [header, ...lines]
}
