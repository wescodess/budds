import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedModule } from '../../proved'

type Auth = (ctx: QueryCtx | MutationCtx | ActionCtx) => Promise<string | null>
const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|learner' }
const signedIn = async () => ({ identity })

async function tombstoned(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('accountDeletionJobs', { userId: identity.tokenIdentifier, status: 'active', phase: 'documents', startedAt: CLOCK, updatedAt: CLOCK })
  })
  return { identity }
}

const call = (ctx: QueryCtx | MutationCtx | ActionCtx, _args: unknown, target: Auth) => target(ctx)

export const provedModules: ProvedModule[] = [
  {
    module: 'convex/lib/auth.ts',
    cases: [
      { id: 'require-signed-in', export: 'requireAuth', kind: 'query', handler: call, setup: signedIn },
      { id: 'require-anonymous', export: 'requireAuth', kind: 'query', handler: call },
      { id: 'require-tombstoned', export: 'requireAuth', kind: 'mutation', handler: call, setup: tombstoned },
      { id: 'optional-anonymous', export: 'getOptionalAuthUserId', kind: 'query', handler: call },
      { id: 'optional-signed-in-action', export: 'getOptionalAuthUserId', kind: 'action', handler: call, setup: signedIn },
      { id: 'optional-tombstoned-action', export: 'getOptionalAuthUserId', kind: 'action', handler: call, setup: tombstoned },
    ],
  },
  {
    module: 'shared/learn-v2-measurement-storage-manifest.ts',
    cases: [
      { id: 'capabilities-off', export: 'LEARN_MEASUREMENT_CAPABILITIES' },
    ],
  },
]
