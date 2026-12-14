import { LearnAccessError } from '../../shared/learn-v2-errors'
import { PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'
import { hasStoredPilotScope, matchesPilotTargets, pilotMarkerForTargets, pilotTargets, readWithoutLegacyPilotRows, withStoredPilotMembership, type PilotTarget } from './learnV2PilotBoundary'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { requireAuth } from './auth'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { prepareLearnResponseAssistanceForOwner } from './learnV2Responses'
import { LEARN_V2_PUBLIC_API_VERSION, parsePublicLearnRequest } from './learnV2PublicContract'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_ASSISTANCE_POLICY_VERSION, learnResponseIdempotencyKeySchema } from '../../shared/learn-v2-responses'
import { isLearnAssessmentTestOnly } from '../../shared/learn-v2-delayed-check'
import { hasTodayReadRoom, readInterruptedTodayTeachingScope, readTodayAdmissionInventory, readTodayGateInterruptions, readTodayPreparationRows,
  readTodayTeachingScope, recordTodayGateInterruptions, todayAdmissionEnabled, usesTodayAdmission } from './learnV2TodayAdmission'
import { inspectStoredMessageProof } from './learnV2MessageProvenance'
import { readLearnCheckActionability } from './learnV2CheckActionability'
import { isLearnReadIncomplete, learnReadContext, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { LEARN_HELP_ADMISSION_VERSION, LEARN_HELP_LIMITS, LEARN_HELP_OPEN_PHASES, admitHelpSchema, helpReference,
  type LearnHelpAdmission, type LearnHelpRequest, type LearnHelpReference, type ScopedHelpAdmission } from './learnV2HelpContract'
import { observedLearnHelpDenialSchema, type DeniedHelpAdmission, type ObservedLearnHelpDenial } from './learnV2TeachingMutationContract'
import { getLiveFolder } from './folderAncestry'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import { extractTeachingRef, pinTeachingTxGuard, resolveTeachingGuardDecision, type AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

function resolveRowTeachingRef(guard: AnyTeachingTxGuard, row: Doc<'learnAssessmentOpportunities'>): StoredLearnTeachingExecutionRef | null {
  if (row.teachingExecutionRef === undefined) return null
  const surface = row.contextPins.kind === 'session' && row.contextPins.canvas ? 'canvas' as const : 'other' as const
  const input = { rawRefs: [row.teachingExecutionRef], pilotAllows: !hasStoredPilotScope(row), surface }
  const decision = 'resolveContinue' in guard ? guard.resolveContinue(input) : guard.resolveInternal(input)
  return decision.allowed ? decision.patch.teachingExecutionRef : null
}

type DirectTeachingScopeResult =
  | { readonly allowed: false }
  | { readonly allowed: true, readonly expectedRef: StoredLearnTeachingExecutionRef | null }

function shouldRecordDenialForRow(
  row: Doc<'learnAssessmentOpportunities'>,
  teachingGuard?: AnyTeachingTxGuard,
): boolean {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return true
  if (!row.submissionId && row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose)) return true
  if (!teachingGuard) return isLegacyTeachingAllowed([row.teachingExecutionRef])
  return Boolean(resolveRowTeachingRef(teachingGuard, row))
}

async function directTeachingScopeAllowed(
  ctx: ReadCtx,
  userId: string,
  references: readonly LearnHelpReference[],
  teachingGuard?: AnyTeachingTxGuard,
): Promise<DirectTeachingScopeResult> {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return { allowed: true, expectedRef: null }
  let expectedRef: StoredLearnTeachingExecutionRef | null = null
  for (const reference of references) {
    if (reference.kind !== 'learning_void' && reference.kind !== 'thread' && reference.kind !== 'source_snapshot') continue
    if (reference.kind === 'source_snapshot') {
      const snapshot = await ctx.db.get(reference.id)
      if (!snapshot || snapshot.userId !== userId) continue
      const voidRow = await ctx.db.get(snapshot.learningVoidId)
      if (!voidRow || voidRow.userId !== userId) continue
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([voidRow.teachingExecutionRef], { surface: 'other' })) return { allowed: false }
      } else {
        const folder = await getLiveFolder(ctx, userId, voidRow.folderId)
        if (!folder) return { allowed: false }
        const ref = extractTeachingRef(resolveTeachingGuardDecision(teachingGuard, {
          rawRefs: [voidRow.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
          surface: 'other',
        }))
        if (!ref || (expectedRef && !sameStoredTeachingRef(expectedRef, ref))) return { allowed: false }
        expectedRef = ref
      }
    } else if (reference.kind === 'learning_void') {
      const voidRow = await ctx.db.get(reference.id)
      if (!voidRow || voidRow.userId !== userId) continue
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([voidRow.teachingExecutionRef], { surface: 'other' })) return { allowed: false }
      } else {
        const folder = await getLiveFolder(ctx, userId, voidRow.folderId)
        if (!folder) return { allowed: false }
        const ref = extractTeachingRef(resolveTeachingGuardDecision(teachingGuard, {
          rawRefs: [voidRow.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
          surface: 'other',
        }))
        if (!ref || (expectedRef && !sameStoredTeachingRef(expectedRef, ref))) return { allowed: false }
        expectedRef = ref
      }
    } else {
      const thread = await ctx.db.get(reference.id)
      if (!thread || thread.userId !== userId) continue
      if (!teachingGuard) {
        const parentVoid = (thread.authorityKind === 'v2_mission' || thread.learningVoidId !== undefined) && thread.learningVoidId
          ? await ctx.db.get(thread.learningVoidId)
          : null
        const rawRefs = parentVoid && parentVoid.userId === userId
          ? [thread.teachingExecutionRef, parentVoid.teachingExecutionRef]
          : [thread.teachingExecutionRef]
        if (!isLegacyTeachingAllowed(rawRefs, { surface: 'canvas' })) return { allowed: false }
      } else if (thread.authorityKind === 'v2_mission' || thread.learningVoidId !== undefined) {
        const parentVoid = thread.learningVoidId ? await ctx.db.get(thread.learningVoidId) : null
        if (!parentVoid || parentVoid.userId !== userId) return { allowed: false }
        const folder = await getLiveFolder(ctx, userId, parentVoid.folderId)
        if (!folder) return { allowed: false }
        const ref = extractTeachingRef(resolveTeachingGuardDecision(teachingGuard, {
          rawRefs: [thread.teachingExecutionRef, parentVoid.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(thread) && !hasStoredPilotScope(parentVoid) && !hasStoredPilotScope(folder),
          surface: 'canvas',
        }))
        if (!ref || (expectedRef && !sameStoredTeachingRef(expectedRef, ref))) return { allowed: false }
        expectedRef = ref
      } else {
        const ref = extractTeachingRef(resolveTeachingGuardDecision(teachingGuard, {
          rawRefs: [thread.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(thread),
          surface: 'canvas',
        }))
        if (!ref || (expectedRef && !sameStoredTeachingRef(expectedRef, ref))) return { allowed: false }
        expectedRef = ref
      }
    }
  }
  return { allowed: true, expectedRef }
}

type Scope = { voids: Set<string>, threads: Set<string>, folders: Set<string>, ancestors: Set<string>, sources: Set<string> }
type ReadCtx = MutationCtx | QueryCtx
function isMutationContext(ctx: ReadCtx): ctx is MutationCtx { return 'insert' in ctx.db }
class ScopeUnavailable extends Error {}
class ScopeUnknown extends Error {}
class PilotHelpScope extends Error {}
const emptyScope = (): Scope => ({ voids: new Set(), threads: new Set(), folders: new Set(), ancestors: new Set(), sources: new Set() })
const overlap = (left: Set<string>, right: Set<string>) => [...left].some(id => right.has(id))
function relevant(left: Scope, right: Scope) {
  return overlap(left.voids, right.voids) || overlap(left.threads, right.threads) || overlap(left.sources, right.sources)
    || overlap(left.folders, right.ancestors) || overlap(right.folders, left.ancestors)
}

// Only owned metadata is used here. No source body, prompt or answer is hashed,
// returned, logged, or used as an authority supplied by a client.
function scopeResolver(ctx: ReadCtx, userId: string, options: {
  pilot?: Doc<'learnPilotFolderTombstones'> | null
  enforceOrdinary?: boolean
  documents?: ReadonlyMap<Id<'documents'>, Doc<'documents'>>
  bounded?: boolean
} = {}) {
  ctx = learnReadContext(ctx)
  const { pilot, enforceOrdinary = false, documents, bounded = false } = options
  const voidSources = new Map<string, Promise<Doc<'learnSourceSnapshots'>[]>>()
  const assertOrdinaryRow = <T extends TableNames>(row: Doc<T> | null) => {
    if (!row || !('userId' in row) || row.userId !== userId) return
    if (enforceOrdinary && hasStoredPilotScope(row)) throw new PilotHelpScope()
    if (pilot && (hasStoredPilotScope(row)
      || row._id === pilot.folderId || row._id === pilot.learningVoidId
      || 'folderId' in row && row.folderId === pilot.folderId
      || pilot.learningVoidId && 'learningVoidId' in row && row.learningVoidId === pilot.learningVoidId)) throw new PilotHelpScope()
  }
  async function get<T extends TableNames>(id: Id<T>) {
    const row = await ctx.db.get(id)
    assertOrdinaryRow(row)
    return row
  }
  async function folder(scope: Scope, id: Id<'folders'>) {
    scope.folders.add(id)
    let current: Id<'folders'> | undefined = id
    const seen = new Set<string>()
    while (current) {
      if (seen.has(current)) throw new ScopeUnknown()
      if (seen.size >= LEARN_HELP_LIMITS.folderDepth) throwLearnReadBudgetExceeded()
      seen.add(current)
      if (bounded && !await hasTodayReadRoom(ctx, 1)) throwLearnReadBudgetExceeded()
      const row: Doc<'folders'> | null = await get(current)
      if (!row || row.userId !== userId) throw new ScopeUnavailable()
      scope.ancestors.add(current)
      current = row.parentId
    }
  }
  async function document(scope: Scope, id: Id<'documents'>) {
    const row = documents?.get(id) ?? await get(id)
    if (documents?.has(id)) assertOrdinaryRow(row)
    if (!row || row.userId !== userId) throw new ScopeUnavailable()
    scope.sources.add(`document:${id}`)
    await folder(scope, row.folderId)
  }
  async function source(scope: Scope, row: Doc<'learnSourceSnapshots'>) {
    if (row.userId !== userId) throw new ScopeUnavailable()
    if (bounded && !await hasTodayReadRoom(ctx, 2)) throwLearnReadBudgetExceeded()
    scope.sources.add(`snapshot:${row._id}`)
    const identity = await get(row.sourceIdentityId)
    if (!identity || identity.userId !== userId || identity.learningVoidId !== row.learningVoidId || identity.tombstonedAt !== undefined) throw new ScopeUnavailable()
    scope.sources.add(`identity:${identity._id}`)
    if (identity.origin !== 'folder_document') scope.sources.add(`external:${identity.origin}:${identity.externalKey}`)
    if (identity.canonicalUrl) scope.sources.add(`url:${identity.canonicalUrl}`)
    if (identity.folderDocumentId) await document(scope, identity.folderDocumentId)
    else if (identity.origin === 'folder_document') throw new ScopeUnknown()
    if (row.folderId) await folder(scope, row.folderId)
  }
  async function learningVoid(scope: Scope, id: Id<'learningVoids'>) {
    if (scope.voids.has(id)) return
    const row = await get(id)
    if (!row || row.userId !== userId || row.status === 'archived') throw new ScopeUnavailable()
    scope.voids.add(id)
    await folder(scope, row.folderId)
    let pending = voidSources.get(id)
    if (!pending) {
      const query = ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_learningVoidId_and_status', q => q.eq('userId', userId).eq('learningVoidId', id))
      pending = bounded ? readTodayPreparationRows(ctx, query, LEARN_HELP_LIMITS.sources + 1).then(rows => {
        if (!rows) throwLearnReadBudgetExceeded()
        return rows
      }) : query.take(LEARN_HELP_LIMITS.sources + 1)
      voidSources.set(id, pending)
    }
    const sources = await pending
    if (sources.length > LEARN_HELP_LIMITS.sources) throwLearnReadBudgetExceeded()
    for (const row of sources) await source(scope, row)
  }
  async function thread(scope: Scope, id: Id<'learningThreads'>) {
    const row = await get(id)
    if (!row || row.userId !== userId || row.deletionStartedAt !== undefined) throw new ScopeUnavailable()
    scope.threads.add(id)
    if (row.learningVoidId) await learningVoid(scope, row.learningVoidId)
    if (row.sourceScope.kind === 'folder') {
      const id = ctx.db.normalizeId('folders', row.sourceScope.sourceId)
      if (!id) throw new ScopeUnknown()
      await folder(scope, id)
    } else if (row.sourceScope.kind === 'document') {
      const id = ctx.db.normalizeId('documents', row.sourceScope.sourceId)
      if (!id) throw new ScopeUnknown()
      await document(scope, id)
    } else if (row.sourceScope.kind !== 'none') throw new ScopeUnknown()
  }
  async function audioJob(scope: Scope, id: Id<'audioOverviewJobs'>) {
    const row = await get(id)
    if (!row || row.userId !== userId || ['failed', 'cancelled'].includes(row.status)) throw new ScopeUnavailable()
    await folder(scope, row.folderId)
    const entries = await ctx.db.query('audioOverviewSourceManifestEntries').withIndex('by_jobId', q => q.eq('jobId', id)).take(LEARN_HELP_LIMITS.sources + 1)
    if (entries.length > LEARN_HELP_LIMITS.sources) throwLearnReadBudgetExceeded()
    const task = await get(row.taskId)
    if (!task || task.userId !== userId) throw new ScopeUnavailable()
    const ids = new Set([...(row.sourceDocumentIds ?? []), ...(task.audioOverviewRequest?.documents.map(document => document.documentId) ?? []), ...entries.map(entry => {
      if (entry.userId !== userId) throw new ScopeUnavailable()
      return entry.documentId
    })])
    if (ids.size > LEARN_HELP_LIMITS.sources) throwLearnReadBudgetExceeded()
    for (const id of ids) await document(scope, id)
  }
  async function resolveReference(scope: Scope, reference: LearnHelpReference) {
    switch (reference.kind) {
      case 'folder': return await folder(scope, reference.id)
      case 'document': return await document(scope, reference.id)
      case 'learning_void': return await learningVoid(scope, reference.id)
      case 'thread': return await thread(scope, reference.id)
      case 'source_snapshot': {
        const row = await get(reference.id)
        if (!row || row.userId !== userId) throw new ScopeUnavailable()
        await learningVoid(scope, row.learningVoidId)
        return await source(scope, row)
      }
      case 'conversation': {
        const row = await get(reference.id)
        if (!row || row.userId !== userId) throw new ScopeUnavailable()
        const messages = ctx.db.query('messages').withIndex('by_conversationId', q => q.eq('conversationId', row._id))
        const references = new Map<string, LearnHelpReference>()
        let count = 0
        for await (const message of messages) {
          if (++count > 500) throwLearnReadBudgetExceeded()
          const proof = await inspectStoredMessageProof(userId, message)
          if (proof.state === 'invalid') throw new ScopeUnknown()
          if (message.role === 'user' && !message.sources?.length && !message.interjectionContext && message.model === undefined) continue
          if (proof.state !== 'known') throw new ScopeUnknown()
          for (const item of proof.references) references.set(`${item.kind}:${item.id}`, item)
          if (references.size > LEARN_HELP_LIMITS.references) throwLearnReadBudgetExceeded()
        }
        if (!references.size) throw new ScopeUnknown()
        for (const item of references.values()) await resolveReference(scope, item)
        return
      }
      case 'course': {
        const row = await get(reference.id)
        if (!row || row.userId !== userId) throw new ScopeUnavailable()
        if (row.folderId) await folder(scope, row.folderId)
        const links = await ctx.db.query('courseSourceDocs').withIndex('by_courseId', q => q.eq('courseId', row._id)).take(LEARN_HELP_LIMITS.sources + 1)
        if (links.length > LEARN_HELP_LIMITS.sources) throwLearnReadBudgetExceeded()
        if (!links.length) throw new ScopeUnknown()
        for (const link of links) {
          if (link.userId !== userId) throw new ScopeUnavailable()
          if (link.documentId) await document(scope, link.documentId)
          else if (link.folderId) await folder(scope, link.folderId)
          else throw new ScopeUnknown()
        }
        return
      }
      case 'audio_job': return await audioJob(scope, reference.id)
      case 'audio_overview': {
        const row = await get(reference.id)
        if (!row || row.userId !== userId || row.status !== 'ready') throw new ScopeUnavailable()
        await folder(scope, row.folderId)
        const ids = new Set([...(row.sourceDocumentIds ?? []), ...(row.scopeDocIds ?? [])])
        if (ids.size > LEARN_HELP_LIMITS.sources) throwLearnReadBudgetExceeded()
        if (!ids.size && !row.episodeId) throw new ScopeUnknown()
        for (const id of ids) await document(scope, id)
        if (row.episodeId) {
          const episode = await get(row.episodeId)
          if (!episode || episode.userId !== userId || episode.folderId !== row.folderId) throw new ScopeUnavailable()
          await audioJob(scope, episode.jobId)
        }
      }
    }
  }
  return { reference: resolveReference, learningVoid, thread }
}

export async function captureTodayTeachingScope(ctx: MutationCtx, userId: string, id: Id<'learningVoids'>) {
  const scope = emptyScope()
  try {
    await scopeResolver(ctx, userId, { bounded: true }).learningVoid(scope, id)
  } catch (error) {
    if (!(error instanceof ScopeUnavailable || error instanceof ScopeUnknown)) throw error
    return null
  }
  return { folders: [...scope.folders], ancestors: [...scope.ancestors], sourceDigests: await todayScopeDigests(scope) }
}

async function todayScopeDigests(scope: Scope) {
  return await Promise.all([...scope.sources].map(value => privacyDigest(['today-teaching-source.v1', value])))
}

async function denialReceiptHash(request: Pick<LearnHelpRequest, 'idempotencyKey' | 'kind'>, scopeDigest: string,
  opportunityId: Id<'learnAssessmentOpportunities'>, opportunityRevision: number, reason: string) {
  return await privacyDigest(['help-denied', request.idempotencyKey, request.kind, scopeDigest, opportunityId, opportunityRevision, reason])
}

async function insertDenialExposure(ctx: MutationCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  scopeDigest: string, receiptHash: string, observedAt: number) {
  const existing = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', receiptHash)).unique()
  if (existing) return
  ctx = await withStoredPilotMembership(ctx, row)
  await ctx.db.insert('learnAssessmentExposures', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: observedAt,
    learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId, assessmentOpportunityId: row._id,
    ...(row.contextPins.kind === 'session' ? { studySessionId: row.contextPins.studySessionId,
      ...(row.contextPins.canvas ? { threadId: row.contextPins.canvas.threadId, activityId: row.contextPins.canvas.activityId } : {}) } : {}),
    purpose: 'assistance_requested_denied', status: 'requested_denied', projectionDigest: scopeDigest,
    deliveryReceiptHash: receiptHash, serverTime: observedAt, policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION,
    provenanceVersion: LEARN_HELP_ADMISSION_VERSION,
    ...(row.teachingExecutionRef ? { teachingExecutionRef: row.teachingExecutionRef } : {}) })
}

async function recordDenial(ctx: MutationCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>,
  request: LearnHelpRequest, reason: string, scopeDigest: string, observedDenials?: ObservedLearnHelpDenial[]) {
  const receiptHash = await denialReceiptHash(request, scopeDigest, row._id, row.revision, reason)
  const now = Date.now()
  if (observedDenials && observedDenials.length < LEARN_HELP_LIMITS.openOpportunities
    && !observedDenials.some(item => item.assessmentOpportunityId === row._id)) {
    observedDenials.push({
      assessmentOpportunityId: row._id,
      opportunityRevision: row.revision,
      scopeDigest,
      deliveryReceiptHash: receiptHash,
      observedAt: now,
    })
  }
  await insertDenialExposure(ctx, userId, row, scopeDigest, receiptHash, now)
}

const FUTURE_OPPORTUNITY_LIMIT = 64

function futureUnopened(row: Doc<'learnAssessmentOpportunities'>, now: number) {
  return row.phase !== 'test_open' && row.openAt > now
}

async function recordInterveningLearning(ctx: MutationCtx, userId: string, rows: Doc<'learnAssessmentOpportunities'>[], scopeDigest: string, now: number,
  teachingGuard?: AnyTeachingTxGuard) {
  for (const row of rows) {
    let teachingRef: StoredLearnTeachingExecutionRef | undefined
    if (teachingGuard) {
      const resolved = resolveRowTeachingRef(teachingGuard, row)
      if (!resolved) continue
      teachingRef = resolved
    } else if (!isLegacyTeachingAllowed([row.teachingExecutionRef])) {
      continue
    }
    const hash = await privacyDigest([row.todayAdmission !== undefined && now >= row.openAt
      ? 'learn-v2.intervening-learning.window.v1' : 'learn-v2.intervening-learning.v1', row._id])
    const prior = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_deliveryReceiptHash', q => q.eq('userId', userId).eq('deliveryReceiptHash', hash)).unique()
    if (prior) continue
    // Help before a check opens is prior learning for its assignment, never assistance on that opportunity.
    const writer = await withStoredPilotMembership(ctx, row)
    await writer.db.insert('learnAssessmentExposures', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
      learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId,
      ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}), purpose: 'practice', status: 'known',
      projectionDigest: scopeDigest, deliveryReceiptHash: hash, serverTime: now, policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION,
      provenanceVersion: 'learn-v2.intervening-learning.v1',
      ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) })
  }
}

export async function admitLearnHelpForOwner(ctx: MutationCtx, userId: string, input: LearnHelpRequest, delivery = false, baselineSessionContent: Id<'sessionContent'> | null = null,
  teachingGuard?: AnyTeachingTxGuard): Promise<LearnHelpAdmission> {
  if (await requireAuth(ctx) !== userId) throw new Error('Learn access denied')
  return admitOwnedLearnHelp(ctx, userId, input, delivery, baselineSessionContent, undefined, undefined, undefined, teachingGuard)
}

export async function admitLearnHelpWithObservedDenialsForOwner(ctx: MutationCtx, userId: string, input: LearnHelpRequest, delivery = false,
  baselineSessionContent: Id<'sessionContent'> | null = null, teachingGuard?: AnyTeachingTxGuard): Promise<{ admission: LearnHelpAdmission, denials: ObservedLearnHelpDenial[] }> {
  if (await requireAuth(ctx) !== userId) throw new Error('Learn access denied')
  const denials: ObservedLearnHelpDenial[] = []
  const admission = await admitOwnedLearnHelp(ctx, userId, input, delivery, baselineSessionContent, undefined, undefined, denials, teachingGuard)
  return { admission, denials: admission.status === 'denied' ? denials : [] }
}

export async function recordObservedLearnHelpDenialsForOwner(
  ctx: MutationCtx,
  userId: string,
  input: {
    idempotencyKey: string
    kind: LearnHelpRequest['kind']
    reasonCode: DeniedHelpAdmission['reasonCode']
    denials: readonly ObservedLearnHelpDenial[]
  },
): Promise<void> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return
  if (await requireAuth(ctx) !== userId) throw new Error('Learn access denied')
  const idempotencyKey = parsePublicLearnRequest(learnResponseIdempotencyKeySchema, input.idempotencyKey)
  if (!['chat', 'search', 'source', 'audio', 'replay'].includes(input.kind)
    || !['test_open', 'disclosure_unknown', 'unavailable'].includes(input.reasonCode)
    || !Array.isArray(input.denials)
    || input.denials.length > LEARN_HELP_LIMITS.openOpportunities) {
    throw new Error('Help denial proof is invalid')
  }
  const seen = new Set<string>()
  const validated: Array<{ row: Doc<'learnAssessmentOpportunities'>, denial: ObservedLearnHelpDenial }> = []
  for (const raw of input.denials) {
    const parsed = observedLearnHelpDenialSchema.safeParse(raw)
    if (!parsed.success) throw new Error('Help denial proof is invalid')
    const denial = parsed.data
    const opportunityId = ctx.db.normalizeId('learnAssessmentOpportunities', denial.assessmentOpportunityId)
    if (!opportunityId || seen.has(opportunityId)) throw new Error('Help denial proof is invalid')
    seen.add(opportunityId)
    const expectedReceiptHash = await denialReceiptHash(
      { idempotencyKey, kind: input.kind },
      denial.scopeDigest,
      opportunityId,
      denial.opportunityRevision,
      input.reasonCode,
    )
    if (denial.deliveryReceiptHash !== expectedReceiptHash) throw new Error('Help denial proof is invalid')
    const row = await ctx.db.get(opportunityId)
    if (!row || row.userId !== userId || row.submissionId !== undefined || row.pilotLearnerCancelledAt !== undefined
      || !(LEARN_HELP_OPEN_PHASES as readonly string[]).includes(row.phase)
      || denial.opportunityRevision < row.revision) {
      throw new Error('Help denial proof is invalid')
    }
    validated.push({ row, denial })
  }
  const now = Date.now()
  for (const { row, denial } of validated) {
    await insertDenialExposure(ctx, userId, row, denial.scopeDigest, denial.deliveryReceiptHash, Math.min(denial.observedAt, now))
  }
}

export async function admitLearnHelpForCurrentUser(ctx: MutationCtx, input: LearnHelpRequest, delivery = false): Promise<LearnHelpAdmission> {
  const userId = await requireAuth(ctx)
  // The scoped rollback marker check uses the redundant authentication range.
  return !LEARN_MEASUREMENT_CAPABILITIES.responses && input.scope
    ? admitOwnedLearnHelp(ctx, userId, input, delivery, null) : admitLearnHelpForOwner(ctx, userId, input, delivery)
}

async function admitOwnedLearnHelp(ctx: MutationCtx, userId: string, input: LearnHelpRequest, delivery: boolean,
  baselineSessionContent: Id<'sessionContent'> | null, ordinarySecondary?: LearnHelpReference[],
  documents?: ReadonlyMap<Id<'documents'>, Doc<'documents'>>, observedDenials?: ObservedLearnHelpDenial[],
  teachingGuard?: AnyTeachingTxGuard): Promise<LearnHelpAdmission> {
  if (input.scope) {
    try {
      const hasTodayAdmissions = LEARN_MEASUREMENT_CAPABILITIES.responses || await learnReadContext(ctx).db.query('users')
        .withIndex('by_tokenIdentifier_and_hasTodayAdmissions', q =>
          q.eq('tokenIdentifier', userId).eq('hasTodayAdmissions', true)).first() !== null
      const candidates = hasTodayAdmissions ? await readTodayGateInterruptions(ctx, userId) : []
      if (candidates.length) {
        const request = parsePublicLearnRequest(admitHelpSchema, input)
        let pilot: Doc<'learnPilotFolderTombstones'> | null | undefined
        if (ordinarySecondary !== undefined) {
          const verified = documents ? new Set<string>([...documents.values()].flatMap(row => [row._id, row.folderId])) : null
          const targets = (references: LearnHelpReference[]) => references.flatMap(reference =>
            verified?.has(reference.id) ? [] : [...pilotTargets(helpReference, reference)])
          const allTargets = [...targets(request.scope?.references ?? []), ...targets(ordinarySecondary)]
          pilot = await pilotMarkerForTargets(ctx, userId, allTargets)
          if (pilot && allTargets.length && await matchesPilotTargets(ctx, pilot, allTargets)) throw new PilotHelpScope()
          if (!pilot && allTargets.length > 1) {
            const roots = [...new Map(allTargets
              .filter(target => target.table === 'folders' || target.table === 'learningVoids')
              .map(target => [target.id, target])).values()]
            if (roots.length) {
              pilot = await pilotMarkerForTargets(ctx, userId, roots, { routeScope: true })
              if (pilot && await matchesPilotTargets(ctx, pilot, roots)) throw new PilotHelpScope()
            }
          }
        }
        const directReferences = [...(request.scope?.references ?? []), ...(ordinarySecondary ?? [])]
        if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) {
          return { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }
        }
        const resolver = scopeResolver(ctx, userId, { pilot, enforceOrdinary: ordinarySecondary !== undefined, bounded: true, documents })
        const scope = emptyScope()
        for (const reference of request.scope!.references) await resolver.reference(scope, reference)
        const matches = []
        for (const candidate of candidates) {
          const { row } = candidate
          if (directlyMatchesTodayCheck(scope, row) || await matchesTodayTeachingScope(scope, await readInterruptedTodayTeachingScope(ctx, candidate)))
            matches.push(candidate)
        }
        if (matches.length) {
          if (!teachingGuard) await recordTodayGateInterruptions(ctx, matches)
          return { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }
        }
      }
    } catch (error) {
      if (isLearnReadIncomplete(error)) return { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'disclosure_unknown' }
      if (!(error instanceof ScopeUnknown || error instanceof ScopeUnavailable)) throw error
    }
  }
  return await admitLearnHelp(ctx, userId, input, delivery, false, baselineSessionContent, ordinarySecondary, documents, observedDenials, teachingGuard)
}

export async function admitScopedLearnHelpForOwner(ctx: MutationCtx, userId: string, args: LearnHelpRequest & { pilotTarget?: LearnHelpReference, pilotReferences?: LearnHelpReference[] },
  delivery = false, documents?: ReadonlyMap<Id<'documents'>, Doc<'documents'>>): Promise<ScopedHelpAdmission> {
  const { pilotTarget, pilotReferences, ...request } = args
  const secondary = [...pilotReferences ?? [], ...(pilotTarget ? [pilotTarget] : [])].filter(reference =>
    !request.scope?.references.some(input => input.kind === reference.kind && input.id === reference.id))
  try { return await admitOwnedLearnHelp(ctx, userId, request, delivery, null, secondary, documents) }
  catch (error) {
    if (!(error instanceof PilotHelpScope)) throw error
    return { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF }
  }
}

export async function admitScopedLearnHelp(ctx: MutationCtx, args: LearnHelpRequest & { pilotTarget?: LearnHelpReference, pilotReferences?: LearnHelpReference[] },
  delivery = false, documents?: ReadonlyMap<Id<'documents'>, Doc<'documents'>>): Promise<ScopedHelpAdmission> {
  const userId = await requireAuth(ctx)
  return await admitScopedLearnHelpForOwner(ctx, userId, args, delivery, documents)
}

export function uncancelledLearnCheckPhase(ctx: ReadCtx, userId: string, phase: typeof LEARN_HELP_OPEN_PHASES[number],
  scope: 'all' | true | undefined, closeAfter?: number) {
  const checks = ctx.db.query('learnAssessmentOpportunities')
  if (scope === 'all') return checks.withIndex('by_userId_phase_pilotLearnerCancelledAt_closeAt', q => {
    const range = q.eq('userId', userId).eq('phase', phase).eq('pilotLearnerCancelledAt', undefined)
    return closeAfter === undefined ? range : range.gt('closeAt', closeAfter)
  })
  return checks.withIndex('by_userId_pilotScoped_phase_pilotLearnerCancelledAt_closeAt', q => {
    const range = q.eq('userId', userId).eq('pilotScoped', scope).eq('phase', phase).eq('pilotLearnerCancelledAt', undefined)
    return closeAfter === undefined ? range : range.gt('closeAt', closeAfter)
  })
}

export async function hasOpenLearnHelp(ctx: ReadCtx, userId: string, pilotScoped?: true) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return false
  if (pilotScoped) {
    const now = Date.now()
    for (const phase of LEARN_HELP_OPEN_PHASES) {
      const limit = LEARN_HELP_LIMITS.openOpportunities + FUTURE_OPPORTUNITY_LIMIT + 1
      const rows = await uncancelledLearnCheckPhase(ctx, userId, phase, true, now).take(limit)
      if (rows.length === limit) return true
      for (const row of rows) {
        if (futureUnopened(row, now) || (await readLearnCheckActionability(ctx, row, now)) !== 'inactive') return true
      }
    }
    return false
  }
  const checks = await collectOpenChecks(ctx, userId, Date.now(), null, 'ordinary')
  return checks.kind !== 'rows' || checks.open.length > 0 || checks.future.length > 0
}

export async function relevantOpenLearnCheck(ctx: ReadCtx, userId: string, opportunity: Doc<'learnAssessmentOpportunities'>,
  ignoreOpportunityId?: Id<'learnAssessmentOpportunities'>, excludeIndependentApplications = false): Promise<'yes' | 'no' | 'unknown'> {
  const resolver = scopeResolver(ctx, userId)
  const scope = emptyScope()
  const collected = await collectOpenChecks(ctx, userId, Date.now(), null, hasStoredPilotScope(opportunity) ? 'all' : 'ordinary', undefined, false, ignoreOpportunityId, excludeIndependentApplications)
  if (collected.kind !== 'rows') return 'unknown'
  const candidates = collected.open.filter(row => row._id !== opportunity._id && row._id !== ignoreOpportunityId
    && !(excludeIndependentApplications && row.purpose.kind === 'independent_application'))
  if (excludeIndependentApplications && !candidates.length) return 'no'
  try {
    await resolver.learningVoid(scope, opportunity.learningVoidId)
    if (opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas) await resolver.thread(scope, opportunity.contextPins.canvas.threadId)
    for (const row of candidates) {
      if (await matchesOpenCheck(ctx, userId, resolver, scope, row, opportunity.assignmentId)) return 'yes'
    }
    return 'no'
  } catch (error) {
    if (!(error instanceof ScopeUnknown || error instanceof ScopeUnavailable) && !isLearnReadIncomplete(error)) throw error
    return 'unknown'
  }
}

export async function inspectLearnHelpForOwner(
  ctx: ReadCtx,
  userId: string,
  input: LearnHelpRequest,
  baselineSessionContent: Id<'sessionContent'> | null = null,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnHelpAdmission> {
  if (await requireAuth(ctx) !== userId) throw new Error('Learn access denied')
  return await admitLearnHelp(ctx, userId, input, false, true, baselineSessionContent, undefined, undefined, undefined, teachingGuard)
}

export async function admitLearnHelpForAudioJob(ctx: MutationCtx, job: Doc<'audioOverviewJobs'>): Promise<LearnHelpAdmission> {
  return await admitLearnHelp(ctx, job.userId, { version: LEARN_HELP_ADMISSION_VERSION, kind: 'audio',
    idempotencyKey: `audio_help_${job._id}`, scope: { references: [{ kind: 'audio_job', id: job._id }] }, ordinaryOnly: true })
}

export async function inspectLearnHelpForAudioJob(ctx: ReadCtx, job: Doc<'audioOverviewJobs'>): Promise<LearnHelpAdmission> {
  return await admitLearnHelp(ctx, job.userId, { version: LEARN_HELP_ADMISSION_VERSION, kind: 'audio',
    idempotencyKey: `audio_read_${job._id}`, scope: { references: [{ kind: 'audio_job', id: job._id }] }, ordinaryOnly: true }, false, true)
}

type OpenChecks = { kind: 'incomplete' | 'capacity' | 'rows', open: Doc<'learnAssessmentOpportunities'>[], future: Doc<'learnAssessmentOpportunities'>[] }

export async function collectNonLedgerOpenChecks(ctx: ReadCtx, userId: string, now: number,
  baselineSessionContent: Id<'sessionContent'> | null, scope: 'all' | 'ordinary' = 'ordinary',
  legacyPilotVoid?: Id<'learningVoids'>, ignoreOpportunityId?: Id<'learnAssessmentOpportunities'>,
  excludeIndependentApplications = false): Promise<OpenChecks> {
  ctx = learnReadContext(ctx)
  const open: Doc<'learnAssessmentOpportunities'>[] = []
  const future: Doc<'learnAssessmentOpportunities'>[] = []
  try {
    const admitted = todayAdmissionEnabled()
    const nativeCanvas = admitted && await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_flow_and_entryPoint_and_status', q =>
      q.eq('userId', userId).eq('flow', 'v2_canvas').eq('entryPoint', 'canvas').eq('status', 'admitted')).first()
    for (const phase of LEARN_HELP_OPEN_PHASES) {
      const limit = LEARN_HELP_LIMITS.openOpportunities + FUTURE_OPPORTUNITY_LIMIT + 1 - open.length - future.length
        + Number(baselineSessionContent !== null) + Number(ignoreOpportunityId !== undefined)
      let rows: Doc<'learnAssessmentOpportunities'>[]
      let complete = true
      if (!admitted) {
        const checks = uncancelledLearnCheckPhase(ctx, userId, phase, scope === 'all' ? 'all' : undefined, now)
        const result = legacyPilotVoid ? await readWithoutLegacyPilotRows(checks, limit, row => row.learningVoidId === legacyPilotVoid)
          : { rows: await checks.take(limit), complete: true }
        rows = result.rows
        complete = result.complete
      } else {
        rows = []
        const purposes = ['calibration', ...(excludeIndependentApplications ? [] : ['independent_application' as const]),
          'measurement_cold', 'retained_transfer', ...(nativeCanvas ? ['measurement_delayed' as const] : [])] as const
        for (const purpose of purposes) {
          const range = ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_todayAdmission_phase_purpose_kind_closeAt', q =>
            q.eq('userId', userId).eq('todayAdmission', undefined).eq('phase', phase).eq('purpose.kind', purpose).gt('closeAt', now))
          const batch = await readTodayPreparationRows(ctx, range, limit - rows.length)
          if (!batch) return { kind: 'incomplete', open, future }
          for (const row of batch) {
            if (hasStoredPilotScope(row) || row.pilotLearnerCancelledAt !== undefined || legacyPilotVoid && row.learningVoidId === legacyPilotVoid) continue
            rows.push(row)
          }
          if (rows.length === limit) break
        }
        if (scope === 'all' && rows.length < limit) {
          const pilotBatch = await readTodayPreparationRows(ctx, uncancelledLearnCheckPhase(ctx, userId, phase, true, now), limit - rows.length)
          if (!pilotBatch) return { kind: 'incomplete', open, future }
          rows.push(...pilotBatch)
        }
      }
      const limited = !complete || rows.length === limit
      for (const row of rows) {
        if (ignoreOpportunityId && row._id === ignoreOpportunityId
          || excludeIndependentApplications && row.purpose.kind === 'independent_application') continue
        if (baselineSessionContent && row.purpose.kind === 'independent_application' && row.contextPins.kind === 'session'
          && row.contextPins.sessionContentId === baselineSessionContent) continue
        if (!Number.isFinite(row.openAt) || !Number.isFinite(row.closeAt)) return { kind: 'incomplete', open, future }
        if (await usesTodayAdmission(ctx, row)) continue
        if (futureUnopened(row, now)) future.push(row)
        else {
          const actionability = await readLearnCheckActionability(ctx, row, now)
          if (actionability === 'incomplete') return { kind: 'incomplete', open, future }
          if (actionability === 'actionable') open.push(row)
        }
      }
      if (open.length > LEARN_HELP_LIMITS.openOpportunities) return { kind: 'capacity', open, future }
      if (limited || future.length > FUTURE_OPPORTUNITY_LIMIT) return { kind: 'incomplete', open, future }
    }
    return { kind: 'rows', open, future }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    return { kind: 'incomplete', open, future }
  }
}

async function collectOpenChecks(ctx: ReadCtx, userId: string, now: number, baselineSessionContent: Id<'sessionContent'> | null,
  scope: 'all' | 'ordinary' = 'ordinary', legacyPilotVoid?: Id<'learningVoids'>, includeInWindowPending = false,
  ignoreOpportunityId?: Id<'learnAssessmentOpportunities'>, excludeIndependentApplications = false): Promise<OpenChecks> {
  const other = await collectNonLedgerOpenChecks(ctx, userId, now, baselineSessionContent, scope, legacyPilotVoid, ignoreOpportunityId, excludeIndependentApplications)
  const { live, limited } = await readTodayAdmissionInventory(ctx, userId)
  const open = [...live.map(({ row }) => row), ...other.open]
  if (limited || other.kind === 'incomplete') return { ...other, open, kind: 'incomplete' }
  if (other.kind === 'capacity' || open.length > LEARN_HELP_LIMITS.openOpportunities) return { ...other, open, kind: 'capacity' }
  const future = other.future
  if (todayAdmissionEnabled()) {
    const rows = await readTodayPreparationRows(ctx, ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q =>
      q.eq('userId', userId).eq('todayAdmission', 'scheduled').gt('closeAt', now)), FUTURE_OPPORTUNITY_LIMIT - future.length + 1)
    if (!rows || rows.length + future.length > FUTURE_OPPORTUNITY_LIMIT
      || rows.some(row => !Number.isFinite(row.openAt) || !Number.isFinite(row.closeAt))) return { kind: 'incomplete', open, future }
    future.push(...rows.filter(row => includeInWindowPending || row.openAt > now))
  }
  return { kind: 'rows', open, future }
}

function directlyMatchesTodayCheck(scope: Scope, row: Doc<'learnAssessmentOpportunities'>) {
  return scope.voids.has(row.learningVoidId)
    || row.contextPins.kind === 'session' && row.contextPins.canvas && scope.threads.has(row.contextPins.canvas.threadId)
}

async function matchesTodayTeachingScope(scope: Scope, check: Awaited<ReturnType<typeof readTodayTeachingScope>>) {
  return !!check && (check.folders.some(folder => scope.ancestors.has(folder)) || check.ancestors.some(folder => scope.folders.has(folder))
    || (await todayScopeDigests(scope)).some(digest => check.sourceDigests.includes(digest)))
}

async function matchesOpenCheck(ctx: ReadCtx, userId: string, resolver: ReturnType<typeof scopeResolver>, scope: Scope,
  row: Doc<'learnAssessmentOpportunities'>, assignmentId?: Id<'learnMeasurementAssignments'>) {
  if (row.submissionId) throw new ScopeUnavailable()
  if (assignmentId && row.assignmentId === assignmentId) return true
  if (row.todayAdmission === 'open') {
    if (directlyMatchesTodayCheck(scope, row)) return true
    const check = await readTodayTeachingScope(ctx, userId, row)
    if (!check) throw new ScopeUnavailable()
    return await matchesTodayTeachingScope(scope, check)
  }
  const assessment = emptyScope()
  await resolver.learningVoid(assessment, row.learningVoidId)
  if (row.contextPins.kind === 'session' && row.contextPins.canvas) await resolver.thread(assessment, row.contextPins.canvas.threadId)
  return relevant(scope, assessment)
}

export type TeachingDisclosureCheck = { row: Doc<'learnAssessmentOpportunities'>, resolved: boolean }
export type TeachingDisclosureChecks =
  | { status: 'known', checks: TeachingDisclosureCheck[] }
  | { status: 'unknown', reasonCode: 'disclosure_unknown' | 'unavailable', open: Doc<'learnAssessmentOpportunities'>[] }
  | { status: 'unscoped' }

// The open checks this guard considers for a teaching read. `resolved: false` rows fail scope resolution, which denies the read.
// `unknown` denies every read; `unscoped` means the read has no current scope, which the guard denies whatever checks are open.
export async function readTeachingDisclosureChecks(ctx: ReadCtx, userId: string, baselineSessionContent: Id<'sessionContent'> | null,
  readScope: () => Promise<LearnHelpRequest['scope']>, session: Doc<'studySessions'>): Promise<TeachingDisclosureChecks> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { status: 'known', checks: [] }
  const collected = await collectOpenChecks(ctx, userId, Date.now(), baselineSessionContent, hasStoredPilotScope(session) ? 'all' : 'ordinary')
  const incomplete = { status: 'unknown' as const, reasonCode: 'disclosure_unknown' as const, open: collected.open }
  if (collected.kind !== 'rows') return incomplete
  if (!collected.open.length) return { status: 'known', checks: [] }
  const request = await readScope()
  if (!request) return { status: 'unscoped' }
  const resolver = scopeResolver(ctx, userId)
  const scope = emptyScope()
  try {
    for (const reference of request.references) await resolver.reference(scope, reference)
  } catch (error) {
    if (isLearnReadIncomplete(error)) return incomplete
    if (!(error instanceof ScopeUnknown || error instanceof ScopeUnavailable)) throw error
    return { status: 'unknown', reasonCode: error instanceof ScopeUnknown ? 'disclosure_unknown' : 'unavailable', open: collected.open }
  }
  const checks: TeachingDisclosureCheck[] = []
  for (const row of collected.open) {
    try {
      if (await matchesOpenCheck(ctx, userId, resolver, scope, row)) checks.push({ row, resolved: true })
    } catch (error) {
      if (isLearnReadIncomplete(error)) return incomplete
      if (!(error instanceof ScopeUnknown || error instanceof ScopeUnavailable)) throw error
      checks.push({ row, resolved: false })
    }
  }
  return { status: 'known', checks }
}

async function admitLearnHelp(ctx: ReadCtx, userId: string, input: LearnHelpRequest, delivery = false, readOnly = false,
  baselineSessionContent: Id<'sessionContent'> | null = null, ordinarySecondary?: LearnHelpReference[], documents?: ReadonlyMap<Id<'documents'>, Doc<'documents'>>,
  observedDenials?: ObservedLearnHelpDenial[], teachingGuard?: AnyTeachingTxGuard): Promise<LearnHelpAdmission> {
  const ordinary: LearnHelpAdmission = { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !ordinarySecondary) return ordinary
  const verified = documents ? new Set<string>([...documents.values()].flatMap(row => [row._id, row.folderId])) : null
  const targets = (references: LearnHelpReference[]) => references.flatMap(reference =>
    verified?.has(reference.id) ? [] : [...pilotTargets(helpReference, reference)])
  const scopeTargets = targets(input.scope?.references ?? [])
  const secondaryTargets = targets(ordinarySecondary ?? [])
  const pilot = await pilotMarkerForTargets(ctx, userId, [...scopeTargets, ...secondaryTargets], { indexedSingleTarget: ordinarySecondary !== undefined })
  const requireOrdinary = async (inputs: PilotTarget[]) => {
    if (pilot && inputs.length && await matchesPilotTargets(ctx, pilot, inputs)) throw new PilotHelpScope()
  }
  const directReferences = [...(input.scope?.references ?? []), ...(ordinarySecondary ?? [])]
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    await requireOrdinary([...scopeTargets, ...secondaryTargets])
    if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) {
      return { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }
    }
    return ordinary
  }
  await requireOrdinary(secondaryTargets)
  const now = Date.now()
  const request = parsePublicLearnRequest(admitHelpSchema, input)
  const deny = (reasonCode: 'test_open' | 'disclosure_unknown' | 'unavailable'): LearnHelpAdmission => ({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode })
  const record = async (row: Doc<'learnAssessmentOpportunities'>, reason: string, scopeDigest: string) => {
    if (!readOnly && isMutationContext(ctx)) await recordDenial(ctx, userId, row, request, reason, scopeDigest, observedDenials)
  }
  const pilotVoid = pilot?.learningVoidId
  const includePilot = !ordinarySecondary && pilot && pilotVoid && await matchesPilotTargets(ctx, pilot, scopeTargets)
  if (includePilot && pilot?.retirement) return deny('unavailable')
  const collected = await collectOpenChecks(ctx, userId, now, baselineSessionContent, includePilot ? 'all' : 'ordinary', includePilot ? undefined : pilotVoid, delivery)
  if (collected.kind !== 'rows') {
    if (ordinarySecondary) await requireOrdinary(scopeTargets)
    return deny('disclosure_unknown')
  }
  const { open, future } = collected
  if (todayAdmissionEnabled() && delivery) for (const state of ['queued', 'waiting', 'deferred'] as const) {
    const candidates = ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q =>
      q.eq('userId', userId).eq('todayAdmission', state).gt('closeAt', now))
    const rows = await readTodayPreparationRows(ctx, candidates, FUTURE_OPPORTUNITY_LIMIT - future.length + 1)
    if (!rows || future.length + rows.length > FUTURE_OPPORTUNITY_LIMIT
      || rows.some(row => !Number.isFinite(row.openAt) || !Number.isFinite(row.closeAt))) return deny('disclosure_unknown')
    future.push(...rows.filter(row => row.openAt <= now && row.closeAt > now))
  }
  if (!open.length && !future.length) {
    if (ordinarySecondary) await requireOrdinary(scopeTargets)
    if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) return deny('unavailable')
    return ordinary
  }
  if (!request.scope) {
    if (!open.length) {
      if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) return deny('unavailable')
      return ordinary
    }
    const scopeDigest = await privacyDigest({ kind: request.kind, scope: null })
    for (const row of open) await record(row, 'disclosure_unknown', scopeDigest)
    return deny('disclosure_unknown')
  }
  const matches: Doc<'learnAssessmentOpportunities'>[] = []
  const resolver = scopeResolver(ctx, userId, { pilot: ordinarySecondary ? pilot : undefined, enforceOrdinary: ordinarySecondary !== undefined, documents })
  const scope = emptyScope()
  try {
    for (const reference of request.scope.references) await resolver.reference(scope, reference)
    for (const row of open) if (await matchesOpenCheck(ctx, userId, resolver, scope, row)) matches.push(row)
  } catch (error) {
    if (isLearnReadIncomplete(error)) return deny('disclosure_unknown')
    if (!(error instanceof ScopeUnknown || error instanceof ScopeUnavailable)) throw error
    if (ordinarySecondary) await requireOrdinary(scopeTargets)
    if (!open.length) {
      if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) return deny('unavailable')
      return ordinary
    }
    const reason = error instanceof ScopeUnknown ? 'disclosure_unknown' : 'unavailable'
    const scopeDigest = await privacyDigest({ kind: request.kind, scope: request.scope })
    for (const row of open) await record(row, reason, scopeDigest)
    return deny(reason)
  }
  const later: Doc<'learnAssessmentOpportunities'>[] = []
  for (const row of future) {
    const assessment = emptyScope()
    try {
      await resolver.learningVoid(assessment, row.learningVoidId)
      if (row.contextPins.kind === 'session' && row.contextPins.canvas) await resolver.thread(assessment, row.contextPins.canvas.threadId)
    } catch (error) {
      if (isLearnReadIncomplete(error)) return deny('disclosure_unknown')
      if (!(error instanceof ScopeUnknown || error instanceof ScopeUnavailable)) throw error
      continue
    }
    if (relevant(scope, assessment)) later.push(row)
  }
  if (!matches.length && !later.length) {
    if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) return deny('unavailable')
    return ordinary
  }
  const scopeDigest = await privacyDigest({ kind: request.kind, scope: request.scope })
  if (request.ordinaryOnly) {
    if (!matches.length) {
      if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) return deny('unavailable')
      return ordinary
    }
    const reason = matches.some(row => row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose)) ? 'test_open' : 'unavailable'
    for (const row of matches) {
      if (shouldRecordDenialForRow(row, teachingGuard)) await record(row, reason, scopeDigest)
    }
    return deny(reason)
  }
  if (readOnly) {
    if (matches.some(row => row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose))) return deny('test_open')
    if (matches.some(row => row.phase !== 'test_open')) return deny('unavailable')
    if (!(await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)).allowed) return deny('unavailable')
    return { version: LEARN_HELP_ADMISSION_VERSION, status: 'authorized', authorizations: [] }
  }
  if (!isMutationContext(ctx)) throw new Error('Help admission unavailable')
  const directScope = await directTeachingScopeAllowed(ctx, userId, directReferences, teachingGuard)
  if (!directScope.allowed) {
    const testOnly = matches.some(row => !row.submissionId && row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose))
    const reason = testOnly ? 'test_open' : 'unavailable'
    for (const row of matches) {
      if (shouldRecordDenialForRow(row, teachingGuard)) await record(row, reason, scopeDigest)
    }
    return deny(reason)
  }
  const effectiveTeachingGuard = teachingGuard && directScope.expectedRef
    ? pinTeachingTxGuard(teachingGuard, directScope.expectedRef)
    : teachingGuard
  const key = `help_${(await privacyDigest([request.idempotencyKey, request.kind])).slice(7)}`
  const preparations: Array<Awaited<ReturnType<typeof prepareLearnResponseAssistanceForOwner>> | null> = []
  let crossCohortTestOpen = false
  for (const row of matches) {
    const isTestOnlyOpen = !row.submissionId && row.phase === 'test_open' && isLearnAssessmentTestOnly(row.purpose)
    if (!effectiveTeachingGuard && !isLegacyTeachingAllowed([row.teachingExecutionRef])) {
      if (isTestOnlyOpen) crossCohortTestOpen = true
      else preparations.push(null)
      continue
    }
    if (effectiveTeachingGuard && !resolveRowTeachingRef(effectiveTeachingGuard, row)) {
      if (isTestOnlyOpen) crossCohortTestOpen = true
      else preparations.push(null)
      continue
    }
    try {
      preparations.push(await prepareLearnResponseAssistanceForOwner(ctx, userId, { version: LEARN_V2_PUBLIC_API_VERSION,
        kind: request.kind, idempotencyKey: key, assessmentOpportunityId: row._id }, undefined, effectiveTeachingGuard))
    } catch (error) {
      if (isLearnReadIncomplete(error)) return deny('disclosure_unknown')
      if (!(error instanceof LearnAccessError) && !(error instanceof Error && error.name === 'LearnTeachingUnavailableError')) throw error
      preparations.push(null)
    }
  }
  const unavailable = preparations.some(value => !value || 'status' in value)
  const testOnly = crossCohortTestOpen || preparations.some(value => value && !('status' in value) && value.denied)
  if (unavailable || testOnly) {
    const reason = unavailable ? 'unavailable' : 'test_open'
    for (const row of matches) {
      if (shouldRecordDenialForRow(row, effectiveTeachingGuard)) await record(row, reason, scopeDigest)
    }
    return deny(reason)
  }
  if (!delivery) return { version: LEARN_HELP_ADMISSION_VERSION, status: 'authorized', authorizations: [] }
  const authorizations = []
  for (const prepared of preparations) {
    if (!prepared || 'status' in prepared) throw new Error('Help admission unavailable')
    const result = await prepared.commit()
    // A commit failure escapes the mutation, rolling back every exposure.
    if (result.status !== 'authorized') throw new Error('Help admission unavailable')
    authorizations.push({ assessmentOpportunityId: prepared.row._id, authorizationId: result.authorizationId })
  }
  await recordInterveningLearning(ctx, userId, later, scopeDigest, now, effectiveTeachingGuard)
  return { version: LEARN_HELP_ADMISSION_VERSION, status: 'authorized', authorizations }
}
