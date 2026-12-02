export const PILOT_GENERATION_OFF = 'pilot_space_generation_off'
export const PILOT_OWNER_LIMIT = 'pilot_owner_limit'

export function isPilotGenerationError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('data' in error)) return false
  const data = error.data
  return !!data && typeof data === 'object' && 'code' in data && data.code === PILOT_GENERATION_OFF
}
