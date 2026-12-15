import type { H3Event } from 'h3'
import { api } from '../../../../convex/_generated/api'
import { isLearnM3RemoteMcpEnabled } from '../../../../shared/learn-m3-capabilities'
import {
  buildCanonicalRelativeOAuthAuthorizePath,
  buildOAuthErrorRedirectUrl,
  encodeBase64Url,
  isCanonicalOAuthResource,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_CANONICAL_RESOURCE,
  m3OAuthAuthorizeQuerySchema,
  parseAndValidateOAuthScopes,
  sanitizeOAuthLogOrError,
  type M3OAuthScope,
} from '../../../../shared/learn-m3-oauth-mcp'
import { makeConvexClient } from '../../../utils/convex-client'
import {
  acquireM3ConcurrencySlot,
  applyM3NoStoreHeaders,
  enforceM3RateLimit,
  extractClientIpKey,
  issueM3OAuthConsentToken,
} from '../../../utils/m3-mcp-transport'
import { definePilotRoute } from '../../../utils/pilot-space-route'

const MAX_QUERY_STRING_BYTES = 4_096
const MAX_QUERY_PARAM_ENTRIES = 16
const FORBIDDEN_QUERY_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

const SCOPE_DESCRIPTIONS: Readonly<Record<M3OAuthScope, { readonly title: string, readonly detail: string }>> = Object.freeze({
  'budds.learn.read': {
    title: 'Read learning progress and study context',
    detail: 'View active subjects, daily briefing, due FSRS-7 reviews, permitted T0/T1 study excerpts, and weekly schedule previews.',
  },
  'budds.learn.write': {
    title: 'Record practice sessions and explicit updates',
    detail: 'Save session drafts, log hints and misconceptions, submit practice attempts for Budds scoring, and confirm approved schedule or subject updates.',
  },
})

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
}

function serializeSafeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
}

function generateCspNonce(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return encodeBase64Url(bytes)
}

function applyAuthorizeSecurityHeaders(event: H3Event, cspHeader: string): void {
  if (typeof setResponseHeader !== 'function') return
  setResponseHeader(event, 'X-Frame-Options', 'DENY')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
  setResponseHeader(event, 'Content-Security-Policy', cspHeader)
}

function extractStrictQueryObject(event: H3Event):
  | { readonly ok: true, readonly data: Record<string, string> }
  | { readonly ok: false, readonly errorDescription: string } {
  let rawSearch: string
  try {
    const reqUrl = getRequestURL(event)
    rawSearch = reqUrl.search
  }
  catch {
    const rawPath = typeof event.path === 'string' ? event.path : ''
    const queryIndex = rawPath.indexOf('?')
    rawSearch = queryIndex >= 0 ? rawPath.slice(queryIndex) : ''
  }

  if (new TextEncoder().encode(rawSearch).byteLength > MAX_QUERY_STRING_BYTES) {
    return { ok: false, errorDescription: 'Authorization query string exceeds maximum allowed length' }
  }

  const searchParams = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch)
  const record: Record<string, string> = Object.create(null) as Record<string, string>
  let count = 0
  for (const [key, value] of searchParams.entries()) {
    count += 1
    if (count > MAX_QUERY_PARAM_ENTRIES) {
      return { ok: false, errorDescription: 'Too many query parameters in authorization request' }
    }
    if (FORBIDDEN_QUERY_KEYS.has(key)) {
      return { ok: false, errorDescription: 'Forbidden query parameter name' }
    }
    if (Object.hasOwn(record, key)) {
      return { ok: false, errorDescription: `Duplicate query parameter "${key}" is not permitted` }
    }
    record[key] = value
  }
  return { ok: true, data: record }
}

function renderOAuthConsentHtml(input: {
  readonly nonce: string
  readonly clientDisplayName: string
  readonly clientProfile: string
  readonly clientId: string
  readonly redirectUri: string
  readonly resource: string
  readonly scopes: readonly M3OAuthScope[]
  readonly approvePayload: {
    readonly response_type: 'code'
    readonly client_id: string
    readonly redirect_uri: string
    readonly resource: typeof M3_OAUTH_CANONICAL_RESOURCE
    readonly issuer: typeof M3_OAUTH_CANONICAL_ISSUER
    readonly code_challenge: string
    readonly code_challenge_method: 'S256'
    readonly state: string
    readonly scope: string
    readonly consent_approved: true
    readonly consent_token: string
  }
  readonly denyRedirectUrl: string
}): string {
  const redirectDisplay = (() => {
    try {
      const parsed = new URL(input.redirectUri)
      return `${parsed.origin}${parsed.pathname}`
    }
    catch {
      return input.redirectUri
    }
  })()

  const scopeItemsHtml = input.scopes
    .map((scope) => {
      const meta = SCOPE_DESCRIPTIONS[scope]
      return `<li><div class="scope-title">${escapeHtml(meta.title)}</div><div class="scope-meta"><code>${escapeHtml(scope)}</code> — ${escapeHtml(meta.detail)}</div></li>`
    })
    .join('')

  const clientScriptConfig = serializeSafeInlineJson({
    approvePayload: input.approvePayload,
    expectedRedirectUri: input.redirectUri,
    denyRedirectUrl: input.denyRedirectUrl,
  })

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Authorize ${escapeHtml(input.clientDisplayName)} — Budds</title>
  <style nonce="${escapeHtml(input.nonce)}">
    :root {
      --bg: #faf9f6;
      --surface: #ffffff;
      --border: #e5e2db;
      --text: #1c1917;
      --muted: #57534e;
      --accent: #1c1917;
      --accent-fg: #faf9f6;
      --danger: #b91c1c;
      --focus: #2563eb;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #121210;
        --surface: #1b1b18;
        --border: #2e2d28;
        --text: #f5f4f0;
        --muted: #a8a29e;
        --accent: #f5f4f0;
        --accent-fg: #121210;
        --danger: #f87171;
        --focus: #60a5fa;
      }
    }
    * { box-sizing: border-box; }
    html { height: 100%; }
    body {
      margin: 0;
      min-height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
    }
    main {
      width: 100%;
      max-width: 520px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 28px;
    }
    .eyebrow {
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
      margin: 0 0 8px;
    }
    h1 {
      font-size: 22px;
      font-weight: 600;
      margin: 0 0 8px;
    }
    .lead {
      margin: 0 0 20px;
      color: var(--muted);
      font-size: 14px;
    }
    dl {
      margin: 0 0 20px;
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-size: 13px;
    }
    dt {
      color: var(--muted);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-top: 8px;
    }
    dt:first-child { margin-top: 0; }
    dd {
      margin: 2px 0 0;
      word-break: break-all;
    }
    h2 {
      font-size: 13px;
      font-weight: 600;
      margin: 0 0 8px;
    }
    ul {
      margin: 0 0 22px;
      padding-left: 18px;
    }
    li { margin-bottom: 10px; }
    .scope-title {
      font-size: 14px;
      font-weight: 500;
    }
    .scope-meta {
      font-size: 12px;
      color: var(--muted);
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
    }
    .actions {
      display: flex;
      gap: 10px;
      justify-content: flex-end;
    }
    button {
      font: inherit;
      font-size: 14px;
      font-weight: 500;
      padding: 10px 18px;
      border-radius: 8px;
      cursor: pointer;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--text);
    }
    button:focus-visible {
      outline: 2px solid var(--focus);
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    #approve-btn {
      background: var(--accent);
      color: var(--accent-fg);
      border-color: var(--accent);
    }
    #status {
      min-height: 20px;
      margin: 14px 0 0;
      font-size: 13px;
      color: var(--danger);
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">Budds Remote MCP Authorization</p>
    <h1>Authorize ${escapeHtml(input.clientDisplayName)}</h1>
    <p class="lead">Review the requested permissions before connecting this client to your Budds learning account.</p>
    <dl>
      <dt>Client</dt>
      <dd>${escapeHtml(input.clientDisplayName)} (<code>${escapeHtml(input.clientProfile)}</code> · <code>${escapeHtml(input.clientId)}</code>)</dd>
      <dt>Resource Audience</dt>
      <dd><code>${escapeHtml(input.resource)}</code></dd>
      <dt>Callback</dt>
      <dd><code>${escapeHtml(redirectDisplay)}</code></dd>
    </dl>
    <h2>Requested Permissions</h2>
    <ul>${scopeItemsHtml}</ul>
    <div class="actions">
      <button type="button" id="deny-btn">Deny</button>
      <button type="button" id="approve-btn">Approve</button>
    </div>
    <p id="status" role="alert" aria-live="polite"></p>
  </main>
  <script nonce="${escapeHtml(input.nonce)}">
    (function () {
      const cfg = ${clientScriptConfig};
      const approveBtn = document.getElementById('approve-btn');
      const denyBtn = document.getElementById('deny-btn');
      const statusEl = document.getElementById('status');

      function setBusy(busy) {
        if (approveBtn) approveBtn.disabled = busy;
        if (denyBtn) denyBtn.disabled = busy;
      }

      function setError(message) {
        if (statusEl) statusEl.textContent = message;
      }

      function matchesValidatedRedirect(candidateUrl) {
        try {
          const expected = new URL(cfg.expectedRedirectUri);
          const actual = new URL(candidateUrl);
          return actual.origin === expected.origin && actual.pathname === expected.pathname;
        } catch {
          return false;
        }
      }

      if (denyBtn) {
        denyBtn.addEventListener('click', function () {
          setBusy(true);
          window.location.assign(cfg.denyRedirectUrl);
        });
      }

      if (approveBtn) {
        approveBtn.addEventListener('click', async function () {
          setBusy(true);
          setError('');
          try {
            const response = await fetch('/api/mcp/oauth/authorize', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(cfg.approvePayload),
            });
            const data = await response.json().catch(function () { return null; });
            if (!response.ok || !data || typeof data.redirect_url !== 'string') {
              const reason = data && typeof data.error_description === 'string'
                ? data.error_description
                : 'Authorization could not be completed. Please try again.';
              setError(reason);
              setBusy(false);
              return;
            }
            if (!matchesValidatedRedirect(data.redirect_url)) {
              setError('Authorization redirect validation failed.');
              setBusy(false);
              return;
            }
            window.location.assign(data.redirect_url);
          } catch {
            setError('Network error while submitting authorization. Please try again.');
            setBusy(false);
          }
        });
      }
    })();
  </script>
</body>
</html>`
}

export default definePilotRoute(async (event) => {
  // 1. Fail-closed capability gate FIRST (exact +0 DB reads/writes/outbound calls while off)
  //    with `Cache-Control: no-store` set before throwing 404.
  applyM3NoStoreHeaders(event)
  if (!isLearnM3RemoteMcpEnabled()) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  // 2. Strict framing/security headers on every response (error, redirect, or HTML consent).
  applyAuthorizeSecurityHeaders(
    event,
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )

  // 3. Per-IP rate limit BEFORE query/Convex work.
  const rateCheck = enforceM3RateLimit(event, 'oauth_authorize')
  if (!rateCheck.ok) return rateCheck.body

  // 4. Strictly parse & validate OAuth 2.1 GET query parameters (NEVER redirect to unvalidated redirect_uri).
  const extracted = extractStrictQueryObject(event)
  if (!extracted.ok) {
    setResponseStatus(event, 400)
    return {
      error: 'invalid_request',
      error_description: extracted.errorDescription,
    }
  }

  const parsed = m3OAuthAuthorizeQuerySchema.safeParse(extracted.data)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    setResponseStatus(event, 400)
    return {
      error: 'invalid_request',
      error_description: firstIssue?.message ?? 'Invalid OAuth authorization query parameters',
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

  const targetResource = parsed.data.resource ?? M3_OAUTH_CANONICAL_RESOURCE
  if (!isCanonicalOAuthResource(targetResource)) {
    setResponseStatus(event, 400)
    return {
      error: 'invalid_target',
      error_description: 'Resource does not match canonical MCP audience',
    }
  }

  const canonicalAuthorizePath = buildCanonicalRelativeOAuthAuthorizePath({
    ...parsed.data,
    scope: parsedScopes.scopes.join(' '),
    resource: targetResource,
  })
  const loginRedirectUrl = `/login?redirect=${encodeURIComponent(canonicalAuthorizePath)}`

  // 5. Unauthenticated browser redirect: strictly first-party `/login?redirect=...` with `no-store`.
  const convexToken = event.context.convexToken as string | undefined
  if (!convexToken) {
    setResponseStatus(event, 302)
    setResponseHeader(event, 'Location', loginRedirectUrl)
    return send(event, '')
  }

  const client = makeConvexClient(event)
  if (!client) {
    setResponseStatus(event, 503)
    return {
      error: 'server_error',
      error_description: 'Authorization backend unavailable',
    }
  }

  const slot = acquireM3ConcurrencySlot(event, extractClientIpKey(event))
  if (!slot.ok) return slot.body

  try {
    // 6. Authoritative Convex client, redirect_uri, scope, owner & Learn V2 entitlement verification
    //    BEFORE rendering consent or exposing any Deny redirect URL.
    const consentContext = await client.query(api.learnM3OAuth.getHarnessOAuthConsentContext, {
      clientId: parsed.data.client_id,
      redirectUri: parsed.data.redirect_uri,
      requestedScopes: parsedScopes.scopes,
      resource: targetResource,
    })

    if (!consentContext || consentContext.enabled !== true) {
      throw createError({ statusCode: 404, message: 'Not found' })
    }

    if (!consentContext.valid) {
      setResponseStatus(event, consentContext.error === 'access_denied' ? 403 : 400)
      return {
        error: consentContext.error,
        error_description: sanitizeOAuthLogOrError(consentContext.errorDescription),
      }
    }

    const issuedConsentToken = await issueM3OAuthConsentToken({
      ownerDigest: consentContext.consentOwnerDigest,
      clientId: consentContext.clientId,
      redirectUri: consentContext.redirectUri,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      issuer: M3_OAUTH_CANONICAL_ISSUER,
      codeChallenge: parsed.data.code_challenge,
      codeChallengeMethod: 'S256',
      state: parsed.data.state,
      scopes: consentContext.scopes,
    })
    if (!issuedConsentToken.ok) {
      setResponseStatus(event, issuedConsentToken.status)
      return issuedConsentToken.body
    }

    const nonce = generateCspNonce()
    applyAuthorizeSecurityHeaders(
      event,
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    )
    setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
    setResponseStatus(event, 200)

    const html = renderOAuthConsentHtml({
      nonce,
      clientDisplayName: consentContext.displayName,
      clientProfile: consentContext.profile,
      clientId: consentContext.clientId,
      redirectUri: consentContext.redirectUri,
      resource: consentContext.resource,
      scopes: consentContext.scopes,
      approvePayload: {
        response_type: 'code',
        client_id: consentContext.clientId,
        redirect_uri: consentContext.redirectUri,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        issuer: M3_OAUTH_CANONICAL_ISSUER,
        code_challenge: parsed.data.code_challenge,
        code_challenge_method: 'S256',
        state: parsed.data.state,
        scope: consentContext.scopes.join(' '),
        consent_approved: true,
        consent_token: issuedConsentToken.token,
      },
      denyRedirectUrl: buildOAuthErrorRedirectUrl(
        consentContext.redirectUri,
        'access_denied',
        parsed.data.state,
      ),
    })

    return send(event, html, 'text/html; charset=utf-8')
  }
  catch (error) {
    if (error && typeof error === 'object' && 'statusCode' in error) {
      throw error
    }
    const rawMessage = error instanceof Error ? error.message : 'Authorization lookup failed'
    const sanitized = sanitizeOAuthLogOrError(rawMessage)
    if (/Authentication is required|Unauthenticated|Invalid authentication/i.test(sanitized)) {
      setResponseStatus(event, 302)
      setResponseHeader(event, 'Location', loginRedirectUrl)
      return send(event, '')
    }
    const status = /Learn V2 access denied|Account deletion/i.test(sanitized)
      ? 403
      : /Unknown or inactive|Redirect URI|scopes|Invalid/i.test(sanitized)
        ? 400
        : 500
    setResponseStatus(event, status)
    return {
      error: status === 403 ? 'access_denied' : status === 400 ? 'invalid_request' : 'server_error',
      error_description: sanitized,
    }
  }
  finally {
    slot.release()
  }
})
