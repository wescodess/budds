import { v } from 'convex/values'
import type { GenericDatabaseReader, GenericDataModel } from 'convex/server'
import { pilotInternalMutation as internalMutation, pilotInternalQuery as internalQuery, pilotMutation as mutation } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import type { Doc, Id, TableNames } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import schema from './schema'
import { assertPilotCleanupAuthority, forgetOwnerPilotMarker, hasStoredPilotScope, pilotMarkerForOwner, recordPilotEvidenceChange, taggableLegacyPilotTables } from './lib/learnV2PilotBoundary'
import { isPilotScopedTable, pendingCleanupReference, retirementReferences, referenceTargets, scopeFields, type PilotTarget } from './lib/learnV2PilotReferences'
import { requireAuth } from './lib/auth'
import { privateAdaptiveArtifactR2Key } from './lib/learnAdaptiveArtifacts'
import { interjectionAudioObjectKey } from './lib/audioOverviewPolicy'
import { invalidateMeasurementReportRun, scheduleReportCacheInvalidation } from './lib/learnV2MeasurementRetention'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { retainPilotStimulusExposure } from './lib/learnV2PilotStimulusExposure'
import { inspectStoredMessageProof } from './lib/learnV2MessageProvenance'

type Marker = Doc<'learnPilotFolderTombstones'>
type Retirement = NonNullable<Marker['retirement']>
type OwnedMarker = Marker & { userId: string }
const batchSize = 16
const largeRowBatchSize = 4
const scanBytes = 512 * 1024
const membershipBatchSize = 1024
const finishBatchSize = 64
const finishReadBytes = 8 * 1024 * 1024
const initial: Retirement = { phase: 'discover', table: 0, cursor: null, found: false }

const ownerIndexes: Partial<Record<TableNames, string>> = {
  quizAnswerAssessments: 'by_userId_and_attemptId',
  tasks: 'by_userId_and_folderId',
  audioOverviewAlignments: 'by_userId_and_status',
  audioOverviewInterjectionsV2: 'by_userId_and_audioOverviewId_and_idempotencyKey',
  learnMeasurementReportRows: 'by_userId_and_invalidatedAt',
}
type TablePolicy = { kind: 'authority' | 'attempt' } | { kind: 'owner', index: string }
export const retirementTablePolicy: Record<string, TablePolicy> = Object.fromEntries(Object.keys(schema.tables)
  .filter(isPilotScopedTable)
  .map(table => {
    if (table === 'learnPilotFolderTombstones' || table === 'learnPilotRetirementRows') return [table, { kind: 'authority' }]
    if (table === 'attemptAnswers') return [table, { kind: 'attempt' }]
    return [table, { kind: 'owner', index: ownerIndexes[table as TableNames] ?? 'by_userId' }]
  }))
const tables = Object.entries(retirementTablePolicy).flatMap(([table, policy]) =>
  policy.kind === 'owner' ? [{ table: table as TableNames, index: policy.index }] : [])

const inventoryTables = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').map(([table]) => table as TableNames)
inventoryTables.push('learnPilotRetirementRows')
const inventoryPageRows = 8
const inventoryPageBytes = 512 * 1024
const inventoryLinkReads = 512
const inventoryLinksPerRow = 4096
const inventoryReadBytes = 10 * 1024 * 1024
const inventorySliceSize = 64
const inventoryCursor = v.object({ markerId: v.id('learnPilotFolderTombstones'), tableIndex: v.number(), pageCursor: v.union(v.string(), v.null()),
  rowId: v.string(), fingerprint: v.string(), offset: v.number(), sliceSize: v.number(), linked: v.boolean(), unresolved: v.boolean(), ignoredMissing: v.boolean() })
class InventoryReadLimit extends Error {}

type InventoryTarget = PilotTarget & { requiredId?: true, owner?: string, ordinary?: true }
type InventoryScope = { userId: string, learningVoidId?: Id<'learningVoids'> }
type InventoryClock = { anchorKind: string, anchorEventId: string } | null

async function inventoryReferences(table: TableNames, row: Doc<TableNames>, includeSavedScope = false): Promise<InventoryTarget[]> {
  const references: InventoryTarget[] = [...retirementReferences(table, row)]
  if (table === 'messages') {
    const message = row as Doc<'messages'>
    if (message.role === 'assistant' && message.helpScope?.signature) {
      const proof = await inspectStoredMessageProof(message.userId, message)
      if (proof.state === 'known') {
        const signed = new Set(proof.references.map(({ kind, id }) => `${kind === 'folder' ? 'folders' : 'documents'}:${id}`))
        for (const target of references) if (signed.has(`${target.table}:${target.id}`)) target.ordinary = true
      }
    }
  }
  if (includeSavedScope && table === 'folders') {
    const { referenceScope, userId, pilotSpaceId } = row as Doc<'folders'>
    const provenance = pilotSpaceId ? { owner: userId } : { owner: userId, ordinary: true as const }
    references.push(...(referenceScope?.folderIds ?? []).map(id => ({ table: 'folders', id, ...provenance })),
      ...(referenceScope?.fileIds ?? []).map(id => ({ table: 'documents', id, ...provenance })))
  }
  if (table === 'documents') {
    const { taskId, userId, pilotScoped } = row as Doc<'documents'>
    const ingestionTask = references.find(target => target.table === 'tasks' && target.id === taskId)
    if (ingestionTask) {
      ingestionTask.owner = userId
      if (!pilotScoped) ingestionTask.ordinary = true
    }
  }
  if (table === 'pendingCleanup') {
    const { documentId, userId, ordinaryDocument, pilotRetirementId } = row as Doc<'pendingCleanup'>
    const encoded = pendingCleanupReference(row)
    for (const target of references) {
      if (encoded && target.table === encoded.table && target.id === encoded.id) target.requiredId = true
      if (!encoded && !pilotRetirementId && target.table === 'documents' && target.id === documentId) {
        target.owner = userId
        target.ordinary = ordinaryDocument
      }
    }
  }
  return references
}

function membershipTarget(ctx: QueryCtx | MutationCtx, { table, rowId }: Doc<'learnPilotRetirementRows'>) {
  return Object.hasOwn(retirementTablePolicy, table) && retirementTablePolicy[table]?.kind !== 'authority'
    ? ctx.db.normalizeId(table as TableNames, rowId) : null
}

function inventoryResolver(ctx: QueryCtx, markerId: Id<'learnPilotFolderTombstones'>, roots: ReadonlySet<string>, rows: Doc<TableNames>[]) {
  const stored = new Map<string, Doc<TableNames> | null>(rows.map(row => [row._id, row]))
  const scope = new Map<string, true | InventoryTarget[] | null>()
  const ownerMarkers = new Map<string, boolean>()
  let remaining = inventoryLinkReads
  const charge = async () => {
    if (remaining-- <= 0 || (await ctx.meta.getTransactionMetrics()).bytesRead.used >= inventoryReadBytes) throw new InventoryReadLimit()
  }
  const readStoredTarget = async (id: Id<TableNames>, table: TableNames) => {
    const prior = stored.get(id)
    if (prior !== undefined) return prior
    await charge()
    const row = await ctx.db.get(table, id)
    stored.set(id, row)
    return row
  }
  const readScopeTarget = async (id: Id<TableNames>, table: TableNames) => {
    const prior = scope.get(id)
    if (prior !== undefined) return prior
    await charge()
    const member = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_table_and_rowId', q =>
      q.eq('markerId', markerId).eq('table', table).eq('rowId', id)).first()
    if (member) { scope.set(id, true); return true as const }
    const row = await readStoredTarget(id, table)
    let result = row ? await inventoryReferences(table, row) : null
    if (result === null) {
      await charge()
      const otherMember = await ctx.db.query('learnPilotRetirementRows').withIndex('by_rowId', q => q.eq('rowId', id)).first()
      if (otherMember?.table === table) result = []
    }
    scope.set(id, result)
    return result
  }
  const referencesExist = async (targets: InventoryTarget[]) => {
    const visited = new Set<string>()
    for (const target of targets) {
      if (!Object.hasOwn(schema.tables, target.table)) continue
      const table = target.table as TableNames
      const id = ctx.db.normalizeId(table, target.id)
      if (!id) { if (target.requiredId) return false; continue }
      if (roots.has(id) || visited.has(id)) continue
      if (visited.size >= inventoryLinksPerRow || !await readStoredTarget(id, table)) return false
      visited.add(id)
    }
    return true
  }
  const ordinaryOwner = async (owner: string) => {
    const prior = ownerMarkers.get(owner)
    if (prior !== undefined) return !prior
    await charge()
    const marker = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', owner)).first()
    ownerMarkers.set(owner, marker !== null)
    return marker === null
  }
  const resolve = async (targets: InventoryTarget[]) => {
    const queued = new Map<Id<TableNames>, { table: TableNames, owner?: string, ordinary?: true }>()
    let linked = false
    let complete = true
    const enqueue = (references: InventoryTarget[]) => {
      for (const target of references) {
        if (!isPilotScopedTable(target.table)) continue
        const table = target.table as TableNames
        const id = ctx.db.normalizeId(table, target.id)
        if (!id) { if (target.requiredId) complete = false; continue }
        if (roots.has(id)) { linked = true; continue }
        const pending = queued.get(id)
        if (pending) {
          if (pending.owner !== target.owner) pending.owner = undefined
          if (!target.ordinary) pending.ordinary = undefined
          continue
        }
        if (queued.size >= inventoryLinksPerRow) { complete = false; continue }
        queued.set(id, { table, owner: target.owner, ordinary: target.ordinary })
      }
    }
    enqueue(targets)
    const missing: Id<TableNames>[] = []
    for (const [id, { table }] of queued) {
      const references = await readScopeTarget(id, table)
      if (references === true) linked = true
      else if (references === null) missing.push(id)
      else enqueue(references)
    }
    for (const id of missing) {
      const { owner, ordinary } = queued.get(id)!
      if (ordinary) continue
      if (linked || !owner || !await ordinaryOwner(owner)) { complete = false; break }
    }
    return { linked, complete, ignoredMissing: complete && missing.some(id => !queued.get(id)?.ordinary) }
  }
  const readAssignment = async (id: Id<'learnMeasurementAssignments'>) =>
    await readStoredTarget(id, 'learnMeasurementAssignments') as Doc<'learnMeasurementAssignments'> | null | undefined
  const clockKeyMatches = async (scope: InventoryScope, clock: InventoryClock, assignmentId: Id<'learnMeasurementAssignments'>) => {
    if (clock?.anchorKind !== 'enrollment') return true
    const assignment = await readAssignment(assignmentId)
    return assignment?.status === 'admitted' && assignment.userId === scope.userId
      && (scope.learningVoidId === undefined || assignment.learningVoidId === scope.learningVoidId)
      && assignment.anchorKind === 'enrollment' && assignment.anchorEventId === assignment.assignmentKey && clock.anchorEventId === assignment.assignmentKey
  }
  const opportunityClockMatches = async (scope: InventoryScope, clock: InventoryClock, id: Id<'learnAssessmentOpportunities'>) => {
    if (clock?.anchorKind !== 'enrollment') return true
    const opportunity = await readStoredTarget(id, 'learnAssessmentOpportunities') as Doc<'learnAssessmentOpportunities'> | null | undefined
    return opportunity?.userId === scope.userId && opportunity.purpose.kind === 'measurement_delayed'
      && (scope.learningVoidId === undefined || opportunity.learningVoidId === scope.learningVoidId)
      && opportunity.purpose.assignmentId === opportunity.assignmentId && opportunity.purpose.clock.anchorKind === 'enrollment'
      && opportunity.purpose.clock.anchorEventId === clock.anchorEventId && await clockKeyMatches(scope, clock, opportunity.assignmentId)
  }
  const enrollmentAnchorsMatch = async (table: TableNames, row: Doc<TableNames>) => {
    if (table === 'learnMeasurementAssignments') {
      const assignment = row as Doc<'learnMeasurementAssignments'>
      return assignment.status !== 'admitted' || assignment.anchorKind !== 'enrollment' || assignment.anchorEventId === assignment.assignmentKey
    }
    if (table === 'learnAssessmentOpportunities') {
      const opportunity = row as Doc<'learnAssessmentOpportunities'>
      const { purpose } = opportunity
      if (purpose.kind !== 'measurement_delayed') return true
      const assignment = await readAssignment(purpose.assignmentId)
      if (assignment?.status !== 'admitted' || assignment.userId !== opportunity.userId || assignment.learningVoidId !== opportunity.learningVoidId
        || purpose.assignmentId !== opportunity.assignmentId || purpose.clock.anchorKind !== assignment.anchorKind) return false
      return assignment.anchorKind !== 'enrollment'
        || assignment.anchorEventId === assignment.assignmentKey && purpose.clock.anchorEventId === assignment.assignmentKey
    }
    if (table === 'learnMeasurementReportFacts') {
      const report = row as Doc<'learnMeasurementReportFacts'>
      const { fact } = report
      if (fact.kind === 'opportunity') return opportunityClockMatches(report, fact.clock, fact.assessmentOpportunityId)
      if (fact.kind === 'first_slot_link') return opportunityClockMatches(report, fact.slot.clock, fact.slot.firstCheckOpportunityId)
      if (fact.kind === 'independent_claim_v2' && fact.firstSlot.kind === 'linked')
        return opportunityClockMatches(report, fact.firstSlot.clock, fact.firstSlot.firstCheckOpportunityId)
    }
    if (table === 'learnMeasurementReportRows') {
      const report = row as Doc<'learnMeasurementReportRows'>
      const { snapshot } = report
      if (snapshot.kind === 'episode') return await clockKeyMatches(report, snapshot.clock, snapshot.assignmentId)
        && await clockKeyMatches(report, snapshot.replacementClock, snapshot.assignmentId)
      if (snapshot.kind === 'first_check_claim') return opportunityClockMatches(report, snapshot.clock, snapshot.firstCheckOpportunityId)
      if (snapshot.kind === 'first_check_claim_v2' && snapshot.firstSlot.kind === 'linked')
        return opportunityClockMatches(report, snapshot.firstSlot.clock, snapshot.firstSlot.firstCheckOpportunityId)
    }
    return true
  }
  return { referencesExist, enrollmentAnchorsMatch, resolve }
}

export const readActivationInventoryPage = internalQuery({
  args: { markerId: v.id('learnPilotFolderTombstones'), tableIndex: v.number(), cursor: v.union(v.string(), v.null(), inventoryCursor) },
  handler: async (ctx, { markerId, tableIndex, cursor }) => {
    const table = inventoryTables[tableIndex]
    if (!Number.isSafeInteger(tableIndex) || !table) throw new Error('Pilot inventory page unavailable')
    const marker = await ctx.db.get(markerId)
    if (!marker?.userId || !marker.creationKey || !marker.learningVoidId || !marker.objectiveId || marker.retirement)
      throw new Error('Pilot inventory scope unavailable')
    const ownerMarkers = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_userId_and_creationKey', q => q.eq('userId', marker.userId)).take(2)
    const [folder, space, objective] = await Promise.all([ctx.db.get(marker.folderId), ctx.db.get(marker.learningVoidId), ctx.db.get(marker.objectiveId)])
    const revision = objective && await ctx.db.get(objective.blueprintRevisionId)
    const blueprint = revision && await ctx.db.get(revision.blueprintId)
    if (ownerMarkers.length !== 1 || folder?.userId !== marker.userId || folder.parentId !== undefined || folder.documentCount !== 0
      || space?.userId !== marker.userId || space.folderId !== folder._id || space.status === 'archived'
      || objective?.userId !== marker.userId || revision?.userId !== marker.userId || revision.learningVoidId !== space._id
      || blueprint?.userId !== marker.userId || blueprint.learningVoidId !== space._id)
      throw new Error('Pilot inventory roots conflict')
    const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', marker.userId!)).unique()
    if (folder.pilotSpaceId !== space._id || space.pilotScoped !== true || owner?.hasPilotAuthority !== true || owner.hasRetiringPilot)
      throw new Error('Pilot inventory scope tags conflict')

    const roots = new Map<string, TableNames>([[folder._id, 'folders'], [space._id, 'learningVoids'], [objective._id, 'learnObjectives'],
      [revision._id, 'learnBlueprintRevisions'], [blueprint._id, 'learnBlueprints']])
    if (space.activeBlueprintRevisionId && space.activeBlueprintRevisionId !== revision._id) {
      const active = await ctx.db.get('learnBlueprintRevisions', space.activeBlueprintRevisionId)
      if (!active || active.userId !== marker.userId || active.learningVoidId !== space._id || active.blueprintId !== blueprint._id)
        throw new Error('Pilot inventory active blueprint revision conflicts with roots')
      roots.set(active._id, 'learnBlueprintRevisions')
    }
    const membership = (id: string) => ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => q.eq('markerId', markerId).eq('rowId', id))
    for (const [id, table] of roots) {
      if ((await ctx.meta.getTransactionMetrics()).bytesRead.used >= inventoryReadBytes) throw new Error('Pilot inventory roots exceed read budget')
      const rows = await membership(id).take(2)
      if (rows.length !== 1 || rows[0]!.table !== table || rows[0]!.deleted) throw new Error('Pilot inventory root membership incomplete')
    }

    const resume = cursor && typeof cursor === 'object' ? cursor : null
    if (resume && (resume.markerId !== markerId || resume.tableIndex !== tableIndex || table === 'learnPilotRetirementRows'
      || !Number.isSafeInteger(resume.offset) || resume.offset < 0 || !Number.isSafeInteger(resume.sliceSize)
      || resume.sliceSize < 1 || resume.sliceSize > inventorySliceSize)) throw new Error('Pilot inventory continuation unavailable')
    const pageCursor = resume ? resume.pageCursor : typeof cursor === 'string' ? cursor : null
    const bounds = { cursor: pageCursor, numItems: inventoryPageRows, maximumRowsRead: inventoryPageRows + 1, maximumBytesRead: inventoryPageBytes }
    const membershipPage = table === 'learnPilotRetirementRows'
      ? await ctx.db.query(table).withIndex('by_markerId_and_rowId', q => q.eq('markerId', markerId)).paginate(bounds) : null
    const page = membershipPage ?? await ctx.db.query(table).paginate(bounds)
    const { referencesExist, enrollmentAnchorsMatch, resolve } = inventoryResolver(ctx, markerId, new Set([...roots.keys(), markerId]), page.page)
    const matches = { classicOrForeignRows: 0, chatSources: 0, contributionSources: 0, cleanupReferences: 0, savedScopes: 0, extraObjectives: 0 }
    const allowedPilotTable = /^(?:learn(?:Activity|Adaptive|Artifact|Assessment|Blueprint|Claim|Jobs|Lifecycle|Measurement|Objective|Plan|PostSeal|Response|Scoring|Separation|Source)|learningThreads$|learningThreadActivit|mastery|sessionContent|study)/u.test(table)
    let unresolvedRows = membershipPage?.page.filter(entry => !membershipTarget(ctx, entry)).length ?? 0
    let rowsChecked = membershipPage ? membershipPage.page.length - unresolvedRows : 0
    const result = (next: { tableIndex: number, cursor: typeof cursor } | null) => ({
      markerId, table, tableIndex, tableCount: inventoryTables.length, rowsChecked, unresolvedRows, matches, next,
    })
    const first = resume ? page.page.findIndex(row => row._id === resume.rowId) : 0
    if (first < 0) throw new Error('Pilot inventory continuation row changed')
    let slicesRead = 0
    for (const row of membershipPage ? [] : page.page.slice(first)) {
      const root = roots.has(row._id)
      const references = await inventoryReferences(table, row, true)
      const saved = resume?.rowId === row._id ? resume : null
      if (saved && (saved.fingerprint !== await privacyDigest(references) || saved.offset > references.length))
        throw new Error('Pilot inventory continuation references changed')
      const extraObjective = references.some(target => target.table === 'learnObjectives' && target.id !== marker.objectiveId
        && ctx.db.normalizeId('learnObjectives', target.id) !== null)
      let offset = saved?.offset ?? 0
      let sliceSize = saved?.sliceSize ?? inventorySliceSize
      let linked = saved?.linked ?? false
      let unresolved = saved?.unresolved ?? false
      let ignoredMissing = saved?.ignoredMissing ?? false
      const pause = async () => result({ tableIndex, cursor: { markerId, tableIndex, pageCursor, rowId: row._id,
        fingerprint: saved?.fingerprint ?? await privacyDigest(references), offset, sliceSize, linked, unresolved, ignoredMissing } })
      if (!root && (await ctx.meta.getTransactionMetrics()).bytesRead.used >= inventoryReadBytes) {
        if (saved && slicesRead === 0) throw new Error('Pilot inventory page exceeds read budget')
        return await pause()
      }
      const entries = root ? [] : await membership(row._id).take(2)
      const member = root || entries.length > 0
      const verified = root || entries.length === 1 && entries[0]!.table === table && !entries[0]!.deleted
      const owned = 'userId' in row && row.userId === marker.userId
      const native = root || table !== 'learnObjectives' && owned && allowedPilotTable && verified
      if (references.length > inventoryLinksPerRow) unresolved = true
      else {
        while (offset < references.length) {
          const count = Math.min(sliceSize, references.length - offset)
          const slice = references.slice(offset, offset + count)
          try {
            if (native) unresolved ||= !await referencesExist(slice)
            else {
              const outcome = await resolve(slice)
              linked ||= outcome.linked
              unresolved ||= !outcome.complete
              ignoredMissing ||= outcome.ignoredMissing
            }
          } catch (error) {
            if (!(error instanceof InventoryReadLimit)) throw error
            if (!(count === 1 && saved?.offset === offset && saved.sliceSize === 1 && slicesRead === 0)) {
              sliceSize = Math.max(1, Math.floor(count / 2))
              return await pause()
            }
            unresolved = true
            offset++
            return await pause()
          }
          offset += count
          slicesRead++
          sliceSize = inventorySliceSize
        }
        if (native && !unresolved) {
          try { unresolved = !await enrollmentAnchorsMatch(table, row) }
          catch (error) {
            if (!(error instanceof InventoryReadLimit)) throw error
            if (!(saved?.offset === offset && slicesRead === 0)) return await pause()
            unresolved = true
          }
        }
      }
      if (unresolved || linked && ignoredMissing) unresolvedRows++
      else rowsChecked++
      if (native) {
        if (extraObjective) matches.extraObjectives++
        if (table === 'folders' && (row as Doc<'folders'>).referenceScope) matches.savedScopes++
        continue
      }
      if (!member && !linked) continue
      if (table === 'learnObjectives' || extraObjective) matches.extraObjectives++
      if (table === 'learnObjectives') continue
      if (table === 'messages') matches.chatSources++
      else if (table === 'learningThreadContributions') matches.contributionSources++
      else if (table === 'pendingCleanup') matches.cleanupReferences++
      else if (table === 'folders' && !(row as Doc<'folders'>).parentId && (row as Doc<'folders'>).referenceScope) matches.savedScopes++
      else matches.classicOrForeignRows++
    }
    const next = !page.isDone ? { tableIndex, cursor: page.continueCursor }
      : tableIndex + 1 < inventoryTables.length ? { tableIndex: tableIndex + 1, cursor: null } : null
    return result(next)
  },
})

async function schedule(ctx: MutationCtx, marker: OwnedMarker, delay = 0) {
  await ctx.scheduler.runAfter(delay, internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId: marker.userId })
}

export async function startPilotRetirement(ctx: MutationCtx, marker: Marker, userId: string, reportRevokedAt?: number) {
  if (marker.userId !== userId) throw new Error('Pilot cleanup authority unavailable')
  if (marker.retirement) return
  await recordPilotEvidenceChange(ctx, userId)
  await scheduleReportCacheInvalidation(ctx, userId, reportRevokedAt)
  await ctx.db.patch(marker._id, { retirement: initial, retirementUpdatedAt: Date.now() })
  const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (user) await ctx.db.patch(user._id, { hasRetiringPilot: true })
  forgetOwnerPilotMarker(ctx, userId)
  await schedule(ctx, { ...marker, userId })
}

export async function startNextAccountPilotRetirement(ctx: MutationCtx, userId: string) {
  const marker = await ctx.db.query('learnPilotFolderTombstones')
    .withIndex('by_userId_and_creationKey', q => q.eq('userId', userId)).first()
  if (marker) await startPilotRetirement(ctx, marker, userId)
  return !!marker
}

async function stage(ctx: MutationCtx, marker: OwnedMarker, table: TableNames, rowId: string) {
  const prior = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_table_and_rowId', q =>
    q.eq('markerId', marker._id).eq('table', table).eq('rowId', rowId)).first()
  if (prior) return false
  await ctx.db.insert('learnPilotRetirementRows', { markerId: marker._id, table, rowId, deleted: false })
  return true
}

function scopeMatches(ctx: MutationCtx, members: ReadonlySet<string | undefined>, table: TableNames, row: Doc<TableNames>) {
  if (members.has(row._id)) return true
  for (const target of retirementReferences(table, row)) {
    if (members.has(target.id) && isPilotScopedTable(target.table) && ctx.db.normalizeId(target.table as TableNames, target.id)) return true
  }
  return false
}

async function scan(ctx: MutationCtx, marker: OwnedMarker, state: Retirement): Promise<Retirement> {
  let { table, cursor, found } = state
  const membership = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => {
    const range = q.eq('markerId', marker._id)
    return state.memberAfter === undefined ? range : range.gt('rowId', state.memberAfter)
  }).take(membershipBatchSize + 1)
  const members = new Set([marker.folderId, marker.learningVoidId, marker.objectiveId,
    ...membership.slice(0, membershipBatchSize).flatMap(entry => membershipTarget(ctx, entry) ?? [])])
  let paginated = false
  const db = ctx.db as GenericDatabaseReader<GenericDataModel>
  for (let checked = 0; checked < 24 && table < tables.length; checked++) {
    const entry = tables[table]!
    const owned = () => db.query(entry.table).withIndex(entry.index, q => q.eq('userId', marker.userId))
    if (!cursor && !await owned().first()) { table++; continue }
    if (paginated) break
    const page = await owned().paginate({ cursor, numItems: entry.table === 'learnMeasurementReportRows' || entry.table === 'learnAssessmentExposures' ? largeRowBatchSize : batchSize, maximumBytesRead: scanBytes })
    paginated = true
    for (const candidate of page.page) {
      const row = candidate as Doc<TableNames>
      if (!('userId' in row) || row.userId !== marker.userId) throw new Error('Pilot cleanup ownership mismatch')
      if (entry.table === 'folders') {
        const folder = row as Doc<'folders'>
        const preference = folder.referenceScope
        if (preference && !members.has(folder._id)) {
          const folderIds = (preference.folderIds ?? []).filter(id => !members.has(id))
          const fileIds = (preference.fileIds ?? []).filter(id => !members.has(id))
          if (folderIds.length !== (preference.folderIds?.length ?? 0) || fileIds.length !== (preference.fileIds?.length ?? 0))
            await ctx.db.patch(folder._id, { referenceScope: { folderIds, fileIds } })
        }
      }
      if (!scopeMatches(ctx, members, entry.table, row)) continue
      if (entry.table === 'learnAssessmentExposures') {
        const exposure = row as Doc<'learnAssessmentExposures'>
        if (exposure.caseId && exposure.status !== 'requested_denied')
          await retainPilotStimulusExposure(ctx, marker.userId, exposure.caseId, exposure.stimulusHash)
      }
      if (await stage(ctx, marker, entry.table, row._id)) {
        const taggedTable = taggableLegacyPilotTables.find(table => table === entry.table)
        if (taggedTable && !hasStoredPilotScope(row)) await ctx.db.patch(taggedTable, row._id as Id<typeof taggedTable>, { pilotScoped: true })
        members.add(row._id)
        found = true
        if (entry.table === 'learnMeasurementReportRows') {
          await invalidateMeasurementReportRun(ctx, (row as Doc<'learnMeasurementReportRows'>).reportRunId)
        }
      }
    }
    if (!page.isDone) return { ...state, table, cursor: page.continueCursor, found }
    cursor = null
    table++
  }
  if (table < tables.length) return { ...state, table, cursor, found }
  // Each pass uses a bounded membership slice even when a single row has thousands of references.
  if (membership.length > membershipBatchSize) return { ...initial, phase: state.phase, found, memberAfter: membership[membershipBatchSize - 1]!.rowId }
  if (found) return initial
  return { ...initial, phase: state.phase === 'verify' ? 'finish' : 'delete' }
}

async function queueCleanup(ctx: MutationCtx, marker: OwnedMarker, fields: Pick<Doc<'pendingCleanup'>, 'documentId' | 'kind' | 'r2Key'>) {
  const id = await ctx.db.insert('pendingCleanup', { ...fields, pilotRetirementId: marker._id, userId: marker.userId, attempts: 0 })
  await stage(ctx, marker, 'pendingCleanup', id)
}

async function remove(ctx: MutationCtx, marker: OwnedMarker, entry: Doc<'learnPilotRetirementRows'>): Promise<'orphan' | 'pending' | 'removed'> {
  const table = entry.table as TableNames
  const id = membershipTarget(ctx, entry)
  if (!id) return 'orphan'
  const row = await ctx.db.get(id)
  if (!row) return 'orphan'
  if (!('userId' in row) || row.userId !== marker.userId) throw new Error('Pilot cleanup ownership mismatch')
  if (table === 'folders' && id === marker.folderId) return 'removed'
  switch (table) {
    case 'quizQuestions': {
      const page = await ctx.db.query('attemptAnswers').withIndex('by_questionId', q =>
        q.eq('questionId', id as Id<'quizQuestions'>)).paginate({ cursor: entry.cursor ?? null, numItems: largeRowBatchSize, maximumBytesRead: scanBytes })
      for (const answer of page.page) {
        const attempt = await ctx.db.get(answer.attemptId)
        if (!attempt || attempt.userId === marker.userId) await ctx.db.delete(answer._id)
      }
      if (!page.isDone) {
        await ctx.db.patch(entry._id, { cursor: page.continueCursor })
        return 'pending'
      }
      break
    }
    case 'quizAttempts': {
      const answers = await ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', id as Id<'quizAttempts'>)).take(largeRowBatchSize)
      for (const answer of answers) await ctx.db.delete(answer._id)
      if (answers.length === largeRowBatchSize) return 'pending'
      break
    }
    case 'documents': {
      const document = row as Doc<'documents'>
      if (document.r2Key) await queueCleanup(ctx, marker, { kind: 'r2', documentId: id, r2Key: document.r2Key })
      if (document.status === 'success' || document.status === 'indexing')
        await queueCleanup(ctx, marker, { kind: 'ai-search', documentId: id, r2Key: document.r2Key })
      break
    }
    case 'audioOverviewAudioArtifacts': {
      const artifact = row as Doc<'audioOverviewAudioArtifacts'>
      if (artifact.status !== 'deleted')
        await queueCleanup(ctx, marker, { kind: 'r2', documentId: id, r2Key: artifact.objectKey })
      break
    }
    case 'audioOverviewInterjectionsV2': {
      const interjection = row as Doc<'audioOverviewInterjectionsV2'>
      if (interjection.renderAttemptedAt === undefined || interjection.artifactId) break
      const r2Key = interjectionAudioObjectKey(interjection.jobId, interjection._id)
      const existing = await ctx.db.query('pendingCleanup').withIndex('by_r2Key', q => q.eq('r2Key', r2Key)).first()
      if (existing?.userId === marker.userId) await stage(ctx, marker, 'pendingCleanup', existing._id)
      else await queueCleanup(ctx, marker, { kind: 'r2', documentId: `audio-interjection:${id}`, r2Key })
      break
    }
    case 'learningThreadArtifacts': {
      const artifact = row as Doc<'learningThreadArtifacts'>
      if (artifact.r2ObjectKey && artifact.r2ObjectKey === await privateAdaptiveArtifactR2Key(marker.userId, artifact._id))
        await queueCleanup(ctx, marker, { kind: 'r2', documentId: id, r2Key: artifact.r2ObjectKey })
      break
    }
    case 'learnMeasurementReportRows':
      await invalidateMeasurementReportRun(ctx, (row as Doc<'learnMeasurementReportRows'>).reportRunId)
      break
    case 'learnMeasurementReportFacts':
      await ctx.db.patch(row._id as Id<'learnMeasurementReportFacts'>, { learningVoidId: undefined, fact: { kind: 'scope_retired' } })
      return 'removed'
    case 'pendingCleanup':
      await ctx.db.patch(row._id as Id<'pendingCleanup'>, { pilotRetirementId: marker._id })
      return 'removed'
  }
  for (const target of referenceTargets(scopeFields(schema.tables[table].validator), row)) {
    if (target.table !== '_storage') continue
    const fileId = ctx.db.system.normalizeId('_storage', target.id)
    if (fileId && await ctx.db.system.get(fileId)) await ctx.storage.delete(fileId)
  }
  await ctx.db.delete(id)
  return 'removed'
}

async function finishMembership(ctx: MutationCtx, marker: OwnedMarker) {
  const entries = await ctx.db.query('learnPilotRetirementRows')
    .withIndex('by_markerId_and_deleted', q => q.eq('markerId', marker._id)).take(finishBatchSize)
  for (const entry of entries) {
    if ((await ctx.meta.getTransactionMetrics()).bytesRead.used >= finishReadBytes) return 'more'
    const table = entry.table as TableNames
    const id = membershipTarget(ctx, entry)
    const row = id ? await ctx.db.get(table, id) : null
    if (row && (!('userId' in row) || row.userId !== marker.userId)) throw new Error('Pilot cleanup ownership mismatch')
    const retiredFact = table === 'learnMeasurementReportFacts' && row as Doc<'learnMeasurementReportFacts'> | null
    if (!row || table === 'folders' && id === marker.folderId
      || retiredFact && retiredFact.learningVoidId === undefined && retiredFact.fact.kind === 'scope_retired') {
      await ctx.db.delete(entry._id)
      continue
    }
    if (entry.deleted) await ctx.db.patch(entry._id, { deleted: false, cursor: undefined })
    return 'delete'
  }
  return entries.length < finishBatchSize ? 'done' : 'more'
}

export const runBatch = internalMutation({
  args: { markerId: v.id('learnPilotFolderTombstones'), userId: v.string() },
  handler: async (ctx, args) => {
    const marker = await ctx.db.get(args.markerId)
    if (!marker?.retirement || marker.userId !== args.userId) return
    const owned = { ...marker, userId: args.userId }
    await assertPilotCleanupAuthority(ctx, args)
    let state = marker.retirement
    let delay = 0
    if (state.phase === 'discover' || state.phase === 'verify') state = await scan(ctx, owned, state)
    else if (state.phase === 'delete') {
      const entries = await ctx.db.query('learnPilotRetirementRows')
        .withIndex('by_markerId_and_deleted', q => q.eq('markerId', marker._id).eq('deleted', false)).take(2)
      for (const entry of entries) {
        const result = await remove(ctx, owned, entry)
        if (result === 'orphan') await ctx.db.delete(entry._id)
        else if (result === 'removed') await ctx.db.patch(entry._id, { deleted: true })
        if (result === 'pending' || entry.table === 'quizAttempts' || entry.table === 'quizQuestions') break
      }
      if (!entries.length) state = { ...initial, phase: 'verify' }
    } else {
      const pending = await ctx.db.query('pendingCleanup')
        .withIndex('by_pilotRetirementId', q => q.eq('pilotRetirementId', marker._id)).first()
      if (pending) {
        await ctx.scheduler.runAfter(0, internal.accountDeletion.drainPendingCleanup, { userId: args.userId })
        delay = 60_000
      } else {
        const result = await finishMembership(ctx, owned)
        if (result === 'delete') state = { ...initial, phase: 'delete' }
        if (result === 'done') {
          const folder = await ctx.db.get(marker.folderId)
          if (folder?.userId === args.userId) await ctx.db.delete(folder._id)
          await ctx.db.delete(marker._id)
          const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.userId)).unique()
          if (user) await ctx.db.patch(user._id, { hasPilotAuthority: undefined, hasRetiringPilot: undefined, hasPilotProofs: undefined })
          if (await ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', args.userId)).first())
            await ctx.scheduler.runAfter(0, internal.accountDeletion.runDeletionBatch, { userId: args.userId })
          return
        }
      }
    }
    await ctx.db.patch(marker._id, { retirement: state, retirementUpdatedAt: Date.now() })
    await schedule(ctx, owned, delay)
  },
})

export const resumeStale = internalMutation({
  args: {},
  handler: async (ctx) => {
    const stale = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_retirementUpdatedAt', q =>
      q.gt('retirementUpdatedAt', undefined).lt('retirementUpdatedAt', Date.now() - 5 * 60_000)).take(16)
    for (const marker of stale) if (marker.userId && marker.retirement) await schedule(ctx, { ...marker, userId: marker.userId })
  },
})

export const deleteVoid = mutation({
  args: { learningVoidId: v.id('learningVoids') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const marker = await pilotMarkerForOwner(ctx, userId, { learningVoidId: args.learningVoidId })
    if (!marker || marker.userId !== userId) throw new Error('Learning Void is unavailable')
    await startPilotRetirement(ctx, marker, userId)
    return null
  },
})
