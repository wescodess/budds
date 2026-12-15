import { api } from '../../../../convex/_generated/api'
import { isLearnM3RemoteMcpEnabled } from '../../../../shared/learn-m3-capabilities'
import {
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_DIGEST_PURPOSES,
  m3OAuthAuthorizeRequestSchema,
  parseAndValidateOAuthScopes,
  sanitizeOAuthLogOrError,
} from '../../../../shared/learn-m3-oauth-mcp'
import { makeConvexClient } from '../../../utils/convex-client'
import {
  acquireM3ConcurrencySlot,
  applyM3NoStoreHeaders,
  buildAuthorizationRedirectUrl,
  computeM3TokenDigestFromEnv,
  enforceM3OriginPolicy,
  enforceM3RateLimit,
  extractClientIpKey,
  readBoundedJsonRequestBody,
  verifyM3OAuthConsentToken,
} from '../../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../../utils/pilot-space-route'

export default definePilotRoute(async (event) => {
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  applyM3NoStoreHeaders(event)

  // Cookie-authenticated browser consent MUST come from first-party Budds origin only.
  const originCheck = enforceM3OriginPolicy(event, { allowSiteOrigin: true, firstPartyOnly: true })
  if (!originCheck.ok) return originCheck.body

  // Require application/json Content-Type to block CORS-simple form/text CSRF submissions.
  const rawContentType = getRequestHeader(event, 'content-type') ?? ''
  const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mediaType !== 'application/json') {
    setResponseStatus(event, 415)
    return {
      error: 'unsupported_media_type',
      error_description: 'Content-Type must be application/json',
    }
  }

  // Browser consent requires an authenticated Better Auth Convex session token.
  const convexToken = event.context.convexToken as string | undefined
  if (!convexToken) {
    setResponseStatus(event, 401)
    return {
      error: 'login_required',
      error_description: 'Authenticated Budds session is required for OAuth consent',
    }
  }
  const client = makeConvexClient(event)
  if (!client) {
    setResponseStatus(event, 503)
    return {
      error: 'server_error',
      error_description: 'Authorization backend unavailable',
    }
  }

  const rateCheck = enforceM3RateLimit(event, 'oauth_authorize')
  if (!rateCheck.ok) return rateCheck.body

  const bodyCheck = await readBoundedJsonRequestBody(event)
  if (!bodyCheck.ok) return bodyCheck.body

  const parsed = m3OAuthAuthorizeRequestSchema.safeParse(bodyCheck.data)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    setResponseStatus(event, 400)
    return {
      error: 'invalid_request',
      error_description: firstIssue?.message ?? 'Invalid OAuth authorization request',
    }
  }

  const parsedScopes = parseAndValidateOAuthScopes(parsed.data.scope)
  if (!parsedScopes.ok) {
    setResponseStatus(event, 400)
    return {
      error: 'invalid_scope',
      error_description: parsedScopes.error,
    }
  }

  // Verify short-lived HMAC-signed consent_token signature, expiry, and exact
  // request-parameter binding BEFORE invoking Convex so tampered/replayed/expired
  // tokens fail closed without touching the database.
  const verifiedConsent = await verifyM3OAuthConsentToken(parsed.data.consent_token, {
    clientId: parsed.data.client_id,
    redirectUri: parsed.data.redirect_uri,
    resource: parsed.data.resource,
    issuer: parsed.data.issuer ?? M3_OAUTH_CANONICAL_ISSUER,
    codeChallenge: parsed.data.code_challenge,
    codeChallengeMethod: parsed.data.code_challenge_method,
    state: parsed.data.state,
    scopes: parsedScopes.scopes,
  })
  if (!verifiedConsent.ok) {
    setResponseStatus(event, verifiedConsent.status)
    return verifiedConsent.body
  }

  // Hash the Better Auth Convex token BEFORE crossing the Convex mutation boundary
  // so raw session JWTs never appear in mutation args/traces and always stay bounded.
  const sessionBindingDigest = await computeM3TokenDigestFromEnv(
    M3_OAUTH_DIGEST_PURPOSES.sessionBinding,
    convexToken,
  )
  if (!sessionBindingDigest.ok) {
    setResponseStatus(event, sessionBindingDigest.status)
    return sessionBindingDigest.body
  }

  const slot = acquireM3ConcurrencySlot(event, extractClientIpKey(event))
  if (!slot.ok) return slot.body

  try {
    const result = await client.mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
      responseType: parsed.data.response_type,
      clientId: parsed.data.client_id,
      redirectUri: parsed.data.redirect_uri,
      resource: parsed.data.resource,
      ...(parsed.data.issuer !== undefined ? { issuer: parsed.data.issuer } : {}),
      codeChallenge: parsed.data.code_challenge,
      codeChallengeMethod: parsed.data.code_challenge_method,
      state: parsed.data.state,
      requestedScopes: parsedScopes.scopes,
      sessionBinding: sessionBindingDigest.digest,
      expectedConsentOwnerDigest: verifiedConsent.payload.ownerDigest,
      ...(parsed.data.device_label !== undefined ? { deviceLabel: parsed.data.device_label } : {}),
    })

    if (!result || result.enabled !== true) {
      throw createError({ statusCode: 404, message: 'Not found' })
    }

    setResponseStatus(event, 200)
    return {
      code: result.authorizationCode,
      state: result.state,
      redirect_uri: result.redirectUri,
      redirect_url: buildAuthorizationRedirectUrl(result.redirectUri, result.authorizationCode, result.state),
      resource: result.resource,
      issuer: result.issuer,
      scope: result.scopes.join(' '),
      expires_in: result.expiresIn,
    }
  }
  catch (error) {
    if (error && typeof error === 'object' && 'statusCode' in error) {
      throw error
    }
    const rawMessage = error instanceof Error ? error.message : 'Authorization consent failed'
    const sanitized = sanitizeOAuthLogOrError(rawMessage)
    const isConsentAccountMismatch = /OAuth consent account mismatch/i.test(sanitized)
    const status = isConsentAccountMismatch || /Learn V2 access denied|Account deletion|subscription is required/i.test(sanitized)
      ? 403
      : /Unknown or inactive|Redirect URI|scopes|state|PKCE|Invalid/i.test(sanitized)
        ? 400
        : 500
    setResponseStatus(event, status)
    return {
      error: status === 403 ? 'access_denied' : status === 400 ? 'invalid_request' : 'server_error',
      error_description: isConsentAccountMismatch
        ? 'Active Budds account does not match the account that initiated authorization. Please restart authorization.'
        : sanitized,
    }
  }
  finally {
    slot.release()
  }
})
