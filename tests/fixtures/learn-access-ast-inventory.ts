import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { LEARN_M2_DAILY_LOOP_COLLECTIONS } from '../../shared/learn-m2-capabilities'

export const PUBLIC_CONVEX_BUILDERS = new Set([
  'query',
  'mutation',
  'action',
  'pilotQuery',
  'pilotMutation',
] as const)

export type PublicConvexBuilderKind = 'query' | 'mutation' | 'action' | 'pilotQuery' | 'pilotMutation'

export const LEARN_M2_COLLECTION_SET: ReadonlySet<string> = new Set<string>(LEARN_M2_DAILY_LOOP_COLLECTIONS)

export const LEARN_ACCESS_GUARD_SYMBOLS: ReadonlySet<string> = new Set([
  'requireLearnV2QueryAccess',
  'requireLearnV2MutationAccess',
  'requireLearnV2ActionAccess',
  'requireLearnV2RootAccess',
  'requireLearnV2Access',
  'getLearnV2PublicStatus',
  'hasLearnV2Access',
  'requireAuth',
  'readScopedLearnV2Access',
  'readSingleReadScopedAdaptiveAccess',
  'requireOwnedReportGrant',
  'requireOwnedReport',
  'getUserIdentity',
])

const DB_ACCESS_METHODS = new Set(['get', 'query', 'insert', 'patch', 'replace', 'delete'])

export interface DiscoveredEntrypoint {
  file: string
  name: string
  kind: PublicConvexBuilderKind
  line: number
  argNames: string[]
  callNode: ts.CallExpression
  handlerNode: ts.FunctionLikeDeclaration | null
  sourceFile: ts.SourceFile
}

export interface LearnM2ModuleAuditSpec {
  /** Allowed capability gate symbols checked before DB access (empty when exempt). */
  capabilityGateSymbols: readonly string[]
  /**
   * Explicitly documented owner-only read-only rollback-safe export exemptions
   * (see `docs/qa/learn-v2-access-gates.md` and `stored-work-off-parity-inventory.test.ts`).
   * Exempt endpoints MUST still call `requireAuth` before any DB access and MUST be queries.
   */
  readOnlyRollbackExportExemptions?: ReadonlySet<string>
}

export interface LearnM2AuditViolation {
  file: string
  entrypoint: string
  line: number
  code:
    | 'missing_handler'
    | 'caller_supplied_user_id'
    | 'missing_capability_gate'
    | 'capability_gate_after_db_or_access'
    | 'missing_access_guard'
    | 'wrong_access_guard_kind'
    | 'access_guard_after_db'
    | 'access_guard_not_bound_to_owner'
    | 'm2_insert_missing_owner_marker'
    | 'm2_insert_in_non_mutation'
    | 'invalid_exemption_kind'
  message: string
}

export interface LearnM2ModuleAuditResult {
  file: string
  entrypoints: string[]
  m2InsertSites: Array<{ entrypoint: string, table: string, line: number }>
  violations: LearnM2AuditViolation[]
}

function getLine(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1
}

function isExported(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false
}

function extractHandlerAndArgs(callExpr: ts.CallExpression): {
  argNames: string[]
  handlerNode: ts.FunctionLikeDeclaration | null
} {
  const arg0 = callExpr.arguments[0]
  if (!arg0 || !ts.isObjectLiteralExpression(arg0)) {
    return { argNames: [], handlerNode: null }
  }
  const argNames: string[] = []
  let handlerNode: ts.FunctionLikeDeclaration | null = null
  for (const prop of arg0.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
      if (prop.name.text === 'args' && ts.isObjectLiteralExpression(prop.initializer)) {
        for (const argProp of prop.initializer.properties) {
          if (ts.isPropertyAssignment(argProp) || ts.isShorthandPropertyAssignment(argProp)) {
            if (ts.isIdentifier(argProp.name)) {
              argNames.push(argProp.name.text)
            }
            else if (ts.isStringLiteral(argProp.name)) {
              argNames.push(argProp.name.text)
            }
          }
        }
      }
      else if (prop.name.text === 'handler' && (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer))) {
        handlerNode = prop.initializer
      }
    }
    else if (ts.isMethodDeclaration(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'handler') {
      handlerNode = prop
    }
  }
  return { argNames, handlerNode }
}

/**
 * Parses a Convex TypeScript module via the TypeScript compiler AST and
 * discovers every exported public `query`, `mutation`, `action`, `pilotQuery`,
 * or `pilotMutation` registration.
 */
export function discoverLearnConvexEntrypoints(
  sourceText: string,
  fileName: string,
): DiscoveredEntrypoint[] {
  const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true)
  const results: DiscoveredEntrypoint[] = []

  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt) || !isExported(stmt)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer || !ts.isCallExpression(decl.initializer)) continue
      const callee = decl.initializer.expression
      if (!ts.isIdentifier(callee)) continue
      if (!PUBLIC_CONVEX_BUILDERS.has(callee.text as PublicConvexBuilderKind)) continue
      const { argNames, handlerNode } = extractHandlerAndArgs(decl.initializer)
      results.push({
        file: fileName,
        name: decl.name.text,
        kind: callee.text as PublicConvexBuilderKind,
        line: getLine(sourceFile, decl.name.getStart(sourceFile)),
        argNames,
        callNode: decl.initializer,
        handlerNode,
        sourceFile,
      })
    }
  }
  return results
}

function walkNode(node: ts.Node, visitor: (n: ts.Node) => void): void {
  visitor(node)
  ts.forEachChild(node, (child) => {
    walkNode(child, visitor)
  })
}

function isCtxDbAccess(node: ts.Node): { method: string, callExpr: ts.CallExpression } | null {
  if (!ts.isCallExpression(node)) return null
  const expr = node.expression
  if (!ts.isPropertyAccessExpression(expr)) return null
  if (!DB_ACCESS_METHODS.has(expr.name.text)) return null
  const target = expr.expression
  if (
    ts.isPropertyAccessExpression(target)
    && ts.isIdentifier(target.expression)
    && target.expression.text === 'ctx'
    && target.name.text === 'db'
  ) {
    return { method: expr.name.text, callExpr: node }
  }
  return null
}

function getCalleeIdentifier(callExpr: ts.CallExpression): string | null {
  if (ts.isIdentifier(callExpr.expression)) return callExpr.expression.text
  if (ts.isPropertyAccessExpression(callExpr.expression)) return callExpr.expression.name.text
  return null
}

function findEnclosingBlockStatements(node: ts.Node, stopAt: ts.Node): ts.NodeArray<ts.Statement>[] {
  const blocks: ts.NodeArray<ts.Statement>[] = []
  let current: ts.Node | undefined = node.parent
  while (current && current !== stopAt.parent) {
    if (ts.isBlock(current)) {
      blocks.push(current.statements)
    }
    if (current === stopAt) break
    current = current.parent
  }
  return blocks
}

const OWNER_MARKER_HELPER_NAMES = new Set([
  'markOwnerHasM2DailyLoopRecords',
  'markOwnerHasM2DailyLoopRecordsOrFailInTx',
])

function hasOwnerMarkerBeforePosition(
  handlerBody: ts.Node,
  insertNode: ts.CallExpression,
  sourceFile: ts.SourceFile,
): boolean {
  const insertPos = insertNode.getStart(sourceFile)
  const blocks = findEnclosingBlockStatements(insertNode, handlerBody)

  for (const stmts of blocks) {
    for (const stmt of stmts) {
      if (stmt.getStart(sourceFile) >= insertPos) break
      let stamped = false
      let directPatchFound = false
      let ownerLookupFound = false
      walkNode(stmt, (n) => {
        if (ts.isCallExpression(n)) {
          const callee = getCalleeIdentifier(n)
          if (callee && OWNER_MARKER_HELPER_NAMES.has(callee)) {
            stamped = true
          }
          const dbCall = isCtxDbAccess(n)
          if (dbCall?.method === 'patch') {
            const patchArg = dbCall.callExpr.arguments[1]
            if (patchArg && ts.isObjectLiteralExpression(patchArg)) {
              for (const p of patchArg.properties) {
                if (
                  ts.isPropertyAssignment(p)
                  && ts.isIdentifier(p.name)
                  && p.name.text === 'hasM2DailyLoopRecords'
                  && p.initializer.kind === ts.SyntaxKind.TrueKeyword
                ) {
                  directPatchFound = true
                }
              }
            }
          }
          if (
            dbCall?.method === 'query'
            && dbCall.callExpr.arguments[0]
            && ts.isStringLiteral(dbCall.callExpr.arguments[0])
            && dbCall.callExpr.arguments[0].text === 'users'
          ) {
            ownerLookupFound = true
          }
        }
      })
      if (stamped || (directPatchFound && ownerLookupFound)) {
        return true
      }
    }
  }
  return false
}

function isAccessCallBoundToVariable(callExpr: ts.CallExpression): boolean {
  let current: ts.Node | undefined = callExpr.parent
  while (current) {
    if (ts.isAwaitExpression(current) || ts.isParenthesizedExpression(current)) {
      current = current.parent
      continue
    }
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) {
      return true
    }
    if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return true
    }
    return false
  }
  return false
}

/**
 * Statically audits every exported `query`/`mutation`/`action` in a Learn M2
 * Convex module for:
 *  1. Zero caller-supplied `userId` arguments.
 *  2. Module capability gate strictly before DB access & access guard (except
 *     explicitly allowlisted read-only rollback-safe owner exports).
 *  3. Exact access guard (`requireLearnV2QueryAccess` / `requireLearnV2MutationAccess`
 *     or `requireAuth` for documented read-only owner exports) strictly before
 *     any `ctx.db` access and bound to an owner variable.
 *  4. Atomic `users.hasM2DailyLoopRecords` owner marker stamping before every
 *     insert into a `LEARN_M2_DAILY_LOOP_COLLECTIONS` table.
 */
export function auditLearnM2ModuleAst(
  sourceText: string,
  fileName: string,
  spec: LearnM2ModuleAuditSpec,
): LearnM2ModuleAuditResult {
  const entrypoints = discoverLearnConvexEntrypoints(sourceText, fileName)
  const violations: LearnM2AuditViolation[] = []
  const m2InsertSites: Array<{ entrypoint: string, table: string, line: number }> = []
  const gateSet = new Set(spec.capabilityGateSymbols)
  const exemptions = spec.readOnlyRollbackExportExemptions ?? new Set<string>()

  for (const ep of entrypoints) {
    const isExemptExport = exemptions.has(ep.name)
    if (isExemptExport && ep.kind !== 'query') {
      violations.push({
        file: fileName,
        entrypoint: ep.name,
        line: ep.line,
        code: 'invalid_exemption_kind',
        message: `Read-only rollback export exemption "${ep.name}" must be a query, found ${ep.kind}`,
      })
    }

    if (ep.argNames.includes('userId')) {
      violations.push({
        file: fileName,
        entrypoint: ep.name,
        line: ep.line,
        code: 'caller_supplied_user_id',
        message: `${ep.name} accepts caller-supplied "userId" arg; owner identity must be derived server-side`,
      })
    }

    if (!ep.handlerNode || !ep.handlerNode.body) {
      violations.push({
        file: fileName,
        entrypoint: ep.name,
        line: ep.line,
        code: 'missing_handler',
        message: `${ep.name} has no inspectable inline handler body`,
      })
      continue
    }

    const body = ep.handlerNode.body
    const sf = ep.sourceFile

    let firstGatePos: number | null = null
    let firstDbPos: number | null = null
    const accessCalls: Array<{ name: string, pos: number, node: ts.CallExpression }> = []
    const m2Inserts: Array<{ table: string, node: ts.CallExpression, line: number }> = []

    // Check top-level early-return capability gate in handler block.
    if (ts.isBlock(body)) {
      for (const stmt of body.statements) {
        if (ts.isIfStatement(stmt)) {
          let referencesGate = false
          let hasReturn = false
          walkNode(stmt.expression, (n) => {
            if (ts.isIdentifier(n) && gateSet.has(n.text)) {
              referencesGate = true
            }
          })
          walkNode(stmt.thenStatement, (n) => {
            if (ts.isReturnStatement(n)) hasReturn = true
          })
          if (referencesGate && hasReturn && firstGatePos === null) {
            firstGatePos = stmt.getStart(sf)
          }
        }
      }
    }

    walkNode(body, (n) => {
      const dbCall = isCtxDbAccess(n)
      if (dbCall) {
        const pos = n.getStart(sf)
        if (firstDbPos === null || pos < firstDbPos) {
          firstDbPos = pos
        }
        if (
          dbCall.method === 'insert'
          && dbCall.callExpr.arguments[0]
          && ts.isStringLiteral(dbCall.callExpr.arguments[0])
          && LEARN_M2_COLLECTION_SET.has(dbCall.callExpr.arguments[0].text)
        ) {
          const table = dbCall.callExpr.arguments[0].text
          m2Inserts.push({
            table,
            node: dbCall.callExpr,
            line: getLine(sf, pos),
          })
        }
      }
      if (ts.isCallExpression(n)) {
        const callee = getCalleeIdentifier(n)
        if (
          callee === 'requireLearnV2QueryAccess'
          || callee === 'requireLearnV2MutationAccess'
          || callee === 'requireLearnV2ActionAccess'
          || callee === 'requireAuth'
        ) {
          accessCalls.push({ name: callee, pos: n.getStart(sf), node: n })
        }
      }
    })

    // 1. Capability gate enforcement (non-exempt M2 entrypoints).
    if (!isExemptExport) {
      if (firstGatePos === null) {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ep.line,
          code: 'missing_capability_gate',
          message: `${ep.name} is missing an early-return capability gate (${spec.capabilityGateSymbols.join(' / ')})`,
        })
      }
      else {
        const firstAccessPos = accessCalls[0]?.pos ?? null
        if ((firstDbPos !== null && firstGatePos > firstDbPos) || (firstAccessPos !== null && firstGatePos > firstAccessPos)) {
          violations.push({
            file: fileName,
            entrypoint: ep.name,
            line: ep.line,
            code: 'capability_gate_after_db_or_access',
            message: `${ep.name} capability gate must execute strictly before access check and DB access`,
          })
        }
      }
    }

    // 2. Access guard enforcement + kind matching + owner binding.
    const expectedGuard = isExemptExport
      ? 'requireAuth'
      : ep.kind === 'query' || ep.kind === 'pilotQuery'
        ? 'requireLearnV2QueryAccess'
        : ep.kind === 'mutation' || ep.kind === 'pilotMutation'
          ? 'requireLearnV2MutationAccess'
          : 'requireLearnV2ActionAccess'

    const matchingGuard = accessCalls.find(call => call.name === expectedGuard)
    if (!matchingGuard) {
      if (accessCalls.length > 0) {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ep.line,
          code: 'wrong_access_guard_kind',
          message: `${ep.name} (${ep.kind}) must call ${expectedGuard}, found ${accessCalls.map(c => c.name).join(', ')}`,
        })
      }
      else {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ep.line,
          code: 'missing_access_guard',
          message: `${ep.name} (${ep.kind}) is missing required access guard ${expectedGuard}`,
        })
      }
    }
    else {
      if (firstDbPos !== null && matchingGuard.pos > firstDbPos) {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ep.line,
          code: 'access_guard_after_db',
          message: `${ep.name} calls ${expectedGuard} after a ctx.db access`,
        })
      }
      if (!isAccessCallBoundToVariable(matchingGuard.node)) {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ep.line,
          code: 'access_guard_not_bound_to_owner',
          message: `${ep.name} must bind the owner identifier returned by ${expectedGuard} to a local variable`,
        })
      }
    }

    // 3. M2 collection inserts must stamp users.hasM2DailyLoopRecords before insert.
    for (const ins of m2Inserts) {
      m2InsertSites.push({ entrypoint: ep.name, table: ins.table, line: ins.line })
      if (ep.kind !== 'mutation' && ep.kind !== 'pilotMutation') {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ins.line,
          code: 'm2_insert_in_non_mutation',
          message: `${ep.name} inserts into M2 collection "${ins.table}" outside a mutation`,
        })
      }
      if (!hasOwnerMarkerBeforePosition(body, ins.node, sf)) {
        violations.push({
          file: fileName,
          entrypoint: ep.name,
          line: ins.line,
          code: 'm2_insert_missing_owner_marker',
          message: `${ep.name} inserts into "${ins.table}" without stamping users.hasM2DailyLoopRecords via markOwnerHasM2DailyLoopRecords beforehand`,
        })
      }
    }
  }

  return {
    file: fileName,
    entrypoints: entrypoints.map(e => e.name),
    m2InsertSites,
    violations,
  }
}

/**
 * Statically verifies that `markOwnerHasM2DailyLoopRecords` enforces owner-row
 * existence via `users` index `by_tokenIdentifier`, throws `LearnAccessError`
 * when absent, and patches `{ hasM2DailyLoopRecords: true }`.
 */
export function auditOwnerMarkerHelperAst(
  sourceText: string,
  fileName: string,
): { found: boolean, queriesUsersByTokenIdentifier: boolean, throwsLearnAccessError: boolean, patchesHasM2DailyLoopRecords: boolean } {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true)
  let found = false
  let queriesUsersByTokenIdentifier = false
  let throwsLearnAccessError = false
  let patchesHasM2DailyLoopRecords = false

  for (const stmt of sf.statements) {
    if (!ts.isFunctionDeclaration(stmt) || !stmt.name?.text || !OWNER_MARKER_HELPER_NAMES.has(stmt.name.text) || !stmt.body) {
      continue
    }
    found = true
    let queriedUsers = false
    let usedByTokenIdentifier = false
    walkNode(stmt.body, (n) => {
      if (ts.isCallExpression(n)) {
        const dbCall = isCtxDbAccess(n)
        if (
          dbCall?.method === 'query'
          && dbCall.callExpr.arguments[0]
          && ts.isStringLiteral(dbCall.callExpr.arguments[0])
          && dbCall.callExpr.arguments[0].text === 'users'
        ) {
          queriedUsers = true
        }
        if (
          ts.isPropertyAccessExpression(n.expression)
          && n.expression.name.text === 'withIndex'
          && n.arguments[0]
          && ts.isStringLiteral(n.arguments[0])
          && n.arguments[0].text === 'by_tokenIdentifier'
        ) {
          usedByTokenIdentifier = true
        }
        if (dbCall?.method === 'patch') {
          const patchArg = dbCall.callExpr.arguments[1]
          if (patchArg && ts.isObjectLiteralExpression(patchArg)) {
            for (const p of patchArg.properties) {
              if (
                ts.isPropertyAssignment(p)
                && ts.isIdentifier(p.name)
                && p.name.text === 'hasM2DailyLoopRecords'
                && p.initializer.kind === ts.SyntaxKind.TrueKeyword
              ) {
                patchesHasM2DailyLoopRecords = true
              }
            }
          }
        }
      }
      if (ts.isThrowStatement(n) && ts.isNewExpression(n.expression) && ts.isIdentifier(n.expression.expression)) {
        if (n.expression.expression.text === 'LearnAccessError') {
          throwsLearnAccessError = true
        }
      }
    })
    queriesUsersByTokenIdentifier = queriedUsers && usedByTokenIdentifier
  }

  return {
    found,
    queriesUsersByTokenIdentifier,
    throwsLearnAccessError,
    patchesHasM2DailyLoopRecords,
  }
}

function listConvexSourceFiles(convexDir: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '_generated') continue
        walk(fullPath)
      }
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
        out.push(fullPath)
      }
    }
  }
  walk(convexDir)
  return out.sort()
}

/**
 * Scans EVERY non-test TypeScript file under `convex/` to guarantee that no
 * file anywhere inserts into any `LEARN_M2_DAILY_LOOP_COLLECTIONS` table
 * without calling `markOwnerHasM2DailyLoopRecords` (or direct owner-checked
 * `hasM2DailyLoopRecords: true` patch) beforehand.
 */
export function auditAllConvexM2CollectionInsertsAst(convexDir: string): {
  insertSites: Array<{ file: string, table: string, line: number, stamped: boolean }>
  unstampedSites: Array<{ file: string, table: string, line: number }>
} {
  const insertSites: Array<{ file: string, table: string, line: number, stamped: boolean }> = []
  for (const absPath of listConvexSourceFiles(convexDir)) {
    const relPath = relative(convexDir, absPath).split(sep).join('/')
    const sourceText = readFileSync(absPath, 'utf8')
    const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true)
    walkNode(sf, (n) => {
      const dbCall = isCtxDbAccess(n)
      if (
        dbCall?.method === 'insert'
        && dbCall.callExpr.arguments[0]
        && ts.isStringLiteral(dbCall.callExpr.arguments[0])
        && LEARN_M2_COLLECTION_SET.has(dbCall.callExpr.arguments[0].text)
      ) {
        const table = dbCall.callExpr.arguments[0].text
        // Find enclosing function boundary for owner-marker ordering check.
        let fnBoundary: ts.Node = sf
        let cur: ts.Node | undefined = n.parent
        while (cur) {
          if (
            (ts.isArrowFunction(cur)
              || ts.isFunctionExpression(cur)
              || ts.isFunctionDeclaration(cur)
              || ts.isMethodDeclaration(cur))
            && cur.body
          ) {
            fnBoundary = cur.body
            break
          }
          cur = cur.parent
        }
        const stamped = hasOwnerMarkerBeforePosition(fnBoundary, dbCall.callExpr, sf)
        insertSites.push({
          file: relPath,
          table,
          line: getLine(sf, n.getStart(sf)),
          stamped,
        })
      }
    })
  }
  return {
    insertSites,
    unstampedSites: insertSites
      .filter(site => !site.stamped)
      .map(({ file, table, line }) => ({ file, table, line })),
  }
}

interface ParsedConvexFile {
  relPath: string
  absPath: string
  sf: ts.SourceFile
  localDefs: Map<string, Set<string>>
  imports: Map<string, { targetAbsPath: string, importedName: string }>
}

function collectIdentifiers(node: ts.Node, out = new Set<string>()): Set<string> {
  if (ts.isIdentifier(node)) out.add(node.text)
  ts.forEachChild(node, (child) => {
    collectIdentifiers(child, out)
  })
  return out
}

function parseConvexFileForGraph(absPath: string, convexDir: string): ParsedConvexFile {
  const relPath = relative(convexDir, absPath).split(sep).join('/')
  const sourceText = readFileSync(absPath, 'utf8')
  const sf = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true)
  const localDefs = new Map<string, Set<string>>()
  const imports = new Map<string, { targetAbsPath: string, importedName: string }>()

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause && !stmt.importClause.isTypeOnly && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const resolvedBase = resolve(dirname(absPath), spec)
        const targetAbsPath = resolvedBase.endsWith('.ts') ? resolvedBase : `${resolvedBase}.ts`
        const bindings = stmt.importClause.namedBindings
        if (bindings && ts.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (el.isTypeOnly) continue
            const localName = el.name.text
            const importedName = el.propertyName ? el.propertyName.text : localName
            imports.set(localName, { targetAbsPath, importedName })
          }
        }
      }
    }
    else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      localDefs.set(stmt.name.text, collectIdentifiers(stmt))
    }
    else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          localDefs.set(decl.name.text, collectIdentifiers(decl.initializer))
        }
      }
    }
  }

  return { relPath, absPath, sf, localDefs, imports }
}

/**
 * Audits EVERY registered public `query`/`mutation`/`action`/`pilotQuery`/`pilotMutation`
 * across all `convex/learnV2*.ts` and `convex/learnM2*.ts` modules via TypeScript AST
 * call-graph resolution (following local helpers and same-repo `convex/**` imports) to
 * prove:
 *  1. Zero public entrypoints accept a caller-supplied `userId` argument.
 *  2. Every public entrypoint resolves to a recognized server-side access guard.
 */
export function auditAllLearnRegisteredEntrypointsAst(convexDir: string): {
  totalEntrypoints: number
  callerSuppliedUserIdViolations: Array<{ file: string, entrypoint: string, line: number }>
  unguardedEntrypoints: Array<{ file: string, entrypoint: string, kind: PublicConvexBuilderKind, line: number }>
} {
  const fileCache = new Map<string, ParsedConvexFile | null>()
  const loadFile = (absPath: string): ParsedConvexFile | null => {
    if (fileCache.has(absPath)) return fileCache.get(absPath) ?? null
    try {
      const parsed = parseConvexFileForGraph(absPath, convexDir)
      fileCache.set(absPath, parsed)
      return parsed
    }
    catch {
      fileCache.set(absPath, null)
      return null
    }
  }

  const resolvesAccessGuard = (
    file: ParsedConvexFile,
    identifiers: ReadonlySet<string>,
    visited: Set<string>,
    depth: number,
  ): string | null => {
    for (const id of identifiers) {
      if (LEARN_ACCESS_GUARD_SYMBOLS.has(id)) return id
    }
    if (depth <= 0) return null
    for (const id of identifiers) {
      const localKey = `${file.absPath}::${id}`
      if (visited.has(localKey)) continue
      visited.add(localKey)

      const localIds = file.localDefs.get(id)
      if (localIds) {
        const hit = resolvesAccessGuard(file, localIds, visited, depth - 1)
        if (hit) return `${id}->${hit}`
      }

      const imp = file.imports.get(id)
      if (imp) {
        const target = loadFile(imp.targetAbsPath)
        if (target) {
          const importedIds = target.localDefs.get(imp.importedName)
          if (importedIds) {
            const hit = resolvesAccessGuard(target, importedIds, visited, depth - 1)
            if (hit) return `${id}->${hit}`
          }
        }
      }
    }
    return null
  }

  const targetFiles = readdirSync(convexDir)
    .filter(name => /^learn(?:M2|V2).*\.ts$/u.test(name) && !name.endsWith('.test.ts') && !name.endsWith('.d.ts'))
    .sort()

  let totalEntrypoints = 0
  const callerSuppliedUserIdViolations: Array<{ file: string, entrypoint: string, line: number }> = []
  const unguardedEntrypoints: Array<{ file: string, entrypoint: string, kind: PublicConvexBuilderKind, line: number }> = []

  for (const name of targetFiles) {
    const absPath = join(convexDir, name)
    const parsed = loadFile(absPath)
    if (!parsed) continue
    const sourceText = parsed.sf.getFullText()
    const entrypoints = discoverLearnConvexEntrypoints(sourceText, name)
    for (const ep of entrypoints) {
      totalEntrypoints += 1
      if (ep.argNames.includes('userId')) {
        callerSuppliedUserIdViolations.push({ file: name, entrypoint: ep.name, line: ep.line })
      }
      const ids = new Set<string>()
      for (const arg of ep.callNode.arguments) {
        collectIdentifiers(arg, ids)
      }
      const hit = resolvesAccessGuard(parsed, ids, new Set<string>(), 4)
      if (!hit) {
        unguardedEntrypoints.push({ file: name, entrypoint: ep.name, kind: ep.kind, line: ep.line })
      }
    }
  }

  return {
    totalEntrypoints,
    callerSuppliedUserIdViolations,
    unguardedEntrypoints,
  }
}
