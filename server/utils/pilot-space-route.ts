import type { H3Event } from 'h3'
import { isPilotGenerationError, PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'

export function definePilotRoute<T>(handler: (event: H3Event) => T) {
  return defineEventHandler(async (event) => {
    try { return await handler(event) }
    catch (error) {
      if (isPilotGenerationError(error)) throw createError({ statusCode: 403, message: 'Content is unavailable.', data: { code: PILOT_GENERATION_OFF } })
      throw error
    }
  })
}
