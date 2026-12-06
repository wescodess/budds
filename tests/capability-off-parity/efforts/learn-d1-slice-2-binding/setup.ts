import { api } from '../../../../convex/_generated/api'
import { privacyDigest } from '../../../../convex/lib/learnV2ResponsePrivacy'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'

const identity = {
  name: 'Ordinary learner',
  tokenIdentifier: 'https://fixture.invalid|d1-slice-2-learner',
}

async function bindAttemptArgs(t: Backend): Promise<Input> {
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
  return {
    args: {
      tokenIdentifier: identity.tokenIdentifier,
      arm: 'treatment',
      epochId: 'd1.unapproved.v1',
      digest: `sha256:${'a'.repeat(64)}`,
    },
  }
}

async function seedPilotRoots(t: Backend) {
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Pilot Void',
      pilotScoped: true,
      status: 'draft',
      revision: 1,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: identity.name,
      hasPilotAuthority: true,
      hasPilotContentIds: true,
      pilotLearningVoidId: learningVoidId,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      pilotScoped: true,
      revision: 1,
      createdAt: CLOCK,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      learningVoidId,
      blueprintId,
      pilotScoped: true,
      revision: 1,
      recordRevision: 1,
      status: 'draft',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      pilotScoped: true,
      order: 0,
      title: 'Equal Groups',
      depth: 'working',
    })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', {
      userId,
      folderId,
      learningVoidId,
      objectiveId,
      creationKey: 'd1-slice-2-pilot-root',
    })
    for (const [table, rowId] of [
      ['folders', folderId],
      ['learningVoids', learningVoidId],
      ['learnBlueprints', blueprintId],
      ['learnBlueprintRevisions', blueprintRevisionId],
      ['learnObjectives', objectiveId],
    ] as const) {
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
      await ctx.db.insert('learnPilotContentIds', { userId, rowId })
    }
    return { folderId, learningVoidId, markerId }
  })
}

async function clearFrontierInput(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.insert('learnPilotInventoryFrontiers', {
      markerId,
      walkId: 'd1-slice-2-walk',
      depth: 0,
      data: '{}',
      expiresAt: CLOCK + 86_400_000,
    })
  })
  return { args: { markerId, walkId: 'd1-slice-2-walk' } }
}

async function inventoryPageInput(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  const walk = { id: 'd1-slice-2-inventory-walk', expiresAt: CLOCK + 86_400_000 }
  const cursor = { markerId, tableIndex: 0, pageCursor: null, walk }
  const nextDigest = await privacyDigest(cursor)
  await t.run(async (ctx) => {
    await ctx.db.insert('learnPilotInventoryFrontiers', {
      markerId,
      walkId: walk.id,
      depth: 0,
      expiresAt: walk.expiresAt,
      data: JSON.stringify({
        request: 'prior-page-request',
        next: nextDigest,
        page: {
          markerId,
          table: 'attemptAnswers',
          tableIndex: 0,
          tableCount: 1,
          rowsChecked: 0,
          unresolvedRows: 0,
          matches: {
            classicOrForeignRows: 0,
            chatSources: 0,
            contributionSources: 0,
            cleanupReferences: 0,
            savedScopes: 0,
            extraObjectives: 0,
          },
          next: null,
        },
      }),
    })
  })
  return { args: { markerId, tableIndex: 0, cursor } }
}

async function runBatchInput(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.patch(markerId, {
      retirement: { phase: 'discover', table: 0, cursor: null, found: false },
      retirementUpdatedAt: CLOCK,
    })
  })
  return { args: { markerId, userId: identity.tokenIdentifier } }
}

async function resumeStaleInput(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.patch(markerId, {
      retirement: { phase: 'discover', table: 0, cursor: null, found: false },
      retirementUpdatedAt: CLOCK - 10 * 60_000,
    })
  })
  return {}
}

async function deleteVoidInput(t: Backend): Promise<Input> {
  const { learningVoidId } = await seedPilotRoots(t)
  return { identity, args: { learningVoidId } }
}

export const setup = {
  'bind-account-teaching-membership-off': bindAttemptArgs,
  'scheduled-bind-account-teaching-membership-off': bindAttemptArgs,
  'pilot-retirement-clear-frontier': clearFrontierInput,
  'scheduled-pilot-retirement-clear-frontier': clearFrontierInput,
  'pilot-retirement-inventory-page': inventoryPageInput,
  'scheduled-pilot-retirement-inventory-page': inventoryPageInput,
  'pilot-retirement-run-batch': runBatchInput,
  'scheduled-pilot-retirement-run-batch': runBatchInput,
  'pilot-retirement-resume-stale': resumeStaleInput,
  'scheduled-pilot-retirement-resume-stale': resumeStaleInput,
  'cron-pilot-retirement-resume-stale': resumeStaleInput,
  'pilot-retirement-delete-void': deleteVoidInput,
} satisfies Record<string, (t: Backend) => Promise<Input>>
