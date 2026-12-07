import type { H3Event } from 'h3'
import type { ConvexHttpClient } from 'convex/browser'
import type { FunctionArgs } from 'convex/server'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { LEARN_HELP_ADMISSION_VERSION, helpAdmissionKey, type ScopedHelpAdmission, type LearnHelpReference, type LearnHelpRequest } from '../../convex/lib/learnV2HelpContract'
import { makeConvexClient } from './convex-client'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { isLearnTeachingUnavailableError } from '../../shared/learn-v2-teaching-route-error'

export function assertHelpAdmission(result: ScopedHelpAdmission, ordinaryOnly = false) {
  if (result?.version !== LEARN_HELP_ADMISSION_VERSION) throw createError({ statusCode: 503, message: 'Service unavailable' })
  if (result.status === 'denied') throw createError({ statusCode: 403, message: 'Forbidden', data: result })
  if (result.status !== 'ordinary' && (ordinaryOnly || result.status !== 'authorized')) throw createError({ statusCode: 503, message: 'Service unavailable' })
}

function requestHelpKey(event: H3Event, kind: LearnHelpRequest['kind']) {
  const suppliedKey = getRequestHeader(event, 'idempotency-key')
  if (suppliedKey && suppliedKey.length > 512) throw createError({ statusCode: 400, message: 'Invalid request' })
  return helpAdmissionKey(`nitro:${kind}`, suppliedKey || crypto.randomUUID())
}

type FileChatArgs = FunctionArgs<typeof api.learnV2Assistance.authorizeFileChat>
export function createFileChatHelpGuard(event: H3Event, client: ConvexHttpClient, input: Pick<FileChatArgs, 'fileIds' | 'unboundHistory'>) {
  const key = requestHelpKey(event, 'chat')
  return async (source: Pick<FileChatArgs, 'folderId' | 'frozen' | 'delivery'>) => {
    const { admission, documents } = await client.mutation(api.learnV2Assistance.authorizeFileChat,
      { ...input, ...source, idempotencyKey: await key })
    assertHelpAdmission(admission)
    return documents
  }
}

export function createHelpAdmissionGuard(event: H3Event, input: Pick<LearnHelpRequest, 'kind' | 'scope' | 'ordinaryOnly'> & {
  pilotTarget?: LearnHelpReference, pilotReferences?: LearnHelpReference[], audioSources?: { documentIds?: Id<'documents'>[] },
}, existingClient?: ConvexHttpClient) {
  const { pilotReferences, audioSources, ...request } = input
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const references = [...(pilotReferences ?? input.scope?.references ?? []), ...(input.pilotTarget ? [input.pilotTarget] : [])]
    const client = references.length ? existingClient ?? makeConvexClient(event) : null
    let checked: Promise<null> | undefined
    return async (_delivery = false) => {
      if (!client) return
      try {
        await (checked ??= client.query(api.learnV2PilotSpaces.assertRouteTarget, { references }))
      }
      catch (error) {
        if (isLearnTeachingUnavailableError(error)) {
          throw createError({
            statusCode: 403,
            message: 'Forbidden',
            data: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
          })
        }
        throw error
      }
    }
  }
  const client = existingClient ?? makeConvexClient(event)
  if (!client) throw createError({ statusCode: 500, message: 'Convex client unavailable' })
  const key = requestHelpKey(event, input.kind)
  return async (delivery = false) => {
    const args = {
      version: LEARN_HELP_ADMISSION_VERSION, ...request, ...(!input.scope && pilotReferences?.length ? { pilotReferences } : {}), idempotencyKey: await key,
    } as const
    const result: ScopedHelpAdmission = delivery ? await client.mutation(api.learnV2Assistance.deliverHelp, args)
      : await client.mutation(api.learnV2Assistance.admitHelp, { ...args, ...(audioSources ? { audioSources } : {}) })
    assertHelpAdmission(result, input.ordinaryOnly)
  }
}
