import type { MutationCtx } from '../_generated/server'

const MAX_CLEANUP_BATCH_SIZE = 32

// Personal owner-scoped M5-02B collections purged on account deletion.
// Immutable public `learnM5CreatorTrackRevisions` are intentionally preserved so
// other learners' enrollments and descendant forks stay auditable.
const LEARN_M5_CREATOR_TRACK_DELETION_COLLECTIONS = Object.freeze([
  'learnM5CreatorTrackSettlements',
  'learnM5CreatorTrackEntitlements',
  'learnM5CreatorTrackProducts',
  'learnM5CreatorTrackEnrollments',
  'learnM5CreatorTrackAssessments',
  'learnM5CreatorTrackDrafts',
] as const)

export async function drainLearnM5CreatorTracksForAccountDeletion(
  ctx: MutationCtx,
  userId: string,
  batchSize = 8,
): Promise<number> {
  const limit = Math.max(1, Math.min(MAX_CLEANUP_BATCH_SIZE, Math.floor(batchSize)))
  let deleted = 0
  for (const table of LEARN_M5_CREATOR_TRACK_DELETION_COLLECTIONS) {
    const remaining = limit - deleted
    if (remaining <= 0) break
    const rows = await ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', userId)).take(remaining)
    for (const row of rows) {
      await ctx.db.delete(row._id)
      deleted += 1
      if (deleted >= limit) return deleted
    }
  }
  if (deleted < limit) {
    const ownerRow = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (ownerRow && ownerRow.hasM5CreatorTrackRecords !== undefined) {
      await ctx.db.patch(ownerRow._id, { hasM5CreatorTrackRecords: undefined })
    }
  }
  return deleted
}
