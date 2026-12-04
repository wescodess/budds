import { isDeepStrictEqual } from 'node:util'
import type { JSONValue } from 'convex/values'
import { isLearnMeasurementCollection } from '../../shared/learn-v2-measurement-storage-manifest'
import type { Snapshot } from './convex-test-adapter'
import type { CapturedCase, InertProof, Observation, Registration } from './model'

const versionSlot = '<version>'
const versionValue = /^[a-z0-9][a-z0-9.:_-]{0,79}$/iu

export const DISABLED_RESPONSES: readonly JSONValue[] = Object.freeze<JSONValue[]>([
  { status: 'disabled' },
  { status: 'disabled', reasonCodes: ['disabled'] },
  { status: 'disabled', assignmentId: null, reasonCodes: ['disabled'] },
  { status: 'disabled', reasonCode: 'disabled', checks: [] },
  { status: 'disabled', reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null },
  { status: 'disabled', cursor: null, processed: 0, sequence: 0, complete: false },
  { status: 'disabled', visited: 0, scheduledLearners: 0, continued: false },
  { version: versionSlot, status: 'disabled', reasonCodes: ['disabled'] },
  { version: versionSlot, status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] },
  { version: versionSlot, status: 'disabled', grants: [], isComplete: true },
  { kind: 'rejected', version: versionSlot, reasonCode: 'disabled' },
])

function record(value: JSONValue | undefined): value is Record<string, JSONValue> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function isDisabledResponse(value: JSONValue) {
  if (!record(value)) return false
  return DISABLED_RESPONSES.some((template) => {
    if (!record(template) || template.version !== versionSlot) return isDeepStrictEqual(template, value)
    if (typeof value.version !== 'string' || !versionValue.test(value.version)) return false
    return isDeepStrictEqual({ ...template, version: value.version }, value)
  })
}

export function measurementPlaneTables(schemas: JSONValue): Set<string> {
  const root = record(schemas) ? schemas[''] : undefined
  const tables = record(root) && Array.isArray(root.tables) ? root.tables : undefined
  if (!tables?.length) throw new Error('Inert proofs need the root schema tables')
  return new Set(tables.flatMap(table => record(table) && typeof table.tableName === 'string' && isLearnMeasurementCollection(table.tableName)
    ? [table.tableName] : []))
}

export function requiredMeasurementIds(validator: JSONValue | undefined, tables: ReadonlySet<string>, at: string[] = []): { path: string[], table: string }[] {
  if (!record(validator)) return []
  if (validator.type === 'id') {
    return at.length && typeof validator.tableName === 'string' && tables.has(validator.tableName) ? [{ path: at, table: validator.tableName }] : []
  }
  if (validator.type !== 'object' || !record(validator.value)) return []
  return Object.entries(validator.value).flatMap(([key, field]) =>
    record(field) && field.optional === false ? requiredMeasurementIds(field.fieldType, tables, [...at, key]) : [])
}

function idTables(validator: JSONValue | undefined): string[] {
  if (Array.isArray(validator)) return validator.flatMap(idTables)
  if (!record(validator)) return []
  return [...(validator.type === 'id' && typeof validator.tableName === 'string' ? [validator.tableName] : []),
    ...Object.values(validator).flatMap(idTables)]
}

function valueAt(args: JSONValue | undefined, path: string[]) {
  return path.reduce<JSONValue | undefined>((value, key) => record(value) ? value[key] : undefined, args)
}

function absentId(value: JSONValue | undefined, table: string, initial: Snapshot) {
  if (typeof value !== 'string') return false
  const digits = /^[0-9]+/u.exec(value)?.[0]
  return !!digits && value.slice(digits.length) === table && !Object.hasOwn(initial.components['']?.tables[table] ?? {}, value)
}

export function assertWithoutEffects(id: string, observation: Observation, side: string) {
  if (observation.writes || observation.scheduled || observation.fields.length || observation.queue.length || observation.outbound.length) {
    throw new Error(`${id} inertWhileOff writer has effects on the ${side}`)
  }
}

export function invocationArgs(entry: Registration, args: Record<string, JSONValue> | undefined): JSONValue {
  return entry.kind === 'cron' ? entry.args[0] ?? {} : args ?? {}
}

function measurementOnlyReason(validator: JSONValue | undefined, tables: ReadonlySet<string>, measurementOnly: (() => string | undefined) | undefined) {
  const ordinary = idTables(validator).find(table => !tables.has(table))
  if (ordinary) return `argument id of ordinary table ${ordinary}`
  return measurementOnly ? measurementOnly() : 'no call-graph analysis'
}

// Proof (a) is a recognized capability-disabled envelope. Proof (b) is a required
// v.id() argument of a measurement-plane table whose row ordinary state cannot hold.
// Proof (c) is a resolved call graph that only touches measurement-plane tables.
export function inertProof(options: {
  item: Pick<CapturedCase, 'definition' | 'initial'>
  args: JSONValue
  observed: Observation
  validator: JSONValue | undefined
  tables: ReadonlySet<string>
  measurementOnly?: () => string | undefined
}): InertProof {
  const { item: { definition, initial }, args, observed, validator, tables } = options
  assertWithoutEffects(definition.id, observed, 'base')
  if (observed.outcome.kind === 'return' && isDisabledResponse(observed.outcome.value)) return { kind: 'disabled-response' }
  const id = requiredMeasurementIds(validator, tables).find(({ path, table }) => absentId(valueAt(args, path), table, initial))
  if (id) return { kind: 'measurement-id', ...id }
  const reason = measurementOnlyReason(validator, tables, options.measurementOnly)
  if (!reason) return { kind: 'measurement-only' }
  throw new Error(`${definition.id} inertWhileOff needs an allowlisted disabled response, a required measurement-plane id argument, `
    + `or a measurement-only call graph (${reason})`)
}

export function assertInertReplay(options: {
  item: CapturedCase
  actual: Observation
  validator: JSONValue | undefined
  tables: ReadonlySet<string>
  measurementOnly?: () => string | undefined
}) {
  const { item, actual, validator, tables } = options
  if (!item.definition.inertWhileOff) return
  const id = item.definition.id
  if (!item.inert || !item.base) throw new Error(`${id} inertWhileOff evidence is missing its base proof`)
  assertWithoutEffects(id, actual, 'PR')
  const proof = item.inert
  if (proof.kind === 'disabled-response' && !(actual.outcome.kind === 'return' && isDisabledResponse(actual.outcome.value))) {
    throw new Error(`${id} inertWhileOff disabled response changed on the PR`)
  }
  if (proof.kind === 'measurement-id'
    && !requiredMeasurementIds(validator, tables).some(({ path, table }) => table === proof.table && isDeepStrictEqual(path, proof.path))) {
    throw new Error(`${id} inertWhileOff measurement id is no longer required on the PR`)
  }
  const reason = proof.kind === 'measurement-only' ? measurementOnlyReason(validator, tables, options.measurementOnly) : undefined
  if (reason) throw new Error(`${id} inertWhileOff call graph is no longer measurement-only on the PR (${reason})`)
}
