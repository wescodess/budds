import { isDeepStrictEqual } from 'node:util'
import type { JSONValue } from 'convex/values'
import { isLearnMeasurementCollection } from '../../shared/learn-v2-measurement-storage-manifest.ts'
import type { ReadTrace, Snapshot } from './convex-test-adapter'
import type { CapturedCase, ExtraRead, InertProof, Observation, Registration } from './model'

const versionSlot = '<version>'
const learnV2VersionSlot = '<learn-v2-version>'
const versionValue = /^[a-z0-9][a-z0-9.:_-]{0,79}$/iu
const learnV2VersionValue = /^learn-v2\.[a-z0-9-]+\.v\d+$/u

export const DISABLED_RESPONSES: readonly JSONValue[] = Object.freeze<JSONValue[]>([
  { status: 'disabled' },
  { status: 'disabled', reasonCodes: ['disabled'] },
  { status: 'disabled', assignmentId: null, reasonCodes: ['disabled'] },
  { status: 'protocol_not_frozen', assignmentId: null, reasonCodes: ['protocol_not_frozen'] },
  { status: 'disabled', reasonCode: 'disabled', checks: [] },
  { status: 'disabled', reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null },
  { status: 'disabled', cursor: null, processed: 0, sequence: 0, complete: false },
  { status: 'disabled', visited: 0, scheduledLearners: 0, continued: false },
  { version: versionSlot, status: 'disabled', reasonCodes: ['disabled'] },
  { version: versionSlot, status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] },
  { version: versionSlot, status: 'disabled', grants: [], isComplete: true },
  { version: 'learn-v2.public-api.v1', status: 'denied', reasonCode: 'disabled' },
  { kind: 'rejected', version: versionSlot, reasonCode: 'disabled' },
  { kind: 'not_admitted', reasonCode: 'disabled', observations: 'no_observations' },
  { version: learnV2VersionSlot, status: 'ordinary' },
  { allowed: false, kind: 'blocked', code: 'pilot_manifest_not_approved' },
  { kind: 'blocked', code: 'pilot_manifest_not_approved', retryable: false },
  { kind: 'excluded', reason: 'experiment_disabled', analysisVersion: versionSlot },
])

export const DISABLED_ERRORS: ReadonlyArray<{
  message: string
  requireEmptyMeasurementRead: boolean
  allowOrdinaryPreReads?: boolean
}> = Object.freeze([
  { message: 'Local Adaptive Learn test control unavailable', requireEmptyMeasurementRead: false },
  { message: 'measurement_disabled', requireEmptyMeasurementRead: true },
  { message: 'Learn assessment opportunity unavailable', requireEmptyMeasurementRead: true },
  { message: 'Calibration opportunity unavailable', requireEmptyMeasurementRead: true, allowOrdinaryPreReads: true },
  { message: 'Teaching mutation subtransaction is unavailable', requireEmptyMeasurementRead: false },
])

const extraMeasurementPlaneTables = new Set([
  'learnMeasurementDueWorkCursors',
  'learnMeasurementReportAccessAudits',
])

export const PHASE_E_PLANE_TABLES: ReadonlySet<string> = new Set([
  // Concept Identity (#473) — 7 tables
  'learnConcepts',
  'learnConceptRevisions',
  'learnConceptCapabilities',
  'learnConceptMappings',
  'learnConceptMappingEvents',
  'learnConceptObservationLinks',
  'learnConceptDependencies',
  // FSRS-7 Review Clock (#475) — 3 tables
  'learnReviewClockPolicies',
  'learnReviewClocks',
  'learnReviewClockEvents',
  // Mastery Ladder (#476) — 4 tables
  'learnMasteryLadderRecords',
  'learnMasteryLadderDecisions',
  'learnMasteryLadderAuditSlots',
  'learnMasteryLadderDependencies',
  // Learner Model (#474) — 4 tables
  'learnLearnerModelState',
  'learnLearnerModelProjections',
  'learnLearnerModelPreferences',
  'learnLearnerModelEvents',
])

// Ordinary state permits granted learn-v2.personal-export.v1 rows in
// learnAssessmentExposures, so Proofs (b) and (c) must never treat it as empty.
export const ordinaryAllowedMeasurementTables = new Set([
  'learnAssessmentExposures',
])

export function isMeasurementPlaneTable(table: string): boolean {
  if (ordinaryAllowedMeasurementTables.has(table)) return false
  return isLearnMeasurementCollection(table) || extraMeasurementPlaneTables.has(table) || PHASE_E_PLANE_TABLES.has(table)
}

const boundedReadSourcePattern = /^([^.]+)\.([^.]+)$/u
const unboundedEmptyReadIndexes = new Set(['by_creation_time', 'read_for_write'])

export function isBoundedEmptyMeasurementRead(read: ReadTrace): boolean {
  if (read.component !== '' || !read.range || read.documents !== 0 || read.bytes !== 0) return false
  const match = boundedReadSourcePattern.exec(read.source)
  if (!match) return false
  const [, table, index] = match
  return !!table && !!index && !unboundedEmptyReadIndexes.has(index) && isMeasurementPlaneTable(table)
}

function isEmptyInOrdinaryStateMeasurementTable(table: string, tables: ReadonlySet<string>): boolean {
  return tables.has(table) && !ordinaryAllowedMeasurementTables.has(table)
}

function record(value: JSONValue | undefined): value is Record<string, JSONValue> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isOrdinaryHelpAdmission(value: JSONValue | undefined): boolean {
  if (!record(value)) return false
  const keys = Object.keys(value)
  return keys.length === 2 && value.status === 'ordinary'
    && typeof value.version === 'string' && learnV2VersionValue.test(value.version)
}

function isOrdinaryTeachingDeliveryEnvelope(value: Record<string, JSONValue>): boolean {
  const keys = Object.keys(value)
  return keys.length === 2 && Object.hasOwn(value, 'admission') && Object.hasOwn(value, 'value')
    && isOrdinaryHelpAdmission(value.admission)
}

export function isDisabledResponse(value: JSONValue) {
  if (!record(value)) return false
  if (isOrdinaryTeachingDeliveryEnvelope(value)) return true
  return DISABLED_RESPONSES.some((template) => {
    if (!record(template)) return isDeepStrictEqual(template, value)
    if (template.version === versionSlot) {
      if (typeof value.version !== 'string' || !versionValue.test(value.version)) return false
      return isDeepStrictEqual({ ...template, version: value.version }, value)
    }
    if (template.version === learnV2VersionSlot) {
      if (typeof value.version !== 'string' || !learnV2VersionValue.test(value.version)) return false
      return isDeepStrictEqual({ ...template, version: value.version }, value)
    }
    if (template.analysisVersion === versionSlot) {
      if (typeof value.analysisVersion !== 'string' || !versionValue.test(value.analysisVersion)) return false
      return isDeepStrictEqual({ ...template, analysisVersion: value.analysisVersion }, value)
    }
    return isDeepStrictEqual(template, value)
  })
}

function sourceTableName(source: string): string | undefined {
  const dot = source.indexOf('.')
  return dot > 0 ? source.slice(0, dot) : undefined
}

const allowedAuthTombstoneReadSource = 'accountDeletionJobs.by_userId'
const disallowedChargeIndexPattern = /\.(?:by_id|by_creation_time|read_for_write)$/u

function stripChargedZeroDocReads(reads: readonly ReadTrace[], charges: readonly ExtraRead[]): ReadTrace[] {
  if (!charges.length) return [...reads]
  const budgets = new Map<string, number>()
  for (const charge of charges) {
    if (!charge.source || disallowedChargeIndexPattern.test(charge.source)) continue
    const key = `${charge.component}\u0000${charge.source}`
    budgets.set(key, (budgets.get(key) ?? 0) + 1)
  }
  const remaining: ReadTrace[] = []
  for (const read of reads) {
    if (read.range && read.documents === 0 && read.bytes === 0) {
      const key = `${read.component}\u0000${read.source}`
      const left = budgets.get(key) ?? 0
      if (left > 0) {
        budgets.set(key, left - 1)
        continue
      }
    }
    remaining.push(read)
  }
  return remaining
}

export function matchDisabledError(
  observed: Observation,
  tables: ReadonlySet<string>,
  charges: readonly ExtraRead[] = [],
): { message: string } | undefined {
  if (observed.outcome.kind !== 'error' || typeof observed.outcome.value !== 'string') return
  const message = observed.outcome.value
  const rule = DISABLED_ERRORS.find(entry => entry.message === message)
  if (!rule) return
  const reads = stripChargedZeroDocReads(observed.reads, charges)
  const chargedKeys = new Set(charges.map(charge => `${charge.component}\u0000${charge.source}`))
  if (rule.requireEmptyMeasurementRead) {
    let sawEmptyMeasurement = false
    for (const read of reads) {
      if (read.component !== '') return
      if (chargedKeys.has(`${read.component}\u0000${read.source}`)) return
      const table = sourceTableName(read.source)
      if (table && isEmptyInOrdinaryStateMeasurementTable(table, tables)) {
        if (read.documents !== 0 || read.bytes !== 0) return
        sawEmptyMeasurement = true
      } else if (table && (ordinaryAllowedMeasurementTables.has(table) || isLearnMeasurementCollection(table) || extraMeasurementPlaneTables.has(table) || PHASE_E_PLANE_TABLES.has(table))) {
        return
      } else if (read.source === allowedAuthTombstoneReadSource) {
        if (read.documents !== 0 || read.bytes !== 0) return
      } else if (rule.allowOrdinaryPreReads && table) {
        continue
      } else {
        return
      }
    }
    if (!sawEmptyMeasurement) return
  } else if (reads.length !== 0) {
    return
  }
  return { message: rule.message }
}

export function measurementPlaneTables(schemas: JSONValue): Set<string> {
  const root = record(schemas) ? schemas[''] : undefined
  const tables = record(root) && Array.isArray(root.tables) ? root.tables : undefined
  if (!tables?.length) throw new Error('Inert proofs need the root schema tables')
  return new Set(tables.flatMap(table => record(table) && typeof table.tableName === 'string' && isMeasurementPlaneTable(table.tableName)
    ? [table.tableName] : []))
}

export const ARRAY_ELEMENT_SEGMENT = '[]'

export type RequiredMeasurementId = { path: string[], table: string, array?: boolean }

export function requiredMeasurementIds(validator: JSONValue | undefined, tables: ReadonlySet<string>, at: string[] = []): RequiredMeasurementId[] {
  if (!record(validator)) return []
  if (validator.type === 'id') {
    return at.length && typeof validator.tableName === 'string' && isEmptyInOrdinaryStateMeasurementTable(validator.tableName, tables)
      ? [{ path: at, table: validator.tableName }]
      : []
  }
  if (validator.type === 'array') {
    if (!at.length || at.includes(ARRAY_ELEMENT_SEGMENT) || !record(validator.value)) return []
    if (validator.value.type === 'id') {
      return typeof validator.value.tableName === 'string' && isEmptyInOrdinaryStateMeasurementTable(validator.value.tableName, tables)
        ? [{ path: at, table: validator.value.tableName, array: true }]
        : []
    }
    if (validator.value.type === 'object') {
      return requiredMeasurementIds(validator.value, tables, [...at, ARRAY_ELEMENT_SEGMENT])
        .filter(entry => !entry.array)
        .map(entry => ({ ...entry, array: true }))
    }
    return []
  }
  if (validator.type === 'union') {
    if (!Array.isArray(validator.value) || !validator.value.length) return []
    const branches = validator.value.map(branch => requiredMeasurementIds(branch, tables, at))
    if (branches.some(entries => entries.length === 0 || entries.some(entry => entry.array))) return []
    const seen = new Set<string>()
    const combined: RequiredMeasurementId[] = []
    for (const entries of branches) {
      for (const entry of entries) {
        const key = `${entry.path.join('\u0000')}\u0001${entry.table}\u0001${entry.array ? '1' : '0'}`
        if (!seen.has(key)) {
          seen.add(key)
          combined.push(entry)
        }
      }
    }
    return combined
  }
  if (validator.type !== 'object' || !record(validator.value)) return []
  return Object.entries(validator.value).flatMap(([key, field]) =>
    key !== ARRAY_ELEMENT_SEGMENT && record(field) && field.optional === false
      ? requiredMeasurementIds(field.fieldType, tables, [...at, key])
      : [])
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
  const ordinary = idTables(validator).find(table => !isEmptyInOrdinaryStateMeasurementTable(table, tables))
  if (ordinary) return `argument id of ordinary table ${ordinary}`
  return measurementOnly ? measurementOnly() : 'no call-graph analysis'
}

function arrayPrefixPath(entry: Pick<RequiredMeasurementId, 'path' | 'array'>): string[] | undefined {
  if (!entry.array) return undefined
  const idx = entry.path.indexOf(ARRAY_ELEMENT_SEGMENT)
  return idx >= 0 ? entry.path.slice(0, idx) : entry.path
}

function matchesAbsentMeasurementPath(
  value: JSONValue | undefined,
  path: readonly string[],
  index: number,
  table: string,
  array: boolean,
  initial: Snapshot,
): boolean {
  if (index >= path.length) {
    if (array) {
      return Array.isArray(value) && value.length >= 1 && value.every(item => absentId(item, table, initial))
    }
    return absentId(value, table, initial)
  }
  const seg = path[index]!
  if (seg === ARRAY_ELEMENT_SEGMENT) {
    if (!array || !Array.isArray(value) || value.length < 1) return false
    if (path.slice(index + 1).includes(ARRAY_ELEMENT_SEGMENT)) return false
    return value.every(item => matchesAbsentMeasurementPath(item, path, index + 1, table, false, initial))
  }
  if (!record(value)) return false
  return matchesAbsentMeasurementPath(value[seg], path, index + 1, table, array, initial)
}

function matchesAbsentMeasurementId(args: JSONValue | undefined, entry: RequiredMeasurementId, initial: Snapshot): boolean {
  if (entry.array && entry.path.includes(ARRAY_ELEMENT_SEGMENT)) {
    return matchesAbsentMeasurementPath(args, entry.path, 0, entry.table, true, initial)
  }
  const value = valueAt(args, entry.path)
  if (entry.array) {
    return Array.isArray(value) && value.length >= 1 && value.every(item => absentId(item, entry.table, initial))
  }
  return absentId(value, entry.table, initial)
}

function checkEmptyArrayReadOnly(
  entry: Pick<RequiredMeasurementId, 'path' | 'array'>,
  emptyArrayReadOnly: ((arrayPath: readonly string[]) => string | undefined) | undefined,
): string | undefined {
  if (!entry.array) return undefined
  const arraySegmentCount = entry.path.filter(seg => seg === ARRAY_ELEMENT_SEGMENT).length
  if (arraySegmentCount > 1) return 'nested array measurement-id paths are not supported'
  const prefix = arrayPrefixPath(entry)
  if (!prefix?.length) return 'invalid array measurement-id path'
  // Nested array-of-object measurement IDs always require proving that an empty array `[]` cannot write.
  if (arraySegmentCount === 1) {
    return emptyArrayReadOnly ? emptyArrayReadOnly(prefix) : 'no empty-array call-graph analysis'
  }
  return emptyArrayReadOnly ? emptyArrayReadOnly(prefix) : undefined
}

// Proof (a) is a recognized capability-disabled envelope or disabled error.
// Proof (b) is a required v.id() (or union/array thereof, with empty-array zero-write proof) of a measurement-plane table whose row ordinary state cannot hold.
// Proof (c) is a resolved call graph that only touches measurement-plane tables.
// Proof (d) is a resolved read-only call graph with zero Convex writes.
// Proof (e) is a scheduled/cron entry whose handler requires ctx.auth.getUserIdentity() and throws before any read or write (aside from zero-doc proved-builder extraRead charges).
export function inertProof(options: {
  item: Pick<CapturedCase, 'definition' | 'initial'>
  args: JSONValue
  observed: Observation
  validator: JSONValue | undefined
  tables: ReadonlySet<string>
  charges?: readonly ExtraRead[]
  measurementOnly?: () => string | undefined
  readOnly?: () => string | undefined
  scheduledRequiresAuth?: () => string | undefined
  emptyArrayReadOnly?: (arrayPath: readonly string[]) => string | undefined
}): InertProof {
  const { item: { definition, initial }, args, observed, validator, tables, charges = [] } = options
  assertWithoutEffects(definition.id, observed, 'base')
  if (observed.outcome.kind === 'return' && isDisabledResponse(observed.outcome.value)) return { kind: 'disabled-response' }
  const disabledErr = matchDisabledError(observed, tables, charges)
  if (disabledErr) return { kind: 'disabled-error', message: disabledErr.message }
  let emptyArrayFailure: string | undefined
  const id = requiredMeasurementIds(validator, tables).find((entry) => {
    if (!matchesAbsentMeasurementId(args, entry, initial)) return false
    const emptyErr = checkEmptyArrayReadOnly(entry, options.emptyArrayReadOnly)
    if (emptyErr) {
      emptyArrayFailure ??= emptyErr
      return false
    }
    return true
  })
  if (id) return { kind: 'measurement-id', path: id.path, table: id.table, ...(id.array ? { array: true } : {}) }
  const reason = measurementOnlyReason(validator, tables, options.measurementOnly)
  if (!reason) return { kind: 'measurement-only' }
  const remainingReads = stripChargedZeroDocReads(observed.reads, charges)
  if (observed.outcome.kind === 'error' && remainingReads.length === 0
    && options.scheduledRequiresAuth && options.scheduledRequiresAuth() === undefined) {
    return { kind: 'scheduled-requires-auth' }
  }
  if (options.readOnly && options.readOnly() === undefined) return { kind: 'read-only-call-graph' }
  throw new Error(`${definition.id} inertWhileOff needs an allowlisted disabled response, a required measurement-plane id argument, `
    + `or a measurement-only call graph (${emptyArrayFailure ?? reason})`)
}

export function assertInertReplay(options: {
  item: CapturedCase
  actual: Observation
  validator: JSONValue | undefined
  tables: ReadonlySet<string>
  charges?: readonly ExtraRead[]
  measurementOnly?: () => string | undefined
  readOnly?: () => string | undefined
  scheduledRequiresAuth?: () => string | undefined
  emptyArrayReadOnly?: (arrayPath: readonly string[]) => string | undefined
}) {
  const { item, actual, validator, tables, charges = [] } = options
  if (!item.definition.inertWhileOff) return
  const id = item.definition.id
  if (!item.inert || !item.base) throw new Error(`${id} inertWhileOff evidence is missing its base proof`)
  assertWithoutEffects(id, actual, 'PR')
  const proof = item.inert
  if (proof.kind === 'disabled-response' && !(actual.outcome.kind === 'return' && isDisabledResponse(actual.outcome.value))) {
    throw new Error(`${id} inertWhileOff disabled response changed on the PR`)
  }
  if (proof.kind === 'disabled-error') {
    const matched = matchDisabledError(actual, tables, charges)
    if (!matched || matched.message !== proof.message) {
      throw new Error(`${id} inertWhileOff disabled error changed on the PR`)
    }
  }
  if (proof.kind === 'measurement-id') {
    if (!requiredMeasurementIds(validator, tables).some(({ path, table, array }) =>
      table === proof.table && Boolean(array) === Boolean(proof.array) && isDeepStrictEqual(path, proof.path))) {
      throw new Error(`${id} inertWhileOff measurement id is no longer required on the PR`)
    }
    const emptyErr = checkEmptyArrayReadOnly(proof, options.emptyArrayReadOnly)
    if (emptyErr) {
      throw new Error(`${id} inertWhileOff empty-array path is no longer read-only on the PR (${emptyErr})`)
    }
  }
  const reason = proof.kind === 'measurement-only' ? measurementOnlyReason(validator, tables, options.measurementOnly) : undefined
  if (reason) throw new Error(`${id} inertWhileOff call graph is no longer measurement-only on the PR (${reason})`)
  if (proof.kind === 'read-only-call-graph') {
    const roReason = options.readOnly ? options.readOnly() : 'no call-graph analysis'
    if (roReason) throw new Error(`${id} inertWhileOff call graph is no longer read-only on the PR (${roReason})`)
  }
  if (proof.kind === 'scheduled-requires-auth') {
    const authReason = options.scheduledRequiresAuth ? options.scheduledRequiresAuth() : 'no call-graph analysis'
    const remainingReads = stripChargedZeroDocReads(actual.reads, charges)
    if (actual.outcome.kind !== 'error' || remainingReads.length !== 0 || authReason) {
      throw new Error(`${id} inertWhileOff scheduled auth guard changed on the PR${authReason ? ` (${authReason})` : ''}`)
    }
  }
}
