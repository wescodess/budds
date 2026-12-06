import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import { closePilotCheckForSeparation } from './lib/learnV2MeasurementDueWork'
import { pilotInternalMutation as internalMutation, pilotInternalQuery as internalQuery, pilotQuery as query } from './lib/pilotSpaceFunctions'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { hasLearnV2Access, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { renderEqualGroupsSession } from './lib/learnV2EqualGroupsPack'
import { assertInternalPilotGenerationAllowed, assertPilotGenerationAllowed, forgetOwnerPilotMarker, isRetiringPilot, matchesPilotTargets, ownerPilotMarker, PILOT_SPACE_TITLE, pilotMarkerForOwner, pilotMarkerForTargets, pilotTargets, readPilotSpace, registerPilotMember, revokePilotEvidence } from './lib/learnV2PilotBoundary'
import { PILOT_GENERATION_OFF, PILOT_OWNER_LIMIT } from '../shared/learn-v2-pilot-space'
import { requireMeasurementCapability } from './lib/learnV2MeasurementItems'
import { LearnAccessError } from '../shared/learn-v2-errors'
import { helpReference } from './lib/learnV2HelpContract'
import { writePilotCanvasManifest } from './lib/learnV2PilotCanvasManifest'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { assertLegacyRouteTeachingTargetsAllowed } from './lib/learnV2TeachingRouteGuard'

const routeTarget = v.object({ table: v.string(), id: v.string() })

export const assertActionTarget = internalQuery({
  args: { targets: v.array(routeTarget), ownerId: v.optional(v.string()), internalCall: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    if (args.internalCall) await assertInternalPilotGenerationAllowed(ctx, args.targets, args.ownerId)
    else await assertPilotGenerationAllowed(ctx, args.targets)
    return null
  },
})

export const assertRouteTarget = query({
  args: { references: v.array(helpReference), targets: v.optional(v.array(routeTarget)) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new LearnAccessError('Unauthenticated')
    const targets = [...args.references.flatMap(reference => [...pilotTargets(helpReference, reference)]), ...(args.targets ?? [])]
    const marker = await pilotMarkerForTargets(ctx, identity.tokenIdentifier, targets, { routeScope: true })
    if (marker && await matchesPilotTargets(ctx, marker, targets)) throw new ConvexError({ code: PILOT_GENERATION_OFF })
    if (HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
      await assertLegacyRouteTeachingTargetsAllowed(ctx, identity.tokenIdentifier, args.references, args.targets ?? [])
    }
    return null
  },
})

export const get = query({
  args: { learningVoidId: v.id('learningVoids') },
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    const pilot = await readPilotSpace(ctx, userId, args.learningVoidId)
    if (!pilot) return null
    return { learningVoidId: pilot.space._id, folderId: pilot.folder._id, objectiveId: pilot.objectiveId,
      title: PILOT_SPACE_TITLE, reasonCode: PILOT_GENERATION_OFF, offlineReplay: false as const }
  },
})

export const create = internalMutation({
  args: { tokenIdentifier: v.string(), idempotencyKey: v.string() },
  handler: async (ctx, { tokenIdentifier: userId, idempotencyKey }) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return null
    if (!await hasLearnV2Access(ctx, userId)) return null
    await requireMeasurementCapability(ctx, userId)
    if (!/^[a-zA-Z0-9_-]{8,128}$/u.test(idempotencyKey)) throw new Error('Pilot space unavailable')
    const existing = await ownerPilotMarker(ctx, userId)
    if (existing) {
      if (existing.retirement || existing.creationKey !== idempotencyKey) throw new ConvexError({ code: PILOT_OWNER_LIMIT })
      return existing.learningVoidId ? (await readPilotSpace(ctx, userId, existing.learningVoidId))?.space._id ?? null : null
    }
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', { userId, name: PILOT_SPACE_TITLE, documentCount: 0, updatedAt: now })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: PILOT_SPACE_TITLE,
      pilotScoped: true, pilotCatalogRevision: 0, status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, learningVoidId, blueprintId,
      revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Equal Groups', depth: 'working',
      assessmentContract: renderEqualGroupsSession('unused').assessmentRubric })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId, objectiveId,
      creationKey: idempotencyKey, provisionedOnly: true })
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!user) throw new Error('Pilot owner unavailable')
    await ctx.db.patch(user._id, { hasPilotAuthority: true, pilotLearningVoidId: learningVoidId })
    forgetOwnerPilotMarker(ctx, userId)
    const scope = { markerId, userId }
    await registerPilotMember(ctx, scope, 'folders', folderId)
    await registerPilotMember(ctx, scope, 'learningVoids', learningVoidId)
    await registerPilotMember(ctx, scope, 'learnBlueprints', blueprintId)
    await registerPilotMember(ctx, scope, 'learnBlueprintRevisions', blueprintRevisionId)
    await registerPilotMember(ctx, scope, 'learnObjectives', objectiveId)
    return learningVoidId
  },
})

export const publishCanvasManifest = internalMutation({
  args: { learningVoidId: v.id('learningVoids') },
  handler: async (ctx, { learningVoidId }) => {
    const space = await ctx.db.get(learningVoidId)
    return space?.pilotScoped ? await writePilotCanvasManifest(ctx, { userId: space.userId, learningVoidId }) : null
  },
})

export const withdrawProof = internalMutation({
  args: { proofId: v.id('learnSeparationProofs') },
  handler: async (ctx, args) => {
    const proof = await ctx.db.get(args.proofId)
    if (!proof) return
    const marker = await pilotMarkerForOwner(ctx, proof.userId, { learningVoidId: proof.pilotSpaceId })
    if (!marker || marker.retirement || proof.withdrawnAt !== undefined) return
    await revokePilotEvidence(ctx, marker, proof)
  },
})

export const closeWithdrawnChecks = internalMutation({
  args: { proofId: v.optional(v.id('learnSeparationProofs')), markerId: v.optional(v.id('learnPilotFolderTombstones')) },
  handler: async (ctx, args) => {
    if (Boolean(args.proofId) === Boolean(args.markerId)) throw new Error('Pilot withdrawal needs one scope')
    const proof = args.proofId ? await ctx.db.get(args.proofId) : null
    const marker = args.markerId ? await ctx.db.get(args.markerId)
      : proof?.withdrawnAt !== undefined && proof?.withdrawal ? await pilotMarkerForOwner(ctx, proof.userId, { learningVoidId: proof.pilotSpaceId }) : null
    const work = proof ? proof.withdrawal : marker?.evidenceWithdrawal
    const effectiveAt = marker?.evidenceWithdrawnAt ?? proof?.withdrawnAt
    const userId = marker?.userId
    const learningVoidId = marker?.learningVoidId ?? proof?.pilotSpaceId
    if (!marker || !userId || !learningVoidId || marker.retirement || !work || effectiveAt === undefined) return
    const page = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', learningVoidId)).paginate({ cursor: work.cursor, numItems: 4 })
    for (const row of page.page) {
      if (row.assessmentPins.kind !== 'measurement' || !row.assignmentId) continue
      const assignment = await ctx.db.get(row.assignmentId)
      if (assignment?.status === 'admitted' && assignment.userId === userId
        && assignment.learningVoidId === learningVoidId) await closePilotCheckForSeparation(ctx, assignment, row, effectiveAt)
    }
    const next = page.isDone ? undefined : { cursor: page.continueCursor, updatedAt: Date.now() }
    if (proof) await ctx.db.patch(proof._id, { withdrawal: next })
    else await ctx.db.patch(marker._id, { evidenceWithdrawal: next })
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.learnV2PilotSpaces.closeWithdrawnChecks, args)
  },
})

export const resumeStaleWithdrawals = internalMutation({
  args: {},
  handler: async (ctx) => {
    const stale = await ctx.db.query('learnSeparationProofs').withIndex('by_withdrawal_updatedAt', q =>
      q.gt('withdrawal.updatedAt', undefined).lt('withdrawal.updatedAt', Date.now() - 5 * 60_000)).take(16)
    for (const row of stale) if (!await isRetiringPilot(ctx, { learningVoidId: row.pilotSpaceId }, row.userId))
      await ctx.scheduler.runAfter(0, internal.learnV2PilotSpaces.closeWithdrawnChecks, { proofId: row._id })
    const scopes = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_evidenceWithdrawal_updatedAt', q =>
      q.gt('evidenceWithdrawal.updatedAt', undefined).lt('evidenceWithdrawal.updatedAt', Date.now() - 5 * 60_000)).take(16)
    for (const marker of scopes) if (!marker.retirement)
      await ctx.scheduler.runAfter(0, internal.learnV2PilotSpaces.closeWithdrawnChecks, { markerId: marker._id })
  },
})
