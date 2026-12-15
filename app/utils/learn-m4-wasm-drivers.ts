import {
  assertMicroLabStandard20Clean,
} from '#shared/learn-m4-microlabs'
import {
  LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
  WASM_SANDBOX_LIMITS,
  WASM_SANDBOX_RUNTIMES,
  assertWasmSandboxStandard20Clean,
  buildSafeWasmExecutionResult,
  timingSafeEqualWasmTokens,
  truncateSandboxOutputStreams,
  utf8ByteLength,
  validateWasmSandboxResourceLimits,
  verifySandboxMessageEnvelope,
  wasmSeedFixtureSchema,
  type HostExecuteCodeMessage,
  type HostInitSessionMessage,
  type HostToSandboxMessage,
  type SandboxExecutionFaultMessage,
  type SandboxExecutionResultMessage,
  type SandboxReadyMessage,
  type WasmSandboxExecutionStatus,
  type WasmSandboxFaultCode,
  type WasmSandboxResourceLimits,
  type WasmSandboxRuntime,
  type WasmSeedFixture,
  type WasmStructuredTable,
  type WasmTableCellValue,
} from '#shared/learn-m4-wasm-sandbox'
import { LearnInputValidationError } from '#shared/learn-v2-errors'

/**
 * M4-04B Typed Runtime Adapter Drivers & Protocol-Conformance Guest Harness.
 *
 * Supports all 3 canonical runtimes from `WASM_SANDBOX_RUNTIMES`:
 * - `python_pyodide`
 * - `sqlite_wasm`
 * - `js_sandbox`
 *
 * Security & determinism invariants:
 * - Zero `eval`, zero `new Function`, zero network/CDN calls, zero `Math.random()`.
 * - Strict read-only `seedFixture` validation (`readOnly === true`), immutable deep-frozen clones,
 *   bounded table rows/columns/cells, and Learn Standard `#20` clean enforcement.
 * - Cooperative `AbortSignal` checking with `new DOMException('Aborted', 'AbortError')`.
 */

export const WASM_SANDBOX_ABORT_ERROR_NAME = 'AbortError' as const

export function createWasmSandboxAbortError(message = 'Aborted'): DOMException {
  return new DOMException(message, WASM_SANDBOX_ABORT_ERROR_NAME)
}

export function isWasmSandboxAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException || error instanceof Error)
    && error.name === WASM_SANDBOX_ABORT_ERROR_NAME
  )
}

export interface WasmSandboxDriverExecuteRequest {
  readonly runId: string
  readonly channelToken: string
  readonly runtime: WasmSandboxRuntime
  readonly code: string
  readonly seedFixture?: WasmSeedFixture
  readonly resourceLimits: WasmSandboxResourceLimits
  readonly signal: AbortSignal
}

export interface WasmSandboxDriverExecuteOutcome {
  readonly status: WasmSandboxExecutionStatus
  readonly stdout: string
  readonly stderr: string
  readonly tables: readonly WasmStructuredTable[]
  readonly elapsedMs: number
  readonly memoryBytesUsed?: number
}

export interface WasmSandboxRuntimeDriver {
  readonly runtime: WasmSandboxRuntime
  readonly displayName: string
  readonly supportsStructuredTables: boolean
  execute(request: WasmSandboxDriverExecuteRequest): Promise<WasmSandboxDriverExecuteOutcome>
}

export interface WasmSandboxDriverRegistry {
  get(runtime: WasmSandboxRuntime): WasmSandboxRuntimeDriver
  has(runtime: WasmSandboxRuntime): boolean
  listRuntimes(): readonly WasmSandboxRuntime[]
  register(driver: WasmSandboxRuntimeDriver): void
}

function deepFreezeValue<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreezeValue(child)
    }
  }
  return value
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw createWasmSandboxAbortError()
  }
}

/**
 * Validates and immutably clones a read-only `WasmSeedFixture` against both the
 * global `wasmSeedFixtureSchema` contract and session-scoped `resourceLimits`.
 */
export function validateAndCloneWasmSeedFixture(
  runtime: WasmSandboxRuntime,
  seedFixture: unknown,
  resourceLimits: WasmSandboxResourceLimits,
): WasmSeedFixture | undefined {
  if (seedFixture === undefined) {
    return undefined
  }

  const parsed = wasmSeedFixtureSchema.safeParse(seedFixture)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid WASM seedFixture: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }

  const valid = parsed.data
  if (valid.readOnly !== true) {
    throw new LearnInputValidationError('WASM seedFixture must enforce readOnly: true')
  }

  if (runtime === 'sqlite_wasm' && (!valid.tables || valid.tables.length === 0)) {
    throw new LearnInputValidationError('sqlite_wasm seedFixture requires at least one read-only table')
  }

  if (valid.tables) {
    for (const table of valid.tables) {
      if (table.columns.length > resourceLimits.maxTableColumns) {
        throw new LearnInputValidationError(
          `Seed fixture table "${table.name}" columns (${table.columns.length}) exceed session maxTableColumns (${resourceLimits.maxTableColumns})`,
        )
      }
      if (table.rows.length > resourceLimits.maxTableRows) {
        throw new LearnInputValidationError(
          `Seed fixture table "${table.name}" rows (${table.rows.length}) exceed session maxTableRows (${resourceLimits.maxTableRows})`,
        )
      }
      for (const row of table.rows) {
        for (const cell of row) {
          if (typeof cell === 'string' && cell.length > resourceLimits.maxTableCellChars) {
            throw new LearnInputValidationError(
              `Seed fixture table "${table.name}" cell length (${cell.length}) exceeds session maxTableCellChars (${resourceLimits.maxTableCellChars})`,
            )
          }
        }
      }
    }
  }

  assertMicroLabStandard20Clean(valid, 'WASM seedFixture')
  assertWasmSandboxStandard20Clean(valid, 'WASM seedFixture')

  return deepFreezeValue(structuredClone(valid))
}

function clampCellString(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : value.slice(0, maxChars)
}

function sanitizeOutputTables(
  tables: readonly WasmStructuredTable[],
  resourceLimits: WasmSandboxResourceLimits,
): { readonly tables: WasmStructuredTable[], readonly truncated: boolean } {
  let truncated = false
  const limitedTables = tables.slice(0, WASM_SANDBOX_LIMITS.maxTableCount)
  if (tables.length > WASM_SANDBOX_LIMITS.maxTableCount) {
    truncated = true
  }

  const out: WasmStructuredTable[] = []
  for (const table of limitedTables) {
    const columns = table.columns.slice(0, resourceLimits.maxTableColumns)
    if (table.columns.length > resourceLimits.maxTableColumns) {
      truncated = true
    }
    const rawRows = table.rows.slice(0, resourceLimits.maxTableRows)
    if (table.rows.length > resourceLimits.maxTableRows) {
      truncated = true
    }
    const rows: WasmTableCellValue[][] = rawRows.map(row =>
      row.slice(0, columns.length).map((cell) => {
        if (typeof cell === 'string') {
          if (cell.length > resourceLimits.maxTableCellChars) {
            truncated = true
            return clampCellString(cell, resourceLimits.maxTableCellChars)
          }
          return cell
        }
        if (typeof cell === 'number' && !Number.isFinite(cell)) {
          return null
        }
        return cell
      }),
    )
    out.push({
      name: table.name,
      columns: [...columns],
      rows,
    })
  }

  return { tables: out, truncated }
}

// ============================================================================
// Driver 1: Deterministic Bounded Python Reference Driver (`python_pyodide`)
// ============================================================================

type PyValue = number | string | boolean | null | PyValue[]

const PYTHON_FORBIDDEN_CAPABILITY_RE = /\b(?:import\s+(?:urllib|requests|http|socket|subprocess|os|sys|ctypes)|__import__\s*\(|fetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|document\.cookie)\b/u

interface PyExecutionContext {
  readonly vars: Map<string, PyValue>
  readonly fixtureFiles: ReadonlyMap<string, string>
  readonly stdoutLines: string[]
  readonly signal: AbortSignal
  steps: number
  readonly maxSteps: number
}

function pyStep(ctx: PyExecutionContext): void {
  assertNotAborted(ctx.signal)
  ctx.steps += 1
  if (ctx.steps > ctx.maxSteps) {
    throw new Error('RuntimeError: Execution step limit exceeded inside Python sandbox')
  }
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = []
  let depthParen = 0
  let depthBracket = 0
  let depthBrace = 0
  let quote: string | null = null
  let current = ''

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote !== null) {
      current += ch
      if (ch === '\\' && i + 1 < input.length) {
        current += input[i + 1]!
        i += 1
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(') depthParen += 1
    else if (ch === ')') depthParen -= 1
    else if (ch === '[') depthBracket += 1
    else if (ch === ']') depthBracket -= 1
    else if (ch === '{') depthBrace += 1
    else if (ch === '}') depthBrace -= 1

    if (ch === ',' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      parts.push(current.trim())
      current = ''
    }
    else {
      current += ch
    }
  }
  const trailing = current.trim()
  if (trailing.length > 0) {
    parts.push(trailing)
  }
  return parts
}

function findMatchingDelim(input: string, start: number, openChar: string, closeChar: string): number {
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < input.length; i++) {
    const ch = input[i]!
    if (quote !== null) {
      if (ch === '\\') {
        i += 1
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function stripOuterParens(expr: string): string {
  let trimmed = expr.trim()
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    if (findMatchingDelim(trimmed, 0, '(', ')') === trimmed.length - 1) {
      trimmed = trimmed.slice(1, -1).trim()
    }
    else {
      break
    }
  }
  return trimmed
}

function unescapeStringLiteral(raw: string): string {
  const quote = raw[0]!
  const inner = raw.slice(1, -1)
  return inner.replace(/\\(n|r|t|\\|"|')/gu, (_, esc: string) => {
    switch (esc) {
      case 'n': return '\n'
      case 'r': return '\r'
      case 't': return '\t'
      case '\\': return '\\'
      case '"': return '"'
      case '\'': return '\''
      default: return quote
    }
  })
}

function formatPyValue(value: PyValue): string {
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'number') return Object.is(value, -0) ? '0' : String(value)
  if (typeof value === 'string') return value
  return `[${value.map(item => (typeof item === 'string' ? `'${item}'` : formatPyValue(item))).join(', ')}]`
}

function findBinaryOpOutsideDelims(expr: string, operators: readonly string[]): { index: number, op: string } | null {
  let depthParen = 0
  let depthBracket = 0
  let quote: string | null = null

  for (let i = expr.length - 1; i >= 0; i--) {
    const ch = expr[i]!
    if (quote !== null) {
      if (ch === quote && (i === 0 || expr[i - 1] !== '\\')) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === ')') depthParen += 1
    else if (ch === '(') depthParen -= 1
    else if (ch === ']') depthBracket += 1
    else if (ch === '[') depthBracket -= 1

    if (depthParen !== 0 || depthBracket !== 0) continue

    for (const op of operators) {
      const start = i - op.length + 1
      if (start <= 0) continue
      if (expr.slice(start, i + 1) === op) {
        if (op === '/' && (expr[start - 1] === '/' || expr[i + 1] === '/')) {
          continue
        }
        // Avoid unary +/- at expression start or immediately after another operator
        if (op === '+' || op === '-') {
          const prevNonWs = expr.slice(0, start).trimEnd()
          if (prevNonWs.length === 0 || /[+\-*/%(,[:]$/u.test(prevNonWs)) {
            continue
          }
        }
        return { index: start, op }
      }
    }
  }
  return null
}

function findTopLevelKeyword(expr: string, keyword: string): number {
  let depthParen = 0
  let depthBracket = 0
  let quote: string | null = null
  const pattern = ` ${keyword} `

  for (let i = 0; i <= expr.length - pattern.length; i++) {
    const ch = expr[i]!
    if (quote !== null) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') depthParen += 1
    else if (ch === ')') depthParen -= 1
    else if (ch === '[') depthBracket += 1
    else if (ch === ']') depthBracket -= 1

    if (depthParen === 0 && depthBracket === 0 && expr.slice(i, i + pattern.length) === pattern) {
      return i
    }
  }
  return -1
}

function evalPythonExpression(rawExpr: string, ctx: PyExecutionContext): PyValue {
  pyStep(ctx)
  const expr = stripOuterParens(rawExpr)
  if (expr.length === 0) {
    throw new Error('SyntaxError: empty expression')
  }

  // String literal
  if (
    (expr.startsWith('"') && expr.endsWith('"') && expr.length >= 2)
    || (expr.startsWith('\'') && expr.endsWith('\'') && expr.length >= 2)
  ) {
    const quote = expr[0]!
    let closedEarly = false
    for (let i = 1; i < expr.length - 1; i++) {
      if (expr[i] === '\\') {
        i += 1
      }
      else if (expr[i] === quote) {
        closedEarly = true
        break
      }
    }
    if (!closedEarly) {
      return unescapeStringLiteral(expr)
    }
  }

  // Numeric literal
  if (/^-?\d+(?:\.\d+)?$/u.test(expr)) {
    const num = Number(expr)
    if (!Number.isFinite(num)) {
      throw new Error('OverflowError: numeric literal is not finite')
    }
    return num
  }

  if (expr === 'True') return true
  if (expr === 'False') return false
  if (expr === 'None') return null

  // List literal or list comprehension: `[body for var in iterable]`
  if (expr.startsWith('[') && expr.endsWith(']') && findMatchingDelim(expr, 0, '[', ']') === expr.length - 1) {
    const inner = expr.slice(1, -1).trim()
    if (inner.length === 0) return []

    const forIdx = findTopLevelKeyword(inner, 'for')
    if (forIdx > 0) {
      const bodyExpr = inner.slice(0, forIdx).trim()
      const afterFor = inner.slice(forIdx + 5).trim()
      const inIdx = findTopLevelKeyword(afterFor, 'in')
      if (inIdx <= 0) {
        throw new Error('SyntaxError: malformed list comprehension')
      }
      const loopVar = afterFor.slice(0, inIdx).trim()
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(loopVar)) {
        throw new Error(`SyntaxError: invalid comprehension variable "${loopVar}"`)
      }
      const iterableExpr = afterFor.slice(inIdx + 4).trim()
      const iterableVal = evalPythonExpression(iterableExpr, ctx)
      if (!Array.isArray(iterableVal)) {
        throw new Error('TypeError: comprehension target is not iterable')
      }

      const hadPrev = ctx.vars.has(loopVar)
      const prevVal = ctx.vars.get(loopVar)
      const results: PyValue[] = []
      try {
        for (const item of iterableVal) {
          pyStep(ctx)
          ctx.vars.set(loopVar, item)
          results.push(evalPythonExpression(bodyExpr, ctx))
        }
      }
      finally {
        if (hadPrev && prevVal !== undefined) {
          ctx.vars.set(loopVar, prevVal)
        }
        else {
          ctx.vars.delete(loopVar)
        }
      }
      return results
    }

    return splitTopLevelCommas(inner).map(item => evalPythonExpression(item, ctx))
  }

  // Binary + / - (lowest precedence among supported arithmetic)
  const addSub = findBinaryOpOutsideDelims(expr, ['+', '-'])
  if (addSub) {
    const left = evalPythonExpression(expr.slice(0, addSub.index), ctx)
    const right = evalPythonExpression(expr.slice(addSub.index + addSub.op.length), ctx)
    if (addSub.op === '+' && typeof left === 'string' && typeof right === 'string') {
      return left + right
    }
    if (typeof left !== 'number' || typeof right !== 'number') {
      throw new Error(`TypeError: unsupported operand types for ${addSub.op}`)
    }
    return addSub.op === '+' ? left + right : left - right
  }

  // Binary * / // %
  const mulDiv = findBinaryOpOutsideDelims(expr, ['//', '*', '/', '%'])
  if (mulDiv) {
    const left = evalPythonExpression(expr.slice(0, mulDiv.index), ctx)
    const right = evalPythonExpression(expr.slice(mulDiv.index + mulDiv.op.length), ctx)
    if (mulDiv.op === '*' && typeof left === 'string' && typeof right === 'number') {
      const count = Math.max(0, Math.floor(right))
      if (left.length * count > WASM_SANDBOX_LIMITS.maxOutputBytes * 4) {
        throw new Error('MemoryError: string repetition exceeds sandbox memory bound')
      }
      return left.repeat(count)
    }
    if (typeof left !== 'number' || typeof right !== 'number') {
      throw new Error(`TypeError: unsupported operand types for ${mulDiv.op}`)
    }
    if ((mulDiv.op === '/' || mulDiv.op === '//' || mulDiv.op === '%') && right === 0) {
      throw new Error('ZeroDivisionError: division by zero')
    }
    switch (mulDiv.op) {
      case '*': return left * right
      case '/': return left / right
      case '//': return Math.floor(left / right)
      case '%': return left % right
    }
  }

  // Function call: `name(args...)`
  const callMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([\s\S]*)\)$/u.exec(expr)
  if (callMatch && findMatchingDelim(expr, callMatch[1]!.length, '(', ')') === expr.length - 1) {
    const fnName = callMatch[1]!
    const argExprs = callMatch[2]!.trim().length === 0 ? [] : splitTopLevelCommas(callMatch[2]!)
    const args = argExprs.map(arg => evalPythonExpression(arg, ctx))

    switch (fnName) {
      case 'print': {
        ctx.stdoutLines.push(args.map(formatPyValue).join(' '))
        return null
      }
      case 'len': {
        const target = args[0]
        if (Array.isArray(target) || typeof target === 'string') return target.length
        throw new Error('TypeError: object has no len()')
      }
      case 'sum': {
        const target = args[0]
        if (!Array.isArray(target)) throw new Error('TypeError: sum() expects a list')
        let total = 0
        for (const item of target) {
          if (typeof item !== 'number') throw new Error('TypeError: sum() requires numeric elements')
          total += item
        }
        return total
      }
      case 'round': {
        const num = args[0]
        const digits = args[1] ?? 0
        if (typeof num !== 'number' || typeof digits !== 'number') {
          throw new Error('TypeError: round() requires numeric arguments')
        }
        const factor = 10 ** Math.trunc(digits)
        return Math.round((num + Number.EPSILON) * factor) / factor
      }
      case 'range': {
        let start = 0
        let stop: number
        let step = 1
        if (args.length === 1) {
          if (typeof args[0] !== 'number') throw new Error('TypeError: range() requires integer arguments')
          stop = Math.trunc(args[0])
        }
        else if (args.length >= 2) {
          if (typeof args[0] !== 'number' || typeof args[1] !== 'number') {
            throw new Error('TypeError: range() requires integer arguments')
          }
          start = Math.trunc(args[0])
          stop = Math.trunc(args[1])
          if (args.length === 3) {
            if (typeof args[2] !== 'number' || Math.trunc(args[2]) === 0) {
              throw new Error('ValueError: range() step cannot be zero')
            }
            step = Math.trunc(args[2])
          }
        }
        else {
          throw new Error('TypeError: range() expects 1 to 3 arguments')
        }
        const out: number[] = []
        if (step > 0) {
          for (let n = start; n < stop; n += step) {
            pyStep(ctx)
            out.push(n)
          }
        }
        else {
          for (let n = start; n > stop; n += step) {
            pyStep(ctx)
            out.push(n)
          }
        }
        return out
      }
      case 'min':
      case 'max': {
        const items = args.length === 1 && Array.isArray(args[0]) ? args[0] : args
        if (items.length === 0) throw new Error(`ValueError: ${fnName}() arg is an empty sequence`)
        const nums = items.map((item) => {
          if (typeof item !== 'number') throw new Error(`TypeError: ${fnName}() requires numeric values`)
          return item
        })
        return fnName === 'min' ? Math.min(...nums) : Math.max(...nums)
      }
      case 'read_fixture': {
        const filename = args[0]
        if (typeof filename !== 'string') {
          throw new Error('TypeError: read_fixture() requires a string filename')
        }
        const content = ctx.fixtureFiles.get(filename)
        if (content === undefined) {
          throw new Error(`FileNotFoundError: Read-only fixture file "${filename}" not found`)
        }
        return content
      }
      case 'open': {
        const filename = args[0]
        const mode = args[1] ?? 'r'
        if (typeof mode === 'string' && /[wax+]/iu.test(mode)) {
          throw new Error('PermissionError: Seed fixtures are strictly read-only')
        }
        if (typeof filename !== 'string' || !ctx.fixtureFiles.has(filename)) {
          throw new Error(`FileNotFoundError: Read-only fixture file "${String(filename)}" not found`)
        }
        return ctx.fixtureFiles.get(filename)!
      }
      default:
        throw new Error(`NameError: name '${fnName}' is not defined`)
    }
  }

  // Indexing / Slicing: `target[start:end]` or `target[idx]`
  if (expr.endsWith(']')) {
    const openBracket = expr.lastIndexOf('[')
    if (openBracket > 0) {
      const targetExpr = expr.slice(0, openBracket).trim()
      const indexSpec = expr.slice(openBracket + 1, -1).trim()
      const target = evalPythonExpression(targetExpr, ctx)
      if (!Array.isArray(target) && typeof target !== 'string') {
        throw new Error('TypeError: object is not subscriptable')
      }
      const colonIdx = indexSpec.indexOf(':')
      if (colonIdx !== -1) {
        const startRaw = indexSpec.slice(0, colonIdx).trim()
        const endRaw = indexSpec.slice(colonIdx + 1).trim()
        const start = startRaw.length > 0 ? Number(evalPythonExpression(startRaw, ctx)) : 0
        const end = endRaw.length > 0 ? Number(evalPythonExpression(endRaw, ctx)) : target.length
        return target.slice(start, end)
      }
      const idx = evalPythonExpression(indexSpec, ctx)
      if (typeof idx !== 'number') {
        throw new Error('TypeError: index must be an integer')
      }
      const resolvedIdx = idx < 0 ? target.length + Math.trunc(idx) : Math.trunc(idx)
      if (resolvedIdx < 0 || resolvedIdx >= target.length) {
        throw new Error('IndexError: sequence index out of range')
      }
      return target[resolvedIdx]!
    }
  }

  // Variable lookup
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(expr)) {
    if (!ctx.vars.has(expr)) {
      throw new Error(`NameError: name '${expr}' is not defined`)
    }
    return ctx.vars.get(expr)!
  }

  throw new Error(`SyntaxError: unsupported Python expression "${expr.slice(0, 64)}"`)
}

export function createPythonPyodideReferenceDriver(): WasmSandboxRuntimeDriver {
  return {
    runtime: 'python_pyodide',
    displayName: 'Python (Pyodide WASM)',
    supportsStructuredTables: false,
    async execute(request: WasmSandboxDriverExecuteRequest): Promise<WasmSandboxDriverExecuteOutcome> {
      const startedAt = Date.now()
      assertNotAborted(request.signal)
      const fixture = validateAndCloneWasmSeedFixture('python_pyodide', request.seedFixture, request.resourceLimits)

      if (PYTHON_FORBIDDEN_CAPABILITY_RE.test(request.code)) {
        return {
          status: 'runtime_error',
          stdout: '',
          stderr: 'PermissionError: Network, storage, and host module access are disabled inside the credential-free WASM sandbox.',
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }

      const fixtureFiles = new Map<string, string>()
      if (fixture?.files) {
        for (const file of fixture.files) {
          fixtureFiles.set(file.filename, file.content)
        }
      }

      const ctx: PyExecutionContext = {
        vars: new Map(),
        fixtureFiles,
        stdoutLines: [],
        signal: request.signal,
        steps: 0,
        maxSteps: 50_000,
      }

      try {
        const lines = request.code.split(/\r?\n/u)
        for (const rawLine of lines) {
          pyStep(ctx)
          const stripped = rawLine.trim()
          if (stripped.length === 0 || stripped.startsWith('#')) continue

          const assignMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([\s\S]+)$/u.exec(stripped)
          if (assignMatch && !stripped.includes('==')) {
            const varName = assignMatch[1]!
            const rhs = assignMatch[2]!
            ctx.vars.set(varName, evalPythonExpression(rhs, ctx))
          }
          else {
            evalPythonExpression(stripped, ctx)
          }
        }

        const rawStdout = ctx.stdoutLines.length > 0 ? `${ctx.stdoutLines.join('\n')}\n` : ''
        const streams = truncateSandboxOutputStreams(rawStdout, '', request.resourceLimits.maxOutputBytes)
        return {
          status: streams.truncated ? 'output_truncated' : 'completed',
          stdout: streams.stdout,
          stderr: streams.stderr,
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }
      catch (error) {
        if (isWasmSandboxAbortError(error)) {
          throw error
        }
        const message = error instanceof Error ? error.message : 'Python execution failed'
        const rawStdout = ctx.stdoutLines.length > 0 ? `${ctx.stdoutLines.join('\n')}\n` : ''
        const streams = truncateSandboxOutputStreams(rawStdout, message, request.resourceLimits.maxOutputBytes)
        return {
          status: 'runtime_error',
          stdout: streams.stdout,
          stderr: streams.stderr,
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }
    },
  }
}

// ============================================================================
// Driver 2: Deterministic Read-Only SQLite Reference Driver (`sqlite_wasm`)
// ============================================================================

const SQL_FORBIDDEN_WRITE_RE = /^\s*(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|VACUUM|BEGIN|COMMIT|ROLLBACK)\b/iu

interface SqlSelectItem {
  readonly kind: 'star' | 'column' | 'agg'
  readonly fn?: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX'
  readonly target: string
  readonly alias: string
}

interface SqlCondition {
  readonly lhs: string
  readonly op: '=' | '!=' | '<>' | '>=' | '<=' | '>' | '<'
  readonly rhs: string | number
}

function stripSqlComments(sql: string): string {
  return sql
    .split(/\r?\n/u)
    .map(line => line.replace(/--.*$/u, ''))
    .join('\n')
    .trim()
}

function parseSqlLiteral(raw: string): string | number {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('\'') && trimmed.endsWith('\''))
    || (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1)
  }
  const num = Number(trimmed)
  if (!Number.isNaN(num) && trimmed.length > 0) {
    return num
  }
  return trimmed
}

function parseSqlCondition(raw: string): SqlCondition {
  const match = /^(.+?)\s*(>=|<=|!=|<>|=|>|<)\s*(.+)$/u.exec(raw.trim())
  if (!match) {
    throw new Error(`SQLITE_ERROR: unsupported predicate "${raw.trim()}"`)
  }
  return {
    lhs: match[1]!.trim(),
    op: match[2]! as SqlCondition['op'],
    rhs: parseSqlLiteral(match[3]!),
  }
}

function compareSqlValues(left: WasmTableCellValue, op: SqlCondition['op'], right: string | number): boolean {
  if (left === null) return false
  if (typeof left === 'number' && typeof right === 'number') {
    switch (op) {
      case '=': return left === right
      case '!=':
      case '<>': return left !== right
      case '>=': return left >= right
      case '<=': return left <= right
      case '>': return left > right
      case '<': return left < right
    }
  }
  const leftStr = String(left)
  const rightStr = String(right)
  switch (op) {
    case '=': return leftStr === rightStr
    case '!=':
    case '<>': return leftStr !== rightStr
    case '>=': return leftStr >= rightStr
    case '<=': return leftStr <= rightStr
    case '>': return leftStr > rightStr
    case '<': return leftStr < rightStr
  }
}

function parseSelectItems(rawSelect: string): SqlSelectItem[] {
  return splitTopLevelCommas(rawSelect).map((segment) => {
    const trimmed = segment.trim()
    if (trimmed === '*') {
      return { kind: 'star', target: '*', alias: '*' }
    }
    const aliasMatch = /^(.+?)\s+AS\s+([a-zA-Z_][a-zA-Z0-9_]*)$/iu.exec(trimmed)
    const exprPart = aliasMatch ? aliasMatch[1]!.trim() : trimmed
    const explicitAlias = aliasMatch ? aliasMatch[2]!.trim() : null

    const aggMatch = /^(COUNT|SUM|AVG|MIN|MAX)\(\s*(\*|[a-zA-Z_][a-zA-Z0-9_]*)\s*\)$/iu.exec(exprPart)
    if (aggMatch) {
      const fn = aggMatch[1]!.toUpperCase() as NonNullable<SqlSelectItem['fn']>
      const target = aggMatch[2]!
      return {
        kind: 'agg',
        fn,
        target,
        alias: explicitAlias ?? `${fn.toLowerCase()}_${target === '*' ? 'all' : target}`,
      }
    }

    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(exprPart)) {
      throw new Error(`SQLITE_ERROR: unsupported SELECT expression "${exprPart}"`)
    }
    return {
      kind: 'column',
      target: exprPart,
      alias: explicitAlias ?? exprPart,
    }
  })
}

function computeAggregate(
  fn: NonNullable<SqlSelectItem['fn']>,
  target: string,
  rows: readonly Record<string, WasmTableCellValue>[],
): number {
  if (fn === 'COUNT') {
    if (target === '*') return rows.length
    return rows.filter(row => row[target] !== null && row[target] !== undefined).length
  }
  const nums: number[] = []
  for (const row of rows) {
    const val = row[target]
    if (typeof val === 'number' && Number.isFinite(val)) {
      nums.push(val)
    }
  }
  if (nums.length === 0) return 0
  switch (fn) {
    case 'SUM': return nums.reduce((acc, n) => acc + n, 0)
    case 'AVG': return nums.reduce((acc, n) => acc + n, 0) / nums.length
    case 'MIN': return Math.min(...nums)
    case 'MAX': return Math.max(...nums)
  }
}

export function createSqliteWasmReferenceDriver(): WasmSandboxRuntimeDriver {
  return {
    runtime: 'sqlite_wasm',
    displayName: 'SQLite (WASM)',
    supportsStructuredTables: true,
    async execute(request: WasmSandboxDriverExecuteRequest): Promise<WasmSandboxDriverExecuteOutcome> {
      const startedAt = Date.now()
      assertNotAborted(request.signal)
      const fixture = validateAndCloneWasmSeedFixture('sqlite_wasm', request.seedFixture, request.resourceLimits)
      const cleanedSql = stripSqlComments(request.code).replace(/;\s*$/u, '').trim()

      if (cleanedSql.length === 0) {
        return {
          status: 'runtime_error',
          stdout: '',
          stderr: 'SQLITE_ERROR: empty SQL query',
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }

      if (SQL_FORBIDDEN_WRITE_RE.test(cleanedSql)) {
        return {
          status: 'runtime_error',
          stdout: '',
          stderr: 'SQLITE_READONLY: Read-only seed fixture; mutating or DDL SQL statements are disabled.',
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }

      try {
        const queryMatch = /^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+GROUP\s+BY\s+([a-zA-Z_][a-zA-Z0-9_]*))?(?:\s+HAVING\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d+))?$/iu.exec(
          cleanedSql.replace(/\s+/gu, ' '),
        )
        if (!queryMatch) {
          throw new Error('SQLITE_ERROR: Only read-only SELECT queries are supported in this sandbox')
        }

        const selectRaw = queryMatch[1]!
        const tableName = queryMatch[2]!
        const whereRaw = queryMatch[3]
        const groupByCol = queryMatch[4]
        const havingRaw = queryMatch[5]
        const orderByCol = queryMatch[6]
        const orderDir = (queryMatch[7] ?? 'ASC').toUpperCase()
        const limitVal = queryMatch[8] !== undefined ? Number(queryMatch[8]) : null

        const table = fixture?.tables?.find(t => t.name.toLowerCase() === tableName.toLowerCase())
        if (!table) {
          throw new Error(`SQLITE_ERROR: no such table: ${tableName}`)
        }

        const records: Record<string, WasmTableCellValue>[] = table.rows.map((row) => {
          const obj: Record<string, WasmTableCellValue> = {}
          for (let i = 0; i < table.columns.length; i++) {
            obj[table.columns[i]!] = row[i] ?? null
          }
          return obj
        })

        const filtered = whereRaw
          ? records.filter((row) => {
              assertNotAborted(request.signal)
              const conds = whereRaw.split(/\s+AND\s+/iu).map(parseSqlCondition)
              return conds.every(c => compareSqlValues(row[c.lhs] ?? null, c.op, c.rhs))
            })
          : records

        const selectItems = parseSelectItems(selectRaw)
        const hasAgg = selectItems.some(item => item.kind === 'agg')

        let columns: string[] = []
        let projectedObjects: Record<string, WasmTableCellValue>[] = []

        if (groupByCol || hasAgg) {
          const groups = new Map<string, Record<string, WasmTableCellValue>[]>()
          for (const row of filtered) {
            assertNotAborted(request.signal)
            const groupKey = groupByCol ? String(row[groupByCol] ?? '') : '__all__'
            const list = groups.get(groupKey)
            if (list) list.push(row)
            else groups.set(groupKey, [row])
          }

          columns = selectItems.map(item => item.alias)
          for (const groupRows of groups.values()) {
            assertNotAborted(request.signal)
            const outRow: Record<string, WasmTableCellValue> = {}
            for (const item of selectItems) {
              if (item.kind === 'agg' && item.fn) {
                outRow[item.alias] = computeAggregate(item.fn, item.target, groupRows)
              }
              else if (item.kind === 'column') {
                outRow[item.alias] = groupRows[0]?.[item.target] ?? null
              }
            }

            if (havingRaw) {
              const conds = havingRaw.split(/\s+AND\s+/iu).map(parseSqlCondition)
              const passes = conds.every((cond) => {
                const aggMatch = /^(COUNT|SUM|AVG|MIN|MAX)\(\s*(\*|[a-zA-Z_][a-zA-Z0-9_]*)\s*\)$/iu.exec(cond.lhs)
                const lhsVal = aggMatch
                  ? computeAggregate(aggMatch[1]!.toUpperCase() as NonNullable<SqlSelectItem['fn']>, aggMatch[2]!, groupRows)
                  : (outRow[cond.lhs] ?? null)
                return compareSqlValues(lhsVal, cond.op, cond.rhs)
              })
              if (!passes) continue
            }

            projectedObjects.push(outRow)
          }
        }
        else {
          if (selectItems.length === 1 && selectItems[0]!.kind === 'star') {
            columns = [...table.columns]
            projectedObjects = filtered
          }
          else {
            columns = selectItems.map(item => item.alias)
            projectedObjects = filtered.map((row) => {
              const outRow: Record<string, WasmTableCellValue> = {}
              for (const item of selectItems) {
                outRow[item.alias] = row[item.target] ?? null
              }
              return outRow
            })
          }
        }

        if (orderByCol) {
          projectedObjects.sort((a, b) => {
            const av = a[orderByCol] ?? null
            const bv = b[orderByCol] ?? null
            const cmp = typeof av === 'number' && typeof bv === 'number'
              ? av - bv
              : String(av ?? '').localeCompare(String(bv ?? ''))
            return orderDir === 'DESC' ? -cmp : cmp
          })
        }

        if (limitVal !== null && Number.isSafeInteger(limitVal) && limitVal >= 0) {
          projectedObjects = projectedObjects.slice(0, limitVal)
        }

        const rawResultTable: WasmStructuredTable = {
          name: 'query_result',
          columns,
          rows: projectedObjects.map(obj => columns.map(col => obj[col] ?? null)),
        }

        const sanitized = sanitizeOutputTables([rawResultTable], request.resourceLimits)
        const resultRows = sanitized.tables[0]?.rows.length ?? 0
        const summary = `${resultRows} ${resultRows === 1 ? 'row' : 'rows'} returned from ${table.name}`
        const streams = truncateSandboxOutputStreams(summary, '', request.resourceLimits.maxOutputBytes)

        return {
          status: sanitized.truncated || streams.truncated ? 'output_truncated' : 'completed',
          stdout: streams.stdout,
          stderr: streams.stderr,
          tables: sanitized.tables,
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }
      catch (error) {
        if (isWasmSandboxAbortError(error)) {
          throw error
        }
        const message = error instanceof Error ? error.message : 'SQLite execution failed'
        const streams = truncateSandboxOutputStreams('', message, request.resourceLimits.maxOutputBytes)
        return {
          status: 'runtime_error',
          stdout: streams.stdout,
          stderr: streams.stderr,
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }
    },
  }
}

// ============================================================================
// Driver 3: Deterministic Sandboxed JS Reference Driver (`js_sandbox`)
// Zero `eval`, zero `new Function`, zero DOM/storage/network access
// ============================================================================

const JS_DENIED_GLOBAL_IDENTIFIERS: ReadonlySet<string> = new Set([
  'window',
  'document',
  'globalThis',
  'self',
  'parent',
  'top',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'navigator',
  'cookie',
  'importScripts',
  'eval',
  'Function',
  'process',
  'require',
  'BroadcastChannel',
  'SharedWorker',
])

type JsValue = number | string | boolean | null | undefined | JsValue[]

interface JsParamDef {
  readonly name: string
  readonly defaultExpr: string | null
}

interface JsFunctionDef {
  readonly name: string
  readonly params: readonly JsParamDef[]
  readonly body: string
}

interface JsRuntimeState {
  readonly functions: Map<string, JsFunctionDef>
  readonly stdoutLines: string[]
  readonly stderrLines: string[]
  readonly signal: AbortSignal
  steps: number
  readonly maxSteps: number
  callDepth: number
  readonly maxCallDepth: number
}

class JsReturnSignal {
  readonly value: JsValue
  constructor(value: JsValue) {
    this.value = value
  }
}

function jsStep(state: JsRuntimeState): void {
  assertNotAborted(state.signal)
  state.steps += 1
  if (state.steps > state.maxSteps) {
    throw new Error('RangeError: Execution step ceiling exceeded in isolated JS sandbox')
  }
}

function formatJsArg(value: JsValue): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return `[${value.map(item => (typeof item === 'string' ? `"${item}"` : formatJsArg(item))).join(', ')}]`
}

function splitJsStatements(source: string): string[] {
  const statements: string[] = []
  let current = ''
  let depthBrace = 0
  let depthParen = 0
  let depthBracket = 0
  let quote: string | null = null

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    const next = source[i + 1]

    if (quote === null && ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }

    if (quote !== null) {
      current += ch
      if (ch === '\\' && i + 1 < source.length) {
        current += source[i + 1]!
        i += 1
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }

    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
      current += ch
      continue
    }

    if (ch === '{') depthBrace += 1
    else if (ch === '}') {
      depthBrace -= 1
      current += ch
      if (depthBrace === 0 && depthParen === 0 && depthBracket === 0) {
        const trimmed = current.trim()
        if (trimmed.length > 0) statements.push(trimmed)
        current = ''
      }
      continue
    }
    else if (ch === '(') depthParen += 1
    else if (ch === ')') depthParen -= 1
    else if (ch === '[') depthBracket += 1
    else if (ch === ']') depthBracket -= 1

    if ((ch === ';' || ch === '\n') && depthBrace === 0 && depthParen === 0 && depthBracket === 0) {
      const trimmed = current.trim()
      if (trimmed.length > 0) {
        statements.push(trimmed)
      }
      current = ''
    }
    else {
      current += ch
    }
  }

  const tail = current.trim()
  if (tail.length > 0) statements.push(tail)
  return statements
}

function evalJsTemplateLiteral(raw: string, scope: Map<string, JsValue>, state: JsRuntimeState): string {
  const inner = raw.slice(1, -1)
  let out = ''
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch === '\\' && i + 1 < inner.length) {
      const esc = inner[i + 1]!
      out += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc
      i += 1
      continue
    }
    if (ch === '$' && inner[i + 1] === '{') {
      const closeIdx = findMatchingDelim(inner, i + 1, '{', '}')
      if (closeIdx === -1) throw new Error('SyntaxError: unterminated template expression')
      const exprText = inner.slice(i + 2, closeIdx)
      out += formatJsArg(evalJsExpression(exprText, scope, state))
      i = closeIdx
      continue
    }
    out += ch
  }
  return out
}

function evalJsExpression(rawExpr: string, scope: Map<string, JsValue>, state: JsRuntimeState): JsValue {
  jsStep(state)
  const expr = stripOuterParens(rawExpr)
  if (expr.length === 0) return undefined

  // Template literal
  if (expr.startsWith('`') && expr.endsWith('`') && expr.length >= 2) {
    let closedEarly = false
    for (let i = 1; i < expr.length - 1; i++) {
      if (expr[i] === '\\') i += 1
      else if (expr[i] === '`') {
        closedEarly = true
        break
      }
    }
    if (!closedEarly) {
      return evalJsTemplateLiteral(expr, scope, state)
    }
  }

  // Quoted string literal
  if (
    (expr.startsWith('"') && expr.endsWith('"') && expr.length >= 2)
    || (expr.startsWith('\'') && expr.endsWith('\'') && expr.length >= 2)
  ) {
    const quote = expr[0]!
    let closedEarly = false
    for (let i = 1; i < expr.length - 1; i++) {
      if (expr[i] === '\\') i += 1
      else if (expr[i] === quote) {
        closedEarly = true
        break
      }
    }
    if (!closedEarly) {
      return unescapeStringLiteral(expr)
    }
  }

  // Numeric & boolean/null literals
  if (/^-?\d+(?:\.\d+)?$/u.test(expr)) return Number(expr)
  if (expr === 'true') return true
  if (expr === 'false') return false
  if (expr === 'null') return null
  if (expr === 'undefined') return undefined

  // Array literal
  if (expr.startsWith('[') && expr.endsWith(']') && findMatchingDelim(expr, 0, '[', ']') === expr.length - 1) {
    const inner = expr.slice(1, -1).trim()
    if (inner.length === 0) return []
    return splitTopLevelCommas(inner).map(item => evalJsExpression(item, scope, state))
  }

  // Comparison operators
  const cmp = findBinaryOpOutsideDelims(expr, ['===', '!==', '<=', '>=', '<', '>'])
  if (cmp) {
    const left = evalJsExpression(expr.slice(0, cmp.index), scope, state)
    const right = evalJsExpression(expr.slice(cmp.index + cmp.op.length), scope, state)
    switch (cmp.op) {
      case '===': return left === right
      case '!==': return left !== right
      case '<=': return Number(left) <= Number(right)
      case '>=': return Number(left) >= Number(right)
      case '<': return Number(left) < Number(right)
      case '>': return Number(left) > Number(right)
    }
  }

  // Arithmetic + / -
  const addSub = findBinaryOpOutsideDelims(expr, ['+', '-'])
  if (addSub) {
    const left = evalJsExpression(expr.slice(0, addSub.index), scope, state)
    const right = evalJsExpression(expr.slice(addSub.index + addSub.op.length), scope, state)
    if (addSub.op === '+' && (typeof left === 'string' || typeof right === 'string')) {
      return formatJsArg(left) + formatJsArg(right)
    }
    return addSub.op === '+' ? Number(left) + Number(right) : Number(left) - Number(right)
  }

  // Arithmetic * / %
  const mulDiv = findBinaryOpOutsideDelims(expr, ['*', '/', '%'])
  if (mulDiv) {
    const left = Number(evalJsExpression(expr.slice(0, mulDiv.index), scope, state))
    const right = Number(evalJsExpression(expr.slice(mulDiv.index + mulDiv.op.length), scope, state))
    switch (mulDiv.op) {
      case '*': return left * right
      case '/': return left / right
      case '%': return left % right
    }
  }

  // Method call: `<receiver>.<method>(<args>)`
  // Locate the outermost call's opening '(' whose matching ')' is the final character.
  if (expr.endsWith(')')) {
    let callOpenIdx = -1
    let depth = 0
    let quote: string | null = null
    for (let i = expr.length - 1; i >= 0; i--) {
      const ch = expr[i]!
      if (quote !== null) {
        if (ch === quote && (i === 0 || expr[i - 1] !== '\\')) {
          quote = null
        }
        continue
      }
      if (ch === '"' || ch === '\'' || ch === '`') {
        quote = ch
        continue
      }
      if (ch === ')') {
        depth += 1
      }
      else if (ch === '(') {
        depth -= 1
        if (depth === 0) {
          callOpenIdx = i
          break
        }
      }
    }

    if (callOpenIdx > 0) {
      const beforeCall = expr.slice(0, callOpenIdx).trimEnd()
      const methodMatch = /^([\s\S]+)\.([a-zA-Z_][a-zA-Z0-9_]*)$/u.exec(beforeCall)
      if (methodMatch) {
        const receiverExpr = methodMatch[1]!.trim()
        const methodName = methodMatch[2]!
        const argsRaw = expr.slice(callOpenIdx + 1, -1).trim()
        const args = argsRaw.length === 0 ? [] : splitTopLevelCommas(argsRaw).map(a => evalJsExpression(a, scope, state))

        if (receiverExpr === 'console') {
          const line = args.map(formatJsArg).join(' ')
          if (methodName === 'error' || methodName === 'warn') {
            state.stderrLines.push(line)
          }
          else if (methodName === 'log' || methodName === 'info') {
            state.stdoutLines.push(line)
          }
          else {
            throw new Error(`TypeError: console.${methodName} is not supported in sandbox`)
          }
          return undefined
        }

        if (receiverExpr === 'Math') {
          const nums = args.map(Number)
          switch (methodName) {
            case 'min': return Math.min(...nums)
            case 'max': return Math.max(...nums)
            case 'floor': return Math.floor(nums[0]!)
            case 'ceil': return Math.ceil(nums[0]!)
            case 'round': return Math.round(nums[0]!)
            case 'abs': return Math.abs(nums[0]!)
            default: throw new Error(`TypeError: Math.${methodName} is not supported in sandbox`)
          }
        }

        if (JS_DENIED_GLOBAL_IDENTIFIERS.has(receiverExpr)) {
          throw new Error(`SecurityError: Access to "${receiverExpr}" is denied in the credential-free WASM sandbox`)
        }

        const receiver = evalJsExpression(receiverExpr, scope, state)
        if (typeof receiver === 'string') {
          if (methodName === 'repeat') {
            const count = Math.max(0, Math.trunc(Number(args[0] ?? 0)))
            if (receiver.length * count > WASM_SANDBOX_LIMITS.maxOutputBytes * 4) {
              throw new Error('RangeError: string repeat exceeds sandbox memory limit')
            }
            return receiver.repeat(count)
          }
          if (methodName === 'slice') {
            return receiver.slice(Number(args[0] ?? 0), args[1] !== undefined ? Number(args[1]) : undefined)
          }
          if (methodName === 'toUpperCase') return receiver.toUpperCase()
          if (methodName === 'toLowerCase') return receiver.toLowerCase()
          if (methodName === 'trim') return receiver.trim()
        }
        if (Array.isArray(receiver)) {
          if (methodName === 'join') return receiver.map(formatJsArg).join(String(args[0] ?? ','))
          if (methodName === 'push') {
            receiver.push(...args)
            return receiver.length
          }
          if (methodName === 'slice') {
            return receiver.slice(Number(args[0] ?? 0), args[1] !== undefined ? Number(args[1]) : undefined)
          }
        }
        throw new Error(`TypeError: Unsupported method "${methodName}"`)
      }
    }
  }

  // Function call: `<fn>(<args>)`
  const fnCallMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\(([\s\S]*)\)$/u.exec(expr)
  if (fnCallMatch && findMatchingDelim(expr, fnCallMatch[1]!.length, '(', ')') === expr.length - 1) {
    const fnName = fnCallMatch[1]!
    if (JS_DENIED_GLOBAL_IDENTIFIERS.has(fnName)) {
      throw new Error(`SecurityError: Calling "${fnName}" is denied in the credential-free WASM sandbox`)
    }
    const fnDef = state.functions.get(fnName)
    if (!fnDef) {
      throw new Error(`ReferenceError: ${fnName} is not defined`)
    }
    const argsRaw = fnCallMatch[2]!.trim()
    const evaluatedArgs = argsRaw.length === 0 ? [] : splitTopLevelCommas(argsRaw).map(a => evalJsExpression(a, scope, state))

    state.callDepth += 1
    if (state.callDepth > state.maxCallDepth) {
      throw new Error('RangeError: Maximum call stack size exceeded')
    }
    const localScope = new Map<string, JsValue>(scope)
    try {
      for (let i = 0; i < fnDef.params.length; i++) {
        const param = fnDef.params[i]!
        if (i < evaluatedArgs.length && evaluatedArgs[i] !== undefined) {
          localScope.set(param.name, evaluatedArgs[i]!)
        }
        else if (param.defaultExpr !== null) {
          localScope.set(param.name, evalJsExpression(param.defaultExpr, localScope, state))
        }
        else {
          localScope.set(param.name, undefined)
        }
      }
      executeJsStatements(splitJsStatements(fnDef.body), localScope, state)
      return undefined
    }
    catch (signal) {
      if (signal instanceof JsReturnSignal) {
        return signal.value
      }
      throw signal
    }
    finally {
      state.callDepth -= 1
    }
  }

  // Property access: `target.length` or denied global property access
  const propMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)$/u.exec(expr)
  if (propMatch) {
    const objName = propMatch[1]!
    const propName = propMatch[2]!
    if (JS_DENIED_GLOBAL_IDENTIFIERS.has(objName) || JS_DENIED_GLOBAL_IDENTIFIERS.has(propName)) {
      throw new Error(`SecurityError: Access to "${objName}.${propName}" is denied in the credential-free WASM sandbox`)
    }
    const target = scope.get(objName)
    if ((typeof target === 'string' || Array.isArray(target)) && propName === 'length') {
      return target.length
    }
    throw new Error(`TypeError: Cannot read property "${propName}" of "${objName}"`)
  }

  // Identifier lookup
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(expr)) {
    if (JS_DENIED_GLOBAL_IDENTIFIERS.has(expr)) {
      throw new Error(`SecurityError: Access to "${expr}" is denied in the credential-free WASM sandbox`)
    }
    if (!scope.has(expr)) {
      throw new Error(`ReferenceError: ${expr} is not defined`)
    }
    return scope.get(expr)
  }

  throw new Error(`SyntaxError: unsupported JavaScript expression "${expr.slice(0, 64)}"`)
}

function executeJsStatements(statements: readonly string[], scope: Map<string, JsValue>, state: JsRuntimeState): void {
  for (const stmt of statements) {
    jsStep(state)
    const trimmed = stmt.trim()
    if (trimmed.length === 0) continue

    // Function declaration: `function name(params) { body }`
    if (trimmed.startsWith('function ')) {
      const headerMatch = /^function\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)\s*\{([\s\S]*)\}$/u.exec(trimmed)
      if (!headerMatch) {
        throw new Error('SyntaxError: malformed function declaration')
      }
      const name = headerMatch[1]!
      const paramsRaw = headerMatch[2]!.trim()
      const params: JsParamDef[] = paramsRaw.length === 0
        ? []
        : splitTopLevelCommas(paramsRaw).map((entry) => {
            const eqIdx = entry.indexOf('=')
            if (eqIdx === -1) {
              return { name: entry.trim(), defaultExpr: null }
            }
            return {
              name: entry.slice(0, eqIdx).trim(),
              defaultExpr: entry.slice(eqIdx + 1).trim(),
            }
          })
      state.functions.set(name, { name, params, body: headerMatch[3]! })
      continue
    }

    // `if (<cond>) <thenStmt>` (single-line or block)
    if (trimmed.startsWith('if') && /^if\s*\(/u.test(trimmed)) {
      const openParen = trimmed.indexOf('(')
      const closeParen = findMatchingDelim(trimmed, openParen, '(', ')')
      if (closeParen === -1) throw new Error('SyntaxError: malformed if condition')
      const condExpr = trimmed.slice(openParen + 1, closeParen)
      const rest = trimmed.slice(closeParen + 1).trim()
      if (evalJsExpression(condExpr, scope, state)) {
        if (rest.startsWith('{') && rest.endsWith('}')) {
          executeJsStatements(splitJsStatements(rest.slice(1, -1)), scope, state)
        }
        else {
          executeJsStatements([rest], scope, state)
        }
      }
      continue
    }

    // `return <expr>`
    if (trimmed === 'return' || /^return\s+/u.test(trimmed)) {
      const valueExpr = trimmed.slice('return'.length).trim()
      const value = valueExpr.length > 0 ? evalJsExpression(valueExpr, scope, state) : undefined
      throw new JsReturnSignal(value)
    }

    // `const|let name = expr`
    const declMatch = /^(?:const|let)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([\s\S]+)$/u.exec(trimmed)
    if (declMatch) {
      const varName = declMatch[1]!
      if (JS_DENIED_GLOBAL_IDENTIFIERS.has(varName)) {
        throw new Error(`SecurityError: Cannot shadow restricted identifier "${varName}"`)
      }
      scope.set(varName, evalJsExpression(declMatch[2]!, scope, state))
      continue
    }

    // Assignment: `name = expr`
    const assignMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([\s\S]+)$/u.exec(trimmed)
    if (assignMatch && !trimmed.includes('===')) {
      const varName = assignMatch[1]!
      if (!scope.has(varName)) {
        throw new Error(`ReferenceError: ${varName} is not defined`)
      }
      scope.set(varName, evalJsExpression(assignMatch[2]!, scope, state))
      continue
    }

    // Expression statement
    evalJsExpression(trimmed, scope, state)
  }
}

export function createJsSandboxReferenceDriver(): WasmSandboxRuntimeDriver {
  return {
    runtime: 'js_sandbox',
    displayName: 'JavaScript (Isolated WASM Worker)',
    supportsStructuredTables: false,
    async execute(request: WasmSandboxDriverExecuteRequest): Promise<WasmSandboxDriverExecuteOutcome> {
      const startedAt = Date.now()
      assertNotAborted(request.signal)
      validateAndCloneWasmSeedFixture('js_sandbox', request.seedFixture, request.resourceLimits)

      const state: JsRuntimeState = {
        functions: new Map(),
        stdoutLines: [],
        stderrLines: [],
        signal: request.signal,
        steps: 0,
        maxSteps: 50_000,
        callDepth: 0,
        maxCallDepth: 64,
      }
      const rootScope = new Map<string, JsValue>()

      try {
        executeJsStatements(splitJsStatements(request.code), rootScope, state)
        const rawStdout = state.stdoutLines.length > 0 ? `${state.stdoutLines.join('\n')}\n` : ''
        const rawStderr = state.stderrLines.length > 0 ? `${state.stderrLines.join('\n')}\n` : ''
        const streams = truncateSandboxOutputStreams(rawStdout, rawStderr, request.resourceLimits.maxOutputBytes)
        return {
          status: streams.truncated ? 'output_truncated' : 'completed',
          stdout: streams.stdout,
          stderr: streams.stderr,
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }
      catch (error) {
        if (isWasmSandboxAbortError(error)) {
          throw error
        }
        const message = error instanceof Error ? error.message : 'JavaScript execution failed'
        const rawStdout = state.stdoutLines.length > 0 ? `${state.stdoutLines.join('\n')}\n` : ''
        const rawStderr = [...state.stderrLines, message].join('\n')
        const streams = truncateSandboxOutputStreams(rawStdout, rawStderr, request.resourceLimits.maxOutputBytes)
        return {
          status: 'runtime_error',
          stdout: streams.stdout,
          stderr: streams.stderr,
          tables: [],
          elapsedMs: Math.min(Date.now() - startedAt, request.resourceLimits.timeoutMs),
        }
      }
    },
  }
}

// ============================================================================
// Pluggable Runtime Adapter Registry
// ============================================================================

export function createWasmSandboxDriverRegistry(
  initialDrivers: readonly WasmSandboxRuntimeDriver[] = [],
): WasmSandboxDriverRegistry {
  const drivers = new Map<WasmSandboxRuntime, WasmSandboxRuntimeDriver>()

  function register(driver: WasmSandboxRuntimeDriver): void {
    if (!WASM_SANDBOX_RUNTIMES.includes(driver.runtime)) {
      throw new LearnInputValidationError(`Unsupported WASM sandbox runtime "${String(driver.runtime)}"`)
    }
    drivers.set(driver.runtime, driver)
  }

  for (const driver of initialDrivers) {
    register(driver)
  }

  return {
    register,
    has(runtime: WasmSandboxRuntime): boolean {
      return drivers.has(runtime)
    },
    get(runtime: WasmSandboxRuntime): WasmSandboxRuntimeDriver {
      const driver = drivers.get(runtime)
      if (!driver) {
        throw new LearnInputValidationError(`No WASM runtime driver registered for "${runtime}"`)
      }
      return driver
    },
    listRuntimes(): readonly WasmSandboxRuntime[] {
      return Object.freeze([...drivers.keys()])
    },
  }
}

export function createDefaultWasmSandboxDriverRegistry(): WasmSandboxDriverRegistry {
  return createWasmSandboxDriverRegistry([
    createPythonPyodideReferenceDriver(),
    createSqliteWasmReferenceDriver(),
    createJsSandboxReferenceDriver(),
  ])
}

// ============================================================================
// In-Process MessageChannel Guest Protocol-Conformance Harness (Zero CDN / CI)
// ============================================================================

export interface InProcessWasmGuestHarnessOptions {
  readonly port: MessagePort
  readonly expectedChannelToken: string
  readonly driverRegistry?: WasmSandboxDriverRegistry
  readonly maxEnvelopeBytes?: number
}

export interface InProcessWasmGuestHarnessHandle {
  dispose(): void
}

/**
 * Attaches a protocol-compliant guest runtime harness to the sandbox side of a
 * real `MessageChannel` (`guestPort`), verifying every inbound `host_to_sandbox`
 * envelope via `verifySandboxMessageEnvelope` + `timingSafeEqualWasmTokens` and
 * emitting verified `sandbox_ready`, `execution_result`, and `execution_fault`
 * envelopes over `guestPort`.
 */
export function attachInProcessWasmGuestProtocolHarness(
  options: InProcessWasmGuestHarnessOptions,
): InProcessWasmGuestHarnessHandle {
  const registry = options.driverRegistry ?? createDefaultWasmSandboxDriverRegistry()
  const maxEnvelopeBytes = options.maxEnvelopeBytes ?? WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  const port = options.port
  const seenRunIds = new Set<string>()

  let activeSession: {
    readonly runId: string
    readonly runtime: WasmSandboxRuntime
    readonly resourceLimits: WasmSandboxResourceLimits
  } | null = null
  let activeAbortController: AbortController | null = null
  let disposed = false

  function postFault(
    runId: string,
    faultCode: WasmSandboxFaultCode,
    message: string,
    workerRecycled: boolean,
  ): void {
    if (disposed) return
    const safeMsg = message.replace(/[\r\n\t]+/gu, ' ').trim().slice(0, 240) || 'Sandbox protocol fault'
    const fault: SandboxExecutionFaultMessage = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'sandbox_to_host',
      type: 'execution_fault',
      runId,
      channelToken: options.expectedChannelToken,
      faultCode,
      message: safeMsg,
      workerRecycled,
      awardsMastery: false,
      graded: false,
      provenanceTier: 'T2',
    }
    port.postMessage(fault)
  }

  async function handleExecuteCode(msg: HostExecuteCodeMessage): Promise<void> {
    if (!activeSession || !timingSafeEqualWasmTokens(msg.runId, activeSession.runId)) {
      postFault(msg.runId, 'protocol_violation', 'Received execute_code before matching init_session', true)
      return
    }

    const session = activeSession
    if (activeAbortController) {
      activeAbortController.abort(createWasmSandboxAbortError())
    }
    const controller = new AbortController()
    activeAbortController = controller

    try {
      const driver = registry.get(session.runtime)
      const outcome = await driver.execute({
        runId: session.runId,
        channelToken: options.expectedChannelToken,
        runtime: session.runtime,
        code: msg.code,
        seedFixture: msg.seedFixture,
        resourceLimits: session.resourceLimits,
        signal: controller.signal,
      })

      if (disposed || controller.signal.aborted) {
        return
      }

      if (
        outcome.memoryBytesUsed !== undefined
        && outcome.memoryBytesUsed > session.resourceLimits.memoryLimitBytes
      ) {
        postFault(
          session.runId,
          'memory_limit_exceeded',
          'WASM linear memory cap exceeded and worker was terminated.',
          true,
        )
        return
      }

      const result: SandboxExecutionResultMessage = buildSafeWasmExecutionResult({
        runId: session.runId,
        channelToken: options.expectedChannelToken,
        status: outcome.status,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        tables: outcome.tables,
        elapsedMs: Math.min(Math.max(0, Math.trunc(outcome.elapsedMs)), session.resourceLimits.timeoutMs),
        maxOutputBytes: session.resourceLimits.maxOutputBytes,
        maxEnvelopeBytes,
      })

      if (utf8ByteLength(JSON.stringify(result)) > maxEnvelopeBytes) {
        postFault(session.runId, 'protocol_violation', 'Serialized execution_result exceeded maxEnvelopeBytes', true)
        return
      }

      port.postMessage(result)
    }
    catch (error) {
      if (disposed || isWasmSandboxAbortError(error) || controller.signal.aborted) {
        return
      }
      const message = error instanceof Error ? error.message : 'WASM guest driver crashed'
      postFault(session.runId, 'worker_crashed', message, true)
    }
    finally {
      if (activeAbortController === controller) {
        activeAbortController = null
      }
    }
  }

  function handleMessage(event: MessageEvent): void {
    if (disposed) return

    const raw = event.data as Record<string, unknown> | null
    const candidateRunId = raw && typeof raw === 'object' && typeof raw.runId === 'string'
      ? raw.runId
      : activeSession?.runId

    if (!candidateRunId) {
      return
    }

    // For `init_session`, bind to the new fresh runId only after verifying channelToken in constant time
    const isInitCandidate = raw && typeof raw === 'object' && raw.type === 'init_session'
    const expectedRunId = isInitCandidate ? candidateRunId : (activeSession?.runId ?? candidateRunId)

    let verified: HostToSandboxMessage
    try {
      verified = verifySandboxMessageEnvelope({
        direction: 'host_to_sandbox',
        transport: 'message_port',
        eventOrigin: event.origin ?? '',
        expectedRunId,
        expectedChannelToken: options.expectedChannelToken,
        maxPayloadBytes: maxEnvelopeBytes,
        resourceLimits: activeSession?.resourceLimits,
        payload: event.data,
      })
    }
    catch (error) {
      const msg = error instanceof Error ? error.message : 'Invalid host_to_sandbox envelope'
      if (activeSession) {
        postFault(activeSession.runId, 'protocol_violation', msg, true)
      }
      return
    }

    if (verified.type === 'init_session') {
      if (seenRunIds.has(verified.runId)) {
        postFault(verified.runId, 'protocol_violation', 'Replayed runId rejected in init_session', true)
        return
      }
      seenRunIds.add(verified.runId)
      const initMsg: HostInitSessionMessage = verified
      const validatedLimits = validateWasmSandboxResourceLimits(initMsg.resourceLimits)
      if (!registry.has(initMsg.runtime)) {
        postFault(initMsg.runId, 'runtime_unavailable', `Runtime "${initMsg.runtime}" is unavailable`, true)
        return
      }
      activeSession = {
        runId: initMsg.runId,
        runtime: initMsg.runtime,
        resourceLimits: validatedLimits,
      }
      const ready: SandboxReadyMessage = {
        contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
        direction: 'sandbox_to_host',
        type: 'sandbox_ready',
        runId: initMsg.runId,
        channelToken: options.expectedChannelToken,
        runtime: initMsg.runtime,
      }
      port.postMessage(ready)
      return
    }

    if (verified.type === 'terminate_run') {
      if (activeAbortController) {
        activeAbortController.abort(createWasmSandboxAbortError())
        activeAbortController = null
      }
      activeSession = null
      return
    }

    if (verified.type === 'execute_code') {
      void handleExecuteCode(verified)
    }
  }

  port.onmessage = handleMessage
  if (typeof port.start === 'function') {
    port.start()
  }

  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      if (activeAbortController) {
        activeAbortController.abort(createWasmSandboxAbortError())
        activeAbortController = null
      }
      activeSession = null
      port.onmessage = null
      port.close()
    },
  }
}
