import { existsSync, globSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { isMeasurementPlaneTable, ordinaryAllowedMeasurementTables } from './inert'
import type { ExtraRead, RegisteredFunction, Registration } from './model'
import type { ServerUnimport } from './nitro-config'
import type { ProvedStatus } from './proved'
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
const storageMethods = new Set(['store', 'delete', 'get', 'getUrl', 'getMetadata', 'generateUploadUrl'])
const unconditionalWriteMethods = new Set(['mutation', 'runMutation', 'insert', 'patch', 'runAfter', 'runAt'])
const convexHandlerWrappers = new Set([
  'query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction', 'httpAction',
  'defineTeachingRead', 'defineTeachingMutation',
])
const pureConstructors = new Set(['Set', 'Map', 'WeakMap', 'WeakSet', 'RegExp', 'URL', 'TextEncoder', 'TextDecoder'])
const pureLockedSpecifiers = new Set(['convex/values', 'convex/server', 'zod', '@internationalized/date'])
const pureReadMethods = new Set([
  'join', 'trim', 'split', 'slice', 'concat',
  'has', 'includes', 'startsWith', 'endsWith', 'indexOf', 'toLowerCase', 'toUpperCase', 'at',
  'values', 'keys', 'entries',
])
const schemaRootCallees = new Set(['defineSchema', 'defineTable'])
const schemaTableMethods = new Set(['index', 'searchIndex', 'vectorIndex'])
const schemaTableOnlyCallees = new Set(['defineTable'])
const zodRootFactories = new Set([
  'string', 'number', 'bigint', 'boolean', 'date', 'symbol', 'undefined', 'null',
  'void', 'any', 'unknown', 'never', 'nan', 'literal', 'enum', 'nativeEnum',
  'object', 'strictObject', 'looseObject', 'array', 'tuple', 'record', 'map', 'set',
  'union', 'discriminatedUnion', 'intersection', 'custom', 'instanceof', 'lazy',
  'promise', 'function', 'preprocess', 'pipe', 'templateLiteral', 'file',
  'email', 'url', 'uuid', 'guid', 'cuid', 'cuid2', 'ulid', 'ipv4', 'ipv6',
  'cidrv4', 'cidrv6', 'base64', 'base64url', 'e164', 'jwt', 'int', 'int32',
  'uint32', 'float32', 'float64', 'int64', 'uint64', 'stringbool', 'json',
])
const zodCoerceFactories = new Set([
  'string', 'number', 'boolean', 'bigint', 'date',
])
const zodBuilderMethods = new Set([
  'optional', 'nullable', 'nullish', 'default', 'prefault', 'nonoptional',
  'refine', 'superRefine', 'check', 'readonly', 'describe', 'brand',
  'pick', 'omit', 'extend', 'safeExtend', 'merge', 'partial', 'required',
  'passthrough', 'strict', 'strip', 'catchall', 'keyof',
  'array', 'or', 'and', 'pipe', 'transform', 'catch', 'overwrite',
  'min', 'max', 'length', 'gt', 'gte', 'lt', 'lte', 'positive', 'nonnegative',
  'negative', 'nonpositive', 'multipleOf', 'step', 'int', 'finite', 'safe',
  'nonempty', 'regex', 'includes', 'startsWith', 'endsWith', 'trim',
  'toLowerCase', 'toUpperCase', 'normalize', 'lowercase', 'uppercase',
  'email', 'url', 'uuid', 'cuid', 'cuid2', 'ulid', 'datetime', 'date', 'time', 'ip',
])
const statelessBuiltinErrorClasses = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError', 'AggregateError',
])
function isLockedStatelessErrorClass(resolved: string | undefined, specifier: string, imported: string): boolean {
  return resolved === 'npm:locked' && specifier === 'convex/values' && imported === 'ConvexError'
}
const nonEscapingQueryMethods = new Set([
  'includes', 'indexOf', 'lastIndexOf', 'join',
  'has', 'startsWith', 'endsWith', 'trim', 'toLowerCase', 'toUpperCase',
])
const safeImmutableReadMethods = new Set([
  ...nonEscapingQueryMethods,
  'some', 'every', 'find', 'map', 'filter', 'flatMap',
  'slice', 'concat', 'entries', 'keys', 'values', 'at', 'test', 'split',
])
const mutatingPropertyMethods = new Set([
  'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
  'set', 'add', 'delete', 'clear',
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

const CAPABILITY_MANIFEST_PATH = 'shared/learn-v2-measurement-storage-manifest.ts'
const TEACHING_DELIVERY_PATH = 'server/utils/teaching-delivery.ts'
const TEACHING_EPOCH_REGISTRY_PATH = 'convex/lib/learnV2TeachingEpochRegistry.ts'
const TEACHING_EPOCH_FLAG_PATH = 'convex/lib/learnV2TeachingEpochFlag.ts'

type ReceiverRole = 'ctx' | 'db' | 'system' | 'storage' | 'scheduler' | 'client' | 'generated' | 'reflect' | 'global'

type InitSource =
  | { kind: 'expr', expr: ts.Expression }
  | { kind: 'arraySlice', elements: readonly ts.Expression[] }

type BindingInfo = {
  roles: Set<ReceiverRole>
  isConstSymbol: boolean
  isConst: boolean
  constInit?: ts.Expression
  forOfIterable?: ts.Expression
  initSources?: InitSource[]
  fnNode?: ts.FunctionLikeDeclarationBase
  mutated: boolean
}

type TypeImportBinding = {
  specifier: string
  imported: string
}

type TypeExportBinding =
  | { kind: 'local', name: string }
  | { kind: 'reexport', specifier: string, imported: string }

type ModuleLookup = {
  readModule: (file: string) => { parsed: ParsedModule, resolve: (specifier: string) => string | undefined } | undefined
  capabilityFlags?: () => Readonly<Record<string, boolean>> | undefined
  teachingDeliveryResult?: () => boolean | undefined
  teachingEpochsEmpty?: () => 'frozen' | 'unfrozen' | undefined
  teachingEpochFlagOff?: () => boolean | undefined
  capabilityPredicateResult?: (file: string, exportName: string) => boolean | undefined
  resolveExportedType?: (file: string, exportName: string, seen?: Set<string>) => Set<ReceiverRole>
  resolveExportedReturnRoles?: (file: string, exportName: string, seen?: Set<string>) => Set<ReceiverRole>
  isPureCallee?: (file: string, exportName: string) => boolean
  isPureValidatorHelper?: (file: string, localName: string, convexOnly?: boolean) => boolean
  isValidatorHelperExport?: (file: string, exportName: string, convexOnly?: boolean) => boolean
  isValidatorExport?: (file: string, exportName: string, convexOnly?: boolean) => boolean
  provedModules?: ReadonlyMap<string, ProvedStatus>
  effectiveSideEffectsCache?: WeakMap<ParsedModule, readonly ts.Node[]>
}

type Scope = {
  parent?: Scope
  owner?: ts.Node
  bindings: Map<string, BindingInfo>
  typeParams: Map<string, Set<ReceiverRole>>
}

const nonRuntimePrefix = /^(?:tests\/|e2e\/|scripts\/|_bmad-output\/|\.github\/|\.agents\/|\.claude\/|\.windsurf\/|\.cursor\/|\.vscode\/)/u
const nonRuntimeRootFile = /^(?:AGENTS\.md|CLAUDE\.md|CONTEXT\.md|CONTRIBUTING\.md|DESIGN\.md|README\.md|SECURITY\.md|THIRD_PARTY_NOTICES\.md|CHANGELOG\.md|LICENSE(?:\.[A-Za-z0-9-]+)?|\.gitleaks\.toml|\.gitignore|\.editorconfig|\.prettier(?:rc(?:\.[^/]+)?|ignore)|eslint\.config\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|skills-lock\.json|stitch\.json|\.stitch-project\.json)$/u

export function isRuntimeChange(file: string) {
  // Only paths whose role is known to be outside the application are ignored.
  return !nonRuntimePrefix.test(file)
    && !nonRuntimeRootFile.test(file)
    && !docOnlyPath.test(file)
    && !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)
    && !/^vitest[.\w-]*\.ts$/u.test(file)
}

const crossEffortAliasPrefix = /(?:^|\/)tests\/capability-off-parity\/efforts\/(.+)$/u

function resolveRealPath(target: string): string {
  const tail: string[] = []
  let cur = resolve(target)
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) return cur
    tail.push(basename(cur))
    cur = parent
  }
  return tail.length ? join(realpathSync(cur), ...tail.reverse()) : realpathSync(cur)
}

function isImportMetaNode(node: ts.Expression): boolean {
  return ts.isMetaProperty(node) && node.keywordToken === SK.ImportKeyword
}

// Effort folders must stay self-contained so editing one effort cannot silently
// alter another effort without replaying it.
export function assertIsolatedEfforts(effortsDir: string) {
  if (!existsSync(effortsDir)) return
  const effortsRoot = realpathSync(effortsDir)
  for (const entry of readdirSync(effortsRoot, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new Error(`Symlinked effort entry ${entry.name} is forbidden`)
    }
    if (!entry.isDirectory()) continue
    const effort = entry.name
    const dir = join(effortsRoot, effort)
    const files = globSync('**/*.{ts,tsx,js,jsx,mts,mjs,cts,cjs}', { cwd: dir }).sort()
    for (const relInEffort of files) {
      const filePath = join(dir, relInEffort)
      const label = `${effort}/${relInEffort}`
      const realFile = realpathSync(filePath)
      const relToEffort = relative(dir, realFile).replaceAll('\\', '/')
      if (!relToEffort || relToEffort.startsWith('..') || isAbsolute(relToEffort)) {
        throw new Error(`Symlink in effort ${label} escapes effort folder`)
      }
      const source = readFileSync(filePath, 'utf8')
      const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true)
      const checkResolved = (targetPath: string, rawSpec: string) => {
        const realTarget = resolveRealPath(targetPath)
        const rel = relative(effortsRoot, realTarget).replaceAll('\\', '/')
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
          const targetEffort = rel.split('/')[0]
          if (targetEffort && targetEffort !== effort) {
            throw new Error(`Cross-effort import from ${label} to effort ${targetEffort}: ${rawSpec}`)
          }
        }
      }
      const checkSpecifier = (spec: string) => {
        const stripped = spec.replace(/[?#].*$/u, '')
        if (stripped.startsWith('file://')) {
          let targetPath: string
          try {
            targetPath = fileURLToPath(stripped)
          } catch {
            throw new Error(`Invalid file URL import in effort ${label}: ${spec}`)
          }
          checkResolved(targetPath, spec)
          return
        }
        if (stripped.startsWith('.') || isAbsolute(stripped)) {
          checkResolved(resolve(dirname(filePath), stripped), spec)
          return
        }
        const aliasMatch = crossEffortAliasPrefix.exec(stripped.replaceAll('\\', '/'))
        if (aliasMatch) {
          checkResolved(resolve(effortsRoot, aliasMatch[1]!), spec)
        }
      }
      const scan = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          if (ts.isStringLiteralLike(node.moduleSpecifier)) checkSpecifier(node.moduleSpecifier.text)
          else throw new Error(`Dynamic module specifier in effort ${label} is forbidden`)
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
          if (ts.isStringLiteralLike(node.moduleReference.expression)) checkSpecifier(node.moduleReference.expression.text)
          else throw new Error(`Dynamic require in effort ${label} is forbidden`)
        } else if (ts.isImportTypeNode(node)) {
          if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
            checkSpecifier(node.argument.literal.text)
          }
        } else if (ts.isCallExpression(node)) {
          if (node.expression.kind === SK.ImportKeyword) {
            const arg = node.arguments[0]
            if (arg && ts.isStringLiteralLike(arg)) checkSpecifier(arg.text)
            else throw new Error(`Dynamic import in effort ${label} is forbidden`)
          } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
            const arg = node.arguments[0]
            if (arg && ts.isStringLiteralLike(arg)) checkSpecifier(arg.text)
            else throw new Error(`Dynamic require in effort ${label} is forbidden`)
          } else if (ts.isPropertyAccessExpression(node.expression)
            && ts.isIdentifier(node.expression.expression)
            && node.expression.expression.text === 'require'
            && node.expression.name.text === 'resolve') {
            const arg = node.arguments[0]
            if (arg && ts.isStringLiteralLike(arg)) checkSpecifier(arg.text)
            else throw new Error(`Dynamic require.resolve in effort ${label} is forbidden`)
          } else if (ts.isPropertyAccessExpression(node.expression)
            && (node.expression.name.text === 'glob' || node.expression.name.text === 'globEager')
            && isImportMetaNode(node.expression.expression)) {
            throw new Error(`import.meta.glob in effort ${label} is forbidden`)
          } else if (ts.isElementAccessExpression(node.expression)
            && isImportMetaNode(node.expression.expression)) {
            throw new Error(`import.meta.glob in effort ${label} is forbidden`)
          }
        }
        forEachChild(node, scan)
      }
      scan(sf)
    }
  }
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
  inserts: boolean
  storage: boolean
  schedulerCancel: boolean
  dbSystem: boolean
}

export type DispositionOptions = {
  unimport?: ServerUnimport
  nitroRuntime?: string
  schemaChanges?: SchemaChanges
  baseRegistrations?: ReadonlyMap<string, Registration>
  proved?: ReadonlyMap<string, ProvedStatus>
  baseSource?: (file: string) => string | undefined
}

export type ProvedCall = { caller: string, module: string, symbol: string, proved: boolean }

type Unit = { names: string[], text: string, mutable: boolean, refs: Set<string> }
type EmittedModule = {
  bindings: Map<string, { specifier: string, imported: string }>
  order: string[]
  sideEffects: string[]
  functions: Map<string, Unit>
  state: Unit[]
  exports: Map<string, string | null>
  wildcard: boolean
}

const generatedServer = 'convex/_generated/server.js'
const builderKinds = new Set(['query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction'])

function references(node: ts.Node) {
  const refs = new Set<string>()
  const scan = (child: ts.Node) => {
    if (ts.isIdentifier(child) && isIdentifierReference(child)) refs.add(child.text)
    if (ts.isExportSpecifier(child)) refs.add((child.propertyName ?? child.name).text)
    ts.forEachChild(child, scan)
  }
  scan(node)
  return refs
}

function primitive(node: ts.Expression | undefined) {
  return !!node && (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    || node.kind === SK.TrueKeyword || node.kind === SK.FalseKeyword || node.kind === SK.NullKeyword
    || (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)))
}

type ParsedEmitted = {
  emitted: ts.SourceFile
  printer: ts.Printer
  bindings: Map<string, { specifier: string, imported: string }>
  order: string[]
  sideEffects: string[]
}

function parseEmitted(file: string, source: string): ParsedEmitted | undefined {
  const output = ts.transpileModule(source, {
    fileName: file,
    reportDiagnostics: false,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true, isolatedModules: true, verbatimModuleSyntax: false },
  }).outputText
  const emitted = ts.createSourceFile(`${file}.mjs`, output, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
  const printer = ts.createPrinter({ removeComments: true })
  const bindings = new Map<string, { specifier: string, imported: string }>()
  const order: string[] = []
  const sideEffects: string[] = []
  for (const statement of emitted.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    if (!ts.isStringLiteral(statement.moduleSpecifier)) return
    const specifier = statement.moduleSpecifier.text
    order.push(specifier)
    const clause = statement.importClause
    if (!clause) {
      sideEffects.push(specifier)
      continue
    }
    const bind = (local: string, imported: string) => {
      if (bindings.has(local)) return false
      bindings.set(local, { specifier, imported })
      return true
    }
    if (clause.name && !bind(clause.name.text, 'default')) return
    const named = clause.namedBindings
    if (named && ts.isNamespaceImport(named) && !bind(named.name.text, '*')) return
    if (named && ts.isNamedImports(named)) {
      for (const element of named.elements) {
        if (!bind(element.name.text, (element.propertyName ?? element.name).text)) return
      }
    }
  }
  return { emitted, printer, bindings, order, sideEffects }
}

// Type-only edits, comments and formatting do not reach the emitted module.
// Functions, registrations, and pure top-level const/class bindings are compared
// one by one; mutable containers (Map/Set), let/var, and side-effecting statements
// remain module state compared as a whole.
function emittedModule(
  parsed: ParsedEmitted,
  builder: (local: string, binding: { specifier: string, imported: string }, exportedName?: string) => boolean,
  pureFactory?: (local: string, binding: { specifier: string, imported: string }) => boolean,
  isConvexExport?: (name: string) => boolean,
  readOnlyCallee?: (callee: ts.Identifier, binding: { specifier: string, imported: string } | undefined) => boolean,
  localPureValidatorHelper?: (name: string, convexOnly?: boolean) => boolean,
  isAnchoredImmutableConst?: (name: string) => boolean,
  isImportedValidator?: (binding: { specifier: string, imported: string }, convexOnly?: boolean) => boolean,
  isImportedValidatorHelper?: (binding: { specifier: string, imported: string }, convexOnly?: boolean) => boolean,
  isImportedImmutableClass?: (binding: { specifier: string, imported: string }) => boolean,
  isImportedPrimitive?: (binding: { specifier: string, imported: string }) => boolean,
): EmittedModule | undefined {
  const { emitted, printer, bindings, order, sideEffects } = parsed
  const print = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, emitted)
  const module: EmittedModule = { bindings, order, sideEffects, functions: new Map(), state: [], exports: new Map(), wildcard: false }
  const emittedLocalConsts = new Map<string, ts.VariableDeclaration>()
  const emittedLocalClasses = new Map<string, ts.ClassDeclaration>()
  const emittedLocalDeclCounts = new Map<string, number>()
  for (const stmt of emitted.statements) {
    if (ts.isVariableStatement(stmt)) {
      const isConst = (stmt.declarationList.flags & NF.Const) !== 0
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          emittedLocalDeclCounts.set(decl.name.text, (emittedLocalDeclCounts.get(decl.name.text) ?? 0) + 1)
          if (isConst && decl.initializer) emittedLocalConsts.set(decl.name.text, decl)
        } else {
          const boundNames: string[] = []
          collectBoundNames(decl.name, boundNames)
          for (const boundName of boundNames) {
            emittedLocalDeclCounts.set(boundName, (emittedLocalDeclCounts.get(boundName) ?? 0) + 1)
          }
        }
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      emittedLocalDeclCounts.set(stmt.name.text, (emittedLocalDeclCounts.get(stmt.name.text) ?? 0) + 1)
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      emittedLocalDeclCounts.set(stmt.name.text, (emittedLocalDeclCounts.get(stmt.name.text) ?? 0) + 1)
      emittedLocalClasses.set(stmt.name.text, stmt)
    } else if (ts.isEnumDeclaration(stmt)) {
      emittedLocalDeclCounts.set(stmt.name.text, (emittedLocalDeclCounts.get(stmt.name.text) ?? 0) + 1)
    }
  }
  const resolveEmittedLocalConst = (name: string): { decl: ts.VariableDeclaration, init: ts.Expression } | undefined => {
    if (emittedLocalDeclCounts.get(name) !== 1) return undefined
    const decl = emittedLocalConsts.get(name)
    if (!decl?.initializer || isNameMutatedInSubtree(emitted, name)) return undefined
    return { decl, init: decl.initializer }
  }
  const isRegistrationCall = (node: ts.CallExpression, exportedName: string | undefined): boolean => {
    if (!ts.isIdentifier(node.expression) || node.arguments.length < 1) return false
    const name = node.expression.text
    const binding = module.bindings.get(name)
    if (!binding || isNameShadowedAt(node.expression, name, 'import') || !builder(name, binding, exportedName)) return false
    return node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
  }
  const isLocalValidatorHelperCall = (node: ts.CallExpression, convexOnly = false): boolean => {
    if (!ts.isIdentifier(node.expression)) return false
    const name = node.expression.text
    const binding = module.bindings.get(name)
    if (binding) {
      return binding.imported !== '*'
        && !isNameShadowedAt(node.expression, name, 'import')
        && Boolean(isImportedValidatorHelper?.(binding, convexOnly))
        && node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
    }
    if (isNameShadowedAt(node.expression, name, 'top-level-local')) return false
    return Boolean(localPureValidatorHelper?.(name, convexOnly)) && node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
  }
  const isEmittedValidatorRoot = (node: ts.Expression, depth = 0): boolean => {
    if (depth > 3) return false
    const expr = unwrapExpression(node)
    if (ts.isPropertyAccessExpression(expr)) {
      const inner = unwrapExpression(expr.expression)
      if (ts.isPropertyAccessExpression(inner) && (inner.name.text === 'shape' || inner.name.text === 'fields')) {
        return isEmittedValidatorRoot(inner.expression, depth + 1)
      }
      return false
    }
    if (ts.isElementAccessExpression(expr)) {
      const inner = unwrapExpression(expr.expression)
      if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'options'
        && isPureConstValue(expr.argumentExpression)) {
        return isEmittedValidatorRoot(inner.expression, depth + 1)
      }
      return false
    }
    if (ts.isCallExpression(expr)) {
      if (isLocalValidatorHelperCall(expr)) return true
      return isPureValidatorChain(expr, isPureConstValue, module.bindings, child => isEmittedValidatorRoot(child, depth + 1))
    }
    if (ts.isIdentifier(expr)) {
      const binding = module.bindings.get(expr.text)
      if (binding) {
        return !isNameShadowedAt(expr, expr.text, 'import') && Boolean(isImportedValidator?.(binding, false))
      }
      if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return false
      const local = resolveEmittedLocalConst(expr.text)
      if (!local || hasPropertyMutationInSubtree(emitted, expr.text)) return false
      const localInit = unwrapExpression(local.init)
      if (ts.isCallExpression(localInit)) {
        return isLocalValidatorHelperCall(localInit)
          || isPureValidatorChain(localInit, isPureConstValue, module.bindings, child => isEmittedValidatorRoot(child, depth + 1))
      }
      return isEmittedValidatorRoot(localInit, depth + 1)
    }
    return false
  }
  const isPureFactoryCall = (node: ts.CallExpression): boolean => {
    if (!ts.isIdentifier(node.expression)) return false
    const name = node.expression.text
    const binding = module.bindings.get(name)
    if (binding) {
      return !isNameShadowedAt(node.expression, name, 'import')
        && Boolean(pureFactory?.(name, binding))
        && node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
    }
    if (name === 'Symbol' && !isNameShadowedAt(node.expression, 'Symbol', 'global')) {
      return node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
    }
    return isLocalValidatorHelperCall(node)
  }
  const isPureConstValue = (node: ts.Expression): boolean => {
    const expr = unwrapExpression(node)
    if (isPrimitiveValueExpr(expr) || ts.isIdentifier(expr)
      || ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      return true
    }
    if (ts.isClassExpression(expr)) return isPureClassLike(expr, isPureConstValue)
    if (ts.isPrefixUnaryExpression(expr)) {
      return expr.operator !== SK.PlusPlusToken && expr.operator !== SK.MinusMinusToken
        && isPureConstValue(expr.operand)
    }
    if (ts.isBinaryExpression(expr)) {
      return !isAssignmentOperator(expr.operatorToken.kind)
        && isPureConstValue(expr.left) && isPureConstValue(expr.right)
    }
    if (ts.isConditionalExpression(expr)) {
      return isPureConstValue(expr.condition) && isPureConstValue(expr.whenTrue) && isPureConstValue(expr.whenFalse)
    }
    if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(span => isPureConstValue(span.expression))
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.every(el => ts.isSpreadElement(el) ? isPureConstValue(el.expression) : isPureConstValue(el))
    }
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.every((prop) => {
        if (prop.name && ts.isComputedPropertyName(prop.name) && !isPureConstValue(prop.name.expression)) return false
        if (ts.isPropertyAssignment(prop)) return isPureConstValue(prop.initializer)
        if (ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop) || ts.isAccessor(prop)) return true
        if (ts.isSpreadAssignment(prop)) return isPureConstValue(prop.expression)
        return false
      })
    }
    if (ts.isPropertyAccessExpression(expr)) return isPureConstValue(expr.expression)
    if (ts.isElementAccessExpression(expr)) {
      return isPureConstValue(expr.expression) && isPureConstValue(expr.argumentExpression)
    }
    if (ts.isNewExpression(expr)) {
      return ts.isIdentifier(expr.expression) && pureConstructors.has(expr.expression.text)
        && !isNameShadowedAt(expr.expression, expr.expression.text, 'global')
        && (expr.arguments ?? []).every(arg => checkCallArg(arg, isPureConstValue))
    }
    if (ts.isCallExpression(expr)) {
      if (isPureValidatorChain(expr, isPureConstValue, module.bindings, isEmittedValidatorRoot)) return true
      if (isPureSchemaChain(expr, isPureConstValue, module.bindings)) return true
      if (isRegistrationCall(expr, undefined) || isPureFactoryCall(expr)) return true
      const callee = unwrapExpression(expr.expression)
      if (ts.isPropertyAccessExpression(callee)) {
        return isPurePropertyMethodCall(expr, callee, isPureConstValue)
      }
    }
    return false
  }
  const isKnownImmutableFactoryCall = (node: ts.CallExpression): boolean => {
    if (!ts.isIdentifier(node.expression)) return false
    const name = node.expression.text
    const binding = module.bindings.get(name)
    if (binding) {
      return !isNameShadowedAt(node.expression, name, 'import')
        && binding.specifier === 'convex/server' && binding.imported === 'makeFunctionReference'
        && node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
    }
    if (name === 'Symbol' && !isNameShadowedAt(node.expression, 'Symbol', 'global')) {
      return node.arguments.every(arg => checkCallArg(arg, isPureConstValue))
    }
    return isLocalValidatorHelperCall(node)
  }
  const isEmittedPrimitiveConst = (node: ts.Expression, seen = new Set<string>()): boolean =>
    isPurePrimitiveConstExpr(node, (ident) => {
      const binding = module.bindings.get(ident.text)
      if (binding) {
        return binding.imported !== '*' && !isNameShadowedAt(ident, ident.text, 'import')
          && Boolean(isImportedPrimitive?.(binding))
      }
      if (isNameShadowedAt(ident, ident.text, 'top-level-local') || seen.has(ident.text)) return false
      const local = resolveEmittedLocalConst(ident.text)
      if (!local) return false
      seen.add(ident.text)
      const ok = isEmittedPrimitiveConst(local.init, seen)
      seen.delete(ident.text)
      return ok
    })
  const isDeeplyImmutableExpr = (node: ts.Expression): boolean => {
    const expr = unwrapExpression(node)
    if (isPrimitiveValueExpr(expr) || isEmittedPrimitiveConst(expr) || ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return true
    if (ts.isCallExpression(expr)) {
      if (isPureValidatorChain(expr, isPureConstValue, module.bindings, isEmittedValidatorRoot)) return true
      if (isRegistrationCall(expr, undefined) || isKnownImmutableFactoryCall(expr)) return true
      const callee = unwrapExpression(expr.expression)
      if (ts.isPropertyAccessExpression(callee)) {
        const root = unwrapExpression(callee.expression)
        if (ts.isIdentifier(root) && root.text === 'Object' && callee.name.text === 'freeze'
          && !isNameShadowedAt(root, 'Object', 'global') && expr.arguments.length === 1) {
          const arg = unwrapExpression(expr.arguments[0]!)
          if (ts.isObjectLiteralExpression(arg)) {
            return arg.properties.every(prop =>
              (ts.isPropertyAssignment(prop) && isDeeplyImmutableExpr(prop.initializer))
              || ts.isMethodDeclaration(prop))
          }
          if (ts.isArrayLiteralExpression(arg)) {
            return arg.elements.every(el => !ts.isSpreadElement(el) && isDeeplyImmutableExpr(el))
          }
        }
      }
    }
    return false
  }
  const isShallowContainerOfDeeplyImmutable = (node: ts.Expression): boolean => {
    const expr = unwrapExpression(node)
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.every(prop =>
        (ts.isPropertyAssignment(prop) && isDeeplyImmutableExpr(prop.initializer))
        || ts.isMethodDeclaration(prop))
    }
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.every(el => !ts.isSpreadElement(el) && isDeeplyImmutableExpr(el))
    }
    return false
  }
  const isReadOnlyCallee = readOnlyCallee
    ? (callee: ts.Identifier) => readOnlyCallee(callee, module.bindings.get(callee.text))
    : undefined
  const classifyConst = (
    declaration: ts.VariableDeclaration,
    exported: boolean,
  ): 'impure' | 'immutable' | 'mutable-pure' => {
    if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return 'impure'
    const name = declaration.name.text
    const init = unwrapExpression(declaration.initializer)
    if (exported && isConvexExport?.(name)) {
      return ts.isCallExpression(init) && isRegistrationCall(init, name) ? 'immutable' : 'impure'
    }
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return 'immutable'
    if (ts.isCallExpression(init) && isRegistrationCall(init, exported ? name : undefined)) return 'immutable'
    if (!isPureConstValue(init)) return 'impure'
    if (isDeeplyImmutableExpr(init)) return 'immutable'
    if (isAnchoredImmutableConst?.(name)) return 'immutable'
    if (isStaticConvexValidatorObject(
      init,
      isPureConstValue,
      module.bindings,
      emitted,
      resolveEmittedLocalConst,
      isReadOnlyCallee,
      0,
      name => Boolean(localPureValidatorHelper?.(name, true)),
      binding => Boolean(isImportedValidator?.(binding, true)),
    ) && !isBindingPotentiallyMutated(emitted, name, declaration, true, module.bindings, isReadOnlyCallee)) {
      return 'immutable'
    }
    const contentsDeeplyImmutable = isShallowContainerOfDeeplyImmutable(init)
    if (!exported && !isBindingPotentiallyMutated(emitted, name, declaration, contentsDeeplyImmutable, module.bindings, isReadOnlyCallee)) return 'immutable'
    return 'mutable-pure'
  }
  const isImmutableEmittedClass = (stmt: ts.ClassDeclaration, seen = new Set<string>()): boolean => {
    if (!isPureClassLike(stmt, isPureConstValue) || hasMutableStaticMember(stmt)) return false
    const name = stmt.name?.text
    if (name) {
      if (seen.has(name)) return false
      seen.add(name)
      if (isNameMutatedInSubtree(emitted, name) || hasPropertyMutationInSubtree(emitted, name)) {
        seen.delete(name)
        return false
      }
    }
    let ok = true
    for (const baseExpr of extendsExpressions(stmt)) {
      const base = unwrapExpression(baseExpr)
      if (ts.isIdentifier(base)) {
        const binding = module.bindings.get(base.text)
        if (binding) {
          if (binding.imported === '*' || isNameShadowedAt(base, base.text, 'import')
            || !isImportedImmutableClass?.(binding)) {
            ok = false
            break
          }
          continue
        }
        if (emittedLocalClasses.has(base.text) && emittedLocalDeclCounts.get(base.text) === 1
          && !isNameShadowedAt(base, base.text, 'top-level-local')) {
          if (!isImmutableEmittedClass(emittedLocalClasses.get(base.text)!, seen)) {
            ok = false
            break
          }
          continue
        }
        if (!emittedLocalDeclCounts.has(base.text)
          && statelessBuiltinErrorClasses.has(base.text)
          && !isNameShadowedAt(base, base.text, 'global')) {
          continue
        }
        ok = false
        break
      }
      if (ts.isPropertyAccessExpression(base) && ts.isIdentifier(base.expression)) {
        const ns = base.expression
        const binding = module.bindings.get(ns.text)
        if (binding?.imported === '*' && !isNameShadowedAt(ns, ns.text, 'import')
          && isImportedImmutableClass?.({ specifier: binding.specifier, imported: base.name.text })) {
          continue
        }
      }
      ok = false
      break
    }
    if (name) seen.delete(name)
    return ok
  }
  const addUnit = (name: string, text: string, node: ts.Node, mutable = false) => {
    if (module.functions.has(name)) return false
    module.functions.set(name, { names: [name], text, mutable, refs: references(node) })
    return true
  }
  for (const statement of emitted.statements) {
    if (ts.isImportDeclaration(statement)) continue
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) ?? [] : []
    const exported = modifiers.some(item => item.kind === SK.ExportKeyword)
    const isDefault = modifiers.some(item => item.kind === SK.DefaultKeyword)
    if (ts.isFunctionDeclaration(statement) && statement.body) {
      const name = statement.name?.text ?? 'default'
      if (!addUnit(name, print(statement), statement, false)) return
      if (exported) module.exports.set(isDefault ? 'default' : name, name)
      continue
    }
    if (ts.isClassDeclaration(statement) && statement.name && isPureClassLike(statement, isPureConstValue)) {
      const name = statement.name.text
      const mutable = !isImmutableEmittedClass(statement)
      if (!addUnit(name, print(statement), statement, mutable)) return
      if (exported) module.exports.set(isDefault ? 'default' : name, name)
      continue
    }
    if (ts.isVariableStatement(statement) && (statement.declarationList.flags & NF.Const)) {
      const classifications = statement.declarationList.declarations.map(decl => classifyConst(decl, exported))
      if (classifications.every(kind => kind !== 'impure')) {
        for (let i = 0; i < statement.declarationList.declarations.length; i += 1) {
          const declaration = statement.declarationList.declarations[i]!
          const name = (declaration.name as ts.Identifier).text
          const mutable = classifications[i] === 'mutable-pure'
          if (!addUnit(name, `${exported ? 'export ' : ''}const ${print(declaration)}`, declaration, mutable)) return
          if (exported) module.exports.set(name, name)
        }
        continue
      }
    }
    const names: string[] = []
    let mutable = !ts.isExpressionStatement(statement) && !ts.isExportDeclaration(statement) && !ts.isExportAssignment(statement)
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) collectBoundNames(declaration.name, names)
      mutable = !(statement.declarationList.flags & NF.Const) || !statement.declarationList.declarations.every(item => primitive(item.initializer))
    } else if ((ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
      names.push(statement.name.text)
    }
    if (exported) for (const name of names) module.exports.set(name, name)
    if (exported && isDefault) module.exports.set('default', names[0] ?? null)
    if (ts.isExportAssignment(statement)) module.exports.set('default', ts.isIdentifier(statement.expression) ? statement.expression.text : null)
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) module.wildcard = true
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const item of statement.exportClause.elements) {
          const local = (item.propertyName ?? item.name).text
          module.exports.set(item.name.text, statement.moduleSpecifier ? null : local)
        }
      } else module.wildcard = true
    }
    module.state.push({ names, text: print(statement), mutable, refs: references(statement) })
  }
  return module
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
  resolveTypeName?: (name: string) => Set<ReceiverRole> | undefined,
): Set<ReceiverRole> {
  const out = new Set<ReceiverRole>()
  if (!node) return out
  if (ts.isParenthesizedTypeNode(node)) return rolesFromTypeNode(node.type, typeAliases, scope, resolveTypeName)
  if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
    for (const part of node.types) unionInto(out, rolesFromTypeNode(part, typeAliases, scope, resolveTypeName))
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
    if (!tp && resolveTypeName) {
      const resolved = resolveTypeName(name)
      if (resolved) unionInto(out, resolved)
    }
    if (wrapperTypeNames.has(name) && node.typeArguments?.[0]) {
      unionInto(out, rolesFromTypeNode(node.typeArguments[0], typeAliases, scope, resolveTypeName))
    }
    return out
  }
  if (ts.isIndexedAccessTypeNode(node)) {
    const objRoles = rolesFromTypeNode(node.objectType, typeAliases, scope, resolveTypeName)
    if (ts.isLiteralTypeNode(node.indexType) && ts.isStringLiteral(node.indexType.literal)) {
      const key = node.indexType.literal.text
      if (objRoles.has('ctx')) {
        if (key === 'db') out.add('db')
        else if (key === 'storage') out.add('storage')
        else if (key === 'scheduler') out.add('scheduler')
      }
      if (objRoles.has('db') && key === 'system') {
        out.add('db')
        out.add('system')
      }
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
      const expr = unwrapExpression(node.propertyName.expression)
      if (ts.isStringLiteralLike(expr)) {
        return { key: expr.text }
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

function hasStaticModifier(node: ts.Node) {
  return ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some(modifier => modifier.kind === SK.StaticKeyword))
}

function hasMutableStaticMember(node: ts.ClassLikeDeclaration): boolean {
  return node.members.some(member =>
    ts.isClassStaticBlockDeclaration(member)
    || ((ts.isPropertyDeclaration(member) || ts.isAccessor(member)) && hasStaticModifier(member)))
}

function extendsExpressions(node: ts.ClassLikeDeclaration): ts.Expression[] {
  const out: ts.Expression[] = []
  for (const clause of node.heritageClauses ?? []) {
    if (clause.token === SK.ExtendsKeyword) {
      for (const item of clause.types) out.push(item.expression)
    }
  }
  return out
}

function isSimpleHeritageExpr(expr: ts.Expression): boolean {
  let cur = unwrapExpression(expr)
  while (ts.isPropertyAccessExpression(cur)) cur = unwrapExpression(cur.expression)
  return ts.isIdentifier(cur)
}

function isPureClassLike(node: ts.ClassLikeDeclaration, checkExpr: (expr: ts.Expression) => boolean): boolean {
  for (const clause of node.heritageClauses ?? []) {
    if (clause.token === SK.ExtendsKeyword) {
      for (const item of clause.types) {
        if (!isSimpleHeritageExpr(item.expression)) return false
      }
    }
  }
  for (const member of node.members) {
    if (ts.isClassStaticBlockDeclaration(member)) return false
    if (member.name && ts.isComputedPropertyName(member.name) && !checkExpr(member.name.expression)) return false
    if (ts.isPropertyDeclaration(member) && hasStaticModifier(member)) {
      if (member.initializer && !checkExpr(member.initializer)) return false
    }
  }
  return true
}

function checkCallArg(arg: ts.Expression, checkExpr: (expr: ts.Expression) => boolean): boolean {
  return ts.isSpreadElement(arg) ? checkExpr(arg.expression) : checkExpr(arg)
}

function isPureBindingName(name: ts.BindingName, checkExpr: (expr: ts.Expression) => boolean): boolean {
  if (ts.isIdentifier(name)) return true
  return name.elements.every((el) => {
    if (ts.isOmittedExpression(el)) return true
    if (el.propertyName && ts.isComputedPropertyName(el.propertyName) && !checkExpr(el.propertyName.expression)) return false
    if (el.initializer && !checkExpr(el.initializer)) return false
    return isPureBindingName(el.name, checkExpr)
  })
}

function isVerifiedConvexValuesRoot(
  rootExpr: ts.Expression,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
): boolean {
  if (!bindings) return false
  if (ts.isIdentifier(rootExpr)) {
    const bound = bindings.get(rootExpr.text)
    if (!bound || isNameShadowedAt(rootExpr, rootExpr.text, 'import')) return false
    return bound.specifier === 'convex/values' && bound.imported === 'v'
  }
  if (ts.isPropertyAccessExpression(rootExpr) && ts.isIdentifier(rootExpr.expression)) {
    const ns = rootExpr.expression
    const bound = bindings.get(ns.text)
    if (!bound || bound.imported !== '*' || isNameShadowedAt(ns, ns.text, 'import')) return false
    return bound.specifier === 'convex/values' && rootExpr.name.text === 'v'
  }
  return false
}

function isVerifiedZodRoot(
  rootExpr: ts.Expression,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
): boolean {
  if (!bindings) return false
  if (ts.isIdentifier(rootExpr)) {
    const bound = bindings.get(rootExpr.text)
    if (!bound || isNameShadowedAt(rootExpr, rootExpr.text, 'import')) return false
    return bound.specifier === 'zod' && (bound.imported === 'z' || bound.imported === 'default')
  }
  if (ts.isPropertyAccessExpression(rootExpr) && ts.isIdentifier(rootExpr.expression)) {
    const ns = rootExpr.expression
    const bound = bindings.get(ns.text)
    if (!bound || bound.imported !== '*' || isNameShadowedAt(ns, ns.text, 'import')) return false
    return bound.specifier === 'zod' && rootExpr.name.text === 'z'
  }
  return false
}

function isVerifiedConvexServerCall(
  expr: ts.Expression,
  allowedImports: ReadonlySet<string>,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
): boolean {
  if (!bindings) return false
  if (ts.isIdentifier(expr)) {
    const bound = bindings.get(expr.text)
    return Boolean(bound && bound.specifier === 'convex/server' && allowedImports.has(bound.imported)
      && !isNameShadowedAt(expr, expr.text, 'import'))
  }
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
    const ns = expr.expression
    const bound = bindings.get(ns.text)
    return Boolean(bound && bound.specifier === 'convex/server' && bound.imported === '*'
      && allowedImports.has(expr.name.text) && !isNameShadowedAt(ns, ns.text, 'import'))
  }
  return false
}

function isPureSchemaChain(
  node: ts.CallExpression,
  checkExpr: (expr: ts.Expression) => boolean,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
): boolean {
  let current: ts.Expression = node
  let chained = false
  while (ts.isCallExpression(current)) {
    if (!current.arguments.every(arg => checkCallArg(arg, checkExpr))) return false
    const callee = unwrapExpression(current.expression)
    if (ts.isPropertyAccessExpression(callee)) {
      if (isVerifiedConvexServerCall(callee, chained ? schemaTableOnlyCallees : schemaRootCallees, bindings)) {
        return true
      }
      if (!schemaTableMethods.has(callee.name.text)) return false
      chained = true
      current = unwrapExpression(callee.expression)
      continue
    }
    return isVerifiedConvexServerCall(callee, chained ? schemaTableOnlyCallees : schemaRootCallees, bindings)
  }
  return false
}

function isConvexValidatorChain(
  node: ts.CallExpression,
  checkExpr: (expr: ts.Expression) => boolean,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
): boolean {
  let current: ts.Expression = node
  while (ts.isCallExpression(current)) {
    if (!current.arguments.every(arg => checkCallArg(arg, checkExpr))) return false
    const callee = unwrapExpression(current.expression)
    if (!ts.isPropertyAccessExpression(callee)) return false
    current = unwrapExpression(callee.expression)
  }
  return isVerifiedConvexValuesRoot(current, bindings)
}

function isStaticConvexValidatorObject(
  node: ts.Expression,
  checkExpr: (expr: ts.Expression) => boolean,
  bindings: ReadonlyMap<string, { specifier: string, imported: string }> | undefined,
  rootNode: ts.Node,
  resolveLocalConst?: (name: string) => { decl: ts.VariableDeclaration, init: ts.Expression } | undefined,
  isReadOnlyCallee?: (callee: ts.Identifier) => boolean,
  depth = 0,
  isLocalConvexValidatorHelper?: (name: string) => boolean,
  isImportedConvexValidator?: (binding: { specifier: string, imported: string }) => boolean,
): boolean {
  if (depth > 3) return false
  const expr = unwrapExpression(node)
  if (!ts.isObjectLiteralExpression(expr) || !expr.properties.length) return false
  const isLocalConvexCall = (call: ts.CallExpression): boolean =>
    ts.isIdentifier(call.expression)
    && !bindings?.has(call.expression.text)
    && !isNameShadowedAt(call.expression, call.expression.text, 'top-level-local')
    && Boolean(isLocalConvexValidatorHelper?.(call.expression.text))
    && call.arguments.every(arg => checkCallArg(arg, checkExpr))
  const isConvexValidatorExpr = (valExpr: ts.Expression): boolean => {
    const val = unwrapExpression(valExpr)
    if (ts.isCallExpression(val)) return isConvexValidatorChain(val, checkExpr, bindings) || isLocalConvexCall(val)
    if (ts.isIdentifier(val)) {
      const bound = bindings?.get(val.text)
      if (bound) {
        return !isNameShadowedAt(val, val.text, 'import') && Boolean(isImportedConvexValidator?.(bound))
      }
      if (resolveLocalConst && depth < 3) {
        if (isNameShadowedAt(val, val.text, 'top-level-local')) return false
        const local = resolveLocalConst(val.text)
        if (!local || hasPropertyMutationInSubtree(rootNode, val.text)) return false
        const localInit = unwrapExpression(local.init)
        return ts.isCallExpression(localInit) && (isConvexValidatorChain(localInit, checkExpr, bindings) || isLocalConvexCall(localInit))
      }
    }
    return false
  }
  const isValidatorValue = (valExpr: ts.Expression): boolean => {
    const val = unwrapExpression(valExpr)
    if (isConvexValidatorExpr(val)) return true
    if (ts.isPropertyAccessExpression(val)) {
      const inner = unwrapExpression(val.expression)
      if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'fields') {
        return isConvexValidatorExpr(inner.expression)
      }
    }
    return false
  }
  return expr.properties.every((prop) => {
    if (prop.name && ts.isComputedPropertyName(prop.name) && !checkExpr(prop.name.expression)) return false
    if (ts.isPropertyAssignment(prop)) return isValidatorValue(prop.initializer)
    if (ts.isShorthandPropertyAssignment(prop)) return isValidatorValue(prop.name)
    if (ts.isSpreadAssignment(prop) && depth < 3) {
      const target = unwrapExpression(prop.expression)
      if (ts.isPropertyAccessExpression(target) && target.name.text === 'fields') {
        return isConvexValidatorExpr(target.expression)
      }
      if (!resolveLocalConst || !ts.isIdentifier(target)) return false
      if (isNameShadowedAt(target, target.text, 'top-level-local')) return false
      const local = resolveLocalConst(target.text)
      if (!local || isBindingPotentiallyMutated(rootNode, target.text, local.decl, true, bindings, isReadOnlyCallee)) return false
      return isStaticConvexValidatorObject(
        local.init,
        checkExpr,
        bindings,
        rootNode,
        resolveLocalConst,
        isReadOnlyCallee,
        depth + 1,
        isLocalConvexValidatorHelper,
        isImportedConvexValidator,
      )
    }
    return false
  })
}

function isPureValidatorChain(
  node: ts.CallExpression,
  checkExpr: (expr: ts.Expression) => boolean,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
  isValidatorValueRoot?: (expr: ts.Expression) => boolean,
): boolean {
  let current: ts.Expression = node
  const methods: string[] = []
  while (ts.isCallExpression(current)) {
    if (!current.arguments.every(arg => checkCallArg(arg, checkExpr))) return false
    const callee = unwrapExpression(current.expression)
    if (!ts.isPropertyAccessExpression(callee)) break
    methods.push(callee.name.text)
    current = unwrapExpression(callee.expression)
  }
  if (!methods.length) return false
  if (isVerifiedConvexValuesRoot(current, bindings)) return true
  if (isVerifiedZodRoot(current, bindings)) {
    const rootMethod = methods[methods.length - 1]!
    return zodRootFactories.has(rootMethod)
      && methods.slice(0, -1).every(method => zodBuilderMethods.has(method))
  }
  if (ts.isPropertyAccessExpression(current) && current.name.text === 'coerce'
    && isVerifiedZodRoot(unwrapExpression(current.expression), bindings)) {
    const rootMethod = methods[methods.length - 1]!
    return zodCoerceFactories.has(rootMethod)
      && methods.slice(0, -1).every(method => zodBuilderMethods.has(method))
  }
  if (isValidatorValueRoot && methods.every(method => zodBuilderMethods.has(method))) {
    return isValidatorValueRoot(current)
  }
  return false
}

function isFreshLocalValueExpr(node: ts.Expression): boolean {
  const expr = unwrapExpression(node)
  if (ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr)) return true
  if (ts.isNewExpression(expr)) {
    return ts.isIdentifier(expr.expression) && pureConstructors.has(expr.expression.text)
      && !isNameShadowedAt(expr.expression, expr.expression.text, 'global')
  }
  if (ts.isCallExpression(expr)) {
    const callee = unwrapExpression(expr.expression)
    if (ts.isPropertyAccessExpression(callee)) {
      const root = unwrapExpression(callee.expression)
      const method = callee.name.text
      if (ts.isIdentifier(root) && root.text === 'Object' && !isNameShadowedAt(root, 'Object', 'global')) {
        if (method === 'freeze') return expr.arguments.length === 1 && isFreshLocalValueExpr(expr.arguments[0]!)
        return ['fromEntries', 'keys', 'values', 'entries'].includes(method)
      }
      if (ts.isIdentifier(root) && root.text === 'Array' && method === 'from' && !isNameShadowedAt(root, 'Array', 'global')) return true
      if (['map', 'filter', 'flatMap', 'slice', 'concat'].includes(method)) return true
    }
  }
  return false
}

function isNonCallableReplaceArg(node: ts.Expression, checkExpr: (expr: ts.Expression) => boolean): boolean {
  const expr = unwrapExpression(node)
  if (ts.isStringLiteralLike(expr)) return true
  if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(span => checkExpr(span.expression))
  return isPrimitiveValueExpr(expr)
}

function isPurePropertyMethodCall(
  expr: ts.CallExpression,
  callee: ts.PropertyAccessExpression,
  checkExpr: (expr: ts.Expression) => boolean,
): boolean {
  const root = unwrapExpression(callee.expression)
  const method = callee.name.text
  if (ts.isIdentifier(root) && root.text === 'Object' && !isNameShadowedAt(root, 'Object', 'global')) {
    if (method === 'freeze') {
      return expr.arguments.length === 1 && isFreshLocalValueExpr(expr.arguments[0]!) && checkExpr(expr.arguments[0]!)
    }
    if (['fromEntries', 'keys', 'values', 'entries'].includes(method)) {
      return expr.arguments.every(arg => checkCallArg(arg, checkExpr))
    }
  }
  if (ts.isIdentifier(root) && root.text === 'Array' && method === 'from' && !isNameShadowedAt(root, 'Array', 'global')) {
    if (expr.arguments.length === 1) return checkExpr(expr.arguments[0]!)
    if (expr.arguments.length === 2) {
      return checkExpr(expr.arguments[0]!) && isPureCallback(expr.arguments[1]!, checkExpr)
    }
    return false
  }
  if (pureReadMethods.has(method)) {
    return checkExpr(callee.expression) && expr.arguments.every(arg => checkCallArg(arg, checkExpr))
  }
  if (method === 'replace' || method === 'replaceAll') {
    if (expr.arguments.length !== 2) return false
    const rep = expr.arguments[1]!
    return checkExpr(callee.expression)
      && checkExpr(expr.arguments[0]!)
      && (isNonCallableReplaceArg(rep, checkExpr) || isPureCallback(rep, checkExpr))
  }
  if (['map', 'filter', 'flatMap'].includes(method)) {
    return checkExpr(callee.expression) && expr.arguments.length >= 1
      && isPureCallback(expr.arguments[0]!, checkExpr)
      && expr.arguments.slice(1).every(arg => checkCallArg(arg, checkExpr))
  }
  return false
}

function isPureCallback(node: ts.Expression, checkExpr: (expr: ts.Expression) => boolean): boolean {
  const fn = unwrapExpression(node)
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false
  if (!fn.parameters.every(param => isPureBindingName(param.name, checkExpr) && (!param.initializer || checkExpr(param.initializer)))) {
    return false
  }
  if (!ts.isBlock(fn.body)) return checkExpr(fn.body)
  return fn.body.statements.every((stmt) => {
    if (ts.isReturnStatement(stmt)) return !stmt.expression || checkExpr(stmt.expression)
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & NF.Const) !== 0) {
      return stmt.declarationList.declarations.every(d =>
        isPureBindingName(d.name, checkExpr) && (!d.initializer || checkExpr(d.initializer)))
    }
    return false
  })
}

function isPureExpression(
  node: ts.Expression,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
  options?: {
    allowBareSymbol?: boolean
    allowPureCall?: (call: ts.CallExpression) => boolean
    isValidatorValueRoot?: (expr: ts.Expression) => boolean
  },
): boolean {
  const expr = unwrapExpression(node)
  if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) || ts.isBigIntLiteral(expr)
    || ts.isRegularExpressionLiteral(expr) || ts.isIdentifier(expr)
    || expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword
    || expr.kind === ts.SyntaxKind.NullKeyword || expr.kind === ts.SyntaxKind.UndefinedKeyword
    || ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    return true
  }
  const check = (child: ts.Expression) => isPureExpression(child, bindings, options)
  if (ts.isClassExpression(expr)) return isPureClassLike(expr, check)
  if (ts.isPrefixUnaryExpression(expr)) {
    return expr.operator !== SK.PlusPlusToken && expr.operator !== SK.MinusMinusToken
      && check(expr.operand)
  }
  if (ts.isBinaryExpression(expr)) {
    return !isAssignmentOperator(expr.operatorToken.kind)
      && check(expr.left) && check(expr.right)
  }
  if (ts.isConditionalExpression(expr)) {
    return check(expr.condition) && check(expr.whenTrue) && check(expr.whenFalse)
  }
  if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(span => check(span.expression))
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.every(el => ts.isSpreadElement(el) ? check(el.expression) : check(el))
  }
  if (ts.isObjectLiteralExpression(expr)) {
    return expr.properties.every((prop) => {
      if (prop.name && ts.isComputedPropertyName(prop.name) && !check(prop.name.expression)) return false
      if (ts.isPropertyAssignment(prop)) return check(prop.initializer)
      if (ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop) || ts.isAccessor(prop)) return true
      if (ts.isSpreadAssignment(prop)) return check(prop.expression)
      return false
    })
  }
  if (ts.isPropertyAccessExpression(expr)) return check(expr.expression)
  if (ts.isElementAccessExpression(expr)) {
    return check(expr.expression) && check(expr.argumentExpression)
  }
  if (ts.isNewExpression(expr)) {
    return ts.isIdentifier(expr.expression) && pureConstructors.has(expr.expression.text)
      && !isNameShadowedAt(expr.expression, expr.expression.text, 'global')
      && (expr.arguments ?? []).every(arg => checkCallArg(arg, check))
  }
  if (ts.isCallExpression(expr)) {
    if (isPureValidatorChain(expr, check, bindings, options?.isValidatorValueRoot)) return true
    if (isPureSchemaChain(expr, check, bindings)) return true
    if (options?.allowPureCall?.(expr)) {
      return expr.arguments.every(arg => checkCallArg(arg, check))
    }
    const callee = unwrapExpression(expr.expression)
    if (ts.isIdentifier(callee)) {
      if (bindings) {
        const bound = bindings.get(callee.text)
        if (bound) {
          const allowedLocked = (bound.specifier === 'convex/server' && bound.imported === 'makeFunctionReference')
            || (bound.specifier === '@convex-dev/better-auth' && bound.imported === 'createClient')
          return allowedLocked
            && !isNameShadowedAt(callee, callee.text, 'import')
            && expr.arguments.every(arg => checkCallArg(arg, check))
        }
        if (options?.allowBareSymbol && callee.text === 'Symbol' && !isNameShadowedAt(callee, 'Symbol', 'global')) {
          return expr.arguments.every(arg => checkCallArg(arg, check))
        }
      }
      return false
    }
    if (ts.isPropertyAccessExpression(callee)) {
      return isPurePropertyMethodCall(expr, callee, check)
    }
  }
  return false
}

function isImmutableRegex(node: ts.RegularExpressionLiteral): boolean {
  const slash = node.text.lastIndexOf('/')
  const flags = slash >= 0 ? node.text.slice(slash + 1) : ''
  return !flags.includes('g') && !flags.includes('y')
}

const purePrimitiveUnaryOps = new Set<ts.SyntaxKind>([
  SK.PlusToken,
  SK.MinusToken,
  SK.TildeToken,
  SK.ExclamationToken,
])

const purePrimitiveBinaryOps = new Set<ts.SyntaxKind>([
  SK.PlusToken,
  SK.MinusToken,
  SK.AsteriskToken,
  SK.SlashToken,
  SK.PercentToken,
  SK.AsteriskAsteriskToken,
  SK.LessThanLessThanToken,
  SK.GreaterThanGreaterThanToken,
  SK.GreaterThanGreaterThanGreaterThanToken,
  SK.AmpersandToken,
  SK.BarToken,
  SK.CaretToken,
  SK.AmpersandAmpersandToken,
  SK.BarBarToken,
  SK.QuestionQuestionToken,
  SK.EqualsEqualsEqualsToken,
  SK.ExclamationEqualsEqualsToken,
  SK.EqualsEqualsToken,
  SK.ExclamationEqualsToken,
  SK.LessThanToken,
  SK.LessThanEqualsToken,
  SK.GreaterThanToken,
  SK.GreaterThanEqualsToken,
])

// Strictly fail-closed check for expressions guaranteed to evaluate with zero
// side effects to an immutable JS primitive (string, number, boolean, null, or undefined).
// Never trusts objects, arrays, RegExp, BigInt, functions, getters, calls, or shadowed names.
function isPurePrimitiveConstExpr(
  node: ts.Expression | undefined,
  resolveIdent?: (ident: ts.Identifier) => boolean,
): boolean {
  if (!node) return false
  const expr = unwrapExpression(node)
  if (primitive(expr) || expr.kind === SK.UndefinedKeyword) return true
  if (ts.isIdentifier(expr)) {
    if (expr.text === 'undefined' && !isNameShadowedAt(expr, 'undefined', 'global')) return true
    return resolveIdent ? resolveIdent(expr) : false
  }
  if (ts.isPrefixUnaryExpression(expr)) {
    return purePrimitiveUnaryOps.has(expr.operator) && isPurePrimitiveConstExpr(expr.operand, resolveIdent)
  }
  if (ts.isBinaryExpression(expr)) {
    return purePrimitiveBinaryOps.has(expr.operatorToken.kind)
      && isPurePrimitiveConstExpr(expr.left, resolveIdent)
      && isPurePrimitiveConstExpr(expr.right, resolveIdent)
  }
  if (ts.isConditionalExpression(expr)) {
    return isPurePrimitiveConstExpr(expr.condition, resolveIdent)
      && isPurePrimitiveConstExpr(expr.whenTrue, resolveIdent)
      && isPurePrimitiveConstExpr(expr.whenFalse, resolveIdent)
  }
  if (ts.isTemplateExpression(expr)) {
    return expr.templateSpans.every(span => isPurePrimitiveConstExpr(span.expression, resolveIdent))
  }
  return false
}

function isPrimitiveValueExpr(node: ts.Expression | undefined): boolean {
  if (!node) return false
  const expr = unwrapExpression(node)
  if (primitive(expr) || ts.isBigIntLiteral(expr) || expr.kind === SK.UndefinedKeyword) return true
  if (ts.isRegularExpressionLiteral(expr)) return isImmutableRegex(expr)
  if (ts.isPrefixUnaryExpression(expr)) {
    return expr.operator !== SK.PlusPlusToken && expr.operator !== SK.MinusMinusToken
      && isPrimitiveValueExpr(expr.operand)
  }
  if (ts.isBinaryExpression(expr)) {
    return !isAssignmentOperator(expr.operatorToken.kind)
      && isPrimitiveValueExpr(expr.left) && isPrimitiveValueExpr(expr.right)
  }
  if (ts.isConditionalExpression(expr)) {
    return isPrimitiveValueExpr(expr.condition) && isPrimitiveValueExpr(expr.whenTrue) && isPrimitiveValueExpr(expr.whenFalse)
  }
  if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(span => isPrimitiveValueExpr(span.expression))
  return false
}

// Conservative check: returns true if a non-exported plain object/array const binding
// is mutated (directly or via nested properties/elements), passed into a mutating method,
// or escapes a potentially mutable sub-object reference.
function isBindingPotentiallyMutated(
  rootNode: ts.Node,
  name: string,
  ownDecl: ts.VariableDeclaration | undefined,
  contentsDeeplyImmutable: boolean,
  bindings?: ReadonlyMap<string, { specifier: string, imported: string }>,
  isReadOnlyCallee?: (callee: ts.Identifier) => boolean,
): boolean {
  let risky = false
  const isTransparentWrapper = (n: ts.Node) =>
    ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)
    || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)
  const isNonEscapingComparisonOp = (kind: ts.SyntaxKind) => [
    SK.EqualsEqualsEqualsToken, SK.ExclamationEqualsEqualsToken,
    SK.EqualsEqualsToken, SK.ExclamationEqualsToken,
    SK.LessThanToken, SK.LessThanEqualsToken,
    SK.GreaterThanToken, SK.GreaterThanEqualsToken,
    SK.InKeyword, SK.InstanceOfKeyword,
  ].includes(kind)
  const isInAssignmentOrLoopLhs = (target: ts.Node): boolean => {
    let cur: ts.Node = target
    while (cur.parent) {
      const p = cur.parent
      if (isTransparentWrapper(p)) {
        cur = p
        continue
      }
      if (ts.isBinaryExpression(p)) {
        return isAssignmentOperator(p.operatorToken.kind) && p.left === cur
      }
      if ((ts.isForInStatement(p) || ts.isForOfStatement(p)) && p.initializer === cur) return true
      if (ts.isArrayLiteralExpression(p) || ts.isSpreadElement(p) || ts.isSpreadAssignment(p)) {
        cur = p
        continue
      }
      if (ts.isPropertyAssignment(p) && p.initializer === cur && p.parent && ts.isObjectLiteralExpression(p.parent)) {
        cur = p.parent
        continue
      }
      if (ts.isShorthandPropertyAssignment(p) && p.name === cur && p.parent && ts.isObjectLiteralExpression(p.parent)) {
        cur = p.parent
        continue
      }
      return false
    }
    return false
  }
  const isAllowedReadOnlyCallee = (callee: ts.Expression): boolean =>
    Boolean(isReadOnlyCallee && ts.isIdentifier(callee) && isReadOnlyCallee(callee))
  const scan = (node: ts.Node) => {
    if (risky || isTypeSyntaxNode(node)) return
    if (ts.isIdentifier(node) && node.text === name) {
      const immediateParent = node.parent
      if (ownDecl && immediateParent === ownDecl && ownDecl.name === node) return
      if (immediateParent && ts.isPropertyAccessExpression(immediateParent) && immediateParent.name === node) return
      if (immediateParent && ts.isPropertyAssignment(immediateParent) && immediateParent.name === node) return
      if (immediateParent && ts.isBindingElement(immediateParent) && immediateParent.propertyName === node) return
      if (immediateParent && ts.isImportSpecifier(immediateParent) && immediateParent.propertyName === node) return
      if (immediateParent && ts.isExportSpecifier(immediateParent)) {
        risky = true
        return
      }
      // Walk up chained property/element accesses and transparent wrappers (parens, `!`, `as`, `satisfies`).
      let outer: ts.Node = node
      let accessDepth = 0
      while (outer.parent) {
        const p = outer.parent
        if (isTransparentWrapper(p)) {
          outer = p
          continue
        }
        if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === outer) {
          outer = p
          accessDepth += 1
          continue
        }
        break
      }
      const parent = outer.parent
      if (accessDepth > 0) {
        // Reject any direct or destructured assignment, update, delete, or for-in/for-of target at any nesting depth.
        if (isInAssignmentOrLoopLhs(outer)) {
          risky = true
          return
        }
        if (parent && (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
          && (parent.operator === SK.PlusPlusToken || parent.operator === SK.MinusMinusToken)) {
          risky = true
          return
        }
        if (parent && ts.isDeleteExpression(parent)) {
          risky = true
          return
        }
        // Check method calls on the chain (`STATE.items.push('a')`, `ARR.slice()`, `TABLES.includes(...)`).
        if (parent && ts.isCallExpression(parent) && parent.expression === outer) {
          const unwrappedOuter = ts.isExpression(outer) ? unwrapExpression(outer) : outer
          if (!ts.isPropertyAccessExpression(unwrappedOuter)) {
            risky = true
            return
          }
          const method = unwrappedOuter.name.text
          if (mutatingPropertyMethods.has(method)) {
            risky = true
            return
          }
          const allowedMethods = contentsDeeplyImmutable ? safeImmutableReadMethods : nonEscapingQueryMethods
          if (!allowedMethods.has(method)) {
            risky = true
          }
          return
        }
        // Property/element read: safe when contents are deeply immutable; otherwise only safe
        // for non-escaping primitive inspections (`.length`, `typeof`, `!`, comparison, `if (x)`).
        if (contentsDeeplyImmutable) return
        const unwrappedOuter = ts.isExpression(outer) ? unwrapExpression(outer) : outer
        if (ts.isPropertyAccessExpression(unwrappedOuter) && unwrappedOuter.name.text === 'length') return
        if (parent && ts.isTypeOfExpression(parent)) return
        if (parent && ts.isPrefixUnaryExpression(parent)
          && (parent.operator === SK.ExclamationToken || parent.operator === SK.PlusToken || parent.operator === SK.MinusToken)) {
          return
        }
        if (parent && ts.isBinaryExpression(parent) && isNonEscapingComparisonOp(parent.operatorToken.kind)) return
        if (parent && ts.isIfStatement(parent) && parent.expression === outer) return
        risky = true
        return
      }
      // Bare identifier uses (no property/element access chain).
      if (isInAssignmentOrLoopLhs(outer)) {
        risky = true
        return
      }
      if (contentsDeeplyImmutable) {
        if (parent && (ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent))) return
        if (parent && ts.isForOfStatement(parent) && parent.expression === outer) return
      }
      if (parent && ts.isPropertyAssignment(parent) && parent.initializer === outer
        && parent.parent && ts.isObjectLiteralExpression(parent.parent)) {
        const gp = parent.parent.parent
        if (gp && ts.isCallExpression(gp) && isAllowedReadOnlyCallee(unwrapExpression(gp.expression))) return
      }
      if (parent && ts.isShorthandPropertyAssignment(parent) && parent.name === outer
        && parent.parent && ts.isObjectLiteralExpression(parent.parent)) {
        const gp = parent.parent.parent
        if (gp && ts.isCallExpression(gp) && isAllowedReadOnlyCallee(unwrapExpression(gp.expression))) return
      }
      if (parent && ts.isCallExpression(parent) && parent.arguments.includes(outer as ts.Expression)) {
        const callee = unwrapExpression(parent.expression)
        if (isAllowedReadOnlyCallee(callee)) return
        if (ts.isPropertyAccessExpression(callee)) {
          const root = unwrapExpression(callee.expression)
          if (ts.isIdentifier(root) && root.text === 'Object' && callee.name.text === 'keys'
            && !isNameShadowedAt(root, 'Object', 'global')) {
            return
          }
          if (ts.isIdentifier(root) && root.text === 'Array' && callee.name.text === 'isArray'
            && !isNameShadowedAt(root, 'Array', 'global')) {
            return
          }
          if (contentsDeeplyImmutable) {
            if (isVerifiedConvexValuesRoot(root, bindings)) return
            if (isVerifiedZodRoot(root, bindings) && zodRootFactories.has(callee.name.text)) return
            if (ts.isIdentifier(root) && root.text === 'Object' && ['values', 'entries'].includes(callee.name.text)
              && !isNameShadowedAt(root, 'Object', 'global')) {
              return
            }
            if (ts.isIdentifier(root) && root.text === 'Array' && callee.name.text === 'from'
              && !isNameShadowedAt(root, 'Array', 'global')) {
              return
            }
          }
        }
      }
      risky = true
      return
    }
    forEachChild(node, scan)
  }
  scan(rootNode)
  return risky
}

const hoistedVarCache = new WeakMap<ts.Node, Map<string, boolean>>()
const stmtDeclCache = new WeakMap<ts.Node, Map<string, boolean>>()
const nameMutatedCache = new WeakMap<ts.Node, ReadonlySet<string>>()

function varDeclListBindsName(list: ts.VariableDeclarationList, name: string): boolean {
  return list.declarations.some((d) => {
    const names: string[] = []
    collectBoundNames(d.name, names)
    return names.includes(name)
  })
}

function bodyHasHoistedVar(body: ts.Node, name: string): boolean {
  let byName = hoistedVarCache.get(body)
  if (byName?.has(name)) return byName.get(name)!
  let found = false
  const walk = (n: ts.Node) => {
    if (found || isTypeSyntaxNode(n)) return
    if (n !== body && ts.isFunctionLike(n)) return
    if (ts.isVariableDeclarationList(n) && (n.flags & (NF.Let | NF.Const)) === 0 && varDeclListBindsName(n, name)) {
      found = true
      return
    }
    forEachChild(n, walk)
  }
  walk(body)
  if (!byName) {
    byName = new Map()
    hoistedVarCache.set(body, byName)
  }
  byName.set(name, found)
  return found
}

function statementListDeclaresName(container: ts.Node, statements: ts.NodeArray<ts.Statement>, name: string, includeImports = true): boolean {
  const key = `${includeImports ? '1' : '0'}:${name}`
  let byKey = stmtDeclCache.get(container)
  if (byKey?.has(key)) return byKey.get(key)!
  let found = false
  for (const stmt of statements) {
    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name?.text === name) {
      found = true
      break
    }
    if (ts.isVariableStatement(stmt) && varDeclListBindsName(stmt.declarationList, name)) {
      found = true
      break
    }
    if (includeImports && ts.isImportDeclaration(stmt) && stmt.importClause && !stmt.importClause.isTypeOnly) {
      if (stmt.importClause.name?.text === name) {
        found = true
        break
      }
      const bindings = stmt.importClause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === name) {
        found = true
        break
      }
      if (bindings && ts.isNamedImports(bindings)) {
        if (bindings.elements.some(el => !el.isTypeOnly && el.name.text === name)) {
          found = true
          break
        }
      }
    }
  }
  if (!byKey) {
    byKey = new Map()
    stmtDeclCache.set(container, byKey)
  }
  byKey.set(key, found)
  return found
}

function isNameShadowedAt(node: ts.Node, name: string, mode: 'global' | 'import' | 'top-level-local'): boolean {
  let current: ts.Node | undefined = node.parent
  const enclosingBodies: ts.Node[] = []
  while (current) {
    if (ts.isBlock(current)) {
      if (statementListDeclaresName(current, current.statements, name, false)) return true
    } else if (ts.isSourceFile(current)) {
      if (mode !== 'top-level-local') {
        if (statementListDeclaresName(current, current.statements, name, mode === 'global')) return true
        if (bodyHasHoistedVar(current, name)) return true
      }
      enclosingBodies.push(current)
    } else if (ts.isCaseBlock(current)) {
      if (current.clauses.some(c => statementListDeclaresName(c, c.statements, name, false))) return true
    } else if (ts.isCatchClause(current) && current.variableDeclaration) {
      const names: string[] = []
      collectBoundNames(current.variableDeclaration.name, names)
      if (names.includes(name)) return true
    } else if ((ts.isForStatement(current) || ts.isForInStatement(current) || ts.isForOfStatement(current))
      && current.initializer && ts.isVariableDeclarationList(current.initializer)
      && varDeclListBindsName(current.initializer, name)) {
      return true
    } else if (ts.isClassExpression(current) && current.name?.text === name) {
      return true
    } else if (ts.isFunctionLike(current)) {
      if ((ts.isFunctionExpression(current) || ts.isFunctionDeclaration(current)) && current.name?.text === name) {
        return true
      }
      const paramShadows = current.parameters.some((p) => {
        const names: string[] = []
        collectBoundNames(p.name, names)
        return names.includes(name)
      })
      if (paramShadows) return true
      if (current.body) {
        if (bodyHasHoistedVar(current.body, name)) return true
        enclosingBodies.push(current.body)
      }
    }
    current = current.parent
  }
  for (const body of enclosingBodies) {
    if (isNameMutatedInSubtree(body, name)) return true
  }
  return false
}

function isPureSymbolDeclaration(node: ts.VariableDeclaration, scope: Scope) {
  if (!ts.isIdentifier(node.name) || !node.initializer) return false
  const init = unwrapExpression(node.initializer)
  if (!ts.isCallExpression(init) || !ts.isIdentifier(init.expression) || init.expression.text !== 'Symbol') return false
  if (lookupBinding(scope, 'Symbol')) return false
  return !isNameShadowedAt(node, 'Symbol', 'global')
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

function isConvexQueryDefinitionArg(node: ts.PropertyAccessExpression, isRegistrationCall?: (call: ts.CallExpression) => boolean) {
  if (node.name.text !== 'query') return false
  const parent = node.parent
  return ts.isCallExpression(parent) && parent.arguments[0] === node
    && ((ts.isIdentifier(parent.expression)
      && (parent.expression.text === 'query' || parent.expression.text === 'internalQuery'))
    || Boolean(isRegistrationCall?.(parent)))
}

function isConvexHandlerFunction(fn: ts.FunctionLikeDeclarationBase, isRegistrationCall?: (call: ts.CallExpression) => boolean): boolean {
  const parent = fn.parent
  if (!parent) return false
  if (ts.isCallExpression(parent) && parent.arguments[0] === fn) {
    const callee = unwrapExpression(parent.expression)
    if (ts.isIdentifier(callee) && convexHandlerWrappers.has(callee.text)) return true
    if (isRegistrationCall?.(parent)) return true
  }
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent))
    && parent.name && ts.isIdentifier(parent.name) && parent.name.text === 'handler'
    && ts.isObjectLiteralExpression(parent.parent)
    && ts.isCallExpression(parent.parent.parent)) {
    const call = parent.parent.parent
    const callee = unwrapExpression(call.expression)
    if (ts.isIdentifier(callee) && convexHandlerWrappers.has(callee.text)) return true
    if (isRegistrationCall?.(call)) return true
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

function collectVarListBoundNames(list: ts.VariableDeclarationList, out: string[]) {
  for (const d of list.declarations) {
    collectBoundNames(d.name, out)
  }
}

function collectFnBodyVarBindings(body: ts.Node, out: string[]) {
  const walk = (n: ts.Node) => {
    if (n !== body && ts.isFunctionLike(n)) return
    if (ts.isVariableDeclarationList(n) && (n.flags & (NF.Let | NF.Const)) === 0) {
      collectVarListBoundNames(n, out)
    }
    forEachChild(n, walk)
  }
  walk(body)
}

function isNameMutatedInSubtree(root: ts.Node, name: string): boolean {
  let mutatedNames = nameMutatedCache.get(root)
  if (!mutatedNames) {
    const found = new Set<string>()
    const shadowCounts = new Map<string, number>()
    const record = (ident: string) => {
      if (!shadowCounts.get(ident)) found.add(ident)
    }
    const pushShadows = (names: readonly string[]) => {
      for (const n of names) shadowCounts.set(n, (shadowCounts.get(n) ?? 0) + 1)
    }
    const popShadows = (names: readonly string[]) => {
      for (const n of names) {
        const next = (shadowCounts.get(n) ?? 1) - 1
        if (next <= 0) shadowCounts.delete(n)
        else shadowCounts.set(n, next)
      }
    }
    const scan = (node: ts.Node, fnDepth: number) => {
      if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
        const assigned = new Set<string>()
        collectAssignedIdentifiers(node.left, assigned)
        for (const id of assigned) record(id)
      }
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
        const operand = unwrapExpression(node.operand)
        if (ts.isIdentifier(operand)) record(operand.text)
      }
      if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
        const assigned = new Set<string>()
        collectAssignedIdentifiers(node.initializer, assigned)
        for (const id of assigned) record(id)
      }
      // A `var` declaration in the same function scope (even inside a nested block or loop) hoists and mutates `name`.
      if (fnDepth === 0 && ts.isVariableDeclarationList(node) && (node.flags & (NF.Let | NF.Const)) === 0) {
        const bound: string[] = []
        collectVarListBoundNames(node, bound)
        for (const id of bound) record(id)
      }
      // Skip nested scopes that shadow `name`.
      if (node !== root && ts.isFunctionLike(node)) {
        const shadowed: string[] = []
        for (const p of node.parameters) collectBoundNames(p.name, shadowed)
        if (node.body) collectFnBodyVarBindings(node.body, shadowed)
        pushShadows(shadowed)
        forEachChild(node, child => scan(child, fnDepth + 1))
        popShadows(shadowed)
        return
      }
      if (node !== root && ts.isBlock(node)) {
        const shadowed: string[] = []
        for (const stmt of node.statements) {
          if (!ts.isVariableStatement(stmt)) continue
          // Only block-scoped (`let`/`const`) declarations shadow `name` in this block; `var` hoists out.
          if ((stmt.declarationList.flags & (NF.Let | NF.Const)) === 0) continue
          collectVarListBoundNames(stmt.declarationList, shadowed)
        }
        if (shadowed.length) {
          pushShadows(shadowed)
          forEachChild(node, child => scan(child, fnDepth))
          popShadows(shadowed)
          return
        }
      }
      forEachChild(node, child => scan(child, fnDepth))
    }
    scan(root, 0)
    nameMutatedCache.set(root, found)
    mutatedNames = found
  }
  return mutatedNames.has(name)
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

const propertyMutatedNamesCache = new WeakMap<ts.Node, ReadonlySet<string>>()
const mutatingObjectMethods = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf'])
const mutatingReflectMethods = new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf'])

function rootIdentifierName(expr: ts.Expression): string | undefined {
  let cur = unwrapExpression(expr)
  while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
    cur = unwrapExpression(cur.expression)
  }
  return ts.isIdentifier(cur) ? cur.text : undefined
}

function hasPropertyMutationInSubtree(root: ts.Node, name: string): boolean {
  let mutatedNames = propertyMutatedNamesCache.get(root)
  if (!mutatedNames) {
    const found = new Set<string>()
    const scan = (node: ts.Node) => {
      if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
        const left = unwrapExpression(node.left)
        if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
          const rootName = rootIdentifierName(left)
          if (rootName) found.add(rootName)
        }
      }
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        && (node.operator === SK.PlusPlusToken || node.operator === SK.MinusMinusToken)) {
        const op = unwrapExpression(node.operand)
        if (ts.isPropertyAccessExpression(op) || ts.isElementAccessExpression(op)) {
          const rootName = rootIdentifierName(op)
          if (rootName) found.add(rootName)
        }
      }
      if (ts.isDeleteExpression(node)) {
        const op = unwrapExpression(node.expression)
        if (ts.isPropertyAccessExpression(op) || ts.isElementAccessExpression(op)) {
          const rootName = rootIdentifierName(op)
          if (rootName) found.add(rootName)
        }
      }
      if (ts.isCallExpression(node)) {
        const callee = unwrapExpression(node.expression)
        if (ts.isPropertyAccessExpression(callee)) {
          const recv = unwrapExpression(callee.expression)
          if (ts.isIdentifier(recv) && (
            (recv.text === 'Object' && mutatingObjectMethods.has(callee.name.text))
            || (recv.text === 'Reflect' && mutatingReflectMethods.has(callee.name.text))
          )) {
            const targetArg = node.arguments[0]
            if (targetArg) {
              const rootName = rootIdentifierName(targetArg)
              if (rootName) found.add(rootName)
            }
          }
        }
      }
      forEachChild(node, scan)
    }
    scan(root)
    propertyMutatedNamesCache.set(root, found)
    mutatedNames = found
  }
  return mutatedNames.has(name)
}

function forwardedReflectGetReceiver(
  call: ts.CallExpression,
  trap: ProxyGetTrap,
  scope: Scope,
  inferExprRoles: (expr: ts.Expression, s: Scope) => Set<ReceiverRole>,
): ts.Expression | undefined {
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
    // Forwarding directly to `target` preserves the Proxy's target roles; forwarding to a sub-property (e.g. `target.w`)
    // requires known non-empty roles and no property mutation on `target` inside the trap.
    if (chain.length > 1) {
      if (hasPropertyMutationInSubtree(trap.body, trap.targetParam)) return undefined
      if (inferExprRoles(arg0, scope).size === 0) return undefined
    }
    return arg0
  }
  // Allow forwarding to a delegated non-mutated const receiver (e.g., `reads.ctx.db`, `reads.ctx`)
  // ONLY when its receiver roles are known (non-empty) and its properties are not mutated.
  const rootBinding = lookupBinding(scope, rootName)
  if (!rootBinding || !rootBinding.info.isConst || rootBinding.info.mutated) return undefined
  if (isNameMutatedInSubtree(trap.body, rootName)) return undefined
  if (chain.length > 1 && rootBinding.scope.owner && hasPropertyMutationInSubtree(rootBinding.scope.owner, rootName)) {
    return undefined
  }
  if (inferExprRoles(arg0, scope).size === 0) return undefined
  return arg0
}

function isTransparentProxyReflectCall(
  node: ts.PropertyAccessExpression,
  scope: Scope,
  inferExprRoles: (expr: ts.Expression, s: Scope) => Set<ReceiverRole>,
): boolean {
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
  if (name === 'get') return Boolean(forwardedReflectGetReceiver(call, trap, scope, inferExprRoles))
  if (name === 'apply' && call.arguments.length === 3) {
    const fnArg = unwrapExpression(call.arguments[0]!)
    const thisArg = unwrapExpression(call.arguments[1]!)
    if (ts.isCallExpression(fnArg) && ts.isPropertyAccessExpression(fnArg.expression)) {
      const reflectRecv = unwrapExpression(fnArg.expression.expression)
      if (ts.isIdentifier(reflectRecv) && reflectRecv.text === 'Reflect' && fnArg.expression.name.text === 'get') {
        const recv = forwardedReflectGetReceiver(fnArg, trap, scope, inferExprRoles)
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
            const recv = forwardedReflectGetReceiver(init, trap, scope, inferExprRoles)
            if (recv && isSameReceiverChain(thisArg, recv)) return true
          }
        }
      }
    }
  }
  return false
}

function containsReturnInSameFunction(node: ts.Node): boolean {
  if (node.kind === SK.ReturnStatement) return true
  if (node.kind === SK.FunctionDeclaration || node.kind === SK.FunctionExpression
    || node.kind === SK.ArrowFunction || node.kind === SK.MethodDeclaration
    || node.kind === SK.GetAccessor || node.kind === SK.SetAccessor || node.kind === SK.Constructor) {
    return false
  }
  let found = false
  forEachChild(node, (child) => {
    if (!found && containsReturnInSameFunction(child)) found = true
  })
  return found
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
  typeAliasNodes: Map<string, ts.TypeAliasDeclaration | ts.InterfaceDeclaration>
  typeImports: Map<string, TypeImportBinding>
  typeExports: Map<string, TypeExportBinding>
  typeWildcardReexports: string[]
  generatedBindings: Set<string>
  byFactory: Set<string>
  componentClientFactories: Set<string>
  localDecls: Map<string, ts.Node[]>
  imports: Map<string, ImportBinding>
  exports: Map<string, ExportBinding>
  wildcardReexports: Array<{ specifier: string, node: ts.Node }>
  sideEffects: ts.Node[]
  headerUnresolved: Array<{ label: string, node: ts.Node, mayWrite: boolean }>
  localParamRoles?: Map<ts.FunctionLikeDeclarationBase, Map<number, Set<ReceiverRole>>>
  localReturnRoles?: Map<ts.FunctionLikeDeclarationBase, Set<ReceiverRole>>
  localScopeRoles?: Map<ts.Node, Map<string, Set<ReceiverRole>>>
}

function rolesFromTypeDecl(
  node: ts.TypeAliasDeclaration | ts.InterfaceDeclaration,
  typeAliases: ReadonlyMap<string, Set<ReceiverRole>>,
  resolveTypeName?: (name: string) => Set<ReceiverRole> | undefined,
): Set<ReceiverRole> {
  const roles = new Set<ReceiverRole>()
  if (ts.isTypeAliasDeclaration(node)) {
    unionInto(roles, rolesFromTypeNode(node.type, typeAliases, undefined, resolveTypeName))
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
          if (resolveTypeName) {
            const resolved = resolveTypeName(base)
            if (resolved) unionInto(roles, resolved)
          }
        }
      }
    }
  }
  return roles
}

function subRolesForProperty(sourceRoles: Set<ReceiverRole>, prop: string): Set<ReceiverRole> {
  const out = new Set<ReceiverRole>()
  if (sourceRoles.has('generated')) out.add('generated')
  if (sourceRoles.has('global')) {
    if (prop === 'Reflect') out.add('reflect')
    else if (globalIdentifiers.has(prop)) out.add('global')
  }
  if (prop === 'db') out.add('db')
  else if (prop === 'storage') out.add('storage')
  else if (prop === 'scheduler') out.add('scheduler')
  else if (prop === 'ctx') out.add('ctx')
  else if (sourceRoles.has('db') && prop === 'system') {
    out.add('db')
    out.add('system')
  }
  return out
}

function hasDisallowedBindingReference(file: ts.SourceFile, decl: ts.VariableDeclaration, name: string): boolean {
  let disallowed = false
  function scan(node: ts.Node) {
    if (disallowed || isTypeSyntaxNode(node)) return
    if (node.kind === SK.Identifier && (node as ts.Identifier).text === name) {
      const parent = node.parent
      const isOwnDeclName = parent === decl && decl.name === node
      const isBareExportSpecifier = Boolean(
        parent && parent.kind === SK.ExportSpecifier
        && ((parent as ts.ExportSpecifier).name === node || (parent as ts.ExportSpecifier).propertyName === node)
        && parent.parent && parent.parent.kind === SK.NamedExports
        && parent.parent.parent && parent.parent.parent.kind === SK.ExportDeclaration
        && !(parent.parent.parent as ts.ExportDeclaration).moduleSpecifier,
      )
      if (!isOwnDeclName && !isBareExportSpecifier) {
        disallowed = true
        return
      }
    }
    forEachChild(node, scan)
  }
  scan(file)
  return disallowed
}

function extractCapabilityFlagsFromParsed(parsed: ParsedModule): Readonly<Record<string, boolean>> | undefined {
  const exp = parsed.exports.get('LEARN_MEASUREMENT_CAPABILITIES')
  if (!exp || exp.kind !== 'local') return undefined
  const decls = parsed.localDecls.get('LEARN_MEASUREMENT_CAPABILITIES')
  if (!decls || decls.length !== 1) return undefined
  const decl = decls[0]!
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return undefined
  const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
    && (decl.parent.flags & NF.Const) !== 0)
  // Strict allowlist: reject if `LEARN_MEASUREMENT_CAPABILITIES` is referenced anywhere outside its own declaration name and bare export specifier.
  if (!isConst || hasDisallowedBindingReference(parsed.file, decl, 'LEARN_MEASUREMENT_CAPABILITIES')) return undefined
  const init = unwrapExpression(decl.initializer)
  if (!ts.isObjectLiteralExpression(init)) return undefined
  const flags: Record<string, boolean> = {}
  for (const prop of init.properties) {
    if (!ts.isPropertyAssignment(prop)) return undefined
    if (!ts.isIdentifier(prop.name) && !ts.isStringLiteralLike(prop.name)) return undefined
    const val = unwrapExpression(prop.initializer)
    if (val.kind === SK.TrueKeyword) flags[prop.name.text] = true
    else if (val.kind === SK.FalseKeyword) flags[prop.name.text] = false
    else return undefined
  }
  return flags
}

function isUnshadowedObjectFreezeCall(expr: ts.Expression, parsed: ParsedModule): ts.Expression | undefined {
  const inner = unwrapExpression(expr)
  if (!ts.isCallExpression(inner) || inner.arguments.length !== 1 || ts.isSpreadElement(inner.arguments[0]!)) return undefined
  const callee = unwrapExpression(inner.expression)
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || callee.name.text !== 'freeze') return undefined
  const obj = unwrapExpression(callee.expression)
  if (!ts.isIdentifier(obj) || obj.text !== 'Object') return undefined
  if (isNameShadowedAt(obj, 'Object', 'global') || parsed.localDecls.has('Object') || parsed.imports.has('Object')) return undefined
  return inner.arguments[0]!
}

function hasObjectFreezeTampering(file: ts.SourceFile): boolean {
  if (hasPropertyMutationInSubtree(file, 'Object')
    || hasPropertyMutationInSubtree(file, 'Reflect')
    || [...globalIdentifiers].some(name => hasPropertyMutationInSubtree(file, name))) {
    return true
  }
  let tampered = false
  const scan = (node: ts.Node) => {
    if (tampered || isTypeSyntaxNode(node)) return
    if (ts.isIdentifier(node) && isIdentifierReference(node)) {
      if (globalIdentifiers.has(node.text) || node.text === 'Reflect') {
        tampered = true
        return
      }
      if (node.text === 'Object') {
        const parent = node.parent
        const isDirectFreezeCall = Boolean(
          parent && ts.isPropertyAccessExpression(parent) && !parent.questionDotToken
          && parent.expression === node && parent.name.text === 'freeze'
          && parent.parent && ts.isCallExpression(parent.parent) && parent.parent.expression === parent,
        )
        if (!isDirectFreezeCall) {
          tampered = true
          return
        }
      }
    }
    forEachChild(node, scan)
  }
  scan(file)
  return tampered
}

function isPureLiteralOrFrozenLiteral(expr: ts.Expression, parsed: ParsedModule): boolean {
  const inner = unwrapExpression(expr)
  if (primitive(inner) || inner.kind === SK.UndefinedKeyword) return true
  if (ts.isArrayLiteralExpression(inner)) {
    return inner.elements.every(el => !ts.isSpreadElement(el) && isPureLiteralOrFrozenLiteral(el, parsed))
  }
  if (ts.isObjectLiteralExpression(inner)) {
    return inner.properties.every(prop =>
      ts.isPropertyAssignment(prop)
      && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) || ts.isNumericLiteral(prop.name))
      && isPureLiteralOrFrozenLiteral(prop.initializer, parsed))
  }
  const frozenArg = isUnshadowedObjectFreezeCall(inner, parsed)
  return frozenArg ? isPureLiteralOrFrozenLiteral(frozenArg, parsed) : false
}

function hasMutatingArrayReference(file: ts.SourceFile, name: string): boolean {
  if (isNameMutatedInSubtree(file, name) || hasPropertyMutationInSubtree(file, name)) return true
  let mutated = false
  const scan = (node: ts.Node) => {
    if (mutated || isTypeSyntaxNode(node)) return
    if (ts.isDeleteExpression(node)) {
      const target = unwrapExpression(node.expression)
      if ((ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))) {
        const recv = unwrapExpression(target.expression)
        if (ts.isIdentifier(recv) && recv.text === name) {
          mutated = true
          return
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression)
      if (ts.isPropertyAccessExpression(callee)) {
        const recv = unwrapExpression(callee.expression)
        if (ts.isIdentifier(recv) && recv.text === name && mutatingPropertyMethods.has(callee.name.text)) {
          mutated = true
          return
        }
        if ((callee.name.text === 'assign' || callee.name.text === 'defineProperty'
          || callee.name.text === 'defineProperties' || callee.name.text === 'setPrototypeOf'
          || callee.name.text === 'set' || callee.name.text === 'deleteProperty'
          || callee.name.text === 'call' || callee.name.text === 'apply' || callee.name.text === 'bind')
          && node.arguments.some((arg) => {
            const u = unwrapExpression(ts.isSpreadElement(arg) ? arg.expression : arg)
            return ts.isIdentifier(u) && u.text === name
          })) {
          mutated = true
          return
        }
      } else if (ts.isElementAccessExpression(callee)) {
        const recv = unwrapExpression(callee.expression)
        if (ts.isIdentifier(recv) && recv.text === name) {
          mutated = true
          return
        }
      }
    }
    forEachChild(node, scan)
  }
  scan(file)
  return mutated
}

function hasOnlyReadOnlyLengthReferences(file: ts.SourceFile, name: string): boolean {
  let ok = true
  const scan = (node: ts.Node) => {
    if (!ok || isTypeSyntaxNode(node)) return
    if (ts.isIdentifier(node) && node.text === name && isIdentifierReference(node)) {
      const parent = node.parent
      const isLengthRead = Boolean(
        parent && ts.isPropertyAccessExpression(parent) && !parent.questionDotToken
        && parent.expression === node && parent.name.text === 'length'
        && !(parent.parent && ts.isDeleteExpression(parent.parent))
        && !(parent.parent && ts.isBinaryExpression(parent.parent) && isAssignmentOperator(parent.parent.operatorToken.kind) && parent.parent.left === parent)
        && !(parent.parent && (ts.isPrefixUnaryExpression(parent.parent) || ts.isPostfixUnaryExpression(parent.parent))
          && (parent.parent.operator === SK.PlusPlusToken || parent.parent.operator === SK.MinusMinusToken)),
      )
      if (!isLengthRead) {
        ok = false
        return
      }
    }
    forEachChild(node, scan)
  }
  scan(file)
  return ok
}

function extractTeachingEpochsEmptyFromParsed(parsed: ParsedModule): 'frozen' | 'unfrozen' | undefined {
  const exp = parsed.exports.get('APPROVED_LEARN_TEACHING_EPOCHS')
  if (!exp || exp.kind !== 'local' || exp.names.length !== 1) return undefined
  const localName = exp.names[0]!
  const decls = parsed.localDecls.get(localName)
  if (!decls || decls.length !== 1) return undefined
  const decl = decls[0]!
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return undefined
  const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
    && (decl.parent.flags & NF.Const) !== 0)
  if (!isConst) return undefined
  const init = unwrapExpression(decl.initializer)
  if (ts.isArrayLiteralExpression(init) && init.elements.length === 0) {
    return hasDisallowedBindingReference(parsed.file, decl, localName) ? undefined : 'unfrozen'
  }
  const frozenArg = isUnshadowedObjectFreezeCall(init, parsed)
  if (!frozenArg) return undefined
  const frozenArray = unwrapExpression(frozenArg)
  if (!ts.isArrayLiteralExpression(frozenArray) || frozenArray.elements.length !== 0) return undefined
  if (hasObjectFreezeTampering(parsed.file) || hasMutatingArrayReference(parsed.file, localName)) return undefined
  // Verify no executable statement before the declaration can tamper with Object.freeze.
  let foundDeclStmt = false
  for (const stmt of parsed.file.statements) {
    if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.includes(decl)) {
      for (const prior of stmt.declarationList.declarations) {
        if (prior === decl) break
        if (!prior.initializer || !isPureLiteralOrFrozenLiteral(prior.initializer, parsed)) return undefined
      }
      foundDeclStmt = true
      break
    }
    if (ts.isImportDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)
      || ts.isFunctionDeclaration(stmt) || ts.isEmptyStatement(stmt)) {
      continue
    }
    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & NF.Const) !== 0
      && stmt.declarationList.declarations.every(d => d.initializer && isPureLiteralOrFrozenLiteral(d.initializer, parsed))) {
      continue
    }
    return undefined
  }
  return foundDeclStmt ? 'frozen' : undefined
}

function extractTeachingEpochFlagOffFromParsed(parsed: ParsedModule): boolean | undefined {
  const exp = parsed.exports.get('HAS_APPROVED_LEARN_TEACHING_EPOCHS')
  if (!exp || exp.kind !== 'local' || exp.names.length !== 1) return undefined
  const localName = exp.names[0]!
  const decls = parsed.localDecls.get(localName)
  if (!decls || decls.length !== 1) return undefined
  const decl = decls[0]!
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return undefined
  const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
    && (decl.parent.flags & NF.Const) !== 0)
  if (!isConst || hasDisallowedBindingReference(parsed.file, decl, localName)) return undefined
  const init = unwrapExpression(decl.initializer)
  return init.kind === SK.FalseKeyword ? true : undefined
}

function extractExportedFunctionNode(parsed: ParsedModule, exportName: string): ts.FunctionLikeDeclarationBase | undefined {
  const exp = parsed.exports.get(exportName)
  if (!exp || exp.kind !== 'local') return undefined
  let decl: ts.Node | undefined = exp.node
  if (ts.isExportSpecifier(decl) && exp.names.length === 1) {
    const locals = parsed.localDecls.get(exp.names[0]!)
    if (!locals || locals.length !== 1) return undefined
    decl = locals[0]
  } else if (exp.names.length === 1) {
    const locals = parsed.localDecls.get(exp.names[0]!)
    if (!locals || locals.length !== 1) return undefined
  }
  if (!decl) return undefined
  if (ts.isFunctionDeclaration(decl)) return decl
  if (ts.isVariableDeclaration(decl) && decl.initializer && ts.isIdentifier(decl.name)) {
    const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
      && (decl.parent.flags & NF.Const) !== 0)
    if (!isConst || isNameMutatedInSubtree(parsed.file, decl.name.text)) return undefined
    const init = unwrapExpression(decl.initializer)
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init
  }
  return undefined
}

function evalCapabilityFlagExpr(
  expr: ts.Expression,
  capNames: ReadonlySet<string>,
  flags: Readonly<Record<string, boolean>>,
): boolean | undefined {
  const inner = unwrapExpression(expr)
  if (ts.isPrefixUnaryExpression(inner) && inner.operator === SK.ExclamationToken) {
    const val = evalCapabilityFlagExpr(inner.operand, capNames, flags)
    return val === undefined ? undefined : !val
  }
  if (ts.isBinaryExpression(inner)) {
    if (inner.operatorToken.kind === SK.AmpersandAmpersandToken) {
      const left = evalCapabilityFlagExpr(inner.left, capNames, flags)
      if (left === false) return false
      if (left === true) return evalCapabilityFlagExpr(inner.right, capNames, flags)
      return undefined
    }
    if (inner.operatorToken.kind === SK.BarBarToken) {
      const left = evalCapabilityFlagExpr(inner.left, capNames, flags)
      if (left === true) return true
      if (left === false) return evalCapabilityFlagExpr(inner.right, capNames, flags)
      return undefined
    }
  }
  if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken) {
    const recv = unwrapExpression(inner.expression)
    if (ts.isIdentifier(recv) && capNames.has(recv.text)) {
      const flag = inner.name.text
      if (Object.hasOwn(flags, flag) && flags[flag] === false) return false
    }
  }
  return undefined
}

function extractCapabilityPredicateResult(
  parsed: ParsedModule,
  exportName: string,
  resolve: (specifier: string) => string | undefined,
  flags: Readonly<Record<string, boolean>> | undefined,
): boolean | undefined {
  if (!flags) return undefined
  const capNames = new Set<string>()
  for (const [localName, imp] of parsed.imports) {
    if (imp.imported === 'LEARN_MEASUREMENT_CAPABILITIES'
      && resolve(imp.specifier) === CAPABILITY_MANIFEST_PATH
      && !parsed.localDecls.has(localName)) {
      capNames.add(localName)
    }
  }
  if (!capNames.size) return undefined
  const fn = extractExportedFunctionNode(parsed, exportName)
  if (!fn || fn.parameters.length !== 0 || fn.asteriskToken) return undefined
  if (ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword)) return undefined
  let retExpr: ts.Expression | undefined
  if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
    retExpr = fn.body
  } else if (fn.body && ts.isBlock(fn.body) && fn.body.statements.length === 1) {
    const only = fn.body.statements[0]!
    if (ts.isReturnStatement(only) && only.expression) retExpr = only.expression
  }
  if (!retExpr) return undefined
  return evalCapabilityFlagExpr(retExpr, capNames, flags)
}

function extractTeachingDeliveryResult(
  parsed: ParsedModule,
  resolve: (specifier: string) => string | undefined,
  flags: Readonly<Record<string, boolean>> | undefined,
): boolean | undefined {
  return extractCapabilityPredicateResult(parsed, 'needsTeachingDelivery', resolve, flags)
}

function parseModule(path: string, source: string): ParsedModule {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const typeAliases = new Map<string, Set<ReceiverRole>>()
  const typeAliasNodes = new Map<string, ts.TypeAliasDeclaration | ts.InterfaceDeclaration>()
  const typeImports = new Map<string, TypeImportBinding>()
  const typeExports = new Map<string, TypeExportBinding>()
  const typeWildcardReexports: string[] = []
  const generatedBindings = new Set<string>()
  const byFactory = new Set<string>()
  const componentClientFactories = new Set<string>()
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
      typeAliasNodes.set(statement.name.text, statement)
      if (hasExportModifier(statement)) {
        typeExports.set(statement.name.text, { kind: 'local', name: statement.name.text })
      }
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const { name, node } of typeNodes) {
      const roles = typeAliases.get(name) ?? new Set<ReceiverRole>()
      unionInto(roles, rolesFromTypeDecl(node, typeAliases))
      if (roles.size) typeAliases.set(name, roles)
    }
  }

  const addLocal = (name: string, node: ts.Node) => {
    const list = localDecls.get(name) ?? []
    list.push(node)
    localDecls.set(name, list)
  }

  const pendingVarDecls: ts.VariableDeclaration[] = []
  for (const statement of file.statements) {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) continue
    if (ts.isImportDeclaration(statement)) {
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue
      const specifier = statement.moduleSpecifier.text
      const clause = statement.importClause
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          const imported = (element.propertyName ?? element.name).text
          typeImports.set(element.name.text, { specifier, imported })
        }
      }
      if (clause?.isTypeOnly) continue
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
      const specifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined
      if (!statement.exportClause) {
        if (specifier) {
          typeWildcardReexports.push(specifier)
          if (!statement.isTypeOnly) wildcardReexports.push({ specifier, node: statement })
        }
      } else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          const exported = element.name.text
          const local = (element.propertyName ?? element.name).text
          if (specifier) {
            typeExports.set(exported, { kind: 'reexport', specifier, imported: local })
            if (!statement.isTypeOnly && !element.isTypeOnly) {
              exports.set(exported, { kind: 'reexport', specifier, imported: local, node: statement })
            }
          } else {
            typeExports.set(exported, { kind: 'local', name: local })
            if (!statement.isTypeOnly && !element.isTypeOnly) {
              exports.set(exported, { kind: 'local', names: [local], node: element })
            }
          }
        }
      } else if (ts.isNamespaceExport(statement.exportClause) && specifier) {
        if (!statement.isTypeOnly) {
          exports.set(statement.exportClause.name.text, { kind: 'reexport', specifier, imported: '*', node: statement })
        }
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
        if (declaration.initializer || !ts.isIdentifier(declaration.name)) pendingVarDecls.push(declaration)
      }
      continue
    }
    sideEffects.push(statement)
  }
  const checkTopLevelPure = (expr: ts.Expression) => isPureExpression(expr, imports, { allowBareSymbol: true })
  for (const declaration of pendingVarDecls) {
    if (!isPureBindingName(declaration.name, checkTopLevelPure)
      || (declaration.initializer && !checkTopLevelPure(declaration.initializer))) {
      sideEffects.push(declaration)
    }
  }

  return {
    file,
    typeAliases,
    typeAliasNodes,
    typeImports,
    typeExports,
    typeWildcardReexports,
    generatedBindings,
    byFactory,
    componentClientFactories,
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
  context?: ModuleLookup,
): Edges {
  const {
    file,
    typeAliases,
    typeAliasNodes,
    typeImports,
    generatedBindings,
    byFactory,
    componentClientFactories,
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
    inserts: false,
    storage: false,
    schedulerCancel: false,
    dbSystem: false,
  }
  const seenTargets = new Set<string>()
  const seenWriteTargets = new Set<string>()
  const seenWriteImports = new Set<string>()
  const seenWriteLocals = new Set<string>()
  let onWriteActiveLocal: ((decl: ts.Node) => void) | undefined
  const resolvedSpecifiers = new Map<string, string | undefined>()
  const resolveCached = (specifier: string) => {
    if (resolvedSpecifiers.has(specifier)) return resolvedSpecifiers.get(specifier)
    const found = load(specifier)
    resolvedSpecifiers.set(specifier, found)
    return found
  }
  const capabilityBindings = new Set<string>()
  const teachingDeliveryBindings = new Set<string>()
  const teachingEpochsBindings = new Set<string>()
  const teachingEpochFlagBindings = new Set<string>()
  for (const [localName, imp] of imports) {
    if (imp.imported === 'LEARN_MEASUREMENT_CAPABILITIES' && resolveCached(imp.specifier) === CAPABILITY_MANIFEST_PATH) {
      capabilityBindings.add(localName)
    } else if (imp.imported === 'needsTeachingDelivery' && resolveCached(imp.specifier) === TEACHING_DELIVERY_PATH) {
      teachingDeliveryBindings.add(localName)
    } else if (imp.imported === 'APPROVED_LEARN_TEACHING_EPOCHS'
      && resolveCached(imp.specifier) === TEACHING_EPOCH_REGISTRY_PATH
      && !localDecls.has(localName)
      && !hasMutatingArrayReference(file, localName)) {
      teachingEpochsBindings.add(localName)
    } else if (imp.imported === 'HAS_APPROVED_LEARN_TEACHING_EPOCHS'
      && resolveCached(imp.specifier) === TEACHING_EPOCH_FLAG_PATH
      && !localDecls.has(localName)
      && !isNameMutatedInSubtree(file, localName)) {
      teachingEpochFlagBindings.add(localName)
    }
  }
  const resolvedTypeCache = new Map<string, Set<ReceiverRole>>()
  const resolvingTypeNames = new Set<string>()
  const resolveTypeName = (name: string): Set<ReceiverRole> | undefined => {
    if (resolvedTypeCache.has(name)) return resolvedTypeCache.get(name)
    if (resolvingTypeNames.has(name)) return undefined
    resolvingTypeNames.add(name)
    const roles = new Set<ReceiverRole>()
    const localNode = typeAliasNodes.get(name)
    if (localNode) {
      unionInto(roles, rolesFromTypeDecl(localNode, typeAliases, resolveTypeName))
    } else if (context?.resolveExportedType && typeImports.has(name)) {
      const imp = typeImports.get(name)!
      const targetFile = resolveCached(imp.specifier)
      if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
        unionInto(roles, context.resolveExportedType(targetFile, imp.imported))
      }
    }
    resolvingTypeNames.delete(name)
    if (!resolvingTypeNames.size) resolvedTypeCache.set(name, roles)
    return roles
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

  const registeredLocalNames = new Set<string>()
  for (const reg of registrations.values()) {
    if (reg.kind !== 'convex' || reg.source !== file.fileName) continue
    const expName = entryExportSymbol(reg)
    const exp = moduleExports.get(expName)
    if (exp?.kind === 'local') {
      for (const localName of exp.names) registeredLocalNames.add(localName)
    }
  }

  function importedCallTarget(expr: ts.CallExpression): { specifier: string, imported: string } | undefined {
    const callee = unwrapExpression(expr.expression)
    if (ts.isIdentifier(callee)) {
      const imp = imports.get(callee.text)
      return imp && imp.imported !== '*' && !isNameShadowedAt(callee, callee.text, 'import')
        ? { specifier: imp.specifier, imported: imp.imported }
        : undefined
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const obj = unwrapExpression(callee.expression)
      if (ts.isIdentifier(obj)) {
        const imp = imports.get(obj.text)
        if (imp?.imported === '*' && !isNameShadowedAt(obj, obj.text, 'import')) {
          return { specifier: imp.specifier, imported: callee.name.text }
        }
      }
    }
    return undefined
  }

  function isDirectBuilderCall(expr: ts.CallExpression): boolean {
    const target = importedCallTarget(expr)
    if (!target) return false
    const resolved = resolveCached(target.specifier)
    if (!resolved) return false
    if (resolved === generatedServer) return builderKinds.has(target.imported) || target.imported === 'httpAction'
    const status = context?.provedModules?.get(resolved)
    return Boolean(status?.builders[target.imported] && status.proved.has(target.imported))
  }

  function isConvexRegistrationCall(expr: ts.CallExpression): boolean {
    if (expr.arguments.length < 1) return false
    if (isDirectBuilderCall(expr)) return true
    if (!importedCallTarget(expr)) return false
    let current: ts.Node = expr
    while (current.parent && (ts.isParenthesizedExpression(current.parent) || ts.isAsExpression(current.parent)
      || ts.isSatisfiesExpression(current.parent) || ts.isNonNullExpression(current.parent))) {
      current = current.parent
    }
    const decl = current.parent
    return Boolean(decl && ts.isVariableDeclaration(decl) && decl.initializer === current
      && ts.isIdentifier(decl.name) && registeredLocalNames.has(decl.name.text)
      && decl.parent && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0)
  }

  const verifiedRegistrationFactoryNames = new Set(['defineTeachingRead', 'defineTeachingMutation', 'disclosureLiterals', 'budgetLearnMutation'])

  function isVerifiedPureFactoryCall(call: ts.CallExpression): boolean {
    const target = importedCallTarget(call)
    if (target) {
      if (!verifiedRegistrationFactoryNames.has(target.imported)) return false
      const resolved = resolveCached(target.specifier)
      if (!resolved || !runtimeSource.test(resolved)) return false
      return Boolean(context?.isPureCallee?.(resolved, target.imported))
    }
    const callee = unwrapExpression(call.expression)
    if (ts.isIdentifier(callee) && !imports.has(callee.text)
      && !isNameShadowedAt(callee, callee.text, 'top-level-local')) {
      return Boolean(context?.isPureValidatorHelper?.(file.fileName, callee.text))
    }
    return false
  }

  function isVerifiedRegistrationOrBuilderCall(call: ts.CallExpression): boolean {
    if (isDirectBuilderCall(call)) return true
    if (!isConvexRegistrationCall(call)) return false
    const target = importedCallTarget(call)
    if (!target) return false
    const resolved = resolveCached(target.specifier)
    if (!resolved || !runtimeSource.test(resolved)) return false
    return Boolean(context?.isPureCallee?.(resolved, target.imported))
  }

  function isParsedValidatorValueRoot(node: ts.Expression, depth = 0): boolean {
    if (depth > 3) return false
    const expr = unwrapExpression(node)
    if (ts.isPropertyAccessExpression(expr)) {
      const inner = unwrapExpression(expr.expression)
      if (ts.isPropertyAccessExpression(inner) && (inner.name.text === 'shape' || inner.name.text === 'fields')) {
        return isParsedValidatorValueRoot(inner.expression, depth + 1)
      }
      return false
    }
    const nestedOpts = {
      allowBareSymbol: true,
      allowPureCall: isVerifiedPureFactoryCall,
      isValidatorValueRoot: (child: ts.Expression) => isParsedValidatorValueRoot(child, depth + 1),
    }
    const checkChild = (child: ts.Expression) => isPureExpression(child, imports, nestedOpts)
    if (ts.isElementAccessExpression(expr)) {
      const inner = unwrapExpression(expr.expression)
      if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'options'
        && checkChild(expr.argumentExpression)) {
        return isParsedValidatorValueRoot(inner.expression, depth + 1)
      }
      return false
    }
    if (ts.isCallExpression(expr)) {
      const callee = unwrapExpression(expr.expression)
      if (ts.isIdentifier(callee)) {
        const imp = imports.get(callee.text)
        if (imp) {
          if (imp.imported !== '*' && !isNameShadowedAt(callee, callee.text, 'import')) {
            const resolved = resolveCached(imp.specifier)
            if (resolved && runtimeSource.test(resolved)
              && context?.isValidatorHelperExport?.(resolved, imp.imported, false)
              && expr.arguments.every(arg => checkCallArg(arg, checkChild))) {
              return true
            }
          }
        } else if (!isNameShadowedAt(callee, callee.text, 'top-level-local')
          && context?.isPureValidatorHelper?.(file.fileName, callee.text)
          && expr.arguments.every(arg => checkCallArg(arg, checkChild))) {
          return true
        }
      }
      return isPureValidatorChain(expr, checkChild, imports, nestedOpts.isValidatorValueRoot)
    }
    if (ts.isIdentifier(expr)) {
      const imp = imports.get(expr.text)
      if (imp) {
        if (imp.imported === '*' || isNameShadowedAt(expr, expr.text, 'import')) return false
        const resolved = resolveCached(imp.specifier)
        return Boolean(resolved && runtimeSource.test(resolved) && context?.isValidatorExport?.(resolved, imp.imported, false))
      }
      if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return false
      const locals = localDecls.get(expr.text)
      if (locals?.length === 1) {
        const decl = locals[0]!
        if (ts.isVariableDeclaration(decl) && decl.initializer
          && decl.parent && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0
          && !isNameMutatedInSubtree(file, expr.text)
          && !hasPropertyMutationInSubtree(file, expr.text)) {
          const localInit = unwrapExpression(decl.initializer)
          return isParsedValidatorValueRoot(localInit, depth + 1)
        }
      }
    }
    return false
  }

  function isExcludedRegistrationSideEffect(node: ts.Node): boolean {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return false
    const isConst = Boolean(node.parent && ts.isVariableDeclarationList(node.parent)
      && (node.parent.flags & NF.Const) !== 0)
    if (!isConst) return false
    const pureArgOpts = {
      allowBareSymbol: true,
      allowPureCall: isVerifiedPureFactoryCall,
      isValidatorValueRoot: (child: ts.Expression) => isParsedValidatorValueRoot(child, 0),
    }
    const init = unwrapExpression(node.initializer)
    if (ts.isCallExpression(init) && (isVerifiedRegistrationOrBuilderCall(init) || isVerifiedPureFactoryCall(init))) {
      return init.arguments.every(arg => checkCallArg(arg, child => isPureExpression(child, imports, pureArgOpts)))
    }
    return isPureExpression(init, imports, pureArgOpts)
  }

  let effectiveSideEffects = context?.effectiveSideEffectsCache?.get(parsed)
  if (!effectiveSideEffects) {
    effectiveSideEffects = sideEffects.filter(node => !isExcludedRegistrationSideEffect(node))
    context?.effectiveSideEffectsCache?.set(parsed, effectiveSideEffects)
  }

  // Determine the subset of AST root nodes reachable from `symbol` (or whole file for '*').
  let rootsToAnalyse: ts.Node[]
  let initialWriteRoots: ts.Node[] | undefined
  if (symbol === '*') {
    rootsToAnalyse = [file]
  } else {
    const exp = moduleExports.get(symbol)
    if (!exp) {
      if (wildcardReexports.length) {
        for (const reexport of wildcardReexports) dependency(reexport.specifier, symbol, reexport.node, true)
        rootsToAnalyse = [...effectiveSideEffects]
      } else {
        rootsToAnalyse = [file]
      }
    } else if (exp.kind === 'reexport') {
      dependency(exp.specifier, exp.imported, exp.node, true)
      rootsToAnalyse = [...effectiveSideEffects]
    } else {
      const worklist: ts.Node[] = [exp.node, ...effectiveSideEffects]
      const directRoots = new Set<ts.Node>([exp.node, ...effectiveSideEffects])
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
          for (const decl of localDecls.get(name)!) {
            worklist.push(decl)
            directRoots.add(decl)
          }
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
      initialWriteRoots = [...directRoots]
    }
  }

  function extractFnInit(initializer: ts.Expression | undefined): ts.FunctionLikeDeclarationBase | undefined {
    if (!initializer) return undefined
    const init = unwrapExpression(initializer)
    if (init.kind === SK.ArrowFunction || init.kind === SK.FunctionExpression) {
      return init as ts.FunctionLikeDeclarationBase
    }
  }

  function prebindHoistedFunctions(statements: ts.NodeArray<ts.Statement>, scope: Scope) {
    for (const stmt of statements) {
      if (stmt.kind === SK.FunctionDeclaration) {
        const fn = stmt as ts.FunctionDeclaration
        if (fn.name) {
          scope.bindings.set(fn.name.text, {
            roles: new Set(),
            isConstSymbol: false,
            isConst: true,
            fnNode: fn,
            mutated: false,
          })
        }
      }
    }
  }

  // Build root module lexical scope (top-level imports, hoisted declarations, const symbols, and top-level bindings).
  function buildRootScope(): Scope {
    const scope = createScope(undefined, file)
    for (const name of generatedBindings) {
      scope.bindings.set(name, { roles: new Set(['generated']), isConstSymbol: false, isConst: true, mutated: false })
    }
    for (const name of imports.keys()) {
      if (!scope.bindings.has(name)) {
        scope.bindings.set(name, { roles: new Set(), isConstSymbol: false, isConst: true, mutated: false })
      }
    }
    prebindHoistedFunctions(file.statements, scope)
    for (const statement of file.statements) {
      if ((ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
        scope.bindings.set(statement.name.text, { roles: new Set(), isConstSymbol: false, isConst: true, mutated: false })
      }
    }
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue
      const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const roles = rolesFromTypeNode(decl.type, typeAliases, scope, resolveTypeName)
          scope.bindings.set(decl.name.text, {
            roles,
            isConstSymbol: isConst && isPureSymbolDeclaration(decl, scope),
            isConst,
            constInit: isConst ? decl.initializer : undefined,
            fnNode: extractFnInit(decl.initializer),
            mutated: false,
          })
        } else {
          const names: string[] = []
          collectBoundNames(decl.name, names)
          for (const name of names) {
            scope.bindings.set(name, { roles: new Set(), isConstSymbol: false, isConst, mutated: false })
          }
        }
      }
    }
    return scope
  }
  const rootScope = buildRootScope()

  const teachingEpochsReadOnlyLengthCache = new Map<string, boolean>()
  function isEmptyTeachingEpochsLength(expr: ts.Expression, scope: Scope): boolean {
    const inner = unwrapExpression(expr)
    if (!ts.isPropertyAccessExpression(inner) || inner.questionDotToken || inner.name.text !== 'length') return false
    const recv = unwrapExpression(inner.expression)
    if (!ts.isIdentifier(recv) || !teachingEpochsBindings.has(recv.text) || isNameShadowedAt(recv, recv.text, 'import')) {
      return false
    }
    const binding = lookupBinding(scope, recv.text)
    if (binding && binding.scope !== rootScope) return false
    const state = context?.teachingEpochsEmpty ? context.teachingEpochsEmpty() : undefined
    if (state === 'frozen') return true
    if (state === 'unfrozen') {
      let onlyLength = teachingEpochsReadOnlyLengthCache.get(recv.text)
      if (onlyLength === undefined) {
        onlyLength = hasOnlyReadOnlyLengthReferences(file, recv.text)
        teachingEpochsReadOnlyLengthCache.set(recv.text, onlyLength)
      }
      return onlyLength
    }
    return false
  }

  function evalNonNegativeIntegerLiteral(expr: ts.Expression): number | undefined {
    const inner = unwrapExpression(expr)
    if (ts.isNumericLiteral(inner)) {
      const value = Number(inner.text)
      return Number.isSafeInteger(value) && value >= 0 ? value : undefined
    }
    return undefined
  }

  // `strict` evaluates the exact boolean value; otherwise only truthiness is known.
  // `unknown && false` is falsy, but its value is not necessarily the boolean `false`.
  function evalCapabilityBool(expr: ts.Expression, scope: Scope, seen = new Set<ts.Node>(), strict = false): boolean | undefined {
    const inner = unwrapExpression(expr)
    if (strict && (inner.kind === SK.TrueKeyword || inner.kind === SK.FalseKeyword)) return inner.kind === SK.TrueKeyword
    if (ts.isIdentifier(inner)) {
      if (teachingEpochFlagBindings.has(inner.text) && !isNameShadowedAt(inner, inner.text, 'import')) {
        const binding = lookupBinding(scope, inner.text)
        if ((!binding || binding.scope === rootScope) && context?.teachingEpochFlagOff?.() === true) {
          return false
        }
      }
      const bound = lookupBinding(scope, inner.text)
      if (bound?.info.isConst && !bound.info.mutated && bound.info.constInit && !seen.has(bound.info.constInit)) {
        if (bound.scope === rootScope && isNameShadowedAt(inner, inner.text, 'top-level-local')) {
          return undefined
        }
        const owner = bound.scope.owner ?? file
        if (!isNameMutatedInSubtree(owner, inner.text)) {
          seen.add(bound.info.constInit)
          try {
            return evalCapabilityBool(bound.info.constInit, bound.scope, seen, strict)
          } finally {
            seen.delete(bound.info.constInit)
          }
        }
      }
      return undefined
    }
    if (ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken) {
      const val = evalCapabilityBool(inner.operand, scope, seen, false)
      return val === undefined ? undefined : !val
    }
    if (ts.isBinaryExpression(inner)) {
      if (inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const left = evalCapabilityBool(inner.left, scope, seen, strict)
        if (strict) {
          if (left === false) return false
          return left === true ? evalCapabilityBool(inner.right, scope, seen, true) : undefined
        }
        const right = evalCapabilityBool(inner.right, scope, seen, false)
        if (left === false || right === false) return false
        if (left === true && right === true) return true
        return undefined
      }
      if (inner.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        const left = evalCapabilityBool(inner.left, scope, seen, strict)
        if (strict) {
          if (left === true) return true
          return left === false ? evalCapabilityBool(inner.right, scope, seen, true) : undefined
        }
        const right = evalCapabilityBool(inner.right, scope, seen, false)
        if (left === true || right === true) return true
        if (left === false && right === false) return false
        return undefined
      }
      const leftIsEmptyEpochsLen = isEmptyTeachingEpochsLength(inner.left, scope)
      const rightIsEmptyEpochsLen = isEmptyTeachingEpochsLength(inner.right, scope)
      if (leftIsEmptyEpochsLen || rightIsEmptyEpochsLen) {
        const leftNum = leftIsEmptyEpochsLen ? 0 : evalNonNegativeIntegerLiteral(inner.left)
        const rightNum = rightIsEmptyEpochsLen ? 0 : evalNonNegativeIntegerLiteral(inner.right)
        if (leftNum !== undefined && rightNum !== undefined) {
          const op = inner.operatorToken.kind
          if (op === SK.EqualsEqualsEqualsToken || op === SK.EqualsEqualsToken) return leftNum === rightNum
          if (op === SK.ExclamationEqualsEqualsToken || op === SK.ExclamationEqualsToken) return leftNum !== rightNum
          if (op === SK.LessThanToken) return leftNum < rightNum
          if (op === SK.LessThanEqualsToken) return leftNum <= rightNum
          if (op === SK.GreaterThanToken) return leftNum > rightNum
          if (op === SK.GreaterThanEqualsToken) return leftNum >= rightNum
        }
      }
      if (inner.operatorToken.kind === SK.EqualsEqualsEqualsToken || inner.operatorToken.kind === SK.ExclamationEqualsEqualsToken) {
        // Fold only when both operands are exact booleans.
        const left = evalCapabilityBool(inner.left, scope, seen, true)
        const right = left === undefined ? undefined : evalCapabilityBool(inner.right, scope, seen, true)
        if (left !== undefined && right !== undefined) {
          return inner.operatorToken.kind === SK.EqualsEqualsEqualsToken ? left === right : left !== right
        }
      }
    }
    if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken) {
      if (!strict && isEmptyTeachingEpochsLength(inner, scope)) {
        return false
      }
      const recv = unwrapExpression(inner.expression)
      if (ts.isIdentifier(recv) && capabilityBindings.has(recv.text) && !isNameShadowedAt(recv, recv.text, 'import')) {
        const binding = lookupBinding(scope, recv.text)
        if (!binding || binding.scope === rootScope) {
          const flags = context?.capabilityFlags ? context.capabilityFlags() : LEARN_MEASUREMENT_CAPABILITIES
          const flag = inner.name.text
          if (flags && Object.hasOwn(flags, flag) && flags[flag] === false) {
            return false
          }
        }
      }
    }
    if (ts.isCallExpression(inner) && inner.arguments.length === 0) {
      const callee = unwrapExpression(inner.expression)
      if (ts.isIdentifier(callee)) {
        const binding = lookupBinding(scope, callee.text)
        if (!binding || binding.scope === rootScope) {
          if (teachingDeliveryBindings.has(callee.text) && !isNameShadowedAt(callee, callee.text, 'import')) {
            // Only fold when the resolved `server/utils/teaching-delivery.ts` AST was verified to return an off capability flag.
            return context?.teachingDeliveryResult ? context.teachingDeliveryResult() : undefined
          }
          const imp = imports.get(callee.text)
          if (imp && context?.capabilityPredicateResult && !isNameShadowedAt(callee, callee.text, 'import')) {
            const targetFile = resolveCached(imp.specifier)
            if (targetFile && targetFile !== 'npm:locked') {
              return context.capabilityPredicateResult(targetFile, imp.imported)
            }
          }
          const localDeclsForFn = localDecls.get(callee.text)
          if (localDeclsForFn?.length === 1 && !isNameShadowedAt(callee, callee.text, 'top-level-local')) {
            const decl = localDeclsForFn[0]!
            const fn = ts.isFunctionDeclaration(decl) && decl.body && !isNameMutatedInSubtree(file, callee.text)
              ? decl
              : ts.isVariableDeclaration(decl) && decl.initializer && decl.parent
                && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0
                && !isNameMutatedInSubtree(file, callee.text)
                ? (() => {
                    const init = unwrapExpression(decl.initializer)
                    return ts.isArrowFunction(init) || ts.isFunctionExpression(init) ? init : undefined
                  })()
                : undefined
            if (fn && fn.parameters.length === 0 && !fn.asteriskToken
              && !((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name && capabilityBindings.has(fn.name.text))
              && !(ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))) {
              let retExpr: ts.Expression | undefined
              if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) retExpr = fn.body
              else if (fn.body && ts.isBlock(fn.body) && fn.body.statements.length === 1) {
                const only = fn.body.statements[0]!
                if (ts.isReturnStatement(only) && only.expression) retExpr = only.expression
              }
              if (retExpr) {
                const flags = context?.capabilityFlags ? context.capabilityFlags() : LEARN_MEASUREMENT_CAPABILITIES
                if (flags) return evalCapabilityFlagExpr(retExpr, capabilityBindings, flags)
              }
            }
          }
        }
      }
    }
    return undefined
  }

  const localParamRoles = parsed.localParamRoles ?? new Map<ts.FunctionLikeDeclarationBase, Map<number, Set<ReceiverRole>>>()
  const localReturnRoles = parsed.localReturnRoles ?? new Map<ts.FunctionLikeDeclarationBase, Set<ReceiverRole>>()
  const localScopeRoles = parsed.localScopeRoles ?? new Map<ts.Node, Map<string, Set<ReceiverRole>>>()

  function unionRoleMap(target: Map<string, Set<ReceiverRole>>, name: string, roles: Set<ReceiverRole>): boolean {
    if (!roles.size) return false
    const existing = target.get(name)
    if (!existing) {
      target.set(name, new Set(roles))
      return true
    }
    const before = existing.size
    unionInto(existing, roles)
    return existing.size > before
  }

  function seedScopeFromConverged(scope: Scope) {
    if (!scope.owner) return
    const converged = localScopeRoles.get(scope.owner)
    if (!converged) return
    for (const [name, roles] of converged) {
      if (!roles.size) continue
      const existing = scope.bindings.get(name)
      if (existing) unionInto(existing.roles, roles)
      else scope.bindings.set(name, { roles: new Set(roles), isConstSymbol: false, isConst: false, mutated: true })
    }
  }

  function recordScopeRoles(scope: Scope): boolean {
    if (!scope.owner) return false
    let changed = false
    let map = localScopeRoles.get(scope.owner)
    for (const [name, info] of scope.bindings) {
      if (!info.roles.size) continue
      if (!map) {
        map = new Map()
        localScopeRoles.set(scope.owner, map)
      }
      if (unionRoleMap(map, name, info.roles)) changed = true
    }
    return changed
  }

  function exprSources(expr: ts.Expression | undefined): InitSource[] {
    return expr ? [{ kind: 'expr', expr }] : []
  }

  function resolveInitSources(sources: readonly InitSource[], scope: Scope, seen = new Set<ts.Node>()): InitSource[] {
    const out: InitSource[] = []
    for (const source of sources) {
      if (source.kind === 'arraySlice') {
        out.push(source)
        continue
      }
      const cur = unwrapExpression(source.expr)
      if (seen.has(cur)) continue
      seen.add(cur)
      if (cur.kind === SK.Identifier) {
        const bound = lookupBinding(scope, (cur as ts.Identifier).text)
        if (bound?.info.isConst && !bound.info.mutated) {
          if (bound.info.initSources?.length) {
            out.push(...resolveInitSources(bound.info.initSources, bound.scope, seen))
            continue
          }
          if (bound.info.constInit) {
            out.push(...resolveInitSources([{ kind: 'expr', expr: bound.info.constInit }], bound.scope, seen))
            continue
          }
        }
      } else if (cur.kind === SK.PropertyAccessExpression) {
        const pa = cur as ts.PropertyAccessExpression
        const nested = objectLiteralPropertyInits([{ kind: 'expr', expr: pa.expression }], pa.name.text, scope, seen)
        if (nested.length) {
          out.push(...resolveInitSources(nested.map(expr => ({ kind: 'expr' as const, expr })), scope, seen))
          continue
        }
      }
      out.push({ kind: 'expr', expr: cur })
    }
    return out
  }

  function objectLiteralPropertyInits(
    sources: readonly InitSource[],
    key: string,
    scope: Scope,
    seen = new Set<ts.Node>(),
  ): ts.Expression[] {
    const matches: ts.Expression[] = []
    for (const source of resolveInitSources(sources, scope, new Set(seen))) {
      if (source.kind !== 'expr' || source.expr.kind !== SK.ObjectLiteralExpression) continue
      const obj = source.expr as ts.ObjectLiteralExpression
      if (seen.has(obj)) continue
      seen.add(obj)
      for (const prop of obj.properties) {
        if (prop.kind === SK.ShorthandPropertyAssignment && (prop as ts.ShorthandPropertyAssignment).name.text === key) {
          matches.push((prop as ts.ShorthandPropertyAssignment).name)
        } else if (prop.kind === SK.PropertyAssignment) {
          const pa = prop as ts.PropertyAssignment
          let pName: string | undefined
          if (pa.name.kind === SK.Identifier || TS.isStringLiteralLike(pa.name)) {
            pName = (pa.name as ts.Identifier | ts.StringLiteralLike).text
          } else if (pa.name.kind === SK.ComputedPropertyName) {
            const cExpr = unwrapExpression((pa.name as ts.ComputedPropertyName).expression)
            if (TS.isStringLiteralLike(cExpr)) pName = cExpr.text
          }
          if (pName === key) matches.push(pa.initializer)
        } else if (prop.kind === SK.SpreadAssignment) {
          matches.push(...objectLiteralPropertyInits([{ kind: 'expr', expr: (prop as ts.SpreadAssignment).expression }], key, scope, seen))
        }
      }
      seen.delete(obj)
    }
    return matches
  }

  function expandArrayElements(
    source: InitSource,
    scope: Scope,
    seen = new Set<ts.Node>(),
  ): { items: Array<ts.Expression | undefined>, spreadRoles: Set<ReceiverRole>, opaqueSpreadAt?: number } {
    const spreadRoles = new Set<ReceiverRole>()
    const rawElements: readonly ts.Expression[] = source.kind === 'arraySlice'
      ? source.elements
      : source.expr.kind === SK.ArrayLiteralExpression
        ? (source.expr as ts.ArrayLiteralExpression).elements
        : []
    const items: Array<ts.Expression | undefined> = []
    let opaqueSpreadAt: number | undefined
    for (const el of rawElements) {
      if (el.kind === SK.OmittedExpression) {
        items.push(undefined)
      } else if (el.kind === SK.SpreadElement) {
        const inner = (el as ts.SpreadElement).expression
        const resolvedSpreads = resolveInitSources([{ kind: 'expr', expr: inner }], scope, new Set(seen))
        let expanded = false
        for (const sp of resolvedSpreads) {
          if (sp.kind === 'arraySlice' || (sp.kind === 'expr' && sp.expr.kind === SK.ArrayLiteralExpression && !seen.has(sp.expr))) {
            if (sp.kind === 'expr') seen.add(sp.expr)
            const sub = expandArrayElements(sp, scope, seen)
            items.push(...sub.items)
            unionInto(spreadRoles, sub.spreadRoles)
            if (sub.opaqueSpreadAt !== undefined && opaqueSpreadAt === undefined) {
              opaqueSpreadAt = items.length - sub.items.length + sub.opaqueSpreadAt
            }
            expanded = true
          }
        }
        if (!expanded) {
          if (opaqueSpreadAt === undefined) opaqueSpreadAt = items.length
          unionInto(spreadRoles, inferRoles(inner, scope))
        }
      } else {
        items.push(el)
        if (opaqueSpreadAt !== undefined) unionInto(spreadRoles, inferRoles(el, scope))
      }
    }
    return { items, spreadRoles, opaqueSpreadAt }
  }

  function arrayLiteralElementInits(
    sources: readonly InitSource[],
    index: number,
    scope: Scope,
  ): { exprs: ts.Expression[], spreadRoles: Set<ReceiverRole> } {
    const exprs: ts.Expression[] = []
    const spreadRoles = new Set<ReceiverRole>()
    for (const source of resolveInitSources(sources, scope)) {
      if (source.kind !== 'arraySlice' && source.expr.kind !== SK.ArrayLiteralExpression) continue
      const expanded = expandArrayElements(source, scope)
      unionInto(spreadRoles, expanded.spreadRoles)
      if (expanded.opaqueSpreadAt === undefined || index < expanded.opaqueSpreadAt) {
        const el = expanded.items[index]
        if (el) exprs.push(el)
      } else {
        for (const el of expanded.items.slice(expanded.opaqueSpreadAt)) {
          if (el) unionInto(spreadRoles, inferRoles(el, scope))
        }
      }
    }
    return { exprs, spreadRoles }
  }

  function arrayLiteralRemainingInits(
    sources: readonly InitSource[],
    startIndex: number,
    scope: Scope,
  ): { restSources: InitSource[], spreadRoles: Set<ReceiverRole> } {
    const restSources: InitSource[] = []
    const spreadRoles = new Set<ReceiverRole>()
    for (const source of resolveInitSources(sources, scope)) {
      if (source.kind !== 'arraySlice' && source.expr.kind !== SK.ArrayLiteralExpression) continue
      const expanded = expandArrayElements(source, scope)
      unionInto(spreadRoles, expanded.spreadRoles)
      if (expanded.opaqueSpreadAt === undefined || startIndex <= expanded.opaqueSpreadAt) {
        const slice = expanded.items.slice(startIndex).filter((e): e is ts.Expression => e !== undefined)
        if (slice.length) restSources.push({ kind: 'arraySlice', elements: slice })
      } else {
        for (const el of expanded.items.slice(expanded.opaqueSpreadAt)) {
          if (el) unionInto(spreadRoles, inferRoles(el, scope))
        }
      }
    }
    return { restSources, spreadRoles }
  }

  function bindPattern(
    pattern: ts.BindingName,
    sourceRoles: Set<ReceiverRole>,
    scope: Scope,
    isConst: boolean,
    isConstSymbol: boolean,
    constInit?: ts.Expression,
    fnNode?: ts.FunctionLikeDeclarationBase,
    initSources: readonly InitSource[] = [],
    forOfIterable?: ts.Expression,
  ) {
    if (ts.isIdentifier(pattern)) {
      const mergedRoles = new Set(sourceRoles)
      const converged = scope.owner ? localScopeRoles.get(scope.owner)?.get(pattern.text) : undefined
      if (converged) unionInto(mergedRoles, converged)
      scope.bindings.set(pattern.text, {
        roles: mergedRoles,
        isConstSymbol,
        isConst,
        constInit,
        forOfIterable,
        initSources: isConst && initSources.length ? [...initSources] : undefined,
        fnNode,
        mutated: false,
      })
      return
    }
    if (ts.isObjectBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        if (element.dotDotDotToken) {
          const restConstInit = initSources.length === 1 && initSources[0]!.kind === 'expr' ? initSources[0]!.expr : undefined
          bindPattern(element.name, new Set(sourceRoles), scope, isConst, false, isConst ? restConstInit : undefined, undefined, initSources)
          continue
        }
        const { key } = bindingKey(element)
        const elemRoles = key ? subRolesForProperty(sourceRoles, key) : new Set<ReceiverRole>()
        const propInits = key ? objectLiteralPropertyInits(initSources, key, scope) : []
        const childSources: InitSource[] = propInits.map(expr => ({ kind: 'expr', expr }))
        for (const propInit of propInits) unionInto(elemRoles, inferRoles(propInit, scope))
        if (element.initializer) {
          childSources.push({ kind: 'expr', expr: element.initializer })
          unionInto(elemRoles, inferRoles(element.initializer, scope))
        }
        const singleExpr = childSources.length === 1 && childSources[0]!.kind === 'expr' ? childSources[0]!.expr : undefined
        bindPattern(
          element.name,
          elemRoles,
          scope,
          isConst,
          false,
          isConst ? singleExpr : undefined,
          extractFnInit(singleExpr),
          childSources,
        )
      }
      return
    }
    pattern.elements.forEach((element, index) => {
      if (!ts.isBindingElement(element)) return
      const elemRoles = new Set<ReceiverRole>()
      const childSources: InitSource[] = []
      if (element.dotDotDotToken) {
        const fromRest = arrayLiteralRemainingInits(initSources, index, scope)
        childSources.push(...fromRest.restSources)
        unionInto(elemRoles, fromRest.spreadRoles)
      } else {
        const fromArr = arrayLiteralElementInits(initSources, index, scope)
        for (const expr of fromArr.exprs) {
          childSources.push({ kind: 'expr', expr })
          unionInto(elemRoles, inferRoles(expr, scope))
        }
        unionInto(elemRoles, fromArr.spreadRoles)
      }
      if (element.initializer) {
        childSources.push({ kind: 'expr', expr: element.initializer })
        unionInto(elemRoles, inferRoles(element.initializer, scope))
      }
      const singleExpr = childSources.length === 1 && childSources[0]!.kind === 'expr' ? childSources[0]!.expr : undefined
      bindPattern(
        element.name,
        elemRoles,
        scope,
        isConst,
        false,
        isConst ? singleExpr : undefined,
        extractFnInit(singleExpr),
        childSources,
      )
    })
  }

  function inferProxyHandlerRoles(
    handlerExpr: ts.Expression,
    targetRoles: Set<ReceiverRole>,
    scope: Scope,
    seenProxy: Set<ts.Node>,
  ): Set<ReceiverRole> {
    const roles = new Set<ReceiverRole>()
    let current = unwrapExpression(handlerExpr)
    if (current.kind === SK.Identifier) {
      const bound = lookupBinding(scope, (current as ts.Identifier).text)
      if (bound?.info.isConst && !bound.info.mutated && bound.info.constInit) {
        current = unwrapExpression(bound.info.constInit)
      }
    }
    if (seenProxy.has(current) || current.kind !== SK.ObjectLiteralExpression) return roles
    seenProxy.add(current)
    for (const prop of (current as ts.ObjectLiteralExpression).properties) {
      let fn: ts.FunctionLikeDeclarationBase | undefined
      let propName: string | undefined
      if (prop.kind === SK.MethodDeclaration && TS.isIdentifier((prop as ts.MethodDeclaration).name)) {
        fn = prop as ts.MethodDeclaration
        propName = ((prop as ts.MethodDeclaration).name as ts.Identifier).text
      } else if (prop.kind === SK.PropertyAssignment && TS.isIdentifier((prop as ts.PropertyAssignment).name)) {
        const init = unwrapExpression((prop as ts.PropertyAssignment).initializer)
        if (init.kind === SK.ArrowFunction || init.kind === SK.FunctionExpression) {
          fn = init as ts.FunctionLikeDeclarationBase
          propName = ((prop as ts.PropertyAssignment).name as ts.Identifier).text
        } else if (init.kind === SK.Identifier) {
          fn = lookupBinding(scope, (init as ts.Identifier).text)?.info.fnNode
          propName = ((prop as ts.PropertyAssignment).name as ts.Identifier).text
        }
      } else if (prop.kind === SK.ShorthandPropertyAssignment && (prop as ts.ShorthandPropertyAssignment).name.text === 'get') {
        propName = 'get'
        fn = lookupBinding(scope, 'get')?.info.fnNode
      }
      if (!fn || propName !== 'get' || !fn.body) continue
      const trapScope = createScope(scope, fn)
      fn.parameters.forEach((param, index) => {
        bindPattern(param.name, index === 0 ? targetRoles : new Set(), trapScope, false, false)
      })
      const scanTrap = (n: ts.Node, s: Scope) => {
        if (isTypeSyntaxNode(n)) return
        if (n.kind === SK.Block) {
          const bs = createScope(s, n)
          for (const stmt of (n as ts.Block).statements) scanTrap(stmt, bs)
          return
        }
        if (n.kind === SK.VariableDeclaration) {
          const d = n as ts.VariableDeclaration
          const isConst = Boolean(d.parent && d.parent.kind === SK.VariableDeclarationList
            && ((d.parent as ts.VariableDeclarationList).flags & NF.Const) !== 0)
          const dRoles = rolesFromTypeNode(d.type, typeAliases, s, resolveTypeName)
          if (d.initializer) {
            scanTrap(d.initializer, s)
            unionInto(dRoles, inferRoles(d.initializer, s, seenProxy))
          }
          bindPattern(d.name, dRoles, s, isConst, false, isConst ? d.initializer : undefined, extractFnInit(d.initializer))
          return
        }
        if (n.kind === SK.CallExpression) {
          const call = n as ts.CallExpression
          const callee = unwrapExpression(call.expression)
          if (callee.kind === SK.PropertyAccessExpression) {
            const pa = callee as ts.PropertyAccessExpression
            if (pa.name.text === 'get' && inferRoles(pa.expression, s, seenProxy).has('reflect') && call.arguments[0]) {
              unionInto(roles, inferRoles(call.arguments[0], s, seenProxy))
            }
          }
        }
        forEachChild(n, child => scanTrap(child, s))
      }
      scanTrap(fn.body, trapScope)
    }
    return roles
  }

  function inferRoles(expr: ts.Expression | undefined, scope: Scope, seenProxy = new Set<ts.Node>()): Set<ReceiverRole> {
    const out = new Set<ReceiverRole>()
    if (!expr) return out
    let current = expr
    while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)
      || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isAwaitExpression(current)) {
      if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
        unionInto(out, rolesFromTypeNode(current.type, typeAliases, scope, resolveTypeName))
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
      const baseRoles = inferRoles(current.expression, scope, seenProxy)
      const prop = current.name.text
      unionInto(out, subRolesForProperty(baseRoles, prop))
      if (!seenProxy.has(current)) {
        seenProxy.add(current)
        for (const propInit of objectLiteralPropertyInits([{ kind: 'expr', expr: current.expression }], prop, scope)) {
          unionInto(out, inferRoles(propInit, scope, seenProxy))
        }
        seenProxy.delete(current)
      }
      return out
    }
    if (ts.isObjectLiteralExpression(current)) {
      if (!seenProxy.has(current)) {
        seenProxy.add(current)
        for (const prop of current.properties) {
          if (ts.isSpreadAssignment(prop)) {
            unionInto(out, inferRoles(prop.expression, scope, seenProxy))
          }
        }
        seenProxy.delete(current)
      }
      return out
    }
    if (ts.isNewExpression(current)) {
      const callee = unwrapExpression(current.expression)
      if (ts.isIdentifier(callee)) {
        if (callee.text === 'Proxy' && current.arguments?.[0]) {
          const targetRoles = inferRoles(current.arguments[0], scope, seenProxy)
          unionInto(out, targetRoles)
          if (current.arguments[1]) {
            unionInto(out, inferProxyHandlerRoles(current.arguments[1], targetRoles, scope, seenProxy))
          }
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
          if (current.arguments[0]) unionInto(out, inferRoles(current.arguments[0], scope, seenProxy))
        } else if (ctxContainerFactories.has(callee.text)) {
          // Container holds `.ctx` (handled by PropertyAccessExpression `prop === 'ctx'`).
        }
        const bound = lookupBinding(scope, callee.text)
        if (bound?.info.fnNode) {
          const localRet = localReturnRoles.get(bound.info.fnNode)
          if (localRet) unionInto(out, localRet)
        } else if ((!bound || bound.scope === rootScope) && !localDecls.has(callee.text)
          && imports.has(callee.text) && context?.resolveExportedReturnRoles) {
          const imp = imports.get(callee.text)!
          const targetFile = resolveCached(imp.specifier)
          if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
            unionInto(out, context.resolveExportedReturnRoles(targetFile, imp.imported))
          }
        }
      }
      return out
    }
    if (ts.isConditionalExpression(current)) {
      unionInto(out, inferRoles(current.whenTrue, scope, seenProxy))
      unionInto(out, inferRoles(current.whenFalse, scope, seenProxy))
      return out
    }
    if (ts.isBinaryExpression(current)) {
      const opKind = current.operatorToken.kind
      if (opKind === SK.EqualsToken || opKind === SK.CommaToken) {
        return inferRoles(current.right, scope, seenProxy)
      }
      if (opKind === SK.QuestionQuestionToken || opKind === SK.BarBarToken || opKind === SK.AmpersandAmpersandToken
        || opKind === SK.QuestionQuestionEqualsToken || opKind === SK.BarBarEqualsToken || opKind === SK.AmpersandAmpersandEqualsToken) {
        unionInto(out, inferRoles(current.left, scope, seenProxy))
        unionInto(out, inferRoles(current.right, scope, seenProxy))
        return out
      }
    }
    return out
  }

  function propagateAssignmentTarget(
    target: ts.Expression,
    sourceRoles: Set<ReceiverRole>,
    scope: Scope,
    report?: (label: string, node: ts.Node) => void,
    initSources: readonly InitSource[] = [],
  ) {
    const expr = unwrapExpression(target)
    if (expr.kind === SK.Identifier) {
      const bound = lookupBinding(scope, (expr as ts.Identifier).text)
      if (bound) {
        bound.info.mutated = true
        bound.info.isConstSymbol = false
        unionInto(bound.info.roles, sourceRoles)
      }
      return
    }
    if (expr.kind === SK.BinaryExpression && (expr as ts.BinaryExpression).operatorToken.kind === SK.EqualsToken) {
      const binExpr = expr as ts.BinaryExpression
      const combined = new Set(sourceRoles)
      unionInto(combined, inferRoles(binExpr.right, scope))
      propagateAssignmentTarget(binExpr.left, combined, scope, report, [...initSources, { kind: 'expr', expr: binExpr.right }])
      return
    }
    if (expr.kind === SK.ObjectLiteralExpression) {
      for (const property of (expr as ts.ObjectLiteralExpression).properties) {
        if (property.kind === SK.ShorthandPropertyAssignment) {
          const sp = property as ts.ShorthandPropertyAssignment
          const name = sp.name.text
          if (report) {
            if (sourceRoles.has('generated')) report('Unresolved generated API reference', sp)
            else if (reflectMethods.has(name) && sourceRoles.has('reflect')) report(`Unresolved destructured Reflect.${name}`, sp)
            else if (sensitiveProps.has(name) && (sourceRoles.size > 0 || unambiguousConvexProps.has(name))) {
              report(`Unresolved destructured dispatch/write property ${name}`, sp)
            }
          }
          const childRoles = subRolesForProperty(sourceRoles, name)
          for (const propInit of objectLiteralPropertyInits(initSources, name, scope)) {
            unionInto(childRoles, inferRoles(propInit, scope))
          }
          if (sp.objectAssignmentInitializer) unionInto(childRoles, inferRoles(sp.objectAssignmentInitializer, scope))
          const bound = lookupBinding(scope, name)
          if (bound) {
            bound.info.mutated = true
            bound.info.isConstSymbol = false
            unionInto(bound.info.roles, childRoles)
          }
        } else if (property.kind === SK.PropertyAssignment) {
          const prop = property as ts.PropertyAssignment
          let propName: string | undefined
          if (prop.name.kind === SK.ComputedPropertyName) {
            const cExpr = unwrapExpression((prop.name as ts.ComputedPropertyName).expression)
            if (TS.isStringLiteralLike(cExpr)) propName = cExpr.text
            else if (report && sourceRoles.size > 0) report('Unresolved computed destructuring', prop)
          } else if (prop.name.kind === SK.Identifier || TS.isStringLiteralLike(prop.name)) {
            propName = (prop.name as ts.Identifier | ts.StringLiteralLike).text
          }
          if (propName && report) {
            if (sourceRoles.has('generated')) report('Unresolved generated API reference', prop)
            else if (reflectMethods.has(propName) && sourceRoles.has('reflect')) report(`Unresolved destructured Reflect.${propName}`, prop)
            else if (sensitiveProps.has(propName) && (sourceRoles.size > 0 || unambiguousConvexProps.has(propName))) {
              report(`Unresolved destructured dispatch/write property ${propName}`, prop)
            }
          }
          const childRoles = propName ? subRolesForProperty(sourceRoles, propName) : new Set<ReceiverRole>()
          const propInits = propName ? objectLiteralPropertyInits(initSources, propName, scope) : []
          for (const propInit of propInits) unionInto(childRoles, inferRoles(propInit, scope))
          propagateAssignmentTarget(
            prop.initializer,
            childRoles,
            scope,
            report,
            propInits.map(e => ({ kind: 'expr', expr: e })),
          )
        } else if (property.kind === SK.SpreadAssignment) {
          propagateAssignmentTarget((property as ts.SpreadAssignment).expression, sourceRoles, scope, report, initSources)
        }
      }
      return
    }
    if (expr.kind === SK.ArrayLiteralExpression) {
      (expr as ts.ArrayLiteralExpression).elements.forEach((el, index) => {
        if (el.kind === SK.OmittedExpression) return
        if (el.kind === SK.SpreadElement) {
          const fromRest = arrayLiteralRemainingInits(initSources, index, scope)
          propagateAssignmentTarget((el as ts.SpreadElement).expression, fromRest.spreadRoles, scope, report, fromRest.restSources)
          return
        }
        const fromArr = arrayLiteralElementInits(initSources, index, scope)
        const elemRoles = new Set<ReceiverRole>(fromArr.spreadRoles)
        for (const itemExpr of fromArr.exprs) unionInto(elemRoles, inferRoles(itemExpr, scope))
        propagateAssignmentTarget(
          el,
          elemRoles,
          scope,
          report,
          fromArr.exprs.map(e => ({ kind: 'expr', expr: e })),
        )
      })
    }
  }

  function enterFunctionScope(fn: ts.FunctionLikeDeclarationBase, parentScope: Scope): Scope {
    const fnScope = createScope(parentScope, fn)
    if (ts.isFunctionExpression(fn) && fn.name) {
      fnScope.bindings.set(fn.name.text, {
        roles: new Set(),
        isConstSymbol: false,
        isConst: true,
        fnNode: fn,
        mutated: false,
      })
    }
    for (const tp of fn.typeParameters ?? []) {
      const constraintRoles = rolesFromTypeNode(tp.constraint, typeAliases, fnScope, resolveTypeName)
      if (constraintRoles.size) fnScope.typeParams.set(tp.name.text, constraintRoles)
    }
    const isConvexHandler = isConvexHandlerFunction(fn, isConvexRegistrationCall)
    const propagated = localParamRoles.get(fn)
    fn.parameters.forEach((param, index) => {
      const roles = rolesFromTypeNode(param.type, typeAliases, fnScope, resolveTypeName)
      if (isConvexHandler && index === 0) roles.add('ctx')
      const fromCall = propagated?.get(index)
      if (fromCall) unionInto(roles, fromCall)
      if (param.initializer) unionInto(roles, inferRoles(param.initializer, fnScope))
      if (!param.type && ts.isIdentifier(param.name)) {
        unionInto(roles, rolesFromAmbientName(param.name.text))
      }
      bindPattern(param.name, roles, fnScope, false, false, undefined, undefined, exprSources(param.initializer))
    })
    return fnScope
  }

  // Propagate argument roles, return roles, and converged per-scope variable roles (fixpoint, cached per file).
  const passState = { changed: false }
  function collectBindingPatternRoles(pattern: ts.BindingName, scope: Scope, currentReturnRoles: Set<ReceiverRole> | undefined) {
    if (ts.isIdentifier(pattern)) return
    for (const element of pattern.elements) {
      if (!ts.isBindingElement(element)) continue
      if (element.propertyName && ts.isComputedPropertyName(element.propertyName)) {
        collectLocalRoles(element.propertyName.expression, scope, currentReturnRoles)
      }
      if (element.initializer) collectLocalRoles(element.initializer, scope, currentReturnRoles)
      collectBindingPatternRoles(element.name, scope, currentReturnRoles)
    }
  }

  function collectLocalRoles(node: ts.Node, scope: Scope, currentReturnRoles: Set<ReceiverRole> | undefined) {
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
        const fnScope = enterFunctionScope(fn, scope)
        let fnReturnRoles = localReturnRoles.get(fn)
        if (!fnReturnRoles) {
          fnReturnRoles = new Set<ReceiverRole>()
          localReturnRoles.set(fn, fnReturnRoles)
        }
        const beforeRet = fnReturnRoles.size
        unionInto(fnReturnRoles, rolesFromTypeNode(fn.type, typeAliases, fnScope, resolveTypeName))
        for (const param of fn.parameters) {
          collectBindingPatternRoles(param.name, fnScope, fnReturnRoles)
          if (param.initializer) collectLocalRoles(param.initializer, fnScope, fnReturnRoles)
        }
        if (fn.body) {
          if (fn.kind === SK.ArrowFunction && fn.body.kind !== SK.Block) {
            collectLocalRoles(fn.body, fnScope, fnReturnRoles)
            unionInto(fnReturnRoles, inferRoles(fn.body as ts.Expression, fnScope))
          } else {
            collectLocalRoles(fn.body, fnScope, fnReturnRoles)
          }
        }
        if (fnReturnRoles.size > beforeRet) passState.changed = true
        if (recordScopeRoles(fnScope)) passState.changed = true
        return
      }
      case SK.ReturnStatement: {
        const ret = node as ts.ReturnStatement
        if (ret.expression) {
          collectLocalRoles(ret.expression, scope, currentReturnRoles)
          if (currentReturnRoles) {
            const before = currentReturnRoles.size
            unionInto(currentReturnRoles, inferRoles(ret.expression, scope))
            if (currentReturnRoles.size > before) passState.changed = true
          }
        }
        return
      }
      case SK.Block: {
        const blockScope = createScope(scope, node)
        seedScopeFromConverged(blockScope)
        prebindHoistedFunctions((node as ts.Block).statements, blockScope)
        for (const stmt of (node as ts.Block).statements) collectLocalRoles(stmt, blockScope, currentReturnRoles)
        if (recordScopeRoles(blockScope)) passState.changed = true
        return
      }
      case SK.ForStatement:
      case SK.ForInStatement:
      case SK.ForOfStatement: {
        const loopScope = createScope(scope, node)
        seedScopeFromConverged(loopScope)
        forEachChild(node, child => collectLocalRoles(child, loopScope, currentReturnRoles))
        if (recordScopeRoles(loopScope)) passState.changed = true
        return
      }
      case SK.CatchClause: {
        const catchClause = node as ts.CatchClause
        const catchScope = createScope(scope, node)
        seedScopeFromConverged(catchScope)
        if (catchClause.variableDeclaration) {
          collectBindingPatternRoles(catchClause.variableDeclaration.name, catchScope, currentReturnRoles)
          bindPattern(catchClause.variableDeclaration.name, new Set(), catchScope, false, false)
        }
        collectLocalRoles(catchClause.block, catchScope, currentReturnRoles)
        if (recordScopeRoles(catchScope)) passState.changed = true
        return
      }
      case SK.VariableDeclaration: {
        const decl = node as ts.VariableDeclaration
        const isConst = Boolean(decl.parent && decl.parent.kind === SK.VariableDeclarationList
          && ((decl.parent as ts.VariableDeclarationList).flags & NF.Const) !== 0)
        const roles = rolesFromTypeNode(decl.type, typeAliases, scope, resolveTypeName)
        if (decl.initializer) {
          collectLocalRoles(decl.initializer, scope, currentReturnRoles)
          unionInto(roles, inferRoles(decl.initializer, scope))
        }
        collectBindingPatternRoles(decl.name, scope, currentReturnRoles)
        const forOfIterable = isConst && !decl.initializer && ts.isIdentifier(decl.name)
          && decl.parent && ts.isVariableDeclarationList(decl.parent)
          && decl.parent.parent && ts.isForOfStatement(decl.parent.parent)
          && decl.parent.parent.initializer === decl.parent
          ? decl.parent.parent.expression
          : undefined
        bindPattern(
          decl.name,
          roles,
          scope,
          isConst,
          isConst && isPureSymbolDeclaration(decl, scope),
          isConst ? decl.initializer : undefined,
          extractFnInit(decl.initializer),
          exprSources(decl.initializer),
          forOfIterable,
        )
        return
      }
      case SK.BinaryExpression: {
        const bin = node as ts.BinaryExpression
        if (isAssignmentOperator(bin.operatorToken.kind)) {
          collectLocalRoles(bin.right, scope, currentReturnRoles)
          propagateAssignmentTarget(bin.left, inferRoles(bin.right, scope), scope, undefined, [{ kind: 'expr', expr: bin.right }])
          collectLocalRoles(bin.left, scope, currentReturnRoles)
          return
        }
        break
      }
      case SK.CallExpression: {
        const call = node as ts.CallExpression
        const callee = unwrapExpression(call.expression)
        if (callee.kind === SK.Identifier) {
          const bound = lookupBinding(scope, (callee as ts.Identifier).text)
          const fnNode = bound?.info.fnNode
          if (fnNode) {
            let paramMap = localParamRoles.get(fnNode)
            if (!paramMap) {
              paramMap = new Map()
              localParamRoles.set(fnNode, paramMap)
            }
            call.arguments.forEach((arg, index) => {
              const argRoles = inferRoles(arg, scope)
              if (argRoles.size) {
                const set = paramMap!.get(index) ?? new Set<ReceiverRole>()
                const before = set.size
                unionInto(set, argRoles)
                paramMap!.set(index, set)
                if (set.size > before) passState.changed = true
              }
            })
          }
        }
        break
      }
      default:
        break
    }
    forEachChild(node, child => collectLocalRoles(child, scope, currentReturnRoles))
  }

  if (!parsed.localParamRoles || !parsed.localReturnRoles || !parsed.localScopeRoles) {
    for (let pass = 0; pass < 16; pass++) {
      passState.changed = false
      const passScope = buildRootScope()
      seedScopeFromConverged(passScope)
      collectLocalRoles(file, passScope, undefined)
      if (recordScopeRoles(passScope)) passState.changed = true
      if (!passState.changed) break
    }
    parsed.localParamRoles = localParamRoles
    parsed.localReturnRoles = localReturnRoles
    parsed.localScopeRoles = localScopeRoles
  }

  seedScopeFromConverged(rootScope)
  // Refine top-level variable initializers now that localReturnRoles and inferRoles are populated.
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        const info = rootScope.bindings.get(decl.name.text)
        if (info) unionInto(info.roles, inferRoles(decl.initializer, rootScope))
      }
    }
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

  function visitBindingPattern(pattern: ts.BindingName, scope: Scope, writeActive: boolean) {
    if (ts.isIdentifier(pattern)) return
    for (const element of pattern.elements) {
      if (!ts.isBindingElement(element)) continue
      if (element.propertyName && ts.isComputedPropertyName(element.propertyName)) {
        visit(element.propertyName.expression, scope, writeActive)
      }
      if (element.initializer) visit(element.initializer, scope, writeActive)
      visitBindingPattern(element.name, scope, writeActive)
    }
  }

  function checkBindingPattern(
    pattern: ts.BindingName,
    sourceRoles: Set<ReceiverRole>,
    scope: Scope,
    initSources: readonly InitSource[] = [],
  ) {
    if (ts.isIdentifier(pattern)) return
    if (ts.isObjectBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        if (element.dotDotDotToken) {
          if (sourceRoles.has('generated')) unknown('Unresolved generated API reference', element, true)
          checkBindingPattern(element.name, new Set(sourceRoles), scope, initSources)
          continue
        }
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
        if (key === 'system' && sourceRoles.has('db')) edges.dbSystem = true
        const childRoles = key ? subRolesForProperty(sourceRoles, key) : new Set<ReceiverRole>()
        const propInits = key ? objectLiteralPropertyInits(initSources, key, scope) : []
        const childSources: InitSource[] = propInits.map(expr => ({ kind: 'expr', expr }))
        for (const propInit of propInits) unionInto(childRoles, inferRoles(propInit, scope))
        if (element.initializer) {
          childSources.push({ kind: 'expr', expr: element.initializer })
          unionInto(childRoles, inferRoles(element.initializer, scope))
        }
        checkBindingPattern(element.name, childRoles, scope, childSources)
      }
      return
    }
    pattern.elements.forEach((element, index) => {
      if (!ts.isBindingElement(element)) return
      const childRoles = new Set<ReceiverRole>()
      const childSources: InitSource[] = []
      if (element.dotDotDotToken) {
        const fromRest = arrayLiteralRemainingInits(initSources, index, scope)
        childSources.push(...fromRest.restSources)
        unionInto(childRoles, fromRest.spreadRoles)
      } else {
        const fromArr = arrayLiteralElementInits(initSources, index, scope)
        for (const expr of fromArr.exprs) {
          childSources.push({ kind: 'expr', expr })
          unionInto(childRoles, inferRoles(expr, scope))
        }
        unionInto(childRoles, fromArr.spreadRoles)
      }
      if (element.initializer) {
        childSources.push({ kind: 'expr', expr: element.initializer })
        unionInto(childRoles, inferRoles(element.initializer, scope))
      }
      checkBindingPattern(element.name, childRoles, scope, childSources)
    })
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
        seedScopeFromConverged(blockScope)
        prebindHoistedFunctions((node as ts.Block).statements, blockScope)
        let blockWriteActive = writeActive
        for (const stmt of (node as ts.Block).statements) {
          visit(stmt, blockScope, stmt.kind === SK.FunctionDeclaration ? writeActive : blockWriteActive)
          if (blockWriteActive && statementUnconditionallyExits(stmt, blockScope)) {
            blockWriteActive = false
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
        const fnScope = enterFunctionScope(fn, scope)
        const propagated = localParamRoles.get(fn)
        fn.parameters.forEach((param, index) => {
          if (param.initializer) visit(param.initializer, fnScope, writeActive)
          visitBindingPattern(param.name, fnScope, writeActive)
          if (param.name.kind !== SK.Identifier) {
            const pRoles = rolesFromTypeNode(param.type, typeAliases, fnScope, resolveTypeName)
            if (isConvexHandlerFunction(fn, isConvexRegistrationCall) && index === 0) pRoles.add('ctx')
            const fromCall = propagated?.get(index)
            if (fromCall) unionInto(pRoles, fromCall)
            if (param.initializer) unionInto(pRoles, inferRoles(param.initializer, fnScope))
            checkBindingPattern(param.name, pRoles, fnScope, exprSources(param.initializer))
          }
        })
        if (fn.body) visit(fn.body, fnScope, writeActive)
        return
      }
      case SK.ForStatement:
      case SK.ForInStatement:
      case SK.ForOfStatement: {
        const loopScope = createScope(scope, node)
        seedScopeFromConverged(loopScope)
        forEachChild(node, child => visit(child, loopScope, writeActive))
        return
      }
      case SK.CatchClause: {
        const catchClause = node as ts.CatchClause
        const catchScope = createScope(scope, node)
        seedScopeFromConverged(catchScope)
        if (catchClause.variableDeclaration) {
          visitBindingPattern(catchClause.variableDeclaration.name, catchScope, writeActive)
          checkBindingPattern(catchClause.variableDeclaration.name, new Set(), catchScope)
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
        const initRoles = rolesFromTypeNode(decl.type, typeAliases, scope, resolveTypeName)
        if (decl.initializer) {
          visit(decl.initializer, scope, writeActive)
          unionInto(initRoles, inferRoles(decl.initializer, scope))
        }
        visitBindingPattern(decl.name, scope, writeActive)
        const declSources = exprSources(decl.initializer)
        if (decl.name.kind !== SK.Identifier) {
          checkBindingPattern(decl.name, initRoles, scope, declSources)
        }
        if (scope !== rootScope || decl.name.kind !== SK.Identifier) {
          const forOfIterable = isConst && !decl.initializer && ts.isIdentifier(decl.name)
            && decl.parent && ts.isVariableDeclarationList(decl.parent)
            && decl.parent.parent && ts.isForOfStatement(decl.parent.parent)
            && decl.parent.parent.initializer === decl.parent
            ? decl.parent.parent.expression
            : undefined
          bindPattern(
            decl.name,
            initRoles,
            scope,
            isConst,
            isConst && isPureSymbolDeclaration(decl, scope),
            isConst ? decl.initializer : undefined,
            extractFnInit(decl.initializer),
            declSources,
            forOfIterable,
          )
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
          propagateAssignmentTarget(
            bin.left,
            rhsRoles,
            scope,
            opKind === SK.EqualsToken ? (label, n) => unknown(label, n, true) : undefined,
            [{ kind: 'expr', expr: bin.right }],
          )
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
          if (writeActive && onWriteActiveLocal && localDecls.has(id.text) && !seenWriteLocals.has(id.text)) {
            const bound = lookupBinding(scope, id.text)
            if (!bound || bound.scope === rootScope) {
              seenWriteLocals.add(id.text)
              for (const decl of localDecls.get(id.text)!) onWriteActiveLocal(decl)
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
        if (name === 'system' && inferRoles(unwrapExpression(pa.expression), scope).has('db')) {
          edges.dbSystem = true
        }
        if (reflectMethods.has(name) || indirectMethods.has(name) || sensitiveProps.has(name)) {
          const receiver = unwrapExpression(pa.expression)
          const recvRoles = inferRoles(receiver, scope)
          if (recvRoles.has('reflect') && reflectMethods.has(name)) {
            if (!isTransparentProxyReflectCall(pa, scope, inferRoles)) {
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
            const isQueryDef = isConvexQueryDefinitionArg(pa, isVerifiedRegistrationOrBuilderCall)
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
        const argExpr = unwrapExpression(ea.argumentExpression)
        if (TS.isStringLiteralLike(argExpr)) {
          const key = argExpr.text
          if ((recvRoles.has('reflect') && reflectMethods.has(key))
            || recvRoles.has('generated')
            || (recvRoles.size > 0 && (sensitiveProps.has(key) || key === 'db' || key === 'storage' || key === 'scheduler'
              || (key === 'system' && recvRoles.has('db'))))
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
            || writeCalls.has(method) || dispatch.has(method) || storageMethods.has(method)) {
            const recvRoles = inferRoles(receiver, scope)
            if (storageMethods.has(method) && recvRoles.has('storage')) edges.storage = true
            if (method === 'insert' && recvRoles.has('db')) edges.inserts = true
            if (dbTableMethods.has(method) && recvRoles.has('system')) edges.dbSystem = true
            if (method === 'cancel' && recvRoles.has('scheduler')) edges.schedulerCancel = true
            if (dbTableMethods.has(method) && recvRoles.has('db')) {
              const tableArg = call.arguments[0]
              const resolvedTables = tableArg ? resolveConstantTableStrings(tableArg, scope) : undefined
              if (resolvedTables?.length) {
                for (const t of resolvedTables) edges.tables.add(t)
              } else if (method === 'query' || method === 'insert' || method === 'normalizeId') {
                edges.dynamicTables = true
              }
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
              const isDbTableQuery = method === 'query' && recvRoles.has('db') && !recvRoles.has('client') && !recvRoles.has('ctx')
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

  function isExportedLocalName(name: string, decl: ts.VariableDeclaration): boolean {
    if (decl.parent?.parent && TS.isVariableStatement(decl.parent.parent) && hasExportModifier(decl.parent.parent)) {
      return true
    }
    for (const exp of parsed.exports.values()) {
      if (exp.kind !== 'local') continue
      if (exp.names.includes(name)) return true
      if (TS.isExportAssignment(exp.node)) {
        const expr = unwrapExpression(exp.node.expression)
        if (TS.isIdentifier(expr) && expr.text === name) return true
      }
    }
    return false
  }

  function unwrapObjectFreezeArg(expr: ts.Expression): ts.Expression | undefined {
    const init = unwrapExpression(expr)
    if (!TS.isCallExpression(init) || init.arguments.length !== 1) return undefined
    const callee = unwrapExpression(init.expression)
    if (!TS.isPropertyAccessExpression(callee) || callee.name.text !== 'freeze') return undefined
    const root = unwrapExpression(callee.expression)
    if (!TS.isIdentifier(root) || root.text !== 'Object' || isNameShadowedAt(root, 'Object', 'global')) return undefined
    return init.arguments[0]
  }

  function resolveConstBindingInit(name: string, scope: Scope): { init: ts.Expression, scope: Scope } | undefined {
    const validateInit = (
      ownerNode: ts.Node,
      init: ts.Expression,
      decl: ts.VariableDeclaration | undefined,
      exported: boolean,
      bindingScope: Scope,
    ): { init: ts.Expression, scope: Scope } | undefined => {
      if (isNameMutatedInSubtree(ownerNode, name)) return undefined
      const unwrapped = unwrapExpression(init)
      if (TS.isStringLiteralLike(unwrapped)) return { init, scope: bindingScope }
      const frozenArg = unwrapObjectFreezeArg(init)
      if (frozenArg) return { init: frozenArg, scope: bindingScope }
      if (exported) return undefined
      if (TS.isElementAccessExpression(unwrapped)) return { init, scope: bindingScope }
      if (isBindingPotentiallyMutated(ownerNode, name, decl, true, imports)) {
        return undefined
      }
      return { init, scope: bindingScope }
    }
    const bound = lookupBinding(scope, name)
    if (bound && bound.scope !== rootScope) {
      if (!bound.info.isConst || bound.info.mutated || !bound.info.constInit) return undefined
      const ownerNode = bound.scope.owner ?? file
      const decl = TS.isVariableDeclaration(bound.info.constInit.parent) ? bound.info.constInit.parent : undefined
      return validateInit(ownerNode, bound.info.constInit, decl, false, bound.scope)
    }
    const decls = localDecls.get(name)
    if (decls?.length !== 1) return undefined
    const decl = decls[0]!
    if (!TS.isVariableDeclaration(decl) || !decl.initializer
      || !decl.parent || !TS.isVariableDeclarationList(decl.parent)
      || (decl.parent.flags & NF.Const) === 0) {
      return undefined
    }
    return validateInit(file, decl.initializer, decl, isExportedLocalName(name, decl), rootScope)
  }

  function resolveConstantTableStrings(expr: ts.Expression, scope: Scope, depth = 0, arrayOnly = false): string[] | undefined {
    if (depth > 4) return undefined
    const inner = unwrapExpression(expr)
    if (TS.isStringLiteralLike(inner)) return arrayOnly ? undefined : [inner.text]
    if (TS.isArrayLiteralExpression(inner)) {
      if (!inner.elements.length) return undefined
      const out: string[] = []
      for (const el of inner.elements) {
        if (TS.isSpreadElement(el)) {
          const nested = resolveConstantTableStrings(el.expression, scope, depth + 1, true)
          if (!nested?.length) return undefined
          out.push(...nested)
        } else {
          const item = unwrapExpression(el)
          if (!TS.isStringLiteralLike(item)) return undefined
          out.push(item.text)
        }
      }
      return out
    }
    const frozenArg = unwrapObjectFreezeArg(inner)
    if (frozenArg) return resolveConstantTableStrings(frozenArg, scope, depth + 1, arrayOnly)
    if (TS.isElementAccessExpression(inner)) {
      if (arrayOnly) return undefined
      const target = unwrapExpression(inner.expression)
      if (TS.isIdentifier(target)) {
        const resolved = resolveConstBindingInit(target.text, scope)
        if (resolved) return resolveConstantTableStrings(resolved.init, resolved.scope, depth + 1, true)
      } else if (TS.isArrayLiteralExpression(target)) {
        return resolveConstantTableStrings(target, scope, depth + 1, true)
      }
      return undefined
    }
    if (TS.isIdentifier(inner)) {
      if (!arrayOnly) {
        const bound = lookupBinding(scope, inner.text)
        if (bound && bound.scope !== rootScope && bound.info.forOfIterable) {
          if (!bound.info.isConst || bound.info.mutated || isNameMutatedInSubtree(bound.scope.owner ?? file, inner.text)) {
            return undefined
          }
          return resolveConstantTableStrings(bound.info.forOfIterable, bound.scope.parent ?? bound.scope, depth + 1, true)
        }
      }
      const resolved = resolveConstBindingInit(inner.text, scope)
      if (resolved) return resolveConstantTableStrings(resolved.init, resolved.scope, depth + 1, arrayOnly)
    }
    return undefined
  }

  type CallableModule = { parsed: ParsedModule, resolve: (specifier: string) => string | undefined }
  type ResolvedCallable = { mod: CallableModule, fn: ts.FunctionLikeDeclarationBase }
  type CallArgFact = { bool?: boolean, hasCtx: boolean, hasDb: boolean }
  type ThrowKind = 'sync-throw' | 'async-throw'
  type HelperEnv = {
    parent?: HelperEnv
    bools: Map<string, boolean>
    ctxVars: Set<string>
    dbVars: Set<string>
    emptyArrayVars: Set<string>
    nullVars: Set<string>
    shadowed: Set<string>
  }

  const currentModule: CallableModule = { parsed, resolve: resolveCached }
  const moduleCapBindingsCache = new WeakMap<ParsedModule, Set<string>>()
  function capabilityBindingsFor(mod: CallableModule): Set<string> {
    const cached = moduleCapBindingsCache.get(mod.parsed)
    if (cached) return cached
    const set = new Set<string>()
    for (const [localName, imp] of mod.parsed.imports) {
      if (imp.imported === 'LEARN_MEASUREMENT_CAPABILITIES' && mod.resolve(imp.specifier) === CAPABILITY_MANIFEST_PATH) {
        set.add(localName)
      }
    }
    moduleCapBindingsCache.set(mod.parsed, set)
    return set
  }

  function extractSingleLocalFn(mod: CallableModule, localName: string): ts.FunctionLikeDeclarationBase | undefined {
    const decls = mod.parsed.localDecls.get(localName)
    if (!decls || decls.length !== 1) return undefined
    const decl = decls[0]!
    if (isNameMutatedInSubtree(mod.parsed.file, localName)) return undefined
    if (ts.isFunctionDeclaration(decl) && decl.body) return decl
    if (ts.isVariableDeclaration(decl) && decl.initializer && decl.parent
      && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0) {
      const init = unwrapExpression(decl.initializer)
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init
    }
    return undefined
  }

  function resolveExportedCallable(
    targetFile: string,
    exportName: string,
    seen = new Set<string>(),
  ): ResolvedCallable | undefined {
    if (!runtimeSource.test(targetFile)) return undefined
    const key = `${targetFile}::${exportName}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const mod = targetFile === file.fileName ? currentModule : context?.readModule(targetFile)
    if (!mod || mod.parsed.headerUnresolved.length > 0) return undefined
    const exp = mod.parsed.exports.get(exportName)
    if (!exp) return undefined
    if (exp.kind === 'reexport') {
      const nextFile = mod.resolve(exp.specifier)
      return nextFile ? resolveExportedCallable(nextFile, exp.imported, seen) : undefined
    }
    if (exp.names.length !== 1) return undefined
    const localName = exp.names[0]!
    const fn = extractSingleLocalFn(mod, localName)
    if (fn) return { mod, fn }
    const imp = mod.parsed.imports.get(localName)
    if (imp && imp.imported !== '*') {
      const nextFile = mod.resolve(imp.specifier)
      if (nextFile) return resolveExportedCallable(nextFile, imp.imported, seen)
    }
    return undefined
  }

  function resolveCallableAtNode(mod: CallableModule, callee: ts.Identifier): ResolvedCallable | undefined {
    const localFn = extractSingleLocalFn(mod, callee.text)
    if (localFn && !isNameShadowedAt(callee, callee.text, 'top-level-local')) {
      return { mod, fn: localFn }
    }
    const imp = mod.parsed.imports.get(callee.text)
    if (imp && imp.imported !== '*' && !isNameShadowedAt(callee, callee.text, 'import')) {
      const targetFile = mod.resolve(imp.specifier)
      if (targetFile) return resolveExportedCallable(targetFile, imp.imported)
    }
    return undefined
  }

  // Every binding declaration of `name` inside `root`: parameters (including nested functions),
  // var/let/const/catch declarations, and function, class, or enum declarations.
  function bindingDeclarationsOf(root: ts.Node, name: string): ts.Node[] {
    const found: ts.Node[] = []
    const binds = (bindingName: ts.BindingName) => {
      const names: string[] = []
      collectBoundNames(bindingName, names)
      return names.includes(name)
    }
    const walk = (n: ts.Node) => {
      if (isTypeSyntaxNode(n)) return
      if ((ts.isParameter(n) || ts.isVariableDeclaration(n)) && binds(n.name)) found.push(n)
      else if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n)
        || ts.isClassExpression(n) || ts.isEnumDeclaration(n)) && n.name?.text === name) {
        found.push(n)
      }
      forEachChild(n, walk)
    }
    walk(root)
    return found
  }

  function hasAsyncModifier(fn: ts.FunctionLikeDeclarationBase) {
    return Boolean(ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))
  }

  const identityWrapperCache = new WeakMap<ts.Node, boolean>()
  // A resolved wrapper whose first statement returns parameter 0 unchanged while the
  // unshadowed module capability import is off, with no parameter defaults that run first.
  function isCapabilityOffIdentityOnParam0(target: ResolvedCallable): boolean {
    const { mod, fn } = target
    const cached = identityWrapperCache.get(fn)
    if (cached !== undefined) return cached
    const result = (() => {
      if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken || hasAsyncModifier(fn)) return false
      if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
      const p0 = fn.parameters[0]
      if (!p0 || !ts.isIdentifier(p0.name)) return false
      const p0Name = p0.name.text
      if (bindingDeclarationsOf(fn, p0Name).some(decl => decl !== p0)) return false
      if (isNameMutatedInSubtree(fn, p0Name) || hasPropertyMutationInSubtree(fn, p0Name)) return false
      const first = fn.body.statements[0]
      if (!first || !ts.isIfStatement(first)) return false
      const flags = context?.capabilityFlags ? context.capabilityFlags() : LEARN_MEASUREMENT_CAPABILITIES
      if (!flags) return false
      const capBindings = capabilityBindingsFor(mod)
      for (const cap of capBindings) {
        if (bindingDeclarationsOf(fn, cap).length) return false
      }
      let capsUnshadowed = true
      const checkCaps = (n: ts.Node) => {
        if (!capsUnshadowed) return
        if (ts.isIdentifier(n) && capBindings.has(n.text) && isIdentifierReference(n) && isNameShadowedAt(n, n.text, 'import')) {
          capsUnshadowed = false
          return
        }
        forEachChild(n, checkCaps)
      }
      checkCaps(first.expression)
      if (!capsUnshadowed) return false
      if (evalCapabilityFlagExpr(first.expression, capBindings, flags) !== true) return false
      const ret = ts.isReturnStatement(first.thenStatement)
        ? first.thenStatement
        : ts.isBlock(first.thenStatement) && first.thenStatement.statements.length === 1 && ts.isReturnStatement(first.thenStatement.statements[0]!)
          ? first.thenStatement.statements[0]!
          : undefined
      if (!ret?.expression) return false
      const returned = unwrapExpression(ret.expression)
      return ts.isIdentifier(returned) && returned.text === p0Name
    })()
    identityWrapperCache.set(fn, result)
    return result
  }

  function isOnlyIdentityCtxReassignedInNode(root: ts.Node, name: string): boolean {
    let ok = true
    const walk = (n: ts.Node) => {
      if (!ok) return
      if (ts.isBinaryExpression(n) && isAssignmentOperator(n.operatorToken.kind)) {
        const lhs = unwrapExpression(n.left)
        if (ts.isIdentifier(lhs) && lhs.text === name) {
          const rhs = unwrapExpression(n.right)
          const firstArg = ts.isCallExpression(rhs) && rhs.arguments[0] ? unwrapExpression(rhs.arguments[0]) : undefined
          const resolved = n.operatorToken.kind === SK.EqualsToken && ts.isCallExpression(rhs) && ts.isIdentifier(rhs.expression)
            && firstArg && ts.isIdentifier(firstArg) && firstArg.text === name
            ? resolveCallableAtNode(currentModule, rhs.expression)
            : undefined
          if (!resolved || !isCapabilityOffIdentityOnParam0(resolved)) {
            ok = false
            return
          }
        } else {
          const assigned = new Set<string>()
          collectAssignedIdentifiers(lhs, assigned)
          if (assigned.has(name)) {
            ok = false
            return
          }
        }
      } else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n))
        && (n.operator === SK.PlusPlusToken || n.operator === SK.MinusMinusToken)) {
        const op = unwrapExpression(n.operand)
        if (ts.isIdentifier(op) && op.text === name) {
          ok = false
          return
        }
      } else if ((ts.isForInStatement(n) || ts.isForOfStatement(n)) && ts.isExpression(n.initializer)) {
        const assigned = new Set<string>()
        collectAssignedIdentifiers(n.initializer, assigned)
        if (assigned.has(name)) {
          ok = false
          return
        }
      }
      forEachChild(n, walk)
    }
    walk(root)
    return ok
  }

  // `name` is only ever reassigned as `name = verifiedIdentityWrapper(name, ...)`, and no other
  // declaration (nested var, hoisted function, inner parameter, ...) of `name` exists in `owner`.
  function isOnlyIdentityCtxReassigned(owner: ts.FunctionLikeDeclarationBase, name: string): boolean {
    const p0 = owner.parameters[0]
    if (!p0 || bindingDeclarationsOf(owner, name).some(decl => decl !== p0)) return false
    return isOnlyIdentityCtxReassignedInNode(owner, name)
  }

  function chainRootIdentifier(expr: ts.Expression): ts.Identifier | undefined {
    let cur = unwrapExpression(expr)
    while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) cur = unwrapExpression(cur.expression)
    return ts.isIdentifier(cur) ? cur : undefined
  }

  function isTransparentExpressionWrapper(n: ts.Node) {
    return ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)
      || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n)
  }

  function hasIdentifierReference(root: ts.Node, name: string): boolean {
    let found = false
    const walk = (n: ts.Node) => {
      if (found || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && n.text === name && isIdentifierReference(n)) {
        found = true
        return
      }
      forEachChild(n, walk)
    }
    walk(root)
    return found
  }

  function isUnshadowedCapOffIf(first: ts.Statement | undefined, fn: ts.FunctionLikeDeclarationBase, mod: CallableModule): ts.IfStatement | undefined {
    if (!first || !ts.isIfStatement(first)) return undefined
    const flags = context?.capabilityFlags ? context.capabilityFlags() : LEARN_MEASUREMENT_CAPABILITIES
    if (!flags) return undefined
    const capBindings = capabilityBindingsFor(mod)
    if (!capBindings.size) return undefined
    for (const cap of capBindings) {
      if (bindingDeclarationsOf(fn, cap).length) return undefined
    }
    let capsUnshadowed = true
    const checkCaps = (n: ts.Node) => {
      if (!capsUnshadowed) return
      if (ts.isIdentifier(n) && capBindings.has(n.text) && isIdentifierReference(n) && isNameShadowedAt(n, n.text, 'import')) {
        capsUnshadowed = false
        return
      }
      forEachChild(n, checkCaps)
    }
    checkCaps(first.expression)
    if (!capsUnshadowed) return undefined
    if (evalCapabilityFlagExpr(first.expression, capBindings, flags) !== true) return undefined
    return first
  }

  function singleReturnFromStatement(stmt: ts.Statement): ts.ReturnStatement | undefined {
    if (ts.isReturnStatement(stmt)) return stmt
    if (ts.isBlock(stmt) && stmt.statements.length === 1 && ts.isReturnStatement(stmt.statements[0]!)) {
      return stmt.statements[0]!
    }
    return undefined
  }

  function isSafeSimpleEarlyReturnExpr(
    retExpr: ts.Expression,
    fn: ts.FunctionLikeDeclarationBase,
    disallowedParam?: string,
  ): boolean {
    if (retExpr.kind === SK.NullKeyword || retExpr.kind === SK.TrueKeyword || retExpr.kind === SK.FalseKeyword
      || ts.isNumericLiteral(retExpr) || ts.isStringLiteralLike(retExpr)) {
      return true
    }
    if (!ts.isIdentifier(retExpr)) return false
    if (disallowedParam !== undefined && retExpr.text === disallowedParam) return false
    if (retExpr.text === 'undefined') {
      return !isNameShadowedAt(retExpr, 'undefined', 'global') && bindingDeclarationsOf(fn, 'undefined').length === 0
    }
    const matchingParam = fn.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === retExpr.text)
    if (!matchingParam) return false
    return bindingDeclarationsOf(fn, retExpr.text).every(decl => decl === matchingParam)
  }

  type KnownFalsyValue = 'undefined' | 'false'

  function isSafePurePrimitiveInit(expr: ts.Expression, fn: ts.FunctionLikeDeclarationBase): boolean {
    if (expr.kind === SK.NullKeyword || expr.kind === SK.TrueKeyword || expr.kind === SK.FalseKeyword
      || ts.isNumericLiteral(expr) || ts.isStringLiteralLike(expr)) {
      return true
    }
    return ts.isIdentifier(expr) && expr.text === 'undefined'
      && !isNameShadowedAt(expr, 'undefined', 'global') && bindingDeclarationsOf(fn, 'undefined').length === 0
  }

  function evalKnownFalsyExpr(expr: ts.Expression, knownFalsy: ReadonlyMap<string, KnownFalsyValue>): KnownFalsyValue | undefined {
    const inner = unwrapExpression(expr)
    if (ts.isIdentifier(inner)) return knownFalsy.get(inner.text)
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === SK.AmpersandAmpersandToken) {
      return evalKnownFalsyExpr(inner.left, knownFalsy)
    }
    if (ts.isPropertyAccessExpression(inner) && inner.questionDotToken) {
      return evalKnownFalsyExpr(inner.expression, knownFalsy) === 'undefined' ? 'undefined' : undefined
    }
    return undefined
  }

  function evalCapOffCondWithFalsy(
    expr: ts.Expression,
    capBindings: ReadonlySet<string>,
    flags: Readonly<Record<string, boolean>>,
    knownFalsy: ReadonlyMap<string, KnownFalsyValue>,
  ): boolean {
    const inner = unwrapExpression(expr)
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === SK.AmpersandAmpersandToken) {
      return evalCapOffCondWithFalsy(inner.left, capBindings, flags, knownFalsy)
        && evalCapOffCondWithFalsy(inner.right, capBindings, flags, knownFalsy)
    }
    if (ts.isPrefixUnaryExpression(inner) && inner.operator === SK.ExclamationToken) {
      if (evalKnownFalsyExpr(inner.operand, knownFalsy) !== undefined) return true
    }
    return evalCapabilityFlagExpr(inner, capBindings, flags) === true
  }

  // A function that unconditionally returns early under capability-off (and statically falsy
  // caller arguments) without touching `paramName` (e.g. `readLearnActiveWorkPlan`).
  function isCapabilityOffEarlyReturnSkippingParam(
    target: ResolvedCallable,
    paramName: string,
    knownFalsyParams: ReadonlyMap<string, KnownFalsyValue> = new Map(),
  ): boolean {
    const { mod, fn } = target
    if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken) return false
    if (!ts.isArrowFunction(fn) && hasIdentifierReference(fn, 'arguments')) return false
    if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.dotDotDotToken
      || (p.initializer && !isSafePurePrimitiveInit(unwrapExpression(p.initializer), fn)))) {
      return false
    }
    const flags = context?.capabilityFlags ? context.capabilityFlags() : LEARN_MEASUREMENT_CAPABILITIES
    if (!flags) return false
    const capBindings = capabilityBindingsFor(mod)
    if (!capBindings.size) return false
    for (const cap of capBindings) {
      if (bindingDeclarationsOf(fn, cap).length) return false
    }
    const knownFalsy = new Map<string, KnownFalsyValue>()
    for (const [k, v] of knownFalsyParams) {
      const p = fn.parameters.find(param => ts.isIdentifier(param.name) && param.name.text === k)
      if (p && bindingDeclarationsOf(fn, k).every(d => d === p) && !isNameMutatedInSubtree(fn, k)) {
        knownFalsy.set(k, v)
      }
    }
    let idx = 0
    while (idx < fn.body.statements.length) {
      const stmt = fn.body.statements[idx]!
      if (!ts.isVariableStatement(stmt) || (stmt.declarationList.flags & NF.Const) === 0
        || stmt.declarationList.declarations.length !== 1) {
        break
      }
      const decl = stmt.declarationList.declarations[0]!
      if (!ts.isIdentifier(decl.name) || !decl.initializer) break
      if (hasIdentifierReference(decl.initializer, paramName)) return false
      const localName = decl.name.text
      if (bindingDeclarationsOf(fn, localName).length !== 1 || isNameMutatedInSubtree(fn, localName)) break
      const val = evalKnownFalsyExpr(decl.initializer, knownFalsy)
      if (!val) break
      knownFalsy.set(localName, val)
      idx++
    }
    const guardStmt = fn.body.statements[idx]
    if (!guardStmt || !ts.isIfStatement(guardStmt)) return false
    if (hasIdentifierReference(guardStmt.expression, paramName)) return false
    let capsUnshadowed = true
    const checkCaps = (n: ts.Node) => {
      if (!capsUnshadowed) return
      if (ts.isIdentifier(n) && capBindings.has(n.text) && isIdentifierReference(n) && isNameShadowedAt(n, n.text, 'import')) {
        capsUnshadowed = false
        return
      }
      forEachChild(n, checkCaps)
    }
    checkCaps(guardStmt.expression)
    if (!capsUnshadowed) return false
    if (!evalCapOffCondWithFalsy(guardStmt.expression, capBindings, flags, knownFalsy)) return false
    const ret = singleReturnFromStatement(guardStmt.thenStatement)
    if (!ret) return false
    if (!ret.expression) return true
    const retExpr = unwrapExpression(ret.expression)
    if (hasIdentifierReference(retExpr, paramName)) return false
    return isSafeSimpleEarlyReturnExpr(retExpr, fn, paramName)
  }

  function isTopLevelConstSymbol(mod: CallableModule, name: string): ts.VariableDeclaration | undefined {
    const decls = mod.parsed.localDecls.get(name)
    if (!decls || decls.length !== 1) return undefined
    const decl = decls[0]!
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return undefined
    if (!decl.parent || !ts.isVariableDeclarationList(decl.parent) || (decl.parent.flags & NF.Const) === 0) return undefined
    if (isNameMutatedInSubtree(mod.parsed.file, name)) return undefined
    const init = unwrapExpression(decl.initializer)
    if (!ts.isCallExpression(init) || !ts.isIdentifier(init.expression) || init.expression.text !== 'Symbol') return undefined
    if (isNameShadowedAt(init.expression, 'Symbol', 'global')) return undefined
    return decl
  }

  // Unshadowed `Reflect.get(target, privateConstSymbol)` is a read-only symbol slot probe.
  function isSafeReflectSymbolGet(call: ts.CallExpression, mod: CallableModule): ts.Identifier | undefined {
    if (call.arguments.length !== 2) return undefined
    const callee = unwrapExpression(call.expression)
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || callee.name.text !== 'get') return undefined
    const recv = unwrapExpression(callee.expression)
    if (!ts.isIdentifier(recv) || recv.text !== 'Reflect' || isNameShadowedAt(recv, 'Reflect', 'global')) return undefined
    const keyArg = unwrapExpression(call.arguments[1]!)
    if (!ts.isIdentifier(keyArg) || isNameShadowedAt(keyArg, keyArg.text, 'top-level-local')) return undefined
    return isTopLevelConstSymbol(mod, keyArg.text) ? keyArg : undefined
  }

  const privateSymbolPredCache = new WeakMap<ts.Node, boolean>()
  // A predicate like `hasMeasurementReadContext(ctx, userId)` that reads a module-private Symbol
  // via `Reflect.get(ctx, sym)` which is never attached while capabilities are off, so the predicate
  // can never return truthy in capability-off mode.
  function isPrivateCapabilityOffSymbolPredicate(target: ResolvedCallable): boolean {
    const { mod, fn } = target
    const cached = privateSymbolPredCache.get(fn)
    if (cached !== undefined) return cached
    const result = (() => {
      if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken || hasAsyncModifier(fn)) return false
      if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
      const p0 = fn.parameters[0]
      if (!p0 || !ts.isIdentifier(p0.name)) return false
      if (fn.body.statements.length !== 2) return false
      const [s0, s1] = fn.body.statements
      if (!s0 || !s1 || !ts.isVariableStatement(s0) || (s0.declarationList.flags & NF.Const) === 0
        || s0.declarationList.declarations.length !== 1 || !ts.isReturnStatement(s1) || !s1.expression) {
        return false
      }
      const decl = s0.declarationList.declarations[0]!
      if (!ts.isIdentifier(decl.name) || !decl.initializer) return false
      const scopeVar = decl.name.text
      const initCall = unwrapExpression(decl.initializer)
      if (!ts.isCallExpression(initCall)) return false
      const symId = isSafeReflectSymbolGet(initCall, mod)
      if (!symId) return false
      const targetArg = unwrapExpression(initCall.arguments[0]!)
      if (!ts.isIdentifier(targetArg) || targetArg.text !== p0.name.text) return false
      const symName = symId.text
      // Symbol must be module-private (not exported) and unreachable in every other top-level declaration while off.
      for (const exp of mod.parsed.exports.values()) {
        if (exp.kind === 'local' && exp.names.includes(symName)) return false
      }
      const symDecl = isTopLevelConstSymbol(mod, symName)
      if (!symDecl || !symDecl.parent || !ts.isVariableDeclarationList(symDecl.parent)
        || symDecl.parent.declarations.length !== 1) return false
      for (const stmt of mod.parsed.file.statements) {
        if (stmt === symDecl.parent.parent) continue
        if (stmt.pos <= fn.pos && fn.end <= stmt.end) {
          if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length !== 1) return false
          continue
        }
        if (!hasIdentifierReference(stmt, symName)) continue
        let otherFn: ts.FunctionLikeDeclarationBase | undefined
        if (ts.isFunctionDeclaration(stmt) && stmt.body) otherFn = stmt
        else if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1) {
          const d = stmt.declarationList.declarations[0]!
          if (d.initializer) {
            const init = unwrapExpression(d.initializer)
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) otherFn = init
          }
        }
        if (!otherFn || !otherFn.body || !ts.isBlock(otherFn.body) || otherFn.asteriskToken) return false
        if (otherFn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
        const capIf = isUnshadowedCapOffIf(otherFn.body.statements[0], otherFn, mod)
        if (!capIf || hasIdentifierReference(capIf.expression, symName)) return false
        const earlyRet = singleReturnFromStatement(capIf.thenStatement)
        if (!earlyRet) return false
        if (earlyRet.expression) {
          const retExpr = unwrapExpression(earlyRet.expression)
          if (hasIdentifierReference(retExpr, symName)) return false
          if (!isSafeSimpleEarlyReturnExpr(retExpr, otherFn)) return false
        }
      }
      // Return expression must require `scopeVar` to be defined (non-optional access on `scopeVar`,
      // e.g. `scope?.userId === userId && scope.db === ctx.db`, or `Boolean(scope)` / `scope !== undefined`).
      const exprFalsifiesWhenScopeUndefined = (expr: ts.Expression): boolean => {
        const cur = unwrapExpression(expr)
        if (ts.isBinaryExpression(cur) && cur.operatorToken.kind === SK.AmpersandAmpersandToken) {
          return exprFalsifiesWhenScopeUndefined(cur.left) || exprFalsifiesWhenScopeUndefined(cur.right)
        }
        if (ts.isPropertyAccessExpression(cur) && !cur.questionDotToken) {
          const base = unwrapExpression(cur.expression)
          if (ts.isIdentifier(base) && base.text === scopeVar) return true
        }
        if (ts.isBinaryExpression(cur)
          && (cur.operatorToken.kind === SK.EqualsEqualsEqualsToken || cur.operatorToken.kind === SK.ExclamationEqualsEqualsToken)) {
          return exprFalsifiesWhenScopeUndefined(cur.left) || exprFalsifiesWhenScopeUndefined(cur.right)
        }
        return false
      }
      return exprFalsifiesWhenScopeUndefined(s1.expression)
    })()
    privateSymbolPredCache.set(fn, result)
    return result
  }

  function isDeadPrivateSymbolExpr(expr: ts.Expression, mod: CallableModule, trackedNames: ReadonlySet<string>): boolean {
    const cond = unwrapExpression(expr)
    if (ts.isBinaryExpression(cond) && cond.operatorToken.kind === SK.AmpersandAmpersandToken) {
      return isDeadPrivateSymbolExpr(cond.left, mod, trackedNames) || isDeadPrivateSymbolExpr(cond.right, mod, trackedNames)
    }
    if (!ts.isCallExpression(cond) || !ts.isIdentifier(cond.expression) || cond.arguments.length < 1) return false
    const arg0 = cond.arguments[0]!
    if (ts.isSpreadElement(arg0)) return false
    const arg0Expr = unwrapExpression(arg0)
    if (!ts.isIdentifier(arg0Expr) || !trackedNames.has(arg0Expr.text)) return false
    const resolved = resolveCallableAtNode(mod, cond.expression)
    return Boolean(resolved && isPrivateCapabilityOffSymbolPredicate(resolved))
  }

  function isDeadPrivateSymbolIf(node: ts.IfStatement, mod: CallableModule, trackedNames: ReadonlySet<string>): boolean {
    return isDeadPrivateSymbolExpr(node.expression, mod, trackedNames)
  }

  const privateWeakMapCache = new WeakMap<ts.SourceFile, Map<string, boolean>>()
  const safeWeakMapKeyMethods = new Set(['get', 'set', 'has', 'delete'])

  // A module-private top-level `const x = new WeakMap()` whose every unshadowed reference in the
  // module is a direct `.get/.set/.has/.delete(...)` call; passing a value as key (arg 0) only
  // hashes object identity and cannot mutate or leak the value.
  function isTopLevelConstPrivateWeakMap(mod: CallableModule, name: string): boolean {
    let perFile = privateWeakMapCache.get(mod.parsed.file)
    if (!perFile) {
      perFile = new Map()
      privateWeakMapCache.set(mod.parsed.file, perFile)
    }
    const cached = perFile.get(name)
    if (cached !== undefined) return cached
    const result = (() => {
      for (const exp of mod.parsed.exports.values()) {
        if (exp.kind === 'local' && exp.names.includes(name)) return false
      }
      const decls = mod.parsed.localDecls.get(name)
      if (!decls || decls.length !== 1) return false
      const decl = decls[0]!
      if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return false
      if (!decl.parent || !ts.isVariableDeclarationList(decl.parent) || (decl.parent.flags & NF.Const) === 0) return false
      const init = unwrapExpression(decl.initializer)
      if (!ts.isNewExpression(init) || !ts.isIdentifier(init.expression) || init.expression.text !== 'WeakMap') return false
      if (init.arguments && init.arguments.length > 0) return false
      if (isNameShadowedAt(init.expression, 'WeakMap', 'global')) return false
      let safe = true
      const walk = (n: ts.Node) => {
        if (!safe || isTypeSyntaxNode(n)) return
        if (ts.isIdentifier(n) && n.text === name && n !== decl.name && isIdentifierReference(n)) {
          if (isNameShadowedAt(n, name, 'top-level-local')) return
          let outer: ts.Node = n
          while (outer.parent && isTransparentExpressionWrapper(outer.parent)) outer = outer.parent
          const pa = outer.parent
          if (!pa || !ts.isPropertyAccessExpression(pa) || pa.expression !== outer
            || pa.questionDotToken || !safeWeakMapKeyMethods.has(pa.name.text)) {
            safe = false
            return
          }
          let callOuter: ts.Node = pa
          while (callOuter.parent && isTransparentExpressionWrapper(callOuter.parent)) callOuter = callOuter.parent
          const call = callOuter.parent
          if (!call || !ts.isCallExpression(call) || call.expression !== callOuter || call.questionDotToken) {
            safe = false
            return
          }
          if (pa.name.text === 'set') {
            let callResult: ts.Node = call
            while (callResult.parent && isTransparentExpressionWrapper(callResult.parent)) callResult = callResult.parent
            const resultParent = callResult.parent
            if (!resultParent || !((ts.isExpressionStatement(resultParent) || ts.isVoidExpression(resultParent))
              && resultParent.expression === callResult)) {
              safe = false
              return
            }
          }
        }
        forEachChild(n, walk)
      }
      walk(mod.parsed.file)
      return safe
    })()
    perFile.set(name, result)
    return result
  }

  function isSafePrivateWeakMapKeyCall(call: ts.CallExpression, mod: CallableModule): boolean {
    if (call.questionDotToken) return false
    const callee = unwrapExpression(call.expression)
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken || !safeWeakMapKeyMethods.has(callee.name.text)) return false
    const recv = unwrapExpression(callee.expression)
    if (!ts.isIdentifier(recv) || isNameShadowedAt(recv, recv.text, 'top-level-local')) return false
    return isTopLevelConstPrivateWeakMap(mod, recv.text)
  }

  function branchTerminatesDirectly(stmt: ts.Statement): boolean {
    if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) return true
    if (ts.isBlock(stmt) && stmt.statements.length > 0) {
      const last = stmt.statements[stmt.statements.length - 1]!
      return ts.isReturnStatement(last) || ts.isThrowStatement(last)
    }
    return false
  }

  function capOffLiveNodesForCallee(fn: ts.FunctionLikeDeclarationBase, mod: CallableModule): ts.Node[] {
    if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken) return [fn]
    if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return [fn]
    const capIf = isUnshadowedCapOffIf(fn.body.statements[0], fn, mod)
    if (!capIf || !branchTerminatesDirectly(capIf.thenStatement)) return [fn]
    const nodes: ts.Node[] = [...fn.parameters, capIf.expression, capIf.thenStatement]
    for (let i = 1; i < fn.body.statements.length; i++) {
      const later = fn.body.statements[i]!
      if (ts.isFunctionDeclaration(later)) nodes.push(later)
    }
    return nodes
  }

  function isSafeIdentityWrapperCallSite(call: ts.CallExpression, trackedName: string, allowIdentityReassign: boolean): boolean {
    let outer: ts.Node = call
    while (outer.parent && isTransparentExpressionWrapper(outer.parent)) outer = outer.parent
    const parent = outer.parent
    if (!parent) return false
    if ((ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) && parent.expression === outer) return true
    if (allowIdentityReassign && ts.isBinaryExpression(parent) && parent.operatorToken.kind === SK.EqualsToken && parent.right === outer) {
      const lhs = unwrapExpression(parent.left)
      if (!ts.isIdentifier(lhs) || lhs.text !== trackedName) return false
      let assignOuter: ts.Node = parent
      while (assignOuter.parent && isTransparentExpressionWrapper(assignOuter.parent)) assignOuter = assignOuter.parent
      const assignParent = assignOuter.parent
      return Boolean(assignParent && (ts.isExpressionStatement(assignParent) || ts.isVoidExpression(assignParent)) && assignParent.expression === assignOuter)
    }
    return false
  }

  function ctxUsesAreGuardSafeInNode(
    root: ts.Node,
    name: string,
    allowIdentityReassign: boolean,
    mod: CallableModule = currentModule,
  ): boolean {
    const trackedNames = new Set([name])
    let ok = true
    const walk = (n: ts.Node) => {
      if (!ok || isTypeSyntaxNode(n)) return
      if (ts.isIfStatement(n) && isDeadPrivateSymbolIf(n, mod, trackedNames)) {
        walk(n.expression)
        if (n.elseStatement) walk(n.elseStatement)
        return
      }
      if (ts.isIdentifier(n) && n.text === name && isIdentifierReference(n)) {
        let outer: ts.Node = n
        while (outer.parent) {
          const p = outer.parent
          if (isTransparentExpressionWrapper(p)) {
            outer = p
            continue
          }
          if (ts.isPropertyAccessExpression(p) && p.expression === outer) {
            outer = p
            continue
          }
          break
        }
        const p = outer.parent
        const isMethodCall = Boolean(p && ts.isCallExpression(p) && p.expression === outer && outer !== n)
        const isArgument = Boolean(p && ts.isCallExpression(p) && p.arguments.some(arg => arg === outer))
        const isEqualityCompare = Boolean(outer !== n && p && ts.isBinaryExpression(p)
          && (p.operatorToken.kind === SK.EqualsEqualsEqualsToken || p.operatorToken.kind === SK.ExclamationEqualsEqualsToken))
        const isIdentityTarget = allowIdentityReassign && outer === n && Boolean(p && ts.isBinaryExpression(p)
          && p.operatorToken.kind === SK.EqualsToken && p.left === n)
        if (!isMethodCall && !isArgument && !isEqualityCompare && !isIdentityTarget) ok = false
        return
      }
      forEachChild(n, walk)
    }
    walk(root)
    return ok
  }

  // Within a guard-chain function, `name` may only be the base of a property chain that is
  // immediately called (`ctx.db.get(...)`), a direct call argument, a non-escaping equality operand
  // (`scope.db === ctx.db`), or (when allowed) the target of a verified identity reassignment.
  // Aliases, boxes, arrays, spreads, proxies, returns, and conditionals fail.
  function ctxUsesAreGuardSafe(
    fn: ts.FunctionLikeDeclarationBase,
    name: string,
    allowIdentityReassign: boolean,
    mod: CallableModule = currentModule,
  ): boolean {
    return ctxUsesAreGuardSafeInNode(fn, name, allowIdentityReassign, mod)
  }

  function inferCalleeKnownFalsyParams(
    call: ts.CallExpression,
    calleeFn: ts.FunctionLikeDeclarationBase,
    callerKnownFalsy: ReadonlyMap<string, KnownFalsyValue>,
  ): Map<string, KnownFalsyValue> {
    const out = new Map<string, KnownFalsyValue>()
    if (call.arguments.some(ts.isSpreadElement) || calleeFn.parameters.some(p => p.dotDotDotToken)) return out
    const defaultFalsyOf = (p: ts.ParameterDeclaration): KnownFalsyValue | undefined => {
      if (!p.initializer) return 'undefined'
      const init = unwrapExpression(p.initializer)
      if (init.kind === SK.FalseKeyword) return 'false'
      if (ts.isIdentifier(init) && init.text === 'undefined'
        && !isNameShadowedAt(init, 'undefined', 'global') && bindingDeclarationsOf(calleeFn, 'undefined').length === 0) {
        return 'undefined'
      }
      return undefined
    }
    for (let j = 0; j < calleeFn.parameters.length; j++) {
      const p = calleeFn.parameters[j]!
      if (!ts.isIdentifier(p.name)) continue
      if (j >= call.arguments.length) {
        const val = defaultFalsyOf(p)
        if (val) out.set(p.name.text, val)
        continue
      }
      const arg = unwrapExpression(call.arguments[j]!)
      if (arg.kind === SK.FalseKeyword) {
        out.set(p.name.text, 'false')
      } else if (ts.isIdentifier(arg)) {
        const inherited = callerKnownFalsy.get(arg.text)
        if (inherited === 'false') {
          out.set(p.name.text, 'false')
        } else if (inherited === 'undefined') {
          const val = defaultFalsyOf(p)
          if (val) out.set(p.name.text, val)
        }
      }
    }
    return out
  }

  const forwardedMutationCache = new Map<string, boolean>()
  // Parameter `index` of a resolved callee (transitively through every call it forwards
  // the value to) is never mutated, aliased into a container/return, or passed to an
  // unresolved or non-identifier callee.
  function forwardedParamMayBeMutated(
    target: ResolvedCallable,
    index: number,
    depth: number,
    visiting: Set<string>,
    knownFalsyParams: ReadonlyMap<string, KnownFalsyValue> = new Map(),
  ): { risky: boolean, cut: boolean } {
    const { mod, fn } = target
    const falsySig = knownFalsyParams.size
      ? [...knownFalsyParams.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join(',')
      : ''
    const key = `${mod.parsed.file.fileName}:${fn.pos}:${index}:${falsySig}`
    const cached = forwardedMutationCache.get(key)
    if (cached !== undefined) return { risky: cached, cut: false }
    if (visiting.has(key)) return { risky: false, cut: true }
    if (depth > 16) return { risky: true, cut: false }
    if (!ts.isArrowFunction(fn) && hasIdentifierReference(fn, 'arguments')) return { risky: true, cut: false }
    if (fn.parameters.some(p => p.dotDotDotToken)) return { risky: true, cut: false }
    const param = fn.parameters[index]
    if (!param) return { risky: false, cut: false }
    if (param.initializer || !ts.isIdentifier(param.name)) return { risky: true, cut: false }
    const pName = param.name.text
    if (isCapabilityOffEarlyReturnSkippingParam(target, pName, knownFalsyParams)) return { risky: false, cut: false }
    if (bindingDeclarationsOf(fn, pName).some(decl => decl !== param)) return { risky: true, cut: false }
    const verifiedFalsy = new Map<string, KnownFalsyValue>()
    for (const [k, v] of knownFalsyParams) {
      const kp = fn.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === k)
      if (kp && bindingDeclarationsOf(fn, k).every(d => d === kp) && !isNameMutatedInSubtree(fn, k)) {
        verifiedFalsy.set(k, v)
      }
    }
    const liveNodes = capOffLiveNodesForCallee(fn, mod)
    for (const node of liveNodes) {
      if (isNameMutatedInSubtree(node, pName)) return { risky: true, cut: false }
      if (!ctxUsesAreGuardSafeInNode(node, pName, false, mod)) return { risky: true, cut: false }
    }
    visiting.add(key)
    try {
      let cut = false
      for (const node of liveNodes) {
        const outcome = forwardedNamesMayBeMutated(node, mod, new Set([pName]), depth, visiting, false, verifiedFalsy)
        if (outcome.cut) cut = true
        if (outcome.risky) {
          if (!cut) forwardedMutationCache.set(key, true)
          return { risky: true, cut }
        }
      }
      if (!cut) forwardedMutationCache.set(key, false)
      return { risky: false, cut }
    } finally {
      visiting.delete(key)
    }
  }

  function forwardedNamesMayBeMutated(
    root: ts.Node,
    mod: CallableModule,
    names: Set<string>,
    depth: number,
    visiting: Set<string>,
    allowIdentityReassign = false,
    callerKnownFalsy: ReadonlyMap<string, KnownFalsyValue> = new Map(),
  ): { risky: boolean, cut: boolean } {
    for (const n of names) {
      if (hasPropertyMutationInSubtree(root, n)) return { risky: true, cut: false }
    }
    let risky = false
    let cut = false
    const walk = (n: ts.Node) => {
      if (risky || isTypeSyntaxNode(n)) return
      if (ts.isIfStatement(n) && isDeadPrivateSymbolIf(n, mod, names)) {
        walk(n.expression)
        if (n.elseStatement) walk(n.elseStatement)
        return
      }
      if (ts.isCallExpression(n)) {
        const callee = unwrapExpression(n.expression)
        for (let argIndex = 0; argIndex < n.arguments.length; argIndex++) {
          const arg = n.arguments[argIndex]!
          if (ts.isSpreadElement(arg)) {
            for (let j = argIndex; j < n.arguments.length; j++) {
              const later = n.arguments[j]!
              const laterExpr = ts.isSpreadElement(later) ? later.expression : later
              const laterRoot = chainRootIdentifier(laterExpr)
              if (laterRoot && names.has(laterRoot.text)) {
                risky = true
                return
              }
            }
            break
          }
          const rootId = chainRootIdentifier(arg)
          if (!rootId || !names.has(rootId.text)) continue
          if (argIndex === 0 && (isSafeReflectSymbolGet(n, mod) || isSafePrivateWeakMapKeyCall(n, mod))) continue
          if (!ts.isIdentifier(callee)) {
            risky = true
            return
          }
          const resolved = resolveCallableAtNode(mod, callee)
          if (!resolved) {
            risky = true
            return
          }
          if (argIndex === 0
            && unwrapExpression(arg) === rootId
            && isCapabilityOffIdentityOnParam0(resolved)
            && isSafeIdentityWrapperCallSite(n, rootId.text, allowIdentityReassign)) {
            continue
          }
          const calleeFalsy = inferCalleeKnownFalsyParams(n, resolved.fn, callerKnownFalsy)
          const sub = forwardedParamMayBeMutated(resolved, argIndex, depth + 1, visiting, calleeFalsy)
          if (sub.cut) cut = true
          if (sub.risky) {
            risky = true
            return
          }
        }
      }
      forEachChild(n, walk)
    }
    walk(root)
    return { risky, cut }
  }

  // Guard-chain function parameter that carries a genuine ctx/db: unaliased, never reassigned,
  // never property-mutated, and never forwarded to a callee that mutates or aliases it.
  function guardChainParamSafe(target: ResolvedCallable, param: ts.ParameterDeclaration, name: string): boolean {
    const { mod, fn } = target
    if (!ts.isArrowFunction(fn) && hasIdentifierReference(fn, 'arguments')) return false
    if (fn.parameters.some(p => p.dotDotDotToken)) return false
    if (param.initializer || param.dotDotDotToken) return false
    if (bindingDeclarationsOf(fn, name).some(decl => decl !== param)) return false
    if (isNameMutatedInSubtree(fn, name) || hasPropertyMutationInSubtree(fn, name)) return false
    if (!ctxUsesAreGuardSafe(fn, name, false, mod)) return false
    return !forwardedNamesMayBeMutated(fn, mod, new Set([name]), 0, new Set(), false).risky
  }

  function isVerifiedConvexHandler(fn: ts.FunctionLikeDeclarationBase): boolean {
    const holder = ts.isMethodDeclaration(fn) ? fn : fn.parent
    if (!holder || !(ts.isPropertyAssignment(holder) || ts.isMethodDeclaration(holder))) return false
    if (ts.isPropertyAssignment(holder) && (unwrapExpression(holder.initializer) as ts.Node) !== fn) return false
    if (!ts.isIdentifier(holder.name) || holder.name.text !== 'handler') return false
    const object = holder.parent
    if (!object || !ts.isObjectLiteralExpression(object)) return false
    const call = object.parent
    return Boolean(call && ts.isCallExpression(call) && call.arguments[0] === object && isDirectBuilderCall(call))
  }

  // Resolve `id` syntactically to parameter 0 of a verified Convex handler (never from type
  // annotations, inferred receiver roles, or factory names).
  function resolveVerifiedHandlerParam0(id: ts.Identifier): ts.FunctionLikeDeclarationBase | undefined {
    const name = id.text
    let current: ts.Node | undefined = id.parent
    while (current) {
      if (ts.isSourceFile(current)) return undefined
      if (ts.isFunctionLike(current) && !isTypeSyntaxNode(current)) {
        const fn = current as ts.FunctionLikeDeclarationBase
        const bindingIndex = fn.parameters.findIndex((p) => {
          const names: string[] = []
          collectBoundNames(p.name, names)
          return names.includes(name)
        })
        if (bindingIndex >= 0) {
          const p0 = fn.parameters[0]!
          if (bindingIndex !== 0 || p0.dotDotDotToken || p0.initializer || !ts.isIdentifier(p0.name)) return undefined
          if (!isVerifiedConvexHandler(fn)) return undefined
          if (!ts.isArrowFunction(fn) && hasIdentifierReference(fn, 'arguments')) return undefined
          if (bindingDeclarationsOf(fn, name).some(decl => decl !== p0)) return undefined
          return fn
        }
        if ((ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) && fn.name?.text === name) return undefined
        if (fn.body && bodyHasHoistedVar(fn.body, name)) return undefined
      } else if (ts.isBlock(current)) {
        if (statementListDeclaresName(current, current.statements, name, false)) return undefined
      } else if (ts.isCaseBlock(current)) {
        if (current.clauses.some(c => statementListDeclaresName(c, c.statements, name, false))) return undefined
      } else if (ts.isCatchClause(current) && current.variableDeclaration) {
        const names: string[] = []
        collectBoundNames(current.variableDeclaration.name, names)
        if (names.includes(name)) return undefined
      } else if ((ts.isForStatement(current) || ts.isForInStatement(current) || ts.isForOfStatement(current))
        && current.initializer && ts.isVariableDeclarationList(current.initializer)
        && varDeclListBindsName(current.initializer, name)) {
        return undefined
      } else if (ts.isClassExpression(current) && current.name?.text === name) {
        return undefined
      }
      current = current.parent
    }
    return undefined
  }

  function handlerCtxPrefixNodes(fn: ts.FunctionLikeDeclarationBase, id: ts.Identifier): ts.Node[] {
    if (!fn.body || !ts.isBlock(fn.body)) return [fn]
    // Restrict to the prefix up to the top-level statement containing `id` only when `id` is not inside
    // a loop or nested function (where later statements could execute before a subsequent invocation).
    let cur: ts.Node | undefined = id.parent
    while (cur && cur !== fn.body) {
      if (ts.isForStatement(cur) || ts.isForInStatement(cur) || ts.isForOfStatement(cur)
        || ts.isWhileStatement(cur) || ts.isDoStatement(cur) || ts.isFunctionLike(cur)) {
        return [fn]
      }
      cur = cur.parent
    }
    const stmtIdx = fn.body.statements.findIndex(s => s.pos <= id.pos && id.end <= s.end)
    if (stmtIdx < 0) return [fn]
    const nodes: ts.Node[] = [...fn.parameters, ...fn.body.statements.slice(0, stmtIdx + 1)]
    for (let i = stmtIdx + 1; i < fn.body.statements.length; i++) {
      const later = fn.body.statements[i]!
      if (ts.isFunctionDeclaration(later)) nodes.push(later)
    }
    return nodes
  }

  function isGenuineHandlerCtx(id: ts.Identifier): boolean {
    const fn = resolveVerifiedHandlerParam0(id)
    if (!fn) return false
    const p0 = fn.parameters[0]
    if (!p0 || bindingDeclarationsOf(fn, id.text).some(decl => decl !== p0)) return false
    const prefix = handlerCtxPrefixNodes(fn, id)
    if (prefix.length === 1 && prefix[0] === fn) {
      return isOnlyIdentityCtxReassigned(fn, id.text)
        && !hasPropertyMutationInSubtree(fn, id.text)
        && ctxUsesAreGuardSafe(fn, id.text, true, currentModule)
        && !forwardedNamesMayBeMutated(fn, currentModule, new Set([id.text]), 0, new Set(), true).risky
    }
    for (const node of prefix) {
      if (!isOnlyIdentityCtxReassignedInNode(node, id.text)) return false
      if (hasPropertyMutationInSubtree(node, id.text)) return false
      if (!ctxUsesAreGuardSafeInNode(node, id.text, true, currentModule)) return false
      if (forwardedNamesMayBeMutated(node, currentModule, new Set([id.text]), 0, new Set(), true).risky) return false
    }
    return true
  }

  function genuineCtxArgFacts(expr: ts.Expression): { hasCtx: boolean, hasDb: boolean } {
    const inner = unwrapExpression(expr)
    if (ts.isIdentifier(inner)) return { hasCtx: isGenuineHandlerCtx(inner), hasDb: false }
    if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken && inner.name.text === 'db') {
      const base = unwrapExpression(inner.expression)
      if (ts.isIdentifier(base) && isGenuineHandlerCtx(base)) return { hasCtx: false, hasDb: true }
    }
    return { hasCtx: false, hasDb: false }
  }

  // Ordinary state holds no measurement rows, so a query result's `.length` stays 0 only while the
  // array itself is never written, resized, aliased, or passed to anything.
  const arrayLengthSafeMethods = new Set([...safeImmutableReadMethods, 'forEach', 'reduce', 'findIndex', 'findLast', 'findLastIndex'])
  function isArrayLengthPotentiallyMutated(root: ts.Node, name: string): boolean {
    let risky = false
    const isWriteTarget = (target: ts.Node): boolean => {
      let cur = target
      while (cur.parent) {
        const p: ts.Node = cur.parent
        if (isTransparentExpressionWrapper(p) || ts.isArrayLiteralExpression(p) || ts.isSpreadElement(p) || ts.isSpreadAssignment(p)) {
          cur = p
          continue
        }
        if (ts.isPropertyAssignment(p) && p.initializer === cur && ts.isObjectLiteralExpression(p.parent)) {
          cur = p.parent
          continue
        }
        if (ts.isBinaryExpression(p)) return isAssignmentOperator(p.operatorToken.kind) && p.left === cur
        if ((ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p))
          && (p.operator === SK.PlusPlusToken || p.operator === SK.MinusMinusToken)) return true
        if (ts.isDeleteExpression(p)) return true
        if ((ts.isForInStatement(p) || ts.isForOfStatement(p)) && p.initializer === cur) return true
        return false
      }
      return false
    }
    const walk = (n: ts.Node) => {
      if (risky || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && n.text === name && isIdentifierReference(n)) {
        let outer: ts.Node = n
        while (outer.parent && isTransparentExpressionWrapper(outer.parent)) outer = outer.parent
        const p = outer.parent
        if (p && ts.isPropertyAccessExpression(p) && p.expression === outer) {
          let access: ts.Node = p
          while (access.parent && isTransparentExpressionWrapper(access.parent)) access = access.parent
          const call = access.parent
          if (call && ts.isTaggedTemplateExpression(call) && call.tag === access) {
            risky = true
          } else if (call && ts.isCallExpression(call) && call.expression === access) {
            if (!arrayLengthSafeMethods.has(p.name.text)) risky = true
          } else if (isWriteTarget(p)) {
            risky = true
          }
        } else if (p && ts.isElementAccessExpression(p) && p.expression === outer) {
          let access: ts.Node = p
          while (access.parent && isTransparentExpressionWrapper(access.parent)) access = access.parent
          const call = access.parent
          if ((call && ts.isCallExpression(call) && call.expression === access)
            || (call && ts.isTaggedTemplateExpression(call) && call.tag === access)) {
            risky = true
          } else if (isWriteTarget(p)) {
            risky = true
          }
        } else {
          risky = true
        }
        return
      }
      forEachChild(n, walk)
    }
    walk(root)
    return risky
  }

  function lookupHelperBool(env: HelperEnv, name: string): boolean | undefined {
    for (let cur: HelperEnv | undefined = env; cur; cur = cur.parent) {
      if (cur.bools.has(name)) return cur.bools.get(name)
      if (cur.shadowed.has(name)) return undefined
    }
    return undefined
  }
  function lookupHelperSet(env: HelperEnv, name: string, kind: 'ctxVars' | 'dbVars' | 'emptyArrayVars' | 'nullVars'): boolean {
    for (let cur: HelperEnv | undefined = env; cur; cur = cur.parent) {
      if (cur[kind].has(name)) return true
      if (cur.shadowed.has(name)) return false
    }
    return false
  }
  function isShadowedInHelperEnv(env: HelperEnv, name: string): boolean {
    for (let cur: HelperEnv | undefined = env; cur; cur = cur.parent) {
      if (cur.shadowed.has(name)) return true
    }
    return false
  }

  const allowedQueryChainMethods = new Set(['withIndex', 'withSearchIndex', 'filter', 'order'])
  function matchEmptyMeasurementQuery(expr: ts.Expression, env: HelperEnv): 'empty-array' | 'null' | undefined {
    const awaited = unwrapExpression(expr)
    if (!ts.isAwaitExpression(awaited)) return undefined
    const terminal = unwrapExpression(awaited.expression)
    if (!ts.isCallExpression(terminal) || !ts.isPropertyAccessExpression(terminal.expression)) return undefined
    const termMethod = terminal.expression.name.text
    const kind: 'empty-array' | 'null' | undefined = termMethod === 'take' || termMethod === 'collect'
      ? 'empty-array'
      : termMethod === 'first' || termMethod === 'unique'
        ? 'null'
        : undefined
    if (!kind) return undefined
    let cur: ts.Expression = unwrapExpression(terminal.expression.expression)
    for (let steps = 0; steps < 8; steps++) {
      if (!ts.isCallExpression(cur) || !ts.isPropertyAccessExpression(cur.expression)) return undefined
      const method = cur.expression.name.text
      if (method === 'query') {
        const tableArg = cur.arguments[0] ? unwrapExpression(cur.arguments[0]) : undefined
        if (!tableArg || !TS.isStringLiteralLike(tableArg) || !isMeasurementPlaneTable(tableArg.text)) return undefined
        const dbRecv = unwrapExpression(cur.expression.expression)
        if (ts.isIdentifier(dbRecv) && lookupHelperSet(env, dbRecv.text, 'dbVars')) return kind
        if (ts.isPropertyAccessExpression(dbRecv) && !dbRecv.questionDotToken && dbRecv.name.text === 'db') {
          const ctxRecv = unwrapExpression(dbRecv.expression)
          if (ts.isIdentifier(ctxRecv) && lookupHelperSet(env, ctxRecv.text, 'ctxVars')) return kind
        }
        return undefined
      }
      if (!allowedQueryChainMethods.has(method)) return undefined
      cur = unwrapExpression(cur.expression.expression)
    }
    return undefined
  }

  function evalHelperNumber(expr: ts.Expression, env: HelperEnv): number | undefined {
    const inner = unwrapExpression(expr)
    if (ts.isNumericLiteral(inner)) return Number(inner.text)
    if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken && inner.name.text === 'length') {
      const target = unwrapExpression(inner.expression)
      if (ts.isIdentifier(target) && lookupHelperSet(env, target.text, 'emptyArrayVars')) return 0
    }
    return undefined
  }

  // `strict` evaluates the exact boolean value (safe for `===`, bindings, and argument facts);
  // otherwise only truthiness. A null query result is falsy but never `=== false`.
  function evalHelperBool(expr: ts.Expression, env: HelperEnv, mod: CallableModule, strict = false): boolean | undefined {
    const inner = unwrapExpression(expr)
    if (inner.kind === SK.TrueKeyword) return true
    if (inner.kind === SK.FalseKeyword) return false
    if (ts.isIdentifier(inner)) {
      const b = lookupHelperBool(env, inner.text)
      if (b !== undefined) return b
      if (!strict && lookupHelperSet(env, inner.text, 'nullVars')) return false
      return undefined
    }
    if (ts.isPropertyAccessExpression(inner)) {
      const recv = unwrapExpression(inner.expression)
      if (!inner.questionDotToken && ts.isIdentifier(recv) && capabilityBindingsFor(mod).has(recv.text)
        && !isShadowedInHelperEnv(env, recv.text) && !isNameShadowedAt(recv, recv.text, 'import')) {
        const flags: Readonly<Record<string, boolean>> | undefined = context?.capabilityFlags ? context.capabilityFlags() : LEARN_MEASUREMENT_CAPABILITIES
        const flag = inner.name.text
        if (flags && Object.hasOwn(flags, flag) && flags[flag] === false) return false
      }
      return undefined
    }
    if (ts.isPrefixUnaryExpression(inner) && inner.operator === SK.ExclamationToken) {
      const n = evalHelperNumber(inner.operand, env)
      if (n !== undefined) return n === 0
      const b = evalHelperBool(inner.operand, env, mod, false)
      return b === undefined ? undefined : !b
    }
    if (ts.isBinaryExpression(inner)) {
      const op = inner.operatorToken.kind
      if (op === SK.BarBarToken) {
        const left = evalHelperBool(inner.left, env, mod, strict)
        if (left === true) return true
        if (left === false) return evalHelperBool(inner.right, env, mod, strict)
        return undefined
      }
      if (op === SK.AmpersandAmpersandToken) {
        const left = evalHelperBool(inner.left, env, mod, strict)
        if (left === false) return false
        if (left === true) return evalHelperBool(inner.right, env, mod, strict)
        return undefined
      }
      const leftNum = evalHelperNumber(inner.left, env)
      const rightNum = evalHelperNumber(inner.right, env)
      if (leftNum !== undefined && rightNum !== undefined) {
        if (op === SK.EqualsEqualsEqualsToken || op === SK.EqualsEqualsToken) return leftNum === rightNum
        if (op === SK.ExclamationEqualsEqualsToken || op === SK.ExclamationEqualsToken) return leftNum !== rightNum
        if (op === SK.LessThanToken) return leftNum < rightNum
        if (op === SK.LessThanEqualsToken) return leftNum <= rightNum
        if (op === SK.GreaterThanToken) return leftNum > rightNum
        if (op === SK.GreaterThanEqualsToken) return leftNum >= rightNum
      }
      if (op === SK.EqualsEqualsEqualsToken || op === SK.ExclamationEqualsEqualsToken
        || op === SK.EqualsEqualsToken || op === SK.ExclamationEqualsToken) {
        const isEq = op === SK.EqualsEqualsEqualsToken || op === SK.EqualsEqualsToken
        const leftU = unwrapExpression(inner.left)
        const rightU = unwrapExpression(inner.right)
        const isNullish = (n: ts.Expression) => n.kind === SK.NullKeyword
          || (op === SK.EqualsEqualsToken || op === SK.ExclamationEqualsToken)
            && (n.kind === SK.UndefinedKeyword
              || (ts.isIdentifier(n) && n.text === 'undefined'
                && !isShadowedInHelperEnv(env, 'undefined')
                && !isNameShadowedAt(n, 'undefined', 'global')))
        if (ts.isIdentifier(leftU) && lookupHelperSet(env, leftU.text, 'nullVars') && isNullish(rightU)) return isEq
        if (ts.isIdentifier(rightU) && lookupHelperSet(env, rightU.text, 'nullVars') && isNullish(leftU)) return isEq
        if (op === SK.EqualsEqualsEqualsToken || op === SK.ExclamationEqualsEqualsToken) {
          const lb = evalHelperBool(inner.left, env, mod, true)
          const rb = lb === undefined ? undefined : evalHelperBool(inner.right, env, mod, true)
          if (lb !== undefined && rb !== undefined) return isEq ? lb === rb : lb !== rb
        }
      }
    }
    return undefined
  }

  function newHelperEnv(parent?: HelperEnv): HelperEnv {
    return { parent, bools: new Map(), ctxVars: new Set(), dbVars: new Set(), emptyArrayVars: new Set(), nullVars: new Set(), shadowed: new Set() }
  }

  function functionVarNames(body: ts.Node): Set<string> {
    const names = new Set<string>()
    const walk = (n: ts.Node) => {
      if (n !== body && (ts.isFunctionLike(n) || isTypeSyntaxNode(n))) return
      if (ts.isVariableDeclarationList(n) && (n.flags & (NF.Let | NF.Const)) === 0) {
        for (const decl of n.declarations) {
          const bound: string[] = []
          collectBoundNames(decl.name, bound)
          for (const b of bound) names.add(b)
        }
      }
      forEachChild(n, walk)
    }
    walk(body)
    return names
  }

  function blockScopedNames(stmts: readonly ts.Statement[]): string[] {
    const names: string[] = []
    for (const stmt of stmts) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) collectBoundNames(decl.name, names)
      } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
        names.push(stmt.name.text)
      }
    }
    return names
  }

  function checkFunctionThrows(
    target: ResolvedCallable,
    argFacts: readonly CallArgFact[],
    seen: Set<string>,
    depth: number,
  ): ThrowKind | undefined {
    const { mod, fn } = target
    if (depth > 8 || !fn.body || fn.asteriskToken) return undefined
    const argKey = argFacts.map(a => `${a.bool === undefined ? '?' : a.bool ? 'T' : 'F'}${a.hasCtx ? 'C' : ''}${a.hasDb ? 'D' : ''}`).join(',')
    const visitKey = `${mod.parsed.file.fileName}:${fn.pos}:${argKey}`
    if (seen.has(visitKey)) return undefined
    seen.add(visitKey)
    try {
      const body = fn.body
      const isAsync = hasAsyncModifier(fn)
      const env = newHelperEnv()
      fn.parameters.forEach((param, index) => {
        const names: string[] = []
        collectBoundNames(param.name, names)
        for (const n of names) env.shadowed.add(n)
        if (param.dotDotDotToken || param.initializer || !ts.isIdentifier(param.name)) return
        const pName = param.name.text
        // Scan the whole function (parameter defaults included) and reject any other declaration.
        if (isNameMutatedInSubtree(fn, pName) || bindingDeclarationsOf(fn, pName).some(decl => decl !== param)) return
        const fact = argFacts[index]
        if (!fact) return
        if (fact.bool !== undefined) env.bools.set(pName, fact.bool)
        if ((fact.hasCtx || fact.hasDb) && guardChainParamSafe(target, param, pName)) {
          if (fact.hasCtx) env.ctxVars.add(pName)
          if (fact.hasDb) env.dbVars.add(pName)
        }
      })

      const argFactsIn = (args: ts.NodeArray<ts.Expression>, curEnv: HelperEnv): CallArgFact[] => {
        const facts: CallArgFact[] = []
        for (const arg of args) {
          if (ts.isSpreadElement(arg)) break
          const u = unwrapExpression(arg)
          const base = ts.isPropertyAccessExpression(u) && !u.questionDotToken && u.name.text === 'db' ? unwrapExpression(u.expression) : undefined
          facts.push({
            bool: evalHelperBool(arg, curEnv, mod, true),
            hasCtx: ts.isIdentifier(u) && lookupHelperSet(curEnv, u.text, 'ctxVars'),
            hasDb: (ts.isIdentifier(u) && lookupHelperSet(curEnv, u.text, 'dbVars'))
              || Boolean(base && ts.isIdentifier(base) && lookupHelperSet(curEnv, base.text, 'ctxVars')),
          })
        }
        return facts
      }

      const exprThrowsInHelper = (expr: ts.Expression, curEnv: HelperEnv): ThrowKind | undefined => {
        let cur = unwrapExpression(expr)
        let awaited = false
        if (ts.isAwaitExpression(cur)) {
          awaited = true
          cur = unwrapExpression(cur.expression)
        }
        if (!ts.isCallExpression(cur)) return undefined
        const callee = cur.expression
        if (!ts.isIdentifier(callee)) return undefined
        if (isShadowedInHelperEnv(curEnv, callee.text)) return undefined
        const resolved = resolveCallableAtNode(mod, callee)
        if (!resolved) return undefined
        const res = checkFunctionThrows(resolved, argFactsIn(cur.arguments, curEnv), seen, depth + 1)
        if (!res) return undefined
        if (res === 'async-throw' && !awaited) return undefined
        return isAsync || awaited ? 'async-throw' : res
      }

      if (!ts.isBlock(body)) {
        const res = exprThrowsInHelper(body, env)
        return res && isAsync ? 'async-throw' : res
      }

      const stmtMayReturn = (stmt: ts.Statement, curEnv: HelperEnv): boolean => {
        if (ts.isIfStatement(stmt)) {
          const cond = evalHelperBool(stmt.expression, curEnv, mod)
          if (cond === false) return stmt.elseStatement ? stmtMayReturn(stmt.elseStatement, curEnv) : false
          if (cond === true) return stmtMayReturn(stmt.thenStatement, curEnv)
          return stmtMayReturn(stmt.thenStatement, curEnv) || (stmt.elseStatement ? stmtMayReturn(stmt.elseStatement, curEnv) : false)
        }
        return containsReturnInSameFunction(stmt)
      }

      // Each declarator is analysed with the bindings of the declarators before it in place.
      const varStatementThrows = (stmt: ts.VariableStatement, curEnv: HelperEnv): ThrowKind | undefined => {
        const isConst = (stmt.declarationList.flags & NF.Const) !== 0
        for (const decl of stmt.declarationList.declarations) {
          if (decl.initializer) {
            const res = exprThrowsInHelper(decl.initializer, curEnv)
            if (res) return res
          }
          const names: string[] = []
          collectBoundNames(decl.name, names)
          for (const n of names) {
            curEnv.shadowed.add(n)
            curEnv.bools.delete(n)
            curEnv.ctxVars.delete(n)
            curEnv.dbVars.delete(n)
            curEnv.emptyArrayVars.delete(n)
            curEnv.nullVars.delete(n)
          }
          if (isConst && ts.isIdentifier(decl.name) && decl.initializer && !isNameMutatedInSubtree(fn, decl.name.text)) {
            const name = decl.name.text
            const qKind = matchEmptyMeasurementQuery(decl.initializer, curEnv)
            if (qKind === 'empty-array') {
              if (!isArrayLengthPotentiallyMutated(fn, name)) curEnv.emptyArrayVars.add(name)
            } else if (qKind === 'null') {
              curEnv.nullVars.add(name)
            } else {
              const b = evalHelperBool(decl.initializer, curEnv, mod, true)
              if (b !== undefined) curEnv.bools.set(name, b)
            }
          }
        }
        return undefined
      }

      const fnVarNames = functionVarNames(body)
      const blockThrows = (stmts: readonly ts.Statement[], parentEnv: HelperEnv, isFunctionBody = false): ThrowKind | undefined => {
        const curEnv = newHelperEnv(parentEnv)
        // Hoisted `var`/function declarations and same-block let/const shadow outer bindings
        // before any statement of this block runs.
        if (isFunctionBody) for (const n of fnVarNames) curEnv.shadowed.add(n)
        for (const n of blockScopedNames(stmts)) curEnv.shadowed.add(n)
        for (const stmt of stmts) {
          if (ts.isVariableStatement(stmt)) {
            const kind = varStatementThrows(stmt, curEnv)
            if (kind) return kind
            continue
          }
          const kind = stmtThrows(stmt, curEnv)
          if (kind) return kind
          if (stmtMayReturn(stmt, curEnv)) return undefined
        }
        return undefined
      }

      const stmtThrows = (stmt: ts.Statement, curEnv: HelperEnv): ThrowKind | undefined => {
        if (ts.isThrowStatement(stmt)) return isAsync ? 'async-throw' : 'sync-throw'
        if (ts.isExpressionStatement(stmt)) return exprThrowsInHelper(stmt.expression, curEnv)
        if (ts.isVariableStatement(stmt)) return varStatementThrows(stmt, newHelperEnv(curEnv))
        if (ts.isBlock(stmt)) return blockThrows(stmt.statements, curEnv)
        if (ts.isIfStatement(stmt)) {
          const condThrow = exprThrowsInHelper(stmt.expression, curEnv)
          if (condThrow) return condThrow
          const cond = evalHelperBool(stmt.expression, curEnv, mod)
          if (cond === true) return stmtThrows(stmt.thenStatement, curEnv)
          if (cond === false) return stmt.elseStatement ? stmtThrows(stmt.elseStatement, curEnv) : undefined
          if (stmt.elseStatement) {
            const thenRes = stmtThrows(stmt.thenStatement, curEnv)
            const elseRes = stmtThrows(stmt.elseStatement, curEnv)
            if (thenRes && elseRes) return thenRes === 'async-throw' || elseRes === 'async-throw' ? 'async-throw' : 'sync-throw'
          }
          return undefined
        }
        if (ts.isTryStatement(stmt)) {
          if (stmt.finallyBlock) {
            if (containsReturnInSameFunction(stmt.finallyBlock)) return undefined
            const finRes = blockThrows(stmt.finallyBlock.statements, curEnv)
            if (finRes) return finRes
          }
          if (stmt.catchClause) return undefined
          return blockThrows(stmt.tryBlock.statements, curEnv)
        }
        return undefined
      }

      return blockThrows(body.statements, env, true)
    } finally {
      seen.delete(visitKey)
    }
  }

  function expressionUnconditionallyThrows(expr: ts.Expression, scope: Scope): boolean {
    let cur = unwrapExpression(expr)
    let awaited = false
    if (ts.isAwaitExpression(cur)) {
      awaited = true
      cur = unwrapExpression(cur.expression)
    }
    if (!ts.isCallExpression(cur)) return false
    const callee = cur.expression
    if (!ts.isIdentifier(callee)) return false
    const bound = lookupBinding(scope, callee.text)
    if (bound && bound.scope !== rootScope) return false
    const resolved = resolveCallableAtNode(currentModule, callee)
    if (!resolved) return false
    const argFacts: CallArgFact[] = []
    for (const arg of cur.arguments) {
      if (ts.isSpreadElement(arg)) break
      const ctxInfo = genuineCtxArgFacts(arg)
      argFacts.push({
        bool: evalCapabilityBool(arg, scope, undefined, true),
        hasCtx: ctxInfo.hasCtx,
        hasDb: ctxInfo.hasDb,
      })
    }
    const kind = checkFunctionThrows(resolved, argFacts, new Set(), 0)
    if (!kind) return false
    if (kind === 'async-throw' && !awaited) return false
    return true
  }

  function varStatementExits(stmt: ts.VariableStatement, scope: Scope): boolean {
    const isConst = (stmt.declarationList.flags & NF.Const) !== 0
    for (const decl of stmt.declarationList.declarations) {
      if (decl.initializer && expressionUnconditionallyThrows(decl.initializer, scope)) return true
      bindPattern(decl.name, new Set(), scope, isConst, false, isConst ? decl.initializer : undefined, extractFnInit(decl.initializer))
    }
    return false
  }

  function statementUnconditionallyExits(stmt: ts.Statement, scope: Scope): boolean {
    if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) return true
    if (ts.isExpressionStatement(stmt)) return expressionUnconditionallyThrows(stmt.expression, scope)
    if (ts.isVariableStatement(stmt)) {
      return varStatementExits(stmt, createScope(scope, stmt))
    }
    if (ts.isBlock(stmt)) {
      const innerScope = createScope(scope, stmt)
      prebindHoistedFunctions(stmt.statements, innerScope)
      for (const n of functionVarNames(stmt)) {
        if (!innerScope.bindings.has(n)) {
          innerScope.bindings.set(n, { roles: new Set(), isConstSymbol: false, isConst: false, mutated: true })
        }
      }
      for (const n of blockScopedNames(stmt.statements)) {
        if (!innerScope.bindings.has(n)) {
          innerScope.bindings.set(n, { roles: new Set(), isConstSymbol: false, isConst: false, mutated: true })
        }
      }
      for (const child of stmt.statements) {
        if (ts.isVariableStatement(child)) {
          if (varStatementExits(child, innerScope)) return true
          continue
        }
        if (statementUnconditionallyExits(child, innerScope)) return true
      }
      return false
    }
    if (ts.isIfStatement(stmt)) {
      if (expressionUnconditionallyThrows(stmt.expression, scope)) return true
      const cond = evalCapabilityBool(stmt.expression, scope)
      if (cond === true) return statementUnconditionallyExits(stmt.thenStatement, scope)
      if (cond === false) return Boolean(stmt.elseStatement && statementUnconditionallyExits(stmt.elseStatement, scope))
      return Boolean(stmt.elseStatement && statementUnconditionallyExits(stmt.thenStatement, scope) && statementUnconditionallyExits(stmt.elseStatement, scope))
    }
    if (ts.isTryStatement(stmt)) {
      if (stmt.finallyBlock && statementUnconditionallyExits(stmt.finallyBlock, scope)) return true
      if (stmt.catchClause) return false
      return statementUnconditionallyExits(stmt.tryBlock, scope)
    }
    return false
  }

  if (initialWriteRoots) {
    const visitedWriteRoots = new Set<ts.Node>()
    const writeQueue = [...initialWriteRoots]
    onWriteActiveLocal = (decl: ts.Node) => {
      if (!visitedWriteRoots.has(decl)) writeQueue.push(decl)
    }
    while (writeQueue.length) {
      const next = writeQueue.pop()!
      if (visitedWriteRoots.has(next)) continue
      visitedWriteRoots.add(next)
      visit(next, rootScope, true)
    }
    onWriteActiveLocal = undefined
    for (const rootNode of rootsToAnalyse) {
      if (!visitedWriteRoots.has(rootNode)) visit(rootNode, rootScope, false)
    }
  } else {
    for (const rootNode of rootsToAnalyse) visit(rootNode, rootScope, true)
  }
  return edges
}

export function analyseSource(
  path: string,
  source: string,
  load: (specifier: string) => string | undefined,
  registrations: ReadonlyMap<string, Registration>,
  context?: ModuleLookup,
): Edges {
  return analyseParsedModule(parseModule(path, source), '*', load, registrations, context)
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
  const baseInjectedSources = new Map<string, string>()
  const nitroRuntime = resolverOptions?.nitroRuntime
  const unimport = resolverOptions?.unimport
  const baseRegistrations = resolverOptions?.baseRegistrations
  const provedModules: ReadonlyMap<string, ProvedStatus> = resolverOptions?.proved ?? new Map()
  const rawBaseSource = resolverOptions?.baseSource
  const baseSourceCache = new Map<string, string | undefined>()
  const baseSource = rawBaseSource
    ? (file: string): string | undefined => {
        if (baseSourceCache.has(file)) return baseSourceCache.get(file)
        const content = rawBaseSource(file)
        baseSourceCache.set(file, content)
        return content
      }
    : undefined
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
    const local = relative(root, resolved).replaceAll('\\', '/')
    const out = local.startsWith('../') ? undefined : local
    resolvedDepCache.set(cacheKey, out)
    return out
  }

  function gapFor(status: ProvedStatus, symbol: string) {
    return status.gaps.get(symbol) ?? status.gaps.get('*') ?? (symbol === '*' ? 'whole-module use has no suite case' : `no suite case for ${symbol}`)
  }

  function provedEdge(next: EdgeTarget) {
    return !!provedModules.get(next.file)?.proved.has(next.symbol)
  }

  function provedBuilderEdge(next: EdgeTarget) {
    return provedEdge(next) && !!provedModules.get(next.file)?.builders[next.symbol]
  }

  function provedRouteWrapperEdge(next: EdgeTarget) {
    return provedEdge(next) && Boolean(provedModules.get(next.file)?.routeWrappers?.includes(next.symbol))
  }

  const registeredByTarget = new Map<string, RegisteredFunction[]>()
  const registeredBySource = new Map<string, RegisteredFunction[]>()
  for (const reg of registrations.values()) {
    if (reg.kind !== 'convex' && reg.kind !== 'component') continue
    const targetKey = `${reg.source}::${entryExportSymbol(reg)}`
    const byTarget = registeredByTarget.get(targetKey)
    if (byTarget) byTarget.push(reg)
    else registeredByTarget.set(targetKey, [reg])
    const bySource = registeredBySource.get(reg.source)
    if (bySource) bySource.push(reg)
    else registeredBySource.set(reg.source, [reg])
  }

  function provedNote(next: EdgeTarget) {
    const status = provedModules.get(next.file)
    return status ? `[proved module ${next.file}: ${gapFor(status, next.symbol)}] ` : ''
  }

  function resolveExportOrigin(
    targetFile: string,
    exportName: string,
    seen = new Set<string>(),
    requireFound = false,
  ): { file: string, exportName: string } | undefined {
    if (targetFile === 'npm:locked' || /^convex\/_generated\//u.test(targetFile) || !runtimeSource.test(targetFile)) {
      return requireFound ? undefined : { file: targetFile, exportName }
    }
    if (exportName === '*') {
      return { file: targetFile, exportName }
    }
    const key = `${targetFile}::${exportName}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const mod = readModuleForAnalysis(targetFile)
    if (!mod) return requireFound ? undefined : { file: targetFile, exportName }
    const exp = mod.parsed.exports.get(exportName)
    if (!exp) {
      if (exportName !== 'default') {
        for (const wild of mod.parsed.wildcardReexports) {
          const nextFile = mod.resolve(wild.specifier)
          if (!nextFile) continue
          const found = resolveExportOrigin(nextFile, exportName, seen, true)
          if (found) return found
        }
      }
      return requireFound ? undefined : { file: targetFile, exportName }
    }
    if (exp.kind === 'reexport') {
      const nextFile = mod.resolve(exp.specifier)
      return nextFile ? resolveExportOrigin(nextFile, exp.imported, seen) : undefined
    }
    if (exp.names.length === 1) {
      const localName = exp.names[0]!
      if (mod.parsed.localDecls.has(localName)) {
        return { file: targetFile, exportName: `local:${localName}` }
      }
      const imp = mod.parsed.imports.get(localName)
      if (imp) {
        const nextFile = mod.resolve(imp.specifier)
        return nextFile ? resolveExportOrigin(nextFile, imp.imported, seen) : undefined
      }
    }
    if (ts.isExportAssignment(exp.node)) {
      const expr = unwrapExpression(exp.node.expression)
      if (ts.isIdentifier(expr)) {
        if (mod.parsed.localDecls.has(expr.text)) {
          return { file: targetFile, exportName: `local:${expr.text}` }
        }
        const imp = mod.parsed.imports.get(expr.text)
        if (imp) {
          const nextFile = mod.resolve(imp.specifier)
          return nextFile ? resolveExportOrigin(nextFile, imp.imported, seen) : undefined
        }
      }
    }
    return { file: targetFile, exportName }
  }

  function namespaceFiles(startFile: string): Set<string> {
    const files = new Set<string>()
    const pending = [startFile]
    while (pending.length) {
      const current = pending.pop()!
      if (files.has(current)) continue
      if (current === 'npm:locked' || /^convex\/_generated\//u.test(current) || !runtimeSource.test(current)) continue
      files.add(current)
      const mod = readModuleForAnalysis(current)
      if (!mod) continue
      for (const exp of mod.parsed.exports.values()) {
        if (exp.kind === 'reexport') {
          const next = mod.resolve(exp.specifier)
          if (next && !files.has(next)) pending.push(next)
        } else if (exp.names.length === 1 && !mod.parsed.localDecls.has(exp.names[0]!)) {
          const imp = mod.parsed.imports.get(exp.names[0]!)
          const next = imp ? mod.resolve(imp.specifier) : undefined
          if (next && !files.has(next)) pending.push(next)
        } else if (ts.isExportAssignment(exp.node)) {
          const expr = unwrapExpression(exp.node.expression)
          if (ts.isIdentifier(expr) && !mod.parsed.localDecls.has(expr.text)) {
            const imp = mod.parsed.imports.get(expr.text)
            const next = imp ? mod.resolve(imp.specifier) : undefined
            if (next && !files.has(next)) pending.push(next)
          }
        }
      }
      for (const wild of mod.parsed.wildcardReexports) {
        const next = mod.resolve(wild.specifier)
        if (next && !files.has(next)) pending.push(next)
      }
    }
    return files
  }

  function isVerifiedCapabilityManifestConst(
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
  ): boolean {
    if (mod.parsed.file.fileName !== CAPABILITY_MANIFEST_PATH) return false
    const decls = mod.parsed.localDecls.get('LEARN_MEASUREMENT_CAPABILITIES')
    if (!decls || decls.length !== 1) return false
    const decl = decls[0]!
    if (!ts.isVariableDeclaration(decl) || !decl.initializer || !ts.isIdentifier(decl.name)) return false
    const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
      && (decl.parent.flags & NF.Const) !== 0)
    if (!isConst) return false
    let init: ts.Expression = decl.initializer
    while (ts.isParenthesizedExpression(init)) init = init.expression
    if (!ts.isAsExpression(init) || !ts.isTypeReferenceNode(init.type)
      || !ts.isIdentifier(init.type.typeName) || init.type.typeName.text !== 'const') {
      return false
    }
    const inner = unwrapExpression(init.expression)
    if (!ts.isObjectLiteralExpression(inner) || !inner.properties.length) return false
    const allBooleanLiterals = inner.properties.every((prop) => {
      if (!ts.isPropertyAssignment(prop)) return false
      if (prop.name && ts.isComputedPropertyName(prop.name)) return false
      const val = unwrapExpression(prop.initializer)
      return val.kind === SK.TrueKeyword || val.kind === SK.FalseKeyword
    })
    if (!allBooleanLiterals) return false
    return !isBindingPotentiallyMutated(mod.parsed.file, 'LEARN_MEASUREMENT_CAPABILITIES', decl, true, mod.parsed.imports)
  }

  const pureValidatorHelperCache = new Map<string, boolean>()
  const pureValidatorHelperInFlight = new Set<string>()
  const validatorHelperExportCache = new Map<string, boolean>()
  const validatorHelperExportInFlight = new Set<string>()
  const validatorExportCache = new Map<string, boolean>()

  function resolveModuleLocalConst(
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
    name: string,
  ): { decl: ts.VariableDeclaration, init: ts.Expression } | undefined {
    const locals = mod.parsed.localDecls.get(name)
    if (!locals || locals.length !== 1) return undefined
    const decl = locals[0]!
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name) || !decl.initializer) return undefined
    const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
      && (decl.parent.flags & NF.Const) !== 0)
    if (!isConst || isNameMutatedInSubtree(mod.parsed.file, name)) return undefined
    return { decl, init: decl.initializer }
  }

  function makeValidatorValueRoot(
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
    side: 'head' | 'base',
    allowContainers: boolean,
    depth: number,
  ): (node: ts.Expression) => boolean {
    const check = (child: ts.Expression) => isPureModuleInitExpr(child, mod, side, allowContainers, depth + 1)
    const walk = (node: ts.Expression, refDepth: number): boolean => {
      if (refDepth > 3) return false
      const expr = unwrapExpression(node)
      if (ts.isPropertyAccessExpression(expr)) {
        const inner = unwrapExpression(expr.expression)
        if (ts.isPropertyAccessExpression(inner) && (inner.name.text === 'shape' || inner.name.text === 'fields')) {
          return walk(inner.expression, refDepth + 1)
        }
        return false
      }
      if (ts.isElementAccessExpression(expr)) {
        const inner = unwrapExpression(expr.expression)
        if (ts.isPropertyAccessExpression(inner) && inner.name.text === 'options'
          && check(expr.argumentExpression)) {
          return walk(inner.expression, refDepth + 1)
        }
        return false
      }
      if (ts.isCallExpression(expr)) {
        const callee = unwrapExpression(expr.expression)
        if (ts.isIdentifier(callee)) {
          const imp = mod.parsed.imports.get(callee.text)
          if (imp) {
            if (imp.imported !== '*' && !isNameShadowedAt(callee, callee.text, 'import')) {
              const nextFile = mod.resolve(imp.specifier)
              if (nextFile && runtimeSource.test(nextFile)
                && isKnownValidatorHelperExport(nextFile, imp.imported, side, false)
                && expr.arguments.every(arg => checkCallArg(arg, check))) {
                return true
              }
            }
          } else if (!isNameShadowedAt(callee, callee.text, 'top-level-local')
            && isPureValidatorHelperForSide(mod.parsed.file.fileName, callee.text, side, false)
            && expr.arguments.every(arg => checkCallArg(arg, check))) {
            return true
          }
        }
        return isPureValidatorChain(expr, check, mod.parsed.imports, child => walk(child, refDepth + 1))
      }
      if (ts.isIdentifier(expr)) {
        const imp = mod.parsed.imports.get(expr.text)
        if (imp) {
          if (imp.imported === '*' || isNameShadowedAt(expr, expr.text, 'import')) return false
          const nextFile = mod.resolve(imp.specifier)
          return Boolean(nextFile && runtimeSource.test(nextFile) && isKnownValidatorExport(nextFile, imp.imported, side, false))
        }
        if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return false
        const local = resolveModuleLocalConst(mod, expr.text)
        if (!local || hasPropertyMutationInSubtree(mod.parsed.file, expr.text)) return false
        const localInit = unwrapExpression(local.init)
        return walk(localInit, refDepth + 1)
      }
      return false
    }
    return node => walk(node, 0)
  }

  function isPureValidatorHelperBody(
    fn: ts.FunctionLikeDeclarationBase,
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
    side: 'head' | 'base',
    convexOnly: boolean,
  ): boolean {
    if (!fn.body || !isPureHelperBody(fn, mod, side, false, 0)) return false
    const check = (expr: ts.Expression): boolean => isPureModuleInitExpr(expr, mod, side, false, 1)
    const isValidatorReturn = (expr: ts.Expression): boolean => {
      const unwrapped = unwrapExpression(expr)
      if (!ts.isCallExpression(unwrapped)) return false
      return convexOnly
        ? isConvexValidatorChain(unwrapped, check, mod.parsed.imports)
        : isPureValidatorChain(unwrapped, check, mod.parsed.imports, makeValidatorValueRoot(mod, side, false, 1))
    }
    if (!ts.isBlock(fn.body)) return isValidatorReturn(fn.body)
    let hasReturn = false
    for (const stmt of fn.body.statements) {
      if (ts.isReturnStatement(stmt)) {
        hasReturn = true
        if (!stmt.expression || !isValidatorReturn(stmt.expression)) return false
      }
    }
    return hasReturn
  }

  function isPureValidatorHelperForSide(
    file: string,
    localName: string,
    side: 'head' | 'base',
    convexOnly = false,
  ): boolean {
    const key = `${side}:${convexOnly ? 'v' : 'any'}:${file}::${localName}`
    if (pureValidatorHelperCache.has(key)) return pureValidatorHelperCache.get(key)!
    if (pureValidatorHelperInFlight.has(key)) return false
    pureValidatorHelperInFlight.add(key)
    let ok = false
    const mod = readModuleForSide(file, side)
    if (mod && mod.parsed.headerUnresolved.length === 0) {
      const locals = mod.parsed.localDecls.get(localName)
      const impls = locals?.filter(d => !ts.isFunctionDeclaration(d) || Boolean(d.body)) ?? []
      if (impls.length === 1) {
        const decl = impls[0]!
        const fn = ts.isFunctionDeclaration(decl) && decl.body
          ? (!isNameMutatedInSubtree(mod.parsed.file, localName) ? decl : undefined)
          : ts.isVariableDeclaration(decl) && decl.initializer && decl.parent
            && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0
            ? (() => {
                const init = unwrapExpression(decl.initializer)
                return ts.isArrowFunction(init) || ts.isFunctionExpression(init) ? init : undefined
              })()
            : undefined
        if (fn) ok = isPureValidatorHelperBody(fn, mod, side, convexOnly)
      }
    }
    pureValidatorHelperInFlight.delete(key)
    pureValidatorHelperCache.set(key, ok)
    return ok
  }

  function isKnownValidatorHelperExport(
    targetFile: string,
    exportName: string,
    side: 'head' | 'base',
    convexOnly = false,
  ): boolean {
    if (!runtimeSource.test(targetFile) || exportName === '*') return false
    const key = `${side}:${convexOnly ? 'v' : 'any'}:${targetFile}::${exportName}`
    if (validatorHelperExportCache.has(key)) return validatorHelperExportCache.get(key)!
    if (validatorHelperExportInFlight.has(key)) return false
    validatorHelperExportInFlight.add(key)
    const resolvedFn = resolveFunctionDeclForSide(targetFile, exportName, side)
    const ok = Boolean(resolvedFn && isPureValidatorHelperBody(resolvedFn.fn, resolvedFn.mod, side, convexOnly))
    validatorHelperExportInFlight.delete(key)
    validatorHelperExportCache.set(key, ok)
    return ok
  }

  function isKnownValidatorExport(
    targetFile: string,
    exportName: string,
    side: 'head' | 'base',
    convexOnly = false,
    seen = new Set<string>(),
  ): boolean {
    if (!runtimeSource.test(targetFile) || exportName === '*') return false
    const key = `${side}:${convexOnly ? 'v' : 'any'}:${targetFile}::${exportName}`
    if (validatorExportCache.has(key)) return validatorExportCache.get(key)!
    if (seen.has(key)) return false
    seen.add(key)
    let ok = false
    const mod = readModuleForSide(targetFile, side)
    if (mod && mod.parsed.headerUnresolved.length === 0) {
      const exp = mod.parsed.exports.get(exportName)
      if (exp) {
        if (exp.kind === 'reexport') {
          const nextFile = mod.resolve(exp.specifier)
          ok = Boolean(nextFile && isKnownValidatorExport(nextFile, exp.imported, side, convexOnly, seen))
        } else if (exp.names.length === 1 && !mod.parsed.localDecls.has(exp.names[0]!)) {
          const imp = mod.parsed.imports.get(exp.names[0]!)
          const nextFile = imp ? mod.resolve(imp.specifier) : undefined
          ok = Boolean(nextFile && imp && isKnownValidatorExport(nextFile, imp.imported, side, convexOnly, seen))
        } else {
          const decls = exp.names.length ? exp.names.flatMap(name => mod.parsed.localDecls.get(name) ?? []) : [exp.node]
          if (decls.length === 1) {
            const decl = decls[0]!
            if (ts.isVariableDeclaration(decl) && decl.initializer && ts.isIdentifier(decl.name)
              && decl.parent && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0
              && !isNameMutatedInSubtree(mod.parsed.file, decl.name.text)
              && !hasPropertyMutationInSubtree(mod.parsed.file, decl.name.text)) {
              const init = unwrapExpression(decl.initializer)
              const check = (child: ts.Expression) => isPureModuleInitExpr(child, mod, side, false, 1)
              if (ts.isCallExpression(init)) {
                const callee = unwrapExpression(init.expression)
                const localHelperOk = ts.isIdentifier(callee) && !mod.parsed.imports.has(callee.text)
                  && !isNameShadowedAt(callee, callee.text, 'top-level-local')
                  && isPureValidatorHelperForSide(targetFile, callee.text, side, convexOnly)
                  && init.arguments.every(arg => checkCallArg(arg, check))
                ok = localHelperOk || (convexOnly
                  ? isConvexValidatorChain(init, check, mod.parsed.imports)
                  : isPureValidatorChain(init, check, mod.parsed.imports, makeValidatorValueRoot(mod, side, false, 1)))
              }
            }
          }
        }
      }
    }
    seen.delete(key)
    if (seen.size === 0) validatorExportCache.set(key, ok)
    return ok
  }

  const immutableClassExportCache = new Map<string, boolean>()

  function isImmutableClassDeclInMod(
    decl: ts.ClassDeclaration,
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
    side: 'head' | 'base',
    seen: Set<string>,
  ): boolean {
    if (ts.canHaveModifiers(decl) && (ts.getModifiers(decl) ?? []).some(modifier => modifier.kind === SK.DeclareKeyword)) {
      return false
    }
    const checkPure = (child: ts.Expression) => isPureModuleInitExpr(child, mod, side, false, 1)
    if (!isPureClassLike(decl, checkPure) || hasMutableStaticMember(decl)) return false
    const name = decl.name?.text
    if (name) {
      const localKey = `${side}:${mod.parsed.file.fileName}::local:${name}`
      if (seen.has(localKey)) return false
      seen.add(localKey)
      if (isNameMutatedInSubtree(mod.parsed.file, name) || hasPropertyMutationInSubtree(mod.parsed.file, name)) {
        seen.delete(localKey)
        return false
      }
    }
    let ok = true
    for (const baseExpr of extendsExpressions(decl)) {
      const base = unwrapExpression(baseExpr)
      if (ts.isIdentifier(base)) {
        const imp = mod.parsed.imports.get(base.text)
        if (imp) {
          if (imp.imported === '*' || isNameShadowedAt(base, base.text, 'import')) {
            ok = false
            break
          }
          const nextFile = mod.resolve(imp.specifier)
          if (!isLockedStatelessErrorClass(nextFile, imp.specifier, imp.imported)
            && (!nextFile || !runtimeSource.test(nextFile) || !isKnownImmutableClassExport(nextFile, imp.imported, side, seen))) {
            ok = false
            break
          }
          continue
        }
        const locals = mod.parsed.localDecls.get(base.text)
        if (locals?.length) {
          if (locals.length !== 1 || !ts.isClassDeclaration(locals[0]!)
            || isNameShadowedAt(base, base.text, 'top-level-local')
            || !isImmutableClassDeclInMod(locals[0]!, mod, side, seen)) {
            ok = false
            break
          }
          continue
        }
        if (statelessBuiltinErrorClasses.has(base.text) && !isNameShadowedAt(base, base.text, 'global')) {
          continue
        }
        ok = false
        break
      }
      if (ts.isPropertyAccessExpression(base) && ts.isIdentifier(base.expression)) {
        const ns = base.expression
        const imp = mod.parsed.imports.get(ns.text)
        if (imp?.imported === '*' && !isNameShadowedAt(ns, ns.text, 'import')) {
          const nextFile = mod.resolve(imp.specifier)
          if (isLockedStatelessErrorClass(nextFile, imp.specifier, base.name.text)
            || (nextFile && runtimeSource.test(nextFile) && isKnownImmutableClassExport(nextFile, base.name.text, side, seen))) {
            continue
          }
        }
      }
      ok = false
      break
    }
    if (name) seen.delete(`${side}:${mod.parsed.file.fileName}::local:${name}`)
    return ok
  }

  function isKnownImmutableClassExport(
    targetFile: string,
    exportName: string,
    side: 'head' | 'base',
    seen = new Set<string>(),
  ): boolean {
    if (!runtimeSource.test(targetFile) || exportName === '*') return false
    const key = `${side}:${targetFile}::${exportName}`
    if (immutableClassExportCache.has(key)) return immutableClassExportCache.get(key)!
    if (seen.has(key)) return false
    seen.add(key)
    let ok = false
    const mod = readModuleForSide(targetFile, side)
    if (mod && mod.parsed.headerUnresolved.length === 0) {
      const exp = mod.parsed.exports.get(exportName)
      if (exp) {
        if (exp.kind === 'reexport') {
          const nextFile = mod.resolve(exp.specifier)
          ok = isLockedStatelessErrorClass(nextFile, exp.specifier, exp.imported)
            || Boolean(nextFile && isKnownImmutableClassExport(nextFile, exp.imported, side, seen))
        } else if (exp.names.length === 1 && !mod.parsed.localDecls.has(exp.names[0]!)) {
          const imp = mod.parsed.imports.get(exp.names[0]!)
          const nextFile = imp ? mod.resolve(imp.specifier) : undefined
          ok = Boolean(imp && (isLockedStatelessErrorClass(nextFile, imp.specifier, imp.imported)
            || (nextFile && isKnownImmutableClassExport(nextFile, imp.imported, side, seen))))
        } else {
          const decls = exp.names.length ? exp.names.flatMap(name => mod.parsed.localDecls.get(name) ?? []) : [exp.node]
          if (decls.length === 1) {
            const decl = decls[0]!
            if (ts.isClassDeclaration(decl)) {
              ok = isImmutableClassDeclInMod(decl, mod, side, seen)
            } else if (ts.isExportAssignment(decl)) {
              const expr = unwrapExpression(decl.expression)
              if (ts.isIdentifier(expr)) {
                const locals = mod.parsed.localDecls.get(expr.text)
                if (locals?.length === 1 && ts.isClassDeclaration(locals[0]!)) {
                  ok = isImmutableClassDeclInMod(locals[0]!, mod, side, seen)
                } else {
                  const imp = mod.parsed.imports.get(expr.text)
                  const nextFile = imp ? mod.resolve(imp.specifier) : undefined
                  ok = Boolean(imp && (isLockedStatelessErrorClass(nextFile, imp.specifier, imp.imported)
                    || (nextFile && isKnownImmutableClassExport(nextFile, imp.imported, side, seen))))
                }
              }
            }
          }
        }
      }
    }
    seen.delete(key)
    if (seen.size === 0) immutableClassExportCache.set(key, ok)
    return ok
  }

  const primitiveExportCache = new Map<string, boolean>()
  function isKnownPrimitiveExport(
    targetFile: string,
    exportName: string,
    side: 'head' | 'base',
    seen = new Set<string>(),
  ): boolean {
    if (exportName === '*' || !runtimeSource.test(targetFile)) return false
    const key = `${side}:${targetFile}::${exportName}`
    if (primitiveExportCache.has(key)) return primitiveExportCache.get(key)!
    if (seen.has(key)) return false
    seen.add(key)
    const mod = readModuleForSide(targetFile, side)
    let ok = false
    if (mod && mod.parsed.headerUnresolved.length === 0) {
      const checkExprInMod = (expr: ts.Expression, localSeen = new Set<string>()): boolean =>
        isPurePrimitiveConstExpr(expr, (ident) => {
          const imp = mod.parsed.imports.get(ident.text)
          if (imp) {
            if (imp.imported === '*' || isNameShadowedAt(ident, ident.text, 'import')) return false
            const nextFile = mod.resolve(imp.specifier)
            return Boolean(nextFile && isKnownPrimitiveExport(nextFile, imp.imported, side, seen))
          }
          if (isNameShadowedAt(ident, ident.text, 'top-level-local') || localSeen.has(ident.text)) return false
          const local = resolveModuleLocalConst(mod, ident.text)
          if (!local) return false
          localSeen.add(ident.text)
          const localOk = checkExprInMod(local.init, localSeen)
          localSeen.delete(ident.text)
          return localOk
        })
      const exp = mod.parsed.exports.get(exportName)
      if (exp) {
        if (exp.kind === 'reexport') {
          const nextFile = mod.resolve(exp.specifier)
          ok = Boolean(nextFile && isKnownPrimitiveExport(nextFile, exp.imported, side, seen))
        } else if (exp.names.length === 1 && !mod.parsed.localDecls.has(exp.names[0]!)) {
          const imp = mod.parsed.imports.get(exp.names[0]!)
          const nextFile = imp ? mod.resolve(imp.specifier) : undefined
          ok = Boolean(imp && imp.imported !== '*' && nextFile && isKnownPrimitiveExport(nextFile, imp.imported, side, seen))
        } else if (exp.names.length === 1) {
          const local = resolveModuleLocalConst(mod, exp.names[0]!)
          ok = Boolean(local && checkExprInMod(local.init))
        } else if (exp.names.length === 0 && ts.isExportAssignment(exp.node)) {
          ok = checkExprInMod(exp.node.expression)
        }
      }
    }
    seen.delete(key)
    if (seen.size === 0) primitiveExportCache.set(key, ok)
    return ok
  }

  const immutableOrFunctionExportCache = new Map<string, boolean>()
  function isKnownImmutableOrFunctionExport(
    targetFile: string,
    exportName: string,
    seen = new Set<string>(),
    side: 'head' | 'base' = 'head',
  ): boolean {
    if (targetFile === 'npm:locked' || /^convex\/_generated\//u.test(targetFile)) return true
    if (exportName === '*') return false
    if (provedBuilderEdge({ file: targetFile, symbol: exportName })) return true
    if (!runtimeSource.test(targetFile)) return false
    const key = `${side}:${targetFile}::${exportName}`
    if (immutableOrFunctionExportCache.has(key)) return immutableOrFunctionExportCache.get(key)!
    if (seen.has(key)) return false
    seen.add(key)
    const finish = (ok: boolean): boolean => {
      seen.delete(key)
      if (seen.size === 0) immutableOrFunctionExportCache.set(key, ok)
      return ok
    }
    const mod = readModuleForSide(targetFile, side)
    if (!mod) return finish(false)
    if (targetFile === CAPABILITY_MANIFEST_PATH && exportName === 'LEARN_MEASUREMENT_CAPABILITIES') {
      return finish(isVerifiedCapabilityManifestConst(mod))
    }
    const exp = mod.parsed.exports.get(exportName)
    if (!exp) return finish(false)
    if (exp.kind === 'reexport') {
      const nextFile = mod.resolve(exp.specifier)
      return finish(Boolean(nextFile && isKnownImmutableOrFunctionExport(nextFile, exp.imported, seen, side)))
    }
    const checkPure = (child: ts.Expression) => isPureModuleInitExpr(child, mod, side, false, 1)
    const validatorRoot = makeValidatorValueRoot(mod, side, false, 1)
    const isPrimitiveInMod = (expr: ts.Expression, localSeen = new Set<string>()): boolean =>
      isPurePrimitiveConstExpr(expr, (ident) => {
        const imp = mod.parsed.imports.get(ident.text)
        if (imp) {
          if (imp.imported === '*' || isNameShadowedAt(ident, ident.text, 'import')) return false
          const nextFile = mod.resolve(imp.specifier)
          return Boolean(nextFile && isKnownPrimitiveExport(nextFile, imp.imported, side))
        }
        if (isNameShadowedAt(ident, ident.text, 'top-level-local') || localSeen.has(ident.text)) return false
        const local = resolveModuleLocalConst(mod, ident.text)
        if (!local) return false
        localSeen.add(ident.text)
        const ok = isPrimitiveInMod(local.init, localSeen)
        localSeen.delete(ident.text)
        return ok
      })
    const isDeeplyImmutableExportExpr = (node: ts.Expression): boolean => {
      const expr = unwrapExpression(node)
      if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) || primitive(expr) || isPrimitiveInMod(expr)) return true
      if (ts.isCallExpression(expr)) {
        if (isPureValidatorChain(expr, checkPure, mod.parsed.imports, validatorRoot)) return true
        const callee = unwrapExpression(expr.expression)
        if (ts.isIdentifier(callee)) {
          const imp = mod.parsed.imports.get(callee.text)
          if (imp) {
            return !isNameShadowedAt(callee, callee.text, 'import')
              && imp.specifier === 'convex/server' && imp.imported === 'makeFunctionReference'
              && expr.arguments.every(arg => checkCallArg(arg, checkPure))
          }
          if (callee.text === 'Symbol' && !isNameShadowedAt(callee, 'Symbol', 'global')) {
            return expr.arguments.every(arg => checkCallArg(arg, checkPure))
          }
          if (!isNameShadowedAt(callee, callee.text, 'top-level-local')
            && isPureValidatorHelperForSide(targetFile, callee.text, side, false)
            && expr.arguments.every(arg => checkCallArg(arg, checkPure))) {
            return true
          }
        }
        if (ts.isPropertyAccessExpression(callee)) {
          const root = unwrapExpression(callee.expression)
          if (ts.isIdentifier(root) && root.text === 'Object' && callee.name.text === 'freeze'
            && !isNameShadowedAt(root, 'Object', 'global') && expr.arguments.length === 1) {
            const arg = unwrapExpression(expr.arguments[0]!)
            if (ts.isObjectLiteralExpression(arg)) {
              return arg.properties.every(prop =>
                (ts.isPropertyAssignment(prop) && isDeeplyImmutableExportExpr(prop.initializer))
                || ts.isMethodDeclaration(prop))
            }
            if (ts.isArrayLiteralExpression(arg)) {
              return arg.elements.every(el => !ts.isSpreadElement(el) && isDeeplyImmutableExportExpr(el))
            }
          }
        }
      }
      return false
    }
    const resolveLocalConst = (name: string) => resolveModuleLocalConst(mod, name)
    const isImmutableDecl = (decl: ts.Node): boolean => {
      if (ts.isFunctionDeclaration(decl)) {
        return !decl.name || !isNameMutatedInSubtree(mod.parsed.file, decl.name.text)
      }
      if (ts.isClassDeclaration(decl)) {
        return isImmutableClassDeclInMod(decl, mod, side, new Set([`${side}:${targetFile}::${exportName}`]))
      }
      if (ts.isExportAssignment(decl)) {
        const expr = unwrapExpression(decl.expression)
        if (isDeeplyImmutableExportExpr(expr)) return true
        if (ts.isIdentifier(expr)) {
          const local = mod.parsed.localDecls.get(expr.text)
          if (local?.length) return local.every(isImmutableDecl)
          const imp = mod.parsed.imports.get(expr.text)
          if (imp) {
            const nextFile = mod.resolve(imp.specifier)
            return Boolean(nextFile && isKnownImmutableOrFunctionExport(nextFile, imp.imported, seen, side))
          }
        }
        return false
      }
      if (ts.isVariableDeclaration(decl)) {
        const isConst = Boolean(decl.parent && ts.isVariableDeclarationList(decl.parent)
          && (decl.parent.flags & NF.Const) !== 0)
        if (!isConst || !decl.initializer) return false
        if (isDeeplyImmutableExportExpr(decl.initializer)) return true
        if (ts.isIdentifier(decl.name)
          && isStaticConvexValidatorObject(
            decl.initializer,
            checkPure,
            mod.parsed.imports,
            mod.parsed.file,
            resolveLocalConst,
            undefined,
            0,
            name => isPureValidatorHelperForSide(targetFile, name, side, true),
            binding => {
              const nextFile = mod.resolve(binding.specifier)
              return Boolean(nextFile && runtimeSource.test(nextFile) && isKnownValidatorExport(nextFile, binding.imported, side, true))
            },
          )
          && !isBindingPotentiallyMutated(mod.parsed.file, decl.name.text, decl, true, mod.parsed.imports)) {
          return true
        }
        return false
      }
      return false
    }
    if (exp.names.length === 1 && !mod.parsed.localDecls.has(exp.names[0]!)) {
      const imp = mod.parsed.imports.get(exp.names[0]!)
      if (imp) {
        const nextFile = mod.resolve(imp.specifier)
        return finish(Boolean(nextFile && isKnownImmutableOrFunctionExport(nextFile, imp.imported, seen, side)))
      }
    }
    const decls = exp.names.length ? exp.names.flatMap(name => mod.parsed.localDecls.get(name) ?? []) : [exp.node]
    if (!decls.length) return finish(false)
    return finish(decls.every(isImmutableDecl))
  }

  const moduleLoadPureCache = new Map<string, boolean>()
  function readModuleForSide(file: string, side: 'head' | 'base') {
    return side === 'head' ? readModuleForAnalysis(file) : baseLookup.readModule(file)
  }

  const pureHelperBodyCache = new WeakMap<ts.FunctionLikeDeclarationBase, Map<string, boolean>>()

  function isPureHelperBody(
    fn: ts.FunctionLikeDeclarationBase,
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
    side: 'head' | 'base',
    allowContainers: boolean,
    depth: number,
  ): boolean {
    if (!fn.body) return false
    const key = `${side}:${allowContainers ? '1' : '0'}:${depth}`
    let byKey = pureHelperBodyCache.get(fn)
    if (byKey?.has(key)) return byKey.get(key)!
    const compute = (): boolean => {
      if (!fn.body) return false
      const check = (expr: ts.Expression): boolean => isPureModuleInitExpr(expr, mod, side, allowContainers, depth + 1)
      if (!fn.parameters.every(param => isPureBindingName(param.name, check) && (!param.initializer || check(param.initializer)))) {
        return false
      }
      if (!ts.isBlock(fn.body)) return check(fn.body)
      let hasReturn = false
      for (const stmt of fn.body.statements) {
        if (ts.isReturnStatement(stmt)) {
          hasReturn = true
          if (stmt.expression && !check(stmt.expression)) return false
        } else if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & NF.Const) !== 0) {
          if (!stmt.declarationList.declarations.every(decl =>
            isPureBindingName(decl.name, check) && (!decl.initializer || check(decl.initializer)))) {
            return false
          }
        } else {
          return false
        }
      }
      return hasReturn
    }
    const ok = compute()
    if (!byKey) {
      byKey = new Map()
      pureHelperBodyCache.set(fn, byKey)
    }
    byKey.set(key, ok)
    return ok
  }

  function resolveFunctionDeclForSide(
    file: string,
    exportName: string,
    side: 'head' | 'base',
    seen = new Set<string>(),
  ): { fn: ts.FunctionLikeDeclarationBase, mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined } } | undefined {
    const key = `${side}:${file}::${exportName}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const mod = readModuleForSide(file, side)
    if (!mod || mod.parsed.headerUnresolved.length > 0) return undefined
    const exp = mod.parsed.exports.get(exportName)
    if (!exp) return undefined
    if (exp.kind === 'reexport') {
      const nextFile = mod.resolve(exp.specifier)
      return nextFile && runtimeSource.test(nextFile) ? resolveFunctionDeclForSide(nextFile, exp.imported, side, seen) : undefined
    }
    if (exp.names.length === 1 && !mod.parsed.localDecls.has(exp.names[0]!)) {
      const imp = mod.parsed.imports.get(exp.names[0]!)
      if (imp) {
        const nextFile = mod.resolve(imp.specifier)
        return nextFile && runtimeSource.test(nextFile) ? resolveFunctionDeclForSide(nextFile, imp.imported, side, seen) : undefined
      }
    }
    const rawDecls = exp.names.length ? exp.names.flatMap(name => mod.parsed.localDecls.get(name) ?? []) : [exp.node]
    const decls = rawDecls.filter(d => !ts.isFunctionDeclaration(d) || Boolean(d.body))
    if (decls.length !== 1) return undefined
    const decl = decls[0]!
    if (ts.isFunctionDeclaration(decl) && decl.body) return { fn: decl, mod }
    if (ts.isVariableDeclaration(decl) && decl.initializer
      && decl.parent && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0) {
      const init = unwrapExpression(decl.initializer)
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return { fn: init, mod }
    }
    return undefined
  }

  function isPureModuleInitExpr(
    node: ts.Expression,
    mod: { parsed: ParsedModule, resolve: (specifier: string) => string | undefined },
    side: 'head' | 'base',
    allowContainers: boolean,
    depth = 0,
  ): boolean {
    const expr = unwrapExpression(node)
    if (ts.isStringLiteralLike(expr) || ts.isNumericLiteral(expr) || ts.isBigIntLiteral(expr)
      || ts.isRegularExpressionLiteral(expr) || ts.isIdentifier(expr)
      || expr.kind === SK.TrueKeyword || expr.kind === SK.FalseKeyword
      || expr.kind === SK.NullKeyword || expr.kind === SK.UndefinedKeyword
      || ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
      return true
    }
    const check = (child: ts.Expression) => isPureModuleInitExpr(child, mod, side, allowContainers, depth)
    const isVerifiedImportedTarget = (specifier: string, imported: string): boolean => {
      const targetFile = mod.resolve(specifier)
      if (targetFile === generatedServer && (builderKinds.has(imported) || imported === 'httpAction')) return true
      if (targetFile === 'npm:locked') {
        if (specifier === 'convex/server' && imported === 'makeFunctionReference') return true
        if (specifier === '@convex-dev/better-auth' && imported === 'createClient') return true
        if (specifier === 'h3' && imported === 'defineEventHandler') return true
        return false
      }
      if (targetFile && provedBuilderEdge({ file: targetFile, symbol: imported })) return true
      if (depth < 3 && targetFile && runtimeSource.test(targetFile)) {
        const resolvedFn = resolveFunctionDeclForSide(targetFile, imported, side)
        if (resolvedFn && isPureHelperBody(resolvedFn.fn, resolvedFn.mod, side, allowContainers, depth)) return true
      }
      return false
    }
    if (ts.isClassExpression(expr)) return isPureClassLike(expr, check)
    if (ts.isPrefixUnaryExpression(expr)) {
      return expr.operator !== SK.PlusPlusToken && expr.operator !== SK.MinusMinusToken && check(expr.operand)
    }
    if (ts.isBinaryExpression(expr)) {
      return !isAssignmentOperator(expr.operatorToken.kind) && check(expr.left) && check(expr.right)
    }
    if (ts.isConditionalExpression(expr)) return check(expr.condition) && check(expr.whenTrue) && check(expr.whenFalse)
    if (ts.isTemplateExpression(expr)) return expr.templateSpans.every(span => check(span.expression))
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.every(el => ts.isSpreadElement(el) ? check(el.expression) : check(el))
    }
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.every((prop) => {
        if (prop.name && ts.isComputedPropertyName(prop.name) && !check(prop.name.expression)) return false
        if (ts.isPropertyAssignment(prop)) return check(prop.initializer)
        if (ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop) || ts.isAccessor(prop)) return true
        if (ts.isSpreadAssignment(prop)) return check(prop.expression)
        return false
      })
    }
    if (ts.isPropertyAccessExpression(expr)) return check(expr.expression)
    if (ts.isElementAccessExpression(expr)) return check(expr.expression) && check(expr.argumentExpression)
    if (ts.isNewExpression(expr)) {
      return allowContainers && ts.isIdentifier(expr.expression) && pureConstructors.has(expr.expression.text)
        && !isNameShadowedAt(expr.expression, expr.expression.text, 'global')
        && (expr.arguments ?? []).every(arg => checkCallArg(arg, check))
    }
    if (ts.isCallExpression(expr)) {
      if (isPureValidatorChain(expr, check, mod.parsed.imports, makeValidatorValueRoot(mod, side, allowContainers, depth))) return true
      if (isPureSchemaChain(expr, check, mod.parsed.imports)) return true
      const callee = unwrapExpression(expr.expression)
      if (ts.isIdentifier(callee)) {
        if (!expr.arguments.every(arg => checkCallArg(arg, check))) return false
        const imp = mod.parsed.imports.get(callee.text)
        if (imp) {
          if (imp.imported === '*' || isNameShadowedAt(callee, callee.text, 'import')) return false
          return isVerifiedImportedTarget(imp.specifier, imp.imported)
        }
        const locals = mod.parsed.localDecls.get(callee.text)
        if (locals?.length) {
          if (depth < 3 && !isNameShadowedAt(callee, callee.text, 'top-level-local')) {
            const impls = locals.filter(d => !ts.isFunctionDeclaration(d) || Boolean(d.body))
            if (impls.length === 1) {
              const decl = impls[0]!
              const fn = ts.isFunctionDeclaration(decl) && decl.body
                ? decl
                : ts.isVariableDeclaration(decl) && decl.initializer && decl.parent
                  && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0
                  ? (() => {
                      const init = unwrapExpression(decl.initializer)
                      return ts.isArrowFunction(init) || ts.isFunctionExpression(init) ? init : undefined
                    })()
                  : undefined
              if (fn && isPureHelperBody(fn, mod, side, allowContainers, depth)) return true
            }
          }
          return false
        }
        if (callee.text === 'Symbol' && !isNameShadowedAt(callee, 'Symbol', 'global')) return true
        if (callee.text === 'defineEventHandler' && mod.parsed.file.fileName.startsWith('server/')
          && !isNameShadowedAt(callee, 'defineEventHandler', 'global')) {
          return true
        }
        return false
      }
      if (ts.isPropertyAccessExpression(callee)) {
        if (isPurePropertyMethodCall(expr, callee, check)) return true
        const obj = unwrapExpression(callee.expression)
        if (ts.isIdentifier(obj)) {
          const imp = mod.parsed.imports.get(obj.text)
          if (imp?.imported === '*' && !isNameShadowedAt(obj, obj.text, 'import')
            && expr.arguments.every(arg => checkCallArg(arg, check))) {
            return isVerifiedImportedTarget(imp.specifier, callee.name.text)
          }
        }
      }
    }
    return false
  }

  function hasAllProvedBuilders(file: string): boolean {
    const status = provedModules.get(file)
    if (!status) return false
    const builderNames = Object.keys(status.builders)
    const routeWrapperNames = status.routeWrappers ?? []
    if (!builderNames.length && !routeWrapperNames.length) return false
    return builderNames.every(name => status.proved.has(name))
      && routeWrapperNames.every(name => status.proved.has(name))
  }

  function isModuleLoadPure(
    specifier: string,
    resolved: string | undefined,
    side: 'head' | 'base',
    stack = new Set<string>(),
  ): boolean {
    if (!resolved) return false
    if (resolved === 'npm:locked') return builtin.has(specifier) || pureLockedSpecifiers.has(specifier)
    if (/^convex\/_generated\//u.test(resolved) || resolved.endsWith('.json')) return true
    if (hasAllProvedBuilders(resolved)) return true
    if (!runtimeSource.test(resolved)) return false
    const cacheKey = `${side}:${resolved}`
    if (moduleLoadPureCache.has(cacheKey)) return moduleLoadPureCache.get(cacheKey)!
    if (stack.has(cacheKey)) return false
    stack.add(cacheKey)
    const mod = readModuleForSide(resolved, side)
    let pure = Boolean(mod && mod.parsed.headerUnresolved.length === 0)
    if (pure && mod) {
      for (const stmt of mod.parsed.file.statements) {
        if (ts.isImportDeclaration(stmt)) {
          if (stmt.importClause?.isTypeOnly) continue
          if (!stmt.importClause || !ts.isStringLiteral(stmt.moduleSpecifier)) {
            pure = false
            break
          }
          const nextSpec = stmt.moduleSpecifier.text
          const nextResolved = mod.resolve(nextSpec)
          if (!isModuleLoadPure(nextSpec, nextResolved, side, stack)) {
            pure = false
            break
          }
          continue
        }
        if (ts.isExportDeclaration(stmt)) {
          if (stmt.isTypeOnly) continue
          if (stmt.moduleSpecifier) {
            if (!ts.isStringLiteral(stmt.moduleSpecifier)) {
              pure = false
              break
            }
            const nextSpec = stmt.moduleSpecifier.text
            const nextResolved = mod.resolve(nextSpec)
            if (!isModuleLoadPure(nextSpec, nextResolved, side, stack)) {
              pure = false
              break
            }
          }
          continue
        }
        if (ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)
          || ts.isEmptyStatement(stmt) || ts.isFunctionDeclaration(stmt)) {
          continue
        }
        if (ts.isClassDeclaration(stmt)) {
          if (!isPureClassLike(stmt, expr => isPureModuleInitExpr(expr, mod, side, true))) {
            pure = false
            break
          }
          continue
        }
        if (ts.isEnumDeclaration(stmt)) {
          if (!stmt.members.every(m => !m.initializer || isPureModuleInitExpr(m.initializer, mod, side, true))) {
            pure = false
            break
          }
          continue
        }
        if (ts.isExportAssignment(stmt)) {
          if (!isPureModuleInitExpr(stmt.expression, mod, side, true)) {
            pure = false
            break
          }
          continue
        }
        if (ts.isVariableStatement(stmt)) {
          const checkInit = (expr: ts.Expression) => isPureModuleInitExpr(expr, mod, side, true)
          if (!stmt.declarationList.declarations.every(decl =>
            isPureBindingName(decl.name, checkInit) && (!decl.initializer || checkInit(decl.initializer)))) {
            pure = false
            break
          }
          continue
        }
        pure = false
        break
      }
    }
    stack.delete(cacheKey)
    if (stack.size === 0) moduleLoadPureCache.set(cacheKey, pure)
    return pure
  }

  type FileChange = { whole?: string, changed: Map<string, string>, imports: Map<string, string>, exports: Map<string, string | null> }

  // Per-function change detection: an entry changes when its own declaration,
  // an in-file symbol it reaches, a rebound import, or shared mutable state differs.
  function fileChange(file: string): FileChange {
    const path = resolve(root, file)
    const whole = (reason: string): FileChange => ({ whole: reason, changed: new Map(), imports: new Map(), exports: new Map() })
    const before = baseSource && runtimeSource.test(file) && existsSync(path) ? baseSource(file) : undefined
    if (before === undefined) return whole(file)
    const target = (specifier: string) => {
      const found = resolveDependency(file, path, specifier)
      return !found || found === 'npm:locked' ? `module:${specifier}` : found
    }
    const baseParsed = parseEmitted(file, before)
    const headParsed = parseEmitted(file, readFileSync(path, 'utf8'))
    if (!baseParsed || !headParsed) return whole(file)
    const convexExports = (map: ReadonlyMap<string, Registration>) => new Set(
      [...map.values()]
        .filter(entry => entry.kind === 'convex' && entry.source === file)
        .map(entry => entryExportSymbol(entry)),
    )
    const headConvexExports = convexExports(registrations)
    const baseConvexExports = baseRegistrations ? convexExports(baseRegistrations) : undefined
    const usedBuilders = new Set<string>()
    const makeBuilder = (side: 'head' | 'base') => (local: string, binding: { specifier: string, imported: string }, exportedName?: string) => {
      const resolved = resolveDependency(file, path, binding.specifier)
      if (!resolved) return false
      let ok = false
      if (resolved === generatedServer) ok = builderKinds.has(binding.imported)
      else if (provedBuilderEdge({ file: resolved, symbol: binding.imported })) ok = true
      else if (provedModules.get(resolved)?.builders[binding.imported]) {
        const resolvedFn = resolveFunctionDeclForSide(resolved, binding.imported, side)
        ok = Boolean(resolvedFn && isPureHelperBody(resolvedFn.fn, resolvedFn.mod, side, false, 0))
      } else if (exportedName && baseConvexExports?.has(exportedName) && headConvexExports.has(exportedName)
        && (resolved === 'npm:locked' || !allChanges.has(resolved))) {
        const was = baseParsed.bindings.get(local)
        const now = headParsed.bindings.get(local)
        ok = Boolean(was && now
          && resolveDependency(file, path, was.specifier) === resolved
          && resolveDependency(file, path, now.specifier) === resolved
          && was.imported === binding.imported
          && now.imported === binding.imported)
      }
      if (ok) usedBuilders.add(`${local}\u0000${resolved}\u0000${binding.imported}`)
      return ok
    }
    const makePureFactory = (side: 'head' | 'base') => (_local: string, binding: { specifier: string, imported: string }) => {
      const resolved = resolveDependency(file, path, binding.specifier)
      if (!resolved) return false
      if (resolved === 'npm:locked') return binding.specifier === 'convex/server' && binding.imported === 'makeFunctionReference'
      if (resolved === generatedServer && builderKinds.has(binding.imported)) return true
      if (provedBuilderEdge({ file: resolved, symbol: binding.imported })) return true
      if (!runtimeSource.test(resolved)) return false
      const resolvedFn = resolveFunctionDeclForSide(resolved, binding.imported, side)
      return Boolean(resolvedFn && isPureHelperBody(resolvedFn.fn, resolvedFn.mod, side, false, 0))
    }
    const verifiedRegistrationFactories = new Set(['defineTeachingRead', 'defineTeachingMutation', 'budgetLearnMutation'])
    const makeReadOnlyCallee = (
      pureFactoryCheck: (local: string, binding: { specifier: string, imported: string }) => boolean,
    ) => (callee: ts.Identifier, binding: { specifier: string, imported: string } | undefined): boolean => {
      const name = callee.text
      if (binding) {
        if (isNameShadowedAt(callee, name, 'import')) return false
        const resolved = resolveDependency(file, path, binding.specifier)
        if (!resolved) return false
        if (resolved === generatedServer && (builderKinds.has(binding.imported) || binding.imported === 'httpAction')) return true
        if (provedBuilderEdge({ file: resolved, symbol: binding.imported })) return true
        if (provedRouteWrapperEdge({ file: resolved, symbol: binding.imported })) return true
        if (resolved === 'npm:locked' && binding.specifier === 'h3' && binding.imported === 'defineEventHandler') return true
        if (verifiedRegistrationFactories.has(binding.imported) && pureFactoryCheck(name, binding)) return true
        return false
      }
      return file.startsWith('server/')
        && name === 'defineEventHandler'
        && !isNameShadowedAt(callee, 'defineEventHandler', 'global')
    }
    const isConvexExport = (name: string) => headConvexExports.has(name) || Boolean(baseConvexExports?.has(name))
    const basePureFactory = makePureFactory('base')
    const headPureFactory = makePureFactory('head')
    const makeLocalValidatorHelper = (side: 'head' | 'base') => (name: string, convexOnly = false) =>
      isPureValidatorHelperForSide(file, name, side, convexOnly)
    const makeAnchoredImmutableConst = (side: 'head' | 'base') => (name: string) => {
      if (file !== CAPABILITY_MANIFEST_PATH || name !== 'LEARN_MEASUREMENT_CAPABILITIES') return false
      const mod = readModuleForSide(file, side)
      return Boolean(mod && isVerifiedCapabilityManifestConst(mod))
    }
    const makeImportedValidator = (side: 'head' | 'base') => (binding: { specifier: string, imported: string }, convexOnly = false) => {
      const resolved = resolveDependency(file, path, binding.specifier)
      return Boolean(resolved && runtimeSource.test(resolved) && isKnownValidatorExport(resolved, binding.imported, side, convexOnly))
    }
    const makeImportedValidatorHelper = (side: 'head' | 'base') => (binding: { specifier: string, imported: string }, convexOnly = false) => {
      const resolved = resolveDependency(file, path, binding.specifier)
      return Boolean(resolved && runtimeSource.test(resolved) && isKnownValidatorHelperExport(resolved, binding.imported, side, convexOnly))
    }
    const makeImportedImmutableClass = (side: 'head' | 'base') => (binding: { specifier: string, imported: string }) => {
      const resolved = resolveDependency(file, path, binding.specifier)
      if (isLockedStatelessErrorClass(resolved, binding.specifier, binding.imported)) return true
      return Boolean(resolved && runtimeSource.test(resolved) && isKnownImmutableClassExport(resolved, binding.imported, side))
    }
    const makeImportedPrimitive = (side: 'head' | 'base') => (binding: { specifier: string, imported: string }) => {
      const resolved = resolveDependency(file, path, binding.specifier)
      return Boolean(resolved && runtimeSource.test(resolved) && isKnownPrimitiveExport(resolved, binding.imported, side))
    }
    const base = emittedModule(
      baseParsed,
      makeBuilder('base'),
      basePureFactory,
      isConvexExport,
      makeReadOnlyCallee(basePureFactory),
      makeLocalValidatorHelper('base'),
      makeAnchoredImmutableConst('base'),
      makeImportedValidator('base'),
      makeImportedValidatorHelper('base'),
      makeImportedImmutableClass('base'),
      makeImportedPrimitive('base'),
    )
    const head = emittedModule(
      headParsed,
      makeBuilder('head'),
      headPureFactory,
      isConvexExport,
      makeReadOnlyCallee(headPureFactory),
      makeLocalValidatorHelper('head'),
      makeAnchoredImmutableConst('head'),
      makeImportedValidator('head'),
      makeImportedValidatorHelper('head'),
      makeImportedImmutableClass('head'),
      makeImportedPrimitive('head'),
    )
    if (!base || !head) return whole(file)
    if (base.wildcard || head.wildcard) return whole(`${file} (export * re-export)`)
    const evaluation = (module: EmittedModule, side: 'head' | 'base') => {
      const seenOrder = new Set<string>()
      const ordered: string[] = []
      for (const spec of module.order) {
        const resolved = resolveDependency(file, path, spec)
        const key = !resolved || resolved === 'npm:locked' ? `module:${spec}` : resolved
        if (seenOrder.has(key)) continue
        seenOrder.add(key)
        if (key === generatedServer || hasAllProvedBuilders(key)) continue
        if (isModuleLoadPure(spec, resolved, side)) continue
        ordered.push(key)
      }
      return ordered
    }
    if (!isDeepStrictEqual(base.sideEffects, head.sideEffects) || !isDeepStrictEqual(evaluation(base, 'base'), evaluation(head, 'head'))) {
      return whole(`${file} (module evaluation order changed)`)
    }
    if (!isDeepStrictEqual(base.state.map(unit => unit.text), head.state.map(unit => unit.text))) {
      return whole(`${file} (top-level statement changed)`)
    }
    const imports = new Map<string, string>()
    for (const local of new Set([...base.bindings.keys(), ...head.bindings.keys()])) {
      const was = base.bindings.get(local), now = head.bindings.get(local)
      if (was && now && target(was.specifier) === target(now.specifier) && was.imported === now.imported) continue
      const status = was && now ? provedModules.get(target(now.specifier)) : undefined
      if (status && target(was!.specifier) === generatedServer && status.builders[now!.imported] === was!.imported) {
        if (!status.proved.has(now!.imported)) imports.set(local, `${file} (builder ${now!.imported} from ${status.module}: ${gapFor(status, now!.imported)})`)
        continue
      }
      imports.set(local, `${file} (import ${local} changed)`)
    }
    const changed = new Map<string, string>()
    for (const name of new Set([...base.functions.keys(), ...head.functions.keys()])) {
      if (base.functions.get(name)?.text !== head.functions.get(name)?.text) changed.set(name, `${file}#${name}`)
    }
    const localMutableState = new Set([
      ...head.state.filter(unit => unit.mutable).flatMap(unit => unit.names),
      ...[...head.functions.values()].filter(unit => unit.mutable).flatMap(unit => unit.names),
    ])
    type MutableSide = 'head' | 'base'
    type MutableImportInfo = {
      key: string
      side: MutableSide
      local: string
      directFile?: string
      originFile?: string
      originKey: string
      isNamespace: boolean
      nsFiles?: Set<string>
    }
    const mutableImports: MutableImportInfo[] = []
    const mutableByKey = new Map<string, MutableImportInfo>()
    for (const [side, bindings] of [['head', head.bindings], ['base', base.bindings]] as const) {
      for (const [local, binding] of bindings) {
        const resolved = resolveDependency(file, path, binding.specifier)
        if (resolved && usedBuilders.has(`${local}\u0000${resolved}\u0000${binding.imported}`)) continue
        if (!resolved || !isKnownImmutableOrFunctionExport(resolved, binding.imported, new Set(), side)) {
          const origin = resolved ? resolveExportOrigin(resolved, binding.imported) : undefined
          const isNamespace = binding.imported === '*' || origin?.exportName === '*'
          const nsRoot = isNamespace ? (origin?.file ?? resolved) : undefined
          const info: MutableImportInfo = {
            key: `${side}:${local}`,
            side,
            local,
            directFile: resolved,
            originFile: origin?.file,
            originKey: origin
              ? `${origin.file}::${origin.exportName}`
              : (resolved ? `${resolved}::${binding.imported}` : `unresolved:${binding.specifier}::${binding.imported}`),
            isNamespace,
            nsFiles: nsRoot ? namespaceFiles(nsRoot) : undefined,
          }
          mutableImports.push(info)
          mutableByKey.set(info.key, info)
        }
      }
    }
    const mutableAliases = new Map<string, Set<string>>()
    const linkMutable = (aKey: string, bKey: string) => {
      if (!mutableAliases.has(aKey)) mutableAliases.set(aKey, new Set())
      if (!mutableAliases.has(bKey)) mutableAliases.set(bKey, new Set())
      mutableAliases.get(aKey)!.add(bKey)
      mutableAliases.get(bKey)!.add(aKey)
    }
    const namespaceCovers = (ns: MutableImportInfo, other: MutableImportInfo) => {
      if (!ns.isNamespace || !ns.nsFiles?.size) return false
      if (other.isNamespace && other.nsFiles?.size) {
        for (const f of other.nsFiles) {
          if (ns.nsFiles.has(f)) return true
        }
        return false
      }
      return Boolean((other.directFile && ns.nsFiles.has(other.directFile))
        || (other.originFile && ns.nsFiles.has(other.originFile)))
    }
    for (let i = 0; i < mutableImports.length; i += 1) {
      const a = mutableImports[i]!
      for (let j = i + 1; j < mutableImports.length; j += 1) {
        const b = mutableImports[j]!
        if (a.originKey === b.originKey || namespaceCovers(a, b) || namespaceCovers(b, a)) {
          linkMutable(a.key, b.key)
        }
      }
    }
    const changedMutable = () => {
      const touched = new Map<string, string>()
      const visitedMutable = new Set<string>()
      const seen = new Set<string>()
      const pending = [...changed.entries()].map(([name, reason]) => ({ name, reason }))
      const markImportKey = (key: string, reason: string) => {
        if (visitedMutable.has(key)) return
        visitedMutable.add(key)
        const info = mutableByKey.get(key)
        if (info?.side === 'head' && !touched.has(info.local)) {
          touched.set(info.local, reason)
        }
        for (const aliasKey of mutableAliases.get(key) ?? []) {
          markImportKey(aliasKey, reason)
        }
      }
      while (pending.length) {
        const { name, reason } = pending.pop()!
        if (seen.has(name)) continue
        seen.add(name)
        for (const [side, unit] of [['head', head.functions.get(name)], ['base', base.functions.get(name)]] as const) {
          if (!unit) continue
          for (const ref of unit.refs) {
            if (localMutableState.has(ref) && !touched.has(ref)) touched.set(ref, reason)
            const importKey = `${side}:${ref}`
            if (mutableByKey.has(importKey)) markImportKey(importKey, reason)
            if (!seen.has(ref) && (head.functions.has(ref) || base.functions.has(ref))) pending.push({ name: ref, reason })
          }
        }
      }
      return touched
    }
    let touchedMutable = changedMutable()
    for (let grew = true; grew;) {
      grew = false
      for (const [name, unit] of head.functions) {
        if (changed.has(name)) continue
        for (const ref of unit.refs) {
          const reason = imports.get(ref) ?? (changed.has(ref) ? `${file}#${name} -> ${changed.get(ref)}` : undefined)
            ?? (touchedMutable.has(ref)
              ? `${file}#${name} (shares mutable ${ref} with a changed function)` : undefined)
          if (reason) {
            changed.set(name, reason)
            grew = true
            break
          }
        }
      }
      if (grew) touchedMutable = changedMutable()
    }
    for (const [ref, source] of touchedMutable) {
      if (!changed.has(ref) && [...head.exports.values()].includes(ref)) {
        changed.set(ref, `${file}#${ref} (mutable binding touched by changed ${source})`)
      }
    }
    for (const unit of head.state) {
      const ref = [...unit.refs].find(name => changed.has(name) || imports.has(name) || touchedMutable.has(name))
      if (ref) return whole(`${file} (top-level statement reaches changed ${ref})`)
    }
    return { changed, imports, exports: head.exports }
  }

  const fileChanges = new Map<string, FileChange>()
  function changedReason(file: string, symbol: string): string | undefined {
    if (!allChanges.has(file)) return
    if (!fileChanges.has(file)) fileChanges.set(file, fileChange(file))
    const change = fileChanges.get(file)!
    if (change.whole) return change.whole
    const any = change.changed.values().next().value ?? change.imports.values().next().value
    if (symbol === '*' || !change.exports.has(symbol)) return any && (symbol === '*' ? any : `${file} (no resolvable export ${symbol}; ${any})`)
    const local = change.exports.get(symbol)
    return local === null || local === undefined ? undefined : change.changed.get(local)
  }

  function readModuleForAnalysis(file: string): { parsed: ParsedModule, resolve: (specifier: string) => string | undefined } | undefined {
    const path = resolve(root, file)
    if (!existsSync(path)) return undefined
    let parsed = parsedModules.get(file)
    if (!parsed) {
      const source = injectedSources.get(file) ?? readFileSync(path, 'utf8')
      parsed = parseModule(file, source)
      parsedModules.set(file, parsed)
    }
    return { parsed, resolve: specifier => resolveDependency(file, path, specifier) }
  }

  let cachedCapabilityFlags: Readonly<Record<string, boolean>> | undefined | null = null
  function capabilityFlags(): Readonly<Record<string, boolean>> | undefined {
    if (cachedCapabilityFlags !== null) return cachedCapabilityFlags
    const mod = readModuleForAnalysis(CAPABILITY_MANIFEST_PATH)
    cachedCapabilityFlags = mod ? extractCapabilityFlagsFromParsed(mod.parsed) : undefined
    return cachedCapabilityFlags
  }

  let cachedTeachingDelivery: boolean | undefined | null = null
  function teachingDeliveryResult(): boolean | undefined {
    if (cachedTeachingDelivery !== null) return cachedTeachingDelivery
    const mod = readModuleForAnalysis(TEACHING_DELIVERY_PATH)
    cachedTeachingDelivery = mod ? extractTeachingDeliveryResult(mod.parsed, mod.resolve, capabilityFlags()) : undefined
    return cachedTeachingDelivery
  }

  let cachedTeachingEpochsEmpty: 'frozen' | 'unfrozen' | undefined | null = null
  function teachingEpochsEmpty(): 'frozen' | 'unfrozen' | undefined {
    if (cachedTeachingEpochsEmpty !== null) return cachedTeachingEpochsEmpty
    const mod = readModuleForAnalysis(TEACHING_EPOCH_REGISTRY_PATH)
    cachedTeachingEpochsEmpty = mod ? extractTeachingEpochsEmptyFromParsed(mod.parsed) : undefined
    return cachedTeachingEpochsEmpty
  }

  let cachedTeachingEpochFlagOff: boolean | undefined | null = null
  function teachingEpochFlagOff(): boolean | undefined {
    if (cachedTeachingEpochFlagOff !== null) return cachedTeachingEpochFlagOff
    const mod = readModuleForAnalysis(TEACHING_EPOCH_FLAG_PATH)
    cachedTeachingEpochFlagOff = mod ? extractTeachingEpochFlagOffFromParsed(mod.parsed) : undefined
    return cachedTeachingEpochFlagOff
  }

  const capabilityPredicateCache = new Map<string, boolean | undefined>()
  function capabilityPredicateResult(file: string, exportName: string): boolean | undefined {
    const key = `${file}::${exportName}`
    if (capabilityPredicateCache.has(key)) return capabilityPredicateCache.get(key)
    const mod = readModuleForAnalysis(file)
    const result = mod ? extractCapabilityPredicateResult(mod.parsed, exportName, mod.resolve, capabilityFlags()) : undefined
    capabilityPredicateCache.set(key, result)
    return result
  }

  const exportedTypeCache = new Map<string, Set<ReceiverRole>>()
  function resolveExportedType(file: string, exportName: string, seen = new Set<string>()): Set<ReceiverRole> {
    const cacheKey = `${file}::${exportName}`
    if (exportedTypeCache.has(cacheKey)) return exportedTypeCache.get(cacheKey)!
    if (seen.has(cacheKey)) return new Set()
    const isRoot = seen.size === 0
    seen.add(cacheKey)
    const roles = new Set<ReceiverRole>()
    const mod = readModuleForAnalysis(file)
    if (mod) {
      const { parsed, resolve: resolveInFile } = mod
      const resolveLocalType = (name: string): Set<ReceiverRole> | undefined => {
        const localKey = `${file}#type:${name}`
        if (seen.has(localKey)) return undefined
        seen.add(localKey)
        const out = new Set<ReceiverRole>()
        const localNode = parsed.typeAliasNodes.get(name)
        if (localNode) {
          unionInto(out, rolesFromTypeDecl(localNode, parsed.typeAliases, resolveLocalType))
        } else if (parsed.typeImports.has(name)) {
          const imp = parsed.typeImports.get(name)!
          const targetFile = resolveInFile(imp.specifier)
          if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
            unionInto(out, resolveExportedType(targetFile, imp.imported, seen))
          }
        }
        seen.delete(localKey)
        return out
      }
      const typeExp = parsed.typeExports.get(exportName)
      if (typeExp?.kind === 'local') {
        const out = resolveLocalType(typeExp.name)
        if (out) unionInto(roles, out)
      } else if (typeExp?.kind === 'reexport') {
        const targetFile = resolveInFile(typeExp.specifier)
        if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
          unionInto(roles, resolveExportedType(targetFile, typeExp.imported, seen))
        }
      } else if (!typeExp) {
        for (const specifier of parsed.typeWildcardReexports) {
          const targetFile = resolveInFile(specifier)
          if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
            unionInto(roles, resolveExportedType(targetFile, exportName, seen))
          }
        }
      }
    }
    seen.delete(cacheKey)
    if (isRoot) exportedTypeCache.set(cacheKey, roles)
    return roles
  }

  const exportedReturnCache = new Map<string, Set<ReceiverRole>>()
  function resolveExportedReturnRoles(file: string, exportName: string, seen = new Set<string>()): Set<ReceiverRole> {
    const cacheKey = `${file}::${exportName}`
    if (exportedReturnCache.has(cacheKey)) return exportedReturnCache.get(cacheKey)!
    if (seen.has(cacheKey)) return new Set()
    const isRoot = seen.size === 0
    seen.add(cacheKey)
    const roles = new Set<ReceiverRole>()
    const mod = readModuleForAnalysis(file)
    if (mod) {
      const { parsed, resolve: resolveInFile } = mod
      const exp = parsed.exports.get(exportName)
      if (exp?.kind === 'reexport') {
        const targetFile = resolveInFile(exp.specifier)
        if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
          unionInto(roles, resolveExportedReturnRoles(targetFile, exp.imported, seen))
        }
      } else if (exp?.kind === 'local') {
        const fn = extractExportedFunctionNode(parsed, exportName)
        if (fn) {
          const precomputed = parsed.localReturnRoles?.get(fn)
          if (precomputed) unionInto(roles, precomputed)
          const seenLocalTypes = new Set<string>()
          const resolveLocalType = (name: string): Set<ReceiverRole> | undefined => {
            if (seenLocalTypes.has(name)) return undefined
            seenLocalTypes.add(name)
            try {
              const localNode = parsed.typeAliasNodes.get(name)
              if (localNode) return rolesFromTypeDecl(localNode, parsed.typeAliases, resolveLocalType)
              const imp = parsed.typeImports.get(name)
              if (imp) {
                const targetFile = resolveInFile(imp.specifier)
                if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
                  return resolveExportedType(targetFile, imp.imported)
                }
              }
            } finally {
              seenLocalTypes.delete(name)
            }
          }
          const fnScope = createScope(undefined, fn)
          for (const tp of fn.typeParameters ?? []) {
            const constraintRoles = rolesFromTypeNode(tp.constraint, parsed.typeAliases, fnScope, resolveLocalType)
            if (constraintRoles.size) fnScope.typeParams.set(tp.name.text, constraintRoles)
          }
          for (const param of fn.parameters) {
            const pRoles = rolesFromTypeNode(param.type, parsed.typeAliases, fnScope, resolveLocalType)
            if (!param.type && ts.isIdentifier(param.name)) unionInto(pRoles, rolesFromAmbientName(param.name.text))
            if (ts.isIdentifier(param.name)) {
              fnScope.bindings.set(param.name.text, { roles: pRoles, isConstSymbol: false, isConst: false, mutated: false })
            }
          }
          unionInto(roles, rolesFromTypeNode(fn.type, parsed.typeAliases, fnScope, resolveLocalType))
          const inferSimpleProxyHandler = (
            handlerExpr: ts.Expression,
            targetRoles: Set<ReceiverRole>,
            scope: Scope,
            seenProxy: Set<ts.Node>,
          ): Set<ReceiverRole> => {
            const handlerRoles = new Set<ReceiverRole>()
            let current = unwrapExpression(handlerExpr)
            if (current.kind === SK.Identifier) {
              const bound = lookupBinding(scope, (current as ts.Identifier).text)
              if (bound?.info.isConst && !bound.info.mutated && bound.info.constInit) {
                current = unwrapExpression(bound.info.constInit)
              }
            }
            if (seenProxy.has(current) || current.kind !== SK.ObjectLiteralExpression) return handlerRoles
            seenProxy.add(current)
            for (const prop of (current as ts.ObjectLiteralExpression).properties) {
              let trapFn: ts.FunctionLikeDeclarationBase | undefined
              let propName: string | undefined
              if (prop.kind === SK.MethodDeclaration && TS.isIdentifier((prop as ts.MethodDeclaration).name)) {
                trapFn = prop as ts.MethodDeclaration
                propName = ((prop as ts.MethodDeclaration).name as ts.Identifier).text
              } else if (prop.kind === SK.PropertyAssignment && TS.isIdentifier((prop as ts.PropertyAssignment).name)) {
                const init = unwrapExpression((prop as ts.PropertyAssignment).initializer)
                if (init.kind === SK.ArrowFunction || init.kind === SK.FunctionExpression) {
                  trapFn = init as ts.FunctionLikeDeclarationBase
                  propName = ((prop as ts.PropertyAssignment).name as ts.Identifier).text
                } else if (init.kind === SK.Identifier) {
                  trapFn = lookupBinding(scope, (init as ts.Identifier).text)?.info.fnNode
                  propName = ((prop as ts.PropertyAssignment).name as ts.Identifier).text
                }
              } else if (prop.kind === SK.ShorthandPropertyAssignment && (prop as ts.ShorthandPropertyAssignment).name.text === 'get') {
                propName = 'get'
                trapFn = lookupBinding(scope, 'get')?.info.fnNode
              }
              if (!trapFn || propName !== 'get' || !trapFn.body) continue
              const trapScope = createScope(scope, trapFn)
              trapFn.parameters.forEach((param, index) => {
                if (ts.isIdentifier(param.name)) {
                  trapScope.bindings.set(param.name.text, {
                    roles: index === 0 ? new Set(targetRoles) : new Set(),
                    isConstSymbol: false,
                    isConst: false,
                    mutated: false,
                  })
                }
              })
              const scanTrap = (n: ts.Node, s: Scope) => {
                if (isTypeSyntaxNode(n)) return
                if (n.kind === SK.Block) {
                  const bs = createScope(s, n)
                  for (const stmt of (n as ts.Block).statements) scanTrap(stmt, bs)
                  return
                }
                if (n.kind === SK.VariableDeclaration) {
                  const d = n as ts.VariableDeclaration
                  const isConst = Boolean(d.parent && d.parent.kind === SK.VariableDeclarationList
                    && ((d.parent as ts.VariableDeclarationList).flags & NF.Const) !== 0)
                  const dRoles = rolesFromTypeNode(d.type, parsed.typeAliases, s, resolveLocalType)
                  if (d.initializer) {
                    scanTrap(d.initializer, s)
                    unionInto(dRoles, inferSimple(d.initializer, s, seenProxy))
                  }
                  if (ts.isIdentifier(d.name)) {
                    const init = d.initializer ? unwrapExpression(d.initializer) : undefined
                    const fnInit = init && (init.kind === SK.ArrowFunction || init.kind === SK.FunctionExpression)
                      ? init as ts.FunctionLikeDeclarationBase
                      : undefined
                    s.bindings.set(d.name.text, {
                      roles: dRoles,
                      isConstSymbol: false,
                      isConst,
                      constInit: isConst ? d.initializer : undefined,
                      fnNode: fnInit,
                      mutated: false,
                    })
                  }
                  return
                }
                if (n.kind === SK.CallExpression) {
                  const call = n as ts.CallExpression
                  const callee = unwrapExpression(call.expression)
                  if (callee.kind === SK.PropertyAccessExpression) {
                    const pa = callee as ts.PropertyAccessExpression
                    if (pa.name.text === 'get' && inferSimple(pa.expression, s, seenProxy).has('reflect') && call.arguments[0]) {
                      unionInto(handlerRoles, inferSimple(call.arguments[0], s, seenProxy))
                    }
                  }
                }
                forEachChild(n, child => scanTrap(child, s))
              }
              scanTrap(trapFn.body, trapScope)
            }
            return handlerRoles
          }
          const inferSimple = (expr: ts.Expression | undefined, scope: Scope, seenProxy = new Set<ts.Node>()): Set<ReceiverRole> => {
            const out = new Set<ReceiverRole>()
            if (!expr) return out
            let cur = expr
            while (ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur)
              || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isAwaitExpression(cur)) {
              if (ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur)) {
                unionInto(out, rolesFromTypeNode(cur.type, parsed.typeAliases, scope, resolveLocalType))
              }
              cur = cur.expression
            }
            if (ts.isIdentifier(cur)) {
              const bound = lookupBinding(scope, cur.text)
              if (bound) unionInto(out, bound.info.roles)
              else if (cur.text === 'Reflect') out.add('reflect')
              else if (globalIdentifiers.has(cur.text)) out.add('global')
              else unionInto(out, rolesFromAmbientName(cur.text))
              return out
            }
            if (ts.isPropertyAccessExpression(cur)) {
              unionInto(out, subRolesForProperty(inferSimple(cur.expression, scope, seenProxy), cur.name.text))
              return out
            }
            if (ts.isObjectLiteralExpression(cur)) {
              for (const prop of cur.properties) {
                if (ts.isSpreadAssignment(prop)) unionInto(out, inferSimple(prop.expression, scope, seenProxy))
              }
              return out
            }
            if (ts.isNewExpression(cur)) {
              const callee = unwrapExpression(cur.expression)
              if (ts.isIdentifier(callee)) {
                if (callee.text === 'Proxy' && cur.arguments?.[0]) {
                  const targetRoles = inferSimple(cur.arguments[0], scope, seenProxy)
                  unionInto(out, targetRoles)
                  if (cur.arguments[1]) {
                    unionInto(out, inferSimpleProxyHandler(cur.arguments[1], targetRoles, scope, seenProxy))
                  }
                } else if (clientTypeNames.has(callee.text)) out.add('client')
              }
              return out
            }
            if (ts.isCallExpression(cur)) {
              const callee = unwrapExpression(cur.expression)
              if (ts.isIdentifier(callee)) {
                if (clientFactories.has(callee.text)) out.add('client')
                else if (ctxFactories.has(callee.text)) {
                  out.add('ctx')
                  if (cur.arguments[0]) unionInto(out, inferSimple(cur.arguments[0], scope, seenProxy))
                } else if (parsed.imports.has(callee.text)) {
                  const imp = parsed.imports.get(callee.text)!
                  const targetFile = resolveInFile(imp.specifier)
                  if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
                    unionInto(out, resolveExportedReturnRoles(targetFile, imp.imported, seen))
                  }
                }
              }
              return out
            }
            if (ts.isConditionalExpression(cur)) {
              unionInto(out, inferSimple(cur.whenTrue, scope, seenProxy))
              unionInto(out, inferSimple(cur.whenFalse, scope, seenProxy))
              return out
            }
            if (ts.isBinaryExpression(cur)) {
              const opKind = cur.operatorToken.kind
              if (opKind === SK.EqualsToken || opKind === SK.CommaToken) {
                return inferSimple(cur.right, scope, seenProxy)
              }
              if (opKind === SK.QuestionQuestionToken || opKind === SK.BarBarToken || opKind === SK.AmpersandAmpersandToken) {
                unionInto(out, inferSimple(cur.left, scope, seenProxy))
                unionInto(out, inferSimple(cur.right, scope, seenProxy))
                return out
              }
            }
            return out
          }
          if (fn.body) {
            if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
              unionInto(roles, inferSimple(fn.body, fnScope))
            } else {
              const walkBody = (n: ts.Node, s: Scope) => {
                if (isTypeSyntaxNode(n)) return
                if (n !== fn && ts.isFunctionLike(n)) return
                if (n.kind === SK.Block) {
                  const bs = createScope(s, n)
                  for (const stmt of (n as ts.Block).statements) walkBody(stmt, bs)
                  return
                }
                if (n.kind === SK.VariableDeclaration) {
                  const d = n as ts.VariableDeclaration
                  const isConst = Boolean(d.parent && d.parent.kind === SK.VariableDeclarationList
                    && ((d.parent as ts.VariableDeclarationList).flags & NF.Const) !== 0)
                  const dRoles = rolesFromTypeNode(d.type, parsed.typeAliases, s, resolveLocalType)
                  if (d.initializer) unionInto(dRoles, inferSimple(d.initializer, s))
                  if (ts.isIdentifier(d.name)) {
                    const init = d.initializer ? unwrapExpression(d.initializer) : undefined
                    const fnInit = init && (init.kind === SK.ArrowFunction || init.kind === SK.FunctionExpression)
                      ? init as ts.FunctionLikeDeclarationBase
                      : undefined
                    s.bindings.set(d.name.text, {
                      roles: dRoles,
                      isConstSymbol: false,
                      isConst,
                      constInit: isConst ? d.initializer : undefined,
                      fnNode: fnInit,
                      mutated: false,
                    })
                  }
                  return
                }
                if (n.kind === SK.ReturnStatement) {
                  const ret = n as ts.ReturnStatement
                  if (ret.expression) unionInto(roles, inferSimple(ret.expression, s))
                  return
                }
                forEachChild(n, child => walkBody(child, s))
              }
              walkBody(fn.body, fnScope)
            }
          }
        }
      } else if (!exp) {
        for (const reexport of parsed.wildcardReexports) {
          const targetFile = resolveInFile(reexport.specifier)
          if (targetFile && targetFile !== 'npm:locked' && runtimeSource.test(targetFile)) {
            unionInto(roles, resolveExportedReturnRoles(targetFile, exportName, seen))
          }
        }
      }
    }
    seen.delete(cacheKey)
    if (isRoot) exportedReturnCache.set(cacheKey, roles)
    return roles
  }

  const pureCalleeCache = new Map<string, boolean>()
  function isPureCalleeForSide(file: string, exportName: string, side: 'head' | 'base'): boolean {
    const key = `${side}:${file}::${exportName}`
    if (pureCalleeCache.has(key)) return pureCalleeCache.get(key)!
    const resolvedFn = resolveFunctionDeclForSide(file, exportName, side)
    const ok = Boolean(resolvedFn && isPureHelperBody(resolvedFn.fn, resolvedFn.mod, side, false, 0))
    pureCalleeCache.set(key, ok)
    return ok
  }

  const moduleLookup: ModuleLookup = {
    readModule: readModuleForAnalysis,
    capabilityFlags,
    teachingDeliveryResult,
    teachingEpochsEmpty,
    teachingEpochFlagOff,
    capabilityPredicateResult,
    resolveExportedType,
    resolveExportedReturnRoles,
    isPureCallee: (file, exportName) => isPureCalleeForSide(file, exportName, 'head'),
    isPureValidatorHelper: (file, localName, convexOnly) => isPureValidatorHelperForSide(file, localName, 'head', convexOnly),
    isValidatorHelperExport: (file, exportName, convexOnly) => isKnownValidatorHelperExport(file, exportName, 'head', convexOnly),
    isValidatorExport: (file, exportName, convexOnly) => isKnownValidatorExport(file, exportName, 'head', convexOnly),
    provedModules,
    effectiveSideEffectsCache: new WeakMap(),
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
        inserts: false,
        storage: false,
        schedulerCancel: false,
        dbSystem: false,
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
    const result = analyseParsedModule(parsed, symbol, specifier => resolveDependency(file, path, specifier), registrations, moduleLookup)
    edges.set(key, result)
    return result
  }

  async function prepareServerFile(file: string) {
    if (!unimport || !file.startsWith('server/') || !runtimeSource.test(file)) return
    let rawHead: string | undefined
    if (!injectedSources.has(file)) {
      const path = resolve(root, file)
      if (existsSync(path)) {
        rawHead = readFileSync(path, 'utf8')
        const { code } = await unimport.injectImports(rawHead)
        injectedSources.set(file, code)
        parsedModules.delete(file)
      }
    }
    if (baseSource && !baseInjectedSources.has(file)) {
      const rawBase = baseSource(file)
      if (rawBase !== undefined) {
        if (rawHead !== undefined && rawBase === rawHead && injectedSources.has(file)) {
          baseInjectedSources.set(file, injectedSources.get(file)!)
        } else {
          const { code } = await unimport.injectImports(rawBase)
          baseInjectedSources.set(file, code)
        }
      }
    }
  }

  if (unimport) {
    const serverEntries = new Set<string>()
    for (const entry of registrations.values()) {
      if (entry.source.startsWith('server/')) serverEntries.add(entry.source)
    }
    if (baseRegistrations) {
      for (const entry of baseRegistrations.values()) {
        if (entry.source.startsWith('server/')) serverEntries.add(entry.source)
      }
    }
    for (const file of allChanges) {
      if (file.startsWith('server/') && runtimeSource.test(file)) serverEntries.add(file)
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

  function walkDirect(
    file: string,
    symbol: string,
    visited: Set<string>,
    stack: Set<string>,
    cycleNodes: Set<string>,
  ): { reason?: string, hitCycle: boolean } {
    const key = `${file}::${symbol}`
    if (directMemo.has(key)) return { reason: directMemo.get(key) ?? undefined, hitCycle: false }
    if (stack.has(key)) return { reason: undefined, hitCycle: true }
    if (visited.has(key)) return { reason: undefined, hitCycle: cycleNodes.has(key) }
    const own = changedReason(file, symbol)
    if (own) {
      directMemo.set(key, own)
      return { reason: own, hitCycle: false }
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
      if (provedEdge(next)) continue
      const sub = walkDirect(next.file, next.symbol, visited, stack, cycleNodes)
      if (sub.reason) {
        const reason = `${file} -> ${provedNote(next)}${sub.reason}`
        stack.delete(key)
        directMemo.set(key, reason)
        return { reason, hitCycle: false }
      }
      if (sub.hitCycle) hitCycle = true
    }
    stack.delete(key)
    if (hitCycle) cycleNodes.add(key)
    else directMemo.set(key, null)
    return { reason: undefined, hitCycle }
  }

  function resolveDirect(file: string, symbol: string): string | undefined {
    const visited = new Set<string>()
    const stack = new Set<string>()
    const cycleNodes = new Set<string>()
    const res = walkDirect(file, symbol, visited, stack, cycleNodes)
    if (!res.reason) {
      for (const k of visited) directMemo.set(k, null)
    }
    return res.reason
  }

  function walkUnresolved(
    file: string,
    symbol: string,
    visited: Set<string>,
    stack: Set<string>,
    cycleNodes: Set<string>,
  ): { reason?: string, hitCycle: boolean } {
    const key = `${file}::${symbol}`
    if (unresolvedMemo.has(key)) return { reason: unresolvedMemo.get(key) ?? undefined, hitCycle: false }
    if (stack.has(key)) return { reason: undefined, hitCycle: true }
    if (visited.has(key)) return { reason: undefined, hitCycle: cycleNodes.has(key) }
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
      if (provedEdge(next)) continue
      const sub = walkUnresolved(next.file, next.symbol, visited, stack, cycleNodes)
      if (sub.reason) {
        const reason = `${file} -> ${sub.reason}`
        stack.delete(key)
        unresolvedMemo.set(key, reason)
        return { reason, hitCycle: false }
      }
      if (sub.hitCycle) hitCycle = true
    }
    stack.delete(key)
    if (hitCycle) cycleNodes.add(key)
    else unresolvedMemo.set(key, null)
    return { reason: undefined, hitCycle }
  }

  function resolveUnresolved(file: string, symbol: string): string | undefined {
    const visited = new Set<string>()
    const stack = new Set<string>()
    const cycleNodes = new Set<string>()
    const res = walkUnresolved(file, symbol, visited, stack, cycleNodes)
    if (!res.reason) {
      for (const k of visited) unresolvedMemo.set(k, null)
    }
    return res.reason
  }

  function walkMayWrite(
    path: string,
    symbol: string,
    visited: Set<string>,
    stack: Set<string>,
    cycleNodes: Set<string>,
  ): { writes: boolean, hitCycle: boolean } {
    const key = `${path}::${symbol}`
    if (writeMemo.has(key)) return { writes: writeMemo.get(key)!, hitCycle: false }
    if (stack.has(key)) return { writes: false, hitCycle: true }
    if (visited.has(key)) return { writes: false, hitCycle: cycleNodes.has(key) }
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
      if (provedBuilderEdge(next) || provedRouteWrapperEdge(next)) continue
      const sub = walkMayWrite(next.file, next.symbol, visited, stack, cycleNodes)
      if (sub.writes) {
        stack.delete(key)
        writeMemo.set(key, true)
        return { writes: true, hitCycle: false }
      }
      if (sub.hitCycle) hitCycle = true
    }
    stack.delete(key)
    if (hitCycle) cycleNodes.add(key)
    else writeMemo.set(key, false)
    return { writes: false, hitCycle }
  }

  function resolveMayWrite(path: string, symbol: string): boolean {
    const visited = new Set<string>()
    const stack = new Set<string>()
    const cycleNodes = new Set<string>()
    const res = walkMayWrite(path, symbol, visited, stack, cycleNodes)
    if (!res.writes) {
      for (const k of visited) writeMemo.set(k, false)
    }
    return res.writes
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
      return resolveDirect(target!.source, targetSymbol)
        ?? resolveUnresolved(target!.source, targetSymbol)
    }
    if (entry.kind === 'scheduled') {
      const targetSymbol = entryExportSymbol(target!)
      return resolveDirect(target!.source, targetSymbol)
        ?? resolveUnresolved(target!.source, targetSymbol)
    }

    const entrySymbol = entryExportSymbol(entry)
    return resolveDirect(entry.source, entrySymbol)
      ?? resolveUnresolved(entry.source, entrySymbol)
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
      return target ? resolveMayWrite(target.source, entryExportSymbol(target)) : false
    }
    return resolveMayWrite(entry.source, entryExportSymbol(entry))
  }

  const provedClosureCache = new Map<string, { crossed: ReadonlySet<string>, calls: readonly ProvedCall[] }>()
  function provedClosure(entry: Registration): { crossed: ReadonlySet<string>, calls: readonly ProvedCall[] } {
    const start = 'target' in entry ? registrations.get(entry.target) : entry
    if (!provedModules.size || !start) return { crossed: new Set<string>(), calls: [] }
    const cached = provedClosureCache.get(start.id)
    if (cached) return cached
    const crossed = new Set<string>()
    const calls: ProvedCall[] = []
    const visited = new Set<string>()
    const pending: EdgeTarget[] = [{ file: start.source, symbol: entryExportSymbol(start) }]
    while (pending.length) {
      const { file, symbol } = pending.pop()!
      const key = `${file}::${symbol}`
      if (visited.has(key)) continue
      visited.add(key)
      if (file.endsWith('.json') || file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file)
        || lockedFrameworkAffected(file).known) continue
      for (const next of dependencies(file, symbol).targets) {
        const proved = provedEdge(next)
        if (provedModules.has(next.file)) calls.push({ caller: file, module: next.file, symbol: next.symbol, proved })
        if (proved) crossed.add(next.file)
        else pending.push(next)
      }
    }
    const result = { crossed, calls }
    provedClosureCache.set(start.id, result)
    return result
  }

  const baseParsedModules = new Map<string, ParsedModule>()
  const baseEdges = new Map<string, Edges>()
  const baseLookup: ModuleLookup = {
    readModule: (file) => {
      let parsed = baseParsedModules.get(file)
      if (!parsed) {
        const source = baseInjectedSources.get(file) ?? baseSource?.(file)
        if (source === undefined) return undefined
        parsed = parseModule(file, source)
        baseParsedModules.set(file, parsed)
      }
      const p = resolve(root, file)
      return { parsed, resolve: specifier => resolveDependency(file, p, specifier) }
    },
    isPureCallee: (file, exportName) => isPureCalleeForSide(file, exportName, 'base'),
    isPureValidatorHelper: (file, localName, convexOnly) => isPureValidatorHelperForSide(file, localName, 'base', convexOnly),
    isValidatorHelperExport: (file, exportName, convexOnly) => isKnownValidatorHelperExport(file, exportName, 'base', convexOnly),
    isValidatorExport: (file, exportName, convexOnly) => isKnownValidatorExport(file, exportName, 'base', convexOnly),
    provedModules,
    effectiveSideEffectsCache: new WeakMap(),
  }

  function baseDependencies(file: string, symbol = '*'): Edges | undefined {
    const key = `${file}::${symbol}`
    if (baseEdges.has(key)) return baseEdges.get(key)
    const mod = baseLookup.readModule(file)
    if (!mod) return undefined
    const result = analyseParsedModule(mod.parsed, symbol, mod.resolve, baseRegistrations ?? registrations, baseLookup)
    baseEdges.set(key, result)
    return result
  }

  const reachedBuilderOnBaseCache = new Map<string, boolean>()
  function reachedBuilderOnBase(entry: Registration, module: string): boolean {
    if (!baseSource || baseSource(module) === undefined) return false
    const status = provedModules.get(module)
    if (!status || !Object.keys(status.builders).length) return false
    if (baseRegistrations && !baseRegistrations.has(entry.id)) return false
    const cacheKey = `${entry.id}\u0000${module}`
    if (reachedBuilderOnBaseCache.has(cacheKey)) return reachedBuilderOnBaseCache.get(cacheKey)!
    const baseRegs = baseRegistrations ?? registrations
    const baseEntry = baseRegs.get(entry.id) ?? entry
    const start = 'target' in baseEntry ? baseRegs.get(baseEntry.target) : baseEntry
    if (!start) {
      reachedBuilderOnBaseCache.set(cacheKey, false)
      return false
    }
    const visited = new Set<string>()
    const pending: EdgeTarget[] = [{ file: start.source, symbol: entryExportSymbol(start) }]
    while (pending.length) {
      const { file, symbol } = pending.pop()!
      const key = `${file}::${symbol}`
      if (visited.has(key)) continue
      visited.add(key)
      if (file.endsWith('.json') || file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file)
        || lockedFrameworkAffected(file).known) continue
      const deps = baseDependencies(file, symbol)
      if (!deps) continue
      for (const next of deps.targets) {
        if (next.file === module && status.builders[next.symbol]) {
          reachedBuilderOnBaseCache.set(cacheKey, true)
          return true
        }
        if (next.file !== module) pending.push(next)
      }
    }
    reachedBuilderOnBaseCache.set(cacheKey, false)
    return false
  }

  const chargesCache = new Map<string, readonly ExtraRead[]>()
  function charges(entry: Registration): ExtraRead[] {
    const cached = chargesCache.get(entry.id)
    if (cached) return [...cached]
    const result = [...provedClosure(entry).crossed].sort().flatMap((module) => {
      const extraRead = provedModules.get(module)?.extraRead
      if (!extraRead || reachedBuilderOnBase(entry, module)) return []
      return [extraRead]
    })
    chargesCache.set(entry.id, result)
    return [...result]
  }

  // Zero-doc extraRead charges from crossed proved modules, including proved builders
  // already present on base, for single-observation inertProof / assertInertReplay checks.
  const inertChargesCache = new Map<string, readonly ExtraRead[]>()
  function inertCharges(entry: Registration): ExtraRead[] {
    const cached = inertChargesCache.get(entry.id)
    if (cached) return [...cached]
    const closure = provedClosure(entry)
    const result = [...closure.crossed].sort().flatMap((module) => {
      const status = provedModules.get(module)
      const extraRead = status?.extraRead
      if (!extraRead) return []
      if (Object.keys(status.builders).length
        && !closure.calls.some(call => call.module === module && call.proved && Boolean(status.builders[call.symbol]))) {
        return []
      }
      return [extraRead]
    })
    inertChargesCache.set(entry.id, result)
    return [...result]
  }

  // Proof (c): every table the writer's resolved call graph can touch is measurement-plane.
  function measurementOnly(entry: Registration, tables: ReadonlySet<string>): string | undefined {
    const start = 'target' in entry ? registrations.get(entry.target) : entry
    if (!start || start.kind !== 'convex' || start.functionKind === 'action') return `${entry.id} is not a root query or mutation`
    const visited = new Set<string>()
    const pending: EdgeTarget[] = [{ file: start.source, symbol: entryExportSymbol(start) }]
    let touched = 0
    while (pending.length) {
      const { file, symbol } = pending.pop()!
      const key = `${file}::${symbol}`
      if (visited.has(key)) continue
      visited.add(key)
      const matched = symbol === '*' ? (registeredBySource.get(file) ?? []) : (registeredByTarget.get(key) ?? [])
      const disallowed = matched.find(reg => reg.kind === 'component' || reg.functionKind === 'action')
      if (disallowed) {
        return `${file}: reaches ${disallowed.kind === 'component' ? 'component' : 'action'} ${disallowed.id}`
      }
      if (file === 'npm:locked' || file.endsWith('.json')) continue
      if (file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file) || lockedFrameworkAffected(file).known) {
        return `opaque dependency ${file}`
      }
      const edges = dependencies(file, symbol)
      const ordinary = [...edges.tables].find(table => !tables.has(table) || ordinaryAllowedMeasurementTables.has(table))
      const problem = edges.unresolved.size ? [...edges.unresolved][0] : edges.dynamicTables ? 'unresolved table access'
        : edges.components.size ? 'component access' : edges.inserts ? 'row insert' : edges.storage ? 'file storage access'
          : edges.schedulerCancel ? 'scheduler cancel' : edges.dbSystem ? 'system table access'
            : ordinary ? `ordinary table ${ordinary}` : undefined
      if (problem) return `${file}: ${problem}`
      touched += edges.tables.size
      for (const next of edges.targets) {
        if (!provedBuilderEdge(next)) pending.push(next)
      }
    }
    return touched ? undefined : `${entry.id} touches no measurement-plane table`
  }

  type AnalysisMod = { parsed: ParsedModule, resolve: (specifier: string) => string | undefined }

  function hasVerifiedBuilderCall(mod: AnalysisMod, call: ts.CallExpression): boolean {
    if (!ts.isIdentifier(call.expression) || call.arguments.length < 1) return false
    if (isNameShadowedAt(call.expression, call.expression.text, 'import')) return false
    const imp = mod.parsed.imports.get(call.expression.text)
    if (!imp || imp.imported === '*') return false
    const resolvedBuilder = mod.resolve(imp.specifier)
    if (!resolvedBuilder) return false
    const isGeneratedBuilder = resolvedBuilder.startsWith('convex/_generated/server') && builderKinds.has(imp.imported)
    const isProvedBuilder = provedBuilderEdge({ file: resolvedBuilder, symbol: imp.imported })
    return isGeneratedBuilder || isProvedBuilder
  }

  function capabilityBindingNamesIn(mod: AnalysisMod): Set<string> {
    const names = new Set<string>()
    for (const [localName, imp] of mod.parsed.imports) {
      if (imp.imported === 'LEARN_MEASUREMENT_CAPABILITIES'
        && mod.resolve(imp.specifier) === CAPABILITY_MANIFEST_PATH
        && !mod.parsed.localDecls.has(localName)) {
        names.add(localName)
      }
    }
    return names
  }

  function countLocalBindingDeclarations(root: ts.Node, name: string): number {
    let count = 0
    const binds = (bindingName: ts.BindingName) => {
      const names: string[] = []
      collectBoundNames(bindingName, names)
      return names.includes(name)
    }
    const walk = (n: ts.Node) => {
      if (isTypeSyntaxNode(n)) return
      if ((ts.isParameter(n) || ts.isVariableDeclaration(n)) && binds(n.name)) {
        count += 1
      } else if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n)
        || ts.isClassExpression(n) || ts.isEnumDeclaration(n)) && n.name?.text === name) {
        count += 1
      }
      forEachChild(n, walk)
    }
    walk(root)
    return count
  }

  function hasLocalBindingDeclaration(root: ts.Node, name: string): boolean {
    return countLocalBindingDeclarations(root, name) > 0
  }

  function countBindingsInFunctionScope(targetFn: ts.FunctionLikeDeclarationBase, name: string): number {
    let count = 0
    const binds = (bindingName: ts.BindingName) => {
      const names: string[] = []
      collectBoundNames(bindingName, names)
      return names.includes(name)
    }
    for (const param of targetFn.parameters) {
      if (binds(param.name)) count += 1
    }
    if (!targetFn.body) return count
    const walk = (n: ts.Node) => {
      if (isTypeSyntaxNode(n)) return
      if (ts.isFunctionLike(n)) {
        if (ts.isFunctionDeclaration(n) && n.name?.text === name) {
          count += 1
        }
        return
      }
      if (ts.isVariableDeclaration(n) && binds(n.name)) {
        count += 1
      } else if ((ts.isClassDeclaration(n) || ts.isEnumDeclaration(n)) && n.name?.text === name) {
        count += 1
      }
      forEachChild(n, walk)
    }
    walk(targetFn.body)
    return count
  }

  function hasUnsafeBindingName(binding: ts.BindingName): boolean {
    if (ts.isIdentifier(binding)) return false
    if (ts.isObjectBindingPattern(binding)) {
      return binding.elements.some(el =>
        Boolean(el.initializer || el.dotDotDotToken)
        || Boolean(el.propertyName && ts.isComputedPropertyName(el.propertyName))
        || hasUnsafeBindingName(el.name))
    }
    if (ts.isArrayBindingPattern(binding)) {
      return binding.elements.some(el =>
        ts.isOmittedExpression(el)
        || Boolean(el.initializer || el.dotDotDotToken)
        || hasUnsafeBindingName(el.name))
    }
    return true
  }

  function hasUnsafeParameters(fn: ts.FunctionLikeDeclarationBase): boolean {
    return fn.parameters.some(p =>
      Boolean(p.initializer || p.dotDotDotToken) || hasUnsafeBindingName(p.name))
  }

  function containsThisKeyword(root: ts.Node): boolean {
    let found = false
    const walk = (n: ts.Node) => {
      if (found || isTypeSyntaxNode(n)) return
      if (n.kind === SK.ThisKeyword) {
        found = true
        return
      }
      if (n !== root && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)
        || ts.isMethodDeclaration(n) || ts.isClassDeclaration(n) || ts.isClassExpression(n))) {
        return
      }
      forEachChild(n, walk)
    }
    walk(root)
    return found
  }

  function isLocallyExportedName(mod: AnalysisMod, localName: string): boolean {
    for (const exp of mod.parsed.exports.values()) {
      if (exp.kind === 'local' && exp.names.includes(localName)) return true
    }
    for (const stmt of mod.parsed.file.statements) {
      if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if ((el.propertyName ?? el.name).text === localName) return true
        }
      }
      if (ts.isExportAssignment(stmt)) {
        let hit = false
        const scan = (n: ts.Node) => {
          if (hit || isTypeSyntaxNode(n)) return
          if (ts.isIdentifier(n) && n.text === localName && isIdentifierReference(n)
            && !isNameShadowedAt(n, localName, 'top-level-local')) {
            hit = true
            return
          }
          forEachChild(n, scan)
        }
        scan(stmt.expression)
        if (hit) return true
      }
    }
    return false
  }

  function unwrapParentWrappers(node: ts.Node): ts.Node {
    let cur = node
    while (cur.parent && (ts.isParenthesizedExpression(cur.parent) || ts.isAsExpression(cur.parent)
      || ts.isSatisfiesExpression(cur.parent) || ts.isNonNullExpression(cur.parent))) {
      cur = cur.parent
    }
    return cur
  }

  const forbiddenCoercionObjectKeys = new Set(['toString', 'valueOf', '__proto__', 'then'])
  const coercingBinaryOps = new Set<ts.SyntaxKind>([
    SK.PlusToken, SK.MinusToken, SK.AsteriskToken, SK.SlashToken, SK.PercentToken, SK.AsteriskAsteriskToken,
    SK.LessThanLessThanToken, SK.GreaterThanGreaterThanToken, SK.GreaterThanGreaterThanGreaterThanToken,
    SK.AmpersandToken, SK.BarToken, SK.CaretToken,
    SK.LessThanToken, SK.LessThanEqualsToken, SK.GreaterThanToken, SK.GreaterThanEqualsToken,
    SK.EqualsEqualsToken, SK.ExclamationEqualsToken,
  ])
  const coercingPrefixOps = new Set<ts.SyntaxKind>([SK.PlusToken, SK.MinusToken, SK.TildeToken])

  function containsObjectOrArrayLiteral(node: ts.Expression): boolean {
    const expr = unwrapExpression(node)
    if (ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr)) return true
    if (ts.isConditionalExpression(expr)) {
      return containsObjectOrArrayLiteral(expr.whenTrue) || containsObjectOrArrayLiteral(expr.whenFalse)
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind
      if (op === SK.QuestionQuestionToken || op === SK.BarBarToken || op === SK.AmpersandAmpersandToken || op === SK.CommaToken) {
        return containsObjectOrArrayLiteral(expr.left) || containsObjectOrArrayLiteral(expr.right)
      }
    }
    return false
  }

  function isPureCtorSuperArg(node: ts.Expression, paramNames: ReadonlySet<string>): boolean {
    const expr = unwrapExpression(node)
    if (isPurePrimitiveConstExpr(expr)) return true
    if (ts.isIdentifier(expr)) return paramNames.has(expr.text)
    if (ts.isTemplateExpression(expr)) {
      return expr.templateSpans.every(span => isPureCtorSuperArg(span.expression, paramNames))
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind
      if (op === SK.PlusToken || op === SK.QuestionQuestionToken || op === SK.BarBarToken) {
        return isPureCtorSuperArg(expr.left, paramNames) && isPureCtorSuperArg(expr.right, paramNames)
      }
      return false
    }
    if (ts.isConditionalExpression(expr)) {
      return isPureCtorSuperArg(expr.condition, paramNames)
        && isPureCtorSuperArg(expr.whenTrue, paramNames)
        && isPureCtorSuperArg(expr.whenFalse, paramNames)
    }
    return false
  }

  type VerifiedBudgetHelper = {
    file: string
    mod: AnalysisMod
    fn: ts.FunctionLikeDeclarationBase
    defParam: string
    unavailParam: string
    obsParam: string | undefined
    optParam: string | undefined
    localHelperFns: Map<string, ts.FunctionLikeDeclarationBase>
    internalObj: ts.ObjectLiteralExpression
    internalHandler: ts.FunctionLikeDeclarationBase
    publicObj: ts.ObjectLiteralExpression | undefined
    publicHandler: ts.FunctionLikeDeclarationBase | undefined
  }
  const verifiedBudgetHelperCache = new Map<string, VerifiedBudgetHelper | null>()

  function parseVerifiedBudgetLearnMutationHelper(helperFile: string): VerifiedBudgetHelper | null {
    if (verifiedBudgetHelperCache.has(helperFile)) return verifiedBudgetHelperCache.get(helperFile)!
    const fail = (): null => {
      verifiedBudgetHelperCache.set(helperFile, null)
      return null
    }
    const resolvedHelper = resolveExportedFnIn(helperFile, 'budgetLearnMutation')
    if (!resolvedHelper) return fail()
    const { file: resolvedHelperFile, mod: helperMod, fn: helperFn } = resolvedHelper
    if (!helperFn.body || !ts.isBlock(helperFn.body) || helperFn.asteriskToken
      || (ts.canHaveModifiers(helperFn) && ts.getModifiers(helperFn)?.some(m => m.kind === SK.AsyncKeyword))) {
      return fail()
    }
    if (helperFn.parameters.length < 3 || helperFn.parameters.length > 5
      || helperFn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) {
      return fail()
    }
    const paramNames = new Set<string>()
    for (const p of helperFn.parameters) {
      const pName = (p.name as ts.Identifier).text
      if (paramNames.has(pName)) return fail()
      paramNames.add(pName)
      if (isNameMutatedInSubtree(helperFn, pName) || hasPropertyMutationInSubtree(helperFn, pName)) return fail()
    }
    const defParam = (helperFn.parameters[1]!.name as ts.Identifier).text
    const unavailParam = (helperFn.parameters[2]!.name as ts.Identifier).text
    const obsParam = helperFn.parameters[3] ? (helperFn.parameters[3]!.name as ts.Identifier).text : undefined
    const optParam = helperFn.parameters[4] ? (helperFn.parameters[4]!.name as ts.Identifier).text : undefined

    const helperStmts = helperFn.body.statements
    if (!helperStmts.length) return fail()
    const lastStmt = helperStmts[helperStmts.length - 1]!
    if (!ts.isReturnStatement(lastStmt) || !lastStmt.expression) return fail()
    const localHelperFns = new Map<string, ts.FunctionLikeDeclarationBase>()
    for (let i = 0; i < helperStmts.length - 1; i++) {
      const s = helperStmts[i]!
      if (!ts.isVariableStatement(s) || (s.declarationList.flags & NF.Const) === 0) return fail()
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) return fail()
        if (paramNames.has(d.name.text) || localHelperFns.has(d.name.text)) return fail()
        const init = unwrapExpression(d.initializer)
        if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) return fail()
        if ((ts.isFunctionExpression(init) && Boolean(init.name))
          || (init.body && containsThisKeyword(init.body))) {
          return fail()
        }
        localHelperFns.set(d.name.text, init)
      }
    }

    const retObj = unwrapExpression(lastStmt.expression)
    if (!ts.isObjectLiteralExpression(retObj)) return fail()
    const seenRetKeys = new Set<string>()
    let internalObj: ts.ObjectLiteralExpression | undefined
    let publicObj: ts.ObjectLiteralExpression | undefined
    for (const prop of retObj.properties) {
      if (ts.isSpreadAssignment(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)
        || (prop.name && ts.isComputedPropertyName(prop.name))) {
        return fail()
      }
      const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
      if (!key || seenRetKeys.has(key)) return fail()
      seenRetKeys.add(key)
      if (!ts.isPropertyAssignment(prop) || (key !== 'internal' && key !== 'public')) return fail()
      const init = unwrapExpression(prop.initializer)
      if (!ts.isObjectLiteralExpression(init)) return fail()
      if (key === 'internal') internalObj = init
      else publicObj = init
    }
    if (!internalObj) return fail()

    const validateSideObj = (sideObj: ts.ObjectLiteralExpression): ts.FunctionLikeDeclarationBase | undefined => {
      const seenKeys = new Set<string>()
      let handlerFn: ts.FunctionLikeDeclarationBase | undefined
      for (const prop of sideObj.properties) {
        if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)
          || (prop.name && ts.isComputedPropertyName(prop.name))) {
          return undefined
        }
        if (ts.isSpreadAssignment(prop)) {
          const sp = unwrapExpression(prop.expression)
          if (!ts.isIdentifier(sp) || sp.text !== defParam) return undefined
          handlerFn = undefined
          continue
        }
        const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
        if (!key || seenKeys.has(key)) return undefined
        seenKeys.add(key)
        if (key === 'args') {
          if (!ts.isPropertyAssignment(prop)) return undefined
          const val = unwrapExpression(prop.initializer)
          if (!ts.isPropertyAccessExpression(val) || val.questionDotToken || val.name.text !== 'args') return undefined
          const recv = unwrapExpression(val.expression)
          if (!ts.isIdentifier(recv) || recv.text !== defParam) return undefined
          continue
        }
        if (key === 'handler') {
          let candidate: ts.FunctionLikeDeclarationBase | undefined
          if (ts.isMethodDeclaration(prop)) {
            candidate = prop
          } else if (ts.isPropertyAssignment(prop)) {
            const init = unwrapExpression(prop.initializer)
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) candidate = init
          }
          if (!candidate || !candidate.body || !ts.isBlock(candidate.body) || candidate.asteriskToken
            || (ts.isFunctionExpression(candidate) && Boolean(candidate.name))
            || containsThisKeyword(candidate.body)
            || candidate.parameters.length < 2
            || candidate.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) {
            return undefined
          }
          handlerFn = candidate
          continue
        }
        return undefined
      }
      return handlerFn
    }

    const internalHandler = validateSideObj(internalObj)
    if (!internalHandler) return fail()
    let publicHandler: ts.FunctionLikeDeclarationBase | undefined
    if (publicObj) {
      publicHandler = validateSideObj(publicObj)
      if (!publicHandler) return fail()
    }

    // Verify `defParam`, `unavailParam`, and `optParam` are never mutated or leaked anywhere in `helperFn`.
    const findImmediateEnclosingFn = (node: ts.Node): ts.FunctionLikeDeclarationBase | undefined => {
      let cur: ts.Node | undefined = node.parent
      while (cur) {
        if (ts.isFunctionLike(cur)) return cur
        cur = cur.parent
      }
      return undefined
    }
    const localHelperFnSet = new Set(localHelperFns.values())
    if (hasLocalBindingDeclaration(helperFn.body, defParam)
      || hasLocalBindingDeclaration(helperFn.body, unavailParam)
      || (optParam && hasLocalBindingDeclaration(helperFn.body, optParam))) {
      return fail()
    }
    let paramEscaped = false
    const scanParamUses = (n: ts.Node) => {
      if (paramEscaped || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && isIdentifierReference(n)) {
        const name = n.text
        if (name === defParam) {
          const cur = unwrapParentWrappers(n)
          const p = cur.parent
          const allowedSpread = Boolean(p && ts.isSpreadAssignment(p) && p.expression === cur
            && (p.parent === internalObj || p.parent === publicObj))
          const allowedArgs = Boolean(p && ts.isPropertyAccessExpression(p) && p.expression === cur
            && !p.questionDotToken && p.name.text === 'args'
            && unwrapParentWrappers(p).parent && ts.isPropertyAssignment(unwrapParentWrappers(p).parent!)
            && (unwrapParentWrappers(p).parent!.parent === internalObj || unwrapParentWrappers(p).parent!.parent === publicObj))
          const handlerCall = p && ts.isPropertyAccessExpression(p) && p.expression === cur
            && !p.questionDotToken && p.name.text === 'handler'
            && unwrapParentWrappers(p).parent && ts.isCallExpression(unwrapParentWrappers(p).parent!)
            && (unwrapParentWrappers(p).parent as ts.CallExpression).expression === unwrapParentWrappers(p)
            ? (unwrapParentWrappers(p).parent as ts.CallExpression)
            : undefined
          const handlerCallEnclosing = handlerCall ? findImmediateEnclosingFn(handlerCall) : undefined
          const allowedHandlerCall = Boolean(handlerCall
            && (handlerCallEnclosing === internalHandler
              || (publicHandler !== undefined && handlerCallEnclosing === publicHandler)
              || (handlerCallEnclosing !== undefined && localHelperFnSet.has(handlerCallEnclosing))))
          if (!allowedSpread && !allowedArgs && !allowedHandlerCall) {
            paramEscaped = true
            return
          }
        } else if (name === unavailParam) {
          const cur = unwrapParentWrappers(n)
          const p = cur.parent
          const enclosing = p ? findImmediateEnclosingFn(p) : undefined
          const allowedReturn = Boolean(p && ts.isReturnStatement(p) && p.expression === cur
            && (enclosing === internalHandler || (publicHandler !== undefined && enclosing === publicHandler)))
          if (!allowedReturn) {
            paramEscaped = true
            return
          }
        } else if (optParam && name === optParam) {
          const cur = unwrapParentWrappers(n)
          const p = cur.parent
          const optAccess = p && ts.isPropertyAccessExpression(p) && p.expression === cur
            && p.name.text === 'allowWhileResponsesOff' && findImmediateEnclosingFn(p) === internalHandler
            ? unwrapParentWrappers(p)
            : undefined
          const opParent = optAccess?.parent
          const allowedOptRead = Boolean(optAccess
            && !(opParent && ts.isBinaryExpression(opParent) && isAssignmentOperator(opParent.operatorToken.kind) && opParent.left === optAccess)
            && !(opParent && ts.isDeleteExpression(opParent))
            && !(opParent && ts.isCallExpression(opParent) && opParent.expression === optAccess))
          if (!allowedOptRead) {
            paramEscaped = true
            return
          }
        }
      }
      forEachChild(n, scanParamUses)
    }
    scanParamUses(helperFn.body)
    if (paramEscaped) return fail()

    const verified: VerifiedBudgetHelper = {
      file: resolvedHelperFile,
      mod: helperMod,
      fn: helperFn,
      defParam,
      unavailParam,
      obsParam,
      optParam,
      localHelperFns,
      internalObj,
      internalHandler,
      publicObj,
      publicHandler,
    }
    verifiedBudgetHelperCache.set(helperFile, verified)
    return verified
  }

  function isVerifiedBudgetCallExpr(mod: AnalysisMod, call: ts.CallExpression): boolean {
    if (call.arguments.length < 3 || call.arguments.length > 5) return false
    if (call.arguments.some(arg => ts.isSpreadElement(arg))) return false
    const callee = unwrapExpression(call.expression)
    if (!ts.isIdentifier(callee) || mod.parsed.localDecls.has(callee.text)
      || isNameShadowedAt(callee, callee.text, 'import')) {
      return false
    }
    const imp = mod.parsed.imports.get(callee.text)
    if (!imp || imp.imported !== 'budgetLearnMutation') return false
    const helperFile = mod.resolve(imp.specifier)
    if (!helperFile) return false
    return parseVerifiedBudgetLearnMutationHelper(helperFile) !== null
  }

  function isVerifiedBudgetCallArg(mod: AnalysisMod, node: ts.Node, argIndex: number): boolean {
    const cur = unwrapParentWrappers(node)
    return Boolean(cur.parent && ts.isCallExpression(cur.parent)
      && cur.parent.arguments[argIndex] === cur
      && isVerifiedBudgetCallExpr(mod, cur.parent))
  }

  function isVerifiedBuilderDirectOrSpreadArg(mod: AnalysisMod, node: ts.Node): boolean {
    const cur = unwrapParentWrappers(node)
    const parent = cur.parent
    if (parent && ts.isCallExpression(parent) && parent.arguments[0] === cur && hasVerifiedBuilderCall(mod, parent)) {
      return true
    }
    if (parent && ts.isSpreadAssignment(parent) && parent.parent && ts.isObjectLiteralExpression(parent.parent)) {
      const objNode = unwrapParentWrappers(parent.parent)
      if (objNode.parent && ts.isCallExpression(objNode.parent)
        && objNode.parent.arguments[0] === objNode && hasVerifiedBuilderCall(mod, objNode.parent)) {
        return true
      }
    }
    return false
  }

  function isVerifiedBuilderHandlerFn(mod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase): boolean {
    const fnNode = unwrapParentWrappers(fn)
    const p = fnNode.parent
    if ((p && ts.isPropertyAssignment(p) && staticPropName(p.name) === 'handler' && p.parent && ts.isObjectLiteralExpression(p.parent))
      || (ts.isMethodDeclaration(fn) && staticPropName(fn.name) === 'handler' && fn.parent && ts.isObjectLiteralExpression(fn.parent))) {
      const obj = unwrapParentWrappers(ts.isMethodDeclaration(fn) ? fn.parent : p!.parent)
      return isVerifiedBuilderDirectOrSpreadArg(mod, obj)
    }
    return false
  }

  function isBudgetPublicHandlerDirectBuilderReturn(mod: AnalysisMod, callExpr: ts.CallExpression): boolean {
    let cur: ts.Node = unwrapParentWrappers(callExpr)
    while (cur.parent) {
      const p = cur.parent
      if (ts.isAwaitExpression(p) && p.expression === cur) {
        cur = unwrapParentWrappers(p)
        continue
      }
      if (ts.isConditionalExpression(p) && (p.whenTrue === cur || p.whenFalse === cur)) {
        cur = unwrapParentWrappers(p)
        continue
      }
      if (ts.isReturnStatement(p) && p.expression && unwrapExpression(p.expression) === unwrapExpression(cur as ts.Expression)) {
        let anc: ts.Node | undefined = p.parent
        while (anc && !ts.isFunctionLike(anc)) anc = anc.parent
        return Boolean(anc && ts.isFunctionLike(anc) && isVerifiedBuilderHandlerFn(mod, anc))
      }
      if (ts.isArrowFunction(p) && p.body === cur) {
        return isVerifiedBuilderHandlerFn(mod, p)
      }
      return false
    }
    return false
  }

  function isUnescapedBudgetCallForImmutableUnavail(mod: AnalysisMod, call: ts.CallExpression): boolean {
    if (!isVerifiedBudgetCallExpr(mod, call)) return false
    const callNode = unwrapParentWrappers(call)
    const decl = callNode.parent
    if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)
      || !decl.parent || !ts.isVariableDeclarationList(decl.parent)
      || (decl.parent.flags & NF.Const) === 0
      || !decl.parent.parent || !ts.isVariableStatement(decl.parent.parent)
      || decl.parent.parent.parent !== mod.parsed.file) {
      return false
    }
    const bName = decl.name.text
    if (isLocallyExportedName(mod, bName)
      || isNameMutatedInSubtree(mod.parsed.file, bName)
      || hasPropertyMutationInSubtree(mod.parsed.file, bName)) {
      return false
    }
    let escaped = false
    const scan = (n: ts.Node) => {
      if (escaped || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && n.text === bName && n !== decl.name && isIdentifierReference(n)
        && !isNameShadowedAt(n, bName, 'top-level-local')) {
        const cur = unwrapParentWrappers(n)
        const parent = cur.parent
        if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== cur || parent.questionDotToken) {
          escaped = true
          return
        }
        const member = parent.name.text
        if (member !== 'internal' && member !== 'public') {
          escaped = true
          return
        }
        const accessNode = unwrapParentWrappers(parent)
        if (isVerifiedBuilderDirectOrSpreadArg(mod, accessNode)) return
        const useParent = accessNode.parent
        if (useParent && ts.isPropertyAccessExpression(useParent) && useParent.expression === accessNode && !useParent.questionDotToken) {
          const propAccess = unwrapParentWrappers(useParent)
          const propParent = propAccess.parent
          if (useParent.name.text === 'args'
            && !(propParent && ts.isCallExpression(propParent) && propParent.expression === propAccess)
            && !(propParent && ts.isBinaryExpression(propParent) && isAssignmentOperator(propParent.operatorToken.kind) && propParent.left === propAccess)
            && !(propParent && ts.isDeleteExpression(propParent))) {
            return
          }
          if (member === 'public' && useParent.name.text === 'handler'
            && propParent && ts.isCallExpression(propParent) && propParent.expression === propAccess
            && isBudgetPublicHandlerDirectBuilderReturn(mod, propParent)) {
            return
          }
        }
        escaped = true
        return
      }
      forEachChild(n, scan)
    }
    scan(mod.parsed.file)
    return !escaped
  }

  function isUnaliasedLocalObjectConst(
    mod: AnalysisMod,
    name: string,
    allowUse: (ident: ts.Identifier) => boolean,
  ): { decl: ts.VariableDeclaration, init: ts.Expression } | undefined {
    if (isLocallyExportedName(mod, name)) return undefined
    const local = resolveModuleLocalConst(mod, name)
    if (!local || hasPropertyMutationInSubtree(mod.parsed.file, name)) return undefined
    let escaped = false
    const scan = (n: ts.Node) => {
      if (escaped || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && n.text === name && n !== local.decl.name
        && isIdentifierReference(n) && !isNameShadowedAt(n, name, 'top-level-local')) {
        if (!allowUse(n)) {
          escaped = true
          return
        }
      }
      forEachChild(n, scan)
    }
    scan(mod.parsed.file)
    return escaped ? undefined : local
  }

  function isAllowedOpObjectUse(mod: AnalysisMod, ident: ts.Identifier, allowBuilderArg: boolean): boolean {
    if (allowBuilderArg && (isVerifiedBuilderDirectOrSpreadArg(mod, ident) || isVerifiedBudgetCallArg(mod, ident, 1))) {
      return true
    }
    const cur = unwrapParentWrappers(ident)
    const parent = cur.parent
    if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== cur || parent.questionDotToken) {
      return false
    }
    const prop = parent.name.text
    if (prop === 'handler') return true
    if (prop === 'args' || prop === 'returns') {
      const access = unwrapParentWrappers(parent)
      return !(access.parent && ts.isCallExpression(access.parent) && access.parent.expression === access)
    }
    return false
  }

  function evalPureFiniteNumber(node: ts.Expression, mod: AnalysisMod, seen = new Set<string>()): number | undefined {
    const expr = unwrapExpression(node)
    if (ts.isNumericLiteral(expr)) {
      const n = Number(expr.text)
      return Number.isFinite(n) ? n : undefined
    }
    if (ts.isPrefixUnaryExpression(expr)) {
      const v = evalPureFiniteNumber(expr.operand, mod, seen)
      if (v === undefined) return undefined
      if (expr.operator === SK.PlusToken) return +v
      if (expr.operator === SK.MinusToken) return -v
      return undefined
    }
    if (ts.isBinaryExpression(expr)) {
      const l = evalPureFiniteNumber(expr.left, mod, seen)
      const r = evalPureFiniteNumber(expr.right, mod, seen)
      if (l === undefined || r === undefined) return undefined
      switch (expr.operatorToken.kind) {
        case SK.PlusToken: return Number.isFinite(l + r) ? l + r : undefined
        case SK.MinusToken: return Number.isFinite(l - r) ? l - r : undefined
        case SK.AsteriskToken: return Number.isFinite(l * r) ? l * r : undefined
        case SK.SlashToken: return r !== 0 && Number.isFinite(l / r) ? l / r : undefined
        default: return undefined
      }
    }
    if (ts.isIdentifier(expr)) {
      const imp = mod.parsed.imports.get(expr.text)
      if (imp) {
        if (imp.imported === '*' || isNameShadowedAt(expr, expr.text, 'import')) return undefined
        const nextFile = mod.resolve(imp.specifier)
        if (!nextFile || !runtimeSource.test(nextFile)) return undefined
        const key = `${nextFile}::${imp.imported}`
        if (seen.has(key)) return undefined
        const nextMod = readModuleForAnalysis(nextFile)
        if (!nextMod || nextMod.parsed.headerUnresolved.length > 0) return undefined
        const nextExp = nextMod.parsed.exports.get(imp.imported)
        if (!nextExp || nextExp.kind !== 'local' || nextExp.names.length !== 1) return undefined
        const nextLocal = resolveModuleLocalConst(nextMod, nextExp.names[0]!)
        if (!nextLocal) return undefined
        seen.add(key)
        const val = evalPureFiniteNumber(nextLocal.init, nextMod, seen)
        seen.delete(key)
        return val
      }
      if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return undefined
      const local = resolveModuleLocalConst(mod, expr.text)
      if (!local) return undefined
      const key = `${mod.parsed.file.fileName}::${expr.text}`
      if (seen.has(key)) return undefined
      seen.add(key)
      const val = evalPureFiniteNumber(local.init, mod, seen)
      seen.delete(key)
      return val
    }
    return undefined
  }

  function evalUnshadowedCapFlagIn(expr: ts.Expression, scopeRoots: readonly ts.Node[], mod: AnalysisMod): boolean | undefined {
    const flags = capabilityFlags()
    if (!flags) return undefined
    const capBindings = capabilityBindingNamesIn(mod)
    if (!capBindings.size) return undefined
    for (const cap of capBindings) {
      if (scopeRoots.some(root => hasLocalBindingDeclaration(root, cap))) return undefined
    }
    let unshadowed = true
    const check = (n: ts.Node) => {
      if (!unshadowed || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && capBindings.has(n.text) && isIdentifierReference(n) && isNameShadowedAt(n, n.text, 'import')) {
        unshadowed = false
        return
      }
      forEachChild(n, check)
    }
    check(expr)
    if (!unshadowed) return undefined
    return evalCapabilityFlagExpr(expr, capBindings, flags)
  }

  function extractSingleLocalFnIn(mod: AnalysisMod, name: string): ts.FunctionLikeDeclarationBase | undefined {
    const decls = mod.parsed.localDecls.get(name)
    if (!decls || decls.length !== 1) return undefined
    const decl = decls[0]!
    if (ts.isFunctionDeclaration(decl) && decl.body && !isNameMutatedInSubtree(mod.parsed.file, name)) return decl
    if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && decl.initializer && decl.parent
      && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & NF.Const) !== 0
      && !isNameMutatedInSubtree(mod.parsed.file, name)) {
      const init = unwrapExpression(decl.initializer)
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init
    }
    return undefined
  }

  function resolveExportedFnIn(
    targetFile: string,
    exportName: string,
    seen = new Set<string>(),
  ): { file: string, mod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase } | undefined {
    if (!runtimeSource.test(targetFile) || exportName === '*') return undefined
    const key = `${targetFile}::${exportName}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const mod = readModuleForAnalysis(targetFile)
    if (!mod || mod.parsed.headerUnresolved.length > 0) return undefined
    const exp = mod.parsed.exports.get(exportName)
    if (!exp) return undefined
    if (exp.kind === 'reexport') {
      const nextFile = mod.resolve(exp.specifier)
      return nextFile ? resolveExportedFnIn(nextFile, exp.imported, seen) : undefined
    }
    if (exp.names.length !== 1) return undefined
    const localName = exp.names[0]!
    const fn = extractSingleLocalFnIn(mod, localName)
    if (fn) return { file: targetFile, mod, fn }
    const imp = mod.parsed.imports.get(localName)
    if (imp && imp.imported !== '*') {
      const nextFile = mod.resolve(imp.specifier)
      if (nextFile) return resolveExportedFnIn(nextFile, imp.imported, seen)
    }
    return undefined
  }

  function resolveCalleeFnIn(
    currentFile: string,
    currentMod: AnalysisMod,
    callee: ts.Identifier,
  ): { file: string, mod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase } | undefined {
    const local = extractSingleLocalFnIn(currentMod, callee.text)
    if (local && !isNameShadowedAt(callee, callee.text, 'top-level-local')) {
      return { file: currentFile, mod: currentMod, fn: local }
    }
    const imp = currentMod.parsed.imports.get(callee.text)
    if (imp && imp.imported !== '*' && !isNameShadowedAt(callee, callee.text, 'import')) {
      const nextFile = currentMod.resolve(imp.specifier)
      if (nextFile) return resolveExportedFnIn(nextFile, imp.imported)
    }
    return undefined
  }

  function staticPropName(name: ts.PropertyName | undefined): string | undefined {
    if (!name) return undefined
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text
    return undefined
  }

  function resolveObjectLiteralHandlerProp(obj: ts.ObjectLiteralExpression): ts.FunctionLikeDeclarationBase | undefined {
    let handlerFn: ts.FunctionLikeDeclarationBase | undefined
    for (const prop of obj.properties) {
      if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
        if (staticPropName(prop.name) === 'handler' || (prop.name && ts.isComputedPropertyName(prop.name))) return undefined
        continue
      }
      if (ts.isSpreadAssignment(prop)) {
        handlerFn = undefined
        continue
      }
      if (prop.name && ts.isComputedPropertyName(prop.name)) {
        handlerFn = undefined
        continue
      }
      const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
      if (key === 'handler') {
        if (ts.isPropertyAssignment(prop)) {
          const init = unwrapExpression(prop.initializer)
          handlerFn = (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : undefined
        } else if (ts.isMethodDeclaration(prop)) {
          handlerFn = prop
        } else {
          handlerFn = undefined
        }
      }
    }
    return handlerFn
  }

  function isPureErrorClassDecl(cls: ts.ClassDeclaration, mod: AnalysisMod): boolean {
    const extendsClauses = cls.heritageClauses?.filter(h => h.token === SK.ExtendsKeyword) ?? []
    if (extendsClauses.length !== 1 || extendsClauses[0]!.types.length !== 1) return false
    const baseExpr = unwrapExpression(extendsClauses[0]!.types[0]!.expression)
    if (!ts.isIdentifier(baseExpr) || baseExpr.text !== 'Error') return false
    if (mod.parsed.imports.has('Error') || isNameShadowedAt(baseExpr, 'Error', 'global')
      || hasPropertyMutationInSubtree(mod.parsed.file, 'Error')) {
      return false
    }
    if (cls.name && (isNameMutatedInSubtree(mod.parsed.file, cls.name.text)
      || hasPropertyMutationInSubtree(mod.parsed.file, cls.name.text))) {
      return false
    }
    for (const member of cls.members) {
      if (ts.isConstructorDeclaration(member)) {
        if (!member.body || hasUnsafeParameters(member)) return false
        if (member.parameters.some(p => !ts.isIdentifier(p.name))) return false
        const paramNames = new Set(member.parameters.map(p => (p.name as ts.Identifier).text))
        for (const s of member.body.statements) {
          if (ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)
            && s.expression.expression.kind === SK.SuperKeyword
            && s.expression.arguments.every(arg => !ts.isSpreadElement(arg) && isPureCtorSuperArg(arg, paramNames))) {
            continue
          }
          return false
        }
        continue
      }
      return false
    }
    return true
  }

  function isPureErrorClassIdent(ident: ts.Identifier, mod: AnalysisMod, seen = new Set<string>()): boolean {
    const name = ident.text
    const imp = mod.parsed.imports.get(name)
    if (!imp && statelessBuiltinErrorClasses.has(name) && !isNameShadowedAt(ident, name, 'global')
      && !hasPropertyMutationInSubtree(mod.parsed.file, name)) {
      return true
    }
    if (imp) {
      if (imp.imported === '*' || isNameShadowedAt(ident, name, 'import')) return false
      const nextFile = mod.resolve(imp.specifier)
      if (!nextFile) return false
      if (isLockedStatelessErrorClass(nextFile, imp.specifier, imp.imported)) return true
      if (!runtimeSource.test(nextFile)) return false
      const key = `err:${nextFile}::${imp.imported}`
      if (seen.has(key)) return false
      const nextMod = readModuleForAnalysis(nextFile)
      if (!nextMod || nextMod.parsed.headerUnresolved.length > 0) return false
      const nextExp = nextMod.parsed.exports.get(imp.imported)
      if (!nextExp || nextExp.kind !== 'local' || nextExp.names.length !== 1) return false
      const decls = nextMod.parsed.localDecls.get(nextExp.names[0]!)
      if (!decls || decls.length !== 1 || !ts.isClassDeclaration(decls[0]!)) return false
      seen.add(key)
      const ok = isPureErrorClassDecl(decls[0]!, nextMod)
      seen.delete(key)
      return ok
    }
    if (isNameShadowedAt(ident, name, 'top-level-local')) return false
    const decls = mod.parsed.localDecls.get(name)
    if (!decls || decls.length !== 1 || !ts.isClassDeclaration(decls[0]!)) return false
    const key = `err:${mod.parsed.file.fileName}::${name}`
    if (seen.has(key)) return false
    seen.add(key)
    const ok = isPureErrorClassDecl(decls[0]!, mod)
    seen.delete(key)
    return ok
  }

  function isZeroEffectPureExprIn(
    node: ts.Expression,
    currentFile: string,
    currentMod: AnalysisMod,
    seenHelpers: Set<string>,
    allowCtxIdent?: string,
    knownStringParams?: ReadonlySet<string>,
    nonEscapingIdents?: ReadonlySet<string>,
  ): boolean {
    const expr = unwrapExpression(node)
    if (primitive(expr) || expr.kind === SK.UndefinedKeyword) return true
    if (ts.isIdentifier(expr)) {
      if (allowCtxIdent && expr.text === allowCtxIdent) return false
      if (nonEscapingIdents?.has(expr.text)) return false
      return true
    }
    if (ts.isPrefixUnaryExpression(expr)) {
      if (expr.operator === SK.PlusPlusToken || expr.operator === SK.MinusMinusToken) return false
      if (coercingPrefixOps.has(expr.operator) && containsObjectOrArrayLiteral(expr.operand)) return false
      return isZeroEffectPureExprIn(expr.operand, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
    }
    if (ts.isTypeOfExpression(expr)) {
      return isZeroEffectPureExprIn(expr.expression, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
    }
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind
      if (isAssignmentOperator(op) || op === SK.CommaToken) return false
      if (op === SK.InstanceOfKeyword) {
        const rhs = unwrapExpression(expr.right)
        return ts.isIdentifier(rhs) && isPureErrorClassIdent(rhs, currentMod)
          && isZeroEffectPureExprIn(expr.left, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
      }
      if (op === SK.InKeyword) {
        // Only permit `'prop' in error.data` when guarded on the left of an enclosing `&&` by `error instanceof ConvexError`.
        const lhs = unwrapExpression(expr.left)
        const rhs = unwrapExpression(expr.right)
        if (!ts.isStringLiteralLike(lhs) || !ts.isPropertyAccessExpression(rhs) || rhs.questionDotToken || rhs.name.text !== 'data') {
          return false
        }
        const errRecv = unwrapExpression(rhs.expression)
        if (!ts.isIdentifier(errRecv)) return false
        const hasConvexErrorGuard = (n: ts.Node): boolean => {
          let cur: ts.Node | undefined = n
          while (cur?.parent) {
            const p = cur.parent
            if (ts.isBinaryExpression(p) && p.operatorToken.kind === SK.AmpersandAmpersandToken && p.right === cur) {
              const containsGuard = (sub: ts.Expression): boolean => {
                const u = unwrapExpression(sub)
                if (ts.isBinaryExpression(u) && u.operatorToken.kind === SK.AmpersandAmpersandToken) {
                  return containsGuard(u.left) || containsGuard(u.right)
                }
                if (ts.isBinaryExpression(u) && u.operatorToken.kind === SK.InstanceOfKeyword) {
                  const gl = unwrapExpression(u.left)
                  const gr = unwrapExpression(u.right)
                  if (ts.isIdentifier(gl) && gl.text === errRecv.text && ts.isIdentifier(gr)) {
                    const gImp = currentMod.parsed.imports.get(gr.text)
                    return Boolean(gImp && !isNameShadowedAt(gr, gr.text, 'import')
                      && isLockedStatelessErrorClass(currentMod.resolve(gImp.specifier), gImp.specifier, gImp.imported))
                  }
                }
                return false
              }
              if (containsGuard(p.left)) return true
            }
            cur = p
          }
          return false
        }
        return hasConvexErrorGuard(expr)
          && isZeroEffectPureExprIn(expr.right, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
      }
      if (coercingBinaryOps.has(op)
        && (containsObjectOrArrayLiteral(expr.left) || containsObjectOrArrayLiteral(expr.right))) {
        return false
      }
      return isZeroEffectPureExprIn(expr.left, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
        && isZeroEffectPureExprIn(expr.right, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
    }
    if (ts.isConditionalExpression(expr)) {
      return isZeroEffectPureExprIn(expr.condition, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
        && isZeroEffectPureExprIn(expr.whenTrue, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
        && isZeroEffectPureExprIn(expr.whenFalse, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
    }
    if (ts.isTemplateExpression(expr)) {
      return expr.templateSpans.every(span => !containsObjectOrArrayLiteral(span.expression)
        && isZeroEffectPureExprIn(span.expression, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
    }
    if (ts.isPropertyAccessExpression(expr)) {
      if (nonEscapingIdents && nonEscapingIdents.size > 0) {
        let root: ts.Expression = expr
        let hasOptional = false
        while (ts.isPropertyAccessExpression(root)) {
          if (root.questionDotToken) hasOptional = true
          root = unwrapExpression(root.expression)
        }
        if (ts.isIdentifier(root) && nonEscapingIdents.has(root.text)) {
          return !hasOptional && (expr.name.text === 'length' || expr.name.text === 'isDone')
        }
      }
      return isZeroEffectPureExprIn(expr.expression, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
    }
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.every((prop) => {
        if (ts.isSpreadAssignment(prop) || ts.isMethodDeclaration(prop)
          || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
          return false
        }
        if (prop.name && ts.isComputedPropertyName(prop.name)) return false
        const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
        if (!key || forbiddenCoercionObjectKeys.has(key)) return false
        if (ts.isPropertyAssignment(prop)) {
          return isZeroEffectPureExprIn(prop.initializer, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents)
        }
        if (ts.isShorthandPropertyAssignment(prop)) {
          return (!allowCtxIdent || prop.name.text !== allowCtxIdent)
            && !nonEscapingIdents?.has(prop.name.text)
        }
        return false
      })
    }
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.every(el => !ts.isSpreadElement(el)
        && isZeroEffectPureExprIn(el, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
    }
    if (ts.isNewExpression(expr) && ts.isIdentifier(expr.expression)) {
      return isPureErrorClassIdent(expr.expression, currentMod)
        && (expr.arguments ?? []).every(arg => !ts.isSpreadElement(arg)
          && isZeroEffectPureExprIn(arg, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
    }
    if (ts.isCallExpression(expr)) {
      if (ts.isIdentifier(expr.expression)) {
        const helper = resolveCalleeFnIn(currentFile, currentMod, expr.expression)
        if (!helper || !expr.arguments.every(arg => !ts.isSpreadElement(arg)
          && isZeroEffectPureExprIn(arg, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))) {
          return false
        }
        return isZeroEffectPureReturnHelper(helper.file, helper.mod, helper.fn, seenHelpers)
      }
      if (ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken) {
        const recv = unwrapExpression(expr.expression.expression)
        const method = expr.expression.name.text
        if (ts.isIdentifier(recv) && recv.text === 'Number' && !isNameShadowedAt(recv, 'Number', 'global')
          && !hasPropertyMutationInSubtree(currentMod.parsed.file, 'Number')
          && (method === 'isSafeInteger' || method === 'isInteger' || method === 'isFinite' || method === 'isNaN')) {
          return expr.arguments.every(arg => !ts.isSpreadElement(arg)
            && isZeroEffectPureExprIn(arg, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
        }
        if (ts.isIdentifier(recv) && recv.text === 'Array' && !isNameShadowedAt(recv, 'Array', 'global')
          && !hasPropertyMutationInSubtree(currentMod.parsed.file, 'Array') && method === 'isArray') {
          return expr.arguments.every(arg => !ts.isSpreadElement(arg)
            && isZeroEffectPureExprIn(arg, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
        }
        if (ts.isArrayLiteralExpression(recv)
          && (method === 'includes' || method === 'indexOf' || method === 'lastIndexOf')
          && recv.elements.every(el => !ts.isSpreadElement(el)
            && isZeroEffectPureExprIn(el, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
          && expr.arguments.every(arg => !ts.isSpreadElement(arg)
            && isZeroEffectPureExprIn(arg, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))) {
          return true
        }
        if ((method === 'trim' || method === 'toLowerCase' || method === 'toUpperCase')
          && expr.arguments.length === 0
          && (ts.isStringLiteralLike(recv)
            || (ts.isTemplateExpression(recv)
              && isZeroEffectPureExprIn(recv, currentFile, currentMod, seenHelpers, allowCtxIdent, knownStringParams, nonEscapingIdents))
            || (ts.isIdentifier(recv) && Boolean(knownStringParams?.has(recv.text))
              && (!allowCtxIdent || recv.text !== allowCtxIdent)
              && !nonEscapingIdents?.has(recv.text)))) {
          return true
        }
      }
    }
    return false
  }

  function isZeroEffectPureReturnHelper(
    targetFile: string,
    mod: AnalysisMod,
    fn: ts.FunctionLikeDeclarationBase,
    seen: Set<string>,
  ): boolean {
    if (!fn.body || fn.asteriskToken || (ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))) {
      return false
    }
    if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
    const key = `ret:${targetFile}:${fn.pos}`
    if (seen.has(key)) return false
    seen.add(key)
    let ok = false
    if (!ts.isBlock(fn.body)) {
      ok = isZeroEffectPureExprIn(fn.body, targetFile, mod, seen)
    } else if (fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]!) && fn.body.statements[0]!.expression) {
      ok = isZeroEffectPureExprIn(fn.body.statements[0]!.expression, targetFile, mod, seen)
    }
    seen.delete(key)
    return ok
  }

  function isZeroEffectAlwaysThrowHelper(
    targetFile: string,
    mod: AnalysisMod,
    fn: ts.FunctionLikeDeclarationBase,
    seen: Set<string>,
  ): boolean {
    if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken
      || (ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))) {
      return false
    }
    if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
    const key = `throw:${targetFile}:${fn.pos}`
    if (seen.has(key)) return false
    seen.add(key)
    let ok = false
    for (const stmt of fn.body.statements) {
      if (ts.isThrowStatement(stmt) && stmt.expression && isZeroEffectPureExprIn(stmt.expression, targetFile, mod, seen)) {
        ok = true
        break
      }
      return false
    }
    seen.delete(key)
    return ok
  }

  function isZeroEffectAlwaysThrowBlock(
    block: ts.Block,
    currentFile: string,
    currentMod: AnalysisMod,
    seen: Set<string>,
    allowCtxIdent?: string,
    knownStringParams?: ReadonlySet<string>,
  ): boolean {
    const stmtAlwaysThrows = (stmt: ts.Statement): boolean => {
      if (ts.isThrowStatement(stmt)) {
        return !stmt.expression || isZeroEffectPureExprIn(stmt.expression, currentFile, currentMod, seen, allowCtxIdent, knownStringParams)
      }
      if (ts.isBlock(stmt)) {
        return isZeroEffectAlwaysThrowBlock(stmt, currentFile, currentMod, seen, allowCtxIdent, knownStringParams)
      }
      if (ts.isExpressionStatement(stmt)) {
        const call = unwrapExpression(stmt.expression)
        if (ts.isCallExpression(call) && ts.isIdentifier(call.expression)
          && call.arguments.every(arg => !ts.isSpreadElement(arg)
            && isZeroEffectPureExprIn(arg, currentFile, currentMod, seen, allowCtxIdent, knownStringParams))) {
          const helper = resolveCalleeFnIn(currentFile, currentMod, call.expression)
          return Boolean(helper && isZeroEffectAlwaysThrowHelper(helper.file, helper.mod, helper.fn, seen))
        }
      }
      return false
    }
    for (const stmt of block.statements) {
      if (stmtAlwaysThrows(stmt)) return true
      if (ts.isIfStatement(stmt)) {
        if (!isZeroEffectPureExprIn(stmt.expression, currentFile, currentMod, seen, allowCtxIdent, knownStringParams)) return false
        const thenThrows = stmtAlwaysThrows(stmt.thenStatement)
        if (!thenThrows) return false
        if (stmt.elseStatement) {
          return stmtAlwaysThrows(stmt.elseStatement)
        }
        continue
      }
      return false
    }
    return false
  }

  function isZeroEffectValidationHelper(
    targetFile: string,
    mod: AnalysisMod,
    fn: ts.FunctionLikeDeclarationBase,
    seen: Set<string>,
    stringArgIndices?: ReadonlySet<number>,
  ): boolean {
    if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken
      || (ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))) {
      return false
    }
    if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
    const knownStringParams = new Set<string>()
    if (stringArgIndices) {
      for (let i = 0; i < fn.parameters.length; i++) {
        if (!stringArgIndices.has(i)) continue
        const pName = (fn.parameters[i]!.name as ts.Identifier).text
        if (!isNameMutatedInSubtree(fn, pName)) knownStringParams.add(pName)
      }
    }
    const key = `val:${targetFile}:${fn.pos}:${[...knownStringParams].sort().join(',')}`
    if (seen.has(key)) return false
    seen.add(key)
    let ok = true
    for (const stmt of fn.body.statements) {
      if (ts.isIfStatement(stmt)) {
        if (!isZeroEffectPureExprIn(stmt.expression, targetFile, mod, seen, undefined, knownStringParams)
          || !isZeroEffectAlwaysThrowBlock(ts.isBlock(stmt.thenStatement) ? stmt.thenStatement : ts.factory.createBlock([stmt.thenStatement]), targetFile, mod, seen, undefined, knownStringParams)
          || stmt.elseStatement) {
          ok = false
          break
        }
        continue
      }
      if (ts.isReturnStatement(stmt)) {
        if (stmt.expression && !isZeroEffectPureExprIn(stmt.expression, targetFile, mod, seen, undefined, knownStringParams)) {
          ok = false
          break
        }
        continue
      }
      ok = false
      break
    }
    seen.delete(key)
    return ok
  }

  let cachedWorkspaceRuntimeFiles: string[] | undefined
  function workspaceRuntimeFiles(): string[] {
    if (cachedWorkspaceRuntimeFiles) return cachedWorkspaceRuntimeFiles
    const skipDirs = new Set(['node_modules', '.git', '.nuxt', '.output', 'dist', 'coverage', 'docs', 'tests', 'e2e', 'scripts', 'efforts', '_generated'])
    const found: string[] = []
    const walk = (absDir: string, relPrefix: string) => {
      let entries: ReturnType<typeof readdirSync>
      try {
        entries = readdirSync(absDir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const name = String(entry.name)
        if (entry.isDirectory()) {
          if (skipDirs.has(name)) continue
          walk(join(absDir, name), relPrefix ? `${relPrefix}/${name}` : name)
        } else if (entry.isFile()) {
          const rel = relPrefix ? `${relPrefix}/${name}` : name
          if (runtimeSource.test(rel) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel)) {
            found.push(rel)
          }
        }
      }
    }
    walk(root, '')
    cachedWorkspaceRuntimeFiles = found
    return found
  }

  const workspaceImmutableReceiptCache = new Map<string, boolean>()

  function isWorkspaceImmutableReceiptExport(
    targetFile: string,
    exportedName: string,
    targetMod: AnalysisMod,
    targetLocalName: string,
    targetLocal: { decl: ts.VariableDeclaration, init: ts.Expression },
  ): boolean {
    const cacheKey = `${targetFile}::${exportedName}`
    if (workspaceImmutableReceiptCache.has(cacheKey)) return workspaceImmutableReceiptCache.get(cacheKey)!
    const finish = (ok: boolean): boolean => {
      workspaceImmutableReceiptCache.set(cacheKey, ok)
      return ok
    }
    // Require explicit `as const` around a plain primitive-valued non-thenable object literal.
    let rawInit: ts.Expression = targetLocal.init
    while (ts.isParenthesizedExpression(rawInit)) rawInit = rawInit.expression
    if (!ts.isAsExpression(rawInit) || !ts.isTypeReferenceNode(rawInit.type)
      || !ts.isIdentifier(rawInit.type.typeName) || rawInit.type.typeName.text !== 'const') {
      return finish(false)
    }
    const objInit = unwrapExpression(rawInit.expression)
    if (!ts.isObjectLiteralExpression(objInit) || !objInit.properties.length) return finish(false)
    const allPrimitiveNonThen = objInit.properties.every((prop) => {
      if (!ts.isPropertyAssignment(prop) || ts.isComputedPropertyName(prop.name)) return false
      const key = staticPropName(prop.name)
      if (!key || key === 'then') return false
      return isPureNonThenableValue(prop.initializer, targetMod, new Set([cacheKey]), 'primitive-only')
    })
    if (!allPrimitiveNonThen) return finish(false)

    // In the defining module, the binding must never be referenced outside its declaration / top-level named export specifiers.
    if (hasPropertyMutationInSubtree(targetMod.parsed.file, targetLocalName)) return finish(false)
    const exportedAliases = new Set<string>([exportedName])
    for (const [expName, exp] of targetMod.parsed.exports) {
      if (exp.kind === 'local' && exp.names.includes(targetLocalName)) exportedAliases.add(expName)
    }
    for (const stmt of targetMod.parsed.file.statements) {
      if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) continue
          if ((el.propertyName ?? el.name).text === targetLocalName) {
            exportedAliases.add(el.name.text)
          }
        }
      }
    }
    let usedInDefiningMod = false
    const checkDefMod = (n: ts.Node) => {
      if (usedInDefiningMod || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && n.text === targetLocalName && n !== targetLocal.decl.name
        && isIdentifierReference(n) && !isNameShadowedAt(n, targetLocalName, 'top-level-local')) {
        const isTopLevelNamedExportSpec = Boolean(
          n.parent && ts.isExportSpecifier(n.parent) && !n.parent.isTypeOnly
          && (n.parent.propertyName ?? n.parent.name) === n
          && n.parent.parent && ts.isNamedExports(n.parent.parent)
          && n.parent.parent.parent && ts.isExportDeclaration(n.parent.parent.parent)
          && !n.parent.parent.parent.moduleSpecifier
          && n.parent.parent.parent.parent === targetMod.parsed.file,
        )
        if (!isTopLevelNamedExportSpec) {
          usedInDefiningMod = true
          return
        }
      }
      forEachChild(n, checkDefMod)
    }
    checkDefMod(targetMod.parsed.file)
    if (usedInDefiningMod) return finish(false)

    const allFiles = workspaceRuntimeFiles()
    const fileTextCache = new Map<string, string>()
    const readRawText = (rel: string): string => {
      if (fileTextCache.has(rel)) return fileTextCache.get(rel)!
      let text: string
      try {
        text = readFileSync(join(root, rel), 'utf8')
      } catch {
        text = ''
      }
      fileTextCache.set(rel, text)
      return text
    }

    const moduleNeedle = (rel: string): string => {
      const base = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.[cm]?[jt]sx?$/u, '')
      if (base !== 'index') return base
      const parts = rel.split('/')
      return parts.length >= 2 ? parts[parts.length - 2]! : 'index'
    }

    const findImportersOf = (
      fromFile: string,
      symbolName: string,
    ): { ok: boolean, importers: Array<{ file: string, mod: AnalysisMod, localName: string }> } => {
      const baseNoExt = fromFile.slice(fromFile.lastIndexOf('/') + 1).replace(/\.[cm]?[jt]sx?$/u, '')
      const isIndexFile = baseNoExt === 'index'
      const needle = moduleNeedle(fromFile)
      const importers: Array<{ file: string, mod: AnalysisMod, localName: string }> = []
      for (const rel of allFiles) {
        if (rel === fromFile) continue
        const raw = readRawText(rel)
        const mayReference = raw.includes(needle)
          || raw.includes(symbolName)
          || (isIndexFile && (raw.includes('index') || /['"`]\.\.?(?:\/[^'"`\n]*)?['"`]/u.test(raw)))
          || /\bimport\s*(?:(?:\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/|\/\/[^\n]*\n)\s*)*\(/u.test(raw)
          || /['"`]\.\.?(?:\/\.\.)*\/?['"`]/u.test(raw)
        if (!mayReference) continue
        const fMod = readModuleForAnalysis(rel)
        if (!fMod) return { ok: false, importers: [] }
        // Reject wildcard re-exports, namespace imports, re-exports of the symbol, or dynamic imports of `fromFile`.
        for (const wild of fMod.parsed.wildcardReexports) {
          if (fMod.resolve(wild.specifier) === fromFile) return { ok: false, importers: [] }
        }
        for (const exp of fMod.parsed.exports.values()) {
          if (exp.kind === 'reexport' && fMod.resolve(exp.specifier) === fromFile
            && (exp.imported === symbolName || exp.imported === '*')) {
            return { ok: false, importers: [] }
          }
        }
        let hasDynamicImport = false
        const scanDyn = (n: ts.Node) => {
          if (hasDynamicImport || isTypeSyntaxNode(n)) return
          if (ts.isCallExpression(n) && n.expression.kind === SK.ImportKeyword) {
            const arg = n.arguments[0] ? unwrapExpression(n.arguments[0]) : undefined
            if (!arg || !ts.isStringLiteralLike(arg) || fMod.resolve(arg.text) === fromFile) {
              hasDynamicImport = true
              return
            }
          }
          forEachChild(n, scanDyn)
        }
        scanDyn(fMod.parsed.file)
        if (hasDynamicImport) return { ok: false, importers: [] }

        for (const [localName, imp] of fMod.parsed.imports) {
          if (fMod.resolve(imp.specifier) !== fromFile) continue
          if (imp.imported === '*') return { ok: false, importers: [] }
          if (imp.imported === symbolName) {
            if (fMod.parsed.headerUnresolved.length > 0) return { ok: false, importers: [] }
            if (isLocallyExportedName(fMod, localName)) return { ok: false, importers: [] }
            importers.push({ file: rel, mod: fMod, localName })
          }
        }
      }
      return { ok: true, importers }
    }

    type FlowItem =
      | { kind: 'binding', file: string, mod: AnalysisMod, name: string, scope: ts.Node, declNode?: ts.Node, wrappedProp?: string }
      | { kind: 'fn-return', file: string, mod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase, wrappedProp?: string }
      | { kind: 'error-class', file: string, mod: AnalysisMod, className: string, propName: string, wrappedProp?: string }

    const queue: FlowItem[] = []
    const visited = new Set<string>()
    const enqueue = (item: FlowItem) => {
      const k = item.kind === 'binding'
        ? `b:${item.file}:${item.scope.pos}:${item.name}:${item.wrappedProp ?? ''}`
        : item.kind === 'fn-return'
          ? `f:${item.file}:${item.fn.pos}:${item.wrappedProp ?? ''}`
          : `e:${item.file}:${item.className}:${item.propName}:${item.wrappedProp ?? ''}`
      if (visited.has(k)) return
      visited.add(k)
      queue.push(item)
    }

    for (const expAlias of exportedAliases) {
      const rootImporters = findImportersOf(targetFile, expAlias)
      if (!rootImporters.ok) return finish(false)
      for (const imp of rootImporters.importers) {
        enqueue({ kind: 'binding', file: imp.file, mod: imp.mod, name: imp.localName, scope: imp.mod.parsed.file })
      }
    }

    const findEnclosingFunction = (node: ts.Node): ts.FunctionLikeDeclarationBase | undefined => {
      let cur = node.parent
      while (cur) {
        if (ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur)
          || ts.isArrowFunction(cur) || ts.isMethodDeclaration(cur)) {
          return cur
        }
        cur = cur.parent
      }
      return undefined
    }

    const findOutermostFunction = (node: ts.Node): ts.FunctionLikeDeclarationBase | undefined => {
      let cur = node.parent
      let outer: ts.FunctionLikeDeclarationBase | undefined
      while (cur) {
        if (ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur)
          || ts.isArrowFunction(cur) || ts.isMethodDeclaration(cur)) {
          outer = cur
        }
        cur = cur.parent
      }
      return outer
    }

    const isTopLevelConstVarDecl = (
      mod: AnalysisMod,
      decl: ts.Node | undefined,
    ): decl is ts.VariableDeclaration & { name: ts.Identifier } => Boolean(
      decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name)
      && decl.parent && ts.isVariableDeclarationList(decl.parent)
      && (decl.parent.flags & NF.Const) !== 0
      && decl.parent.parent && ts.isVariableStatement(decl.parent.parent)
      && decl.parent.parent.parent === mod.parsed.file,
    )

    const checkValueUse = (
      file: string,
      mod: AnalysisMod,
      node: ts.Node,
      wrappedProp: string | undefined,
    ): boolean => {
      const cur = unwrapParentWrappers(node)
      const parent = cur.parent
      if (!parent) return false

      // Arg 2 (`unavailable`) of a verified `budgetLearnMutation(...)` call bound to an unexported non-escaping top-level const.
      if (!wrappedProp && isVerifiedBudgetCallArg(mod, cur, 2)) {
        const budgetCall = cur.parent as ts.CallExpression
        const budgetDecl = unwrapParentWrappers(budgetCall).parent
        if (isTopLevelConstVarDecl(mod, budgetDecl)) {
          return traceBudgetConstReturn(file, mod, budgetDecl.name.text, budgetDecl.name, undefined)
        }
        return false
      }

      // Await passes through the resolved value.
      if (ts.isAwaitExpression(parent) && parent.expression === cur) {
        return checkValueUse(file, mod, parent, wrappedProp)
      }

      // Property read on the value: safe if non-mutating and does not extract `wrappedProp`.
      if (ts.isPropertyAccessExpression(parent) && parent.expression === cur) {
        const prop = parent.name.text
        const access = unwrapParentWrappers(parent)
        const ap = access.parent
        if (ap && ts.isBinaryExpression(ap) && isAssignmentOperator(ap.operatorToken.kind) && ap.left === access) return false
        if (ap && (ts.isPrefixUnaryExpression(ap) || ts.isPostfixUnaryExpression(ap))
          && (ap.operator === SK.PlusPlusToken || ap.operator === SK.MinusMinusToken)) {
          return false
        }
        if (ap && ts.isDeleteExpression(ap)) return false
        if (ap && ts.isCallExpression(ap) && ap.expression === access) return false
        if (wrappedProp && prop === wrappedProp) {
          return checkValueUse(file, mod, access, undefined)
        }
        // Receipt own fields are all primitives (or wrapper's non-receipt fields don't carry the receipt).
        return true
      }

      // Object spread `{ ...receipt }` copies primitive fields into a fresh object.
      if (!wrappedProp && ts.isSpreadAssignment(parent) && parent.expression === cur) return true

      // Pure truthiness / nullish / comparison checks.
      if (ts.isIfStatement(parent) && parent.expression === cur) return true
      if (ts.isPrefixUnaryExpression(parent) && parent.operator === SK.ExclamationToken) return true
      if (ts.isBinaryExpression(parent)) {
        const op = parent.operatorToken.kind
        if (op === SK.EqualsEqualsEqualsToken || op === SK.ExclamationEqualsEqualsToken
          || op === SK.EqualsEqualsToken || op === SK.ExclamationEqualsToken) {
          return true
        }
        if (op === SK.QuestionQuestionToken || op === SK.BarBarToken || op === SK.AmpersandAmpersandToken) {
          return checkValueUse(file, mod, parent, wrappedProp)
        }
      }
      if (ts.isConditionalExpression(parent)) {
        if (parent.condition === cur) return true
        return checkValueUse(file, mod, parent, wrappedProp)
      }

      // Bound to a local `const` variable (plain identifier or non-extracting destructuring).
      if (ts.isVariableDeclaration(parent) && parent.initializer && unwrapExpression(parent.initializer) === unwrapExpression(cur as ts.Expression)) {
        if (!parent.parent || !ts.isVariableDeclarationList(parent.parent) || (parent.parent.flags & NF.Const) === 0) return false
        const scope = findEnclosingFunction(parent) ?? mod.parsed.file
        if (ts.isIdentifier(parent.name)) {
          if (scope === mod.parsed.file && isLocallyExportedName(mod, parent.name.text)) return false
          enqueue({ kind: 'binding', file, mod, name: parent.name.text, scope, declNode: parent.name, wrappedProp })
          return true
        }
        if (wrappedProp && ts.isObjectBindingPattern(parent.name)) {
          for (const el of parent.name.elements) {
            if (el.dotDotDotToken || (el.propertyName && ts.isComputedPropertyName(el.propertyName))) return false
            const key = el.propertyName ? staticPropName(el.propertyName) : (ts.isIdentifier(el.name) ? el.name.text : undefined)
            if (!key) return false
            if (key === wrappedProp) {
              if (!ts.isIdentifier(el.name)) return false
              if (scope === mod.parsed.file && isLocallyExportedName(mod, el.name.text)) return false
              enqueue({ kind: 'binding', file, mod, name: el.name.text, scope, declNode: el.name, wrappedProp: undefined })
            }
          }
          return true
        }
        return false
      }

      // Wrapped inside a plain object literal `{ ..., receipt: cur }` that is immediately returned.
      if (!wrappedProp && (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent))
        && parent.parent && ts.isObjectLiteralExpression(parent.parent)) {
        const key = ts.isShorthandPropertyAssignment(parent) ? parent.name.text : staticPropName(parent.name)
        if (!key || (ts.isPropertyAssignment(parent) && ts.isComputedPropertyName(parent.name))) return false
        return checkValueUse(file, mod, parent.parent, key)
      }

      // Returned from an enclosing function (or concise arrow body).
      if (ts.isReturnStatement(parent) && parent.expression && unwrapExpression(parent.expression) === unwrapExpression(cur as ts.Expression)) {
        const fn = findEnclosingFunction(parent)
        if (!fn) return false
        enqueue({ kind: 'fn-return', file, mod, fn, wrappedProp })
        return true
      }
      if (ts.isArrowFunction(parent) && parent.body === cur) {
        enqueue({ kind: 'fn-return', file, mod, fn: parent, wrappedProp })
        return true
      }

      // Thrown via an unexported local `class X extends Error { constructor(readonly prop) { super(<pure-primitive>) } }`.
      if (ts.isNewExpression(parent) && parent.arguments?.length === 1 && parent.arguments[0] === cur
        && ts.isIdentifier(parent.expression)) {
        const errClassName = parent.expression.text
        if (isLocallyExportedName(mod, errClassName)
          || isNameShadowedAt(parent.expression, errClassName, 'top-level-local')
          || isNameMutatedInSubtree(mod.parsed.file, errClassName)
          || hasPropertyMutationInSubtree(mod.parsed.file, errClassName)) {
          return false
        }
        const decls = mod.parsed.localDecls.get(errClassName)
        if (!decls || decls.length !== 1 || !ts.isClassDeclaration(decls[0]!)) return false
        const cls = decls[0]!
        const extendsClauses = cls.heritageClauses?.filter(h => h.token === SK.ExtendsKeyword) ?? []
        if (extendsClauses.length !== 1 || extendsClauses[0]!.types.length !== 1) return false
        const baseExpr = unwrapExpression(extendsClauses[0]!.types[0]!.expression)
        if (!ts.isIdentifier(baseExpr) || baseExpr.text !== 'Error'
          || mod.parsed.imports.has('Error')
          || isNameShadowedAt(baseExpr, 'Error', 'global')
          || hasPropertyMutationInSubtree(mod.parsed.file, 'Error')) {
          return false
        }
        if (cls.members.length !== 1 || !ts.isConstructorDeclaration(cls.members[0]!)) return false
        const ctor = cls.members[0]!
        if (ctor.parameters.length !== 1 || !ts.isIdentifier(ctor.parameters[0]!.name) || hasUnsafeParameters(ctor)) return false
        const propName = ctor.parameters[0]!.name.text
        const hasReadonly = Boolean(ts.getModifiers(ctor.parameters[0]!)?.some(m => m.kind === SK.ReadonlyKeyword))
        if (!hasReadonly || !ctor.body || ctor.body.statements.length !== 1) return false
        const onlyStmt = ctor.body.statements[0]!
        if (!ts.isExpressionStatement(onlyStmt) || !ts.isCallExpression(onlyStmt.expression)
          || onlyStmt.expression.expression.kind !== SK.SuperKeyword
          || !onlyStmt.expression.arguments.every(arg => !ts.isSpreadElement(arg) && isPurePrimitiveConstExpr(unwrapExpression(arg)))) {
          return false
        }
        const throwParent = unwrapParentWrappers(parent).parent
        if (!throwParent || !ts.isThrowStatement(throwParent)) return false
        enqueue({ kind: 'error-class', file, mod, className: errClassName, propName, wrappedProp })
        return true
      }

      return false
    }

    const traceCallbackParamInCallee = (
      calleeFile: string,
      calleeMod: AnalysisMod,
      calleeFn: ts.FunctionLikeDeclarationBase,
      paramIdx: number,
      callSiteFile: string,
      callSiteMod: AnalysisMod,
      callSiteExpr: ts.CallExpression,
      wrappedProp: string | undefined,
    ): boolean => {
      const p = calleeFn.parameters[paramIdx]
      if (!p || !ts.isIdentifier(p.name) || !calleeFn.body
        || Boolean(calleeFn.asteriskToken) || hasUnsafeParameters(calleeFn)) {
        return false
      }
      const cbName = p.name.text
      if (isNameMutatedInSubtree(calleeFn, cbName) || hasPropertyMutationInSubtree(calleeFn, cbName)
        || hasLocalBindingDeclaration(calleeFn.body, cbName)) {
        return false
      }
      const localVars = new Set<string>()
      let ok = true
      const checkCbValueUse = (node: ts.Node): boolean => {
        const cur = unwrapParentWrappers(node)
        const parent = cur.parent
        if (!parent) return false
        if (ts.isAwaitExpression(parent) && parent.expression === cur) return checkCbValueUse(parent)
        if (ts.isIfStatement(parent) && parent.expression === cur) return true
        if (ts.isPrefixUnaryExpression(parent) && parent.operator === SK.ExclamationToken) return true
        if (ts.isBinaryExpression(parent)) {
          const op = parent.operatorToken.kind
          if (op === SK.EqualsEqualsEqualsToken || op === SK.ExclamationEqualsEqualsToken
            || op === SK.EqualsEqualsToken || op === SK.ExclamationEqualsToken) {
            return true
          }
          if (op === SK.AmpersandAmpersandToken || op === SK.BarBarToken) {
            return checkCbValueUse(parent)
          }
        }
        if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
          && parent.parent && ts.isVariableDeclarationList(parent.parent)
          && (parent.parent.flags & NF.Const) !== 0) {
          localVars.add(parent.name.text)
          return true
        }
        if (ts.isReturnStatement(parent) && findEnclosingFunction(parent) === calleeFn) {
          return checkValueUse(callSiteFile, callSiteMod, callSiteExpr, wrappedProp)
        }
        return false
      }
      const scanCb = (n: ts.Node) => {
        if (!ok || isTypeSyntaxNode(n)) return
        if (ts.isIdentifier(n) && n.text === cbName && n !== p.name && isIdentifierReference(n)) {
          const cur = unwrapParentWrappers(n)
          const parent = cur.parent
          if (parent && ts.isCallExpression(parent) && parent.expression === cur) {
            if (!checkCbValueUse(parent)) ok = false
            return
          }
          ok = false
          return
        }
        forEachChild(n, scanCb)
      }
      scanCb(calleeFn.body)
      if (!ok) return false
      for (const vName of localVars) {
        if (countLocalBindingDeclarations(calleeFn, vName) !== 1
          || isNameMutatedInSubtree(calleeFn, vName) || hasPropertyMutationInSubtree(calleeFn, vName)) {
          return false
        }
        const scanVar = (n: ts.Node) => {
          if (!ok || isTypeSyntaxNode(n)) return
          if (ts.isIdentifier(n) && n.text === vName && isIdentifierReference(n)) {
            if (n.parent && ts.isVariableDeclaration(n.parent) && n.parent.name === n) return
            if (!checkCbValueUse(n)) ok = false
            return
          }
          forEachChild(n, scanVar)
        }
        scanVar(calleeFn.body)
        if (!ok) return false
      }
      return true
    }

    const traceFunctionIdentity = (
      file: string,
      mod: AnalysisMod,
      fnName: string,
      fnDeclNode: ts.Node,
      scope: ts.Node,
      wrappedProp: string | undefined,
    ): boolean => {
      if (isNameMutatedInSubtree(scope, fnName)) return false
      const isTopLevel = scope === mod.parsed.file
      const checkCallsInMod = (cFile: string, cMod: AnalysisMod, localName: string, cScope: ts.Node, skipDecl?: ts.Node): boolean => {
        let ok = true
        const scan = (n: ts.Node) => {
          if (!ok || isTypeSyntaxNode(n)) return
          if (ts.isIdentifier(n) && n.text === localName && n !== skipDecl && isIdentifierReference(n)) {
            if (cScope === cMod.parsed.file && isNameShadowedAt(n, localName, cFile === file ? 'top-level-local' : 'import')) {
              return
            }
            if (n.parent && ts.isExportSpecifier(n.parent)) return
            const cur = unwrapParentWrappers(n)
            const p = cur.parent
            if (p && ts.isCallExpression(p) && p.expression === cur) {
              if (!checkValueUse(cFile, cMod, p, wrappedProp)) ok = false
              return
            }
            // Passed as a callback argument to a resolved helper whose body only invokes and returns its result.
            if (p && ts.isCallExpression(p) && ts.isIdentifier(unwrapExpression(p.expression))) {
              const argIdx = p.arguments.indexOf(cur as ts.Expression)
              if (argIdx >= 0) {
                const callee = resolveCalleeFnIn(cFile, cMod, unwrapExpression(p.expression) as ts.Identifier)
                if (callee && traceCallbackParamInCallee(callee.file, callee.mod, callee.fn, argIdx, cFile, cMod, p, wrappedProp)) {
                  return
                }
              }
            }
            // Passed as `handler: fn` inside a verified Convex builder or `budgetLearnMutation`.
            if (p && ts.isPropertyAssignment(p) && staticPropName(p.name) === 'handler'
              && p.initializer === cur && p.parent && ts.isObjectLiteralExpression(p.parent)) {
              const obj = unwrapParentWrappers(p.parent)
              if (isVerifiedBuilderDirectOrSpreadArg(cMod, obj)) return
              if (isVerifiedBudgetCallArg(cMod, obj, 1)) {
                const budgetCall = obj.parent as ts.CallExpression
                const budgetDecl = unwrapParentWrappers(budgetCall).parent
                if (isTopLevelConstVarDecl(cMod, budgetDecl)) {
                  if (!traceBudgetConstReturn(cFile, cMod, budgetDecl.name.text, budgetDecl.name, wrappedProp)) ok = false
                  return
                }
              }
            }
            ok = false
            return
          }
          forEachChild(n, scan)
        }
        scan(cScope)
        return ok
      }

      if (!checkCallsInMod(file, mod, fnName, scope, fnDeclNode)) return false
      if (isTopLevel && isLocallyExportedName(mod, fnName)) {
        const exportedNames = new Set<string>()
        for (const [expName, exp] of mod.parsed.exports) {
          if (exp.kind === 'local' && exp.names.includes(fnName)) exportedNames.add(expName)
        }
        for (const stmt of mod.parsed.file.statements) {
          if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
            for (const el of stmt.exportClause.elements) {
              if (!el.isTypeOnly && (el.propertyName ?? el.name).text === fnName) exportedNames.add(el.name.text)
            }
          }
        }
        if (!exportedNames.size) return false
        for (const expName of exportedNames) {
          const imps = findImportersOf(file, expName)
          if (!imps.ok) return false
          for (const imp of imps.importers) {
            if (!checkCallsInMod(imp.file, imp.mod, imp.localName, imp.mod.parsed.file)) return false
          }
        }
      }
      return true
    }

    const traceBudgetConstReturn = (
      file: string,
      mod: AnalysisMod,
      budgetName: string,
      budgetDeclName: ts.Node,
      wrappedProp: string | undefined,
    ): boolean => {
      if (isLocallyExportedName(mod, budgetName)
        || isNameMutatedInSubtree(mod.parsed.file, budgetName)
        || hasPropertyMutationInSubtree(mod.parsed.file, budgetName)) {
        return false
      }
      let ok = true
      const scan = (n: ts.Node) => {
        if (!ok || isTypeSyntaxNode(n)) return
        if (ts.isIdentifier(n) && n.text === budgetName && n !== budgetDeclName
          && isIdentifierReference(n) && !isNameShadowedAt(n, budgetName, 'top-level-local')) {
          const cur = unwrapParentWrappers(n)
          const p = cur.parent
          if (!p || !ts.isPropertyAccessExpression(p) || p.expression !== cur || p.questionDotToken) {
            ok = false
            return
          }
          const side = p.name.text
          if (side !== 'internal' && side !== 'public') { ok = false; return }
          const sideNode = unwrapParentWrappers(p)
          if (isVerifiedBuilderDirectOrSpreadArg(mod, sideNode)) return
          const sp = sideNode.parent
          if (sp && ts.isPropertyAccessExpression(sp) && sp.expression === sideNode && !sp.questionDotToken) {
            const propAccess = unwrapParentWrappers(sp)
            const propParent = propAccess.parent
            if (sp.name.text === 'args'
              && !(propParent && ts.isCallExpression(propParent) && propParent.expression === propAccess)
              && !(propParent && ts.isBinaryExpression(propParent) && isAssignmentOperator(propParent.operatorToken.kind) && propParent.left === propAccess)
              && !(propParent && ts.isDeleteExpression(propParent))) {
              return
            }
            if (sp.name.text === 'handler') {
              if (propParent && ts.isCallExpression(propParent) && propParent.expression === propAccess) {
                if (!checkValueUse(file, mod, propParent, wrappedProp)) ok = false
                return
              }
            }
          }
          ok = false
          return
        }
        forEachChild(n, scan)
      }
      scan(mod.parsed.file)
      return ok
    }

    while (queue.length > 0) {
      if (visited.size > 64) return finish(false)
      const item = queue.shift()!
      if (item.kind === 'binding') {
        if (item.scope === item.mod.parsed.file && isLocallyExportedName(item.mod, item.name)) {
          return finish(false)
        }
        if (isNameMutatedInSubtree(item.scope, item.name) || hasPropertyMutationInSubtree(item.scope, item.name)) {
          return finish(false)
        }
        let ok = true
        const scan = (n: ts.Node) => {
          if (!ok || isTypeSyntaxNode(n)) return
          if (ts.isIdentifier(n) && n.text === item.name && n !== item.declNode && isIdentifierReference(n)) {
            if (item.scope === item.mod.parsed.file) {
              if (isNameShadowedAt(n, item.name, item.mod.parsed.imports.has(item.name) ? 'import' : 'top-level-local')) return
            }
            if (!checkValueUse(item.file, item.mod, n, item.wrappedProp)) ok = false
            return
          }
          forEachChild(n, scan)
        }
        scan(item.scope)
        if (!ok) return finish(false)
      } else if (item.kind === 'fn-return') {
        const fn = item.fn
        if (ts.isFunctionDeclaration(fn) && fn.name) {
          const scope = findEnclosingFunction(fn) ?? item.mod.parsed.file
          if (!traceFunctionIdentity(item.file, item.mod, fn.name.text, fn.name, scope, item.wrappedProp)) {
            return finish(false)
          }
          continue
        }
        const fnNode = unwrapParentWrappers(fn)
        const p = fnNode.parent
        // Direct Convex builder `handler: async (...) => ...` or `handler(...) { ... }`
        if ((ts.isPropertyAssignment(p) && staticPropName(p.name) === 'handler' && p.parent && ts.isObjectLiteralExpression(p.parent))
          || (ts.isMethodDeclaration(fn) && staticPropName(fn.name) === 'handler' && fn.parent && ts.isObjectLiteralExpression(fn.parent))) {
          const obj = unwrapParentWrappers(ts.isMethodDeclaration(fn) ? fn.parent : p!.parent)
          if (isVerifiedBuilderDirectOrSpreadArg(item.mod, obj)) continue
          if (isVerifiedBudgetCallArg(item.mod, obj, 1)) {
            const budgetCall = obj.parent as ts.CallExpression
            const budgetDecl = unwrapParentWrappers(budgetCall).parent
            if (isTopLevelConstVarDecl(item.mod, budgetDecl)) {
              if (!traceBudgetConstReturn(item.file, item.mod, budgetDecl.name.text, budgetDecl.name, item.wrappedProp)) {
                return finish(false)
              }
              continue
            }
          }
        }
        // `const fn = (...) => ...`
        if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.parent
          && ts.isVariableDeclarationList(p.parent) && (p.parent.flags & NF.Const) !== 0) {
          const scope = findEnclosingFunction(p) ?? item.mod.parsed.file
          if (!traceFunctionIdentity(item.file, item.mod, p.name.text, p.name, scope, item.wrappedProp)) {
            return finish(false)
          }
          continue
        }
        return finish(false)
      } else if (item.kind === 'error-class') {
        const decls = item.mod.parsed.localDecls.get(item.className)
        if (!decls || decls.length !== 1 || !ts.isClassDeclaration(decls[0]!)) return finish(false)
        const clsDecl = decls[0]!
        const throwStmts: ts.ThrowStatement[] = []
        const instanceofCatches = new Set<ts.CatchClause>()
        let invalidClassRef = false
        const scanClassRefs = (n: ts.Node) => {
          if (invalidClassRef || isTypeSyntaxNode(n)) return
          if (ts.isIdentifier(n) && n.text === item.className && n !== clsDecl.name
            && isIdentifierReference(n) && !isNameShadowedAt(n, item.className, 'top-level-local')) {
            const cur = unwrapParentWrappers(n)
            const p = cur.parent
            if (p && ts.isNewExpression(p) && p.expression === cur) {
              const tp = unwrapParentWrappers(p).parent
              if (tp && ts.isThrowStatement(tp)) {
                throwStmts.push(tp)
                return
              }
            }
            if (p && ts.isBinaryExpression(p) && p.operatorToken.kind === SK.InstanceOfKeyword && p.right === cur) {
              let anc: ts.Node | undefined = p.parent
              while (anc && !ts.isCatchClause(anc)) anc = anc.parent
              if (anc && ts.isCatchClause(anc)) {
                instanceofCatches.add(anc)
                return
              }
            }
            invalidClassRef = true
            return
          }
          forEachChild(n, scanClassRefs)
        }
        scanClassRefs(item.mod.parsed.file)
        if (invalidClassRef || !throwStmts.length) return finish(false)

        const verifiedCatchCache = new Map<ts.CatchClause, boolean>()
        const verifySafeErrorCatchClause = (catchNode: ts.CatchClause): boolean => {
          if (verifiedCatchCache.has(catchNode)) return verifiedCatchCache.get(catchNode)!
          const done = (v: boolean) => {
            verifiedCatchCache.set(catchNode, v)
            return v
          }
          if (!catchNode.variableDeclaration || !ts.isIdentifier(catchNode.variableDeclaration.name)) return done(false)
          const errName = catchNode.variableDeclaration.name.text
          if (isNameMutatedInSubtree(catchNode.block, errName) || hasPropertyMutationInSubtree(catchNode.block, errName)) {
            return done(false)
          }
          if (!catchNode.block.statements.length) return done(false)
          const firstStmt = catchNode.block.statements[0]!
          if (!ts.isIfStatement(firstStmt)) return done(false)
          const cond = unwrapExpression(firstStmt.expression)
          if (!ts.isBinaryExpression(cond) || cond.operatorToken.kind !== SK.InstanceOfKeyword) return done(false)
          const l = unwrapExpression(cond.left)
          const r = unwrapExpression(cond.right)
          if (!ts.isIdentifier(l) || l.text !== errName || !ts.isIdentifier(r) || r.text !== item.className
            || isNameShadowedAt(r, item.className, 'top-level-local')) {
            return done(false)
          }
          const thenRet = ts.isReturnStatement(firstStmt.thenStatement)
            ? firstStmt.thenStatement
            : ts.isBlock(firstStmt.thenStatement) && firstStmt.thenStatement.statements.length === 1
              && ts.isReturnStatement(firstStmt.thenStatement.statements[0]!)
              ? firstStmt.thenStatement.statements[0]!
              : undefined
          if (!thenRet?.expression) return done(false)
          const retExpr = unwrapExpression(thenRet.expression)
          if (!ts.isPropertyAccessExpression(retExpr) || retExpr.questionDotToken || retExpr.name.text !== item.propName) {
            return done(false)
          }
          const recv = unwrapExpression(retExpr.expression)
          if (!ts.isIdentifier(recv) || recv.text !== errName) return done(false)
          if (!checkValueUse(item.file, item.mod, retExpr, item.wrappedProp)) return done(false)
          return done(true)
        }

        for (const c of instanceofCatches) {
          if (!verifySafeErrorCatchClause(c)) return finish(false)
        }

        const isDistinctErrorClassUnmutatedInMod = (
          m: AnalysisMod,
          localName: string,
          declNameNode?: ts.Node,
          shadowKind: 'top-level-local' | 'import' = 'top-level-local',
        ): boolean => {
          if (isNameMutatedInSubtree(m.parsed.file, localName)
            || hasPropertyMutationInSubtree(m.parsed.file, localName)) {
            return false
          }
          let ok = true
          const scanRefs = (n: ts.Node) => {
            if (!ok || isTypeSyntaxNode(n)) return
            if (ts.isIdentifier(n) && n.text === localName && n !== declNameNode
              && isIdentifierReference(n) && !isNameShadowedAt(n, localName, shadowKind)) {
              if (n.parent && ts.isExportSpecifier(n.parent)) return
              const cur = unwrapParentWrappers(n)
              const p = cur.parent
              if (p && ts.isNewExpression(p) && p.expression === cur) return
              if (p && ts.isBinaryExpression(p) && p.operatorToken.kind === SK.InstanceOfKeyword && p.right === cur) return
              ok = false
              return
            }
            forEachChild(n, scanRefs)
          }
          scanRefs(m.parsed.file)
          return ok
        }

        const isVerifiedDistinctErrorClassIn = (ident: ts.Identifier, cFile: string, cMod: AnalysisMod): boolean => {
          const name = ident.text
          if (name === 'Error' || name === 'Object') return false
          let defFile: string
          let defMod: AnalysisMod
          let defLocalName: string
          let defCls: ts.ClassDeclaration
          const imp = cMod.parsed.imports.get(name)
          if (imp) {
            if (imp.imported === '*' || isNameShadowedAt(ident, name, 'import')) return false
            if (!isDistinctErrorClassUnmutatedInMod(cMod, name, undefined, 'import')) return false
            const nextFile = cMod.resolve(imp.specifier)
            if (!nextFile || !runtimeSource.test(nextFile)) return false
            const nextMod = readModuleForAnalysis(nextFile)
            if (!nextMod || nextMod.parsed.headerUnresolved.length > 0) return false
            const nextExp = nextMod.parsed.exports.get(imp.imported)
            if (!nextExp || nextExp.kind !== 'local' || nextExp.names.length !== 1) return false
            const nextLocalName = nextExp.names[0]!
            if (nextFile === item.file && nextLocalName === item.className) return false
            const nextDecls = nextMod.parsed.localDecls.get(nextLocalName)
            if (!nextDecls || nextDecls.length !== 1 || !ts.isClassDeclaration(nextDecls[0]!)) return false
            defFile = nextFile
            defMod = nextMod
            defLocalName = nextLocalName
            defCls = nextDecls[0]!
          } else {
            if (isNameShadowedAt(ident, name, 'top-level-local')) return false
            if (cFile === item.file && name === item.className) return false
            const localDecls = cMod.parsed.localDecls.get(name)
            if (!localDecls || localDecls.length !== 1 || !ts.isClassDeclaration(localDecls[0]!)) return false
            defFile = cFile
            defMod = cMod
            defLocalName = name
            defCls = localDecls[0]!
          }
          if (!isPureErrorClassDecl(defCls, defMod)) return false
          if (!isDistinctErrorClassUnmutatedInMod(defMod, defLocalName, defCls.name, 'top-level-local')) return false
          if (isLocallyExportedName(defMod, defLocalName)) {
            const exportedNames = new Set<string>()
            for (const [expName, exp] of defMod.parsed.exports) {
              if (exp.kind === 'local' && exp.names.includes(defLocalName)) exportedNames.add(expName)
            }
            for (const stmt of defMod.parsed.file.statements) {
              if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
                for (const el of stmt.exportClause.elements) {
                  if (!el.isTypeOnly && (el.propertyName ?? el.name).text === defLocalName) exportedNames.add(el.name.text)
                }
              }
            }
            if (!exportedNames.size) return false
            for (const expName of exportedNames) {
              const imps = findImportersOf(defFile, expName)
              if (!imps.ok) return false
              for (const importer of imps.importers) {
                if (isLocallyExportedName(importer.mod, importer.localName)) return false
                if (!isDistinctErrorClassUnmutatedInMod(importer.mod, importer.localName, undefined, 'import')) return false
              }
            }
          }
          return true
        }

        const isDirectlyAwaitedOrReturned = (
          callNode: ts.CallExpression,
          enclosingFn: ts.FunctionLikeDeclarationBase,
          allowReturn = true,
        ): boolean => {
          const cur = unwrapParentWrappers(callNode)
          const p = cur.parent
          if (!p) return false
          if (ts.isAwaitExpression(p) && p.expression === cur && findEnclosingFunction(p) === enclosingFn) {
            return true
          }
          if (allowReturn) {
            if (ts.isReturnStatement(p) && p.expression === cur && findEnclosingFunction(p) === enclosingFn) {
              return true
            }
            if (ts.isArrowFunction(p) && p === enclosingFn && p.body === cur) {
              return true
            }
          }
          return false
        }

        const hasUnverifiedCatchOrRejectionHandler = (node: ts.Node, stopAt: ts.Node): boolean => {
          let cur: ts.Node | undefined = node.parent
          let prev: ts.Node = node
          while (cur && cur !== stopAt) {
            if (ts.isTryStatement(cur) && cur.tryBlock === prev) return true
            if (ts.isPropertyAccessExpression(cur) && cur.expression === prev
              && (cur.name.text === 'catch' || cur.name.text === 'then')) {
              return true
            }
            if (ts.isElementAccessExpression(cur) && cur.expression === prev) {
              const arg = unwrapExpression(cur.argumentExpression)
              if (!ts.isStringLiteralLike(arg) || arg.text === 'catch' || arg.text === 'then') return true
            }
            if (ts.isFunctionLike(cur)) return true
            prev = cur
            cur = cur.parent
          }
          return false
        }

        const isDistinctErrorPassthroughCallee = (
          calleeFile: string,
          calleeMod: AnalysisMod,
          calleeFn: ts.FunctionLikeDeclarationBase,
          cbArgIndex: number,
          cbPropName: string | undefined,
        ): boolean => {
          if (!calleeFn.body) return false
          const cbParam = calleeFn.parameters[cbArgIndex]
          if (!cbParam || !ts.isIdentifier(cbParam.name) || hasUnsafeParameters(calleeFn)) return false
          const cbParamName = cbParam.name.text
          if (isNameMutatedInSubtree(calleeFn, cbParamName) || hasPropertyMutationInSubtree(calleeFn, cbParamName)
            || hasLocalBindingDeclaration(calleeFn.body, cbParamName)) {
            return false
          }
          let safe = true
          const scanCallee = (n: ts.Node) => {
            if (!safe || isTypeSyntaxNode(n)) return
            // Fail closed on `.catch(...)` or multi-arg / spread `.then(...)` anywhere in the callee.
            if (ts.isPropertyAccessExpression(n)) {
              const prop = n.name.text
              if (prop === 'catch') { safe = false; return }
              if (prop === 'then') {
                const call = unwrapParentWrappers(n).parent
                if (!call || !ts.isCallExpression(call) || call.expression !== unwrapParentWrappers(n)
                  || call.arguments.length !== 1 || ts.isSpreadElement(call.arguments[0]!)) {
                  safe = false
                  return
                }
              }
            }
            if (ts.isElementAccessExpression(n)) {
              const arg = unwrapExpression(n.argumentExpression)
              if (!ts.isStringLiteralLike(arg) || arg.text === 'catch' || arg.text === 'then') {
                safe = false
                return
              }
            }
            // Verify callback parameter is only directly invoked and directly awaited or directly returned.
            if (ts.isIdentifier(n) && n.text === cbParamName && n !== cbParam.name && isIdentifierReference(n)) {
              const cur = unwrapParentWrappers(n)
              const p = cur.parent
              if (cbPropName) {
                if (!p || !ts.isPropertyAccessExpression(p) || p.expression !== cur || p.questionDotToken) {
                  safe = false
                  return
                }
                if (p.name.text === cbPropName) {
                  const access = unwrapParentWrappers(p)
                  const call = access.parent
                  if (!call || !ts.isCallExpression(call) || call.expression !== access
                    || !isDirectlyAwaitedOrReturned(call, calleeFn)) {
                    safe = false
                    return
                  }
                }
              } else {
                if (!p || !ts.isCallExpression(p) || p.expression !== cur
                  || !isDirectlyAwaitedOrReturned(p, calleeFn)) {
                  safe = false
                  return
                }
              }
            }
            if (ts.isTryStatement(n) && n.finallyBlock) {
              safe = false
              return
            }
            if (ts.isCatchClause(n)) {
              if (!n.variableDeclaration || !ts.isIdentifier(n.variableDeclaration.name)) {
                safe = false
                return
              }
              const eName = n.variableDeclaration.name.text
              if (isNameMutatedInSubtree(n.block, eName) || hasPropertyMutationInSubtree(n.block, eName)) {
                safe = false
                return
              }
              const stmts = n.block.statements
              if (!stmts.length) { safe = false; return }
              const last = stmts[stmts.length - 1]!
              if (!ts.isThrowStatement(last) || !last.expression
                || !ts.isIdentifier(unwrapExpression(last.expression))
                || (unwrapExpression(last.expression) as ts.Identifier).text !== eName) {
                safe = false
                return
              }
              for (let i = 0; i < stmts.length - 1; i++) {
                const s = stmts[i]!
                if (!ts.isIfStatement(s) || s.elseStatement) { safe = false; return }
                const cond = unwrapExpression(s.expression)
                if (!ts.isBinaryExpression(cond) || cond.operatorToken.kind !== SK.InstanceOfKeyword) { safe = false; return }
                const cl = unwrapExpression(cond.left)
                const cr = unwrapExpression(cond.right)
                if (!ts.isIdentifier(cl) || cl.text !== eName || !ts.isIdentifier(cr)) { safe = false; return }
                if (!isVerifiedDistinctErrorClassIn(cr, calleeFile, calleeMod)) { safe = false; return }
                if (hasLocalBindingDeclaration(s.thenStatement, eName)) { safe = false; return }
                const isSafeErrorReadOnlyHelperArg = (call: ts.CallExpression, argIdx: number): boolean => {
                  const helperCallee = unwrapExpression(call.expression)
                  if (!ts.isIdentifier(helperCallee) || !calleeFn.body || !ts.isBlock(calleeFn.body)) return false
                  const hName = helperCallee.text
                  if (countBindingsInFunctionScope(calleeFn, hName) !== 1
                    || isNameMutatedInSubtree(calleeFn, hName)) {
                    return false
                  }
                  let helperFn: ts.FunctionLikeDeclarationBase | undefined
                  for (const stmt of calleeFn.body.statements) {
                    if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & NF.Const) !== 0) {
                      for (const d of stmt.declarationList.declarations) {
                        if (ts.isIdentifier(d.name) && d.name.text === hName && d.initializer) {
                          const init = unwrapExpression(d.initializer)
                          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) helperFn = init
                        }
                      }
                    }
                  }
                  if (!helperFn?.body || helperFn.asteriskToken || hasUnsafeParameters(helperFn)) return false
                  const hParam = helperFn.parameters[argIdx]
                  if (!hParam || !ts.isIdentifier(hParam.name)) return false
                  const hpName = hParam.name.text
                  if (countBindingsInFunctionScope(helperFn, hpName) !== 1
                    || isNameMutatedInSubtree(helperFn, hpName)
                    || hasPropertyMutationInSubtree(helperFn, hpName)) {
                    return false
                  }
                  let hpSafe = true
                  const scanHp = (hn: ts.Node) => {
                    if (!hpSafe || isTypeSyntaxNode(hn)) return
                    if (ts.isIdentifier(hn) && hn.text === hpName && hn !== hParam.name && isIdentifierReference(hn)) {
                      const hCur = unwrapParentWrappers(hn)
                      const hp = hCur.parent
                      if (hp && ts.isPropertyAccessExpression(hp) && hp.expression === hCur
                        && !hp.questionDotToken && hp.name.text !== item.propName) {
                        const acc = unwrapParentWrappers(hp)
                        const ap = acc.parent
                        if (!(ap && ts.isBinaryExpression(ap) && isAssignmentOperator(ap.operatorToken.kind) && ap.left === acc)
                          && !(ap && ts.isDeleteExpression(ap))
                          && !(ap && ts.isCallExpression(ap) && ap.expression === acc)) {
                          return
                        }
                      }
                      hpSafe = false
                      return
                    }
                    forEachChild(hn, scanHp)
                  }
                  scanHp(helperFn.body)
                  return hpSafe
                }
                const scanErrUses = (en: ts.Node) => {
                  if (!safe || isTypeSyntaxNode(en)) return
                  if (ts.isIdentifier(en) && en.text === eName && isIdentifierReference(en)) {
                    const eCur = unwrapParentWrappers(en)
                    const ep = eCur.parent
                    if (ep && ts.isThrowStatement(ep) && ep.expression === eCur) return
                    if (ep && ts.isPropertyAccessExpression(ep) && ep.expression === eCur
                      && !ep.questionDotToken && ep.name.text !== item.propName) {
                      const acc = unwrapParentWrappers(ep)
                      const ap = acc.parent
                      if (!(ap && ts.isBinaryExpression(ap) && isAssignmentOperator(ap.operatorToken.kind) && ap.left === acc)
                        && !(ap && ts.isDeleteExpression(ap))
                        && !(ap && ts.isCallExpression(ap) && ap.expression === acc)) {
                        return
                      }
                    }
                    if (ep && ts.isCallExpression(ep)) {
                      const argIdx = ep.arguments.indexOf(eCur as ts.Expression)
                      if (argIdx >= 0 && isSafeErrorReadOnlyHelperArg(ep, argIdx)) return
                    }
                    safe = false
                    return
                  }
                  forEachChild(en, scanErrUses)
                }
                scanErrUses(s.thenStatement)
                if (!safe) return
                scanCallee(s.thenStatement)
                if (!safe) return
              }
              return
            }
            forEachChild(n, scanCallee)
          }
          scanCallee(calleeFn.body)
          return safe
        }

        const isNodeInsideVerifiedTryCatch = (node: ts.Node, stopAt: ts.Node): boolean => {
          let cur: ts.Node | undefined = node.parent
          let prev: ts.Node = node
          while (cur && cur !== stopAt) {
            if (ts.isPropertyAccessExpression(cur) && cur.expression === prev
              && (cur.name.text === 'catch' || cur.name.text === 'then')) {
              return false
            }
            if (ts.isElementAccessExpression(cur) && cur.expression === prev) {
              const arg = unwrapExpression(cur.argumentExpression)
              if (!ts.isStringLiteralLike(arg) || arg.text === 'catch' || arg.text === 'then') return false
            }
            if (ts.isTryStatement(cur) && cur.tryBlock === prev) {
              return Boolean(cur.catchClause && !cur.finallyBlock && verifySafeErrorCatchClause(cur.catchClause))
            }
            if (ts.isFunctionLike(cur)) return false
            prev = cur
            cur = cur.parent
          }
          return false
        }

        let sawSafeCatch = false
        for (const throwStmt of throwStmts) {
          const outerFn = findOutermostFunction(throwStmt)
          if (!outerFn || !isVerifiedBuilderHandlerFn(item.mod, outerFn)) return finish(false)
          if (isNodeInsideVerifiedTryCatch(throwStmt, outerFn)) {
            sawSafeCatch = true
            continue
          }
          // Allow throwing inside a callback passed to a resolved callee whose catches only rethrow distinct errors,
          // provided the outer call (or its unescaped local `const submit = () => ...` wrapper) sits inside a verified try/catch.
          const cbFn = findEnclosingFunction(throwStmt)
          if (!cbFn || cbFn === outerFn) return finish(false)
          // Fail closed if `cbFn` itself has any try/catch or `.catch`/`.then` enclosing `throwStmt`.
          if (hasUnverifiedCatchOrRejectionHandler(throwStmt, cbFn)) return finish(false)
          const cbNode = unwrapParentWrappers(cbFn)
          const cbParent = cbNode.parent
          let callExpr: ts.CallExpression | undefined
          let cbArgIndex = -1
          let cbPropName: string | undefined
          if (cbParent && ts.isPropertyAssignment(cbParent) && !ts.isComputedPropertyName(cbParent.name)
            && cbParent.parent && ts.isObjectLiteralExpression(cbParent.parent)) {
            const propKey = staticPropName(cbParent.name)
            const objNode = unwrapParentWrappers(cbParent.parent)
            if (propKey && objNode.parent && ts.isCallExpression(objNode.parent)) {
              const idx = objNode.parent.arguments.indexOf(objNode as ts.Expression)
              if (idx >= 0) {
                callExpr = objNode.parent
                cbArgIndex = idx
                cbPropName = propKey
              }
            }
          } else if (cbParent && ts.isCallExpression(cbParent)) {
            const idx = cbParent.arguments.indexOf(cbNode as ts.Expression)
            if (idx >= 0) {
              callExpr = cbParent
              cbArgIndex = idx
            }
          }
          if (!callExpr || cbArgIndex < 0) return finish(false)
          const calleeIdent = unwrapExpression(callExpr.expression)
          if (!ts.isIdentifier(calleeIdent)) return finish(false)
          const resolvedCallee = resolveCalleeFnIn(item.file, item.mod, calleeIdent)
          if (!resolvedCallee
            || !isDistinctErrorPassthroughCallee(resolvedCallee.file, resolvedCallee.mod, resolvedCallee.fn, cbArgIndex, cbPropName)) {
            return finish(false)
          }
          if (isDirectlyAwaitedOrReturned(callExpr, outerFn, false) && isNodeInsideVerifiedTryCatch(callExpr, outerFn)) {
            sawSafeCatch = true
            continue
          }
          // Check `const submit = () => executeAdaptiveThreadCommand(...)` called only via direct `await` inside verified try/catch in `outerFn`.
          const wrapperFn = findEnclosingFunction(callExpr)
          if (!wrapperFn || wrapperFn === outerFn || findEnclosingFunction(wrapperFn) !== outerFn) return finish(false)
          if ((ts.isFunctionExpression(wrapperFn) && Boolean(wrapperFn.name))
            || Boolean(wrapperFn.asteriskToken)
            || hasUnsafeParameters(wrapperFn)
            || (wrapperFn.body && containsThisKeyword(wrapperFn.body))) {
            return finish(false)
          }
          if (hasUnverifiedCatchOrRejectionHandler(callExpr, wrapperFn)
            || !isDirectlyAwaitedOrReturned(callExpr, wrapperFn, true)) {
            return finish(false)
          }
          const wrapperDecl = unwrapParentWrappers(wrapperFn).parent
          if (!wrapperDecl || !ts.isVariableDeclaration(wrapperDecl) || !ts.isIdentifier(wrapperDecl.name)
            || !wrapperDecl.parent || !ts.isVariableDeclarationList(wrapperDecl.parent)
            || (wrapperDecl.parent.flags & NF.Const) === 0) {
            return finish(false)
          }
          const wName = wrapperDecl.name.text
          if (countLocalBindingDeclarations(outerFn, wName) !== 1
            || isNameMutatedInSubtree(outerFn, wName) || hasPropertyMutationInSubtree(outerFn, wName)) {
            return finish(false)
          }
          let wrapperOk = true
          let wrapperCalled = false
          const scanWrapperCalls = (n: ts.Node) => {
            if (!wrapperOk || isTypeSyntaxNode(n)) return
            if (ts.isIdentifier(n) && n.text === wName && n !== wrapperDecl.name && isIdentifierReference(n)) {
              const c = unwrapParentWrappers(n)
              if (c.parent && ts.isCallExpression(c.parent) && c.parent.expression === c
                && isDirectlyAwaitedOrReturned(c.parent, outerFn, false)
                && isNodeInsideVerifiedTryCatch(c.parent, outerFn)) {
                wrapperCalled = true
                return
              }
              wrapperOk = false
              return
            }
            forEachChild(n, scanWrapperCalls)
          }
          scanWrapperCalls(outerFn.body!)
          if (!wrapperOk || !wrapperCalled) return finish(false)
          sawSafeCatch = true
        }
        if (!sawSafeCatch) return finish(false)
      }
    }

    return finish(true)
  }

  function isPureNonThenableValue(
    node: ts.Expression,
    mod: AnalysisMod,
    seen = new Set<string>(),
    mode: 'any' | 'primitive-only' | 'frozen-only' = 'any',
  ): boolean {
    const expr = unwrapExpression(node)
    if (isPurePrimitiveConstExpr(expr)) return true
    if (mode === 'primitive-only') {
      if (ts.isIdentifier(expr)) {
        const imp = mod.parsed.imports.get(expr.text)
        if (imp) {
          if (imp.imported === '*' || isNameShadowedAt(expr, expr.text, 'import')) return false
          const nextFile = mod.resolve(imp.specifier)
          if (!nextFile || !runtimeSource.test(nextFile)) return false
          const key = `prim:${nextFile}::${imp.imported}`
          if (seen.has(key)) return false
          const nextMod = readModuleForAnalysis(nextFile)
          if (!nextMod || nextMod.parsed.headerUnresolved.length > 0) return false
          const nextExp = nextMod.parsed.exports.get(imp.imported)
          if (!nextExp || nextExp.kind !== 'local' || nextExp.names.length !== 1) return false
          const nextLocal = resolveModuleLocalConst(nextMod, nextExp.names[0]!)
          if (!nextLocal) return false
          seen.add(key)
          const ok = isPureNonThenableValue(nextLocal.init, nextMod, seen, 'primitive-only')
          seen.delete(key)
          return ok
        }
        if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return false
        const local = resolveModuleLocalConst(mod, expr.text)
        if (!local) return false
        const key = `prim:${mod.parsed.file.fileName}::${expr.text}`
        if (seen.has(key)) return false
        seen.add(key)
        const ok = isPureNonThenableValue(local.init, mod, seen, 'primitive-only')
        seen.delete(key)
        return ok
      }
      return false
    }
    // `Object.freeze(...)` of a non-thenable literal with recursively primitive/frozen contents.
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && !expr.expression.questionDotToken
      && expr.expression.name.text === 'freeze' && expr.arguments.length === 1 && !ts.isSpreadElement(expr.arguments[0]!)) {
      const rootRecv = unwrapExpression(expr.expression.expression)
      if (ts.isIdentifier(rootRecv) && rootRecv.text === 'Object'
        && !isNameShadowedAt(rootRecv, 'Object', 'global')
        && !hasPropertyMutationInSubtree(mod.parsed.file, 'Object')) {
        const arg = unwrapExpression(expr.arguments[0]!)
        if (ts.isObjectLiteralExpression(arg)) {
          return arg.properties.every((prop) => {
            if (ts.isSpreadAssignment(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) return false
            if (prop.name && ts.isComputedPropertyName(prop.name)) return false
            const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
            if (!key || key === 'then') return false
            if (ts.isPropertyAssignment(prop)) return isPureNonThenableValue(prop.initializer, mod, seen, 'frozen-only')
            if (ts.isShorthandPropertyAssignment(prop)) return isPureNonThenableValue(prop.name, mod, seen, 'frozen-only')
            return false
          })
        }
        if (ts.isArrayLiteralExpression(arg)) {
          return arg.elements.every(el => !ts.isSpreadElement(el) && isPureNonThenableValue(el, mod, seen, 'frozen-only'))
        }
      }
    }
    if (mode === 'frozen-only') {
      if (ts.isIdentifier(expr)) {
        if (isPureNonThenableValue(expr, mod, seen, 'primitive-only')) return true
        const imp = mod.parsed.imports.get(expr.text)
        if (imp) {
          if (imp.imported === '*' || isNameShadowedAt(expr, expr.text, 'import')) return false
          const nextFile = mod.resolve(imp.specifier)
          if (!nextFile || !runtimeSource.test(nextFile)) return false
          const key = `frz:${nextFile}::${imp.imported}`
          if (seen.has(key)) return false
          const nextMod = readModuleForAnalysis(nextFile)
          if (!nextMod || nextMod.parsed.headerUnresolved.length > 0) return false
          const nextExp = nextMod.parsed.exports.get(imp.imported)
          if (!nextExp || nextExp.kind !== 'local' || nextExp.names.length !== 1) return false
          const nextLocal = resolveModuleLocalConst(nextMod, nextExp.names[0]!)
          if (!nextLocal) return false
          seen.add(key)
          const ok = isPureNonThenableValue(nextLocal.init, nextMod, seen, 'frozen-only')
          seen.delete(key)
          return ok
        }
        if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return false
        const local = resolveModuleLocalConst(mod, expr.text)
        if (!local) return false
        const key = `frz:${mod.parsed.file.fileName}::${expr.text}`
        if (seen.has(key)) return false
        seen.add(key)
        const ok = isPureNonThenableValue(local.init, mod, seen, 'frozen-only')
        seen.delete(key)
        return ok
      }
      return false
    }
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.every((prop) => {
        if (ts.isSpreadAssignment(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) return false
        if (prop.name && ts.isComputedPropertyName(prop.name)) return false
        const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
        if (!key || key === 'then') return false
        if (ts.isPropertyAssignment(prop)) return isPureNonThenableValue(prop.initializer, mod, seen)
        if (ts.isShorthandPropertyAssignment(prop)) return isPureNonThenableValue(prop.name, mod, seen)
        return false
      })
    }
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.every(el => !ts.isSpreadElement(el) && isPureNonThenableValue(el, mod, seen))
    }
    if (ts.isIdentifier(expr)) {
      const imp = mod.parsed.imports.get(expr.text)
      if (imp) {
        if (imp.imported === '*' || isNameShadowedAt(expr, expr.text, 'import')) return false
        const nextFile = mod.resolve(imp.specifier)
        if (!nextFile || !runtimeSource.test(nextFile)) return false
        const key = `${nextFile}::${imp.imported}`
        if (seen.has(key)) return false
        const nextMod = readModuleForAnalysis(nextFile)
        if (!nextMod || nextMod.parsed.headerUnresolved.length > 0) return false
        const nextExp = nextMod.parsed.exports.get(imp.imported)
        if (!nextExp || nextExp.kind !== 'local' || nextExp.names.length !== 1) return false
        const nextLocalName = nextExp.names[0]!
        const nextLocal = resolveModuleLocalConst(nextMod, nextLocalName)
        if (!nextLocal) return false
        seen.add(key)
        const ok = isPureNonThenableValue(nextLocal.init, nextMod, seen, 'primitive-only')
          || isPureNonThenableValue(nextLocal.init, nextMod, seen, 'frozen-only')
          || isWorkspaceImmutableReceiptExport(nextFile, imp.imported, nextMod, nextLocalName, nextLocal)
        seen.delete(key)
        return ok
      }
      if (isNameShadowedAt(expr, expr.text, 'top-level-local')) return false
      const local = resolveModuleLocalConst(mod, expr.text)
      if (!local) return false
      const key = `${mod.parsed.file.fileName}::${expr.text}`
      if (seen.has(key)) return false
      seen.add(key)
      let ok = isPureNonThenableValue(local.init, mod, seen, 'primitive-only')
        || isPureNonThenableValue(local.init, mod, seen, 'frozen-only')
      if (!ok) {
        const unaliased = isUnaliasedLocalObjectConst(mod, expr.text, (ref) => {
          if (!isVerifiedBudgetCallArg(mod, ref, 2)) return false
          const call = unwrapParentWrappers(ref).parent as ts.CallExpression
          return isUnescapedBudgetCallForImmutableUnavail(mod, call)
        })
        if (unaliased) {
          ok = isPureNonThenableValue(unaliased.init, mod, seen)
        }
      }
      seen.delete(key)
      return ok
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
      const callee = expr.expression
      if (mod.parsed.imports.has(callee.text) || isNameShadowedAt(callee, callee.text, 'top-level-local')) return false
      const fn = extractSingleLocalFnIn(mod, callee.text)
      if (!fn || !fn.body || fn.asteriskToken
        || (ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))) {
        return false
      }
      if (fn.parameters.some(p => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return false
      if (!expr.arguments.every(arg => !ts.isSpreadElement(arg) && isPureNonThenableValue(arg, mod, seen))) return false
      const paramNames = new Set(fn.parameters.map(p => (p.name as ts.Identifier).text))
      const retExpr = !ts.isBlock(fn.body)
        ? fn.body
        : fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]!) && fn.body.statements[0]!.expression
          ? fn.body.statements[0]!.expression
          : undefined
      if (!retExpr) return false
      const checkReturn = (nodeInFn: ts.Expression): boolean => {
        const inner = unwrapExpression(nodeInFn)
        if (ts.isIdentifier(inner) && paramNames.has(inner.text)) return true
        if (isPurePrimitiveConstExpr(inner)) return true
        if (ts.isObjectLiteralExpression(inner)) {
          return inner.properties.every((prop) => {
            if (ts.isSpreadAssignment(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) return false
            if (prop.name && ts.isComputedPropertyName(prop.name)) return false
            const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
            if (!key || key === 'then') return false
            if (ts.isPropertyAssignment(prop)) return checkReturn(prop.initializer)
            if (ts.isShorthandPropertyAssignment(prop)) return paramNames.has(prop.name.text) || isPureNonThenableValue(prop.name, mod, seen)
            return false
          })
        }
        return false
      }
      return checkReturn(retExpr)
    }
    return false
  }

  function isAuthPreservingReadContextWrapper(
    helperFile: string,
    helperMod: AnalysisMod,
    callee: ts.Identifier,
  ): boolean {
    const resolved = resolveCalleeFnIn(helperFile, helperMod, callee)
    if (!resolved) return false
    const { fn, mod } = resolved
    if (!fn.body || !ts.isBlock(fn.body) || fn.asteriskToken
      || (ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some(m => m.kind === SK.AsyncKeyword))) {
      return false
    }
    if (fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0]!.name) || hasUnsafeParameters(fn)) {
      return false
    }
    const ctxParam = fn.parameters[0]!.name.text
    if (isNameMutatedInSubtree(fn, ctxParam) || hasPropertyMutationInSubtree(fn, ctxParam)
      || countBindingsInFunctionScope(fn, ctxParam) !== 1) {
      return false
    }
    // Ensure the synchronous body (excluding deferred closures/proxy traps) has no Convex syscalls
    // and every return statement returns either `ctx` or `new Proxy(ctx, { get: (target, property) => property === 'db' ? ... : Reflect.get(target, property) })`.
    let sawProxyReturn = false
    let valid = true
    const isModulePrivateWeakMap = (ident: ts.Identifier): boolean => {
      if (isNameShadowedAt(ident, ident.text, 'top-level-local')) return false
      const local = isUnaliasedLocalObjectConst(mod, ident.text, (ref) => {
        const cur = unwrapParentWrappers(ref)
        const p = cur.parent
        if (!p || !ts.isPropertyAccessExpression(p) || p.expression !== cur || p.questionDotToken) return false
        const m = p.name.text
        if (m !== 'get' && m !== 'set' && m !== 'has' && m !== 'delete') return false
        const call = unwrapParentWrappers(p).parent
        return Boolean(call && ts.isCallExpression(call) && call.expression === unwrapParentWrappers(p))
      })
      if (!local) return false
      const init = unwrapExpression(local.init)
      return ts.isNewExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'WeakMap'
        && !isNameShadowedAt(init.expression, 'WeakMap', 'global')
        && !hasPropertyMutationInSubtree(mod.parsed.file, 'WeakMap')
    }
    const proxyBindings = new Set<string>()
    const isCtxRootedPropChain = (expr: ts.Expression, currentFn: ts.FunctionLikeDeclarationBase): boolean => {
      if (currentFn !== fn) return false
      let cur = unwrapExpression(expr)
      while (ts.isPropertyAccessExpression(cur) && !cur.questionDotToken) {
        cur = unwrapExpression(cur.expression)
      }
      return ts.isIdentifier(cur) && cur.text === ctxParam && !proxyBindings.has(cur.text)
    }
    const isSafeParamRootedPropChain = (expr: ts.Expression, currentFn: ts.FunctionLikeDeclarationBase): boolean => {
      let cur = unwrapExpression(expr)
      while (ts.isPropertyAccessExpression(cur) && !cur.questionDotToken) {
        cur = unwrapExpression(cur.expression)
      }
      if (!ts.isIdentifier(cur) || proxyBindings.has(cur.text)) return false
      if (currentFn === fn) return cur.text === ctxParam
      return currentFn.parameters.some(p => ts.isIdentifier(p.name) && p.name.text === cur.text)
        && countBindingsInFunctionScope(currentFn, cur.text) === 1
    }
    const isPureReflectKey = (expr: ts.Expression, currentFn: ts.FunctionLikeDeclarationBase): boolean => {
      const inner = unwrapExpression(expr)
      if (isPurePrimitiveConstExpr(inner)) return true
      if (!ts.isIdentifier(inner)) return false
      if (mod.parsed.imports.has(inner.text)
        || countBindingsInFunctionScope(fn, inner.text) > 0
        || countBindingsInFunctionScope(currentFn, inner.text) > 0
        || isNameShadowedAt(inner, inner.text, 'top-level-local')
        || isLocallyExportedName(mod, inner.text)) {
        return false
      }
      const local = resolveModuleLocalConst(mod, inner.text)
      if (!local || hasPropertyMutationInSubtree(mod.parsed.file, inner.text)) return false
      const init = unwrapExpression(local.init)
      if (!ts.isCallExpression(init)) return false
      const symCallee = unwrapExpression(init.expression)
      if (!ts.isIdentifier(symCallee) || symCallee.text !== 'Symbol'
        || mod.parsed.imports.has('Symbol')
        || isNameShadowedAt(symCallee, 'Symbol', 'global')
        || hasPropertyMutationInSubtree(mod.parsed.file, 'Symbol')) {
        return false
      }
      return init.arguments.length <= 1
        && init.arguments.every(a => !ts.isSpreadElement(a) && isPurePrimitiveConstExpr(unwrapExpression(a)))
    }
    const hasSyscallInSyncExpr = (
      node: ts.Node,
      visitedFns = new Set<ts.Node>(),
      allowTopLevelProxy = false,
      result?: { returnsProxy: boolean },
      currentFn: ts.FunctionLikeDeclarationBase = fn,
    ): boolean => {
      if (isTypeSyntaxNode(node)) return false
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
        return hasSyscallInSyncExpr(node.expression, visitedFns, allowTopLevelProxy, result, currentFn)
      }
      if (ts.isIdentifier(node) && proxyBindings.has(node.text) && isIdentifierReference(node)) {
        return true
      }
      if (ts.isFunctionLike(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
        || ts.isMethodDeclaration(node)) {
        return true
      }
      if (ts.isTaggedTemplateExpression(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node)
        || ts.isDeleteExpression(node)) {
        return true
      }
      if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.kind
        if (isAssignmentOperator(op) || op === SK.CommaToken || op === SK.InstanceOfKeyword || op === SK.InKeyword) return true
        if ((coercingBinaryOps.has(op) || op === SK.EqualsEqualsToken || op === SK.ExclamationEqualsToken)
          && (!isPurePrimitiveConstExpr(unwrapExpression(node.left))
            || !isPurePrimitiveConstExpr(unwrapExpression(node.right)))) {
          return true
        }
      }
      if (ts.isPrefixUnaryExpression(node)) {
        if (node.operator === SK.PlusPlusToken || node.operator === SK.MinusMinusToken) return true
        if (coercingPrefixOps.has(node.operator)
          && !isPurePrimitiveConstExpr(unwrapExpression(node.operand))) {
          return true
        }
      }
      if (ts.isPostfixUnaryExpression(node)
        && (node.operator === SK.PlusPlusToken || node.operator === SK.MinusMinusToken)) {
        return true
      }
      if (ts.isTemplateExpression(node)
        && node.templateSpans.some(span => !isPurePrimitiveConstExpr(unwrapExpression(span.expression)))) {
        return true
      }
      if (ts.isElementAccessExpression(node)) {
        return true
      }
      if (ts.isPropertyAccessExpression(node)) {
        return !isSafeParamRootedPropChain(node, currentFn)
      }
      if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
          if (ts.isSpreadAssignment(prop) || ts.isMethodDeclaration(prop)
            || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
            return true
          }
          if (prop.name && ts.isComputedPropertyName(prop.name)) return true
          const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
          if (!key || forbiddenCoercionObjectKeys.has(key)) return true
          if (ts.isShorthandPropertyAssignment(prop) && proxyBindings.has(prop.name.text)) return true
          if (ts.isPropertyAssignment(prop) && hasSyscallInSyncExpr(prop.initializer, visitedFns, false, undefined, currentFn)) return true
        }
        return false
      }
      if (ts.isNewExpression(node)) {
        const ctor = unwrapExpression(node.expression)
        if (allowTopLevelProxy && ts.isIdentifier(ctor) && ctor.text === 'Proxy'
          && !isNameShadowedAt(ctor, 'Proxy', 'global')
          && !hasPropertyMutationInSubtree(mod.parsed.file, 'Proxy')
          && (node.arguments?.length ?? 0) === 2) {
          const targetArg = node.arguments![0]!
          const handlerArg = node.arguments![1]!
          if (ts.isSpreadElement(targetArg) || ts.isSpreadElement(handlerArg)) return true
          if (hasSyscallInSyncExpr(targetArg, visitedFns, false, undefined, currentFn)) return true
          const handlerObj = unwrapExpression(handlerArg)
          if (!ts.isObjectLiteralExpression(handlerObj)) return true
          for (const prop of handlerObj.properties) {
            if (ts.isSpreadAssignment(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
              return true
            }
            if (prop.name && ts.isComputedPropertyName(prop.name)) return true
            if (ts.isMethodDeclaration(prop)) {
              if (!staticPropName(prop.name)) return true
              continue
            }
            if (ts.isPropertyAssignment(prop)) {
              if (!staticPropName(prop.name)) return true
              const init = unwrapExpression(prop.initializer)
              if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) continue
              return true
            }
            return true
          }
          if (result) result.returnsProxy = true
          return false
        }
        return true
      }
      if (ts.isCallExpression(node)) {
        const inner = unwrapExpression(node.expression)
        if (ts.isPropertyAccessExpression(inner)) {
          const prop = inner.name.text
          const recv = unwrapExpression(inner.expression)
          if (ts.isIdentifier(recv) && isModulePrivateWeakMap(recv) && (prop === 'get' || prop === 'set')) {
            if (node.arguments.some(arg => ts.isSpreadElement(arg))) return true
            if (prop === 'get' && node.arguments.length !== 1) return true
            if (prop === 'set') {
              if (node.arguments.length !== 2) return true
              const valArg = unwrapExpression(node.arguments[1]!)
              if (ts.isIdentifier(valArg) && (valArg.text === ctxParam
                || currentFn.parameters.some(p => ts.isIdentifier(p.name) && p.name.text === valArg.text))) {
                return true
              }
            }
            return node.arguments.some(arg => hasSyscallInSyncExpr(arg, visitedFns, false, undefined, currentFn))
          }
          if (ts.isIdentifier(recv) && recv.text === 'Promise' && prop === 'resolve'
            && !isNameShadowedAt(recv, 'Promise', 'global')
            && !hasPropertyMutationInSubtree(mod.parsed.file, 'Promise')) {
            if (node.arguments.length === 0) return false
            if (node.arguments.length === 1 && !ts.isSpreadElement(node.arguments[0]!)
              && isPurePrimitiveConstExpr(unwrapExpression(node.arguments[0]!))) {
              return false
            }
            return true
          }
          if (ts.isIdentifier(recv) && recv.text === 'Reflect' && prop === 'get'
            && !isNameShadowedAt(recv, 'Reflect', 'global')
            && !hasPropertyMutationInSubtree(mod.parsed.file, 'Reflect')) {
            if (node.arguments.length !== 2) return true
            const arg0 = node.arguments[0]!
            const arg1 = node.arguments[1]!
            if (ts.isSpreadElement(arg0) || ts.isSpreadElement(arg1)) return true
            if (!isCtxRootedPropChain(arg0, currentFn) || !isPureReflectKey(arg1, currentFn)) return true
            return false
          }
          if (sensitiveProps.has(prop) || dbTableMethods.has(prop) || storageMethods.has(prop)
            || prop === 'getUserIdentity' || prop === 'getTransactionMetrics') {
            return true
          }
          return true
        }
        if (ts.isIdentifier(inner)) {
          // Allow calling a local synchronous helper (e.g. `readBudget(ctx)` / `scope(ctx.db)`) only if its sync body also has no syscalls.
          let targetFn: ts.FunctionLikeDeclarationBase | undefined
          if (countBindingsInFunctionScope(fn, inner.text) === 0
            && countBindingsInFunctionScope(currentFn, inner.text) === 0
            && !isNameShadowedAt(inner, inner.text, 'top-level-local')) {
            targetFn = extractSingleLocalFnIn(mod, inner.text)
          }
          if (!targetFn && currentFn.body && ts.isBlock(currentFn.body)
            && countBindingsInFunctionScope(currentFn, inner.text) === 1
            && !isNameMutatedInSubtree(currentFn, inner.text)) {
            for (const s of currentFn.body.statements) {
              if (ts.isVariableStatement(s) && (s.declarationList.flags & NF.Const) !== 0) {
                for (const d of s.declarationList.declarations) {
                  if (ts.isIdentifier(d.name) && d.name.text === inner.text && d.initializer) {
                    const init = unwrapExpression(d.initializer)
                    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) targetFn = init
                  }
                }
              }
            }
          }
          if (!targetFn?.body || targetFn.asteriskToken || hasUnsafeParameters(targetFn)
            || (ts.canHaveModifiers(targetFn) && ts.getModifiers(targetFn)?.some(m => m.kind === SK.AsyncKeyword))) {
            return true
          }
          if (visitedFns.has(targetFn)) return true
          visitedFns.add(targetFn)
          let subHit = false
          const subRes = { returnsProxy: false }
          if (ts.isBlock(targetFn.body)) {
            for (const cs of targetFn.body.statements) {
              if (ts.isReturnStatement(cs)) {
                if (cs.expression) {
                  const ret = unwrapExpression(cs.expression)
                  if (!ts.isArrowFunction(ret) && !ts.isFunctionExpression(ret)
                    && hasSyscallInSyncExpr(cs.expression, visitedFns, allowTopLevelProxy, subRes, targetFn)) {
                    subHit = true
                    break
                  }
                }
                continue
              }
              if (ts.isVariableStatement(cs) && (cs.declarationList.flags & NF.Const) !== 0) {
                for (const d of cs.declarationList.declarations) {
                  if (!d.initializer || hasUnsafeBindingName(d.name)) {
                    subHit = true
                    break
                  }
                  const init = unwrapExpression(d.initializer)
                  if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)
                    && hasSyscallInSyncExpr(d.initializer, visitedFns, false, undefined, targetFn)) {
                    subHit = true
                    break
                  }
                }
                if (subHit) break
                continue
              }
              if (hasSyscallInSyncExpr(cs, visitedFns, false, undefined, targetFn)) {
                subHit = true
                break
              }
            }
          } else if (hasSyscallInSyncExpr(targetFn.body, visitedFns, allowTopLevelProxy, subRes, targetFn)) {
            subHit = true
          }
          visitedFns.delete(targetFn)
          if (subHit) return true
          if (subRes.returnsProxy && result) result.returnsProxy = true
          return node.arguments.some(arg => hasSyscallInSyncExpr(arg, visitedFns, false, undefined, currentFn))
        }
        return true
      }
      let hit = false
      forEachChild(node, (child) => {
        if (!hit && hasSyscallInSyncExpr(child, visitedFns, false, undefined, currentFn)) hit = true
      })
      return hit
    }
    const isAuthPassthroughProxy = (retExpr: ts.Expression): boolean => {
      const inner = unwrapExpression(retExpr)
      if (ts.isIdentifier(inner) && inner.text === ctxParam) return true
      if (!ts.isNewExpression(inner) || !ts.isIdentifier(inner.expression) || inner.expression.text !== 'Proxy'
        || isNameShadowedAt(inner.expression, 'Proxy', 'global')
        || hasPropertyMutationInSubtree(mod.parsed.file, 'Proxy')
        || (inner.arguments?.length ?? 0) !== 2) {
        return false
      }
      const targetArg = unwrapExpression(inner.arguments![0]!)
      const handlerArg = unwrapExpression(inner.arguments![1]!)
      if (!ts.isIdentifier(targetArg) || targetArg.text !== ctxParam || !ts.isObjectLiteralExpression(handlerArg)) return false
      if (handlerArg.properties.length !== 1) return false
      const trap = handlerArg.properties[0]!
      let trapFn: ts.FunctionLikeDeclarationBase | undefined
      if (ts.isPropertyAssignment(trap) && staticPropName(trap.name) === 'get') {
        const init = unwrapExpression(trap.initializer)
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) trapFn = init
      } else if (ts.isMethodDeclaration(trap) && staticPropName(trap.name) === 'get') {
        trapFn = trap
      }
      if (!trapFn || !trapFn.body || trapFn.parameters.length < 2 || hasUnsafeParameters(trapFn)) return false
      const pTarget = trapFn.parameters[0]!
      const pProp = trapFn.parameters[1]!
      if (!ts.isIdentifier(pTarget.name) || !ts.isIdentifier(pProp.name)) return false
      const trapRet = !ts.isBlock(trapFn.body)
        ? unwrapExpression(trapFn.body)
        : trapFn.body.statements.length === 1 && ts.isReturnStatement(trapFn.body.statements[0]!) && trapFn.body.statements[0]!.expression
          ? unwrapExpression(trapFn.body.statements[0]!.expression)
          : undefined
      if (!trapRet || !ts.isConditionalExpression(trapRet)) return false
      const cond = unwrapExpression(trapRet.condition)
      if (!ts.isBinaryExpression(cond) || cond.operatorToken.kind !== SK.EqualsEqualsEqualsToken) return false
      const cLeft = unwrapExpression(cond.left)
      const cRight = unwrapExpression(cond.right)
      const checksDb = (ts.isIdentifier(cLeft) && cLeft.text === pProp.name.text && ts.isStringLiteralLike(cRight) && cRight.text === 'db')
        || (ts.isIdentifier(cRight) && cRight.text === pProp.name.text && ts.isStringLiteralLike(cLeft) && cLeft.text === 'db')
      if (!checksDb) return false
      const fallback = unwrapExpression(trapRet.whenFalse)
      if (!ts.isCallExpression(fallback) || !ts.isPropertyAccessExpression(fallback.expression) || fallback.arguments.length !== 2) return false
      const rRecv = unwrapExpression(fallback.expression.expression)
      if (!ts.isIdentifier(rRecv) || rRecv.text !== 'Reflect' || isNameShadowedAt(rRecv, 'Reflect', 'global')
        || hasPropertyMutationInSubtree(mod.parsed.file, 'Reflect')
        || fallback.expression.name.text !== 'get') {
        return false
      }
      const a0 = unwrapExpression(fallback.arguments[0]!)
      const a1 = unwrapExpression(fallback.arguments[1]!)
      return ts.isIdentifier(a0) && a0.text === pTarget.name.text && ts.isIdentifier(a1) && a1.text === pProp.name.text
    }
    const checkBlock = (stmts: readonly ts.Statement[]) => {
      for (const stmt of stmts) {
        if (!valid) return
        if (ts.isReturnStatement(stmt)) {
          if (!stmt.expression || !isAuthPassthroughProxy(stmt.expression)) {
            valid = false
            return
          }
          if (ts.isNewExpression(unwrapExpression(stmt.expression))) sawProxyReturn = true
          continue
        }
        if (ts.isIfStatement(stmt)) {
          if (hasSyscallInSyncExpr(stmt.expression)) { valid = false; return }
          checkBlock(ts.isBlock(stmt.thenStatement) ? stmt.thenStatement.statements : [stmt.thenStatement])
          if (stmt.elseStatement) {
            checkBlock(ts.isBlock(stmt.elseStatement) ? stmt.elseStatement.statements : [stmt.elseStatement])
          }
          continue
        }
        if (ts.isVariableStatement(stmt) && (stmt.declarationList.flags & NF.Const) !== 0) {
          for (const decl of stmt.declarationList.declarations) {
            if (!decl.initializer || hasUnsafeBindingName(decl.name)) {
              valid = false
              return
            }
            if (ts.isIdentifier(decl.name)
              && (decl.name.text === ctxParam || countBindingsInFunctionScope(fn, decl.name.text) !== 1)) {
              valid = false
              return
            }
            const init = unwrapExpression(decl.initializer)
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) continue
            const initRes = { returnsProxy: false }
            if (hasSyscallInSyncExpr(decl.initializer, new Set(), ts.isIdentifier(decl.name), initRes, fn)) {
              valid = false
              return
            }
            if (initRes.returnsProxy && ts.isIdentifier(decl.name)) {
              proxyBindings.add(decl.name.text)
            }
          }
          continue
        }
        valid = false
      }
    }
    checkBlock(fn.body.statements)
    return valid && sawProxyReturn
  }

  type UnwrappedBudgetRegistration =
    | { kind: 'short-circuit-off' }
    | { kind: 'delegates-to-definition', definitionHandler: ts.FunctionLikeDeclarationBase, definitionObj?: ts.ObjectLiteralExpression }
    | { kind: 'delegates-public-off', definitionHandler: ts.FunctionLikeDeclarationBase }

  function unwrapBudgetLearnMutationInternal(
    mod: AnalysisMod,
    targetSymbol: string,
    allowPublic = false,
  ): UnwrappedBudgetRegistration | undefined {
    if (mod.parsed.headerUnresolved.length > 0) return undefined
    const exp = mod.parsed.exports.get(targetSymbol)
    if (!exp || exp.kind !== 'local' || exp.names.length !== 1) return undefined
    const decls = mod.parsed.localDecls.get(exp.names[0]!)
    if (!decls || decls.length !== 1) return undefined
    const decl = decls[0]!
    if (!ts.isVariableDeclaration(decl) || !decl.initializer) return undefined
    const regCall = unwrapExpression(decl.initializer)
    if (!ts.isCallExpression(regCall) || !hasVerifiedBuilderCall(mod, regCall)) return undefined

    // Locate `budgetIdent.internal` (or `budgetIdent.public` when allowed) as the last handler provider in `regCall.arguments[0]`.
    const defArg = unwrapExpression(regCall.arguments[0]!)
    let selected: { ident: ts.Identifier, side: 'internal' | 'public' } | undefined
    const extractBudgetMember = (expr: ts.Expression): { ident: ts.Identifier, side: 'internal' | 'public' } | undefined => {
      const inner = unwrapExpression(expr)
      if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken
        && (inner.name.text === 'internal' || (allowPublic && inner.name.text === 'public'))) {
        const recv = unwrapExpression(inner.expression)
        if (ts.isIdentifier(recv)) return { ident: recv, side: inner.name.text as 'internal' | 'public' }
      }
      return undefined
    }
    const directMember = extractBudgetMember(defArg)
    if (directMember) {
      selected = directMember
    } else if (ts.isObjectLiteralExpression(defArg)) {
      for (const prop of defArg.properties) {
        if (ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) return undefined
        if (ts.isSpreadAssignment(prop)) {
          selected = extractBudgetMember(prop.expression)
        } else if (prop.name && ts.isComputedPropertyName(prop.name)) {
          selected = undefined
        } else {
          const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
          if (!key || key === 'handler') selected = undefined
        }
      }
    }
    if (!selected) return undefined
    const budgetIdent = selected.ident
    const selectedSide = selected.side
    const budgetName = budgetIdent.text
    if (isNameShadowedAt(budgetIdent, budgetName, 'top-level-local') || isLocallyExportedName(mod, budgetName)) return undefined
    const budgetLocal = resolveModuleLocalConst(mod, budgetName)
    if (!budgetLocal || hasPropertyMutationInSubtree(mod.parsed.file, budgetName)) return undefined

    // Verify `budgetName` never escapes on EITHER `.internal` or `.public`.
    let escaped = false
    const checkBudgetUses = (n: ts.Node) => {
      if (escaped || isTypeSyntaxNode(n)) return
      if (ts.isIdentifier(n) && n.text === budgetName && n !== budgetLocal.decl.name && isIdentifierReference(n)
        && !isNameShadowedAt(n, budgetName, 'top-level-local')) {
        const cur = unwrapParentWrappers(n)
        const parent = cur.parent
        if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== cur || parent.questionDotToken) {
          escaped = true
          return
        }
        const member = parent.name.text
        if (member !== 'internal' && member !== 'public') {
          escaped = true
          return
        }
        const accessNode = unwrapParentWrappers(parent)
        if (isVerifiedBuilderDirectOrSpreadArg(mod, accessNode)) return
        if (member === selectedSide) {
          escaped = true
          return
        }
        // For the non-selected side, allow ONLY non-mutating `.args` reads or direct `.handler(...)` calls.
        const useParent = accessNode.parent
        if (useParent && ts.isPropertyAccessExpression(useParent) && useParent.expression === accessNode && !useParent.questionDotToken) {
          const propAccess = unwrapParentWrappers(useParent)
          const propParent = propAccess.parent
          if (useParent.name.text === 'args'
            && !(propParent && ts.isCallExpression(propParent) && propParent.expression === propAccess)
            && !(propParent && ts.isBinaryExpression(propParent) && isAssignmentOperator(propParent.operatorToken.kind) && propParent.left === propAccess)
            && !(propParent && ts.isDeleteExpression(propParent))) {
            return
          }
          if (member === 'public' && useParent.name.text === 'handler'
            && propParent && ts.isCallExpression(propParent) && propParent.expression === propAccess
            && isBudgetPublicHandlerDirectBuilderReturn(mod, propParent)) {
            return
          }
        }
        escaped = true
        return
      }
      forEachChild(n, checkBudgetUses)
    }
    checkBudgetUses(mod.parsed.file)
    if (escaped) return undefined

    // Verify exact unshadowed imported `budgetLearnMutation` call and AST shape (both `.internal` and `.public` sides).
    const budgetCall = unwrapExpression(budgetLocal.init)
    if (!ts.isCallExpression(budgetCall) || budgetCall.arguments.length < 3 || budgetCall.arguments.length > 5) return undefined
    if (budgetCall.arguments.some(arg => ts.isSpreadElement(arg))) return undefined
    const budgetCallee = unwrapExpression(budgetCall.expression)
    if (!ts.isIdentifier(budgetCallee) || mod.parsed.localDecls.has(budgetCallee.text)
      || isNameShadowedAt(budgetCallee, budgetCallee.text, 'import')) {
      return undefined
    }
    const imp = mod.parsed.imports.get(budgetCallee.text)
    if (!imp || imp.imported !== 'budgetLearnMutation') return undefined
    const helperFile = mod.resolve(imp.specifier)
    if (!helperFile) return undefined
    const verifiedHelper = parseVerifiedBudgetLearnMutationHelper(helperFile)
    if (!verifiedHelper) return undefined
    const {
      file: resolvedHelperFile,
      mod: helperMod,
      fn: helperFn,
      defParam,
      unavailParam,
      obsParam,
      optParam,
      localHelperFns,
      internalHandler,
      publicHandler,
    } = verifiedHelper

    const extractDefinitionObj = (): ts.ObjectLiteralExpression | undefined => {
      let defObjArg = unwrapExpression(budgetCall.arguments[1]!)
      if (ts.isIdentifier(defObjArg) && !isNameShadowedAt(defObjArg, defObjArg.text, 'top-level-local')) {
        const localDef = isUnaliasedLocalObjectConst(mod, defObjArg.text, ref => isAllowedOpObjectUse(mod, ref, true))
        if (!localDef) return undefined
        defObjArg = unwrapExpression(localDef.init)
      }
      return ts.isObjectLiteralExpression(defObjArg) ? defObjArg : undefined
    }
    const extractDefinitionHandler = (): { defObj: ts.ObjectLiteralExpression, handler: ts.FunctionLikeDeclarationBase } | undefined => {
      const defObj = extractDefinitionObj()
      if (!defObj) return undefined
      const handler = resolveObjectLiteralHandlerProp(defObj)
      return handler ? { defObj, handler } : undefined
    }

    if (selectedSide === 'public') {
      if (!publicHandler || !publicHandler.body || !ts.isBlock(publicHandler.body)) return undefined
      const pubCtxParam = (publicHandler.parameters[0]!.name as ts.Identifier).text
      const pubArgsParam = (publicHandler.parameters[1]!.name as ts.Identifier).text
      if (isNameMutatedInSubtree(publicHandler, pubCtxParam) || isNameMutatedInSubtree(publicHandler, pubArgsParam)) return undefined
      // Require `observeRefusal` (arg 3) to be omitted or unshadowed `undefined`.
      const obsArg = budgetCall.arguments[3] ? unwrapExpression(budgetCall.arguments[3]!) : undefined
      const obsIsUndefined = !obsArg || obsArg.kind === SK.UndefinedKeyword
        || (ts.isIdentifier(obsArg) && obsArg.text === 'undefined' && !isNameShadowedAt(obsArg, 'undefined', 'global'))
      if (!obsIsUndefined) return undefined
      // Inspect `public.handler`: `const bounded = LEARN_MEASUREMENT_CAPABILITIES.responses; if (!bounded && !observeRefusal) return await definition.handler(ctx, args)`
      const knownBools = new Map<string, boolean>()
      if (obsParam && !hasLocalBindingDeclaration(publicHandler, obsParam)) knownBools.set(obsParam, false)
      let stmtIdx = 0
      while (stmtIdx < publicHandler.body.statements.length) {
        const s = publicHandler.body.statements[stmtIdx]!
        if (!ts.isVariableStatement(s) || (s.declarationList.flags & NF.Const) === 0 || s.declarationList.declarations.length !== 1) break
        const d = s.declarationList.declarations[0]!
        if (!ts.isIdentifier(d.name) || !d.initializer || isNameMutatedInSubtree(publicHandler, d.name.text)) break
        const val = evalUnshadowedCapFlagIn(d.initializer, [helperFn, publicHandler], helperMod)
        if (val === undefined) break
        knownBools.set(d.name.text, val)
        stmtIdx++
      }
      const guardStmt = publicHandler.body.statements[stmtIdx]
      if (!guardStmt || !ts.isIfStatement(guardStmt) || guardStmt.elseStatement) return undefined
      const evalPubCond = (expr: ts.Expression): boolean | undefined => {
        const inner = unwrapExpression(expr)
        if (ts.isIdentifier(inner)) return knownBools.get(inner.text)
        if (ts.isPrefixUnaryExpression(inner) && inner.operator === SK.ExclamationToken) {
          const v = evalPubCond(inner.operand)
          return v === undefined ? undefined : !v
        }
        if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === SK.AmpersandAmpersandToken) {
          const l = evalPubCond(inner.left)
          if (l === false) return false
          if (l !== true) return undefined
          return evalPubCond(inner.right)
        }
        return evalUnshadowedCapFlagIn(inner, [helperFn, publicHandler], helperMod)
      }
      if (evalPubCond(guardStmt.expression) !== true) return undefined
      const pubRet = ts.isReturnStatement(guardStmt.thenStatement)
        ? guardStmt.thenStatement
        : ts.isBlock(guardStmt.thenStatement) && guardStmt.thenStatement.statements.length === 1
          && ts.isReturnStatement(guardStmt.thenStatement.statements[0]!)
          ? guardStmt.thenStatement.statements[0]!
          : undefined
      if (!pubRet?.expression) return undefined
      let retCall = unwrapExpression(pubRet.expression)
      if (ts.isAwaitExpression(retCall)) retCall = unwrapExpression(retCall.expression)
      if (!ts.isCallExpression(retCall) || retCall.arguments.length !== 2
        || !ts.isPropertyAccessExpression(retCall.expression) || retCall.expression.questionDotToken
        || retCall.expression.name.text !== 'handler') {
        return undefined
      }
      const recv = unwrapExpression(retCall.expression.expression)
      const a0 = unwrapExpression(retCall.arguments[0]!)
      const a1 = unwrapExpression(retCall.arguments[1]!)
      if (!ts.isIdentifier(recv) || recv.text !== defParam || hasLocalBindingDeclaration(publicHandler, defParam)
        || !ts.isIdentifier(a0) || a0.text !== pubCtxParam
        || !ts.isIdentifier(a1) || a1.text !== pubArgsParam) {
        return undefined
      }
      const definition = extractDefinitionHandler()
      if (!definition) return undefined
      return { kind: 'delegates-public-off', definitionHandler: definition.handler }
    }

    if (!internalHandler.body || !ts.isBlock(internalHandler.body)) return undefined
    const intCtxParam = (internalHandler.parameters[0]!.name as ts.Identifier).text
    const intArgsParam = (internalHandler.parameters[1]!.name as ts.Identifier).text
    if (isNameMutatedInSubtree(internalHandler, intCtxParam) || isNameMutatedInSubtree(internalHandler, intArgsParam)) return undefined

    // Parse call-site `options` (arg 4): fail closed on getters, spreads, computed keys, or non-literal values.
    let allowWhileResponsesOff: boolean | undefined = false
    const optionsArg = budgetCall.arguments[4] ? unwrapExpression(budgetCall.arguments[4]!) : undefined
    if (optionsArg) {
      if (optionsArg.kind === SK.UndefinedKeyword
        || (ts.isIdentifier(optionsArg) && optionsArg.text === 'undefined' && !isNameShadowedAt(optionsArg, 'undefined', 'global'))) {
        allowWhileResponsesOff = false
      } else if (ts.isObjectLiteralExpression(optionsArg)) {
        allowWhileResponsesOff = false
        for (const prop of optionsArg.properties) {
          if (!ts.isPropertyAssignment(prop) || ts.isComputedPropertyName(prop.name)) return undefined
          const key = staticPropName(prop.name)
          if (!key) return undefined
          const val = unwrapExpression(prop.initializer)
          if (!isPurePrimitiveConstExpr(val)) return undefined
          if (key === 'allowWhileResponsesOff') {
            if (val.kind === SK.TrueKeyword) allowWhileResponsesOff = true
            else if (val.kind === SK.FalseKeyword || val.kind === SK.UndefinedKeyword
              || (ts.isIdentifier(val) && val.text === 'undefined' && !isNameShadowedAt(val, 'undefined', 'global'))) {
              allowWhileResponsesOff = false
            } else {
              return undefined
            }
          }
        }
      } else {
        return undefined
      }
    }

    // Evaluate statement 0 of `internal.handler`: `if (!options?.allowWhileResponsesOff && !LEARN_MEASUREMENT_CAPABILITIES.responses) return unavailable`
    const firstStmt = internalHandler.body.statements[0]
    if (!firstStmt || !ts.isIfStatement(firstStmt) || firstStmt.elseStatement) return undefined
    const retInIf = ts.isReturnStatement(firstStmt.thenStatement)
      ? firstStmt.thenStatement
      : ts.isBlock(firstStmt.thenStatement) && firstStmt.thenStatement.statements.length === 1
        && ts.isReturnStatement(firstStmt.thenStatement.statements[0]!)
        ? firstStmt.thenStatement.statements[0]!
        : undefined
    if (!retInIf?.expression) return undefined
    const retVal = unwrapExpression(retInIf.expression)
    const returnsUnavailableParam = ts.isIdentifier(retVal) && retVal.text === unavailParam
      && !hasLocalBindingDeclaration(internalHandler, unavailParam)
    if (!returnsUnavailableParam && !isPurePrimitiveConstExpr(retVal)) return undefined

    const evalGuardCond = (expr: ts.Expression): boolean | undefined => {
      const inner = unwrapExpression(expr)
      if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === SK.AmpersandAmpersandToken) {
        const left = evalGuardCond(inner.left)
        if (left === false) return false
        if (left !== true) return undefined
        return evalGuardCond(inner.right)
      }
      if (optParam && ts.isPrefixUnaryExpression(inner) && inner.operator === SK.ExclamationToken) {
        const op = unwrapExpression(inner.operand)
        if (ts.isPropertyAccessExpression(op) && op.name.text === 'allowWhileResponsesOff') {
          const recv = unwrapExpression(op.expression)
          if (ts.isIdentifier(recv) && recv.text === optParam && !hasLocalBindingDeclaration(internalHandler, optParam)) {
            return !allowWhileResponsesOff
          }
        }
      }
      return evalUnshadowedCapFlagIn(inner, [helperFn, internalHandler], helperMod)
    }

    const guardVal = evalGuardCond(firstStmt.expression)
    if (guardVal === true) {
      // Verify `unavailable` arg is a pure non-thenable value so `async` return cannot invoke `.then` or mutate state.
      if (returnsUnavailableParam && !isPureNonThenableValue(budgetCall.arguments[2]!, mod)) return undefined
      return { kind: 'short-circuit-off' }
    }

    if (guardVal === false) {
      // `allowWhileResponsesOff: true` path: verify statement 1 runs `definition.handler(ctx, args)` (via `execute` and optional
      // auth-preserving `learnReadContext(ctx)`) before `observeRefusal`, with a catch block that always throws with zero reads/writes.
      const secondStmt = internalHandler.body.statements[1]
      if (!secondStmt) return undefined
      let invokeExpr: ts.Expression | undefined
      if (ts.isTryStatement(secondStmt)) {
        if (secondStmt.finallyBlock || !secondStmt.catchClause) return undefined
        if (!isZeroEffectAlwaysThrowBlock(secondStmt.catchClause.block, resolvedHelperFile, helperMod, new Set(), intCtxParam)) {
          return undefined
        }
        if (secondStmt.tryBlock.statements.length !== 1) return undefined
        const tryOnly = secondStmt.tryBlock.statements[0]!
        if (!ts.isReturnStatement(tryOnly) || !tryOnly.expression) return undefined
        invokeExpr = unwrapExpression(tryOnly.expression)
      } else if (ts.isReturnStatement(secondStmt) && secondStmt.expression) {
        invokeExpr = unwrapExpression(secondStmt.expression)
      }
      if (!invokeExpr) return undefined
      if (ts.isAwaitExpression(invokeExpr)) invokeExpr = unwrapExpression(invokeExpr.expression)
      if (!ts.isCallExpression(invokeExpr) || invokeExpr.arguments.length !== 2) return undefined
      const arg0 = unwrapExpression(invokeExpr.arguments[0]!)
      const arg1 = unwrapExpression(invokeExpr.arguments[1]!)
      if (!ts.isIdentifier(arg1) || arg1.text !== intArgsParam) return undefined
      const ctxPreserved = (ts.isIdentifier(arg0) && arg0.text === intCtxParam)
        || (ts.isCallExpression(arg0) && ts.isIdentifier(arg0.expression) && arg0.arguments.length === 1
          && ts.isIdentifier(unwrapExpression(arg0.arguments[0]!)) && (unwrapExpression(arg0.arguments[0]!) as ts.Identifier).text === intCtxParam
          && isAuthPreservingReadContextWrapper(resolvedHelperFile, helperMod, arg0.expression))
      if (!ctxPreserved) return undefined

      // Verify callee of `invokeExpr` calls `defParam.handler(ctx, args)` as its very first statement.
      let callsDefinitionHandlerFirst = false
      const invCallee = unwrapExpression(invokeExpr.expression)
      if (ts.isPropertyAccessExpression(invCallee) && !invCallee.questionDotToken && invCallee.name.text === 'handler') {
        const recv = unwrapExpression(invCallee.expression)
        callsDefinitionHandlerFirst = ts.isIdentifier(recv) && recv.text === defParam
          && !hasLocalBindingDeclaration(internalHandler, defParam)
      } else if (ts.isIdentifier(invCallee) && !hasLocalBindingDeclaration(internalHandler, invCallee.text)) {
        const execFn = localHelperFns.get(invCallee.text)
        if (execFn?.body && ts.isBlock(execFn.body) && !execFn.asteriskToken
          && execFn.parameters.length >= 2 && !hasUnsafeParameters(execFn)
          && execFn.parameters.every(p => ts.isIdentifier(p.name))) {
          const eCtx = (execFn.parameters[0]!.name as ts.Identifier).text
          const eArgs = (execFn.parameters[1]!.name as ts.Identifier).text
          if (!isNameMutatedInSubtree(execFn, eCtx) && !isNameMutatedInSubtree(execFn, eArgs)
            && !hasLocalBindingDeclaration(execFn, defParam)) {
            const firstExec = execFn.body.statements[0]
            let firstCallExpr: ts.Expression | undefined
            let requireAwait = false
            if (firstExec && ts.isVariableStatement(firstExec) && (firstExec.declarationList.flags & NF.Const) !== 0
              && firstExec.declarationList.declarations.length === 1
              && ts.isIdentifier(firstExec.declarationList.declarations[0]!.name)
              && firstExec.declarationList.declarations[0]!.initializer) {
              firstCallExpr = unwrapExpression(firstExec.declarationList.declarations[0]!.initializer)
              requireAwait = true
            } else if (firstExec && ts.isReturnStatement(firstExec) && firstExec.expression) {
              firstCallExpr = unwrapExpression(firstExec.expression)
            }
            if (firstCallExpr && ts.isAwaitExpression(firstCallExpr)) {
              firstCallExpr = unwrapExpression(firstCallExpr.expression)
            } else if (requireAwait) {
              firstCallExpr = undefined
            }
            if (firstCallExpr && ts.isCallExpression(firstCallExpr) && firstCallExpr.arguments.length === 2
              && ts.isPropertyAccessExpression(firstCallExpr.expression) && !firstCallExpr.expression.questionDotToken
              && firstCallExpr.expression.name.text === 'handler') {
              const recv = unwrapExpression(firstCallExpr.expression.expression)
              const fa0 = unwrapExpression(firstCallExpr.arguments[0]!)
              const fa1 = unwrapExpression(firstCallExpr.arguments[1]!)
              callsDefinitionHandlerFirst = ts.isIdentifier(recv) && recv.text === defParam
                && ts.isIdentifier(fa0) && fa0.text === eCtx
                && ts.isIdentifier(fa1) && fa1.text === eArgs
            }
          }
        }
      }
      if (!callsDefinitionHandlerFirst) return undefined

      const definition = extractDefinitionHandler()
      if (!definition) return undefined
      return { kind: 'delegates-to-definition', definitionHandler: definition.handler, definitionObj: definition.defObj }
    }

    return undefined
  }

  function readOnlyFromTargets(initialTargets: EdgeTarget[]): string | undefined {
    const visited = new Set<string>()
    const pending: EdgeTarget[] = [...initialTargets]
    while (pending.length) {
      const { file, symbol } = pending.pop()!
      const key = `${file}::${symbol}`
      if (visited.has(key)) continue
      visited.add(key)
      const matched = symbol === '*' ? (registeredBySource.get(file) ?? []) : (registeredByTarget.get(key) ?? [])
      const disallowed = matched.find(reg => reg.kind === 'component')
      if (disallowed) return `${file}: reaches component ${disallowed.id}`
      if (file === 'npm:locked' || file.endsWith('.json')) continue
      if (file.startsWith('npm:') || file.startsWith('virtual:') || !runtimeSource.test(file) || lockedFrameworkAffected(file).known) {
        return `opaque dependency ${file}`
      }
      const edges = dependencies(file, symbol)
      if (edges.unresolved.size) return `${file}: ${[...edges.unresolved][0]}`
      if (edges.writes) return `${file}: may write`
      if (edges.components.size) return `${file}: component access`
      for (const next of edges.writeTargets) {
        if (!provedBuilderEdge(next)) pending.push(next)
      }
    }
    return undefined
  }

  function isBudgetPublicHandlerReadOnly(
    sourceFile: string,
    mod: AnalysisMod,
    fn: ts.FunctionLikeDeclarationBase,
  ): boolean {
    if (!fn.body || fn.asteriskToken || hasUnsafeParameters(fn)) return false
    const ctxParam = fn.parameters[0]
    if (!ctxParam || !ts.isIdentifier(ctxParam.name)) return false
    const ctxName = ctxParam.name.text
    if (isNameMutatedInSubtree(fn, ctxName) || hasPropertyMutationInSubtree(fn, ctxName)) return false
    const targets: EdgeTarget[] = []
    const checkCall = (expr: ts.Expression): boolean => {
      let cur = unwrapExpression(expr)
      if (ts.isAwaitExpression(cur)) cur = unwrapExpression(cur.expression)
      if (!ts.isCallExpression(cur) || !ts.isIdentifier(cur.expression)) return false
      if (!cur.arguments.every(arg => !ts.isSpreadElement(arg)
        && ((ts.isIdentifier(unwrapExpression(arg)) && (unwrapExpression(arg) as ts.Identifier).text === ctxName)
          || isZeroEffectPureExprIn(arg, sourceFile, mod, new Set(), ctxName)))) {
        return false
      }
      const imp = mod.parsed.imports.get(cur.expression.text)
      if (imp && imp.imported !== '*' && !isNameShadowedAt(cur.expression, cur.expression.text, 'import')) {
        const nextFile = mod.resolve(imp.specifier)
        if (!nextFile) return false
        targets.push({ file: nextFile, symbol: imp.imported })
        return true
      }
      return false
    }
    if (!ts.isBlock(fn.body)) {
      return (checkCall(fn.body) || isZeroEffectPureExprIn(fn.body, sourceFile, mod, new Set(), ctxName))
        && readOnlyFromTargets(targets) === undefined
    }
    for (const stmt of fn.body.statements) {
      if (ts.isExpressionStatement(stmt)) {
        if (!checkCall(stmt.expression)) return false
        continue
      }
      if (ts.isReturnStatement(stmt)) {
        if (!stmt.expression || isZeroEffectPureExprIn(stmt.expression, sourceFile, mod, new Set(), ctxName) || checkCall(stmt.expression)) {
          continue
        }
        return false
      }
      return false
    }
    return targets.length > 0 && readOnlyFromTargets(targets) === undefined
  }

  function isEmptyMeasurementPaginateReadOnly(
    sourceFile: string,
    mod: AnalysisMod,
    targetSymbol: string,
  ): boolean {
    if (mod.parsed.headerUnresolved.length > 0) return false
    const exp = mod.parsed.exports.get(targetSymbol)
    if (!exp || exp.kind !== 'local' || exp.names.length !== 1) return false
    const decls = mod.parsed.localDecls.get(exp.names[0]!) ?? []
    let handlerFn: ts.FunctionLikeDeclarationBase | undefined
    for (const decl of decls) {
      if (!ts.isVariableDeclaration(decl) || !decl.initializer) continue
      const call = unwrapExpression(decl.initializer)
      if (!ts.isCallExpression(call) || !hasVerifiedBuilderCall(mod, call)) continue
      const defObj = unwrapExpression(call.arguments[0]!)
      if (!ts.isObjectLiteralExpression(defObj)) continue
      handlerFn = resolveObjectLiteralHandlerProp(defObj)
    }
    if (!handlerFn || !handlerFn.body || !ts.isBlock(handlerFn.body) || handlerFn.asteriskToken) return false

    const isPureQueryBuilderCallback = (arg: ts.Expression, ctxName: string, curFile: string, curMod: AnalysisMod): boolean => {
      const fn = unwrapExpression(arg)
      if (!ts.isArrowFunction(fn) || ts.isBlock(fn.body) || fn.parameters.length !== 1
        || !ts.isIdentifier(fn.parameters[0]!.name) || hasUnsafeParameters(fn)) {
        return false
      }
      const qName = fn.parameters[0]!.name.text
      const allowedQueryBuilderOps = new Set(['eq', 'lt', 'lte', 'gt', 'gte', 'field', 'and', 'or', 'not', 'neq'])
      const checkChain = (node: ts.Expression): boolean => {
        const inner = unwrapExpression(node)
        if (ts.isIdentifier(inner) && inner.text === qName) return true
        if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && !inner.expression.questionDotToken
          && allowedQueryBuilderOps.has(inner.expression.name.text)) {
          return checkChain(inner.expression.expression)
            && inner.arguments.every(a => !ts.isSpreadElement(a) && isZeroEffectPureExprIn(a, curFile, curMod, new Set(), ctxName))
        }
        return false
      }
      return checkChain(fn.body)
    }

    const matchEmptyMeasurementPaginate = (expr: ts.Expression, ctxName: string, curFile: string, curMod: AnalysisMod): boolean => {
      const awaited = unwrapExpression(expr)
      if (!ts.isAwaitExpression(awaited)) return false
      const term = unwrapExpression(awaited.expression)
      if (!ts.isCallExpression(term) || !ts.isPropertyAccessExpression(term.expression)
        || term.expression.questionDotToken || term.expression.name.text !== 'paginate'
        || term.arguments.length !== 1 || ts.isSpreadElement(term.arguments[0]!)) {
        return false
      }
      const paginateOpts = unwrapExpression(term.arguments[0]!)
      if (!ts.isObjectLiteralExpression(paginateOpts)
        || !isZeroEffectPureExprIn(paginateOpts, curFile, curMod, new Set(), ctxName)) {
        return false
      }
      let numItemsPositive = false
      for (const prop of paginateOpts.properties) {
        if (ts.isSpreadAssignment(prop) || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) return false
        if (prop.name && ts.isComputedPropertyName(prop.name)) return false
        const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
        if (!key) return false
        const valExpr = ts.isPropertyAssignment(prop) ? prop.initializer : ts.isShorthandPropertyAssignment(prop) ? prop.name : undefined
        if (!valExpr) return false
        if (key === 'numItems') {
          const n = evalPureFiniteNumber(valExpr, curMod)
          if (n === undefined || n <= 0) return false
          numItemsPositive = true
        } else if (key === 'maximumBytesRead' || key === 'maximumRowsRead') {
          const n = evalPureFiniteNumber(valExpr, curMod)
          if (n === undefined || n <= 0) return false
        }
      }
      if (!numItemsPositive) return false
      let cur = unwrapExpression(term.expression.expression)
      for (let steps = 0; steps < 8; steps++) {
        if (!ts.isCallExpression(cur) || !ts.isPropertyAccessExpression(cur.expression) || cur.expression.questionDotToken) return false
        const method = cur.expression.name.text
        if (method === 'query') {
          const tableArg = cur.arguments[0] ? unwrapExpression(cur.arguments[0]) : undefined
          if (!tableArg || !TS.isStringLiteralLike(tableArg) || !isMeasurementPlaneTable(tableArg.text)) return false
          const dbRecv = unwrapExpression(cur.expression.expression)
          if (!ts.isPropertyAccessExpression(dbRecv) || dbRecv.questionDotToken || dbRecv.name.text !== 'db') return false
          const ctxRecv = unwrapExpression(dbRecv.expression)
          return ts.isIdentifier(ctxRecv) && ctxRecv.text === ctxName
        }
        if (method === 'withIndex' || method === 'withSearchIndex') {
          if (cur.arguments.length < 1 || cur.arguments.length > 2 || !TS.isStringLiteralLike(unwrapExpression(cur.arguments[0]!))) return false
          if (cur.arguments[1] && !isPureQueryBuilderCallback(cur.arguments[1]!, ctxName, curFile, curMod)) return false
          cur = unwrapExpression(cur.expression.expression)
          continue
        }
        if (method === 'order') {
          if (cur.arguments.length !== 1 || !TS.isStringLiteralLike(unwrapExpression(cur.arguments[0]!))) return false
          cur = unwrapExpression(cur.expression.expression)
          continue
        }
        return false
      }
      return false
    }

    const checkFn = (
      curFile: string,
      curMod: AnalysisMod,
      fn: ts.FunctionLikeDeclarationBase,
      ctxIdx: number,
      depth: number,
    ): boolean => {
      if (depth > 2 || !fn.body || !ts.isBlock(fn.body) || fn.asteriskToken || hasUnsafeParameters(fn)) return false
      const ctxParam = fn.parameters[ctxIdx]
      if (!ctxParam || !ts.isIdentifier(ctxParam.name)) return false
      const ctxName = ctxParam.name.text
      if (countLocalBindingDeclarations(fn, ctxName) !== 1
        || isNameMutatedInSubtree(fn, ctxName) || hasPropertyMutationInSubtree(fn, ctxName)) {
        return false
      }
      const emptyPageVars = new Set<string>()
      let sawEmptyPaginate = false
      const checkStmts = (stmts: readonly ts.Statement[]): boolean => {
        for (const stmt of stmts) {
          if (ts.isVariableStatement(stmt)) {
            if ((stmt.declarationList.flags & NF.Const) === 0) return false
            for (const d of stmt.declarationList.declarations) {
              if (!ts.isIdentifier(d.name) || !d.initializer || d.name.text === ctxName || emptyPageVars.has(d.name.text)) return false
              if (matchEmptyMeasurementPaginate(d.initializer, ctxName, curFile, curMod)) {
                if (countLocalBindingDeclarations(fn, d.name.text) !== 1
                  || isNameMutatedInSubtree(fn, d.name.text) || hasPropertyMutationInSubtree(fn, d.name.text)) {
                  return false
                }
                // Also reject any mutating array call on `page.page`.
                let mutatesPage = false
                const scanMut = (n: ts.Node) => {
                  if (mutatesPage || isTypeSyntaxNode(n)) return
                  if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
                    && mutatingPropertyMethods.has(n.expression.name.text)) {
                    let r = unwrapExpression(n.expression.expression)
                    while (ts.isPropertyAccessExpression(r)) r = unwrapExpression(r.expression)
                    if (ts.isIdentifier(r) && r.text === d.name.text) {
                      mutatesPage = true
                      return
                    }
                  }
                  forEachChild(n, scanMut)
                }
                scanMut(fn.body!)
                if (mutatesPage) return false
                emptyPageVars.add(d.name.text)
                sawEmptyPaginate = true
                continue
              }
              if (!isZeroEffectPureExprIn(d.initializer, curFile, curMod, new Set(), ctxName, undefined, emptyPageVars)) return false
            }
            continue
          }
          if (ts.isForOfStatement(stmt)) {
            const iter = unwrapExpression(stmt.expression)
            if (ts.isPropertyAccessExpression(iter) && !iter.questionDotToken && iter.name.text === 'page') {
              const recv = unwrapExpression(iter.expression)
              if (ts.isIdentifier(recv) && emptyPageVars.has(recv.text)) continue
            }
            return false
          }
          if (ts.isIfStatement(stmt)) {
            const cond = unwrapExpression(stmt.expression)
            let alwaysFalse = false
            if (ts.isPrefixUnaryExpression(cond) && cond.operator === SK.ExclamationToken) {
              const op = unwrapExpression(cond.operand)
              if (ts.isPropertyAccessExpression(op) && !op.questionDotToken && op.name.text === 'isDone') {
                const recv = unwrapExpression(op.expression)
                if (ts.isIdentifier(recv) && emptyPageVars.has(recv.text)) alwaysFalse = true
              }
            }
            if (!alwaysFalse) return false
            if (stmt.elseStatement) {
              const elseStmts = ts.isBlock(stmt.elseStatement) ? stmt.elseStatement.statements : [stmt.elseStatement]
              if (!checkStmts(elseStmts)) return false
            }
            continue
          }
          if (ts.isReturnStatement(stmt)) {
            if (!stmt.expression || isZeroEffectPureExprIn(stmt.expression, curFile, curMod, new Set(), ctxName, undefined, emptyPageVars)) {
              return sawEmptyPaginate
            }
            return false
          }
          if (ts.isExpressionStatement(stmt)) {
            let call = unwrapExpression(stmt.expression)
            if (ts.isAwaitExpression(call)) call = unwrapExpression(call.expression)
            if (ts.isCallExpression(call) && ts.isIdentifier(call.expression)) {
              const nextCtxIdx = call.arguments.findIndex(arg =>
                ts.isIdentifier(unwrapExpression(arg)) && (unwrapExpression(arg) as ts.Identifier).text === ctxName)
              if (nextCtxIdx >= 0 && call.arguments.every((arg, i) => i === nextCtxIdx
                || (!ts.isSpreadElement(arg) && isZeroEffectPureExprIn(arg, curFile, curMod, new Set(), ctxName, undefined, emptyPageVars)))) {
                const helper = resolveCalleeFnIn(curFile, curMod, call.expression)
                if (helper && checkFn(helper.file, helper.mod, helper.fn, nextCtxIdx, depth + 1)) {
                  sawEmptyPaginate = true
                  continue
                }
              }
            }
            return false
          }
          return false
        }
        return sawEmptyPaginate
      }
      return checkStmts(fn.body.statements)
    }

    return checkFn(sourceFile, mod, handlerFn, 0, 0)
  }

  const readOnlyCache = new Map<string, string | undefined>()
  // Proof (d): resolved call graph has zero Convex writes and zero unresolved/opaque edges.
  function readOnly(entry: Registration): string | undefined {
    const start = 'target' in entry ? registrations.get(entry.target) : entry
    if (!start || start.kind !== 'convex') return `${entry.id} is not a root Convex function`
    if (readOnlyCache.has(start.id)) return readOnlyCache.get(start.id)
    const startMod = readModuleForAnalysis(start.source)
    if (startMod) {
      const symbol = entryExportSymbol(start)
      const unwrapped = unwrapBudgetLearnMutationInternal(startMod, symbol, true)
      if (unwrapped?.kind === 'short-circuit-off') {
        readOnlyCache.set(start.id, undefined)
        return undefined
      }
      if (unwrapped?.kind === 'delegates-public-off'
        && isBudgetPublicHandlerReadOnly(start.source, startMod, unwrapped.definitionHandler)) {
        readOnlyCache.set(start.id, undefined)
        return undefined
      }
      if (isEmptyMeasurementPaginateReadOnly(start.source, startMod, symbol)) {
        readOnlyCache.set(start.id, undefined)
        return undefined
      }
    }
    const result = readOnlyFromTargets([{ file: start.source, symbol: entryExportSymbol(start) }])
    readOnlyCache.set(start.id, result)
    return result
  }

  // Proof (e): a scheduled/cron entry whose handler unconditionally checks
  // ctx.auth.getUserIdentity() and throws when null (which is always null for
  // scheduled Convex executions) before any branch, loop, write, or side effect.
  function scheduledRequiresAuth(entry: Registration): string | undefined {
    if (entry.kind !== 'scheduled' && entry.kind !== 'cron') return `${entry.id} is not a scheduled or cron registration`
    const target = registrations.get(entry.target)
    if (!target || target.kind !== 'convex') return `${entry.id} does not target a root Convex function`
    const targetSymbol = entryExportSymbol(target)
    const mod = readModuleForAnalysis(target.source)
    if (!mod) return `unable to read ${target.source}`
    if (mod.parsed.headerUnresolved.length > 0) return `${target.source}: ${mod.parsed.headerUnresolved[0]!.label}`
    const exp = mod.parsed.exports.get(targetSymbol)
    if (!exp || exp.kind !== 'local' || exp.names.length !== 1) return `${entry.id} export ${targetSymbol} is not a local registration`
    const decls = mod.parsed.localDecls.get(exp.names[0]!) ?? []
    let handlerFn: ts.FunctionLikeDeclarationBase | undefined
    let defObjForArgs: ts.ObjectLiteralExpression | undefined
    const unwrappedBudget = unwrapBudgetLearnMutationInternal(mod, targetSymbol)
    if (unwrappedBudget?.kind === 'delegates-to-definition') {
      handlerFn = unwrappedBudget.definitionHandler
      defObjForArgs = unwrappedBudget.definitionObj
    } else if (!unwrappedBudget) {
      for (const decl of decls) {
        if (!ts.isVariableDeclaration(decl) || !decl.initializer) continue
        const call = unwrapExpression(decl.initializer)
        if (!ts.isCallExpression(call) || !hasVerifiedBuilderCall(mod, call)) continue
        let defObj = unwrapExpression(call.arguments[0]!)
        if (ts.isIdentifier(defObj) && !isNameShadowedAt(defObj, defObj.text, 'top-level-local')) {
          const localDef = isUnaliasedLocalObjectConst(mod, defObj.text, ref => isAllowedOpObjectUse(mod, ref, true))
          if (!localDef) continue
          defObj = unwrapExpression(localDef.init)
        }
        if (!ts.isObjectLiteralExpression(defObj)) continue
        handlerFn = resolveObjectLiteralHandlerProp(defObj)
        defObjForArgs = defObj
      }
    }
    if (!handlerFn || !handlerFn.body) return `${entry.id} has no statically inspectable registration handler`
    if (hasUnsafeParameters(handlerFn)) return `${entry.id} handler parameters contain defaults, rest, or computed bindings`
    const firstParam = handlerFn.parameters[0]
    if (!firstParam || !ts.isIdentifier(firstParam.name)) return `${entry.id} handler does not bind ctx as a plain identifier`

    // Collect top-level string-validated fields from the Convex `args` schema so string-only
    // validation helpers (e.g. `assertIdempotencyKey(args.idempotencyKey)` calling `key.trim()`)
    // are only accepted on arguments guaranteed to be primitive strings by Convex validation.
    const validatedStringFields = new Set<string>()
    const collectStringArgsFields = (argsExpr: ts.Expression, curMod: AnalysisMod, depth = 0) => {
      if (depth > 3) return
      const inner = unwrapExpression(argsExpr)
      if (ts.isObjectLiteralExpression(inner)) {
        for (const prop of inner.properties) {
          if (ts.isSpreadAssignment(prop)) {
            collectStringArgsFields(prop.expression, curMod, depth + 1)
            continue
          }
          if (!ts.isPropertyAssignment(prop) || ts.isComputedPropertyName(prop.name)) continue
          const key = staticPropName(prop.name)
          if (!key) continue
          const val = unwrapExpression(prop.initializer)
          if (ts.isCallExpression(val) && ts.isPropertyAccessExpression(val.expression) && !val.expression.questionDotToken) {
            const vRoot = unwrapExpression(val.expression.expression)
            const vMethod = val.expression.name.text
            if (ts.isIdentifier(vRoot) && isVerifiedConvexValuesRoot(vRoot, curMod.parsed.imports)) {
              if (vMethod === 'string' && val.arguments.length === 0) {
                validatedStringFields.add(key)
              } else if (vMethod === 'literal' && val.arguments.length === 1
                && ts.isStringLiteralLike(unwrapExpression(val.arguments[0]!))) {
                validatedStringFields.add(key)
              }
            }
          }
        }
        return
      }
      if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken && inner.name.text === 'args') {
        const recv = unwrapExpression(inner.expression)
        if (ts.isIdentifier(recv) && !isNameShadowedAt(recv, recv.text, 'top-level-local')) {
          const localOp = isUnaliasedLocalObjectConst(curMod, recv.text, ref => isAllowedOpObjectUse(curMod, ref, false))
          if (localOp) {
            const opObj = unwrapExpression(localOp.init)
            if (ts.isObjectLiteralExpression(opObj)) {
              for (const prop of opObj.properties) {
                if (ts.isPropertyAssignment(prop) && staticPropName(prop.name) === 'args') {
                  collectStringArgsFields(prop.initializer, curMod, depth + 1)
                }
              }
            }
          }
        }
      }
    }
    if (defObjForArgs) {
      for (const prop of defObjForArgs.properties) {
        if (ts.isPropertyAssignment(prop) && staticPropName(prop.name) === 'args') {
          collectStringArgsFields(prop.initializer, mod)
        }
      }
    }

    const isAwaitedGetUserIdentity = (expr: ts.Expression, ctxName: string): boolean => {
      const cur = unwrapExpression(expr)
      if (!ts.isAwaitExpression(cur)) return false
      const inner = unwrapExpression(cur.expression)
      if (!ts.isCallExpression(inner) || inner.arguments.length !== 0) return false
      const callee = unwrapExpression(inner.expression)
      if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'getUserIdentity') return false
      const auth = unwrapExpression(callee.expression)
      if (!ts.isPropertyAccessExpression(auth) || auth.name.text !== 'auth') return false
      const recv = unwrapExpression(auth.expression)
      return ts.isIdentifier(recv) && recv.text === ctxName
    }

    type UnauthOutcome = 'throw' | 'null' | 'undefined'

    const isUndefinedExpr = (n: ts.Expression) =>
      n.kind === SK.UndefinedKeyword || (ts.isIdentifier(n) && n.text === 'undefined')

    const alwaysTruthyWhenUnauth = (
      expr: ts.Expression,
      unauthVars: ReadonlyMap<string, 'null' | 'undefined'>,
      ctxName: string,
    ): boolean => {
      const cur = unwrapExpression(expr)
      if (ts.isPrefixUnaryExpression(cur) && cur.operator === SK.ExclamationToken) {
        const op = unwrapExpression(cur.operand)
        if (ts.isIdentifier(op) && unauthVars.has(op.text)) return true
        if (isAwaitedGetUserIdentity(op, ctxName)) return true
      }
      if (ts.isBinaryExpression(cur)) {
        const op = cur.operatorToken.kind
        if (op === SK.BarBarToken) {
          // Only left-hand side is guaranteed to short-circuit before RHS runs.
          return alwaysTruthyWhenUnauth(cur.left, unauthVars, ctxName)
        }
        if (op === SK.EqualsEqualsToken || op === SK.EqualsEqualsEqualsToken) {
          const left = unwrapExpression(cur.left)
          const right = unwrapExpression(cur.right)
          const matchesLiteral = (varKind: 'null' | 'undefined', lit: ts.Expression) => {
            if (op === SK.EqualsEqualsToken) return lit.kind === SK.NullKeyword || isUndefinedExpr(lit)
            return (varKind === 'null' && lit.kind === SK.NullKeyword)
              || (varKind === 'undefined' && isUndefinedExpr(lit))
          }
          if (ts.isIdentifier(left)) {
            const kind = unauthVars.get(left.text)
            if (kind && matchesLiteral(kind, right)) return true
          }
          if (ts.isIdentifier(right)) {
            const kind = unauthVars.get(right.text)
            if (kind && matchesLiteral(kind, left)) return true
          }
        }
      }
      return false
    }

    const isAuthPrecheckPureExpr = (
      node: ts.Expression,
      currentFile: string,
      currentMod: AnalysisMod,
      ctxName: string,
      allowStatelessErrorNew = false,
    ): boolean => {
      const expr = unwrapExpression(node)
      if (primitive(expr) || expr.kind === SK.UndefinedKeyword) return true
      if (ts.isIdentifier(expr)) return expr.text !== ctxName
      if (ts.isPrefixUnaryExpression(expr)) {
        if (expr.operator === SK.PlusPlusToken || expr.operator === SK.MinusMinusToken) return false
        if (coercingPrefixOps.has(expr.operator) && containsObjectOrArrayLiteral(expr.operand)) return false
        return isAuthPrecheckPureExpr(expr.operand, currentFile, currentMod, ctxName, allowStatelessErrorNew)
      }
      if (ts.isTypeOfExpression(expr)) {
        return isAuthPrecheckPureExpr(expr.expression, currentFile, currentMod, ctxName, allowStatelessErrorNew)
      }
      if (ts.isBinaryExpression(expr)) {
        const op = expr.operatorToken.kind
        if (isAssignmentOperator(op) || op === SK.CommaToken || op === SK.InstanceOfKeyword || op === SK.InKeyword) return false
        if (coercingBinaryOps.has(op)
          && (containsObjectOrArrayLiteral(expr.left) || containsObjectOrArrayLiteral(expr.right))) {
          return false
        }
        return isAuthPrecheckPureExpr(expr.left, currentFile, currentMod, ctxName, allowStatelessErrorNew)
          && isAuthPrecheckPureExpr(expr.right, currentFile, currentMod, ctxName, allowStatelessErrorNew)
      }
      if (ts.isConditionalExpression(expr)) {
        return isAuthPrecheckPureExpr(expr.condition, currentFile, currentMod, ctxName, allowStatelessErrorNew)
          && isAuthPrecheckPureExpr(expr.whenTrue, currentFile, currentMod, ctxName, allowStatelessErrorNew)
          && isAuthPrecheckPureExpr(expr.whenFalse, currentFile, currentMod, ctxName, allowStatelessErrorNew)
      }
      if (ts.isTemplateExpression(expr)) {
        return expr.templateSpans.every(span => !containsObjectOrArrayLiteral(span.expression)
          && isAuthPrecheckPureExpr(span.expression, currentFile, currentMod, ctxName, allowStatelessErrorNew))
      }
      if (ts.isPropertyAccessExpression(expr)) {
        return isAuthPrecheckPureExpr(expr.expression, currentFile, currentMod, ctxName, allowStatelessErrorNew)
      }
      if (ts.isElementAccessExpression(expr)) {
        return !containsObjectOrArrayLiteral(expr.argumentExpression)
          && isAuthPrecheckPureExpr(expr.expression, currentFile, currentMod, ctxName, allowStatelessErrorNew)
          && isAuthPrecheckPureExpr(expr.argumentExpression, currentFile, currentMod, ctxName, allowStatelessErrorNew)
      }
      if (ts.isObjectLiteralExpression(expr)) {
        return expr.properties.every((prop) => {
          if (ts.isSpreadAssignment(prop) || ts.isMethodDeclaration(prop)
            || ts.isGetAccessorDeclaration(prop) || ts.isSetAccessorDeclaration(prop)) {
            return false
          }
          if (prop.name && ts.isComputedPropertyName(prop.name)) return false
          const key = ts.isShorthandPropertyAssignment(prop) ? prop.name.text : staticPropName(prop.name)
          if (!key || forbiddenCoercionObjectKeys.has(key)) return false
          if (ts.isPropertyAssignment(prop)) {
            return isAuthPrecheckPureExpr(prop.initializer, currentFile, currentMod, ctxName, allowStatelessErrorNew)
          }
          if (ts.isShorthandPropertyAssignment(prop)) return prop.name.text !== ctxName
          return false
        })
      }
      if (ts.isArrayLiteralExpression(expr)) {
        return expr.elements.every(el => !ts.isSpreadElement(el)
          && isAuthPrecheckPureExpr(el, currentFile, currentMod, ctxName, allowStatelessErrorNew))
      }
      if (allowStatelessErrorNew && ts.isNewExpression(expr) && ts.isIdentifier(expr.expression)) {
        return isPureErrorClassIdent(expr.expression, currentMod)
          && (expr.arguments ?? []).every(arg => !ts.isSpreadElement(arg)
            && isAuthPrecheckPureExpr(arg, currentFile, currentMod, ctxName, false))
      }
      return false
    }
    const isDateNowCall = (expr: ts.Expression, currentMod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase): boolean => {
      const cur = unwrapExpression(expr)
      if (!ts.isCallExpression(cur) || cur.arguments.length !== 0 || !ts.isPropertyAccessExpression(cur.expression)
        || cur.expression.questionDotToken || cur.expression.name.text !== 'now') {
        return false
      }
      const recv = unwrapExpression(cur.expression.expression)
      return ts.isIdentifier(recv) && recv.text === 'Date'
        && !isNameShadowedAt(recv, 'Date', 'global')
        && !hasLocalBindingDeclaration(fn, 'Date')
        && !hasPropertyMutationInSubtree(currentMod.parsed.file, 'Date')
    }
    const alwaysThrows = (
      stmt: ts.Statement,
      currentFile: string,
      currentMod: AnalysisMod,
      ctxName: string,
    ): boolean => {
      if (ts.isThrowStatement(stmt)) {
        return !stmt.expression || isAuthPrecheckPureExpr(stmt.expression, currentFile, currentMod, ctxName, true)
      }
      if (ts.isBlock(stmt)) {
        for (const inner of stmt.statements) {
          if (ts.isThrowStatement(inner)) {
            return !inner.expression || isAuthPrecheckPureExpr(inner.expression, currentFile, currentMod, ctxName, true)
          }
          if (ts.isVariableStatement(inner) && (inner.declarationList.flags & NF.Const) !== 0
            && inner.declarationList.declarations.every(d =>
              !hasUnsafeBindingName(d.name)
              && d.initializer && isAuthPrecheckPureExpr(d.initializer, currentFile, currentMod, ctxName, true))) {
            continue
          }
          return false
        }
      }
      return false
    }

    const unauthReturnKind = (stmt: ts.Statement): 'null' | 'undefined' | undefined => {
      const kindOf = (s: ts.Statement): 'null' | 'undefined' | undefined => {
        if (!ts.isReturnStatement(s)) return undefined
        if (!s.expression) return 'undefined'
        const val = unwrapExpression(s.expression)
        if (val.kind === SK.NullKeyword) return 'null'
        if (isUndefinedExpr(val)) return 'undefined'
        return undefined
      }
      const direct = kindOf(stmt)
      if (direct) return direct
      if (ts.isBlock(stmt) && stmt.statements.length === 1) return kindOf(stmt.statements[0]!)
      return undefined
    }

    const resolveHelperFn = (
      currentFile: string,
      currentMod: AnalysisMod,
      calleeExpr: ts.Expression,
    ): { file: string, mod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase } | undefined => {
      const inner = unwrapExpression(calleeExpr)
      if (ts.isIdentifier(inner)) {
        return resolveCalleeFnIn(currentFile, currentMod, inner)
      }
      if (ts.isPropertyAccessExpression(inner) && !inner.questionDotToken && inner.name.text === 'handler') {
        const recv = unwrapExpression(inner.expression)
        if (ts.isIdentifier(recv) && !isNameShadowedAt(recv, recv.text, 'top-level-local')) {
          const localObj = isUnaliasedLocalObjectConst(currentMod, recv.text, ref => isAllowedOpObjectUse(currentMod, ref, false))
          if (localObj) {
            const objInit = unwrapExpression(localObj.init)
            if (ts.isObjectLiteralExpression(objInit)) {
              const memberFn = resolveObjectLiteralHandlerProp(objInit)
              if (memberFn && !containsThisKeyword(memberFn)) {
                return { file: currentFile, mod: currentMod, fn: memberFn }
              }
            }
          }
        }
      }
      return undefined
    }

    const checkFunction = (
      currentFile: string,
      currentMod: AnalysisMod,
      fn: ts.FunctionLikeDeclarationBase,
      ctxParamIndex: number,
      seen: Set<string>,
      argsParamIndex?: number,
    ): UnauthOutcome | undefined => {
      if (fn.asteriskToken || hasUnsafeParameters(fn)) return undefined
      const param = fn.parameters[ctxParamIndex]
      if (!param || !ts.isIdentifier(param.name) || !fn.body) return undefined
      const ctxName = param.name.text
      if (hasPropertyMutationInSubtree(fn, ctxName)) return undefined
      const argsParam = argsParamIndex !== undefined ? fn.parameters[argsParamIndex] : undefined
      const argsIdentName = argsParam && ts.isIdentifier(argsParam.name)
        && !isNameMutatedInSubtree(fn, argsParam.name.text) && !hasPropertyMutationInSubtree(fn, argsParam.name.text)
        ? argsParam.name.text
        : undefined
      const destructuredStringArgs = new Set<string>()
      if (argsParam && ts.isObjectBindingPattern(argsParam.name)) {
        for (const el of argsParam.name.elements) {
          if (ts.isIdentifier(el.name)) {
            const key = el.propertyName ? staticPropName(el.propertyName) : el.name.text
            if (key && validatedStringFields.has(key) && !isNameMutatedInSubtree(fn, el.name.text)) {
              destructuredStringArgs.add(el.name.text)
            }
          }
        }
      }
      const visitKey = `${currentFile}:${fn.pos}:${ctxParamIndex}:${argsParamIndex ?? -1}`
      if (seen.has(visitKey)) return undefined
      seen.add(visitKey)

      const isGuaranteedStringArg = (arg: ts.Expression): boolean => {
        const inner = unwrapExpression(arg)
        if (ts.isStringLiteralLike(inner)) return true
        if (ts.isTemplateExpression(inner) && isZeroEffectPureExprIn(inner, currentFile, currentMod, new Set(), ctxName)) return true
        if (ts.isIdentifier(inner) && destructuredStringArgs.has(inner.text)) return true
        if (argsIdentName && ts.isPropertyAccessExpression(inner) && !inner.questionDotToken
          && validatedStringFields.has(inner.name.text)) {
          const recv = unwrapExpression(inner.expression)
          return ts.isIdentifier(recv) && recv.text === argsIdentName
        }
        return false
      }

      const matchHelperCall = (expr: ts.Expression, requireAwait: boolean): {
        helper: { file: string, mod: AnalysisMod, fn: ts.FunctionLikeDeclarationBase }
        ctxArgIndex: number
        argsArgIndex?: number
      } | undefined => {
        let cur = unwrapExpression(expr)
        const awaited = ts.isAwaitExpression(cur)
        if (awaited) cur = unwrapExpression(cur.expression)
        if (requireAwait && !awaited) return undefined
        if (!ts.isCallExpression(cur)) return undefined
        const ctxArgIndex = cur.arguments.findIndex((arg) => {
          const unwrapped = unwrapExpression(arg)
          return ts.isIdentifier(unwrapped) && unwrapped.text === ctxName
        })
        if (ctxArgIndex < 0) return undefined
        if (!cur.arguments.every((arg, i) => {
          if (i === ctxArgIndex) return true
          if (ts.isSpreadElement(arg)) return false
          const u = unwrapExpression(arg)
          if (ts.isArrowFunction(u) || ts.isFunctionExpression(u)) {
            return !isNameMutatedInSubtree(u, ctxName) && !hasPropertyMutationInSubtree(u, ctxName)
          }
          return isAuthPrecheckPureExpr(arg, currentFile, currentMod, ctxName)
        })) {
          return undefined
        }
        const argsArgIndex = argsIdentName
          ? cur.arguments.findIndex((arg, i) => {
              if (i === ctxArgIndex) return false
              const unwrapped = unwrapExpression(arg)
              return ts.isIdentifier(unwrapped) && unwrapped.text === argsIdentName
            })
          : -1
        const helper = resolveHelperFn(currentFile, currentMod, cur.expression)
        return helper ? { helper, ctxArgIndex, argsArgIndex: argsArgIndex >= 0 ? argsArgIndex : undefined } : undefined
      }

      const exprUnconditionallyThrowsAuth = (expr: ts.Expression): boolean => {
        const cur = unwrapExpression(expr)
        const called = matchHelperCall(cur, true)
        if (called && checkFunction(called.helper.file, called.helper.mod, called.helper.fn, called.ctxArgIndex, seen, called.argsArgIndex) === 'throw') {
          return true
        }
        if (ts.isPrefixUnaryExpression(cur) && cur.operator !== SK.PlusPlusToken && cur.operator !== SK.MinusMinusToken) {
          return exprUnconditionallyThrowsAuth(cur.operand)
        }
        if (ts.isTypeOfExpression(cur) || ts.isVoidExpression(cur)) {
          return exprUnconditionallyThrowsAuth(cur.expression)
        }
        if (ts.isConditionalExpression(cur)) {
          return exprUnconditionallyThrowsAuth(cur.condition)
        }
        if (ts.isBinaryExpression(cur) && !isAssignmentOperator(cur.operatorToken.kind)) {
          if (exprUnconditionallyThrowsAuth(cur.left)) return true
          const op = cur.operatorToken.kind
          if ((op === SK.EqualsEqualsEqualsToken || op === SK.ExclamationEqualsEqualsToken
            || op === SK.EqualsEqualsToken || op === SK.ExclamationEqualsToken)
            && isAuthPrecheckPureExpr(cur.left, currentFile, currentMod, ctxName)) {
            return exprUnconditionallyThrowsAuth(cur.right)
          }
        }
        return false
      }

      if (!ts.isBlock(fn.body)) {
        // Concise arrow body returns the helper's Promise directly to the Convex runtime / awaiting caller.
        const called = matchHelperCall(fn.body, false)
        return called ? checkFunction(called.helper.file, called.helper.mod, called.helper.fn, called.ctxArgIndex, seen, called.argsArgIndex) : undefined
      }

      const unauthVars = new Map<string, 'null' | 'undefined'>()
      const checkStatements = (stmts: readonly ts.Statement[]): UnauthOutcome | undefined => {
        for (const stmt of stmts) {
          if (ts.isVariableStatement(stmt)) {
            const isConst = (stmt.declarationList.flags & NF.Const) !== 0
            const isLet = (stmt.declarationList.flags & NF.Let) !== 0
            if (!isConst && !isLet) return undefined
            for (const decl of stmt.declarationList.declarations) {
              if (!ts.isIdentifier(decl.name) || !decl.initializer) return undefined
              if (decl.name.text === ctxName) return undefined
              if (isConst && isAwaitedGetUserIdentity(decl.initializer, ctxName)) {
                unauthVars.set(decl.name.text, 'null')
                continue
              }
              const called = matchHelperCall(decl.initializer, true)
              if (called) {
                const outcome = checkFunction(called.helper.file, called.helper.mod, called.helper.fn, called.ctxArgIndex, seen, called.argsArgIndex)
                if (outcome === 'throw') return 'throw'
                if (isConst && (outcome === 'null' || outcome === 'undefined')) {
                  unauthVars.set(decl.name.text, outcome)
                  continue
                }
                return undefined
              }
              if (isConst && (isAuthPrecheckPureExpr(decl.initializer, currentFile, currentMod, ctxName)
                || isDateNowCall(decl.initializer, currentMod, fn))) {
                unauthVars.delete(decl.name.text)
                continue
              }
              if (isLet && isPurePrimitiveConstExpr(decl.initializer)) {
                unauthVars.delete(decl.name.text)
                continue
              }
              return undefined
            }
            continue
          }
          if (ts.isExpressionStatement(stmt)) {
            const called = matchHelperCall(stmt.expression, true)
            if (called && checkFunction(called.helper.file, called.helper.mod, called.helper.fn, called.ctxArgIndex, seen, called.argsArgIndex) === 'throw') {
              return 'throw'
            }
            const expr = unwrapExpression(stmt.expression)
            if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)
              && expr.arguments.every(arg => !ts.isSpreadElement(arg)
                && isZeroEffectPureExprIn(arg, currentFile, currentMod, new Set(), ctxName))) {
              const valHelper = resolveCalleeFnIn(currentFile, currentMod, expr.expression)
              const stringArgIndices = new Set<number>()
              for (let i = 0; i < expr.arguments.length; i++) {
                if (isGuaranteedStringArg(expr.arguments[i]!)) stringArgIndices.add(i)
              }
              if (valHelper && isZeroEffectValidationHelper(valHelper.file, valHelper.mod, valHelper.fn, new Set(), stringArgIndices)) {
                continue
              }
            }
            return undefined
          }
          if (ts.isReturnStatement(stmt) && stmt.expression) {
            const called = matchHelperCall(stmt.expression, false)
            if (called) {
              return checkFunction(called.helper.file, called.helper.mod, called.helper.fn, called.ctxArgIndex, seen, called.argsArgIndex)
            }
            return undefined
          }
          if (ts.isTryStatement(stmt)) {
            if (stmt.finallyBlock || !stmt.catchClause) return undefined
            if (checkStatements(stmt.tryBlock.statements) === 'throw'
              && isZeroEffectAlwaysThrowBlock(stmt.catchClause.block, currentFile, currentMod, new Set(), ctxName)) {
              return 'throw'
            }
            return undefined
          }
          if (ts.isIfStatement(stmt)) {
            if (exprUnconditionallyThrowsAuth(stmt.expression)) return 'throw'
            if (alwaysTruthyWhenUnauth(stmt.expression, unauthVars, ctxName)) {
              if (alwaysThrows(stmt.thenStatement, currentFile, currentMod, ctxName)) return 'throw'
              const retKind = unauthReturnKind(stmt.thenStatement)
              if (retKind) return retKind
            }
            const capEval = evalUnshadowedCapFlagIn(stmt.expression, [fn], currentMod)
            if (capEval === false && !stmt.elseStatement) {
              continue
            }
            return undefined
          }
          return undefined
        }
        return undefined
      }
      return checkStatements(fn.body.statements)
    }

    const ok = checkFunction(target.source, mod, handlerFn, 0, new Set(), 1) === 'throw'
    return ok ? undefined : `${entry.id} does not unconditionally guard on ctx.auth.getUserIdentity() before any branch or effect`
  }

  // Proves that invoking a Convex mutation with an empty array `[]` at `arrayPath`
  // performs zero Convex writes (required to keep Proof (b) array measurement-ID proofs sound).
  function emptyArrayReadOnly(entry: Registration, arrayPath: readonly string[]): string | undefined {
    const start = 'target' in entry ? registrations.get(entry.target) : entry
    if (!start || start.kind !== 'convex') return `${entry.id} is not a root Convex function`
    if (!arrayPath.length) return `${entry.id} empty-array path is empty`
    const targetSymbol = entryExportSymbol(start)
    const mod = readModuleForAnalysis(start.source)
    if (!mod) return `unable to read ${start.source}`
    if (mod.parsed.headerUnresolved.length > 0) return `${start.source}: ${mod.parsed.headerUnresolved[0]!.label}`
    const unwrapped = unwrapBudgetLearnMutationInternal(mod, targetSymbol)
    if (unwrapped?.kind === 'short-circuit-off') return undefined
    if (unwrapped) {
      return `${entry.id} budgetLearnMutation registration delegates past short-circuit-off; not proved empty-array read-only`
    }

    const exp = mod.parsed.exports.get(targetSymbol)
    if (!exp || exp.kind !== 'local' || exp.names.length !== 1) return `${entry.id} export ${targetSymbol} is not a local registration`
    const decls = mod.parsed.localDecls.get(exp.names[0]!) ?? []
    let handlerFn: ts.FunctionLikeDeclarationBase | undefined
    for (const decl of decls) {
      if (!ts.isVariableDeclaration(decl) || !decl.initializer) continue
      const call = unwrapExpression(decl.initializer)
      if (!ts.isCallExpression(call) || !hasVerifiedBuilderCall(mod, call)) continue
      let defObj = unwrapExpression(call.arguments[0]!)
      if (ts.isIdentifier(defObj) && !isNameShadowedAt(defObj, defObj.text, 'top-level-local')) {
        const localDef = isUnaliasedLocalObjectConst(mod, defObj.text, ref => isAllowedOpObjectUse(mod, ref, true))
        if (!localDef) continue
        defObj = unwrapExpression(localDef.init)
      }
      if (!ts.isObjectLiteralExpression(defObj)) continue
      handlerFn = resolveObjectLiteralHandlerProp(defObj)
    }
    if (!handlerFn || !handlerFn.body || !ts.isBlock(handlerFn.body) || handlerFn.asteriskToken) {
      return `${entry.id} has no statically inspectable block handler for empty-array proof`
    }
    if (hasUnsafeParameters(handlerFn)) {
      return `${entry.id} handler parameters contain defaults, rest, or computed bindings`
    }
    const ctxParam = handlerFn.parameters[0]
    const argsParam = handlerFn.parameters[1]
    if (!ctxParam || !ts.isIdentifier(ctxParam.name) || !argsParam) {
      return `${entry.id} handler parameters are not statically inspectable for empty-array proof`
    }
    const ctxName = ctxParam.name.text

    // Resolve how `arrayPath` is referenced inside `handlerFn`.
    let argsIdentName: string | undefined
    let destructuredArrayIdent: string | undefined
    let remainingPath: readonly string[] = arrayPath
    if (ts.isIdentifier(argsParam.name)) {
      argsIdentName = argsParam.name.text
      if (isNameMutatedInSubtree(handlerFn, argsIdentName) || hasPropertyMutationInSubtree(handlerFn, argsIdentName)) {
        return `${entry.id} mutates args parameter ${argsIdentName}`
      }
    } else if (ts.isObjectBindingPattern(argsParam.name)) {
      let curPattern: ts.ObjectBindingPattern = argsParam.name
      let idx = 0
      while (idx < arrayPath.length) {
        const seg = arrayPath[idx]!
        const elem = curPattern.elements.find((e) => {
          if (e.dotDotDotToken || e.initializer) return false
          const propKey = e.propertyName ? staticPropName(e.propertyName) : (ts.isIdentifier(e.name) ? e.name.text : undefined)
          return propKey === seg
        })
        if (!elem) break
        if (ts.isIdentifier(elem.name)) {
          destructuredArrayIdent = elem.name.text
          remainingPath = arrayPath.slice(idx + 1)
          break
        }
        if (ts.isObjectBindingPattern(elem.name)) {
          curPattern = elem.name
          idx++
          continue
        }
        break
      }
      if (!destructuredArrayIdent) {
        return `${entry.id} handler does not cleanly bind ${arrayPath.join('.')}`
      }
      if (isNameMutatedInSubtree(handlerFn, destructuredArrayIdent) || hasPropertyMutationInSubtree(handlerFn, destructuredArrayIdent)) {
        return `${entry.id} mutates destructured array binding ${destructuredArrayIdent}`
      }
    } else {
      return `${entry.id} handler args parameter is not an identifier or object destructuring`
    }

    const rootRefName = destructuredArrayIdent ?? argsIdentName!
    // Reject mutating method calls (push/splice/etc.) on the bound array or args parameter.
    let mutatesArray = false
    const checkArrayMut = (n: ts.Node) => {
      if (mutatesArray || isTypeSyntaxNode(n)) return
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
        && mutatingPropertyMethods.has(n.expression.name.text)) {
        let cur: ts.Expression = unwrapExpression(n.expression.expression)
        while (ts.isPropertyAccessExpression(cur)) cur = unwrapExpression(cur.expression)
        if (ts.isIdentifier(cur) && cur.text === rootRefName) {
          mutatesArray = true
          return
        }
      }
      forEachChild(n, checkArrayMut)
    }
    checkArrayMut(handlerFn.body)
    if (mutatesArray) return `${entry.id} mutates empty-array parameter ${rootRefName}`

    const matchesEmptyArrayExpr = (expr: ts.Expression): boolean => {
      let cur = unwrapExpression(expr)
      for (let i = remainingPath.length - 1; i >= 0; i--) {
        if (!ts.isPropertyAccessExpression(cur) || cur.questionDotToken || cur.name.text !== remainingPath[i]!) return false
        cur = unwrapExpression(cur.expression)
      }
      return ts.isIdentifier(cur) && cur.text === rootRefName
    }

    const matchesEmptyIterableExpr = (expr: ts.Expression): boolean => {
      const inner = unwrapExpression(expr)
      if (matchesEmptyArrayExpr(inner)) return true
      if (ts.isNewExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === 'Set'
        && !isNameShadowedAt(inner.expression, 'Set', 'global')
        && !hasLocalBindingDeclaration(handlerFn!, 'Set')
        && inner.arguments?.length === 1 && !ts.isSpreadElement(inner.arguments[0]!)) {
        return matchesEmptyArrayExpr(inner.arguments[0]!)
      }
      return false
    }

    const isEmptyArrayLengthExpr = (expr: ts.Expression): boolean => {
      const inner = unwrapExpression(expr)
      return ts.isPropertyAccessExpression(inner) && !inner.questionDotToken
        && inner.name.text === 'length' && matchesEmptyArrayExpr(inner.expression)
    }

    const isGuaranteedTrueWhenEmpty = (expr: ts.Expression): boolean => {
      const inner = unwrapExpression(expr)
      if (ts.isPrefixUnaryExpression(inner) && inner.operator === SK.ExclamationToken) {
        return isEmptyArrayLengthExpr(inner.operand)
      }
      if (ts.isBinaryExpression(inner)) {
        const op = inner.operatorToken.kind
        const lNum = ts.isNumericLiteral(unwrapExpression(inner.left)) ? Number((unwrapExpression(inner.left) as ts.NumericLiteral).text) : undefined
        const rNum = ts.isNumericLiteral(unwrapExpression(inner.right)) ? Number((unwrapExpression(inner.right) as ts.NumericLiteral).text) : undefined
        if (isEmptyArrayLengthExpr(inner.left) && rNum !== undefined) {
          return ((op === SK.EqualsEqualsEqualsToken || op === SK.EqualsEqualsToken) && rNum === 0)
            || (op === SK.LessThanEqualsToken && rNum >= 0)
            || (op === SK.LessThanToken && rNum > 0)
        }
        if (isEmptyArrayLengthExpr(inner.right) && lNum !== undefined) {
          return ((op === SK.EqualsEqualsEqualsToken || op === SK.EqualsEqualsToken) && lNum === 0)
            || (op === SK.GreaterThanEqualsToken && lNum >= 0)
            || (op === SK.GreaterThanToken && lNum > 0)
        }
      }
      return false
    }

    const nonEscapingArrayIdents = new Set<string>([rootRefName])
    const isPureZeroWriteExpr = (expr: ts.Expression): boolean => {
      const inner = unwrapExpression(expr)
      if (ts.isCallExpression(inner) && inner.arguments.length === 0 && ts.isIdentifier(inner.expression)) {
        const imp = mod.parsed.imports.get(inner.expression.text)
        if (imp && imp.imported !== '*' && !isNameShadowedAt(inner.expression, inner.expression.text, 'import')) {
          const nextFile = mod.resolve(imp.specifier)
          if (nextFile && capabilityPredicateResult(nextFile, imp.imported) !== undefined) return true
        }
      }
      return isZeroEffectPureExprIn(inner, start.source, mod, new Set(), ctxName, undefined, nonEscapingArrayIdents)
    }

    const isZeroWriteExitStmt = (stmt: ts.Statement): boolean => {
      if (ts.isThrowStatement(stmt)) return !stmt.expression || isPureZeroWriteExpr(stmt.expression)
      if (ts.isReturnStatement(stmt)) return !stmt.expression || isPureZeroWriteExpr(stmt.expression)
      if (ts.isBlock(stmt) && stmt.statements.length === 1) return isZeroWriteExitStmt(stmt.statements[0]!)
      return false
    }

    const checkStatements = (stmts: readonly ts.Statement[]): string | undefined => {
      for (const stmt of stmts) {
        if (ts.isReturnStatement(stmt)) {
          return !stmt.expression || isPureZeroWriteExpr(stmt.expression)
            ? undefined
            : `${entry.id} return expression on empty array is not proved zero-write`
        }
        if (ts.isThrowStatement(stmt)) {
          return !stmt.expression || isPureZeroWriteExpr(stmt.expression)
            ? undefined
            : `${entry.id} throw expression on empty array is not proved zero-write`
        }
        if (ts.isVariableStatement(stmt)) {
          const isConstOrLet = (stmt.declarationList.flags & (NF.Const | NF.Let)) !== 0
          if (!isConstOrLet) return `${entry.id} uses var before empty-array exit`
          for (const decl of stmt.declarationList.declarations) {
            if (!ts.isIdentifier(decl.name) || decl.name.text === ctxName || decl.name.text === rootRefName) {
              return `${entry.id} rebinds ${ctxName}/${rootRefName} before empty-array exit`
            }
            if (decl.initializer && !isPureZeroWriteExpr(decl.initializer)) {
              return `${entry.id} variable initializer for ${decl.name.text} is not proved zero-write on empty array`
            }
          }
          continue
        }
        if (ts.isIfStatement(stmt)) {
          if (isGuaranteedTrueWhenEmpty(stmt.expression) && isZeroWriteExitStmt(stmt.thenStatement)) {
            return undefined
          }
          if (isPureZeroWriteExpr(stmt.expression) && isZeroWriteExitStmt(stmt.thenStatement)) {
            if (stmt.elseStatement) {
              const elseErr = checkStatements(ts.isBlock(stmt.elseStatement) ? stmt.elseStatement.statements : [stmt.elseStatement])
              if (elseErr) return elseErr
            }
            continue
          }
          return `${entry.id} branch before empty-array exit is not proved zero-write`
        }
        if (ts.isForOfStatement(stmt)) {
          if (matchesEmptyIterableExpr(stmt.expression)) continue
          return `${entry.id} for-of loop does not iterate over empty ${arrayPath.join('.')}`
        }
        if (ts.isForStatement(stmt)) {
          // Allow `for (let i = 0; i < items.length; i++)` which runs 0 iterations when `items` is empty.
          if (stmt.initializer && ts.isVariableDeclarationList(stmt.initializer)
            && stmt.initializer.declarations.length === 1) {
            const initDecl = stmt.initializer.declarations[0]!
            if (ts.isIdentifier(initDecl.name) && initDecl.initializer) {
              const initVal = unwrapExpression(initDecl.initializer)
              if (ts.isNumericLiteral(initVal) && Number(initVal.text) === 0 && stmt.condition) {
                const cond = unwrapExpression(stmt.condition)
                if (ts.isBinaryExpression(cond) && cond.operatorToken.kind === SK.LessThanToken
                  && ts.isIdentifier(unwrapExpression(cond.left))
                  && (unwrapExpression(cond.left) as ts.Identifier).text === initDecl.name.text
                  && isEmptyArrayLengthExpr(cond.right)) {
                  continue
                }
              }
            }
          }
          return `${entry.id} for loop is not bounded by empty ${arrayPath.join('.')}.length`
        }
        return `${entry.id} executes statement kind ${SK[stmt.kind]} on empty ${arrayPath.join('.')}`
      }
      return undefined
    }

    return checkStatements(handlerFn.body.statements)
  }

  return { affected, mayWrite, charges, inertCharges, measurementOnly, readOnly, scheduledRequiresAuth, emptyArrayReadOnly, provedCalls: (entry: Registration) => [...provedClosure(entry).calls] }
}
