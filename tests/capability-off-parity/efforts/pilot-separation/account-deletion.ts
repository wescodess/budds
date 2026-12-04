import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { ordinaryUser, userId } from './fixtures'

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

export const accountDeletionSetup = {
  'deletion-worker-deletes-user-row': t => deletionJob(t, 'user'),
  'scheduled-deletion-worker-completes': t => deletionJob(t, 'waitingExternal'),
  'pending-cleanup-read': storageCleanup,
  'convex-storage-cleanup': storageCleanup,
  'scheduled-convex-storage-cleanup': storageCleanup,
  'retry-convex-storage-cleanup': storageCleanup,
  'scheduled-retry-convex-storage-cleanup': storageCleanup,
  async 'cron-rescues-due-storage-cleanup'(t) {
    await storageCleanupRow(t, true)
    return {}
  },
  async 'cron-resumes-stale-deletion'(t) {
    await deletionJob(t, 'waitingExternal', CLOCK - STALE)
    return {}
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
