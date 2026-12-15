import { api } from '../../../../convex/_generated/api'
import { isLearnM3RemoteMcpEnabled } from '../../../../shared/learn-m3-capabilities'
import {
  M3_OAUTH_DIGEST_PURPOSES,
  m3OAuthRevokeGrantRequestSchema,
  m3OAuthRevokeTokenRequestSchema,
  sanitizeOAuthLogOrError,
} from '../../../../shared/learn-m3-oauth-mcp'
import { makeConvexClient } from '../../../utils/convex-client'
import {
  acquireM3ConcurrencySlot,
  applyM3NoStoreHeaders,
  computeM3TokenDigestFromEnv,
  enforceM3OriginPolicy,
  enforceM3RateLimit,
  extractClientIpKey,
  invokeConvexM3Bridge,
  readBoundedOAuthFormOrJsonBody,
} from '../../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyM3NoStoreHeaders(event)

  // Pre-screen unapproved origins BEFORE rate-limit & body read, but defer emitting
  // `Access-Control-Allow-Origin` until Path 1 (first-party grant_id) vs Path 2 (RFC 7009 token) is resolved.
  const originPreCheck = enforceM3OriginPolicy(event, { allowSiteOrigin: true, setCorsHeader: false })
  if (!originPreCheck.ok) return originPreCheck.body

  const rateCheck = enforceM3RateLimit(event, 'oauth_revoke')
  if (!rateCheck.ok) return rateCheck.body

  const bodyCheck = await readBoundedOAuthFormOrJsonBody(event)
  if (!bodyCheck.ok) return bodyCheck.body

  const slot = acquireM3ConcurrencySlot(event, extractClientIpKey(event))
  if (!slot.ok) return slot.body

  try {
    // Path 1: Authenticated browser owner revoking a grant by `grant_id` (first-party origin only).
    const parsedGrant = m3OAuthRevokeGrantRequestSchema.safeParse(bodyCheck.data)
    if (parsedGrant.success) {
      const firstPartyOriginCheck = enforceM3OriginPolicy(event, { allowSiteOrigin: true, firstPartyOnly: true })
      if (!firstPartyOriginCheck.ok) return firstPartyOriginCheck.body

      const convexToken = event.context.convexToken as string | undefined
      if (!convexToken) {
        setResponseStatus(event, 401)
        return {
          error: 'login_required',
          error_description: 'Authenticated session is required to revoke a grant by ID',
        }
      }
      const client = makeConvexClient(event)
      if (!client) {
        setResponseStatus(event, 503)
        return {
          error: 'server_error',
          error_description: 'Revocation backend unavailable',
        }
      }
      try {
        const result = await client.mutation(api.learnM3OAuth.revokeHarnessOAuthGrant, {
          grantId: parsedGrant.data.grant_id,
          ...(parsedGrant.data.reason !== undefined ? { reason: parsedGrant.data.reason } : {}),
        })
        setResponseStatus(event, 200)
        return result
      }
      catch (error) {
        const sanitized = sanitizeOAuthLogOrError(error instanceof Error ? error.message : 'Grant revocation failed')
        const status = /Learn V2 access denied|access denied/i.test(sanitized) ? 403 : 400
        setResponseStatus(event, status)
        return {
          error: status === 403 ? 'access_denied' : 'invalid_request',
          error_description: sanitized,
        }
      }
    }

    // Path 2: RFC 7009 OAuth token revocation (`token` + `client_id`), digest-only over internal bridge.
    const tokenOriginCheck = enforceM3OriginPolicy(event, { allowSiteOrigin: true })
    if (!tokenOriginCheck.ok) return tokenOriginCheck.body

    const parsedToken = m3OAuthRevokeTokenRequestSchema.safeParse(bodyCheck.data)
    if (!parsedToken.success) {
      setResponseStatus(event, 400)
      return {
        error: 'invalid_request',
        error_description: parsedToken.error.issues[0]?.message ?? 'Invalid revocation payload',
      }
    }

    // RFC 7009 §2.1: honor `token_type_hint` first, then extend lookup to the fallback token type.
    const digestPurposes = parsedToken.data.token_type_hint === 'refresh_token'
      ? [M3_OAUTH_DIGEST_PURPOSES.refreshToken, M3_OAUTH_DIGEST_PURPOSES.accessToken] as const
      : [M3_OAUTH_DIGEST_PURPOSES.accessToken, M3_OAUTH_DIGEST_PURPOSES.refreshToken] as const

    const tokenDigests: string[] = []
    for (const purpose of digestPurposes) {
      const digestResult = await computeM3TokenDigestFromEnv(purpose, parsedToken.data.token)
      if (!digestResult.ok) {
        setResponseStatus(event, digestResult.status)
        return digestResult.body
      }
      tokenDigests.push(digestResult.digest)
    }

    const bridgeResult = await invokeConvexM3Bridge(event, {
      operation: 'oauth_revoke_token',
      tokenDigests,
      clientId: parsedToken.data.client_id,
    })
    return bridgeResult.body
  }
  finally {
    slot.release()
  }
})
