import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { hasStoredPilotScope, withStoredPilotMembership } from './learnV2PilotBoundary'
import { LEARN_MEASUREMENT_STORAGE_VERSION, LEARN_V2_POST_SEAL_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { learnPostSealTeachingSourceStorageSchema } from '../../shared/learn-v2-post-seal-storage'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'

export function postSealApplicationFields<T extends { _id: string, _creationTime: number }>(row: T) {
  const { _id: _id, _creationTime: _creationTime, ...fields } = row
  return fields
}

export async function stampPostSealTeachingAttempt(
  ctx: MutationCtx,
  opportunity: Doc<'learnAssessmentOpportunities'>,
  attemptId: Id<'masteryAttempts'>,
  teachingRef?: StoredLearnTeachingExecutionRef,
) {
  if (!opportunity.submissionId) return
  if (teachingRef !== undefined) {
    if (!sameStoredTeachingRef(opportunity.teachingExecutionRef, teachingRef) || hasStoredPilotScope(opportunity)) return
  } else if (!isLegacyTeachingAllowed([opportunity.teachingExecutionRef])) {
    return
  }
  const rows = await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
    q.eq('userId', opportunity.userId).eq('submissionId', opportunity.submissionId!)).take(2)
  if (rows.length > 1) return
  const row = rows[0]
  if (!row) {
    const fields = { userId: opportunity.userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      postSealStorageVersion: LEARN_V2_POST_SEAL_STORAGE_VERSION, createdAt: Date.now(), learningVoidId: opportunity.learningVoidId,
      assessmentOpportunityId: opportunity._id, submissionId: opportunity.submissionId, attemptId,
      sourceDependencyCount: 0 as const, evidenceStatus: 'available' as const, content: { status: 'pending' as const },
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) }
    if (learnPostSealTeachingSourceStorageSchema.safeParse(fields).success) {
      ctx = await withStoredPilotMembership(ctx, opportunity)
      await ctx.db.insert('learnPostSealTeachingSources', fields)
    }
    return
  }
  if (row.learningVoidId !== opportunity.learningVoidId || row.assessmentOpportunityId !== opportunity._id
    || !sameStoredTeachingRef(row.teachingExecutionRef, opportunity.teachingExecutionRef)
    || (teachingRef !== undefined && hasStoredPilotScope(row))
    || !learnPostSealTeachingSourceStorageSchema.safeParse(postSealApplicationFields(row)).success || row.attemptId !== null) return
  await ctx.db.patch(row._id, { attemptId })
}
