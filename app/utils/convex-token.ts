export type ConvexTokenClaims = { subject: string, expiresAt: number }

export function convexTokenClaims(token: string | null | undefined): ConvexTokenClaims | null {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some(part => !part)) return null
  try {
    const part = parts[1]!
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    const { sub, exp } = JSON.parse(json) as { sub?: unknown, exp?: unknown }
    if (typeof sub !== 'string' || !sub || typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) return null
    const expiresAt = exp * 1000
    return Number.isFinite(expiresAt) ? { subject: sub, expiresAt } : null
  } catch {
    return null
  }
}

export function installedTokenClaims(client: { getAuth?: () => { token?: string } | undefined } | null | undefined): ConvexTokenClaims | null {
  return convexTokenClaims(client?.getAuth?.()?.token)
}
