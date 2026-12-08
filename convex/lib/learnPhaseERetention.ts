import {
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  LEARN_V2_LEARNER_MODEL_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import { LEARN_MASTERY_LADDER_COLLECTIONS } from '../../shared/learn-v2-mastery-ladder'
import type { LearnV2BriefStaleReason } from '../../shared/learn-v2-learner-brief'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

const BATCH_SIZE = LEARN_PHASE_E_CLEANUP_BATCH_SIZE

const PHASE_E_CONCEPT_VOID_COLLECTIONS = [
  'learnConceptDependencies',
  'learnConceptObservationLinks',
  'learnConceptMappingEvents',
  'learnConceptMappings',
] as const

export type PhaseEVoidPresenceFlags = Readonly<{
  hasConceptRecords: boolean
  hasMasteryLadderRecords: boolean
}>

export type PhaseERetentionPresenceFlags = Readonly<{
  hasConceptRecords: boolean
  hasMasteryLadderRecords: boolean
  hasLearnerModelRecords: boolean
  hasReviewClockRecords: boolean
  hasTeachingBriefRecords: boolean
}>

/**
 * Dynamic check against `LEARN_PHASE_E_CAPABILITIES` so hot retention paths
 * perform zero extra reads while Phase E is off, while tests and future
 * activation can exercise Phase E hooks cleanly.
 */
export function isAnyPhaseECapabilityEnabled(): boolean {
  return LEARN_PHASE_E_CAPABILITIES.conceptIdentity
    || LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock
    || LEARN_PHASE_E_CAPABILITIES.masteryLadder
    || LEARN_PHASE_E_CAPABILITIES.learnerModel
    || LEARN_PHASE_E_CAPABILITIES.learnerBriefModelContext
    || LEARN_PHASE_E_CAPABILITIES.proofOfLearningUi
}

async function readPhaseERetentionFlags(
  ctx: MutationCtx,
  userId: string,
  learningVoidId?: Id<'learningVoids'>,
): Promise<PhaseERetentionPresenceFlags> {
  const [voidRow, userRow] = await Promise.all([
    learningVoidId ? ctx.db.get(learningVoidId) : Promise.resolve(null),
    ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique(),
  ])
  const ownedVoid = voidRow?.userId === userId ? voidRow : null
  return {
    hasConceptRecords: ownedVoid?.hasConceptRecords === true || userRow?.hasConceptRecords === true,
    hasMasteryLadderRecords: ownedVoid?.hasMasteryLadderRecords === true || userRow?.hasMasteryLadderRecords === true,
    hasLearnerModelRecords: userRow?.hasLearnerModelRecords === true,
    hasReviewClockRecords: userRow?.hasReviewClockRecords === true,
    hasTeachingBriefRecords: ownedVoid?.hasTeachingBriefRecords === true || userRow?.hasTeachingBriefRecords === true,
  }
}

/**
 * Synchronously advances the owner's Learner Model `invalidationEpoch` and
 * appends an immutable `invalidation_epoch_advanced` event so projections and
 * Briefs immediately observe staleness without recovering purged prose.
 */
export async function advanceOwnerLearnerModelInvalidationEpoch(
  ctx: MutationCtx,
  userId: string,
  reasonCode: string,
  now = Date.now(),
): Promise<number | null> {
  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) return null
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextSequence = state.lastEventSequence + 1
  await ctx.db.patch(state._id, {
    invalidationEpoch: nextInvalidationEpoch,
    stateRevision: state.stateRevision + 1,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })
  await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'invalidation_epoch_advanced',
    actor: 'server',
    reasonCode,
    createdAt: now,
  })
  return nextInvalidationEpoch
}

async function markProjectionsStaleForConcepts(
  ctx: MutationCtx,
  userId: string,
  conceptIds: ReadonlySet<Id<'learnConcepts'>>,
  now: number,
): Promise<void> {
  for (const conceptId of conceptIds) {
    const projections = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId_and_conceptId_and_capabilityId', q =>
        q.eq('userId', userId).eq('conceptId', conceptId))
      .take(BATCH_SIZE)
    for (const projection of projections) {
      if (!projection.stale) {
        await ctx.db.patch(projection._id, {
          stale: true,
          updatedAt: now,
        })
      }
    }
  }
}

async function invalidateModelContextBriefsBatch(
  ctx: MutationCtx,
  userId: string,
  reason: LearnV2BriefStaleReason,
  now: number,
): Promise<void> {
  const frozenBriefs = await ctx.db
    .query('learnLearnerBriefSnapshots')
    .withIndex('by_userId_and_status', q => q.eq('userId', userId).eq('status', 'frozen'))
    .take(BATCH_SIZE)
  for (const brief of frozenBriefs) {
    if (brief.modelContextVersion !== undefined) {
      await ctx.db.patch(brief._id, {
        status: 'invalidated',
        invalidationReason: reason,
        invalidatedAt: brief.invalidatedAt ?? now,
        updatedAt: now,
      })
    }
  }
}

async function retractReviewClockEventsForSubmission(
  ctx: MutationCtx,
  userId: string,
  submissionId: Id<'learnResponses'>,
  reason: string,
  now: number,
): Promise<boolean> {
  const events = await ctx.db
    .query('learnReviewClockEvents')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', submissionId))
    .take(BATCH_SIZE)
  let retracted = false
  for (const event of events) {
    if (event.status === 'applied') {
      await ctx.db.patch(event._id, {
        status: 'retracted',
        retractedAtUtcMs: now,
        retractionReason: reason,
      })
      retracted = true
    }
  }
  return retracted
}

/**
 * Bounded presence-flagged Void deletion cleanup for Phase E tables.
 *
 * Guarantees:
 * - 0 extra reads when `hasConceptRecords` and `hasMasteryLadderRecords` are false.
 * - Removes Void-scoped Mastery Ladder and Concept mapping/link/dependency rows in batches of 8.
 * - Preserves owner-level `learnConcepts`, `learnConceptRevisions`, `learnConceptCapabilities`,
 *   and FSRS-7 review clocks (`voidDeletion: 'preserve'`).
 * - Invalidates affected Learner Model projections, advances owner `invalidationEpoch`,
 *   and invalidates frozen model-context Learner Briefs.
 * - Never deletes or clears `learnAssessmentExposures` or `learnAssessmentCases` (ADR-0007).
 */
export async function deletePhaseEVoidBatch(
  ctx: MutationCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  flags: PhaseEVoidPresenceFlags,
  now = Date.now(),
): Promise<boolean> {
  if (!flags.hasMasteryLadderRecords && !flags.hasConceptRecords) return false

  if (flags.hasMasteryLadderRecords) {
    for (const table of LEARN_MASTERY_LADDER_COLLECTIONS) {
      const rows = await ctx.db
        .query(table)
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', userId).eq('learningVoidId', learningVoidId))
        .take(BATCH_SIZE)
      if (rows.length > 0) {
        for (const row of rows) await ctx.db.delete(row._id)
        return true
      }
    }
  }

  if (flags.hasConceptRecords) {
    for (const table of PHASE_E_CONCEPT_VOID_COLLECTIONS) {
      const rows = await ctx.db
        .query(table)
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', userId).eq('learningVoidId', learningVoidId))
        .take(BATCH_SIZE)
      if (rows.length > 0) {
        const affectedConceptIds = new Set<Id<'learnConcepts'>>()
        for (const row of rows) {
          affectedConceptIds.add(row.conceptId)
          await ctx.db.delete(row._id)
        }
        const userRow = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
          .unique()
        if (userRow?.hasLearnerModelRecords === true) {
          await markProjectionsStaleForConcepts(ctx, userId, affectedConceptIds, now)
          await advanceOwnerLearnerModelInvalidationEpoch(ctx, userId, 'void_deleted', now)
        }
        if (userRow?.hasTeachingBriefRecords === true) {
          await invalidateModelContextBriefsBatch(ctx, userId, 'source_dependency_purged', now)
        }
        return true
      }
    }
  }

  return false
}

async function applyConceptDependencyInvalidations(
  ctx: MutationCtx,
  userId: string,
  deps: Doc<'learnConceptDependencies'>[],
  flags: PhaseERetentionPresenceFlags,
  reason: string,
  briefReason: LearnV2BriefStaleReason,
  now: number,
): Promise<boolean> {
  if (deps.length === 0) return false
  const affectedConceptIds = new Set<Id<'learnConcepts'>>()
  for (const dep of deps) {
    affectedConceptIds.add(dep.conceptId)
    await ctx.db.patch(dep._id, {
      invalidatedAt: now,
      invalidationReason: reason,
    })
    if (dep.observationLinkId) {
      const obs = await ctx.db.get(dep.observationLinkId)
      if (obs && obs.userId === userId && obs.status !== 'invalidated') {
        await ctx.db.patch(obs._id, {
          status: 'invalidated',
          invalidatedAt: obs.invalidatedAt ?? now,
          invalidationReason: reason,
        })
      }
      if (flags.hasReviewClockRecords && obs?.userId === userId) {
        await retractReviewClockEventsForSubmission(ctx, userId, obs.submissionId, reason, now)
      }
    }
    else if (flags.hasReviewClockRecords && dep.submissionId) {
      await retractReviewClockEventsForSubmission(ctx, userId, dep.submissionId, reason, now)
    }
  }
  if (flags.hasLearnerModelRecords) {
    await markProjectionsStaleForConcepts(ctx, userId, affectedConceptIds, now)
    await advanceOwnerLearnerModelInvalidationEpoch(ctx, userId, reason, now)
  }
  if (flags.hasTeachingBriefRecords) {
    await invalidateModelContextBriefsBatch(ctx, userId, briefReason, now)
  }
  return true
}

async function applyLadderDependencyInvalidations(
  ctx: MutationCtx,
  userId: string,
  deps: Doc<'learnMasteryLadderDependencies'>[],
  flags: PhaseERetentionPresenceFlags,
  reason: string,
  briefReason: LearnV2BriefStaleReason,
  now: number,
): Promise<boolean> {
  if (deps.length === 0) return false
  for (const dep of deps) {
    await ctx.db.patch(dep._id, {
      invalidatedAt: now,
      invalidationReason: reason,
    })
    const record = await ctx.db.get(dep.ladderRecordId)
    if (record && record.userId === userId && (record.evidenceAvailability !== 'evidence_unavailable' || record.liveReadiness)) {
      await ctx.db.patch(record._id, {
        evidenceAvailability: 'evidence_unavailable',
        availabilityReasonCode: reason,
        liveReadiness: false,
        recordRevision: record.recordRevision + 1,
        updatedAt: now,
      })
    }
  }
  if (flags.hasLearnerModelRecords) {
    await advanceOwnerLearnerModelInvalidationEpoch(ctx, userId, reason, now)
  }
  if (flags.hasTeachingBriefRecords) {
    await invalidateModelContextBriefsBatch(ctx, userId, briefReason, now)
  }
  return true
}

/**
 * Bounded presence-flagged source snapshot purge invalidation for Phase E.
 * Never recovers purged prose or clears exposure tombstones (ADR-0007).
 */
export async function invalidatePhaseESourceSnapshotBatch(
  ctx: MutationCtx,
  userId: string,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
  learningVoidId: Id<'learningVoids'>,
  reason: string,
  now = Date.now(),
): Promise<boolean> {
  const flags = await readPhaseERetentionFlags(ctx, userId, learningVoidId)
  if (!flags.hasConceptRecords && !flags.hasMasteryLadderRecords) return false

  if (flags.hasConceptRecords) {
    const deps = await ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('sourceSnapshotId', sourceSnapshotId).eq('invalidatedAt', undefined))
      .take(BATCH_SIZE)
    if (await applyConceptDependencyInvalidations(ctx, userId, deps, flags, reason, 'source_dependency_purged', now)) {
      return true
    }
  }

  if (flags.hasMasteryLadderRecords) {
    const ladderDeps = await ctx.db
      .query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('sourceSnapshotId', sourceSnapshotId).eq('invalidatedAt', undefined))
      .take(BATCH_SIZE)
    if (await applyLadderDependencyInvalidations(ctx, userId, ladderDeps, flags, reason, 'source_dependency_purged', now)) {
      return true
    }
  }

  return false
}

/**
 * Bounded presence-flagged source excerpt purge invalidation for Phase E.
 * Never recovers purged prose or clears exposure tombstones (ADR-0007).
 */
export async function invalidatePhaseESourceExcerptBatch(
  ctx: MutationCtx,
  userId: string,
  sourceExcerptId: Id<'learnSourceExcerpts'>,
  learningVoidId: Id<'learningVoids'> | undefined,
  reason: string,
  now = Date.now(),
): Promise<boolean> {
  const flags = await readPhaseERetentionFlags(ctx, userId, learningVoidId)
  if (!flags.hasConceptRecords && !flags.hasMasteryLadderRecords) return false

  if (flags.hasConceptRecords) {
    const deps = await ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('sourceExcerptId', sourceExcerptId).eq('invalidatedAt', undefined))
      .take(BATCH_SIZE)
    if (await applyConceptDependencyInvalidations(ctx, userId, deps, flags, reason, 'source_dependency_purged', now)) {
      return true
    }
  }

  if (flags.hasMasteryLadderRecords) {
    const ladderDeps = await ctx.db
      .query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('sourceExcerptId', sourceExcerptId).eq('invalidatedAt', undefined))
      .take(BATCH_SIZE)
    if (await applyLadderDependencyInvalidations(ctx, userId, ladderDeps, flags, reason, 'source_dependency_purged', now)) {
      return true
    }
  }

  return false
}

/**
 * Bounded presence-flagged response purge invalidation for Phase E.
 * Never recovers purged prose or clears exposure tombstones (ADR-0007).
 */
export async function invalidatePhaseEResponseBatch(
  ctx: MutationCtx,
  userId: string,
  submissionId: Id<'learnResponses'>,
  learningVoidId: Id<'learningVoids'> | undefined,
  reason: string,
  now = Date.now(),
): Promise<boolean> {
  const flags = await readPhaseERetentionFlags(ctx, userId, learningVoidId)
  if (!flags.hasConceptRecords && !flags.hasMasteryLadderRecords && !flags.hasReviewClockRecords) return false

  if (flags.hasConceptRecords) {
    const deps = await ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_submissionId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('submissionId', submissionId).eq('invalidatedAt', undefined))
      .take(BATCH_SIZE)
    if (await applyConceptDependencyInvalidations(ctx, userId, deps, flags, reason, 'response_dependency_purged', now)) {
      return true
    }
  }

  if (flags.hasMasteryLadderRecords) {
    const ladderDeps = await ctx.db
      .query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_submissionId_and_invalidatedAt', q =>
        q.eq('userId', userId).eq('submissionId', submissionId).eq('invalidatedAt', undefined))
      .take(BATCH_SIZE)
    if (await applyLadderDependencyInvalidations(ctx, userId, ladderDeps, flags, reason, 'response_dependency_purged', now)) {
      return true
    }
  }

  if (flags.hasReviewClockRecords) {
    if (await retractReviewClockEventsForSubmission(ctx, userId, submissionId, reason, now)) {
      return true
    }
  }

  return false
}
