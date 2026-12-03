import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { JSONValue } from 'convex/values'
import type { Snapshot } from './convex-test-adapter'
import type { Artifact, CapturedCase, Case, FieldChange, Golden, Observation, Registration } from './model'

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

export function compareObservation(definition: Case, actual: Observation, expected: Observation) {
  const { reads, ...sample } = actual
  const { reads: baseline, ...pinned } = expected
  for (const key of ['outcome', 'fields', 'queue', 'writes', 'scheduled'] as const) {
    if (!isDeepStrictEqual(sample[key], pinned[key])) {
      const mismatch = key === 'fields' || key === 'queue'
        ? (sample[key].find((value, index) => !isDeepStrictEqual(value, pinned[key][index])) ?? pinned[key][sample[key].length])
        : undefined
      throw new Error(`${definition.id} ${key} differs from the pinned evidence${mismatch ? ` at ${mismatch.at.join('/')}` : ''}`)
    }
  }
  if (isDeepStrictEqual(reads, baseline)) return
  if (definition.compactRange && reads.length === baseline.length + 1) {
    const { component, source } = definition.compactRange
    const additional = reads.findIndex(read => read.component === component && read.source === source && read.range
      && !read.bytes && !read.documents && !/\.(?:by_id|by_creation_time|read_for_write)$/u.test(source))
    if (additional !== -1 && isDeepStrictEqual(reads.toSpliced(additional, 1), baseline)) return
  }
  assertExact(`${definition.id} read costs and index names`, reads, baseline)
}

export function assertDisabled(definition: Case, actual: Observation) {
  if (!definition.disabled || definition.compactRange || definition.mode !== 'disabled')
    throw new Error(`${definition.id} needs exact disabled evidence`)
  if (definition.disabled.reads.length > 16 || definition.disabled.reads.reduce((count, read) => count + read.documents, 0) > 16
    || definition.disabled.reads.reduce((count, read) => count + read.bytes, 0) > 65_536) {
    throw new Error(`${definition.id} exceeds the disabled read bound`)
  }
  compareObservation(definition, actual, { ...definition.disabled, writes: 0, scheduled: 0, fields: [], queue: [] })
}

export function goldenFromCapture({ schema, ...artifact }: Artifact): Golden {
  return { ...artifact, schemaDigest: fingerprint(schema) }
}

export function assertCapturedArtifact(recorded: Golden, recaptured: Golden, base: string) {
  if (recorded.base !== base || recaptured.base !== base) throw new Error('Golden base differs from the PR merge base')
  if (canonicalJson(recorded) !== canonicalJson(recaptured)) throw new Error('Committed evidence differs from a fresh capture on the pinned base')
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
      (item?.base !== null || definition.mode !== 'disabled' || !definition.disabled)) {
      throw new Error(`Base registration or evidence mismatch for ${definition.id}`)
    }
    ids.add(definition.id)
  }
  if (!ids.size || ids.size !== evidence.length) throw new Error('Deleted or unexecuted parity case')
}

function successful(observation: Observation) {
  const { outcome } = observation
  return outcome.kind === 'return' || (outcome.kind === 'http' && outcome.status >= 200 && outcome.status < 400)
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
  for (const item of executed) {
    const { definition, base: observed } = item
    const entry = head.get(definition.entry)
    if (!entry) throw new Error(`Case targets an unregistered entry: ${definition.entry}`)
    const cases = covered.get(entry.id) ?? []
    cases.push(item)
    covered.set(entry.id, cases)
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
    if ((!previous || reason) && !cases.length) uncovered.push(`${entry.id} (${reason})`)
    if (previous && cases.length && writer(entry) &&
      !cases.some(item => item.definition.mode === 'success' && item.base && successful(item.base)
        && item.base.writes > 0 && (item.base.fields.length > 0 || item.base.queue.length > 0))) {
      throw new Error(`Writer ${entry.id} needs an executed base success case with persisted writes`)
    }
  }
  if (uncovered.length) throw new Error(`Uncovered registrations (${uncovered.length}):\n${uncovered.slice(0, 30).join('\n')}`)
}
