import { readFileSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test, vi } from 'vitest'
import { query } from '../../convex/_generated/server'
import captured from '../../tests/fixtures/c4-off-parity/c5-stored-work-dev-24532072.json'
import staleScoringDev from '../../tests/fixtures/c4-off-parity/c5-stale-scoring-dev-89c4fee7.json'
import coverage from '../../tests/fixtures/c4-off-parity/c5-registration-coverage.json'

const registrations = import.meta.glob(['../../convex/**/*.{ts,js,mjs}', '!../../convex/_generated/**',
  '!../../convex/**/*.test.ts', '!../../convex/**/*.d.ts', '!../../convex/**/*.config.ts'])
const root = fileURLToPath(new URL('../../', import.meta.url))
const extensions = ['.ts', '.js', '.mjs', '.mts', '.cts', '.cjs', '.tsx', '.jsx']

type Registration = { name: string, source: string }
type SourceMap = Record<string, string>
type ModuleLoaders = Record<string, () => Promise<unknown>>
const extension = /\.(?:[cm]?[jt]s|[jt]sx)$/u
const affectedTables = new Set(coverage.tables)

function readSources(): SourceMap {
  return Object.fromEntries(['convex', 'server', 'shared', 'app/utils'].flatMap(directory =>
    ts.sys.readDirectory(join(root, directory), extensions, ['_generated', '**/*.test.*', '**/*.d.ts'], ['**/*'])
      .map(file => [relative(root, file), readFileSync(file, 'utf8')]),
  ))
}

function sourceFile(base: string, files: SourceMap) {
  const stem = base.replace(extension, '')
  return [base, ...extensions.map(suffix => `${stem}${suffix}`), `${stem}/index.ts`].find(path => Object.hasOwn(files, path))
}

function localImport(from: string, specifier: string, files: SourceMap) {
  const base = specifier.startsWith('.') ? posix.join(posix.dirname(from), specifier)
    : specifier.startsWith('#shared/') ? specifier.slice(1) : specifier.startsWith('~~/') ? specifier.slice(3) : null
  return base === null ? undefined : sourceFile(base, files)
}

function references(path: string, source: string, files: SourceMap) {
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
    if (ts.isPropertyAccessExpression(node) && !ts.isPropertyAccessExpression(node.parent)) {
      const names: string[] = []
      let root: ts.Expression = node
      while (ts.isPropertyAccessExpression(root)) { names.unshift(root.name.text); root = root.expression }
      if (ts.isIdentifier(root) && (root.text === 'api' || root.text === 'internal') && names.length >= 2)
        referenceModule(names.slice(0, -1).join('/'))
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  return { table, dependencies }
}

function affectedSources(files: SourceMap) {
  const affected = new Set<string>(coverage.modules)
  const consumers = new Map<string, string[]>()
  for (const [path, source] of Object.entries(files)) {
    const { table, dependencies } = references(path, source, files)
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

async function publicFunctions(modules: ModuleLoaders): Promise<Registration[]> {
  const files = await Promise.all(Object.entries(modules).map(async ([source, load]) => {
    const exports = await load() as Record<string, unknown>
    const module = source.slice('convex/'.length).replace(extension, '')
    return Object.entries(exports).flatMap(([name, value]) =>
      typeof value === 'function' && Reflect.get(value, 'isPublic') === true
        && ['isQuery', 'isMutation', 'isAction'].some(kind => Reflect.get(value, kind) === true) ? [{ source, name: `${module}:${name}` }] : [])
  }))
  return files.flat()
}

function nitroRoutes(files: SourceMap): Registration[] {
  return Object.keys(files).flatMap(source => {
    if (!/^server\/(?:api|routes)\//u.test(source)) return []
    const stem = source.replace(/^server\/(?:routes\/)?/u, '').replace(extension, '')
    const method = /\.(get|post|put|patch|delete|head|options)$/u.exec(stem)
    const route = stem.replace(/\.(get|post|put|patch|delete|head|options)$/u, '').replace(/(?:^|\/)index$/u, '')
      .replace(/\[\.\.\.([^\]]+)\]/gu, '**:$1').replace(/\[([^\]]+)\]/gu, ':$1')
    return [{ source, name: `${method?.[1]?.toUpperCase() ?? 'ANY'} /${route}` }]
  })
}

function requireDisposition(functions: Registration[], affected: ReadonlySet<string>, compared: ReadonlySet<string>, dispositions: ReadonlyMap<string, string>) {
  const missing = functions.filter(({ name, source }) => affected.has(source) && !compared.has(name) && !dispositions.get(name)?.trim())
  if (missing.length) throw new Error(`Missing capability-off evidence for:\n${missing.map(row => row.name).sort().join('\n')}`)
}

test('all affected public Convex and HTTP registrations have pinned parity or a disposition', async () => {
  vi.stubEnv('SITE_URL', 'https://inventory.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'inventory-test-fixture-only-00000000')
  try {
    const files = readSources()
    const { default: http } = await import('../../convex/http')
    const native = http.getRoutes().map(([path, method]) => ({ source: 'convex/http.ts', name: `Convex ${method} ${path}` }))
    const modules = Object.fromEntries(Object.entries(registrations).map(([path, load]) => [path.slice(6), load]))
    const functions = [...await publicFunctions(modules), ...nitroRoutes(files), ...native]
    const affected = affectedSources(files)
    const compared = new Set([...Object.keys(captured.off), ...Object.keys(staleScoringDev)])
    const entries = coverage.dispositions.flatMap(({ reason, registrations }) => registrations.map(name => [name, reason] as const))
    const dispositions = new Map(entries)
    const affectedNames = new Set(functions.filter(({ source }) => affected.has(source)).map(({ name }) => name))
    expect([...affectedNames]).toEqual(expect.arrayContaining([
      'GET /api/export/me', 'learnV2Calendar:projectSession', 'Convex POST /learn-v2/calendar/webhook', 'Convex POST /api/auth/*',
    ]))
    requireDisposition(functions, affected, compared, dispositions)
    expect(dispositions.size).toBe(entries.length)
    expect([...compared, ...dispositions.keys()].filter(name => !affectedNames.has(name))).toEqual([])
  } finally { vi.unstubAllEnvs() }
}, 120_000)

test('an uncovered registered function and its HTTP consumer fail the parity inventory', async () => {
  const source = 'convex/extraParityRegistration.ts'
  const uncovered = query({ args: {}, handler: async ctx => await ctx.db.query('studySessions').first() })
  const files = { [source]: String(Reflect.get(uncovered, '_handler')), 'server/api/extra-parity.get.ts': 'api.extraParityRegistration.uncovered' }
  const functions = [...await publicFunctions({ [source]: async () => ({ uncovered }) }), ...nitroRoutes(files)]
  const affected = affectedSources(files)
  expect(() => requireDisposition(functions, affected, new Set(), new Map())).toThrow(
    'Missing capability-off evidence for:\nGET /api/extra-parity\nextraParityRegistration:uncovered',
  )
})
