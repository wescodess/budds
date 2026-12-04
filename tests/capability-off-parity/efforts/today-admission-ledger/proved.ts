import { api, internal } from '../../../../convex/_generated/api'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedModule } from '../../proved'

type AnyCtx = QueryCtx | MutationCtx | ActionCtx
type ReadCtx = QueryCtx | MutationCtx

const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|proved-learner' }

const signedIn = async () => ({ identity })

async function tombstoned(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('accountDeletionJobs', {
      userId: identity.tokenIdentifier,
      status: 'active',
      phase: 'documents',
      startedAt: CLOCK,
      updatedAt: CLOCK,
    })
  })
  return { identity }
}

async function entitledLearnUser(t: Backend) {
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  return { identity }
}

async function entitledAdaptiveUser(t: Backend) {
  await entitledLearnUser(t)
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
    if (user) await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK } })
  })
  return { identity }
}

const callCtx = (ctx: AnyCtx, _args: unknown, target: (ctx: AnyCtx) => unknown) => target(ctx)
const callWithUser = (ctx: ReadCtx, _args: unknown, target: (ctx: ReadCtx, userId: string) => unknown) => target(ctx, identity.tokenIdentifier)

export const provedModules: ProvedModule[] = [
  {
    module: 'convex/lib/auth.ts',
    cases: [
      { id: 'require-signed-in', export: 'requireAuth', kind: 'query', handler: callCtx, setup: signedIn },
      { id: 'require-anonymous', export: 'requireAuth', kind: 'query', handler: callCtx },
      { id: 'require-tombstoned', export: 'requireAuth', kind: 'mutation', handler: callCtx, setup: tombstoned },
      { id: 'optional-anonymous', export: 'getOptionalAuthUserId', kind: 'query', handler: callCtx },
      { id: 'optional-signed-in-action', export: 'getOptionalAuthUserId', kind: 'action', handler: callCtx, setup: signedIn },
      { id: 'optional-tombstoned-action', export: 'getOptionalAuthUserId', kind: 'action', handler: callCtx, setup: tombstoned },
    ],
  },
  {
    module: 'convex/lib/accountDeletionTombstone.ts',
    cases: [
      { id: 'active-absent', export: 'isAccountDeletionActive', kind: 'query', handler: callWithUser },
      { id: 'active-present', export: 'isAccountDeletionActive', kind: 'query', handler: callWithUser, setup: tombstoned },
      { id: 'tombstone-absent', export: 'hasAccountDeletionTombstone', kind: 'query', handler: callWithUser },
      { id: 'tombstone-present', export: 'hasAccountDeletionTombstone', kind: 'query', handler: callWithUser, setup: tombstoned },
      { id: 'reject-absent', export: 'rejectAccountDeletion', kind: 'mutation', handler: callWithUser },
      { id: 'reject-present', export: 'rejectAccountDeletion', kind: 'mutation', handler: callWithUser, setup: tombstoned },
    ],
  },
  {
    module: 'convex/lib/learnV2Access.ts',
    cases: [
      { id: 'has-access-denied', export: 'hasLearnV2Access', kind: 'query', handler: callWithUser },
      { id: 'has-access-allowed', export: 'hasLearnV2Access', kind: 'query', handler: callWithUser, setup: entitledLearnUser },
      { id: 'has-access-tombstoned', export: 'hasLearnV2Access', kind: 'query', handler: callWithUser, setup: tombstoned },
      { id: 'public-status-anonymous', export: 'getLearnV2PublicStatus', kind: 'query', handler: callCtx },
      { id: 'public-status-allowed', export: 'getLearnV2PublicStatus', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'require-query-denied', export: 'requireLearnV2QueryAccess', kind: 'query', handler: callCtx },
      { id: 'require-query-allowed', export: 'requireLearnV2QueryAccess', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'require-mutation-denied', export: 'requireLearnV2MutationAccess', kind: 'mutation', handler: callCtx },
      { id: 'require-mutation-allowed', export: 'requireLearnV2MutationAccess', kind: 'mutation', handler: callCtx, setup: entitledLearnUser },
    ],
  },
  {
    module: 'convex/lib/adaptiveLearnAccess.ts',
    cases: [
      { id: 'fallback-v2', export: 'CURRENT_V2_FALLBACK_ROUTE' },
      { id: 'fallback-classic', export: 'CLASSIC_LEARN_FALLBACK_ROUTE' },
      { id: 'provider-actions', export: 'ADAPTIVE_PROVIDER_ACTIONS' },
      { id: 'external-cleanup', export: 'ADAPTIVE_EXTERNAL_OBJECT_CLEANUP' },
      { id: 'has-adaptive-denied', export: 'hasAdaptiveExperienceAccess', kind: 'query', handler: callWithUser, setup: entitledLearnUser },
      { id: 'has-adaptive-allowed', export: 'hasAdaptiveExperienceAccess', kind: 'query', handler: callWithUser, setup: entitledAdaptiveUser },
      { id: 'adaptive-status-denied', export: 'getAdaptiveLearnPublicStatus', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-status-allowed', export: 'getAdaptiveLearnPublicStatus', kind: 'query', handler: callCtx, setup: entitledAdaptiveUser },
      { id: 'adaptive-query-denied', export: 'requireAdaptiveQueryAccess', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-query-allowed', export: 'requireAdaptiveQueryAccess', kind: 'query', handler: callCtx, setup: entitledAdaptiveUser },
      { id: 'adaptive-mutation-denied', export: 'requireAdaptiveMutationAccess', kind: 'mutation', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-mutation-allowed', export: 'requireAdaptiveMutationAccess', kind: 'mutation', handler: callCtx, setup: entitledAdaptiveUser },
      { id: 'adaptive-job-denied', export: 'requireAdaptiveJobAdmission', kind: 'mutation', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-job-allowed', export: 'requireAdaptiveJobAdmission', kind: 'mutation', handler: callCtx, setup: entitledAdaptiveUser },
    ],
  },
  {
    module: 'convex/lib/learnV2PrivacyReadContext.ts',
    cases: [
      { id: 'budget-constant', export: 'RESPONSE_PRIVACY_READ_BUDGET' },
      {
        id: 'privacy-read-basic',
        export: 'privacyRead',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: <T>(ctx: QueryCtx, userId: string, key: readonly unknown[], unavailable: T, read: (ctx: QueryCtx) => Promise<T>) => Promise<T>,
        ) => await target(ctx, identity.tokenIdentifier, ['probe'], false, async scoped =>
          (await scoped.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()) !== null),
        setup: entitledLearnUser,
      },
      {
        id: 'remaining-budget',
        export: 'remainingPrivacyReadBudget',
        kind: 'query',
        handler: (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => number) => target(ctx),
      },
      {
        id: 'exhausted-flag',
        export: 'privacyReadBudgetExhausted',
        kind: 'query',
        handler: (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => boolean) => target(ctx),
      },
      {
        id: 'invalidate-context',
        export: 'invalidateResponsePrivacyReadContext',
        kind: 'mutation',
        handler: (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx) => void) => {
          target(ctx)
          return null
        },
      },
      {
        id: 'propagates-budget',
        export: 'propagatesResponseReadBudget',
        kind: 'query',
        handler: (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => boolean) => target(ctx),
      },
      {
        id: 'create-context',
        export: 'createResponsePrivacyReadContext',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string) => { ctx: QueryCtx, reads: number },
        ) => {
          const scoped = target(ctx, identity.tokenIdentifier)
          const user = await scoped.ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
          return { exists: user !== null, reads: scoped.reads }
        },
        setup: entitledLearnUser,
      },
      {
        id: 'reuse-context',
        export: 'responsePrivacyReadContext',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string) => QueryCtx,
        ) => {
          const scoped = target(ctx, identity.tokenIdentifier)
          const user = await scoped.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
          return user !== null
        },
        setup: entitledLearnUser,
      },
    ],
  },
  {
    module: 'shared/learn-v2-measurement-storage-manifest.ts',
    cases: [
      { id: 'capabilities-off', export: 'LEARN_MEASUREMENT_CAPABILITIES' },
      { id: 'storage-version', export: 'LEARN_MEASUREMENT_STORAGE_VERSION' },
      { id: 'post-seal-version', export: 'LEARN_V2_POST_SEAL_STORAGE_VERSION' },
      { id: 'storage-limits', export: 'LEARN_MEASUREMENT_STORAGE_LIMITS' },
      { id: 'source-registrations', export: 'LEARN_MEASUREMENT_SOURCE_REGISTRATIONS' },
      { id: 'interjection-registrations', export: 'LEARN_ARTIFACT_INTERJECTION_REGISTRATIONS' },
    ],
  },
]
