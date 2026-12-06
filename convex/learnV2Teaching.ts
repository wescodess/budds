import { v } from 'convex/values'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { mutation, query } from './lib/pilotSpaceFunctions'
import {
  readScopedLearnV2Access,
  readSingleReadScopedAdaptiveAccess,
  type AdaptiveRootAccess,
  type LearnV2RootAccess,
} from './lib/learnV2TeachingRootAccess'
import { getLiveFolder } from './lib/folderAncestry'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { adaptiveDraftSummary, blueprintSummary, projectFields, voidSummary } from './lib/learnV2AssessmentDisclosure'
import { needFirstDraftArgsValidator, type NeedFirstDraftInput } from '../shared/learn-adaptive-draft'
import { createBlueprintDraftInTx, createLearningVoidInTx, forkBlueprintDraftInTx } from './learnV2Lifecycle'
import { upgradeLegacyCourseInTx } from './learnV2Upgrade'
import { createThreadDraftInTx, projectAdaptiveThreadDraft } from './learnAdaptiveDrafts'
import { attachReadySessionLegacyInTx } from './learnAdaptiveCanvas'
import { APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochRegistry'
import {
  hasApprovedTreatmentAccount,
  learnTeachingContractValidator,
  parseStoredTeachingRef,
  resolveExistingTeaching,
} from './lib/learnV2TeachingExecution'

const unavailableResult = { status: 'unavailable' as const }
const unavailableValidator = v.object({ status: v.literal('unavailable') })
const lifecycleStatusValidator = v.union(voidSummary.fields.status, blueprintSummary.fields.status)
const learningVoidOutcomeValidator = v.object({
  _id: v.id('learningVoids'),
  status: lifecycleStatusValidator,
  revision: v.number(),
  activeBlueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()),
})
const upgradedVoidOutcomeValidator = v.object({
  _id: v.id('learningVoids'),
  status: v.literal('draft'),
  revision: v.number(),
})
const blueprintRevisionOutcomeValidator = v.object({
  _id: v.id('learnBlueprintRevisions'),
  status: lifecycleStatusValidator,
  revision: v.number(),
  recordRevision: v.number(),
})
const threadDraftResultValidator = v.union(
  v.object({
    kind: v.literal('created'),
    thread: adaptiveDraftSummary,
    status: v.literal('draft_created'),
    replayed: v.boolean(),
    receiptId: v.string(),
  }),
  v.object({
    kind: v.literal('conflict'),
    code: v.literal('duplicate_key'),
    retryable: v.literal(false),
  }),
  v.object({
    kind: v.literal('invalid'),
    code: v.union(v.literal('result_expired'), v.literal('unavailable')),
    retryable: v.literal(false),
  }),
)
const attachedCanvasResultValidator = v.object({
  kind: v.literal('attached'),
  threadId: v.id('learningThreads'),
  activityId: v.string(),
  replayed: v.boolean(),
  receiptId: v.optional(v.string()),
})

async function learnV2Root(ctx: QueryCtx | MutationCtx): Promise<LearnV2RootAccess | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) return null
  const access = await readScopedLearnV2Access(ctx, identity.tokenIdentifier)
  if (!access.allowed) return null
  return { userId: identity.tokenIdentifier, ...('owner' in access ? { owner: access.owner } : {}) }
}

async function adaptiveRoot(ctx: QueryCtx | MutationCtx): Promise<AdaptiveRootAccess | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) return null
  const access = await readSingleReadScopedAdaptiveAccess(ctx, identity.tokenIdentifier)
  if (!access.allowed) return null
  return { userId: identity.tokenIdentifier, ...('owner' in access ? { owner: access.owner } : {}) }
}

export const createLearningVoid = mutation({
  args: {
    contract: learnTeachingContractValidator,
    folderId: v.id('folders'),
    title: v.string(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, learningVoid: learningVoidOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const learningVoid = await createLearningVoidInTx(ctx, rest, access, { kind: 'versioned', contract })
    return learningVoid ? { status: 'ok' as const, contract, learningVoid } : unavailableResult
  },
})

export const upgradeLegacyCourse = mutation({
  args: {
    contract: learnTeachingContractValidator,
    legacyCourseId: v.id('courses'),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, learningVoid: upgradedVoidOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const learningVoid = await upgradeLegacyCourseInTx(ctx, rest, access, { kind: 'versioned', contract })
    return learningVoid ? { status: 'ok' as const, contract, learningVoid } : unavailableResult
  },
})

export const createBlueprintDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const blueprintRevision = await createBlueprintDraftInTx(ctx, rest, access, { kind: 'versioned', contract })
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : unavailableResult
  },
})

export const forkBlueprintDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const blueprintRevision = await forkBlueprintDraftInTx(ctx, rest, access, { kind: 'versioned', contract })
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : unavailableResult
  },
})

export const createThreadDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    ...needFirstDraftArgsValidator,
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, result: threadDraftResultValidator }),
  ),
  handler: async (ctx, { contract, sourceScope, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const result = await createThreadDraftInTx(
      ctx,
      { ...rest, sourceScope: sourceScope as NeedFirstDraftInput['sourceScope'] },
      access,
      { kind: 'versioned', contract },
    )
    return result ? { status: 'ok' as const, contract, result } : unavailableResult
  },
})

export const attachReadySession = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, attachment: attachedCanvasResultValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const attachment = await attachReadySessionLegacyInTx(ctx, rest, access, { kind: 'versioned', contract })
    return attachment?.kind === 'attached' ? { status: 'ok' as const, contract, attachment } : unavailableResult
  },
})

export const getLearningVoid = query({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, learningVoid: voidSummary }),
  ),
  handler: async (ctx, { contract, learningVoidId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const row = await ctx.db.get(learningVoidId)
    if (!row || row.userId !== access.userId) return unavailableResult
    const decision = resolveExistingTeaching({
      rawRefs: [row.teachingExecutionRef],
      registration: { kind: 'versioned', contract },
      pilotAllows: !hasStoredPilotScope(row),
    })
    if (decision.kind !== 'treatment') return unavailableResult
    const folder = await getLiveFolder(ctx, access.userId, row.folderId)
    if (!folder || hasStoredPilotScope(folder)) return unavailableResult
    return { status: 'available' as const, contract, learningVoid: projectFields(voidSummary.fields, row) }
  },
})

export const getBlueprintRevision = query({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, blueprintRevision: blueprintSummary }),
  ),
  handler: async (ctx, { contract, blueprintRevisionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const row = await ctx.db.get(blueprintRevisionId)
    if (!row || row.userId !== access.userId || parseStoredTeachingRef(row.teachingExecutionRef).kind !== 'present') {
      return unavailableResult
    }
    const learningVoid = await ctx.db.get(row.learningVoidId)
    if (!learningVoid || learningVoid.userId !== access.userId) return unavailableResult
    const decision = resolveExistingTeaching({
      rawRefs: [row.teachingExecutionRef, learningVoid.teachingExecutionRef],
      registration: { kind: 'versioned', contract },
      pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(learningVoid),
    })
    if (decision.kind !== 'treatment') return unavailableResult
    const folder = await getLiveFolder(ctx, access.userId, learningVoid.folderId)
    if (!folder || hasStoredPilotScope(folder)) return unavailableResult
    return { status: 'available' as const, contract, blueprintRevision: projectFields(blueprintSummary.fields, row) }
  },
})

export const getThreadDraft = query({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, thread: adaptiveDraftSummary }),
  ),
  handler: async (ctx, { contract, threadId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access) return unavailableResult
    const thread = await ctx.db.get(threadId)
    if (!thread || thread.userId !== access.userId || thread.deletionStartedAt !== undefined) return unavailableResult
    const decision = resolveExistingTeaching({
      surface: 'canvas',
      rawRefs: [thread.teachingExecutionRef],
      registration: { kind: 'versioned', contract },
      pilotAllows: !hasStoredPilotScope(thread),
    })
    if (decision.kind !== 'treatment') return unavailableResult
    return { status: 'available' as const, contract, thread: projectAdaptiveThreadDraft(thread) }
  },
})
