import { builtinModules } from 'node:module'
import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import ts from 'typescript'
import type { Registration } from './model'

const roots = new Set(['api', 'internal', 'components'])
const dispatch = new Set(['query', 'mutation', 'action', 'runQuery', 'runMutation', 'runAction', 'runAfter', 'runAt', 'createFunctionHandle'])
const writeCalls = new Set(['mutation', 'runMutation', 'insert', 'patch', 'replace', 'delete', 'runAfter', 'runAt', 'store', 'cancel'])
const dynamic = new Set(['eval', 'Function', 'fetch', '$fetch', 'XMLHttpRequest', 'WebSocket', 'require', 'createRequire', 'importScripts'])
const builtin = new Set(builtinModules.flatMap(name => [name, `node:${name}`]))
const runtimeSource = /\.[cm]?[jt]sx?$/u
const runtimePath = /^(convex|server|shared|app)\//u

export function isRuntimeChange(file: string) {
  // Only paths whose role is known to be outside the application are ignored.
  return !/^(?:tests\/|e2e\/|docs\/|\.github\/|\.agents\/|\.claude\/|\.gitleaks\.toml$|AGENTS\.md$)/u.test(file)
    && !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)
    && !/^vitest[.\w-]*\.ts$/u.test(file)
}

type Edges = { files: Set<string>, unresolved: Set<string>, writes: boolean }

export function analyseSource(path: string, source: string, load: (specifier: string) => string | undefined,
  registrations: ReadonlyMap<string, Registration>): Edges {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const edges: Edges = { files: new Set(), unresolved: new Set(), writes: false }
  const generatedBindings = new Set<string>()
  const byFactory = new Set<string>()
  const unknown = (label: string, node: ts.Node) => edges.unresolved.add(`${label} at line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
  function dependency(specifier: string, node: ts.Node) {
    const found = load(specifier)
    if (found) edges.files.add(found)
    else if (!builtin.has(specifier)) unknown(`Unresolved import ${specifier}`, node)
  }
  for (const declaration of file.statements) {
    if (!ts.isImportDeclaration(declaration) || !ts.isStringLiteral(declaration.moduleSpecifier) || declaration.importClause?.isTypeOnly) continue
    const specifier = declaration.moduleSpecifier.text
    const bindings = declaration.importClause?.namedBindings
    if (specifier === 'convex/server' && bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly && (element.propertyName ?? element.name).text === 'makeFunctionReference')
          byFactory.add(element.name.text)
      }
    }
    if (!/_generated\/api(?:\.[cm]?[jt]s)?$/u.test(specifier)) continue
    if (!bindings || !ts.isNamedImports(bindings) || declaration.importClause?.name)
      unknown('Unresolved generated API import', declaration)
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) {
      if (element.isTypeOnly) continue
      if ((element.propertyName && element.propertyName.text !== element.name.text) || !roots.has(element.name.text))
        unknown('Unresolved generated API alias', element)
      generatedBindings.add(element.name.text)
    }
  }
  function reference(id: string, node: ts.Node) {
    const target = registrations.get(id)
    if (target) {
      edges.files.add(target.source)
      if ('functionKind' in target && target.functionKind === 'mutation') edges.writes = true
    } else unknown(`Unresolved function target ${id}`, node)
  }
  function directReference(node: ts.Expression, factory = true): boolean {
    if (factory && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && byFactory.has(node.expression.text)) {
      const argument = node.arguments[0]
      if (!argument || !ts.isStringLiteralLike(argument) || !/^[\w./-]+(?::[\w$-]+)?$/u.test(argument.text)) {
        unknown('Unresolved function reference factory', node)
      } else {
        const name = argument.text.includes(':') ? argument.text : `${argument.text}:default`
        reference(`convex:${name}`, node)
      }
      return true
    }
    let current = node
    const properties: string[] = []
    while (ts.isPropertyAccessExpression(current) && !current.questionDotToken) {
      properties.unshift(current.name.text)
      current = current.expression
    }
    if (!ts.isIdentifier(current) || !generatedBindings.has(current.text)) return false
    if (properties.length < (current.text === 'components' ? 3 : 2)) {
      unknown('Unresolved generated API reference', node)
    } else {
      const name = properties.pop()!
      if (current.text === 'components') {
        const component = properties.shift()!
        reference(`component:${component}/${properties.join('/')}:${name}`, node)
      } else {
        reference(`convex:${properties.join('/')}:${name}`, node)
      }
    }
    return true
  }
  function visit(node: ts.Node) {
    if (ts.isTypeNode(node)) return
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier
      if (specifier && ts.isStringLiteral(specifier) &&
        !(ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly)) {
        dependency(specifier.text, node)
      }
      return
    }
    if (ts.isImportEqualsDeclaration(node)) unknown('Unresolved import-equals dispatch', node)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0]
      if (argument && ts.isStringLiteralLike(argument)) dependency(argument.text, node)
      else unknown('Unresolved dynamic import', node)
    }
    if (ts.isIdentifier(node) && dynamic.has(node.text)) unknown(`Unresolved runtime dispatch ${node.text}`, node)
    if (ts.isIdentifier(node) && generatedBindings.has(node.text)) {
      let expression: ts.Expression = node
      while (ts.isPropertyAccessExpression(expression.parent) && expression.parent.expression === expression) {
        expression = expression.parent
      }
      if (!directReference(expression, false)) unknown('Unresolved generated API reference', expression)
    }
    if (ts.isElementAccessExpression(node)) {
      // Property lookup on ordinary data is covered by the module closure.
      // Access to a registry object reaches its identifier below and fails.
      if (ts.isStringLiteralLike(node.argumentExpression) ? dispatch.has(node.argumentExpression.text)
        : ts.isCallExpression(node.parent) && node.parent.expression === node) {
        unknown('Unresolved computed dispatch edge', node)
      }
    }
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && writeCalls.has(node.expression.name.text)) edges.writes = true
      if (ts.isIdentifier(node.expression) && byFactory.has(node.expression.text)) {
        directReference(node)
        return
      }
      if (ts.isPropertyAccessExpression(node.expression) && dispatch.has(node.expression.name.text)) {
        const slot = ['runAfter', 'runAt'].includes(node.expression.name.text) ? 1 : 0
        const argument = node.arguments[slot]
        // ctx.db.query("table") is a table query, not a function reference.
        if (!(node.expression.name.text === 'query' && argument && ts.isStringLiteralLike(argument))) {
          if (!argument || !directReference(argument)) unknown('Unresolved function dispatch edge', node)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return edges
}

export function dispositionResolver(root: string, changedFiles: string[], registrations: ReadonlyMap<string, Registration>) {
  const registeredSources = new Set([...registrations.values()].map(entry => entry.source))
  const changed = new Set(changedFiles.filter(path => isRuntimeChange(path) || registeredSources.has(path)))
  const allChanges = new Set(changedFiles)
  const global = [...changed].find(path => !runtimePath.test(path) || path === 'convex/schema.ts' || path === 'convex/convex.config.ts')
  const edges = new Map<string, Edges>()
  const options: ts.CompilerOptions = {
    allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { '#shared/*': [resolve(root, 'shared/*')], '#server/*': [resolve(root, 'server/*')],
      '~~/*': [resolve(root, '*')], '~/*': [resolve(root, 'app/*')] },
  }
  const resolution = ts.createModuleResolutionCache(root, name => name, options)
  function dependencies(file: string) {
    if (edges.has(file)) return edges.get(file)!
    const path = resolve(root, file)
    const source = readFileSync(path, 'utf8')
    const result = analyseSource(file, source, (specifier) => {
      const target = ts.resolveModuleName(specifier, path, options, ts.sys, resolution).resolvedModule
      if (!target) return
      // A locked package is an immutable dependency. Packages that dispatch
      // into app code are handled as boundaries above or as opaque handlers.
      if (target.isExternalLibraryImport && !isAbsolute(specifier)) return 'npm:locked'
      if (target.resolvedFileName.endsWith('.d.ts') || target.resolvedFileName.endsWith('.d.mts')) return
      const local = relative(root, target.resolvedFileName)
      return local.startsWith('../') ? undefined : local
    }, registrations)
    edges.set(file, result)
    return result
  }
  function affected(entry: Registration): string | undefined {
    // With identical runtime inputs there is no changed target for any edge.
    // This is the only shortcut for opaque or unresolved edges.
    if (!changed.size) return
    if (global) return `shared runtime input changed: ${global}`
    const visited = new Set<string>()
    function walk(file: string): string | undefined {
      if (visited.has(file)) return
      visited.add(file)
      if (allChanges.has(file)) return file
      if (file === 'npm:locked') return
      if (file.startsWith('npm:') || !runtimeSource.test(file)) return `opaque runtime dependency ${file}`
      const { files, unresolved } = dependencies(file)
      if (unresolved.size) return `${file}: ${[...unresolved][0]}`
      for (const dependency of files) {
        const reason = walk(dependency)
        if (reason) return `${file} -> ${reason}`
      }
    }
    const target = 'target' in entry ? registrations.get(entry.target) : undefined
    if ('target' in entry && !target) throw new Error(`Unresolved registered target ${entry.target}`)
    return walk(entry.source) ?? (target && walk(target.source))
  }

  function mayWrite(entry: Registration) {
    const target = 'target' in entry ? registrations.get(entry.target) : entry
    if (target && 'functionKind' in target && target.functionKind !== 'action') return target.functionKind === 'mutation'
    const visited = new Set<string>()
    function walk(path: string): boolean {
      if (visited.has(path) || path === 'npm:locked') return false
      visited.add(path)
      if (path.startsWith('npm:') || !runtimeSource.test(path)) return true
      const result = dependencies(path)
      return result.writes || result.unresolved.size > 0 || [...result.files].some(walk)
    }
    return walk(entry.source) || (target ? walk(target.source) : false)
  }
  return { affected, mayWrite }
}
