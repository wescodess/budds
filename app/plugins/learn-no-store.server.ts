import { setResponseHeader } from 'h3'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_PHASE_G_CAPABILITIES } from '#shared/learn-phase-g-capabilities'
import { LEARN_M2_DAILY_LOOP_CAPABILITIES } from '#shared/learn-m2-capabilities'
import { LEARN_M3_HARNESS_CAPABILITIES } from '#shared/learn-m3-capabilities'

const LEARN_NO_STORE_ROUTE_RE = /^\/app\/learn(?:\/|$)/i
const LEARN_HARNESS_SETTINGS_NO_STORE_RE = /^\/app\/settings\/harness(?:\/|$)/i
const APP_PREFIX_RE = /^\/app(?:\/|$)/i

function isAnyM3HarnessCapabilityEnabled(): boolean {
  return Object.values(LEARN_M3_HARNESS_CAPABILITIES).some(Boolean)
}

function isAnyRightsDependentLearnCapabilityEnabled(): boolean {
  return Boolean(
    LEARN_MEASUREMENT_CAPABILITIES.responses
    || Object.values(LEARN_PHASE_G_CAPABILITIES).some(Boolean)
    || Object.values(LEARN_M2_DAILY_LOOP_CAPABILITIES).some(Boolean)
    || isAnyM3HarnessCapabilityEnabled(),
  )
}

function matchesLearnNoStoreRoute(rawPathname: string): boolean {
  const m3Enabled = isAnyM3HarnessCapabilityEnabled()
  if (LEARN_NO_STORE_ROUTE_RE.test(rawPathname)) return true
  if (m3Enabled && LEARN_HARNESS_SETTINGS_NO_STORE_RE.test(rawPathname)) return true
  try {
    const decoded = decodeURIComponent(rawPathname)
    if (LEARN_NO_STORE_ROUTE_RE.test(decoded)) return true
    if (m3Enabled && LEARN_HARNESS_SETTINGS_NO_STORE_RE.test(decoded)) return true
    return false
  } catch {
    // Fail closed for malformed percent-encoded /app/* paths.
    return APP_PREFIX_RE.test(rawPathname)
  }
}

export default defineNuxtPlugin(() => {
  if (!isAnyRightsDependentLearnCapabilityEnabled()) return
  const event = useRequestEvent()
  if (!event) return
  const pathname = (event.path || '').split('?')[0] ?? ''
  if (matchesLearnNoStoreRoute(pathname)) {
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
  }
})
