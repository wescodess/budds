/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|deep-link-owner', name: 'Deep Link Owner' }
const FOREIGN = { tokenIdentifier: 'https://auth.example.com|deep-link-foreign', name: 'Deep Link Foreign' }

const previousGate = process.env.LEARN_V2_ENABLED
afterEach(() => {
  if (previousGate === undefined) delete process.env.LEARN_V2_ENABLED
  else process.env.LEARN_V2_ENABLED = previousGate
})

async function setupDeepLinkFixture() {
  process.env.LEARN_V2_ENABLED = 'true'
  const t = convexTest(schema, modules)
  const asOwner = t.withIdentity(OWNER)
  const asForeign = t.withIdentity(FOREIGN)

  await asOwner.mutation(api.users.upsertUser, {})
  await asForeign.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER.tokenIdentifier, enabled: true })
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: FOREIGN.tokenIdentifier, enabled: true })
  await t.run(async (ctx) => {
    for (const tokenIdentifier of [OWNER.tokenIdentifier, FOREIGN.tokenIdentifier]) {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
    }
  })

  const ownerFolderId = await asOwner.mutation(api.folders.createFolder, { name: 'Owner Folder' })
  const foreignFolderId = await asForeign.mutation(api.folders.createFolder, { name: 'Foreign Folder' })

  const ownedVoid = (await asOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId: ownerFolderId,
    title: 'Owned Void',
    idempotencyKey: 'seed-1',
  }))!
  const foreignVoid = (await asForeign.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId: foreignFolderId,
    title: 'Foreign Secret Void',
    idempotencyKey: 'seed-2',
  }))!
  const deletedVoid = (await asOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId: ownerFolderId,
    title: 'Deleted Void',
    idempotencyKey: 'seed-3',
  }))!

  const now = Date.now()
  let v1CourseId!: Id<'courses'>
  let ownedThreadId!: Id<'learningThreads'>
  let foreignThreadId!: Id<'learningThreads'>
  let missingThreadId!: Id<'learningThreads'>
  let missingSessionId!: Id<'studySessions'>

  await t.run(async (ctx) => {
    await ctx.db.delete(deletedVoid._id)

    v1CourseId = await ctx.db.insert('courses', {
      userId: OWNER.tokenIdentifier,
      folderId: ownerFolderId,
      title: 'Legacy V1 Course',
      status: 'ready',
      sourceType: 'folder',
      sourceConfidence: { docCount: 1, webPercent: 0 },
      pace: 'steady',
      outlineSections: [],
      completedSectionCount: 0,
      totalSectionCount: 1,
      webSearchEnabled: false,
      createdAt: now,
      updatedAt: now,
    })

    ownedThreadId = await ctx.db.insert('learningThreads', {
      userId: OWNER.tokenIdentifier,
      authorityKind: 'standalone',
      lifecycle: 'active',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      originalNeed: 'Explain wave interference',
      outcome: 'Explain wave interference',
      evidenceState: 'none',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    foreignThreadId = await ctx.db.insert('learningThreads', {
      userId: FOREIGN.tokenIdentifier,
      authorityKind: 'standalone',
      lifecycle: 'active',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      originalNeed: 'Secret foreign thread',
      outcome: 'Secret foreign thread',
      evidenceState: 'none',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const deletedThreadId = await ctx.db.insert('learningThreads', {
      userId: OWNER.tokenIdentifier,
      authorityKind: 'standalone',
      lifecycle: 'active',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      originalNeed: 'Deleted thread',
      outcome: 'Deleted thread',
      evidenceState: 'none',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.delete(deletedThreadId)
    missingThreadId = deletedThreadId

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ownedVoid._id,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: ownedVoid._id,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      sourcePolicy: 'folder_only',
      createdAt: now,
      updatedAt: now,
    })
    const milestoneId = await ctx.db.insert('learnMilestones', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: blueprintRevId,
      stableKey: 'm1',
      order: 0,
      title: 'M1',
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: blueprintRevId,
      stableKey: 'o1',
      milestoneId,
      order: 0,
      title: 'O1',
      capability: 'Cap 1',
      estimatedMinutes: 15,
      coverage: 'strong',
      assessmentContract: {
        version: 'learn-v2.assessment.v1',
        kind: 'machine_checkable',
        responseFormat: 'short_text',
        instructions: 'Answer briefly.',
        passingScorePercent: 80,
        criteria: [{ key: 'c1', description: 'Correct.', weightPercent: 100 }],
      },
    })
    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: ownedVoid._id,
      revision: 1,
      createdAt: now,
    })
    const planRevId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: ownedVoid._id,
      blueprintRevisionId: blueprintRevId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      feasibility: 'feasible',
      inputSnapshot: '{}',
      resultSnapshot: '{"status":"feasible"}',
      createdAt: now,
      updatedAt: now,
    })
    const deletedSessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: planRevId,
      primaryObjectiveId: objectiveId,
      placementKind: 'learning',
      status: 'ready',
      revision: 1,
      scheduledStartAt: now,
      scheduledEndAt: now + 900_000,
      timezone: 'UTC',
    })
    await ctx.db.delete(deletedSessionId)
    missingSessionId = deletedSessionId
  })

  return {
    asOwner,
    ownedVoidId: ownedVoid._id,
    foreignVoidId: foreignVoid._id,
    missingVoidId: deletedVoid._id,
    v1CourseId,
    ownedThreadId,
    foreignThreadId,
    missingThreadId,
    missingSessionId,
  }
}

describe('Learn deep-link Convex query boundaries normalize untrusted URL IDs', () => {
  test('learnV2Journey.getMission returns null instead of throwing for V1 course, wrong-table, malformed, missing, and foreign IDs', async () => {
    const f = await setupDeepLinkFixture()

    const owned = await f.asOwner.query(api.learnV2Journey.getMission, { learningVoidId: f.ownedVoidId })
    expect(owned?.learningVoid._id).toBe(f.ownedVoidId)

    for (const badId of [f.v1CourseId, f.ownedThreadId, 'not-a-convex-id', '', '   ', f.missingVoidId, f.foreignVoidId]) {
      const result = await f.asOwner.query(api.learnV2Journey.getMission, { learningVoidId: badId })
      expect(result).toBeNull()
    }
  })

  test('learnV2Journey.getSessionCandidate returns null instead of throwing for V1 course, wrong-table, malformed, missing, and foreign IDs', async () => {
    const f = await setupDeepLinkFixture()

    const badPairs: Array<[string, string]> = [
      [f.v1CourseId, f.v1CourseId],
      [f.ownedVoidId, f.v1CourseId],
      [f.ownedVoidId, f.ownedVoidId],
      [f.ownedThreadId, f.ownedThreadId],
      ['not-a-void-id', 'not-a-session-id'],
      [f.ownedVoidId, '   '],
      [f.ownedVoidId, f.missingSessionId],
      [f.foreignVoidId, f.missingSessionId],
    ]

    for (const [learningVoidId, studySessionId] of badPairs) {
      const result = await f.asOwner.query(api.learnV2Journey.getSessionCandidate, { learningVoidId, studySessionId })
      expect(result).toBeNull()
    }
  })

  test('learnAdaptive.getThread returns null instead of throwing for V1 course, wrong-table, malformed, missing, and foreign IDs', async () => {
    const f = await setupDeepLinkFixture()

    const owned = await f.asOwner.query(api.learnAdaptive.getThread, { threadId: f.ownedThreadId })
    expect(owned?.thread.id).toBe(f.ownedThreadId)

    for (const badId of [f.v1CourseId, f.ownedVoidId, 'malformed-thread-id', '', '   ', f.missingThreadId, f.foreignThreadId]) {
      const result = await f.asOwner.query(api.learnAdaptive.getThread, { threadId: badId })
      expect(result).toBeNull()
    }
  })
})
