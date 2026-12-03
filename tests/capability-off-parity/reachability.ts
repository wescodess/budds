import { existsSync, globSync, readFileSync, realpathSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { isAbsolute, relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import type { Registration } from './model'
import type { ServerUnimport } from './nitro-config'
import type { SchemaChanges } from './schema'

// Bind TypeScript API references once so AST walks do not bounce through
// Vitest's SSR import proxy on every node.
const TS = ts
const SK = TS.SyntaxKind
const NF = TS.NodeFlags
const forEachChild = TS.forEachChild

function isTypeSyntaxNode(node: ts.Node): node is ts.TypeNode {
  return (node.kind >= SK.FirstTypeNode && node.kind <= SK.LastTypeNode) || TS.isTypeNode(node)
}

const roots = new Set(['api', 'internal', 'components'])
const dispatch = new Set(['query', 'mutation', 'action', 'runQuery', 'runMutation', 'runAction', 'runAfter', 'runAt', 'createFunctionHandle'])
const writeCalls = new Set(['mutation', 'runMutation', 'insert', 'patch', 'replace', 'delete', 'runAfter', 'runAt', 'store', 'cancel'])
const sensitiveProps = new Set([...dispatch, ...writeCalls])
const unambiguousConvexProps = new Set(['runQuery', 'runMutation', 'runAction', 'runAfter', 'runAt', 'createFunctionHandle'])
const indirectMethods = new Set(['call', 'apply', 'bind'])
const reflectMethods = new Set(['apply', 'get'])
const dynamicCode = new Set(['eval', 'Function', 'require', 'createRequire', 'importScripts', 'XMLHttpRequest', 'WebSocket'])
const dbTableMethods = new Set(['query', 'insert', 'get', 'patch', 'replace', 'delete', 'normalizeId'])
const indexMethods = new Set(['withIndex', 'withSearchIndex', 'withVectorIndex'])
const unconditionalWriteMethods = new Set(['mutation', 'runMutation', 'insert', 'patch', 'runAfter', 'runAt'])
const convexHandlerWrappers = new Set(['query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction', 'httpAction', 'defineTeachingRead'])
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

const globalIdentifiers = new Set(['globalThis', 'global', 'window', 'self'])
const ctxTypeNames = new Set(['QueryCtx', 'MutationCtx', 'ActionCtx', 'GenericQueryCtx', 'GenericMutationCtx', 'GenericActionCtx', 'GenericCtx'])
const dbTypeNames = new Set(['DatabaseReader', 'DatabaseWriter', 'GenericDatabaseReader', 'GenericDatabaseWriter'])
const storageTypeNames = new Set(['StorageReader', 'StorageWriter', 'StorageActionWriter'])
const schedulerTypeNames = new Set(['Scheduler'])
const clientTypeNames = new Set(['ConvexHttpClient', 'ConvexClient', 'ConvexReactClient'])
const wrapperTypeNames = new Set(['Pick', 'Omit', 'Partial', 'Required', 'Readonly', 'Promise', 'Awaited', 'NonNullable'])

const ctxAmbientNames = new Set(['ctx', 'context', 'convexCtx', 'readCtx', 'queryCtx', 'mutationCtx', 'actionCtx'])
const dbAmbientNames = new Set(['db', 'database'])
const storageAmbientNames = new Set(['storage'])
const schedulerAmbientNames = new Set(['scheduler'])
const clientAmbientNames = new Set(['client', 'convexClient'])
const clientFactories = new Set(['makeConvexClient', 'createConvexClient'])
const ctxFactories = new Set(['measurementReadContext', 'responsePrivacyReadContext'])
const ctxContainerFactories = new Set(['createResponsePrivacyReadContext'])

type ReceiverRole = 'ctx' | 'db' | 'storage' | 'scheduler' | 'client' | 'generated' | 'reflect' | 'global'

type BindingInfo = {
  roles: Set<ReceiverRole>
  isConstSymbol: boolean
  isConst: boolean
  constInit?: ts.Expression
  mutated: boolean
}

type Scope = {
  parent?: Scope
  owner?: ts.Node
  bindings: Map<string, BindingInfo>
  typeParams: Map<string, Set<ReceiverRole>>
}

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
  writeTargets: EdgeTarget[]
  unresolved: Set<string>
  writes: boolean
  tables: Set<string>
  indexes: Set<string>
  components: Set<string>
  dynamicTables: boolean
}

export type DispositionOptions = {
  unimport?: ServerUnimport
  nitroRuntime?: string
  schemaChanges?: SchemaChanges
  baseRegistrations?: ReadonlyMap<string, Registration>
}

function createScope(parent?: Scope, owner?: ts.Node): Scope {
  return { parent, owner, bindings: new Map(), typeParams: new Map() }
}

function lookupBinding(scope: Scope | undefined, name: string): { scope: Scope, info: BindingInfo } | undefined {
  let current = scope
  while (current) {
    const info = current.bindings.get(name)
    if (info) return { scope: current, info }
    current = current.parent
  }
}

function lookupTypeParam(scope: Scope | undefined, name: string): Set<ReceiverRole> | undefined {
  let current = scope
  while (current) {
    const roles = current.typeParams.get(name)
    if (roles) return roles
    current = current.parent
  }
}

function unionInto<T>(target: Set<T>, source: Iterable<T>) {
  for (const item of source) target.add(item)
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node
  while (current.kind === SK.ParenthesizedExpression || current.kind === SK.NonNullExpression
    || current.kind === SK.AsExpression || current.kind === SK.SatisfiesExpression) {
    current = (current as ts.ParenthesizedExpression | ts.NonNullExpression | ts.AsExpression | ts.SatisfiesExpression).expression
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

function rolesFromAmbientName(name: string): Set<ReceiverRole> {
  const roles = new Set<ReceiverRole>()
  if (ctxAmbientNames.has(name)) roles.add('ctx')
  if (dbAmbientNames.has(name)) roles.add('db')
  if (storageAmbientNames.has(name)) roles.add('storage')
  if (schedulerAmbientNames.has(name)) roles.add('scheduler')
  if (clientAmbientNames.has(name)) roles.add('client')
  return roles
}

function rolesFromTypeNode(
  node: ts.TypeNode | undefined,
  typeAliases: ReadonlyMap<string, Set<ReceiverRole>>,
  scope?: Scope,
): Set<ReceiverRole> {
  const out = new Set<ReceiverRole>()
  if (!node) return out
  if (ts.isParenthesizedTypeNode(node)) return rolesFromTypeNode(node.type, typeAliases, scope)
  if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
    for (const part of node.types) unionInto(out, rolesFromTypeNode(part, typeAliases, scope))
    return out
  }
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const name = node.typeName.text
    if (ctxTypeNames.has(name)) out.add('ctx')
    if (dbTypeNames.has(name)) out.add('db')
    if (storageTypeNames.has(name)) out.add('storage')
    if (schedulerTypeNames.has(name)) out.add('scheduler')
    if (clientTypeNames.has(name)) out.add('client')
    const tp = lookupTypeParam(scope, name)
    if (tp) unionInto(out, tp)
    const alias = typeAliases.get(name)
    if (alias) unionInto(out, alias)
    if (wrapperTypeNames.has(name) && node.typeArguments?.[0]) {
      unionInto(out, rolesFromTypeNode(node.typeArguments[0], typeAliases, scope))
    }
    return out
  }
  if (ts.isIndexedAccessTypeNode(node)) {
    const objRoles = rolesFromTypeNode(node.objectType, typeAliases, scope)
    if (objRoles.has('ctx') && ts.isLiteralTypeNode(node.indexType) && ts.isStringLiteral(node.indexType.literal)) {
      const key = node.indexType.literal.text
      if (key === 'db') out.add('db')
      else if (key === 'storage') out.add('storage')
      else if (key === 'scheduler') out.add('scheduler')
    }
    return out
  }
  if (ts.isTypeLiteralNode(node)) {
    const memberNames = new Set<string>()
    for (const member of node.members) {
      if ((ts.isPropertySignature(member) || ts.isMethodSignature(member)) && member.name
        && (ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name))) {
        memberNames.add(member.name.text)
      }
    }
    if (memberNames.has('runMutation') || memberNames.has('runQuery') || memberNames.has('runAction')
      || memberNames.has('db') || memberNames.has('scheduler') || memberNames.has('storage')) {
      out.add('ctx')
    }
    if ((memberNames.has('insert') && memberNames.has('patch')) || memberNames.has('normalizeId')) out.add('db')
    if (memberNames.has('getUrl') && memberNames.has('store')) out.add('storage')
    if (memberNames.has('runAfter') || memberNames.has('runAt')) out.add('scheduler')
  }
  return out
}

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
  switch (parent.kind) {
    case SK.PropertyAccessExpression:
    case SK.PropertyAssignment:
    case SK.MethodDeclaration:
    case SK.PropertyDeclaration:
    case SK.GetAccessor:
    case SK.SetAccessor:
    case SK.FunctionDeclaration:
    case SK.ClassDeclaration:
    case SK.EnumDeclaration:
    case SK.VariableDeclaration:
    case SK.Parameter:
      return (parent as { name?: ts.Node }).name !== node
    case SK.BindingElement: {
      const b = parent as ts.BindingElement
      return b.name !== node && b.propertyName !== node
    }
    case SK.ImportSpecifier:
    case SK.ImportClause:
    case SK.NamespaceImport:
    case SK.ExportSpecifier:
      return false
    case SK.LabeledStatement:
      return (parent as ts.LabeledStatement).label !== node
    default:
      return true
  }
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

function isConvexHandlerFunction(fn: ts.FunctionLikeDeclarationBase): boolean {
  const parent = fn.parent
  if (!parent) return false
  if (ts.isCallExpression(parent) && parent.arguments[0] === fn) {
    const callee = unwrapExpression(parent.expression)
    if (ts.isIdentifier(callee) && convexHandlerWrappers.has(callee.text)) return true
  }
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent))
    && parent.name && ts.isIdentifier(parent.name) && parent.name.text === 'handler'
    && ts.isObjectLiteralExpression(parent.parent)
    && ts.isCallExpression(parent.parent.parent)) {
    const callee = unwrapExpression(parent.parent.parent.expression)
    if (ts.isIdentifier(callee) && convexHandlerWrappers.has(callee.text)) return true
  }
  return false
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment
}

function collectAssignedIdentifiers(target: ts.Expression, out: Set<string>) {
  const expr = unwrapExpression(target)
  if (ts.isIdentifier(expr)) {
    out.add(expr.text)
    return
  }
  if (ts.isArrayLiteralExpression(expr)) {
    for (const element of expr.elements) {
      if (ts.isSpreadElement(element)) collectAssignedIdentifiers(element.expression, out)
      else collectAssignedIdentifiers(element, out)
    }
    return
  }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const prop of expr.properties) {
      if (ts.isShorthandPropertyAssignment(prop)) out.add(prop.name.text)
      else if (ts.isPropertyAssignment(prop)) collectAssignedIdentifiers(prop.initializer, out)
      else if (ts.isSpreadAssignment(prop)) collectAssignedIdentifiers(prop.expression, out)
    }
  }
}

function isNameMutatedInSubtree(root: ts.Node, name: string): boolean {
  let mutated = false
  function scan(node: ts.Node) {
    if (mutated) return
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const assigned = new Set<string>()
      collectAssignedIdentifiers(node.left, assigned)
      if (assigned.has(name)) {
        mutated = true
        return
      }
    }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
      const operand = unwrapExpression(node.operand)
      if (ts.isIdentifier(operand) && operand.text === name) {
        mutated = true
        return
      }
    }
    if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
      const assigned = new Set<string>()
      collectAssignedIdentifiers(node.initializer, assigned)
      if (assigned.has(name)) {
        mutated = true
        return
      }
    }
    // Skip nested scopes that shadow `name`.
    if (node !== root && ts.isFunctionLike(node)) {
      const shadows = node.parameters.some((p) => {
        const names: string[] = []
        collectBoundNames(p.name, names)
        return names.includes(name)
      })
      if (shadows) return
    }
    if (node !== root && ts.isBlock(node)) {
      const shadows = node.statements.some((stmt) => {
        if (!ts.isVariableStatement(stmt)) return false
        return stmt.declarationList.declarations.some((d) => {
          const names: string[] = []
          collectBoundNames(d.name, names)
          return names.includes(name)
        })
      })
      if (shadows) return
    }
    ts.forEachChild(node, scan)
  }
  scan(root)
  return mutated
}

type ProxyGetTrap = {
  fn: ts.FunctionLikeDeclarationBase
  targetParam: string
  propParam: string
  body: ts.Node
}

function enclosingProxyGetTrap(node: ts.Node): ProxyGetTrap | undefined {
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
        return { fn, targetParam: p0.name.text, propParam: p1.name.text, body: fn.body }
      }
    }
    current = current.parent
  }
}

function extractPureReceiverChain(expr: ts.Expression): string[] | undefined {
  const parts: string[] = []
  let current = unwrapExpression(expr)
  while (ts.isPropertyAccessExpression(current) && !current.questionDotToken) {
    parts.unshift(current.name.text)
    current = unwrapExpression(current.expression)
  }
  if (!ts.isIdentifier(current)) return undefined
  parts.unshift(current.text)
  return parts
}

function isSameReceiverChain(left: ts.Expression, right: ts.Expression): boolean {
  const a = extractPureReceiverChain(left)
  const b = extractPureReceiverChain(right)
  return Boolean(a && b && a.length === b.length && a.every((part, i) => part === b[i]))
}

function isUnshadowedInTrap(scope: Scope, trap: ProxyGetTrap, name: string): boolean {
  const found = lookupBinding(scope, name)
  if (!found) return false
  return found.scope.owner === trap.fn
}

function forwardedReflectGetReceiver(call: ts.CallExpression, trap: ProxyGetTrap, scope: Scope): ts.Expression | undefined {
  if (call.arguments.length !== 2) return undefined
  const arg0 = unwrapExpression(call.arguments[0]!)
  const arg1 = unwrapExpression(call.arguments[1]!)
  if (!ts.isIdentifier(arg1) || arg1.text !== trap.propParam) return undefined
  if (!isUnshadowedInTrap(scope, trap, trap.propParam) || isNameMutatedInSubtree(trap.body, trap.propParam)) return undefined
  const chain = extractPureReceiverChain(arg0)
  if (!chain) return undefined
  const rootName = chain[0]!
  if (rootName === trap.targetParam) {
    if (!isUnshadowedInTrap(scope, trap, trap.targetParam) || isNameMutatedInSubtree(trap.body, trap.targetParam)) return undefined
    return arg0
  }
  // Allow forwarding to a delegated non-mutated const receiver (e.g., `reads.ctx.db`, `reads.ctx`).
  const rootBinding = lookupBinding(scope, rootName)
  if (!rootBinding || !rootBinding.info.isConst || rootBinding.info.mutated) return undefined
  if (isNameMutatedInSubtree(trap.body, rootName)) return undefined
  return arg0
}

function isTransparentProxyReflectCall(node: ts.PropertyAccessExpression, scope: Scope): boolean {
  if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) return false
  const call = node.parent
  const name = node.name.text
  if (name === 'get' && call.arguments.length === 2) {
    const keyArg = unwrapExpression(call.arguments[1]!)
    if (ts.isIdentifier(keyArg)) {
      const binding = lookupBinding(scope, keyArg.text)
      if (binding?.info.isConstSymbol && !binding.info.mutated) return true
    }
  }
  const trap = enclosingProxyGetTrap(node)
  if (!trap) return false
  if (name === 'get') return Boolean(forwardedReflectGetReceiver(call, trap, scope))
  if (name === 'apply' && call.arguments.length === 3) {
    const fnArg = unwrapExpression(call.arguments[0]!)
    const thisArg = unwrapExpression(call.arguments[1]!)
    if (ts.isCallExpression(fnArg) && ts.isPropertyAccessExpression(fnArg.expression)) {
      const reflectRecv = unwrapExpression(fnArg.expression.expression)
      if (ts.isIdentifier(reflectRecv) && reflectRecv.text === 'Reflect' && fnArg.expression.name.text === 'get') {
        const recv = forwardedReflectGetReceiver(fnArg, trap, scope)
        if (recv && isSameReceiverChain(thisArg, recv)) return true
      }
    }
    if (ts.isIdentifier(fnArg)) {
      const bound = lookupBinding(scope, fnArg.text)
      if (bound?.info.isConst && !bound.info.mutated && bound.info.constInit) {
        const init = unwrapExpression(bound.info.constInit)
        if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)) {
          const reflectRecv = unwrapExpression(init.expression.expression)
          if (ts.isIdentifier(reflectRecv) && reflectRecv.text === 'Reflect' && init.expression.name.text === 'get') {
            const recv = forwardedReflectGetReceiver(init, trap, scope)
            if (recv && isSameReceiverChain(thisArg, recv)) return true
          }
        }
      }
    }
  }
  return false
}

function statementAlwaysExits(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) return true
  if (ts.isBlock(stmt)) {
    for (const child of stmt.statements) {
      if (statementAlwaysExits(child)) return true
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
  typeAliases: Map<string, Set<ReceiverRole>>
  generatedBindings: Set<string>
  byFactory: Set<string>
  componentClientFactories: Set<string>
  capabilityBindings: Set<string>
  teachingDeliveryBindings: Set<string>
  localDecls: Map<string, ts.Node[]>
  imports: Map<string, ImportBinding>
  exports: Map<string, ExportBinding>
  wildcardReexports: Array<{ specifier: string, node: ts.Node }>
  sideEffects: ts.Node[]
  headerUnresolved: Array<{ label: string, node: ts.Node, mayWrite: boolean }>
  localParamRoles?: Map<string, Map<number, Set<ReceiverRole>>>
}

function parseModule(path: string, source: string): ParsedModule {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const typeAliases = new Map<string, Set<ReceiverRole>>()
  const generatedBindings = new Set<string>()
  const byFactory = new Set<string>()
  const componentClientFactories = new Set<string>()
  const capabilityBindings = new Set<string>()
  const teachingDeliveryBindings = new Set<string>()
  const localDecls = new Map<string, ts.Node[]>()
  const imports = new Map<string, ImportBinding>()
  const exports = new Map<string, ExportBinding>()
  const wildcardReexports: Array<{ specifier: string, node: ts.Node }> = []
  const sideEffects: ts.Node[] = []
  const headerUnresolved: Array<{ label: string, node: ts.Node, mayWrite: boolean }> = []

  // Resolve file-level type alias / interface roles in two passes for chained aliases.
  const typeNodes: Array<{ name: string, node: ts.TypeAliasDeclaration | ts.InterfaceDeclaration }> = []
  for (const statement of file.statements) {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
      typeNodes.push({ name: statement.name.text, node: statement })
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const { name, node } of typeNodes) {
      const roles = typeAliases.get(name) ?? new Set<ReceiverRole>()
      if (ts.isTypeAliasDeclaration(node)) {
        unionInto(roles, rolesFromTypeNode(node.type, typeAliases))
      } else {
        for (const clause of node.heritageClauses ?? []) {
          for (const expr of clause.types) {
            if (ts.isIdentifier(expr.expression)) {
              const base = expr.expression.text
              if (ctxTypeNames.has(base)) roles.add('ctx')
              if (dbTypeNames.has(base)) roles.add('db')
              if (storageTypeNames.has(base)) roles.add('storage')
              if (schedulerTypeNames.has(base)) roles.add('scheduler')
              if (clientTypeNames.has(base)) roles.add('client')
              const alias = typeAliases.get(base)
              if (alias) unionInto(roles, alias)
            }
          }
        }
      }
      if (roles.size) typeAliases.set(name, roles)
    }
  }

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
          if (specifier === '@convex-dev/better-auth' && imported === 'createClient') {
            componentClientFactories.add(element.name.text)
          }
          if (/learn-v2-measurement-storage-manifest(?:\.[cm]?[jt]s)?$/u.test(specifier) && imported === 'LEARN_MEASUREMENT_CAPABILITIES') {
            capabilityBindings.add(element.name.text)
          }
          if (/teaching-delivery(?:\.[cm]?[jt]s)?$/u.test(specifier) && imported === 'needsTeachingDelivery') {
            teachingDeliveryBindings.add(element.name.text)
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
      const exported = hasExportModifier(statement)
      for (const declaration of statement.declarationList.declarations) {
        const names: string[] = []
        collectBoundNames(declaration.name, names)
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

  return {
    file,
    typeAliases,
    generatedBindings,
    byFactory,
    componentClientFactories,
    capabilityBindings,
    teachingDeliveryBindings,
    localDecls,
    imports,
    exports,
    wildcardReexports,
    sideEffects,
    headerUnresolved,
  }
}

function analyseParsedModule(
  parsed: ParsedModule,
  symbol: string,
  load: (specifier: string) => string | undefined,
  registrations: ReadonlyMap<string, Registration>,
): Edges {
  const {
    file,
    typeAliases,
    generatedBindings,
    byFactory,
    componentClientFactories,
    capabilityBindings,
    teachingDeliveryBindings,
    localDecls,
    imports,
    exports: moduleExports,
    wildcardReexports,
    sideEffects,
    headerUnresolved,
  } = parsed
  const edges: Edges = {
    files: new Set(),
    targets: [],
    writeTargets: [],
    unresolved: new Set(),
    writes: false,
    tables: new Set(),
    indexes: new Set(),
    components: new Set(),
    dynamicTables: false,
  }
  const seenTargets = new Set<string>()
  const seenWriteTargets = new Set<string>()
  const seenWriteImports = new Set<string>()
  const resolvedSpecifiers = new Map<string, string | undefined>()
  const resolveCached = (specifier: string) => {
    if (resolvedSpecifiers.has(specifier)) return resolvedSpecifiers.get(specifier)
    const found = load(specifier)
    resolvedSpecifiers.set(specifier, found)
    return found
  }
  const addTarget = (targetFile: string, targetSymbol: string, writeActive: boolean) => {
    edges.files.add(targetFile)
    const key = `${targetFile}::${targetSymbol}`
    if (!seenTargets.has(key)) {
      seenTargets.add(key)
      edges.targets.push({ file: targetFile, symbol: targetSymbol })
    }
    if (writeActive && !seenWriteTargets.has(key)) {
      seenWriteTargets.add(key)
      edges.writeTargets.push({ file: targetFile, symbol: targetSymbol })
    }
  }
  const unknown = (label: string, node: ts.Node, mayWrite = false) => {
    edges.unresolved.add(`${label} at line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
    if (mayWrite) edges.writes = true
  }
  function dependency(specifier: string, targetSymbol: string, node: ts.Node, writeActive: boolean) {
    const found = resolveCached(specifier)
    if (found) addTarget(found, targetSymbol, writeActive)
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
        for (const reexport of wildcardReexports) dependency(reexport.specifier, symbol, reexport.node, true)
        rootsToAnalyse = [...sideEffects]
      } else {
        rootsToAnalyse = [file]
      }
    } else if (exp.kind === 'reexport') {
      dependency(exp.specifier, exp.imported, exp.node, true)
      rootsToAnalyse = [...sideEffects]
    } else {
      const worklist: ts.Node[] = [exp.node, ...sideEffects]
      const visitedLocal = new Set<string>(exp.names)
      const collected = new Set<ts.Node>()
      const visitedImports = new Set<string>()
      const scanRefs = (node: ts.Node) => {
        if (isTypeSyntaxNode(node)) {
          collectTypeTables(node, edges.tables)
          return
        }
        if (node.kind === SK.Identifier && isIdentifierReference(node as ts.Identifier)) {
          const name = (node as ts.Identifier).text
          if (localDecls.has(name) && !visitedLocal.has(name)) {
            visitedLocal.add(name)
            for (const decl of localDecls.get(name)!) worklist.push(decl)
          } else if (imports.has(name) && !visitedImports.has(name)) {
            visitedImports.add(name)
            const imp = imports.get(name)!
            // Record in `targets` for reachability; `writeTargets` is populated during write-aware AST visit.
            dependency(imp.specifier, imp.imported, imp.node, false)
          }
        }
        forEachChild(node, scanRefs)
      }
      for (const name of exp.names) {
        if (localDecls.has(name)) {
          for (const decl of localDecls.get(name)!) worklist.push(decl)
        } else if (imports.has(name) && !visitedImports.has(name)) {
          visitedImports.add(name)
          const imp = imports.get(name)!
          dependency(imp.specifier, imp.imported, imp.node, true)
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

  // Build root module lexical scope (top-level imports, const symbols, and top-level declarations).
  const rootScope = createScope(undefined, file)
  for (const name of generatedBindings) {
    rootScope.bindings.set(name, { roles: new Set(['generated']), isConstSymbol: false, isConst: true, mutated: false })
  }
  for (const name of imports.keys()) {
    if (!rootScope.bindings.has(name)) {
      rootScope.bindings.set(name, { roles: new Set(), isConstSymbol: false, isConst: true, mutated: false })
    }
  }
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      rootScope.bindings.set(statement.name.text, { roles: new Set(), isConstSymbol: false, isConst: true, mutated: false })
    } else if ((ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
      rootScope.bindings.set(statement.name.text, { roles: new Set(), isConstSymbol: false, isConst: true, mutated: false })
    } else if (ts.isVariableStatement(statement)) {
      const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const roles = rolesFromTypeNode(decl.type, typeAliases, rootScope)
          rootScope.bindings.set(decl.name.text, {
            roles,
            isConstSymbol: isConst && isPureSymbolDeclaration(decl),
            isConst,
            constInit: isConst ? decl.initializer : undefined,
            mutated: false,
          })
        } else {
          const names: string[] = []
          collectBoundNames(decl.name, names)
          for (const name of names) {
            rootScope.bindings.set(name, { roles: new Set(), isConstSymbol: false, isConst, mutated: false })
          }
        }
      }
    }
  }

  function evalCapabilityBool(expr: ts.Expression, scope: Scope): boolean | undefined {
    const inner = unwrapExpression(expr)
    if (ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken) {
      const val = evalCapabilityBool(inner.operand, scope)
      return val === undefined ? undefined : !val
    }
    if (ts.isBinaryExpression(inner)) {
      if (inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const left = evalCapabilityBool(inner.left, scope)
        const right = evalCapabilityBool(inner.right, scope)
        if (left === false || right === false) return false
        if (left === true && right === true) return true
        return undefined
      }
      if (inner.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        const left = evalCapabilityBool(inner.left, scope)
        const right = evalCapabilityBool(inner.right, scope)
        if (left === true || right === true) return true
        if (left === false && right === false) return false
        return undefined
      }
    }
    if (ts.isPropertyAccessExpression(inner)) {
      const recv = unwrapExpression(inner.expression)
      if (ts.isIdentifier(recv) && capabilityBindings.has(recv.text)) {
        const binding = lookupBinding(scope, recv.text)
        if (!binding || binding.scope === rootScope) {
          const flag = inner.name.text
          if (Object.hasOwn(LEARN_MEASUREMENT_CAPABILITIES, flag)) {
            return LEARN_MEASUREMENT_CAPABILITIES[flag as keyof typeof LEARN_MEASUREMENT_CAPABILITIES]
          }
        }
      }
    }
    if (ts.isCallExpression(inner) && inner.arguments.length === 0) {
      const callee = unwrapExpression(inner.expression)
      if (ts.isIdentifier(callee) && teachingDeliveryBindings.has(callee.text)) {
        const binding = lookupBinding(scope, callee.text)
        if (!binding || binding.scope === rootScope) {
          return LEARN_MEASUREMENT_CAPABILITIES.responses
        }
      }
    }
    return undefined
  }

  function inferRoles(expr: ts.Expression | undefined, scope: Scope): Set<ReceiverRole> {
    const out = new Set<ReceiverRole>()
    if (!expr) return out
    let current = expr
    while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)
      || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isAwaitExpression(current)) {
      if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
        unionInto(out, rolesFromTypeNode(current.type, typeAliases, scope))
      }
      current = current.expression
    }
    if (ts.isIdentifier(current)) {
      const name = current.text
      const bound = lookupBinding(scope, name)
      if (bound) {
        unionInto(out, bound.info.roles)
        return out
      }
      if (name === 'Reflect') out.add('reflect')
      else if (globalIdentifiers.has(name)) out.add('global')
      else if (generatedBindings.has(name)) out.add('generated')
      else unionInto(out, rolesFromAmbientName(name))
      return out
    }
    if (ts.isPropertyAccessExpression(current)) {
      const baseRoles = inferRoles(current.expression, scope)
      const prop = current.name.text
      if (baseRoles.has('generated')) out.add('generated')
      if (baseRoles.has('global') && prop === 'Reflect') out.add('reflect')
      if (prop === 'db') out.add('db')
      else if (prop === 'storage') out.add('storage')
      else if (prop === 'scheduler') out.add('scheduler')
      else if (prop === 'ctx') out.add('ctx')
      return out
    }
    if (ts.isNewExpression(current)) {
      const callee = unwrapExpression(current.expression)
      if (ts.isIdentifier(callee)) {
        if (callee.text === 'Proxy' && current.arguments?.[0]) {
          unionInto(out, inferRoles(current.arguments[0], scope))
        } else if (clientTypeNames.has(callee.text)) {
          out.add('client')
        }
      }
      return out
    }
    if (ts.isCallExpression(current)) {
      const callee = unwrapExpression(current.expression)
      if (ts.isIdentifier(callee)) {
        if (clientFactories.has(callee.text)) out.add('client')
        else if (ctxFactories.has(callee.text)) {
          out.add('ctx')
          if (current.arguments[0]) unionInto(out, inferRoles(current.arguments[0], scope))
        } else if (ctxContainerFactories.has(callee.text)) {
          // Container holds `.ctx` (handled by PropertyAccessExpression `prop === 'ctx'`).
        }
      }
      return out
    }
    if (ts.isConditionalExpression(current)) {
      unionInto(out, inferRoles(current.whenTrue, scope))
      unionInto(out, inferRoles(current.whenFalse, scope))
      return out
    }
    if (ts.isBinaryExpression(current) && [
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(current.operatorToken.kind)) {
      unionInto(out, inferRoles(current.left, scope))
      unionInto(out, inferRoles(current.right, scope))
      return out
    }
    return out
  }

  // Refine top-level variable initializers now that inferRoles is defined.
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        const info = rootScope.bindings.get(decl.name.text)
        if (info) unionInto(info.roles, inferRoles(decl.initializer, rootScope))
      }
    }
  }

  // Propagate argument roles from call sites to local helper function parameters (2-pass fixpoint, cached per file).
  const localParamRoles = parsed.localParamRoles ?? new Map<string, Map<number, Set<ReceiverRole>>>()
  function bindPattern(
    pattern: ts.BindingName,
    sourceRoles: Set<ReceiverRole>,
    scope: Scope,
    isConst: boolean,
    isConstSymbol: boolean,
    constInit?: ts.Expression,
  ) {
    if (ts.isIdentifier(pattern)) {
      scope.bindings.set(pattern.text, {
        roles: new Set(sourceRoles),
        isConstSymbol,
        isConst,
        constInit,
        mutated: false,
      })
      return
    }
    if (ts.isObjectBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        const { key } = bindingKey(element)
        const elemRoles = new Set<ReceiverRole>()
        if (sourceRoles.has('generated')) elemRoles.add('generated')
        if (key === 'db') elemRoles.add('db')
        else if (key === 'storage') elemRoles.add('storage')
        else if (key === 'scheduler') elemRoles.add('scheduler')
        else if (key === 'ctx') elemRoles.add('ctx')
        bindPattern(element.name, elemRoles, scope, isConst, false)
      }
      return
    }
    for (const element of pattern.elements) {
      if (ts.isBindingElement(element)) {
        bindPattern(element.name, new Set(), scope, isConst, false)
      }
    }
  }

  function enterFunctionScope(fn: ts.FunctionLikeDeclarationBase, parentScope: Scope, localName?: string): Scope {
    const fnScope = createScope(parentScope, fn)
    for (const tp of fn.typeParameters ?? []) {
      const constraintRoles = rolesFromTypeNode(tp.constraint, typeAliases, fnScope)
      if (constraintRoles.size) fnScope.typeParams.set(tp.name.text, constraintRoles)
    }
    const isConvexHandler = isConvexHandlerFunction(fn)
    const propagated = localName ? localParamRoles.get(localName) : undefined
    fn.parameters.forEach((param, index) => {
      const roles = rolesFromTypeNode(param.type, typeAliases, fnScope)
      if (isConvexHandler && index === 0) roles.add('ctx')
      const fromCall = propagated?.get(index)
      if (fromCall) unionInto(roles, fromCall)
      if (!param.type && ts.isIdentifier(param.name)) {
        unionInto(roles, rolesFromAmbientName(param.name.text))
      }
      bindPattern(param.name, roles, fnScope, false, false)
    })
    return fnScope
  }

  function localFunctionName(fn: ts.FunctionLikeDeclarationBase): string | undefined {
    if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text
    if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) {
      return fn.parent.name.text
    }
  }

  function collectCallSiteParamRoles(node: ts.Node, scope: Scope) {
    if (isTypeSyntaxNode(node)) return
    switch (node.kind) {
      case SK.FunctionDeclaration:
      case SK.FunctionExpression:
      case SK.ArrowFunction:
      case SK.MethodDeclaration:
      case SK.GetAccessor:
      case SK.SetAccessor:
      case SK.Constructor: {
        const fn = node as ts.FunctionLikeDeclarationBase
        const fnScope = enterFunctionScope(fn, scope, localFunctionName(fn))
        if (fn.body) collectCallSiteParamRoles(fn.body, fnScope)
        return
      }
      case SK.Block: {
        const blockScope = createScope(scope, node)
        for (const stmt of (node as ts.Block).statements) collectCallSiteParamRoles(stmt, blockScope)
        return
      }
      case SK.VariableDeclaration: {
        const decl = node as ts.VariableDeclaration
        const isConst = Boolean(decl.parent && decl.parent.kind === SK.VariableDeclarationList
          && ((decl.parent as ts.VariableDeclarationList).flags & NF.Const) !== 0)
        const roles = rolesFromTypeNode(decl.type, typeAliases, scope)
        if (decl.initializer) {
          collectCallSiteParamRoles(decl.initializer, scope)
          unionInto(roles, inferRoles(decl.initializer, scope))
        }
        bindPattern(decl.name, roles, scope, isConst, isConst && isPureSymbolDeclaration(decl), isConst ? decl.initializer : undefined)
        return
      }
      case SK.CallExpression: {
        const call = node as ts.CallExpression
        const callee = unwrapExpression(call.expression)
        if (callee.kind === SK.Identifier && localDecls.has((callee as ts.Identifier).text)) {
          const calleeName = (callee as ts.Identifier).text
          let paramMap = localParamRoles.get(calleeName)
          if (!paramMap) {
            paramMap = new Map()
            localParamRoles.set(calleeName, paramMap)
          }
          call.arguments.forEach((arg, index) => {
            const argRoles = inferRoles(arg, scope)
            if (argRoles.size) {
              const set = paramMap!.get(index) ?? new Set<ReceiverRole>()
              unionInto(set, argRoles)
              paramMap!.set(index, set)
            }
          })
        }
        break
      }
      default:
        break
    }
    forEachChild(node, child => collectCallSiteParamRoles(child, scope))
  }

  if (!parsed.localParamRoles) {
    if (localDecls.size) {
      for (let pass = 0; pass < 2; pass++) {
        collectCallSiteParamRoles(file, rootScope)
      }
    }
    parsed.localParamRoles = localParamRoles
  }

  function hasComponentRegistration(componentName: string): boolean {
    const prefix = `component:${componentName}/`
    for (const id of registrations.keys()) {
      if (id.startsWith(prefix)) return true
    }
    return false
  }

  function isCreateClientComponentArg(node: ts.Expression, componentName: string): boolean {
    const parent = node.parent
    if (!parent || !ts.isCallExpression(parent) || parent.arguments[0] !== node) return false
    const callee = unwrapExpression(parent.expression)
    if (!ts.isIdentifier(callee)) return false
    return (componentClientFactories.has(callee.text) || callee.text === 'createClient')
      && hasComponentRegistration(componentName)
  }

  function reference(id: string, node: ts.Node, writeActive: boolean) {
    const target = registrations.get(id)
    if (target) {
      const targetSymbol = 'path' in target ? (target.path.split(':')[1] ?? '*') : '*'
      addTarget(target.source, targetSymbol, writeActive)
      if (writeActive && 'functionKind' in target && target.functionKind === 'mutation') edges.writes = true
    } else unknown(`Unresolved function target ${id}`, node, true)
  }

  function directReference(
    node: ts.Expression,
    scope: Scope,
    writeActive: boolean,
    factory = true,
    seenIds = new Set<string>(),
  ): boolean {
    const expr = unwrapExpression(node)
    if (ts.isConditionalExpression(expr)) {
      const cond = evalCapabilityBool(expr.condition, scope)
      const trueActive = writeActive && cond !== false
      const falseActive = writeActive && cond !== true
      const okTrue = directReference(expr.whenTrue, scope, trueActive, factory, seenIds)
      const okFalse = directReference(expr.whenFalse, scope, falseActive, factory, seenIds)
      return okTrue && okFalse
    }
    if (factory && ts.isIdentifier(expr) && !generatedBindings.has(expr.text) && !seenIds.has(expr.text)) {
      const bound = lookupBinding(scope, expr.text)
      if (bound?.info.isConst && !bound.info.mutated && bound.info.constInit) {
        const nextSeen = new Set(seenIds)
        nextSeen.add(expr.text)
        return directReference(bound.info.constInit, bound.scope, writeActive, true, nextSeen)
      }
    }
    if (factory && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && byFactory.has(expr.expression.text)) {
      const argument = expr.arguments[0]
      if (!argument || !ts.isStringLiteralLike(argument) || !/^[\w./-]+(?::[\w$-]+)?$/u.test(argument.text)) {
        unknown('Unresolved function reference factory', expr, true)
      } else {
        const name = argument.text.includes(':') ? argument.text : `${argument.text}:default`
        reference(`convex:${name}`, expr, writeActive)
      }
      return true
    }
    let current = expr
    const properties: string[] = []
    while (ts.isPropertyAccessExpression(current) && !current.questionDotToken) {
      properties.unshift(current.name.text)
      current = current.expression
    }
    if (!ts.isIdentifier(current) || !generatedBindings.has(current.text)) return false
    if (current.text === 'components' && properties.length === 1 && isCreateClientComponentArg(expr, properties[0]!)) {
      edges.components.add(properties[0]!)
      return true
    }
    if (properties.length < (current.text === 'components' ? 3 : 2)) {
      unknown('Unresolved generated API reference', expr, true)
    } else {
      const name = properties.pop()!
      if (current.text === 'components') {
        const component = properties.shift()!
        edges.components.add(component)
        reference(`component:${component}/${properties.join('/')}:${name}`, expr, writeActive)
      } else {
        reference(`convex:${properties.join('/')}:${name}`, expr, writeActive)
      }
    }
    return true
  }

  function checkObjectBindingPattern(pattern: ts.ObjectBindingPattern, sourceRoles: Set<ReceiverRole>) {
    for (const element of pattern.elements) {
      const { key, computedDynamic } = bindingKey(element)
      if (computedDynamic) {
        if (sourceRoles.size > 0) unknown('Unresolved computed destructuring', element, true)
      } else if (sourceRoles.has('generated')) {
        unknown('Unresolved generated API reference', element, true)
      } else if (key && reflectMethods.has(key) && sourceRoles.has('reflect')) {
        unknown(`Unresolved destructured Reflect.${key}`, element, true)
      } else if (key && sensitiveProps.has(key) && (sourceRoles.size > 0 || unambiguousConvexProps.has(key))) {
        unknown(`Unresolved destructured dispatch/write property ${key}`, element, true)
      }
      if (ts.isObjectBindingPattern(element.name)) {
        const childRoles = new Set<ReceiverRole>()
        if (sourceRoles.has('generated')) childRoles.add('generated')
        if (key === 'db') childRoles.add('db')
        else if (key === 'storage') childRoles.add('storage')
        else if (key === 'scheduler') childRoles.add('scheduler')
        else if (key === 'ctx') childRoles.add('ctx')
        checkObjectBindingPattern(element.name, childRoles)
      }
    }
  }

  function visit(node: ts.Node, scope: Scope, writeActive: boolean) {
    if (isTypeSyntaxNode(node)) {
      collectTypeTables(node, edges.tables)
      return
    }
    switch (node.kind) {
      case SK.ImportDeclaration:
      case SK.ExportDeclaration: {
        const decl = node as ts.ImportDeclaration | ts.ExportDeclaration
        const specifier = decl.moduleSpecifier
        if (specifier && specifier.kind === SK.StringLiteral
          && !(decl.kind === SK.ImportDeclaration ? (decl as ts.ImportDeclaration).importClause?.isTypeOnly : (decl as ts.ExportDeclaration).isTypeOnly)) {
          const isSideEffectImport = decl.kind === SK.ImportDeclaration && !(decl as ts.ImportDeclaration).importClause
          const isReexport = decl.kind === SK.ExportDeclaration
          dependency((specifier as ts.StringLiteral).text, '*', node, writeActive && (isSideEffectImport || isReexport))
        }
        return
      }
      case SK.ImportEqualsDeclaration:
        unknown('Unresolved import-equals dispatch', node, true)
        return
      case SK.Block: {
        const blockScope = createScope(scope, node)
        let blockWriteActive = writeActive
        for (const stmt of (node as ts.Block).statements) {
          visit(stmt, blockScope, blockWriteActive)
          if (blockWriteActive && stmt.kind === SK.IfStatement && !(stmt as ts.IfStatement).elseStatement) {
            const ifStmt = stmt as ts.IfStatement
            const cond = evalCapabilityBool(ifStmt.expression, blockScope)
            if (cond === true && statementAlwaysExits(ifStmt.thenStatement)) {
              blockWriteActive = false
            }
          }
        }
        return
      }
      case SK.IfStatement: {
        const ifStmt = node as ts.IfStatement
        visit(ifStmt.expression, scope, writeActive)
        const cond = evalCapabilityBool(ifStmt.expression, scope)
        if (cond === false) {
          visit(ifStmt.thenStatement, scope, false)
          if (ifStmt.elseStatement) visit(ifStmt.elseStatement, scope, writeActive)
        } else if (cond === true) {
          visit(ifStmt.thenStatement, scope, writeActive)
          if (ifStmt.elseStatement) visit(ifStmt.elseStatement, scope, false)
        } else {
          visit(ifStmt.thenStatement, scope, writeActive)
          if (ifStmt.elseStatement) visit(ifStmt.elseStatement, scope, writeActive)
        }
        return
      }
      case SK.ConditionalExpression: {
        const condExpr = node as ts.ConditionalExpression
        visit(condExpr.condition, scope, writeActive)
        const cond = evalCapabilityBool(condExpr.condition, scope)
        if (cond === false) {
          visit(condExpr.whenTrue, scope, false)
          visit(condExpr.whenFalse, scope, writeActive)
        } else if (cond === true) {
          visit(condExpr.whenTrue, scope, writeActive)
          visit(condExpr.whenFalse, scope, false)
        } else {
          visit(condExpr.whenTrue, scope, writeActive)
          visit(condExpr.whenFalse, scope, writeActive)
        }
        return
      }
      case SK.FunctionDeclaration:
      case SK.FunctionExpression:
      case SK.ArrowFunction:
      case SK.MethodDeclaration:
      case SK.GetAccessor:
      case SK.SetAccessor:
      case SK.Constructor: {
        const fn = node as ts.FunctionLikeDeclarationBase
        for (const param of fn.parameters) {
          if (param.type) collectTypeTables(param.type, edges.tables)
        }
        if (fn.type) collectTypeTables(fn.type, edges.tables)
        const fnScope = enterFunctionScope(fn, scope, localFunctionName(fn))
        for (const param of fn.parameters) {
          if (param.name.kind === SK.ObjectBindingPattern) {
            const pRoles = rolesFromTypeNode(param.type, typeAliases, fnScope)
            if (isConvexHandlerFunction(fn) && fn.parameters[0] === param) pRoles.add('ctx')
            checkObjectBindingPattern(param.name as ts.ObjectBindingPattern, pRoles)
          }
          if (param.initializer) visit(param.initializer, fnScope, writeActive)
        }
        if (fn.body) visit(fn.body, fnScope, writeActive)
        return
      }
      case SK.ForStatement:
      case SK.ForInStatement:
      case SK.ForOfStatement: {
        const loopScope = createScope(scope, node)
        forEachChild(node, child => visit(child, loopScope, writeActive))
        return
      }
      case SK.CatchClause: {
        const catchClause = node as ts.CatchClause
        const catchScope = createScope(scope, node)
        if (catchClause.variableDeclaration) {
          bindPattern(catchClause.variableDeclaration.name, new Set(), catchScope, false, false)
        }
        visit(catchClause.block, catchScope, writeActive)
        return
      }
      case SK.VariableDeclaration: {
        const decl = node as ts.VariableDeclaration
        if (decl.type) collectTypeTables(decl.type, edges.tables)
        const isConst = Boolean(decl.parent && decl.parent.kind === SK.VariableDeclarationList
          && ((decl.parent as ts.VariableDeclarationList).flags & NF.Const) !== 0)
        const initRoles = rolesFromTypeNode(decl.type, typeAliases, scope)
        if (decl.initializer) {
          visit(decl.initializer, scope, writeActive)
          unionInto(initRoles, inferRoles(decl.initializer, scope))
        }
        if (decl.name.kind === SK.ObjectBindingPattern) {
          checkObjectBindingPattern(decl.name as ts.ObjectBindingPattern, initRoles)
        }
        if (scope !== rootScope || decl.name.kind !== SK.Identifier) {
          bindPattern(decl.name, initRoles, scope, isConst, isConst && isPureSymbolDeclaration(decl), isConst ? decl.initializer : undefined)
        } else {
          const existing = rootScope.bindings.get((decl.name as ts.Identifier).text)
          if (existing) unionInto(existing.roles, initRoles)
        }
        return
      }
      case SK.BinaryExpression: {
        const bin = node as ts.BinaryExpression
        const opKind = bin.operatorToken.kind
        if (opKind === SK.AmpersandAmpersandToken || opKind === SK.BarBarToken) {
          visit(bin.left, scope, writeActive)
          const left = evalCapabilityBool(bin.left, scope)
          const rightActive = writeActive && (opKind === SK.AmpersandAmpersandToken ? left !== false : left !== true)
          visit(bin.right, scope, rightActive)
          return
        }
        if (isAssignmentOperator(opKind)) {
          const rhsRoles = inferRoles(bin.right, scope)
          if (opKind === SK.EqualsToken && bin.left.kind === SK.ObjectLiteralExpression) {
            for (const property of (bin.left as ts.ObjectLiteralExpression).properties) {
              if (property.kind === SK.ShorthandPropertyAssignment) {
                const name = (property as ts.ShorthandPropertyAssignment).name.text
                if (rhsRoles.has('generated')) unknown('Unresolved generated API reference', property, true)
                else if (sensitiveProps.has(name) && (rhsRoles.size > 0 || unambiguousConvexProps.has(name))) {
                  unknown(`Unresolved destructured dispatch/write property ${name}`, property, true)
                }
              } else if (property.kind === SK.PropertyAssignment) {
                const prop = property as ts.PropertyAssignment
                if (prop.name.kind === SK.ComputedPropertyName) {
                  const expr = (prop.name as ts.ComputedPropertyName).expression
                  if (TS.isStringLiteralLike(expr)) {
                    const name = expr.text
                    if (sensitiveProps.has(name) && (rhsRoles.size > 0 || unambiguousConvexProps.has(name))) {
                      unknown(`Unresolved destructured dispatch/write property ${name}`, prop, true)
                    }
                  } else if (rhsRoles.size > 0) {
                    unknown('Unresolved computed destructuring', prop, true)
                  }
                } else if (prop.name.kind === SK.Identifier || TS.isStringLiteralLike(prop.name)) {
                  const name = (prop.name as ts.Identifier | ts.StringLiteralLike).text
                  if (rhsRoles.has('generated')) unknown('Unresolved generated API reference', prop, true)
                  else if (sensitiveProps.has(name) && (rhsRoles.size > 0 || unambiguousConvexProps.has(name))) {
                    unknown(`Unresolved destructured dispatch/write property ${name}`, prop, true)
                  }
                }
              }
            }
          }
          const assigned = new Set<string>()
          collectAssignedIdentifiers(bin.left, assigned)
          for (const name of assigned) {
            const bound = lookupBinding(scope, name)
            if (bound) {
              bound.info.mutated = true
              bound.info.isConstSymbol = false
              if (unwrapExpression(bin.left).kind === SK.Identifier) unionInto(bound.info.roles, rhsRoles)
            }
          }
        }
        break
      }
      case SK.Identifier: {
        const id = node as ts.Identifier
        if (isIdentifierReference(id)) {
          if (dynamicCode.has(id.text)) {
            const bound = lookupBinding(scope, id.text)
            if (!bound || bound.scope === rootScope) unknown(`Unresolved runtime dispatch ${id.text}`, id, true)
          }
          if (writeActive && imports.has(id.text) && !seenWriteImports.has(id.text)) {
            const bound = lookupBinding(scope, id.text)
            if (!bound || bound.scope === rootScope) {
              seenWriteImports.add(id.text)
              const imp = imports.get(id.text)!
              dependency(imp.specifier, imp.imported, imp.node, true)
            }
          }
          if (generatedBindings.has(id.text)) {
            const bound = lookupBinding(scope, id.text)
            if (!bound || bound.scope === rootScope) {
              let expression: ts.Expression = id
              while (expression.parent?.kind === SK.PropertyAccessExpression
                && (expression.parent as ts.PropertyAccessExpression).expression === expression) {
                expression = expression.parent as ts.PropertyAccessExpression
              }
              if (!directReference(expression, scope, writeActive, false)) unknown('Unresolved generated API reference', expression, true)
            }
          }
        }
        return
      }
      case SK.PropertyAccessExpression: {
        const pa = node as ts.PropertyAccessExpression
        const name = pa.name.text
        if (reflectMethods.has(name) || indirectMethods.has(name) || sensitiveProps.has(name)) {
          const receiver = unwrapExpression(pa.expression)
          const recvRoles = inferRoles(receiver, scope)
          if (recvRoles.has('reflect') && reflectMethods.has(name)) {
            if (!isTransparentProxyReflectCall(pa, scope)) {
              unknown(`Unresolved Reflect.${name} dispatch`, pa, true)
            }
          }
          if (indirectMethods.has(name)) {
            if (receiver.kind === SK.PropertyAccessExpression && sensitiveProps.has((receiver as ts.PropertyAccessExpression).name.text)) {
              const inner = receiver as ts.PropertyAccessExpression
              const innerRoles = inferRoles(inner.expression, scope)
              if (innerRoles.size > 0 || unambiguousConvexProps.has(inner.name.text)) {
                unknown(`Unresolved indirect .${name} dispatch`, pa, true)
              }
            } else if (receiver.kind === SK.ElementAccessExpression) {
              const innerRoles = inferRoles((receiver as ts.ElementAccessExpression).expression, scope)
              if (innerRoles.size > 0) unknown(`Unresolved indirect .${name} dispatch`, pa, true)
            }
          }
          if (sensitiveProps.has(name) && (recvRoles.size > 0 || unambiguousConvexProps.has(name))) {
            const isDirectCallee = pa.parent?.kind === SK.CallExpression && (pa.parent as ts.CallExpression).expression === pa
            const isTypeOfOnly = pa.parent?.kind === SK.TypeOfExpression
            const isSafeCompare = isStringEqualityCheck(pa)
            const isQueryDef = isConvexQueryDefinitionArg(pa)
            if (!isDirectCallee && !isTypeOfOnly && !isSafeCompare && !isQueryDef) {
              unknown(`Unresolved aliased dispatch/write property ${name}`, pa, true)
            }
          }
        }
        break
      }
      case SK.ElementAccessExpression: {
        const ea = node as ts.ElementAccessExpression
        const receiver = unwrapExpression(ea.expression)
        const recvRoles = inferRoles(receiver, scope)
        if (TS.isStringLiteralLike(ea.argumentExpression)) {
          const key = ea.argumentExpression.text
          if ((recvRoles.has('reflect') && reflectMethods.has(key))
            || recvRoles.has('generated')
            || (recvRoles.size > 0 && (sensitiveProps.has(key) || key === 'db' || key === 'storage' || key === 'scheduler'))
            || unambiguousConvexProps.has(key)) {
            unknown('Unresolved computed dispatch/write edge', ea, true)
          }
        } else if (recvRoles.size > 0) {
          unknown('Unresolved computed dispatch edge', ea, true)
        }
        break
      }
      case SK.CallExpression: {
        const call = node as ts.CallExpression
        if (call.expression.kind === SK.ImportKeyword) {
          const argument = call.arguments[0]
          if (argument && TS.isStringLiteralLike(argument)) dependency(argument.text, '*', call, writeActive)
          else unknown('Unresolved dynamic import', call, true)
        } else if (call.expression.kind === SK.Identifier && byFactory.has((call.expression as ts.Identifier).text)) {
          directReference(call, scope, writeActive)
          return
        } else if (call.expression.kind === SK.PropertyAccessExpression) {
          const pa = call.expression as ts.PropertyAccessExpression
          const method = pa.name.text
          const receiver = pa.expression
          if (dbTableMethods.has(method) || method === 'id' || indexMethods.has(method)
            || writeCalls.has(method) || dispatch.has(method)) {
            const recvRoles = inferRoles(receiver, scope)
            if (dbTableMethods.has(method) && recvRoles.has('db')) {
              const tableArg = call.arguments[0]
              if (tableArg && TS.isStringLiteralLike(tableArg)) edges.tables.add(tableArg.text)
              else if (method === 'query' || method === 'insert' || method === 'normalizeId') edges.dynamicTables = true
            }
            if (method === 'id') {
              const u = unwrapExpression(receiver)
              if (u.kind === SK.Identifier && (u as ts.Identifier).text === 'v') {
                const tableArg = call.arguments[0]
                if (tableArg && TS.isStringLiteralLike(tableArg)) edges.tables.add(tableArg.text)
                else edges.dynamicTables = true
              }
            }
            if (indexMethods.has(method)) {
              const indexArg = call.arguments[0]
              if (indexArg && TS.isStringLiteralLike(indexArg)) edges.indexes.add(indexArg.text)
              else edges.dynamicTables = true
            }
            if (writeActive && (unconditionalWriteMethods.has(method)
              || (method === 'replace' && recvRoles.has('db'))
              || (method === 'delete' && (recvRoles.has('db') || recvRoles.has('storage')))
              || (method === 'store' && recvRoles.has('storage'))
              || (method === 'cancel' && recvRoles.has('scheduler')))) {
              edges.writes = true
            }
            if (dispatch.has(method)) {
              const slot = (method === 'runAfter' || method === 'runAt') ? 1 : 0
              const argument = call.arguments[slot]
              const isDbTableQuery = method === 'query' && recvRoles.has('db')
              if (!isDbTableQuery) {
                if (!argument || !directReference(argument, scope, writeActive)) unknown('Unresolved function dispatch edge', call, true)
              }
            }
          }
        }
        break
      }
      default:
        break
    }
    forEachChild(node, child => visit(child, scope, writeActive))
  }

  for (const rootNode of rootsToAnalyse) visit(rootNode, rootScope, true)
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
  const hasSchemaDelta = Boolean(
    schemaChanges
    && (!schemaChanges.additive || schemaChanges.tables.size > 0 || schemaChanges.indexes.size > 0 || schemaChanges.components.size > 0),
  )
  const schemaNonAdditive = Boolean(schemaChanges && !schemaChanges.additive)
  const global = schemaNonAdditive
    ? (changed.has('convex/schema.ts') ? 'convex/schema.ts' : 'non-additive schema change')
    : [...changed].find((path) => {
        if (path === 'convex/schema.ts') return !schemaChanges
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
  const resolvedDepCache = new Map<string, string | undefined>()

  function resolveDependency(file: string, path: string, specifier: string): string | undefined {
    const cacheKey = `${file}\u0000${specifier}`
    if (resolvedDepCache.has(cacheKey)) return resolvedDepCache.get(cacheKey)
    let target = ts.resolveModuleName(specifier, path, options, ts.sys, resolution).resolvedModule
    if (!target && file.startsWith('server/') && !specifier.startsWith('.') && !isAbsolute(specifier) && nitroRuntime) {
      target = ts.resolveModuleName(specifier, nitroRuntime, options, ts.sys, resolution).resolvedModule
    }
    if (!target) {
      resolvedDepCache.set(cacheKey, undefined)
      return
    }
    // A locked package is an immutable dependency. Packages that dispatch
    // into app code are handled as boundaries above or as opaque handlers.
    if (target.isExternalLibraryImport || target.resolvedFileName.includes('/node_modules/')) {
      resolvedDepCache.set(cacheKey, 'npm:locked')
      return 'npm:locked'
    }
    let resolved = target.resolvedFileName
    if (/\.d\.[cm]?ts$/u.test(resolved)) {
      const sibling = resolved.replace(/\.d\.([cm]?)ts$/u, '.$1js')
      if (!existsSync(sibling)) {
        resolvedDepCache.set(cacheKey, undefined)
        return
      }
      resolved = sibling
    }
    const local = relative(root, resolved)
    const out = local.startsWith('../') ? undefined : local
    resolvedDepCache.set(cacheKey, out)
    return out
  }

  function dependencies(file: string, symbol = '*'): Edges {
    const key = `${file}::${symbol}`
    if (edges.has(key)) return edges.get(key)!
    if (file.startsWith('server/') && !injectedSources.has(file)) {
      const failClosed: Edges = {
        files: new Set(),
        targets: [],
        writeTargets: [],
        unresolved: new Set([unimport ? `Unprepared server auto-imports for ${file}` : 'Nitro unimport auto-import map is unavailable']),
        writes: true,
        tables: new Set(),
        indexes: new Set(),
        components: new Set(),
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
      if (schemaChanges?.components.has('betterAuth')) {
        return { known: true, reason: `${source} -> component schema changed: betterAuth` }
      }
      return { known: true }
    }
    return { known: false }
  }

  function schemaImpact(file: string, parsed: Edges): string | undefined {
    if (!schemaChanges || !schemaChanges.additive) return
    if (!schemaChanges.tables.size && !schemaChanges.indexes.size && !schemaChanges.components.size) return
    for (const table of parsed.tables) {
      if (schemaChanges.tables.has(table)) return `${file} (additive schema change touches table ${table})`
    }
    for (const index of parsed.indexes) {
      if (schemaChanges.indexes.has(index)) return `${file} (additive schema change touches index ${index})`
    }
    for (const component of parsed.components) {
      if (schemaChanges.components.has(component)) return `${file} (additive schema change touches component ${component})`
    }
    const modifiedTables = schemaChanges.modifiedTables ?? schemaChanges.tables
    if (parsed.dynamicTables && (modifiedTables.size || schemaChanges.indexes.size)) {
      return `${file} (dynamic table access under additive schema change)`
    }
  }

  const directMemo = new Map<string, string | null>()
  const unresolvedMemo = new Map<string, string | null>()
  const writeMemo = new Map<string, boolean>()

  function walkDirect(file: string, symbol: string, visited: Set<string>, stack: Set<string>): { reason?: string, hitCycle: boolean } {
    const key = `${file}::${symbol}`
    if (directMemo.has(key)) return { reason: directMemo.get(key) ?? undefined, hitCycle: false }
    if (stack.has(key)) return { reason: undefined, hitCycle: true }
    if (visited.has(key)) return { reason: undefined, hitCycle: false }
    if (allChanges.has(file)) {
      directMemo.set(key, file)
      return { reason: file, hitCycle: false }
    }
    if (file === 'npm:locked' || file.endsWith('.json')) {
      directMemo.set(key, null)
      return { reason: undefined, hitCycle: false }
    }
    const lockedFile = lockedFrameworkAffected(file)
    if (lockedFile.known) {
      directMemo.set(key, lockedFile.reason ?? null)
      return { reason: lockedFile.reason, hitCycle: false }
    }
    if (file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file)) {
      directMemo.set(key, null)
      return { reason: undefined, hitCycle: false }
    }
    visited.add(key)
    stack.add(key)
    const parsed = dependencies(file, symbol)
    const schemaReason = schemaImpact(file, parsed)
    if (schemaReason) {
      stack.delete(key)
      directMemo.set(key, schemaReason)
      return { reason: schemaReason, hitCycle: false }
    }
    let hitCycle = false
    for (const next of parsed.targets) {
      const sub = walkDirect(next.file, next.symbol, visited, stack)
      if (sub.reason) {
        const reason = `${file} -> ${sub.reason}`
        stack.delete(key)
        directMemo.set(key, reason)
        return { reason, hitCycle: false }
      }
      if (sub.hitCycle) hitCycle = true
    }
    stack.delete(key)
    if (!hitCycle) directMemo.set(key, null)
    return { reason: undefined, hitCycle }
  }

  function walkUnresolved(file: string, symbol: string, visited: Set<string>, stack: Set<string>): { reason?: string, hitCycle: boolean } {
    const key = `${file}::${symbol}`
    if (unresolvedMemo.has(key)) return { reason: unresolvedMemo.get(key) ?? undefined, hitCycle: false }
    if (stack.has(key)) return { reason: undefined, hitCycle: true }
    if (visited.has(key)) return { reason: undefined, hitCycle: false }
    if (file === 'npm:locked' || file.endsWith('.json')) {
      unresolvedMemo.set(key, null)
      return { reason: undefined, hitCycle: false }
    }
    if (lockedFrameworkAffected(file).known) {
      unresolvedMemo.set(key, null)
      return { reason: undefined, hitCycle: false }
    }
    if (file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file)) {
      const reason = `opaque runtime dependency ${file}`
      unresolvedMemo.set(key, reason)
      return { reason, hitCycle: false }
    }
    visited.add(key)
    stack.add(key)
    const parsed = dependencies(file, symbol)
    if (parsed.unresolved.size) {
      const reason = `${file}: ${[...parsed.unresolved][0]}`
      stack.delete(key)
      unresolvedMemo.set(key, reason)
      return { reason, hitCycle: false }
    }
    let hitCycle = false
    for (const next of parsed.targets) {
      const sub = walkUnresolved(next.file, next.symbol, visited, stack)
      if (sub.reason) {
        const reason = `${file} -> ${sub.reason}`
        stack.delete(key)
        unresolvedMemo.set(key, reason)
        return { reason, hitCycle: false }
      }
      if (sub.hitCycle) hitCycle = true
    }
    stack.delete(key)
    if (!hitCycle) unresolvedMemo.set(key, null)
    return { reason: undefined, hitCycle }
  }

  function walkMayWrite(path: string, symbol: string, visited: Set<string>, stack: Set<string>): { writes: boolean, hitCycle: boolean } {
    const key = `${path}::${symbol}`
    if (writeMemo.has(key)) return { writes: writeMemo.get(key)!, hitCycle: false }
    if (stack.has(key)) return { writes: false, hitCycle: true }
    if (visited.has(key)) return { writes: false, hitCycle: false }
    if (path === 'npm:locked' || path.endsWith('.json')
      || isKnownReadOnlyFrameworkSource(path) || path.startsWith('npm:@convex-dev/better-auth/src/component/')) {
      writeMemo.set(key, false)
      return { writes: false, hitCycle: false }
    }
    if (path.startsWith('npm:') || path.startsWith('virtual:') || !runtimeSource.test(path)) {
      writeMemo.set(key, true)
      return { writes: true, hitCycle: false }
    }
    visited.add(key)
    stack.add(key)
    const result = dependencies(path, symbol)
    if (result.writes) {
      stack.delete(key)
      writeMemo.set(key, true)
      return { writes: true, hitCycle: false }
    }
    let hitCycle = false
    for (const next of result.writeTargets) {
      const sub = walkMayWrite(next.file, next.symbol, visited, stack)
      if (sub.writes) {
        stack.delete(key)
        writeMemo.set(key, true)
        return { writes: true, hitCycle: false }
      }
      if (sub.hitCycle) hitCycle = true
    }
    stack.delete(key)
    if (!hitCycle) writeMemo.set(key, false)
    return { writes: false, hitCycle }
  }

  function affected(entry: Registration): string | undefined {
    // With identical runtime inputs and identical schema there is no changed target for any edge.
    // This is the only shortcut for opaque or unresolved edges.
    if (!changed.size && !hasSchemaDelta) return
    const locked = lockedFrameworkAffected(entry.source)
    if (locked.known) {
      if (schemaNonAdditive) return `shared runtime input changed: ${global}`
      if (locked.reason) return locked.reason
      if (entry.kind === 'nitro' || entry.kind === 'middleware'
        || entry.kind === 'nitro-plugin' || entry.kind === 'nitro-module' || entry.kind === 'nitro-error-handler') {
        const nitroGlobal = [...changed].find(path => globalPrefixes.some(prefix => path.startsWith(prefix)))
        if (nitroGlobal) return `shared runtime input changed: ${nitroGlobal}`
      }
      return
    }
    if (global) return `shared runtime input changed: ${global}`

    const target = 'target' in entry ? registrations.get(entry.target) : undefined
    if ('target' in entry && !target) throw new Error(`Unresolved registered target ${entry.target}`)
    if (target) {
      const targetLocked = lockedFrameworkAffected(target.source)
      if (targetLocked.known) return targetLocked.reason
    }

    if (entry.kind === 'cron') {
      if (baseRegistrations) {
        const prior = baseRegistrations.get(entry.id)
        if (!prior || !('schedule' in prior)
          || !isDeepStrictEqual([prior.schedule, prior.target, prior.args], [entry.schedule, entry.target, entry.args])) {
          return 'cron schedule definition changed'
        }
      } else if (allChanges.has(entry.source)) {
        return entry.source
      }
      const targetSymbol = entryExportSymbol(target!)
      return walkDirect(target!.source, targetSymbol, new Set(), new Set()).reason
        ?? walkUnresolved(target!.source, targetSymbol, new Set(), new Set()).reason
    }
    if (entry.kind === 'scheduled') {
      const targetSymbol = entryExportSymbol(target!)
      return walkDirect(target!.source, targetSymbol, new Set(), new Set()).reason
        ?? walkUnresolved(target!.source, targetSymbol, new Set(), new Set()).reason
    }

    const entrySymbol = entryExportSymbol(entry)
    return walkDirect(entry.source, entrySymbol, new Set(), new Set()).reason
      ?? walkUnresolved(entry.source, entrySymbol, new Set(), new Set()).reason
  }

  function mayWrite(entry: Registration): boolean {
    if (entry.kind === 'nitro-plugin' || entry.kind === 'nitro-module' || entry.kind === 'nitro-error-handler') {
      return false
    }
    const target = 'target' in entry ? registrations.get(entry.target) : entry
    if (target && 'functionKind' in target && target.functionKind !== 'action') {
      return target.functionKind === 'mutation'
    }
    if (entry.kind === 'convex-http' && entry.method === 'GET' && entry.route === '/.well-known/openid-configuration') {
      return false
    }
    if (isKnownReadOnlyFrameworkSource(entry.source)) return false
    if (entry.kind === 'cron' || entry.kind === 'scheduled') {
      return target ? walkMayWrite(target.source, entryExportSymbol(target), new Set(), new Set()).writes : false
    }
    return walkMayWrite(entry.source, entryExportSymbol(entry), new Set(), new Set()).writes
  }
  return { affected, mayWrite }
}
