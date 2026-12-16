import { v, type Infer } from 'convex/values'
import type { GenericDatabaseWriter, GenericDataModel } from 'convex/server'
import { pilotInternalMutation as internalMutation, pilotMutation as mutation } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import type { Doc, Id, TableNames } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import schema from './schema'
import { assertPilotCleanupAuthority, clearPilotReportRetirement, hasStoredPilotScope, pilotMarkerForOwner } from './lib/learnV2PilotBoundary'
import { invalidatePilotExportCourseScope } from './lib/learnV2PersonalExport'
import { drainPilotInventoryWalk, startNextAccountPilotRetirement, startPilotRetirement } from './lib/learnV2PilotRetirementStart'
import { isPilotScopedTable, pendingCleanupReference, retirementReferences, referenceTargets, scopeFields, supportsPilotTag } from './lib/learnV2PilotReferences'
import { requireAuth } from './lib/auth'
import { privateAdaptiveArtifactR2Key } from './lib/learnAdaptiveArtifacts'
import { interjectionAudioObjectKey } from './lib/audioOverviewPolicy'
import { invalidateMeasurementReportRun } from './lib/learnV2MeasurementRetention'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { retainPilotStimulusExposure } from './lib/learnV2PilotStimulusExposure'
import { retireLearnReportFact } from './lib/learnV2MeasurementFacts'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { hasPilotExportTag, isLearnM4PhaseFCollection, isLearnM5CapstoneCollection, isLearnM5CreatorTrackCollection } from './lib/learnV2PersonalExportCollections'
import { isAnyPhaseDProgressionEnabled } from './lib/learnV2RevisionReplacement'
import { isAnyPhaseDTeachingEnabled } from './lib/learnV2LearnerBrief'
import { HAS_PHASE_E_CAPABILITIES, isLearnPhaseECollection } from '../shared/learn-phase-e-capabilities'
import { HAS_PHASE_G_CAPABILITIES, isLearnPhaseGCollection } from '../shared/learn-phase-g-capabilities'
import { HAS_M2_DAILY_LOOP_CAPABILITIES, isLearnM2DailyLoopCollection } from '../shared/learn-m2-capabilities'
import { HAS_M4_MULTIMODAL_CAPABILITIES, isLearnM4MultimodalCollection } from '../shared/learn-m4-multimodal-capabilities'
import { HAS_M4_PHASE_F_CAPABILITIES } from '../shared/learn-m4-phase-f-planner'
import { HAS_M5_CAPSTONE_CAPABILITIES } from '../shared/learn-m5-capstones'
import { HAS_M5_CREATOR_TRACK_CAPABILITIES } from '../shared/learn-m5-creator-tracks'
import { isLearnProgressionCollection } from '../shared/learn-v2-progression-storage-manifest'
import { isLearnTeachingBriefCollection } from '../shared/learn-v2-teaching-storage-manifest'
import { PHASE_G_DELETED_OWNER, preparePhaseGReservationForAccountDeletion } from './learnPhaseGSearch'
import { deleteSnapshotRightsKeys, hasSnapshotRightsKeys } from './lib/learnPhaseGSourceAuthority'

export { drainPilotInventoryWalk, startNextAccountPilotRetirement, startPilotRetirement }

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
  learnPlanWorkPins: 'by_userId_and_learningVoidId_and_releasedAt',
}
type TablePolicy = { kind: 'authority' | 'attempt' } | { kind: 'owner', index: string }
export const retirementTablePolicy: Record<string, TablePolicy> = Object.fromEntries(Object.keys(schema.tables)
  .filter(isPilotScopedTable)
  .map(table => {
    if (['learnPilotFolderTombstones', 'learnPilotRetirementRows', 'learnPilotInventoryFrontiers', 'learnPilotInventoryWalkOwners'].includes(table))
      return [table, { kind: 'authority' }]
    if (table === 'attemptAnswers') return [table, { kind: 'attempt' }]
    return [table, { kind: 'owner', index: ownerIndexes[table as TableNames] ?? 'by_userId' }]
  }))
const baseTables = Object.entries(retirementTablePolicy).flatMap(([table, policy]) =>
  policy.kind === 'owner' && !isLearnPhaseGCollection(table) ? [{ table: table as TableNames, index: policy.index }] : [])
const phaseGTables = Object.entries(retirementTablePolicy).flatMap(([table, policy]) =>
  policy.kind === 'owner' && isLearnPhaseGCollection(table) ? [{ table: table as TableNames, index: policy.index }] : [])

const inventoryTables = Object.entries(retirementTablePolicy)
  .filter(([table, policy]) => policy.kind !== 'authority'
    && (isAnyPhaseDProgressionEnabled() || !isLearnProgressionCollection(table))
    && (isAnyPhaseDTeachingEnabled() || !isLearnTeachingBriefCollection(table))
    && (HAS_PHASE_E_CAPABILITIES || !isLearnPhaseECollection(table))
    && (HAS_PHASE_G_CAPABILITIES || !isLearnPhaseGCollection(table))
    && (HAS_M2_DAILY_LOOP_CAPABILITIES || !isLearnM2DailyLoopCollection(table))
    && (HAS_M4_MULTIMODAL_CAPABILITIES || !isLearnM4MultimodalCollection(table))
    && (HAS_M4_PHASE_F_CAPABILITIES || !isLearnM4PhaseFCollection(table))
    && (HAS_M5_CAPSTONE_CAPABILITIES || !isLearnM5CapstoneCollection(table))
    && (HAS_M5_CREATOR_TRACK_CAPABILITIES || !isLearnM5CreatorTrackCollection(table)))
  .map(([table]) => table as TableNames)
inventoryTables.push('learnPilotRetirementRows')
export const activationInventoryTables: readonly TableNames[] = inventoryTables
const inventoryPageRows = 8
const inventoryPageBytes = 512 * 1024
const inventoryLinkReads = 512
const inventoryStepsPerPage = 2048
const inventoryReadBytes = 10 * 1024 * 1024
const inventoryCursorFrames = 64
const inventoryFrontierLifetimeMs = 24 * 60 * 60 * 1000
const inventoryFilterBytes = 32 * 1024
const inventoryLink = v.object({ table: v.string(), id: v.string(), ingestionTask: v.optional(v.literal(true)) })
const inventoryFrame = v.object({ ...inventoryLink.fields, offset: v.number(), fingerprint: v.optional(v.string()), ownerId: v.optional(v.string()) })
const inventoryTraversal = v.object({ native: v.boolean(), offset: v.number(), path: v.array(inventoryFrame), linked: v.boolean(), unresolved: v.boolean(),
  spill: v.optional(v.object({ walkId: v.string(), depth: v.number(), topId: v.optional(v.id('learnPilotInventoryFrontiers')) })) })
const inventoryWalk = v.object({ id: v.string(), expiresAt: v.number() })
const inventoryCursor = v.object({ markerId: v.id('learnPilotFolderTombstones'), tableIndex: v.number(), pageCursor: v.union(v.string(), v.null()),
  rowId: v.optional(v.string()), fingerprint: v.optional(v.string()), traversal: v.optional(v.union(v.null(), inventoryTraversal)), walk: v.optional(inventoryWalk) })
class InventoryReadLimit extends Error {}

type InventoryLink = Infer<typeof inventoryLink>
type InventoryFrame = Infer<typeof inventoryFrame>
type InventoryTarget = InventoryLink & { requiredId?: true }
type InventoryTraversal = Infer<typeof inventoryTraversal>
type InventoryWalk = Infer<typeof inventoryWalk>
type InventoryCursor = string | null | Infer<typeof inventoryCursor>
type InventoryPage = { markerId: Id<'learnPilotFolderTombstones'>, table: TableNames, tableIndex: number, tableCount: number, rowsChecked: number,
  status?: 'restart_required', reasonCode?: 'walk_expired' | 'walk_unavailable',
  unresolvedRows: number, matches: Record<'classicOrForeignRows' | 'chatSources' | 'contributionSources' | 'cleanupReferences' | 'savedScopes' | 'extraObjectives', number>,
  next: { tableIndex: number, cursor: InventoryCursor } | null }
type InventoryCheckpoint = { request: string, next: string | null, page: InventoryPage }
type InventoryScope = { userId: string, learningVoidId?: Id<'learningVoids'> }
type InventoryClock = { anchorKind: string, anchorEventId: string } | null

function inventoryLinkKey({ table, id, ingestionTask }: InventoryLink) {
  return `${table}:${id}:${ingestionTask ? 'ingestion' : 'scope'}`
}

function ancestorFilterBits(key: string) {
  let hash = 2166136261, stride = 5381
  for (let index = 0; index < key.length; index++) {
    const char = key.charCodeAt(index)
    hash = Math.imul(hash ^ char, 16777619)
    stride = Math.imul(stride, 33) ^ char
  }
  return [0, 1, 2, 3].map(index => (hash + index * (stride | 1)) & (inventoryFilterBytes * 8 - 1))
}

function inventoryReferences(table: TableNames, row: Doc<TableNames>, includeSavedScope = false): InventoryTarget[] {
  const references: InventoryTarget[] = [...retirementReferences(table, row)]
  if (table === 'documents') {
    const { taskId } = row as Doc<'documents'>
    for (const target of references) if (target.table === 'tasks' && target.id === taskId) target.ingestionTask = true
  }
  if (includeSavedScope && table === 'folders') {
    const { referenceScope } = row as Doc<'folders'>
    references.push(...(referenceScope?.folderIds ?? []).map(id => ({ table: 'folders', id })),
      ...(referenceScope?.fileIds ?? []).map(id => ({ table: 'documents', id })))
  }
  if (table === 'pendingCleanup') {
    const encoded = pendingCleanupReference(row)
    if (encoded) for (const target of references)
      if (target.table === encoded.table && target.id === encoded.id) target.requiredId = true
  }
  return references
}

async function pilotContentId(ctx: QueryCtx, rowId: string) {
  return await ctx.db.query('learnPilotContentIds').withIndex('by_rowId', q => q.eq('rowId', rowId)).unique()
}

function membershipTarget(ctx: QueryCtx | MutationCtx, { table, rowId }: Doc<'learnPilotRetirementRows'>) {
  return Object.hasOwn(retirementTablePolicy, table) && retirementTablePolicy[table]?.kind !== 'authority'
    ? ctx.db.normalizeId(table as TableNames, rowId) : null
}

function inventoryDepth(ctx: MutationCtx, markerId: Id<'learnPilotFolderTombstones'>, walkId: string, depth: number) {
  return ctx.db.query('learnPilotInventoryFrontiers').withIndex('by_markerId_and_walkId_and_depth', q =>
    q.eq('markerId', markerId).eq('walkId', walkId).eq('depth', depth)).unique()
}

function inventoryOwners(ctx: MutationCtx, markerId: Id<'learnPilotFolderTombstones'>, walkId?: string) {
  return ctx.db.query('learnPilotInventoryWalkOwners').withIndex('by_markerId_and_walkId_and_userId', q =>
    walkId === undefined ? q.eq('markerId', markerId) : q.eq('markerId', markerId).eq('walkId', walkId))
}

function inventoryRowOwner(row: Doc<TableNames> | null | undefined) {
  if (!row) return undefined
  if ('userId' in row && typeof row.userId === 'string') return row.userId
  if ('tokenIdentifier' in row && typeof row.tokenIdentifier === 'string') return row.tokenIdentifier
  return undefined
}

function inventoryResolver(ctx: MutationCtx, markerId: Id<'learnPilotFolderTombstones'>, roots: ReadonlySet<string>, rows: Doc<TableNames>[],
  priorWalk?: InventoryWalk, savedFilter?: ArrayBuffer) {
  const stored = new Map<string, Doc<TableNames> | null>(rows.map(row => [row._id, row]))
  const scope = new Map<string, 'pilot' | 'missing_pilot' | InventoryTarget[]>()
  const registered = new Map<string, boolean>()
  const fingerprints = new Map<string, string>()
  const spilledOwners = new Set<string>()
  let walk = priorWalk
  let ancestorFilter = savedFilter ? new Uint8Array(savedFilter) : undefined
  let remaining = inventoryLinkReads
  let steps = inventoryStepsPerPage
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
  const hasRegisteredTarget = async (id: string) => {
    const prior = registered.get(id)
    if (prior !== undefined) return prior
    await charge()
    const found = !!await pilotContentId(ctx, id)
    registered.set(id, found)
    return found
  }
  const readScopeTarget = async (id: Id<TableNames>, table: TableNames, link: InventoryLink) => {
    const key = inventoryLinkKey(link)
    const prior = scope.get(key)
    if (prior !== undefined) return prior
    await charge()
    const member = await ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_table_and_rowId', q =>
      q.eq('markerId', markerId).eq('table', table).eq('rowId', id)).first()
    let result: 'pilot' | 'missing_pilot' | InventoryTarget[]
    if (member) result = 'pilot'
    else {
      // The task's own inventory page checks its outgoing scope. Document ingestion only needs indexed pilot provenance here.
      const row = !link.ingestionTask || await hasRegisteredTarget(id) ? await readStoredTarget(id, table) : null
      if (row) result = inventoryReferences(table, row)
      else result = await hasRegisteredTarget(id) ? 'missing_pilot' : []
    }
    scope.set(key, result)
    return result
  }
  const rememberReferences = async (frame: InventoryFrame) => {
    if (!frame.offset || frame.fingerprint) return
    const references = scope.get(inventoryLinkKey(frame))
    if (Array.isArray(references)) frame.fingerprint = await privacyDigest(references)
  }
  const spillOldestFrame = async (state: InventoryTraversal) => {
    if (!state.spill) {
      if (!walk) {
        walk = { id: crypto.randomUUID(), expiresAt: Date.now() + inventoryFrontierLifetimeMs }
        await ctx.scheduler.runAt(walk.expiresAt, internal.learnV2PilotRetirement.clearInventoryFrontier, { markerId, walkId: walk.id })
      }
      state.spill = { walkId: walk.id, depth: 0 }
      ancestorFilter = new Uint8Array(inventoryFilterBytes)
    }
    const frame = state.path.shift()!
    await rememberReferences(frame)
    if (frame.ownerId) spilledOwners.add(frame.ownerId)
    const targetKey = inventoryLinkKey(frame)
    const filter = ancestorFilter!
    for (const bit of ancestorFilterBits(targetKey)) filter[bit >>> 3] = filter[bit >>> 3]! | (1 << (bit & 7))
    state.spill.topId = await ctx.db.insert('learnPilotInventoryFrontiers', { markerId, walkId: state.spill.walkId,
      depth: ++state.spill.depth, previousId: state.spill.topId, targetKey, data: JSON.stringify(frame) })
  }
  const follow = async (state: InventoryTraversal, targets: InventoryTarget[]) => {
    const active = new Set(state.path.map(inventoryLinkKey))
    const completed = new Set<string>()
    const descend = async (target: InventoryTarget) => {
      if (!(state.native ? Object.hasOwn(schema.tables, target.table) : isPilotScopedTable(target.table))) return
      const table = target.table as TableNames
      const id = ctx.db.normalizeId(table, target.id)
      if (!id) { if (target.requiredId) state.unresolved = true; return }
      if (roots.has(id)) { state.linked = true; return }
      const link = { table, id, ...(!state.native && target.ingestionTask ? { ingestionTask: true as const } : {}) }
      const key = inventoryLinkKey(link)
      if (active.has(key) || completed.has(key)) return
      // The filter can only avoid reads for definite non-members.
      if (state.spill?.depth && ancestorFilterBits(key).every(bit => (ancestorFilter![bit >>> 3]! & (1 << (bit & 7))) !== 0)) {
        await charge()
        const ancestor = await ctx.db.query('learnPilotInventoryFrontiers').withIndex('by_markerId_and_walkId_and_targetKey', q =>
          q.eq('markerId', markerId).eq('walkId', state.spill!.walkId).eq('targetKey', key)).first()
        if (ancestor) return
      }
      if (state.path.length === inventoryCursorFrames) await spillOldestFrame(state)
      active.add(key)
      state.path.push({ ...link, offset: 0 })
    }
    while (state.path.length || state.spill?.depth || state.offset < targets.length) {
      if (steps-- <= 0) throw new InventoryReadLimit()
      if (!state.path.length && state.spill?.depth) {
        await charge()
        const spilled = state.spill.topId && await ctx.db.get(state.spill.topId)
        if (!spilled || spilled.markerId !== markerId || spilled.walkId !== state.spill.walkId || spilled.depth !== state.spill.depth)
          throw new Error('Pilot inventory continuation expired')
        const frame = JSON.parse(spilled.data) as InventoryFrame
        await ctx.db.delete(spilled._id)
        state.spill.depth--
        state.spill.topId = spilled.previousId
        state.path.push(frame)
        active.add(inventoryLinkKey(frame))
      }
      const frame = state.path.at(-1)
      if (!frame) { await descend(targets[state.offset]!); state.offset++; continue }
      const table = frame.table as TableNames
      const id = Object.hasOwn(schema.tables, table) ? ctx.db.normalizeId(table, frame.id) : null
      if (!id || frame.ingestionTask && table !== 'tasks') throw new Error('Pilot inventory continuation target unavailable')
      if (state.native) {
        if (!await readStoredTarget(id, table)) state.unresolved = true
      } else {
        const references = await readScopeTarget(id, table, frame)
        const row = stored.get(id)
        frame.ownerId ??= inventoryRowOwner(row)
        if (!frame.ownerId && table === 'attemptAnswers' && row && 'attemptId' in row)
          frame.ownerId = inventoryRowOwner(await readStoredTarget(row.attemptId as Id<'quizAttempts'>, 'quizAttempts'))
        if (references === 'pilot') state.linked = true
        else if (references === 'missing_pilot') state.unresolved = true
        else {
          if (frame.fingerprint) {
            const key = inventoryLinkKey(frame)
            let current = fingerprints.get(key)
            if (current === undefined) { current = await privacyDigest(references); fingerprints.set(key, current) }
            if (frame.fingerprint !== current) throw new Error('Pilot inventory continuation references changed')
          }
          if (frame.offset > references.length) throw new Error('Pilot inventory continuation references changed')
          if (frame.offset < references.length) { await descend(references[frame.offset]!); frame.offset++; continue }
        }
      }
      state.path.pop()
      const key = inventoryLinkKey(frame)
      active.delete(key)
      completed.add(key)
    }
  }
  const checkpoint = async (state: InventoryTraversal) => {
    const tail = state.path.at(-1)
    if (tail && tail.offset === 0 && !tail.ownerId) {
      state.path.pop()
      const parent = state.path.at(-1)
      if (parent) parent.offset--
      else state.offset--
    }
    for (const frame of state.path) await rememberReferences(frame)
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
  return { follow, checkpoint, enrollmentAnchorsMatch, spilledOwners, get walk() { return walk }, get ancestorFilter() { return ancestorFilter?.buffer } }
}

export const clearInventoryFrontier = internalMutation({
  args: { markerId: v.id('learnPilotFolderTombstones'), walkId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!await drainPilotInventoryWalk(ctx, args.markerId, args.walkId))
      await ctx.scheduler.runAfter(0, internal.learnV2PilotRetirement.clearInventoryFrontier, args)
    return null
  },
})

export const readActivationInventoryPage = internalMutation({
  args: { markerId: v.id('learnPilotFolderTombstones'), tableIndex: v.number(), cursor: v.union(v.string(), v.null(), inventoryCursor) },
  handler: async (ctx, { markerId, tableIndex, cursor }): Promise<InventoryPage> => {
    const table = inventoryTables[tableIndex]
    if (!Number.isSafeInteger(tableIndex) || !table) throw new Error('Pilot inventory page unavailable')
    const resume = cursor && typeof cursor === 'object' ? cursor : null
    const traversal = resume?.traversal
    const validOffset = (offset: number) => Number.isSafeInteger(offset) && offset >= 0
    if (resume && (resume.markerId !== markerId || resume.tableIndex !== tableIndex
      || (resume.rowId === undefined ? !resume.walk || resume.fingerprint !== undefined || traversal !== undefined
        : resume.fingerprint === undefined || traversal === undefined || table === 'learnPilotRetirementRows')
      || resume.walk && traversal?.spill && resume.walk.id !== traversal.spill.walkId)
      || traversal && (!validOffset(traversal.offset) || traversal.path.length > inventoryCursorFrames || traversal.path.some(frame => !validOffset(frame.offset))
        || traversal.spill && !validOffset(traversal.spill.depth))) throw new Error('Pilot inventory continuation unavailable')
    const walkId = resume?.walk?.id ?? traversal?.spill?.walkId
    const matches = { classicOrForeignRows: 0, chatSources: 0, contributionSources: 0, cleanupReferences: 0, savedScopes: 0, extraObjectives: 0 }
    const restart = (reasonCode: NonNullable<InventoryPage['reasonCode']>): InventoryPage => ({ markerId, table, tableIndex,
      tableCount: inventoryTables.length, status: 'restart_required', reasonCode, rowsChecked: 0, unresolvedRows: 1, matches, next: null })
    if (resume?.walk && Date.now() >= resume.walk.expiresAt) return restart('walk_expired')
    const checkpointRow = walkId ? await inventoryDepth(ctx, markerId, walkId, 0) : null
    if (walkId && !checkpointRow) return restart('walk_unavailable')
    const expiresAt = checkpointRow?.expiresAt
    if (checkpointRow && (expiresAt === undefined || Date.now() >= expiresAt)) return restart('walk_expired')
    if (resume?.walk && resume.walk.expiresAt !== expiresAt) throw new Error('Pilot inventory deadline changed')
    const request = await privacyDigest(cursor)
    const priorWalk = walkId && expiresAt !== undefined ? { id: walkId, expiresAt } : undefined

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
      if (!owner.hasPilotContentIds || (await pilotContentId(ctx, id))?.userId !== marker.userId) throw new Error('Pilot inventory root content registry incomplete')
    }

    const pageCursor = resume ? resume.pageCursor : typeof cursor === 'string' ? cursor : null
    const bounds = { cursor: pageCursor, numItems: inventoryPageRows, maximumRowsRead: inventoryPageRows + 1, maximumBytesRead: inventoryPageBytes }
    const readPage = async () => {
      const membershipPage = table === 'learnPilotRetirementRows'
        ? await ctx.db.query(table).withIndex('by_markerId_and_rowId', q => q.eq('markerId', markerId)).paginate(bounds) : null
      return { membershipPage, page: membershipPage ?? await ctx.db.query(table).paginate(bounds) }
    }
    const savedFilter = checkpointRow?.ancestorFilter
    if (checkpointRow) {
      const previous = JSON.parse(checkpointRow.data) as InventoryCheckpoint
      if (previous.request === request) {
        const next = previous.page.next?.cursor
        if (!previous.page.next) return previous.page
        if (!next || typeof next !== 'object' || !next.walk) return restart('walk_unavailable')
        if (next.rowId !== undefined) next.pageCursor = pageCursor
        else if (next.tableIndex === tableIndex) next.pageCursor = (await readPage()).page.continueCursor
        if (await privacyDigest(next) !== previous.next) return restart('walk_unavailable')
        return previous.page
      }
      if (previous.next !== request) throw new Error('Pilot inventory continuation changed')
      if (traversal?.spill && savedFilter?.byteLength !== inventoryFilterBytes) throw new Error('Pilot inventory continuation unavailable')
    }
    const { page, membershipPage } = await readPage()
    const inventoryRows = new Map(page.page.map(row => [String(row._id), row]))
    const resolver = inventoryResolver(ctx, markerId, new Set([...roots.keys(), markerId]), page.page, priorWalk, savedFilter)
    const { follow, checkpoint, enrollmentAnchorsMatch } = resolver
    const allowedPilotTable = table === 'learnPilotAccessLosses' || table === 'learnPilotCanvasManifestEvents'
      || (isAnyPhaseDProgressionEnabled() && isLearnProgressionCollection(table))
      || (isAnyPhaseDTeachingEnabled() && isLearnTeachingBriefCollection(table))
      || (HAS_PHASE_E_CAPABILITIES && isLearnPhaseECollection(table))
      || (HAS_PHASE_G_CAPABILITIES && isLearnPhaseGCollection(table))
      || /^(?:learn(?:Activity|Adaptive|Artifact|Assessment|Blueprint|Claim|Jobs|Lifecycle|Measurement|Objective|Plan|PostSeal|Response|Scoring|Separation|Session|Source)|learningThreads$|learningThreadActivit|mastery|sessionContent|study)/u.test(table)
    let unresolvedRows = 0, rowsChecked = 0
    for (const entry of membershipPage?.page ?? []) {
      const id = membershipTarget(ctx, entry)
      if (!id || !roots.has(id) && (await pilotContentId(ctx, id))?.userId !== marker.userId) unresolvedRows++
      else rowsChecked++
    }
    const result = async (next: InventoryPage['next']): Promise<InventoryPage> => {
      const page = { markerId, table, tableIndex, tableCount: inventoryTables.length, rowsChecked, unresolvedRows, matches, next }
      const walk = resolver.walk
      if (!walk) return page
      if (Date.now() >= walk.expiresAt) return restart('walk_expired')
      const nextCursor = next?.cursor && typeof next.cursor === 'object' ? next.cursor : null
      const cursorRow = nextCursor?.rowId !== undefined ? inventoryRows.get(nextCursor.rowId)
        : typeof next?.cursor === 'string' ? [...inventoryRows.values()].at(-1) : undefined
      const cursorOwner = inventoryRowOwner(cursorRow) ?? (table === 'attemptAnswers' && cursorRow
        ? inventoryRowOwner(await ctx.db.get('quizAttempts', (cursorRow as Doc<'attemptAnswers'>).attemptId)) : undefined)
      const owners = new Set([marker.userId, cursorOwner, ...resolver.spilledOwners, ...(nextCursor?.traversal?.path ?? []).map(frame => frame.ownerId)])
      for (const userId of owners) {
        if (!userId) continue
        if (await hasAccountDeletionTombstone(ctx, userId)) throw new Error('Pilot inventory references an account under deletion')
        const linked = await ctx.db.query('learnPilotInventoryWalkOwners').withIndex('by_markerId_and_walkId_and_userId', q =>
          q.eq('markerId', markerId).eq('walkId', walk.id).eq('userId', userId)).unique()
        if (!linked) await ctx.db.insert('learnPilotInventoryWalkOwners', { markerId, walkId: walk.id, userId })
      }
      const continuation = next ? { tableIndex: next.tableIndex, cursor: nextCursor ? { ...nextCursor, walk }
        : { markerId, tableIndex: next.tableIndex, pageCursor: typeof next.cursor === 'string' ? next.cursor : null, walk } } : null
      const savedNext = continuation ? { ...continuation, cursor: { ...continuation.cursor, pageCursor: null } } : null
      const data = JSON.stringify({ request, next: continuation ? await privacyDigest(continuation.cursor) : null,
        page: { ...page, next: savedNext } } satisfies InventoryCheckpoint)
      const ancestorFilter = nextCursor?.traversal?.spill ? resolver.ancestorFilter : undefined
      if (checkpointRow) await ctx.db.patch(checkpointRow._id, { data, ancestorFilter })
      else await ctx.db.insert('learnPilotInventoryFrontiers', { markerId, walkId: walk.id, depth: 0, data, ancestorFilter, expiresAt: walk.expiresAt })
      page.next = continuation
      return page
    }
    const first = resume?.rowId !== undefined ? page.page.findIndex(row => row._id === resume.rowId) : 0
    if (first < 0) throw new Error('Pilot inventory continuation row changed')
    for (const row of membershipPage ? [] : page.page.slice(first)) {
      const root = roots.has(row._id)
      const references = inventoryReferences(table, row, true)
      const saved = resume?.rowId === row._id ? resume : null
      const fingerprint = () => privacyDigest(references)
      if (saved && saved.fingerprint !== await fingerprint()) throw new Error('Pilot inventory continuation references changed')
      const pause = async (traversal: InventoryTraversal | null) => result({ tableIndex, cursor: { markerId, tableIndex, pageCursor, rowId: row._id,
        fingerprint: saved?.fingerprint ?? await fingerprint(), traversal } })
      const extraObjective = references.some(target => target.table === 'learnObjectives' && target.id !== marker.objectiveId
        && ctx.db.normalizeId('learnObjectives', target.id) !== null)
      if (!root && (await ctx.meta.getTransactionMetrics()).bytesRead.used >= inventoryReadBytes) {
        if (saved || rowsChecked + unresolvedRows === 0) throw new Error('Pilot inventory page exceeds read budget')
        return await pause(null)
      }
      const entries = root ? [] : await membership(row._id).take(2)
      const member = root || entries.length > 0
      const verified = root || entries.length === 1 && entries[0]!.table === table && !entries[0]!.deleted
      const owned = 'userId' in row && row.userId === marker.userId
      const native = root || table !== 'learnObjectives' && owned && allowedPilotTable && verified
      const state: InventoryTraversal = saved?.traversal ?? { native, offset: 0, path: [], linked: false, unresolved: false }
      if (state.native !== native || state.offset > references.length) throw new Error('Pilot inventory continuation scope changed')
      const startPosition = saved?.traversal ? JSON.stringify(state) : null
      if (native && !root && (await pilotContentId(ctx, row._id))?.userId !== marker.userId) state.unresolved = true
      if (native && (hasPilotExportTag(table) && (!('pilotScoped' in row) || row.pilotScoped !== true)
        || table === 'sessionContent' && (row as Doc<'sessionContent'>).pilotSpaceId !== marker.learningVoidId)) state.unresolved = true
      try {
        await follow(state, references)
        if (native && !await enrollmentAnchorsMatch(table, row)) state.unresolved = true
      } catch (error) {
        if (!(error instanceof InventoryReadLimit)) throw error
        await checkpoint(state)
        if (startPosition === JSON.stringify(state)) throw new Error('Pilot inventory page exceeds read budget', { cause: error })
        return await pause(state)
      }
      if (state.unresolved) unresolvedRows++
      else rowsChecked++
      if (native) {
        if (extraObjective) matches.extraObjectives++
        if (table === 'folders' && (row as Doc<'folders'>).referenceScope) matches.savedScopes++
        continue
      }
      if (!member && !state.linked) continue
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
    return await result(next)
  },
})

async function schedule(ctx: MutationCtx, marker: OwnedMarker, delay = 0) {
  await ctx.scheduler.runAfter(delay, internal.learnV2PilotRetirement.runBatch, { markerId: marker._id, userId: marker.userId })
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
  const db = ctx.db as GenericDatabaseWriter<GenericDataModel>
  const activeTables = [
    ...baseTables,
    ...(HAS_PHASE_G_CAPABILITIES ? phaseGTables : []),
  ]
  for (let checked = 0; checked < 24 && table < activeTables.length; checked++) {
    const entry = activeTables[table]!
    if (entry.table === 'phaseGSearchReservations') {
      const owner = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', marker.userId))
        .unique()
      if (owner?.hasPhaseGSearchRecords !== true) {
        table++
        continue
      }
    }
    const owned = () => db.query(entry.table).withIndex(entry.index, q => q.eq('userId', marker.userId))
    if (!cursor && !await owned().first()) { table++; continue }
    if (paginated) break
    const page = await owned().paginate({ cursor, numItems: entry.table === 'learnMeasurementReportRows' || entry.table === 'learnAssessmentExposures' ? largeRowBatchSize : batchSize, maximumBytesRead: scanBytes })
    paginated = true
    let invalidatedCourseScope = false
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
      let tagged = false
      if (supportsPilotTag(entry.table) && !hasStoredPilotScope(row)) {
        const target = ctx.db.normalizeId(entry.table, row._id)
        if (target) {
          await db.patch(entry.table, target, { pilotScoped: true })
          tagged = true
        }
      }
      const staged = await stage(ctx, marker, entry.table, row._id)
      if (staged) {
        members.add(row._id)
        found = true
        if (entry.table === 'learnMeasurementReportRows') {
          await invalidateMeasurementReportRun(ctx, (row as Doc<'learnMeasurementReportRows'>).reportRunId)
        }
      }
      if (!invalidatedCourseScope && (tagged || staged) && (entry.table === 'courses' || entry.table === 'courseSections')) {
        await invalidatePilotExportCourseScope(ctx, marker.userId)
        invalidatedCourseScope = true
      }
    }
    if (!page.isDone) return { ...state, table, cursor: page.continueCursor, found }
    cursor = null
    table++
  }
  if (table < activeTables.length) return { ...state, table, cursor, found }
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
  if (table === 'phaseGSearchReservations') {
    const reservation = row as Doc<'phaseGSearchReservations'>
    if (reservation.userId === PHASE_G_DELETED_OWNER
      && reservation.learningVoidId === undefined
      && reservation.blueprintRevisionId === undefined) {
      return 'removed'
    }
  }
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
      await retireLearnReportFact(ctx, row as Doc<'learnMeasurementReportFacts'>)
      return 'removed'
    case 'learnSourceSnapshots': {
      const snapshot = row as Doc<'learnSourceSnapshots'>
      if (hasSnapshotRightsKeys(snapshot)) {
        await deleteSnapshotRightsKeys(ctx, snapshot._id)
      }
      break
    }
    case 'pendingCleanup':
      await ctx.db.patch(row._id as Id<'pendingCleanup'>, { pilotRetirementId: marker._id })
      return 'removed'
    case 'phaseGSearchReservations':
      await preparePhaseGReservationForAccountDeletion(ctx, row as Doc<'phaseGSearchReservations'>, Date.now())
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
    const anonymizedPhaseG = table === 'phaseGSearchReservations' && row as Doc<'phaseGSearchReservations'> | null
    if (anonymizedPhaseG && anonymizedPhaseG.userId === PHASE_G_DELETED_OWNER
      && anonymizedPhaseG.learningVoidId === undefined
      && anonymizedPhaseG.blueprintRevisionId === undefined) {
      await ctx.db.delete(entry._id)
      continue
    }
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
          const frontier = await ctx.db.query('learnPilotInventoryFrontiers').withIndex('by_markerId_and_walkId_and_depth', q =>
            q.eq('markerId', marker._id)).take(128)
          const inventory = frontier.length ? frontier : await inventoryOwners(ctx, marker._id).take(128)
          if (inventory.length) {
            for (const row of inventory) await ctx.db.delete(row._id)
            await schedule(ctx, owned)
            return
          }
          const folder = await ctx.db.get(marker.folderId)
          if (folder?.userId === args.userId) await ctx.db.delete(folder._id)
          await ctx.db.delete(marker._id)
          await clearPilotReportRetirement(ctx, args.userId)
          const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.userId)).unique()
          if (user) await ctx.db.patch(user._id, { hasPilotAuthority: undefined, pilotLearningVoidId: undefined, hasRetiringPilot: undefined, hasPilotProofs: undefined })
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
