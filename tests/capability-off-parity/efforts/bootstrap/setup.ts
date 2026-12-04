import { createHash } from 'node:crypto'
import { api, components, internal } from '../../../../convex/_generated/api'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '../../../../shared/learn-v2-measurement-report'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'

const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|learner' }
const args = { route: 'ordinary-learn', maxPerMinute: 5 } as const
const authUser = (email: string) => ({
  model: 'user' as const,
  data: { name: 'Ordinary learner', email, emailVerified: false, createdAt: CLOCK, updatedAt: CLOCK },
})

async function expiredBucket(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('rateLimitBuckets', {
      key: `${identity.tokenIdentifier}::${args.route}`, userId: identity.tokenIdentifier, route: args.route,
      count: 1, windowStartedAt: CLOCK - 120_000, expiresAt: CLOCK - 60_000,
    })
  })
  return {}
}

export const setup = {
  async 'consume-rate-limit'(t) {
    await t.withIdentity(identity).mutation(api.users.upsertUser, {})
    await t.mutation(components.betterAuth.adapter.create, { input: authUser('setup-user@fixture.invalid') })
    await t.run(async ctx => {
      await ctx.storage.store(new Blob(['fixture file'], { type: 'text/plain' }))
      await ctx.scheduler.runAt(CLOCK + 60_000, internal.rateLimits.cleanupExpired, {})
    })
    return { identity, args }
  },
  async 'refuse-anonymous-rate-limit'() { return { args } },
  'cron-cleans-expired-buckets': expiredBucket,
  'scheduled-cleanup': expiredBucket,
  async 'auth-component-user-create'(t) {
    await t.mutation(components.betterAuth.adapter.create, { input: authUser('first-user@fixture.invalid') })
    return { args: { input: authUser('second-user@fixture.invalid') } }
  },
  async 'legacy-thread-middleware-redirect'() { return { request: { path: '/app/learn/thread/parity?source=fixture' } } },
  async 'auth-proxy-session-read'() { return { request: { path: '/api/auth/get-session' } } },
  async 'section-cache-refuses-anonymous'() { return { request: { path: '/api/learn/section-cache-payload' } } },
  async 'calendar-webhook-accepted'(t) {
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
    const calendarConnectionId = await owner.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google', timezone: 'UTC', accessToken: 'fixture-token', refreshToken: 'fixture-refresh',
      expiresAt: CLOCK + 3_600_000, learnV2ConsentVersion: 1,
      grantedScopes: ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events.freebusy'],
    })
    const channelId = 'fixture-channel', resourceId = 'fixture-resource', token = 'fixture-notification'
    const leaseToken = 'fixture-lease'
    await t.mutation(internal.learnV2CalendarReconciliation.reserveSync, { calendarConnectionId, leaseToken })
    const committed = await t.mutation(internal.learnV2CalendarReconciliation.commitWatch, {
      calendarConnectionId, leaseToken, channelId, resourceId, tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: CLOCK + 60_000,
    })
    if (!committed) throw new Error('The base did not establish a live calendar watch')
    return { request: { method: 'POST', path: '/learn-v2/calendar/webhook', headers: {
      'x-goog-channel-id': channelId, 'x-goog-resource-id': resourceId, 'x-goog-channel-token': token,
      'x-goog-message-number': '1', 'x-goog-resource-state': 'exists',
    } } }
  },
  async 'calendar-webhook-refused'() {
    return { request: { method: 'POST', path: '/learn-v2/calendar/webhook' } }
  },
  async 'report-discovery-disabled'(t) {
    await t.withIdentity(identity).mutation(api.users.upsertUser, {})
    return { identity, args: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION } }
  },
  async 'family-invalidation-absent'() {
    return { args: { tokenIdentifier: identity.tokenIdentifier, familyId: '99999999learnMeasurementFamilies', expectedRecordRevision: 1, reasonCode: 'retired' } }
  },
  async 'cron-purges-response-rejections'() { return {} },
} satisfies Record<string, (t: Backend) => Promise<Input>>
