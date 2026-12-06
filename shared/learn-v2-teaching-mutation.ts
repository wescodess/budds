export const LEARN_TEACHING_MUTATION_HELP_VERSION = 'learn-v2.help-admission.v1' as const

export type TeachingMutationDenialReason = 'test_open' | 'disclosure_unknown' | 'unavailable'

export type TeachingMutationDenied = {
  admission: {
    version: typeof LEARN_TEACHING_MUTATION_HELP_VERSION
    status: 'denied'
    reasonCode: TeachingMutationDenialReason
  }
  value: null
}

const TEACHING_MUTATION_DENIAL_REASONS: readonly TeachingMutationDenialReason[] = [
  'test_open',
  'disclosure_unknown',
  'unavailable',
]

const TEACHING_MUTATION_DENIAL_MESSAGES: Readonly<Record<TeachingMutationDenialReason, string>> = {
  test_open: 'This is paused while you have a check open. Finish the check, then come back.',
  disclosure_unknown: 'This isn’t available right now.',
  unavailable: 'Teaching content is unavailable.',
}

export class TeachingMutationDeniedError extends Error {
  readonly reason: TeachingMutationDenialReason
  readonly data: { admission: TeachingMutationDenied['admission'] }

  constructor(admission: TeachingMutationDenied['admission']) {
    super(TEACHING_MUTATION_DENIAL_MESSAGES[admission.reasonCode])
    this.name = 'TeachingMutationDeniedError'
    this.reason = admission.reasonCode
    this.data = { admission }
  }
}

export function isTeachingMutationDeniedError(error: unknown): error is TeachingMutationDeniedError {
  return error instanceof TeachingMutationDeniedError
}

export function isTeachingMutationDenied(value: unknown): value is TeachingMutationDenied {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (Object.keys(record).length !== 2 || record.value !== null) return false
  if (!record.admission || typeof record.admission !== 'object' || Array.isArray(record.admission)) return false
  const admission = record.admission as Record<string, unknown>
  return Object.keys(admission).length === 3
    && admission.version === LEARN_TEACHING_MUTATION_HELP_VERSION
    && admission.status === 'denied'
    && typeof admission.reasonCode === 'string'
    && TEACHING_MUTATION_DENIAL_REASONS.includes(admission.reasonCode as TeachingMutationDenialReason)
}

export function unwrapTeachingMutationResult<T>(result: T | TeachingMutationDenied): Exclude<T, TeachingMutationDenied> {
  if (isTeachingMutationDenied(result)) throw new TeachingMutationDeniedError(result.admission)
  return result as Exclude<T, TeachingMutationDenied>
}
