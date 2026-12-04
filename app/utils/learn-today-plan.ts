import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

export const LEARN_PLAN_FALLBACK_ROUTE = '/app/learn?legacy=v2'

export type LearnTodayPlanNotice = { kind: 'capacity' | 'incomplete', route: string }
export type LearnTodayPlanContext = 'check' | 'session' | 'none'

const ORIGIN = 'https://budds.invalid'

export function safeLearnPlanRoute(route: unknown) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) return LEARN_PLAN_FALLBACK_ROUTE
  try {
    const url = new URL(route, ORIGIN)
    if (url.origin !== ORIGIN || url.username || url.password) return LEARN_PLAN_FALLBACK_ROUTE
    if (url.pathname !== '/app/learn' && !url.pathname.startsWith('/app/learn/')) return LEARN_PLAN_FALLBACK_ROUTE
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
