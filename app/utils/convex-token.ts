export type ConvexTokenClaims = { subject: string, expiresAt: number }

export function convexTokenClaims(token: string): ConvexTokenClaims | null {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    const { sub, exp } = JSON.parse(json) as { sub?: unknown, exp?: unknown }
    return typeof sub === 'string' && sub && typeof exp === 'number' ? { subject: sub, expiresAt: exp * 1000 } : null
  } catch {
    return null
  }
}
