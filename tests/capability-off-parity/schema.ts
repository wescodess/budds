import { isDeepStrictEqual } from 'node:util'
import type { JSONValue } from 'convex/values'

type Table = {
  tableName: string
  documentType: JSONValue
} & Record<string, JSONValue>
type Schema = { schemaValidation: boolean, tables: Table[] }

function object(value: JSONValue | undefined): Record<string, JSONValue> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function compatible(previous: JSONValue, current: JSONValue | undefined): boolean {
  if (isDeepStrictEqual(previous, current)) return true
  const old = object(previous), next = object(current)
  if (old?.type !== 'object' || next?.type !== 'object') return false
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
