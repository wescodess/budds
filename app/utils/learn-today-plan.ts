import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

export const LEARN_PLAN_FALLBACK_ROUTE = '/app/learn?legacy=v2'

export type LearnTodayPlanNotice = { kind: 'capacity' | 'incomplete', route: string }
export type LearnTodayPlanContext = 'check' | 'session' | 'alongside' | 'none'

const ORIGIN = 'https://budds.invalid'
const ENCODED_SEPARATOR = /%(?:2f|5c)/i

function hasUnsafeCharacter(route: string) {
  for (const character of route) {
    const code = character.charCodeAt(0)
    if (code <= 0x1F || code === 0x7F || character === '\\') return true
  }
  return false
}

export function safeLearnPlanRoute(route: unknown) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || hasUnsafeCharacter(route)) return LEARN_PLAN_FALLBACK_ROUTE
  try {
    const url = new URL(route, ORIGIN)
    if (url.origin !== ORIGIN || url.username || url.password) return LEARN_PLAN_FALLBACK_ROUTE
    if (ENCODED_SEPARATOR.test(url.pathname) || url.pathname !== '/app/learn' && !url.pathname.startsWith('/app/learn/')) return LEARN_PLAN_FALLBACK_ROUTE
    return `${url.pathname}${url.search}${url.hash}`
  }
  catch {
    return LEARN_PLAN_FALLBACK_ROUTE
  }
}

export function learnTodayPlanNotice(result: { reason?: unknown, planRoute?: unknown, planIncomplete?: unknown } | null | undefined): LearnTodayPlanNotice | null {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !result) return null
  if (result.reason === 'today_plan_capacity') return { kind: 'capacity', route: safeLearnPlanRoute(result.planRoute) }
  if (result.planIncomplete === true) return { kind: 'incomplete', route: LEARN_PLAN_FALLBACK_ROUTE }
  return null
}
