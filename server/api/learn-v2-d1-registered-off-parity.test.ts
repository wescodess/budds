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
import { LEARN_TEACHING_MEMBERSHIP_VERSION } from '../../convex/lib/learnV2TeachingEpochContract'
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
const D1_REGISTERED_FUNCTIONS: Readonly<Record<string, 'slice2_internal_binder'>> = {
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
      for (const withheld of ['learnTeachingMembership', LEARN_TEACHING_MEMBERSHIP_VERSION, epochId, digest]) {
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
