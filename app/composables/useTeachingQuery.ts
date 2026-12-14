import { getFunctionName, makeFunctionReference, type FunctionArgs, type FunctionReference, type FunctionReturnType } from 'convex/server'
import { computed, onScopeDispose, ref, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { normalizeOpenCheckDestination, type OpenCheckDestination } from '#shared/learn-open-check-destination'
import { isTeachingMutationDeniedError } from '#shared/learn-v2-teaching-mutation'
import type { LearnHelpAdmission } from '../../convex/lib/learnV2HelpContract'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'

type Query = FunctionReference<'query'>

export type TeachingReadDenial = 'test_open' | 'disclosure_unknown' | 'unavailable'
export type TeachingReadFailure = {
  reason: TeachingReadDenial | 'error'
  retryable: boolean
  revoked: boolean
  message: string | null
  checkDestination?: OpenCheckDestination | null
}

const DENIALS: readonly TeachingReadDenial[] = ['test_open', 'disclosure_unknown', 'unavailable']
const PAUSED_COPY: Partial<Record<TeachingReadDenial, string>> = {
  test_open: 'This is paused while you have a check open. Finish the check, then come back.',
  disclosure_unknown: 'This isn’t available right now.',
}

export class TeachingReadDeniedError extends Error {
  constructor(
    readonly reason: TeachingReadDenial,
    readonly checkDestination: OpenCheckDestination | null = null,
  ) {
    super('Teaching content is unavailable.')
    this.name = 'TeachingReadDeniedError'
  }
}

export function teachingReadDenial(cause: unknown): TeachingReadDenial | null {
  if (cause instanceof TeachingReadDeniedError || isTeachingMutationDeniedError(cause)) return cause.reason
  type DenialData = { admission?: { status?: unknown, reasonCode?: unknown } }
  const data = (cause as { data?: DenialData & { data?: DenialData } } | null | undefined)?.data
  const admission = data?.admission ?? data?.data?.admission
  if (admission?.status !== 'denied') return null
  return DENIALS.includes(admission.reasonCode as TeachingReadDenial) ? admission.reasonCode as TeachingReadDenial : 'unavailable'
}

function teachingReadCheckDestination(cause: unknown, reason: TeachingReadDenial | 'error'): OpenCheckDestination | null {
  if (reason !== 'test_open') return null
  if (cause instanceof TeachingReadDeniedError) return normalizeOpenCheckDestination(cause.checkDestination)
  type DestinationData = { checkDestination?: unknown }
  const data = (cause as { data?: DestinationData & { data?: DestinationData } } | null | undefined)?.data
  return normalizeOpenCheckDestination(data?.checkDestination ?? data?.data?.checkDestination)
}

export function teachingReadFailure(cause: unknown): TeachingReadFailure | null {
  if (!cause) return null
  const reason = teachingReadDenial(cause) ?? 'error'
  const message = reason === 'error' ? null : PAUSED_COPY[reason] ?? null
  const checkDestination = teachingReadCheckDestination(cause, reason)
  return {
    reason,
    retryable: message === null,
    revoked: reason !== 'error',
    message,
    ...(checkDestination ? { checkDestination } : {}),
  }
}

function withFailure<T extends { error: Ref<Error | null> }>(result: T) {
  return Object.assign(result, { failure: computed(() => teachingReadFailure(result.error.value)) })
}

export type TeachingQueryOptions = Parameters<typeof useConvexQuery>[2] & {
  deepLinkRecovery?: boolean
}

export function useTeachingQuery<Q extends Query>(query: Q, args: MaybeRefOrGetter<FunctionArgs<Q>>, options: TeachingQueryOptions = {}) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || import.meta.server) {
    const baseQuery = options.deepLinkRecovery && import.meta.client
      ? useLearnDeepLinkQuery(query, args, options)
      : useConvexQuery(query, args, options)
    return Object.assign(baseQuery, { failure: computed<TeachingReadFailure | null>(() => null) })
  }
  const client = useConvex()
  const data = shallowRef<FunctionReturnType<Q> | null>(null)
  const error = shallowRef<Error | null>(null)
  const pending = ref(true)
  const status = ref<'idle' | 'pending' | 'success' | 'error'>('pending')
  const delivery = makeFunctionReference<
    'mutation',
    FunctionArgs<Q> & { idempotencyKey: string },
    { admission: LearnHelpAdmission, value: FunctionReturnType<Q> | null, checkDestination?: OpenCheckDestination | null }
  >(`${getFunctionName(query)}Delivery`)
  let stop: (() => void) | undefined
  let generation = 0
  let disposed = false
  const refresh = async () => {
    if (disposed) return
    const current = ++generation
    stop?.()
    stop = undefined
    if (toValue(options.enabled) === false) {
      pending.value = false
      status.value = 'idle'
      data.value = null
      error.value = null
      return
    }
    pending.value = true
    status.value = 'pending'
    data.value = null
    error.value = null
    const input = toValue(args)
    let revision = 0
    const idempotencyKey = `teaching_read_${crypto.randomUUID()}`
    const fail = (cause: unknown) => {
      if (current !== generation) return
      pending.value = false
      status.value = 'error'
      data.value = null
      error.value = cause instanceof Error ? cause : new Error('Teaching content is unavailable.')
    }
    const unsubscribe = client.onUpdate(query, input, value => {
      if (current !== generation) return
      revision++
      data.value = value
      pending.value = false
      status.value = 'success'
      error.value = null
    }, async cause => {
      if (current !== generation) return
      const receiptRevision = ++revision
      if (!String(cause).includes('help_delivery_required')) { fail(cause); return }
      pending.value = true
      status.value = 'pending'
      data.value = null
      error.value = null
      const superseded = () => current !== generation || receiptRevision !== revision
      try {
        const result = await client.mutation(delivery, { ...input, idempotencyKey })
        if (superseded()) return
        if (result.admission.status === 'denied') {
          const destination = result.admission.reasonCode === 'test_open'
            ? normalizeOpenCheckDestination(result.checkDestination)
            : null
          fail(new TeachingReadDeniedError(result.admission.reasonCode, destination))
          return
        }
        data.value = result.value
        pending.value = false
        status.value = 'success'
        error.value = null
      } catch (cause) {
        if (!superseded()) fail(cause)
      }
    })
    if (current !== generation || disposed) unsubscribe()
    else stop = unsubscribe
  }
  watch(() => [JSON.stringify(toValue(args)), toValue(options.enabled)], refresh, { immediate: true, flush: 'sync' })
  onScopeDispose(() => { disposed = true; generation++; stop?.(); stop = undefined })
  return withFailure({ data, error, pending, status, refresh, execute: refresh, clear: () => { generation++; stop?.(); stop = undefined; pending.value = false; status.value = 'idle'; data.value = null; error.value = null } })
}
