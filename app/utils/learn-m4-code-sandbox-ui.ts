import {
  assertMicroLabStandard20Clean,
  detectMicroLabForbiddenDisclosureKeys,
  isSafeMicroLabText,
} from '#shared/learn-m4-microlabs'
import {
  DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS,
  LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
  MICROLAB_PROVENANCE_LABELS,
  WASM_SANDBOX_RUNTIMES,
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  assertWasmSandboxStandard20Clean,
  projectSafeWasmLabTemplate,
  utf8ByteLength,
  validateWasmLabTemplateEnvelope,
  validateWasmSandboxOrigins,
  type MicroLabProvenanceTier,
  type SafeWasmLabTemplateProjection,
  type SandboxExecutionFaultMessage,
  type SandboxExecutionResultMessage,
  type WasmLabTemplateEnvelope,
  type WasmSandboxFaultCode,
  type WasmSandboxResourceLimits,
  type WasmSandboxRuntime,
  type WasmSeedFixture,
  type WasmStructuredTable,
  type WasmTableCellValue,
} from '#shared/learn-m4-wasm-sandbox'
import type { WasmSandboxHostOptions } from './learn-m4-wasm-host'

export const CODE_SANDBOX_UNGRADED_LABEL = 'Ungraded · does not affect mastery' as const
export const CODE_SANDBOX_DEFAULT_SUBJECT_TITLE = 'Code Sandbox' as const
export const CODE_SANDBOX_NEUTRAL_HEADING = 'Local Browser Code Sandbox' as const
export const CODE_SANDBOX_FOOTER_EXPLORATION_NOTE = 'For exploration only — local code runs do not affect your study checks or mastery.' as const

export type CodeSandboxUiLifecycle =
  | 'disabled'
  | 'suppressed'
  | 'unavailable'
  | 'empty'
  | 'pending_access'
  | 'ready'
  | 'booting'
  | 'running'
  | 'completed'
  | 'fault'
  | 'terminated'

export type CodeSandboxUnavailableReason =
  | 'disclosure_rejected'
  | 'invalid_envelope'

export type CodeSandboxFaultKind =
  | WasmSandboxFaultCode
  | 'envelope_too_large'
  | 'runtime_error'
  | 'execution_fault'

export interface CodeSandboxFaultPresentation {
  readonly code: CodeSandboxFaultKind
  readonly title: string
  readonly detail: string
}

export interface CodeSandboxRuntimeMeta {
  readonly id: WasmSandboxRuntime
  readonly pillLabel: string
  readonly displayName: string
  readonly editorPlaceholder: string
  readonly editorLabel: string
}

export const CODE_SANDBOX_RUNTIME_META: Readonly<Record<WasmSandboxRuntime, CodeSandboxRuntimeMeta>> = Object.freeze({
  python_pyodide: Object.freeze({
    id: 'python_pyodide',
    pillLabel: 'Python (Pyodide)',
    displayName: 'Python (Pyodide WASM)',
    editorPlaceholder: 'Write Python code to run locally in your browser…',
    editorLabel: 'Python (Pyodide) code editor',
  }),
  sqlite_wasm: Object.freeze({
    id: 'sqlite_wasm',
    pillLabel: 'SQLite (WASM)',
    displayName: 'SQLite (WASM)',
    editorPlaceholder: 'Write a SQLite query against the read-only seed tables…',
    editorLabel: 'SQLite (WASM) query editor',
  }),
  js_sandbox: Object.freeze({
    id: 'js_sandbox',
    pillLabel: 'JavaScript',
    displayName: 'JavaScript (Isolated WASM Worker)',
    editorPlaceholder: 'Write JavaScript code to run locally in your browser…',
    editorLabel: 'JavaScript code editor',
  }),
})

export const CODE_SANDBOX_PROVENANCE_BADGE_META = Object.freeze({
  T0: Object.freeze({
    tier: 'T0' as const,
    shortLabel: `T0 · ${MICROLAB_PROVENANCE_LABELS.T0}`,
    dotClass: 'bg-green-700 dark:bg-green-400',
    note: 'Verified against pinned T0 study material in your folder.',
  }),
  T1: Object.freeze({
    tier: 'T1' as const,
    shortLabel: 'T1 · Attributed web source',
    dotClass: 'bg-[var(--learn-attention)]',
    note: `Attributed external reference (${MICROLAB_PROVENANCE_LABELS.T1}).`,
  }),
  T2: Object.freeze({
    tier: 'T2' as const,
    shortLabel: `T2 · ${MICROLAB_PROVENANCE_LABELS.T2}`,
    dotClass: 'bg-muted-foreground',
    note: `Built-in interactive practice sandbox (T2 · ${MICROLAB_PROVENANCE_LABELS.T2}). Intended for ungraded conceptual exploration.`,
  }),
})

const RUNTIME_SET: ReadonlySet<string> = new Set<WasmSandboxRuntime>(WASM_SANDBOX_RUNTIMES)
const PROVENANCE_TIER_SET: ReadonlySet<string> = new Set<MicroLabProvenanceTier>(['T0', 'T1', 'T2'])

const SAFE_PROJECTION_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'labId',
  'objectiveKey',
  'runtime',
  'title',
  'summary',
  'prompt',
  'starterCode',
  'seedFixture',
  'resourceLimits',
  'provenanceTier',
  'provenanceLabel',
  'graded',
  'awardsMastery',
  'rightsDependent',
  'availability',
  'executable',
  'withdrawnSourceCount',
  'suppressionNotice',
  'sourceDependencies',
  'cacheControl',
  'offlineCacheExcluded',
  'offlineCachePolicy',
])

const SENSITIVE_FAULT_PATTERNS: readonly RegExp[] = [
  /\bbearer\s+[a-z0-9._~+/=-]{6,}/iu,
  /\b(?:sk|pk|tok|secret|apikey|api_key|token|password|passwd|cookie|authorization)[_-]?[a-z0-9=:]{4,}/iu,
  /(?:https?|file|ws|wss):\/\/\S+/iu,
  /(?:^|\s)\/(?:Users|home|var|tmp|etc|opt|srv|private)\/\S+/u,
  /[A-Za-z]:\\[^\s]+/u,
  /\b(?:localStorage|sessionStorage|indexedDB|document\.cookie|window\.|globalThis\.)\b/iu,
]

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

function computeOpaqueDigestHex(canonical: string): string {
  let h1 = 0x811C9DC5
  let h2 = 0x9E3779B9
  let h3 = 0x243F6A88
  let h4 = 0xB7E15162
  for (let i = 0; i < canonical.length; i++) {
    const code = canonical.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ (code + ((i & 0xFF) << 1)), 0x85EBCA6B)
    h3 = Math.imul((h3 + code) ^ (h1 >>> 13), 0xC2B2AE35)
    h4 = Math.imul(h4 ^ ((code << 7) ^ (h2 >>> 11) ^ i), 0x27D4EB2D)
  }
  const len = canonical.length
  h1 = Math.imul(h1 ^ len, 0x85EBCA6B) >>> 0
  h2 = Math.imul(h2 ^ (len << 3), 0xC2B2AE35) >>> 0
  h3 = Math.imul(h3 ^ (h1 >>> 16), 0x01000193) >>> 0
  h4 = Math.imul(h4 ^ (h2 >>> 15), 0x27D4EB2D) >>> 0
  return `csfp_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${h3.toString(16).padStart(8, '0')}${h4.toString(16).padStart(8, '0')}`
}

/**
 * Deterministic 128-bit opaque fingerprint over full template content.
 * Retains ZERO raw JSON, prompts, code, seed data, or source URLs.
 */
export function computeCodeSandboxTemplateFingerprint(input: unknown): string {
  const activeAncestors = new WeakSet<object>()

  function canonicalize(value: unknown, depth: number): string {
    if (depth > 28) return '"[depth-limit]"'
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return `"num:${String(value)}"`
      return String(normalizeZero(value))
    }
    if (typeof value === 'string') return JSON.stringify(value)
    if (typeof value !== 'object') return JSON.stringify(String(value))

    if (activeAncestors.has(value)) return '"[circular]"'
    activeAncestors.add(value)
    try {
      if (Array.isArray(value)) {
        return `[${value.map(item => canonicalize(item, depth + 1)).join(',')}]`
      }
      const record = value as Record<string, unknown>
      const keys = Object.keys(record).sort()
      const entries = keys.map(key => `${JSON.stringify(key)}:${canonicalize(record[key], depth + 1)}`)
      return `{${entries.join(',')}}`
    }
    finally {
      activeAncestors.delete(value)
    }
  }

  return computeOpaqueDigestHex(canonicalize(input, 0))
}

export function validateCodeSandboxSubjectTitle(
  value: string | null | undefined,
): { readonly ok: boolean, readonly text: string } {
  if (value === null || value === undefined) {
    return { ok: true, text: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE }
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return { ok: true, text: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE }
  }
  if (!isSafeMicroLabText(trimmed) || detectMicroLabForbiddenDisclosureKeys(trimmed).length > 0) {
    return { ok: false, text: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE }
  }
  try {
    assertWasmSandboxStandard20Clean(trimmed, 'Code sandbox subject title')
  }
  catch {
    return { ok: false, text: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE }
  }
  return { ok: true, text: trimmed }
}

/**
 * Enforces Learn Standard #20 structural isolation across display heading fields
 * (`subjectTitle -> title -> summary -> prompt`), including adjacent pairs and
 * full concatenation, BEFORE canonical withdrawal suppression runs.
 */
export function assertCombinedCodeSandboxHeadingClean(
  parts: readonly (string | null | undefined)[],
  label = 'Code sandbox display heading boundary',
): void {
  const present = parts
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map(entry => entry.trim())

  for (const part of present) {
    assertMicroLabStandard20Clean(part, label)
    assertWasmSandboxStandard20Clean(part, label)
  }

  if (present.length > 1) {
    const joinedSpaced = present.join(' ')
    const joinedCompact = present.join('')
    assertMicroLabStandard20Clean(joinedSpaced, `${label} (combined spaced)`)
    assertWasmSandboxStandard20Clean(joinedSpaced, `${label} (combined spaced)`)
    assertMicroLabStandard20Clean(joinedCompact, `${label} (combined compact)`)
    assertWasmSandboxStandard20Clean(joinedCompact, `${label} (combined compact)`)

    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const pairSpaced = `${present[i]!} ${present[j]!}`
        const pairCompact = `${present[i]!}${present[j]!}`
        assertMicroLabStandard20Clean(pairSpaced, `${label} (pair ${i}-${j})`)
        assertWasmSandboxStandard20Clean(pairSpaced, `${label} (pair ${i}-${j})`)
        assertMicroLabStandard20Clean(pairCompact, `${label} (compact pair ${i}-${j})`)
        assertWasmSandboxStandard20Clean(pairCompact, `${label} (compact pair ${i}-${j})`)

        for (let k = j + 1; k < present.length; k++) {
          const tripleSpaced = `${present[i]!} ${present[j]!} ${present[k]!}`
          const tripleCompact = `${present[i]!}${present[j]!}${present[k]!}`
          assertMicroLabStandard20Clean(tripleSpaced, `${label} (triple ${i}-${j}-${k})`)
          assertWasmSandboxStandard20Clean(tripleSpaced, `${label} (triple ${i}-${j}-${k})`)
          assertMicroLabStandard20Clean(tripleCompact, `${label} (compact triple ${i}-${j}-${k})`)
          assertWasmSandboxStandard20Clean(tripleCompact, `${label} (compact triple ${i}-${j}-${k})`)
        }
      }
    }
  }
}

export interface CodeSandboxTemplateGateResult {
  readonly status: 'disabled' | 'empty' | 'unavailable' | 'suppressed' | 'available'
  readonly safeSubjectTitle: string
  readonly opaqueFingerprint: string
  readonly unavailableReason: CodeSandboxUnavailableReason | null
  readonly unavailableMessage: string | null
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sandboxTemplate: WasmLabTemplateEnvelope | null
  readonly projection: SafeWasmLabTemplateProjection | null
}

export const DISABLED_CODE_SANDBOX_GATE: CodeSandboxTemplateGateResult = Object.freeze({
  status: 'disabled',
  safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
  opaqueFingerprint: '',
  unavailableReason: null,
  unavailableMessage: null,
  withdrawnSourceCount: 0,
  suppressionNotice: null,
  sandboxTemplate: null,
  projection: null,
})

function tryValidatePreProjectedSuppressedDto(
  raw: Record<string, unknown>,
  safeSubjectTitle: string,
): { readonly ok: boolean, readonly disclosed: boolean, readonly withdrawnSourceCount: number } {
  if (raw.availability !== 'source_withdrawn_suppressed' && raw.executable !== false) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }

  for (const key of Object.keys(raw)) {
    if (!SAFE_PROJECTION_ALLOWED_KEYS.has(key)) {
      return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
    }
  }
  if (raw.contractVersion !== LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }
  if (raw.graded !== false || raw.awardsMastery !== false) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }
  if (typeof raw.labId !== 'string' || raw.labId.trim().length === 0 || !isSafeMicroLabText(raw.labId)) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }
  if (typeof raw.objectiveKey !== 'string' || raw.objectiveKey.trim().length === 0 || !isSafeMicroLabText(raw.objectiveKey)) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }
  if (typeof raw.runtime !== 'string' || !RUNTIME_SET.has(raw.runtime)) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }
  if (typeof raw.title !== 'string' || raw.title.trim().length < 3 || !isSafeMicroLabText(raw.title)) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }
  if (typeof raw.provenanceTier !== 'string' || !PROVENANCE_TIER_SET.has(raw.provenanceTier)) {
    return { ok: false, disclosed: false, withdrawnSourceCount: 0 }
  }

  // Enforce combined heading boundary BEFORE allowing suppressed status.
  try {
    assertCombinedCodeSandboxHeadingClean(
      [
        safeSubjectTitle,
        raw.title,
        typeof raw.summary === 'string' ? raw.summary : null,
        typeof raw.prompt === 'string' ? raw.prompt : null,
      ],
      'Suppressed code sandbox display heading boundary',
    )
  }
  catch {
    return { ok: false, disclosed: true, withdrawnSourceCount: 0 }
  }

  const rawCount = typeof raw.withdrawnSourceCount === 'number'
    && Number.isInteger(raw.withdrawnSourceCount)
    && raw.withdrawnSourceCount > 0
    ? raw.withdrawnSourceCount
    : 1

  return { ok: true, disclosed: false, withdrawnSourceCount: rawCount }
}

/**
 * Pure fail-closed template gate enforcing:
 * 1. `subjectTitle` Learn Standard #20 validation.
 * 2. Full template Learn Standard #20 scan BEFORE schema parsing or suppression.
 * 3. Display-order combined heading `#20` boundary (`subjectTitle -> title -> summary -> prompt`)
 *    strictly BEFORE canonical rights-withdrawal suppression.
 * 4. Canonical rights-withdrawal suppression returning ZERO source-derived projection data.
 * 5. Opaque 128-bit fingerprint (`csfp_*`) with zero raw JSON retained.
 */
export function evaluateCodeSandboxTemplateGate(
  rawTemplate: unknown,
  rawWithdrawn?: ReadonlySet<string> | ReadonlyArray<string> | null,
  rawSubjectTitle?: string | null,
): CodeSandboxTemplateGateResult {
  const subjectCheck = validateCodeSandboxSubjectTitle(rawSubjectTitle)
  if (!subjectCheck.ok) {
    return {
      status: 'unavailable',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: 'disclosure_rejected',
      unavailableMessage: 'This code sandbox could not be verified for safe display and has been withheld.',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  if (rawTemplate === null || rawTemplate === undefined) {
    return {
      status: 'empty',
      safeSubjectTitle: subjectCheck.text,
      opaqueFingerprint: '',
      unavailableReason: null,
      unavailableMessage: null,
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  // 1. Scan raw payload for Learn Standard #20 BEFORE schema parsing or suppression.
  try {
    assertMicroLabStandard20Clean(rawTemplate, 'Code sandbox template')
    assertWasmSandboxStandard20Clean(rawTemplate, 'Code sandbox template')
  }
  catch {
    return {
      status: 'unavailable',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: 'disclosure_rejected',
      unavailableMessage: 'This code sandbox could not be verified for safe display and has been withheld.',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  if (!isPlainRecord(rawTemplate)) {
    return {
      status: 'unavailable',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: 'invalid_envelope',
      unavailableMessage: 'This code sandbox envelope is malformed and has been withheld.',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  // 2. Check pre-projected suppressed DTO path (strip any stale/polluted fields).
  if ('availability' in rawTemplate || 'executable' in rawTemplate) {
    const dtoCheck = tryValidatePreProjectedSuppressedDto(rawTemplate, subjectCheck.text)
    if (dtoCheck.disclosed) {
      return {
        status: 'unavailable',
        safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
        opaqueFingerprint: '',
        unavailableReason: 'disclosure_rejected',
        unavailableMessage: 'This code sandbox could not be verified for safe display and has been withheld.',
        withdrawnSourceCount: 0,
        suppressionNotice: null,
        sandboxTemplate: null,
        projection: null,
      }
    }
    if (dtoCheck.ok) {
      return {
        status: 'suppressed',
        safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
        opaqueFingerprint: '',
        unavailableReason: null,
        unavailableMessage: null,
        withdrawnSourceCount: dtoCheck.withdrawnSourceCount,
        suppressionNotice: WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
        sandboxTemplate: null,
        projection: null,
      }
    }
  }

  // 3. Validate canonical WasmLabTemplateEnvelope strictly.
  let validatedEnvelope: WasmLabTemplateEnvelope
  try {
    validatedEnvelope = validateWasmLabTemplateEnvelope(rawTemplate)
  }
  catch {
    return {
      status: 'unavailable',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: 'invalid_envelope',
      unavailableMessage: 'This code sandbox envelope could not be verified and has been withheld.',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  // 4. Display-order combined Learn Standard #20 boundary check (subjectTitle -> title -> summary -> prompt)
  //    MUST run strictly BEFORE canonical rights-withdrawal suppression.
  try {
    assertCombinedCodeSandboxHeadingClean(
      [
        subjectCheck.text,
        validatedEnvelope.title,
        validatedEnvelope.summary,
        validatedEnvelope.prompt,
      ],
      'Code sandbox display heading boundary',
    )
  }
  catch {
    return {
      status: 'unavailable',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: 'disclosure_rejected',
      unavailableMessage: 'This code sandbox could not be verified for safe display and has been withheld.',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  // 5. Canonical rights-withdrawal check via shared projection engine.
  let safeProjection: SafeWasmLabTemplateProjection
  try {
    safeProjection = projectSafeWasmLabTemplate(validatedEnvelope, rawWithdrawn ?? undefined)
  }
  catch {
    return {
      status: 'unavailable',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: 'invalid_envelope',
      unavailableMessage: 'This code sandbox could not be projected safely and has been withheld.',
      withdrawnSourceCount: 0,
      suppressionNotice: null,
      sandboxTemplate: null,
      projection: null,
    }
  }

  if (safeProjection.availability === 'source_withdrawn_suppressed' || !safeProjection.executable) {
    return {
      status: 'suppressed',
      safeSubjectTitle: CODE_SANDBOX_DEFAULT_SUBJECT_TITLE,
      opaqueFingerprint: '',
      unavailableReason: null,
      unavailableMessage: null,
      withdrawnSourceCount: Math.max(1, safeProjection.withdrawnSourceCount),
      suppressionNotice: WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
      // Pass null so zero raw withdrawn template or canonical JSON is retained in gateResult
      // or useLearnM4WasmSandbox's watcher cache while still synchronously triggering teardown.
      sandboxTemplate: null,
      projection: null,
    }
  }

  return {
    status: 'available',
    safeSubjectTitle: subjectCheck.text,
    opaqueFingerprint: computeCodeSandboxTemplateFingerprint(safeProjection),
    unavailableReason: null,
    unavailableMessage: null,
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sandboxTemplate: validatedEnvelope,
    projection: safeProjection,
  }
}

export function countCodeLines(code: string): number {
  if (code.length === 0) return 0
  return code.split(/\r\n|\r|\n/u).length
}

export function measureCodeUtf8Bytes(code: string): number {
  return utf8ByteLength(code)
}

export function formatMemoryLimitMiB(memoryLimitBytes: number): string {
  const mib = Math.round(memoryLimitBytes / (1024 * 1024))
  return `${mib} MiB`
}

export function formatSandboxTableCell(cell: WasmTableCellValue): string {
  if (cell === null) return 'NULL'
  return String(cell)
}

export function sanitizeCodeSandboxFaultDetail(
  rawMessage: string | null | undefined,
  fallback: string,
): string {
  if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
    return fallback
  }
  let firstLine = rawMessage.split(/[\r\n]/u)[0] ?? ''
  const stackIdx = firstLine.search(/\s+at\s+(?:[A-Za-z0-9_$.<>]+\s+)?\(?[^\s)]+:\d+/u)
  if (stackIdx >= 0) {
    firstLine = firstLine.slice(0, stackIdx)
  }
  const normalized = firstLine
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (normalized.length === 0) {
    return fallback
  }
  for (const pattern of SENSITIVE_FAULT_PATTERNS) {
    if (pattern.test(normalized)) {
      return fallback
    }
  }
  if (detectMicroLabForbiddenDisclosureKeys(normalized).length > 0) {
    return fallback
  }
  return normalized.length > 200 ? `${normalized.slice(0, 197).trimEnd()}…` : normalized
}

export function resolveCodeSandboxFaultPresentation(params: {
  readonly isFaulted: boolean
  readonly lastFault: SandboxExecutionFaultMessage | null
  readonly lastResult: SandboxExecutionResultMessage | null
  readonly errorMessage: string | null
  readonly resourceLimits?: WasmSandboxResourceLimits | null
}): CodeSandboxFaultPresentation | null {
  if (!params.isFaulted) return null

  const limits = params.resourceLimits ?? DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS
  const timeoutLabel = limits.timeoutMs.toLocaleString('en-US')
  const memoryLabel = formatMemoryLimitMiB(limits.memoryLimitBytes)
  const rawMessage = params.lastFault?.message ?? params.errorMessage ?? params.lastResult?.stderr ?? ''
  const lowerMsg = rawMessage.toLowerCase()

  if (lowerMsg.includes('maxenvelopebytes') || lowerMsg.includes('envelope') && lowerMsg.includes('exceed')) {
    return {
      code: 'envelope_too_large',
      title: 'Execution stopped — sandbox payload size limit exceeded',
      detail: 'The code or output message exceeded the local sandbox envelope size cap. Reset to starter code or reduce output size and try again.',
    }
  }

  const faultCode = params.lastFault?.faultCode
  const resultStatus = params.lastResult?.status

  if (faultCode === 'timeout' || resultStatus === 'timeout') {
    return {
      code: 'timeout',
      title: `Execution stopped at ${timeoutLabel} ms time limit`,
      detail: 'The disposable local worker was terminated and recycled so your browser tab stays responsive. Simplify loops or reset to starter code to retry.',
    }
  }

  if (faultCode === 'memory_limit_exceeded' || resultStatus === 'memory_limit_exceeded') {
    return {
      code: 'memory_limit_exceeded',
      title: `Execution stopped at ${memoryLabel} memory limit`,
      detail: 'The isolated local worker exceeded its memory cap and was recycled cleanly. Reduce data volume or reset to starter code to retry.',
    }
  }

  if (faultCode === 'protocol_violation') {
    return {
      code: 'protocol_violation',
      title: 'Sandbox channel reset after a protocol check failed',
      detail: 'The isolated worker was terminated for safety because a message did not match the sandbox boundary contract. Reset and retry to start a clean worker.',
    }
  }

  if (faultCode === 'worker_crashed') {
    return {
      code: 'worker_crashed',
      title: 'Local sandbox worker stopped unexpectedly',
      detail: 'The disposable browser worker closed unexpectedly and has been recycled cleanly. Reset and retry to run again.',
    }
  }

  if (faultCode === 'wasm_instantiation_failed') {
    return {
      code: 'wasm_instantiation_failed',
      title: 'Could not start the local WebAssembly runtime',
      detail: 'The browser could not initialize the local WebAssembly worker. Reset and retry, or continue your study session without the sandbox.',
    }
  }

  if (faultCode === 'runtime_unavailable') {
    return {
      code: 'runtime_unavailable',
      title: 'Local sandbox runtime is currently unavailable',
      detail: 'This local browser runtime is not available right now. Your reading notes and study checks remain unaffected.',
    }
  }

  if (resultStatus === 'runtime_error') {
    return {
      code: 'runtime_error',
      title: 'Code stopped with a runtime error',
      detail: sanitizeCodeSandboxFaultDetail(
        params.lastResult?.stderr || params.errorMessage,
        'Review the error output below, adjust your code, or reset to starter code to retry.',
      ),
    }
  }

  return {
    code: 'execution_fault',
    title: 'Local code execution could not complete',
    detail: sanitizeCodeSandboxFaultDetail(
      rawMessage,
      'The isolated local worker stopped before finishing. Reset and retry to start a clean run.',
    ),
  }
}

export interface CodeSandboxTranscriptSnapshot {
  readonly runtimeDisplayName: string
  readonly prompt: string
  readonly codeLineCount: number
  readonly codeByteLength: number
  readonly maxCodeInputBytes: number
  readonly seedSummaryLines: readonly string[]
  readonly executionSummary: string
  readonly outputExcerpt: string
}

export function buildCodeSandboxAccessibleTranscript(params: {
  readonly runtime: WasmSandboxRuntime
  readonly prompt: string
  readonly code: string
  readonly maxCodeInputBytes: number
  readonly seedFixture: WasmSeedFixture | null
  readonly lifecycle: CodeSandboxUiLifecycle
  readonly stdout: string
  readonly stderr: string
  readonly tables: readonly WasmStructuredTable[]
  readonly truncated: boolean
  readonly elapsedMs: number | null
  readonly fault: CodeSandboxFaultPresentation | null
}): CodeSandboxTranscriptSnapshot {
  const runtimeMeta = CODE_SANDBOX_RUNTIME_META[params.runtime]
  const seedSummaryLines: string[] = []
  if (params.seedFixture?.tables) {
    for (const table of params.seedFixture.tables) {
      seedSummaryLines.push(
        `Read-only table "${table.name}": ${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'}, columns (${table.columns.join(', ')}).`,
      )
    }
  }
  if (params.seedFixture?.files) {
    for (const file of params.seedFixture.files) {
      seedSummaryLines.push(
        `Read-only file "${file.filename}": ${measureCodeUtf8Bytes(file.content).toLocaleString('en-US')} bytes.`,
      )
    }
  }

  let executionSummary: string
  if (params.lifecycle === 'pending_access') {
    executionSummary = 'Workspace access check is pending; execution controls are disabled.'
  }
  else if (params.lifecycle === 'booting' || params.lifecycle === 'running') {
    executionSummary = `Running locally in ${runtimeMeta.displayName} with zero network access.`
  }
  else if (params.fault) {
    executionSummary = `${params.fault.title}. ${params.fault.detail}`
  }
  else if (params.lifecycle === 'terminated') {
    executionSummary = 'Execution cancelled by learner; local worker terminated cleanly.'
  }
  else if (params.lifecycle === 'completed') {
    const timePart = params.elapsedMs !== null ? ` in ${params.elapsedMs} ms` : ''
    const tablePart = params.tables.length > 0
      ? ` Returned ${params.tables.length} structured ${params.tables.length === 1 ? 'table' : 'tables'}.`
      : ''
    const truncPart = params.truncated ? ' Output was truncated at the bounded byte cap.' : ''
    executionSummary = `Completed locally${timePart} with zero network requests.${tablePart}${truncPart}`
  }
  else {
    executionSummary = 'No run executed yet. Activate Run to execute code locally.'
  }

  const outputParts: string[] = []
  if (params.tables.length > 0) {
    for (const table of params.tables) {
      const header = `Table ${table.name} (${table.columns.join(' | ')}):`
      const rows = table.rows.length === 0
        ? ['(0 rows)']
        : table.rows.slice(0, 10).map(row => row.map(formatSandboxTableCell).join(' | '))
      const more = table.rows.length > 10 ? [`… (${table.rows.length - 10} more rows)`] : []
      outputParts.push([header, ...rows, ...more].join('\n'))
    }
  }
  if (params.stdout.length > 0) {
    outputParts.push(`stdout:\n${params.stdout}`)
  }
  if (params.stderr.length > 0) {
    outputParts.push(`stderr:\n${params.stderr}`)
  }

  return {
    runtimeDisplayName: runtimeMeta.displayName,
    prompt: params.prompt,
    codeLineCount: countCodeLines(params.code),
    codeByteLength: measureCodeUtf8Bytes(params.code),
    maxCodeInputBytes: params.maxCodeInputBytes,
    seedSummaryLines,
    executionSummary,
    outputExcerpt: outputParts.join('\n\n'),
  }
}

/**
 * Resolves a valid credential-free cross-origin host configuration when the
 * caller does not supply an explicit `hostOptions` object.
 */
export function resolveDefaultCodeSandboxHostOptions(): WasmSandboxHostOptions {
  const defaultProduction: WasmSandboxHostOptions = {
    appOrigin: 'https://app.budds.app',
    sandboxOrigin: 'https://sandbox.budds.app',
  }

  if (typeof window === 'undefined' || !window.location?.origin) {
    return defaultProduction
  }

  try {
    const current = new URL(window.location.origin)
    const host = current.hostname.toLowerCase()
    if ((host === 'localhost' || host === '127.0.0.1') && current.port) {
      const parsedPort = Number(current.port)
      const sandboxPort = parsedPort === 4179 ? 4180 : 4179
      const candidate: WasmSandboxHostOptions = {
        appOrigin: current.origin,
        sandboxOrigin: `${current.protocol}//${host}:${sandboxPort}`,
        allowLoopbackDev: true,
      }
      validateWasmSandboxOrigins(candidate)
      return candidate
    }
    if (current.protocol === 'https:' && host !== 'sandbox.budds.app') {
      const candidate: WasmSandboxHostOptions = {
        appOrigin: current.origin,
        sandboxOrigin: 'https://sandbox.budds.app',
      }
      validateWasmSandboxOrigins(candidate)
      return candidate
    }
  }
  catch {
    // Fall back to canonical production cross-origin policy.
  }

  return defaultProduction
}
