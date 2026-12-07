import type { ConvexHttpClient } from 'convex/browser'
import { api } from '../../convex/_generated/api'
import type { TableNames } from '../../convex/_generated/dataModel'
import type { H3Event } from 'h3'
import { isPilotGenerationError, PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'
import { isLearnTeachingUnavailableError, LEARN_TEACHING_UNAVAILABLE } from '../../shared/learn-v2-teaching-route-error'

export function definePilotRoute<T>(handler: (event: H3Event) => T) {
  return defineEventHandler(async (event) => {
    try { return await handler(event) }
    catch (error) {
      if (isPilotGenerationError(error)) throw createError({ statusCode: 403, message: 'Content is unavailable.', data: { code: PILOT_GENERATION_OFF } })
      if (isLearnTeachingUnavailableError(error)) throw createError({ statusCode: 403, message: 'Content is unavailable.', data: { code: LEARN_TEACHING_UNAVAILABLE } })
      throw error
    }
  })
}

export function createPilotInputGuard(client: ConvexHttpClient, inputs: Partial<Record<TableNames, string | readonly string[]>>) {
  const targets = Object.entries(inputs).flatMap(([table, value]) =>
    (Array.isArray(value) ? value : [value]).filter((id): id is string => typeof id === 'string').map(id => ({ table, id })))
  let checked: Promise<null> | undefined
  return async (): Promise<undefined> => {
    if (targets.length) await (checked ??= client.query(api.learnV2PilotSpaces.assertRouteTarget, { references: [], targets }))
    return undefined
  }
}
