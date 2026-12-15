import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import schema from '../../../convex/schema'
import type { FunctionKind, ModuleLoaders } from './registration-parity'

export const convexModules = import.meta.glob('../../../convex/**/*.{ts,js,mjs,mts,cts,cjs,tsx,jsx}')
const production = import.meta.glob(['../../../convex/**/*.{ts,js,mjs,mts,cts,cjs,tsx,jsx}', '!../../../convex/_generated/**',
  '!../../../convex/**/*.test.*', '!../../../convex/**/*.d.ts', '!../../../convex/**/*.config.*'])
const root = fileURLToPath(new URL('../../../', import.meta.url))
const extensions = ['.ts', '.js', '.mjs', '.mts', '.cts', '.cjs', '.tsx', '.jsx']
const extension = /\.(?:[cm]?[jt]s|[jt]sx)$/u
type SourceMap = Record<string, string>
type Registration = { name: string, source: string, kind: FunctionKind | 'nitro' | 'convex_http', exportArgs?: () => string }
export type ScopeGolden = { base: string, sources: [string, string][], tables: [string, string][], registrations: string[] }
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function tableFingerprints() {
  const { tables } = JSON.parse(schema.export()) as { tables: { tableName: string }[] }
  return Object.fromEntries(tables.map(table => [table.tableName, digest(JSON.stringify(table))]))
}

function readSources(): SourceMap {
  return Object.fromEntries(['convex', 'server', 'shared', 'app/utils'].flatMap(directory =>
    ts.sys.readDirectory(join(root, directory), extensions, ['_generated', '**/*.test.*', '**/*.d.ts'], ['**/*', 'routes/.well-known/**/*'])
      .map(file => [relative(root, file), readFileSync(file, 'utf8')]),
  ))
}

function sourceFile(base: string, files: SourceMap) {
  const stem = base.replace(extension, '')
  return [base, ...extensions.map(suffix => `${stem}${suffix}`), `${stem}/index.ts`].find(path => Object.hasOwn(files, path))
}

function localImport(from: string, specifier: string, files: SourceMap) {
  const base = specifier.startsWith('.') ? posix.join(posix.dirname(from), specifier)
    : specifier.startsWith('#shared/') || specifier.startsWith('#server/') ? specifier.slice(1)
      : specifier.startsWith('~~/') ? specifier.slice(3) : specifier.startsWith('~/') ? `app/${specifier.slice(2)}` : null
  return base === null ? undefined : sourceFile(base, files)
}

function functionReference(node: ts.Node): string[] | undefined {
  const names: string[] = []
  let root = node
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
    if (ts.isPropertyAccessExpression(root)) names.unshift(root.name.text)
    else if (ts.isStringLiteralLike(root.argumentExpression)) names.unshift(root.argumentExpression.text)
    else return
    root = root.expression
  }
  if (ts.isIdentifier(root) && (root.text === 'api' || root.text === 'internal') && names.length >= 2) return names.slice(0, -1)
}

function references(path: string, source: string, files: SourceMap, affectedTables: ReadonlySet<string>,
  convexHttp: { path: string, source: string }[]) {
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const dependencies = new Set<string>()
  let table = false
  const link = (target: string | undefined) => { if (target) dependencies.add(target) }
  const referenceModule = (reference: string) => link(sourceFile(`convex/${reference}`, files))
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) && affectedTables.has(node.text)) table = true
    if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly || ts.isExportDeclaration(node) && !node.isTypeOnly)
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) link(localImport(path, node.moduleSpecifier.text, files))
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) link(localImport(path, node.arguments[0].text, files))
      if (ts.isIdentifier(node.expression) && node.expression.text === 'makeFunctionReference') {
        const match = /^([^:]+):[^:]+$/u.exec(node.arguments[0].text)
        if (match) referenceModule(match[1]!)
      }
    }
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.arguments?.[0]
      && ts.isIdentifier(node.expression) && ['URL', 'fetch'].includes(node.expression.text) && ts.isStringLiteralLike(node.arguments[0])) {
      const target = node.arguments[0].text
      for (const route of convexHttp) {
        if (route.path.endsWith('*') ? target.startsWith(route.path.slice(0, -1)) : target === route.path) link(route.source)
      }
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && !ts.isPropertyAccessExpression(node.parent) && !ts.isElementAccessExpression(node.parent)) {
      const names = functionReference(node)
      if (names) referenceModule(names.join('/'))
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  return { table, dependencies }
}

function affectedSources(files: SourceMap, baseline: ScopeGolden, convexHttp: { path: string, source: string }[]) {
  const sourceFingerprints = new Map(baseline.sources)
  const affected = new Set(Object.entries(files).filter(([path, source]) => path !== 'convex/schema.ts' && digest(source) !== sourceFingerprints.get(path)).map(([path]) => path))
  const currentTables = new Map(Object.entries(tableFingerprints()))
  const devTables = new Map(baseline.tables)
  const affectedTables = new Set([...currentTables.keys(), ...devTables.keys()]
    .filter(table => currentTables.get(table) !== devTables.get(table)))
  const consumers = new Map<string, string[]>()
  for (const [path, source] of Object.entries(files)) {
    const { table, dependencies } = references(path, source, files, affectedTables, convexHttp)
    if (table) affected.add(path)
    for (const dependency of dependencies) {
      const usedBy = consumers.get(dependency) ?? []
      usedBy.push(path)
      consumers.set(dependency, usedBy)
    }
  }
  const visit = [...affected]
  for (const path of visit) for (const consumer of consumers.get(path) ?? []) if (!affected.has(consumer)) {
    affected.add(consumer)
    visit.push(consumer)
  }
  return affected
}

function nitroRoutes(files: SourceMap): Registration[] {
  return Object.keys(files).flatMap(source => {
    if (!/^server\/(?:api|routes)\//u.test(source)) return []
    const stem = source.replace(/^server\/(?:routes\/)?/u, '').replace(extension, '')
    const method = /\.(get|post|put|patch|delete|head|options)$/u.exec(stem)
    const route = stem.replace(/\.(get|post|put|patch|delete|head|options)$/u, '').replace(/(?:^|\/)index$/u, '')
      .replace(/\[\.\.\.([^\]]+)\]/gu, '**:$1').replace(/\[([^\]]+)\]/gu, ':$1')
    return [{ source, name: `${method?.[1]?.toUpperCase() ?? 'ANY'} /${route}`, kind: 'nitro' as const }]
  })
}

export async function publicFunctions(modules: ModuleLoaders): Promise<Registration[]> {
  const groups = await Promise.all(Object.entries(modules).map(async ([source, load]) => {
    const exports = await load() as Record<string, unknown>
    const module = source.slice('convex/'.length).replace(extension, '')
    const rows: Registration[] = []
    for (const [name, value] of Object.entries(exports)) {
      if (typeof value !== 'function' || Reflect.get(value, 'isPublic') !== true) continue
      const kind = Reflect.get(value, 'isQuery') === true ? 'query' : Reflect.get(value, 'isMutation') === true ? 'mutation' : 'action'
      const exportArgs = Reflect.get(value, 'exportArgs') as () => string
      rows.push({ source, name: `${module}:${name}`, kind, exportArgs })
    }
    return rows
  }))
  return groups.flat()
}

export async function getRegistrations() {
  const files = readSources()
  const { default: http } = await import('../../../convex/http')
  const native = http.getRoutes().map(([path, method]) => ({ source: 'convex/http.ts', kind: 'convex_http' as const, name: `Convex ${method} ${path}` }))
  const modules = Object.fromEntries(Object.entries(production).map(([path, load]) => [path.slice('../../../'.length), load]))
  const registrations = [...await publicFunctions(modules), ...nitroRoutes(files), ...native].sort((a, b) => a.name.localeCompare(b.name))
  return { files, registrations }
}

export function affectedRegistrations<T extends { name: string, source: string }>(files: SourceMap, registrations: T[], baseline: ScopeGolden) {
  const convexHttp = registrations.flatMap(({ name, source }) => {
    const path = /^Convex [A-Z]+ (\/.*)$/u.exec(name)?.[1]
    return path ? [{ path, source }] : []
  })
  const affected = affectedSources(files, baseline, convexHttp)
  return new Map(registrations.map(row => [row.name, affected.has(row.source)]))
}
