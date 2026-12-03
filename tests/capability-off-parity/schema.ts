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
    return { additive: false, tables: new Set(), modifiedTables: new Set(), indexes: new Set(), components: new Set() }
  }
  const previousSchemas = before as Record<string, Schema>
  const currentSchemas = after as Record<string, Schema>
  const tables = new Set<string>()
  const modifiedTables = new Set<string>()
  const indexes = new Set<string>()
  const components = new Set<string>()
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
  return { additive: true, tables, modifiedTables, indexes, components }
}
