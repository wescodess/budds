import type { Doc, Id } from '../_generated/dataModel'

export const MAX_FOLDER_ANCESTRY_DEPTH = 16

export type FolderReadContext = {
  db: {
    get: (id: Id<'folders'>) => Promise<Doc<'folders'> | null>
  }
}

export type FolderAncestryState = 'live' | 'missing' | 'foreign' | 'cycle'

export async function inspectFolderAncestry(
  ctx: FolderReadContext,
  userId: string,
  folder: Doc<'folders'>,
  knownFolders?: ReadonlyMap<string, Doc<'folders'>>,
): Promise<FolderAncestryState> {
  if (folder.userId !== userId) return 'foreign'
  let current: Id<'folders'> | undefined = folder.parentId
  const seen = new Set<string>([String(folder._id)])
  while (current) {
    const key = String(current)
    if (seen.has(key) || seen.size >= MAX_FOLDER_ANCESTRY_DEPTH) {
      return 'cycle'
    }
    seen.add(key)
    const ancestor = knownFolders?.get(key) ?? await ctx.db.get(current)
    if (!ancestor) return 'missing'
    if (ancestor.userId !== userId) return 'foreign'
    current = ancestor.parentId
  }
  return 'live'
}

export async function isFolderAncestryLive(
  ctx: FolderReadContext,
  userId: string,
  folder: Doc<'folders'>,
  knownFolders?: ReadonlyMap<string, Doc<'folders'>>,
): Promise<boolean> {
  return (await inspectFolderAncestry(ctx, userId, folder, knownFolders)) === 'live'
}

export async function getLiveFolder(
  ctx: FolderReadContext,
  userId: string,
  folderId: Id<'folders'>,
  knownFolders?: ReadonlyMap<string, Doc<'folders'>>,
): Promise<Doc<'folders'> | null> {
  const folder = knownFolders?.get(String(folderId)) ?? await ctx.db.get(folderId)
  if (!folder || !(await isFolderAncestryLive(ctx, userId, folder, knownFolders))) {
    return null
  }
  return folder
}

export function createLiveFolderChecker(
  ctx: FolderReadContext,
  userId: string,
  initialFolders?: Iterable<Doc<'folders'>>,
) {
  const byId = new Map<string, Doc<'folders'> | null>()
  if (initialFolders) {
    for (const folder of initialFolders) {
      byId.set(String(folder._id), folder)
    }
  }
  const liveCache = new Map<string, boolean>()

  const loadFolder = async (folderId: Id<'folders'>): Promise<Doc<'folders'> | null> => {
    const key = String(folderId)
    if (byId.has(key)) return byId.get(key) ?? null
    const loaded = await ctx.db.get(folderId)
    byId.set(key, loaded)
    return loaded
  }

  const checkLiveId = async (
    folderId: Id<'folders'>,
    visiting: Set<string>,
  ): Promise<boolean> => {
    const key = String(folderId)
    const cached = liveCache.get(key)
    if (cached !== undefined) return cached
    if (visiting.has(key) || visiting.size >= MAX_FOLDER_ANCESTRY_DEPTH) {
      return false
    }
    visiting.add(key)

    const folder = await loadFolder(folderId)
    if (!folder || folder.userId !== userId) {
      liveCache.set(key, false)
      return false
    }

    const isLive = folder.parentId === undefined
      ? true
      : await checkLiveId(folder.parentId, visiting)
    liveCache.set(key, isLive)
    return isLive
  }

  return {
    async isFolderIdLive(folderId: Id<'folders'>): Promise<boolean> {
      return await checkLiveId(folderId, new Set())
    },
    async isFolderLive(folder: Doc<'folders'>): Promise<boolean> {
      const key = String(folder._id)
      if (!byId.has(key)) byId.set(key, folder)
      return await checkLiveId(folder._id, new Set())
    },
    async getLiveFolder(folderId: Id<'folders'>): Promise<Doc<'folders'> | null> {
      if (!(await checkLiveId(folderId, new Set()))) return null
      return byId.get(String(folderId)) ?? null
    },
  }
}

export async function filterLiveFolders(
  ctx: FolderReadContext,
  userId: string,
  folders: readonly Doc<'folders'>[],
): Promise<Doc<'folders'>[]> {
  if (folders.length === 0) return []
  const checker = createLiveFolderChecker(ctx, userId, folders)
  const live: Doc<'folders'>[] = []
  for (const folder of folders) {
    if (await checker.isFolderLive(folder)) {
      live.push(folder)
    }
  }
  return live
}
