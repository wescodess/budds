import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

export type BoundedScanBoundaryKind = 'below_cap' | 'at_cap' | 'overflow'

export interface BoundedScanBoundaryPoint {
  readonly boundary: BoundedScanBoundaryKind
  readonly count: number
  readonly cap: number
}

export interface BoundedScanBoundaryMatrixOptions<TResult> {
  /** Exact cap `N` enforced by a bounded `.take(N + 1)` scan. */
  readonly cap: number
  /** Executes one isolated scenario with `point.count` rows (`N - 1`, `N`, `N + 1`). */
  readonly runCase: (point: BoundedScanBoundaryPoint) => Promise<TResult>
  /** Assertions required at BOTH `N - 1` (`below_cap`) and `N` (`at_cap`). */
  readonly assertWithinCap: (result: TResult, point: BoundedScanBoundaryPoint) => void | Promise<void>
  /** Assertions required at `N + 1` (`overflow`) — safe truncation/pagination or fail-closed denial. */
  readonly assertOverflow: (result: TResult, point: BoundedScanBoundaryPoint) => void | Promise<void>
}

export interface BoundedScanBoundaryMatrixReport<TResult> {
  readonly cap: number
  readonly belowCap: TResult
  readonly atCap: TResult
  readonly overflow: TResult
}

/**
 * Reusable `N - 1 / N / N + 1` bounded-scan boundary matrix runner (`G-08`).
 * Executes three isolated cases at exact counts `cap - 1`, `cap`, and `cap + 1`
 * to prove that `N - 1` and `N` succeed cleanly without false truncation/denial,
 * while `N + 1` either truncates/paginates safely or fails closed with the
 * documented behavior (never silently dropping a valid live row).
 */
export async function runBoundedScanBoundaryMatrix<TResult>(
  options: BoundedScanBoundaryMatrixOptions<TResult>,
): Promise<BoundedScanBoundaryMatrixReport<TResult>> {
  const { cap } = options
  if (!Number.isSafeInteger(cap) || cap < 1) {
    throw new Error(`Bounded scan cap must be a positive safe integer, received ${String(cap)}`)
  }

  const belowPoint: BoundedScanBoundaryPoint = { boundary: 'below_cap', count: cap - 1, cap }
  const atPoint: BoundedScanBoundaryPoint = { boundary: 'at_cap', count: cap, cap }
  const overflowPoint: BoundedScanBoundaryPoint = { boundary: 'overflow', count: cap + 1, cap }

  const belowCap = await options.runCase(belowPoint)
  await options.assertWithinCap(belowCap, belowPoint)

  const atCap = await options.runCase(atPoint)
  await options.assertWithinCap(atCap, atPoint)

  const overflow = await options.runCase(overflowPoint)
  await options.assertOverflow(overflow, overflowPoint)

  return { cap, belowCap, atCap, overflow }
}

/**
 * Deterministically seeds `count` rows sequentially for boundary tests.
 */
export async function seedBoundaryRows<T>(
  count: number,
  createRow: (index: number) => Promise<T>,
): Promise<T[]> {
  const results: T[] = []
  for (let index = 0; index < count; index++) {
    results.push(await createRow(index))
  }
  return results
}

export interface UnboundedCollectViolation {
  readonly file: string
  readonly line: number
  readonly table: string | null
  readonly snippet: string
}

export interface BoundedTakeCallSite {
  readonly file: string
  readonly line: number
  readonly table: string | null
  readonly limitExpression: string
  readonly hasPlusOneSentinel: boolean
}

export interface LearnM2BoundedScanAstReport {
  readonly filesScanned: string[]
  readonly collectViolations: UnboundedCollectViolation[]
  readonly takeSites: BoundedTakeCallSite[]
}

function lineNumber(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1
}

function findRootQueryTable(expr: ts.Expression): string | null {
  let cursor: ts.Expression = expr
  while (true) {
    if (ts.isCallExpression(cursor)) {
      if (
        ts.isPropertyAccessExpression(cursor.expression)
        && cursor.expression.name.text === 'query'
      ) {
        const firstArg = cursor.arguments[0]
        if (firstArg && ts.isStringLiteralLike(firstArg)) {
          return firstArg.text
        }
        if (firstArg) {
          return firstArg.getText()
        }
        return '<dynamic>'
      }
      if (ts.isPropertyAccessExpression(cursor.expression)) {
        cursor = cursor.expression.expression
        continue
      }
      return null
    }
    if (ts.isPropertyAccessExpression(cursor)) {
      cursor = cursor.expression
      continue
    }
    if (ts.isParenthesizedExpression(cursor) || ts.isAsExpression(cursor) || ts.isNonNullExpression(cursor)) {
      cursor = cursor.expression
      continue
    }
    return null
  }
}

function containsDbQueryChain(expr: ts.Expression, sourceFile: ts.SourceFile): boolean {
  const text = expr.getText(sourceFile)
  return /\bdb\s*\.\s*query\s*\(/u.test(text) || /\bwithIndex\s*\(/u.test(text) || /\bwithSearchIndex\s*\(/u.test(text)
}

function hasPlusOnePattern(argNode: ts.Expression | undefined, sourceFile: ts.SourceFile): boolean {
  if (!argNode) return false
  if (ts.isBinaryExpression(argNode) && argNode.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const rightText = argNode.right.getText(sourceFile).trim()
    return rightText === '1'
  }
  const raw = argNode.getText(sourceFile).trim()
  return /\+\s*1$/u.test(raw)
}

/**
 * AST audit for a single Convex source string: detects ANY `.collect()` call
 * on a Convex query chain (unbounded scan on user-growable tables) and
 * inventories every `.take(...)` call site with its table and `+ 1` sentinel.
 */
export function auditLearnM2BoundedScansInSource(
  filePath: string,
  sourceText: string,
): LearnM2BoundedScanAstReport {
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true)
  const collectViolations: UnboundedCollectViolation[] = []
  const takeSites: BoundedTakeCallSite[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const methodName = node.expression.name.text
      const receiver = node.expression.expression

      if (methodName === 'collect') {
        const table = findRootQueryTable(receiver)
        if (table !== null || containsDbQueryChain(receiver, sourceFile)) {
          collectViolations.push({
            file: filePath,
            line: lineNumber(sourceFile, node.getStart(sourceFile)),
            table,
            snippet: node.getText(sourceFile).replace(/\s+/gu, ' ').slice(0, 180),
          })
        }
      }
      else if (methodName === 'take') {
        const table = findRootQueryTable(receiver)
        if (table !== null || containsDbQueryChain(receiver, sourceFile)) {
          const limitArg = node.arguments[0]
          takeSites.push({
            file: filePath,
            line: lineNumber(sourceFile, node.getStart(sourceFile)),
            table,
            limitExpression: limitArg ? limitArg.getText(sourceFile).replace(/\s+/gu, ' ').trim() : '',
            hasPlusOneSentinel: hasPlusOnePattern(limitArg, sourceFile),
          })
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return {
    filesScanned: [filePath],
    collectViolations,
    takeSites,
  }
}

/**
 * Auto-discovers all production `convex/learnM2*.ts` modules (excluding test
 * files) and audits them for zero `.collect()` calls and bounded `.take(...)`
 * overflow-sentinel usage (`G-08`).
 */
export function auditAllLearnM2BoundedScansOnDisk(repoRoot: string): LearnM2BoundedScanAstReport {
  const convexDir = resolve(repoRoot, 'convex')
  const entries = readdirSync(convexDir)
    .filter(name => /^learnM2.*\.ts$/u.test(name) && !name.endsWith('.test.ts'))
    .sort()

  const filesScanned: string[] = []
  const collectViolations: UnboundedCollectViolation[] = []
  const takeSites: BoundedTakeCallSite[] = []

  for (const name of entries) {
    const absPath = join(convexDir, name)
    const relPath = relative(repoRoot, absPath).replace(/\\/gu, '/')
    const text = readFileSync(absPath, 'utf8')
    const report = auditLearnM2BoundedScansInSource(relPath, text)
    filesScanned.push(...report.filesScanned)
    collectViolations.push(...report.collectViolations)
    takeSites.push(...report.takeSites)
  }

  return {
    filesScanned,
    collectViolations,
    takeSites,
  }
}
