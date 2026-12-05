/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|user_aaa',
  name: 'Alice',
  email: 'alice@example.com',
}
const USER_B = {
  tokenIdentifier: 'https://auth.example.com|user_bbb',
  name: 'Bob',
  email: 'bob@example.com',
}

describe('tasks.create', () => {
  test('[P0] rejects unauthenticated', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })

    await expect(
      t.mutation(api.tasks.create, {
        folderId,
        type: 'flashcard-generation',
        title: 'Generating 12 cards…',
      }),
    ).rejects.toThrow(/Unauthenticated/)
  })

  test('[P0] rejects on foreign folder', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const folderId = await asA.mutation(api.folders.createFolder, { name: 'Private' })

    await expect(
      asB.mutation(api.tasks.create, {
        folderId,
        type: 'flashcard-generation',
        title: 'Generating 12 cards…',
      }),
    ).rejects.toThrow(/Folder not found/)
  })

  test('[P0] creates task with pending status', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })

    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Generating 12 cards…',
      metadata: { roomId: 'room_1', cardCount: 12 },
    })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task).not.toBeNull()
    expect(task!.status).toBe('pending')
    expect(task!.type).toBe('flashcard-generation')
    expect(task!.userId).toBe(USER_A.tokenIdentifier)
    expect(task!.progress).toBe('Preparing…')
  })
})

describe('tasks.cancel', () => {
  test('[P0] rejects unauthenticated', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await expect(t.mutation(api.tasks.cancel, { taskId })).rejects.toThrow(/Unauthenticated/)
  })

  test('[P0] rejects cross-user cancel', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const folderId = await asA.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asA.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await expect(asB.mutation(api.tasks.cancel, { taskId })).rejects.toThrow(/Task not found/)
  })

  test('[P0] sets status to cancelled', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await asUser.mutation(api.tasks.cancel, { taskId })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('cancelled')
    expect(task!.completedAt).toBeDefined()
  })

  test('[P1] no-op for already terminal tasks', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(taskId, { status: 'completed', completedAt: Date.now() })
    })

    await asUser.mutation(api.tasks.cancel, { taskId })
    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('completed')
  })
})

describe('tasks.dismiss', () => {
  test('[P0] deletes the task row', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(taskId, { status: 'completed', completedAt: Date.now() })
    })

    await asUser.mutation(api.tasks.dismiss, { taskId })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task).toBeNull()
  })

  test('[P0] rejects cross-user dismiss', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const folderId = await asA.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asA.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await expect(asB.mutation(api.tasks.dismiss, { taskId })).rejects.toThrow(/Task not found/)
  })
})

describe('tasks.retry', () => {
  test('[P0] creates new task from failed and deletes old', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
      metadata: { roomId: 'room_1', cardCount: 12 },
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(taskId, { status: 'failed', error: 'boom', completedAt: Date.now() })
    })

    const { taskId: newTaskId } = await asUser.mutation(api.tasks.retry, { taskId })

    const oldTask = await t.run((ctx) => ctx.db.get(taskId))
    expect(oldTask).toBeNull()

    const newTask = await t.run((ctx) => ctx.db.get(newTaskId))
    expect(newTask).not.toBeNull()
    expect(newTask!.status).toBe('pending')
    expect((newTask!.metadata as any)?.roomId).toBe('room_1')
  })

  test('[P0] rejects retry on non-failed task', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await expect(asUser.mutation(api.tasks.retry, { taskId })).rejects.toThrow(/Only failed tasks/)
  })

  test('[P0] cannot retry an audio generation without a new quota reservation', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    await asUser.mutation(api.users.upsertUser, {})
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const taskId = await t.run(ctx => ctx.db.insert('tasks', {
      userId: USER_A.tokenIdentifier,
      folderId,
      type: 'audio-overview-generation',
      status: 'failed',
      title: 'Historical failed audio generation',
      error: 'stop',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }))

    await expect(asUser.mutation(api.tasks.retry, { taskId })).rejects.toThrow(/new quota reservation/i)
    expect((await asUser.query(api.users.getDailyQuota, {}))?.used).toBe(0)
  })
})

describe('tasks.listByFolder', () => {
  test('[P0] returns only user tasks for the folder', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    const folderA = await asA.mutation(api.folders.createFolder, { name: 'FolderA' })
    const folderB = await asB.mutation(api.folders.createFolder, { name: 'FolderB' })

    await asA.mutation(api.tasks.create, {
      folderId: folderA,
      type: 'flashcard-generation',
      title: 'Task A1',
    })
    await asB.mutation(api.tasks.create, {
      folderId: folderB,
      type: 'flashcard-generation',
      title: 'Task B1',
    })

    const tasksA = await asA.query(api.tasks.listByFolder, { folderId: folderA })
    expect(tasksA.length).toBe(1)
    expect(tasksA[0]!.title).toBe('Task A1')

    const crossFolder = await asA.query(api.tasks.listByFolder, { folderId: folderB })
    expect(crossFolder.length).toBe(0)
  })

  test('[P0] returns empty for unauthenticated', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    const tasks = await t.query(api.tasks.listByFolder, { folderId })
    expect(tasks.length).toBe(0)
  })

  test('[P1] filters out old terminal tasks', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })

    const { taskId: oldTaskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Old completed',
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(oldTaskId, {
        status: 'completed',
        completedAt: Date.now() - 2 * 60 * 60 * 1000,
      })
    })

    await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Active',
    })

    const tasks = await asUser.query(api.tasks.listByFolder, { folderId })
    expect(tasks.length).toBe(1)
    expect(tasks[0]!.title).toBe('Active')
  })
})

describe('tasks.updateProgress (internal)', () => {
  test('[P0] updates progress and sets status to running', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await t.mutation(internal.tasks.updateProgress, {
      taskId,
      progress: 'Generating cards…',
    })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.progress).toBe('Generating cards…')
    expect(task!.status).toBe('running')
  })

  test('[P0] cannot revive a cancelled task', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'audio-overview-generation',
      title: 'Test',
    })

    await asUser.mutation(api.tasks.cancel, { taskId })
    await t.mutation(internal.tasks.updateProgress, { taskId, progress: 'Late progress' })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('cancelled')
    expect(task!.progress).toBe('Preparing…')
  })
})

describe('tasks.complete (internal)', () => {
  test('[P0] sets completed status and result', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await t.mutation(internal.tasks.complete, {
      taskId,
      result: { roomId: 'room_1', versionId: 'v_1', cardCount: 12 },
    })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('completed')
    expect(task!.progress).toBe('Complete')
    expect((task!.result as any)?.cardCount).toBe(12)
    expect(task!.completedAt).toBeDefined()
  })

  test('[P0] cannot complete a cancelled task', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'audio-overview-generation',
      title: 'Test',
    })

    await asUser.mutation(api.tasks.cancel, { taskId })
    await t.mutation(internal.tasks.complete, { taskId, result: { overviewId: 'late' } })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('cancelled')
    expect(task!.result).toBeUndefined()
  })
})

describe('tasks.fail (internal)', () => {
  test('[P0] sets failed status and error', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Test',
    })

    await t.mutation(internal.tasks.fail, {
      taskId,
      error: 'Not enough content',
    })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('failed')
    expect(task!.error).toBe('Not enough content')
    expect(task!.completedAt).toBeDefined()
  })

  test('[P0] cannot fail a cancelled task', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })
    const { taskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'audio-overview-generation',
      title: 'Test',
    })

    await asUser.mutation(api.tasks.cancel, { taskId })
    await t.mutation(internal.tasks.fail, { taskId, error: 'Late failure' })

    const task = await t.run((ctx) => ctx.db.get(taskId))
    expect(task!.status).toBe('cancelled')
    expect(task!.error).toBeUndefined()
  })
})

describe('tasks.cleanupTerminalTasks', () => {
  test('matches the ordinary sweep across 4,100 owners under the range limit', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const old = Date.now() - 25 * 60 * 60 * 1000
      for (let start = 0; start < 4_100; start += 100) await t.run(async ctx => {
        for (let index = start; index < start + 100; index++) {
          await ctx.db.insert('tasks', { userId: `expiry-owner-${index}`, type: 'quiz-generation', title: 'Expired', status: 'completed',
            createdAt: old, updatedAt: old, completedAt: old })
        }
      })
      expect(await t.mutation(internal.tasks.cleanupTerminalTasks, {})).toEqual({ deleted: 100 })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await t.run(ctx => ctx.db.query('tasks').first())).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('[P0] deletes old terminal tasks', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })

    const { taskId: oldTask } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Old',
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(oldTask, {
        status: 'completed',
        completedAt: Date.now() - 25 * 60 * 60 * 1000,
      })
    })

    const { taskId: recentTask } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Recent',
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(recentTask, {
        status: 'completed',
        completedAt: Date.now() - 1 * 60 * 60 * 1000,
      })
    })

    const result = await t.mutation(internal.tasks.cleanupTerminalTasks, {})
    expect(result.deleted).toBe(1)

    const old = await t.run((ctx) => ctx.db.get(oldTask))
    expect(old).toBeNull()

    const recent = await t.run((ctx) => ctx.db.get(recentTask))
    expect(recent).not.toBeNull()
  })

  test('[P1] retains a terminal task that is still referenced by a durable audio job', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Audio jobs' })
    const old = Date.now() - 25 * 60 * 60 * 1000
    const taskId = await t.run(ctx => ctx.db.insert('tasks', {
      userId: USER_A.tokenIdentifier,
      folderId,
      type: 'audio-overview-generation',
      status: 'failed',
      title: 'Retained durable job',
      createdAt: old,
      updatedAt: old,
      completedAt: old,
    }))
    await t.run(ctx => ctx.db.insert('audioOverviewJobs', {
      userId: USER_A.tokenIdentifier,
      taskId,
      folderId,
      idempotencyKey: 'retained_job_0001',
      capabilityHash: '0'.repeat(64),
      status: 'failed',
      stage: 'failed',
      completedTurns: 0,
      createdAt: old,
      updatedAt: old,
      completedAt: old,
    }))

    await expect(t.mutation(internal.tasks.cleanupTerminalTasks, {}))
      .resolves.toEqual({ deleted: 0 })
    await expect(t.run(ctx => ctx.db.get(taskId))).resolves.not.toBeNull()
  })

  test('[P0] deletes an expired task created after 100 recently completed tasks', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bio' })

    const recentTaskIds: Id<'tasks'>[] = []
    for (let i = 0; i < 100; i += 1) {
      const { taskId } = await asUser.mutation(api.tasks.create, {
        folderId,
        type: 'flashcard-generation',
        title: `Recent task ${i}`,
      })
      recentTaskIds.push(taskId)
    }

    const { taskId: expiredTaskId } = await asUser.mutation(api.tasks.create, {
      folderId,
      type: 'flashcard-generation',
      title: 'Expired later task',
    })

    const now = Date.now()
    const expiredCompletedAt = now - 25 * 60 * 60 * 1000
    const recentCompletedAt = now - 1 * 60 * 60 * 1000

    await t.run(async (ctx) => {
      await ctx.db.patch(expiredTaskId, {
        status: 'completed',
        updatedAt: expiredCompletedAt,
        completedAt: expiredCompletedAt,
      })
      for (const taskId of recentTaskIds) {
        await ctx.db.patch(taskId, {
          status: 'completed',
          updatedAt: recentCompletedAt,
          completedAt: recentCompletedAt,
        })
      }
    })

    const result = await t.mutation(internal.tasks.cleanupTerminalTasks, {})
    expect(result).toEqual({ deleted: 1 })

    const expiredTask = await t.run(ctx => ctx.db.get(expiredTaskId))
    expect(expiredTask).toBeNull()

    const remainingRecent = await t.run(async (ctx) => {
      const rows = await Promise.all(recentTaskIds.map(id => ctx.db.get(id)))
      return rows.filter(Boolean)
    })
    expect(remainingRecent).toHaveLength(100)
  })

  test('[P1] ignores legacy terminal tasks missing completedAt without blocking expired tasks', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Legacy' })
    const now = Date.now()
    const old = now - 25 * 60 * 60 * 1000

    const legacyTaskIds = await t.run(async (ctx) => {
      const ids = []
      for (let i = 0; i < 105; i += 1) {
        ids.push(await ctx.db.insert('tasks', {
          userId: USER_A.tokenIdentifier,
          folderId,
          type: 'flashcard-generation',
          status: 'completed',
          title: `Legacy completed ${i}`,
          createdAt: old,
          updatedAt: old,
        }))
      }
      return ids
    })

    const expiredTaskId = await t.run(ctx => ctx.db.insert('tasks', {
      userId: USER_A.tokenIdentifier,
      folderId,
      type: 'flashcard-generation',
      status: 'completed',
      title: 'Expired with completedAt',
      createdAt: old,
      updatedAt: old,
      completedAt: old,
    }))

    await expect(t.mutation(internal.tasks.cleanupTerminalTasks, {}))
      .resolves.toEqual({ deleted: 1 })
    await expect(t.run(ctx => ctx.db.get(expiredTaskId))).resolves.toBeNull()

    const remainingLegacy = await t.run(async (ctx) => {
      const rows = await Promise.all(legacyTaskIds.map(id => ctx.db.get(id)))
      return rows.filter(Boolean)
    })
    expect(remainingLegacy).toHaveLength(105)
  })

  test('[P1] paginates past 100 retained durable audio jobs to delete later expired tasks', async () => {
    vi.useFakeTimers()
    try {
      const now = new Date('2026-12-04T12:00:00Z').getTime()
      vi.setSystemTime(now)

      const t = convexTest(schema, modules)
      const asUser = t.withIdentity(USER_A)
      const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Audio jobs' })
      const older = now - 48 * 60 * 60 * 1000
      const expired = now - 25 * 60 * 60 * 1000

      const retainedTaskIds = await t.run(async (ctx) => {
        const ids = []
        for (let i = 0; i < 100; i += 1) {
          const completedAt = older + i
          const taskId = await ctx.db.insert('tasks', {
            userId: USER_A.tokenIdentifier,
            folderId,
            type: 'audio-overview-generation',
            status: 'failed',
            title: `Retained durable job ${i}`,
            createdAt: completedAt,
            updatedAt: completedAt,
            completedAt,
          })
          await ctx.db.insert('audioOverviewJobs', {
            userId: USER_A.tokenIdentifier,
            taskId,
            folderId,
            idempotencyKey: `retained_job_${i}`,
            capabilityHash: '0'.repeat(64),
            status: 'failed',
            stage: 'failed',
            completedTurns: 0,
            createdAt: completedAt,
            updatedAt: completedAt,
            completedAt,
          })
          ids.push(taskId)
        }
        return ids
      })

      const expiredTaskId = await t.run(ctx => ctx.db.insert('tasks', {
        userId: USER_A.tokenIdentifier,
        folderId,
        type: 'flashcard-generation',
        status: 'completed',
        title: 'Expired after retained audio jobs',
        createdAt: expired,
        updatedAt: expired,
        completedAt: expired,
      }))

      await expect(t.mutation(internal.tasks.cleanupTerminalTasks, {}))
        .resolves.toEqual({ deleted: 0 })
      await expect(t.run(ctx => ctx.db.get(expiredTaskId))).resolves.not.toBeNull()

      await t.finishAllScheduledFunctions(vi.runAllTimers)

      await expect(t.run(ctx => ctx.db.get(expiredTaskId))).resolves.toBeNull()
      const remainingRetained = await t.run(async (ctx) => {
        const rows = await Promise.all(retainedTaskIds.map(id => ctx.db.get(id)))
        return rows.filter(Boolean)
      })
      expect(remainingRetained).toHaveLength(100)
    } finally {
      vi.useRealTimers()
    }
  })

  test('[P1] sweeps expired tasks in completedAt order with bounded batches across terminal statuses', async () => {
    vi.useFakeTimers()
    try {
      const now = new Date('2026-12-04T12:00:00Z').getTime()
      vi.setSystemTime(now)

      const t = convexTest(schema, modules)
      const asUser = t.withIdentity(USER_A)
      const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Bounded' })
      const baseExpiredAt = now - 30 * 60 * 60 * 1000
      const statuses = ['completed', 'failed', 'cancelled'] as const

      // Insert an active task with a stray old completedAt to verify non-terminal rows are skipped.
      const activeWithCompletedAt = await t.run(ctx => ctx.db.insert('tasks', {
        userId: USER_A.tokenIdentifier,
        folderId,
        type: 'flashcard-generation',
        status: 'running',
        title: 'Running with stray completedAt',
        createdAt: baseExpiredAt - 10_000,
        updatedAt: baseExpiredAt - 10_000,
        completedAt: baseExpiredAt - 10_000,
      }))

      // Insert 105 expired tasks in reverse completedAt order so _creationTime disagrees with completedAt.
      const expiredByCompletedAtOrder = await t.run(async (ctx) => {
        const entries = []
        for (let i = 104; i >= 0; i -= 1) {
          const completedAt = baseExpiredAt + i * 1000
          const id = await ctx.db.insert('tasks', {
            userId: USER_A.tokenIdentifier,
            folderId,
            type: 'flashcard-generation',
            status: statuses[i % statuses.length]!,
            title: `Expired ${i}`,
            createdAt: now - 1000,
            updatedAt: completedAt,
            completedAt,
          })
          entries.push({ i, id })
        }
        return entries.sort((a, b) => a.i - b.i).map(entry => entry.id)
      })

      const recentTaskId = await t.run(ctx => ctx.db.insert('tasks', {
        userId: USER_A.tokenIdentifier,
        folderId,
        type: 'flashcard-generation',
        status: 'completed',
        title: 'Recent completion',
        createdAt: now - 2 * 60 * 60 * 1000,
        updatedAt: now - 1 * 60 * 60 * 1000,
        completedAt: now - 1 * 60 * 60 * 1000,
      }))

      // Page 1 scans 100 rows: 1 active (skipped) + 99 oldest expired terminal tasks (deleted).
      const firstPage = await t.mutation(internal.tasks.cleanupTerminalTasks, {})
      expect(firstPage).toEqual({ deleted: 99 })

      const afterFirstPage = await t.run(async (ctx) => ({
        oldestDeleted: await ctx.db.get(expiredByCompletedAtOrder[0]!),
        ninetyNinthDeleted: await ctx.db.get(expiredByCompletedAtOrder[98]!),
        hundredthStillPending: await ctx.db.get(expiredByCompletedAtOrder[99]!),
        newestExpiredStillPending: await ctx.db.get(expiredByCompletedAtOrder[104]!),
        activeTask: await ctx.db.get(activeWithCompletedAt),
        recentTask: await ctx.db.get(recentTaskId),
      }))
      expect(afterFirstPage.oldestDeleted).toBeNull()
      expect(afterFirstPage.ninetyNinthDeleted).toBeNull()
      expect(afterFirstPage.hundredthStillPending).not.toBeNull()
      expect(afterFirstPage.newestExpiredStillPending).not.toBeNull()
      expect(afterFirstPage.activeTask).not.toBeNull()
      expect(afterFirstPage.recentTask).not.toBeNull()

      // Continuation drains the remaining 6 expired terminal tasks.
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      const remainingExpired = await t.run(async (ctx) => {
        const rows = await Promise.all(expiredByCompletedAtOrder.map(id => ctx.db.get(id)))
        return rows.filter(Boolean)
      })
      expect(remainingExpired).toHaveLength(0)
      await expect(t.run(ctx => ctx.db.get(activeWithCompletedAt))).resolves.not.toBeNull()
      await expect(t.run(ctx => ctx.db.get(recentTaskId))).resolves.not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('[P1] clamps future cutoff arguments to the 24-hour retention threshold', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Cutoff' })
    const now = Date.now()

    const expiredTaskId = await t.run(ctx => ctx.db.insert('tasks', {
      userId: USER_A.tokenIdentifier,
      folderId,
      type: 'flashcard-generation',
      status: 'completed',
      title: 'Expired',
      createdAt: now - 25 * 60 * 60 * 1000,
      updatedAt: now - 25 * 60 * 60 * 1000,
      completedAt: now - 25 * 60 * 60 * 1000,
    }))
    const recentTaskId = await t.run(ctx => ctx.db.insert('tasks', {
      userId: USER_A.tokenIdentifier,
      folderId,
      type: 'flashcard-generation',
      status: 'completed',
      title: 'Recent',
      createdAt: now - 1 * 60 * 60 * 1000,
      updatedAt: now - 1 * 60 * 60 * 1000,
      completedAt: now - 1 * 60 * 60 * 1000,
    }))

    await expect(t.mutation(internal.tasks.cleanupTerminalTasks, {
      cutoff: now + 60 * 60 * 1000,
    })).resolves.toEqual({ deleted: 1 })

    await expect(t.run(ctx => ctx.db.get(expiredTaskId))).resolves.toBeNull()
    await expect(t.run(ctx => ctx.db.get(recentTaskId))).resolves.not.toBeNull()
  })
})
