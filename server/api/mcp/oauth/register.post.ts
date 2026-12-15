import { isLearnM3RemoteMcpEnabled } from '../../../../shared/learn-m3-capabilities'
import {
  M3_OAUTH_SCOPES,
  m3OAuthClientRegistrationRequestSchema,
  parseAndValidateOAuthScopes,
} from '../../../../shared/learn-m3-oauth-mcp'
import {
  acquireM3ConcurrencySlot,
  applyM3NoStoreHeaders,
  enforceM3OriginPolicy,
  enforceM3RateLimit,
  extractClientIpKey,
  invokeConvexM3Bridge,
  readBoundedJsonRequestBody,
} from '../../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyM3NoStoreHeaders(event)

  const originCheck = enforceM3OriginPolicy(event)
  if (!originCheck.ok) return originCheck.body

  const rateCheck = enforceM3RateLimit(event, 'oauth_register')
  if (!rateCheck.ok) return rateCheck.body

  const bodyCheck = await readBoundedJsonRequestBody(event)
  if (!bodyCheck.ok) return bodyCheck.body

  const parsed = m3OAuthClientRegistrationRequestSchema.safeParse(bodyCheck.data)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    setResponseStatus(event, 400)
    return {
      error: firstIssue?.path[0] === 'redirect_uris' ? 'invalid_redirect_uri' : 'invalid_client_metadata',
      error_description: firstIssue?.message ?? 'Invalid OAuth client registration metadata',
    }
  }

  const parsedScopes = parsed.data.scope !== undefined
    ? parseAndValidateOAuthScopes(parsed.data.scope)
    : { ok: true as const, scopes: [...M3_OAUTH_SCOPES] }
  if (!parsedScopes.ok) {
    setResponseStatus(event, 400)
    return {
      error: 'invalid_scope',
      error_description: parsedScopes.error,
    }
  }

  const slot = acquireM3ConcurrencySlot(event, extractClientIpKey(event))
  if (!slot.ok) return slot.body

  try {
    const bridgeResult = await invokeConvexM3Bridge(event, {
      operation: 'oauth_register',
      profile: parsed.data.profile,
      displayName: parsed.data.client_name,
      redirectUris: parsed.data.redirect_uris,
      allowedScopes: parsedScopes.scopes,
    })
    return bridgeResult.body
  }
  finally {
    slot.release()
  }
})
