import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../../shared/learn-v2-assessment-disclosure'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { getLiveFolder } from './folderAncestry'
import { withLearnReadBudget } from './learnV2AuthorityReads'
import { admitLearnHelpForOwner } from './learnV2HelpAdmission'
import { admitHelpSchema, type LearnHelpAdmission, type LearnHelpRequest } from './learnV2HelpContract'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { unavailablePostSealCitation, type PostSealCitationSource } from './learnV2PostSealCitationContract'
import {
  authorizePostSealPracticeForOwner,
  preparePostSealPracticeForOwner,
  publishPostSealTeachingForOwner,
  readPostSealCitationForOwner,
  readPostSealTeachingForOwner,
} from './learnV2PostSealTeaching'
import { requireOwnedResponseTarget } from './learnV2PublicAccess'
import {
  authorizeAssistanceSchema,
  authorizePracticeAssistanceSchema,
  parsePublicLearnRequest,
  postSealTeachingReferenceSchema,
  type LearnV2AssistanceAuthorization,
  type LearnV2PostSealTeaching,
  type LearnV2PracticeAssistanceAuthorization,
} from './learnV2PublicContract'
import { authorizeLearnResponseAssistanceForOwner } from './learnV2Responses'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef, sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import {
  extractTeachingRef,
  resolveTeachingGuardDecision,
  type InternalTeachingContinuationGuard,
  type TeachingGuardDecision,
  type VersionedTeachingTxGuard,
} from './learnV2TeachingSlice5Guards'

export async function getTreatmentPostSealTeachingInTx(
  ctx: QueryCtx,
  userId: string,
  args: { version: typeof LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: Id<'learnAssessmentOpportunities'> },
  guard: VersionedTeachingTxGuard,
): Promise<LearnV2PostSealTeaching | null> {
  const request = parsePublicLearnRequest(postSealTeachingReferenceSchema, args)
  try {
    return await withLearnReadBudget(
      ctx,
      async readCtx => await readPostSealTeachingForOwner(readCtx, userId, request.assessmentOpportunityId, null, guard),
      { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'unavailable' } as const,
    )
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function getTreatmentPostSealCitationSourceInTx(
  ctx: QueryCtx,
  userId: string,
  args: {
    postSealReference: { version: typeof LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }
    sourceRef: string
  },
  guard: VersionedTeachingTxGuard,
): Promise<PostSealCitationSource | null> {
  const reference = parsePublicLearnRequest(postSealTeachingReferenceSchema, args.postSealReference)
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    try {
      await requireOwnedResponseTarget(ctx, userId, { assessmentOpportunityId: reference.assessmentOpportunityId }, undefined, guard)
    }
    catch (error) {
      if (error instanceof LearnTeachingUnavailableError) return null
      throw error
    }
    return unavailablePostSealCitation('disabled')
  }
  try {
    return await readPostSealCitationForOwner(ctx, userId, reference.assessmentOpportunityId, args.sourceRef, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    return unavailablePostSealCitation()
  }
}

export async function publishTreatmentPostSealFeedbackInTx(
  ctx: MutationCtx,
  userId: string,
  args: { version: typeof LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: Id<'learnAssessmentOpportunities'> },
  guard: VersionedTeachingTxGuard,
): Promise<LearnV2PostSealTeaching | null> {
  const request = parsePublicLearnRequest(postSealTeachingReferenceSchema, args)
  try {
    await requireOwnedResponseTarget(ctx, userId, { assessmentOpportunityId: request.assessmentOpportunityId }, undefined, guard)
    await publishPostSealTeachingForOwner(ctx, userId, request.assessmentOpportunityId, guard)
    return await readPostSealTeachingForOwner(ctx, userId, request.assessmentOpportunityId, null, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function openTreatmentPostSealPracticeInTx(
  ctx: MutationCtx,
  userId: string,
  args: { version: typeof LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: Id<'learnAssessmentOpportunities'> },
  guard: VersionedTeachingTxGuard,
): Promise<LearnV2PostSealTeaching | null> {
  const request = parsePublicLearnRequest(postSealTeachingReferenceSchema, args)
  try {
    await requireOwnedResponseTarget(ctx, userId, { assessmentOpportunityId: request.assessmentOpportunityId }, undefined, guard)
    await publishPostSealTeachingForOwner(ctx, userId, request.assessmentOpportunityId, guard)
    const prepared = await preparePostSealPracticeForOwner(ctx, userId, request.assessmentOpportunityId, guard)
    return await readPostSealTeachingForOwner(
      ctx,
      userId,
      request.assessmentOpportunityId,
      prepared.status === 'unavailable' ? prepared.reasonCode : null,
      guard,
    )
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function authorizeTreatmentPostSealPracticeInTx(
  ctx: MutationCtx,
  userId: string,
  args: {
    version: typeof LEARN_V2_POST_SEAL_TEACHING_VERSION
    assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
    target: { responseSlotId: Id<'learnResponseSlots'> }
    expectedRevision: number
    kind: 'hint' | 'worked_example'
    idempotencyKey: string
  },
  guard: VersionedTeachingTxGuard,
): Promise<LearnV2PracticeAssistanceAuthorization | null> {
  const request = parsePublicLearnRequest(authorizePracticeAssistanceSchema, args)
  try {
    return await authorizePostSealPracticeForOwner(ctx, userId, request, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function authorizeTreatmentAssistanceInTx(
  ctx: MutationCtx,
  userId: string,
  args: {
    version: 'learn-v2.public-api.v1'
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    kind: 'hint' | 'reveal' | 'chat' | 'source' | 'search' | 'audio' | 'replay' | 'export'
    idempotencyKey: string
  },
  guard: VersionedTeachingTxGuard,
): Promise<LearnV2AssistanceAuthorization | null> {
  const request = parsePublicLearnRequest(authorizeAssistanceSchema, args)
  if (!request.assessmentOpportunityId) return null
  try {
    return await authorizeLearnResponseAssistanceForOwner(ctx, userId, request, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

function pinVersionedTeachingTxGuard(
  guard: VersionedTeachingTxGuard,
  expectedRef: StoredLearnTeachingExecutionRef,
): VersionedTeachingTxGuard {
  return {
    resolveContinue(args): TeachingGuardDecision {
      const decision = guard.resolveContinue(args)
      if (!decision.allowed || !('teachingExecutionRef' in decision.patch)) return { allowed: false }
      if (!sameStoredTeachingRef(decision.patch.teachingExecutionRef, expectedRef)) return { allowed: false }
      return decision
    },
    hasPilotScope: row => guard.hasPilotScope(row),
  }
}

export async function admitTreatmentHelpInTx(
  ctx: MutationCtx,
  userId: string,
  request: LearnHelpRequest,
  delivery: boolean,
  guard: VersionedTeachingTxGuard,
): Promise<LearnHelpAdmission | null> {
  const parsed = parsePublicLearnRequest(admitHelpSchema, request)
  const references = parsed.scope?.references ?? []
  if (!references.length) return null
  let expectedRef: StoredLearnTeachingExecutionRef | null = null
  for (const reference of references) {
    if (reference.kind === 'folder') {
      const folder = await ctx.db.get(reference.id)
      if (folder && folder.userId === userId && hasStoredPilotScope(folder)) return null
      continue
    }
    if (reference.kind !== 'learning_void' && reference.kind !== 'thread' && reference.kind !== 'source_snapshot') continue
    let decision: TeachingGuardDecision
    if (reference.kind === 'source_snapshot') {
      const snapshot = await ctx.db.get(reference.id)
      if (!snapshot || snapshot.userId !== userId) return null
      const voidRow = await ctx.db.get(snapshot.learningVoidId)
      if (!voidRow || voidRow.userId !== userId) return null
      const folder = await getLiveFolder(ctx, userId, voidRow.folderId)
      if (!folder) return null
      decision = resolveTeachingGuardDecision(guard, {
        rawRefs: [voidRow.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
        surface: 'other',
      })
    } else if (reference.kind === 'learning_void') {
      const voidRow = await ctx.db.get(reference.id)
      if (!voidRow || voidRow.userId !== userId) return null
      const folder = await getLiveFolder(ctx, userId, voidRow.folderId)
      if (!folder) return null
      decision = resolveTeachingGuardDecision(guard, {
        rawRefs: [voidRow.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(voidRow) && !hasStoredPilotScope(folder),
        surface: 'other',
      })
    } else {
      const thread = await ctx.db.get(reference.id)
      if (!thread || thread.userId !== userId) return null
      if (thread.authorityKind === 'v2_mission' || thread.learningVoidId !== undefined) {
        const parentVoid = thread.learningVoidId ? await ctx.db.get(thread.learningVoidId) : null
        if (!parentVoid || parentVoid.userId !== userId) return null
        const folder = await getLiveFolder(ctx, userId, parentVoid.folderId)
        if (!folder) return null
        decision = resolveTeachingGuardDecision(guard, {
          rawRefs: [thread.teachingExecutionRef, parentVoid.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(thread) && !hasStoredPilotScope(parentVoid) && !hasStoredPilotScope(folder),
          surface: 'canvas',
        })
      } else {
        decision = resolveTeachingGuardDecision(guard, {
          rawRefs: [thread.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(thread),
          surface: 'canvas',
        })
      }
    }
    const ref = extractTeachingRef(decision)
    if (!ref) return null
    if (expectedRef && !sameStoredTeachingRef(expectedRef, ref)) return null
    expectedRef = ref
  }
  if (!expectedRef) return null
  const pinnedGuard = pinVersionedTeachingTxGuard(guard, expectedRef)
  return await admitLearnHelpForOwner(ctx, userId, parsed, delivery, null, pinnedGuard)
}

export async function publishTreatmentPostSealTeachingInternalInTx(
  ctx: MutationCtx,
  args: { tokenIdentifier: string, submissionId: Id<'learnResponses'> },
  guard: InternalTeachingContinuationGuard,
): Promise<
  | { kind: 'unavailable' }
  | { kind: 'published' }
  | { kind: 'post_seal_unavailable', reasonCode: Extract<LearnV2PostSealTeaching, { status: 'unavailable' }>['reasonCode'] }
> {
  const submission = await ctx.db.get(args.submissionId)
  if (!submission || submission.userId !== args.tokenIdentifier || submission.scopeKind !== 'v2' || !('assessmentOpportunityId' in submission)) {
    return { kind: 'unavailable' }
  }
  const opportunity = await ctx.db.get(submission.assessmentOpportunityId)
  if (!opportunity || opportunity.userId !== args.tokenIdentifier || opportunity.submissionId !== submission._id) {
    return { kind: 'unavailable' }
  }
  const surface = opportunity.contextPins.kind === 'session' && opportunity.contextPins.canvas ? 'canvas' as const : 'other' as const
  try {
    requireTreatmentTeachingRef(guard, {
      rawRefs: [submission.teachingExecutionRef, opportunity.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(submission) && !hasStoredPilotScope(opportunity),
      surface,
    })
    const result = await publishPostSealTeachingForOwner(ctx, args.tokenIdentifier, opportunity._id, guard)
    if (result.status === 'published') return { kind: 'published' }
    if (result.status === 'unavailable') return { kind: 'post_seal_unavailable', reasonCode: result.reasonCode }
    return { kind: 'unavailable' }
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { kind: 'unavailable' }
    throw error
  }
}
