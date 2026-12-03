import { memoizedPrivacyRead } from './learnV2PrivacyReadContext'
import { ConvexError, getDocumentSize, type Value } from 'convex/values'
import { isLearnMeasurementCollection, LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'
import { internal } from '../_generated/api'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { contributionSourceReference, isPilotScopedTable, pilotScopeFields, referenceTargets, retirementReferences, type PilotTarget } from './learnV2PilotReferences'
import { recordPilotSurfaceMutation } from './learnV2PilotSurfaceFacts'
import { hasPilotExportTag, type PersonalExportCollection } from './learnV2PersonalExportCollections'

export { isPilotScopedTable, pilotTargets, type PilotTarget } from './learnV2PilotReferences'

export const PILOT_SPACE_TITLE = 'Equal Groups pilot'
export const PILOT_SCOPE_READ_LIMIT = 512

type ReadCtx = Pick<QueryCtx, 'db'>
type Root = { folderId: Id<'folders'> } | { learningVoidId: Id<'learningVoids'> }
type OwnedPilot = { markerId: Id<'learnPilotFolderTombstones'>, userId: string }
type PilotWriteScope = OwnedPilot & { learningVoidId: Id<'learningVoids'> }
type PilotMarker = Doc<'learnPilotFolderTombstones'>
const ownerMarkers = Symbol('ownerPilotMarkers')
const observedOwners = Symbol('pilotAuthorityObserved')
const contentOwners = Symbol('pilotContentOwners')
type OwnerPilotState = 'ordinary' | 'active' | 'retiring'
type ObservedPilotScope = { state: OwnerPilotState, hasProofs: boolean, hasCanvasChecks: boolean }

function markerReads(ctx: ReadCtx) {
  return Reflect.get(ctx, ownerMarkers) as Map<string, Map<string, Promise<PilotMarker | null>>> | undefined
}

export function pilotMarkerReadContext<T extends ReadCtx>(ctx: T): T {
  if (markerReads(ctx)) return ctx
  const reads = new Map<string, Map<string, Promise<PilotMarker | null>>>()
  const observed = new Map<string, ObservedPilotScope>()
  const registryOwners = new Map<string, Promise<void>>()
  return new Proxy(ctx, { get: (target, key) => key === ownerMarkers ? reads : key === observedOwners ? observed
    : key === contentOwners ? registryOwners : Reflect.get(target, key) })
}

function observedOwnerScopes(ctx: ReadCtx) {
  return Reflect.get(ctx, observedOwners) as Map<string, ObservedPilotScope> | undefined
}

export function observePilotAuthority(ctx: ReadCtx, user: Pick<Doc<'users'>,
  'tokenIdentifier' | 'hasPilotAuthority' | 'hasRetiringPilot' | 'hasPilotProofs' | 'hasPilotCanvasChecks'>) {
  observedOwnerScopes(ctx)?.set(user.tokenIdentifier, {
    state: user.hasRetiringPilot ? 'retiring' : user.hasPilotAuthority ? 'active' : 'ordinary',
    hasProofs: user.hasPilotProofs === true,
    hasCanvasChecks: user.hasPilotCanvasChecks === true,
  })
}

export function hasObservedPilotCanvasChecks(ctx: ReadCtx, userId: string) {
  const scope = observedOwnerScopes(ctx)?.get(userId)
  return scope?.state === 'active' && scope.hasCanvasChecks
}

export async function ownerPilotMarkerForObservedScope(ctx: ReadCtx, userId: string) {
  return observedOwnerScopes(ctx)?.get(userId)?.state === 'ordinary' ? null : await ownerPilotMarker(ctx, userId)
}

export async function retiringPilotMarkerForObservedScope(ctx: ReadCtx, userId: string) {
  const state = observedOwnerScopes(ctx)?.get(userId)?.state
  if (state === 'active' || state === 'ordinary') return null
  const marker = await ownerPilotMarker(ctx, userId)
  return marker?.retirement ? marker : null
}

export async function potentiallyDeliverablePilot(ctx: ReadCtx, userId: string) {
  const scope = observedOwnerScopes(ctx)?.get(userId)
  if (scope && (scope.state !== 'active' || !scope.hasProofs)) return null
  const marker = await ownerPilotMarker(ctx, userId)
  return marker?.retirement ? null : marker
}

export function forgetOwnerPilotMarker(ctx: ReadCtx, userId: string) {
  markerReads(ctx)?.delete(userId)
  observedOwnerScopes(ctx)?.delete(userId)
}

export async function pilotMarker(ctx: ReadCtx, root: Root) {
  return 'folderId' in root
    ? await ctx.db.query('learnPilotFolderTombstones').withIndex('by_folderId', q => q.eq('folderId', root.folderId)).unique()
    : await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', root.learningVoidId)).unique()
}

export async function ownerPilotMarker(ctx: ReadCtx, userId: string) {
  return await readMarker(ctx, userId, 'owner', () => ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).first())
}

async function readMarker(ctx: ReadCtx, userId: string, scope: string, read: () => Promise<PilotMarker | null>) {
  const reads = markerReads(ctx)
  if (!reads) return await memoizedPrivacyRead(ctx, userId, ['pilot-marker', scope], read)
  const owner = reads.get(userId) ?? new Map<string, Promise<PilotMarker | null>>()
  reads.set(userId, owner)
  const existing = owner.get(scope)
  if (existing) return await existing
  const result = read()
  owner.set(scope, result)
  return await result
}

export async function ownerHasPilotSpace(ctx: ReadCtx, userId: string) {
  return !!await ownerPilotMarkerForObservedScope(ctx, userId)
}

export async function legacyPilotCourses(ctx: ReadCtx, marker: PilotMarker) {
  return await memoizedPrivacyRead(ctx, marker.userId!, ['pilot-legacy-courses'], async () =>
    await ctx.db.query('courses').withIndex('by_userId_and_folderId', q =>
      q.eq('userId', marker.userId!).eq('folderId', marker.folderId)).take(2))
}

export async function pilotMarkerForOwner(ctx: ReadCtx, userId: string, root: Root) {
  if (observedOwnerScopes(ctx)?.get(userId)?.state === 'ordinary') return null
  const scope = 'folderId' in root ? `folder:${root.folderId}` : `void:${root.learningVoidId}`
  return await readMarker(ctx, userId, scope, async () => {
    const observed = markerReads(ctx)?.get(userId)?.get('owner')
    if (observed) {
      const marker = await observed
      const matches = 'folderId' in root ? marker?.folderId === root.folderId : marker?.learningVoidId === root.learningVoidId
      return matches ? marker : null
    }
    const marker = await pilotMarker(ctx, root)
    return marker?.userId === userId ? marker : null
  })
}

export async function isRetiringPilot(ctx: ReadCtx, root: Root, userId: string) {
  return !!(await pilotMarkerForOwner(ctx, userId, root))?.retirement
}

const primary = new Set(['pilotSpaceId', 'learningVoidId', 'folderId', 'parentId', 'studyPlanRevisionId', 'studySessionId',
  'sessionContentId', 'sessionContentClaimId', 'blueprintRevisionId', 'objectiveId', 'sourceSnapshotId', 'sourceIdentityId',
  'manifestId', 'threadId', 'activityId', 'assessmentOpportunityId', 'submissionId', 'assignmentId', 'practiceBindingId',
  'responseSlotId', 'courseId', 'sectionId', 'sourceSectionId', 'quizId', 'questionId', 'attemptId', 'documentId',
  'sourceDocumentId', 'conversationId', 'roomId', 'setId', 'versionId', 'sourceVersionId', 'flashcardRoomCardId',
  'audioOverviewId', 'overviewId', 'jobId', 'episodeId', 'sceneId', 'interjectionId', 'artifactId', 'familyId', 'itemId',
  'scoringSpecId', 'alignmentId', 'lineageId', 'sourceExcerptId', 'adaptiveThreadId', 'adaptiveActivityId',
  'projectionId', 'rootFolderId', 'folderDocumentId', 'sourceScope.sourceId', 'artifact.id', 'dependency.folderId',
  'dependency.documentId', 'dependency.sourceSnapshotId', 'dependency.sourceExcerptId', 'aggregate.learningVoidId',
  'aggregate.threadId', 'contentBlocks.entityId', 'metadata.source.documentId', 'taskId', 'jobTurnId',
  'helpScope.references.id', 'interjectionContext.overviewId', 'interjectionContext.interjectionId'])
const parents = new Map([...pilotScopeFields].map(([table, fields]) => [table, fields.filter(({ path }) => primary.has(path))]))

type ScopeRow = { _id: string, userId?: unknown }

export function hasStoredPilotScope(row: unknown) {
  return !!row && typeof row === 'object' && ('pilotScoped' in row && row.pilotScoped === true
    || 'pilotSpaceId' in row && typeof row.pilotSpaceId === 'string')
}

export function assertStoredOrdinaryScope(row: unknown) {
  if (hasStoredPilotScope(row)) throw new ConvexError({ code: PILOT_GENERATION_OFF })
}

function storedParents(table: string, row: unknown) {
  return [...referenceTargets(parents.get(table) ?? [], row),
    ...(table === 'learningThreadContributions' ? [contributionSourceReference(row)].filter(target => target !== null) : [])]
}

function rootMember(marker: PilotMarker, id: string) {
  return id === marker.folderId || id === marker.learningVoidId || id === marker.objectiveId
}

function normalizeTarget(ctx: ReadCtx, { table, id }: PilotTarget) {
  return table !== 'pendingCleanup' && isPilotScopedTable(table) ? ctx.db.normalizeId(table as TableNames, id) : null
}

async function markPilotContentOwner(ctx: MutationCtx, userId: string) {
  const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (!owner) throw new Error('Pilot content owner unavailable')
  if (!owner.hasPilotContentIds) await ctx.db.patch(owner._id, { hasPilotContentIds: true })
}

async function insertPilotMember<RowId extends string>(ctx: MutationCtx, { markerId, userId }: OwnedPilot, table: TableNames,
  row: RowId | (() => Promise<RowId>)) {
  const owners = Reflect.get(ctx, contentOwners) as Map<string, Promise<void>> | undefined
  const ready = owners?.get(userId) ?? markPilotContentOwner(ctx, userId)
  owners?.set(userId, ready)
  await ready
  const rowId = typeof row === 'function' ? await row() : row
  await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
  await ctx.db.insert('learnPilotContentIds', { userId, rowId })
  return rowId
}

export async function registerPilotMember(ctx: MutationCtx, pilot: OwnedPilot, table: TableNames, id: string) {
  const prior = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q =>
    q.eq('markerId', pilot.markerId).eq('rowId', id)).unique()
  if (prior) {
    if (prior.table !== table || prior.deleted) throw new Error('Pilot membership conflicts')
    return
  }
  if (hasPilotExportTag(table)) {
    const target = ctx.db.normalizeId(table, id)
    if (!target) throw new Error('Pilot membership conflicts')
    await ctx.db.patch(target, { pilotScoped: true })
  }
  await insertPilotMember(ctx, pilot, table, id)
}

const membershipWriter = Symbol('pilotMembershipWriter')
export const taggableLegacyPilotTables = [
  'courses', 'courseDeletionJobs', 'reviewItems', 'conversations', 'tasks', 'documents', 'quizzes', 'audioOverviews', 'flashcardRooms',
] as const
const pilotPartitionTables = new Set<TableNames>(['studySessions', 'learnAssessmentOpportunities', 'learnResponseSlots',
  'learningThreads', 'learningThreadActivities', 'masteryAttempts', 'masteryRecords', ...taggableLegacyPilotTables])

export function storesPilotScope(table: string): table is TableNames {
  return table === 'folders' || table === 'learningVoids' || table === 'learnJobs' || table === 'sessionContent' || table === 'learnResponses'
    || pilotPartitionTables.has(table as TableNames)
}

export function pilotWriteContext(ctx: MutationCtx, pilot: PilotWriteScope): MutationCtx {
  if (Reflect.get(ctx, membershipWriter) === pilot.markerId) return ctx
  const db = new Proxy(ctx.db, {
    get(target, key) {
      if (key === 'insert') return async (table: TableNames, row: never) => {
        const scoped = table !== 'learnPilotRetirementRows' && table !== 'learnPilotFolderTombstones' && isPilotScopedTable(table)
          && [...retirementReferences(table, row)].some(reference => normalizeTarget(ctx, reference))
        const partition = pilotPartitionTables.has(table) || table === 'learnResponses' || table === 'learnResponseCommandReceipts'
          || scoped && hasPilotExportTag(table)
        const fields = table === 'sessionContent' ? { pilotSpaceId: pilot.learningVoidId } : partition ? { pilotScoped: true } : null
        const insert = () => target.insert(table, fields ? Object.assign({}, row, fields) : row)
        if (scoped) return await insertPilotMember(ctx, pilot, table, insert)
        return await insert()
      }
      if (key === 'patch' || key === 'replace' || key === 'delete') return async (...args: unknown[]) => {
        const id = args.at(key === 'delete' ? -1 : -2)
        const fields = args.at(-1)
        if (typeof id === 'string' && (key === 'delete' || fields && typeof fields === 'object'))
          await recordPilotSurfaceMutation(ctx, pilot.userId, id, key === 'delete' ? null : fields as Record<string, unknown>)
        return await Reflect.apply(target[key], target, args)
      }
      return Reflect.get(target, key)
    },
  })
  return new Proxy(ctx, { get: (target, key) => key === membershipWriter ? pilot.markerId : key === 'db' ? db : Reflect.get(target, key) })
}

export async function withPilotMembership(ctx: MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  const marker = await pilotMarkerForOwner(ctx, userId, { learningVoidId })
  if (marker?.retirement) throw new Error('Pilot space is retiring')
  return marker ? pilotWriteContext(ctx, { markerId: marker._id, userId, learningVoidId }) : ctx
}

export async function withStoredPilotMembership(ctx: MutationCtx, row: { userId: string, learningVoidId?: Id<'learningVoids'> }) {
  return row.learningVoidId && hasStoredPilotScope(row) ? await withPilotMembership(ctx, row.userId, row.learningVoidId) : ctx
}

async function indexedPilotMembers(ctx: ReadCtx, marker: PilotMarker, targets: Iterable<PilotTarget>,
  options: { stopAtFirst?: boolean } = {}) {
  const members = new Set<string>()
  const groups = new Map<string, Set<string>>()
  for (const target of targets) {
    const id = normalizeTarget(ctx, target)
    if (!id) continue
    if (rootMember(marker, id)) {
      members.add(id)
      if (options.stopAtFirst) return { members, complete: true, groups }
      continue
    }
    const ids = groups.get(target.table) ?? new Set<string>()
    ids.add(id)
    groups.set(target.table, ids)
  }
  let remaining = PILOT_SCOPE_READ_LIMIT
  for (const [table, wanted] of groups) {
    const sorted = [...wanted].sort()
    let next = 0
    while (next < sorted.length) {
      if (remaining-- <= 0) return { members, complete: false, groups }
      const hit = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_table_and_rowId', q =>
        q.eq('markerId', marker._id).eq('table', table).gte('rowId', sorted[next]!).lte('rowId', sorted.at(-1)!)).first()
      if (!hit) break
      while (sorted[next]! < hit.rowId) next++
      if (sorted[next] === hit.rowId) {
        members.add(hit.rowId)
        if (options.stopAtFirst) return { members, complete: true, groups }
        next++
      }
    }
  }
  return { members, complete: true, groups }
}

async function bulkHasPilotTarget(ctx: ReadCtx, marker: PilotMarker, targets: Iterable<PilotTarget>) {
  const { members, complete, groups } = await indexedPilotMembers(ctx, marker, targets, { stopAtFirst: true })
  if (members.size || !complete) return true
  // These legacy artifacts cannot have a registered pilot writer. Their direct folder indexes are cheap to probe.
  for (const table of ['tasks', 'documents'] as const) {
    const wanted = groups.get(table)
    if (!wanted) continue
    const rows = await ctx.db.query(table).withIndex('by_userId_and_folderId', q =>
      q.eq('userId', marker.userId!).eq('folderId', marker.folderId)).take(2)
    if (rows.some(row => wanted.has(row._id))) return true
  }
  return false
}

function pilotMatcher(ctx: ReadCtx & Partial<Pick<QueryCtx, 'meta'>>, marker: PilotMarker) {
  const documents = new Map<string, unknown>()
  const members = new Map<string, boolean>()
  let fullReads = 0
  return async (targets: Iterable<PilotTarget>) => {
    const seen = new Set<string>()
    const inside = async (target: PilotTarget, depth: number): Promise<boolean> => {
      const id = normalizeTarget(ctx, target)
      if (!id || seen.has(id)) return false
      if (rootMember(marker, id)) return true
      if (depth >= 16 || documents.size + members.size >= PILOT_SCOPE_READ_LIMIT) return true
      seen.add(id)
      if (!members.has(id)) members.set(id, !!await ctx.db.query('learnPilotRetirementRows')
        .withIndex('by_markerId_and_rowId', q => q.eq('markerId', marker._id).eq('rowId', id)).first())
      if (members.get(id)) return true
      if (!documents.has(id)) {
        if (++fullReads > 8 || ctx.meta && (await ctx.meta.getTransactionMetrics()).bytesRead.remaining < 4 * 1024 * 1024) return false
        const row = await ctx.db.get(id)
        documents.set(id, row && (!('userId' in row) || row.userId === marker.userId) ? row : null)
      }
      for (const parent of storedParents(target.table, documents.get(id))) if (await inside(parent, depth + 1)) return true
      return false
    }
    for (const target of targets) if (await inside(target, 0)) return true
    return false
  }
}

type GuardCtx = ReadCtx & Partial<Pick<QueryCtx, 'auth' | 'meta'>>

export async function pilotMarkerForMember(ctx: ReadCtx, userId: string, target: PilotTarget) {
  if (observedOwnerScopes(ctx)?.get(userId)?.state === 'ordinary') return null
  const id = normalizeTarget(ctx, target)
  if (!id) return null
  return await readMarker(ctx, userId, `member:${id}`, async () => {
    const member = await ctx.db.query('learnPilotRetirementRows').withIndex('by_rowId', q => q.eq('rowId', id)).first()
    const marker = member?.table === target.table ? await ctx.db.get(member.markerId) : null
    return marker?.userId === userId ? marker : null
  })
}

export async function pilotMarkerForTargets(ctx: ReadCtx, userId: string, targets: readonly PilotTarget[], indexedSingleTarget = false) {
  let only: { table: string, id: string } | undefined
  for (const target of targets) {
    const id = normalizeTarget(ctx, target)
    if (!id) continue
    if (only && (id !== only.id || target.table !== only.table)) return await ownerPilotMarkerForObservedScope(ctx, userId)
    only = { table: target.table, id }
  }
  if (!only) return null
  if (only.table === 'folders') {
    const folderId = ctx.db.normalizeId('folders', only.id)
    return folderId ? await pilotMarkerForOwner(ctx, userId, { folderId }) : null
  }
  if (only.table === 'learningVoids') {
    const learningVoidId = ctx.db.normalizeId('learningVoids', only.id)
    return learningVoidId ? await pilotMarkerForOwner(ctx, userId, { learningVoidId }) : null
  }
  if (indexedSingleTarget) return await pilotMarkerForMember(ctx, userId, only)
  return await ownerPilotMarkerForObservedScope(ctx, userId)
}

export async function matchesPilotTargets(ctx: GuardCtx, marker: PilotMarker, inputs: readonly PilotTarget[]) {
  const direct = inputs.every(({ table }) => table === 'folders' || table === 'tasks' || table === 'documents')
  return direct || inputs.length > 8 ? await bulkHasPilotTarget(ctx, marker, inputs) : await pilotMatcher(ctx, marker)(inputs)
}

export async function isPilotTarget(ctx: GuardCtx, targets: Iterable<PilotTarget>, userId?: string) {
  const inputs = [...targets]
  if (!inputs.length) return false
  userId ??= (await ctx.auth?.getUserIdentity())?.tokenIdentifier
  if (!userId) return false
  const marker = await ownerPilotMarkerForObservedScope(ctx, userId)
  return marker !== null && await matchesPilotTargets(ctx, marker, inputs)
}

export async function isRetiringPilotTarget(ctx: GuardCtx, userId: string, target: PilotTarget) {
  ctx = pilotMarkerReadContext(ctx)
  const marker = await ownerPilotMarkerForObservedScope(ctx, userId)
  return !!marker?.retirement && await matchesPilotTargets(ctx, marker, [target])
}

export async function assertPilotGenerationAllowed(ctx: GuardCtx, targets: Iterable<PilotTarget>, userId?: string) {
  if (await isPilotTarget(ctx, targets, userId)) throw new ConvexError({ code: PILOT_GENERATION_OFF })
}

export async function assertNoPilotMembership(ctx: ReadCtx, userId: string, targets: Iterable<PilotTarget>) {
  const marker = await ownerPilotMarkerForObservedScope(ctx, userId)
  if (!marker) return
  const { members, complete } = await indexedPilotMembers(ctx, marker, targets, { stopAtFirst: true })
  if (members.size || !complete) throw new ConvexError({ code: PILOT_GENERATION_OFF })
}

export async function assertInternalPilotGenerationAllowed(ctx: GuardCtx, targets: Iterable<PilotTarget>, userId?: string) {
  userId ??= (await ctx.auth?.getUserIdentity())?.tokenIdentifier
  if (userId) return await assertPilotGenerationAllowed(ctx, targets, userId)
  // Scheduled work without an identity finds authority through the target, which need not exist yet.
  for (const target of targets) {
    const id = normalizeTarget(ctx, target)
    if (!id) continue
    const member = await ctx.db.query('learnPilotRetirementRows').withIndex('by_rowId', q => q.eq('rowId', id)).first()
    if (member || (target.table === 'folders' && await pilotMarker(ctx, { folderId: id as Id<'folders'> }))
      || (target.table === 'learningVoids' && await pilotMarker(ctx, { learningVoidId: id as Id<'learningVoids'> })))
      throw new ConvexError({ code: PILOT_GENERATION_OFF })
  }
}

export async function assertPilotCleanupAuthority(ctx: ReadCtx, cleanup: OwnedPilot) {
  const marker = await ctx.db.get(cleanup.markerId)
  if (marker?.userId !== cleanup.userId || !marker.retirement) throw new Error('Pilot cleanup authority unavailable')
}

export async function readWithoutLegacyPilotRows<T extends Record<string, Value>>(
  rows: AsyncIterable<T>, limit: number, excluded: (row: T) => boolean,
) {
  const result: T[] = []
  let skipped = 0
  let bytes = 0
  for await (const row of rows) {
    if (excluded(row)) {
      bytes += getDocumentSize(row)
      if (++skipped >= 128 || bytes >= 512 * 1024) return { rows: result, complete: false }
    } else {
      result.push(row)
      if (result.length === limit) break
    }
  }
  return { rows: result, complete: true }
}

export async function takeWithoutLegacyPilotRows<T extends Record<string, Value>>(
  rows: AsyncIterable<T>, limit: number, excluded: (row: T) => boolean,
) {
  return (await readWithoutLegacyPilotRows(rows, limit, excluded)).rows
}

export function pilotPartitionPage(cursor: string | null, hasPilot: boolean) {
  const prefix = 'pilot-ordinary-v1:'
  // Keep in-flight native cursors on the index that issued them through provisioning and retirement.
  const partitioned = cursor === null ? hasPilot : cursor.startsWith(prefix)
  return { partitioned, cursor: partitioned ? cursor?.slice(prefix.length) ?? null : cursor,
    continuation: (native: string) => partitioned ? `${prefix}${native}` : native }
}

export async function outsidePilotSpace<T extends ScopeRow>(ctx: ReadCtx, table: TableNames, rows: T[], retiringOnly = false, ownerId?: string) {
  if (!rows.length || !isPilotScopedTable(table)) return rows
  if (!retiringOnly && (table === 'folders' || table === 'learningVoids' || table === 'tasks')) return rows.filter(row => !hasStoredPilotScope(row))
  const owners = new Map<string, T[]>()
  for (const row of rows) {
    if (!hasStoredPilotScope(row) && table === 'learnAssessmentExposures' && !storedParents(table, row).length) continue
    const userId = ownerId ?? (typeof row.userId === 'string' ? row.userId : undefined)
    if (userId) {
      const owned = owners.get(userId) ?? []
      owned.push(row)
      owners.set(userId, owned)
    }
  }
  const excluded = new Set<string>()
  for (const [userId, owned] of owners) {
    const marker = await ownerPilotMarkerForObservedScope(ctx, userId)
    if (!marker || retiringOnly && !marker.retirement) continue
    const scopes = owned.map(row => [{ table, id: row._id }, ...storedParents(table, row)])
    const { members, complete, groups } = await indexedPilotMembers(ctx, marker, scopes.flat())
    const courses = groups.get('courses')
    if (courses?.size) for (const course of await legacyPilotCourses(ctx, marker)) if (courses.has(course._id)) members.add(course._id)
    for (const [i, scope] of scopes.entries()) {
      if (!complete || scope.some(target => { const id = normalizeTarget(ctx, target); return id && members.has(id) })) excluded.add(owned[i]!._id)
    }
  }
  return excluded.size ? rows.filter(row => !excluded.has(row._id)) : rows
}

export async function personalArchiveRows<T extends ScopeRow>(ctx: ReadCtx, userId: string,
  collection: PersonalExportCollection, rows: T[], ordinaryPartition = false) {
  const owned = rows.filter(row => row.userId === userId)
  if (collection === 'sessionContent') {
    const candidates = owned.filter(row => !hasStoredPilotScope(row))
    const ids = candidates.filter(row => 'assessmentPurpose' in row || 'assessmentOpportunityId' in row).map(row => row._id).sort()
    if (ids.length === 0) return candidates
    const registry = await ctx.db.query('learnPilotContentIds').withIndex('by_userId_and_rowId', q =>
      q.eq('userId', userId).gte('rowId', ids[0]!).lte('rowId', ids.at(-1)!)).take(ids.length)
    const excluded = new Set(registry.map(row => row.rowId))
    if (registry.length === ids.length) {
      const boundary = registry.at(-1)!.rowId
      for (const id of ids) if (id > boundary && await ctx.db.query('learnPilotContentIds')
        .withIndex('by_userId_and_rowId', q => q.eq('userId', userId).eq('rowId', id)).first()) excluded.add(id)
    }
    return candidates.filter(row => !excluded.has(row._id))
  }
  if (ordinaryPartition || collection === 'messages' || collection === 'learnPilotStimulusExposures') return owned
  return await outsidePilotSpace(ctx, collection, owned, isLearnMeasurementCollection(collection), userId)
}

export async function recordPilotEvidenceChange(ctx: Pick<MutationCtx, 'db'>, userId: string, retiring?: true) {
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique()
  if (watermark) await ctx.db.patch(watermark._id, { pilotEvidenceRevision: (watermark.pilotEvidenceRevision ?? 0) + 1,
    ...(retiring ? { hasRetiringPilot: true as const } : {}) })
}

export async function clearPilotReportRetirement(ctx: MutationCtx, userId: string) {
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique()
  if (watermark?.hasRetiringPilot) await ctx.db.patch(watermark._id, { hasRetiringPilot: undefined })
}

export async function revokePilotEvidence(ctx: MutationCtx, marker: PilotMarker, proof?: Doc<'learnSeparationProofs'>) {
  if (!marker.userId || marker.retirement || (!marker.learningVoidId && !proof)) return
  const now = Date.now()
  const first = marker.evidenceWithdrawnAt === undefined
  const work = { cursor: null, updatedAt: now }
  if (proof) await ctx.db.patch(proof._id, { withdrawnAt: now, ...(first ? { withdrawal: work } : {}) })
  if (!first) return
  await ctx.db.patch(marker._id, { evidenceWithdrawnAt: now, ...(proof ? {} : { evidenceWithdrawal: work }) })
  markerReads(ctx)?.delete(marker.userId)
  await recordPilotEvidenceChange(ctx, marker.userId)
  await ctx.scheduler.runAfter(0, internal.learnV2PilotSpaces.closeWithdrawnChecks,
    proof ? { proofId: proof._id } : { markerId: marker._id })
}

export async function readPilotSpace(ctx: ReadCtx, userId: string, voidId: Id<'learningVoids'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  const marker = await pilotMarkerForOwner(ctx, userId, { learningVoidId: voidId })
  if (!marker?.objectiveId || marker.userId !== userId || marker.retirement) return null
  const space = await ctx.db.get(voidId)
  if (space?.userId !== userId || space.folderId !== marker.folderId || space.status === 'archived') return null
  const folder = await ctx.db.get(marker.folderId)
  if (folder?.userId !== userId || folder.parentId !== undefined) return null
  return { space, folder, objectiveId: marker.objectiveId, markerId: marker._id, noveltyVerificationDeadline: marker.noveltyVerificationDeadline }
}

export async function pilotSessionSpace(ctx: ReadCtx, session: Pick<Doc<'studySessions'>, 'studyPlanRevisionId' | 'userId' | 'primaryObjectiveId' | 'pilotScoped'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !session.pilotScoped) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan || plan.userId !== session.userId) return null
  const pilot = await readPilotSpace(ctx, session.userId, plan.learningVoidId)
  return pilot?.objectiveId === session.primaryObjectiveId ? pilot.space._id : null
}
