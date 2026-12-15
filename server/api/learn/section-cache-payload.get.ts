import { definePilotRoute } from '../../utils/pilot-space-route'
import { teachingDeliveryValue, needsTeachingDelivery } from '../../utils/teaching-delivery'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { makeConvexClient } from '../../utils/convex-client'

export default definePilotRoute(async (event) => {
  const enabled = needsTeachingDelivery()
  if (enabled) {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
  }

  const query = getQuery(event)
  const sectionId = query.sectionId as string
  if (!sectionId) {
    throw createError({ statusCode: 400, statusMessage: 'sectionId is required' })
  }

  const client = makeConvexClient(event)
  if (!client) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  let scope = {}
  if (query.folderId !== undefined || query.courseId !== undefined) {
    if (typeof query.folderId !== 'string' || typeof query.courseId !== 'string') throw createError({ statusCode: 400, statusMessage: 'Invalid replay scope' })
    scope = { folderId: query.folderId as Id<'folders'>, courseId: query.courseId as Id<'courses'> }
  }
  const payload = enabled ? teachingDeliveryValue(await client.mutation(api.courseSections.getOfflineCachePayloadDelivery, {
    sectionId: sectionId as Id<'courseSections'>, ...scope, idempotencyKey: `section_cache_${crypto.randomUUID()}`,
  })) : await client.query(api.courseSections.getOfflineCachePayload, { sectionId: sectionId as Id<'courseSections'>, ...scope })

  return payload
})
