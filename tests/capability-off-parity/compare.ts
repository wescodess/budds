import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { JSONValue } from 'convex/values'
import type { ReadTrace, Snapshot } from './convex-test-adapter'
import { isBoundedEmptyMeasurementRead } from './inert.ts'
import type { Artifact, CapturedCase, Case, CompactRangeAllowance, ExtraRead, FieldChange, Golden, IndexSubstitutionAllowance, Observation, Registration } from './model'

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => [key, ordered(item)]))
  return value
}

export function canonicalJson(value: unknown) {
  return JSON.stringify(ordered(value), null, 2) + '\n'
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

function diff(before: JSONValue | undefined, after: JSONValue | undefined, at: string[]): FieldChange[] {
  if (isDeepStrictEqual(before, after)) return []
  if (object(before) && object(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    return keys.flatMap(key => diff(before[key], after[key], [...at, key]))
  }
  return [{ at, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) }]
}

function object(value: JSONValue | undefined): value is Record<string, JSONValue> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function effects(before: Snapshot, after: Snapshot) {
  const fields: FieldChange[] = [], queue: FieldChange[] = []
  for (const path of [...new Set([...Object.keys(before.components), ...Object.keys(after.components)])].sort()) {
    const previous = before.components[path]
    const current = after.components[path]
    const old = previous?.tables ?? {}
    const saved = current?.tables ?? {}
    for (const table of [...new Set([...Object.keys(old), ...Object.keys(saved)])].sort()) {
      const changes = table === '_scheduled_functions' ? queue : fields
      changes.push(...diff(old[table] ?? {}, saved[table] ?? {}, [path, table]))
    }
    fields.push(...diff(previous?.storage ?? {}, current?.storage ?? {}, [path, '_storage_blobs']))
  }
  queue.push(...diff(before.scheduledTargets, after.scheduledTargets, ['destination']))
  return { fields, queue }
}

function assertExact(label: string, actual: unknown, expected: unknown) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`${label} differs from the pinned evidence`)
}

const MAX_COMPACT_RANGE_ENTRIES = 16

function normalizeCompactRanges(compactRange: Case['compactRange']): Array<Required<CompactRangeAllowance>> {
  if (!compactRange) return []
  const list = Array.isArray(compactRange) ? compactRange : [compactRange]
  if (list.length > MAX_COMPACT_RANGE_ENTRIES) {
    throw new Error(`compactRange exceeds maximum of ${MAX_COMPACT_RANGE_ENTRIES} entries`)
  }
  const seen = new Set<string>()
  return list.map((item) => {
    const maxExtra = item.maxExtra ?? 1
    if (!item.source || /\.(?:by_id|by_creation_time|read_for_write)$/u.test(item.source)
      || !Number.isSafeInteger(maxExtra) || maxExtra < 1 || maxExtra > 16) {
      throw new Error(`Invalid compactRange allowance for ${item.source || '(empty)'}`)
    }
    const key = `${item.component}\u0000${item.source}`
    if (seen.has(key)) throw new Error(`Duplicate compactRange allowance for ${item.component || 'root'}:${item.source}`)
    seen.add(key)
    return { component: item.component, source: item.source, maxExtra }
  })
}

function withCharges(allowances: Array<Required<CompactRangeAllowance>>, charges: readonly ExtraRead[]) {
  const merged = allowances.map(item => ({ ...item }))
  for (const charge of charges) {
    const [checked] = normalizeCompactRanges({ ...charge, maxExtra: 1 })
    const existing = merged.find(item => item.component === checked!.component && item.source === checked!.source)
    if (existing) existing.maxExtra = Math.min(MAX_COMPACT_RANGE_ENTRIES, existing.maxExtra + 1)
    else merged.push(checked!)
  }
  return merged
}

function validateReadSavings(definition: Case) {
  if (!definition.allowReadSavings) return
  if (typeof definition.allowReadSavings.reason !== 'string' || !definition.allowReadSavings.reason.trim()) {
    throw new Error(`${definition.id} allowReadSavings requires a non-empty reason`)
  }
}

function validateEmptyMeasurementReads(definition: Case) {
  if (!definition.allowEmptyMeasurementReads) return
  if (typeof definition.allowEmptyMeasurementReads.reason !== 'string' || !definition.allowEmptyMeasurementReads.reason.trim()) {
    throw new Error(`${definition.id} allowEmptyMeasurementReads requires a non-empty reason`)
  }
  if (!definition.inertWhileOff) {
    throw new Error(`${definition.id} allowEmptyMeasurementReads requires inertWhileOff`)
  }
}

const indexSourcePattern = /^([^.]+)\.([^.]+)$/u
const disallowedSubIndexes = new Set(['by_id', 'by_creation_time', 'read_for_write'])

type NormalizedIndexSub = { component: string, from: string, to: string, table: string, toIndex: string }

function normalizeIndexSubstitutions(list: IndexSubstitutionAllowance[] | undefined): NormalizedIndexSub[] {
  if (!list) return []
  if (!Array.isArray(list) || !list.length || list.length > MAX_COMPACT_RANGE_ENTRIES) {
    throw new Error('allowIndexSubstitution must be a non-empty array of at most 16 entries')
  }
  const seenTargets = new Set<string>()
  return list.map((item) => {
    const component = item.component ?? ''
    if (typeof component !== 'string' || component !== '') {
      throw new Error(`Invalid allowIndexSubstitution component: ${String(component)}`)
    }
    const fromMatch = typeof item.from === 'string' ? indexSourcePattern.exec(item.from) : null
    const toMatch = typeof item.to === 'string' ? indexSourcePattern.exec(item.to) : null
    if (!fromMatch || !toMatch) {
      throw new Error(`Invalid allowIndexSubstitution source format: ${item.from} -> ${item.to}`)
    }
    const [, fromTable, fromIndex] = fromMatch
    const [, toTable, toIndex] = toMatch
    if (fromTable !== toTable) {
      throw new Error(`allowIndexSubstitution must stay on the same table: ${item.from} -> ${item.to}`)
    }
    if (fromIndex === toIndex || disallowedSubIndexes.has(fromIndex!) || disallowedSubIndexes.has(toIndex!)) {
      throw new Error(`Invalid allowIndexSubstitution index names: ${item.from} -> ${item.to}`)
    }
    const targetKey = `${component}\u0000${item.to}`
    if (seenTargets.has(targetKey)) {
      throw new Error(`Duplicate allowIndexSubstitution target: ${item.to}`)
    }
    seenTargets.add(targetKey)
    return { component, from: item.from, to: item.to, table: toTable!, toIndex: toIndex! }
  })
}

function applyIndexSubstitutions(
  definition: Case,
  reads: ReadTrace[],
  addedIndexes?: ReadonlyMap<string, readonly string[]>,
): ReadTrace[] {
  const subs = normalizeIndexSubstitutions(definition.allowIndexSubstitution)
  if (!subs.length) return reads
  const byTarget = new Map(subs.map(sub => [`${sub.component}\u0000${sub.to}`, sub]))
  let applied = false
  const rewritten = reads.map((read) => {
    if (!read.range) return read
    const sub = byTarget.get(`${read.component}\u0000${read.source}`)
    if (!sub) return read
    const added = addedIndexes?.get(sub.table)
    if (!added?.includes(sub.toIndex)) {
      throw new Error(`${definition.id} allowIndexSubstitution target ${sub.to} is not a newly added additive index on ${sub.table}`)
    }
    applied = true
    return { ...read, source: sub.from }
  })
  if (!applied) return reads
  return rewritten.sort((a, b) => {
    const left = canonicalJson(a), right = canonicalJson(b)
    return left < right ? -1 : left > right ? 1 : 0
  })
}

function readGroupKey(read: ReadTrace) {
  return `${read.component}\u0000${read.source}\u0000${read.range ? '1' : '0'}`
}

function isNonIncreasingSubset(actual: ReadTrace[], baseline: ReadTrace[]): boolean {
  if (actual.length > baseline.length) return false
  const actualByGroup = new Map<string, ReadTrace[]>()
  const baseByGroup = new Map<string, ReadTrace[]>()
  for (const read of actual) {
    const key = readGroupKey(read)
    const list = actualByGroup.get(key) ?? []
    list.push(read)
    actualByGroup.set(key, list)
  }
  for (const read of baseline) {
    const key = readGroupKey(read)
    const list = baseByGroup.get(key) ?? []
    list.push(read)
    baseByGroup.set(key, list)
  }
  for (const [key, actualGroup] of actualByGroup) {
    const baseGroup = baseByGroup.get(key)
    if (!baseGroup || actualGroup.length > baseGroup.length) return false
    const matchBase = new Array<number>(baseGroup.length).fill(-1)
    const augment = (aIndex: number, seen: boolean[]): boolean => {
      const a = actualGroup[aIndex]!
      for (let bIndex = 0; bIndex < baseGroup.length; bIndex++) {
        if (seen[bIndex]) continue
        const b = baseGroup[bIndex]!
        if (a.documents <= b.documents && a.bytes <= b.bytes) {
          seen[bIndex] = true
          if (matchBase[bIndex] === -1 || augment(matchBase[bIndex]!, seen)) {
            matchBase[bIndex] = aIndex
            return true
          }
        }
      }
      return false
    }
    for (let aIndex = 0; aIndex < actualGroup.length; aIndex++) {
      if (!augment(aIndex, new Array<boolean>(baseGroup.length).fill(false))) return false
    }
  }
  return true
}

export function compareObservation(
  definition: Case,
  actual: Observation,
  expected: Observation,
  charges: readonly ExtraRead[] = [],
  options?: { addedIndexes?: ReadonlyMap<string, readonly string[]>, inertProved?: boolean },
) {
  const { reads: rawReads, ...sample } = actual
  const { reads: baseline, ...pinned } = expected
  for (const key of ['outcome', 'outbound', 'fields', 'queue', 'writes', 'scheduled'] as const) {
    if (!isDeepStrictEqual(sample[key], pinned[key])) {
      const mismatch = key === 'fields' || key === 'queue'
        ? (sample[key].find((value, index) => !isDeepStrictEqual(value, pinned[key][index])) ?? pinned[key][sample[key].length])
        : undefined
      throw new Error(`${definition.id} ${key} differs from the pinned evidence${mismatch ? ` at ${mismatch.at.join('/')}` : ''}`)
    }
  }
  validateReadSavings(definition)
  validateEmptyMeasurementReads(definition)
  if (isDeepStrictEqual(rawReads, baseline)) return
  const reads = applyIndexSubstitutions(definition, rawReads, options?.addedIndexes)
  if (isDeepStrictEqual(reads, baseline)) return
  const allowances = withCharges(normalizeCompactRanges(definition.compactRange), charges)
  const allowEmptyMeasurement = Boolean(
    definition.allowEmptyMeasurementReads
    && options?.inertProved !== false
    && actual.writes === 0
    && actual.scheduled === 0
    && actual.fields.length === 0
    && actual.queue.length === 0
    && actual.outbound.length === 0,
  )
  if (!allowances.length && !definition.allowReadSavings && !allowEmptyMeasurement) {
    assertExact(`${definition.id} read costs and index names`, reads, baseline)
    return
  }
  if (!definition.allowReadSavings) {
    const remainingActual = [...reads]
    const remainingBase = [...baseline]
    for (let i = remainingBase.length - 1; i >= 0; i--) {
      const match = remainingActual.findIndex(item => isDeepStrictEqual(item, remainingBase[i]))
      if (match !== -1) {
        remainingActual.splice(match, 1)
        remainingBase.splice(i, 1)
      }
    }
    if (remainingBase.length === 0) {
      const budgets = allowances.map(item => ({ ...item }))
      let emptyMeasurementBudget = allowEmptyMeasurement ? MAX_COMPACT_RANGE_ENTRIES : 0
      const allAllowed = remainingActual.every((read) => {
        if (!read.range || read.bytes !== 0 || read.documents !== 0) return false
        const allowance = budgets.find(item => item.component === read.component && item.source === read.source && item.maxExtra > 0)
        if (allowance) {
          allowance.maxExtra--
          return true
        }
        if (emptyMeasurementBudget > 0 && isBoundedEmptyMeasurementRead(read)) {
          emptyMeasurementBudget--
          return true
        }
        return false
      })
      if (allAllowed) return
    }
    assertExact(`${definition.id} read costs and index names`, reads, baseline)
    return
  }
  const remainingActual = [...reads]
  for (const allowance of allowances) {
    const groupKey = `${allowance.component}\u0000${allowance.source}\u00001`
    const actualCount = remainingActual.filter(read => readGroupKey(read) === groupKey).length
    const baseCount = baseline.filter(read => readGroupKey(read) === groupKey).length
    let toRemove = Math.min(Math.max(0, actualCount - baseCount), allowance.maxExtra)
    for (let i = remainingActual.length - 1; i >= 0 && toRemove > 0; i--) {
      const read = remainingActual[i]!
      if (read.component === allowance.component && read.source === allowance.source
        && read.range && read.bytes === 0 && read.documents === 0) {
        remainingActual.splice(i, 1)
        toRemove--
      }
    }
  }
  if (allowEmptyMeasurement) {
    let emptyMeasurementBudget = MAX_COMPACT_RANGE_ENTRIES
    const baseCounts = new Map<string, number>()
    for (const read of baseline) {
      const key = readGroupKey(read)
      baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1)
    }
    const actualCounts = new Map<string, number>()
    for (const read of remainingActual) {
      const key = readGroupKey(read)
      actualCounts.set(key, (actualCounts.get(key) ?? 0) + 1)
    }
    for (let i = remainingActual.length - 1; i >= 0 && emptyMeasurementBudget > 0; i--) {
      const read = remainingActual[i]!
      if (!isBoundedEmptyMeasurementRead(read)) continue
      const key = readGroupKey(read)
      const extraCount = (actualCounts.get(key) ?? 0) - (baseCounts.get(key) ?? 0)
      if (extraCount <= 0) continue
      remainingActual.splice(i, 1)
      actualCounts.set(key, (actualCounts.get(key) ?? 0) - 1)
      emptyMeasurementBudget--
    }
  }
  if (isNonIncreasingSubset(remainingActual, baseline)) return
  assertExact(`${definition.id} read costs and index names`, reads, baseline)
}

export function assertDisabled(definition: Case, actual: Observation) {
  if (!definition.disabled || definition.compactRange || definition.allowReadSavings || definition.allowEmptyMeasurementReads || definition.allowIndexSubstitution || definition.mode !== 'disabled')
    throw new Error(`${definition.id} needs exact disabled evidence`)
  if (definition.disabled.reads.length > 16 || definition.disabled.reads.reduce((count, read) => count + read.documents, 0) > 16
    || definition.disabled.reads.reduce((count, read) => count + read.bytes, 0) > 65_536) {
    throw new Error(`${definition.id} exceeds the disabled read bound`)
  }
  compareObservation(definition, actual, { ...definition.disabled, outbound: [], writes: 0, scheduled: 0, fields: [], queue: [] })
}

export function goldenFromCapture({ schema, ...artifact }: Artifact): Golden {
  return { ...artifact, schemaDigest: fingerprint(schema) }
}

const harnessPrefix = 'tests/capability-off-parity/'
const effortFile = /^tests\/capability-off-parity\/efforts\/([^/]+)\//u

export type SelectedEffort = { effort: string, replayHead: boolean }

// Active efforts (changed or requested) replay on the PR head against the merge base.
// A fully deleted effort folder (other than `bootstrap` or an explicit request) is
// skipped as retired; a partially deleted folder stays active and fails closed.
// A harness change outside `efforts/` can invalidate any committed evidence, so every
// committed effort is then also replayed against its recorded base.
export function selectEffortsForCheck(options: {
  changedFiles: readonly string[]
  committedEfforts: readonly string[]
  existingEfforts?: readonly string[]
  requested?: string
}): { active: string[], retired: string[], harnessChanged: boolean, efforts: SelectedEffort[] } {
  const existing = options.existingEfforts ? new Set(options.existingEfforts) : undefined
  const active = new Set<string>()
  const retired = new Set<string>()
  let harnessChanged = false
  for (const file of options.changedFiles) {
    const match = effortFile.exec(file)
    if (match) {
      const effort = match[1]!
      if (existing && effort !== 'bootstrap' && !existing.has(effort)) {
        retired.add(effort)
      } else {
        active.add(effort)
      }
    } else if (file.startsWith(harnessPrefix)) {
      harnessChanged = true
    }
  }
  if (options.requested) {
    retired.delete(options.requested)
    active.add(options.requested)
  }
  const selected = new Set(active)
  if (harnessChanged) {
    for (const effort of [...options.committedEfforts].sort()) selected.add(effort)
    selected.add('bootstrap')
  }
  if (!selected.size) selected.add('bootstrap')
  return {
    active: [...active],
    retired: [...retired].sort(),
    harnessChanged,
    efforts: [...selected].map(effort => ({ effort, replayHead: active.has(effort) })),
  }
}

export function assertCapturedArtifact(recorded: Golden, recaptured: Golden, base: string) {
  if (recorded.base !== base || recaptured.base !== base) throw new Error('Golden base differs from the PR merge base')
  if (canonicalJson(recorded) !== canonicalJson(recaptured)) throw new Error('Committed evidence differs from a fresh capture on the pinned base')
}

export function functionTarget(entry: Registration | undefined, entries: ReadonlyMap<string, Registration>) {
  if (!entry) return
  const target = entry.kind === 'cron' || entry.kind === 'scheduled' ? entries.get(entry.target) : entry
  return target && (target.kind === 'convex' || target.kind === 'component') ? target : undefined
}

export function assertInertDefinition(item: Pick<CapturedCase, 'definition'>, exists: boolean, entry: Registration | undefined, entries: ReadonlyMap<string, Registration>) {
  const { definition } = item
  if (!definition.inertWhileOff) return
  if (typeof definition.inertWhileOff.reason !== 'string' || !definition.inertWhileOff.reason.trim()) {
    throw new Error(`${definition.id} inertWhileOff requires a non-empty reason`)
  }
  validateReadSavings(definition)
  validateEmptyMeasurementReads(definition)
  if (!exists || definition.mode === 'disabled' || definition.disabled || definition.compactRange
    || definition.allowIndexSubstitution || !functionTarget(entry, entries)) {
    throw new Error(`${definition.id} inertWhileOff needs an existing base Convex function and exact evidence`)
  }
}

export function assertCaseInventory(definitions: Case[], evidence: CapturedCase[], base: ReadonlyMap<string, Registration>) {
  const ids = new Set<string>()
  const captured = new Map(evidence.map(item => [item.definition.id, item]))
  for (const definition of definitions) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(definition.id) || ids.has(definition.id)) throw new Error(`Invalid or duplicate parity case ${definition.id}`)
    if (!['success', 'refusal', 'disabled'].includes(definition.mode)) throw new Error(`Unknown parity case mode for ${definition.id}`)
    const item = captured.get(definition.id)
    assertExact(`Case definition ${definition.id}`, definition, item?.definition)
    const exists = base.has(definition.entry)
    if (exists ? (!item?.base || definition.mode === 'disabled' || definition.disabled) :
      (item?.base !== null || definition.mode !== 'disabled' || !definition.disabled || definition.compactRange || definition.allowReadSavings || definition.allowEmptyMeasurementReads || definition.allowIndexSubstitution)) {
      throw new Error(`Base registration or evidence mismatch for ${definition.id}`)
    }
    normalizeCompactRanges(definition.compactRange)
    validateReadSavings(definition)
    validateEmptyMeasurementReads(definition)
    normalizeIndexSubstitutions(definition.allowIndexSubstitution)
    assertInertDefinition({ definition }, exists, base.get(definition.entry), base)
    ids.add(definition.id)
  }
  if (!ids.size || ids.size !== evidence.length) throw new Error('Deleted or unexecuted parity case')
}

function successful(observation: Observation) {
  const { outcome } = observation
  return outcome.kind === 'return' || (outcome.kind === 'http' && outcome.status >= 200 && outcome.status < 400)
}

export function isNitroLifecycleHook(entry: Registration) {
  return entry.kind === 'nitro-plugin' || entry.kind === 'nitro-module' || entry.kind === 'nitro-error-handler'
}

export function isLockedNuxtRenderer(entry: Registration) {
  return entry.kind === 'nitro' && (
    entry.source === 'npm:@nuxt/nitro-server/dist/runtime/handlers/renderer'
    || entry.source === 'virtual:#internal/nuxt/island-renderer.mjs'
  )
}

export function isNitroInventory(entry: Registration) {
  return entry.kind === 'nitro' || entry.kind === 'middleware' || isNitroLifecycleHook(entry)
}

function parseRouteSegments(route: string) {
  return route.split('/').filter(Boolean).map((segment) => {
    if (segment === '**' || segment.startsWith('**:')) return { kind: 'catchall' as const, raw: segment }
    if (segment.endsWith('?')) return { kind: 'optional-param' as const, raw: segment }
    if (segment === '*' || segment.includes(':') || segment.includes('*')) return { kind: 'param' as const, raw: segment }
    return { kind: 'static' as const, raw: segment }
  })
}

export function nitroRoutesCanOverlap(
  left: Pick<Extract<Registration, { kind: 'nitro' }>, 'method' | 'route'>,
  right: Pick<Extract<Registration, { kind: 'nitro' }>, 'method' | 'route'>,
): boolean {
  if (left.method !== 'ANY' && right.method !== 'ANY' && left.method !== right.method) return false
  const a = parseRouteSegments(left.route)
  const b = parseRouteSegments(right.route)
  const memo = new Map<string, boolean>()
  function match(i: number, j: number): boolean {
    if (i === a.length && j === b.length) return true
    const key = `${i}:${j}`
    const cached = memo.get(key)
    if (cached !== undefined) return cached
    let result = false
    const sa = a[i]
    const sb = b[j]
    if (sa?.kind === 'catchall') {
      result = match(i + 1, j) || (j < b.length && match(i, j + 1))
    } else if (sb?.kind === 'catchall') {
      result = match(i, j + 1) || (i < a.length && match(i + 1, j))
    } else if (sa?.kind === 'optional-param' && sb?.kind === 'optional-param') {
      result = match(i + 1, j) || match(i, j + 1) || match(i + 1, j + 1)
    } else if (sa?.kind === 'optional-param') {
      result = match(i + 1, j) || (j < b.length && match(i + 1, j + 1))
    } else if (sb?.kind === 'optional-param') {
      result = match(i, j + 1) || (i < a.length && match(i + 1, j + 1))
    } else if (sa && sb) {
      if (sa.kind === 'param' || sb.kind === 'param' || sa.raw === sb.raw) {
        result = match(i + 1, j + 1)
      }
    }
    memo.set(key, result)
    return result
  }
  return match(0, 0)
}

export function nitroInventoryAffected(
  base: ReadonlyMap<string, Registration>,
  head: ReadonlyMap<string, Registration>,
): (entry: Registration) => string | undefined {
  const isMiddlewareOrLifecycle = (entry: Registration) => entry.kind === 'middleware' || isNitroLifecycleHook(entry)
  const baseLifecycle = [...base.values()].filter(isMiddlewareOrLifecycle).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const headLifecycle = [...head.values()].filter(isMiddlewareOrLifecycle).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const lifecycleChanged = fingerprint(baseLifecycle) !== fingerprint(headLifecycle)
  if (lifecycleChanged) {
    return (entry: Registration) => isNitroInventory(entry) ? 'Nitro middleware or lifecycle registry changed' : undefined
  }
  const changedNitroRoutes: Array<Extract<Registration, { kind: 'nitro' }>> = []
  for (const entry of head.values()) {
    if (entry.kind !== 'nitro') continue
    const prior = base.get(entry.id)
    if (!prior || fingerprint(entry) !== fingerprint(prior)) changedNitroRoutes.push(entry)
  }
  for (const entry of base.values()) {
    if (entry.kind === 'nitro' && !head.has(entry.id)) changedNitroRoutes.push(entry)
  }
  if (!changedNitroRoutes.length) return () => undefined
  return (entry: Registration) => {
    if (entry.kind !== 'nitro' || isLockedNuxtRenderer(entry)) return undefined
    const overlapping = changedNitroRoutes.find(other => other.id !== entry.id && nitroRoutesCanOverlap(entry, other))
    return overlapping ? `Nitro route precedence overlap with ${overlapping.id}` : undefined
  }
}

export function assertCoverage(
  base: ReadonlyMap<string, Registration>,
  head: ReadonlyMap<string, Registration>,
  executed: CapturedCase[],
  affected: (entry: Registration) => string | undefined,
  writer: (entry: Registration) => boolean,
) {
  const covered = new Map<string, CapturedCase[]>()
  for (const entry of base.values()) {
    if (!head.has(entry.id)) throw new Error(`Removed registration ${entry.id}`)
  }
  let hasExecutedNitro = false
  for (const item of executed) {
    const { definition, base: observed } = item
    const entry = head.get(definition.entry)
    if (!entry) throw new Error(`Case targets an unregistered entry: ${definition.entry}`)
    const cases = covered.get(entry.id) ?? []
    cases.push(item)
    covered.set(entry.id, cases)
    if (entry.kind === 'middleware' || (entry.kind === 'nitro' && !isLockedNuxtRenderer(entry))) {
      hasExecutedNitro = true
    }
    if (definition.mode === 'success' && (!observed || !successful(observed))) {
      throw new Error(`Base success case ${definition.id} did not succeed`)
    }
  }
  const uncovered: string[] = []
  for (const entry of head.values()) {
    const previous = base.get(entry.id)
    const cases = covered.get(entry.id) ?? []
    const reason = !previous ? 'PR-only registration' : affected(entry)
    if (previous && 'schedule' in previous &&
      (!('schedule' in entry) || !isDeepStrictEqual([previous.schedule, previous.target, previous.args], [entry.schedule, entry.target, entry.args]))) {
      throw new Error(`Cron registration changed: ${entry.id}`)
    }
    if (isLockedNuxtRenderer(entry)) {
      if (!previous) uncovered.push(`${entry.id} (PR-only renderer registration)`)
      else if (fingerprint(entry) !== fingerprint(previous)) uncovered.push(`${entry.id} (renderer metadata changed)`)
      continue
    }
    if (isNitroLifecycleHook(entry)) {
      if ((!previous || reason) && !hasExecutedNitro) uncovered.push(`${entry.id} (${reason})`)
      continue
    }
    if ((!previous || reason) && !cases.length) uncovered.push(`${entry.id} (${reason})`)
    if (previous && cases.length && writer(entry) &&
      !cases.some(item => (item.definition.mode === 'success' && item.base && successful(item.base)
        && item.base.writes > 0 && (item.base.fields.length > 0 || item.base.queue.length > 0))
        || (item.definition.inertWhileOff && item.inert && item.base))) {
      throw new Error(`Writer ${entry.id} needs an executed base success case with persisted writes or a proved inertWhileOff case`)
    }
  }
  if (uncovered.length) throw new Error(`Uncovered registrations (${uncovered.length}):\n${uncovered.slice(0, 30).join('\n')}`)
}
