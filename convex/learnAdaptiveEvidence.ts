import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import {
  learnClaimEvidenceGroupValidator,
  learnClaimProvenanceTierValidator,
  learnSurfaceRoleValidator,
} from '../shared/learn-v2-teaching-storage-manifest'
import type { LearnTeachingSurfaceRole } from '../shared/learn-v2-formative'
import { mutation } from './lib/pilotSpaceFunctions'
import { defineTeachingRead } from './lib/learnV2TeachingReads'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { v } from 'convex/values'
import { internalQuery, query, type QueryCtx } from './lib/pilotSpaceFunctions'
import type { Doc, Id } from './_generated/dataModel'
import { requireAdaptiveQueryAccess } from './lib/adaptiveLearnAccess'
import { observedLearnOwner } from './lib/learnV2Access'
import { loadAdaptiveClaimProjection, loadPhaseDAdaptiveClaimProjection } from './lib/adaptiveClaimProjection'
import { liveEvidenceState } from './learnAdaptiveRecovery'
import type { AdaptiveEvidenceIntegrityState } from '../shared/adaptive-claim-adapter'
import { canReadActivityTeaching, disclosureLiterals } from './lib/learnV2AssessmentDisclosure'
import { sanitizePublicSourceLocator } from './lib/learnV2SourceSanitization'
import { assertPilotGenerationAllowed } from './lib/learnV2PilotBoundary'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import { observeRootTeachingAccount } from './lib/learnV2TeachingExecution'
import { isProspectivePhaseDSession } from './lib/learnV2ApplicationAuthority'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import { detectPrivateRubricEcho } from '../shared/learn-v2-rubric-echo-guard'
import { getLiveFolder } from './lib/folderAncestry'
import { readLearnSessionPlanAuthority } from './lib/learnV2FixedChecks'
import {
  evaluateSessionAdmissionForOwner,
  isAdmittedSessionContinuationValid,
  isMeasurementOnlySession,
  readSessionPrerequisiteReadiness,
} from './lib/learnV2PrerequisiteReadiness'
import { getLearnSession } from './lib/learnV2SessionStates'
import {
  isPhaseDTeachingRuntimeActive,
  loadPhaseDCanvasProjectionForOwner,
  shouldFailClosedOnPhaseDRecord,
} from './lib/learnV2PhaseDCanvasProjection'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import {
  hasStoredDownstreamLessonProvenance,
  isContentPublicSourceAuthorityRequired,
  isOwnerDownstreamAuditPending,
  isVoidDownstreamAuditPending,
  verifySessionContentPublicSourcesLive,
} from './lib/learnPhaseGDownstreamAuthority'

const integrity = disclosureLiterals(['accepted', 'insufficient', 'conflicting', 'stale', 'deleted', 'unavailable'])
const evidenceFields = {
  kind: disclosureLiterals(['factual', 'non_factual']), activityId: v.string(),
  eligibility: disclosureLiterals(['historical', 'not_applicable', 'blocked', 'eligible']), readOnly: v.boolean(),
  integrityState: v.union(integrity, v.null()), claims: v.array(v.object({
    claimId: v.string(), claimText: v.union(v.string(), v.null()),
    claimStatus: disclosureLiterals(['fact', 'synthesis', 'inference', 'unknown']), integrityState: integrity,
    source: v.object({ origin: v.union(disclosureLiterals(['folder_document', 'user_url', 'open_database', 'general_web_search']), v.null()),
      locator: v.union(v.string(), v.null()), sourceSnapshotId: v.string(), sourceSnapshotRevision: v.number(), sourceRecordRevision: v.number() }),
    order: v.optional(v.number()),
    provenanceTier: v.optional(learnClaimProvenanceTierValidator),
    evidenceGroup: v.optional(learnClaimEvidenceGroupValidator),
    targetObjectiveId: v.optional(v.id('learnObjectives')),
    surfaceRoles: v.optional(v.array(learnSurfaceRoleValidator)),
  })),
}

// Both internal consumers and the drawer use this single owner-scoped
// projection; the public wrapper additionally binds the selected thread.
async function readActivityEvidence(
  ctx: QueryCtx,
  userId: string,
  activityId: string,
  expectedThreadId?: Id<'learningThreads'>,
  knownOwner?: Doc<'users'> | null,
) {
  const runtimeActive = isPhaseDTeachingRuntimeActive()
  const owner = knownOwner !== undefined
    ? knownOwner
    : runtimeActive
      ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      : undefined
  if (owner === null || (owner !== undefined && observeRootTeachingAccount(owner) === 'invalid')) return null

  const activity = await ctx.db.query('learningThreadActivities')
    .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', activityId))
    .unique()
  if (!activity || (expectedThreadId && activity.threadId !== expectedThreadId)) return null
  if (!expectedThreadId) await assertPilotGenerationAllowed(ctx, [{ table: 'learningThreadActivities', id: activity._id }], activity.userId)

  const thread = await ctx.db.get(activity.threadId)
  if (!thread || thread.userId !== userId || thread.deletionStartedAt !== undefined
    || !isLegacyTeachingAllowed([thread.teachingExecutionRef, activity.teachingExecutionRef], { surface: 'canvas' })) return null
  const historical = thread.currentActivityId !== activity._id
    || activity.status === 'replaced'
    || activity.status === 'ended'
  const sourceState = expectedThreadId && activity.activityClass === 'factual'
    ? await liveEvidenceState(ctx, thread) : 'ready'

  if (activity.activityClass === 'non_factual') {
    return {
      kind: 'non_factual' as const,
      activityId: activity.activityId,
      eligibility: historical ? 'historical' as const : 'not_applicable' as const,
      readOnly: historical,
      integrityState: null,
      claims: [],
    }
  }

  const blockedResult = (integrityState: AdaptiveEvidenceIntegrityState = 'unavailable') => ({
    kind: 'factual' as const,
    activityId: activity.activityId,
    eligibility: historical ? 'historical' as const : 'blocked' as const,
    readOnly: historical,
    integrityState,
    claims: [],
  })

  if (!await canReadActivityTeaching(ctx, thread, activity)) {
    return blockedResult('unavailable')
  }

  const preloadedContent = activity.sessionContentId
    ? await ctx.db.get(activity.sessionContentId)
    : null
  const isProspectiveContent = preloadedContent !== null && (
    preloadedContent.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
    || preloadedContent.teachingAvailability !== undefined
    || preloadedContent.assessmentEligibility !== undefined
    || preloadedContent.teachingExecutionRef !== undefined
  )
  const shouldCheckPhaseD = Boolean(
    activity.sessionContentId
    && (
      runtimeActive
      || activity.teachingExecutionRef !== undefined
      || activity.generationInputs.generatorVersion === 'learn-v2.session-content-generator.v2'
      || isProspectiveContent
    ),
  )
  if (shouldCheckPhaseD && activity.sessionContentId) {
    const content = preloadedContent
    const session = content && content.userId === userId ? await getLearnSession(ctx, content.studySessionId) : null
    if (content && session && session.userId === userId && isProspectivePhaseDSession(session, content)) {
      if (shouldFailClosedOnPhaseDRecord(owner, 'canvas', session, content) || !owner) {
        return blockedResult('unavailable')
      }
      if (thread.lifecycle === 'paused') {
        return blockedResult('unavailable')
      }
      if (sourceState !== 'ready') {
        const sourceIntegrity: AdaptiveEvidenceIntegrityState = sourceState === 'invalidated'
          ? 'deleted'
          : sourceState === 'stale' || sourceState === 'unavailable'
            ? sourceState
            : 'insufficient'
        return blockedResult(sourceIntegrity)
      }
      if (
        activity.generationInputs.sessionContentRevision === null
        || activity.generationInputs.sessionContentRevision !== content.revision
      ) {
        return blockedResult('stale')
      }
      const [plan, objective] = await Promise.all([
        ctx.db.get(session.studyPlanRevisionId),
        ctx.db.get(session.primaryObjectiveId),
      ])
      const [stablePlan, learningVoid, blueprint] = await Promise.all([
        plan ? ctx.db.get(plan.studyPlanId) : Promise.resolve(null),
        plan ? ctx.db.get(plan.learningVoidId) : Promise.resolve(null),
        plan?.blueprintRevisionId ? ctx.db.get(plan.blueprintRevisionId) : Promise.resolve(null),
      ])
      if (
        !plan || !stablePlan || !learningVoid || !blueprint || !objective
        || plan.userId !== userId || stablePlan.userId !== userId || learningVoid.userId !== userId || blueprint.userId !== userId || objective.userId !== userId
        || plan.learningVoidId !== learningVoid._id || stablePlan.learningVoidId !== learningVoid._id || blueprint.learningVoidId !== learningVoid._id
        || blueprint.status !== 'accepted'
        || plan.blueprintRecordRevision !== blueprint.recordRevision
        || learningVoid.activeBlueprintRevisionId !== blueprint._id
        || objective.blueprintRevisionId !== blueprint._id
        || content.status !== 'published'
        || content.studyPlanRevisionId !== plan._id
        || content.blueprintRevisionId !== blueprint._id
        || content.objectiveId !== objective._id
        || activity.learningVoidId !== learningVoid._id
        || activity.blueprintRevisionId !== blueprint._id
        || activity.objectiveId !== objective._id
        || !isLegacyTeachingAllowed([
          learningVoid.teachingExecutionRef,
          blueprint.teachingExecutionRef,
          stablePlan.teachingExecutionRef,
          plan.teachingExecutionRef,
          session.teachingExecutionRef,
          content.teachingExecutionRef,
        ], { surface: 'canvas' })
      ) {
        return blockedResult('unavailable')
      }
      const planAuthority = await readLearnSessionPlanAuthority(ctx, userId, session, plan, stablePlan)
      if (!planAuthority) {
        return blockedResult('unavailable')
      }
      if (
        (session.status === 'in_progress' || session.status === 'completed')
        && (session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision)
      ) {
        return blockedResult('unavailable')
      }
      const isTeachingOnlyPhaseD = content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
        && content.teachingAvailability === 'teaching_only_t1_t2'
      if (!isMeasurementOnlySession(session)) {
        if (isTeachingOnlyPhaseD) {
          if (
            learningVoid.status === 'archived'
            || learningVoid.status === 'failed'
            || !await getLiveFolder(ctx, userId, learningVoid.folderId)
          ) {
            return blockedResult('unavailable')
          }
          if (session.status === 'ready') {
            const prereq = await readSessionPrerequisiteReadiness(ctx, userId, {
              studySessionId: session._id,
              learningVoidId: learningVoid._id,
              blueprintRevisionId: blueprint._id,
              primaryObjectiveId: objective._id,
              expectedTeachingExecutionRef: session.teachingExecutionRef,
            })
            if (prereq.readiness.status !== 'ready') {
              return blockedResult('unavailable')
            }
          }
          else if (session.status !== 'in_progress' && session.status !== 'completed') {
            return blockedResult('unavailable')
          }
        }
        else if (session.status === 'ready') {
          const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
            flow: 'canvas',
            learningVoid,
            blueprintRevision: blueprint,
            studyPlan: stablePlan,
            studyPlanRevision: plan,
            studySession: session,
            primaryObjective: objective,
            sessionContent: content,
            expectedTeachingExecutionRef: session.teachingExecutionRef,
          })
          if (admission.status === 'blocked') {
            return blockedResult('unavailable')
          }
        }
        else if (session.status === 'in_progress') {
          if (!await isAdmittedSessionContinuationValid(ctx, userId, {
            learningVoid,
            blueprintRevision: blueprint,
            studyPlan: stablePlan,
            studyPlanRevision: plan,
            studySession: session,
            sessionContent: content,
          })) {
            return blockedResult('unavailable')
          }
        }
        else if (session.status !== 'completed') {
          return blockedResult('unavailable')
        }
      }
      const projection = await loadPhaseDCanvasProjectionForOwner(ctx, userId, {
        owner,
        session,
        plan,
        learningVoid,
        blueprint,
        objective,
        content,
        includeSavedResponse: false,
      })
      if (!projection) {
        return blockedResult('unavailable')
      }
      const surfaceRolesByOrder = new Map<number, LearnTeachingSurfaceRole[]>()
      for (const surface of projection.surfaces) {
        for (const order of surface.claimOrders) {
          const existing = surfaceRolesByOrder.get(order) ?? []
          if (!existing.includes(surface.role)) existing.push(surface.role)
          surfaceRolesByOrder.set(order, existing)
        }
      }
      const releasedClaimOrders = [...surfaceRolesByOrder.keys()].sort((a, b) => a - b)
      if (releasedClaimOrders.length === 0) {
        return blockedResult('unavailable')
      }
      if (
        isContentPublicSourceAuthorityRequired(content, blueprint, learningVoid)
        && !(await verifySessionContentPublicSourcesLive(ctx, userId, content, learningVoid._id, {
          blueprint,
          learningVoid,
        })).ok
      ) {
        return blockedResult('unavailable')
      }
      const phaseDClaims = await loadPhaseDAdaptiveClaimProjection(ctx, {
        userId,
        historical,
        learningVoidId: learningVoid._id,
        learningVoid,
        sessionContentId: content._id,
        sessionContentRevision: content.revision,
        primaryObjectiveId: session.primaryObjectiveId,
        releasedClaimOrders,
        surfaceRolesByOrder,
        preloadedSessionContent: content,
        blueprint,
      })
      const statusAllowsEligibility = !['blocked', 'ended', 'replaced'].includes(activity.status)
      return {
        kind: 'factual' as const,
        activityId: activity.activityId,
        eligibility: historical
          ? 'historical' as const
          : phaseDClaims.integrityState === 'accepted' && statusAllowsEligibility
            ? 'eligible' as const
            : 'blocked' as const,
        readOnly: historical,
        integrityState: phaseDClaims.integrityState,
        claims: phaseDClaims.claims.map(claim => ({
          claimId: claim.claimId,
          claimText: claim.integrityState === 'accepted' ? claim.claimText : null,
          claimStatus: claim.claimStatus,
          integrityState: claim.integrityState,
          source: {
            origin: claim.source.origin,
            sourceSnapshotId: claim.source.sourceSnapshotId,
            sourceSnapshotRevision: claim.source.sourceSnapshotRevision,
            sourceRecordRevision: claim.source.sourceRecordRevision,
            locator: claim.integrityState === 'accepted' ? sanitizePublicSourceLocator(claim.source.locator ?? undefined) ?? null : null,
          },
          order: claim.order,
          provenanceTier: claim.provenanceTier,
          evidenceGroup: claim.evidenceGroup,
          targetObjectiveId: claim.targetObjectiveId,
          surfaceRoles: claim.surfaceRoles,
        })),
      }
    }
  }

  if (!activity.sessionContentId
    || activity.generationInputs.sessionContentRevision === null
    || activity.evidenceReferences.length < 1
    || activity.evidenceReferences.length > 16) {
    return {
      kind: 'factual' as const,
      activityId: activity.activityId,
      eligibility: historical ? 'historical' as const : 'blocked' as const,
      readOnly: historical,
      integrityState: 'insufficient' as const,
      claims: [],
    }
  }

  const observedOwner = owner ?? observedLearnOwner(ctx, userId)
  const evidenceAuditPending = isOwnerDownstreamAuditPending(observedOwner)
  let evidenceVoidId = activity.learningVoidId ?? thread.learningVoidId
  const evidenceUnmarkedNonFolder = preloadedContent !== null
    && !hasStoredDownstreamLessonProvenance(preloadedContent)
    && preloadedContent.publicSourceAuditStatus !== 'folder_only'
  let evidenceBlueprint = preloadedContent?.blueprintRevisionId
    && HAS_PHASE_G_CAPABILITIES
    && evidenceUnmarkedNonFolder
    ? await ctx.db.get(preloadedContent.blueprintRevisionId)
    : null
  if (
    evidenceAuditPending
    && !evidenceVoidId
    && !evidenceBlueprint
    && preloadedContent?.blueprintRevisionId
    && evidenceUnmarkedNonFolder
  ) {
    evidenceBlueprint = await ctx.db.get(preloadedContent.blueprintRevisionId)
    evidenceVoidId = evidenceBlueprint?.learningVoidId
  }
  const evidenceLearningVoid = evidenceAuditPending && evidenceUnmarkedNonFolder && evidenceVoidId
    ? await ctx.db.get(evidenceVoidId)
    : undefined
  if (
    !evidenceBlueprint
    && preloadedContent?.blueprintRevisionId
    && isVoidDownstreamAuditPending(evidenceLearningVoid)
    && evidenceUnmarkedNonFolder
  ) {
    evidenceBlueprint = await ctx.db.get(preloadedContent.blueprintRevisionId)
  }
  if (
    preloadedContent
    && (
      (evidenceVoidId
        && isContentPublicSourceAuthorityRequired(preloadedContent, evidenceBlueprint, evidenceLearningVoid)
        && !(await verifySessionContentPublicSourcesLive(ctx, userId, preloadedContent, evidenceVoidId, {
          blueprint: evidenceBlueprint,
          learningVoid: evidenceLearningVoid,
        })).ok)
      || (evidenceAuditPending && evidenceUnmarkedNonFolder && (!evidenceVoidId || !evidenceLearningVoid))
    )
  ) {
    return blockedResult('unavailable')
  }
  const { claims, integrityState } = await loadAdaptiveClaimProjection(ctx, {
    userId,
    historical,
    ...(evidenceVoidId ? { learningVoidId: evidenceVoidId } : {}),
    ...(evidenceLearningVoid !== undefined ? { learningVoid: evidenceLearningVoid } : {}),
    ...(observedOwner !== undefined ? { owner: observedOwner } : {}),
    sessionContentId: activity.sessionContentId,
    sessionContentRevision: activity.generationInputs.sessionContentRevision,
    evidenceReferences: activity.evidenceReferences,
    preloadedSessionContent: preloadedContent,
    ...(evidenceBlueprint ? { blueprint: evidenceBlueprint } : {}),
  })
  const legacyClaimEchoTexts = claims.flatMap(claim =>
    claim.claimText ? [{ label: `claim:${claim.claimId}`, text: claim.claimText }] : [],
  )
  if (legacyClaimEchoTexts.length > 0) {
    const rubricsToCheck: unknown[] = []
    if (preloadedContent?.assessmentRubricSnapshot !== undefined) {
      rubricsToCheck.push(preloadedContent.assessmentRubricSnapshot)
    }
    else {
      const fallbackObjectiveId = preloadedContent?.objectiveId ?? activity.objectiveId
      if (fallbackObjectiveId) {
        const fallbackObjective = await ctx.db.get(fallbackObjectiveId)
        if (fallbackObjective && fallbackObjective.userId === userId && fallbackObjective.assessmentContract !== undefined) {
          rubricsToCheck.push(fallbackObjective.assessmentContract)
        }
      }
    }
    if (detectPrivateRubricEcho({
      rubrics: rubricsToCheck,
      texts: legacyClaimEchoTexts,
    }).leaked) {
      return blockedResult('unavailable')
    }
  }
  const statusAllowsEligibility = !['blocked', 'ended', 'replaced'].includes(activity.status)
  if (sourceState !== 'ready') {
    const sourceIntegrity: AdaptiveEvidenceIntegrityState = sourceState === 'invalidated' ? 'deleted'
      : sourceState === 'stale' || sourceState === 'unavailable' ? sourceState
        : sourceState === 'blocked' && integrityState !== 'accepted' ? integrityState : 'insufficient'
    const locatorUnavailable = sourceIntegrity === 'deleted' || sourceIntegrity === 'unavailable' || sourceIntegrity === 'insufficient'
    return {
      kind: 'factual' as const, activityId: activity.activityId, eligibility: historical ? 'historical' as const : 'blocked' as const,
      readOnly: historical, integrityState: sourceIntegrity,
      claims: !LEARN_MEASUREMENT_CAPABILITIES.responses ? claims.map(claim => ({ ...claim, integrityState: sourceIntegrity, claimStatus: 'unknown' as const, source: { ...claim.source, locator: locatorUnavailable ? null : claim.source.locator } })) : claims.map(claim => ({ claimId: claim.claimId, claimText: null,
        integrityState: sourceIntegrity, claimStatus: 'unknown' as const,
        source: { origin: claim.source.origin, sourceSnapshotId: claim.source.sourceSnapshotId,
          sourceSnapshotRevision: claim.source.sourceSnapshotRevision, sourceRecordRevision: claim.source.sourceRecordRevision,
          locator: locatorUnavailable ? null : sanitizePublicSourceLocator(claim.source.locator ?? undefined) ?? null } })),
    }
  }

  return {
    kind: 'factual' as const,
    activityId: activity.activityId,
    eligibility: historical
      ? 'historical' as const
      : integrityState === 'accepted' && statusAllowsEligibility
        ? 'eligible' as const
        : 'blocked' as const,
    readOnly: historical,
    integrityState,
    claims: !LEARN_MEASUREMENT_CAPABILITIES.responses ? claims : claims.map(claim => ({ claimId: claim.claimId,
      claimText: claim.integrityState === 'accepted' ? claim.claimText : null, claimStatus: claim.claimStatus, integrityState: claim.integrityState,
      source: { origin: claim.source.origin, sourceSnapshotId: claim.source.sourceSnapshotId,
        sourceSnapshotRevision: claim.source.sourceSnapshotRevision, sourceRecordRevision: claim.source.sourceRecordRevision,
        locator: claim.integrityState === 'accepted' ? sanitizePublicSourceLocator(claim.source.locator ?? undefined) ?? null : null } })),
  }
}

// The drawer reads this same owner-scoped projection with an explicit thread
// boundary. No raw evidence records or private locators cross the client seam.
const getThreadActivityEvidenceRead = defineTeachingRead({
  name: 'learnAdaptiveEvidence.getThreadActivityEvidence',
  scope: async (ctx, userId, args) => {
    const activity = await ctx.db.query('learningThreadActivities').withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', args.activityId)).unique()
    return activity?.threadId === args.threadId ? await teachingReadScope(ctx, userId, [{ kind: 'activity', id: activity._id }]) : null
  },

  args: { threadId: v.id('learningThreads'), activityId: v.string() },
  returns: v.union(v.object({ ...evidenceFields, ownerId: v.id('users'), threadId: v.id('learningThreads') }), v.null()),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    const owner = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!owner || observeRootTeachingAccount(owner) === 'invalid') return null
    const projection = await readActivityEvidence(ctx, userId, args.activityId, args.threadId, owner)
    return projection ? { ...projection, ownerId: owner._id, threadId: args.threadId } : null
  },

}, { hasContent: value => Boolean(value?.claims.some(row=>row.claimText)) })
export const getThreadActivityEvidence = query(getThreadActivityEvidenceRead.query)
export const getThreadActivityEvidenceDelivery = mutation(getThreadActivityEvidenceRead.delivery)

export const getActivityEvidence = internalQuery({
  args: { activityId: v.string() },
  returns: v.union(v.object(evidenceFields), v.null()),
  handler: async (ctx, args) => {
    const userId = await requireAdaptiveQueryAccess(ctx)
    return await readActivityEvidence(ctx, userId, args.activityId)
  },
})
