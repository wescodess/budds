import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { hasStoredPublicSourceProvenance } from './learnPhaseGSourceAuthority'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'

type BackingDocument = Pick<Doc<'documents'>, 'sourceRevision' | 'contentHash' | 'r2Key'>
type SnapshotPins = Pick<Doc<'learnSourceSnapshots'>, 'sourceRevision' | 'contentHash' | 'objectKey'>

export function documentMatchesSnapshot(document: BackingDocument, snapshot: SnapshotPins) {
  return !!(document.sourceRevision || document.contentHash)
    && document.sourceRevision?.trim() === snapshot.sourceRevision
    && document.contentHash?.trim().toLowerCase() === snapshot.contentHash
    && document.r2Key?.trim() === snapshot.objectKey
}

export function documentHasCurrentRevision(document: BackingDocument, pinnedRevision?: string) {
  const revision = document.sourceRevision?.trim()
  const hash = document.contentHash?.trim().toLowerCase()
  const legacy = document.sourceRevision === undefined && document.contentHash === undefined
  if (!legacy && (!hash || revision !== `sha256:${hash}`)) return false
  return pinnedRevision === undefined || revision === pinnedRevision
}

export async function inspectSourceForGeneration(ctx: QueryCtx | MutationCtx, userId: string, id: Id<'learnSourceSnapshots'>): Promise<{
  supported: boolean
  trackedPublicSource: boolean
}> {
  const source = await ctx.db.get(id)
  if (!source || source.userId !== userId || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted'
    || source.conflictStatus !== 'clear' || source.evidencePurgedAt !== undefined) {
    return { supported: false, trackedPublicSource: false }
  }
  if (source.rightsStatus === 'permitted') {
    if (HAS_PHASE_G_CAPABILITIES || hasStoredPublicSourceProvenance(source)) {
      const identity = await ctx.db.get(source.sourceIdentityId)
      if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity)) {
        return { supported: false, trackedPublicSource: false }
      }
      const isFolderDoc = identity?.origin === 'folder_document' && source.publicAccess === undefined
      return { supported: true, trackedPublicSource: !isFolderDoc }
    }
    return { supported: true, trackedPublicSource: false }
  }
  const identity = await ctx.db.get(source.sourceIdentityId)
  const supported = identity?.userId === userId && identity.origin === 'folder_document' && !!identity.folderDocumentId
    && typeof source.contentHash === 'string' && typeof source.sourceRevision === 'string'
  return { supported, trackedPublicSource: false }
}

export async function sourceSupportsGeneration(ctx: QueryCtx | MutationCtx, userId: string, id: Id<'learnSourceSnapshots'>) {
  return (await inspectSourceForGeneration(ctx, userId, id)).supported
}
