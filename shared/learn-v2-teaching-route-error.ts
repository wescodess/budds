export const LEARN_TEACHING_UNAVAILABLE = 'learn_teaching_unavailable'

export function isLearnTeachingUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('data' in error)) return false
  const data = error.data
  return !!data && typeof data === 'object' && 'code' in data && data.code === LEARN_TEACHING_UNAVAILABLE
}
