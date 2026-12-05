/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedTeachingReads } from '../tests/fixtures/learn-v2-teaching-reads'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const measurement = vi.hoisted(() => ({ enabled: false }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async (original) => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return measurement.enabled }, get enrollment() { return measurement.enabled }, get delivery() { return measurement.enabled } } }
})

const TEST_IDENTITY = {
  tokenIdentifier: 'https://auth.example.com|user_123',
  name: 'Test User',
  email: 'test@example.com',
}

const OTHER_IDENTITY = {
  tokenIdentifier: 'https://auth.example.com|user_456',
  name: 'Other User',
  email: 'other@example.com',
}

describe('folders.listTopLevelFolders', () => {
  it('[P0] should return empty array for user with no folders', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders).toEqual([])
  })

  it('[P0] should return folders for authenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await asUser.mutation(api.folders.createFolder, { name: 'Physics 201' })

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders).toHaveLength(2)
    expect(folders.map((f: any) => f.name)).toContain('Math 101')
    expect(folders.map((f: any) => f.name)).toContain('Physics 201')
  })

  it('[P0] should only return folders belonging to the authenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)

    await asUser1.mutation(api.folders.createFolder, { name: 'User 1 Folder' })
    await asUser2.mutation(api.folders.createFolder, { name: 'User 2 Folder' })

    const user1Folders = await asUser1.query(api.folders.listTopLevelFolders)
    expect(user1Folders).toHaveLength(1)
    expect(user1Folders[0].name).toBe('User 1 Folder')

    const user2Folders = await asUser2.query(api.folders.listTopLevelFolders)
    expect(user2Folders).toHaveLength(1)
    expect(user2Folders[0].name).toBe('User 2 Folder')
  })

  it('[P0] should return empty array for unauthenticated user', async () => {
    const t = convexTest(schema, modules)
    const folders = await t.query(api.folders.listTopLevelFolders)
    expect(folders).toEqual([])
  })

  it('[P1] should return at most 50 folders', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    for (let i = 0; i < 55; i++) {
      await asUser.mutation(api.folders.createFolder, { name: `Course ${i}` })
    }

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders.length).toBeLessThanOrEqual(50)
  })

  it('[P1] should only return top-level folders (parentId undefined)', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await asUser.mutation(api.folders.createFolder, { name: 'Top Level Folder' })

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders).toHaveLength(1)
    expect(folders[0].name).toBe('Top Level Folder')
  })
})

describe('folders.createFolder', () => {
  it('[P0] should create a folder with correct fields for authenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await asUser.mutation(api.folders.createFolder, { name: 'Biology 110' })

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders).toHaveLength(1)

    const folder = folders[0]
    expect(folder.name).toBe('Biology 110')
    expect(folder.documentCount).toBe(0)
    expect(folder.userId).toBe(TEST_IDENTITY.tokenIdentifier)
  })

  it('[P0] should derive userId from auth identity, not from arguments', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await asUser.mutation(api.folders.createFolder, { name: 'Test Folder' })

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders[0].userId).toBe(TEST_IDENTITY.tokenIdentifier)
  })

  it('[P0] should throw for unauthenticated user', async () => {
    const t = convexTest(schema, modules)

    await expect(
      t.mutation(api.folders.createFolder, { name: 'Unauthorized Folder' }),
    ).rejects.toThrow()
  })

  it('[P1] should set parentId to undefined for top-level folders', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await asUser.mutation(api.folders.createFolder, { name: 'Top Level' })

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders[0].parentId).toBeUndefined()
  })

  it('[P1] should set documentCount to 0 by default', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await asUser.mutation(api.folders.createFolder, { name: 'New Folder' })

    const folders = await asUser.query(api.folders.listTopLevelFolders)
    expect(folders[0].documentCount).toBe(0)
  })
})

describe('folders.createSubfolder', () => {
  it('[P0] should create a subfolder under a parent folder', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Semester 1' })
    const childId = await asUser.mutation(api.folders.createSubfolder, {
      name: 'Week 1',
      parentId,
    })

    expect(childId).toBeDefined()

    const folder = await asUser.query(api.folders.getFolder, { id: childId })
    expect(folder).not.toBeNull()
    expect(folder!.name).toBe('Week 1')
    expect(folder!.parentId).toBe(parentId)
    expect(folder!.documentCount).toBe(0)
    expect(folder!.userId).toBe(TEST_IDENTITY.tokenIdentifier)
  })

  it('[P0] should throw for unauthenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })

    await expect(
      t.mutation(api.folders.createSubfolder, { name: 'Child', parentId }),
    ).rejects.toThrow()
  })

  it('[P0] should enforce max depth of 3 levels', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const level1 = await asUser.mutation(api.folders.createFolder, { name: 'Level 1' })
    const level2 = await asUser.mutation(api.folders.createSubfolder, {
      name: 'Level 2',
      parentId: level1,
    })
    const level3 = await asUser.mutation(api.folders.createSubfolder, {
      name: 'Level 3',
      parentId: level2,
    })

    await expect(
      asUser.mutation(api.folders.createSubfolder, {
        name: 'Level 4 (too deep)',
        parentId: level3,
      }),
    ).rejects.toThrow()
  })

  it('[P1] should allow creating multiple children under the same parent', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Physics' })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Mechanics', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Optics', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Thermodynamics', parentId })

    const children = await asUser.query(api.folders.listChildFolders, { parentId })
    expect(children).toHaveLength(3)
  })

  it('[P1] should not allow creating a subfolder under another user\'s folder', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)

    const parentId = await asUser1.mutation(api.folders.createFolder, { name: 'User1 Folder' })

    await expect(
      asUser2.mutation(api.folders.createSubfolder, { name: 'Intruder', parentId }),
    ).rejects.toThrow()
  })
})

describe('folders.listChildFolders', () => {
  it('[P0] should return children of a given parent folder', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'CS 101' })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Homework', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Lectures', parentId })

    const children = await asUser.query(api.folders.listChildFolders, { parentId })
    expect(children).toHaveLength(2)
    expect(children.map((f: any) => f.name)).toContain('Homework')
    expect(children.map((f: any) => f.name)).toContain('Lectures')
  })

  it('[P0] should return empty array when parent has no children', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Empty Folder' })

    const children = await asUser.query(api.folders.listChildFolders, { parentId })
    expect(children).toEqual([])
  })

  it('[P0] should only return children belonging to the authenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)

    const parent1 = await asUser1.mutation(api.folders.createFolder, { name: 'User1 Root' })
    await asUser1.mutation(api.folders.createSubfolder, { name: 'User1 Child', parentId: parent1 })

    const parent2 = await asUser2.mutation(api.folders.createFolder, { name: 'User2 Root' })
    await asUser2.mutation(api.folders.createSubfolder, { name: 'User2 Child', parentId: parent2 })

    const user1Children = await asUser1.query(api.folders.listChildFolders, { parentId: parent1 })
    expect(user1Children).toHaveLength(1)
    expect(user1Children[0].name).toBe('User1 Child')
  })

  it('[P1] should not return grandchildren (only direct children)', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const root = await asUser.mutation(api.folders.createFolder, { name: 'Root' })
    const child = await asUser.mutation(api.folders.createSubfolder, { name: 'Child', parentId: root })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Grandchild', parentId: child })

    const children = await asUser.query(api.folders.listChildFolders, { parentId: root })
    expect(children).toHaveLength(1)
    expect(children[0].name).toBe('Child')
  })
})

describe('folders.getFolder', () => {
  it('[P0] should return a folder by id for the authenticated owner', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'My Folder' })

    const folder = await asUser.query(api.folders.getFolder, { id: folderId })
    expect(folder).not.toBeNull()
    expect(folder!._id).toBe(folderId)
    expect(folder!.name).toBe('My Folder')
    expect(folder!.userId).toBe(TEST_IDENTITY.tokenIdentifier)
  })

  it('[P0] should return null when folder belongs to a different user', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)

    const folderId = await asUser1.mutation(api.folders.createFolder, { name: 'Private Folder' })

    const folder = await asUser2.query(api.folders.getFolder, { id: folderId })
    expect(folder).toBeNull()
  })

  it('[P0] should return null for unauthenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Some Folder' })

    const folder = await t.query(api.folders.getFolder, { id: folderId })
    expect(folder).toBeNull()
  })

  it('[P1] should return subfolder with parentId populated', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })
    const childId = await asUser.mutation(api.folders.createSubfolder, {
      name: 'Child',
      parentId,
    })

    const child = await asUser.query(api.folders.getFolder, { id: childId })
    expect(child).not.toBeNull()
    expect(child!.parentId).toBe(parentId)
  })
})

describe('folders.renameFolder', () => {
  it('[P0] should rename a folder for authenticated owner', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await asUser.mutation(api.folders.renameFolder, { id: folderId, name: 'Mathematics 101' })
    const folder = await asUser.query(api.folders.getFolder, { id: folderId })
    expect(folder!.name).toBe('Mathematics 101')
  })

  it('[P0] should reject empty name', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await expect(
      asUser.mutation(api.folders.renameFolder, { id: folderId, name: '' }),
    ).rejects.toThrow()
  })

  it('[P0] should reject whitespace-only name', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await expect(
      asUser.mutation(api.folders.renameFolder, { id: folderId, name: '   ' }),
    ).rejects.toThrow()
  })

  it('[P0] should reject name longer than 100 characters', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    const longName = 'a'.repeat(101)
    await expect(
      asUser.mutation(api.folders.renameFolder, { id: folderId, name: longName }),
    ).rejects.toThrow()
  })

  it('[P1] should trim whitespace from name', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await asUser.mutation(api.folders.renameFolder, { id: folderId, name: '  Mathematics 101  ' })
    const folder = await asUser.query(api.folders.getFolder, { id: folderId })
    expect(folder!.name).toBe('Mathematics 101')
  })

  it('[P1] should update updatedAt timestamp', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    const before = await asUser.query(api.folders.getFolder, { id: folderId })
    await asUser.mutation(api.folders.renameFolder, { id: folderId, name: 'Updated' })
    const after = await asUser.query(api.folders.getFolder, { id: folderId })
    expect(after!.updatedAt).toBeGreaterThanOrEqual(before!.updatedAt!)
  })

  it('[P1] should reject renaming another user\'s folder', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)
    const folderId = await asUser1.mutation(api.folders.createFolder, { name: 'User1 Folder' })
    await expect(
      asUser2.mutation(api.folders.renameFolder, { id: folderId, name: 'Hijacked' }),
    ).rejects.toThrow()
  })

  it('[P1] should reject unauthenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await expect(
      t.mutation(api.folders.renameFolder, { id: folderId, name: 'Hacked' }),
    ).rejects.toThrow()
  })
})

describe('folders.deleteFolder', () => {
  it.each([false, true])('deletes 333 folders in bounded batches well below the scheduling limit with responses enabled=%s', async enabled => {
    vi.useFakeTimers()
    const t = convexTest({ schema, modules, transactionLimits: true })
    const asUser = t.withIdentity(TEST_IDENTITY)
    const root = await asUser.mutation(api.folders.createFolder, { name: 'Large folder tree' })
    await t.run(async ctx => {
      for (let index = 0; index < 332; index++)
        await ctx.db.insert('folders', { userId: TEST_IDENTITY.tokenIdentifier, parentId: root, name: `Folder ${index}`, documentCount: 0 })
    })
    measurement.enabled = enabled
    try {
      const deleted = await asUser.mutation(async ctx => ({
        value: await ctx.runMutation(api.folders.deleteFolder, { id: root }), metrics: await ctx.meta.getTransactionMetrics(),
      }))
      expect(deleted.value).toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })
      expect(deleted.metrics.functionsScheduled.used).toBe(1)
      expect(await asUser.query(api.folders.listAllFolders, {})).toEqual([])
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const remainingFolders = await t.run(ctx => ctx.db.query('folders').withIndex('by_userId', q =>
        q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect())
      expect(remainingFolders).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
      const queued = await t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId', q =>
        q.eq('userId', TEST_IDENTITY.tokenIdentifier)).take(2))
      expect(queued).toEqual([])
    } finally {
      measurement.enabled = false
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P0] should delete a leaf folder', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'To Delete' })
    await asUser.mutation(api.folders.deleteFolder, { id: folderId })
    const folder = await asUser.query(api.folders.getFolder, { id: folderId })
    expect(folder).toBeNull()
  })

  it('[P0] should cascade delete folder with direct children', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 1', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 2', parentId })
    await asUser.mutation(api.folders.deleteFolder, { id: parentId })
    const all = await asUser.query(api.folders.listAllFolders)
    expect(all).toHaveLength(0)
  })

  it('[P0] should cascade delete 3-level nested hierarchy', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const level1 = await asUser.mutation(api.folders.createFolder, { name: 'Level 1' })
    const level2 = await asUser.mutation(api.folders.createSubfolder, { name: 'Level 2', parentId: level1 })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Level 3', parentId: level2 })
    await asUser.mutation(api.folders.deleteFolder, { id: level1 })
    const all = await asUser.query(api.folders.listAllFolders)
    expect(all).toHaveLength(0)
  })

  it('[P0] should return count of deleted items', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 1', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 2', parentId })
    const result = await asUser.mutation(api.folders.deleteFolder, { id: parentId })
    expect(result).toEqual({ deletedFolders: 3, deletedDocuments: 0 })
  })

  it('[P1] should reject deleting another user\'s folder', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)
    const folderId = await asUser1.mutation(api.folders.createFolder, { name: 'User1 Folder' })
    await expect(
      asUser2.mutation(api.folders.deleteFolder, { id: folderId }),
    ).rejects.toThrow()
  })

  it('[P1] should reject unauthenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Math 101' })
    await expect(
      t.mutation(api.folders.deleteFolder, { id: folderId }),
    ).rejects.toThrow()
  })
})

describe('folders.getFolderDescendantCounts', () => {
  it('[P0] should return zero counts for empty folder', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Empty' })
    const counts = await asUser.query(api.folders.getFolderDescendantCounts, { id: folderId })
    expect(counts).toEqual({ subfolderCount: 0, documentCount: 0 })
  })

  it('[P0] should return correct counts for folder with direct children', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 1', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 2', parentId })
    const counts = await asUser.query(api.folders.getFolderDescendantCounts, { id: parentId })
    expect(counts).toEqual({ subfolderCount: 2, documentCount: 0 })
  })

  it('[P0] should return correct counts for 3-level hierarchy', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const level1 = await asUser.mutation(api.folders.createFolder, { name: 'Level 1' })
    const level2 = await asUser.mutation(api.folders.createSubfolder, { name: 'Level 2', parentId: level1 })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Level 3a', parentId: level2 })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Level 3b', parentId: level2 })
    const counts = await asUser.query(api.folders.getFolderDescendantCounts, { id: level1 })
    expect(counts).toEqual({ subfolderCount: 3, documentCount: 0 })
  })

  it('[P1] should reject unauthenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Test' })
    await expect(
      t.query(api.folders.getFolderDescendantCounts, { id: folderId }),
    ).rejects.toThrow()
  })

  it('[P1] should reject another user\'s folder', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)
    const folderId = await asUser1.mutation(api.folders.createFolder, { name: 'Private' })
    const counts = await asUser2.query(api.folders.getFolderDescendantCounts, { id: folderId })
    expect(counts).toBeNull()
  })
})

describe('folders.listAllFolders', () => {
  it('[P0] should return all folders for authenticated user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 1', parentId })
    await asUser.mutation(api.folders.createSubfolder, { name: 'Child 2', parentId })

    const all = await asUser.query(api.folders.listAllFolders)
    expect(all).toHaveLength(3)
  })

  it('[P0] should be bounded with take(500)', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    for (let i = 0; i < 10; i++) {
      await asUser.mutation(api.folders.createFolder, { name: `Folder ${i}` })
    }

    const all = await asUser.query(api.folders.listAllFolders)
    expect(all.length).toBeLessThanOrEqual(500)
  })

  it('[P0] should return empty array for unauthenticated user', async () => {
    const t = convexTest(schema, modules)

    const all = await t.query(api.folders.listAllFolders)
    expect(all).toEqual([])
  })

  it('[P1] should not return folders from other users', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)

    await asUser1.mutation(api.folders.createFolder, { name: 'User1 Folder' })
    await asUser2.mutation(api.folders.createFolder, { name: 'User2 Folder' })

    const user1All = await asUser1.query(api.folders.listAllFolders)
    expect(user1All).toHaveLength(1)
    expect(user1All[0].name).toBe('User1 Folder')
  })
})

describe('folders.deleteFolder cascade (story 5.2)', () => {
  it('[P0] should delete all documents in folder and enqueue their cleanup', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Cascade' })

    const storageSuccessId = await t.run(async (ctx) => {
      return await ctx.storage.store(new Blob(['success'], { type: 'application/pdf' }))
    })
    const storageProcessingId = await t.run(async (ctx) => {
      return await ctx.storage.store(new Blob(['processing'], { type: 'application/pdf' }))
    })

    const docSuccessId = await asUser.mutation(api.documents.createDocument, {
      folderId,
      filename: 'success.pdf',
      fileId: storageSuccessId,
      fileSize: 1024,
    })
    await asUser.mutation(api.documents.createDocument, {
      folderId,
      filename: 'processing.pdf',
      fileId: storageProcessingId,
      fileSize: 512,
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(docSuccessId, {
        status: 'success',
        r2Key: `${TEST_IDENTITY.tokenIdentifier}/${docSuccessId}.txt`,
      })
    })

    const result = await asUser.mutation(api.folders.deleteFolder, { id: folderId })
    expect(result).toEqual({ deletedFolders: 1, deletedDocuments: 2 })

    const remainingDocs = await t.run(async (ctx) => {
      return (await ctx.db.query('documents').collect()).filter(
        (d) => d.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    expect(remainingDocs).toHaveLength(0)

    const remainingFolder = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(remainingFolder).toBeNull()

    const rows = await t.run(async (ctx) => {
      return await ctx.db
        .query('pendingCleanup')
        .withIndex('by_userId', (q) => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
        .collect()
    })
    const r2Rows = rows.filter((r) => r.kind === 'r2')
    const aiRows = rows.filter((r) => r.kind === 'ai-search')
    expect(r2Rows).toHaveLength(1)
    expect(aiRows).toHaveLength(1)
    expect(r2Rows[0].documentId).toBe(String(docSuccessId))
    expect(aiRows[0].documentId).toBe(String(docSuccessId))
  })

  it('[P0] should cascade into descendant folders and clean up their documents', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const rootId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })
    const childId = await asUser.mutation(api.folders.createSubfolder, {
      name: 'Child',
      parentId: rootId,
    })

    const s1 = await t.run(async (ctx) => ctx.storage.store(new Blob(['r'], { type: 'application/pdf' })))
    const s2 = await t.run(async (ctx) => ctx.storage.store(new Blob(['c'], { type: 'application/pdf' })))

    const rootDocId = await asUser.mutation(api.documents.createDocument, {
      folderId: rootId,
      filename: 'root.pdf',
      fileId: s1,
      fileSize: 100,
    })
    const childDocId = await asUser.mutation(api.documents.createDocument, {
      folderId: childId,
      filename: 'child.pdf',
      fileId: s2,
      fileSize: 100,
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(rootDocId, { status: 'success', r2Key: `${TEST_IDENTITY.tokenIdentifier}/r.txt` })
      await ctx.db.patch(childDocId, { status: 'success', r2Key: `${TEST_IDENTITY.tokenIdentifier}/c.txt` })
    })

    const result = await asUser.mutation(api.folders.deleteFolder, { id: rootId })
    expect(result).toEqual({ deletedFolders: 2, deletedDocuments: 2 })

    const docsLeft = await t.run(async (ctx) => {
      return (await ctx.db.query('documents').collect()).filter(
        (d) => d.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    expect(docsLeft).toHaveLength(0)

    const foldersLeft = await t.run(async (ctx) => {
      return (await ctx.db.query('folders').collect()).filter(
        (f) => f.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    expect(foldersLeft).toHaveLength(0)

    const rows = await t.run(async (ctx) => {
      return await ctx.db
        .query('pendingCleanup')
        .withIndex('by_userId', (q) => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
        .collect()
    })
    expect(rows.filter((r) => r.kind === 'r2')).toHaveLength(2)
    expect(rows.filter((r) => r.kind === 'ai-search')).toHaveLength(2)
  })

  it('[P0] should not touch another user\'s folder or documents', async () => {
    const t = convexTest(schema, modules)
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)

    const folderA = await asUserA.mutation(api.folders.createFolder, { name: 'A' })
    const folderB = await asUserB.mutation(api.folders.createFolder, { name: 'B' })

    const sA = await t.run(async (ctx) => ctx.storage.store(new Blob(['a'], { type: 'application/pdf' })))
    const sB = await t.run(async (ctx) => ctx.storage.store(new Blob(['b'], { type: 'application/pdf' })))

    const docA = await asUserA.mutation(api.documents.createDocument, {
      folderId: folderA, filename: 'a.pdf', fileId: sA, fileSize: 100,
    })
    const docB = await asUserB.mutation(api.documents.createDocument, {
      folderId: folderB, filename: 'b.pdf', fileId: sB, fileSize: 100,
    })

    await t.run(async (ctx) => {
      await ctx.db.patch(docA, { status: 'success', r2Key: `${TEST_IDENTITY.tokenIdentifier}/a.txt` })
      await ctx.db.patch(docB, { status: 'success', r2Key: `${OTHER_IDENTITY.tokenIdentifier}/b.txt` })
    })

    await asUserA.mutation(api.folders.deleteFolder, { id: folderA })

    const bFolder = await t.run(async (ctx) => ctx.db.get(folderB))
    expect(bFolder).not.toBeNull()

    const bDoc = await t.run(async (ctx) => ctx.db.get(docB))
    expect(bDoc).not.toBeNull()

    const bPending = await t.run(async (ctx) => {
      return await ctx.db
        .query('pendingCleanup')
        .withIndex('by_userId', (q) => q.eq('userId', OTHER_IDENTITY.tokenIdentifier))
        .collect()
    })
    expect(bPending).toHaveLength(0)
  })

  it('[P1] empty-folder delete enqueues no pendingCleanup rows', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Empty' })

    const result = await asUser.mutation(api.folders.deleteFolder, { id: folderId })
    expect(result).toEqual({ deletedFolders: 1, deletedDocuments: 0 })

    const rows = await t.run(async (ctx) => {
      return await ctx.db
        .query('pendingCleanup')
        .withIndex('by_userId', (q) => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
        .collect()
    })
    expect(rows).toHaveLength(0)
  })
})

describe('folders.deleteFolder bounded cascade (#634 & #639)', () => {
  it('[P0] deletes a 334+ nested/wide folder tree within scheduler limits and rejects writes into deleting descendants (#634)', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      const root = await asUser.mutation(api.folders.createFolder, { name: 'Root 334+' })
      const sibling = await asUser.mutation(api.folders.createFolder, { name: 'Unrelated Sibling' })
      let sampleChildId: any
      let sampleGrandchildId: any
      await t.run(async ctx => {
        for (let i = 0; i < 34; i++) {
          const child = await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: root,
            name: `Child ${i}`,
            documentCount: 0,
          })
          if (i === 0) sampleChildId = child
          for (let j = 0; j < 10; j++) {
            const grandchild = await ctx.db.insert('folders', {
              userId: TEST_IDENTITY.tokenIdentifier,
              parentId: child,
              name: `Grandchild ${i}-${j}`,
              documentCount: 0,
            })
            if (i === 0 && j === 0) sampleGrandchildId = grandchild
          }
        }
      })

      const deleted = await asUser.mutation(async ctx => ({
        value: await ctx.runMutation(api.folders.deleteFolder, { id: root }),
        metrics: await ctx.meta.getTransactionMetrics(),
      }))

      expect(deleted.value).toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })
      expect(deleted.metrics.functionsScheduled.used).toBe(1)

      // Immediate visibility and write rejection across the entire deleting subtree
      expect(await asUser.query(api.folders.getFolder, { id: root })).toBeNull()
      expect(await asUser.query(api.folders.getFolder, { id: sampleChildId })).toBeNull()
      expect(await asUser.query(api.folders.getFolder, { id: sampleGrandchildId })).toBeNull()
      expect(await asUser.query(api.folders.listChildFolders, { parentId: root })).toEqual([])
      expect(await asUser.query(api.folders.listChildFolders, { parentId: sampleChildId })).toEqual([])
      const visibleFolders = await asUser.query(api.folders.listAllFolders, {})
      expect(visibleFolders.map((f: any) => f._id)).toEqual([sibling])

      await expect(
        asUser.mutation(api.folders.createSubfolder, { name: 'Late Child', parentId: sampleChildId }),
      ).rejects.toThrow(/Parent folder not found/)
      await expect(
        asUser.mutation(api.folders.renameFolder, { id: sampleGrandchildId, name: 'Late Rename' }),
      ).rejects.toThrow(/Folder not found/)
      await expect(
        asUser.mutation(api.documents.createDocumentFromText, {
          folderId: sampleGrandchildId,
          filename: 'late.md',
          text: 'should fail',
        }),
      ).rejects.toThrow(/Folder not found/)

      // Drain every batch manually to verify per-batch scheduling bounds
      const job = await t.run(ctx =>
        ctx.db.query('folderDeletionJobs').withIndex('by_rootFolderId', q => q.eq('rootFolderId', root)).unique(),
      )
      expect(job).not.toBeNull()
      let batchCount = 0
      while (true) {
        const currentJob = await t.run(ctx => ctx.db.get(job!._id))
        if (!currentJob) break
        batchCount++
        expect(batchCount).toBeLessThan(100)
        const step = await t.mutation(async ctx => ({
          value: await ctx.runMutation(internal.folders.runFolderDeletionBatch, {
            jobId: currentJob._id,
            generation: currentJob.generation,
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        }))
        expect(step.metrics.functionsScheduled.used).toBeLessThan(100)
        expect(step.metrics.bytesRead.used).toBeLessThan(12 * 1024 * 1024)
        if (step.value.state === 'complete') break
      }

      await t.finishAllScheduledFunctions(vi.runAllTimers)

      const remainingFolders = await t.run(ctx =>
        ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect(),
      )
      expect(remainingFolders.map((f: any) => f._id)).toEqual([sibling])
      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P0] deletes a folder with 17+ large documents within per-transaction read-byte limits and cleans storage + pendingCleanup (#639)', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Heavy Documents' })
      const unrelatedFolder = await asUser.mutation(api.folders.createFolder, { name: 'Keep Me' })
      const largeUrl = `https://example.com/${'a'.repeat(950_000)}`

      const createdDocIds: any[] = []
      const storageIds: any[] = []
      for (let i = 0; i < 18; i++) {
        const docId = await asUser.mutation(api.documents.createDocumentFromSource, {
          folderId,
          filename: `large-doc-${i}.html`,
          sourceType: 'website',
          sourceUrl: largeUrl,
        })
        createdDocIds.push(docId)
        if (i < 4) {
          const fileId = await t.run(ctx => ctx.storage.store(new Blob([`blob-${i}`], { type: 'text/plain' })))
          storageIds.push(fileId)
          await t.run(ctx => ctx.db.patch(docId, {
            status: 'success',
            fileId,
            r2Key: `${TEST_IDENTITY.tokenIdentifier}/${docId}.txt`,
          }))
        }
      }

      const unrelatedDocId = await asUser.mutation(api.documents.createDocumentFromSource, {
        folderId: unrelatedFolder,
        filename: 'keep.html',
        sourceType: 'website',
        sourceUrl: 'https://example.com/keep',
      })

      const deleted = await asUser.mutation(async ctx => ({
        value: await ctx.runMutation(api.folders.deleteFolder, { id: folderId }),
        metrics: await ctx.meta.getTransactionMetrics(),
      }))

      expect(deleted.value).toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })
      expect(deleted.metrics.bytesRead.used).toBeLessThan(12 * 1024 * 1024)
      expect(deleted.metrics.functionsScheduled.used).toBe(1)
      expect(await asUser.query(api.folders.getFolder, { id: folderId })).toBeNull()
      expect(await asUser.query(api.documents.listDocumentsByFolder, { folderId })).toEqual([])

      // Moving a document out of the deleting folder must be rejected immediately
      await expect(
        asUser.mutation(api.documents.moveDocument, {
          id: createdDocIds[0],
          destinationFolderId: unrelatedFolder,
        }),
      ).rejects.toThrow(/Document not found/)

      // Step through cascade batches directly to verify every single transaction respects byte limits
      const job = await t.run(ctx =>
        ctx.db.query('folderDeletionJobs').withIndex('by_rootFolderId', q => q.eq('rootFolderId', folderId)).unique(),
      )
      expect(job).not.toBeNull()
      while (true) {
        const currentJob = await t.run(ctx => ctx.db.get(job!._id))
        if (!currentJob) break
        const step = await t.mutation(async ctx => ({
          value: await ctx.runMutation(internal.folders.runFolderDeletionBatch, {
            jobId: currentJob._id,
            generation: currentJob.generation,
          }),
          metrics: await ctx.meta.getTransactionMetrics(),
        }))
        expect(step.metrics.bytesRead.used).toBeLessThan(12 * 1024 * 1024)
        expect(step.metrics.functionsScheduled.used).toBeLessThan(100)
        if (step.value.state === 'complete') break
      }

      const remainingDocs = await t.run(ctx =>
        ctx.db.query('documents').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect(),
      )
      expect(remainingDocs.map((d: any) => d._id)).toEqual([unrelatedDocId])

      const remainingFolders = await t.run(ctx =>
        ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect(),
      )
      expect(remainingFolders.map((f: any) => f._id)).toEqual([unrelatedFolder])

      for (const fileId of storageIds) {
        expect(await t.run(ctx => ctx.storage.getUrl(fileId))).toBeNull()
      }

      const pendingRows = await t.run(ctx =>
        ctx.db.query('pendingCleanup').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect(),
      )
      expect(pendingRows.filter(r => r.kind === 'r2')).toHaveLength(4)
      expect(pendingRows.filter(r => r.kind === 'ai-search')).toHaveLength(4)

      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P0] is idempotent across stale generations, resumes stalled jobs, and isolates other owners', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUserA = t.withIdentity(TEST_IDENTITY)
      const asUserB = t.withIdentity(OTHER_IDENTITY)

      const rootA = await asUserA.mutation(api.folders.createFolder, { name: 'User A Large' })
      const rootB = await asUserB.mutation(api.folders.createFolder, { name: 'User B Safe' })
      const childB = await asUserB.mutation(api.folders.createSubfolder, { name: 'User B Child', parentId: rootB })

      await t.run(async ctx => {
        for (let i = 0; i < 20; i++) {
          const child = await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: rootA,
            name: `A-Child-${i}`,
            documentCount: 0,
          })
          await ctx.db.insert('audioOverviewRooms', {
            userId: TEST_IDENTITY.tokenIdentifier,
            folderId: child,
            title: `Room ${i}`,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          })
        }
      })

      const started = await asUserA.mutation(api.folders.deleteFolder, { id: rootA })
      expect(started).toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })

      const job = (await t.run(ctx =>
        ctx.db.query('folderDeletionJobs').withIndex('by_rootFolderId', q => q.eq('rootFolderId', rootA)).unique(),
      ))!
      expect(job).not.toBeNull()

      // Stale generation invocation is a safe no-op
      const staleResult = await t.mutation(internal.folders.runFolderDeletionBatch, {
        jobId: job._id,
        generation: 999,
      })
      expect(staleResult).toEqual({ state: 'stale' })

      // Advance one batch, then simulate a stalled job (>15 minutes old)
      const firstBatch = await t.mutation(internal.folders.runFolderDeletionBatch, {
        jobId: job._id,
        generation: job.generation,
      })
      expect(firstBatch.state).toBe('running')

      await t.run(ctx => ctx.db.patch(job._id, { updatedAt: Date.now() - 20 * 60 * 1000 }))
      const resumed = await t.mutation(internal.folders.resumeStaleFolderDeletionJobs, {})
      expect(resumed).toEqual({ resumed: 1 })

      // Drain scheduled functions to completion
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Post-completion invocation is idempotent
      const afterDone = await t.mutation(internal.folders.runFolderDeletionBatch, { jobId: job._id })
      expect(afterDone).toEqual({ state: 'complete' })

      // User A's folders, rooms, and job rows are completely gone
      expect(await t.run(ctx => ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('audioOverviewRooms').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])

      // User B's folders are completely untouched
      const userBFolders = await asUserB.query(api.folders.listAllFolders, {})
      expect(userBFolders.map((f: any) => f._id).sort()).toEqual([rootB, childB].sort())
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P1] delegates cleanly when account deletion starts mid-cascade', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      const root = await asUser.mutation(api.folders.createFolder, { name: 'Root Mid Account Delete' })
      await t.run(async ctx => {
        for (let i = 0; i < 25; i++) {
          await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: root,
            name: `Child ${i}`,
            documentCount: 0,
          })
        }
      })

      await asUser.mutation(api.folders.deleteFolder, { id: root })
      const job = (await t.run(ctx =>
        ctx.db.query('folderDeletionJobs').withIndex('by_rootFolderId', q => q.eq('rootFolderId', root)).unique(),
      ))!
      expect(job).not.toBeNull()

      // Start account deletion tombstone while folder deletion is still active
      await t.run(ctx => ctx.db.insert('accountDeletionJobs', {
        userId: TEST_IDENTITY.tokenIdentifier,
        status: 'active',
        phase: 'folders',
        startedAt: Date.now(),
        updatedAt: Date.now(),
      }))

      const result = await t.mutation(internal.folders.runFolderDeletionBatch, {
        jobId: job._id,
        generation: job.generation,
      })
      expect(result).toEqual({ state: 'delegated' })
      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P1] returns state=delegating when >32 queue rows exist under an accountDeletionJobs tombstone, then delegated', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      const root = await asUser.mutation(api.folders.createFolder, { name: 'Big Delegating Root' })
      const now = Date.now()
      const jobId = await t.run(async ctx => {
        const jId = await ctx.db.insert('folderDeletionJobs', {
          userId: TEST_IDENTITY.tokenIdentifier,
          rootFolderId: root,
          status: 'active',
          generation: 1,
          reportRevokedAt: null,
          anyCleanupEnqueued: false,
          deletedFolders: 1,
          deletedDocuments: 0,
          createdAt: now,
          updatedAt: now,
        })
        for (let i = 0; i < 40; i++) {
          const childId = await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: root,
            name: `Queued Child ${i}`,
            documentCount: 0,
          })
          await ctx.db.insert('folderDeletionQueue', {
            jobId: jId,
            userId: TEST_IDENTITY.tokenIdentifier,
            folderId: childId,
            stage: 'discover',
            updatedAt: now,
          })
        }
        await ctx.db.insert('accountDeletionJobs', {
          userId: TEST_IDENTITY.tokenIdentifier,
          status: 'active',
          phase: 'folders',
          startedAt: now,
          updatedAt: now,
        })
        return jId
      })

      const first = await t.mutation(internal.folders.runFolderDeletionBatch, { jobId, generation: 1 })
      expect(first).toEqual({ state: 'delegating' })
      expect((await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).length).toBe(8)

      const second = await t.mutation(internal.folders.runFolderDeletionBatch, { jobId, generation: 2 })
      expect(second).toEqual({ state: 'delegated' })
      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P1] accountDeletion.runDeletionBatch drains >8 folderDeletionQueue rows, folderDeletionJobs, and remaining folders', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const now = Date.now()
      const userId = TEST_IDENTITY.tokenIdentifier
      await t.run(async ctx => {
        const root = await ctx.db.insert('folders', { userId, name: 'Leftover Root', documentCount: 0 })
        const folderJobId = await ctx.db.insert('folderDeletionJobs', {
          userId,
          rootFolderId: root,
          status: 'active',
          generation: 1,
          reportRevokedAt: null,
          anyCleanupEnqueued: false,
          deletedFolders: 1,
          deletedDocuments: 0,
          createdAt: now,
          updatedAt: now,
        })
        for (let i = 0; i < 12; i++) {
          const child = await ctx.db.insert('folders', {
            userId,
            parentId: root,
            name: `Leftover Child ${i}`,
            documentCount: 0,
          })
          await ctx.db.insert('folderDeletionQueue', {
            jobId: folderJobId,
            userId,
            folderId: child,
            stage: 'discover',
            updatedAt: now,
          })
        }
        await ctx.db.insert('accountDeletionJobs', {
          userId,
          status: 'active',
          phase: 'folders',
          startedAt: now,
          updatedAt: now,
        })
      })

      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      expect(await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folderDeletionJobs').collect())).toEqual([])
      expect(await t.run(ctx => ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', userId)).collect())).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P1] spills >100 audioOverviewRooms on inline folder deletion via skipCleanup without duplicating cleanup schedules', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Many Audio Rooms' })
      const now = Date.now()
      await t.run(async ctx => {
        for (let i = 0; i < 135; i++) {
          await ctx.db.insert('audioOverviewRooms', {
            userId: TEST_IDENTITY.tokenIdentifier,
            folderId,
            title: `Room ${i}`,
            createdAt: now,
            updatedAt: now,
          })
        }
      })

      const result = await asUser.mutation(api.folders.deleteFolder, { id: folderId })
      expect(result).toEqual({ deletedFolders: 1, deletedDocuments: 0 })

      const queueRows = await t.run(ctx => ctx.db.query('folderDeletionQueue').collect())
      expect(queueRows).toHaveLength(1)
      expect(queueRows[0]).toMatchObject({ folderId, stage: 'audioRooms', skipCleanup: true })

      const scheduledBefore = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
      const foundationBefore = scheduledBefore.filter(fn => fn.name === 'learnV2Retention:deleteFolderFoundation').length
      const manifestBefore = scheduledBefore.filter(fn => fn.name === 'learnV2Retention:purgeFolderManifestFolder').length
      const overviewsBefore = scheduledBefore.filter(fn => fn.name === 'audioOverviews:deleteFolderOverviews').length
      expect([foundationBefore, manifestBefore, overviewsBefore]).toEqual([1, 1, 1])

      // Drain only runFolderDeletionBatch manually without running other scheduled jobs,
      // verifying no additional folder cleanup schedules are emitted by skipCleanup spillover.
      const job = (await t.run(ctx => ctx.db.query('folderDeletionJobs').unique()))!
      let gen = job.generation
      let state = 'running'
      for (let i = 0; i < 10 && state === 'running'; i++) {
        const step = await t.mutation(internal.folders.runFolderDeletionBatch, { jobId: job._id, generation: gen })
        state = step.state
        gen++
      }
      expect(state).toBe('complete')

      const remainingRooms = await t.run(ctx =>
        ctx.db.query('audioOverviewRooms')
          .withIndex('by_userId_and_folderId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier).eq('folderId', folderId))
          .collect(),
      )
      expect(remainingRooms).toEqual([])

      const scheduledAfter = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
      expect(scheduledAfter.filter(fn => fn.name === 'learnV2Retention:deleteFolderFoundation').length).toBe(1)
      expect(scheduledAfter.filter(fn => fn.name === 'learnV2Retention:purgeFolderManifestFolder').length).toBe(1)
      expect(scheduledAfter.filter(fn => fn.name === 'audioOverviews:deleteFolderOverviews').length).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P0] immediately blocks published V2 share links, publishOverview, prepareAudioOverviewSourceRepair, Learn V2, dataExport, and active audio tasks mid-cascade', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('AUDIO_OVERVIEW_WORKER_TOKEN', 'test-audio-overview-worker-token-00000000')
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      await asUser.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: TEST_IDENTITY.tokenIdentifier, enabled: true })

      const root = await asUser.mutation(api.folders.createFolder, { name: 'Cascade Security Root' })
      const child = await asUser.mutation(api.folders.createSubfolder, { name: 'Cascade Security Child', parentId: root })
      const survivor = await asUser.mutation(api.folders.createFolder, { name: 'Live Survivor Folder' })
      const now = Date.now()

      const seeded = await t.run(async ctx => {
        // Force bounded cascade (>16 folders under root)
        for (let i = 0; i < 20; i++) {
          await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: root,
            name: `Extra ${i}`,
            documentCount: 0,
          })
        }
        const docId = await ctx.db.insert('documents', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: child,
          filename: 'child-source.txt',
          fileSize: 128,
          status: 'success',
          sourceRevision: 'source.r1',
          contentHash: 'a'.repeat(64),
          r2Key: 'fixture/child-source',
        })
        const audioFileId = await ctx.storage.store(new Blob(['audio']))
        const teaching = await seedTeachingReads(ctx, TEST_IDENTITY.tokenIdentifier, child, docId, audioFileId)
        const unpublishedOverviewId = await ctx.db.insert('audioOverviews', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: child,
          title: 'Unpublished Child Audio',
          taskId: teaching.jobId ? (await ctx.db.get(teaching.jobId))!.taskId : (await ctx.db.query('tasks').first())!._id,
          status: 'ready',
          sourceDocumentIds: [docId],
          turns: [{ speaker: 'host_a', text: 'hello', audioFileId, durationMs: 1000 }],
          voiceProfile: { hostA: 'a', hostB: 'b' },
          totalDurationMs: 1000,
        })
        // Active task in child folder + active task in survivor folder referencing child doc
        const childTaskId = await ctx.db.insert('tasks', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: child,
          type: 'audio-overview-generation',
          title: 'Child Folder Audio Task',
          status: 'running',
          createdAt: now,
          updatedAt: now,
        })
        const crossFolderTaskId = await ctx.db.insert('tasks', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: survivor,
          type: 'audio-overview-generation',
          title: 'Cross Folder Doc Task',
          status: 'pending',
          audioOverviewRequest: {
            scope: { mode: 'explicit', documentIds: [docId] },
            documents: [{
              documentId: docId,
              folderId: child,
              filename: 'child-source.txt',
              r2Key: 'fixture/child-source',
              contentHash: 'a'.repeat(64),
              sourceRevision: 'source.r1',
            }],
            preferences: { lengthMinutes: 5, complexity: 'beginner' },
            voiceProfile: { hostA: 'asteria', hostB: 'orion' },
            quotaDate: '2027-01-01',
          },
          createdAt: now,
          updatedAt: now,
        })
        const voidId = await ctx.db.insert('learningVoids', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: child,
          title: 'Child Void',
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
        return { docId, teaching, unpublishedOverviewId, childTaskId, crossFolderTaskId, voidId }
      })

      // Before deletion: V2 share link resolves
      expect(await t.query(api.audioOverviewV2.getPlaybackByShareToken, { token: seeded.teaching.token })).not.toBeNull()
      expect(await t.query(api.audioOverviewV2.resolveMediaByShareToken, { token: seeded.teaching.token })).not.toBeNull()

      // Start bounded deletion without running background batches yet
      const deleted = await asUser.mutation(api.folders.deleteFolder, { id: root })
      expect(deleted).toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })

      // P0 #2: Public share links and owner playback/media/publish are immediately blocked mid-cascade
      expect(await t.query(api.audioOverviewV2.getPlaybackByShareToken, { token: seeded.teaching.token })).toBeNull()
      expect(await t.query(api.audioOverviewV2.resolveMediaByShareToken, { token: seeded.teaching.token })).toBeNull()
      expect(await asUser.query(api.audioOverviewV2.getPlaybackForOwner, { overviewId: seeded.teaching.overviewId })).toBeNull()
      expect(await asUser.query(api.audioOverviewV2.resolveMediaForOwner, { artifactId: seeded.teaching.artifactId })).toBeNull()
      await expect(
        asUser.mutation(api.audioOverviews.publishOverview, { id: seeded.unpublishedOverviewId }),
      ).rejects.toThrow(/Audio overview not found/)

      // P1 #3: Source repair & countsByFolder immediately reject/hide child doc mid-cascade
      await expect(
        asUser.mutation(api.documents.prepareAudioOverviewSourceRepair, {
          documentId: seeded.docId,
          expectedR2Key: 'fixture/child-source',
          contentHash: 'b'.repeat(64),
          sourceRevision: `sha256:${'b'.repeat(64)}`,
          orchestrationToken: 'test-audio-overview-worker-token-00000000',
        }),
      ).rejects.toThrow(/Document not found/)
      expect(await asUser.query(api.documents.countsByFolder, {})).toEqual([])

      // P1 #3: Both active audio tasks (child folder + cross-folder referencing child doc) were cancelled synchronously
      const childTask = await t.run(ctx => ctx.db.get(seeded.childTaskId))
      const crossTask = await t.run(ctx => ctx.db.get(seeded.crossFolderTaskId))
      expect(childTask?.status).toBe('cancelled')
      expect(crossTask?.status).toBe('cancelled')

      // P1 #3: Learn V2 immediately hides void in deleting subtree
      expect(await asUser.query(api.learnV2Journey.getMission, { learningVoidId: seeded.voidId })).toBeNull()

      // P1 #3: dataExport excludes deleting subtree rows across folders, documents, audioOverviews, learningVoids
      const authorizationId = await authorizeExport(asUser)
      const exportedFolders = await asUser.query(api.dataExport.getUserDataPage, {
        authorizationId,
        collection: 'folders',
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(exportedFolders.page.map((f: any) => f._id)).toEqual([survivor])
      const exportedDocs = await asUser.query(api.dataExport.getUserDataPage, {
        authorizationId,
        collection: 'documents',
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(exportedDocs.page).toEqual([])
      const exportedOverviews = await asUser.query(api.dataExport.getUserDataPage, {
        authorizationId,
        collection: 'audioOverviews',
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(exportedOverviews.page).toEqual([])
      const exportedVoids = await asUser.query(api.dataExport.getUserDataPage, {
        authorizationId,
        collection: 'learningVoids',
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(exportedVoids.page).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  }, 30_000)

  it('[P1] listLearningVoids immediately hides a Learning Void inside a deleting parent folder mid-cascade', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    try {
      const t = convexTest(schema, modules)
      const asUser = t.withIdentity(TEST_IDENTITY)
      await t.run(async ctx => {
        await ctx.db.insert('users', {
          tokenIdentifier: TEST_IDENTITY.tokenIdentifier,
          name: TEST_IDENTITY.name,
          email: TEST_IDENTITY.email,
          learnV2Entitlement: { enabled: true, updatedAt: Date.now() },
        })
      })
      const root = await asUser.mutation(api.folders.createFolder, { name: 'Deleting Parent' })
      const child = await asUser.mutation(api.folders.createSubfolder, { parentId: root, name: 'Child Subfolder' })
      const survivor = await asUser.mutation(api.folders.createFolder, { name: 'Live Survivor' })
      const { childVoidId, liveVoidId } = await t.run(async ctx => {
        const now = Date.now()
        for (let i = 0; i < 32; i++) {
          await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: root,
            name: `Extra ${i}`,
            documentCount: 0,
          })
        }
        const childVoidId = await ctx.db.insert('learningVoids', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: child,
          title: 'Child Void',
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
        const liveVoidId = await ctx.db.insert('learningVoids', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId: survivor,
          title: 'Live Void',
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        })
        return { childVoidId, liveVoidId }
      })

      const before = await asUser.query(api.learnV2Lifecycle.listLearningVoids, {
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(before.page.map(v => v._id).sort()).toEqual([childVoidId, liveVoidId].sort())

      const deleted = await asUser.mutation(api.folders.deleteFolder, { id: root })
      expect(deleted).toEqual({ deletedFolders: 1, deletedDocuments: 0, pending: true })
      expect(await t.run(ctx => ctx.db.get(child))).not.toBeNull()

      const after = await asUser.query(api.learnV2Lifecycle.listLearningVoids, {
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(after.page.map(v => v._id)).toEqual([liveVoidId])
    } finally {
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  })

  it('[P2] listAllFolders does not starve newer live folders when >500 older dead folder rows are mid-cascade', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(TEST_IDENTITY)
      const root = await asUser.mutation(api.folders.createFolder, { name: 'Huge Deleting Root' })
      await t.run(async ctx => {
        for (let i = 0; i < 510; i++) {
          await ctx.db.insert('folders', {
            userId: TEST_IDENTITY.tokenIdentifier,
            parentId: root,
            name: `Dead Child ${i}`,
            documentCount: 0,
          })
        }
      })
      const newerLive = await asUser.mutation(api.folders.createFolder, { name: 'Newer Live Folder' })

      // Start bounded cascade without running background batches yet
      await asUser.mutation(api.folders.deleteFolder, { id: root })

      const listed = await asUser.query(api.folders.listAllFolders, {})
      expect(listed.map((f: any) => f._id)).toEqual([newerLive])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

describe('folders.createFolder metadata', () => {
  it('[P0] persists description, color, and icon when provided', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const id = await asUser.mutation(api.folders.createFolder, {
      name: 'Quantum Physics',
      description: 'Study notes and problem sets',
      color: 'iris',
      icon: 'atom',
    })

    const folder = await asUser.query(api.folders.getFolder, { id })
    expect(folder!.description).toBe('Study notes and problem sets')
    expect(folder!.color).toBe('iris')
    expect(folder!.icon).toBe('atom')
  })

  it('[P0] applies defaults when metadata is omitted', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const id = await asUser.mutation(api.folders.createFolder, { name: 'Scratch' })

    const folder = await asUser.query(api.folders.getFolder, { id })
    expect(folder!.color).toBe('slate-tide')
    expect(folder!.icon).toBe('folder')
    expect(folder!.description).toBe('')
  })

  it('[P0] rejects an invalid color key', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await expect(
      asUser.mutation(api.folders.createFolder, { name: 'X', color: 'hotpink' }),
    ).rejects.toThrow(/Invalid color/)
  })

  it('[P0] rejects an invalid icon key', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await expect(
      asUser.mutation(api.folders.createFolder, { name: 'X', icon: 'tardis' }),
    ).rejects.toThrow(/Invalid icon/)
  })

  it('[P1] rejects description longer than 280 chars', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    await expect(
      asUser.mutation(api.folders.createFolder, {
        name: 'X',
        description: 'x'.repeat(281),
      }),
    ).rejects.toThrow()
  })
})

describe('folders.createSubfolder metadata', () => {
  it('[P0] persists metadata and validates color/icon', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)

    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })
    const childId = await asUser.mutation(api.folders.createSubfolder, {
      name: 'Kid',
      parentId,
      color: 'jade',
      icon: 'leaf',
    })

    const child = await asUser.query(api.folders.getFolder, { id: childId })
    expect(child!.color).toBe('jade')
    expect(child!.icon).toBe('leaf')
    expect(child!.description).toBe('')
  })

  it('[P0] rejects invalid color on subfolder', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const parentId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })

    await expect(
      asUser.mutation(api.folders.createSubfolder, {
        name: 'Kid',
        parentId,
        color: 'neon',
      }),
    ).rejects.toThrow(/Invalid color/)
  })
})

describe('folders.updateFolder', () => {
  it('[P0] patches name only', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const id = await asUser.mutation(api.folders.createFolder, { name: 'Before' })

    await asUser.mutation(api.folders.updateFolder, { id, name: 'After' })

    const folder = await asUser.query(api.folders.getFolder, { id })
    expect(folder!.name).toBe('After')
    expect(folder!.color).toBe('slate-tide')
  })

  it('[P0] patches color without touching icon', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const id = await asUser.mutation(api.folders.createFolder, {
      name: 'X',
      color: 'ember',
      icon: 'atom',
    })

    await asUser.mutation(api.folders.updateFolder, { id, color: 'jade' })

    const folder = await asUser.query(api.folders.getFolder, { id })
    expect(folder!.color).toBe('jade')
    expect(folder!.icon).toBe('atom')
  })

  it('[P0] rejects invalid color', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const id = await asUser.mutation(api.folders.createFolder, { name: 'X' })

    await expect(
      asUser.mutation(api.folders.updateFolder, { id, color: 'bogus' }),
    ).rejects.toThrow(/Invalid color/)
  })

  it('[P0] rejects invalid icon', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const id = await asUser.mutation(api.folders.createFolder, { name: 'X' })

    await expect(
      asUser.mutation(api.folders.updateFolder, { id, icon: 'nope' }),
    ).rejects.toThrow(/Invalid icon/)
  })

  it('[P1] rejects another users folder', async () => {
    const t = convexTest(schema, modules)
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)
    const id = await asUserA.mutation(api.folders.createFolder, { name: 'A' })

    await expect(
      asUserB.mutation(api.folders.updateFolder, { id, name: 'hijacked' }),
    ).rejects.toThrow()
  })

  it('[P1] rejects unauthenticated caller', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const id = await asUser.mutation(api.folders.createFolder, { name: 'X' })

    await expect(
      t.mutation(api.folders.updateFolder, { id, name: 'Y' }),
    ).rejects.toThrow()
  })
})

describe('folders.backfillFolderDefaults', () => {
  it('[P0] patches legacy folders missing color/icon/description', async () => {
    const t = convexTest(schema, modules)

    const legacyId = await t.run(async (ctx) => {
      return await ctx.db.insert('folders', {
        userId: 'user_legacy',
        name: 'Legacy',
        parentId: undefined,
        documentCount: 0,
      })
    })

    const first = await t.mutation(internal.folders.backfillFolderDefaults, {})
    expect(first.patched).toBeGreaterThanOrEqual(1)

    const legacy = await t.run(async (ctx) => ctx.db.get(legacyId))
    expect(legacy!.color).toBe('slate-tide')
    expect(legacy!.icon).toBe('folder')
    expect(legacy!.description).toBe('')
  })

  it('[P0] is idempotent — second run patches zero rows', async () => {
    const t = convexTest(schema, modules)

    await t.run(async (ctx) => {
      await ctx.db.insert('folders', {
        userId: 'user_legacy',
        name: 'Legacy',
        parentId: undefined,
        documentCount: 0,
      })
    })

    await t.mutation(internal.folders.backfillFolderDefaults, {})
    const second = await t.mutation(internal.folders.backfillFolderDefaults, {})
    expect(second.patched).toBe(0)
  })
})

describe('folders.listSubtree', () => {
  it('[P0] returns subfolders and successful files owned by user', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const rootId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })
    const subId = await asUser.mutation(api.folders.createSubfolder, {
      parentId: rootId,
      name: 'Sub',
    })

    await t.run(async (ctx) => {
      const fileId = await ctx.storage.store(new Blob(['pdf'], { type: 'application/pdf' }))
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: rootId,
        filename: 'root.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 100,
      })
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: subId,
        filename: 'sub.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 200,
      })
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: rootId,
        filename: 'processing.pdf',
        fileId: fileId as any,
        status: 'processing',
        fileSize: 50,
      })
    })

    const result = await asUser.query(api.folders.listSubtree, { folderId: rootId })
    expect(result.subfolders).toHaveLength(1)
    expect(result.subfolders[0]!.name).toBe('Sub')
    expect(result.subfolders[0]!.descendantFileCount).toBe(1)
    expect(result.files).toHaveLength(1)
    expect(result.files[0]!.filename).toBe('root.pdf')
  })

  it('[P0] returns empty when folder belongs to another user', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)
    const otherRoot = await asUser2.mutation(api.folders.createFolder, { name: 'Other' })

    const result = await asUser1.query(api.folders.listSubtree, { folderId: otherRoot })
    expect(result.subfolders).toEqual([])
    expect(result.files).toEqual([])
  })
})

describe('folders.searchScopeItems', () => {
  it('[P0] returns the full scope inventory for frontend-first filtering', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const rootId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })
    const subId = await asUser.mutation(api.folders.createSubfolder, {
      parentId: rootId,
      name: 'Week 1',
    })

    await t.run(async (ctx) => {
      const fileId = await ctx.storage.store(new Blob(['pdf'], { type: 'application/pdf' }))
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: rootId,
        filename: 'overview.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 100,
      })
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: subId,
        filename: 'lecture-1.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 200,
      })
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: subId,
        filename: 'draft.pdf',
        fileId: fileId as any,
        status: 'processing',
        fileSize: 50,
      })
    })

    const result = await asUser.query(api.folders.searchScopeItems, {
      rootFolderId: rootId,
      search: '',
    })

    expect(result.folders).toHaveLength(2)
    expect(result.folders[0]!.name).toBe('Root')
    expect(result.folders[1]!.name).toBe('Week 1')
    expect(result.folders[1]!.descendantFileCount).toBe(1)
    expect(result.files.map((file: any) => file.filename)).toEqual(['overview.pdf', 'lecture-1.pdf'])
  })
})

describe('folders.resolveScope', () => {
  it('[P0] expands folders into descendant documents and deduplicates with fileIds', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const rootId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })
    const subId = await asUser.mutation(api.folders.createSubfolder, {
      parentId: rootId,
      name: 'Sub',
    })

    let rootDoc: any, subDoc: any
    await t.run(async (ctx) => {
      const fileId = await ctx.storage.store(new Blob(['pdf'], { type: 'application/pdf' }))
      rootDoc = await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: rootId,
        filename: 'root.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 100,
      })
      subDoc = await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: subId,
        filename: 'sub.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 200,
      })
    })

    const result = await asUser.query(api.folders.resolveScope, {
      folderIds: [rootId],
      fileIds: [rootDoc, subDoc],
    })
    expect(result.documentIds).toHaveLength(2)
    expect(result.documentIds).toContain(rootDoc)
    expect(result.documentIds).toContain(subDoc)
    expect(result.ownedFolderIds).toEqual([rootId])
  })

  it('[P0] ignores folders and files not owned by caller', async () => {
    const t = convexTest(schema, modules)
    const asUser1 = t.withIdentity(TEST_IDENTITY)
    const asUser2 = t.withIdentity(OTHER_IDENTITY)
    const otherRoot = await asUser2.mutation(api.folders.createFolder, { name: 'Other' })

    let otherDoc: any
    await t.run(async (ctx) => {
      const fileId = await ctx.storage.store(new Blob(['pdf'], { type: 'application/pdf' }))
      otherDoc = await ctx.db.insert('documents', {
        userId: OTHER_IDENTITY.tokenIdentifier,
        folderId: otherRoot,
        filename: 'other.pdf',
        fileId: fileId as any,
        status: 'success',
        fileSize: 100,
      })
    })

    const result = await asUser1.query(api.folders.resolveScope, {
      folderIds: [otherRoot],
      fileIds: [otherDoc],
    })
    expect(result.documentIds).toEqual([])
    expect(result.ownedFolderIds).toEqual([])
  })

  it('[P0] excludes documents that are not successfully indexed', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const rootId = await asUser.mutation(api.folders.createFolder, { name: 'Root' })

    await t.run(async (ctx) => {
      const fileId = await ctx.storage.store(new Blob(['pdf'], { type: 'application/pdf' }))
      await ctx.db.insert('documents', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: rootId,
        filename: 'failed.pdf',
        fileId: fileId as any,
        status: 'failed',
        fileSize: 100,
      })
    })

    const result = await asUser.query(api.folders.resolveScope, { folderIds: [rootId] })
    expect(result.documentIds).toEqual([])
    expect(result.ownedFolderIds).toEqual([rootId])
  })
})

describe('folders.setPreferredMainPane (Phase 5A)', () => {
  it('[P0] rejects unauthenticated callers', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'F' })
    await expect(
      t.mutation(api.folders.setPreferredMainPane, { folderId, pane: 'chat' }),
    ).rejects.toThrow(/Unauthenticated/)
  })

  it('[P0] rejects non-owners', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(TEST_IDENTITY)
    const asB = t.withIdentity(OTHER_IDENTITY)
    const folderId = await asA.mutation(api.folders.createFolder, { name: 'F' })
    await expect(
      asB.mutation(api.folders.setPreferredMainPane, { folderId, pane: 'podcast' }),
    ).rejects.toThrow(/not found/)
  })

  it('[P0] persists chat and podcast values for owner', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'F' })

    await asUser.mutation(api.folders.setPreferredMainPane, { folderId, pane: 'podcast' })
    let row = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(row?.preferredMainPane).toBe('podcast')

    await asUser.mutation(api.folders.setPreferredMainPane, { folderId, pane: 'chat' })
    row = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(row?.preferredMainPane).toBe('chat')
  })
})

describe('folders.setReferenceScope (Phase 5A)', () => {
  it('[P0] rejects unauthenticated', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'F' })
    await expect(
      t.mutation(api.folders.setReferenceScope, { folderId, scope: undefined }),
    ).rejects.toThrow(/Unauthenticated/)
  })

  it('[P0] rejects non-owners', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(TEST_IDENTITY)
    const asB = t.withIdentity(OTHER_IDENTITY)
    const folderId = await asA.mutation(api.folders.createFolder, { name: 'F' })
    await expect(
      asB.mutation(api.folders.setReferenceScope, { folderId, scope: undefined }),
    ).rejects.toThrow(/not found/)
  })

  it('[P0] silently drops non-owned folders from scope', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(TEST_IDENTITY)
    const asB = t.withIdentity(OTHER_IDENTITY)
    const myFolder = await asA.mutation(api.folders.createFolder, { name: 'Mine' })
    const theirFolder = await asB.mutation(api.folders.createFolder, { name: 'Theirs' })
    const result = await asA.mutation(api.folders.setReferenceScope, {
      folderId: myFolder,
      scope: { folderIds: [theirFolder], fileIds: [] },
    })
    expect(result.cleared).toBe(true)
  })

  it('[P0] persists owned-folder + owned-file scope', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Parent' })
    const sub = await asUser.mutation(api.folders.createSubfolder, { parentId: folderId, name: 'Sub' })

    const fileId = await t.run(async (ctx) => {
      return ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }))
    })
    const docId = await t.run(async (ctx) => ctx.db.insert('documents', {
      userId: TEST_IDENTITY.tokenIdentifier,
      folderId: sub,
      filename: 'a.pdf',
      fileId: fileId as any,
      status: 'success',
      fileSize: 3,
    }))

    await asUser.mutation(api.folders.setReferenceScope, {
      folderId,
      scope: { folderIds: [sub], fileIds: [docId] },
    })
    const row = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(row?.referenceScope?.folderIds).toContain(sub)
    expect(row?.referenceScope?.fileIds).toContain(docId)
  })

  it('[P0] clears scope when passed empty / undefined', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'F' })
    const sub = await asUser.mutation(api.folders.createSubfolder, { parentId: folderId, name: 'S' })

    await asUser.mutation(api.folders.setReferenceScope, {
      folderId, scope: { folderIds: [sub], fileIds: [] },
    })
    let row = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(row?.referenceScope?.folderIds).toContain(sub)

    const r1 = await asUser.mutation(api.folders.setReferenceScope, { folderId, scope: undefined })
    expect(r1.cleared).toBe(true)
    row = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(row?.referenceScope).toBeUndefined()

    await asUser.mutation(api.folders.setReferenceScope, {
      folderId, scope: { folderIds: [sub], fileIds: [] },
    })
    const r2 = await asUser.mutation(api.folders.setReferenceScope, {
      folderId, scope: { folderIds: [], fileIds: [] },
    })
    expect(r2.cleared).toBe(true)
    row = await t.run(async (ctx) => ctx.db.get(folderId))
    expect(row?.referenceScope).toBeUndefined()
  })
})
