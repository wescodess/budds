import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const schemaUrl = new URL('../convex/schema.ts', import.meta.url)
const source = ts.createSourceFile('schema.ts', await readFile(schemaUrl, 'utf8'), ts.ScriptTarget.Latest)
const schema = source.statements.find(ts.isExportAssignment)?.expression
const tables = schema && ts.isCallExpression(schema) ? schema.arguments[0] : undefined
if (!tables || !ts.isObjectLiteralExpression(tables)) throw new Error('Expected Convex table definitions in schema.ts')

const indexMethods = new Set(['index', 'searchIndex', 'vectorIndex'])
const errors = []
let count = 0
for (const table of tables.properties) {
  if (!ts.isPropertyAssignment(table)) continue
  const tableName = table.name.getText(source)
  const names = new Set()
  let definition = table.initializer
  while (ts.isCallExpression(definition) && ts.isPropertyAccessExpression(definition.expression)) {
    if (indexMethods.has(definition.expression.name.text)) {
      const name = definition.arguments[0]
      if (name && ts.isStringLiteralLike(name)) {
        count++
        if (name.text.length > 64 || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name.text)) errors.push(`Invalid Convex index: ${tableName}.${name.text}`)
        if (names.has(name.text)) errors.push(`Duplicate Convex index: ${tableName}.${name.text}`)
        names.add(name.text)
      } else {
        errors.push(`Expected a literal Convex index name on ${tableName}`)
      }
    }
    definition = definition.expression.expression
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error)
  process.exit(1)
}

console.log(`Validated ${count} Convex index names.`)
