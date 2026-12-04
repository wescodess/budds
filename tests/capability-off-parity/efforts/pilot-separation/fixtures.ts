import { api } from '../../../../convex/_generated/api'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'

export const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|ordinary-learner' }
export const userId = learner.tokenIdentifier

export function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

export async function ordinaryUser(t: Backend) {
  await t.withIdentity(learner).mutation(api.users.upsertUser, {})
}

export async function ordinarySpace(t: Backend) {
  await ordinaryUser(t)
  return await t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Ordinary folder', documentCount: 1 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Ordinary Void', status: 'draft',
      revision: 1, createdAt: CLOCK, updatedAt: CLOCK })
    const documentId = await ctx.db.insert('documents', { userId, folderId, filename: 'notes.txt', status: 'success', fileSize: 12 })
    return { folderId, learningVoidId, documentId }
  })
}
