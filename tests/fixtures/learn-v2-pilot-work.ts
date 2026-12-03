import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'

export async function seedParityPilotWork(ctx: MutationCtx, userId: string, templateId: Id<'learnAssessmentOpportunities'>,
  open: boolean, existingMarkerId?: Id<'learnPilotFolderTombstones'>, templateOwner = userId) {
  const now = Date.now()
  const template = await ctx.db.get(templateId)
  if (template?.userId !== templateOwner) throw new Error('Missing check fixture')
  let marker = existingMarkerId ? await ctx.db.get(existingMarkerId) : null
  if (!marker) {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Separate pilot', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, pilotScoped: true,
      title: 'Separate pilot', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId, creationKey: 'parity-pilot-work' })
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { hasPilotAuthority: true })
    for (const [table, rowId] of [['folders', folderId], ['learningVoids', learningVoidId]] as const)
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
    marker = await ctx.db.get(markerId)
  }
  if (!marker?.learningVoidId || marker.userId !== userId) throw new Error('Missing pilot scope fixture')
  const { _id, _creationTime, ...fields } = template
  const rowId = await ctx.db.insert('learnAssessmentOpportunities', { ...fields, userId, learningVoidId: marker.learningVoidId,
    pilotScoped: true, phase: open ? 'ready' : 'cancelled', operationalEligibility: open ? 'eligible' : 'blocked', delayedCheckId: 'parity-pilot-work',
    deliveryGrantId: undefined, submissionId: undefined, openAt: now - 1, closeAt: now + 60000 })
  await ctx.db.insert('learnPilotRetirementRows', { markerId: marker._id, table: 'learnAssessmentOpportunities', rowId, deleted: false })
}
