import type { MutationCtx } from '../_generated/server'

const MAX_CLEANUP_BATCH_SIZE = 32

const LEARN_M5_CAPSTONE_OWNER_COLLECTIONS = Object.freeze([
  'learnM5CompetenceLinks',
  'learnM5CapstoneAwards',
  'learnM5CapstoneLocalReceipts',
  'learnM5CapstoneArtifacts',
] as const)

export async function drainLearnM5CapstonesForAccountDeletion(
  ctx: MutationCtx,
  userId: string,
  batchSize = 8,
): Promise<number> {
  const limit = Math.max(1, Math.min(MAX_CLEANUP_BATCH_SIZE, Math.floor(batchSize)))
  let deleted = 0
  for (const table of LEARN_M5_CAPSTONE_OWNER_COLLECTIONS) {
    const remaining = limit - deleted
    if (remaining <= 0) break
    const rows = await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).take(remaining)
    for (const row of rows) {
      await ctx.db.delete(row._id)
      deleted += 1
      if (deleted >= limit) return deleted
    }
  }
  return deleted
}
