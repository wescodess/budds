/// <reference types="vite/client" />
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convexTest } from 'convex-test'
import { unzipSync, strFromU8 } from 'fflate'
import ts from 'typescript'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { LEARN_TEACHING_CONTRACTS, LEARN_TEACHING_EXECUTION_REF_VERSION, LEARN_TEACHING_MEMBERSHIP_VERSION } from '../../convex/lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from '../../convex/lib/learnV2TeachingFieldClassification'
import ordinaryRegistrations from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-registrations.json'
import internalGoldens from '../../tests/fixtures/learn-v2-pilot-cost/dev-640baa23-internal.json'
import { workerParityRegistrations } from '../../tests/support/ordinary-parity-inventory'

const root = fileURLToPath(new URL('../../', import.meta.url))
const convexModules = import.meta.glob('../../convex/**/*.ts')
const productionModules = import.meta.glob([
  '../../convex/**/*.{ts,tsx,js,jsx,mjs,mts,cjs,cts}',
  '!../../convex/**/*.*.*',
  '!../../convex/_generated/**',
])

// Seeded from #620's registered inventory (ordinary-registrations, dev-640baa23-internal,
// and workerParityRegistrations). Every D1 slice adds its own registered functions here
// and verifies capability-off behavior against the pinned corpus.
const D1_REGISTERED_FUNCTIONS: Readonly<Record<string, 'slice2_internal_binder' | 'slice3_versioned_teaching'>> = {
  'learnV2Teaching:attachReadySession': 'slice3_versioned_teaching',
  'learnV2Teaching:createBlueprintDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:createLearningVoid': 'slice3_versioned_teaching',
  'learnV2Teaching:createThreadDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:forkBlueprintDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:getBlueprintRevision': 'slice3_versioned_teaching',
  'learnV2Teaching:getLearningVoid': 'slice3_versioned_teaching',
  'learnV2Teaching:getThreadDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:upgradeLegacyCourse': 'slice3_versioned_teaching',
  'learnV2TeachingMembership:bindAccountTeachingMembership': 'slice2_internal_binder',
}

// Seeded from #620's Nitro API route audit (server/api/pilot-space-inventory.test.ts).
// Every live route must be explicitly classified as teaching_surface or non_teaching.
const D1_NITRO_ROUTE_CLASSIFICATION: Readonly<Record<string, 'teaching_surface' | 'non_teaching'>> = {
  'api/audio-overview/generate.post.ts': 'teaching_surface',
  'api/audio-overview/interject.post.ts': 'teaching_surface',
  'api/audio-overview/interjections/[interjectionId]/index.delete.ts': 'teaching_surface',
  'api/audio-overview/interjections/[interjectionId]/media.get.ts': 'teaching_surface',
  'api/audio-overview/jobs/step.post.ts': 'teaching_surface',
  'api/audio-overview/media/[artifactId].get.ts': 'teaching_surface',
  'api/audio-overview/public/[token]/media.get.ts': 'teaching_surface',
  'api/calendar/callback.get.ts': 'non_teaching',
  'api/calendar/connect.get.ts': 'non_teaching',
  'api/calendar/disconnect.post.ts': 'non_teaching',
  'api/calendar/sync.post.ts': 'non_teaching',
  'api/chat/general.post.ts': 'teaching_surface',
  'api/course/generate-outline.post.ts': 'teaching_surface',
  'api/course/generate-section.post.ts': 'teaching_surface',
  'api/e2e/session.post.ts': 'non_teaching',
  'api/export/me.get.ts': 'teaching_surface',
  'api/flashcards/generate.post.ts': 'teaching_surface',
  'api/learn-v2/calendar/callback.get.ts': 'non_teaching',
  'api/learn-v2/calendar/connect.get.ts': 'non_teaching',
  'api/learn-v2/calendar/disconnect.post.ts': 'non_teaching',
  'api/learn/section-cache-payload.get.ts': 'teaching_surface',
  'api/quiz/assess-attempt.post.ts': 'teaching_surface',
  'api/quiz/generate.post.ts': 'teaching_surface',
  'api/quiz/topics.post.ts': 'teaching_surface',
  'api/rag/chat.post.ts': 'teaching_surface',
  'api/rag/search.post.ts': 'teaching_surface',
}

const D1_CONVEX_HTTP_ROUTES: Readonly<Record<string, 'auth' | 'calendar_webhook'>> = {
  'GET /.well-known/openid-configuration': 'auth',
  'GET /api/auth/*': 'auth',
  'POST /api/auth/*': 'auth',
  'POST /learn-v2/calendar/webhook': 'calendar_webhook',
}

// Indirect stored-reference consumers seeded from #620 (to be wired for D1 target guards in slices 3-6).
const D1_INDIRECT_CONSUMERS: readonly string[] = [
  'audioOverviewJobs:adoptLegacyRequest',
  'courseSections:completeSection',
  'courseSections:finalizeSectionGeneration',
  'courseSections:get',
  'courseSections:getDelivery',
  'courseSections:getForGeneration',
  'courseSections:getNextSection',
  'courseSections:getNextSectionDelivery',
  'courseSections:getOfflineCachePayload',
  'courseSections:getOfflineCachePayloadDelivery',
  'courseSections:listByCourse',
  'courseSections:listByCourseDelivery',
  'courseSections:markReady',
  'courseSections:remove',
  'courseSections:reviewSection',
  'courseSections:setOfflineAvailable',
  'courseSections:updateKnowledgeType',
  'courseSections:updateOrder',
  'courseSections:updateTitle',
  'learnAdaptive:recordContribution',
  'quizzes:createWithQuestions',
]

const zipMock = vi.hoisted(() => ({
  owner: null as ReturnType<ReturnType<typeof convexTest>['withIdentity']> | null,
}))

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(ref: Parameters<NonNullable<typeof zipMock.owner>['query']>[0], args: Record<string, unknown>) {
      return zipMock.owner!.query(ref, args as never)
    }

    mutation(ref: Parameters<NonNullable<typeof zipMock.owner>['mutation']>[0], args: Record<string, unknown>) {
      return zipMock.owner!.mutation(ref, args as never)
    }
  },
}))

vi.mock('../utils/rate-limit', () => ({
  requireRateLimit: vi.fn(async () => {}),
}))

async function discoverLiveConvexRegistrations(): Promise<string[]> {
  vi.stubEnv('SITE_URL', 'https://d1-parity.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'd1-registered-parity-fixture-only-0000')
  const discovered = await Promise.all(
    Object.entries(productionModules).map(async ([path, load]) => {
      const module = path.replace(/^\.\.\/\.\.\/convex\//u, '').replace(/\.[^.]+$/u, '')
      const exports = await load() as Record<string, unknown>
      return Object.entries(exports).flatMap(([name, value]) =>
        typeof value === 'function'
        && 'exportArgs' in value
        && (('isPublic' in value && value.isPublic === true) || ('isInternal' in value && value.isInternal === true))
          ? [`${module}:${name}`]
          : [],
      )
    }),
  )
  return discovered.flat().sort()
}

afterEach(() => {
  zipMock.owner = null
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('D1 registered capability-off parity inventory (seeded from #620)', () => {
  test('enumerates every live Convex public/internal registration, Nitro route, Convex HTTP route, and indirect consumer', { timeout: 60_000 }, async () => {
    const liveConvex = await discoverLiveConvexRegistrations()
    const seededConvex = new Set<string>([
      ...Object.entries(ordinaryRegistrations).flatMap(([module, names]) => names.map(name => `${module}:${name}`)),
      ...Object.keys(internalGoldens),
      ...workerParityRegistrations,
      ...Object.keys(D1_REGISTERED_FUNCTIONS),
    ])

    const unclassifiedConvex = liveConvex.filter(name => !seededConvex.has(name))
    expect(unclassifiedConvex, 'New Convex registration missing from D1 parity inventory').toEqual([])

    const liveSet = new Set(liveConvex)
    const staleConvex = [...seededConvex].filter(name => !liveSet.has(name))
    expect(staleConvex, 'Stale D1 parity entry without a live Convex registration').toEqual([])

    for (const indirect of D1_INDIRECT_CONSUMERS) {
      expect(liveSet.has(indirect), `Indirect consumer missing live registration: ${indirect}`).toBe(true)
    }

    // Nitro API and route files must match the D1 route classification 1:1.
    const serverDir = resolve(root, 'server')
    const nitroFiles = ts.sys
      .readDirectory(serverDir, ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'], ['**/*.test.ts'], ['api/**/*', 'routes/**/*'])
      .map(path => relative(serverDir, path))
      .sort()
    expect(nitroFiles).toEqual(Object.keys(D1_NITRO_ROUTE_CLASSIFICATION).sort())

    // Convex HTTP routes must match the audited non-teaching/auth classification 1:1.
    const { default: http } = await import('../../convex/http')
    const liveHttp = http.getRoutes().map(([path, method]) => `${method} ${path}`).sort()
    expect(liveHttp).toEqual(Object.keys(D1_CONVEX_HTTP_ROUTES).sort())
  })

  test('executes D1 slice 2 internal binder fail-closed with zero DB reads, writes, or scheduled work when capabilities are off', async () => {
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|ordinary-owner'
    await t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary@example.com' })
      .mutation(api.users.upsertUser, {})

    const { result, metrics } = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(
        internal.learnV2TeachingMembership.bindAccountTeachingMembership,
        {
          tokenIdentifier: userId,
          arm: 'treatment',
          epochId: 'd1.unapproved.v1',
          digest: `sha256:${'a'.repeat(64)}`,
        },
      )
      return { result, metrics: await ctx.meta.getTransactionMetrics() }
    })

    expect(result).toEqual({ kind: 'unavailable', reason: 'unapproved_epoch' })
    expect(metrics.documentsRead.used).toBe(0)
    expect(metrics.bytesRead.used).toBe(0)
    expect(metrics.documentsWritten.used).toBe(0)
    expect(metrics.functionsScheduled.used).toBe(0)
  })

  test('executes all D1 slice 3 versioned teaching registrations fail-closed with bounded reads and zero writes when capabilities are off', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|slice3-ordinary-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary@example.com' })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const seeded = await t.run(async (ctx) => {
      const now = 1_800_000_000_000
      const folderId = await ctx.db.insert('folders', { userId, name: 'Physics', documentCount: 0 })
      const courseId = await ctx.db.insert('courses', {
        userId,
        folderId,
        title: 'Legacy Physics',
        sourceType: 'folder',
        sourceConfidence: { docCount: 0, webPercent: 0 },
        pace: 'steady',
        outlineSections: [{ title: 'Intro', description: 'Basics', knowledgeType: 'factual', order: 1 }],
        completedSectionCount: 0,
        totalSectionCount: 1,
        webSearchEnabled: false,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        title: 'Kinematics',
        status: 'draft',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: now,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId,
        learningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        order: 0,
        title: 'Velocity',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: now,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId,
        studyPlanId,
        learningVoidId,
        blueprintRevisionId,
        blueprintRecordRevision: 1,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        createdAt: now,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId,
        primaryObjectiveId: objectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: now,
      })
      const threadId = await ctx.db.insert('learningThreads', {
        userId,
        authorityKind: 'standalone',
        originalNeed: 'Explain velocity',
        outcome: 'Explain velocity',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'draft',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      return { folderId, courseId, learningVoidId, blueprintRevisionId, studySessionId, threadId }
    })
    const [contract] = LEARN_TEACHING_CONTRACTS

    const calls: Array<{ name: string, run: () => Promise<{ result: unknown, metrics: { documentsRead: { used: number }, bytesRead: { used: number }, databaseQueries: { used: number }, documentsWritten: { used: number }, functionsScheduled: { used: number } } }> }> = [
      {
        name: 'learnV2Teaching:createLearningVoid',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createLearningVoid, {
            contract,
            folderId: seeded.folderId,
            title: 'Off Void',
            idempotencyKey: 'd1_slice3_off_void',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:upgradeLegacyCourse',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.upgradeLegacyCourse, {
            contract,
            legacyCourseId: seeded.courseId,
            idempotencyKey: 'd1_slice3_off_upgrade',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:createBlueprintDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createBlueprintDraft, {
            contract,
            learningVoidId: seeded.learningVoidId,
            expectedVoidRevision: 1,
            idempotencyKey: 'd1_slice3_off_bp',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:forkBlueprintDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.forkBlueprintDraft, {
            contract,
            blueprintRevisionId: seeded.blueprintRevisionId,
            expectedRecordRevision: 1,
            expectedVoidRevision: 1,
            idempotencyKey: 'd1_slice3_off_fork',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:createThreadDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createThreadDraft, {
            contract,
            need: 'Explain velocity',
            intent: 'understand',
            availableTime: '15',
            sourceScope: { kind: 'none' },
            idempotencyKey: 'd1_slice3_off_thread',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:attachReadySession',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.attachReadySession, {
            contract,
            studySessionId: seeded.studySessionId,
            expectedSessionRevision: 1,
            idempotencyKey: 'd1_slice3_off_attach',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getLearningVoid',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getLearningVoid, {
            contract,
            learningVoidId: seeded.learningVoidId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getBlueprintRevision',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getBlueprintRevision, {
            contract,
            blueprintRevisionId: seeded.blueprintRevisionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getThreadDraft',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getThreadDraft, {
            contract,
            threadId: seeded.threadId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
    ]

    for (const call of calls) {
      const { result, metrics } = await call.run()
      expect(result, call.name).toEqual({ status: 'unavailable' })
      expect(metrics.documentsRead.used, `${call.name} documentsRead`).toBe(0)
      expect(metrics.bytesRead.used, `${call.name} bytesRead`).toBe(0)
      expect(metrics.databaseQueries.used, `${call.name} databaseQueries`).toBe(
        call.name === 'learnV2Teaching:createThreadDraft' ? 0 : 1,
      )
      expect(metrics.documentsWritten.used, `${call.name} documentsWritten`).toBe(0)
      expect(metrics.functionsScheduled.used, `${call.name} functionsScheduled`).toBe(0)
    }
    const afterCounts = await t.run(async ctx => ({
      voids: (await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      revisions: (await ctx.db.query('learnBlueprintRevisions').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      lifecycleReceipts: (await ctx.db.query('learnLifecycleReceipts').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      threads: (await ctx.db.query('learningThreads').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      commandReceipts: (await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
    }))
    expect(afterCounts).toEqual({ voids: 1, revisions: 1, lifecycleReceipts: 0, threads: 1, commandReceipts: 0 })
  })

  test('carries forward the pinned Slice 1 D1 parent golden manifest and keeps all 26 planned D1 fields withheld', () => {
    const manifestPath = resolve(root, 'tests/fixtures/c4-off-parity/d1-dev-ccb22935.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      parent: string
      comparisonCount: number
      C4: { fixture: string, sha256: string }
      C5: { fixture: string, sha256: string }
    }
    expect(manifest.parent).toBe('ccb229351e00f5d15605f494d46cf18abb1df1a1')
    expect(manifest.comparisonCount).toBeGreaterThan(0)
    for (const group of [manifest.C4, manifest.C5]) {
      const bytes = readFileSync(resolve(root, 'tests/fixtures/c4-off-parity', group.fixture))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(group.sha256)
    }

    expect(Object.keys(LEARN_TEACHING_FIELD_CLASSIFICATION)).toHaveLength(26)
    for (const entry of Object.values(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      expect(entry.export).toBe('withheld')
    }
  })

  test('ZIP personal export (/api/export/me) produces identical user metadata and withholds membership for baseline and treatment accounts', async () => {
    vi.stubEnv('CONVEX_URL', 'http://127.0.0.1:9')
    vi.stubGlobal('defineEventHandler', (fn: (...args: never[]) => unknown) => fn)
    vi.stubGlobal('createError', (opts: { statusCode: number, statusMessage?: string, message?: string }) =>
      Object.assign(new Error(opts.statusMessage || opts.message || 'error'), { statusCode: opts.statusCode }),
    )
    vi.stubGlobal('setResponseHeader', vi.fn())
    vi.stubGlobal('sendStream', async (_event: unknown, stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader()
      const chunks: Uint8Array[] = []
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) chunks.push(value)
      }
      const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
      const out = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        out.set(chunk, offset)
        offset += chunk.byteLength
      }
      return out
    })

    const { default: exportHandler } = await import('./export/me.get')
    const userIdentity = {
      tokenIdentifier: 'https://d1-parity.example|zip-owner',
      name: 'Zip Learner',
      email: 'zip@example.com',
    }

    const manifests: Record<string, { userId: string, user: Record<string, unknown> | null }> = {}
    for (const mode of ['unbound', 'baseline', 'treatment'] as const) {
      const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
      const owner = t.withIdentity(userIdentity)
      await owner.mutation(api.users.upsertUser, {})
      const epochId = `zip.${mode}.epoch.v1`
      const digest = `sha256:${(mode === 'baseline' ? '3' : '4').repeat(64)}`
      const executionRef = {
        version: LEARN_TEACHING_EXECUTION_REF_VERSION,
        kind: 'treatment' as const,
        epochId,
        digest,
      }
      if (mode !== 'unbound') {
        await t.run(async (ctx) => {
          const user = (await ctx.db
            .query('users')
            .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userIdentity.tokenIdentifier))
            .unique())!
          await ctx.db.patch(user._id, {
            learnTeachingMembership: {
              version: LEARN_TEACHING_MEMBERSHIP_VERSION,
              arm: mode,
              epochId,
              digest,
              boundAt: 1_800_000_000_000,
            },
          })
          if (mode === 'treatment') {
            const now = 1_800_000_000_000
            const folderId = await ctx.db.insert('folders', { userId: userIdentity.tokenIdentifier, name: 'Export', documentCount: 0 })
            const learningVoidId = await ctx.db.insert('learningVoids', {
              userId: userIdentity.tokenIdentifier,
              folderId,
              title: 'Stamped Void',
              status: 'draft',
              revision: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            const blueprintId = await ctx.db.insert('learnBlueprints', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              revision: 1,
              createdAt: now,
            })
            const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
              userId: userIdentity.tokenIdentifier,
              blueprintId,
              learningVoidId,
              revision: 1,
              recordRevision: 1,
              status: 'draft',
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learnLifecycleReceipts', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              idempotencyKey: 'zip-stamped-receipt',
              command: 'createLearningVoid',
              requestFingerprint: 'fp',
              revision: 1,
              status: 'draft',
              blueprintRevisionId,
              teachingExecutionRef: executionRef,
              createdAt: now,
            })
            const threadId = await ctx.db.insert('learningThreads', {
              userId: userIdentity.tokenIdentifier,
              authorityKind: 'standalone',
              originalNeed: 'Stamped thread',
              outcome: 'Stamped thread',
              outcomeProvenance: 'need_fallback',
              intent: 'understand',
              availableTime: '15',
              sourceScope: { kind: 'none' },
              evidenceState: 'none',
              lifecycle: 'draft',
              revision: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learningThreadActivities', {
              userId: userIdentity.tokenIdentifier,
              threadId,
              activityId: 'zip-stamped-activity',
              boundaryOrdinal: 1,
              planRevision: 1,
              activityClass: 'non_factual',
              status: 'eligible',
              planVersion: 'learn-adaptive.activity-plan.v1',
              replayVersion: 'learn-adaptive.activity-replay.v1',
              contractVersion: 'learn-adaptive.activity-contract.v1',
              rendererVersion: 'learn-adaptive.renderer.v1',
              validationVersion: 'learn-adaptive.primitive-validation.v1',
              sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
              fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
              intent: 'understand',
              objectiveId: null,
              purpose: 'Check export withholding',
              reasonCode: 'standalone_diagnostic',
              primitivePlan: [],
              requiredAction: { kind: 'continue', label: 'Continue' },
              evaluationContract: {
                version: 'learn-adaptive.evaluation.v1',
                kind: 'acknowledgement',
                responseFormat: 'none',
                passingScorePercent: null,
              },
              fallback: {
                version: 'learn-adaptive.text-card-fallback.v1',
                kind: 'text_card',
                testId: 'learn-activity-fallback',
                title: 'Fallback',
                body: '',
                primaryAction: { type: 'continue_safe', label: 'Continue' },
              },
              accessibilityMetadata: {
                heading: 'Check',
                instructions: 'Continue',
                focusTargetTestId: 'learn-activity-fallback',
                liveRegionMode: 'polite',
              },
              learningVoidId: null,
              blueprintRevisionId: null,
              sessionContentId: null,
              evidenceReferences: [],
              generationInputs: {
                sessionContentRevision: null,
                sessionContentInputDigest: null,
                generatorVersion: null,
              },
              decisionInputs: {
                intentRevision: 1,
                routerVersion: 'learn-adaptive.preparing-diagnostic.v1',
                availableTime: '15',
                sourceState: 'none',
                sourceInputs: [],
                priorActivityId: null,
                priorAttemptId: null,
                priorOutcome: null,
                assistance: 'none',
                confidence: null,
              },
              replacesActivityId: null,
              canonicalInputSnapshot: '{}',
              inputDigest: `sha256:${'c'.repeat(64)}`,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learnActivityCommandReceipts', {
              userId: userIdentity.tokenIdentifier,
              threadId,
              idempotencyKeyHash: 'sha256:' + 'a'.repeat(64),
              requestFingerprint: 'sha256:' + 'b'.repeat(64),
              commandName: 'createThreadDraft',
              targetRevision: 1,
              resultKind: 'ok',
              resultReference: null,
              errorReference: null,
              teachingExecutionRef: executionRef,
              createdAt: now,
              resultExpiresAt: now + 86_400_000,
              redactionStatus: 'pending',
            })
          }
        })
      }

      zipMock.owner = owner
      const bytes = await (exportHandler as (event: unknown) => Promise<Uint8Array>)({
        context: { convexToken: 'fixture-token' },
      })
      const entries = unzipSync(bytes)
      const manifestText = strFromU8(entries['manifest.json']!)
      const parsedManifest = JSON.parse(manifestText) as { userId: string, user: Record<string, unknown> | null }
      manifests[mode] = { userId: parsedManifest.userId, user: parsedManifest.user }

      const allArchiveText = Object.values(entries).map(file => strFromU8(file)).join('\n')
      for (const withheld of ['learnTeachingMembership', 'teachingExecutionRef', LEARN_TEACHING_MEMBERSHIP_VERSION, LEARN_TEACHING_EXECUTION_REF_VERSION, epochId, digest]) {
        expect(allArchiveText, `${mode} ZIP must withhold ${withheld}`).not.toContain(withheld)
      }
    }

    expect(manifests.baseline).toEqual(manifests.unbound)
    expect(manifests.treatment).toEqual(manifests.unbound)
    expect(manifests.treatment).toEqual({
      userId: userIdentity.tokenIdentifier,
      user: { name: userIdentity.name, email: userIdentity.email },
    })
  }, 30_000)
})
