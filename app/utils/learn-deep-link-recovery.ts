export type LearnDeepLinkRecoveryMode = 'unavailable' | 'error'
export type LearnDeepLinkRouteState = 'loading' | 'ready' | 'paused' | 'unavailable' | 'error'

function collectErrorText(cause: unknown): string {
  if (typeof cause === 'string') return cause
  if (!cause || typeof cause !== 'object') return ''
  const parts: string[] = []
  const record = cause as { name?: unknown, message?: unknown, code?: unknown, data?: unknown }
  if (typeof record.name === 'string') parts.push(record.name)
  if (typeof record.message === 'string') parts.push(record.message)
  if (typeof record.code === 'string') parts.push(record.code)
  if (typeof record.data === 'string') {
    parts.push(record.data)
  } else if (record.data && typeof record.data === 'object') {
    const data = record.data as { message?: unknown, code?: unknown }
    if (typeof data.message === 'string') parts.push(data.message)
    if (typeof data.code === 'string') parts.push(data.code)
  }
  return parts.join('\n')
}

export function isInvalidLearnDeepLinkParam(value: unknown): boolean {
  return typeof value !== 'string' || value.trim().length === 0
}

/**
 * Distinguishes terminal Convex `v.id(...)` argument validation failures
 * (malformed strings, wrong-table IDs such as V1 `courses` IDs on V2 or
 * adaptive routes) from transient transport/server failures.
 */
export function isConvexIdValidationError(cause: unknown): boolean {
  if (!cause) return false
  const text = collectErrorText(cause)
  if (!text) return false

  if (/\bValidator error:\s*Expected ID for table\b/i.test(text)) return true
  if (/\bValidator error:\s*Expected one of id,\s*null\b/i.test(text)) return true
  if (/\bInvalid argument `id`,\s*expected ID\b/i.test(text)) return true
  if (/\bUnable to decode ID\b/i.test(text)) return true
  if (/\bFound ID from table\b[\s\S]*\bdoes not match the table name\b/i.test(text)) return true
  if (/\bExpected ID for table\b/i.test(text)) return true

  if (/\bArgumentValidationError\b/i.test(text)) {
    if (/\bv\.id\s*\(/i.test(text)) return true
    if (/\bdoes not match the table name\b/i.test(text)) return true
    if (/\bPath:\s*\.(?:learningVoidId|studySessionId|threadId)\b/i.test(text)) return true
  }

  return false
}

export function classifyLearnDeepLinkError(cause: unknown): LearnDeepLinkRecoveryMode | null {
  if (!cause) return null
  return isConvexIdValidationError(cause) ? 'unavailable' : 'error'
}

export interface LearnDeepLinkStateInput {
  pending: boolean
  hasRecord: boolean
  error?: unknown
  pauseDenied?: boolean
  invalidParam?: boolean
}

export function resolveLearnDeepLinkState(input: LearnDeepLinkStateInput): LearnDeepLinkRouteState {
  if (input.hasRecord) return 'ready'
  if (input.invalidParam) return 'unavailable'
  if (input.pauseDenied) return 'paused'
  if (input.error) return classifyLearnDeepLinkError(input.error) ?? 'error'
  if (input.pending) return 'loading'
  return 'unavailable'
}
