import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import type { TestConvex } from 'convex-test'
import { expect } from 'vitest'
import { internal } from '../../convex/_generated/api'
import type schema from '../../convex/schema'

export type OrdinaryPilotCost = { ranges: number, rows: number, writes: number }

export function expectIdlePilotParity(name: string, ordinary: OrdinaryPilotCost, idle: OrdinaryPilotCost) {
  expect.soft(idle.ranges, `${name} idle pilot ranges`).toBeLessThanOrEqual(ordinary.ranges + 1)
  expect.soft(idle.rows, `${name} idle pilot documents`).toBe(ordinary.rows)
  expect(idle.writes, `${name} idle pilot writes`).toBe(ordinary.writes)
}

export async function provisionParityPilot(t: TestConvex<typeof schema>, userId: string,
  catalogId: Id<'learnAssessmentCatalogs'>, flags: { responses: boolean, enrollment: boolean }) {
  const { responses, enrollment } = flags
  const { original } = await t.run(async ctx => {
    const catalog = await ctx.db.get(catalogId)
    if (!catalog || catalog.userId !== userId) throw new Error('Missing ordinary parity catalog')
    await ctx.db.patch(catalogId, { measurementCapability: { enabled: true } })
    return { original: catalog.measurementCapability }
  })
  flags.responses = true
  flags.enrollment = true
  try {
    const spaceId = await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId,
      idempotencyKey: 'idle-parity-pilot' })
    if (!spaceId) throw new Error('Could not provision the idle parity pilot')
    return spaceId
  } finally {
    await t.run(ctx => ctx.db.patch(catalogId, { measurementCapability: original }))
    flags.responses = responses
    flags.enrollment = enrollment
  }
}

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
