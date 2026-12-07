import { createHash } from 'node:crypto'
import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { ordinaryAudioFixture } from './audio'
import { learner, ordinaryCourse, ordinarySpace, ordinaryUser, userId } from './ps-fixtures'

function sha256Json(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`
}

async function seedEntitledSpace(t: Backend) {
  await ordinaryUser(t)
  await t.run(async (ctx) => {
    const existing = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, {
        learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
        learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
      })
    }
  })
  return await ordinarySpace(t)
}

async function seedSourceFetchFixture(t: Backend, idempotencyKey: string) {
  const { learningVoidId } = await seedEntitledSpace(t)
  const requestFingerprint = sha256Json({ idempotencyKey, mode: 'd2-fetch' })
  const leaseToken = 'd2-fetch-lease-token-0001'
  return await t.run(async (ctx) => {
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: CLOCK,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'source_review',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: 'https://example.org/d2-parity-source',
      canonicalUrl: 'https://example.org/d2-parity-source',
      publicLocator: 'https://example.org/d2-parity-source',
      title: 'D2 Parity Source',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'candidate',
      effectiveStatus: 'candidate',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const leaseId = await ctx.db.insert('learnSourceFetchLeases', {
      userId,
      learningVoidId,
      sourceSnapshotId,
      idempotencyKeyHash: sha256Json({ idempotencyKey }),
      requestFingerprint,
      leaseToken,
      expiresAt: CLOCK + 60_000,
      createdAt: CLOCK,
    })
    return { sourceSnapshotId, leaseId, leaseToken, requestFingerprint }
  })
}

async function seedFetchedSourceFixture(t: Backend) {
  const { learningVoidId } = await seedEntitledSpace(t)
  return await t.run(async (ctx) => {
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: CLOCK,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'source_review',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: 'https://example.org/d2-fetched-source',
      canonicalUrl: 'https://example.org/d2-fetched-source',
      publicLocator: 'https://example.org/d2-fetched-source',
      title: 'D2 Fetched Source',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 2,
      status: 'fetched',
      effectiveStatus: 'fetched',
      rightsStatus: 'permitted',
      rightsProvenance: 'none',
      rightsPolicyVersion: 'learn-v2.rights.v2',
      fetchPolicyVersion: 'learn-v2.fetch.v2',
      fetchedAt: CLOCK,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    return { sourceSnapshotId }
  })
}

async function seedCourseDeletionJob(
  t: Backend,
  phase: 'finalize' | 'providerEvents',
  options?: { leaseToken?: string, updatedAt?: number },
): Promise<{ courseId: Id<'courses'>, jobId: Id<'courseDeletionJobs'> }> {
  const { folderId } = await ordinarySpace(t)
  const { courseId } = await ordinaryCourse(t, folderId, userId, 0)
  const jobId = await t.run(async (ctx) => {
    await ctx.db.patch(courseId, { status: 'deleting', updatedAt: CLOCK })
    return await ctx.db.insert('courseDeletionJobs', {
      userId,
      courseId,
      status: 'active',
      phase,
      attempts: 0,
      nextAttemptAt: CLOCK - 1,
      ...(options?.leaseToken ? { leaseToken: options.leaseToken, leaseExpiresAt: CLOCK + 60_000 } : {}),
      createdAt: CLOCK - 30 * 60_000,
      updatedAt: options?.updatedAt ?? CLOCK,
    })
  })
  return { courseId, jobId }
}

const commitFetchSetup = (idempotencyKey: string) => async (t: Backend): Promise<Input> => {
  const { sourceSnapshotId, leaseId, leaseToken, requestFingerprint } = await seedSourceFetchFixture(t, idempotencyKey)
  return {
    args: {
      tokenIdentifier: userId,
      sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey,
      leaseId,
      leaseToken,
      requestFingerprint,
      result: {
        kind: 'failure' as const,
        reason: 'http_status' as const,
        fetchPolicyVersion: 'learn-v2.fetch.v2' as const,
      },
    },
  }
}

const recordEvaluationSetup = (idempotencyKey: string) => async (t: Backend): Promise<Input> => {
  const { sourceSnapshotId } = await seedFetchedSourceFixture(t)
  return {
    args: {
      tokenIdentifier: userId,
      sourceSnapshotId,
      expectedRevision: 2,
      idempotencyKey,
      conflictStatus: 'clear' as const,
    },
  }
}

const courseDeletionStartSetup = async (t: Backend): Promise<Input> => {
  const { folderId } = await ordinarySpace(t)
  const { courseId } = await ordinaryCourse(t, folderId, userId, 0)
  return { args: { courseId, userId } }
}

const courseDeletionFinalizeSetup = async (t: Backend): Promise<Input> => {
  const { jobId } = await seedCourseDeletionJob(t, 'finalize')
  return { args: { jobId } }
}

const courseDeletionClaimProviderSetup = async (t: Backend): Promise<Input> => {
  const { jobId } = await seedCourseDeletionJob(t, 'providerEvents')
  return { args: { jobId, leaseToken: 'd2-course-lease-0001' } }
}

const courseDeletionRecordProviderSetup = async (t: Backend): Promise<Input> => {
  const { jobId } = await seedCourseDeletionJob(t, 'providerEvents', { leaseToken: 'd2-course-lease-0001' })
  return {
    args: {
      jobId,
      leaseToken: 'd2-course-lease-0001',
      deletedEventIds: [],
      failures: 0,
      unauthorizedConnectionIds: [],
    },
  }
}

const courseDeletionResumeStaleSetup = async (t: Backend): Promise<Input> => {
  await seedCourseDeletionJob(t, 'finalize', { updatedAt: CLOCK - 20 * 60_000 })
  return { args: {} }
}

const stageEpisodesSetup = async (t: Backend): Promise<Input> => {
  await ordinaryAudioFixture(t)
  return { args: { userId, cursor: null } }
}

const deleteInterjectionBatchSetup = async (t: Backend): Promise<Input> => {
  const { interjectionV2Id } = await ordinaryAudioFixture(t, { interjectionStatus: 'scripting' })
  await t.run(ctx => ctx.db.patch(interjectionV2Id, { status: 'deleting', artifactId: undefined }))
  return { args: { interjectionId: interjectionV2Id, userId } }
}

const deleteOverviewBatchSetup = async (t: Backend): Promise<Input> => {
  const { overviewId } = await ordinaryAudioFixture(t)
  await t.run(ctx => ctx.db.patch(overviewId, { status: 'deleting', turns: [] }))
  return { args: { overviewId, userId } }
}

export const d2MissingSetup = {
  async 'd2-lifecycle-transition-void'(t): Promise<Input> {
    const { learningVoidId } = await seedEntitledSpace(t)
    return {
      identity: learner,
      args: {
        learningVoidId,
        status: 'archived' as const,
        expectedRevision: 1,
        idempotencyKey: 'd2-transition-void-0001',
      },
    }
  },
  async 'd2-lifecycle-transition-blueprint'(t): Promise<Input> {
    const { learningVoidId } = await seedEntitledSpace(t)
    const blueprintRevisionId = await t.run(async (ctx) => {
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: CLOCK,
      })
      return await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId,
        learningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'draft',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
    })
    return {
      identity: learner,
      args: {
        blueprintRevisionId,
        status: 'source_review' as const,
        expectedRecordRevision: 1,
        idempotencyKey: 'd2-transition-bp-0001',
      },
    }
  },
  'd2-sources-commit-fetch-result': commitFetchSetup('d2-commit-fetch-0001'),
  'scheduled-d2-sources-commit-fetch-result': commitFetchSetup('d2-commit-fetch-0002'),
  'd2-sources-record-evaluation': recordEvaluationSetup('d2-record-eval-0001'),
  'scheduled-d2-sources-record-evaluation': recordEvaluationSetup('d2-record-eval-0002'),
  async 'd2-sources-prepare-fetched'(t): Promise<Input> {
    const { sourceSnapshotId } = await seedFetchedSourceFixture(t)
    return {
      identity: learner,
      args: {
        sourceSnapshotId,
        expectedRevision: 2,
        idempotencyKey: 'd2-prepare-fetched-0001',
      },
    }
  },
  async 'd2-audio-overview-rooms-remove'(t): Promise<Input> {
    const { folderId } = await ordinarySpace(t)
    const roomId = await t.run(ctx => ctx.db.insert('audioOverviewRooms', {
      userId,
      folderId,
      title: 'D2 Parity Room',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    }))
    return { identity: learner, args: { roomId } }
  },
  async 'd2-conversations-delete'(t): Promise<Input> {
    const { folderId } = await ordinarySpace(t)
    const id = await t.run(ctx => ctx.db.insert('conversations', {
      userId,
      folderId,
      title: 'D2 Parity Conversation',
    }))
    return { identity: learner, args: { id } }
  },
  'd2-course-deletion-start': courseDeletionStartSetup,
  'scheduled-d2-course-deletion-start': courseDeletionStartSetup,
  'd2-course-deletion-run-local-batch': courseDeletionFinalizeSetup,
  'scheduled-d2-course-deletion-run-local-batch': courseDeletionFinalizeSetup,
  'd2-course-deletion-claim-provider-batch': courseDeletionClaimProviderSetup,
  'scheduled-d2-course-deletion-claim-provider-batch': courseDeletionClaimProviderSetup,
  'd2-course-deletion-record-provider-batch': courseDeletionRecordProviderSetup,
  'scheduled-d2-course-deletion-record-provider-batch': courseDeletionRecordProviderSetup,
  'd2-course-deletion-process': courseDeletionFinalizeSetup,
  'scheduled-d2-course-deletion-process': courseDeletionFinalizeSetup,
  'd2-course-deletion-resume-stale': courseDeletionResumeStaleSetup,
  'scheduled-d2-course-deletion-resume-stale': courseDeletionResumeStaleSetup,
  async 'd2-courses-delete-course'(t): Promise<Input> {
    const { folderId } = await ordinarySpace(t)
    const { courseId } = await ordinaryCourse(t, folderId, userId, 0)
    return { identity: learner, args: { id: courseId } }
  },
  'd2-account-deletion-stage-episodes': stageEpisodesSetup,
  'scheduled-d2-account-deletion-stage-episodes': stageEpisodesSetup,
  'd2-audio-interjections-v2-delete-batch': deleteInterjectionBatchSetup,
  'scheduled-d2-audio-interjections-v2-delete-batch': deleteInterjectionBatchSetup,
  'd2-audio-overviews-delete-batch': deleteOverviewBatchSetup,
  'scheduled-d2-audio-overviews-delete-batch': deleteOverviewBatchSetup,
} satisfies Record<string, (t: Backend) => Promise<Input>>
