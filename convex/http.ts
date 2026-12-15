import { httpRouter } from 'convex/server'
import { httpAction } from './_generated/server'
import { internal } from './_generated/api'
import { authComponent, createAuth } from './auth'
import { handleM3BillingBridgeHttpRequest } from './lib/learnM3BillingBridge'
import { handleM3ByokBridgeHttpRequest } from './lib/learnM3ByokBridge'
import { handleM3McpBridgeHttpRequest } from './lib/learnM3McpBridge'
import { M3_BILLING_BRIDGE_PATH } from '../shared/learn-m3-billing-vault'
import { M3_BYOK_BRIDGE_PATH } from '../shared/learn-m3-byok-vault'
import { M3_OAUTH_BRIDGE_PATH } from '../shared/learn-m3-oauth-mcp'

const http = httpRouter()

authComponent.registerRoutes(http, createAuth)

// Google sends no event body. This endpoint intentionally consumes only the
// documented channel headers, records a replay-safe hint, and schedules the
// authoritative incremental pull. A lost or stale hint is therefore harmless.
http.route({
  path: '/learn-v2/calendar/webhook',
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const header = (name: string) => request.headers.get(name) ?? ''
    const channelId = header('x-goog-channel-id')
    const resourceId = header('x-goog-resource-id')
    const token = header('x-goog-channel-token')
    const messageNumber = header('x-goog-message-number')
    const state = header('x-goog-resource-state')
    if (!channelId || !resourceId || !token || !messageNumber || !state) return new Response(null, { status: 401 })
    const accepted = await ctx.runMutation(internal.learnV2CalendarReconciliation.acceptWebhookHint, { channelId, resourceId, token, messageNumber, state })
    if (accepted) await ctx.scheduler.runAfter(0, internal.learnV2CalendarReconciliation.syncConnection, accepted)
    // Return 204 for stale/replayed channels so an obsolete overlapping watch
    // cannot become a retry amplifier or reveal account state.
    return new Response(null, { status: 204 })
  }),
})

// Dedicated, HMAC-authenticated internal Nitro -> Convex HTTP bridge for M3
// Remote OAuth 2.1 / PKCE and Bearer-authenticated MCP JSON-RPC transport.
// Fails closed with 404 (+0 DB reads/writes) while `remoteMcp` is off.
http.route({
  path: M3_OAUTH_BRIDGE_PATH,
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    return await handleM3McpBridgeHttpRequest(ctx, request)
  }),
})

// Dedicated, HMAC-authenticated internal Nitro -> Convex HTTP bridge for M3
// BYOK encrypted credential vault and OpenRouter OAuth PKCE transactions.
// Fails closed with 404 (+0 DB reads/writes) while `byokVault` is off.
http.route({
  path: M3_BYOK_BRIDGE_PATH,
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    return await handleM3ByokBridgeHttpRequest(ctx, request)
  }),
})

// Dedicated, HMAC-authenticated internal Nitro -> Convex HTTP bridge for M3
// Billing customer bindings, Stripe checkout/portal lookup, and verified webhooks.
// Fails closed with 404 (+0 DB reads/writes) while `billingVault` is off.
http.route({
  path: M3_BILLING_BRIDGE_PATH,
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    return await handleM3BillingBridgeHttpRequest(ctx, request)
  }),
})

export default http
