import { hasObservedPilotAuthority, hasStoredPilotScope, pilotPartitionPage } from './lib/learnV2PilotBoundary'
import { invalidateTodayAuthority } from './lib/learnV2TodayAdmission'
import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { mutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import type { Doc, Id } from './_generated/dataModel'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { requireLearnV2RootAccess, type LearnV2RootAccess } from './lib/learnV2TeachingRootAccess'
import { canAdmitTreatmentOnSurface, isLegacyTeachingAllowed, LEGACY_TEACHING_REGISTRATION, observeRootTeachingAccount, resolveChildRootTeaching, resolveExistingTeaching, resolveRootTeaching, toStoredLearnTeachingExecutionRef, type LearnTeachingRegistrationMode, type StoredLearnTeachingExecutionRef } from './lib/learnV2TeachingExecution'
import { createLiveFolderChecker, getLiveFolder } from './lib/folderAncestry'
import { isLearnV2TransitionAllowed } from '../shared/learn-v2-contract'
import { cloneBlueprintChildren } from './lib/learnV2BlueprintClone'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../shared/learn-phase-e-capabilities'
import { matchesLegacyFingerprint } from './lib/learnV2ResponsePrivacy'
import { blueprintSummary, pageFields, projectFields, voidSummary } from './lib/learnV2AssessmentDisclosure'
import { rejectStaleMapEdit } from './lib/learnV2MapEdit'
import {
  assertRevisionReplacementQuiescent,
  evaluateRevisionReplacementGuard,
  isRevisionReplacementGuardActive,
  throwDirectSupersessionBlocked,
} from './lib/learnV2RevisionReplacement'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { assertSubjectEnrollmentQuotaInTx } from './learnM3Billing'

const voidStatus = v.union(v.literal('draft'), v.literal('sourcing'), v.literal('source_review'), v.literal('map_review'), v.literal('calibration'), v.literal('plan_review'), v.literal('scheduled'), v.literal('active'), v.literal('completed'), v.literal('paused'), v.literal('needs_attention'), v.literal('failed'), v.literal('archived'))
const blueprintStatus = v.union(v.literal('draft'), v.literal('source_review'), v.literal('map_review'), v.literal('accepted'), v.literal('active'), v.literal('superseded'))
const MAX_LIST_PAGE_SIZE = 8
const MAX_LEARNING_VOID_TITLE_LENGTH = 200
const MAX_IDEMPOTENCY_KEY_LENGTH = 128

type VoidStatus = Doc<'learningVoids'>['status']
type BlueprintStatus = Doc<'learnBlueprintRevisions'>['status']

function fingerprint(command: string, args: Record<string, unknown>) {
  return JSON.stringify({ command, ...args })
}

function assertNonEmptyText(value: string, label: string) {
  if (value.trim().length === 0) throw new Error(`${label} must not be blank`)
}

function assertTextAtMost(value: string, maximumLength: number, label: string) {
  if (value.length > maximumLength) throw new Error(`${label} must not exceed ${maximumLength} characters`)
}

function assertIdempotencyKey(value: string) {
  assertNonEmptyText(value, 'Idempotency key')
  assertTextAtMost(value, MAX_IDEMPOTENCY_KEY_LENGTH, 'Idempotency key')
}

function assertPositiveInteger(value: number, label: string) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a safe positive integer`)
}

async function replayOrReject(
  ctx: MutationCtx,
  userId: string,
  idempotencyKey: string,
  requestFingerprint: string,
  registration: LearnTeachingRegistrationMode = LEGACY_TEACHING_REGISTRATION,
) {
  const stored = await ctx.db.query('learnLifecycleReceipts')
    .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', idempotencyKey)).unique()
  if (!stored) return null
  const priorDecision = resolveExistingTeaching({
    rawRefs: [stored.teachingExecutionRef],
    registration,
  })
  if (registration.kind === 'legacy' ? priorDecision.kind !== 'dev' : priorDecision.kind !== 'treatment') {
    return { unavailable: true as const }
  }
  if (!await matchesLegacyFingerprint(stored.requestFingerprint, requestFingerprint)) throw new Error('Idempotency key was already used for a different request')
  const { learningVoid, folder } = await requireLiveOwnedVoidWithFolder(ctx, userId, stored.learningVoidId)
  const replayDecision = resolveExistingTeaching({
    rawRefs: [stored.teachingExecutionRef, learningVoid.teachingExecutionRef],
    registration,
    pilotAllows: !hasStoredPilotScope(learningVoid) && (registration.kind !== 'versioned' || !hasStoredPilotScope(folder)),
  })
  if (registration.kind === 'legacy' ? replayDecision.kind !== 'dev' : replayDecision.kind !== 'treatment') {
    return { unavailable: true as const }
  }
  return { unavailable: false as const, receipt: stored, learningVoid, folder }
}

function learningVoidOutcome(data: { learningVoidId: Id<'learningVoids'>, status: NonNullable<Doc<'learnLifecycleReceipts'>['status']>, revision: number, activeBlueprintRevisionId?: Id<'learnBlueprintRevisions'> }) {
  return {
    _id: data.learningVoidId,
    status: data.status,
    revision: data.revision,
    activeBlueprintRevisionId: data.activeBlueprintRevisionId ?? null,
  }
}

function learningVoidReceiptOutcome(receipt: Doc<'learnLifecycleReceipts'>) {
  if (!receipt.status) throw new Error('Lifecycle receipt is missing its Learning Void snapshot')
  return learningVoidOutcome({ learningVoidId: receipt.learningVoidId, status: receipt.status, revision: receipt.revision, activeBlueprintRevisionId: receipt.blueprintRevisionId })
}

function blueprintRevisionOutcome(data: { blueprintRevisionId: Id<'learnBlueprintRevisions'>, status: NonNullable<Doc<'learnLifecycleReceipts'>['status']>, blueprintRevisionOrdinal: number, blueprintRecordRevision: number }) {
  return {
    _id: data.blueprintRevisionId,
    status: data.status,
    revision: data.blueprintRevisionOrdinal,
    recordRevision: data.blueprintRecordRevision,
  }
}

function blueprintRevisionReceiptOutcome(receipt: Doc<'learnLifecycleReceipts'>) {
  if (!receipt.blueprintRevisionId || !receipt.status || receipt.blueprintRevisionOrdinal === undefined || receipt.blueprintRecordRevision === undefined) throw new Error('Lifecycle receipt is missing its Blueprint revision snapshot')
  return blueprintRevisionOutcome({ blueprintRevisionId: receipt.blueprintRevisionId, status: receipt.status, blueprintRevisionOrdinal: receipt.blueprintRevisionOrdinal, blueprintRecordRevision: receipt.blueprintRecordRevision })
}

async function persistReceipt(ctx: MutationCtx, data: {
  userId: string, learningVoidId: Id<'learningVoids'>, idempotencyKey: string, command: string, requestFingerprint: string,
  revision: number, status?: VoidStatus | BlueprintStatus,
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>,
  blueprintRevisionOrdinal?: number, blueprintRecordRevision?: number,
  teachingExecutionRef?: StoredLearnTeachingExecutionRef,
}) {
  await ctx.db.insert('learnLifecycleReceipts', { ...data, createdAt: Date.now() })
}

async function requireLiveOwnedVoidWithFolder(ctx: MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) throw new Error('Learning Void not found')
  const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!folder) throw new Error('Learning Void folder not found')
  return { learningVoid, folder }
}

async function isLiveOwnedVoid(ctx: QueryCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) return null
  return (await getLiveFolder(ctx, userId, learningVoid.folderId)) !== null ? learningVoid : null
}

function assertUnguardedTransition(machine: 'learningVoid' | 'blueprintRevision', from: VoidStatus | BlueprintStatus, to: VoidStatus | BlueprintStatus) {
  if (!isLearnV2TransitionAllowed(machine as never, from as never, to as never)) throw new Error(`${machine} transition ${from} -> ${to} is not allowed or is guarded`)
}

export async function createLearningVoidInTx(
  ctx: MutationCtx,
  args: { folderId: Id<'folders'>, title: string, idempotencyKey: string },
  access: LearnV2RootAccess,
  registration: LearnTeachingRegistrationMode,
) {
  assertNonEmptyText(args.title, 'Learning Void title')
  assertTextAtMost(args.title, MAX_LEARNING_VOID_TITLE_LENGTH, 'Learning Void title')
  assertIdempotencyKey(args.idempotencyKey)
  const userId = access.userId
  const requestFingerprint = fingerprint('createLearningVoid', args)
  const replay = await replayOrReject(ctx, userId, args.idempotencyKey, requestFingerprint, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Learning Void is unavailable')
      return null
    }
    return learningVoidReceiptOutcome(replay.receipt)
  }
  const decision = resolveRootTeaching({
    operation: 'create_void',
    owner: access.owner,
    registration,
  })
  if (registration.kind === 'legacy') {
    if (decision.kind !== 'dev') throw new Error('Learning Void is unavailable')
  }
  else if (decision.kind !== 'treatment') {
    return null
  }
  const folder = await getLiveFolder(ctx, userId, args.folderId)
  if (!folder) throw new Error('Learning Void folder not found')
  if (registration.kind === 'versioned' && hasStoredPilotScope(folder)) return null
  if (isLearnM3BillingEnabled()) {
    await assertSubjectEnrollmentQuotaInTx(ctx, userId, {
      owner: access.owner,
      creatingNewSubject: true,
    })
  }
  const teachingExecutionRef = decision.kind === 'treatment' ? toStoredLearnTeachingExecutionRef(decision.ref) : undefined
  const now = Date.now()
  const id = await ctx.db.insert('learningVoids', {
    userId,
    folderId: args.folderId,
    title: args.title,
    status: 'draft',
    revision: 1,
    lastIdempotencyKey: args.idempotencyKey,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now,
    updatedAt: now,
  })
  await persistReceipt(ctx, {
    userId,
    learningVoidId: id,
    idempotencyKey: args.idempotencyKey,
    command: 'createLearningVoid',
    requestFingerprint,
    revision: 1,
    status: 'draft',
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
  })
  return learningVoidOutcome({ learningVoidId: id, status: 'draft', revision: 1 })
}

export const createLearningVoid = mutation({
  args: { folderId: v.id('folders'), title: v.string(), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertNonEmptyText(args.title, 'Learning Void title')
    assertTextAtMost(args.title, MAX_LEARNING_VOID_TITLE_LENGTH, 'Learning Void title')
    assertIdempotencyKey(args.idempotencyKey)
    const access = await requireLearnV2RootAccess(ctx)
    return (await createLearningVoidInTx(ctx, args, access, LEGACY_TEACHING_REGISTRATION))!
  },
})

export async function updateLearningVoidDraftInTx(
  ctx: MutationCtx,
  args: { learningVoidId: Id<'learningVoids'>, title: string, expectedRevision: number, idempotencyKey: string },
  userId: string,
  registration: LearnTeachingRegistrationMode,
) {
  assertNonEmptyText(args.title, 'Learning Void title')
  assertTextAtMost(args.title, MAX_LEARNING_VOID_TITLE_LENGTH, 'Learning Void title')
  assertPositiveInteger(args.expectedRevision, 'Expected Learning Void revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('updateLearningVoidDraft', args)
  const replay = await replayOrReject(ctx, userId, args.idempotencyKey, requestFingerprint, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Learning Void is unavailable')
      return null
    }
    return learningVoidReceiptOutcome(replay.receipt)
  }
  const { learningVoid: row, folder } = await requireLiveOwnedVoidWithFolder(ctx, userId, args.learningVoidId)
  const teachingExecutionRef = existingTeachingStamp(registration, [row.teachingExecutionRef], !hasStoredPilotScope(row) && !hasStoredPilotScope(folder))
  if (teachingExecutionRef === null) {
    if (registration.kind === 'legacy') throw new Error('Learning Void is unavailable')
    return null
  }
  if (row.status !== 'draft' || row.revision !== args.expectedRevision) throw new Error('Learning Void draft is no longer editable')
  const revision = row.revision + 1
  await ctx.db.patch(row._id, { title: args.title.trim(), revision, lastIdempotencyKey: args.idempotencyKey, updatedAt: Date.now() })
  await persistReceipt(ctx, { userId, learningVoidId: row._id, idempotencyKey: args.idempotencyKey, command: 'updateLearningVoidDraft', requestFingerprint, revision, status: 'draft', blueprintRevisionId: row.activeBlueprintRevisionId, ...teachingExecutionRef })
  return learningVoidOutcome({ learningVoidId: row._id, status: 'draft', revision, activeBlueprintRevisionId: row.activeBlueprintRevisionId })
}

/**
 * Legacy registrations keep the closed `isLegacyTeachingAllowed` refusal for any
 * stamped row; versioned registrations require an agreeing approved treatment
 * stamp and return the receipt stamp to persist. `null` means unavailable.
 */
function existingTeachingStamp(
  registration: LearnTeachingRegistrationMode,
  rawRefs: readonly unknown[],
  pilotAllows: boolean,
): { teachingExecutionRef: StoredLearnTeachingExecutionRef } | Record<string, never> | null {
  if (registration.kind === 'legacy') return isLegacyTeachingAllowed(rawRefs) ? {} : null
  const decision = resolveExistingTeaching({ rawRefs, registration, pilotAllows })
  return decision.kind === 'treatment' ? { teachingExecutionRef: toStoredLearnTeachingExecutionRef(decision.ref) } : null
}

export const updateLearningVoidDraft = mutation({
  args: { learningVoidId: v.id('learningVoids'), title: v.string(), expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertNonEmptyText(args.title, 'Learning Void title')
    assertTextAtMost(args.title, MAX_LEARNING_VOID_TITLE_LENGTH, 'Learning Void title')
    assertPositiveInteger(args.expectedRevision, 'Expected Learning Void revision')
    assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx)
    return (await updateLearningVoidDraftInTx(ctx, args, userId, LEGACY_TEACHING_REGISTRATION))!
  },
})

export async function transitionLearningVoidInTx(
  ctx: MutationCtx,
  args: { learningVoidId: Id<'learningVoids'>, status: VoidStatus, expectedRevision: number, idempotencyKey: string },
  userId: string,
  registration: LearnTeachingRegistrationMode,
) {
  assertPositiveInteger(args.expectedRevision, 'Expected Learning Void revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('transitionLearningVoid', args)
  const replay = await replayOrReject(ctx, userId, args.idempotencyKey, requestFingerprint, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Learning Void is unavailable')
      return null
    }
    return learningVoidReceiptOutcome(replay.receipt)
  }
  const { learningVoid: row, folder } = await requireLiveOwnedVoidWithFolder(ctx, userId, args.learningVoidId)
  const teachingExecutionRef = existingTeachingStamp(registration, [row.teachingExecutionRef], !hasStoredPilotScope(row) && !hasStoredPilotScope(folder))
  if (teachingExecutionRef === null) {
    if (registration.kind === 'legacy') throw new Error('Learning Void is unavailable')
    return null
  }
  if (row.revision !== args.expectedRevision) throw new Error('Learning Void revision conflict')
  if (['map_review', 'calibration', 'plan_review', 'scheduled', 'active', 'completed'].includes(args.status)) {
    throw new Error('Learning Void forward transition requires its dedicated domain command')
  }
  assertUnguardedTransition('learningVoid', row.status, args.status)
  const revision = row.revision + 1
  if (args.status === 'archived' && row.hasTodayAuthorities) await invalidateTodayAuthority(ctx, userId, [row._id])
  await ctx.db.patch(row._id, { status: args.status, revision, lastIdempotencyKey: args.idempotencyKey, updatedAt: Date.now() })
  await persistReceipt(ctx, { userId, learningVoidId: row._id, idempotencyKey: args.idempotencyKey, command: 'transitionLearningVoid', requestFingerprint, revision, status: args.status, blueprintRevisionId: row.activeBlueprintRevisionId, ...teachingExecutionRef })
  return learningVoidOutcome({ learningVoidId: row._id, status: args.status, revision, activeBlueprintRevisionId: row.activeBlueprintRevisionId })
}

export const transitionLearningVoid = mutation({
  args: { learningVoidId: v.id('learningVoids'), status: voidStatus, expectedRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedRevision, 'Expected Learning Void revision')
    assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx)
    return (await transitionLearningVoidInTx(ctx, args, userId, LEGACY_TEACHING_REGISTRATION))!
  },
})

export async function createBlueprintDraftInTx(
  ctx: MutationCtx,
  args: { learningVoidId: Id<'learningVoids'>, expectedVoidRevision: number, idempotencyKey: string },
  access: LearnV2RootAccess,
  registration: LearnTeachingRegistrationMode,
) {
  assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
  assertIdempotencyKey(args.idempotencyKey)
  const userId = access.userId
  const requestFingerprint = fingerprint('createBlueprintDraft', args)
  const replay = await replayOrReject(ctx, userId, args.idempotencyKey, requestFingerprint, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Blueprint revision is unavailable')
      return null
    }
    return blueprintRevisionReceiptOutcome(replay.receipt)
  }
  if (registration.kind === 'versioned') {
    if (!canAdmitTreatmentOnSurface(access.owner, 'other')) return null
  }
  else {
    const account = observeRootTeachingAccount(access.owner)
    if (account === 'invalid' || account.kind === 'unobserved') throw new Error('Blueprint revision is unavailable')
  }
  const { learningVoid, folder } = await requireLiveOwnedVoidWithFolder(ctx, userId, args.learningVoidId)
  const decision = resolveChildRootTeaching({
    operation: 'start_blueprint',
    parentRefs: [learningVoid.teachingExecutionRef],
    owner: access.owner,
    registration,
    pilotAllows: !hasStoredPilotScope(learningVoid) && (registration.kind !== 'versioned' || !hasStoredPilotScope(folder)),
  })
  if (registration.kind === 'legacy') {
    if (decision.kind !== 'dev') throw new Error('Blueprint revision is unavailable')
  }
  else if (decision.kind !== 'treatment') {
    return null
  }
  if (learningVoid.revision !== args.expectedVoidRevision) throw new Error('Learning Void revision conflict')
  const existingBlueprint = await ctx.db.query('learnBlueprints')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id)).first()
  if (existingBlueprint) throw new Error('Learning Void already has a stable Blueprint')
  const teachingExecutionRef = decision.kind === 'treatment' ? toStoredLearnTeachingExecutionRef(decision.ref) : undefined
  const now = Date.now()
  const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId: learningVoid._id, revision: 1, createdAt: now })
  const id = await ctx.db.insert('learnBlueprintRevisions', {
    userId,
    blueprintId,
    learningVoidId: learningVoid._id,
    revision: 1,
    recordRevision: 1,
    status: 'draft',
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now,
    updatedAt: now,
  })
  await ctx.db.patch(learningVoid._id, { revision: learningVoid.revision + 1, updatedAt: now })
  await persistReceipt(ctx, {
    userId,
    learningVoidId: learningVoid._id,
    idempotencyKey: args.idempotencyKey,
    command: 'createBlueprintDraft',
    requestFingerprint,
    revision: 1,
    status: 'draft',
    blueprintRevisionId: id,
    blueprintRevisionOrdinal: 1,
    blueprintRecordRevision: 1,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
  })
  return blueprintRevisionOutcome({ blueprintRevisionId: id, status: 'draft', blueprintRevisionOrdinal: 1, blueprintRecordRevision: 1 })
}

export const createBlueprintDraft = mutation({
  args: { learningVoidId: v.id('learningVoids'), expectedVoidRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
    assertIdempotencyKey(args.idempotencyKey)
    const access = await requireLearnV2RootAccess(ctx)
    return (await createBlueprintDraftInTx(ctx, args, access, LEGACY_TEACHING_REGISTRATION))!
  },
})

export async function forkBlueprintDraftInTx(
  ctx: MutationCtx,
  args: { blueprintRevisionId: Id<'learnBlueprintRevisions'>, expectedRecordRevision: number, expectedVoidRevision: number, idempotencyKey: string },
  access: LearnV2RootAccess,
  registration: LearnTeachingRegistrationMode,
) {
  assertPositiveInteger(args.expectedRecordRevision, 'Expected Blueprint record revision')
  assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
  assertIdempotencyKey(args.idempotencyKey)
  const userId = access.userId
  const requestFingerprint = fingerprint('forkBlueprintDraft', args)
  const replay = await replayOrReject(ctx, userId, args.idempotencyKey, requestFingerprint, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Blueprint revision is unavailable')
      return null
    }
    return blueprintRevisionReceiptOutcome(replay.receipt)
  }
  if (registration.kind === 'versioned') {
    if (!canAdmitTreatmentOnSurface(access.owner, 'other')) return null
  }
  else {
    const account = observeRootTeachingAccount(access.owner)
    if (account === 'invalid' || account.kind === 'unobserved') throw new Error('Blueprint revision is unavailable')
  }
  const source = await ctx.db.get(args.blueprintRevisionId)
  if (!source || source.userId !== userId) throw new Error('Blueprint revision not found')
  const { learningVoid, folder } = await requireLiveOwnedVoidWithFolder(ctx, userId, source.learningVoidId)
  const decision = resolveChildRootTeaching({
    operation: 'fork_blueprint',
    parentRefs: [source.teachingExecutionRef, learningVoid.teachingExecutionRef],
    owner: access.owner,
    registration,
    pilotAllows: !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(source) && (registration.kind !== 'versioned' || !hasStoredPilotScope(folder)),
  })
  if (registration.kind === 'legacy') {
    if (decision.kind !== 'dev') throw new Error('Blueprint revision is unavailable')
  }
  else if (decision.kind !== 'treatment') {
    return null
  }
  if (source.recordRevision !== args.expectedRecordRevision || learningVoid.revision !== args.expectedVoidRevision) rejectStaleMapEdit()
  const latest = await ctx.db.query('learnBlueprintRevisions')
    .withIndex('by_userId_and_blueprintId_and_revision', q => q.eq('userId', userId).eq('blueprintId', source.blueprintId))
    .order('desc').first()
  if (!latest) throw new Error('Blueprint revision not found')
  if (latest._id !== source._id) rejectStaleMapEdit()
  if (!['draft', 'source_review', 'map_review', 'accepted', 'active'].includes(source.status)) throw new Error('Blueprint revision cannot be edited')
  const guardActive = isRevisionReplacementGuardActive(learningVoid)
  const allowedForkVoidStatuses = guardActive
    ? ['draft', 'source_review', 'map_review', 'calibration', 'plan_review', 'scheduled', 'active']
    : ['draft', 'source_review', 'map_review', 'calibration']
  if (!allowedForkVoidStatuses.includes(learningVoid.status)) throw new Error('Learning Void is not ready for a Blueprint edit')
  const teachingExecutionRef = decision.kind === 'treatment' ? toStoredLearnTeachingExecutionRef(decision.ref) : undefined
  const now = Date.now()
  if (guardActive && learningVoid.status === 'calibration') {
    await assertRevisionReplacementQuiescent(ctx, {
      userId,
      learningVoidId: learningVoid._id,
      replacementKind: 'blueprint_replacement',
      activeBlueprintRevisionId: learningVoid.activeBlueprintRevisionId,
      now,
    })
  }
  const ordinal = latest.revision + 1
  const id = await ctx.db.insert('learnBlueprintRevisions', {
    userId,
    blueprintId: source.blueprintId,
    learningVoidId: source.learningVoidId,
    revision: ordinal,
    recordRevision: 1,
    status: 'draft',
    intentVersion: source.intentVersion,
    desiredOutcome: source.desiredOutcome,
    mode: source.mode,
    desiredDepth: source.desiredDepth,
    sourcePolicy: source.sourcePolicy,
    targetLocalDate: source.targetLocalDate,
    sessionMinutes: source.sessionMinutes,
    generatorVersion: source.generatorVersion,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now,
    updatedAt: now,
  })
  const copyMap = ['draft', 'map_review', 'accepted', 'active'].includes(source.status)
  const clonedSourceIds = copyMap
    ? await cloneBlueprintChildren(
        ctx,
        userId,
        source,
        id,
        HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity
          ? { now, targetRecordRevision: 1 }
          : undefined,
      )
    : new Map<string, Id<'learnSourceSnapshots'>>()
  const generationSupportingSourceSnapshotIds = copyMap ? source.generationSupportingSourceSnapshotIds?.map(sourceId => {
    const cloneId = clonedSourceIds.get(String(sourceId))
    if (!cloneId) throw new Error('Blueprint supporting source scope mismatch')
    return cloneId
  }) : undefined
  if (generationSupportingSourceSnapshotIds) await ctx.db.patch(id, { generationSupportingSourceSnapshotIds })
  const preserveLiveVoidAuthority = guardActive && ['plan_review', 'scheduled', 'active'].includes(learningVoid.status)
  if (!preserveLiveVoidAuthority) {
    await ctx.db.patch(learningVoid._id, {
      status: learningVoid.status === 'calibration' ? 'map_review' : learningVoid.status,
      revision: learningVoid.revision + 1,
      updatedAt: now,
    })
  }
  await persistReceipt(ctx, {
    userId,
    learningVoidId: learningVoid._id,
    idempotencyKey: args.idempotencyKey,
    command: 'forkBlueprintDraft',
    requestFingerprint,
    revision: 1,
    status: 'draft',
    blueprintRevisionId: id,
    blueprintRevisionOrdinal: ordinal,
    blueprintRecordRevision: 1,
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
  })
  return blueprintRevisionOutcome({ blueprintRevisionId: id, status: 'draft', blueprintRevisionOrdinal: ordinal, blueprintRecordRevision: 1 })
}

export const forkBlueprintDraft = mutation({
  args: { blueprintRevisionId: v.id('learnBlueprintRevisions'), expectedRecordRevision: v.number(), expectedVoidRevision: v.number(), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedRecordRevision, 'Expected Blueprint record revision')
    assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
    assertIdempotencyKey(args.idempotencyKey)
    const access = await requireLearnV2RootAccess(ctx)
    return (await forkBlueprintDraftInTx(ctx, args, access, LEGACY_TEACHING_REGISTRATION))!
  },
})

export async function transitionBlueprintRevisionInTx(
  ctx: MutationCtx,
  args: { blueprintRevisionId: Id<'learnBlueprintRevisions'>, status: BlueprintStatus, expectedRecordRevision: number, expectedVoidRevision?: number, idempotencyKey: string },
  userId: string,
  registration: LearnTeachingRegistrationMode,
) {
  assertPositiveInteger(args.expectedRecordRevision, 'Expected Blueprint record revision')
  if (args.expectedVoidRevision !== undefined) assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
  assertIdempotencyKey(args.idempotencyKey)
  const requestFingerprint = fingerprint('transitionBlueprintRevision', args)
  const replay = await replayOrReject(ctx, userId, args.idempotencyKey, requestFingerprint, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Blueprint revision is unavailable')
      return null
    }
    return blueprintRevisionReceiptOutcome(replay.receipt)
  }
  const row = await ctx.db.get(args.blueprintRevisionId)
  if (!row || row.userId !== userId) throw new Error('Blueprint revision not found')
  if (existingTeachingStamp(registration, [row.teachingExecutionRef], !hasStoredPilotScope(row)) === null) {
    if (registration.kind === 'legacy') throw new Error('Blueprint revision is unavailable')
    return null
  }
  if (row.recordRevision !== args.expectedRecordRevision) throw new Error('Blueprint revision conflict')
  if (['map_review', 'accepted', 'active'].includes(args.status)) {
    throw new Error('Blueprint forward transition requires its dedicated domain command')
  }
  assertUnguardedTransition('blueprintRevision', row.status, args.status)
  const { learningVoid, folder } = await requireLiveOwnedVoidWithFolder(ctx, userId, row.learningVoidId)
  const teachingExecutionRef = existingTeachingStamp(
    registration,
    [row.teachingExecutionRef, learningVoid.teachingExecutionRef],
    !hasStoredPilotScope(row) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder),
  )
  if (teachingExecutionRef === null) {
    if (registration.kind === 'legacy') throw new Error('Blueprint revision is unavailable')
    return null
  }
  if (args.status === 'superseded') {
    if (isRevisionReplacementGuardActive(learningVoid)) {
      const decision = await evaluateRevisionReplacementGuard(ctx, {
        userId,
        learningVoidId: learningVoid._id,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: learningVoid.activeBlueprintRevisionId,
      })
      throwDirectSupersessionBlocked(
        learningVoid,
        decision.status === 'blocked' ? decision.reasonCodes : [],
        decision.status === 'blocked' ? decision.blockingReferences : [],
      )
    }
    throwDirectSupersessionBlocked(learningVoid)
  }
  const now = Date.now()
  const recordRevision = row.recordRevision + 1
  if (args.status === 'active') {
    if (args.expectedVoidRevision === undefined) throw new Error('Activation requires an expected Learning Void revision')
    if (learningVoid.revision !== args.expectedVoidRevision) throw new Error('Learning Void revision conflict')
  }
  else if (args.expectedVoidRevision !== undefined) {
    throw new Error('Expected Learning Void revision is only valid for activation')
  }
  if (args.status === 'active') {
    const current = learningVoid.activeBlueprintRevisionId && await ctx.db.get(learningVoid.activeBlueprintRevisionId)
    if (current && current.userId === userId && current._id !== row._id) {
      if (!isLearnV2TransitionAllowed('blueprintRevision', current.status, 'superseded', 'replacement_revision_activated')) throw new Error('Active blueprint cannot be superseded')
      await ctx.db.patch(current._id, { status: 'superseded', recordRevision: current.recordRevision + 1, updatedAt: now })
    }
    await ctx.db.patch(learningVoid._id, { activeBlueprintRevisionId: row._id, revision: learningVoid.revision + 1, updatedAt: now })
  }
  await ctx.db.patch(row._id, { status: args.status, recordRevision, acceptedAt: args.status === 'accepted' ? now : row.acceptedAt, updatedAt: now })
  await persistReceipt(ctx, { userId, learningVoidId: learningVoid._id, idempotencyKey: args.idempotencyKey, command: 'transitionBlueprintRevision', requestFingerprint, revision: recordRevision, status: args.status, blueprintRevisionId: row._id, blueprintRevisionOrdinal: row.revision, blueprintRecordRevision: recordRevision, ...teachingExecutionRef })
  return blueprintRevisionOutcome({ blueprintRevisionId: row._id, status: args.status, blueprintRevisionOrdinal: row.revision, blueprintRecordRevision: recordRevision })
}

export const transitionBlueprintRevision = mutation({
  args: { blueprintRevisionId: v.id('learnBlueprintRevisions'), status: blueprintStatus, expectedRecordRevision: v.number(), expectedVoidRevision: v.optional(v.number()), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertPositiveInteger(args.expectedRecordRevision, 'Expected Blueprint record revision')
    if (args.expectedVoidRevision !== undefined) assertPositiveInteger(args.expectedVoidRevision, 'Expected Learning Void revision')
    assertIdempotencyKey(args.idempotencyKey)
    const userId = await requireLearnV2MutationAccess(ctx)
    return (await transitionBlueprintRevisionInTx(ctx, args, userId, LEGACY_TEACHING_REGISTRATION))!
  },
})

export const getLearningVoid = query({
  args: { learningVoidId: v.id('learningVoids') },
  returns: v.union(voidSummary, v.null()),
  handler: async (ctx, args) => {
    const userId = await requireLearnV2QueryAccess(ctx)
    const row = await ctx.db.get(args.learningVoidId)
    return row && row.userId === userId && isLegacyTeachingAllowed([row.teachingExecutionRef]) && await isLiveOwnedVoid(ctx, userId, row._id) ? projectFields(voidSummary.fields, row) : null
  },
})

export const listLearningVoids = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(voidSummary), ...pageFields }),
  handler: async (ctx, args) => {
    const userId = await requireLearnV2QueryAccess(ctx)
    const paging = pilotPartitionPage(args.paginationOpts.cursor, hasObservedPilotAuthority(ctx, userId))
    const voids = ctx.db.query('learningVoids')
    const page = await (paging.partitioned ? voids.withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined))
      : voids.withIndex('by_userId', q => q.eq('userId', userId)))
      .paginate({ cursor: paging.cursor, numItems: Math.min(MAX_LIST_PAGE_SIZE, Math.max(1, Math.floor(args.paginationOpts.numItems))) })
    const liveFolders = createLiveFolderChecker(ctx, userId)
    const live = []
    for (const row of page.page) {
      if (row.pilotScoped || !isLegacyTeachingAllowed([row.teachingExecutionRef])) continue
      const folder = await liveFolders.getLiveFolder(row.folderId)
      if (folder && !hasStoredPilotScope(folder)) live.push(projectFields(voidSummary.fields, row))
    }
    return { page: live, isDone: page.isDone, continueCursor: paging.continuation(page.continueCursor),
      splitCursor: page.splitCursor ? paging.continuation(page.splitCursor) : page.splitCursor, pageStatus: page.pageStatus }
  },
})

export const getBlueprintRevision = query({
  args: { blueprintRevisionId: v.id('learnBlueprintRevisions') },
  returns: v.union(blueprintSummary, v.null()),
  handler: async (ctx, args) => {
    const userId = await requireLearnV2QueryAccess(ctx)
    const row = await ctx.db.get(args.blueprintRevisionId)
    const learningVoid = row && row.userId === userId ? await isLiveOwnedVoid(ctx, userId, row.learningVoidId) : null
    return row && learningVoid && isLegacyTeachingAllowed([row.teachingExecutionRef, learningVoid.teachingExecutionRef]) ? projectFields(blueprintSummary.fields, row) : null
  },
})
