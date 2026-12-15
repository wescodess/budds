import { isLearnM3RemoteMcpEnabled } from '../../../../shared/learn-m3-capabilities'
import {
  M3_OAUTH_DIGEST_PURPOSES,
  m3OAuthTokenRequestSchema,
  parseAndValidateOAuthScopes,
} from '../../../../shared/learn-m3-oauth-mcp'
import {
  acquireM3ConcurrencySlot,
  applyM3NoStoreHeaders,
  computeM3TokenDigestFromEnv,
  enforceM3KeyRateLimit,
  enforceM3OriginPolicy,
  enforceM3RateLimit,
  invokeConvexM3Bridge,
  readBoundedOAuthFormOrJsonBody,
} from '../../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyM3NoStoreHeaders(event)

  const originCheck = enforceM3OriginPolicy(event)
  if (!originCheck.ok) return originCheck.body

  const ipRateCheck = enforceM3RateLimit(event, 'oauth_token')
  if (!ipRateCheck.ok) return ipRateCheck.body

  const bodyCheck = await readBoundedOAuthFormOrJsonBody(event)
  if (!bodyCheck.ok) return bodyCheck.body

  const parsed = m3OAuthTokenRequestSchema.safeParse(bodyCheck.data)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const pathHead = firstIssue?.path[0]
    const errorCode = pathHead === 'resource'
      ? 'invalid_target'
      : pathHead === 'code_verifier'
        ? 'invalid_grant'
        : 'invalid_request'
    setResponseStatus(event, 400)
    return {
      error: errorCode,
      error_description: firstIssue?.message ?? 'Invalid OAuth token request',
    }
  }

  const clientRateCheck = enforceM3KeyRateLimit(event, 'oauth_token', parsed.data.client_id)
  if (!clientRateCheck.ok) return clientRateCheck.body

  let requestedScopes: string[] | undefined
  if (parsed.data.scope !== undefined) {
    const parsedScopes = parseAndValidateOAuthScopes(parsed.data.scope)
    if (!parsedScopes.ok) {
      setResponseStatus(event, 400)
      return {
        error: 'invalid_scope',
        error_description: parsedScopes.error,
      }
    }
    requestedScopes = parsedScopes.scopes
  }

  const slot = acquireM3ConcurrencySlot(event, `client:${parsed.data.client_id}`)
  if (!slot.ok) return slot.body

  try {
    if (parsed.data.grant_type === 'authorization_code') {
      const digestResult = await computeM3TokenDigestFromEnv(M3_OAUTH_DIGEST_PURPOSES.authCode, parsed.data.code)
      if (!digestResult.ok) {
        setResponseStatus(event, digestResult.status)
        return digestResult.body
      }

      const bridgeResult = await invokeConvexM3Bridge(event, {
        operation: 'oauth_token_exchange',
        codeDigest: digestResult.digest,
        codeVerifier: parsed.data.code_verifier,
        clientId: parsed.data.client_id,
        redirectUri: parsed.data.redirect_uri,
        resource: parsed.data.resource,
        ...(parsed.data.issuer !== undefined ? { issuer: parsed.data.issuer } : {}),
        ...(requestedScopes !== undefined ? { requestedScopes } : {}),
        ...(parsed.data.device_label !== undefined ? { deviceLabel: parsed.data.device_label } : {}),
      })
      return bridgeResult.body
    }

    const digestResult = await computeM3TokenDigestFromEnv(M3_OAUTH_DIGEST_PURPOSES.refreshToken, parsed.data.refresh_token)
    if (!digestResult.ok) {
      setResponseStatus(event, digestResult.status)
      return digestResult.body
    }

    const bridgeResult = await invokeConvexM3Bridge(event, {
      operation: 'oauth_token_refresh',
      refreshTokenDigest: digestResult.digest,
      clientId: parsed.data.client_id,
      resource: parsed.data.resource,
      ...(parsed.data.issuer !== undefined ? { issuer: parsed.data.issuer } : {}),
      ...(requestedScopes !== undefined ? { requestedScopes } : {}),
    })
    return bridgeResult.body
  }
  finally {
    slot.release()
  }
})
