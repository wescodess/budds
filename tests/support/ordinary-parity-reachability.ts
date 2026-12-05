import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { ORDINARY_PARITY_DEV } from './ordinary-parity-contract'

const codeFile = /\.(?:[cm]?[jt]sx?|vue)$/u
const touchesTable = new Set(['id', 'query', 'normalizeId', 'get', 'insert', 'patch', 'replace', 'delete'])

function tableDefinitions(source: string) {
  const file = ts.createSourceFile('schema.ts', source, ts.ScriptTarget.Latest, true)
  const tables = new Map<string, string>()
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'defineSchema') {
      const [definition] = node.arguments
      if (!definition || !ts.isObjectLiteralExpression(definition)) throw new Error('Expected Convex schema table declarations')
      for (const property of definition.properties) {
        if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) throw new Error('Unresolved Convex table declaration')
        tables.set(property.name.text, property.initializer.getText(file))
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  if (!tables.size) throw new Error('Missing Convex schema tables')
  return tables
}

export function ordinaryReachability(root: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  const changed = new Set(git('diff', '--name-only', ORDINARY_PARITY_DEV).trim().split('\n').filter(path =>
    codeFile.test(path) && !/\.(?:test|spec)\./u.test(path) && !path.includes('/_generated/')))
  const before = tableDefinitions(git('show', `${ORDINARY_PARITY_DEV}:convex/schema.ts`))
  const after = tableDefinitions(readFileSync(resolve(root, 'convex/schema.ts'), 'utf8'))
  const affectedTables = new Set([...before.keys(), ...after.keys()].filter(table => before.get(table) !== after.get(table)))
  const edges = new Map<string, readonly string[]>()

  function findFile(path: string) {
    return [path, `${path}.ts`, `${path}.js`, `${path}/index.ts`, `${path}/index.js`]
      .find(candidate => codeFile.test(candidate) && existsSync(resolve(root, candidate)))
  }

  function dependencies(path: string) {
    const known = edges.get(path)
    if (known) return known
    const dependencies = new Set<string>()
    const record = (path: string | undefined) => { if (path && !path.includes('/_generated/')) dependencies.add(path) }
    const file = ts.createSourceFile(path, readFileSync(resolve(root, path), 'utf8'), ts.ScriptTarget.Latest, true)
    const imports = new Map([['api', 'convex'], ['internal', 'convex']])
    const load = (specifier: string) => {
      if (specifier.startsWith('.')) {
        const joined = relative(root, resolve(root, dirname(path), specifier))
        const target = findFile(joined) ?? (extname(joined) === '.js' ? findFile(joined.slice(0, -3)) : undefined)
        if (!target) dependencies.add(`Unresolved local import ${specifier}`)
        else record(target)
      } else if (specifier.startsWith('#shared/')) record(findFile(specifier.replace('#shared/', 'shared/')))
      else if (specifier.startsWith('~~/') || specifier.startsWith('~/')) record(findFile(specifier.slice(specifier.indexOf('/') + 1)))
    }
    const reference = (parts: string[]) => {
      if (parts.length < 2) return
      const target = findFile(`convex/${parts.slice(0, -1).join('/')}`)
      if (target) record(target)
    }
    const visit = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        if (!ts.isImportDeclaration(node) || !node.importClause?.isTypeOnly) load(node.moduleSpecifier.text)
        if (node.moduleSpecifier.text.endsWith('/_generated/api') && ts.isImportDeclaration(node)) {
          const bindings = node.importClause?.namedBindings
          if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
            const exported = (binding.propertyName ?? binding.name).text
            if (exported === 'api' || exported === 'internal') imports.set(binding.name.text, 'convex')
          }
        }
      }
      if (ts.isPropertyAccessExpression(node)) {
        if (!ts.isPropertyAccessExpression(node.parent) || node.parent.expression !== node) {
          const parts: string[] = []
          let value: ts.Expression = node
          while (ts.isPropertyAccessExpression(value)) {
            parts.unshift(value.name.text)
            value = value.expression
          }
          if (ts.isIdentifier(value) && imports.has(value.text)) reference(parts)
        }
      }
      if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && imports.has(node.expression.text))
        dependencies.add('Unresolved generated API reference')
      if (ts.isCallExpression(node)) {
        const [arg] = node.arguments
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          if (arg && ts.isStringLiteral(arg)) load(arg.text)
          else dependencies.add('Unresolved dynamic import')
        } else if (arg && ts.isStringLiteral(arg)) {
          if (ts.isPropertyAccessExpression(node.expression) && touchesTable.has(node.expression.name.text)
            && affectedTables.has(arg.text)) dependencies.add(`Changed table ${arg.text}`)
          if (ts.isIdentifier(node.expression) && node.expression.text === 'makeFunctionReference') reference(arg.text.split(/[/ :]/u))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
    const result = [...dependencies]
    edges.set(path, result)
    return result
  }

  return (entry: string): string[] | undefined => {
    const visited = new Set<string>()
    const walk = (path: string): string[] | undefined => {
      if (visited.has(path)) return
      visited.add(path)
      if (changed.has(path) || path.startsWith('Changed table ') || path.startsWith('Unresolved ')) return [path]
      for (const dependency of dependencies(path)) {
        const affected = walk(dependency)
        if (affected) return [path, ...affected]
      }
    }
    return walk(entry)
  }
}

export function assertUnchangedDisposition(entry: string, path: readonly string[] | undefined) {
  if (path) throw new Error(`${entry} requires an executable ordinary parity case: ${path.join(' → ')}`)
}
