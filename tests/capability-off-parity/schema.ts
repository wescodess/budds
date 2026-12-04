import { isDeepStrictEqual } from 'node:util'
import type { JSONValue } from 'convex/values'

type Table = {
  tableName: string
  documentType: JSONValue
} & Record<string, JSONValue>
type Schema = { schemaValidation: boolean, tables: Table[] }
export type SchemaChanges = {
  additive: boolean
  tables: ReadonlySet<string>
  modifiedTables?: ReadonlySet<string>
  indexes: ReadonlySet<string>
  components: ReadonlySet<string>
  optionalFields?: ReadonlyMap<string, readonly string[]>
  addedIndexes?: ReadonlyMap<string, readonly string[]>
}
const indexKeys = ['indexes', 'stagedDbIndexes', 'searchIndexes', 'stagedSearchIndexes', 'vectorIndexes', 'stagedVectorIndexes'] as const

function object(value: JSONValue | undefined): Record<string, JSONValue> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function compatible(previous: JSONValue, current: JSONValue | undefined): boolean {
  if (isDeepStrictEqual(previous, current)) return true
  const old = object(previous), next = object(current)
  if (!old || !next) return false
  if (next.type === 'union' && Array.isArray(next.value)) {
    if (old.type === 'union' && Array.isArray(old.value)) {
      return old.value.every(branch => next.value.some(candidate => compatible(branch, candidate)))
    }
    return next.value.some(candidate => compatible(previous, candidate))
  }
  if (old.type === 'array' && next.type === 'array') {
    return old.value !== undefined && compatible(old.value, next.value)
  }
  if (old.type === 'record' && next.type === 'record') {
    const oldValues = object(old.values), nextValues = object(next.values)
    return old.keys !== undefined && next.keys !== undefined
      && !!oldValues?.fieldType && !!nextValues?.fieldType
      && compatible(old.keys, next.keys)
      && (oldValues.optional === nextValues.optional || nextValues.optional === true)
      && compatible(oldValues.fieldType, nextValues.fieldType)
  }
  if (old.type !== 'object' || next.type !== 'object') return false
  const oldFields = object(old.value), nextFields = object(next.value)
  if (!oldFields || !nextFields) return false
  return Object.entries(oldFields).every(([name, field]) => {
    const before = object(field), after = object(nextFields[name])
    return !!before?.fieldType && !!after?.fieldType && (before.optional === after.optional || after.optional === true)
      && compatible(before.fieldType, after.fieldType)
  }) && Object.entries(nextFields).every(([name, field]) => Object.hasOwn(oldFields, name) || object(field)?.optional === true)
}

// Only new top-level optional fields qualify. Nested additions, changed
// validators, index changes and union branch changes stay table changes.
function addedOptionalFields(previous: JSONValue, current: JSONValue): string[] | undefined {
  const old = object(previous), next = object(current)
  if (!old || !next || old.type !== next.type) return
  if (old.type === 'union' && Array.isArray(old.value) && Array.isArray(next.value) && old.value.length === next.value.length) {
    const names = new Set<string>()
    for (const [index, branch] of old.value.entries()) {
      const added = addedOptionalFields(branch, next.value[index]!)
      if (!added) return
      for (const name of added) names.add(name)
    }
    return [...names].sort()
  }
  if (old.type !== 'object') return
  const { value: oldValue, ...oldRest } = old
  const { value: nextValue, ...nextRest } = next
  const oldFields = object(oldValue), nextFields = object(nextValue)
  if (!oldFields || !nextFields || !isDeepStrictEqual(oldRest, nextRest)) return
  if (Object.entries(oldFields).some(([name, field]) => !isDeepStrictEqual(field, nextFields[name]))) return
  const added = Object.keys(nextFields).filter(name => !Object.hasOwn(oldFields, name))
  return added.every(name => object(nextFields[name])?.optional === true) ? added.sort() : undefined
}

// Purely additive `.index(...)` additions preserve every existing index verbatim
// and leave search, vector, staged, and other table metadata untouched.
function addedDbIndexes(prior: Table, next: Table): string[] | undefined {
  const { documentType: _priorDoc, indexes: priorRaw, ...priorOther } = prior
  const { documentType: _nextDoc, indexes: nextRaw, ...nextOther } = next
  if (!isDeepStrictEqual(priorOther, nextOther)) return
  if ((priorRaw !== undefined && !Array.isArray(priorRaw)) || (nextRaw !== undefined && !Array.isArray(nextRaw))) return
  const priorList = priorRaw ?? []
  const nextList = nextRaw ?? []
  const isPlainDbIndex = (entry: Record<string, JSONValue>) =>
    typeof entry.indexDescriptor === 'string'
    && Array.isArray(entry.fields)
    && entry.staged !== true
    && Object.keys(entry).every(key => key === 'indexDescriptor' || key === 'fields' || (key === 'staged' && entry.staged === false))
  const priorByName = new Map<string, JSONValue>()
  for (const item of priorList) {
    const entry = object(item)
    if (!entry || !isPlainDbIndex(entry) || priorByName.has(entry.indexDescriptor as string)) return
    priorByName.set(entry.indexDescriptor as string, item)
  }
  const nextByName = new Map<string, JSONValue>()
  for (const item of nextList) {
    const entry = object(item)
    if (!entry || !isPlainDbIndex(entry) || nextByName.has(entry.indexDescriptor as string)) return
    nextByName.set(entry.indexDescriptor as string, item)
  }
  for (const [name, item] of priorByName) {
    if (!isDeepStrictEqual(item, nextByName.get(name))) return
  }
  return [...nextByName.keys()].filter(name => !priorByName.has(name)).sort()
}

export function schemaExport(schema: object): JSONValue {
  const describe = Reflect.get(schema, 'export')
  if (typeof describe !== 'function') throw new Error('Missing Convex deployment schema export')
  return JSON.parse(Reflect.apply(describe, schema, [])) as JSONValue
}

export function assertAdditiveSchema(before: JSONValue, after: JSONValue) {
  for (const [component, previous] of Object.entries(before as Record<string, Schema>)) {
    const current = (after as Record<string, Schema>)[component]
    if (!current || current.schemaValidation !== previous.schemaValidation) throw new Error(`Schema validation changed for ${component || 'root'}`)
    const tables = new Map(current.tables.map(table => [table.tableName, table]))
    for (const table of previous.tables) {
      const next = tables.get(table.tableName)
      if (!next || !compatible(table.documentType, next.documentType)) throw new Error(`Non-additive schema change: ${component}/${table.tableName}`)
      for (const [key, value] of Object.entries(table)) {
        if (key === 'documentType') continue
        const candidate = next[key]
        const preserved = Array.isArray(value) && Array.isArray(candidate)
          ? value.every(item => candidate.some(other => isDeepStrictEqual(item, other)))
          : isDeepStrictEqual(value, candidate)
        if (!preserved) throw new Error(`Non-additive schema change: ${component}/${table.tableName}/${key}`)
      }
    }
  }
}

export function describeSchemaChanges(before: JSONValue, after: JSONValue): SchemaChanges {
  try {
    assertAdditiveSchema(before, after)
  } catch {
    return { additive: false, tables: new Set(), modifiedTables: new Set(), indexes: new Set(), components: new Set(), optionalFields: new Map(), addedIndexes: new Map() }
  }
  const previousSchemas = before as Record<string, Schema>
  const currentSchemas = after as Record<string, Schema>
  const tables = new Set<string>()
  const modifiedTables = new Set<string>()
  const indexes = new Set<string>()
  const components = new Set<string>()
  const optionalFields = new Map<string, string[]>()
  const addedIndexes = new Map<string, string[]>()
  for (const [component, current] of Object.entries(currentSchemas)) {
    const previous = previousSchemas[component]
    if (component) {
      if (!previous || !isDeepStrictEqual(previous, current)) components.add(component)
      continue
    }
    const previousTables = new Map((previous?.tables ?? []).map(table => [table.tableName, table]))
    for (const next of current.tables) {
      const prior = previousTables.get(next.tableName)
      if (!prior) {
        tables.add(next.tableName)
      } else if (!isDeepStrictEqual(prior, next)) {
        const addedFields = isDeepStrictEqual(prior.documentType, next.documentType) ? [] : addedOptionalFields(prior.documentType, next.documentType)
        const addedIdx = addedDbIndexes(prior, next)
        if (addedIdx?.length) addedIndexes.set(next.tableName, addedIdx)
        if (addedFields !== undefined && addedIdx !== undefined) {
          if (addedFields.length) optionalFields.set(next.tableName, addedFields)
          continue
        }
        tables.add(next.tableName)
        modifiedTables.add(next.tableName)
        for (const key of indexKeys) {
          const nextList = Array.isArray(next[key]) ? next[key] : []
          const priorList = Array.isArray(prior[key]) ? prior[key] : []
          for (const item of nextList) {
            const descriptor = object(item)?.indexDescriptor
            if (typeof descriptor === 'string' && !priorList.some(existing => isDeepStrictEqual(existing, item))) {
              indexes.add(descriptor)
            }
          }
        }
      }
    }
  }
  return { additive: true, tables, modifiedTables, indexes, components, optionalFields, addedIndexes }
}
