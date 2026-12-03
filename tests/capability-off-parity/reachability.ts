import { existsSync, globSync, readFileSync, realpathSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { isAbsolute, relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import type { Registration } from './model'
import type { ServerUnimport } from './nitro-config'
import type { SchemaChanges } from './schema'

const roots = new Set(['api', 'internal', 'components'])
const dispatch = new Set(['query', 'mutation', 'action', 'runQuery', 'runMutation', 'runAction', 'runAfter', 'runAt', 'createFunctionHandle'])
const writeCalls = new Set(['mutation', 'runMutation', 'insert', 'patch', 'replace', 'delete', 'runAfter', 'runAt', 'store', 'cancel'])
const sensitiveProps = new Set([...dispatch, ...writeCalls])
const indirectMethods = new Set(['call', 'apply', 'bind'])
const reflectMethods = new Set(['apply', 'get'])
const dynamicCode = new Set(['eval', 'Function', 'require', 'createRequire', 'importScripts'])
const dynamicNetwork = new Set(['fetch', '$fetch', 'XMLHttpRequest', 'WebSocket'])
const dbTableMethods = new Set(['query', 'insert', 'get', 'patch', 'replace', 'delete'])
const indexMethods = new Set(['withIndex', 'withSearchIndex', 'withVectorIndex'])
const unconditionalWriteMethods = new Set(['mutation', 'runMutation', 'insert', 'patch', 'runAfter', 'runAt'])
const writeHttpMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const pureConstructors = new Set(['Set', 'Map', 'RegExp', 'URL', 'TextEncoder', 'TextDecoder'])
const pureCallees = new Set([
  'Symbol', 'query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction', 'httpAction',
  'defineTeachingRead', 'disclosureLiterals', 'createClient', 'defineEventHandler', 'defineLearnV2Handler',
])
const builtin = new Set(builtinModules.flatMap(name => [name, `node:${name}`]))
const runtimeSource = /\.[cm]?[jt]sx?$/u
const runtimePath = /^(?:convex|server|shared|app)\/|^docs\/.*\.json$/u
const docOnlyPath = /^docs\/.*\.(?:md|mdx|txt|png|jpg|jpeg|gif|webp|svg|html|pdf)$/iu
const globalFiles = new Set(['convex/convex.config.ts', 'convex/auth.config.ts', 'server/auth.config.ts'])
const globalPrefixes = ['server/plugins/', 'server/modules/']
const dependencyFilePattern = /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc)$|^patches\//u

export function isRuntimeChange(file: string) {
  // Only paths whose role is known to be outside the application are ignored.
  return !/^(?:tests\/|e2e\/|scripts\/|\.github\/|\.agents\/|\.claude\/|\.gitleaks\.toml$|AGENTS\.md$)/u.test(file)
    && !docOnlyPath.test(file)
    && !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)
    && !/^vitest[.\w-]*\.ts$/u.test(file)
}

export type EdgeTarget = { file: string, symbol: string }

export type Edges = {
  files: Set<string>
  targets: EdgeTarget[]
  unresolved: Set<string>
  writes: boolean
  tables: Set<string>
  indexes: Set<string>
  dynamicTables: boolean
}

export type DispositionOptions = {
  unimport?: ServerUnimport
  nitroRuntime?: string
  schemaChanges?: SchemaChanges
  baseRegistrations?: ReadonlyMap<string, Registration>
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)
    || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression
  }
  return current
}

function unwrapParent(node: ts.Node): { child: ts.Node, parent: ts.Node | undefined } {
  let child = node
  while (child.parent) {
    const parent = child.parent
    if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)
      || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isAwaitExpression(parent)) {
      child = parent
      continue
    }
    if (ts.isConditionalExpression(parent) && (parent.whenTrue === child || parent.whenFalse === child)) {
      child = parent
      continue
    }
    if (ts.isBinaryExpression(parent) && [
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(parent.operatorToken.kind)) {
      child = parent
      continue
    }
    break
  }
  return { child, parent: child.parent }
}

function isStoredOrPassedOrCalled(node: ts.ElementAccessExpression) {
  const { child, parent } = unwrapParent(node)
  if (!parent) return false
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return true
  if (ts.isVariableDeclaration(parent) && parent.initializer === child) return true
  if (ts.isBinaryExpression(parent) && parent.right === child && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return true
  if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === child)) return true
  if (ts.isPropertyAssignment(parent) && parent.initializer === child) return true
  if (ts.isArrayLiteralExpression(parent)) return true
  if (ts.isPropertyAccessExpression(parent) && parent.expression === child && indirectMethods.has(parent.name.text)) return true
  return false
}

function isNamedReceiver(expr: ts.Expression, names: ReadonlySet<string>, allowBareIdentifier: boolean) {
  const inner = unwrapExpression(expr)
  if (ts.isPropertyAccessExpression(inner) && names.has(inner.name.text)) return true
  return allowBareIdentifier && ts.isIdentifier(inner) && names.has(inner.text)
}

const dbNames = new Set(['db'])
const dbOrStorageNames = new Set(['db', 'storage'])
const storageNames = new Set(['storage'])
const schedulerNames = new Set(['scheduler'])

function bindingKey(node: ts.BindingElement): { key?: string, computedDynamic?: boolean } {
  if (node.propertyName) {
    if (ts.isIdentifier(node.propertyName) || ts.isStringLiteralLike(node.propertyName)) {
      return { key: node.propertyName.text }
    }
    if (ts.isComputedPropertyName(node.propertyName)) {
      if (ts.isStringLiteralLike(node.propertyName.expression)) {
        return { key: node.propertyName.expression.text }
      }
      return { computedDynamic: true }
    }
    return {}
  }
  return ts.isIdentifier(node.name) ? { key: node.name.text } : {}
}

function collectTypeTables(node: ts.Node, tables: Set<string>) {
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)
    && (node.typeName.text === 'Id' || node.typeName.text === 'Doc')) {
    const first = node.typeArguments?.[0]
    if (first && ts.isLiteralTypeNode(first) && ts.isStringLiteral(first.literal)) {
      tables.add(first.literal.text)
    }
  }
  ts.forEachChild(node, child => collectTypeTables(child, tables))
}

function collectBoundNames(name: ts.BindingName, out: string[]) {
  if (ts.isIdentifier(name)) {
    out.push(name.text)
    return
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) collectBoundNames(element.name, out)
  }
}

function hasExportModifier(node: ts.Node) {
  return ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword))
}

function hasDefaultModifier(node: ts.Node) {
  return ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword))
}

function isPureExpression(node: ts.Expression): boolean {
  const expr = unwrapExpression(node)
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) || ts.isBigIntLiteral(expr)
    || ts.isRegularExpressionLiteral(expr) || ts.isIdentifier(expr)
    || expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword
    || expr.kind === ts.SyntaxKind.NullKeyword || expr.kind === ts.SyntaxKind.UndefinedKeyword
    || ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) || ts.isClassExpression(expr)) {
    return true
  }
  if (ts.isPrefixUnaryExpression(expr)) return isPureExpression(expr.operand)
  if (ts.isBinaryExpression(expr)) return isPureExpression(expr.left) && isPureExpression(expr.right)
  if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(span => isPureExpression(span.expression))
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.every(el => ts.isSpreadElement(el) ? isPureExpression(el.expression) : isPureExpression(el))
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.every((prop) => {
      if (ts.isPropertyAssignment(prop)) return isPureExpression(prop.initializer)
      if (ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop) || ts.isAccessor(prop)) return true
      if (ts.isSpreadAssignment(prop)) return isPureExpression(prop.expression)
      return false
    })
  }
  if (ts.isPropertyAccessExpression(expr)) return isPureExpression(expr.expression)
  if (ts.isNewExpression(expr)) {
    return ts.isIdentifier(expr.expression) && pureConstructors.has(expr.expression.text)
      && (expr.arguments ?? []).every(isPureExpression)
  }
  if (ts.isCallExpression(expr)) {
    const callee = unwrapExpression(expr.expression)
    if (ts.isIdentifier(callee) && pureCallees.has(callee.text)) return true
    if (ts.isPropertyAccessExpression(callee)) {
      const root = unwrapExpression(callee.expression)
      if (ts.isIdentifier(root) && (root.text === 'v' || root.text === 'z')) return true
      if (ts.isIdentifier(root) && (root.text === 'Object' || root.text === 'Array')) {
        return ['freeze', 'fromEntries', 'keys', 'values', 'entries', 'from'].includes(callee.name.text)
          && expr.arguments.every(isPureExpression)
      }
      if (['map', 'filter', 'flatMap', 'join', 'trim', 'split', 'slice', 'concat', 'replace'].includes(callee.name.text)) {
        return isPureExpression(callee.expression) && expr.arguments.every(isPureExpression)
      }
    }
  }
  return false
}

function isPureSymbolDeclaration(node: ts.VariableDeclaration) {
  if (!ts.isIdentifier(node.name) || !node.initializer) return false
  const init = unwrapExpression(node.initializer)
  return ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'Symbol'
}

function isIdentifierReference(node: ts.Identifier): boolean {
  const parent = node.parent
  if (!parent) return false
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false
  if (ts.isMethodDeclaration(parent) && parent.name === node) return false
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return false
  if (ts.isGetAccessorDeclaration(parent) && parent.name === node) return false
  if (ts.isSetAccessorDeclaration(parent) && parent.name === node) return false
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false
  if (ts.isClassDeclaration(parent) && parent.name === node) return false
  if (ts.isEnumDeclaration(parent) && parent.name === node) return false
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false
  if (ts.isParameter(parent) && parent.name === node) return false
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return false
  if (ts.isExportSpecifier(parent)) return false
  if (ts.isLabeledStatement(parent) && parent.label === node) return false
  return true
}

function isStringEqualityCheck(node: ts.PropertyAccessExpression) {
  const { child, parent } = unwrapParent(node)
  if (!parent || !ts.isBinaryExpression(parent)) return false
  if (![
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ].includes(parent.operatorToken.kind)) return false
  const other = parent.left === child ? parent.right : parent.left
  return ts.isStringLiteralLike(unwrapExpression(other))
}

function isConvexQueryDefinitionArg(node: ts.PropertyAccessExpression) {
  if (node.name.text !== 'query') return false
  const parent = node.parent
  return ts.isCallExpression(parent) && parent.arguments[0] === node
    && ts.isIdentifier(parent.expression)
    && (parent.expression.text === 'query' || parent.expression.text === 'internalQuery')
}

function enclosingProxyGetTrap(node: ts.Node): { targetParam: string, propParam: string, body: ts.Node } | undefined {
  let current: ts.Node | undefined = node.parent
  while (current) {
    let fn: ts.FunctionLikeDeclarationBase | undefined
    let propName: string | undefined
    if (ts.isMethodDeclaration(current) && ts.isIdentifier(current.name)) {
      fn = current
      propName = current.name.text
    } else if (ts.isPropertyAssignment(current) && ts.isIdentifier(current.name)
      && (ts.isArrowFunction(current.initializer) || ts.isFunctionExpression(current.initializer))) {
      fn = current.initializer
      propName = current.name.text
    }
    if (fn && propName === 'get' && ts.isObjectLiteralExpression(current.parent)
      && ts.isNewExpression(current.parent.parent)
      && ts.isIdentifier(current.parent.parent.expression)
      && current.parent.parent.expression.text === 'Proxy') {
      const [p0, p1] = fn.parameters
      if (p0 && p1 && ts.isIdentifier(p0.name) && ts.isIdentifier(p1.name) && fn.body) {
        return { targetParam: p0.name.text, propParam: p1.name.text, body: fn.body }
      }
    }
    current = current.parent
  }
}

function isProxyForwardedReflectGet(call: ts.CallExpression, trap: { targetParam: string, propParam: string }) {
  if (call.arguments.length !== 2) return false
  const arg0 = unwrapExpression(call.arguments[0]!)
  const arg1 = unwrapExpression(call.arguments[1]!)
  return ts.isIdentifier(arg0) && arg0.text === trap.targetParam
    && ts.isIdentifier(arg1) && arg1.text === trap.propParam
}

function isTransparentProxyReflectCall(node: ts.PropertyAccessExpression, localSymbols: ReadonlySet<string>) {
  if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) return false
  const call = node.parent
  const name = node.name.text
  if (name === 'get' && call.arguments.length === 2) {
    const keyArg = unwrapExpression(call.arguments[1]!)
    if (ts.isIdentifier(keyArg) && localSymbols.has(keyArg.text)) return true
  }
  const trap = enclosingProxyGetTrap(node)
  if (!trap) return false
  if (name === 'get') return isProxyForwardedReflectGet(call, trap)
  if (name === 'apply' && call.arguments.length === 3) {
    const fnArg = unwrapExpression(call.arguments[0]!)
    const thisArg = unwrapExpression(call.arguments[1]!)
    if (!ts.isIdentifier(thisArg) || thisArg.text !== trap.targetParam) return false
    if (ts.isCallExpression(fnArg) && ts.isPropertyAccessExpression(fnArg.expression)
      && ts.isIdentifier(unwrapExpression(fnArg.expression.expression))
      && (unwrapExpression(fnArg.expression.expression) as ts.Identifier).text === 'Reflect'
      && fnArg.expression.name.text === 'get' && isProxyForwardedReflectGet(fnArg, trap)) {
      return true
    }
    if (ts.isIdentifier(fnArg) && ts.isBlock(trap.body)) {
      for (const stmt of trap.body.statements) {
        if (!ts.isVariableStatement(stmt) || (stmt.declarationList.flags & ts.NodeFlags.Const) === 0) continue
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === fnArg.text && decl.initializer) {
            const init = unwrapExpression(decl.initializer)
            if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)
              && ts.isIdentifier(unwrapExpression(init.expression.expression))
              && (unwrapExpression(init.expression.expression) as ts.Identifier).text === 'Reflect'
              && init.expression.name.text === 'get' && isProxyForwardedReflectGet(init, trap)) {
              return true
            }
          }
        }
      }
    }
  }
  return false
}

type ExportBinding =
  | { kind: 'local', names: string[], node: ts.Node }
  | { kind: 'reexport', specifier: string, imported: string, node: ts.Node }

type ImportBinding = {
  specifier: string
  imported: string
  node: ts.Node
}

type ParsedModule = {
  file: ts.SourceFile
  localSymbols: Set<string>
  generatedBindings: Set<string>
  byFactory: Set<string>
  localDecls: Map<string, ts.Node[]>
  imports: Map<string, ImportBinding>
  exports: Map<string, ExportBinding>
  wildcardReexports: Array<{ specifier: string, node: ts.Node }>
  sideEffects: ts.Node[]
  headerUnresolved: Array<{ label: string, node: ts.Node, mayWrite: boolean }>
}

function parseModule(path: string, source: string): ParsedModule {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const localSymbols = new Set<string>()
  const generatedBindings = new Set<string>()
  const byFactory = new Set<string>()
  const localDecls = new Map<string, ts.Node[]>()
  const imports = new Map<string, ImportBinding>()
  const exports = new Map<string, ExportBinding>()
  const wildcardReexports: Array<{ specifier: string, node: ts.Node }> = []
  const sideEffects: ts.Node[] = []
  const headerUnresolved: Array<{ label: string, node: ts.Node, mayWrite: boolean }> = []

  const addLocal = (name: string, node: ts.Node) => {
    const list = localDecls.get(name) ?? []
    list.push(node)
    localDecls.set(name, list)
  }

  for (const statement of file.statements) {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) continue
    if (ts.isImportDeclaration(statement)) {
      if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue
      const specifier = statement.moduleSpecifier.text
      const clause = statement.importClause
      if (!clause) {
        sideEffects.push(statement)
        continue
      }
      if (clause.name) {
        imports.set(clause.name.text, { specifier, imported: 'default', node: statement })
      }
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) {
        imports.set(bindings.name.text, { specifier, imported: '*', node: statement })
      }
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue
          const imported = (element.propertyName ?? element.name).text
          imports.set(element.name.text, { specifier, imported, node: statement })
          if (specifier === 'convex/server' && imported === 'makeFunctionReference') {
            byFactory.add(element.name.text)
          }
        }
      }
      if (/_generated\/api(?:\.[cm]?[jt]s)?$/u.test(specifier)) {
        if (!bindings || !ts.isNamedImports(bindings) || clause.name) {
          headerUnresolved.push({ label: 'Unresolved generated API import', node: statement, mayWrite: true })
        }
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            if (element.isTypeOnly) continue
            if ((element.propertyName && element.propertyName.text !== element.name.text) || !roots.has(element.name.text)) {
              headerUnresolved.push({ label: 'Unresolved generated API alias', node: element, mayWrite: true })
            }
            generatedBindings.add(element.name.text)
          }
        }
      }
      continue
    }
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue
      const specifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined
      if (!statement.exportClause) {
        if (specifier) wildcardReexports.push({ specifier, node: statement })
      } else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (element.isTypeOnly) continue
          const exported = element.name.text
          const local = (element.propertyName ?? element.name).text
          if (specifier) {
            exports.set(exported, { kind: 'reexport', specifier, imported: local, node: statement })
          } else {
            exports.set(exported, { kind: 'local', names: [local], node: element })
          }
        }
      } else if (ts.isNamespaceExport(statement.exportClause) && specifier) {
        exports.set(statement.exportClause.name.text, { kind: 'reexport', specifier, imported: '*', node: statement })
      }
      continue
    }
    if (ts.isExportAssignment(statement)) {
      exports.set('default', { kind: 'local', names: [], node: statement })
      continue
    }
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.name) {
        addLocal(statement.name.text, statement)
        if (hasExportModifier(statement)) {
          exports.set(hasDefaultModifier(statement) ? 'default' : statement.name.text, { kind: 'local', names: [statement.name.text], node: statement })
        }
      } else if (hasDefaultModifier(statement)) {
        exports.set('default', { kind: 'local', names: [], node: statement })
      }
      continue
    }
    if (ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) {
      if (statement.name) {
        addLocal(statement.name.text, statement)
        if (hasExportModifier(statement)) {
          exports.set(hasDefaultModifier(statement) ? 'default' : statement.name.text, { kind: 'local', names: [statement.name.text], node: statement })
        }
      } else if (hasDefaultModifier(statement)) {
        exports.set('default', { kind: 'local', names: [], node: statement })
      }
      continue
    }
    if (ts.isVariableStatement(statement)) {
      const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
      const exported = hasExportModifier(statement)
      for (const declaration of statement.declarationList.declarations) {
        const names: string[] = []
        collectBoundNames(declaration.name, names)
        if (isConst && isPureSymbolDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
          localSymbols.add(declaration.name.text)
        }
        for (const name of names) {
          addLocal(name, declaration)
          if (exported) exports.set(name, { kind: 'local', names: [name], node: declaration })
        }
        if (declaration.initializer && !isPureExpression(declaration.initializer)) {
          sideEffects.push(declaration)
        }
      }
      continue
    }
    sideEffects.push(statement)
  }

  return { file, localSymbols, generatedBindings, byFactory, localDecls, imports, exports, wildcardReexports, sideEffects, headerUnresolved }
}

function analyseParsedModule(
  parsed: ParsedModule,
  symbol: string,
  load: (specifier: string) => string | undefined,
  registrations: ReadonlyMap<string, Registration>,
): Edges {
  const { file, localSymbols, generatedBindings, byFactory, localDecls, imports, exports: moduleExports, wildcardReexports, sideEffects, headerUnresolved } = parsed
  const edges: Edges = { files: new Set(), targets: [], unresolved: new Set(), writes: false, tables: new Set(), indexes: new Set(), dynamicTables: false }
  const seenTargets = new Set<string>()
  const addTarget = (targetFile: string, targetSymbol: string) => {
    edges.files.add(targetFile)
    const key = `${targetFile}::${targetSymbol}`
    if (seenTargets.has(key)) return
    seenTargets.add(key)
    edges.targets.push({ file: targetFile, symbol: targetSymbol })
  }
  const unknown = (label: string, node: ts.Node, mayWrite = false) => {
    edges.unresolved.add(`${label} at line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
    if (mayWrite) edges.writes = true
  }
  function dependency(specifier: string, targetSymbol: string, node: ts.Node) {
    const found = load(specifier)
    if (found) addTarget(found, targetSymbol)
    else if (!builtin.has(specifier)) unknown(`Unresolved import ${specifier}`, node, true)
  }

  for (const item of headerUnresolved) unknown(item.label, item.node, item.mayWrite)

  // Determine the subset of AST root nodes reachable from `symbol` (or whole file for '*').
  let rootsToAnalyse: ts.Node[]
  if (symbol === '*') {
    rootsToAnalyse = [file]
  } else {
    const exp = moduleExports.get(symbol)
    if (!exp) {
      if (wildcardReexports.length) {
        for (const reexport of wildcardReexports) dependency(reexport.specifier, symbol, reexport.node)
        rootsToAnalyse = [...sideEffects]
      } else {
        rootsToAnalyse = [file]
      }
    } else if (exp.kind === 'reexport') {
      dependency(exp.specifier, exp.imported, exp.node)
      rootsToAnalyse = [...sideEffects]
    } else {
      const worklist: ts.Node[] = [exp.node, ...sideEffects]
      const visitedLocal = new Set<string>(exp.names)
      const collected = new Set<ts.Node>()
      const visitedImports = new Set<string>()
      const scanRefs = (node: ts.Node) => {
        if (ts.isTypeNode(node)) {
          collectTypeTables(node, edges.tables)
          return
        }
        if (ts.isIdentifier(node) && isIdentifierReference(node)) {
          const name = node.text
          if (localDecls.has(name) && !visitedLocal.has(name)) {
            visitedLocal.add(name)
            for (const decl of localDecls.get(name)!) worklist.push(decl)
          } else if (imports.has(name) && !visitedImports.has(name)) {
            visitedImports.add(name)
            const imp = imports.get(name)!
            dependency(imp.specifier, imp.imported, imp.node)
          }
        }
        ts.forEachChild(node, scanRefs)
      }
      for (const name of exp.names) {
        if (localDecls.has(name)) {
          for (const decl of localDecls.get(name)!) worklist.push(decl)
        } else if (imports.has(name) && !visitedImports.has(name)) {
          visitedImports.add(name)
          const imp = imports.get(name)!
          dependency(imp.specifier, imp.imported, imp.node)
        }
      }
      while (worklist.length) {
        const next = worklist.pop()!
        if (collected.has(next)) continue
        collected.add(next)
        scanRefs(next)
      }
      rootsToAnalyse = [...collected]
    }
  }

  function reference(id: string, node: ts.Node) {
    const target = registrations.get(id)
    if (target) {
      const targetSymbol = 'path' in target ? (target.path.split(':')[1] ?? '*') : '*'
      addTarget(target.source, targetSymbol)
      if ('functionKind' in target && target.functionKind === 'mutation') edges.writes = true
    } else unknown(`Unresolved function target ${id}`, node, true)
  }

  function directReference(node: ts.Expression, factory = true): boolean {
    if (factory && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && byFactory.has(node.expression.text)) {
      const argument = node.arguments[0]
      if (!argument || !ts.isStringLiteralLike(argument) || !/^[\w./-]+(?::[\w$-]+)?$/u.test(argument.text)) {
        unknown('Unresolved function reference factory', node, true)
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
      unknown('Unresolved generated API reference', node, true)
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
    if (ts.isTypeNode(node)) {
      collectTypeTables(node, edges.tables)
      return
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier
      if (specifier && ts.isStringLiteral(specifier) &&
        !(ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly)) {
        dependency(specifier.text, '*', node)
      }
      return
    }
    if (ts.isImportEqualsDeclaration(node)) unknown('Unresolved import-equals dispatch', node, true)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0]
      if (argument && ts.isStringLiteralLike(argument)) dependency(argument.text, '*', node)
      else unknown('Unresolved dynamic import', node, true)
    }
    if (ts.isIdentifier(node)) {
      if (dynamicCode.has(node.text)) unknown(`Unresolved runtime dispatch ${node.text}`, node, true)
      else if (dynamicNetwork.has(node.text)) unknown(`Unresolved runtime dispatch ${node.text}`, node, false)
    }
    if (ts.isIdentifier(node) && generatedBindings.has(node.text)) {
      let expression: ts.Expression = node
      while (ts.isPropertyAccessExpression(expression.parent) && expression.parent.expression === expression) {
        expression = expression.parent
      }
      if (!directReference(expression, false)) unknown('Unresolved generated API reference', expression, true)
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const { key, computedDynamic } = bindingKey(node)
      if (computedDynamic) {
        unknown('Unresolved computed destructuring', node, true)
      } else if (key && sensitiveProps.has(key)) {
        unknown(`Unresolved destructured dispatch/write property ${key}`, node, true)
      } else if (key && reflectMethods.has(key) && ts.isVariableDeclaration(node.parent.parent)
        && node.parent.parent.initializer && ts.isIdentifier(unwrapExpression(node.parent.parent.initializer))
        && (unwrapExpression(node.parent.parent.initializer) as ts.Identifier).text === 'Reflect') {
        unknown(`Unresolved destructured Reflect.${key}`, node, true)
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isObjectLiteralExpression(node.left)) {
      for (const property of node.left.properties) {
        if (ts.isShorthandPropertyAssignment(property) && sensitiveProps.has(property.name.text)) {
          unknown(`Unresolved destructured dispatch/write property ${property.name.text}`, property, true)
        } else if (ts.isPropertyAssignment(property)) {
          if (ts.isComputedPropertyName(property.name)) {
            if (ts.isStringLiteralLike(property.name.expression)) {
              if (sensitiveProps.has(property.name.expression.text)) {
                unknown(`Unresolved destructured dispatch/write property ${property.name.expression.text}`, property, true)
              }
            } else {
              unknown('Unresolved computed destructuring', property, true)
            }
          } else if ((ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))
            && sensitiveProps.has(property.name.text)) {
            unknown(`Unresolved destructured dispatch/write property ${property.name.text}`, property, true)
          }
        }
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text
      const receiver = unwrapExpression(node.expression)
      if (ts.isIdentifier(receiver) && receiver.text === 'Reflect' && reflectMethods.has(name)) {
        if (!isTransparentProxyReflectCall(node, localSymbols)) {
          unknown(`Unresolved Reflect.${name} dispatch`, node, true)
        }
      }
      if (indirectMethods.has(name) && (
        (ts.isPropertyAccessExpression(receiver) && sensitiveProps.has(receiver.name.text))
        || ts.isElementAccessExpression(receiver)
      )) {
        unknown(`Unresolved indirect .${name} dispatch`, node, true)
      }
      if (sensitiveProps.has(name)) {
        const isDirectCallee = ts.isCallExpression(node.parent) && node.parent.expression === node
        const isTypeOfOnly = ts.isTypeOfExpression(node.parent)
        const isSafeCompare = isStringEqualityCheck(node)
        const isQueryDef = isConvexQueryDefinitionArg(node)
        if (!isDirectCallee && !isTypeOfOnly && !isSafeCompare && !isQueryDef) {
          unknown(`Unresolved aliased dispatch/write property ${name}`, node, true)
        }
      }
    }
    if (ts.isElementAccessExpression(node)) {
      if (ts.isStringLiteralLike(node.argumentExpression)) {
        const key = node.argumentExpression.text
        const receiver = unwrapExpression(node.expression)
        if (sensitiveProps.has(key) || (ts.isIdentifier(receiver) && receiver.text === 'Reflect' && reflectMethods.has(key))) {
          unknown('Unresolved computed dispatch/write edge', node, true)
        }
      } else if (!ts.isNumericLiteral(node.argumentExpression) && isStoredOrPassedOrCalled(node)) {
        unknown('Unresolved computed dispatch edge', node, true)
      }
    }
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && byFactory.has(node.expression.text)) {
        directReference(node)
        return
      }
      if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text
        const receiver = node.expression.expression
        if (dbTableMethods.has(method) && isNamedReceiver(receiver, dbNames, true)) {
          const tableArg = node.arguments[0]
          if (tableArg && ts.isStringLiteralLike(tableArg)) edges.tables.add(tableArg.text)
          else if (method === 'query' || method === 'insert') edges.dynamicTables = true
        }
        if (method === 'id' && ts.isIdentifier(unwrapExpression(receiver)) && (unwrapExpression(receiver) as ts.Identifier).text === 'v') {
          const tableArg = node.arguments[0]
          if (tableArg && ts.isStringLiteralLike(tableArg)) edges.tables.add(tableArg.text)
          else edges.dynamicTables = true
        }
        if (indexMethods.has(method)) {
          const indexArg = node.arguments[0]
          if (indexArg && ts.isStringLiteralLike(indexArg)) edges.indexes.add(indexArg.text)
          else edges.dynamicTables = true
        }
        if (unconditionalWriteMethods.has(method)
          || (method === 'replace' && isNamedReceiver(receiver, dbNames, true))
          || (method === 'delete' && isNamedReceiver(receiver, dbOrStorageNames, true))
          || (method === 'store' && isNamedReceiver(receiver, storageNames, true))
          || (method === 'cancel' && isNamedReceiver(receiver, schedulerNames, true))) {
          edges.writes = true
        }
        if (dispatch.has(method)) {
          const slot = ['runAfter', 'runAt'].includes(method) ? 1 : 0
          const argument = node.arguments[slot]
          // ctx.db.query(...) is a database table query, not a function reference.
          const isDbTableQuery = method === 'query' && (
            isNamedReceiver(receiver, dbNames, false) || (!!argument && ts.isStringLiteralLike(argument))
          )
          if (!isDbTableQuery) {
            if (!argument || !directReference(argument)) unknown('Unresolved function dispatch edge', node, true)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  for (const rootNode of rootsToAnalyse) visit(rootNode)
  return edges
}

export function analyseSource(path: string, source: string, load: (specifier: string) => string | undefined,
  registrations: ReadonlyMap<string, Registration>): Edges {
  return analyseParsedModule(parseModule(path, source), '*', load, registrations)
}

function isKnownReadOnlyFrameworkSource(source: string) {
  return source === 'npm:@nuxt/nitro-server/dist/runtime/handlers/renderer'
    || source === 'virtual:#internal/nuxt/island-renderer.mjs'
    || source === 'npm:@onmax/nuxt-better-auth/dist/runtime/server/api/auth/[...all]'
    || source === 'npm:@nuxtjs/mdc/dist/runtime/highlighter/event-handler'
    || source === 'npm:@nuxt/nitro-server/dist/runtime/plugins/route-rules'
    || source === 'npm:@nuxt/nitro-server/dist/runtime/handlers/error'
    || source === 'npm:nitropack/dist/runtime/internal/error/prod'
}

function entryExportSymbol(entry: Registration): string {
  if ('path' in entry) return entry.path.split(':')[1] ?? '*'
  if (entry.kind === 'nitro' || entry.kind === 'middleware') return 'default'
  return '*'
}

export async function dispositionResolver(
  rootDir: string,
  changedFiles: string[],
  registrations: ReadonlyMap<string, Registration>,
  resolverOptions?: DispositionOptions,
) {
  const root = existsSync(rootDir) ? realpathSync(rootDir) : rootDir
  const registeredSources = new Set([...registrations.values()].map(entry => entry.source))
  const changed = new Set(changedFiles.filter(path => isRuntimeChange(path) || registeredSources.has(path)))
  const allChanges = new Set(changedFiles)
  const schemaChanges = resolverOptions?.schemaChanges
  const schemaAdditive = Boolean(schemaChanges?.additive)
  const schemaEdited = changed.has('convex/schema.ts')
  const global = [...changed].find((path) => {
    if (path === 'convex/schema.ts') return !schemaAdditive
    if (!runtimePath.test(path)) return true
    if (globalFiles.has(path)) return true
    return globalPrefixes.some(prefix => path.startsWith(prefix))
  })
  const parsedModules = new Map<string, ParsedModule>()
  const edges = new Map<string, Edges>()
  const injectedSources = new Map<string, string>()
  const nitroRuntime = resolverOptions?.nitroRuntime
  const unimport = resolverOptions?.unimport
  const baseRegistrations = resolverOptions?.baseRegistrations
  const options: ts.CompilerOptions = {
    allowJs: true,
    resolveJsonModule: true,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: {
      '#shared/*': [resolve(root, 'shared/*')],
      '#server/*': [resolve(root, 'server/*')],
      '~~/*': [resolve(root, '*')],
      '~/*': [resolve(root, 'app/*')],
    },
  }
  const resolution = ts.createModuleResolutionCache(root, name => name, options)

  function resolveDependency(file: string, path: string, specifier: string): string | undefined {
    let target = ts.resolveModuleName(specifier, path, options, ts.sys, resolution).resolvedModule
    if (!target && file.startsWith('server/') && !specifier.startsWith('.') && !isAbsolute(specifier) && nitroRuntime) {
      target = ts.resolveModuleName(specifier, nitroRuntime, options, ts.sys, resolution).resolvedModule
    }
    if (!target) return
    // A locked package is an immutable dependency. Packages that dispatch
    // into app code are handled as boundaries above or as opaque handlers.
    if (target.isExternalLibraryImport || target.resolvedFileName.includes('/node_modules/')) return 'npm:locked'
    let resolved = target.resolvedFileName
    if (/\.d\.[cm]?ts$/u.test(resolved)) {
      const sibling = resolved.replace(/\.d\.([cm]?)ts$/u, '.$1js')
      if (!existsSync(sibling)) return
      resolved = sibling
    }
    const local = relative(root, resolved)
    return local.startsWith('../') ? undefined : local
  }

  function dependencies(file: string, symbol = '*'): Edges {
    const key = `${file}::${symbol}`
    if (edges.has(key)) return edges.get(key)!
    if (file.startsWith('server/') && !injectedSources.has(file)) {
      const failClosed: Edges = {
        files: new Set(),
        targets: [],
        unresolved: new Set([unimport ? `Unprepared server auto-imports for ${file}` : 'Nitro unimport auto-import map is unavailable']),
        writes: true,
        tables: new Set(),
        indexes: new Set(),
        dynamicTables: false,
      }
      edges.set(key, failClosed)
      return failClosed
    }
    const path = resolve(root, file)
    let parsed = parsedModules.get(file)
    if (!parsed) {
      const source = injectedSources.get(file) ?? readFileSync(path, 'utf8')
      parsed = parseModule(file, source)
      parsedModules.set(file, parsed)
    }
    const result = analyseParsedModule(parsed, symbol, specifier => resolveDependency(file, path, specifier), registrations)
    edges.set(key, result)
    return result
  }

  async function prepareServerFile(file: string) {
    if (!unimport || !file.startsWith('server/') || !runtimeSource.test(file) || injectedSources.has(file)) return
    const path = resolve(root, file)
    if (!existsSync(path)) return
    const raw = readFileSync(path, 'utf8')
    const { code } = await unimport.injectImports(raw)
    injectedSources.set(file, code)
  }

  if (unimport) {
    const serverEntries = new Set<string>()
    for (const entry of registrations.values()) {
      if (entry.source.startsWith('server/')) serverEntries.add(entry.source)
    }
    const serverDir = resolve(root, 'server')
    if (existsSync(serverDir)) {
      for (const file of globSync('server/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}', { cwd: root })) {
        if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)) serverEntries.add(file)
      }
    }
    for (const file of serverEntries) {
      await prepareServerFile(file)
    }
  }

  function lockedFrameworkAffected(source: string): { known: boolean, reason?: string } {
    const matchingChange = (predicate: (path: string) => boolean) => [...changed].find(predicate)
    const isManifestOrConfig = (path: string) => path === 'nuxt.config.ts' || dependencyFilePattern.test(path)

    if (source === 'npm:@nuxt/nitro-server/dist/runtime/handlers/renderer'
      || source === 'virtual:#internal/nuxt/island-renderer.mjs') {
      const hit = matchingChange(path => path.startsWith('app/') || isManifestOrConfig(path))
      return { known: true, reason: hit ? `${source} -> ${hit}` : undefined }
    }
    if (source === 'npm:@onmax/nuxt-better-auth/dist/runtime/server/api/auth/[...all]') {
      const inputs = new Set(['convex/auth.ts', 'convex/auth.config.ts', 'server/auth.config.ts', 'server/middleware/auth-proxy.ts'])
      const hit = matchingChange(path => inputs.has(path) || isManifestOrConfig(path))
      return { known: true, reason: hit ? `${source} -> ${hit}` : undefined }
    }
    if (source === 'npm:@nuxtjs/mdc/dist/runtime/highlighter/event-handler'
      || source === 'npm:@nuxt/nitro-server/dist/runtime/plugins/route-rules'
      || source === 'npm:@nuxt/nitro-server/dist/runtime/handlers/error'
      || source === 'npm:nitropack/dist/runtime/internal/error/prod') {
      const hit = matchingChange(isManifestOrConfig)
      return { known: true, reason: hit ? `${source} -> ${hit}` : undefined }
    }
    if (source.startsWith('npm:@convex-dev/better-auth/src/component/')) {
      const inputs = new Set(['convex/convex.config.ts', 'convex/auth.ts', 'convex/auth.config.ts'])
      const hit = matchingChange(path => inputs.has(path) || dependencyFilePattern.test(path))
      if (hit) return { known: true, reason: `${source} -> ${hit}` }
      if (schemaEdited && schemaChanges?.components.has('betterAuth')) {
        return { known: true, reason: `${source} -> component schema changed: betterAuth` }
      }
      return { known: true }
    }
    return { known: false }
  }

  function schemaImpact(file: string, parsed: Edges): string | undefined {
    if (!schemaEdited || !schemaChanges || !schemaChanges.additive) return
    if (!schemaChanges.tables.size && !schemaChanges.indexes.size) return
    for (const table of parsed.tables) {
      if (schemaChanges.tables.has(table)) return `${file} (additive schema change touches table ${table})`
    }
    for (const index of parsed.indexes) {
      if (schemaChanges.indexes.has(index)) return `${file} (additive schema change touches index ${index})`
    }
    if (parsed.dynamicTables) return `${file} (dynamic table access under additive schema change)`
  }

  function affected(entry: Registration): string | undefined {
    // With identical runtime inputs there is no changed target for any edge.
    // This is the only shortcut for opaque or unresolved edges.
    if (!changed.size) return
    if (global) return `shared runtime input changed: ${global}`
    const locked = lockedFrameworkAffected(entry.source)
    if (locked.known) return locked.reason

    const target = 'target' in entry ? registrations.get(entry.target) : undefined
    if ('target' in entry && !target) throw new Error(`Unresolved registered target ${entry.target}`)
    if (target) {
      const targetLocked = lockedFrameworkAffected(target.source)
      if (targetLocked.known) return targetLocked.reason
    }

    function walkDirect(file: string, symbol: string, visited: Set<string>): string | undefined {
      const key = `${file}::${symbol}`
      if (visited.has(key)) return
      visited.add(key)
      if (allChanges.has(file)) return file
      if (file === 'npm:locked' || file.endsWith('.json')) return
      const lockedFile = lockedFrameworkAffected(file)
      if (lockedFile.known) return lockedFile.reason
      if (file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file)) return
      const parsed = dependencies(file, symbol)
      const schemaReason = schemaImpact(file, parsed)
      if (schemaReason) return schemaReason
      for (const next of parsed.targets) {
        const reason = walkDirect(next.file, next.symbol, visited)
        if (reason) return `${file} -> ${reason}`
      }
    }

    function walkUnresolved(file: string, symbol: string, visited: Set<string>): string | undefined {
      const key = `${file}::${symbol}`
      if (visited.has(key)) return
      visited.add(key)
      if (file === 'npm:locked' || file.endsWith('.json')) return
      if (lockedFrameworkAffected(file).known) return
      if (file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file)) {
        return `opaque runtime dependency ${file}`
      }
      const parsed = dependencies(file, symbol)
      if (parsed.unresolved.size) return `${file}: ${[...parsed.unresolved][0]}`
      for (const next of parsed.targets) {
        const reason = walkUnresolved(next.file, next.symbol, visited)
        if (reason) return `${file} -> ${reason}`
      }
    }

    if (entry.kind === 'cron') {
      if (baseRegistrations) {
        const prior = baseRegistrations.get(entry.id)
        if (!prior || !('schedule' in prior)
          || !isDeepStrictEqual([prior.schedule, prior.target, prior.args], [entry.schedule, entry.target, entry.args])) {
          return 'cron schedule definition changed'
        }
      }
      const targetSymbol = entryExportSymbol(target!)
      return walkDirect(target!.source, targetSymbol, new Set())
        ?? walkUnresolved(target!.source, targetSymbol, new Set())
    }
    if (entry.kind === 'scheduled') {
      const targetSymbol = entryExportSymbol(target!)
      return walkDirect(target!.source, targetSymbol, new Set())
        ?? walkUnresolved(target!.source, targetSymbol, new Set())
    }

    const entrySymbol = entryExportSymbol(entry)
    return walkDirect(entry.source, entrySymbol, new Set())
      ?? walkUnresolved(entry.source, entrySymbol, new Set())
  }

  function mayWrite(entry: Registration): boolean {
    if (entry.kind === 'nitro-plugin' || entry.kind === 'nitro-module' || entry.kind === 'nitro-error-handler') {
      return false
    }
    const target = 'target' in entry ? registrations.get(entry.target) : entry
    if (target && 'functionKind' in target && target.functionKind !== 'action') {
      return target.functionKind === 'mutation'
    }
    if (entry.kind === 'convex-http' || entry.kind === 'nitro') {
      if (entry.method === 'GET' || entry.method === 'HEAD') return false
      if (!writeHttpMethods.has(entry.method) && isKnownReadOnlyFrameworkSource(entry.source)) return false
    }
    if (isKnownReadOnlyFrameworkSource(entry.source)) return false
    const visited = new Set<string>()
    function walk(path: string, symbol: string): boolean {
      const key = `${path}::${symbol}`
      if (visited.has(key) || path === 'npm:locked' || path.endsWith('.json')) return false
      visited.add(key)
      if (isKnownReadOnlyFrameworkSource(path) || path.startsWith('npm:@convex-dev/better-auth/src/component/')) return false
      if (path.startsWith('npm:') || path.startsWith('virtual:') || !runtimeSource.test(path)) return true
      const result = dependencies(path, symbol)
      return result.writes || result.targets.some(next => walk(next.file, next.symbol))
    }
    if (entry.kind === 'cron' || entry.kind === 'scheduled') {
      return target ? walk(target.source, entryExportSymbol(target)) : false
    }
    return walk(entry.source, entryExportSymbol(entry))
  }
  return { affected, mayWrite }
}
