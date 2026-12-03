import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

type Settlement = Pick<Doc<'learnJobs'>, 'revision' | 'updatedAt' | 'terminalReason' | 'leaseToken' | 'leaseExpiresAt' | 'checkpoint' | 'requestFingerprint'>
  & { status: 'succeeded' | 'failed' | 'blocked' }

export async function settleSessionContentJob(ctx: MutationCtx, job: Doc<'learnJobs'>, settlement: Settlement): Promise<void> {
  const jobId = job.initialSuccessorJobId
  await ctx.db.patch('learnJobs', job._id, { ...settlement, initialSuccessorJobId: undefined })
  if (jobId) await ctx.scheduler.runAfter(0, internal.learnV2SessionContent.executeSessionContentGeneration,
    { tokenIdentifier: job.userId, jobId, expectedRevision: 1, skipIfStarted: true })
}
