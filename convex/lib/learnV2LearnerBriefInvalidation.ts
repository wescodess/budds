import { LEARN_TEACHING_BRIEF_STORAGE_LIMITS } from '../../shared/learn-v2-teaching-storage-manifest'
import type { LearnV2BriefStaleReason } from '../../shared/learn-v2-learner-brief'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

export type LearnerBriefInvalidationTarget =
  | { kind: 'source_snapshot', id: Id<'learnSourceSnapshots'> }
  | { kind: 'source_excerpt', id: Id<'learnSourceExcerpts'> }
  | { kind: 'response', id: Id<'learnResponses'> }
  | { kind: 'session_content', id: Id<'sessionContent'> }
  | { kind: 'thread', id: Id<'learningThreads'> }
  | { kind: 'preference', id: Id<'learningThreadPreferences'> }
  | { kind: 'concept_mapping', id: Id<'learnConceptMappings'> }
  | { kind: 'model_projection', id: Id<'learnLearnerModelProjections'> }
  | { kind: 'model_preference', id: Id<'learnLearnerModelPreferences'> }

/**
 * Bounded batch (8 rows) reverse invalidation of Learner Brief dependencies,
 * parent snapshots, and unstarted generation jobs. Returns true if more rows may remain.
 */
export async function invalidateLearnerBriefDependenciesBatch(
  ctx: MutationCtx,
  userId: string,
  target: LearnerBriefInvalidationTarget,
  reason: LearnV2BriefStaleReason,
  now = Date.now(),
): Promise<boolean> {
  const batchSize = LEARN_TEACHING_BRIEF_STORAGE_LIMITS.cleanupBatchSize
  let deps: Doc<'learnLearnerBriefDependencies'>[]
  switch (target.kind) {
    case 'source_snapshot':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('sourceSnapshotId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'source_excerpt':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('sourceExcerptId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'response':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_submissionId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('submissionId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'session_content':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_sessionContentId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('sessionContentId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'thread':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_threadId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('threadId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'preference':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_preferenceId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('preferenceId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'concept_mapping':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_conceptMappingId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('conceptMappingId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'model_projection':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_modelProjectionId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('modelProjectionId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
    case 'model_preference':
      deps = await ctx.db.query('learnLearnerBriefDependencies')
        .withIndex('by_userId_and_modelPreferenceId_and_invalidatedAt', q => q
          .eq('userId', userId)
          .eq('modelPreferenceId', target.id)
          .eq('invalidatedAt', undefined))
        .take(batchSize)
      break
  }

  for (const dep of deps) {
    await ctx.db.patch(dep._id, {
      invalidatedAt: now,
      invalidationReason: reason,
    })
    const snapshot = await ctx.db.get(dep.briefSnapshotId)
    if (snapshot && snapshot.userId === userId && snapshot.status !== 'invalidated') {
      await ctx.db.patch(snapshot._id, {
        status: 'invalidated',
        invalidationReason: reason,
        invalidatedAt: snapshot.invalidatedAt ?? now,
        updatedAt: now,
      })
    }
    if (dep.generationJobId) {
      const job = await ctx.db.get(dep.generationJobId)
      if (job && job.userId === userId && (job.status === 'queued' || job.status === 'leased')) {
        await ctx.db.patch(job._id, {
          status: 'blocked',
          leaseToken: undefined,
          leaseExpiresAt: undefined,
          terminalReason: 'stale_brief_input',
          revision: job.revision + 1,
          updatedAt: now,
        })
      }
    }
  }

  return deps.length > 0
}
