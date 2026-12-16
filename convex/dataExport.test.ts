/// <reference types="vite/client" />
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { defineSchema } from 'convex/server'
import { ConvexError, type GenericValidator } from 'convex/values'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { composeAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import { unwrapTeachingMutationResult } from '../shared/learn-v2-teaching-mutation'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { PERSONAL_EXPORT_COLLECTIONS, PHASE_G_EXPORT_FLAGS } from './lib/learnV2PersonalExportCollections'
import { HAS_PHASE_G_CAPABILITIES, LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import { projectFolderlessSourceForOwnerExport, projectFolderlessVoidForOwnerExport } from './learnPhaseGEmptyKb'
import { withholdsMeasurementExport } from './lib/learnV2MeasurementExport'
import { PERSONAL_RESPONSE_COLLECTIONS, personalOwnerPage, personalResponsePage, usesOrdinaryExportPartition } from './lib/learnV2PersonalExportPage'
import { createResponsePrivacyReadContext } from './lib/learnV2PrivacyReadContext'
import * as pilotBoundary from './lib/learnV2PilotBoundary'

const modules = import.meta.glob('./**/*.ts')

beforeEach(() => {
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-export-cursor-secret')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|user_aaa',
  name: 'Alice',
  email: 'alice@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|user_bbb',
  name: 'Bob',
  email: 'bob@example.com',
}

function archiveProbeFields(validator: GenericValidator): string[] {
  if (validator.kind === 'union') return validator.members.flatMap(archiveProbeFields)
  return validator.kind === 'object' ? Object.keys(validator.fields) : []
}

test('every projected archive page applies scope to its stored rows', async () => {
  const t = convexTest({ schema: defineSchema(schema.tables, { schemaValidation: false }), modules, transactionLimits: true })
  const owner = t.withIdentity(USER_A)
  const userId = USER_A.tokenIdentifier
  const raw = await t.run(async ctx => {
    await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: USER_A.name,
      hasM5CreatorTrackRecords: true,
      ...(HAS_PHASE_G_CAPABILITIES ? { hasPhaseGSearchRecords: true } : {}),
    })
    const result: Record<string, { _id: string }> = {}
    for (const collection of PERSONAL_EXPORT_COLLECTIONS) {
      if (collection === 'documents' || withholdsMeasurementExport(collection) || (!HAS_PHASE_G_CAPABILITIES && Object.hasOwn(PHASE_G_EXPORT_FLAGS, collection))) continue
      const fields = Object.fromEntries(archiveProbeFields(schema.tables[collection].validator)
        .filter(key => key !== 'pilotScoped' && key !== 'pilotSpaceId').map(key => [key, null]))
      const id = await ctx.db.insert(collection, { ...fields, userId, phase: 'cancelled',
        ...(collection === 'learnResponseBodies' ? { submissionId: await ctx.db.insert('learnResponses', { userId } as never) } : {}) } as never)
      result[collection] = (await ctx.db.get(collection, id))!
    }
    return result
  })
  const authorizationId = await authorizeExport(owner)
  const selected = new Set<string>()
  const scope = vi.spyOn(pilotBoundary, 'personalArchiveRows').mockImplementation(async (_ctx, ownerId, collection, rows) => {
    expect(ownerId).toBe(userId)
    const stored = raw[collection]!
    expect(rows.find(row => row._id === stored._id), collection).toEqual(stored)
    selected.add(collection)
    return []
  })
  try {
    for (const collection of PERSONAL_EXPORT_COLLECTIONS) {
      if (!raw[collection]) continue
      const args = { authorizationId, paginationOpts: { cursor: null, numItems: 8 } }
      const result = collection === 'learnResponseCommandReceipts'
        ? await owner.mutation(api.dataExport.getResponseReceiptPage, args)
        : await owner.query(api.dataExport.getUserDataPage, { ...args, collection })
      expect(result.page, collection).toEqual([])
    }
    expect(selected).toEqual(new Set(Object.keys(raw)))
  }
  finally {
    scope.mockRestore()
  }
})

test('a partitioned archive split resumes on its issuing index', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity(USER_A)
  const userId = USER_A.tokenIdentifier
  const ordinaryFolderIds = await t.run(async ctx => {
    const pilotFolderId = await ctx.db.insert('folders', { userId, name: 'Pilot', documentCount: 0 })
    const pilotSpaceId = await ctx.db.insert('learningVoids', { userId, folderId: pilotFolderId, pilotScoped: true,
      title: 'Pilot', status: 'draft', revision: 1, createdAt: 0, updatedAt: 0 })
    await ctx.db.patch(pilotFolderId, { pilotSpaceId })
    const folders: Id<'folders'>[] = []
    for (let index = 0; index < 6; index++) {
      folders.push(await ctx.db.insert('folders', { userId, name: `Ordinary ${index}`, documentCount: 0 }))
    }
    return folders
  })
  const options = { cursor: null, numItems: 8, maximumRowsRead: 4 }
  const first = await t.query(ctx => personalOwnerPage(ctx, userId, 'folders', options, true))
  expect(first).toMatchObject({ pageStatus: 'SplitRequired', isDone: false })
  expect(first.page.map(row => row._id)).toEqual(ordinaryFolderIds.slice(0, 4))
  expect(pilotBoundary.pilotPartitionPage(first.splitCursor ?? null, false).partitioned).toBe(true)
  const resumed = await owner.query(api.dataExport.getUserDataPage, { collection: 'folders', authorizationId: await authorizeExport(owner),
    paginationOpts: { cursor: first.splitCursor!, numItems: 8 } })
  expect(resumed.page.map(row => row._id)).toEqual(ordinaryFolderIds.slice(2))
  expect(resumed.isDone).toBe(true)
})

test.each(PERSONAL_RESPONSE_COLLECTIONS)('%s projection preserves a split across a budget continuation', async collection => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity(USER_A)
  const userId = USER_A.tokenIdentifier
  const ids = await t.run(async ctx => {
    const f = await seedMeasurementStorage(ctx, userId)
    const attemptId = await ctx.db.insert('masteryAttempts', { userId, objectiveId: f.scope.objectiveId, attemptedAt: 0, idempotencyKey: 'split-attempt' })
    const templateId = { masteryAttempts: attemptId, learningThreadActivities: f.activityId,
      learnResponses: f.rows.learnResponses, learnResponseBodies: f.rows.learnResponseBodies }[collection]
    const { _id, _creationTime, ...fields } = (await ctx.db.get(collection, templateId))!
    const ids = [templateId]
    for (let index = 0; index < 5; index++) ids.push(await ctx.db.insert(collection, fields))
    return ids
  })
  const authorizationId = await authorizeExport(owner)
  const options = { cursor: null, numItems: 8, maximumRowsRead: 4 }
  const native = await t.query(ctx => personalOwnerPage(ctx, userId, collection, options))
  expect(native).toMatchObject({ pageStatus: 'SplitRequired', isDone: false, splitCursor: expect.any(String) })
  const split = { pageStatus: native.pageStatus, splitCursor: native.splitCursor }
  const projected = await t.query(ctx => personalResponsePage(ctx, userId, collection, options, async row => row._id))
  expect(projected).toEqual({ ...split, page: ids.slice(0, 4), isDone: false, continueCursor: native.continueCursor })

  const limited = await t.query(ctx => {
    const limit = usesOrdinaryExportPartition(collection, null) ? 2 : 3
    const readCtx = createResponsePrivacyReadContext(ctx, userId, limit).ctx
    return personalResponsePage(readCtx, userId, collection, options, async row => {
      await readCtx.db.get(row._id)
      return row._id
    }, false, authorizationId)
  })
  expect(limited).toMatchObject({ ...split, page: ids.slice(0, 1), isDone: false })
  const resume = (cursor: string) => owner.query(api.dataExport.getUserDataPage, { collection, authorizationId, paginationOpts: { cursor, numItems: 8 } })
  const pending = await resume(limited.continueCursor)
  expect(pending).toMatchObject({ ...split, isDone: false, continueCursor: native.continueCursor })
  expect(pending.page.map(row => row._id)).toEqual(ids.slice(1, 4))
  expect((await resume(pending.continueCursor)).page.map(row => row._id)).toEqual(ids.slice(4))
  expect((await resume(pending.splitCursor!)).page.map(row => row._id)).toEqual(ids.slice(2))
})

async function seedUser(
  t: ReturnType<typeof convexTest>,
  identity: typeof USER_A,
) {
  const asUser = t.withIdentity(identity)
  const folderId = await asUser.mutation(api.folders.createFolder, { name: `Folder for ${identity.name}` })

  const storageId = await t.run(async (ctx) => {
    return await ctx.storage.store(new Blob(['pdf-bytes'], { type: 'application/pdf' }))
  })

  const docId = await t.run(async (ctx) => {
    return await ctx.db.insert('documents', {
      userId: identity.tokenIdentifier,
      folderId,
      filename: `${identity.name}-file.pdf`,
      fileId: storageId,
      status: 'success',
      fileSize: 1024,
    })
  })

  const convoId = await asUser.mutation(api.conversations.createConversation, {
    folderId,
    title: `${identity.name} convo`,
  })

  await asUser.mutation(api.messages.appendMessage, {
    conversationId: convoId,
    role: 'user',
    content: `Hi from ${identity.name}`,
  })

  return { folderId, docId, convoId, asUser }
}

const TEST_EXPORT_COLLECTIONS = [
  'folders',
  'documents',
  'conversations',
  'messages',
  'quizzes',
  'quizQuestions',
  'quizAttempts',
  'quizAnswerAssessments',
  'flashcardSets',
  'flashcards',
  'flashcardRooms',
  'flashcardRoomCards',
  'flashcardRoomVersions',
  'flashcardVersionCards',
  'tasks',
  'reviewItems',
  'reviewSessions',
  'calendarConnections',
  'calendarEvents',
  'audioOverviews',
  'audioOverviewJobs',
] as const

type TestClient = ReturnType<ReturnType<typeof convexTest>['withIdentity']>
type TestExportCollection = typeof TEST_EXPORT_COLLECTIONS[number]
type ExportRow = Record<string, unknown>
type ExportPage = {
  page: ExportRow[]
  isDone: boolean
  continueCursor: string
}
type TestUserDataExport = {
  userId: string
  user: { name: string, email?: string } | null
  attemptAnswers: ExportRow[]
} & Record<TestExportCollection, ExportRow[]>

async function readAllPages(
  asUser: TestClient,
  collection: TestExportCollection,
): Promise<ExportRow[]> {
  const rows: ExportRow[] = []
  let cursor: string | null = null

  while (true) {
    // An explicit structural type prevents TypeScript from recursively expanding
    // every collection-specific branch of this polymorphic FunctionReference.
    const result: ExportPage = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser),
      collection,
      paginationOpts: { cursor, numItems: 1 },
    })
    rows.push(...result.page)
    if (result.isDone) return rows
    cursor = result.continueCursor
  }
}

async function collectUserDataForTest(asUser: TestClient): Promise<TestUserDataExport> {
  const metadata = await asUser.query(api.dataExport.getExportMetadata, {})
  const collections = {} as Record<TestExportCollection, ExportRow[]>

  for (const collection of TEST_EXPORT_COLLECTIONS) {
    collections[collection] = await readAllPages(asUser, collection)
  }

  const attemptAnswers: ExportRow[] = []
  for (const attempt of collections.quizAttempts ?? []) {
    let cursor: string | null = null
    while (true) {
      const result: ExportPage | null = await asUser.query(api.dataExport.getAttemptAnswersPage, { authorizationId: await authorizeExport(asUser),
        attemptId: attempt._id as Id<'quizAttempts'>,
        paginationOpts: { cursor, numItems: 1 },
      })
      if (!result) break
      attemptAnswers.push(...result.page)
      if (result.isDone) break
      cursor = result.continueCursor
    }
  }

  return { ...metadata, ...collections, attemptAnswers }
}

describe('dataExport paginated queries', () => {
  test('exports adaptive activity events in bounded owner-scoped cursor pages', async () => {
    const t = convexTest(schema, modules)
    const eventIds = await t.run(async (ctx) => {
      const insertForOwner = async (userId: string, suffix: string, count: number) => {
        const threadId = await ctx.db.insert('learningThreads', {
          userId, originalNeed: 'Review a concept.', intent: 'understand',
          availableTime: '15', authorityKind: 'standalone', sourceScope: { kind: 'none' },
          evidenceState: 'none', lifecycle: 'ready', revision: 1, createdAt: 1, updatedAt: 1,
        })
        const ids = []
        for (let index = 0; index < count; index++) {
          ids.push(await ctx.db.insert('learnActivityEvents', {
            userId, threadId, eventType: 'activity_eligible',
            eventVersion: 'activity_eligible.v1', taxonomyVersion: 'learn-adaptive.activity-events.v5',
            occurredAt: index + 1, sourceVersion: 'learn-adaptive.activity-plan.v1',
            contractVersion: 'learn-adaptive.activity-contract.v1',
            metadata: { activityClass: 'non_factual', boundaryOrdinal: index + 1, planRevision: 1 },
            dedupeKeyHash: `sha256:${suffix.repeat(64)}`,
          }))
        }
        return ids
      }
      return {
        owner: await insertForOwner(USER_A.tokenIdentifier, '1', 3),
        other: await insertForOwner(USER_B.tokenIdentifier, '2', 1),
      }
    })
    const owner = t.withIdentity(USER_A)
    const firstPage = await owner.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(owner),
      collection: 'learnActivityEvents', paginationOpts: { cursor: null, numItems: 2 },
    })

    expect(firstPage.page).toHaveLength(2)
    expect(firstPage.isDone).toBe(false)
    expect(firstPage.page.map(event => event._id)).toHaveLength(2)

    const secondPage = await owner.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(owner),
      collection: 'learnActivityEvents', paginationOpts: { cursor: firstPage.continueCursor, numItems: 2 },
    })
    expect(secondPage.page).toHaveLength(1)
    expect(secondPage.isDone).toBe(true)
    const returnedIds = [...firstPage.page, ...secondPage.page].map(event => event._id)
    expect(new Set(returnedIds).size).toBe(3)
    expect(returnedIds.sort()).toEqual(eventIds.owner.sort())
    const otherOwnerPage = await t.withIdentity(USER_B).query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(t.withIdentity(USER_B)),
      collection: 'learnActivityEvents', paginationOpts: { cursor: null, numItems: 2 },
    })
    expect(otherOwnerPage.page.map(event => event._id)).toEqual(eventIds.other)
    expect(otherOwnerPage.isDone).toBe(true)
  })

  test('exports an owner-only completed non-factual diagnostic response', async () => {
    const t = convexTest(schema, modules)
    const activityId = await t.run(async ctx => {
      const threadId = await ctx.db.insert('learningThreads', { userId: USER_A.tokenIdentifier, originalNeed: 'Check what I know.',
        intent: 'refresh', availableTime: '15', authorityKind: 'standalone', sourceScope: { kind: 'none' },
        evidenceState: 'none', lifecycle: 'active', revision: 3, createdAt: 1, updatedAt: 1 })
      const plan = await composeAdaptiveActivityPlan({ activityId: `diagnostic:${String(threadId)}`, threadId: String(threadId),
        boundaryOrdinal: 1, planRevision: 1, activityClass: 'non_factual', intent: 'refresh', objectiveId: null,
        purpose: 'Record a starting point.', reasonCode: 'standalone_diagnostic',
        primitiveSequence: [{ type: 'diagnostic_prompt', action: 'submit_response', props: { prompt: 'What do you know?', responseFormat: 'short_text', assistance: 'none' } }],
        requiredAction: { kind: 'submit_response', label: 'Save response' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'learner_response', responseFormat: 'short_text', passingScorePercent: null },
        accessibilityMetadata: { heading: 'Starting point', instructions: 'Answer the prompt.', focusTargetTestId: 'learn-primitive-diagnostic-prompt', liveRegionMode: 'polite' },
        pins: { learningVoidId: null, blueprintRevisionId: null, objectiveId: null, sessionContentId: null },
        evidenceReferences: [], generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: 2, routerVersion: 'learn-adaptive.preparing-diagnostic.v1', availableTime: '15', sourceState: 'none', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      })
      return await ctx.db.insert('learningThreadActivities', { userId: USER_A.tokenIdentifier, threadId,
        activityId: plan.activityId, boundaryOrdinal: plan.boundaryOrdinal, planRevision: plan.planRevision,
        activityClass: plan.activityClass, status: 'submitted', planVersion: plan.planVersion,
        replayVersion: plan.replayVersion, contractVersion: plan.contractVersion, rendererVersion: plan.rendererVersion,
        validationVersion: plan.validationVersion, sequenceValidationVersion: plan.sequenceValidationVersion,
        fallbackVersion: plan.fallbackVersion, intent: plan.intent, objectiveId: null, purpose: plan.purpose,
        reasonCode: plan.reasonCode, primitivePlan: plan.primitivePlan, requiredAction: plan.requiredAction,
        evaluationContract: plan.evaluationContract, fallback: plan.fallback, accessibilityMetadata: plan.accessibilityMetadata,
        learningVoidId: null, blueprintRevisionId: null, sessionContentId: null, evidenceReferences: [],
        generationInputs: plan.generationInputs, decisionInputs: plan.decisionInputs, replacesActivityId: null,
        canonicalInputSnapshot: plan.canonicalInputSnapshot, inputDigest: plan.inputDigest,
        submittedResponse: 'My saved diagnostic answer.', createdAt: 1, updatedAt: 1 })
    })
    const owner = await t.withIdentity(USER_A).query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(t.withIdentity(USER_A)), collection: 'learningThreadActivities', paginationOpts: { cursor: null, numItems: 8 } })
    expect(owner.page).toEqual([expect.objectContaining({ _id: activityId, diagnosticResponse: 'My saved diagnostic answer.' })])
    expect(owner.page[0]).toHaveProperty('submittedResponse')
    await t.run(ctx => ctx.db.patch(activityId, { status: 'replaced' }))
    const historical = await t.withIdentity(USER_A).query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(t.withIdentity(USER_A)), collection: 'learningThreadActivities', paginationOpts: { cursor: null, numItems: 8 } })
    expect(historical.page[0]).toMatchObject({ status: 'replaced', diagnosticResponse: 'My saved diagnostic answer.' })
    await t.run(async ctx => {
      const activity = (await ctx.db.get(activityId))!
      await ctx.db.patch(activityId, { decisionInputs: { ...activity.decisionInputs, routerVersion: 'learn-adaptive.other-router.v1' } })
    })
    const otherRouter = await t.withIdentity(USER_A).query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(t.withIdentity(USER_A)), collection: 'learningThreadActivities', paginationOpts: { cursor: null, numItems: 8 } })
    expect(otherRouter.page[0]).not.toHaveProperty('diagnosticResponse')
    const other = await t.withIdentity(USER_B).query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(t.withIdentity(USER_B)), collection: 'learningThreadActivities', paginationOpts: { cursor: null, numItems: 8 } })
    expect(other.page).toEqual([])
  })

  test('exports bounded Adaptive Learn plans without replay digests or authority identifiers', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const ids = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert('learningThreads', {
        userId: USER_A.tokenIdentifier,
        originalNeed: 'Shape a learning goal.',
        intent: 'explore',
        availableTime: '15',
        authorityKind: 'standalone',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'ready',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      })
      const plan = await composeAdaptiveActivityPlan({
        activityId: 'export-activity', threadId: String(threadId), boundaryOrdinal: 1, planRevision: 1, activityClass: 'non_factual', intent: 'explore', objectiveId: null,
        purpose: 'Clarify the learning goal.', reasonCode: 'goal_shaping',
        primitiveSequence: [{ type: 'diagnostic_prompt', action: 'submit_response', props: { prompt: 'What do you want to be able to do?', responseFormat: 'short_text', assistance: 'none' } }],
        requiredAction: { kind: 'submit_response', label: 'Continue' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'learner_response', responseFormat: 'short_text', passingScorePercent: null },
        accessibilityMetadata: { heading: 'Learning goal', instructions: 'Answer the prompt.', focusTargetTestId: 'learn-primitive-diagnostic-prompt', liveRegionMode: 'polite' },
        pins: { learningVoidId: null, blueprintRevisionId: null, objectiveId: null, sessionContentId: null }, evidenceReferences: [],
        generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '15', sourceState: 'none', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      })
      const activityId = await ctx.db.insert('learningThreadActivities', {
        userId: USER_A.tokenIdentifier, threadId, activityId: plan.activityId, boundaryOrdinal: plan.boundaryOrdinal, planRevision: plan.planRevision, activityClass: plan.activityClass, status: 'eligible',
        planVersion: plan.planVersion, replayVersion: plan.replayVersion, contractVersion: plan.contractVersion, rendererVersion: plan.rendererVersion, validationVersion: plan.validationVersion, sequenceValidationVersion: plan.sequenceValidationVersion, fallbackVersion: plan.fallbackVersion,
        intent: plan.intent, objectiveId: null, purpose: plan.purpose, reasonCode: plan.reasonCode, primitivePlan: plan.primitivePlan, requiredAction: plan.requiredAction, evaluationContract: plan.evaluationContract, fallback: plan.fallback, accessibilityMetadata: plan.accessibilityMetadata,
        learningVoidId: null, blueprintRevisionId: null, sessionContentId: null, evidenceReferences: [], generationInputs: plan.generationInputs, decisionInputs: plan.decisionInputs, replacesActivityId: null,
        canonicalInputSnapshot: plan.canonicalInputSnapshot, inputDigest: plan.inputDigest, createdAt: 1, updatedAt: 1,
      })
      const folderId = await ctx.db.insert('folders', { userId: USER_A.tokenIdentifier, name: 'Live export evidence', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId: USER_A.tokenIdentifier, folderId, title: 'Export evidence', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 })
      const sourceUrl = 'https://export-evidence.example/private-snapshot-id'
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: USER_A.tokenIdentifier, learningVoidId, origin: 'user_url', externalKey: 'private-snapshot-id', canonicalUrl: sourceUrl })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: USER_A.tokenIdentifier, learningVoidId, sourceIdentityId, revision: 1, recordRevision: 7,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: sourceUrl, contentHash: 'sha256:export-evidence-hash', createdAt: 1 })
      await ctx.db.insert('learnSourceExcerpts', { userId: USER_A.tokenIdentifier, sourceSnapshotId, rightsStatus: 'permitted', locator: 'page:1', excerpt: 'A supported explanation.' })
      await ctx.db.patch(activityId, {
        activityClass: 'factual',
        submittedResponse: 'private learner response',
        submittedConfidence: 4,
        primitivePlan: [{
          contractVersion: 'learn-adaptive.activity-contract.v1',
          rendererVersion: 'learn-adaptive.renderer.v1',
          type: 'cited_explanation',
          action: 'continue',
          props: { heading: 'Accepted source', explanation: 'A supported explanation.', sourceRefs: [String(sourceSnapshotId)] },
          testId: 'learn-primitive-cited-explanation',
        }],
        decisionInputs: { ...plan.decisionInputs, sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(sourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 7 }] },
      })
      const receiptId = await ctx.db.insert('learnActivityCommandReceipts', {
        userId: USER_A.tokenIdentifier, threadId, idempotencyKeyHash: `sha256:${'a'.repeat(64)}`,
        requestFingerprint: `sha256:${'b'.repeat(64)}`, commandName: 'endThread', targetRevision: 1,
        resultKind: 'ok', resultReference: '{"private":"command-result"}', errorReference: 'private-error',
        createdAt: 1, resultExpiresAt: 2, redactionStatus: 'pending',
      })
      const eventId = await ctx.db.insert('learnActivityEvents', {
        userId: USER_A.tokenIdentifier, threadId, activityId, eventType: 'activity_eligible', eventVersion: 'activity_eligible.v1', taxonomyVersion: 'learn-adaptive.activity-events.v1', occurredAt: 1,
        reasonCode: 'activity_plan_committed', outcomeCode: 'eligible', sourceVersion: 'learn-adaptive.activity-plan.v1', contractVersion: 'learn-adaptive.activity-contract.v1',
        metadata: { activityClass: 'factual', boundaryOrdinal: 1, planRevision: 1 }, dedupeKeyHash: `sha256:${'c'.repeat(64)}`,
      })
      const deletionJobId = await ctx.db.insert('learnAdaptiveThreadDeletionJobs', { userId: USER_A.tokenIdentifier, threadId, phase: 'children', status: 'queued', attempts: 0, createdAt: 1, updatedAt: 1 })
      return { threadId, activityId, eventId, receiptId, deletionJobId, sourceSnapshotId }
    })

    const threads = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learningThreads', paginationOpts: { cursor: null, numItems: 100 } })
    const activities = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learningThreadActivities', paginationOpts: { cursor: null, numItems: 100 } })
    const events = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnActivityEvents', paginationOpts: { cursor: null, numItems: 100 } })
    const receipts = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnActivityCommandReceipts', paginationOpts: { cursor: null, numItems: 100 } })
    const deletionJobs = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnAdaptiveThreadDeletionJobs', paginationOpts: { cursor: null, numItems: 100 } })
    expect(threads.page).toHaveLength(1)
    expect(activities.page).toHaveLength(1)
    expect(threads.page[0]).toMatchObject({ _id: ids.threadId, originalNeed: 'Shape a learning goal.' })
    expect(activities.page[0]).toMatchObject({ _id: ids.activityId, activityId: 'export-activity', activityClass: 'factual' })
    expect(activities.page[0]).not.toHaveProperty('canonicalInputSnapshot')
    expect(activities.page[0]).not.toHaveProperty('inputDigest')
    expect(activities.page[0]).toHaveProperty('submittedResponse')
    expect(activities.page[0]).toHaveProperty('submittedConfidence')
    expect(activities.page[0]).not.toHaveProperty('generationInputs')
    expect(JSON.stringify(activities.page[0])).not.toContain('private-snapshot-id')
    expect(JSON.stringify(activities.page[0])).not.toContain(String(ids.sourceSnapshotId))
    expect(JSON.stringify(activities.page[0])).toContain('private learner response')
    expect(events.page).toEqual([expect.objectContaining({ _id: ids.eventId, eventType: 'activity_eligible', metadata: { activityClass: 'factual', boundaryOrdinal: 1, planRevision: 1 } })])
    expect(events.page[0]).not.toHaveProperty('dedupeKeyHash')
    expect(receipts.page).toHaveLength(1)
    expect(receipts.page[0]).toMatchObject({ _id: ids.receiptId, commandName: 'endThread', resultKind: 'ok' })
    for (const key of ['idempotencyKeyHash', 'requestFingerprint', 'resultReference', 'errorReference']) expect(receipts.page[0]).not.toHaveProperty(key)
    expect(JSON.stringify(receipts.page[0])).not.toContain('private')
    expect(deletionJobs.page).toEqual([expect.objectContaining({ _id: ids.deletionJobId, threadId: ids.threadId, phase: 'children', status: 'queued', attempts: 0 })])
  })
  test('exports calendar operational ledgers with strict redaction', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)
    const connectionId = await t.run(ctx => ctx.db.insert('calendarConnections', { userId: USER_A.tokenIdentifier, provider: 'google', accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: 1, timezone: 'UTC', status: 'connected', connectedAt: 1 }))
    await t.run(async ctx => {
      await ctx.db.insert('calendarWebhookReceipts', { userId: USER_A.tokenIdentifier, calendarConnectionId: connectionId, channelId: 'private-channel', messageNumber: '99999999999999999999', messageNumberOrder: '99999999999999999999', receivedAt: 2 })
      await ctx.db.insert('calendarWatchChannels', { userId: USER_A.tokenIdentifier, calendarConnectionId: connectionId, channelId: 'private-channel', resourceId: 'private-resource', tokenHash: 'private-hash', expiresAt: 3, status: 'current', createdAt: 2, updatedAt: 2 })
    })
    const receipt = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'calendarWebhookReceipts', paginationOpts: { cursor: null, numItems: 10 } })).page[0]!
    const watch = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'calendarWatchChannels', paginationOpts: { cursor: null, numItems: 10 } })).page[0]!
    expect(receipt).toMatchObject({ userId: USER_A.tokenIdentifier, receivedAt: 2 })
    expect(watch).toMatchObject({ userId: USER_A.tokenIdentifier, status: 'current', expiresAt: 3 })
    expect(JSON.stringify({ receipt, watch })).not.toContain('private-channel')
    expect(JSON.stringify({ receipt, watch })).not.toContain('private-resource')
    expect(JSON.stringify({ receipt, watch })).not.toContain('private-hash')
  })

  test('enumerates every V2 collection while the rollout gate is off and redacts retention-sensitive fields', async () => {
    const previous = process.env.LEARN_V2_ENABLED
    delete process.env.LEARN_V2_ENABLED
    try {
      const t = convexTest(schema, modules)
      const asUser = t.withIdentity(USER_A)
      const collections = ['learningVoids', 'learnBlueprints', 'learnBlueprintRevisions', 'learnMilestones', 'learnObjectives', 'learnObjectivePrerequisites', 'learnSourceIdentities', 'learnSourceSnapshots', 'learnSourceFetchLeases', 'learnSourceFetchRateEvents', 'learnMasteryScoringRateEvents', 'learnSourceCommandReceipts', 'learnFolderSourceManifests', 'learnFolderSourceManifestFolders', 'learnFolderSourceManifestEntries', 'learnSourceExcerpts', 'learnObjectiveSources', 'learnClaimSupports', 'masteryAttempts', 'masteryRecords', 'studyPlans', 'studyPlanRevisions', 'studySessions', 'studySessionRetrievalObjectives', 'sessionContent', 'sessionContentBlocks', 'sessionContentClaims', 'calendarProjections', 'reminderPolicies', 'searchQuotaBuckets', 'searchReservations', 'learnJobs', 'learnLifecycleReceipts', 'learnPlanCommandReceipts', 'learnPlanAuditEvents'] as const
      const storageId = await t.run(async ctx => await ctx.storage.store(new Blob(['private source'], { type: 'text/plain' })))
      const ids = await t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId: USER_A.tokenIdentifier, name: 'Export', documentCount: 0 })
        const docId = await ctx.db.insert('documents', { userId: USER_A.tokenIdentifier, folderId, filename: 'private-source.txt', fileId: storageId, status: 'success', fileSize: 14 })
        const voidId = await ctx.db.insert('learningVoids', { userId: USER_A.tokenIdentifier, folderId, title: 'Export void', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1 })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: USER_A.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: 1 })
        const revisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: USER_A.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'draft', generationInputDigest: 'sha256:private-generation-input', generationRequestId: 'private-generation-request', createdAt: 1, updatedAt: 1 })
        const objectiveId = await ctx.db.insert('learnObjectives', { userId: USER_A.tokenIdentifier, blueprintRevisionId: revisionId, order: 1, title: 'Objective' })
        const planId = await ctx.db.insert('studyPlans', { userId: USER_A.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: 1,
          hasCarriedApplications: false })
        const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: USER_A.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, status: 'draft', createdAt: 1 })
        await ctx.db.patch(planId, { legacyCarriesConverted: true, legacyCarryConversion: { headRevisionId: planRevisionId, cursor: 'internal', pending: [] } })
        const sessionId = await ctx.db.insert('studySessions', { userId: USER_A.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: 1 })
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: USER_A.tokenIdentifier, learningVoidId: voidId, origin: 'folder_document', externalKey: `document:${docId}?token=identity-secret`, canonicalUrl: 'https://user:password@example.com/capability/identity-secret?token=secret#fragment', publicLocator: 'https://example.com/capability/identity-secret?token=secret#fragment', privateLocator: 'https://example.com/capability/identity-secret?token=secret#fragment', folderDocumentId: docId, title: 'private-source.txt' })
        const manifestId = await ctx.db.insert('learnFolderSourceManifests', { userId: USER_A.tokenIdentifier, learningVoidId: voidId, blueprintRevisionId: revisionId, rootFolderId: folderId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, recordRevision: 2, status: 'frozen', coverage: 'complete', idempotencyKey: 'private-manifest-key', requestFingerprint: 'private-manifest-fingerprint', explicitDocumentIds: [docId], explicitDocumentCursor: 1, nextFolderOrder: 1, nextEntryOrder: 1, entryCount: 1, availableCount: 1, unavailableCount: 0, createdAt: 1, frozenAt: 2 })
        const folderRevision = `sha256:${'a'.repeat(64)}`
        const snapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: USER_A.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId: revisionId, folderManifestId: manifestId, revision: 1, status: 'candidate', contentHash: 'b'.repeat(64), sourceRevision: `sha256:${'b'.repeat(64)}`, objectKey: 'private/object/key', folderId, folderRevision, filename: 'private-source.txt', publicLocator: 'https://example.com/capability/snapshot-secret?token=secret#fragment', privateLocator: 'https://example.com/capability/snapshot-secret?token=secret#fragment', rightsKeysIndexed: true, createdAt: 1 })
        const manifestFolderId = await ctx.db.insert('learnFolderSourceManifestFolders', { userId: USER_A.tokenIdentifier, manifestId, folderId, name: 'Private folder', folderRevision, depth: 0, order: 0, stage: 'complete', documentCount: 1 })
        const manifestEntryId = await ctx.db.insert('learnFolderSourceManifestEntries', { userId: USER_A.tokenIdentifier, manifestId, order: 0, documentId: docId, folderId, folderRevision, sourceIdentityId, sourceSnapshotId: snapshotId, contentHash: 'b'.repeat(64), documentRevision: `sha256:${'b'.repeat(64)}`, availability: 'available' })
        return { voidId, revisionId, objectiveId, planRevisionId, sessionId, snapshotId, sourceIdentityId, manifestId, manifestFolderId, manifestEntryId }
      })
      await t.run(async ctx => {
        const contentId = await ctx.db.insert('sessionContent', { userId: USER_A.tokenIdentifier, studySessionId: ids.sessionId, revision: 1, status: 'draft', createdAt: 1 })
        const claimId = await ctx.db.insert('sessionContentClaims', { userId: USER_A.tokenIdentifier, sessionContentId: contentId, order: 1, claim: 'Claim' })
        const excerptId = await ctx.db.insert('learnSourceExcerpts', { userId: USER_A.tokenIdentifier, sourceSnapshotId: ids.snapshotId, locator: 'public', privateLocator: 'https://private.example/locator', excerpt: 'protected', rightsStatus: 'permitted' })
        await ctx.db.insert('learnSourceFetchLeases', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, sourceSnapshotId: ids.snapshotId, idempotencyKeyHash: 'sha256:private-fetch-key', requestFingerprint: 'private-fetch-fingerprint', leaseToken: 'private-lease-token', expiresAt: 2, createdAt: 1 })
        await ctx.db.insert('learnSourceFetchRateEvents', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, sourceSnapshotId: ids.snapshotId, createdAt: 1, expiresAt: 2 })
        await ctx.db.insert('learnSourceCommandReceipts', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, sourceSnapshotId: ids.snapshotId, idempotencyKeyHash: 'sha256:private-command-key', command: 'fetch_source', requestFingerprint: 'private-command-fingerprint', response: '{"private":"secret"}', createdAt: 1 })
        await ctx.db.insert('learnClaimSupports', { userId: USER_A.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId: excerptId, entailment: 'entailed', conflictStatus: 'clear' })
        await ctx.db.insert('learnMilestones', { userId: USER_A.tokenIdentifier, blueprintRevisionId: ids.revisionId, order: 1, title: 'Milestone' })
        await ctx.db.insert('learnObjectivePrerequisites', { userId: USER_A.tokenIdentifier, blueprintRevisionId: ids.revisionId, objectiveId: ids.objectiveId, prerequisiteObjectiveId: ids.objectiveId })
        await ctx.db.insert('learnObjectiveSources', { userId: USER_A.tokenIdentifier, objectiveId: ids.objectiveId, sourceSnapshotId: ids.snapshotId, coverage: 'strong' })
        await ctx.db.insert('masteryAttempts', { userId: USER_A.tokenIdentifier, blueprintRevisionId: ids.revisionId, objectiveId: ids.objectiveId, studySessionId: ids.sessionId, sessionContentId: contentId, studyPlanRevisionId: ids.planRevisionId, attemptedAt: 1, idempotencyKey: 'private-attempt-key', requestFingerprint: 'private-attempt-fingerprint', response: 'private learner response', criterionResultsJson: '[{"private":true}]', misconceptionTagsJson: '["private-misconception"]', rubricSnapshot: '{"private":true}', scorerModel: 'private-provider-model', verifierVersionsJson: '["private-verifier"]', sourceSnapshotIdsJson: '["private-source"]' })
        await ctx.db.insert('masteryRecords', { userId: USER_A.tokenIdentifier, objectiveId: ids.objectiveId, state: 'learning' })
        await ctx.db.insert('studySessionRetrievalObjectives', { userId: USER_A.tokenIdentifier, studySessionId: ids.sessionId, objectiveId: ids.objectiveId, order: 1 })
        await ctx.db.insert('sessionContentBlocks', { userId: USER_A.tokenIdentifier, sessionContentId: contentId, order: 1, kind: 'prompt' })
        const calendarConnectionId = await ctx.db.insert('calendarConnections', {
          userId: USER_A.tokenIdentifier,
          provider: 'google',
          accessToken: 'private-access-token',
          refreshToken: 'private-refresh-token',
          expiresAt: 10,
          timezone: 'UTC',
          status: 'connected',
          connectedAt: 1,
        })
        await ctx.db.insert('calendarProjections', {
          userId: USER_A.tokenIdentifier,
          calendarConnectionId,
          studySessionId: ids.sessionId,
          studyPlanRevisionId: ids.planRevisionId,
          pinnedPlanRevision: 1,
          pinnedSessionRevision: 1,
          provider: 'google',
          externalEventId: 'private-provider-event-id',
          status: 'projected',
          privateMetadata: '{"private":"metadata"}',
          providerEtag: 'private-etag',
          providerVersion: 'private-version',
          providerCreateLeaseToken: 'private-provider-lease',
          providerCreateLeaseExpiresAt: 10,
          createdAt: 1,
          updatedAt: 1,
        })
        await ctx.db.insert('reminderPolicies', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, timezone: 'UTC', channel: 'local' })
        const bucketId = await ctx.db.insert('searchQuotaBuckets', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, provider: 'tavily_free', scopeKind: 'learning_void_broad', scopeKey: 'secret', periodKey: 'lifetime', limit: 2, providerUsageBaseline: 9, providerReportedUsageObservedAt: 10, reservedCredits: 1, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: 1, updatedAt: 1 })
        await ctx.db.insert('searchReservations', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, blueprintRevisionId: ids.revisionId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, voidScopeKey: 'secret', provider: 'tavily_free', searchClass: 'broad', status: 'reserved', dispatchState: 'started', reconciliationRequired: true, productMonthBucketId: bucketId, productDayBucketId: bucketId, userDayBucketId: bucketId, learningVoidBucketId: bucketId, productMonthPeriodKey: '2026-01', productDayPeriodKey: '2026-01-01', userDayPeriodKey: '2026-01-01', learningVoidPeriodKey: 'lifetime', expectedCredits: 1, idempotencyKeyHash: 'sha256:private-key', requestFingerprint: 'sha256:private-fingerprint', queryDigest: 'sha256:private-query', executionTokenHash: 'sha256:private-token', reconciliationKeyHash: 'sha256:private-reconciliation-key', reconciliationRequestFingerprint: 'sha256:private-reconciliation-fingerprint', providerUsageBeforeDispatch: 17, ownerDeletedAt: 3, revision: 1, createdAt: 1, updatedAt: 1, expiresAt: 2, dispatchedAt: 2, outcomeCode: 'private-outcome' })
        const jobId = await ctx.db.insert('learnJobs', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, blueprintRevisionId: ids.revisionId, type: 'private', status: 'queued', revision: 1, idempotencyKey: 'j', requestFingerprint: 'secret', inputDigest: 'secret', candidateDigest: 'secret', providerRequestDigest: `sha256:${'a'.repeat(64)}`, providerRequestBytes: 123, providerRequestVersion: 'request.v1', providerLogPolicyVersion: 'metadata-only-no-payload.v1', providerRetentionPolicyVersion: 'zero_data_retention_requested', providerDeletionPolicyVersion: 'delete_with_v2_job_on_account_deletion', expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, providerResponseId: 'secret-provider-request', leaseToken: 'secret', leaseExpiresAt: 1, checkpoint: 'secret', terminalReason: 'secret' })
        await ctx.db.insert('learnMasteryScoringRateEvents', { userId: USER_A.tokenIdentifier, jobId, createdAt: 1, expiresAt: 2 })
        await ctx.db.insert('learnLifecycleReceipts', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, idempotencyKey: 'receipt', command: 'create', requestFingerprint: 'private', revision: 1, blueprintRevisionId: ids.revisionId, blueprintRevisionOrdinal: 1, blueprintRecordRevision: 1, createdAt: 1 })
        await ctx.db.insert('learnPlanCommandReceipts', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, idempotencyKey: 'plan-receipt', command: 'plan', requestFingerprint: 'private', response: '{"private":true}', createdAt: 1 })
        await ctx.db.insert('learnPlanAuditEvents', { userId: USER_A.tokenIdentifier, learningVoidId: ids.voidId, reasonCode: 'preview_feasible', details: '{"pinned":true}', createdAt: 1 })
      })
      for (const collection of collections) expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection, paginationOpts: { cursor: null, numItems: 8 } })).page).toHaveLength(1)
      const studyPlan = (await asUser.query(api.dataExport.getUserDataPage, {
        authorizationId: await authorizeExport(asUser), collection: 'studyPlans', paginationOpts: { cursor: null, numItems: 8 },
      })).page[0]
      expect(studyPlan).not.toHaveProperty('hasCarriedApplications')
      expect(studyPlan).not.toHaveProperty('legacyCarriesConverted')
      expect(studyPlan).not.toHaveProperty('legacyCarryConversion')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnSourceExcerpts', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('excerpt')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnSourceExcerpts', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('privateLocator')
      const blueprintRevision = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnBlueprintRevisions', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(blueprintRevision).not.toHaveProperty('generationInputDigest')
      expect(blueprintRevision).not.toHaveProperty('generationRequestId')
      const masteryAttempt = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'masteryAttempts', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(masteryAttempt).not.toHaveProperty('idempotencyKey')
      expect(masteryAttempt).not.toHaveProperty('requestFingerprint')
      for (const key of ['response', 'criterionResultsJson', 'misconceptionTagsJson', 'rubricSnapshot', 'scorerModel', 'verifierVersionsJson', 'sourceSnapshotIdsJson', 'contentRevisionPinsJson']) expect(masteryAttempt).not.toHaveProperty(key)
      const sourceIdentity = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnSourceIdentities', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(sourceIdentity).not.toHaveProperty('externalKey')
      expect(sourceIdentity).not.toHaveProperty('canonicalUrl')
      expect(sourceIdentity).not.toHaveProperty('privateLocator')
      expect(sourceIdentity).not.toHaveProperty('folderDocumentId')
      expect(sourceIdentity).not.toHaveProperty('title')
      expect(sourceIdentity).not.toHaveProperty('publicLocator')
      expect(JSON.stringify(sourceIdentity)).not.toContain('identity-secret')
      const sourceSnapshot = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnSourceSnapshots', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(sourceSnapshot).not.toHaveProperty('sourceIdentityId')
      expect(sourceSnapshot).not.toHaveProperty('folderManifestId')
      expect(sourceSnapshot).not.toHaveProperty('objectKey')
      expect(sourceSnapshot).not.toHaveProperty('folderId')
      expect(sourceSnapshot).not.toHaveProperty('filename')
      expect(sourceSnapshot).not.toHaveProperty('privateLocator')
      expect(sourceSnapshot).not.toHaveProperty('publicLocator')
      expect(sourceSnapshot).not.toHaveProperty('rightsKeysIndexed')
      expect(JSON.stringify(sourceSnapshot)).not.toContain('snapshot-secret')
      const lease = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnSourceFetchLeases', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(lease).not.toHaveProperty('leaseToken')
      expect(lease).not.toHaveProperty('requestFingerprint')
      expect(lease).not.toHaveProperty('idempotencyKey')
      expect(lease).not.toHaveProperty('idempotencyKeyHash')
      expect(JSON.stringify(lease)).not.toContain('private-fetch-key')
      const sourceReceipt = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnSourceCommandReceipts', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(sourceReceipt).not.toHaveProperty('response')
      expect(sourceReceipt).not.toHaveProperty('requestFingerprint')
      expect(sourceReceipt).not.toHaveProperty('idempotencyKey')
      expect(sourceReceipt).not.toHaveProperty('idempotencyKeyHash')
      expect(JSON.stringify(sourceReceipt)).not.toContain('private-command-key')
      const manifest = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnFolderSourceManifests', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(manifest).not.toHaveProperty('idempotencyKey')
      expect(manifest).not.toHaveProperty('requestFingerprint')
      expect(manifest).not.toHaveProperty('explicitDocumentIds')
      expect(manifest).not.toHaveProperty('rootFolderId')
      const manifestFolder = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnFolderSourceManifestFolders', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(manifestFolder).not.toHaveProperty('folderId')
      expect(manifestFolder).not.toHaveProperty('name')
      expect(manifestFolder).not.toHaveProperty('childCursor')
      const manifestEntry = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnFolderSourceManifestEntries', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(manifestEntry).not.toHaveProperty('documentId')
      expect(manifestEntry).not.toHaveProperty('folderId')
      expect(manifestEntry).not.toHaveProperty('sourceIdentityId')
      expect(manifestEntry).not.toHaveProperty('sourceSnapshotId')
      const claimSupport = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnClaimSupports', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(claimSupport).not.toHaveProperty('sourceExcerptId')
      expect(claimSupport).not.toHaveProperty('sessionContentClaimId')
      const calendarProjection = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'calendarProjections', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      for (const key of ['calendarConnectionId', 'provider', 'externalEventId', 'privateMetadata', 'providerEtag', 'providerVersion', 'providerCreateLeaseToken']) expect(calendarProjection).not.toHaveProperty(key)
      expect(JSON.stringify(calendarProjection)).not.toContain('private-')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'searchQuotaBuckets', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('count')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'searchQuotaBuckets', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('providerUsageBaseline')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'searchQuotaBuckets', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('providerReportedUsageObservedAt')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('checkpoint')
      expect((await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } })).page[0]).not.toHaveProperty('providerRequestDigest')
      const reservation = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'searchReservations', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(reservation).not.toHaveProperty('idempotencyKey')
      expect(reservation).not.toHaveProperty('idempotencyKeyHash')
      expect(reservation).not.toHaveProperty('requestFingerprint')
      expect(reservation).not.toHaveProperty('queryDigest')
      expect(reservation).not.toHaveProperty('executionTokenHash')
      expect(reservation).not.toHaveProperty('providerRequestIdHash')
      expect(reservation).not.toHaveProperty('reconciliationKeyHash')
      expect(reservation).not.toHaveProperty('reconciliationRequestFingerprint')
      expect(reservation).not.toHaveProperty('providerUsageBeforeDispatch')
      expect(reservation).not.toHaveProperty('ownerDeletedAt')
      expect(reservation).not.toHaveProperty('voidScopeKey')
      expect(reservation).not.toHaveProperty('provider')
      expect(Object.keys(reservation).sort()).toEqual([
        '_creationTime', '_id', 'blueprintRevisionId', 'createdAt', 'dispatchState', 'dispatchedAt', 'expiresAt',
        'learningVoidId', 'outcomeCode', 'reconciliationRequired', 'revision', 'searchClass', 'status', 'updatedAt', 'userId',
      ].sort())
      const job = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(job).not.toHaveProperty('idempotencyKey')
      expect(job).not.toHaveProperty('requestFingerprint')
      expect(job).not.toHaveProperty('inputDigest')
      expect(job).not.toHaveProperty('candidateDigest')
      expect(job).not.toHaveProperty('expectedVoidRevision')
      expect(job).not.toHaveProperty('expectedBlueprintRecordRevision')
      expect(job).not.toHaveProperty('providerResponseId')
      expect(job).not.toHaveProperty('leaseToken')
      expect(job).not.toHaveProperty('leaseExpiresAt')
      expect(job).not.toHaveProperty('checkpoint')
      expect(job).not.toHaveProperty('terminalReason')
      const receipt = (await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser), collection: 'learnLifecycleReceipts', paginationOpts: { cursor: null, numItems: 8 } })).page[0]
      expect(receipt).not.toHaveProperty('idempotencyKey')
      expect(receipt).not.toHaveProperty('requestFingerprint')
      expect(receipt).not.toHaveProperty('entityId')
    } finally { if (previous === undefined) delete process.env.LEARN_V2_ENABLED; else process.env.LEARN_V2_ENABLED = previous }
  })
  test('caps each page at 8 rows and advances across multiple cursors', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)

    await t.run(async (ctx) => {
      for (let index = 0; index < 17; index++) {
        await ctx.db.insert('tasks', {
          userId: USER_A.tokenIdentifier,
          type: 'export-pagination-test',
          status: 'complete',
          title: `Task ${index}`,
          createdAt: index,
          updatedAt: index,
        })
      }
      await ctx.db.insert('tasks', {
        userId: USER_B.tokenIdentifier,
        type: 'export-pagination-test',
        status: 'complete',
        title: 'Other user task',
        createdAt: 0,
        updatedAt: 0,
      })
    })

    const first = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser),
      collection: 'tasks',
      paginationOpts: { cursor: null, numItems: 1_000 },
    })
    expect(first.page).toHaveLength(8)
    expect(first.isDone).toBe(false)
    expect(first.page.every(row => 'userId' in row && row.userId === USER_A.tokenIdentifier)).toBe(true)

    const second = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser),
      collection: 'tasks',
      paginationOpts: { cursor: first.continueCursor, numItems: 1_000 },
    })
    expect(second.page).toHaveLength(8)
    expect(second.isDone).toBe(false)
    expect(second.page.every(row => 'userId' in row && row.userId === USER_A.tokenIdentifier)).toBe(true)

    const third = await asUser.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(asUser),
      collection: 'tasks',
      paginationOpts: { cursor: second.continueCursor, numItems: 1_000 },
    })
    expect(third.page).toHaveLength(1)
    expect(third.isDone).toBe(true)
    expect(third.page.every(row => 'userId' in row && row.userId === USER_A.tokenIdentifier)).toBe(true)
  })

  test('returns only the authenticated user rows', async () => {
    const t = convexTest(schema, modules)

    const a = await seedUser(t, USER_A)
    await seedUser(t, USER_B)

    const result = await collectUserDataForTest(a.asUser)

    expect(result.userId).toBe(USER_A.tokenIdentifier)
    expect(result.folders.every((f: any) => f.userId === USER_A.tokenIdentifier)).toBe(true)
    expect(result.documents.every((d: any) => d.userId === USER_A.tokenIdentifier)).toBe(true)
    expect(result.conversations.every((c: any) => c.userId === USER_A.tokenIdentifier)).toBe(true)
    expect(result.messages.every((m: any) => m.userId === USER_A.tokenIdentifier)).toBe(true)

    expect(result.folders.length).toBe(1)
    expect(result.documents.length).toBe(1)
    expect(result.conversations.length).toBe(1)
    expect(result.messages.length).toBe(1)
  })

  test('throws Unauthenticated when no identity is attached', async () => {
    const t = convexTest(schema, modules)
    await expect(t.query(api.dataExport.getExportMetadata, {})).rejects.toThrow(/Unauthenticated/)
    await expect(t.query(api.dataExport.getUserDataPage, {
      collection: 'documents',
      paginationOpts: { cursor: null, numItems: 10 },
    })).rejects.toThrow(/Unauthenticated/)
  })

  test('does not expose child pages through another user parent id', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const b = await seedUser(t, USER_B)

    const questions = [{
      order: 0,
      question: 'Q1',
      type: 'free-response' as const,
      correctAnswer: 'A1',
      sourceChunkContent: 'c1',
      sourceFilename: 'f.pdf',
    }]
    const quiz = await a.asUser.mutation(api.quizzes.createWithQuestions, {
      folderId: a.folderId,
      title: 'Private quiz',
      questions: questions.map(question => ({ ...question, sourceDocumentId: a.docId })),
    })
    const question = await t.run(async ctx => await ctx.db
      .query('quizQuestions')
      .withIndex('by_quizId', q => q.eq('quizId', quiz.quizId))
      .unique())
    const attempt = unwrapTeachingMutationResult(await a.asUser.mutation(api.quizzes.submitAttempt, {
      quizId: quiz.quizId,
      answers: [{ questionId: question!._id, response: 'A1' }],
    }))

    expect(await b.asUser.query(api.dataExport.getAttemptAnswersPage, { authorizationId: await authorizeExport(b.asUser),
      attemptId: attempt.attemptId,
      paginationOpts: { cursor: null, numItems: 10 },
    })).toBeNull()

    const course = await a.asUser.mutation(api.courses.create, {
      folderId: a.folderId,
      title: 'Private course',
      sourceType: 'folder',
      documentIds: [],
    })
    expect(await b.asUser.query(api.dataExport.getCourseSourceDocsPage, { authorizationId: await authorizeExport(b.asUser),
      courseId: course.courseId,
      paginationOpts: { cursor: null, numItems: 10 },
    })).toBeNull()
  })

  test('returns empty arrays for a user with no data', async () => {
    const t = convexTest(schema, modules)
    const asUser = t.withIdentity(USER_A)

    const result = await collectUserDataForTest(asUser)

    expect(result.folders).toEqual([])
    expect(result.documents).toEqual([])
    expect(result.conversations).toEqual([])
    expect(result.messages).toEqual([])
    expect(result.quizzes).toEqual([])
    expect(result.quizQuestions).toEqual([])
    expect(result.quizAttempts).toEqual([])
    expect(result.attemptAnswers).toEqual([])
    expect(result.flashcardSets).toEqual([])
    expect(result.flashcards).toEqual([])
    expect(result.flashcardRooms).toEqual([])
    expect(result.flashcardRoomCards).toEqual([])
    expect(result.flashcardRoomVersions).toEqual([])
    expect(result.flashcardVersionCards).toEqual([])
    expect(result.tasks).toEqual([])
    expect(result.reviewItems).toEqual([])
    expect(result.reviewSessions).toEqual([])
    expect(result.calendarConnections).toEqual([])
    expect(result.calendarEvents).toEqual([])
    expect(result.audioOverviews).toEqual([])
    expect(result.audioOverviewJobs).toEqual([])
  })

  test('returns flashcardRooms + roomCards scoped to the caller', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const b = await seedUser(t, USER_B)

    const { roomId: aRoom } = await a.asUser.mutation(api.flashcardRooms.createRoom, {
      folderId: a.folderId,
      title: 'Alice Room',
    })
    await a.asUser.mutation(api.flashcardRooms.createCard, { roomId: aRoom, term: 'F1', definition: 'B1' })
    await a.asUser.mutation(api.flashcardRooms.createCard, { roomId: aRoom, term: 'F2', definition: 'B2' })

    const { roomId: bRoom } = await b.asUser.mutation(api.flashcardRooms.createRoom, {
      folderId: b.folderId,
      title: 'Bob Room',
    })
    await b.asUser.mutation(api.flashcardRooms.createCard, { roomId: bRoom, term: 'F1', definition: 'B1' })

    const result = await collectUserDataForTest(a.asUser)

    expect(result.flashcardRooms).toHaveLength(1)
    expect(result.flashcardRooms[0]!.title).toBe('Alice Room')
    expect(result.flashcardRoomCards).toHaveLength(2)
    expect(result.flashcardRoomCards.every((c: any) => c.userId === USER_A.tokenIdentifier)).toBe(true)
  })

  test('returns quizzes + quizQuestions scoped to the caller', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const b = await seedUser(t, USER_B)

    const questions = [
      {
        order: 0,
        question: 'Q1',
        type: 'free-response' as const,
        correctAnswer: 'A1',
        sourceChunkContent: 'c1',
        sourceFilename: 'f.pdf',
      },
      {
        order: 1,
        question: 'Q2',
        type: 'free-response' as const,
        correctAnswer: 'A2',
        sourceChunkContent: 'c2',
        sourceFilename: 'f.pdf',
      },
    ]

    await a.asUser.mutation(api.quizzes.createWithQuestions, {
      folderId: a.folderId,
      title: 'Alice Quiz',
      questions: questions.map(question => ({ ...question, sourceDocumentId: a.docId })),
    })
    await b.asUser.mutation(api.quizzes.createWithQuestions, {
      folderId: b.folderId,
      title: 'Bob Quiz',
      questions: questions.map(question => ({ ...question, sourceDocumentId: b.docId })),
    })

    const result = await collectUserDataForTest(a.asUser)

    expect(result.quizzes).toHaveLength(1)
    expect(result.quizzes[0]!.title).toBe('Alice Quiz')
    expect(result.quizzes.every((q: any) => q.userId === USER_A.tokenIdentifier)).toBe(true)
    expect(result.quizQuestions).toHaveLength(2)
    expect(result.quizQuestions.every((q: any) => q.userId === USER_A.tokenIdentifier)).toBe(true)
  })

  test('returns quizAttempts scoped to the caller (Story 6.2)', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const b = await seedUser(t, USER_B)

    const questions = [
      {
        order: 0,
        question: 'Q1',
        type: 'free-response' as const,
        correctAnswer: 'A1',
        sourceChunkContent: 'c1',
        sourceFilename: 'f.pdf',
      },
    ]

    const aQuiz = await a.asUser.mutation(api.quizzes.createWithQuestions, {
      folderId: a.folderId,
      title: 'A',
      questions: questions.map(question => ({ ...question, sourceDocumentId: a.docId })),
    })
    const bQuiz = await b.asUser.mutation(api.quizzes.createWithQuestions, {
      folderId: b.folderId,
      title: 'B',
      questions: questions.map(question => ({ ...question, sourceDocumentId: b.docId })),
    })

    const aQs = await t.run(async (ctx) =>
      ctx.db.query('quizQuestions').withIndex('by_quizId', (q) => q.eq('quizId', aQuiz.quizId)).collect(),
    )
    const bQs = await t.run(async (ctx) =>
      ctx.db.query('quizQuestions').withIndex('by_quizId', (q) => q.eq('quizId', bQuiz.quizId)).collect(),
    )

    const aAttempt = unwrapTeachingMutationResult(await a.asUser.mutation(api.quizzes.submitAttempt, {
      quizId: aQuiz.quizId,
      answers: [{ questionId: aQs[0]!._id, response: 'A1' }],
    }))
    await b.asUser.mutation(api.quizzes.submitAttempt, {
      quizId: bQuiz.quizId,
      answers: [{ questionId: bQs[0]!._id, response: 'A1' }],
    })
    const { aAssessmentId } = await t.run(async (ctx) => {
      const [aAssessment] = await ctx.db.query('quizAnswerAssessments')
        .withIndex('by_attemptId', q => q.eq('attemptId', aAttempt.attemptId)).take(1)
      return {
        aAssessmentId: aAssessment!._id,
      }
    })

    const result = await collectUserDataForTest(a.asUser)

    expect(result.quizAttempts).toHaveLength(1)
    expect(result.quizAttempts.every((a: any) => a.userId === USER_A.tokenIdentifier)).toBe(true)
    expect(result.attemptAnswers).toHaveLength(1)
    expect(result.attemptAnswers[0]!.attemptId).toBe(aAttempt.attemptId)
    expect(result.quizAnswerAssessments).toHaveLength(1)
    expect(result.quizAnswerAssessments[0]!._id).toBe(aAssessmentId)
    expect(result.quizAnswerAssessments[0]!.userId).toBe(USER_A.tokenIdentifier)
  })

  test('exports calendar metadata for the caller without OAuth credentials', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const b = await seedUser(t, USER_B)

    await a.asUser.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google',
      accessToken: 'alice-access-token',
      refreshToken: 'alice-refresh-token',
      expiresAt: Date.now() + 3_600_000,
      timezone: 'America/Toronto',
    })
    await b.asUser.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google',
      accessToken: 'bob-access-token',
      refreshToken: 'bob-refresh-token',
      expiresAt: Date.now() + 3_600_000,
      timezone: 'Europe/London',
    })

    const result = await collectUserDataForTest(a.asUser)
    expect(result.calendarConnections).toHaveLength(1)
    expect(result.calendarConnections[0]).toMatchObject({
      userId: USER_A.tokenIdentifier,
      provider: 'google',
      timezone: 'America/Toronto',
    })
    expect(result.calendarConnections[0]).not.toHaveProperty('accessToken')
    expect(result.calendarConnections[0]).not.toHaveProperty('refreshToken')
  })

  test('returns flashcardRooms + roomCards + versions + versionCards scoped to the caller', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const b = await seedUser(t, USER_B)

    const { roomId } = await a.asUser.mutation(api.flashcardRooms.createRoom, {
      folderId: a.folderId,
      title: 'Alice Room',
    })
    await a.asUser.mutation(api.flashcardRooms.generateRoomCards, {
      roomId,
      origin: 'ai',
      title: 'Gen',
      cards: [
        { term: 'T1', definition: 'D1', metadata: { source: { filename: 'f.pdf', chunkContent: 'c' } } },
      ],
    })

    const { roomId: bRoom } = await b.asUser.mutation(api.flashcardRooms.createRoom, {
      folderId: b.folderId,
      title: 'Bob Room',
    })
    await b.asUser.mutation(api.flashcardRooms.createCard, {
      roomId: bRoom, term: 'BT', definition: 'BD',
    })

    const result = await collectUserDataForTest(a.asUser)
    expect(result.flashcardRooms).toHaveLength(1)
    expect(result.flashcardRoomCards).toHaveLength(1)
    expect(result.flashcardRoomVersions).toHaveLength(1)
    expect(result.flashcardVersionCards).toHaveLength(1)
    expect(result.flashcardRooms[0]!.title).toBe('Alice Room')
  })

  test('returned rows contain expected fields', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)

    const result = await collectUserDataForTest(a.asUser)

    const doc = result.documents[0]!
    expect(doc).toHaveProperty('filename')
    expect(doc).toHaveProperty('fileId')
    expect(doc).toHaveProperty('status')

    const folder = result.folders[0]!
    expect(folder).toHaveProperty('name')

    const convo = result.conversations[0]!
    expect(convo).toHaveProperty('title')

    const msg = result.messages[0]!
    expect(msg).toHaveProperty('role')
    expect(msg).toHaveProperty('content')
  })
})

describe('dataExport.getDocumentDownloadUrl', () => {
  test('returns a URL for the owner of the document', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)

    const result = await a.asUser.query(api.dataExport.getDocumentDownloadUrl, { authorizationId: await authorizeExport(a.asUser),
      documentId: a.docId,
    })

    expect(result).not.toBeNull()
    expect(result!.filename).toBe('Alice-file.pdf')
    expect(typeof result!.url === 'string' || result!.url === null).toBe(true)
  })

  test('returns null for a document owned by another user', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)
    const bAsUser = t.withIdentity(USER_B)

    const result = await bAsUser.query(api.dataExport.getDocumentDownloadUrl, { authorizationId: await authorizeExport(bAsUser),
      documentId: a.docId,
    })

    expect(result).toBeNull()
  })

  test('throws Unauthenticated without an identity', async () => {
    const t = convexTest(schema, modules)
    const a = await seedUser(t, USER_A)

    await expect(
      t.query(api.dataExport.getDocumentDownloadUrl, { documentId: a.docId }),
    ).rejects.toThrow(/Unauthenticated/)
  })
})

describe('dataExport.getUserDataPage protected response-content continuations', () => {
  test.each(PERSONAL_RESPONSE_COLLECTIONS)(
    '%s rejects foreign, tampered, cross-collection, reauthorized, and stale continuations while preserving grant and row reauthorization checks',
    async (collection) => {
      vi.useFakeTimers()
      vi.setSystemTime(1_800_000_000_000)
      try {
        const t = convexTest({ schema, modules, transactionLimits: true })
        const owner = t.withIdentity(USER_A)
        const foreign = t.withIdentity(USER_B)
        const userId = USER_A.tokenIdentifier
        const foreignId = USER_B.tokenIdentifier
        const { ids, foreignAuthorizationId } = await t.run(async (ctx) => {
          const f = await seedMeasurementStorage(ctx, userId)
          await seedMeasurementStorage(ctx, foreignId)
          const attemptId = await ctx.db.insert('masteryAttempts', { userId, objectiveId: f.scope.objectiveId, attemptedAt: 0, idempotencyKey: `protected-attempt-${collection}` })
          const templateId = {
            masteryAttempts: attemptId,
            learningThreadActivities: f.activityId,
            learnResponses: f.rows.learnResponses,
            learnResponseBodies: f.rows.learnResponseBodies,
          }[collection]
          const { _id, _creationTime, ...fields } = (await ctx.db.get(collection, templateId))!
          const ids = [templateId]
          for (let index = 0; index < 3; index++) ids.push(await ctx.db.insert(collection, fields))
          return { ids, foreignAuthorizationId: null as Id<'learnAssessmentExposures'> | null }
        })
        const authorizationId = await authorizeExport(owner)
        const foreignAuth = foreignAuthorizationId ?? await authorizeExport(foreign)

        // Issue a protected continuation via budget split for owner + collection + authorizationId.
        const limited = await t.query((ctx) => {
          const limit = usesOrdinaryExportPartition(collection, null) ? 2 : 3
          const readCtx = createResponsePrivacyReadContext(ctx, userId, limit).ctx
          return personalResponsePage(readCtx, userId, collection, { cursor: null, numItems: 8 }, async (row) => {
            await readCtx.db.get(row._id)
            return row._id
          }, false, authorizationId)
        })
        expect(limited.isDone).toBe(false)
        expect(limited.page).toEqual(ids.slice(0, 1))
        expect(limited.continueCursor.startsWith('learn-v2-personal-content-page-v2:')).toBe(true)
        expect(limited.continueCursor).not.toContain(userId)
        expect(limited.continueCursor).not.toContain(collection)
        expect(limited.continueCursor).not.toContain(String(ids[1]))

        const expectRestart = async (call: Promise<unknown>) => {
          await expect(call).rejects.toSatisfy((error: unknown) =>
            error instanceof ConvexError
            && typeof error.data === 'object' && error.data !== null
            && 'code' in error.data && error.data.code === 'personal_export_cursor_restart')
        }

        // Foreign requester with their own valid authorization grant cannot use owner's continuation.
        await expectRestart(foreign.query(api.dataExport.getUserDataPage, {
          collection, authorizationId: foreignAuth, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        }))
        // Foreign requester passing owner's authorizationId still fails grant check first.
        await expect(foreign.query(api.dataExport.getUserDataPage, {
          collection, authorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        })).rejects.toThrow('Export authorization unavailable')
        // Different collection is rejected.
        const otherCollection = PERSONAL_RESPONSE_COLLECTIONS.find(candidate => candidate !== collection)!
        await expectRestart(owner.query(api.dataExport.getUserDataPage, {
          collection: otherCollection, authorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        }))
        // Modified ciphertext and legacy unsigned JSON envelope are rejected.
        const tampered = `${limited.continueCursor.slice(0, -1)}${limited.continueCursor.endsWith('A') ? 'B' : 'A'}`
        const legacyUnsigned = `learn-v2.personal-content-page.v1:${JSON.stringify({
          owner: userId, collection, pending: [ids[1]], cursor: '', done: true,
        })}`
        for (const badCursor of [tampered, legacyUnsigned]) {
          await expectRestart(owner.query(api.dataExport.getUserDataPage, {
            collection, authorizationId, paginationOpts: { cursor: badCursor, numItems: 8 },
          }))
        }
        // Secret rotation and TTL expiration reject the continuation as stale.
        vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'rotated-export-cursor-secret')
        await expectRestart(owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        }))
        vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-export-cursor-secret')
        vi.setSystemTime(1_800_000_000_000 + 3_600_001)
        await expectRestart(owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        }))
        vi.setSystemTime(1_800_000_000_000 + 1_000)

        // Revoked grant is still rejected before resuming pending rows.
        await t.run(ctx => ctx.db.patch(authorizationId, { status: 'requested_denied' }))
        await expect(owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        })).rejects.toThrow('Export authorization unavailable')
        await t.run(ctx => ctx.db.patch(authorizationId, { status: 'granted' }))

        // Reauthorization of pending rows: changing a pending row's owner rejects the resume.
        await t.run(ctx => ctx.db.patch(ids[1]!, { userId: foreignId }))
        await expectRestart(owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        }))
        await t.run(ctx => ctx.db.patch(ids[1]!, { userId }))

        // Changing authorizationId (fresh grant after inventory change) rejects the stale continuation.
        await owner.mutation(api.folders.createFolder, { name: `Inventory bump ${collection}` })
        const freshAuthorizationId = await authorizeExport(owner)
        expect(freshAuthorizationId).not.toBe(authorizationId)
        await expectRestart(owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId: freshAuthorizationId, paginationOpts: { cursor: limited.continueCursor, numItems: 8 },
        }))

        // Restarting cleanly from page 1 (cursor: null) under the fresh grant returns all owner rows.
        const restarted = await owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId: freshAuthorizationId, paginationOpts: { cursor: null, numItems: 8 },
        })
        expect(restarted.isDone).toBe(true)
        expect(restarted.page.map(row => row._id)).toEqual(ids)

        // Missing signing secret fails closed when emitting a split continuation,
        // while ordinary non-split pages continue to succeed without a secret.
        vi.stubEnv('NUXT_BETTER_AUTH_SECRET', '')
        vi.stubEnv('BETTER_AUTH_SECRET', '')
        await expect(owner.query(api.dataExport.getUserDataPage, {
          collection, authorizationId: freshAuthorizationId, paginationOpts: { cursor: null, numItems: 8 },
        })).resolves.toMatchObject({ isDone: true })
        await expect(t.query((ctx) => {
          const limit = usesOrdinaryExportPartition(collection, null) ? 2 : 3
          const readCtx = createResponsePrivacyReadContext(ctx, userId, limit).ctx
          return personalResponsePage(readCtx, userId, collection, { cursor: null, numItems: 8 }, async (row) => {
            await readCtx.db.get(row._id)
            return row._id
          }, false, freshAuthorizationId)
        })).rejects.toThrow('Cursor signing is unavailable')
      }
      finally {
        vi.useRealTimers()
      }
    },
  )
})

describe('dataExport Phase G folderless rollback-safe pages', () => {
  test('exports owned folderless voids and sources with strict allowlist projection even when hasPhaseGFolderlessRecords is unset, while getExportMetadata keeps ordinary users at zero listings', async () => {
    expect(HAS_PHASE_G_CAPABILITIES).toBe(true)
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(USER_A)
    const ownerIds = await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: USER_A.tokenIdentifier, name: USER_A.name, email: USER_A.email })
      await ctx.db.insert('users', { tokenIdentifier: USER_B.tokenIdentifier, name: USER_B.name, email: USER_B.email })
      const ownerVoidId = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: USER_A.tokenIdentifier,
        clientDraftKey: 'secret-draft-key-a',
        title: 'Eigenvalues & Eigenvectors',
        familiarity: 'Heard the terms',
        focus: 'Characteristic polynomials',
        stage: 'lesson',
        intentRevision: 2,
        lastDiscoveryIntentRevision: 2,
        exploratoryReflection: 'det(A - lambda I) = 0',
        reflectionUpdatedAt: 100,
        status: 'active',
        revision: 3,
        createdAt: 10,
        updatedAt: 20,
      })
      const permittedSourceId = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: USER_A.tokenIdentifier,
        folderlessVoidId: ownerVoidId,
        sourceKey: 'crossref:10.1000/internal-provider-key',
        publicSourceId: 'cand:0123456789abcdef',
        canonicalUrl: 'https://openstax.org/books/linear-algebra/eigenvalues?internal=1',
        intentRevision: 2,
        tier: 'T0',
        originalTier: 'T1',
        title: 'OpenStax Linear Algebra',
        displayHost: 'openstax.org',
        publicLocator: 'https://openstax.org/books/linear-algebra/eigenvalues',
        attribution: 'OpenStax',
        rightsStatus: 'permitted',
        verifiedContentHash: 'sha256:internal-hash-a',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'An eigenvector is scaled by its eigenvalue.',
        hasEntailmentVerifiedT0Block: true,
        verifiedTeachingBlockId: 'internal-block-id-1',
        verifiedBlockAt: 15,
        promotedAt: 12,
        revision: 2,
        createdAt: 11,
        updatedAt: 15,
      })
      const withdrawnSourceId = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: USER_A.tokenIdentifier,
        folderlessVoidId: ownerVoidId,
        sourceKey: 'wikimedia:internal-withdrawn-key',
        tier: 'T0',
        originalTier: 'T1',
        title: 'Withdrawn Source',
        displayHost: 'example.org',
        publicLocator: 'https://example.org/withdrawn',
        attribution: 'Example',
        rightsStatus: 'prohibited',
        verifiedContentHash: 'sha256:internal-hash-withdrawn',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'MUST NOT APPEAR AFTER WITHDRAWAL',
        hasEntailmentVerifiedT0Block: true,
        promotedAt: 12,
        revision: 3,
        createdAt: 11,
        updatedAt: 16,
      })
      const foreignVoidId = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: USER_B.tokenIdentifier,
        title: 'Foreign Private Void',
        familiarity: 'First time seeing this',
        focus: 'Foreign Focus',
        stage: 'empty',
        status: 'active',
        revision: 1,
        createdAt: 10,
        updatedAt: 10,
      })
      await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: USER_B.tokenIdentifier,
        folderlessVoidId: foreignVoidId,
        sourceKey: 'foreign-source-key',
        tier: 'T1',
        originalTier: 'T1',
        title: 'Foreign Private Source',
        displayHost: 'foreign.example.org',
        publicLocator: 'https://foreign.example.org/doc',
        attribution: 'Foreign',
        rightsStatus: 'permitted',
        verifiedContentHash: 'sha256:foreign',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Foreign excerpt',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: 10,
        updatedAt: 10,
      })
      return { ownerVoidId, permittedSourceId, withdrawnSourceId }
    })

    // Ordinary metadata gate stays closed when hasPhaseGFolderlessRecords is unset.
    const metadata = await owner.query(api.dataExport.getExportMetadata, {})
    expect(metadata).not.toHaveProperty('phaseGCollections')

    const authorizationId = await authorizeExport(owner)
    const voidsPage = await owner.query(api.dataExport.getUserDataPage, {
      authorizationId,
      collection: 'phaseGFolderlessVoids',
      paginationOpts: { cursor: null, numItems: 8 },
    }) as ExportPage
    expect(voidsPage.isDone).toBe(true)
    expect(voidsPage.page).toHaveLength(1)
    expect(voidsPage.page[0]).toMatchObject({
      _id: ownerIds.ownerVoidId,
      title: 'Eigenvalues & Eigenvectors',
      exploratoryReflection: 'det(A - lambda I) = 0',
      intentRevision: 2,
    })
    const voidsSerialized = JSON.stringify(voidsPage.page)
    for (const internalField of ['clientDraftKey', 'secret-draft-key-a', 'lastDiscoveryIntentRevision', 'storageVersion', 'Foreign Private Void']) {
      expect(voidsSerialized).not.toContain(internalField)
    }

    const sourcesPage = await owner.query(api.dataExport.getUserDataPage, {
      authorizationId,
      collection: 'phaseGFolderlessSources',
      paginationOpts: { cursor: null, numItems: 8 },
    }) as ExportPage
    expect(sourcesPage.isDone).toBe(true)
    expect(sourcesPage.page).toHaveLength(2)
    const permitted = sourcesPage.page.find(row => row._id === ownerIds.permittedSourceId)!
    const withdrawn = sourcesPage.page.find(row => row._id === ownerIds.withdrawnSourceId)!
    expect(permitted).toMatchObject({
      publicSourceId: 'cand:0123456789abcdef',
      tier: 'T0',
      verifiedExcerpt: 'An eigenvector is scaled by its eigenvalue.',
      hasEntailmentVerifiedT0Block: true,
      promotedAt: 12,
    })
    expect(withdrawn).toMatchObject({
      tier: 'T1',
      hasEntailmentVerifiedT0Block: false,
    })
    expect(withdrawn.publicSourceId).toMatch(/^cand:[0-9a-f]{16}$/u)
    expect(withdrawn).not.toHaveProperty('verifiedExcerpt')
    expect(withdrawn).not.toHaveProperty('promotedAt')
    const sourcesSerialized = JSON.stringify(sourcesPage.page)
    for (const secret of [
      'sourceKey',
      'crossref:',
      'internal-provider-key',
      'wikimedia:',
      'verifiedContentHash',
      'verifiedTeachingBlockId',
      'internal-block-id-1',
      'verifiedBlockAt',
      'canonicalUrl',
      'MUST NOT APPEAR AFTER WITHDRAWAL',
      'Foreign Private Source',
    ]) {
      expect(sourcesSerialized).not.toContain(secret)
    }

    // Null/optional-field safety for synthetic archive rows.
    const syntheticVoid = projectFolderlessVoidForOwnerExport({
      _id: ownerIds.ownerVoidId,
      _creationTime: 0,
      exploratoryReflection: null,
      reflectionUpdatedAt: null,
      intentRevision: null,
    } as never)
    expect(syntheticVoid).not.toHaveProperty('exploratoryReflection')
    expect(syntheticVoid).not.toHaveProperty('reflectionUpdatedAt')
    expect(syntheticVoid.intentRevision).toBe(1)

    const syntheticSource = await projectFolderlessSourceForOwnerExport({
      _id: ownerIds.permittedSourceId,
      _creationTime: 0,
      publicSourceId: null,
      canonicalUrl: null,
      publicLocator: null,
      verifiedContentHash: null,
      verifiedExcerpt: null,
      promotedAt: null,
      hasEntailmentVerifiedT0Block: null,
    } as never)
    expect(syntheticSource.publicSourceId).toMatch(/^cand:[0-9a-f]{16}$/u)
    expect(syntheticSource).not.toHaveProperty('verifiedExcerpt')
    expect(syntheticSource).not.toHaveProperty('promotedAt')
    expect(syntheticSource.hasEntailmentVerifiedT0Block).toBe(false)
  })
})
