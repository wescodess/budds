import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

const MAX_FOLDER_ANCESTRY_DEPTH = 16

export async function isFolderAncestryLive(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  folder: Doc<'folders'>,
): Promise<boolean> {
  if (folder.userId !== userId) return false
  let current: Id<'folders'> | undefined = folder.parentId
  const seen = new Set<string>([String(folder._id)])
  while (current) {
    if (seen.has(String(current)) || seen.size >= MAX_FOLDER_ANCESTRY_DEPTH) {
      return false
    }
    seen.add(String(current))
    const ancestor = await ctx.db.get(current)
    if (!ancestor || ancestor.userId !== userId) return false
    current = ancestor.parentId
  }
  return true
}

export async function getLiveFolder(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  folderId: Id<'folders'>,
): Promise<Doc<'folders'> | null> {
  const folder = await ctx.db.get(folderId)
  if (!folder || !(await isFolderAncestryLive(ctx, userId, folder))) {
    return null
  }
  return folder
}

export async function filterLiveFolders(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  folders: readonly Doc<'folders'>[],
): Promise<Doc<'folders'>[]> {
  if (folders.length === 0) return []
  const byId = new Map<string, Doc<'folders'>>()
  for (const folder of folders) {
    byId.set(String(folder._id), folder)
  }
  const liveCache = new Map<string, boolean>()

  const checkLive = async (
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

    let folder = byId.get(key)
    if (!folder) {
      const loaded = await ctx.db.get(folderId)
      if (!loaded || loaded.userId !== userId) {
        liveCache.set(key, false)
        return false
      }
      folder = loaded
      byId.set(key, loaded)
    }
    else if (folder.userId !== userId) {
      liveCache.set(key, false)
      return false
    }

    const isLive = folder.parentId === undefined
      ? true
      : await checkLive(folder.parentId, visiting)
    liveCache.set(key, isLive)
    return isLive
  }

  const live: Doc<'folders'>[] = []
  for (const folder of folders) {
    if (await checkLive(folder._id, new Set())) {
      live.push(folder)
    }
  }
  return live
}
