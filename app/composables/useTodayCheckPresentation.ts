import type { FunctionReturnType } from 'convex/server'
import type { Ref } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_TODAY_CHECK_POINTER_VERSION } from '#shared/learn-v2-today-check'

type TodayPage = FunctionReturnType<typeof api.learnV2Today.getToday>
type Admission = NonNullable<TodayPage['admittedChecks']>[number]
type Listed = { admission: Admission, admissionCursor?: number }
type Page = { cursor: number, token: object, rows: Admission[], stop: () => void }
type Pending = { token: object, timer: ReturnType<typeof setTimeout> | null }

const MAX_CONTINUATION_PAGES = 8
const RETRY_DELAYS_MS = [1_000, 5_000, 15_000]
const VISIBLE_RATIO = 0.5
const CANVAS_ROW = '[data-testid="learn-v2-check-row-ready"][data-check-reference]'
const NATIVE_ROW = '[data-testid="learn-v2-start"]'

export function todayCheckPresentationEnabled() {
  const { responses, delivery, enrollment } = LEARN_MEASUREMENT_CAPABILITIES
  return responses && delivery && enrollment
}

const presentationKey = ({ admission, admissionCursor }: Listed) =>
  `${admission.assessmentOpportunityId}:${admission.ledgerRevision}:${admissionCursor ?? 0}`

export function useTodayCheckPresentation(options: {
  root: Readonly<Ref<HTMLElement | null>>
  firstPage: () => TodayPage | null | undefined
  nativeSessionId: () => string | null | undefined
}) {
  if (!import.meta.client || !todayCheckPresentationEnabled()
    || typeof IntersectionObserver === 'undefined' || typeof MutationObserver === 'undefined') return
  const client = useConvex()
  const record = useConvexMutation(api.learnV2Today.recordCheckPresentation)
  const { isOnline } = useOnlineStatus()
  const pages = shallowRef<Page[]>([])
  const settled = new Set<string>()
  const attempts = new Map<string, number>()
  const pending = new Map<string, Pending>()
  const observed = new Set<Element>()
  const visible = new Set<Element>()
  let intersection: IntersectionObserver | null = null
  let mutations: MutationObserver | null = null
  let stopped = false

  function truncate(from: number) {
    for (const page of pages.value.slice(from)) page.stop()
    if (pages.value.length > from) pages.value = pages.value.slice(0, from)
  }

  function follow(index: number, after: number, next: number | undefined) {
    if (stopped || next === undefined || next <= after || index >= MAX_CONTINUATION_PAGES) return truncate(index)
    if (pages.value[index]?.cursor === next) return
    truncate(index)
    const token = {}
    pages.value = [...pages.value, { cursor: next, token, rows: [], stop: () => {} }]
    const stop = client.onUpdate(api.learnV2Today.getToday, { pointerVersion: LEARN_TODAY_CHECK_POINTER_VERSION, admissionCursor: next }, (value) => {
      if (pages.value[index]?.token !== token) return
      pages.value = pages.value.map((page, position) => position === index ? { ...page, rows: value.admittedChecks ?? [] } : page)
      follow(index + 1, next, value.admittedChecksContinuation)
    }, () => {
      if (pages.value[index]?.token === token) truncate(index + 1)
    })
    const current = pages.value[index]
    if (current?.token === token) current.stop = stop
    else stop()
  }

  const listed = computed(() => {
    const rows = new Map<string, Listed>()
    const add = (admission: Admission, admissionCursor?: number) => {
      if (!rows.has(admission.reference)) rows.set(admission.reference, admissionCursor ? { admission, admissionCursor } : { admission })
    }
    for (const admission of options.firstPage()?.admittedChecks ?? []) add(admission)
    for (const page of pages.value) for (const admission of page.rows) add(admission, page.cursor)
    return rows
  })

  function resolve(element: Element) {
    if (!element.isConnected) return null
    if (element.matches(CANVAS_ROW)) {
      const row = listed.value.get((element as HTMLElement).dataset.checkReference ?? '')
      return row?.admission.destination.kind === 'canvas' ? row : null
    }
    if (!element.matches(NATIVE_ROW)) return null
    const sessionId = options.nativeSessionId()
    if (!sessionId) return null
    for (const row of listed.value.values()) {
      const { destination } = row.admission
      if (destination.kind === 'today' && destination.studySessionId === sessionId) return row
    }
    return null
  }

  function acknowledgeVisible() {
    if (stopped || !isOnline.value || document.visibilityState !== 'visible') return
    for (const element of visible) {
      const row = resolve(element)
      if (!row) continue
      const key = presentationKey(row)
      if (settled.has(key) || pending.has(key) || (attempts.get(key) ?? 0) > RETRY_DELAYS_MS.length) continue
      void send(row, key)
    }
  }

  async function send(row: Listed, key: string) {
    const token = {}
    pending.set(key, { token, timer: null })
    const status = await record.mutate({
      assessmentOpportunityId: row.admission.assessmentOpportunityId,
      ledgerRevision: row.admission.ledgerRevision,
      ...(row.admissionCursor ? { admissionCursor: row.admissionCursor } : {}),
    }).then(result => result?.status ?? null, () => null)
    if (stopped || pending.get(key)?.token !== token) return
    pending.delete(key)
    if (status === 'disabled') return dispose()
    if (status !== null) {
      settled.add(key)
      attempts.delete(key)
      return
    }
    const attempt = attempts.get(key) ?? 0
    attempts.set(key, attempt + 1)
    const delay = RETRY_DELAYS_MS[attempt]
    if (delay === undefined) return
    const timer = setTimeout(() => {
      if (pending.get(key)?.token === token) pending.delete(key)
      acknowledgeVisible()
    }, delay)
    pending.set(key, { token, timer })
  }

  function cancelRetries() {
    for (const [key, { timer }] of pending) {
      if (!timer) continue
      clearTimeout(timer)
      pending.delete(key)
    }
  }

  function prune() {
    const live = new Set([...listed.value.values()].map(presentationKey))
    for (const key of settled) if (!live.has(key)) settled.delete(key)
    for (const key of attempts.keys()) if (!live.has(key)) attempts.delete(key)
    for (const [key, { timer }] of pending) {
      if (live.has(key)) continue
      if (timer) clearTimeout(timer)
      pending.delete(key)
    }
  }

  function scan() {
    const root = options.root.value
    if (!intersection) return
    const targets = new Set<Element>(root ? root.querySelectorAll(`${CANVAS_ROW}, ${NATIVE_ROW}`) : [])
    for (const element of observed) {
      if (targets.has(element)) continue
      intersection.unobserve(element)
      observed.delete(element)
      visible.delete(element)
    }
    for (const element of targets) {
      if (observed.has(element)) continue
      intersection.observe(element)
      observed.add(element)
    }
    acknowledgeVisible()
  }

  function connect(root: HTMLElement | null) {
    if (!mutations) return
    mutations.disconnect()
    if (root) mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid', 'data-check-reference'] })
    scan()
  }

  function dispose() {
    stopped = true
    truncate(0)
    cancelRetries()
    pending.clear()
    intersection?.disconnect()
    mutations?.disconnect()
    intersection = null
    mutations = null
    observed.clear()
    visible.clear()
    document.removeEventListener('visibilitychange', acknowledgeVisible)
  }

  watch(() => options.firstPage()?.admittedChecksContinuation, next => follow(0, 0, next), { immediate: true })
  watch([listed, () => options.nativeSessionId()], () => {
    prune()
    acknowledgeVisible()
  })
  watch(options.root, connect, { flush: 'post' })
  watch(isOnline, (online) => {
    cancelRetries()
    if (!online) return
    attempts.clear()
    acknowledgeVisible()
  })

  onMounted(() => {
    if (stopped) return
    intersection = new IntersectionObserver((entries) => {
      if (stopped) return
      for (const entry of entries) {
        if (!observed.has(entry.target)) continue
        if (entry.isIntersecting && entry.intersectionRatio >= VISIBLE_RATIO) visible.add(entry.target)
        else visible.delete(entry.target)
      }
      acknowledgeVisible()
    }, { threshold: VISIBLE_RATIO })
    mutations = new MutationObserver(scan)
    connect(options.root.value)
    document.addEventListener('visibilitychange', acknowledgeVisible)
  })

  onScopeDispose(dispose)
}
