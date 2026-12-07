import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { learner, ordinaryUser, userId } from './ps-fixtures'

const STALE = 16 * 60_000
const MAX_ATTEMPTS = 10

async function deletionJob(t: Backend, phase: 'user' | 'waitingExternal', updatedAt = CLOCK) {
  await ordinaryUser(t)
  await t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId, status: 'active', phase, startedAt: CLOCK - STALE, updatedAt }))
  return { args: { userId } }
}

async function storageCleanupRow(t: Backend, due = false) {
  await ordinaryUser(t)
  return await t.run(async ctx => {
    const fileId = await ctx.storage.store(new Blob(['ordinary upload'], { type: 'text/plain' }))
    return await ctx.db.insert('pendingCleanup', { userId, documentId: 'ordinary-upload', fileId, kind: 'convex-storage',
      attempts: due ? MAX_ATTEMPTS : 0, ...(due ? { nextAttemptAt: CLOCK - 1 } : {}) })
  })
}

async function storageCleanup(t: Backend): Promise<Input> {
  return { args: { id: await storageCleanupRow(t) } }
}

async function userArgs(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { userId } }
}

async function drainPendingCleanupInput(t: Backend): Promise<Input> {
  await storageCleanupRow(t)
  return { args: { userId } }
}

async function staleDeletionArgs(t: Backend): Promise<Input> {
  await deletionJob(t, 'waitingExternal', CLOCK - STALE)
  return { args: {} }
}

async function dueSweepArgs(t: Backend): Promise<Input> {
  await storageCleanupRow(t, true)
  return { args: {} }
}

export const accountDeletionSetup = {
  'deletion-worker-deletes-user-row': t => deletionJob(t, 'user'),
  'scheduled-deletion-worker-completes': t => deletionJob(t, 'waitingExternal'),
  'pending-cleanup-read': storageCleanup,
  'convex-storage-cleanup': storageCleanup,
  'scheduled-convex-storage-cleanup': storageCleanup,
  'retry-convex-storage-cleanup': storageCleanup,
  'scheduled-retry-convex-storage-cleanup': storageCleanup,
  'deletion-begin-for-auth-user': userArgs,
  'scheduled-deletion-begin-for-auth-user': userArgs,
  'deletion-account-cascade': userArgs,
  'scheduled-deletion-account-cascade': userArgs,
  async 'deletion-delete-current-user'(t) {
    await ordinaryUser(t)
    return { identity: learner, args: {} }
  },
  async 'scheduled-deletion-delete-current-user'(t) {
    await ordinaryUser(t)
    return { args: {} }
  },
  'deletion-drain-pending-cleanup': drainPendingCleanupInput,
  'scheduled-deletion-drain-pending-cleanup': drainPendingCleanupInput,
  'deletion-remove-pending-cleanup': storageCleanup,
  'scheduled-deletion-remove-pending-cleanup': storageCleanup,
  'deletion-resume-stale-jobs': staleDeletionArgs,
  'scheduled-deletion-resume-stale-jobs': staleDeletionArgs,
  'deletion-sweep-pending-cleanup': dueSweepArgs,
  'scheduled-deletion-sweep-pending-cleanup': dueSweepArgs,
  async 'cron-rescues-due-storage-cleanup'(t) {
    await storageCleanupRow(t, true)
    return {}
  },
  async 'cron-resumes-stale-deletion'(t) {
    await deletionJob(t, 'waitingExternal', CLOCK - STALE)
    return {}
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
