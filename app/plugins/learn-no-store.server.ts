import { setResponseHeader } from 'h3'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

const LEARN_NO_STORE_ROUTE_RE = /^\/app\/learn(?:\/|$)/i

export default defineNuxtPlugin(() => {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return
  const event = useRequestEvent()
  if (!event) return
  const pathname = (event.path || '').split('?')[0] ?? ''
  if (LEARN_NO_STORE_ROUTE_RE.test(pathname)) {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
  }
})
